import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  balancedColumnRows,
  sortItems,
  navTargetIndex,
  typeaheadIndex,
  scrollArrowState,
  SCROLL_ARROW_DEADZONE_PX,
} from '../src/ui/sidebar_logic.js';

test('typeahead searches case-insensitive prefixes in display order with wrapping', () => {
  const labels = ['Comets', 'ShapeShifter', 'Snow'];
  assert.equal(typeaheadIndex(labels, 's', 0), 1);
  assert.equal(typeaheadIndex(labels, 'S', 2), 2);
  assert.equal(typeaheadIndex(labels, 'SH', 2), 1);
  assert.equal(typeaheadIndex(labels, 'co', 2), 0);
  assert.equal(typeaheadIndex(labels, 'missing', 0), -1);
  assert.equal(typeaheadIndex(labels, '', 0), -1);
  assert.equal(typeaheadIndex([], 's', 0), -1);
});

const items = () => [
  { name: 'ShapeShifter', size: 3000 },
  { name: 'Comets', size: 1000 },
  { name: 'MobiusGrid', size: 2000 },
];

test('sortItems orders by name ascending and descending', () => {
  assert.deepEqual(sortItems(items(), 'name', 'asc').map(i => i.name),
    ['Comets', 'MobiusGrid', 'ShapeShifter']);
  assert.deepEqual(sortItems(items(), 'name', 'desc').map(i => i.name),
    ['ShapeShifter', 'MobiusGrid', 'Comets']);
});

test('sortItems uses display labels for name order and size ties', () => {
  const zulu = { name: 'a-id', label: 'Zulu', size: 1 };
  const alpha = { name: 'z-id', label: 'Alpha', size: 1 };
  const tied = [zulu, alpha];
  assert.deepEqual(sortItems(tied, 'name', 'asc'), [alpha, zulu]);
  assert.deepEqual(sortItems(tied, 'name', 'desc'), [zulu, alpha]);
  for (const direction of ['asc', 'desc']) {
    assert.deepEqual(sortItems(tied, 'size', direction), [alpha, zulu]);
  }
});

test('sortItems orders by size numerically', () => {
  assert.deepEqual(sortItems(items(), 'size', 'asc').map(i => i.size),
    [1000, 2000, 3000]);
  assert.deepEqual(sortItems(items(), 'size', 'desc').map(i => i.size),
    [3000, 2000, 1000]);
});

test('sortItems breaks equal sizes by ascending name in both directions', () => {
  const tied = [{ name: 'Zulu', size: 1000 }, { name: 'Alpha', size: 1000 }];
  for (const direction of ['asc', 'desc']) {
    assert.deepEqual(sortItems(tied, 'size', direction).map(i => i.name), ['Alpha', 'Zulu']);
  }
});

test('sortItems does not mutate its input', () => {
  const original = items();
  const snapshot = original.map(i => i.name);
  sortItems(original, 'name', 'asc');
  assert.deepEqual(original.map(i => i.name), snapshot);
});

test('balancedColumnRows keeps the column count and fills columns evenly', () => {
  const cap = 8;
  for (const count of [1, 7, 8, 9, 16, 17, 20, 33]) {
    const rows = balancedColumnRows(count, cap);
    const columns = Math.ceil(count / cap);
    assert.ok(rows <= cap, `${count} items stay within the row cap`);
    assert.ok(rows * columns >= count, `${count} items fit ${columns} columns`);
    assert.ok((rows - 1) * columns < count, `${count} items fill every column`);
  }
  assert.equal(balancedColumnRows(cap, cap), cap);
  assert.equal(balancedColumnRows(0, cap), 1);
});

test('balancedColumnRows treats a non-positive row cap as one row per column', () => {
  assert.equal(balancedColumnRows(5, 0), 1);
  assert.equal(balancedColumnRows(5, -3), 1);
});

test('navTargetIndex advances and wraps for Down/Right', () => {
  assert.equal(navTargetIndex(0, 3, 'ArrowDown'), 1);
  assert.equal(navTargetIndex(2, 3, 'ArrowDown'), 0);   // wrap past the end
  assert.equal(navTargetIndex(1, 3, 'ArrowRight'), 2);  // Right == Down
});

test('navTargetIndex retreats and wraps for Up/Left', () => {
  assert.equal(navTargetIndex(2, 3, 'ArrowUp'), 1);
  assert.equal(navTargetIndex(0, 3, 'ArrowUp'), 2);     // wrap before the start
  assert.equal(navTargetIndex(1, 3, 'ArrowLeft'), 0);   // Left == Up
});

test('navTargetIndex from an off-list focus (idx -1) lands on the first option', () => {
  assert.equal(navTargetIndex(-1, 3, 'ArrowDown'), 0);
});

test('navTargetIndex returns -1 for non-navigation keys and empty lists', () => {
  assert.equal(navTargetIndex(0, 3, 'Enter'), -1);
  assert.equal(navTargetIndex(0, 3, ' '), -1);
  assert.equal(navTargetIndex(0, 0, 'ArrowDown'), -1);  // empty list
});

// In a 20-item, 7-row column-flow grid the option to the right of index i sits
// 7 later.
test('navTargetIndex steps a whole column for Left/Right under a stride', () => {
  assert.equal(navTargetIndex(0, 20, 'ArrowRight', 7), 7);
  assert.equal(navTargetIndex(7, 20, 'ArrowLeft', 7), 0);
  // Vertical movement stays one option per press whatever the stride is.
  assert.equal(navTargetIndex(0, 20, 'ArrowDown', 7), 1);
  assert.equal(navTargetIndex(1, 20, 'ArrowUp', 7), 0);
});

test('navTargetIndex wraps Left/Right within the row, not into the next one', () => {
  // Right past the last column returns to the first column of the same row.
  assert.equal(navTargetIndex(14, 20, 'ArrowRight', 7), 0);
  assert.equal(navTargetIndex(19, 20, 'ArrowRight', 7), 5);
  // A full last column wraps too: index len - stride has no column to its right.
  assert.equal(navTargetIndex(3, 6, 'ArrowRight', 3), 0);
  // Left before the first column lands on the row's last populated option; the
  // short trailing column leaves row 5 ending at 19 and row 6 at 13.
  assert.equal(navTargetIndex(5, 20, 'ArrowLeft', 7), 19);
  assert.equal(navTargetIndex(6, 20, 'ArrowLeft', 7), 13);
  // An off-list focus still enters at an end, and a degenerate stride is 1.
  assert.equal(navTargetIndex(-1, 20, 'ArrowRight', 7), 0);
  assert.equal(navTargetIndex(-1, 20, 'ArrowLeft', 7), 19);
  assert.equal(navTargetIndex(1, 3, 'ArrowRight', 0), 2);
});

test('navTargetIndex jumps to the first/last option for Home/End', () => {
  assert.equal(navTargetIndex(2, 5, 'Home'), 0);
  assert.equal(navTargetIndex(2, 5, 'End'), 4);
  assert.equal(navTargetIndex(0, 0, 'Home'), -1);  // empty list
  assert.equal(navTargetIndex(0, 0, 'End'), -1);
});

test('scrollArrowState hides both arrows when content fits', () => {
  assert.deepEqual(scrollArrowState(0, 100, 100), { left: false, right: false });
  assert.deepEqual(scrollArrowState(0, 80, 100), { left: false, right: false });
});

test('scrollArrowState shows the right arrow at the start of an overflow', () => {
  assert.deepEqual(scrollArrowState(0, 300, 100), { left: false, right: true });
});

test('scrollArrowState shows both arrows mid-scroll and only left near the end', () => {
  assert.deepEqual(scrollArrowState(100, 300, 100), { left: true, right: true });
  assert.deepEqual(scrollArrowState(200, 300, 100), { left: true, right: false });
});

test('scrollArrowState caps the deadzone on a large overflow', () => {
  const zone = SCROLL_ARROW_DEADZONE_PX;
  const maxScroll = 200;
  assert.ok(zone > 0 && zone < maxScroll / 2);
  assert.deepEqual(scrollArrowState(zone, 300, 100), { left: false, right: true });
  assert.deepEqual(scrollArrowState(zone + 1, 300, 100), { left: true, right: true });
  assert.deepEqual(scrollArrowState(maxScroll - zone - 1, 300, 100), { left: true, right: true });
  assert.deepEqual(scrollArrowState(maxScroll - zone, 300, 100), { left: true, right: false });
});

test('scrollArrowState surfaces an arrow for a sub-deadzone overflow', () => {
  // maxScroll = 4 shrinks the deadzone to 1.5, so each end still gets an arrow.
  assert.deepEqual(scrollArrowState(0, 104, 100), { left: false, right: true });
  assert.deepEqual(scrollArrowState(4, 104, 100), { left: true, right: false });
});

test('scrollArrowState keeps the left arrow hidden for a sub-pixel overflow', () => {
  // Fractional scrollWidth (browser zoom / fractional DPI) drives maxScroll below
  // 1, where (maxScroll - 1) / 2 is negative and must clamp to a 0 deadzone.
  assert.deepEqual(scrollArrowState(0, 100.5, 100), { left: false, right: true });
  assert.deepEqual(scrollArrowState(0.5, 100.5, 100), { left: true, right: false });
  assert.deepEqual(scrollArrowState(0, 100.25, 100), { left: false, right: true });
});

test('scrollArrowState shows both arrows at the midpoint of a small overflow', () => {
  // maxScroll = 4, scrollLeft = 2 overflows both directions; the deadzone must
  // stay strictly below maxScroll/2 so neither arrow is hidden here.
  assert.deepEqual(scrollArrowState(2, 104, 100), { left: true, right: true });
});
