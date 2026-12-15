import { fakeContext, withPixelRatio } from './helpers/fake_canvas.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createColorStripPainter, drawWaveGraph,
} from '../src/workbench/palettes/palette_canvas.js';
import { waveGraphBand } from '../src/workbench/palettes/palette_math.js';
import { linearToSrgbFloat } from '../src/shared/color.js';

/**
 * Document double whose createElement('canvas') yields an offscreen canvas
 * carrying its own recording context.
 * @returns {{doc: Object, created: Array<Object>}} The document and the canvases it made.
 */
function fakeDoc() {
  const created = [];
  const doc = {
    createElement(tag) {
      assert.equal(tag, 'canvas', 'the strip cache is an offscreen canvas');
      const ctx = fakeContext();
      const canvas = { width: 0, height: 0, ctx, getContext: () => ctx };
      created.push(canvas);
      return canvas;
    },
  };
  return { doc, created };
}

/**
 * Palette double counting the samples each painter takes.
 * @returns {Object} The palette, with `getCalls` and `channelCalls` tallies.
 */
function fakePalette() {
  return {
    getCalls: 0,
    channelCalls: 0,
    get(t) { this.getCalls++; return [t, t * 0.5, 1 - t]; },
    getChannelValues(t) { this.channelCalls++; return [t, 1 - t, 2 * t - 0.5]; },
  };
}

/**
 * A strip painter over a fresh canvas.
 * @param {number} [width] - Canvas width.
 * @param {number} [height] - Canvas height.
 * @returns {Object} The painter plus the doubles it draws through.
 */
function stripSetup(width = 8, height = 4) {
  const canvas = { width, height };
  const ctx = fakeContext();
  const { doc, created } = fakeDoc();
  const palette = fakePalette();
  const painter = createColorStripPainter({ canvas, ctx, doc });
  return { painter, canvas, ctx, doc, created, palette };
}

const opNames = (ctx) => ctx.ops.map(([name]) => name);

test('the strip bakes its gradient once and reuses it for later frames', () => {
  const { painter, palette, created } = stripSetup(8, 4);
  painter.draw(palette);
  assert.equal(created.length, 1, 'one offscreen cache canvas');
  assert.equal(palette.getCalls, 8, 'the gradient samples one color per column');

  painter.draw(palette);
  painter.draw(palette);
  assert.equal(palette.getCalls, 8, 'redrawing must not re-evaluate the palette');
  assert.equal(created.length, 1, 'the cache canvas is reused');
});
test('invalidate forces the next draw to re-evaluate the palette', () => {
  const { painter, palette, created } = stripSetup(8, 4);
  painter.draw(palette);
  painter.invalidate();
  painter.draw(palette);
  assert.equal(palette.getCalls, 16, 'the palette changed, so the gradient must be rebuilt');
  assert.equal(created.length, 1, 'an unchanged size reuses the cache canvas');
});

test('a canvas resize rebuilds the cache without an explicit invalidate', () => {
  const { painter, canvas, palette, created } = stripSetup(8, 4);
  painter.draw(palette);
  canvas.width = 16;
  painter.draw(palette);
  assert.equal(created.length, 2, 'a stale-size cache would blit at the wrong scale');
  assert.deepEqual([created[1].width, created[1].height], [16, 1]);
  assert.equal(palette.getCalls, 8 + 16);
});

// A column is one flat color all the way down, so only the width changes what
// the gradient holds; the blit stretches the one row over the strip.
test('a height-only resize keeps the baked gradient', () => {
  const { painter, canvas, palette, created } = stripSetup(8, 4);
  painter.draw(palette);
  canvas.height = 64;
  painter.draw(palette);
  assert.equal(created.length, 1, 'the cache does not depend on the strip height');
  assert.equal(palette.getCalls, 8);
});

test('the baked gradient carries the sRGB-encoded palette, opaque, one row tall', () => {
  const { painter, palette, created } = stripSetup(4, 2);
  painter.draw(palette);
  const image = created[0].ctx.painted;
  assert.equal(image.height, 1, 'a flat column needs one pixel, not one per row');

  const width = 4;
  for (let x = 0; x < width; x++) {
    const t = x / (width - 1);
    const expected = [t, t * 0.5, 1 - t]
      .map((v) => Math.round(linearToSrgbFloat(Math.max(0, Math.min(1, v))) * 255));
    const i = x * 4;
    assert.deepEqual([image.data[i], image.data[i + 1], image.data[i + 2]], expected,
      `column ${x} is not the sRGB-encoded palette color`);
    assert.equal(image.data[i + 3], 255, 'the strip must be opaque');
  }
});

test('the strip samples the visible phase window', () => {
  const { painter, palette, created } = stripSetup(5, 2);
  painter.draw(palette, null, { start: 0.2, end: 0.6 });

  const { data } = created[0].ctx.painted;
  const red = (column) => data[column * 4];
  assert.equal(red(0), Math.round(linearToSrgbFloat(0.2) * 255));
  assert.equal(red(4), Math.round(linearToSrgbFloat(0.6) * 255));
});

test('changing the visible phase window rebuilds the strip cache', () => {
  const { painter, palette } = stripSetup(8, 4);
  painter.draw(palette);
  painter.draw(palette, null, { start: 0.25, end: 0.75 });
  assert.equal(palette.getCalls, 16);
});

test('the strip fits its backing buffer to the displayed size and pixel density', (t) => {
  const canvas = { width: 1024, height: 100, clientWidth: 400, clientHeight: 96 };
  const ctx = fakeContext();
  const { doc, created } = fakeDoc();
  const palette = fakePalette();
  const painter = createColorStripPainter({ canvas, ctx, doc });
  withPixelRatio(t, 2);
  painter.draw(palette);

  assert.deepEqual([canvas.width, canvas.height], [800, 192]);
  assert.deepEqual(ctx.ops[0], ['setTransform', 2, 0, 0, 2, 0, 0]);
  assert.deepEqual([created[0].width, created[0].height], [800, 1],
    'the gradient must be baked at the backing store width, not the CSS width');
  assert.equal(palette.getCalls, 800, 'the strip samples one color per device pixel');
  assert.deepEqual(ctx.ops[1], ['drawImage', created[0], 0, 0, 400, 96],
    'the gradient must be blitted over the CSS-pixel box the transform scales by');
});

test('repeated strip draws leave an unlaid-out canvas its own size', (t) => {
  const { painter, canvas, ctx, palette } = stripSetup(2048, 512);
  withPixelRatio(t, 2);
  for (let i = 0; i < 5; i++) painter.draw(palette);

  assert.deepEqual([canvas.width, canvas.height], [2048, 512],
    'the backing store must not compound the pixel ratio on every draw');
  assert.deepEqual(ctx.ops[1].slice(4), [1024, 256],
    'the drawn area is the backing store read back in CSS pixels');
});

test('a selection overlay is drawn only when one is passed, in either drag direction', () => {
  const { painter, ctx, palette } = stripSetup(10, 4);
  painter.draw(palette);
  assert.ok(!opNames(ctx).includes('fillRect'), 'no selection means no overlay');

  ctx.ops.length = 0;
  painter.draw(palette, { start: 0.2, end: 0.7 });
  const forward = ctx.ops.filter(([n]) => n === 'fillRect' || n === 'strokeRect');
  assert.deepEqual(forward, [['fillRect', 2, 0, 5, 4], ['strokeRect', 2, 0, 5, 4]]);

  ctx.ops.length = 0;
  painter.draw(palette, { start: 0.7, end: 0.2 });
  const backward = ctx.ops.filter(([n]) => n === 'fillRect' || n === 'strokeRect');
  assert.deepEqual(backward, forward, 'a backwards drag must select the same span');
});

test('the wave graph samples every column once for all three channels', () => {
  const canvas = { width: 32, height: 100 };
  const ctx = fakeContext();
  const palette = fakePalette();
  drawWaveGraph({ canvas, ctx, palette });
  assert.equal(palette.channelCalls, 32,
    'one getChannelValues per column — a per-channel pass would triple the LUT work');
  assert.equal(palette.getCalls, 0, 'the graph plots channel values, not colors');
});

test('the wave graph fits its backing buffer to the displayed size and pixel density', (t) => {
  const canvas = { width: 1024, height: 300, clientWidth: 400, clientHeight: 120 };
  const ctx = fakeContext();
  const palette = fakePalette();
  withPixelRatio(t, 2);
  drawWaveGraph({ canvas, ctx, palette });

  assert.deepEqual([canvas.width, canvas.height], [800, 240]);
  assert.deepEqual(ctx.ops[0], ['setTransform', 2, 0, 0, 2, 0, 0]);
  assert.deepEqual(ctx.ops[1], ['fillRect', 0, 0, 400, 120]);
  assert.equal(palette.channelCalls, 400);
});

test('repeated wave-graph draws leave an unlaid-out canvas its own size', (t) => {
  const canvas = { width: 2048, height: 512 };
  const ctx = fakeContext();
  withPixelRatio(t, 2);
  for (let i = 0; i < 5; i++) drawWaveGraph({ canvas, ctx, palette: fakePalette() });

  assert.deepEqual([canvas.width, canvas.height], [2048, 512],
    'the backing store must not compound the pixel ratio on every draw');
  assert.deepEqual(ctx.ops[1], ['fillRect', 0, 0, 1024, 256],
    'the drawn area is the backing store read back in CSS pixels');
});

test('the wave graph paints its opaque background first', () => {
  const canvas = { width: 16, height: 100 };
  const ctx = fakeContext();
  drawWaveGraph({ canvas, ctx, palette: fakePalette() });

  assert.deepEqual(ctx.ops.filter(([name]) => name !== 'setTransform')[0], ['fillRect', 0, 0, 16, 100],
    'the opaque background is the first paint; nothing clears ahead of it');

});

test('the wave graph marks band edges and clamp reference lines', () => {
  const canvas = { width: 16, height: 100 };
  const ctx = fakeContext();
  drawWaveGraph({ canvas, ctx, palette: fakePalette() });

  const { yTop, yBottom, toY } = waveGraphBand(100);
  const moves = ctx.ops.filter(([n]) => n === 'moveTo').map(([, x, y]) => [x, y]);
  assert.ok(moves.some(([x, y]) => x === 0 && y === yTop), 'the value band top edge is missing');
  assert.ok(moves.some(([x, y]) => x === 0 && y === yBottom), 'the value band bottom edge is missing');
  assert.ok(moves.some(([x, y]) => x === 0 && y === 50), 'the 0.5 reference line is missing');
  for (const value of [0, 1]) {
    assert.ok(moves.some(([x, y]) => x === 0 && y === toY(value)));
    assert.ok(ctx.ops.some(([n, x, y]) => n === 'lineTo' && x === 16 && y === toY(value)));
  }

});

test('the wave graph strokes channels in RGB order', () => {
  const canvas = { width: 16, height: 100 };
  const ctx = fakeContext();
  drawWaveGraph({ canvas, ctx, palette: fakePalette() });

  const strokes = ctx.ops.filter(([n]) => n === 'stroke').map(([, style, w]) => [style, w]);
  const channels = strokes.slice(-3);
  channels.forEach(([style], index) => {
    const rgb = [1, 3, 5].map((at) => parseInt(style.slice(at, at + 2), 16));
    assert.equal(rgb.indexOf(Math.max(...rgb)), index,
      'the three channel curves must be stroked in R, G, B order');
  });
  assert.ok(channels.every(([, width]) => width === channels[0][1]),
    'the three curves share one stroke width');

});

test('the wave graph fills only its uniform background', () => {
  const canvas = { width: 16, height: 100 };
  const ctx = fakeContext();
  drawWaveGraph({ canvas, ctx, palette: fakePalette() });

  const fills = ctx.ops.filter(([n]) => n === 'fillRect');
  assert.deepEqual(fills, [
    ['fillRect', 0, 0, 16, 100],
  ], 'the graph should have only its uniform background');
});

test('the wave graph plots each channel through the shared value-to-y map', () => {
  const canvas = { width: 4, height: 100 };
  const ctx = fakeContext();
  const palette = fakePalette();
  drawWaveGraph({ canvas, ctx, palette });

  const { toY } = waveGraphBand(100);
  // The red curve is the first channel path: its moveTo opens the run of lineTo
  // that follows, one per remaining column.
  const redStart = ctx.ops.findLastIndex(([n, x, y]) => n === 'moveTo' && x === 0 && y === toY(0));
  assert.ok(redStart > 0, 'the red curve must start at column 0');
  const redPath = ctx.ops.slice(redStart + 1, redStart + 4).map(([n, x, y]) => [n, x, y]);
  assert.deepEqual(redPath, [
    ['lineTo', 1, toY(1 / 3)],
    ['lineTo', 2, toY(2 / 3)],
    ['lineTo', 3, toY(1)],
  ]);
});

test('a one-column wave graph samples phase 0 instead of dividing by zero', () => {
  const canvas = { width: 1, height: 100 };
  const ctx = fakeContext();
  drawWaveGraph({ canvas, ctx, palette: fakePalette() });

  const { toY } = waveGraphBand(100);
  const curveMoves = ctx.ops.filter(([n, x]) => n === 'moveTo' && x === 0)
    .map(([, , y]) => y);
  assert.deepEqual(curveMoves.slice(-3), [toY(0), toY(1), toY(-0.5)],
    'the three channel curves must start at their phase-0 samples');
});

test('the dashed reference line is reset so the channel curves stay solid', () => {
  const ctx = fakeContext();
  drawWaveGraph({ canvas: { width: 8, height: 100 }, ctx, palette: fakePalette() });
  const dashes = ctx.ops.filter(([n]) => n === 'setLineDash').map(([, a]) => a);
  assert.equal(dashes.at(-1), '', 'a left-on dash would break the three curves');
  assert.ok(dashes.slice(0, -1).some((dash) => dash !== ''), 'the reference line is dashed');
  const lastDash = ctx.ops.findLastIndex(([n]) => n === 'setLineDash');
  const strokeIndices = ctx.ops.flatMap(([n], index) => (n === 'stroke' ? [index] : []));
  assert.ok(lastDash < strokeIndices.at(-3), 'the reset precedes the channel curves');
});

test('neither painter touches a canvas it has no context for', () => {
  const painter = createColorStripPainter({ canvas: { width: 8, height: 4 }, ctx: null, doc: fakeDoc().doc });
  const palette = fakePalette();
  painter.draw(palette);
  assert.equal(palette.getCalls, 0);

  drawWaveGraph({ canvas: { width: 8, height: 4 }, ctx: null, palette });
  assert.equal(palette.channelCalls, 0);
});

test('a partly laid-out strip retains both backing dimensions', () => {
  for (const [clientWidth, clientHeight] of [[120, 0], [0, 80]]) {
    const h = stripSetup(8, 4);
    Object.assign(h.canvas, { clientWidth, clientHeight });
    h.painter.draw(h.palette);
    assert.deepEqual([h.canvas.width, h.canvas.height], [8, 4]);
    assert.equal(h.palette.getCalls, 8);
  }
});


test('wave graph reference lines follow a supplied generated-value range', () => {
  const ctx = fakeContext();
  const range = {min: -0.05, max: 1.05};
  drawWaveGraph({canvas: {width: 16, height: 100}, ctx, palette: fakePalette(), range});
  const {toY} = waveGraphBand(100, range);
  for (const value of [0, 1]) {
    assert.ok(ctx.ops.some(([name, x, y]) => name === 'moveTo' && x === 0 && y === toY(value)));
    assert.ok(ctx.ops.some(([name, x, y]) => name === 'lineTo' && x === 16 && y === toY(value)));
  }
});

test('a one-column color strip samples a finite starting phase', () => {
  const {painter, palette} = stripSetup(1, 4);
  const phases = [];
  palette.get = phase => { phases.push(phase); return [0, 0, 0]; };
  painter.draw(palette);
  assert.deepEqual(phases, [0]);
});

test('selection overlays use CSS pixels at double pixel density', (t) => {
  const {painter, canvas, ctx, palette} = stripSetup();
  Object.assign(canvas, {clientWidth: 100, clientHeight: 20});
  withPixelRatio(t, 2);
  painter.draw(palette, {start: 0.2, end: 0.7});
  assert.deepEqual(ctx.ops.filter(([name]) => name === 'fillRect' || name === 'strokeRect'),
    [['fillRect', 20, 0, 50, 20], ['strokeRect', 20, 0, 50, 20]]);
});
