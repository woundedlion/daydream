/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * The palette tool's OKLCH hue-key wheel: its gamut raster, key markers and
 * labels, and the pointer and keyboard arithmetic that moves a key.
 */

import { linearToSrgbByte } from '../../shared/color.js';
import { wrapTurns } from './palette_controls.js';

/**
 * Fills a three-element array in place.
 * @param {number[]} out - Destination array.
 * @param {number} r - First component.
 * @param {number} g - Second component.
 * @param {number} b - Third component.
 * @returns {number[]} out
 */
function writeTriple(out, r, g, b) {
  out[0] = r;
  out[1] = g;
  out[2] = b;
  return out;
}

/**
 * Converts an OKLCH color to linear sRGB, unclamped so the caller can see which
 * side of the gamut a channel fell off.
 * @param {number} lightness - OKLCH L, nominally in [0, 1].
 * @param {number} chroma - OKLCH C.
 * @param {number} turns - OKLCH hue, in turns.
 * @param {number[]} [out] - Filled in place and returned.
 * @returns {number[]} Linear [R, G, B]; a channel outside [0, 1] is out of gamut.
 */
export function oklchLinearRgb(lightness, chroma, turns, out = [0, 0, 0]) {
  const angle = turns * Math.PI * 2;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const lRoot = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = lightness - 0.0894841775 * a - 1.291485548 * b;
  const l = lRoot * lRoot * lRoot;
  const m = mRoot * mRoot * mRoot;
  const s = sRoot * sRoot * sRoot;
  return writeTriple(out,
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
}

/**
 * @param {number[]} rgb - Linear RGB channels.
 * @returns {boolean} Whether the channels meet the engine's gamut slack.
 */
export function linearRgbInGamut(rgb) {
  return rgb[0] >= -1e-4 && rgb[0] <= 1.0001
    && rgb[1] >= -1e-4 && rgb[1] <= 1.0001
    && rgb[2] >= -1e-4 && rgb[2] <= 1.0001;
}

/**
 * Estimates the widest sRGB-gamut chroma at one lightness by bisecting 360
 * sampled hues. Uses the engine's 1e-4 channel slack and 2e-5 chroma margin.
 * @param {number} lightness - OKLCH L to search at.
 * @returns {number} The largest sampled chroma, minus the margin.
 */
export function maxSrgbGamutChroma(lightness) {
  lightness = Math.max(0, Math.min(1, lightness));
  if (lightness === 0 || lightness === 1) return 0;
  const hueSamples = 360;
  const searchIterations = 12;
  const chromaLimit = 0.5;
  let maximum = 0;
  const rgb = [0, 0, 0];

  for (let hue = 0; hue < hueSamples; hue++) {
    let low = 0;
    let high = chromaLimit;
    for (let iteration = 0; iteration < searchIterations; iteration++) {
      const chroma = (low + high) * 0.5;
      oklchLinearRgb(lightness, chroma, hue / hueSamples, rgb);
      const inGamut = linearRgbInGamut(rgb);
      if (inGamut) low = chroma;
      else high = chroma;
    }
    maximum = Math.max(maximum, low - 2e-5);
  }
  return maximum;
}

/**
 * @typedef {{baseTurns: number, offsets: number[]}} HueKeyState
 *   The wheel's keys: the first key's wrapped turn and every key's signed offset
 *   from it.
 */

/**
 * @typedef {object} HueKeyLabel
 * @property {string} text - The drawn caption.
 * @property {number} width - Box width, including both paddings.
 * @property {number} height - Box height.
 * @property {number} paddingX - Inset the caption is drawn at.
 * @property {number} x - Box left in unscaled wheel units.
 * @property {number} y - Box top in unscaled wheel units.
 */

/** Key captions, in key order. */
export const HUE_KEY_NAMES = Object.freeze(['A', 'B', 'C', 'D']);

/**
 * Grab radius around a key marker in unscaled wheel units.
 */
export const HUE_KEY_GRAB_RADIUS = 23;

// Slate-900, outside the gamut.
const BACKDROP = Object.freeze([15, 23, 42]);
/**
 * Gamut raster radius, as a fraction of the canvas's shorter side.
 */
export const RASTER_RADIUS = 0.47;
const MARKER_RADIUS = 0.405;
const MARKER_DOT_RADIUS = 8;
const LABEL_FONT = '700 20px Inter, sans-serif';
const LABEL_HEIGHT = 28;
const LABEL_PADDING_X = 7;
const LABEL_INSET = 18;
/**
 * Quantized lightness keys for the raster cache.
 */
export const LIGHTNESS_STEPS = 64;

/**
 * Paints the OKLCH gamut slice at one lightness into an RGBA pixel buffer: hue
 * around the wheel, chroma out from the center, with the rim scaled to the
 * sampled maximum from maxSrgbGamutChroma().
 * @param {Uint8ClampedArray|number[]} data - RGBA bytes, `width * height * 4` long, filled in place.
 * @param {number} width - Raster width, in pixels.
 * @param {number} height - Raster height, in pixels.
 * @param {number} lightness - OKLCH L the slice is taken at.
 * @returns {void}
 */
export function paintHueWheelRaster(data, width, height, lightness) {
  const radius = Math.min(width, height) * RASTER_RADIUS;
  const centerX = width * 0.5;
  const centerY = height * 0.5;
  const maximumChroma = Math.max(0.001, maxSrgbGamutChroma(lightness));
  const chromaPerPixel = maximumChroma / radius;
  const turnsPerRadian = 1 / (Math.PI * 2);
  const rgb = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    const dy = y + 0.5 - centerY;
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - centerX;
      const distance = Math.hypot(dx, dy);
      const offset = (y * width + x) * 4;
      let inGamut = false;
      if (distance <= radius) {
        oklchLinearRgb(lightness, distance * chromaPerPixel,
          wrapTurns(Math.atan2(-dy, dx) * turnsPerRadian), rgb);
        inGamut = linearRgbInGamut(rgb);
      }
      for (let channel = 0; channel < 3; channel++) {
        data[offset + channel] = inGamut
          ? linearToSrgbByte(rgb[channel])
          : BACKDROP[channel];
      }
      data[offset + 3] = 255;
    }
  }
}

/**
 * Where each hue key's marker sits on the wheel.
 * @param {HueKeyState} state - The keys.
 * @param {number} width - Canvas width, in pixels.
 * @param {number} height - Canvas height, in pixels.
 * @returns {Array<{x: number, y: number}>} Marker centers, in key order.
 */
export function hueKeyMarkerPoints(state, width, height) {
  const centerX = width * 0.5;
  const centerY = height * 0.5;
  const radius = Math.min(width, height) * MARKER_RADIUS;
  return state.offsets.map((offset) => {
    const angle = (state.baseTurns + offset) * Math.PI * 2;
    return {
      x: centerX + Math.cos(angle) * radius,
      y: centerY - Math.sin(angle) * radius,
    };
  });
}

/**
 * Every key's hue as the label reports it.
 * @param {HueKeyState} state - The keys.
 * @returns {number[]} Each key's hue in whole degrees, in [0, 360).
 */
export function hueKeyDegrees(state) {
  return state.offsets.map((offset) =>
    Math.round(wrapTurns(state.baseTurns + offset) * 360) % 360);
}

/**
 * Lays out one caption per key: beside its marker, inside the canvas, and
 * pushed clear of any earlier box it would overlap.
 * @param {Array<{x: number, y: number}>} points - Marker centers, in key order.
 * @param {number[]} degrees - Each key's hue, in whole degrees.
 * @param {object} bounds - Where the boxes must fit.
 * @param {number} bounds.width - Canvas width, in pixels.
 * @param {number} bounds.height - Canvas height, in pixels.
 * @param {(text: string) => number} bounds.measure - Caption width under the drawing font.
 * @returns {HueKeyLabel[]} The boxes, in key order.
 */
export function hueKeyLabelBoxes(points, degrees, { width, height, measure }) {
  const centerX = width * 0.5;
  const labels = points.map((point, index) => {
    const text = `${HUE_KEY_NAMES[index]} ${degrees[index]}°`;
    const boxWidth = measure(text) + LABEL_PADDING_X * 2;
    const preferredX = point.x < centerX ? point.x + 13 : point.x - boxWidth - 13;
    return {
      text,
      width: boxWidth,
      height: LABEL_HEIGHT,
      paddingX: LABEL_PADDING_X,
      x: Math.max(LABEL_INSET,
        Math.min(width - boxWidth - LABEL_INSET, preferredX)),
      y: Math.max(LABEL_INSET,
        Math.min(height - LABEL_HEIGHT - LABEL_INSET,
          point.y - LABEL_HEIGHT * 0.5)),
    };
  });

  separateLabels(labels);
  const bottom = Math.max(...labels.map((label) => label.y + label.height));
  const shift = Math.max(0, bottom - height + LABEL_INSET);
  for (const label of labels) label.y = Math.max(LABEL_INSET, label.y - shift);
  // The lift clamps each box on its own, which can close a gap it had opened.
  separateLabels(labels);
  return labels;
}

/**
 * Pushes each box below every earlier box it would overlap, top-down.
 * @param {HueKeyLabel[]} labels - The boxes, moved in place.
 * @returns {void}
 */
function separateLabels(labels) {
  const sorted = [...labels].sort((left, right) => left.y - right.y);
  for (let index = 1; index < sorted.length; index++) {
    for (let prior = 0; prior < index; prior++) {
      const horizontalOverlap =
        sorted[index].x < sorted[prior].x + sorted[prior].width &&
        sorted[index].x + sorted[index].width > sorted[prior].x;
      if (horizontalOverlap)
        sorted[index].y = Math.max(sorted[index].y,
          sorted[prior].y + sorted[prior].height + 2);
    }
  }
}

/**
 * The hue a point on the wheel names.
 * @param {number} x - Canvas x, in pixels.
 * @param {number} y - Canvas y, in pixels.
 * @param {number} width - Canvas width, in pixels.
 * @param {number} height - Canvas height, in pixels.
 * @returns {number} The hue, nominally in [0, 1); rounding near the seam may yield 1.
 */
export function wheelTurnAt(x, y, width, height) {
  return wrapTurns(
    Math.atan2(height * 0.5 - y, x - width * 0.5) / (Math.PI * 2));
}

/**
 * Takes a viewport point to the canvas' own pixel grid, which a CSS-scaled
 * canvas does not share with its display box.
 * @param {number} clientX - Viewport x.
 * @param {number} clientY - Viewport y.
 * @param {{left: number, top: number, width: number, height: number}} rect - The canvas' padding box, which is where the bitmap is drawn.
 * @param {number} width - Canvas width, in pixels.
 * @param {number} height - Canvas height, in pixels.
 * @returns {{x: number, y: number}} The point, in canvas pixels.
 */
export function canvasPoint(clientX, clientY, rect, width, height) {
  return {
    x: (clientX - rect.left) * width / rect.width,
    y: (clientY - rect.top) * height / rect.height,
  };
}

/**
 * How far one arrow-key press moves a hue key.
 * @param {string} key - KeyboardEvent key.
 * @param {boolean} shiftKey - Whether Shift was held, which nudges ten times as far.
 * @returns {?number} The signed travel, in turns, or null for keys the wheel leaves alone.
 */
export function hueKeyNudgeTurns(key, shiftKey) {
  const direction = key === 'ArrowLeft' || key === 'ArrowDown' ? -1
    : key === 'ArrowRight' || key === 'ArrowUp' ? 1 : 0;
  if (direction === 0) return null;
  return direction * (shiftKey ? 10 : 1) / 360;
}

/** Widest a key may miss a hue and still be read as holding it, in turns. */
const HANDOFF_TURN_EPSILON = 1e-9;

/**
 * Which key of `next` holds the hue key `index` of `previous` holds.
 * @param {HueKeyState} previous - The keys the wheel drew.
 * @param {HueKeyState} next - The keys replacing them.
 * @param {number} index - Index into the drawn keys.
 * @returns {?number} The index into `next`, or null when no key kept that hue.
 */
function resampledHueKey(previous, next, index) {
  if (index < 0 || index >= previous.offsets.length) return null;
  const turn = previous.baseTurns + previous.offsets[index];
  const preferred = previous.offsets.length === next.offsets.length || index === 0 ? index
    : index === previous.offsets.length - 1 ? next.offsets.length - 1 : -1;
  const matches = (/** @type {number} */ offset) =>
    Math.abs(next.baseTurns + offset - turn) <= HANDOFF_TURN_EPSILON;
  if (preferred >= 0 && matches(next.offsets[preferred])) return preferred;
  const match = next.offsets.findIndex(matches);
  return match < 0 ? null : match;
}

/**
 * Carries the selected and grabbed key through a resample onto another key set.
 * A key survives only where the new set still holds its hue, at that key's
 * index: a two-key wheel's second key becomes the third of three.
 * @param {HueKeyState} previous - The keys the wheel drew.
 * @param {HueKeyState} next - The keys replacing them.
 * @param {number} selectedKey - Index the wheel had selected.
 * @param {?number} activeKey - Index the pointer had grabbed, or null.
 * @returns {{selectedKey: number, activeKey: ?number, kept: boolean}} The
 *   surviving indices, and whether both survived.
 */
export function hueKeyHandoff(previous, next, selectedKey, activeKey) {
  const selected = resampledHueKey(previous, next, selectedKey);
  const grabbed = activeKey === null
    ? null : resampledHueKey(previous, next, activeKey);
  return {
    selectedKey: selected === null
      ? Math.min(selectedKey, next.offsets.length - 1) : selected,
    activeKey: grabbed,
    kept: selected !== null && (activeKey === null || grabbed !== null),
  };
}

/**
 * Builds the hue-key wheel painter, which owns the gamut raster cache.
 *
 * The raster is rebuilt when quantized lightness or backing-store dimensions
 * change. Other control changes reuse it.
 * @param {object} opts - Painter context.
 * @param {HTMLCanvasElement} opts.canvas - The wheel canvas.
 * @param {CanvasRenderingContext2D} opts.ctx - Its 2D context.
 * @returns {{draw: (view: {lightness: number, state: HueKeyState, activeKey: ?number, selectedKey: number}) => {points: Array<{x: number, y: number}>, degrees: number[], scale: number}}}
 *   The painter; draw reports the markers it drew and the hues it labelled them with.
 */
export function createHueKeyWheelPainter({ canvas, ctx }) {
  const logicalWidth = canvas.width;
  const logicalHeight = canvas.height;
  /** @type {ImageData?} */
  let raster = null;
  /** @type {number?} */
  let rasterLightness = null;

  /**
   * @param {HueKeyLabel} label - The box to draw.
   * @returns {void}
   */
  function drawLabel(label) {
    const { text, width, height, paddingX, x, y } = label;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.fillRect(x, y, width, height);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, width, height);
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + paddingX, y + height * 0.5);
  }

  return {
    draw({ lightness, state, activeKey, selectedKey }) {
      const ratio = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
      if (canvas.clientWidth && canvas.clientHeight) {
        const width = Math.round(canvas.clientWidth * ratio);
        const height = Math.round(canvas.clientHeight * ratio);
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          raster = null;
        }
      }
      const width = logicalWidth;
      const height = logicalHeight;
      const scaleX = canvas.width / width;
      const scaleY = canvas.height / height;
      const quantized = Math.round(lightness * LIGHTNESS_STEPS) / LIGHTNESS_STEPS;
      if (!raster || rasterLightness !== quantized) {
        raster = ctx.createImageData(canvas.width, canvas.height);
        paintHueWheelRaster(raster.data, canvas.width, canvas.height, quantized);
        rasterLightness = quantized;
      }
      ctx.putImageData(raster, 0, 0);
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

      const points = hueKeyMarkerPoints(state, width, height);
      const selected = Math.min(selectedKey, points.length - 1);
      const degrees = hueKeyDegrees(state);
      ctx.font = LABEL_FONT;
      const labels = hueKeyLabelBoxes(points, degrees, {
        width, height, measure: (text) => ctx.measureText(text).width,
      });

      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
      ctx.lineWidth = 2;
      ctx.stroke();

      points.forEach((point, index) => {
        ctx.beginPath();
        ctx.arc(point.x, point.y, MARKER_DOT_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = '#0F172A';
        ctx.fill();
        const highlighted = index === activeKey || index === selected;
        ctx.strokeStyle = highlighted ? '#60A5FA' : '#FFFFFF';
        ctx.lineWidth = highlighted ? 4 : 2;
        ctx.stroke();
      });
      labels.forEach(drawLabel);

      return { points: points.map(({ x, y }) => ({ x: x * scaleX, y: y * scaleY })),
        degrees, scale: Math.max(scaleX, scaleY) };
    },
  };
}

/**
 * Finds the hue-wheel key marker a pointer is over.
 * @param {number} x - Pointer x, in the space the marker points are given in.
 * @param {number} y - Pointer y, in the same space.
 * @param {Array<{x:number, y:number}>} points - Marker centers, in key order.
 * @param {number} radius - Grab radius around a marker.
 * @returns {?number} Index of the closest marker within `radius`, the later of
 *   two equally close ones, or null over blank wheel space.
 */
export function hitTestHueKeyMarker(x, y, points, radius) {
  let nearest = null;
  let nearestDistance = radius;
  for (let index = 0; index < points.length; index++) {
    const distance = Math.hypot(x - points[index].x, y - points[index].y);
    if (distance <= nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }
  return nearest;
}
