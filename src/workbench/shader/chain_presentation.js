/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {FRAGMENT_COORDINATE_OPERATOR, isCatalogFieldLive} from '../../../generated/shader/shader_workbench.mjs';
import { float32Decimal } from '../../shared/cpp_format.js';

/** @typedef {import('./chain_document_store.js').CatalogOperator} CatalogOperator */
/** @typedef {{carriers: string[], operators: CatalogOperator[]}} OperatorCatalog */
/** @typedef {import('./chain_document_store.js').ChainEntry} ChainEntry */
/** @typedef {import('./chain_document_store.js').SequenceEntry} SequenceEntry */
/**
 * One offer of the replacement palette or a socket's selector: the span it
 * names and the operator sequence that takes its place.
 * @typedef {{start: number, deleteCount: number, operators: CatalogOperator[]}} SpanChoice
 */
/** @typedef {import('./chain_document_store.js').ParameterDeclaration} ParameterDeclaration */
/** @typedef {{name: string, fields: string[], source?: string, term?: number}} ParameterGroup */
/**
 * One carrier's run of the chain: the gap indices that fall inside it, the chain
 * indices of its endomorphism chips, and the crossing that closes it.
 * @typedef {{carrier: string, gaps: number[], chips: number[], socket: number|null}} BandLayout
 */

/** @param {number} index - Zero-based playback position. */
export const presetLabel = (index) => `Preset ${index + 1}`;

const READOUT_STEPS = 1000;
const DEFAULT_SOURCE_PROJECTION = 'project.equirectangular.v2';

/** @param {CatalogOperator[]} operators @returns {boolean} Whether the choice opens a planar source band. */
const isProjectedSource = (operators) => operators.length === 2
  && operators[0].input === 'sphere' && operators[0].output === 'plane'
  && operators[1].input === 'plane' && operators[1].output === 'field';

/** @param {CatalogOperator[]} operators @returns {string} The choice's display name. */
export const choiceName = (operators) => isProjectedSource(operators)
  ? operators[1].name ?? operators[1].id : operators.map((op) => op.name).join(' → ');

export const PALETTE_OPERATOR = 'colorize.generated-palette.v4';
export const MODULATION_OPERATOR = 'color.modulate.v1';
/** Largest noise scale a baked cube admits; mirror of `Pattern::MAX_BAKED_NOISE_SCALE`. */
export const BAKED_MODULATION_SCALE_MAX = 8;
/**
 * Largest axial band a baked cube admits: each sine or interference frequency,
 * or the sum of the smooth grid's two; mirror of `Pattern::MAX_BAKED_AXIAL_FREQUENCY`.
 */
export const BAKED_AXIAL_FREQUENCY_MAX = 2;
export const UNIT_MODULATION_AMOUNT_MIN = 0;
export const UNIT_MODULATION_AMOUNT_MAX = 1;
export const POTENTIAL_OPERATOR = 'sphere.displace.potential.v1';
export const SPIRAL_OPERATOR = 'sample.spiral.v3';
export const AFFINE_OPERATOR = 'warp.affine.v4';
export const TWIST_OPERATOR = 'sphere.lens.twist.v2';
export const MOBIUS_OPERATOR = 'sphere.lens.mobius.v3';
export const POLAR_CHART_OPERATOR = 'warp.polar-chart.v2';

/** @type {ParameterGroup[]} */
export const KNOTWORK_PARAMETER_GROUPS = [
  { name: 'Weave', fields: ['solid', 'ports', 'symmetry', 'seed', 'weave', 'motif', 'curve'] },
  { name: 'Face overrides', fields: ['small-motif', 'small-curve', 'middle-motif', 'middle-curve'] },
  { name: 'Ornaments', fields: ['center', 'vertex'] },
  { name: 'Ribbon', fields: ['profile', 'line-thickness', 'line-softness', 'border', 'output', 'identity'] },
];

/** Polygon side counts below the largest face, in ascending order.
 * @type {Record<string, number[]>} */
const KNOTWORK_FACE_OVERRIDES = {
  'truncated-tetrahedron': [3],
  cuboctahedron: [3],
  'truncated-cube': [3],
  'truncated-octahedron': [4],
  rhombicuboctahedron: [3],
  'truncated-cuboctahedron': [4, 6],
  'snub-cube': [3],
  icosidodecahedron: [3],
  'truncated-dodecahedron': [3],
  'truncated-icosahedron': [5],
  rhombicosidodecahedron: [3, 4],
  'truncated-icosidodecahedron': [4, 6],
  'snub-dodecahedron': [3],
};

/**
 * @param {string} field
 * @param {string} solid
 * @returns {string|null|undefined} Label for an override, null for an absent face, undefined for other fields.
 */
export function knotworkFaceLabel(field, solid) {
  const match = /^(small|middle)-(motif|curve)$/.exec(field);
  if (!match) return undefined;
  const sides = KNOTWORK_FACE_OVERRIDES[solid]?.[match[1] === 'small' ? 0 : 1];
  return sides ? `${sides}-sided ${match[2]}` : null;
}

const MULTIBAND_MOTIFS = new Set(['framed-rosette', 'scalloped-star', 'counter-weave',
  'twisted-rope', 'vertex-rings', 'helix-braid', 'nested-rosette']);

/**
 * @param {string} motif
 * @param {string} ports
 * @returns {string} Effective routing at the selected port count.
 */
export function knotworkMotif(motif, ports) {
  if (ports === 'two' && MULTIBAND_MOTIFS.has(motif)) return 'parallel';
  if (ports === 'four' && motif === 'nested-rosette') return 'framed-rosette';
  return motif;
}

/** @type {ParameterGroup[]} */
export const COLOR_PARAMETER_GROUPS = [
  { name: 'Palette', fields: ['palette-type', 'palette-mode', 'palette-cycle-speed',
    'palette-diversity', 'palette-contrast',
    'palette-harmony', 'palette-name', 'palette-name-b', 'palette-mutation', 'palette-hue',
    'palette-spread', 'palette-chroma', 'palette-lightness', 'palette-lightness-range',
    'palette-lightness-curve'] },
  ...['start', 'middle', 'end'].map((stop) => ({ name: `Gradient ${stop}`,
    fields: ['r', 'g', 'b'].map((channel) => `gradient-${stop}-${channel}`) })),
  { name: 'Color mapping', fields: ['palette-mapping', 'mapping-frequency', 'mapping-phase',
    'mapping-gap', 'mapping-gap-mode', 'mapping-gap-profile', 'phase-motion',
    'phase-oscillation-speed', 'phase-oscillation-depth'] },
  { name: 'Brightness & opacity', fields: ['brightness-envelope', 'brightness-bottom',
    'brightness-top', 'value-opacity-low', 'value-opacity-high'] },
];

/** @type {ParameterGroup[]} */
export const MODULATION_PARAMETER_GROUPS = [
  { name: 'Modulation', fields: ['modulation-enabled', 'modulation-source',
    'modulation-mechanic', 'modulation-amount', 'modulation-evaluation'] },
  { name: 'Noise', source: 'noise', fields: ['pattern-scale', 'pattern-speed',
    'pattern-noise-variant', 'pattern-noise-basis', 'pattern-contrast'] },
  { name: 'Sine wave', source: 'directional-sine', fields: ['sine-frequency', 'sine-speed',
    'sine-offset', 'sine-axis-x', 'sine-axis-y', 'sine-axis-z'] },
  { name: 'Interference · wave A', source: 'sphere-interference', fields: [
    'interference-frequency', 'interference-speed', 'interference-offset',
    'interference-axis-x', 'interference-axis-y', 'interference-axis-z'] },
  { name: 'Interference · wave B', source: 'sphere-interference', fields: [
    'interference-frequency-b', 'interference-offset-b', 'interference-axis-b-x',
    'interference-axis-b-y', 'interference-axis-b-z'] },
  { name: 'Grid · wave A', source: 'sphere-smooth-grid', fields: ['grid-frequency',
    'grid-speed', 'grid-offset', 'grid-axis-x', 'grid-axis-y', 'grid-axis-z'] },
  { name: 'Grid · wave B', source: 'sphere-smooth-grid', fields: ['grid-frequency-b',
    'grid-offset-b', 'grid-axis-b-x', 'grid-axis-b-y', 'grid-axis-b-z'] },
];

/** @type {Record<string, string[]>} */
const BAND_FIELDS = {
  'noise': ['pattern-scale'],
  'directional-sine': ['sine-frequency'],
  'sphere-interference': ['interference-frequency', 'interference-frequency-b'],
};

/** @type {ParameterGroup[]} */
export const POTENTIAL_PARAMETER_GROUPS = [
  { name: 'Overall', fields: ['strength', 'integrator', 'orientation-azimuth',
    'orientation-polar', 'drift'] },
  ...[1, 2, 3, 4].map((term) => ({ name: `Term ${term}`, term,
    fields: ['type', 'kind', 'l', 'm', 'amplitude', 'phase'].map((field) => `term-${term}-${field}`) })),
];

/** @type {Record<string, string>} */
export const COLOR_PARAMETER_NAMES = {
  'palette-type': 'Type', 'palette-mode': 'Harmony', 'palette-cycle-speed': 'Cycle speed',
  'palette-diversity': 'Diversity', 'palette-contrast': 'Contrast',
  'palette-harmony': 'Harmony',
  'palette-chroma': 'Chroma', 'palette-name': 'Palette', 'palette-name-b': 'Second palette',
  'palette-mutation': 'Blend', 'palette-hue': 'Hue', 'palette-spread': 'Spread',
  'palette-lightness': 'Lightness', 'palette-lightness-range': 'Lightness range',
  'palette-lightness-curve': 'Lightness curve',
  'palette-mapping': 'Shape', 'mapping-frequency': 'Repeats', 'mapping-phase': 'Phase',
  'mapping-gap': 'Black gap', 'mapping-gap-mode': 'Gap mode', 'mapping-gap-profile': 'Gap profile',
  'phase-motion': 'Phase motion',
  'phase-oscillation-depth': 'Phase motion depth', 'phase-oscillation-speed': 'Phase motion speed',
  'modulation-enabled': 'Enabled', 'modulation-source': 'Source',
  'modulation-mechanic': 'Affects', 'modulation-amount': 'Amount',
  'modulation-evaluation': 'Sampling', 'pattern-scale': 'Noise scale (frequency)',
  'pattern-speed': 'Noise speed', 'pattern-contrast': 'Noise contrast',
  'pattern-noise-basis': 'Noise basis', 'pattern-noise-variant': 'Noise detail',
  'interference-speed': 'Shared speed', 'grid-speed': 'Shared speed',
};

/**
 * @param {ReadonlyArray<{instance: string, operator: string}>} program - Active stages without bypasses.
 * @param {Record<string, number|string>} values - Current preset values.
 * @returns {boolean} Whether any active stage can accumulate path length.
 */
export function hasDisplacementProvider(program, values) {
  return program.some(({instance, operator}) => {
    if (operator === AFFINE_OPERATOR) return values[`${instance}.path-length`] !== 'off';
    return operator.startsWith('sphere.displace.')
      || operator === TWIST_OPERATOR || operator === MOBIUS_OPERATOR
      || (operator.startsWith('warp.') && operator !== POLAR_CHART_OPERATOR);
  });
}

/**
 * @param {string} field - Modulation field id.
 * @param {(field: string) => *} value - Current modulation values.
 * @returns {boolean} Whether the field is hidden.
 */
export function modulationParameterHidden(field, value) {
  const group = MODULATION_PARAMETER_GROUPS.find((group) => group.fields.includes(field));
  if (group !== undefined && field !== 'modulation-enabled' && value('modulation-enabled') === 'disabled')
    return true;
  if (group?.source !== undefined && group.source !== value('modulation-source')) return true;
  if (field === 'modulation-evaluation' && value('modulation-source') === 'displacement') return true;
  return ['pattern-noise-basis', 'pattern-contrast'].includes(field)
    && value('pattern-noise-variant') !== 'octave-contour';
}

/**
 * @param {string} field - Modulation field id.
 * @param {(field: string) => *} value - Current modulation values.
 * @returns {{min: number, max: number}|null} Limits imposed by the chosen configuration.
 */
export function modulationValueLimits(field, value) {
  if (value('modulation-evaluation') === 'baked-cube') {
    if (field === 'pattern-scale') return { min: -Infinity, max: BAKED_MODULATION_SCALE_MAX };
    if (['sine-frequency', 'interference-frequency', 'interference-frequency-b'].includes(field))
      return { min: -Infinity, max: BAKED_AXIAL_FREQUENCY_MAX };
    const partner = { 'grid-frequency': 'grid-frequency-b', 'grid-frequency-b': 'grid-frequency' }[field];
    if (partner !== undefined)
      return { min: -Infinity, max: Math.max(0, BAKED_AXIAL_FREQUENCY_MAX - Number(value(partner))) };
  }
  if (field === 'modulation-amount' && value('modulation-mechanic') !== 'hue-rotation')
    return { min: UNIT_MODULATION_AMOUNT_MIN, max: UNIT_MODULATION_AMOUNT_MAX };
  return null;
}

/**
 * @param {(field: string) => *} value - Modulation values, including the evaluation being applied.
 * @returns {Record<string, number>} Both grid frequencies scaled to sum to the baked limit, or
 * nothing when they already fit.
 */
function smoothGridBandClamps(value) {
  if (value('modulation-evaluation') !== 'baked-cube') return {};
  const a = Number(value('grid-frequency'));
  const b = Number(value('grid-frequency-b'));
  if (!(a + b > BAKED_AXIAL_FREQUENCY_MAX)) return {};
  // Rounding the larger share leaves a complement that is exact in binary32.
  const larger = Math.fround(BAKED_AXIAL_FREQUENCY_MAX * Math.max(a, b) / (a + b));
  const smaller = BAKED_AXIAL_FREQUENCY_MAX - larger;
  return a > b ? { 'grid-frequency': larger, 'grid-frequency-b': smaller }
    : { 'grid-frequency': smaller, 'grid-frequency-b': larger };
}

/**
 * @param {(field: string) => *} value - Modulation values, including the evaluation being applied.
 * @returns {Record<string, number>} The selected source's band fields that exceed their
 * limits, each moved to its limit. The smooth grid's two frequencies share one limit and
 * scale down together, keeping their ratio.
 */
export function modulationBandClamps(value) {
  if (value('modulation-source') === 'sphere-smooth-grid') return smoothGridBandClamps(value);
  /** @type {Record<string, number>} */
  const clamped = {};
  for (const field of BAND_FIELDS[value('modulation-source')] ?? []) {
    const limits = modulationValueLimits(field, value);
    if (limits && Number(value(field)) > limits.max) clamped[field] = limits.max;
  }
  return clamped;
}

/** @param {string} field @param {(field: string) => *} value @returns {boolean} */
export function colorParameterHidden(field, value) {
  const type = value('palette-type');
  if (['palette-mode', 'palette-diversity', 'palette-contrast'].includes(field))
    return type !== 'cycling-generated';
  if (['palette-harmony', 'palette-lightness-curve'].includes(field)) return type !== 'generated';
  if (field === 'palette-lightness-range') return value('palette-lightness-curve') === 'constant';
  if (field === 'palette-spread')
    return ['monochromatic', 'complementary', 'triadic', 'square'].includes(value('palette-harmony'));
  if (field === 'palette-name') return !['procedural', 'mutating'].includes(type);
  if (field === 'palette-name-b') return type !== 'mutating';
  return false;
}

/**
 * Whether the chain feeds a periodic curve coordinate (`progress` or `segment`)
 * directly into color mapping, where only whole-number repeats >= 1 wrap seamlessly.
 * @param {ReadonlyArray<{label: string, operator: string}>} chain
 * @param {(id: string) => *} valueOf
 * @returns {boolean}
 */
export function mappingRepeatsWholeNumber(chain, valueOf) {
  const paletteIndex = chain.findIndex((entry) => entry.operator === PALETTE_OPERATOR);
  const limit = paletteIndex >= 0 ? paletteIndex : chain.length;
  let fragmentIndex = -1;
  for (let i = limit - 1; i >= 0; i--) {
    if (chain[i].operator === FRAGMENT_COORDINATE_OPERATOR) {
      fragmentIndex = i;
      break;
    }
  }
  if (fragmentIndex < 0) return false;
  for (let i = fragmentIndex + 1; i < limit; i++) {
    if (chain[i].operator.startsWith('field.transfer.')) return false;
  }
  const read = valueOf(`${chain[fragmentIndex].label}.read`);
  return read === 'progress' || read === 'segment';
}

/**
 * Snaps a repeat count to an integer within `[min, max]`.
 * @param {number} value
 * @param {number} [min]
 * @param {number} [max]
 * @returns {number}
 */
export const snapWholeMappingRepeats = (value, min = 1, max = 32) =>
  Math.min(max, Math.max(min, Math.round(value)));

/**
 * Snaps edited repeats or a newly periodic read in the same batch.
 * @param {ReadonlyArray<{label: string, operator: string}>} chain
 * @param {Record<string, *>} edits Pending writes, updated in place.
 * @param {(id: string) => *} previousValue Values before the batch.
 */
export function reconcileMappingRepeats(chain, edits, previousValue) {
  const palette = chain.find((entry) => entry.operator === PALETTE_OPERATOR);
  if (!palette) return;
  const repeatId = `${palette.label}.mapping-frequency`;
  const resolvedValue = (/** @type {string} */ id) => edits[id] ?? previousValue(id);
  if (!mappingRepeatsWholeNumber(chain, resolvedValue)) return;
  if (!Object.hasOwn(edits, repeatId) && mappingRepeatsWholeNumber(chain, previousValue)) return;
  const current = Number(resolvedValue(repeatId));
  if (!Number.isFinite(current)) return;
  const snapped = snapWholeMappingRepeats(current);
  if (snapped !== current) edits[repeatId] = snapped;
}

/**
 * Adapts a numeric declaration when a wrapping curve field requires whole-number repeats.
 * @param {ParameterDeclaration|undefined} declaration
 * @param {boolean} wholeNumber
 * @returns {ParameterDeclaration|undefined}
 */
export function effectiveNumericDeclaration(declaration, wholeNumber) {
  if (!declaration || !wholeNumber) return declaration;
  const minimum = Math.max(1, Math.ceil(Number(declaration.domain?.minimum ?? 1)));
  const maximum = Math.max(minimum, Math.floor(Number(declaration.domain?.maximum ?? 32)));
  return {
    ...declaration,
    unit: 'count',
    interpolation: { kind: 'SNAP' },
    domain: { ...declaration.domain, minimum, maximum },
  };
}

/**
 * @param {number} value - A stored parameter value.
 * @returns {string} The shortest decimal that reads back as the same binary32.
 */
export const formatNumericValue = (value) => String(float32Decimal(Number(value)));

/**
 * @param {ParameterDeclaration|undefined} declaration - A binary32 declaration.
 * @param {number} value - Parameter value.
 * @returns {number} Slider coordinate in the declaration's interpolation space.
 */
export const numericSliderPosition = (declaration, value) =>
  declaration?.interpolation?.kind === 'LOG_POSITIVE' ? Math.log2(value) : value;

/**
 * @param {ParameterDeclaration|undefined} declaration - A binary32 declaration.
 * @param {number} position - Slider coordinate.
 * @returns {number} Parameter value at the slider coordinate.
 */
export const numericSliderValue = (declaration, position) =>
  declaration?.interpolation?.kind === 'LOG_POSITIVE' ? 2 ** position : position;

/**
 * @param {ParameterDeclaration} declaration - A binary32 declaration.
 * @returns {number} Slider-coordinate increment for the numeric readout's arrow keys.
 */
export const nudgeStep = (declaration) => {
  if (declaration.unit === 'count') return 1;
  const span = numericSliderPosition(declaration, Number(declaration.domain?.maximum))
    - numericSliderPosition(declaration, Number(declaration.domain?.minimum));
  return span > 0 ? span / READOUT_STEPS : 0;
};

/** @param {string} id @returns {string} The `<label>.<field>` id's field segment. */
export const fieldOf = (id) => id.slice(id.indexOf('.') + 1);

/** @param {string} id @returns {string} The `<label>.<field>` id's label, or empty for a dotless id. */
export const labelOf = (id) => {
  const dot = id.indexOf('.');
  return dot > 0 ? id.slice(0, dot) : '';
};

/**
 * The parameter ids deactivated by the catalog's topology-field gates.
 * Gated controls are hidden; their values remain in the document.
 * @param {ParameterDeclaration[]} parameters - The document's declarations.
 * @param {Object<string, *>} values - The active preset's values.
 * @param {ChainEntry[]} chain - The document's operator instances.
 * @param {OperatorCatalog} catalog - Catalog declaring each topology field.
 * @returns {Set<string>} The deactivated parameter ids.
 */
export function deactivatedParameterIds(parameters, values, chain, catalog) {
  const operators = new Map(catalog.operators.map((operator) => [operator.id, operator]));
  const operatorByLabel = new Map(chain.map((entry) => [entry.label, operators.get(entry.operator)]));
  /** @type {Set<string>} */
  const deactivated = new Set();
  for (const parameter of parameters) {
    if (!parameter.id.includes('.')) continue;
    const field = fieldOf(parameter.id);
    const label = labelOf(parameter.id);
    const operator = operatorByLabel.get(label);
    const schema = operator?.params.find((candidate) => candidate.id === field);
    if (!schema || !operator) continue;
    if (schema.gated_by && values[`${label}.${schema.gated_by.field}`] === undefined
        && schema.sources === undefined) continue;
    if (!isCatalogFieldLive({label, operator: operator.id}, schema, values)) deactivated.add(parameter.id);
  }
  return deactivated;
}

/**
 * Derives carrier bands and replacement offers from a live chain.
 * @param {{catalog: OperatorCatalog, chain: () => ChainEntry[],
 *   legalSequences: (start: number, deleteCount: number, maxLength: number) => SequenceEntry[]}} source
 */
export function createChainPresentation({ catalog, chain: readChain, legalSequences }) {
  /** @type {Map<string, CatalogOperator>} */
  const operators = new Map(catalog.operators.map((op) => [op.id, op]));
  /** @param {ChainEntry} entry */
  const opOf = (entry) => /** @type {CatalogOperator} */ (operators.get(entry.operator));

  /**
   * @param {number} index - A gap position, 0..chain length.
   * @returns {string} The carrier crossing that gap.
   */
  const carrierAt = (index) => {
    const chain = readChain();
    if (chain.length === 0) return catalog.carriers[0];
    return index === 0 ? opOf(chain[0]).input : opOf(chain[index - 1]).output;
  };

  /**
   * Decomposes the chain into its editable carrier bands: each band's gap range
   * is the chain indices whose carrier is that band's, and the crossing that
   * leaves the band sits after it. The catalog's terminal carrier is the output
   * type and has a band only when the catalog declares an endomorphism on it.
   * @returns {BandLayout[]} One entry per editable carrier the chain stops in,
   *   in catalog order; a carrier it passes over has no band.
   */
  const bandLayout = () => {
    const chain = readChain();
    /** @type {BandLayout[]} */
    const bands = [];
    let index = 0;
    for (const carrier of catalog.carriers) {
      if (carrier === catalog.carriers.at(-1)
          && !catalog.operators.some((op) => op.input === carrier && op.output === carrier)) continue;
      /** @type {number[]} */
      const gaps = [];
      /** @type {number[]} */
      const chips = [];
      if (carrierAt(index) === carrier) {
        gaps.push(index);
        while (index < chain.length) {
          const op = opOf(chain[index]);
          if (op.input !== carrier || op.output !== carrier) break;
          chips.push(index);
          index += 1;
          gaps.push(index);
        }
      }
      let socket = null;
      if (index < chain.length && opOf(chain[index]).input === carrier) {
        socket = index;
        index += 1;
      }
      if (gaps.length === 0 && socket === null) continue;
      bands.push({ carrier, gaps, chips, socket });
    }
    return bands;
  };

  /**
   * @param {BandLayout} band - The band.
   * @returns {number|null} The gap after its last stage, or null without a gap.
   */
  const appendGap = (band) => band.gaps[band.gaps.length - 1] ?? null;

  /**
   * The one-for-one replacement of one chip: an operator the chip already
   * carries keeps its label, and with it every tuned value.
   * @param {number} index - The chip's chain index.
   * @param {string} operatorId - The operator replacing it.
   * @returns {{label?: string, operator: string}} The replacement entry.
   */
  const replacementEntry = (index, operatorId) => {
    const entry = readChain()[index];
    return entry !== undefined && entry.operator === operatorId
      ? { label: entry.label, operator: operatorId } : { operator: operatorId };
  };

  /**
   * The replacement entries a span choice commits: a position the choice keeps
   * on the same operator keeps its instance, and with it every tuned value.
   * @param {SpanChoice} choice - The offer being taken.
   * @returns {Array<{label?: string, operator: string}>} The sequence.
   */
  const choiceEntries = (choice) => choice.operators.map((op, at) =>
    (at < choice.deleteCount ? replacementEntry(choice.start + at, op.id)
      : { operator: op.id }));

  /** @param {CatalogOperator[]} operators @returns {string} The choice's key. */
  const choiceKey = (operators) => operators.map((op) => op.id).join(' ');

  /**
   * What a socket offers in its selector and its replacement palette: the
   * sequences that stand in for the crossing — a longer one re-opening the
   * carrier bands the crossing skips — plus the single operators that swallow
   * it together with preceding carrier bands, including their stages.
   * @param {number} index - The crossing's chain index.
   * @returns {SpanChoice[]} The offers, narrowest span first.
   */
  const socketChoices = (index) => {
    const chain = readChain();
    /** @type {Map<string, SpanChoice>} */
    const choices = new Map();
    /**
     * @param {number} start - Span start.
     * @param {number} deleteCount - Span length.
     * @param {number} maxLength - Longest sequence to offer.
     * @returns {void}
     */
    const offer = (start, deleteCount, maxLength) => {
      for (const { operators } of legalSequences(start, deleteCount, maxLength)) {
        if (isProjectedSource(operators) && operators[0].id !== DEFAULT_SOURCE_PROJECTION) continue;
        const key = choiceKey(operators);
        if (!choices.has(key)) choices.set(key, { start, deleteCount, operators });
      }
    };
    offer(index, 1, catalog.carriers.length - 1);
    for (let start = index; start > 0; start -= 1) {
      const previous = opOf(chain[start - 1]);
      if (previous.input === previous.output) continue;
      offer(start - 1, index - start + 2, 1);
    }
    return [...choices.values()];
  };

  /**
   * @param {number} index - A chip's chain index.
   * @param {number} step - -1 for the earlier neighbour, 1 for the later one.
   * @returns {boolean} Whether that neighbour is an endomorphism of the same
   *   carrier, which is the only direction a reorder can name.
   */
  const sharesBand = (index, step) => {
    const chain = readChain();
    const neighbour = chain[index + step];
    if (neighbour === undefined) return false;
    const op = opOf(chain[index]);
    return opOf(neighbour).input === op.input && opOf(neighbour).output === op.output;
  };

  return { opOf, bandLayout, appendGap, choiceEntries, choiceKey, socketChoices, sharesBand };
}
