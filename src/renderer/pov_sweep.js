/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * @param {number} age Age in units of the gamma time constant.
 * @returns {number} Survival probability of the nine-stage sustained response.
 */
export function sustainedSurvival(age) {
  if (age <= 0) return 1;
  let term = 1;
  let sum = 1;
  for (let k = 1; k <= 8; k++) {
    term *= age / k;
    sum += term;
  }
  return Math.min(1, Math.exp(-age) * sum);
}

/** Persistent two-arm display, sampled from one frozen image per half-turn. */
export class PovSweep {
  /**
   * Sustained-channel gamma time constant in milliseconds from Stigliani,
   * Jeska and Grill-Spector (2017). See docs/development.md#visual-response-model.
   */
  static RESPONSE_TAU_MS = 4.94;
  /** Smallest exploratory multiplier of the response time constant. */
  static MIN_RESPONSE_SCALE = 0.5;
  /** Largest exploratory multiplier of the response time constant. */
  static MAX_RESPONSE_SCALE = 2;
  /** Retained response duration in time constants. */
  static RESPONSE_TAIL_TAU = 40;

  /**
   * @param {number} width - Display columns.
   * @param {number} height - Display rows.
   * @param {Uint16Array} initial - Initial frozen display pixels.
   * @param {number} [initialFraction=0] Start of recorded emissions in this half-turn.
   * @param {number} [frameMs=62.5] Half-turn duration in milliseconds.
   */
  constructor(width, height, initial, initialFraction = 0, frameMs = 62.5) {
    this.width = width;
    this.height = height;
    this.frameMs = frameMs;
    this.historyFrames = Math.ceil(PovSweep.RESPONSE_TAIL_TAU * PovSweep.RESPONSE_TAU_MS
        * PovSweep.MAX_RESPONSE_SCALE / frameMs) + 1;
    /** @type {Uint16Array | null} */
    this.boundaryPixels = null;
    /** @type {Uint16Array | null} */
    this.responsePixels = null;
    this.emissions = [{ pixels: initial.slice(), start: initialFraction }];
    this.responseWeights = new Float64Array(this.historyFrames);
    this.column = 0;
    this.responseFraction = NaN;
    this.responseTau = NaN;
    this.version = 0;
    this.showBoundary = false;
    this.boundaryColumn = -1;
    this.boundaryVersion = -1;
  }

  /**
   * @param {boolean} showBoundary Mark the next opposing columns in magenta.
   * @param {Uint16Array} pixels Response pixels.
   * @returns {Uint16Array} Display pixels, with an optional boundary overlay.
   */
  displayPixels(showBoundary, pixels) {
    if (showBoundary !== this.showBoundary
        || (showBoundary && this.column !== this.boundaryColumn)) {
      this.showBoundary = showBoundary;
      this.version++;
    }
    if (!showBoundary) return pixels;
    if (pixels === this.responsePixels && this.boundaryVersion === this.version)
      return /** @type {Uint16Array} */ (this.boundaryPixels);
    this.boundaryPixels ??= new Uint16Array(pixels.length);
    this.boundaryPixels.set(pixels);
    const half = this.width / 2;
    const column = this.column % half;
    for (let y = 0; y < this.height; y++) {
      for (let x = column; x < this.width; x += half) {
        const index = (y * this.width + x) * 3;
        this.boundaryPixels[index] = 65535;
        this.boundaryPixels[index + 1] = 0;
        this.boundaryPixels[index + 2] = 65535;
      }
    }
    this.boundaryColumn = this.column;
    this.boundaryVersion = this.version;
    return this.boundaryPixels;
  }

  /** @param {Uint16Array} source Next half-turn's image. */
  beginFrame(source) {
    this.responseFraction = NaN;
    this.column = 0;
    const recycled = this.emissions.length >= this.historyFrames
      ? this.emissions.shift() : undefined;
    const pixels = recycled?.pixels ?? new Uint16Array(source.length);
    pixels.set(source);
    this.emissions.push({ pixels, start: 0 });
  }

  /** @param {Uint16Array} source Complete replacement effect image. */
  reset(source) {
    this.responseFraction = NaN;
    for (const frame of this.emissions) {
      frame.pixels.set(source);
      frame.start = 0;
    }
    while (this.emissions.length < this.historyFrames)
      this.emissions.push({ pixels: source.slice(), start: 0 });
  }

  /**
   * @param {number} fraction Response time within the current half-turn, in [0, 1].
   * @param {number} [responseScale=1] Sustained-channel timescale multiplier.
   * @returns {Uint16Array} Approximate sustained visual response in linear RGB16.
   */
  visualPixels(fraction, responseScale = 1) {
    const end = Math.max(0, Math.min(1, fraction));
    const tau = PovSweep.RESPONSE_TAU_MS
      * Math.max(PovSweep.MIN_RESPONSE_SCALE, Math.min(PovSweep.MAX_RESPONSE_SCALE, responseScale));
    if (this.responsePixels && this.responseFraction === end && this.responseTau === tau)
      return this.responsePixels;
    const needed = Math.ceil(PovSweep.RESPONSE_TAIL_TAU * tau / this.frameMs) + 1;
    const pixels = this.weightedPixels(needed, (pulseStart, pulseEnd) => Math.max(0,
      sustainedSurvival((end - pulseEnd) * this.frameMs / tau)
      - sustainedSurvival((end - pulseStart) * this.frameMs / tau)));
    this.responseFraction = end;
    this.responseTau = tau;
    return pixels;
  }

  /**
   * @param {number} needed Number of recent half-turns within the response window.
   * @param {(start: number, end: number) => number} pulseWeight Response integral for dwell endpoints measured in half-turns.
   * @returns {Uint16Array} Duty-compensated response, clipped to the display range.
   */
  weightedPixels(needed, pulseWeight) {
    this.responseFraction = NaN;
    this.responsePixels ??= new Uint16Array(this.width * this.height * 3);
    const sources = this.emissions.map((frame) => frame.pixels);
    const half = this.width / 2;
    const count = this.emissions.length;
    const first = Math.max(0, count - needed);
    for (let column = 0; column < half; column++) {
      for (let frame = first; frame < count; frame++) {
        const epoch = frame - count + 1;
        const pulseStart = epoch + column / half;
        const pulseEnd = epoch + (column + 1) / half;
        const recordedStart = epoch + this.emissions[frame].start;
        this.responseWeights[frame] = pulseEnd <= recordedStart ? 0
          : pulseWeight(Math.max(pulseStart, recordedStart), pulseEnd) * half;
      }
      for (let y = 0; y < this.height; y++) {
        for (let x = column; x < this.width; x += half) {
          const index = (y * this.width + x) * 3;
          let red = 0, green = 0, blue = 0;
          for (let frame = first; frame < count; frame++) {
            const pixels = sources[frame];
            const weight = this.responseWeights[frame];
            red += pixels[index] * weight;
            green += pixels[index + 1] * weight;
            blue += pixels[index + 2] * weight;
          }
          this.responsePixels[index] = Math.min(65535, Math.round(red));
          this.responsePixels[index + 1] = Math.min(65535, Math.round(green));
          this.responsePixels[index + 2] = Math.min(65535, Math.round(blue));
        }
      }
    }
    this.version++;
    return this.responsePixels;
  }

  /**
   * @param {number} fraction Elapsed fraction of the half-turn, in [0, 1].
   * @returns {boolean} Whether the sweep reached another column.
   */
  advance(fraction) {
    if (fraction < 0) return false;
    const half = this.width / 2;
    const end = Math.min(half, Math.floor(fraction * half) + 1);
    if (end <= this.column) return false;
    this.column = end;
    return true;
  }
}
