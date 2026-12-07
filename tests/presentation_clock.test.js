import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawPresentedFrame } from '../src/renderer/presentation_clock.js';

test('a rejected presentation interval prevents drawing', () => {
  const calls = [];
  const engine = {
    setPresentationInterval(t0, t1) { calls.push([t0, t1]); return false; },
    drawFrame() { calls.push('draw'); },
  };

  assert.throws(() => drawPresentedFrame(engine, {t0: 100, t1: 200}),
    /Engine rejected presentation interval/);
  assert.deepEqual(calls, [[100, 200]]);
});

test('an omitted interval or an engine without interval support still draws', () => {
  let frames = 0;
  const drawFrame = () => { frames++; };
  const engine = { drawFrame, setPresentationInterval: () => false };

  drawPresentedFrame(engine, undefined);
  assert.equal(frames, 1);

  drawPresentedFrame({drawFrame}, {t0: 100, t1: 200});
  assert.equal(frames, 2);
});
