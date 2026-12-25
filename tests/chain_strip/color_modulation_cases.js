import { test } from "node:test";
import { withPreset } from "../helpers/chain_study.js";
import assert from "node:assert/strict";
import { scratchChainDocument } from "../../src/workbench/shader/chain_document_store.js";
import { BAKED_AXIAL_FREQUENCY_MAX, BAKED_MODULATION_SCALE_MAX } from "../../src/workbench/shader/chain_presentation.js";
import { CATALOG, makeStrip, chips, chipByLabel, bandFor, paletteOf, paramsOf, rowFor, controlIn } from "../helpers/chain_strip_harness.js";
import { dragGeometry, dragPointer } from "./fixture.js";

test('the Palette card keeps palette controls and Color stages own modulation controls', async () => {
  const h = await makeStrip({ writeThrough: true });
  const groups = () => paramsOf(h, 'colorize').querySelectorAll('.chain-param-group');
  assert.deepEqual(groups().filter((group) => !group.hidden)
    .map((group) => group.getAttribute('aria-label')),
  ['Palette', 'Color mapping', 'Brightness & opacity']);
  assert.deepEqual(paramsOf(h, 'modulation').querySelectorAll('.chain-param-group')
    .filter((group) => !group.hidden).map((group) => group.getAttribute('aria-label')),
  ['Modulation', 'Noise']);
  const scale = rowFor(h, 'modulation', 'modulation.pattern-scale');
  const speed = rowFor(h, 'modulation', 'modulation.pattern-speed');
  assert.equal(scale.parentNode.getAttribute('aria-label'), 'Noise');
  assert.equal(controlIn(scale).getAttribute('aria-label'), 'Noise scale (frequency)');
  assert.equal(controlIn(speed).getAttribute('aria-label'), 'Noise speed');
  for (const field of ['pattern-scale', 'pattern-speed', 'pattern-noise-variant'])
    assert.equal(rowFor(h, 'modulation', `modulation.${field}`).hidden, false, field);
  for (const field of ['sine-frequency', 'interference-frequency', 'grid-frequency',
    'pattern-contrast', 'pattern-noise-basis']) {
    const row = rowFor(h, 'modulation', `modulation.${field}`);
    assert.equal(row.hidden, true, field);
    assert.equal(row.querySelector('.chain-param-note'), null, field);
  }
  for (const [field, value] of [['pattern-scale', '2'], ['pattern-speed', '0.0004']]) {
    const control = controlIn(rowFor(h, 'modulation', `modulation.${field}`));
    control.value = field === 'pattern-scale' ? String(Math.log2(Number(value))) : value;
    control.dispatch('input');
    control.dispatch('change');
    assert.equal(h.store.document().preset_bank.presets[0].values[`modulation.${field}`],
      Number(value));
  }
});

test('Journey exposes editable palette controls and retains them across harmony and family changes', async () => {
  const h = await makeStrip({ writeThrough: true });
  const row = (field) => rowFor(h, 'colorize', `colorize.${field}`);
  const type = chipByLabel(h, 'colorize').querySelector('.chain-palette-type');
  const mode = controlIn(row('palette-mode'));
  const choose = (control, value) => {
    control.value = value;
    control.dispatch('change');
  };
  assert.equal(mode.options.find((option) => option.value === 'journey').textContent, 'Journey');
  const diversity = row('palette-diversity');
  const contrast = row('palette-contrast');
  const visible = (expected) => {
    assert.equal(diversity.hidden, !expected);
    assert.equal(contrast.hidden, !expected);
  };
  visible(false);
  choose(mode, 'journey');
  visible(true);
  for (const [setting, name, value] of [[diversity, 'Diversity', '0.5'], [contrast, 'Contrast', '0.25']]) {
    const slider = controlIn(setting);
    assert.equal(setting.parentNode.getAttribute('aria-label'), 'Palette');
    assert.equal(slider.getAttribute('aria-label'), name);
    slider.value = value;
    slider.dispatch('input');
    slider.dispatch('change');
  }
  choose(mode, 'analogous');
  visible(false);
  choose(mode, 'journey');
  choose(type, 'generated');
  visible(false);
  choose(type, 'cycling-generated');
  visible(true);
  const values = h.store.document().preset_bank.presets[0].values;
  assert.equal(values['colorize.palette-mode'], 'journey');
  assert.equal(values['colorize.palette-diversity'], 0.5);
  assert.equal(values['colorize.palette-contrast'], 0.25);
  assert.equal(h.store.compile().status, 'VALID');
});

test('a scrubbed modulation toggle inverts the authored preset value', async () => {
  const h = await makeStrip({writeThrough: true});
  const id = 'modulation.modulation-enabled';
  const preset = h.store.presetBankView().choreography.generated_order[0];
  assert.equal(h.store.presetValuesView(preset)[id], 'enabled');
  h.strip.showTransitionValues({[id]: 'disabled'}, null, false);
  const toggle = chipByLabel(h, 'modulation').querySelector('.chain-modulation-enabled');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  toggle.dispatch('click');
  assert.equal(h.store.presetValuesView(preset)[id], 'disabled');
});

test('an enum control shows the committed option after stopping a preview', async () => {
  const h = await makeStrip({
    writeThrough: true,
    beforeEditParameter: () => h.strip.showTransitionValues(h.store.presetValuesView(preset), null, false),
  });
  const id = 'modulation.modulation-source';
  const preset = h.store.presetBankView().choreography.generated_order[0];
  const select = controlIn(rowFor(h, 'modulation', id));
  const stored = h.store.presetValuesView(preset)[id];
  const [preview, edited] = [...select.options].map((option) => option.value).filter((value) => value !== stored);
  assert.ok(edited);
  h.strip.showTransitionValues({[id]: preview}, null, true);

  select.value = edited;
  select.dispatch('change');

  assert.equal(h.store.presetValuesView(preset)[id], edited);
  assert.equal(select.value, edited);
});

test('Color stages reveal their selected source and retain settings while disabled', async () => {
  const h = await makeStrip({ writeThrough: true });
  const edit = (field, value) => {
    if (field === 'modulation-enabled') {
      const control = h.container.querySelectorAll('.chain-modulation-enabled').find((node) => node.dataset.label === 'modulation');
      if ((control.getAttribute('aria-pressed') === 'false') !== (value === 'enabled'))
        control.dispatch('click');
      return;
    }
    const control = controlIn(rowFor(h, 'modulation', `modulation.${field}`));
    control.value = value;
    control.dispatch('change');
  };
  const enabled = chipByLabel(h, 'modulation').querySelector('.chain-modulation-enabled');
  assert.equal(enabled.tagName, 'BUTTON');
  assert.equal(enabled.classList.contains('chain-chip-bypass'), true);
  assert.equal(enabled.textContent, chipByLabel(h, 'lens').querySelector('.chain-chip-bypass').textContent);
  assert.equal(enabled.getAttribute('aria-pressed'), 'false');
  const noiseScale = controlIn(rowFor(h, 'modulation', 'modulation.pattern-scale')).value;
  for (const [source, shown, hidden] of [
    ['directional-sine', 'sine-frequency', 'interference-frequency'],
    ['sphere-interference', 'interference-frequency', 'grid-frequency'],
    ['sphere-smooth-grid', 'grid-frequency', 'sine-frequency'],
    ['noise', 'pattern-scale', 'interference-frequency'],
  ]) {
    edit('modulation-source', source);
    assert.equal(rowFor(h, 'modulation', `modulation.${shown}`).hidden, false);
    assert.equal(rowFor(h, 'modulation', `modulation.${hidden}`).hidden, true);
    assert.equal(rowFor(h, 'modulation', 'modulation.modulation-evaluation').hidden, false, source);
  }
  assert.equal(controlIn(rowFor(h, 'modulation', 'modulation.pattern-scale')).value, noiseScale);
  edit('modulation-enabled', 'disabled');
  assert.equal(rowFor(h, 'modulation', 'modulation.modulation-enabled'), undefined);
  assert.equal(h.container.querySelector('.chain-modulation-enabled').getAttribute('aria-pressed'), 'true');
  assert.equal(rowFor(h, 'modulation', 'modulation.modulation-source').hidden, true);
  assert.equal(rowFor(h, 'modulation', 'modulation.pattern-scale').hidden, true);
  assert.equal(h.store.undo(), true);
  h.strip.render();
  assert.equal(rowFor(h, 'modulation', 'modulation.pattern-scale').hidden, false);
  assert.equal(controlIn(rowFor(h, 'modulation', 'modulation.pattern-scale')).value, noiseScale);
  chipByLabel(h, 'modulation').dispatch('keydown', {key: 'b'});
  assert.equal(h.store.document().preset_bank.presets[0].values['modulation.modulation-enabled'], 'disabled');
  assert.equal(h.container.querySelector('.chain-modulation-enabled').getAttribute('aria-pressed'), 'true');
  assert.equal(h.store.bypassedLabels().includes('modulation'), false);
  chipByLabel(h, 'modulation').dispatch('keydown', {key: 'b'});
  assert.equal(h.container.querySelector('.chain-modulation-enabled').getAttribute('aria-pressed'), 'false');
  edit('pattern-noise-variant', 'octave-contour');
  assert.equal(rowFor(h, 'modulation', 'modulation.pattern-contrast').hidden, false);
  assert.equal(rowFor(h, 'modulation', 'modulation.pattern-noise-basis').hidden, false);
  edit('modulation-source', 'displacement');
  assert.equal(rowFor(h, 'modulation', 'modulation.pattern-scale').hidden, true);
  assert.equal(rowFor(h, 'modulation', 'modulation.modulation-evaluation').hidden, true);
  assert.equal(rowFor(h, 'modulation', 'modulation.modulation-amount').hidden, false);
});

test('disabled modulation stages expose bypass styling and accessible state across synchronization', async () => {
  const h = await makeStrip({writeThrough: true});
  const check = (disabled) => {
    const chip = chipByLabel(h, 'modulation');
    assert.equal(chip.classList.contains('chain-chip--bypassed'), disabled);
    assert.equal(chip.getAttribute('aria-label').endsWith(', bypassed'), disabled);
    assert.equal(chip.querySelector('.chain-modulation-enabled').getAttribute('aria-pressed'), String(disabled));
  };
  check(false);
  chipByLabel(h, 'modulation').querySelector('.chain-modulation-enabled').dispatch('click');
  check(true);
  assert.deepEqual(h.store.bypassedLabels(), []);
  h.strip.render();
  check(true);
  h.strip.syncParameterValues({'modulation.modulation-enabled': 'enabled'});
  check(false);
  h.strip.syncParameterValues({'modulation.modulation-enabled': 'disabled'});
  check(true);
});

test('Noise scale follows the sampling limit without replacing its controls', async () => {
  const h = await makeStrip({ writeThrough: true });
  const row = rowFor(h, 'modulation', 'modulation.pattern-scale');
  const slider = controlIn(row);
  const readout = row.querySelector('.chain-param-value');
  const { maximum } = h.store.parameterDeclarations()
    .find((parameter) => parameter.id === 'modulation.pattern-scale').domain;
  assert.equal(slider.max, String(Math.log2(BAKED_MODULATION_SCALE_MAX)));
  assert.equal(readout.max, String(BAKED_MODULATION_SCALE_MAX));
  readout.value = String(maximum);
  readout.dispatch('change');
  assert.equal(h.store.document().preset_bank.presets[0].values['modulation.pattern-scale'],
    BAKED_MODULATION_SCALE_MAX);
  const evaluation = controlIn(rowFor(h, 'modulation', 'modulation.modulation-evaluation'));
  evaluation.value = 'direct';
  evaluation.dispatch('change');
  assert.equal(slider.max, String(Math.log2(maximum)));
  assert.equal(readout.max, String(maximum));
  slider.value = '5';
  slider.dispatch('input');
  slider.dispatch('change');
  assert.equal(h.store.document().preset_bank.presets[0].values['modulation.pattern-scale'], 32);
  assert.ok(controlIn(rowFor(h, 'modulation', 'modulation.pattern-scale')) === slider);
});

test('wave frequencies follow the baked band limit', async () => {
  const h = await makeStrip({ writeThrough: true });
  const row = (field) => rowFor(h, 'modulation', `modulation.${field}`);
  const readout = (field) => row(field).querySelector('.chain-param-value');
  const maxima = (field) => [controlIn(row(field)).max, readout(field).max];
  const select = (field, value) => {
    const control = controlIn(row(field));
    control.value = value;
    control.dispatch('change');
  };
  const type = (field, value) => {
    readout(field).value = String(value);
    readout(field).dispatch('change');
  };
  const values = () => h.store.document().preset_bank.presets[0].values;
  const cap = String(BAKED_AXIAL_FREQUENCY_MAX);
  select('modulation-source', 'directional-sine');
  assert.deepEqual(maxima('sine-frequency'), [cap, cap]);
  select('modulation-source', 'sphere-interference');
  assert.deepEqual(maxima('interference-frequency'), [cap, cap]);
  assert.deepEqual(maxima('interference-frequency-b'), [cap, cap]);
  select('modulation-source', 'sphere-smooth-grid');
  const low = 0.5;
  const rest = BAKED_AXIAL_FREQUENCY_MAX - low;
  type('grid-frequency-b', low);
  assert.deepEqual(maxima('grid-frequency'), [String(rest), String(rest)]);
  type('grid-frequency', BAKED_AXIAL_FREQUENCY_MAX);
  assert.equal(values()['modulation.grid-frequency'], rest);
  assert.deepEqual(maxima('grid-frequency-b'), [String(low), String(low)]);
  const { maximum } = h.store.parameterDeclarations()
    .find((parameter) => parameter.id === 'modulation.grid-frequency').domain;
  select('modulation-evaluation', 'direct');
  assert.deepEqual(maxima('grid-frequency'), [String(maximum), String(maximum)]);
  assert.deepEqual(maxima('grid-frequency-b'), [String(maximum), String(maximum)]);
});

test('preview applies the new mechanic bounds before positioning the slider', async () => {
  const h = await makeStrip();
  const mechanic = 'modulation.modulation-mechanic';
  const amount = 'modulation.modulation-amount';
  const slider = controlIn(rowFor(h, 'modulation', amount));
  let position;
  Object.defineProperty(slider, 'value', {
    get() { return position; },
    set(value) { position = String(Math.min(Number(value), Number(this.max))); },
  });
  h.strip.showTransitionValues({[mechanic]: 'positive-lightness-lift', [amount]: 1}, null, false);
  assert.equal(slider.max, '1');
  h.strip.showTransitionValues({[amount]: 2, [mechanic]: 'hue-rotation'}, null, false);
  assert.equal(slider.max, '4');
  assert.equal(slider.value, '2');
  assert.equal(slider.getAttribute('aria-valuetext'), '2');
});

test('modulation strength follows the selected mechanic range', async () => {
  const h = await makeStrip();
  const amount = rowFor(h, 'modulation', 'modulation.modulation-amount');
  const control = controlIn(rowFor(h, 'modulation', 'modulation.modulation-mechanic'));
  for (const [mechanic, minimum, maximum] of [
    ['opacity', '0', '1'], ['positive-lightness-lift', '0', '1'], ['hue-rotation', '-4', '4'],
  ]) {
    control.value = mechanic;
    control.dispatch('change');
    assert.equal(controlIn(amount).min, minimum);
    assert.equal(controlIn(amount).max, maximum);
    assert.equal(amount.querySelector('.chain-param-value').max, maximum);
  }
});

test('the Color container adds, reorders, and removes modulation stages with undo', async () => {
  const source = withPreset(scratchChainDocument(CATALOG), 'second');
  const h = await makeStrip({source});
  const stages = () => bandFor(h, 'color').querySelectorAll('.chain-chip');
  const add = () => {
    const button = bandFor(h, 'color').querySelector('.chain-band-add');
    assert.equal(button.getAttribute('aria-haspopup'), null);
    const before = stages().length;
    button.dispatch('click');
    assert.equal(stages().length, before + 1);
    assert.equal(paletteOf(h), null);
    const added = h.store.chain().at(-1);
    assert.equal(added.operator, 'color.modulate.v1');
    assert.equal(h.store.selectedLabel(), added.label);
    assert.equal(h.doc.activeElement.dataset.label, added.label);
    assert.equal(chipByLabel(h, added.label).classList.contains('chain-chip--expanded'), true);
  };
  assert.equal(bandFor(h, 'color').querySelector('.chain-band-title').textContent, 'Color');
  assert.equal(stages().length, 0);
  add();
  add();
  assert.equal(stages().length, 2);
  assert.equal(h.container.querySelectorAll('.chain-modulation-enabled').length, 2);
  assert.equal(h.container.querySelectorAll('.chain-param').some((row) =>
    row.dataset.parameter.endsWith('.modulation-enabled')), false);
  assert.equal(chips(h).length, source.descriptor.chain.length + 2);
  const [first, second] = h.store.chain().slice(-2);
  assert.notEqual(first.label, second.label);
  const presets = h.store.document().preset_bank.presets;
  for (const [index, preset] of presets.entries()) {
    assert.equal(h.store.setPresetValues(preset.preset_id, {
      [`${first.label}.modulation-source`]: 'displacement',
      [`${first.label}.modulation-evaluation`]: 'direct',
      [`${first.label}.modulation-amount`]: 0.25 + index,
      [`${second.label}.modulation-amount`]: -0.5 - index,
    }).ok, true);
  }
  h.strip.render();
  assert.equal(rowFor(h, first.label, `${first.label}.pattern-scale`).hidden, true);
  assert.equal(rowFor(h, first.label, `${first.label}.modulation-evaluation`).hidden, true);
  const before = h.store.document();
  chipByLabel(h, second.label).dispatch('keydown', {key: 'ArrowUp', altKey: true});
  assert.deepEqual(h.store.chain().slice(-2), [second, first]);
  assert.deepEqual(h.store.document().preset_bank.presets, before.preset_bank.presets);
  h.container.querySelector('.chain-undo').dispatch('click');
  assert.deepEqual(h.store.document(), before);
  stages()[0].querySelector('.chain-chip-remove').dispatch('click');
  assert.equal(stages().length, 1);
  assert.equal(h.store.document().preset_bank.presets.some((preset) =>
    Object.keys(preset.values).some((id) => id.startsWith(`${first.label}.`))), false);
  h.container.querySelector('.chain-undo').dispatch('click');
  assert.deepEqual(h.store.document(), before);
  assert.equal(h.applied.length, 6);
});

test('Color stage headers click to toggle panels and drag to reorder within Color', async () => {
  const h = await makeStrip();
  bandFor(h, 'color').querySelector('.chain-band-add').dispatch('click');
  const [first, second] = h.store.chain().slice(-2);
  chipByLabel(h, first.label).querySelector('.chain-chip-header').dispatch('click');
  assert.equal(chipByLabel(h, first.label).classList.contains('chain-chip--expanded'), true);
  assert.equal(chipByLabel(h, 'colorize').classList.contains('chain-chip--expanded'), false);
  dragGeometry(h, 'color', [first.label, second.label]);
  const stages = bandFor(h, 'color').querySelectorAll('.chain-chip');
  const before = h.store.document();
  const header = stages[0].querySelector('.chain-chip-header');
  header.dispatch('pointerdown', dragPointer(25));
  header.dispatch('pointermove', dragPointer(100));
  assert.equal(stages[0].classList.contains('chain-chip--dragging'), true);
  assert.equal(stages[1].classList.contains('chain-chip--drop-after'), true);
  header.dispatch('pointerup', dragPointer(100));
  assert.deepEqual(h.store.chain().slice(-2), [second, first]);
  assert.deepEqual(h.store.document().preset_bank.presets, before.preset_bank.presets);
  assert.equal(h.doc.activeElement.dataset.label, first.label);
  assert.equal(chipByLabel(h, first.label).querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'true');
  header.dispatch('click');
  assert.equal(chipByLabel(h, first.label).classList.contains('chain-chip--expanded'), true);
  h.container.querySelector('.chain-undo').dispatch('click');
  assert.deepEqual(h.store.document(), before);
  chipByLabel(h, first.label).querySelector('.chain-chip-header').dispatch('click');
  assert.equal(chipByLabel(h, first.label).classList.contains('chain-chip--expanded'), false);
});
