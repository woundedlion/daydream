/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { EngineHost } from '../../engine/engine_host.js';
import { enumConstantName } from '../../effects/param_sync.js';
import { PHANTASM_DISPLAY } from '../../renderer/frame_constants.js';
import { drawPresentedFrame } from '../../renderer/presentation_clock.js';
import { createRng } from './branching_noise.js';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  clampBranchingSeed,
  sanitizeBranchingParams,
} from './branching_params.js';

/** @typedef {import('./branching_params.js').BranchingParams} BranchingParams */

/** One ForkFest instance per WASM module, including its effect arena. */
export class BranchingSimulator {
  /** @param {import('../../../generated/holosphere_wasm.js').HolosphereModule} module
   * @param {Partial<BranchingParams>} [initial] */
  constructor(module, initial = {}) {
    this.host = new EngineHost();
    this.host.module = module;
    this.module = module;
    this.engine = this.host.engine = new module.HolosphereEngine();
    this.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, initial);
    /** @type {string|null} */
    this.refusal = null;
    this.generation = 0;
    try {
      this.engine.setAnimationsPaused(true);
      this.setResolution(PHANTASM_DISPLAY);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** @param {{w: number, h: number}} size */
  setResolution({ w, h }) {
    if (this.engine.setResolution(w, h) === this.module.ResolutionSetResult.UNSUPPORTED)
      throw new Error('Unsupported branching resolution');
    this.regrow();
  }

  /** @param {boolean} reset */
  applyParams(reset) {
    const result = this.engine.setBranchingParams(this.params, reset);
    this.refusal = result === this.module.ParamSetResult.APPLIED
      ? null : enumConstantName(this.module.ParamSetResult, result);
  }

  /** @param {Partial<BranchingParams>} patch */
  setParams(patch) {
    const prev = this.params;
    this.params = sanitizeBranchingParams(prev, patch);
    if (this.params.seed !== prev.seed || this.params.growthMode !== prev.growthMode
        || this.params.rootLayout !== prev.rootLayout || this.params.midpointMode !== prev.midpointMode
        || this.params.stroke !== prev.stroke) {
      this.regrow();
    } else {
      this.applyParams(false);
    }
  }

  /** @param {string} presetId */
  applyPreset(presetId) {
    const preset = BRANCHING_PRESETS.find((entry) => entry.id === presetId);
    if (!preset) return false;
    this.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, {
      ...preset.values,
      compareNoise: this.params.compareNoise,
      seed: this.params.seed,
    });
    this.regrow();
    return true;
  }

  /** @param {number} [newSeed] */
  reseed(newSeed) {
    this.params.seed = typeof newSeed === 'number' && Number.isFinite(newSeed)
      ? clampBranchingSeed(newSeed)
      : Math.floor(createRng(this.params.seed)() * 0x100000000);
    this.regrow();
    return this.params.seed;
  }

  /** Reset the orientation timeline and the forest together. */
  regrow() {
    if (this.engine.setEffect('ForkFest') !== this.module.EffectSetResult.INSTALLED)
      throw new Error('ForkFest is unavailable in this engine');
    this.applyParams(true);
    this.generation++;
    this.host.invalidateView();
  }

  /** @param {import('../../renderer/presentation_clock.js').PresentationInterval} [interval] */
  drawFrame(interval) {
    drawPresentedFrame(this.engine, interval);
    this.host.refresh();
  }

  getStats() {
    const stats = this.engine.getBranchingStats();
    if (!stats) throw new Error('No live ForkFest forest');
    return stats;
  }

  dispose() {
    this.host.dispose();
  }
}
