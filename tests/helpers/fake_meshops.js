import { enumeration } from './fake_enums.js';
import { KNOWN_OPS } from '../../src/workbench/solids/solid_op_params.js';

// One triangle: the smallest readback that exercises both arrays.
const VERTICES = () => Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const FACES = () => ({ indices: Uint16Array.from([0, 1, 2]), counts: Uint8Array.from([3]) });

/**
 * Builds a stand-in WASM module whose meshes track their own deletion. Like the
 * bridge, a deleted mesh throws on use and a mesh held across
 * clearToolingMemory() answers null with STALE_WRAPPER.
 * @param {object} [opts] - Fake behaviour.
 * @param {Set<string>} [opts.rejects] - Call tokens ('base:<name>', an op name, 'classifyFaces', 'getVertices', 'getFaces') the bridge answers with null.
 * @param {string} [opts.reason] - MeshOpResult key recorded for a rejected call.
 * @param {?function(string): void} [opts.onOp] - Called with each token, to throw from a chosen call.
 * @param {Float32Array} [opts.vertices] - What getVertices reads back.
 * @returns {{Mod: Object, state: {live: number, cleared: number, calls: string[]}}} The module and what it recorded.
 */
export function fakeModule({ rejects = new Set(), reason = 'ARENA_EXHAUSTED',
  onOp = () => { }, vertices = VERTICES() } = {}) {
  const state = { live: 0, cleared: 0, calls: [] };
  const MeshOpResult = enumeration('MeshOpResult');
  let lastResult = MeshOpResult.OK;
  let generation = 0;
  const stale = (mesh) => {
    if (mesh.deleted) throw new Error('Cannot pass deleted object');
    if (mesh.generation === generation) return false;
    lastResult = MeshOpResult.STALE_WRAPPER;
    return true;
  };
  const call = (token) => {
    state.calls.push(token);
    onOp(token);
    if (!rejects.has(token)) {
      lastResult = MeshOpResult.OK;
      return false;
    }
    lastResult = MeshOpResult[reason];
    return true;
  };
  const makeMesh = () => {
    state.live++;
    const mesh = {
      deleted: false,
      generation,
      delete() {
        if (this.deleted) throw new Error('Mesh already deleted');
        this.deleted = true;
        state.live--;
      },
      classifyFaces() { return stale(mesh) || call('classifyFaces') ? null : Int32Array.from([0]); },
      getVertices() { return stale(mesh) || call('getVertices') ? null : vertices; },
      getFaces() { return stale(mesh) || call('getFaces') ? null : FACES(); },
    };
    for (const op of KNOWN_OPS) {
      mesh[op] = () => (stale(mesh) || call(op) ? null : makeMesh());
    }
    return mesh;
  };
  const Mod = {
    MeshOpResult,
    MeshOps: {
      fromSolidName(name) { return call(`base:${name}`) ? null : makeMesh(); },
      // Flushing tooling memory clears the recorded failure reason.
      clearToolingMemory() { state.cleared++; generation++; lastResult = MeshOpResult.OK; },
      getLastResult() { return lastResult; },
      getLastAdjusted() { return false; },
    },
  };
  return { Mod, state };
}

/** @param {Array<{op: string, args: Array<*>}>} [calls] @returns {Object} Recording mesh double. */
export function stubMesh(calls = []) {
  const mesh = new Proxy({}, {
    get: (target, op) => (...args) => {
      calls.push({ op, args });
      return mesh;
    },
  });
  return mesh;
}
