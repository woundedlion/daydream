import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeElement, installAnimationFrames, restoreWindowAfterEach } from './helpers/fake_dom.js';

import {
  createFrameScheduler, onPageTeardown, watchMediaMatch,
} from '../src/shared/page_lifecycle.js';

// Frame queue installed fresh per case and restored after.
let frames;
beforeEach(() => {
  frames = installAnimationFrames();
});
afterEach(() => {
  frames.restore();
});
restoreWindowAfterEach();

test('createFrameScheduler defers the run to the next frame', () => {
  let runs = 0;
  const schedule = createFrameScheduler(() => { runs++; });

  schedule();
  assert.equal(runs, 0);
  frames.flush();
  assert.equal(runs, 1);
});

test('createFrameScheduler coalesces a burst into one run', () => {
  let runs = 0;
  const schedule = createFrameScheduler(() => { runs++; });

  for (let i = 0; i < 50; i++) schedule();
  assert.equal(frames.pending, 1);
  frames.flush();
  assert.equal(runs, 1);
});

test('createFrameScheduler re-arms after the frame runs', () => {
  let runs = 0;
  const schedule = createFrameScheduler(() => { runs++; });

  schedule();
  frames.flush();
  schedule();
  frames.flush();
  assert.equal(runs, 2);
});

test('createFrameScheduler accepts a request made during its own run', () => {
  const order = [];
  const schedule = createFrameScheduler(() => {
    order.push('run');
    if (order.length === 1) schedule();
  });

  schedule();
  frames.flush();
  assert.equal(frames.pending, 1);
  frames.flush();
  assert.deepEqual(order, ['run', 'run']);
});

test('cancel drops a pending run', () => {
  let runs = 0;
  const schedule = createFrameScheduler(() => { runs++; });

  schedule();
  schedule.cancel();
  assert.equal(frames.pending, 0);
  frames.flush();
  assert.equal(runs, 0);
});

test('cancel with nothing pending cancels nothing', () => {
  const cancelled = [];
  const realCancel = globalThis.cancelAnimationFrame;
  globalThis.cancelAnimationFrame = (handle) => { cancelled.push(handle); realCancel(handle); };

  const schedule = createFrameScheduler(() => {});
  schedule.cancel();
  schedule.cancel();
  assert.deepEqual(cancelled, []);

  // A cancelled scheduler still works afterwards.
  schedule();
  assert.equal(frames.pending, 1);
});

test('a cancelled scheduler can be scheduled again', () => {
  let runs = 0;
  const schedule = createFrameScheduler(() => { runs++; });

  schedule();
  schedule.cancel();
  schedule();
  frames.flush();
  assert.equal(runs, 1);
});

test('schedulers do not share pending state', () => {
  const runs = [];
  const a = createFrameScheduler(() => runs.push('a'));
  const b = createFrameScheduler(() => runs.push('b'));

  a();
  b();
  a.cancel();
  frames.flush();
  assert.deepEqual(runs, ['b']);
});

/**
 * Window double capturing the pagehide listener, so a test can fire the event
 * with either persisted value.
 */
function fakeWindow() {
  const win = fakeElement('window');
  globalThis.window = win;
  return {
    get types() { return win.listeners.map((l) => l.type); },
    fire(persisted) { win.dispatch('pagehide', { persisted }); },
  };
}

test('onPageTeardown listens on pagehide', () => {
  const win = fakeWindow();
  onPageTeardown(() => {});
  assert.deepEqual(win.types, ['pagehide']);
});

test('onPageTeardown runs the teardown on a real discard', () => {
  const win = fakeWindow();
  let torn = 0;
  onPageTeardown(() => { torn++; });
  win.fire(false);
  assert.equal(torn, 1);
});

test('onPageTeardown skips a bfcache freeze', () => {
  const win = fakeWindow();
  let torn = 0;
  onPageTeardown(() => { torn++; });
  win.fire(true);
  assert.equal(torn, 0);
  // The listener stays armed: a freeze must not consume the teardown.
  win.fire(false);
  assert.equal(torn, 1);
});

test('onPageTeardown supports several independent teardowns', () => {
  const win = fakeWindow();
  const order = [];
  onPageTeardown(() => order.push('timers'));
  onPageTeardown(() => order.push('scene'));
  win.fire(false);
  assert.deepEqual(order.sort(), ['scene', 'timers'], 'each teardown runs exactly once');
});

test('a teardown cancels the scheduler pending frame', () => {
  const win = fakeWindow();
  let runs = 0;
  const schedule = createFrameScheduler(() => { runs++; });
  onPageTeardown(() => schedule.cancel());

  schedule();
  win.fire(false);
  frames.flush();
  assert.equal(runs, 0);
});

test('watchMediaMatch runs only for matching changes and detaches', () => {
  let changed = null;
  let removed = null;
  const query = {
    addEventListener: (type, listener) => {
      assert.equal(type, 'change');
      changed = listener;
    },
    removeEventListener: (type, listener) => {
      assert.equal(type, 'change');
      removed = listener;
    },
  };
  let runs = 0;
  const stop = watchMediaMatch(query, () => { runs++; });

  changed({ matches: false });
  changed({ matches: true });
  assert.equal(runs, 1);
  stop();
  assert.equal(removed, changed);
});

test('watchMediaMatch tolerates an unavailable media query', () => {
  assert.doesNotThrow(() => watchMediaMatch(undefined, () => {})());
});
