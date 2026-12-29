// Check shared.js scene utilities over fake_three.js and fake_dom.js.
// Disposal stops the frame loop and resize listener before releasing GPU objects.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { capPixelRatio } from '../src/shared/layout.js';
import {
  log, Mesh, PerspectiveCamera, Scene, WebGLRenderer, OrbitControls,
} from './helpers/fake_three.js';
import { fakeElement, installAnimationFrames, installDocument, restoreGlobalsAfterEach } from './helpers/fake_dom.js';

/**
 * A container element reporting the box the scene is sized against.
 * @param {number} width - Container client width.
 * @param {number} height - Container client height.
 * @returns {Object} The element.
 */
const sizedElement = (width, height) =>
  Object.assign(fakeElement('div'), { clientWidth: width, clientHeight: height });

// Same URL as this file's static import, so shared.js and the assertions share
// one module instance — and one `log`. The hook is process-wide and never
// deregistered; `node --test` gives each test file its own process.
register('./helpers/three_loader_hooks.js', import.meta.url, {
  data: { fakeThreeUrl: import.meta.resolve('./helpers/fake_three.js') },
});

const shared = await import('../src/workbench/shared.js');
const { getCssColor, initScene } = shared;

restoreGlobalsAfterEach('document', 'window', 'getComputedStyle',
  'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver');
afterEach(() => {
  log.length = 0;
});

/** Stub document.getElementById against a fixed id->element map. */
function stubDocument(byId) {
  installDocument({
    documentElement: {},
    getElementById: (id) => byId[id] || null,
  });
}

/** Stub getComputedStyle over a fixed custom-property map. */
function stubComputedStyle(props) {
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (name) => props[name] ?? '',
  });
}

/**
 * Install the DOM and animation globals initScene needs, then build a scene.
 * requestAnimationFrame parks its callback instead of running it, so the loop
 * advances exactly one frame; nextFrame() runs the parked one on demand.
 * @param {Object} [opts] - Options forwarded to initScene.
 * @returns {Object} initScene's handles plus the canvas, the mutable container,
 *          the listener record and the animation frame queue.
 */
function mountScene(opts = {}) {
  const canvas = fakeElement('canvas');
  const container = sizedElement(640, 480);
  const listeners = { added: [], removed: [] };
  const frames = installAnimationFrames();
  const observer = { observed: [], callback: null };
  globalThis.ResizeObserver = class {
    constructor(callback) { observer.callback = callback; }
    observe(element) { observer.observed.push(element); }
    disconnect() { log.push('ResizeObserver.disconnect'); }
  };
  stubDocument({ viewport: container, gl: canvas });
  globalThis.window = {
    devicePixelRatio: 2,
    addEventListener(type, fn) { listeners.added.push([type, fn]); },
    removeEventListener(type, fn) {
      listeners.removed.push([type, fn]);
      log.push('removeEventListener');
    },
  };
  const cancel = globalThis.cancelAnimationFrame;
  globalThis.cancelAnimationFrame = (id) => {
    cancel(id);
    log.push('cancelAnimationFrame');
  };
  return {
    canvas, container, listeners, frames, observer, nextFrame: frames.flush,
    ...initScene('viewport', 'gl', opts),
  };
}

// A scene page reaches these through shared.js rather than their own modules.
test('the re-exports are the functions their source modules export', async () => {
  const sources = {
    '../shared/clipboard.js': ['copyWithFeedback', 'wireCopyBlock'],
    '../shared/kb_format.js': ['formatKiB'],
    '../shared/banner.js': ['showFatalError', 'bootstrapTool'],
  };
  for (const [specifier, names] of Object.entries(sources)) {
    const module = await import(new URL(specifier, import.meta.resolve('../src/workbench/shared.js')));
    for (const name of names) {
      assert.equal(shared[name], module[name], `shared.${name}`);
    }
  }
});

test('capPixelRatio preserves low-density displays and caps high-density displays', () => {
  assert.equal(capPixelRatio(0.75), 0.75);
  assert.equal(capPixelRatio(1), 1);
  assert.equal(capPixelRatio(3), 1);
});

test('getCssColor reads a six-digit token off the document root', () => {
  stubDocument({});
  stubComputedStyle({ '--slate-900': ' #0f172a ', '--bare': 'A1B2C3' });
  assert.equal(getCssColor('--slate-900'), 0x0f172a);
  assert.equal(getCssColor('--bare'), 0xa1b2c3);
});

test('getCssColor returns undefined for an unset or malformed token', () => {
  stubDocument({});
  stubComputedStyle({ '--accent': 'rgb(1, 2, 3)', '--short': '#abc' });
  assert.equal(getCssColor('--accent'), undefined);
  assert.equal(getCssColor('--short'), undefined);
  assert.equal(getCssColor('--absent'), undefined);
});

test('getCssColor returns undefined without a styled document', () => {
  stubDocument({});
  assert.equal(getCssColor('--slate-900'), undefined,
    'a DOM with no getComputedStyle must not throw');
  delete globalThis.document;
  stubComputedStyle({ '--slate-900': '#0f172a' });
  assert.equal(getCssColor('--slate-900'), undefined);
});

test('initScene takes its default background from the --slate-900 token', () => {
  stubComputedStyle({ '--slate-900': '#123456' });
  assert.equal(mountScene().scene.background.hex, 0x123456);
});

test('initScene falls back to the slate-900 literal when the token is unset', () => {
  assert.equal(mountScene().scene.background.hex, 0x0f172a);
  stubComputedStyle({});
  assert.equal(mountScene().scene.background.hex, 0x0f172a);
});

test('initScene throws when the container element is absent', () => {
  stubDocument({});
  assert.throws(() => initScene('viewport', 'gl'),
    /container element #viewport not found/);
});

test('initScene throws when the canvas element is absent', () => {
  stubDocument({ viewport: sizedElement(640, 480) });
  assert.throws(() => initScene('viewport', 'gl'),
    /canvas element #gl not found/);
});

test('initScene returns the handles the tool pages destructure', () => {
  const s = mountScene();

  assert.ok(s.scene instanceof Scene);
  assert.ok(s.camera instanceof PerspectiveCamera);
  assert.ok(s.renderer instanceof WebGLRenderer);
  assert.ok(s.controls instanceof OrbitControls);
  assert.ok(s.sphere instanceof Mesh);
  assert.deepEqual(s.lights, []);
  assert.equal(typeof s.resize, 'function');
  assert.equal(typeof s.dispose, 'function');

  assert.equal(s.renderer.domElement, s.canvas);
  assert.deepEqual(s.renderer.size, [640, 480]);
  assert.equal(s.renderer.pixelRatio, 1, 'the renderer must take the capped ratio');
  assert.equal(s.controls.object, s.camera);
  assert.equal(s.controls.domElement, s.canvas);
  assert.equal(s.controls.autoRotate, false);
  assert.deepEqual(s.scene.children, [s.sphere]);
  assert.equal(s.renderer.renders, 1, 'the loop must paint one frame on start');
  assert.deepEqual(s.listeners.added, [['resize', s.resize]]);
});

test('initScene gives the canvas a focused keyboard route to OrbitControls', () => {
  const s = mountScene();

  assert.equal(s.canvas.tabIndex, 0);
  assert.deepEqual(s.canvas.listeners.map((l) => l.type), ['keydown', 'keydown']);

  s.dispose();
  assert.deepEqual(s.canvas.listeners, []);
});

test('keyboard zoom respects the camera limits and leaves browser chords alone', () => {
  const s = mountScene({cameraPosition: [0, 0, 3], minDistance: 2.9, maxDistance: 3.1});
  const distance = () => s.camera.position.length();
  for (const event of [{key: '+', ctrlKey: true}, {key: '-', metaKey: true}, {key: '=', altKey: true}, {key: 'a'}]) {
    assert.equal(s.canvas.dispatch('keydown', event).defaultPrevented, false);
    assert.equal(distance(), 3);
  }
  for (const [key, limit] of [['+', 2.9], ['-', 3.1], ['=', 2.9], ['_', 3.1]]) {
    assert.equal(s.canvas.dispatch('keydown', {key}).defaultPrevented, true);
    assert.equal(distance(), limit);
  }
  s.dispose();
});

test('initScene returns the light rig it added when lights are requested', () => {
  const s = mountScene({ lights: true, showSphere: false });

  assert.equal(s.lights.length, 3);
  assert.deepEqual(s.scene.children, s.lights);
});

test('resize retracks the container size and re-caps the pixel ratio', () => {
  const resized = [];
  const s = mountScene({
    onAfterResize: () => resized.push([s.camera.aspect, [...s.renderer.size]]),
  });

  s.container.clientWidth = 1024;
  s.container.clientHeight = 256;
  globalThis.window.devicePixelRatio = 0.5;
  s.resize();
  assert.equal(s.camera.aspect, 1024 / 256);
  assert.equal(s.camera.projectionUpdates, 1, 'a new aspect is inert until the matrix is rebuilt');
  assert.deepEqual(s.renderer.size, [1024, 256]);
  assert.deepEqual(resized, [[4, [1024, 256]]]);
  assert.equal(s.renderer.pixelRatio, 0.5, 'resize must re-read devicePixelRatio');

  // A display that changes density mid-session, e.g. a window dragged to a
  // high-DPI monitor.
  globalThis.window.devicePixelRatio = 3;
  s.resize();
  assert.equal(s.renderer.pixelRatio, 1, 'resize must cap the ratio it re-reads');

  // A collapsed container must not drive the aspect to 0, Infinity or NaN.
  s.container.clientWidth = 0;
  s.container.clientHeight = 0;
  s.resize();
  assert.equal(s.camera.aspect, 1);
  assert.deepEqual(s.renderer.size, [0, 0]);
});

test('the resize observer repaints the resized canvas before returning', () => {
  const s = mountScene({
    onAfterResize: () => assert.equal(s.renderer.renders, 1),
  });
  assert.deepEqual(s.observer.observed, [s.container]);
  s.container.clientWidth = 900;
  s.container.clientHeight = 300;
  s.observer.callback();
  assert.equal(s.camera.aspect, 3);
  assert.deepEqual(s.renderer.size, [900, 300]);
  assert.equal(s.renderer.renders, 2);
});

test('the frame loop runs onAnimate before the render and onAfterRender after it', () => {
  const order = [];
  let s = null;
  // Frame 1 runs inside initScene, before `s` exists, so it reports no render
  // count; frame 2 brackets a render whose count the handles expose.
  const mark = (tag) => () => order.push(`${tag}:${s ? s.renderer.renders : '-'}`);
  s = mountScene({ onAnimate: mark('animate'), onAfterRender: mark('afterRender') });

  assert.deepEqual(order, ['animate:-', 'afterRender:-']);
  assert.equal(s.renderer.renders, 1);
  assert.deepEqual(s.controls.updateDeltas, [0]);

  s.nextFrame();
  assert.deepEqual(order.slice(2), ['animate:1', 'afterRender:2']);
  assert.equal(s.controls.updateDeltas.length, 2, 'the loop must keep driving the controls');
});

test('auto-rotation advances by elapsed time across refresh rates', () => {
  for (const hz of [30, 144]) {
    const s = mountScene({ autoRotate: true, autoRotateSpeed: 3 });
    assert.equal(s.controls.autoRotate, true);
    assert.equal(s.controls.autoRotateSpeed, 3);
    for (let i = 0; i <= hz; i++) s.nextFrame(1000 * i / hz);
    const elapsed = s.controls.updateDeltas.reduce((sum, dt) => sum + dt, 0);
    assert.ok(Math.abs(elapsed - 1) < 1e-12, `${hz} Hz advanced ${elapsed} seconds`);
    s.dispose();
  }
});

test('auto-rotation ignores backwards timestamps and bounds long pauses', () => {
  const s = mountScene({ autoRotate: true });
  s.nextFrame(0);
  s.nextFrame(1000);
  assert.deepEqual(s.controls.updateDeltas, [0, 0, 0.1]);
});

/**
 * Asserts the frame loop and resize listener stopped first, then exactly the
 * given GPU releases ran, in any order.
 * @param {string[]} releases - The expected releases, sorted.
 */
function assertDisposeOrder(releases) {
  assert.deepEqual(log.slice(0, 3).sort(),
    ['ResizeObserver.disconnect', 'cancelAnimationFrame', 'removeEventListener']);
  assert.deepEqual(log.slice(3).sort(), releases);
}

test('dispose stops the frame loop and the resize listener before releasing GPU objects', () => {
  const s = mountScene();
  s.nextFrame();
  assert.equal(s.frames.pending, 1);
  s.dispose();

  assertDisposeOrder([
    'controls.dispose',
    'geometry.dispose',
    'material.dispose',
    'renderer.dispose',
    'renderer.forceContextLoss',
    'scene.clear',
  ]);
  assert.equal(s.frames.pending, 0, 'the pending frame handle must be cancelled');
  assert.deepEqual(s.listeners.removed, [['resize', s.resize]],
    'dispose must remove the listener initScene added');
  assert.deepEqual(s.scene.children, []);
});

test('dispose skips the sphere teardown when no reference sphere was built', () => {
  const s = mountScene({ showSphere: false });
  assert.equal(s.sphere, null);

  s.dispose();
  assertDisposeOrder([
    'controls.dispose',
    'renderer.dispose',
    'renderer.forceContextLoss',
    'scene.clear',
  ]);
});
