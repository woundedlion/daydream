import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const candidates = process.env.HOLOSPHERE_ENGINE_DIR
  ? [resolve(repo, process.env.HOLOSPHERE_ENGINE_DIR)]
  : ['engine', '../Holosphere', '../pov'].map((path) => resolve(repo, path));
/** Engine checkout, or undefined when discovery finds none. An invalid explicit HOLOSPHERE_ENGINE_DIR throws. */
export const engineRoot = candidates.find(
  (path) => existsSync(resolve(path, 'scripts/shader_workbench.mjs')));
if (process.env.HOLOSPHERE_ENGINE_DIR && !engineRoot) {
  throw new Error(`HOLOSPHERE_ENGINE_DIR does not resolve a Holosphere checkout: ${candidates[0]}`);
}
export const engineMissing = `no Holosphere checkout found in ${candidates.join(', ')}`;
/** Skip reason, or false when a checkout was found or HOLOSPHERE_ENGINE_REQUIRED=1 requires one. */
export const engineSkip = engineRoot || process.env.HOLOSPHERE_ENGINE_REQUIRED === '1' ? false : engineMissing;

export const enginePin = readFileSync(resolve(repo, 'generated/holosphere_wasm.sha'), 'utf8').trim();

/** @param {string[]} args */
function engineGit(args) {
  assert.ok(engineRoot, engineMissing);
  assert.match(enginePin, /^[0-9a-f]{40}$/, 'Reinstall the engine from a clean tree.');
  return execFileSync('git', ['-C', engineRoot, ...args], { encoding: 'utf8' });
}

/**
 * Reads normalized source at the installed engine revision.
 * @param {string} path - Path below the engine root.
 * @returns {string} Source text with LF line endings.
 */
export function engineFileAtPin(path) {
  return engineGit(['show', `${enginePin}:${path}`]).replaceAll('\r\n', '\n');
}

/**
 * Lists the files directly in a directory at the installed engine revision.
 * @param {string} path - Directory below the engine root.
 * @returns {string[]} File names without the directory prefix.
 */
export function engineFilesAtPin(path) {
  return engineGit(['ls-tree', '-z', '--format=%(objecttype) %(path)', `${enginePin}:${path}`])
    .split('\0').filter((entry) => entry.startsWith('blob ')).map((entry) => entry.slice(5));
}
