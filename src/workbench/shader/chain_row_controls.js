/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {formatNumericValue, numericSliderPosition, numericSliderValue, nudgeStep}
  from '../../shared/shader_parameter_rules.js';

/** @typedef {import('../../shared/shader_parameter_rules.js').ParameterDeclaration} ParameterDeclaration */
/** @typedef {<K extends keyof HTMLElementTagNameMap>(tag: K, classes: string) => HTMLElementTagNameMap[K]} ElementFactory */

/**
 * @param {object} deps
 * @param {ElementFactory} deps.el
 * @param {(declaration: ParameterDeclaration) => HTMLSelectElement|HTMLInputElement} deps.enumControl
 * @param {(declaration: ParameterDeclaration, readout: HTMLInputElement) => HTMLInputElement} deps.sliderControl
 * @param {() => Record<string, number|string>} deps.getValues
 * @param {() => void} deps.beforeEditParameter
 * @param {(id: string, value: number|string) => void} deps.editParameter
 * @param {import('./chain_document_store.js').ChainStore} deps.store
 * @param {(held?: boolean) => void} deps.commitParameter
 * @param {(id: string) => ParameterDeclaration|undefined} [deps.getDeclaration]
 */
export function createParameterRowControls({el, enumControl, sliderControl, getValues,
  beforeEditParameter, editParameter, store, commitParameter, getDeclaration}) {
  /** @param {HTMLElement} row @param {ParameterDeclaration} declaration @param {string} name */
  function appendEnumControl(row, declaration, name) {
    const control = enumControl(declaration);
    control.setAttribute('aria-label', name);
    row.appendChild(control);
  }

  /** @param {HTMLElement} row @param {ParameterDeclaration} declaration @param {string} name */
  function appendNumericControl(row, declaration, name) {
    const activeDeclaration = () => getDeclaration?.(declaration.id) ?? declaration;
    const initial = activeDeclaration();
    const readout = el('input', 'chain-param-value');
    readout.type = 'number';
    readout.value = formatNumericValue(/** @type {number} */ (getValues()[declaration.id]));
    const slider = sliderControl(declaration, readout);
    slider.setAttribute('aria-label', name);
    readout.min = String(initial.domain?.minimum);
    readout.max = String(initial.domain?.maximum);
    // Any step grid would report a stored binary32 as stepMismatch.
    readout.step = 'any';
    readout.setAttribute('aria-label', `${name} value`);
    /** @param {string} raw - The entered text. @returns {void} */
    const enterValue = (raw) => {
      const active = activeDeclaration();
      // Unparseable number-input content reads as '', which Number() makes 0.
      const trimmed = raw.trim();
      const typed = trimmed === '' ? Number.NaN : Number(trimmed);
      const current = Number(getValues()[declaration.id]);
      let value = Number.isFinite(typed)
        ? Math.min(Number(readout.max), Math.max(Number(readout.min), typed))
        : current;
      if (active.unit === 'count')
        value = Math.min(Number(readout.max), Math.max(Number(readout.min), Math.round(value)));
      readout.value = formatNumericValue(value);
      if (value === current) return;
      slider.value = String(numericSliderPosition(active, value));
      editParameter(declaration.id, value);
    };
    readout.addEventListener('input', () => {
      if (readout.dataset.draft) return;
      readout.dataset.draft = 'true';
      beforeEditParameter();
    });
    readout.addEventListener('change', (event) => {
      delete readout.dataset.draft;
      enterValue(String((/** @type {HTMLInputElement} */ (event.target)).value ?? ''));
      store.endValueRun();
      commitParameter();
    });
    readout.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
      if (event.key === 'Escape') {
        delete readout.dataset.draft;
        readout.value = formatNumericValue(Number(getValues()[declaration.id]));
        readout.blur();
        return;
      }
      const direction = event.key === 'ArrowUp' ? 1
        : event.key === 'ArrowDown' ? -1 : 0;
      if (direction === 0) return;
      event.preventDefault();
      // A held key's auto-repeats share the press's undo entry.
      if (!event.repeat) store.endValueRun();
      const active = activeDeclaration();
      const shown = readout.value.trim() === '' ? NaN : Number(readout.value);
      const from = Number.isFinite(shown) ? shown : Number(getValues()[declaration.id]);
      enterValue(String(numericSliderValue(active,
        numericSliderPosition(active, from) + direction * nudgeStep(active))));
      commitParameter(event.repeat);
    });
    readout.addEventListener('keyup', () => store.endValueRun());
    readout.addEventListener('blur', () => {
      delete readout.dataset.draft;
      store.endValueRun();
    });
    row.appendChild(slider);
    row.appendChild(readout);
  }

  /** @param {HTMLElement} row @param {ParameterDeclaration} declaration @param {string} name */
  return function appendParameterControl(row, declaration, name) {
    if (declaration.storage === 'enum8') appendEnumControl(row, declaration, name);
    else appendNumericControl(row, declaration, name);
  };
}
