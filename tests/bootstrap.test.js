import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import {
  loadApplication, ModuleImportTimeoutError, bootRemedy, bootstrap, refreshModuleCache, refreshWithDeadline, showBootstrapFailure,
  StaleModuleError, STALE_MODULE_REMEDY, VENDOR_REMEDY, REFRESH_DEADLINE_MS,
  APPLICATION_IMPORT_DEADLINE_MS, REFRESH_CONCURRENCY,
} from '../src/app/bootstrap.js';
import { fakeElement, installDocument, restoreDocumentAfterEach } from './helpers/fake_dom.js';

restoreDocumentAfterEach();

function fakeDocument() {
  const overlay = fakeElement('div', { connected: true });
  const spinner = fakeElement('div');
  spinner.className = 'spinner';
  overlay.append(spinner);
  const doc = installDocument({
    createElement: (tagName) => fakeElement(tagName),
    getElementById: (id) => id === 'loading-overlay' ? overlay : null,
  });
  return {
    doc,
    overlay,
    // Returns the click handler's refresh-then-reload chain for the caller to await.
    click: (element) => element.listeners.find(({ type }) => type === 'click')?.handler(),
  };
}

const quietLogger = { error() {} };
const childWithClass = (overlay, className) =>
  overlay.children.find((child) => child.className === className);

test('bootstrap catches a synchronous loader throw', async () => {
  const { doc, overlay } = fakeDocument();
  const loaded = await bootstrap({
    loader: () => { throw new Error('WebGL unavailable'); },
    document: doc,
    logger: quietLogger,
    performance: {},
  });

  assert.equal(loaded, false);
  assert.equal(overlay.classList.contains('error'), true);
  assert.equal(overlay.getAttribute('role'), 'alert',
    'the polite loading status is promoted to an assertive alert');
  assert.equal(childWithClass(overlay, 'spinner'), undefined);
  assert.equal(childWithClass(overlay, 'load-error-detail').textContent,
    'Error: WebGL unavailable', 'the detail names the error type');
});

test('bootstrap catches a rejected module import', async () => {
  const { doc, overlay } = fakeDocument();
  const loaded = await bootstrap({
    loader: () => Promise.reject(new TypeError('module fetch failed')),
    document: doc,
    logger: quietLogger,
    performance: {},
  });

  assert.equal(loaded, false);
  assert.equal(childWithClass(overlay, 'load-error-detail').textContent,
    'TypeError: module fetch failed');
});

test('bootstrap leaves the loading overlay intact after a successful import', async () => {
  const { doc, overlay } = fakeDocument();
  let calls = 0;
  const loaded = await bootstrap({
    loader: async () => { calls += 1; },
    document: doc,
    logger: quietLogger,
    performance: {},
  });

  assert.equal(loaded, true);
  assert.equal(calls, 1);
  assert.equal(overlay.classList.contains('error'), false);
  assert.ok(childWithClass(overlay, 'spinner'));
});

test('failure detail is assigned as text without interpreting markup', () => {
  const { doc, overlay } = fakeDocument();
  const markup = '<img src=x onerror=alert(1)>';

  assert.doesNotThrow(() => showBootstrapFailure(
    { message: markup }, { document: doc }));
  assert.equal(childWithClass(overlay, 'load-error-detail').textContent, markup);
});

// Chrome, Firefox and Safari wordings for a module load the browser could not
// complete, plus the bare-specifier failure an unresolved import map raises.
const FETCH_FAILURES = [
  'Failed to fetch dynamically imported module: http://localhost:8000/daydream.js',
  'error loading dynamically imported module: http://localhost:8000/daydream.js',
  'Importing a module script failed.',
  "Failed to resolve module specifier 'three'",
];

test('a module the browser could not fetch gets the CDN remedy', () => {
  for (const message of FETCH_FAILURES) {
    const { doc, overlay } = fakeDocument();
    showBootstrapFailure(new TypeError(message), { document: doc });
    const remedy = childWithClass(overlay, 'load-error-remedy')?.textContent;
    assert.equal(remedy, VENDOR_REMEDY, message);
    assert.match(remedy, /cdn\.jsdelivr\.net/);
    assert.match(remedy, /In a local checkout, populate the vendored copies.*importmap:local/);
  }
});

test('a module that failed to link gets the stale-cache remedy', () => {
  const { doc, overlay } = fakeDocument();

  showBootstrapFailure(
    new SyntaxError(
      "The requested module './frame_constants.js' does not provide an export " +
      "named 'SLOW_FRAME_MS'"),
    { document: doc });

  assert.equal(childWithClass(overlay, 'load-error-remedy').textContent,
    STALE_MODULE_REMEDY,
    'a deploy-skew failure is sent to the cache remedy, not the CDN one');
});

test('a version guard that tripped gets the stale-cache remedy', () => {
  const { doc, overlay } = fakeDocument();

  showBootstrapFailure(
    new StaleModuleError(
      'Cached segment_controller.js is incompatible; reload the simulator.'),
    { document: doc });

  assert.equal(childWithClass(overlay, 'load-error-remedy').textContent,
    STALE_MODULE_REMEDY,
    'a guard that reads a version number raises no SyntaxError, so without a '
    + 'type of its own the one failure the sweep repairs is offered no remedy');
});

test('a failure past the module graph carries no remedy', () => {
  const { doc, overlay } = fakeDocument();

  showBootstrapFailure(new Error('WebGL unavailable'), { document: doc });

  assert.equal(childWithClass(overlay, 'load-error-remedy'), undefined,
    'the engine and initial-apply failures are past the vendor libraries');
  assert.ok(childWithClass(overlay, 'context-lost-reload'),
    'the reload control survives a failure with no remedy');
});

test('the failure overlay moves focus onto its reload button', () => {
  const { doc, overlay } = fakeDocument();

  showBootstrapFailure(new Error('failed'), { document: doc });

  assert.equal(overlay.getAttribute('role'), 'alert');
  assert.equal(childWithClass(overlay, 'context-lost-reload').focusCalls, 1);
  assert.equal(doc.activeElement, childWithClass(overlay, 'context-lost-reload'));
});

test('reload button refreshes the module cache before reloading', async () => {
  const { doc, overlay, click } = fakeDocument();
  const order = [];
  showBootstrapFailure(new Error('failed'), {
    document: doc,
    location: { reload() { order.push('reload'); } },
    refresh: async () => { order.push('refresh'); },
  });

  const reload = childWithClass(overlay, 'context-lost-reload');
  assert.equal(reload.textContent, 'Reload');
  await click(reload);
  assert.deepEqual(order, ['refresh', 'reload']);
});

test('the reload button reports the sweep and cannot be re-fired', async () => {
  const { doc, overlay, click } = fakeDocument();
  let refreshes = 0;
  showBootstrapFailure(new Error('failed'), {
    document: doc,
    location: { reload() {} },
    refresh: async () => { refreshes += 1; },
  });

  const reload = childWithClass(overlay, 'context-lost-reload');
  await click(reload);

  assert.equal(reload.textContent, 'Reloading…');
  assert.equal(reload.disabled, true);
  assert.equal(refreshes, 1);
  reload.dispatch('click');
  assert.equal(refreshes, 1, 'the disabled button cannot start a second sweep');
});

test('bootstrap widens the resource-timing buffer before the module graph loads', async () => {
  const { doc } = fakeDocument();
  const order = [];
  const loaded = await bootstrap({
    loader: async () => { order.push('load'); },
    document: doc,
    logger: quietLogger,
    performance: { setResourceTimingBufferSize: (size) => order.push(size) },
  });

  assert.equal(loaded, true);
  assert.equal(order.length, 2);
  assert.ok(order[0] > 250,
    'a full 250-entry buffer drops later entries, which can leave application modules unlisted');
  assert.equal(order[1], 'load', 'a module loaded before the widening is unlisted');
});

test('bootstrap loads on a page whose performance object lacks the control', async () => {
  const { doc } = fakeDocument();
  assert.equal(await bootstrap({
    loader: async () => {},
    document: doc,
    logger: quietLogger,
    performance: {},
  }), true);
});

test('the reload sweep runs on the deadline’s abort signal', async () => {
  const { doc, overlay, click } = fakeDocument();
  let signal = null;
  showBootstrapFailure(new Error('failed'), {
    document: doc,
    location: { reload() {} },
    refresh: async (dependencies) => { signal = dependencies?.signal ?? null; },
  });

  await click(childWithClass(overlay, 'context-lost-reload'));

  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false, 'a sweep that finished was never aborted');
});

// A stalled connection fires no error of its own.
test('refreshWithDeadline aborts a stalled sweep and releases the reload', async () => {
  let expire = null;
  let requestedDelay = null;
  let cleared = 0;
  const timers = {
    setTimeout: (fn, delay) => { expire = fn; requestedDelay = delay; return { unref() {} }; },
    clearTimeout: () => { cleared += 1; },
  };
  let swept = null;
  const settled = refreshWithDeadline(({ signal }) => {
    swept = signal;
    return new Promise(() => {});
  }, { timers });

  assert.equal(requestedDelay, REFRESH_DEADLINE_MS);
  expire();
  await settled;

  assert.equal(swept.aborted, true);
  assert.equal(cleared, 1, 'the deadline timer is released with the race');
});

test('refreshWithDeadline survives a sweep that rejects or throws outright', async () => {
  let cleared = 0;
  const timers = {
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => { cleared += 1; },
  };
  const swept = [];

  await assert.doesNotReject(() => refreshWithDeadline(({ signal }) => {
    swept.push(signal);
    return Promise.reject(new TypeError('offline'));
  }, { timers }));

  assert.equal(swept.length, 1, 'the sweep the deadline races is the one passed in');
  assert.equal(swept[0].aborted, false, 'a sweep that rejected was never aborted');
  assert.equal(cleared, 1, 'a rejected sweep releases the deadline timer');

  await assert.doesNotReject(() => refreshWithDeadline(({ signal }) => {
    swept.push(signal);
    throw new TypeError('no fetch');
  }, { timers }));

  assert.equal(swept.length, 2);
  assert.equal(cleared, 2,
    'a synchronous throw leaves the deadline armed with nothing to abort');
});

test('reload button still reloads when the cache refresh fails', async () => {
  const { doc, overlay, click } = fakeDocument();
  let reloads = 0;
  showBootstrapFailure(new Error('failed'), {
    document: doc,
    location: { reload() { reloads += 1; } },
    refresh: () => Promise.reject(new TypeError('offline')),
  });

  await click(childWithClass(overlay, 'context-lost-reload'));
  assert.equal(reloads, 1);
});

test('a reload the page refuses hands the button back', async () => {
  const { doc, overlay, click } = fakeDocument();
  const logged = [];
  showBootstrapFailure(new Error('failed'), {
    document: doc,
    location: { reload() { throw new Error('navigation blocked'); } },
    refresh: async () => {},
    logger: { error: (...args) => logged.push(args) },
  });

  const reload = childWithClass(overlay, 'context-lost-reload');
  await assert.doesNotReject(() => Promise.resolve(click(reload)));
  assert.equal(reload.disabled, false);
  assert.equal(reload.textContent, 'Reload');
  assert.equal(logged.length, 1, 'the dead-end is reported, not swallowed');
});

const fakeTimeline = (...names) => ({
  getEntriesByType: (type) => type === 'resource' ? names.map((name) => ({ name })) : [],
});

test('refreshModuleCache re-fetches same-origin scripts past the cache', async () => {
  const calls = [];
  await refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline(
      'http://localhost:8000/daydream.js',
      'http://localhost:8000/effect_sequencing.js',
      'http://localhost:8000/effect_sequencing.js',
      'http://localhost:8000/tools/shared.js?v=2',
      // '.mjs' does not end in '.js'.
      'http://localhost:8000/shader/shader_workbench.mjs',
      'http://localhost:8000/shader/sha256.mjs',
      // The glue appends the binary's content hash as a query.
      'http://localhost:8000/generated/holosphere_wasm.wasm?v=fd73baf',
    ),
    fetch: (url, options) => { calls.push([url, options]); return Promise.resolve(); },
  });

  // The binary leads; the rest keep load order.
  assert.deepEqual(calls.map(([url]) => url), [
    'http://localhost:8000/generated/holosphere_wasm.wasm?v=fd73baf',
    'http://localhost:8000/daydream.js',
    'http://localhost:8000/effect_sequencing.js',
    'http://localhost:8000/tools/shared.js?v=2',
    'http://localhost:8000/shader/shader_workbench.mjs',
    'http://localhost:8000/shader/sha256.mjs',
  ]);
  for (const [, options] of calls) assert.deepEqual(options, { cache: 'reload' });
});

test('refreshModuleCache bounds how many re-fetches are in flight', async () => {
  const urls = Array.from({ length: 30 }, (_, i) => `http://localhost:8000/m${i}.js`);
  const release = [];
  let inFlight = 0;
  let peak = 0;

  const sweep = refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline(...urls),
    fetch: () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return new Promise((resolve) => release.push(() => {
        inFlight -= 1;
        resolve({ body: null, arrayBuffer: async () => {} });
      }));
    },
  });

  while (release.length > 0) {
    release.splice(0).forEach((fn) => fn());
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await sweep;

  assert.ok(peak > 1, 'the sweep runs re-fetches in parallel');
  assert.ok(peak <= REFRESH_CONCURRENCY && peak < urls.length,
    `${peak} re-fetches were in flight at once`);
});

// An unread response body is aborted on collection and leaves the cache entry stale.
function fakeBody(chunks, gate = Promise.resolve()) {
  const body = { pending: chunks, drained: false };
  body.response = {
    body: {
      getReader: () => ({
        read: async () => {
          await gate;
          if (body.pending === 0) {
            body.drained = true;
            return { done: true, value: undefined };
          }
          body.pending -= 1;
          return { done: false, value: new Uint8Array(1) };
        },
      }),
    },
  };
  return body;
}

test('refreshModuleCache reads every re-fetched body to completion', async () => {
  const bodies = new Map([
    ['http://localhost:8000/daydream.js', fakeBody(1)],
    ['http://localhost:8000/generated/holosphere_wasm.wasm', fakeBody(4)],
  ]);

  await refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline(...bodies.keys()),
    fetch: (url) => Promise.resolve(bodies.get(url).response),
  });

  for (const [url, body] of bodies) {
    assert.equal(body.drained, true, `${url} settled on its headers, uncached`);
  }
});

test('refreshModuleCache reads a response that carries no body stream', async () => {
  let reads = 0;
  await assert.doesNotReject(() => refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline('http://localhost:8000/daydream.js'),
    fetch: async () => ({ body: null, arrayBuffer: async () => { reads += 1; } }),
  }));
  assert.equal(reads, 1);
});

test('the reload waits for the re-fetched binary to finish streaming', async () => {
  const { doc, overlay, click } = fakeDocument();
  const order = [];
  let release;
  const body = fakeBody(1, new Promise((resolve) => { release = resolve; }));
  showBootstrapFailure(new Error('failed'), {
    document: doc,
    location: { reload() { order.push('reload'); } },
    refresh: () => refreshModuleCache({
      origin: 'http://localhost:8000',
      performance: fakeTimeline('http://localhost:8000/generated/holosphere_wasm.wasm'),
      fetch: async () => body.response,
    }),
  });

  const clicked = click(childWithClass(overlay, 'context-lost-reload'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(order, [], 'the reload fired while the binary was still streaming');

  release();
  await clicked;
  assert.equal(body.drained, true);
  assert.deepEqual(order, ['reload']);
});

test('refreshModuleCache re-fetches on the signal and drops the queue on abort', async () => {
  const urls = Array.from({ length: 12 }, (_, i) => `http://localhost:8000/m${i}.js`);
  const controller = new AbortController();
  const calls = [];

  await refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline(...urls),
    signal: controller.signal,
    fetch: (url, options) => {
      calls.push([url, options]);
      controller.abort();
      return Promise.resolve({ body: null, arrayBuffer: async () => {} });
    },
  });

  // The abort lands before any other lane takes its first url.
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], { cache: 'reload', signal: controller.signal });
});

test('refreshModuleCache skips cross-origin and unrelated resources', async () => {
  const calls = [];
  await refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline(
      'https://cdn.jsdelivr.net/npm/three@0.183.1/build/three.module.js',
      'https://cdn.jsdelivr.net/npm/some-pkg/dist/some.wasm',
      'http://localhost:8000/index.html',
      'http://localhost:8000/favicon.svg',
      'http://localhost:8000/image.png',
      'http://localhost:8000/styles/index.css',
      'http://localhost:8000/generated/pov_segment_map.json',
      'http://localhost:8000/bootstrap.js',
    ),
    fetch: (url) => { calls.push(url); return Promise.resolve(); },
  });

  assert.deepEqual(calls, [
    'http://localhost:8000/styles/index.css',
    'http://localhost:8000/generated/pov_segment_map.json',
    'http://localhost:8000/bootstrap.js',
  ]);
});

test('refreshModuleCache sweeps every URL past rejected re-fetches', async () => {
  const urls = Array.from({ length: 2 * REFRESH_CONCURRENCY + 1 },
    (_, index) => `http://localhost:8000/module-${index}.js`);
  const requested = [];
  await assert.doesNotReject(() => refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline(...urls),
    fetch: (url) => {
      requested.push(url);
      return Promise.reject(new TypeError('network down'));
    },
  }));
  assert.deepEqual(requested, urls);
});

test('refreshModuleCache does not fetch without a timeline', async () => {
  let fetches = 0;
  await assert.doesNotReject(() => refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: null,
    fetch: () => { fetches += 1; },
  }));
  assert.equal(fetches, 0);
});

test('refreshModuleCache tolerates a rejected response body', async () => {
  await assert.doesNotReject(() => refreshModuleCache({
    origin: 'http://localhost:8000',
    performance: fakeTimeline('http://localhost:8000/daydream.js'),
    fetch: async () => ({
      body: { getReader: () => ({ read: () => Promise.reject(new TypeError('aborted')) }) },
    }),
  }));
});

test('showBootstrapFailure reports whether an overlay carried the failure', () => {
  const { doc } = fakeDocument();
  assert.equal(showBootstrapFailure(new Error('failed'), { document: doc }), true);
  assert.equal(showBootstrapFailure(new Error('failed'), {
    document: { getElementById: () => null },
  }), false);
});

test('bootstrap falls back to a fatal banner when there is no overlay', async () => {
  const messages = [];
  const loaded = await bootstrap({
    loader: () => { throw new Error('offline'); },
    document: { getElementById: () => null },
    logger: quietLogger,
    performance: {},
    fatal: (message) => messages.push(message),
  });

  assert.equal(loaded, false);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Failed to start the simulator\b.*\boffline\b/);
});

test('bootstrap leaves the fatal banner alone when the overlay renders', async () => {
  const { doc, overlay } = fakeDocument();
  let fatals = 0;
  await bootstrap({
    loader: () => Promise.reject(new Error('boom')),
    document: doc,
    logger: quietLogger,
    performance: {},
    fatal: () => { fatals += 1; },
  });

  assert.equal(fatals, 0);
  assert.equal(childWithClass(overlay, 'load-error-detail').textContent, 'Error: boom');
});

// Booting is the entry module's job alone; bootstrap.js has no import-time boot.
test('index boots through the entry module and bootstrap.js stays importable', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<link href="\.\/favicon\.svg" rel="icon"/);
  assert.match(html, /<script type="module" src="src\/app\/main\.js"[^>]*><\/script>/);
  assert.equal([...html.matchAll(/<script\b[^>]*type="module"/g)].length, 1);
  // A fresh process imports the module once, outside this file's coverage.
  const probe = `
    let widened = 0;
    performance.setResourceTimingBufferSize = () => { widened++; };
    const touched = [];
    globalThis.document = new Proxy({}, {
      get: (target, key) => { touched.push(String(key)); return undefined; },
    });
    await import(${JSON.stringify(new URL('../src/app/bootstrap.js', import.meta.url).href)});
    await new Promise((resolve) => setImmediate(resolve));
    process.stdout.write(JSON.stringify({ widened, touched }));
  `;
  const env = { ...process.env };
  delete env.NODE_V8_COVERAGE;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe],
    { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  const { widened, touched } = JSON.parse(run.stdout);
  assert.equal(widened, 0, 'importing bootstrap.js does not boot');
  assert.deepEqual(touched, []);
});

test('index identifies new-window tool links and associates stats headers', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const expectedTools = readdirSync(new URL('../tools/', import.meta.url))
    .filter((name) => name.endsWith('.html')).sort();
  const linkedTools = [...html.matchAll(/href="tools\/([^"]+)"/g)]
    .map(([, name]) => name).sort();
  assert.deepEqual(linkedTools, expectedTools);
  const toolLinks = [...html.matchAll(/<a\b[^>]*href="tools\/[^"]+"[^>]*>.*?<\/a>/g)];
  assert.equal(toolLinks.length, linkedTools.length);
  for (const [link] of toolLinks) {
    assert.match(link, /target="_blank"/);
    assert.match(link, /rel="noopener"/);
    assert.match(link, /opens in a new window/);
  }
  const headers = [...html.matchAll(/<th\b[^>]*>/g)].map(([tag]) => tag);
  assert.ok(headers.length > 0);
  for (const header of headers) assert.match(header, /\bscope="col"/);
});

test('WASM compile and link failures offer the stale-cache remedy', () => {
  for (const ErrorType of [WebAssembly.LinkError, WebAssembly.CompileError]) {
    const { doc, overlay } = fakeDocument();
    showBootstrapFailure(new ErrorType('stale module'), { document: doc });
    assert.equal(childWithClass(overlay, 'load-error-remedy').textContent, STALE_MODULE_REMEDY);
  }
});

test('boot failure advice tolerates an absent WebAssembly global', () => {
  const wasm = globalThis.WebAssembly;
  try {
    delete globalThis.WebAssembly;
    assert.equal(bootRemedy(new Error('unavailable')), '');
    assert.equal(bootRemedy(new SyntaxError('stale')), STALE_MODULE_REMEDY);
  } finally {
    globalThis.WebAssembly = wasm;
  }
});

test('a stalled application import expires with vendor guidance', async () => {
  let expire;
  const timers = { setTimeout(callback, ms) { assert.equal(ms, APPLICATION_IMPORT_DEADLINE_MS); expire = callback; return 1; }, clearTimeout() {} };
  const pending = loadApplication({ importModule: () => new Promise(() => {}), timers });
  expire();
  await assert.rejects(pending, error => error instanceof ModuleImportTimeoutError
    && bootRemedy(error) === VENDOR_REMEDY);
});

test('application start runs after the import deadline is cleared', async () => {
  let cleared = false;
  const timers = { setTimeout() { return 1; }, clearTimeout() { cleared = true; } };
  assert.equal(await loadApplication({ timers,
    importModule: async () => ({ start() { assert.equal(cleared, true); return 7; } }),
  }), 7);
});
