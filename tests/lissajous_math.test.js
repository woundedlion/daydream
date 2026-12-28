import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LISSAJOUS_GOLDENS } from './helpers/lissajous_goldens.js';

import {
  MAX_RATIONAL_TERM,
  findBestRationalRatio,
  snapToRationalRatio,
  lissajous,
  lissajousCodeString,
  closingDomain,
  domainClosureWarning,
} from '../src/workbench/lissajous/lissajous_math.js';

const TWO_PI = 2 * Math.PI;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Brute-forces the smallest absolute error of any fraction M/N with both terms
 * in [1, maxDenominator], so tests can assert the search returns the genuinely
 * closest reachable fraction.
 * @param {number} value - Target real value to approximate.
 * @param {number} maxDenominator - Inclusive upper bound for both M and N.
 * @returns {number} The minimum |value - M/N| over the searched fraction grid.
 */
function closestError(value, maxDenominator) {
  let best = Infinity;
  for (let n = 1; n <= maxDenominator; n++) {
    for (let m = 1; m <= maxDenominator; m++) {
      best = Math.min(best, Math.abs(value - m / n));
    }
  }
  return best;
}

test('findBestRationalRatio: target 0.5 snaps to 1/2', () => {
  const { M, N } = findBestRationalRatio(0.5);
  assert.equal(M, 1);
  assert.equal(N, 2);
});

test('findBestRationalRatio: target ~1.5 snaps to 3/2', () => {
  const { M, N } = findBestRationalRatio(1.5);
  assert.equal(M, 3);
  assert.equal(N, 2);
});

/**
 * Verifies that for an irrational target both terms respect maxDenominator and
 * the returned fraction is the closest reachable approximation (3/1 for PI when
 * capped at 8, since fine fractions like 22/7 are out of reach).
 */
test('findBestRationalRatio: irrational (PI) clamped to maxDenominator returns the closest reachable fraction', () => {
  const maxDenominator = 8;
  const { M, N } = findBestRationalRatio(Math.PI, maxDenominator);
  assert.ok(M >= 1 && M <= maxDenominator, 'M within bound');
  assert.ok(N >= 1 && N <= maxDenominator, 'N within bound');
  const value = M / N;
  const expectedErr = closestError(Math.PI, maxDenominator);
  assert.ok(
    Math.abs(Math.abs(Math.PI - value) - expectedErr) < 1e-12,
    `ratio ${M}/${N} should be the closest reachable to PI`,
  );
  assert.equal(M, 3);
  assert.equal(N, 1);
});

test('findBestRationalRatio: simplest form preferred (0.75 → 3/4 not 6/8)', () => {
  const { M, N } = findBestRationalRatio(0.75);
  assert.equal(M, 3);
  assert.equal(N, 4);
});

test('findBestRationalRatio: value 0 returns 0/1 (stays zero, no snap-up)', () => {
  const { M, N } = findBestRationalRatio(0);
  assert.equal(M, 0);
  assert.equal(N, 1);
});

/**
 * A negative target must snap to the sign-flipped fraction (same magnitude as
 * its positive counterpart), not collapse to the closest positive ratio. The
 * sign rides on the numerator; the denominator stays positive.
 */
test('findBestRationalRatio: negative target snaps to the sign-flipped fraction', () => {
  const neg = findBestRationalRatio(-1.5);
  assert.equal(neg.M, -3);
  assert.equal(neg.N, 2);
  const pos = findBestRationalRatio(1.5);
  assert.equal(Math.abs(neg.M), pos.M);
  assert.equal(neg.N, pos.N);
});

/** A negative non-closing ratio keeps its sign through the rational search. */
test('snapToRationalRatio: negative ratio keeps its sign', () => {
  const { snappedActiveC, m, n } = snapToRationalRatio(-13, 11);
  assert.ok(m < 0 && n >= 1 && n <= MAX_RATIONAL_TERM);
  assert.ok(Math.abs(Math.abs(13 / 11 - Math.abs(m) / n) - closestError(13 / 11, MAX_RATIONAL_TERM))
    < 1e-12, `${m}/${n} is the closest reachable magnitude`);
  assert.ok(snappedActiveC < 0, `expected negative snapped freq, got ${snappedActiveC}`);
  assert.notEqual(snappedActiveC, -13);
  assert.ok(Math.abs(snappedActiveC - (11 * m) / n) < 1e-12);
});

/**
 * Verifies the returned fraction is in lowest terms (gcd(M,N) === 1) across a
 * sweep of targets.
 */
test('findBestRationalRatio: returned ratio is always reduced (gcd(M,N) === 1)', () => {
  const g = (a, b) => (b === 0 ? a : g(b, a % b));
  for (let v = 0.1; v <= 4.0; v += 0.07) {
    const { M, N } = findBestRationalRatio(v);
    assert.equal(g(M, N), 1, `ratio ${M}/${N} for value ${v.toFixed(2)} not reduced`);
  }
});

/**
 * Verifies snapping 6/4 to 3/2 preserves the rational ratio of the active to
 * passive frequency and yields the closing period T = 2π·n / passiveC.
 */
test('snapToRationalRatio: closing period equals 2π·n/passiveC for a known ratio', () => {
  const passiveC = 4;
  const activeC = 6;
  const { m, n, snappedActiveC, closingPeriod } = snapToRationalRatio(activeC, passiveC);
  assert.equal(m, 3);
  assert.equal(n, 2);
  assert.equal(snappedActiveC, 6);
  assert.equal(closingPeriod, TWO_PI / 2);
});

test('snapToRationalRatio: 8/7 closure fits the closed-curve domain', () => {
  const phase = 0.7;
  const { m, n, snappedActiveC, closingPeriod } = snapToRationalRatio(8 / 7, 1);
  assert.equal(m, 8);
  assert.equal(n, 7);
  assert.equal(closingPeriod, 7 * TWO_PI);
  assert.ok(closingPeriod <= MAX_RATIONAL_TERM * TWO_PI);

  // t = 0 is the pole, where sin(m2·t) = 0 drops the axial frequency out of x
  // and z; sample off it so the closure covers both frequencies.
  const t0 = 0.31;
  const start = lissajous(snappedActiveC, 1, phase, t0);
  const end = lissajous(snappedActiveC, 1, phase, t0 + closingPeriod);
  assert.ok(distance(start, end) < 1e-12);
});

test('snapToRationalRatio: 1:1 ratio closes after one full 2π/passiveC period', () => {
  const passiveC = 5;
  const activeC = 5;
  const { m, n, closingPeriod } = snapToRationalRatio(activeC, passiveC);
  assert.equal(m, 1);
  assert.equal(n, 1);
  assert.equal(closingPeriod, TWO_PI / passiveC);
});

/**
 * Verifies a zero passive frequency is guarded: the active frequency passes
 * through unchanged with a trivial 1/1 ratio and a finite zero period.
 */
test('snapToRationalRatio: zero passive frequency yields finite values, not NaN/Infinity', () => {
  const { snappedActiveC, m, n, closingPeriod } = snapToRationalRatio(6, 0);
  assert.equal(snappedActiveC, 6);
  assert.equal(m, 1);
  assert.equal(n, 1);
  assert.equal(closingPeriod, 0);
  assert.ok(Number.isFinite(closingPeriod), 'closing period is finite');
});

/**
 * Verifies a range confines the snap to ratios reachable by the control: the
 * unbounded snap of 100 against 13 overshoots the range.
 */
test('snapToRationalRatio: a range keeps the snapped frequency reachable', () => {
  const passiveC = 13;
  const bare = snapToRationalRatio(100, passiveC);
  assert.ok(bare.snappedActiveC > 100);

  const { m, n, snappedActiveC, closingPeriod } =
    snapToRationalRatio(100, passiveC, MAX_RATIONAL_TERM, { min: 1, max: 100 });
  assert.ok(n >= 1 && n <= MAX_RATIONAL_TERM);
  assert.ok(snappedActiveC > 1 && snappedActiveC <= 100, `${snappedActiveC} is reachable`);
  assert.equal(snappedActiveC, passiveC * (m / n));
  let best = Infinity;
  for (let den = 1; den <= MAX_RATIONAL_TERM; den++) {
    for (let num = 1; passiveC * num / den <= 100; num++) {
      if (passiveC * num / den >= 1) best = Math.min(best, Math.abs(100 / passiveC - num / den));
    }
  }
  assert.ok(Math.abs(Math.abs(100 / passiveC - m / n) - best) < 1e-12,
    `${m}/${n} is the closest ratio inside the range`);
  assert.equal(closingPeriod, (TWO_PI * n) / passiveC);
  assert.ok(closingPeriod <= MAX_RATIONAL_TERM * TWO_PI);
  assert.equal(domainClosureWarning(passiveC, closingPeriod), null);
});

/**
 * Verifies the tool's own Fishbowl default 12/5 survives the closed-curve
 * constraint: the pair already closes, so the frequency and the 2π domain both
 * stay put rather than snapping to a ratio the term cap can express.
 */
test('snapToRationalRatio: an already-closing pair is left alone', () => {
  const { m, n, snappedActiveC, closingPeriod } =
    snapToRationalRatio(12, 5, MAX_RATIONAL_TERM, { min: 1, max: 100 });
  assert.equal(snappedActiveC, 12);
  assert.equal(m, 12);
  assert.equal(n, 5);
  assert.equal(closingPeriod, TWO_PI);
  assert.equal(domainClosureWarning(5, closingPeriod), null);

  // Off the t = 0 pole, where sin(m2·t) = 0 would hide the axial frequency.
  const t0 = 0.29;
  const start = lissajous(snappedActiveC, 5, 0.4, t0);
  const end = lissajous(snappedActiveC, 5, 0.4, t0 + closingPeriod);
  assert.ok(distance(start, end) < 1e-12);
});

/**
 * Verifies a ratio needing more cycles than the denominator cap still snaps:
 * the short circuit only fires for a pair that closes within the budget.
 */
test('snapToRationalRatio: a pair closing past the denominator cap still snaps', () => {
  const { m, n, snappedActiveC } =
    snapToRationalRatio(13, 11, MAX_RATIONAL_TERM, { min: 1, max: 100 });
  assert.ok(n <= MAX_RATIONAL_TERM, `denominator ${n} within the cap`);
  assert.notEqual(snappedActiveC, 13);
  assert.equal(snappedActiveC, 11 * (m / n));
});

/**
 * Verifies a range no ratio can satisfy still returns the closest fraction.
 */
test('snapToRationalRatio: an unsatisfiable range falls back to the closest ratio', () => {
  const result = snapToRationalRatio(4 * Math.PI, 4, 8, { min: -2000, max: -1000 });
  assert.equal(result.snappedActiveC, 4 * (22 / 7));
  assert.equal(result.m, 22);
  assert.equal(result.n, 7);
});

test('lissajous: at t=0 returns the expected point (0, 1, 0)', () => {
  const p = lissajous(12, 5, 0, 0);
  assert.equal(p.x, 0);
  assert.equal(p.y, 1);
  assert.equal(p.z, 0);
  assert.equal(Object.getPrototypeOf(p), Object.prototype);
});

test('lissajous: non-trivial samples match analytic coordinates', () => {
  for (const [[m1, m2, a, t], { x, y, z }] of LISSAJOUS_GOLDENS) {
    const p = lissajous(m1, m2, a, t);
    assert.ok(Math.abs(p.x - x) < 1e-6, `x at (${m1},${m2},${a},${t})`);
    assert.ok(Math.abs(p.y - y) < 1e-6, `y at (${m1},${m2},${a},${t})`);
    assert.ok(Math.abs(p.z - z) < 1e-6, `z at (${m1},${m2},${a},${t})`);
  }
});

test('lissajous: point lies on the unit sphere (R = 1) for several t', () => {
  const m1 = 12, m2 = 5, a = 0.7;
  for (const t of [0, 0.1, 0.5, 1.0, 2.3, Math.PI, 5.5]) {
    const p = lissajous(m1, m2, a, t);
    const r = Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z);
    assert.ok(Math.abs(r - 1) < 1e-12, `|point| ≈ 1 at t=${t}, got ${r}`);
  }
});

/**
 * Verifies the C++ LissajousParams initializer string renders correctly: a 2π
 * domain as a PI_F multiple, a multi-period domain as a larger PI_F multiple
 * with phase in radians, and a non-2π domain as a plain float literal.
 */
test('lissajousCodeString emits a C++ LissajousParams initializer', () => {
  assert.equal(
    lissajousCodeString(12, 5, 0, TWO_PI),
    'math::LissajousParams{12.0f, 5.0f, 0.0f, 2 * math::PI_F}');

  assert.equal(
    lissajousCodeString(3, 2, 1.5708, 2 * TWO_PI),
    'math::LissajousParams{3.0f, 2.0f, 1.5708f, 4 * math::PI_F}');

  assert.equal(
    lissajousCodeString(1.06, 1.06, 0, 5.909),
    'math::LissajousParams{1.06f, 1.06f, 0.0f, 5.909f}');

  // An 8/7 rational lock has no exact short decimal; the frequencies keep full
  // precision so the exported curve still closes.
  assert.equal(
    lissajousCodeString(5 * (8 / 7), 5, 0, 7 * TWO_PI),
    'math::LissajousParams{5.714286f, 5.0f, 0.0f, 43.982297f}');
});

test('lissajous export preserves a snapped domain near a two-pi multiple', () => {
  const domain = closingDomain(12.012, TWO_PI);
  const exported = lissajousCodeString(5.005, 12.012, 0, domain);
  assert.doesNotMatch(exported, /math::PI_F/);
  const literal = exported.match(/, ([\d.]+)f\}$/)[1];
  assert.equal(Math.fround(Number(literal)), Math.fround(domain));
});

/**
 * Verifies closingDomain reproduces Comets::closing_domain: 2π·round(m2·domain/2π)/m2
 * with the cycle count floored at 1, and that the returned domain actually
 * returns the curve to its t=0 start.
 */
test('closingDomain mirrors the engine snap and lands back on the start point', () => {
  assert.equal(closingDomain(1, 2 * TWO_PI), Math.fround(2 * TWO_PI));
  // 1.06 · 5.909 / 2π rounds to one cycle.
  assert.equal(closingDomain(1.06, 5.909), Math.fround(Math.fround(TWO_PI) / Math.fround(1.06)));
  // Under half a cycle floors to 1 rather than freezing the traversal at 0.
  assert.equal(closingDomain(1, 1), Math.fround(TWO_PI));
  assert.equal(closingDomain(0, 3), 0);
  assert.equal(closingDomain(-2, 3), 0);

  const closed = closingDomain(1.06, 5.909);
  // Off the t = 0 pole, where sin(m2·t) = 0 would hide the axial frequency.
  const t0 = 0.37;
  const start = lissajous(1.06, 1.06, 0, t0);
  const end = lissajous(1.06, 1.06, 0, t0 + closed);
  assert.ok(distance(start, end) < 1e-6);
});

test('half-turn settings follow the exported float values', () => {
  const twoPi = Math.fround(TWO_PI);
  assert.equal(closingDomain(1, 3.5 * TWO_PI), Math.fround(3 * twoPi));
  assert.equal(closingDomain(1, 3.5 * TWO_PI + 2e-6), Math.fround(4 * twoPi));
  assert.match(domainClosureWarning(1, 3.5 * TWO_PI), /18\.850 \(2π·3\/C₂\)/);
});

test('closingDomain is idempotent', () => {
  for (const [m2, domain] of [[1.06, 5.909], [4.01, 3.132], [62.16, 0.404], [8.75, 2.872]]) {
    const once = closingDomain(m2, domain);
    assert.ok(Math.abs(closingDomain(m2, once) - once) < 1e-12);
  }
});

/**
 * Verifies the export warning fires exactly when the authored domain differs
 * from the one Comets will traverse.
 */
test('domainClosureWarning flags only domains that do not close', () => {
  // m2 · domain = 5 · 2π, already closed.
  assert.equal(domainClosureWarning(5, TWO_PI), null);
  assert.equal(domainClosureWarning(1.06, TWO_PI / 1.06), null);
  assert.equal(domainClosureWarning(0, 3), null);

  const warning = domainClosureWarning(1.06, 5.909);
  assert.ok(warning, 'authored 5.909 domain does not close at C₂ = 1.06');
  assert.match(warning, /5\.928/);
  assert.match(warning, /Fishbowl keeps 5\.909 and jumps from the curve's end to its start/);
});

test('range-bounded rational lock keeps closing pairs with either frequency active', () => {
  const range = { min: 1, max: 100 };
  for (const slow of [1, 5, 8]) {
    for (const fast of [12, 37, 100]) {
      for (const [active, passive] of [[slow, fast], [fast, slow]]) {
        const { snappedActiveC, closingPeriod } = snapToRationalRatio(active, passive, MAX_RATIONAL_TERM, range);
        assert.equal(snappedActiveC, active);
        assert.ok(closingPeriod > 0 && closingPeriod <= MAX_RATIONAL_TERM * TWO_PI);
        const start = lissajous(slow, fast, 0.4, 0.29);
        const end = lissajous(slow, fast, 0.4, 0.29 + closingPeriod);
        assert.ok(distance(start, end) < 1e-12);
      }
    }
  }
});

test('a slower active frequency can step below 1/8 while respecting the turn limit', () => {
  const range = { min: 1, max: 100 };
  const previous = snapToRationalRatio(1.5, 12, 8, range, -1);
  assert.ok(previous.snappedActiveC >= 1 && previous.snappedActiveC < 1.5);
  assert.ok(previous.m <= 8 && previous.n > 8);
  assert.ok(snapToRationalRatio(11, 13, 8, range).m <= 8);
  assert.equal(snapToRationalRatio(1, 12, 8).snappedActiveC, 1.5);
});

test('directed rational snap advances from an existing closing ratio', () => {
  const range = { min: 0.01, max: 100 };
  const next = snapToRationalRatio(12, 5, 8, range, 1);
  const previous = snapToRationalRatio(12, 5, 8, range, -1);
  assert.ok(Math.abs(next.snappedActiveC - 5 * 17 / 7) < 1e-12);
  assert.ok(Math.abs(previous.snappedActiveC - 5 * 19 / 8) < 1e-12);
  assert.equal(next.n, 7);
  assert.equal(previous.n, 8);
  assert.equal(snapToRationalRatio(12, 5, 8, range).snappedActiveC, 12);
});

test('directed rational snap stays within bounds when no next ratio exists', () => {
  const range = { min: 1, max: 12 };
  const atMax = snapToRationalRatio(12, 5, 8, range, 1);
  const atMin = snapToRationalRatio(1, 5, 8, range, -1);
  assert.equal(atMax.snappedActiveC, 12);
  assert.equal(atMax.closingPeriod, TWO_PI);
  assert.equal(atMin.snappedActiveC, 1);
  assert.equal(atMin.closingPeriod, TWO_PI);
});

test('directed rational snap held at a bound reports its own closing period', () => {
  const held = snapToRationalRatio(1, 12, 8, { min: 1, max: 100 }, -1);
  assert.equal(held.snappedActiveC, 1);
  assert.equal(held.m, 1);
  assert.equal(held.n, 12);
  assert.ok(Math.abs(held.closingPeriod - TWO_PI) < 1e-12);
});

test('directed rational snap held at a bound on a non-closing pair reports no period', () => {
  const held = snapToRationalRatio(Math.SQRT2, 1, 8, { min: 1, max: Math.SQRT2 }, 1);
  assert.equal(held.snappedActiveC, Math.SQRT2);
  assert.equal(held.closingPeriod, null);
});

test('rational snapping reaches the negative end of an asymmetric range', () => {
  assert.equal(snapToRationalRatio(-99.3, 5, 8, {min: -100, max: -1}).snappedActiveC, -695 / 7);
});
