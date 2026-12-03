/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * Width at or below which the mobile layout applies: the viewport for page
 * layout, the canvas container for the renderer. CSS media queries cannot read
 * it, so the styles/index.css breakpoints repeat it.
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
