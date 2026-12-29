import { gzipSync } from "node:zlib";
import { CHAIN_STUDY, ENGINE_CATALOG, stripChip } from "../helpers/shader_document_harness.js";

/** @param {Object} harness @param {string} kind */
export function choosePlanar(harness, kind) {
  const select = stripChip(harness, 'sample').querySelector('.chain-chip-replace');
  select.value = `planar:${kind}`;
  select.dispatch('change');
}

/** @param {string} operator @param {string} param @param {string} option @returns {number} */
export const optionIndex = (operator, param, option) => JSON.parse(ENGINE_CATALOG).operators
  .find((entry) => entry.id === operator).params.find((entry) => entry.id === param)
  .values.indexOf(option);

/**
 * @param {Object} root - Element to search.
 * @param {string} tag - Tag name.
 * @param {string} label - `aria-label` value.
 * @returns {Object|undefined} The first matching element.
 */
export const byLabel = (root, tag, label) =>
  root.querySelectorAll(tag).find((element) => element.getAttribute('aria-label') === label);

/**
 * The chain study with a timed edge between its first two presets, which
 * differ in `camera.wander`.
 * @param {{easing?: string, roundTrip?: boolean}} [options] - Edge easing, and whether to add the return edge.
 * @returns {{document: Object, from: string, to: string}} The document and its two preset ids.
 */
export const transitionStudy = ({easing = 'LINEAR', roundTrip = false} = {}) => {
  const document = JSON.parse(CHAIN_STUDY);
  const [from, to] = document.preset_bank.choreography.generated_order;
  const pairs = roundTrip ? [[from, to], [to, from]] : [[from, to]];
  document.preset_bank.edges = pairs.map(([from, to]) => ({
    from, to, duration: 4, easing, path_policy: 'parallel',
  }));
  const preset = (id) => document.preset_bank.presets.find((entry) => entry.preset_id === id);
  preset(from).values['camera.wander'] = 0;
  preset(to).values['camera.wander'] = 0.5;
  return {document, from, to};
};

/**
 * @param {import('node:test').MockTracker} mock - Owner of the CompressionStream mock.
 * @returns {{started: Promise<void>, finished: Promise<void>, release: Function, restore: Function}}
 *   First flush signals and shared release gate.
 */
export function holdCompression(mock) {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const compression = mock.method(globalThis, 'CompressionStream', function () {
    const chunks = [];
    return new TransformStream({
      transform(chunk) { chunks.push(chunk); },
      async flush(controller) {
        started.resolve();
        await gate.promise;
        controller.enqueue(gzipSync(Buffer.concat(chunks)));
        finished.resolve();
      },
    });
  });
  return {
    started: started.promise,
    finished: finished.promise,
    release: gate.resolve,
    restore: () => compression.mock.restore(),
  };
}
