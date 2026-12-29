/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * The lil-gui control each engine parameter definition calls for, and its
 * presentation: warnings, read-only telemetry and pipeline stage labels.
 */

import { enumChoices, paramControlKind } from "../effects/param_sync.js";
import { stageControlLabel } from "../effects/shader_stages.js";
import { float32Decimal } from '../shared/cpp_format.js';
import { describeBy } from '../shared/aria_description.js';
import { titleCase } from '../shared/labels.js';
import { focusWidget, forceNumberDisplay } from './lil_gui_adapter.js';

/**
 * Engine toggles omit the range fields.
 * @typedef {import('../../generated/holosphere_wasm.js').ParameterDefinitionBase} ParameterBase
 * @typedef {import('../../generated/holosphere_wasm.js').NumericParameterDefinition} NumericParameter
 * @typedef {Pick<ParameterBase, 'name'> & Partial<Omit<ParameterBase, 'name'>>
 *   & Partial<Pick<NumericParameter, 'min'|'max'|'step'|'options'|'optionValues'|'exportOptions'>>
 *   & {value: number|boolean, requestedValue?: number|boolean, acceptedValue?: number|boolean}} ParameterDefinition
 */
/** @typedef {import("./effect_panel_view.js").PanelController
 *   & import("../effects/effect_sequencing.js").ParamController & Record<string, any>} GuiController */
/** @typedef {import("./effect_panel_view.js").PanelFolder & import("../effects/effect_persistence.js").PersistenceGui & Record<string, any>} Gui */

/**
 * The id one parameter's warning text is published under, for the control's
 * aria-describedby to name.
 * @param {string} name - Engine parameter name.
 * @returns {string} The element id.
 */
function paramWarningId(name) {
  return `param-warning-${encodeURIComponent(name)}`;
}

/**
 * The warning text the engine publishes for each parameter that carries one.
 * @param {Array<ParameterDefinition>} params - Engine parameter definitions.
 * @returns {Map<string, string>} Parameter name to warning text.
 */
export function paramWarningTexts(params) {
  return new Map(params.filter((p) => p.warning).map((p) => [p.name, /** @type {string} */ (p.warning)]));
}

/**
 * The `gui` method a parameter's control is added through: a session control
 * owns no deep-link key, and an unhydrated one owns its key without URL seeding.
 * @param {Gui} gui - The effect GUI to add to.
 * @param {ParameterDefinition} p - The parameter definition.
 * @param {Object} options
 * @param {boolean} options.hydrate - Whether a matching deep link may seed it.
 * @param {boolean} options.persist - Whether the control owns a deep-link key.
 * @returns {(object: Record<string, any>, property: string, ...rest: Array<*>) => GuiController}
 */
function paramAddMethod(gui, p, { hydrate, persist }) {
  if (p.readonly || !persist) return (...args) => gui.addSession(...args);
  if (!hydrate) return (...args) => gui.addUnhydrated(...args);
  return (...args) => gui.add(...args);
}

/**
 * Decimal places a bounded slider must print to resolve one step of its own
 * range. lil-gui steps a bounded control by span/1000 and its arrow-key
 * increment() re-parses the *displayed* string.
 * @param {number} min - Range floor.
 * @param {number} max - Range ceiling.
 * @returns {number} Decimals for the controller's decimals().
 */
export function sliderDecimals(min, max) {
  const step = Math.abs(max - min) / 1000;
  if (!(step > 0) || !Number.isFinite(step)) return 3;
  return Math.max(0, Math.min(20, Math.ceil(-Math.log10(step) - 1e-9)));
}

/**
 * Add the lil-gui control one engine parameter definition calls for.
 * @param {Gui} gui - The effect GUI to add to.
 * @param {Record<string, any>} state - The GUI-bound value object.
 * @param {ParameterDefinition} p - The parameter definition.
 * @param {Object} [options]
 * @param {boolean} [options.hydrate=true] - Whether a matching deep link may seed it.
 * @param {boolean} [options.persist=true] - Whether the control owns a deep-link key.
 * @returns {GuiController} The created controller.
 */
export function addParamControl(
  gui, state, p, { hydrate = true, persist = true } = {}) {
  const kind = paramControlKind(p);
  const add = paramAddMethod(gui, p, { hydrate, persist });
  let controller;
  if (kind === 'boolean') {
    controller = add(state, p.name);
  } else if (kind === 'enum') {
    controller = add(state, p.name, enumChoices(p.options ?? [], p.optionValues));
  } else if (kind === 'integer') {
    controller = add(state, p.name, p.min, p.max, 1).decimals(0);
    controller.displayDecimals = 0;
  } else {
    const decimals = sliderDecimals(/** @type {number} */ (p.min), /** @type {number} */ (p.max));
    controller = add(state, p.name, p.min, p.max).decimals(decimals);
    controller.displayDecimals = decimals;
  }
  controller.isBoolean = (kind === 'boolean');
  controller.isEnum = (kind === 'enum');
  controller.isInteger = (kind === 'integer');
  controller.enumOptions = p.options;
  controller.enumOptionValues = p.optionValues;
  controller.isContinuous = (kind === 'number' || kind === 'integer');
  if (controller.isContinuous && Number.isFinite(p.min) && Number.isFinite(p.max)
      && /** @type {number} */ (p.min) < /** @type {number} */ (p.max)) {
    controller.paramRange = [p.min, p.max];
    const widget = focusWidget(controller) ?? controller.domElement;
    const range = controller.domElement.ownerDocument.createElement('span');
    range.id = `param-range-${encodeURIComponent(p.name)}`;
    range.hidden = true;
    controller.rangeNote = range;
    range.textContent = rangeText(Number(p.min), Number(p.max));
    controller.domElement.appendChild(range);
    widget.setAttribute('aria-describedby', range.id);
  }
  if (p.warning) {
    const widget = focusWidget(controller) ?? controller.domElement;
    const note = controller.domElement.ownerDocument.createElement('span');
    note.id = paramWarningId(p.name);
    note.className = 'param-warning-note';
    note.textContent = p.warning;
    controller.domElement.appendChild(note);
    controller.domElement.classList.add('param-warning');
    widget.setAttribute('aria-invalid', 'true');
    describeBy(widget, note.id);
  }
  return controller;
}

/** @param {number} min @param {number} max @returns {string} Accessible slider bounds. */
function rangeText(min, max) {
  return `Range ${float32Decimal(min)} to ${float32Decimal(max)}.`;
}

/** @param {GuiController} controller @param {number} min @param {number} max */
export function updateParamRange(controller, min, max) {
  if (min === controller.paramRange?.[0] && max === controller.paramRange?.[1]) return;
  controller.min(min).max(max);
  if (!controller.isInteger && max > min) controller.step((max - min) / 1000, false);
  controller.decimals(controller.isInteger ? 0 : sliderDecimals(min, max));
  controller.paramRange = [min, max];
  if (controller.rangeNote) controller.rangeNote.textContent = rangeText(min, max);
}

/**
 * Present engine-written telemetry as a focusable read-only control.
 * @param {GuiController} controller - The controller to present.
 * @returns {void}
 */
export function presentReadonlyParam(controller) {
  controller.isReadonly = true;
  if (controller.isContinuous) {
    forceNumberDisplay(controller, controller.displayDecimals);
  }
  controller.domElement.classList.add('param-readonly');
  for (const type of ['mousedown', 'touchstart', 'wheel']) {
    controller.domElement.addEventListener(type, (/** @type {Event} */ event) => {
      event.stopPropagation();
    }, true);
  }
  controller.domElement.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    if (typeof event.key === 'string' && ((controller.$select && event.key.length === 1
        && !event.ctrlKey && !event.metaKey && !event.altKey) || event.key.startsWith('Arrow')
        || [' ', 'Enter', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key))) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  controller.domElement.addEventListener('click', (/** @type {Event} */ event) => {
    event.preventDefault();
    event.stopPropagation();
  }, true);
  controller.domElement.addEventListener('change', (/** @type {Event} */ event) => {
    event.stopPropagation();
    controller.updateDisplay();
  }, true);
  const widget = focusWidget(controller) ?? controller.domElement;
  widget.setAttribute('aria-readonly', 'true');
  widget.setAttribute('readonly', 'readonly');
}

/**
 * Give the widget a distinct accessible name in display words, containing its
 * visible label.
 * @param {GuiController} controller - The stage folder's controller.
 * @param {string} stage - The pipeline stage it was grouped under.
 * @param {string} name - Engine parameter name.
 * @param {string} [label] - Display label in the folder.
 * @param {string} [title] - Visible folder title.
 * @returns {void}
 */
export function nameStageControl(controller, stage, name, label = stageControlLabel(stage, name), title = stage) {
  controller.name(label);
  const widget = focusWidget(controller);
  if (!widget) return;
  widget.removeAttribute('aria-labelledby');
  const spoken = name.split('.').map(titleCase).join(' ');
  widget.setAttribute('aria-label', spoken.toLowerCase().includes(label.toLowerCase()) ? spoken : `${title} ${label}`);
}
