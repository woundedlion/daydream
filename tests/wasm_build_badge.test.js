import assert from 'node:assert/strict';
import { test } from 'node:test';
import { showWasmBuild } from '../src/shared/wasm_build_badge.js';
import { fakeElement } from './helpers/fake_dom.js';

test('the WASM badge displays the binary hash and build time in UTC', async () => {
  const badge = fakeElement();
  badge.hidden = true;
  const sha256 = '0123456789ab'.padEnd(64, 'c');
  const revision = 'd'.repeat(40);
  await showWasmBuild(badge, async () => ({
    wasmBuild: { sha256, builtAt: '2026-12-18T18:01:42Z', revision },
  }));

  const details = badge.querySelector('.visually-hidden');
  assert.ok(details);
  assert.equal(details.textContent, badge.title);
  assert.equal(badge.textContent, 'WASM 0123456789ab · 2026-12-18 18:01 UTC ' + details.textContent);
  assert.equal(badge.querySelector('time').dateTime, '2026-12-18T18:01:42.000Z');
  assert.match(badge.title, new RegExp(sha256));
  assert.match(badge.title, new RegExp(revision));
  assert.equal(badge.hidden, false);
});

test('an older or missing engine bundle leaves the build label usable', async () => {
  for (const load of [async () => ({}), async () => { throw new Error('Missing bundle'); }]) {
    const badge = fakeElement();
    badge.hidden = true;
    await showWasmBuild(badge, load);
    assert.equal(badge.textContent, 'WASM build info unavailable');
    assert.equal(badge.hidden, false);
  }
});
