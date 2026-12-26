import { singlePatternCatalog, promotedDocument, withoutEmbeddedModulation, ENGINE_CATALOG, SCRATCH, onChange, CHAIN_STUDY, KALEIDOSCOPE_STAINED_GLASS, STUDY_PATTERN_CATALOG, editorWorkbench, linkState, clickPlaneBandEntry, stripChips, stripChip, paramControl, paramRow, displayedParameter, stageEditor, undo, redo, exportedValues, affineLatticeStudy, recordParameterBatches } from "../helpers/shader_document_harness.js";
import { canonicalEffectId } from "../../src/effects/effect_identity.js";
import { engineControlNames, compileShaderDocument } from "../../generated/shader/shader_workbench.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { scratchChainDocument } from "../../src/workbench/shader/chain_document_store.js";
import { ParamSetResult } from "../helpers/fake_engine.js";
import { STUDY_CHAIN } from "../helpers/chain_study.js";
import { BAKED_MODULATION_SCALE_MAX } from "../../src/shared/shader_parameter_rules.js";

test('a dynamic document builds the strip, and edits re-apply through the engine', async () => {
  const harness = await editorWorkbench();
  assert.deepEqual(harness.selections, [canonicalEffectId('shader-chain'), canonicalEffectId('shader-chain')]);
  assert.equal(harness.engine.chainCalls.length, 2);
  assert.equal(harness.engine.chainCalls.at(-1).length, STUDY_CHAIN.length);
  assert.equal(stripChips(harness).length, STUDY_CHAIN.length);
  const digest = compileShaderDocument(CHAIN_STUDY,
    { catalog: JSON.parse(ENGINE_CATALOG) }).descriptor_digest;
  assert.equal(harness.elements.get('shader-document-digest').dataset.digest, digest,
    'the toolbar carries the whole descriptor digest');
  assert.equal(harness.elements.get('shader-document-digest').textContent,
    digest.slice(0, 12), 'the toolbar shows the digest abbreviated');

  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');

  assert.equal(harness.engine.chainCalls.length, 3);
  assert.equal(harness.engine.chainCalls.at(-1).length, STUDY_CHAIN.length + 1);
  assert.ok(harness.engine.writes.some(([name]) => name === 'warp.strength'),
    'the re-apply carries the backfilled catalog defaults');

  assert.equal(await harness.controller.exportShader(), true);
  const saved = JSON.parse(harness.copied[0]);
  assert.equal(saved.descriptor.chain.length, STUDY_CHAIN.length + 1);
  assert.ok(Object.keys(saved.preset_bank.presets[0].values)
    .some((id) => id.startsWith('warp.')));
});

test('a refused stage insertion preview keeps the digest on the linked document', async () => {
  const harness = await editorWorkbench();
  const button = harness.elements.get('shader-document-digest');
  const original = button.dataset.digest;
  harness.engine.bindings.setShaderChainParameters = () => ParamSetResult.READONLY;

  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');

  assert.match(harness.elements.get('shader-document-status').textContent, /READONLY/);
  const {document} = await linkState(harness);
  const digest = compileShaderDocument(document, {catalog: JSON.parse(ENGINE_CATALOG)}).descriptor_digest;
  assert.notEqual(digest, original);
  assert.equal(button.dataset.digest, digest);
  assert.equal(button.textContent, digest.slice(0, 12));
});

test('Kaleidoscope Stained Glass loads its effect preset into the interpreter controls', async () => {
  const harness = await editorWorkbench({ source: KALEIDOSCOPE_STAINED_GLASS });
  const document = JSON.parse(KALEIDOSCOPE_STAINED_GLASS);
  const values = document.preset_bank.presets[0].values;
  const labels = new Set(document.descriptor.chain.map((entry) => entry.label));

  assert.deepEqual(harness.engine.chainCalls.at(-1).map((entry) => entry.operator),
    document.descriptor.chain.map((entry) => entry.operator));
  const numeric = Object.entries(values).filter(([parameterId, value]) =>
    typeof value === 'number' && labels.has(parameterId.slice(0, parameterId.indexOf('.'))));
  assert.ok(numeric.length > 0, 'the preset carries numeric stage values');
  for (const [parameterId, value] of numeric) {
    const label = parameterId.slice(0, parameterId.indexOf('.'));
    assert.ok(Math.abs(Number(displayedParameter(harness, label, parameterId)) - value) <= 1e-6,
      `${parameterId} displays the effect preset`);
    assert.ok(harness.engine.writes.some(([name, written]) =>
      name === parameterId && written === value),
    `${parameterId} reaches the interpreter`);
  }
});

test('preset and stage writes preserve the animation state', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  const presets = harness.elements.get('shader-preset-select');
  presets.value = presets.options.at(-1).value;
  await onChange(presets)();
  assert.equal(harness.animationsPaused(), false);
  harness.elements.get('shader-parity-toggle').dispatch('click');
  assert.equal(harness.animationsPaused(), false,
    'preset writes do not leave the chain frozen');
  const toggle = harness.elements.get('shader-animation-toggle');
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.textContent, 'Pause Presets');

  stageEditor(harness, 'sample')('sample.pattern-freq', 7);
  assert.equal(harness.animationsPaused(), false,
    'an inline stage edit restores the running state after the engine write');

  toggle.dispatch('click');
  assert.equal(harness.animationsPaused(), true);
  assert.equal(toggle.textContent, 'Pause Presets');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  stageEditor(harness, 'sample')('sample.pattern-freq', 8);
  assert.equal(harness.animationsPaused(), true,
    'an edit also preserves an intentional pause');
});

test('parity requires the bank digest and re-arms after undo', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  const toggle = harness.elements.get('shader-parity-toggle');
  assert.equal(toggle.disabled, false, 'the loaded digest matches a promoted effect');
  assert.deepEqual(harness.selections, [canonicalEffectId('shader-chain'), canonicalEffectId('shader-chain')],
    'a shipped pattern still previews through the interpreter');

  stripChip(harness, 'lens')
    .querySelector('.chain-chip-bypass').dispatch('click');
  assert.equal(toggle.disabled, false);

  const digest = harness.elements.get('shader-document-digest').dataset.digest;
  stageEditor(harness, 'sample')('sample.pattern-freq', 7);
  assert.equal(harness.elements.get('shader-document-digest').dataset.digest, digest);
  assert.equal(toggle.disabled, true);
  undo(harness);
  assert.equal(toggle.disabled, false);

  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');

  assert.equal(toggle.disabled, true);
});

test('catalog slider frames skip compilation until the value returns to parity', async () => {
  const compiler = await import('../../generated/shader/shader_workbench.mjs');
  let compiles = 0;
  const harness = await editorWorkbench({
    patternCatalog: STUDY_PATTERN_CATALOG,
    withPresetRail: true,
    importCompiler: async () => ({
      ...compiler,
      compileShaderDocument(...args) {
        compiles += 1;
        return compiler.compileShaderDocument(...args);
      },
    }),
  });
  const toggle = harness.elements.get('shader-parity-toggle');
  assert.equal(toggle.disabled, false);
  const edit = stageEditor(harness, 'sample');
  const id = 'sample.pattern-freq';
  const original = JSON.parse(CHAIN_STUDY).preset_bank.presets[0].values[id];
  const before = compiles;
  for (const value of [7, 8, 9, 8, 7]) {
    edit(id, value);
    assert.equal(toggle.disabled, true);
    assert.deepEqual(harness.engine.writes.at(-1), [id, value]);
  }
  assert.equal(compiles, before);

  edit(id, original);
  assert.equal(toggle.disabled, false);
  assert.equal(compiles, before + 1);
});

test('compiled stage edits reach stages bypassed in the interpreter', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  stripChip(harness, 'warp2')
    .querySelector('.chain-chip-bypass').dispatch('click');
  harness.elements.get('shader-parity-toggle').dispatch('click');
  harness.compiledEngine.writes.length = 0;
  stageEditor(harness, 'warp2')('warp2.speed', 0.01);
  assert.deepEqual(harness.compiledEngine.writes, [['Planar Warp 2 Speed', 0.01]]);
});

test('compiled Twist stage edits resolve an arbitrary instance label', async () => {
  const document = scratchChainDocument(JSON.parse(ENGINE_CATALOG), [
    {label: 'whorl', operator: 'sphere.lens.twist.v2'}, ...SCRATCH.descriptor.chain,
  ]);
  const source = JSON.stringify(document);
  const harness = await editorWorkbench({source, sourceFiles: {'twist_study.shader.json': source},
    patternCatalog: singlePatternCatalog('twist-study', 'twist_study.shader.json', 'Twist Study')});
  const toggle = harness.elements.get('shader-parity-toggle');
  assert.equal(toggle.disabled, false);
  toggle.dispatch('click');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  harness.compiledEngine.writes.length = 0;
  const edit = stageEditor(harness, 'whorl');
  edit('whorl.twist-angle', 7.25);
  edit('whorl.twist-distribution', 0.625);
  edit('whorl.speed', 0.035);
  edit('whorl.drift', 0.006);
  assert.deepEqual(harness.compiledEngine.writes, [['whorl.Twist Angle (rad)', 7.25]]);
  assert.equal(toggle.disabled, true);
  const saved = await exportedValues(harness);
  assert.equal(saved['whorl.twist-angle'], 7.25);
  assert.equal(saved['whorl.twist-distribution'], 0.625);
  assert.equal(saved['whorl.speed'], Math.fround(0.035));
  assert.equal(saved['whorl.drift'], Math.fround(0.006));
});

test('leaving the compiled preview on blur preserves a pressed Pin through its click', async () => {
  const h = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  h.elements.get('shader-parity-toggle').dispatch('click');
  stripChip(h, 'warp2').dispatch('click');
  const pin = () => stripChip(h, 'camera').querySelector('.chain-chip-pin');
  const target = pin();
  const readout = paramRow(h, 'warp2', 'warp2.speed').querySelector('.chain-param-value');
  target.dispatch('pointerdown', {pointerId: 1, isPrimary: true});
  readout.value = '0.01';
  readout.dispatch('change');
  assert.equal(h.selections.at(-1), 'shader-chain');
  /** @type {*} */ (globalThis.document).dispatch('pointerup', {pointerId: 1});
  assert.ok(pin() === target);
  target.dispatch('click');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(pin() !== target);
  assert.equal(pin().getAttribute('aria-pressed'), 'true');
});

test('an accepted compiled edit clears the previous refusal', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  harness.elements.get('shader-parity-toggle').dispatch('click');
  const definitions = harness.compiledEngine.getParameterDefinitions();
  const original = [...definitions];
  definitions.length = 0;
  harness.compiledEngine.writes.length = 0;
  stageEditor(harness, 'warp2')('warp2.speed', 0.01);
  assert.deepEqual(harness.compiledEngine.writes, []);
  assert.match(harness.elements.get('shader-document-status').textContent,
    /no engine parameter matches "warp2.speed"/);
  definitions.push(...original);
  stageEditor(harness, 'warp2')('warp2.speed', 0.01);
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'ok');
  assert.match(harness.elements.get('shader-document-status').textContent, /back on the interpreter/);
  assert.equal(harness.elements.get('shader-document-error').textContent, '');
});

test('compiled stage rows disable derived controls for the active preset source', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  document.preset_bank.presets[0].values['modulation.modulation-source'] = 'directional-sine';
  const source = JSON.stringify(document);
  const harness = await editorWorkbench({ source, patternCatalog: STUDY_PATTERN_CATALOG,
    sourceFiles: { 'chain_study.shader.json': source } });
  const toggle = harness.elements.get('shader-parity-toggle');
  const scale = () => paramControl(harness, 'modulation', 'modulation.pattern-scale');
  assert.equal(scale().disabled, false);

  toggle.dispatch('click');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(scale().disabled, true);
});

test('compiled stage rows share one document-definition read and refresh it after a write', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  const engine = harness.compiledEngine;
  const {descriptor, preset_bank} = JSON.parse(CHAIN_STUDY);
  const parameterId = 'modulation.pattern-scale';
  const names = engineControlNames(parameterId, descriptor);
  const definitions = engine.getParameterDefinitions();
  engine.getParameterDefinitions = () => definitions.filter(({name}) => !names.includes(name));
  const {resource_key: resource = 'modulation'} = descriptor.chain.find(({label}) => label === 'modulation');
  let reads = 0;
  let readonly = false;
  let scale = preset_bank.presets[0].values[parameterId];
  engine.getParamGeneration = () => 1;
  engine.getDocumentParameterDefinitions = () => {
    reads += 1;
    return [{resource, id: 'pattern-scale', value: scale, readonly}];
  };
  engine.setDocumentParameter = (resource, id, value) => {
    scale = value;
    return ParamSetResult.APPLIED;
  };
  harness.elements.get('shader-parity-toggle').dispatch('click');
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'ok');
  assert.ok(reads <= 3, `parity render and preset used ${reads} document-definition reads`);
  const control = () => paramControl(harness, 'modulation', parameterId);
  assert.equal(control().disabled, false);

  const write = engine.setParameter;
  engine.setParameter = (...args) => {
    readonly = true;
    return write(...args);
  };
  const edit = stageEditor(harness, 'sample');
  const before = reads;
  edit('sample.pattern-freq', preset_bank.presets[0].values['sample.pattern-freq']);

  assert.equal(reads - before, 2, 'the write and its row refresh each read once');
  assert.equal(control().disabled, true);
});

test('a descriptor edit under the compiled build returns the preview to the interpreter', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  const status = harness.elements.get('shader-document-status');
  const toggle = harness.elements.get('shader-parity-toggle');

  toggle.dispatch('click');

  assert.equal(harness.selections.at(-1), 'ChainStudy');
  assert.deepEqual(harness.compiledEngine.selected, [JSON.parse(CHAIN_STUDY).preset_bank.presets[0].preset_id]);
  assert.ok(harness.compiledEngine.writes.some(([name]) => name === 'Camera Wander'),
    'the compiled build takes the preset through its own control names');
  assert.match(status.textContent, /compiled build/);

  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');

  assert.equal(harness.selections.at(-1), 'shader-chain');
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(harness.engine.chainCalls.at(-1).length, STUDY_CHAIN.length + 1,
    'the edited chain is what renders');
  assert.match(status.textContent, /back on the interpreter/);
});


test('a refused compiled coupled edit restores the unchanged document preset', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  harness.elements.get('shader-parity-toggle').dispatch('click');
  const engine = harness.compiledEngine;
  engine.getParameterDefinitions().push({name: 'Modulation Mechanic',
    options: ['hue-rotation', 'positive-lightness-lift', 'opacity']});
  const before = await exportedValues(harness);
  const selectionCount = engine.selected.length;
  const write = engine.setParameter;
  let refused = false;
  engine.setParameter = (name, value) => {
    if (!refused && name.includes('Modulation Amount')) {
      refused = true;
      return ParamSetResult.UNKNOWN_PARAM;
    }
    return write(name, value);
  };
  stageEditor(harness, 'modulation')('modulation.modulation-mechanic', 'opacity');
  assert.equal(refused, true);
  assert.equal(engine.selected.length, selectionCount + 1);
  assert.match(harness.elements.get('shader-document-status').textContent, /was refused/);
  assert.deepEqual(await exportedValues(harness), before);
});

test('compiled lattice edits keep the authored fallback period and reapply', async () => {
  const source = withoutEmbeddedModulation(JSON.stringify(promotedDocument('grid_space.shader.json')));
  const harness = await editorWorkbench({ source, sourceFiles: {'grid_space.shader.json': source}, patternCatalog: singlePatternCatalog('grid-space', 'grid_space.shader.json', 'Grid Space') });
  const original = await exportedValues(harness);
  const toggle = harness.elements.get('shader-parity-toggle');
  assert.equal(toggle.disabled, false);
  toggle.dispatch('click');
  const edit = stageEditor(harness, 'sample');
  edit('sample.cell-scale', 2.7);
  edit('sample.cell-scale', 3.1);
  const values = await exportedValues(harness);
  assert.equal(Math.fround(values['sample.cell-scale']), Math.fround(3.1));
  assert.equal(values['warp1.lattice-period'], original['warp1.lattice-period']);
  const period = displayedParameter(harness, 'warp1', 'warp1.lattice-period');
  assert.equal(Math.fround(Number(period)), values['warp1.lattice-period']);
  await onChange(harness.elements.get('shader-preset-select'))();
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'ok');
  undo(harness);
  assert.deepEqual(await exportedValues(harness), original);
  redo(harness);
  assert.deepEqual(await exportedValues(harness), values);
  toggle.dispatch('click');
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'ok');
});

test('an affine fallback period stays editable beside a lattice source', async () => {
  const harness = await editorWorkbench({ source: affineLatticeStudy() });
  assert.equal((await exportedValues(harness))['warp.lattice-period'], 1);
  const batches = recordParameterBatches(harness.engine);
  stageEditor(harness, 'sample')('sample.cell-scale', 2.7);
  assert.ok(batches.flatMap(({writes}) => writes).every(({ name }) => name !== 'warp.lattice-period'));
  assert.equal((await exportedValues(harness))['warp.lattice-period'], 1);
  stageEditor(harness, 'warp')('warp.lattice-period', 0.75);
  assert.equal((await exportedValues(harness))['warp.lattice-period'], 0.75);
  const row = paramRow(harness, 'warp', 'warp.lattice-period');
  assert.equal(row.querySelector('.chain-param-control').disabled, false);
});

test('editing a compiled bank returns its authored camera and affine controls to interpreter preview', async () => {
  const source = JSON.stringify(scratchChainDocument(JSON.parse(ENGINE_CATALOG),
    promotedDocument('grid_space.shader.json').descriptor.chain.filter((entry) => entry.operator !== 'color.modulate.v1')));
  const harness = await editorWorkbench({source, sourceFiles: {'grid_space.shader.json': source},
    patternCatalog: singlePatternCatalog('grid-space', 'grid_space.shader.json', 'Grid Space')});
  const definitions = harness.compiledEngine.getParameterDefinitions();
  definitions.push({name: 'camera.Wander'}, {name: 'camera.Spin Speed'},
    {name: 'outer_warp.Lattice Period'},
    {name: 'coverage-mode', options: ['None', 'Weight', 'Weight Squared', 'Edge Fade']});
  harness.elements.get('shader-parity-toggle').dispatch('click');
  harness.compiledEngine.writes.length = 0;
  stageEditor(harness, 'camera')('camera.wander', 0.4);
  stageEditor(harness, 'camera')('camera.spin-speed', 0.03);
  stageEditor(harness, 'warp1')('warp1.lattice-period', 0.413);
  stageEditor(harness, 'sample')('sample.cell-scale', 3.1);
  stageEditor(harness, 'sample')('sample.coverage-mode', 'edge-fade');
  assert.deepEqual(harness.compiledEngine.writes, [['camera.Wander', 0.4]]);
  assert.equal(harness.elements.get('shader-parity-toggle').disabled, true);
  const saved = await exportedValues(harness);
  assert.equal(saved['warp1.lattice-period'], Math.fround(0.413));
  assert.equal(saved['camera.spin-speed'], Math.fround(0.03));
  assert.equal(saved['sample.coverage-mode'], 'edge-fade');
});

test('authored compiled modulation edits replay coupled sampling and amount writes after admission dependencies', async () => {
  const authored = promotedDocument('grid_space.shader.json');
  Object.assign(authored.preset_bank.presets[0].values, {
    'modulation.modulation-evaluation': 'direct', 'modulation.pattern-scale': 32});
  const source = JSON.stringify(authored);
  const harness = await editorWorkbench({source, sourceFiles: {'grid_space.shader.json': source},
    patternCatalog: singlePatternCatalog('grid-space', 'grid_space.shader.json', 'Grid Space')});
  const definitions = harness.compiledEngine.getParameterDefinitions();
  const modulation = JSON.parse(ENGINE_CATALOG).operators.find((entry) => entry.id === 'color.modulate.v1');
  for (const field of modulation.params.filter((field) => field.topology))
    definitions.push({name: field.id, options: field.values});
  harness.elements.get('shader-parity-toggle').dispatch('click');
  assert.equal(harness.elements.get('shader-parity-toggle').getAttribute('aria-pressed'), 'true');
  const native = {'modulation-source': 0, 'modulation-evaluation': 0, 'Pattern Scale': 32,
    'modulation-mechanic': 0, 'Modulation Amount': 2};
  const attempts = [];
  harness.compiledEngine.setParameter = (name, value) => {
    attempts.push([name, value]);
    if (name === 'modulation-evaluation' && value !== 0
        && native['Pattern Scale'] > BAKED_MODULATION_SCALE_MAX)
      return ParamSetResult.INADMISSIBLE;
    if (name === 'modulation-mechanic' && value !== 0 && native['Modulation Amount'] > 1)
      return ParamSetResult.INADMISSIBLE;
    native[name] = value;
    return ParamSetResult.APPLIED;
  };
  const edit = stageEditor(harness, 'modulation');
  edit('modulation.modulation-evaluation', 'baked-cube');
  assert.deepEqual(attempts, [
    ['modulation-evaluation', 1], ['Pattern Scale', BAKED_MODULATION_SCALE_MAX], ['modulation-evaluation', 1],
  ]);
  const changedSampling = await exportedValues(harness);
  assert.equal(changedSampling['modulation.modulation-evaluation'], 'baked-cube');
  assert.equal(changedSampling['modulation.pattern-scale'], BAKED_MODULATION_SCALE_MAX);

  undo(harness);
  const toggle = harness.elements.get('shader-parity-toggle');
  assert.equal(toggle.disabled, false);
  toggle.dispatch('click');
  const authoredAmount = JSON.parse(source).preset_bank.presets[0].values['modulation.modulation-amount'];
  native['Modulation Amount'] = 2;
  attempts.length = 0;
  edit('modulation.modulation-mechanic', 'positive-lightness-lift');
  assert.deepEqual(attempts, [
    ['modulation-mechanic', 1], ['Modulation Amount', Math.fround(authoredAmount)], ['modulation-mechanic', 1],
  ]);
  const saved = await exportedValues(harness);
  assert.equal(saved['modulation.modulation-mechanic'], 'positive-lightness-lift');
  assert.equal(saved['modulation.modulation-amount'], Math.fround(authoredAmount));
  assert.equal(native['modulation-mechanic'], 1);
});
