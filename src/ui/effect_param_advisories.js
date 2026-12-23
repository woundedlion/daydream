/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** Conservative fold estimates on field-strength controls. */

import { describeBy } from '../shared/aria_description.js';
import { focusWidget } from './lil_gui_adapter.js';

/**
 * Paint the engine's advisory range without writing a parameter. An estimate the
 * control cannot exceed leaves it unmarked.
 * @param {Map<string, import('./effect_param_controls.js').GuiController>} controllers - Displayed controls.
 * @param {Array<{name: string, foldStrength: number}>} advisories - Current engine estimates.
 * @returns {void}
 */
export function syncParamAdvisories(controllers, advisories) {
  const estimates = new Map(advisories.map(({ name, foldStrength }) => [name, foldStrength]));
  for (const [name, controller] of controllers) {
    const range = controller.paramRange;
    if (!range) continue;
    const estimate = estimates.get(name);
    const [min, max] = range;
    const active = typeof estimate === 'number' && estimate >= 0
      && estimate < Math.max(Math.abs(min), Math.abs(max));
    const root = controller.domElement;
    let note = root.querySelector('.param-fold-note');
    const widget = focusWidget(controller) ?? root;
    if (!active) {
      root.classList.remove('param-fold-advisory');
      if (note) {
        const noteId = note.id;
        describeBy(widget, noteId, false);
        note.remove();
      }
      continue;
    }
    const percent = (/** @type {number} */ value) => `${100 * Math.max(0, Math.min(1, (value - min) / (max - min)))}%`;
    root.style.setProperty('--param-fold-low', percent(-estimate));
    root.style.setProperty('--param-fold-high', percent(estimate));
    root.classList.add('param-fold-advisory');
    if (!note) {
      note = root.ownerDocument.createElement('span');
      note.className = 'param-fold-note';
      note.id = `param-fold-${encodeURIComponent(name)}`;
      root.appendChild(note);
      describeBy(widget, note.id);
    }
    const text = `Folds may appear above strength ${estimate.toPrecision(3)} in magnitude. Shaded values remain available.`;
    if (note.textContent !== text) note.textContent = text;
  }
}
