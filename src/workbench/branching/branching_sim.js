/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Spherical and 3D volumetric fractal branching simulation driven by a 4D noise
 * field, supporting continuous growth with time-based fadeout, wave bursts, and
 * field-locked instant fractal evaluation.
 */

import { formatFloatCpp } from '../../shared/cpp_format.js';
import {
  createRng,
  mixSeed,
  sampleNoiseScalar,
  sampleSphereTangentField,
  seededUnit,
} from './branching_noise.js';

export const MAX_SEGMENTS = 16384;
export const MAX_TIP_CAP = 1024;
const MAX_ARC_STEP = 0.022;
const DEG_TO_RAD = Math.PI / 180;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * @typedef {'continuous'|'burst'|'instant'} GrowthMode
 * @typedef {'surface'|'volume'} GeometrySpace
 * @typedef {'single'|'bipolar'|'equator'|'symmetric'|'scatter'} RootLayout
 * @typedef {'smooth'|'linear'|'afterglow'|'crisp'} FadeCurve
 * @typedef {'depth'|'age'|'noise'|'lineage'} ColorMode
 * @typedef {'bioluminescent'|'plasma'|'ember'|'coral'|'glacier'|'lichen'} PaletteId
 * @typedef {import('./branching_noise.js').NoiseType} NoiseType
 * @typedef {import('./branching_noise.js').SteeringMode} SteeringMode
 */

/**
 * @typedef {{
 *   growthMode: GrowthMode,
 *   space: GeometrySpace,
 *   rootLayout: RootLayout,
 *   rootCount: number,
 *   maxDepth: number,
 *   childCount: number,
 *   branchAngle: number,
 *   branchAsymmetry: number,
 *   splitInterval: number,
 *   lengthDecay: number,
 *   speedDecay: number,
 *   angleJitter: number,
 *   intervalJitter: number,
 *   lateralChance: number,
 *   terminationChance: number,
 *   tropism: number,
 *   growthSpeed: number,
 *   spawnRate: number,
 *   maxActiveTips: number,
 *   fadeEnabled: boolean,
 *   fadeDuration: number,
 *   fadeCurve: FadeCurve,
 *   depthFadeScale: number,
 *   noiseType: NoiseType,
 *   steeringMode: SteeringMode,
 *   animateNoise: boolean,
 *   noiseSpeed: number,
 *   noiseDrift: number,
 *   noiseScale: number,
 *   noiseStrength: number,
 *   octaves: number,
 *   lacunarity: number,
 *   gain: number,
 *   smoothing: number,
 *   seed: number,
 *   colorMode: ColorMode,
 *   palette: PaletteId,
 *   lineWidth: number,
 *   widthTaper: number,
 *   glowIntensity: number,
 *   showTips: boolean,
 *   showNoiseField: boolean,
 *   showWireframe: boolean,
 *   autoRotate: boolean,
 * }} BranchingParams
 */

/**
 * @typedef {{
 *   label: string,
 *   min: number,
 *   max: number,
 *   step: number,
 *   scale: number,
 *   decimals: number,
 *   integer?: boolean,
 * }} BranchSliderSpec
 */

/**
 * @typedef {'growthSpeed'|'spawnRate'|'maxActiveTips'|'fadeDuration'|'depthFadeScale'
 *   |'rootCount'|'maxDepth'|'childCount'|'branchAngle'|'branchAsymmetry'
 *   |'splitInterval'|'lengthDecay'|'speedDecay'|'angleJitter'|'intervalJitter'
 *   |'lateralChance'|'terminationChance'|'tropism'|'noiseSpeed'|'noiseDrift'
 *   |'noiseScale'|'noiseStrength'|'octaves'|'lacunarity'|'gain'|'smoothing'
 *   |'lineWidth'|'widthTaper'|'glowIntensity'} BranchSliderKey
 */

/** @type {Record<PaletteId, {name: string, stops: [number, number, number][]}>} */
export const PALETTES = {
  bioluminescent: {
    name: 'Bioluminescent',
    stops: [
      [0.92, 1.0, 0.98],
      [0.18, 0.94, 0.78],
      [0.08, 0.56, 0.92],
      [0.16, 0.18, 0.58],
    ],
  },
  plasma: {
    name: 'Arc Plasma',
    stops: [
      [1.0, 0.98, 1.0],
      [0.76, 0.52, 1.0],
      [0.36, 0.28, 0.98],
      [0.12, 0.18, 0.62],
    ],
  },
  ember: {
    name: 'Solar Ember',
    stops: [
      [1.0, 0.97, 0.78],
      [1.0, 0.62, 0.16],
      [0.90, 0.20, 0.14],
      [0.36, 0.08, 0.18],
    ],
  },
  coral: {
    name: 'Reef Coral',
    stops: [
      [1.0, 0.95, 0.88],
      [1.0, 0.54, 0.58],
      [0.86, 0.22, 0.56],
      [0.34, 0.12, 0.44],
    ],
  },
  glacier: {
    name: 'Glacier Frost',
    stops: [
      [0.96, 0.99, 1.0],
      [0.58, 0.88, 1.0],
      [0.18, 0.58, 0.88],
      [0.08, 0.26, 0.48],
    ],
  },
  lichen: {
    name: 'Golden Lichen',
    stops: [
      [0.96, 1.0, 0.72],
      [0.64, 0.90, 0.24],
      [0.88, 0.60, 0.14],
      [0.44, 0.24, 0.12],
    ],
  },
};

/** @type {Record<BranchSliderKey, BranchSliderSpec>} */
export const SLIDER_SPECS = {
  growthSpeed: { label: 'Speed', min: 0.1, max: 3.5, step: 0.02, scale: 100, decimals: 2 },
  spawnRate: { label: 'Spawn/s', min: 0.2, max: 16, step: 0.2, scale: 10, decimals: 1 },
  maxActiveTips: { label: 'Max Tips', min: 16, max: MAX_TIP_CAP, step: 16, scale: 1, decimals: 0, integer: true },
  fadeDuration: { label: 'Fade (s)', min: 0.4, max: 16, step: 0.1, scale: 10, decimals: 1 },
  depthFadeScale: { label: 'Twig TTL', min: 0.25, max: 1.0, step: 0.01, scale: 100, decimals: 2 },
  rootCount: { label: 'Roots', min: 1, max: 16, step: 1, scale: 1, decimals: 0, integer: true },
  maxDepth: { label: 'Depth', min: 1, max: 9, step: 1, scale: 1, decimals: 0, integer: true },
  childCount: { label: 'Children', min: 2, max: 4, step: 1, scale: 1, decimals: 0, integer: true },
  branchAngle: { label: 'Angle°', min: 5, max: 90, step: 1, scale: 1, decimals: 0 },
  branchAsymmetry: { label: 'Skew', min: -1, max: 1, step: 0.02, scale: 100, decimals: 2 },
  splitInterval: { label: 'Length', min: 0.05, max: 0.7, step: 0.01, scale: 100, decimals: 2 },
  lengthDecay: { label: 'Scale', min: 0.45, max: 1.05, step: 0.01, scale: 100, decimals: 2 },
  speedDecay: { label: 'Vel Scale', min: 0.5, max: 1.15, step: 0.01, scale: 100, decimals: 2 },
  angleJitter: { label: 'Ang Jit', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
  intervalJitter: { label: 'Len Jit', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
  lateralChance: { label: 'Budding', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
  terminationChance: { label: 'Prune', min: 0, max: 0.6, step: 0.02, scale: 100, decimals: 2 },
  tropism: { label: 'Tropism', min: -1, max: 1, step: 0.02, scale: 100, decimals: 2 },
  noiseSpeed: { label: 'Evolution', min: 0, max: 3, step: 0.02, scale: 100, decimals: 2 },
  noiseDrift: { label: 'Flow Wind', min: 0, max: 2, step: 0.02, scale: 100, decimals: 2 },
  noiseScale: { label: 'Freq', min: 0.3, max: 10, step: 0.05, scale: 100, decimals: 2 },
  noiseStrength: { label: 'Warp', min: 0, max: 4, step: 0.02, scale: 100, decimals: 2 },
  octaves: { label: 'Octaves', min: 1, max: 5, step: 1, scale: 1, decimals: 0, integer: true },
  lacunarity: { label: 'Lacunar', min: 1.5, max: 3, step: 0.05, scale: 100, decimals: 2 },
  gain: { label: 'Gain', min: 0.2, max: 0.85, step: 0.01, scale: 100, decimals: 2 },
  smoothing: { label: 'Inertia', min: 0, max: 0.95, step: 0.01, scale: 100, decimals: 2 },
  lineWidth: { label: 'Width', min: 0.5, max: 5, step: 0.1, scale: 10, decimals: 1 },
  widthTaper: { label: 'Taper', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
  glowIntensity: { label: 'Glow', min: 0, max: 1.5, step: 0.05, scale: 100, decimals: 2 },
};

/** @type {BranchingParams} */
export const BRANCHING_DEFAULTS = {
  growthMode: 'continuous',
  space: 'surface',
  rootLayout: 'scatter',
  rootCount: 4,
  maxDepth: 6,
  childCount: 2,
  branchAngle: 32,
  branchAsymmetry: 0,
  splitInterval: 0.24,
  lengthDecay: 0.78,
  speedDecay: 0.9,
  angleJitter: 0.22,
  intervalJitter: 0.24,
  lateralChance: 0.28,
  terminationChance: 0.08,
  tropism: 0,
  growthSpeed: 0.92,
  spawnRate: 2.2,
  maxActiveTips: 256,
  fadeEnabled: true,
  fadeDuration: 5.5,
  fadeCurve: 'smooth',
  depthFadeScale: 0.76,
  noiseType: 'curl',
  steeringMode: 'deflect',
  animateNoise: true,
  noiseSpeed: 0.55,
  noiseDrift: 0.22,
  noiseScale: 2.4,
  noiseStrength: 1.45,
  octaves: 3,
  lacunarity: 2.05,
  gain: 0.52,
  smoothing: 0.68,
  seed: 1337,
  colorMode: 'age',
  palette: 'bioluminescent',
  lineWidth: 2.2,
  widthTaper: 0.72,
  glowIntensity: 0.75,
  showTips: true,
  showNoiseField: false,
  showWireframe: true,
  autoRotate: false,
};

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   desc: string,
 *   values: Partial<BranchingParams>,
 * }} BranchingPreset
 */

/** @type {BranchingPreset[]} */
export const BRANCHING_PRESETS = [
  {
    id: 'mycelium',
    name: 'Bioluminescent Mycelium',
    desc: 'Continuous curl-steered hyphae with lateral budding and smooth fadeout.',
    values: { ...BRANCHING_DEFAULTS },
  },
  {
    id: 'storm',
    name: 'Ball Lightning',
    desc: 'Jagged ridged-noise leaders leaping from the poles with rapid plasma afterglow.',
    values: {
      growthMode: 'continuous',
      space: 'surface',
      rootLayout: 'bipolar',
      rootCount: 4,
      maxDepth: 7,
      childCount: 2,
      branchAngle: 38,
      branchAsymmetry: 0.18,
      splitInterval: 0.19,
      lengthDecay: 0.74,
      speedDecay: 0.96,
      angleJitter: 0.48,
      intervalJitter: 0.42,
      lateralChance: 0.56,
      terminationChance: 0.14,
      tropism: 0,
      growthSpeed: 2.3,
      spawnRate: 5.0,
      maxActiveTips: 320,
      fadeEnabled: true,
      fadeDuration: 1.8,
      fadeCurve: 'afterglow',
      depthFadeScale: 0.62,
      noiseType: 'ridged',
      steeringMode: 'modulated',
      animateNoise: true,
      noiseSpeed: 1.35,
      noiseDrift: 0.4,
      noiseScale: 4.2,
      noiseStrength: 2.6,
      octaves: 4,
      lacunarity: 2.2,
      gain: 0.58,
      smoothing: 0.12,
      colorMode: 'age',
      palette: 'plasma',
      lineWidth: 2.4,
      widthTaper: 0.82,
      glowIntensity: 1.15,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'seafan',
    name: 'Swaying Sea Fan',
    desc: 'Field-locked 7-generation fractal canopy waving live in an animated FBM current.',
    values: {
      growthMode: 'instant',
      space: 'surface',
      rootLayout: 'equator',
      rootCount: 4,
      maxDepth: 7,
      childCount: 2,
      branchAngle: 26,
      branchAsymmetry: 0.08,
      splitInterval: 0.25,
      lengthDecay: 0.79,
      speedDecay: 0.92,
      angleJitter: 0.1,
      intervalJitter: 0.08,
      lateralChance: 0,
      terminationChance: 0,
      tropism: 0.42,
      growthSpeed: 1.0,
      spawnRate: 2.0,
      maxActiveTips: 512,
      fadeEnabled: false,
      fadeDuration: 6.0,
      fadeCurve: 'smooth',
      depthFadeScale: 0.85,
      noiseType: 'simplex',
      steeringMode: 'deflect',
      animateNoise: true,
      noiseSpeed: 0.68,
      noiseDrift: 0.3,
      noiseScale: 1.9,
      noiseStrength: 1.55,
      octaves: 3,
      lacunarity: 2.0,
      gain: 0.5,
      smoothing: 0.78,
      colorMode: 'depth',
      palette: 'coral',
      lineWidth: 2.5,
      widthTaper: 0.76,
      glowIntensity: 0.65,
      showTips: false,
      showNoiseField: false,
    },
  },
  {
    id: 'frost',
    name: 'Frost Dendrites',
    desc: 'Symmetric 6-hub crystalline arms guided by cellular Voronoi veins.',
    values: {
      growthMode: 'burst',
      space: 'surface',
      rootLayout: 'symmetric',
      rootCount: 6,
      maxDepth: 6,
      childCount: 3,
      branchAngle: 58,
      branchAsymmetry: 0,
      splitInterval: 0.21,
      lengthDecay: 0.7,
      speedDecay: 0.86,
      angleJitter: 0.04,
      intervalJitter: 0.06,
      lateralChance: 0.64,
      terminationChance: 0.04,
      tropism: 0,
      growthSpeed: 0.74,
      spawnRate: 1.6,
      maxActiveTips: 448,
      fadeEnabled: true,
      fadeDuration: 7.5,
      fadeCurve: 'crisp',
      depthFadeScale: 0.82,
      noiseType: 'cellular',
      steeringMode: 'modulated',
      animateNoise: true,
      noiseSpeed: 0.32,
      noiseDrift: 0.08,
      noiseScale: 3.4,
      noiseStrength: 0.9,
      octaves: 2,
      lacunarity: 2.0,
      gain: 0.45,
      smoothing: 0.5,
      colorMode: 'depth',
      palette: 'glacier',
      lineWidth: 1.9,
      widthTaper: 0.78,
      glowIntensity: 0.85,
      showTips: true,
      showNoiseField: true,
    },
  },
  {
    id: 'delta',
    name: 'Estuary Currents',
    desc: 'Flow-aligned curl streamlines splitting into asymmetric river deltas.',
    values: {
      growthMode: 'continuous',
      space: 'surface',
      rootLayout: 'bipolar',
      rootCount: 6,
      maxDepth: 6,
      childCount: 2,
      branchAngle: 22,
      branchAsymmetry: 0.34,
      splitInterval: 0.28,
      lengthDecay: 0.82,
      speedDecay: 0.94,
      angleJitter: 0.18,
      intervalJitter: 0.22,
      lateralChance: 0.36,
      terminationChance: 0.1,
      tropism: -0.22,
      growthSpeed: 0.86,
      spawnRate: 2.6,
      maxActiveTips: 288,
      fadeEnabled: true,
      fadeDuration: 8.5,
      fadeCurve: 'smooth',
      depthFadeScale: 0.72,
      noiseType: 'curl',
      steeringMode: 'align',
      animateNoise: true,
      noiseSpeed: 0.42,
      noiseDrift: 0.18,
      noiseScale: 2.1,
      noiseStrength: 2.1,
      octaves: 3,
      lacunarity: 2.0,
      gain: 0.52,
      smoothing: 0.8,
      colorMode: 'noise',
      palette: 'glacier',
      lineWidth: 2.1,
      widthTaper: 0.68,
      glowIntensity: 0.6,
      showTips: true,
      showNoiseField: true,
    },
  },
  {
    id: 'solar',
    name: 'Corona Filaments',
    desc: '3D volumetric interior flares erupting outward with domain-warped ember trails.',
    values: {
      growthMode: 'continuous',
      space: 'volume',
      rootLayout: 'symmetric',
      rootCount: 6,
      maxDepth: 6,
      childCount: 2,
      branchAngle: 28,
      branchAsymmetry: -0.14,
      splitInterval: 0.22,
      lengthDecay: 0.78,
      speedDecay: 0.92,
      angleJitter: 0.3,
      intervalJitter: 0.26,
      lateralChance: 0.32,
      terminationChance: 0.08,
      tropism: 0.18,
      growthSpeed: 1.15,
      spawnRate: 3.4,
      maxActiveTips: 320,
      fadeEnabled: true,
      fadeDuration: 3.8,
      fadeCurve: 'afterglow',
      depthFadeScale: 0.58,
      noiseType: 'warped',
      steeringMode: 'deflect',
      animateNoise: true,
      noiseSpeed: 0.85,
      noiseDrift: 0.35,
      noiseScale: 2.6,
      noiseStrength: 1.85,
      octaves: 3,
      lacunarity: 2.1,
      gain: 0.55,
      smoothing: 0.55,
      colorMode: 'age',
      palette: 'ember',
      lineWidth: 2.6,
      widthTaper: 0.75,
      glowIntensity: 1.05,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'fern',
    name: 'Golden Fronds',
    desc: 'Field-locked asymmetric fronds with high lateral budding and polar tropism.',
    values: {
      growthMode: 'instant',
      space: 'surface',
      rootLayout: 'equator',
      rootCount: 5,
      maxDepth: 8,
      childCount: 2,
      branchAngle: 36,
      branchAsymmetry: 0.42,
      splitInterval: 0.22,
      lengthDecay: 0.8,
      speedDecay: 0.9,
      angleJitter: 0.06,
      intervalJitter: 0.05,
      lateralChance: 0.82,
      terminationChance: 0,
      tropism: 0.52,
      growthSpeed: 0.9,
      spawnRate: 2.0,
      maxActiveTips: 512,
      fadeEnabled: true,
      fadeDuration: 6.5,
      fadeCurve: 'smooth',
      depthFadeScale: 0.9,
      noiseType: 'warped',
      steeringMode: 'deflect',
      animateNoise: true,
      noiseSpeed: 0.5,
      noiseDrift: 0.2,
      noiseScale: 1.75,
      noiseStrength: 1.1,
      octaves: 3,
      lacunarity: 2.0,
      gain: 0.48,
      smoothing: 0.82,
      colorMode: 'lineage',
      palette: 'lichen',
      lineWidth: 2.3,
      widthTaper: 0.8,
      glowIntensity: 0.55,
      showTips: false,
      showNoiseField: false,
    },
  },
  {
    id: 'capillaries',
    name: 'Living Capillaries',
    desc: 'Long-lived main arteries sprouting fast-fading ternary capillary beds.',
    values: {
      growthMode: 'continuous',
      space: 'surface',
      rootLayout: 'scatter',
      rootCount: 3,
      maxDepth: 6,
      childCount: 3,
      branchAngle: 42,
      branchAsymmetry: 0,
      splitInterval: 0.26,
      lengthDecay: 0.68,
      speedDecay: 0.84,
      angleJitter: 0.26,
      intervalJitter: 0.2,
      lateralChance: 0.44,
      terminationChance: 0.12,
      tropism: 0,
      growthSpeed: 0.96,
      spawnRate: 2.0,
      maxActiveTips: 384,
      fadeEnabled: true,
      fadeDuration: 7.2,
      fadeCurve: 'smooth',
      depthFadeScale: 0.42,
      noiseType: 'curl',
      steeringMode: 'modulated',
      animateNoise: true,
      noiseSpeed: 0.6,
      noiseDrift: 0.15,
      noiseScale: 2.8,
      noiseStrength: 1.5,
      octaves: 3,
      lacunarity: 2.05,
      gain: 0.5,
      smoothing: 0.64,
      colorMode: 'depth',
      palette: 'coral',
      lineWidth: 2.4,
      widthTaper: 0.86,
      glowIntensity: 0.8,
      showTips: true,
      showNoiseField: false,
    },
  },
];

const GROWTH_MODES = new Set(['continuous', 'burst', 'instant']);
const SPACES = new Set(['surface', 'volume']);
const ROOT_LAYOUTS = new Set(['single', 'bipolar', 'equator', 'symmetric', 'scatter']);
const FADE_CURVES = new Set(['smooth', 'linear', 'afterglow', 'crisp']);
const NOISE_TYPES = new Set(['simplex', 'curl', 'ridged', 'warped', 'cellular']);
const STEERING_MODES = new Set(['deflect', 'align', 'modulated']);
const COLOR_MODES = new Set(['depth', 'age', 'noise', 'lineage']);

/**
 * Clamps and validates a candidate parameter patch onto an existing parameter set.
 * @param {BranchingParams} current - Base parameters.
 * @param {Partial<BranchingParams>} patch - Requested updates.
 * @returns {BranchingParams} Validated copy.
 */
export function sanitizeBranchingParams(current, patch) {
  const next = { ...current };

  if (patch.growthMode && GROWTH_MODES.has(patch.growthMode)) next.growthMode = patch.growthMode;
  if (patch.space && SPACES.has(patch.space)) next.space = patch.space;
  if (patch.rootLayout && ROOT_LAYOUTS.has(patch.rootLayout)) next.rootLayout = patch.rootLayout;
  if (patch.fadeCurve && FADE_CURVES.has(patch.fadeCurve)) next.fadeCurve = patch.fadeCurve;
  if (patch.noiseType && NOISE_TYPES.has(patch.noiseType)) next.noiseType = patch.noiseType;
  if (patch.steeringMode && STEERING_MODES.has(patch.steeringMode)) next.steeringMode = patch.steeringMode;
  if (patch.colorMode && COLOR_MODES.has(patch.colorMode)) next.colorMode = patch.colorMode;
  if (patch.palette && Object.hasOwn(PALETTES, patch.palette)) next.palette = patch.palette;

  for (const key of /** @type {const} */ ([
    'fadeEnabled', 'animateNoise', 'showTips', 'showNoiseField', 'showWireframe', 'autoRotate',
  ])) {
    if (typeof patch[key] === 'boolean') next[key] = patch[key];
  }

  for (const key of /** @type {BranchSliderKey[]} */ (Object.keys(SLIDER_SPECS))) {
    const raw = patch[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const spec = SLIDER_SPECS[key];
    const clamped = Math.max(spec.min, Math.min(spec.max, raw));
    next[key] = spec.integer ? Math.round(clamped) : clamped;
  }

  if (typeof patch.seed === 'number' && Number.isFinite(patch.seed)) {
    next.seed = Math.max(1, Math.min(999999, Math.round(Math.abs(patch.seed)) || 1));
  }
  return next;
}

/**
 * Formats the active branching configuration as a C++ struct initializer.
 * @param {BranchingParams} p - Current parameters.
 * @returns {string} C++ initializer snippet.
 */
export function branchingCodeString(p) {
  const f = (/** @type {number} */ v) => formatFloatCpp(v, 3);
  return [
    'BranchingParams{',
    `  .root_count = ${p.rootCount}, .max_depth = ${p.maxDepth}, .children = ${p.childCount},`,
    `  .branch_angle_rad = ${f(p.branchAngle * DEG_TO_RAD)}, .asymmetry = ${f(p.branchAsymmetry)},`,
    `  .split_arc = ${f(p.splitInterval)}, .length_decay = ${f(p.lengthDecay)}, .speed_decay = ${f(p.speedDecay)},`,
    `  .lateral_chance = ${f(p.lateralChance)}, .tropism = ${f(p.tropism)}, .growth_speed = ${f(p.growthSpeed)},`,
    `  .fade_enabled = ${p.fadeEnabled}, .fade_seconds = ${f(p.fadeDuration)}, .depth_fade = ${f(p.depthFadeScale)},`,
    `  .noise_scale = ${f(p.noiseScale)}, .noise_strength = ${f(p.noiseStrength)}, .noise_speed = ${f(p.noiseSpeed)},`,
    `  .octaves = ${p.octaves}, .lacunarity = ${f(p.lacunarity)}, .gain = ${f(p.gain)},`,
    `  .smoothing = ${f(p.smoothing)}, .seed = ${p.seed},`,
    '};',
  ].join('\n');
}

/**
 * Deterministic perpendicular unit vector to unit vector (x, y, z).
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {[number, number, number]}
 */
function perpendicularUnit(x, y, z) {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  let rx = 0;
  let ry = 0;
  let rz = 0;
  if (ax <= ay && ax <= az) rx = 1;
  else if (ay <= az) ry = 1;
  else rz = 1;
  const cx = y * rz - z * ry;
  const cy = z * rx - x * rz;
  const cz = x * ry - y * rx;
  const len = Math.hypot(cx, cy, cz) || 1;
  return [cx / len, cy / len, cz / len];
}

/**
 * Rotates vector `v` around unit axis `k` by `angle` radians (Rodrigues' formula).
 * @param {number} vx
 * @param {number} vy
 * @param {number} vz
 * @param {number} kx
 * @param {number} ky
 * @param {number} kz
 * @param {number} angle
 * @returns {[number, number, number]}
 */
function rotateAroundAxis(vx, vy, vz, kx, ky, kz, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = kx * vx + ky * vy + kz * vz;
  const cx = ky * vz - kz * vy;
  const cy = kz * vx - kx * vz;
  const cz = kx * vy - ky * vx;
  const kScale = dot * (1 - c);
  return [
    vx * c + cx * s + kx * kScale,
    vy * c + cy * s + ky * kScale,
    vz * c + cz * s + kz * kScale,
  ];
}

/**
 * @typedef {{
 *   px: number, py: number, pz: number,
 *   hx: number, hy: number, hz: number,
 *   angVel1: number, angVel2: number,
 *   depth: number,
 *   arcSinceSplit: number,
 *   targetSplitArc: number,
 *   baseSplitArc: number,
 *   speedScale: number,
 *   widthFactor: number,
 *   rootHue: number,
 *   nodeSeed: number,
 *   pathTime: number,
 * }} BranchTip
 */

export class BranchingSimulator {
  /**
   * @param {Partial<BranchingParams>} [initial]
   */
  constructor(initial = {}) {
    /** @type {BranchingParams} */
    this.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, initial);

    this.segStart = new Float32Array(MAX_SEGMENTS * 3);
    this.segEnd = new Float32Array(MAX_SEGMENTS * 3);
    // [birthTime, invLifetime, widthFactor, colorScalar]
    this.segMeta = new Float32Array(MAX_SEGMENTS * 4);
    // [depthNorm, rootHue]
    this.segExtra = new Float32Array(MAX_SEGMENTS * 2);

    this.tipPositions = new Float32Array(MAX_TIP_CAP * 3);
    this.tipColors = new Float32Array(MAX_TIP_CAP * 3);

    /** @type {BranchTip[]} */
    this.activeTips = [];
    this.segmentCursor = 0;
    this.segmentTotal = 0;
    this.segmentsVersion = 0;
    this.tipsVersion = 0;
    this.simTime = 0;
    this.noiseTime = 0;
    this.spawnCarry = 0;
    this.spawnCounter = 0;
    this.burstCooldown = 0;
    this.maxGenerationReached = 0;
    this.rng = createRng(this.params.seed);

    this.regrow({ warmupSeconds: 0.45 });
  }

  /**
   * Applies validated parameter updates. Structural changes in instant mode
   * rebuild immediately so scrubbed sliders show live feedback even while paused.
   * @param {Partial<BranchingParams>} patch
   * @param {{rebuildInstant?: boolean}} [opts]
   */
  setParams(patch, opts = {}) {
    const prevMode = this.params.growthMode;
    const prevSpace = this.params.space;
    const prevSeed = this.params.seed;
    this.params = sanitizeBranchingParams(this.params, patch);

    if (this.params.seed !== prevSeed) {
      this.rng = createRng(this.params.seed);
    }

    if (this.params.growthMode !== prevMode || this.params.space !== prevSpace) {
      this.regrow({ warmupSeconds: this.params.growthMode === 'instant' ? 0 : 0.35 });
      return;
    }

    if (this.params.growthMode === 'instant' && (opts.rebuildInstant ?? true)) {
      this.rebuildInstantTree();
    }
  }

  /**
   * Applies a named preset and resets the simulation cleanly.
   * @param {string} presetId
   * @returns {boolean} True when the preset existed.
   */
  applyPreset(presetId) {
    const preset = BRANCHING_PRESETS.find((entry) => entry.id === presetId);
    if (!preset) return false;
    this.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, {
      ...preset.values,
      seed: this.params.seed,
      autoRotate: this.params.autoRotate,
      showWireframe: this.params.showWireframe,
    });
    this.regrow({ warmupSeconds: this.params.growthMode === 'instant' ? 0 : 0.45 });
    return true;
  }

  /**
   * Resets to a new seed and regrows.
   * @param {number} [newSeed]
   * @returns {number} Active seed.
   */
  reseed(newSeed) {
    const next = typeof newSeed === 'number' && Number.isFinite(newSeed)
      ? Math.max(1, Math.min(999999, Math.round(Math.abs(newSeed)) || 1))
      : Math.max(1, Math.floor(this.rng() * 999999));
    this.params.seed = next;
    this.rng = createRng(next);
    this.regrow({ warmupSeconds: this.params.growthMode === 'instant' ? 0 : 0.45 });
    return next;
  }

  /**
   * Clears all segments and reseeds root branches.
   * @param {{warmupSeconds?: number}} [opts]
   */
  regrow(opts = {}) {
    this.activeTips.length = 0;
    this.segmentCursor = 0;
    this.segmentTotal = 0;
    this.simTime = 0;
    this.spawnCarry = 0;
    this.spawnCounter = 0;
    this.burstCooldown = 0;
    this.maxGenerationReached = 0;
    this.rng = createRng(this.params.seed);

    if (this.params.growthMode === 'instant') {
      this.rebuildInstantTree();
      return;
    }

    this.#spawnInitialWave();
    const warmup = opts.warmupSeconds ?? 0;
    if (warmup > 0) {
      const steps = Math.max(1, Math.round(warmup / (1 / 60)));
      const dt = warmup / steps;
      for (let i = 0; i < steps; i++) this.step(dt);
    } else {
      this.#syncTipBuffers();
      this.segmentsVersion += 1;
    }
  }

  /**
   * Advances the simulation by `dt` seconds.
   * @param {number} dt - Frame delta in seconds.
   */
  step(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    const clampedDt = Math.min(0.1, dt);
    this.simTime += clampedDt;
    if (this.params.animateNoise) {
      this.noiseTime += clampedDt * this.params.noiseSpeed;
    }

    if (this.params.growthMode === 'instant') {
      this.rebuildInstantTree();
      return;
    }

    if (this.params.growthMode === 'continuous') {
      this.spawnCarry += clampedDt * this.params.spawnRate;
      while (this.spawnCarry >= 1) {
        this.spawnCarry -= 1;
        if (this.activeTips.length < this.params.maxActiveTips) {
          this.#spawnSingleRoot(this.spawnCounter++);
        }
      }
      if (this.activeTips.length === 0) {
        this.#spawnSingleRoot(this.spawnCounter++);
      }
    } else if (this.params.growthMode === 'burst') {
      if (this.activeTips.length === 0 && this.params.fadeEnabled) {
        this.burstCooldown += clampedDt;
        if (this.burstCooldown >= this.params.fadeDuration * 0.92) {
          this.burstCooldown = 0;
          this.#spawnInitialWave();
        }
      }
    }

    this.#advanceActiveTips(clampedDt);
    this.#syncTipBuffers();
  }

  /**
   * Deterministically evaluates the full multi-generation fractal tree for the
   * current `noiseTime` without incremental state drift.
   */
  rebuildInstantTree() {
    this.activeTips.length = 0;
    this.segmentCursor = 0;
    this.segmentTotal = 0;
    this.maxGenerationReached = 0;
    this.spawnCounter = 0;

    const roots = this.#buildWaveRoots(this.params.rootCount, 0);
    /** @type {BranchTip[]} */
    const queue = [...roots];
    const maxBudget = MAX_SEGMENTS;

    while (queue.length > 0 && this.segmentTotal < maxBudget) {
      const tip = /** @type {BranchTip} */ (queue.shift());
      if (tip.depth > this.maxGenerationReached) this.maxGenerationReached = tip.depth;
      let remaining = tip.targetSplitArc;
      let guard = 0;
      while (remaining > 1e-5 && this.segmentTotal < maxBudget && guard++ < 256) {
        const arc = Math.min(MAX_ARC_STEP, remaining);
        this.#stepTipByArc(tip, arc, true);
        remaining -= arc;
      }
      if (tip.depth + 1 < this.params.maxDepth && queue.length < MAX_TIP_CAP * 2) {
        const children = this.#splitTip(tip, MAX_TIP_CAP * 2 - queue.length);
        for (const child of children) queue.push(child);
      }
    }

    this.#syncTipBuffers();
    this.segmentsVersion += 1;
  }

  /**
   * Computes live telemetry counts at the current `simTime`.
   * @returns {{activeTips: number, liveSegments: number, maxGenerationReached: number, simTime: number, noiseTime: number}}
   */
  getStats() {
    let liveSegments = this.segmentTotal;
    if (this.params.fadeEnabled && this.segmentTotal > 0) {
      liveSegments = 0;
      const now = this.simTime;
      for (let i = 0; i < this.segmentTotal; i++) {
        const m = i * 4;
        const birth = this.segMeta[m];
        const invLife = this.segMeta[m + 1];
        if ((now - birth) * invLife < 1) liveSegments += 1;
      }
    }
    return {
      activeTips: this.activeTips.length,
      liveSegments,
      maxGenerationReached: this.maxGenerationReached + 1,
      simTime: this.simTime,
      noiseTime: this.noiseTime,
    };
  }

  #spawnInitialWave() {
    const roots = this.#buildWaveRoots(this.params.rootCount, this.spawnCounter);
    this.spawnCounter += roots.length;
    for (const root of roots) {
      if (this.activeTips.length < this.params.maxActiveTips) {
        this.activeTips.push(root);
      }
    }
  }

  /**
   * @param {number} serial
   */
  #spawnSingleRoot(serial) {
    const count = Math.max(1, this.params.rootCount);
    const index = serial % count;
    const waveSalt = Math.floor(serial / count);
    const root = this.#createRootTip(index, count, mixSeed(this.params.seed, serial * 7919 + waveSalt * 31 + 17));
    this.activeTips.push(root);
  }

  /**
   * @param {number} count
   * @param {number} serialOffset
   * @returns {BranchTip[]}
   */
  #buildWaveRoots(count, serialOffset) {
    /** @type {BranchTip[]} */
    const out = [];
    const n = Math.max(1, count);
    for (let i = 0; i < n; i++) {
      const nodeSeed = mixSeed(this.params.seed, (serialOffset + i) * 7919 + 17);
      out.push(this.#createRootTip(i, n, nodeSeed));
    }
    return out;
  }

  /**
   * @param {number} index
   * @param {number} total
   * @param {number} nodeSeed
   * @returns {BranchTip}
   */
  #createRootTip(index, total, nodeSeed) {
    const p = this.params;
    const u0 = seededUnit(nodeSeed, 1);
    const u1 = seededUnit(nodeSeed, 2);
    const u2 = seededUnit(nodeSeed, 3);
    /** @type {number} */
    let px;
    /** @type {number} */
    let py;
    /** @type {number} */
    let pz;
    /** @type {number} */
    let hx;
    /** @type {number} */
    let hy;
    /** @type {number} */
    let hz;

    if (p.space === 'volume') {
      const phi = u0 * Math.PI * 2;
      const cosTheta = p.rootLayout === 'single' ? 1
        : p.rootLayout === 'bipolar' ? (index % 2 === 0 ? 1 : -1)
          : p.rootLayout === 'equator' ? 0
            : 1 - 2 * ((index + 0.5) / Math.max(1, total));
      const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
      const az = p.rootLayout === 'scatter' ? phi : (index / Math.max(1, total)) * Math.PI * 2 + index * GOLDEN_ANGLE * 0.25;
      hx = sinTheta * Math.cos(az);
      hy = cosTheta;
      hz = sinTheta * Math.sin(az);
      const r0 = 0.08;
      px = hx * r0;
      py = hy * r0;
      pz = hz * r0;
    } else {
      switch (p.rootLayout) {
        case 'single': {
          px = 0; py = 1; pz = 0;
          const az = (index / Math.max(1, total)) * Math.PI * 2 + (u0 - 0.5) * 0.2;
          hx = Math.cos(az); hy = 0; hz = Math.sin(az);
          break;
        }
        case 'bipolar': {
          const north = index % 2 === 0;
          px = 0; py = north ? 1 : -1; pz = 0;
          const half = Math.max(1, Math.ceil(total / 2));
          const slot = Math.floor(index / 2);
          const az = (slot / half) * Math.PI * 2 + (north ? 0 : Math.PI / half) + (u0 - 0.5) * 0.25;
          hx = Math.cos(az); hy = 0; hz = Math.sin(az);
          break;
        }
        case 'equator': {
          const az = (index / Math.max(1, total)) * Math.PI * 2;
          px = Math.cos(az); py = 0; pz = Math.sin(az);
          const tilt = (index % 2 === 0 ? 1 : -1) * (0.95 + (u0 - 0.5) * 0.35);
          const tx = -Math.sin(az);
          const tz = Math.cos(az);
          hx = Math.cos(tilt) * tx;
          hy = Math.sin(tilt);
          hz = Math.cos(tilt) * tz;
          break;
        }
        case 'symmetric': {
          const hubCount = Math.max(2, Math.min(12, total));
          const hubIndex = index % hubCount;
          const y = 1 - 2 * ((hubIndex + 0.5) / hubCount);
          const r = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = hubIndex * GOLDEN_ANGLE;
          px = r * Math.cos(theta);
          py = y;
          pz = r * Math.sin(theta);
          const [e1x, e1y, e1z] = perpendicularUnit(px, py, pz);
          const e2x = py * e1z - pz * e1y;
          const e2y = pz * e1x - px * e1z;
          const e2z = px * e1y - py * e1x;
          const spokeAz = u0 * Math.PI * 2;
          hx = e1x * Math.cos(spokeAz) + e2x * Math.sin(spokeAz);
          hy = e1y * Math.cos(spokeAz) + e2y * Math.sin(spokeAz);
          hz = e1z * Math.cos(spokeAz) + e2z * Math.sin(spokeAz);
          break;
        }
        case 'scatter':
        default: {
          const z = 1 - 2 * u0;
          const r = Math.sqrt(Math.max(0, 1 - z * z));
          const phi = u1 * Math.PI * 2;
          px = r * Math.cos(phi);
          py = z;
          pz = r * Math.sin(phi);
          const [e1x, e1y, e1z] = perpendicularUnit(px, py, pz);
          const e2x = py * e1z - pz * e1y;
          const e2y = pz * e1x - px * e1z;
          const e2z = px * e1y - py * e1x;
          const az = u2 * Math.PI * 2;
          hx = e1x * Math.cos(az) + e2x * Math.sin(az);
          hy = e1y * Math.cos(az) + e2y * Math.sin(az);
          hz = e1z * Math.cos(az) + e2z * Math.sin(az);
          break;
        }
      }
    }

    const jitterFactor = 1 + (seededUnit(nodeSeed, 4) * 2 - 1) * p.intervalJitter * 0.65;
    const baseArc = Math.max(0.03, p.splitInterval);
    const rootHue = (index / Math.max(1, total) + seededUnit(nodeSeed, 5) * 0.12) % 1;

    return {
      px, py, pz,
      hx, hy, hz,
      angVel1: 0,
      angVel2: 0,
      depth: 0,
      arcSinceSplit: 0,
      targetSplitArc: Math.max(0.025, baseArc * jitterFactor),
      baseSplitArc: baseArc,
      speedScale: 1,
      widthFactor: 1,
      rootHue,
      nodeSeed,
      pathTime: 0,
    };
  }

  /**
   * @param {number} dt
   */
  #advanceActiveTips(dt) {
    if (this.activeTips.length === 0) return;
    /** @type {BranchTip[]} */
    const nextTips = [];
    let wroteSegments = false;

    for (let i = 0; i < this.activeTips.length; i++) {
      const tip = this.activeTips[i];
      if (tip.depth > this.maxGenerationReached) this.maxGenerationReached = tip.depth;
      let distBudget = this.params.growthSpeed * tip.speedScale * dt;
      let alive = true;
      let guard = 0;

      while (distBudget > 1e-6 && alive && guard++ < 64) {
        const remToSplit = Math.max(0, tip.targetSplitArc - tip.arcSinceSplit);
        const stepArc = Math.min(MAX_ARC_STEP, distBudget, remToSplit > 1e-6 ? remToSplit : MAX_ARC_STEP);
        this.#stepTipByArc(tip, stepArc, false);
        wroteSegments = true;
        distBudget -= stepArc;

        if (tip.arcSinceSplit + 1e-5 >= tip.targetSplitArc) {
          alive = false;
          if (tip.depth + 1 < this.params.maxDepth) {
            const room = Math.max(0, this.params.maxActiveTips - (nextTips.length + (this.activeTips.length - i - 1)));
            if (room > 0) {
              const children = this.#splitTip(tip, room);
              for (const child of children) nextTips.push(child);
            }
          }
        }
      }

      if (alive) nextTips.push(tip);
    }

    this.activeTips = nextTips;
    if (wroteSegments) this.segmentsVersion += 1;
  }

  /**
   * Advances `tip` by `arc` radians/units, steered by the active 4D noise field,
   * and appends one segment to the ring buffer.
   * @param {BranchTip} tip
   * @param {number} arc
   * @param {boolean} instantMode
   */
  #stepTipByArc(tip, arc, instantMode) {
    const p = this.params;
    const x0 = tip.px;
    const y0 = tip.py;
    const z0 = tip.pz;

    /** @type {import('./branching_noise.js').NoiseFieldConfig} */
    const noiseCfg = {
      noiseType: p.noiseType,
      noiseScale: p.noiseScale,
      noiseTime: this.noiseTime,
      noiseDrift: p.noiseDrift,
      octaves: p.octaves,
      lacunarity: p.lacunarity,
      gain: p.gain,
      seed: p.seed,
    };

    /** @type {number} */
    let localScalar;

    if (p.space === 'surface') {
      const field = sampleSphereTangentField(tip.px, tip.py, tip.pz, tip.hx, tip.hy, tip.hz, noiseCfg);
      localScalar = field.scalar;
      let targetTurn = 0;

      if (p.steeringMode === 'align') {
        const flowH = p.noiseType === 'curl' ? field.curlH : field.gradH;
        const flowB = p.noiseType === 'curl' ? field.curlB : field.gradB;
        const mag = Math.hypot(flowH, flowB);
        if (mag > 1e-4) {
          const angleErr = Math.atan2(flowB / mag, flowH / mag);
          targetTurn = angleErr * p.noiseStrength * 2.2;
        }
      } else {
        const driver = p.noiseType === 'curl'
          ? Math.max(-1.5, Math.min(1.5, field.curlB * 0.55))
          : field.scalar;
        targetTurn = driver * p.noiseStrength * 3.4;
      }

      if (p.tropism !== 0) {
        const by = tip.pz * tip.hx - tip.px * tip.hz;
        // North pole tangent pull is proportional to the lateral component of +Y.
        targetTurn += by * p.tropism * 2.4;
      }

      const alpha = 1 - p.smoothing * 0.92;
      tip.angVel1 = tip.angVel1 * (1 - alpha) + targetTurn * alpha;
      const turnAngle = tip.angVel1 * arc;

      if (Math.abs(turnAngle) > 1e-7) {
        const [rhx, rhy, rhz] = rotateAroundAxis(tip.hx, tip.hy, tip.hz, tip.px, tip.py, tip.pz, turnAngle);
        tip.hx = rhx; tip.hy = rhy; tip.hz = rhz;
      }

      // Advance along the great circle with tangent `h`: walkAxis = p × h.
      let wx = tip.py * tip.hz - tip.pz * tip.hy;
      let wy = tip.pz * tip.hx - tip.px * tip.hz;
      let wz = tip.px * tip.hy - tip.py * tip.hx;
      const wLen = Math.hypot(wx, wy, wz);
      if (wLen > 1e-7) {
        wx /= wLen; wy /= wLen; wz /= wLen;
      } else {
        [wx, wy, wz] = perpendicularUnit(tip.px, tip.py, tip.pz);
      }

      const [npx, npy, npz] = rotateAroundAxis(tip.px, tip.py, tip.pz, wx, wy, wz, arc);
      const [nhx, nhy, nhz] = rotateAroundAxis(tip.hx, tip.hy, tip.hz, wx, wy, wz, arc);
      const pLen = Math.hypot(npx, npy, npz) || 1;
      tip.px = npx / pLen;
      tip.py = npy / pLen;
      tip.pz = npz / pLen;

      // Re-orthogonalize tangent against normal drift.
      const proj = tip.hx * tip.px + tip.hy * tip.py + tip.hz * tip.pz;
      let thx = nhx - proj * tip.px;
      let thy = nhy - proj * tip.py;
      let thz = nhz - proj * tip.pz;
      const hLen = Math.hypot(thx, thy, thz);
      if (hLen > 1e-7) {
        tip.hx = thx / hLen;
        tip.hy = thy / hLen;
        tip.hz = thz / hLen;
      } else {
        [tip.hx, tip.hy, tip.hz] = perpendicularUnit(tip.px, tip.py, tip.pz);
      }
    } else {
      localScalar = sampleNoiseScalar(tip.px, tip.py, tip.pz, noiseCfg);
      const pitchSample = sampleNoiseScalar(
        tip.px + 3.7, tip.py - 2.3, tip.pz + 5.1,
        { ...noiseCfg, seed: mixSeed(p.seed, 911) },
      );
      const [u1x, u1y, u1z] = perpendicularUnit(tip.hx, tip.hy, tip.hz);
      const u2x = tip.hy * u1z - tip.hz * u1y;
      const u2y = tip.hz * u1x - tip.hx * u1z;
      const u2z = tip.hx * u1y - tip.hy * u1x;

      const alpha = 1 - p.smoothing * 0.92;
      tip.angVel1 = tip.angVel1 * (1 - alpha) + localScalar * p.noiseStrength * 3.0 * alpha;
      tip.angVel2 = tip.angVel2 * (1 - alpha) + pitchSample * p.noiseStrength * 3.0 * alpha;

      let nhx = tip.hx + (u1x * tip.angVel1 + u2x * tip.angVel2) * arc;
      let nhy = tip.hy + (u1y * tip.angVel1 + u2y * tip.angVel2 + p.tropism * 1.4) * arc;
      let nhz = tip.hz + (u1z * tip.angVel1 + u2z * tip.angVel2) * arc;

      // Softly curve interior filaments back inside the unit sphere boundary.
      const rad = Math.hypot(tip.px, tip.py, tip.pz);
      if (rad > 0.88) {
        const pull = (rad - 0.88) * 3.2 * arc;
        nhx -= (tip.px / rad) * pull;
        nhy -= (tip.py / rad) * pull;
        nhz -= (tip.pz / rad) * pull;
      }
      const hLen = Math.hypot(nhx, nhy, nhz) || 1;
      tip.hx = nhx / hLen;
      tip.hy = nhy / hLen;
      tip.hz = nhz / hLen;
      tip.px += tip.hx * arc;
      tip.py += tip.hy * arc;
      tip.pz += tip.hz * arc;
      const newRad = Math.hypot(tip.px, tip.py, tip.pz);
      if (newRad > 1.02) {
        const clampScale = 1.02 / newRad;
        tip.px *= clampScale;
        tip.py *= clampScale;
        tip.pz *= clampScale;
      }
    }

    tip.arcSinceSplit += arc;
    tip.pathTime += arc / Math.max(0.1, p.growthSpeed * tip.speedScale);

    const depthDenom = Math.max(1, p.maxDepth - 1);
    const depthNorm = Math.min(1, tip.depth / depthDenom);
    const depthLifeScale = Math.pow(p.depthFadeScale, tip.depth);
    const lifetime = Math.max(0.08, p.fadeDuration * depthLifeScale);
    const birthTime = instantMode
      ? this.simTime - Math.min(lifetime * 0.92, tip.pathTime * 0.65)
      : this.simTime;

    this.#emitSegment(
      x0, y0, z0,
      tip.px, tip.py, tip.pz,
      birthTime,
      1 / lifetime,
      tip.widthFactor,
      0.5 + 0.5 * localScalar,
      depthNorm,
      tip.rootHue,
    );
  }

  /**
   * Splits a mature tip into up to `room` child tips.
   * @param {BranchTip} parent
   * @param {number} room
   * @returns {BranchTip[]}
   */
  #splitTip(parent, room) {
    const p = this.params;
    const count = Math.min(room, Math.max(2, p.childCount));
    /** @type {BranchTip[]} */
    const children = [];

    let localMod = 0;
    if (p.steeringMode === 'modulated') {
      localMod = sampleNoiseScalar(parent.px, parent.py, parent.pz, {
        noiseType: p.noiseType,
        noiseScale: p.noiseScale,
        noiseTime: this.noiseTime,
        noiseDrift: p.noiseDrift,
        octaves: p.octaves,
        lacunarity: p.lacunarity,
        gain: p.gain,
        seed: p.seed,
      });
    }

    const baseAngle = p.branchAngle * DEG_TO_RAD * (p.steeringMode === 'modulated'
      ? (0.65 + 0.7 * Math.abs(localMod))
      : 1);
    const nextBaseArc = Math.max(0.02, parent.baseSplitArc * p.lengthDecay);
    const nextDepth = parent.depth + 1;
    const nextSpeed = parent.speedScale * p.speedDecay;
    const nextWidth = parent.widthFactor * Math.max(0.12, 1 - p.widthTaper * 0.42);
    const isLateral = seededUnit(parent.nodeSeed, 11) < p.lateralChance;

    // Rotation axis: normal `p` on the sphere surface, or a seeded roll axis in 3D volume.
    let ax = parent.px;
    let ay = parent.py;
    let az = parent.pz;
    if (p.space === 'volume') {
      const [u1x, u1y, u1z] = perpendicularUnit(parent.hx, parent.hy, parent.hz);
      const roll = seededUnit(parent.nodeSeed, 12) * Math.PI * 2;
      const [rx, ry, rz] = rotateAroundAxis(u1x, u1y, u1z, parent.hx, parent.hy, parent.hz, roll);
      ax = rx; ay = ry; az = rz;
    } else {
      const aLen = Math.hypot(ax, ay, az) || 1;
      ax /= aLen; ay /= aLen; az /= aLen;
    }

    for (let k = 0; k < count; k++) {
      const childSeed = mixSeed(parent.nodeSeed, 100 + k * 37);
      if (nextDepth >= 2 && p.terminationChance > 0 && children.length > 0) {
        if (seededUnit(childSeed, 1) < p.terminationChance) continue;
      }

      /** @type {number} */
      let theta;
      /** @type {number} */
      let lengthScale;
      if (isLateral && k === 0) {
        // Main stem continues with slight recoil opposite the first side shoot.
        theta = -p.branchAsymmetry * baseAngle * 0.25
          + (seededUnit(childSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.25;
        lengthScale = 1.08;
      } else if (isLateral) {
        const sideSign = (k % 2 === 1 ? 1 : -1) * (parent.depth % 2 === 0 ? 1 : -1);
        theta = sideSign * baseAngle * (0.85 + 0.3 * Math.floor(k / 2))
          + p.branchAsymmetry * baseAngle * 0.35
          + (seededUnit(childSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.5;
        lengthScale = 0.82;
      } else {
        const t = count === 1 ? 0 : (k / (count - 1)) * 2 - 1;
        theta = t * baseAngle
          + p.branchAsymmetry * baseAngle * 0.55
          + (seededUnit(childSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.65;
        lengthScale = 1 - Math.abs(p.branchAsymmetry) * 0.18 * (t * Math.sign(p.branchAsymmetry));
      }

      const [chx, chy, chz] = rotateAroundAxis(parent.hx, parent.hy, parent.hz, ax, ay, az, theta);
      const hLen = Math.hypot(chx, chy, chz) || 1;
      const jitLen = 1 + (seededUnit(childSeed, 3) * 2 - 1) * p.intervalJitter * 0.65;
      const modLen = p.steeringMode === 'modulated' ? (1.12 - 0.45 * Math.abs(localMod)) : 1;
      const targetArc = Math.max(0.018, nextBaseArc * lengthScale * jitLen * modLen);

      children.push({
        px: parent.px,
        py: parent.py,
        pz: parent.pz,
        hx: chx / hLen,
        hy: chy / hLen,
        hz: chz / hLen,
        angVel1: parent.angVel1 * 0.45,
        angVel2: parent.angVel2 * 0.45,
        depth: nextDepth,
        arcSinceSplit: 0,
        targetSplitArc: targetArc,
        baseSplitArc: nextBaseArc * lengthScale,
        speedScale: nextSpeed,
        widthFactor: isLateral && k > 0 ? nextWidth * 0.85 : nextWidth,
        rootHue: parent.rootHue,
        nodeSeed: childSeed,
        pathTime: parent.pathTime,
      });
    }

    return children;
  }

  /**
   * @param {number} x0
   * @param {number} y0
   * @param {number} z0
   * @param {number} x1
   * @param {number} y1
   * @param {number} z1
   * @param {number} birthTime
   * @param {number} invLifetime
   * @param {number} widthFactor
   * @param {number} noiseUnit
   * @param {number} depthNorm
   * @param {number} rootHue
   */
  #emitSegment(x0, y0, z0, x1, y1, z1, birthTime, invLifetime, widthFactor, noiseUnit, depthNorm, rootHue) {
    const slot = this.segmentCursor;
    const i3 = slot * 3;
    const i4 = slot * 4;
    const i2 = slot * 2;

    this.segStart[i3] = x0;
    this.segStart[i3 + 1] = y0;
    this.segStart[i3 + 2] = z0;

    this.segEnd[i3] = x1;
    this.segEnd[i3 + 1] = y1;
    this.segEnd[i3 + 2] = z1;

    this.segMeta[i4] = birthTime;
    this.segMeta[i4 + 1] = invLifetime;
    this.segMeta[i4 + 2] = widthFactor;
    this.segMeta[i4 + 3] = noiseUnit;

    this.segExtra[i2] = depthNorm;
    this.segExtra[i2 + 1] = rootHue;

    this.segmentCursor = (slot + 1) % MAX_SEGMENTS;
    if (this.segmentTotal < MAX_SEGMENTS) this.segmentTotal += 1;
  }

  #syncTipBuffers() {
    const stops = PALETTES[this.params.palette].stops[0];
    const count = Math.min(MAX_TIP_CAP, this.activeTips.length);
    for (let i = 0; i < count; i++) {
      const tip = this.activeTips[i];
      const i3 = i * 3;
      const lift = this.params.space === 'surface' ? 1.006 : 1;
      this.tipPositions[i3] = tip.px * lift;
      this.tipPositions[i3 + 1] = tip.py * lift;
      this.tipPositions[i3 + 2] = tip.pz * lift;
      this.tipColors[i3] = stops[0];
      this.tipColors[i3 + 1] = stops[1];
      this.tipColors[i3 + 2] = stops[2];
    }
    this.tipsVersion += 1;
  }
}
