/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** @typedef {{t0: number, t1: number}} PresentationInterval */

/** Effect-relative sweep boundaries in integer microseconds. */
export class PresentationClock {
  elapsed = 0;
  frame = 0;
  interval = {t0: 0, t1: 0};

  reset() {
    this.elapsed = 0;
    this.frame = 0;
    this.interval = {t0: 0, t1: 0};
  }

  /** @param {number} delta Unpaused elapsed seconds. */
  accumulate(delta) {
    this.elapsed += delta;
  }

  /** @param {number} period Seconds per simulation frame.
   * @param {boolean} fixedStep Whether a capture or manual step advances the timeline. */
  present(period, fixedStep) {
    if (fixedStep) {
      this.frame++;
      this.elapsed = this.frame * period;
    } else {
      this.frame = Math.max(this.frame + 1, Math.floor(this.elapsed / period + 1e-9));
    }
    this.interval = {
      t0: Math.round(Math.max(0, this.frame - 1) * period * 1e6),
      t1: Math.round(this.frame * period * 1e6),
    };
  }
}

/** @param {{drawFrame: () => void, setPresentationInterval?: (t0: number, t1: number) => boolean}} engine
 * @param {PresentationInterval|undefined} interval */
export function drawPresentedFrame(engine, interval) {
  if (interval && engine.setPresentationInterval?.(interval.t0, interval.t1) === false)
    throw new Error('Engine rejected presentation interval');
  engine.drawFrame();
}
