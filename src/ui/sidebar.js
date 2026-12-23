/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { effectDisplayName } from "../effects/effect_identity.js";
import {
  balancedColumnRows,
  sortItems,
  navTargetIndex,
  typeaheadIndex,
  scrollArrowState,
} from "./sidebar_logic.js";
import { formatKB } from "../shared/kb_format.js";

/** Keystroke gap after which typeahead starts a new query. */
export const TYPEAHEAD_RESET_MS = 500;

/**
 * Options per column in the option list: the row count of a column-flow grid
 * (the mobile layout), else 1 for the desktop single column.
 * @param {HTMLElement} listEl - The option list element.
 * @returns {number} Index distance between an option and its horizontal neighbour.
 */
function columnStride(listEl) {
  const style = listEl?.ownerDocument?.defaultView?.getComputedStyle?.(listEl);
  if (!style || !String(style.gridAutoFlow ?? '').includes('column')) return 1;
  const rows = String(style.gridTemplateRows ?? '').trim();
  if (!rows || rows === 'none') return 1;
  return rows.split(/\s+/).length;
}

/**
 * Self-contained sidebar managing the effect list, sort controls, and keyboard navigation.
 * sortBy() reorders the existing button nodes; setEffects() rebuilds every button.
 */
export class EffectSidebar {
  /**
   * Construct the sidebar: build the heading, sort controls, option list, and
   * scroll arrows, then attach them to the container along with the keyboard,
   * scroll, and resize listeners.
   * @param {HTMLElement} container - The sidebar DOM element this instance owns.
   * @param {Function} onSelect - Callback invoked with the selected effect name (string).
   */
  constructor(container, onSelect) {
    this.container = container;
    this.doc = container.ownerDocument;
    this.win = this.doc?.defaultView ?? globalThis;
    this.onSelect = onSelect;
    /** @type {Map<string, HTMLButtonElement>} */
    this.buttons = new Map();
    /** @type {HTMLElement[]} Buttons in the order they are laid out. */
    this.orderedButtons = [];
    /** @type {Array<{name: string, size: number, label?: string}>} */
    this.items = [];
    /** @type {number|null} Measured lazily; see onKeyDown. */
    this.gridStride = null;
    this.typeaheadQuery = '';
    this.typeaheadAt = 0;
    /** @type {string|null} */
    this.activeName = null;
    /** @type {{key: 'name'|'size', dir: 'asc'|'desc'}} */
    this.sort = { key: 'name', dir: 'asc' };

    this.heading = this.doc.createElement('h2');
    this.heading.textContent = 'Effects';
    this.heading.className = 'effect-sidebar-heading';

    this.sortRow = this.doc.createElement('div');
    this.sortRow.className = 'sort-controls';
    this.sortStatus = this.doc.createElement('span');
    this.sortStatus.setAttribute('role', 'status');
    this.sortStatus.className = 'visually-hidden';
    this.sortRow.appendChild(this.sortStatus);

    this.nameBtn = this.createSortBtn('name', 'Name');
    this.sizeBtn = this.createSortBtn('size', 'Size');
    this.sortRow.appendChild(this.nameBtn);
    this.sortRow.appendChild(this.sizeBtn);

    // Roving tabindex: exactly one option carries tabindex=0 (see setRovingTabbable).
    this.listEl = this.doc.createElement('div');
    this.listEl.setAttribute('role', 'listbox');
    this.listEl.setAttribute('aria-label', this.listLabel());
    this.listEl.className = 'effect-list';
    /** @type {HTMLElement|null} Option currently holding tabindex=0. */
    this.tabbableBtn = null;
    /** @type {HTMLElement|null} Option setActive last scrolled into view. */
    this.scrolledBtn = null;
    this.scrollArrowsRaf = 0;
    this.onKeyDownBound = (/** @type {KeyboardEvent} */ e) => this.onKeyDown(e);
    this.onScrollBound = () => this.scheduleScrollArrows();
    this.onResizeBound = () => {
      this.gridStride = null;
      this.scheduleScrollArrows();
    };
    this.listEl.addEventListener('keydown', this.onKeyDownBound);

    // Decorative scroll-arrow glyphs — hidden from assistive tech.
    this.arrowLeft = this.doc.createElement('div');
    this.arrowLeft.className = 'scroll-arrow scroll-arrow-left';
    this.arrowLeft.textContent = '\u2039';
    this.arrowLeft.setAttribute('aria-hidden', 'true');

    this.arrowRight = this.doc.createElement('div');
    this.arrowRight.className = 'scroll-arrow scroll-arrow-right';
    this.arrowRight.textContent = '\u203A';
    this.arrowRight.setAttribute('aria-hidden', 'true');

    this.listEl.addEventListener('scroll', this.onScrollBound, { passive: true });
    /** @type {ResizeObserver|null} */
    this.resizeObs = this.win.ResizeObserver
      ? new this.win.ResizeObserver(this.onResizeBound) : null;
    this.resizeObs?.observe(this.listEl);

    this.container.appendChild(this.heading);
    this.container.appendChild(this.sortRow);
    this.container.appendChild(this.listEl);
    this.container.appendChild(this.arrowLeft);
    this.container.appendChild(this.arrowRight);
  }

  /**
   * Release everything this sidebar owns and detach what it appended: the
   * ResizeObserver, the keydown/scroll listeners, every button's click closure,
   * and the nodes added to the container, leaving the container reusable.
   */
  dispose() {
    this.win.cancelAnimationFrame(this.scrollArrowsRaf);
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.listEl.removeEventListener('keydown', this.onKeyDownBound);
    this.listEl.removeEventListener('scroll', this.onScrollBound);
    for (const btn of this.buttons.values()) btn.onclick = null;
    this.buttons.clear();
    this.orderedButtons = [];
    this.tabbableBtn = null;
    this.scrolledBtn = null;
    this.scrollArrowsRaf = 0;
    this.nameBtn.onclick = null;
    this.sizeBtn.onclick = null;
    this.listEl.innerHTML = '';
    this.heading.remove();
    this.sortRow.remove();
    this.listEl.remove();
    this.arrowLeft.remove();
    this.arrowRight.remove();
  }

  /**
   * Rebuild one option button per effect name with its metadata, then
   * apply the current sort order, active highlight, and roving tabindex anchor,
   * restoring keyboard focus when it was inside the list.
   * @param {Array<string>} names - Effect names, one button per name.
   * @param {Record<string, number>|null} [effectSizes] - Map of effect name to size in bytes; missing or absent entries are treated as 0.
   * @param {Record<string, number>|null} [presetCounts] - Map of effect name to
   *   authored preset count; absent maps omit counts, and supplied entries have a minimum of 1.
   */
  setEffects(names, effectSizes, presetCounts) {
    const focused = /** @type {HTMLElement|null} */ (this.doc.activeElement);
    const refocusName = focused && this.listEl.contains(focused)
      ? (focused.dataset?.effect ?? '') : null;

    this.buttons.clear();
    this.listEl.innerHTML = '';
    this.items = [];
    this.listEl.style.gridTemplateRows =
      `repeat(${balancedColumnRows(names.length)}, auto)`;
    this.gridStride = null;
    this.typeaheadQuery = '';

    names.forEach(name => {
      const label = effectDisplayName(name);
      const size = effectSizes ? (effectSizes[label] || effectSizes[name] || 0) : 0;
      const presetCount = presetCounts == null ? null
        : Math.max(1, presetCounts[label] || presetCounts[name] || 0);
      this.items.push({ name, size, label });

      const btn = this.doc.createElement('button');
      btn.type = 'button';
      btn.className = 'effect-button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      btn.tabIndex = -1; // roving tabindex
      btn.dataset.effect = name;
      btn.setAttribute('aria-label', label + (presetCount === null ? '' : `, ${presetCount} preset${presetCount === 1 ? '' : 's'}`)
        + (size > 0 ? `, object size ${formatKB(size)} KiB` : ''));

      const nameSpan = this.doc.createElement('span');
      nameSpan.className = 'effect-name';
      nameSpan.textContent = label + (presetCount === null ? '' : ` (${presetCount})`);
      nameSpan.dataset.label = nameSpan.textContent;
      btn.appendChild(nameSpan);

      if (size > 0) {
        const sizeSpan = this.doc.createElement('span');
        sizeSpan.className = 'effect-size';
        sizeSpan.textContent = `${formatKB(size)} KiB`;
        btn.appendChild(sizeSpan);
      }

      btn.onclick = () => { this.setRovingTabbable(btn); this.onSelect(name); };
      this.buttons.set(name, btn);
    });

    this.applySortOrder();
    this.updateActiveClass();
    this.tabbableBtn = null;
    this.scrolledBtn = null;
    this.setRovingTabbable(
      this.activeButton() || this.orderedButtons[0]
    );
    if (refocusName !== null) {
      (this.buttons.get(refocusName) || this.tabbableBtn)?.focus();
    }
    // Defer until the grid has laid out before measuring scroll extents.
    this.scheduleScrollArrows();
  }

  /**
   * Mark `name` as the active effect, toggling the .active class and
   * aria-selected on only the previous and new buttons, moving the roving
   * tabindex, and scrolling a newly-active option into view: horizontally
   * within the list, vertically within the container.
   * @param {string} name - Name of the effect to mark active.
   */
  setActive(name) {
    const newBtn = this.buttons.get(name);
    if (!newBtn) return;

    const oldBtn = this.activeButton();
    if (oldBtn) {
      oldBtn.classList.remove('active');
      oldBtn.setAttribute('aria-selected', 'false');
    }

    this.activeName = name;
    newBtn.classList.add('active');
    newBtn.setAttribute('aria-selected', 'true');
    this.setRovingTabbable(newBtn);
    if (newBtn !== this.scrolledBtn) {
      this.scrolledBtn = newBtn;
      const button = newBtn.getBoundingClientRect();
      const list = this.listEl.getBoundingClientRect();
      const left = list.left + this.arrowLeft.offsetWidth;
      const right = list.right - this.arrowRight.offsetWidth;
      if (button.left < left) this.listEl.scrollLeft += button.left - left;
      else if (button.right > right) this.listEl.scrollLeft += button.right - right;
      const pane = this.container.getBoundingClientRect();
      if (button.top < pane.top) this.container.scrollTop += button.top - pane.top;
      else if (button.bottom > pane.bottom) this.container.scrollTop += button.bottom - pane.bottom;
    }
  }

  /**
   * Set the sort key and direction, reorder the option buttons, and refresh the
   * sort-control UI.
   * @param {'name'|'size'} key - Sort key.
   * @param {'asc'|'desc'} dir - Sort direction.
   */
  sortBy(key, dir) {
    // Moving a node is a remove plus an insert, which drops focus to <body>
    // even though the option itself survives. Hold the focused option and hand
    // it back afterwards; a sort driven from a sort control leaves focus there.
    const focused = /** @type {HTMLElement|null} */ (this.doc.activeElement);
    const refocus = focused && this.listEl.contains(focused) ? focused : null;
    this.sort = { key, dir };
    this.applySortOrder();
    this.updateSortBtnUI();
    refocus?.focus();
    this.sortStatus.textContent = this.listLabel();
  }

  // ---- Internal ----

  /**
   * Glyph for a sort button: the directional arrow when this key is the active
   * sort, else the neutral both-ways glyph.
   * @param {string} key - Sort key this button controls ('name' or 'size').
   * @returns {string} '▲' / '▼' if active, otherwise '⇅'.
   */
  sortGlyph(key) {
    if (this.sort.key !== key) return '⇅';
    return this.sort.dir === 'asc' ? '▲' : '▼';
  }

  /**
   * Spoken form of the current sort direction.
   * @returns {string} 'ascending' or 'descending'.
   */
  dirWord() {
    return this.sort.dir === 'asc' ? 'ascending' : 'descending';
  }

  /**
   * Accessible name for the option list, naming the order it is currently in.
   * @returns {string} e.g. 'Effects, sorted by name ascending'.
   */
  listLabel() {
    return `Effects, sorted by ${this.sort.key} ${this.dirWord()}`;
  }

  /**
   * Build a sort-control button for `key` labelled `label`. Clicking toggles
   * direction when this key is already active, else activates it (size defaults
   * to descending, others to ascending).
   * @param {'name'|'size'} key - Sort key this button controls.
   * @param {string} label - Human-readable button label.
   * @returns {HTMLElement} The created sort-control button.
   */
  createSortBtn(key, label) {
    const btn = this.doc.createElement('button');
    btn.type = 'button';
    btn.dataset.sortLabel = label.toLowerCase();

    const labelSpan = this.doc.createElement('span');
    labelSpan.textContent = label;
    btn.appendChild(labelSpan);

    const glyphSpan = this.doc.createElement('span');
    glyphSpan.className = 'sort-glyph';
    glyphSpan.setAttribute('aria-hidden', 'true');
    btn.appendChild(glyphSpan);

    this.syncSortBtn(btn, key);
    btn.onclick = () => {
      if (this.sort.key === key) {
        this.sortBy(key, this.sort.dir === 'asc' ? 'desc' : 'asc');
      } else {
        this.sortBy(key, key === 'size' ? 'desc' : 'asc');
      }
    };
    return btn;
  }

  /**
   * Apply this.sort to one sort control: active class, pressed state, the
   * presentational direction glyph, and the accessible name.
   * @param {HTMLElement} btn - Sort-control button to sync.
   * @param {'name'|'size'} key - Sort key this button controls.
   */
  syncSortBtn(btn, key) {
    const active = this.sort.key === key;
    btn.className = 'sort-btn' + (active ? ' active' : '');
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    const glyph = btn.querySelector('.sort-glyph');
    if (glyph) glyph.textContent = this.sortGlyph(key);
    const name = `Sort by ${btn.dataset.sortLabel}`;
    btn.setAttribute('aria-label', active ? `${name}, ${this.dirWord()}` : name);
  }

  /** Sync the sort buttons and the list's announced order to this.sort. */
  updateSortBtnUI() {
    this.syncSortBtn(this.nameBtn, 'name');
    this.syncSortBtn(this.sizeBtn, 'size');
    this.listEl.setAttribute('aria-label', this.listLabel());
  }

  /**
   * Reorder the existing button DOM nodes to match the current sort key and
   * direction. Moved nodes keep their click handlers but lose focus.
   */
  applySortOrder() {
    const sorted = sortItems(this.items, this.sort.key, this.sort.dir);

    this.orderedButtons = [];
    sorted.forEach(({ name }) => {
      const btn = this.buttons.get(name);
      if (!btn) return;
      this.listEl.appendChild(btn);
      this.orderedButtons.push(btn);
    });
  }

  /** Mark the currently active effect's button as selected after a rebuild. */
  updateActiveClass() {
    if (!this.activeName) return;
    const btn = this.activeButton();
    if (btn) {
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
    }
  }

  /**
   * The active effect's option button.
   * @returns {HTMLButtonElement|undefined} The button, or undefined when no
   *   effect is active or the active one is off the roster.
   */
  activeButton() {
    return this.activeName === null ? undefined : this.buttons.get(this.activeName);
  }

  /**
   * Roving tabindex: make `btn` the list's sole tab stop (tabindex=0), demoting
   * the previous anchor to -1. A null/undefined target leaves the list with no
   * tab stop (e.g. an empty list).
   * @param {HTMLElement|null} [btn] - Button to promote to the tab stop, or falsy for none.
   */
  setRovingTabbable(btn) {
    if (this.tabbableBtn && this.tabbableBtn !== btn) {
      this.tabbableBtn.tabIndex = -1;
    }
    if (btn) btn.tabIndex = 0;
    this.tabbableBtn = btn || null;
  }

  /**
   * Keyboard navigation handler: arrow keys move focus between options (wrapping
   * at the ends and updating the roving tabindex), printable prefixes find
   * effect names, and Enter/Space activates an option. Up/Down step one option;
   * Left/Right step one column, also one option in a single-column list.
   * @param {KeyboardEvent} e - The keydown event from the list element.
   */
  onKeyDown(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const btns = this.orderedButtons;
    if (!btns.length) return;

    const focused = /** @type {HTMLElement|null} */ (this.doc.activeElement);
    const idx = focused ? btns.indexOf(focused) : -1;
    const now = e.timeStamp;
    if (now - this.typeaheadAt > TYPEAHEAD_RESET_MS) this.typeaheadQuery = '';

    this.gridStride ??= columnStride(this.listEl);
    const target = navTargetIndex(idx, btns.length, e.key, this.gridStride);
    if (target !== -1) {
      this.typeaheadQuery = '';
      e.preventDefault();
      this.setRovingTabbable(btns[target]);
      btns[target].focus();
    } else if (e.key === 'Enter' || (e.key === ' ' && !this.typeaheadQuery)) {
      this.typeaheadQuery = '';
      e.preventDefault();
      if (focused && focused.dataset.effect) {
        this.setRovingTabbable(focused);
        this.onSelect(focused.dataset.effect);
      }
    } else if (e.key.length === 1) {
      e.preventDefault();
      const key = e.key.toLowerCase();
      this.typeaheadQuery = this.typeaheadQuery === key ? key : this.typeaheadQuery + key;
      this.typeaheadAt = now;
      const labels = btns.map(button => effectDisplayName(button.dataset.effect ?? ''));
      const match = typeaheadIndex(labels, this.typeaheadQuery,
        this.typeaheadQuery.length === 1 ? idx + 1 : idx);
      if (match !== -1) {
        this.setRovingTabbable(btns[match]);
        btns[match].focus();
      }
    }
  }

  /**
   * Queue a scroll-arrow refresh on the next frame, replacing any pending one.
   * Scroll and resize bursts then force layout once per frame instead of per event.
   */
  scheduleScrollArrows() {
    this.win.cancelAnimationFrame(this.scrollArrowsRaf);
    this.scrollArrowsRaf = this.win.requestAnimationFrame(() => {
      this.scrollArrowsRaf = 0;
      this.updateScrollArrows();
    });
  }

  /** Show/hide scroll arrows based on current scroll position. */
  updateScrollArrows() {
    const el = this.listEl;
    const { left, right } = scrollArrowState(el.scrollLeft, el.scrollWidth, el.clientWidth);
    this.arrowLeft.classList.toggle('visible', left);
    this.arrowRight.classList.toggle('visible', right);
  }
}
