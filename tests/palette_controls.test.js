import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  paletteTabFromSearch, paletteTabUrl, tablistKeyTarget,
  createPaletteViewport, axisEndpoints, axisFromEndpoints,
  axisControlState, PALETTE_AXIS_CONTROLS,
  clampRecipeWindow, zoomRecipeWindow, stripDragIntent, paletteStripView,
  waveGraphLabel,
  STRIP_DRAG_THRESHOLD,
  lockedGroupMove,
  PaletteV4, defaultPaletteRecipe, paletteRecipeFromControls,
  PALETTE_CONTROL_IDS, paletteControlsFromRecipe, applyPaletteControls,
  paletteEnumName, paletteEnumOrdinal,
  PALETTE_RECIPE_PRESETS, loopSweepTurns,
  paletteRecipeAvailability, wrapTurns, signedTurnDelta, equivalentTurnNear,
  hueKeyState, customHueKeyState, customHueSweepRepresentable, customHueTurns,
  movedHueKeyOffset,
} from '../src/workbench/palettes/palette_controls.js';

const PALETTES_HTML = readFileSync(new URL('../tools/palettes.html', import.meta.url), 'utf8');

test('palette tab deep links select only known tabs', () => {
  assert.equal(paletteTabFromSearch('?tab=generative'), 'generative');
  assert.equal(paletteTabFromSearch('?tab=procedural'), 'procedural');
  assert.equal(paletteTabFromSearch('?tab=unknown'), 'procedural');
  assert.equal(paletteTabFromSearch(''), 'procedural');
});

test('palette tab URLs preserve other query state and the hash', () => {
  const href = paletteTabUrl(
    'https://example.test/tools/palettes.html?foo=1#export', 'generative');
  assert.equal(href,
    'https://example.test/tools/palettes.html?foo=1&tab=generative#export');
  assert.throws(() => paletteTabUrl('https://example.test/', 'unknown'),
    /Unknown palette tab/);
});

test('tablist arrow keys wrap and Home/End reach the ends', () => {
  assert.equal(tablistKeyTarget('ArrowRight', 0, 2), 1);
  assert.equal(tablistKeyTarget('ArrowRight', 1, 2), 0);
  assert.equal(tablistKeyTarget('ArrowLeft', 0, 2), 1);
  assert.equal(tablistKeyTarget('ArrowLeft', 1, 2), 0);
  assert.equal(tablistKeyTarget('Home', 2, 3), 0);
  assert.equal(tablistKeyTarget('End', 0, 3), 2);
});

test('tablist keys other than the navigation contract are left alone', () => {
  assert.equal(tablistKeyTarget('Enter', 0, 2), null);
  assert.equal(tablistKeyTarget('Tab', 0, 2), null);
  assert.equal(tablistKeyTarget('ArrowRight', 0, 0), null);
});

test('the palette viewport maps strip positions onto its visible phase window', () => {
  const viewport = createPaletteViewport();
  assert.equal(viewport.map(0.25), 0.25);
  assert.deepEqual(viewport.value, { start: 0, end: 1 });

  viewport.zoom(0.2, 0.6);
  assert.deepEqual(viewport.value, { start: 0.2, end: 0.6 });
  assert.equal(viewport.map(0.25), 0.3);
});

test('successive palette viewport zooms compose in either drag direction', () => {
  const viewport = createPaletteViewport();
  viewport.zoom(0.2, 0.8);
  viewport.zoom(0.75, 0.25);
  assert.ok(Math.abs(viewport.value.start - 0.35) < 1e-12);
  assert.ok(Math.abs(viewport.value.end - 0.65) < 1e-12);
});

test('reset restores the full palette viewport', () => {
  const viewport = createPaletteViewport();
  viewport.zoom(0.2, 0.6);
  viewport.reset();
  assert.deepEqual(viewport.value, { start: 0, end: 1 });
});

test('axis endpoints round-trip through center and range', () => {
  assert.deepEqual(axisFromEndpoints(0.16, 0.88), { center: 0.52, range: 0.72 });
  const endpoints = axisEndpoints({ center: 0.52, range: 0.72 });
  assert.ok(Math.abs(endpoints.minimum - 0.16) < 1e-12);
  assert.ok(Math.abs(endpoints.maximum - 0.88) < 1e-12);
  assert.deepEqual(axisFromEndpoints(0.88, 0.16), { center: 0.52, range: 0.72 });
});

test('axis endpoints clamp authored extrema to the unit interval', () => {
  assert.deepEqual(axisEndpoints({ center: 0.1, range: 0.6 }), {
    minimum: 0,
    maximum: 0.4,
  });
});

/** A locked group of three sliders sharing raw bounds, at the given start values. */
const group = (starts, min = 0, max = 1000) =>
  ['A_R', 'A_G', 'A_B'].map((param, i) => ({ param, start: starts[i], min, max }));

/** Verifies an in-range delta passes through and moves every member by the same amount. */
test('an in-range delta moves the whole group rigidly', () => {
  const { delta, values } = lockedGroupMove(100, group([200, 400, 600]));
  assert.equal(delta, 100);
  assert.deepEqual(values, { A_R: 300, A_G: 500, A_B: 700 });
});

/** Verifies the member nearest the upper bound caps the group instead of clipping alone. */
test('the member closest to the maximum caps a positive delta', () => {
  const { delta, values } = lockedGroupMove(500, group([200, 400, 900]));
  assert.equal(delta, 100);
  assert.deepEqual(values, { A_R: 300, A_G: 500, A_B: 1000 });
});

/** Verifies the member nearest the lower bound caps the group for a negative delta. */
test('the member closest to the minimum caps a negative delta', () => {
  const { delta, values } = lockedGroupMove(-500, group([200, 400, 900]));
  assert.equal(delta, -200);
  assert.deepEqual(values, { A_R: 0, A_G: 200, A_B: 700 });
});

/** Verifies a group already spanning its whole range cannot move in either direction. */
test('a group spanning the full range is pinned', () => {
  assert.equal(lockedGroupMove(50, group([0, 500, 1000])).delta, 0);
  assert.equal(lockedGroupMove(-50, group([0, 500, 1000])).delta, 0);
});

/** Verifies members whose start value could not be read are left out entirely. */
test('members with no start value are ignored', () => {
  const members = group([200, undefined, 900]);
  const { delta, values } = lockedGroupMove(500, members);
  // A_G contributes no bound and receives no value; A_B still caps the group.
  assert.equal(delta, 100);
  assert.deepEqual(values, { A_R: 300, A_B: 1000 });
});

/** Verifies negative raw bounds (the frequency/phase groups) cap the same way. */
test('negative raw bounds cap correctly', () => {
  const members = ['C_R', 'C_G', 'C_B'].map((param, i) => ({
    param, start: [-4000, 0, 4000][i], min: -5000, max: 5000,
  }));
  assert.equal(lockedGroupMove(-2000, members).delta, -1000);
  assert.equal(lockedGroupMove(2000, members).delta, 1000);
});

test('the default recipe is a detached, complete V4 value', () => {
  const first = defaultPaletteRecipe();
  const second = defaultPaletteRecipe();
  first.hue.customTurns[0] = 0.5;

  assert.equal(first.schemaVersion, 4);
  assert.equal('keyCount' in first, false);
  assert.deepEqual(first.input, { offset: 0, span: 1 });
  for (const [group, value] of [
    ['domain', first.domain], ['easing', first.easing],
    ['colorPath', first.colorPath], ['hueMode', first.hue.mode],
    ['harmony', first.hue.harmony], ['direction', first.hue.direction],
    ['curve', first.lightness.curve], ['curve', first.chroma.curve],
    ['chromaBasis', first.chroma.basis],
  ]) assert.doesNotThrow(() => paletteEnumName(group, value), group);
  for (const value of [
    first.hue.baseTurns, first.hue.spreadTurns, first.hue.sweepTurns,
    ...second.hue.customTurns,
    first.lightness.center, first.lightness.range, ...first.lightness.custom,
    first.chroma.center, first.chroma.range, first.chroma.headroom,
    ...first.chroma.custom, first.hueTorsion, first.falloffStart,
  ]) assert.ok(Number.isFinite(value));
  assert.equal(second.hue.customTurns[0], 0);
});

test('custom hue offsets stay signed and continuous across the wrap seam', () => {
  assert.equal(wrapTurns(-0.02), 0.98);
  assert.ok(Math.abs(signedTurnDelta(0.02 - 0.98) - 0.04) < 1e-12);
  assert.ok(Math.abs(equivalentTurnNear(0.02, 0.98) - 1.02) < 1e-12);
  assert.ok(Math.abs(equivalentTurnNear(0.98, 0.02) + 0.02) < 1e-12);
});

test('custom hue state derives three sensible keys from authored harmonies', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.baseTurns = 0.98;
  recipe.hue.harmony = PaletteV4.harmony.TRIADIC;
  const state = customHueKeyState(recipe);

  assert.equal(state.baseTurns, 0.98);
  assert.ok(Math.abs(state.offsets[1] - 1 / 3) < 1e-12);
  assert.ok(Math.abs(state.offsets[2] - 2 / 3) < 1e-12);
});

test('a directed harmony walks its anchors the way the direction asks', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.baseTurns = 0.1;
  recipe.hue.harmony = PaletteV4.harmony.TRIADIC;

  recipe.hue.direction = PaletteV4.direction.CLOCKWISE;
  const clockwise = hueKeyState(recipe);
  assert.equal(clockwise.baseTurns, 0.1);
  assert.equal(clockwise.offsets.length, 3);
  assert.ok(Math.abs(clockwise.offsets[1] + 1 / 3) < 1e-12);
  assert.ok(Math.abs(clockwise.offsets[2] + 2 / 3) < 1e-12);

  recipe.hue.direction = PaletteV4.direction.COUNTERCLOCKWISE;
  const counter = hueKeyState(recipe);
  assert.equal(counter.baseTurns, 0.1);
  assert.ok(Math.abs(counter.offsets[1] - 1 / 3) < 1e-12);
  assert.ok(Math.abs(counter.offsets[2] - 2 / 3) < 1e-12);
});

test('directed hue steps snap to zero on both sides of a whole turn', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.harmony = PaletteV4.harmony.SPLIT_COMPLEMENTARY;
  for (const direction of [PaletteV4.direction.CLOCKWISE, PaletteV4.direction.COUNTERCLOCKWISE]) {
    recipe.hue.direction = direction;
    recipe.hue.spreadTurns = 0.5 - 9e-6;
    assert.deepEqual(hueKeyState(recipe).offsets, [0, 0, 0]);

    recipe.hue.spreadTurns = 0.5 - 11e-6;
    const expected = direction === PaletteV4.direction.CLOCKWISE ? -11e-6 : 11e-6;
    assert.ok(Math.abs(hueKeyState(recipe).offsets[1] - expected) < 1e-12);
  }

  recipe.hue.direction = PaletteV4.direction.SHORTEST;
  recipe.hue.spreadTurns = 0.5 - 9e-6;
  assert.ok(Math.abs(hueKeyState(recipe).offsets[1] - 9e-6) < 1e-12);
});

test('hue key state exposes all four tetradic and square anchors', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.baseTurns = 0.1;
  recipe.hue.spreadTurns = 0.08;
  recipe.hue.harmony = PaletteV4.harmony.TETRADIC;

  const tetradic = hueKeyState(recipe).offsets;
  const expectedTetradic = [0, 0.08, 0.5, 0.58];
  assert.equal(tetradic.length, 4);
  for (let index = 0; index < tetradic.length; index++)
    assert.ok(Math.abs(tetradic[index] - expectedTetradic[index]) < 1e-12);

  recipe.hue.harmony = PaletteV4.harmony.SQUARE;
  const square = hueKeyState(recipe).offsets;
  const expectedSquare = [0, 0.25, 0.5, 0.75];
  assert.equal(square.length, 4);
  for (let index = 0; index < square.length; index++)
    assert.ok(Math.abs(square[index] - expectedSquare[index]) < 1e-12);
});

test('custom hue state samples a sweep into three editable keys', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.SWEEP;
  recipe.hue.baseTurns = 0.9;
  recipe.hue.sweepTurns = 1;
  recipe.hue.direction = PaletteV4.direction.CLOCKWISE;

  assert.deepEqual(customHueKeyState(recipe), {
    baseTurns: 0.9,
    offsets: [0, -0.5, -1],
  });
});

test('a partial sweep resamples onto its own arc, not a full turn', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.SWEEP;
  recipe.hue.sweepTurns = 0.25;

  assert.deepEqual(customHueKeyState(recipe), {
    baseTurns: 0,
    offsets: [0, 0.125, 0.25],
  });
});

test('a LOOP sweep resamples onto the thirds the engine spaces a loop at', () => {
  const recipe = PALETTE_RECIPE_PRESETS.isolightSpectralLoop();

  const { baseTurns, offsets } = customHueKeyState(recipe);
  assert.equal(baseTurns, recipe.hue.baseTurns);
  assert.equal(offsets.length, 3);
  for (const [index, expected] of [0, 1 / 3, 2 / 3].entries())
    assert.ok(Math.abs(offsets[index] - expected) < 1e-12);

  // The wheel keeps drawing a sweep's own two keys, spaced at sweep/key_count.
  assert.deepEqual(hueKeyState(recipe).offsets, [0, recipe.hue.sweepTurns / 2]);
});

test('CUSTOM preserves only representable LOOP sweep closures', () => {
  const recipe = PALETTE_RECIPE_PRESETS.isolightSpectralLoop();
  for (const direction of Object.values(PaletteV4.direction)) {
    recipe.hue.direction = direction;
    for (const sign of [-1, 1]) {
      recipe.hue.sweepTurns = sign * 2;
      assert.equal(customHueSweepRepresentable(recipe),
        direction !== PaletteV4.direction.SHORTEST);
      recipe.hue.sweepTurns = sign * 3;
      assert.equal(customHueSweepRepresentable(recipe), false);
    }
  }
});

test('custom hue state preserves unwrapped offsets from existing custom recipes', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.CUSTOM;
  recipe.hue.customTurns = [0.98, 1.02, 0.73, 0];

  const state = customHueKeyState(recipe);
  assert.equal(state.baseTurns, 0.98);
  assert.equal(state.offsets.length, 3);
  assert.equal(state.offsets[0], 0);
  assert.ok(Math.abs(state.offsets[1] - 0.04) < 1e-12);
  assert.equal(state.offsets[2], -0.25);
});

test('moving the custom base hue rotates every key without changing offsets', () => {
  const offsets = [0, 0.04, -0.25];
  const before = customHueTurns(0.98, offsets);
  const after = customHueTurns(0.03, offsets);

  assert.deepEqual(before.slice(0, 3), [0.98, 1.02, 0.73]);
  assert.deepEqual(after.slice(0, 2), [0.03, 0.07]);
  assert.ok(Math.abs(after[2] + 0.22) < 1e-12);
  for (let i = 0; i < 3; i++)
    assert.ok(Math.abs((after[i] - before[i]) + 0.95) < 1e-12);
});

test('recipe presets express distinct high-level intents', () => {
  const loop = PALETTE_RECIPE_PRESETS.isolightSpectralLoop();
  const tonal = PALETTE_RECIPE_PRESETS.tonalMonochrome();

  assert.equal(loop.domain, PaletteV4.domain.LOOP);
  assert.equal(loop.hue.mode, PaletteV4.hueMode.SWEEP);
  assert.equal(tonal.hue.harmony, PaletteV4.harmony.MONOCHROMATIC);
  assert.notEqual(tonal.lightness.curve, PaletteV4.curve.CONSTANT);
});

test('recipe availability exposes only controls that can affect the result', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.HARMONY;
  recipe.hue.harmony = PaletteV4.harmony.ANALOGOUS;
  recipe.lightness.curve = PaletteV4.curve.CONSTANT;
  recipe.chroma.curve = PaletteV4.curve.CONSTANT;
  recipe.chroma.center = 0.5;
  recipe.chroma.basis = PaletteV4.chromaBasis.LOCAL_GAMUT;
  recipe.domain = PaletteV4.domain.STRAIGHT;
  assert.deepEqual(paletteRecipeAvailability(recipe), {
    baseHue: true,
    hueKeys: true,
    hueMode: true,
    harmony: true,
    hueSpread: true,
    hueSweep: false,
    hueTorsion: true,
    easing: true,
    colorPath: true,
    hueDirection: true,
    chromaHeadroom: true,
    falloffStart: false,
    chromaEndpoints: true,
    chromaMaximum: false,
    lightnessEndpoints: true,
    lightnessMaximum: false,
  });

});

test('zero chroma disables hue controls', () => {
  const recipe = defaultPaletteRecipe();
  recipe.chroma.center = 0;
  assert.equal(paletteRecipeAvailability(recipe).hueKeys, false);
  assert.equal(paletteRecipeAvailability(recipe).baseHue, false);
  assert.equal(paletteRecipeAvailability(recipe).hueMode, false);
  assert.equal(paletteRecipeAvailability(recipe).easing, false);
});

test('zero headroom disables hue only for local gamut and leaves headroom editable', () => {
  for (const basis of [PaletteV4.chromaBasis.LOCAL_GAMUT, PaletteV4.chromaBasis.ABSOLUTE]) {
    const recipe = defaultPaletteRecipe();
    recipe.chroma.basis = basis;
    recipe.chroma.headroom = 0;
    recipe.hue.mode = PaletteV4.hueMode.HARMONY;
    recipe.hue.harmony = PaletteV4.harmony.ANALOGOUS;
    const enabled = paletteRecipeAvailability(recipe);
    const absolute = basis === PaletteV4.chromaBasis.ABSOLUTE;
    for (const flag of ['baseHue', 'hueKeys', 'hueMode', 'harmony', 'hueSpread',
      'hueTorsion', 'easing', 'colorPath', 'hueDirection']) {
      assert.equal(enabled[flag], absolute, flag);
    }
    assert.equal(enabled.chromaHeadroom, !absolute);
    recipe.hue.mode = PaletteV4.hueMode.SWEEP;
    assert.equal(paletteRecipeAvailability(recipe).hueSweep, absolute);
  }
});

test('monochrome easing is available for fades and loop closure', () => {
  const recipe = PALETTE_RECIPE_PRESETS.tonalMonochrome();
  for (const [name, enabled] of Object.entries({
    STRAIGHT: false, MIRROR: false, VIGNETTE: true, FALLOFF: true, LOOP: true,
  })) {
    recipe.domain = PaletteV4.domain[name];
    assert.equal(paletteRecipeAvailability(recipe).easing, enabled, name);
  }
});

test('custom axes enable easing without a hue transition', () => {
  for (const axis of ['lightness', 'chroma']) {
    const recipe = PALETTE_RECIPE_PRESETS.tonalMonochrome();
    recipe[axis].curve = PaletteV4.curve.CUSTOM;
    recipe[axis].custom[1] = 0.8;
    assert.equal(paletteRecipeAvailability(recipe).easing, true, axis);
  }
});

test('sweep hue mode exposes sweep controls', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.SWEEP;
  assert.equal(paletteRecipeAvailability(recipe).harmony, false);
  assert.equal(paletteRecipeAvailability(recipe).hueSpread, false);
  assert.equal(paletteRecipeAvailability(recipe).hueSweep, true);
});

test('straight monochromatic harmony hides hue path controls', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.HARMONY;
  recipe.hue.harmony = PaletteV4.harmony.MONOCHROMATIC;
  assert.equal(paletteRecipeAvailability(recipe).colorPath, false);
  assert.equal(paletteRecipeAvailability(recipe).hueDirection, false);
  assert.equal(paletteRecipeAvailability(recipe).hueSpread, false);
  assert.equal(paletteRecipeAvailability(recipe).hueSweep, false);
});

test('monochrome loops keep the color path available across window edits', () => {
  const recipe = PALETTE_RECIPE_PRESETS.tonalMonochrome();
  recipe.domain = PaletteV4.domain.LOOP;
  assert.equal(paletteRecipeAvailability(recipe).colorPath, true);
  recipe.input = { offset: 0.3, span: 0.4 };
  assert.equal(paletteRecipeAvailability(recipe).colorPath, true);
  assert.equal(paletteRecipeAvailability(recipe).hueDirection, false);
  recipe.chroma.center = recipe.chroma.range = 0;
  assert.equal(paletteRecipeAvailability(recipe).colorPath, false);
});

test('split complementary harmony exposes hue spread', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.HARMONY;
  recipe.hue.harmony = PaletteV4.harmony.SPLIT_COMPLEMENTARY;
  assert.equal(paletteRecipeAvailability(recipe).hueSpread, true);
});

test('square harmony has fixed hue spread', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.HARMONY;
  recipe.hue.harmony = PaletteV4.harmony.SQUARE;
  assert.equal(paletteRecipeAvailability(recipe).hueSpread, false);
});

for (const [domain, expected] of [[PaletteV4.domain.FALLOFF, true], [PaletteV4.domain.STRAIGHT, false]]) {
  test(`falloff availability follows domain ${paletteEnumName('domain', domain)}`, () => {
    const recipe = defaultPaletteRecipe();
    recipe.domain = domain;
    assert.equal(paletteRecipeAvailability(recipe).falloffStart, expected);
  });
}

test('local gamut headroom stays available at full saturation', () => {
  const recipe = defaultPaletteRecipe();
  recipe.chroma.center = 1;
  assert.equal(paletteRecipeAvailability(recipe).chromaHeadroom, true);
});

test('absolute chroma has no gamut headroom control', () => {
  const recipe = defaultPaletteRecipe();
  recipe.chroma.basis = PaletteV4.chromaBasis.ABSOLUTE;
  assert.equal(paletteRecipeAvailability(recipe).chromaHeadroom, false);
});

test('a varied nonzero chroma range enables hue controls at zero center', () => {
  const recipe = defaultPaletteRecipe();
  recipe.chroma.center = 0;
  recipe.chroma.curve = PaletteV4.curve.BELL;
  recipe.chroma.range = 0.2;
  const availability = paletteRecipeAvailability(recipe);
  assert.equal(availability.baseHue, true);
  assert.equal(availability.chromaMaximum, true);
});

test('varied lightness exposes its maximum', () => {
  const recipe = defaultPaletteRecipe();
  recipe.lightness.curve = PaletteV4.curve.ASCENDING;
  assert.equal(paletteRecipeAvailability(recipe).lightnessMaximum, true);
});

for (const [domain, direction] of [[PaletteV4.domain.STRAIGHT, false], [PaletteV4.domain.LOOP, true]]) {
  test(`custom hue direction availability follows domain ${paletteEnumName('domain', domain)}`, () => {
    const recipe = defaultPaletteRecipe();
    recipe.domain = domain;
    recipe.hue.mode = PaletteV4.hueMode.CUSTOM;
    recipe.lightness.curve = PaletteV4.curve.CUSTOM;
    recipe.chroma.curve = PaletteV4.curve.CUSTOM;
    recipe.chroma.custom[0] = 0.2;
    const availability = paletteRecipeAvailability(recipe);
    assert.equal(availability.baseHue, true);
    assert.equal(availability.hueDirection, direction);
    assert.equal(availability.lightnessEndpoints, false);
    assert.equal(availability.chromaEndpoints, false);
  });
}

// A full set of control readings, as the generative tab reads them.
const CONTROL_READINGS = {
  window: { offset: 0.1, span: 0.8 },
  domain: 'MIRROR',
  colorPath: 'OKLAB_CARTESIAN',
  hueMode: 'HARMONY',
  harmony: 'TRIADIC',
  direction: 'CLOCKWISE',
  baseTurns: 0.25,
  customHueOffsets: [0, 0.07, 0.14],
  lightnessCurve: 'ASCENDING',
  chromaCurve: 'BELL',
  lightness: { minimum: 0.2, maximum: 0.8 },
  chroma: { minimum: 0.3, maximum: 0.5 },
  easing: 'SMOOTHSTEP',
  spreadTurns: 0.11,
  sweepTurns: 2.5,
  headroom: 0.8,
  hueTorsion: 1.5,
  falloffStart: 0.85,
};

/** The tab exports each active recipe field. */
test('active recipe fields are marshalled from the controls', () => {
  const template = defaultPaletteRecipe();
  const expected = {
    ...template,
    input: { offset: 0.1, span: 0.8 },
    domain: PaletteV4.domain.MIRROR,
    easing: PaletteV4.easing.SMOOTHSTEP,
    colorPath: PaletteV4.colorPath.OKLAB_CARTESIAN,
    hue: {
      ...template.hue,
      mode: PaletteV4.hueMode.HARMONY,
      harmony: PaletteV4.harmony.TRIADIC,
      direction: PaletteV4.direction.CLOCKWISE,
      baseTurns: 0.25,
      spreadTurns: template.hue.spreadTurns,
      sweepTurns: template.hue.sweepTurns,
    },
    lightness: {
      ...template.lightness,
      curve: PaletteV4.curve.ASCENDING, center: 0.5, range: 0.6,
    },
    chroma: {
      ...template.chroma,
      curve: PaletteV4.curve.BELL, center: 0.4, range: 0.2, headroom: 0.8,
    },
    hueTorsion: 1.5,
  };
  assertRecipeClose(paletteRecipeFromControls(template, CONTROL_READINGS), expected);

  const customTemplate = structuredClone(template);
  customTemplate.lightness.custom = [0.1, 0.2, 0.3, 0.4];
  customTemplate.chroma.custom = [0.2, 0.3, 0.4, 0.5];
  customTemplate.hue.customTurns[3] = 0.6;
  const custom = paletteRecipeFromControls(customTemplate, {
    ...CONTROL_READINGS,
    domain: 'FALLOFF', hueMode: 'CUSTOM',
    lightnessCurve: 'CUSTOM', chromaCurve: 'CUSTOM',
  });
  assertRecipeClose(custom, {
    ...expected,
    domain: PaletteV4.domain.FALLOFF,
    falloffStart: 0.85,
    hue: {
      ...expected.hue, mode: PaletteV4.hueMode.CUSTOM,
      harmony: template.hue.harmony,
      baseTurns: 0, customTurns: [0.25, 0.32, 0.39, 0.6],
    },
    lightness: { ...customTemplate.lightness, curve: PaletteV4.curve.CUSTOM },
    chroma: { ...customTemplate.chroma, curve: PaletteV4.curve.CUSTOM, headroom: 0.8 },
  });
});

/** A key-count change resamples CUSTOM axis points instead of reading a zeroed slot. */
test('custom axis points are resampled onto the hue key count', () => {
  const template = defaultPaletteRecipe();
  template.hue.mode = PaletteV4.hueMode.CUSTOM;
  template.lightness.curve = PaletteV4.curve.CUSTOM;
  template.lightness.custom = [0.25, 0.6, 0.88, 0];
  template.chroma.curve = PaletteV4.curve.CUSTOM;
  template.chroma.custom = [0.65, 0.8, 0.35, 0];
  const readings = {
    ...CONTROL_READINGS, lightnessCurve: 'CUSTOM', chromaCurve: 'CUSTOM',
  };
  const close = (actual, expected) => expected.forEach((value, i) =>
    assert.ok(Math.abs(actual[i] - value) < 1e-12, `${actual} vs ${expected}`));

  const tetradic = paletteRecipeFromControls(template, { ...readings, harmony: 'TETRADIC' });
  close(tetradic.lightness.custom, [0.25, 0.25 + 0.35 * 2 / 3, 0.6 + 0.28 / 3, 0.88]);
  close(tetradic.chroma.custom, [0.65, 0.65 + 0.15 * 2 / 3, 0.8 - 0.45 / 3, 0.35]);

  const complementary = paletteRecipeFromControls(template,
    { ...readings, harmony: 'COMPLEMENTARY' });
  assert.deepEqual(complementary.lightness.custom, [0.25, 0.88, 0, 0]);
  assert.deepEqual(complementary.chroma.custom, [0.65, 0.35, 0, 0]);

  const triadic = paletteRecipeFromControls(template, readings);
  assert.deepEqual(triadic.lightness.custom, template.lightness.custom);
});

/** The readings name their controls by element id. */
test('the generative tab carries every control the readings name', () => {
  const ids = Object.values(PALETTE_CONTROL_IDS);
  assert.ok(ids.length >= 20, 'the roster must still name the tab\'s controls');
  for (const id of ids) {
    assert.match(PALETTES_HTML, new RegExp(`<(?:input|select)[^>]*\\bid="${id}"`),
      `palettes.html must carry a ${id} control`);
  }
});

/** The markup's control values are the default recipe's. */
test('the generative tab opens on the default recipe', () => {
  const values = new Map();
  for (const id of Object.values(PALETTE_CONTROL_IDS)) {
    const input = PALETTES_HTML.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0];
    if (input) {
      values.set(id, input.match(/value="([^"]*)"/)[1]);
    } else {
      const select = PALETTES_HTML.match(new RegExp(`<select[^>]*id="${id}"[\\s\\S]*?</select>`))?.[0];
      assert.ok(select, id);
      const options = [...select.matchAll(/<option\s+value="([^"]+)"([^>]*)>/g)];
      values.set(id, (options.find((option) => /\bselected\b/.test(option[2])) ?? options[0])[1]);
    }
  }
  const expected = controlsFor(defaultPaletteRecipe());
  assert.deepEqual([...values.keys()].sort(), Object.keys(expected).sort());
  for (const [id, value] of values) {
    if (Number.isNaN(Number(value))) assert.equal(value, expected[id], id);
    else assert.ok(Math.abs(Number(value) - Number(expected[id])) < 1e-12, id);
  }
});

/** The recipe sent to the engine carries defaults for inactive controls. */
test('inactive controls and loop sweeps are canonicalized before compilation', () => {
  const defaults = defaultPaletteRecipe().hue;
  const straight = paletteRecipeFromControls(defaultPaletteRecipe(), CONTROL_READINGS);
  assert.equal(straight.falloffStart, defaultPaletteRecipe().falloffStart,
    'only a FALLOFF domain carries its own start');
  assert.equal(straight.hue.spreadTurns, defaults.spreadTurns);
  assert.equal(straight.hue.sweepTurns, defaults.sweepTurns);

  for (const harmony of ['MONOCHROMATIC', 'COMPLEMENTARY', 'TRIADIC', 'SQUARE']) {
    const fixed = paletteRecipeFromControls(defaultPaletteRecipe(),
      { ...CONTROL_READINGS, harmony });
    assert.equal(fixed.hue.spreadTurns, defaults.spreadTurns, harmony);
  }
  const analogous = paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, harmony: 'ANALOGOUS' });
  assert.equal(analogous.hue.spreadTurns, CONTROL_READINGS.spreadTurns);

  const falloff = paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, domain: 'FALLOFF' });
  assert.equal(falloff.falloffStart, 0.85);

  const loop = paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, domain: 'LOOP', hueMode: 'SWEEP' });
  assert.equal(loop.hue.sweepTurns, 3, 'a loop closes only on whole turns');
  assert.equal(loop.hue.harmony, defaults.harmony);
  assert.equal(loop.hue.spreadTurns, defaults.spreadTurns);

  const absolute = defaultPaletteRecipe();
  absolute.chroma.basis = PaletteV4.chromaBasis.ABSOLUTE;
  assert.equal(paletteRecipeFromControls(absolute, CONTROL_READINGS).chroma.headroom, 1,
    'an ABSOLUTE basis has no gamut fraction to keep back');

  const open = paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, hueMode: 'SWEEP' });
  assert.equal(open.hue.sweepTurns, 2.5);
});

/** The sweep slider steps by half a turn, so both halves of a tie are reachable. */
test('a loop sweep rounds half away from zero, as the engine does', () => {
  assert.equal(loopSweepTurns(0.5), 1);
  assert.equal(loopSweepTurns(-0.5), -1);
  assert.equal(loopSweepTurns(2.5), 3);
  assert.equal(loopSweepTurns(-2.5), -3);
  assert.equal(loopSweepTurns(-1.4), -1);
  assert.equal(loopSweepTurns(0), 0);

  const reversed = paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, domain: 'LOOP', hueMode: 'SWEEP', sweepTurns: -0.5 });
  assert.equal(reversed.hue.sweepTurns, -1);
});

test('a CUSTOM axis keeps the template points its endpoints cannot describe', () => {
  const template = defaultPaletteRecipe();
  template.lightness.custom = [0.1, 0.2, 0.3, 0.4];
  template.lightness.center = 0.55;
  template.lightness.range = 0.3;
  const recipe = paletteRecipeFromControls(template,
    { ...CONTROL_READINGS, lightnessCurve: 'CUSTOM' });

  assert.deepEqual(recipe.lightness.custom, [0.1, 0.2, 0.3, 0.4]);
  assert.equal(recipe.lightness.center, 0.55);
  assert.equal(recipe.lightness.range, 0.3);
});

test('custom hue turns are derived only in CUSTOM hue mode', () => {
  const harmony = paletteRecipeFromControls(defaultPaletteRecipe(), CONTROL_READINGS);
  const custom = paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, hueMode: 'CUSTOM' });

  assert.deepEqual(harmony.hue.customTurns, defaultPaletteRecipe().hue.customTurns);
  assert.deepEqual(custom.hue.customTurns,
    [0.25, 0.32, 0.39, 0]);
});

test('a fully saturated chroma center preserves the authored headroom', () => {
  const recipe = paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, chroma: { minimum: 1, maximum: 1 } });

  assert.equal(recipe.chroma.center, 1);
  assert.equal(recipe.chroma.headroom, CONTROL_READINGS.headroom);
});

test('marshalling never writes through to the template', () => {
  const template = defaultPaletteRecipe();
  const recipe = paletteRecipeFromControls(template, CONTROL_READINGS);
  recipe.hue.customTurns[0] = 0.5;

  assert.deepEqual(template, defaultPaletteRecipe());
  assert.equal(recipe.schemaVersion, template.schemaVersion);
});

/**
 * Compares two recipes field by field, with a tolerance on the numbers: an
 * endpoint pair that round-trips through a center and a range does not come back
 * bit-identical.
 * @param {any} actual - What came back.
 * @param {any} expected - What went in.
 * @param {string} [path] - Field path, for the failure message.
 * @returns {void}
 */
function assertRecipeClose(actual, expected, path = 'recipe') {
  if (typeof expected === 'number') {
    assert.ok(Math.abs(actual - expected) < 1e-9,
      `${path}: ${actual} is not ${expected}`);
    return;
  }
  if (Array.isArray(expected)) {
    assert.equal(actual.length, expected.length, `${path}: length`);
    expected.forEach((value, index) =>
      assertRecipeClose(actual[index], value, `${path}[${index}]`));
    return;
  }
  if (expected && typeof expected === 'object') {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(),
      `${path}: fields`);
    for (const key of Object.keys(expected))
      assertRecipeClose(actual[key], expected[key], `${path}.${key}`);
    return;
  }
  assert.equal(actual, expected, path);
}

/**
 * Read a recipe as string-valued page controls.
 * @param {Object} recipe - The recipe to load.
 * @returns {Object<string, string>} Control values by element id.
 */
function controlsFor(recipe) {
  const controls = paletteControlsFromRecipe(recipe);
  const id = PALETTE_CONTROL_IDS;
  return {
    [id.offset]: String(controls.window.offset),
    [id.span]: String(controls.window.span),
    [id.easing]: controls.easing,
    [id.spreadDegrees]: String(controls.spreadTurns * 360),
    [id.sweepTurns]: String(controls.sweepTurns),
    [id.headroom]: String(controls.headroom),
    [id.hueTorsion]: String(controls.hueTorsion),
    [id.falloffStart]: String(controls.falloffStart),
    [id.domain]: controls.domain,
    [id.colorPath]: controls.colorPath,
    [id.hueMode]: controls.hueMode,
    [id.harmony]: controls.harmony,
    [id.direction]: controls.direction,
    [id.baseHueDegrees]: String(controls.baseTurns * 360),
    [id.lightnessCurve]: controls.lightnessCurve,
    [id.chromaCurve]: controls.chromaCurve,
    [id.lightnessMinimum]: String(controls.lightness.minimum),
    [id.lightnessMaximum]: String(controls.lightness.maximum),
    [id.chromaMinimum]: String(controls.chroma.minimum),
    [id.chromaMaximum]: String(controls.chroma.maximum),
  };
}

test('every preset survives the trip out to the controls and back', () => {
  assert.ok(Object.keys(PALETTE_RECIPE_PRESETS).length >= 3);
  for (const [name, preset] of Object.entries(PALETTE_RECIPE_PRESETS)) {
    const recipe = preset();
    assertRecipeClose(paletteRecipeFromControls(defaultPaletteRecipe(),
      paletteControlsFromRecipe(recipe)), recipe, name);
  }
});

test('an authored custom-hue recipe keeps its keys through the controls', () => {
  const recipe = defaultPaletteRecipe();
  recipe.hue.mode = PaletteV4.hueMode.CUSTOM;
  recipe.hue.customTurns = [0.98, 1.02, 0.73, 0.4];
  // The wheel carries three keys; the fourth rides the template across.
  const template = defaultPaletteRecipe();
  template.hue.customTurns = [0, 0, 0, 0.4];
  const back = paletteRecipeFromControls(template, paletteControlsFromRecipe(recipe));

  assertRecipeClose(back.hue.customTurns, recipe.hue.customTurns, 'customTurns');
  assert.equal(back.hue.baseTurns, 0,
    'the keys carry the base hue, so the field stays on the engine default');
});

test('no two readings share a control', () => {
  const ids = Object.values(PALETTE_CONTROL_IDS);
  assert.equal(new Set(ids).size, ids.length);
});

test('the in-place marshal rewrites the recipe it is handed', () => {
  const template = defaultPaletteRecipe();
  template.hue.customTurns = [0, 0, 0, 0.4];
  const readings = { ...CONTROL_READINGS, hueMode: 'CUSTOM', domain: 'LOOP' };
  const target = structuredClone(template);
  const { customTurns } = target.hue;
  assert.equal(applyPaletteControls(target, readings), target);
  assert.deepEqual(target.hue.customTurns, [0.25, 0.32, 0.39, 0.4]);
  assert.equal(target.domain, PaletteV4.domain.LOOP);
  assert.equal(target.falloffStart, template.falloffStart);
  assert.equal(target.hue.sweepTurns, template.hue.sweepTurns);
  assert.equal(target.hue.customTurns, customTurns, 'the key array is rewritten, not replaced');
  assert.equal(customTurns[3], 0.4);
});

test('the axis and key writers fill the object they are handed', () => {
  const axis = { center: 0, range: 0, curve: 1 };
  assert.equal(axisFromEndpoints(0.9, 0.1, axis), axis);
  assert.ok(Math.abs(axis.center - 0.5) < 1e-12 && Math.abs(axis.range - 0.8) < 1e-12);
  assert.equal(axis.curve, 1);
  const turns = [9, 9, 9, 0.4];
  assert.equal(customHueTurns(1.25, [0, 0.1, -0.1], turns, turns), turns);
  assert.deepEqual(turns, [0.25, 0.35, 0.15, 0.4]);
  assert.ok(Math.abs(movedHueKeyOffset(0.98, 0, 0.02) - 0.04) < 1e-12, 'nearest across the seam');
});

test('a moved hue key takes the nearest turn and cannot wind past two turns', () => {
  assert.equal(movedHueKeyOffset(0, 2, 0.4), 2, 'clamped to two turns');
  assert.equal(movedHueKeyOffset(0, 5, 1 / 360), 5, 'large offsets cannot wind further out');
  assert.ok(Math.abs(movedHueKeyOffset(0, 5, -1 / 360) - (5 - 1 / 360)) < 1e-12);
  assert.equal(movedHueKeyOffset(0, -5, -1 / 360), -5);
  assert.ok(Math.abs(movedHueKeyOffset(0, -5, 1 / 360) - (-5 + 1 / 360)) < 1e-12);
});

test('enum ordinals name the option that carries them', () => {
  assert.equal(paletteEnumName('domain', PaletteV4.domain.LOOP), 'LOOP');
  assert.equal(paletteEnumName('curve', PaletteV4.curve.CUSTOM), 'CUSTOM');
  assert.equal(paletteEnumName('harmony', PaletteV4.harmony.MONOCHROMATIC),
    'MONOCHROMATIC');
});

test('an ordinal or a group the page has no option for is refused', () => {
  assert.throws(() => paletteEnumName('domain', 99), /Unknown domain value: 99/);
  assert.throws(() => paletteEnumName('cadence', 0), /Unknown palette enum: cadence/);

  const recipe = defaultPaletteRecipe();
  recipe.domain = 42;
  assert.throws(() => paletteControlsFromRecipe(recipe), /Unknown domain value: 42/);
});

test('a control value no enum member carries is refused, not marshalled', () => {
  assert.equal(paletteEnumOrdinal('domain', 'LOOP'), PaletteV4.domain.LOOP);
  assert.throws(() => paletteEnumOrdinal('domain', 'RENAMED'),
    /Unknown domain member: RENAMED/);
  assert.throws(() => paletteEnumOrdinal('cadence', 'LOOP'),
    /Unknown palette enum: cadence/);
  // Object.prototype carries a value under every inherited name.
  assert.throws(() => paletteEnumOrdinal('domain', 'constructor'),
    /Unknown domain member: constructor/);

  assert.throws(() => paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, harmony: 'TRIADIQUE' }),
  /Unknown harmony member: TRIADIQUE/);
  assert.throws(() => paletteRecipeFromControls(defaultPaletteRecipe(),
    { ...CONTROL_READINGS, chromaCurve: 'S_CURVE' }),
  /Unknown curve member: S_CURVE/);
});

// Palette select-option parity with the recipe enums.
const ENUM_SELECT_GROUPS = {
  gen_domain: 'domain',
  gen_path: 'colorPath',
  gen_hue_mode: 'hueMode',
  gen_harmony: 'harmony',
  gen_direction: 'direction',
  gen_easing: 'easing',
  gen_lightness_curve: 'curve',
  gen_chroma_curve: 'curve',
};

test('generative <select> options match their PaletteV4 members', () => {
  let options = 0;
  for (const [id, group] of Object.entries(ENUM_SELECT_GROUPS)) {
    const block = PALETTES_HTML.match(
      new RegExp(`<select[^>]*\\bid="${id}"[\\s\\S]*?</select>`))?.[0];
    assert.ok(block, `palettes.html must carry a ${id} select`);
    const values = [...block.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(values.length > 0, `${id} carries no options`);
    for (const value of values) {
      assert.ok(Object.hasOwn(PaletteV4[group], value),
        `${id} option "${value}" is not a PaletteV4.${group} member`);
    }
    for (const name of Object.keys(PaletteV4[group])) {
      assert.ok(values.includes(name),
        `${id} is missing PaletteV4.${group} member "${name}"`);
    }
    options += values.length;
  }
  assert.ok(options >= 30, 'the enum selects must still cover the tab');
});

test('the recipe window is clamped to a span its controls can express', () => {
  assert.deepEqual(clampRecipeWindow(0.2, 0.5), { offset: 0.2, span: 0.5 });
  assert.deepEqual(clampRecipeWindow(0.9, 0.5), { offset: 0.5, span: 0.5 },
    'the window cannot start past the end of the palette');
  assert.deepEqual(clampRecipeWindow(-1, 2), { offset: 0, span: 1 });
  const rightEdge = zoomRecipeWindow({ offset: 0, span: 1 }, 0.8, 1);
  assert.equal(rightEdge.offset, 0.8);
  assert.ok(Math.fround(rightEdge.span) <= Math.fround(1 - Math.fround(rightEdge.offset)));
  assert.deepEqual(clampRecipeWindow(0.5, 0), { offset: 0.5, span: 0.01 },
    'an empty span is widened to the narrowest the slider offers');
});

test('zooming the recipe window composes onto the window already shown', () => {
  const first = zoomRecipeWindow({ offset: 0, span: 1 }, 0.4, 0.6);
  assert.equal(first.offset, 0.4);
  assert.ok(Math.abs(first.span - 0.2) < 1e-12);

  const nested = zoomRecipeWindow({ offset: 0.4, span: 0.2 }, 0.5, 1);
  assert.ok(Math.abs(nested.offset - 0.5) < 1e-12);
  assert.ok(Math.abs(nested.span - 0.1) < 1e-12);
});

test('a recipe zoom reads the same in either drag direction and stays in range', () => {
  assert.deepEqual(zoomRecipeWindow({ offset: 0, span: 1 }, 0.6, 0.4),
    zoomRecipeWindow({ offset: 0, span: 1 }, 0.4, 0.6));
  assert.deepEqual(zoomRecipeWindow({ offset: 0, span: 1 }, -0.5, 1.5),
    { offset: 0, span: 1 }, 'a drag off either end still names the whole palette');
  assert.deepEqual(zoomRecipeWindow({ offset: 0.4, span: 0.02 }, 0.5, 0.5),
    { offset: 0.4, span: 0.02 }, 'an empty drag leaves the window alone');
  assert.deepEqual(zoomRecipeWindow({ offset: 0.4, span: 0.02 }, 0.25, 0.5),
    { offset: 0.4, span: 0.02 }, 'a span below the minimum leaves the window alone');
  assert.deepEqual(zoomRecipeWindow({ offset: 0.4, span: 0.02 }, 0.25, 0.75),
    { offset: 0.405, span: 0.01 }, 'the minimum span remains editable');
});

test('a short strip drag copies a color and a long one zooms', () => {
  assert.deepEqual(stripDragIntent(0.5, 0.5 + STRIP_DRAG_THRESHOLD / 2),
    { intent: 'copy', start: 0.5, end: 0.5 + STRIP_DRAG_THRESHOLD / 2 });
  assert.equal(stripDragIntent(0.2, 0.8).intent, 'zoom');
  assert.deepEqual(stripDragIntent(0.8, 0.2),
    { intent: 'zoom', start: 0.2, end: 0.8 },
    'a right-to-left drag names the same window');
  assert.equal(stripDragIntent(0.2, 0.21, 0.05).intent, 'copy',
    'the threshold is the caller’s to set');
});

test('the strip says which window it is showing only once it is zoomed', () => {
  const full = paletteStripView({ start: 0, end: 1 });
  assert.equal(full.zoomed, false);
  assert.doesNotMatch(full.heading, /0\.000|1\.000/);
  assert.match(full.ariaLabel, /^Palette strip, t 0\.000 to 1\.000\./);

  const zoomed = paletteStripView({ start: 0.25, end: 0.5 });
  assert.equal(zoomed.zoomed, true);
  assert.match(zoomed.heading, /0\.250.*0\.500/);
  assert.notEqual(zoomed.heading, full.heading);
  assert.match(zoomed.ariaLabel, /t 0\.250 to 0\.500\. Press Enter/);
});

test('the channel-curve plot names the window it is plotting', () => {
  assert.equal(waveGraphLabel({ start: 0, end: 1 }),
    'Plot of the sRGB red, green and blue channel curves against normalized '
    + 'palette coordinate t, t 0.000 to 1.000.');
  assert.match(waveGraphLabel({ start: 0.25, end: 0.5 }), /t 0\.250 to 0\.500\.$/);
});

test('a constant axis is edited as one value spanning the whole range', () => {
  const state = axisControlState({
    curve: 'CONSTANT', minimum: '0.62', maximum: '0.62',
    label: 'Relative Chroma', shortLabel: 'Chroma',
  });

  assert.equal(state.minimumLabel, 'Chroma');
  assert.equal(state.minimumName, 'Relative Chroma',
    'a single value is named for the axis, not for an end of it');
  assert.equal(state.maximumName, 'Maximum Relative Chroma');
  assert.deepEqual(
    [state.minimumMin, state.minimumMax, state.maximumMin, state.maximumMax],
    ['0', '1', '0', '1']);
});

test('a varying axis pins each endpoint against the other so they cannot cross', () => {
  const state = axisControlState({
    curve: 'ASCENDING', minimum: '0.2', maximum: '0.8',
    label: 'Lightness', shortLabel: 'Lightness',
  });

  assert.equal(state.minimumName, 'Minimum Lightness');
  assert.equal(state.minimumLabel, 'Minimum');
  assert.deepEqual(
    [state.minimumMin, state.minimumMax, state.maximumMin, state.maximumMax],
    ['0', '0.8', '0.2', '1']);
  assert.deepEqual([state.minimumText, state.maximumText], ['0.200', '0.800']);
});

test('axis readouts round to their box while the sliders keep full precision', () => {
  const state = axisControlState({
    curve: 'CONSTANT', minimum: '0.8871875', maximum: '0.8871875',
    label: 'Relative Chroma', shortLabel: 'Chroma',
  });
  assert.equal(state.minimumText, '0.887');
  assert.equal(state.maximumText, '0.887');
  for (const id of ['gen_chroma_minimum', 'gen_chroma_maximum',
    'gen_lightness_minimum', 'gen_lightness_maximum']) {
    assert.match(PALETTES_HTML,
      new RegExp(`id="${id}"[^>]*step="any"`), `${id} must not quantize a loaded recipe`);
  }
});

test('both axes the tab edits by their endpoints are on the roster', () => {
  assert.deepEqual(Object.keys(PALETTE_AXIS_CONTROLS), ['lightness', 'chroma']);
  for (const axis of Object.values(PALETTE_AXIS_CONTROLS)) {
    for (const id of [axis.curve, axis.minimum, axis.maximum])
      assert.match(PALETTES_HTML, new RegExp(`\\bid="${id}"`),
        `palettes.html must carry a ${id} control`);
  }
});

test('leaving CUSTOM hue and axis modes clears inactive custom slots', () => {
  const template = defaultPaletteRecipe();
  template.hue.mode = PaletteV4.hueMode.CUSTOM;
  template.hue.customTurns = [0.1, 0.2, 0.3, 0.4];
  for (const name of ['lightness', 'chroma']) {
    template[name].curve = PaletteV4.curve.CUSTOM;
    template[name].custom = [0.2, 0.4, 0.6, 0.8];
  }
  const controls = paletteControlsFromRecipe(template);
  controls.hueMode = 'HARMONY';
  controls.lightnessCurve = controls.chromaCurve = 'CONSTANT';
  const recipe = paletteRecipeFromControls(template, controls);
  const defaults = defaultPaletteRecipe();
  assert.deepEqual(recipe.hue.customTurns, defaults.hue.customTurns);
  for (const name of ['lightness', 'chroma'])
    assert.deepEqual(recipe[name].custom, defaults[name].custom);
});

test('repeated procedural zoom preserves the last window above the minimum span', () => {
  const viewport = createPaletteViewport();
  for (let i = 0; i < 40; i++) {
    const before = viewport.value;
    const after = viewport.zoom(0.25, 0.75);
    assert.ok(after.end - after.start >= 0.01);
    if ((before.end - before.start) * 0.5 < 0.01) assert.deepEqual(after, before);
  }
  assert.equal(paletteStripView(viewport.value).zoomed, true);
});

test('a zero-width palette zoom leaves the viewport unchanged', () => {
  const viewport = createPaletteViewport();
  viewport.zoom(0.5, 0.5);
  assert.deepEqual(viewport.value, {start: 0, end: 1});
});

test('custom chroma enables hue controls only from active custom keys', () => {
  const recipe = defaultPaletteRecipe();
  recipe.chroma.curve = PaletteV4.curve.CUSTOM;
  recipe.chroma.custom = [0, 0, 0, 1];
  assert.equal(paletteRecipeAvailability(recipe).baseHue, false);
  recipe.chroma.center = 0;
  recipe.chroma.custom[2] = 0.2;
  assert.equal(paletteRecipeAvailability(recipe).baseHue, true);
});
