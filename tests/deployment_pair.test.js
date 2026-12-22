import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { githubApi, latestSuccessfulPair, pairWasAttempted, recordPair, run, samePair, snapshotPair, validatePair } from '../scripts/deployment-pair.mjs';
import { scratchDir } from './helpers/fixture_repo.js';

const pair = { daydream: 'a'.repeat(40), holosphere: 'b'.repeat(40) };
const repo = 'example/daydream';
const heads = async (path) => ({ sha: path.includes('woundedlion/pov') ? pair.holosphere : pair.daydream });

test('cancelled deployment attempts can retry', async () => {
  const newer = { ...pair, holosphere: 'c'.repeat(40) };
  const attempted = async (conclusion) => pairWasAttempted(async (path) => {
    if (path.includes('/actions/runs/')) return { conclusion };
    if (path.includes('/statuses')) return [{ state: 'pending', log_url: 'https://github.com/example/daydream/actions/runs/42' }];
    return [{ id: 9, payload: newer }];
  }, repo, newer);
  assert.equal(await attempted('cancelled'), false);
  assert.equal(await attempted('failure'), true);
  assert.equal(await attempted(null), true);
  assert.equal(await attempted('success'), true);
});

test('pair selection snapshots trusted master heads and rejects malformed revisions', async () => {
  const paths = [];
  assert.deepEqual(await snapshotPair(async (path) => { paths.push(path); return heads(path); }, repo), pair);
  assert.deepEqual(paths.sort(), ['repos/example/daydream/commits/master', 'repos/woundedlion/pov/commits/master']);
  for (const value of [null, {}, { ...pair, daydream: 'master' }, { ...pair, holosphere: pair.holosphere + '-dirty' }])
    assert.throws(() => validatePair(value), /full commit/);
  assert.equal(samePair(pair, { ...pair }), true);
  assert.equal(samePair(null, pair), false);
  assert.equal(samePair(pair, { ...pair, holosphere: 'c'.repeat(40) }), false);
});

test('reconciliation uses the newest successful pair, paging past incomplete records', async () => {
  assert.equal(await latestSuccessfulPair(async () => [], repo), null);
  const paths = [];
  const previous = await latestSuccessfulPair(async (path) => {
    paths.push(path);
    if (path.includes('statuses')) return path.includes('/101/') ? [{ state: 'success' }] : [];
    if (path.endsWith('page=1')) return Array.from({ length: 100 }, (_, i) => ({ id: i }));
    return [{ id: 101, payload: pair }, { id: 102, payload: { ...pair, holosphere: 'c'.repeat(40) } }];
  }, repo);
  assert.deepEqual(previous, pair);
  assert.ok(paths.some((path) => path.endsWith('page=2')));
  assert.ok(!paths.some((path) => path.includes('/102/')));
});

test('recordPair creates a deployment for both exact commits, then marks it successful', async () => {
  const calls = [];
  await recordPair(async (...args) => { calls.push(args); return { id: 42 }; }, repo, pair, 'https://example/run/1');
  assert.equal(calls[0][1].ref, pair.daydream);
  assert.deepEqual(calls[0][1].payload, pair);
  assert.equal(calls[0][1].auto_merge, false);
  assert.deepEqual(calls[0][1].required_contexts, []);
  assert.equal(calls[1][0], 'repos/example/daydream/deployments/42/statuses');
  assert.equal(calls[1][1].state, 'success');
  assert.equal(calls[1][1].auto_inactive, false);
});

test('attempted pairs suppress scheduled retries independently of success', async () => {
  assert.equal(await pairWasAttempted(async (path) => path.includes('/statuses')
    ? [{state: 'failure'}] : [{id: 42, payload: pair}], repo, pair), true);
  assert.equal(await pairWasAttempted(async () => [{ payload: { ...pair, holosphere: 'c'.repeat(40) } }], repo, pair), false);
  const calls = [];
  await recordPair(async (...args) => { calls.push(args); return { id: 9 }; }, repo, pair, 'run', 'pending');
  assert.equal(calls[1][1].state, 'pending');
});

test('attempted pair discovery pages past a full nonmatching deployment page', async () => {
  const paths = [];
  const other = {...pair, holosphere: 'c'.repeat(40)};
  assert.equal(await pairWasAttempted(async (path) => {
    paths.push(path);
    if (path.includes('/statuses')) return [{state: 'failure'}];
    return path.endsWith('page=1')
      ? Array.from({length: 100}, (_, id) => ({id, payload: other}))
      : [{id: 101, payload: pair}];
  }, repo, pair), true);
  assert.ok(paths.some((path) => path.endsWith('page=2')));
});

for (const event of ['push', 'workflow_dispatch', 'repository_dispatch', 'schedule']) {
  test(`resolve ${event}: a failed pair retries on every event except schedule`, async (t) => {
    const root = scratchDir(t, 'deployment-retry-');
    const env = { GITHUB_REPOSITORY: repo, GITHUB_SHA: pair.daydream,
      GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: join(root, 'outputs'),
      PAIR_FILE: join(root, 'pair.json') };
    await run('resolve', env, async (path) => {
      if (path.includes('statuses')) return [{ state: 'failure' }];
      if (path.includes('deployments')) return [{ id: 42, payload: pair }];
      return heads(path);
    });
    const outputs = Object.fromEntries(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split('\n')
      .map(line => line.split('=')));
    assert.equal(outputs.deploy, String(event !== 'schedule'));
    assert.equal(outputs.daydream, pair.daydream);
    assert.equal(outputs.holosphere, pair.holosphere);
    assert.deepEqual(JSON.parse(readFileSync(env.PAIR_FILE, 'utf8')), pair);
  });
}

test('GitHub API supports public reads, authenticated writes and surfaces HTTP errors', async () => {
  const calls = [];
  const fetcher = async (...args) => { calls.push(args); return { ok: true, json: async () => ({ ok: 1 }) }; };
  assert.deepEqual(await githubApi('', fetcher)('repos/example'), { ok: 1 });
  assert.equal(calls[0][1].headers.Authorization, undefined);
  await githubApi('token', fetcher)('repos/example', { payload: pair });
  assert.equal(calls[1][1].headers.Authorization, 'Bearer token');
  assert.equal(calls[1][1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[1][1].body), { payload: pair });
  await assert.rejects(githubApi('', async () => ({ ok: false, status: 403 }))('denied'), /HTTP 403/);
});

function commandFixture(t) {
  const root = scratchDir(t, 'deployment-pair-');
  const env = {GITHUB_REPOSITORY: repo, GITHUB_SHA: pair.daydream,
    GITHUB_OUTPUT: join(root, 'outputs'), PAIR_FILE: join(root, 'pair.json')};
  const api = async (path) => {
    if (path.includes('statuses')) return [{state: 'success'}];
    if (path.includes('deployments')) return [{id: 42, payload: pair}];
    return heads(path);
  };
  writeFileSync(env.PAIR_FILE, JSON.stringify(pair));
  return {env, api};
}

for (const conclusion of ['cancelled', 'failure']) {
  test(`scheduled resolve reads back the settled ${conclusion} status before deciding to retry`, async (t) => {
    const {env, api} = commandFixture(t);
    let status = { state: 'pending', log_url: `https://github.com/${repo}/actions/runs/42` };
    let readBack = false;
    await run('resolve', {...env, GITHUB_EVENT_NAME: 'schedule'}, async (path, body) => {
      if (path.includes('/actions/runs/')) return { conclusion };
      if (path.includes('/statuses')) {
        if (body) {
          status = body;
          return status;
        }
        readBack = status.state !== 'pending';
        return [status];
      }
      return api(path);
    });
    assert.equal(readBack, true);
    assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), conclusion === 'cancelled' ? /deploy=true/ : /deploy=false/);
  });
}

test('resolve skips deployed pairs, honors force and rejects stale source heads', async (t) => {
  const {env, api} = commandFixture(t);
  await run('resolve', env, api);
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /deploy=false/);
  assert.deepEqual(JSON.parse(readFileSync(env.PAIR_FILE)), pair);
  writeFileSync(env.GITHUB_OUTPUT, '');
  await run('resolve', {...env, GITHUB_EVENT_NAME: 'workflow_dispatch', FORCE_DEPLOY: 'true'}, api);
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /deploy=true/);
  writeFileSync(env.GITHUB_OUTPUT, '');
  await run('resolve', {...env, GITHUB_EVENT_NAME: 'schedule'}, async (path) => {
    if (path.includes('statuses')) return [{state: 'failure'}];
    return api(path);
  });
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /deploy=false/);
  writeFileSync(env.GITHUB_OUTPUT, '');
  await run('resolve', env, async (path) => path.includes('deployments') ? [] : heads(path));
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /deploy=true/);
  writeFileSync(env.GITHUB_OUTPUT, '');
  await run('resolve', {...env, GITHUB_SHA: 'd'.repeat(40)}, async (path) => path.includes('deployments') ? [] : heads(path));
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /deploy=false/);
  writeFileSync(env.GITHUB_OUTPUT, '');
  await run('resolve', {...env, GITHUB_SHA: 'd'.repeat(40),
    GITHUB_EVENT_NAME: 'workflow_dispatch', FORCE_DEPLOY: 'true'}, api);
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /deploy=false/);
  writeFileSync(env.GITHUB_OUTPUT, '');
  await run('resolve', {...env, GITHUB_EVENT_NAME: 'push', FORCE_DEPLOY: 'true'}, api);
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /deploy=false/);
});

test('check accepts the selected pair and rejects either advancing head', async (t) => {
  const {env} = commandFixture(t);
  await run('check', env, heads);
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /current=true/);
  for (const moved of ['daydream', 'holosphere']) {
    writeFileSync(env.GITHUB_OUTPUT, '');
    await run('check', env, async (path) => ({sha: path.includes(moved === 'holosphere' ? 'woundedlion/pov' : repo)
      ? 'c'.repeat(40) : (await heads(path)).sha}));
    assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /current=false/);
  }
});

test('record and attempt publish their success and pending statuses', async (t) => {
  const {env} = commandFixture(t);
  const calls = [];
  await run('record', {...env, GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '5'}, async (...args) => {
    calls.push(args); return {id: 42};
  });
  assert.equal(calls[1][1].log_url, 'https://github.com/example/daydream/actions/runs/5');
  assert.equal(calls[1][1].state, 'success');
  calls.length = 0;
  await run('attempt', {...env, GITHUB_SERVER_URL: 's', GITHUB_RUN_ID: '1'}, async (...args) => {
    calls.push(args); return {id: 42};
  });
  assert.equal(calls[1][1].state, 'pending');
});

test('command arguments reject unknown commands and missing repositories', async (t) => {
  const {env, api} = commandFixture(t);
  await assert.rejects(run('bad', env, api), /Unknown deployment/);
  await assert.rejects(run('resolve', {}, api), /Missing repository/);
});

test('completed pending attempts close their own deployment and terminal attempts avoid run reads', async () => {
  const calls = [];
  const api = async (path, body) => {
    calls.push({ path, body });
    if (body) return {};
    if (path.includes('/actions/runs/')) return { conclusion: 'failure' };
    if (path.includes('/statuses')) return [{ state: 'pending',
      log_url: 'https://github.com/example/daydream/actions/runs/42' }];
    return [{ id: 9, payload: pair }];
  };
  assert.equal(await pairWasAttempted(api, repo, pair), true);
  const writes = calls.filter(call => call.body);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, `repos/${repo}/deployments/9/statuses`);
  assert.equal(writes[0].body.state, 'failure');
  calls.length = 0;
  assert.equal(await pairWasAttempted(async (path) => {
    calls.push({ path });
    if (path.includes('/statuses')) return [{ state: 'failure' }];
    return [{ id: 9, payload: pair }];
  }, repo, pair), true);
  assert.equal(calls.some(call => call.path.includes('/actions/runs/')), false);
});
