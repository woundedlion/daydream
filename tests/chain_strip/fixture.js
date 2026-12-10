import { fakeElement } from "../helpers/fake_dom.js";
import { CATALOG, chipByLabel, bandFor, paramsOf } from "../helpers/chain_strip_harness.js";
import { STUDY_CHAIN } from "../helpers/chain_study.js";

export const PROJECT = STUDY_CHAIN.findIndex((entry) => entry.label === 'project');
export const SAMPLE = STUDY_CHAIN.findIndex((entry) => entry.label === 'sample');

/** @param {string} label @returns {string} The catalog name of the study stage's operator. */
export const operatorName = (label) => CATALOG.operators.find((operator) =>
  operator.id === STUDY_CHAIN.find((entry) => entry.label === label).operator).name;

/**
 * Makes every element the harness creates report `width`, and replaces
 * `documentElement` with a 1280-px-wide viewport.
 * @param {Object} h - A strip harness.
 * @param {number} width - Width every created element reports.
 * @returns {void}
 * @details The fake's getBoundingClientRect derives its width from offsetWidth.
 */
export const measureNewElements = (h, width) => {
  h.doc.documentElement = { clientWidth: 1280 };
  h.doc.createElement = (/** @type {string} */ tag) => {
    const node = fakeElement(tag);
    node.offsetWidth = width;
    return node;
  };
};

/**
 * Measures every created element at one unconstrained height, capped by the
 * max-height the strip writes: a max-height only ever shrinks a box.
 * @param {Object} h - A strip harness.
 * @param {number} height - The unconstrained height.
 * @returns {void}
 */
export const measureNewHeights = (h, height) => {
  const createElement = h.doc.createElement;
  h.doc.createElement = (/** @type {string} */ tag) => {
    const node = createElement.call(h.doc, tag);
    Object.defineProperty(node, 'offsetHeight', {
      get: () => {
        const cap = Number.parseFloat(node.style.maxHeight);
        return Number.isFinite(cap) ? Math.min(height, cap) : height;
      },
    });
    return node;
  };
};

export const rect = (top, height = 30, left = 10, width = 200) => ({
  top, bottom: top + height, left, right: left + width, width, height,
});

export const dragGeometry = (h, carrier = 'sphere', labels = ['camera', 'lens']) => {
  const band = bandFor(h, carrier);
  band.getBoundingClientRect = () => rect(0, 140);
  for (const [index, label] of labels.entries()) {
    const top = 20 + index * 50;
    const chip = chipByLabel(h, label);
    chip.getBoundingClientRect = () => rect(top);
    chip.querySelector('.chain-chip-header').getBoundingClientRect = () => rect(top, 20);
  }
  const viewport = h.container.querySelector('.chain-strip-viewport');
  viewport.getBoundingClientRect = () => rect(0, 200);
  viewport.clientHeight = viewport.scrollHeight = 200;
};

export const dragPointer = (clientY, extra = {}) => ({
  clientX: 20, clientY, pointerId: 7, isPrimary: true, button: 0, ...extra,
});

export const renameIn = (h, label) =>
  paramsOf(h, label).querySelector('.chain-chip-rename');
