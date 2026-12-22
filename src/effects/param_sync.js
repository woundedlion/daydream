/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** DOM-free parameter logic for the panel, persistence, and segment controller. */

/**
 * Decide whether a single GUI controller should adopt the engine's latest value
 * for its parameter, and what value to write.
 *
 * @param {number|boolean} current - The controller's current value
 *   (c.getValue()); a boolean for a toggle, a number for a slider.
 * @param {*} incoming - The engine's latest value for this parameter: a raw
 *   float from the value stream, or an enum selector's requested value.
 *   Compared and returned unchanged unless isBoolean thresholds it.
 * @param {Object} [options]
 * @param {boolean} [options.isBoolean=false] - Whether the controller is a boolean toggle (the
 *   engine streams bools as 0/1 floats, thresholded at 0.5).
 * @param {boolean} [options.isEditing=false] - Whether the user is actively editing this
 *   controller (focused or dragging) — such a controller must not be overwritten.
 * @returns {{update: boolean, value: number|boolean}} Whether to write, and the
 *   coerced value to write (a boolean when isBoolean). `value` is the coerced
 *   incoming value even when `update` is false.
 */
export function resolveParamSync(current, incoming, { isBoolean = false, isEditing = false } = {}) {
  const value = isBoolean ? incoming > 0.5 : incoming;
  if (isEditing) return { update: false, value };
  // A NaN engine value would churn every frame (NaN !== current) and a boolean
  // coerces it to a spurious false; never write it.
  if (Number.isNaN(incoming)) return { update: false, value };
  return { update: current !== value, value };
}

/**
 * Which lil-gui control an engine parameter definition maps to. A boolean value
 * outranks an options list, so a flag that also carries labels stays a toggle,
 * and labels outrank a step, so an enum stays a dropdown, not a stepped slider.
 *
 * @param {{value: any, options?: any, step?: number}} param - An engine
 *   parameter definition.
 * @returns {'boolean'|'enum'|'integer'|'number'} The control kind to build.
 */
export function paramControlKind(param) {
  if (typeof param.value === 'boolean') return 'boolean';
  if (Array.isArray(param.options) && param.options.length > 0) return 'enum';
  if (param.step === 1) return 'integer';
  return 'number';
}

/**
 * Coerce a parameter value to the float setParameter expects. The engine takes
 * every parameter as a float, so a toggle's boolean becomes 1.0/0.0.
 *
 * @param {number|boolean} value - A controller, restored, or engine definition
 *   value.
 * @returns {number} The float to write.
 */
export function engineParamValue(value) {
  return (typeof value === 'boolean') ? (value ? 1.0 : 0.0) : value;
}

/**
 * The value the engine last took for one parameter: what it admitted for
 * rendering, else the writable target it holds, else the value it renders.
 * @param {{acceptedValue?: *, requestedValue?: *, value: *}} parameter - Engine
 *   parameter definition.
 * @returns {*} The accepted value, in the definition's own type.
 */
export function acceptedParamValue(parameter) {
  return parameter.acceptedValue ?? parameter.requestedValue ?? parameter.value;
}

/**
 * The state an interactive selector must display: the latest requested value
 * when the definition carries one, otherwise the renderer-owned value.
 * @param {{value: *, requestedValue?: *, options?: string[], optionValues?: number[]}} parameter - Engine parameter definition.
 * @returns {*} The value to display.
 */
export function selectorControlValue(parameter) {
  const value = parameter.requestedValue ?? parameter.value;
  if (typeof value === 'number' && parameter.options?.length) {
    if (parameter.optionValues) {
      return parameter.optionValues.includes(value) ? value : parameter.optionValues[0];
    }
    return Math.max(0, Math.min(parameter.options.length - 1, Math.round(value)));
  }
  return value;
}

/**
 * Build the lil-gui choices object for an enumerated engine parameter: option
 * label -> engine value, using dense indices when explicit values are absent.
 *
 * @param {string[]} options - Option labels from the parameter definition,
 *   in engine declaration order.
 * @param {number[]} [optionValues] - Explicit engine values parallel to labels.
 * @returns {Object<string, number>} Choices object for lil-gui's add(), with a
 *   null prototype.
 */
export function enumChoices(options, optionValues) {
  if (optionValues && optionValues.length !== options.length)
    throw new RangeError('Enum labels and option values have different lengths');
  // A plain object's inherited __proto__ setter discards numeric option values.
  /** @type {Object<string, number>} */
  const choices = Object.create(null);
  /** @type {string[]} */
  const labels = [];
  options.forEach((label, i) => {
    // Duplicate labels would collapse to one object key; disambiguate them.
    let key = label;
    while (Object.hasOwn(choices, key)) key = `${key} (${i})`;
    choices[key] = optionValues?.[i] ?? i;
    labels.push(key);
  });
  // Object.keys hoists integer-like labels ("2", "10") ahead of the rest in
  // numeric order, and lil-gui lists the keys it enumerates; the trap keeps
  // engine order.
  return new Proxy(choices, { ownKeys: () => labels });
}

/**
 * Whether the cached param-name list has drifted out of length with the engine's
 * per-frame value stream. A skew means the two can no longer be paired by index.
 * @param {number} namesLength - Length of the effect's cached paramNames list.
 * @param {number} valuesLength - Length of the engine's live value stream.
 * @returns {boolean} True when the lengths differ (do not pair them).
 */
export function paramValueSkew(namesLength, valuesLength) {
  return namesLength !== valuesLength;
}

/**
 * Why the Export action cannot copy the live parameter values, if it cannot: an
 * empty or missing stream, a length skew, or no copy operation.
 * @param {ArrayLike<number>|null|undefined} values - The live value stream.
 * @param {number} expectedLength - Length of the effect's cached paramNames list.
 * @param {boolean} canCopy - Whether a clipboard copy operation is available.
 * @returns {string|null} The warning to log, or null when the copy may proceed.
 */
export function paramExportBlocker(values, expectedLength, canCopy) {
  if (!values || values.length === 0) {
    return 'Export: no parameter values matching the current effect; skipping copy';
  }
  if (paramValueSkew(expectedLength, values.length)) {
    return `Export: param/value length skew (${expectedLength} vs ${values.length}); skipping copy`;
  }
  if (!canCopy) return 'Export: clipboard copy unavailable';
  return null;
}

/**
 * Check whether the GUI's parameter definitions are stale. The generation
 * advances on each effect replacement or parameter schema change.
 * @param {number|undefined} snapshotGeneration - Generation recorded when the
 *   parameter definitions were read.
 * @param {number|undefined} streamGeneration - Generation read alongside the values.
 * @returns {boolean} True when the snapshot and stream come from different
 *   effect loads or parameter schema generations.
 */
export function paramGenerationStale(snapshotGeneration, streamGeneration) {
  return snapshotGeneration !== streamGeneration;
}

/**
 * Name an engine enum value for a log message.
 * @param {Record<string, unknown>} values - A Module enum object, constant name
 *   to value.
 * @param {unknown} result - One of that enum's values.
 * @returns {string} The enum constant's name, or the unmapped raw value.
 */
export function enumConstantName(values, result) {
  return Object.keys(values).find((name) => values[name] === result)
    ?? `value ${String(/** @type {{value?: unknown}} */ (result)?.value ?? result)}`;
}

/**
 * Match an engine option using case-insensitive, hyphen/space-normalized labels.
 * @param {{options?: string[]}} definition - Engine parameter definition.
 * @param {*} label - Authored option label.
 * @returns {number} The matching ordinal, or -1.
 */
export function optionIndex(definition, label) {
  /** @param {*} value */
  const key = (value) => String(value).toLowerCase().replace(/[\s-]+/g, ' ').trim();
  const wanted = key(label);
  return definition.options?.findIndex((option) => key(option) === wanted) ?? -1;
}

/**
 * Resolve an authored option label to its engine value.
 * @param {{options?: string[], optionValues?: number[]}} definition - Engine definition.
 * @param {*} label - Authored option label.
 * @returns {number|null} Engine value, or null for an unknown option.
 */
export function optionValue(definition, label) {
  const index = optionIndex(definition, label);
  if (index < 0) return null;
  return definition.optionValues ? definition.optionValues[index] ?? null : index;
}

/**
 * Replay coupled parameter writes until admission stops making progress.
 * @param {{name: string, value: number}[]} writes - Requested writes.
 * @param {(name: string, value: number) => unknown} setParameter - Engine writer.
 * @param {{APPLIED: unknown, INADMISSIBLE: unknown, READONLY?: unknown}} results - Engine outcomes.
 * @returns {{name: string, result: unknown}[]} Writes that never applied.
 */
export function replayParameterWrites(writes, setParameter, results) {
  let pending = writes;
  const rejected = [];
  while (pending.length) {
    const refused = [];
    let applied = false;
    for (const write of pending) {
      const result = setParameter(write.name, write.value);
      if (result === results.APPLIED) applied = true;
      else if (result === results.INADMISSIBLE ||
               (results.READONLY !== undefined && result === results.READONLY)) {
        refused.push({ ...write, result });
      } else rejected.push({ name: write.name, result });
    }
    if (!applied) {
      rejected.push(...refused.map(({ name, result }) => ({ name, result })));
      break;
    }
    pending = refused;
  }
  return rejected;
}
