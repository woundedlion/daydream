import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EffectPanelEdits } from '../src/ui/effect_panel_edits.js';

function fixture() {
  const target = new EventTarget();
  const writes = [];
  const edits = new EffectPanelEdits(target, value => writes.push(value));
  const controller = { domElement: new EventTarget(), $input: new EventTarget() };
  edits.trackDrag(controller);
  edits.trackKeyboard(controller);
  const emit = (node, type, fields = {}) =>
    node.dispatchEvent(Object.assign(new Event(type), fields));
  const widgetEnds = { mouseup: 0, touchend: 0 };
  for (const type of Object.keys(widgetEnds))
    target.addEventListener(type, () => { widgetEnds[type] += 1; });
  return { target, writes, edits, controller, emit, widgetEnds };
}

test('edit lifetime separates keyboard completion from an active pointer', () => {
  const { target, writes, edits, controller, emit } = fixture();
  emit(controller.domElement, 'pointerdown', { isPrimary: true, button: 0, pointerId: 4 });
  emit(controller.$input, 'keydown', { key: 'ArrowUp' });
  edits.persist(controller, { name: 'rate', accepted: 2 });
  edits.persist(controller, { name: 'rate', accepted: 3 });
  emit(controller.$input, 'keyup');
  assert.equal(edits.active, true);
  emit(target, 'pointerup', { pointerId: 9 });
  assert.deepEqual(writes, []);
  emit(target, 'pointerup', { pointerId: 4 });
  assert.equal(edits.active, false);
  assert.deepEqual(writes, [{ name: 'rate', accepted: 3 }]);
});

test('disposal flushes a deferred write once and detaches its global listener', () => {
  const { target, writes, edits, controller, emit } = fixture();
  emit(controller.domElement, 'pointerdown', { isPrimary: true, button: 0, pointerId: 4 });
  edits.persist(controller, { name: 'rate', accepted: 2 });
  edits.dispose();
  assert.equal(edits.active, false);
  edits.persist(controller, { name: 'rate', accepted: 3 });
  emit(target, 'blur');
  assert.deepEqual(writes, [{ name: 'rate', accepted: 2 }]);
});

for (const [how, abort] of [
  ['blur', ({ emit, target }) => emit(target, 'blur')],
  ['a matching pointercancel', ({ emit, target }) => emit(target, 'pointercancel', { pointerId: 4 })],
  ['disposal', ({ edits }) => edits.dispose()],
]) {
  test(`${how} mid-drag ends the drag lil-gui holds on the window once`, () => {
    const rig = fixture();
    const { target, edits, controller, emit, widgetEnds } = rig;
    emit(controller.domElement, 'pointerdown', { isPrimary: true, button: 0, pointerId: 4 });
    emit(target, 'pointercancel', { pointerId: 9 });
    assert.deepEqual(widgetEnds, { mouseup: 0, touchend: 0 });
    abort(rig);
    assert.deepEqual(widgetEnds, { mouseup: 1, touchend: 1 });
    edits.dispose();
    assert.deepEqual(widgetEnds, { mouseup: 1, touchend: 1 });
  });
}

test('disposal with no drag held leaves the window alone', () => {
  const { edits, widgetEnds } = fixture();
  edits.dispose();
  assert.deepEqual(widgetEnds, { mouseup: 0, touchend: 0 });
});

test('keyboard-only edits persist immediately and release their rebuild guard on blur', () => {
  const { writes, edits, controller, emit } = fixture();
  emit(controller.$input, 'keydown', { key: 'ArrowDown' });
  edits.persist(controller, { name: 'rate', accepted: 1 });
  assert.equal(edits.active, true);
  assert.deepEqual(writes, [{ name: 'rate', accepted: 1 }]);
  emit(controller.$input, 'blur');
  assert.equal(edits.active, false);
});

test('typed text entry holds the rebuild guard across keyup until blur', () => {
  const edits = new EffectPanelEdits(new EventTarget(), () => {});
  const $input = Object.assign(new EventTarget(), { type: 'text' });
  const controller = { domElement: new EventTarget(), $input };
  edits.trackKeyboard(controller);
  $input.dispatchEvent(new Event('keydown'));
  $input.dispatchEvent(new Event('input'));
  $input.dispatchEvent(new Event('keyup'));
  assert.equal(edits.active, true);
  $input.dispatchEvent(new Event('blur'));
  assert.equal(edits.active, false);
});

test('a checkbox toggle does not hold the rebuild guard', () => {
  const edits = new EffectPanelEdits(new EventTarget(), () => {});
  const $input = Object.assign(new EventTarget(), { type: 'checkbox' });
  edits.trackKeyboard({ domElement: new EventTarget(), $input });
  $input.dispatchEvent(new Event('input'));
  assert.equal(edits.active, false);
});

test('a select popup change completes without keyup or blur', () => {
  const writes = [];
  const edits = new EffectPanelEdits(new EventTarget(), value => writes.push(value));
  const $select = new EventTarget();
  const controller = { domElement: new EventTarget(), $select };
  edits.trackKeyboard(controller);
  $select.addEventListener('change', () => edits.persist(controller, { name: 'mode', accepted: 1 }));
  $select.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowDown', altKey: true }));
  $select.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowDown' }));
  $select.dispatchEvent(new Event('change'));
  assert.equal(edits.active, false);
  assert.deepEqual(writes, [{ name: 'mode', accepted: 1 }]);
});
