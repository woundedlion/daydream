// The published set combines site_manifest.txt with verified engine assets:
// every source entry is tracked and present, and every asset the served pages
// reach is covered by an entry.
import { test } from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestEntries, servedPages } from './helpers/site_pages.js';
import { runtimePath } from '../scripts/install-engine-bundle.mjs';
import { verifiedEnginePaths } from '../scripts/stage-site.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'site_manifest.txt';
const PAGES = servedPages();
const sourceOnly = !process.env.ENGINE_BUNDLE_DIR;
const generated = (path) => sourceOnly && runtimePath(path);

const read = (path) => readFileSync(resolve(REPO, path), 'utf8');

/** @returns {Set<string>} Every path git tracks, repo-relative. */
const trackedFiles = () =>
  new Set([
    ...execFileSync('git', ['-C', REPO, 'ls-files'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\n')
      .filter(Boolean),
    ...(process.env.ENGINE_BUNDLE_DIR ? verifiedEnginePaths(REPO, process.env.ENGINE_BUNDLE_DIR) : []),
  ]);

// Specifiers a module resolves through the import map (three, lil-gui and their
// addons) are bare; only these forms name a file in this repo.
const JS_REF = [
  /(?:import|export)\s[^;'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]/g,
  /\bimport\s*['"](\.{1,2}\/[^'"]+)['"]/g,
  /\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g,
  /\bnew\s+(?:URL|Worker)\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]/g,
  // A module may hold a specifier or an asset URL in a constant and pass it to
  // import() or fetch() elsewhere, which the other forms do not see.
  /['"](\.{1,2}\/[^'"]*\.(?:mjs|js|json|wasm))['"]/g,
];
// The lookbehind skips the `/**` inside a quoted path glob.
const JSDOC = /(?<=^|[\s(])\/\*\*[\s\S]*?\*\//g;
// The Emscripten glue locates its binary by plain file name, not by specifier.
const WASM_REF = /['"]([\w.-]+\.wasm)['"]/g;
const HTML_REF = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const CSS_REF = [
  /\burl\(\s*['"]?([^'")]+?)['"]?\s*\)/g,
  /@import\s+['"]([^'"]+)['"]/g,
];
const SCRIPT_BODY = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
const STYLE_BODY = /<style\b[^>]*>([\s\S]*?)<\/style>/g;

/**
 * Repo-relative targets a file references. HTML attributes are document-relative
 * URLs; script bodies and modules use ES specifiers outside JSDoc; style bodies
 * and stylesheets use url() or quoted @import paths.
 * @param {string} path - Repo-relative path of the referencing file.
 * @param {string} [src] - Source text; defaults to the file contents.
 * @returns {{targets: string[], escaping: string[]}} Referenced paths normalized
 *   against the file's directory, and those that normalize outside the repo.
 */
const referencesOf = (path, src = read(path)) => {
  const raw = [];
  const scan = (text, patterns) => {
    for (const re of patterns) for (const match of text.matchAll(re))
      raw.push(match.slice(1).find((value) => value !== undefined));
  };
  const scanModule = (text) => scan(text.replace(JSDOC, ' '), JS_REF);
  if (path.endsWith('.html')) {
    scan(src, [HTML_REF]);
    for (const [, body] of src.matchAll(SCRIPT_BODY)) scanModule(body);
    for (const [, body] of src.matchAll(STYLE_BODY)) scan(body, CSS_REF);
  } else if (path.endsWith('.css')) {
    scan(src, CSS_REF);
  } else {
    scanModule(src);
  }
  scan(src, [WASM_REF]);

  const base = posix.dirname(path);
  const targets = [];
  const escaping = [];
  for (const value of raw) {
    const spec = value.split(/[?#]/)[0];
    // Absolute URLs, protocol-relative hosts, data:/blob: payloads and empty
    // attributes name nothing in the repo.
    if (spec === '' || /^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith('//')) continue;
    const target = posix.normalize(posix.join(base, spec));
    if (spec.startsWith('/') || target.startsWith('..')) escaping.push(`${path} -> ${spec}`);
    else targets.push(target);
  }
  return { targets, escaping };
};

test('asset references include both HTML quote styles and CSS import forms', () => {
  assert.deepEqual(referencesOf('index.html', `
    <a href="/tools/mobius.html"></a><a href="tools/mobius.html"></a>`), {
    targets: ['tools/mobius.html'], escaping: ['index.html -> /tools/mobius.html'],
  });
  assert.deepEqual(referencesOf('tools/example.html', `
    <script src = '../src/example.js'></script><link href="theme.css">
    <style>@import '../styles/fonts.css';</style>`), {
    targets: ['src/example.js', 'tools/theme.css', 'styles/fonts.css'], escaping: [],
  });
  assert.deepEqual(referencesOf('tools/theme.css', `
    @import "base.css" screen; @import 'fonts.css' layer(fonts);
    @import url('layout.css'); .icon { background: url(../favicon.svg); }`).targets.sort(),
  ['favicon.svg', 'tools/base.css', 'tools/fonts.css', 'tools/layout.css']);
});

test('JSDoc type imports are not asset references', () => {
  const { targets } = referencesOf('src/example.js', `
    /** @typedef {import('./types.js').Host} Host */
    /**
     * @param {import('./more_types.js').Host} host
     */
    const globs = ['tools/**/*.js'];
    const load = () => (/** @type {import('./cast.js').Load} */ (import('./lazy.js')));
    export { load } from './real.js'; /* a glob ends here: **/`);
  assert.deepEqual([...new Set(targets)].sort(), ['src/lazy.js', 'src/real.js']);
});

test('every site manifest entry is tracked source or an installed engine asset', () => {
  const entries = manifestEntries();
  assert.ok(entries.length > 0, `${MANIFEST} lists nothing`);
  const lines = read(MANIFEST).split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  assert.deepEqual([...new Set(lines)], lines, `${MANIFEST} repeats an entry`);
  const tracked = trackedFiles();
  const malformed = [];
  const absent = [];
  const untracked = [];
  for (const entry of entries) {
    if (/^[./]|\\|\/$/.test(entry)) malformed.push(entry);
    if (!generated(entry)
        && (!existsSync(resolve(REPO, entry)) || !lstatSync(resolve(REPO, entry)).isFile())) absent.push(entry);
    if (!generated(entry) && !tracked.has(entry))
      untracked.push(entry);
  }
  assert.deepEqual(malformed.slice(0, 5), [],
    `${malformed.length} ${MANIFEST} entries are not repo-relative forward-slashed paths`);
  assert.deepEqual(absent.slice(0, 5), [],
    `${absent.length} ${MANIFEST} entries do not exist`);
  assert.deepEqual(untracked.slice(0, 5), [],
    `${untracked.length} ${MANIFEST} entries git does not track — they would 404 on Pages`);
});

test('the manifest publishes every tracked HTML page', () => {
  const entries = manifestEntries();
  const pages = new Set(entries.filter((file) => file.endsWith('.html')));
  assert.ok(pages.size > 0, `${MANIFEST} publishes no page`);
  const unlisted = [...trackedFiles()].filter(
    (file) => file.endsWith('.html') && !pages.has(file));
  assert.deepEqual(unlisted.slice(0, 5), [],
    `${unlisted.length} served pages are named by no ${MANIFEST} entry, so the ` +
      'CSP and stylesheet cases never see them');
});

test('the app and shader pages declare the browser-smoke readiness overlay', () => {
  for (const page of ['index.html', 'tools/shader.html'])
    assert.match(read(page), /\bid=["']loading-overlay["']/,
      `${page} must declare #loading-overlay for the readiness gate`);
});

/**
 * Reference walk from the served pages over the tracked tree.
 * @returns {{seen: Set<string>, unpublished: string[], dangling: string[],
 *   absent: string[], escaping: string[]}} Every path reached, and the
 *   references that name nothing servable.
 */
const walkFromPages = () => {
  const entries = manifestEntries();

  const tracked = trackedFiles();
  const seen = new Set();
  const queue = [...PAGES];
  const unpublished = [];
  const dangling = [];
  const absent = [];
  const escaping = [];
  while (queue.length > 0) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    if (!entries.includes(path)) unpublished.push(path);
    const refs = referencesOf(path);
    escaping.push(...refs.escaping);
    for (const target of refs.targets) {
      if (generated(target)) {
        if (!entries.includes(target)) unpublished.push(`${path} -> ${target}`);
        seen.add(target);
        continue;
      }
      if (!tracked.has(target)) {
        dangling.push(`${path} -> ${target}`);
        continue;
      }
      if (!existsSync(resolve(REPO, target))) {
        absent.push(`${path} -> ${target}`);
        continue;
      }
      if (!entries.includes(target)) unpublished.push(`${path} -> ${target}`);
      if (/\.(m?js|html|css)$/.test(target)) queue.push(target);
      else seen.add(target);
    }
  }
  return { seen, unpublished, dangling, absent, escaping };
};

/** @type {ReturnType<typeof walkFromPages>|undefined} */
let walked;

/**
 * The reference walk, run once and shared across cases.
 * @returns {ReturnType<typeof walkFromPages>} The shared, read-only result.
 */
const pageWalk = () => (walked ??= walkFromPages());

test('the site manifest covers every asset the served pages reference', () => {
  const { seen, unpublished, dangling, absent, escaping } = pageWalk();
  assert.deepEqual(escaping.slice(0, 5), [],
    `${escaping.length} references normalize outside the repo`);
  assert.deepEqual(absent.slice(0, 5), [],
    `${absent.length} references name a tracked path that does not exist`);
  assert.deepEqual(dangling.slice(0, 5), [],
    `${dangling.length} references git does not track — they would ` +
      '404 on Pages');
  assert.deepEqual(unpublished.slice(0, 5), [],
    `${unpublished.length} served paths ${MANIFEST} does not publish — they ` +
      'would 404 on Pages');
  // A walk that stops at the entry pages proves nothing about the graph.
  assert.ok(seen.size > PAGES.length, 'the reference walk reached no modules');
});

// Entries no served page references, each published for its own sake.
const UNREFERENCED = [
  'README.md',
  ...new Set((existsSync(resolve(REPO, 'README.md')) ? read('README.md') : '')
    .match(/docs\/screenshots\/[\w.-]+\.png/g) ?? []),
];

const PATTERNS = 'generated/shader/patterns';
const CATALOG = `${PATTERNS}/catalog.json`;
const missingCatalog = sourceOnly && !existsSync(resolve(REPO, CATALOG));

/** @returns {Array<[string, string]>} Effect IDs and their repo-relative source paths. */
const promotedPatterns = () =>
  Object.entries(missingCatalog ? {} : JSON.parse(read(CATALOG)).source_documents)
    .map(([id, filename]) => [id, `${PATTERNS}/${filename}`]);

/** @param {string} path - Installed pattern path. */
const standalonePattern = (path) => path.endsWith('.shader.json')
  && path !== `${PATTERNS}/example.shader.json` && JSON.parse(read(path)).effect_id === null;

/** @returns {string[]} Repo-relative documents directly in the pattern directory. */
const patternFiles = () =>
  readdirSync(resolve(REPO, PATTERNS))
    .filter((name) => name.endsWith('.json'))
    .map((name) => `${PATTERNS}/${name}`);

test('the site manifest publishes only reachable assets and declared downloads', () => {
  const entries = manifestEntries();
  const stale = UNREFERENCED.filter((entry) => !generated(entry) && !entries.includes(entry));
  assert.deepEqual(stale, [],
    `the unreferenced allowlist names paths ${MANIFEST} no longer publishes`);

  const { seen } = pageWalk();
  const served = new Set([CATALOG, ...promotedPatterns().map(([, path]) => path)]);
  if (!missingCatalog) {
    for (const path of patternFiles().filter(standalonePattern)) served.add(path);
  }
  const unreached = entries.filter(
    (entry) => !generated(entry) && !UNREFERENCED.includes(entry) && !served.has(entry) && !seen.has(entry));
  assert.deepEqual(unreached.slice(0, 5), [],
    `${unreached.length} ${MANIFEST} entries are neither a served page, ` +
      'reachable from one, nor declared unreferenced — the manifest is the only ' +
      'thing keeping dev tooling off Pages');
});

test('published patterns are catalogued effects or standalone studies',
  { skip: missingCatalog && 'engine catalog is installed separately' }, () => {
  const promoted = promotedPatterns();
  const catalogued = new Set([CATALOG, ...promoted.map(([, path]) => path)]);
  const files = patternFiles();

  assert.deepEqual([...catalogued].filter((path) => !files.includes(path)).sort(), [],
    'Published catalog names documents missing from the pattern directory or engine bundle');
  for (const [id, path] of promoted)
    assert.equal(JSON.parse(read(path)).effect_id, id, path);
  assert.deepEqual(files.filter((path) => !catalogued.has(path) && !standalonePattern(path)).sort(), [],
    'Uncatalogued pattern documents must be standalone studies with a null effect_id');

  const published = manifestEntries().filter((path) => path.startsWith(`${PATTERNS}/`));
  assert.deepEqual(published.sort(), files.sort(), 'The site publishes every installed pattern');
});

test('deploy manifest entries cannot recursively publish untracked files', () => {
  const workflow = read('.github/workflows/deploy.yml');
  assert.match(workflow, /node scripts\/stage-site\.mjs engine-bundle _site deployment-pair\.json/);
  assert.doesNotMatch(workflow, /\bcp\s+-[A-Za-z]*[rRa]|\brsync\b/);
});

test('the license link publishes a text file containing the complete notices', () => {
  assert.match(read('index.html'), /href="LICENSE\.txt"/);
  assert.ok(manifestEntries().includes('LICENSE.txt'));
  assert.equal(read('LICENSE.txt'), read('LICENSE'));
});

test('font provenance matches the published files and documented byte totals', () => {
  const rows = JSON.parse(read('styles/fonts/sources.json'));
  const files = new Map();
  for (const row of rows) {
    const bytes = readFileSync(resolve(REPO, 'styles/fonts', row.file));
    assert.equal(bytes.length, row.bytes, row.file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), row.sha256, row.file);
    const recorded = {bytes: row.bytes, sha256: row.sha256};
    if (files.has(row.file)) assert.deepEqual(files.get(row.file), recorded, row.file);
    else files.set(row.file, recorded);
  }
  const expected = [...files.keys()].sort();
  assert.deepEqual(readdirSync(resolve(REPO, 'styles/fonts')).filter(name => name.endsWith('.woff2')).sort(), expected);
  assert.deepEqual(manifestEntries().filter(path => /^styles\/fonts\/[^/]+\.woff2$/.test(path))
    .map(path => posix.basename(path)).sort(), expected);
  const total = [...files.values()].reduce((sum, row) => sum + row.bytes, 0);
  const latin = [...files.entries()].filter(([file]) => file.endsWith('-latin.woff2'))
    .reduce((sum, [, row]) => sum + row.bytes, 0);
  const notes = read('styles/fonts/README.md');
  assert.match(notes, new RegExp(`fonts total ${total.toLocaleString('en-US')} bytes across ${files.size} files`));
  assert.match(notes, new RegExp(`Latin pair is ${latin.toLocaleString('en-US')} bytes`));
});
