/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { callWorkbenchBinding } from '../../engine/workbench_bindings.js';
import { enumConstantName, optionValue } from '../../effects/param_sync.js';
import { labelOf } from './chain_presentation.js';

/** @typedef {{name: string, value?: *, readonly?: boolean, options?: string[], optionValues?: number[]}} ParameterDefinition */
/** @typedef {{document: *, descriptor_digest?: string, preset_bank_digest?: string, diagnostics?: import('./chain_document_store.js').Diagnostic[], status?: string}} CompiledDocument */
/** @typedef {import('../../../generated/shader/shader_workbench.mjs').SourceMorph} SourceMorph */
/** @typedef {import('../../../generated/shader/shader_workbench.mjs').ModulationMorph} ModulationMorph */
/** @typedef {import('../../../generated/shader/shader_workbench.mjs').PaletteMorph} PaletteMorph */
/** @typedef {ReturnType<typeof import('../../../generated/shader/shader_workbench.mjs').evaluateTransition>} TransitionSample */
/** @typedef {Pick<TransitionSample, 'segue'|'from'|'to'|'freeze_outgoing'|'adopted'|'duration'|'evaluation'|'opacity'|'height_scale'|'easing'|'noise'|'viscosity'|'antialias'> & {hold: boolean}} Departure */

/**
 * @param {TransitionSample} sample - Evaluated preset edge.
 * @param {boolean} hold - Keep the final evaluation still while scrubbing.
 * @returns {Departure} Preview controls for the shader chain.
 */
export function departureForSample(sample, hold) {
  const {from, to, segue, adopted, duration, evaluation, opacity, height_scale, freeze_outgoing,
    easing, noise, viscosity, antialias} = sample;
  return {from, to, segue, adopted, duration, evaluation, opacity, height_scale, freeze_outgoing, hold,
    ...(easing === undefined ? {} : {easing}),
    ...(noise === undefined ? {} : {noise}),
    ...(viscosity === undefined ? {} : {viscosity}),
    ...(antialias === undefined ? {} : {antialias})};
}

/**
 * @param {ParameterDefinition[]} definitions
 * @param {string} name
 * @param {*} value
 * @returns {{name: string, stored: number}|string} Resolved write or refusal.
 */
export function resolveParameterWrite(definitions, name, value) {
  const definition = definitions.find((candidate) => candidate.name === name);
  if (!definition) return `the engine has no parameter "${name}"`;
  if (definition.readonly) return `"${name}" is read-only`;
  let stored = value;
  if (typeof value === 'string') {
    stored = optionValue(definition, value);
    if (stored === null) return `"${name}" has no option "${value}"`;
  }
  if (typeof stored !== 'number' || !Number.isFinite(stored))
    return `"${name}" has no numeric value`;
  if (definition.optionValues && !definition.optionValues.includes(stored))
    return `"${name}" has no option value ${stored}`;
  return {name, stored};
}

/**
 * @param {ParameterDefinition[]} definitions - Active parameter definitions.
 * @param {SourceMorph['from']} values - Authored endpoint values.
 * @returns {Record<string, number>|string} The encoded endpoint or a refusal.
 */
function resolveSourceEndpoint(definitions, values) {
  /** @type {Array<[string, number]>} */
  const entries = [];
  for (const [id, value] of Object.entries(values)) {
    const resolved = resolveParameterWrite(definitions, id, value);
    if (typeof resolved === 'string') return resolved;
    entries.push([resolved.name, resolved.stored]);
  }
  return Object.fromEntries(entries);
}

/**
 * @param {ParameterDefinition[]} definitions
 * @param {SourceMorph|ModulationMorph} morph
 * @param {boolean} seek
 * @returns {object|string} Encoded endpoints or a parameter refusal.
 */
function resolveMorph(definitions, morph, seek) {
  const from = resolveSourceEndpoint(definitions, morph.from);
  if (typeof from === 'string') return from;
  const to = resolveSourceEndpoint(definitions, morph.to);
  if (typeof to === 'string') return to;
  return {...morph, from, to, ...(seek ? {snap: true} : {})};
}

/**
 * Resolves and atomically admits a batch of chain parameter values.
 * @param {*} engine - Active engine.
 * @param {*} module - Engine module and admission codes.
 * @param {ParameterDefinition[]} definitions - Active parameter definitions.
 * @param {Array<[string, *]>} entries - Parameter ids and authored values.
 * @param {{transition?: boolean, envelope?: {opacity: number, heightScale: number}|undefined, departure?: Departure|undefined, sourceMorph?: SourceMorph, modulationMorphs?: ModulationMorph[], paletteMorph?: PaletteMorph, seek?: boolean}} [options] - Preview writes and their sampled endpoints.
 * @returns {{refusal: string|null, code: number|null}} Resolution refusal, admission failure, or success.
 */
export function writeChainParameters(engine, module, definitions, entries, {transition = false, envelope, departure, sourceMorph, modulationMorphs = [], paletteMorph, seek = false} = {}) {
  /** @type {Parameters<import('../../../generated/holosphere_wasm.js').ShaderChainBindings['setShaderChainTransitionParameters']>[0]} */
  const writes = [];
  for (const [id, value] of entries) {
    if (transition && value !== null && typeof value === 'object') {
      const from = resolveParameterWrite(definitions, id, value.from);
      if (typeof from === 'string') return {refusal: from, code: null};
      const to = resolveParameterWrite(definitions, id, value.to);
      if (typeof to === 'string') return {refusal: to, code: null};
      writes.push({name: id, value: {from: from.stored, to: to.stored, mix: value.mix}});
    } else {
      const write = resolveParameterWrite(definitions, id, value);
      if (typeof write === 'string') return {refusal: write, code: null};
      writes.push({name: write.name, value: write.stored});
    }
  }
  const finish = (/** @type {number} */ code) => {
    if (code !== module.ParamSetResult.APPLIED) return {refusal: null, code};
    if (seek) callWorkbenchBinding(engine, 'clearShaderChainHistory', []);
    return {refusal: null, code: null};
  };
  if (envelope) {
    const code = callWorkbenchBinding(engine, 'setShaderChainSegueParameters',
      [writes, envelope.opacity, envelope.heightScale], module.ParamSetResult.NO_EFFECT);
    return finish(code);
  }
  const source = sourceMorph ? resolveMorph(definitions, sourceMorph, seek) : null;
  if (typeof source === 'string') return {refusal: source, code: null};
  if (departure || modulationMorphs.length || paletteMorph) {
    const layers = [];
    for (const morph of modulationMorphs) {
      const layer = resolveMorph(definitions, morph, seek);
      if (typeof layer === 'string') return {refusal: layer, code: null};
      layers.push(layer);
    }
    const palette = paletteMorph ? resolveMorph(definitions, paletteMorph, seek) : null;
    if (typeof palette === 'string') return {refusal: palette, code: null};
    if (departure) return finish(callWorkbenchBinding(engine, 'setShaderChainDepartureParameters',
      [writes, departure, source, layers, palette], module.ParamSetResult.NO_EFFECT));
    let code = null;
    if (palette) {
      code = callWorkbenchBinding(engine, 'setShaderChainPaletteMorphParameters', [writes, source, layers, palette]);
    }
    if (code === null && layers.length)
      code = callWorkbenchBinding(engine, 'setShaderChainMorphParameters', [writes, source, layers]);
    if (code !== null) return finish(code);
  }
  const method = source ? 'setShaderChainSourceMorphParameters'
    : transition ? 'setShaderChainTransitionParameters' : 'setShaderChainParameters';
  const args = source ? [writes, source] : [writes];
  const code = callWorkbenchBinding(engine, method, args, module.ParamSetResult.NO_EFFECT);
  return finish(code);
}

/**
 * Applies a compiled chain document to the chain engine, in order:
 * setShaderChain with the document's chain, the named preset's values by
 * parameter id, then the GUI resync and a repaint. A setShaderChain refusal is
 * surfaced verbatim with its {code, entryIndex}.
 *
 * Parameter definitions are read after setShaderChain applies. Enum8 labels
 * resolve to engine values in that snapshot, before the first parameter write.
 *
 * Preset values of instances a session bypass omits from the program shape are
 * skipped, not refused.
 *
 * Preset values are admitted atomically so cross-field constraints see the
 * complete candidate. A refusal still resyncs the newly installed chain.
 *
 * @param {{engine: *, module: *, compiled: CompiledDocument, presetId: string,
 *   syncEffectGui: () => void, invalidate: () => void,
 *   programShape?: Array<{instance: string, operator: string}>|null}} apply -
 *   programShape overrides the chain sent to the engine (the document chain
 *   minus the session-bypassed instances); omitted, the document chain is sent
 *   whole.
 * @returns {string|null} Refusal reason, or null once applied.
 */
export function applyChainDocument({
  engine, module, compiled, presetId, syncEffectGui, invalidate,
  programShape = null,
}) {
  const presets = compiled.document.preset_bank.presets;
  const preset = presets.find(
    (/** @type {*} */ candidate) => candidate.preset_id === presetId);
  if (!preset) return `the document has no preset "${presetId}"`;
  const documentChain = /** @type {Array<{label: string, operator: string}>} */ (
    compiled.document.descriptor.chain);
  const chain = programShape
    ?? documentChain.map((entry) => ({ instance: entry.label, operator: entry.operator }));
  const live = new Set(chain.map((entry) => entry.instance));
  const bypassed = new Set(
    documentChain.map((entry) => entry.label).filter((label) => !live.has(label)));
  const result = callWorkbenchBinding(engine, 'setShaderChain', [chain], { code: 'NOT_CHAIN_EFFECT', entryIndex: -1 });
  if (result?.code !== 'APPLIED') {
    const code = result?.code ?? 'no result';
    const at = typeof result?.entryIndex === 'number' && result.entryIndex >= 0
      ? ` at chain entry ${result.entryIndex}` : '';
    return `the engine refused the chain: ${code}${at}`;
  }

  /** @param {string} message */
  const refuse = (message) => {
    syncEffectGui();
    invalidate();
    return message;
  };
  const definitions = /** @type {ParameterDefinition[]} */ (
    engine.getParameterDefinitions());
  const entries = Object.entries(preset.values ?? {}).filter(([id]) => {
    const label = labelOf(id);
    return !label || !bypassed.has(label);
  });
  const written = writeChainParameters(engine, module, definitions, entries);
  if (written.refusal !== null) return refuse(written.refusal);
  if (written.code !== null)
    return refuse(`the engine refused the preset: ${enumConstantName(module.ParamSetResult, written.code)}`);

  syncEffectGui();
  invalidate();
  return null;
}
