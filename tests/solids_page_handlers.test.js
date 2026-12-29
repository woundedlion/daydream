import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createChainValidator, MAX_RECIPE_STEPS, savedChainShapeError } from '../src/workbench/solids/solid_validation.js';
import { OP_DEFS } from '../src/workbench/solids/solid_op_params.js';
import { fakeElement } from './helpers/fake_dom.js';
import {factoryHandlers, mockClone, saved} from './helpers/solids_page.js';
import { fakeModule } from './helpers/fake_meshops.js';

import {createSolidsEngine} from '../src/workbench/solids/solids_engine.js';
import {createSolidsScene} from '../src/workbench/solids/solids_scene.js';
import {createSolidsOpsController} from '../src/workbench/solids/solids_ops_controller.js';
import {createSolidsOpGateView} from '../src/workbench/solids/solids_op_gate_view.js';
import {createSolidsBasePicker} from '../src/workbench/solids/solids_base_picker.js';
import {createSolidsPage, setOps} from '../src/workbench/solids/solids_state.js';

const engine = context => factoryHandlers(createSolidsEngine, context);
const scene = context => factoryHandlers(createSolidsScene, context);
const ops = context => factoryHandlers(createSolidsOpsController, context);
const gate = context => factoryHandlers(createSolidsOpGateView, context);
const bases = context => factoryHandlers(createSolidsBasePicker, context);

test('the operations controller wires its clear button and add grid', () => {
  const controls = new Map(['clearOpsBtn', 'addOpGrid'].map(id => [id, fakeElement('button')]));
  const calls = [];
  ops({
    document: { getElementById: id => controls.get(id) },
    resetOps: () => calls.push('reset'),
    activateAddOp: () => calls.push('add'),
  }).wireOpControls();
  controls.get('clearOpsBtn').dispatch('click');
  controls.get('addOpGrid').dispatch('click');
  assert.deepEqual(calls, ['reset', 'add']);
});

test('solids view toggles share the state used to render and publish them', () => {
  const state = { autoRotate: false, showNormals: false, showIndices: true };
  const buttons = new Map(['toggleRotate', 'toggleNormals', 'toggleIndices']
    .map((id) => [id, fakeElement('button')]));
  const views = [];
  const context = {
    state,
    VIEW_TOGGLES: { toggleRotate: 'autoRotate', toggleNormals: 'showNormals', toggleIndices: 'showIndices' },
    document: { getElementById: (id) => buttons.get(id) },
    renderMesh: () => views.push({ ...state }),
    controls: { autoRotate: false },
  };
  context.updateToggles = scene(context).updateToggles;
  context.setAutoRotate = scene(context).setAutoRotate;
  scene(context).wireViewToggles();
  context.updateToggles();

  for (const id of ['toggleNormals', 'toggleIndices', 'toggleRotate']) buttons.get(id).dispatch('click');

  assert.deepEqual(views, [
    { autoRotate: false, showNormals: true, showIndices: true },
    { autoRotate: false, showNormals: true, showIndices: false },
  ]);
  assert.equal(context.controls.autoRotate, true);
  assert.equal(buttons.get('toggleNormals').getAttribute('aria-checked'), 'true');
  assert.equal(buttons.get('toggleIndices').classList.contains('is-on'), false);
  assert.equal(buttons.get('toggleRotate').classList.contains('is-on'), true);
});

test('queued topology edits validate the live result of earlier commits', async () => {
  const state = {base: 'cube', ops: [
    {op: 'truncate', params: {t: 0.5}}, {op: 'bevel', params: {t: 0.5}},
  ]};
  const queued = [];
  const checked = [];
  const messages = [];
  const updateOpParam = ops({
    state, opsRevision: 1,
    document: {getElementById: () => ({children: []})},
    scheduleUpdate: {cancel() {}}, queueCommit: task => queued.push(task),
    checkChain: async (base, candidate) => {
      checked.push(structuredClone(candidate));
      return {ok: candidate.filter(op => op.params.t !== 0.5).length <= 1,
        message: 'combined topology exceeds the limit'};
    },
    showGateMsg: message => messages.push(message), renderOps() {}, update() {},
  }).updateOpParam;
  updateOpParam(0, 't', '0.25', 1);
  updateOpParam(1, 't', '0.25', 1);
  assert.equal(queued.length, 2);
  for (const task of queued) await task();
  assert.deepEqual(checked.map(ops => ops.map(op => op.params.t)), [[0.25, 0.5], [0.25, 0.25]]);
  assert.deepEqual(state.ops.map(op => op.params.t), [0.25, 0.5]);
  assert.equal(messages.at(-1), 'rejected: combined topology exceeds the limit');
});

test('a topology edit discarded by an earlier commit says so', async () => {
  const page = createSolidsPage(undefined);
  setOps(page, [{op: 'bevel', params: {t: 0.5}}]);
  const queued = [];
  const notices = [];
  const scheduleUpdate = Object.assign(() => {}, {cancel() {}});
  const controller = createSolidsOpsController(page, {
    setOps: next => setOps(page, next), scheduleUpdate, queueCommit: task => queued.push(task),
    checkChain: async () => ({ok: true, message: ''}), renderOps() {}, update() {},
    showGateMsg: (message, options) => notices.push([message, options]),
  }, {document: {getElementById: () => ({children: []})}});
  const revision = page.doc.opsRevision;

  controller.addOp('dual');
  controller.updateOpParam(0, 't', '0.3', revision);
  for (const task of queued.splice(0)) await task();
  assert.deepEqual(page.doc.ops.map(({op}) => op), ['bevel', 'dual']);
  assert.equal(page.doc.ops[0].params.t, 0.5);
  assert.match(notices.at(-1)[0], /chain changed.*Repeat the edit/);
  assert.deepEqual(notices.at(-1)[1], {persist: false});

  notices.length = 0;
  controller.updateOpParam(0, 't', '0.3', page.doc.opsRevision);
  controller.updateOpParam(0, 't', '0.2', page.doc.opsRevision);
  for (const task of queued) await task();
  assert.equal(page.doc.ops[0].params.t, 0.2);
  assert.deepEqual(notices.map(([message]) => message), ['']);
});

test('a rejected topology edit preserves the next pending controls and focus', async () => {
  const state = {base: 'cube', ops: [
    {op: 'truncate', params: {t: 0.5}}, {op: 'bevel', params: {t: 0.5}},
  ]};
  const rows = state.ops.map(() => {
    const slider = {min: '0', max: '0.5'};
    const number = {};
    const row = {dataset: {key: 't'}, querySelector: selector => selector === 'input[type="range"]' ? slider : number};
    return {slider, number, querySelectorAll: () => [row]};
  });
  const document = {activeElement: rows[1].number, getElementById: () => ({children: rows})};
  const queued = [];
  let checks = 0;
  const controller = ops({
    state, opsRevision: 1, document, scheduleUpdate: {cancel() {}}, queueCommit: task => queued.push(task),
    checkChain: async () => ({ok: ++checks === 2, message: 'refused'}),
    syncSweepWarning: (item, op) => { item.warningValue = op.params.t; },
    showGateMsg() {}, update() {}, renderOps: () => assert.fail('replaced focused controls'),
  });
  controller.updateOpParam(0, 't', '0.25', 1);
  controller.updateOpParam(1, 't', '0.25', 1);
  for (const task of queued) {
    await task();
    assert.deepEqual(rows.map(row => [row.slider.value, row.number.value, row.warningValue]),
      [['0.5', '0.50', 0.5], ['0.25', '0.25', 0.25]]);
    assert.equal(document.activeElement, rows[1].number);
  }
  assert.deepEqual(state.ops.map(op => op.params.t), [0.5, 0.25]);
});

for (const action of ['addOp', 'removeOp', 'resetOps', 'reorderOp', 'updateOpParam']) {
  test(`successful ${action} clears a stale gate refusal before rendering`, async () => {
    const state = {base: 'cube', ops: [{op: 'truncate', params: {t: 0.3}}, {op: 'dual', params: {}}]};
    let queued;
    let notice = 'rejected: old operation';
    let updates = 0;
    const row = {querySelector: () => null, querySelectorAll: () => []};
    const context = {state, opsRevision: 1,
      currentMeshIsCurrent: false, currentMesh: null, seedOpParams: () => ({}),
      queueCommit: task => { queued = task; }, checkChain: async () => ({ok: true}),
      setOps: next => { state.ops = next; },
      showGateMsg: message => { notice = message; }, renderOps() {},
      update: () => { assert.equal(notice, ''); updates += 1; },
      document: {getElementById: () => ({children: [row, row]}), querySelector: () => null},
      window: {confirm: () => true},
      syncSweepWarning() {},
      scheduleUpdate: {cancel() {}},
    };
    const call = ops(context)[action];
    if (action === 'addOp') call('kis');
    else if (action === 'removeOp') call(0, 1);
    else if (action === 'reorderOp') call(0, 1, 1);
    else if (action === 'updateOpParam') call(0, 't', '0.5', 1);
    else call();
    await queued();
    assert.equal(updates, 1);
    assert.doesNotMatch(notice, /rejected/);
  });
}

test('an ordinary parameter edit clears a stale gate refusal before scheduling', () => {
  const state = {base: 'cube', ops: [{op: 'truncate', params: {t: 0.3}}]};
  let notice = 'rejected: old operation';
  let schedules = 0;
  ops({state, opsRevision: 1, document: {getElementById: () => ({children: []})},
    showGateMsg: message => { notice = message; },
    queueCommit: () => assert.fail('an ordinary edit needs no topology check'),
    scheduleUpdate: () => { assert.equal(notice, ''); schedules += 1; },
  }).updateOpParam(0, 't', '0.45', 1);
  assert.equal(state.ops[0].params.t, 0.45);
  assert.equal(schedules, 1);
});

for (const action of ['removeOp', 'reorderOp', 'restoreSolid']) {
  test(`a rejected ${action} leaves the live chain intact`, async () => {
    const state = {base: 'cube', ops: [{op: 'truncate', params: {t: 0.3}}, {op: 'dual', params: {}}]};
    const before = structuredClone(state);
    let queued;
    let notice;
    const context = {
      state, opsRevision: 1, window: {confirm: () => true},
      queueCommit: task => { queued = task; },
      checkChain: async () => ({ok: false, message: 'refused'}),
      showGateMsg: message => { notice = message; },
      setOps: () => assert.fail('replaced rejected chain'),
      applyRestore: () => assert.fail('restored rejected chain'),
      update: () => assert.fail('updated live mesh'),
    };
    if (action === 'restoreSolid') saved(context).restoreSolid({base: 'cube', ops: []});
    else if (action === 'removeOp') ops(context).removeOp(0, 1);
    else ops(context).reorderOp(0, 1, 1);
    await queued();
    assert.deepEqual(state, before);
    assert.equal(notice, 'rejected: refused');
  });
}

test('star thumbnails are load buttons while base solids retain radio selection', () => {
  const state = { base: 'cube' };
  const configure = bases({
    state, islamicStarPatterns: ['cube_hankin'], handleBaseSolidKeyDown() {}, selectBaseSolid() {},
  }).configureBaseSolidThumbnail;
  const cube = fakeElement('button');
  const tetrahedron = fakeElement('button');
  const star = fakeElement('button');
  configure(cube, 'cube');
  configure(tetrahedron, 'tetrahedron');
  configure(star, 'cube_hankin');
  assert.equal(cube.getAttribute('role'), 'radio');
  assert.equal(cube.getAttribute('aria-checked'), 'true');
  assert.equal(tetrahedron.getAttribute('aria-checked'), 'false');
  assert.equal(star.getAttribute('role'), null);
  assert.equal(star.getAttribute('aria-checked'), null);
  assert.equal(star.tabIndex, 0);
  state.base = 'tetrahedron';
  bases({
    state, document: { querySelectorAll(selector) {
      assert.equal(selector, '.thumb-btn[role="radio"]');
      return [cube, tetrahedron];
    } },
  }).highlightBaseSolid();
  assert.equal(cube.getAttribute('aria-checked'), 'false');
  assert.equal(tetrahedron.getAttribute('aria-checked'), 'true');
  assert.equal(star.getAttribute('aria-checked'), null);
});

test('a base with no radio leaves the first radio as the group tab stop', () => {
  const state = { base: 'cube_hankin' };
  const radios = ['cube', 'tetrahedron'].map(solid => {
    const radio = fakeElement('button');
    radio.dataset.solid = solid;
    radio.tabIndex = -1;
    return radio;
  });
  bases({
    state, document: { querySelectorAll: () => radios },
  }).highlightBaseSolid();
  assert.deepEqual(radios.map(radio => radio.tabIndex), [0, -1]);
  assert.deepEqual(radios.map(radio => radio.getAttribute('aria-checked')), ['false', 'false']);
});

test('status messages retain failures and clear confirmations', () => {
  const status = { innerText: '' };
  const timers = new Map();
  let nextTimer = 0;
  const showGateMsg = gate({
    gateMsgTimer: null,
    document: { getElementById: id => id === 'opGateMsg' ? status : null },
    setTimeout: (callback, delay) => {
      assert.ok(Number.isFinite(delay) && delay > 0);
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout: id => timers.delete(id),
  }).showGateMsg;

  showGateMsg('moved op', { persist: false });
  assert.equal(timers.size, 1);
  showGateMsg('import rejected: long failure reason');
  assert.equal(timers.size, 0);
  assert.equal(status.innerText, 'import rejected: long failure reason');

  showGateMsg('imported 1 solid', { persist: false });
  assert.equal(timers.size, 1);
  timers.values().next().value();
  assert.equal(status.innerText, '');
});

test('parameter changes from removed or reordered rows cannot edit the replacement', () => {
  const state = { ops: [] };
  const updateOpParam = ops({ state, opsRevision: 2,
    document: {getElementById: () => ({children: []})},
    scheduleUpdate: {cancel() {}},
    queueCommit: () => assert.fail('queued an edit from a stale row'),
  }).updateOpParam;
  assert.doesNotThrow(() => updateOpParam(3, 't', '0.5', 1));
  state.ops.push({ op: 'truncate', params: { t: 0.1 } });
  updateOpParam(0, 't', '0.5', 1);
  assert.equal(state.ops[0].params.t, 0.1);
  assert.doesNotThrow(() => updateOpParam(3, 't', '0.5', 2));
});

test('arena polling retries ordinary failures and stops cleanly on an engine halt', () => {
  const error = new Error('bridge refused');
  const scheduled = [];
  const warnings = [];
  let halted = false;
  const context = {
    arenaMetricsTimer: 5,
    meshOpsWasm: { getArenaMetrics() { throw error; } },
    engineTrapped: (caught) => { assert.equal(caught, error); return halted; },
    console: { warn: (...args) => warnings.push(args) },
    setTimeout: (callback, delay) => { scheduled.push([callback, delay]); return 6; },
  };
  const poll = engine(context).updateArenaMetrics;
  assert.doesNotThrow(poll);
  assert.equal(scheduled.length, 1);
  assert.ok(scheduled[0][1] > 0);
  assert.equal(warnings.length, 1);
  halted = true;
  assert.doesNotThrow(poll);
  assert.equal(scheduled.length, 1);
  assert.equal(context.arenaMetricsTimer, null);
});

for (const [count, index, expected] of [[3, 1, 1], [3, 2, 1], [1, 0, 'add']]) {
  test(`removing op ${index} of ${count} restores keyboard focus`, async () => {
    const state = { ops: Array.from({ length: count }, () => ({ op: 'ambo', params: {} })) };
    let pending;
    let focused;
    const rows = () => state.ops.map((op, i) => ({
      querySelector: (selector) => {
        assert.equal(selector, '.remove-op-btn');
        return { focus: () => { focused = i; } };
      },
    }));
    const removeOp = ops({
      state, opsRevision: 1, queueCommit: (fn) => { pending = fn(); },
      checkChain: async () => ({ ok: true }), setOps: (ops) => { state.ops = ops; },
      renderOps() {}, update() {}, showGateMsg() {},
      document: {
        getElementById: (id) => {
          assert.equal(id, 'opsList');
          return { children: rows() };
        },
        querySelector: (selector) => {
          assert.equal(selector, '#addOpGrid [data-op]:not(:disabled)');
          return { focus: () => { focused = 'add'; } };
        },
      },
    }).removeOp;
    removeOp(index, 1);
    await pending;
    assert.equal(state.ops.length, count - 1);
    assert.equal(focused, expected);
  });
}

for (const [from, to, direction] of [[0, 1, 'down'], [2, 1, 'up'], [1, 2, 'up'], [1, 0, 'down']]) {
  test(`reordering an op from ${from} to ${to} retains the ${direction} button as the usable direction`, async () => {
    const state = {base: 'cube', ops: ['dual', 'ambo', 'kis'].map(op => ({op, params: {}}))};
    const moved = state.ops[from].op;
    let queued;
    let focused;
    const rows = () => state.ops.map((op, index) => {
      const row = fakeElement('div');
      for (const name of ['up', 'down']) {
        const button = fakeElement('button');
        button.className = `move-op-btn move-op-${name}`;
        button.disabled = name === 'up' ? index === 0 : index === state.ops.length - 1;
        button.focus = () => { focused = name; };
        row.appendChild(button);
      }
      return row;
    });
    const reorder = ops({
      state, opsRevision: 1, queueCommit: fn => { queued = fn; },
      checkChain: async () => ({ok: true}), setOps: ops => { state.ops = ops; },
      renderOps() {}, update() {}, showGateMsg() {},
      document: {getElementById: () => ({children: rows()})},
    }).reorderOp;
    reorder(from, to, 1);
    await queued();
    assert.equal(state.ops[to].op, moved);
    assert.equal(focused, direction);
  });
}

function gateSweep(refresh) {
  const buttons = ['ambo', 'meta'].map(op => {
    const button = fakeElement('button');
    button.dataset.op = op;
    return button;
  });
  const messages = [];
  const view = gate({
    wasmModule: {}, state: { base: 'cube', ops: [] }, opGate: { refresh },
    document: {
      querySelectorAll: () => buttons,
      getElementById: () => ({ textContent: 'Mesh limit exceeded' }),
    },
    showGateMsg: message => messages.push(message),
  });
  return { view, buttons, messages };
}

test('an incomplete gate sweep keeps prior blocks and applies newly found ones', async () => {
  const { view, buttons } = gateSweep(async () => ({
    blocked: new Set(['meta']), complete: false, abandoned: false,
  }));
  view.setOpBlocked(buttons[0], 'Mesh limit exceeded');
  await view.refreshOpGating();
  for (const button of buttons) assert.equal(button.getAttribute('aria-disabled'), 'true');
});

for (const outcome of ['abandoned', 'failed']) test(`${outcome} gate sweeps open all operations and show a notice`, async (t) => {
  if (outcome === 'failed') t.mock.method(console, 'error', () => {});
  const { view, buttons, messages } = gateSweep(async () => {
    if (outcome === 'failed') throw new Error('Sweep failed');
    return { blocked: new Set(), complete: false, abandoned: true };
  });
  for (const button of buttons) view.setOpBlocked(button, 'Mesh limit exceeded');
  await view.refreshOpGating();
  for (const button of buttons) {
    assert.equal(button.getAttribute('aria-disabled'), null);
    assert.equal(button.disabled, false);
  }
  assert.ok(messages.at(-1));
});

for (const op of ['ambo', 'meta']) test(`${op} gate preserves authored descriptions`, async () => {
  const authored = op === 'meta' ? 'tip-meta' : '';
  const reason = 'Would exceed an engine mesh limit from the shared description';
  const attributes = new Map(authored ? [['aria-describedby', authored]] : []);
  const button = {
    dataset: { op }, disabled: false,
    setAttribute: (key, value) => attributes.set(key, value),
    getAttribute: (key) => attributes.get(key),
    removeAttribute: (key) => attributes.delete(key),
  };
  const messages = [];
  const added = [];
  const context = {
    wasmModule: {}, state: { base: 'cube', ops: [] }, currentMesh: {}, currentMeshIsCurrent: true,
    document: {
      querySelectorAll: () => [button],
      getElementById: (id) => { assert.equal(id, 'opBlockedReason'); return { textContent: reason }; },
    },
    opGate: { refresh: async () => ({ blocked: new Set([op]), complete: true }) },
    showGateMsg: (message) => messages.push(message), addOp: (op) => added.push(op),
  };
  context.setOpBlocked = gate(context).setOpBlocked;
  await gate(context).refreshOpGating();
  assert.equal(button.disabled, false);
  assert.equal(attributes.get('aria-disabled'), 'true');
  assert.equal(button.title, reason);
  assert.equal(attributes.get('aria-describedby'), [authored, 'opBlockedReason'].filter(Boolean).join(' '));
  ops(context).activateAddOp({ target: { closest: () => button } });
  assert.equal(added.length, 0);
  assert.match(messages[0], /exceed an engine mesh limit/);
  gate(context).openOpGate('validator unavailable');
  assert.equal(attributes.has('aria-disabled'), false);
  assert.equal(attributes.get('aria-describedby') ?? '', authored);
  ops(context).activateAddOp({ target: { closest: () => button } });
  assert.deepEqual(added, [op]);
});

test('thumbnail build errors stay in the thumbnail status area', () => {
  const status = { textContent: '' };
  const show = engine({ console: { error() {} },
    document: { getElementById: (id) => { assert.equal(id, 'thumbnailStatus'); return status; } } }).showThumbnailError;
  show('Thumbnail for cube failed');
  assert.equal(status.textContent, 'Thumbnail for cube failed');
});

test('index cap notice changes only on entry and exit without touching gate feedback', () => {
  let value = '';
  const writes = [];
  const notice = { get textContent() { return value; },
    set textContent(text) { writes.push(text); value = text; } };
  const cap = 1000;
  const update = scene({ MAX_INDEX_LABELS: cap,
    document: { getElementById: (id) => { assert.equal(id, 'indexLabelNotice'); return notice; } } }).updateIndexLabelNotice;
  update(true);
  update(true);
  update(false);
  assert.equal(writes.length, 2);
  assert.ok(writes[0].includes(String(cap)), 'the notice names the vertex cap');
  assert.equal(writes[1], '');
});

test('canvas tap ignores cancelled gestures, drags and pinches, and detaches on teardown', () => {
  const canvas = fakeElement('canvas');
  let teardown;
  let toggles = 0;
  scene({ state: { autoRotate: false },
    setAutoRotate: () => toggles++, onPageTeardown: (fn) => { teardown = fn; } }).wireCanvasTap(canvas);
  const pointer = { pointerId: 1, isPrimary: true, button: 0, clientX: 10, clientY: 10 };
  canvas.dispatch('pointerdown', pointer);
  canvas.dispatch('pointercancel', pointer);
  canvas.dispatch('pointerup', pointer);
  assert.equal(toggles, 0);
  canvas.dispatch('pointerdown', pointer);
  canvas.dispatch('pointermove', { ...pointer, clientX: 30 });
  canvas.dispatch('pointerup', pointer);
  assert.equal(toggles, 0);
  const second = { ...pointer, pointerId: 2, isPrimary: false, clientX: 30 };
  canvas.dispatch('pointerdown', pointer);
  canvas.dispatch('pointerdown', second);
  canvas.dispatch('pointermove', { ...second, clientX: 50 });
  canvas.dispatch('pointerup', second);
  canvas.dispatch('pointerup', pointer);
  assert.equal(toggles, 0);
  canvas.dispatch('pointerdown', pointer);
  canvas.dispatch('pointerup', pointer);
  assert.equal(toggles, 1);
  teardown();
  assert.deepEqual(canvas.listeners, []);
});

test('loading a star pattern over several ops requires confirmation', async () => {
  const ops = [{ op: 'ambo', params: {} }, { op: 'dual', params: {} }];
  const state = { base: 'cube', ops };
  let confirmed = false;
  const prompts = [];
  let queued;
  const select = bases({
    state, islamicStarPatterns: ['cube_hankin'], queueCommit: (fn) => { queued = fn; },
    window: { confirm: (message) => { prompts.push(message); return confirmed; } },
    meshOpsWasm: { getRecipe: () => ({ seed: 'icosahedron', ops: [] }) },
    formatSolidName: (key) => key, opsFromRecipe: () => [],
    checkChain: async () => ({ ok: true }), setOps: (next) => { state.ops = next; },
    showGateMsg() {}, renderOps() {}, update() {}, renderBaseSolid() {}, highlightBaseSolid() {},
  }).selectBaseSolid;
  select('cube_hankin');
  await queued();
  assert.equal(prompts.length, 1);
  assert.equal(state.ops, ops);
  assert.equal(state.base, 'cube');
  confirmed = true;
  select('cube_hankin');
  await queued();
  assert.deepEqual(state.ops, []);
  assert.equal(state.base, 'icosahedron');
});

test('an unavailable validator preserves the chain and accepts an explicit retry after recovery', async () => {
  let queued;
  let spawns = 0;
  let updates = 0;
  const state = {base: 'cube', ops: []};
  const messages = [];
  const {Mod} = fakeModule();
  const validator = createChainValidator(async () => {
    if (spawns++ === 0) throw new Error('no wasm');
    return Mod;
  });
  const actions = ops({state,
    queueCommit: (fn) => { queued = fn; }, checkChain: validator.checkChain,
    setOps: (next) => { state.ops = next; }, renderOps() {},
    showGateMsg: (message) => messages.push(message), update: () => { updates++; },
  });

  actions.addOp('dual');
  await queued();
  assert.deepEqual(state.ops, []);
  assert.equal(updates, 0);
  assert.match(messages.at(-1), /Validator unavailable.*not applied.*Retry/);

  actions.addOp('dual');
  await queued();
  assert.deepEqual(state.ops, [{op: 'dual', params: {}}]);
  assert.equal(updates, 1);
  assert.equal(messages.at(-1), '');
  assert.equal(spawns, 2);
});

test('a refused topology tick repaints the restored chain', async () => {
  let queued;
  const painted = [];
  const state = { base: 'cube', ops: [{ op: 'truncate', params: { t: 0.4 } }] };
  const context = {
    state, opsRevision: 1,
    document: { getElementById: () => ({ children: [] }) },
    scheduleUpdate: { cancel() {} }, queueCommit: (fn) => { queued = fn; },
    checkChain: async () => ({ ok: false, message: 'too large' }),
    showGateMsg() {}, renderOps() {}, update: () => painted.push(state.ops[0].params.t),
  };
  ops(context).updateOpParam(0, 't', '0.5', 1);
  assert.equal(state.ops[0].params.t, 0.4, 'pending topology never reaches live state');
  await queued();
  assert.equal(state.ops[0].params.t, 0.4);
  assert.deepEqual(painted, [0.4]);
});

test('typed operation parameters snap and clamp before scheduling the render', () => {
  const state = {base: 'cube', ops: [{op: 'chamfer', params: {t: 0.3}}]};
  let schedules = 0;
  const context = {state, currentMesh: {}, currentMeshIsCurrent: true, opsRevision: 1,
    document: {getElementById: () => ({children: []})},
    scheduleUpdate: () => { schedules += 1; }, showGateMsg() {},
  };
  const update = ops(context).updateOpParam;
  update(0, 't', '1000', 1);
  let notice;
  saved({...context, showGateMsg: message => { notice = message; }}).saveSolid();
  assert.match(notice, /no successful preview/);
  assert.equal(state.ops[0].params.t, OP_DEFS.chamfer.params.t.max);
  assert.equal(schedules, 1);
  update(0, 't', '0.334', 1);
  assert.equal(state.ops[0].params.t, 0.33);
  assert.equal(schedules, 2);
  update(0, 't', 'abc', 1);
  assert.equal(state.ops[0].params.t, 0.33);
  assert.equal(schedules, 2);
});

test('an accepted topology tick keeps the focused input and publishes after validation', async () => {
  let queued;
  let resolveCheck;
  const state = { base: 'cube', ops: [{ op: 'truncate', params: { t: 0.4 } }] };
  const painted = [];
  const context = {
    state, opsRevision: 1,
    document: { getElementById: () => ({ children: [] }) },
    scheduleUpdate: { cancel() {} }, queueCommit: (fn) => { queued = fn; },
    checkChain: async (base, ops) => {
      assert.equal(ops[0].params.t, 0.5);
      return new Promise((resolve) => { resolveCheck = resolve; });
    },
    showGateMsg() {}, renderOps() { assert.fail('accepted parameter edits must retain the control nodes'); }, update: () => painted.push(state.ops[0].params.t),
  };
  ops(context).updateOpParam(0, 't', '0.5', 1);
  const pending = queued();
  context.update();
  assert.deepEqual(painted, [0.4]);
  resolveCheck({ ok: true });
  await pending;
  assert.deepEqual(painted, [0.4, 0.5]);
});

test('a topology edit accepted after the row was rebuilt updates the replacement', async () => {
  const list = fakeElement('div', {connected: true});
  const state = {base: 'cube', ops: [{op: 'truncate', params: {t: 0.49}}]};
  const {promise, resolve} = Promise.withResolvers();
  let queued;
  const controller = ops({
    state, opsRevision: 1, document: {getElementById: () => list},
    buildOpRow: op => Object.assign(fakeElement('input'), {value: String(op.params.t)}),
    scheduleUpdate: {cancel() {}}, queueCommit: task => { queued = task; },
    checkChain: () => promise, showGateMsg() {}, update() {},
  });
  controller.renderOps();
  controller.updateOpParam(0, 't', '0.5', 1);
  const pending = queued();
  controller.renderOps();
  assert.equal(list.children[0].value, '0.49');
  resolve({ok: true});
  await pending;
  assert.equal(list.children[0].value, '0.5');
});

test('a topology commit cannot overwrite an edit returning to the same value', async () => {
  let queued;
  let resolveCheck;
  const state = { base: 'cube', ops: [{ op: 'truncate', params: { t: 0.49 } }] };
  const context = {
    state, opsRevision: 1,
    document: { getElementById: () => ({ children: [] }) },
    scheduleUpdate: Object.assign(() => {}, { cancel() {} }),
    queueCommit: (fn) => { queued = fn; },
    checkChain: () => new Promise((resolve) => { resolveCheck = resolve; }),
    showGateMsg() {}, renderOps() {}, update() {},
  };
  const edit = ops(context).updateOpParam;
  edit(0, 't', '0.5', 1);
  const pending = queued();
  edit(0, 't', '0.49', 1);
  resolveCheck({ ok: true });
  await pending;
  assert.equal(state.ops[0].params.t, 0.49);
});


test('a failed rebuild invalidates cached mesh metadata and prevents saving', () => {
  const messages = [];
  const previous = { vertices: [], faces: [] };
  const context = {
    currentMesh: previous, currentMeshIsCurrent: true,
    wasmModule: {}, meshOpsWasm: {}, state: { base: 'cube', ops: [{ op: 'dual' }] },
    buildContext: () => ({}), buildChainMesh: () => null,
    showGateMsg: message => messages.push(message),
  };
  engine(context).update();
  assert.equal(context.currentMeshIsCurrent, false);
  assert.equal(context.currentMesh, previous);
  saved(context).saveSolid();
  assert.match(messages[0], /no successful preview/);
});

test('view-only renders preserve a classification failure until the mesh is rebuilt', () => {
  const meshData = { vertices: [], faces: [] };
  const stats = fakeElement();
  const canvas = fakeElement();
  const failures = [];
  const context = {
    currentMesh: null, currentMeshIsCurrent: false,
    currentFaceClasses: null, currentClassifyFailure: null,
    wasmModule: {}, meshOpsWasm: {},
    state: { base: 'cube', ops: [{ op: 'dual' }], showIndices: false },
    buildContext: () => ({}),
    buildChainMesh: () => ({ meshData, faceClasses: null, classifyFailure: failure }),
    refreshOpGating: async () => {},
    console: { error: (message) => failures.push(message) },
    meshRenderer: { render: () => ({ edgeCount: 0, labelsBuilt: false }) },
    document: { getElementById: (id) => id === 'canvas' ? canvas : stats },
    updateIndexLabelNotice() {},
    renderBaseSolid() {},
    meshStatsLine: () => 'Mesh stats',
    meshCanvasLabel: () => 'Mesh canvas',
    formatSolidName: String,
  };
  let failure = 'Face classification failed: invalid topology';
  context.renderMesh = scene(context).renderMesh;
  const update = engine(context).update;

  update();
  assert.equal(stats.textContent, failure);
  context.renderMesh();
  assert.equal(stats.textContent, failure);
  assert.deepEqual(failures, [failure]);
  assert.equal(canvas.getAttribute('aria-label'), 'Mesh canvas');

  failure = null;
  update();
  assert.equal(stats.textContent, 'Mesh stats');
});

test('queued hankin seeds its angle from the preceding committed mesh', async () => {
  const state = { base: 'cube', ops: [] };
  const queued = [];
  const triangle = { vertices: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 },
    { x: 0.5, y: Math.sqrt(3) / 2, z: 0 }], faces: [[0, 1, 2]] };
  const square = { vertices: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 },
    { x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }], faces: [[0, 1, 2, 3]] };
  const context = {
    state, currentMeshIsCurrent: true, currentMesh: square,
    queueCommit: (fn) => queued.push(fn),
    checkChain: async () => ({ ok: true }),
    setOps: (ops) => { state.ops = ops; }, renderOps() {},
    update: () => { context.currentMesh = triangle; },
    showGateMsg: (message) => assert.equal(message, ''),
  };
  const addOp = ops(context).addOp;
  addOp('kis');
  addOp('hankin');
  assert.equal(state.ops.length, 0);
  for (const task of queued) await task();
  assert.equal(state.ops[1].params.angle, 30);
});

test('two adds queued at one below the op cap commit only the first', async () => {
  const state = { base: 'cube', ops: Array.from({ length: MAX_RECIPE_STEPS - 1 }, () => ({ op: 'dual', params: {} })) };
  const queued = [];
  const messages = [];
  let validations = 0;
  const addOp = ops({
    state, currentMeshIsCurrent: false, currentMesh: null,
    seedOpParams: () => ({}), queueCommit: (fn) => queued.push(fn),
    checkChain: async () => { validations++; return { ok: true }; },
    setOps: (ops) => { state.ops = ops; }, renderOps() {}, update() {},
    showGateMsg: (message) => messages.push(message),
  }).addOp;
  addOp('dual');
  addOp('dual');
  assert.equal(queued.length, 2);
  for (const task of queued) await task();
  assert.equal(state.ops.length, MAX_RECIPE_STEPS);
  assert.equal(validations, 1);
  assert.deepEqual(messages, ['', `rejected: a chain carries at most ${MAX_RECIPE_STEPS} ops`]);
  assert.equal(savedChainShapeError(state.base, state.ops), null);
});

function baseSelectContext(overrides = {}) {
  const calls = [];
  const queued = [];
  const context = {
    state: { base: 'cube', ops: [{ op: 'dual', params: {} }] },
    islamicStarPatterns: ['star'],
    meshOpsWasm: { getRecipe: () => ({ seed: 'dodecahedron', ops: [{ op: 'hankin', param: 1, twist: 0 }] }) },
    opsFromRecipe: (steps) => steps.map(({ op }) => ({ op, params: { angle: 57 } })),
    formatSolidName: (name) => name,
    queueCommit: (fn) => queued.push(fn),
    checkChain: async () => ({ ok: true }),
    showGateMsg: (message) => calls.push(['msg', message]),
    setOps: (ops) => { context.state.ops = ops; calls.push(['setOps']); },
    renderOps: () => calls.push(['renderOps']),
    update: () => calls.push(['update']),
    renderBaseSolid() {}, highlightBaseSolid() {},
    ...overrides,
  };
  return { context, calls, run: async () => { for (const task of queued.splice(0)) await task(); } };
}

test('a simple base keeps the op stack and clears an earlier rejection', async () => {
  const { context, calls, run } = baseSelectContext();
  let highlights = 0;
  context.highlightBaseSolid = () => { highlights++; };
  const select = bases(context).selectBaseSolid;
  context.checkChain = async () => ({ ok: false, message: 'overflow' });
  select('tetrahedron');
  await run();
  assert.equal(context.state.base, 'cube');
  assert.equal(highlights, 1);
  assert.match(calls.at(-1)[1], /^rejected: the op stack fails on this solid/);

  context.checkChain = async () => ({ ok: true });
  select('octahedron');
  await run();
  assert.equal(context.state.base, 'octahedron');
  assert.deepEqual(context.state.ops, [{ op: 'dual', params: {} }]);
  assert.ok(calls.some(([kind, message]) => kind === 'msg' && message === ''));
  assert.ok(!calls.some(([kind]) => kind === 'setOps'));
});

test('a star pattern replaces the base and op stack with its authored chain', async () => {
  const { context, calls, run } = baseSelectContext();
  const validated = [];
  context.checkChain = async (base, ops) => { validated.push([base, ops]); return { ok: true }; };
  bases(context).selectBaseSolid('star');
  await run();
  assert.equal(context.state.base, 'dodecahedron');
  assert.deepEqual(context.state.ops, [{ op: 'hankin', params: { angle: 57 } }]);
  assert.deepEqual(validated, [['dodecahedron', context.state.ops]]);
  assert.ok(calls.some(([kind]) => kind === 'renderOps'));
});

test('a star pattern without a recipe leaves the chain alone', async () => {
  const { context, calls, run } = baseSelectContext({ meshOpsWasm: { getRecipe: () => null } });
  bases(context).selectBaseSolid('star');
  await run();
  assert.equal(context.state.base, 'cube');
  assert.match(calls.at(-1)[1], /no authored chain/);
});

test('base-solid arrows focus and select the next radio', () => {
  const choices = ['cube', 'tetrahedron', 'octahedron'].map(solid => ({
    dataset: { solid }, tabIndex: solid === 'cube' ? 0 : -1,
    focus() { focused = solid; }, click() { selected = solid; },
  }));
  let focused;
  let selected;
  let prevented = 0;
  const keydown = bases({
    document: { querySelectorAll(selector) {
      assert.equal(selector, '.thumb-btn[role="radio"]');
      return choices;
    } },
  }).handleBaseSolidKeyDown;
  keydown({ key: 'ArrowLeft', currentTarget: choices[0], preventDefault() { prevented++; } });
  assert.equal(focused, 'octahedron');
  assert.equal(selected, 'octahedron');
  assert.deepEqual(choices.map(choice => choice.tabIndex), [-1, -1, 0]);
  keydown({ key: 'ArrowRight', currentTarget: choices[2], preventDefault() { prevented++; } });
  assert.equal(focused, 'cube');
  assert.equal(selected, 'cube');
  assert.deepEqual(choices.map(choice => choice.tabIndex), [0, -1, -1]);
  keydown({ key: 'Enter', currentTarget: choices[0], preventDefault: assert.fail });
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
    keydown({ key: 'ArrowLeft', [modifier]: true, currentTarget: choices[0], preventDefault: assert.fail });
    assert.equal(focused, 'cube');
    assert.equal(selected, 'cube');
  }
  assert.equal(prevented, 2);
});


test('base-solid arrows can continue from a refused radio', async () => {
  const radios = Array.from({length: 3}, () => fakeElement('button'));
  const document = {
    activeElement: radios[0],
    querySelectorAll: () => radios,
    querySelector: () => radios.find(radio => radio.getAttribute('aria-checked') === 'true'),
  };
  const {context, run} = baseSelectContext({
    document,
    checkChain: async (base) => ({ok: base !== 'tetrahedron', message: 'overflow'}),
  });
  delete context.highlightBaseSolid;
  const picker = bases(context);
  ['cube', 'tetrahedron', 'octahedron'].forEach((base, index) => {
    const radio = radios[index];
    radio.focus = () => { document.activeElement = radio; };
    radio.click = () => radio.dispatch('click');
    picker.configureBaseSolidThumbnail(radio, base);
  });
  const next = async () => {
    document.activeElement.dispatch('keydown', {key: 'ArrowRight'});
    await run();
  };

  await next();
  assert.equal(context.state.base, 'cube');
  assert.equal(document.activeElement.dataset.solid, 'tetrahedron');
  assert.deepEqual(radios.map(radio => radio.tabIndex), [0, -1, -1]);

  await next();
  assert.equal(context.state.base, 'octahedron');
  assert.equal(document.activeElement.dataset.solid, 'octahedron');
  assert.deepEqual(radios.map(radio => radio.tabIndex), [-1, -1, 0]);
});

test('replacing the op list invalidates row revisions and pending parameter edits', () => {
  const page = createSolidsPage(undefined);
  page.doc.parameterEdits.set('tick', Symbol());
  const next = [{op: 'dual', params: {}}];
  setOps(page, next);
  assert.equal(page.doc.ops, next);
  assert.equal(page.doc.opsRevision, 1);
  assert.equal(page.doc.parameterEdits.size, 0);
});


test('off-band operation sliders retain their rendered range across edits', () => {
  const state = {base: 'cube', ops: [{op: 'truncate', params: {t: 0.87266463}}]};
  const slider = {min: '0', max: '0.8727', value: ''};
  const input = {value: ''};
  const row = {dataset: {key: 't'},
    querySelector: selector => selector.includes('range') ? slider : input};
  const item = {querySelectorAll: () => [row]};
  const edit = ops({state, opsRevision: 1,
    formatParamValue: String, syncSweepWarning() {},
    document: {getElementById: () => ({children: [item]})},
    scheduleUpdate() {}, showGateMsg() {},
  }).updateOpParam;
  edit(0, 't', '0.7', 1);
  edit(0, 't', '0.8', 1);
  assert.equal(state.ops[0].params.t, 0.8);
  assert.equal(slider.value, '0.8');
});

test('invalid input restores the authored warning and resumes a canceled mesh update', async () => {
  const state = {base: 'cube', ops: [{op: 'truncate', params: {t: 0.4}}]};
  const scheduled = [];
  const scheduleUpdate = Object.assign(() => scheduled.push('update'),
    {cancel: () => scheduled.push('cancel')});
  const warnings = [];
  const queued = [];
  const controller = ops({
    state, opsRevision: 1, currentMeshIsCurrent: false,
    document: {getElementById: () => ({children: [{querySelectorAll: () => []}]})},
    scheduleUpdate, queueCommit: task => queued.push(task),
    checkChain: () => assert.fail('a superseded edit cannot validate'),
    syncSweepWarning: (row, op) => warnings.push(op.params.t),
  });
  controller.updateOpParam(0, 't', '0.5', 1);
  controller.updateOpParam(0, 't', '', 1);
  await queued[0]();
  assert.deepEqual(scheduled, ['cancel', 'update']);
  assert.deepEqual(warnings, [0.5, 0.4]);
  assert.equal(state.ops[0].params.t, 0.4);
});

function mockTimer(t) {
  return t.mock.method(globalThis, 'setTimeout', function(callback, delay) {
    assert.equal(this, globalThis);
    if (delay === undefined) callback();
    return 7;
  });
}

test('engine metrics schedule with the global timer receiver', (t) => {
  const timer = mockTimer(t);
  const page = createSolidsPage(undefined);
  const arena = {lifetime_high_water_mark: 1024, capacity: 2048};
  page.engine.meshOpsWasm = {getArenaMetrics: () => ({tooling_arena: arena,
    tooling_scratch_a: arena, tooling_scratch_b: arena})};
  const stats = fakeElement('p');
  const engine = createSolidsEngine(page, {engineTrapped: () => false}, {
    document: {getElementById: () => stats},
  });
  engine.updateArenaMetrics();
  assert.equal(page.engine.arenaMetricsTimer, 7);
  assert.match(stats.innerText, /^Lifetime peaks · Live .*Scratch A .*Scratch B/);
  assert.equal(timer.mock.callCount(), 1);
});

test('base thumbnails yield with the global timer receiver', async (t) => {
  const timer = mockTimer(t);
  const page = createSolidsPage(undefined);
  page.registry.simpleSolids = ['cube'];
  const disposals = [];
  const abort = new AbortController();
  abort.abort();
  const actions = {
    createThumbnailScene: () => ({
      offRenderer: {dispose() {}, forceContextLoss() {}},
      mat: {dispose() {}}, lineMat: {dispose() {}},
      thumbRenderer: {disposeGeometry: () => disposals.push('geometry')},
    }),
  };
  const bases = createSolidsBasePicker(page, actions, {
    document: {getElementById: () => fakeElement('div')},
  });
  await bases.generateThumbnails(abort.signal);
  assert.equal(timer.mock.callCount(), 1);
  assert.deepEqual(disposals, ['geometry']);
});

test('gate messages schedule and cancel with the global timer receiver', (t) => {
  const timer = mockTimer(t);
  const cancel = t.mock.method(globalThis, 'clearTimeout', function() {
    assert.equal(this, globalThis);
  });
  const page = createSolidsPage(undefined);
  const stats = fakeElement('p');
  const gate = createSolidsOpGateView(page, {}, {document: {getElementById: () => stats}});
  gate.showGateMsg('accepted', {persist: false});
  assert.equal(stats.innerText, 'accepted');
  assert.equal(timer.mock.callCount(), 1);
  assert.deepEqual(cancel.mock.calls.map(call => call.arguments), [[null]]);
});

test('topology edits clone with the global receiver', async (t) => {
  const clone = mockClone(t);
  const page = createSolidsPage(undefined);
  page.doc.ops = [{op: 'truncate', params: {t: 0.4}}];
  let queued;
  const edits = {queueCommit: callback => { queued = callback; },
    checkChain: async () => ({ok: true}), showGateMsg() {}, update() {},
    scheduleUpdate: {cancel() {}}};
  const operations = createSolidsOpsController(page, edits, {
    document: {getElementById: () => ({children: []}), activeElement: null},
  });
  operations.updateOpParam(0, 't', '0.5', page.doc.opsRevision);
  await queued();
  assert.equal(page.doc.ops[0].params.t, 0.5);
  assert.equal(clone.mock.callCount(), 1);
});

test('thumbnail generation publishes base and star previews and releases aborted or refused builds', async () => {
  for (const mode of ['complete', 'aborted', 'halted', 'refused']) {
    const page = createSolidsPage(undefined);
    page.registry.simpleSolids = ['cube'];
    page.registry.islamicStarPatterns = ['star'];
    page.engine.meshOpsWasm = mode === 'halted' ? null : {};
    const nodes = new Map(['baseSolids', 'starPatterns', 'baseThumb', 'baseTitle']
      .map(id => [id, fakeElement('div')]));
    const builds = [];
    const renderings = [];
    const disposals = [];
    const sizes = [];
    class ThumbnailRenderer {
      domElement = {toDataURL: () => `data:thumbnail-${builds.at(-1)}`};
      setSize(...size) { sizes.push(size); }
      setClearColor(color, alpha) { assert.equal(color, 0); assert.equal(alpha, 0); }
      render(scene, camera) {
        assert.equal(scene.children.length, 2);
        assert.equal(camera.aspect, 1);
        renderings.push('scene');
      }
      dispose() { disposals.push('renderer'); }
      forceContextLoss() { disposals.push('context'); }
    }
    const actions = {buildContext: () => ({}), showThumbnailError() {}};
    let materials;
    Object.assign(actions, createSolidsBasePicker(page, actions, {
      document: {getElementById: id => nodes.get(id), createElement: fakeElement,
        querySelectorAll: () => nodes.get('baseSolids').children},
      THREE: {...THREE, WebGLRenderer: ThumbnailRenderer},
      setTimeout: callback => callback(),
      buildBaseMesh(key) {
        builds.push(key);
        return mode === 'refused' ? null : {vertices: [], faces: []};
      },
      createMeshRenderer(context) {
        materials = context.materials;
        materials.face.addEventListener('dispose', () => disposals.push('face'));
        materials.edge.addEventListener('dispose', () => disposals.push('edge'));
        return {render(mesh, view, classes) {
          assert.equal(view.showFaces, true);
          assert.equal(view.showIndices, false);
          assert.equal(classes, null);
          renderings.push('mesh');
        }, disposeGeometry: () => disposals.push('geometry')};
      },
    }));
    const abort = new AbortController();
    if (mode === 'aborted') abort.abort();
    await actions.generateThumbnails(abort.signal);
    assert.equal(sizes.length, 1);
    assert.equal(sizes[0].length, 2);
    assert.ok(sizes[0].every((dimension) => Number.isInteger(dimension) && dimension > 0));
    assert.equal(materials.face, materials.faceColorize);
    assert.deepEqual(disposals, ['geometry', 'face', 'edge', 'renderer', 'context']);
    const completed = mode === 'complete';
    assert.deepEqual(builds, ['complete', 'refused'].includes(mode) ? ['cube', 'star'] : []);
    assert.deepEqual(renderings, completed ? ['mesh', 'scene', 'mesh', 'scene'] : []);
    assert.equal(nodes.get('baseSolids').children.length, completed ? 1 : 0);
    assert.equal(nodes.get('starPatterns').children.length, completed ? 1 : 0);
    if (completed) {
      assert.equal(nodes.get('baseThumb').src, page.registry.baseThumbnails.cube);
      assert.equal(nodes.get('baseSolids').children[0].getAttribute('aria-checked'), 'true');
      assert.equal(nodes.get('starPatterns').children[0].getAttribute('role'), null);
      actions.renderBaseSolid();
      assert.equal(nodes.get('baseTitle').title, 'Cube');
      page.doc.base = 'unloaded';
      nodes.get('baseThumb').setAttribute('src', 'stale');
      actions.renderBaseSolid();
      assert.equal(nodes.get('baseThumb').getAttribute('src'), null);
    }
  }
});

test('engine stand-down drops live handles and freezes editing while retaining error reporting', () => {
  const page = createSolidsPage(undefined);
  const controls = [fakeElement('button'), fakeElement('input')];
  const stats = fakeElement('p');
  const thumbnails = fakeElement('p');
  const failures = [];
  const actions = {scheduleUpdate: {cancel: () => failures.push('cancel')}};
  Object.assign(actions, createSolidsEngine(page, actions, {
    document: {querySelectorAll: () => controls,
      getElementById: id => id === 'meshStats' ? stats : thumbnails},
    showFatalError: message => failures.push(message),
    console: {error() {}, warn() {}},
  }));
  page.engine.wasmModule = {};
  page.engine.meshOpsWasm = {};
  const context = actions.buildContext();
  assert.equal(context.Mod, page.engine.wasmModule);
  assert.equal(context.meshOps, page.engine.meshOpsWasm);
  assert.deepEqual(context.vector(1, 2, 3).toArray(), [1, 2, 3]);
  context.onError('mesh failed');
  actions.showThumbnailError('thumbnail failed');
  assert.equal(stats.textContent, 'mesh failed');
  assert.equal(thumbnails.textContent, 'thumbnail failed');
  assert.equal(actions.engineTrapped(new Error('recoverable')), false);
  context.onFatal('engine halted');
  assert.equal(page.engine.wasmModule, null);
  assert.equal(page.engine.meshOpsWasm, null);
  assert.deepEqual(controls.map(control => control.disabled), [true, true]);
  assert.deepEqual(failures, ['cancel', 'engine halted']);
});
