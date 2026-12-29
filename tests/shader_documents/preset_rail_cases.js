import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PRESET_EASINGS, polarControl} from '../../generated/shader/shader_workbench.mjs';
import {createGlobalKeydownHandler} from '../../src/app/app_controls.js';
import {FPS} from '../../src/renderer/frame_constants.js';
import {scratchChainDocument} from '../../src/workbench/shader/chain_document_store.js';
import {CHAIN_STUDY, ENGINE_CATALOG, PROMOTED, SCRATCH, STUDY_PATTERN_CATALOG, displayedParameter, editorWorkbench, handlerOf, interceptDepartureParameters, linkState,
  paramControl, paramRow, promotedDocument, singlePatternCatalog, stageEditor, stripBand, undo} from '../helpers/shader_document_harness.js';
import {ParamSetResult} from '../helpers/fake_engine.js';
import {fakeElement} from '../helpers/fake_dom.js';
import {withPreset} from '../helpers/chain_study.js';
import {byLabel, transitionStudy} from './fixture.js';

const click = (root, label) => byLabel(root, 'button', label).dispatch('click');
const tiles = (rail) => rail.querySelectorAll('.shader-preset-tile');
const selected = (rail) => tiles(rail).find((tile) => tile.children[0].getAttribute('aria-pressed') === 'true');
const time = (root, kind) => root.querySelectorAll('input').find((input) => input.dataset.railFocus === kind);
const numericInput = (element, value) => {
  element.value = String(value);
  element.valueAsNumber = value;
  element.dispatch('change');
};

test('Escape restores the dwell and its width before dropping focus', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const tile = selected(rail);
  const field = time(tile, 'dwell');
  const {value} = field;
  const width = field.style.width;
  field.focus();
  assert.equal(globalThis.document.activeElement, field);
  field.value = '12345.0625';
  field.dispatch('input');
  assert.notEqual(field.style.width, width);
  field.dispatch('keydown', {key: 'Escape'});
  assert.equal(field.value, value);
  assert.equal(field.style.width, width);
  assert.equal(globalThis.document.activeElement, globalThis.document.body);
  numericInput(field, Number(field.value));
  const state = await linkState(harness);
  assert.equal(state.document.preset_bank.choreography.dwell[tile.dataset.preset], Number(value) * FPS);
});

test('Escape cancels a segue edit and both Escape and Enter drop focus', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const segue = byLabel(selected(rail), 'select', 'Segue');
  segue.value = 'CRUMBLE';
  segue.dispatch('change');
  const before = await linkState(harness);
  const field = byLabel(selected(rail), 'input', 'Noise');
  const {value} = field;
  field.focus();
  field.value = '0.37';
  field.dispatch('keydown', {key: 'Escape'});
  assert.equal(field.value, value);
  assert.equal(globalThis.document.activeElement, globalThis.document.body);
  numericInput(field, Number(field.value));
  assert.deepEqual((await linkState(harness)).document.preset_bank.edges, before.document.preset_bank.edges);

  field.focus();
  field.dispatch('keydown', {key: 'Enter'});
  assert.equal(globalThis.document.activeElement, globalThis.document.body);
});

test('Enter drops focus from a dwell field', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const field = time(selected(rail), 'dwell');
  field.focus();
  assert.equal(globalThis.document.activeElement, field);
  field.dispatch('keydown', {key: 'Enter'});
  assert.equal(globalThis.document.activeElement, globalThis.document.body);
});

test('Tab after a numeric rail edit focuses the neighbouring control', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const editAndTab = (field, value, shiftKey = false) => {
    const blur = field.blur.bind(field);
    field.blur = () => {
      blur();
      field.dispatch('change');
    };
    field.focus();
    field.value = String(value);
    field.valueAsNumber = value;
    assert.equal(field.dispatch('keydown', {key: 'Tab', shiftKey}).defaultPrevented, true);
  };

  editAndTab(time(selected(rail), 'dwell'), 40);
  assert.equal(globalThis.document.activeElement, byLabel(selected(rail), 'input', 'Freeze outgoing'));

  editAndTab(time(selected(rail), 'duration'), 4, true);
  assert.equal(globalThis.document.activeElement, byLabel(selected(rail), 'select', 'Segue'));

  const segue = byLabel(selected(rail), 'select', 'Segue');
  segue.value = 'CRUMBLE';
  segue.dispatch('change');
  editAndTab(byLabel(selected(rail), 'input', 'Noise'), 0.37);
  assert.equal(globalThis.document.activeElement, selected(rail).querySelector('.preset-delete'));
});

test('a dwell commit preserves the pressed preset until its click', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const first = tiles(rail)[0];
  const target = first.children[0];
  rail.dispatch('pointerdown', {target, pointerId: 1, isPrimary: true});
  numericInput(time(selected(rail), 'dwell'), 40);
  assert.ok(tiles(rail)[0] === first);
  /** @type {*} */ (globalThis.document).dispatch('pointerup', {pointerId: 1});
  assert.ok(tiles(rail)[0] === first);
  target.dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(selected(rail).dataset.preset, first.dataset.preset);
});

test('preset drag scrolls by elapsed time and stops on cancellation', async (t) => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const track = rail.querySelector('.shader-preset-track');
  Object.assign(track, {offsetWidth: 420, offsetHeight: 60});
  const origin = selected(rail).children[0];
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const pointer = {pointerId: 2, isPrimary: true, button: 0, clientX: 215, clientY: 10};
  origin.dispatch('pointerdown', pointer);
  origin.dispatch('pointermove', {...pointer, clientY: 59});
  assert.equal(track.scrollTop, 0);
  for (let i = 0; i < 5; i++) {
    now += 10;
    harness.animationFrames.flush();
  }
  const first = track.scrollTop;
  assert.ok(first > 0);
  for (let i = 0; i < 2; i++) {
    now += 25;
    harness.animationFrames.flush();
  }
  const beforeCancel = track.scrollTop;
  const second = beforeCancel - first;
  assert.ok(second > 0 && Math.abs(second - first) <= 1);
  origin.dispatch('pointercancel', pointer);
  now += 50;
  harness.animationFrames.flush();
  assert.equal(track.scrollTop, beforeCancel);
});

test('Next stays available without a segue while the scrubber stays disabled', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  document.preset_bank.edges = [];
  document.preset_bank.absent_edge_fallback.manual = 'SNAP';
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  assert.equal(byLabel(rail, 'button', 'Next').disabled, false);
  assert.equal(byLabel(rail, 'input', 'Transition frame').disabled, true);
  click(rail, 'Next');
  assert.equal(selected(rail).dataset.preset, document.preset_bank.choreography.generated_order[1]);
});

test('the preset rail copies the active preset and edits it independently', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  assert.equal(tiles(rail).length, 1);
  assert.equal(byLabel(rail, 'button', 'Next').disabled, true);
  const first = selected(rail).dataset.preset;
  stageEditor(harness, 'sample')('sample.pattern-freq', 3);
  numericInput(time(selected(rail), 'dwell'), 40);

  click(rail, 'Add preset');
  const second = selected(rail).dataset.preset;
  assert.notEqual(second, first);
  let {document} = await linkState(harness);
  const original = document.preset_bank.presets.find((preset) => preset.preset_id === first);
  const copy = document.preset_bank.presets.find((preset) => preset.preset_id === second);
  assert.equal(original.values['sample.pattern-freq'], 3);
  assert.deepEqual(copy.values, original.values);
  assert.deepEqual(document.preset_bank.choreography.dwell, {[first]: 40 * FPS, [second]: 40 * FPS});
  assert.deepEqual(rail.querySelectorAll('.shader-preset-edge').map((edge) =>
    [edge.dataset.from, edge.dataset.to]), [[first, second], [second, first]]);
  assert.equal(selected(rail).children[0].textContent, '2');

  stageEditor(harness, 'sample')('sample.pattern-freq', 7);
  click(rail, 'Show timings in frames');
  numericInput(time(selected(rail), 'dwell'), 720);
  ({document} = await linkState(harness));
  assert.deepEqual(document.preset_bank.presets.map(({values}) => values['sample.pattern-freq']), [3, 7]);
  assert.deepEqual(document.preset_bank.choreography.dwell, {[first]: 40 * FPS, [second]: 720});

  const outgoing = () => rail.querySelectorAll('.shader-preset-edge').find((edge) => edge.dataset.from === second);
  numericInput(time(outgoing(), 'duration'), 45);
  const easing = byLabel(outgoing(), 'select', 'Easing');
  easing.value = 'LINEAR';
  easing.dispatch('change');
  ({document} = await linkState(harness));
  assert.deepEqual(document.preset_bank.edges.find((edge) => edge.from === second),
    {from: second, to: first, duration: 45, easing: 'LINEAR', path_policy: 'parallel'});

  const origin = selected(rail).children[0];
  const track = rail.querySelector('.shader-preset-track');
  Object.assign(track, {offsetWidth: 420, offsetHeight: 60});
  tiles(rail).forEach((tile, index) => Object.assign(tile, {offsetLeft: 210 * index, offsetWidth: 200, offsetHeight: 55}));
  const pointer = {pointerId: 2, isPrimary: true, button: 0, clientX: 215, clientY: 10};
  origin.dispatch('pointerdown', pointer);
  origin.dispatch('pointermove', {...pointer, clientX: 10});
  assert.ok(tiles(rail)[0].classList.contains('preset-before'));
  origin.dispatch('pointerup', {...pointer, clientX: 10});
  assert.deepEqual(tiles(rail).map((tile) => tile.dataset.preset), [second, first]);

  click(selected(rail), 'Delete Preset 1');
  assert.equal(tiles(rail).length, 1);
  undo(harness);
  assert.deepEqual(tiles(rail).map((tile) => tile.dataset.preset), [second, first]);
  ({document} = await linkState(harness));
  assert.deepEqual(document.preset_bank.edges.find((edge) => edge.from === second),
    {from: second, to: first, duration: 45, easing: 'LINEAR', path_policy: 'parallel'});
});

test('clicking the card background selects its preset and editing controls leaves selection alone', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const [first, second] = tiles(rail);
  const edge = first.querySelector('.shader-preset-edge');
  byLabel(edge, 'select', 'Segue').dispatch('click');
  time(first, 'dwell').dispatch('click');
  byLabel(edge, 'input', 'Freeze outgoing').parentElement.dispatch('click');
  assert.equal(selected(rail).dataset.preset, second.dataset.preset);
  first.dispatch('click');
  assert.equal(selected(rail).dataset.preset, first.dataset.preset);
  tiles(rail)[1].querySelector('.shader-preset-edge').dispatch('click');
  assert.equal(selected(rail).dataset.preset, second.dataset.preset);
});

test('Add preset appends a copy of the active preset and selects it', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  stageEditor(harness, 'sample')('sample.pattern-freq', 3);
  click(rail, 'Add preset');
  stageEditor(harness, 'sample')('sample.pattern-freq', 7);
  const first = tiles(rail)[0];
  const [firstId, secondId] = tiles(rail).map((tile) => tile.dataset.preset);
  first.children[0].dispatch('click');
  click(rail, 'Add preset');
  const copy = selected(rail).dataset.preset;
  assert.notEqual(copy, firstId);
  const {document, preset} = await linkState(harness);
  assert.equal(preset, copy);
  assert.deepEqual(document.preset_bank.choreography.generated_order, [firstId, secondId, copy]);
  assert.deepEqual(document.preset_bank.presets.map(({values}) => values['sample.pattern-freq']), [3, 7, 3]);
  assert.ok(document.preset_bank.edges.some(({from, to}) => from === firstId && to === secondId));
});

test('a backward step without an edge displays the destination preset values', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const target = selected(rail).dataset.preset;
  stageEditor(harness, 'sample')('sample.pattern-freq', 3);
  click(rail, 'Add preset');
  stageEditor(harness, 'sample')('sample.pattern-freq', 7);
  assert.equal(harness.controller.movePreset(-1), true);
  assert.equal(selected(rail).dataset.preset, target);
  assert.equal(Number(displayedParameter(harness, 'sample', 'sample.pattern-freq')), 3);
});

test('a snap replaces a refused link only when the preset changes', async () => {
  let releases = 0;
  const harness = await editorWorkbench({source: null, withPresetRail: true,
    onOriginalLinkReleased: () => { releases++; }});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const target = selected(rail).dataset.preset;
  click(rail, 'Add preset');
  harness.win.location.hash = '#shader=invalid';
  await handlerOf(harness.win, 'hashchange')();
  click(rail, 'Play');
  click(rail, 'Stop');
  assert.equal(harness.controller.preservesOriginalLink(), true);
  assert.equal(harness.controller.movePreset(-1), true);
  assert.equal(harness.controller.preservesOriginalLink(), false);
  assert.equal(releases, 1);
  assert.equal((await linkState(harness)).preset, target);
});

test('the rail offers Play when held and Pause during playback', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const control = byLabel(rail, 'button', 'Play');
  assert.equal(control.dataset.playing, 'false');

  click(rail, 'Play');
  assert.equal(byLabel(rail, 'button', 'Pause'), control);
  assert.equal(control.title, 'Pause');
  assert.equal(control.dataset.playing, 'true');

  click(rail, 'Pause');
  assert.equal(byLabel(rail, 'button', 'Play'), control);
  assert.equal(control.title, 'Play');
  assert.equal(control.dataset.playing, 'false');

  click(rail, 'Play');
  click(rail, 'Stop');
  assert.equal(byLabel(rail, 'button', 'Play'), control);
  assert.equal(control.dataset.playing, 'false');
});

test('shader links save the user pause setting during a compiled rail hold', async () => {
  const harness = await editorWorkbench({patternCatalog: STUDY_PATTERN_CATALOG, withPresetRail: true});
  harness.elements.get('shader-parity-toggle').dispatch('click');
  const rail = harness.elements.get('shader-preset-rail');
  const enginePause = harness.elements.get('shader-animation-toggle');
  for (const paused of [false, true]) {
    if (harness.animationsPaused() !== paused) enginePause.dispatch('click');
    click(rail, 'Play');
    click(rail, 'Pause');
    assert.equal(harness.animationsPaused(), true);
    assert.equal((await linkState(harness)).paused, paused);
    enginePause.dispatch('click');
    assert.equal((await linkState(harness)).paused, false);
    click(rail, 'Stop');
  }
});

test('a paused compiled dwell holds the engine and restores the latest user pause setting', async () => {
  const harness = await editorWorkbench({patternCatalog: STUDY_PATTERN_CATALOG, withPresetRail: true});
  const parity = harness.elements.get('shader-parity-toggle');
  parity.dispatch('click');
  assert.equal(parity.getAttribute('aria-pressed'), 'true');
  const rail = harness.elements.get('shader-preset-rail');
  const enginePause = harness.elements.get('shader-animation-toggle');

  for (const originallyPaused of [false, true]) {
    if (harness.animationsPaused() !== originallyPaused) enginePause.dispatch('click');
    click(rail, 'Play');
    assert.equal(harness.animationsPaused(), originallyPaused);
    click(rail, 'Pause');
    assert.equal(harness.animationsPaused(), true);
    click(rail, 'Play');
    assert.equal(harness.animationsPaused(), originallyPaused);
    click(rail, 'Stop');
    assert.equal(harness.animationsPaused(), originallyPaused);

    click(rail, 'Play');
    click(rail, 'Pause');
    enginePause.dispatch('click');
    if (!originallyPaused) enginePause.dispatch('click');
    assert.equal(harness.animationsPaused(), !originallyPaused);
    click(rail, 'Play');
    assert.equal(harness.animationsPaused(), !originallyPaused);
    click(rail, 'Stop');
    assert.equal(harness.animationsPaused(), !originallyPaused);
  }
});

async function compiledCircle() {
  const source = JSON.parse(CHAIN_STUDY);
  const [from, to] = source.preset_bank.choreography.generated_order;
  source.preset_bank.edges = [{from, to, segue: 'CIRCLE', duration: 12, easing: 'LINEAR',
    path_policy: 'parallel', freeze_outgoing: false, antialias: 8}];
  const content = JSON.stringify(source);
  const harness = await editorWorkbench({source: content, patternCatalog: STUDY_PATTERN_CATALOG,
    sourceFiles: {'chain_study.shader.json': content}, withPresetRail: true});
  const parity = harness.elements.get('shader-parity-toggle');
  parity.dispatch('click');
  assert.equal(parity.getAttribute('aria-pressed'), 'true');
  const rail = harness.elements.get('shader-preset-rail');
  const pause = harness.elements.get('shader-animation-toggle');
  return {harness, rail, pause, to, duration: source.preset_bank.edges[0].duration};
}

test('compiled playback restores Pause Presets after adopting the destination', async () => {
  const {harness, rail, pause, to, duration} = await compiledCircle();
  pause.dispatch('click');
  click(rail, 'Next');
  const tick = harness.controller.stepPreview;
  tick();
  tick();
  assert.equal(harness.animationsPaused(), false);
  assert.equal((await linkState(harness)).paused, true);
  for (let frame = 1; frame <= duration; ++frame) tick();
  assert.equal(selected(rail).dataset.preset, to);
  assert.equal(harness.animationsPaused(), true);
  assert.equal(pause.getAttribute('aria-pressed'), 'true');
  assert.equal((await linkState(harness)).paused, true);
});

test('Pause Presets leaves a playing or paused compiled edge under rail control', async () => {
  const {harness, rail, pause} = await compiledCircle();
  click(rail, 'Next');
  harness.controller.stepPreview();
  harness.controller.stepPreview();
  pause.dispatch('click');
  assert.equal(harness.animationsPaused(), false);
  assert.equal(pause.getAttribute('aria-pressed'), 'true');
  assert.equal((await linkState(harness)).paused, true);
  click(rail, 'Pause');
  pause.dispatch('click');
  assert.equal(harness.animationsPaused(), true);
  assert.equal(pause.getAttribute('aria-pressed'), 'false');
  assert.equal((await linkState(harness)).paused, false);
  click(rail, 'Play');
  assert.equal(harness.animationsPaused(), false);
  pause.dispatch('click');
  click(rail, 'Stop');
  assert.equal(harness.animationsPaused(), true);
});

test('scrubbing a compiled circle edge replays engine draws and stays compiled', async () => {
  const {harness, rail, pause} = await compiledCircle();
  const {starts} = harness.compiledEngine;
  const parity = harness.elements.get('shader-parity-toggle');
  const slider = byLabel(rail, 'input', 'Transition frame');
  const tick = harness.controller.stepPreview;
  const seek = (frame) => {
    slider.valueAsNumber = frame;
    slider.dispatch('input');
  };

  seek(3);
  tick();
  assert.equal(slider.value, '0');
  assert.deepEqual(starts, []);
  for (let i = 0; i < 4; i++) tick();
  assert.equal(slider.value, '3');
  assert.deepEqual(starts, [[0, 1]]);
  assert.equal(harness.animationsPaused(), true);
  assert.equal(pause.getAttribute('aria-pressed'), 'false');
  pause.dispatch('click');
  assert.equal(harness.animationsPaused(), true);
  assert.equal((await linkState(harness)).paused, true);

  seek(5);
  assert.equal(harness.animationsPaused(), false);
  for (let i = 0; i < 3; i++) tick();
  assert.equal(slider.value, '5');
  assert.equal(starts.length, 1);

  seek(1);
  for (let i = 0; i < 3; i++) tick();
  assert.equal(slider.value, '1');
  assert.deepEqual(starts, [[0, 1], [0, 1]]);
  assert.equal(parity.getAttribute('aria-pressed'), 'true');
  assert.notEqual(harness.selections.at(-1), 'shader-chain');
});

test('inactive cards edit dwell and duration in place across unit switches and undo', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const [from, active] = tiles(rail).map((tile) => tile.dataset.preset);
  const field = (kind) => time(tiles(rail)[0], kind);
  assert.equal(field('dwell').getAttribute('aria-label'), 'Hold for Preset 1 in seconds');
  numericInput(field('dwell'), 20);
  numericInput(field('duration'), 3.0625);
  assert.equal(selected(rail).dataset.preset, active);
  click(rail, 'Show timings in frames');
  assert.equal(field('dwell').value, String(20 * FPS));
  assert.equal(field('dwell').getAttribute('aria-label'), 'Hold for Preset 1 in frames');
  assert.equal(field('duration').value, '49');
  numericInput(field('duration'), 3.5);
  assert.equal(field('duration').value, '49');
  numericInput(field('duration'), 48);
  const {document, preset} = await linkState(harness);
  assert.equal(preset, active);
  assert.equal(document.preset_bank.choreography.dwell[from], 20 * FPS);
  assert.equal(document.preset_bank.edges.find((edge) => edge.from === from).duration, 48);
  click(rail, 'Show timings in seconds');
  assert.equal(field('duration').value, '3');
  undo(harness);
  assert.equal(field('duration').value, '3.0625');
});

test('the edge editor saves and previews each segue with its applicable settings', async () => {
  const {document, from, to} = transitionStudy({easing: 'EASE_IN_OUT_SIN'});
  const id = 'camera.wander';
  const frames = [];
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true,
    prepare(engine) {
      interceptDepartureParameters(engine, (_binding, writes, {opacity, height_scale: scale}) => {
        frames.push([writes.find(({name}) => name === id).value, opacity, scale]);
        return ParamSetResult.APPLIED;
      });
    }});
  const rail = harness.elements.get('shader-preset-rail');
  const edge = () => rail.querySelectorAll('.shader-preset-edge').find((edge) => edge.dataset.from === from);
  const selector = () => byLabel(edge(), 'select', 'Segue');
  const setSegue = (segue) => {
    const control = selector();
    control.value = segue;
    control.dispatch('change');
    assert.equal(selector().value, segue);
  };
  assert.equal(selector().value, 'LERP');
  const easing = () => byLabel(edge(), 'select', 'Easing');
  const changeEasing = (value) => {
    const control = easing();
    control.focus();
    control.value = value;
    control.dispatch('change');
    assert.ok(globalThis.document.activeElement === easing());
    assert.equal(easing().value, value);
  };
  assert.equal(edge().querySelectorAll('select').length, 2);
  assert.ok(easing().parentElement === edge());
  setSegue('COLLAPSE');
  changeEasing('LINEAR');
  assert.equal((await linkState(harness)).document.preset_bank.edges[0].segue, 'COLLAPSE');
  assert.equal(harness.controller.movePreset(1), true);
  for (let tick = 0; tick < 4; ++tick) {
    harness.controller.stepPreview();
    assert.equal(harness.controller.movePreset(1), true);
  }
  assert.deepEqual(frames, [[0, 1, 0.5], [0.5, 1, 0], [0.5, 1, 0.5], [0.5, 1, 1]]);
  click(rail, 'Stop');
  setSegue('FADE');
  assert.equal(easing().value, 'LINEAR');
  changeEasing('EASE_IN_OUT_SIN');
  assert.equal((await linkState(harness)).document.preset_bank.edges[0].easing, 'EASE_IN_OUT_SIN');
  const scrubber = byLabel(rail, 'input', 'Transition frame');
  scrubber.valueAsNumber = 3;
  scrubber.dispatch('input');
  harness.controller.stepPreview();
  const [value, opacity, scale] = frames.at(-1);
  assert.equal(value, 0.5);
  assert.ok(Math.abs(opacity - Math.SQRT1_2) < 1e-7);
  assert.equal(scale, 1);
  click(rail, 'Stop');
  setSegue('SNAP');
  assert.equal(time(edge(), 'duration'), undefined);
  assert.equal(easing(), undefined);
  assert.equal(scrubber.disabled, true);
  undo(harness);
  assert.equal(selector().value, 'FADE');
  setSegue('LERP');
  assert.equal(byLabel(edge(), 'select', 'Easing').value, 'EASE_IN_OUT_SIN');
  setSegue('SNAP');
  click(rail, 'Next');
  assert.equal(selected(rail).dataset.preset, to);
  assert.equal(harness.controller.movePreset(-1), true);
  assert.equal(selected(rail).dataset.preset, from);
  assert.equal(frames.length, 7);
});

test('polar and circle edges prime the source and replay motion through a seek', async () => {
  const source = JSON.parse(CHAIN_STUDY);
  const [from, to] = source.preset_bank.choreography.generated_order;
  source.preset_bank.edges = [{from, to, duration: 4, easing: 'EASE_IN_OUT_SIN', path_policy: 'parallel'}];
  const frames = [];
  const harness = await editorWorkbench({source: JSON.stringify(source), withPresetRail: true, prepare(engine) {
    interceptDepartureParameters(engine, (_binding, _writes, departure) => {
      frames.push(departure);
      return ParamSetResult.APPLIED;
    });
  }});
  const rail = harness.elements.get('shader-preset-rail');
  const outgoing = () => selected(rail).querySelector('.shader-preset-edge');
  const setSegue = (segue) => {
    const control = byLabel(outgoing(), 'select', 'Segue');
    control.value = segue;
    control.dispatch('change');
  };
  const toggle = () => byLabel(outgoing(), 'input', 'Freeze outgoing');
  const slider = byLabel(rail, 'input', 'Transition frame');
  const tick = () => harness.controller.stepPreview();
  const seek = (frame) => {
    frames.length = 0;
    slider.valueAsNumber = frame;
    slider.dispatch('input');
    tick();
    tick();
    assert.equal(frames.at(-1).hold, true);
  };
  assert.equal(toggle().checked, false);
  setSegue('CRUMBLE');
  click(rail, 'Show timings in frames');
  numericInput(time(outgoing(), 'duration'), 42);
  const menu = byLabel(outgoing(), 'select', 'Easing');
  assert.equal(menu.value, 'LINEAR');
  assert.deepEqual(menu.children.map((option) => option.value), PRESET_EASINGS);
  assert.equal(toggle().checked, true);
  assert.equal(slider.max, '42');
  const noise = byLabel(outgoing(), 'input', 'Noise');
  assert.equal(Number(noise.value), polarControl({segue: 'CRUMBLE'}));
  numericInput(noise, 0);
  click(rail, 'Next');
  for (let i = 0; i <= 23; i++) tick();
  assert.deepEqual(frames.map((frame) => frame.evaluation), Array.from({length: 24}, (_, i) => i));
  assert.deepEqual(frames[22], {from, to, segue: 'CRUMBLE', duration: 42, evaluation: 22,
    adopted: true, freeze_outgoing: true, noise: 0, easing: 'LINEAR', hold: false, opacity: 0, height_scale: 1});
  assert.equal(frames[23].opacity, 1);
  seek(23);
  assert.deepEqual(frames.map((frame) => frame.evaluation), [0, 22, 23]);
  seek(3);
  assert.deepEqual(frames.map((frame) => frame.evaluation), [0, 3]);
  click(rail, 'Stop');
  const easing = byLabel(outgoing(), 'select', 'Easing');
  easing.value = 'EASE_OUT_EXPO';
  easing.dispatch('change');
  setSegue('MELT');
  const viscosity = byLabel(outgoing(), 'input', 'Viscosity');
  assert.equal(Number(viscosity.value), polarControl({segue: 'MELT'}));
  numericInput(viscosity, 1);
  toggle().checked = false;
  toggle().dispatch('change');
  const {document} = await linkState(harness);
  const edge = document.preset_bank.edges.find((edge) => edge.from === from);
  assert.equal(edge.noise, undefined);
  assert.equal(edge.freeze_outgoing, false);
  assert.equal(edge.easing, 'EASE_OUT_EXPO');
  seek(4);
  assert.deepEqual(frames.map((frame) => frame.evaluation), [0, 1, 2, 3, 4]);
  assert.equal(frames[4].viscosity, 1);
  assert.equal(frames[4].easing, 'EASE_OUT_EXPO');
  assert.equal(frames[4].freeze_outgoing, false);
  seek(7);
  assert.deepEqual(frames.map((frame) => frame.evaluation), [5, 6, 7]);
  click(rail, 'Stop');
  setSegue('CIRCLE');
  const antialias = byLabel(outgoing(), 'input', 'Antialias width');
  assert.equal(Number(antialias.value), 0);
  assert.equal(antialias.max, '16');
  numericInput(antialias, 12.5);
  toggle().checked = true;
  toggle().dispatch('change');
  seek(3);
  assert.deepEqual(frames.map((frame) => frame.evaluation), [0, 1, 2, 3]);
  assert.equal(frames[3].segue, 'CIRCLE');
  assert.ok(frames.every((frame) => frame.antialias === 12.5));
  assert.equal(frames[3].freeze_outgoing, true);
  assert.equal(frames[3].easing, 'EASE_OUT_EXPO');
  click(rail, 'Stop');
  setSegue('SNAP');
  assert.equal(toggle(), undefined);
  assert.equal(byLabel(outgoing(), 'input', 'Antialias width'), undefined);
  const snap = (await linkState(harness)).document.preset_bank.edges.find((edge) => edge.from === from);
  assert.equal(Object.hasOwn(snap, 'freeze_outgoing'), false);
  assert.equal(Object.hasOwn(snap, 'viscosity'), false);
  assert.equal(Object.hasOwn(snap, 'antialias'), false);
});

test('shipped multi-preset patterns are promotable', async () => {
  const sourceFiles = Object.fromEntries(Object.values(PROMOTED).map((filename) =>
    [filename, JSON.stringify(promotedDocument(filename))]));
  const harness = await editorWorkbench({source: null, withPresetRail: true, sourceFiles,
    patternCatalog: JSON.stringify(promotedDocument('catalog.json'))});
  const rail = harness.elements.get('shader-preset-rail');
  for (const [filename, source] of Object.entries(sourceFiles)) {
    if (JSON.parse(source).preset_bank.presets.length < 2) continue;
    assert.equal(await harness.controller.loadSource(source), true, filename);
    const report = rail.querySelectorAll('summary').find((item) => item.dataset.railFocus === 'promotion-report');
    assert.equal(report.textContent, 'Promotable', filename);
  }
});

test('scratch Knotwork inherits topology and palette support without enabling compiled playback', async () => {
  const knotwork = promotedDocument('knotwork.shader.json');
  const chain = knotwork.descriptor.chain.map(({label, operator}) =>
    ({label: label === 'coordinate' ? 'transfer' : label, operator}));
  const scratch = scratchChainDocument(JSON.parse(ENGINE_CATALOG), chain);
  Object.assign(scratch.preset_bank.presets[0].values, {
    'colorize.phase-motion': 'continuous', 'transfer.read': 'segment', 'sample.center': 'auto',
    'sample.curve': 'gothic', 'sample.motif': 'counter-weave', 'sample.solid': 'snub-dodecahedron',
  });
  scratch.preset_bank.absent_edge_fallback.automatic = 'SNAP';
  withPreset(scratch, 'spiral', {
    'transfer.read': 'progress', 'sample.center': 'none', 'sample.curve': 'spiral',
    'sample.motif': 'triskele', 'sample.solid': 'truncated-cuboctahedron',
  });
  const harness = await editorWorkbench({
    source: JSON.stringify(scratch), withPresetRail: true,
    patternCatalog: singlePatternCatalog('knotwork', 'knotwork.shader.json', 'Knotwork'),
    sourceFiles: {'knotwork.shader.json': JSON.stringify(knotwork)},
  });
  const rail = harness.elements.get('shader-preset-rail');
  const report = () => rail.querySelectorAll('summary').find((item) => item.dataset.railFocus === 'promotion-report');
  assert.equal(report().textContent, 'Promotable');
  assert.equal(harness.elements.get('shader-parity-toggle').disabled, true);
  const {document} = await linkState(harness);
  assert.equal(document.effect_id, 'scratch');
  assert.equal(document.preset_bank.presets[0].values['colorize.phase-motion'], 'continuous');

  const other = scratchChainDocument(JSON.parse(ENGINE_CATALOG), chain.slice(1));
  other.preset_bank.presets[0].values['colorize.phase-motion'] = 'continuous';
  other.preset_bank.presets[0].values['sample.curve'] = 'lobed';
  other.preset_bank.absent_edge_fallback.automatic = 'SNAP';
  withPreset(other, 'changed', {'sample.curve': 'spiral'});
  assert.equal(await harness.controller.loadSource(other), true);
  assert.equal(report().textContent, 'Promotion issues');
  const strip = harness.elements.get('chain-strip');
  fakeElement('section', {connected: true}).appendChild(strip);
  const toggle = harness.elements.get('shader-toolbar').parentElement.querySelector('.shader-panel-toggle');
  toggle.dispatch('click');
  assert.equal(strip.hidden, true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  click(rail, 'Composed palettes require sine phase motion');
  assert.equal(strip.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(globalThis.document.activeElement === paramControl(harness, 'colorize', 'colorize.phase-motion'));
  assert.ok(byLabel(rail, 'button', 'Composed topology must be uniform: sample.curve'));
});

test('the promotion report stays open after a timing edit', async () => {
  const harness = await editorWorkbench({withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const report = rail.querySelector('details');
  report.open = true;
  numericInput(time(selected(rail), 'dwell'), 23);
  assert.ok(rail.querySelector('details') !== report);
  assert.equal(rail.querySelector('details').open, true);
});

test('promotion issues focus their edges and an off-rail edge can be selected', async () => {
  const document = withPreset(JSON.parse(CHAIN_STUDY), 'third-preset');
  const {choreography} = document.preset_bank;
  const [first, second] = choreography.generated_order;
  for (const id of choreography.generated_order) choreography.dwell[id] = 12;
  document.preset_bank.edges = [
    {from: first, to: second, duration: 20, easing: 'LINEAR', path_policy: 'parallel'},
    {from: second, to: first, duration: 7, easing: 'LINEAR', path_policy: 'parallel'},
  ];

  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const edge = rail.querySelectorAll('.shader-preset-edge').find((element) =>
    element.dataset.from === first && element.dataset.to === second);
  click(rail, `Preset ${first}'s departure must be shorter than its dwell`);
  assert.ok(globalThis.document.activeElement === time(edge, 'duration'));

  const offRail = rail.querySelector('[data-offrail]');
  assert.equal(offRail.textContent, 'Off-rail edge Preset 2 → Preset 1');
  assert.equal(offRail.title, `${second} → ${first}`);
  rail.querySelector('details').open = true;
  click(rail, `Preset ${second} edge does not target its successor`);
  assert.ok(globalThis.document.activeElement === offRail);
  offRail.dispatch('click');
  assert.equal(rail.querySelector('details').open, true);
  assert.ok(globalThis.document.activeElement === rail.querySelector('[data-offrail]'));
  assert.equal(selected(rail).dataset.preset, second);
  assert.equal(byLabel(rail, 'input', 'Transition frame').max, '7');
});

test('departure issues without a target focus the segue controls of their preset', async () => {
  const document = withPreset(JSON.parse(CHAIN_STUDY), 'third-preset');
  const {preset_bank: bank} = document;
  bank.absent_edge_fallback.automatic = 'REJECT';
  const [first, second, third] = bank.choreography.generated_order;
  bank.edges = [
    {from: first, to: second, duration: 7, easing: 'LINEAR', path_policy: 'parallel'},
    {from: first, to: third, duration: 7, easing: 'LINEAR', path_policy: 'parallel'},
    {from: third, to: first, duration: 7, easing: 'LINEAR', path_policy: 'parallel'},
  ];
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const focused = () => globalThis.document.activeElement;

  click(rail, 'Absent automatic edge must fall back to SNAP');
  assert.equal(selected(rail).dataset.preset, second);
  assert.ok(focused() === byLabel(selected(rail), 'button', 'Add segue'));

  click(rail, `Preset ${first} departs by several edges`);
  assert.equal(selected(rail).dataset.preset, first);
  assert.ok(focused() === byLabel(selected(rail), 'select', 'Segue'));
});

test('an unauthored tiling topology issue focuses the tiling output', async () => {
  const document = scratchChainDocument(JSON.parse(ENGINE_CATALOG), [
    {label: 'tiles', operator: 'sample.spherical-tiling.v1'}, SCRATCH.descriptor.chain.at(-1),
  ]);
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  fakeElement('section', {connected: true}).appendChild(harness.elements.get('chain-strip'));
  click(rail, 'Tiling promotion requires authored topology');
  const output = paramControl(harness, 'tiles', 'tiles.output');
  assert.ok(output);
  assert.ok(globalThis.document.activeElement === output);
});

test('a missing dwell issue focuses the hold field', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  delete document.preset_bank.choreography.dwell;
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  // The fake document resolves ids from its mounts, not from the rail's tree.
  const hold = time(selected(rail), 'dwell');
  harness.elements.set(hold.id, hold);
  click(rail, 'Composed documents must declare choreography.dwell');
  assert.ok(globalThis.document.activeElement === hold);
});

test('the rail and toolbar number presets by playback order after a move', async () => {
  const harness = await editorWorkbench({withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const select = harness.elements.get('shader-preset-select');
  const first = tiles(rail)[0].dataset.preset;
  tiles(rail)[0].children[0].dispatch('keydown', {key: 'ArrowRight', altKey: true});
  assert.equal(tiles(rail)[1].dataset.preset, first);
  assert.equal(tiles(rail)[1].children[0].getAttribute('aria-label'), 'Preset 2');
  assert.equal(select.options.find((option) => option.value === first).textContent, 'Preset 2');
});

test('a refused preset refresh retains the selected preset after a timing edit', async () => {
  const harness = await editorWorkbench({withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const select = harness.elements.get('shader-preset-select');
  const active = tiles(rail)[1];
  active.children[0].dispatch('click');
  await linkState(harness);
  assert.equal(select.value, active.dataset.preset);

  harness.engine.bindings.setShaderChainParameters = () => ParamSetResult.READONLY;
  numericInput(time(selected(rail), 'dwell'), 23);

  assert.equal(select.value, active.dataset.preset);
  assert.equal(selected(rail).dataset.preset, select.value);
  assert.match(harness.elements.get('shader-document-status').textContent, /READONLY/);
  const {document, preset} = await linkState(harness);
  assert.equal(preset, select.value);
  assert.equal(document.preset_bank.choreography.dwell[preset], 23 * FPS);
});

test('a refused preset refresh keeps the dropdown and link on a surviving preset', async () => {
  const document = withPreset(JSON.parse(CHAIN_STUDY), 'next-preset', {'sample.pattern-freq': 8});
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const select = harness.elements.get('shader-preset-select');
  const removed = tiles(rail)[1];
  removed.children[0].dispatch('click');
  assert.ok((await linkState(harness)).chainSnapshot);
  assert.equal(select.value, removed.dataset.preset);

  harness.engine.bindings.setShaderChainParameters = () => ParamSetResult.READONLY;
  click(selected(rail), 'Delete Preset 2');

  assert.equal(select.value, 'next-preset');
  assert.equal(selected(rail).dataset.preset, select.value);
  assert.match(harness.elements.get('shader-document-status').textContent, /READONLY/);
  const link = await linkState(harness);
  assert.equal(link.preset, select.value);
  assert.deepEqual(link.document.preset_bank.presets.map((preset) => preset.preset_id),
    select.options.map((option) => option.value));
  assert.equal(link.chainSnapshot, undefined);
  const restored = await editorWorkbench({source: null, hash: harness.win.location.hash});
  assert.equal(restored.elements.get('shader-preset-select').value, select.value);
});

test('keyboard reordering keeps the moved preset focused and consumes arrows at the boundary', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  const first = selected(rail).dataset.preset;
  click(rail, 'Add preset');

  const initial = tiles(rail)[0].children[0];
  initial.focus();
  assert.equal(initial.dispatch('keydown', {key: 'ArrowRight', altKey: true}).defaultPrevented, true);
  assert.equal(tiles(rail)[1].dataset.preset, first);
  const moved = tiles(rail)[1].children[0];
  assert.ok(globalThis.document.activeElement === moved);
  assert.equal(moved.dispatch('keydown', {key: 'ArrowLeft', altKey: true}).defaultPrevented, true);
  assert.equal(tiles(rail)[0].dataset.preset, first);
  const returned = tiles(rail)[0].children[0];
  assert.ok(globalThis.document.activeElement === returned);
  assert.equal(returned.dispatch('keydown', {key: 'ArrowLeft', altKey: true}).defaultPrevented, true);
  assert.ok(globalThis.document.activeElement === returned);
});

test('plain arrows reach the global shortcuts from the preset and Add preset buttons only', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  byLabel(rail, 'button', 'Add preset').focus();
  click(rail, 'Add preset');
  const dispatched = [];
  const handle = createGlobalKeydownHandler({dispatch: (event) => dispatched.push(event), allowPresetRailArrows: () => true});
  const reaches = (target, shiftKey = false) => ['ArrowLeft', 'ArrowRight'].map((key) => {
    const event = {key, target, shiftKey};
    handle(event);
    return dispatched.includes(event);
  });
  const tile = selected(rail);
  const add = byLabel(rail, 'button', 'Add preset');
  assert.ok(globalThis.document.activeElement === add);
  assert.deepEqual(reaches(tile.children[0]), [true, true]);
  assert.deepEqual(reaches(add), [true, true]);
  assert.deepEqual(reaches(tile.querySelector('.preset-delete')), [false, false]);
  assert.deepEqual(reaches(tile.children[0], true), [false, false]);
  assert.deepEqual(reaches(add, true), [false, false]);
});

test('preset tiles expose a direct delete button and protect the last preset', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const [first, second] = tiles(rail);
  assert.equal(first.querySelector('details'), null);
  const remove = byLabel(first, 'button', 'Delete Preset 1');
  assert.ok(remove.classList.contains('preset-delete'));
  remove.focus();
  remove.dispatch('click');
  assert.equal(tiles(rail).length, 1);
  assert.equal(selected(rail).dataset.preset, second.dataset.preset);
  assert.ok(globalThis.document.activeElement === selected(rail).children[0]);
  assert.equal(byLabel(selected(rail), 'button', 'Delete Preset 1').disabled, true);
});

test('preset rail shortcuts undo and redo deletion while leaving input history alone', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const order = () => tiles(rail).map((tile) => tile.dataset.preset);
  const original = order();
  const remove = byLabel(rail, 'button', 'Delete Preset 1');
  remove.focus();
  remove.dispatch('click');
  const undoKey = {key: 'z', ctrlKey: true};
  assert.equal(globalThis.document.activeElement.dispatch('keydown', undoKey).defaultPrevented, true);
  assert.deepEqual(order(), original);
  assert.ok(rail.contains(globalThis.document.activeElement));
  const dwell = time(selected(rail), 'dwell');
  assert.equal(dwell.dispatch('keydown', undoKey).defaultPrevented, false);
  assert.deepEqual(order(), original);
  const redoKey = {key: 'z', metaKey: true, shiftKey: true};
  assert.equal(globalThis.document.activeElement.dispatch('keydown', redoKey).defaultPrevented, true);
  assert.deepEqual(order(), original.slice(1));
});

for (const seek of [false, true]) {
  test(`a refused ${seek ? 'seek' : 'playback frame'} restores the source engine and link`, async () => {
    const {document, from} = transitionStudy({roundTrip: true});
    const id = 'camera.wander';
    let refuse = false;
    const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true,
      prepare(engine) {
        interceptDepartureParameters(engine, (binding, writes) =>
          refuse ? ParamSetResult.NO_EFFECT : binding.setShaderChainParameters(writes.filter(({name}) => name === id)));
      }});
    const rail = harness.elements.get('shader-preset-rail');
    const value = (snapshot) => snapshot.parameters.find(({name}) => name === id).value;
    const current = () => value(harness.engine.getShaderChainBindings().getSnapshot());
    click(rail, 'Next');
    harness.controller.stepPreview();
    assert.equal(current(), 0.125);
    refuse = true;
    if (seek) {
      const slider = byLabel(rail, 'input', 'Transition frame');
      slider.valueAsNumber = 3;
      slider.dispatch('input');
    }
    harness.controller.stepPreview();
    assert.equal(current(), 0);
    assert.equal(byLabel(rail, 'button', 'Stop').disabled, true);
    assert.match(harness.elements.get('shader-document-status').textContent, /refused this frame/);
    const state = await linkState(harness);
    assert.equal(state.preset, from);
    assert.equal(value(state.chainSnapshot), 0);
  });
}

test('the rail writes live preview frames and editing a slider snaps to its active preset', async () => {
  const {document, from} = transitionStudy({roundTrip: true});

  const frames = [];
  const morphs = [];
  const modulations = [];
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true,
    async importCompiler() {
      const compiler = await import('../../generated/shader/shader_workbench.mjs');
      return {...compiler, evaluateTransition(...args) {
        const frame = compiler.evaluateTransition(...args);
        return {...frame, sourceMorph: {instance: 'sample', evaluation: frame.evaluation, duration: frame.duration,
          easing: 'LINEAR', from: {'sample.pattern-freq': 1}, to: {'sample.pattern-freq': 2}},
          modulationMorphs: [{instance: 'modulation', mix: frame.eased_progress,
            from: {'modulation.modulation-amount': 0.25}, to: {'modulation.modulation-amount': 2}}]};
      }};
    },
    prepare(engine) {
      interceptDepartureParameters(engine, (_binding, writes, _departure, morph, layers) => {
        frames.push(writes.find(({name}) => name === 'camera.wander').value);
        morphs.push(morph);
        modulations.push(layers);
        return ParamSetResult.APPLIED;
      });
    }});
  const rail = harness.elements.get('shader-preset-rail');
  const progress = () => rail.querySelector('output').textContent;
  assert.equal(rail.querySelector('output').getAttribute('aria-live'), 'off');
  click(rail, 'Next');
  harness.controller.stepPreview();
  assert.deepEqual(frames, [0.125]);
  assert.deepEqual(morphs, [{instance: 'sample', evaluation: 1, duration: 4, easing: 'LINEAR',
    from: {'sample.pattern-freq': 1}, to: {'sample.pattern-freq': 2}}]);
  assert.deepEqual(modulations[0], [{instance: 'modulation', mix: 0.25,
    from: {'modulation.modulation-amount': 0.25}, to: {'modulation.modulation-amount': 2}}]);
  assert.equal(progress(), '25%');
  assert.equal(Number(displayedParameter(harness, 'camera', 'camera.wander')), 0.125);
  assert.equal(harness.animationsPaused(), false);
  assert.equal(selected(rail).dataset.preset, from);

  const scrubber = byLabel(rail, 'input', 'Transition frame');
  scrubber.valueAsNumber = 3;
  scrubber.dispatch('input');
  harness.controller.stepPreview();
  harness.controller.stepPreview();
  assert.deepEqual(frames, [0.125, 0.125, 0.25, 0.375]);
  assert.deepEqual(morphs.at(-1), {...morphs[0], evaluation: 3});
  assert.deepEqual(modulations.at(-1), [{...modulations[0][0], mix: 0.75}]);
  assert.equal(progress(), '75%');

  harness.controller.refreshHeldPreview();
  harness.controller.stepPreview();
  harness.controller.stepPreview();
  assert.deepEqual(frames, [0.125, 0.125, 0.25, 0.375, 0.125, 0.25, 0.375]);
  assert.deepEqual(modulations.slice(4), modulations.slice(1, 4));
  assert.deepEqual(morphs.slice(4), morphs.slice(1, 4));
  assert.equal(progress(), '75%');

  stageEditor(harness, 'camera')('camera.wander', 0.625);
  assert.ok(byLabel(rail, 'input', 'Transition frame') === scrubber);
  assert.equal(progress(), '0%');
  assert.equal(byLabel(rail, 'button', 'Stop').disabled, true);
  const {document: edited, preset} = await linkState(harness);
  assert.equal(preset, from);
  assert.deepEqual(edited.preset_bank.presets.map(({values}) => values['camera.wander']), [0.625, 0.5]);
});

async function beforeAdoption() {
  const {document, from} = transitionStudy();
  const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true,
    prepare: (engine) => interceptDepartureParameters(engine, () => ParamSetResult.APPLIED)});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Next');
  for (let i = 0; i < 4; i++) harness.controller.stepPreview();
  assert.equal(rail.querySelector('output').textContent, '100%');
  return {harness, rail, from};
}

test('typing a parameter stops the transition and commits to the source preset', async () => {
  const {harness, rail, from} = await beforeAdoption();
  const input = paramRow(harness, 'camera', 'camera.wander').querySelector('.chain-param-value');
  input.focus();
  input.value = '0.25';
  input.dispatch('input');
  harness.controller.stepPreview();
  assert.equal(byLabel(rail, 'button', 'Stop').disabled, true);
  assert.equal(selected(rail).dataset.preset, from);
  assert.ok(harness.elements.get('chain-strip').contains(input));
  assert.equal(input.value, '0.25');
  input.dispatch('change');
  const {document} = await linkState(harness);
  assert.deepEqual(document.preset_bank.presets.map(({values}) => values['camera.wander']), [0.25, 0.5]);
});

test('opening a band palette stops the transition and keeps the menu open', async () => {
  const {harness, rail, from} = await beforeAdoption();
  stripBand(harness, 'plane').querySelector('.chain-band-add').dispatch('click');
  harness.controller.stepPreview();
  assert.equal(byLabel(rail, 'button', 'Stop').disabled, true);
  assert.equal(selected(rail).dataset.preset, from);
  assert.ok(harness.elements.get('chain-strip').querySelector('.chain-palette-entry'));
});

test('dragging a chip stops the transition and commits the drop after the edge ends', async () => {
  const {harness, rail, from} = await beforeAdoption();
  const band = stripBand(harness, 'sphere');
  const viewport = harness.elements.get('chain-strip').querySelector('.chain-strip-viewport');
  Object.assign(viewport, {offsetHeight: 200, offsetWidth: 200});
  Object.assign(band, {offsetHeight: 100, offsetWidth: 200});
  band.querySelectorAll('.chain-chip').forEach((chip, index) =>
    Object.assign(chip, {offsetTop: 50 * index, offsetHeight: 50}));
  const header = band.querySelector('.chain-chip-header');
  const pointer = {pointerId: 7, isPrimary: true, button: 0, clientX: 20, clientY: 10};
  header.dispatch('pointerdown', pointer);
  header.dispatch('pointermove', {...pointer, clientY: 11});
  assert.equal(byLabel(rail, 'button', 'Stop').disabled, false);
  const drop = {...pointer, clientY: 90};
  header.dispatch('pointermove', drop);
  harness.controller.stepPreview();
  assert.equal(byLabel(rail, 'button', 'Stop').disabled, true);
  assert.equal(selected(rail).dataset.preset, from);
  header.dispatch('pointerup', drop);
  const {document} = await linkState(harness);
  assert.deepEqual(document.descriptor.chain.slice(0, 2).map(({label}) => label), ['lens', 'camera']);
});

for (const finish of ['change', 'Escape', 'blur']) {
  test(`a transition keeps a dwell draft until ${finish}`, async () => {
    const {document, from, to} = transitionStudy();
    const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true,
      prepare: (engine) => interceptDepartureParameters(engine, () => ParamSetResult.APPLIED)});
    const rail = harness.elements.get('shader-preset-rail');
    click(rail, 'Next');
    const field = time(selected(rail), 'dwell');
    const initial = field.value;
    field.focus();
    field.value = '7';
    field.valueAsNumber = 7;
    field.dispatch('input');
    for (let i = 0; i < 5; i++) harness.controller.stepPreview();
    assert.ok(rail.contains(field));
    assert.equal(field.value, '7');
    assert.equal(byLabel(rail, 'button', 'Stop').disabled, true);
    if (finish === 'Escape') field.dispatch('keydown', {key: 'Escape'});
    else field.dispatch(finish);
    assert.equal(selected(rail).dataset.preset, to);
    const original = tiles(rail).find((tile) => tile.dataset.preset === from);
    assert.equal(time(original, 'dwell').value, finish === 'change' ? '7' : initial);
  });
}

test('a blur-triggered dwell commit during rail teardown does not re-entrantly detach the track', async () => {
  const harness = await editorWorkbench({source: null, withPresetRail: true});
  const rail = harness.elements.get('shader-preset-rail');
  click(rail, 'Add preset');
  const tile = selected(rail);
  const presetId = tile.dataset.preset;
  const field = time(tile, 'dwell');
  field.focus();
  field.value = '40';
  field.valueAsNumber = 40;
  const track = rail.querySelector('.shader-preset-track');
  const detach = track.remove.bind(track);
  let detachedDuringBlur = false;
  track.remove = () => {
    field.dispatch('change');
    if (track.parentElement !== rail) {
      detachedDuringBlur = true;
      throw new DOMException(
        "Failed to execute 'remove' on 'Element': The node to be removed is no longer a child of this node.",
        'NotFoundError',
      );
    }
    detach();
  };
  assert.equal(harness.controller.movePreset(1), true);
  assert.equal(detachedDuringBlur, false);
  const {document: edited} = await linkState(harness);
  assert.equal(edited.preset_bank.choreography.dwell[presetId], 40 * FPS);
});
