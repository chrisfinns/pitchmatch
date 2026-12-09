// Solfège ↔ interval drills. Pure — no DOM, no audio.
//
// Every pair is two syllables of the major scale (movable do). The interval it
// makes follows one rule: count the syllables for the number (do–mi = a 3rd),
// then look for the scale's two half steps, mi–fa and ti–do, between them;
// each one inside makes the interval a semitone smaller.

import { pc } from './music.js';

export const SOLFEGE = ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const ORDINAL = ['unison', '2nd', '3rd', '4th', '5th', '6th', '7th', 'octave'];

/** Every interval, smallest first. `spoken` is for text-to-speech; `lyric` is sung on the two notes. */
export const INTERVALS = [
  { id: 'm2', semis: 1, name: 'Minor 2nd', spoken: 'minor second', lyric: ['mi-nor', 'sec-ond'] },
  { id: 'M2', semis: 2, name: 'Major 2nd', spoken: 'major second', lyric: ['ma-jor', 'sec-ond'] },
  { id: 'm3', semis: 3, name: 'Minor 3rd', spoken: 'minor third', lyric: ['mi-nor', 'third'] },
  { id: 'M3', semis: 4, name: 'Major 3rd', spoken: 'major third', lyric: ['ma-jor', 'third'] },
  { id: 'P4', semis: 5, name: 'Perfect 4th', spoken: 'perfect fourth', lyric: ['per-fect', 'fourth'] },
  { id: 'TT', semis: 6, name: 'Tritone', spoken: 'tritone', lyric: ['tri', 'tone'] },
  { id: 'P5', semis: 7, name: 'Perfect 5th', spoken: 'perfect fifth', lyric: ['per-fect', 'fifth'] },
  { id: 'm6', semis: 8, name: 'Minor 6th', spoken: 'minor sixth', lyric: ['mi-nor', 'sixth'] },
  { id: 'M6', semis: 9, name: 'Major 6th', spoken: 'major sixth', lyric: ['ma-jor', 'sixth'] },
  { id: 'm7', semis: 10, name: 'Minor 7th', spoken: 'minor seventh', lyric: ['mi-nor', 'sev-enth'] },
  { id: 'M7', semis: 11, name: 'Major 7th', spoken: 'major seventh', lyric: ['ma-jor', 'sev-enth'] },
  { id: 'P8', semis: 12, name: 'Octave', spoken: 'octave', lyric: ['oc', 'tave'] },
];
export const IV = Object.fromEntries(INTERVALS.map((i) => [i.id, i]));
const BY_SEMIS = Object.fromEntries(INTERVALS.map((i) => [i.semis, i]));

/** Quick picks, one interval family each (practise one family per session). */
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

/** The rule, spelled out for one pair: why re→fa is a minor 3rd. */
export function explain(pair) {
  const names = [];
  for (let i = 0; i <= pair.steps; i++) names.push(SOLFEGE[(pair.lo + i) % 7]);
  if (pair.dir === 'down') names.reverse();
  const iv = IV[pair.iv];
  const kind = pair.iv === 'TT' ? `a tritone (${pair.steps === 3 ? 'augmented 4th' : 'diminished 5th'})` : pair.iv === 'P8' ? 'an octave' : `a ${iv.name.toLowerCase()}`;
  const inside = !pair.halves.length ? 'no half step inside' : pair.halves.length === 1 ? `the ${pair.halves[0]} half step inside` : `both half steps inside (${pair.halves.join(', ')})`;
  return `${names[0]} ${pair.dir === 'up' ? 'up' : 'down'} to ${names[names.length - 1]}: ${pair.steps === 7 ? 'an' : 'a'} ${ORDINAL[pair.steps]} (${names.join(', ')}) with ${inside}, so it's ${kind}, ${pair.semis} semitones.`;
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

/**
 * The next pair to drill, weighted toward the ones you get wrong; never the same
 * pair twice in a row. stats: { [pair.key]: { recent: [1 | 0, …] } }
 */
export function pickPair(pairs, stats = {}, prevKey = null, rnd = Math.random) {
  const pool = pairs.length > 1 ? pairs.filter((p) => p.key !== prevKey) : pairs;
  if (!pool.length) return null;
  const weight = (p) => {
    const r = (stats[p.key] && stats[p.key].recent) || [];
    return r.length ? 1 + 2 * r.filter((x) => !x).length : 2; // untried pairs come up a bit sooner
  };
  const w = pool.map(weight);
  let x = rnd() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) if ((x -= w[i]) <= 0) return pool[i];
  return pool[pool.length - 1];
}

const RECENT = 5;

/**
 * Log one rep. stats: { [pair.key]: { iv, named, nameOk, sung, singOk, recent, wrong } }.
 * named: the interval id you answered, or null if naming was off;
 * sungOk: true / false, or null if the note was skipped.
 */
export function recordRep(stats, pair, named, sungOk) {
  const s = (stats[pair.key] ||= { iv: pair.iv, named: 0, nameOk: 0, sung: 0, singOk: 0, recent: [], wrong: {} });
  let ok = true;
  if (named !== null) {
    s.named++;
    if (named === pair.iv) s.nameOk++;
    else {
      s.wrong[named] = (s.wrong[named] || 0) + 1;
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
  return ok;
}

/** Rows for the stats table, hardest first. by: 'interval' | 'pair'. */
export function intervalTable(stats, by = 'interval') {
  const rows = new Map();
  for (const [key, s] of Object.entries(stats)) {
    const id = by === 'pair' ? key : s.iv;
    let r = rows.get(id);
    if (!r) rows.set(id, (r = { id, iv: s.iv, named: 0, nameOk: 0, sung: 0, singOk: 0, wrong: {} }));
    for (const k of ['named', 'nameOk', 'sung', 'singOk']) r[k] += s[k];
    for (const [w, n] of Object.entries(s.wrong || {})) r.wrong[w] = (r.wrong[w] || 0) + n;
  }
  const pct = (ok, n) => (n ? ok / n : null);
  return [...rows.values()]
    .map((r) => {
      const confused = Object.entries(r.wrong).sort((a, b) => b[1] - a[1])[0];
      return { ...r, namePct: pct(r.nameOk, r.named), singPct: pct(r.singOk, r.sung), confused: confused ? confused[0] : null };
    })
    .sort((a, b) => (a.namePct ?? 1) + (a.singPct ?? 1) - ((b.namePct ?? 1) + (b.singPct ?? 1)) || b.named + b.sung - (a.named + a.sung));
}
