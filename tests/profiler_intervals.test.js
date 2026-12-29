/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.document = {getElementById: () => ({textContent: '{}'})};
const {hottestWindow, presetIntervals, profileRevision, scopeTree} = await import('../tools/profiler.js');
delete globalThis.document;

test('instrumented captures can match either revision of a reused sweep', () => {
  const run = {capture_source: 'abc', build_source: 'def'};
  for (const source of ['abc', 'def']) {
    assert.match(profileRevision(source, run), /^Same source/);
    assert.match(profileRevision(source + '-dirty', run), /uncommitted changes/);
  }
  assert.match(profileRevision('xyz', run), /^Different revision/);
  assert.match(profileRevision('abc', {capture_source: 'abc'}), /^Same source/);
});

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

test('every scope nests under the nearest earlier row with a smaller indent', () => {
  // A deeper opening row, siblings, skipped indent levels and repeated names.
  const rows = [2, 0, 1, 1, 3, 3, 2, 1, 0, 2, 1].map((indent, i) =>
    [indent, `scope${i % 4}`, 100 - i, i + 1, i % 3 ? '' : 'mixed', i * 0.5]);
  const before = structuredClone(rows);
  const parents = new Map();
  const visit = (nodes, parent) => {
    for (const node of nodes) {
      const row = rows.findIndex(([, , cycles]) => cycles === node.cycles);
      assert.ok(!parents.has(row), `row ${row} appears twice`);
      parents.set(row, parent);
      const {indent, name, cycles, calls, tags, us} = node;
      assert.deepEqual([indent, name, cycles, calls, tags, us], rows[row]);
      visit(node.children, row);
    }
  };
  visit(scopeTree(rows), -1);
  assert.equal(parents.size, rows.length);
  for (const [i, [indent]] of rows.entries())
    assert.equal(parents.get(i), rows.slice(0, i).findLastIndex(([other]) => other < indent), `row ${i}`);
  assert.deepEqual(rows, before);
  assert.deepEqual(scopeTree([]), []);
});

test('the hottest window has the highest peak among those starting after frame 1', () => {
  const windows = [[1, [90, 95]], [9, [3, 40, 5]], [17, [70, 2]], [25, [8, 60]], [33, [70]]]
    .map(([start, times]) => ({start, times, wall: false, rows: []}));
  for (const order of [windows, windows.toReversed(), windows.slice(0, 2)]) {
    const chosen = order[hottestWindow(order)];
    assert.ok(chosen.start > 1);
    for (const win of order)
      if (win.start > 1) assert.ok(Math.max(...chosen.times) >= Math.max(...win.times));
  }
  assert.equal(hottestWindow(windows.slice(0, 1)), -1);
  assert.equal(hottestWindow([]), -1);
});
