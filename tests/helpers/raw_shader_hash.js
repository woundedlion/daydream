import { gzipSync } from 'node:zlib';

/**
 * @param {string} json Compact shader state, including malformed input.
 * @returns {string} Shader hash without state validation.
 */
export function rawShaderHash(json) {
  return '#shader=v3.' + gzipSync(json).toString('base64url');
}
