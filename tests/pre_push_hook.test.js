import { ENGINE_CONTRACT_PATHS } from '../scripts/install-engine-bundle.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hookUnderTest, isolatedGitEnv, scratchDir } from './helpers/fixture_repo.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const { hook: HOOK, sh: SH, skip: SKIP, missing: MISSING_SH } = hookUnderTest('pre-push');

const IMPORTMAP_NPM_STEP = `if [ "$2" = importmap ]; then
  [ "$#" = 5 ] && [ "$4" = --pages-root ] || exit 87
  printf 'page\\n' > "$5/index.html"
  printf 'page\\n' > "$5/tools/shader.html"
fi
`;
const SNAPSHOT_NPM_STEPS = IMPORTMAP_NPM_STEP
  + 'if [ "$2" = generate:tailwind ]; then for last; do :; done; cp tools/tailwind.css "$last"; fi\n';
const MKTEMP = 'if [ "$1" = -d ]; then echo ./pages.probe; else echo ./generated.probe; fi';

/** @param {string} root @param {string} name @param {string} body @returns {void} */
function writeTool(root, name, body) {
  const path = join(root, 'bin', name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** @param {string} sha @param {string} [ref] @param {string} [remote] @returns {string} Pre-push input. */
function newBranchRecord(sha, ref = 'refs/heads/master', remote = ref) {
  return `${ref} ${sha} ${remote} ${'0'.repeat(40)}\n`;
}

/** @param {string} root @returns {string} Shell path to the tool log. */
function callLog(root) {
  return join(root, 'tool-calls').replace(/\\/g, '/');
}

/** @param {string} root @param {string} [prefix] @returns {void} */
function writeNodePassthrough(root, prefix = '') {
  writeTool(root, 'node', `${prefix}exec '${process.execPath.replace(/\\/g, '/')}' "$@"`);
}

/** @param {string} root @returns {string} Log path for the npm stub. */
function writeInstallingNpm(root) {
  const calls = callLog(root);
  writeTool(root, 'npm', `printf '%s\\n' "npm $*" >> '${calls}'
if [ "$1" = ci ]; then
  mkdir node_modules || exit 1
  echo snapshot > node_modules/.package-lock.json
fi
` + SNAPSHOT_NPM_STEPS);
  return calls;
}

/** @param {string} root @param {NodeJS.ProcessEnv} env @param {string} input @returns {Object} Spawn result. */
function runSnapshotHook(root, env, input) {
  assert.ok(SH, MISSING_SH);
  const bin = posixPath(join(root, 'bin'));
  return spawnSync(SH, ['-c', `PATH="${bin}:$PATH"; export PATH; . "$0"`, HOOK], {
    cwd: root, env, encoding: 'utf8', input,
  });
}

/**
 * Runs the hook with PATH pointing at a directory of stand-in tools, so a
 * refusal further down the hook than the first missing tool still executes.
 * PATH is set inside the shell: in the spawn environment it would also stop
 * the shell itself from being resolved.
 * @param {string} root - Working directory the hook runs in.
 * @param {Object<string, string>} tools - Stand-in name to shell body.
 * @param {string} [input] - Text fed to hook stdin (pre-push ref records).
 *   Omitted, the hook checks the working tree as a push snapshot.
 * @returns {Object} The spawnSync result.
 */
function runWithTools(root, tools, input) {
  assert.ok(SH, MISSING_SH);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries({ mkdir: 'exit 0', ...tools }))
    writeTool(root, name, body);
  const env = isolatedGitEnv();
  delete env.NODE_TEST_CONTEXT;
  delete env.DAYDREAM_PUSH_SNAPSHOT;
  if (input === undefined) env.DAYDREAM_PUSH_SNAPSHOT = '1';
  // MSYS reads PATH as POSIX, so a drive letter would split on its colon.
  const posixBin = posixPath(bin);
  return spawnSync(SH, ['-c', `PATH="${posixBin}"; export PATH; . "$0"`, HOOK], {
    cwd: root,
    env,
    encoding: 'utf8',
    input: input ?? '',
  });
}

/** @param {string} path @returns {string} MSYS-compatible path. */
function posixPath(path) {
  return path.replace(/\\/g, '/')
    .replace(/^([A-Za-z]):/, (all, drive) => `/${drive.toLowerCase()}`);
}

/**
 * Create the committed snapshot checked by the push hook.
 * @param {import('node:test').TestContext} t - Case owning the fixture.
 * @param {{marker?: boolean, suiteFailure?: boolean, stalePage?: string, lockfile?: string}} [options] - Snapshot contents.
 * @returns {{root: string, env: NodeJS.ProcessEnv, git: (...args: string[]) => string, sha: string}} Fixture state.
 */
function snapshotFixture(t, { marker = false, suiteFailure = false, stalePage, lockfile = '{}' } = {}) {
  const root = scratchDir(t, 'pre-push-hook-');
  const env = isolatedGitEnv();
  delete env.NODE_TEST_CONTEXT;
  for (const directory of ['.githooks', 'tests', 'node_modules', 'bin', 'tools', 'scripts', 'generated'])
    mkdirSync(join(root, directory));
  writeFileSync(join(root, '.githooks/pre-push'), readFileSync(HOOK));
  for (const script of ['copy-engine-contracts.mjs', 'install-engine-bundle.mjs'])
    writeFileSync(join(root, 'scripts', script), readFileSync(resolve(HERE, '../scripts', script)));
  for (const path of ENGINE_CONTRACT_PATHS)
    writeFileSync(join(root, path), 'installed-contract');
  writeFileSync(join(root, '.gitignore'), [...ENGINE_CONTRACT_PATHS].join('\n'));

  writeFileSync(join(root, 'node_modules/.package-lock.json'), '{}');
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'package-lock.json'), lockfile);
  writeFileSync(join(root, 'tools/tailwind.css'), 'css\n');
  for (const page of ['index.html', 'tools/shader.html'])
    writeFileSync(join(root, page), page === stalePage ? 'stale-page\n' : 'page\n');
  if (marker) writeFileSync(join(root, 'marker'), 'committed\n');
  for (const name of ['ci_workflow', 'deployment_pair', 'stage_site'])
    writeFileSync(join(root, `tests/${name}.test.js`),
      suiteFailure && name === 'ci_workflow' ? 'throw new Error("fixture suite failed");' : '');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' });
  git('init', '-q');
  git('add', '.githooks/pre-push', 'scripts', '.gitignore', 'tests', 'package.json', 'package-lock.json',
    'index.html', 'tools/shader.html', 'tools/tailwind.css', ...(marker ? ['marker'] : []));
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
  return { root, env, git, sha: git('rev-parse', 'HEAD').trim() };
}

test('pre-push runs the source checks successfully',
  { skip: SKIP }, (t) => {
    const root = withInstalledModules(t);
    const run = runWithTools(root, {
      node: 'exit 0',
      npm: 'exit 0',
      git: 'exit 0',
      mktemp: MKTEMP,
      rm: 'exit 0',
    });

    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  });

test('pre-push refuses a stale working-tree import map', { skip: SKIP }, (t) => {
  const root = withInstalledModules(t);
  writeFileSync(join(root, 'index.html'), 'stale\n');
  const git = spawnSync(SH, ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(git, 'git must resolve inside the shell');
  const run = runWithTools(root, {
    node: 'exit 0',
    npm: IMPORTMAP_NPM_STEP,
    git: `exec "${git}" "$@"`,
    mktemp: MKTEMP,
    rm: 'exit 0',
  });
  assert.notEqual(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /index\.html import map or CSP is stale/);
});

test('pre-push refuses stale Tailwind styles', { skip: SKIP }, (t) => {
  const root = withInstalledModules(t);
  const run = runWithTools(root, {
    node: 'exit 0',
    npm: 'exit 0',
    git: 'for arg; do if [ "$arg" = tools/tailwind.css ]; then exit 1; fi; done',
    mktemp: MKTEMP,
    rm: 'exit 0',
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /tools\/tailwind\.css is stale/);
});

test('pre-push refuses a failing source workflow suite',
  { skip: SKIP }, (t) => {
    const root = withInstalledModules(t);
    const run = runWithTools(root, {
      node: 'echo unit-suite-failed >&2; exit 7',
      npm: 'exit 0',
      git: 'exit 0',
      mktemp: MKTEMP,
      rm: 'exit 0',
    });
    assert.notEqual(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stderr, /unit-suite-failed/);
  });

for (const step of ['lint', 'typecheck', 'importmap', 'generate:tailwind']) {
  test(`pre-push stops when ${step} fails`, { skip: SKIP }, (t) => {
    const root = withInstalledModules(t);
    const run = runWithTools(root, {
      node: 'echo unexpected-unit-suite >&2; exit 0',
      npm: `if [ "$2" = ${step} ]; then echo ${step}-failed >&2; exit 7; fi`,
      git: 'exit 0',
      mktemp: MKTEMP,
      rm: 'exit 0',
    });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, new RegExp(`${step}-failed`));
    assert.doesNotMatch(run.stderr, /unexpected-unit-suite/);
  });
}

test('pre-push refuses import-map generation that writes no pages', { skip: SKIP }, (t) => {
  const root = withInstalledModules(t);
  const run = runWithTools(root, {
    node: 'echo unexpected-unit-suite >&2; exit 0',
    npm: 'exit 0',
    git: 'exit 0',
    mktemp: 'if [ "$1" = -d ]; then echo ./pages.empty; else echo ./generated.probe; fi',
    rm: 'exit 0',
  });
  assert.notEqual(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /produced no index\.html/);
  assert.doesNotMatch(run.stderr, /unexpected-unit-suite/);
});

for (const failure of ['none', 'lint', 'suite']) {
  test(`pre-push checks the committed snapshot and propagates ${failure} failures`, { skip: SKIP }, (t) => {
    const { root, env, sha } = snapshotFixture(t, { marker: true, suiteFailure: failure === 'suite' });
    const calls = callLog(root);
    writeNodePassthrough(root, `printf '%s\\n' "node $*" >> '${calls}'\n`);

    writeTool(root, 'npm', `printf '%s\\n' "npm $*" >> '${calls}'\n` + '[ "$(cat marker)" = committed ] || exit 23\n'
      + (failure === 'lint' ? '[ "$2" = lint ] && exit 31\n' : '')
      + 'if [ "$2" = typecheck ]; then [ "$(cat generated/engine_contract.mjs)" = installed-contract ] || exit 29; fi\n'
      + SNAPSHOT_NPM_STEPS);

    writeFileSync(join(root, 'marker'), 'working-tree-only\n');

    const result = runSnapshotHook(root, env, newBranchRecord(sha));
    if (failure === 'none') assert.equal(result.status, 0, result.stdout + result.stderr);
    else assert.notEqual(result.status, 0, result.stdout + result.stderr);
    const logged = readFileSync(calls, 'utf8');
    for (const command of failure === 'lint' ? ['npm run lint'] : ['npm run lint', 'npm run typecheck', 'npm run importmap', 'npm run generate:tailwind', 'node --test'])
      assert.ok(logged.includes(command), command);
    assert.equal(readFileSync(join(root, 'marker'), 'utf8'), 'working-tree-only\n');
    assert.equal(readFileSync(join(root, 'node_modules/.package-lock.json'), 'utf8'), '{}');
  });

}

test('pre-push leaves the source branch attached when Git exports GIT_DIR', { skip: SKIP }, (t) => {
  const { root, env, git, sha } = snapshotFixture(t);
  const branch = git('symbolic-ref', 'HEAD');
  writeInstallingNpm(root);

  const result = runSnapshotHook(root, { ...env, GIT_DIR: join(root, '.git') }, newBranchRecord(sha));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git('symbolic-ref', 'HEAD'), branch);
});

for (const manifest of ['package.json', 'package-lock.json']) {
  test(`pre-push installs snapshot dependencies when ${manifest} differs`, { skip: SKIP }, (t) => {
    const { root, env, sha } = snapshotFixture(t);
    writeFileSync(join(root, manifest), '{"name":"local"}');
    const calls = writeInstallingNpm(root);

    const result = runSnapshotHook(root, env, newBranchRecord(sha));
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(readFileSync(calls, 'utf8'), /^npm ci --ignore-scripts$/m);
    assert.equal(readFileSync(join(root, 'node_modules/.package-lock.json'), 'utf8'), '{}');
  });
}

for (const [state, version] of [['reuses current', '2.0.0'], ['replaces stale', '1.0.0']]) {
  test(`pre-push ${state} installed packages`, { skip: SKIP }, (t) => {
    const lockfile = JSON.stringify({ packages: {
      '': { name: 'fixture' },
      'node_modules/linter': { version: '2.0.0' },
      'node_modules/other-platform': { version: '1.0.0', optional: true },
    } });
    const { root, env, sha } = snapshotFixture(t, { lockfile });
    const installed = JSON.stringify({ packages: { 'node_modules/linter': { version } } });
    writeFileSync(join(root, 'node_modules/.package-lock.json'), installed);
    const calls = writeInstallingNpm(root);

    const result = runSnapshotHook(root, env, newBranchRecord(sha));
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(/^npm ci --ignore-scripts$/m.test(readFileSync(calls, 'utf8')), version === '1.0.0');
    assert.equal(readFileSync(join(root, 'node_modules/.package-lock.json'), 'utf8'), installed);
  });
}

test('pre-push installs snapshot dependencies when a required package is missing', { skip: SKIP }, (t) => {
  const linter = { 'node_modules/linter': { version: '2.0.0' } };
  const { root, env, sha } = snapshotFixture(t, { lockfile: JSON.stringify({ packages: {
    '': { name: 'fixture' }, ...linter, 'node_modules/parser': { version: '1.0.0' },
  } }) });
  writeFileSync(join(root, 'node_modules/.package-lock.json'), JSON.stringify({ packages: linter }));
  const calls = writeInstallingNpm(root);

  const result = runSnapshotHook(root, env, newBranchRecord(sha));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(readFileSync(calls, 'utf8'), /^npm ci --ignore-scripts$/m);
});

test('pre-push validates the pushed commit when it differs from HEAD', { skip: SKIP }, (t) => {
  const { root, env, git, sha } = snapshotFixture(t, { marker: true });
  const marker = join(root, 'marker');
  writeFileSync(marker, 'head-only\n');
  git('add', 'marker');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'advance HEAD');
  writeFileSync(marker, 'working-tree-only\n');
  writeNodePassthrough(root);
  const calls = callLog(root);
  writeTool(root, 'npm', `printf '%s\\n' "npm $* $(cat marker)" >> '${calls}'\n`
    + '[ "$(cat marker)" = committed ] || exit 23\n' + SNAPSHOT_NPM_STEPS);

  const result = runSnapshotHook(root, env, newBranchRecord(sha, 'refs/heads/feature', 'refs/heads/master'));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(readFileSync(calls, 'utf8'), /^npm run lint committed$/m);
  assert.equal(readFileSync(marker, 'utf8'), 'working-tree-only\n');
});

test('pre-push checks both live tips even when npm ci reads stdin', { skip: SKIP }, (t) => {
  const { root, env, git, sha } = snapshotFixture(t, { marker: true });
  writeFileSync(join(root, 'marker'), 'bad\n');
  git('add', 'marker');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'bad second tip');
  const second = git('rev-parse', 'HEAD').trim();
  writeFileSync(join(root, 'package-lock.json'), '{"name":"local"}');
  writeTool(root, 'npm', `if [ "$1" = ci ]; then
  cat >/dev/null
  mkdir node_modules || exit 1
  echo snapshot > node_modules/.package-lock.json
  echo "install $(cat marker)"
elif [ "$2" = lint ]; then
  echo "lint $(cat marker)"
  [ "$(cat marker)" = committed ] || exit 23
fi
` + SNAPSHOT_NPM_STEPS);

  const result = runSnapshotHook(root, env,
    newBranchRecord(sha, 'refs/heads/first') + newBranchRecord(second, 'refs/heads/second'));
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /install committed.*lint committed.*lint bad/s);
});

test('pre-push checks nothing when no ref is pushed', { skip: SKIP }, (t) => {
  const root = withInstalledModules(t);
  const refuse = 'echo unexpected-check >&2; exit 1';
  const run = runWithTools(root, { git: 'exit 0', node: refuse, npm: refuse }, '');
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stderr, /unexpected-check/);
});

test('pre-push allows deletions without Node or installed modules', { skip: SKIP }, (t) => {
  const root = scratchDir(t, 'pre-push-hook-');
  const result = runWithTools(root, { git: 'exit 0' },
    `(delete) ${'0'.repeat(40)} refs/heads/feature ${'a'.repeat(40)}\n`);
  assert.equal(result.status, 0, result.stderr);
});

test('pre-push requires installed modules for a live tip after a deletion', { skip: SKIP }, (t) => {
  const root = scratchDir(t, 'pre-push-hook-');
  const zero = '0'.repeat(40);
  const sha = 'a'.repeat(40);
  const result = runWithTools(root, { git: 'exit 0', node: 'exit 1', npm: 'exit 1' },
    `(delete) ${zero} refs/heads/feature ${sha}\n` + newBranchRecord(sha, 'refs/heads/main'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /node_modules is missing/);
});

test('pre-push skips validation for branch deletions', { skip: SKIP }, (t) => {
  const { root, env, sha } = snapshotFixture(t);
  const calls = callLog(root);
  for (const tool of ['node', 'npm']) writeTool(root, tool, `touch '${calls}'\nexit 1`);

  const result = runSnapshotHook(root, env, `(delete) ${'0'.repeat(40)} refs/heads/feature ${sha}\n`);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(existsSync(calls), false);
});

for (const page of ['index.html', 'tools/shader.html']) {
  test(`pre-push refuses a committed stale import map in ${page}`, { skip: SKIP }, (t) => {
    const { root, env, sha } = snapshotFixture(t, { stalePage: page });
    writeNodePassthrough(root);
    writeTool(root, 'npm', SNAPSHOT_NPM_STEPS);
    const result = runSnapshotHook(root, env, newBranchRecord(sha));
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stderr.includes(`${page} import map or CSP is stale`), result.stderr);
    assert.equal(readFileSync(join(root, page), 'utf8'), 'stale-page\n');
  });
}

function withInstalledModules(t) {
  const root = scratchDir(t, 'pre-push-hook-');
  for (const directory of ['node_modules', 'pages.probe/tools'])
    mkdirSync(join(root, directory), {recursive: true});
  writeFileSync(join(root, 'pages.probe/index.html'), 'page\n');
  writeFileSync(join(root, 'node_modules/.package-lock.json'), '{}\n');
  return root;
}
