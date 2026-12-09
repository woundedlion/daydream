import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOISE_LABELS,
  createRng,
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
  for (const sample of seqA) assert.ok(sample >= 0 && sample < 1);

  for (const [kind, label] of Object.entries(NOISE_LABELS)) {
    assert.equal(typeof label, 'string', kind);
    assert.ok(label.trim().length > 0, kind);
    const enabled = kind !== 'none';
    assert.equal(usesAnyNoise(kind), enabled, kind);
    assert.equal(usesSpatialFrequency(kind), enabled, kind);
    assert.equal(usesMultiOctave(kind), enabled, kind);
  }
});
