/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { engineHalted } from '../shared/engine_halt.js';

/** @typedef {import('../../generated/holosphere_wasm.js').HolosphereEngine} HolosphereEngine */
/** @typedef {import('../../generated/holosphere_wasm.js').HolosphereModule} HolosphereModule */
/** @typedef {import('../../generated/holosphere_wasm.js').ShaderChainBindings} ShaderChainBindings */
/** @typedef {import('../../generated/holosphere_wasm.js').ChainSnapshot} ChainSnapshot */
/** @typedef {import('../../generated/holosphere_wasm.js').ChainSnapshotRestoreResult} ChainSnapshotRestoreResult */

/**
 * Releases the temporary binding after use unless the engine halts.
 * @template Result
 * @param {HolosphereEngine|null|undefined} engine - Engine hosting the chain.
 * @param {(bindings: ShaderChainBindings) => Result} read - Operation on the binding.
 * @param {Result} unavailable - Result when bindings are absent.
 * @returns {Result} The operation result or unavailable value.
 */
function withWorkbenchBinding(engine, read, unavailable) {
  if (typeof engine?.getShaderChainBindings !== 'function') return unavailable;
  const bindings = engine.getShaderChainBindings();
  if (!bindings) return unavailable;
  let release = true;
  try {
    return read(bindings);
  } catch (error) {
    release = !engineHalted(error);
    throw error;
  } finally {
    if (release) bindings.delete();
  }
}

/**
 * Calls a dynamically selected workbench method.
 * @param {HolosphereEngine|null|undefined} engine - Engine hosting the chain.
 * @param {keyof ShaderChainBindings} method - Method to invoke on the handle.
 * @param {Array<*>} args - Method arguments.
 * @param {*} unavailable - Result when the method or binding is absent.
 * @returns {*} The method result or unavailable value.
 */
export function callWorkbenchBinding(engine, method, args, unavailable = null) {
  return withWorkbenchBinding(engine, (bindings) => {
    const entry = Reflect.get(bindings, method);
    return typeof entry === 'function' ? Reflect.apply(entry, bindings, args) : unavailable;
  }, unavailable);
}

/**
 * Reads the module's shader operator catalog as JSON.
 * @param {HolosphereModule} module - Initialized engine module.
 * @returns {string} Shader operator catalog JSON.
 */
export function shaderChainCatalog(module) {
  return module.ShaderChainBindings.getShaderChainCatalog();
}

/**
 * Reads the active shader chain snapshot.
 * @param {HolosphereEngine|null|undefined} engine - Engine hosting the chain.
 * @returns {ChainSnapshot|null} Chain snapshot or null.
 */
export function getChainSnapshot(engine) {
  return withWorkbenchBinding(engine,
    (bindings) => typeof bindings.getSnapshot === 'function' ? bindings.getSnapshot() : null,
    null);
}

/**
 * Restores a shader chain snapshot.
 * @param {HolosphereEngine|null|undefined} engine - Engine hosting the chain.
 * @param {HolosphereModule} module - Module defining the restore result codes.
 * @param {ChainSnapshot} snapshot - Authored chain state to restore.
 * @returns {ChainSnapshotRestoreResult} Native snapshot restore result.
 */
export function restoreChainSnapshot(engine, module, snapshot) {
  const unavailable = module.ChainSnapshotRestoreResult.NOT_SHADER_CHAIN;
  return withWorkbenchBinding(engine,
    (bindings) => typeof bindings.restoreSnapshot === 'function'
      ? bindings.restoreSnapshot(snapshot) : unavailable,
    unavailable);
}
