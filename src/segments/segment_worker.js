/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Segment Worker — renders one rectangular segment of the canvas (see
 * computeSegmentRange) in its own WASM engine instance, optionally from a
 * compiled module shared via `init`.
 */

import {drawPresentedFrame} from '../renderer/presentation_clock.js';
import { enumConstantName, replayParameterWrites } from '../effects/param_sync.js';
import { restoreChainSnapshot as restoreBindingSnapshot } from '../engine/workbench_bindings.js';
import createHolosphereModule from "../../generated/holosphere_wasm.js";
import { computeSegmentRange, extractSegment } from "./segment_layout.js";
import { PROTOCOL_VERSION } from "./worker_protocol.js";
import { engineHalted } from "../shared/engine_halt.js";

const WORKER_REVISION = 16;

/** @typedef {import('./worker_protocol.js').WorkerInboundMsg} WorkerInboundMsg */
/** @typedef {import('./worker_protocol.js').ControllerInboundMsg} ControllerInboundMsg */
/** @typedef {import('./worker_protocol.js').SegArenaMetrics} SegArenaMetrics */
/** @typedef {import('./segment_layout.js').SegRange} SegRange */
/** @typedef {import('../../generated/holosphere_wasm.js').HolosphereModule} HolosphereModule */
/** @typedef {import('../../generated/holosphere_wasm.js').HolosphereEngine} HolosphereEngine */
/** @typedef {{engine: HolosphereEngine, wasmModule: HolosphereModule}} LiveSession */

/**
 * Send a protocol message back to the controller. Cast because the DOM lib
 * types `self` as `Window`; `msg` is still checked against the protocol union.
 * @param {ControllerInboundMsg} msg - The protocol message to send to the controller.
 * @param {Transferable[]=} transfer - Optional objects to transfer ownership of (zero-copy).
 * @returns {void}
 */
const post = /** @type {(msg: ControllerInboundMsg, transfer?: Transferable[]) => void} */ (
  self.postMessage.bind(self));

/** Creates an isolated worker protocol session. */
function createSegmentWorkerSession() {
  // Sent before the WASM instantiate; a failed module fetch never runs this line.
  post({ type: 'booted', version: PROTOCOL_VERSION, endpointRevision: WORKER_REVISION });

  /** @type {HolosphereModule | null} */
  let wasmModule = null;
  /** @type {HolosphereEngine | null} */
  let engine = null;
  let segId = 0;
  let totalSegs = 1;
  let canvasW = 0;
  let canvasH = 0;
  let paramRevision = 0;
  /** @type {SegRange | null} */
  let segRange = null;
  // Log-once latch for getArenaMetrics failures; reset per effect install and
  // geometry change.
  let arenaMetricsWarned = false;
  // Last `name:outcome` reported by reportParamRejected (log once); reset per
  // effect install.
  let paramRejectedKey = '';
  // Refused parameters or presets standing on this worker, sent whole with every
  // 'frame'; reset per effect install.
  /** @type {Map<string, string>} */
  let divergenceWarnings = new Map();
  // Latched by a RESIZED setResolution, which tears the effect and its clip
  // down; a render before the next setEffect faults.
  let awaitingEffect = false;
  let engineDead = false;

  /**
   * Restore a complete shader-workbench snapshot after the effect has been rebuilt.
   * @param {import('./worker_protocol.js').ChainSnapshot|undefined} snapshot
   * @returns {boolean} True when no snapshot was supplied or it was accepted.
   */
  function restoreChainSnapshot(snapshot) {
    if (!snapshot) return true;
    if (!engine || !wasmModule
        || typeof engine.getShaderChainBindings !== 'function'
        || !wasmModule.ChainSnapshotRestoreResult) {
      post({ type: 'engineRejected',
             reason: 'Shader chain snapshot restore API is unavailable' });
      return false;
    }
    const result = restoreBindingSnapshot(engine, wasmModule, snapshot);
    const restoreResults = wasmModule.ChainSnapshotRestoreResult;
    if (result === restoreResults.APPLIED) return true;
    const name = enumConstantName(restoreResults, result);
    post({ type: 'engineRejected',
           reason: `Shader chain snapshot restore rejected: ${name}` });
    return false;
  }

  /**
   * Apply the stored segment clip rectangle to the engine. Must be called after
   * every setEffect, since rebuilding the effect resets the clip.
   * @details setClip answers a Module.ClipSetResult enum object (always truthy).
   * FULL_FRAME_KEPT means the effect reports needs_full_frame() ||
   * persists_pixels(), so this worker renders the whole frame; NO_EFFECT latches
   * awaitingEffect.
   * @returns {boolean} False when this worker is left without usable render
   * geometry; an INVALID_BOUNDS clip is reported first. NO_EFFECT counts as
   * accepted.
   */
  function applyClip() {
    if (!wasmModule || !engine || !segRange) return false;
    const result = engine.setClip(segRange.x0, segRange.x1, segRange.y0, segRange.y1);
    if (result === wasmModule.ClipSetResult.INVALID_BOUNDS) {
      post({
        type: 'engineRejected',
        reason: `setClip(${segRange.x0}, ${segRange.x1}, `
          + `${segRange.y0}, ${segRange.y1}) rejected`,
      });
      // The engine kept its current clip, so the latch keeps describing it.
      return false;
    }
    if (result === wasmModule.ClipSetResult.NO_EFFECT) {
      awaitingEffect = true;
    }
    return true;
  }

  /** @param {import('./worker_protocol.js').InitMsg|import('./worker_protocol.js').SetEffectMsg} msg @returns {boolean} */
  function applyEffectState(msg) {
    if (typeof msg.presetIndex === 'number') applyPreset(msg.presetIndex, 'synchronizePreset');
    if (!restoreChainSnapshot(msg.chainSnapshot)) return false;
    replayParams(msg.params);
    if (typeof msg.paused === 'boolean') /** @type {HolosphereEngine} */ (engine).setAnimationsPaused(msg.paused);
    return applyClip();
  }

  /**
   * Report a setParameter the engine did not apply.
   * @param {string} name - Parameter the controller pushed.
   * @param {unknown} result - The ParamSetResult the engine answered.
   * @returns {void}
   */
  function reportParamRejected(name, result) {
    if (!wasmModule) return;
    const outcome = enumConstantName(wasmModule.ParamSetResult, result);
    const key = `${name}:${outcome}`;
    const detail = `setParameter(${name}) rejected: ${outcome}`;
    divergenceWarnings.set(`param:${name}`, detail);
    if (key === paramRejectedKey) return;
    paramRejectedKey = key;
    console.error(
      `segment_worker: segment ${segId} setParameter(${name}) rejected: ${outcome}`);
  }

  /** @param {string} name */
  function clearParamRejection(name) {
    divergenceWarnings.delete(`param:${name}`);
    if (paramRejectedKey.startsWith(`${name}:`)) paramRejectedKey = '';
  }

  /**
   * Push one parameter, reporting a refusal.
   * @param {string} name - Parameter to write.
   * @param {number} value - Value to write.
   * @returns {void}
   */
  function applyParam(name, value) {
    if (!engine || !wasmModule) return;
    const result = engine.setParameter(name, value);
    if (result !== wasmModule.ParamSetResult.APPLIED) {
      reportParamRejected(name, result);
    } else {
      clearParamRejection(name);
    }
  }

  /**
   * Replay a rebuild's parameter list: accepted render state first, then pending
   * requests, reporting each refusal. setEffect rebuilds with defaults, so this
   * must follow it.
   * @param {import('./worker_protocol.js').SegParam[]|undefined} params - The
   * controller's parameter snapshot.
   * @returns {void}
   */
  function replayParams(params) {
    if (!params || !engine || !wasmModule) return;
    const writer = engine.setParameter.bind(engine);
    for (const field of /** @type {const} */ (['acceptedValue', 'value'])) {
      const writes = params.flatMap((p) => typeof p[field] === 'number'
        ? [{ name: p.name, value: p[field] }] : []);
      const refusals = replayParameterWrites(writes, writer, wasmModule.ParamSetResult);
      const rejected = new Set(refusals.map(({name}) => name));
      for (const {name} of writes) {
        if (rejected.has(name)) continue;
        clearParamRejection(name);
      }
      for (const { name, result } of refusals) {
        reportParamRejected(name, result);
      }
    }
  }

  /**
   * Select a preset, reporting an index the engine refused. An index the engine
   * is already on is not reported.
   * @param {number} index - Preset the controller broadcast.
   * @param {'selectPreset'|'synchronizePreset'} [method] - Engine call to apply it
   * with; synchronizePreset does not engage the pause selectPreset carries.
   * @returns {void}
   */
  function applyPreset(index, method = 'selectPreset') {
    if (!engine) return;
    const alreadySynchronized = method === 'synchronizePreset' && engine.getPresetIndex() === index;
    const applied = !alreadySynchronized && engine[method](index);
    if (alreadySynchronized || applied || engine.getPresetIndex() === index) {
      divergenceWarnings.delete('preset');
      if (applied && divergenceWarnings.size > 0) {
        for (const {name, preset} of engine.getParameterDefinitions()) {
          if (preset) clearParamRejection(name);
        }
      }
      return;
    }
    const detail = `${method}(${index}) rejected: ${engine.getPresetCount()} `
      + `presets, still on ${engine.getPresetIndex()}`;
    divergenceWarnings.set('preset', detail);
    console.error(`segment_worker: segment ${segId} ${detail}`);
  }

  /** @param {string} type - State-changing message received without an engine. */
  function rejectBeforeInit(type) {
    post({ type: 'engineRejected', reason: `${type} before a completed init` });
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'init'}>} msg */
  async function instantiateModule(msg) {
    /** @type {Parameters<typeof createHolosphereModule>[0]} */
    const options = {};
    // Only segment 0 prints engine logs; printErr stays live everywhere.
    if (segId !== 0) options.print = () => {};
    const compiled = msg.wasmModule;
    let failInstantiation = () => {};
    /** @type {Promise<null>} */
    const instantiationFailed = new Promise((resolve) => {
      failInstantiation = () => resolve(null);
    });
    if (compiled) {
      // Each instance of the shared compilation owns a private heap.
      options.instantiateWasm = (imports, onInstance) => {
        WebAssembly.instantiate(compiled, imports)
          .then((instance) => onInstance(instance, compiled))
          // The glue's instantiate has no rejection path; settle the race here.
          .catch((error) => {
            post({ type: 'engineRejected',
                   reason: `shared module instantiate failed: ${error}`,
                   sharedModule: true });
            failInstantiation();
          });
        return {};
      };
    }
    const mod = await Promise.race([createHolosphereModule(options), instantiationFailed]);
    return mod;
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'init'}>} msg */
  async function initializeSession(msg) {
    // Version check precedes reading any other field or touching WASM.
    if (msg.version !== PROTOCOL_VERSION || msg.endpointRevision !== WORKER_REVISION
        || WORKER_REVISION !== PROTOCOL_VERSION) {
      post({ type: 'engineRejected',
             reason: `protocol version ${msg.version} (endpoint ${msg.endpointRevision})`
                     + `, worker ${PROTOCOL_VERSION} (endpoint ${WORKER_REVISION})`
                     + ` (stale cached worker or controller)` });
      return;
    }
    if (engine || wasmModule) {
      post({ type: 'engineRejected', reason: 'duplicate init' });
      return;
    }

    if (typeof msg.effectName !== 'string' || !msg.effectName.trim()) {
      post({ type: 'engineRejected', reason: 'init requires an effect name' });
      return;
    }

    paramRejectedKey = '';
    divergenceWarnings = new Map();
    segId = msg.segId;
    totalSegs = msg.totalSegs;
    paramRevision = msg.paramRevision;

    const mod = await instantiateModule(msg);
    if (!mod) return;
    wasmModule = mod;
    engine = new mod.HolosphereEngine();
    const topCap = msg.topCap ?? 0;
    const bottomCap = msg.bottomCap ?? 0;
    if (!engine.setDisplayCaps(topCap, bottomCap)) {
      post({ type: 'engineRejected',
             reason: `setDisplayCaps(${topCap}, ${bottomCap}) rejected` });
      return;
    }
    engine.setTemporalSampling(msg.temporalSampling ?? false);
    // The latch tracks the live engine; a fresh one starts unlatched.
    awaitingEffect = false;
    // A rejected resolution leaves no usable geometry.
    if (engine.setResolution(msg.w, msg.h)
        === wasmModule.ResolutionSetResult.UNSUPPORTED) {
      post({ type: 'engineRejected',
             reason: `setResolution(${msg.w}, ${msg.h}) rejected` });
      return;
    }
    canvasW = msg.w;
    canvasH = msg.h;
    segRange = computeSegmentRange(segId, totalSegs, canvasW, canvasH);

    if (engine.setEffect(msg.effectName)
        !== wasmModule.EffectSetResult.INSTALLED) {
      post({ type: 'engineRejected',
             reason: `setEffect(${msg.effectName}) rejected` });
      return;
    }
    if (typeof msg.poleLod === 'number') engine.setPoleLod(msg.poleLod);
    if (!applyEffectState(msg)) return;

    post({ type: 'ready' });
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'setEffect'}>} msg @param {LiveSession} live */
  function handleSetEffect(msg, {engine, wasmModule}) {
    // INSTALLED is the sole success; either rejection keeps the old effect.
    if (engine.setEffect(msg.name)
        !== wasmModule.EffectSetResult.INSTALLED) {
      post({ type: 'engineRejected',
             reason: `setEffect(${msg.name}) rejected` });
      return;
    }
    paramRejectedKey = '';
    divergenceWarnings = new Map();
    arenaMetricsWarned = false;
    awaitingEffect = false;
    if (applyEffectState(msg)) paramRevision = msg.paramRevision;
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'setResolution'}>} msg @param {LiveSession} live */
  function handleSetResolution(msg, {engine, wasmModule}) {
    // RESIZED and ALREADY_ACTIVE both commit; RESIZED also dropped the
    // effect and the clip.
    const resolutionResult = engine.setResolution(msg.w, msg.h);
    if (resolutionResult === wasmModule.ResolutionSetResult.UNSUPPORTED) {
      post({ type: 'engineRejected',
             reason: `setResolution(${msg.w}, ${msg.h}) rejected` });
      return;
    }
    if (resolutionResult === wasmModule.ResolutionSetResult.RESIZED) {
      awaitingEffect = true;
    }
    canvasW = msg.w;
    canvasH = msg.h;
    arenaMetricsWarned = false;
    segRange = computeSegmentRange(segId, totalSegs, canvasW, canvasH);
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'setParameter'}>} msg */
  function handleSetParameter(msg) {
    applyParam(msg.name, msg.value);
    paramRevision = msg.paramRevision;
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'setAnimationsPaused'}>} msg @param {LiveSession} live */
  function handleSetAnimationsPaused(msg, {engine}) {
    engine.setAnimationsPaused(msg.paused);
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'selectPreset'}>} msg */
  function handleSelectPreset(msg) {
    applyPreset(msg.index);
    paramRevision = msg.paramRevision;
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'setDisplayCaps'}>} msg @param {LiveSession} live */
  function handleSetDisplayCaps(msg, {engine}) {
    const {topCap, bottomCap} = msg;
    if (!engine.setDisplayCaps(topCap, bottomCap)) {
      post({ type: 'engineRejected',
             reason: `setDisplayCaps(${topCap}, ${bottomCap}) rejected` });
      return;
    }
    arenaMetricsWarned = false;
    applyClip();
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'setPoleLod'}>} msg @param {LiveSession} live */
  function handleSetPoleLod(msg, {engine}) {
    engine.setPoleLod(msg.value);
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'setTemporalSampling'}>} msg @param {LiveSession} live */
  function handleSetTemporalSampling(msg, {engine}) {
    engine.setTemporalSampling(msg.enabled);
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'render'}>} msg @param {number} elapsed */
  function replyFrame(msg, elapsed) {
    if (!engine || !segRange) throw new Error('segment_worker: frame reply without a live segment');
    // Segment 0 mirrors its post-frame param values back.
    const paramValues =
      segId === 0 ? Array.from(engine.getParamValues()) : null;
    const presetCount = segId === 0 ? engine.getPresetCount() : null;
    const presetIndex = segId === 0 ? engine.getPresetIndex() : null;

    const allPixels = engine.getPixels();
    const { x0, x1, y0, y1, w: qw, h: qh } = segRange;
    // A short source leaves the destination tail unchanged, including recycled pixels.
    const expectedLen = canvasW * canvasH * 3;
    if (allPixels.length !== expectedLen) {
      throw new Error(
        `segment_worker: pixel buffer length ${allPixels.length} != ` +
        `${expectedLen} (canvasW=${canvasW}, canvasH=${canvasH})`);
    }
    if (x0 < 0 || y0 < 0 || x1 > canvasW || y1 > canvasH) {
      throw new Error(
        `segment_worker: segment rect [${x0},${y0})-[${x1},${y1}) out of ` +
        `bounds for the ${canvasW}x${canvasH} canvas`);
    }
    // Reuse a recycled buffer of the right size; extractSegment overwrites
    // every element.
    const segLen = qw * qh * 3;
    const pixelsCopy = (msg.recycle && msg.recycle.length === segLen)
      ? msg.recycle : new Uint16Array(segLen);
    extractSegment(allPixels, pixelsCopy, canvasW, segRange);

    /** @type {SegArenaMetrics | null} */
    let arenaMetrics;
    try {
      const metrics = engine.getArenaMetrics();
      /** @param {SegArenaMetrics['scratch_arena_a']} arena */
      const toWire = (arena) => ({
        usage: arena.usage,
        high_water_mark: arena.high_water_mark,
        capacity: arena.capacity,
      });
      arenaMetrics = {
        scratch_arena_a: toWire(metrics.scratch_arena_a),
        scratch_arena_b: toWire(metrics.scratch_arena_b),
        persistent_arena: toWire(metrics.persistent_arena),
      };
    } catch (e) {
      if (engineHalted(e, wasmModule)) throw e;
      if (!arenaMetricsWarned) {
        console.warn('segment_worker: getArenaMetrics failed:', e);
        arenaMetricsWarned = true;
      }
      arenaMetrics = null;
    }

    post({
      type: 'frame',
      segId,
      x0, x1, y0, y1,
      pixels: pixelsCopy,
      elapsed,
      arenaMetrics,
      paramValues,
      paramRevision,
      presetCount,
      presetIndex,
      warnings: divergenceWarnings.size > 0 ? [...divergenceWarnings.values()] : undefined,
    }, [pixelsCopy.buffer]);
  }

  /** @param {Extract<WorkerInboundMsg, {type: 'render'}>} msg @param {LiveSession} live */
  function handleRender(msg, {engine}) {
    // Fail fast: no reply would leave the frame outstanding until the watchdog.
    if (!segRange)
      throw new Error('segment_worker: render without a configured segment range');
    // A missing setEffect is the controller's sequencing fault; report it.
    if (awaitingEffect) {
      post({
        type: 'engineRejected',
        reason: `render at ${canvasW}x${canvasH} with no effect: the resize `
          + 'tore the effect and clip down and no setEffect followed',
      });
      return;
    }

    // elapsed: JS wall time (ms) incl. embind overhead.
    const t0 = performance.now();
    drawPresentedFrame(engine, msg.interval);
    const elapsed = performance.now() - t0;

    replyFrame(msg, elapsed);
  }

  /** @type {{[Type in Exclude<WorkerInboundMsg['type'], 'init'>]: (msg: Extract<WorkerInboundMsg, {type: Type}>, live: LiveSession) => void|Promise<void>}} */
  const handlers = {
    setEffect: handleSetEffect,
    setResolution: handleSetResolution,
    setParameter: handleSetParameter,
    setAnimationsPaused: handleSetAnimationsPaused,
    selectPreset: handleSelectPreset,
    setDisplayCaps: handleSetDisplayCaps,
    setPoleLod: handleSetPoleLod,
    setTemporalSampling: handleSetTemporalSampling,
    render: handleRender,
  };

  /** @param {WorkerInboundMsg} msg @returns {Promise<void>} */
  async function handleMessage(msg) {
    if (engineDead) return;
    if (msg.type === 'init') return initializeSession(msg);
    if (!engine || !wasmModule) {
      if (msg.type === 'render') {
        throw new Error('segment_worker: render before a completed init '
          + `(engine=${engine ? 'set' : 'null'}, `
          + `segRange=${segRange ? 'set' : 'null'})`);
      }
      if (!Object.hasOwn(handlers, msg.type))
        throw new Error(`segment_worker: unknown message type ${msg.type}`);
      rejectBeforeInit(msg.type);
      return;
    }
    const live = {engine, wasmModule};
    switch (msg.type) {
      case 'setEffect': return handlers.setEffect(msg, live);
      case 'setResolution': return handlers.setResolution(msg, live);
      case 'setParameter': return handlers.setParameter(msg, live);
      case 'setAnimationsPaused': return handlers.setAnimationsPaused(msg, live);
      case 'selectPreset': return handlers.selectPreset(msg, live);
      case 'setDisplayCaps': return handlers.setDisplayCaps(msg, live);
      case 'setPoleLod': return handlers.setPoleLod(msg, live);
      case 'setTemporalSampling': return handlers.setTemporalSampling(msg, live);
      case 'render': return handlers.render(msg, live);
      default: {
        // Fail fast on protocol drift; `never` makes an unhandled
        // WorkerInboundMsg member a typecheck error.
        /** @type {never} */
        const unhandled = msg;
        throw new Error(`segment_worker: unknown message type ${
          (/** @type {{type?: unknown}} */ (unhandled)).type}`);
      }
    }
  }

  // Serialize message handling. The catch rethrows on a fresh task so a failure
  // reaches the global error handler without wedging the chain.
  let messageQueue = Promise.resolve();
  const onMessage = (/** @type {MessageEvent} */ e) => {
    const msg = /** @type {WorkerInboundMsg} */ (e.data);
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      post({ type: 'engineRejected', reason: 'invalid worker message envelope' });
      return Promise.resolve();
    }
    messageQueue = messageQueue
      .then(() => handleMessage(msg))
      .catch((err) => {
        if (engineHalted(err, wasmModule)) engineDead = true;
        setTimeout(() => { throw err; });
      });
    // Ignored by the DOM; awaitable as the queue's settle point.

    return messageQueue;
  };

  const onMessageError = (/** @type {MessageEvent} */ e) => {
    console.error('segment_worker: message deserialization failed', e);
    post({ type: 'engineRejected', reason: 'message deserialization failed' });
  };
  return {onMessage, onMessageError};
}

/** Installs one serialized worker session. */
export function installSegmentWorker() {
  const session = createSegmentWorkerSession();
  self.onmessage = session.onMessage;
  self.onmessageerror = session.onMessageError;
}

installSegmentWorker();
