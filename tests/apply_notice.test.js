// Tests for the shared notice element: ownership of clears and live-region exposure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertIdsInMarkup } from './helpers/site_pages.js';
import { fakeElement } from './helpers/fake_dom.js';
import { fakeScheduler } from './helpers/fake_timers.js';
import { createApplyNotice } from '../src/ui/apply_notice.js';

test('markup ID assertions require an id attribute', () => {
  assert.doesNotThrow(() => assertIdsInMarkup("<div id='apply-notice'></div>", ['apply-notice']));
  assert.throws(() => assertIdsInMarkup('<div data-id="apply-notice"></div>', ['apply-notice']),
    {code: 'ERR_ASSERTION'});
});

test('both app pages provide every apply-notice element the sink resolves', () => {
  const queried = [];
  const byId = new Map();
  const timer = fakeScheduler();
  const notice = createApplyNotice({
    doc: {
      getElementById: (id) => {
        queried.push(id);
        if (!byId.has(id)) byId.set(id, fakeElement('div'));
        return byId.get(id);
      },
    },
    schedule: timer.schedule,
    cancel: timer.cancel,
  });

  notice.show('Effect change was rejected.', 'switch'); // the write drives the lookup

  assert.ok(queried.length > 0, 'the sink resolved nothing, so nothing is pinned');
  for (const page of ['index.html', 'tools/shader.html']) {
    const html = readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
    assert.match(html, /id="apply-notice"[^>]*role="alert"/, page);
    assertIdsInMarkup(html, queried, page);
  }
});

/**
 * Build the notice sink over fake notice elements and a timer the test fires by
 * hand.
 * @returns {Object} The sink, its document, the body, text and dismiss elements, and the timer with its expire trigger.
 */
function makeApplyNotice() {
  const body = fakeElement('div');
  body.matches = () => false;
  const text = fakeElement('span');
  const dismiss = fakeElement('button');
  body.append(text, dismiss); // index.html nests both inside the body
  body.hidden = true; // index.html renders apply-notice-body hidden
  const timer = fakeScheduler();
  const doc = {
    activeElement: null,
    getElementById: (id) => ({
      'apply-notice-body': body,
      'apply-notice-text': text,
      'apply-notice-dismiss': dismiss,
    }[id] ?? null),
  };
  const notice = createApplyNotice({
    doc,
    timeoutMs: 8000,
    schedule: timer.schedule,
    cancel: timer.cancel,
  });
  return {
    notice,
    doc,
    body,
    text,
    dismiss,
    timer,
    expire: timer.fire,
  };
}

test('a document without the notice elements is reported once, not swallowed', () => {
  const warnings = [];
  const present = {};
  const timer = fakeScheduler();
  const notice = createApplyNotice({
    doc: { getElementById: (id) => present[id] ?? null },
    schedule: timer.schedule,
    cancel: timer.cancel,
    logWarning: (message) => warnings.push(message),
  });

  notice.show('Effect change was rejected.', 'switch');
  notice.show('Parameter "spin" was rejected.', 'param');

  assert.equal(warnings.length, 1, 'the absence is named once, not once per write');
  assert.match(warnings[0], /apply-notice-body/);
  assert.match(warnings[0], /apply-notice-text/);
  assert.equal(notice.owner(), null);

  // The sink re-queries, so markup that arrives later still gets its notices.
  present['apply-notice-body'] = fakeElement('div');
  present['apply-notice-text'] = fakeElement('span');
  notice.show('Effect change was rejected.', 'switch');

  assert.equal(present['apply-notice-text'].textContent, 'Effect change was rejected.');
  assert.equal(present['apply-notice-body'].hidden, false);
  assert.equal(notice.owner(), 'switch');
  assert.equal(warnings.length, 1);
});

test('the live region is unhidden before its text is written', () => {
  const h = makeApplyNotice();
  const writes = [];
  let stored = '';
  Object.defineProperty(h.text, 'textContent', {
    get: () => stored,
    set(value) { stored = value; writes.push({ value, hidden: h.body.hidden }); },
  });

  h.notice.show('Effect change was rejected.', 'switch');
  // Hidden content is outside the accessibility tree, so the unhide must precede the write.
  assert.deepEqual(writes, [{ value: 'Effect change was rejected.', hidden: false }]);

  h.notice.show(null, 'switch');
  assert.deepEqual(writes[1], { value: '', hidden: true },
    'a clear hides the region before emptying it, so nothing is re-announced');
});

test('a param write does not clear a notice the switch coordinator raised', () => {
  const h = makeApplyNotice();

  h.notice.show('Effect change was rejected.', 'switch');
  h.notice.show(null, 'param');

  assert.equal(h.text.textContent, 'Effect change was rejected.',
    'a slider nudge after a rejected switch must not erase the only '
    + 'explanation the user was given');
  assert.equal(h.body.hidden, false);
  assert.equal(h.notice.owner(), 'switch');
});

test('a raised notice takes the element over from another owner', () => {
  const h = makeApplyNotice();

  h.notice.show('Effect change was rejected.', 'switch');
  h.notice.show('Parameter "spin" was rejected.', 'param');

  assert.equal(h.text.textContent, 'Parameter "spin" was rejected.');
  assert.equal(h.notice.owner(), 'param');
  assert.deepEqual(h.timer.cancelled, [1],
    "the displaced owner's self-clear must not fire against the new message");
});

test('an owner clears the notice it raised', () => {
  const h = makeApplyNotice();

  h.notice.show('Parameter "spin" was rejected.', 'param');
  h.notice.show(null, 'param');

  assert.equal(h.text.textContent, '');
  assert.equal(h.body.hidden, true);
  assert.equal(h.notice.owner(), null, 'a cleared element is owned by nobody');
});

test('clearing an already-clear notice writes neither element', () => {
  const h = makeApplyNotice();
  const writes = [];
  let hidden = h.body.hidden;
  Object.defineProperty(h.body, 'hidden', {
    get: () => hidden,
    set(value) { hidden = value; writes.push('hidden'); },
  });
  let stored = h.text.textContent;
  Object.defineProperty(h.text, 'textContent', {
    get: () => stored,
    set(value) { stored = value; writes.push('text'); },
  });

  h.notice.show(null, 'param');
  h.notice.show(null, 'param');

  assert.deepEqual(writes, [],
    'an accepted parameter write clears the notice per pointermove across a '
    + 'slider drag, and an unchanged hidden attribute still invalidates style');
});

test('a clear with no recorded owner hides a visible notice', () => {
  const h = makeApplyNotice();
  h.body.hidden = false;
  h.text.textContent = 'Effect change was rejected.';

  h.notice.show(null, 'param');

  assert.equal(h.body.hidden, true, 'an unowned clear left the notice on screen');
  assert.equal(h.text.textContent, '');
  assert.equal(h.notice.owner(), null);
});

test('showing the same notice re-announces it and restarts its dwell', () => {
  const h = makeApplyNotice();
  h.notice.show('Effect change was rejected.', 'switch');
  const first = h.text.textContent;
  h.notice.show('Effect change was rejected.', 'switch');
  assert.notEqual(h.text.textContent, first, 'unchanged live-region text is not announced again');
  assert.ok(h.text.textContent.startsWith('Effect change was rejected.'));
  assert.deepEqual(h.timer.cancelled, [1]);
  assert.equal(h.timer.handle, 2);
  assert.equal(h.body.hidden, false);
  h.expire();
  assert.equal(h.body.hidden, true);
});

test('the notice self-clears so a stale rejection cannot outlive its action', () => {
  const h = makeApplyNotice();

  h.notice.show('Effect change was rejected.', 'switch');
  assert.equal(h.timer.ms, 8000);
  h.expire();

  assert.equal(h.text.textContent, '');
  assert.equal(h.body.hidden, true);
  assert.equal(h.notice.owner(), null);
});

test('the self-clear waits out keyboard focus inside the notice', () => {
  const h = makeApplyNotice();

  h.notice.show('Effect change was rejected.', 'switch');
  h.doc.activeElement = h.dismiss;
  const armed = h.timer.handle;
  h.expire();

  assert.equal(h.body.hidden, false,
    'hiding the body drops focus from the dismiss button the user is standing on');
  assert.equal(h.notice.owner(), 'switch');
  assert.equal(h.timer.ms, 8000, 'the dwell is served again');
  assert.equal(h.timer.handle, armed + 1, 'expiry arms a fresh dwell');

  h.doc.activeElement = null;
  h.expire();
  assert.equal(h.body.hidden, true);
  assert.equal(h.notice.owner(), null);
});

test('clear() drops a notice whichever owner raised it and cancels its self-clear', () => {
  const h = makeApplyNotice();

  h.notice.show('Effect change was rejected.', 'switch');
  h.notice.clear();

  assert.equal(h.text.textContent, '');
  assert.equal(h.body.hidden, true);
  assert.deepEqual(h.timer.cancelled, [1], 'the pending self-clear is cancelled');
});

test('clear() on a page missing the elements does not throw', () => {
  const notice = createApplyNotice({
    doc: { getElementById: () => null },
    logWarning: () => {},
  });

  notice.clear();

  assert.equal(notice.owner(), null);
});

test('the self-clear waits while the pointer is over the notice', () => {
  const h = makeApplyNotice();
  let hovered = true;
  h.body.matches = selector => selector === ':hover' && hovered;
  h.notice.show('Effect change was rejected.', 'switch');
  h.expire();
  assert.equal(h.body.hidden, false);
  hovered = false;
  h.expire();
  assert.equal(h.body.hidden, true);
});
