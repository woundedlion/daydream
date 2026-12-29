/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/* Palette strip selection, zoom and color-copy interactions. */

import {copyToClipboard as copyToClipboardDefault} from '../../shared/clipboard.js';
import {createStripCopyFeedback} from './strip_copy_feedback.js';
import {createPointerDrag, innerRect} from '../../shared/pointer_drag.js';
import {
  controlKeyCount, MIN_WINDOW_SPAN, paletteStripView, recipeStripInterval, stripDragIntent, zoomRecipeWindow,
} from './palette_controls.js';

const ZOOM_START = 0.4;
const ZOOM_END = 0.6;

/**
 * Binds strip selection, viewport zoom and color-copy feedback.
 * @param {object} options - Strip elements, model and interaction callbacks.
 * @param {HTMLCanvasElement} options.canvas - Interactive color strip.
 * @param {ReturnType<typeof import('./palette_controls.js').createPaletteViewport>} options.viewport - Procedural palette viewport.
 * @param {import('./palette_recipe_model.js').PaletteRecipeModel} options.model - Editable generative palette recipe.
 * @param {() => string} options.getTab - Reads the active palette tab.
 * @param {() => {get: (phase:number) => number[]}|null} options.getPalette - Reads the palette used for color copying.
 * @param {() => {start:number,end:number}} options.visiblePhaseRange - Reads the displayed phase interval.
 * @param {(selection?:{start:number,end:number}|null) => void} options.drawColorStrip - Paints the strip and optional drag selection.
 * @param {() => void} options.redrawForViewport - Redraws after procedural viewport changes.
 * @param {() => void} options.renderRecipeWindow - Refreshes the recipe window controls.
 * @param {() => void} options.scheduleUpdate - Schedules a palette preview update.
 * @param {HTMLElement} options.zoomInButton - Zooms around the strip center.
 * @param {HTMLElement} options.resetZoomButton - Restores the full phase range.
 * @param {HTMLElement} options.paletteRangeHeading - Names the displayed phase interval.
 * @param {{root:HTMLElement,swatch:HTMLElement,status:HTMLElement,hex:HTMLElement}} options.feedback - Color-copy feedback elements.
 * @param {typeof copyToClipboardDefault} [options.copy] - Copies the selected color text.
 * @param {typeof createPointerDrag} [options.createDrag] - Binds pointer selection gestures.
 * @param {{setTimeout:typeof setTimeout, clearTimeout:typeof clearTimeout}} [options.timers] - Schedules and cancels feedback dismissal.
 * @returns {{updateView: () => void, syncZoomButtons: () => void, dispose: () => void}} Strip controls and cleanup.
 */
export function createStripController({canvas: colorStripCanvas, viewport, model, getTab, getPalette,
  visiblePhaseRange, drawColorStrip, redrawForViewport, renderRecipeWindow,
  scheduleUpdate, zoomInButton, resetZoomButton, paletteRangeHeading, feedback, copy: copyToClipboard = copyToClipboardDefault,
  createDrag = createPointerDrag, timers = globalThis}) {
  const {copyPaletteColor, reportCopyFailure, disposeCopy} = createStripCopyFeedback({
    canvas: colorStripCanvas, viewport, getTab, getPalette, feedback, copy: copyToClipboard, timers,
  });
  let isSelectionActive = false;
  let dragStartPosition = 0;
  let dragEndPosition = 0;
  const zoomed = () => paletteStripView(visiblePhaseRange()).zoomed;

  /** @param {number} offset @param {number} span */
  function setRecipeWindow(offset, span) {
    model.setWindow(offset, span);
    renderRecipeWindow();
    scheduleUpdate();
  }

  /** @param {number} start @param {number} end */
  function recipeInterval(start, end) {
    const recipe = model.recipe();
    return recipeStripInterval(start, end, recipe.domain, controlKeyCount(recipe));
  }

  /** @param {number} start @param {number} end */
  function zoomWindow(start, end) {
    if (getTab() === 'procedural') {
      viewport.zoom(start, end);
      redrawForViewport();
      return;
    }
    const interval = recipeInterval(start, end);
    const {offset, span} = zoomRecipeWindow(model.window, interval.start, interval.end);
    setRecipeWindow(offset, span);
  }
  /**
   * The normalized (0-1) X coordinate of a pointer event over the strip.
   * @param {PointerEvent} event - Pointer position.
   * @returns {number} The clamped coordinate, or zero when the strip has no width.
   */
  function getNormalizedX(event) {
    const rect = innerRect(colorStripCanvas);
    const x = event.clientX - rect.left;
    return rect.width > 0 ? Math.max(0, Math.min(1, x / rect.width)) : 0;
  }

  /**
   * Handles the start of a drag or click on the color strip.
   * @param {PointerEvent} event
   * @returns {void}
   */
  function handleDragStart(event) {

    isSelectionActive = true;
    dragStartPosition = getNormalizedX(event);
    dragEndPosition = dragStartPosition;
    colorStripCanvas.style.cursor = 'crosshair';

    drawColorStrip();
  }

  /**
   * Handles pointer movement during a drag.
   * Hides the selection above or below the canvas. Releasing there discards it.
   * @param {PointerEvent} event
   */
  function handleDragMove(event) {
    dragEndPosition = getNormalizedX(event);

    const rect = innerRect(colorStripCanvas);
    const y = event.clientY;
    isSelectionActive = y >= rect.top && y <= rect.top + rect.height;

    drawColorStrip(isSelectionActive
      ? { start: dragStartPosition, end: dragEndPosition }
      : null);
  }

  /**
   * Handles the end of a drag (zoom) or a simple click (copy color).
   * @param {PointerEvent} event
   */
  function handleDragEnd(event) {
    handleDragMove(event);

    const wasSelectionActive = isSelectionActive;

    isSelectionActive = false;
    colorStripCanvas.style.cursor = 'pointer';

    if (!wasSelectionActive) {
      drawColorStrip();
      return;
    }

    const { intent, start, end } = stripDragIntent(
      dragStartPosition, dragEndPosition);

    if (intent === 'copy') {
      drawColorStrip();
      copyPaletteColor(start, event.clientX, event.clientY)
        .catch(reportCopyFailure);
    } else {
      zoomWindow(start, end);
    }
  }

  function handleDragCancel() {
    isSelectionActive = false;
    colorStripCanvas.style.cursor = 'pointer';
    drawColorStrip();
  }

  function updateStripView() {
    const view = paletteStripView(visiblePhaseRange());
    colorStripCanvas.setAttribute('aria-label', view.ariaLabel);
    paletteRangeHeading.textContent = view.heading;
  }

  function canZoomIn() {
    if (getTab() === 'procedural') {
      const {start, end} = viewport.value;
      return (ZOOM_END - ZOOM_START) * (end - start) >= MIN_WINDOW_SPAN;
    }
    const {start, end} = recipeInterval(ZOOM_START, ZOOM_END);
    return (end - start) * model.window.span >= MIN_WINDOW_SPAN;
  }

  function zoomAroundCenter() {
    if (canZoomIn()) zoomWindow(ZOOM_START, ZOOM_END);
  }

  /** @param {KeyboardEvent} event */
  function handleStripKeyDown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.key === 'Enter' || event.key === ' ') && !event.shiftKey) {
      copyPaletteColor(0.5).catch(reportCopyFailure);
    } else if (event.key === 'ArrowLeft' && event.shiftKey) {
      handleResetZoom();
    } else if (event.key === 'ArrowRight' && event.shiftKey) {
      zoomAroundCenter();
    } else {
      return;
    }
    event.preventDefault();
  }

  function handleResetZoom() {
    if (!zoomed()) return;
    if (getTab() === 'procedural') {
      viewport.reset();
      redrawForViewport();
    } else {
      setRecipeWindow(0, 1);
    }
  }

  function syncZoomButtons() {
    if (canZoomIn()) zoomInButton.removeAttribute('aria-disabled');
    else zoomInButton.setAttribute('aria-disabled', 'true');
    const hidden = !zoomed();
    if (hidden && colorStripCanvas.ownerDocument.activeElement === resetZoomButton) colorStripCanvas.focus();
    resetZoomButton.classList.toggle('hidden', hidden);
  }

  const drag = createDrag({element: colorStripCanvas, onStart: handleDragStart,
    onMove: handleDragMove,
    // onCancel owns cancellation; onEnd receives a release event.
    onEnd: /** @type {(event: PointerEvent|null) => void} */ (handleDragEnd),
    onCancel: handleDragCancel});
  colorStripCanvas.addEventListener('keydown', handleStripKeyDown);
  zoomInButton.addEventListener('click', zoomAroundCenter);
  resetZoomButton.addEventListener('click', handleResetZoom);
  updateStripView();
  return {updateView: updateStripView, syncZoomButtons,
    dispose() {
      disposeCopy();
      drag.remove();
      colorStripCanvas.removeEventListener('keydown', handleStripKeyDown);
      zoomInButton.removeEventListener('click', zoomAroundCenter);
      resetZoomButton.removeEventListener('click', handleResetZoom);
    }};
}
