import { ownedEditors, ENGINE_CATALOG, SCRATCH, MODULE, onChange, CHAIN_STUDY, editorWorkbench, exportedValues, interceptRestoreSnapshot } from "../helpers/shader_document_harness.js";
import { compileShaderDocument } from "../../generated/shader/shader_workbench.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { applyChainDocument } from "../../src/workbench/shader/chain_apply.js";
import { callWorkbenchBinding } from "../../src/engine/workbench_bindings.js";
import { scratchChainDocument } from "../../src/workbench/shader/chain_document_store.js";
import { decodeShaderStateHash, encodeShaderStateHash } from "../../src/workbench/shader/shader_deeplink.js";
import { FakeChainEngine, ChainSnapshotRestoreResult } from "../helpers/fake_engine.js";
import { RETIRED_OPERATORS } from "../helpers/retired_operators.js";

test('a chain snapshot restores its program and accepted parameters into the editor', async () => {
  const engine = new FakeChainEngine();
  engine.setEffect('shader-chain');
  engine.setParameter('sample.pattern-freq', 2.25);
  engine.setAnimationsPaused(true);
  const bindings = engine.getShaderChainBindings();
  const snapshot = bindings.getSnapshot();
  bindings.delete();
  const harness = await editorWorkbench({source: null, pausedFromEngine: true,
    search: `?effect=ShaderChain&fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}`});
  assert.equal(harness.elements.get('shader-animation-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(harness.animationWrites.at(-1), true);
  const restored = harness.engine.getShaderChainBindings();
  assert.deepEqual(restored.getProgram(), snapshot.chain);
  assert.equal(harness.engine.getParameterDefinitions().find((entry) => entry.name === 'sample.pattern-freq').acceptedValue, 2.25);
  restored.delete();
  const linked = await decodeShaderStateHash(harness.win.location.hash);
  assert.deepEqual(JSON.parse(JSON.stringify(linked.chainSnapshot)), snapshot);
  assert.equal(linked.paused, snapshot.animationsPaused);
  assert.equal(harness.controller.preservesOriginalLink(), false);
});

test('discarding an imported query snapshot requires confirmation until export', async () => {
  const engine = new FakeChainEngine();
  engine.setEffect('shader-chain');
  engine.setParameter('sample.pattern-freq', 2.25);
  const snapshot = callWorkbenchBinding(engine, 'getSnapshot', []);
  const harness = await editorWorkbench({source: null,
    search: `?fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}`});
  const source = harness.elements.get('shader-document-select');
  const prompts = [];
  harness.win.confirm = (message) => { prompts.push(message); return false; };
  source.value = '';
  await onChange(source)();
  assert.deepEqual(prompts, ['Discard unexported shader edits?']);
  assert.equal(source.value, '__loaded-document__');
  assert.deepEqual(callWorkbenchBinding(harness.engine, 'getSnapshot', []), snapshot);

  assert.equal(await harness.controller.exportShader(), true);
  source.value = '';
  await onChange(source)();
  assert.equal(prompts.length, 1);
  assert.equal(source.value, '');
});

for (const route of ['link', 'query']) {
  test(`${route} Twist snapshots restore total angles and runtime`, async () => {
    const catalog = JSON.parse(ENGINE_CATALOG);
    const twist = catalog.operators.find((operator) => operator.id === 'sphere.lens.twist.v2');
    const document = scratchChainDocument(catalog, [
      {label: 'lens', operator: twist.id}, ...SCRATCH.descriptor.chain,
    ]);
    const distribution = Math.fround(0.7);
    const angle = -9;
    Object.assign(document.preset_bank.presets[0].values,
      {'lens.twist-angle': angle, 'lens.twist-distribution': distribution});
    const engine = new FakeChainEngine();
    engine.setEffect('shader-chain');
    const compiled = compileShaderDocument(document, {catalog});
    assert.equal(compiled.status, 'VALID');
    assert.equal(applyChainDocument({engine, module: MODULE, compiled, presetId: 'catalog-defaults',
      syncEffectGui() {}, invalidate() {}}), null);
    const snapshot = callWorkbenchBinding(engine, 'getSnapshot', []);
    Object.assign(snapshot.runtime.find(({instance}) => instance === 'lens').state,
      {primary: 0.375, secondary: -0.625, angle: 0});
    snapshot.animationsPaused = true;
    const before = structuredClone(snapshot);
    const payload = gzipSync(JSON.stringify({d: document, p: 'catalog-defaults', b: [], a: true, s: snapshot})).toString('base64url');
    const hash = route === 'link' ? `#shader=v2.${payload}` : '';
    const search = route === 'query' ? `?fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}`
      : '?effect=ShaderChain';
    const harness = await editorWorkbench({source: null, hash, search, pausedFromEngine: true});
    assert.equal(harness.controller.preservesOriginalLink(), false,
      harness.elements.get('shader-document-status').textContent);
    const restored = callWorkbenchBinding(harness.engine, 'getSnapshot', []);
    assert.equal(restored.parameters.find(({name}) => name === 'lens.twist-angle')?.value, angle);
    assert.deepEqual(restored.runtime, snapshot.runtime);
    assert.deepEqual(restored.paletteBank, snapshot.paletteBank);
    assert.equal(restored.animationsPaused, true);
    assert.equal((await exportedValues(harness))['lens.twist-angle'], angle);
    assert.deepEqual(snapshot, before);
  });
}

test('Tiling snapshots restore the former Tile Value selection as Faces', async () => {
  const catalog = JSON.parse(ENGINE_CATALOG);
  const document = scratchChainDocument(catalog, [
    {label: 'sample', operator: 'sample.spherical-tiling.v1'}, SCRATCH.descriptor.chain.at(-1),
  ]);
  const preset = document.preset_bank.presets[0];
  preset.values['sample.output'] = 'faces';
  const engine = new FakeChainEngine();
  engine.setEffect('shader-chain');
  const compiled = compileShaderDocument(document, {catalog});
  assert.equal(compiled.status, 'VALID');
  assert.equal(applyChainDocument({engine, module: MODULE, compiled, presetId: preset.preset_id,
    syncEffectGui() {}, invalidate() {}}), null);
  const snapshot = callWorkbenchBinding(engine, 'getSnapshot', []);
  snapshot.parameters.find(({name}) => name === 'sample.output').value = 2;

  preset.values['sample.output'] = 'tile-value';
  const output = document.descriptor.parameters.find(({id}) => id === 'sample.output');
  output.default = 'borders';
  output.domain.values = ['borders', 'face-type', 'tile-value'];
  const hash = await encodeShaderStateHash({document, preset: preset.preset_id,
    bypassed: [], paused: false, chainSnapshot: snapshot});
  const search = `?fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}`;
  for (const route of [{hash}, {search}]) {
    const harness = await editorWorkbench({source: null, ...route});
    assert.equal(harness.controller.preservesOriginalLink(), false,
      harness.elements.get('shader-document-status').textContent);
    assert.equal((await exportedValues(harness))['sample.output'], 'faces');
  }
});

test('a refused chain snapshot rolls the engine back and keeps the link', async () => {
  const engine = new FakeChainEngine();
  engine.setEffect('shader-chain');
  const snapshot = { ...engine.getShaderChainBindings().getSnapshot(), runtime: [] };
  const restores = [];
  const harness = await editorWorkbench({ source: null,
    search: `?effect=ShaderChain&fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}`,
    prepare: (target) => {
      target.setEffect('shader-chain');
      target.setParameter('sample.pattern-freq', 2.25);
      interceptRestoreSnapshot(target, (value, restore) => {
        const outcome = restore(value);
        restores.push({ value: structuredClone(value), outcome });
        return outcome;
      });
    } });
  assert.deepEqual(restores.map(({ outcome }) => outcome),
    [ChainSnapshotRestoreResult.INVALID_VALUE, ChainSnapshotRestoreResult.APPLIED]);
  assert.deepEqual(restores[0].value, snapshot);
  assert.equal(restores[1].value.parameters.find(({ name }) => name === 'sample.pattern-freq').value, 2.25,
    'the rollback restores the engine state from before the import');
  assert.equal(harness.controller.preservesOriginalLink(), true);
  assert.match(harness.elements.get('shader-document-status').textContent, /imported chain snapshot was rejected/);
});

test('a chain snapshot naming an unknown parameter is refused before adoption', async () => {
  const engine = new FakeChainEngine();
  engine.setEffect('shader-chain');
  const snapshot = engine.getShaderChainBindings().getSnapshot();
  snapshot.parameters = [...snapshot.parameters, { name: 'missing.parameter', value: 0 }];
  const harness = await editorWorkbench({ source: null,
    search: `?effect=ShaderChain&fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}` });
  assert.equal(harness.controller.preservesOriginalLink(), true);
  assert.match(harness.elements.get('shader-document-status').textContent,
    /unknown chain snapshot parameter: missing\.parameter/);
});

test('a linked runtime snapshot that disagrees with its document retains the original link', async () => {
  const seed = await editorWorkbench({source: null});
  const state = await decodeShaderStateHash(seed.win.location.hash);
  state.paused = true;
  state.chainSnapshot.animationsPaused = true;
  const parameter = state.chainSnapshot.parameters[0];
  for (const value of [parameter.value + 1, {}]) {
    parameter.value = value;
    const hash = await encodeShaderStateHash(state);
    const harness = await editorWorkbench({source: null, hash});
    assert.equal(harness.controller.preservesOriginalLink(), true);
    assert.equal(harness.win.location.hash, hash);
    assert.match(harness.elements.get('shader-document-status').textContent, /does not match/);
    assert.equal(harness.animationsPaused(), false, 'a refused link preserves the fallback pause state');
    await harness.controller.dispose();
    ownedEditors.delete(harness.controller);
    assert.equal(harness.win.location.hash, hash);
  }
});

test('a linked modulation recipe must match its document before restoration', async () => {
  const seed = await editorWorkbench();
  const original = await decodeShaderStateHash(seed.win.location.hash);
  assert.ok(original.chainSnapshot.modulation.length > 0);
  for (const change of [
    (recipe) => { recipe.mechanic.amount += 0.25; },
    (recipe) => { recipe.sine.offset += 0.25; },
    (recipe) => { recipe.noise = null; },
  ]) {
    const state = structuredClone(original);
    change(state.chainSnapshot.modulation[0].recipe);
    const hash = await encodeShaderStateHash(state);
    const harness = await editorWorkbench({source: null, hash});
    assert.equal(harness.controller.preservesOriginalLink(), true);
    assert.equal(harness.win.location.hash, hash);
    assert.match(harness.elements.get('shader-document-status').textContent, /does not match/);
  }
  const rounded = structuredClone(original);
  const recipe = rounded.chainSnapshot.modulation[0].recipe;
  recipe.noise.scale += 1e-8;
  rounded.chainSnapshot.modulation[0].recipe = Object.fromEntries(Object.entries(recipe).reverse());
  const harness = await editorWorkbench({source: null, hash: await encodeShaderStateHash(rounded)});
  assert.equal(harness.controller.preservesOriginalLink(), false);
  assert.doesNotMatch(harness.elements.get('shader-document-status').textContent, /does not match/);
});

test('abandoning a refused link reports its release once', async () => {
  let releases = 0;
  const harness = await editorWorkbench({ source: null,
    search: '?effect=ShaderChain&fx.__chainSnapshot=%7Bbroken',
    onOriginalLinkReleased: () => { releases++; },
  });
  assert.equal(harness.controller.preservesOriginalLink(), true);
  assert.equal(releases, 0);
  const picker = harness.elements.get('shader-document-file');
  picker.files = [{ name: 'study.shader.json', size: CHAIN_STUDY.length,
    text: async () => CHAIN_STUDY }];
  await onChange(picker)();
  assert.equal(harness.controller.preservesOriginalLink(), false);
  assert.equal(releases, 1);
  assert.equal(await harness.controller.loadSource(CHAIN_STUDY), true);
  assert.equal(releases, 1);
});

for (const failure of ['editor', 'runtime']) {
  test(`${failure} adoption failure restores the document, strip, program and runtime`, async () => {
    let refuseEditor = false;
    const compiler = await import("../../generated/shader/shader_workbench.mjs");
    const harness = await editorWorkbench({ importCompiler: async () => ({ ...compiler,
      validateShaderDocument(...args) {
        if (refuseEditor) throw new Error('editor adoption refused');
        return compiler.validateShaderDocument(...args);
      },
    }) });
    const previous = await exportedValues(harness);
    const strip = harness.elements.get('chain-strip').children[0];
    const seeded = callWorkbenchBinding(harness.engine, 'getSnapshot', []);
    seeded.runtime.find(({instance}) => instance === 'camera').state.spinPhase = 0.375;
    assert.equal(callWorkbenchBinding(harness.engine, 'restoreSnapshot', [seeded]),
      ChainSnapshotRestoreResult.APPLIED);
    const snapshot = callWorkbenchBinding(harness.engine, 'getSnapshot', []);
    const document = JSON.parse(CHAIN_STUDY);
    let session;
    if (failure === 'editor') refuseEditor = true;
    else {
      session = { preset: document.preset_bank.presets[0].preset_id, bypassed: [],
        paused: false, chainSnapshot: snapshot };
      let calls = 0;
      interceptRestoreSnapshot(harness.engine, (value, restore) => ++calls === 1
        ? ChainSnapshotRestoreResult.INVALID_VALUE : restore(value));
    }
    assert.equal(await harness.controller.loadSource(document, null, session), false);
    assert.match(harness.elements.get('shader-document-status').textContent,
      failure === 'editor' ? /editor adoption refused/ : /runtime snapshot was rejected/);
    assert.equal(harness.elements.get('chain-strip').children[0], strip);
    assert.deepEqual(await exportedValues(harness), previous);
    assert.deepEqual(callWorkbenchBinding(harness.engine, 'getSnapshot', []), snapshot);
  });
}

for (const operator of RETIRED_OPERATORS) {
  test(`opening retired operator ${operator} preserves the current document`, async () => {
    const harness = await editorWorkbench();
    const before = callWorkbenchBinding(harness.engine, 'getSnapshot', [], null);
    const retired = JSON.parse(CHAIN_STUDY);
    retired.descriptor.chain[0].operator = operator;
    assert.equal(await harness.controller.loadSource(retired), false);
    assert.equal(harness.elements.get('shader-document-status').dataset.status, 'error');
    assert.match(harness.elements.get('shader-document-status').textContent,
      new RegExp(`UNKNOWN_OPERATOR .*"${operator.replaceAll('.', '\\.')}"`));
    assert.deepEqual(callWorkbenchBinding(harness.engine, 'getSnapshot', [], null), before);
    assert.equal(await harness.controller.loadSource(CHAIN_STUDY), true);
  });
}

for (const schemaVersion of [1, 3, 4, 10, 11]) {
  test(`stored snapshot version ${schemaVersion} is refused before engine restore`, async () => {
    const loaded = await editorWorkbench();
    const snapshot = callWorkbenchBinding(loaded.engine, 'getSnapshot', [], null);
    const current = structuredClone(snapshot);
    snapshot.schemaVersion = schemaVersion;
    const search = `?fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}`;
    let restores = 0;
    const refused = await editorWorkbench({source: null, search, prepare(target) {
      interceptRestoreSnapshot(target, (value, restore) => {
        restores++;
        return restore(value);
      });
    }});
    assert.match(refused.elements.get('shader-document-status').textContent, /unsupported chain snapshot/);
    assert.equal(restores, 0);
    assert.equal(refused.controller.preservesOriginalLink(), true);
    assert.equal(refused.win.location.search, search);
    const accepted = await editorWorkbench({source: null,
      search: `?fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(current))}`});
    assert.match(accepted.elements.get('shader-document-status').textContent, /Restored the chain snapshot/);
  });
}

test('a failed link write stays reported after a chain snapshot import', async (t) => {
  const loaded = await editorWorkbench();
  const snapshot = callWorkbenchBinding(loaded.engine, 'getSnapshot', [], null);
  t.mock.method(globalThis, 'CompressionStream', function () {
    throw new Error('compression refused');
  });
  const imported = await editorWorkbench({source: null,
    search: `?fx.__chainSnapshot=${encodeURIComponent(JSON.stringify(snapshot))}`});
  const status = imported.elements.get('shader-document-status');
  assert.equal(imported.elements.get('shader-document-select').value, '__loaded-document__');
  assert.equal(status.dataset.status, 'error');
  assert.match(status.textContent, /shader link could not be updated: Error: compression refused/);
});
