import { SCRATCH, promotedDocument, editorWorkbench, stripBand, stripChip, paramControl, paramRow, displayedParameter, stageEditor, undo, exportedValues, activePresetValues, linkState, recordParameterBatches } from "../helpers/shader_document_harness.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeElement } from "../helpers/fake_dom.js";
import { ParamSetResult } from "../helpers/fake_engine.js";
import { BAKED_AXIAL_FREQUENCY_MAX, BAKED_MODULATION_SCALE_MAX, MODULATION_OPERATOR, PALETTE_OPERATOR, UNIT_MODULATION_AMOUNT_MAX, numericSliderPosition } from "../../src/shared/shader_parameter_rules.js";
import { STUDY_CHAIN } from "../helpers/chain_study.js";
import { byLabel, optionIndex } from "./fixture.js";
import { FRAGMENT_COORDINATE_OPERATOR, KNOTWORK_OPERATOR } from "../../generated/shader/shader_workbench.mjs";

test('each stage renders only its own rows and the source function is directly selectable', async () => {
  const harness = await editorWorkbench();
  const lens = stripChip(harness, 'lens');
  const lensRows = lens.querySelectorAll('.chain-param').map((row) => row.dataset.parameter);
  assert.ok(lensRows.length > 0, 'the lens chip carries its rows');
  assert.ok(lensRows.every((id) => id.startsWith('lens.')));

  const source = stripChip(harness, 'sample');
  const select = source.querySelector('.chain-chip-replace');
  assert.equal(select.getAttribute('aria-label'), 'Source function');
  const planar = select.querySelectorAll('optgroup').find((group) => group.label === 'Planar sources');
  assert.ok(planar.children.some((option) => option.value === 'planar:spiral'));
  select.value = 'planar:spiral';
  select.dispatch('change');

  assert.ok(harness.engine.chainCalls.at(-1)
    .some((entry) => entry.operator === 'sample.planar.v1'));
  assert.equal((await exportedValues(harness))['sample.source'], 'spiral');
});

test('the source kind strip names each preset and follows the active preset', async () => {
  const harness = await editorWorkbench();
  const preset = harness.elements.get('shader-preset-select');
  const [first, second] = preset.options;
  const source = stripChip(harness, 'sample').querySelector('.chain-chip-replace');
  source.value = 'planar:spiral';
  source.dispatch('change');

  const strip = () => stripChip(harness, 'sample').querySelector('.chain-source-kinds');
  const items = () => strip().querySelectorAll('.chain-source-kind');
  const currentItems = () => items().map((item) => item.getAttribute('aria-current'));
  assert.equal(strip().getAttribute('role'), 'list');
  assert.equal(strip().getAttribute('aria-label'), 'Source kinds by preset');
  assert.deepEqual(items().map((item) => item.getAttribute('role')), ['listitem', 'listitem']);
  assert.deepEqual(items().map((item) => item.getAttribute('aria-label')),
    [first.textContent + ' · Spiral', second.textContent + ' · Twin Wave']);
  assert.deepEqual(currentItems(), ['true', null]);

  preset.value = second.value;
  preset.dispatch('change');
  assert.deepEqual(currentItems(), [null, 'true']);
});

test('Simplify source explains why mixed source kinds disable it', async () => {
  const harness = await editorWorkbench();
  const source = stripChip(harness, 'sample').querySelector('.chain-chip-replace');
  source.value = 'planar:spiral';
  source.dispatch('change');
  const button = stripChip(harness, 'sample').querySelector('.chain-source-simplify');
  assert.equal(button.disabled, true);
  assert.match(button.title, /same source kind.*preset/i);
});

async function gridPresets() {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const select = stripChip(harness, 'sample').querySelector('.chain-chip-replace');
  select.value = 'planar:grid';
  select.dispatch('change');
  byLabel(harness.elements.get('shader-preset-rail'), 'button', 'Add preset').dispatch('click');
  return harness;
}

test('Simplify source reapplies the shared grid operator and focuses its selector', async () => {
  const harness = await gridPresets();
  fakeElement('section', {connected: true}).appendChild(harness.elements.get('chain-strip'));
  const button = stripChip(harness, 'sample').querySelector('.chain-source-simplify');
  assert.equal(button.disabled, false);
  assert.match(button.title, /shared source/i);
  const preview = () => harness.engine.chainCalls.at(-1).find((entry) => entry.instance === 'sample');
  assert.equal(preview().operator, 'sample.planar.v1');
  button.focus();
  button.dispatch('click');

  const chip = stripChip(harness, 'sample');
  assert.equal(preview().operator, 'sample.grid.v4');
  assert.ok(globalThis.document.activeElement === chip.querySelector('.chain-chip-replace'));
  const linked = await linkState(harness);
  assert.equal(linked.document.descriptor.chain.find(({label}) => label === 'sample').operator, 'sample.grid.v4');
});

test('Simplify source announces mismatched grid settings without changing the preview', async () => {
  const harness = await gridPresets();
  stageEditor(harness, 'sample')('sample.grid-pattern-freq', 4);
  const button = stripChip(harness, 'sample').querySelector('.chain-source-simplify');
  assert.equal(button.disabled, false);
  const calls = harness.engine.chainCalls.length;
  button.dispatch('click');
  assert.match(harness.elements.get('shader-document-status').textContent, /matching source settings/);
  assert.equal(harness.engine.chainCalls.length, calls);
});

test('an add menu omits stages that are invalid at its gap', async () => {
  const harness = await editorWorkbench();
  const plane = stripBand(harness, 'plane');
  plane.querySelector('.chain-band-add').dispatch('click');
  const entries = harness.elements.get('chain-strip')
    .querySelectorAll('.chain-palette-entry');
  assert.ok(entries.length > 0, 'the gap offers valid stages');
  assert.equal(entries.some((entry) => entry.dataset.operator === 'sphere.rotate.v2'),
    false);
});

test('a bypass reshapes the engine program and skips the bypassed parameters', async () => {
  const harness = await editorWorkbench();
  const writesBefore = harness.engine.writes.length;
  stripChip(harness, 'lens')
    .querySelector('.chain-chip-bypass').dispatch('click');

  const shape = harness.engine.chainCalls.at(-1);
  assert.equal(shape.length, STUDY_CHAIN.length - 1);
  assert.ok(!shape.some((entry) => entry.instance === 'lens'));
  assert.ok(harness.engine.writes.length > writesBefore,
    'the re-apply rewrote the surviving instances');
  assert.ok(!harness.engine.writes.slice(writesBefore)
    .some(([name]) => name.startsWith('lens.')),
  'a bypassed instance registers no parameters, so its values are skipped');
});

test('a card reset applies defaults to the preview, export and link with one undo', async () => {
  const harness = await editorWorkbench({ source: null });
  stageEditor(harness, 'sample')('sample.pattern-freq', 7);
  stageEditor(harness, 'colorize')('colorize.palette-mapping', 'reverse');
  const before = await exportedValues(harness);
  const original = SCRATCH.preset_bank.presets[0].values;
  harness.elements.get('shader-animation-toggle').dispatch('click');
  const mark = harness.engine.writes.length;
  stripChip(harness, 'sample')
    .querySelector('.chain-chip-reset').dispatch('click');
  const after = await exportedValues(harness);
  for (const [id, value] of Object.entries(original)) {
    if (id.startsWith('sample.'))
      assert.equal(after[id], typeof value === 'number' ? Math.fround(value) : value, id);
  }
  assert.equal(after['colorize.palette-mapping'], 'reverse');
  assert.equal(harness.animationsPaused(), true);
  assert.ok(harness.engine.writes.slice(mark).some(([name, value]) =>
    name === 'sample.pattern-freq' && value === original['sample.pattern-freq']));
  const linked = await linkState(harness);
  assert.deepEqual(Object.fromEntries(Object.entries(linked.document.preset_bank.presets[0].values)
    .map(([id, value]) => [id, typeof value === 'number' ? Math.fround(value) : value])), after);
  undo(harness);
  assert.deepEqual(await exportedValues(harness), before);
});

test('Grid Space switches to a source above the baked band with direct sampling atomically in one undo', async () => {
  const harness = await editorWorkbench({ source: JSON.stringify(promotedDocument('grid_space.shader.json')) });
  const edit = stageEditor(harness, 'modulation');
  edit('modulation.modulation-evaluation', 'direct');
  edit('modulation.interference-frequency', BAKED_AXIAL_FREQUENCY_MAX + 1);
  edit('modulation.modulation-evaluation', 'baked-cube');
  const original = await exportedValues(harness);
  const batches = recordParameterBatches(harness.engine);
  harness.engine.setParameter = () => ParamSetResult.INADMISSIBLE;
  const chip = stripChip(harness, 'modulation');
  edit('modulation.modulation-source', 'sphere-interference');
  assert.ok(stripChip(harness, 'modulation') === chip,
    'the active Color stage stays mounted');
  assert.deepEqual(batches.map(({writes}) => writes), [[
    { name: 'modulation.modulation-source',
      value: optionIndex(MODULATION_OPERATOR, 'modulation-source', 'sphere-interference') },
    { name: 'modulation.modulation-evaluation',
      value: optionIndex(MODULATION_OPERATOR, 'modulation-evaluation', 'direct') },
  ]]);
  const values = await exportedValues(harness);
  assert.equal(values['modulation.modulation-source'], 'sphere-interference');
  assert.equal(values['modulation.modulation-evaluation'], 'direct');
  assert.equal(paramControl(harness, 'modulation', 'modulation.modulation-evaluation').value, 'direct');
  const linked = await linkState(harness);
  assert.equal(linked.document.preset_bank.presets[0].values['modulation.modulation-source'],
    'sphere-interference');
  undo(harness);
  assert.deepEqual(await exportedValues(harness), original);
});

/**
 * Clamps a range control's value to its limits as a browser does, on value and limit writes.
 * @param {*} control - The fake range input.
 */
function clampRange(control) {
  const state = {min: control.min, max: control.max, value: control.value};
  const clamp = () => {
    const position = Math.max(Number(state.min), Math.min(Number(state.max), Number(state.value)));
    if (position !== Number(state.value)) state.value = String(position);
  };
  for (const key of ['min', 'max', 'value'])
    Object.defineProperty(control, key, {
      configurable: true, enumerable: true,
      get: () => state[key],
      set(next) { state[key] = String(next); clamp(); },
    });
  clamp();
}

for (const [source, frequencies] of [
  ['directional-sine', {'sine-frequency': 32}],
  ['sphere-interference', {'interference-frequency': 3, 'interference-frequency-b': 5}],
  ['sphere-smooth-grid', {'grid-frequency': 1.5, 'grid-frequency-b': 3}],
]) {
  test(`${source} sliders return to the stored frequencies when direct sampling widens their limits`, async () => {
    const harness = await editorWorkbench({source: JSON.stringify(promotedDocument('grid_space.shader.json'))});
    const edit = stageEditor(harness, 'modulation');
    const slider = (field) => paramControl(harness, 'modulation', `modulation.${field}`);
    edit('modulation.modulation-evaluation', 'direct');
    for (const [field, value] of Object.entries(frequencies)) edit(`modulation.${field}`, value);
    const stored = Object.fromEntries(Object.keys(frequencies).map((field) => [field, Number(slider(field).value)]));
    for (const field of Object.keys(frequencies)) clampRange(slider(field));
    edit('modulation.modulation-evaluation', 'baked-cube');
    for (const [field, position] of Object.entries(stored)) assert.ok(Number(slider(field).value) < position, field);

    edit('modulation.modulation-source', source);
    const {document} = await linkState(harness);
    const {values} = document.preset_bank.presets[0];
    assert.equal(values['modulation.modulation-evaluation'], 'direct');
    for (const [field, value] of Object.entries(frequencies)) {
      const id = `modulation.${field}`;
      const declaration = document.descriptor.parameters.find((parameter) => parameter.id === id);
      assert.equal(paramRow(harness, 'modulation', id).hidden, false, field);
      assert.equal(values[id], value, field);
      assert.equal(Number(slider(field).value), numericSliderPosition(declaration, value), field);
    }
  });
}

test('a bypassed reader follows source edits in the document alone', async () => {
  const document = promotedDocument('knotwork.shader.json');
  const harness = await editorWorkbench({ source: JSON.stringify(document) });
  stageEditor(harness, 'coordinate')('coordinate.read', 'progress');
  stripChip(harness, 'coordinate').querySelector('.chain-chip-bypass').dispatch('click');
  const batches = recordParameterBatches(harness.engine);
  stageEditor(harness, 'sample')('sample.output', 'cell-glow');
  assert.deepEqual(batches.map(({writes}) => writes), [[
    { name: 'sample.output', value: optionIndex(KNOTWORK_OPERATOR, 'output', 'cell-glow') },
  ]]);
  const values = await activePresetValues(harness);
  assert.equal(values['sample.output'], 'cell-glow');
  assert.equal(values['coordinate.read'], 'depth');
});

test('a source reset restores a supplied read in one undo', async () => {
  const document = promotedDocument('knotwork.shader.json');
  const harness = await editorWorkbench({ source: JSON.stringify(document) });
  stageEditor(harness, 'coordinate')('coordinate.read', 'progress');
  stageEditor(harness, 'sample')('sample.output', 'cell-glow');
  stageEditor(harness, 'colorize')('colorize.mapping-frequency', 2.5);
  const before = await activePresetValues(harness);
  assert.equal(before['coordinate.read'], 'depth');
  assert.equal(before['colorize.mapping-frequency'], 2.5);
  stripChip(harness, 'sample').querySelector('.chain-chip-reset').dispatch('click');
  const after = await activePresetValues(harness);
  assert.equal(after['sample.output'], 'ribbons');
  assert.equal(after['coordinate.read'], 'progress');
  assert.equal(after['colorize.mapping-frequency'], 3);
  undo(harness);
  assert.deepEqual(await activePresetValues(harness), before);
});

test('replacing a region source reconciles the fragment read in one undo', async () => {
  const document = promotedDocument('knotwork.shader.json');
  const harness = await editorWorkbench({ source: JSON.stringify(document) });
  stageEditor(harness, 'coordinate')('coordinate.read', 'progress');
  stageEditor(harness, 'sample')('sample.output', 'cell-glow');
  stageEditor(harness, 'colorize')('colorize.mapping-frequency', 2.5);
  const before = await activePresetValues(harness);
  assert.equal(before['coordinate.read'], 'depth');
  assert.equal(before['colorize.mapping-frequency'], 2.5);
  const select = stripChip(harness, 'sample').querySelector('.chain-chip-replace');
  select.value = 'sample.spherical-cells.v1';
  select.dispatch('change');
  const after = await activePresetValues(harness);
  assert.equal(after['sample.output'], 'borders');
  assert.equal(after['coordinate.read'], 'progress');
  assert.equal(after['colorize.mapping-frequency'], 3);
  undo(harness);
  assert.deepEqual(await activePresetValues(harness), before);
});

test('a source output edit carries a read its new output supplies in one batch and undo', async () => {
  const document = promotedDocument('knotwork.shader.json');
  const harness = await editorWorkbench({ source: JSON.stringify(document) });
  stageEditor(harness, 'coordinate')('coordinate.read', 'progress');
  const original = await activePresetValues(harness);
  assert.equal(original['coordinate.read'], 'progress');
  const batches = recordParameterBatches(harness.engine);
  stageEditor(harness, 'sample')('sample.output', 'cell-glow');
  assert.deepEqual(batches.map(({writes}) => writes), [[
    { name: 'sample.output', value: optionIndex(KNOTWORK_OPERATOR, 'output', 'cell-glow') },
    { name: 'coordinate.read', value: optionIndex(FRAGMENT_COORDINATE_OPERATOR, 'read', 'depth') },
  ]]);
  const values = await activePresetValues(harness);
  assert.equal(values['sample.output'], 'cell-glow');
  assert.equal(values['coordinate.read'], 'depth');
  undo(harness);
  assert.deepEqual(await activePresetValues(harness), original);
});

test('switching fragment coordinate to a periodic read snaps fractional mapping repeats in one batch and undo', async () => {
  const document = promotedDocument('knotwork.shader.json');
  const harness = await editorWorkbench({ source: JSON.stringify(document) });
  stageEditor(harness, 'coordinate')('coordinate.read', 'identity');
  stageEditor(harness, 'colorize')('colorize.mapping-frequency', 0.5);
  const before = await activePresetValues(harness);
  assert.equal(before['coordinate.read'], 'identity');
  assert.equal(before['colorize.mapping-frequency'], 0.5);

  const batches = recordParameterBatches(harness.engine);
  stageEditor(harness, 'coordinate')('coordinate.read', 'progress');
  assert.deepEqual(batches.map(({writes}) => writes), [[
    { name: 'coordinate.read', value: optionIndex(FRAGMENT_COORDINATE_OPERATOR, 'read', 'progress') },
    { name: 'colorize.mapping-frequency', value: 1 },
  ]]);
  const after = await activePresetValues(harness);
  assert.equal(after['coordinate.read'], 'progress');
  assert.equal(after['colorize.mapping-frequency'], 1);

  undo(harness);
  assert.deepEqual(await activePresetValues(harness), before);
});

test('unrelated slider edits preserve fractional periodic repeats and undo together', async () => {
  const document = promotedDocument('knotwork.shader.json');
  const { presets, choreography } = document.preset_bank;
  const preset = presets.find((item) => item.preset_id === choreography.generated_order[0]);
  preset.values['coordinate.read'] = 'progress';
  preset.values['colorize.mapping-frequency'] = 2.5;
  const harness = await editorWorkbench({source: JSON.stringify(document)});
  const before = await activePresetValues(harness);
  assert.equal(before['coordinate.read'], 'progress');
  assert.equal(before['colorize.mapping-frequency'], 2.5);

  const edit = stageEditor(harness, 'sample');
  edit('sample.line-thickness', 0.09375);
  edit('sample.line-thickness', 0.125);
  assert.deepEqual(await activePresetValues(harness), {...before, 'sample.line-thickness': 0.125});
  undo(harness);
  assert.deepEqual(await activePresetValues(harness), before);
});

test('Grid Space keeps baked sampling for a source within the baked band', async () => {
  const harness = await editorWorkbench({ source: JSON.stringify(promotedDocument('grid_space.shader.json')) });
  const displacement = () => paramControl(harness, 'modulation', 'modulation.modulation-source')
    .options.find(option => option.value === 'displacement');
  assert.equal(displacement().hidden, true);
  stageEditor(harness, 'warp1')('warp1.path-length', 'on');
  assert.equal(displacement().hidden, false);
  const edit = stageEditor(harness, 'modulation');
  for (const source of ['directional-sine', 'sphere-interference', 'sphere-smooth-grid', 'displacement']) {
    edit('modulation.modulation-source', source);
    const values = await exportedValues(harness);
    assert.equal(values['modulation.modulation-source'], source);
    assert.equal(values['modulation.modulation-evaluation'], 'baked-cube', source);
    assert.equal(paramRow(harness, 'modulation', 'modulation.modulation-evaluation').hidden,
      source === 'displacement', source);
  }
});

test('a refused modulation source batch preserves both fields and the visible Noise controls', async () => {
  const harness = await editorWorkbench({source: JSON.stringify(promotedDocument('grid_space.shader.json'))});
  const edit = stageEditor(harness, 'modulation');
  edit('modulation.modulation-evaluation', 'direct');
  edit('modulation.interference-frequency', BAKED_AXIAL_FREQUENCY_MAX + 1);
  edit('modulation.modulation-evaluation', 'baked-cube');
  const original = await exportedValues(harness);
  harness.engine.bindings.setShaderChainParameters = () => ParamSetResult.INADMISSIBLE;
  edit('modulation.modulation-source', 'sphere-interference');
  assert.match(harness.elements.get('shader-document-status').textContent, /INADMISSIBLE/);
  assert.deepEqual(await exportedValues(harness), original);
  assert.equal(paramControl(harness, 'modulation', 'modulation.modulation-source').value,
    original['modulation.modulation-source']);
  const groups = stripChip(harness, 'modulation')
    .querySelectorAll('.chain-param-group');
  assert.equal(groups.filter((group) => group.getAttribute('aria-label') === 'Noise').at(-1).hidden, false);
  assert.equal(groups.find((group) => group.getAttribute('aria-label') === 'Interference · wave A').hidden, true);
});

test('lightness lift preserves the noise recipe and clamps only strength in one undo', async () => {
  const harness = await editorWorkbench();
  const edit = stageEditor(harness, 'modulation');
  edit('modulation.modulation-amount', 2);
  edit('modulation.pattern-noise-variant', 'octave-contour');
  edit('modulation.pattern-noise-basis', 'fbm3');
  edit('modulation.pattern-contrast', 2);
  const original = await exportedValues(harness);
  const batches = recordParameterBatches(harness.engine);
  edit('modulation.modulation-mechanic', 'positive-lightness-lift');
  assert.deepEqual(batches.map(({writes}) => writes), [[
    { name: 'modulation.modulation-mechanic',
      value: optionIndex(MODULATION_OPERATOR, 'modulation-mechanic', 'positive-lightness-lift') },
    { name: 'modulation.modulation-amount', value: UNIT_MODULATION_AMOUNT_MAX },
  ]]);
  const values = await exportedValues(harness);
  assert.equal(values['modulation.modulation-mechanic'], 'positive-lightness-lift');
  assert.equal(values['modulation.modulation-amount'], UNIT_MODULATION_AMOUNT_MAX);
  assert.equal(values['modulation.pattern-noise-variant'], 'octave-contour');
  assert.equal(values['modulation.pattern-noise-basis'], 'fbm3');
  assert.equal(values['modulation.pattern-contrast'], 2);
  undo(harness);
  assert.deepEqual(await exportedValues(harness), original);
});

test('configured-single resets its coupled noise fields in one admitted batch and undo', async () => {
  const harness = await editorWorkbench();
  const edit = stageEditor(harness, 'modulation');
  edit('modulation.pattern-noise-variant', 'octave-contour');
  edit('modulation.pattern-noise-basis', 'fbm3');
  edit('modulation.pattern-contrast', 2);
  const original = await exportedValues(harness);
  const batches = recordParameterBatches(harness.engine);
  edit('modulation.pattern-noise-variant', 'configured-single');
  assert.deepEqual(batches, [{writes: [
    {name: 'modulation.pattern-noise-variant',
      value: optionIndex(MODULATION_OPERATOR, 'pattern-noise-variant', 'configured-single')},
    {name: 'modulation.pattern-noise-basis',
      value: optionIndex(MODULATION_OPERATOR, 'pattern-noise-basis', 'simplex')},
    {name: 'modulation.pattern-contrast', value: 0},
  ], result: ParamSetResult.APPLIED}]);
  const values = await exportedValues(harness);
  assert.equal(values['modulation.pattern-noise-variant'], 'configured-single');
  assert.equal(values['modulation.pattern-noise-basis'], 'simplex');
  assert.equal(values['modulation.pattern-contrast'], 0);
  undo(harness);
  assert.deepEqual(await exportedValues(harness), original);
});

test('baked sampling clamps an existing direct Noise scale in the same edit', async () => {
  const harness = await editorWorkbench();
  const edit = stageEditor(harness, 'modulation');
  edit('modulation.modulation-evaluation', 'direct');
  edit('modulation.pattern-scale', 32);
  edit('modulation.modulation-evaluation', 'baked-cube');
  assert.equal((await exportedValues(harness))['modulation.pattern-scale'], BAKED_MODULATION_SCALE_MAX);
  assert.equal(displayedParameter(harness, 'modulation', 'modulation.pattern-scale'),
    String(BAKED_MODULATION_SCALE_MAX));
  undo(harness);
  const values = await exportedValues(harness);
  assert.equal(values['modulation.pattern-scale'], 32);
  assert.equal(values['modulation.modulation-evaluation'], 'direct');
});

for (const [source, edits, clamped] of [
  ['directional-sine', [['sine-frequency', 32]], {'sine-frequency': BAKED_AXIAL_FREQUENCY_MAX}],
  ['sphere-interference', [['interference-frequency', 3], ['interference-frequency-b', 0.5]],
    {'interference-frequency': BAKED_AXIAL_FREQUENCY_MAX, 'interference-frequency-b': 0.5}],
]) {
  test(`baked sampling clamps existing direct ${source} frequencies in the same edit`, async () => {
    const harness = await editorWorkbench();
    const edit = stageEditor(harness, 'modulation');
    edit('modulation.modulation-evaluation', 'direct');
    edit('modulation.modulation-source', source);
    for (const [field, value] of edits) edit(`modulation.${field}`, value);
    const original = await exportedValues(harness);
    edit('modulation.modulation-evaluation', 'baked-cube');
    const values = await exportedValues(harness);
    assert.equal(values['modulation.modulation-evaluation'], 'baked-cube');
    for (const [field, value] of Object.entries(clamped)) {
      assert.equal(values[`modulation.${field}`], value, field);
      assert.equal(displayedParameter(harness, 'modulation', `modulation.${field}`), String(value), field);
    }
    undo(harness);
    assert.deepEqual(await exportedValues(harness), original);
  });
}

for (const [a, b] of [[1.5, 3], [3, 1.5], [2, 2], [32, 0.1], [0.7, 1.4]]) {
  test(`baked sampling keeps both waves of a ${a}/${b} smooth grid within the shared limit`, async () => {
    const harness = await editorWorkbench();
    const edit = stageEditor(harness, 'modulation');
    edit('modulation.modulation-evaluation', 'direct');
    edit('modulation.modulation-source', 'sphere-smooth-grid');
    edit('modulation.grid-frequency', a);
    edit('modulation.grid-frequency-b', b);
    const original = await exportedValues(harness);
    edit('modulation.modulation-evaluation', 'baked-cube');
    const values = await exportedValues(harness);
    assert.equal(values['modulation.modulation-evaluation'], 'baked-cube');
    const [bakedA, bakedB] = [values['modulation.grid-frequency'], values['modulation.grid-frequency-b']];
    assert.ok(bakedA > 0, 'wave A went flat');
    assert.ok(bakedB > 0, 'wave B went flat');
    assert.ok(bakedA + bakedB <= BAKED_AXIAL_FREQUENCY_MAX, `${bakedA} + ${bakedB} exceeds the limit`);
    assert.ok(Math.abs(bakedA / bakedB / (a / b) - 1) < 1e-5, 'the waves lost their ratio');
    assert.equal(Math.fround(Number(displayedParameter(harness, 'modulation', 'modulation.grid-frequency'))), bakedA);
    assert.equal(Math.fround(Number(displayedParameter(harness, 'modulation', 'modulation.grid-frequency-b'))), bakedB);
    undo(harness);
    assert.deepEqual(await exportedValues(harness), original);
  });
}

// A chip control's edit is a document edit, and the engine write is its
// side effect, so Export reads the document and nothing else.
test('a chip control writes the active preset and survives export without an engine read', async () => {
  const harness = await editorWorkbench();
  const mark = harness.engine.writes.length;

  stageEditor(harness, 'sample')('sample.pattern-freq', 7);
  stageEditor(harness, 'colorize')('colorize.palette-mapping', 'reverse');
  const writes = harness.engine.writes.slice(mark);
  assert.ok(writes.some(
    ([name, value]) => name === 'sample.pattern-freq' && value === 7),
  'the engine takes the edit as it lands');
  assert.ok(writes.some(
    ([name, value]) => name === 'colorize.palette-mapping'
      && value === optionIndex(PALETTE_OPERATOR, 'palette-mapping', 'reverse')),
  'an enum reaches the engine as its option index');
  harness.engine.getParameterDefinitions = () => {
    throw new Error('Export must not read the engine');
  };

  const values = await exportedValues(harness);
  assert.equal(values['sample.pattern-freq'], 7);
  assert.equal(values['colorize.palette-mapping'], 'reverse',
    'the document stores the option id');
});

test('a chip slider stops at its domain limit without a rejection', async () => {
  const harness = await editorWorkbench();
  const maximum = harness.engine.getParameterDefinitions()
    .find((parameter) => parameter.name === 'sample.pattern-freq').max;

  stageEditor(harness, 'sample')('sample.pattern-freq', 500);

  const status = harness.elements.get('shader-document-status');
  assert.equal(status.dataset.status, 'ok');
  assert.equal((await exportedValues(harness))['sample.pattern-freq'], maximum);
});

test('chip ranges remain fixed during edits and refresh on commit and undo', async () => {
  let maximum = 6;
  const harness = await editorWorkbench({prepare(engine) {
    engine.bindings.getShaderChainParameterRanges = () => [
      {name: 'sample.pattern-freq', min: 1, max: maximum},
    ];
  }});
  const currentSlider = () => paramControl(harness, 'sample', 'sample.pattern-freq');
  assert.equal(Number(currentSlider().max), 6);
  const edit = stageEditor(harness, 'sample');
  const slider = currentSlider();
  edit('sample.pattern-freq', 20);
  assert.equal((await exportedValues(harness))['sample.pattern-freq'], 6);
  maximum = 12;
  edit('sample.pattern-freq', 5);
  assert.equal(Number(slider.max), 6);
  slider.dispatch('change');
  assert.equal(Number(slider.max), 12);
  edit('sample.pattern-freq', 10);
  assert.equal((await exportedValues(harness))['sample.pattern-freq'], 10);
  undo(harness);
  const restored = paramControl(harness, 'sample', 'sample.pattern-freq');
  assert.equal(Number(restored.max), 12);
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'ok');
});

test('smooth-grid axes can be edited independently without an orthogonality refusal', async () => {
  const harness = await editorWorkbench();
  const edit = stageEditor(harness, 'modulation');
  edit('modulation.modulation-source', 'sphere-smooth-grid');
  edit('modulation.grid-axis-b-y', 0.5);
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'ok');
  assert.equal((await exportedValues(harness))['modulation.grid-axis-b-y'], 0.5);
  assert.ok(harness.engine.writes.some(([name, value]) =>
    name === 'modulation.grid-axis-b-y' && value === 0.5));
});

test('a native refusal preserves saved values, links and coalesced undo history', async () => {
  const harness = await editorWorkbench();
  const before = (await exportedValues(harness))['sample.pattern-freq'];
  const edit = stageEditor(harness, 'sample');
  edit('sample.pattern-freq', 6);
  const original = harness.engine.setParameter.bind(harness.engine);
  harness.engine.setParameter = (name, value) => value === 7
    ? ParamSetResult.INADMISSIBLE : original(name, value);

  edit('sample.pattern-freq', 7);

  assert.match(harness.elements.get('shader-document-status').textContent, /INADMISSIBLE/);
  assert.equal((await exportedValues(harness))['sample.pattern-freq'], 6);
  assert.equal(Number(displayedParameter(harness, 'sample', 'sample.pattern-freq')), 6);
  const shared = await linkState(harness);
  assert.equal(shared.document.preset_bank.presets[0].values['sample.pattern-freq'], 6);
  undo(harness);
  assert.equal((await exportedValues(harness))['sample.pattern-freq'], before);
});

// One history: the strip's Undo covers a chip control's edit, and a drag's
// stream of writes is one step in it.
test('a chip control edit joins the structural history and coalesces per control', async () => {
  const harness = await editorWorkbench();
  const strip = harness.elements.get('chain-strip');
  assert.equal(strip.querySelector('.chain-undo').disabled, true);
  const opening = (await exportedValues(harness))['sample.pattern-freq'];

  const edit = stageEditor(harness, 'sample');
  for (const value of [2, 3, 4]) edit('sample.pattern-freq', value);
  assert.equal((await exportedValues(harness))['sample.pattern-freq'], 4);
  assert.equal(strip.querySelector('.chain-undo').disabled, false,
    'the write that opens the run enables the strip Undo');

  const mark = harness.engine.writes.length;
  undo(harness);

  assert.equal((await exportedValues(harness))['sample.pattern-freq'], opening);
  assert.equal(strip.querySelector('.chain-undo').disabled, true);
  assert.ok(harness.engine.writes.slice(mark).some(
    ([name, value]) => name === 'sample.pattern-freq' && value === opening),
  'undoing the edit re-applies the restored value to the engine');
});
