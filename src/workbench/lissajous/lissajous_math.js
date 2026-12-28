/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

// Lissajous curves and rational-frequency matching.
import { formatFloatCpp } from '../../shared/cpp_format.js';

export const TWO_PI = 2 * Math.PI;

/**
 * Default cap on turns of the slower frequency in a range-bounded lock.
 * The closing period is 2π·N/passiveC = 2π·M/activeC.
 * @type {number}
 */
export const MAX_RATIONAL_TERM = 8;

// Caps the expanded search term and the held-ratio closing denominator.
const MAX_SEARCH_TERM = 1024;

/**
 * The reduced ratio of a pair that already closes: the smallest denominator in
 * [1, maxTerm] whose multiple of the ratio is a whole number of active turns.
 * @param {number} ratio - Active over passive frequency.
 * @param {number} maxTerm - Largest denominator to try.
 * @param {number} [tol] - Relative tolerance on the whole-number test.
 * @returns {?{ M: number, N: number }} The reduced ratio, or null when the pair
 *   closes at no denominator this small.
 */
const closingRatio = (ratio, maxTerm, tol = 1e-9) => {
  for (let N = 1; N <= maxTerm; N++) {
    const M = Math.round(ratio * N);
    if (Math.abs(ratio * N - M) > tol * Math.max(1, Math.abs(M))) continue;
    return { M, N };
  }
  return null;
};

/**
 * The spherical Lissajous parametric curve (on the unit sphere, R = 1).
 * Argument order mirrors the engine's lissajous(m1, m2, a, t) (core/math/spherical.h).
 * @param {number} m1 - Axial frequency C₁.
 * @param {number} m2 - Orbital frequency C₂.
 * @param {number} a - Phase shift A (radians).
 * @param {number} t - Curve parameter.
 * @returns {{x: number, y: number, z: number}} Point on the unit sphere.
 */
export const lissajous = (m1, m2, a, t) => {
  const x = Math.sin(m2 * t) * Math.cos(m1 * t - a);
  const y = Math.cos(m2 * t);
  const z = Math.sin(m2 * t) * Math.sin(m1 * t - a);
  // Already unit-length: sin²(m2·t)(cos²+sin²) + cos²(m2·t) = 1.
  return { x, y, z };
};

/**
 * Finds the rational ratio (M/N) closest to a given value within the numerator
 * and denominator caps; lowest terms break ties on error.
 * A negative target returns a negative numerator (sign carried on M, N stays
 * positive).
 * @param {number} value - The ratio to approximate (e.g., C1/C2), may be negative.
 * @param {number} [maxTerm] - Maximum denominator, and the default maximum
 *   numerator (the search grid is then square: M, N each range over [1, maxTerm]).
 * @param {((value: number) => boolean)|null} [accept] - Optional test on the signed
 *   candidate ratio. Candidates it rejects rank behind every accepted one, so a
 *   ratio it admits always wins and an empty admissible set still returns the
 *   closest fraction. The test must depend only on the candidate ratio.
 * @param {number} [maxNumerator] - Maximum numerator, when the reachable
 *   ratios run past the denominator cap.
 * @returns {{ M: number, N: number }} The selected ratio.
 */
export const findBestRationalRatio = (value, maxTerm = MAX_RATIONAL_TERM, accept = null,
  maxNumerator = maxTerm) => {
  if (value === 0) return { M: 0, N: 1 };

  const sign = value < 0 ? -1 : 1;
  const absValue = Math.abs(value);

  let bestM = 1;
  let bestN = 1;
  let bestAccepted = false;
  let minDiff = Infinity;

  for (let N = 1; N <= maxTerm; N++) {
    for (let M = 1; M <= maxNumerator; M++) {
      const ratio = M / N;
      const accepted = !accept || accept(sign * ratio);
      const diff = Math.abs(absValue - ratio);

      // Equivalent fractions tie on error; smaller M + N selects lowest terms.
      const better = accepted !== bestAccepted
        ? accepted
        : (diff < minDiff || (diff === minDiff && (M + N) < (bestM + bestN)));
      if (better) {
        bestAccepted = accepted;
        minDiff = diff;
        bestM = M;
        bestN = N;
      }
    }
  }

  return { M: sign * bestM, N: bestN };
};

/**
 * Pure closing-domain core of snapFrequencies. Snaps the active frequency to
 * maintain a simple rational ratio M/N with the passive frequency, and computes
 * the domain T = 2π·N / passiveC after which the curve closes.
 * @param {number} activeC - The intended (raw) active frequency value.
 * @param {number} passiveC - The passive (held) frequency value.
 * @param {number} [maxTerm] - Denominator cap, or numerator cap for a range-bounded
 *   ratio below one in magnitude.
 * @param {?{min: number, max: number}} [range] - Optional inclusive bounds on the
 *   snapped active frequency. The ratio search then prefers ratios landing inside
 *   them.
 * @param {number} [direction=0] - Seek the next frequency in this direction (-1 or 1).
 * @returns {{ snappedActiveC: number, m: number, n: number, closingPeriod: ?number }} The
 *   snapped active frequency, the rational ratio m/n, and the curve's closing period T;
 *   null when a directed snap holds at a bound on a pair with no closing ratio.
 */
export const snapToRationalRatio = (activeC, passiveC, maxTerm = MAX_RATIONAL_TERM, range = null, direction = 0) => {
  if (passiveC === 0) {
    return { snappedActiveC: activeC, m: 1, n: 1, closingPeriod: 0 };
  }

  const targetRatio = activeC / passiveC;
  let maxNumerator = maxTerm;
  let maxDenominator = maxTerm;
  if (range) {
    const lo = Math.abs(range.min);
    const hi = Math.abs(range.max);
    if (Math.abs(targetRatio) < 1) {
      const smallest = Math.min(lo || Infinity, hi || Infinity);
      const reachable = Math.ceil((Math.abs(passiveC) / smallest) * maxTerm);
      maxDenominator = Math.min(MAX_SEARCH_TERM, Math.max(maxTerm, reachable));
    } else {
      const reachable = Math.ceil((Math.max(lo, hi) / Math.abs(passiveC)) * maxTerm);
      maxNumerator = Math.min(MAX_SEARCH_TERM, Math.max(maxTerm, reachable));
    }
  }
  const closing = closingRatio(targetRatio, maxDenominator);
  if (!direction && closing !== null && (!range || Math.abs(closing.M) <= maxNumerator)) {
    return { snappedActiveC: activeC, m: closing.M, n: closing.N,
      closingPeriod: (TWO_PI * closing.N) / passiveC };
  }

  /** @param {number} ratio */
  const accepts = (ratio) => {
    const candidate = passiveC * ratio;
    return (!range || (candidate >= range.min && candidate <= range.max))
      && (!direction || (candidate - activeC) * direction > 1e-10);
  };
  const { M, N } = findBestRationalRatio(targetRatio, maxDenominator, accepts, maxNumerator);

  if (direction && !accepts(M / N)) {
    const own = closing ?? closingRatio(targetRatio, MAX_SEARCH_TERM);
    if (own === null) {
      return { snappedActiveC: activeC, m: M, n: N, closingPeriod: null };
    }
    return { snappedActiveC: activeC, m: own.M, n: own.N,
      closingPeriod: (TWO_PI * own.N) / passiveC };
  }

  const snappedActiveC = passiveC * (M / N);

  const closingPeriod = (TWO_PI * N) / passiveC;

  return { snappedActiveC, m: M, n: N, closingPeriod };
};

/**
 * The traversal length at which a spherical Lissajous curve returns to its t=0
 * start (0, 1, 0), which happens only when m2·domain is an exact multiple of 2π.
 * Mirror of the engine's Comets::closing_domain (effects/Comets.h), including its
 * floor of one cycle.
 * @param {number} m2 - Orbital frequency C₂.
 * @param {number} domain - The authored traversal length.
 * @returns {number} The nearest closing domain, or 0 when m2 is not positive.
 */
export const closingDomain = (m2, domain) => {
  const frequency = Math.fround(m2);
  if (!(frequency > 0)) return 0;
  const period = Math.fround(TWO_PI);
  const turns = Math.fround(Math.fround(frequency * Math.fround(domain)) / period);
  const cycles = Math.max(1, Math.round(turns));
  return Math.fround(Math.fround(period * cycles) / frequency);
};

/**
 * Describes the gap between an authored domain and what the engine traverses.
 * @param {number} c2 - Frequency C₂ (m2).
 * @param {number} domain - The authored domain.
 * @param {number} [tol] - Relative tolerance below which the domain counts as closed.
 * @returns {?string} Warning text, or null when the domain already closes.
 */
export const domainClosureWarning = (c2, domain, tol = 1e-4) => {
  const closed = closingDomain(c2, domain);
  if (closed === 0 || Math.abs(domain - closed) <= tol * closed) return null;
  return `Domain ${domain.toFixed(3)} does not close the curve. Comets snaps it to ` +
    `${closed.toFixed(3)} (2π·${Math.round((c2 * closed) / TWO_PI)}/C₂), so the preview ` +
    `is not the arc it renders; Fishbowl keeps ${domain.toFixed(3)} and jumps from ` +
    `the curve's end to its start each cycle.`;
};

/**
 * Builds the export snippet: a C++ `LissajousParams` aggregate initializer
 * (core/math/spherical.h). Phase A is emitted in radians with no π scaling;
 * C₁/C₂ map to m1/m2.
 * @param {number} c1 - Frequency C₁ (m1).
 * @param {number} c2 - Frequency C₂ (m2).
 * @param {number} a - Phase shift A (radians).
 * @param {number} domain - The curve domain (duration).
 * @returns {string} A `math::LissajousParams{...}` initializer.
 */
export const lissajousCodeString = (c1, c2, a, domain) => {
  const f = formatFloatCpp;

  // Every literal round-trips to the engine float precision.
  const c1Str = f(c1);
  const c2Str = f(c2);
  const aStr = f(a);

  // Emit exact 2π multiples against PI_F to match the engine's source form.
  let domainStr;
  const multiple = domain / TWO_PI;
  const factor = 2 * Math.round(multiple);
  if (factor > 0 && Math.fround(domain) === Math.fround(factor * Math.fround(Math.PI))) {
    domainStr = `${factor} * math::PI_F`;
  } else {
    domainStr = f(domain);
  }

  return `math::LissajousParams{${c1Str}, ${c2Str}, ${aStr}, ${domainStr}}`;
};
