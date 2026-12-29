/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** @typedef {{sha256: string, builtAt: string, revision: string}} WasmBuild */

/**
 * Shows the installed WASM build identity without instantiating the engine.
 * @param {HTMLElement} badge
 * @param {() => Promise<object>} [load]
 */
export async function showWasmBuild(badge, load = () => import('../../generated/holosphere_wasm.js')) {
  try {
    const loader = await load();
    const build = 'wasmBuild' in loader ? /** @type {WasmBuild} */ (loader.wasmBuild) : null;
    if (build && /^[a-f0-9]{64}$/.test(build.sha256)) {
      const timestamp = new Date(build.builtAt).toISOString();
      const time = badge.ownerDocument.createElement('time');
      time.dateTime = timestamp;
      time.textContent = timestamp.slice(0, 16).replace('T', ' ') + ' UTC';
      badge.title = [
        'WASM SHA-256 ' + build.sha256,
        'Built ' + timestamp,
        ...(build.revision ? ['Holosphere ' + build.revision] : []),
      ].join('\n');
      const details = badge.ownerDocument.createElement('span');
      details.className = 'visually-hidden';
      details.textContent = badge.title;
      badge.replaceChildren('WASM ' + build.sha256.slice(0, 12) + ' · ', time, ' ', details);
      return;
    }
  } catch {
    // The build label is independent of the page's engine loading and errors.
  } finally {
    badge.hidden = false;
  }
  badge.textContent = 'WASM build info unavailable';
}

const badge = globalThis.document?.getElementById('wasm-build');
if (badge) void showWasmBuild(badge);
