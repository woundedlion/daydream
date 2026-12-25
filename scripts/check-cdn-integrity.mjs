import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Waits before each retry of a failed CDN fetch, in milliseconds. */
export const RETRY_WAITS_MS = Object.freeze([5_000, 15_000, 45_000]);

/**
 * Reads a page's static import map.
 * @param {string} html - Page source.
 * @returns {{imports?: Object<string, string>, integrity?: Object<string, string>}} The parsed map.
 * @throws {Error} When the page does not carry exactly one import map.
 */
function pageImportMap(html) {
  const maps = [...html.matchAll(/<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/g)];
  if (maps.length !== 1) throw new Error(`Expected one import map in the page, found ${maps.length}`);
  return JSON.parse(maps[0][1]);
}

/**
 * Downloads one module, retrying failures on the `RETRY_WAITS_MS` schedule.
 * @param {string} url - Module URL.
 * @param {typeof fetch} fetchModule - Fetches one module.
 * @param {(ms: number) => Promise<unknown>} wait - Waits before a retry.
 * @returns {Promise<Buffer>} The module's bytes.
 * @throws {unknown} The last attempt's failure.
 */
async function fetchModuleBytes(url, fetchModule, wait) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetchModule(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === RETRY_WAITS_MS.length) throw error;
      await wait(RETRY_WAITS_MS[attempt]);
    }
  }
}

/**
 * Checks the bytes the CDN serves against a page's import-map integrity hashes.
 * @param {string} html - Page source.
 * @param {typeof fetch} [fetchModule] - Fetches one module.
 * @param {(ms: number) => Promise<unknown>} [wait] - Waits before a retry.
 * @returns {Promise<number>} Modules verified.
 * @throws {Error} When a module has no hash, cannot be fetched or does not match.
 */
export async function checkCdnIntegrity(html, fetchModule = fetch, wait = delay) {
  const { imports = {}, integrity = {} } = pageImportMap(html);
  const entries = Object.entries(integrity);
  if (entries.length === 0) throw new Error('CDN integrity map is empty');
  // A prefix mapping resolves to many modules, so it has no hash of its own.
  for (const url of Object.values(imports)) {
    if (!url.endsWith('/') && !integrity[url]) throw new Error(`${url}: no integrity hash`);
  }
  for (const [url, expected] of entries) {
    if (!url.startsWith('https://cdn.jsdelivr.net/npm/'))
      throw new Error(`Unexpected CDN URL: ${url}`);
    const bytes = await fetchModuleBytes(url, fetchModule, wait);
    const actual = `sha384-${createHash('sha384')
      .update(bytes).digest('base64')}`;
    if (actual !== expected) throw new Error(`${url}: integrity mismatch`);
  }
  return entries.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  console.log(`CDN integrity: ${await checkCdnIntegrity(html)} modules verified`);
}
