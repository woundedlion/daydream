/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {CUBED_SPHERE_OPERATOR, FIXED_TESSELLATION_OPERATOR, FRAGMENT_COORDINATE_OPERATOR, KNOTWORK_OPERATOR,
  fragmentReadCoupling, supportsPromotedTilingSolid} from '../../generated/shader/shader_workbench.mjs';
import {titleCase} from '../shared/labels.js';
import {COLOR_PARAMETER_GROUPS, COLOR_PARAMETER_NAMES, KNOTWORK_PARAMETER_GROUPS,
  MODULATION_PARAMETER_GROUPS, POTENTIAL_PARAMETER_GROUPS, PALETTE_OPERATOR, POTENTIAL_OPERATOR, SPIRAL_OPERATOR,
  colorParameterHidden, fieldOf, labelOf, knotworkFaceLabel, knotworkMotif,
  modulationBandClamps, modulationParameterHidden, modulationValueLimits} from '../workbench/shader/chain_presentation.js';
import {stageControlLabel} from './shader_stages.js';

/** @typedef {import('../ui/effect_param_controls.js').ParameterDefinition} Parameter */
/** @typedef {import('../workbench/shader/chain_presentation.js').OperatorCatalog} Catalog */
/** @typedef {ReturnType<typeof shaderControls>[number]} Row */

const ALIASES = new Map([
  ['Opacity at Value 0', 'value-opacity-low'], ['Opacity at Value 1', 'value-opacity-high'],
  ['Weave Crossings', 'weave'], ['Ribbon Border', 'border'], ['Center Polar Angle', 'center-polar'],
]);
const MODULATION = MODULATION_PARAMETER_GROUPS.flatMap(group => group.fields);
const COORDINATE = ['read', 'spacing', 'repeats'];
const KNOT_CHAIN = [{label: 'sample', operator: KNOTWORK_OPERATOR},
  {label: 'coordinate', operator: FRAGMENT_COORDINATE_OPERATOR}];

/**
 * Order the panel independently of the engine's positional parameter stream.
 * @param {Parameter[]} params - Composed engine definitions.
 * @param {Catalog|null} catalog - Operator field gates.
 */
export function shaderControls(params, catalog) {
  const operators = new Map(catalog?.operators.map(op => [op.id, op.params]));
  const knot = params.some(p => p.name === 'ports');
  const tiling = params.some(p => p.name === 'output' && p.options?.includes('faces'));
  const layers = params.filter(p => p.group?.name === 'Colorize' &&
    /^(modulation-amount|Modulation Amount)$/.test(fieldOf(p.name))).map(p => labelOf(p.name));
  const potentials = new Set(params.filter(p => fieldOf(p.name) === 'term-1-type').map(p => labelOf(p.name)));
  const rows = params.map(p => {
    const stage = p.group?.name ?? '';
    const prefix = labelOf(p.name);
    const local = fieldOf(p.name);
    const field = ALIASES.get(local) ?? local.toLowerCase().replaceAll(' ', '-');
    let folder = stage;
    let title = p.group?.title ?? '';
    let label = stageControlLabel(stage, p.name);
    let order = p.options ? 0 : 1;
    let section = 0;
    let operator = '';
    const color = stage === 'Colorize';
    const modulation = color && (MODULATION.includes(field) || field === 'pattern-frequency');
    const potential = stage === 'Surface Noise' && potentials.has(prefix);
    if (modulation) {
      const index = layers.indexOf(prefix);
      folder = 'Modulation.' + prefix;
      title = layers.length > 1 ? 'Modulation ' + (index + 1) : 'Modulation';
      section = COLOR_PARAMETER_GROUPS.length + index;
      order = field === 'pattern-frequency' ? MODULATION.indexOf('pattern-scale') : MODULATION.indexOf(field);
      label = local === 'Pattern Speed' ? local : COLOR_PARAMETER_NAMES[field] ?? titleCase(field);
    } else if (color || potential || (knot && stage === 'Function')) {
      const groups = color ? COLOR_PARAMETER_GROUPS : potential ? POTENTIAL_PARAMETER_GROUPS : KNOTWORK_PARAMETER_GROUPS;
      operator = color ? PALETTE_OPERATOR : potential ? POTENTIAL_OPERATOR : KNOTWORK_OPERATOR;
      const group = groups.find(group => group.fields.includes(field));
      if (color && !group) {
        folder = 'Modulation';
        title = folder;
        section = groups.length;
      } else if (group) {
        section = groups.indexOf(group);
        folder = group.name;
        title = group.name;
        order = group.fields.indexOf(field);
        if (color) {
          if (group.name === 'Palette' && p.group?.title !== 'Colorize') title = p.group?.title ?? title;
          label = COLOR_PARAMETER_NAMES[field] ?? local;
          if (field === 'palette-mode') label = 'Mode';
          if (field === 'palette-lightness-range') order = group.fields.indexOf('palette-lightness-curve') + 1;
          if (field === 'phase-oscillation-speed') order = group.fields.indexOf('phase-oscillation-depth') + 1;
          if (field.startsWith('gradient-')) label = local.slice(-1);
        } else if (potential) {
          title = group.term ? 'Surface · ' + group.name : 'Surface';
          label = titleCase(field.replace(/^term-\d+-/, ''));
        } else if (field === 'output') order = -1;
      }
    } else if (knot && prefix === 'coordinate') {
      operator = FRAGMENT_COORDINATE_OPERATOR;
      title = 'Fragment coordinate';
      label = titleCase(field);
      order = COORDINATE.indexOf(field);
    } else if (stage === 'Projection Frame') operator = CUBED_SPHERE_OPERATOR;
    else if (stage === 'Function' && field === 'edge-width') operator = FIXED_TESSELLATION_OPERATOR;
    else if (stage === 'Function' && field.startsWith('center-')) operator = SPIRAL_OPERATOR;
    else if (prefix && ['Camera', 'Lens', 'Surface Noise'].includes(stage))
      label = stageControlLabel(stage, local);
    const gate = operators.get(operator)?.find(entry => entry.id === field)?.gated_by;
    const integer = knot && (field === 'seed' || field === 'repeats');
    const affectsVisibility = field === 'mapping-gap' || field === 'phase-oscillation-depth' ||
      (modulation && (field === 'modulation-amount' || field === 'pattern-scale' ||
        field === 'pattern-contrast' || field.includes('frequency')));
    return {p, field, prefix, folder, title, label, section, order, color, modulation, knot, tiling,
      gate, integer, potential, affectsVisibility};
  });
  return rows.sort((a, b) => (a.p.group?.order ?? -1) - (b.p.group?.order ?? -1)
    || a.section - b.section || a.order - b.order);
}

/**
 * @param {Row} row - Registered field.
 * @param {(field: string) => *} value - Selector names and numeric values in its resource.
 * @returns {boolean} Whether the current shader uses this field.
 */
export function controlVisible(row, value) {
  const {p, field, gate, knot, modulation, color, tiling} = row;
  if (p.readonly) return false;
  if (field === 'ripple-center-azimuth' || field === 'ripple-center-polar') return value('random-center') === 'off';
  if (gate && value(gate.field) !== undefined && !gate.values.includes(value(gate.field))) return false;
  if (modulation) {
    if (field !== 'modulation-enabled' && field !== 'modulation-amount' && value('modulation-amount') === 0)
      return false;
    return value('modulation-source') === undefined || !modulationParameterHidden(field, value);
  }
  if (color) {
    if (field === 'mapping-gap-mode' || field === 'mapping-gap-profile') return value('mapping-gap') !== 0;
    if (field === 'phase-oscillation-speed' && value('phase-motion') !== 'continuous')
      return value('phase-oscillation-depth') !== 0;
    return !colorParameterHidden(field, value);
  }
  if (tiling && field === 'output') return false;
  if (knot) {
    if (knotworkFaceLabel(field, value('solid')) === null) return false;
    if (field === 'identity') return value('read') === 'identity' && value('output') === 'ribbons';
    // Fragment Coordinate replaces the ribbon's shaded value.
    if (field === 'border' && value('read') !== undefined) return false;
  }
  return true;
}

/**
 * @param {Row} row - Registered selector.
 * @param {(field: string) => *} value - Selector names and numeric values in its resource.
 * @returns {string[]|undefined} Choices compatible with the other controls.
 */
export function controlChoices(row, value) {
  const {p, field, knot, tiling, potential} = row;
  if (!p.options) return;
  if (field === 'pattern-noise-variant')
    return value('pattern-noise-basis') === 'simplex' && value('pattern-contrast') === 0
      ? p.options : p.options.filter(option => option !== 'configured-single');
  if (field === 'modulation-mechanic') {
    const amount = value('modulation-amount');
    return amount < 0 || amount > 1 ? ['hue-rotation'] : p.options;
  }
  if (field === 'modulation-source' || field === 'modulation-evaluation')
    return p.options.filter(option => Object.keys(modulationBandClamps(
      key => key === field ? option : value(key))).length === 0);
  if (tiling && field === 'solid') return p.options.filter(supportsPromotedTilingSolid);
  if (knot && (field === 'read' || field === 'output')) {
    return p.options.filter(option => !fragmentReadCoupling(KNOT_CHAIN, 'sample.output',
      field === 'output' ? option : value('output'), () => field === 'read' ? option : value('read'))['coordinate.read']);
  }
  if (knot && (field === 'motif' || field.endsWith('-motif')))
    return p.options.filter(option => knotworkMotif(option, value('ports')) === option);
  if (potential && /-[lm]$/.test(field)) {
    const base = field.slice(0, -1);
    const l = field.endsWith('-l');
    const limit = p.options.indexOf(value(base + (l ? 'm' : 'l')));
    return p.options.filter((_, index) => l ? index >= limit : index <= limit);
  }
  return undefined;
}

export {modulationValueLimits, knotworkFaceLabel, knotworkMotif};
