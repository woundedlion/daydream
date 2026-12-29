/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** @template T @typedef {import('./palette_controls/model.js').DeepReadonly<T>} DeepReadonly */
/** @typedef {import('./palette_controls/model.js').PaletteAxis} PaletteAxis */
/** @typedef {import('./palette_controls/model.js').PaletteChromaAxis} PaletteChromaAxis */
/** @typedef {import('./palette_controls/model.js').PaletteHue} PaletteHue */
/** @typedef {import('./palette_controls/model.js').PaletteRecipe} PaletteRecipe */
/** @typedef {import('./palette_controls/view.js').PaletteViewport} PaletteViewport */
/** @typedef {import('./palette_controls/recipe.js').PaletteControlReadings} PaletteControlReadings */

export { clampUnit, wrapTurns, signedTurnDelta, equivalentTurnNear, axisEndpoints, axisFromEndpoints } from './palette_controls/math.js';
export { paletteTabFromSearch, paletteTabUrl, tablistKeyTarget, createPaletteViewport, clampRecipeWindow, zoomRecipeWindow, MIN_WINDOW_SPAN, STRIP_DRAG_THRESHOLD, stripDragIntent, paletteStripView, waveGraphLabel, PALETTE_CONTROL_IDS, PALETTE_AXIS_CONTROLS, axisControlState, lockedGroupMove, recipeStripInterval } from './palette_controls/view.js';
export { PaletteV4 } from './palette_controls/model.js';
export { harmonyBaseFromCustomKeys, hueKeyState, customHueKeyState, customHueSweepRepresentable, customHueTurns, movedHueKeyOffset, defaultPaletteRecipe, paletteEnumOrdinal, loopSweepTurns, paletteRecipeFromControls, applyPaletteControls, paletteEnumName, paletteControlsFromRecipe, paletteRecipeAvailability, PALETTE_RECIPE_PRESETS, controlKeyCount } from './palette_controls/recipe.js';
