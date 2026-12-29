import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStripController} from '../src/workbench/palettes/strip_controller.js';
import {createStripCopyFeedback} from '../src/workbench/palettes/strip_copy_feedback.js';
import {createPaletteViewport, paletteStripView, PaletteV4} from '../src/workbench/palettes/palette_controls.js';
import {PaletteRecipeModel} from '../src/workbench/palettes/palette_recipe_model.js';
import {linearRgbToHex} from '../src/shared/color.js';
import {fakeElement} from './helpers/fake_dom.js';

function copyFixture({copy = async () => true, getPalette = () => ({get: phase => [phase, 0, 0]})} = {}) {
  const canvas = fakeElement('canvas');
  Object.assign(canvas, {clientLeft: 0, clientTop: 0, clientWidth: 100, clientHeight: 20,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 100, height: 20})});
  const feedback = {root: fakeElement(), swatch: fakeElement(), status: fakeElement(), hex: fakeElement()};
  const timers = new Map();
  let id = 0;
  let tab = 'procedural';
  const deps = {canvas, feedback, copy, getPalette, viewport: createPaletteViewport(), getTab: () => tab,
    timers: {
      setTimeout(fn, delay) {
        assert.ok(Number.isFinite(delay) && delay > 0);
        timers.set(++id, fn);
        return id;
      },
      clearTimeout: id => timers.delete(id),
    }};
  return {deps, timers, setTab: value => { tab = value; }};
}

function setupCopy(options) {
  const {deps, timers} = copyFixture(options);
  return {...createStripCopyFeedback(deps), feedback: deps.feedback, timers};
}

function setup(options) {
  const {deps, timers, setTab} = copyFixture(options);
  const {canvas, viewport, feedback, getTab} = deps;
  const zoomInButton = fakeElement('button');
  const resetZoomButton = fakeElement('button');
  canvas.ownerDocument = {activeElement: null};
  canvas.focus = () => { canvas.ownerDocument.activeElement = canvas; };
  resetZoomButton.focus = () => { canvas.ownerDocument.activeElement = resetZoomButton; };
  let drag;
  let removed = 0;
  const model = new PaletteRecipeModel();
  const draws = [];
  const windowUpdates = [];
  const calls = {redraw: 0, recipe: 0, schedule: 0};
  const heading = fakeElement();
  const controller = createStripController({...deps, model,
    visiblePhaseRange: () => getTab() === 'procedural' ? viewport.value : {start:model.window.offset, end:model.window.offset + model.window.span},
    drawColorStrip: value => draws.push(value), redrawForViewport: () => { calls.redraw++; },
    renderRecipeWindow: () => { calls.recipe++; windowUpdates.push({ ...model.window }); },
    scheduleUpdate: () => { calls.schedule++; windowUpdates.push('redraw'); },
    zoomInButton, resetZoomButton, paletteRangeHeading: heading,
    createDrag: handlers => { drag = handlers; return {remove: () => { removed++; }}; }});
  return {controller, canvas, viewport, model, feedback, zoomInButton, resetZoomButton, timers, draws, windowUpdates,
    calls, heading, drag, removed: () => removed, setTab};
}

test('copy feedback ignores older clipboard completions and replaces dismissal timers', async () => {
  const pending = [];
  const f = setupCopy({copy: () => new Promise(resolve => pending.push(resolve))});
  const first = f.copyPaletteColor(0.2);
  assert.equal(f.feedback.root.classList.contains('is-visible'), true);
  const second = f.copyPaletteColor(0.8);
  pending[1](true); await second;
  pending[0](false); await first;
  assert.equal(f.feedback.hex.textContent, linearRgbToHex(0.8, 0, 0));
  assert.equal(f.feedback.status.textContent, 'Copied');
  assert.equal(f.timers.size, 1);
  const third = f.copyPaletteColor(0.1);
  assert.equal(f.timers.size, 0);
  pending[2](false); await third;
  assert.equal(f.feedback.status.textContent, 'Copy failed');
  f.timers.values().next().value();
  assert.equal(f.feedback.root.classList.contains('is-visible'), false);
  f.disposeCopy();
});

test('disposing the strip removes its drag handlers', () => {
  const f = setup();
  f.controller.dispose();
  assert.equal(f.removed(), 1);
});

test('Zoom In narrows the procedural viewport without a drag until disposal', () => {
  const f = setup();
  f.zoomInButton.dispatch('click');
  const {start, end} = f.viewport.value;
  assert.ok(start > 0 && start < end && end < 1);
  assert.equal(f.calls.redraw, 1);
  f.resetZoomButton.dispatch('click');
  f.controller.dispose();
  f.zoomInButton.dispatch('click');
  assert.deepEqual(f.viewport.value, {start: 0, end: 1});
});

test('Zoom In stays focusable at the limit and reactivates on reset', () => {
  for (const tab of ['procedural', 'generative']) {
    const f = setup();
    f.setTab(tab);
    const disabled = () => f.zoomInButton.getAttribute('aria-disabled');
    const updates = () => tab === 'procedural' ? f.calls.redraw : f.calls.recipe;
    f.controller.syncZoomButtons();
    assert.equal(disabled(), null, tab);
    for (let i = 0; i < 20 && disabled() === null; i++) {
      const before = updates();
      f.zoomInButton.dispatch('click');
      f.controller.syncZoomButtons();
      assert.ok(updates() > before, tab);
    }
    assert.equal(disabled(), 'true', tab);
    assert.ok(!f.zoomInButton.disabled);
    const calls = {...f.calls};
    f.zoomInButton.dispatch('click');
    f.canvas.dispatch('keydown', {key: 'ArrowRight', shiftKey: true});
    assert.deepEqual(f.calls, calls);
    f.resetZoomButton.dispatch('click');
    f.controller.syncZoomButtons();
    assert.equal(disabled(), null, tab);
    f.controller.dispose();
  }
});

test('Zoom In uses the mapped width of a generative selection', () => {
  const f = setup();
  f.setTab('generative');
  f.model.setChoice('domain', 'FALLOFF');
  f.model.setWindow(0, 0.04);
  f.controller.syncZoomButtons();
  assert.equal(f.zoomInButton.getAttribute('aria-disabled'), null);
  f.zoomInButton.dispatch('click');
  assert.ok(Math.abs(f.model.window.span - 0.012) < 1e-9);
  f.controller.syncZoomButtons();
  assert.equal(f.zoomInButton.getAttribute('aria-disabled'), 'true');
  f.controller.dispose();
});

test('strip keyboard zoom narrows around the centre and reset restores focus before hiding', () => {
  const f = setup();
  f.canvas.dispatch('keydown', {key: 'ArrowRight', shiftKey: true});
  const {start, end} = f.viewport.value;
  assert.ok(end - start < 1 && end > start, 'the zoom narrows the range');
  assert.ok(Math.abs((start + end) / 2 - 0.5) < 1e-9, 'the zoom stays centred');
  f.controller.syncZoomButtons();
  assert.equal(f.resetZoomButton.classList.contains('hidden'), false);
  f.resetZoomButton.focus();
  const events = [];
  const focus = f.canvas.focus;
  f.canvas.focus = () => { events.push('focus'); focus(); };
  const toggle = f.resetZoomButton.classList.toggle;
  f.resetZoomButton.classList.toggle = (name, value) => {
    if (name === 'hidden' && value) events.push('hide');
    return toggle(name, value);
  };
  f.canvas.dispatch('keydown', {key: 'ArrowLeft', shiftKey: true});
  f.controller.syncZoomButtons();
  assert.equal(f.resetZoomButton.classList.contains('hidden'), true);
  assert.equal(f.canvas.ownerDocument.activeElement, f.canvas);
  assert.deepEqual(events, ['focus', 'hide']);
  assert.deepEqual(f.calls, {redraw: 2, recipe: 0, schedule: 0});
  f.controller.dispose();
  f.canvas.dispatch('keydown', {key: 'ArrowRight', shiftKey: true});
  assert.deepEqual(f.viewport.value, {start: 0, end: 1});
});

test('pointer selection zooms either tab and cancellation clears the selection', () => {
  const f = setup();
  const point = x => ({clientX:x, clientY:10});
  f.drag.onStart(point(20)); f.drag.onMove(point(80)); f.drag.onEnd(point(80));
  assert.deepEqual(f.viewport.value, {start:0.2, end:0.8});
  assert.equal(f.calls.redraw, 1);
  f.setTab('generative');
  f.drag.onStart(point(25)); f.drag.onEnd(point(75));
  assert.deepEqual(f.model.window, {offset:0.25, span:0.5});
  f.drag.onStart(point(25)); f.drag.onEnd(point(75));
  assert.deepEqual(f.model.window, {offset:0.375, span:0.25});
  f.resetZoomButton.dispatch('click');
  assert.deepEqual(f.windowUpdates, [
    {offset:0.25, span:0.5}, 'redraw',
    {offset:0.375, span:0.25}, 'redraw',
    {offset:0, span:1}, 'redraw',
  ]);
  f.drag.onStart(point(20));
  f.drag.onMove(point(70));
  assert.deepEqual(f.draws.at(-1), {start: 0.2, end: 0.7});
  f.drag.onCancel();
  assert.equal(f.canvas.style.cursor, 'pointer');
  assert.equal(f.draws.at(-1), undefined);
  f.controller.dispose();
});


test('generative drags cover the selected control-key positions across domain folds', () => {
  const f = setup();
  f.setTab('generative');
  for (const [domain, position] of [
    [PaletteV4.domain.STRAIGHT, t => t],
    [PaletteV4.domain.MIRROR, t => 1 - Math.abs(2 * t - 1)],
    [PaletteV4.domain.VIGNETTE, t => Math.max(0, Math.min(1, (t - 0.1) / 0.8))],
    [PaletteV4.domain.FALLOFF, t => Math.min(1, t / (2 / 3))],
  ]) {
    f.model.loadRecipe({...f.model.snapshot(), domain});
    for (const [left, right] of [[0, 8], [5, 30], [30, 60], [50, 75], [70, 95], [92, 100]]) {
      f.model.setWindow(0.2, 0.6);
      f.drag.onStart({clientX:right, clientY:10});
      f.drag.onEnd({clientX:left, clientY:10});
      const {offset, span} = f.model.window;
      const samples = Array.from({length:right - left + 1}, (_, i) => 0.2 + 0.6 * position((left + i) / 100));
      const low = Math.min(...samples), high = Math.max(...samples);
      if (low === high) {
        assert.deepEqual(f.model.window, {offset:0.2, span:0.6});
      } else {
        assert.ok(Math.abs(offset - low) < 1e-7);
        assert.ok(Math.abs(offset + span - high) < 1e-7);
      }
    }
  }
  f.controller.dispose();
});

test('generative keyboard zoom includes the mirror peak', () => {
  const f = setup();
  f.setTab('generative');
  f.model.loadRecipe({...f.model.snapshot(), domain: PaletteV4.domain.MIRROR});
  f.canvas.dispatch('keydown', {key:'ArrowRight', shiftKey:true});
  const {offset, span} = f.model.window;
  assert.ok(span > 0 && span < 1);
  assert.ok(Math.abs(offset + span - 1) < 1e-7);
  f.controller.dispose();
});

test('LOOP zoom scales with key count and ignores the closing segment', () => {
  const f = setup();
  f.setTab('generative');
  const recipe = f.model.snapshot();
  recipe.domain = PaletteV4.domain.LOOP;
  recipe.hue.mode = PaletteV4.hueMode.SWEEP;
  f.model.loadRecipe(recipe);
  f.drag.onStart({clientX:60, clientY:10});
  f.drag.onEnd({clientX:90, clientY:10});
  assert.deepEqual(f.model.window, {offset:0, span:1});
  f.drag.onStart({clientX:25, clientY:10});
  f.drag.onEnd({clientX:65, clientY:10});
  assert.deepEqual(f.model.window, {offset:0.5, span:0.5});
  recipe.hue.mode = PaletteV4.hueMode.HARMONY;
  recipe.hue.harmony = PaletteV4.harmony.SQUARE;
  f.model.loadRecipe(recipe);
  f.drag.onStart({clientX:25, clientY:10});
  f.drag.onEnd({clientX:50, clientY:10});
  assert.deepEqual(f.model.window, {offset:1/3, span:1/3});
  f.controller.dispose();
});

test('strip clicks copy at pointer coordinates', async () => {
  const f = setup();
  f.drag.onStart({clientX:25, clientY:10});
  f.drag.onEnd({clientX:25, clientY:10});
  await Promise.resolve();
  assert.equal(f.feedback.root.style.getPropertyValue('--copy-x'), '25px');
  assert.equal(f.feedback.root.style.top, '10px');
  assert.equal(f.feedback.status.textContent, 'Copied');
  f.controller.dispose();
});

test('zoomed strip copies sample the visible phase for each tab', async () => {
  const copies = [];
  const palette = {get: phase => [phase, 0, 0]};
  const f = setup({getPalette: () => palette,
    copy: async hex => { copies.push(hex); return true; }});
  f.viewport.zoom(0.2, 0.6);
  f.drag.onStart({clientX:50, clientY:10});
  f.drag.onEnd({clientX:50, clientY:10});
  await Promise.resolve();
  assert.equal(copies.at(-1), linearRgbToHex(...palette.get(0.4)));
  assert.notEqual(copies.at(-1), linearRgbToHex(...palette.get(0.5)));
  f.setTab('generative');
  f.model.setWindow(0.2, 0.4);
  f.canvas.dispatch('keydown', {key:'Enter'});
  await Promise.resolve();
  assert.equal(copies.length, 2);
  assert.equal(copies.at(-1), linearRgbToHex(...palette.get(0.5)));
  f.controller.dispose();
});

test('abandoned strip drags cannot zoom', () => {
  const f = setup();
  f.drag.onStart({clientX:10, clientY:10});
  f.drag.onMove({clientX:90, clientY:-1});
  f.drag.onEnd({clientX:90, clientY:-1});
  assert.deepEqual(f.viewport.value, {start:0,end:1});
  f.controller.dispose();
});

test('zero-width strip clicks copy the starting phase', async () => {
  const f = setup();
  f.canvas.clientWidth = 0;
  f.drag.onStart({clientX:10, clientY:10});
  f.drag.onEnd({clientX:10, clientY:10});
  await Promise.resolve();
  assert.equal(f.feedback.hex.textContent, linearRgbToHex(0, 0, 0));
  assert.equal(f.feedback.status.textContent, 'Copied');
  f.controller.dispose();
});

test('Enter and Space copy the middle of the strip', async () => {
  const copies = [];
  const f = setup({copy: async (hex) => { copies.push(hex); return true; }});
  f.setTab('generative');
  for (const key of ['Enter', ' ']) {
    f.feedback.status.textContent = '';
    f.feedback.hex.textContent = '';
    const count = copies.length;
    assert.equal(f.canvas.dispatch('keydown', {key}).defaultPrevented, true);
    await Promise.resolve();
    const hex = linearRgbToHex(0.5, 0, 0);
    assert.equal(copies.length, count + 1);
    assert.equal(copies.at(-1), hex);
    assert.equal(f.feedback.hex.textContent, hex);
    assert.equal(f.feedback.status.textContent, 'Copied');
  }
  f.controller.dispose();
});

test('unhandled strip keys retain their default behaviour', () => {
  const f = setup();
  for (const event of [
    {key:'Enter', shiftKey:true}, {key:'Escape'}, {key:'ArrowRight'},
    {key:'Enter', ctrlKey:true}, {key:'ArrowRight', shiftKey:true, altKey:true},
    {key:' ', metaKey:true},
  ])
    assert.equal(f.canvas.dispatch('keydown', event).defaultPrevented, false);
  f.controller.dispose();
});

test('generative strip keyboard zoom narrows the recipe window and reset refreshes it', () => {
  const f = setup();
  f.setTab('generative');
  f.resetZoomButton.dispatch('click');
  f.canvas.dispatch('keydown', {key:'ArrowRight', shiftKey:true});
  const {offset, span} = f.model.window;
  assert.ok(span > 0 && span < 1, 'the zoom narrows the window');
  assert.ok(Math.abs(offset + span / 2 - 0.5) < 1e-9, 'the zoom stays centred');
  f.resetZoomButton.dispatch('click');
  assert.deepEqual(f.model.window, {offset:0, span:1});
  assert.deepEqual(f.calls, {redraw: 0, recipe: 2, schedule: 2});
  f.controller.syncZoomButtons();
  assert.equal(f.resetZoomButton.classList.contains('hidden'), true);
  f.controller.dispose();
});

test('missing palettes publish no copy feedback', async () => {
  const none = setupCopy({getPalette: () => null});
  await none.copyPaletteColor(0.5);
  assert.equal(none.feedback.root.classList.contains('is-visible'), false);
  none.disposeCopy();
});

test('disposed clipboard requests publish no stale feedback', async () => {
  let resolve;
  const f = setupCopy({copy: () => new Promise(done => { resolve = done; })});
  const pending = f.copyPaletteColor(0.5);
  f.disposeCopy();
  resolve(true); await pending;
  assert.equal(f.timers.size, 0);
});

test('a rejected pointer copy replaces the pending feedback with failure', async (t) => {
  t.mock.method(console, 'error', () => {});
  const f = setup({copy: async () => { throw new Error('clipboard refused'); }});
  f.drag.onStart({clientX:25,clientY:10});
  f.drag.onEnd({clientX:25,clientY:10});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.feedback.status.textContent, 'Copy failed');
  assert.equal(f.timers.size, 1);
  f.controller.dispose();
  assert.equal(f.timers.size, 0);
});

test('strip view announces the current zoomed phase range', () => {
  const f = setup();
  f.viewport.zoom(0.2, 0.7);
  f.controller.updateView();
  const view = paletteStripView(f.viewport.value);
  assert.equal(f.canvas.getAttribute('aria-label'), view.ariaLabel);
  assert.equal(f.heading.textContent, view.heading);
  f.controller.dispose();
});
