import { fakeTimers } from './helpers/fake_timers.js';
import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { captureConsole, installConsoleCapture } from './helpers/fake_console.js';
import { installRecordingWindow, installWindow, restoreWindowAfterEach } from './helpers/fake_dom.js';
import {
  AppState,
  URLSync,
  getActiveURLSync,
  overlayUrlParam,
  roundUrlNumber,
  URL_FLUSH_DEBOUNCE_MS,
  URL_FLUSH_MAX_RETRIES,
  URL_FLUSH_RETRY_MS,
  writeUrl,
} from '../src/app/state.js';
import { replaceUrl } from '../src/shared/url.js';

// Dispose the active URLSync before restoring window: a debounced flush() would
// otherwise fire into a deleted window after teardown.
afterEach(() => {
  const sync = getActiveURLSync();
  if (sync) sync.dispose();
});
restoreWindowAfterEach();

test('AppState.get returns defaults and set updates', () => {
  const s = new AppState({ a: 1, b: 'x' });
  assert.equal(s.get('a'), 1);
  assert.equal(s.get('b'), 'x');
  s.set('a', 2);
  assert.equal(s.get('a'), 2);
});

test('AppState reads no key it was never given', () => {
  const s = new AppState({ a: 1 });
  assert.equal(s.get('toString'), undefined,
    'an inherited member must not answer as state');
  s.set('toString', 'x');
  assert.equal(s.get('toString'), 'x');
});

test('AppState.set notifies with (key, new, old) and skips no-op writes', () => {
  const s = new AppState({ a: 1 });
  const events = [];
  s.subscribe((key, value, old) => events.push([key, value, old]));

  s.set('a', 1);            // no-op: same value
  s.set('a', 2);
  assert.deepEqual(events, [['a', 2, 1]]);
});

test('AppState.update batches and only fires for changed keys', () => {
  const s = new AppState({ a: 1, b: 2, c: 3 });
  const events = [];
  s.subscribe((key, value, old) => events.push([key, value, old]));

  s.update({ a: 1, b: 20, c: 30 }); // a unchanged
  assert.deepEqual(events, [['b', 20, 2], ['c', 30, 3]]);
});

test('AppState.update skips a queued tuple a re-entrant set already superseded', () => {
  const s = new AppState({ a: 0, b: 0 });
  const events = [];
  s.subscribe((key, value, old) => {
    events.push([key, value, old]);
    // While the batch drains on 'a', re-enter set() on the still-queued 'b'.
    if (key === 'a') s.set('b', 99);
  });

  s.update({ a: 1, b: 2 }); // both change; 'a' fires first and supersedes 'b'

  // 'b' is notified once with the live re-entrant value (99); the stale batch
  // tuple ([b, 2, 0]) is skipped rather than firing a superseded notification.
  assert.deepEqual(events, [['a', 1, 0], ['b', 99, 2]]);
});

test('AppState.update does not re-announce a key a re-entrant write restored', () => {
  const s = new AppState({ a: 0, b: 0 });
  const events = [];
  s.subscribe((key, value, old) => {
    events.push([key, value, old]);
    // While the batch drains on 'a', drive the still-queued 'b' away and back to
    // the value the batch queued.
    if (key === 'a') { s.set('b', 9); s.set('b', 2); }
  });

  s.update({ a: 1, b: 2 });

  // 'b' ends at the queued value, but it was already dispatched: firing the batch
  // tuple would announce b=2 twice, the second time as a 0 -> 2 transition that
  // never happened.
  assert.deepEqual(events, [['a', 1, 0], ['b', 9, 2], ['b', 2, 9]]);
});

test('AppState.update notifies a nested update of an already-dispatched key', () => {
  const s = new AppState({ a: 0, b: 0 });
  const events = [];
  let reentered = false;
  s.subscribe((key, value, old) => {
    events.push([key, value, old]);
    // Re-enter update() on 'a', which this batch has already dispatched.
    if (key === 'b' && !reentered) { reentered = true; s.update({ a: 7 }); }
  });

  s.update({ a: 1, b: 2 });

  // The nested write is a transition of its own, so it is announced like the
  // same write through set() would be, and neither batch fires a key twice.
  assert.deepEqual(events, [['a', 1, 0], ['b', 2, 0], ['a', 7, 1]]);
});

test('AppState.subscribe returns an unsubscribe function', () => {
  const s = new AppState({ a: 1 });
  let count = 0;
  const off = s.subscribe(() => count++);
  s.set('a', 2);
  off();
  s.set('a', 3);
  assert.equal(count, 1);
});

test('AppState.subscribe unsubscribes one registration of a shared callback', () => {
  const s = new AppState({ a: 1 });
  let count = 0;
  const shared = () => count++;
  const offFirst = s.subscribe(shared);
  s.subscribe(shared);

  offFirst();
  s.set('a', 2);
  assert.equal(count, 1, 'the second registration survives');

  offFirst(); // double invoke must not drop the survivor
  s.set('a', 3);
  assert.equal(count, 2);
});

test('AppState.notify skips a listener unsubscribed earlier in the same dispatch', () => {
  const s = new AppState({ a: 1 });
  const seen = [];
  let offSecond;
  s.subscribe(() => { offSecond(); });
  offSecond = s.subscribe((key, value) => seen.push(value));

  s.set('a', 2);
  assert.deepEqual(seen, [], 'a listener torn down mid-dispatch gets no callback');
});

test('AppState.notify still calls the surviving duplicate of a callback disposed mid-dispatch', () => {
  const s = new AppState({ a: 1 });
  const seen = [];
  const shared = (key, value) => seen.push(value);
  let offFirst;
  s.subscribe(() => { offFirst(); });
  offFirst = s.subscribe(shared);
  s.subscribe(shared);

  s.set('a', 2);
  assert.deepEqual(seen, [2], 'the disposed registration is skipped, its twin is not');
});

test('AppState.notify skips a listener added during the same dispatch', () => {
  const s = new AppState({ a: 1 });
  const seen = [];
  s.subscribe(() => { s.subscribe((key, value) => seen.push(value)); });

  s.set('a', 2);
  assert.deepEqual(seen, [], 'a listener added mid-dispatch waits for the next event');
  s.set('a', 3);
  assert.deepEqual(seen, [3]);
});

test('AppState.notify carries past a throwing subscriber', () => {
  const s = new AppState({ a: 1, b: 1 });
  const seen = [];
  s.subscribe(() => { throw new Error('subscriber blew up'); });
  s.subscribe((key, value) => seen.push([key, value]));

  const captured = captureConsole(() => {
    s.set('a', 2);
    s.update({ a: 3, b: 2 });
  });

  assert.deepEqual(seen, [['a', 2], ['a', 3], ['b', 2]],
    'a later subscriber and the rest of the batch were starved');
  assert.equal(captured.calls.length, 3, 'each swallowed throw is reported once');
  assert.match(captured.messages[0], /"a"/, 'the report names the key');
  assert.equal(captured.calls[0].at(-1).message, 'subscriber blew up',
    'the caught error itself reaches the console');
});

test('URL-write retries outlast the rate-limit window', () => {
  assert.ok((URL_FLUSH_MAX_RETRIES - 1) * URL_FLUSH_RETRY_MS > 30000);
  assert.ok(URL_FLUSH_DEBOUNCE_MS < URL_FLUSH_RETRY_MS);
});

test('writeUrl assembles pathname, query and hash', () => {
  const {calls} = installRecordingWindow({search: '', pathname: '/sim', hash: '#frag'});
  writeUrl(new URLSearchParams('effect=ShapeShifter&speed=2'));
  assert.deepEqual(calls, ['/sim?effect=ShapeShifter&speed=2#frag']);
});

test('writeUrl drops the query separator when no params survive', () => {
  const {calls} = installRecordingWindow({search: '?effect=ShapeShifter', pathname: '/sim', hash: '#frag'});
  writeUrl(new URLSearchParams());
  assert.deepEqual(calls, ['/sim#frag']);
});

test('the URL layer reads and writes the window it was handed', () => {
  const {calls: globalCalls} = installRecordingWindow({search: '?effect=Global', pathname: '/global', hash: ''});
  const injectedCalls = [];
  const injected = {
    location: { search: '?effect=Injected', pathname: '/injected', hash: '' },
    history: { replaceState: (state, title, url) => { injectedCalls.push(url); } },
  };
  const state = new AppState({ effect: 'Seeded' });
  const sync = new URLSync(state, ['effect'], {}, injected);

  assert.equal(state.get('effect'), 'Injected');
  sync.flush();

  assert.deepEqual(injectedCalls, ['/injected?effect=Injected']);
  assert.deepEqual(globalCalls, []);
});

/**
 * The debounce can outlive a page discard, so it is armed on the window the
 * writer was handed, and dispose() takes it back down.
 */
test('URLSync arms and cancels its debounce on the window it was handed', () => {
  installRecordingWindow({search: '?effect=Global', pathname: '/global', hash: ''});
  const timer = fakeTimers();
  const injected = {
    location: { search: '', pathname: '/injected', hash: '' },
    history: { replaceState: () => {} },
    setTimeout: timer.setTimeout,
    clearTimeout: timer.clearTimeout,
  };
  const state = new AppState({ effect: 'ShapeShifter' });
  const sync = new URLSync(state, ['effect'], {}, injected);

  state.set('effect', 'Hankin');
  assert.deepEqual(timer.delays, [URL_FLUSH_DEBOUNCE_MS],
    'the debounce did not arm on the injected window');
  assert.equal(timer.armed(), true);

  sync.dispose();
  assert.equal(timer.armed(), false,
    'dispose left a flush armed into a page that is going away');
});

test('URLSync.reset leaves a bare path when nothing survives', () => {
  const {calls} = installRecordingWindow({search: '?effect=ShapeShifter&speed=2', pathname: '/sim', hash: '#frag'});
  const sync = new URLSync(new AppState({ effect: 'ShapeShifter' }), []);

  sync.reset();
  sync.flush();

  assert.deepEqual(calls, ['/sim#frag']);
});

/**
 * replaceState is rate-limited (WebKit throws past ~100 writes per 30 s) and the
 * URL is cosmetic: a refused write must not surface as an app failure.
 */
test('a refused history write does not propagate out of the URL layer', () => {
  installWindow({
    location: { pathname: '/sim' },
    history: { replaceState() { throw new Error('rate limit'); } },
  });
  const captured = installConsoleCapture('warn');
  try {
    assert.doesNotThrow(() => replaceUrl('/sim?effect=ShapeShifter'));
    assert.doesNotThrow(() => writeUrl(new URLSearchParams('effect=ShapeShifter')));

    const sync = new URLSync(new AppState({ effect: 'ShapeShifter' }), ['effect']);
    assert.doesNotThrow(() => { sync.reset(); sync.flush(); });
    assert.doesNotThrow(() => sync.flush());
  } finally {
    captured.restore();
  }
  assert.equal(captured.calls.length, 4, 'every refused write is reported once');
});

/**
 * Installs a /sim window on a fake URL timer whose history.replaceState throws
 * while `history.refuse` is set and otherwise records the URL.
 * @param {string} message - Message of the refusal error.
 * @param {string} [search] - Initial query string.
 * @returns {{history: {refuse: boolean}, timer: ReturnType<typeof fakeTimers>,
 *   written: string[]}} The refusal switch, the timer and the accepted URLs.
 */
function installRefusingHistoryWindow(message, search = '') {
  const written = [];
  const history = { refuse: true };
  const timer = fakeTimers();
  installWindow({
    location: { pathname: '/sim', search },
    history: {
      replaceState: (state, title, url) => {
        if (history.refuse) throw new Error(message);
        written.push(url);
      },
    },
    setTimeout: timer.setTimeout,
    clearTimeout: timer.clearTimeout,
  });
  return { history, timer, written };
}

test('URLSync retains pending reset through refusal and abandons it at exhaustion', (t) => {
  t.mock.method(console, 'warn', () => {});
  const { history, timer, written } = installRefusingHistoryWindow('rate limit', '?effect=ShapeShifter&fx.speed=9');
  const sync = new URLSync(new AppState({ effect: 'ShapeShifter' }), ['effect']);
  sync.reset(['effect']);
  timer.fire();
  assert.deepEqual(written, []);
  history.refuse = false;
  timer.fire();
  assert.deepEqual(written, ['/sim?effect=ShapeShifter']);

  history.refuse = true;
  sync.reset(['effect']);
  for (let attempt = 0; attempt < URL_FLUSH_MAX_RETRIES; attempt++) timer.fire();
  const params = new URLSearchParams('effect=ShapeShifter&fx.speed=11');
  sync.applyPendingReset(params);
  assert.equal(params.get('fx.speed'), '11');
});

/**
 * A tracked key is re-read from state on every flush, so a refused write costs
 * it nothing. An ad-hoc GUI param lives only in the buffer: dropping it there
 * would lose the value with nothing left to re-assert it.
 */
test('URLSync holds its ad-hoc buffer through a refused history write', () => {
  const { history, timer, written } = installRefusingHistoryWindow('rate limit');
  const captured = installConsoleCapture('warn');
  try {
    const sync = new URLSync(new AppState({ effect: 'ShapeShifter' }), ['effect']);
    sync.setParam('scale', 3);

    sync.flush();
    assert.deepEqual(written, [], 'the refused write left the URL as it was');
    assert.equal(timer.delays.at(-1), URL_FLUSH_RETRY_MS, 'a retry is armed');

    history.refuse = false;
    timer.fire();
    assert.deepEqual(written, ['/sim?effect=ShapeShifter&scale=3'],
      'the retry re-asserts the buffered ad-hoc param');

    sync.flush();
    assert.deepEqual(written.at(-1), '/sim?effect=ShapeShifter',
      'a landed ad-hoc write is not replayed from the buffer');
  } finally {
    captured.restore();
  }
});

/**
 * Persistent history-write refusals exhaust the retry budget and release the
 * buffered URL changes.
 */
test('URLSync bounds its retries of a refused history write', () => {
  const { history, timer, written } = installRefusingHistoryWindow('SecurityError');
  const captured = installConsoleCapture('warn');
  try {
    const sync = new URLSync(new AppState({ effect: 'ShapeShifter' }), ['effect']);
    sync.setParam('scale', 3);
    timer.delays.length = 0;

    sync.flush();
    for (let i = 1; i < URL_FLUSH_MAX_RETRIES; i++) timer.fire();

    assert.equal(timer.delays.length, URL_FLUSH_MAX_RETRIES - 1,
      'the retry kept re-arming past the bound');
    assert.equal(captured.messages.filter((m) => m.startsWith('URLSync:')).length, 1,
      'the exhaustion is reported once, not once per refused write');

    sync.setParam('speed', 7);
    timer.delays.length = 0;
    for (let i = 1; i < URL_FLUSH_MAX_RETRIES; i++) timer.fire();
    assert.deepEqual(timer.delays, Array(URL_FLUSH_MAX_RETRIES - 1).fill(URL_FLUSH_RETRY_MS),
      'a later refused edit starts a fresh retry budget');
    assert.ok(timer.armed());
    history.refuse = false;
    timer.fire();
    assert.deepEqual(written, ['/sim?effect=ShapeShifter&speed=7'],
      'a tracked key is re-read from state, but the abandoned ad-hoc param is gone');
  } finally {
    captured.restore();
  }
});

test('URLSync will not let a concurrent write shorten an armed retry', (t) => {
  const { history, timer, written } = installRefusingHistoryWindow('rate limit');
  t.mock.method(console, 'warn', () => {});
  const state = new AppState({ effect: 'ShapeShifter' });
  const sync = new URLSync(state, ['effect']);

  sync.flush();
  assert.deepEqual(timer.delays, [URL_FLUSH_RETRY_MS], 'the refusal armed the retry');

  sync.setParam('scale', 3);
  assert.deepEqual(timer.delays, [URL_FLUSH_RETRY_MS],
    'an ad-hoc write did not re-arm at the debounce');

  state.set('effect', 'Hankin');
  assert.deepEqual(timer.delays, [URL_FLUSH_RETRY_MS],
    'a tracked-key change did not re-arm at the debounce either');

  history.refuse = false;
  timer.fire();
  assert.deepEqual(written, ['/sim?effect=Hankin&scale=3'],
    'the armed retry flushes both concurrent writes');
});

test('URLSync reads initial tracked keys from the URL into state', () => {
  installRecordingWindow({search: '?effect=ShapeShifter&res=high&untracked=1'});
  const s = new AppState({ effect: 'Moire', res: 'low' });
  new URLSync(s, ['effect', 'res']);
  assert.equal(s.get('effect'), 'ShapeShifter');
  assert.equal(s.get('res'), 'high');
});

test('URLSync defers a tracked identity rewrite until resume', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShaderChain', pathname: '/sim'});
    const state = new AppState({ effect: 'ShaderChain' });
    const sync = new URLSync(state, ['effect']);
    sync.suspend();
    state.set('effect', 'Shader');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0);
    assert.equal(globalThis.window.location.search, '?effect=ShaderChain');

    sync.resume();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /effect=Shader/u);
    assert.equal(globalThis.window.location.search, '?effect=Shader');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync counts nested suspensions and writes on the outermost resume', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShaderChain', pathname: '/sim'});
    const state = new AppState({ effect: 'ShaderChain' });
    const sync = new URLSync(state, ['effect']);
    sync.suspend();
    sync.suspend();
    state.set('effect', 'Shader');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0);

    sync.resume();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0, 'the inner resume released the whole suspension');

    sync.resume();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /effect=Shader/u);
    assert.equal(globalThis.window.location.search, '?effect=Shader');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync ignores a resume with no suspension outstanding', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShaderChain', pathname: '/sim'});
    const state = new AppState({ effect: 'ShaderChain' });
    const sync = new URLSync(state, ['effect']);

    sync.resume();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0, 'a bare resume scheduled a write');

    // A stray resume that drove the depth negative would leave the next
    // suspension unable to bracket anything.
    sync.suspend();
    state.set('effect', 'Shader');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0, 'the suspension after a bare resume did not hold');

    sync.resume();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1);
  } finally {
    mock.timers.reset();
  }
});

test('URLSync suspend disarms the flush the constructor already armed', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=bogus', pathname: '/sim'});
    const state = new AppState({ effect: 'ShaderChain' });
    // Rejected by the validator, so the constructor arms a canonicalizing flush.
    const sync = new URLSync(state, ['effect'], { effect: (v) => v === 'Shader' });
    sync.suspend();
    state.set('effect', 'Shader');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0, 'a flush fired inside the suspension');
    assert.equal(globalThis.window.location.search, '?effect=bogus');

    sync.resume();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /effect=Shader/u);
    assert.equal(globalThis.window.location.search, '?effect=Shader');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync resume keeps a suspended retry at the ladder delay', (t) => {
  const timer = fakeTimers();
  t.mock.method(console, 'warn', () => {});
  installWindow({
    location: { search: '?effect=bogus', pathname: '/sim' },
    history: { replaceState: () => { throw new Error('rate limited'); } },
    setTimeout: timer.setTimeout,
    clearTimeout: timer.clearTimeout,
  });
  const state = new AppState({ effect: 'ShaderChain' });
  const sync = new URLSync(state, ['effect'], { effect: (v) => v === 'Shader' });
  assert.deepEqual(timer.delays, [URL_FLUSH_DEBOUNCE_MS]);
  timer.fire();
  assert.deepEqual(timer.delays, [URL_FLUSH_DEBOUNCE_MS, URL_FLUSH_RETRY_MS],
    'the refusal armed the ladder');

  sync.suspend();
  assert.equal(timer.armed(), false);
  sync.resume();
  assert.ok(timer.armed(), 'resume must re-arm the pending retry');
  assert.equal(timer.delays.at(-1), URL_FLUSH_RETRY_MS,
    'resume pulled the ladder forward to the debounce');
});

test('URLSync validator rejects an invalid URL value and keeps the default', () => {
  installRecordingWindow({search: '?effect=ShapeShifter&res=bogus'});
  const s = new AppState({ effect: 'Moire', res: 'low' });
  new URLSync(s, ['effect', 'res'], { res: (v) => v === 'high' || v === 'low' });
  assert.equal(s.get('effect'), 'ShapeShifter');
  assert.equal(s.get('res'), 'low');
});

test('URLSync validates against its own validators, not inherited members', () => {
  installRecordingWindow({search: '?propertyIsEnumerable=high'});
  const s = new AppState({ propertyIsEnumerable: 'low' });
  // Object.prototype.propertyIsEnumerable called on the validator map answers
  // false for every raw value, so an inherited hit would reject the whole key.
  new URLSync(s, ['propertyIsEnumerable'], {});
  assert.equal(s.get('propertyIsEnumerable'), 'high');
});

test('URLSync coerces a URL value to a numeric default key', () => {
  installRecordingWindow({search: '?count=42'});
  const s = new AppState({ count: 0 });
  new URLSync(s, ['count']);
  assert.strictEqual(s.get('count'), 42);
});

test('URLSync keeps a numeric default when the URL value is non-finite', () => {
  for (const raw of ['abc', '1e999', '-1e999']) {
    installRecordingWindow({search: `?count=${encodeURIComponent(raw)}`});
    const s = new AppState({ count: 7 });
    new URLSync(s, ['count']);
    assert.strictEqual(s.get('count'), 7, `"${raw}" keeps the default`);
    getActiveURLSync().dispose();
  }
});

test('URLSync keeps a numeric default for an empty URL value', () => {
  installRecordingWindow({search: '?count='});
  const s = new AppState({ count: 5 });
  new URLSync(s, ['count']);
  assert.strictEqual(s.get('count'), 5);
});

test('URLSync keeps a numeric default when the URL value has trailing garbage', () => {
  for (const raw of ['42abc', '0x10', '1,5', '4 2', 'Infinity', '1.2.3']) {
    installRecordingWindow({search: `?count=${encodeURIComponent(raw)}`});
    const s = new AppState({ count: 7 });
    new URLSync(s, ['count']);
    assert.strictEqual(s.get('count'), 7, `"${raw}" is rejected whole`);
    getActiveURLSync().dispose();
  }
});

test('URLSync coerces well-formed numeric URL values', () => {
  for (const [raw, want] of [['42', 42], ['-3.5', -3.5], ['.25', 0.25], ['1e3', 1000], ['1.', 1], [' 8 ', 8]]) {
    installRecordingWindow({search: `?count=${encodeURIComponent(raw)}`});
    const s = new AppState({ count: 7 });
    new URLSync(s, ['count']);
    assert.strictEqual(s.get('count'), want, `"${raw}" coerces to ${want}`);
    getActiveURLSync().dispose();
  }
});

test('URLSync coerces a boolean default tracked key from truthy URL tokens', () => {
  for (const raw of ['true', '1', 'yes', 'on', 'TRUE', ' On ']) {
    installRecordingWindow({search: `?flag=${encodeURIComponent(raw)}`});
    const s = new AppState({ flag: false });
    new URLSync(s, ['flag']);
    assert.strictEqual(s.get('flag'), true, `"${raw}" coerces to true`);
    getActiveURLSync().dispose();
  }
});

test('URLSync coerces a boolean default tracked key from falsy URL tokens', () => {
  for (const raw of ['false', '0', 'no', 'off', 'OFF']) {
    installRecordingWindow({search: `?flag=${encodeURIComponent(raw)}`});
    const s = new AppState({ flag: true });
    new URLSync(s, ['flag']);
    assert.strictEqual(s.get('flag'), false, `"${raw}" coerces to false`);
    getActiveURLSync().dispose();
  }
});

test('URLSync keeps a boolean default for an unrecognized URL token', () => {
  installRecordingWindow({search: '?flag=maybe'});
  const s = new AppState({ flag: true });
  new URLSync(s, ['flag']);
  assert.strictEqual(s.get('flag'), true, 'a garbage token keeps the default');
});

test('URLSync skips an unseeded tracked key rather than seeding the raw string', () => {
  installRecordingWindow({search: '?flag=false'});
  const errors = mock.method(console, 'error', () => {});
  try {
    const s = new AppState({});
    new URLSync(s, ['flag']);
    assert.strictEqual(s.get('flag'), undefined, 'no target type: the key stays unset');
    assert.equal(errors.mock.callCount(), 1, 'the misconfiguration is reported');
  } finally {
    errors.mock.restore();
  }
});

test('overlayUrlParam serializes a boolean through String(val)', () => {
  const params = new URLSearchParams();
  overlayUrlParam(params, 'flag', true);
  assert.equal(params.get('flag'), 'true', 'true round-trips as the string "true"');
  overlayUrlParam(params, 'flag', false);
  assert.equal(params.get('flag'), 'false', 'false round-trips as the string "false"');
});

test('overlayUrlParam rounds numbers and deletes values with no URL form', () => {
  const params = new URLSearchParams('keep=1&speed=9');
  overlayUrlParam(params, 'speed', 1.23456789);
  assert.equal(params.get('speed'), String(roundUrlNumber(1.23456789)),
    'a float is serialized through roundUrlNumber');
  assert.ok(params.get('speed').length < String(1.23456789).length, 'a long float is shortened');
  overlayUrlParam(params, 'count', 42);
  assert.equal(params.get('count'), '42', 'an integer keeps no decimal tail');
  for (const empty of [null, undefined, NaN, Infinity]) {
    overlayUrlParam(params, 'speed', 1.5);
    overlayUrlParam(params, 'speed', empty);
    assert.equal(params.has('speed'), false, `${empty} drops the param`);
  }
  assert.equal(params.get('keep'), '1', 'unrelated params survive');
});

test('URLSync validator admits a valid URL value', () => {
  installRecordingWindow({search: '?res=high'});
  const s = new AppState({ res: 'low' });
  new URLSync(s, ['res'], { res: (v) => v === 'high' || v === 'low' });
  assert.equal(s.get('res'), 'high');
});

test('URLSync registers itself as the active URL writer', () => {
  installRecordingWindow({search: ''});
  const s = new AppState({});
  const sync = new URLSync(s, ['effect']);
  assert.equal(getActiveURLSync(), sync);
});

test('URLSync construction disposes the previous writer', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter' });
    const first = new URLSync(s, ['effect']);
    const second = new URLSync(s, ['effect']);

    assert.equal(getActiveURLSync(), second);
    assert.equal(first.unsubscribe, null, 'the orphan dropped its subscription');

    s.set('effect', 'Moire');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1, 'only the live writer flushes');
  } finally {
    mock.timers.reset();
  }
});

test('disposing a superseded URLSync leaves the current writer active', () => {
  installRecordingWindow({search: ''});
  const s = new AppState({});
  const first = new URLSync(s, ['effect']);
  const second = new URLSync(s, ['effect']);
  first.dispose();
  assert.equal(getActiveURLSync(), second);
});

test('URLSync.dispose stops a later setParam from re-arming the flush', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter' });
    const sync = new URLSync(s, ['effect']);

    sync.dispose();
    sync.setParam('resolution', 'high'); // a stale reference writing into a discarded page
    sync.schedule();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);

    assert.equal(calls.length, 0, 'a disposed writer never touches history');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync.flush writes tracked state and ad-hoc params to the URL', () => {
  const {calls} = installRecordingWindow({search: '', pathname: '/sim'});
  const s = new AppState({ effect: 'ShapeShifter' });
  const sync = new URLSync(s, ['effect']);

  sync.setParam('speed', 1.23456);
  sync.flush();

  assert.equal(calls.length, 1);
  const params = new URLSearchParams(calls[0].split('?')[1]);
  assert.equal(params.get('effect'), 'ShapeShifter');
  assert.equal(params.get('speed'), '1.23456');
  assert.ok(calls[0].startsWith('/sim?'));
});

test('URLSync.flush preserves an existing location.hash', () => {
  const {calls} = installRecordingWindow({search: '', pathname: '/sim', hash: '#frag'});
  const s = new AppState({ effect: 'ShapeShifter' });
  const sync = new URLSync(s, ['effect']);

  sync.flush();

  assert.equal(calls.length, 1);
  assert.ok(calls[0].endsWith('#frag'), `expected hash preserved, got ${calls[0]}`);
  assert.equal(new URLSearchParams(calls[0].split('?')[1].split('#')[0]).get('effect'), 'ShapeShifter');
});

test('URLSync.setParam cannot override a tracked key with a stale value', () => {
  const {calls} = installRecordingWindow({search: '', pathname: '/sim'});
  const s = new AppState({ resolution: 'low' });
  const sync = new URLSync(s, ['resolution']);

  // The GUI can address a tracked key as an ad-hoc param; the state still wins.
  sync.setParam('resolution', 'high');
  sync.flush();
  let params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('resolution'), 'low');

  s.set('resolution', 'medium');
  sync.flush();
  params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('resolution'), 'medium');
});

/**
 * A rejected resolution switch re-asserts the rolled-back value; a valid switch
 * landing inside the same debounce window must still be what the shareable URL
 * advertises, since nothing schedules a correction after the flush.
 */
test('a re-asserted tracked value does not survive a later switch in the same window', () => {
  const {calls} = installRecordingWindow({search: '?resolution=low', pathname: '/sim'});
  const s = new AppState({ resolution: 'low' });
  const sync = new URLSync(s, ['resolution']);

  sync.setParam('resolution', s.get('resolution')); // the rejected switch's re-assert
  s.set('resolution', 'high');                      // accepted, inside the window
  sync.flush();

  const params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('resolution'), 'high', 'the link carries the applied value');

  sync.flush();
  const after = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(after.get('resolution'), 'high', 'and no buffered write resurrects the old one');
});

test('URLSync.reset re-asserts tracked state over an ad-hoc write of the same key', () => {
  const {calls} = installRecordingWindow({search: '?speed=2', pathname: '/sim'});
  const s = new AppState({ resolution: 'high' });
  const sync = new URLSync(s, ['resolution']);

  sync.setParam('resolution', 'low');
  sync.reset(['resolution']);
  sync.flush();

  const params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('resolution'), 'high');
  assert.equal(params.has('speed'), false, 'unexcluded params are cleared');
});

test('URLSync.reset carries an excluded ad-hoc write over the value it replaces', () => {
  const {calls} = installRecordingWindow({search: '?speed=2&junk=1', pathname: '/sim'});
  const s = new AppState({ resolution: 'high' });
  const sync = new URLSync(s, ['resolution']);

  sync.setParam('speed', 3); // untracked, still buffered inside the debounce window
  sync.setParam('junk', 9);
  sync.reset(['resolution', 'speed']);
  sync.flush();

  const params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('speed'), '3', 'the buffered write survives, not the URL value it replaces');
  assert.equal(params.has('junk'), false, 'an unexcluded ad-hoc write is dropped with its param');
  assert.equal(params.get('resolution'), 'high', 'tracked state is re-asserted');
});

/**
 * reset() only schedules the clear, so a reader inside the debounce window would
 * otherwise see the params on their way out.
 */
test('URLSync.applyPendingReset hides the params a scheduled reset will clear', () => {
  installRecordingWindow({search: '?speed=2&keep=1', pathname: '/sim'});
  const sync = new URLSync(new AppState({ resolution: 'high' }), ['resolution']);

  const before = new URLSearchParams('speed=2&keep=1');
  sync.applyPendingReset(before);
  assert.equal(before.get('speed'), '2', 'nothing is hidden with no reset pending');

  sync.reset(['keep']);
  const during = new URLSearchParams('speed=2&keep=1');
  sync.applyPendingReset(during);
  assert.equal(during.has('speed'), false);
  assert.equal(during.get('keep'), '1', 'an excluded key is still readable');

  sync.flush();
  const after = new URLSearchParams('speed=2&keep=1');
  sync.applyPendingReset(after);
  assert.equal(after.get('speed'), '2', 'the flush ends the window');
});

/**
 * setParam() only buffers; the write reaches the URL on the next flush. A reader
 * inside that window has to see the buffered value, not the query-string one it
 * is about to replace.
 */
test('URLSync.overlayPending applies the writes buffered for the next flush', () => {
  installRecordingWindow({search: '?speed=2&drop=1', pathname: '/sim'});
  const sync = new URLSync(new AppState({ resolution: 'high' }), ['resolution']);

  const before = new URLSearchParams('speed=2&drop=1');
  sync.overlayPending(before);
  assert.equal(before.get('speed'), '2', 'nothing is overlaid with no write buffered');

  sync.setParam('speed', 3);
  sync.setParam('drop', null);
  const during = new URLSearchParams('speed=2&drop=1');
  sync.overlayPending(during);
  assert.equal(during.get('speed'), '3', 'the buffered write wins over the URL value');
  assert.equal(during.has('drop'), false, 'a deletion marker drops the key');

  sync.flush();
  const after = new URLSearchParams('speed=2&drop=1');
  sync.overlayPending(after);
  assert.equal(after.get('speed'), '2', 'the flush empties the buffer');
});

test('URLSync.setParam(k, null) drops the key from the URL on flush', () => {
  const {calls} = installRecordingWindow({search: '?keep=1', pathname: '/sim'});
  const s = new AppState({});
  const sync = new URLSync(s, []);

  sync.setParam('speed', 1.5); // first write the param
  sync.flush();
  let params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('speed'), '1.5');

  sync.setParam('speed', null); // deletion marker
  sync.flush();
  params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.has('speed'), false, 'null marker removes the param');
  assert.equal(params.get('keep'), '1', 'unrelated params survive');
});

test('URLSync.setParam(k, NaN) drops the key from the URL on flush', () => {
  const {calls} = installRecordingWindow({search: '?keep=1', pathname: '/sim'});
  const s = new AppState({});
  const sync = new URLSync(s, []);

  sync.setParam('speed', 1.5); // first write the param
  sync.flush();
  let params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('speed'), '1.5');

  sync.setParam('speed', NaN); // non-finite rounds to null: drop, don't serialize a 0
  sync.flush();
  params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.has('speed'), false, 'non-finite numeric drops the param');
  assert.equal(params.get('keep'), '1', 'unrelated params survive');
});

test('URLSync.setParam keeps a small non-zero value instead of collapsing it to 0', () => {
  const {calls} = installRecordingWindow({search: '?keep=1', pathname: '/sim'});
  const s = new AppState({});
  const sync = new URLSync(s, []);

  sync.setParam('speed', 1.5);
  sync.flush();
  let params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('speed'), '1.5');

  sync.setParam('speed', 1e-6);
  sync.flush();
  params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('speed'), '0.000001', 'a small magnitude survives the link');
  assert.equal(params.get('keep'), '1', 'unrelated params survive');
});

test('roundUrlNumber resolves narrow sliders near zero and one', () => {
  for (const [min, max] of [[0, 0.05], [0.999, 1]]) {
    const step = (max - min) / 1000;
    const seen = new Set();
    for (let k = 0; k <= 1000; k++) {
      const rounded = roundUrlNumber(min + k * step);
      assert.notEqual(rounded, null, `step ${k} has no URL representation`);
      seen.add(String(rounded));
    }
    assert.equal(seen.size, 1001, 'adjacent slider steps must not share a URL value');
  }
  assert.equal(roundUrlNumber(0.999437), 0.999437);
});

test('roundUrlNumber is a fixed point under re-serialization', () => {
  for (const v of [1.23456, 0.000012345, 5e-5, 1234.5678, 0.30000000000000004, 0, 2000]) {
    const once = roundUrlNumber(v);
    assert.equal(roundUrlNumber(Number(String(once))), once, `${v} is not stable`);
  }
});

test('URLSync serializes an exact zero rather than dropping it', () => {
  const {calls} = installRecordingWindow({search: '', pathname: '/sim'});
  const s = new AppState({ speed: 0 });
  const sync = new URLSync(s, ['speed']);

  sync.flush();
  const params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.get('speed'), '0', 'a legitimate 0 round-trips');
});

test('URLSync.flush drops a tracked key cleared to null', () => {
  const {calls} = installRecordingWindow({search: '?effect=ShapeShifter&keep=1', pathname: '/sim'});
  const s = new AppState({ effect: 'ShapeShifter' });
  const sync = new URLSync(s, ['effect']);

  s.set('effect', null);
  sync.flush();

  const params = new URLSearchParams(calls[calls.length - 1].split('?')[1]);
  assert.equal(params.has('effect'), false, 'the stale value cannot re-seed state on reload');
  assert.equal(params.get('keep'), '1', 'unrelated params survive');
});

test('URLSync.reset preserves the excluded keys and clears the rest', () => {
  const {calls} = installRecordingWindow({search: '?effect=ShapeShifter&speed=2&junk=x', pathname: '/sim'});
  const s = new AppState({ effect: 'ShapeShifter' });
  const sync = new URLSync(s, ['effect']);

  sync.reset(['junk']);
  sync.flush();

  assert.equal(calls.length, 1);
  const params = new URLSearchParams(calls[0].split('?')[1]);
  assert.equal(params.get('junk'), 'x', 'excluded key preserved');
  assert.equal(params.get('effect'), 'ShapeShifter', 'tracked state re-asserted');
  assert.equal(params.has('speed'), false, 'unexcluded, untracked key cleared');
});

test('URLSync auto-flushes a tracked-key change once after the debounce', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter' });
    new URLSync(s, ['effect']);

    s.set('effect', 'Moire'); // arms the debounce
    assert.equal(calls.length, 0, 'no synchronous write on set');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS - 1);
    assert.equal(calls.length, 0, 'nothing before the debounce elapses');
    mock.timers.tick(1);
    assert.equal(calls.length, 1, 'exactly one write once the debounce elapses');
    const params = new URLSearchParams(calls[0].split('?')[1]);
    assert.equal(params.get('effect'), 'Moire', 'the new value is written');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync writes nothing for a change to an untracked key', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter', paused: false });
    new URLSync(s, ['effect']);

    s.set('paused', true);
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS * 2);
    assert.equal(calls.length, 0);
  } finally {
    mock.timers.reset();
  }
});

test('URLSync restarts the debounce on a tracked change inside the window', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter' });
    new URLSync(s, ['effect']);

    s.set('effect', 'Moire');
    mock.timers.tick(Math.floor(URL_FLUSH_DEBOUNCE_MS / 2));
    s.set('effect', 'Plot');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS - 1);
    assert.equal(calls.length, 0, 'the second change pushed the write back');
    mock.timers.tick(1);
    assert.equal(calls.length, 1);
    assert.equal(new URLSearchParams(calls[0].split('?')[1]).get('effect'), 'Plot');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync corrects a URL advertising a rejected value, and converges', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=Bogus&keep=1', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter' });
    new URLSync(s, ['effect'], { effect: (v) => v === 'ShapeShifter' });

    assert.equal(calls.length, 0, 'no synchronous write on construction');
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1, 'exactly one corrective write');
    const search = `?${calls[0].split('?')[1]}`;
    const params = new URLSearchParams(search);
    assert.equal(params.get('effect'), 'ShapeShifter', 'the URL advertises what renders');
    assert.equal(params.get('keep'), '1', 'unrelated params survive');

    getActiveURLSync().dispose();
    const {calls: reloaded} = installRecordingWindow({search: search, pathname: '/sim'});
    new URLSync(new AppState({ effect: 'ShapeShifter' }), ['effect'], { effect: (v) => v === 'ShapeShifter' });
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(reloaded.length, 0, 'the corrected URL rewrites nothing on reload');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync rewrites a URL value it accepted in a non-canonical form', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?flag=on&count=%208%20', pathname: '/sim'});
    const s = new AppState({ flag: false, count: 0 });
    new URLSync(s, ['flag', 'count']);

    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1, 'exactly one corrective write');
    const params = new URLSearchParams(calls[0].split('?')[1]);
    assert.equal(params.get('flag'), 'true');
    assert.equal(params.get('count'), '8');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync writes nothing when the URL already matches state', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter&count=8&untracked=x', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter', count: 0 });
    new URLSync(s, ['effect', 'count']);

    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0, 'a faithful URL is left alone');
  } finally {
    mock.timers.reset();
  }
});

test('URLSync discards a failed transaction before restoring full-config hydration', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=Shader&fx.__chainSnapshot=snapshot', pathname: '/sim'});
    const state = new AppState({ effect: 'Shader' });
    const sync = new URLSync(state, ['effect']);
    sync.suspend();
    sync.reset(['effect']);
    sync.setParam('fx.__chainSnapshot', 'failed');
    sync.discardPending();
    const params = new URLSearchParams(window.location.search);
    sync.applyPendingReset(params);
    sync.overlayPending(params);
    assert.equal(params.get('fx.__chainSnapshot'), 'snapshot');
    sync.resume();
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 0);
    sync.dispose();
  } finally {
    mock.timers.reset();
  }
});

test('URLSync discard disarms an active retry and restores its full retry budget', (t) => {
  t.mock.method(console, 'warn', () => {});
  const {timer} = installRefusingHistoryWindow('rate limit');
  const state = new AppState({effect: 'ShapeShifter'});
  const sync = new URLSync(state, ['effect']);
  state.set('effect', 'Moire');
  timer.fire();
  sync.discardPending();
  assert.equal(timer.armed(), false);
  state.set('effect', 'ShapeShifter');
  for (let attempt = 0; attempt < URL_FLUSH_MAX_RETRIES - 1; attempt += 1) timer.fire();
  assert.equal(timer.armed(), true);
});

test('URLSync.reset collapses into the pending debounced flush', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter&speed=2', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter' });
    const sync = new URLSync(s, ['effect']);

    s.set('effect', 'Moire'); // arms the debounce
    sync.reset();
    assert.equal(calls.length, 0, 'no write outside the debounce');

    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);
    assert.equal(calls.length, 1, 'the reset and the pending change share one write');
    const params = new URLSearchParams(calls[0].split('?')[1]);
    assert.equal(params.get('effect'), 'Moire', 'reset re-asserted current state');
    assert.equal(params.has('speed'), false, 'unexcluded params are cleared');
  } finally {
    mock.timers.reset();
  }
});

/**
 * A burst of resets must cost one write: spending the browser's replaceState
 * budget is what makes it throw.
 */
test('a burst of resets costs a single URL write', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const {calls} = installRecordingWindow({search: '?effect=ShapeShifter&fx.speed=2', pathname: '/sim'});
    const s = new AppState({ effect: 'ShapeShifter' });
    const sync = new URLSync(s, ['effect']);

    for (const effect of ['Moire', 'Comets', 'ShapeShifter']) {
      s.set('effect', effect);
      sync.reset(['effect']);
    }
    mock.timers.tick(URL_FLUSH_DEBOUNCE_MS);

    assert.equal(calls.length, 1);
    const params = new URLSearchParams(calls[0].split('?')[1]);
    assert.equal(params.get('effect'), 'ShapeShifter');
    assert.equal(params.has('fx.speed'), false, "the outgoing effect's params are gone");
  } finally {
    mock.timers.reset();
  }
});

test('URLSync hydrates and round-trips an explicitly tracked __proto__ key', () => {
  const {calls} = installRecordingWindow({search: '?__proto__=from-url', pathname: '/sim'});
  const state = new AppState({['__proto__']: 'default'});
  const sync = new URLSync(state, ['__proto__']);
  assert.equal(state.get('__proto__'), 'from-url');
  state.set('__proto__', 'changed');
  sync.flush();
  assert.equal(new URLSearchParams(calls.at(-1).split('?')[1]).get('__proto__'), 'changed');
});
