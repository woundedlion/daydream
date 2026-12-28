import { loadSavedSolids, SAVED_SOLIDS_KEY } from '../src/workbench/solids/solid_saved_store.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChainValidator, MAX_RECIPE_STEPS, savedChainShapeError } from '../src/workbench/solids/solid_validation.js';
import { OP_DEFS } from '../src/workbench/solids/solid_op_params.js';
import { fakeElement, installDocument, stashGlobals } from './helpers/fake_dom.js';
import { fakeModule } from './helpers/fake_meshops.js';

import {createSolidsEngine} from '../src/workbench/solids/solids_engine.js';
import {createSolidsScene} from '../src/workbench/solids/solids_scene.js';
import {createSolidsOpsController} from '../src/workbench/solids/solids_ops_controller.js';
import {createSolidsRowDrag} from '../src/workbench/solids/solids_row_drag.js';
import {createSolidsOpGateView} from '../src/workbench/solids/solids_op_gate_view.js';
import {createSolidsSavedController} from '../src/workbench/solids/solids_saved_controller.js';
import {createSolidsBasePicker} from '../src/workbench/solids/solids_base_picker.js';
import {createSolidsPage, setOps} from '../src/workbench/solids/solids_state.js';

function fakePage(context) {
  const page = createSolidsPage(undefined);
  for (const [group, fields] of Object.entries(page)) {
    for (const key of Object.keys(fields)) {
      const stateField = group === 'doc' && ['base', 'ops'].includes(key)
        || group === 'view' && !['gateMsgTimer', 'reducedMotion'].includes(key);
      Object.defineProperty(fields, key, {
        configurable: true,
        get: () => stateField ? context.state?.[key] : context[key],
        set: value => { (stateField ? context.state : context)[key] = value; },
      });
    }
  }
  page.doc.parameterEdits ??= new Map();
  return page;
}

function factoryHandlers(factory, context) {
  const page = fakePage(context);
  let methods;
  const actions = new Proxy({}, { get: (target, key) => key in context ? context[key] : methods?.[key] });
  const dependencies = Object.fromEntries(Object.entries(context).map(([key, value]) =>
    [key, typeof value === 'function' ? (...args) => context[key](...args) : value]));
  methods = factory(page, actions, dependencies);
  return methods;
}
const engine = context => factoryHandlers(createSolidsEngine, context);
const scene = context => factoryHandlers(createSolidsScene, context);
const ops = context => factoryHandlers(createSolidsOpsController, context);
const rowDrag = context => factoryHandlers(createSolidsRowDrag, context);
const gate = context => factoryHandlers(createSolidsOpGateView, context);
const saved = context => {
  context.savedStore ??= {notice: '', locks: undefined};
  return factoryHandlers(createSolidsSavedController, context);
};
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

test('saved solids import clears the file input after successful and failed reads', async () => {
  const controls = new Map(['saveBtn', 'exportSavedBtn', 'importSavedBtn', 'clearSavedBtn']
    .map(id => [id, fakeElement('button')]));
  const input = fakeElement('input');
  controls.set('importSavedFile', input);
  const imports = [];
  const messages = [];
  saved({
    document: { getElementById: id => controls.get(id) },
    importSavedSolids: text => imports.push(text),
    showGateMsg: message => messages.push(message),
  }).wireSavedSolidControls();

  async function selectFile(text) {
    input.value = 'solids.json';
    input.files = [{text}];
    input.dispatch('change');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(input.value, '');
  }
  await selectFile(async () => '[{"base":"cube"}]');
  assert.deepEqual(imports, ['[{"base":"cube"}]']);
  assert.deepEqual(messages, []);
  await selectFile(async () => { throw new Error('unreadable'); });
  assert.equal(imports.length, 1);
  assert.deepEqual(messages, ['import failed: unreadable']);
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

test('storage changes reload saved solids without restoring removed cards', () => {
  const savedSolids = [{name: 'old'}];
  const savedStorage = {rejected: ['previous'], notice: ''};
  const savedStorageStatus = {textContent: ''};
  let entries = [{name: 'other-tab'}];
  let renders = 0;
  const reload = saved({SAVED_SOLIDS_KEY: 'saved', savedSolids,
    savedStorage, savedStorageStatus, savedStore: {storage: {}, notice: ''}, loadSavedSolids: () => ({entries,
      rejected: ['invalid'], notice: 'rejected'}), renderSavedList: () => { renders += 1; }}).reloadSavedSolids;
  reload({key: 'unrelated'});
  assert.equal(renders, 0);
  reload({key: 'saved'});
  assert.equal(JSON.stringify(savedSolids), JSON.stringify(entries));
  assert.equal(JSON.stringify(savedStorage.rejected), '["invalid"]');
  assert.equal(savedStorageStatus.textContent, 'rejected');
  entries = [];
  reload({key: null});
  assert.equal(savedSolids.length, 0);
  assert.equal(renders, 2);
});

function savedFocusRig(t) {
  t.after(stashGlobals('document'));
  const list = fakeElement('div', {connected: true});
  const save = fakeElement('button', {connected: true});
  const doc = installDocument({
    body: fakeElement('body', {connected: true}), createElement: fakeElement,
    getElementById: id => ({savedList: list, saveBtn: save})[id],
  });
  const entries = [{title: 'A'}];
  const controller = saved({document: doc, wasmModule: {}, savedFuncName: () => null,
    savedSolids: [...entries], savedStorage: {rejected: []}, showGateMsg() {},
    savedStore: {storage: {getItem: () => null}, locks: {request: async (key, fn) => fn()}},
    loadSavedSolids: () => ({entries, rejected: []})});
  controller.renderSavedList();
  const reload = () => controller.reloadSavedSolids({key: SAVED_SOLIDS_KEY});
  return {doc, list, save, entries, controller, reload};
}

test('a cross-tab append keeps focus on the same card and copy action', t => {
  const {doc, list, entries, reload} = savedFocusRig(t);
  list.querySelectorAll('[data-copy]')[1].focus();
  entries.push({title: 'B'});
  reload();
  assert.equal(doc.activeElement, list.children[1].querySelectorAll('[data-copy]')[1]);
});

for (const update of ['storage event', 'stale deletion']) {
  test(`a ${update} keeps delete focus on the same card after an earlier card disappears`, async t => {
    const {doc, list, entries, controller, reload} = savedFocusRig(t);
    entries.push({title: 'B'}, {title: 'C'});
    reload();
    list.children[1].querySelector('.del-btn').focus();
    entries.shift();
    if (update === 'storage event') reload();
    else await controller.deleteSolid(1);
    assert.equal(list.children.length, 2);
    assert.ok(doc.activeElement === list.children[1].querySelector('.del-btn'));
  });
}

test('a cross-tab update leaves focus outside the saved list alone', t => {
  const {doc, save, reload} = savedFocusRig(t);
  save.focus();
  reload();
  assert.equal(doc.activeElement, save);
  assert.equal(save.focusCalls, 1);
});

test('removing the focused card in another tab clamps restore focus to the last saved index', t => {
  const {doc, list, entries, reload} = savedFocusRig(t);
  entries.push({title: 'B'}, {title: 'C'});
  reload();
  list.children[0].querySelector('.saved-restore').focus();
  entries.pop();
  reload();
  assert.equal(doc.activeElement, list.children[0].querySelector('.saved-restore'));
});

test('stale deletion keeps focus on delete until a cross-tab clear returns it to save', async t => {
  const {doc, list, save, entries, controller, reload} = savedFocusRig(t);
  list.querySelector('.del-btn').focus();
  entries.push({title: 'B'});
  await controller.deleteSolid(0);
  assert.equal(doc.activeElement, list.children[1].querySelector('.del-btn'));
  entries.length = 0;
  reload();
  assert.equal(doc.activeElement, save);
});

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

test('registry copy hands pending validation to the clipboard during the click', async () => {
  let finish;
  const validation = new Promise(resolve => { finish = resolve; });
  let pending;
  const copied = [];
  let notice = 'export failed: previous attempt';
  const copyCode = saved({
    savedSolids: [{ base: 'cube', ops: [] }],
    savedChainShapeError: () => null,
    registrySolidNames: new Set(['cube']), islamicStarPatterns: [], CATALAN_BASES: new Set(),
    generateRegistryCpp: () => 'registry code', validator: {},
    validateRegistryFaces: () => validation,
    copyWithFeedback: async text => { pending = text; copied.push(await text); return true; },
    showCopyFailure: () => assert.fail('unexpected failure'),
    showGateMsg: (message, options) => { notice = { message, ...options }; },
  }).copyCode;
  const copying = copyCode(0, 'registry', {});
  assert.ok(pending && typeof pending.then === 'function');
  assert.deepEqual(copied, []);
  finish();
  await copying;
  assert.deepEqual(copied, ['registry code']);
  assert.deepEqual(notice, { message: 'copied C++ to the clipboard', persist: false });
});

test('registry validation failures retain export diagnostics without copying', async () => {
  const error = new Error('faces exceed registry limits');
  const failures = [];
  const copyCode = saved({
    savedSolids: [{ base: 'cube', ops: [] }],
    savedChainShapeError: () => null,
    registrySolidNames: new Set(['cube']), islamicStarPatterns: [], CATALAN_BASES: new Set(),
    generateRegistryCpp: () => 'unchecked code', validator: {},
    validateRegistryFaces: async () => { throw error; },
    copyWithFeedback: async text => { await text; assert.fail('unchecked copy'); },
    engineTrapped: caught => { assert.equal(caught, error); return false; },
    showCopyFailure: (button, message) => failures.push(message),
  }).copyCode;
  await copyCode(0, 'registry', {});
  assert.deepEqual(failures, ['export failed: faces exceed registry limits']);
});

test('copying a star recipe contains bridge errors and reports engine halts', async () => {
  const error = new Error('recipe unavailable');
  const failures = [];
  const traps = [];
  let halted = false;
  const copyCode = saved({
    savedSolids: [{ base: 'star' }],
    savedChainShapeError: () => null,
    registrySolidNames: new Set(['star']),
    islamicStarPatterns: ['star'],
    meshOpsWasm: { getRecipe() { throw error; } },
    engineTrapped: (caught) => { traps.push(caught); return halted; },
    showCopyFailure: (button, message) => failures.push(message),
  }).copyCode;
  await copyCode(0, 'registry', {});
  assert.deepEqual(failures, ['export failed: recipe unavailable']);
  assert.deepEqual(traps, [error]);
  halted = true;
  await copyCode(0, 'registry', {});
  assert.equal(failures.length, 1);
  assert.equal(traps.length, 2);
});

test('recipe copy refuses a star-pattern base before generating or copying code', async () => {
  const failures = [];
  const copied = [];
  let generated = 0;
  const button = {};
  const copyCode = saved({
    savedSolids: [{base: 'dodecahedron_hk62_ambo_hk62', ops: [{op: 'dual', params: {}}]}],
    registrySolidNames: new Set(['dodecahedron_hk62_ambo_hk62']),
    islamicStarPatterns: ['dodecahedron_hk62_ambo_hk62'], CATALAN_BASES: new Set(),
    generateRecipeCpp() { generated++; return 'invalid generator'; },
    copyWithFeedback: (code) => { copied.push(code); return true; },
    showCopyFailure: (target, message) => failures.push([target, message]),
  }).copyCode;
  await copyCode(0, 'recipe_cpp', button);
  assert.equal(generated, 0);
  assert.deepEqual(copied, []);
  assert.equal(failures.length, 1);
  assert.equal(failures[0][0], button);
  assert.match(failures[0][1], /star-pattern base.*Copy registry C\+\+ export/);
});

for (const [base, seedCall] of [
  ['rhombicTriacontahedron', 'Catalan::rhombic_triacontahedron(a, b)'],
  ['cuboctahedron', 'Archimedean::cuboctahedron(a, b)'],
]) {
  test(`recipe copy calls ${base} through its own namespace`, async () => {
    const copied = [];
    await saved({
      savedSolids: [{base, ops: [{op: 'dual', params: {}}]}],
      registrySolidNames: new Set([base]), islamicStarPatterns: [],
      copyWithFeedback: async (code) => { copied.push(code); return true; },
      showCopyFailure: (button, message) => assert.fail(message),
      showGateMsg() {},
    }).copyCode(0, 'recipe_cpp', {});
    assert.equal(copied.length, 1);
    assert.ok(copied[0].includes(`SolidBuilder(${seedCall}, a, b)`), copied[0]);
  });
}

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

test('deleting saved solids preserves focus in reverse display order or on save', () => {
  const savedSolids = [{}, {}, {}];
  let notice = 'rejected: the saved list is full';
  let focused;
  const deleteSolid = saved({
    savedSolids, persistSavedSolids() {}, renderSavedList() {},
    showGateMsg: message => { notice = message; },
    document: { getElementById: (id) => {
      if (id === 'saveBtn') return { focus: () => { focused = 'save'; } };
      assert.equal(id, 'savedList');
      return { children: savedSolids.map((item, i) => ({
        querySelector: (selector) => {
          assert.equal(selector, '.del-btn');
          return { focus: () => { focused = i; } };
        },
      })) };
    } },
  }).deleteSolid;
  deleteSolid(2);
  assert.equal(notice, '');
  assert.equal(focused, 0);
  deleteSolid(0);
  assert.equal(focused, 0);
  deleteSolid(0);
  assert.equal(focused, 'save');
});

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

test('persistence failure is reported and clears after a later successful write', () => {
  const status = { textContent: '' };
  let failing = true;
  const persist = saved({ savedSolids: [], savedStorage: { rejected: [], notice: '' }, SAVED_SOLIDS_KEY: 'saved',
    savedStorageStatus: status,
    savedStore: {storage: { setItem() { if (failing) throw new Error('quota'); } }} }).persistSavedSolids;
  persist();
  assert.match(status.textContent, /Changes apply to this session only/);
  failing = false;
  persist();
  assert.equal(status.textContent, '');
});

test('a refused locked write moves the saved store to session storage in place', () => {
  const status = { textContent: '' };
  const savedStore = {storage: { setItem() { throw new Error('quota'); } }, locks: { request() {} }, notice: ''};
  const context = { savedSolids: [], savedStorage: { rejected: [], notice: '' },
    savedStorageStatus: status, savedStore };
  const persist = saved(context).persistSavedSolids;
  persist();
  assert.equal(context.savedStore, savedStore);
  assert.equal(savedStore.locks, undefined);
  assert.match(savedStore.notice, /browser storage refused the write/);
  assert.equal(status.textContent.match(/browser storage refused the write/g)?.length, 1);
  context.savedSolids = [{ base: 'cube', ops: [] }];
  persist();
  assert.equal(savedStore.storage.getItem(SAVED_SOLIDS_KEY), JSON.stringify(context.savedSolids));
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

test('clearing saved solids requires confirmation and preserves cancelled cards', () => {
  const savedSolids = [{ title: 'one' }, { title: 'two' }];
  let confirmed = false;
  const calls = [];
  const messages = [];
  const clear = saved({ savedSolids,
    showGateMsg: (message) => messages.push(message),
    window: { confirm: (message) => { calls.push(message); return confirmed; } },
    persistSavedSolids: () => calls.push('persist'), renderSavedList: () => calls.push('render') }).clearSavedSolids;
  clear();
  assert.deepEqual(messages, []);
  assert.equal(savedSolids.length, 2);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\b2 saved solids\b/);
  savedSolids.pop();
  confirmed = true;
  clear();
  assert.match(calls[1], /\b1 saved solid\b(?!s)/);
  assert.equal(savedSolids.length, 0);
  assert.deepEqual(calls.slice(-2), ['persist', 'render']);
  assert.deepEqual(messages, ['']);
  clear();
  assert.equal(calls.length, 4);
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
  const state = {base: 'cube', ops: [{op: 'truncate', params: {t: 0.3}}]};
  let schedules = 0;
  const context = {state, currentMesh: {}, currentMeshIsCurrent: true, opsRevision: 1,
    document: {getElementById: () => ({children: []})},
    opTopologyKey: () => 'same', scheduleUpdate: () => { schedules += 1; }, showGateMsg() {},
  };
  const update = ops(context).updateOpParam;
  update(0, 't', '1000', 1);
  let notice;
  saved({...context, showGateMsg: message => { notice = message; }}).saveSolid();
  assert.match(notice, /no successful preview/);
  assert.equal(state.ops[0].params.t, OP_DEFS.truncate.params.t.max);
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

test('saved code export refuses off-grid parameters before generating code', async () => {
  const failures = [];
  const copyCode = saved({
    savedSolids: [{ base: 'cube', ops: [{ op: 'truncate', params: { t: 0.334 } }] }],
    showCopyFailure: (button, message) => failures.push(message),
    registrySolidNames: new Set(['cube']),
    generateRecipeCpp: () => assert.fail('generated before the shape gate'),
  }).copyCode;
  await copyCode(0, 'recipe_cpp', {});
  assert.equal(failures.length, 1);
  assert.match(failures[0], /export failed:.*grid/);
});

function assertNeighborShiftedUp(neighbor, row) {
  const shift = /^translateY\((-?[\d.]+)px\)$/.exec(neighbor.style.transform);
  assert.ok(shift, neighbor.style.transform);
  assert.ok(Number(shift[1]) <= -row.offsetHeight, 'the neighbour moves up by at least the dragged row');
}

test('a row drag retains its grab offset across scrolling and clears on cancellation', () => {
  let drag;
  const context = { wasmModule: {},
    createPointerDrag: (options) => { drag = options; },
    dropSlotGen: 0, dropSlotChecks: new Map(),
    getDragTargetIndex: () => 2, checkDropSlot: async () => {},
    reorderPreviewShift: () => -1, console };
  const grip = fakeElement('div');
  const row = fakeElement('div');
  const neighbor = fakeElement('div');
  row.offsetHeight = 30;
  const rect = { top: 120, left: 20 };
  const list = { children: [row, neighbor], scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => rect };
  rowDrag(context).wireRowDrag(grip, 0, row, list, 1);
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

test('dropping a row snaps back then uses the shared reorder action', () => {
  let drag;
  const calls = [];
  const context = {wasmModule: {},
    createPointerDrag: options => { drag = options; }, dropSlotGen: 0, dropSlotChecks: new Map(),
    getDragTargetIndex: () => 2, checkDropSlot: async () => {}, reorderPreviewShift: () => 0,
    dropTargetIndex: () => 1, renderOps: () => calls.push('render'),
    reorderOp: (...args) => calls.push(args)};
  const row = fakeElement('div');
  const list = {children: [row], scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => ({top: 0, left: 0})};
  rowDrag(context).wireRowDrag(fakeElement('button'), 0, row, list, 7);
  drag.onStart({clientX: 0, clientY: 0});
  drag.onMove({clientX: 0, clientY: 20});
  drag.onEnd({clientX: 0, clientY: 20});
  assert.deepEqual(calls, ['render', [0, 1, 7]]);
});

test('a row drag cannot rebuild controls after the engine stands down', () => {
  let drag;
  const context = { wasmModule: {},
    createPointerDrag: (options) => { drag = options; },
    dropSlotGen: 0, dropSlotChecks: new Map(),
    getDragTargetIndex: () => 0, checkDropSlot: async () => ({ok: true}),
    reorderPreviewShift: () => 0,
    renderOps: () => assert.fail('rebuilt controls without an engine') };
  const grip = fakeElement('div');
  const row = fakeElement('div');
  row.offsetHeight = 10;
  const list = {children: [row], scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => ({top: 0, left: 0})};
  rowDrag(context).wireRowDrag(grip, 0, row, list, 1);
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

test('saved-solid imports name invalid entries and the first refusal reason', () => {
  for (const [entries, reason] of [[ [null, {}], /not a saved-solid object/ ],
    [ [{base: 'cube', ops: [{op: 'truncate', params: {t: 50}}]}], /out-of-range/ ]]) {
    const messages = [];
    saved({ savedSolids: [], renderSavedList() {},
      showGateMsg: (message) => messages.push(message),
    }).importSavedSolids(JSON.stringify(entries));
    assert.match(messages[0], /invalid entr(y|ies)/);
    assert.match(messages[0], reason);
    assert.doesNotMatch(messages[0], /op table does not recognize/);
  }
});


test('saved-solid imports reject bare seeds while accepting an exportable recipe', () => {
  const savedSolids = [];
  const messages = [];
  const persistence = [];
  const importSavedSolids = saved({ savedSolids,
    persistSavedSolids() {}, renderSavedList() {},
    showGateMsg: (message, options) => { messages.push(message); persistence.push(options.persist); },
  }).importSavedSolids;
  importSavedSolids(JSON.stringify([{ base: 'cube', ops: [] },
    { base: 'cube', ops: [{ op: 'dual', params: {} }] }]));
  assert.equal(savedSolids.length, 1);
  assert.equal(JSON.stringify(savedSolids[0].ops), '[{"op":"dual","params":{}}]');
  assert.match(messages[0], /imported 1 solid.*op chain is empty/);
  assert.deepEqual(persistence, [true]);
  importSavedSolids(JSON.stringify([{ base: 'cube', ops: [{ op: 'dual', params: {} }] }]));
  assert.deepEqual(persistence, [true, false]);
});

test('an exported saved list imports with every recipe in order', async () => {
  const cards = [
    {base: 'cube', ops: [{op: 'dual', params: {}}]},
    {base: 'dodecahedron', ops: [{op: 'truncate', params: {t: 0.25}}, {op: 'ambo', params: {}}]},
  ];
  let blob;
  saved({savedSolids: cards, document: {},
    downloadBlob: (doc, data) => { blob = data; },
  }).exportSavedSolids();

  const restored = [];
  saved({savedSolids: restored,
    persistSavedSolids() {}, renderSavedList() {}, showGateMsg() {},
  }).importSavedSolids(await blob.text());
  assert.deepEqual(restored.map(({base, ops}) => ({base, ops})), cards);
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

test('saving refuses a chain that restore would refuse', () => {
  const messages = [];
  const savedSolids = [];
  const ops = Array.from({ length: MAX_RECIPE_STEPS + 1 }, () => ({ op: 'dual', params: {} }));
  saved({
    currentMesh: { vertices: [], faces: [] }, currentMeshIsCurrent: true,
    state: { base: 'cube', ops }, savedSolids,
    captureSavedSolidThumbnail: () => assert.fail('captured an unrestorable card'),
    showGateMsg: (message) => messages.push(message),
  }).saveSolid();
  assert.equal(savedSolids.length, 0);
  assert.equal(messages.length, 1);
  assert.ok(messages[0].startsWith('rejected:'), messages[0]);
  assert.ok(messages[0].includes(savedChainShapeError('cube', ops)), messages[0]);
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

function saveSolidRig() {
  const list = fakeElement('div');
  const messages = [];
  const context = {
    state: { base: 'truncatedIcosahedron', ops: [{ op: 'hankin', params: { angle: 58 } },
      { op: 'chamfer', params: { t: 0.63 } }] },
    currentMesh: { vertices: [], faces: [] }, currentMeshIsCurrent: true, wasmModule: {},
    savedSolids: [],
    restoreSolid() {}, deleteSolid() {}, copyCode() {},
    registrySolidNames: new Set(['truncatedIcosahedron_hk58_chamfer63']),
    captureSavedSolidThumbnail: () => ({ dataURL: '' }), captureSavedThumbnail() {},
    formatSolidName: String,
    showGateMsg: (message) => messages.push(message), persistSavedSolids() {},
    document: { getElementById: () => list, createElement: fakeElement },
  };
  context.savedFuncName = saved(context).savedFuncName;
  context.renderSavedList = saved(context).renderSavedList;
  return {context, messages, list};
}

test('save waits for topology validation before capturing the edited recipe', async () => {
  const {context, messages} = saveSolidRig();
  const validation = Promise.withResolvers();
  let pending;
  Object.assign(context, {
    state: {base: 'cube', ops: [{op: 'truncate', params: {t: 0.4}}]}, opsRevision: 1,
    scheduleUpdate: {cancel() {}}, queueCommit: task => { pending = task(); },
    checkChain: () => validation.promise, update() {},
  });
  const controller = saved(context);
  ops(context).updateOpParam(0, 't', '0.5', 1);
  await controller.saveSolid();
  assert.equal(context.savedSolids.length, 0);
  assert.match(messages.at(-1), /pending topology validation/);
  validation.resolve({ok: true});
  await pending;
  await controller.saveSolid();
  assert.equal(context.savedSolids.length, 1);
  assert.equal(context.savedSolids[0].ops[0].params.t, 0.5);
});

test('saving flags engine registry name clashes', () => {
  const {context, messages, list} = saveSolidRig();
  saved(context).saveSolid();
  assert.equal(context.savedSolids.length, 1);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /already in the engine registry/);
  assert.ok(list.children[0].classList.contains('name-clash'));
  assert.match(list.children[0].title, /engine registry already defines/);
  const marker = list.children[0].children[0];
  assert.equal(marker.tagName, 'BUTTON');
  assert.equal(marker.type, 'button');
  assert.equal(marker.classList.contains('saved-clash-btn'), true);
  marker.dispatch('click');
  assert.equal(messages.at(-1), list.children[0].title);
});

test('saving persists the recipe when the thumbnail context is unavailable', () => {
  const {context} = saveSolidRig();
  delete context.captureSavedSolidThumbnail;
  delete context.captureSavedThumbnail;
  delete context.persistSavedSolids;
  const values = new Map();
  context.savedStore = {storage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }};
  context.savedStorage = {rejected: [], backupNotice: ''};
  context.renderer = {render() {}, domElement: {width: 64, height: 64}};
  context.document.createElement = tag => tag === 'canvas' ? {getContext: () => null} : fakeElement(tag);

  saved(context).saveSolid();
  const {entries, rejected} = loadSavedSolids(context.savedStore.storage);
  assert.deepEqual(rejected, []);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].base, context.state.base);
  assert.deepEqual(entries[0].ops, context.state.ops);
  assert.equal(entries[0].thumb, '');
});

const VIEW_FLAGS = [
  ['showGeodesics', 'geodesics'], ['showFaces', 'faces'], ['colorizeFaces', 'colorize'],
  ['showVertices', 'vertices'], ['showNormals', 'normals'], ['showIndices', 'indices'],
];

/** @param {(field: string) => boolean} on @returns {Object<string, boolean>} */
const viewFlags = (on) => Object.fromEntries(VIEW_FLAGS.map(([field]) => [field, on(field)]));

function restoreRig() {
  const {context} = saveSolidRig();
  Object.assign(context, {
    setOps: (ops) => { context.state.ops = ops; },
    updateToggles() {}, renderOps() {}, highlightBaseSolid() {}, update() {}, renderBaseSolid() {},
  });
  const view = () => viewFlags((field) => context.state[field]);
  return {context, view, controller: saved(context)};
}

for (const [field, key] of VIEW_FLAGS) {
  test(`a saved card round-trips the ${field} view flag`, () => {
    const {context, view, controller} = restoreRig();
    const original = viewFlags((name) => name === field);
    Object.assign(context.state, original);
    controller.saveSolid();
    const [card] = context.savedSolids;
    assert.deepEqual(VIEW_FLAGS.filter(([, name]) => card[name]).map(([, name]) => name), [key]);
    Object.assign(context.state, viewFlags((name) => name !== field));
    controller.applyRestore(card);
    assert.deepEqual(view(), original);
  });
}

test('a saved card without view flags restores faces and geodesics only', () => {
  const {context, view, controller} = restoreRig();
  const expected = viewFlags((field) => field === 'showGeodesics' || field === 'showFaces');
  Object.assign(context.state, viewFlags((field) => !expected[field]));
  controller.applyRestore({base: 'cube', ops: [{op: 'dual', params: {}}]});
  assert.deepEqual(view(), expected);
});

test('saving replaces an earlier saved-list refusal with a temporary confirmation', () => {
  const {context} = saveSolidRig();
  context.registrySolidNames.clear();
  let notice = 'rejected: the saved list is full';
  context.showGateMsg = (message, options) => { notice = { message, ...options }; };
  saved(context).saveSolid();
  assert.equal(context.savedSolids.length, 1);
  assert.deepEqual(notice, { message: 'saved to the collection', persist: false });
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
    opTopologyKey: () => 'same', scheduleUpdate() {}, showGateMsg() {},
  }).updateOpParam;
  edit(0, 't', '0.7', 1);
  edit(0, 't', '0.8', 1);
  assert.equal(state.ops[0].params.t, 0.8);
  assert.equal(slider.value, '0.8');
});


for (const accepted of [false, true]) {
  test(`restoring a saved chain ${accepted ? 'confirms' : 'cancels'} replacement of multiple operations`, async () => {
    const state = {base: 'cube', ops: [{op: 'dual', params: {}}, {op: 'dual', params: {}}]};
    const item = {base: 'cube', ops: [], title: 'Saved Cube'};
    let queued;
    let validations = 0;
    let restores = 0;
    saved({state, queueCommit: task => { queued = task; },
      window: {confirm: message => { assert.match(message, /Replace all 2 operations.*Saved Cube/); return accepted; }},
      checkChain: async () => { validations += 1; return {ok: true}; },
      applyRestore: restored => { assert.equal(restored, item); restores += 1; },
      showGateMsg() {},
    }).restoreSolid(item);
    await queued();
    assert.equal(validations, Number(accepted));
    assert.equal(restores, Number(accepted));
  });
}

test('concurrent saved-list appends survive and a stale deletion requires retry', async () => {
  const values = new Map();
  const storage = {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)};
  let tail = Promise.resolve();
  const locks = {request(key, fn) { assert.equal(key, SAVED_SOLIDS_KEY); return tail = tail.then(fn); }};
  function tab() {
    const messages = [];
    const context = {savedStore: {storage, locks, notice: ''}, savedStorage: loadSavedSolids(storage),
      savedSolids: [], renderSavedList() {}, document: {getElementById: () => null},
      showGateMsg: message => messages.push(message)};
    return {controller: saved(context), messages};
  }
  const a = tab(), b = tab();
  const entry = title => JSON.stringify([{title, base: 'cube', ops: [{op: 'dual', params: {}}]}]);
  await Promise.all([a.controller.importSavedSolids(entry('A')), b.controller.importSavedSolids(entry('B'))]);
  const stored = () => loadSavedSolids(storage).entries.map(item => item.title);
  assert.deepEqual(stored(), ['A', 'B']);
  await a.controller.deleteSolid(0);
  assert.deepEqual(stored(), ['A', 'B']);
  assert.match(a.messages.at(-1), /retry the deletion/);
});

test('queued deletion checks the session list after a refused write', async () => {
  const raw = JSON.stringify(['A', 'B'].map(title => ({title, base: 'cube', ops: [{op: 'dual', params: {}}]})));
  const storage = {getItem: () => raw, setItem() { throw new Error('quota'); }};
  let tail = Promise.resolve();
  const locks = {request(key, fn) { return tail = tail.then(fn); }};
  const savedSolids = loadSavedSolids(storage).entries;
  const messages = [];
  const controller = saved({savedStore: {storage, locks, notice: ''}, savedStorage: loadSavedSolids(storage),
    savedSolids, renderSavedList() {}, document: {getElementById: () => fakeElement('div')},
    showGateMsg: message => messages.push(message)});
  await Promise.all([controller.deleteSolid(0), controller.deleteSolid(0)]);
  assert.deepEqual(savedSolids.map(item => item.title), ['B']);
  assert.match(messages.at(-1), /retry the deletion/);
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

function deferredRowDrag() {
  let drag;
  const probes = [];
  const events = [];
  const context = {
    wasmModule: {}, dropSlotGen: 0,
    state: {base: 'cube', ops: ['dual', 'ambo', 'truncate'].map(op => ({op, params: {}}))},
    createPointerDrag: options => { drag = options; },
    getDragTargetIndex: () => 3,
    checkChain: () => new Promise(resolve => probes.push(resolve)),
    showGateMsg: message => events.push(message),
    renderOps: () => events.push('render'),
    reorderOp: () => events.push('reorder'),
  };
  const controller = rowDrag(context);
  const list = {children: context.state.ops.map(() => fakeElement('div')), scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => ({top: 0, left: 0})};
  function start(index) {
    controller.wireRowDrag(fakeElement('div'), index, list.children[index], list, 1);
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
  let drag;
  let finishProbe;
  const pending = new Promise((resolve) => { finishProbe = resolve; });
  const context = {wasmModule: {}, dropSlotGen: 0, dropSlotChecks: new Map(),
    createPointerDrag: (options) => { drag = options; },
    getDragTargetIndex: () => 2, reorderPreviewShift: () => -1,
    checkDropSlot: async (index, target) => {
      context.dropSlotChecks.set(target, null);
      await pending;
      context.dropSlotChecks.set(target, {ok: false});
    }};
  const grip = fakeElement('div');
  const row = fakeElement('div');
  const neighbor = fakeElement('div');
  row.offsetHeight = 10;
  const list = {children: [row, neighbor], scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => ({top: 0, left: 0})};
  rowDrag(context).wireRowDrag(grip, 0, row, list, 1);
  drag.onStart({clientX: 0, clientY: 0});
  drag.onMove({clientX: 0, clientY: 30});
  assertNeighborShiftedUp(neighbor, row);
  finishProbe();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(neighbor.style.transform, '');
  assert.equal(grip.classList.contains('drop-blocked'), true);
  drag.onCancel();
});
