import { currentChainSnapshot } from './helpers/chain_snapshot.js';
import { captureTimeouts } from './helpers/fake_timers.js';
import { installConsoleCapture } from './helpers/fake_console.js';
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION } from '../src/segments/worker_protocol.js';
import {
  unpinnedEngineMethods, ParamSetResult, ClipSetResult,
  ResolutionSetResult, EffectSetResult,
  ChainSnapshotRestoreResult,
} from './helpers/fake_engine.js';
import { fakeWorkerScope } from './helpers/fake_worker.js';
import { staticModuleGraph } from './helpers/module_graph.js';
import { EMPTY_WASM } from './fixtures/module_warmer_fixture.js';

// ---------------------------------------------------------------------------
// Fakes — installed BEFORE importing the worker, which binds self.postMessage
// and assigns self.onmessage at module-evaluation time. `globalThis.self` is
// never restored; `node --test` gives each test file its own process.
// ---------------------------------------------------------------------------

const posted = [];
/** @type {{ postMessage: Function, onmessage: ?Function, onmessageerror: ?Function }} */
const fakeSelf = fakeWorkerScope(posted);
globalThis.self = fakeSelf;

/**
 * Stand-in for the WASM HolosphereEngine. Records the method calls the worker
 * makes and synthesizes a deterministic pixel buffer so extraction is
 * verifiable. setResolution only adopts a new size when `resolutionOk` is true,
 * mirroring the real factory's "can't build that size" failure.
 */
class FakeEngine {
  constructor() {
    this.curW = 0;
    this.curH = 0;
    /** @type {Uint16Array} Reused frame buffer; see setResolution. */
    this.pixelView = new Uint16Array(0);
    this.resolutionOk = true;
    this.resolutionAlreadyActive = false;
    this.effectOk = true;
    this.clipOk = true;
    this.fullFrame = false;
    this.clip = null;
    this.effect = null;
    this.params = [];
    this.definitions = [];
    this.paused = false;
    this.poleLod = null;
    this.presetCount = 3;
    this.presetIndex = 0;
    this.metricsThrows = false;
    this.restoreResult = ChainSnapshotRestoreResult.APPLIED;
    this.paramResult = ParamSetResult.APPLIED;
    this.calls = [];
    // Reused view, like the real engine's getParamValues() into WASM memory.
    this.paramView = Uint16Array.of(5, 15, 25);
  }
  setResolution(w, h) {
    this.calls.push(['setResolution', w, h]);
    if (!this.resolutionOk) return ResolutionSetResult.UNSUPPORTED;
    // A request matching the active size is a pure no-op: the effect, its clip
    // and the pixel buffer all survive.
    if (this.resolutionAlreadyActive) return ResolutionSetResult.ALREADY_ACTIVE;
    this.curW = w;
    this.curH = h;
    this.effect = null;
    this.clip = null;
    // Allocated once per size and handed back by every getPixels(), like the
    // real engine's view into WASM memory.
    this.pixelView = new Uint16Array(w * h * 3);
    for (let i = 0; i < this.pixelView.length; i++) {
      this.pixelView[i] = (i * 7) & 0xffff;
    }
    return ResolutionSetResult.RESIZED;
  }
  // Clearing params and the clip models the engine rebuilding to defaults, so
  // the "params and clip re-applied AFTER setEffect" ordering is observable. A
  // rejection keeps the current effect, its params and clip, like a failed
  // factory build.
  setEffect(name) {
    this.calls.push(['setEffect', name]);
    if (!this.effectOk) return EffectSetResult.UNKNOWN_EFFECT;
    this.effect = name;
    this.clip = null;
    this.params = [];
    this.presetIndex = 0;
    return EffectSetResult.INSTALLED;
  }
  setPresentationInterval(t0, t1) {
    this.calls.push(['interval', t0, t1]);
    return true;
  }
  setParameter(name, value) {
    this.calls.push(['setParameter', name, value]);
    if (this.paramResult === ParamSetResult.APPLIED) this.paused = true;
    this.params.push([name, value]);
    return this.paramResult;
  }
  getShaderChainBindings() {
    return {restoreSnapshot: (snapshot) => {
      this.calls.push(['restoreSnapshot', snapshot]);
      return this.restoreResult;
    }, delete: () => {}};
  }
  setAnimationsPaused(p) {
    this.calls.push(['setAnimationsPaused', p]);
    this.paused = p;
  }
  getParameterDefinitions() { return this.definitions; }
  getPresetCount() { return this.presetCount; }
  getPresetIndex() { return this.presetIndex; }
  selectPreset(index) {
    this.calls.push(['selectPreset', index]);
    if (!Number.isInteger(index) || index < 0 || index >= this.presetCount) return false;
    this.presetIndex = index;
    this.paused = true;
    return true;
  }
  // Logged under its own name so a caller that must not engage the pause is
  // distinguishable from one that may.
  synchronizePreset(index) {
    this.calls.push(['synchronizePreset', index]);
    if (!Number.isInteger(index) || index < 0 || index >= this.presetCount) return false;
    this.presetIndex = index;
    return true;
  }
  setTemporalSampling(enabled) {
    this.calls.push(['setTemporalSampling', enabled]);
    this.temporalSampling = enabled;
  }
  setPoleLod(v) {
    this.calls.push(['setPoleLod', v]);
    this.poleLod = v;
  }
  setDisplayCaps(top, bottom) {
    this.calls.push(['setDisplayCaps', top, bottom]);
    if (this.capsRejected) return false;
    this.caps = [top, bottom];
    return true;
  }
  // `fullFrame` models a needs_full_frame() effect: the bounds are accepted but
  // the clip stays at the full canvas.
  setClip(x0, x1, y0, y1) {
    this.calls.push(['setClip', x0, x1, y0, y1]);
    if (!this.effect) return ClipSetResult.NO_EFFECT;
    if (!this.clipOk) return ClipSetResult.INVALID_BOUNDS;
    if (this.fullFrame) return ClipSetResult.FULL_FRAME_KEPT;
    this.clip = { y0, y1, x0, x1 };
    return ClipSetResult.APPLIED;
  }
  drawFrame() { this.calls.push(['drawFrame']); }
  getParamValues() { return this.paramView; }
  /** Each channel encodes its flat canvas index so extraction can be checked. */
  getPixels() { return this.pixelView; }
  getArenaMetrics() {
    if (this.metricsThrows) throw new Error('binding gone');
    const arena = (u, hw, c) => ({ usage: u, high_water_mark: hw, capacity: c });
    return {
      scratch_arena_a: arena(1, 2, 3),
      scratch_arena_b: arena(4, 5, 6),
      persistent_arena: arena(7, 8, 9),
    };
  }
}

test('FakeEngine mocks only methods the real engine surface pins', () => {
  const fake = new FakeEngine();
  assert.deepEqual(unpinnedEngineMethods(fake), []);
  const bindings = fake.getShaderChainBindings();
  fake.getShaderChainBindings = () => ({...bindings, obsoleteBindingMethod() {}});
  assert.deepEqual(unpinnedEngineMethods(fake), ['ShaderChainBindings.obsoleteBindingMethod']);
  fake.getShaderChainBindings = () => bindings;
  fake.obsoleteEngineMethod = () => {};
  assert.deepEqual(unpinnedEngineMethods(fake), ['obsoleteEngineMethod']);
});

/** The single engine the mocked factory hands back, so tests can configure it. */
let engineInstance = null;
/** Seeds the next-constructed engine's resolutionOk, so init-time rejection is testable. */
let nextResolutionOk = true;
/** Seeds the next-constructed engine's effectOk, so init-time rejection is testable. */
let nextEffectOk = true;
/** Seeds the next-constructed engine's clipOk, so init-time rejection is testable. */
let nextClipOk = true;
let nextCapsRejected = false;
let nextRestoreResult = ChainSnapshotRestoreResult.APPLIED;
let nextRestoreMissing = false;
/** Options the worker handed the module factory, where the instantiate hook lands. */
let moduleOptions = null;
/** Module object returned by the mocked factory. */
let wasmModuleInstance = null;
let moduleCreations = 0;
let exerciseInstantiation = false;
let receiveInstanceError = null;
mock.module('../generated/holosphere_wasm.js', {
  defaultExport: async (options) => {
    moduleCreations++;
    moduleOptions = options;
    wasmModuleInstance = {
      ParamSetResult,
      ClipSetResult,
      ResolutionSetResult,
      EffectSetResult,
      ChainSnapshotRestoreResult,
      HolosphereEngine: class {
        constructor() {
          engineInstance = new FakeEngine();
          engineInstance.resolutionOk = nextResolutionOk;
          engineInstance.effectOk = nextEffectOk;
          engineInstance.clipOk = nextClipOk;
          engineInstance.capsRejected = nextCapsRejected;
          engineInstance.restoreResult = nextRestoreResult;
          if (nextRestoreMissing) engineInstance.getShaderChainBindings = undefined;
          return engineInstance;
        }
      },
    };
    if (exerciseInstantiation && options.instantiateWasm) {
      return new Promise((resolve) => {
        options.instantiateWasm({}, () => {
          if (receiveInstanceError) throw receiveInstanceError;
          resolve(wasmModuleInstance);
        });
      });
    }
    return wasmModuleInstance;
  },
});

const { installSegmentWorker } = await import('../src/segments/segment_worker.js');

// 'booted' is posted once at module-eval time, before any beforeEach clears `posted`.
const bootedAtLoad = posted.filter((p) => p.msg.type === 'booted');

/**
 * Deliver one protocol message through the worker's serialized queue and wait
 * for it to settle. onmessage returns the queue tail, which the error path also
 * resolves (the rethrow is deferred to a fresh task).
 * @param {Object} msg - Protocol message to deliver.
 * @returns {Promise<void>}
 */
async function dispatch(msg) {
  // Stamp the current protocol version on init so per-test messages needn't
  // repeat it; a test probing the mismatch path passes an explicit version.
  if (msg.type === 'init') {
    msg = { version: PROTOCOL_VERSION, endpointRevision: PROTOCOL_VERSION, paramRevision: 0, ...msg };
  } else if (msg.type === 'setEffect' || msg.type === 'setParameter'
    || msg.type === 'selectPreset') {
    msg = { paramRevision: 0, ...msg };
  }
  await fakeSelf.onmessage({ data: msg });
}

/**
 * Yield turns until `probe` answers with something truthy. For work whose
 * settle point the host schedules rather than the microtask queue, where a
 * fixed number of turns is a guess.
 * @param {() => any} probe - Re-evaluated once per turn.
 * @param {number} [turns] - Turns to yield before giving up.
 * @returns {Promise<any>} The first truthy answer.
 */
async function until(probe, turns = 1000) {
  for (let i = 0; i < turns; i++) {
    const found = probe();
    if (found) return found;
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  throw new Error('condition never held');
}

beforeEach(() => {
  installSegmentWorker();
  posted.length = 0;
  engineInstance = null;
  moduleOptions = null;
  wasmModuleInstance = null;
  moduleCreations = 0;
  exerciseInstantiation = false;
  receiveInstanceError = null;
  nextResolutionOk = true;
  nextEffectOk = true;
  nextClipOk = true;
  nextCapsRejected = false;
  nextRestoreResult = ChainSnapshotRestoreResult.APPLIED;
  nextRestoreMissing = false;
});

test('worker posts booted at module load', () => {
  assert.equal(bootedAtLoad.length, 1, 'exactly one booted ping emitted at load');
  assert.equal(bootedAtLoad[0].msg.endpointRevision, PROTOCOL_VERSION);
  assert.equal(bootedAtLoad[0].msg.version, PROTOCOL_VERSION, 'booted carries the protocol version');
});

test('init reports rejected display caps before configuring the engine', async () => {
  nextCapsRejected = true;
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  assert.deepEqual(posted.map(({ msg }) => msg),
    [{ type: 'engineRejected', reason: 'setDisplayCaps(0, 0) rejected' }]);
  assert.deepEqual(engineInstance.calls, [['setDisplayCaps', 0, 0]]);
});

test('init requires a matching controller revision even with the current shared version', async () => {
  for (const fields of [{}, { endpointRevision: PROTOCOL_VERSION - 1 }]) {
    await fakeSelf.onmessage({ data: { type: 'init', version: PROTOCOL_VERSION, ...fields } });
    assert.equal(engineInstance, null);
    assert.match(posted.at(-1).msg.reason, /protocol version/);
  }
});

/** A version mismatch faults before any WASM work so the controller stops fast. */
test('init faults on a protocol version mismatch', async () => {
  await dispatch({ type: 'init', version: PROTOCOL_VERSION + 1,
                   segId: 2, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });

  assert.equal(engineInstance, null, 'no engine constructed on version mismatch');
  const failed = posted.find((p) => p.msg.type === 'engineRejected');
  assert.ok(failed, 'engineRejected posted');
  assert.match(failed.msg.reason, /protocol version/);
  assert.equal(posted.find((p) => p.msg.type === 'ready'), undefined, 'no ready posted');
});

test('render before a completed init faults instead of dropping the reply', async () => {
  const captured = await captureTimeouts(async () => {
    await dispatch({ type: 'render' });
  });
  assert.equal(engineInstance, null, 'no engine was ever built for this dispatch');
  assert.equal(posted.length, 0, 'nothing was posted back');
  assert.equal(captured.length, 1, 'one rethrow task scheduled');
  assert.throws(() => captured[0](), /render before a completed init/);
});

test('state-changing messages before init explicitly reject instead of disappearing', async () => {
  const messages = [
    { type: 'setEffect', name: 'Plasma' },
    { type: 'setResolution', w: 8, h: 4 },
    { type: 'setParameter', name: 'speed', value: 2 },
    { type: 'setAnimationsPaused', paused: true },
    { type: 'selectPreset', index: 1 },
    { type: 'setPoleLod', value: 0.5 },
    { type: 'setTemporalSampling', enabled: false },
    { type: 'setDisplayCaps', topCap: 0, bottomCap: 0 },
  ];
  for (const message of messages) {
    posted.length = 0;
    await dispatch(message);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].msg.type, 'engineRejected');
    assert.equal(posted[0].msg.reason, `${message.type} before a completed init`);
  }
});

test('init instantiates a controller-supplied module through the glue hook', async () => {
  const compiled = await WebAssembly.compile(EMPTY_WASM);
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
                   effectName: 'Plasma', wasmModule: compiled });

  const instantiate = moduleOptions.instantiateWasm;
  assert.ok(instantiate, 'the glue is handed an instantiate hook');
  const handed = await new Promise((resolve) => {
    instantiate({}, (instance, module) => resolve({ instance, module }));
  });
  assert.ok(handed.instance instanceof WebAssembly.Instance,
    'the hook answers with an instance of its own, so this heap stays private');
  assert.equal(handed.module, compiled, 'built from the shared compilation');
});

test('only segment zero keeps default engine logging and all segments keep error logging', async () => {
  const init = { type: 'init', totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' };
  await dispatch({ ...init, segId: 0 });
  assert.equal(moduleOptions.print, undefined);
  assert.equal(moduleOptions.printErr, undefined);

  installSegmentWorker();
  await dispatch({ ...init, segId: 1 });
  assert.equal(typeof moduleOptions.print, 'function');
  assert.equal(moduleOptions.printErr, undefined);
});

test('init without a supplied module leaves the glue its own load path', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  assert.equal(moduleOptions.instantiateWasm, undefined,
    'no hook installed, so the glue fetches and compiles the binary itself');
});

/**
 * The glue's instantiate promise has no rejection path, so a failure inside the
 * hook must be reported here or the worker never answers and the controller
 * waits out its whole init watchdog.
 */
test('a failed instantiate of a supplied module reports instead of hanging', async () => {
  // One unsatisfied function import ("a"."b"), so instantiating against {} fails.
  const needsImport = await WebAssembly.compile(Uint8Array.of(
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    1, 4, 1, 0x60, 0, 0,
    2, 7, 1, 1, 0x61, 1, 0x62, 0, 0));
  exerciseInstantiation = true;
  try {
    await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
                     effectName: 'Plasma', wasmModule: needsImport });
  } finally {
    exerciseInstantiation = false;
  }
  assert.equal(posted.some((entry) => entry.msg.type === 'ready'), false);
  const failed = await until(() => posted.find((p) => p.msg.type === 'engineRejected'));
  assert.equal(posted.filter((p) => p.msg.type === 'engineRejected').length, 1,
    'one rejection, not one per import the module leaves unsatisfied');
  assert.match(failed.msg.reason, /shared module instantiate failed/);
  assert.equal(failed.msg.sharedModule, true,
    'unmarked, the controller cannot tell this rejection from an effect the '
    + 'engine refused, and keeps handing the same module to every rebuild');
});

test('a throw in the glue instance callback rejects shared module init', {timeout: 1000}, async () => {
  exerciseInstantiation = true;
  receiveInstanceError = new Error('glue rejected the instance');
  const compiled = await WebAssembly.compile(EMPTY_WASM);
  await dispatch({type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma', wasmModule: compiled});
  assert.deepEqual(posted.map(({msg}) => msg), [{
    type: 'engineRejected', reason: 'shared module instantiate failed: Error: glue rejected the instance',
    sharedModule: true,
  }]);
});

/** Rejected init preserves the segment identity in frame tags and recomputed ranges. */
test('a version-mismatched init latches no segment identity', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });
  const built = engineInstance;

  posted.length = 0;
  await dispatch({ type: 'init', version: PROTOCOL_VERSION + 1,
                   segId: 0, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });
  assert.equal(engineInstance, built, 'no second engine constructed');
  assert.match(posted.find((p) => p.msg.type === 'engineRejected').msg.reason, /protocol version/);

  posted.length = 0;
  await dispatch({ type: 'render' });
  const frame = posted.find((p) => p.msg.type === 'frame').msg;
  assert.equal(frame.segId, 3, 'frame still tagged with the original segment');
  assert.deepEqual([frame.x0, frame.x1, frame.y0, frame.y1], [4, 8, 2, 4]);

  // The recompute reads segId/totalSegs afresh: segId 3 of 4 over 16x8 → [8,16)x[4,8).
  posted.length = 0;
  await dispatch({ type: 'setResolution', w: 16, h: 8 });
  await dispatch({ type: 'setEffect', name: 'Plasma' });
  await dispatch({ type: 'render' });
  const resized = posted.find((p) => p.msg.type === 'frame').msg;
  assert.deepEqual([resized.x0, resized.x1, resized.y0, resized.y1], [8, 16, 4, 8]);
});

test('messages received during init execute in order after the worker is ready', async () => {
  await Promise.all([
    dispatch({type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma'}),
    dispatch({type: 'setEffect', name: 'Waves'}),
    dispatch({type: 'render'}),
  ]);
  assert.equal(posted.some(({msg}) => msg.type === 'engineRejected'), false);
  assert.deepEqual(posted.map(({msg}) => msg.type), ['ready', 'frame']);
  assert.equal(engineInstance.effect, 'Waves');
});

test('init applies the segment clip and posts ready', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });

  assert.ok(engineInstance, 'engine constructed');
  assert.deepEqual(engineInstance.calls.find(([method]) => method === 'setResolution'), ['setResolution', 8, 4]);
  assert.equal(engineInstance.effect, 'Plasma');
  // segId 3 of 4 over 8x4 → arm B (x0=4), bottom band (y0=2): clip {2,4,4,8}.
  assert.deepEqual(engineInstance.clip, { y0: 2, y1: 4, x0: 4, x1: 8 });

  assert.ok(posted.some((p) => p.msg.type === 'ready'), 'ready posted');
});

test('init with a rejected resolution posts engineRejected, not ready', async () => {
  nextResolutionOk = false;
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });

  assert.ok(engineInstance, 'engine constructed');
  assert.deepEqual(engineInstance.calls.find(([method]) => method === 'setResolution'), ['setResolution', 8, 4], 'setResolution attempted');
  assert.ok(!posted.some((p) => p.msg.type === 'ready'), 'no ready for a rejected resolution');
  const failed = posted.find((p) => p.msg.type === 'engineRejected');
  assert.ok(failed, 'engineRejected posted');
  assert.match(failed.msg.reason, /setResolution\(8, 4\) rejected/);
});

test('init with a rejected effect posts engineRejected, not ready', async () => {
  nextEffectOk = false;
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma',
                   params: [{ name: 'Speed', value: 0.5 }] });

  assert.ok(engineInstance, 'engine constructed');
  assert.deepEqual(engineInstance.calls.at(-1), ['setEffect', 'Plasma'], 'setEffect attempted');
  assert.equal(engineInstance.effect, null, 'no effect adopted');
  assert.deepEqual(engineInstance.params, [], 'carried params are not applied to a dead engine');
  assert.equal(engineInstance.clip, null, 'no clip applied');
  assert.ok(!posted.some((p) => p.msg.type === 'ready'), 'no ready for a rejected effect');
  const failed = posted.find((p) => p.msg.type === 'engineRejected');
  assert.ok(failed, 'engineRejected posted');
  assert.match(failed.msg.reason, /setEffect\(Plasma\) rejected/);
});

test('init with a rejected clip posts engineRejected, not ready', async () => {
  nextClipOk = false;
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });

  const failed = posted.find((p) => p.msg.type === 'engineRejected');
  assert.ok(failed, 'engineRejected posted');
  assert.match(failed.msg.reason, /setClip\(0, 4, 0, 4\) rejected/);
  assert.equal(posted.find((p) => p.msg.type === 'ready'), undefined,
    'a worker rendering no geometry must not report itself ready');
});

test('duplicate init is refused before creating another module', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  const firstEngine = engineInstance;
  const firstModule = wasmModuleInstance;
  assert.deepEqual(posted.map(({ msg }) => msg), [{ type: 'ready' }]);

  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 16, h: 8, effectName: 'Waves' });
  assert.deepEqual(posted.map(({ msg }) => msg),
    [{ type: 'ready' }, { type: 'engineRejected', reason: 'duplicate init' }]);
  assert.equal(moduleCreations, 1);
  assert.equal(wasmModuleInstance, firstModule);
  assert.equal(engineInstance, firstEngine);
  assert.equal(firstEngine.effect, 'Plasma');
  assert.equal(firstEngine.curW, 8);
  assert.equal(firstEngine.curH, 4);
});

test('worker applies the supplied sweep boundaries before drawing', async () => {
  await dispatch({type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma'});
  await dispatch({type: 'render', interval: {t0: 62_499, t1: 79_166}});
  const drawn = engineInstance.calls.findIndex(([name]) => name === 'drawFrame');
  assert.deepEqual(engineInstance.calls[drawn - 1], ['interval', 62_499, 79_166]);
});

test('render extracts only this segment quadrant from the canvas buffer', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  await dispatch({ type: 'render' });

  // Pixels ride the transfer list, so the delivered copy is the controller's.
  const frame = posted.find((p) => p.msg.type === 'frame').received;
  // Quadrant is the bottom-right 4x2 block: x in [4,8), y in [2,4).
  assert.deepEqual([frame.x0, frame.x1, frame.y0, frame.y1], [4, 8, 2, 4]);

  const W = 8;
  const src = Uint16Array.from(engineInstance.getPixels());
  for (let ry = 0; ry < 2; ry++) {
    for (let rx = 0; rx < 4; rx++) {
      for (let c = 0; c < 3; c++) {
        const dst = (ry * 4 + rx) * 3 + c;
        const sx = 4 + rx;
        const sy = 2 + ry;
        const s = (sy * W + sx) * 3 + c;
        assert.equal(frame.pixels[dst], src[s], `pixel (${rx},${ry}) ch${c}`);
      }
    }
  }
});

test('render refills a recycled buffer and allocates on a size mismatch', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });

  posted.length = 0;
  const recycle = new Uint16Array(4 * 2 * 3);
  // Stale marker no extracted pixel can carry: FakeEngine encodes (i*7)&0xffff
  // over a 96-element source, so every legitimate value is <= 665. A partial
  // refill leaves a survivor rather than a plausible-looking zero.
  const STALE = 0xbeef;
  recycle.fill(STALE);
  await dispatch({ type: 'render', recycle });
  const reused = posted.find((p) => p.msg.type === 'frame');
  assert.equal(reused.msg.pixels, recycle, 'the returned buffer was refilled, not replaced');
  assert.deepEqual(reused.transfer, [recycle.buffer], 'and transferred straight back');
  assert.equal(reused.received.pixels.indexOf(STALE), -1,
    'every element is overwritten by the extraction');
  assert.equal(recycle.byteLength, 0, 'the worker keeps no attached view of what it sent');

  posted.length = 0;
  const wrongSize = new Uint16Array(4);
  await dispatch({ type: 'render', recycle: wrongSize });
  const fresh = posted.find((p) => p.msg.type === 'frame');
  assert.notEqual(fresh.msg.pixels, wrongSize, 'a size mismatch falls back to allocation');
  assert.equal(fresh.received.pixels.length, 4 * 2 * 3);

  posted.length = 0;
  await dispatch({ type: 'render' });
  const none = posted.find((p) => p.msg.type === 'frame').received;
  assert.equal(none.pixels.length, 4 * 2 * 3, 'a render with no recycle still allocates');
});

test('render marshals arena metrics into a plain object', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  await dispatch({ type: 'render' });

  const frame = posted.find((p) => p.msg.type === 'frame').msg;
  assert.deepEqual(frame.arenaMetrics, {
    scratch_arena_a: { usage: 1, high_water_mark: 2, capacity: 3 },
    scratch_arena_b: { usage: 4, high_water_mark: 5, capacity: 6 },
    persistent_arena: { usage: 7, high_water_mark: 8, capacity: 9 },
  });
});

test('recoverable arena metrics failures keep rendering and warn once per configuration', async (t) => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.metricsThrows = true;
  posted.length = 0;
  const warn = t.mock.method(console, 'warn', () => {});
  await dispatch({ type: 'render' });

  const frame = posted.find((p) => p.msg.type === 'frame');
  assert.ok(frame, 'frame still posted');
  assert.equal(frame.msg.arenaMetrics, null);
  assert.equal(warn.mock.callCount(), 1);
  await dispatch({ type: 'render' });
  assert.equal(posted.filter((p) => p.msg.type === 'frame').length, 2);
  assert.equal(warn.mock.callCount(), 1);

  await dispatch({ type: 'setEffect', name: 'NewEffect' });
  await dispatch({ type: 'render' });
  assert.equal(warn.mock.callCount(), 2);

  await dispatch({ type: 'setDisplayCaps', topCap: 1, bottomCap: 0 });
  await dispatch({ type: 'render' });
  assert.equal(warn.mock.callCount(), 3);

  engineInstance.resolutionAlreadyActive = true;
  await dispatch({ type: 'setResolution', w: 8, h: 4 });
  await dispatch({ type: 'render' });
  assert.equal(warn.mock.callCount(), 4);
});

test('render faults when getArenaMetrics traps the module', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.metricsThrows = true;
  wasmModuleInstance.HS_MODULE_DEAD = true;
  posted.length = 0;
  const captured = await captureTimeouts(async () => {
    await dispatch({ type: 'render' });
  });

  assert.equal(posted.find((p) => p.msg.type === 'frame'), undefined,
    'pixels from a trapped module must not reach the composite');
  assert.equal(captured.length, 1, 'one rethrow task scheduled');
  assert.throws(() => captured[0](), /binding gone/);
  posted.length = 0;
  const calls = engineInstance.calls.length;
  await dispatch({ type: 'render' });
  await dispatch({ type: 'setParameter', name: 'Alpha', value: 0.5 });
  assert.deepEqual(posted, []);
  assert.equal(engineInstance.calls.length, calls, 'a halted session ignores later messages');
});

test('render faults on a pixel buffer of the wrong length', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.getPixels = () => new Uint16Array(8 * 4 * 3 - 3); // one pixel short
  const captured = await captureTimeouts(async () => {
    await dispatch({ type: 'render' });
  });
  assert.equal(captured.length, 1, 'one rethrow task scheduled');
  assert.throws(() => captured[0](), /pixel buffer length/);
});

test('an unknown message type faults instead of being silently dropped', async () => {
  const captured = await captureTimeouts(async () => {
    await dispatch({ type: 'bogusProtocolDrift' });
  });
  assert.equal(captured.length, 1, 'one rethrow task scheduled');
  assert.throws(() => captured[0](), /unknown message type/);
});

test('an invalid worker message envelope is rejected explicitly', async () => {
  posted.length = 0;
  await fakeSelf.onmessage({ data: null });
  assert.equal(posted.at(-1).msg.reason, 'invalid worker message envelope');
});

test('render streams param values from segment 0 only', async () => {
  await dispatch({
    type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma', paramRevision: 11,
  });
  posted.length = 0;
  await dispatch({ type: 'render' });
  const frame0 = posted.find((p) => p.msg.type === 'frame').msg;
  assert.ok(Array.isArray(frame0.paramValues), 'paramValues is a detached plain array');
  assert.deepEqual(frame0.paramValues, [5, 15, 25], 'segment 0 carries params');
  assert.equal(frame0.paramRevision, 11, 'the frame carries its applied write revision');

  installSegmentWorker();
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  await dispatch({ type: 'render' });
  const frame1 = posted.find((p) => p.msg.type === 'frame').msg;
  assert.equal(frame1.paramValues, null, 'non-zero segments omit params');
});

/** The engine's frame buffer is a view into WASM memory, not a per-call array. */
test('the worker never transfers the engine pixel view', async () => {
  await dispatch({
    type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma',
  });
  const view = engineInstance.getPixels();
  assert.equal(engineInstance.getPixels(), view,
    'the fake must hand back one reused view; a fresh array per call models no '
    + 'aliasing hazard, so a transfer regression would be invisible here');

  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.ok(posted.some((p) => p.msg.type === 'frame'), 'a frame was posted');
  // A real WASM heap buffer cannot be transferred, so extraction must copy out
  // into a transferable buffer.
  assert.equal(view.byteLength, 8 * 4 * 3 * 2, 'the engine view is still attached');
  assert.deepEqual(
    posted.flatMap((p) => p.transfer ?? []).filter((b) => b === view.buffer), [],
    'and its buffer never reaches a transfer list');
});

/**
 * An UNSUPPORTED setResolution must leave the worker's geometry and
 * clip untouched, so it keeps extracting the old-size quadrant.
 */
test('a rejected setResolution leaves segRange and clip untouched', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });
  const clipBefore = { ...engineInstance.clip };

  engineInstance.resolutionOk = false;
  await dispatch({ type: 'setResolution', w: 16, h: 8 });
  assert.deepEqual(engineInstance.calls.find((c) => c[0] === 'setResolution' && c[1] === 16),
    ['setResolution', 16, 8]);
  assert.deepEqual(engineInstance.clip, clipBefore);
  const rejection = posted.find(({msg}) => msg.type === 'engineRejected');
  assert.ok(rejection);
  assert.match(rejection.msg.reason, /setResolution\(16, 8\) rejected/);

  posted.length = 0;
  await dispatch({ type: 'render' });
  const frame = posted.find((p) => p.msg.type === 'frame').msg;
  assert.deepEqual([frame.x0, frame.x1, frame.y0, frame.y1], [4, 8, 2, 4]);
});

test('an accepted setResolution defers the clip until setEffect', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  await dispatch({ type: 'setResolution', w: 16, h: 8 });
  assert.equal(engineInstance.clip, null, 'the effectless engine is not clipped');
  assert.equal(posted.find((p) => p.msg.type === 'engineRejected'), undefined);

  await dispatch({ type: 'setEffect', name: 'Plasma' });
  // segId 3 of 4 over 16x8 → arm B (x0=8), bottom band (y0=4): clip {4,8,8,16}.
  assert.deepEqual(engineInstance.clip, { y0: 4, y1: 8, x0: 8, x1: 16 });

  posted.length = 0;
  await dispatch({ type: 'render' });
  const frame = posted.find((p) => p.msg.type === 'frame').msg;
  assert.deepEqual([frame.x0, frame.x1, frame.y0, frame.y1], [8, 16, 4, 8]);
});

/**
 * A RESIZED setResolution tears the effect and its clip down. Without the
 * following setEffect the engine has nothing to shade, so the render must reach
 * the controller's fault channel rather than shipping a black band.
 */
test('a render after a resize with no setEffect faults instead of zero-filling', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });
  await dispatch({ type: 'setResolution', w: 16, h: 8 });
  assert.equal(engineInstance.effect, null, 'the resize tore the effect down');

  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'frame'), undefined,
    'no frame posted for an effectless engine');
  const failed = posted.find((p) => p.msg.type === 'engineRejected');
  assert.ok(failed, 'engineRejected posted');
  assert.match(failed.msg.reason, /no effect/);
  assert.deepEqual(engineInstance.calls.filter((c) => c[0] === 'drawFrame'), [],
    'the effectless engine is never stepped');

  // The latch is per-render, not one-shot: a second render faults the same way.
  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.ok(posted.some((p) => p.msg.type === 'engineRejected'), 'still faulting');

  // The setEffect the controller owes clears it, and rendering resumes.
  posted.length = 0;
  await dispatch({ type: 'setEffect', name: 'Plasma' });
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'engineRejected'), undefined,
    'the reinstalled effect clears the latch');
  const frame = posted.find((p) => p.msg.type === 'frame').msg;
  assert.deepEqual([frame.x0, frame.x1, frame.y0, frame.y1], [8, 16, 4, 8]);
});

/**
 * An ALREADY_ACTIVE same-size resize tears nothing down, so it must not latch
 * the render fault: the controller sends no setEffect the worker can wait for.
 */
test('a same-size setResolution keeps rendering without a setEffect', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.resolutionAlreadyActive = true;

  posted.length = 0;
  await dispatch({ type: 'setResolution', w: 8, h: 4 });
  assert.equal(engineInstance.effect, 'Plasma', 'nothing torn down');

  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'engineRejected'), undefined,
    'no fault for a resize that dropped nothing');
  const frame = posted.find((p) => p.msg.type === 'frame').msg;
  assert.deepEqual([frame.x0, frame.x1, frame.y0, frame.y1], [4, 8, 2, 4]);
});

test('worker reports inbound message deserialization failures', (t) => {
  const error = { type: 'messageerror' };
  t.mock.method(console, 'error', () => {});

  fakeSelf.onmessageerror(error);

  assert.deepEqual(posted.at(-1).msg, {
    type: 'engineRejected',
    reason: 'message deserialization failed',
  });
});

test('init rejects a missing or empty effect before creating an engine', async () => {
  for (const effectName of [undefined, '', ' ']) {
    posted.length = 0;
    await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName });
    assert.equal(engineInstance, null);
    assert.ok(posted.some((p) => p.msg.type === 'engineRejected'
      && p.msg.reason === 'init requires an effect name'));
    assert.ok(!posted.some((p) => p.msg.type === 'ready'));
  }
});

test('a rejected clip posts engineRejected', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  engineInstance.clipOk = false;

  await dispatch({ type: 'setEffect', name: 'Waves' });

  const failed = posted.find((p) => p.msg.type === 'engineRejected');
  assert.ok(failed);
  assert.match(failed.msg.reason, /setClip\(0, 4, 0, 4\) rejected/);
});

/**
 * FULL_FRAME_KEPT is a success, not a rejection: a cross-segment stateful effect
 * renders the whole canvas in every worker and the pool must keep running.
 */
test('a full-frame-kept clip does not fault the pool', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  engineInstance.fullFrame = true;

  await dispatch({ type: 'setEffect', name: 'MeshFeedback' });

  assert.equal(posted.find((p) => p.msg.type === 'engineRejected'), undefined,
    'FULL_FRAME_KEPT must not post engineRejected');
});

/**
 * The serialized queue must isolate a failure (later messages still run) and
 * rethrow it on a fresh task so it reaches the worker's global error handler
 * rather than vanishing as an unhandled rejection.
 */
test('a throwing message is isolated and rethrown on a fresh task', async () => {
  const captured = await captureTimeouts(async () => {
    // An odd totalSegs makes computeSegmentRange throw inside handleMessage.
    await dispatch({ type: 'init', segId: 0, totalSegs: 3, w: 8, h: 4, effectName: 'Plasma' });
  });
  assert.equal(captured.length, 1, 'one rethrow task scheduled');
  assert.throws(() => captured[0](), /positive even number/);

  posted.length = 0;
  await dispatch({ type: 'setPoleLod', value: 0.75 });
  assert.equal(engineInstance.poleLod, 0.75, 'queue still processes after a failure');
});

// ---------------------------------------------------------------------------
// Live-tuning handlers — setEffect / setParameter / setAnimationsPaused
// ---------------------------------------------------------------------------

test('init applies the carried params AFTER setEffect rebuilds to defaults', async () => {
  await dispatch({
    type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma',
    params: [{ name: 'Speed', value: 0.5 }, { name: 'Glow', value: 1.0 }],
  });
  assert.equal(engineInstance.effect, 'Plasma');
  assert.deepEqual(engineInstance.params, [['Speed', 0.5], ['Glow', 1.0]]);
});

test('init restores accepted params before replaying rejected requests', async () => {
  await dispatch({
    type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'ShaderChain',
    params: [
      { name: 'Planar Warp 1', acceptedValue: 0, value: 6 },
      { name: 'Planar Warp 1 Scale', acceptedValue: 1, value: 100 },
    ],
  });
  assert.deepEqual(engineInstance.params, [
    ['Planar Warp 1', 0], ['Planar Warp 1 Scale', 1],
    ['Planar Warp 1', 6], ['Planar Warp 1 Scale', 100],
  ]);
});

test('init restores a ShaderChain snapshot', async () => {
  const snapshot = currentChainSnapshot({
    parameters: [{name: 'sample.pattern-freq', value: 1}],
    animationsPaused: true,
  });
  await dispatch({
    type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
    effectName: 'ShaderChain', chainSnapshot: snapshot,
  });
  assert.deepEqual(engineInstance.calls.find((call) =>
    call[0] === 'restoreSnapshot'),
  ['restoreSnapshot', snapshot]);
  assert.deepEqual(engineInstance.params, []);
});

for (const fault of ['missing restore API', 'rejected restore']) {
  test(`init rejects ${fault} before ready or replay`, async () => {
    nextRestoreMissing = fault === 'missing restore API';
    nextRestoreResult = fault === 'rejected restore'
      ? ChainSnapshotRestoreResult.INVALID_VALUE : ChainSnapshotRestoreResult.APPLIED;
    await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
      effectName: 'ShaderChain', chainSnapshot: currentChainSnapshot(), paused: true,
      params: [{ name: 'Speed', value: 0.5 }] });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].msg.type, 'engineRejected');
    assert.match(posted[0].msg.reason, /restore/);
    if (nextRestoreMissing) assert.doesNotMatch(posted[0].msg.reason, /INVALID_VALUE/);
    else assert.match(posted[0].msg.reason, /INVALID_VALUE/);
    assert.ok(!engineInstance.calls.some(([name]) => name === 'setAnimationsPaused'));
    assert.deepEqual(engineInstance.params, []);
  });
}

// synchronizePreset, not selectPreset: the carried index mirrors the main
// engine, and the pause the init message carries is applied on its own.
test('init selects the carried preset before applying tuned params', async () => {
  await dispatch({
    type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma',
    presetIndex: 2, params: [{ name: 'Speed', value: 0.5 }],
  });
  assert.equal(engineInstance.presetIndex, 2);
  const firstEffect = engineInstance.calls.findIndex(([method]) => method === 'setEffect');
  assert.deepEqual(engineInstance.calls.slice(firstEffect, firstEffect + 2),
    [['setEffect', 'Plasma'], ['synchronizePreset', 2]]);
  assert.deepEqual(engineInstance.params, [['Speed', 0.5]]);
});

/**
 * Assert the rebuild's ordering constraints after its last setEffect: the
 * parameter replay follows the rebuild, the pause follows the replay, and the
 * clip is re-applied after the rebuild.
 * @param {Array<Array<*>>} calls - Recorded engine calls.
 * @param {Array<*>} parameter - The replayed setParameter call.
 * @param {boolean} paused - The pause the rebuild carries.
 * @returns {void}
 */
function assertReplayOrder(calls, parameter, paused) {
  const effect = calls.findLastIndex(([method]) => method === 'setEffect');
  const after = (call) => calls.findIndex((c, i) => i > effect
    && JSON.stringify(c) === JSON.stringify(call));
  assert.ok(effect >= 0, 'the effect was rebuilt');
  const replay = after(parameter);
  const pause = after(['setAnimationsPaused', paused]);
  assert.ok(replay > effect, 'parameters replay after the rebuild resets them');
  assert.ok(pause > replay, 'the pause is applied after the replay');
  assert.ok(after(['setClip', 0, 4, 0, 4]) > effect, 'the clip is re-applied after the rebuild');
}

for (const paused of [false, true]) test(`init restores pause=${paused} after parameter replay`, async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma', params: [{ name: 'Speed', value: 0.5 }], paused });
  assert.equal(engineInstance.paused, paused);
  assertReplayOrder(engineInstance.calls, ['setParameter', 'Speed', 0.5], paused);
});

/**
 * The decimation aggressiveness is per module instance, so a pool spawned after
 * the slider moved must inherit it or the composited preview renders at a
 * different LOD from the value the slider claims.
 */
test('init seeds the worker engine with the carried pole LOD', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
                   effectName: 'Plasma', poleLod: 1.25 });
  assert.equal(engineInstance.poleLod, 1.25);
});

test('init without a pole LOD leaves the engine default in place', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  assert.deepEqual(engineInstance.calls.filter(([method]) => method === 'setPoleLod'), [],
    'the engine keeps the decimation default it was built with');
});

test('setPoleLod handler forwards the value to the engine', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  await dispatch({ type: 'setPoleLod', value: 0.75 });
  assert.equal(engineInstance.poleLod, 0.75);
  assert.deepEqual(engineInstance.calls.at(-1), ['setPoleLod', 0.75]);
});

test('worker cap changes preserve tuning and restore the segment clip', async () => {
  await dispatch({ type: 'init', segId: 3, totalSegs: 4, w: 8, h: 4,
    effectName: 'Plasma', topCap: 2, bottomCap: 3, params: [{ name: 'Speed', value: 0.5 }] });
  assert.deepEqual(engineInstance.calls[0], ['setDisplayCaps', 2, 3]);
  engineInstance.calls.length = 0;
  await dispatch({ type: 'setDisplayCaps', topCap: 4, bottomCap: 5 });
  assert.deepEqual(engineInstance.calls, [
    ['setDisplayCaps', 4, 5], ['setClip', 4, 8, 2, 4],
  ]);
  assert.deepEqual(engineInstance.caps, [4, 5]);
  assert.deepEqual(engineInstance.params, [['Speed', 0.5]]);
  assert.deepEqual(engineInstance.clip, { y0: 2, y1: 4, x0: 4, x1: 8 });
});

test('a rejected live setDisplayCaps posts engineRejected', async () => {
  await dispatch({type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma'});
  engineInstance.capsRejected = true;
  await dispatch({ type: 'setDisplayCaps', topCap: 26, bottomCap: 0 });
  assert.deepEqual(posted.at(-1).msg,
    { type: 'engineRejected', reason: 'setDisplayCaps(26, 0) rejected' });
});

test('setEffect handler rebuilds, then re-applies the carried param snapshot', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  await dispatch({
    type: 'setEffect', name: 'Waves',
    params: [{ name: 'Freq', value: 0.25 }],
    paramRevision: 9,
  });
  assert.equal(engineInstance.effect, 'Waves', 'switched to the new effect');
  assert.deepEqual(engineInstance.params, [['Freq', 0.25]]);

  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'frame').msg.paramRevision, 9);
});

test('setEffect restores ShaderChain snapshot after rebuilding', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma' });
  const snapshot = currentChainSnapshot({
    parameters: [{name: 'sample.pattern-freq', value: 1}],
    animationsPaused: true,
  });
  await dispatch({
    type: 'setEffect', name: 'ShaderChain', chainSnapshot: snapshot,
    paramRevision: 14,
  });
  assert.deepEqual(engineInstance.calls.slice(-3), [
    ['setEffect', 'ShaderChain'],
    ['restoreSnapshot', snapshot],
    ['setClip', 0, 4, 0, 4],
  ]);
});

test('rebuild retries a coupled write after its prerequisite without reporting divergence', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  const calls = [];
  let ready = false;
  engineInstance.setParameter = (name, value) => {
    calls.push([name, value]);
    if (name === 'A' && !ready) return ParamSetResult.INADMISSIBLE;
    if (name === 'B') ready = true;
    return ParamSetResult.APPLIED;
  };
  const capture = installConsoleCapture('error');
  try {
    await dispatch({ type: 'setEffect', name: 'Waves', params: [
      { name: 'A', acceptedValue: 1, value: 2 },
      { name: 'B', acceptedValue: 3, value: 4 },
    ] });
    assert.deepEqual(Object.fromEntries(calls), { A: 2, B: 4 }, 'each name ends on its requested value');
    assert.ok(calls.findLastIndex(([name]) => name === 'A') > calls.findIndex(([name]) => name === 'B'),
      'the refused write is retried after its prerequisite lands');
    assert.deepEqual(capture.messages, []);
    posted.length = 0;
    await dispatch({ type: 'render' });
    assert.deepEqual(posted.find((p) => p.msg.type === 'frame').msg.warnings, undefined);
  } finally { capture.restore(); }
});

test('rebuild restores a knob unlocked by a later source selector without a warning', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  const applied = {};
  engineInstance.setParameter = (name, value) => {
    if (name === 'Frequency' && !applied.Source) return ParamSetResult.READONLY;
    applied[name] = value;
    return ParamSetResult.APPLIED;
  };
  const capture = installConsoleCapture('error');
  try {
    await dispatch({ type: 'setEffect', name: 'Waves', params: [
      { name: 'Frequency', value: 7 }, { name: 'Source', value: 1 },
    ] });
    assert.deepEqual(applied, { Frequency: 7, Source: 1 });
    assert.deepEqual(capture.messages, []);
    posted.length = 0;
    await dispatch({ type: 'render' });
    assert.equal(posted.find((p) => p.msg.type === 'frame').msg.warnings, undefined);
  } finally { capture.restore(); }
});

test('a successful pending replay clears a refused accepted-value warning', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.setParameter = (name, value) => value === 1
    ? ParamSetResult.INADMISSIBLE : ParamSetResult.APPLIED;
  const capture = installConsoleCapture('error');
  try {
    await dispatch({type: 'setEffect', name: 'Waves', params: [
      {name: 'A', acceptedValue: 1, value: 2},
    ]});
    assert.equal(capture.messages.length, 1);
    posted.length = 0;
    await dispatch({type: 'render'});
    assert.equal(posted.find((p) => p.msg.type === 'frame').msg.warnings, undefined);
  } finally { capture.restore(); }
});

for (const paused of [false, true]) test(`setEffect restores pause=${paused} after parameter replay`, async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  await dispatch({
    type: 'setEffect', name: 'Waves', paused,
    params: [{ name: 'Freq', value: 0.25 }],
  });

  assert.equal(engineInstance.effect, 'Waves');
  assert.deepEqual(engineInstance.params, [['Freq', 0.25]]);
  assert.equal(engineInstance.paused, paused);
  assertReplayOrder(engineInstance.calls, ['setParameter', 'Freq', 0.25], paused);
});

test('setEffect with no params just rebuilds, leaving defaults', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  posted.length = 0;
  await dispatch({ type: 'setEffect', name: 'Waves' });
  assert.equal(engineInstance.effect, 'Waves');
  assert.deepEqual(engineInstance.params, [], 'no snapshot to re-apply');
});

/**
 * A live setEffect rejection faults immediately rather than letting the
 * controller wait out its watchdog, and leaves the running effect and its params
 * in place instead of tuning a rebuild that never happened.
 */
test('a rejected setEffect posts engineRejected and re-applies nothing', async () => {
  await dispatch({
    type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma',
    params: [{ name: 'Speed', value: 0.5 }],
  });
  const clipBefore = { ...engineInstance.clip };
  posted.length = 0;
  engineInstance.effectOk = false;

  await dispatch({ type: 'setEffect', name: 'Waves', params: [{ name: 'Freq', value: 0.25 }] });

  assert.equal(engineInstance.effect, 'Plasma', 'the running effect is kept');
  assert.deepEqual(engineInstance.params, [['Speed', 0.5]], 'no params re-applied');
  assert.deepEqual(engineInstance.clip, clipBefore, 'the clip is untouched');
  const failed = posted.find((p) => p.msg.type === 'engineRejected');
  assert.ok(failed, 'engineRejected posted');
  assert.match(failed.msg.reason, /setEffect\(Waves\) rejected/);
});

test('setParameter handler forwards name/value and advances the frame revision', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  await dispatch({
    type: 'setParameter', name: 'Speed', value: 0.9, paramRevision: 12,
  });
  assert.deepEqual(engineInstance.params.at(-1), ['Speed', 0.9]);

  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'frame').msg.paramRevision, 12);
});

test('a consecutive rejected setParameter repeat is logged once', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.paramResult = ParamSetResult.UNKNOWN_PARAM;

  const capture = installConsoleCapture('error');
  const logged = capture.messages;
  try {
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.5 });
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.6 });
    await dispatch({ type: 'setParameter', name: 'Phantom', value: 0.7 });
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.8 });
  } finally {
    capture.restore();
  }

  assert.equal(logged.length, 3, 'only consecutive repeats stay quiet');
  assert.match(logged[0], /segment 1 setParameter\(Ghost\) rejected: UNKNOWN_PARAM/);
  assert.match(logged[1], /setParameter\(Phantom\) rejected: UNKNOWN_PARAM/);
  assert.match(logged[2], /setParameter\(Ghost\) rejected: UNKNOWN_PARAM/);
});

// The latch lives for the worker session, which outlives every effect switch, so a
// name:outcome silenced under one effect would stay silenced under the next.
test('an effect switch clears the rejected-parameter latch', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.paramResult = ParamSetResult.UNKNOWN_PARAM;

  const capture = installConsoleCapture('error');
  const logged = capture.messages;
  try {
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.5 });
    await dispatch({ type: 'setEffect', name: 'Waves' });
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.5 });
  } finally {
    capture.restore();
  }

  assert.equal(logged.length, 2, 'the same rejection under a new effect logs again');
  assert.match(logged[1], /setParameter\(Ghost\) rejected: UNKNOWN_PARAM/);
});

test('an applied setParameter logs nothing', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });

  const capture = installConsoleCapture('error');
  const logged = capture.messages;
  try {
    await dispatch({ type: 'setParameter', name: 'Speed', value: 0.5 });
  } finally {
    capture.restore();
  }

  assert.deepEqual(logged, [], 'the ordinary tuning path is silent');
});

test('setAnimationsPaused handler forwards the flag (both directions) to the engine', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  await dispatch({ type: 'setAnimationsPaused', paused: true });
  assert.equal(engineInstance.paused, true);
  await dispatch({ type: 'setAnimationsPaused', paused: false });
  assert.equal(engineInstance.paused, false);
});

test('selectPreset forwards the index and publishes preset state', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma' });
  await dispatch({ type: 'selectPreset', index: 2, paramRevision: 13 });
  assert.equal(engineInstance.presetIndex, 2);

  posted.length = 0;
  await dispatch({ type: 'render' });
  const frame = posted.find((p) => p.msg.type === 'frame').msg;
  assert.equal(frame.presetCount, 3);
  assert.equal(frame.presetIndex, 2);
  assert.equal(frame.paramRevision, 13);
});

test('a preset index the engine refuses is logged', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma' });

  const capture = installConsoleCapture('error');
  const logged = capture.messages;
  try {
    await dispatch({ type: 'selectPreset', index: 9, paramRevision: 14 });
  } finally {
    capture.restore();
  }

  assert.equal(engineInstance.presetIndex, 0, 'a refused index moves nothing');
  assert.equal(logged.length, 1);
  assert.match(logged[0],
    /segment 1 selectPreset\(9\) rejected: 3 presets, still on 0/);
});

// The controller carries the fresh-effect index 0 for every effect, and an
// effect with no presets refuses it; that answer moves nothing and is routine.
test('the index a presetless effect refuses is not logged', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.presetCount = 0;

  const capture = installConsoleCapture('error');
  const logged = capture.messages;
  try {
    await dispatch({ type: 'setEffect', name: 'Plasma', presetIndex: 0,
      paramRevision: 15 });
    await dispatch({ type: 'selectPreset', index: 0 });
    posted.length = 0;
    await dispatch({ type: 'render' });
  } finally {
    capture.restore();
  }

  assert.deepEqual(logged, [], 'the ordinary effect-switch path is silent');
  assert.equal(engineInstance.calls.some(([method]) => method === 'synchronizePreset'), false,
    'no synchronizePreset for the already-active carried index');
  assert.ok(engineInstance.calls.some(([method, index]) => method === 'selectPreset' && index === 0));
  assert.equal(posted.find((entry) => entry.msg.type === 'frame').msg.warnings, undefined);
});

// console.error reaches no one on a worker thread; the frame's warnings are the
// only channel by which the pool learns this segment has diverged.
test('a refused parameter marks frames until a successful write or effect change', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });

  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'frame').msg.warnings, undefined,
    'a converged worker sends no warnings field');

  engineInstance.paramResult = ParamSetResult.UNKNOWN_PARAM;
  const capture = installConsoleCapture('error');
  try {
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.5 });
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.6 });
  } finally {
    capture.restore();
  }

  posted.length = 0;
  await dispatch({ type: 'render' });
  await dispatch({ type: 'render' });
  const frames = posted.filter((p) => p.msg.type === 'frame');
  assert.equal(frames.length, 2);
  for (const frame of frames) {
    assert.deepEqual(frame.msg.warnings,
      ['setParameter(Ghost) rejected: UNKNOWN_PARAM'],
      'the notice stands on every frame, and the repeat adds no duplicate');
  }

  engineInstance.paramResult = ParamSetResult.APPLIED;
  await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.7 });
  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'frame').msg.warnings, undefined,
    'a successful write retires the parameter notice');
  engineInstance.paramResult = ParamSetResult.UNKNOWN_PARAM;
  const recapture = installConsoleCapture('error');
  try {
    await dispatch({ type: 'setParameter', name: 'Ghost', value: 0.8 });
  } finally { recapture.restore(); }
  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.deepEqual(posted.find((p) => p.msg.type === 'frame').msg.warnings,
    ['setParameter(Ghost) rejected: UNKNOWN_PARAM']);
  engineInstance.paramResult = ParamSetResult.APPLIED;
  await dispatch({ type: 'setEffect', name: 'Waves', paramRevision: 3 });
  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'frame').msg.warnings, undefined,
    'the rebuilt effect starts converged');
});

test('an applied preset clears refusals only for the parameters it carries', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  engineInstance.definitions = [
    { name: 'Preset control', preset: true },
    { name: 'Live control', preset: false },
  ];
  engineInstance.paramResult = ParamSetResult.READONLY;
  const capture = installConsoleCapture('error');
  try {
    await dispatch({ type: 'setParameter', name: 'Preset control', value: 0.5 });
    await dispatch({ type: 'setParameter', name: 'Live control', value: 0.5 });
  } finally {
    capture.restore();
  }

  const selectPreset = engineInstance.selectPreset;
  engineInstance.selectPreset = () => false;
  await dispatch({ type: 'selectPreset', index: 0 });
  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.deepEqual(posted.find((p) => p.msg.type === 'frame').msg.warnings, [
    'setParameter(Preset control) rejected: READONLY',
    'setParameter(Live control) rejected: READONLY',
  ]);

  engineInstance.selectPreset = selectPreset;
  await dispatch({ type: 'selectPreset', index: 1 });
  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.deepEqual(posted.find((p) => p.msg.type === 'frame').msg.warnings, [
    'setParameter(Live control) rejected: READONLY',
  ]);
});

test('a refused preset index reaches the frame as a warning', async () => {
  await dispatch({ type: 'init', segId: 1, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma' });

  const capture = installConsoleCapture('error');
  try {
    await dispatch({ type: 'selectPreset', index: 9, paramRevision: 14 });
  } finally {
    capture.restore();
  }

  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.deepEqual(posted.find((p) => p.msg.type === 'frame').msg.warnings,
    ['selectPreset(9) rejected: 3 presets, still on 0']);
  await dispatch({ type: 'selectPreset', index: 2, paramRevision: 15 });
  posted.length = 0;
  await dispatch({ type: 'render' });
  assert.equal(posted.find((p) => p.msg.type === 'frame').msg.warnings, undefined);
});

test('render after rejected init faults on the missing segment range', async () => {
  nextCapsRejected = true;
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4, effectName: 'Plasma' });
  assert.ok(engineInstance);
  posted.length = 0;
  const captured = await captureTimeouts(async () => { await dispatch({ type: 'render' }); });
  assert.equal(posted.length, 0);
  assert.equal(captured.length, 1);
  assert.throws(() => captured[0](), /render without a configured segment range/);
});


test('worker sampling follows init and live changes before rendering', async () => {
  await dispatch({ type: 'init', segId: 0, totalSegs: 2, w: 8, h: 4,
    effectName: 'Plasma', temporalSampling: true });
  assert.equal(engineInstance.temporalSampling, true);
  assert.ok(engineInstance.calls.findIndex(([name]) => name === 'setTemporalSampling')
    < engineInstance.calls.findIndex(([name]) => name === 'setEffect'));
  await dispatch({ type: 'setTemporalSampling', enabled: false });
  assert.equal(engineInstance.temporalSampling, false);
  await dispatch({ type: 'render' });
  const sampling = engineInstance.calls.findLastIndex(([name]) => name === 'setTemporalSampling');
  const draw = engineInstance.calls.findLastIndex(([name]) => name === 'drawFrame');
  assert.ok(sampling < draw);
});

// ---------------------------------------------------------------------------
// Module graph
// ---------------------------------------------------------------------------

const REPO = fileURLToPath(new URL('..', import.meta.url));

// The page's import map does not reach a worker, so a bare specifier anywhere
// in its graph fails the module load as a message-less error Event.
test('the worker module graph carries no specifier an import map would resolve', () => {
  const { modules, edges } = staticModuleGraph('src/segments/segment_worker.js');
  for (const { from, specifier } of edges) {
    assert.ok(specifier.startsWith('./') || specifier.startsWith('../'),
      `${from} statically imports "${specifier}"; import maps do not apply to `
      + 'workers, so only a relative specifier resolves inside the pool');
  }

  for (const module of ['src/segments/segment_worker.js', 'src/segments/worker_protocol.js',
    'generated/holosphere_wasm.js']) {
    assert.ok(modules.includes(module), `the walk reached ${module}`);
  }
  assert.deepEqual(modules.filter((m) => m.startsWith('src/ui/')), [],
    'a worker has no DOM, so no UI module belongs in its graph');
});

/**
 * The type expression of every `@typedef` in a module source, stripped of JSDoc
 * line prefixes and whitespace so re-wrapping and prose edits leave it alone.
 * Tag-anchored to the start of a JSDoc line, so a `@typedef` quoted mid-sentence
 * is prose rather than a shape.
 * @param {string} source - Module source text.
 * @returns {string[]} `Name={shape}` entries, sorted by name.
 */
function typedefShapes(source) {
  const shapes = [];
  for (const m of source.matchAll(/^[ \t]*(?:\/\*\*|\*)[ \t]*@typedef\s+\{/gm)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let end = open;
    for (; end < source.length; end++) {
      if (source[end] === '{') depth++;
      else if (source[end] === '}' && --depth === 0) break;
    }
    const body = source.slice(open, end + 1)
      .replace(/^[ \t]*\*[ \t]?/gm, '')
      .replace(/\s+/g, '');
    const name = source.slice(end + 1).match(/^\s*(\w+)/)?.[1] ?? '?';
    shapes.push(`${name}=${body}`);
  }
  return shapes.sort();
}

// The typedefs are erased at runtime; this pin ties their shapes to
// PROTOCOL_VERSION, which makes a reshaped message fault.
const PROTOCOL_SHAPE_PIN = {
  version: 16,
  sha256: '4625caf7a1fa376de4b53322e4d3fa78255aa2fb540ccc52c12b8a82f6c2f377',
};

test('protocol typedef scanning includes single-line aliases', () => {
  assert.deepEqual(typedefShapes('/** @typedef {OldType} Alias */'), ['Alias={OldType}']);
  assert.notDeepEqual(typedefShapes('/** @typedef {NewType} Alias */'), ['Alias={OldType}']);
});

test('a reshaped protocol message forces a PROTOCOL_VERSION bump', () => {
  const shapes = typedefShapes(readFileSync(join(REPO, 'src/segments/worker_protocol.js'), 'utf8'));
  assert.equal(shapes.length, 20, 'every protocol typedef is included');
  const digest = createHash('sha256').update(shapes.join('\n')).digest('hex');
  assert.equal(digest, PROTOCOL_SHAPE_PIN.sha256,
    'a protocol message shape changed: bump PROTOCOL_VERSION so a stale cached '
    + 'worker or glue faults, then re-pin the digest here');
  assert.equal(PROTOCOL_VERSION, PROTOCOL_SHAPE_PIN.version,
    'PROTOCOL_SHAPE_PIN.version tracks PROTOCOL_VERSION; re-pin both together');
});
