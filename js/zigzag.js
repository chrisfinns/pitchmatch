// Zigzag: short patterns that keep changing direction, played fast; you sing
// them back. Pure — no DOM, no audio.
//
// Notes that leap up and down quickly tend to split into two lines in the ear
// (a high one and a low one: auditory stream segregation), and at speed the
// ear keeps the up/down shape before the exact pitches. The drill plays a
// pattern, you sing it back at your own pace, and the tempo climbs while you
// get them right (two clean in a row: faster; a miss: slower).

import { pc } from './music.js';
import { SOLFEGE } from './intervals.js';

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
export const TEMPO_MIN = 40;
export const TEMPO_MAX = 480;

/** MIDI note of diatonic index d (0 = do in the octave of `tonic`; 7 = do above). */
export const degMidi = (tonic, d) => tonic + 12 * Math.floor(d / 7) + MAJOR[((d % 7) + 7) % 7];
export const degName = (d) => SOLFEGE[((d % 7) + 7) % 7];

/**
 * One pattern: { degs, midis, turns } where degs are diatonic indexes.
 * opts: { len, leap (largest move, in scale steps: 1 = 2nds, 2 = 3rds, 4 = 5ths),
 *         turns ('every' note, or 'mixed': runs of 1–3 moves), tonic (pitch class), low, high }
 */
export function genPattern({ len = 4, leap = 2, turns = 'every', tonic = 0, low = 43, high = 64 }, rnd = Math.random) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const rel = [0];
    let dir = rnd() < 0.5 ? 1 : -1;
    let run = 0;
    let runLen = 1 + Math.floor(rnd() * 3);
    for (let i = 1; i < len; i++) {
      if (i > 1) {
        run++;
        if (turns === 'every' || run >= runLen) {
          dir = -dir;
          run = 0;
          runLen = 1 + Math.floor(rnd() * 3);
        }
      }
      rel.push(rel[i - 1] + dir * (1 + Math.floor(rnd() * leap)));
    }
    // Place it: every start that keeps the whole pattern inside the range.
    const starts = [];
    for (let d = -21; d <= 70; d++) {
      const ms = rel.map((r) => degMidi(pc(tonic), d + r));
      if (ms.every((m) => m >= low && m <= high)) starts.push(d);
    }
    const loose = attempt >= 30; // a range too narrow for this shape: let it out
    if (!starts.length && !loose) continue;
    if (len >= 4 && !loose && !rel.some((r, i) => i >= 2 && Math.sign(r - rel[i - 1]) !== Math.sign(rel[i - 1] - rel[i - 2]))) continue; // at least one turn
    const d0 = starts.length ? starts[Math.floor(rnd() * starts.length)] : Math.round((low - pc(tonic)) / 12) * 7;
    const degs = rel.map((r) => d0 + r);
    const midis = degs.map((d) => degMidi(pc(tonic), d));
    let turnCount = 0;
    for (let i = 2; i < len; i++) if (Math.sign(midis[i] - midis[i - 1]) !== Math.sign(midis[i - 1] - midis[i - 2])) turnCount++;
    return { degs, midis, turns: turnCount };
  }
  return null;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) / 2;
  return (s[Math.floor(i)] + s[Math.ceil(i)]) / 2;
};

/**
 * Split a sung phrase into notes. frames: voiced only, [{ t, freq }].
 * A note ends at a gap in the voicing, or where the pitch trend leaves it by
 * more than `jump` semitones. The trend is a centred average over `smooth`
 * seconds, about one vibrato cycle, so vibrato cancels out while a step to
 * the next note comes through whole. Glides and scoops leave only fragments
 * shorter than `minDur`, which are dropped; neighbours that end up at the
 * same pitch are merged. Returns [{ t0, t1, midi }] with midi fractional.
 */
export function segmentNotes(frames, { gap = 0.07, jump = 0.5, smooth = 0.15, minDur = 0.08, expect = 0 } = {}) {
  if (!frames.length) return [];
  // Sung fast, notes get shorter than the smoothing window and would blur
  // together. Knowing how many notes the phrase should hold, its length gives
  // the singer's own beat; scale the window to it. (Sung slowly, this changes
  // nothing, so wide vibrato still averages out.)
  if (expect > 1 && frames.length > 1) {
    const beat = (frames[frames.length - 1].t - frames[0].t) / expect;
    smooth = Math.min(smooth, 0.45 * beat);
    minDur = Math.min(minDur, 0.3 * beat);
  }
  const raw = frames.map((f) => 69 + 12 * Math.log2(f.freq / 440));
  const m = raw.map((_, i) => median(raw.slice(Math.max(0, i - 2), i + 3))); // drop 1–2 frame glitches

  // Voiced runs, split at gaps.
  const runs = [];
  let start = 0;
  for (let i = 1; i <= frames.length; i++) {
    if (i === frames.length || frames[i].t - frames[i - 1].t > gap) {
      runs.push([start, i]);
      start = i;
    }
  }

  const segs = [];
  for (const [a, b] of runs) {
    const trend = [];
    let lo = a;
    let hi = a;
    let sum = 0;
    for (let i = a; i < b; i++) {
      while (hi < b && frames[hi].t <= frames[i].t + smooth / 2) sum += m[hi++];
      while (frames[lo].t < frames[i].t - smooth / 2) sum -= m[lo++];
      trend.push(sum / (hi - lo));
    }
    let cur = [a];
    for (let i = a + 1; i < b; i++) {
      const level = median(cur.slice(-25).map((k) => m[k]));
      if (Math.abs(trend[i - a] - level) > jump) {
        segs.push(cur);
        cur = [i];
      } else cur.push(i);
    }
    segs.push(cur);
  }

  const notes = segs
    .map((pts) => ({ t0: frames[pts[0]].t, t1: frames[pts[pts.length - 1]].t, pts }))
    .filter((n) => n.t1 - n.t0 >= minDur);
  const merged = [];
  for (const n of notes) {
    const prev = merged[merged.length - 1];
    const level = (pts) => median(pts.map((k) => m[k]));
    if (prev && Math.abs(level(prev.pts) - level(n.pts)) < 0.5 && n.t0 - prev.t1 <= gap) {
      prev.pts = prev.pts.concat(n.pts);
      prev.t1 = n.t1;
    } else merged.push({ ...n });
  }
  return merged.map((n) => ({ t0: n.t0, t1: n.t1, midi: median(n.pts.map((k) => m[k])) }));
}

/**
 * Line the sung notes up with the pattern (an edit-distance alignment, so a
 * missing or extra note doesn't shift every note after it).
 * Returns { notes: [{ target, sung (midi or null), cents, ok }], right, extra }.
 * A note is right when it's the nearest semitone to the target (within ±50¢).
 */
export function matchPattern(targets, sung, { anyOctave = false } = {}) {
  const diff = (s, t) => {
    let c = 100 * (s - t);
    if (anyOctave) c -= 1200 * Math.round(c / 1200);
    return c;
  };
  const n = targets.length;
  const k = sung.length;
  const MISS = 1.5; // a target with no sung note
  const EXTRA = 1; // a sung note with no target
  const cost = Array.from({ length: n + 1 }, () => new Array(k + 1).fill(0));
  const step = Array.from({ length: n + 1 }, () => new Array(k + 1).fill(''));
  for (let i = 1; i <= n; i++) [cost[i][0], step[i][0]] = [i * MISS, 'miss'];
  for (let j = 1; j <= k; j++) [cost[0][j], step[0][j]] = [j * EXTRA, 'extra'];
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= k; j++) {
      const match = cost[i - 1][j - 1] + Math.min(Math.abs(diff(sung[j - 1].midi, targets[i - 1])) / 100, 3);
      const miss = cost[i - 1][j] + MISS;
      const extra = cost[i][j - 1] + EXTRA;
      const best = Math.min(match, miss, extra);
      cost[i][j] = best;
      step[i][j] = best === match ? 'match' : best === miss ? 'miss' : 'extra';
    }
  }
  const notes = new Array(n);
  let extra = 0;
  for (let i = n, j = k; i > 0 || j > 0; ) {
    const s = step[i][j];
    if (s === 'match') {
      const c = diff(sung[j - 1].midi, targets[i - 1]);
      notes[i - 1] = { target: targets[i - 1], sung: sung[j - 1].midi, cents: c, ok: Math.abs(c) <= 50 };
      i--;
      j--;
    } else if (s === 'miss') {
      notes[i - 1] = { target: targets[i - 1], sung: null, cents: null, ok: false };
      i--;
    } else {
      extra++;
      j--;
    }
  }
  return { notes, right: notes.filter((x) => x.ok).length, extra };
}

/**
 * The tempo staircase: two clean patterns in a row → 8% faster; a miss → 10%
 * slower. It settles where you get about seven in ten right.
 * Returns { tempo, run } (run: clean patterns since the last change).
 */
/** The tempo you sang at, notes a minute, from the onsets of the sung notes; null for fewer than two. */
export function sungTempo(sung) {
  if (sung.length < 2) return null;
  const span = sung[sung.length - 1].t0 - sung[0].t0;
  return span > 0 ? Math.round((60 * (sung.length - 1)) / span) : null;
}

// Mastering one pattern: it stays until you sing it clean, and at speed, at the goal tempo.
export const MASTER_STEP = 1.03; // each clean try speeds it up 3% (the app's default; set per pattern)
export const MASTER_SPEED = 0.85; // you must sing at least this fraction of the step's tempo

/** The tempos one pattern climbs through, start to goal, `step` (e.g. 1.03 = +3%) at a time, at least 1 a step. */
export function ladder(start, goal, step = MASTER_STEP) {
  const out = [Math.min(start, goal)];
  while (out[out.length - 1] < goal) out.push(Math.min(goal, Math.max(out[out.length - 1] + 1, Math.round(out[out.length - 1] * step))));
  return out;
}

/**
 * After a try at the current step. m: { tempo, start, goal, step, fails }. passed =
 * clean and sung fast enough. A pass moves up a step (or masters the pattern
 * at the goal); two fails in a row at one step move down one, never below the start.
 */
export function masteryNext(m, passed) {
  const steps = ladder(m.start, m.goal, m.step);
  const i = Math.max(0, steps.findIndex((t) => t >= m.tempo));
  if (passed) {
    if (i >= steps.length - 1) return { ...m, fails: 0, mastered: true };
    return { ...m, tempo: steps[i + 1], fails: 0, mastered: false };
  }
  if (m.fails + 1 >= 2) return { ...m, tempo: steps[Math.max(0, i - 1)], fails: 0, mastered: false };
  return { ...m, fails: m.fails + 1, mastered: false };
}

export function nextTempo(tempo, run, clean) {
  if (!clean) return { tempo: Math.max(TEMPO_MIN, Math.round(tempo * 0.9)), run: 0 };
  if (run + 1 >= 2) return { tempo: Math.min(TEMPO_MAX, Math.round(tempo * 1.08)), run: 0 };
  return { tempo, run: run + 1 };
}

/**
 * Layout for the piano-roll view: one row per semitone, top (high) to bottom.
 * Scale notes of the key get full-height rows, the notes between them thin
 * rows (like black keys), so a half step (mi–fa, ti–do) shows as two touching
 * rows and a whole step as two rows with a strip between.
 * Returns { lo, hi, rows: [{ m, inKey, y, h }], yOf(m) } where yOf maps a
 * fractional MIDI note to the y of its row's centre (clamped to the range).
 */
export function rollLayout(targets, sung = [], { tonic = 0, top = 0, height = 200, thin = 0.45, pad = 1, reach = 3 } = {}) {
  const inKey = (m) => MAJOR.includes(pc(m - tonic));
  let lo = Math.min(...targets) - pad;
  let hi = Math.max(...targets) + pad;
  // Room for sung notes a little outside the pattern; further ones are clamped to the edge.
  lo = Math.max(lo - reach, Math.min(lo, ...sung.map(Math.floor)));
  hi = Math.min(hi + reach, Math.max(hi, ...sung.map(Math.ceil)));
  const rows = [];
  for (let m = hi; m >= lo; m--) rows.push({ m, inKey: inKey(m), w: inKey(m) ? 1 : thin });
  const unit = height / rows.reduce((a, r) => a + r.w, 0);
  let y = top;
  for (const r of rows) {
    r.y = y;
    r.h = r.w * unit;
    y += r.h;
    delete r.w;
  }
  const at = new Map(rows.map((r) => [r.m, r]));
  const mid = (m) => at.get(m).y + at.get(m).h / 2;
  const yOf = (m) => {
    const c = Math.max(lo, Math.min(hi, m));
    const a = Math.floor(c);
    const b = Math.ceil(c);
    return a === b ? mid(a) : mid(a) + (mid(b) - mid(a)) * (c - a);
  };
  return { lo, hi, rows, yOf };
}
