import test from 'node:test';
import assert from 'node:assert/strict';
import { INTERVALS, intervalPairs, explain, placePair, pickPair, recordRep, intervalTable } from '../js/intervals.js';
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

test('intervals: the half steps inside decide the quality', () => {
  for (const p of intervalPairs(ALL)) {
    // A generic interval of n steps is 2n semitones minus one per half step inside.
    assert.equal(p.semis, 2 * p.steps - p.halves.length, p.key);
  }
  const reFa = intervalPairs(['m3']).find((p) => p.key === 're↑fa');
  assert.deepEqual(reFa.halves, ['mi–fa']);
  assert.match(explain(reFa), /re up to fa: a 3rd \(re, mi, fa\) with the mi–fa half step inside, so it's a minor 3rd/);
  const tiFa = intervalPairs(['TT']).find((p) => p.key === 'ti↑fa');
  assert.match(explain(tiFa), /both half steps inside.*diminished 5th/);
  const down = intervalPairs(['m3'], 'down').find((p) => p.key === 'fa↓re');
  assert.match(explain(down), /fa down to re: a 3rd \(fa, mi, re\)/);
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

test('intervals: picking avoids a repeat and favours missed pairs', () => {
  const pairs = intervalPairs(['m3', 'M3']);
  for (let i = 0; i < 50; i++) assert.notEqual(pickPair(pairs, {}, 're↑fa').key, 're↑fa');
  const stats = {};
  for (const p of pairs) stats[p.key] = { recent: [1, 1, 1, 1, 1] };
  stats['la↑do'].recent = [0, 0, 0, 0, 0];
  let hits = 0;
  for (let i = 0; i < 2000; i++) if (pickPair(pairs, stats, null).key === 'la↑do') hits++;
  assert.ok(hits > 2000 * 0.35, `missed pair picked ${hits} of 2000`);
});

test('intervals: reps are logged per pair, with what you mistook them for', () => {
  const stats = {};
  const [reFa] = intervalPairs(['m3']);
  assert.equal(recordRep(stats, reFa, 'm3', true), true);
  assert.equal(recordRep(stats, reFa, 'M3', true), false);
  assert.equal(recordRep(stats, reFa, 'M3', false), false);
  assert.equal(recordRep(stats, reFa, null, true), true); // naming off
  const s = stats['re↑fa'];
  assert.deepEqual([s.named, s.nameOk, s.sung, s.singOk], [3, 1, 4, 3]);
  assert.deepEqual(s.recent, [1, 0, 0, 1]);
  const [doMi] = intervalPairs(['M3']);
  recordRep(stats, doMi, 'M3', true);
  const rows = intervalTable(stats, 'interval');
  assert.deepEqual(rows.map((r) => r.id), ['m3', 'M3']); // hardest first
  assert.equal(rows[0].confused, 'M3');
  assert.equal(intervalTable(stats, 'pair')[0].id, 're↑fa');
});
