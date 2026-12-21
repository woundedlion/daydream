// Workbench branching presets round-trip through the WASM engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import createHolosphereModule from '../generated/holosphere_wasm.js';
import { BRANCHING_DEFAULTS, BRANCHING_PRESETS, SLIDER_SPECS } from '../src/workbench/branching/branching_params.js';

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
  noiseDrift: 'Evolution Boost',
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

test('the engine accepts both endpoints of each branching slider', () => {
  for (const [key, {min, max}] of Object.entries(SLIDER_SPECS)) {
    for (const bound of [min, max]) {
      assert.equal(engine.setBranchingParams({ ...BRANCHING_DEFAULTS, [key]: bound }, true),
        M.ParamSetResult.APPLIED, `${key}=${bound}`);
    }
  }
});

test('the engine applies and reports every workbench preset field', () => {
  const presetNames = engine.getParameterDefinitions()
    .filter((def) => def.preset && !def.readonly)
    .map((def) => def.name);
  assert.deepEqual(new Set(Object.values(ENGINE_NAMES)), new Set(presetNames));
  for (const { id, values } of BRANCHING_PRESETS) {
    const keys = Object.keys(values);
    assert.deepEqual(new Set(keys), new Set(Object.keys(ENGINE_NAMES)), id);
    assert.equal(engine.setBranchingParams({ ...values, seed: 1 }, true),
      M.ParamSetResult.APPLIED, id);
    const definitions = new Map(engine.getParameterDefinitions().map((def) => [def.name, def]));
    for (const [key, name] of Object.entries(ENGINE_NAMES)) {
      const def = definitions.get(name);
      const expected = values[key];
      const context = `${id}: ${key} (${name})`;
      assert.ok(def, context);
      if (typeof expected === 'string') {
        assert.equal(def.exportOptions?.[def.value]?.split('::').at(-1),
          expected.toUpperCase(), context);
      } else if (typeof expected === 'number') {
        const radians = key === 'branchAngle' ? expected * Math.PI / 180 : expected;
        assert.ok(Math.abs(def.value - radians) <= Math.abs(radians) * 2 ** -23, context);
      } else {
        assert.equal(def.value, expected, context);
      }
    }
  }
});
