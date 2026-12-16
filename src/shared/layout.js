/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * Mobile layout applies at or below this width. Page layout uses the viewport.
 * The renderer uses the canvas container width, or the window width when the
 * PiP is on the right.
 */
export const MOBILE_BREAKPOINT_PX = 900;
export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT_PX}px)`;

/**
 * Caps a WebGL renderer's device-pixel ratio at CSS resolution.
 *
 * @param {number} ratio - The display's devicePixelRatio.
 * @returns {number} The ratio to hand setPixelRatio, never above 1.
 */
export function capPixelRatio(ratio) {
  return Math.min(ratio, 1);
}
