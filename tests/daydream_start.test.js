// daydream.js's composition root: start(deps) builds the whole app against
// injected seams (document, page target, navigator, driver, GUI factory,
// module loader).
import {getActiveURLSync} from '../src/app/state.js';
import { canonicalEffectId } from '../src/effects/effect_identity.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertIdsInMarkup } from './helpers/site_pages.js';
import { installConsoleCapture } from './helpers/fake_console.js';
import { fakeElement, restoreDocumentAfterEach } from './helpers/fake_dom.js';
import { fakeWasmModule, trackedStartApp } from './helpers/fake_app.js';

restoreDocumentAfterEach();
const startApp = trackedStartApp();

test('start assembles the app and hands back its teardown', () => {
  const { teardown, guis, listeners } = startApp();

  assert.equal(typeof teardown.dispose, 'function');
  assert.equal(teardown.disposed(), false);
  assert.equal(guis[0].namespace, 'view',
    "the global GUI root must keep the 'view' namespace its deep links are built from");
  assert.deepEqual(listeners.map(({ type }) => type).sort(),
    ['error', 'keydown', 'pagehide', 'unhandledrejection']);
});

test('a dismiss button that mounts after startup still clears the notice', () => {
  const { docListeners, elements, queried } = startApp();
  const clicks = docListeners.filter(({ type }) => type === 'click');
  assert.equal(clicks.length, 1,
    'the dismiss click is delegated to the document, not bound to one element');

  // Markup injected after construction: a different element under the same id.
  const dismiss = fakeElement('button', {connected: true});
  elements.set('apply-notice-dismiss', dismiss);
  const body = elements.get('apply-notice-body');
  body.hidden = false;
  elements.get('apply-notice-text').textContent = 'Effect change was rejected.';

  const before = queried.length;
  clicks[0].handler({ target: dismiss });

  assert.equal(body.hidden, true);
  assert.equal(elements.get('apply-notice-text').textContent, '');
  assert.equal(elements.get('canvas').focusCalls, 1);

  // Every id this path resolves at click time, pinned against the real markup.
  const resolved = queried.slice(before);
  assert.ok(resolved.length > 0, 'the click resolved no id, so nothing is pinned');
  for (const page of ['index.html', 'tools/shader.html'])
    assertIdsInMarkup(readFileSync(new URL(`../${page}`, import.meta.url), 'utf8'), resolved, page);
});

test('the global GUI carries session and deep-link controls', () => {
  const { guis } = startApp();
  const root = guis[0];

  const carries = (gui, properties) => assert.deepEqual(
    properties.filter((property) => !gui.controllers.some((c) => c.property === property)), []);
  const session = ['resolution', 'testAll', 'paused'];
  const persistent = ['labelAxes', 'cullBackSphere', 'showPip', 'povFidelity', 'povResponseScale',
    'showSweepBoundary', 'noBlackColumns', 'poleLod', 'topCap', 'bottomCap'];
  carries(root, [...session, ...persistent]);
  const keys = new Set(root.collectUrlKeys());
  for (const prop of persistent) assert.ok(keys.has(`view.${prop}`), prop);
  for (const prop of session) assert.ok(!keys.has(`view.${prop}`), prop);
  const segments = root.folders.find((f) => f.namespace === 'Segmented POV');
  assert.ok(segments, 'the segmented folder name is a deep-link key segment');
  carries(segments, ['segmented', 'segments', 'boundaries']);
  for (const prop of ['segmented', 'segments'])
    assert.equal(segments.ctrl(prop).session, undefined,
      `'${prop}' must stay deep-linked (add, not addSession)`);
  const recording = root.folders.find((f) => f.namespace === 'Recording');
  carries(recording, ['recQuality', 'recResolution', 'recFormat', 'record']);
});

test('the column toggle follows the loaded effect default and accepts manual changes', async () => {
  const app = startApp({ loadModule: async () => fakeWasmModule() });
  const control = app.guis[0].ctrl('noBlackColumns');
  assert.equal(control.listening, true);
  assert.equal(control.getValue(), false);
  await app.teardown.ready;
  assert.equal(control.getValue(), true);
  app.driver.invalidated = false;
  control.setValue(false);
  assert.equal(app.driver.noBlackColumns, false);
  assert.equal(app.driver.invalidated, true);
});

test('explicit column-layout choices survive the initial effect default', async () => {
  for (const strobe of [false, true]) {
    for (const noBlackColumns of [false, true]) {
      const module = fakeWasmModule();
      module.HolosphereEngine.prototype.strobeColumns = () => strobe;
      const app = startApp({
        hydratedView: { noBlackColumns },
        loadModule: async () => module,
      });
      await app.teardown.ready;
      const control = app.guis[0].ctrl('noBlackColumns');
      assert.equal(control.getValue(), noBlackColumns);
      assert.equal(app.driver.noBlackColumns, noBlackColumns);
    }
  }
});

test('legacy presentation query parameters are removed from shared URLs', () => {
  const {urlWrites} = startApp({search: '?view.povPresentation=raw&view.povExposureMs=187'});
  getActiveURLSync().flush();
  const params = new URL(urlWrites.at(-1), 'https://example.test').searchParams;
  assert.equal(params.has('view.povPresentation'), false);
  assert.equal(params.has('view.povExposureMs'), false);
});

test('a workbench-only effect deep link is handed to the workbench page', () => {
  for (const effect of ['ShaderChain', 'alien-brain']) {
    const app = startApp({ search: `?effect=${effect}` });
    assert.deepEqual(app.replaced, [`/tools/shader.html?effect=${canonicalEffectId(effect)}`]);
    assert.equal(app.guis.length, 0);
    assert.deepEqual(app.listeners, []);
    assert.equal(app.teardown.disposed(), false);
    app.teardown.dispose();
    assert.equal(app.teardown.disposed(), true);
  }
});

test('the workbench page builds no segmented POV controls', () => {
  const { guis } = startApp({ daydreamMode: 'shader-workbench' });

  assert.equal(
    guis[0].folders.find((f) => f.namespace === 'Segmented POV'), undefined,
    'workbench effects are programmed through setShaderChain and no worker '
    + 'message carries that program, so a pool would composite a preview built '
    + 'from a bare ShaderChain; offering the controls at all -- or leaving them '
    + 'deep-linkable -- ships that silent difference');
});

test('the record button is offered only once an engine exists', () => {
  const { guis } = startApp();
  const record = guis[0].folders
    .find((f) => f.namespace === 'Recording').controllers
    .find((c) => c.property === 'record');

  assert.equal(record.enabled, false,
    'recording needs the recorder the module-ready path builds');
});

test('a keydown on the page target reaches the driver', () => {
  const { driver, listeners } = startApp();
  const { handler: onKeyDown } = listeners.find(({ type }) => type === 'keydown');

  onKeyDown({ key: ' ', target: {}, preventDefault() {} });
  assert.equal(driver.keys.length, 1, 'the global handler must dispatch to the driver');
});

test('the teardown releases the page listeners and the GUI it built', () => {
  const { teardown, driver, guis, listeners, docListeners } = startApp();

  teardown.dispose();
  assert.equal(teardown.disposed(), true);
  assert.deepEqual(listeners, [], 'every page listener must be removed');
  assert.deepEqual(docListeners, [], 'every document listener must be removed');
  assert.equal(guis[0].destroyed, 1, 'the global GUI must be destroyed');
  assert.equal(driver.disposed, true, 'the driver owns GPU buffers');
});

test('a failed engine load reports and disarms the Test All ticker', async (t) => {
  const cancelTicker = t.mock.method(globalThis, 'clearInterval');
  const captured = installConsoleCapture('error');
  let app;
  try {
    app = startApp({ loadModule: () => Promise.reject(new Error('no wasm')) });
    app.guis[0].ctrl('testAll').setValue(true);
    await app.teardown.ready;
  } finally {
    captured.restore();
  }

  assert.match(captured.messages.join('|'),
    /Failed to initialize the Holosphere renderer[\s\S]*no wasm/,
    'the load failure must name the renderer and carry the underlying error');

  const testAll = app.guis[0].ctrl('testAll');
  assert.equal(testAll.getValue(), false);
  assert.equal(cancelTicker.mock.calls.length, 1);
  assert.equal(testAll.enabled, false,
    'without an engine the ticker would spin for the page lifetime');
  assert.ok(app.elements.get('loading-overlay').classList.contains('error'),
    'the failure must reach the overlay, not only the console');
});

test('retired shader identities are absent from simulator routing', () => {
  for (const effect of ['Shader', 'ShaderBall', 'ShaderWorkbench']) {
    const app = startApp({search: `?effect=${effect}`});
    assert.deepEqual(app.replaced, []);
    assert.equal(app.guis.length, 1);
  }
});

test('legacy simulator links and explicit canonical simulator links retain their route', () => {
  for (const search of ['?effect=AlienBrain', '?effect=alien-brain&view=simulator',
    '?effect=Comets', '?effect=comets']) {
    const app = startApp({ search });
    assert.deepEqual(app.replaced, []);
    assert.ok(app.guis.length > 0);
  }
});

test('authoring page accepts legacy and canonical document aliases', () => {
  for (const effect of ['AlienBrain', 'alien-brain']) {
    const app = startApp({daydreamMode: 'shader-workbench', search: `?effect=${effect}`});
    assert.deepEqual(app.replaced, []);
    assert.ok(app.guis.length > 0);
  }
});

test('Pause Presets is absent for one preset and no animated parameter', async () => {
  const module = fakeWasmModule();
  module.HolosphereEngine.prototype.getPresetCount = () => 1;
  const app = startApp({ loadModule: async () => module });
  await app.teardown.ready;
  const panel = app.guis.find((gui) => gui.namespace === 'fx');
  assert.ok(panel);
  assert.equal(panel.controllers.some((controller) => controller.property === 'pause'), false);
});

test('the shader workbench offers no Test All control', () => {
  const { guis } = startApp({ daydreamMode: 'shader-workbench' });
  assert.equal(guis[0].controllers.some(c => c.property === 'testAll'), false);
});
