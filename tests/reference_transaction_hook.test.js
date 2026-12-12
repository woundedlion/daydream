// .githooks/reference-transaction guards refs/heads/master, driven as
// `sh <hook> <stage>` with a synthesized transaction on stdin against throwaway
// fixture repos.
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hookUnderTest, isolatedGitEnv } from './helpers/fixture_repo.js';

const {
  hook: HOOK, sh: SH, skip: SKIP, missing: MISSING,
} = hookUnderTest('reference-transaction');
const ZERO = '0'.repeat(40);

describe(
  'reference-transaction hook',
  {skip: SKIP},
  () => {
    let root;
    let repo;
    let virgin;
    let env;
    /** Master sits at mid, with ancestor old, child ahead and sibling side. */
    let old;
    let mid;
    let ahead;
    let side;
    /** Sole commit of the fixture repo that has no master branch. */
    let orphan;

    /**
     * Runs git in a fixture repo with the hermetic environment.
     * @param {string} cwd - Repo to run in.
     * @param {...string} args - git arguments.
     * @returns {string} Trimmed stdout.
     */
    const git = (cwd, ...args) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

    /**
     * Feeds a transaction to the hook.
     * @param {string[]} lines - "old new ref" records, one per ref update.
     * @param {string} [stage] - Transaction stage the hook is invoked for.
     * @param {string} [cwd] - Repo to run in.
     * @returns {{status: number, stderr: string}} Hook exit status and stderr.
     */
    const runHook = (lines, stage = 'prepared', cwd = repo) => {
      assert.ok(SH, MISSING);
      // A file, not a pipe: the hook exits unread for non-prepared stages,
      // and a piped write would race that exit to EPIPE.
      const inputPath = join(root, 'hook-input');
      writeFileSync(inputPath, `${lines.join('\n')}\n`);
      const input = openSync(inputPath, 'r');
      let run;
      try {
        run = spawnSync(SH, [HOOK, stage], {
          cwd,
          env,
          stdio: [input, 'pipe', 'pipe'],
          encoding: 'utf8',
        });
      } finally {
        closeSync(input);
      }
      if (run.error) throw run.error;
      return { status: run.status, stderr: run.stderr };
    };

    const tokenPath = () => join(repo, '.git', 'hs-allow-nonff');
    const logPath = () => join(repo, '.git', 'hs-nonff.log');
    const writeToken = (value) => writeFileSync(tokenPath(), `${value}\n`);
    const readLog = () =>
      existsSync(logPath()) ? readFileSync(logPath(), 'utf8') : '';

    before(() => {
      root = mkdtempSync(join(tmpdir(), 'ref-txn-hook-'));
      env = isolatedGitEnv();

      repo = join(root, 'repo');
      execFileSync('git', ['init', '-q', '-b', 'master', repo], { env });
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'old');
      old = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'mid');
      mid = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'ahead');
      ahead = git(repo, 'rev-parse', 'HEAD');
      side = git(repo, 'commit-tree', git(repo, 'rev-parse', `${mid}^{tree}`), '-p', old, '-m', 'side');
      git(repo, 'update-ref', 'refs/heads/master', mid);
      git(repo, 'branch', 'fix/7', old);
      git(repo, 'branch', 'master-backup', old);

      virgin = join(root, 'virgin');
      execFileSync('git', ['init', '-q', '-b', 'main', virgin], { env });
      git(virgin, 'commit', '-q', '--allow-empty', '-m', 'only');
      orphan = git(virgin, 'rev-parse', 'HEAD');
    });

    beforeEach(() => {
      rmSync(tokenPath(), { force: true });
      rmSync(logPath(), { force: true });
      rmSync(join(repo, '.git', 'packed-refs'), { force: true });
      rmSync(join(repo, '.git', 'packed-refs.lock'), { force: true });
    });

    after(() => {
      rmSync(root, { recursive: true, force: true });
    });

    test('malformed records fail closed and append an audit entry', () => {
      const result = runHook([`${mid} refs/heads/master`]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /malformed reference transaction/);
      assert.match(readLog(), /REFUSED malformed reference transaction/);
    });

    test('refuses deletion of master', () => {
      const { status, stderr } = runHook([`${mid} ${ZERO} refs/heads/master`]);
      assert.equal(status, 1);
      assert.match(stderr, /REFUSED deletion of master/);
      assert.match(readLog(), new RegExp(`REFUSED deletion master ${mid}`));
    });

    test('allows pruning a master already preserved in packed refs', () => {
      writeFileSync(join(repo, '.git', 'packed-refs'), `${mid} refs/heads/master\n`);
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 0);
      assert.equal(readLog(), '');
    });

    test('refuses deletion while packed refs are locked or do not preserve master', () => {
      writeFileSync(join(repo, '.git', 'packed-refs'), `${mid} refs/heads/master\n`);
      writeFileSync(join(repo, '.git', 'packed-refs.lock'), '');
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
      rmSync(join(repo, '.git', 'packed-refs.lock'));
      writeFileSync(join(repo, '.git', 'packed-refs'), `${old} refs/heads/master\n`);
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
    });

    test('a refused deletion leaves the authorization token unconsumed', () => {
      writeToken('deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
      assert.ok(existsSync(tokenPath()));
    });

    test('the zero OID does not authorize a deletion', () => {
      writeToken(ZERO);
      const { status } = runHook([`${mid} ${ZERO} refs/heads/master`]);
      assert.equal(status, 1);
    });

    test('the doomed OID authorizes the deletion and is consumed', () => {
      writeToken(mid);
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 0);
      assert.match(readLog(), new RegExp(`OVERRIDE deletion master ${mid}`));
      assert.equal(existsSync(tokenPath()), false);
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
    });

    test('refuses an override when the token cannot be removed', () => {
      writeToken('ANY');
      const result = spawnSync(SH, ['-c', 'rm() { return 1; }; . "$0"', HOOK, 'prepared'], {
        cwd: repo, env, input: `${mid} ${ZERO} refs/heads/master\n`, encoding: 'utf8',
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Cannot remove/);
      assert.ok(existsSync(tokenPath()));
      assert.match(readLog(), /REFUSED deletion master/);
      assert.doesNotMatch(readLog(), /OVERRIDE/);
    });

    test('ANY authorizes a deletion', () => {
      writeToken('ANY');
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 0);
      assert.equal(existsSync(tokenPath()), false);
    });

    test('a lowercase any does not authorize a deletion', () => {
      writeToken('any');
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
    });

    test('refuses a rewind of master', () => {
      const { status, stderr } = runHook([`${ZERO} ${old} refs/heads/master`]);
      assert.equal(status, 1);
      assert.match(stderr, /REFUSED non-fast-forward update of master/);
      assert.match(readLog(), new RegExp(`REFUSED rewind master ${mid} -> ${old}`));
    });

    test('refuses a divergent update of master', () => {
      const { status, stderr } = runHook([`${ZERO} ${side} refs/heads/master`]);
      assert.equal(status, 1);
      assert.match(stderr, /REFUSED non-fast-forward update of master/);
      assert.match(readLog(), new RegExp(`REFUSED rewind master ${mid} -> ${side}`));
    });

    test('refusals from git -C name an absolute token path', () => {
      const result = spawnSync('git', ['-C', repo, '-c', `core.hooksPath=${dirname(HOOK)}`,
        'update-ref', 'refs/heads/master', old], {cwd: root, env, encoding: 'utf8'});
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.replaceAll('\\', '/').includes(
        `git rev-parse ${old} > "${tokenPath().replaceAll('\\', '/')}"`));
      assert.equal(git(repo, 'rev-parse', 'refs/heads/master'), mid);
    });

    test('real git packs master successfully and refuses its packed deletion', () => {
      const packedRepo = join(root, 'packed-master');
      execFileSync('git', ['init', '-q', '-b', 'master', packedRepo], {env});
      git(packedRepo, 'commit', '-q', '--allow-empty', '-m', 'packed fixture');
      const sha = git(packedRepo, 'rev-parse', 'refs/heads/master');
      const args = ['-C', packedRepo, '-c', `core.hooksPath=${dirname(HOOK)}`];
      const packed = spawnSync('git', [...args, 'pack-refs', '--all', '--prune'], {env, encoding: 'utf8'});
      assert.equal(packed.status, 0, packed.stderr);
      assert.equal(existsSync(join(packedRepo, '.git', 'refs', 'heads', 'master')), false);
      const deletion = spawnSync('git', [...args, 'update-ref', '-d', 'refs/heads/master'], {env, encoding: 'utf8'});
      assert.notEqual(deletion.status, 0);
      assert.match(deletion.stderr, /REFUSED deletion of master/);
      assert.equal(git(packedRepo, 'rev-parse', 'refs/heads/master'), sha);
    });

    test('the target OID authorizes a rewind and is consumed', () => {
      writeToken(old);
      assert.equal(runHook([`${ZERO} ${old} refs/heads/master`]).status, 0);
      assert.match(readLog(), new RegExp(`OVERRIDE rewind master ${mid} -> ${old}`));
      assert.equal(existsSync(tokenPath()), false);
    });

    test('a linked worktree consumes the common-directory override token', () => {
      const linked = join(root, 'linked');
      execFileSync('git', ['worktree', 'add', '--detach', linked, mid],
        { cwd: repo, env, encoding: 'utf8', stdio: 'pipe' });
      writeToken(old);
      assert.equal(runHook([`${mid} ${old} refs/heads/master`], 'prepared', linked).status, 0);
      assert.equal(existsSync(tokenPath()), false);
      assert.match(readLog(), new RegExp(`OVERRIDE rewind master ${mid} -> ${old}`));
    });

    test('a token prefix of the target authorizes', () => {
      writeToken(old.slice(0, 10));
      assert.equal(runHook([`${ZERO} ${old} refs/heads/master`]).status, 0);
    });

    test('a token shorter than seven characters never authorizes', () => {
      writeToken(old.slice(0, 6));
      assert.equal(runHook([`${ZERO} ${old} refs/heads/master`]).status, 1);
      writeToken(mid.slice(0, 6));
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
    });

    test('an empty token file never authorizes', () => {
      writeFileSync(tokenPath(), '\n');
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
    });

    test('a token for another commit does not authorize', () => {
      writeToken(ahead);
      assert.equal(runHook([`${ZERO} ${old} refs/heads/master`]).status, 1);
      assert.equal(runHook([`${mid} ${ZERO} refs/heads/master`]).status, 1);
    });

    test('allows a fast-forward and logs nothing', () => {
      assert.equal(runHook([`${ZERO} ${ahead} refs/heads/master`]).status, 0);
      assert.equal(readLog(), '');
    });

    test('requires the canonical master spelling even for a fast-forward', () => {
      writeToken('ANY');
      for (const ref of ['refs/heads/MASTER', 'Refs/Heads/Master']) {
        const { status, stderr } = runHook([`${mid} ${ahead} ${ref}`]);
        assert.equal(status, 1);
        assert.match(stderr, /REFUSED non-canonical master ref/);
        assert.ok(readLog().includes(`REFUSED non-canonical master ref ${ref}`));
      }
      assert.ok(existsSync(tokenPath()));
    });

    test('allows creation of master', () => {
      const { status } = runHook(
        [`${ZERO} ${orphan} refs/heads/master`],
        'prepared',
        virgin,
      );
      assert.equal(status, 0);
    });

    test('ignores every ref other than master', () => {
      const updates = [
        `${old} ${ZERO} refs/heads/fix/7`,
        `${mid} ${ZERO} refs/heads/master-backup`,
        `${mid} ${old} refs/heads/feature`,
        `${mid} ${ZERO} refs/remotes/origin/master`,
      ];
      for (const update of updates) assert.equal(runHook([update]).status, 0);
      assert.equal(readLog(), '');
    });

    test('governs only the prepared stage', () => {
      for (const stage of ['committed', 'aborted', '']) {
        const { status } = runHook([`${mid} ${ZERO} refs/heads/master`], stage);
        assert.equal(status, 0);
      }
      assert.equal(readLog(), '');
    });

    test('refuses a batch that deletes master alongside other refs', () => {
      const { status } = runHook([
        `${old} ${ZERO} refs/heads/fix/7`,
        `${mid} ${ZERO} refs/heads/master`,
      ]);
      assert.equal(status, 1);
    });
  },
);
