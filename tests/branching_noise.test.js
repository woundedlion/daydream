import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOISE_LABELS, usesAnyNoise } from '../src/workbench/branching/branching_noise.js';

test('noise modes have labels and only No Noise disables perturbation', () => {
  for (const [kind, label] of Object.entries(NOISE_LABELS)) {
    assert.equal(typeof label, 'string', kind);
    assert.ok(label.trim().length > 0, kind);
    const enabled = kind !== 'none';
    assert.equal(usesAnyNoise(kind), enabled, kind);
  }
});
