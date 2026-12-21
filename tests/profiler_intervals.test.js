/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.document = {getElementById: () => ({textContent: '{}'})};
const {presetIntervals} = await import('../tools/profiler.js');
delete globalThis.document;

test('preset intervals partition the live frames and point to their last peak', () => {
  const boundaries = [[1, 'Lerp'], [5, 'Crumble'], [8, 'Fade'], [9, 'Unreached']];
  const draws = new Map([[2, 2], [3, 8], [4, 8], [5, 21], [6, 2], [7, 20], [8, 30]]);
  const intervals = presetIntervals(boundaries, [...draws.values()], 8);
  assert.deepEqual(intervals.map(({name, start, end}) => [name, start, end]), [
    ['Lerp', 2, 4], ['Crumble', 5, 7], ['Fade', 8, 8],
  ]);
  for (const interval of intervals) {
    const within = [...draws].filter(([frame]) => frame >= interval.start && frame <= interval.end);
    const peak = Math.max(...within.map(([, time]) => time));
    assert.equal(interval.peak, peak);
    assert.equal(interval.frame, within.findLast(([, time]) => time === peak)[0]);
  }
});

test('preset intervals include unmarked opening frames and use nearest-rank p99', () => {
  const trace = [...Array.from({length: 99}, () => 1), 101, 5];
  assert.deepEqual(presetIntervals([[102, 'Fade']], trace, 102), [
    {name: 'Initial', start: 2, end: 101, mean: 2, p99: 1, peak: 101, frame: 101},
    {name: 'Fade', start: 102, end: 102, mean: 5, p99: 5, peak: 5, frame: 102},
  ]);
});
