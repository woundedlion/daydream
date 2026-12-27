import { installFakeTimers } from './helpers/fake_timers.js';
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

import { ModuleWarmer, warmModules, pageWarmer, GRAPH, WARM_INTERVAL_MS, WARM_DEADLINE_MS, EMPTY_WASM } from './helpers/module_warmer_harness.js';
beforeEach(() => pageWarmer.discard());

test('default warm uses its served module URL, global fetch, and clears its deadline', async (t) => {
  const moduleUrl = 'https://daydream.test/nested/src/segments/module_warmer.js';
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url === moduleUrl) return {
        format: 'module', shortCircuit: true,
        source: readFileSync(new URL('../src/segments/module_warmer.js', import.meta.url), 'utf8'),
      };
      if (url === new URL('../shared/deadline.js', moduleUrl).href) return {
        format: 'module', shortCircuit: true,
        source: readFileSync(new URL('../src/shared/deadline.js', import.meta.url), 'utf8'),
      };
      return nextLoad(url, context);
    },
  });
  const requested = [];
  const clock = installFakeTimers();
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(url.href);
    const bytes = url.pathname.endsWith('.wasm') ? EMPTY_WASM
      : new TextEncoder().encode('new URL("holosphere_wasm.wasm?v=abc123", import.meta.url)');
    return { ok: true, arrayBuffer: async () => bytes.buffer };
  });
  try {
    const { ModuleWarmer, WARM_DEADLINE_MS } = await import(moduleUrl);
    const warmer = new ModuleWarmer();
    await warmer.warm();
    assert.ok(warmer.module instanceof WebAssembly.Module);
    assert.equal(requested.length, GRAPH.length + 1);
    assert.ok(requested.every((url) => url.startsWith('https://daydream.test/nested/')));
    assert.ok(requested.includes('https://daydream.test/nested/generated/holosphere_wasm.wasm?v=abc123'));
    assert.equal(clock.timers.length, 1);
    assert.equal(clock.timers[0].delay, WARM_DEADLINE_MS);
    assert.equal(clock.isPending(clock.timers[0]), false);
  } finally {
    hooks.deregister();
    clock.restore();
  }
});

test('warming settles when the deadline wrapper starts it asynchronously', async () => {
  const deadlineUrl = 'data:text/javascript,export const raceDeadline = (start) => Promise.resolve().then(start)';
  const source = readFileSync(new URL('../src/segments/module_warmer.js', import.meta.url), 'utf8')
    .replace("'../shared/deadline.js'", JSON.stringify(deadlineUrl));
  const { ModuleWarmer: DeferredWarmer } = await import('data:text/javascript,' + encodeURIComponent(source));
  const warmer = new DeferredWarmer();
  const glue = new TextEncoder().encode('new URL("holosphere_wasm.wasm?v=abc123", import.meta.url)');
  await warmer.warm({
    baseUrl: 'https://daydream.test/src/segments/module_warmer.js',
    fetch: async (url) => ({
      arrayBuffer: async () => url.pathname.endsWith('.wasm') ? EMPTY_WASM.buffer : glue.buffer,
    }),
  });
  assert.ok(warmer.module instanceof WebAssembly.Module);
});

test('warmModules revalidates the whole worker module graph', async () => {
  const calls = [];
  const response = { arrayBuffer: () => Promise.resolve(EMPTY_WASM.buffer) };
  await warmModules({
    baseUrl: 'http://localhost:8000/src/segments/segment_controller.js',
    minIntervalMs: 0,
    fetch: (url, options) => {
      calls.push([url.href, options]);
      return Promise.resolve(response);
    },
  });

  // The worker's own import graph plus the binary its glue streams.
  const graph = [...GRAPH, 'generated/holosphere_wasm.wasm?v=abc123'];
  assert.deepEqual(calls.map(([url]) => url).sort(),
    graph.map((file) => `http://localhost:8000/${file}`).sort(),
    'every static import of the worker, or a stale one survives the warm');
  // Every fetch revalidates, the binary included.
  for (const [, options] of calls) {
    assert.equal(options.cache, 'no-cache');
    assert.equal(options.signal.aborted, false);
  }
  // One controller for the graph: the deadline abandons the whole warm.
  assert.equal(new Set(calls.map(([, options]) => options.signal)).size, 1);
});

test('a stalled warm is abandoned on its deadline so the spawn still runs',
  async (t) => {
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
    const warmer = new ModuleWarmer();
    await warmer.warm({
      baseUrl: 'http://localhost:8000/stalled/src/segments/segment_controller.js',
      now: () => 0,
      minIntervalMs: 0,
      fetch: () => Promise.resolve({
        arrayBuffer: () => Promise.resolve(EMPTY_WASM.buffer),
      }),
    });
    assert.ok(warmer.module instanceof WebAssembly.Module, 'the first warm compiled');

    /** @type {Array<() => void>} */
    const expire = [];
    let aborted = 0;
    const stalled = {
      baseUrl: 'http://localhost:8000/stalled/src/segments/segment_controller.js',
      now: () => WARM_INTERVAL_MS,
      minIntervalMs: WARM_INTERVAL_MS,
      timers: {
        setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => {
          assert.equal(ms, WARM_DEADLINE_MS);
          expire.push(fn);
          return { unref() {} };
        },
        clearTimeout: () => {},
      },
      fetch: (/** @type {URL} */ url, /** @type {*} */ options) => {
        assert.ok(url instanceof URL);
        return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            aborted += 1;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      },
    };
    const warm = warmer.warm(stalled);

    assert.equal(expire.length, 1, 'the warm armed exactly one deadline');
    expire[0]();
    await warm;

    assert.equal(aborted, GRAPH.length, 'every stalled re-fetch was aborted');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /module warm did not finish within/);
    assert.equal(warmer.module, null,
      'the abandoned warm hands the pool a module it never revalidated');
    const retried = warmer.warm(stalled);
    assert.equal(expire.length, 2, 'an aborted warm re-arms within the dedupe window');
    expire[1]();
    await retried;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(aborted, 2 * GRAPH.length);
  });

test('a re-warm inside the dedupe window is skipped', async () => {
  let calls = 0;
  let now = 0;
  const response = { arrayBuffer: () => Promise.resolve(EMPTY_WASM.buffer) };
  const deps = {
    baseUrl: 'http://localhost:8000/src/segments/segment_controller.js',
    minIntervalMs: WARM_INTERVAL_MS,
    fetch: () => { calls++; return Promise.resolve(response); },
    now: () => now,
  };
  const warmer = new ModuleWarmer();
  await warmer.warm(deps);
  assert.equal(calls, GRAPH.length + 1, 'a first warm fetches the whole module graph');

  now += WARM_INTERVAL_MS - 1;
  await warmer.warm(deps);
  assert.equal(calls, GRAPH.length + 1, 'a slider-drag re-warm reuses the previous warm');

  now += 1;
  await warmer.warm(deps);
  assert.equal(calls, 2 * (GRAPH.length + 1), 'a warm on the window boundary fetches again');
});

test('a repeated warm joins its unfinished download past the dedupe window', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const warmer = new ModuleWarmer();
  /** @type {AbortSignal[]} */
  const signals = [];
  /** @type {(() => void)[]} */
  const release = [];
  let now = 0;
  const deps = {
    baseUrl: 'https://daydream.test/slow/src/segments/segment_worker.js',
    now: () => now,
    fetch: (url, { signal }) => {
      signals.push(signal);
      return new Promise((resolve) => {
        release.push(() => resolve({ arrayBuffer: async () => EMPTY_WASM.buffer }));
      });
    },
  };
  const first = warmer.warm(deps);
  const started = signals.length;
  assert.equal(started, GRAPH.length);

  now += WARM_INTERVAL_MS;
  const second = warmer.warm(deps);
  assert.equal(signals.length, started, 'the repeat started no second fetch');
  assert.ok(signals.every((signal) => !signal.aborted), 'the repeat kept the first download');

  for (const finish of release.splice(0)) finish();
  await new Promise((resolve) => setImmediate(resolve));
  for (const finish of release.splice(0)) finish();
  await Promise.all([first, second]);
  assert.ok(warmer.module instanceof WebAssembly.Module);

  const settled = signals.length;
  const third = warmer.warm(deps);
  assert.equal(signals.length, settled + GRAPH.length, 'a settled warm no longer blocks the next');
  warmer.discard();
  const fourth = warmer.warm({ ...deps, minIntervalMs: 0 });
  assert.equal(signals.length, settled + 2 * GRAPH.length, 'a discarded warm is not joined');
  assert.ok(signals.slice(settled, settled + GRAPH.length).every((signal) => signal.aborted));

  while (release.length) {
    for (const finish of release.splice(0)) finish();
    await new Promise((resolve) => setImmediate(resolve));
  }
  await Promise.all([third, fourth]);
});

test('the dedupe window covers one base URL, not every caller in it', async () => {
  const seen = [];
  const response = { arrayBuffer: () => Promise.resolve(EMPTY_WASM.buffer) };
  const deps = {
    minIntervalMs: WARM_INTERVAL_MS,
    fetch: (url) => { seen.push(url.href); return Promise.resolve(response); },
    now: () => 0,
  };
  const warmer = new ModuleWarmer();
  await warmer.warm({
    ...deps,
    baseUrl: 'http://localhost:8000/first/src/segments/segment_controller.js',
  });
  seen.length = 0;

  // Another base URL is another module graph.
  await warmer.warm({
    ...deps,
    baseUrl: 'http://localhost:8000/second/src/segments/segment_controller.js',
  });
  assert.deepEqual(seen.slice().sort(),
    [...GRAPH, 'generated/holosphere_wasm.wasm?v=abc123']
      .map((file) => `http://localhost:8000/second/${file}`).sort(),
    'a second base URL inside the window warms its own module graph');

  seen.length = 0;
  await warmer.warm({
    ...deps,
    baseUrl: 'http://localhost:8000/second/src/segments/segment_controller.js',
  });
  assert.deepEqual(seen, [], 'a repeat of that base URL still dedupes');
});

test('a warm whose fetch throws synchronously does not claim the window', async () => {
  const baseUrl = 'http://localhost:8000/offline/src/segments/segment_controller.js';
  const warmer = new ModuleWarmer();
  const warned = [];
  const stub = mock.method(console, 'warn', (...args) => { warned.push(args); });
  try {
    await warmer.warm({
      baseUrl, minIntervalMs: WARM_INTERVAL_MS, now: () => 0,
      fetch: () => { throw new TypeError('network down'); },
    });
  } finally {
    stub.mock.restore();
  }
  assert.equal(warned.length, 1, 'the refused warm is reported');
  assert.match(String(warned[0][0]), /module warm could not be started/);
  assert.match(String(warned[0][1]), /network down/);

  let calls = 0;
  await warmer.warm({
    baseUrl, minIntervalMs: WARM_INTERVAL_MS, now: () => 0,
    fetch: () => {
      calls++;
      return Promise.resolve({ arrayBuffer: () => Promise.resolve(EMPTY_WASM.buffer) });
    },
  });
  assert.equal(calls, GRAPH.length + 1,
    'the throw warmed nothing, so the next call must not be handed a settled promise');
});

test('a binary the engine refuses is reported, not left to the spawn to discover', async () => {
  const warned = [];
  const stub = mock.method(console, 'warn', (...args) => { warned.push(args); });
  try {
    await warmModules({
      baseUrl: 'http://localhost:8000/corrupt/src/segments/segment_controller.js',
      minIntervalMs: 0,
      fetch: (url) => Promise.resolve({
        arrayBuffer: () => Promise.resolve(url.pathname.endsWith('.wasm')
          ? Uint8Array.of(0, 0x61, 0x73, 0x6d, 9, 9, 9, 9).buffer
          : new ArrayBuffer(0)),
      }),
    });
  } finally {
    stub.mock.restore();
  }

  assert.equal(warned.length, 1, 'the compile rejection reached no diagnostic');
  assert.match(String(warned[0][0]), /shared WASM compile failed/);
  assert.ok(warned[0][1] instanceof Error,
    'the rejection is carried, so the operator sees why it failed');
});

test('a failed WASM compile allows an immediate retry at the same URL', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const warmer = new ModuleWarmer();
  const warm = (binary) => warmer.warm({
    baseUrl: 'https://daydream.test/src/segments/segment_controller.js',
    minIntervalMs: WARM_INTERVAL_MS,
    now: () => 0,
    fetch: async () => ({ arrayBuffer: async () => binary.buffer }),
  });

  await warm(EMPTY_WASM.slice(0, 4));
  assert.equal(warmer.module, null);
  await warm(EMPTY_WASM);
  assert.ok(warmer.module instanceof WebAssembly.Module);
});

test('superseding a warm aborts stale fetches without reopening the fresh dedupe window', async (t) => {
  const warmer = new ModuleWarmer();
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  let staleSignal;
  let binaryStarted;
  const started = new Promise((resolve) => { binaryStarted = resolve; });
  const stale = warmer.warm({
    baseUrl: 'https://daydream.test/stale/src/segments/segment_worker.js',
    now: () => 0,
    fetch: (url, { signal }) => {
      if (!url.pathname.endsWith('.wasm')) return Promise.resolve({ arrayBuffer: async () => EMPTY_WASM.buffer });
      staleSignal = signal;
      binaryStarted();
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('superseded', 'AbortError')), { once: true });
      });
    },
  });
  await started;
  let freshFetches = 0;
  const freshOptions = {
    baseUrl: 'https://daydream.test/fresh/src/segments/segment_worker.js',
    now: () => 0,
    fetch: () => { freshFetches++; return Promise.resolve({ arrayBuffer: async () => EMPTY_WASM.buffer }); },
  };
  await warmer.warm(freshOptions);
  await stale;
  assert.equal(staleSignal.aborted, true);
  assert.deepEqual(warnings, []);
  const fresh = warmer.module;
  assert.ok(fresh instanceof WebAssembly.Module);
  const count = freshFetches;
  await warmer.warm(freshOptions);
  assert.equal(freshFetches, count);
  assert.equal(warmer.module, fresh);
});

test('a warm that settles behind a newer one leaves its module alone', async () => {
  const warmer = new ModuleWarmer();
  /** @type {(bytes: ArrayBuffer) => void} */
  let releaseStale = () => {};
  const stale = new Promise((resolve) => { releaseStale = resolve; });
  const serve = (path, binary) => ({
    baseUrl: `http://localhost:8000/${path}/src/segments/segment_controller.js`,
    minIntervalMs: 0,
    fetch: (url) => Promise.resolve({
      arrayBuffer: () => (url.pathname.endsWith('.wasm')
        ? binary()
        : Promise.resolve(EMPTY_WASM.buffer)),
    }),
  });

  const slow = warmer.warm(serve('stale', () => stale));
  await warmer.warm(serve('fresh', () => Promise.resolve(EMPTY_WASM.buffer)));
  const fresh = warmer.module;
  assert.ok(fresh instanceof WebAssembly.Module, 'the newer warm compiled');

  releaseStale(Uint8Array.of(0, 0x61, 0x73, 0x6d, 9, 9, 9, 9).buffer);
  const warnings = [];
  const stub = mock.method(console, 'warn', (...args) => warnings.push(args));
  try {
    await slow;
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0][0]), /shared WASM compile failed/);
  } finally {
    stub.mock.restore();
  }
  assert.equal(warmer.module, fresh,
    'the superseded warm nulled out a module a later warm had already landed');
});

test('a warm in flight when a worker refuses the module does not restore it', async () => {
  const warmer = new ModuleWarmer();
  /** @type {(bytes: ArrayBuffer) => void} */
  let releaseBinary = () => {};
  const binary = new Promise((resolve) => { releaseBinary = resolve; });
  const warm = warmer.warm({
    baseUrl: 'http://localhost:8000/refused/src/segments/segment_controller.js',
    minIntervalMs: 0,
    fetch: (url) => Promise.resolve({
      arrayBuffer: () => (url.pathname.endsWith('.wasm')
        ? binary
        : Promise.resolve(EMPTY_WASM.buffer)),
    }),
  });

  warmer.discard();
  releaseBinary(EMPTY_WASM.buffer);
  await warm;
  assert.equal(warmer.module, null,
    'the discarded warm handed the pool back the compilation a worker refused');
});

test('unversioned glue clears a held module and permits an immediate retry', async (t) => {
  const { ModuleWarmer } = await import('../src/segments/module_warmer.js');
  const warmer = new ModuleWarmer();
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  let versioned = true;
  let now = 0;
  const requested = [];
  const dependencies = {
    baseUrl: 'https://daydream.test/src/segments/module_warmer.js',
    now: () => now,
    fetch: async (url) => {
      requested.push(url.href);
      const bytes = url.pathname.endsWith('.wasm') ? EMPTY_WASM
        : new TextEncoder().encode(versioned
          ? 'new URL("holosphere_wasm.wasm?v=abc123", import.meta.url)'
          : 'new URL("holosphere_wasm.wasm", import.meta.url)');
      return { ok: true, arrayBuffer: async () => bytes.buffer };
    },
  };
  await warmer.warm(dependencies);
  assert.ok(warmer.module instanceof WebAssembly.Module);

  now += WARM_INTERVAL_MS;
  versioned = false;
  requested.length = 0;
  await warmer.warm(dependencies);
  assert.equal(warmer.module, null);
  assert.equal(requested.length, GRAPH.length);
  assert.ok(requested.every((url) => !new URL(url).pathname.endsWith('.wasm')));
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0][1]), /no versioned binary URL/);

  versioned = true;
  requested.length = 0;
  await warmer.warm(dependencies);
  assert.equal(requested.length, GRAPH.length + 1);
  assert.ok(warmer.module instanceof WebAssembly.Module);
});

for (const baseUrl of ['not a URL', 'file:///tmp/src/segments/module_warmer.js']) {
  test(`warm ignores unsupported base URL ${baseUrl}`, async () => {
    const warmer = new ModuleWarmer();
    let calls = 0;
    await warmer.warm({ baseUrl, fetch: () => { calls += 1; } });
    assert.equal(calls, 0);
    assert.equal(warmer.module, null);
  });
}

test('warm without fetch is a no-op', async (t) => {
  const warmer = new ModuleWarmer();
  const warn = t.mock.method(console, 'warn', () => {});
  const request = { now: () => 0, minIntervalMs: WARM_INTERVAL_MS,
    baseUrl: 'http://localhost:8000/src/segments/segment_controller.js' };
  await warmer.warm({ ...request, fetch: null });
  assert.equal(warmer.module, null);
  assert.equal(warn.mock.callCount(), 0);

  let calls = 0;
  await warmer.warm({
    ...request,
    fetch: () => {
      calls++;
      return Promise.resolve({ arrayBuffer: () => Promise.resolve(EMPTY_WASM.buffer) });
    },
  });
  assert.equal(calls, GRAPH.length + 1, 'the fetch-less warm claimed the dedupe window');
});

test('an HTTP error reports its status and re-arms the warm window', async (t) => {
  const warmer = new ModuleWarmer();
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  let calls = 0;
  const options = {
    baseUrl: 'https://daydream.test/src/segments/module_warmer.js',
    now: () => 100,
    fetch: async () => {
      calls += 1;
      return { ok: false, status: 404, arrayBuffer: async () => EMPTY_WASM.buffer };
    },
  };
  await warmer.warm(options);
  assert.equal(warmer.module, null);
  assert.ok(warnings.some((warning) => /Module fetch failed: 404/.test(warning)));
  const firstCalls = calls;
  await warmer.warm(options);
  assert.ok(calls > firstCalls);
});
