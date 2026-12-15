/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {enumConstantName, replayParameterWrites} from '../../effects/param_sync.js';
import {
  fieldOf, labelOf, MODULATION_OPERATOR, PALETTE_OPERATOR,
  mappingRepeatsWholeNumber, modulationBandClamps, modulationValueLimits,
  snapWholeMappingRepeats,
} from './chain_presentation.js';
import {resolveParameterWrite, writeChainParameters} from './chain_apply.js';
import {BAKED_CONSTANT_IDS, documentModulationBinding, fragmentReadCoupling, promotedControlNames, isUnusedPlanarParameter} from '../../../generated/shader/shader_workbench.mjs';
import {errorDetail} from '../../shared/banner.js';
/** @typedef {import('./chain_apply.js').ParameterDefinition} ParameterDefinition */
/** @typedef {import('./chain_apply.js').CompiledDocument} CompiledDocument */

/** @param {*} expected @param {*} actual @returns {boolean} Float32 snapshot equality. */
export function snapshotValueEqual(expected, actual) {
  if (typeof expected === 'number' && typeof actual === 'number')
    return Math.fround(expected) === Math.fround(actual);
  if (expected === null || actual === null || typeof expected !== 'object'
      || typeof actual !== 'object') return expected === actual;
  if (Array.isArray(expected) !== Array.isArray(actual)) return false;
  const keys = Object.keys(expected);
  return keys.length === Object.keys(actual).length
    && keys.every((key) => Object.hasOwn(actual, key) && snapshotValueEqual(expected[key], actual[key]));
}

/**
 * @param {string} parameterId
 * @param {ParameterDefinition[]} definitions
 * @param {Set<string>} baked
 * @param {*} descriptor
 * @param {*} catalog
 * @returns {{name: string|null, refusal: string|null}} Compiled control or refusal.
 */
export function compiledControlFor(parameterId, definitions, baked, descriptor, catalog = null) {
  const name = promotedControlNames(parameterId, descriptor, catalog)
    .find((candidate) => definitions.some((definition) =>
      definition.name === candidate && !definition.readonly));
  if (name) return { name, refusal: null };
  if (BAKED_CONSTANT_IDS.has(parameterId) || baked.has(fieldOf(parameterId)))
    return { name: null, refusal: null };
  return { name: null, refusal: `no engine parameter matches "${parameterId}"` };
}

/** Topology fields whose selected value lets `fixedDerivedBinding` fix another parameter. */
export const DERIVED_BINDING_SELECTORS = Object.freeze(['modulation-source', 'coverage-mode']);

/**
 * Whether a derived parameter stays live on the compiled build: its own control
 * resolves, or the build keeps a selector that fixes it writable.
 * @param {string} id @param {*} control @param {ParameterDefinition[]} definitions
 * @param {{unregistered?: true}} binding - An `unregistered` binding is live wherever a control resolves.
 * @param {*} descriptor - Chain descriptor naming the parameter's stage.
 * @param {*} catalog - Operator catalog the selector control names resolve against.
 * @returns {boolean} Whether the compiled build keeps the parameter live.
 */
export function liveDerivedControl(id, control, definitions, binding, descriptor, catalog) {
  if (control.name === null) return false;
  if (binding.unregistered) return true;
  if (control.name === fieldOf(id) || control.name.endsWith('.' + fieldOf(id))) return true;
  const label = labelOf(id);
  const resource = control.name.slice(0, control.name.lastIndexOf('.'));
  const selectors = new Set(DERIVED_BINDING_SELECTORS.flatMap((field) => [
    `${resource}.${field}`,
    ...promotedControlNames(`${label}.${field}`, descriptor, catalog)]));
  return definitions.some((definition) => !definition.readonly && selectors.has(definition.name));
}

/** @param {*} engine @param {*} module @param {Array<{name: string, stored: number}>} writes */
function performEngineWrites(engine, module, writes) {
  const rejected = replayParameterWrites(writes.map(({name, stored}) => ({name, value: stored})),
    (name, value) => engine.setParameter(name, value), module.ParamSetResult);
  const refusal = rejected[0];
  return refusal ? `"${refusal.name}" was refused: ${enumConstantName(module.ParamSetResult, refusal.result)}` : null;
}

/** @param {*} descriptor @param {string} parameterId @param {*[]} definitions */
export function documentControlFor(descriptor, parameterId, definitions) {
  const binding = documentModulationBinding(descriptor, parameterId);
  return binding && definitions.find((definition) => definition.resource === binding.resource
    && definition.id === binding.id);
}

/** @param {*} definition @param {*} value @returns {*|string|null} */
function resolveDocumentWrite(definition, value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return `"${definition.id}" has no numeric value`;
  if (definition.readonly) return snapshotValueEqual(value, definition.value)
    ? null : `"${definition.id}" must match the fixed build's value ${definition.value}`;
  return {resource: definition.resource, id: definition.id, stored: value};
}

/** @param {*} engine @param {*} module @param {*[]} writes @returns {string|null} */
function performDocumentWrites(engine, module, writes) {
  for (const {resource, id, stored} of writes) {
    const result = engine.setDocumentParameter(resource, id, stored);
    if (result !== module.ParamSetResult.APPLIED)
      return `"${resource}.${id}" was refused: ${enumConstantName(module.ParamSetResult, result)}`;
  }
  return null;
}

/**
 * Resolves fixed-build values before any engine or document write is performed.
 * @param {Record<string, *>} values
 * @param {ParameterDefinition[]} definitions
 * @param {*[]} documentDefinitions
 * @param {*} descriptor
 * @param {(id: string) => {name: string|null, refusal: string|null}} resolveControl
 * @param {(id: string, control: {name: string|null, refusal: string|null}) => boolean} skip
 * @returns {{writes: Array<{name: string, stored: *}>, documentWrites: *[], refusal: string|null}}
 */
function resolveFixedWrites(values, definitions, documentDefinitions, descriptor, resolveControl, skip) {
  const writes = [];
  const documentWrites = [];
  for (const [id, value] of Object.entries(values)) {
    const control = resolveControl(id);
    if (skip(id, control)) continue;
    if (control.refusal) {
      const definition = documentControlFor(descriptor, id, documentDefinitions);
      if (!definition) return {writes, documentWrites, refusal: control.refusal};
      const write = resolveDocumentWrite(definition, value);
      if (typeof write === 'string') return {writes, documentWrites, refusal: write};
      if (write) documentWrites.push(write);
    } else if (control.name !== null) {
      const write = resolveParameterWrite(definitions, control.name, value);
      if (typeof write === 'string') return {writes, documentWrites, refusal: write};
      writes.push(write);
    }
  }
  return {writes, documentWrites, refusal: null};
}

/**
 * @param {import('../../../generated/holosphere_wasm.js').HolosphereEngine} engine @param {import('../../../generated/holosphere_wasm.js').HolosphereModule} module @param {CompiledDocument} compiled
 * @param {Record<string, *>} values - Values from the selected document preset.
 * @param {Set<string>} baked - The topology fields the effect bakes in.
 * @param {Set<string>} derived - Validated fields computed by the fixed effect.
 * @param {*} catalog
 * @returns {string|null} Refusal reason, or null once every writable value is written.
 *   Baked and derived values are skipped; an unregistered id refuses before any write.
 */
function applyDocumentValues(engine, module, compiled, values, baked, derived, catalog) {
  const definitions = engine.getParameterDefinitions();
  const resolved = resolveFixedWrites(values, definitions,
    engine.getDocumentParameterDefinitions?.() ?? [], compiled.document.descriptor,
    (id) => compiledControlFor(id, definitions, baked, compiled.document.descriptor, catalog),
    (id) => derived.has(id) || isUnusedPlanarParameter(compiled.document.descriptor,
      compiled.document.preset_bank.presets, id));
  return resolved.refusal ?? performEngineWrites(engine, module, resolved.writes)
    ?? performDocumentWrites(engine, module, resolved.documentWrites);
}

/**
 * Applies one authored preset to a matching concrete fixed-pipeline effect.
 * @param {import('../../../generated/holosphere_wasm.js').HolosphereEngine} engine
 * @param {import('../../../generated/holosphere_wasm.js').HolosphereModule} module
 * @param {CompiledDocument} compiled
 * @param {string} presetId
 * @param {string[]} referencePresetIds
 * @param {Set<string>} baked - The topology fields the effect bakes in.
 * @param {(descriptor: *, parameterId: string, values: *) => *} deriveBinding - Compiler binding resolver.
 * @param {*} [catalog] - Operator fields used by the native controls.
 * @returns {string|null} Refusal reason, or null once applied.
 */
export function applyFixedShaderDocument(engine, module, compiled, presetId,
  referencePresetIds, baked, deriveBinding, catalog = null) {
  const referenceId = referencePresetIds.includes(presetId)
    ? presetId : referencePresetIds[0];
  if (typeof referenceId !== 'string') return 'the effect has no reference preset';
  const preset = compiled.document.preset_bank.presets
    .find((/** @type {*} */ candidate) => candidate.preset_id === presetId);
  if (!preset) return `the document has no preset "${presetId}"`;
  const values = preset.values ?? {};
  const derived = new Set();
  const definitions = engine.getParameterDefinitions();
  for (const parameterId of Object.keys(values)) {
    const binding = deriveBinding(compiled.document.descriptor, parameterId, values);
    if (!binding) continue;
    const control = compiledControlFor(parameterId, definitions, baked, compiled.document.descriptor, catalog);
    if (liveDerivedControl(parameterId, control, definitions, binding,
      compiled.document.descriptor, catalog)) continue;
    if (!binding.valid)
      return `"${parameterId}" must match the fixed build's derived value ${binding.expected}`;
    derived.add(parameterId);
  }
  if (engine.selectPresetById?.(referenceId) !== true)
    return `the engine refused reference preset "${referenceId}"`;
  return applyDocumentValues(engine, module, compiled, values, baked, derived, catalog);
}

/** Resolves coupled modulation and fragment-read edits into one preset write.
 * @param {string} parameterId Edited parameter id.
 * @param {*} value Edited value.
 * @param {*} descriptor Current chain descriptor.
 * @param {Readonly<Record<string, *>>} presetValues Current preset values.
 * @param {(id: string) => *} defaultOf Default of a parameter the preset omits.
 * @returns {Record<string, *>} Values to commit atomically. */
function stageEditValues(parameterId, value, descriptor, presetValues, defaultOf) {
  const previousValue = (/** @type {string} */ id) => presetValues[id] ?? defaultOf(id);
  const values = { [parameterId]: value,
    ...fragmentReadCoupling(descriptor.chain, parameterId, value, previousValue) };
  const label = labelOf(parameterId);
  const field = fieldOf(parameterId);
  const modulated = descriptor.chain.some((/** @type {*} */ entry) =>
    entry.label === label && entry.operator === MODULATION_OPERATOR);
  if (modulated) {
    const valueOf = (/** @type {string} */ field) => {
      const id = `${label}.${field}`;
      return values[id] ?? previousValue(id);
    };
    if (field === 'modulation-source' && Object.keys(modulationBandClamps(valueOf)).length > 0)
      values[`${label}.modulation-evaluation`] = 'direct';
    if (field === 'pattern-noise-variant' && value === 'configured-single') {
      values[`${label}.pattern-noise-basis`] = 'simplex';
      values[`${label}.pattern-contrast`] = 0;
    }
    if (field === 'modulation-mechanic') {
      const limits = modulationValueLimits('modulation-amount', valueOf);
      if (limits) {
        const amount = Number(valueOf('modulation-amount') ?? 0);
        values[`${label}.modulation-amount`] = Math.max(limits.min, Math.min(limits.max, amount));
      }
    }
    if (field === 'modulation-evaluation') {
      for (const [band, limit] of Object.entries(modulationBandClamps(valueOf)))
        values[`${label}.${band}`] = limit;
    }
  }
  const resolvedValue = (/** @type {string} */ id) => values[id] ?? previousValue(id);
  const palette = descriptor.chain.find((/** @type {*} */ entry) => entry.operator === PALETTE_OPERATOR);
  if (palette && mappingRepeatsWholeNumber(descriptor.chain, resolvedValue)) {
    const repeatId = `${palette.label}.mapping-frequency`;
    if (parameterId !== repeatId && mappingRepeatsWholeNumber(descriptor.chain, previousValue))
      return values;
    const current = Number(resolvedValue(repeatId));
    if (Number.isFinite(current)) {
      const snapped = snapWholeMappingRepeats(current);
      if (snapped !== current) values[repeatId] = snapped;
    }
  }
  return values;
}

/** Creates stage-edit admission and engine-write routing.
 * @param {{state: import('./shader_document_state.js').EditorState,
 * linkWriter: ReturnType<typeof import('./shader_deeplink.js').createShaderLinkWriter>,
 * parameterLive: (id: string) => boolean, getEngine: () => *, getModule: () => *,
 * getAnimationsPaused: () => boolean|null,
 * engineControlName: (id: string, definitions: ParameterDefinition[]) => {name: string|null, refusal: string|null},
 * restoreAnimationsPaused: (paused: boolean|null) => void, invalidate: () => void,
 * announce: (message: string) => void, syncParity: (values: Record<string, *>) => boolean,
 * applyPreset: (preset: string) => boolean, showParityDropStatus: () => void,
 * showPreviewStatus: (values: Record<string, *>) => void, status: HTMLOutputElement,
 * markHalted: (error: unknown) => void, showError: (message: string) => void}} dependencies */
export function createShaderStageEditor({state, linkWriter, parameterLive, getEngine, getModule,
  getAnimationsPaused, engineControlName, restoreAnimationsPaused, invalidate, announce,
  syncParity, applyPreset, showParityDropStatus, showPreviewStatus, status, markHalted, showError}) {
  /** @param {{parameterId: string, value: *, values: Record<string, *>, presetValues: Readonly<Record<string, *>>, descriptor: *, compiledSide: boolean, addsDeclaration: boolean, coupled: boolean, onCompiledWrites: () => void}} edit
   * @returns {import('./chain_document_store.js').EditResult} */
  const admitStageValues = ({parameterId, value, values, presetValues, descriptor,
    compiledSide, addsDeclaration, coupled, onCompiledWrites}) => {
    if (addsDeclaration && compiledSide) return { ok: true };
    const engine = getEngine();
    const module = getModule();
    if (!engine || !module) return { ok: true };
    const definitions = engine.getParameterDefinitions();
    const control = engineControlName(parameterId, definitions);
    const paused = getAnimationsPaused();
    let refusal = control.refusal;
    const entries = coupled && !compiledSide
      ? Object.entries(values).filter(([id]) => engineControlName(id, definitions).name !== null)
      : [];
    if (compiledSide || (refusal === null && (entries.length || control.name !== null))) {
      if (entries.length) {
        const written = writeChainParameters(engine, module, definitions, entries);
        refusal = written.refusal;
        if (written.code !== null)
          refusal = `"${parameterId}" was refused: ${enumConstantName(module.ParamSetResult, written.code)}`;
      } else if (compiledSide) {
        state.cachedDocumentDefinitions = null;
        const resolved = resolveFixedWrites(values, definitions,
          engine.getDocumentParameterDefinitions?.() ?? [], descriptor,
          (id) => engineControlName(id, definitions),
          (id, control) => {
            const binding = state.compiler.fixedDerivedBinding?.(descriptor, id, {...presetValues, ...values});
            return Boolean(binding && !liveDerivedControl(id, control, definitions, binding,
              descriptor, state.operatorCatalog));
          });
        refusal = resolved.refusal;
        if (refusal === null) {
          onCompiledWrites();
          refusal = performEngineWrites(engine, module, resolved.writes)
            ?? performDocumentWrites(engine, module, resolved.documentWrites);
        }
      } else if (control.name !== null) {
        const write = resolveParameterWrite(definitions, control.name, value);
        refusal = typeof write === 'string' ? write : performEngineWrites(engine, module, [write]);
      }
    }
    restoreAnimationsPaused(paused);
    invalidate();
    return refusal ? { ok: false, diagnostics: [{
      severity: 'error', phase: 'apply', code: 'ENGINE_REFUSAL',
      path: parameterId, message: refusal,
    }] } : { ok: true };
  };

  /**
   * Routes an inline stage-control edit into the active preset: the document is
   * the source of truth and the engine write is its side effect.
   * @param {string} parameterId - The edited parameter's id.
   * @param {*} value - The document value: a number, or an enum8 option id.
   * @returns {boolean}
   */
  const writeStageEdit = (parameterId, value) => {
    if (!parameterLive(parameterId)) return false;
    try {
      if (state.chainUi === null || state.active === null || state.active.presetId === null) return false;
      const presetId = state.active.presetId;
      const compiledSide = state.active.compiledSide;
      const store = state.chainUi.store;
      const presetValues = store.presetValuesView(presetId);
      if (presetValues === null) return false;
      const descriptor = { chain: store.chainView() };
      const defaultOf = (/** @type {string} */ id) => store.parameterDeclarations()
        .find((parameter) => parameter.id === id)?.default;
      const values = stageEditValues(parameterId, value, descriptor, presetValues, defaultOf);
      const addsDeclaration = Object.keys(values).some(id => !store.declares(id));
      const coupled = Object.keys(values).length > 1;
      let compiledWritesStarted = false;
      const admit = () => admitStageValues({parameterId, value, values, presetValues, descriptor,
        compiledSide, addsDeclaration, coupled,
        onCompiledWrites: () => { compiledWritesStarted = true; }});
      const result = store.setPresetValues(presetId, values, admit);
      if (!result.ok) {
        const diagnostic = result.diagnostics[0];
        if (compiledSide && compiledWritesStarted && diagnostic.code === 'ENGINE_REFUSAL')
          applyPreset(presetId);
        announce(diagnostic.code === 'ENGINE_REFUSAL' ? diagnostic.message
          : `"${parameterId}" was refused: ${diagnostic.message}`);
        return false;
      }
      linkWriter.releaseOriginalLink();
      let applied = true;
      const dropped = syncParity(values);
      if (addsDeclaration || dropped) {
        applied = applyPreset(state.active.presetId);
        if (dropped && applied) {
          state.rebuildAfterParameterCommit = true;
          showParityDropStatus();
        }
      }
      if (coupled) state.chainUi.strip.syncParameterValues(values);
      state.chainUi.strip.syncHistory();
      if (applied && status.dataset.status === 'error') showPreviewStatus(values);
      linkWriter.schedule();
      return true;
    } catch (error) {
      markHalted(error);
      showError(`The preview edit failed: ${errorDetail(error)}`);
      return false;
    }
  };
  return {writeStageEdit};
}
