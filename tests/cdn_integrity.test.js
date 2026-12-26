import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RETRY_WAITS_MS, checkCdnIntegrity } from '../scripts/check-cdn-integrity.mjs';
import { importMapText } from './helpers/site_pages.js';

const bytes = 'export const x = 1;';
const hash = `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
const MODULE = 'https://cdn.jsdelivr.net/npm/test@1.0.0/index.js';
const pageWith = (map) =>
  `<html><head><script type="importmap">${JSON.stringify(map)}</script></head></html>`;
const source = pageWith({ imports: { test: MODULE }, integrity: { [MODULE]: hash } });

const COMMITTED = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
/** Serves a CDN URL from the installed copy of its package. */
const installed = async (url) => new Response(readFileSync(
  new URL(url.replace(/^https:\/\/cdn\.jsdelivr\.net\/npm\/([^@]+)@[\d.]+\//, '../node_modules/$1/'), import.meta.url)));

test('the committed page map verifies against the installed packages', async () => {
  const map = JSON.parse(importMapText(COMMITTED));
  const urls = Object.keys(map.integrity);
  assert.equal(await checkCdnIntegrity(COMMITTED, installed), urls.length);
  for (const url of urls) {
    const wrong = { ...map, integrity: { ...map.integrity, [url]: hash } };
    await assert.rejects(checkCdnIntegrity(pageWith(wrong), installed), /integrity mismatch/, url);
  }
});

test('a directly mapped module without a hash is refused before fetching', async () => {
  const unpinned = 'https://cdn.jsdelivr.net/npm/other@1.0.0/index.js';
  await assert.rejects(checkCdnIntegrity(pageWith({
    imports: { test: MODULE, 'test/addons/': 'https://cdn.jsdelivr.net/npm/test@1.0.0/', other: unpinned },
    integrity: { [MODULE]: hash },
  }), async () => assert.fail('fetched an incomplete map'), async () => {}), /other@1\.0\.0\/index\.js: no integrity hash/);
});

test('a page without exactly one import map is refused', async () => {
  for (const page of ['<html></html>', source + source])
    await assert.rejects(checkCdnIntegrity(page), /Expected one import map/);
});

test('CDN bytes matching the committed integrity value are accepted', async () => {
  assert.equal(await checkCdnIntegrity(source, async () => new Response(bytes)), 1);
});

test('bytes differing from the committed hash are rejected', async () => {
  await assert.rejects(checkCdnIntegrity(source, async () => new Response(`${bytes}\n`)),
    /integrity mismatch/);
});

test('persistent HTTP failures give up after the last attempt on the backoff schedule', async () => {
  let attempts = 0;
  const waits = [];
  await assert.rejects(checkCdnIntegrity(source, async () => {
    attempts++;
    return new Response('', { status: 404 });
  }, async (ms) => { waits.push(ms); }), /HTTP 404/);
  assert.equal(attempts, RETRY_WAITS_MS.length + 1);
  assert.deepEqual(waits, RETRY_WAITS_MS);
});

test('an empty integrity map is refused', async () => {
  await assert.rejects(checkCdnIntegrity(pageWith({})),
    /empty/);
});

test('transient requests retry with bounded backoff', async () => {
  let attempts = 0;
  const waits = [];
  assert.equal(await checkCdnIntegrity(source, async () => {
    attempts++;
    if (attempts === 1) throw new Error('DNS unavailable');
    return new Response(bytes, { status: attempts === 2 ? 503 : 200 });
  }, async (ms) => { waits.push(ms); }), 1);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, RETRY_WAITS_MS.slice(0, 2));
});

test('an integrity mismatch is not retried', async () => {
  let attempts = 0;
  await assert.rejects(checkCdnIntegrity(source, async () => {
    attempts++;
    return new Response('wrong');
  }), /integrity mismatch/);
  assert.equal(attempts, 1);
});


test('unexpected CDN hosts are refused before fetching', async () => {
  let calls = 0;
  await assert.rejects(checkCdnIntegrity(source.replaceAll('cdn.jsdelivr.net', 'evil.example'), async () => {
    calls++;
    return new Response(bytes);
  }), /Unexpected CDN URL/);
  assert.equal(calls, 0);
});
