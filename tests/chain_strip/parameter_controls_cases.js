import { test } from "node:test";
import assert from "node:assert/strict";
import { scratchChainDocument } from "../../src/workbench/shader/chain_document_store.js";
import { formatNumericValue } from "../../src/shared/shader_parameter_rules.js";
import { CATALOG, BASE, runFrame, makeStrip, chipByLabel, bandFor, paletteEntries, labels, paramsOf, rowsOf, rowFor, controlIn, declarationsFor } from "../helpers/chain_strip_harness.js";
import { withPreset } from "../helpers/chain_study.js";
import { operatorName } from "./fixture.js";

// ── Inline stage parameters ─────────────────────────────────────────────────

test('spherical cells expose Seed for scattered placement at either preview endpoint', async () => {
  const h = await makeStrip();
  const select = chipByLabel(h, 'sample').querySelector('.chain-chip-replace');
  select.value = 'sample.spherical-cells.v1';
  select.dispatch('change');
  const {label} = h.store.chain().find(({operator}) => operator === select.value);
  const chip = chipByLabel(h, label);
  assert.equal(chip.classList.contains('chain-chip--expanded'), true);
  assert.equal(chip.querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'true');
  const seed = rowFor(h, label, `${label}.seed`);
  const layout = `${label}.layout`;
  const output = `${label}.output`;
  const show = (placement, mode, preview = null) =>
    h.strip.showTransitionValues({[layout]: placement, [output]: mode}, preview, false);
  const before = h.store.document();
  for (const placement of ['icosahedron', 'fibonacci', 'scattered']) {
    for (const mode of ['borders', 'cells']) {
      show(placement, mode);
      assert.equal(seed.hidden, placement !== 'scattered');
    }
  }
  show('icosahedron', 'cells', {[layout]: {from: 'scattered', to: 'icosahedron', mix: 0.5}});
  assert.equal(seed.hidden, false);
  show('fibonacci', 'borders', {[output]: {from: 'borders', to: 'cells', mix: 0.5}});
  assert.equal(seed.hidden, true);
  assert.deepEqual(h.store.document(), before);
});

test('a source dropdown pins the chosen source across in-place and multi-tile changes', async () => {
  const h = await makeStrip();
  const select = (label, value) => {
    const dropdown = chipByLabel(h, label).querySelector('.chain-chip-replace');
    dropdown.value = value;
    dropdown.dispatch('change');
  };

  select('sample', 'planar:grid');
  assert.equal(chipByLabel(h, 'sample').classList.contains('chain-chip--expanded'), true);

  select('sample', 'sample.spherical-noise.v1');
  const spherical = h.store.chain().find(({operator}) => operator === 'sample.spherical-noise.v1');
  select(spherical.label, 'project.equirectangular.v2 sample.spiral.v3');

  const source = h.store.chain().find(({operator}) => operator === 'sample.spiral.v3');
  const projection = h.store.chain().find(({operator}) => operator === 'project.equirectangular.v2');
  const chip = chipByLabel(h, source.label);
  const pin = chip.querySelector('.chain-chip-pin');
  assert.equal(chip.classList.contains('chain-chip--expanded'), true);
  assert.equal(pin.getAttribute('aria-pressed'), 'true');
  assert.equal(h.doc.activeElement, chip.querySelector('.chain-chip-replace'));
  assert.equal(chipByLabel(h, projection.label).classList.contains('chain-chip--expanded'), false);
  pin.dispatch('click');
  assert.equal(chip.classList.contains('chain-chip--expanded'), false);
});

test('the keyboard palette pins and focuses the source when inserting its projection', async () => {
  const h = await makeStrip();
  const select = chipByLabel(h, 'sample').querySelector('.chain-chip-replace');
  select.value = 'sample.spherical-noise.v1';
  select.dispatch('change');
  const spherical = h.store.chain().find(({operator}) => operator === select.value);
  chipByLabel(h, spherical.label).dispatch('keydown', {key: 'Delete'});
  const choice = paletteEntries(h).find((entry) =>
    entry.dataset.operator === 'project.equirectangular.v2 sample.spiral.v3');
  choice.dispatch('keydown', {key: 'Enter'});

  const source = h.store.chain().find(({operator}) => operator === 'sample.spiral.v3');
  const projection = h.store.chain().find(({operator}) => operator === 'project.equirectangular.v2');
  const chip = chipByLabel(h, source.label);
  assert.equal(chip.querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'true');
  assert.equal(h.doc.activeElement, chip);
  assert.equal(chipByLabel(h, projection.label).classList.contains('chain-chip--expanded'), false);
});

test('stage controls ignore hover and toggle immediately with the pin button', async () => {
  const h = await makeStrip();
  assert.equal(chipByLabel(h, 'sample').getAttribute('aria-expanded'), null);
  assert.ok(paramsOf(h, 'sample'), 'an unselected chip carries its controls');

  const chip = chipByLabel(h, 'sample');
  assert.equal(chip.classList.contains('chain-chip--expanded'), false);

  chip.dispatch('mouseenter');
  assert.equal(chip.classList.contains('chain-chip--expanded'), false);
  chip.dispatch('mouseleave');
  assert.equal(chip.classList.contains('chain-chip--expanded'), false);

  chip.querySelector('.chain-chip-pin').dispatch('click');
  const pinned = chipByLabel(h, 'sample');
  assert.equal(pinned.classList.contains('chain-chip--expanded'), true);
  pinned.dispatch('mouseleave');
  assert.equal(pinned.classList.contains('chain-chip--expanded'), true,
    'mouse leave preserves a pinned card');
  pinned.querySelector('.chain-chip-pin').dispatch('click');
  assert.equal(chipByLabel(h, 'sample').classList.contains('chain-chip--expanded'), false);
  assert.equal(pinned.querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'false');

});

test('parameter rows follow declared order and numeric domains', async () => {
  const h = await makeStrip();
  const region = paramsOf(h, 'sample');
  assert.equal(region.getAttribute('role'), 'group');
  assert.equal(region.getAttribute('aria-label'), `${operatorName('sample')} · sample parameters`);
  assert.deepEqual(rowsOf(h, 'sample').map((row) => row.dataset.parameter),
    h.store.parameterDeclarations().filter((parameter) =>
      parameter.id.startsWith('sample.')).map((parameter) => parameter.id),
    'authored declarations followed by undeclared catalog controls');
  assert.deepEqual(rowsOf(h, 'sample')
    .map((row) => row.querySelector('.chain-param-name').textContent),
  rowsOf(h, 'sample').map((row) => row.dataset.parameter.slice('sample.'.length).split('-')
    .map((word) => word[0].toUpperCase() + word.slice(1)).join(' ')),
  'a control is labeled by its field segment alone: the chip names the instance');

  // The document's declared domain and the active preset's value, not the
  // engine's idea of either.
  const freq = controlIn(rowFor(h, 'sample', 'sample.pattern-freq'));
  const declared = declarationsFor(h, 'sample')
    .find((parameter) => parameter.id === 'sample.pattern-freq');
  assert.equal(freq.type, 'range');
  assert.equal(freq.min, String(declared.domain.minimum));
  assert.equal(freq.max, String(declared.domain.maximum));
  const value = h.store.document().preset_bank.presets[0].values['sample.pattern-freq'];
  assert.equal(Number(freq.value), value);
  assert.equal(rowFor(h, 'sample', 'sample.pattern-freq')
    .querySelector('.chain-param-value').value, formatNumericValue(value));

  chipByLabel(h, 'camera').dispatch('click');
  assert.equal(rowsOf(h, 'camera').length, h.store.parameterDeclarations().filter(
    (parameter) => parameter.id.startsWith('camera.')).length);
});

test('Enter and Space toggle a tile while focus and Tab leave it collapsed', async () => {
  const h = await makeStrip();
  const initial = chipByLabel(h, 'sample');
  initial.focus();
  initial.dispatch('focusin');
  initial.dispatch('keydown', { key: 'Tab' });
  assert.equal(initial.classList.contains('chain-chip--expanded'), false);

  const enter = initial.dispatch('keydown', { key: 'Enter' });
  assert.equal(enter.defaultPrevented, true);
  const opened = chipByLabel(h, 'sample');
  assert.equal(opened.classList.contains('chain-chip--expanded'), true);
  assert.equal(opened.querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'true');
  assert.equal(h.store.selectedLabel(), 'sample');

  const space = opened.dispatch('keydown', { key: ' ' });
  assert.equal(space.defaultPrevented, true);
  const closed = chipByLabel(h, 'sample');
  assert.equal(closed.classList.contains('chain-chip--expanded'), false);
  assert.equal(closed.querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'false');
  assert.equal(h.doc.activeElement, closed);
  assert.equal(h.store.selectedLabel(), null);
});

test('Tab after a readout edit focuses the neighbouring control in the rebuilt strip', async () => {
  const h = await makeStrip({ writeThrough: true });
  chipByLabel(h, 'sample').dispatch('click');
  const editAndTab = (shiftKey) => {
    const [row, next] = rowsOf(h, 'sample').filter((node) => !node.hidden
      && node.querySelector('.chain-param-value'));
    const readout = row.querySelector('.chain-param-value');
    const blur = readout.blur.bind(readout);
    readout.blur = () => {
      blur();
      readout.dispatch('change');
      h.strip.render();
    };
    readout.focus();
    readout.value = String(Number(readout.value) / 2);
    readout.dispatch('input');
    assert.equal(readout.dispatch('keydown', { key: 'Tab', shiftKey }).defaultPrevented, true);
    assert.equal(readout.isConnected, false);
    return (shiftKey ? row : next).dataset.parameter;
  };
  for (const shiftKey of [false, true]) {
    const target = editAndTab(shiftKey);
    assert.equal(h.doc.activeElement, controlIn(rowFor(h, 'sample', target)));
  }
});

test('a fixed stage explains that it has no adjustable parameters', async () => {
  const h = await makeStrip();
  bandFor(h, 'field').querySelector('.chain-band-add').dispatch('click');
  const fixed = paletteEntries(h).find((entry) => CATALOG.operators
    .find(({id}) => id === entry.dataset.operator).params.length === 0);
  fixed.dispatch('click');
  const label = h.store.chain()
    .find((entry) => entry.operator === fixed.dataset.operator).label;
  assert.deepEqual(declarationsFor(h, label), []);

  const chip = chipByLabel(h, label);
  assert.equal(chip.getAttribute('aria-current'), 'true');
  assert.equal(chip.classList.contains('chain-chip--expanded'), true);
  assert.equal(chip.querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'true');
  assert.equal(paramsOf(h, label).querySelector('.chain-strip-note').textContent,
    'No adjustable parameters');
  assert.equal(paramsOf(h, label).querySelector('input'), null);
});

test('stage and socket pins are independent of selection and each other', async () => {
  const h = await makeStrip();
  for (const label of ['camera', 'project']) {
    const chip = chipByLabel(h, label);
    const pin = chip.querySelector('.chain-chip-pin');
    assert.equal(pin.getAttribute('aria-pressed'), 'false');
    const name = pin.getAttribute('aria-label');
    assert.match(name, /^Pin /);
    assert.ok(name.endsWith(` · ${label}`));
    assert.equal(pin.getAttribute('title'), 'Pin panel');
    assert.equal(pin.querySelector('.chain-chip-pin-icon').getAttribute('aria-hidden'), 'true');
    pin.dispatch('click');
    assert.equal(pin.getAttribute('aria-pressed'), 'true');
    assert.equal(pin.getAttribute('aria-label'), name);
    assert.equal(pin.getAttribute('title'), 'Unpin panel');
    chip.dispatch('mouseleave');
    chip.dispatch('focusout');
    chip.dispatch('keydown', { key: 'Escape' });
  }
  assert.equal(h.store.selectedLabel(), null);
  chipByLabel(h, 'lens').dispatch('click');
  chipByLabel(h, 'lens').dispatch('mouseleave');
  assert.equal(chipByLabel(h, 'lens').classList.contains('chain-chip--expanded'), true);
  for (const label of ['camera', 'project']) {
    assert.equal(chipByLabel(h, label).classList.contains('chain-chip--expanded'), true);
  }
  const camera = chipByLabel(h, 'camera');
  camera.querySelector('.chain-chip-pin').dispatch('click');
  assert.equal(camera.classList.contains('chain-chip--expanded'), false);
  camera.dispatch('mouseleave');
  assert.equal(camera.classList.contains('chain-chip--expanded'), false);
  assert.equal(chipByLabel(h, 'project').classList.contains('chain-chip--expanded'), true);
});

test('pins survive reorder and disappear with removed instances', async () => {
  const h = await makeStrip();
  chipByLabel(h, 'camera').querySelector('.chain-chip-pin').dispatch('click');
  chipByLabel(h, 'camera').dispatch('keydown', { key: 'ArrowRight', altKey: true });
  assert.equal(chipByLabel(h, 'camera').querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'true');
  chipByLabel(h, 'camera').querySelector('.chain-chip-remove').dispatch('click');
  h.container.querySelector('.chain-undo').dispatch('click');
  assert.equal(chipByLabel(h, 'camera').querySelector('.chain-chip-pin').getAttribute('aria-pressed'), 'false');
});

test('a slider edit calls back with the parameter and its value', async () => {
  const h = await makeStrip();
  chipByLabel(h, 'sample').dispatch('click');
  const row = rowFor(h, 'sample', 'sample.pattern-freq');
  const slider = controlIn(row);

  slider.value = '5.5';
  slider.dispatch('input');

  assert.deepEqual(h.edits, [], 'the expensive write waits for the frame');
  runFrame();
  assert.deepEqual(h.edits, [['sample.pattern-freq', 5.5]]);
  assert.equal(row.querySelector('.chain-param-value').value, '5.5');
  assert.deepEqual(h.applied, [], 'a value edit is no structural edit');
  assert.equal(controlIn(rowFor(h, 'sample', 'sample.pattern-freq')), slider,
    'the strip is not rebuilt under the pointer');
});

test('a row control stays editable while a preview plays', async () => {
  const h = await makeStrip();
  chipByLabel(h, 'sample').dispatch('click');
  h.strip.showTransitionValues({}, null, true);
  const slider = controlIn(rowFor(h, 'sample', 'sample.pattern-freq'));
  assert.equal(slider.disabled, false);

  slider.value = '5.5';
  slider.dispatch('input');
  runFrame();
  assert.deepEqual(h.edits, [['sample.pattern-freq', 5.5]]);
});

test('a playing transition preserves a focused numeric draft until commit', async () => {
  const h = await makeStrip({beforeEditParameter: () => h.strip.showTransitionValues({}, null, false)});
  const id = 'sample.pattern-freq';
  const row = rowFor(h, 'sample', id);
  const readout = row.querySelector('.chain-param-value');
  h.strip.showTransitionValues({[id]: 4}, null, true);
  assert.equal(readout.value, '4');
  readout.focus();
  readout.value = '5.5';
  h.strip.showTransitionValues({[id]: 6}, null, true);
  assert.equal(readout.value, '5.5');
  assert.equal(controlIn(row).value, '6');
  readout.dispatch('change');
  assert.deepEqual(h.edits, [[id, 5.5]]);
  assert.equal(readout.value, '5.5');
});

test('Escape discards a numeric draft without adding an undo entry', async () => {
  const h = await makeStrip({ writeThrough: true });
  const id = 'sample.pattern-freq';
  const stored = () => h.store.document().preset_bank.presets[0].values[id];
  const initial = stored();
  const readout = rowFor(h, 'sample', id).querySelector('.chain-param-value');
  readout.focus();
  readout.value = '5.5';
  readout.dispatch('input');
  readout.dispatch('keydown', { key: 'Escape' });
  assert.notEqual(h.doc.activeElement, readout);
  assert.equal(readout.value, formatNumericValue(initial));
  assert.equal(readout.dataset.draft, undefined);
  readout.dispatch('change');
  assert.equal(stored(), initial);
  assert.equal(h.store.canUndo(), false);
});

test('numeric drafts stop playback once and resume updates after blur or change', async () => {
  let starts = 0;
  const h = await makeStrip({beforeEditParameter: () => { starts++; }});
  const id = 'sample.pattern-freq';
  const readout = rowFor(h, 'sample', id).querySelector('.chain-param-value');
  for (const finish of ['blur', 'change']) {
    const before = starts;
    readout.value = '5';
    readout.dispatch('input');
    readout.value = '5.5';
    readout.dispatch('input');
    assert.equal(starts, before + 1);
    h.strip.syncParameterValues({[id]: 6});
    assert.equal(readout.value, '5.5');
    readout.dispatch(finish);
    h.strip.syncParameterValues({[id]: 7});
    assert.equal(readout.value, '7');
  }
});

test('live ranges bound sliders and typed values and expand without replacing controls', async () => {
  let maximum = 6;
  const h = await makeStrip({
    parameterRanges: () => [{name: 'sample.pattern-freq', min: 1, max: maximum}],
  });
  const row = rowFor(h, 'sample', 'sample.pattern-freq');
  const slider = controlIn(row);
  const readout = row.querySelector('.chain-param-value');
  assert.equal(Number(slider.min), 1);
  assert.equal(Number(slider.max), 6);
  assert.equal(readout.min, slider.min);
  assert.equal(readout.max, slider.max);
  slider.focus();
  slider.value = '20';
  slider.dispatch('input');
  runFrame();
  assert.deepEqual(h.edits, [['sample.pattern-freq', 6]]);
  assert.equal(Number(slider.value), 6);
  assert.equal(Number(readout.value), 6);
  maximum = 12;
  h.strip.syncParameterValues({'sample.pattern-freq': 6});
  assert.equal(Number(slider.max), 12);
  assert.equal(Number(readout.max), 12);
  assert.equal(controlIn(rowFor(h, 'sample', 'sample.pattern-freq')), slider);
  assert.equal(h.doc.activeElement, slider);
  assert.equal(h.edits.length, 1, 'changing limits writes no value');
  readout.value = '20';
  readout.dispatch('change');
  assert.deepEqual(h.edits.at(-1), ['sample.pattern-freq', 12]);
  readout.value = '-1';
  readout.dispatch('change');
  assert.deepEqual(h.edits.at(-1), ['sample.pattern-freq', 1]);
});

test('log-positive sliders map octaves and preserve value readouts across edits and live limits', async () => {
  const source = scratchChainDocument(CATALOG, [
    {label: 'project', operator: 'project.stereographic.v2'},
    {label: 'affine', operator: 'warp.affine.v4'},
    {label: 'sample', operator: 'sample.grid.v4'},
    {label: 'color', operator: 'colorize.generated-palette.v4'},
  ]);
  let ranges = [];
  const h = await makeStrip({source, writeThrough: true, parameterRanges: () => ranges});
  const row = rowFor(h, 'affine', 'affine.scale-x');
  const slider = controlIn(row);
  const readout = row.querySelector('.chain-param-value');
  const { domain, default: initial } = declarationsFor(h, 'affine')
    .find((parameter) => parameter.id === 'affine.scale-x');
  assert.deepEqual([Number(slider.min), Number(slider.max), Number(slider.value)],
    [Math.log2(domain.minimum), Math.log2(domain.maximum), Math.log2(initial)]);
  assert.deepEqual([Number(readout.min), Number(readout.max), Number(readout.value)],
    [domain.minimum, domain.maximum, initial]);
  slider.value = '-1';
  slider.dispatch('input');
  runFrame();
  assert.deepEqual(h.edits.at(-1), ['affine.scale-x', 0.5]);
  assert.equal(Number(readout.value), 0.5);
  assert.equal(slider.getAttribute('aria-valuetext'), '0.5');
  slider.dispatch('change');
  h.strip.syncParameterValues({'affine.scale-x': 2});
  assert.equal(Number(slider.value), 1);
  assert.equal(Number(readout.value), 2);
  assert.equal(slider.getAttribute('aria-valuetext'), '2');
  readout.value = '0.25';
  readout.dispatch('change');
  assert.equal(Number(slider.value), -2);
  assert.deepEqual(h.edits.at(-1), ['affine.scale-x', 0.25]);
  readout.dispatch('keydown', {key: 'ArrowUp'});
  assert.ok(Math.abs(Number(readout.value) / 0.25 - (domain.maximum / domain.minimum) ** (1 / 1000)) < 1e-7);
  ranges = [{name: 'affine.scale-x', min: 0.25, max: 4}];
  h.strip.syncParameterRows();
  assert.deepEqual([Number(slider.min), Number(slider.max)], [-2, 2]);
  assert.deepEqual([Number(readout.min), Number(readout.max)], [0.25, 4]);
  slider.value = '6';
  slider.dispatch('input');
  slider.dispatch('change');
  assert.deepEqual(h.edits.at(-1), ['affine.scale-x', 4]);
  assert.equal(Number(slider.value), 2);
  assert.equal(Number(readout.value), 4);
  assert.equal(controlIn(rowFor(h, 'affine', 'affine.scale-x')), slider);
});

test('slider drags retain admitted limits until the edit is committed', async () => {
  let queries = 0;
  let maximum = 12;
  const h = await makeStrip({
    parameterRanges: () => {
      ++queries;
      return [{name: 'sample.pattern-freq', min: 1, max: maximum}];
    },
  });
  const slider = controlIn(rowFor(h, 'sample', 'sample.pattern-freq'));
  const initialQueries = queries;
  for (const value of [4, 5, 6]) {
    slider.value = String(value);
    slider.dispatch('input');
    runFrame();
  }
  assert.equal(queries, initialQueries);
  assert.deepEqual(h.edits.map((edit) => edit[1]), [4, 5, 6]);
  maximum = 8;
  slider.dispatch('change');
  assert.equal(queries, initialQueries + 1);
  assert.equal(Number(slider.max), 8);
  assert.deepEqual(h.commits, [3]);
});

test('queued slider values respect a range tightened before the frame flush', async () => {
  let maximum = 12;
  const h = await makeStrip({
    parameterRanges: () => [{name: 'sample.pattern-freq', min: 1, max: maximum}],
  });
  const slider = controlIn(rowFor(h, 'sample', 'sample.pattern-freq'));
  slider.value = '10';
  slider.dispatch('input');
  maximum = 6;
  h.strip.syncParameterValues({});
  runFrame();
  assert.deepEqual(h.edits, [['sample.pattern-freq', 6]]);
  assert.equal(Number(slider.value), 6);
});

test('live limits stay inside the document-authored numeric domain', async () => {
  const h = await makeStrip({
    parameterRanges: () => [{name: 'sample.pattern-freq', min: -1e6, max: 1e6}],
  });
  const domain = h.store.parameterDeclarations().find((p) => p.id === 'sample.pattern-freq').domain;
  const slider = controlIn(rowFor(h, 'sample', 'sample.pattern-freq'));
  assert.equal(Number(slider.min), domain.minimum);
  assert.equal(Number(slider.max), domain.maximum);
});

test('slider input coalesces to the latest value in each frame', async () => {
  const h = await makeStrip();
  chipByLabel(h, 'sample').dispatch('click');
  const row = rowFor(h, 'sample', 'sample.pattern-freq');
  const slider = controlIn(row);

  for (const value of ['2', '3', '4']) {
    slider.value = value;
    slider.dispatch('input');
  }
  assert.equal(row.querySelector('.chain-param-value').value, '4');
  assert.deepEqual(h.edits, []);
  runFrame();
  assert.deepEqual(h.edits, [['sample.pattern-freq', 4]]);

  slider.value = '5';
  slider.dispatch('input');
  h.strip.destroy();
  runFrame();
  assert.deepEqual(h.edits, [['sample.pattern-freq', 4]]);
});

test('a numeric value can be typed directly and stays within its domain', async () => {
  const h = await makeStrip();
  const row = rowFor(h, 'sample', 'sample.pattern-freq');
  const slider = controlIn(row);
  const value = row.querySelector('.chain-param-value');

  value.value = '5.5';
  value.dispatch('change');
  assert.equal(slider.value, '5.5');
  assert.equal(value.value, '5.5');
  assert.deepEqual(h.edits, [['sample.pattern-freq', 5.5]]);

  value.value = '100';
  value.dispatch('change');
  assert.equal(Number(slider.value), Number(slider.max));
  assert.equal(Number(value.value), Number(slider.max));
  assert.deepEqual(h.edits.at(-1), ['sample.pattern-freq', Number(slider.max)]);
});

test('the numeric readout reads back as the binary32 it shows', async () => {
  const h = await makeStrip();
  const row = rowFor(h, 'sample', 'sample.pattern-freq');
  const slider = controlIn(row);
  const value = row.querySelector('.chain-param-value');

  // The engine stores binary32, so the readout a slider drag leaves behind is
  // what a later arrow-key nudge or re-entry is computed from.
  for (const authored of [3.14159274, 0.100000001, 1 / 3, 0.123456791, 17.8000031]) {
    const stored = Math.fround(authored);
    slider.value = String(stored);
    slider.dispatch('input');
    assert.equal(Math.fround(Number(value.value)), stored,
      `${value.value} must read back as ${stored}`);
  }

  // A value a shorter decimal already names keeps the shorter spelling.
  slider.value = '3.5';
  slider.dispatch('input');
  assert.equal(value.value, '3.5');
});

test('the inline controls keep their own keys', async () => {
  const h = await makeStrip();
  chipByLabel(h, 'camera').dispatch('click');
  const slider = controlIn(rowFor(h, 'camera', 'camera.wander'));

  const right = slider.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(right.defaultPrevented, false,
    'a slider’s own arrow keys are not the strip’s chip roving');
  slider.dispatch('keydown', { key: 'Delete' });
  assert.deepEqual(labels(h),
    ['camera', 'lens', 'project', 'warp2', 'sample', 'colorize', 'modulation']);
});

test('the readout carries no step grid and nudges by arrow key', async () => {
  const h = await makeStrip();
  const row = rowFor(h, 'sample', 'sample.pattern-freq');
  const slider = controlIn(row);
  const value = row.querySelector('.chain-param-value');
  const declared = declarationsFor(h, 'sample')
    .find((parameter) => parameter.id === 'sample.pattern-freq');
  const nudge = (declared.domain.maximum - declared.domain.minimum) / 1000;

  assert.equal(value.step, 'any',
    'a grid based at min would report stepMismatch on the stored value');

  const before = Number(value.value);
  assert.equal(value.dispatch('keydown', { key: 'ArrowUp' }).defaultPrevented, true);
  assert.equal(Math.fround(Number(value.value)), Math.fround(before + nudge));
  assert.equal(Math.fround(Number(slider.value)), Math.fround(before + nudge));
  assert.equal(h.edits.at(-1)[0], 'sample.pattern-freq');
  assert.equal(Math.fround(h.edits.at(-1)[1]), Math.fround(before + nudge));

  assert.equal(value.dispatch('keydown', { key: 'ArrowDown' }).defaultPrevented, true);
  assert.equal(Math.fround(Number(value.value)), Math.fround(before));

  const editsBefore = h.edits.length;
  const commitsBefore = h.commits.length;
  value.value = '5.5';
  assert.equal(value.dispatch('keydown', { key: 'Enter' }).defaultPrevented, false);
  assert.equal(value.value, '5.5', 'other keys are left to the input');
  assert.equal(h.edits.length, editsBefore);
  assert.equal(h.commits.length, commitsBefore);
});

// A browser's number input reports content it cannot parse as the empty
// string, which is what the listener sees when an author types letters.
test('an unparsable numeric entry restores the stored value', async () => {
  const h = await makeStrip();
  const row = rowFor(h, 'sample', 'sample.pattern-freq');
  const slider = controlIn(row);
  const value = row.querySelector('.chain-param-value');
  const authored = value.value;
  const position = slider.value;

  value.value = '';
  value.dispatch('change');

  assert.equal(value.value, authored);
  assert.equal(slider.value, position);
  assert.deepEqual(h.edits, []);
});

test('the modulation stage omits a group title that repeats its name', async () => {
  const h = await makeStrip();
  const modulation = chipByLabel(h, 'modulation');
  assert.equal(modulation.querySelector('.chain-chip-name').textContent, 'Modulation');
  assert.ok(modulation.querySelectorAll('.chain-param-group-title').every((node) => node.textContent !== 'Modulation'));
});

test('an enum renders its declared values and edits by option id', async () => {
  const source = structuredClone(BASE.document);
  const options = source.descriptor.parameters
    .find((parameter) => parameter.id === 'lens.symmetry').domain.values;
  const [authored, chosen] = options.slice(-2);
  source.preset_bank.presets[0].values['lens.symmetry'] = authored;
  const h = await makeStrip({ source });
  chipByLabel(h, 'lens').dispatch('click');
  const select = controlIn(rowFor(h, 'lens', 'lens.symmetry'));

  assert.equal(select.tagName, 'SELECT');
  assert.deepEqual(select.options.map((option) => option.value), options);
  assert.equal(select.value, authored, 'the preset’s value is selected');

  select.value = chosen;
  select.dispatch('change');

  assert.deepEqual(h.edits, [['lens.symmetry', chosen]],
    'the document stores the option id, never an index');
});

test('fragment read options follow the preceding source output', async () => {
  for (const [operator, curve, region] of [
    ['sample.spherical-tiling.v1', 'edges', 'faces'],
    ['sample.spherical-cells.v1', 'borders', 'cells'],
    ['sample.spherical-truchet.v1', 'ribbons', 'regions'],
    ['sample.spherical-knotwork.v1', 'ribbons', 'cell-glow'],
  ]) {
    const source = scratchChainDocument(CATALOG, [
      { label: 'shape', operator },
      { label: 'coordinate', operator: 'field.transfer.fragment-coordinate.v1' },
      { label: 'color', operator: 'colorize.generated-palette.v4' },
    ]);
    source.preset_bank.presets[0].values['shape.output'] = curve;
    const h = await makeStrip({ source });
    const read = controlIn(rowFor(h, 'coordinate', 'coordinate.read'));
    const check = (expected) => {
      assert.deepEqual(read.options.filter(option => !option.hidden).map(option => option.value), expected, operator);
      for (const option of read.options) assert.equal(option.disabled, option.hidden);
    };
    check(['identity', 'progress', 'segment']);
    h.strip.syncParameterValues({'shape.output': region});
    check(['identity', 'depth']);
    h.strip.syncParameterValues({'shape.output': curve});
    check(['identity', 'progress', 'segment']);
  }
});

function knotworkStrip() {
  const source = scratchChainDocument(CATALOG, [
    { label: 'knot', operator: 'sample.spherical-knotwork.v1' },
    { label: 'coordinate', operator: 'field.transfer.fragment-coordinate.v1' },
    { label: 'color', operator: 'colorize.generated-palette.v4' },
  ]);
  source.preset_bank.presets[0].values['coordinate.read'] = 'progress';
  return makeStrip({ source, writeThrough: true });
}

for (const release of ['pointerup', 'pointercancel', 'blur']) {
  test(`a slider returned to its initial value commits once on ${release} without change`, async () => {
    const h = await knotworkStrip();
    const slider = controlIn(rowFor(h, 'coordinate', 'coordinate.repeats'));
    const initial = slider.value;
    slider.value = '3';
    slider.dispatch('input');
    runFrame();
    slider.value = initial;
    slider.dispatch('input');
    slider.dispatch(release);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(h.edits, [['coordinate.repeats', 3], ['coordinate.repeats', Number(initial)]]);
    assert.deepEqual(h.commits, [2]);
  });
}

test('slider change commits before the pointer release fallback', async () => {
  const h = await knotworkStrip();
  const slider = controlIn(rowFor(h, 'coordinate', 'coordinate.repeats'));
  slider.value = '3';
  slider.dispatch('input');
  slider.dispatch('pointerup');
  assert.deepEqual(h.commits, []);
  slider.dispatch('change');
  assert.deepEqual(h.commits, [1]);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(h.commits, [1]);
});

test('destroy drops a pending slider release', async () => {
  const h = await knotworkStrip();
  const slider = controlIn(rowFor(h, 'coordinate', 'coordinate.repeats'));
  slider.value = '3';
  slider.dispatch('input');
  slider.dispatch('pointerup');
  h.strip.destroy();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(h.commits, []);
  assert.deepEqual(h.edits, []);
});

test('fragment coordinate repeats use whole bands on the slider and keyboard', async () => {
  const h = await knotworkStrip();
  const row = rowFor(h, 'coordinate', 'coordinate.repeats');
  const slider = controlIn(row);
  assert.equal(slider.step, '1');
  row.querySelector('.chain-param-value').dispatch('keydown', { key: 'ArrowUp' });
  assert.equal(Number(slider.value), 2);
  assert.equal(h.store.document().preset_bank.presets[0].values['coordinate.repeats'], 2);
});

test('color mapping repeats snap to whole numbers on periodic fragment coordinates and stay continuous otherwise', async () => {
  const h = await knotworkStrip();
  const row = rowFor(h, 'color', 'color.mapping-frequency');
  const slider = controlIn(row);
  const readout = row.querySelector('.chain-param-value');
  const { minimum, maximum } = h.store.parameterDeclarations()
    .find(({ id }) => id === 'color.mapping-frequency').domain;

  assert.equal(slider.step, '1');
  assert.equal(slider.min, '1');
  assert.equal(slider.max, String(Math.floor(maximum)));
  assert.equal(readout.min, '1');
  readout.dispatch('keydown', { key: 'ArrowUp' });
  assert.equal(Number(slider.value), 2);
  assert.equal(h.store.document().preset_bank.presets[0].values['color.mapping-frequency'], 2);

  readout.value = '0.3';
  readout.dispatch('change');
  assert.equal(h.store.document().preset_bank.presets[0].values['color.mapping-frequency'], 1);

  const readSelect = controlIn(rowFor(h, 'coordinate', 'coordinate.read'));
  readSelect.value = 'identity';
  readSelect.dispatch('change');
  assert.equal(slider.step, 'any');
  assert.equal(Number(slider.min), Math.log2(minimum));
  assert.equal(readout.min, String(minimum));

  readout.value = '0.5';
  readout.dispatch('change');
  assert.equal(h.store.document().preset_bank.presets[0].values['color.mapping-frequency'], 0.5);
});

test('Knotwork hides Border while Fragment Coordinate replaces its field value', async () => {
  const h = await knotworkStrip();
  const border = () => rowFor(h, 'knot', 'knot.border');
  const toggle = () => chipByLabel(h, 'coordinate').querySelector('.chain-chip-bypass').dispatch('click');
  assert.equal(border().hidden, true);
  toggle();
  assert.equal(border().hidden, false);
  toggle();
  assert.equal(border().hidden, true);
});

test('Knotwork ports filter only redundant motifs and preserve a stored Nested Rosette', async () => {
  const source = scratchChainDocument(CATALOG, [
    { label: 'knot', operator: 'sample.spherical-knotwork.v1' },
    { label: 'color', operator: 'colorize.generated-palette.v4' },
  ]);
  const h = await makeStrip({source, writeThrough: true});
  const row = rowFor(h, 'knot', 'knot.motif');
  const motif = controlIn(row);
  const ports = controlIn(rowFor(h, 'knot', 'knot.ports'));
  const nested = motif.options.find((option) => option.value === 'nested-rosette');
  const stored = () => h.store.document().preset_bank.presets[0].values['knot.motif'];
  const choose = (select, value) => {
    select.value = value;
    select.dispatch('change');
  };

  assert.equal(row.hidden, false);
  const available = () => motif.options.filter(option => !option.hidden).map(option => option.value);
  assert.ok(available().includes('ringed-star'));
  assert.ok(available().includes('guilloche'));
  assert.ok(!available().includes('framed-rosette'));
  choose(motif, 'guilloche');
  assert.equal(stored(), 'guilloche');
  choose(ports, 'four');
  assert.equal(row.hidden, false);
  assert.equal(nested.hidden, true);
  assert.equal(nested.disabled, true);

  choose(ports, 'six');
  assert.equal(nested.hidden, false);
  assert.equal(nested.disabled, false);
  choose(motif, 'nested-rosette');
  choose(ports, 'four');
  assert.equal(motif.value, 'framed-rosette');
  assert.equal(stored(), 'nested-rosette');

  const edits = h.edits.length;
  choose(motif, 'nested-rosette');
  assert.equal(h.edits.length, edits);
  assert.equal(motif.value, 'framed-rosette');

  choose(ports, 'two');
  assert.equal(row.hidden, false);
  assert.equal(motif.value, 'parallel');
  assert.equal(stored(), 'nested-rosette');
  choose(ports, 'six');
  assert.equal(row.hidden, false);
  assert.equal(motif.value, 'nested-rosette');

  choose(ports, 'four');
  choose(motif, 'parallel');
  choose(ports, 'six');
  assert.equal(motif.value, 'parallel');
  assert.equal(stored(), 'parallel');
});

test('Knotwork face choices follow the solid and survive hidden overrides', async () => {
  const source = scratchChainDocument(CATALOG, [
    { label: 'weave', operator: 'sample.spherical-knotwork.v1' },
    { label: 'color', operator: 'colorize.generated-palette.v4' },
  ]);
  const h = await makeStrip({source, writeThrough: true});
  const row = (field) => rowFor(h, 'weave', 'weave.' + field);
  const control = (field) => controlIn(row(field));
  const choose = (field, value) => {
    const select = control(field);
    assert.ok(select.options.some(option => option.value === value && !option.disabled), field);
    select.value = value;
    select.dispatch('change');
  };
  const groups = () => paramsOf(h, 'weave').querySelectorAll('.chain-param-group')
    .filter(group => !group.hidden).map(group => group.getAttribute('aria-label'));
  assert.deepEqual(groups(), ['Weave', 'Ornaments', 'Ribbon']);
  assert.equal(control('center').value, 'none');
  assert.equal(row('small-motif').hidden, true);
  choose('solid', 'truncated-icosahedron');
  assert.deepEqual(groups(), ['Weave', 'Face overrides', 'Ornaments', 'Ribbon']);
  assert.equal(row('small-motif').hidden, false);
  assert.equal(control('small-motif').getAttribute('aria-label'), '5-sided motif');
  assert.equal(row('middle-curve').hidden, true);
  choose('motif', 'lotus');
  choose('curve', 's-curve');
  choose('small-motif', 'triskele');
  choose('small-curve', 'spiral');
  choose('solid', 'rhombicosidodecahedron');
  assert.equal(row('middle-curve').hidden, false);
  assert.equal(control('small-motif').getAttribute('aria-label'), '3-sided motif');
  assert.equal(control('middle-curve').getAttribute('aria-label'), '4-sided curve');
  choose('middle-curve', 'serpentine');
  choose('ports', 'six');
  choose('middle-motif', 'nested-rosette');
  choose('ports', 'four');
  assert.equal(control('middle-motif').value, 'framed-rosette');
  choose('solid', 'cube');
  assert.equal(row('middle-motif').hidden, true);
  choose('ports', 'six');
  choose('solid', 'truncated-cuboctahedron');
  assert.equal(control('middle-curve').getAttribute('aria-label'), '6-sided curve');
  assert.equal(control('middle-motif').value, 'nested-rosette');
  assert.equal(control('small-curve').value, 'spiral');
  choose('small-curve', 'inherit');
  choose('center', 'flower');
  choose('vertex', 'medallion');
  choose('identity', 'topology');
  assert.equal(row('border').hidden, false);
  const border = control('border');
  border.value = '0.4';
  border.dispatch('input');
  border.dispatch('change');
  const stored = h.store.document().preset_bank.presets[0].values;
  assert.equal(stored['weave.small-curve'], 'inherit');
  assert.equal(stored['weave.middle-motif'], 'nested-rosette');
  assert.equal(stored['weave.identity'], 'topology');
  assert.ok(Math.abs(stored['weave.border'] - 0.4) < 1e-6);
});

test('enum admission metadata updates allowed choices at float32 integer boundaries', async () => {
  const source = structuredClone(BASE.document);
  source.preset_bank.presets[0].values['lens.symmetry'] = 'octahedral';
  let minimum = 2.0000001;
  let maximum = 5.0000001;
  const h = await makeStrip({source,
    parameterRanges: () => [{name: 'lens.symmetry', min: minimum, max: maximum}]});
  const select = controlIn(rowFor(h, 'lens', 'lens.symmetry'));
  assert.deepEqual(select.options.map((option) => option.disabled),
    select.options.map((_, index) => index < 2 || index > 5));
  assert.equal(select.value, 'octahedral');
  minimum = 1;
  maximum = 8;
  h.strip.syncParameterRows();
  assert.equal(controlIn(rowFor(h, 'lens', 'lens.symmetry')), select);
  assert.deepEqual(select.options.map((option) => option.disabled),
    select.options.map((_, index) => index < 1 || index > 8));
  assert.deepEqual(h.edits, []);
});

// A discrete control's change is a whole gesture.
test('a chosen option and an entered value each close the coalesced value run', async () => {
  const h = await makeStrip({ writeThrough: true });
  const stored = (id) => h.store.document().preset_bank.presets[0].values[id];

  for (const value of ['octahedral', 'tetrahedral']) {
    const select = controlIn(rowFor(h, 'lens', 'lens.symmetry'));
    select.value = value;
    select.dispatch('change');
  }
  assert.deepEqual(h.commits, [1, 2], 'each choice completes an edit');
  assert.equal(h.store.undo(), true);
  assert.equal(stored('lens.symmetry'), 'octahedral',
    'one Undo reverts one choice, not every choice since the strip was built');

  for (const value of ['5.5', '6']) {
    const readout = rowFor(h, 'sample', 'sample.pattern-freq')
      .querySelector('.chain-param-value');
    readout.value = value;
    readout.dispatch('change');
  }
  assert.deepEqual(h.commits, [1, 2, 3, 4]);
  assert.equal(h.store.undo(), true);
  assert.equal(stored('sample.pattern-freq'), 5.5,
    'one Undo reverts one entered value');
});

test('topology-gated controls hide and retain their values when revealed', async () => {
  const h = await makeStrip();
  bandFor(h, 'plane').querySelector('.chain-band-add').dispatch('click');
  paletteEntries(h).find((entry) => entry.dataset.operator === 'warp.wave-shear.v2')
    .dispatch('click');
  const label = h.store.chain()
    .find((entry) => entry.operator === 'warp.wave-shear.v2').label;
  chipByLabel(h, label).dispatch('click');

  const edge = rowFor(h, label, `${label}.edge-width`);
  const initial = controlIn(edge).value;
  assert.equal(edge.hidden, true,
    'the envelope gate opens on flat, which reads no edge width');
  assert.equal(edge.querySelector('.chain-param-note'), null);
  assert.equal(controlIn(edge).getAttribute('aria-describedby'), null);
  assert.equal(controlIn(edge).disabled, false);
  assert.equal(rowFor(h, label, `${label}.strength`).dataset.deactivated, undefined);

  const envelope = controlIn(rowFor(h, label, `${label}.envelope`));
  envelope.value = 'edge-fade';
  envelope.dispatch('change');

  assert.equal(edge.hidden, false);
  assert.equal(controlIn(edge).value, initial);
  assert.equal(edge.querySelector('.chain-param-note'), null);
  assert.equal(controlIn(edge).getAttribute('aria-describedby'), null);

  controlIn(edge).value = '0.4';
  controlIn(edge).dispatch('input');
  runFrame();
  assert.deepEqual(h.edits.at(-1), [`${label}.edge-width`, 0.4]);
});

test('the inline controls read the named preset', async () => {
  const source = withPreset(structuredClone(BASE.document), 'alt',
    { 'colorize.mapping-frequency': 2 });
  assert.notEqual(source.preset_bank.presets[0].values['colorize.mapping-frequency'], 2);
  const h = await makeStrip({ source, presetId: 'alt' });
  chipByLabel(h, 'colorize').dispatch('click');

  assert.equal(Number(rowFor(h, 'colorize', 'colorize.mapping-frequency').querySelector('.chain-param-value')
    .value), 2, 'the second preset’s value, not the first’s');
});

test('without a named preset the inline controls read the first in the generated order', async () => {
  const source = withPreset(structuredClone(BASE.document), 'alt',
    { 'colorize.mapping-frequency': 2 });
  const h = await makeStrip({ source });
  assert.equal(h.store.movePreset('alt', 0).ok, true);
  h.strip.render();
  chipByLabel(h, 'colorize').dispatch('click');

  assert.equal(Number(rowFor(h, 'colorize', 'colorize.mapping-frequency').querySelector('.chain-param-value')
    .value), 2);
});
