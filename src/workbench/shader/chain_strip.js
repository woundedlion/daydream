/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {createChainPalette} from './chain_palette.js';
import {createChainParamRows} from './chain_param_rows.js';
import {tabToNeighbour} from '../../shared/dom.js';
import { titleCase } from '../../shared/labels.js';
import {createChainPresentation} from './chain_presentation.js';
import {labelOf} from '../../shared/shader_parameter_rules.js';

import {createChipDrag} from './chain_chip_drag.js';
import {createPointerDeferral} from './chain_pointer.js';
import {createChainViewport} from './chain_viewport.js';
import {createChainSelection} from './chain_selection.js';
import {createStripViewState} from './chain_strip_context.js';
import {createStripCommands} from './chain_strip_commands.js';
import {createChipElements, chipLabel} from './chain_chip_element.js';
import {createStripHistory} from './chain_strip_history.js';

const ROW_CONTROLS = ['.chain-param-value', '.chain-param-control'];
const GROUP_TOGGLE = '.chain-param-group-toggle';
const CHIP_CONTROLS = [
  '.chain-chip-replace', '.chain-chip-bypass', '.chain-chip-reset',
  '.chain-chip-pin', '.chain-chip-remove',
  '.chain-planar-kind', '.chain-planar-fill', '.chain-planar-basis',
  '.chain-source-simplify', GROUP_TOGGLE,
];

/** @typedef {import('../../shared/shader_parameter_rules.js').OperatorCatalog} OperatorCatalog */
/** @typedef {import('./chain_param_rows.js').ParameterRange} ParameterRange */
/** @typedef {import('./chain_document_store.js').ChainStore} ChainStore */
/** @typedef {import('./chain_strip_context.js').RenderOptions} RenderOptions */
/**
 * @typedef {Object} ChainStrip
 * @property {(options?: RenderOptions) => void} render
 * @property {ReturnType<typeof createChainParamRows>['syncParameterRows']} syncParameterRows
 * @property {ReturnType<typeof createChainParamRows>['syncParameterValues']} syncParameterValues
 * @property {ReturnType<typeof createChainParamRows>['showTransitionValues']} showTransitionValues
 * @property {(parameterId: string) => void} focusParameter
 * @property {() => void} syncHistory
 * @property {ReturnType<typeof createStripHistory>['keydown']} historyKeydown
 * @property {ReturnType<typeof createChainParamRows>['flushParameterEdit']} flushParameterEdit
 * @property {() => void} destroy
 */

/**
 * Builds the pipeline strip and wires its gestures. Operator chips appear in
 * execution order, with inline controls and one band per editable carrier
 * family. Socket chips mark carrier crossings at band boundaries.
 * Structural gestures replace spans in the store. Each committed edit
 * rebuilds the strip.
 * @param {Object} options - The strip's collaborators.
 * @param {Document} options.doc - Document the strip renders into.
 * @param {HTMLElement} options.container - Element the strip owns.
 * @param {ChainStore} options.store - The chain document store.
 * @param {OperatorCatalog} options.catalog - The operator catalog.
 * @param {(message: string) => void} options.announce - Writes the shared live
 *   status region; refusals report through it, and a committed edit clears it.
 * @param {() => void} options.onApply - Runs after every committed chain edit
 *   (structural replacement, parameter reset), undo/redo and session
 *   bypass toggle.
 * @param {() => string|null} [options.presetId] - The preset the inline stage
 *   controls read and write; null or an unknown id falls back to the first in
 *   the generated order.
 * @param {(parameterId: string, value: number|string) => boolean|void} [options.onEditParameter] -
 *   Takes every inline control edit as the document value the store stores: a
 *   number for a binary32 field, the option id for an enum8 one.
 * @param {(rebuild: () => void, held: boolean) => void} [options.onCommitParameter] - Completes an
 *   inline edit and may request a rebuild after the pending click. `held` marks a key that may
 *   still be repeating the edit.
 * @param {() => boolean} [options.bypassAvailable] - Whether a bypass reaches
 *   what is rendering. False disables the toggles and states why.
 * @param {(parameterId: string) => boolean} [options.parameterLive] - Whether a parameter reaches the active build.
 * @param {() => ParameterRange[]} [options.parameterRanges] - Current scalar and enum-index limits from the preview engine.
 * @param {() => void} [options.beforeEditParameter] - Runs before a control edit, a chip drag or opening an operator palette.
 * @returns {ChainStrip} The strip.
 */
export function createChainStrip({
  doc, container, store, catalog, announce, onApply,
  presetId = () => null, onEditParameter = () => {}, onCommitParameter = () => {},
  bypassAvailable = () => true, parameterLive = () => true,
  parameterRanges = () => [], beforeEditParameter = () => {},
}) {
  const presentation = createChainPresentation({
    catalog, chain: store.chain, legalSequences: store.legalSequences,
  });
  const {opOf, bandLayout} = presentation;

  const viewState = createStripViewState();
  const {pinnedLabels, drags} = viewState;

  /**
   * @template {keyof HTMLElementTagNameMap} K
   * @param {K} tag - Element tag.
   * @param {string} classes - Class attribute.
   * @returns {HTMLElementTagNameMap[K]} The created element.
   */
  const el = (tag, classes) => {
    const node = doc.createElement(tag);
    node.className = classes;
    return node;
  };

  /**
   * @param {string} selector - Element class selector.
   * @param {string} attribute - Dataset key to match.
   * @param {string} value - Value to match.
   * @returns {HTMLElement|null} The first match.
   */
  const elementBy = (selector, attribute, value) => {
    for (const node of /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll(selector))) {
      if (node.dataset[attribute] === value) return node;
    }
    return null;
  };

  /** @param {string} label @returns {HTMLElement|null} The chip carrying the instance. */
  const chipByLabel = (label) => elementBy('.chain-chip', 'label', label);

  /** @param {number} index @returns {HTMLElement|null} The chip at that chain index. */
  const chipAt = (index) => elementBy('.chain-chip', 'index', String(index));

  /**
   * Rebuilds the strip after a committed edit, restores focus, and re-applies
   * the program through the caller.
   * @param {string|null} focusLabel - Chip to hand keyboard focus back to.
   * @param {string|null} [focusControl] - Selector of the chip control to
   *   focus instead of the chip itself.
   * @param {string|null} [focusAction] - Enabled history button to focus.
   * @returns {true} Always true, for tail-calling.
   */
  const commit = (focusLabel, focusControl = null, focusAction = null) => {
    announce('');
    render({ focusLabel, focusControl, focusAction });
    onApply();
    return true;
  };

  /** @returns {string} The preset the inline controls read and write. */
  const activePresetId = () => {
    const id = presetId();
    return id !== null && store.presetValuesView(id) !== null
      ? id : store.presetBankView().choreography.generated_order[0];
  };

  /** @type {import('./chain_strip_context.js').StripContext} */
  const context = {
    store, view: viewState, announce, bypassAvailable, parameterLive, activePresetId, commit,
    get parameterRows() { return parameterRows; },
  };
  const {report, moveChip, removeChip, toggleStage, undo, redo, resetParameters}
    = createStripCommands(context);
  const history = createStripHistory({el, store, undo, redo, bypassAvailable});

  const select = createChainSelection({
    store, pinnedLabels, setFocusedLabel: (label) => { viewState.focusedLabel = label; },
    render: (options) => render(options),
  });

  const wireChipDrag = createChipDrag({
    doc, container, el, focusChip: (index) => focusChip(index), moveChip, drags,
    beforeDrag: beforeEditParameter,
  });

  const paletteController = createChainPalette({
    doc, el, store, presentation, commit, report, announce, pinnedLabels,
    beforeOpen: beforeEditParameter,
  });
  const {close: closePalette, reposition: repositionPalette, pointerDown} = paletteController;

  /**
   * Moves keyboard focus to the chip at a chain index, updating the roving
   * tabindex.
   * @param {number} index - Target chain index.
   * @returns {void}
   */
  const focusChip = (index) => {
    const chip = chipAt(index);
    if (!chip) return;
    for (const other of container.querySelectorAll('.chain-chip')) {
      other.setAttribute('tabindex', other === chip ? '0' : '-1');
    }
    viewState.focusedLabel = chip.dataset.label ?? null;
    chip.focus();
  };

  const pointer = createPointerDeferral(doc);
  /** @param {string|null} [sliderId] */
  const renderAfterEdit = (sliderId = null) => {
    const sliderTop = () => sliderId === null ? undefined
      : elementBy('.chain-param', 'parameter', sliderId)
        ?.querySelector('.chain-param-control')?.getBoundingClientRect().top;
    const top = sliderTop();
    pointer.run(() => {
      render();
      if (top === undefined) return;
      const next = sliderTop();
      const strip = /** @type {HTMLElement|null} */ (container.querySelector('.chain-strip'));
      const viewport = strip?.parentElement;
      if (next === undefined || !strip || !viewport) return;
      const offset = viewport.scrollTop + next - top;
      // Removing baked notes can put the anchor beyond the new scroll limit.
      const extra = offset - (viewport.scrollHeight - viewport.clientHeight);
      if (extra > 0) strip.style.paddingBottom = Math.ceil(extra) + 'px';
      viewport.scrollTop = offset;
    });
  };
  const parameterRows = createChainParamRows({
    doc, el, container, store, catalog, opOf, chipByLabel, chipLabel: (entry, bypassed) => chipLabel(presentation, entry, bypassed), parameterLive, activePresetId, parameterRanges,
    onEditParameter, beforeEditParameter, render: renderAfterEdit,
    onCommitParameter: (sliderId, held) => onCommitParameter(() => renderAfterEdit(sliderId), held),
  });

  const {buildChip, bandAddButton} = createChipElements({
    context, el, presentation, parameterRows, paletteController, wireChipDrag,
    select, focusChip, report, commit, moveChip, removeChip, toggleStage, resetParameters,
  });

  const {scrollButton, wireViewport} = createChainViewport(el);

  /**
   * Rebuilds the whole strip from the store. Keyboard focus is restored to the
   * named chip or control, the focused chip control, or the strip's
   * roving-tabindex chip.
   * @param {RenderOptions} [options]
   * @returns {void}
   */
  const render = ({ focusLabel = null, focusControl = null, focusAction = null } = {}) => {
    pointer.cancel();
    const active = doc.activeElement ?? null;
    const hadFocus = active !== null && container.contains(active);
    const activeChip = /** @type {HTMLElement|null} */ (
      hadFocus && focusLabel === null ? active.closest('.chain-chip') : null);
    const activeRow = /** @type {HTMLElement|null} */ (
      activeChip ? active?.closest('.chain-param') : null);
    const parameterId = activeRow?.dataset.parameter;
    const activeControl = activeChip && (activeRow ? ROW_CONTROLS : CHIP_CONTROLS)
      .find((selector) => active?.matches(selector));
    // A rebuild that names no chip keeps the reader's scroll offset.
    const implicit = focusLabel === null;
    const requestedLabel = focusLabel ?? activeChip?.dataset.label ?? null;
    const scrolled = Number(
      container.querySelector('.chain-strip-viewport')?.scrollTop ?? 0);
    paletteController.forget();
    for (const drag of drags) drag.remove();
    drags.length = 0;
    const layout = bandLayout();

    viewState.declarations = store.parameterDeclarations();
    viewState.values = Object.fromEntries(viewState.declarations.map((parameter) =>
      [parameter.id, parameter.default]));
    Object.assign(viewState.values, store.presetValuesView(activePresetId()));
    parameterRows.reset(viewState.declarations, viewState.values);

    const chain = store.chain();
    const selected = store.selectedLabel();
    const bypassed = new Set(store.bypassedLabels());
    const labels = chain.map((entry) => entry.label);
    for (const label of pinnedLabels) {
      if (!labels.includes(label)) pinnedLabels.delete(label);
    }
    const tabLabel = requestedLabel !== null && labels.includes(requestedLabel) ? requestedLabel
      : viewState.focusedLabel !== null && labels.includes(viewState.focusedLabel) ? viewState.focusedLabel
      : selected ?? labels[0] ?? null;

    const actions = history.render();

    const strip = el('div', 'chain-strip');
    const pass = { selected, bypassed, tabLabel };
    for (const band of layout) {
      const title = titleCase(band.carrier);
      const element = el('div', 'chain-band');
      element.setAttribute('role', 'group');
      element.setAttribute('aria-label', `${title} stages`);
      element.dataset.carrier = band.carrier;
      const heading = el('div', 'chain-band-title');
      heading.setAttribute('aria-hidden', 'true');
      heading.textContent = title;
      element.appendChild(heading);
      for (const chip of band.chips) {
        element.appendChild(buildChip(chip, chain[chip],
          { crossing: false, ...pass }));
      }
      const add = bandAddButton(band);
      if (add !== null) element.appendChild(add);
      strip.appendChild(element);
      if (band.socket !== null) {
        strip.appendChild(buildChip(band.socket, chain[band.socket],
          { crossing: true, ...pass }));
      }
    }

    const viewport = el('div', 'chain-strip-viewport');
    viewport.setAttribute('tabindex', '0');
    viewport.setAttribute('role', 'group');
    viewport.setAttribute('aria-label', 'Scrollable shader chain');
    viewport.appendChild(strip);
    wireViewport(viewport, closePalette);

    container.replaceChildren(actions, scrollButton(viewport, -1), viewport,
      scrollButton(viewport, 1));
    // Preserve the scroll offset across rebuilds.
    if (scrolled > 0) viewport.scrollTop = scrolled;
    parameterRows.syncParameterRows();

    const action = focusAction === null ? null
      : /** @type {HTMLButtonElement|null} */ (actions.querySelector(focusAction));
    if (action && !action.disabled) {
      action.focus();
      return;
    }
    const target = requestedLabel !== null ? chipByLabel(requestedLabel) : null;
    if (target) {
      viewState.focusedLabel = requestedLabel;
      if (focusControl !== null) {
        const control = /** @type {HTMLElement|null} */ (target.querySelector(focusControl));
        (control ?? target).focus();
        return;
      }
      if (activeControl) {
        const scope = activeRow
          ? [.../** @type {NodeListOf<HTMLElement>} */ (target.querySelectorAll('.chain-param'))]
            .find((item) => item.dataset.parameter === parameterId)
          : target;
        const control = /** @type {HTMLInputElement|HTMLSelectElement|HTMLButtonElement|null|undefined} */ (
          activeControl === GROUP_TOGGLE
            ? [...target.querySelectorAll(GROUP_TOGGLE)].find((toggle) =>
              toggle.getAttribute('aria-controls') === active?.getAttribute('aria-controls'))
            : scope?.querySelector(activeControl));
        if (control && !control.disabled && !control.closest('[hidden]')) {
          control.focus({preventScroll: true});
          return;
        }
      }
      target.focus({preventScroll: implicit});
    } else if (hadFocus || focusLabel !== null) {
      const fallback = tabLabel !== null ? chipByLabel(tabLabel) : null;
      if (fallback) {
        viewState.focusedLabel = tabLabel;
        fallback.focus({preventScroll: implicit});
      }
    }
  };

  /** @returns {HTMLElement[]} The strip's visible, enabled controls in Tab order. */
  const focusableControls = () => {
    const controls = /** @type {NodeListOf<HTMLElement & {disabled?: boolean}>} */ (
      container.querySelectorAll('button, input, select, [tabindex]'));
    return Array.from(controls).filter((control) => !control.disabled
      && control.getAttribute('tabindex') !== '-1' && !control.closest('[hidden]')
      && (!control.closest('.chain-chip-params')
        || control.closest('.chain-chip')?.classList.contains('chain-chip--expanded')));
  };

  /** @param {Element} control */
  const focusKey = (control) => JSON.stringify([
    control.closest('.chain-chip')?.getAttribute('data-label'),
    control.closest('.chain-param')?.getAttribute('data-parameter'),
    control.tagName, control.getAttribute('aria-label')]);

  /** @param {KeyboardEvent} event */
  const keydown = (event) => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.dataset.draft) tabToNeighbour(event, input, focusableControls, focusKey);
    history.keydown(event);
  };

  // Bound after the first render: a throwing render returns no destroy().
  render();
  container.addEventListener('keydown', keydown);
  container.addEventListener('pointerdown', pointer.pointerDown, true);
  doc.addEventListener('pointerdown', pointerDown, true);
  const win = doc.defaultView;
  win?.addEventListener('resize', closePalette);
  win?.addEventListener('scroll', repositionPalette, { passive: true });

  return {
    render,
    syncParameterRows: parameterRows.syncParameterRows,

    syncParameterValues: parameterRows.syncParameterValues,
    showTransitionValues: parameterRows.showTransitionValues,

    focusParameter(parameterId) {
      const label = labelOf(parameterId);
      if (!pinnedLabels.has(label)) select(label);
      const chip = chipByLabel(label);
      const alternatives = /** @type {NodeListOf<HTMLSelectElement|HTMLButtonElement>|undefined} */ (
        chip?.querySelectorAll('.chain-chip-replace, .chain-modulation-enabled'));
      const control = parameterRows.revealParameter(parameterId)
        ?? [...(alternatives ?? [])].find((item) => !item.disabled)
        ?? chip;
      control?.scrollIntoView({block: 'nearest'});
      control?.focus();
    },

    syncHistory: history.sync,
    historyKeydown: history.keydown,

    flushParameterEdit: parameterRows.flushParameterEdit,

    /**
     * Detaches the strip's listeners and empties its container.
     * @returns {void}
     */
    destroy() {
      pointer.cancel();
      parameterRows.destroy();
      container.removeEventListener('pointerdown', pointer.pointerDown, true);
      container.removeEventListener('keydown', keydown);
      doc.removeEventListener('pointerdown', pointerDown, true);
      win?.removeEventListener('resize', closePalette);
      win?.removeEventListener('scroll', repositionPalette);
      for (const drag of drags) drag.remove();
      drags.length = 0;
      container.replaceChildren();
    },
  };
}
