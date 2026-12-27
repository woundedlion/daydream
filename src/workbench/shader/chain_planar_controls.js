/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {compoundValues, presetSourceKind, sourceFamily} from './chain_planar_source.js';
import {titleCase} from '../../shared/labels.js';

/** @typedef {import('./chain_strip_context.js').StripContext} StripContext */
/** @typedef {import('./chain_row_controls.js').ElementFactory} ElementFactory */

const PLANAR_VARIANT_FIELDS = [
  {id: 'kind', name: 'Shape'}, {id: 'fill', name: 'Output'}, {id: 'basis', name: 'Basis'},
];

/**
 * @param {object} deps
 * @param {ElementFactory} deps.el
 * @param {readonly string[]} deps.kinds
 * @param {() => string|null} deps.currentKind
 * @param {(kind: string|null, focusControl: string) => boolean} deps.setKind
 * @returns {HTMLElement[]}
 */
export function buildPlanarVariantRows({el, kinds, currentKind, setKind}) {
  const variantRows = [];
  for (const {id, name} of PLANAR_VARIANT_FIELDS) {
    const options = new Set(kinds.map((kind) => compoundValues(kind)[id]).filter(Boolean));
    if (options.size === 0) continue;
    const row = el('label', 'chain-planar-variant');
    const caption = el('span', 'chain-param-name');
    caption.textContent = name;
    const control = el('select', 'chain-param-control');
    control.dataset.planarVariant = id;
    control.classList.add(`chain-planar-${id}`);
    for (const value of options) {
      const item = el('option', '');
      item.value = value;
      item.textContent = titleCase(value);
      control.appendChild(item);
    }
    control.addEventListener('change', () => {
      const previous = currentKind();
      if (previous === null) return;
      const family = sourceFamily(previous);
      const values = compoundValues(previous);
      const variant = kinds.find((kind) => sourceFamily(kind) === family
        && Object.entries(compoundValues(kind)).every(([field, value]) =>
          value === (field === id ? control.value : values[field]))) ?? null;
      if (!setKind(variant, `.chain-planar-${id}`)) control.value = values[id];
    });
    row.append(caption, control);
    variantRows.push(row);
  }
  return variantRows;
}

/**
 * @param {object} deps
 * @param {HTMLElement} deps.header
 * @param {import('../../shared/shader_parameter_rules.js').ChainEntry} deps.entry
 * @param {import('../../shared/shader_parameter_rules.js').CatalogOperator} deps.op
 * @param {ElementFactory} deps.el
 * @param {StripContext['store']} deps.store
 * @param {StripContext['activePresetId']} deps.activePresetId
 * @param {StripContext['commit']} deps.commit
 * @param {import('./chain_strip_commands.js').StripCommands['report']} deps.report
 */
export function appendPresetSourceKinds({header, entry, op, el, store, activePresetId, commit, report}) {
  const active = activePresetId();
  const preview = el('span', 'chain-enum-preview');
  preview.hidden = true;
  preview.dataset.parameter = entry.label + '.source';
  header.appendChild(preview);
  const kindStrip = el('div', 'chain-source-kinds');
  kindStrip.setAttribute('role', 'list');
  kindStrip.setAttribute('aria-label', 'Source kinds by preset');
  const {presets, choreography} = store.presetBankView();
  const usedKinds = new Set();
  for (const [position, id] of choreography.generated_order.entries()) {
    const item = presets.find((preset) => preset.preset_id === id);
    const kind = presetSourceKind(entry.operator, entry.label, item?.values ?? {}, op);
    if (kind === null) continue;
    usedKinds.add(kind);
    const mark = el('span', 'chain-source-kind');
    mark.dataset.preset = id;
    const kindName = titleCase(kind);
    const isActive = id === active;
    mark.textContent = kindName;
    mark.setAttribute('role', 'listitem');
    mark.setAttribute('aria-label', `Preset ${position + 1} · ${kindName}`);
    if (isActive) mark.setAttribute('aria-current', 'true');
    mark.classList.toggle('chain-source-kind--active', isActive);
    kindStrip.appendChild(mark);
  }
  header.appendChild(kindStrip);
  const simplify = el('button', 'chain-source-simplify');
  simplify.type = 'button';
  simplify.textContent = 'Simplify source';
  simplify.disabled = usedKinds.size !== 1;
  simplify.title = simplify.disabled
    ? 'Choose the same source kind for every preset'
    : 'Replace the planar source with the shared source operator';
  simplify.addEventListener('click', (event) => {
    event.stopPropagation();
    const result = store.simplifySource(entry.label);
    if (result.ok) commit(entry.label, '.chain-chip-replace');
    else report(result);
  });
  header.appendChild(simplify);
}
