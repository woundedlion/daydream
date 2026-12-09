// Workbench branching presets against ForkFest's authored preset table, read
// back through the shipped WASM engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import createHolosphereModule from '../generated/holosphere_wasm.js';
import { BRANCHING_PRESETS } from '../src/workbench/branching/branching_params.js';

const M = await createHolosphereModule({ print() {}, printErr() {} });
const engine = new M.HolosphereEngine();
assert.equal(engine.setEffect('ForkFest'), M.EffectSetResult.INSTALLED);

const DEG_TO_RAD = Math.PI / 180;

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
// Preview-only toggles with no firmware counterpart.
const WORKBENCH_ONLY = new Set(['showTips', 'showNoiseField']);

/**
 * The workbench value an engine parameter holds, in workbench units.
 * @param {string} key - Workbench parameter key.
 * @param {import('../generated/engine_types.js').ParameterDefinition} def - Engine definition.
 * @returns {string|number|boolean} Enum id, degrees, or the raw value.
 */
function workbenchValue(key, def) {
  if ('exportOptions' in def && def.exportOptions) {
    const ordinal = def.optionValues ? def.optionValues.indexOf(def.value) : def.value;
    return def.exportOptions[ordinal].split('::').pop().toLowerCase();
  }
  return key === 'branchAngle' ? Number(def.value) / DEG_TO_RAD : def.value;
}

test('workbench presets mirror ForkFest presets in order', () => {
  assert.deepEqual(engine.getPresetIds(), BRANCHING_PRESETS.map(({ id }) => id));
});

test('the field map covers every ForkFest preset parameter and workbench preset key', () => {
  const presetNames = engine.getParameterDefinitions()
    .filter((def) => def.preset && !def.readonly)
    .map((def) => def.name);
  assert.deepEqual(new Set(Object.values(ENGINE_NAMES)), new Set(presetNames));
  for (const { id, values } of BRANCHING_PRESETS) {
    const keys = Object.keys(values).filter((key) => !WORKBENCH_ONLY.has(key));
    assert.deepEqual(new Set(keys), new Set(Object.keys(ENGINE_NAMES)), id);
  }
});

test('every workbench preset value matches ForkFest at engine precision', () => {
  const mismatches = [];
  BRANCHING_PRESETS.forEach(({ id, values }, index) => {
    assert.equal(engine.synchronizePreset(index), true, id);
    const defs = new Map(engine.getParameterDefinitions().map((def) => [def.name, def]));
    for (const [key, name] of Object.entries(ENGINE_NAMES)) {
      const def = defs.get(name);
      assert.ok(def, `${id}: engine has no ${name}`);
      const authored = values[/** @type {keyof typeof values} */ (key)];
      const engineValue = workbenchValue(key, def);
      const same = key === 'branchAngle'
        ? Math.abs(Math.fround(Number(authored) * DEG_TO_RAD) - Number(def.value)) <= 1e-6
        : typeof authored === 'number' ? Math.fround(authored) === engineValue : authored === engineValue;
      if (!same) mismatches.push(`${id}.${key}: workbench ${authored}, ForkFest ${engineValue}`);
    }
  });
  assert.deepEqual(mismatches, []);
});
