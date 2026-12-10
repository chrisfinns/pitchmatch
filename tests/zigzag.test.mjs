import test from 'node:test';
import assert from 'node:assert/strict';
import { genPattern, segmentNotes, matchPattern, nextTempo, degMidi, degName, TEMPO_MAX, TEMPO_MIN } from '../js/zigzag.js';
import { pc, midiToFreq } from '../js/music.js';
import { NoteTracker } from '../js/capture.js';

const DT = 512 / 48000;

/**
 * Pitch frames for a sung phrase. notes: [{ midi, dur, gap = 0 (silence after),
 * glide = 0 (s spent sliding in from the previous note), vib = 0 (± semitones at 5.5 Hz) }]
 */
function sing(notes, { scoop = 0 } = {}) {
  const frames = [];
  let t = 0.5;
  let prev = null;
  for (const n of notes) {
    const end = t + n.dur;
    const start = t;
    while (t < end) {
      let m = n.midi;
      const into = t - start;
      if (prev !== null && n.glide && into < n.glide) m = prev + (n.midi - prev) * (into / n.glide);
      if (scoop && prev === null && into < 0.08) m -= scoop * (1 - into / 0.08);
      if (n.vib) m += n.vib * Math.sin(2 * Math.PI * 5.5 * t);
      frames.push({ t, freq: midiToFreq(m) });
      t += DT;
    }
    t += n.gap || 0;
    prev = n.gap ? null : n.midi;
  }
  return frames;
}
const pitches = (segs) => segs.map((s) => Math.round(s.midi));

test('zigzag: patterns change direction at every note, stay in the key and in range', () => {
  for (let i = 0; i < 300; i++) {
    const tonic = i % 12;
    const p = genPattern({ len: 5, leap: 2, turns: 'every', tonic, low: 45, high: 64 });
    assert.equal(p.midis.length, 5);
    assert.ok(p.midis.every((m) => m >= 45 && m <= 64), `${p.midis} out of range`);
    assert.ok(p.midis.every((m) => [0, 2, 4, 5, 7, 9, 11].includes(pc(m - tonic))), 'out of key');
    for (let k = 1; k < 5; k++) {
      const steps = Math.abs(p.degs[k] - p.degs[k - 1]);
      assert.ok(steps >= 1 && steps <= 2, `move of ${steps} steps`);
    }
    for (let k = 2; k < 5; k++) assert.notEqual(Math.sign(p.degs[k] - p.degs[k - 1]), Math.sign(p.degs[k - 1] - p.degs[k - 2]));
    assert.equal(p.turns, 3);
  }
});

test('zigzag: mixed turns still turn at least once; steps-only never leaps', () => {
  for (let i = 0; i < 200; i++) {
    const p = genPattern({ len: 6, leap: 1, turns: 'mixed', tonic: 7, low: 43, high: 64 });
    assert.ok(p.turns >= 1);
    for (let k = 1; k < 6; k++) assert.equal(Math.abs(p.degs[k] - p.degs[k - 1]), 1);
  }
});

test('zigzag: scale-degree helpers', () => {
  assert.equal(degMidi(0, 0), 0);
  assert.equal(degMidi(60, 2), 64);
  assert.equal(degMidi(60, 7), 72);
  assert.equal(degMidi(60, -1), 59); // ti below
  assert.equal(degName(-1), 'ti');
  assert.equal(degName(9), 'mi');
});

test('segment: detached notes', () => {
  const f = sing([
    { midi: 60, dur: 0.4, gap: 0.12 },
    { midi: 64, dur: 0.35, gap: 0.12 },
    { midi: 62, dur: 0.3, gap: 0.12 },
    { midi: 65, dur: 0.45 },
  ]);
  assert.deepEqual(pitches(segmentNotes(f)), [60, 64, 62, 65]);
});

test('segment: legato, with slides between notes and vibrato', () => {
  const f = sing([
    { midi: 57, dur: 0.45, vib: 0.3 },
    { midi: 60, dur: 0.45, glide: 0.06, vib: 0.3 },
    { midi: 59, dur: 0.4, glide: 0.05, vib: 0.3 },
    { midi: 62, dur: 0.5, glide: 0.07, vib: 0.3 },
    { midi: 60, dur: 0.5, glide: 0.05, vib: 0.3 },
  ]);
  assert.deepEqual(pitches(segmentNotes(f)), [57, 60, 59, 62, 60]);
});

test('segment: a scoop into the first note and one-frame glitches add no notes', () => {
  const f = sing([{ midi: 55, dur: 0.4 }, { midi: 57, dur: 0.4, glide: 0.04 }], { scoop: 2 });
  f[10].freq *= 2; // octave glitch
  f[25].freq /= 1.5;
  assert.deepEqual(pitches(segmentNotes(f)), [55, 57]);
});

test('match: lines up notes even when one is missing or extra', () => {
  const target = [60, 64, 62, 65];
  const exact = matchPattern(target, [60.1, 63.8, 62.2, 65].map((midi) => ({ midi })));
  assert.equal(exact.right, 4);
  const wrong = matchPattern(target, [60, 64, 64, 65].map((midi) => ({ midi })));
  assert.deepEqual(wrong.notes.map((n) => n.ok), [true, true, false, true]);
  assert.equal(Math.round(wrong.notes[2].cents), 200);
  const missing = matchPattern(target, [60, 62, 65].map((midi) => ({ midi })));
  assert.deepEqual(missing.notes.map((n) => n.ok), [true, false, true, true]);
  assert.equal(missing.notes[1].sung, null);
  const extra = matchPattern(target, [60, 61, 64, 62, 65].map((midi) => ({ midi })));
  assert.equal(extra.right, 4);
  assert.equal(extra.extra, 1);
  const octave = matchPattern(target, [72, 76, 74, 77].map((midi) => ({ midi })), { anyOctave: true });
  assert.equal(octave.right, 4);
});

test('tempo: two clean in a row speed up, a miss slows down, within limits', () => {
  let s = { tempo: 100, run: 0 };
  s = nextTempo(s.tempo, s.run, true);
  assert.deepEqual(s, { tempo: 100, run: 1 });
  s = nextTempo(s.tempo, s.run, true);
  assert.deepEqual(s, { tempo: 108, run: 0 });
  s = nextTempo(s.tempo, s.run, false);
  assert.deepEqual(s, { tempo: 97, run: 0 });
  assert.equal(nextTempo(TEMPO_MAX, 1, true).tempo, TEMPO_MAX);
  assert.equal(nextTempo(TEMPO_MIN, 0, false).tempo, TEMPO_MIN);
});

test('phrase capture: gaps between notes keep it going; real silence ends it', () => {
  const tracker = new NoteTracker({ phrase: true, hold: 15 });
  const events = [];
  let frames = null;
  let t = 0;
  // silence, then three notes with short gaps, then a second of silence
  for (const [dur, voiced] of [[0.4, false], [0.4, true], [0.2, false], [0.4, true], [0.3, false], [0.5, true], [1.2, false]]) {
    for (const end = t + dur; t < end; t += DT) {
      const f = { t, freq: voiced ? 220 : 0, clarity: voiced ? 0.97 : 0.2, rms: voiced ? 0.1 : 0.0005 };
      const ev = tracker.step(f, tracker.voiced(f));
      if (ev) {
        events.push(ev.type);
        if (ev.type === 'done') frames = ev.frames;
      }
    }
  }
  assert.deepEqual(events.slice(0, 3), ['armed', 'onset', 'done']); // then it re-arms in the silence; the app has stopped listening by then
  assert.ok(Math.abs(frames.length * DT - 1.3) < 0.05, `${frames.length} voiced frames`);
  // A blip alone is too short to be a phrase.
  const blip = new NoteTracker({ phrase: true, hold: 15 });
  const ev2 = [];
  t = 0;
  for (const [dur, voiced] of [[0.4, false], [0.15, true], [1.2, false]]) {
    for (const end = t + dur; t < end; t += DT) {
      const f = { t, freq: voiced ? 220 : 0, clarity: voiced ? 0.97 : 0.2, rms: voiced ? 0.1 : 0.0005 };
      const ev = blip.step(f, blip.voiced(f));
      if (ev) ev2.push(ev.type);
    }
  }
  assert.deepEqual(ev2, ['armed', 'onset', 'short', 'armed']);
});

// ---- piano-roll layout ---------------------------------------------------

import { rollLayout } from '../js/zigzag.js';

test('roll: a row per semitone, scale notes tall and the rest thin, filling the height', () => {
  // C major: do=60, re=62, mi=64, fa=65
  const L = rollLayout([60, 64, 62, 65], [], { tonic: 0, height: 200 });
  assert.equal(L.lo, 59);
  assert.equal(L.hi, 66);
  assert.deepEqual(L.rows.map((r) => r.m), [66, 65, 64, 63, 62, 61, 60, 59]); // high at the top
  const h = (m) => L.rows.find((r) => r.m === m).h;
  assert.ok(Math.abs(h(61) / h(60) - 0.45) < 1e-9); // C#: thin
  const last = L.rows[L.rows.length - 1];
  assert.ok(Math.abs(last.y + last.h - 200) < 1e-9);
});

test('roll: a half step is two touching rows, a whole step has a strip between', () => {
  const L = rollLayout([64, 65, 62], [], { tonic: 0 });
  const r = (m) => L.rows.find((x) => x.m === m);
  assert.ok(Math.abs(r(65).y + r(65).h - r(64).y) < 1e-9); // fa sits right on mi
  assert.ok(r(63).h > 0 && Math.abs(r(64).y + r(64).h - r(63).y) < 1e-9 && Math.abs(r(63).y + r(63).h - r(62).y) < 1e-9); // mi | (E♭) | re
  assert.ok(L.yOf(65) < L.yOf(64) && L.yOf(64) < L.yOf(62)); // higher = further up
});

test('roll: sung notes stretch the range a little, then clamp', () => {
  const near = rollLayout([60, 62], [57.4], { tonic: 0 });
  assert.equal(near.lo, 57);
  assert.ok(near.yOf(57.4) > near.yOf(58)); // fractional, between rows
  const far = rollLayout([60, 62], [40], { tonic: 0 });
  assert.equal(far.lo, 56); // pad 1 + reach 3
  assert.equal(far.yOf(40), far.yOf(56)); // clamped to the edge
});

// ---- mastering one pattern -------------------------------------------------

import { ladder, masteryNext, sungTempo } from '../js/zigzag.js';

test('ladder climbs a set percentage a step from start to goal', () => {
  assert.deepEqual(ladder(90, 240, 1.2), [90, 108, 130, 156, 187, 224, 240]);
  const slow = ladder(90, 240); // the default: +3%
  assert.equal(slow[1], 93);
  assert.equal(slow[slow.length - 1], 240);
  assert.ok(slow.length > 30 && slow.every((t, i) => !i || t > slow[i - 1])); // small, steady, always rising
  assert.deepEqual(ladder(40, 43, 1.02).slice(0, 3), [40, 41, 42]); // at least +1 a step
  assert.deepEqual(ladder(240, 240), [240]);
  assert.deepEqual(ladder(300, 240), [240]); // a start above the goal is just the goal
});

test('masteryNext: passes climb, the goal masters, two fails step down but not below the start', () => {
  let m = { tempo: 90, start: 90, goal: 240, step: 1.2, fails: 0 };
  m = masteryNext(m, true);
  assert.equal(m.tempo, 108);
  m = masteryNext(m, false);
  assert.deepEqual([m.tempo, m.fails], [108, 1]);
  m = masteryNext(m, false);
  assert.deepEqual([m.tempo, m.fails], [90, 0]);
  m = masteryNext(masteryNext(m, false), false);
  assert.equal(m.tempo, 90); // floor
  m = { tempo: 224, start: 90, goal: 240, step: 1.2, fails: 0 };
  m = masteryNext(m, true);
  assert.equal(m.tempo, 240);
  assert.equal(m.mastered, false);
  assert.equal(masteryNext(m, true).mastered, true);
});

test('sungTempo reads notes a minute from the onsets', () => {
  assert.equal(sungTempo([{ t0: 0 }, { t0: 0.25 }, { t0: 0.5 }, { t0: 0.75 }]), 240);
  assert.equal(sungTempo([{ t0: 1 }]), null);
});

test('a fast sung phrase reads note for note when the reader knows how many to expect', () => {
  const DT = 512 / 48000;
  const p = [57, 60, 58, 62, 59, 64];
  const frames = [];
  const beat = 60 / 420; // 7 notes a second
  for (let t = 0; t < p.length * beat; t += DT) {
    const i = Math.min(p.length - 1, Math.floor(t / beat));
    const u = t - i * beat;
    const m = i > 0 && u < 0.03 ? p[i - 1] + (p[i] - p[i - 1]) * (u / 0.03) : p[i];
    frames.push({ t, freq: 440 * 2 ** ((m + 0.08 * Math.sin(2 * Math.PI * 5.5 * t) - 69) / 12) });
  }
  const sloppy = matchPattern(p, segmentNotes(frames));
  const sharp = matchPattern(p, segmentNotes(frames, { expect: p.length }));
  assert.ok(sloppy.right < p.length, 'without the hint the notes blur together');
  assert.equal(sharp.right, p.length);
  assert.equal(sharp.extra, 0);
  assert.ok(Math.abs(sungTempo(segmentNotes(frames, { expect: p.length })) - 420) < 15);
});
