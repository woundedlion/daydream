import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSavedSolids, SAVED_SOLIDS_KEY, SAVED_SOLIDS_MAX } from '../src/workbench/solids/solid_saved_store.js';
import { MAX_RECIPE_STEPS, savedChainShapeError } from '../src/workbench/solids/solid_validation.js';
import { fakeElement, installDocument, stashGlobals } from './helpers/fake_dom.js';
import {factoryHandlers, mockClone, saved} from './helpers/solids_page.js';
import {createSolidsOpsController} from '../src/workbench/solids/solids_ops_controller.js';
import {createSolidsSavedController} from '../src/workbench/solids/solids_saved_controller.js';
import {createSolidsPage} from '../src/workbench/solids/solids_state.js';

function savedControls(actions) {
  const controls = new Map(['saveBtn', 'exportSavedBtn', 'importSavedBtn', 'clearSavedBtn']
    .map(id => [id, fakeElement('button')]));
  controls.set('importSavedFile', fakeElement('input'));
  saved({document: {getElementById: id => controls.get(id)}, ...actions}).wireSavedSolidControls();
  return controls;
}

test('saved-list buttons save, export, open the file picker and clear', () => {
  const calls = [];
  const controls = savedControls({
    saveSolid: () => calls.push('save'),
    exportSavedSolids: () => calls.push('export'),
    clearSavedSolids: () => calls.push('clear'),
  });
  controls.get('importSavedFile').click = () => calls.push('pick');
  for (const id of ['saveBtn', 'exportSavedBtn', 'importSavedBtn', 'clearSavedBtn']) {
    controls.get(id).dispatch('click');
  }
  assert.deepEqual(calls, ['save', 'export', 'pick', 'clear']);
});

test('saved solids import clears the file input after successful and failed reads', async () => {
  const imports = [];
  const messages = [];
  const input = savedControls({
    importSavedSolids: text => imports.push(text),
    showGateMsg: message => messages.push(message),
  }).get('importSavedFile');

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
  await selectFile(() => Promise.reject('access revoked'));
  assert.equal(imports.length, 1);
  assert.deepEqual(messages, ['import failed: unreadable', 'import failed: access revoked']);
});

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

test('a refused locked write keeps session cards through storage events', () => {
  const status = { textContent: '' };
  const savedStore = {storage: { setItem() { throw new Error('quota'); } }, locks: { request() {} }, notice: ''};
  const card = {base: 'cube', ops: [{op: 'dual', params: {}}]};
  const context = { savedSolids: [card], savedStorage: { rejected: [], notice: '' },
    savedStorageStatus: status, savedStore, renderSavedList() {} };
  const controller = saved(context);
  controller.persistSavedSolids();
  assert.equal(context.savedStore, savedStore);
  assert.equal(savedStore.locks, undefined);
  assert.match(savedStore.notice, /browser storage refused the write/);
  assert.equal(status.textContent.match(/browser storage refused the write/g)?.length, 1);
  controller.reloadSavedSolids({key: SAVED_SOLIDS_KEY});
  assert.deepEqual(context.savedSolids, [card]);
  controller.persistSavedSolids();
  assert.equal(savedStore.storage.getItem(SAVED_SOLIDS_KEY), JSON.stringify(context.savedSolids));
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
  factoryHandlers(createSolidsOpsController, context).updateOpParam(0, 't', '0.5', 1);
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

test('saving a duplicate recipe flags both saved cards and explains the name clash', () => {
  const {context, messages, list} = saveSolidRig();
  context.registrySolidNames.clear();
  const controller = saved(context);
  controller.saveSolid();
  assert.equal(list.children[0].classList.contains('name-clash'), false);
  controller.saveSolid();
  assert.equal(list.children.length, 2);
  assert.match(messages.at(-1), /another saved solid/);
  for (const card of list.children) {
    assert.ok(card.classList.contains('name-clash'));
    assert.match(card.title, /another saved solid/);
  }
});

test('saved thumbnails center and fit wide and tall previews without distortion', () => {
  for (const source of [{width: 400, height: 200}, {width: 200, height: 400}]) {
    const draws = [];
    const canvas = {
      getContext: () => ({drawImage: (...args) => draws.push(args)}),
      toDataURL: () => '',
    };
    saved({
      renderer: {render() {}, domElement: source},
      document: {createElement: () => canvas},
    }).captureSavedThumbnail();
    assert.equal(draws.length, 1);
    const [image, x, y, width, height] = draws[0];
    assert.equal(image, source);
    assert.equal(canvas.width, canvas.height);
    assert.equal(width / height, source.width / source.height);
    assert.ok(x >= 0 && y >= 0 && x + width <= canvas.width && y + height <= canvas.height);
    assert.ok(width === canvas.width || height === canvas.height);
    assert.equal(2 * x + width, canvas.width);
    assert.equal(2 * y + height, canvas.height);
  }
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

test('saving rechecks capacity after another tab fills the list before the lock', async () => {
  const {context, messages} = saveSolidRig();
  delete context.persistSavedSolids;
  delete context.captureSavedSolidThumbnail;
  const full = JSON.stringify(Array.from({length: SAVED_SOLIDS_MAX}, (_, i) =>
    ({title: String(i), base: 'cube', ops: [{op: 'dual', params: {}}]})));
  let raw = '[]';
  const storage = {getItem: () => raw, setItem: (key, value) => { raw = value; }};
  context.savedStorage = loadSavedSolids(storage);
  context.savedStore = {storage, locks: {request: async (key, fn) => {
    assert.equal(key, SAVED_SOLIDS_KEY);
    raw = full;
    return fn();
  }}};
  await saved(context).saveSolid();
  assert.equal(raw, full);
  assert.equal(context.savedSolids.length, SAVED_SOLIDS_MAX);
  assert.match(messages.at(-1), /saved list is full/);
});

test('concurrent saved-list appends survive and stale Delete and Clear require a retry', async () => {
  const values = new Map();
  const storage = {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)};
  let tail = Promise.resolve();
  const locks = {request(key, fn) { assert.equal(key, SAVED_SOLIDS_KEY); return tail = tail.then(fn); }};
  function tab() {
    const messages = [];
    const context = {savedStore: {storage, locks, notice: ''}, savedStorage: loadSavedSolids(storage),
      window: {confirm: () => true},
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

  await b.controller.importSavedSolids(entry('C'));
  a.messages.length = 0;
  await a.controller.clearSavedSolids();
  assert.deepEqual(stored(), ['A', 'B', 'C']);
  assert.match(a.messages.at(-1), /retry the deletion/);
  await a.controller.clearSavedSolids();
  assert.deepEqual(stored(), []);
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

test('saved solids restore with the global clone receiver', (t) => {
  const clone = mockClone(t);
  const page = createSolidsPage(undefined);
  const recipe = {base: 'cube', ops: [{op: 'dual', params: {}}]};
  const saved = createSolidsSavedController(page, {
    showGateMsg() {}, setOps: ops => { page.doc.ops = ops; }, updateToggles() {},
    renderOps() {}, highlightBaseSolid() {}, update() {}, renderBaseSolid() {},
  });
  saved.applyRestore(recipe);
  assert.deepEqual(page.doc.ops, recipe.ops);
  assert.notEqual(page.doc.ops, recipe.ops);
  assert.equal(clone.mock.callCount(), 1);
});
