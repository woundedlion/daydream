/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {createFrameScheduler} from '../../shared/page_lifecycle.js';

export const DRAG_SLOP_PX = 5;
const MAX_DRAG_FRAME_MS = 50;
const MIN_SCROLL_STEP = 160;
const WHEEL_LINE_PX = 16;
const SCROLL_STEP_RATIO = 0.75;

/**
 * @param {number} speed Scroll speed in pixels per second.
 * @param {(distance: number) => boolean} scroll Move the viewport and report whether it scrolled.
 * @returns {(() => void) & {cancel: () => void}} Frame scheduler for a drag.
 */
export function createDragScroll(speed, scroll) {
  /** @type {number|null} */
  let previous = null;
  let remainder = 0;
  const frame = createFrameScheduler(() => {
    const now = performance.now();
    const elapsed = Math.min(now - (previous ?? now), MAX_DRAG_FRAME_MS);
    const pixels = elapsed * speed / 1000 + remainder;
    const distance = Math.floor(pixels);
    if (distance && !scroll(distance)) {
      previous = null;
      remainder = 0;
      return;
    }
    previous = now;
    remainder = pixels - distance;
    frame();
  });
  const schedule = () => {
    previous ??= performance.now();
    frame();
  };
  schedule.cancel = () => {
    frame.cancel();
    previous = null;
    remainder = 0;
  };
  return schedule;
}

/** @param {import('./chain_row_controls.js').ElementFactory} el */
export function createChainViewport(el) {
  /** @param {HTMLElement} viewport @param {number} direction */
  const scrollPipeline = (viewport, direction) => {
    const distance = Math.max(MIN_SCROLL_STEP,
      Number(viewport.clientHeight ?? 0) * SCROLL_STEP_RATIO);
    viewport.scrollTop = Math.max(0,
      Number(viewport.scrollTop ?? 0) + direction * distance);
  };

  /** @param {HTMLElement} viewport @param {number} direction @returns {HTMLButtonElement} */
  const scrollButton = (viewport, direction) => {
    const button = el('button', 'chain-scroll-button');
    button.type = 'button';
    button.setAttribute('aria-label', direction < 0
      ? 'Scroll shader chain up' : 'Scroll shader chain down');
    const icon = el('span', direction < 0
      ? 'chain-scroll-icon chain-scroll-icon--up' : 'chain-scroll-icon');
    icon.setAttribute('aria-hidden', 'true');
    button.appendChild(icon);
    button.addEventListener('click', () => scrollPipeline(viewport, direction));
    return button;
  };
  /** @param {HTMLElement} viewport @param {() => void} closePalette */
  function wireViewport(viewport, closePalette) {
    viewport.addEventListener('wheel', (event) => {
      if (event.ctrlKey) return;
      if ((/** @type {Element|null} */ (event.target))?.closest?.('.chain-palette')) return;
      const delta = event.deltaY;
      if (delta === 0) return;
      const height = Number(viewport.clientHeight ?? 0);
      const overflow = Number(viewport.scrollHeight ?? 0) - height;
      if (overflow <= 0) return;
      // deltaMode counts pixels, lines or pages.
      const scale = event.deltaMode === 1 ? WHEEL_LINE_PX
        : event.deltaMode === 2 ? Math.max(MIN_SCROLL_STEP, height) : 1;
      const current = Number(viewport.scrollTop ?? 0);
      const next = Math.min(overflow, Math.max(0, current + delta * scale));
      if (delta > 0 ? next <= current : next >= current) return;
      viewport.scrollTop = next;
      if (viewport.scrollTop === current) return;
      closePalette();
      event.preventDefault();
    }, { passive: false });
    viewport.addEventListener('keydown', (event) => {
      if (event.target !== viewport
        || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      scrollPipeline(viewport, event.key === 'ArrowUp' ? -1 : 1);
    });
  }
  return {scrollButton, wireViewport};
}
