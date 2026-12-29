// ShaderChain WASM binding contract against FakeChainEngine.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import createHolosphereModule from '../generated/holosphere_wasm.js';
import { KNOTWORK_OPERATOR, declarationFromCatalogField, suppliesFragment } from '../generated/shader/shader_workbench.mjs';

import { callWorkbenchBinding } from '../src/engine/workbench_bindings.js';
import { applyChainDocument } from '../src/workbench/shader/chain_apply.js';
import {resolutionPresets} from '../src/effects/effect_roster.js';
import {
  BAKED_AXIAL_FREQUENCY_MAX, BAKED_MODULATION_SCALE_MAX, deactivatedParameterIds,
  knotworkFaceLabel, knotworkMotif, modulationValueLimits,
} from '../src/shared/shader_parameter_rules.js';

import {chainSnapshot} from './helpers/effect_gui_harness.js';
import { RETIRED_OPERATORS } from './helpers/retired_operators.js';
import { resolutionAccepted } from './helpers/wasm_resolution.js';
import {
  DEFAULT_CHAIN, FakeChainEngine, ChainSnapshotRestoreResult, ChainStatus,
  PALETTE_FADE_FRAMES, PALETTE_HUE_STEP, PALETTE_MAX_SNAPSHOT_SEQUENCE,
} from './helpers/fake_engine.js';

const sink = () => {};
const M = await createHolosphereModule({print: sink, printErr: sink});
const {w: W, h: H} = resolutionPresets['Holosphere (96x20)'];
const engine = new M.HolosphereEngine();
const resolutionOk = (result) => resolutionAccepted(M, result);
const chainCall = (target, method, payload) => callWorkbenchBinding(target, method, [payload]);

test('chain numeric ranges expose finite bounds without changing the live snapshot', () => {
  engine.setEffect('ShaderChain');
  const bindings = engine.getShaderChainBindings();
  const before = bindings.getSnapshot();
  const ranges = bindings.getShaderChainParameterRanges();
  assert.ok(ranges.length > 0);
  assert.ok(ranges.some(({name}) => name === 'sample.pattern-freq'));
  for (const range of ranges) {
    assert.deepEqual(Object.keys(range).sort(), ['max', 'min', 'name']);
    assert.equal(typeof range.name, 'string');
    assert.ok(Number.isFinite(range.min) && Number.isFinite(range.max));
    assert.ok(range.min <= range.max);
    const value = before.parameters.find(({name}) => name === range.name).value;
    assert.ok(value >= range.min && value <= range.max);
  }
  assert.deepEqual(bindings.getSnapshot(), before);
  bindings.delete();
});

test('typed authoring handles track effect incarnations and reject unsupported effects', () => {
  engine.setEffect('Comets');
  assert.equal(engine.getShaderChainBindings(), null);
  engine.setEffect('ShaderChain');
  const chain = engine.getShaderChainBindings();
  assert.equal(chain.isValid(), true);
  const program = chain.getProgram();
  assert.equal(chain.setShaderChain(program).code, 'APPLIED');
  assert.equal(chain.isValid(), true, 'schema rebind preserves effect incarnation');
  assert.equal(engine.setEffect('missing'), M.EffectSetResult.UNKNOWN_EFFECT);
  assert.equal(engine.setResolution(W, H), M.ResolutionSetResult.ALREADY_ACTIVE);
  assert.equal(chain.isValid(), true, 'rejected and no-op lifecycle calls preserve handles');
  engine.setEffect('ShaderChain');
  assert.equal(chain.isValid(), false, 'same-type replacement still invalidates handles');
  assert.equal(chain.getProgram(), null);
  assert.equal(chain.setShaderChain(program).code, 'NOT_CHAIN_EFFECT');
  assert.equal(chain.setShaderChainParameters([]), M.ParamSetResult.NO_EFFECT);
  chain.delete();

  engine.setEffect('ShaderChain');
  const bindings = engine.getShaderChainBindings();
  const snapshot = bindings.getSnapshot();
  assert.equal(bindings.restoreSnapshot(snapshot), M.ChainSnapshotRestoreResult.APPLIED);
  engine.setResolution(288, 144);
  assert.equal(engine.getShaderChainBindings(), null, 'resizing leaves no effect');
  assert.equal(bindings.isValid(), false);
  assert.equal(bindings.getSnapshot(), null);
  assert.equal(bindings.restoreSnapshot(snapshot), M.ChainSnapshotRestoreResult.NOT_SHADER_CHAIN);
  bindings.delete();
  engine.setResolution(W, H);
});

test('geometry rebuild invalidates authoring handles while preserving their configuration', () => {
  try {
    engine.setEffect('ShaderChain');
    const before = engine.getShaderChainBindings();
    const program = before.getProgram();
    assert.equal(engine.setDisplayCaps(5, 6), true);
    assert.equal(before.isValid(), false);
    const after = engine.getShaderChainBindings();
    assert.deepEqual(after.getProgram(), program);
    before.delete();
    after.delete();
  } finally {
    engine.setDisplayCaps(0, 0);
  }
});

test('authoring handles outlive deleted engines safely and cannot bind a successor', async () => {
  const module = await createHolosphereModule({ print: sink, printErr: sink });
  const owner = new module.HolosphereEngine();
  owner.setEffect('ShaderChain');
  const chain = owner.getShaderChainBindings();
  const program = chain.getProgram();
  const snapshot = chain.getSnapshot();
  owner.delete();
  assert.equal(chain.isValid(), false);
  assert.equal(chain.setShaderChain(program).code, 'NOT_CHAIN_EFFECT');
  assert.equal(chain.getSnapshot(), null);
  assert.equal(chain.restoreSnapshot(snapshot), module.ChainSnapshotRestoreResult.NOT_SHADER_CHAIN);
  const successor = new module.HolosphereEngine();
  successor.setEffect('ShaderChain');
  assert.equal(chain.isValid(), false);
  chain.delete();
  successor.delete();
});

test('adapter payload getters cannot commit to replaced or resized effects', () => {
  try {
    for (const replace of [() => engine.setEffect('ShaderChain'),
      () => engine.setResolution(288, 144),
      () => engine.setDisplayCaps(7, 8)]) {
      engine.setResolution(W, H);
      engine.setEffect('ShaderChain');
      const chain = engine.getShaderChainBindings();
      const program = chain.getProgram();
      Object.defineProperty(program[0], 'instance', {
        enumerable: true,
        get() { replace(); return 'stale'; },
      });
      assert.equal(chain.setShaderChain(program).code, 'NOT_CHAIN_EFFECT');
      assert.equal(chain.isValid(), false);
      chain.delete();
    }
  } finally {
    engine.setResolution(W, H);
    engine.setDisplayCaps(0, 0);
  }
});

test('marked-dead modules reject capability acquisition and calls', async () => {
  const module = await createHolosphereModule({ print: sink, printErr: sink });
  const owner = new module.HolosphereEngine();
  owner.setEffect('ShaderChain');
  const chain = owner.getShaderChainBindings();
  module.HS_MODULE_DEAD = true;
  assert.equal(chain.isValid(), false);
  assert.equal(chain.getProgram(), null);
  assert.equal(owner.getShaderChainBindings(), null);
  module.HS_MODULE_DEAD = false;
  chain.delete();
  owner.delete();
});

test('snapshot adapters reject getter-driven replacement without touching the new effect', () => {
  engine.setEffect('ShaderChain');
  const bindings = engine.getShaderChainBindings();
  const snapshot = bindings.getSnapshot();
  const parameters = snapshot.parameters;
  let replacementDefinitions;
  let replacementPaused;
  Object.defineProperty(snapshot, 'parameters', {
    enumerable: true,
    get() {
      engine.setEffect('Comets');
      replacementDefinitions = engine.getParameterDefinitions();
      replacementPaused = engine.getAnimationsPaused();
      return parameters;
    },
  });
  assert.equal(chainCall(engine, 'restoreSnapshot', snapshot), M.ChainSnapshotRestoreResult.NOT_SHADER_CHAIN);
  assert.equal(bindings.isValid(), false);
  assert.equal(engine.getShaderChainBindings(), null);
  assert.ok(engine.getPresetCount() > 0);
  assert.ok(replacementDefinitions);
  assert.deepEqual(engine.getParameterDefinitions(), replacementDefinitions);
  assert.equal(engine.getAnimationsPaused(), replacementPaused);
  bindings.delete();
});

test('adapter decode rejects nested authoring and deletion from getters', async () => {
  for (const action of ['delete', 'nested']) {
    const module = await createHolosphereModule({ print: sink, printErr: sink });
    const owner = new module.HolosphereEngine();
    owner.setEffect('ShaderChain');
    const chain = owner.getShaderChainBindings();
    const program = chain.getProgram();
    Object.defineProperty(program[0], 'instance', {
      enumerable: true,
      get() {
        if (action === 'delete') owner.delete();
        else chain.setShaderChainParameters([]);
        return 'camera';
      },
    });
    assert.throws(() => chain.setShaderChain(program), WebAssembly.RuntimeError);
    assert.equal(module.HS_MODULE_DEAD, true);
  }
});

test('setShaderChain applies a chain, registers label.field params and bumps the generation', () => {
  assert.ok(resolutionOk(engine.setResolution(W, H)), `${W}x${H} must stay buildable`);
  assert.equal(engine.setEffect('ShaderChain'), M.EffectSetResult.INSTALLED,
    'the chain interpreter effect must be registered in the WASM build');

  const before = engine.getParamGeneration();
  const applied = chainCall(engine, 'setShaderChain', DEFAULT_CHAIN);
  assert.equal(applied.status, M.ChainStatus.OK);
  assert.equal(applied.code, 'APPLIED', 'the default chain must compile');
  assert.equal(applied.entryIndex, -1, 'APPLIED blames no entry');
  assert.notEqual(engine.getParamGeneration(), before,
    'an APPLIED setShaderChain must bump the param generation, or a stale '
    + 'definitions snapshot cannot be detected');

  const defs = engine.getParameterDefinitions();
  assert.ok(defs.length > 0, 'the applied chain must register parameters');
  const misnamed = Array.from(defs, (d) => d.name)
    .filter((name) => !/^[a-z][a-z0-9-]*\.[a-z0-9-]+$/.test(name));
  assert.deepEqual(misnamed.slice(0, 5), [],
    `${misnamed.length} chain params are not instance.field names`);
  assert.ok(defs.some((d) => d.name === 'camera.wander'),
    'the camera instance must register its wander field');
  const coverage = defs.find((d) => d.name === 'sample.coverage-mode');
  assert.ok(coverage, 'the sample instance must register its topology enum');
  const catalog = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog());
  const field = catalog.operators.find((op) => op.id === 'sample.grid.v4')
    .params.find((p) => p.id === 'coverage-mode');
  assert.deepEqual(Array.from(coverage.options), field.values,
    'a topology enum must offer the catalog values as its options, in order');

  assert.equal(engine.setParameter('sample.pattern-freq', 3),
    M.ParamSetResult.APPLIED, 'a chain param must be writable by its id');
  assert.equal(engine.setClip(0, W, 0, H), M.ClipSetResult.APPLIED);
  engine.drawFrame();
  assert.ok(engine.getPixels().some((v) => v !== 0),
    'the applied chain must render a nonzero frame');
});

test('applied chain definitions and parameter pause behavior match the fake engine', () => {
  const fake = new FakeChainEngine();
  engine.setAnimationsPaused(true);
  fake.setAnimationsPaused(true);
  engine.setEffect('ShaderChain');
  fake.setEffect('ShaderChain');
  assert.equal(engine.getAnimationsPaused(), true);
  assert.equal(fake.getAnimationsPaused(), true);
  assert.deepEqual(fake.getParameterDefinitions(), engine.getParameterDefinitions());
  assert.equal(chainCall(engine, 'setShaderChain', DEFAULT_CHAIN).code, 'APPLIED');
  assert.equal(chainCall(fake, 'setShaderChain', DEFAULT_CHAIN).code, 'APPLIED');
  assert.deepEqual(fake.getParameterDefinitions(), engine.getParameterDefinitions());
  for (const [method, args] of [
    ['setParameter', ['camera.wander', 0.2]],
    ['setParameter', ['sample.coverage-mode', 2]],
    ['setParameter', ['sample.coverage-mode', 1.6]],
    ['setShaderChainParameters', [[{ name: 'sample.coverage-mode', value: 0.6 }]]],
    ['setShaderChainParameters', [[{ name: 'sample.pattern-freq', value: 1.3 }]]],
  ]) {
    engine.setAnimationsPaused(false);
    fake.setAnimationsPaused(false);
    const write = (target) => method === 'setParameter' ? target[method](...args)
      : callWorkbenchBinding(target, method, args);
    assert.equal(write(fake).value, write(engine).value);
    assert.equal(engine.getAnimationsPaused(), true);
    assert.equal(fake.getAnimationsPaused(), engine.getAnimationsPaused());
    assert.deepEqual(fake.getParameterDefinitions(), engine.getParameterDefinitions());
  }
  for (const target of [engine, fake]) {
    target.setAnimationsPaused(false);
    target.setParameter('missing', 1);
    assert.equal(target.getAnimationsPaused(), false);
  }
});

test('modulation writes and batches match the engine admission and atomicity', () => {
  const fake = new FakeChainEngine();
  for (const target of [engine, fake]) {
    target.setEffect('ShaderChain');
    assert.equal(chainCall(target, 'setShaderChain', [...DEFAULT_CHAIN,
      {instance: 'modulation', operator: 'color.modulate.v1'}]).code, 'APPLIED');
    assert.equal(target.setParameter('modulation.sine-frequency', BAKED_AXIAL_FREQUENCY_MAX + 1).value,
      M.ParamSetResult.APPLIED.value);
    target.setAnimationsPaused(false);
    const before = chainCall(target, 'getSnapshot');
    for (const [field, value] of [['modulation-source', 1], ['pattern-scale', 9],
      ['pattern-noise-basis', 1], ['pattern-contrast', 1]]) {
      assert.equal(target.setParameter(`modulation.${field}`, value).value,
        M.ParamSetResult.INADMISSIBLE.value, field);
      assert.deepEqual(chainCall(target, 'getSnapshot'), before, field);
    }
    assert.equal(chainCall(target, 'setShaderChainParameters', [
      {name: 'camera.wander', value: 0.4}, {name: 'modulation.pattern-scale', value: 9},
    ]).value, M.ParamSetResult.INADMISSIBLE.value);
    assert.deepEqual(chainCall(target, 'getSnapshot'), before);
    assert.equal(chainCall(target, 'setShaderChainParameters', [
      {name: 'modulation.modulation-source', value: 1},
      {name: 'modulation.modulation-evaluation', value: 0},
    ]).value, M.ParamSetResult.APPLIED.value);
    const recipe = chainCall(target, 'getSnapshot').modulation[0].recipe;
    assert.equal(recipe.source, 1);
    assert.equal(recipe.evaluation, 0);
    assert.equal(target.getAnimationsPaused(), true);
  }
  assert.deepEqual(fake.getParameterDefinitions(), engine.getParameterDefinitions());
});

test('modulation value limits are the bounds the engine admits', () => {
  engine.setEffect('ShaderChain');
  assert.equal(chainCall(engine, 'setShaderChain', [...DEFAULT_CHAIN,
    {instance: 'modulation', operator: 'color.modulate.v1'}]).code, 'APPLIED');
  const definition = (field) => engine.getParameterDefinitions()
    .find((d) => d.name === `modulation.${field}`);
  const value = (field) => {
    const d = definition(field);
    return d.options ? d.options[d.value] : d.value;
  };
  const select = (field, option) => assert.equal(engine.setParameter(`modulation.${field}`,
    definition(field).options.indexOf(option)), M.ParamSetResult.APPLIED, `${field}=${option}`);
  const admits = (field, candidate) => {
    const before = chainCall(engine, 'getSnapshot');
    const result = engine.setParameter(`modulation.${field}`, candidate);
    if (result === M.ParamSetResult.APPLIED) assert.equal(chainCall(engine, 'restoreSnapshot', before),
      M.ChainSnapshotRestoreResult.APPLIED);
    return result === M.ParamSetResult.APPLIED;
  };
  const probe = (field) => {
    const limits = modulationValueLimits(field, value);
    assert.ok(limits, field);
    const { min, max } = definition(field);
    if (Number.isFinite(limits.min)) {
      assert.equal(admits(field, limits.min), true, `${field} at its lower limit`);
      if (limits.min > min) assert.equal(admits(field, limits.min - 0.01), false, `${field} below its limit`);
    }
    assert.equal(admits(field, limits.max), true, `${field} at its upper limit`);
    assert.ok(limits.max < max, `${field} limit lies inside its declared range`);
    assert.equal(admits(field, limits.max + 0.01), false, `${field} above its limit`);
  };
  select('modulation-evaluation', 'baked-cube');
  probe('pattern-scale');
  for (const [source, fields] of [['directional-sine', ['sine-frequency']],
    ['sphere-interference', ['interference-frequency', 'interference-frequency-b']],
    ['sphere-smooth-grid', ['grid-frequency', 'grid-frequency-b']]]) {
    select('modulation-source', source);
    for (const field of fields) probe(field);
  }
  select('modulation-source', 'noise');
  select('modulation-mechanic', definition('modulation-mechanic').options
    .find((option) => option !== 'hue-rotation'));
  probe('modulation-amount');
});

test('chain refusal statuses match the fake engine payload contracts', () => {
  const fake = new FakeChainEngine();
  fake.setEffect('ShaderChain');
  assert.equal(engine.setEffect('ShaderChain'), M.EffectSetResult.INSTALLED);
  const max = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog()).budgets.max_chain_ops;
  const duplicate = { instance: 'same', operator: 'sphere.rotate.v2' };
  const payloads = [null, [null], [duplicate, null], [],
    Array.from({ length: max + 1 }, () => ({})), [duplicate, duplicate]];
  const plain = ({ status, code, entryIndex }) => ({ status: status.value, code, entryIndex });
  for (const payload of payloads) {
    const refused = plain(chainCall(engine, 'setShaderChain', payload));
    assert.equal(typeof refused.status, 'number');
    assert.notEqual(refused.status, ChainStatus.OK.value);
    assert.equal(refused.code, Object.keys(ChainStatus).find((name) => ChainStatus[name].value === refused.status));
    assert.deepEqual(refused, plain(chainCall(fake, 'setShaderChain', payload)));
  }
  assert.equal(engine.setEffect('Comets'), M.EffectSetResult.INSTALLED);
  fake.setEffect('Comets');
  assert.equal(engine.getShaderChainBindings(), null);
  assert.equal(fake.getShaderChainBindings(), null);
});

function chainFixture() {
  const fake = new FakeChainEngine();
  fake.setEffect('ShaderChain');
  engine.setEffect('ShaderChain');
  for (const target of [engine, fake])
    assert.equal(chainCall(target, 'setShaderChain', [...DEFAULT_CHAIN,
      {instance: 'modulation', operator: 'color.modulate.v1'}]).code, 'APPLIED');
  const saved = chainCall(engine, 'getSnapshot');
  return {fake, saved};
}

test('chain snapshots expose matching fake and engine key sets', () => {
  const {fake, saved} = chainFixture();
  const snapshot = chainCall(fake, 'getSnapshot');
  assert.deepEqual(Object.keys(snapshot).sort(), Object.keys(saved).sort());
  assert.deepEqual(snapshot.paletteBank.cycles.map(cycle => cycle.subFrame),
    saved.paletteBank.cycles.map(cycle => cycle.subFrame));
});

test('chain snapshot decoders refuse malformed payload shapes', () => {
  const {fake, saved} = chainFixture();
  const missingPause = structuredClone(saved);
  delete missingPause.animationsPaused;
  const budgets = fake.catalog.budgets;
  for (const snapshot of [null, { schemaVersion: 3 }, missingPause,
    { ...saved, chain: [] }, { ...saved, chain: null }, { ...saved, parameters: null },
    { ...saved, chain: [null] }, { ...saved, chain: [{instance: 1, operator: 'sphere.rotate.v2'}] },
    { ...saved, chain: [{instance: 'camera', operator: 1}] },
    { ...saved, chain: [{instance: 'camera'}] },
    { ...saved, parameters: [null] }, { ...saved, parameters: [{name: 1, value: 0}] },
    { ...saved, parameters: [{name: 'camera.wander', value: '0.5'}] },
    { ...saved, runtime: null }, { ...saved, paletteBank: {} },
    { ...saved, chain: Array(budgets.max_chain_ops + 1).fill(null) },
    { ...saved, parameters: Array(budgets.max_params + 1).fill(null) },
    { ...saved, runtime: Array(budgets.max_chain_ops + 1).fill(null) },
    { ...saved, paletteBank: { ...saved.paletteBank, hues: null } },
    { ...saved, paletteBank: { ...saved.paletteBank, cycles: null } },
    { ...saved, paletteBank: { ...saved.paletteBank, hues: [] } },
    { ...saved, paletteBank: { ...saved.paletteBank, cycles: [] } }]) {
    const refused = chainCall(engine, 'restoreSnapshot', snapshot).value;
    assert.equal(typeof refused, 'number');
    assert.notEqual(refused, ChainSnapshotRestoreResult.APPLIED.value);
    assert.equal(chainCall(fake, 'restoreSnapshot', snapshot).value, refused);
  }
});

test('chain snapshot restores reject invalid parameter and runtime values', () => {
  const {fake, saved} = chainFixture();
  const [write] = saved.parameters;
  const enumName = fake.definitions.find((definition) => definition.options)?.name;
  assert.ok(enumName, 'the default chain exposes an enum parameter');
  const [entry] = saved.runtime;
  for (const snapshot of [
    { ...saved, parameters: [{ ...write, value: NaN }] },
    { ...saved, parameters: [write, write] },
    { ...saved, parameters: [{ name: 'unknown', value: 0 }] },
    { ...saved, parameters: [{ ...write, value: 1e9 }] },
    { ...saved, parameters: [{ name: enumName, value: 0.5 }] },
    { ...saved, runtime: [] },
    { ...saved, runtime: [...saved.runtime, entry] },
    { ...saved, runtime: [...saved.runtime, { ...entry, instance: 'unknown' }] },
    { ...saved, runtime: saved.runtime.map((item, index) => index ? item : { ...item, kind: 'phase-clock-v1', state: { phase: 0 } }) },
    { ...saved, runtime: saved.runtime.map((item) => item.kind !== 'modulation-clock-v1' ? item
      : {...item, state: {...item.state, initialized: false, phaseTurns: 0.5}}) },
  ]) {
    assert.equal(chainCall(engine, 'restoreSnapshot', snapshot).value, ChainSnapshotRestoreResult.INVALID_VALUE.value);
    assert.equal(chainCall(fake, 'restoreSnapshot', snapshot).value, ChainSnapshotRestoreResult.INVALID_VALUE.value);
  }
});

test('fake chain snapshots round-trip runtime and palette state', () => {
  const {fake, saved} = chainFixture();
  assert.equal(chainCall(fake, 'restoreSnapshot', saved), ChainSnapshotRestoreResult.APPLIED);
  assert.deepEqual(chainCall(fake, 'getSnapshot').runtime, saved.runtime);
  assert.deepEqual(chainCall(fake, 'getSnapshot').paletteBank, saved.paletteBank);
});

test('recipe snapshot restores preserve admitted modulation variants', () => {
  const {fake, saved} = chainFixture();
  chainCall(fake, 'restoreSnapshot', saved);
  const fakeDefault = chainCall(fake, 'getSnapshot');
  assert.equal(chainCall(engine, 'restoreSnapshot', fakeDefault).value, ChainSnapshotRestoreResult.APPLIED.value);
  for (const change of [
    (recipe) => { recipe.evaluation = 0; recipe.noise.variant = 1; },
    (recipe) => { recipe.noise.variant = 1; recipe.mechanic.kind = 1; },
  ]) {
    const snapshot = structuredClone(saved);
    change(snapshot.modulation[0].recipe);
    for (const target of [engine, fake]) {
      assert.equal(chainCall(target, 'restoreSnapshot', snapshot).value,
        ChainSnapshotRestoreResult.APPLIED.value);
      assert.deepEqual(chainCall(target, 'getSnapshot').modulation, snapshot.modulation);
    }
  }
});

test('chain snapshot seeds respect signed 32-bit bounds', () => {
  const {fake, saved} = chainFixture();
  for (const seed of [-0x80000000, -1, 0x7fffffff, -0x80000001, 0x80000000, 3e9]) {
    for (const field of ['recipe', 'spatial', 'noise']) {
      const snapshot = structuredClone(saved);
      if (field === 'recipe') snapshot.modulation[0].recipe.seed = seed;
      else if (field === 'spatial') snapshot.runtime.find(({kind}) => kind === 'spatial-walk-v2').state.noiseSeed = seed;
      else {
        const noise = {instance: 'noise', operator: 'warp.vector-noise.v2'};
        const chain = [...DEFAULT_CHAIN.slice(0, 2), noise, ...DEFAULT_CHAIN.slice(2)];
        for (const target of [engine, fake])
          assert.equal(chainCall(target, 'setShaderChain', chain).code, 'APPLIED');
        Object.assign(snapshot, chainCall(engine, 'getSnapshot'));
        snapshot.runtime.find(({kind}) => kind === 'noise-clock-v1').state.noiseSeed = seed;
      }
      const expected = seed >= -0x80000000 && seed <= 0x7fffffff
        ? ChainSnapshotRestoreResult.APPLIED : ChainSnapshotRestoreResult.INVALID_VALUE;
      assert.equal(chainCall(engine, 'restoreSnapshot', snapshot).value, expected.value, `${field}: ${seed}`);
      assert.equal(chainCall(fake, 'restoreSnapshot', snapshot), expected, `${field}: ${seed}`);
    }
  }
});

test('palette snapshots require subframes and store float32 progress', () => {
  const {fake, saved} = chainFixture();
  delete saved.paletteBank.cycles[1].subFrame;
  for (const target of [engine, fake])
    assert.equal(chainCall(target, 'restoreSnapshot', saved).value, ChainSnapshotRestoreResult.INVALID_VALUE.value);

  const progress = 0.1;
  for (const cycle of saved.paletteBank.cycles) cycle.subFrame = progress;
  for (const target of [engine, fake]) {
    assert.equal(chainCall(target, 'restoreSnapshot', saved).value, ChainSnapshotRestoreResult.APPLIED.value);
    for (const cycle of chainCall(target, 'getSnapshot').paletteBank.cycles)
      assert.equal(cycle.subFrame, Math.fround(progress));
  }
});

test('palette snapshot restores reject inconsistent fade state', () => {
  const {fake, saved} = chainFixture();
  const advanced = structuredClone(saved);
  const nextSequence = 3;
  advanced.paletteBank.hues.fill((nextSequence - 1) * PALETTE_HUE_STEP);
  for (const cycle of advanced.paletteBank.cycles) {
    cycle.nextSequence = nextSequence;
    cycle.fadeActive = true;
    cycle.frame = 1;
  }
  for (const target of [engine, fake]) {
    assert.equal(chainCall(target, 'restoreSnapshot', advanced).value, ChainSnapshotRestoreResult.APPLIED.value);
    assert.deepEqual(chainCall(target, 'getSnapshot').paletteBank, advanced.paletteBank);
  }
  for (const cycle of advanced.paletteBank.cycles) cycle.frame = PALETTE_FADE_FRAMES - 1;
  advanced.paletteBank.cycles[0].displayDirty = !advanced.paletteBank.cycles[0].displayDirty;
  for (const target of [engine, fake]) {
    assert.equal(chainCall(target, 'restoreSnapshot', advanced).value, ChainSnapshotRestoreResult.APPLIED.value);
    assert.deepEqual(chainCall(target, 'getSnapshot').paletteBank, advanced.paletteBank);
  }
  for (const change of [
    (snapshot) => { snapshot.paletteBank.chroma = -0.1; },
    (snapshot) => { snapshot.paletteBank.chroma = 1.1; },
    (snapshot) => { snapshot.paletteBank.cycles[0].nextSequence = 1; },
    (snapshot) => { snapshot.paletteBank.hues[0] += 1; },
    (snapshot) => { snapshot.paletteBank.cycles[0].frame -= 1; },
    (snapshot) => { snapshot.paletteBank.cycles[0].subFrame = 0.5; },
    ...[-0.1, 1 - Number.EPSILON, 1.5, '0', null, NaN].map(value => (snapshot) => {
      for (const cycle of snapshot.paletteBank.cycles) cycle.subFrame = value;
    }),
    (snapshot) => {
      snapshot.paletteBank.cycles[0].nextSequence += 1;
      snapshot.paletteBank.hues[0] += PALETTE_HUE_STEP;
    },
    (snapshot) => { snapshot.paletteBank.cycles[0].frame = PALETTE_FADE_FRAMES; },
    (snapshot) => { snapshot.paletteBank.cycles[0].fadeActive = false; },
  ]) {
    const snapshot = structuredClone(advanced);
    change(snapshot);
    for (const target of [engine, fake])
      assert.equal(chainCall(target, 'restoreSnapshot', snapshot).value, ChainSnapshotRestoreResult.INVALID_VALUE.value);
  }
});

test('engine and fake snapshots enforce the same palette sequence headroom', () => {
  const {fake, saved} = chainFixture();
  for (const [sequence, expected] of [
    [PALETTE_MAX_SNAPSHOT_SEQUENCE, ChainSnapshotRestoreResult.APPLIED],
    [PALETTE_MAX_SNAPSHOT_SEQUENCE + 1, ChainSnapshotRestoreResult.INVALID_VALUE],
  ]) {
    const snapshot = structuredClone(saved);
    snapshot.paletteBank.hues.fill(((sequence - 1) * PALETTE_HUE_STEP) >>> 0);
    for (const cycle of snapshot.paletteBank.cycles) {
      cycle.nextSequence = sequence;
      cycle.fadeActive = false;
      cycle.frame = 0;
    }
    for (const target of [engine, fake]) {
      assert.equal(chainCall(target, 'restoreSnapshot', snapshot).value, expected.value, `sequence ${sequence}`);
    }
  }
});

test('palette decoding precedes the empty chain check, which precedes palette semantics', () => {
  const {fake, saved} = chainFixture();
  const snapshot = structuredClone(saved);
  snapshot.chain = [];
  snapshot.paletteBank.chroma = -0.1;
  for (const target of [engine, fake]) {
    assert.equal(chainCall(target, 'restoreSnapshot', snapshot).value,
      ChainSnapshotRestoreResult.INVALID_LENGTH.value);
  }
  snapshot.paletteBank.cycles[0] = null;
  for (const target of [engine, fake]) {
    assert.equal(chainCall(target, 'restoreSnapshot', snapshot).value,
      ChainSnapshotRestoreResult.INVALID_VALUE.value);
  }
});

test('engine and fake snapshots agree on ripple wave count and reject null waves', () => {
  const fake = new FakeChainEngine();
  const waveCounts = [];
  for (const target of [engine, fake]) {
    target.setEffect('ShaderChain');
    assert.equal(chainCall(target, 'setShaderChain', [DEFAULT_CHAIN[0],
      {instance: 'ripple', operator: 'sphere.displace.ripple.v2'}, ...DEFAULT_CHAIN.slice(1)]).code,
    'APPLIED');
    const before = chainCall(target, 'getSnapshot');
    const invalid = structuredClone(before);
    const {waves} = invalid.runtime.find(({kind}) => kind === 'ripple-burst-v1').state;
    waveCounts.push(waves.length);
    waves[0] = null;
    assert.equal(chainCall(target, 'restoreSnapshot', invalid).value,
      ChainSnapshotRestoreResult.INVALID_VALUE.value);
    assert.deepEqual(chainCall(target, 'getSnapshot'), before);
  }
  assert.equal(waveCounts[1], waveCounts[0], 'fake and engine ripple wave capacity');
});

test('every catalog operator matches fake snapshot runtime kinds and state keys', () => {
  const fake = new FakeChainEngine();
  fake.setEffect('ShaderChain');
  engine.setEffect('ShaderChain');
  for (const operator of fake.catalog.operators) {
    const chain = [];
    if (operator.fragment_input) {
      const producer = fake.catalog.operators.find((op) => suppliesFragment(op.fragment_output, 'curve'));
      chain.push({ instance: 'sample', operator: producer.id });
    } else {
      if (operator.input !== 'sphere') chain.push(DEFAULT_CHAIN[1]);
      if (operator.input === 'field' || operator.input === 'color') chain.push(DEFAULT_CHAIN[2]);
    }
    if (operator.input === 'color') chain.push(DEFAULT_CHAIN[3]);
    chain.push({ instance: 'target', operator: operator.id });
    if (operator.output === 'sphere') chain.push(DEFAULT_CHAIN[1]);
    if (operator.output === 'sphere' || operator.output === 'plane') chain.push(DEFAULT_CHAIN[2]);
    if (operator.output !== 'color') chain.push(DEFAULT_CHAIN[3]);
    for (const target of [engine, fake])
      assert.equal(chainCall(target, 'setShaderChain', chain).code, 'APPLIED', operator.id);
    const shape = (target) => {
      const entry = chainCall(target, 'getSnapshot').runtime.find(({ instance }) => instance === 'target');
      return { kind: entry?.kind ?? 'none', keys: Object.keys(entry?.state ?? {}).sort() };
    };
    assert.deepEqual(shape(fake), shape(engine), operator.id);
    const snapshot = JSON.parse(JSON.stringify(chainCall(engine, 'getSnapshot')));
    assert.equal(chainCall(engine, 'restoreSnapshot', snapshot), M.ChainSnapshotRestoreResult.APPLIED,
      operator.id);
    assert.deepEqual(chainCall(engine, 'getSnapshot').runtime, snapshot.runtime, operator.id);
  }
});

test('effect-panel snapshot fixtures restore on the real engine and conformant fake', () => {
  for (const target of [engine, new FakeChainEngine()]) {
    target.setEffect('ShaderChain');
    for (const value of [0, 0.5, 1]) {
      assert.equal(chainCall(target, 'restoreSnapshot', chainSnapshot(value)).value,
        ChainSnapshotRestoreResult.APPLIED.value);
    }
  }
});

function knotworkOptions(field) {
  const catalog = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog());
  const knotwork = catalog.operators.find(({id}) => id === KNOTWORK_OPERATOR);
  const {values} = knotwork.params.find(({id}) => id === field);
  assert.ok(values.length, field);
  return values;
}

test('Knotwork override labels match the smaller face sizes of each catalog solid', () => {
  for (const solid of knotworkOptions('solid')) {
    const name = solid.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const mesh = M.MeshOps.fromSolidName(name);
    assert.ok(mesh, solid);
    try {
      const sizes = [...new Set(mesh.getFaces().counts)].sort((a, b) => a - b);
      assert.ok(sizes.length > 0, solid);
      sizes.pop();
      for (const field of ['motif', 'curve']) {
        const labels = ['small', 'middle'].map(size => knotworkFaceLabel(`${size}-${field}`, solid));
        const expected = sizes.map(size => `${size}-sided ${field}`);
        while (expected.length < labels.length) expected.push(null);
        assert.deepEqual(labels, expected, solid);
      }
    } finally {
      mesh.delete();
      M.MeshOps.clearToolingMemory();
    }
  }
});

test('Knotwork motif substitutions preserve the rendered frame at two and four ports', () => {
  const motifs = knotworkOptions('motif');
  const ports = knotworkOptions('ports');
  const render = (motif, count) => {
    assert.equal(engine.setEffect('ShaderChain'), M.EffectSetResult.INSTALLED);
    assert.equal(chainCall(engine, 'setShaderChain', [
      {instance: 'sample', operator: KNOTWORK_OPERATOR}, DEFAULT_CHAIN[3],
    ]).code, 'APPLIED');
    assert.equal(chainCall(engine, 'setShaderChainParameters', [
      {name: 'sample.ports', value: ports.indexOf(count)},
      {name: 'sample.motif', value: motifs.indexOf(motif)},
    ]), M.ParamSetResult.APPLIED);
    engine.drawFrame();
    const pixels = engine.getPixels().slice();
    assert.ok(pixels.some(v => v !== 0), `${motif} at ${count} ports`);
    return pixels;
  };
  for (const count of ['two', 'four']) {
    for (const motif of motifs) {
      const effective = knotworkMotif(motif, count);
      assert.deepEqual(render(motif, count), render(effective, count),
        `${motif} and ${effective} at ${count} ports`);
    }
  }
});

test('field integer dropdowns and mode gates follow the real engine catalog', () => {
  engine.setEffect('ShaderChain');
  const bindings = engine.getShaderChainBindings();
  try {
    assert.equal(bindings.setShaderChain([
      {instance: 'field', operator: 'sphere.displace.potential.v1'},
      {instance: 'wave', operator: 'sphere.displace.rossby-haurwitz.v1'},
      ...DEFAULT_CHAIN.slice(1),
    ]).code, 'APPLIED');
    const definitions = () => engine.getParameterDefinitions();
    const catalog = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog());
    const operator = catalog.operators.find((entry) => entry.id === 'sphere.displace.potential.v1');
    const catalogField = (operatorId, field) => catalog.operators
      .find((entry) => entry.id === operatorId).params.find((param) => param.id === field);
    for (const field of ['term-1-l', 'term-1-m']) {
      const control = definitions().find((entry) => entry.name === `field.${field}`);
      assert.deepEqual(control.options, catalogField(operator.id, field).values);
      assert.equal(control.step, 1);
    }
    const order = definitions().find((entry) => entry.name === 'wave.order');
    const orderField = catalogField('sphere.displace.rossby-haurwitz.v1', 'order');
    assert.deepEqual(order.options, orderField.values);
    assert.equal(order.step, 1);
    assert.equal(order.requestedValue, orderField.values.indexOf(orderField.default));
    assert.equal(engine.setParameter('field.term-1-l', 2), M.ParamSetResult.APPLIED);
    assert.equal(engine.setParameter('field.term-1-m', 3), M.ParamSetResult.INADMISSIBLE);
    const termOrder = catalogField(operator.id, 'term-1-m');
    assert.equal(definitions().find((entry) => entry.name === 'field.term-1-m').requestedValue,
      termOrder.values.indexOf(termOrder.default));

    const declarations = operator.params.map((field) => declarationFromCatalogField('field', field, operator.id));
    const chain = [{label: 'field', operator: operator.id}];
    const inactive = () => deactivatedParameterIds(declarations,
      Object.fromEntries(definitions().map((definition) => [definition.name,
        definition.options ? definition.options[definition.requestedValue] : definition.requestedValue])),
      chain, catalog);
    for (const field of ['l', 'm', 'phase']) assert.equal(inactive().has(`field.term-1-${field}`), false);
    assert.equal(engine.setParameter('field.term-1-type', 2), M.ParamSetResult.APPLIED);
    for (const field of ['l', 'm', 'phase']) assert.equal(inactive().has(`field.term-1-${field}`), true);
    assert.equal(inactive().has('field.term-1-amplitude'), false);
    assert.equal(inactive().has('field.term-1-kind'), false);
    assert.equal(engine.setParameter('field.term-1-type', 0), M.ParamSetResult.APPLIED);
    for (const field of ['l', 'm', 'phase']) assert.equal(inactive().has(`field.term-1-${field}`), false);
  } finally { bindings.delete(); }
});

test('harmonic potential writes enforce degree and order atomically on both engines', () => {
  for (const target of [engine, new FakeChainEngine()]) {
    target.setEffect('ShaderChain');
    assert.equal(chainCall(target, 'setShaderChain', [
      {instance: 'field', operator: 'sphere.displace.potential.v1'},
      ...DEFAULT_CHAIN.slice(1),
    ]).code, 'APPLIED');
    const values = () => target.getParameterDefinitions()
      .map(({name, value, requestedValue, acceptedValue}) => ({name, value, requestedValue, acceptedValue}));
    const write = (field, value) => ({name: 'field.term-1-' + field, value});
    const set = (field, value) => target.setParameter(write(field, value).name, value).value;
    const batch = (...writes) => chainCall(target, 'setShaderChainParameters', writes).value;
    const {APPLIED, INADMISSIBLE} = M.ParamSetResult;
    assert.equal(set('l', 2), APPLIED.value);
    target.setAnimationsPaused(false);
    const before = values();
    assert.equal(set('m', 3), INADMISSIBLE.value);
    assert.equal(batch(write('m', 3), write('l', 1)), INADMISSIBLE.value);
    assert.deepEqual(values(), before);
    assert.equal(target.getAnimationsPaused(), false);
    assert.equal(batch(write('m', 3), write('l', 3)), APPLIED.value);
    assert.equal(set('l', 2), INADMISSIBLE.value);
    assert.equal(set('type', 2), APPLIED.value);
    assert.equal(set('l', 2), APPLIED.value);
    assert.equal(set('type', 0), INADMISSIBLE.value);
    assert.equal(batch(write('type', 0), write('m', 2)), APPLIED.value);
  }
});

test('chain preset batches restore Mobius generators and refuse nonfinite edits transactionally', () => {
  assert.ok(resolutionOk(engine.setResolution(W, H)));
  assert.equal(engine.setEffect('ShaderChain'), M.EffectSetResult.INSTALLED);
  const chain = [DEFAULT_CHAIN[0],
    {instance: 'lens', operator: 'sphere.lens.mobius.v3'}, ...DEFAULT_CHAIN.slice(1)];
  const values = {'lens.spin-x': 1, 'lens.spin-y': 0, 'lens.spin-z': -1,
    'lens.push-x': 0.5, 'lens.push-y': -0.25, 'lens.push-z': 0};
  const compiled = {document: {
    descriptor: {chain: chain.map(({instance, operator}) => ({label: instance, operator}))},
    preset_bank: {presets: [{preset_id: 'generator', values}]},
  }};
  const apply = () => applyChainDocument({engine, module: M, compiled, presetId: 'generator',
    syncEffectGui() {}, invalidate() {}});
  assert.equal(apply(), null);
  const snapshot = () => Object.fromEntries(engine.getParameterDefinitions()
    .filter(({name}) => name.startsWith('lens.')).map(({name, value}) => [name, value]));
  assert.deepEqual(snapshot(), values);
  assert.equal(engine.setParameter('lens.spin-x', NaN), M.ParamSetResult.NON_FINITE);
  assert.deepEqual(snapshot(), values);
  assert.equal(chainCall(engine, 'setShaderChainParameters', [
    {name: 'lens.spin-x', value: 2}, {name: 'lens.push-x', value: NaN},
  ]), M.ParamSetResult.NON_FINITE);
  assert.deepEqual(snapshot(), values);
  const invalid = chainCall(engine, 'getSnapshot');
  invalid.parameters.find(({name}) => name === 'lens.push-x').value = 7;
  assert.equal(chainCall(engine, 'restoreSnapshot', invalid), M.ChainSnapshotRestoreResult.INVALID_VALUE);
  assert.deepEqual(snapshot(), values);
  assert.equal(chainCall(engine, 'setShaderChainParameters',
    Object.keys(values).map((name) => ({name, value: 0}))), M.ParamSetResult.APPLIED);
  assert.deepEqual(snapshot(), Object.fromEntries(Object.keys(values).map((name) => [name, 0])));
  assert.equal(apply(), null);
  assert.deepEqual(snapshot(), values);
});

test('chain parameter batch boundary reports malformed and oversized payloads', () => {
  assert.ok(resolutionOk(engine.setResolution(W, H)));
  assert.equal(engine.setEffect('ShaderChain'), M.EffectSetResult.INSTALLED);
  assert.equal(chainCall(engine, 'setShaderChain', DEFAULT_CHAIN).code, 'APPLIED');
  const before = engine.getParameterDefinitions();
  const name = before[0].name;
  for (const payload of [null, undefined, {}, [null], [undefined],
    [{ name: 1, value: 0 }], [{ name }], [{ name, value: '0.5' }]]) {
    const writes = Array.isArray(payload) ? [{ name, value: 0.5 }, ...payload] : payload;
    assert.equal(chainCall(engine, 'setShaderChainParameters', writes), M.ParamSetResult.MALFORMED_PAYLOAD);
  }
  const catalog = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog());
  assert.equal(chainCall(engine, 'setShaderChainParameters',
    Array(catalog.budgets.max_params + 1).fill({ name, value: 0 })),
  M.ParamSetResult.TOO_LONG);
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.equal(chainCall(engine, 'setShaderChainParameters', [{ name, value }]), M.ParamSetResult.NON_FINITE);
  }
  assert.deepEqual(engine.getParameterDefinitions(), before);
});

test('setShaderChain refuses transactionally and names the offending entry', () => {
  assert.ok(resolutionOk(engine.setResolution(W, H)), `${W}x${H} must stay buildable`);
  assert.equal(engine.setEffect('ShaderChain'), M.EffectSetResult.INSTALLED);
  assert.equal(chainCall(engine, 'setShaderChain', DEFAULT_CHAIN).code, 'APPLIED');
  const generation = engine.getParamGeneration();
  const names = Array.from(engine.getParameterDefinitions(), (d) => d.name);

  const unknown = chainCall(engine, 'setShaderChain', [
    { instance: 'camera', operator: 'sphere.rotate.v2' },
    { instance: 'project', operator: 'project.unknown.v9' },
    { instance: 'sample', operator: 'sample.grid.v4' },
    { instance: 'colorize', operator: 'colorize.generated-palette.v4' },
  ]);
  assert.equal(unknown.status, M.ChainStatus.UNKNOWN_OPERATOR);
  assert.equal(unknown.code, 'UNKNOWN_OPERATOR');
  assert.equal(unknown.entryIndex, 1,
    'the refusal must name the entry that failed the lookup');
  assert.equal(engine.getParamGeneration(), generation,
    'a refused chain must not bump the generation');
  assert.deepEqual(Array.from(engine.getParameterDefinitions(), (d) => d.name),
    names, 'a refused chain must leave the active program registered');

  assert.equal(chainCall(engine, 'setShaderChain', 'nonsense').status, M.ChainStatus.MALFORMED_PAYLOAD);
  assert.equal(chainCall(engine, 'setShaderChain', 'nonsense').code, 'MALFORMED_PAYLOAD',
    'a non-array payload is refused at the boundary, never a trap');
});

test('retired chain operators are absent and refuse without changing the live program', () => {
  engine.setEffect('ShaderChain');
  assert.equal(chainCall(engine, 'setShaderChain', DEFAULT_CHAIN).code, 'APPLIED');
  const before = chainCall(engine, 'getSnapshot');
  const catalog = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog());
  for (const operator of RETIRED_OPERATORS) {
    assert.equal(catalog.operators.some((entry) => entry.id === operator), false);
    const result = chainCall(engine, 'setShaderChain', [{instance: 'retired', operator}]);
    assert.equal(result.status, M.ChainStatus.UNKNOWN_OPERATOR);
    assert.equal(result.code, 'UNKNOWN_OPERATOR');
    assert.deepEqual(chainCall(engine, 'getSnapshot'), before);
  }
});


const DIFFERENTIAL_CHAIN = [
  ...DEFAULT_CHAIN.slice(0, 3),
  {instance: 'coverage', operator: 'field.coverage.probability.v1'},
  DEFAULT_CHAIN[3],
  {instance: 'modulation', operator: 'color.modulate.v1'},
];

function snapshotDifferential(edit, expected, {recipeOnly = false, chain = DIFFERENTIAL_CHAIN} = {}) {
  const real = engine;
  const fake = new FakeChainEngine();
  for (const target of [real, fake]) {
    target.setEffect('ShaderChain');
    assert.equal(chainCall(target, 'setShaderChain', chain).code, 'APPLIED');
  }
  const candidate = chainCall(real, 'getSnapshot');
  if (recipeOnly) delete candidate.runtime;
  edit(candidate);
  for (const target of [real, fake]) {
    const before = chainCall(target, 'getSnapshot');
    const result = chainCall(target, 'restoreSnapshot', structuredClone(candidate));
    assert.equal(result.value, M.ChainSnapshotRestoreResult[expected].value);
    const after = chainCall(target, 'getSnapshot');
    if (expected !== 'APPLIED') assert.deepEqual(after, before);
    else if (recipeOnly) {
      assert.deepEqual(after.modulation, candidate.modulation);
      assert.equal(chainCall(target, 'restoreSnapshot', after).value, M.ChainSnapshotRestoreResult.APPLIED.value);
    } else {
      assert.deepEqual(after.runtime, candidate.runtime);
      assert.deepEqual(after.paletteBank,
        {...candidate.paletteBank, chroma: Math.fround(candidate.paletteBank.chroma)});
      const restored = new Map(after.parameters.map(({name, value}) => [name, value]));
      for (const {name, value} of candidate.parameters)
        assert.equal(restored.get(name), Math.fround(value), name);
    }
  }
}

const rippleChain = [DEFAULT_CHAIN[0], {instance: 'ripple', operator: 'sphere.displace.ripple.v2'},
  ...DEFAULT_CHAIN.slice(1)];

test('snapshot restore accepts the catalog maximum for ripple thickness', () => snapshotDifferential((snapshot) => {
  const catalog = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog());
  const ripple = catalog.operators.find(({id}) => id === 'sphere.displace.ripple.v2');
  snapshot.parameters.find(({name}) => name === 'ripple.thickness').value =
    ripple.params.find(({id}) => id === 'thickness').max;
}, 'APPLIED', {chain: rippleChain}));

test('snapshot restore checks chroma after rounding to float', () => snapshotDifferential((snapshot) => {
  snapshot.paletteBank.chroma = 1 + Number.EPSILON;
}, 'APPLIED'));

for (const [phase, age, expected] of [
  [1 - Number.EPSILON, -49, 'APPLIED'],
  [0, 1000, 'APPLIED'],
  [1, 0, 'INVALID_VALUE'],
  [0, -50, 'INVALID_VALUE'],
  [0, 1001, 'INVALID_VALUE'],
]) {
  test(`real/fake ripple phase ${phase} and age ${age}`, () => snapshotDifferential((snapshot) => {
    const {state} = snapshot.runtime.find(({instance}) => instance === 'ripple');
    state.phase = phase;
    state.waves[0].age = age;
  }, expected, {chain: rippleChain}));
}

const planarChain = [DEFAULT_CHAIN[1], {instance: 'sample', operator: 'sample.planar.v1'}, DEFAULT_CHAIN[3]];
test('real/fake snapshots reject the previous schema version', () => snapshotDifferential(
  (snapshot) => { snapshot.schemaVersion -= 1; }, 'UNSUPPORTED_VERSION', {chain: planarChain}));

test('planar clocks reject an out-of-range noise phase', () => snapshotDifferential((snapshot) => {
  snapshot.runtime.find(({instance}) => instance === 'sample').state.projectedNoise.phase = 1;
}, 'INVALID_VALUE', {chain: planarChain}));

for (const [instance, values] of [
  ['camera', {position: [0, 0, 0]}],
  ['camera', {direction: [0, 0, 2]}],
  ['camera', {position: [1, 0, 0], direction: [1, 0, 0]}],
  ['camera', {wander: [1, 1, 0, 0]}],
  ['camera', {spinPhase: 2 * Math.PI}],
  ['sample', {primary: -2 * Math.PI}],
  ['colorize', {oscillationPhase: 1}],
  ['colorize', {oscillationPhase: 1 - Number.EPSILON}],
  ['modulation', {phaseTurns: -0.25}],
]) {
  test(`real/fake snapshots reject ${instance} ${JSON.stringify(values)}`, () => snapshotDifferential((snapshot) => {
    Object.assign(snapshot.runtime.find((entry) => entry.instance === instance).state, values);
  }, 'INVALID_VALUE'));
}

for (const [operator, used, unused] of [
  ['sphere.lens.twist.v2', {primary: 0.375, secondary: -0.625}, ['angle']],
  ['sphere.displace.potential.v1', {primary: 0.375}, ['secondary', 'angle']],
  ['sphere.displace.rossby-haurwitz.v1', {primary: 0.375}, ['secondary', 'angle']],
  ['sphere.displace.symmetric.v2', {primary: 0.375}, ['secondary', 'angle']],
]) {
  const chain = [DEFAULT_CHAIN[0], {instance: 'stage', operator}, ...DEFAULT_CHAIN.slice(1)];
  const edit = (values) => (snapshot) => Object.assign(
    snapshot.runtime.find(({instance}) => instance === 'stage').state, values);
  test(`real/fake ${operator} snapshots restore the clocks it uses`, () =>
    snapshotDifferential(edit(used), 'APPLIED', {chain}));
  for (const slot of unused) {
    test(`real/fake ${operator} snapshots reject a nonzero ${slot} clock`, () =>
      snapshotDifferential(edit({...used, [slot]: 1.25}), 'INVALID_VALUE', {chain}));
  }
}

test('writing the same modulation source preserves its phase', () => {
  const {fake, saved} = chainFixture();
  const clock = (snapshot) => snapshot.runtime.find(({instance}) => instance === 'modulation').state;
  clock(saved).phaseTurns = 0.375;
  for (const target of [engine, fake]) {
    assert.equal(chainCall(target, 'restoreSnapshot', saved).value, M.ChainSnapshotRestoreResult.APPLIED.value);
    assert.equal(target.setParameter('modulation.modulation-source', clock(saved).source).value,
      M.ParamSetResult.APPLIED.value);
    assert.equal(clock(chainCall(target, 'getSnapshot')).phaseTurns, clock(saved).phaseTurns);
  }
});

const probabilityState = (snapshot) => snapshot.runtime
  .find(({instance}) => instance === 'coverage').state;
for (const [name, edit, expected] of [
  ['probability state round-trip', (s) => Object.assign(probabilityState(s), {seed: 17, frame: 23}), 'APPLIED'],
  ['probability uint32 endpoints', (s) => Object.assign(probabilityState(s), {seed: 0, frame: 0xffffffff}), 'APPLIED'],
  ['probability maximum seed', (s) => Object.assign(probabilityState(s), {seed: 0xffffffff, frame: 0}), 'APPLIED'],
  ['negative probability frame', (s) => { probabilityState(s).frame = -1; }, 'INVALID_VALUE'],
  ['fractional probability seed', (s) => { probabilityState(s).seed = 0.5; }, 'INVALID_VALUE'],
  ['overflow probability seed', (s) => { probabilityState(s).seed = 0x100000000; }, 'INVALID_VALUE'],
  ['missing probability frame', (s) => { delete probabilityState(s).frame; }, 'INVALID_VALUE'],
  ['negative probability seed', (s) => { probabilityState(s).seed = -1; }, 'INVALID_VALUE'],
  ['fractional probability frame', (s) => { probabilityState(s).frame = 0.5; }, 'INVALID_VALUE'],
  ['overflow probability frame', (s) => { probabilityState(s).frame = 0x100000000; }, 'INVALID_VALUE'],
  ['missing probability seed', (s) => { delete probabilityState(s).seed; }, 'INVALID_VALUE'],
  ['wrong probability runtime kind', (s) => {
    Object.assign(s.runtime.find(({instance}) => instance === 'coverage'),
      {kind: 'phase-clock-v1', state: {phase: 0}});
  }, 'INVALID_VALUE'],
]) {
  test(`real/fake snapshot differential: ${name}`, () => snapshotDifferential(edit, expected));
}

for (const [name, edit, expected] of [
  ['default recipe', () => {}, 'APPLIED'],
  ['direct sine recipe', (r) => { r.source = 1; r.evaluation = 0; }, 'APPLIED'],
  ['direct interference recipe', (r) => { r.source = 2; r.evaluation = 0; }, 'APPLIED'],
  ['direct grid recipe', (r) => { r.source = 3; r.evaluation = 0; }, 'APPLIED'],
  ['direct displacement recipe', (r) => { r.source = 4; r.evaluation = 0; }, 'APPLIED'],
  ['unsupported recipe version', (r) => { r.version = 2; }, 'INVALID_VALUE'],
  ['fractional recipe seed', (r) => { r.seed = 0.5; }, 'INVALID_VALUE'],
  ['unknown recipe source', (r) => { r.source = 5; }, 'INVALID_VALUE'],
  ['nonboolean enabled flag', (r) => { r.enabled = 1; }, 'INVALID_VALUE'],
  ['negative noise scale', (r) => { r.noise.scale = -1; }, 'INVALID_VALUE'],
  ['nonfinite noise speed', (r) => { r.noise.speed = Infinity; }, 'INVALID_VALUE'],
  ['configured noise with octave contrast', (r) => { r.noise.contrast = 1; }, 'INVALID_VALUE'],
  ['baked sine recipe', (r) => { r.source = 1; }, 'APPLIED'],
  ['baked sine over frequency limit', (r) => { r.source = 1; r.sine.frequency = 3; }, 'INVALID_VALUE'],
  ['baked interference over frequency limit', (r) => { r.source = 2; r.interference.frequencyB = 3; },
    'INVALID_VALUE'],
  ['baked grid at summed frequency limit', (r) => {
    r.source = 3; r.grid.frequency = 1; r.grid.frequencyB = 1;
  }, 'APPLIED'],
  ['baked grid over summed frequency limit', (r) => {
    r.source = 3; r.grid.frequency = 1.5; r.grid.frequencyB = 1;
  }, 'INVALID_VALUE'],
  ['baked displacement recipe', (r) => { r.source = 4; }, 'APPLIED'],
  ['baked noise over scale limit', (r) => { r.noise.scale = BAKED_MODULATION_SCALE_MAX + 1; }, 'INVALID_VALUE'],
  ['zero active sine axis', (r) => { r.source = 1; r.evaluation = 0; r.sine.axis = [0, 0, 0]; }, 'INVALID_VALUE'],
  ['missing grid axis', (r) => { delete r.grid.axis; }, 'INVALID_VALUE'],
]) {
  test(`real/fake recipe differential: ${name}`, () => snapshotDifferential(
    (s) => edit(s.modulation[0].recipe), expected, {recipeOnly: true}));
}

test('chain and inherited snapshot refusals retain the active program', () => {
  const {budgets} = JSON.parse(M.ShaderChainBindings.getShaderChainCatalog());
  const coordinate = {instance: 'coordinate', operator: 'field.transfer.fragment-coordinate.v1'};
  const overflow = Array.from({length: 6}, (_, i) => ({instance: `mod-${i}`, operator: 'color.modulate.v1'}));
  for (const target of [engine, new FakeChainEngine()]) {
    target.setEffect('ShaderChain');
    const before = chainCall(target, 'getSnapshot');
    const generation = target.getParamGeneration();
    for (const [chain, code, index] of [
      [[{...DEFAULT_CHAIN[0], instance: 'bad.id'}, ...DEFAULT_CHAIN.slice(1)], 'MALFORMED_INSTANCE', 0],
      [DEFAULT_CHAIN.map((entry, i) => i === 1
        ? {...entry, instance: 'a'.repeat(budgets.max_instance_id_length + 1)} : entry), 'MALFORMED_INSTANCE', 1],
      [[...DEFAULT_CHAIN, ...overflow], 'PARAM_OVERFLOW', -1],
      [DEFAULT_CHAIN.slice(2), 'ENTRY_FAMILY', 0],
      [DEFAULT_CHAIN.slice(0, -1), 'EXIT_FAMILY', 2],
      [DEFAULT_CHAIN.filter((_, index) => index !== 1), 'CARRIER_MISMATCH', 1],
      [[...DEFAULT_CHAIN.slice(0, 3), coordinate, DEFAULT_CHAIN[3]], 'FRAGMENT_MISMATCH', 3],
      [[...DEFAULT_CHAIN.slice(0, 3), coordinate], 'FRAGMENT_MISMATCH', 3],
      [[coordinate, DEFAULT_CHAIN[3]], 'FRAGMENT_MISMATCH', 0],
      [[{instance: 'missing', operator: 'missing'}, {...DEFAULT_CHAIN[0], instance: 'bad.id'}],
        'UNKNOWN_OPERATOR', 0],
    ]) {
      const refusal = chainCall(target, 'setShaderChain', chain);
      assert.equal(refusal.code, code);
      assert.equal(refusal.entryIndex, index);
      assert.equal(target.getParamGeneration(), generation);
      assert.deepEqual(chainCall(target, 'getSnapshot'), before);
    }
    const invalid = structuredClone(before);
    invalid.runtime[0].kind = 'toString';
    assert.equal(chainCall(target, 'restoreSnapshot', invalid).value, ChainSnapshotRestoreResult.INVALID_VALUE.value);
    assert.deepEqual(chainCall(target, 'getSnapshot'), before);
  }
});
