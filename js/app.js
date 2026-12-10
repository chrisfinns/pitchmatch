// PitchMatch — round flow and UI.
//
// Test: play the reference → try 1 (blind) → if missed, replay and try 2 with
// the live analyzer → log it.
// Practice: one note at a time — find it (live colour), then land on it cold;
// the set of notes widens as each one is mastered (see practice.js).
// Solfège (internally 'intervals'): pick an interval; each rep shows the first
// syllable of one of its pairs — recall the second, hear the first note, sing
// the second, then sing both syllables on the notes (see intervals.js).
// Zigzag: a short pattern that keeps changing direction, played fast; sing it
// back, and the tempo follows your results (see zigzag.js).

import { AudioEngine, IS_IOS, HAS_EARMASTER, SOUNDS, soundName } from './audio.js';
import { NoteTracker } from './capture.js';
import { evaluateAttempt, describe } from './evaluate.js';
import { RANGES, NOTE_NAMES, midiToFreq, noteName, pickRound, keyContext, keyLabel, degreeLabel, pc } from './music.js';
import { INTERVALS, IV, FAMILIES, SOLFEGE, MEMORIZED, intervalPairs, walk, placePair, pickPair, recordRep, pairTable, memorized, nearestSyllable } from './intervals.js';
import { genPattern, segmentNotes, matchPattern, nextTempo, degName, rollLayout, sungTempo, ladder, masteryNext, MASTER_SPEED } from './zigzag.js';
import { createPractice, pickPractice, recordFind, recordLand, learning } from './practice.js';
import { Scope } from './scope.js';
import * as store from './store.js';

const $ = (id) => document.getElementById(id);
const S = Object.freeze({ IDLE: 'idle', PLAYING: 'playing', ASKING: 'asking', LISTENING: 'listening', CAPTURING: 'capturing', FINDING: 'finding', BETWEEN: 'between', DONE: 'done', FREE: 'free' });
const NOTE_DUR = 1.3;
const LIVE_SPAN = 4;
const LAND_HOLD = 0.75; // practice landings are short: it's the onset that matters
const FIND_HOLD = 1.2; // seconds in the green that count as "found"
const FIND_IDLE = 3.5; // seconds of silence before the note plays again
const FREE_SPAN = 6; // seconds of trace in analyzer mode
const TAIL_MS = 450; // the piano's release before the mic opens, when nothing else fills the wait

const firstVisit = !store.hasSettings();
const settings = store.loadSettings();
let log = store.loadLog();
const sessionStart = Date.now();
const forcedNote = Number(new URLSearchParams(location.search).get('note')) || null; // ?note=57 drills one pitch

const engine = new AudioEngine();
const tracker = new NoteTracker();
const scope = new Scope($('scope'), () => renderScope());

let state = S.IDLE;
let seq = 0; // bumps on every state change; pending timers from older states are dropped
let round = null;
let scopeMode = 'idle'; // idle | blind | review | live
let review = null;
let livePts = [];
let liveMark = null;
let lastFrame = null;
let earlyVoice = 0;
let statsScope = 'session';
let meter = 0;
let mode = ['test', 'focus', 'intervals', 'zigzag', 'free'].includes(settings.mode) ? settings.mode : 'practice';
let focusStats = store.loadFocus();
let focusQueue = []; // upcoming instruments, shuffled each cycle
let focusSession = { n: 0, clean: 0, streak: 0 };
let pocket = null; // running pocket session: { noteStart, done: Set, tick, lock }
let freePts = []; // analyzer mode: { t, m } with m a fractional MIDI note
let freeCenter = 57;
let freeShown = '';
let practice = store.loadPractice(); // null until a home note is set
let find = null; // live state of a "find it" round
let cue = { kind: '', word: '', sub: '' }; // the big WAIT / SING in the middle panel
let cleanStreak = 0;
let soundUntil = 0;
let lastTake = null; // your last sung note, in memory only: { samples, midi, timbre }
let ivStats = store.loadIntervals();
let ivSession = { n: 0, ok: 0, streak: 0 };
const keyNow = { iv: null, zz: null }; // the current key in intervals / zigzag mode: { tonic, left } (reps left in it)
let zzStats = store.loadZigzag();
let zzSession = { n: 0, clean: 0, streak: 0, mastered: 0 };
let zzRun = 0; // clean patterns since the tempo last changed

// ---------------------------------------------------------------- flow

function setState(next) {
  state = next;
  seq++;
  renderControls();
}

function after(ms, fn) {
  const mine = seq;
  setTimeout(() => {
    if (mine === seq) fn();
  }, Math.max(0, ms));
}

function say(title, detail = '', tone = '') {
  $('status').textContent = title;
  $('status').dataset.tone = tone;
  $('detail').textContent = detail;
}

let starting = false;
async function start() {
  if (starting) return;
  starting = true;
  $('btnMain').disabled = true;
  say('Starting…', 'Allow the microphone when your browser asks.');
  try {
    engine.bright = settings.brightPiano;
    engine.setVolume(settings.volume);
    await engine.start(onFrame, { speakerFix: settings.speakerFix, timbre: settings.timbre });
  } catch (err) {
    renderControls();
    const mic = ['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(err.name);
    say(mic ? 'Microphone needed' : "Couldn't start", micError(err), 'bad');
    return;
  } finally {
    starting = false;
  }
  begin();
}

/** Start the next round of whichever mode is selected. */
function begin() {
  if (mode === 'test') return newRound();
  if (mode === 'free') return freeRun();
  if (mode === 'focus') return focusRound();
  if (mode === 'intervals') return intervalRound();
  if (mode === 'zigzag') return zigzagRound();
  scopeMode = 'idle';
  if (practice) practiceRound();
  else calibrate();
}

function stop() {
  pocketEnd();
  lastTake = null;
  engine.stop();
  if (window.speechSynthesis) speechSynthesis.cancel();
  round = null;
  keyNow.iv = keyNow.zz = null;
  lastFrame = null;
  scopeMode = 'idle';
  holdBar(false);
  lampSet('');
  setState(S.IDLE);
  say('Stopped', 'Press Start when you want another go.');
  renderScope();
}

function newRound() {
  const pick = pickRound(settings, round ? round.midi : null);
  if (forcedNote) Object.assign(pick, { midi: forcedNote, key: null, degree: null });
  round = { kind: 'test', ...pick, freq: midiToFreq(pick.midi), tryNo: 1, tries: [] };
  review = null;
  liveMark = null;
  livePts = [];
  scopeMode = 'blind';
  playReference(!!round.key);
}

function playReference(withContext) {
  if (round.tryNo === 1 && state !== S.LISTENING) lastTake = null; // a fresh note: last one's take no longer applies
  setState(S.PLAYING);
  holdBar(false);
  engine.stopAll();
  const timbre = round.timbre || settings.timbre;
  const t0 = engine.now() + 0.12;
  let at = t0;

  if (withContext) {
    const intro = keyContext(round.key, settings.keyIntro);
    for (const e of intro.events) {
      for (const n of e.notes) engine.playNote(n, { at: t0 + e.at, dur: e.dur, vel: e.notes.length > 1 ? 0.32 : 0.6, timbre });
    }
    at = t0 + intro.length + 0.45;
    say(`Key of ${keyLabel(round.key)}`, 'Hear the key. The note to match comes next.');
    setCue('wait', 'Wait', 'hear the key');
    after((at - engine.now()) * 1000, () => {
      say('Match this note', 'Wait for it to finish, then sing it back.');
      setCue('wait', 'Wait', 'this is the note');
    });
  } else {
    const counted = settings.clicks && round.kind !== 'find';
    if (round.kind === 'interval') setCue('wait', round.phase === 1 ? ivAsk() : round.pair.label, round.phase === 1 ? `this is ${SOLFEGE[round.pair.from]}` : 'listen');
    else if (round.kind === 'zigzag') setCue('wait', 'Listen', `${round.pattern.midis.length} notes · ♩ ${round.bpm}`);
    else setCue('wait', 'Wait', 'listen');
    const lead = round.kind === 'zigzag'
      ? `${round.pattern.midis.length} notes at ♩ = ${round.bpm}. Then sing them back, at your own pace.`
      : round.kind === 'interval'
      ? round.phase === 1
        ? `Then sing ${SOLFEGE[round.pair.from]} and the note it goes ${round.pair.dir} to${counted ? ', after the clicks' : ''}.`
        : `Then sing both on their syllables: “${SOLFEGE[round.pair.from]}”, “${SOLFEGE[round.pair.to]}”.`
      : round.kind === 'focus'
      ? `${soundName(timbre)}. ${counted ? 'Hear it through the clicks, then land on it.' : 'Hear it in your head, then land on it.'}`
      : round.cold
      ? 'Cold check — a note you locked in on an earlier day.'
      : {
          find: 'Then sing, and steer until the panel goes green.',
          land: counted ? 'Hear it in your head through the clicks. Then land on it.' : 'Hear it in your head first. Then land on it.',
        }[round.kind];
    say(round.kind === 'interval' ? (round.phase === 1 ? `This is ${SOLFEGE[round.pair.from]}…` : `${round.pair.label}…`) : round.tryNo === 1 ? 'Listen…' : 'Listen again…', lead || (counted ? 'Wait for the clicks, then sing it back.' : 'Wait for the note to finish, then sing it back.'));
  }

  // Intervals: round 1 plays the first note of the pair, round 2 the pair; you sing both notes.
  // Zigzag: the whole pattern.
  if (round.kind === 'zigzag') round.plays++;
  const refEnd = round.kind === 'zigzag'
    ? playNotes(round.pattern.midis, at, round.bpm, timbre)
    : round.kind === 'interval' && round.phase === 2
    ? ivPlayPair(at, timbre)
    : engine.playNote(round.kind === 'interval' ? round.ref : round.midi, { at, dur: NOTE_DUR, vel: 0.85, timbre });
  // Listening opens as the note releases (or after a silent gap, to train holding
  // the pitch in memory); the tracker itself waits for real silence.
  const endMs = (refEnd - engine.now()) * 1000 + 60;
  const gap = round.kind === 'find' ? 0 : settings.gap;
  if (gap > 0) after(endMs, () => say('Hold it in your head', `Stay silent for ${gap} s and keep the note alive in your mind. Then sing.`));
  // Zigzag: the count-in carries on the pattern's own pulse (four clicks), so you
  // sing back at its speed. It is always on in master mode, where speed is scored.
  const zzBeat = round.kind === 'zigzag' && (settings.clicks || round.master) ? 60 / round.bpm : 0;
  if ((settings.clicks || zzBeat) && round.kind !== 'find') {
    // Count-in: steady clicks through the wait, and you come in on the beat after the last one.
    const beat = zzBeat || (gap >= 4 ? 1 : 0.5);
    const clicks = zzBeat ? 4 : Math.max(2, Math.round(gap / beat));
    const first = zzBeat ? refEnd - Math.max(0.07, beat * 0.88) + beat : refEnd + 0.1; // zigzag: the next beat after the last note
    for (let i = 0; i < clicks; i++) {
      engine.playClick(first + i * beat);
      after((first + i * beat - engine.now()) * 1000, () => setCue('wait', cueWait(), `${gap > 0 ? 'hold it in your head · ' : `sing${cueTo()} in `}${clicks - i}`));
    }
    // Open the mic just after the last click, so it has heard silence before the beat you enter on.
    // At a fast zigzag that beat is close: open right on the last click (a click never reads as a note).
    after((first + (clicks - 1) * beat - engine.now()) * 1000 + (zzBeat ? 0 : 80), listen);
  } else {
    for (let k = gap; k >= 1; k--) after(endMs + (gap - k) * 1000, () => setCue('wait', cueWait(), `hold it in your head · ${k}`));
    // With no gap, let the piano's release (-30 dB after ~0.5 s) die down first,
    // so a speaker's tail in the mic isn't taken for an early start.
    after(endMs + (gap > 0 ? gap * 1000 : TAIL_MS), listen);
  }
  renderScope();
}

function listen() {
  if (round.kind === 'find') return listenFind();
  tracker.phrase = round.kind === 'zigzag' || round.kind === 'interval'; // several notes, until you stop
  tracker.armSilence = round.kind === 'zigzag' ? 0.05 : 0.1; // a fast count-in leaves little silence before you come in
  tracker.hold = holdFor();
  tracker.reset();
  earlyVoice = 0;
  setState(S.LISTENING);
  say(...prompt(), 'go');
  setCue('wait', cueWait()); // turns to SING once the tracker has heard silence
}

/** The big word while you wait: WAIT, or in intervals mode the pair you're about to sing. */
const cueWait = () => (round && round.kind === 'interval' ? (round.phase === 1 ? ivAsk() : round.pair.label) : 'Wait');
const zzLen = () => round.pattern.midis.length;
const cueTo = () => (round && round.kind === 'interval' ? (round.phase === 1 ? ` ${SOLFEGE[round.pair.from]} ${round.pair.dir === 'up' ? '↑' : '↓'} ?` : ` ${SOLFEGE[round.pair.from]} · ${SOLFEGE[round.pair.to]}`) : '');

const holdFor = () =>
  round.kind === 'test' ? settings.hold : ['land', 'focus'].includes(round.kind) ? LAND_HOLD : round.kind === 'interval' ? 5 : round.kind === 'zigzag' ? Math.min(15, 3 + 1.2 * zzLen()) : 1;

function prompt() {
  if (round.kind === 'calibrate') return ['Sing any comfortable note', 'A relaxed “ah”, wherever your voice sits naturally. Hold it for a second — practice starts from there.'];
  if (round.kind === 'zigzag') return ['Sing it back', `All ${zzLen()} notes, at your own pace — one clear note each, on any syllable. Stop when you're done.`];
  if (round.kind === 'interval') {
    const p = round.pair;
    const [from, to] = [SOLFEGE[p.from], SOLFEGE[p.to]];
    return round.phase === 1
      ? [`Sing ${from}, then ${p.dir}`, `Two clear notes: ${from}, then the one it goes ${p.dir} to, from memory. Then stop.`]
      : [`Sing ${from} · ${to}`, `“${from}” on the first note, “${to}” on the second. Then stop.`];
  }
  if (round.kind === 'land' || round.kind === 'focus') return ['Sing it', 'One short, clean note. Be on it from the first instant — no sliding.'];
  return ['Sing it', round.tryNo === 1 ? 'Blind try. Land straight on the pitch and hold it steady.' : 'Watch the analyzer. Hit the centre line from the very first instant.'];
}

function toCents(freq) {
  const c = 1200 * Math.log2(freq / round.freq);
  return settings.anyOctave ? c - 1200 * Math.round(c / 1200) : c;
}

function onFrame(f) {
  lastFrame = f;
  const voiced = tracker.voiced(f);

  if (state === S.FREE) {
    if (voiced) freePts.push({ t: f.t, m: 69 + 12 * Math.log2(f.freq / 440) });
    while (freePts.length && f.t - freePts[0].t > FREE_SPAN + 0.5) freePts.shift();
    return;
  }

  if (scopeMode === 'live' && round && state !== S.PLAYING) {
    if (voiced && performance.now() > soundUntil) livePts.push({ t: f.t, c: toCents(f.freq) });
    while (livePts.length && f.t - livePts[0].t > LIVE_SPAN + 0.5) livePts.shift();
  }
  if (state === S.FINDING) return findFrame(f, voiced);
  if (state !== S.LISTENING && state !== S.CAPTURING) return;

  // Singing before the room has gone quiet can't be judged — there's no clean onset.
  if (tracker.state === 'arming') {
    earlyVoice = voiced ? earlyVoice + engine.frameDt : 0;
    if (earlyVoice > 0.5 && !cue.sub) {
      $('detail').textContent = 'Stop for a beat — let it go quiet, then start the note fresh.';
      setCue('wait', cueWait(), 'let it go quiet first');
      sound('again');
    }
  }

  const ev = tracker.step(f, voiced);
  if (!ev) return;
  if (ev.type === 'armed') {
    if (cue.sub) say(...prompt(), 'go'); // drop the "let it go quiet" hint now that it has
    if (round.kind === 'interval') setCue('go', ivSingCue(), 'sing both'); // round 1 never shows the answer
    else if (round.kind === 'zigzag') setCue('go', 'Sing', `all ${zzLen()} notes`);
    else setCue('go', 'Sing', round.kind === 'test' && round.tryNo === 1 ? 'blind — trust your ear' : '');
  } else if (ev.type === 'onset') {
    setState(S.CAPTURING);
    if (round.kind === 'zigzag') {
      say('Singing…', 'Stop when you’ve sung the last note.', 'go');
      setCue('go', 'Sing', `all ${zzLen()} notes · then stop`);
      return;
    }
    if (round.kind === 'interval') {
      say('Singing…', 'Stop after the second note.', 'go');
      setCue('go', ivSingCue(), 'then stop');
      return;
    }
    say('Hold it…', '', 'go');
    setCue('go', 'Hold');
    holdBar(true, holdFor());
  } else if (ev.type === 'short') {
    holdBar(false);
    setCue('wait', cueWait());
    setState(S.LISTENING);
    const [title, hint] = prompt();
    say(title, ev.dur > 0.15 ? (round.kind === 'zigzag' ? 'Too short — sing the whole pattern, then stop.' : `Too short — hold the note for ${holdFor()} s.`) : hint, 'go');
    if (ev.dur > 0.15) sound('again');
  } else if (ev.type === 'done') {
    holdBar(false);
    if (ev.coverage < 0.75) return unreadable();
    // Keep the note you just sang (from just before its onset, so a scoop is audible).
    const samples = round.kind === 'calibrate' ? null : engine.take(ev.t0 - 0.2, tracker.phrase ? f.t - tracker.phraseEnd + 0.15 : f.t + 0.03);
    lastTake = samples && { samples, midi: round.midi, timbre: round.timbre || settings.timbre };
    if (lastTake && round.kind === 'zigzag') Object.assign(lastTake, { pattern: round.pattern.midis, bpm: round.bpm });
    if (lastTake && round.kind === 'interval') Object.assign(lastTake, { pattern: [round.ref, round.midi], bpm: 60 });
    if (round.kind === 'calibrate') setHome(ev);
    else if (round.kind === 'land') judgeLand(ev);
    else if (round.kind === 'focus') judgeFocus(ev);
    else if (round.kind === 'interval') judgeInterval(ev);
    else if (round.kind === 'zigzag') judgeZigzag(ev);
    else judge(ev);
  }
}

/** Result sounds, so a session can run with your eyes closed (see AudioEngine.earcon). */
function sound(kind, opts) {
  if ((!settings.sounds && !pocket) || !engine.running) return; // pocket mode always speaks up
  engine.earcon(kind, opts);
  soundUntil = performance.now() + 700; // keep it off the live trace if the mic hears it
}

function verdictSound(res, lockedIn = false) {
  if (res.ok) sound(lockedIn ? 'great' : 'good');
  else if (res.verdict === 'scoop') sound('slide', { dir: res.scoop.dir === 'up' ? 1 : -1 });
  else if (res.verdict === 'unsteady') sound('wobble');
  else sound('off', { dir: res.cents < 0 ? -1 : 1 });
}

function unreadable() {
  sound('again');
  setCue('wait', cueWait());
  setState(S.LISTENING);
  say(prompt()[0], "Couldn't read that cleanly — sing a clear, steady “ah”.", 'go');
}

function judge(ev) {
  const res = evaluateAttempt(ev.frames, ev.t0, round.freq, settings);
  if (!res.valid) return unreadable();
  lampSet('');
  const scoop = res.scoop && !res.scoop.minor ? res.scoop : null; // brief lean-ins aren't logged as scoops
  round.tries.push({
    v: res.verdict,
    cents: Math.round(res.cents * 10) / 10,
    spread: Math.round(res.spread * 10) / 10,
    scoop: scoop ? scoop.dir : null,
    from: scoop ? Math.round(scoop.from) : null,
  });

  if (round.tryNo === 1) {
    review = res;
    scopeMode = 'review';
  } else {
    liveMark = { t0: ev.t0, t1: ev.t0 + res.dur };
  }

  verdictSound(res);
  if (res.ok) return finish(round.tryNo === 1 ? 'first' : 'second', res);
  if (round.tryNo === 2) return finish('miss', res);

  const d = describe(res, round.midi);
  setState(S.BETWEEN);
  say(d.title, `${d.detail} Second try comes with the analyzer.`, 'bad');
  renderScope();
  if (settings.auto) after(3400, secondTry);
}

function secondTry() {
  round.tryNo = 2;
  scopeMode = 'live';
  livePts = [];
  playReference(false);
}

function finish(result, res) {
  const d = describe(res, round.midi);
  setState(S.DONE);
  log.push({
    ts: Date.now(),
    midi: round.midi,
    key: round.key,
    degree: round.degree,
    result,
    tries: round.tries,
  });
  store.saveLog(log);

  let where = `${noteName(round.midi)} (${round.freq.toFixed(1)} Hz)`;
  if (round.key) where += `, the ${degreeLabel(round.key.scale, round.degree)} of ${keyLabel(round.key)}`;
  if (result === 'first') say(d.title, `${d.detail} That was ${where}.`, 'good');
  else if (result === 'second') say(`Try two: ${d.title.toLowerCase()}`, `${d.detail} That was ${where}.`, 'ok');
  else say(d.title, `${d.detail} It was ${where}.`, 'bad');

  renderScope();
  renderScore();
  if (settings.auto) after(result === 'first' ? 2000 : 4000, newRound);
}

function replay() {
  if (!round || !round.midi) return;
  if (state === S.ASKING) playKey(true);
  else if (state === S.LISTENING || state === S.FINDING) playReference(false);
  else if (state === S.BETWEEN) secondTry();
  else if (state === S.DONE) {
    seq++; // holds auto-advance while you compare
    renderControls();
    if (round.kind === 'interval') return void playPair();
    if (round.kind === 'zigzag') return void zzPlay(round.bpm);
    engine.playNote(round.midi, { dur: NOTE_DUR, vel: 0.85, timbre: round.timbre || settings.timbre });
  }
}

/** Your take, then the target note: an A/B you can hear. Returns when it ends (context time). */
function playBack() {
  if (!lastTake || !engine.running) return engine.running ? engine.now() : 0;
  engine.stopAll();
  const end = playTarget(engine.playTake(lastTake.samples, engine.now() + 0.1) + 0.35);
  quietUntil(end);
  return end;
}

/** What you were aiming at, after your take: the note, or the whole zigzag pattern. Returns when it ends. */
function playTarget(at) {
  if (lastTake.pattern) return playNotes(lastTake.pattern, at, lastTake.bpm, lastTake.timbre);
  return engine.playNote(lastTake.midi, { at, dur: NOTE_DUR, vel: 0.85, timbre: lastTake.timbre });
}

/** A run of notes, one per beat at `bpm`, slightly detached. Returns when the last one ends. */
function playNotes(midis, at, bpm, timbre = settings.timbre, vel = 0.8) {
  const beat = 60 / bpm;
  let end = at;
  midis.forEach((m, i) => {
    end = engine.playNote(m, { at: at + i * beat, dur: Math.max(0.07, beat * 0.88), vel, timbre });
  });
  return end;
}

/** Keep our own playback off the live pitch trace (context time). */
function quietUntil(t) {
  soundUntil = Math.max(soundUntil, performance.now() + (t - engine.now()) * 1000 + 300);
}

function hearMe() {
  if (!lastTake || ![S.DONE, S.BETWEEN].includes(state)) return;
  seq++; // hold auto-advance while you listen; Next / Try again carries on
  renderControls();
  playBack();
}

/** After a judged note: play it back if the setting asks, and say how long to wait before moving on. */
function autoPlayBack(ok) {
  if (!lastTake || settings.playback === 'off' || (ok && settings.playback !== 'always')) return 0;
  const start = engine.now() + 0.6; // after the result sound
  const end = playTarget(engine.playTake(lastTake.samples, start) + 0.35);
  quietUntil(end);
  return (end - engine.now()) * 1000;
}

function mainAction() {
  if (state === S.IDLE) start();
  else if (state === S.BETWEEN) secondTry();
  else if (state === S.DONE) {
    if (round && round.kind === 'zigzag' && !round.solved) return zzRetry(); // until it's clean
    begin();
  }
}

function skip() {
  if (state === S.IDLE || !engine.running) return;
  engine.stopAll();
  if (round && round.kind === 'zigzag' && zzStats.current) {
    zzStats.current = null; // Skip leaves the pattern for a new one
    store.saveZigzag(zzStats);
  }
  if (round && round.kind === 'calibrate' && !practice) {
    return startPractice(Math.round((settings.low + settings.high) / 2), 'Starting from the middle of your range.');
  }
  begin();
}

// ---------------------------------------------------------------- practice

/** First run: the singer's own comfortable note becomes the starting point. */
function calibrate() {
  round = { kind: 'calibrate', tryNo: 1 };
  lampSet('');
  holdBar(false);
  listen();
}

function setHome(ev) {
  const freqs = ev.frames.map((f) => f.freq).sort((a, b) => a - b);
  const sung = Math.round(69 + 12 * Math.log2(freqs[freqs.length >> 1] / 440));
  const home = Math.max(settings.low, Math.min(settings.high, sung));
  startPractice(home, sung === home ? `Your home note is ${noteName(home)}.` : `You sang ${noteName(sung)}, outside your range setting, so home is ${noteName(home)}.`);
}

function startPractice(home, note) {
  practice = createPractice(home);
  store.savePractice(practice);
  setState(S.DONE);
  lampSet('good', noteName(home));
  sound('good');
  say('Got it', `${note} Practice starts there and widens out one note at a time.`, 'good');
  renderScore();
  after(2400, practiceRound);
}

const today = () => new Date().toLocaleDateString('en-CA'); // local YYYY-MM-DD

function practiceRound() {
  const pick = pickPractice(practice, round ? round.midi : null, Math.random, today());
  round = { kind: pick.stage, review: pick.review, cold: !!pick.cold, midi: pick.midi, freq: midiToFreq(pick.midi), tryNo: 1 };
  lampSet('');
  playReference(false);
}

// "Find it": the note loops whenever you go quiet; the panel shows how close you are.
function listenFind() {
  find = { wait: 0.5, c: null, green: 0, off: 0, gap: 0, idle: 0 };
  setState(S.FINDING);
  say('Find it', 'Sing, and steer until the panel turns green. Then hold it there.', 'go');
}

function findFrame(f, voiced) {
  const dt = engine.frameDt;
  if (find.wait > 0) {
    find.wait -= dt; // let the reference die away in the room
    if (find.wait <= 0) setCue('go', 'Sing', 'steer to green');
    return;
  }
  if (!voiced) {
    find.gap += dt;
    find.idle += dt;
    if (find.gap > 0.15 && find.c !== null) {
      Object.assign(find, { c: null, green: 0 });
      setCue('go', 'Sing', 'steer to green');
    }
    if (find.idle > FIND_IDLE) playReference(false);
    return;
  }
  find.gap = 0;
  find.idle = 0;
  if (find.c === null) lampSet(''); // the live colour takes over from the cue
  const c = toCents(f.freq);
  find.c = find.c === null ? c : find.c + (c - find.c) * 0.4;
  if (Math.abs(c) <= settings.tol) {
    find.green += dt;
    find.off = 0;
  } else if ((find.off += dt) > 0.08) {
    find.green = 0;
  }
  if (find.green >= FIND_HOLD) found();
}

function found() {
  recordFind(practice, round.midi);
  store.savePractice(practice);
  holdBar(false);
  setState(S.DONE);
  lampSet('good', 'found it');
  sound('good');
  say('Found it', `That's ${noteName(round.midi)}. Now land on it cold — no steering.`, 'good');
  renderScore();
  after(1800, practiceRound);
}

/** A landing's colour in the panel: good, bad (wrong pitch) or warn (right pitch, poor onset). */
const landTone = (res) => (res.ok ? 'good' : res.verdict === 'flat' || res.verdict === 'sharp' ? 'bad' : 'warn');
/** …and its one word. */
const landWord = (res) =>
  ({
    hit: 'landed',
    flat: 'under',
    sharp: 'over',
    scoop: res.scoop && res.scoop.dir === 'down' ? 'slid down' : 'scooped up',
    unsteady: 'unsteady',
    octave: 'wrong octave',
  })[res.verdict];

// "Land it": one short note, judged on where it starts as much as where it settles.
function judgeLand(ev) {
  const res = evaluateAttempt(ev.frames, ev.t0, round.freq, settings);
  if (!res.valid) return unreadable();
  const d = describe(res, round.midi);
  const tone = landTone(res);
  const word = landWord(res);

  const out = recordLand(practice, round.midi, res.ok, { low: settings.low, high: settings.high, need: settings.landStreak, today: today() });
  store.savePractice(practice);
  cleanStreak = res.ok ? cleanStreak + 1 : 0;

  const name = noteName(round.midi);
  const n = practice.notes[round.midi];
  const tail =
    {
      unlocked: () => `${name} is solid. New note: ${noteName(out.midi)}.`,
      mastered: () => `${name} is solid.`,
      complete: () => `${name} is solid — that's your whole range. From here it's mixed review; widen the range in Settings when it gets easy.`,
      demoted: () => `${name} has slipped, so it's back in focus.`,
      refind: () => `Let's find ${name} again with the live colour.`,
    }[out.event] ||
    (() => {
      if (n.stage === 'land') return `${name}: ${n.streak} of ${settings.landStreak} in a row.`;
      return res.ok ? `${name} still holds.` : `${name}: one more miss and it's back in focus.`;
    });

  setState(S.DONE);
  lampSet(tone, word);
  verdictSound(res, ['unlocked', 'mastered', 'complete'].includes(out.event));
  say(d.title, `${d.detail} ${tail()}`, tone === 'warn' ? 'ok' : tone);
  renderScore();
  const back = autoPlayBack(res.ok);
  after(back ? back + 900 : res.ok ? 1500 : 2800, practiceRound);
}

/** Show a verdict colour/word in the practice panel (or blank it). Clears any cue. */
function lampSet(tone, text = '') {
  cue = { kind: '', word: '', sub: '' };
  const el = $('lamp');
  el.style.backgroundColor = '';
  el.dataset.tone = tone;
  el.dataset.cue = '';
  $('lampText').textContent = text;
  $('lampSub').textContent = '';
  renderCover();
}

/** The big word in the middle panel: kind 'wait' (not yet) or 'go' (your turn). */
function setCue(kind, word, sub = '') {
  cue = { kind, word, sub };
  const el = $('lamp');
  el.style.backgroundColor = '';
  el.dataset.tone = '';
  el.dataset.cue = kind;
  $('lampText').textContent = word;
  $('lampSub').textContent = sub;
  renderCover();
}

/** Live colour while finding: green inside the window, through amber, to red far out. */
function lampLive() {
  const el = $('lamp');
  const bar = $('holdBar');
  bar.style.transition = 'none';
  bar.style.width = `${Math.min(100, (find.green / FIND_HOLD) * 100)}%`;
  if (find.c === null) return; // the cue is showing
  const off = Math.abs(find.c);
  const far = Math.max(0, Math.min(1, (off - settings.tol) / (settings.tol * 3)));
  el.style.backgroundColor = `hsl(${Math.round(152 * (1 - far))} 62% ${Math.round(34 + 4 * far)}%)`;
  $('lampText').textContent = off <= settings.tol ? 'hold' : find.c < 0 ? '▲ higher' : '▼ lower';
}

// ---------------------------------------------------------------- focus

/** The sounds focus mode rotates through: every instrument, one piano. */
const rotationSounds = () => SOUNDS.map((s) => s.id).filter((id) => id !== 'sine' && id !== 'salamander');

function focusMidi() {
  const m = settings.focusNote ?? (practice ? practice.home : Math.round((settings.low + settings.high) / 2));
  return Math.max(settings.low, Math.min(settings.high, m));
}

function nextFocusSound(prev) {
  if (!settings.focusRotate) return settings.timbre;
  if (!focusQueue.length) {
    focusQueue = rotationSounds().sort(() => Math.random() - 0.5);
    if (focusQueue[0] === prev && focusQueue.length > 1) focusQueue.push(focusQueue.shift()); // no back-to-back repeat
  }
  return focusQueue.shift();
}

/** One rep: the focus note, in the next sound of the rotation. */
async function focusRound() {
  if (settings.pocket) {
    const mine0 = seq;
    if (!pocket) pocketStart();
    else if (Date.now() - pocket.noteStart >= settings.pocketMinutes * 60000) {
      setState(S.PLAYING); // keep the mic shut while the change is announced
      await pocketNextNote();
      if (mine0 + 1 !== seq || !engine.running) return;
    }
  }
  const midi = focusMidi();
  const timbre = nextFocusSound(round && round.timbre);
  round = { kind: 'focus', midi, freq: midiToFreq(midi), timbre, tryNo: 1 };
  scopeMode = 'idle';
  lampSet('');
  setState(S.PLAYING);
  say('Listen…', `${soundName(timbre)}.`);
  const mine = seq;
  // Fetch this note in every sound of the rotation (a few files), not whole instruments.
  await Promise.race([engine.prepare(settings.focusRotate ? rotationSounds() : [timbre], midi), new Promise((r) => setTimeout(r, 5000))]);
  if (mine !== seq || !engine.running) return; // stopped or switched while loading
  playReference(false);
}

function judgeFocus(ev) {
  const res = evaluateAttempt(ev.frames, ev.t0, round.freq, settings);
  if (!res.valid) return unreadable();
  const d = describe(res, round.midi);
  const tone = landTone(res);
  const word = landWord(res);

  const byNote = (focusStats[round.midi] ||= {});
  const st = (byNote[round.timbre] ||= { n: 0, clean: 0 });
  st.n++;
  if (res.ok) st.clean++;
  store.saveFocus(focusStats);
  focusSession.n++;
  if (res.ok) focusSession.clean++;
  focusSession.streak = res.ok ? focusSession.streak + 1 : 0;

  setState(S.DONE);
  lampSet(tone, word);
  verdictSound(res);
  say(d.title, `${d.detail} ${soundName(round.timbre)}: ${st.clean} of ${st.n} clean.`, tone === 'warn' ? 'ok' : tone);
  renderScore();
  const back = autoPlayBack(res.ok);
  after(back ? back + 900 : res.ok ? 1500 : 2800, focusRound);
}

/** Jump to focus mode on a note (from the practice ladder). */
function focusOn(midi) {
  settings.focusNote = midi;
  store.saveSettings(settings);
  syncSettings();
  focusQueue = [];
  if (mode === 'focus') {
    if (state !== S.IDLE && engine.running) {
      engine.stopAll();
      begin();
    }
    renderScore();
  } else setMode('focus');
}

// ---------------------------------------------------------------- pocket mode

/** "B♭3" → "B flat 3", for speech. */
const spoken = (m) => noteName(m).replace('♭', ' flat ').replace('♯', ' sharp ').replace(/\s+/g, ' ');

function speak(text) {
  try {
    if (!window.speechSynthesis) return false;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.95;
    speechSynthesis.speak(u);
    return true;
  } catch {
    return false;
  }
}

async function wakeLock() {
  try {
    if (pocket && navigator.wakeLock && document.visibilityState === 'visible') pocket.lock = await navigator.wakeLock.request('screen');
  } catch {
    /* not supported, or refused: the screen may sleep */
  }
}

function pocketStart() {
  pocket = { noteStart: Date.now(), done: new Set([focusMidi()]), tick: setInterval(pocketTick, 1000), lock: null };
  wakeLock();
  $('pocket').hidden = false;
  pocketTick();
}

function pocketEnd() {
  if (!pocket) return;
  clearInterval(pocket.tick);
  if (pocket.lock) pocket.lock.release().catch(() => {});
  pocket = null;
  $('pocket').hidden = true;
  pocketTick();
  renderScore();
}

/** Pocket's next note: one not yet done this session, untried and weakest first. */
function pocketPick() {
  const cur = focusMidi();
  let pool = practice ? [...practice.order] : [];
  if (pool.length < 2) {
    pool = [];
    for (let d = 0; d <= settings.high - settings.low; d++) for (const m of [cur + d, cur - d]) if (m >= settings.low && m <= settings.high && !pool.includes(m)) pool.push(m);
  }
  pool = pool.filter((m) => m !== cur && m >= settings.low && m <= settings.high);
  if (!pool.length) return cur;
  let fresh = pool.filter((m) => !pocket.done.has(m));
  if (!fresh.length) {
    pocket.done = new Set([cur]);
    fresh = pool;
  }
  const score = (m) => {
    const s = Object.values(focusStats[m] || {}).reduce((a, r) => ({ n: a.n + r.n, clean: a.clean + r.clean }), { n: 0, clean: 0 });
    return s.n ? s.clean / s.n : -1; // untried first
  };
  return fresh.reduce((best, m) => (score(m) < score(best) ? m : best), fresh[0]);
}

async function pocketNextNote() {
  const m = pocketPick();
  pocket.done.add(m);
  pocket.noteStart = Date.now();
  settings.focusNote = m;
  store.saveSettings(settings);
  syncSettings();
  focusQueue = [];
  focusSession = { n: 0, clean: 0, streak: 0 };
  say(`New note: ${noteName(m)}`, 'Pocket mode moved on.');
  if (!speak(`New note. ${spoken(m)}`)) sound('great');
  pocketTick();
  renderScore();
  await new Promise((r) => setTimeout(r, 2200));
}

const POCKET_HINT = $('pocketHint').textContent;

function pocketTick() {
  $('btnPocketLock').hidden = !(pocket && $('pocket').hidden);
  if (!pocket) {
    $('pocketHint').textContent = POCKET_HINT;
    return;
  }
  const left = Math.max(0, settings.pocketMinutes * 60000 - (Date.now() - pocket.noteStart));
  const t = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
  $('pocketNote').textContent = noteName(focusMidi());
  $('pocketNext').textContent = `new note in ${t} · ${focusSession.clean}/${focusSession.n} clean`;
  $('pocketHint').textContent = `Pocket mode on: ${noteName(focusMidi())}, new note in ${t}.`;
}

// Hold the unlock button for 1.2 s to leave the locked screen (the session keeps running).
{
  const btn = $('pocketUnlock');
  let timer = null;
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
    $('pocketHold').style.transition = 'none';
    $('pocketHold').style.width = '0';
  };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    $('pocketHold').style.transition = 'width 1.2s linear';
    $('pocketHold').style.width = '100%';
    timer = setTimeout(() => {
      cancel();
      $('pocket').hidden = true;
      pocketTick();
    }, 1200);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, cancel));
  // Everything else on the locked screen is swallowed.
  $('pocket').addEventListener('pointerdown', (e) => e.target.closest('#pocketUnlock') || e.preventDefault());
  $('pocket').addEventListener('click', (e) => e.stopPropagation());
}
onClick('btnPocketLock', () => {
  if (!pocket) return;
  $('pocket').hidden = false;
  pocketTick();
});
document.addEventListener('visibilitychange', () => {
  if (pocket && document.visibilityState === 'visible') wakeLock(); // the lock drops when the page is hidden
});

function renderFocus() {
  const midi = focusMidi();
  const byNote = focusStats[midi] || {};
  const rows = Object.entries(byNote)
    .map(([id, s]) => ({ id, name: soundName(id), ...s, pct: s.clean / s.n }))
    .sort((a, b) => a.pct - b.pct || b.n - a.n);
  const tot = rows.reduce((a, r) => ({ n: a.n + r.n, clean: a.clean + r.clean }), { n: 0, clean: 0 });
  const sum = `<p class="focus-sum"><b>${noteName(midi)}</b> · this session <b>${focusSession.clean}</b> of ${focusSession.n} clean · run <b>${focusSession.streak}</b>${
    tot.n ? ` · all time <b>${Math.round((tot.clean / tot.n) * 100)}%</b> of ${tot.n}` : ''
  }</p>`;
  if (!rows.length) {
    $('focusBody').innerHTML = `${sum}<p class="empty">Press Start. Each rep plays ${noteName(midi)} on ${settings.focusRotate ? 'a different instrument' : soundName(settings.timbre)}; the sounds you miss most will rise to the top here.</p>`;
    return;
  }
  const row = (r) => {
    const color = r.pct < 0.5 ? 'var(--bad)' : r.pct < 0.8 ? 'var(--warn)' : 'var(--good)';
    return `<tr><td class="name">${r.name}</td><td><span class="bar"><i style="--w:${Math.round(r.pct * 100)}%;--c:${color}"></i><em>${Math.round(r.pct * 100)}%</em></span></td><td class="num">${r.clean}/${r.n}</td></tr>`;
  };
  $('focusBody').innerHTML = `${sum}<div class="table-wrap"><table><thead><tr><th>Sound · hardest first</th><th>Clean</th><th class="num">Reps</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>`;
}

// ---------------------------------------------------------------- solfège (intervals)

/** The intervals being drilled, smallest first; never empty. */
function ivSelected() {
  const ids = INTERVALS.map((i) => i.id).filter((id) => (settings.ivSet || []).includes(id));
  return ids.length ? ids : store.DEFAULTS.ivSet;
}

/** How many of the drilled pairs are memorized: { known, total }. */
function ivProgress() {
  const pairs = intervalPairs(ivSelected(), settings.ivDir);
  return { known: pairs.filter((p) => memorized(ivStats[p.key])).length, total: pairs.length };
}

/** The key for the next rep in solfège ('iv') or zigzag ('zz') mode: fixed, or random and changing every rep or every 5. */
function nextKey(which) {
  const setting = String(settings[`${which}Key`]);
  const cur = keyNow[which];
  if (/^\d+$/.test(setting)) {
    const tonic = Number(setting);
    keyNow[which] = { tonic, left: 0 };
    return { tonic, fresh: !cur || cur.tonic !== tonic };
  }
  if (cur && cur.left > 0) {
    cur.left--;
    return { tonic: cur.tonic, fresh: false };
  }
  let tonic;
  do tonic = Math.floor(Math.random() * 12);
  while (cur && tonic === cur.tonic);
  keyNow[which] = { tonic, left: (setting === 'every1' ? 1 : 5) - 1 };
  return { tonic, fresh: true };
}

/**
 * One rep, in two rounds, both sung:
 *   1. "fa ↑ ?" — you hear fa and sing both notes: fa, then the one it goes
 *      to, from memory. Your second note is what memorizes the pair.
 *   2. "fa ↑ la" — the pair plays with its syllables, then you sing both on
 *      them ("fa", "la"). Can be switched off.
 */
function intervalRound() {
  const pairs = intervalPairs(ivSelected(), settings.ivDir);
  const k = nextKey('iv');
  const prev = round && round.pair ? round.pair.key : null;
  let pair = null;
  let place = null;
  for (let i = 0; i < 30 && !place; i++) {
    pair = pickPair(pairs, ivStats, prev);
    place = placePair(pair, k.tonic, settings.low, settings.high);
  }
  if (!place) place = placePair(pair, k.tonic, 36, 84); // a range too narrow for this pair: sing it anyway
  round = { kind: 'interval', pair, key: { tonic: k.tonic, scale: 'major' }, ref: place.midi1, midi: place.midi2, freq: midiToFreq(place.midi2), tryNo: 1, phase: 1, keyEnd: 0 };
  lastTake = null;
  scopeMode = 'idle';
  holdBar(false);
  lampSet('');
  setState(S.PLAYING);
  const end = playKey(k.fresh);
  const where = k.fresh ? `New key: ${keyLabel(round.key)}.` : `Still in ${keyLabel(round.key)}.`;
  const from = SOLFEGE[pair.from];
  // With one interval picked you know which it is; with several, the prompt says.
  const which = ivSelected().length > 1 ? ` · ${IV[pair.iv].name.toLowerCase()}` : '';
  setCue('ask', ivAsk(), `${keyLabel(round.key)}${which}`);
  say(`${from} ${pair.dir === 'up' ? 'up' : 'down'} to…?`, `${where} You'll hear ${from}. Sing it, then the note it goes ${pair.dir} to.`);
  after((end - engine.now()) * 1000 + 350, () => playReference(false));
}

/** The panel's question for round 1: "fa ↑ ?". */
const ivAsk = () => `${SOLFEGE[round.pair.from]} ${round.pair.dir === 'up' ? '↑' : '↓'} ?`;
/** What to sing, as the mic opens: round 1 hides the second syllable, round 2 shows both. */
const ivSingCue = () => (round.phase === 1 ? ivAsk() : `${SOLFEGE[round.pair.from]} · ${SOLFEGE[round.pair.to]}`);

/** Round 2: the pair with its syllables, then you sing both on them. */
function ivRound2() {
  if (!round || round.kind !== 'interval') return begin();
  round.phase = 2;
  round.tryNo = 2;
  lastTake = null;
  playReference(false);
}

/** The pair from `at`, the panel naming each note as it sounds. Returns when it ends (context time). */
function ivPlayPair(at, timbre) {
  const p = round.pair;
  engine.playNote(round.ref, { at, dur: 0.9, vel: 0.85, timbre });
  const end = engine.playNote(round.midi, { at: at + 1, dur: NOTE_DUR, vel: 0.85, timbre });
  after((at - engine.now()) * 1000, () => setCue('wait', SOLFEGE[p.from], 'listen'));
  after((at + 1 - engine.now()) * 1000, () => setCue('wait', SOLFEGE[p.to], 'listen'));
  return end;
}

/** Set the key: a I–IV–V–I cadence when it's new, else just the tonic chord. Returns when it ends (context time). */
function playKey(full) {
  engine.stopAll();
  const timbre = settings.timbre;
  const t0 = engine.now() + 0.12;
  let intro;
  if (full) intro = keyContext(round.key, 'cadence');
  else {
    const t = 53 + pc(round.key.tonic - 53); // do somewhere in F3–E4, as in keyContext
    intro = { events: [{ notes: [t - 12, t, t + 4, t + 7], at: 0, dur: 1 }], length: 1 };
  }
  for (const e of intro.events) for (const n of e.notes) engine.playNote(n, { at: t0 + e.at, dur: e.dur, vel: e.notes.length > 1 ? 0.32 : 0.6, timbre });
  round.keyEnd = t0 + intro.length;
  quietUntil(round.keyEnd);
  return round.keyEnd;
}

/** The pair as a melody, first note then second. Returns when it ends (context time). */
function playPair(vel = 0.85) {
  engine.stopAll();
  const timbre = settings.timbre;
  const at = engine.now() + 0.1;
  engine.playNote(round.ref, { at, dur: 0.9, vel, timbre });
  const end = engine.playNote(round.midi, { at: at + 1, dur: NOTE_DUR, vel, timbre });
  quietUntil(end);
  return end;
}

/**
 * Both rounds: you sang a two-note phrase. Each note is lined up with its
 * target (a missing or extra note doesn't shift the other). Round 1's second
 * note is the recall: on the right syllable (within ±50¢) it counts toward
 * memorizing the pair; elsewhere, the syllable it landed nearest is logged.
 * Clean means both notes inside your in-tune window.
 */
function judgeInterval(ev) {
  const p = round.pair;
  const sung = segmentNotes(ev.frames);
  if (!sung.length) return unreadable();
  const r = matchPattern([round.ref, round.midi], sung, { anyOctave: settings.anyOctave });
  const [a, b] = r.notes;
  const [from, to] = [SOLFEGE[p.from], SOLFEGE[p.to]];
  const inTune = (x) => x.sung !== null && Math.abs(Math.round(x.cents)) <= settings.tol; // judged on the number you see
  const clean = inTune(a) && inTune(b); // the two notes decide it; a stray fragment (slide, voice break) doesn't
  const strays = r.extra ? ` (${r.extra} extra sound${r.extra > 1 ? 's' : ''} between them ignored)` : '';
  const recallOk = b.ok;
  const sangDeg = b.sung === null ? -1 : nearestSyllable(b.sung, round.key.tonic);
  const first = round.phase === 1;

  const before = ivProgress();
  // Round 1 is the recall; round 2 (with the answer shown) only counts as singing.
  const { nowMemorized } = recordRep(ivStats, p, first ? (recallOk ? p.to : sangDeg) : null, clean);
  store.saveIntervals(ivStats);
  const after_ = ivProgress();
  round.allMemorized = round.allMemorized || (before.known < before.total && after_.known === after_.total);
  if (first) {
    ivSession.n++;
    if (recallOk) ivSession.ok++;
    ivSession.streak = recallOk ? ivSession.streak + 1 : 0;
  }

  const cents = (c) => `${c < 0 ? '−' : '+'}${Math.abs(Math.round(c))}¢`;
  const noteText = (x, syl) => (x.sung === null ? `${syl} missing` : x.ok ? `${syl} ${cents(x.cents)}` : `${syl}: sang ${SOLFEGE[nearestSyllable(x.sung, round.key.tonic)]}`);
  const tone = clean ? 'good' : recallOk && a.ok ? 'warn' : 'bad';
  const tail = nowMemorized ? ` ${p.label} memorized: ${MEMORIZED} in a row. ${after_.known} of ${after_.total} pairs.` : '';
  let title;
  let detail;
  if (first && !recallOk) {
    title = `It was ${to}`;
    detail = `${b.sung === null ? `No second note heard.` : `You went to ${SOLFEGE[sangDeg]}.`} ${p.label}: ${walk(p)}.`;
  } else if (clean) {
    title = first ? `Yes: ${p.label}` : `Clean: ${p.label}`;
    detail = `Both in tune (${cents(a.cents)}, ${cents(b.cents)})${strays}.${tail}`;
  } else {
    title = `${p.label}, but off`;
    const off = [a, b].map((x, i) => (x.sung === null ? `${i ? to : from} was missing` : !inTune(x) ? `${i ? to : from} ${cents(x.cents)}` : '')).filter(Boolean);
    detail = `${off.join(', ')}. In tune is within ±${settings.tol}¢.${tail}`;
  }

  setState(S.DONE);
  lampSet(tone, p.label); // the answer, revealed
  $('lampSub').textContent = `${noteText(a, from)} · ${noteText(b, to)}`;
  if (clean) sound(nowMemorized ? 'great' : 'good');
  else {
    const worst = [a, b].filter((x) => x.sung !== null).sort((x, y) => Math.abs(y.cents) - Math.abs(x.cents))[0];
    sound(worst ? 'off' : 'again', { dir: worst && worst.cents < 0 ? -1 : 1 });
  }
  say(title, detail, tone === 'warn' ? 'ok' : tone);
  renderScore();
  // Your take and then the pair (per the playback setting), then round 2 or the next pair.
  const back = autoPlayBack(clean);
  const next = first && settings.ivEcho ? ivRound2 : ivNext;
  after(back ? back + 500 : clean ? 1300 : 2600, next);
}

function ivNext() {
  const p = round.pair;
  lampSet('', p.label);
  $('lampSub').textContent = walk(p);
  if (round.allMemorized) {
    const sel = ivSelected();
    const name = sel.length > 1 ? 'these intervals' : IV[sel[0]].name.toLowerCase();
    lampSet('good', 'memorized');
    $('lampSub').textContent = `every ${name} pair`;
    sound('great');
    say(`Every ${name} pair memorized`, `Keep going to review them, or ${ivSuggestion(sel)}`, 'good');
    if (settings.auto) after(5000, intervalRound);
    return;
  }
  if (settings.auto) after(600, intervalRound);
  else say(p.label, `${walk(p)}. Press Next for another.`);
}

/** What to drill after every pair of `sel` is memorized: the family sibling, then the family mixed, then the next family. */
function ivSuggestion(sel) {
  const done = (id) => intervalPairs([id], settings.ivDir).every((p) => memorized(ivStats[p.key]));
  const fams = FAMILIES.filter((f) => f.id !== 'all');
  const fam = fams.find((f) => sel.every((id) => f.ids.includes(id)));
  const lower = (id) => IV[id].name.toLowerCase();
  if (fam) {
    const todo = fam.ids.find((id) => !sel.includes(id) && !done(id));
    if (todo) return `pick the next one: ${lower(todo)}. Once it's memorized too, tap Mix: ${fam.label} to tell them apart.`;
    if (sel.length < fam.ids.length) return `tap Mix: ${fam.label} to tell them apart.`;
  }
  const lastFam = fams.findIndex((f) => f.ids.includes(sel[sel.length - 1]));
  const nextFam = fams[(lastFam + 1) % fams.length];
  const first = nextFam.ids.find((id) => !done(id)) || nextFam.ids[0];
  return `move on: pick ${lower(first)}.`;
}

function setIvSet(ids) {
  settings.ivSet = INTERVALS.map((i) => i.id).filter((id) => ids.includes(id));
  store.saveSettings(settings);
  renderIntervals();
}

function initIntervals() {
  $('ivFamilies').innerHTML = FAMILIES.map((f) => `<button type="button" class="btn small" data-fam="${f.id}" aria-pressed="false">${f.label}</button>`).join('');
  $('ivPick').innerHTML = INTERVALS.map((i) => `<button type="button" class="iv-chip" data-iv="${i.id}" aria-pressed="false">${i.name}</button>`).join('');
  $('ivFamilies').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-fam]');
    if (b) setIvSet(FAMILIES.find((f) => f.id === b.dataset.fam).ids);
  });
  $('ivPick').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-iv]');
    if (b) setIvSet([b.dataset.iv]); // one interval at a time; the mix buttons combine them
  });
  onClick('btnResetIntervals', () => {
    if (!Object.keys(ivStats).length || !confirm('Forget which solfège pairs you have memorized?')) return;
    ivStats = {};
    store.saveIntervals(ivStats);
    renderScore();
  });
}

function renderIntervals() {
  const sel = ivSelected();
  for (const b of $('ivFamilies').children) {
    const f = FAMILIES.find((x) => x.id === b.dataset.fam);
    b.setAttribute('aria-pressed', String(f.ids.length === sel.length && f.ids.every((id) => sel.includes(id))));
  }
  for (const b of $('ivPick').children) b.setAttribute('aria-pressed', String(sel.includes(b.dataset.iv)));

  // Every pair being drilled, grouped by interval, with how close each is to memorized.
  const pairs = intervalPairs(sel, settings.ivDir);
  const chip = (p) => {
    const st = ivStats[p.key];
    const known = memorized(st);
    const label = known ? 'memorized' : st && st.recalled ? `${st.streak || 0} of ${MEMORIZED}` : 'new';
    return `<span class="iv-pair ${known ? 'known' : ''}"><b>${p.label}</b><i>${label}</i></span>`;
  };
  $('ivPairs').innerHTML = sel
    .map((id) => {
      const ps = pairs.filter((p) => p.iv === id);
      const known = ps.filter((p) => memorized(ivStats[p.key])).length;
      return `<div class="iv-group"><b>${IV[id].name}</b><span>${known} of ${ps.length} memorized</span></div><div class="iv-pairgrid">${ps.map(chip).join('')}</div>`;
    })
    .join('');

  const rows = pairTable(ivStats);
  if (!rows.length) {
    $('ivLog').innerHTML = `<p class="empty">Nothing yet. A pair is memorized after ${MEMORIZED} right recalls in a row (round 1: your second note on the right syllable); the ones you miss rise to the top, with the syllable you went to instead.</p>`;
    return;
  }
  const bar = (ok, n) => {
    if (!n) return '<span class="muted">–</span>';
    const p = ok / n;
    const color = p < 0.5 ? 'var(--bad)' : p < 0.8 ? 'var(--warn)' : 'var(--good)';
    return `<span class="bar"><i style="--w:${Math.round(p * 100)}%;--c:${color}"></i><em>${ok}/${n}</em></span>`;
  };
  const row = (r) =>
    `<tr><td class="name">${r.key.replace(/([↑↓])/, ' $1 ')} <small>${IV[r.iv].name}</small></td><td>${r.memorized ? '<span class="tag easy">memorized</span>' : `<span class="tag new">${r.streak || 0} of ${MEMORIZED}</span>`}</td><td>${bar(r.recallOk, r.recalled)}</td><td>${bar(r.singOk, r.sung)}</td><td>${r.confused || '–'}</td></tr>`;
  $('ivLog').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Pair</th><th></th><th>Recalled</th><th>Sung clean</th><th>Went to instead</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>`;
}

// ---------------------------------------------------------------- zigzag

/** One rep: (a cadence when the key changes), the pattern at tempo, then you sing it back. */
function zigzagRound() {
  // Master mode: the pattern you were working on, at the speed you reached, comes back
  // after a Stop, a reload or another tab, until it's mastered or you Skip it.
  const cur = settings.zzMaster && zzStats.current;
  let k;
  let pattern;
  if (cur) {
    const fresh = !keyNow.zz || keyNow.zz.tonic !== cur.tonic;
    keyNow.zz = { tonic: cur.tonic, left: 0 };
    k = { tonic: cur.tonic, fresh };
    pattern = { degs: cur.degs, midis: cur.midis, turns: 0 };
  } else {
    k = nextKey('zz');
    pattern = genPattern({ len: settings.zzLen, leap: settings.zzLeap, turns: settings.zzTurns, tonic: k.tonic, low: settings.low, high: settings.high });
  }
  round = { kind: 'zigzag', pattern, key: { tonic: k.tonic, scale: 'major' }, midi: pattern.midis[0], freq: midiToFreq(pattern.midis[0]), bpm: settings.zzTempo, tryNo: 1, plays: 0, attempt: 1, solved: false };
  // Master mode: this pattern stays, climbing from the start tempo, until it's clean and at speed at the goal.
  if (settings.zzMaster) {
    const start = Math.min(settings.zzTempo, settings.zzGoal);
    round.master = { tempo: start, start, goal: settings.zzGoal, step: 1 + settings.zzStep / 100, fails: 0 };
    // Resuming: keep the speed you reached (under today's goal and step settings).
    if (cur) Object.assign(round.master, { tempo: Math.min(cur.tempo, settings.zzGoal), start: Math.min(cur.start, settings.zzGoal) });
  }
  if (round.master) round.bpm = round.master.tempo;
  lastTake = null;
  scopeMode = 'idle';
  holdBar(false);
  lampSet('');
  zzView(null);
  if (!k.fresh) return playReference(false);
  setState(S.PLAYING);
  const end = playKey(true);
  say(`Key of ${keyLabel(round.key)}`, cur ? `Back to your pattern, at ♩ ${round.bpm}.` : 'Hear the key. The pattern comes next.');
  setCue('wait', 'Wait', 'hear the key');
  after((end - engine.now()) * 1000 + 450, () => playReference(false));
}

/** A note's name in this key: its solfège if it's in the scale, else its letter name. */
function zzName(midi) {
  const m = Math.round(midi);
  const i = [0, 2, 4, 5, 7, 9, 11].indexOf(pc(m - round.key.tonic));
  return i >= 0 ? SOLFEGE[i] : noteName(m);
}

function judgeZigzag(ev) {
  const p = round.pattern;
  const n = p.midis.length;
  const sung = segmentNotes(ev.frames, { expect: n }); // told how many notes, it keeps up with fast singing
  if (!sung.length) return unreadable();
  const r = matchPattern(p.midis, sung, { anyOctave: settings.anyOctave });
  const clean = r.right === n && r.extra === 0;
  const sangAt = sungTempo(sung);
  const m = round.master;
  // In master mode you must also sing at the step's speed (85% of it or faster).
  const fastEnough = !m || (sangAt !== null && sangAt >= MASTER_SPEED * round.bpm);
  const passed = clean && fastEnough;
  const first = round.attempt === 1;

  let tempoNote = '';
  let mastered = false;
  let nextBpm = round.bpm;
  if (m) {
    const nm = masteryNext(m, passed);
    mastered = nm.mastered;
    nextBpm = nm.tempo;
    round.master = nm;
    if (passed && !mastered) tempoNote = nextBpm >= m.goal ? ` Next: ♩ ${nextBpm}, the goal.` : ` Next: ♩ ${nextBpm} (+${settings.zzStep}%).`;
    else if (!passed) tempoNote = ` Again at ♩ ${round.bpm}: you keep this speed.`;
  } else if (settings.zzAdapt && first) {
    // Tempo: only a pattern's first try moves the staircase, and a clean one only
    // if it was heard once (a replay makes it easier). Retries never move it.
    if (clean && round.plays > 1) tempoNote = ' You replayed it, so the tempo stays.';
    else {
      const next = nextTempo(settings.zzTempo, zzRun, clean);
      zzRun = next.run;
      if (next.tempo !== settings.zzTempo) tempoNote = ` Tempo ${next.tempo > settings.zzTempo ? 'up' : 'down'}: ♩ = ${next.tempo}.`;
      settings.zzTempo = next.tempo;
      store.saveSettings(settings);
      syncSettings();
    }
  }
  const best = passed && (m || (first && round.plays === 1)) && round.bpm > (zzStats.best || 0);
  if (best) zzStats.best = round.bpm;
  if (mastered) zzStats.mastered = (zzStats.mastered || 0) + 1;
  // Remember the pattern and the speed you reached, so a Stop doesn't send you back to the start.
  if (m) zzStats.current = mastered ? null : { degs: p.degs, midis: p.midis, tonic: round.key.tonic, tempo: round.master.tempo, start: round.master.start };
  zzStats.log.push({ ts: Date.now(), bpm: round.bpm, sang: sangAt, tonic: round.key.tonic, degs: p.degs, ok: r.notes.map((x) => x.ok), extra: r.extra, attempt: round.attempt, mastered });
  store.saveZigzag(zzStats);
  // Session score: in master mode, patterns mastered; otherwise patterns clean on their first try.
  if (m) {
    if (mastered) zzSession.mastered = (zzSession.mastered || 0) + 1;
  } else if (first) {
    zzSession.n++;
    if (clean) zzSession.clean++;
    zzSession.streak = clean ? zzSession.streak + 1 : 0;
  }
  round.solved = m ? mastered : clean;
  round.passed = passed;

  const wrong = r.notes
    .map((x, i) => (x.ok ? '' : x.sung === null ? `note ${i + 1} (${zzName(x.target)}) was missing` : `note ${i + 1}: you sang ${zzName(x.sung)}, it was ${zzName(x.target)}`))
    .filter(Boolean);
  const off = r.notes.filter((x) => x.ok).map((x) => Math.abs(x.cents));
  const tuning = off.length ? ` Notes you got were ${Math.round(off.reduce((a, b) => a + b, 0) / off.length)}¢ off on average.` : '';
  const extra = r.extra ? ` ${r.extra} extra note${r.extra > 1 ? 's' : ''}.` : '';
  const pace = m && sangAt ? ` You sang ♩ ${sangAt}.` : '';

  let title;
  let body;
  if (mastered) {
    title = `Mastered at ♩ ${round.bpm}`;
    body = `All ${n} notes, at speed (you sang ♩ ${sangAt}). New pattern next.`;
  } else if (clean && !fastEnough) {
    title = 'Right notes — faster';
    body = `You sang ♩ ${sangAt || '?'}; this step is ♩ ${round.bpm}. Come in after the clicks and keep their pulse.${tempoNote}`;
  } else if (clean) {
    title = `Clean at ♩ ${round.bpm}`;
    body = `All ${n} notes right.${pace}${tempoNote}${!m && !first ? ` Got it on try ${round.attempt}.` : ''}`;
  } else {
    title = `${r.right} of ${n} notes`;
    body = `${`${wrong.join('; ')}.`.replace(/^./, (c) => c.toUpperCase())}${extra}${tuning}${pace}${tempoNote} Same pattern again${m ? '' : " until it's clean"} — Skip for a new one.`;
  }
  const tone = passed ? 'good' : clean || r.right >= n - 1 ? 'warn' : 'bad';

  setState(S.DONE);
  lampSet(tone, mastered ? 'mastered' : clean ? (fastEnough ? (best ? 'new best' : 'clean') : 'too slow') : `${r.right} of ${n}`);
  $('lampSub').textContent = m ? zzLadderText(round.bpm) : `♩ ${round.bpm}`;
  zzView(p, r);
  if (passed) sound(mastered || best ? 'great' : 'good');
  else if (clean) sound('wobble'); // right notes, not at speed
  else {
    const miss = r.notes.find((x) => !x.ok && x.sung !== null);
    if (miss) sound('off', { dir: miss.cents < 0 ? -1 : 1 });
    else sound('again');
  }
  say(title, body, passed ? 'good' : tone === 'warn' ? 'ok' : 'bad');
  renderScore();

  // After a miss: your take (per the playback setting), then the pattern slowly
  // with the playhead sweeping the roll; then the same pattern again (at its next
  // step in master mode), or a new one once it's done.
  let t = engine.now() + 0.6;
  if (lastTake && (settings.playback === 'always' || (!passed && settings.playback === 'miss'))) t = engine.playTake(lastTake.samples, t) + 0.4;
  if (!clean) t = zzPlay(Math.min(round.bpm, Math.max(70, round.bpm * 0.5)), t) + 0.3;
  quietUntil(t);
  round.bpm = nextBpm; // the next try's tempo
  // Master mode carries straight on (a little faster after a clean try); no tap needed.
  if (settings.auto || m) after((t - engine.now()) * 1000 + (passed ? 700 : 1500), round.solved ? zigzagRound : zzRetry);
}

/** "♩ 130 · step 3 of 7 → 240": where this pattern is on its way to the goal. */
function zzLadderText(bpm) {
  const steps = ladder(round.master.start, round.master.goal, round.master.step);
  const i = Math.max(0, steps.findIndex((t) => t >= bpm));
  return `♩ ${bpm} → ♩ ${round.master.goal} · step ${i + 1} of ${steps.length}`;
}

/** The same pattern again, at its own tempo, until you sing it clean. */
function zzRetry() {
  if (!round || round.kind !== 'zigzag') return begin();
  round.attempt++;
  round.tryNo = 2;
  round.solved = false;
  lampSet('');
  zzView(null); // by ear again: the roll comes back with your result
  playReference(false);
}

/** The pattern at `bpm`, with the playhead sweeping across the piano roll. Returns when it ends (context time). */
function zzPlay(bpm, at = engine.now() + 0.1) {
  const midis = round.pattern.midis;
  const beat = 60 / bpm;
  const end = playNotes(midis, at, bpm);
  midis.forEach((_, i) => after((at + i * beat - engine.now()) * 1000, () => zzHighlight(i, beat)));
  after((end - engine.now()) * 1000, () => zzHighlight(-1));
  quietUntil(end);
  return end;
}

const ROLL = { W: 600, H: 300, GUT: 76, PAD: 4 };

/** Light note i's block and sweep the playhead across its column over one beat (i < 0: done). */
function zzHighlight(i, beat = 0) {
  const view = $('zzView');
  const blocks = view.querySelectorAll('[data-i]');
  for (const g of blocks) g.classList.toggle('now', Number(g.dataset.i) === i);
  const head = view.querySelector('.pr-head');
  if (!head) return;
  if (i < 0) return void head.classList.remove('on');
  const colW = (ROLL.W - ROLL.GUT) / blocks.length;
  if (i === 0) {
    head.style.transition = 'none';
    head.style.transform = 'translateX(0px)';
    void head.getBoundingClientRect(); // start the sweep from the left edge
  }
  head.classList.add('on');
  head.style.transition = `transform ${beat}s linear`;
  head.style.transform = `translateX(${(i + 1) * colW}px)`;
}

/**
 * The pattern as a piano roll, read left to right like a DAW: a row per
 * semitone (scale notes labelled in solfège, the ones between them thin and
 * dark like black keys, so a half step is two touching rows), a block per
 * note, and once you have sung, a bar in each column at the pitch you sang.
 */
function zzView(p, r = null) {
  const el = $('zzView');
  if (!p) {
    el.innerHTML = '';
    return;
  }
  const { W, H, GUT, PAD } = ROLL;
  const n = p.midis.length;
  const tonic = round.key.tonic;
  const sung = r ? r.notes.map((x) => x.sung).filter((m) => m !== null) : [];
  const L = rollLayout(p.midis, sung, { tonic, top: PAD, height: H - 2 * PAD });
  const colW = (W - GUT) / n;
  const x = (i) => GUT + i * colW;
  const isDo = (m) => pc(m - tonic) === 0;

  const grid = L.rows
    .map((row) => {
      const cls = `pr-row${row.inKey ? (isDo(row.m) ? ' pr-do' : '') : ' pr-black'}`;
      const label = row.inKey ? `<text x="${GUT - 10}" y="${row.y + row.h / 2}" class="pr-label${isDo(row.m) ? ' pr-do' : ''}">${zzName(row.m)}</text>` : '';
      return `<rect x="${GUT}" y="${row.y}" width="${W - GUT}" height="${row.h}" class="${cls}"/>${label}`;
    })
    .join('');
  const cols = Array.from({ length: n - 1 }, (_, i) => `<line x1="${x(i + 1)}" y1="${PAD}" x2="${x(i + 1)}" y2="${H - PAD}" class="pr-col"/>`).join('');
  const blocks = p.midis
    .map((m, i) => {
      const row = L.rows.find((rw) => rw.m === m);
      const res = r && r.notes[i];
      const cls = !res ? '' : res.ok ? ' ok' : res.sung === null ? ' missing' : ' bad';
      let mark = '';
      if (res && res.sung !== null) {
        const y = L.yOf(res.sung);
        mark = `<rect x="${x(i) + colW * 0.16}" y="${y - 4}" width="${colW * 0.68}" height="8" rx="4" class="pr-sung${res.ok ? ' ok' : ' bad'}"/>`;
        if (!res.ok) {
          const below = y > row.y + row.h / 2;
          mark += `<text x="${x(i) + colW / 2}" y="${below ? y + 26 : y - 14}" class="pr-tag">${zzName(res.sung)}</text>`;
        }
      }
      return `<g data-i="${i}"><rect x="${x(i) + 6}" y="${row.y + 1.5}" width="${colW - 12}" height="${Math.max(5, row.h - 3)}" rx="6" class="pr-note${cls}"/>${mark}</g>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Piano roll of the pattern: ${p.degs.map(degName).join(', ')}">${grid}${cols}${blocks}<rect class="pr-head" x="${GUT - 2}" y="0" width="4" height="${H}" rx="2"/></svg>`;
}

function renderZigzag() {
  const out = $('zzTempoOut');
  out.textContent = `♩ ${settings.zzTempo} · ${(settings.zzTempo / 60).toFixed(1)}/s`;
  const master = settings.zzMaster;
  $('zzTempoLabel').textContent = master ? 'Start tempo (each note is a beat)' : 'Tempo (each note is a beat)';
  $('rowZzGoal').hidden = !master;
  $('rowZzStep').hidden = !master;
  $('rowZzAdapt').hidden = master;
  const recent = zzStats.log.slice(-20).reverse();
  if (master) {
    // The current pattern's ladder, with the step it's on.
    const m = round && round.kind === 'zigzag' && round.master;
    const start = m ? m.start : Math.min(settings.zzTempo, settings.zzGoal);
    const goal = m ? m.goal : settings.zzGoal;
    const steps = ladder(start, goal, 1 + settings.zzStep / 100);
    const at = m ? Math.max(0, steps.findIndex((t) => t >= round.bpm)) : -1;
    const now = m ? ` · now <b>♩ ${round.bpm}</b> (step ${at + 1} of ${steps.length})` : ` · ${steps.length} steps`;
    $('zzSum').innerHTML = `Each pattern climbs from ♩ ${start} to ♩ ${goal}, +${settings.zzStep}% per clean try${now}. Mastered <b>${zzSession.mastered || 0}</b> this session, <b>${zzStats.mastered || 0}</b> in all · fastest at speed <b>${zzStats.best ? `♩ ${zzStats.best}` : '–'}</b>`;
  } else {
    $('zzSum').innerHTML = `Fastest clean: <b>${zzStats.best ? `♩ ${zzStats.best}` : '–'}</b> · this session <b>${zzSession.clean}</b> of ${zzSession.n} clean first time · run <b>${zzSession.streak}</b>`;
  }
  if (!recent.length) {
    $('zzLog').innerHTML = master
      ? '<p class="empty">Press Start. A pattern plays, four clicks keep its pulse, and you sing it back at that speed. Clean and at speed, it comes back 20% faster; at the goal, it\'s mastered and a new one starts. Every try shows here.</p>'
      : '<p class="empty">Press Start. Each pattern plays once at the tempo above; sing it back at your own pace. Miss one and it repeats until you sing it clean. Every try shows here with the wrong notes marked.</p>';
    return;
  }
  const row = (e) => {
    const time = new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const notes = e.degs
      .map((d, i) => {
        const arrow = i ? `<i>${d > e.degs[i - 1] ? '↗' : '↘'}</i>` : '';
        return `${arrow}<span class="${e.ok[i] ? '' : 'bad'}">${degName(d)}</span>`;
      })
      .join('');
    const right = e.ok.filter(Boolean).length;
    const clean = right === e.ok.length && !e.extra;
    const again = e.mastered ? '<i class="zz-try zz-mastered">mastered</i>' : e.attempt > 1 ? `<i class="zz-try">try ${e.attempt}</i>` : '';
    const sang = e.sang ? `<small>sang ${e.sang}</small>` : '';
    return `<div class="zz-row"><span class="r ${clean ? 'first' : 'miss'}">${right}/${e.ok.length}</span><span class="n">♩ ${e.bpm}${sang}</span><span class="zz-notes">${again}${notes}</span><span class="t">${time}</span></div>`;
  };
  $('zzLog').innerHTML = `<div class="hist">${recent.map(row).join('')}</div>`;
}

// ---------------------------------------------------------------- analyzer

/** Analyzer mode: no reference, no scoring, just your pitch against the nearest note. */
function freeRun() {
  round = null;
  review = null;
  scopeMode = 'free';
  freePts = [];
  freeCenter = Math.round((settings.low + settings.high) / 2);
  freeShown = '';
  holdBar(false);
  lampSet('');
  setState(S.FREE);
  say('Sing or play', 'Your pitch shows live against the nearest note. Play a note on your piano, then sing it and compare the two lines.');
  renderScope();
}

function freeTick() {
  const now = lastFrame.t;
  const recent = freePts.filter((p) => now - p.t < 0.12).map((p) => p.m).sort((a, b) => a - b);
  const m = recent.length ? recent[recent.length >> 1] : null;
  if (m !== null) freeCenter += (Math.round(m) - freeCenter) * 0.06;
  scope.drawFree(freePts, now, freeCenter, settings.tol, FREE_SPAN);
  if (m === null) {
    readout(null);
    $('status').dataset.tone = '';
    return;
  }
  const near = Math.round(m);
  readout(100 * (m - near), noteName(near));
  const off = Math.abs(100 * (m - near));
  if (freeShown !== noteName(near)) {
    freeShown = noteName(near);
    $('status').textContent = freeShown;
  }
  $('status').dataset.tone = off <= settings.tol ? 'good' : off <= settings.tol * 2 ? 'ok' : 'bad';
}

function setMode(next) {
  if (next === mode) return;
  if (next !== 'focus') pocketEnd();
  if (window.speechSynthesis) speechSynthesis.cancel();
  zzView(null);
  mode = next;
  settings.mode = next;
  store.saveSettings(settings);
  renderMode();
  if (state === S.IDLE || !engine.running) return;
  engine.stopAll();
  holdBar(false);
  round = null;
  begin();
}

function renderMode() {
  document.body.dataset.mode = mode;
  $('modePractice').setAttribute('aria-selected', String(mode === 'practice'));
  $('modeTest').setAttribute('aria-selected', String(mode === 'test'));
  $('modeFree').setAttribute('aria-selected', String(mode === 'free'));
  $('modeFocus').setAttribute('aria-selected', String(mode === 'focus'));
  $('modeIntervals').setAttribute('aria-selected', String(mode === 'intervals'));
  $('modeZigzag').setAttribute('aria-selected', String(mode === 'zigzag'));
  renderControls();
  if (state === S.IDLE) {
    if (mode === 'practice') say('Find the note. Then land on it.', 'One note at a time, starting where your voice sits. The range widens as you nail each one.');
    else if (mode === 'focus') say(`Focus: ${noteName(focusMidi())}`, 'One note on repeat, a different instrument each time. Pick the note below, or tap any note under Practice → Your notes.');
    else if (mode === 'zigzag') say('Hear the zigzag. Sing it back.', 'Short patterns that keep changing direction, played fast. Sing each one back at your own pace; the tempo rises as you get them right.');
    else if (mode === 'intervals') say('Pick an interval. Learn its solfège.', 'Each rep shows a syllable, like re ↑ ?. Pick the one your interval away, hear the first note, sing the second, then sing both syllables on the notes. Choose the interval below.');
    else if (mode === 'free') say('Just the analyzer', 'No notes from the app and no scoring. Press Start, then play your own piano and sing — your pitch shows live against the nearest note.');
    else say('Hear a note. Sing it back.', 'Your first try is blind. Miss it, and the pitch analyzer switches on for a second try.');
  }
  renderScope();
  renderScore();
}

function micError(err) {
  if (err.name === 'NotAllowedError' || err.name === 'SecurityError') return 'Microphone access is blocked. Allow it for this site in your browser settings, then press Start.';
  if (err.name === 'NotFoundError') return 'No microphone was found. Plug one in and press Start.';
  if (err.name === 'Unsupported') return 'This browser can’t run the pitch analyzer. Use a current Chrome, Safari, Firefox or Edge, over HTTPS.';
  return `Couldn't start audio (${err.message || err.name}).`;
}

// ---------------------------------------------------------------- rendering

function renderControls() {
  document.body.dataset.state = state;
  const main = $('btnMain');
  main.textContent = { idle: 'Start', playing: 'Playing…', asking: 'Name it…', listening: 'Listening…', capturing: 'Listening…', finding: 'Listening…', between: 'Try again', done: { intervals: 'Next pair', zigzag: round && round.kind === 'zigzag' && !round.solved ? (round.master ? (round.passed ? 'Faster' : 'Again') : 'Try again') : 'Next pattern' }[mode] || 'Next note', free: 'Listening…' }[state];
  main.disabled = ![S.IDLE, S.BETWEEN, S.DONE].includes(state);
  $('btnReplay').disabled = !(round && round.midi && [S.ASKING, S.LISTENING, S.FINDING, S.BETWEEN, S.DONE].includes(state));
  $('btnSkip').disabled = state === S.IDLE || state === S.FREE;
  $('btnHear').disabled = !(lastTake && [S.DONE, S.BETWEEN].includes(state));
  $('btnStop').disabled = state === S.IDLE;

  let badge = mode === 'free' ? 'Analyzer' : 'Ready';
  if (state === S.FREE) badge = 'Analyzer · live';
  if (round && round.kind === 'test') badge = `Try ${round.tryNo} · ${round.tryNo === 1 ? 'blind' : 'analyzer'}`;
  else if (round && round.kind === 'calibrate') badge = 'Home note';
  else if (round && round.kind === 'focus') badge = `${noteName(round.midi)} · ${soundName(round.timbre)}`;
  else if (round && round.kind === 'interval') badge = round.pair.label;
  else if (round && round.kind === 'zigzag') badge = `${round.pattern.midis.length} notes · ♩ ${round.bpm}${round.master ? ` → ${round.master.goal}` : ''}${!round.master && round.attempt > 1 ? ` · try ${round.attempt}` : ''}`;
  else if (round) badge = `${noteName(round.midi)} · ${round.kind === 'find' ? 'find it' : round.cold ? 'cold check' : round.review ? 'review' : 'land it'}`;
  $('tryBadge').textContent = badge;
  const key = $('keyBadge');
  key.hidden = !(round && round.key);
  if (round && round.key) key.textContent = keyLabel(round.key);
}

/** Test mode's middle panel: the blind-try cover, which also carries the WAIT / SING cue. */
function renderCover() {
  const base = { idle: mode === 'free' ? 'Press Start to see your pitch' : 'Switches on after a miss', blind: 'Try 1 is blind — trust your ear' }[scopeMode];
  const over = scopeMode === 'live' && cue.kind === 'wait'; // on try 2, cover the analyzer until it's your turn
  const el = $('scopeCover');
  el.hidden = !(base || over);
  el.dataset.cue = cue.kind;
  el.toggleAttribute('data-over', over);
  $('coverBig').textContent = cue.kind ? cue.word : '';
  $('coverText').textContent = cue.kind ? cue.sub : base || '';
}

function renderScope() {
  renderCover();
  $('scopeLabel').textContent = { idle: 'Pitch analyzer', blind: 'Pitch analyzer · off', review: 'Try 1 · what you sang', live: 'Live', free: 'Live · nearest note' }[scopeMode];
  if (scopeMode === 'review' && review) {
    scope.drawReview(review, settings.tol);
    readout(review.cents, 'settled');
  } else if (scopeMode !== 'live' && scopeMode !== 'free') {
    scope.clear();
    readout(null);
  }
}

function readout(cents, word = '') {
  const c = cents === null ? null : Math.round(cents);
  const off = Math.abs(c);
  $('readCents').textContent = c === null ? '' : `${c < 0 ? '−' : '+'}${off}¢`;
  $('readNote').textContent = c === null ? '' : word || (off <= settings.tol ? 'in tune' : c < 0 ? 'flat' : 'sharp');
  $('readout').dataset.tone = c === null ? '' : off <= settings.tol ? 'good' : off <= settings.tol * 2 ? 'warn' : 'bad';
}

function holdBar(on, secs = 1) {
  const bar = $('holdBar');
  bar.style.transition = 'none';
  bar.style.width = '0';
  if (!on) return;
  void bar.offsetWidth;
  bar.style.transition = `width ${secs}s linear`;
  bar.style.width = '100%';
}

function tick() {
  requestAnimationFrame(tick);
  const db = lastFrame ? 20 * Math.log10(Math.max(lastFrame.rms, 1e-6)) : -120;
  meter += (Math.max(0, Math.min(1, (db + 60) / 50)) - meter) * 0.3;
  $('meterFill').style.width = `${(meter * 100).toFixed(1)}%`;

  if (state === S.FINDING) lampLive();
  if (state === S.FREE && lastFrame) return freeTick();
  if (scopeMode !== 'live' || !lastFrame) return;
  scope.drawLive(livePts, lastFrame.t, settings.tol, liveMark, LIVE_SPAN);
  const head = livePts[livePts.length - 1];
  readout(head && lastFrame.t - head.t < 0.15 ? head.c : null);
}

const pctText = (p) => (p === null ? '–' : `${Math.round(p * 100)}%`);
const centsText = (c) => (c === null ? '–' : `${Math.round(c)}¢`);

function renderScore() {
  const session = log.filter((r) => r.ts >= sessionStart);
  const now = store.summarize(session);
  if (mode === 'practice') {
    const solid = practice ? practice.order.filter((m) => practice.notes[m].stage === 'mastered').length : 0;
    $('chipA').textContent = solid;
    $('chipALabel').textContent = solid === 1 ? 'note solid' : 'notes solid';
    $('chipB').textContent = cleanStreak;
  } else if (mode === 'focus') {
    $('chipA').textContent = focusSession.n ? pctText(focusSession.clean / focusSession.n) : '–';
    $('chipALabel').textContent = 'clean';
    $('chipB').textContent = focusSession.streak;
  } else if (mode === 'zigzag') {
    $('chipA').textContent = zzSession.n ? pctText(zzSession.clean / zzSession.n) : '–';
    $('chipALabel').textContent = 'clean';
    $('chipB').textContent = zzSession.streak;
  } else if (mode === 'intervals') {
    $('chipA').textContent = ivSession.n ? pctText(ivSession.ok / ivSession.n) : '–';
    $('chipALabel').textContent = 'right';
    $('chipB').textContent = ivSession.streak;
  } else {
    $('chipA').textContent = pctText(now.pct);
    $('chipALabel').textContent = 'first try';
    $('chipB').textContent = now.streak;
  }
  renderPractice();
  renderFocus();
  renderIntervals();
  renderZigzag();

  const recs = statsScope === 'session' ? session : log;
  const s = statsScope === 'session' ? now : store.summarize(log);
  const cell = (value, label, small) => `<div class="stat"><b>${value}</b><span>${label}</span><small>${small}</small></div>`;
  $('stats').innerHTML = [
    cell(pctText(s.pct), 'First try', `${s.first} of ${s.n} rounds`),
    cell(s.second, 'Second try', `saved ${s.second} of ${s.second + s.miss}`),
    cell(s.miss, 'Missed', 'both tries'),
    cell(centsText(s.avgErr), 'Avg error', 'on first tries'),
    cell(s.up + s.down, 'Scoops', `↗ ${s.up} up · ↘ ${s.down} down`),
    cell(s.streak, 'Streak', `best ${s.best}`),
  ].join('');

  renderNoteLog(recs);
  renderHistory();
}

function renderPractice() {
  if (!practice) {
    $('practiceBody').innerHTML = '<p class="empty">Press Start and sing any comfortable note. Practice builds outward from there, one note at a time.</p>';
    return;
  }
  const notes = [...practice.order].sort((a, b) => a - b);
  const solid = notes.filter((m) => practice.notes[m].stage === 'mastered').length;
  const focus = learning(practice);
  const chip = (m) => {
    const n = practice.notes[m];
    const label = { find: 'find', land: `land ${n.streak || 0}/${settings.landStreak}`, mastered: 'solid' }[n.stage];
    const dots = n.recent.map((ok) => (ok ? '●' : '○')).join('');
    return `<button type="button" class="pnote ${n.stage}${m === focus ? ' focus' : ''}${m === practice.home ? ' home' : ''}" data-midi="${m}" title="Focus on ${noteName(m)}"><b>${noteName(m)}</b><i>${label}</i><em>${dots}</em></button>`;
  };
  $('practiceBody').innerHTML = `<p class="practice-sum"><b>${solid}</b> solid · <b>${notes.length}</b> of ${settings.high - settings.low + 1} unlocked · range ${noteName(notes[0])}–${noteName(notes[notes.length - 1])}</p>
    <div class="ladder">${notes.map(chip).join('')}</div>`;
}

function renderNoteLog(recs) {
  const mode = $('groupBy').value;
  const groups = store.groupStats(recs, mode);
  if (!groups.length) {
    $('noteLog').innerHTML = `<p class="empty">${
      mode === 'degree' && recs.length ? 'Turn on “Establish a key first” to log scale degrees.' : 'Nothing logged yet. Notes you miss most will rise to the top.'
    }</p>`;
    return;
  }
  const row = (g) => {
    const tag = g.n < 3 ? ['new', 'new'] : g.pct < 0.5 ? ['hard', 'hard'] : g.pct < 0.8 ? ['mid', 'so-so'] : ['easy', 'easy'];
    const color = g.pct < 0.5 ? 'var(--bad)' : g.pct < 0.8 ? 'var(--warn)' : 'var(--good)';
    const bias = g.bias === null ? '–' : Math.abs(g.bias) < 5 ? 'centred' : `${Math.round(Math.abs(g.bias))}¢ ${g.bias < 0 ? 'flat' : 'sharp'}`;
    return `<tr>
      <td class="name">${g.label}</td>
      <td><span class="tag ${tag[0]}">${tag[1]}</span></td>
      <td><span class="bar"><i style="--w:${Math.round(g.pct * 100)}%;--c:${color}"></i><em>${pctText(g.pct)}</em></span></td>
      <td class="num">${g.first}/${g.n}</td>
      <td class="num">${centsText(g.avgErr)}</td>
      <td>${bias}</td>
      <td class="num">${g.scoops}</td>
    </tr>`;
  };
  $('noteLog').innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Note</th><th></th><th>First try</th><th class="num">Hits</th><th class="num">Avg err</th><th>Tendency</th><th class="num">Scoops</th></tr></thead>
    <tbody>${groups.map(row).join('')}</tbody></table></div>`;
}

function tryText(t) {
  if (!t) return '';
  const abs = Math.abs(Math.round(t.cents));
  const scoop = t.scoop ? (t.scoop === 'up' ? ' · scooped up' : ' · slid down') : '';
  if (t.v === 'hit') return `${t.cents < 0 ? '−' : '+'}${abs}¢${scoop}`;
  if (t.v === 'flat' || t.v === 'sharp') return `${abs >= 150 ? `${(abs / 100).toFixed(1)} st` : `${abs}¢`} ${t.v}${scoop}`;
  if (t.v === 'scoop') return `${t.scoop === 'up' ? 'scooped up' : 'slid down'} from ${Math.abs(t.from)}¢ ${t.scoop === 'up' ? 'under' : 'over'}`;
  if (t.v === 'octave') return 'wrong octave';
  return `unsteady ±${Math.round(t.spread)}¢`;
}

function renderHistory() {
  const rows = log.slice(-15).reverse();
  if (!rows.length) {
    $('history').innerHTML = '<p class="empty">Your rounds will show up here.</p>';
    return;
  }
  const label = { first: '1st try', second: '2nd try', miss: 'missed' };
  $('history').innerHTML = `<div class="hist">${rows
    .map((r) => {
      const time = new Date(r.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const ctx = r.key ? ` · ${degreeLabel(r.key.scale, r.degree)} of ${keyLabel(r.key)}` : '';
      return `<div class="hist-row"><span class="n">${noteName(r.midi)}</span><span class="r ${r.result}">${label[r.result]}</span><span class="d">${tryText(r.tries[0])}${ctx}</span><span class="t">${time}</span></div>`;
    })
    .join('')}</div>`;
}

// ---------------------------------------------------------------- settings

const FIELDS = [
  ['setAnyOctave', 'anyOctave'],
  ['setTol', 'tol'],
  ['setHold', 'hold'],
  ['setScoop', 'scoopThr'],
  ['setScoopMs', 'scoopMs'],
  ['setStrict', 'strictOnset'],
  ['setStreak', 'landStreak'],
  ['setGap', 'gap'],
  ['setClicks', 'clicks'],
  ['setKeyMode', 'keyMode'],
  ['setKeyTonic', 'keyTonic'],
  ['setKeyScale', 'keyScale'],
  ['setKeyIntro', 'keyIntro'],
  ['setTimbre', 'timbre'],
  ['setBright', 'brightPiano'],
  ['setSounds', 'sounds'],
  ['setPlayback', 'playback'],
  ['setAuto', 'auto'],
  ['setSpeakerFix', 'speakerFix'],
  ['setPocket', 'pocket'],
  ['setPocketMin', 'pocketMinutes'],
  ['ivDir', 'ivDir'],
  ['ivKey', 'ivKey'],
  ['ivEcho', 'ivEcho'],
  ['zzLen', 'zzLen'],
  ['zzLeap', 'zzLeap'],
  ['zzTurns', 'zzTurns'],
  ['zzKey', 'zzKey'],
  ['zzTempo', 'zzTempo'],
  ['zzAdapt', 'zzAdapt'],
  ['zzMaster', 'zzMaster'],
  ['zzGoal', 'zzGoal'],
  ['zzStep', 'zzStep'],
];

function fillSelect(el, options) {
  el.innerHTML = options.map(([value, text]) => `<option value="${value}">${text}</option>`).join('');
}

function syncSettings() {
  for (const [id, key] of FIELDS) {
    const el = $(id);
    if (el.type === 'checkbox') el.checked = settings[key];
    else el.value = String(settings[key]);
  }
  $('setPreset').value = settings.rangePreset;
  $('setLow').value = settings.low;
  $('setHigh').value = settings.high;
  for (const id of ['setKeyTonic', 'setKeyScale', 'setKeyIntro']) $(id).disabled = !settings.keyMode;
  $('rowBright').hidden = !(HAS_EARMASTER && settings.timbre === 'piano');
  $('setVolume').value = String(settings.volume);
  $('volumeOut').textContent = String(settings.volume);
  const notes = [];
  for (let m = settings.low; m <= settings.high; m++) notes.push([m, noteName(m)]);
  fillSelect($('focusNote'), notes);
  $('focusNote').value = String(focusMidi());
  $('focusRotate').checked = settings.focusRotate;
  $('setPocketMin').disabled = !settings.pocket;
}

function initSettings() {
  const notes = [];
  for (let m = 36; m <= 84; m++) notes.push([m, noteName(m)]);
  fillSelect($('setLow'), notes);
  fillSelect($('setHigh'), notes);
  fillSelect($('setPreset'), [...Object.entries(RANGES).map(([k, r]) => [k, r.label]), ['custom', 'Custom']]);
  fillSelect($('setKeyTonic'), [['random', 'Random'], ...NOTE_NAMES.map((n, i) => [i, n])]);
  fillSelect($('setTimbre'), SOUNDS.map((s) => [s.id, s.name]));
  const keys = [['every5', 'Random, new every 5 reps'], ['every1', 'Random, new every rep'], ...NOTE_NAMES.map((n, i) => [i, `${n} major`])];
  fillSelect($('ivKey'), keys);
  fillSelect($('zzKey'), keys);
  if (!SOUNDS.some((s) => s.id === settings.timbre)) settings.timbre = 'piano';

  for (const [id, key] of FIELDS) {
    $(id).addEventListener('change', (e) => {
      const el = e.target;
      settings[key] = el.type === 'checkbox' ? el.checked : typeof store.DEFAULTS[key] === 'number' ? Number(el.value) : el.value;
      commit();
      if (key === 'brightPiano') engine.bright = settings.brightPiano;
      if (key === 'pocket' && !settings.pocket) pocketEnd();
      if (key === 'ivKey') keyNow.iv = null; // a new key setting starts a new key
      if (key === 'zzKey') keyNow.zz = null;
      if (key === 'zzTempo') zzRun = 0; // a tempo you set starts a fresh count
      if (['zzLen', 'zzLeap', 'zzTurns', 'zzKey', 'zzMaster'].includes(key) && zzStats.current) {
        zzStats.current = null; // a pattern of the old shape: start a new one
        store.saveZigzag(zzStats);
      }
      if (key === 'timbre' && engine.running) engine.useTimbre(settings.timbre);
      if (key === 'speakerFix' && engine.running) {
        stop(); // the audio route is chosen when audio starts
        say('Stopped', 'Press Start to use the new speaker setting.');
      }
    });
  }
  $('setPreset').addEventListener('change', (e) => {
    settings.rangePreset = e.target.value;
    const r = RANGES[e.target.value];
    if (r) Object.assign(settings, { low: r.low, high: r.high });
    commit();
  });
  // Keep at least a major third between the ends of a custom range.
  $('setLow').addEventListener('change', (e) => {
    settings.low = Math.min(Number(e.target.value), 80);
    settings.high = Math.max(settings.high, settings.low + 4);
    settings.rangePreset = 'custom';
    commit();
  });
  $('setHigh').addEventListener('change', (e) => {
    settings.high = Math.max(Number(e.target.value), 40);
    settings.low = Math.min(settings.low, settings.high - 4);
    settings.rangePreset = 'custom';
    commit();
  });
  $('rowSpeakerFix').hidden = !IS_IOS;
  if (!HAS_EARMASTER) $('setTimbre').querySelector('option[value="piano"]').textContent = 'Grand piano';
  syncSettings();
}

function commit() {
  store.saveSettings(settings);
  syncSettings();
  if (scopeMode === 'review') renderScope();
  renderScore();
}

function toggleSettings(open) {
  $('settings').hidden = !open;
  $('btnSettings').setAttribute('aria-expanded', String(open));
}

// ---------------------------------------------------------------- wiring

function onClick(id, fn) {
  $(id).addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur(); // mouse/touch: don't leave Space bound to this button
    fn();
  });
}

onClick('btnMain', mainAction);
onClick('btnReplay', replay);
onClick('btnHear', hearMe);
onClick('btnSkip', skip);
onClick('btnStop', stop);
onClick('btnSettings', () => toggleSettings($('settings').hidden));
onClick('btnReset', () => {
  if (!log.length || !confirm('Clear the whole log and all scores?')) return;
  log = [];
  store.saveLog(log);
  renderScore();
});
onClick('modePractice', () => setMode('practice'));
onClick('modeTest', () => setMode('test'));
onClick('modeFree', () => setMode('free'));
onClick('modeFocus', () => setMode('focus'));
onClick('modeIntervals', () => setMode('intervals'));
onClick('modeZigzag', () => setMode('zigzag'));
$('zzTempo').addEventListener('input', (e) => {
  $('zzTempoOut').textContent = `♩ ${e.target.value} · ${(Number(e.target.value) / 60).toFixed(1)}/s`;
});
onClick('btnResetZigzag', () => {
  if (!zzStats.log.length || !confirm('Clear the zigzag log and your fastest tempo?')) return;
  zzStats = { best: 0, log: [] };
  store.saveZigzag(zzStats);
  renderScore();
});
$('setVolume').addEventListener('input', (e) => {
  settings.volume = Number(e.target.value);
  $('volumeOut').textContent = String(settings.volume);
  engine.setVolume(settings.volume); // live while dragging
});
$('setVolume').addEventListener('change', () => store.saveSettings(settings));
$('focusNote').addEventListener('change', (e) => focusOn(Number(e.target.value)));
$('focusRotate').addEventListener('change', (e) => {
  settings.focusRotate = e.target.checked;
  store.saveSettings(settings);
  focusQueue = [];
  renderScore();
});
$('practiceBody').addEventListener('click', (e) => {
  const chip = e.target.closest('button.pnote');
  if (chip) focusOn(Number(chip.dataset.midi));
});
onClick('btnResetPractice', () => {
  if (!practice || !confirm('Forget your practice progress and pick a new home note?')) return;
  practice = null;
  store.savePractice(null);
  cleanStreak = 0;
  renderScore();
  if (mode === 'practice' && state !== S.IDLE && engine.running) {
    engine.stopAll();
    begin();
  }
});
for (const [id, scopeName] of [['tabSession', 'session'], ['tabAll', 'all']]) {
  onClick(id, () => {
    statsScope = scopeName;
    $('tabSession').setAttribute('aria-selected', String(scopeName === 'session'));
    $('tabAll').setAttribute('aria-selected', String(scopeName === 'all'));
    renderScore();
  });
}
$('groupBy').addEventListener('change', renderScore);

addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('pocket').hidden) return void ($('pocket').hidden = true);
  if (!$('pocket').hidden) return e.preventDefault(); // locked: no shortcuts
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('select, input, button, a')) return;
  else if (e.code === 'Space') {
    e.preventDefault();
    mainAction();
  } else if (e.key === 'r') replay();
  else if (e.key === 'm') hearMe();
  else if (e.key === 's') skip();
});

initSettings();
initIntervals();
if (firstVisit) toggleSettings(true); // pick your range before the first note
renderControls();
renderMode();
requestAnimationFrame(tick);

window.pitchmatch = {
  get mode() {
    return mode;
  },
  get practice() {
    return practice;
  },
  get state() {
    return state;
  },
  get round() {
    return round;
  },
  get log() {
    return log;
  },
};
