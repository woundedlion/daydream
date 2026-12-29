/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {TILING_OPERATOR} from '../../../generated/shader/shader_workbench.mjs';
import {createPresetRail} from './chain_preset_rail.js';
import {createPresetTransport, primesSource} from './chain_preset_transport.js';
import {getChainSnapshot, restoreChainSnapshot} from '../../engine/workbench_bindings.js';
import {labelOf} from '../../shared/shader_parameter_rules.js';
import {departureForSample, writeChainParameters} from './chain_apply.js';
import {enumConstantName} from '../../effects/param_sync.js';

/** @typedef {import('./chain_preset_rail.js').PromotionIssue} PromotionIssue */

/** @param {{
 * state: import('./shader_document_state.js').DocumentControllerState,
 * doc: Document, mount: HTMLElement|null,
 * getEngine: () => *, getModule: () => *, definitions: () => import('./chain_apply.js').ParameterDefinition[],
 * adopt: (id: string) => void, snap: (id: string) => boolean, choose: (id: string) => void,
 * setCompiledEdgeActive: (active: boolean) => void,
 * setCompiledTransitionPaused: (paused: boolean) => void,
 * onEdit: (result: import('./chain_document_store.js').EditResult, id?: string) => void,
 * showChainPanel: () => void,
 * announce: (message: string, title?: string) => void, requestFrame: () => void
 * }} deps */
export function createShaderPresetEditor({state, doc, mount, getEngine, getModule,
  definitions, adopt, snap, choose, onEdit, showChainPanel, announce, requestFrame,
  setCompiledEdgeActive, setCompiledTransitionPaused}) {
  const store = () => state.chainUi?.store ?? null;
  const preset = () => state.active?.presetId ?? null;
  /** @type {Record<string, *>} */
  let liveValues = {};
  /** @type {Record<string, import('./chain_param_rows.js').EnumPreview>|null} */
  let liveEnums = null;
  /** @type {ReturnType<typeof getChainSnapshot>} */
  let origin = null;
  let heldFrame = -1;

  const transport = createPresetTransport({
    bank: () => store()?.presetBankView() ?? null, preset, snap, adopt, announce,
    setTransitionPaused(paused) {
      if (state.active?.compiledSide) setCompiledTransitionPaused(paused);
    },
    replaySeek: () => state.active?.compiledSide === true,
    start() {
      if (state.active?.compiledSide === true) {
        setCompiledEdgeActive(true);
        return true;
      }
      origin = getChainSnapshot(getEngine());
      if (!origin) announce('The engine could not capture the outgoing preset.');
      return origin !== null;
    },
    evaluate(edge, frame, seek) {
      const current = store();
      if (!current || !state.active) return false;
      if (state.active.compiledSide && frame === 1) {
        const order = current.presetBankView().choreography.generated_order;
        if (getEngine()?.startPresetTransition?.(order.indexOf(edge.from), order.indexOf(edge.to)) !== true) {
          announce('The compiled effect refused this transition.');
          return false;
        }
      }
      const document = current.compile().document;
      /** @param {number} index @returns {import('./chain_apply.js').TransitionSample} */
      const sampleAt = (index) => state.compiler.evaluateTransition(document.descriptor, document.preset_bank,
        edge.from, edge.to, index, state.operatorCatalog);
      const sample = sampleAt(frame);
      const {values} = sample;
      if (!state.active.compiledSide) {
        const engine = getEngine();
        const module = getModule();
        if (!engine || !module) return false;
        const first = primesSource(edge) ? 0 : 1;
        const forward = seek && heldFrame >= first && frame > heldFrame;
        if (!forward && (seek || frame === first)) {
          if (!origin) {
            if (!snap(edge.from)) return false;
            origin = getChainSnapshot(engine);
          }
          const snapshot = origin && {...origin, animationsPaused: engine.getAnimationsPaused()};
          if (!snapshot || restoreChainSnapshot(engine, module, snapshot) !== module.ChainSnapshotRestoreResult.APPLIED) {
            snap(edge.from);
            announce('The engine could not restore the outgoing preset.');
            return false;
          }
        }
        const bypassed = new Set(current.bypassedLabels());
        const params = definitions();
        const begin = forward ? heldFrame + 1 : seek ? Math.min(frame, first) : frame;
        for (let index = begin; index <= frame; ++index) {
          const step = index === frame ? sample : sampleAt(index);
          const {sourceMorph, modulationMorphs, paletteMorph, segue, adopted, freeze_outgoing} = step;
          if (index > 0 && index < frame && freeze_outgoing && segue !== 'LERP' && segue !== 'CIRCLE' && !adopted) continue;
          const entries = Object.entries(step.values).filter(([id]) => !bypassed.has(labelOf(id)));
          const written = writeChainParameters(engine, module, params, entries, {
            departure: departureForSample(step, seek && index === frame),
            ...(sourceMorph && !bypassed.has(sourceMorph.instance) ? {sourceMorph} : {}),
            modulationMorphs: modulationMorphs?.filter((layer) => !bypassed.has(layer.instance)) ?? [],
            ...(paletteMorph && !bypassed.has(paletteMorph.instance) ? {paletteMorph} : {}),
          });
          if (written.refusal !== null || written.code !== null) {
            const message = written.refusal ?? ('The engine refused this frame (' + enumConstantName(module.ParamSetResult, written.code) + ').');
            if (!module.HS_MODULE_DEAD) snap(edge.from);
            announce(message);
            return false;
          }
        }
        heldFrame = seek ? frame : -1;
      }
      const sourceValues = current.presetValuesView(edge.from);
      const targetValues = current.presetValuesView(edge.to);
      liveEnums = {};
      liveValues = {};
      for (const [id, value] of Object.entries(values)) {
        if (value !== null && typeof value === 'object') {
          const blend = /** @type {Required<import('./chain_param_rows.js').EnumPreview>} */ (value);
          liveEnums[id] = blend;
          liveValues[id] = blend.mix < 1 ? blend.from : blend.to;
        } else {
          liveValues[id] = value;
          if (typeof value === 'string' && typeof sourceValues?.[id] === 'string' && typeof targetValues?.[id] === 'string')
            liveEnums[id] = {from: sourceValues[id], to: targetValues[id]};
        }
      }
      return true;
    },
    update(preview) {
      const current = store();
      const id = preset();
      if (preview) state.chainUi?.strip.showTransitionValues(liveValues, liveEnums, preview.playing);
      else {
        setCompiledEdgeActive(false);
        origin = null;
        heldFrame = -1;
        liveValues = {};
        liveEnums = null;
        state.chainUi?.strip.showTransitionValues(id === null ? {} : current?.presetValuesView(id) ?? {}, null, false);
      }
      rail?.sync();
    },
    requestFrame,
  });

  /** @param {PromotionIssue} issue */
  function jump(issue) {
    if (issue.preset_id) choose(issue.preset_id);
    const tiling = issue.code === 'AUTHORED_TILING_TOPOLOGY'
      ? store()?.chainView().find((stage) => stage.operator === TILING_OPERATOR) : undefined;
    const parameterId = tiling ? `${tiling.label}.output` : issue.parameter_id;
    if (parameterId) {
      showChainPanel();
      state.chainUi?.strip.focusParameter(parameterId);
      return;
    }
    const from = issue.from ?? issue.preset_id;
    if (from) {
      const edge = [...(mount?.querySelectorAll('.shader-preset-edge') ?? [])]
        .find((element) => element.getAttribute('data-from') === from
          && (!issue.to || element.getAttribute('data-to') === issue.to));
      if (edge) {
        const duration = issue.code === 'DEPARTURE_OUTLASTS_DWELL'
          && Array.from(edge.querySelectorAll('input')).find((input) => input.dataset.railFocus === 'duration');
        (duration || edge.querySelector('select') || edge.querySelector('button'))?.focus();
        return;
      }
      const offRail = /** @type {HTMLElement|undefined} */ ([...(mount?.querySelectorAll('[data-offrail]') ?? [])]
        .find((element) => element.getAttribute('data-from') === issue.from
          && element.getAttribute('data-to') === issue.to));
      if (offRail) {
        offRail.focus();
        return;
      }
    }
    doc.getElementById('shader-preset-dwell')?.focus();
  }

  /** @param {ReadonlyArray<{label: string, operator: string, source_morph?: boolean}>} chain */
  function promotionPolicies(chain) {
    const official = state.active?.official && state.sourceCatalog.get(state.active.official.effectId);

    // Renamed stages and edited defaults change the digest. For imported chains
    // only assume capabilities shared by every matching compiled pipeline.
    const matches = official ? [official] : Array.from(state.sourceCatalog.values()).filter((entry) => {
      const candidate = entry.compiled.document.descriptor.chain;
      return candidate.length === chain.length && chain.every((slot, index) =>
        slot.operator === candidate[index].operator
        && Boolean(slot.source_morph) === Boolean(candidate[index].source_morph));
    });
    return {
      authoredTopology: matches.length > 0 && matches.every((entry) => entry.authoredTopology === true),
      authoredPalette: matches.length > 0 && matches.every((entry) => entry.authoredPalette === true),
      /** @param {{label: string}} slot */
      hasAuthoredAffine(slot) {
        const index = chain.findIndex(({label}) => label === slot.label);
        return index >= 0 && matches.length > 0 && matches.every(({compiled}) => {
          const candidate = compiled.document.descriptor.chain[index];
          if (candidate?.operator !== chain[index].operator) return false;
          const bank = /** @type {import('./chain_preset_bank.js').Bank} */ (compiled.document.preset_bank);
          const field = `${candidate.label}.path-length`;
          return bank.presets.some((preset) =>
            preset.values[field] !== bank.presets[0].values[field]);
        });
      },
    };
  }

  /** @returns {PromotionIssue[]} */
  function diagnostics() {
    const document = store()?.document();
    if (!document) return [];
    return state.compiler.promotionDiagnostics(document, {
      catalog: state.operatorCatalog,
      ...promotionPolicies(document.descriptor.chain),
    });
  }

  const rail = mount ? createPresetRail({doc, mount, store, preset, choose, edit: onEdit,
    transport, catalog: () => state.operatorCatalog, diagnostics, jump,
  }) : null;

  return {
    transport,
    stopPreviewForEdit: () => { if (transport.inProgress()) transport.stop(); },
    render: () => rail?.render(),
    reset: transport.clear,
    destroy: () => rail?.destroy(),
  };
}
