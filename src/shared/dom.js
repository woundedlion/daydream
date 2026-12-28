/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * @template {HTMLElement} T
 * @param {string} id - Required element id.
 * @param {new () => T} kind - Expected DOM element constructor.
 * @param {Document} [doc] - Owning document.
 * @returns {T} The checked element.
 */
export function byId(id, kind, doc = document) {
  const element = doc.getElementById(id);
  if (!(element instanceof kind)) throw new TypeError(`Expected ${kind.name} at #${id}`);
  return element;
}

/**
 * On Tab, commits a field and focuses its neighbour among the controls the
 * commit leaves mounted.
 * @param {KeyboardEvent} event - Keydown from the field.
 * @param {HTMLInputElement} input - The edited field.
 * @param {() => HTMLElement[]} focusableControls - Lists the current controls in Tab order.
 * @param {(control: Element) => string} focusKey - Names a control across a rebuild.
 * @returns {void}
 */
export function tabToNeighbour(event, input, focusableControls, focusKey) {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
  const controls = focusableControls();
  const index = controls.indexOf(input);
  const neighbour = controls[index + (event.shiftKey ? -1 : 1)];
  if (index < 0 || !neighbour) return;
  const key = focusKey(neighbour);
  event.preventDefault();
  input.blur();
  focusableControls().find((control) => focusKey(control) === key)?.focus();
}
