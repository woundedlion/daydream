/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Parameter schema, curated presets, validation, mode summaries, and C++
 * BranchingParams record export for tools/branching.html.
 */

import { formatFloatCpp } from '../../shared/cpp_format.js';
import { NOISE_LABELS } from './branching_noise.js';

export const MAX_SEGMENTS = 16384;
export const MAX_TIP_CAP = 512;
export const MAX_SEED = 0xffffffff;
const DEG_TO_RAD = Math.PI / 180;

/**
 * @typedef {'continuous'|'relay'|'burst'} GrowthMode
 * @typedef {'scatter'|'single'|'bipolar'|'equator'|'symmetric'|'loop'|'cage'} RootLayout
 * @typedef {'lightning'|'dragon'|'levy'|'koch'|'flowsnake'} MidpointMode
 * @typedef {'smooth'|'linear'|'afterglow'|'crisp'} FadeCurve
 * @typedef {'depth'|'age'|'noise'|'lineage'} ColorMode
 * @typedef {'plot'|'scan'} BranchStroke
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
 *   stroke: BranchStroke,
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
  noiseDrift: { label: 'Evolution Boost', min: 0, max: 2, step: 0.02, scale: 100, decimals: 2 },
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
  growthMode: 'relay',
  rootLayout: 'bipolar',
  rootCount: 16,
  maxDepth: 9,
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
  maxActiveTips: 512,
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
  stroke: 'plot',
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
      stroke: 'plot',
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
      stroke: 'plot',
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
      stroke: 'plot',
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
      stroke: 'plot',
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
      stroke: 'plot',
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
      stroke: 'scan',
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
      stroke: 'scan',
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
      stroke: 'scan',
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
const STROKES = new Set(['plot', 'scan']);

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
  if (typeof patch.palette === 'string' && Object.hasOwn(PALETTES, patch.palette)) next.palette = patch.palette;
  if (patch.stroke && STROKES.has(patch.stroke)) next.stroke = patch.stroke;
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
 * Formats the active branching configuration as a C++ Animation::BranchingParams record.
 * @param {BranchingParams} p - Current parameters.
 * @returns {string} Parameter record in designated-initializer form.
 */
export function branchingCodeString(p) {
  const f = (/** @type {number} */ v) => formatFloatCpp(v);
  const en = (/** @type {string} */ ns, /** @type {string} */ val) => `Animation::${ns}::${val.toUpperCase()}`;
  return [
    'Animation::BranchingParams{',
    `  .growth_mode = ${en('BranchGrowthMode', p.growthMode)},`,
    `  .root_layout = ${en('BranchRootLayout', p.rootLayout)},`,
    `  .seeds = ${p.rootCount}, .max_depth = ${p.maxDepth}, .branches = ${p.childCount},`,
    `  .branch_angle_rad = ${f(p.branchAngle * DEG_TO_RAD)}, .asymmetry = ${f(p.branchAsymmetry)}, .spiral = ${f(p.spiral)},`,
    `  .span_arc = ${f(p.splitInterval)}, .fork_scale = ${f(p.lengthDecay)}, .speed_scale = ${f(p.speedDecay)},`,
    `  .angle_jitter = ${f(p.angleJitter)}, .interval_jitter = ${f(p.intervalJitter)}, .termination_chance = ${f(p.terminationChance)},`,
    `  .midpoint_mode = ${en('BranchMidpointMode', p.midpointMode)},`,
    `  .subdivisions = ${p.subdivisions}, .fork_depth = ${p.forkDepth}, .jaggedness = ${f(p.jaggedness)}, .roughness = ${f(p.roughness)},`,
    `  .midpoint_fork = ${f(p.midpointForkChance)}, .midpoint_bias = ${f(p.midpointBias)},`,
    `  .leader_bias = ${f(p.lateralChance)}, .tropism = ${f(p.tropism)}, .growth_speed = ${f(p.growthSpeed)},`,
    `  .spawn_rate = ${f(p.spawnRate)}, .max_active_tips = ${p.maxActiveTips},`,
    `  .fade_curve = ${en('BranchFadeCurve', p.fadeCurve)}, .fade_seconds = ${f(p.fadeDuration)}, .fork_ttl = ${f(p.depthFadeScale)},`,
    `  .noise_type = ${en('BranchNoiseType', p.noiseType)}, .steering_mode = ${en('BranchSteeringMode', p.steeringMode)},`,
    `  .animate_noise = ${p.animateNoise}, .noise_drift = ${f(p.noiseDrift)},`,
    `  .noise_scale = ${f(p.noiseScale)}, .noise_strength = ${f(p.noiseStrength)}, .noise_speed = ${f(p.noiseSpeed)},`,
    `  .octaves = ${p.octaves}, .lacunarity = ${f(p.lacunarity)}, .gain = ${f(p.gain)},`,
    `  .smoothing = ${f(p.smoothing)}, .seed = ${p.seed}u,`,
    `  .color_mode = ${en('BranchColorMode', p.colorMode)}, .palette = ${en('BranchPalette', p.palette)},`,
    `  .stroke = ${en('BranchStroke', p.stroke)},`,
    `  .line_width = ${f(p.lineWidth)}, .width_taper = ${f(p.widthTaper)}, .glow_intensity = ${f(p.glowIntensity)},`,
    '};',
  ].join('\n');
}
