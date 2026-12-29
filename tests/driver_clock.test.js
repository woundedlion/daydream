// Daydream.advanceFrameClock advances at most one frame per call. The ordinary
// clock clamps the backlog and consumes one interval; POV fidelity drops overdue
// whole intervals and keeps the sweep phase.
import {PresentationClock} from '../src/renderer/presentation_clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Daydream } from '../src/renderer/driver.js';

const FRAME_INTERVAL = 1 / Daydream.FPS;
const MAX_BACKLOG = Daydream.MAX_FRAME_BACKLOG_SECONDS;

/** Minimal `this` for advanceFrameClock and stepSimulation: an update-counting
 *  timer plus the fields they read. */
function fixture({ delta, paused = false, timeAccumulator = 0, povFidelity = false }) {
  const ctx = {
    clock: {
      update: () => { ctx.updateCalls++; },
      getDelta: () => delta,
    },
    paused,
    presentation: new PresentationClock(),
    povFidelity,
    timeAccumulator,
    frameInterval: FRAME_INTERVAL,
    win: {performance},
    stepFrames: 0,
    pixels: null,
    dotMesh: null,
    updateStats() {},
    updateCalls: 0,
  };
  return ctx;
}
const advance = (ctx, frameDelta) => Daydream.prototype.advanceFrameClock.call(ctx, frameDelta);
const step = (ctx) => Daydream.prototype.stepSimulation.call(ctx, {drawFrame() {}});

test('paused clock neither advances nor accrues backlog, and keeps its partial interval', () => {
  const ctx = fixture({ delta: 1, paused: true, timeAccumulator: FRAME_INTERVAL / 2 });
  assert.equal(advance(ctx), false, 'a paused clock advanced a frame');
  assert.equal(ctx.timeAccumulator, FRAME_INTERVAL / 2,
    'a paused clock accrued backlog or dropped its partial interval');
  assert.equal(ctx.updateCalls, 1, 'the timer was not updated exactly once');
});

test('presentation resumes one frame after the last interval before a pause', () => {
  const ctx = fixture({ delta: FRAME_INTERVAL });
  assert.equal(advance(ctx), true);
  step(ctx);
  const previous = ctx.presentation.interval;

  ctx.paused = true;
  assert.equal(advance(ctx, 10), false);
  ctx.paused = false;
  assert.equal(advance(ctx), true);
  step(ctx);

  assert.deepEqual(ctx.presentation.interval,
    { t0: previous.t1, t1: Math.round(2 * FRAME_INTERVAL * 1e6) });
});

test('sub-interval elapsed accrues but does not advance', () => {
  const ctx = fixture({ delta: FRAME_INTERVAL / 2 });
  assert.equal(advance(ctx), false, 'a sub-interval elapsed advanced a frame');
  assert.ok(Math.abs(ctx.timeAccumulator - FRAME_INTERVAL / 2) < 1e-9,
    'the sub-interval elapsed was not accrued');
});

test('a full interval advances one frame and keeps the remainder', () => {
  const ctx = fixture({ delta: FRAME_INTERVAL + 0.01 });
  assert.equal(advance(ctx), true, 'a full interval did not advance a frame');
  assert.ok(Math.abs(ctx.timeAccumulator - 0.01) < 1e-9,
    'the remainder past one interval was not kept');
});

test('a supplied viewport delta replaces the timer reading', () => {
  const ctx = fixture({ delta: FRAME_INTERVAL * 1.5 });
  assert.equal(advance(ctx, FRAME_INTERVAL * 0.75), false);
  assert.equal(ctx.timeAccumulator, FRAME_INTERVAL * 0.75);
  assert.equal(ctx.updateCalls, 1, 'the timer was not updated exactly once');

  ctx.clock.getDelta = () => 0;
  assert.equal(advance(ctx, FRAME_INTERVAL * 0.5), true);
  assert.ok(Math.abs(ctx.timeAccumulator - FRAME_INTERVAL * 0.25) < 1e-9);
  assert.equal(ctx.updateCalls, 2);

  ctx.clock.getDelta = () => FRAME_INTERVAL;
  assert.equal(advance(ctx, 0), false, 'a zero delta is a supplied delta');
});

test('a long stall advances at most one frame and drops the excess backlog', () => {
  const ctx = fixture({ delta: 10 });
  assert.equal(advance(ctx), true, 'a long stall did not advance a frame');
  assert.ok(Math.abs(ctx.timeAccumulator - (MAX_BACKLOG - FRAME_INTERVAL)) < 1e-9,
    'the backlog was not clamped to the cap');
});

test('POV fidelity retains fractional sweep time after repeated overdue frames', () => {
  const ctx = fixture({ delta: FRAME_INTERVAL * 2.25, povFidelity: true });
  for (const phase of [0.25, 0.5, 0.75, 0, 0.25]) {
    assert.equal(advance(ctx), true);
    assert.equal(ctx.timeAccumulator, FRAME_INTERVAL * phase);
  }
});

test('POV fidelity preserves the phase of a stall beyond the ordinary backlog cap', () => {
  const ctx = fixture({ delta: MAX_BACKLOG + FRAME_INTERVAL * 2.25, povFidelity: true });
  assert.equal(advance(ctx), true);
  assert.equal(ctx.timeAccumulator, FRAME_INTERVAL * 0.25);
});

test('POV fidelity retains partial intervals while running and paused', () => {
  const ctx = fixture({ delta: FRAME_INTERVAL * 0.25, povFidelity: true });
  assert.equal(advance(ctx), false);
  assert.equal(ctx.timeAccumulator, FRAME_INTERVAL * 0.25);
  ctx.paused = true;
  assert.equal(advance(ctx), false);
  assert.equal(ctx.timeAccumulator, FRAME_INTERVAL * 0.25);
});

test('a skipped sweep retains its presentation time and paused steps use simulation time', () => {
  const ctx = fixture({delta: 1});
  assert.equal(advance(ctx), true);
  step(ctx);
  assert.equal(ctx.presentation.interval.t1, 1_000_000);
  const last = ctx.presentation.interval;
  ctx.paused = true;
  assert.equal(advance(ctx), false);
  assert.equal(ctx.presentation.interval, last);
  ctx.stepFrames = 1;
  step(ctx);
  assert.deepEqual(ctx.presentation.interval,
    {t0: 1_000_000, t1: Math.round(1_000_000 * (1 + FRAME_INTERVAL))});
  ctx.presentation.reset();
  assert.deepEqual(ctx.presentation.interval, {t0: 0, t1: 0});
});

test('simulation steps after a hitch present distinct contiguous intervals', () => {
  const frameUs = (frame) => Math.round(frame * FRAME_INTERVAL * 1e6);
  const ctx = fixture({delta: FRAME_INTERVAL * 2.08});
  assert.equal(advance(ctx), true);
  step(ctx);
  assert.deepEqual(ctx.presentation.interval, {t0: frameUs(1), t1: frameUs(2)});

  ctx.clock.getDelta = () => FRAME_INTERVAL * 0.256;
  assert.equal(advance(ctx), true);
  step(ctx);
  assert.deepEqual(ctx.presentation.interval, {t0: frameUs(2), t1: frameUs(3)});
});

test('captured frames keep the simulation cadence across a wall-clock stall', () => {
  const ctx = fixture({delta: 4});
  ctx.recorder = {isRecording: true};
  for (let frame = 1; frame <= Daydream.FPS; frame++) {
    assert.equal(advance(ctx), true);
    step(ctx);
    assert.equal(ctx.presentation.interval.t1, Math.round(frame * 1_000_000 / Daydream.FPS));
  }
});

test('an effect starts after the old timer backlog and partial sweep', () => {
  const ctx = fixture({delta: 1, timeAccumulator: 0.75});
  let resets = 0;
  ctx.clock.reset = () => { resets++; };
  ctx.presentation.accumulate(1);
  ctx.presentation.present(ctx.frameInterval, false);
  Daydream.prototype.resetPresentationTime.call(ctx);
  assert.equal(resets, 1);
  assert.equal(ctx.timeAccumulator, 0);
  assert.deepEqual(ctx.presentation.interval, {t0: 0, t1: 0});
});
