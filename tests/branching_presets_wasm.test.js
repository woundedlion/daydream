// Workbench branching preset fields against ForkFest's preset parameters,
// read back through the shipped WASM engine. The workbench is for
// experimenting: its presets need not match ForkFest's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import createHolosphereModule from '../generated/holosphere_wasm.js';
import { BRANCHING_PRESETS } from '../src/workbench/branching/branching_params.js';

const M = await createHolosphereModule({ print() {}, printErr() {} });
const engine = new M.HolosphereEngine();
assert.equal(engine.setEffect('ForkFest'), M.EffectSetResult.INSTALLED);

// Workbench key to ForkFest parameter name.
const ENGINE_NAMES = {
  growthMode: 'Growth Mode',
  rootLayout: 'Root Layout',
  rootCount: 'Seeds',
  maxDepth: 'Depth',
  childCount: 'Branches',
  branchAngle: 'Angle',
  branchAsymmetry: 'Skew',
  spiral: 'Spiral',
  splitInterval: 'Span Arc',
  lengthDecay: 'Fork Scale',
  speedDecay: 'Vel Scale',
  angleJitter: 'Ang Jitter',
  intervalJitter: 'Span Jitter',
  terminationChance: 'Prune',
  midpointMode: 'Mid Mode',
  subdivisions: 'Mid Lvls',
  forkDepth: 'Fork Depth',
  jaggedness: 'Mid Disp',
  roughness: 'Roughness',
  midpointForkChance: 'Mid Fork',
  midpointBias: 'Mid Bias',
  lateralChance: 'Leader',
  tropism: 'Tropism',
  growthSpeed: 'Speed',
  spawnRate: 'Spawn Rate',
  maxActiveTips: 'Max Tips',
  fadeCurve: 'Fade Curve',
  fadeDuration: 'Fade Dur',
  depthFadeScale: 'Fork TTL',
  noiseType: 'Noise Type',
  steeringMode: 'Steer Mode',
  animateNoise: 'Anim Noise',
  noiseDrift: 'Flow Wind',
  noiseScale: 'Noise Freq',
  noiseStrength: 'Warp',
  noiseSpeed: 'Evolution',
  octaves: 'Octaves',
  lacunarity: 'Lacunar',
  gain: 'Gain',
  smoothing: 'Inertia',
  colorMode: 'Color Mode',
  palette: 'Palette',
  stroke: 'Stroke',
  lineWidth: 'Width',
  widthTaper: 'Taper',
  glowIntensity: 'Glow',
};

test('the field map covers every ForkFest preset parameter and workbench preset key', () => {
  const presetNames = engine.getParameterDefinitions()
    .filter((def) => def.preset && !def.readonly)
    .map((def) => def.name);
  assert.deepEqual(new Set(Object.values(ENGINE_NAMES)), new Set(presetNames));
  for (const { id, values } of BRANCHING_PRESETS) {
    const keys = Object.keys(values);
    assert.deepEqual(new Set(keys), new Set(Object.keys(ENGINE_NAMES)), id);
  }
});
