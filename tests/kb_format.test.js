import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatKiB } from '../src/shared/kb_format.js';

test('formatKiB: divides bytes by 1024', () => {
  assert.equal(formatKiB(1024), '1.0');
  assert.equal(formatKiB(2560), '2.5');
  assert.equal(formatKiB(0), '0.0');
});

test('formatKiB: defaults to one fractional digit', () => {
  assert.equal(formatKiB(1536), '1.5');
  assert.equal(formatKiB(1536, 0), '2');
  assert.equal(formatKiB(1536, 2), '1.50');
});

test('formatKiB: rounds at the requested width', () => {
  assert.equal(formatKiB(1800, 0), '2');
  assert.equal(formatKiB(100), '0.1');
});
