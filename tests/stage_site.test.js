import { installConsoleCapture } from './helpers/fake_console.js';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installEngineBundle, RUNTIME_PATHS } from '../scripts/install-engine-bundle.mjs';
import { sitePaths, stageSite } from '../scripts/stage-site.mjs';
import { isolatedGitEnv, scratchDir, writeEngineBundle, writeFileAt } from './helpers/fixture_repo.js';

beforeEach(() => { delete process.env.HOLOSPHERE_BUNDLE_PIN; });

function fixture(t, readme = 'new README.md') {
  const scratch = scratchDir(t, 'stage-site-');
  const root = join(scratch, 'repo');
  const bundle = join(scratch, 'bundle');
  const site = join(scratch, 'site');
  writeFileAt(root, 'src/app/daydream.js', 'export const app = true;\n');
  writeFileAt(root, 'site_manifest.txt', '# source\n\nsrc/app/daydream.js\ngenerated/shader/composed_effect_roster.mjs\ngenerated/shader/patterns/old.shader.json\n');
  writeFileAt(root, 'generated/shader/patterns/old.shader.json', '{}');
  writeFileAt(root, 'generated/holosphere_wasm.sha', 'a'.repeat(40));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env: isolatedGitEnv(), encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('add', '--', 'src/app/daydream.js', 'site_manifest.txt', 'generated/shader/patterns/old.shader.json', 'generated/holosphere_wasm.sha');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
  const pair = { daydream: git('rev-parse', 'HEAD'), holosphere: 'b'.repeat(40) };
  const files = Object.fromEntries([...RUNTIME_PATHS,
    'generated/shader/patterns/new.shader.json', 'docs/screenshots/new.png'].map((path) => [path, 'new ' + path]));
  files['generated/holosphere_wasm.sha'] = pair.holosphere;
  files['README.md'] = readme;
  writeEngineBundle(bundle, files);
  const capture = installConsoleCapture('log');
  try { installEngineBundle(bundle, root); } finally { capture.restore(); }
  assert.equal(capture.messages.length, 1);
  assert.match(capture.messages[0], /^Installed \d+ engine assets/);
  return { root, bundle, site, pair, git, scratch };
}

/** @param {string} base @returns {string[]} Every file under `base`, as sorted forward-slash paths. */
function listing(base) {
  return readdirSync(base, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => relative(base, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
}

const STAGED = ['deployment-pair.json', 'generated/shader/composed_effect_roster.mjs', 'generated/shader/patterns/catalog.json',
  'generated/shader/patterns/new.shader.json', 'src/app/daydream.js'];

test('site staging publishes verified additions, removes stale owned entries and records the actual pair', (t) => {
  const f = fixture(t);
  assert.ok(sitePaths(f.root).includes('generated/shader/patterns/old.shader.json'));
  assert.ok(!sitePaths(f.root, f.bundle).includes('generated/shader/patterns/old.shader.json'));
  stageSite(f.root, f.bundle, f.site, f.pair);
  assert.equal(existsSync(join(f.site, 'generated/shader/patterns/old.shader.json')), false);
  assert.equal(readFileSync(join(f.site, 'generated/shader/patterns/new.shader.json'), 'utf8'), 'new generated/shader/patterns/new.shader.json');
  assert.equal(readFileSync(join(f.site, 'src/app/daydream.js'), 'utf8'), 'export const app = true;\n');
  assert.equal(readFileSync(join(f.site, 'generated/shader/composed_effect_roster.mjs'), 'utf8'),
    'new generated/shader/composed_effect_roster.mjs');
  assert.deepEqual(JSON.parse(readFileSync(join(f.site, 'deployment-pair.json'))), f.pair);
  assert.deepEqual(listing(f.site), STAGED);
  assert.throws(() => stageSite(f.root, null, f.site, f.pair), /verified engine bundle/);
  for (const key of ['daydream', 'holosphere'])
    assert.throws(() => stageSite(f.root, f.bundle, f.site, { ...f.pair, [key]: 'c'.repeat(40) }), /selected sources/);
});

test('site staging publishes a bundled screenshot only when the README references it', (t) => {
  const f = fixture(t, '![shot](docs/screenshots/new.png)\n');
  stageSite(f.root, f.bundle, f.site, f.pair);
  assert.deepEqual(listing(f.site), [...STAGED, 'docs/screenshots/new.png'].sort());
});

test('source-only site paths discover installed patterns without manifest entries', (t) => {
  const f = fixture(t);
  writeFileAt(f.root, 'site_manifest.txt', 'src/app/daydream.js\n');
  writeFileAt(f.root, 'generated/shader/patterns/added.shader.json', '{}');
  const paths = sitePaths(f.root);
  assert.ok(paths.includes('generated/shader/patterns/new.shader.json'));
  assert.ok(paths.includes('generated/shader/patterns/added.shader.json'));
});

test('staging verifies the entire profiler asset beyond the default subprocess buffer', (t) => {
  const f = fixture(t);
  const path = 'tools/profiler.json';
  const data = JSON.stringify({ trace: '0'.repeat(1024 * 1024) });
  writeFileAt(f.root, path, data);
  writeFileAt(f.root, 'site_manifest.txt', path + '\n');
  f.git('add', '--', 'site_manifest.txt', path);
  f.git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'large profiler asset');
  const pair = { ...f.pair, daydream: f.git('rev-parse', 'HEAD') };
  stageSite(f.root, f.bundle, f.site, pair);
  assert.equal(readFileSync(join(f.site, path), 'utf8'), data);
  writeFileAt(f.root, path, data.slice(0, -3) + '1"}');
  assert.throws(() => stageSite(f.root, f.bundle, f.site, pair), /Site source differs/);
});

test('staging refuses modified frontend or manifest bytes', (t) => {
  const f = fixture(t);
  writeFileAt(f.root, 'src/app/daydream.js', 'tampered');
  assert.throws(() => stageSite(f.root, f.bundle, f.site, f.pair), /Site source differs/);
  writeFileAt(f.root, 'site_manifest.txt', 'src/app/daydream.js');
  assert.throws(() => stageSite(f.root, f.bundle, f.site, f.pair), /Site manifest differs/);
});

test('staging refuses modified engine bytes', (t) => {
  const f = fixture(t);
  writeFileAt(f.root, 'generated/holosphere_wasm.js', 'tampered');
  assert.throws(() => stageSite(f.root, f.bundle, f.site, f.pair), /Installed engine asset differs/);
});

test('staging rejects unsafe committed paths and untracked source entries', (t) => {
  const f = fixture(t);
  for (const path of ['../escape.js', '/absolute.js', 'foo//bar.js', 'foo\\bar.js', './daydream.js']) {
    writeFileAt(f.root, 'site_manifest.txt', path + '\n');
    f.git('add', '--', 'site_manifest.txt');
    f.git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'unsafe path');
    assert.throws(() => stageSite(f.root, f.bundle, f.site, { ...f.pair, daydream: f.git('rev-parse', 'HEAD') }), /Invalid site path/);
  }
  writeFileAt(f.root, 'site_manifest.txt', 'private.js\n');
  writeFileAt(f.root, 'private.js', 'private');
  f.git('add', '--', 'site_manifest.txt');
  f.git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'untracked entry');
  assert.throws(() => stageSite(f.root, f.bundle, f.site, { ...f.pair, daydream: f.git('rev-parse', 'HEAD') }), /Site entry is not committed: private\.js/);
});

test('staging rejects symlink directories escaping the selected checkout', (t) => {
  const f = fixture(t);
  const outside = join(f.scratch, 'outside');
  writeFileAt(outside, 'foreign.js', 'foreign');
  symlinkSync(outside, join(f.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileAt(f.root, 'site_manifest.txt', 'linked/foreign.js\n');
  f.git('add', '--', 'site_manifest.txt');
  f.git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'linked entry');
  assert.throws(() => stageSite(f.root, f.bundle, f.site, { ...f.pair, daydream: f.git('rev-parse', 'HEAD') }), /regular repository file/);
});

test('stage CLI uses the verified bundle and pair file', (t) => {
  const f = fixture(t);
  const cli = fileURLToPath(new URL('../scripts/stage-site.mjs', import.meta.url));
  writeFileAt(f.root, 'pair.json', JSON.stringify(f.pair));
  const env = isolatedGitEnv();
  delete env.HOLOSPHERE_BUNDLE_PIN;
  const result = spawnSync(process.execPath, [cli, f.bundle, f.site, 'pair.json'], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(f.site, 'deployment-pair.json'), 'utf8')), f.pair);
  const missing = spawnSync(process.execPath, [cli], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /Usage: stage-site\.mjs bundle destination pair\.json/);
});
