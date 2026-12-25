import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EffectSidebar, TYPEAHEAD_RESET_MS } from '../src/ui/sidebar.js';
import { balancedColumnRows } from '../src/ui/sidebar_logic.js';
import {
  fakeElement, installDocument, restoreDocumentAfterEach, restoreGlobalsAfterEach,
} from './helpers/fake_dom.js';

// EffectSidebar over the shared fake nodes.

const observers = [];
class FakeResizeObserver {
  constructor(cb) { this.cb = cb; this.observed = []; this.disconnected = false; observers.push(this); }
  observe(el) { this.observed.push(el); }
  disconnect() { this.disconnected = true; }
}

const rafCallbacks = new Map();
let rafId = 0;
const cancelledRaf = [];

// The observer and frame timers the sidebar is expected to take from the
// container's own window, not from globalThis.
function makeWindow() {
  return {
    ResizeObserver: FakeResizeObserver,
    // Defer, matching the browser: store the callback but do not run it, so
    // setEffects' scroll-arrow measurement does not fire synchronously.
    requestAnimationFrame: (cb) => { const id = ++rafId; rafCallbacks.set(id, cb); return id; },
    cancelAnimationFrame: (id) => { cancelledRaf.push(id); rafCallbacks.delete(id); },
  };
}

/** Runs the queued frame callbacks. @returns {void} */
function flushFrames() {
  for (const [id, callback] of [...rafCallbacks]) {
    rafCallbacks.delete(id);
    callback();
  }
}

function installDom() {
  observers.length = 0;
  rafCallbacks.clear();
  cancelledRaf.length = 0;
  rafId = 0;
  const win = makeWindow();
  installDocument({
    createElement: (tag) => fakeElement(tag), activeElement: null, defaultView: win,
  });
  return win;
}

restoreDocumentAfterEach();
restoreGlobalsAfterEach('ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame');

function makeSidebar() {
  installDom();
  const container = fakeElement('div', { connected: true });
  container.ownerDocument = globalThis.document;
  const selected = [];
  const sidebar = new EffectSidebar(container, (name) => selected.push(name));
  return { sidebar, container, selected };
}

test('each option publishes its visible label for the reserved active width', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['Alpha', 'BetaWave'], {}, { Alpha: 3, BetaWave: 1 });
  for (const button of sidebar.buttons.values()) {
    const name = button.querySelector('.effect-name');
    assert.notEqual(name.textContent, '');
    assert.equal(name.dataset.label, name.textContent);
  }
});

test('constructor mounts its nodes and wires listeners + observer', () => {
  const { sidebar, container } = makeSidebar();
  assert.ok(container.children.includes(sidebar.listEl));
  assert.ok(sidebar.listEl.listeners.length > 0);
  assert.equal(observers.length, 1);
  assert.deepEqual(observers[0].observed, [sidebar.listEl]);
});

test('constructor tolerates a window without ResizeObserver', () => {
  const win = installDom();
  delete win.ResizeObserver;
  const container = fakeElement('div');
  container.ownerDocument = globalThis.document;

  const sidebar = new EffectSidebar(container, () => {});

  assert.equal(sidebar.resizeObs, null);
  sidebar.dispose();
});

test('a document with no defaultView falls back to the ambient window', () => {
  installDom();
  delete globalThis.document.defaultView;
  Object.assign(globalThis, makeWindow());
  const container = fakeElement('div');
  container.ownerDocument = globalThis.document;

  const sidebar = new EffectSidebar(container, () => {});

  assert.equal(sidebar.win, globalThis);
  assert.equal(observers.length, 1);
  sidebar.dispose();
});

test('setEffects builds one button per name with its preset count and optional size', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(
    ['ShapeShifter', 'Comets'], { ShapeShifter: 2048, Comets: 0 },
    { ShapeShifter: 0, Comets: 12 });
  assert.equal(sidebar.buttons.size, 2);
  assert.equal(sidebar.listEl.children.length, 2);
  assert.equal(sidebar.items.length, 2);
  // ShapeShifter (size>0): name span + size span; Comets (size 0): name span only.
  assert.equal(sidebar.buttons.get('ShapeShifter').children.length, 2);
  assert.equal(sidebar.buttons.get('Comets').children.length, 1);
  assert.equal(sidebar.buttons.get('ShapeShifter').children[0].textContent, 'ShapeShifter (1)');
  assert.equal(sidebar.buttons.get('Comets').children[0].textContent, 'Comets (12)');
  assert.match(sidebar.buttons.get('ShapeShifter').getAttribute('aria-label'), /^ShapeShifter, 1 preset, object size 2(?:\.0+)? KiB$/);
  assert.equal(sidebar.buttons.get('Comets').getAttribute('aria-label'), 'Comets, 12 presets');
  // No active effect yet: roving tab stop falls to the first option.
  assert.equal(sidebar.tabbableBtn, sidebar.listEl.children[0]);
  assert.equal(sidebar.tabbableBtn.tabIndex, 0);
  assert.equal(sidebar.listEl.style.gridTemplateRows, `repeat(${balancedColumnRows(2)}, auto)`);
});

test('setEffects balances a full roster across its existing columns', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(Array.from({ length: 20 }, (_, i) => `E${i}`), {});
  assert.equal(sidebar.listEl.style.gridTemplateRows, `repeat(${balancedColumnRows(20)}, auto)`);
});

test('setEffects rebuilds cleanly without leaking the old roster', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B', 'C'], {});
  const firstA = sidebar.buttons.get('A');
  sidebar.setEffects(['X', 'Y'], {});
  assert.equal(sidebar.buttons.size, 2);
  assert.equal(sidebar.listEl.children.length, 2);
  assert.ok(!sidebar.buttons.has('A'));
  assert.equal(firstA.parentNode, null);
});

test('applySortOrder reorders the existing button nodes in place', () => {
  const { sidebar, selected } = makeSidebar();
  sidebar.setEffects(['Charlie', 'alpha', 'Bravo'], {});
  const order = () => sidebar.listEl.children.map((b) => b.dataset.effect);
  const bravo = sidebar.buttons.get('Bravo');
  const bravoClick = bravo.onclick;
  sidebar.setActive('Bravo');
  document.activeElement = bravo;

  sidebar.sortBy('name', 'asc');
  assert.deepEqual(order(), ['alpha', 'Bravo', 'Charlie']);
  sidebar.sortBy('name', 'desc');
  assert.deepEqual(order(), ['Charlie', 'Bravo', 'alpha']);

  // The node was moved, not recreated: the roster entry and the listed node are
  // still the button captured before the sorts.
  assert.equal(sidebar.buttons.get('Bravo'), bravo, 'the roster keeps the same node');
  assert.equal(sidebar.listEl.children[1], bravo, 'the list holds that same node');
  assert.equal(sidebar.buttons.size, 3);
  // Moving the node blurred it; the sort handed focus back.
  assert.equal(document.activeElement, bravo);
  assert.equal(bravo.focusCalls, 2, 'one restore per sort');
  assert.ok(sidebar.listEl.children.includes(document.activeElement),
    'the focused node is still in the list');
  // The roving tab stop is that node, so Tab still lands on the active effect.
  assert.equal(sidebar.tabbableBtn, bravo);
  assert.equal(bravo.tabIndex, 0);
  // The click closure attached at build time is untouched and still selects.
  assert.equal(bravo.onclick, bravoClick);
  bravo.onclick();
  assert.deepEqual(selected, ['Bravo']);
});

// Clicking a sort control sorts from outside the list. Focus belongs to the
// control the user is on, not to whichever option the reorder happened to move.
test('sortBy leaves focus on the sort control that drove it', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['Charlie', 'alpha'], {});
  document.activeElement = sidebar.nameBtn;

  sidebar.nameBtn.onclick();
  assert.equal(sidebar.sort.dir, 'desc');
  assert.deepEqual(sidebar.listEl.children.map((button) => button.textContent.replace(/ \(.*\)$/, '')), ['Charlie', 'alpha']);
  sidebar.nameBtn.onclick();
  assert.equal(sidebar.sort.dir, 'asc');
  assert.deepEqual(sidebar.listEl.children.map((button) => button.textContent.replace(/ \(.*\)$/, '')), ['alpha', 'Charlie']);
  sidebar.sizeBtn.onclick();
  assert.equal(sidebar.sort.key, 'size');
  assert.equal(sidebar.sort.dir, 'desc');

  assert.equal(document.activeElement, sidebar.nameBtn);
  for (const btn of sidebar.buttons.values()) {
    assert.equal(btn.focusCalls, 0, 'a sort must not pull focus into the list');
  }
});

// The keyboard cases go through the listener the constructor registered.
test('Enter on the list selects the focused option and eats the native click', () => {
  const { sidebar, selected } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  document.activeElement = sidebar.buttons.get('B');

  const event = sidebar.listEl.dispatch('keydown', { key: 'Enter' });

  assert.deepEqual(selected, ['B']);
  assert.equal(event.defaultPrevented, true, 'a native click would double-select');
});

test('Space selects the focused option exactly once', () => {
  const { sidebar, selected } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  document.activeElement = sidebar.buttons.get('B');

  const event = sidebar.listEl.dispatch('keydown', { key: ' ' });

  assert.deepEqual(selected, ['B'], 'Space is the listbox activation key beside Enter');
  assert.equal(sidebar.tabbableBtn, sidebar.buttons.get('B'));
  assert.equal(event.defaultPrevented, true,
    'the page scroll and the native click both ride on an unclaimed Space');
});

// Keydown reaches the list from a focused non-option (a scrollbar drag, or a
// child the list wraps): there is no effect name to select.
test('Enter selects nothing when focus is not on an option', () => {
  const { sidebar, selected } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});

  document.activeElement = sidebar.listEl;
  const onList = sidebar.listEl.dispatch('keydown', { key: 'Enter' });
  assert.deepEqual(selected, []);
  assert.equal(onList.defaultPrevented, true);

  document.activeElement = null;
  const nowhere = sidebar.listEl.dispatch('keydown', { key: ' ' });
  assert.deepEqual(selected, []);
  assert.equal(nowhere.defaultPrevented, true);
});

test('ArrowUp wraps focus to the last option and Home/End jump to the ends', () => {
  const { sidebar, selected } = makeSidebar();
  sidebar.setEffects(['A', 'B', 'C'], {});
  const [a, b, c] = ['A', 'B', 'C'].map((name) => sidebar.buttons.get(name));
  document.activeElement = a;

  const wrapped = sidebar.listEl.dispatch('keydown', { key: 'ArrowUp' });
  assert.equal(document.activeElement, c, 'the first option wraps to the last');
  assert.equal(sidebar.tabbableBtn, c);
  assert.equal(wrapped.defaultPrevented, true);

  document.activeElement = b;
  sidebar.listEl.dispatch('keydown', { key: 'Home' });
  assert.equal(document.activeElement, a);
  assert.equal(sidebar.tabbableBtn, a);

  const end = sidebar.listEl.dispatch('keydown', { key: 'End' });
  assert.equal(document.activeElement, c);
  assert.equal(sidebar.tabbableBtn, c);
  assert.equal(end.defaultPrevented, true);
  assert.deepEqual(selected, [], 'navigating is not selecting');
});

test('the list claims the keys it navigates with and passes the rest through', () => {
  const { sidebar, selected } = makeSidebar();
  sidebar.setEffects(['A', 'B', 'C'], {});
  document.activeElement = sidebar.buttons.get('A');

  const navigated = sidebar.listEl.dispatch('keydown', { key: 'ArrowRight' });

  assert.equal(document.activeElement, sidebar.buttons.get('B'));
  assert.equal(sidebar.tabbableBtn, sidebar.buttons.get('B'));
  assert.equal(sidebar.buttons.get('B').tabIndex, 0);
  assert.equal(sidebar.buttons.get('A').tabIndex, -1);
  assert.deepEqual(selected, [], 'navigating is not selecting');
  assert.equal(navigated.defaultPrevented, true);

  const ignored = sidebar.listEl.dispatch('keydown', { key: 'Escape' });

  assert.equal(ignored.defaultPrevented, false, 'unhandled keys still reach the page');
  assert.equal(document.activeElement, sidebar.buttons.get('B'), 'focus did not move');
  assert.deepEqual(selected, []);
});

test('typeahead cycles initials, extends prefixes and resets after inactivity without selecting', () => {
  const {sidebar, selected} = makeSidebar();
  sidebar.setEffects(['Comets', 'ShapeShifter', 'Snow'], {});
  sidebar.buttons.get('Comets').focus();
  const key = (value, timeStamp) => sidebar.listEl.dispatch('keydown', {key: value, timeStamp});
  const idle = TYPEAHEAD_RESET_MS + 1;
  key('S', 0);
  assert.equal(document.activeElement, sidebar.buttons.get('ShapeShifter'));
  key('s', 1);
  assert.equal(document.activeElement, sidebar.buttons.get('Snow'));
  key('s', 2);
  assert.equal(document.activeElement, sidebar.buttons.get('ShapeShifter'));
  key('h', 3);
  assert.equal(document.activeElement, sidebar.buttons.get('ShapeShifter'));
  key('c', 3 + idle);
  assert.equal(document.activeElement, sidebar.buttons.get('Comets'));
  assert.equal(sidebar.tabbableBtn, sidebar.buttons.get('Comets'));
  assert.equal(key(' ', 4 + idle).defaultPrevented, true);
  assert.deepEqual(selected, []);
  key(' ', 4 + 2 * idle);
  assert.deepEqual(selected, ['Comets']);
  key('s', 5 + 2 * idle);
  assert.equal(document.activeElement, sidebar.buttons.get('ShapeShifter'));
  key('n', 6 + 2 * idle);
  assert.equal(document.activeElement, sidebar.buttons.get('Snow'));
  assert.deepEqual(selected, ['Comets']);
});

test('typeahead includes spaces inside a name and navigation clears its buffer', () => {
  const {sidebar, selected} = makeSidebar();
  sidebar.setEffects(['Comets', 'Soft Lines', 'SphericalHarmonics'], {});
  sidebar.buttons.get('Comets').focus();
  for (const [index, key] of [...'soft l'].entries())
    assert.equal(sidebar.listEl.dispatch('keydown', {key, timeStamp: index * 50}).defaultPrevented, true);
  assert.equal(document.activeElement, sidebar.buttons.get('Soft Lines'));
  assert.deepEqual(selected, []);
  sidebar.listEl.dispatch('keydown', {key: 'Home', timeStamp: 300});
  sidebar.listEl.dispatch('keydown', {key: ' ', timeStamp: 310});
  assert.deepEqual(selected, ['Comets']);
  sidebar.listEl.dispatch('keydown', {key: 's', ctrlKey: true, timeStamp: 320});
  assert.equal(document.activeElement, sidebar.buttons.get('Comets'));
});

// Only a column-flow grid with resolved rows crosses columns; every other
// layout walks the list one option per press.
test('a list that is not a laid-out column grid strides by one option', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B', 'C', 'D'], {});
  const style = { gridAutoFlow: 'row', gridTemplateRows: '20px 20px' };
  sidebar.listEl.ownerDocument = {
    defaultView: { getComputedStyle: () => style },
  };
  document.activeElement = sidebar.buttons.get('A');

  sidebar.listEl.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(document.activeElement, sidebar.buttons.get('B'),
    'the desktop list is one column, so Right is Down');

  style.gridAutoFlow = 'column';
  style.gridTemplateRows = 'none';
  observers[0].cb();
  sidebar.listEl.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(document.activeElement, sidebar.buttons.get('C'),
    'a column grid that resolves no rows has no stride to cross by');
});

// Resolving the grid's rows forces a style recalc, which a per-keystroke
// measurement would pay on every arrow press.
test('the column stride is measured once per layout, not once per keystroke', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B', 'C', 'D'], {});
  let measured = 0;
  sidebar.listEl.ownerDocument = {
    defaultView: {
      getComputedStyle: () => {
        measured += 1;
        return { gridAutoFlow: 'column', gridTemplateRows: '20px 20px' };
      },
    },
  };
  document.activeElement = sidebar.buttons.get('A');

  sidebar.listEl.dispatch('keydown', { key: 'ArrowRight' });
  sidebar.listEl.dispatch('keydown', { key: 'ArrowLeft' });
  sidebar.listEl.dispatch('keydown', { key: 'ArrowRight' });

  assert.equal(measured, 1);
  assert.equal(document.activeElement, sidebar.buttons.get('C'),
    'the held stride still crosses columns');

  observers[0].cb();
  sidebar.listEl.dispatch('keydown', { key: 'ArrowLeft' });

  assert.equal(measured, 2, 'a resize re-measures the layout');
  assert.equal(document.activeElement, sidebar.buttons.get('A'));
});

test('setActive toggles active/aria-selected on only the old and new buttons', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B', 'C'], {});
  sidebar.setActive('A');
  const a = sidebar.buttons.get('A');
  const b = sidebar.buttons.get('B');
  const c = sidebar.buttons.get('C');
  assert.ok(a.classList.contains('active'));
  assert.equal(a.getAttribute('aria-selected'), 'true');
  assert.equal(sidebar.tabbableBtn, a);
  assert.equal(a.tabIndex, 0);

  const bystanderWrites = [];
  const { add, remove } = c.classList;
  c.classList.add = (...names) => {
    bystanderWrites.push(['add', ...names]);
    add.apply(c.classList, names);
  };
  c.classList.remove = (...names) => {
    bystanderWrites.push(['remove', ...names]);
    remove.apply(c.classList, names);
  };
  const setAttribute = c.setAttribute;
  c.setAttribute = (attr, value) => {
    if (attr === 'aria-selected') bystanderWrites.push([attr, value]);
    setAttribute.call(c, attr, value);
  };

  sidebar.setActive('B');
  assert.deepEqual(bystanderWrites, [], 'a button neither leaving nor taking the selection is untouched');
  assert.ok(!a.classList.contains('active'));
  assert.equal(a.getAttribute('aria-selected'), 'false');
  assert.ok(b.classList.contains('active'));
  assert.equal(b.getAttribute('aria-selected'), 'true');
  assert.equal(sidebar.activeName, 'B');
  assert.equal(b.scrollIntoViewCalls, 0);
  // Exactly one tab stop: the old anchor is demoted as the new one is promoted.
  assert.equal(a.tabIndex, -1);
  assert.equal(b.tabIndex, 0);
});

test('setEffects re-marks the active effect on its rebuilt button', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  sidebar.setActive('B');

  sidebar.setEffects(['A', 'B', 'C'], {}); // fresh nodes, same active name
  const b = sidebar.buttons.get('B');

  assert.ok(b.classList.contains('active'), 'the rebuilt button carries the active class');
  assert.equal(b.getAttribute('aria-selected'), 'true');
  // The roving tab stop follows the active effect, not the first option.
  assert.equal(sidebar.tabbableBtn, b);
  assert.equal(b.tabIndex, 0);
  assert.equal(sidebar.buttons.get('A').tabIndex, -1);
});

test('setEffects returns focus to the rebuilt button of the focused option', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  document.activeElement = sidebar.buttons.get('B');

  sidebar.setEffects(['A', 'B', 'C'], {}); // fresh nodes, same names

  assert.equal(sidebar.buttons.get('B').focusCalls, 1);
  assert.equal(sidebar.buttons.get('A').focusCalls, 0, 'focus lands on one option');
});

test('setEffects falls back to the tab stop when the focused option is gone', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  sidebar.setActive('A');
  document.activeElement = sidebar.buttons.get('B');

  sidebar.setEffects(['A', 'C'], {}); // B left the roster

  assert.equal(sidebar.tabbableBtn, sidebar.buttons.get('A'));
  assert.equal(sidebar.tabbableBtn.focusCalls, 1, 'focus stays inside the list');
});

test('setEffects leaves focus alone when it was outside the list', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  const elsewhere = fakeElement('input');
  document.activeElement = elsewhere;

  sidebar.setEffects(['A', 'B'], {});

  assert.equal(elsewhere.focusCalls, 0);
  assert.equal(sidebar.buttons.size, 2);
  for (const btn of sidebar.buttons.values()) {
    assert.equal(btn.focusCalls, 0, 'a rebuild must not pull focus into the list');
  }
});

test('setActive keeps the current selection when the name is off-list', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  sidebar.setActive('A');
  const a = sidebar.buttons.get('A');

  sidebar.setActive('ZZZ'); // no such button

  assert.equal(sidebar.activeName, 'A', 'activeName is not stripped by an off-list name');
  assert.ok(a.classList.contains('active'), 'the active button stays selected');
  assert.equal(a.getAttribute('aria-selected'), 'true');
});

test('updateScrollArrows reflects scroll geometry', () => {
  const { sidebar } = makeSidebar();
  // No overflow: neither arrow visible.
  sidebar.listEl.scrollLeft = 0;
  sidebar.listEl.scrollWidth = 100;
  sidebar.listEl.clientWidth = 100;
  sidebar.updateScrollArrows();
  assert.ok(!sidebar.arrowLeft.classList.contains('visible'));
  assert.ok(!sidebar.arrowRight.classList.contains('visible'));
  // Overflow, scrolled to start: only the right arrow shows.
  sidebar.listEl.scrollWidth = 400;
  sidebar.updateScrollArrows();
  assert.ok(!sidebar.arrowLeft.classList.contains('visible'));
  assert.ok(sidebar.arrowRight.classList.contains('visible'));
  // Scrolled to the end: only the left arrow shows.
  sidebar.listEl.scrollLeft = 300;
  sidebar.updateScrollArrows();
  assert.ok(sidebar.arrowLeft.classList.contains('visible'));
  assert.ok(!sidebar.arrowRight.classList.contains('visible'));
});

test('a roster change and a scroll refresh the scroll arrows on the next frame', () => {
  const { sidebar } = makeSidebar();
  const visible = (arrow) => arrow.classList.contains('visible');
  sidebar.listEl.scrollWidth = 400;
  sidebar.listEl.clientWidth = 100;
  sidebar.setEffects(['A', 'B'], {});
  flushFrames();
  assert.equal(visible(sidebar.arrowLeft), false);
  assert.equal(visible(sidebar.arrowRight), true);

  sidebar.listEl.scrollLeft = 300;
  sidebar.listEl.dispatch('scroll');
  flushFrames();
  assert.equal(visible(sidebar.arrowLeft), true);
  assert.equal(visible(sidebar.arrowRight), false);
});

test('sort controls expose the current order in their accessible name and announce a re-sort', () => {
  const { sidebar } = makeSidebar();
  const glyph = (btn) => btn.querySelector('.sort-glyph');

  // Only the active control carries a direction; the inactive one has none yet.
  assert.equal(sidebar.nameBtn.getAttribute('aria-label'), 'Sort by name, ascending');
  assert.equal(sidebar.sizeBtn.getAttribute('aria-label'), 'Sort by size');
  // The direction arrow is presentational; the name carries the direction.
  assert.equal(glyph(sidebar.nameBtn).getAttribute('aria-hidden'), 'true');
  const ascending = glyph(sidebar.nameBtn).textContent;
  assert.ok(ascending);
  assert.equal(sidebar.nameBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(sidebar.sizeBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(sidebar.listEl.getAttribute('aria-label'), 'Effects, sorted by name ascending');

  sidebar.sortBy('size', 'desc');

  assert.equal(sidebar.nameBtn.getAttribute('aria-label'), 'Sort by name');
  assert.equal(sidebar.sizeBtn.getAttribute('aria-label'), 'Sort by size, descending');
  assert.equal(sidebar.nameBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(sidebar.sizeBtn.getAttribute('aria-pressed'), 'true');
  const inactive = glyph(sidebar.nameBtn).textContent;
  const descending = glyph(sidebar.sizeBtn).textContent;
  assert.ok(inactive && descending);
  assert.equal(new Set([ascending, descending, inactive]).size, 3,
    'ascending, descending and unsorted each draw their own glyph');
  for (const btn of [sidebar.nameBtn, sidebar.sizeBtn])
    assert.equal(glyph(btn).getAttribute('aria-hidden'), 'true');
  assert.equal(sidebar.listEl.getAttribute('aria-label'), 'Effects, sorted by size descending');
  const status = sidebar.sortStatus;
  assert.equal(status.parentNode, sidebar.sortRow);
  assert.equal(status.getAttribute('role'), 'status');
  assert.ok(status.classList.contains('visually-hidden'));
  assert.equal(status.textContent, 'Effects, sorted by size descending');
});

test('dispose detaches every listener/observer and clears refs', () => {
  const { sidebar, container } = makeSidebar();
  sidebar.setEffects(['A', 'B'], { A: 1024 });
  const listEl = sidebar.listEl;
  const btnA = sidebar.buttons.get('A');
  const observer = observers[0];
  const raf = sidebar.scrollArrowsRaf;

  sidebar.dispose();

  // Listeners drained, observer disconnected and reference dropped.
  assert.equal(listEl.listeners.length, 0);
  assert.ok(observer.disconnected);
  assert.equal(sidebar.resizeObs, null);
  assert.equal(sidebar.tabbableBtn, null);
  assert.equal(sidebar.scrolledBtn, null);
  assert.equal(sidebar.scrollArrowsRaf, 0);
  // The pending scroll-arrow rAF is cancelled.
  assert.ok(cancelledRaf.includes(raf));
  // Button click closures nulled, roster map emptied.
  assert.equal(btnA.onclick, null);
  assert.equal(sidebar.buttons.size, 0);
  assert.equal(sidebar.nameBtn.onclick, null);
  assert.equal(sidebar.sizeBtn.onclick, null);
  // Every node the constructor appended is detached from the container.
  assert.equal(container.children.length, 0);
  assert.equal(sidebar.heading.parentNode, null);
  assert.equal(sidebar.listEl.parentNode, null);
  assert.equal(sidebar.arrowRight.parentNode, null);
});

test('active effect scrolls the list horizontally and the container vertically', () => {
  const { sidebar, container } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  sidebar.listEl.offsetWidth = 100;
  sidebar.listEl.offsetHeight = 200;
  container.offsetWidth = 120;
  container.offsetHeight = 80;
  const b = sidebar.buttons.get('B');
  b.offsetLeft = 150;
  b.offsetTop = 90;
  b.offsetWidth = 20;
  b.offsetHeight = 20;
  sidebar.setActive('B');
  assert.equal(sidebar.listEl.scrollLeft, 70);
  assert.equal(sidebar.listEl.scrollTop, 0);
  assert.equal(container.scrollTop, 30);
  assert.equal(b.scrollIntoViewCalls, 0);

  sidebar.arrowLeft.offsetWidth = 24;
  sidebar.arrowRight.offsetWidth = 24;
  const a = sidebar.buttons.get('A');
  a.offsetLeft = 10;
  a.offsetWidth = 20;
  sidebar.setActive('A');
  assert.equal(sidebar.listEl.scrollLeft, 56);
  b.offsetLeft = 80;
  sidebar.setActive('B');
  assert.equal(sidebar.listEl.scrollLeft, 80);
});

test('canonical buttons retain display-keyed size and preset metadata', () => {
  const { sidebar } = makeSidebar();
  sidebar.setEffects(['comets'], {Comets: 2048}, {Comets: 12});
  const button = sidebar.buttons.get('comets');
  assert.equal(button.dataset.effect, 'comets');
  assert.equal(button.children[0].textContent, 'Comets (12)');
  assert.match(button.getAttribute('aria-label'), /^Comets, 12 presets/);
  assert.equal(sidebar.items[0].size, 2048);
});

test('the effect list leaves browser chords unhandled', () => {
  const { sidebar, selected } = makeSidebar();
  sidebar.setEffects(['A', 'B'], {});
  document.activeElement = sidebar.buttons.get('A');
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
    for (const key of ['ArrowLeft', 'Enter', ' ']) {
      const event = sidebar.listEl.dispatch('keydown', {key, [modifier]: true});
      assert.equal(event.defaultPrevented, false);
    }
  }
  assert.deepEqual(selected, []);
});


test('setEffects omits unavailable preset counts', () => {
  const {sidebar} = makeSidebar();
  for (const counts of [null, undefined]) {
    sidebar.setEffects(['A'], {}, counts);
    const button = sidebar.buttons.get('A');
    assert.equal(button.querySelector('.effect-name').textContent, 'A');
    assert.equal(button.getAttribute('aria-label'), 'A');
  }
  sidebar.dispose();
});
