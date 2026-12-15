// createSwitchCoordinator, the effect/resolution switch transaction, against a
// real AppState and fake apply/URL/GUI collaborators.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/app/state.js';
import { ApplyResult, createSwitchCoordinator } from '../src/effects/effect_sequencing.js';

// An effect GUI record in the shape snapshotEffectControlState() reads: one
// writable "Speed" control plus the pause toggle. Every per-parameter write goes
// into the shared `writes` log, which is what a replay is visible as.
function makeEffectRecord(name, speed, paused, writes = []) {
  const state = { Speed: speed, paused };
  return {
    name,
    state,
    pause: {
      animationState: { pause: paused },
      controller: { setValue: (v) => { state.paused = v; } },
    },
    writableParamNames: ['Speed'],
    controllerByName: new Map([['Speed', {
      getValue: () => state.Speed,
      setValue: (v) => { writes.push([name, 'Speed', v]); state.Speed = v; },
    }]]),
  };
}

/**
 * Build a coordinator over fake collaborators.
 * @param {Object} [options]
 * @param {Set<string>} [options.rejectEffects] - Effects applyEffect() rejects.
 * @param {Set<string>} [options.rejectResolutions] - Resolutions applyResolution() rejects.
 * @param {Object<string, string>} [options.offListCorrection] - Effect correction per resolution.
 * @param {Error} [options.throwOnEffect] - Thrown by applyEffect() for any effect.
 * @param {() => boolean} [options.moduleDead] - Reads whether that throw trapped
 *   the engine module.
 * @param {Set<string>} [options.fullConfigEffects] - Effects the panel persists
 *   and restores whole through the full-config snapshot API.
 * @param {boolean} [options.refuseChainRestore] - The apply layer refuses the snapshot.
 */
function makeApp({
  rejectEffects = new Set(),
  rejectResolutions = new Set(),
  offListCorrection = {},
  throwOnEffect = null,
  moduleDead = () => false,
  fullConfigEffects = new Set(),
  refuseChainRestore = false,
} = {}) {
  const appState = new AppState({ effect: 'Alpha', resolution: 'Lo' });
  const app = {
    appState,
    // What the engine/GUI layer actually holds, as distinct from appState.
    applied: { effect: 'Alpha', resolution: 'Lo' },
    url: '/?effect=Alpha',
    control: { resolution: 'Lo' },
    chainRestores: [],
    paramWrites: [],
    calls: [],
    errors: [],
    notices: [],
    fatals: [],
    urlSyncs: [],
    restoredUrls: [],
    rollbackApplyUrls: [],
  };
  app.activeEffect = makeEffectRecord('Alpha', 0.5, false, app.paramWrites);

  const applyEffect = ({preserveParams = false, chainSnapshot} = {}) => {
    const effect = appState.get('effect');
    if (app.switches.isRestoring()) app.rollbackApplyUrls.push(app.url);
    else app.url = `/?effect=${effect}`;
    app.calls.push({
      fn: 'applyEffect', effect, preserveParams,
      restoring: app.switches.isRestoring(),
    });
    if (throwOnEffect && !app.switches.isRestoring()) throw throwOnEffect;
    if (rejectEffects.has(effect)) return ApplyResult.REJECTED;
    app.applied.effect = effect;
    app.activeEffect = makeEffectRecord(effect, 0, false, app.paramWrites);
    if (chainSnapshot) {
      app.chainRestores.push({snapshot: chainSnapshot, effect});
      if (refuseChainRestore) return ApplyResult.REJECTED;
      app.activeEffect.state.Speed = chainSnapshot.chain;
    }
    return ApplyResult.APPLIED;
  };

  const applyResolution = ({ preserveParams = false, chainSnapshot, presetIndex } = {}) => {
    const resolution = appState.get('resolution');
    if (app.switches.isRestoring()) app.rollbackApplyUrls.push(app.url);
    else app.url = `/?resolution=${resolution}`;
    app.calls.push({
      fn: 'applyResolution', resolution, preserveParams, presetIndex,
      restoring: app.switches.isRestoring(),
    });
    if (offListCorrection[resolution])
      app.switches.mute(() => appState.set('effect', offListCorrection[resolution]));
    if (rejectResolutions.has(resolution)) return ApplyResult.REJECTED;
    app.applied.resolution = resolution;
    return applyEffect({preserveParams, chainSnapshot});
  };

  app.switches = createSwitchCoordinator({
    appState,
    getActiveEffect: () => app.activeEffect,
    getPresetIndex: () => 2,
    applyEffect,
    applyResolution,
    currentUrl: () => app.url,
    restoreUrl: (url) => { app.restoredUrls.push(url); app.url = url; },
    showResolution: (resolution) => { app.control.resolution = resolution; },
    syncResolutionUrl: () => app.urlSyncs.push(appState.get('resolution')),
    logError: (message, error) => app.errors.push({ message, error }),
    showNotice: (message) => app.notices.push(message),
    showFatal: (message) => app.fatals.push(message),
    moduleDead,
    // Reads the effect the engine has loaded, not the one appState was just
    // written to: the snapshot is taken before the apply, so it must describe
    // the outgoing effect.
    usesChainSnapshot: () => fullConfigEffects.has(app.applied.effect),
    getChainSnapshot: () => ({ chain: app.activeEffect.state.Speed }),
  });
  return app;
}

const applyCalls = (app, fn) => app.calls.filter((c) => c.fn === fn);

test('an accepted effect switch applies it and reports nothing', () => {
  const app = makeApp();

  app.appState.set('effect', 'Beta');

  assert.equal(app.applied.effect, 'Beta');
  assert.equal(app.appState.get('effect'), 'Beta');
  assert.deepEqual(applyCalls(app, 'applyEffect').map((c) => c.preserveParams), [false]);
  assert.deepEqual(app.errors, []);
  assert.deepEqual(app.notices, [null]);
  assert.deepEqual(app.fatals, []);
});

test('a rejected effect switch restores state, URL, and control values', () => {
  const app = makeApp({ rejectEffects: new Set(['Beta']) });
  app.activeEffect.state.Speed = 0.9;
  const urlBefore = app.url;

  app.appState.set('effect', 'Beta');

  assert.equal(app.appState.get('effect'), 'Alpha');
  assert.equal(app.applied.effect, 'Alpha');
  assert.equal(app.url, urlBefore);
  assert.deepEqual(app.restoredUrls, [urlBefore]);
  assert.deepEqual(app.rollbackApplyUrls, [urlBefore]);
  // The rollback rebuilt the GUI at engine defaults, then replayed the snapshot.
  assert.equal(app.activeEffect.state.Speed, 0.9);
  assert.deepEqual(app.notices,
    ['Effect change was rejected. The previous value was restored.']);
  assert.deepEqual(app.fatals, []);
});

test('a rejected switch off a full-config effect restores it without a replay', () => {
  const app = makeApp({
    rejectEffects: new Set(['Beta']),
    fullConfigEffects: new Set(['Alpha']),
  });
  app.activeEffect.state.Speed = 0.9;

  app.appState.set('effect', 'Beta');

  assert.equal(app.applied.effect, 'Alpha');
  assert.equal(app.activeEffect.state.Speed, 0.9,
    'the rollback rebuild restored the whole config');
  assert.deepEqual(app.chainRestores, [{ snapshot: { chain: 0.9 }, effect: 'Alpha' }],
    'the coordinator supplies the captured snapshot to the outgoing effect apply');
  assert.deepEqual(app.paramWrites, [],
    'a per-parameter replay on top of the atomic restore drives the effect '
    + 'through combinations the bridge refuses, splitting requestedValue from '
    + 'acceptedValue');
});

test('a rejected resolution restores the captured chain snapshot without parameter replay', async () => {
  const app = makeApp({rejectResolutions: new Set(['Hi']), fullConfigEffects: new Set(['Alpha'])});
  app.activeEffect.state.Speed = 0.9;
  app.appState.set('resolution', 'Hi');
  await Promise.resolve();
  assert.deepEqual(app.chainRestores, [{snapshot: {chain: 0.9}, effect: 'Alpha'}]);
  assert.deepEqual(app.paramWrites, []);
  assert.deepEqual(app.fatals, []);
});

test('a rejected switch off a per-parameter effect still replays its values', () => {
  const app = makeApp({ rejectEffects: new Set(['Beta']) });
  app.activeEffect.state.Speed = 0.9;

  app.appState.set('effect', 'Beta');

  assert.deepEqual(app.paramWrites, [['Alpha', 'Speed', 0.9]],
    'the rebuild comes up at engine defaults, so the snapshot is the only way back');
});

test('a rejected effect switch re-applies with preserveParams and stays muted', () => {
  const app = makeApp({ rejectEffects: new Set(['Beta']) });

  app.appState.set('effect', 'Beta');

  const calls = applyCalls(app, 'applyEffect');
  // Exactly two: the rejected apply, then the rollback apply. A third would mean
  // the rollback's appState.set() re-entered the subscription.
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], {
    fn: 'applyEffect', effect: 'Beta', preserveParams: false, restoring: false });
  assert.deepEqual(calls[1], {
    fn: 'applyEffect', effect: 'Alpha', preserveParams: true, restoring: true });
  assert.equal(app.switches.isRestoring(), false);
});

test('a rejected switch alone is shown but not fatal', () => {
  const app = makeApp({ rejectEffects: new Set(['Beta']) });

  app.appState.set('effect', 'Beta');

  assert.deepEqual(app.notices,
    ['Effect change was rejected. The previous value was restored.']);
  // A rejection carries no thrown value, so there is nothing to log either.
  assert.deepEqual(app.errors, []);
  assert.deepEqual(app.fatals, []);
});

test('a thrown effect apply is logged and rolled back', () => {
  const failure = new Error('setEffect exploded');
  const app = makeApp({ throwOnEffect: failure });

  app.appState.set('effect', 'Beta');

  assert.equal(app.appState.get('effect'), 'Alpha');
  assert.equal(app.errors.length, 1);
  assert.equal(app.errors[0].error, failure);
  assert.deepEqual(app.notices, ['Effect change was rejected. The previous value was restored.']);
  assert.deepEqual(app.restoredUrls, ['/?effect=Alpha']);
  assert.deepEqual(app.fatals, []);
});

test('a thrown effect apply never rolls back into a trapped module', () => {
  const failure = new WebAssembly.RuntimeError('unreachable');
  const app = makeApp({ throwOnEffect: failure, moduleDead: () => true });

  app.appState.set('effect', 'Beta');

  assert.equal(app.appState.get('effect'), 'Beta');
  assert.deepEqual(applyCalls(app, 'applyEffect').map((call) => call.effect), ['Beta']);
  assert.deepEqual(app.paramWrites, []);
  assert.equal(app.errors.length, 1);
  assert.equal(app.errors[0].error, failure);
  assert.deepEqual(app.notices, [null]);
  assert.deepEqual(app.fatals, [
    'Effect change trapped the rendering engine. Reload the page.',
  ]);
});

test('a thrown resolution apply is logged and rolled back', async () => {
  const failure = new Error('setResolution exploded');
  const app = makeApp({ throwOnEffect: failure });
  app.appState.set('resolution', 'Hi');
  await Promise.resolve();
  assert.equal(app.appState.get('resolution'), 'Lo');
  assert.deepEqual(applyCalls(app, 'applyResolution').map((call) => call.resolution), ['Hi', 'Lo']);
  assert.equal(app.errors.length, 1);
  assert.equal(app.errors[0].error, failure);
  assert.equal(app.applied.resolution, 'Lo');
  assert.deepEqual(app.notices, ['Resolution change was rejected. The previous value was restored.']);
  assert.deepEqual(app.fatals, []);
  assert.deepEqual(app.urlSyncs, ['Lo']);
});

test('a thrown resolution apply never rolls back into a trapped module', async () => {
  const failure = new WebAssembly.RuntimeError('unreachable');
  const app = makeApp({ throwOnEffect: failure, moduleDead: () => true });
  app.appState.set('resolution', 'Hi');
  await Promise.resolve();
  assert.equal(app.appState.get('resolution'), 'Hi');
  assert.deepEqual(applyCalls(app, 'applyResolution').map((call) => call.resolution), ['Hi']);
  assert.equal(app.errors.length, 1);
  assert.equal(app.errors[0].error, failure);
  assert.deepEqual(app.fatals, ['Resolution change trapped the rendering engine. Reload the page.']);
  assert.deepEqual(app.urlSyncs, ['Hi']);
});

test('an effect rollback that is itself rejected raises the fatal banner', () => {
  const app = makeApp({ rejectEffects: new Set(['Alpha', 'Beta']) });

  app.appState.set('effect', 'Beta');

  assert.equal(app.errors.length, 1);
  assert.ok(app.errors[0].error instanceof Error);
  assert.match(app.errors[0].error.message, /Alpha/, 'the error names the rollback target');
  assert.deepEqual(app.fatals, [
    'Effect change failed and the previous state could not be restored. Reload the page.',
  ]);
  // The mute window closes even when the rollback throws.
  assert.equal(app.switches.isRestoring(), false);
});

test('an accepted resolution switch applies it without re-asserting the URL',
  async () => {
    const app = makeApp();

    app.appState.set('resolution', 'Hi');
    await Promise.resolve();

    assert.equal(app.applied.resolution, 'Hi');
    assert.deepEqual(app.notices, [null]);
    assert.deepEqual(app.urlSyncs, []);
    assert.deepEqual(app.errors, []);
  });

test('a rejected resolution switch restores resolution, effect, URL, and control',
  async () => {
    const app = makeApp({ rejectResolutions: new Set(['Hi']),
      offListCorrection: { Hi: 'Gamma' } });
    app.appState.set('effect', 'Beta');
    app.url = '/?effect=Beta';
    app.activeEffect.state.Speed = 0.75;
    app.control.resolution = 'Hi';

    app.appState.set('resolution', 'Hi');
    await Promise.resolve();

    assert.equal(app.appState.get('resolution'), 'Lo');
    assert.equal(app.applied.resolution, 'Lo');
    assert.equal(app.appState.get('effect'), 'Beta');
    assert.deepEqual(app.restoredUrls, ['/?effect=Beta']);
    assert.equal(app.rollbackApplyUrls[0], '/?effect=Beta');
    // The dropdown must not keep advertising the resolution that was refused.
    assert.equal(app.control.resolution, 'Lo');
    assert.equal(app.activeEffect.state.Speed, 0.75);
    assert.deepEqual(app.fatals, []);
  });

test('a rejected resolution switch re-asserts the applied resolution in the URL',
  async () => {
    const app = makeApp({ rejectResolutions: new Set(['Hi']) });

    app.appState.set('resolution', 'Hi');
    // Deferred to a microtask after the rollback settles state.
    assert.deepEqual(app.urlSyncs, []);
    await Promise.resolve();

    assert.deepEqual(app.urlSyncs, ['Lo']);
  });

test('a resolution rollback restores the selected preset with preserveParams and stays muted',
  async () => {
    const app = makeApp({ rejectResolutions: new Set(['Hi']) });

    app.appState.set('resolution', 'Hi');
    await Promise.resolve();

    const calls = applyCalls(app, 'applyResolution');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], {
      fn: 'applyResolution', resolution: 'Hi', preserveParams: false, presetIndex: undefined, restoring: false });
    assert.deepEqual(calls[1], {
      fn: 'applyResolution', resolution: 'Lo', preserveParams: true, presetIndex: 2, restoring: true });
    assert.equal(app.switches.isRestoring(), false);
  });

test('a resolution rollback that is itself rejected raises the fatal banner',
  async () => {
    const app = makeApp({ rejectResolutions: new Set(['Lo', 'Hi']) });

    app.appState.set('resolution', 'Hi');
    await Promise.resolve();

    assert.equal(app.errors.length, 1);
    assert.ok(app.errors[0].error instanceof Error);
    assert.match(app.errors[0].error.message, /Lo/, 'the error names the rollback target');
    assert.deepEqual(app.fatals, [
      'Resolution change failed and the previous state could not be restored. '
        + 'Reload the page.',
    ]);
    assert.deepEqual(app.urlSyncs, ['Lo']);
  });

test('a resolution rollback restores the effect the pre-switch resolution offered',
  async () => {
    const app = makeApp({ rejectResolutions: new Set(['Hi']),
      offListCorrection: { Hi: 'Gamma' } });
    app.appState.set('effect', 'Beta');
    const observed = [];
    app.appState.subscribe((key, value) => observed.push({ key, value,
      effect: app.appState.get('effect'), resolution: app.appState.get('resolution') }));

    app.appState.set('resolution', 'Hi');
    await Promise.resolve();

    assert.ok(observed.some(({ effect, resolution }) => effect === 'Gamma' && resolution === 'Hi'),
      'the rejected apply corrected the effect off-list');
    assert.ok(observed.every(({ effect, resolution }) => resolution !== 'Lo' || effect === 'Beta'),
      'subscribers observe the restored effect and resolution together');
    assert.deepEqual(
      { effect: app.appState.get('effect'), resolution: app.appState.get('resolution') },
      { effect: 'Beta', resolution: 'Lo' });
    assert.equal(app.applied.effect, 'Beta');
  });

test('keys other than effect and resolution are ignored', () => {
  const app = makeApp();

  app.appState.set('quality', 'high');

  assert.deepEqual(app.calls, []);
});

test('mute() lands a state write without applying it, and reopens after', () => {
  const app = makeApp();

  app.switches.mute(() => app.appState.set('resolution', 'Hi'));

  assert.deepEqual(app.calls, []);
  assert.equal(app.appState.get('resolution'), 'Hi');
  assert.equal(app.applied.resolution, 'Lo');
  assert.equal(app.switches.isRestoring(), false);

  app.appState.set('effect', 'Beta');
  assert.equal(app.applied.effect, 'Beta');
});

/**
 * A rollback runs its restore muted, and the applyResolution() it drives mutes
 * its own off-list effect correction inside that window.
 */
test('a nested mute() leaves the enclosing window muted', () => {
  const app = makeApp();
  let insideInner = null;

  app.switches.mute(() => {
    app.switches.mute(() => { insideInner = app.switches.isRestoring(); });
    app.appState.set('effect', 'Beta');
  });

  assert.equal(insideInner, true);
  assert.deepEqual(app.calls, []);
  assert.equal(app.applied.effect, 'Alpha');
  assert.equal(app.switches.isRestoring(), false);
});

test('mute() reopens the subscription after a throwing write', () => {
  const app = makeApp();
  const failure = new Error('write failed');

  assert.throws(() => app.switches.mute(() => { throw failure; }), failure);

  assert.equal(app.switches.isRestoring(), false);
  app.appState.set('effect', 'Beta');
  assert.equal(app.applied.effect, 'Beta');
});

test('dispose() stops applying later state changes', () => {
  const app = makeApp();

  app.switches.dispose();
  app.appState.set('effect', 'Beta');
  app.appState.set('resolution', 'Hi');

  assert.deepEqual(app.calls, []);
  assert.equal(app.applied.effect, 'Alpha');
  assert.equal(app.applied.resolution, 'Lo');
});

test('dispose() is idempotent and does not drop a second coordinator', () => {
  const app = makeApp();
  const other = createSwitchCoordinator({
    appState: app.appState,
    getActiveEffect: () => null,
    applyEffect: () => { app.calls.push({ fn: 'other' }); return ApplyResult.APPLIED; },
    applyResolution: () => ApplyResult.APPLIED,
    currentUrl: () => '',
    restoreUrl: () => {},
    showResolution: () => {},
    syncResolutionUrl: () => {},
    logError: () => {},
    showNotice: () => {},
    showFatal: () => {},
  });

  app.switches.dispose();
  app.switches.dispose();
  app.appState.set('effect', 'Beta');

  assert.deepEqual(app.calls.map((c) => c.fn), ['other']);
  other.dispose();
});

test('a refused chain rollback reports a fatal recovery failure and closes its mute window', () => {
  const app = makeApp({fullConfigEffects: new Set(['Alpha']),
    rejectEffects: new Set(['Beta']), refuseChainRestore: true});
  app.appState.set('effect', 'Beta');
  assert.equal(app.errors.length, 1);
  assert.ok(app.errors[0].error instanceof Error);
  assert.match(app.errors[0].error.message, /snapshot/, 'the error names the refused snapshot');
  assert.equal(app.fatals.length, 1);
  assert.equal(app.switches.isRestoring(), false);
});
