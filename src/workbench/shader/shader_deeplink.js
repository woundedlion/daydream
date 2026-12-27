/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */
import { replaceUrl } from '../../shared/url.js';

/** Absolute URL of the installed shader document compiler. */
export const COMPILER_URL = new URL('../../../generated/shader/shader_workbench.mjs', import.meta.url).href;
const PREFIX = '#shader=v3.';
const LEGACY_PREFIX = '#shader=v2.';
const MAX_PAYLOAD_CHARS = 65536;
const MAX_STATE_BYTES = 524288;

export const SHADER_LINK_DEBOUNCE_MS = 200;
export const SHADER_LINK_MAX_WAIT_MS = 1000;

/** Chain snapshot schema the engine's ChainSnapshot encodes and accepts. */
export const CHAIN_SNAPSHOT_SCHEMA_VERSION = 6;
const SUPPORTED_SNAPSHOT_VERSIONS = [5, CHAIN_SNAPSHOT_SCHEMA_VERSION];

/** @param {unknown} version @returns {boolean} */
export const supportedSnapshotSchema = (version) =>
  typeof version === 'number' && SUPPORTED_SNAPSHOT_VERSIONS.includes(version);

/**
 * Coalesces URL writes, rejecting stale encodes after the state is superseded.
 * @param {object} options
 * @param {() => boolean} options.canWrite - Whether a preview is active.
 * @param {() => *} options.readState - Current link state, read only when `canWrite` returns true.
 * @param {(hash: string) => void} options.replace - Writes the hash.
 * @param {(error: unknown) => void} options.onError - Reports a current encoding failure.
 * @param {() => void} options.onOriginalLinkReleased - Reports when a refused link may be replaced.
 */
export function createShaderLinkWriter({ canWrite, readState, replace, onError, onOriginalLinkReleased }) {
  let generation = 0;
  /** @type {Promise<void>} */
  let writing = Promise.resolve();
  /** @type {ReturnType<typeof setTimeout>|null} */
  let debounceTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let maxTimer = null;
  let pending = false;
  let disposed = false;
  let preserveOriginal = false;

  const clearTimers = () => {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    if (maxTimer !== null) clearTimeout(maxTimer);
    debounceTimer = null;
    maxTimer = null;
  };

  const flush = () => {
    clearTimers();
    if (!pending || !canWrite()) return writing;
    pending = false;
    const ticket = ++generation;
    const state = readState();
    writing = encodeShaderStateHash(state).then((hash) => {
      if (ticket === generation) replace(hash);
    }).catch((error) => {
      if (ticket !== generation) return;
      replace('');
      onError(error);
    });
    return writing;
  };

  const discardPending = () => {
    clearTimers();
    pending = false;
    generation += 1;
  };

  return {
    flush,
    discardPending,
    schedule() {
      if (disposed || preserveOriginal || !canWrite()) return;
      pending = true;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flush, SHADER_LINK_DEBOUNCE_MS);
      maxTimer ??= setTimeout(flush, SHADER_LINK_MAX_WAIT_MS);
    },
    invalidate() { generation += 1; },
    refuseLink() {
      preserveOriginal = true;
      discardPending();
    },
    releaseOriginalLink() {
      if (!preserveOriginal) return;
      preserveOriginal = false;
      onOriginalLinkReleased();
    },
    preservesOriginalLink: () => preserveOriginal,
    dispose() {
      const finalWrite = flush();
      disposed = true;
      return finalWrite;
    },
  };
}

/** @param {*} value @returns {*} */
function normalizedState(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
      || value.document === null || typeof value.document !== 'object'
      || Array.isArray(value.document) || typeof value.preset !== 'string'
      || value.preset.length === 0 || !Array.isArray(value.bypassed)
      || value.bypassed.length > (value.document.descriptor?.chain?.length ?? 0)
      || value.bypassed.some((/** @type {*} */ label) => typeof label !== 'string')
      || new Set(value.bypassed).size !== value.bypassed.length
      || typeof value.paused !== 'boolean') {
    throw new Error('invalid shader link state');
  }
  const snapshot = value.chainSnapshot;
  if (snapshot !== undefined && !supportedSnapshotSchema(snapshot?.schemaVersion))
    throw new Error(`unsupported shader snapshot version; expected ${SUPPORTED_SNAPSHOT_VERSIONS.join(' or ')}`);
  if (snapshot !== undefined
      && (typeof snapshot !== 'object'
        || !Array.isArray(snapshot.chain)
        || !Array.isArray(snapshot.parameters)
        || !Array.isArray(snapshot.modulation)
        || snapshot.modulation.some((/** @type {*} */ entry) => !entry || typeof entry !== 'object' || Array.isArray(entry))
        || snapshot.chain.some((/** @type {*} */ entry) => !entry || typeof entry !== 'object' || Array.isArray(entry))
        || snapshot.parameters.some((/** @type {*} */ entry) => !entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.name !== 'string')))
    throw new Error('invalid shader link snapshot');
  return {
    document: value.document,
    preset: value.preset,
    bypassed: [...value.bypassed],
    paused: value.paused,
    ...(snapshot === undefined ? {} : {chainSnapshot: snapshot}),
  };
}

/** @param {Uint8Array} bytes @returns {string} */
function base64Url(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** @param {string} encoded @returns {Uint8Array} */
function base64UrlBytes(encoded) {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('invalid shader link payload');
  const standard = encoded.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(standard + '='.repeat((4 - standard.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** @param {ReadableStream<Uint8Array>} stream @param {number} limit */
async function readBytes(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new Error('shader link state is too large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** @param {Uint8Array} bytes @param {'compress'|'decompress'} operation */
async function transform(bytes, operation) {
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const stream = new Blob([input]).stream().pipeThrough(operation === 'compress'
    ? new CompressionStream('gzip') : new DecompressionStream('gzip'));
  return readBytes(stream, MAX_STATE_BYTES);
}

/**
 * Encodes complete authoring state as a compressed versioned hash.
 * @param {*} state - Document, preset, bypasses, pause and optional runtime snapshot.
 * @returns {Promise<string>} The shader hash.
 * @throws {Error} If state is invalid or its encoded size exceeds the link limits.
 */
export async function encodeShaderStateHash(state) {
  const value = normalizedState(state);
  const compact = {
    d: value.document,
    p: value.preset,
    b: value.bypassed,
    a: value.paused,
    ...(value.chainSnapshot === undefined ? {} : {s: value.chainSnapshot}),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  if (bytes.length > MAX_STATE_BYTES) throw new Error('shader link state is too large');
  const compressed = await transform(bytes, 'compress');
  const payload = base64Url(compressed);
  if (payload.length > MAX_PAYLOAD_CHARS) throw new Error('shader link is too large');
  return `${PREFIX}${payload}`;
}

/**
 * Decodes a shader hash and validates its authoring-state shape.
 * @param {string} hash - The URL fragment.
 * @returns {Promise<*|null>} Authoring state, or null for an unrelated fragment.
 * @throws {Error} For an unsupported shader version, invalid payload/state or oversized state.
 */
export async function decodeShaderStateHash(hash) {
  const prefix = [PREFIX, LEGACY_PREFIX].find((prefix) => hash.startsWith(prefix));
  if (!prefix) {
    if (hash.startsWith('#shader=')) throw new Error('unsupported shader link version');
    return null;
  }
  const payload = hash.slice(prefix.length);
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_CHARS)
    throw new Error('invalid shader link payload');
  let compact;
  try {
    const bytes = await transform(base64UrlBytes(payload), 'decompress');
    const { parseShaderDocument, DEFAULT_LIMITS } =
      await import(COMPILER_URL);
    compact = parseShaderDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes), {
      bytes: MAX_STATE_BYTES,
      depth: DEFAULT_LIMITS.depth + 1,
      stringLength: MAX_STATE_BYTES,
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'shader link state is too large')
      throw error;
    throw new Error('invalid shader link payload', { cause: error });
  }
  return normalizedState({
    document: compact?.d,
    preset: compact?.p,
    bypassed: compact?.b,
    paused: compact?.a,
    ...(compact?.s === undefined ? {} : {chainSnapshot: compact.s}),
  });
}

/**
 * Replaces the current shader fragment while preserving path and query.
 * @param {string} hash - The encoded shader fragment.
 * @param {*} [win] - Browser location and history host.
 * @returns {boolean} Whether the URL was replaced; false when history is unavailable or refuses.
 */
export function replaceShaderStateHash(hash, win = globalThis) {
  if (!win.location || !win.history?.replaceState) return false;
  const path = `${win.location.pathname}${win.location.search}${hash}`;
  return replaceUrl(path, win);
}
