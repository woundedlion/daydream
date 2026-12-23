/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { focusWidget } from './lil_gui_adapter.js';

const DRAG_END_EVENTS = ['pointerup', 'pointercancel', 'blur'];
// lil-gui ends a slider or number drag on either; both handlers ignore the event.
const WIDGET_DRAG_END_EVENTS = ['mouseup', 'touchend'];
const TEXT_ENTRY_TYPES = new Set(['text', 'number']);

/** Edit lifetime and persistence deferred until a slider gesture ends. */
export class EffectPanelEdits {
  /** @type {Map<object, (event: Event) => void>} */
  activeDragEnds = new Map();
  activeKeyEdits = new Set();
  activeTextEntries = new Set();
  pending = null;

  /** @param {EventTarget} dragTarget @param {(edited: *) => void} persist */
  constructor(dragTarget, persist) {
    this.dragTarget = dragTarget;
    this.write = persist;
  }

  /** @returns {boolean} Whether a pointer, keyboard or text-entry edit is held. */
  get active() {
    return this.activeDragEnds.size > 0 || this.activeKeyEdits.size > 0
      || this.activeTextEntries.size > 0;
  }

  /** @param {*} controller @param {*} edited */
  persist(controller, edited) {
    if (controller.dragging) this.pending = edited;
    else this.write(edited);
  }

  /** Forget the deferred write while leaving the gesture active. */
  discardPending() {
    this.pending = null;
  }

  /** Write the pending edit once. */
  flush() {
    const edited = this.pending;
    this.pending = null;
    if (edited !== null) this.write(edited);
  }

  /** @param {object} controller @returns {object|undefined} The active pointer gesture. */
  dragGesture(controller) {
    return this.activeDragEnds.get(controller);
  }

  /** @param {import("./effect_panel_view.js").PanelController & {dragging: boolean}} controller */
  trackDrag(controller) {
    controller.domElement.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0 || controller.dragging) return;
      const { pointerId } = event;
      controller.dragging = true;
      const end = (/** @type {Event & {pointerId?: number}} */ release) => {
        if (release.type !== 'blur' && release.pointerId !== pointerId) return;
        if (release.type !== 'pointerup') this.endWidgetDrag();
        controller.dragging = false;
        for (const type of DRAG_END_EVENTS) this.dragTarget.removeEventListener(type, end);
        this.activeDragEnds.delete(controller);
        this.flush();
      };
      this.activeDragEnds.set(controller, end);
      for (const type of DRAG_END_EVENTS) this.dragTarget.addEventListener(type, end);
    });
  }

  /** End the drag lil-gui holds on the window, whose listeners outlive the control. */
  endWidgetDrag() {
    for (const type of WIDGET_DRAG_END_EVENTS) this.dragTarget.dispatchEvent(new Event(type));
  }

  /**
   * Hold arrow-key steps until key release, and typed text entry until blur.
   * @param {*} controller - The control whose keyboard gesture is observed.
   */
  trackKeyboard(controller) {
    const widget = focusWidget(controller);
    if (!widget || widget === controller.$select) return;
    widget.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        this.activeKeyEdits.add(controller);
      }
    });
    if (TEXT_ENTRY_TYPES.has(/** @type {HTMLInputElement} */ (widget).type)) {
      widget.addEventListener('input', () => this.activeTextEntries.add(controller));
    }
    widget.addEventListener('keyup', () => this.activeKeyEdits.delete(controller));
    widget.addEventListener('blur', () => {
      this.activeKeyEdits.delete(controller);
      this.activeTextEntries.delete(controller);
    });
  }

  /** End any held drag and flush its URL write. */
  dispose() {
    if (this.activeDragEnds.size > 0) this.endWidgetDrag();
    for (const end of this.activeDragEnds.values()) {
      for (const type of DRAG_END_EVENTS) this.dragTarget.removeEventListener(type, end);
    }
    this.activeDragEnds.clear();
    this.activeKeyEdits.clear();
    this.activeTextEntries.clear();
    this.flush();
  }
}
