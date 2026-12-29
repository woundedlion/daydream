import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSolidsRowDrag} from '../src/workbench/solids/solids_row_drag.js';
import {fakeElement} from './helpers/fake_dom.js';
import {factoryHandlers} from './helpers/solids_page.js';

function rowDragRig({slot = 2, rect = {top: 0, left: 0}, revision = 1, ...actions} = {}) {
  let drag;
  const events = [];
  const context = {
    wasmModule: {}, dropSlotGen: 0,
    state: {base: 'cube', ops: ['dual', 'ambo', 'truncate'].map(op => ({op, params: {}}))},
    createPointerDrag: options => { drag = options; },
    getDragTargetIndex: () => slot,
    checkChain: async () => ({ok: true}),
    showGateMsg: message => events.push(message),
    renderOps: () => events.push('render'),
    reorderOp: (...args) => events.push(args),
    ...actions,
  };
  const controller = factoryHandlers(createSolidsRowDrag, context);
  const list = {children: context.state.ops.map(() => fakeElement('div')), scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => rect};
  function wire(index = 0) {
    const grip = fakeElement('button');
    const row = list.children[index];
    row.offsetHeight = 30;
    controller.wireRowDrag(grip, index, row, list, revision);
    return {drag, grip, row, neighbor: list.children[index + 1]};
  }
  return {context, events, list, wire};
}

function assertNeighborShiftedUp(neighbor, row) {
  const shift = /^translateY\((-?[\d.]+)px\)$/.exec(neighbor.style.transform);
  assert.ok(shift, neighbor.style.transform);
  assert.ok(Number(shift[1]) <= -row.offsetHeight, 'the neighbour moves up by at least the dragged row');
}

test('a row drag retains its grab offset across scrolling and clears on cancellation', () => {
  const rect = {top: 120, left: 20};
  const {context, list, wire} = rowDragRig({rect, checkDropSlot: async () => {}});
  const {drag, grip, row, neighbor} = wire();
  drag.onStart({ clientX: 30, clientY: 160 });
  drag.onMove({ clientX: 35, clientY: 170 });
  assert.equal(row.style.transform, 'translate(5px, 10px)');
  assertNeighborShiftedUp(neighbor, row);

  rect.top = 100;
  rect.left = 18;
  list.scrollTop = 7;
  list.scrollLeft = 2;
  context.dropSlotChecks.set(2, { ok: false });
  drag.onMove({ clientX: 40, clientY: 190 });
  assert.equal(row.style.transform, 'translate(14px, 57px)');
  assert.equal(neighbor.style.transform, '');
  assert.equal(grip.classList.contains('drop-blocked'), true);

  drag.onCancel();
  assert.equal(row.style.transform, '');
  assert.equal(row.classList.contains('dragging'), false);
  assert.equal(grip.classList.contains('drop-blocked'), false);
  context.wasmModule = null;
  assert.equal(drag.onStart({ clientX: 30, clientY: 160 }), false);
});

test('cancelling a row drag clears the preview on every shifted row', () => {
  const {list, wire} = rowDragRig({slot: 3});
  const {drag, row, neighbor} = wire();
  drag.onStart({clientX: 0, clientY: 0});
  drag.onMove({clientX: 0, clientY: 60});
  assertNeighborShiftedUp(neighbor, row);
  drag.onCancel();
  for (const item of list.children) assert.equal(item.style.transform, '');
});

test('dropping a row snaps back then uses the shared reorder action', () => {
  const {events, wire} = rowDragRig({revision: 7});
  const {drag} = wire();
  drag.onStart({clientX: 0, clientY: 0});
  drag.onMove({clientX: 0, clientY: 20});
  drag.onEnd({clientX: 0, clientY: 20});
  assert.deepEqual(events, ['render', [0, 1, 7]]);
});

test('a row drag cannot rebuild controls after the engine stands down', () => {
  const {context, wire} = rowDragRig({
    slot: 0,
    renderOps: () => assert.fail('rebuilt controls without an engine'),
  });
  const {drag, row} = wire();
  drag.onStart({clientY: 0});
  drag.onMove({clientY: 10});
  context.wasmModule = null;
  drag.onEnd({clientY: 10});
  assert.equal(row.classList.contains('dragging'), false);
  drag.onStart({clientY: 0});
  drag.onMove({clientY: 10});
  assert.equal(row.classList.contains('dragging'), false);
  drag.onEnd({clientY: 10});
  assert.equal(row.classList.contains('dragging'), false);
});

function deferredRowDrag() {
  const probes = [];
  const {context, events, wire} = rowDragRig({
    slot: 3, checkChain: () => new Promise(resolve => probes.push(resolve)),
  });
  function start(index) {
    const {drag} = wire(index);
    drag.onStart({clientX: 0, clientY: 0});
    drag.onMove({clientX: 0, clientY: 30});
    return drag;
  }
  return {context, probes, events, start};
}

test('a cancelled drag cannot overwrite a pending slot verdict for the next row', async () => {
  const {context, probes, start} = deferredRowDrag();
  start(0).onCancel();
  const next = start(1);
  assert.equal(probes.length, 2);
  probes[0]({ok: false, message: 'old refusal'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.dropSlotChecks.get(3), null);
  next.onCancel();
});

test('releasing over a refused slot reports the refusal and renders without reordering', async () => {
  const {events, probes, start} = deferredRowDrag();
  const drag = start(0);
  probes[0]({ok: false, message: 'invalid chain'});
  await new Promise(resolve => setImmediate(resolve));
  drag.onEnd({clientX: 0, clientY: 30});
  assert.deepEqual(events, ['rejected: invalid chain', 'render']);
});

test('an asynchronously blocked slot clears the reorder preview without pointer motion', async () => {
  let finishProbe;
  const pending = new Promise((resolve) => { finishProbe = resolve; });
  const {context, wire} = rowDragRig({
    checkDropSlot: async (index, target) => {
      context.dropSlotChecks.set(target, null);
      await pending;
      context.dropSlotChecks.set(target, {ok: false});
    },
  });
  const {drag, grip, row, neighbor} = wire();
  drag.onStart({clientX: 0, clientY: 0});
  drag.onMove({clientX: 0, clientY: 30});
  assertNeighborShiftedUp(neighbor, row);
  finishProbe();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(neighbor.style.transform, '');
  assert.equal(grip.classList.contains('drop-blocked'), true);
  drag.onCancel();
});
