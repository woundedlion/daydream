/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * Defers a blur action that would detach a pressed control before its click.
 * @param {Document} doc
 */
export function createPointerDeferral(doc) {
  /** @type {number|null} */
  let held = null;
  /** @type {(() => void)|null} */
  let pending = null;

  /** @param {() => void} action */
  function run(action) {
    if (held !== null) {
      pending = action;
      return;
    }
    pending = null;
    action();
  }

  function detach() {
    doc.removeEventListener('pointerup', release, true);
    doc.removeEventListener('pointercancel', release, true);
    held = null;
  }

  /** @param {PointerEvent} event */
  function release(event) {
    if (event.pointerId !== held) return;
    detach();
    if (pending) setTimeout(() => {
      if (pending) run(pending);
    }, 0);
  }

  /** @param {PointerEvent} event */
  function pointerDown(event) {
    if (!event.isPrimary || held !== null) return;
    held = event.pointerId;
    doc.addEventListener('pointerup', release, true);
    doc.addEventListener('pointercancel', release, true);
  }

  return {
    pointerDown,
    run,
    destroy() {
      if (held !== null) detach();
      pending = null;
    },
  };
}
