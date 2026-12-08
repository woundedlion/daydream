/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Surface spherical fractal branching simulation driven by a 4D noise ladder.
 * Combines apical splitting, spiral curvature, flow-tendril lateral budding,
 * closed polygon and polyhedral cage seeds, multi-tier midpoint
 * subdivision/forking across lightning, Heighway dragon, Lévy C, Koch/Cesàro,
 * and flowsnake motifs, and continuous, tip-grafted relay, and wave burst
 * modes.
 */

import { formatFloatCpp } from '../../shared/cpp_format.js';
import {
  NOISE_LABELS,
  createRng,
  mixSeed,
  sampleNoiseScalar,
  sampleSphereTangentField,
  seededUnit,
} from './branching_noise.js';

export const MAX_SEGMENTS = 16384;
export const MAX_TIP_CAP = 512;
export const MAX_SEED = 0xffffffff;
const MAX_ARC_STEP = 0.024;
const MAX_SURFACE_CHORD_ARC = 0.1;
const MIN_SURFACE_CHORD_DOT = Math.cos(MAX_SURFACE_CHORD_ARC);
const MAX_KOCH_LEVELS = 5;
const DEG_TO_RAD = Math.PI / 180;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** @type {Array<[[number, number, number], [number, number, number]]>} */
const OCTAHEDRON_EDGES = [
  [[0, 1, 0], [1, 0, 0]],
  [[0, 1, 0], [0, 0, 1]],
  [[0, 1, 0], [-1, 0, 0]],
  [[0, 1, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0]],
  [[0, -1, 0], [0, 0, 1]],
  [[0, -1, 0], [-1, 0, 0]],
  [[0, -1, 0], [0, 0, -1]],
  [[1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [-1, 0, 0]],
  [[-1, 0, 0], [0, 0, -1]],
  [[0, 0, -1], [1, 0, 0]],
];

/**
 * @typedef {'continuous'|'relay'|'burst'} GrowthMode
 * @typedef {'scatter'|'single'|'bipolar'|'equator'|'symmetric'|'loop'|'cage'} RootLayout
 * @typedef {'lightning'|'dragon'|'levy'|'koch'|'flowsnake'} MidpointMode
 * @typedef {'smooth'|'linear'|'afterglow'|'crisp'} FadeCurve
 * @typedef {'depth'|'age'|'noise'|'lineage'} ColorMode
 * @typedef {'ribbons'|'phantasm'} RenderMode
 * @typedef {'bioluminescent'|'plasma'|'ember'|'coral'|'glacier'|'lichen'} PaletteId
 * @typedef {import('./branching_noise.js').NoiseType} NoiseType
 * @typedef {import('./branching_noise.js').CompareNoiseType} CompareNoiseType
 * @typedef {import('./branching_noise.js').SteeringMode} SteeringMode
 */

/**
 * @typedef {{
 *   growthMode: GrowthMode,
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
 *   spiral: number,
 *   midpointMode: MidpointMode,
 *   subdivisions: number,
 *   forkDepth: number,
 *   jaggedness: number,
 *   roughness: number,
 *   midpointForkChance: number,
 *   midpointBias: number,
 *   growthSpeed: number,
 *   spawnRate: number,
 *   maxActiveTips: number,
 *   fadeDuration: number,
 *   fadeCurve: FadeCurve,
 *   depthFadeScale: number,
 *   noiseType: NoiseType,
 *   compareNoise: CompareNoiseType,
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
 *   renderMode: RenderMode,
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
 *   |'rootCount'|'maxDepth'|'splitInterval'|'lengthDecay'|'speedDecay'
 *   |'subdivisions'|'forkDepth'|'jaggedness'|'roughness'|'midpointForkChance'|'midpointBias'
 *   |'childCount'|'branchAngle'|'branchAsymmetry'|'lateralChance'|'spiral'
 *   |'angleJitter'|'intervalJitter'|'terminationChance'|'tropism'
 *   |'noiseSpeed'|'noiseDrift'|'noiseScale'|'noiseStrength'|'octaves'
 *   |'lacunarity'|'gain'|'smoothing'|'lineWidth'|'widthTaper'|'glowIntensity'} BranchSliderKey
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
  growthSpeed: { label: 'Speed', min: 0.1, max: 4.0, step: 0.02, scale: 100, decimals: 2 },
  spawnRate: { label: 'Spawn/s', min: 0.2, max: 16, step: 0.2, scale: 10, decimals: 1 },
  maxActiveTips: { label: 'Max Tips', min: 16, max: MAX_TIP_CAP, step: 16, scale: 1, decimals: 0, integer: true },
  fadeDuration: { label: 'Fade (s)', min: 0.4, max: 16, step: 0.1, scale: 10, decimals: 1 },
  depthFadeScale: { label: 'Fork TTL', min: 0.25, max: 1.0, step: 0.01, scale: 100, decimals: 2 },
  rootCount: { label: 'Seeds', min: 1, max: 16, step: 1, scale: 1, decimals: 0, integer: true },
  maxDepth: { label: 'Depth', min: 1, max: 9, step: 1, scale: 1, decimals: 0, integer: true },
  splitInterval: { label: 'Span Arc', min: 0.05, max: 2.4, step: 0.01, scale: 100, decimals: 2 },
  lengthDecay: { label: 'Fork Scale', min: 0.35, max: 1.05, step: 0.01, scale: 100, decimals: 2 },
  speedDecay: { label: 'Vel Scale', min: 0.4, max: 1.15, step: 0.01, scale: 100, decimals: 2 },
  subdivisions: { label: 'Mid Lvls', min: 0, max: 8, step: 1, scale: 1, decimals: 0, integer: true },
  forkDepth: { label: 'Fork Depth', min: 0, max: 5, step: 1, scale: 1, decimals: 0, integer: true },
  jaggedness: { label: 'Mid Disp', min: 0, max: 0.65, step: 0.01, scale: 100, decimals: 2 },
  roughness: { label: 'Roughness', min: 0.35, max: 1.15, step: 0.01, scale: 100, decimals: 2 },
  midpointForkChance: { label: 'Mid Fork', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
  midpointBias: { label: 'Mid Bias', min: -0.35, max: 0.35, step: 0.01, scale: 100, decimals: 2 },
  childCount: { label: 'Branches', min: 1, max: 6, step: 1, scale: 1, decimals: 0, integer: true },
  branchAngle: { label: 'Angle°', min: 5, max: 160, step: 1, scale: 1, decimals: 0 },
  branchAsymmetry: { label: 'Skew', min: -1, max: 1, step: 0.02, scale: 100, decimals: 2 },
  lateralChance: { label: 'Leader', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
  spiral: { label: 'Spiral', min: -1.5, max: 1.5, step: 0.02, scale: 100, decimals: 2 },
  angleJitter: { label: 'Ang Jit', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
  intervalJitter: { label: 'Span Jit', min: 0, max: 1, step: 0.02, scale: 100, decimals: 2 },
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

/** @type {Omit<BranchingParams, 'compareNoise'|'seed'|'renderMode'|'showWireframe'|'autoRotate'>} */
const STORM_VALUES = {
  growthMode: 'continuous',
  rootLayout: 'bipolar',
  rootCount: 4,
  maxDepth: 1,
  childCount: 2,
  branchAngle: 34,
  branchAsymmetry: 0.08,
  splitInterval: 1.55,
  lengthDecay: 0.62,
  speedDecay: 0.82,
  angleJitter: 0.35,
  intervalJitter: 0.28,
  lateralChance: 0.72,
  terminationChance: 0.1,
  tropism: 0,
  spiral: 0,
  midpointMode: 'lightning',
  subdivisions: 5,
  forkDepth: 3,
  jaggedness: 0.28,
  roughness: 0.86,
  midpointForkChance: 0.58,
  midpointBias: 0,
  growthSpeed: 2.6,
  spawnRate: 3.4,
  maxActiveTips: 320,
  fadeDuration: 1.9,
  fadeCurve: 'afterglow',
  depthFadeScale: 0.56,
  noiseType: 'ridged',
  steeringMode: 'modulated',
  animateNoise: true,
  noiseSpeed: 1.15,
  noiseDrift: 0.3,
  noiseScale: 3.2,
  noiseStrength: 1.35,
  octaves: 3,
  lacunarity: 2.1,
  gain: 0.55,
  smoothing: 0.25,
  colorMode: 'age',
  palette: 'plasma',
  lineWidth: 2.4,
  widthTaper: 0.78,
  glowIntensity: 1.15,
  showTips: true,
  showNoiseField: false,
};

/** @type {BranchingParams} */
export const BRANCHING_DEFAULTS = {
  ...STORM_VALUES,
  compareNoise: 'off',
  seed: 1337,
  renderMode: 'ribbons',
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
    id: 'storm',
    name: 'Stepped Lightning',
    desc: 'Multi-tier midpoint-forked leaders racing pole-to-equator with return-stroke afterglow.',
    values: STORM_VALUES,
  },
  {
    id: 'relay',
    name: 'Relay Cascade',
    desc: 'End-to-end tip-grafted bolts chaining continuously around the sphere as older trails fade.',
    values: {
      growthMode: 'relay',
      rootLayout: 'single',
      rootCount: 2,
      maxDepth: 1,
      childCount: 2,
      branchAngle: 38,
      branchAsymmetry: 0.06,
      splitInterval: 1.15,
      lengthDecay: 0.66,
      speedDecay: 0.86,
      angleJitter: 0.3,
      intervalJitter: 0.22,
      lateralChance: 0.76,
      terminationChance: 0.08,
      tropism: 0,
      spiral: 0.12,
      midpointMode: 'lightning',
      subdivisions: 5,
      forkDepth: 3,
      jaggedness: 0.3,
      roughness: 0.88,
      midpointForkChance: 0.62,
      midpointBias: 0,
      growthSpeed: 2.2,
      spawnRate: 2.5,
      maxActiveTips: 384,
      fadeDuration: 3.4,
      fadeCurve: 'afterglow',
      depthFadeScale: 0.62,
      noiseType: 'simplex',
      steeringMode: 'deflect',
      animateNoise: true,
      noiseSpeed: 0.95,
      noiseDrift: 0.24,
      noiseScale: 2.8,
      noiseStrength: 1.25,
      octaves: 3,
      lacunarity: 2.0,
      gain: 0.52,
      smoothing: 0.35,
      colorMode: 'age',
      palette: 'plasma',
      lineWidth: 2.3,
      widthTaper: 0.76,
      glowIntensity: 1.1,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'tendrils',
    name: 'Flow Tendrils',
    desc: 'Smooth curl-steered tendrils budding lateral side-shoots and relaying tip-to-root.',
    values: {
      growthMode: 'relay',
      rootLayout: 'equator',
      rootCount: 3,
      maxDepth: 1,
      childCount: 2,
      branchAngle: 34,
      branchAsymmetry: 0,
      splitInterval: 1.35,
      lengthDecay: 0.68,
      speedDecay: 0.9,
      angleJitter: 0.22,
      intervalJitter: 0.18,
      lateralChance: 0.65,
      terminationChance: 0.06,
      tropism: 0,
      spiral: 0.14,
      midpointMode: 'lightning',
      subdivisions: 0,
      forkDepth: 2,
      jaggedness: 0.24,
      roughness: 0.9,
      midpointForkChance: 0.56,
      midpointBias: 0,
      growthSpeed: 1.2,
      spawnRate: 2.0,
      maxActiveTips: 320,
      fadeDuration: 5.2,
      fadeCurve: 'smooth',
      depthFadeScale: 0.74,
      noiseType: 'curl',
      steeringMode: 'deflect',
      animateNoise: true,
      noiseSpeed: 0.65,
      noiseDrift: 0.22,
      noiseScale: 2.3,
      noiseStrength: 1.55,
      octaves: 3,
      lacunarity: 2.0,
      gain: 0.5,
      smoothing: 0.72,
      colorMode: 'age',
      palette: 'bioluminescent',
      lineWidth: 2.3,
      widthTaper: 0.72,
      glowIntensity: 0.85,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'cesaro',
    name: 'Cesàro Crystal',
    desc: 'Deep-slotted Cesàro torn-square loop growing and fading in synchronized crystalline waves.',
    values: {
      growthMode: 'burst',
      rootLayout: 'loop',
      rootCount: 4,
      maxDepth: 1,
      childCount: 2,
      branchAngle: 82,
      branchAsymmetry: 0,
      splitInterval: 1.57,
      lengthDecay: 0.42,
      speedDecay: 0.88,
      angleJitter: 0,
      intervalJitter: 0,
      lateralChance: 0.9,
      terminationChance: 0,
      tropism: 0,
      spiral: 0,
      midpointMode: 'koch',
      subdivisions: 4,
      forkDepth: 2,
      jaggedness: 0.44,
      roughness: 0.98,
      midpointForkChance: 0.14,
      midpointBias: -0.25,
      growthSpeed: 1.35,
      spawnRate: 1.2,
      maxActiveTips: 384,
      fadeDuration: 5.5,
      fadeCurve: 'crisp',
      depthFadeScale: 0.78,
      noiseType: 'ridged',
      steeringMode: 'deflect',
      animateNoise: true,
      noiseSpeed: 0.4,
      noiseDrift: 0.1,
      noiseScale: 2.4,
      noiseStrength: 0.25,
      octaves: 2,
      lacunarity: 2.0,
      gain: 0.5,
      smoothing: 0.92,
      colorMode: 'age',
      palette: 'lichen',
      lineWidth: 2.0,
      widthTaper: 0.65,
      glowIntensity: 0.9,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'meander',
    name: 'Flowsnake Gyri',
    desc: 'Gosper-inspired 3-segment S-curve meanders tracing a spherical cage with curl drift.',
    values: {
      growthMode: 'continuous',
      rootLayout: 'cage',
      rootCount: 8,
      maxDepth: 1,
      childCount: 2,
      branchAngle: 60,
      branchAsymmetry: 0,
      splitInterval: 1.57,
      lengthDecay: 0.5,
      speedDecay: 0.86,
      angleJitter: 0.08,
      intervalJitter: 0.06,
      lateralChance: 0.8,
      terminationChance: 0,
      tropism: 0,
      spiral: 0,
      midpointMode: 'flowsnake',
      subdivisions: 4,
      forkDepth: 2,
      jaggedness: 0.34,
      roughness: 0.96,
      midpointForkChance: 0.24,
      midpointBias: 0,
      growthSpeed: 1.15,
      spawnRate: 2.2,
      maxActiveTips: 384,
      fadeDuration: 6.2,
      fadeCurve: 'smooth',
      depthFadeScale: 0.72,
      noiseType: 'curl',
      steeringMode: 'align',
      animateNoise: true,
      noiseSpeed: 0.48,
      noiseDrift: 0.15,
      noiseScale: 2.2,
      noiseStrength: 0.65,
      octaves: 3,
      lacunarity: 2.0,
      gain: 0.5,
      smoothing: 0.85,
      colorMode: 'age',
      palette: 'bioluminescent',
      lineWidth: 2.1,
      widthTaper: 0.6,
      glowIntensity: 0.8,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'vicsek',
    name: 'Snowflake Mandala',
    desc: '6-fold radial dendrite star combining hexagonal splits and Koch ridges.',
    values: {
      growthMode: 'burst',
      rootLayout: 'single',
      rootCount: 6,
      maxDepth: 4,
      childCount: 3,
      branchAngle: 60,
      branchAsymmetry: 0,
      splitInterval: 0.34,
      lengthDecay: 0.66,
      speedDecay: 0.86,
      angleJitter: 0.02,
      intervalJitter: 0.02,
      lateralChance: 0.82,
      terminationChance: 0,
      tropism: 0,
      spiral: 0,
      midpointMode: 'koch',
      subdivisions: 2,
      forkDepth: 2,
      jaggedness: 0.2,
      roughness: 0.95,
      midpointForkChance: 0.28,
      midpointBias: 0,
      growthSpeed: 0.85,
      spawnRate: 1.5,
      maxActiveTips: 512,
      fadeDuration: 6.8,
      fadeCurve: 'crisp',
      depthFadeScale: 0.8,
      noiseType: 'ridged',
      steeringMode: 'modulated',
      animateNoise: true,
      noiseSpeed: 0.3,
      noiseDrift: 0.06,
      noiseScale: 3.4,
      noiseStrength: 0.45,
      octaves: 2,
      lacunarity: 2.0,
      gain: 0.45,
      smoothing: 0.85,
      colorMode: 'depth',
      palette: 'glacier',
      lineWidth: 2.0,
      widthTaper: 0.78,
      glowIntensity: 0.9,
      showTips: true,
      showNoiseField: true,
    },
  },
  {
    id: 'romanesco',
    name: 'Golden Vortices',
    desc: 'Logarithmic spiral arms shedding miniature counter-spirals with continuous trail fadeout.',
    values: {
      growthMode: 'continuous',
      rootLayout: 'symmetric',
      rootCount: 5,
      maxDepth: 7,
      childCount: 2,
      branchAngle: 54,
      branchAsymmetry: 0.58,
      splitInterval: 0.28,
      lengthDecay: 0.78,
      speedDecay: 0.92,
      angleJitter: 0.06,
      intervalJitter: 0.08,
      lateralChance: 0.88,
      terminationChance: 0.04,
      tropism: 0,
      spiral: 1.05,
      midpointMode: 'lightning',
      subdivisions: 0,
      forkDepth: 0,
      jaggedness: 0.24,
      roughness: 0.9,
      midpointForkChance: 0,
      midpointBias: 0,
      growthSpeed: 1.05,
      spawnRate: 2.0,
      maxActiveTips: 320,
      fadeDuration: 6.4,
      fadeCurve: 'smooth',
      depthFadeScale: 0.68,
      noiseType: 'curl',
      steeringMode: 'deflect',
      animateNoise: true,
      noiseSpeed: 0.45,
      noiseDrift: 0.15,
      noiseScale: 1.9,
      noiseStrength: 0.65,
      octaves: 3,
      lacunarity: 2.0,
      gain: 0.5,
      smoothing: 0.8,
      colorMode: 'age',
      palette: 'lichen',
      lineWidth: 2.4,
      widthTaper: 0.78,
      glowIntensity: 0.75,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'lichtenberg',
    name: 'Lichtenberg Burn',
    desc: 'Hybrid apical and deep-forked high-voltage figures etching along ridged noise.',
    values: {
      growthMode: 'continuous',
      rootLayout: 'scatter',
      rootCount: 3,
      maxDepth: 4,
      childCount: 2,
      branchAngle: 40,
      branchAsymmetry: 0.12,
      splitInterval: 0.42,
      lengthDecay: 0.7,
      speedDecay: 0.88,
      angleJitter: 0.32,
      intervalJitter: 0.28,
      lateralChance: 0.55,
      terminationChance: 0.12,
      tropism: 0,
      spiral: 0,
      midpointMode: 'lightning',
      subdivisions: 4,
      forkDepth: 4,
      jaggedness: 0.24,
      roughness: 0.9,
      midpointForkChance: 0.48,
      midpointBias: 0.08,
      growthSpeed: 1.25,
      spawnRate: 2.4,
      maxActiveTips: 384,
      fadeDuration: 4.8,
      fadeCurve: 'afterglow',
      depthFadeScale: 0.52,
      noiseType: 'ridged',
      steeringMode: 'modulated',
      animateNoise: true,
      noiseSpeed: 0.7,
      noiseDrift: 0.2,
      noiseScale: 3.6,
      noiseStrength: 1.6,
      octaves: 4,
      lacunarity: 2.15,
      gain: 0.55,
      smoothing: 0.3,
      colorMode: 'age',
      palette: 'ember',
      lineWidth: 2.3,
      widthTaper: 0.84,
      glowIntensity: 1.05,
      showTips: true,
      showNoiseField: false,
    },
  },
  {
    id: 'mycelium',
    name: 'Bioluminescent Hyphae',
    desc: 'Smooth curl-steered filaments with lateral budding and slow bioluminescent decay.',
    values: {
      growthMode: 'continuous',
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
      spiral: 0,
      midpointMode: 'lightning',
      subdivisions: 0,
      forkDepth: 1,
      jaggedness: 0.25,
      roughness: 0.88,
      midpointForkChance: 0.25,
      midpointBias: 0,
      growthSpeed: 0.92,
      spawnRate: 2.2,
      maxActiveTips: 256,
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
      colorMode: 'age',
      palette: 'bioluminescent',
      lineWidth: 2.2,
      widthTaper: 0.72,
      glowIntensity: 0.75,
      showTips: true,
      showNoiseField: false,
    },
  },
];

const GROWTH_MODES = new Set(['continuous', 'relay', 'burst']);
const ROOT_LAYOUTS = new Set(['scatter', 'single', 'bipolar', 'equator', 'symmetric', 'loop', 'cage']);
const MIDPOINT_MODES = new Set(['lightning', 'dragon', 'levy', 'koch', 'flowsnake']);
const FADE_CURVES = new Set(['smooth', 'linear', 'afterglow', 'crisp']);
const NOISE_TYPES = new Set(['none', 'simplex', 'curl', 'ridged', 'warped']);
const COMPARE_NOISE_TYPES = new Set(['off', 'none', 'simplex', 'curl', 'ridged', 'warped']);
const STEERING_MODES = new Set(['deflect', 'align', 'modulated']);
const COLOR_MODES = new Set(['depth', 'age', 'noise', 'lineage']);

/**
 * Normalizes a finite seed to an unsigned 32-bit integer.
 * @param {number} value - Seed to normalize.
 * @returns {number} The rounded, clamped seed magnitude.
 */
export function clampBranchingSeed(value) {
  return Math.max(0, Math.min(MAX_SEED, Math.round(Math.abs(value))));
}

/**
 * Clamps and validates a candidate parameter patch onto an existing parameter set.
 * @param {BranchingParams} current - Base parameters.
 * @param {Partial<BranchingParams>} patch - Requested updates.
 * @returns {BranchingParams} Validated copy.
 */
export function sanitizeBranchingParams(current, patch) {
  const next = { ...current };

  if (patch.growthMode && GROWTH_MODES.has(patch.growthMode)) next.growthMode = patch.growthMode;
  if (patch.rootLayout && ROOT_LAYOUTS.has(patch.rootLayout)) next.rootLayout = patch.rootLayout;
  if (patch.midpointMode && MIDPOINT_MODES.has(patch.midpointMode)) next.midpointMode = patch.midpointMode;
  if (patch.fadeCurve && FADE_CURVES.has(patch.fadeCurve)) next.fadeCurve = patch.fadeCurve;
  if (patch.noiseType && NOISE_TYPES.has(patch.noiseType)) next.noiseType = patch.noiseType;
  if (patch.compareNoise && COMPARE_NOISE_TYPES.has(patch.compareNoise)) next.compareNoise = patch.compareNoise;
  if (patch.steeringMode && STEERING_MODES.has(patch.steeringMode)) next.steeringMode = patch.steeringMode;
  if (patch.colorMode && COLOR_MODES.has(patch.colorMode)) next.colorMode = patch.colorMode;
  if (patch.palette && Object.hasOwn(PALETTES, patch.palette)) next.palette = patch.palette;
  if (patch.renderMode === 'ribbons' || patch.renderMode === 'phantasm') next.renderMode = patch.renderMode;

  for (const key of /** @type {const} */ ([
    'animateNoise', 'showTips', 'showNoiseField', 'showWireframe', 'autoRotate',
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
    next.seed = clampBranchingSeed(patch.seed);
  }
  return next;
}

/**
 * Parameters for the synchronized comparison pane.
 * @param {BranchingParams} params - Primary pane parameters.
 * @returns {BranchingParams}
 */
export function comparisonParams(params) {
  return {
    ...params,
    noiseType: params.compareNoise === 'off' ? 'none' : params.compareNoise,
    compareNoise: 'off',
  };
}

/**
 * Summarizes how the active structural rule, growth lifecycle, and noise basis interact.
 * @param {BranchingParams} p - Current parameters.
 * @returns {string} Human-readable mode note.
 */
export function describeBranchingMode(p) {
  /** @type {string} */
  let motifSummary;
  const fixedEdges = p.subdivisions === 0 && (p.rootLayout === 'loop' || p.rootLayout === 'cage');
  if (fixedEdges) {
    motifSummary = 'Traces unsubdivided great-circle edges between the seed vertices';
  } else if (p.subdivisions === 0) {
    motifSummary = p.maxDepth > 1
      ? `Integrates smooth ${p.maxDepth}-generation limbs along the field`
      : 'Advances smooth flow-steered tendrils step-by-step';
    if (p.forkDepth > 0 && p.midpointForkChance > 0) {
      motifSummary += ` with up to ${p.forkDepth} tiers of lateral side-shoots`;
    }
  } else {
    const ruleNotes = {
      lightning: 'Bisects spans with stochastic + field kinks',
      dragon: 'Folds spans with alternating (+1 / -1) Heighway Dragon chirality',
      levy: 'Folds spans with symmetric (+1 / +1) Lévy C chirality',
      koch: 'Replaces spans with 4-segment Koch / Cesàro ridges',
      flowsnake: 'Replaces spans with 3-segment Gosper S-meanders',
    };
    motifSummary = ruleNotes[p.midpointMode];
    if (p.forkDepth > 0 && p.midpointForkChance > 0) {
      motifSummary += ` and up to ${p.forkDepth} orders of joint side-bolts`;
    }
  }

  const lifecycleSummary = p.growthMode === 'relay'
    ? 'grafting new runs onto dominant terminal tips while older trails fade'
    : p.growthMode === 'burst'
      ? 'firing synchronized waves that fade before respawning'
      : 'spawning fresh roots continuously against fading trails';

  const compareSuffix = p.compareNoise !== 'off'
    ? ` (comparing ${NOISE_LABELS[p.noiseType]} vs ${NOISE_LABELS[p.compareNoise]})`
    : '';

  return `${motifSummary}, ${lifecycleSummary}${compareSuffix}.`;
}

/**
 * Formats the active branching configuration as a parameter record.
 * @param {BranchingParams} p - Current parameters.
 * @returns {string} Parameter record in designated-initializer form.
 */
export function branchingCodeString(p) {
  const f = (/** @type {number} */ v) => formatFloatCpp(v);
  return [
    'BranchingParams{',
    `  .growth_mode = "${p.growthMode}", .root_layout = "${p.rootLayout}",`,
    `  .seeds = ${p.rootCount}, .max_depth = ${p.maxDepth}, .branches = ${p.childCount},`,
    `  .branch_angle_rad = ${f(p.branchAngle * DEG_TO_RAD)}, .asymmetry = ${f(p.branchAsymmetry)}, .spiral = ${f(p.spiral)},`,
    `  .span_arc = ${f(p.splitInterval)}, .fork_scale = ${f(p.lengthDecay)}, .speed_scale = ${f(p.speedDecay)},`,
    `  .angle_jitter = ${f(p.angleJitter)}, .interval_jitter = ${f(p.intervalJitter)}, .termination_chance = ${f(p.terminationChance)},`,
    `  .midpoint_mode = "${p.midpointMode}",`,
    `  .subdivisions = ${p.subdivisions}, .fork_depth = ${p.forkDepth}, .jaggedness = ${f(p.jaggedness)}, .roughness = ${f(p.roughness)},`,
    `  .midpoint_fork = ${f(p.midpointForkChance)}, .midpoint_bias = ${f(p.midpointBias)},`,
    `  .leader_bias = ${f(p.lateralChance)}, .tropism = ${f(p.tropism)}, .growth_speed = ${f(p.growthSpeed)},`,
    `  .spawn_rate = ${f(p.spawnRate)}, .max_active_tips = ${p.maxActiveTips},`,
    `  .fade_curve = "${p.fadeCurve}", .fade_seconds = ${f(p.fadeDuration)}, .fork_ttl = ${f(p.depthFadeScale)},`,
    `  .noise_type = "${p.noiseType}", .compare_noise = "${p.compareNoise}", .steering_mode = "${p.steeringMode}",`,
    `  .animate_noise = ${p.animateNoise}, .noise_drift = ${f(p.noiseDrift)},`,
    `  .noise_scale = ${f(p.noiseScale)}, .noise_strength = ${f(p.noiseStrength)}, .noise_speed = ${f(p.noiseSpeed)},`,
    `  .octaves = ${p.octaves}, .lacunarity = ${f(p.lacunarity)}, .gain = ${f(p.gain)},`,
    `  .smoothing = ${f(p.smoothing)}, .seed = ${p.seed},`,
    `  .color_mode = "${p.colorMode}", .palette = "${p.palette}",`,
    `  .line_width = ${f(p.lineWidth)}, .width_taper = ${f(p.widthTaper)}, .glow_intensity = ${f(p.glowIntensity)},`,
    `  .show_tips = ${p.showTips}, .show_noise_field = ${p.showNoiseField},`,
    `  .show_wireframe = ${p.showWireframe}, .auto_rotate = ${p.autoRotate},`,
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
 * Spherical interpolation on S^2 from unit P to unit Q at fraction u in [0, 1].
 * @param {number} px
 * @param {number} py
 * @param {number} pz
 * @param {number} qx
 * @param {number} qy
 * @param {number} qz
 * @param {number} u
 * @returns {[number, number, number, number]} [mx, my, mz, centralAngle]
 */
function slerpUnit(px, py, pz, qx, qy, qz, u) {
  const dot = Math.max(-1, Math.min(1, px * qx + py * qy + pz * qz));
  const theta = Math.acos(dot);
  if (theta < 1e-5) return [px, py, pz, theta];
  const sinTheta = Math.sin(theta);
  if (sinTheta < 1e-4) {
    const [bx, by, bz] = perpendicularUnit(px, py, pz);
    const a = u * theta;
    return [
      px * Math.cos(a) + bx * Math.sin(a),
      py * Math.cos(a) + by * Math.sin(a),
      pz * Math.cos(a) + bz * Math.sin(a),
      theta,
    ];
  }
  const w0 = Math.sin((1 - u) * theta) / sinTheta;
  const w1 = Math.sin(u * theta) / sinTheta;
  const mx = px * w0 + qx * w1;
  const my = py * w0 + qy * w1;
  const mz = pz * w0 + qz * w1;
  const len = Math.hypot(mx, my, mz) || 1;
  return [mx / len, my / len, mz / len, theta];
}

/**
 * Unit tangent on S^2 at unit point P pointing along the great circle toward Q.
 * @param {number} px
 * @param {number} py
 * @param {number} pz
 * @param {number} qx
 * @param {number} qy
 * @param {number} qz
 * @returns {[number, number, number]}
 */
function sphereTangentToward(px, py, pz, qx, qy, qz) {
  const proj = qx * px + qy * py + qz * pz;
  const tx = qx - proj * px;
  const ty = qy - proj * py;
  const tz = qz - proj * pz;
  const len = Math.hypot(tx, ty, tz);
  if (len > 1e-6) return [tx / len, ty / len, tz / len];
  return perpendicularUnit(px, py, pz);
}

/**
 * @param {MidpointMode} mode
 * @param {number} requestedLevels
 * @returns {{effectiveMax: number, motifBase: number}}
 */
function motifSubdivisionInfo(mode, requestedLevels) {
  if (mode === 'koch') {
    return { effectiveMax: Math.min(requestedLevels, MAX_KOCH_LEVELS), motifBase: 4 };
  }
  if (mode === 'flowsnake') {
    return { effectiveMax: Math.min(requestedLevels, 6), motifBase: 3 };
  }
  return { effectiveMax: requestedLevels, motifBase: 2 };
}

/**
 * @typedef {{
 *   x: number,
 *   y: number,
 *   z: number,
 *   noiseUnit: number,
 *   forks: BranchTip[] | null,
 * }} SpanWaypoint
 */

/**
 * @typedef {{
 *   px: number, py: number, pz: number,
 *   hx: number, hy: number, hz: number,
 *   angVel1: number, angVel2: number,
 *   depth: number,
 *   forkOrder: number,
 *   stepCount: number,
 *   energy: number,
 *   arcSinceSplit: number,
 *   targetSplitArc: number,
 *   baseSplitArc: number,
 *   speedScale: number,
 *   rootHue: number,
 *   nodeSeed: number,
 *   pathTime: number,
 *   canApicalSplit: boolean,
 *   isRelayLeader: boolean,
 *   relayGen: number,
 *   plan: SpanWaypoint[] | null,
 *   planIndex: number,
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
    // [birthTime, generation, energy, noiseUnit]
    this.segMeta = new Float32Array(MAX_SEGMENTS * 4);
    // [depthNorm, rootHue]
    this.segExtra = new Float32Array(MAX_SEGMENTS * 2);

    this.tipPositions = new Float32Array(MAX_TIP_CAP * 3);
    this.tipColors = new Float32Array(MAX_TIP_CAP * 3);

    /** @type {BranchTip[]} */
    this.activeTips = [];
    this.segmentWrites = 0;
    this.segmentTotal = 0;
    this.segmentResetCount = 0;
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
   * Applies validated parameter updates.
   * @param {Partial<BranchingParams>} patch
   */
  setParams(patch) {
    const prev = this.params;
    this.params = sanitizeBranchingParams(prev, patch);

    if (this.params.seed !== prev.seed) {
      this.rng = createRng(this.params.seed);
    }

    if (
      this.params.growthMode !== prev.growthMode
      || this.params.rootLayout !== prev.rootLayout
      || this.params.midpointMode !== prev.midpointMode
    ) {
      this.regrow({ warmupSeconds: 0.35 });
      return;
    }

    if (this.params.palette !== prev.palette) {
      this.#syncTipBuffers();
    }
  }

  /**
   * Applies a named preset while preserving the seed, comparison pane, and view settings.
   * @param {string} presetId
   * @returns {boolean} True when the preset existed.
   */
  applyPreset(presetId) {
    const preset = BRANCHING_PRESETS.find((entry) => entry.id === presetId);
    if (!preset) return false;
    this.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, {
      ...preset.values,
      compareNoise: preset.values.compareNoise ?? this.params.compareNoise,
      seed: this.params.seed,
      renderMode: this.params.renderMode,
      autoRotate: this.params.autoRotate,
      showWireframe: this.params.showWireframe,
    });
    this.regrow({ warmupSeconds: 0.45 });
    return true;
  }

  /**
   * Resets to a new 32-bit unsigned seed and regrows.
   * @param {number} [newSeed]
   * @returns {number} Active seed.
   */
  reseed(newSeed) {
    const next = typeof newSeed === 'number' && Number.isFinite(newSeed)
      ? clampBranchingSeed(newSeed)
      : (Math.floor(this.rng() * 0x100000000) >>> 0);
    this.params.seed = next;
    this.rng = createRng(next);
    this.regrow({ warmupSeconds: 0.45 });
    return next;
  }

  /**
   * Clears all segments and reseeds root branches.
   * @param {{warmupSeconds?: number}} [opts]
   */
  regrow(opts = {}) {
    this.activeTips.length = 0;
    this.simTime = 0;
    this.spawnCarry = 0;
    this.spawnCounter = 0;
    this.burstCooldown = 0;
    this.maxGenerationReached = 0;
    this.rng = createRng(this.params.seed);

    this.#resetSegments();
    this.#spawnInitialWave();
    const warmup = opts.warmupSeconds ?? 0;
    if (warmup > 0) {
      const steps = Math.max(1, Math.round(warmup / (1 / 60)));
      const dt = warmup / steps;
      for (let i = 0; i < steps; i++) this.step(dt);
    } else {
      this.#syncTipBuffers();
    }
  }

  /**
   * Advances the simulation by `dt` seconds.
   * @param {number} dt - Frame delta in seconds.
   */
  step(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    const clampedDt = Math.min(0.1, dt);
    const { animateNoise, growthMode, noiseSpeed } = this.params;
    if (animateNoise && noiseSpeed > 0) {
      this.noiseTime += clampedDt * noiseSpeed;
    }

    this.simTime += clampedDt;

    if (growthMode === 'continuous') {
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
    } else if (growthMode === 'relay') {
      if (this.activeTips.length === 0) {
        this.#spawnInitialWave();
      }
    } else if (growthMode === 'burst') {
      if (this.activeTips.length === 0) {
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

  #resetSegments() {
    this.segmentWrites = 0;
    this.segmentTotal = 0;
    this.segmentResetCount += 1;
    this.segmentsVersion += 1;
  }

  /**
   * Computes live telemetry counts at the current `simTime`.
   * @returns {{activeTips: number, liveSegments: number, maxGenerationReached: number, simTime: number, noiseTime: number}}
   */
  getStats() {
    let liveSegments = 0;
    if (this.segmentTotal > 0) {
      const now = this.simTime;
      const baseFade = this.params.fadeDuration;
      const depthScale = this.params.depthFadeScale;
      for (let i = 0; i < this.segmentTotal; i++) {
        const m = i * 4;
        const birth = this.segMeta[m];
        const gen = this.segMeta[m + 1];
        const life = Math.max(0.05, baseFade * Math.pow(depthScale, gen));
        if (now - birth < life) liveSegments += 1;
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

  /** @param {number} count */
  #rootCountFor(count) {
    return this.params.rootLayout === 'cage'
      ? OCTAHEDRON_EDGES.length
      : Math.max(this.params.rootLayout === 'loop' ? 3 : 1, count);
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
    const count = this.#rootCountFor(this.params.rootCount);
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
    const n = this.#rootCountFor(count);
    // In relay mode on dense fixed cages, cap active relay carriers so total runs stay sleek.
    const maxRelayCarriers = this.params.rootLayout === 'cage' ? 4 : n;
    for (let i = 0; i < n; i++) {
      const nodeSeed = mixSeed(this.params.seed, (serialOffset + i) * 7919 + 17);
      const tip = this.#createRootTip(i, n, nodeSeed);
      tip.isRelayLeader = i < maxRelayCarriers;
      out.push(tip);
    }
    return out;
  }

  /**
   * @returns {import('./branching_noise.js').NoiseFieldConfig}
   */
  #noiseConfig() {
    const p = this.params;
    return {
      noiseType: p.noiseType,
      noiseScale: p.noiseScale,
      noiseTime: this.noiseTime,
      noiseDrift: p.noiseDrift,
      octaves: p.octaves,
      lacunarity: p.lacunarity,
      gain: p.gain,
      seed: p.seed,
    };
  }

  /**
   * @param {number} requestedLevels
   * @param {number} maxTotalEdges
   * @returns {{forkRemaining: number}}
   */
  #createForkBudget(requestedLevels, maxTotalEdges) {
    const { effectiveMax, motifBase } = motifSubdivisionInfo(this.params.midpointMode, requestedLevels);
    const mainEdges = Math.pow(motifBase, effectiveMax);
    return { forkRemaining: Math.max(0, maxTotalEdges - mainEdges) };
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

    /** @type {[number, number, number]|null} */
    let fixedEndpoint = null;

    if (p.rootLayout === 'loop' || p.rootLayout === 'cage') {
      if (p.rootLayout === 'loop') {
        const n = Math.max(3, total);
        const i0 = index % n;
        const i1 = (i0 + 1) % n;
        const lat = p.tropism * 0.55;
        const cosLat = Math.cos(lat);
        const sinLat = Math.sin(lat);
        const a0 = (i0 / n) * Math.PI * 2;
        const a1 = (i1 / n) * Math.PI * 2;
        px = cosLat * Math.cos(a0);
        py = sinLat;
        pz = cosLat * Math.sin(a0);
        fixedEndpoint = [
          cosLat * Math.cos(a1),
          sinLat,
          cosLat * Math.sin(a1),
        ];
      } else {
        const edge = OCTAHEDRON_EDGES[index % OCTAHEDRON_EDGES.length];
        px = edge[0][0];
        py = edge[0][1];
        pz = edge[0][2];
        fixedEndpoint = [edge[1][0], edge[1][1], edge[1][2]];
      }
      [hx, hy, hz] = sphereTangentToward(px, py, pz, fixedEndpoint[0], fixedEndpoint[1], fixedEndpoint[2]);
    } else {
      switch (p.rootLayout) {
        case 'single': {
          px = 0; py = 1; pz = 0;
          const az = (index / Math.max(1, total)) * Math.PI * 2 + (u0 - 0.5) * p.angleJitter * 0.35;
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
          const hubCount = Math.max(2, Math.min(16, total));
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

    const jitterFactor = 1 + (seededUnit(nodeSeed, 4) * 2 - 1) * p.intervalJitter * 0.6;
    const baseArc = fixedEndpoint
      ? Math.acos(Math.max(-1, Math.min(1, px * fixedEndpoint[0] + py * fixedEndpoint[1] + pz * fixedEndpoint[2])))
      : Math.max(0.03, p.splitInterval);
    const targetSplitArc = fixedEndpoint ? baseArc : Math.max(0.025, baseArc * jitterFactor);
    const rootHue = (index / Math.max(1, total) + seededUnit(nodeSeed, 5) * 0.08) % 1;

    /** @type {BranchTip} */
    const tip = {
      px, py, pz,
      hx, hy, hz,
      angVel1: 0,
      angVel2: 0,
      depth: 0,
      forkOrder: 0,
      stepCount: 0,
      energy: 1,
      arcSinceSplit: 0,
      targetSplitArc,
      baseSplitArc: baseArc,
      speedScale: 1,
      rootHue,
      nodeSeed,
      pathTime: 0,
      canApicalSplit: !fixedEndpoint,
      isRelayLeader: true,
      relayGen: 0,
      plan: null,
      planIndex: 0,
    };

    if (p.subdivisions > 0 || fixedEndpoint) {
      const endpoint = fixedEndpoint ?? this.#projectSpanEndpoint(px, py, pz, hx, hy, hz, targetSplitArc);
      const budget = this.#createForkBudget(p.subdivisions, 2048);
      tip.plan = this.#buildMidpointSpanPlan(
        px, py, pz,
        endpoint[0], endpoint[1], endpoint[2],
        0,
        p.subdivisions,
        0,
        0,
        1,
        1,
        rootHue,
        1,
        nodeSeed,
        budget,
      );
    }

    return tip;
  }

  /**
   * Grafts a fresh continuation run onto the arrival position and heading of a
   * finished dominant leaf tip (end-to-end relay propagation).
   * @param {BranchTip} leaf
   * @returns {BranchTip}
   */
  #createRelayGraftTip(leaf) {
    const p = this.params;
    this.spawnCounter += 1;
    const relayGen = leaf.relayGen + 1;
    const graftSeed = mixSeed(p.seed, this.spawnCounter * 104729 + relayGen * 31 + 19);

    let px = leaf.px;
    let py = leaf.py;
    let pz = leaf.pz;
    let hx = leaf.hx;
    let hy = leaf.hy;
    let hz = leaf.hz;

    const swing = (seededUnit(graftSeed, 2) * 2 - 1) * p.branchAngle * DEG_TO_RAD * 0.45
      + p.branchAsymmetry * 0.2;

    const pLen = Math.hypot(px, py, pz) || 1;
    px /= pLen; py /= pLen; pz /= pLen;
    const [rhx, rhy, rhz] = rotateAroundAxis(hx, hy, hz, px, py, pz, swing);
    const dot = rhx * px + rhy * py + rhz * pz;
    const tx = rhx - dot * px;
    const ty = rhy - dot * py;
    const tz = rhz - dot * pz;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-6) {
      hx = tx / tLen; hy = ty / tLen; hz = tz / tLen;
    } else {
      [hx, hy, hz] = perpendicularUnit(px, py, pz);
    }

    const graftScale = 0.72 + 0.28 * seededUnit(graftSeed, 3);
    const baseArc = Math.max(0.06, p.splitInterval * graftScale);
    const energy = 0.84 + 0.16 * (relayGen % 4 === 0 ? 1 : Math.pow(0.92, relayGen % 4));
    const graftSubdivisions = p.subdivisions > 0 ? Math.min(p.subdivisions, 6) : 0;

    /** @type {SpanWaypoint[]|null} */
    let plan = null;
    if (graftSubdivisions > 0) {
      const endpoint = this.#projectSpanEndpoint(px, py, pz, hx, hy, hz, baseArc);
      const budget = this.#createForkBudget(graftSubdivisions, 1024);
      plan = this.#buildMidpointSpanPlan(
        px, py, pz,
        endpoint[0], endpoint[1], endpoint[2],
        0,
        graftSubdivisions,
        0,
        0,
        energy,
        1,
        leaf.rootHue,
        relayGen % 2 === 0 ? 1 : -1,
        graftSeed,
        budget,
      );
    }

    return {
      px, py, pz,
      hx, hy, hz,
      angVel1: leaf.angVel1 * 0.35,
      angVel2: leaf.angVel2 * 0.35,
      depth: 0,
      forkOrder: 0,
      stepCount: 0,
      energy,
      arcSinceSplit: 0,
      targetSplitArc: baseArc,
      baseSplitArc: baseArc,
      speedScale: 1,
      rootHue: leaf.rootHue,
      nodeSeed: graftSeed,
      pathTime: 0,
      canApicalSplit: p.rootLayout !== 'loop' && p.rootLayout !== 'cage',
      isRelayLeader: true,
      relayGen,
      plan,
      planIndex: 0,
    };
  }

  /**
   * Projects the coarse endpoint of a span of length `arc` from `(px, py, pz)`
   * along `(hx, hy, hz)`, incorporating macro noise drift, spiral curvature, and tropism.
   * @param {number} px
   * @param {number} py
   * @param {number} pz
   * @param {number} hx
   * @param {number} hy
   * @param {number} hz
   * @param {number} arc
   * @returns {[number, number, number]}
   */
  #projectSpanEndpoint(px, py, pz, hx, hy, hz, arc) {
    const p = this.params;
    const noiseCfg = this.#noiseConfig();
    const macroN = sampleNoiseScalar(px, py, pz, noiseCfg, 0);
    const clampedArc = Math.min(2.75, Math.max(0.02, arc));

    const by = pz * hx - px * hz;
    const bend = (p.spiral * 0.55 + macroN * p.noiseStrength * 0.22 + by * p.tropism * 0.65) * clampedArc;
    const [shx, shy, shz] = Math.abs(bend) > 1e-6
      ? rotateAroundAxis(hx, hy, hz, px, py, pz, bend)
      : [hx, hy, hz];
    let wx = py * shz - pz * shy;
    let wy = pz * shx - px * shz;
    let wz = px * shy - py * shx;
    const wLen = Math.hypot(wx, wy, wz);
    if (wLen > 1e-7) {
      wx /= wLen; wy /= wLen; wz /= wLen;
    } else {
      [wx, wy, wz] = perpendicularUnit(px, py, pz);
    }
    const [qx, qy, qz] = rotateAroundAxis(px, py, pz, wx, wy, wz, clampedArc);
    const qLen = Math.hypot(qx, qy, qz) || 1;
    return [qx / qLen, qy / qLen, qz / qLen];
  }

  /**
   * Recursively subdivides span `P -> Q` according to `midpointMode`, displacing
   * midpoints via the 4D noise field + fractal chirality, and attaching multi-tier
   * prominent midpoint fork wavefronts at displaced vertices.
   * @param {number} px
   * @param {number} py
   * @param {number} pz
   * @param {number} qx
   * @param {number} qy
   * @param {number} qz
   * @param {number} level
   * @param {number} maxLevels
   * @param {number} forkOrder
   * @param {number} treeDepth
   * @param {number} energy
   * @param {number} speedScale
   * @param {number} rootHue
   * @param {number} chirality
   * @param {number} spanSeed
   * @param {{forkRemaining: number}} budget
   * @returns {SpanWaypoint[]}
   */
  #buildMidpointSpanPlan(
    px, py, pz, qx, qy, qz,
    level, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, chirality, spanSeed, budget,
  ) {
    const p = this.params;
    const { effectiveMax, motifBase } = motifSubdivisionInfo(p.midpointMode, maxLevels);
    const noiseCfg = this.#noiseConfig();

    if (level >= effectiveMax) {
      const n = sampleNoiseScalar(qx, qy, qz, noiseCfg, 0);
      return [{ x: qx, y: qy, z: qz, noiseUnit: 0.5 + 0.5 * n, forks: null }];
    }

    const spanExtent = Math.acos(Math.max(-1, Math.min(1, px * qx + py * qy + pz * qz)));

    if (spanExtent < 0.0035) {
      const n = sampleNoiseScalar(qx, qy, qz, noiseCfg, 0);
      return [{ x: qx, y: qy, z: qz, noiseUnit: 0.5 + 0.5 * n, forks: null }];
    }

    const levelScale = p.noiseScale * Math.pow(p.lacunarity, level * 0.32);
    const levelNoiseCfg = { ...noiseCfg, noiseScale: levelScale };
    const jit = (seededUnit(spanSeed, 1) * 2 - 1) * p.intervalJitter * 0.22;
    const uMid = Math.max(0.2, Math.min(0.8, 0.5 + (p.midpointMode === 'koch' ? 0 : p.midpointBias) + jit));

    /**
     * Displaces an interpolated point along the local span normal.
     * @param {number} frac
     * @param {number} signRule
     * @param {number} salt
     * @returns {{x: number, y: number, z: number, delta: number, localMag: number}}
     */
    const displacedPointAt = (frac, signRule, salt) => {
      const [m0x, m0y, m0z] = slerpUnit(px, py, pz, qx, qy, qz, frac);
      const [tx, ty, tz] = sphereTangentToward(m0x, m0y, m0z, qx, qy, qz);
      const bx = m0y * tz - m0z * ty;
      const by = m0z * tx - m0x * tz;
      const bz = m0x * ty - m0y * tx;
      const field = sampleSphereTangentField(m0x, m0y, m0z, tx, ty, tz, levelNoiseCfg);
      const localMag = Math.min(1, Math.abs(field.scalar));
      const noiseDriver = p.steeringMode === 'align'
        ? Math.max(-1.4, Math.min(1.4, (p.noiseType === 'curl' ? field.curlB : field.gradB) * 0.6))
        : (p.noiseType === 'curl' ? Math.max(-1.4, Math.min(1.4, field.curlB * 0.5)) : field.scalar);
      const modAmp = p.steeringMode === 'modulated' ? (0.55 + 0.9 * localMag) : 1;
      const amp = p.jaggedness * spanExtent * Math.pow(p.roughness, level) * modAmp;

      /** @type {number} */
      let delta;
      if (p.midpointMode === 'lightning') {
        const crackle = (seededUnit(spanSeed, salt) * 2 - 1) * (1 - p.smoothing * 0.85);
        delta = amp * (crackle + noiseDriver * p.noiseStrength * 0.55);
      } else {
        const microJit = (seededUnit(spanSeed, salt) * 2 - 1) * (1 - p.smoothing) * 0.25;
        delta = amp * (signRule * (1 + noiseDriver * p.noiseStrength * 0.45) + microJit);
      }
      delta = Math.max(-0.85 * spanExtent, Math.min(0.85 * spanExtent, delta));
      const cd = Math.cos(delta);
      const sd = Math.sin(delta);
      const mx = m0x * cd + bx * sd;
      const my = m0y * cd + by * sd;
      const mz = m0z * cd + bz * sd;
      const mLen = Math.hypot(mx, my, mz) || 1;
      return { x: mx / mLen, y: my / mLen, z: mz / mLen, delta, localMag };
    };

    /**
     * Optionally attaches recursive midpoint fork wavefronts onto `pivotWaypoint`,
     * promoting central sub-bolts with deeper subdivision floors at higher `forkDepth`
     * while preventing stubby 1-segment leaf fuzz.
     * @param {SpanWaypoint} pivotWaypoint
     * @param {number} mx
     * @param {number} my
     * @param {number} mz
     * @param {number} delta
     * @param {number} localMag
     */
    const maybeAttachMidpointForks = (pivotWaypoint, mx, my, mz, delta, localMag) => {
      if (p.forkDepth <= 0 || p.midpointForkChance <= 0 || forkOrder >= p.forkDepth) return;
      const remLevels = effectiveMax - level;
      // Guard against 1-segment leaf whiskers whenever the parent has >= 2 subdivision levels.
      if (effectiveMax >= 2 && remLevels < 2) return;

      const emphasis = Math.max(0, (p.forkDepth - 2) / 3);
      const centralSplit = level === 0;
      const minForkSubs = emphasis > 0 && (centralSplit || remLevels >= 3)
        ? Math.min(effectiveMax, 3)
        : 1;
      const forkSubs = effectiveMax === 1 ? 0 : Math.max(remLevels - 1, minForkSubs);
      const forkEdges = Math.pow(motifBase, forkSubs);
      if (forkEdges > budget.forkRemaining) return;

      const prominent = emphasis > 0 && forkOrder > 0 && centralSplit;
      const tierMultiplier = forkOrder === 0 ? 1.0 : (prominent ? 1.75 : 0.45 + 0.35 * emphasis);
      const modFactor = p.steeringMode === 'modulated' ? (0.35 + 1.15 * localMag) : 1;
      const effProb = Math.min(1, p.midpointForkChance * tierMultiplier * modFactor);
      if (seededUnit(spanSeed, 7) >= effProb) return;

      const forkSlots = Math.max(1, p.childCount - 1);
      const remExtent = Math.acos(Math.max(-1, Math.min(1, mx * qx + my * qy + mz * qz)));
      if (remExtent < 0.012) return;

      const outwardSign = delta >= 0 ? 1 : -1;
      const baseAngle = p.branchAngle * DEG_TO_RAD * (p.steeringMode === 'modulated' ? (0.65 + 0.7 * localMag) : 1);
      const energyFalloff = 0.58 + 0.2 * emphasis;
      const prominentReach = prominent ? (1.14 + 0.22 * emphasis) : 1.0;

      const fwd = sphereTangentToward(mx, my, mz, qx, qy, qz);
      const rotAxis = [mx, my, mz];

      /** @type {BranchTip[]} */
      const forks = [];
      for (let f = 0; f < forkSlots && forkEdges <= budget.forkRemaining; f++) {
        const fSeed = mixSeed(spanSeed, 301 + f * 43);
        if (forkOrder >= 1 && p.terminationChance > 0 && seededUnit(fSeed, 1) < p.terminationChance) {
          continue;
        }
        budget.forkRemaining -= forkEdges;
        const side = (f % 2 === 0 ? outwardSign : -outwardSign) * (1 + Math.floor(f / 2) * 0.35);
        const angle = side * baseAngle * (1.1 - p.lateralChance * 0.25)
          + p.branchAsymmetry * baseAngle * 0.4
          + (seededUnit(fSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.5;
        const [fhx, fhy, fhz] = rotateAroundAxis(fwd[0], fwd[1], fwd[2], rotAxis[0], rotAxis[1], rotAxis[2], angle);
        const forkLen = Math.max(0.02, remExtent * p.lengthDecay * prominentReach
          * (1 + (seededUnit(fSeed, 3) * 2 - 1) * p.intervalJitter * 0.4));
        const forkEnd = this.#projectSpanEndpoint(mx, my, mz, fhx, fhy, fhz, forkLen);
        const nextOrder = forkOrder + 1;
        const nextTreeDepth = treeDepth + 1;
        const nextEnergy = energy * energyFalloff;
        const nextSpeed = speedScale * p.speedDecay;
        const forkPlan = this.#buildMidpointSpanPlan(
          mx, my, mz,
          forkEnd[0], forkEnd[1], forkEnd[2],
          0,
          forkSubs,
          nextOrder,
          nextTreeDepth,
          nextEnergy,
          nextSpeed,
          rootHue,
          side >= 0 ? 1 : -1,
          fSeed,
          budget,
        );
        forks.push({
          px: mx, py: my, pz: mz,
          hx: fhx, hy: fhy, hz: fhz,
          angVel1: 0, angVel2: 0,
          depth: nextTreeDepth,
          forkOrder: nextOrder,
          stepCount: 0,
          energy: nextEnergy,
          arcSinceSplit: 0,
          targetSplitArc: forkLen,
          baseSplitArc: forkLen,
          speedScale: nextSpeed,
          rootHue,
          nodeSeed: fSeed,
          pathTime: 0,
          canApicalSplit: false,
          isRelayLeader: false,
          relayGen: 0,
          plan: forkPlan,
          planIndex: 0,
        });
      }
      if (forks.length > 0) pivotWaypoint.forks = forks;
    };

    if (p.midpointMode === 'koch') {
      const halfGap = Math.max(0.03, Math.min(0.38, 1 / 6 + p.midpointBias * 0.36));
      const uA = Math.max(0.08, 0.5 - halfGap);
      const uB = Math.min(0.92, 0.5 + halfGap);
      const [ax, ay, az] = slerpUnit(px, py, pz, qx, qy, qz, uA);
      const [bx, by, bz] = slerpUnit(px, py, pz, qx, qy, qz, uB);
      const peak = displacedPointAt(0.5, chirality, 2);

      const s1 = this.#buildMidpointSpanPlan(px, py, pz, ax, ay, az, level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, chirality, mixSeed(spanSeed, 11), budget);
      const s2 = this.#buildMidpointSpanPlan(ax, ay, az, peak.x, peak.y, peak.z, level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, chirality, mixSeed(spanSeed, 23), budget);
      maybeAttachMidpointForks(s2[s2.length - 1], peak.x, peak.y, peak.z, peak.delta, peak.localMag);
      const s3 = this.#buildMidpointSpanPlan(peak.x, peak.y, peak.z, bx, by, bz, level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, chirality, mixSeed(spanSeed, 37), budget);
      const s4 = this.#buildMidpointSpanPlan(bx, by, bz, qx, qy, qz, level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, chirality, mixSeed(spanSeed, 53), budget);
      return [...s1, ...s2, ...s3, ...s4];
    }

    if (p.midpointMode === 'flowsnake') {
      const m1 = displacedPointAt(0.35, chirality, 2);
      const m2 = displacedPointAt(0.65, -chirality, 4);
      const s1 = this.#buildMidpointSpanPlan(px, py, pz, m1.x, m1.y, m1.z, level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, chirality, mixSeed(spanSeed, 17), budget);
      maybeAttachMidpointForks(s1[s1.length - 1], m1.x, m1.y, m1.z, m1.delta, m1.localMag);
      const s2 = this.#buildMidpointSpanPlan(m1.x, m1.y, m1.z, m2.x, m2.y, m2.z, level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, -chirality, mixSeed(spanSeed, 31), budget);
      const s3 = this.#buildMidpointSpanPlan(m2.x, m2.y, m2.z, qx, qy, qz, level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue, chirality, mixSeed(spanSeed, 47), budget);
      return [...s1, ...s2, ...s3];
    }

    const mid = displacedPointAt(uMid, chirality, 2);
    const leftChirality = p.midpointMode === 'dragon' ? 1 : chirality;
    const rightChirality = p.midpointMode === 'dragon' ? -1 : chirality;

    const left = this.#buildMidpointSpanPlan(
      px, py, pz, mid.x, mid.y, mid.z,
      level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue,
      leftChirality, mixSeed(spanSeed, 19), budget,
    );
    maybeAttachMidpointForks(left[left.length - 1], mid.x, mid.y, mid.z, mid.delta, mid.localMag);
    const right = this.#buildMidpointSpanPlan(
      mid.x, mid.y, mid.z, qx, qy, qz,
      level + 1, maxLevels, forkOrder, treeDepth, energy, speedScale, rootHue,
      rightChirality, mixSeed(spanSeed, 41), budget,
    );
    return [...left, ...right];
  }

  /**
   * @param {number} dt
   */
  #advanceActiveTips(dt) {
    if (this.activeTips.length === 0) return;
    /** @type {BranchTip[]} */
    const nextTips = [];
    let wroteSegments = false;

    /**
     * Spawns apical children or, in `'relay'` mode on a terminal leader, grafts a
     * continuation run directly onto the arrived tip.
     * @param {BranchTip} finished
     * @param {number} remainingActive
     */
    const handleFinishedTip = (finished, remainingActive) => {
      const room = Math.max(0, this.params.maxActiveTips - (nextTips.length + remainingActive));
      if (room <= 0) return;
      if (finished.canApicalSplit && finished.depth + 1 < this.params.maxDepth) {
        for (const child of this.#splitTip(finished, room)) nextTips.push(child);
        return;
      }
      if (this.params.growthMode === 'relay' && finished.isRelayLeader) {
        nextTips.push(this.#createRelayGraftTip(finished));
      }
    };

    for (let i = 0; i < this.activeTips.length; i++) {
      const tip = this.activeTips[i];
      const remainingActive = this.activeTips.length - i - 1;
      if (tip.depth > this.maxGenerationReached) this.maxGenerationReached = tip.depth;
      let distBudget = this.params.growthSpeed * tip.speedScale * dt;
      let alive = true;
      let guard = 0;

      if (tip.plan) {
        while (distBudget > 1e-6 && alive && guard++ < 128) {
          if (tip.planIndex >= tip.plan.length) {
            alive = false;
            handleFinishedTip(tip, remainingActive);
            break;
          }
          const wp = tip.plan[tip.planIndex];
          const dx = wp.x - tip.px;
          const dy = wp.y - tip.py;
          const dz = wp.z - tip.pz;
          const segDist = Math.hypot(dx, dy, dz);

          if (segDist <= distBudget + 1e-6) {
            if (segDist > 1e-7) {
              if (tip.planIndex + 1 === tip.plan.length) {
                this.#updateTipHeadingFromStep(tip, wp.x, wp.y, wp.z);
              }
              this.#emitPlanHop(tip, wp.x, wp.y, wp.z, wp.noiseUnit);
              wroteSegments = true;
            }
            tip.px = wp.x;
            tip.py = wp.y;
            tip.pz = wp.z;
            distBudget = Math.max(0, distBudget - segDist);
            tip.planIndex += 1;

            if (wp.forks) {
              for (const fork of wp.forks) {
                if (nextTips.length + remainingActive < this.params.maxActiveTips) {
                  nextTips.push(fork);
                }
              }
            }
            if (tip.planIndex >= tip.plan.length) {
              alive = false;
              handleFinishedTip(tip, remainingActive);
            }
          } else {
            const frac = distBudget / segDist;
            let nx = tip.px + dx * frac;
            let ny = tip.py + dy * frac;
            let nz = tip.pz + dz * frac;
            const nLen = Math.hypot(nx, ny, nz) || 1;
            nx /= nLen; ny /= nLen; nz /= nLen;
            this.#emitPlanHop(tip, nx, ny, nz, wp.noiseUnit);
            tip.px = nx;
            tip.py = ny;
            tip.pz = nz;
            wroteSegments = true;
            distBudget = 0;
          }
        }
      } else {
        while (distBudget > 1e-6 && alive && guard++ < 64) {
          const remToSplit = Math.max(0, tip.targetSplitArc - tip.arcSinceSplit);
          const stepArc = Math.min(MAX_ARC_STEP, distBudget, remToSplit > 1e-6 ? remToSplit : MAX_ARC_STEP);
          const sideShoot = this.#stepTipSmoothByArc(tip, stepArc, remToSplit - stepArc);
          if (sideShoot && nextTips.length + remainingActive < this.params.maxActiveTips) {
            nextTips.push(sideShoot);
          }
          wroteSegments = true;
          distBudget -= stepArc;

          if (tip.arcSinceSplit + 1e-5 >= tip.targetSplitArc) {
            alive = false;
            handleFinishedTip(tip, remainingActive);
          }
        }
      }

      if (alive) nextTips.push(tip);
    }

    this.activeTips = nextTips;
    if (wroteSegments) this.segmentsVersion += 1;
  }

  /**
   * Updates `tip.h*` to align with the final arrived segment `(tip.p -> q)`.
   * @param {BranchTip} tip
   * @param {number} qx
   * @param {number} qy
   * @param {number} qz
   */
  #updateTipHeadingFromStep(tip, qx, qy, qz) {
    const [tx, ty, tz] = sphereTangentToward(qx, qy, qz, qx + (qx - tip.px), qy + (qy - tip.py), qz + (qz - tip.pz));
    tip.hx = tx; tip.hy = ty; tip.hz = tz;
  }

  /**
   * Advances `tip` smoothly by `arc` radians when `subdivisions === 0`, and
   * optionally buds a lateral side-tendril when `forkDepth > 0 && midpointForkChance > 0`.
   * @param {BranchTip} tip
   * @param {number} arc
   * @param {number} remArcAfter
   * @returns {BranchTip|null}
   */
  #stepTipSmoothByArc(tip, arc, remArcAfter) {
    const p = this.params;
    const x0 = tip.px;
    const y0 = tip.py;
    const z0 = tip.pz;
    const stepKey = mixSeed(tip.nodeSeed, tip.stepCount + 1);
    const noiseCfg = this.#noiseConfig();

    const field = sampleSphereTangentField(tip.px, tip.py, tip.pz, tip.hx, tip.hy, tip.hz, noiseCfg);
    const localScalar = field.scalar;
    let targetTurn = p.spiral * 2.5;

    if (p.steeringMode === 'align') {
      const flowH = p.noiseType === 'curl' ? field.curlH : field.gradH;
      const flowB = p.noiseType === 'curl' ? field.curlB : field.gradB;
      const mag = Math.hypot(flowH, flowB);
      if (mag > 1e-4) {
        const angleErr = Math.atan2(flowB / mag, flowH / mag);
        targetTurn += angleErr * p.noiseStrength * 2.2;
      }
    } else {
      const driver = p.noiseType === 'curl'
        ? Math.max(-1.5, Math.min(1.5, field.curlB * 0.55))
        : field.scalar;
      targetTurn += driver * p.noiseStrength * 3.4;
    }

    if (p.tropism !== 0) {
      const by = tip.pz * tip.hx - tip.px * tip.hz;
      targetTurn += by * p.tropism * 2.4;
    }

    const alpha = 1 - p.smoothing * 0.92;
    tip.angVel1 = tip.angVel1 * (1 - alpha) + targetTurn * alpha;
    const turnAngle = tip.angVel1 * arc;

    if (Math.abs(turnAngle) > 1e-7) {
      const [rhx, rhy, rhz] = rotateAroundAxis(tip.hx, tip.hy, tip.hz, tip.px, tip.py, tip.pz, turnAngle);
      tip.hx = rhx; tip.hy = rhy; tip.hz = rhz;
    }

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

    const proj = tip.hx * tip.px + tip.hy * tip.py + tip.hz * tip.pz;
    const thx = nhx - proj * tip.px;
    const thy = nhy - proj * tip.py;
    const thz = nhz - proj * tip.pz;
    const hLen = Math.hypot(thx, thy, thz);
    if (hLen > 1e-7) {
      tip.hx = thx / hLen;
      tip.hy = thy / hLen;
      tip.hz = thz / hLen;
    } else {
      [tip.hx, tip.hy, tip.hz] = perpendicularUnit(tip.px, tip.py, tip.pz);
    }

    tip.arcSinceSplit += arc;
    tip.stepCount += 1;
    tip.pathTime += arc / Math.max(0.1, p.growthSpeed * tip.speedScale);
    this.#emitTipSegment(tip, x0, y0, z0, tip.px, tip.py, tip.pz, 0.5 + 0.5 * localScalar);

    if (
      p.forkDepth > 0
      && p.midpointForkChance > 0
      && tip.forkOrder < p.forkDepth
      && tip.stepCount >= 3
      && tip.stepCount % 4 === 3
      && remArcAfter > MAX_ARC_STEP * 4
    ) {
      const shootChance = p.midpointForkChance * (tip.forkOrder > 0 ? 0.22 : 0.44);
      if (seededUnit(stepKey, 12) < shootChance) {
        const side = seededUnit(stepKey, 13) < 0.5 ? -1 : 1;
        const spread = side * p.branchAngle * DEG_TO_RAD * (0.75 + 0.5 * seededUnit(stepKey, 14));
        const rotAxis = [tip.px, tip.py, tip.pz];
        const [shx, shy, shz] = rotateAroundAxis(tip.hx, tip.hy, tip.hz, rotAxis[0], rotAxis[1], rotAxis[2], spread);
        const shootArc = Math.max(MAX_ARC_STEP * 3, remArcAfter * p.lengthDecay);
        return {
          px: tip.px, py: tip.py, pz: tip.pz,
          hx: shx, hy: shy, hz: shz,
          angVel1: tip.angVel1 * 0.5,
          angVel2: tip.angVel2 * 0.5,
          depth: tip.depth + 1,
          forkOrder: tip.forkOrder + 1,
          stepCount: 0,
          energy: tip.energy * 0.68,
          arcSinceSplit: 0,
          targetSplitArc: shootArc,
          baseSplitArc: shootArc,
          speedScale: tip.speedScale * p.speedDecay,
          rootHue: tip.rootHue,
          nodeSeed: mixSeed(stepKey, 16),
          pathTime: tip.pathTime,
          canApicalSplit: false,
          isRelayLeader: false,
          relayGen: 0,
          plan: null,
          planIndex: 0,
        };
      }
    }

    return null;
  }

  /**
   * Splits a mature tip apically into up to `room` child tips, building a
   * midpoint-subdivided plan for each child when `subdivisions > 0`.
   * @param {BranchTip} parent
   * @param {number} room
   * @returns {BranchTip[]}
   */
  #splitTip(parent, room) {
    const p = this.params;
    const count = Math.min(room, Math.max(1, p.childCount));
    /** @type {BranchTip[]} */
    const children = [];

    let localMod = 0;
    if (p.steeringMode === 'modulated') {
      localMod = sampleNoiseScalar(parent.px, parent.py, parent.pz, this.#noiseConfig(), 0);
    }

    const baseAngle = p.branchAngle * DEG_TO_RAD * (p.steeringMode === 'modulated'
      ? (0.65 + 0.7 * Math.abs(localMod))
      : 1);
    const nextBaseArc = Math.max(0.02, parent.baseSplitArc * p.lengthDecay);
    const nextDepth = parent.depth + 1;
    const nextSpeed = parent.speedScale * p.speedDecay;
    const isLateral = count > 1 && seededUnit(parent.nodeSeed, 11) < p.lateralChance;

    const aLen = Math.hypot(parent.px, parent.py, parent.pz) || 1;
    const ax = parent.px / aLen;
    const ay = parent.py / aLen;
    const az = parent.pz / aLen;

    for (let k = 0; k < count; k++) {
      const childSeed = mixSeed(parent.nodeSeed, 100 + k * 37);
      if (nextDepth >= 2 && p.terminationChance > 0 && children.length > 0) {
        if (seededUnit(childSeed, 1) < p.terminationChance) continue;
      }

      /** @type {number} */
      let theta;
      /** @type {number} */
      let lengthScale;
      /** @type {number} */
      let nextEnergy;
      if (count === 1) {
        theta = p.branchAsymmetry * baseAngle * 0.4
          + (seededUnit(childSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.4;
        lengthScale = 1;
        nextEnergy = parent.energy * 0.92;
      } else if (isLateral && k === 0) {
        theta = -p.branchAsymmetry * baseAngle * 0.25
          + (seededUnit(childSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.25;
        lengthScale = 1.08;
        nextEnergy = parent.energy * 0.94;
      } else if (isLateral) {
        const sideSign = (k % 2 === 1 ? 1 : -1) * (parent.depth % 2 === 0 ? 1 : -1);
        theta = sideSign * baseAngle * (0.85 + 0.25 * Math.floor((k - 1) / 2))
          + p.branchAsymmetry * baseAngle * 0.35
          + (seededUnit(childSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.5;
        lengthScale = 0.82;
        nextEnergy = parent.energy * 0.72;
      } else {
        const t = (k / (count - 1)) * 2 - 1;
        theta = t * baseAngle
          + p.branchAsymmetry * baseAngle * 0.55
          + (seededUnit(childSeed, 2) * 2 - 1) * baseAngle * p.angleJitter * 0.65;
        lengthScale = 1 - Math.abs(p.branchAsymmetry) * 0.18 * (t * Math.sign(p.branchAsymmetry));
        nextEnergy = parent.energy * 0.82;
      }

      const [chx, chy, chz] = rotateAroundAxis(parent.hx, parent.hy, parent.hz, ax, ay, az, theta);
      const hLen = Math.hypot(chx, chy, chz) || 1;
      const nhx = chx / hLen;
      const nhy = chy / hLen;
      const nhz = chz / hLen;
      const jitLen = 1 + (seededUnit(childSeed, 3) * 2 - 1) * p.intervalJitter * 0.6;
      const modLen = p.steeringMode === 'modulated' ? (1.12 - 0.45 * Math.abs(localMod)) : 1;
      const targetArc = Math.max(0.018, nextBaseArc * lengthScale * jitLen * modLen);

      /** @type {SpanWaypoint[]|null} */
      let childPlan = null;
      if (p.subdivisions > 0) {
        const endpoint = this.#projectSpanEndpoint(parent.px, parent.py, parent.pz, nhx, nhy, nhz, targetArc);
        const budget = this.#createForkBudget(p.subdivisions, 768);
        childPlan = this.#buildMidpointSpanPlan(
          parent.px, parent.py, parent.pz,
          endpoint[0], endpoint[1], endpoint[2],
          0,
          p.subdivisions,
          0,
          nextDepth,
          nextEnergy,
          nextSpeed,
          parent.rootHue,
          k % 2 === 0 ? 1 : -1,
          childSeed,
          budget,
        );
      }

      children.push({
        px: parent.px,
        py: parent.py,
        pz: parent.pz,
        hx: nhx,
        hy: nhy,
        hz: nhz,
        angVel1: parent.angVel1 * 0.45,
        angVel2: parent.angVel2 * 0.45,
        depth: nextDepth,
        forkOrder: 0,
        stepCount: 0,
        energy: nextEnergy,
        arcSinceSplit: 0,
        targetSplitArc: targetArc,
        baseSplitArc: nextBaseArc * lengthScale,
        speedScale: nextSpeed,
        rootHue: parent.rootHue,
        nodeSeed: childSeed,
        pathTime: parent.pathTime,
        canApicalSplit: true,
        isRelayLeader: parent.isRelayLeader && children.length === 0,
        relayGen: parent.relayGen,
        plan: childPlan,
        planIndex: 0,
      });
    }

    return children;
  }

  /**
   * Emits the hop from the tip, tessellating surface arcs above the backdrop.
   * @param {BranchTip} tip
   * @param {number} x1
   * @param {number} y1
   * @param {number} z1
   * @param {number} noiseUnit
   */
  #emitPlanHop(tip, x1, y1, z1, noiseUnit) {
    const { px, py, pz } = tip;
    const dot = px * x1 + py * y1 + pz * z1;
    let ax = px, ay = py, az = pz;
    if (dot < MIN_SURFACE_CHORD_DOT) {
      const pieces = Math.ceil(Math.acos(Math.max(-1, dot)) / MAX_SURFACE_CHORD_ARC);
      for (let i = 1; i < pieces; i++) {
        const [bx, by, bz] = slerpUnit(px, py, pz, x1, y1, z1, i / pieces);
        this.#emitTipSegment(tip, ax, ay, az, bx, by, bz, noiseUnit);
        ax = bx; ay = by; az = bz;
      }
    }
    this.#emitTipSegment(tip, ax, ay, az, x1, y1, z1, noiseUnit);
  }

  /**
   * @param {BranchTip} tip
   * @param {number} x0
   * @param {number} y0
   * @param {number} z0
   * @param {number} x1
   * @param {number} y1
   * @param {number} z1
   * @param {number} noiseUnit
   */
  #emitTipSegment(tip, x0, y0, z0, x1, y1, z1, noiseUnit) {
    const p = this.params;
    const totalHierarchy = Math.max(1, p.maxDepth - 1 + (p.midpointForkChance > 0 ? p.forkDepth : 0));
    const depthNorm = Math.min(1, tip.depth / totalHierarchy);
    const birthTime = this.simTime;

    const slot = this.segmentWrites % MAX_SEGMENTS;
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
    this.segMeta[i4 + 1] = tip.depth;
    this.segMeta[i4 + 2] = tip.energy;
    this.segMeta[i4 + 3] = noiseUnit;

    this.segExtra[i2] = depthNorm;
    this.segExtra[i2 + 1] = tip.rootHue;

    this.segmentWrites += 1;
    if (this.segmentTotal < MAX_SEGMENTS) this.segmentTotal += 1;
  }

  #syncTipBuffers() {
    const stops = PALETTES[this.params.palette].stops[0];
    const count = Math.min(MAX_TIP_CAP, this.activeTips.length);
    for (let i = 0; i < count; i++) {
      const tip = this.activeTips[i];
      const i3 = i * 3;
      const lift = 1.006;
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
