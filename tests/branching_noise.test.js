import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOISE_LABELS,
  createRng,
  mixSeed,
  seededUnit,
  usesAnyNoise,
  usesMultiOctave,
  usesSpatialFrequency,
} from '../src/workbench/branching/branching_noise.js';

test('seeded PRNG, noise capability predicates, and labels remain deterministic', () => {
  const rngA = createRng(1337);
  const rngB = createRng(1337);
  const rngC = createRng(1338);

  const seqA = Array.from({ length: 12 }, () => rngA());
  const seqB = Array.from({ length: 12 }, () => rngB());
  const seqC = Array.from({ length: 12 }, () => rngC());

  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (let i = 0; i < 32; i++) {
    const u = seededUnit(mixSeed(42, i), i);
    assert.ok(u >= 0 && u < 1);
    assert.ok(seqA[i % seqA.length] >= 0 && seqA[i % seqA.length] < 1);
  }

  assert.equal(Object.keys(NOISE_LABELS).length, 5);
  assert.equal(usesAnyNoise('none'), false);
  assert.equal(usesAnyNoise('simplex'), true);
  assert.equal(usesAnyNoise('curl'), true);
  assert.equal(usesAnyNoise('ridged'), true);
  assert.equal(usesAnyNoise('warped'), true);
  assert.equal(usesSpatialFrequency('none'), false);
  assert.equal(usesSpatialFrequency('simplex'), true);
  assert.equal(usesMultiOctave('none'), false);
  assert.equal(usesMultiOctave('ridged'), true);
});
