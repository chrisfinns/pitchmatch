import test from 'node:test';
import assert from 'node:assert/strict';
import { INTERVALS, MEMORIZED, intervalPairs, walk, placePair, pickPair, recordRep, pairTable, memorized } from '../js/intervals.js';
import { pc } from '../js/music.js';

const ALL = INTERVALS.map((i) => i.id);
const labels = (ids, dir = 'up') => intervalPairs(ids, dir).map((p) => p.key);

test('intervals: the diatonic pairs for each interval are the ones in the textbook', () => {
  assert.deepEqual(labels(['M3']), ['do↑mi', 'fa↑la', 'sol↑ti']);
  assert.deepEqual(labels(['m3']), ['re↑fa', 'mi↑sol', 'la↑do', 'ti↑re']);
  assert.deepEqual(labels(['m2']), ['mi↑fa', 'ti↑do']);
  assert.deepEqual(labels(['TT']), ['fa↑ti', 'ti↑fa']);
  assert.deepEqual(labels(['m6']), ['mi↑do', 'la↑fa', 'ti↑sol']);
  assert.deepEqual(labels(['M7']), ['do↑ti', 'fa↑mi']);
  assert.equal(labels(['P4']).length, 6);
  assert.equal(labels(['P5']).length, 6);
  // 7 starting syllables × 7 sizes (2nd to octave) = 49 pairs, each counted once.
  assert.equal(intervalPairs(ALL).length, 49);
});

test('intervals: going down reverses the pair and keeps the interval', () => {
  assert.deepEqual(labels(['m3'], 'down'), ['fa↓re', 'sol↓mi', 'do↓la', 're↓ti']);
  const both = intervalPairs(['m3', 'M3'], 'both');
  assert.equal(both.length, 14);
  assert.ok(both.every((p) => (p.iv === 'm3' ? p.semis === 3 : p.semis === 4)));
});

test('intervals: the half steps inside decide the quality, and the walk shows them', () => {
  for (const p of intervalPairs(ALL)) {
    // A generic interval of n steps is 2n semitones minus one per half step inside.
    assert.equal(p.semis, 2 * p.steps - p.halves.length, p.key);
  }
  const reFa = intervalPairs(['m3']).find((p) => p.key === 're↑fa');
  assert.deepEqual(reFa.halves, ['mi–fa']);
  assert.equal(walk(reFa), 're · mi · fa — mi–fa is a half step');
  const doMi = intervalPairs(['M3']).find((p) => p.key === 'do↑mi');
  assert.equal(walk(doMi), 'do · re · mi — all whole steps');
  const tiFa = intervalPairs(['TT']).find((p) => p.key === 'ti↑fa');
  assert.equal(walk(tiFa), 'ti · do · re · mi · fa — ti–do and mi–fa are half steps');
  const down = intervalPairs(['m3'], 'down').find((p) => p.key === 'fa↓re');
  assert.equal(walk(down), 'fa · mi · re — mi–fa is a half step');
});

test('intervals: pairs are placed in the key and inside the range', () => {
  const reFa = intervalPairs(['m3']).find((p) => p.key === 're↑fa');
  for (let tonic = 0; tonic < 12; tonic++) {
    for (let i = 0; i < 20; i++) {
      const { midi1, midi2 } = placePair(reFa, tonic, 43, 64);
      assert.equal(pc(midi1 - tonic), 2); // re
      assert.equal(pc(midi2 - tonic), 5); // fa
      assert.equal(midi2 - midi1, 3);
      assert.ok(midi1 >= 43 && midi2 <= 64);
    }
  }
  const solDo = intervalPairs(['P5'], 'down').find((p) => p.key === 'sol↓do');
  const { midi1, midi2 } = placePair(solDo, 0, 43, 64);
  assert.equal(midi1 - midi2, 7);
  // Too narrow for both notes: the sung one still fits.
  const octave = intervalPairs(['P8']).find((p) => p.key === 'do↑do');
  const narrow = placePair(octave, 0, 60, 64);
  assert.equal(narrow.midi2, 60);
});

test('intervals: picking avoids a repeat and favours pairs not yet memorized', () => {
  const pairs = intervalPairs(['m3']);
  for (let i = 0; i < 50; i++) assert.notEqual(pickPair(pairs, {}, 're↑fa').key, 're↑fa');
  const stats = {};
  for (const p of pairs) stats[p.key] = { streak: MEMORIZED, recent: [1, 1, 1] };
  stats['la↑do'] = { streak: 0, recent: [0, 0] };
  let hits = 0;
  for (let i = 0; i < 2000; i++) if (pickPair(pairs, stats, null).key === 'la↑do') hits++;
  assert.ok(hits > 2000 * 0.6, `unmemorized pair picked ${hits} of 2000`);
});

test('intervals: three right picks in a row memorize a pair; a wrong pick starts over', () => {
  const stats = {};
  const reFa = intervalPairs(['m3']).find((p) => p.key === 're↑fa'); // to = fa = 3
  assert.deepEqual(recordRep(stats, reFa, 3, true), { ok: true, nowMemorized: false });
  assert.deepEqual(recordRep(stats, reFa, 4, true), { ok: false, nowMemorized: false }); // picked sol
  assert.equal(stats['re↑fa'].streak, 0);
  recordRep(stats, reFa, 3, false); // right pick, sung off: still counts toward memorizing
  recordRep(stats, reFa, 3, true);
  assert.equal(memorized(stats['re↑fa']), false);
  assert.deepEqual(recordRep(stats, reFa, 3, true), { ok: true, nowMemorized: true });
  assert.equal(memorized(stats['re↑fa']), true);
  recordRep(stats, reFa, null, true); // not asked: the streak stands
  assert.equal(memorized(stats['re↑fa']), true);
  const s = stats['re↑fa'];
  assert.deepEqual([s.recalled, s.recallOk, s.sung, s.singOk], [5, 4, 6, 5]);
  assert.deepEqual(s.wrong, { sol: 1 });

  const miSol = intervalPairs(['m3']).find((p) => p.key === 'mi↑sol');
  recordRep(stats, miSol, 5, true); // picked la
  const rows = pairTable(stats);
  assert.deepEqual(rows.map((r) => r.key), ['mi↑sol', 're↑fa']); // not memorized first
  assert.equal(rows[0].confused, 'la');
});

test('nearestSyllable snaps a sung pitch to the nearest scale degree in the key', async () => {
  const { nearestSyllable } = await import('../js/intervals.js');
  // C major (tonic 0): C4 = 60 is do, E4 = 64 mi, B3 = 59 ti
  assert.equal(nearestSyllable(60, 0), 0);
  assert.equal(nearestSyllable(64.3, 0), 2);
  assert.equal(nearestSyllable(59, 0), 6);
  assert.equal(nearestSyllable(65.4, 0), 3); // F, slightly sharp: fa
  // D major (tonic 2): F#4 = 66 is mi, C#5 = 73 ti
  assert.equal(nearestSyllable(66, 2), 2);
  assert.equal(nearestSyllable(73, 2), 6);
  assert.equal(nearestSyllable(49, 2), 6); // C#3: ti, octaves away from any reference
});

test('recordRep counts a missing second note as a wrong recall', () => {
  const stats = {};
  const [p] = intervalPairs(['m3'], 'up');
  recordRep(stats, p, p.to, true);
  assert.equal(stats[p.key].streak, 1);
  assert.deepEqual(recordRep(stats, p, -1, false), { ok: false, nowMemorized: false });
  assert.equal(stats[p.key].streak, 0);
  assert.equal(stats[p.key].wrong.nothing, 1);
});
