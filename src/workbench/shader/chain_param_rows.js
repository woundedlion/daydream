/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {FRAGMENT_COORDINATE_OPERATOR, KNOTWORK_OPERATOR, fragmentReadCoupling} from '../../../generated/shader/shader_workbench.mjs';
import {PLANAR_SOURCE, compoundValues, legacySourceFamily, presetSourceKind, sourceFamily} from './chain_planar_source.js';
import {createParameterRowControls} from './chain_row_controls.js';
import { titleCase } from '../../shared/labels.js';
import { stepContinuousSlider } from '../../shared/dom.js';
import { createFrameScheduler } from '../../shared/page_lifecycle.js';
import {
  deactivatedParameterIds, effectiveNumericDeclaration, formatNumericValue,
  mappingRepeatsWholeNumber, numericSliderPosition, numericSliderValue, fieldOf, labelOf,
  COLOR_PARAMETER_GROUPS, MODULATION_PARAMETER_GROUPS, COLOR_PARAMETER_NAMES,
  POTENTIAL_OPERATOR, POTENTIAL_PARAMETER_GROUPS,
  KNOTWORK_PARAMETER_GROUPS, knotworkFaceLabel, knotworkMotif,
  colorParameterHidden, hasDisplacementProvider, modulationParameterHidden, modulationValueLimits,
  PALETTE_OPERATOR, MODULATION_OPERATOR,
} from '../../shared/shader_parameter_rules.js';

/** @typedef {import('../../shared/shader_parameter_rules.js').ParameterDeclaration} ParameterDeclaration */
/** @typedef {import('../../shared/shader_parameter_rules.js').ChainEntry} ChainEntry */
/** @typedef {{name: string, min: number, max: number}} ParameterRange */
/** @typedef {{from: string, to: string, mix?: number}} EnumPreview */

export const BAKED_PARAMETER_REASON = 'This parameter is baked into the compiled build';

/**
 * Shows an enum transition as `from → to` with its mix fill, hidden when the ends match.
 * @param {HTMLElement} output - The `.chain-enum-preview` readout.
 * @param {EnumPreview|undefined} preview - The transition, or undefined when none.
 * @returns {void}
 */
function paintEnumPreview(output, preview) {
  output.hidden = !preview || preview.from === preview.to;
  output.textContent = preview ? titleCase(preview.from) + ' → ' + titleCase(preview.to) : '';
  output.style.setProperty('--enum-mix', typeof preview?.mix === 'number' ? String(preview.mix * 100) + '%' : '0%');
}

/**
 * Owns inline parameter rows and their pending edits across strip renders.
 * @param {{doc: Document, el: import('./chain_row_controls.js').ElementFactory, container: HTMLElement,
 *   store: import('./chain_document_store.js').ChainStore,
 *   catalog: import('../../shared/shader_parameter_rules.js').OperatorCatalog,
 *   opOf: (entry: ChainEntry) => import('../../shared/shader_parameter_rules.js').CatalogOperator,
 *   chipByLabel: (label: string) => HTMLElement|null,
 *   chipLabel: (entry: ChainEntry, bypassed: boolean) => string,
 *   parameterLive: (id: string) => boolean,
 *   activePresetId: () => string,
 *   parameterRanges: () => ParameterRange[],
 *   onEditParameter: (id: string, value: number|string) => boolean|void,
 *   onCommitParameter: (sliderId: string|null, held: boolean) => void, beforeEditParameter: () => void,
 *   render: () => void}} deps
 */
export function createChainParamRows({
  doc, el, container, store, catalog, opOf, chipByLabel, chipLabel, parameterLive, activePresetId, parameterRanges,
  onEditParameter, onCommitParameter, beforeEditParameter, render,
}) {
  /** @type {ParameterDeclaration[]} */
  let declarations = [];
  /** @type {Record<string, number|string>} */
  let values = {};
  /** @type {Map<string, HTMLElement>} */
  const rows = new Map();
  /** @type {Record<string, EnumPreview>|null} */
  let enumPreview = null;
  let previewPlaying = false;
  /** @type {string|null} */
  let editingSlider = null;
  /** @type {Map<string, Map<number, boolean>>} */
  const potentialSectionChoices = new Map();
  /** @type {WeakMap<HTMLElement, (open: boolean) => void>} */
  const setPotentialSection = new WeakMap();

  /**
   * @param {string} parameterId - The read-only parameter.
   * @returns {string} The id its reason node is published under, for the row's
   *   controls to describe themselves by.
   */
  const reasonId = (parameterId) => `chain-param-off-${encodeURIComponent(parameterId)}`;

  /**
   * Points a row's controls at its reason node, or takes the reference back.
   * @param {*} row - The parameter row.
   * @param {string|null} id - The reason node's id, or null to clear.
   * @returns {void}
   */
  const describeControls = (row, id) => {
    for (const selector of ['.chain-param-control', '.chain-param-value']) {
      const control = row.querySelector(selector);
      if (control === null) continue;
      if (id === null) control.removeAttribute('aria-describedby');
      else control.setAttribute('aria-describedby', id);
    }
  };

  /** @type {Map<string, ParameterRange>} */
  let admittedRanges = new Map();

  /**
   * Resolves a binary32 declaration with loop-aware repeat snapping applied.
   * @param {string} id - Parameter id.
   * @param {ReadonlyArray<ChainEntry>} [activeChain] - Chain entries.
   * @returns {ParameterDeclaration|undefined}
   */
  const numericDeclaration = (id, activeChain = store.chain()) => {
    const declaration = declarations.find((parameter) => parameter.id === id);
    if (!declaration || declaration.storage !== 'binary32') return declaration;
    const label = labelOf(id);
    const operator = activeChain.find((entry) => entry.label === label)?.operator;
    const whole = operator === PALETTE_OPERATOR && fieldOf(id) === 'mapping-frequency'
      && mappingRepeatsWholeNumber(activeChain, (parameterId) => values[parameterId]);
    return effectiveNumericDeclaration(declaration, whole);
  };
  /**
   * Updates admitted ranges, topology visibility and read-only diagnostics.
   * @param {boolean} [refreshRanges] - Recompute limits after committed edits.
   * @param {Record<string, *>} [updates] - Values to position after updating slider bounds.
   */
  const syncParameterRows = (refreshRanges = true, updates = {}) => {
    const chain = store.chain();
    if (refreshRanges)
      admittedRanges = new Map(parameterRanges().map((range) => [range.name, range]));
    const ranges = admittedRanges;
    /** @type {Record<string, *>} */
    const gateValues = enumPreview ? {...values} : values;
    for (const [id, preview] of Object.entries(enumPreview ?? {}))
      if (typeof preview.mix === 'number') gateValues[id] = preview;
    const off = deactivatedParameterIds(declarations, gateValues, chain, catalog);
    for (const control of /** @type {NodeListOf<HTMLButtonElement>} */ (container.querySelectorAll('.chain-modulation-enabled'))) {
      const id = `${control.dataset.label}.modulation-enabled`;
      const disabled = values[id] === 'disabled';
      control.setAttribute('aria-pressed', String(disabled));
      control.setAttribute('title', parameterLive(id) ? 'Bypass' : BAKED_PARAMETER_REASON);
      control.disabled = previewPlaying || !parameterLive(id);
      const entry = chain.find(entry => entry.label === control.dataset.label);
      if (entry) {
        const chip = chipByLabel(entry.label);
        chip?.classList.toggle('chain-chip--bypassed', disabled);
        chip?.setAttribute('aria-label', chipLabel(entry, disabled));
      }
    }
    for (const control of /** @type {NodeListOf<HTMLSelectElement>} */ (container.querySelectorAll('.chain-palette-type'))) {
      const id = /** @type {string} */ (control.dataset.parameter);
      control.value = String(values[id]);
      control.disabled = previewPlaying || !parameterLive(id);
    }
    for (const control of /** @type {NodeListOf<HTMLSelectElement>} */ (container.querySelectorAll('[data-planar-source]'))) {
      const entry = chain.find(entry => entry.label === control.dataset.planarSource);
      if (entry === undefined) continue;
      const kind = presetSourceKind(entry.operator, entry.label, values, opOf(entry));
      if (kind === null) continue;
      control.value = 'planar:' + sourceFamily(kind);
      control.disabled = previewPlaying;
      const variants = compoundValues(kind);
      const chip = chipByLabel(entry.label);
      for (const select of chip?.querySelectorAll('select[data-planar-variant]') ?? []) {
        const input = /** @type {HTMLSelectElement} */ (select);
        const field = input.dataset.planarVariant ?? '';
        const value = variants[field];
        const row = /** @type {HTMLElement} */ (input.parentElement);
        row.hidden = value === undefined;
        input.value = value ?? '';
        input.disabled = previewPlaying || value === undefined;
      }
    }
    const active = activePresetId();
    for (const mark of /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll('.chain-source-kind'))) {
      const selected = mark.dataset.preset === active;
      mark.classList.toggle('chain-source-kind--active', selected);
      if (selected) mark.setAttribute('aria-current', 'true');
      else mark.removeAttribute('aria-current');
    }
    for (const [id, row] of rows) {
      const label = labelOf(id);
      const stageIndex = chain.findIndex((entry) => entry.label === label);
      const operator = chain[stageIndex]?.operator;
      const color = operator === PALETTE_OPERATOR;
      const modulation = operator === MODULATION_OPERATOR;
      const knotwork = operator === KNOTWORK_OPERATOR;
      const field = fieldOf(id);
      const faceLabel = knotwork ? knotworkFaceLabel(field, String(values[`${label}.solid`])) : undefined;
      const declaration = declarations.find((parameter) => parameter.id === id);
      if (declaration?.storage === 'enum8') {
        const select = row.querySelector('select');
        const range = ranges.get(id);
        const bounded = range && Number.isFinite(range.min) && Number.isFinite(range.max);
        const motif = knotwork && (field === 'motif' || field.endsWith('-motif'));
        const source = operator === FRAGMENT_COORDINATE_OPERATOR && field === 'read'
          ? chain[stageIndex - 1] : undefined;
        const outputId = source && `${source.label}.output`;
        const modulationSource = modulation && field === 'modulation-source';
        const hideDisplacement = modulationSource && !hasDisplacementProvider(store.programShape(), values);
        const ports = String(values[`${label}.ports`]);
        for (const option of select?.options ?? []) {
          const index = declaration.domain?.values?.indexOf(option.value) ?? -1;
          const unavailable = outputId
            ? fragmentReadCoupling(chain, outputId, values[outputId],
              (key) => key === id ? option.value : values[key])[id] !== undefined
            : (motif && knotworkMotif(option.value, ports) !== option.value)
              || (hideDisplacement && option.value === 'displacement');
          if (motif || source || modulationSource) option.hidden = unavailable;
          option.disabled = unavailable || Boolean(bounded
            && (index < Math.fround(range.min) || index > Math.fround(range.max)));
        }
        if (select && motif) select.value = knotworkMotif(String(values[id]), ports);
        if (select && faceLabel) {
          const caption = row.querySelector('.chain-param-name');
          if (caption && caption.textContent !== faceLabel) {
            caption.textContent = faceLabel;
            select.setAttribute('aria-label', faceLabel);
          }
        }
      }
      if (declaration?.storage === 'binary32') {
        const effective = numericDeclaration(id, chain) ?? declaration;
        const domain = effective.domain;
        let minimum = Number(domain?.minimum);
        let maximum = Number(domain?.maximum);
        const range = ranges.get(id);
        if (range && Number.isFinite(range.min) && Number.isFinite(range.max)) {
          minimum = Math.max(minimum, range.min);
          maximum = Math.min(maximum, range.max);
        }
        const limits = modulation && modulationValueLimits(field, (field) => values[`${label}.${field}`]);
        if (limits) {
          minimum = Math.max(minimum, limits.min);
          maximum = Math.min(maximum, limits.max);
        }
        for (const control of row.querySelectorAll('input')) {
          const slider = control.type === 'range';
          const nextStep = effective.unit === 'count' ? '1' : 'any';
          const nextMin = String(slider ? numericSliderPosition(effective, minimum) : minimum);
          const nextMax = String(slider ? numericSliderPosition(effective, maximum) : maximum);
          // A range input clamps its value to new limits and keeps the clamped value when they widen.
          const boundsChanged = control.step !== nextStep || control.min !== nextMin || control.max !== nextMax;
          control.min = nextMin;
          control.max = nextMax;
          if (slider) control.step = nextStep;
          if (slider && (Object.hasOwn(updates, id) || boundsChanged)) {
            control.value = String(numericSliderPosition(effective, Number(values[id])));
            control.setAttribute('aria-valuetext', formatNumericValue(Number(values[id])));
          }
        }
      }
      const next = chain[stageIndex + 1];
      row.hidden = off.has(id) || faceLabel === null
        || (knotwork && field === 'border' && next?.operator === FRAGMENT_COORDINATE_OPERATOR
          && !store.bypassedLabels().includes(next.label))
        || (color && colorParameterHidden(field, (field) => values[`${label}.${field}`]))
        || (modulation && modulationParameterHidden(field, (field) => values[`${label}.${field}`]));
      const shown = row.querySelector('.chain-param-note');
      const live = parameterLive(id) && (editingSlider === null || shown === null);
      for (const control of /** @type {NodeListOf<HTMLInputElement|HTMLSelectElement>} */ (row.querySelectorAll('input, select')))
        control.disabled = !live;
      const readout = /** @type {HTMLElement|null} */ (row.querySelector('.chain-enum-preview'));
      if (readout) paintEnumPreview(readout, enumPreview?.[id]);
      if (!row.hidden && !live) {
        row.dataset.deactivated = 'true';
        if (shown !== null) { shown.textContent = BAKED_PARAMETER_REASON; continue; }
        const note = el('span', 'chain-param-note');
        note.setAttribute('id', reasonId(id));
        note.textContent = BAKED_PARAMETER_REASON;
        row.appendChild(note);
        describeControls(row, reasonId(id));
      } else {
        delete row.dataset.deactivated;
        if (shown === null) continue;
        row.removeChild(shown);
        describeControls(row, null);
      }
    }
    for (const group of /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll('.chain-param-group'))) {
      group.hidden = [.../** @type {NodeListOf<HTMLElement>} */ (group.querySelectorAll('.chain-param'))].every((row) => row.hidden);
    }
  };

  /** @param {boolean} [held] - Whether a held key may still be repeating the edit. */
  const commitParameter = (held = false) => {
    onCommitParameter(editingSlider, held);
    editingSlider = null;
    syncParameterRows();
  };

  /**
   * Applies an inline edit through `onEditParameter`, which writes the document,
   * then refreshes the parameter rows.
   * @param {string} parameterId - The edited parameter.
   * @param {number|string} value - The document value.
   * @returns {boolean} False if the edit was refused.
   */
  const editParameter = (parameterId, value) => {
    beforeEditParameter();
    if (!parameterLive(parameterId)) return false;
    const control = /** @type {HTMLInputElement|HTMLSelectElement|null} */ (rows.get(parameterId)?.querySelector('.chain-param-control'));
    if (control?.tagName === 'SELECT'
        && [...(/** @type {HTMLSelectElement} */ (control)).options].some((option) => option.value === value && option.disabled)) {
      control.value = String(values[parameterId]);
      return false;
    }
    if (typeof value === 'number') {
      if (control?.type === 'range') {
        const effective = numericDeclaration(parameterId);
        const minimum = numericSliderValue(effective, Number((/** @type {HTMLInputElement} */ (control)).min));
        const maximum = numericSliderValue(effective, Number((/** @type {HTMLInputElement} */ (control)).max));
        value = Math.min(maximum, Math.max(minimum, value));
        if (effective?.unit === 'count') value = Math.min(maximum, Math.max(minimum, Math.round(value)));
        control.value = String(numericSliderPosition(effective, value));
        control.setAttribute('aria-valuetext', formatNumericValue(value));
        const row = /** @type {HTMLElement} */ (rows.get(parameterId));
        /** @type {HTMLInputElement} */ (row.querySelector('.chain-param-value')).value = formatNumericValue(value);
      }
    }
    if (onEditParameter(parameterId, value) === false) {
      scheduleSliderEdit.cancel();
      pendingSliderEdit = null;
      store.endValueRun();
      render();
      return false;
    }
    values[parameterId] = value;
    syncParameterRows(false);
    return true;
  };
  /** @type {{parameterId: string, value: number}|null} */
  let pendingSliderEdit = null;
  const scheduleSliderEdit = createFrameScheduler(() => {
    const edit = pendingSliderEdit;
    pendingSliderEdit = null;
    if (edit !== null) editParameter(edit.parameterId, edit.value);
  });
  const commitSliderEdit = () => {
    scheduleSliderEdit.cancel();
    const edit = pendingSliderEdit;
    pendingSliderEdit = null;
    if (edit !== null) editParameter(edit.parameterId, edit.value);
  };

  /**
   * @param {ParameterDeclaration} declaration - An enum8 declaration.
   * @param {() => void} [onSelection] - Runs after an accepted dropdown choice.
   * @returns {HTMLInputElement|HTMLSelectElement} The control for its domain values.
   */
  const enumControl = (declaration, onSelection) => {
    if (fieldOf(declaration.id) === 'random-center'
      && declaration.domain?.values?.join(',') === 'off,on') {
      const toggle = el('input', 'chain-param-control');
      toggle.type = 'checkbox';
      toggle.checked = values[declaration.id] === 'on';
      toggle.addEventListener('change', () => {
        const accepted = editParameter(declaration.id, toggle.checked ? 'on' : 'off');
        toggle.checked = values[declaration.id] === 'on';
        if (accepted) {
          store.endValueRun();
          commitParameter();
        }
      });
      return toggle;
    }
    const select = el('select', 'chain-param-control');
    for (const value of declaration.domain?.values ?? []) {
      const option = el('option', 'chain-param-option');
      option.value = value;
      option.textContent = titleCase(value);
      option.selected = value === values[declaration.id];
      select.appendChild(option);
    }
    select.addEventListener('change', () => {
      const accepted = editParameter(declaration.id, select.value);
      select.value = String(values[declaration.id]);
      if (!accepted) {
        syncParameterRows(false);
        return;
      }
      store.endValueRun();
      onSelection?.();
      commitParameter();
    });
    return select;
  };

  /**
   * @param {ParameterDeclaration} declaration - A binary32 declaration.
   * @param {HTMLInputElement} readout - The row's value readout, repainted as the slider moves.
   * @returns {HTMLInputElement} The slider over its domain.
   */
  const sliderControl = (declaration, readout) => {
    const activeDeclaration = () => numericDeclaration(declaration.id) ?? declaration;
    const initial = activeDeclaration();
    const slider = el('input', 'chain-param-control');
    const minimum = Number(initial.domain?.minimum);
    const maximum = Number(initial.domain?.maximum);
    slider.type = 'range';
    slider.min = String(numericSliderPosition(initial, minimum));
    slider.max = String(numericSliderPosition(initial, maximum));
    // A step grid would re-snap continuous values on first touch.
    slider.step = initial.unit === 'count' ? '1' : 'any';
    slider.value = String(numericSliderPosition(initial, /** @type {number} */ (values[declaration.id])));
    slider.setAttribute('aria-valuetext', formatNumericValue(/** @type {number} */ (values[declaration.id])));
    slider.addEventListener('input', (/** @type {*} */ event) => {
      const active = activeDeclaration();
      const position = Math.min(Number(slider.max), Math.max(Number(slider.min), Number(event.target.value)));
      let value = numericSliderValue(active, position);
      if (active.unit === 'count') value = Math.round(value);
      slider.value = String(numericSliderPosition(active, value));
      slider.setAttribute('aria-valuetext', formatNumericValue(value));
      readout.value = formatNumericValue(value);
      editingSlider = declaration.id;
      pendingSliderEdit = { parameterId: declaration.id, value };
      scheduleSliderEdit();
    });
    // A range input fires `change` for each auto-repeat of a held key.
    let keyed = false;
    const endKeyedRun = () => {
      keyed = false;
      store.endValueRun();
    };
    slider.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
      if (!event.repeat) store.endValueRun();
      keyed = true;
      stepContinuousSlider(event);
    });
    const finish = () => {
      if (editingSlider !== declaration.id) return;
      commitSliderEdit();
      if (!keyed) store.endValueRun();
      commitParameter(keyed);
    };
    // Returning to the starting value can suppress `change`.
    const release = () => {
      if (editingSlider === declaration.id) setTimeout(finish, 0);
    };
    slider.addEventListener('keyup', endKeyedRun);
    slider.addEventListener('change', finish);
    slider.addEventListener('pointerup', release);
    slider.addEventListener('pointercancel', release);
    slider.addEventListener('blur', () => {
      keyed = false;
      if (editingSlider === declaration.id) finish();
      else store.endValueRun();
    });
    return slider;
  };

  const appendParameterControl = createParameterRowControls({
    el, enumControl, sliderControl, getValues: () => values, editParameter, store,
    beforeEditParameter, commitParameter, getDeclaration: (id) => numericDeclaration(id),
  });

  /**
   * Builds the chip's parameter rows.
   * @param {ChainEntry} entry - Chain instance.
   * @param {ParameterDeclaration[]} declared - Instance parameters.
   * @param {HTMLElement[]} [variantRows] - Planar source variant controls.
   * @returns {HTMLElement} The parameter region.
   */
  const paramsElement = (entry, declared, variantRows = []) => {
    const palette = entry.operator === PALETTE_OPERATOR;
    const modulation = entry.operator === MODULATION_OPERATOR;
    const potential = entry.operator === POTENTIAL_OPERATOR;
    const knotwork = entry.operator === KNOTWORK_OPERATOR;
    const color = palette || modulation;
    const grouped = color || potential || knotwork;
    const tessellation = legacySourceFamily(entry.operator) === 'tessellation';
    const parameterGroups = knotwork ? KNOTWORK_PARAMETER_GROUPS : potential ? POTENTIAL_PARAMETER_GROUPS
      : modulation ? MODULATION_PARAMETER_GROUPS : COLOR_PARAMETER_GROUPS;
    const region = el('div', 'chain-chip-params');
    region.dataset.label = entry.label;
    region.setAttribute('role', 'group');
    region.setAttribute('aria-label', `${opOf(entry).name} · ${entry.label} parameters`);
    for (const row of variantRows) region.appendChild(row);
    if (declared.length === 0 && variantRows.length === 0) {
      const note = el('p', 'chain-strip-note');
      note.textContent = 'No adjustable parameters';
      region.appendChild(note);
    }
    /** @type {Map<string, HTMLElement>} */
    const groups = new Map();
    const ordered = grouped ? parameterGroups.flatMap((group) => group.fields.flatMap(
      (field) => declared.filter((parameter) => fieldOf(parameter.id) === field))) : declared;
    for (const declaration of [...ordered, ...declared.filter((parameter) => !ordered.includes(parameter))]) {
      const field = fieldOf(declaration.id);
      if (modulation && field === 'modulation-enabled') continue;
      if (entry.operator === PLANAR_SOURCE && field === 'source') continue;
      if (palette && field === 'palette-type') continue;
      const localField = potential ? field.replace(/^term-[1-4]-/, '') : field;
      const name = color ? COLOR_PARAMETER_NAMES[field]
        ?? titleCase(field.replace(/^(interference|grid)-(.+)-b(?=-|$)/, '$1-$2')
          .replace(/^(sine|interference|grid)-/, ''))
        : potential && localField === 'l' ? 'Degree'
          : potential && localField === 'm' ? 'Order'
            : tessellation && field === 'kind' ? 'Shape'
              : tessellation && field === 'fill' ? 'Output' : titleCase(localField);
      /** @type {HTMLElement} */
      let parent = region;
      if (grouped) {
        const definition = parameterGroups.find((group) => group.fields.includes(field));
        const groupName = definition?.name ?? 'Other';
        if (!groups.has(groupName)) {
          const group = el('div', 'chain-param-group');
          group.setAttribute('role', 'group');
          group.setAttribute('aria-label', groupName);
          const term = potential ? definition?.term : undefined;
          const heading = el(term === undefined ? 'div' : 'button',
            'chain-param-group-title' + (term === undefined ? '' : ' chain-param-group-toggle'));
          heading.textContent = groupName;
          if (!modulation || groupName !== opOf(entry).name) group.appendChild(heading);
          let content = group;
          if (term !== undefined) {
            content = el('div', 'chain-param-group-fields');
            const contentId = `chain-potential-${encodeURIComponent(entry.label)}-term-${term}`;
            content.setAttribute('id', contentId);
            content.hidden = !(potentialSectionChoices.get(entry.label)?.get(term)
              ?? (term === 1 || Number(values[`${entry.label}.term-${term}-amplitude`] ?? 0) !== 0));
            /** @type {HTMLButtonElement} */ (heading).type = 'button';
            heading.setAttribute('aria-label', groupName);
            heading.setAttribute('aria-controls', contentId);
            heading.setAttribute('aria-expanded', String(!content.hidden));
            const chevron = el('span', 'chain-param-group-chevron');
            chevron.setAttribute('aria-hidden', 'true');
            chevron.textContent = '\u25b8';
            heading.appendChild(chevron);
            /** @param {boolean} open */
            const setOpen = (open) => {
              content.hidden = !open;
              heading.setAttribute('aria-expanded', String(open));
              if (!potentialSectionChoices.has(entry.label))
                potentialSectionChoices.set(entry.label, new Map());
              potentialSectionChoices.get(entry.label)?.set(term, open);
            };
            setPotentialSection.set(content, setOpen);
            heading.addEventListener('click', () => setOpen(Boolean(content.hidden)));
            group.appendChild(content);
          }
          region.appendChild(group);
          groups.set(groupName, content);
        }
        parent = /** @type {HTMLElement} */ (groups.get(groupName));
      }
      const row = el('div', 'chain-param');
      row.dataset.parameter = declaration.id;
      const label = el('span', 'chain-param-name');
      label.textContent = name;
      if (color && field === 'pattern-scale')
        label.setAttribute('title', 'Higher values produce finer noise; lower values produce broader patches.');
      if (color && field === 'pattern-speed')
        label.setAttribute('title', 'Animation rate. Zero freezes the noise; negative values reverse it.');
      row.appendChild(label);
      appendParameterControl(row, declaration, name);
      if (declaration.storage === 'enum8') {
        const preview = el('span', 'chain-enum-preview');
        preview.hidden = true;
        row.appendChild(preview);
      }
      rows.set(declaration.id, row);
      parent.appendChild(row);
    }
    return region;
  };


  /** @param {Record<string, *>} updates */
  function syncParameterValues(updates) {
    for (const [id, value] of Object.entries(updates)) {
      values[id] = value;
      const row = rows.get(id);
      if (!row) continue;
      const control = /** @type {HTMLInputElement|HTMLSelectElement} */ (row.querySelector('.chain-param-control'));
      if (control.type === 'checkbox') /** @type {HTMLInputElement} */ (control).checked = value === 'on';
      else if (control.type !== 'range') control.value = String(value);
      const readout = /** @type {HTMLInputElement|null} */ (row.querySelector('.chain-param-value'));
      if (readout && !readout.dataset.draft && (!previewPlaying || doc.activeElement !== readout))
        readout.value = formatNumericValue(value);
    }
    syncParameterRows(true, updates);
  }

  return {
    paramsElement,
    enumControl,
    syncParameterRows,
    editParameter,
    commitParameter,
    flushParameterEdit: commitSliderEdit,
    /** @param {string} parameterId */
    revealParameter(parameterId) {
      const row = rows.get(parameterId);
      if (!row || row.hidden) return null;
      const group = /** @type {HTMLElement|null} */ (row.closest('.chain-param-group-fields'));
      if (group?.hidden) setPotentialSection.get(group)?.(true);
      const control = /** @type {HTMLInputElement|HTMLSelectElement|null} */ (
        row.querySelector('.chain-param-control'));
      return control?.disabled ? null : control;
    },
    /** @param {ParameterDeclaration[]} nextDeclarations @param {Record<string, number|string>} nextValues */
    reset(nextDeclarations, nextValues) {
      scheduleSliderEdit.cancel();
      pendingSliderEdit = null;
      editingSlider = null;
      rows.clear();
      enumPreview = null;
      previewPlaying = false;
      declarations = nextDeclarations;
      values = nextValues;
      const labels = new Set(store.chain().map((entry) => entry.label));
      for (const label of potentialSectionChoices.keys()) {
        if (!labels.has(label)) potentialSectionChoices.delete(label);
      }
    },
    syncParameterValues,
    /** @param {Record<string, *>} updates @param {Record<string, EnumPreview>|null} preview
     * @param {boolean} playing */
    showTransitionValues(updates, preview, playing) {
      enumPreview = preview;
      previewPlaying = playing;
      syncParameterValues(updates);
      for (const output of /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll('.chain-enum-preview'))) {
        const id = output.dataset.parameter;
        if (id !== undefined) paintEnumPreview(output, preview?.[id]);
      }
    },

    destroy() {
      scheduleSliderEdit.cancel();
      pendingSliderEdit = null;
      editingSlider = null;
    },
  };
}
