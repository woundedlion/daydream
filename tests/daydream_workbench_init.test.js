// The composition root's shader-workbench startup, with the document controller replaced by a module mock.
import { mock, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeElement, restoreDocumentAfterEach } from './helpers/fake_dom.js';
import { installConsoleCapture } from './helpers/fake_console.js';
import { getActiveURLSync, URL_FLUSH_DEBOUNCE_MS } from '../src/app/state.js';
import { canonicalEffectId } from '../src/effects/effect_identity.js';
import { MODULE_TRAP_NOTICE } from '../src/shared/engine_halt.js';
import { keydown } from '../src/renderer/driver_input.js';

let initFailure = null;
let initResult = null;
let preserveLink = false;
let callbacks;
const restoreCompiledPreset = mock.fn();
const refreshHeldPreview = mock.fn();
const presetMoves = [];
beforeEach(() => { initFailure = null; initResult = null; preserveLink = false; });
afterEach(() => mock.timers.reset());
let controllers = 0;
mock.module('../src/workbench/shader/shader_documents.js', {
  namedExports: {
    createShaderDocumentController: (dependencies) => {
      callbacks = dependencies;
      controllers += 1;
      return {
        init: () => initFailure ? Promise.reject(initFailure()) : initResult,
        preservesOriginalLink: () => preserveLink,
        refreshHeldPreview,
        restoreCompiledPreset,
        movePreset(delta) { presetMoves.push(delta); return true; },
        dispose() {},
      };
    },
  },
});
const { fakeWasmModule, noticeText, trackedStartApp } = await import('./helpers/fake_app.js');

restoreDocumentAfterEach();
const startApp = trackedStartApp();

/**
 * Boots the workbench page with a document controller whose init() rejects
 * with what `fail` returns, and lets the rejection settle.
 * @param {(module: Object) => Error} fail - Builds the rejection reason.
 * @returns {Promise<{app: Object, module: Object, messages: string[]}>} The booted app, module and console messages.
 */
async function bootRejectedWorkbench(fail) {
  const module = fakeWasmModule();
  initFailure = () => fail(module);
  const before = controllers;
  const capture = installConsoleCapture('error', 'warn', 'log');
  try {
    const app = startApp({
      daydreamMode: 'shader-workbench', loadModule: () => Promise.resolve(module),
    });
    await app.teardown.ready;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(controllers, before + 1, 'the workbench page builds its controller');
    return { app, module, messages: capture.messages };
  } finally {
    capture.restore();
  }
}

const fatalBanner = () => globalThis.document.body.children
  .find((child) => child.id === 'fatal-error-overlay');

test('a failed workbench init reports through its notice, not the page-failure banner', async () => {
  const { app } = await bootRejectedWorkbench(() => new Error('boom'));
  assert.match(noticeText(app), /could not be initialized.*Error: boom/);
  assert.equal(app.elements.get('apply-notice-body').hidden, false);
  assert.equal(fatalBanner(), undefined);
  assert.equal(app.teardown.disposed(), false);
});

test('a workbench init that trapped the module releases the app', async () => {
  const { app, messages } = await bootRejectedWorkbench((module) => {
    module.HS_MODULE_DEAD = true;
    return new WebAssembly.RuntimeError('unreachable');
  });
  assert.equal(app.teardown.disposed(), true);
  assert.equal(noticeText(app), '', 'a dead module is not reported as a workbench failure');
  assert.match(messages.join('\n'), /Startup stopped: the rendering engine trapped/);
  const overlay = app.elements.get('loading-overlay');
  assert.equal(overlay.isConnected, true, 'the loader stays up until the workbench preview paints');
  assert.ok(overlay.classList.contains('error'));
  assert.ok(overlay.children.some((child) => child.textContent === MODULE_TRAP_NOTICE));
  assert.equal(fatalBanner(), undefined);
});

test('a resolved workbench init releases pending URL writes', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let resolve;
  initResult = new Promise((done) => { resolve = done; });
  const app = startApp({ daydreamMode: 'shader-workbench',
    search: '?effect=ShaderChain', loadModule: async () => fakeWasmModule() });
  await app.teardown.ready;
  mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
  assert.deepEqual(app.urlWrites, []);
  resolve(true);
  await new Promise((done) => setImmediate(done));
  mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
  assert.equal(app.urlWrites.length, 1);
});

for (const timing of ['before', 'after']) {
  test(`a column edit ${timing} workbench effect selection supersedes the initial override`, async () => {
    mock.timers.enable({apis: ['setTimeout']});
    let resolve;
    initResult = new Promise((done) => { resolve = done; });
    const module = fakeWasmModule();
    module.HolosphereEngine.prototype.strobeColumns = () => false;
    const app = startApp({daydreamMode: 'shader-workbench',
      search: '?effect=AlienBrain&view.noBlackColumns=true', hydratedView: {noBlackColumns: true},
      loadModule: async () => module});
    await app.teardown.ready;
    const control = app.guis[0].ctrl('noBlackColumns');
    if (timing === 'before') control.setValue(false);
    assert.equal(callbacks.selectEffect('ShaderChain'), true);
    if (timing === 'after') control.setValue(false);
    resolve(true);
    await new Promise((done) => setImmediate(done));
    assert.equal(app.driver.noBlackColumns, false);
  });
}

test('release of the original link resumes URL writes once', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  preserveLink = true;
  initResult = Promise.resolve(true);
  const app = startApp({ daydreamMode: 'shader-workbench',
    search: '?effect=ShaderChain', loadModule: async () => fakeWasmModule() });
  await app.teardown.ready;
  await new Promise((done) => setImmediate(done));
  mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
  assert.deepEqual(app.urlWrites, []);
  callbacks.onOriginalLinkReleased();
  mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
  assert.equal(app.urlWrites.length, 1);
  callbacks.onOriginalLinkReleased();
  mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
  assert.equal(app.urlWrites.length, 1);
});

test('workbench effect selection resolves a display-name alias to its canonical URL identity', async () => {
  initResult = Promise.resolve(true);
  const module = fakeWasmModule();
  const selected = [];
  module.HolosphereEngine.prototype.setEffect = (effect) => {
    selected.push(effect);
    return module.EffectSetResult.INSTALLED;
  };
  const app = startApp({ daydreamMode: 'shader-workbench',
    search: '?effect=ShaderChain', loadModule: async () => module });
  await app.teardown.ready;
  await new Promise((done) => setImmediate(done));
  assert.equal(callbacks.selectEffect('AshCloud'), true);
  assert.equal(selected.at(-1), canonicalEffectId('AshCloud'));
  getActiveURLSync().flush();
  assert.equal(new URL(app.urlWrites.at(-1), 'https://example.test').searchParams.get('effect'),
    canonicalEffectId('AshCloud'));
});

test('a resolution switch restores the compiled preset and held preview after installing the effect', async () => {
  initResult = Promise.resolve(true);
  const module = fakeWasmModule();
  const order = [];
  module.HolosphereEngine.prototype.setEffect = () => {
    order.push('effect');
    return module.EffectSetResult.INSTALLED;
  };
  const app = startApp({daydreamMode: 'shader-workbench', loadModule: async () => module});
  await app.teardown.ready;
  order.length = 0;
  restoreCompiledPreset.mock.mockImplementationOnce(() => order.push('preset'));
  refreshHeldPreview.mock.mockImplementationOnce(() => order.push('preview'));
  app.guis[0].ctrl('resolution').setValue('Holosphere (96x20)');
  assert.deepEqual(order, ['effect', 'preset', 'preview']);
});

test('workbench arrows move the document preset only while playing', async () => {
  initResult = Promise.resolve(true);
  const module = fakeWasmModule();
  module.HolosphereEngine.prototype.getPresetCount = () => 3;
  const app = startApp({ daydreamMode: 'shader-workbench', loadModule: async () => module });
  await app.teardown.ready;
  await new Promise((resolve) => setImmediate(resolve));
  app.driver.keydown = (event, movePreset) => keydown(app.driver, event, movePreset);
  const handle = app.listeners.find(({ type }) => type === 'keydown').handler;
  const presetControl = fakeElement('button');
  presetControl.setAttribute('data-rail-focus', 'select-preset');
  let prevented = 0;
  const event = (key, target) => ({key, target, preventDefault: () => prevented++});
  handle(event('ArrowRight', null));
  handle(event('ArrowLeft', presetControl));
  handle(event('ArrowRight', fakeElement('input')));
  assert.deepEqual(presetMoves, [1, -1]);
  assert.equal(prevented, 2);
  app.driver.paused = true;
  app.driver.stepFrames = 0;
  handle(event('ArrowRight', presetControl));
  handle(event('ArrowRight', null));
  assert.equal(app.driver.stepFrames, 1);
  assert.equal(prevented, 3);
  assert.deepEqual(presetMoves, [1, -1]);
});
