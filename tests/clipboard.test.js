// Tests for the clipboard helpers.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  documentEvents, fakeElement, installDocument, restoreDocumentAfterEach,
} from './helpers/fake_dom.js';

import {
  copyToClipboard,
  copyWithFeedback,
  COPY_FEEDBACK,
  wireCopyBlock,
} from '../src/shared/clipboard.js';
import { wireFlyout } from '../src/shared/flyout.js';

restoreDocumentAfterEach();

/**
 * Stand-in for the button element copyWithFeedback mutates. Its classList
 * records the live class set, so a test can assert which classes are present
 * after a flash/revert cycle.
 * @param {string} label - Initial idle text for the element's textContent.
 * @param {string[]} [initialClasses] - Classes present before the first copy.
 * @returns {Object} A fake button element.
 */
function fakeButton(label, initialClasses = []) {
  const el = fakeElement('button');
  el.textContent = label;
  el.classList.add(...initialClasses);
  return el;
}

let savedNavigator;
let savedClipboardItem;

beforeEach(() => {
  savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  savedClipboardItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  Object.defineProperty(globalThis, 'ClipboardItem', { value: undefined, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async () => {} } },
    configurable: true,
  });
  mock.timers.enable({ apis: ['setTimeout'] });
});

afterEach(() => {
  mock.timers.reset();
  if (savedClipboardItem) Object.defineProperty(globalThis, 'ClipboardItem', savedClipboardItem);
  else delete globalThis.ClipboardItem;
  Object.defineProperty(globalThis, 'navigator', savedNavigator);
});

/** Verifies a second copy before the first revert timer still restores the real idle label, not "Copied!". */
test('a second copy within revertMs still reverts to the idle label', async () => {
  const el = fakeButton('Copy');

  await copyWithFeedback('a', { element: el, copiedText: 'Copied!', revertMs: 1500 });
  assert.equal(el.textContent, 'Copied!', 'first copy shows the copied label');

  mock.timers.tick(500);
  await copyWithFeedback('b', { element: el, copiedText: 'Copied!', revertMs: 1500 });
  assert.equal(el.textContent, 'Copied!');

  // t=1600: past the first copy's 1500ms deadline, inside the second's 2000ms one.
  mock.timers.tick(1100);
  assert.equal(el.textContent, 'Copied!', 'the second copy cancelled the first revert timer');

  mock.timers.tick(2000);
  assert.equal(el.textContent, 'Copy', 'element reverts to idle, not "Copied!"');
});

/** With an empty revertText (no idle label to restore), the idle class is still restored on revert. */
test('revertText: "" still restores the idle class on revert', async () => {
  const el = fakeButton('Copy', ['text-gray-500']);

  await copyWithFeedback('a', {
    element: el, copiedText: 'Copied!', revertText: '', revertMs: 1500,
    copiedClasses: ['text-green-400'], idleClasses: ['text-gray-500'],
  });
  assert.equal(el.textContent, 'Copied!');
  assert.equal(el.classList.contains('text-gray-500'), false, 'idle class removed while flashed');

  mock.timers.tick(2000);
  assert.equal(el.textContent, '');
  assert.equal(el.classList.contains('text-gray-500'), true, 'idle class restored after revert');
});

/** A rejected clipboard write flashes the failure label and reverts, never latching "Copied!". */
test('a rejected clipboard write flashes the failure label, not "Copied!"', async () => {
  // Reject the async path and fail the execCommand fallback so the copy reports failure.
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async () => { throw new Error('denied'); } } },
    configurable: true,
  });
  installDocument({
    createElement: fakeElement,
    body: fakeElement('body'),
    execCommand: () => false,
  });

  const el = fakeButton('Copy');
  const ok = await copyWithFeedback('x', {
    element: el, copiedText: 'Copied!', failedText: 'Copy failed', revertMs: 1500,
  });
  assert.equal(ok, false, 'copy reports failure');
  assert.equal(el.textContent, 'Copy failed', 'failure label flashed, not "Copied!"');

  mock.timers.tick(2000);
  assert.equal(el.textContent, 'Copy', 'element reverts to idle');
});

test('a late copy failure leaves the successful retry and its revert timer intact', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  navigator.clipboard.writeText = text => text === 'a' ? first.promise : second.promise;
  installDocument({ createElement: fakeElement, body: fakeElement('body'), execCommand: () => false });
  const element = fakeButton('Copy');
  const older = copyWithFeedback('a', { element });
  const newer = copyWithFeedback('b', { element });
  second.resolve();
  assert.equal(await newer, true);
  mock.timers.tick(500);
  first.reject(new Error('denied'));
  assert.equal(await older, false);
  assert.equal(element.textContent, 'Copied!');
  mock.timers.tick(1000);
  assert.equal(element.textContent, 'Copy');
});

test('copy feedback replaces the prior outcome classes on re-entry', async () => {
  let rejectCopy = true;
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async () => {
      if (rejectCopy) throw new Error('denied');
    } } },
    configurable: true,
  });
  installDocument({
    createElement: fakeElement,
    body: fakeElement('body'),
    execCommand: () => false,
  });
  const el = fakeButton('Copy', COPY_FEEDBACK.idleClasses);
  const opts = { element: el, revertMs: 1500, ...COPY_FEEDBACK };

  assert.equal(await copyWithFeedback('a', opts), false);
  assert.equal(el.className, COPY_FEEDBACK.failedClasses.join(' '));
  mock.timers.tick(500);

  rejectCopy = false;
  assert.equal(await copyWithFeedback('b', opts), true);
  assert.equal(el.className, COPY_FEEDBACK.copiedClasses.join(' '));
  mock.timers.tick(500);

  rejectCopy = true;
  assert.equal(await copyWithFeedback('c', opts), false);
  assert.equal(el.className, COPY_FEEDBACK.failedClasses.join(' '));
  mock.timers.tick(1100);
  assert.equal(el.className, COPY_FEEDBACK.failedClasses.join(' '));
  mock.timers.tick(400);
  assert.equal(el.className, COPY_FEEDBACK.idleClasses.join(' '));
  assert.equal(el.textContent, 'Copy');
});

test('pending text starts the clipboard write before validation resolves', async (t) => {
  let finish;
  const text = new Promise(resolve => { finish = resolve; });
  let payload;
  t.mock.property(globalThis, 'ClipboardItem', class {
    constructor(items) { this.items = items; }
  });
  navigator.clipboard.write = async ([item]) => {
    payload = item.items['text/plain'];
    await payload;
  };
  const copied = copyToClipboard(text);
  assert.ok(payload instanceof Promise, 'write must begin during the click');
  finish('validated registry');
  assert.equal(await copied, true);
  const blob = await payload;
  assert.equal(blob.type, 'text/plain');
  assert.equal(await blob.text(), 'validated registry');
});

test('pending text retains writeText compatibility without ClipboardItem', async (t) => {
  t.mock.property(globalThis, 'ClipboardItem', undefined);
  let finish;
  const text = new Promise(resolve => { finish = resolve; });
  const written = [];
  navigator.clipboard.writeText = async value => { written.push(value); };
  const copied = copyToClipboard(text);
  assert.deepEqual(written, []);
  finish('validated registry');
  assert.equal(await copied, true);
  assert.deepEqual(written, ['validated registry']);
});

test('a refused promise clipboard write retains the writeText fallback', async (t) => {
  t.mock.property(globalThis, 'ClipboardItem', class {});
  navigator.clipboard.write = async () => { throw new Error('clipboard items unsupported'); };
  const written = [];
  navigator.clipboard.writeText = async value => { written.push(value); };
  assert.equal(await copyToClipboard(Promise.resolve('validated registry')), true);
  assert.deepEqual(written, ['validated registry']);
});

test('failed validation rejects pending copy without writing unchecked text', async (t) => {
  t.mock.property(globalThis, 'ClipboardItem', class {
    constructor(items) { this.items = items; }
  });
  navigator.clipboard.write = async ([item]) => { await item.items['text/plain']; };
  navigator.clipboard.writeText = async () => assert.fail('unchecked fallback');
  const error = new Error('invalid registry');
  await assert.rejects(copyToClipboard(Promise.reject(error)), error);
});

/** Verifies the legacy textarea path copies and removes its temporary node. */
test('copyToClipboard falls back to execCommand', async () => {
  Object.defineProperty(globalThis, 'navigator', {
    value: {},
    configurable: true,
  });
  const body = fakeElement('body');
  let textarea;
  let command;
  installDocument({
    body,
    createElement: (tag) => {
      textarea = fakeElement(tag);
      textarea.focus = () => { textarea.focused = true; };
      textarea.select = () => { textarea.selected = true; };
      return textarea;
    },
    execCommand: (name) => {
      command = name;
      assert.equal(body.children[0], textarea);
      return true;
    },
  });

  assert.equal(await copyToClipboard('legacy text'), true);
  assert.equal(command, 'copy');
  assert.equal(textarea.value, 'legacy text');
  assert.equal(textarea.focused, true);
  assert.equal(textarea.selected, true);
  assert.equal(body.children.length, 0);
});

/** The fallback's temporary textarea must hand focus back to the trigger. */
test('copyToClipboard restores focus after the execCommand fallback', async () => {
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  const trigger = fakeElement('button');
  let refocused = false;
  trigger.focus = () => { refocused = true; };
  installDocument({
    activeElement: trigger,
    body: fakeElement('body'),
    createElement: (tag) => {
      const element = fakeElement(tag);
      element.focus = () => {};
      element.select = () => {};
      return element;
    },
    execCommand: () => {
      assert.equal(refocused, false, 'focus returns only after the copy');
      return true;
    },
  });

  assert.equal(await copyToClipboard('legacy text'), true);
  assert.equal(refocused, true, 'the trigger regained focus');
});

test('the execCommand fallback leaves the flyout holding its trigger open', async () => {
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  const body = fakeElement('body', { connected: true });
  const root = fakeElement('div');
  const trigger = fakeElement('button');
  const panel = fakeElement('div');
  const copyButton = fakeElement('button');
  body.appendChild(root);
  root.appendChild(trigger);
  root.appendChild(panel);
  panel.appendChild(copyButton);
  let textarea;
  let focusMoves = 0;
  const doc = installDocument({
    body,
    activeElement: null,
    createElement: (tag) => {
      textarea = fakeElement(tag);
      const { focus } = textarea;
      textarea.focus = () => {
        doc.activeElement.dispatch('focusout', { relatedTarget: textarea });
        focusMoves++;
        focus.call(textarea);
      };
      return textarea;
    },
    execCommand: () => doc.activeElement === textarea,
  });
  const detach = wireFlyout({ root, trigger, documentTarget: documentEvents() });
  trigger.dispatch('click');
  copyButton.focus();

  assert.equal(await copyToClipboard('palette code'), true);
  assert.equal(focusMoves, 1);
  assert.ok(root.classList.contains('is-open'), 'the copy dismissed the flyout');
  assert.equal(doc.activeElement, copyButton);
  assert.equal(textarea.parentNode, null);
  detach();
});

test('the execCommand fallback mounts in the body when nothing holds focus', async () => {
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  const html = fakeElement('html', { connected: true });
  const body = fakeElement('body');
  html.appendChild(body);
  let mounted;
  installDocument({
    body,
    activeElement: body,
    createElement: fakeElement,
    execCommand: () => {
      mounted = body.children.map((node) => node.tagName);
      return true;
    },
  });

  assert.equal(await copyToClipboard('palette code'), true);
  assert.deepEqual(mounted, ['TEXTAREA']);
});

test('copyToClipboard falls back after an async clipboard rejection', async () => {
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      clipboard: { writeText: async () => { throw new Error('denied'); } },
    },
    configurable: true,
  });
  let command;
  installDocument({
    body: fakeElement('body'),
    createElement: (tag) => {
      const element = fakeElement(tag);
      element.focus = () => {};
      element.select = () => {};
      return element;
    },
    execCommand: (name) => {
      command = name;
      return true;
    },
  });

  assert.equal(await copyToClipboard('fallback text'), true);
  assert.equal(command, 'copy');
});

test('wireCopyBlock preserves a selection inside the snippet without disabling the copy button', () => {
  const writes = [];
  navigator.clipboard.writeText = async text => { writes.push(text); };
  const block = fakeElement('pre');
  const source = fakeElement('code');
  const button = fakeElement('button');
  source.textContent = 'generated output';
  block.appendChild(source);
  const selection = { isCollapsed: false, anchorNode: source };
  installDocument({ getSelection: () => selection });
  const detach = wireCopyBlock({ source, block, button });
  source.dispatch('click');
  assert.deepEqual(writes, []);
  button.dispatch('click');
  assert.deepEqual(writes, ['generated output']);
  selection.anchorNode = fakeElement('p');
  source.dispatch('click');
  assert.equal(writes.length, 2);
  selection.anchorNode = source;
  selection.isCollapsed = true;
  source.dispatch('click');
  assert.equal(writes.length, 3);
  detach();
});

/** Verifies both wireCopyBlock triggers copy the source and flash the prompt. */
test('wireCopyBlock wires the button and block triggers', async () => {
  const writes = [];
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async (text) => { writes.push(text); } } },
    configurable: true,
  });

  const source = fakeElement('code');
  source.textContent = 'generated output';
  const button = fakeElement('button');
  const block = fakeElement('pre');
  const prompt = fakeElement('span');

  const detach = wireCopyBlock({ source, button, prompt, block });
  button.dispatch('click');
  block.dispatch('click');

  assert.equal(block.tabIndex, -1);
  assert.equal(block.getAttribute('role'), null);
  assert.equal(block.getAttribute('aria-label'), null);
  let prevented = 0;
  for (const key of ['Enter', ' ', 'Tab']) {
    if (block.dispatch('keydown', { key }).defaultPrevented) prevented++;
  }
  assert.equal(prevented, 0);
  assert.deepEqual(writes, Array(2).fill('generated output'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(prompt.textContent, 'Copied!');
  detach();
  button.dispatch('click');
  block.dispatch('click');
  assert.equal(writes.length, 2);
});
