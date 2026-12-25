import { staticModuleGraph } from './module_graph.js';
const { ModuleWarmer: RealModuleWarmer, WARM_INTERVAL_MS, WARM_DEADLINE_MS, pageWarmer } =
  await import('../../src/segments/module_warmer.js');
const GRAPH = staticModuleGraph('src/segments/segment_worker.js').modules;
const GLUE = new TextEncoder().encode('new URL("holosphere_wasm.wasm?v=abc123", import.meta.url)');
function withGlue(dependencies) {
  if (!dependencies?.fetch) return dependencies;
  const fetch = dependencies.fetch;
  return { ...dependencies, fetch: (url, options) => {
    const response = fetch(url, options);
    if (!url.pathname.endsWith('/generated/holosphere_wasm.js')) return response;
    return response.then((value) => ({ ...value, arrayBuffer: async () => {
      await value.arrayBuffer();
      return GLUE.buffer;
    } }));
  } };
}
/**
 * Module warmer that swaps versioned glue in for the body an injected `fetch`
 * returns for `holosphere_wasm.js`, ignoring the suite's own bytes.
 */
class ModuleWarmer extends RealModuleWarmer {
  warm(dependencies) { return super.warm(withGlue(dependencies)); }
}
/**
 * Warms the page's shared warmer with the same glue substitution as `ModuleWarmer`.
 * @param {Object} [dependencies] - `ModuleWarmer.warm` dependencies.
 * @returns {Promise<void>} Warm completion.
 */
const warmModules = (dependencies) => pageWarmer.warm(withGlue(dependencies));

const EMPTY_WASM = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
/** @param {Function} warm @param {string} path @returns {Promise<void>} Warm completion. */
export function warmEmptyModules(warm, path) {
  return warm({
    baseUrl: `http://localhost:8000/${path}`,
    minIntervalMs: 0,
    fetch: () => Promise.resolve({ arrayBuffer: () => Promise.resolve(EMPTY_WASM.buffer) }),
  });
}

export { ModuleWarmer, warmModules, pageWarmer, GRAPH, WARM_INTERVAL_MS, WARM_DEADLINE_MS, EMPTY_WASM };
