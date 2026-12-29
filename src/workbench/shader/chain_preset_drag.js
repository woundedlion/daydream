/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {createPointerDrag} from '../../shared/pointer_drag.js';
import {createDragScroll, DRAG_SLOP_PX} from './chain_viewport.js';

const DRAG_SCROLL_EDGE_PX = 20;
const ROW_TOLERANCE_PX = 3;
const DRAG_SCROLL_PX_PER_SECOND = 540;

/**
 * @param {Document} doc
 * @param {HTMLElement} track
 * @param {(id: string, index: number) => void} move
 */
export function presetDrag(doc, track, move) {
  const win = doc.defaultView;
  /** @type {(() => void)|undefined} */
  let cancel;

  /** @param {HTMLButtonElement} button @param {string} id @param {number} index */
  function attach(button, id, index) {
    let x = 0, y = 0, dx = 0, dy = 0;
    let moved = false;
    /** @type {HTMLElement|null} */
    let ghost = null;
    /** @type {Element|undefined} */
    let marker;
    const tile = button.parentElement;

    function place() {
      marker?.classList.remove('preset-before', 'preset-after');
      const bounds = track.getBoundingClientRect();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return -1;
      const tiles = Array.from(track.children);
      const before = tiles.findIndex((item) => {
        const box = item.getBoundingClientRect();
        return y < box.top - ROW_TOLERANCE_PX
          || (y <= box.bottom + ROW_TOLERANCE_PX && x < box.left + box.width / 2);
      });
      const gap = before < 0 ? tiles.length : before;
      const target = gap > index ? gap - 1 : gap;
      if (target === index) return -1;
      marker = tiles[gap] ?? tiles.at(-1);
      marker?.classList.add(before < 0 ? 'preset-after' : 'preset-before');
      return target;
    }

    const scroll = createDragScroll(DRAG_SCROLL_PX_PER_SECOND, (distance) => {
      if (!ghost) return false;
      const box = track.getBoundingClientRect();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return false;
      const top = track.scrollTop;
      track.scrollTop += y < box.top + DRAG_SCROLL_EDGE_PX ? -distance
        : y > box.bottom - DRAG_SCROLL_EDGE_PX ? distance : 0;
      if (top === track.scrollTop) return false;
      place();
      return true;
    });

    /** @param {KeyboardEvent} event */
    function escape(event) {
      if (event.key === 'Escape') drag.stop();
    }

    function clear() {
      marker?.classList.remove('preset-before', 'preset-after');
      marker = undefined;
      tile?.classList.remove('preset-moving');
      ghost?.remove();
      ghost = null;
      scroll.cancel();
      doc.removeEventListener('keydown', escape, true);
      win?.removeEventListener('blur', drag.stop);
      cancel = undefined;
    }

    const drag = createPointerDrag({
      element: button,
      onStart(event) {
        moved = false;
        if (cancel || track.children.length < 2) return false;
        if (event.pointerType === 'touch' && event.target === button) return false;
        button.focus({preventScroll: true});
        const box = button.getBoundingClientRect();
        x = event.clientX;
        y = event.clientY;
        dx = x - box.left;
        dy = y - box.top;
        cancel = drag.stop;
        doc.addEventListener('keydown', escape, true);
        win?.addEventListener('blur', drag.stop);
        return true;
      },
      onMove(event) {
        if (!ghost) {
          if (Math.hypot(event.clientX - x, event.clientY - y) < DRAG_SLOP_PX) return;
          moved = true;
          ghost = doc.createElement('div');
          ghost.className = 'preset-drag-preview';
          ghost.textContent = button.textContent;
          ghost.setAttribute('aria-hidden', 'true');
          doc.body.appendChild(ghost);
          tile?.classList.add('preset-moving');
        }
        x = event.clientX;
        y = event.clientY;
        ghost.style.left = (x - dx) + 'px';
        ghost.style.top = (y - dy) + 'px';
        place();
        scroll();
      },
      onEnd(event) {
        let target = -1;
        if (event && ghost) {
          x = event.clientX;
          y = event.clientY;
          target = place();
        }
        clear();
        if (target >= 0) move(id, target);
      },
      onCancel: clear,
    });
    button.addEventListener('click', (event) => {
      if (moved && event.detail) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      moved = false;
    }, true);
  }

  return {attach, cancel: () => cancel?.()};
}
