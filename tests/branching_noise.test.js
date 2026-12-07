import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOISE_LABELS,
  NOISE_PERIOD,
  cellular4D,
  createRng,
  fbm4D,
  glslSphereNoisePrelude,
  gradientNoise4D,
  mixSeed,
  ridged4D,
  sampleNoiseScalar,
  sampleSphereTangentField,
  seededUnit,
  usesAnyNoise,
  usesMultiOctave,
  usesSpatialFrequency,
  whiteNoisePeriodic,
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

  assert.equal(Object.keys(NOISE_LABELS).length, 8);
  assert.equal(usesAnyNoise('none'), false);
  assert.equal(usesAnyNoise('white'), true);
  assert.equal(usesSpatialFrequency('none'), false);
  assert.equal(usesSpatialFrequency('white'), false);
  assert.equal(usesSpatialFrequency('value'), true);
  assert.equal(usesMultiOctave('none'), false);
  assert.equal(usesMultiOctave('white'), false);
  assert.equal(usesMultiOctave('value'), false);
  assert.equal(usesMultiOctave('simplex'), true);
});

test('whiteNoisePeriodic is spatially uncorrelated per node yet smooth and periodic over time', () => {
  const atZero = whiteNoisePeriodic(101, 0, 0, 24117);
  const atPeriod = whiteNoisePeriodic(101, 0, NOISE_PERIOD, 24117);
  const atNegPeriod = whiteNoisePeriodic(101, 0, -NOISE_PERIOD, 24117);
  assert.equal(atZero, atPeriod);
  assert.equal(atZero, atNegPeriod);

  const nudge = whiteNoisePeriodic(101, 0, 0.02, 24117);
  const midSlice = whiteNoisePeriodic(101, 0, 0.5, 24117);
  assert.ok(Math.abs(atZero - nudge) < 0.01, 'Hermite blend keeps adjacent frames smooth');
  assert.notEqual(atZero, midSlice);

  const neighborNode = whiteNoisePeriodic(102, 0, 0.35, 24117);
  const sameNode = whiteNoisePeriodic(101, 0, 0.35, 24117);
  assert.notEqual(sameNode, neighborNode);
  assert.ok(neighborNode >= -1 && neighborNode <= 1);
});

test('4D noise bases stay finite in [-1, 1] and evolve smoothly with time', () => {
  const before = gradientNoise4D(0.35, -0.72, 0.58, 1.0, 99);
  const nudge = gradientNoise4D(0.35, -0.72, 0.58, 1.01, 99);
  const later = gradientNoise4D(0.35, -0.72, 0.58, 2.75, 99);

  assert.ok(Math.abs(before - nudge) < 0.05);
  assert.ok(Math.abs(before - later) > 1e-4);

  for (const fn of [
    (w) => fbm4D(0.4, 0.2, -0.8, w, 4, 2.0, 0.5, 7),
    (w) => ridged4D(0.4, 0.2, -0.8, w, 4, 2.1, 0.55, 7),
    (w) => cellular4D(0.4, 0.2, -0.8, w, 7),
  ]) {
    const v0 = fn(0.25);
    const v1 = fn(1.65);
    assert.ok(Number.isFinite(v0) && v0 >= -1 && v0 <= 1);
    assert.ok(Number.isFinite(v1) && v1 >= -1 && v1 <= 1);
    assert.notEqual(v0, v1);
  }
  assert.equal(fbm4D(1, 2, 3, 0, 0, 2, 0.5, 1), 0);
  assert.equal(ridged4D(1, 2, 3, 0, 0, 2, 0.5, 1), 0);
});

test('sampleNoiseScalar evaluates the full 8-kind noise ladder accurately', () => {
  const base = {
    noiseScale: 2.5,
    noiseTime: 1.4,
    noiseDrift: 0,
    octaves: 3,
    lacunarity: 2.0,
    gain: 0.5,
    seed: 1337,
  };

  assert.equal(sampleNoiseScalar(0.5, 0.5, 0.5, { ...base, noiseType: 'none' }), 0);

  const whiteKeyedA = sampleNoiseScalar(0.5, 0.5, 0.5, { ...base, noiseType: 'white' }, 77, 0);
  const whiteKeyedB = sampleNoiseScalar(0.5, 0.5, 0.5, { ...base, noiseType: 'white' }, 78, 0);
  const whiteSpatial = sampleNoiseScalar(0.5, -0.25, 0.7, { ...base, noiseType: 'white' });
  assert.notEqual(whiteKeyedA, whiteKeyedB);
  assert.ok(whiteSpatial >= -1 && whiteSpatial <= 1);

  const valOct1 = sampleNoiseScalar(0.577, 0.577, 0.577, { ...base, noiseType: 'value', octaves: 1 });
  const valOct5 = sampleNoiseScalar(0.577, 0.577, 0.577, { ...base, noiseType: 'value', octaves: 5 });
  const valChan2 = sampleNoiseScalar(0.577, 0.577, 0.577, { ...base, noiseType: 'value' }, 0, 2);
  assert.equal(valOct1, valOct5, 'single-octave value noise ignores FBM octaves');
  assert.notEqual(valOct1, valChan2);

  const outputs = new Map();
  for (const noiseType of /** @type {const} */ (['value', 'simplex', 'curl', 'ridged', 'warped', 'cellular'])) {
    const v = sampleNoiseScalar(0.577, 0.577, 0.577, { ...base, noiseType });
    assert.ok(Number.isFinite(v) && v >= -1 && v <= 1, noiseType);
    outputs.set(noiseType, v);
  }
  assert.equal(outputs.get('simplex'), outputs.get('curl'));
  assert.notEqual(outputs.get('value'), outputs.get('simplex'));
  assert.notEqual(outputs.get('simplex'), outputs.get('ridged'));
  assert.notEqual(outputs.get('simplex'), outputs.get('warped'));
  assert.notEqual(outputs.get('simplex'), outputs.get('cellular'));

  const drifted = sampleNoiseScalar(0.577, 0.577, 0.577, {
    ...base,
    noiseType: 'simplex',
    noiseDrift: 0.9,
  });
  assert.notEqual(drifted, outputs.get('simplex'));
});

test('value noise interpolates seeded, nonzero lattice values', () => {
  const config = { noiseType: 'value', noiseScale: 1, noiseTime: 0, noiseDrift: 0, seed: 1337 };
  const lattice = sampleNoiseScalar(-1, 2, 3, config);

  assert.notEqual(lattice, 0);
  assert.notEqual(lattice, sampleNoiseScalar(-1, 2, 3, { ...config, seed: 1338 }));
  for (const offset of [-0.001, 0.001]) {
    assert.ok(Math.abs(lattice - sampleNoiseScalar(-1 + offset, 2, 3, config)) < 1e-7);
  }
});

test('sampleSphereTangentField handles none, white, and coherent curl orthogonality', () => {
  const baseCfg = {
    noiseScale: 2.2,
    noiseTime: 0.6,
    noiseDrift: 0.1,
    octaves: 3,
    lacunarity: 2.0,
    gain: 0.5,
    seed: 2026,
  };

  const zeroField = sampleSphereTangentField(0, 1, 0, 1, 0, 0, { ...baseCfg, noiseType: 'none' });
  assert.deepEqual(zeroField, { scalar: 0, gradH: 0, gradB: 0, curlH: 0, curlB: 0 });

  const whiteField = sampleSphereTangentField(0, 1, 0, 1, 0, 0, { ...baseCfg, noiseType: 'white' }, 55);
  const whiteFallback = sampleSphereTangentField(0, 1, 0, 1, 0, 0, { ...baseCfg, noiseType: 'white' });
  assert.ok(Math.abs(whiteField.gradH * whiteField.curlH + whiteField.gradB * whiteField.curlB) < 1e-12);
  assert.ok(Number.isFinite(whiteFallback.scalar));

  const field = sampleSphereTangentField(0, 1, 0, 1, 0, 0, { ...baseCfg, noiseType: 'curl' });
  const dot = field.gradH * field.curlH + field.gradB * field.curlB;
  assert.ok(Math.abs(dot) < 1e-12);
  assert.ok(Math.hypot(field.curlH, field.curlB) > 0);
  assert.match(glslSphereNoisePrelude, /hsWhitePeriodic/);
  assert.match(glslSphereNoisePrelude, /hsSampleBackdropField/);
});
