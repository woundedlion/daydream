/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Fixed-capacity spherical branching simulator backed by Holosphere WASM
 * (Animation::BranchGrowth via BranchGrowthSession).
 */

import createHolosphereModule from '../../../generated/holosphere_wasm.js';
import { createRng } from './branching_noise.js';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  MAX_SEED,
  MAX_SEGMENTS,
  MAX_TIP_CAP,
  PALETTES,
  SLIDER_SPECS,
  branchingCodeString,
  clampBranchingSeed,
  comparisonParams,
  describeBranchingMode,
  sanitizeBranchingParams,
} from './branching_params.js';

export {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  MAX_SEED,
  MAX_SEGMENTS,
  MAX_TIP_CAP,
  PALETTES,
  SLIDER_SPECS,
  branchingCodeString,
  clampBranchingSeed,
  comparisonParams,
  describeBranchingMode,
  sanitizeBranchingParams,
};

/**
 * @typedef {import('./branching_params.js').BranchingParams} BranchingParams
 * @typedef {import('./branching_params.js').BranchSliderKey} BranchSliderKey
 * @typedef {import('./branching_params.js').BranchingPreset} BranchingPreset
 * @typedef {import('./branching_params.js').BranchStroke} BranchStroke
 * @typedef {import('./branching_params.js').GrowthMode} GrowthMode
 * @typedef {import('./branching_params.js').RootLayout} RootLayout
 * @typedef {import('./branching_params.js').MidpointMode} MidpointMode
 * @typedef {import('./branching_params.js').FadeCurve} FadeCurve
 * @typedef {import('./branching_params.js').ColorMode} ColorMode
 * @typedef {import('./branching_params.js').RenderMode} RenderMode
 * @typedef {import('./branching_params.js').PaletteId} PaletteId
 */

const defaultWasmModule = await createHolosphereModule();

const SIM_FPS = 16;
const TWO_PI = Math.PI * 2;
const NOISE_LOOP_RADIUS = 32;

/**
 * Fixed-capacity spherical branching simulator backed by Holosphere WASM.
 */
export class BranchingSimulator {
  /**
   * @param {Partial<BranchingParams>} [initial]
   * @param {{wasmModule?: import('../../../generated/holosphere_wasm.js').HolosphereModule}} [options]
   */
  constructor(initial = {}, options = {}) {
    /** @type {BranchingParams} */
    this.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, initial);
    const wasmModule = options.wasmModule ?? defaultWasmModule;

    this.segStart = new Float32Array(MAX_SEGMENTS * 3);
    this.segEnd = new Float32Array(MAX_SEGMENTS * 3);
    // [birthEndSec, generation, energy, noiseUnit]
    this.segMeta = new Float32Array(MAX_SEGMENTS * 4);
    // [birthStartSec, birthEndSec, lifeSec, fadeCurveId]
    this.segTiming = new Float32Array(MAX_SEGMENTS * 4);
    // [depthNorm, rootHue]
    this.segExtra = new Float32Array(MAX_SEGMENTS * 2);

    this.tipPositions = new Float32Array(MAX_TIP_CAP * 3);
    this.tipColors = new Float32Array(MAX_TIP_CAP * 3);

    /** @type {Array<{px: number, py: number, pz: number}>} */
    this.activeTips = [];
    this.segmentWrites = 0;
    this.segmentTotal = 0;
    this.segmentResetCount = 0;
    this.segmentsVersion = 0;
    this.tipsVersion = 0;
    this.simTime = 0;
    this.maxGenerationReached = 0;
    this.rng = createRng(this.params.seed);

    /** @type {import('../../../generated/holosphere_wasm.js').BranchGrowthSession|null} */
    this.session = new wasmModule.BranchGrowthSession(SIM_FPS);

    this.regrow({ warmupSeconds: 0.45 });
  }

  /** @type {import('../../../generated/holosphere_wasm.js').BranchGrowthStatsValue|null} */
  #lastStats = null;
  #cachedNoiseTime = 0;

  /** @returns {number} Equivalent unwrapped loop distance in noise lattice units. */
  get noiseTime() {
    if (this.session) {
      return this.session.noisePhase() * TWO_PI * NOISE_LOOP_RADIUS;
    }
    return this.#cachedNoiseTime;
  }

  /** @param {number} value */
  set noiseTime(value) {
    const next = Number.isFinite(value) ? value : 0;
    this.#cachedNoiseTime = next;
    if (this.session) {
      this.session.setNoisePhase(next / (TWO_PI * NOISE_LOOP_RADIUS));
    }
  }

  /**
   * Releases the underlying C++ WASM simulation session.
   */
  dispose() {
    if (this.session) {
      this.session.delete();
      this.session = null;
    }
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
      || this.params.stroke !== prev.stroke
    ) {
      this.regrow({ warmupSeconds: 0.35 });
      return;
    }

    if (this.session) {
      this.session.setParams(this.params);
    }
    if (this.params.palette !== prev.palette) {
      this.#syncTipColorsOnly();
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
    if (!this.session) return;
    this.session.regrow(this.params);
    const warmup = opts.warmupSeconds ?? 0;
    if (warmup > 0) {
      const frames = Math.max(1, Math.round(warmup * SIM_FPS));
      this.session.advance(frames);
    }
    this.#syncFromWasm();
  }

  /**
   * Advances the simulation by dt seconds.
   * @param {number} dt - Frame delta in seconds.
   */
  step(dt) {
    if (!this.session || !(dt > 0) || !Number.isFinite(dt)) return;
    const clampedDt = Math.min(0.1, dt);
    this.session.advance(clampedDt * SIM_FPS);
    this.#syncFromWasm();
  }

  /**
   * Fills an equirectangular RGBA texture buffer from the active C++ noise field.
   * @param {number} width
   * @param {number} height
   * @returns {Uint8Array|null}
   */
  fillBackdropField(width, height) {
    if (!this.session) return null;
    this.session.fillBackdropField(width, height, this.session.noisePhase());
    return this.session.backdropView();
  }

  /**
   * Computes live telemetry counts at the current simTime.
   * @returns {{activeTips: number, liveSegments: number, maxGenerationReached: number, simTime: number, noiseTime: number}}
   */
  getStats() {
    const st = this.#lastStats;
    return {
      activeTips: st ? st.activeTips : this.activeTips.length,
      liveSegments: this.segmentTotal,
      maxGenerationReached: this.maxGenerationReached + 1,
      simTime: this.simTime,
      noiseTime: this.noiseTime,
    };
  }

  #syncFromWasm() {
    if (!this.session) return;
    const st = this.session.stats();
    this.#lastStats = st;
    this.simTime = st.simTimeSec;
    this.#cachedNoiseTime = st.noisePhase * TWO_PI * NOISE_LOOP_RADIUS;

    const count = this.session.packSegments(MAX_SEGMENTS);
    let maxGen = st.maxGeneration;
    if (count > 0) {
      const startView = this.session.segStartView().subarray(0, count * 3);
      const endView = this.session.segEndView().subarray(0, count * 3);
      const metaView = this.session.segMetaView().subarray(0, count * 4);
      const timingView = this.session.segTimingView().subarray(0, count * 4);
      const extraView = this.session.segExtraView().subarray(0, count * 2);
      this.segStart.set(startView);
      this.segEnd.set(endView);
      this.segMeta.set(metaView);
      this.segTiming.set(timingView);
      this.segExtra.set(extraView);
      for (let i = 0; i < count; i++) {
        const g = metaView[i * 4 + 1];
        if (g > maxGen) maxGen = g;
      }
    }
    this.maxGenerationReached = maxGen;
    this.segmentTotal = count;
    this.segmentWrites = count;
    this.segmentResetCount += 1;
    this.segmentsVersion += 1;

    const tipCount = this.session.packTips(MAX_TIP_CAP);
    const tipView = tipCount > 0 ? this.session.tipPosView().subarray(0, tipCount * 3) : null;
    const tipColor = PALETTES[this.params.palette].stops[0];
    this.activeTips.length = tipCount;
    for (let i = 0; i < tipCount; i++) {
      const i3 = i * 3;
      const px = tipView ? tipView[i3] : 0;
      const py = tipView ? tipView[i3 + 1] : 0;
      const pz = tipView ? tipView[i3 + 2] : 0;
      this.activeTips[i] = { px, py, pz };
      this.tipPositions[i3] = px * 1.012;
      this.tipPositions[i3 + 1] = py * 1.012;
      this.tipPositions[i3 + 2] = pz * 1.012;
      this.tipColors[i3] = tipColor[0];
      this.tipColors[i3 + 1] = tipColor[1];
      this.tipColors[i3 + 2] = tipColor[2];
    }
    this.tipsVersion += 1;
  }

  #syncTipColorsOnly() {
    const tipColor = PALETTES[this.params.palette].stops[0];
    const count = Math.min(MAX_TIP_CAP, this.activeTips.length);
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      this.tipColors[i3] = tipColor[0];
      this.tipColors[i3 + 1] = tipColor[1];
      this.tipColors[i3 + 2] = tipColor[2];
    }
    this.tipsVersion += 1;
  }
}
