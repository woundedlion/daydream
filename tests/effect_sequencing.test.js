import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createApplyPipeline,
  planResolutionApply,
  runSwitchTransaction,
  applyInitialState,
  ApplyResult,
  snapshotEffectControlState,
  restoreEffectControlState,
  offeredResolutions,
  resolutionCorrection,
  switchFailureReport,
} from '../src/effects/effect_sequencing.js';
import { EffectSetResult, ResolutionSetResult, ChainSnapshotRestoreResult } from './helpers/fake_engine.js';
import { currentChainSnapshot } from './helpers/chain_snapshot.js';

function makeEffectControls(values, paused = false, sinks = null) {
  const state = { ...values };
  const animationState = { pause: paused };
  const engine = { paused };
  const controllerByName = new Map();
  for (const name of Object.keys(values)) {
    controllerByName.set(name, {
      getValue: () => state[name],
      setValue: (value) => {
        if (state[name] === value) return;
        state[name] = value;
        if (name !== 'Telemetry') {
          engine.paused = true;
          animationState.pause = true;
        }
        if (sinks) {
          sinks.events.push(`param:${name}`);
        }
      },
    });
  }
  const pauseController = {
    setValue: (value) => {
      if (animationState.pause === value) return;
      animationState.pause = value;
      engine.paused = value;
      if (sinks) {
        sinks.events.push(`pause:${value}`);
      }
    },
  };
  return {
    state,
    engine,
    pause: { animationState, controller: pauseController },
    controllerByName,
    writableParamNames: Object.keys(values).filter((name) => name !== 'Telemetry'),
  };
}

function makeSinks() {
  return { events: [] };
}

test('effect state snapshot copies writable controls and pause state', () => {
  const effect = makeEffectControls({ Speed: 0.75, Glow: true, Telemetry: 42 }, true);
  const snapshot = snapshotEffectControlState(effect);

  effect.state.Speed = 0.1;
  effect.pause.animationState.pause = false;

  assert.deepEqual(snapshot, {
    paramValues: [['Speed', 0.75], ['Glow', true]],
    animationsPaused: true,
  });
});

test('a full-config effect snapshots no parameters to replay', () => {
  const effect = makeEffectControls({ Speed: 0.75, Glow: true }, true);

  const snapshot = snapshotEffectControlState(effect, () => true);

  assert.deepEqual(snapshot, { paramValues: [], animationsPaused: true },
    'the panel rebuild restores the effect whole, so a per-parameter replay on '
    + 'top of it would only drive it through combinations the bridge refuses');
});

test('effect state restoration updates controls through their setters', () => {
  const snapshot = snapshotEffectControlState(
    makeEffectControls({ Speed: 0.75, Glow: true }, true));
  const sinks = makeSinks();
  const rebuilt = makeEffectControls({ Speed: 0.1, Glow: false }, false, sinks);

  restoreEffectControlState(rebuilt, snapshot);

  const expected = { Speed: 0.75, Glow: true, paused: true };
  assert.deepEqual({ ...rebuilt.state, paused: rebuilt.pause.animationState.pause }, expected);
  assert.equal(sinks.events[0], 'pause:true');
});

test('a snapshot replays identically into successive rebuilt records', () => {
  const snapshot = snapshotEffectControlState(
    makeEffectControls({ Speed: 0.9, Glow: true }, false));
  const firstSinks = makeSinks();
  const secondSinks = makeSinks();
  const firstRestore = makeEffectControls({ Speed: 0.1, Glow: false }, true, firstSinks);
  const secondRestore = makeEffectControls(
    { Speed: 0.2, Glow: false }, true, secondSinks);

  restoreEffectControlState(firstRestore, snapshot);
  restoreEffectControlState(secondRestore, snapshot);
  assert.deepEqual(firstSinks.events, ['param:Speed', 'param:Glow', 'pause:false']);
  assert.deepEqual(secondSinks.events, firstSinks.events);

  for (const restored of [firstRestore, secondRestore]) {
    assert.deepEqual(restored.state, { Speed: 0.9, Glow: true });
    assert.equal(restored.pause.animationState.pause, false);
  }
});

test('restoring an unpaused snapshot resumes after animated parameter replay', () => {
  const snapshot = snapshotEffectControlState(makeEffectControls({ Speed: 0.8 }, false));
  const restored = makeEffectControls({ Speed: 0.1 }, false);
  restoreEffectControlState(restored, snapshot);
  assert.equal(restored.state.Speed, 0.8);
  assert.equal(restored.engine.paused, false);
  assert.equal(restored.pause.animationState.pause, false);
});

test('initial state dismisses the loader only after a successful apply', () => {
  const events = [];

  applyInitialState(
    () => { events.push('apply'); return ApplyResult.APPLIED; },
    () => { events.push('dismiss'); },
  );

  assert.deepEqual(events, ['apply', 'dismiss']);
});

test('a rejected initial state keeps the loader visible and throws', () => {
  let dismissed = false;

  assert.throws(
    () => applyInitialState(() => ApplyResult.REJECTED, () => { dismissed = true; }),
    /initialization was rejected/,
  );
  assert.equal(dismissed, false);
});

test('a thrown initial state keeps the loader visible and propagates the error', () => {
  const failure = new Error('initial apply failed');
  let dismissed = false;

  assert.throws(
    () => applyInitialState(() => { throw failure; }, () => { dismissed = true; }),
    failure,
  );
  assert.equal(dismissed, false);
});

test('a successful switch leaves the previous applied state untouched', () => {
  let rollbacks = 0;
  let deadChecks = 0;
  const result = runSwitchTransaction(
    () => ApplyResult.APPLIED,
    () => { rollbacks++; },
    () => { deadChecks++; return true; },
  );

  assert.deepEqual(result, { applied: true, failure: null, recoveryFailure: null });
  assert.equal(rollbacks, 0);
  assert.equal(deadChecks, 0);
});

test('a rejected switch restores the previous applied state', () => {
  let restored = false;
  const result = runSwitchTransaction(() => ApplyResult.REJECTED, () => { restored = true; });

  assert.deepEqual(result, { applied: false, failure: null, recoveryFailure: null });
  assert.equal(restored, true);
});

test('a thrown switch restores the previous applied state and reports the failure', () => {
  const failure = new Error('switch failed');
  let restored = false;
  const result = runSwitchTransaction(
    () => { throw failure; },
    () => { restored = true; },
  );

  assert.equal(result.applied, false);
  assert.equal(result.failure, failure);
  assert.equal(result.recoveryFailure, null);
  assert.equal(restored, true);
});

test('a thrown switch does not roll back into a trapped module', () => {
  const failure = new WebAssembly.RuntimeError('unreachable');
  let restored = false;
  const result = runSwitchTransaction(
    () => { throw failure; },
    () => { restored = true; },
    () => true,
  );

  assert.deepEqual(result, {
    applied: false,
    failure,
    recoveryFailure: null,
    moduleDead: true,
  });
  assert.equal(restored, false);
});

test('a rollback failure is surfaced separately from the switch failure', () => {
  const failure = new Error('switch failed');
  const recoveryFailure = new Error('rollback failed');
  const result = runSwitchTransaction(
    () => { throw failure; },
    () => { throw recoveryFailure; },
  );

  assert.equal(result.applied, false);
  assert.equal(result.failure, failure);
  assert.equal(result.recoveryFailure, recoveryFailure);
});

// planResolutionApply is the DOM/engine-free core of applyResolution()'s
// re-apply decision: keep the requested effect when the resolution offers it,
// else fall back to the list head.

test('an offered effect is kept', () => {
  assert.deepEqual(
    planResolutionApply(['A', 'B', 'C'], 'B'),
    { nextEffect: 'B', effectChanged: false });
});

test('an off-list effect falls back to the first entry', () => {
  assert.deepEqual(
    planResolutionApply(['A', 'B', 'C'], 'Z'),
    { nextEffect: 'A', effectChanged: true });
});

test('the first entry itself is kept', () => {
  assert.deepEqual(
    planResolutionApply(['A', 'B', 'C'], 'A'),
    { nextEffect: 'A', effectChanged: false });
});

// offeredResolutions keeps the resolution dropdown to the rows the engine
// reports through getSupportedResolutions().

const PRESETS = {
  'Holosphere (96x20)': { h: 20, w: 96, dotSize: 2 },
  'Phantasm (288x144)': { h: 144, w: 288, dotSize: 0.25 },
};

test('every preset is offered when the engine reports nothing', () => {
  const all = Object.keys(PRESETS);
  for (const supported of [null, undefined, []]) {
    assert.deepEqual(offeredResolutions(PRESETS, supported),
      { labels: all, unlabeled: [] });
  }
});

test('a preset the engine no longer builds is dropped', () => {
  assert.deepEqual(offeredResolutions(PRESETS, [[96, 20]]),
    { labels: ['Holosphere (96x20)'], unlabeled: [] });
});

test('offered labels keep the preset table order', () => {
  assert.deepEqual(offeredResolutions(PRESETS, [[288, 144], [96, 20]]).labels,
    ['Holosphere (96x20)', 'Phantasm (288x144)']);
});

test('an engine row no preset covers is reported, not offered', () => {
  assert.deepEqual(offeredResolutions(PRESETS, [[96, 20], [64, 32]]),
    { labels: ['Holosphere (96x20)'], unlabeled: ['64x32'] });
});

test('a wholly unmatched engine list reports its rows and leaves every preset offered', () => {
  assert.deepEqual(offeredResolutions(PRESETS, [[64, 32]]),
    { labels: Object.keys(PRESETS), unlabeled: ['64x32'] });
});

// resolutionCorrection decides whether syncResolutionOptions() must move the
// hydrated resolution onto the offered list.

test('an offered resolution needs no correction', () => {
  for (const label of Object.keys(PRESETS)) {
    assert.equal(resolutionCorrection(Object.keys(PRESETS), label), null);
  }
});

test('a resolution the engine dropped is corrected to the first offered label', () => {
  assert.equal(
    resolutionCorrection(['Holosphere (96x20)'], 'Phantasm (288x144)'),
    'Holosphere (96x20)');
});

test('an empty offer list yields no correction', () => {
  assert.equal(resolutionCorrection([], 'Phantasm (288x144)'), null);
});

// switchFailureReport turns a runSwitchTransaction outcome into console lines
// and a user-visible notice or fatal banner.

test('a successful switch reports nothing', () => {
  assert.deepEqual(
    switchFailureReport('Effect',
      { applied: true, failure: null, recoveryFailure: null }),
    { logs: [], notice: null, fatal: null });
});

test('a rejection with no thrown value reports the restored value', () => {
  const report = switchFailureReport('Effect',
    { applied: false, failure: null, recoveryFailure: null });
  assert.deepEqual(report.logs, []);
  assert.match(report.notice, /^Effect change was rejected.*restored/);
  assert.equal(report.fatal, null);
});

test('a recovered failure is logged but is not fatal', () => {
  const failure = new Error('setEffect threw');
  const report = switchFailureReport('Effect',
    { applied: false, failure, recoveryFailure: null });

  assert.equal(report.logs.length, 1);
  assert.match(report.logs[0].message, /^Effect switch failed/);
  assert.equal(report.logs[0].error, failure);
  assert.match(report.notice, /^Effect change was rejected/);
  assert.equal(report.fatal, null);
});

test('a failed rollback logs both errors and is fatal', () => {
  const failure = new Error('setResolution threw');
  const recoveryFailure = new Error('rollback threw');
  const report = switchFailureReport('Resolution',
    { applied: false, failure, recoveryFailure });

  assert.deepEqual(report.logs.map((entry) => entry.error), [failure, recoveryFailure]);
  assert.match(report.logs[0].message, /^Resolution switch failed/);
  assert.match(report.logs[1].message, /^Resolution rollback failed/);
  assert.equal(report.notice, null);
  assert.match(report.fatal, /^Resolution change failed .*Reload the page\.$/);
});

test('a trapped module is fatal without claiming rollback restored the value', () => {
  const failure = new WebAssembly.RuntimeError('unreachable');
  const report = switchFailureReport('Effect', {
    applied: false,
    failure,
    recoveryFailure: null,
    moduleDead: true,
  });

  assert.equal(report.logs.length, 1);
  assert.match(report.logs[0].message, /^Effect switch failed/);
  assert.equal(report.logs[0].error, failure);
  assert.equal(report.notice, null);
  assert.match(report.fatal, /^Effect change trapped the rendering engine.*Reload the page\.$/);
  assert.doesNotMatch(report.fatal, /restored/);
});

test('a rejected switch whose rollback failed still raises the banner', () => {
  const recoveryFailure = new Error('rollback threw');
  const report = switchFailureReport('Effect',
    { applied: false, failure: null, recoveryFailure });

  assert.equal(report.logs.length, 1);
  assert.match(report.logs[0].message, /^Effect rollback failed/);
  assert.equal(report.logs[0].error, recoveryFailure);
  assert.match(report.fatal, /^Effect change failed/);
});

// createApplyPipeline is the apply path itself: the effect rebuild every switch
// runs, and the resolution change that resizes the engine, the pool, and the
// scene before re-applying the effect.

const APPLY_PRESETS = {
  Lo: { w: 96, h: 20, dotSize: 2 },
  Hi: { w: 288, h: 144, dotSize: 0.25 },
};
const APPLY_OFFERS = { Lo: ['Alpha', 'Beta'], Hi: ['Alpha', 'Gamma'] };

/**
 * Build the apply pipeline over doubles that record their order into one log.
 * @param {Object} [options] - Engine, pool, and state conditions to apply under.
 * @returns {Object} The pipeline plus its log, sinks, and observable state.
 */
function makeApp({
  effect = 'Alpha',
  resolution = 'Hi',
  offers = APPLY_OFFERS,
  rejectEffects = [],
  rejectPreset = false,
  rejectResolutions = [],
  effectSizes = { Alpha: 12 },
  presetCounts = { Alpha: 3 },
  sizesFailure = null,
  presetCountsFailure = null,
  moduleDead = false,
  noEngine = false,
  segmented = false,
  subscribeEffect = false,
  chainSnapshot = null,
  restoreSnapshotResult = ChainSnapshotRestoreResult.APPLIED,
} = {}) {
  const log = [];
  const restoredSnapshots = [];
  const errors = [];
  const warnings = [];
  const state = { effect, resolution };
  const rejectedEffects = new Set(rejectEffects);
  const rejectedResolutions = new Set(rejectResolutions);
  let muted = false;

  const appState = {
    get: (key) => state[key],
    set: (key, value) => {
      log.push(`state.set ${key}=${value}`);
      state[key] = value;
      // The app applies an effect change through its appState subscription,
      // which a muted write suppresses.
      if (subscribeEffect && !muted && key === 'effect') pipeline.applyEffect();
    },
  };

  const engine = {
    setEffect(name) {
      log.push(`engine.setEffect ${name}`);
      return rejectedEffects.has(name)
        ? EffectSetResult.UNKNOWN_EFFECT : EffectSetResult.INSTALLED;
    },
    synchronizePreset(index) {
      log.push(`engine.synchronizePreset ${index}`);
      return !rejectPreset;
    },
    strobeColumns: () => true,
    setResolution(w, h) {
      log.push(`engine.setResolution ${w}x${h}`);
      return rejectedResolutions.has(`${w}x${h}`)
        ? ResolutionSetResult.UNSUPPORTED : ResolutionSetResult.RESIZED;
    },
    getEffectSizes() {
      log.push('engine.getEffectSizes');
      if (sizesFailure) throw sizesFailure;
      return effectSizes;
    },
    getEffectPresetCounts() {
      log.push('engine.getEffectPresetCounts');
      if (presetCountsFailure) throw presetCountsFailure;
      return presetCounts;
    },
  };

  const segments = {
    active: segmented,
    setEffect: (name) => log.push(`segments.setEffect ${name}`),
    setResolution: (w, h) => log.push(`segments.setResolution ${w}x${h}`),
  };

  let epochResets = 0;
  const pipeline = createApplyPipeline({
    appState,
    getEngine: () => (noEngine ? null : engine),
    getModule: () => (noEngine ? null : { EffectSetResult, ResolutionSetResult }),
    getChainSnapshot: () => {
      if (noEngine || !chainSnapshot) return null;
      log.push('chain.capture');
      return structuredClone(chainSnapshot);
    },
    restoreChainSnapshot: (snapshot) => {
      log.push('chain.restore');
      restoredSnapshots.push(snapshot);
      return restoreSnapshotResult === ChainSnapshotRestoreResult.APPLIED;
    },
    invalidateEngineView: () => log.push('host.invalidateView'),
    presets: APPLY_PRESETS,
    availableEffects: (label) => offers[label],
    effectGui: {
      destroy: () => log.push('effectGui.destroy'),
      build: (options) => {
        log.push('effectGui.build');
        if (options?.restoreStored === false) log.push('effectGui.build skipStoredRestore');
      },
      mount: () => log.push('effectGui.mount'),
      applyAnimationPause: () => log.push('effectGui.applyAnimationPause'),
    },
    clearEffectParamUrl: () => log.push('clearEffectParamUrl'),
    segments,
    driver: {
      setStrobeColumns: (strobe) => log.push(`driver.setStrobeColumns ${strobe}`),
      updateResolution: (w, h, dot) =>
        log.push(`driver.updateResolution ${w}x${h}@${dot}`),
      stepOnce: () => log.push('driver.stepOnce'),
      resetPovOnNextFrame: () => log.push('driver.resetPovOnNextFrame'),
      resetPresentationTime: () => { epochResets++; },
    },
    sidebar: {
      setActive: (name) => log.push(`sidebar.setActive ${name}`),
      setEffects: (list, sizes, counts) => log.push(
        `sidebar.setEffects ${list.join(',')} sizes=${JSON.stringify(sizes)}`
        + ` presets=${JSON.stringify(counts)}`),
    },
    muteSubscription: (write) => {
      muted = true;
      try { write(); } finally { muted = false; }
    },
    logError: (...args) => errors.push(args.join(' ')),
    logWarn: (...args) => warnings.push(args.join(' ')),
    moduleDead: () => moduleDead,
  });

  return { pipeline, log, restoredSnapshots, errors, warnings, state, get epochResets() { return epochResets; } };
}

/**
 * Asserts that each entry is logged, in the given order.
 * @param {string[]} log - The recorded calls.
 * @param {...string} entries - Calls that must appear in this order.
 */
function assertOrdered(log, ...entries) {
  const at = entries.map((entry) => log.indexOf(entry));
  entries.forEach((entry, i) => assert.ok(at[i] >= 0, `${entry} was not called: ${log.join(', ')}`));
  for (let i = 1; i < entries.length; i++) {
    assert.ok(at[i - 1] < at[i], `${entries[i - 1]} must precede ${entries[i]}: ${log.join(', ')}`);
  }
}

test('applying an effect points the engine at it and rebuilds the panel', () => {
  const app = makeApp();

  assert.equal(app.pipeline.applyEffect(), ApplyResult.APPLIED);

  assert.equal(app.epochResets, 1);
  assert.deepEqual([...app.log].sort(), [
    'clearEffectParamUrl',
    'driver.resetPovOnNextFrame',
    'driver.setStrobeColumns true',
    'driver.stepOnce',
    'effectGui.applyAnimationPause',
    'effectGui.build',
    'effectGui.destroy',
    'effectGui.mount',
    'engine.setEffect Alpha',
    'sidebar.setActive Alpha',
  ]);
  assertOrdered(app.log, 'engine.setEffect Alpha', 'effectGui.destroy', 'effectGui.build',
    'effectGui.mount', 'effectGui.applyAnimationPause');
  assertOrdered(app.log, 'engine.setEffect Alpha', 'driver.setStrobeColumns true');
  assertOrdered(app.log, 'clearEffectParamUrl', 'effectGui.build');
  assertOrdered(app.log, 'engine.setEffect Alpha', 'driver.resetPovOnNextFrame', 'driver.stepOnce');
});

test('column defaults change on effect switches and preserve overrides on repeated applies', () => {
  const app = makeApp();
  app.pipeline.applyEffect();
  app.pipeline.applyEffect();
  assert.equal(app.log.filter((entry) => entry.startsWith('driver.setStrobeColumns')).length, 1);

  app.state.effect = 'Beta';
  app.pipeline.applyEffect();
  assert.equal(app.log.filter((entry) => entry.startsWith('driver.setStrobeColumns')).length, 2);
});

test('a preserved apply keeps the effect param deep links', () => {
  const app = makeApp();

  app.pipeline.applyEffect({preserveParams: true});

  assert.equal(app.log.includes('clearEffectParamUrl'), false);
});

test('an engine rejection leaves the panel and the workers untouched', () => {
  const app = makeApp({ rejectEffects: ['Alpha'], segmented: true });

  assert.equal(app.pipeline.applyEffect(), ApplyResult.REJECTED);

  assert.deepEqual(app.log, ['engine.setEffect Alpha']);
  assert.match(app.errors[0], /setEffect\("Alpha"\) failed/);
});

test('a segmented switch rebuilds the worker effect after the panel', () => {
  const app = makeApp({ segmented: true });

  app.pipeline.applyEffect();

  assertOrdered(app.log, 'effectGui.mount', 'segments.setEffect Alpha', 'effectGui.applyAnimationPause');
});

test('a preserved pause is committed after the segmented effect rebuild', () => {
  const app = makeApp({ segmented: true });

  app.pipeline.applyEffect({preserveParams: true});

  assertOrdered(app.log, 'effectGui.mount', 'segments.setEffect Alpha', 'effectGui.applyAnimationPause');
  assert.equal(app.log.includes('clearEffectParamUrl'), false);
});

test('an engine that has not loaded yet still gets a sidebar and a mount point', () => {
  const app = makeApp({ noEngine: true });

  app.pipeline.applyEffect();

  assert.deepEqual(app.log.filter((entry) => entry.startsWith('engine.')), []);
  assert.equal(app.log.includes('effectGui.build'), false);
  for (const entry of ['effectGui.mount', 'sidebar.setActive Alpha', 'driver.stepOnce']) {
    assert.ok(app.log.includes(entry), `${entry} was not called: ${app.log.join(', ')}`);
  }
});

test('a resolution change waits for main acceptance before resizing workers', () => {
  const app = makeApp({ segmented: true });

  assert.equal(app.pipeline.applyResolution(), ApplyResult.APPLIED);

  assertOrdered(app.log, 'engine.setResolution 288x144', 'driver.updateResolution 288x144@0.25',
    'segments.setResolution 288x144', 'segments.setEffect Alpha');
  assertOrdered(app.log, 'effectGui.build', 'segments.setEffect Alpha');
});

test('an unknown preset changes nothing', () => {
  const app = makeApp({ resolution: 'Mid' });

  assert.equal(app.pipeline.applyResolution(), ApplyResult.REJECTED);

  assert.deepEqual(app.log, []);
  assert.match(app.errors[0], /Unknown resolution preset "Mid"/);
});

/** The resolution comes from a hand-editable URL param; a preset lookup sees own keys only. */
test('an inherited property name is not a preset', () => {
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const app = makeApp({ resolution: name });

    assert.equal(app.pipeline.applyResolution(), ApplyResult.REJECTED, name);
    assert.deepEqual(app.log, [], `"${name}" reached the engine`);
  }
});

test('an engine that cannot build the resolution leaves the scene at its old size', () => {
  const app = makeApp({ rejectResolutions: ['288x144'] });

  assert.equal(app.pipeline.applyResolution(), ApplyResult.REJECTED);

  assert.deepEqual(app.log, ['engine.setResolution 288x144']);
  assert.match(app.errors[0], /Unsupported resolution 288x144/);
});

test('a failed size query still lists the effects the resolution offers', () => {
  const app = makeApp({ sizesFailure: new Error('no sizes') });

  app.pipeline.applyResolution();

  assert.equal(app.log.includes(
    'sidebar.setEffects Alpha,Gamma sizes=null presets={"Alpha":3}'), true);
  assert.match(app.warnings[0], /getEffectSizes failed/);
});

// HS_CHECK raises the flag ahead of a __builtin_trap() that unwinds nothing, so
// every later call runs on a permanently shortened shadow stack.
test('a size query that trapped the module aborts the apply instead of warning', () => {
  const trap = new Error('unreachable');
  const app = makeApp({ sizesFailure: trap, moduleDead: true });

  assert.throws(() => app.pipeline.applyResolution(), trap);

  assert.deepEqual(app.warnings, []);
  assert.equal(app.log.some((entry) => entry.startsWith('sidebar.setEffects')), false,
    'no call after the trap is a recovery path');
});

test('a preset-count query that trapped the module aborts the apply', () => {
  const trap = new Error('unreachable');
  const app = makeApp({ presetCountsFailure: trap, moduleDead: true });

  assert.throws(() => app.pipeline.applyResolution(), trap);

  assert.deepEqual(app.warnings, []);
  assert.equal(app.log.some((entry) => entry.startsWith('sidebar.setEffects')), false);
});

test('a failed preset-count query still lists the effects and sizes', () => {
  const app = makeApp({ presetCountsFailure: new Error('no preset counts') });

  app.pipeline.applyResolution();

  assert.equal(app.log.includes(
    'sidebar.setEffects Alpha,Gamma sizes={"Alpha":12} presets=null'), true);
  assert.match(app.warnings[0], /getEffectPresetCounts failed/);
});

test('an off-list effect is corrected and applied exactly once', () => {
  const app = makeApp({ resolution: 'Lo', effect: 'Gamma', subscribeEffect: true });

  app.pipeline.applyResolution();

  assert.equal(app.state.effect, 'Alpha');
  assert.deepEqual(app.log.filter((entry) => entry === 'effectGui.build'),
    ['effectGui.build'], 'the correction applied the effect exactly once');
  assert.deepEqual(app.log.slice(-3), ['sidebar.setActive Alpha', 'driver.resetPovOnNextFrame', 'driver.stepOnce']);
});

/**
 * The correction is written muted, so a refused effect is reported through this
 * call's REJECTED return and the caller's resolution rollback recovers.
 */
test('a correction the engine refuses does not re-enter the subscription', () => {
  const app = makeApp({
    resolution: 'Lo', effect: 'Gamma', subscribeEffect: true, rejectEffects: ['Alpha'],
  });

  assert.equal(app.pipeline.applyResolution(), ApplyResult.REJECTED);

  assert.deepEqual(app.log.filter((entry) => entry === 'engine.setEffect Alpha'),
    ['engine.setEffect Alpha'], 'the subscription re-applied the correction');
  assert.equal(app.log.includes('driver.stepOnce'), false);
});

test('a preserving resolution apply restores the preset before building controls', () => {
  const app = makeApp({ resolution: 'Lo', effect: 'Alpha' });
  assert.equal(app.pipeline.applyResolution({ preserveParams: true, presetIndex: 2 }), ApplyResult.APPLIED);
  assertOrdered(app.log, 'engine.setEffect Alpha', 'engine.synchronizePreset 2', 'effectGui.build');
});

test('a refused preset rejects the resolution apply before building controls', () => {
  const app = makeApp({ resolution: 'Lo', effect: 'Alpha', rejectPreset: true });
  assert.equal(app.pipeline.applyResolution({ preserveParams: true, presetIndex: 2 }), ApplyResult.REJECTED);
  assert.ok(app.log.includes('engine.synchronizePreset 2'));
  assert.equal(app.log.includes('effectGui.build'), false);
});

test('a correction drops the outgoing preset and effect param URL entries', () => {
  const app = makeApp({ resolution: 'Lo', effect: 'Gamma' });

  assert.equal(app.pipeline.applyResolution({ preserveParams: true, presetIndex: 2 }), ApplyResult.APPLIED);

  assert.equal(app.log.some(entry => entry.startsWith('engine.synchronizePreset')), false);
  assert.equal(app.state.effect, 'Alpha');
  assert.equal(app.log.includes('clearEffectParamUrl'), true);
});

test('a preserving apply that keeps the effect keeps its param URL entries', () => {
  const app = makeApp({ resolution: 'Lo', effect: 'Alpha' });

  app.pipeline.applyResolution({ preserveParams: true });

  assert.equal(app.log.includes('clearEffectParamUrl'), false);
});

// The global GUI is live through the module load, so a resolution can change
// before the engine that consumes the deep link's values exists.
test('a resolution change before the engine exists keeps the effect param URL entries', () => {
  const app = makeApp({ noEngine: true });

  assert.equal(app.pipeline.applyResolution(), ApplyResult.APPLIED);

  assert.equal(app.log.includes('clearEffectParamUrl'), false,
    'the URL is the only carrier of those values until the initial apply seeds them');
});

test('an effect the resized engine rejects rejects the resolution change', () => {
  const app = makeApp({ rejectEffects: ['Alpha'] });

  assert.equal(app.pipeline.applyResolution(), ApplyResult.REJECTED);

  assert.equal(app.log.includes('driver.stepOnce'), false);
});

test('resolution rebuild restores the chain runtime before rebuilding controls or broadcasting', () => {
  const snapshot = currentChainSnapshot({parameters: [{name: 'camera.wander', value: 0.3}]});
  snapshot.runtime.find(({instance}) => instance === 'camera').state.walkTime = 37;
  const app = makeApp({chainSnapshot: snapshot, segmented: true});
  assert.equal(app.pipeline.applyResolution(), ApplyResult.APPLIED);
  assert.ok(app.log.includes('chain.capture'));
  assert.deepEqual(app.restoredSnapshots, [snapshot]);
  assert.ok(app.log.indexOf('chain.capture') < app.log.findIndex((event) => event.startsWith('engine.setResolution')));
  assert.ok(app.log.indexOf('chain.restore') < app.log.indexOf('effectGui.build'));
  assert.ok(app.log.includes('effectGui.build skipStoredRestore'),
    'the rebuild does not replay the URL snapshot over the restored runtime');
  assert.ok(app.log.indexOf('chain.restore') < app.log.findIndex((event) => event.startsWith('segments.setEffect')));
  assert.equal(app.log.includes('clearEffectParamUrl'), false);
});

test('a supplied chain snapshot is restored instead of the live one', () => {
  const supplied = currentChainSnapshot();
  supplied.runtime.find(({instance}) => instance === 'camera').state.walkTime = 37;
  const app = makeApp({chainSnapshot: currentChainSnapshot()});
  assert.equal(app.pipeline.applyResolution({preserveParams: true, chainSnapshot: supplied}),
    ApplyResult.APPLIED);
  assert.deepEqual(app.restoredSnapshots, [supplied]);
});

test('a refused chain restore rejects a resolution transaction before rebuilding its controls', () => {
  const app = makeApp({chainSnapshot: currentChainSnapshot(), restoreSnapshotResult: ChainSnapshotRestoreResult.INVALID_CHAIN});
  assert.equal(app.pipeline.applyResolution(), ApplyResult.REJECTED);
  assert.equal(app.log.includes('effectGui.build'), false);
});

test('resolution correction discards the outgoing chain snapshot and parameter URL', () => {
  const app = makeApp({resolution: 'Lo', effect: 'Gamma', chainSnapshot: currentChainSnapshot()});
  assert.equal(app.pipeline.applyResolution({ preserveParams: true }), ApplyResult.APPLIED);
  assert.equal(app.log.includes('chain.capture'), true);
  assert.equal(app.log.includes('chain.restore'), false);
  assert.equal(app.log.includes('clearEffectParamUrl'), true);
});

test('rollback captures complete chain runtime without individual parameter values', () => {
  const effect = makeEffectControls({Speed: 0.25}, true);
  const chain = currentChainSnapshot();
  chain.runtime.find(({instance}) => instance === 'sample').state.primary = 1.25;
  const snapshot = snapshotEffectControlState(effect, () => true, () => structuredClone(chain));
  assert.deepEqual(snapshot.chainSnapshot, chain);
  assert.deepEqual(snapshot.paramValues, []);
});
