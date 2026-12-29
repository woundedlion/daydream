/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { canonicalEffectId, effectDisplayName } from "../../effects/effect_identity.js";
import { engineHalted } from '../../shared/engine_halt.js';
import { callWorkbenchBinding, getChainSnapshot, restoreChainSnapshot, shaderChainCatalog } from '../../engine/workbench_bindings.js';
import {presetLabel} from './chain_presentation.js';
import {labelOf} from '../../shared/shader_parameter_rules.js';
import { errorDetail } from '../../shared/banner.js';
import { applyChainDocument } from './chain_apply.js';
import {
  createChainDocumentStore, documentFromChainSnapshot, scratchChainDocument,
} from './chain_document_store.js';
import { createChainStrip } from './chain_strip.js';
import * as composedRoster from '../../../generated/shader/composed_effect_roster.mjs';
import { bakedTopologyFields } from '../../../generated/shader/shader_workbench.mjs';
import { CHAIN_SNAPSHOT_STORAGE_KEY } from '../../effects/effect_persistence.js';
import { copyToClipboard } from '../../shared/copy_text.js';
import { downloadBlob } from '../../shared/download_file.js';
import {
  decodeShaderStateHash,
} from './shader_deeplink.js';

import {createShaderStageEditor, compiledControlFor, documentControlFor, applyFixedShaderDocument, snapshotValueEqual} from './shader_document_edits.js';
import {CHAIN_EFFECT, SCRATCH_FILENAME, createShaderDocumentLoader, createShaderDocumentLinks, diagnosticText} from './shader_document_loader.js';
import {createShaderDocumentPersistence} from './shader_document_persistence.js';
import {createShaderPresetEditor} from './shader_preset_editor.js';
import {createDocumentControllerState} from './shader_document_state.js';
export {applyFixedShaderDocument};

export { SHADER_LINK_DEBOUNCE_MS, SHADER_LINK_MAX_WAIT_MS } from './shader_deeplink.js';

const PATTERN_CATALOG_URL = '../../../generated/shader/patterns/catalog.json';
const CATALOG_URL = '../../../generated/shader/engine_catalog.json';
const CATALOG_REQUEST_DEADLINE_MS = 90_000;

// Digest characters the toolbar shows; the button copies all of it.
const DIGEST_ABBREVIATION = 12;

/** @typedef {import('./chain_apply.js').ParameterDefinition} ParameterDefinition */
/** @typedef {import('./chain_apply.js').CompiledDocument} CompiledDocument */
/** @typedef {import('./shader_document_state.js').OfficialDocument} OfficialDocument */
/** @typedef {import('./shader_document_state.js').ActiveDocument} ActiveDocument */

/**
 * Owns document import, validation, preview selection, editing, and export UI.
 * @param {{doc: Document, getEngine: () => *, getModule: () => *,
 * selectEffect: (effect: string) => boolean,
 * syncEffectGui: () => void, invalidate: () => void,
 * requestPreviewFrame?: () => void,
 * getAnimationsPaused?: () => boolean|null,
 * setAnimationsPaused?: (paused: boolean) => void,
 * setParamFilter?: (filter: {external: true}|null) => void,
 * onOriginalLinkReleased?: () => void,
 * fetchText?: (url: string) => Promise<string>, importCompiler?: () => Promise<*>,
 * copyText?: (source: string) => Promise<boolean>, download?: (filename: string, source: string) => void,
 * initialEffect?: string|null, win?: *}} dependencies - initialEffect is the effect the
 *   page was opened on, which init() honors when it names a catalog source.
 */
export function createShaderDocumentController({
  doc,
  getEngine: readEngine,
  getModule,
  selectEffect: readSelectEffect,
  syncEffectGui,
  invalidate,
  requestPreviewFrame = invalidate,
  getAnimationsPaused: readAnimationsPaused = () => null,
  setAnimationsPaused = () => {},
  setParamFilter = () => {},
  onOriginalLinkReleased = () => {},
  fetchText = async (url) => {
    const assetUrl = new URL(url, import.meta.url);
    const response = await fetch(assetUrl, {
      cache: 'no-cache', signal: AbortSignal.timeout(CATALOG_REQUEST_DEADLINE_MS),
    });
    if (!response.ok)
      throw new Error(`${response.status} ${response.statusText} (${assetUrl.pathname})`);
    return response.text();
  },
  importCompiler = () => import('../../../generated/shader/shader_workbench.mjs'),
  copyText = copyToClipboard,
  download = (filename, source) => downloadBlob(doc, new Blob([source], { type: 'application/json' }), filename),
  initialEffect = null,
  win = globalThis,
}) {
  /** @param {unknown} error */
  const markHalted = (error) => {
    const module = getModule();
    const halted = engineHalted(error, module);
    if (module && halted) module.HS_MODULE_DEAD = true;
    return halted;
  };
  const selectEffect = (/** @type {string} */ effect) => {
    const module = getModule();
    if (module?.HS_MODULE_DEAD) return false;
    try { return readSelectEffect(effect); }
    catch (error) {
      markHalted(error);
      throw error;
    }
  };
  const getEngine = () => getModule()?.HS_MODULE_DEAD ? null : readEngine();
  const getAnimationsPaused = () => getModule()?.HS_MODULE_DEAD ? null : readAnimationsPaused();
  const sourceSelect = /** @type {HTMLSelectElement|null} */ (
    doc.getElementById('shader-document-select'));
  const presetSelect = /** @type {HTMLSelectElement|null} */ (
    doc.getElementById('shader-preset-select'));
  const openButton = /** @type {HTMLButtonElement|null} */ (
    doc.getElementById('shader-document-open'));
  const exportButton = /** @type {HTMLButtonElement|null} */ (
    doc.getElementById('shader-document-export'));
  const saveAsButton = /** @type {HTMLButtonElement|null} */ (
    doc.getElementById('shader-document-save-as'));
  const clearButton = /** @type {HTMLButtonElement|null} */ (
    doc.getElementById('shader-document-clear'));
  const fileInput = /** @type {HTMLInputElement|null} */ (
    doc.getElementById('shader-document-file'));
  const status = /** @type {HTMLOutputElement|null} */ (
    doc.getElementById('shader-document-status'));
  const notice = doc.getElementById('shader-document-notice');
  const errorNotice = doc.getElementById('shader-document-error');
  const digestButton = /** @type {HTMLButtonElement|null} */ (
    doc.getElementById('shader-document-digest'));
  const parityToggle = /** @type {HTMLButtonElement|null} */ (
    doc.getElementById('shader-parity-toggle'));
  const animationToggle = /** @type {HTMLButtonElement|null} */ (
    doc.getElementById('shader-animation-toggle'));
  if (!sourceSelect || !presetSelect || !openButton || !exportButton || !saveAsButton || !clearButton
      || !fileInput || !status) return null;
  const stripMount = doc.getElementById('chain-strip');
  const railMount = doc.getElementById('shader-preset-rail');

  /** @param {HTMLElement} panel @param {Element|null} toggle @param {boolean} visible */
  const setPanelVisible = (panel, toggle, visible) => {
    panel.hidden = !visible;
    toggle?.setAttribute('aria-expanded', String(visible));
  };

  const header = doc.getElementById('shader-toolbar')?.parentElement;
  /** @type {Element|null} */
  let chainToggle = null;
  /** @type {{toggle: Element, onToggle: () => void}[]} */
  const panelToggles = [];
  for (const toggle of Array.from(header?.querySelectorAll('.shader-panel-toggle') ?? [])) {
    const panel = doc.getElementById(toggle.getAttribute('aria-controls') ?? '');
    if (!panel) continue;
    if (panel === stripMount) chainToggle = toggle;
    const onToggle = () => setPanelVisible(panel, toggle, Boolean(panel.hidden));
    toggle.addEventListener('click', onToggle);
    panelToggles.push({toggle, onToggle});
  }

  const state = createDocumentControllerState();
  let selectedSource = '';
  let sourceRequest = 0;
  /** @type {Set<string>} The catalog's topology fields, once it has loaded. */
  let bakedFields = new Set();

  /** @param {string} message @param {boolean} error @param {string} [title] */
  const writeStatus = (message, error, title = '') => {
    if (notice) notice.textContent = error ? '' : message;
    if (errorNotice) errorNotice.textContent = error ? message : '';
    status.dataset.status = error ? 'error' : 'ok';
    status.textContent = message;
    status.title = title;
  };
  /** @param {string} message */
  const showStatus = (message) => writeStatus(message, false);
  const showParityDropStatus = () => showStatus(
    'The edit changed the descriptor or preset bank. Preview is back on the interpreter and the parity toggle is disarmed.');
  /** @param {string} message @param {string} [title] */
  const showError = (message, title) => writeStatus(message, true, title);
  /** @param {string} detail Refusal text, with or without its closing period. */
  const showLinkError = (detail) =>
    showError(`The shader link could not be restored: ${detail.replace(/\.$/, '')}.`);

  // An empty message clears both announcements.
  /** @param {string} message */
  const announce = (message) => writeStatus(message, message !== '');

  const liveCompile = () => state.chainUi?.store.compile() ?? state.active?.compiled;
  const liveDigest = () => liveCompile()?.descriptor_digest;
  /** @param {Record<string, *>} [editedValues] Accepted values in the active preset. */
  const parityArmed = (editedValues) => {
    const official = state.active?.official;
    if (official?.presetBankDigest === undefined) return false;
    if (editedValues) {
      const reference = state.sourceCatalog.get(official.effectId)?.compiled;
      if (reference?.preset_bank_digest === official.presetBankDigest) {
        const bank = /** @type {import('./chain_preset_bank.js').Bank} */ (reference.document.preset_bank);
        const preset = bank.presets.find(({preset_id}) => preset_id === state.active?.presetId);
        if (!preset || Object.entries(editedValues).some(([id, value]) => !snapshotValueEqual(preset.values[id], value)))
          return false;
      }
    }
    const compiled = liveCompile();
    return compiled?.descriptor_digest === official.descriptorDigest
      && compiled?.preset_bank_digest === official.presetBankDigest;
  };

  /**
   * Repaints the parity toggle and, once a descriptor edit has broken the
   * match, returns the preview to the interpreter so the render is the document
   * being edited.
   * @param {Record<string, *>} [editedValues] Accepted values in the active preset.
   * @returns {boolean} Whether the compiled build was dropped.
   */
  const syncParity = (editedValues) => {
    const armed = parityArmed(editedValues);
    const dropped = !armed && state.active?.compiledSide === true;
    if (dropped && state.active) {
      state.active.compiledSide = false;
      selectEffect(CHAIN_EFFECT);
    }
    if (parityToggle) {
      parityToggle.disabled = !armed;
      parityToggle.setAttribute('aria-pressed', String(state.active?.compiledSide === true));
    }
    return dropped;
  };

  /**
   * Repaints the toolbar digest.
   * @returns {void}
   */
  const showDigest = () => {
    if (!digestButton) return;
    const digest = liveDigest();
    digestButton.dataset.digest = digest ?? '';
    digestButton.textContent = digest ? digest.slice(0, DIGEST_ABBREVIATION) : '—';
    digestButton.setAttribute('aria-label', `Copy the descriptor digest ${digestButton.textContent}`);
    digestButton.disabled = !digest;
  };

  /** @type {boolean|null} User setting while the rail drives the compiled edge. */
  let edgePauseSetting = null;
  const pauseSetting = () => {
    const paused = getAnimationsPaused();
    return paused === null ? null : edgePauseSetting ?? paused;
  };
  const showAnimationState = () => {
    if (!animationToggle) return;
    const paused = pauseSetting();
    animationToggle.disabled = paused === null;
    animationToggle.setAttribute('aria-pressed', String(paused === true));
  };

  /** @param {CompiledDocument} compiled */
  const populatePresets = (compiled) => {
    presetSelect.replaceChildren();
    for (const [index, id] of compiled.document.preset_bank.choreography.generated_order.entries()) {
      const option = doc.createElement('option');
      option.value = id;
      option.textContent = presetLabel(index);
      presetSelect.appendChild(option);
    }
    presetSelect.disabled = presetSelect.options.length === 0;
  };

  /** @param {Record<string, *>} [editedValues] Accepted values in the active preset. */
  const showPreviewStatus = (editedValues) => {
    if (!state.active) return;
    const title = state.active.compiled.document.effect_metadata?.display_name
      ?? state.active.compiled.document.document_id;
    const preset = presetSelect.selectedOptions[0]?.textContent ?? state.active.presetId;
    const side = !parityArmed(editedValues) ? ''
      : state.active.compiledSide ? ' · compiled build' : ' · interpreter';
    showStatus(`${title} · ${preset}${side}`);
  };

  /** @param {boolean|null} paused - Pause state to restore. */
  const restoreAnimationsPaused = (paused) => {
    if (paused !== null) {
      setAnimationsPaused(paused);
      syncEffectGui();
    }
    showAnimationState();
  };

  let previewMatchesPreset = false;

  /** @param {string} presetId */
  const applyPreset = (presetId) => {
    previewMatchesPreset = false;
    try {
      const engine = getEngine();
      const module = getModule();
      if (!engine || !module || !state.active) {
        showError('The preview engine is not ready.');
        return false;
      }
      // With the editor live, the store's document is authoritative and its
      // program shape carries the session bypasses.
      const store = state.chainUi?.store ?? null;
      const paused = getAnimationsPaused();
      state.cachedDocumentDefinitions = null;
      const refusal = state.active.compiledSide
        ? applyFixedShaderDocument(
          engine, module, store ? { document: store.document() } : state.active.compiled,
          presetId, state.active.referencePresetIds, bakedFields, state.compiler.fixedDerivedBinding, state.operatorCatalog)
        : applyChainDocument({
          engine, module,
          compiled: store ? { document: store.document() } : state.active.compiled,
          programShape: store ? store.programShape() : null,
          presetId, syncEffectGui, invalidate,
        });
      restoreAnimationsPaused(paused);
      if (state.active.compiledSide) {
        syncEffectGui();
        invalidate();
      }
      if (refusal) {
        showError(`Preset "${presetId}" could not be applied: ${refusal}`);
        return false;
      }
      previewMatchesPreset = true;
      state.active.presetId = presetId;
      presetSelect.value = presetId;
      state.chainUi?.strip.syncParameterRows();
      presetEditor.render();
      showPreviewStatus();
      showDigest();
      linkWriter.schedule();
      return true;
    } catch (error) {
      markHalted(error);
      showError(`The preview edit failed: ${errorDetail(error)}`);
      return false;
    }
  };

  const teardownChainUi = () => {
    presetEditor.reset();
    if (state.chainUi === null) return;
    state.chainUi.strip.destroy();
    state.chainUi = null;
    presetEditor.render();
    state.rebuildAfterParameterCommit = false;
    setParamFilter(null);
  };

  /**
   * Resolves document ids against the active engine's registered controls.
   * @param {string} parameterId - A chain parameter id.
   * @param {ParameterDefinition[]} definitions - The engine's definitions.
   * @returns {{name: string|null, refusal: string|null}} The control or refusal.
   */
  const engineControlName = (parameterId, definitions) => {
    const label = labelOf(parameterId);
    if (state.active?.compiledSide !== true) {
      return { name: state.chainUi?.store.bypassedLabels().includes(label) ? null : parameterId,
        refusal: null };
    }
    return compiledControlFor(parameterId, definitions, bakedFields, state.active.compiled.document.descriptor, state.operatorCatalog);
  };

  /** @type {ReturnType<typeof getEngine>} */
  let definitionEngine = null;
  /** @type {number|undefined} */
  let definitionGeneration;
  /** @type {ParameterDefinition[]} */
  let cachedDefinitions = [];
  const liveDefinitions = () => {
    const engine = getEngine();
    const generation = engine?.getParamGeneration?.();
    if (engine !== definitionEngine || generation !== definitionGeneration) {
      definitionEngine = engine;
      definitionGeneration = generation;
      cachedDefinitions = engine?.getParameterDefinitions() ?? [];
      state.cachedDocumentDefinitions = null;
    }
    return cachedDefinitions;
  };

  /** @param {string} parameterId @returns {boolean} */
  const parameterLive = (parameterId) => {
    if (state.active?.compiledSide !== true) return true;
    const { compiled, presetId } = state.active;
    const store = state.chainUi?.store;
    const descriptor = { chain: store?.chainView() ?? compiled.document.descriptor.chain };
    const control = engineControlName(parameterId, liveDefinitions());
    if (control.name !== null) return true;
    if (control.refusal === null) return false;
    const definition = documentControlFor(descriptor, parameterId,
      state.cachedDocumentDefinitions ??= definitionEngine?.getDocumentParameterDefinitions?.() ?? []);
    if (definition) return !definition.readonly;
    const values = (presetId === null ? null : store?.presetValuesView(presetId))
      ?? compiled.document.preset_bank.presets.find(
        (/** @type {{preset_id: string}} */ preset) => preset.preset_id === presetId)?.values ?? {};
    const binding = state.compiler.fixedDerivedBinding(descriptor, parameterId, values);
    // An edit can declare an omitted field by leaving compiled preview.
    return !binding || (!binding.unregistered && !Object.hasOwn(values, parameterId));
  };

  /**
   * Builds the pipeline strip over one document store, wiring structural
   * edits, undo and bypass toggles back through applyPreset. The effect GUI
   * panel builds none of the stage parameters.
   * @param {*} document - The compiled (valid) v2 document to edit.
   * @param {HTMLElement} container - Detached mount for the candidate editor.
   */
  const buildChainUi = async (document, container) => {
    const store = await createChainDocumentStore({
      document, catalog: state.operatorCatalog, importCompiler,
    });
    const strip = createChainStrip({
      doc,
      container,
      store,
      catalog: state.operatorCatalog,
      announce,
      onApply: () => refreshAfterEdit(undefined, false),
      presetId: () => state.active?.presetId ?? null,
      onEditParameter: writeStageEdit,
      beforeEditParameter: presetEditor.stopPreviewForEdit,
      parameterLive,
      parameterRanges: () => state.chainUi?.store === store && state.active?.compiledSide !== true
        ? callWorkbenchBinding(getEngine(), 'getShaderChainParameterRanges', [], []) : [],
      onCommitParameter: (rebuild, held) => {
        if (state.rebuildAfterParameterCommit) {
          state.rebuildAfterParameterCommit = false;
          rebuild();
        }
        presetEditor.render();
        // The scheduled write coalesces a held key's repeats.
        if (!held) void flushDeepLink();
      },
      bypassAvailable: () => state.active?.compiledSide !== true,
    });
    setParamFilter({ external: true });
    return { store, strip };
  };

  /**
   * The document as it stands: the store's once the editor is live, else the
   * load-time compile.
   * @returns {*} An isolated copy.
   */
  const currentDocument = () => state.chainUi
    ? state.chainUi.store.document()
    : structuredClone((/** @type {ActiveDocument} */ (state.active)).compiled.document);

  /**
   * The current document with editor export reductions applied when a store is active.
   * @returns {*} An isolated copy with editor bypasses and fully disabled modulation stages
   *   removed and single-kind planar sources simplified to their legacy operator in editor exports.
   * @throws {Error} If the editor export fails validation.
   */
  const exportableDocument = () => state.chainUi
    ? state.chainUi.store.exportDocument()
    : structuredClone((/** @type {ActiveDocument} */ (state.active)).compiled.document);

  /** @type {boolean|null} */
  let pauseBeforeDwellHold = null;
  const {linkWriter, flushDeepLink} = createShaderDocumentLinks({state,
    currentDocument, getEngine, win, showError, onOriginalLinkReleased,
    getAnimationsPaused: () => pauseBeforeDwellHold ?? pauseSetting(),
    includeSnapshot: () => previewMatchesPreset && !presetEditor.transport.inProgress()});

  const {writeStageEdit} = createShaderStageEditor({state, linkWriter,
    parameterLive, getEngine, getModule, getAnimationsPaused, engineControlName,
    restoreAnimationsPaused, invalidate, announce, syncParity, applyPreset,
    showParityDropStatus, showPreviewStatus, status, markHalted, showError});

  /** @param {string} [id] @param {boolean} [renderStrip] */
  const refreshAfterEdit = (id, renderStrip = true) => {
    const current = state.chainUi?.store;
    if (!current || !state.active) return;
    presetEditor.transport.clear();
    const bank = current.presetBankView();
    const target = id ?? state.active.presetId;
    const next = target !== null && current.presetValuesView(target) !== null
      ? target : bank.choreography.generated_order[0];
    linkWriter.releaseOriginalLink();
    populatePresets(current.compile());
    const dropped = syncParity();
    const changedPreset = next !== state.active.presetId;
    const applied = applyPreset(next);
    if (!applied) {
      const activeId = state.active.presetId;
      if (activeId === null || current.presetValuesView(activeId) === null) state.active.presetId = next;
      presetSelect.value = state.active.presetId ?? '';
      presetEditor.render();
      showDigest();
      linkWriter.schedule();
    }
    if (renderStrip || dropped || changedPreset) state.chainUi?.strip.render();
    if (dropped && applied) showParityDropStatus();
  };

  const presetEditor = createShaderPresetEditor({
    state, doc, mount: railMount, getEngine, getModule, definitions: liveDefinitions,
    setCompiledEdgeActive(active) {
      if (active) edgePauseSetting = getAnimationsPaused();
      else if (edgePauseSetting !== null) {
        const paused = edgePauseSetting;
        edgePauseSetting = null;
        if (getAnimationsPaused() !== null) setAnimationsPaused(paused);
        showAnimationState();
      }
    },
    setCompiledTransitionPaused(paused) {
      const current = getAnimationsPaused();
      if (current === null) return;
      if (paused && edgePauseSetting === null) pauseBeforeDwellHold = current;
      setAnimationsPaused(paused || pauseBeforeDwellHold === true);
      if (!paused) pauseBeforeDwellHold = null;
      showAnimationState();
    },
    snap: (id) => {
      const changed = id !== state.active?.presetId;
      if (!applyPreset(id)) return false;
      if (changed && linkWriter.preservesOriginalLink()) {
        linkWriter.releaseOriginalLink();
        linkWriter.schedule();
      }
      return true;
    },
    adopt: (id) => {
      if (!state.active) return;
      previewMatchesPreset = true;
      state.active.presetId = id;
      presetSelect.value = id;
      state.chainUi?.strip.render();
      presetEditor.render();
      showPreviewStatus();
      linkWriter.releaseOriginalLink();
      linkWriter.schedule();
    },
    choose: (id) => { presetSelect.value = id; onPresetChange(); },
    showChainPanel: () => { if (stripMount) setPanelVisible(stripMount, chainToggle, true); },
    onEdit: (result, id) => {
      if (!result.ok) {
        announce(result.diagnostics[0]?.message ?? 'The preset edit was refused.');
        presetEditor.render();
        return;
      }
      refreshAfterEdit(id);
    },
    announce: showError, requestFrame: requestPreviewFrame,
  });

  const {loadSource, loadLinkedSource} = createShaderDocumentLoader({
    state, linkWriter, doc, stripMount, presetSelect,
    documentActions: [exportButton, saveAsButton, clearButton],
    status, importCompiler, flushDeepLink, getEngine, getModule, selectEffect, markHalted,
    teardownChainUi, setParamFilter, populatePresets, showDigest, syncParity,
    applyPreset, buildChainUi, stopPreviewForEdit: presetEditor.stopPreviewForEdit,
    clearPreview: presetEditor.reset, renderPresetRail: presetEditor.render,
    showError, setAnimationsPaused, showAnimationState,
    syncEffectGui, invalidate, currentDocument,
    selectLoadedSource: (effect, filename, kind) => selectLoadedSource(effect, filename, kind),
  });
  const { exportShader, saveAs } = createShaderDocumentPersistence({state, win,
    flushDeepLink, currentDocument, exportableDocument, copyText, download, showStatus, showError});

  /**
   * Opens the default chain on catalog defaults through the ordinary load path.
   * @param {() => boolean} [allowAdoption] - Whether to replace the editor.
   * @returns {Promise<boolean>} Whether the scratch document is on screen.
   */
  const loadScratch = (allowAdoption) =>
    loadSource(scratchChainDocument(state.operatorCatalog), null, null, allowAdoption);

  /** @type {HTMLOptionElement | null} */
  let loadedSourceOption = null;
  /**
   * @param {string | null} effectId Catalog identity, empty for scratch, null for a file.
   * @param {string} filename Loaded document filename.
   * @param {string} kind Display label for an imported or linked document.
   */
  const selectLoadedSource = (effectId, filename, kind) => {
    loadedSourceOption?.remove();
    loadedSourceOption = null;
    if (effectId === null) {
      loadedSourceOption = doc.createElement('option');
      loadedSourceOption.value = '__loaded-document__';
      loadedSourceOption.textContent = `${kind}: ${filename}`;
      loadedSourceOption.disabled = true;
      sourceSelect.appendChild(loadedSourceOption);
    }
    sourceSelect.value = effectId ?? '__loaded-document__';
    selectedSource = sourceSelect.value;
  };

  /**
   * Adopt a chain snapshot from the page query, rolling the engine back on refusal.
   * @param {string} chainText JSON chain snapshot.
   * @returns {Promise<string>} Empty on success, else the refusal detail.
   */
  const importChainSnapshot = async (chainText) => {
    try {
      const snapshot = JSON.parse(chainText);
      const imported = documentFromChainSnapshot(snapshot, state.operatorCatalog);
      const previous = getChainSnapshot(getEngine());
      if (!await loadSource(imported))
        return status.textContent || 'the imported chain could not be adopted';
      const outcome = restoreChainSnapshot(getEngine(), getModule(), snapshot);
      if (outcome !== getModule().ChainSnapshotRestoreResult.APPLIED) {
        if (previous) restoreChainSnapshot(getEngine(), getModule(), previous);
        return 'the imported chain snapshot was rejected';
      }
      (/** @type {ActiveDocument} */ (state.active)).documentBaseline = null;
      const paused = getAnimationsPaused();
      if (paused !== null) setAnimationsPaused(paused);
      showAnimationState();
      selectLoadedSource(null, 'imported.shader.json', 'Imported');
      syncEffectGui();
      invalidate();
      showStatus('Restored the chain snapshot.');
      linkWriter.schedule();
      await flushDeepLink();
      return '';
    } catch (error) {
      markHalted(error);
      return errorDetail(error);
    }
  };

  const loadInitialSource = async () => {
    try {
      state.compiler = await importCompiler();
      const catalog = JSON.parse(await fetchText(CATALOG_URL));
      const runningCatalog = JSON.parse(shaderChainCatalog(getModule()));
      if (JSON.stringify(catalog) !== JSON.stringify(runningCatalog))
        throw new Error('Operator catalog does not match the loaded engine');
      state.operatorCatalog = catalog;
      bakedFields = bakedTopologyFields(catalog);
      const patternCatalog = JSON.parse(await fetchText(PATTERN_CATALOG_URL));
      const entries = await Promise.all(Object.entries(patternCatalog.source_documents)
        .map(async ([effectId, filename]) => {
          const source = await fetchText(`../../../generated/shader/patterns/${filename}`);
          const compiled = state.compiler.compileShaderDocument(source,
            { catalog: state.operatorCatalog });
          if (compiled.status !== 'VALID')
            throw new Error(`${filename}: ${diagnosticText(compiled)}`);
          const bank = compiled.document.preset_bank;
          return {
            effectId,
            filename,
            source,
            compiled,
            descriptorDigest: compiled.descriptor_digest,
            presetBankDigest: typeof getEngine()?.getPresetBankDigestForEffect === 'function'
              ? getEngine().getPresetBankDigestForEffect(effectId) : compiled.preset_bank_digest,
            ...composedRoster.SHADER_DOCUMENT_PROMOTION_OPTIONS?.[effectId],
            presetIds: [...bank.choreography.generated_order],
          };
        }));
      state.sourceCatalog = new Map(entries.map((entry) => [entry.effectId, entry]));
      for (const { effectId } of entries) {
        const option = doc.createElement('option');
        option.value = effectId;
        option.textContent = patternCatalog.product_group.children
          .find((/** @type {*} */ child) => child.effect_id === effectId)?.display_name
          ?? effectId;
        sourceSelect.appendChild(option);
      }
    } catch (error) {
      if (markHalted(error)) throw error;
      const detail = errorDetail(error);
      showError(`Source catalog failed to load: ${detail}`);
      return false;
    }
    let linked = null;
    let linkError = '';
    try {
      linked = await decodeShaderStateHash(win.location?.hash ?? '');
    } catch (error) {
      linkError = errorDetail(error);
    }
    if (linked) {
      if (await loadLinkedSource(linked)) return true;
      if (engineHalted(undefined, getModule())) return false;
      linkError = status.textContent || 'the linked state was refused';
    }
    if (linkError) {
      linkWriter.refuseLink();
    }
    const query = new URLSearchParams(win.location?.search ?? '');
    const chainText = query.get(`fx.${CHAIN_SNAPSHOT_STORAGE_KEY}`);
    if (!linked && !linkError && chainText !== null) {
      linkError = await importChainSnapshot(chainText);
      if (!linkError) return true;
      if (engineHalted(undefined, getModule())) return false;
      linkWriter.refuseLink();
    }
    const requested = state.sourceCatalog.get(canonicalEffectId(initialEffect ?? ''))
      ?? state.sourceCatalog.get(initialEffect ?? '');
    let loaded;
    if (requested === undefined) loaded = await loadScratch();
    else {
      loaded = await loadSource(requested.source, requested.compiled);
      if (loaded) sourceSelect.value = requested.effectId;
    }
    selectedSource = sourceSelect.value;
    if (linkError) showLinkError(linkError);
    return loaded;
  };

  const init = async () => {
    openButton.disabled = true;
    try {
      return await loadInitialSource();
    } finally {
      openButton.disabled = state.operatorCatalog === null;
    }
  };

  /** @param {string|null} effectId @param {string} filename @param {string} kind */
  const adoptLoadedSource = async (effectId, filename, kind) => {
    selectLoadedSource(effectId, filename, kind);
    linkWriter.releaseOriginalLink();
    linkWriter.schedule();
    await flushDeepLink();
  };

  const sourceChangeDocument = () => {
    state.chainUi?.strip.flushParameterEdit();
    return state.active ? JSON.stringify(currentDocument()) : null;
  };

  const allowSourceChange = (document = sourceChangeDocument()) =>
    !state.active || document === state.active.documentBaseline
    || win.confirm('Discard unexported shader edits?');

  /** @param {number} request */
  const approveSourceChange = (request) => {
    const active = state.active;
    const approvedDocument = sourceChangeDocument();
    if (!allowSourceChange(approvedDocument)) return null;
    return () => {
      if (request !== sourceRequest) return false;
      const current = sourceChangeDocument();
      return (active === state.active && current === approvedDocument)
        || allowSourceChange(current);
    };
  };

  const onClearAll = async () => {
    const request = ++sourceRequest;
    const allowAdoption = state.active && approveSourceChange(request);
    if (!allowAdoption) return;
    try {
      if (!await loadScratch(allowAdoption) || request !== sourceRequest) {
        if (request === sourceRequest) sourceSelect.value = selectedSource;
        return;
      }
      restoreAnimationsPaused(false);
      invalidate();
      await adoptLoadedSource('', SCRATCH_FILENAME, '');
    } catch (error) {
      markHalted(error);
      showError(`Could not reset the shader workbench: ${errorDetail(error)}`);
    }
  };

  const onSourceChange = async () => {
    const request = ++sourceRequest;
    const allowAdoption = approveSourceChange(request);
    if (!allowAdoption) {
      sourceSelect.value = selectedSource;
      return;
    }
    try {
      const option = sourceSelect.selectedOptions[0];
      if (!option?.value) {
        if (!await loadScratch(allowAdoption) || request !== sourceRequest) {
          if (request === sourceRequest) sourceSelect.value = selectedSource;
          return;
        }
        await adoptLoadedSource('', SCRATCH_FILENAME, '');
        return;
      }
      const entry = state.sourceCatalog.get(option.value);
      if (!entry) {
        showError(`The source catalog carries no document for "${option.value}".`);
        return;
      }
      if (!await loadSource(entry.source, entry.compiled, null, allowAdoption) || request !== sourceRequest) {
        if (request === sourceRequest) sourceSelect.value = selectedSource;
        return;
      }
      await adoptLoadedSource(entry.effectId, entry.filename, '');
    } catch (error) {
      markHalted(error);
      showError(`Could not load shader source: ${errorDetail(error)}`);
    }
  };
  const flushPresetEdits = () => {
    state.chainUi?.strip.flushParameterEdit();
    state.chainUi?.store.endValueRun();
  };

  const onPresetChange = () => {
    flushPresetEdits();
    presetEditor.transport.clear();
    if (!applyPreset(presetSelect.value)) {
      const refusal = status.textContent || 'The preset could not be applied.';
      presetSelect.value = state.active?.presetId ?? '';
      if (state.active) applyPreset(/** @type {string} */ (state.active.presetId));
      showError(refusal);
      return;
    }
    linkWriter.releaseOriginalLink();
    linkWriter.schedule();
    state.chainUi?.strip.render();
    void flushDeepLink();
  };
  const onOpen = () => fileInput.click();
  const onFileChange = async () => {
    const file = fileInput.files?.[0];
    if (!file || openButton.disabled) return;
    const request = ++sourceRequest;
    fileInput.value = '';
    try {
      state.compiler ??= await importCompiler();
      if (request !== sourceRequest) return;
      if (file.size > state.compiler.DEFAULT_LIMITS.bytes) {
        showError('The document byte limit was exceeded.');
        return;
      }
      const allowAdoption = approveSourceChange(request);
      if (!allowAdoption) return;
      const source = await file.text();
      if (request !== sourceRequest) return;
      if (!await loadSource(source, null, null, allowAdoption)) return;
      if (request === sourceRequest) await adoptLoadedSource(null, file.name, 'Imported');
    } catch (error) {
      if (request !== sourceRequest) return;
      markHalted(error);
      showError(`Could not open shader document: ${errorDetail(error)}`);
    }
  };
  const onAnimationToggle = () => {
    const paused = pauseSetting();
    if (paused === null) return;
    linkWriter.releaseOriginalLink();
    if (edgePauseSetting !== null) edgePauseSetting = !paused;
    else {
      if (pauseBeforeDwellHold !== null) pauseBeforeDwellHold = !paused;
      setAnimationsPaused(!paused);
    }
    showAnimationState();
    invalidate();
    linkWriter.schedule();
  };
  const onParityToggle = () => {
    if (state.active === null || !parityArmed()) return;
    try {
      flushPresetEdits();
      if (presetEditor.transport.inProgress()) presetEditor.transport.stop();
      const official = /** @type {OfficialDocument} */ (state.active.official);
      const compiledSide = !state.active.compiledSide;
      const effect = compiledSide ? official.effectId : CHAIN_EFFECT;
      if (!selectEffect(effect)) {
        announce(`The preview engine rejected effect "${effectDisplayName(effect)}".`);
        return;
      }
      if (compiledSide && typeof getEngine()?.getPresetBankDigest === 'function'
          && getEngine().getPresetBankDigest() !== official.presetBankDigest) {
        selectEffect(CHAIN_EFFECT);
        applyPreset(state.active.presetId ?? presetSelect.value);
        showError('The compiled effect has a different preset bank digest.');
        return;
      }
      state.active.compiledSide = compiledSide;
      syncParity();
      state.chainUi?.strip.render();
      const presetId = state.active.presetId ?? presetSelect.value;
      if (!applyPreset(presetId)) {
        const refusal = status.textContent || 'The preset could not be applied.';
        const previousEffect = compiledSide ? CHAIN_EFFECT : official.effectId;
        if (!selectEffect(previousEffect)) {
          announce(`The preview engine rejected effect "${effectDisplayName(previousEffect)}".`);
          return;
        }
        state.active.compiledSide = !compiledSide;
        syncParity();
        state.chainUi?.strip.render();
        applyPreset(presetId);
        showError(refusal);
      }
    } catch (error) {
      markHalted(error);
      showError(`The preview edit failed: ${errorDetail(error)}`);
      showAnimationState();
    }
  };
  const onDigest = async () => {
    const digest = digestButton?.dataset.digest;
    if (!digest) return;
    if (await copyText(digest)) showStatus(`Copied the descriptor digest ${digest}.`);
    else announce('The descriptor digest could not be copied.');
  };

  const onHashChange = async () => {
    const hash = win.location?.hash ?? '';
    if (!hash.startsWith('#shader=')) return;
    const request = ++sourceRequest;
    linkWriter.discardPending();
    try {
      const linked = await decodeShaderStateHash(hash);
      if (!linked || request !== sourceRequest) return;
      const approve = approveSourceChange(request);
      if (!approve) {
        linkWriter.releaseOriginalLink();
        linkWriter.schedule();
        return;
      }
      linkWriter.discardPending();
      let declined = false;
      const loaded = await loadLinkedSource(linked, () => {
        const allowed = approve();
        declined = !allowed;
        return allowed;
      });
      if (request !== sourceRequest) return;
      if (loaded || declined) {
        linkWriter.releaseOriginalLink();
        if (declined) linkWriter.schedule();
      } else {
        linkWriter.refuseLink();
        showLinkError(status.textContent || 'the linked state was refused');
      }
    } catch (error) {
      if (request !== sourceRequest) return;
      markHalted(error);
      linkWriter.refuseLink();
      showLinkError(errorDetail(error));
    }
  };
  win.addEventListener?.('hashchange', onHashChange);

  /** @param {KeyboardEvent} event */
  const onRailKeydown = (event) => state.chainUi?.strip.historyKeydown(event);
  railMount?.addEventListener('keydown', onRailKeydown);
  sourceSelect.addEventListener('change', onSourceChange);
  presetSelect.addEventListener('change', onPresetChange);
  openButton.addEventListener('click', onOpen);
  fileInput.addEventListener('change', onFileChange);
  exportButton.addEventListener('click', exportShader);
  saveAsButton.addEventListener('click', saveAs);
  clearButton.addEventListener('click', onClearAll);
  animationToggle?.addEventListener('click', onAnimationToggle);
  parityToggle?.addEventListener('click', onParityToggle);
  digestButton?.addEventListener('click', onDigest);

  const dispose = () => {
    ++sourceRequest;
    state.chainUi?.strip.flushParameterEdit();
    const finalLinkWrite = linkWriter.dispose();
    win.removeEventListener?.('hashchange', onHashChange);
    railMount?.removeEventListener('keydown', onRailKeydown);
    sourceSelect.removeEventListener('change', onSourceChange);
    presetSelect.removeEventListener('change', onPresetChange);
    openButton.removeEventListener('click', onOpen);
    fileInput.removeEventListener('change', onFileChange);
    exportButton.removeEventListener('click', exportShader);
    saveAsButton.removeEventListener('click', saveAs);
    clearButton.removeEventListener('click', onClearAll);
    animationToggle?.removeEventListener('click', onAnimationToggle);
    parityToggle?.removeEventListener('click', onParityToggle);
    digestButton?.removeEventListener('click', onDigest);
    for (const {toggle, onToggle} of panelToggles) toggle.removeEventListener('click', onToggle);
    teardownChainUi();
    presetEditor.destroy();
    return finalLinkWrite;
  };

  return {
    init, loadSource, exportShader, saveAs, applyPreset,
    restoreCompiledPreset() {
      if (state.active?.compiledSide) presetEditor.transport.stop();
    },
    refreshHeldPreview: presetEditor.transport.refreshHeldPreview,
    /** @param {number} delta */
    movePreset(delta) {
      try {
        return presetEditor.transport.move(delta);
      } catch (error) {
        if (markHalted(error)) presetEditor.transport.clear();
        else presetEditor.transport.stop();
        showError(`Preview failed: ${errorDetail(error)}`);
        return true;
      }
    },
    stepPreview() {
      try {
        presetEditor.transport.tick();
      } catch (error) {
        if (markHalted(error)) presetEditor.transport.clear();
        else presetEditor.transport.stop();
        showError(`Preview failed: ${errorDetail(error)}`);
      }
    },
    dispose,
    flushDeepLink,
    preservesOriginalLink: linkWriter.preservesOriginalLink,
  };
}
