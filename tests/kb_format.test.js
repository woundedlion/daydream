import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatKB } from '../src/shared/kb_format.js';

test('formatKB: divides bytes by 1024', () => {
  assert.equal(formatKB(1024), '1.0');
  assert.equal(formatKB(2560), '2.5');
  assert.equal(formatKB(0), '0.0');
});

test('formatKB: defaults to one fractional digit', () => {
  assert.equal(formatKB(1536), '1.5');
  assert.equal(formatKB(1536, 0), '2');
  assert.equal(formatKB(1536, 2), '1.50');
});

test('formatKB: rounds at the requested width', () => {
  assert.equal(formatKB(1800, 0), '2');
  assert.equal(formatKB(100), '0.1');
});
