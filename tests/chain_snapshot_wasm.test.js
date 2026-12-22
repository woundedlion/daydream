import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import createModule from '../generated/holosphere_wasm.js';
import {callWorkbenchBinding} from '../src/engine/workbench_bindings.js';
import {readFileSync} from 'node:fs';
import {bakedTopologyFields, compileShaderDocument, documentModulationBinding, evaluateTransition, fixedDerivedBinding} from '../generated/shader/shader_workbench.mjs';
import {documentFromChainSnapshot, scratchChainDocument} from '../src/workbench/shader/chain_document_store.js';
import {applyChainDocument, departureForSample, writeChainParameters} from '../src/workbench/shader/chain_apply.js';
import {applyFixedShaderDocument} from '../src/workbench/shader/shader_documents.js';
import {currentChainSnapshot} from './helpers/chain_snapshot.js';
import {changePlanarSource} from '../src/workbench/shader/chain_planar_source.js';
import {CHAIN_SNAPSHOT_SCHEMA_VERSION} from '../src/workbench/shader/shader_deeplink.js';

const catalog = JSON.parse(readFileSync(new URL('../generated/shader/engine_catalog.json', import.meta.url), 'utf8'));

const module = await createModule({print: () => {}});
const engine = new module.HolosphereEngine();
const capture = () => callWorkbenchBinding(engine, 'getSnapshot', []);
const restore = (snapshot) => callWorkbenchBinding(engine, 'restoreSnapshot', [snapshot]);
after(() => engine.delete());

test('the shared current snapshot fixture restores on the compiled engine', () => {
  engine.setEffect('ShaderChain');
  assert.equal(capture().schemaVersion, CHAIN_SNAPSHOT_SCHEMA_VERSION);
  assert.equal(restore(currentChainSnapshot()), module.ChainSnapshotRestoreResult.APPLIED);
});

test('every catalog document preset applies to its compiled engine', () => {
  const patterns = new URL('../generated/shader/patterns/', import.meta.url);
  const patternsCatalog = JSON.parse(readFileSync(new URL('catalog.json', patterns), 'utf8'));
  const sources = patternsCatalog.source_documents;
  let applied = 0;
  for (const [effectId, filename] of Object.entries(sources)) {
    const compiled = compileShaderDocument(readFileSync(new URL(filename, patterns), 'utf8'), {catalog});
    assert.equal(compiled.status, 'VALID', effectId);
    assert.equal(engine.setEffect(effectId), module.EffectSetResult.INSTALLED, effectId);
    const referenceIds = engine.getPresetIds();
    for (const preset of compiled.document.preset_bank.presets) {
      assert.equal(applyFixedShaderDocument(engine, module, compiled, preset.preset_id,
        referenceIds, bakedTopologyFields(catalog), fixedDerivedBinding, catalog), null,
      `${effectId}/${preset.preset_id}`);
      applied += 1;
    }
  }
  assert.deepEqual(Object.keys(sources).sort(),
    patternsCatalog.product_group.children.map(({effect_id}) => effect_id).sort());
  assert.ok(applied > 0);
});

function writePreview(definitions, step, hold) {
  const {values, sourceMorph, modulationMorphs, paletteMorph} = step;
  const departure = departureForSample(step, hold);
  const written = writeChainParameters(engine, module, definitions, Object.entries(values), {
    transition: true, departure, sourceMorph, modulationMorphs, paletteMorph,
  });
  assert.deepEqual(written, {refusal: null, code: null}, step.segue + ' frame ' + step.evaluation);
  return departure;
}

test('GridWarp installs its authored presets and its chain preview morphs an edited planar source', () => {
  const source = readFileSync(new URL('../generated/shader/patterns/grid_warp.shader.json', import.meta.url), 'utf8');
  const compiled = compileShaderDocument(source, {catalog});
  assert.equal(compiled.status, 'VALID');
  const {preset_bank: authored} = compiled.document;
  const preview = structuredClone(compiled.document);
  const {descriptor, preset_bank: bank} = preview;
  const [origin] = bank.presets;
  const from = origin.preset_id;
  const to = 'preview-spiral';
  const sample = descriptor.chain.find(({operator}) => operator === 'sample.grid.v4').label;
  const kindId = sample + '.source';
  const wanderId = 'camera.wander';
  bank.presets.push({...origin, preset_id: to, values: {...origin.values, [wanderId]: 0.2}});
  bank.choreography.generated_order.push(to);
  bank.choreography.dwell[to] = bank.choreography.dwell[from];
  const operators = new Map(catalog.operators.map((operator) => [operator.id, operator]));
  assert.equal(changePlanarSource(preview, sample, to, 'spiral', operators).ok, true);
  const edge = {from, to, duration: 8, easing: 'LINEAR', path_policy: 'parallel'};
  bank.edges.push(edge);
  const edited = compileShaderDocument(preview, {catalog});
  assert.equal(edited.status, 'VALID', JSON.stringify(edited.diagnostics));
  const frameCount = edge.duration;
  const frames = Array.from({length: frameCount}, (_, index) =>
    evaluateTransition(descriptor, bank, from, to, index + 1, catalog));
  const kind = frames[0].values[kindId];
  assert.notEqual(kind.from, kind.to);
  assert.ok(kind.mix > 0 && kind.mix < 1);
  assert.equal(frames[0].sourceMorph.from[kindId], kind.from);
  assert.equal(frames[0].sourceMorph.to[kindId], kind.to);

  engine.setResolution(96, 20);
  assert.equal(engine.setEffect('grid-warp'), module.EffectSetResult.INSTALLED);
  assert.equal(engine.getPresetBankDigestForEffect('grid-warp'), compiled.preset_bank_digest);
  assert.equal(engine.getPresetBankDigest(), compiled.preset_bank_digest);
  assert.deepEqual(engine.getPresetIds(), authored.presets.map(({preset_id}) => preset_id));
  assert.equal(engine.startPresetTransition(0, authored.presets.length), false);
  engine.drawFrame();
  assert.ok(engine.getPixels().some((channel) => channel !== 0));

  assert.equal(engine.setEffect('shader-chain'), module.EffectSetResult.INSTALLED);
  assert.equal(applyChainDocument({engine, module, compiled: edited, presetId: from,
    syncEffectGui: () => {}, invalidate: () => {}}), null);
  engine.setAnimationsPaused(false);
  const definitions = engine.getParameterDefinitions();
  const wander = definitions.findIndex(({name}) => name === wanderId);
  assert.ok(wander >= 0);
  for (const step of frames) {
    writePreview(definitions, step, false);
    engine.drawFrame();
    assert.equal(engine.getAnimationsPaused(), false, 'interpreter playback keeps clocks running');
    assert.equal(engine.getParamValues()[wander], Math.fround(step.values[wanderId]));
  }
  assert.ok(engine.getPixels().some((channel) => channel !== 0));
});

test('a CRUMBLE preview admits the authored noise control', () => {
  const source = readFileSync(new URL('../generated/shader/patterns/river_stones.shader.json', import.meta.url), 'utf8');
  const compiled = compileShaderDocument(source, {catalog});
  assert.equal(compiled.status, 'VALID');
  const {descriptor, preset_bank: bank} = compiled.document;
  const edge = {...bank.edges[0], segue: 'CRUMBLE', noise: 0.25, duration: 8};
  engine.setResolution(96, 20);
  assert.equal(engine.setEffect('shader-chain'), module.EffectSetResult.INSTALLED);
  assert.equal(applyChainDocument({engine, module, compiled, presetId: edge.from,
    syncEffectGui: () => {}, invalidate: () => {}}), null);
  const definitions = engine.getParameterDefinitions();
  for (const frame of [0, 1]) {
    const step = evaluateTransition(descriptor, {...bank, edges: [edge]}, edge.from, edge.to, frame, catalog);
    assert.equal(writePreview(definitions, step, false).noise, edge.noise);
    engine.drawFrame();
  }
});

test('a same-kind tessellation scrub renders the authored endpoint fields', () => {
  const source = readFileSync(new URL('../generated/shader/patterns/river_stones.shader.json', import.meta.url), 'utf8');
  const compiled = compileShaderDocument(source, {catalog});
  assert.equal(compiled.status, 'VALID');
  const {descriptor, preset_bank: authored} = compiled.document;
  const from = authored.presets[0];
  const to = {
    ...from, preset_id: 'preview-endpoint', values: {
      ...from.values, 'sample.cell-scale': 4.75, 'sample.cell-softness': 0.32,
    },
  };
  const bank = {
    ...authored, presets: [from, to], edges: [{
      from: from.preset_id, to: to.preset_id, duration: 8, easing: 'LINEAR',
      path_policy: descriptor.path_policies.find(({kind}) => kind === 'PARALLEL').id,
    }],
  };
  const sampleAt = (frame) => evaluateTransition(descriptor, bank, from.preset_id, to.preset_id, frame, catalog);
  const {sourceMorph} = sampleAt(4);
  assert.equal(sourceMorph.from['sample.cell-scale'], from.values['sample.cell-scale']);
  assert.equal(sourceMorph.to['sample.cell-scale'], to.values['sample.cell-scale']);
  assert.equal(sourceMorph.to['sample.cell-softness'], to.values['sample.cell-softness']);

  engine.setResolution(96, 20);
  assert.equal(engine.setEffect('shader-chain'), module.EffectSetResult.INSTALLED);
  assert.equal(applyChainDocument({engine, module, compiled, presetId: from.preset_id,
    syncEffectGui: () => {}, invalidate: () => {}}), null);
  const origin = capture();
  const definitions = engine.getParameterDefinitions();
  const draw = () => {
    engine.drawFrame();
    return Uint16Array.from(engine.getPixels());
  };
  const drawPreset = (preset) => {
    assert.equal(restore(origin), module.ChainSnapshotRestoreResult.APPLIED);
    const result = writeChainParameters(engine, module, definitions, Object.entries(preset.values));
    assert.deepEqual(result, {refusal: null, code: null});
    return draw();
  };
  const scrub = (frame, morph = true) => {
    assert.equal(restore(origin), module.ChainSnapshotRestoreResult.APPLIED);
    for (let index = Math.min(frame, 1); index <= frame; ++index) {
      const step = sampleAt(index);
      writePreview(definitions, morph ? step : {...step, sourceMorph: undefined}, index === frame);
    }
    return draw();
  };
  const interpolatedControls = scrub(4, false);
  const sampledFields = scrub(4);
  assert.ok(sampledFields.some((channel) => channel !== 0));
  assert.notDeepEqual(sampledFields, interpolatedControls);

  const start = drawPreset(from);
  const end = drawPreset(to);
  const morphStart = scrub(0);
  const morphEnd = scrub(sourceMorph.duration);
  const pixelDelta = (frame, reference) =>
    frame.reduce((total, channel, index) => total + Math.abs(channel - reference[index]), 0);
  assert.ok(pixelDelta(morphStart, start) < pixelDelta(morphStart, end),
    'the first scrub frame is closer to the source preset');
  assert.ok(pixelDelta(morphEnd, end) < pixelDelta(morphEnd, start),
    'the last scrub frame is closer to the destination preset');
});

test('Ash Cloud applies its real compiled controls and validates unregistered readonly fields', () => {
  const compiled = compileShaderDocument(readFileSync(new URL('../generated/shader/patterns/ash_cloud.shader.json', import.meta.url), 'utf8'), {catalog});
  engine.setEffect('ash-cloud');
  const preset = compiled.document.preset_bank.presets[0];
  const referenceIds = engine.getPresetIds();
  const apply = () => applyFixedShaderDocument(engine, module, compiled, preset.preset_id,
    referenceIds, bakedTopologyFields(catalog), fixedDerivedBinding, catalog);
  assert.equal(apply(), null);
  const id = 'modulate.grid-axis-b-x';
  const binding = documentModulationBinding(compiled.document.descriptor, id);
  assert.ok(binding);
  assert.equal(engine.getParameterDefinitions().some(({name}) => name.endsWith('grid-axis-b-x')), false);
  const definition = engine.getDocumentParameterDefinitions().find(entry =>
    entry.resource === binding.resource && entry.id === binding.id);
  assert.equal(definition.readonly, true);
  assert.equal(Math.fround(preset.values[id]), Math.fround(definition.value));
  preset.values[id] += 1;
  assert.match(apply(), /grid-axis-b-x.*must match the fixed build/);
});

function installModulatedChain() {
  engine.setEffect('ShaderChain');
  const chain = callWorkbenchBinding(engine, 'getProgram', []);
  assert.equal(callWorkbenchBinding(engine, 'setShaderChain', [[...chain,
    {instance: 'modulation', operator: 'color.modulate.v1'}]]).code, 'APPLIED');
}

/**
 * Evolves a wandering ShaderChain, snapshots it, and records the frames that follow uninterrupted.
 * @param {boolean} temporal Column-time sampling for every draw.
 * @returns {{snapshot: object, frames: Uint16Array[]}} The snapshot and the next five frames.
 */
function evolve(temporal) {
  engine.setResolution(96, 20);
  engine.setTemporalSampling(temporal);
  const install = () => {
    installModulatedChain();
    assert.equal(callWorkbenchBinding(engine, 'setShaderChainParameters', [[
      {name: 'camera.wander', value: 0.1}, {name: 'project.projection-wander', value: 0.2},
      {name: 'sample.speed', value: 0.004}, {name: 'modulation.pattern-speed', value: 0.0003},
    ]]), module.ParamSetResult.APPLIED);
    engine.setAnimationsPaused(false);
  };
  install();
  for (let frame = 0; frame < 713; frame += 1) engine.drawFrame();
  const snapshot = capture();
  assert.ok(snapshot.runtime.find((entry) => entry.instance === 'camera').state.walkTime > 0);
  assert.ok(snapshot.paletteBank.cycles.some((cycle) => cycle.frame > 0));
  const frames = [];
  for (let frame = 0; frame < 5; frame += 1) { engine.drawFrame(); frames.push(Uint16Array.from(engine.getPixels())); }
  assert.ok(frames.some((pixels) => pixels.some((value) => value !== 0)), 'reference frames are not black');
  install();
  engine.drawFrame();
  assert.notDeepEqual(Uint16Array.from(engine.getPixels()), frames[0],
    'a fresh chain with the same parameters renders differently, so parity needs the restored state');
  return {snapshot, frames};
}

/** Replaces the current effect and restores `snapshot` into a fresh ShaderChain. */
function restoreFresh(snapshot) {
  installModulatedChain();
  assert.equal(restore(snapshot), module.ChainSnapshotRestoreResult.APPLIED);
}

test('typed snapshots continue flat-sampled rendering exactly across effect replacement', (t) => {
  t.after(() => engine.setTemporalSampling(true));
  const {snapshot, frames} = evolve(false);
  restoreFresh(snapshot);
  for (const expected of frames) { engine.drawFrame(); assert.deepEqual(engine.getPixels(), expected); }
});

test('a restored snapshot draws its first temporal frame at the current endpoint, then continues exactly', (t) => {
  t.after(() => engine.setTemporalSampling(true));
  const {snapshot, frames} = evolve(true);
  engine.setTemporalSampling(false);
  restoreFresh(snapshot);
  engine.drawFrame();
  const endpoint = Uint16Array.from(engine.getPixels());
  assert.notDeepEqual(endpoint, frames[0], 'column history changes the uninterrupted first frame');
  engine.setTemporalSampling(true);
  restoreFresh(snapshot);
  engine.drawFrame();
  assert.deepEqual(engine.getPixels(), endpoint);
  for (const expected of frames.slice(1)) { engine.drawFrame(); assert.deepEqual(engine.getPixels(), expected); }
});

test('snapshot validation refuses malformed state transactionally', () => {
  installModulatedChain();
  assert.equal(callWorkbenchBinding(engine, 'setShaderChainParameters', [[
    {name: 'camera.wander', value: 0.1}, {name: 'sample.speed', value: 0.004},
    {name: 'modulation.modulation-amount', value: 0.5},
  ]]), module.ParamSetResult.APPLIED);
  engine.setAnimationsPaused(false);
  for (let frame = 0; frame < 64; frame += 1) engine.drawFrame();
  const advanced = capture();
  installModulatedChain();
  engine.setAnimationsPaused(true);
  const previous = capture();
  for (const section of ['parameters', 'modulation', 'runtime', 'paletteBank'])
    assert.notDeepEqual(advanced[section], previous[section], `${section} differ, so a partial apply is observable`);
  const result = module.ChainSnapshotRestoreResult;
  const changes = [
    [(value) => { value.schemaVersion = 1; }, result.UNSUPPORTED_VERSION],
    [(value) => { value.chain = []; }, result.INVALID_LENGTH],
    [(value) => { value.parameters[0].value = NaN; }, result.INVALID_VALUE],
    [(value) => { value.parameters.push({...value.parameters[0]}); }, result.INVALID_VALUE],
    [(value) => { delete value.modulation; }, result.INVALID_VALUE],
    [(value) => { value.modulation[0].recipe.source = 5; }, result.INVALID_VALUE],
    [(value) => { value.modulation[0].recipe.mechanic.amount = NaN; }, result.INVALID_VALUE],
    [(value) => { value.modulation[0].recipe.mechanic.amount = 10; }, result.INVALID_VALUE],
    [(value) => { value.modulation[0].recipe.noise.speed = 100; }, result.INVALID_VALUE],
    [(value) => { value.modulation[0].recipe.sine.offset = 1000; }, result.INVALID_VALUE],
    [(value) => { value.modulation[0].recipe.sine.axis = [100, 0, 0]; }, result.INVALID_VALUE],
    [(value) => { value.modulation[0].recipe.noise.variant = 7; }, result.INVALID_VALUE],
    [(value) => { value.modulation = Array(catalog.budgets.max_chain_ops + 1).fill(value.modulation[0]); }, result.INVALID_LENGTH],
    [(value) => { value.runtime.pop(); }, result.INVALID_VALUE],
    [(value) => { value.runtime[0].state.walkTime = -1; }, result.INVALID_VALUE],
    [(value) => { value.paletteBank.cycles[0].frame = -1; }, result.INVALID_VALUE],
  ];
  for (const [change, expected] of changes) {
    const candidate = structuredClone(advanced);
    change(candidate);
    assert.equal(restore(candidate), expected);
    assert.deepEqual(capture(), previous);
  }
  const accepted = structuredClone(previous);
  accepted.modulation[0].recipe.mechanic.amount = 3;
  assert.equal(restore(accepted), result.APPLIED);
  assert.equal(capture().modulation[0].recipe.mechanic.amount, 3);
});

test('snapshot restore accepts compatible versions and preserves the running chain on refusal', () => {
  installModulatedChain();
  const current = capture();
  assert.equal(restore(current), module.ChainSnapshotRestoreResult.APPLIED);
  assert.equal(restore({...current, schemaVersion: 5}), module.ChainSnapshotRestoreResult.APPLIED);
  assert.deepEqual(capture(), current);
  for (const schemaVersion of [4, current.schemaVersion + 1]) {
    assert.equal(restore({...current, schemaVersion}), module.ChainSnapshotRestoreResult.UNSUPPORTED_VERSION);
    assert.deepEqual(capture(), current);
  }
});

test('snapshot capability handles reject stale effect and geometry instances', () => {
  engine.setEffect('ShaderChain');
  const bindings = engine.getShaderChainBindings();
  const snapshot = bindings.getSnapshot();
  engine.setDisplayCaps(3, 4);
  try {
    assert.equal(bindings.getSnapshot(), null);
    assert.equal(bindings.restoreSnapshot(snapshot), module.ChainSnapshotRestoreResult.NOT_SHADER_CHAIN);
  } finally {
    bindings.delete();
    engine.setDisplayCaps(0, 0);
  }
  engine.setEffect('Comets');
  assert.equal(engine.getShaderChainBindings(), null);
});

for (const [name, release] of [
  ['engine', ({temporary}) => temporary.delete()],
  ['chain handle', ({bindings}) => bindings.delete()],
]) {
  test(`${name} deletion from a snapshot accessor traps and marks the module unusable`, async () => {
    const isolated = await createModule({print: () => {}, printErr: () => {}});
    const temporary = new isolated.HolosphereEngine();
    temporary.setEffect('ShaderChain');
    const bindings = temporary.getShaderChainBindings();
    const snapshot = bindings.getSnapshot();
    const parameters = snapshot.parameters;
    Object.defineProperty(snapshot, 'parameters', {
      enumerable: true, get() { release({temporary, bindings}); return parameters; },
    });
    assert.throws(() => bindings.restoreSnapshot(snapshot), WebAssembly.RuntimeError);
    assert.equal(isolated.HS_MODULE_DEAD, true);
  });
}

test('a throwing snapshot accessor leaves the current program usable', () => {
  engine.setEffect('ShaderChain');
  const previous = capture();
  const payload = structuredClone(previous);
  Object.defineProperty(payload, 'parameters', {
    enumerable: true, get() { throw new Error('broken snapshot accessor'); },
  });
  assert.equal(restore(payload), module.ChainSnapshotRestoreResult.INVALID_VALUE);
  assert.deepEqual(capture(), previous);
  assert.equal(restore(previous), module.ChainSnapshotRestoreResult.APPLIED);
});

test('a snapshot accessor may rebuild geometry without trapping internal handles', () => {
  engine.setEffect('ShaderChain');
  const bindings = engine.getShaderChainBindings();
  const snapshot = bindings.getSnapshot();
  const parameters = snapshot.parameters;
  Object.defineProperty(snapshot, 'parameters', {
    enumerable: true, get() { engine.setDisplayCaps(3, 4); return parameters; },
  });
  try {
    assert.equal(bindings.restoreSnapshot(snapshot), module.ChainSnapshotRestoreResult.NOT_SHADER_CHAIN);
  } finally {
    bindings.delete();
    engine.setDisplayCaps(0, 0);
  }
});

test('real modulation snapshots import every authored preset field', () => {
  const document = scratchChainDocument(catalog, [
    {label: 'project', operator: 'project.stereographic.v2'},
    {label: 'sample', operator: 'sample.grid.v4'},
    {label: 'colorize', operator: 'colorize.generated-palette.v4'},
    {label: 'ink', operator: 'color.modulate.v1'},
  ]);
  const preset = document.preset_bank.presets[0];
  Object.assign(preset.values, {
    'ink.modulation-source': 'sphere-smooth-grid',
    'ink.modulation-evaluation': 'direct',
    'ink.modulation-mechanic': 'opacity',
    'ink.modulation-amount': 0.375,
    'ink.pattern-noise-basis': 'ridged3',
    'ink.pattern-noise-variant': 'octave-contour',
    'ink.pattern-scale': 2.5,
    'ink.pattern-speed': -0.000125,
    'ink.pattern-contrast': 1.25,
    'ink.grid-frequency': 3.5,
    'ink.grid-offset': 0.25,
    'ink.grid-speed': -0.03125,
  });
  const compiled = compileShaderDocument(JSON.stringify(document), {catalog});
  assert.equal(compiled.status, 'VALID', JSON.stringify(compiled.diagnostics));
  engine.setEffect('ShaderChain');
  assert.equal(applyChainDocument({engine, module, compiled, presetId: preset.preset_id,
    syncEffectGui() {}, invalidate() {}}), null);
  const snapshot = capture();
  assert.ok(snapshot.modulation.some(({instance}) => instance === 'ink'));
  const imported = documentFromChainSnapshot(snapshot, catalog);
  const checked = compileShaderDocument(JSON.stringify(imported), {catalog});
  assert.equal(checked.status, 'VALID', JSON.stringify(checked.diagnostics));
  const actual = checked.document.preset_bank.presets[0].values;
  for (const [name, value] of Object.entries(preset.values)) {
    assert.equal(typeof actual[name] === 'number' ? Math.fround(actual[name]) : actual[name],
      typeof value === 'number' ? Math.fround(value) : value, name);
  }
});

test('curve bands drifting with the palette survive a document clone, parameter edit and restore', () => {
  const document = scratchChainDocument(catalog, [
    {label: 'sample', operator: 'sample.spherical-knotwork.v1'},
    {label: 'coordinate', operator: 'field.transfer.fragment-coordinate.v1'},
    {label: 'colorize', operator: 'colorize.generated-palette.v4'},
  ]);
  const preset = document.preset_bank.presets[0];
  Object.assign(preset.values, {'sample.output': 'ribbons', 'coordinate.read': 'progress',
    'coordinate.repeats': 3, 'coordinate.spacing': 'equal-length', 'colorize.phase-motion': 'continuous',
    'colorize.phase-oscillation-speed': -0.004, 'colorize.palette-mapping': 'bell'});
  const compiled = compileShaderDocument(JSON.stringify(document), {catalog});
  assert.equal(compiled.status, 'VALID', JSON.stringify(compiled.diagnostics));
  engine.setResolution(96, 20);
  engine.setTemporalSampling(true);
  engine.setEffect('ShaderChain');
  engine.setAnimationsPaused(false);
  assert.equal(applyChainDocument({engine, module, compiled, presetId: preset.preset_id,
    syncEffectGui() {}, invalidate() {}}), null);
  for (let i = 0; i < 5; ++i) engine.drawFrame();
  const saved = capture();
  const clock = (snapshot) =>
    snapshot.runtime.find(({instance}) => instance === 'colorize').state.oscillationPhase;
  assert.ok(clock(saved) > 0);
  const clone = documentFromChainSnapshot(structuredClone(saved), catalog);
  const values = clone.preset_bank.presets[0].values;
  assert.equal(values['coordinate.repeats'], 3);
  assert.equal(values['coordinate.spacing'], 'equal-length');
  const edit = () => {
    const result = writeChainParameters(engine, module, engine.getParameterDefinitions(),
      [['colorize.phase-oscillation-speed', 0], ['coordinate.read', 'segment'], ['coordinate.repeats', 2]]);
    assert.deepEqual(result, {refusal: null, code: null});
    engine.drawFrame();
    assert.equal(clock(capture()), clock(saved));
    // A restore draws the first frame at its endpoint, then resumes column sampling.
    engine.drawFrame();
    return Uint16Array.from(engine.getPixels());
  };
  const expected = edit();
  assert.ok(expected.some((value) => value !== 0));
  assert.equal(restore(saved), module.ChainSnapshotRestoreResult.APPLIED);
  assert.deepEqual(edit(), expected);
});
