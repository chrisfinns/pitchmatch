// Solfège drills, one interval at a time. Pure — no DOM, no audio.
//
// You pick an interval; every rep is one of its solfège pairs (minor 3rd:
// re–fa, mi–sol, la–do, ti–re). You're shown the first syllable, recall the
// second, then sing it, until every pair of the interval is memorized
// (MEMORIZED recalls in a row each).
//
// Every pair is two syllables of the major scale (movable do). The interval it
// makes follows one rule: count the syllables for the number (do–mi = a 3rd),
// then look for the scale's two half steps, mi–fa and ti–do, between them;
// each one inside makes the interval a semitone smaller.

import { pc } from './music.js';

export const SOLFEGE = ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
export const MEMORIZED = 3; // recalls in a row that memorize a pair

/** Every interval, smallest first. */
export const INTERVALS = [
  { id: 'm2', semis: 1, name: 'Minor 2nd' },
  { id: 'M2', semis: 2, name: 'Major 2nd' },
  { id: 'm3', semis: 3, name: 'Minor 3rd' },
  { id: 'M3', semis: 4, name: 'Major 3rd' },
  { id: 'P4', semis: 5, name: 'Perfect 4th' },
  { id: 'TT', semis: 6, name: 'Tritone' },
  { id: 'P5', semis: 7, name: 'Perfect 5th' },
  { id: 'm6', semis: 8, name: 'Minor 6th' },
  { id: 'M6', semis: 9, name: 'Major 6th' },
  { id: 'm7', semis: 10, name: 'Minor 7th' },
  { id: 'M7', semis: 11, name: 'Major 7th' },
  { id: 'P8', semis: 12, name: 'Octave' },
];
export const IV = Object.fromEntries(INTERVALS.map((i) => [i.id, i]));
const BY_SEMIS = Object.fromEntries(INTERVALS.map((i) => [i.semis, i]));

/** Quick picks that mix an interval family, once each interval in it is memorized on its own. */
export const FAMILIES = [
  { id: '2', label: '2nds', ids: ['m2', 'M2'] },
  { id: '3', label: '3rds', ids: ['m3', 'M3'] },
  { id: '45', label: '4ths · 5ths', ids: ['P4', 'TT', 'P5'] },
  { id: '6', label: '6ths', ids: ['m6', 'M6'] },
  { id: '7', label: '7ths', ids: ['m7', 'M7'] },
  { id: 'all', label: 'All', ids: INTERVALS.filter((i) => i.id !== 'P8').map((i) => i.id) },
];

/**
 * Every diatonic pair whose interval is in `ids`. dir: 'up' | 'down' | 'both'.
 * A pair: { key, from, to, dir, lo, steps, semis, iv, halves, label }
 *   from / to: scale-degree indexes into SOLFEGE (0 = do)
 *   lo: the lower syllable; steps: scale steps from lo up to the upper one (1–7)
 *   semis: from lo up to the upper note; halves: the half steps inside ('mi–fa', 'ti–do')
 */
export function intervalPairs(ids, dir = 'up') {
  const want = new Set(ids);
  const dirs = dir === 'both' ? ['up', 'down'] : [dir];
  const out = [];
  for (let lo = 0; lo < 7; lo++) {
    for (let steps = 1; steps <= 7; steps++) {
      const hi = lo + steps;
      const a = MAJOR[lo];
      const b = MAJOR[hi % 7] + 12 * Math.floor(hi / 7);
      const iv = BY_SEMIS[b - a];
      if (!iv || !want.has(iv.id)) continue;
      const halves = [];
      for (let p = a; p < b; p++) {
        if (pc(p) === 4) halves.push('mi–fa');
        if (pc(p) === 11) halves.push('ti–do');
      }
      for (const d of dirs) {
        const [from, to] = d === 'up' ? [lo, hi % 7] : [hi % 7, lo];
        out.push({
          key: `${SOLFEGE[from]}${d === 'up' ? '↑' : '↓'}${SOLFEGE[to]}`,
          from,
          to,
          dir: d,
          lo,
          steps,
          semis: b - a,
          iv: iv.id,
          halves,
          label: `${SOLFEGE[from]} ${d === 'up' ? '↑' : '↓'} ${SOLFEGE[to]}`,
        });
      }
    }
  }
  return out;
}

/** The syllables from one note of the pair to the other, and the half steps on the way: "re · mi · fa — mi–fa is a half step". */
export function walk(pair) {
  const names = [];
  for (let i = 0; i <= pair.steps; i++) names.push(SOLFEGE[(pair.lo + i) % 7]);
  if (pair.dir === 'down') names.reverse();
  const h = pair.halves;
  return `${names.join(' · ')} — ${!h.length ? 'all whole steps' : h.length === 1 ? `${h[0]} is a half step` : `${h.join(' and ')} are half steps`}`;
}

/**
 * Where to put a pair in a key: { midi1, midi2 } with both notes in [low, high]
 * if possible, else just the sung note (midi2), else null.
 */
export function placePair(pair, tonic, low, high, rnd = Math.random) {
  const step = pair.dir === 'up' ? pair.semis : -pair.semis;
  const fromPc = MAJOR[pair.from];
  const fits = (both) => {
    const out = [];
    for (let m = 36; m <= 84; m++) {
      if (pc(m - tonic) !== fromPc) continue;
      const m2 = m + step;
      if (m2 < low || m2 > high || m2 < 36 || m2 > 84) continue;
      if (both && (m < low || m > high)) continue;
      out.push({ midi1: m, midi2: m2 });
    }
    return out;
  };
  const options = fits(true).length ? fits(true) : fits(false);
  return options.length ? options[Math.floor(rnd() * options.length)] : null;
}

/** A pair is memorized after MEMORIZED recalls in a row. */
export const memorized = (s) => !!s && (s.streak || 0) >= MEMORIZED;

/** The scale degree (0 = do … 6 = ti) nearest to a sung pitch (fractional MIDI) in the major key on `tonic`. */
export function nearestSyllable(midi, tonic) {
  let best = 0;
  let dist = Infinity;
  for (let oct = -1; oct <= 1; oct++) {
    MAJOR.forEach((step, deg) => {
      const base = tonic + step + 12 * (Math.floor((midi - tonic) / 12) + oct);
      const d = Math.abs(midi - base);
      if (d < dist) [best, dist] = [deg, d];
    });
  }
  return best;
}

/**
 * The next pair to drill, never the same twice in a row. Pairs you haven't
 * memorized come up three times as often, more so the more you've missed them.
 * stats: { [pair.key]: { streak, recent: [1 | 0, …] } }
 */
export function pickPair(pairs, stats = {}, prevKey = null, rnd = Math.random) {
  const pool = pairs.length > 1 ? pairs.filter((p) => p.key !== prevKey) : pairs;
  if (!pool.length) return null;
  const weight = (p) => {
    const s = stats[p.key];
    if (memorized(s)) return 1;
    return 3 + 2 * ((s && s.recent) || []).filter((x) => !x).length;
  };
  const w = pool.map(weight);
  let x = rnd() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) if ((x -= w[i]) <= 0) return pool[i];
  return pool[pool.length - 1];
}

const RECENT = 5;

/**
 * Log one rep. stats: { [pair.key]: { iv, recalled, recallOk, streak, sung, singOk, recent, wrong } }.
 * picked: the syllable index you chose for the second note, or null if you
 * weren't asked; sungOk: true / false, or null if it wasn't sung.
 * Returns { ok, nowMemorized } (nowMemorized: this rep memorized the pair).
 */
export function recordRep(stats, pair, picked, sungOk) {
  const s = (stats[pair.key] ||= { iv: pair.iv, recalled: 0, recallOk: 0, streak: 0, sung: 0, singOk: 0, recent: [], wrong: {} });
  const was = memorized(s);
  let ok = true;
  if (picked !== null) {
    s.recalled++;
    if (picked === pair.to) {
      s.recallOk++;
      s.streak = (s.streak || 0) + 1;
    } else {
      const w = picked >= 0 ? SOLFEGE[picked] : 'nothing';
      s.wrong[w] = (s.wrong[w] || 0) + 1;
      s.streak = 0;
      ok = false;
    }
  }
  if (sungOk !== null) {
    s.sung++;
    if (sungOk) s.singOk++;
    else ok = false;
  }
  s.recent.push(ok ? 1 : 0);
  if (s.recent.length > RECENT) s.recent.shift();
  return { ok, nowMemorized: !was && memorized(s) };
}

/** Rows for the log, one per pair, hardest first: { key, iv, recalled, recallOk, sung, singOk, streak, memorized, confused }. */
export function pairTable(stats) {
  const pct = (ok, n) => (n ? ok / n : 1);
  return Object.entries(stats)
    .map(([key, s]) => {
      const confused = Object.entries(s.wrong || {}).sort((a, b) => b[1] - a[1])[0];
      return { key, ...s, memorized: memorized(s), confused: confused ? confused[0] : null };
    })
    .sort((a, b) => a.memorized - b.memorized || pct(a.recallOk, a.recalled) + pct(a.singOk, a.sung) - (pct(b.recallOk, b.recalled) + pct(b.singOk, b.sung)) || b.recalled - a.recalled);
}
