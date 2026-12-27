import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SegmentCompositor } from '../src/segments/segment_compositor.js';

function fixture() {
  const pixels = new Uint16Array(4 * 4 * 3);
  const faults = [];
  const compositor = new SegmentCompositor({
    driver: { W: 4, H: 4 }, refreshPixelView: () => false,
    getMemoryView: () => pixels, aliasGuard: { heal: () => false, reset() {} },
    onFault: (segment, message) => faults.push({ segment, message }),
  });
  const frameFor = count => compositor.segmentBands(count, 4, 4).map((band, index) => ({ ...band,
    pixels: new Uint16Array((band.x1 - band.x0) * (band.y1 - band.y0) * 3).fill(index + 1),
  }));
  return { compositor, pixels, faults, frame: frameFor(2), frameFor };
}

test('composition rejects an invalid later segment before writing any band', () => {
  const { compositor, pixels, faults, frame } = fixture();
  pixels.fill(17);
  frame[1].pixels = new Uint16Array(1);
  assert.equal(compositor.composite(frame, 2, false), 0);
  assert.ok(pixels.every((value) => value === 17));
  assert.equal(faults[0].segment, 1);
  assert.match(faults[0].message, /pixel buffer length/);
});

test('composition identifies a wrong pixel array type at the expected length', () => {
  const { compositor, faults, frame } = fixture();
  frame[1].pixels = new Uint8Array(frame[1].pixels.length);
  assert.equal(compositor.composite(frame, 2, false), 0);
  assert.equal(faults[0].segment, 1);
  assert.match(faults[0].message, /pixel buffer must be Uint16Array/);
});

test('overlay changes reuse the published pixels and layout cache', () => {
  const { compositor, pixels, faults, frame } = fixture();
  const bands = compositor.segmentBands(2, 4, 4);
  assert.equal(compositor.composite(frame, 2, false), 2);
  const plain = pixels.slice();
  assert.equal(compositor.composite(frame, 2, true), 2);
  assert.notDeepEqual(pixels, plain);
  assert.equal(compositor.composite(frame, 2, false), 2);
  assert.deepEqual(pixels, plain);
  assert.equal(compositor.segmentBands(2, 4, 4), bands);
  assert.deepEqual(faults, []);
});

test('the band table is reused until the layout changes', () => {
  const { compositor } = fixture();
  const bands = compositor.segmentBands(2, 4, 4);
  compositor.reset();
  assert.equal(compositor.segmentBands(2, 4, 4), bands);

  const resized = compositor.segmentBands(2, 8, 4);
  assert.notEqual(resized, bands);
  assert.equal(resized[1].x0, 4);
  assert.notEqual(compositor.segmentBands(4, 8, 4), resized);
});

test('the overlay adds and removes row seams when the segment count changes', () => {
  const { compositor, pixels, frame, frameFor } = fixture();
  const offset = (2 * 4 + 1) * 3;
  const pixel = () => [...pixels.subarray(offset, offset + 3)];
  assert.equal(compositor.composite(frame, 2, true), 2);
  assert.deepEqual(pixel(), [1, 1, 1]);
  assert.equal(compositor.composite(frameFor(4), 4, true), 4);
  assert.deepEqual(pixel(), [0, 65535, 65535]);
  assert.equal(compositor.composite(frame, 2, true), 2);
  assert.deepEqual(pixel(), [1, 1, 1]);
});

test('an absent display defers composition without a lifecycle fault', () => {
  const { compositor, faults, frame } = fixture();
  compositor.getMemoryView = () => null;
  assert.equal(compositor.composite(frame, 2, false), -1);
  assert.deepEqual(faults, []);
});
