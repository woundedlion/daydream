import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageHandlers } from './helpers/page_handlers.js';
import { fakeElement } from './helpers/fake_dom.js';
import { replaceUrl } from '../src/shared/url.js';
import {
  PALETTE_CONTROL_IDS, PaletteV4, createPaletteViewport, defaultPaletteRecipe, paletteRecipeAvailability,
} from '../src/workbench/palettes/palette_controls.js';
import { proceduralPaletteParams } from '../src/workbench/palettes/palette_math.js';
import { PaletteRecipeModel } from '../src/workbench/palettes/palette_recipe_model.js';
import { captureConsole } from './helpers/fake_console.js';

const extractHandler = pageHandlers(new URL('../src/workbench/palettes/palettes_page.js', import.meta.url));
const handler = (name, context) => extractHandler(name, Object.assign(context, {
  byId: (id) => context.document.getElementById(id),
  HTMLElement: null, HTMLInputElement: null, HTMLSelectElement: null,
  HTMLCanvasElement: null, HTMLButtonElement: null,
}));

for (const end of ['minimum', 'maximum']) {
  test(`an axis ${end} edit keeps the opposite endpoint and refreshes the controls`, () => {
    const writes = [];
    const context = {
      targetValue: extractHandler('targetValue', {}),
      recipeModel: {
        axisEndpoints: () => ({minimum: 0.2, maximum: 0.8}),
        setAxisEndpoints: (...args) => writes.push(args),
      },
      renderRecipeControls: () => writes.push('controls'),
      scheduleUpdate: () => writes.push('preview'),
    };
    handler('handleAxisEndpointInput', context)('chroma', end, {target: {value: '0.4'}});
    assert.deepEqual(writes, [
      end === 'minimum' ? ['chroma', 0.4, 0.8] : ['chroma', 0.2, 0.4],
      'controls', 'preview',
    ]);
  });
}

test('an engine halt disposes the hue wheel and disables the palette controls once', () => {
  const controls = [fakeElement('input'), fakeElement('select')];
  const calls = [];
  const engineTrapped = handler('engineTrapped', {
    engineHalted: false,
    wasmModule: {},
    paletteOps: {},
    standDownIfHalted: (error, module, standDown) => {
      assert.ok(module);
      standDown(error.message);
      return true;
    },
    hueKeyWheel: { dispose: () => calls.push('wheel disposed') },
    scheduleUpdate: { cancel: () => calls.push('update cancelled') },
    scheduleViewportRedraw: { cancel: () => calls.push('redraw cancelled') },
    document: { querySelectorAll: () => controls },
    setPaletteOps: (ops) => {
      assert.equal(ops, null);
      calls.push('palette ops cleared');
    },
    showFatalError: (message) => calls.push(message),
  });

  assert.equal(engineTrapped(new Error('engine halted')), true);
  assert.ok(controls.every((control) => control.disabled));
  assert.equal(engineTrapped(new Error('repeat')), true);
  assert.deepEqual([...calls].sort(),
    ['engine halted', 'palette ops cleared', 'redraw cancelled', 'update cancelled', 'wheel disposed']);
});

test('effect recipe changes retain arrow navigation until blur or pointer selection', () => {
  const select = fakeElement('select');
  const loaded = [];
  const wheel = {};
  handler('buildEffectRecipePresets', {
    document: {getElementById: () => select, createElement: fakeElement},
    effectPalettePresets: [{name: 'First', recipe: 1}, {name: 'Second', recipe: 2}],
    loadRecipe: (recipe, recipeWheel) => {
      assert.equal(recipeWheel, wheel);
      loaded.push(recipe);
    },
  })(wheel);
  for (const value of ['0', '1']) {
    select.value = value;
    select.dispatch('change');
    assert.equal(select.value, value);
  }
  assert.deepEqual(loaded, [1, 2]);
  select.dispatch('blur');
  assert.equal(select.value, '');
  select.value = '1';
  select.dispatch('pointerdown');
  assert.equal(select.value, '');
});

function tabSwitchRig(refused) {
  const button = fakeElement();
  button.dataset.tab = 'generative';
  const panel = fakeElement();
  panel.id = 'tab-content-generative';
  const outgoingButton = fakeElement();
  outgoingButton.dataset.tab = 'procedural';
  outgoingButton.classList.add('active');
  outgoingButton.setAttribute('aria-selected', 'true');
  outgoingButton.tabIndex = 0;
  const outgoingPanel = fakeElement();
  outgoingPanel.id = 'tab-content-procedural';
  outgoingPanel.classList.add('active');
  outgoingPanel.hidden = false;
  let updated = 0;
  const urls = [];
  let replaced;
  const win = { history: { replaceState(state, title, url) {
    urls.push(url);
    if (refused) throw new Error('rate limit');
  } } };
  const context = {
    activeTab: 'procedural', window: { location: { href: 'https://example.test/tools/palettes.html' } },
    document: {
      getElementById: () => fakeElement(), querySelector: () => fakeElement(),
      querySelectorAll: selector => selector === '.tab-btn'
        ? [button, outgoingButton] : [panel, outgoingPanel],
    },
    paletteTabUrl: (url, tab) => `${url}?tab=${tab}`,
    replaceUrl: url => { replaced = replaceUrl(url, win); }, updatePalette: () => { updated++; },
  };
  const captured = captureConsole(() => handler('switchTab', context)('generative'));
  return {button, panel, outgoingButton, outgoingPanel, updated, urls, replaced, captured, context};
}

test('tab switches rebuild the palette when browser URL updates are refused', () => {
  for (const refused of [false, true]) {
    const {updated, urls, replaced, captured} = tabSwitchRig(refused);
    assert.deepEqual(urls, ['https://example.test/tools/palettes.html?tab=generative']);
    assert.equal(replaced, !refused);
    assert.equal(captured.messages.length, refused ? 1 : 0);
    if (refused) assert.match(captured.messages[0], /rate limit/);
    assert.equal(updated, 1);
  }
});

test('tab switches synchronize tab and panel ARIA state', () => {
  for (const refused of [false, true]) {
    const {button, panel, outgoingButton, outgoingPanel, context} = tabSwitchRig(refused);
    assert.equal(button.tabIndex, 0);
    assert.equal(button.classList.contains('active'), true);
    assert.equal(button.getAttribute('aria-selected'), 'true');
    assert.equal(panel.hidden, false);
    assert.equal(panel.classList.contains('active'), true);
    assert.equal(outgoingButton.classList.contains('active'), false);
    assert.equal(outgoingButton.getAttribute('aria-selected'), 'false');
    assert.equal(outgoingButton.tabIndex, -1);
    assert.equal(outgoingPanel.classList.contains('active'), false);
    assert.equal(outgoingPanel.hidden, true);
    assert.equal(context.activeTab, 'generative');
  }
});

test('loading a named palette redraws all coefficients over the full strip', () => {
  const paletteViewport = createPaletteViewport();
  paletteViewport.zoom(0.2, 0.6);
  const draws = [];
  let coefficients;
  handler('loadNamedPalette', {
    proceduralPaletteParams, paletteViewport,
    sliders: () => ({ setAll: (values) => { coefficients = values; } }),
    updatePalette: () => draws.push({ coefficients, viewport: paletteViewport.value }),
  })({ name: 'Sample', a: [0, 1, 2], b: [3, 4, 5], c: [6, 7, 8], d: [9, 10, 11] });
  assert.deepEqual(draws, [{
    coefficients: {
      A_R: 0, A_G: 1, A_B: 2, B_R: 3, B_G: 4, B_B: 5,
      C_R: 6, C_G: 7, C_B: 8, D_R: 9, D_G: 10, D_B: 11,
    },
    viewport: { start: 0, end: 1 },
  }]);
});

test('loading a recipe clears a stale hue-key refusal and renders the loaded recipe', () => {
  const status = { textContent: 'Choose another key.' };
  const recipeModel = new PaletteRecipeModel();
  const wheel = { clearStatus: () => { status.textContent = ''; } };
  let rendered;
  let scheduled = 0;
  const context = {
    recipeModel, scheduleUpdate: () => { scheduled++; },
    renderRecipeControls: () => { rendered = recipeModel.reading('domain'); },
  };
  const recipe = defaultPaletteRecipe();
  recipe.domain = PaletteV4.domain.MIRROR;
  handler('loadRecipe', context)(recipe, wheel);
  assert.equal(status.textContent, '');
  assert.equal(rendered, 'MIRROR');
  assert.equal(scheduled, 1);
});

test('base hue rounding wraps the full turn without changing slider precision', () => {
  const input = fakeElement('input');
  const readout = {};
  handler('renderBaseHue', {recipeModel: {baseHueTurns: 359.9999 / 360},
    PALETTE_CONTROL_IDS: {baseHueDegrees: 'hue'},
    document: {getElementById: id => id === 'hue' ? input : readout}})();
  assert.equal(readout.textContent, '0°');
  assert.equal(input.getAttribute('aria-valuetext'), '0°');
  assert.equal(Number(input.value), 359.9999);
});

function recipeSliderRig() {
  const elements = new Map();
  const context = {
    engineHalted: false,
    document: { getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, fakeElement());
      return elements.get(id);
    } },
    PALETTE_CONTROL_IDS: { sweepTurns: 'sweep', offset: 'offset', span: 'span' },
    RECIPE_SLIDER_DEFINITIONS: [
      { reading: 'spreadTurns', id: 'spread', scale: 360, digits: 1, suffix: '°' },
    ],
    recipeModel: {
      reading: (reading) => reading === 'spreadTurns' ? 0.07 : '',
      window: { offset: 0.23456, span: 0.45678 },
    },
  };
  context.setRecipeFieldEnabled = handler('setRecipeFieldEnabled', context);
  return { elements, context };
}

test('recipe controls follow the selected hue, axis, domain and chroma modes', () => {
  const { elements, context } = recipeSliderRig();
  const recipe = defaultPaletteRecipe();
  const render = handler('renderRecipeAvailability', {
    ...context, PALETTE_CONTROL_IDS, paletteRecipeAvailability, hueKeyWheel: null,
    recipeModel: { recipe: () => recipe },
  });
  const enabled = (key, expected) => {
    const id = PALETTE_CONTROL_IDS[key];
    assert.equal(elements.get(id).disabled, !expected, key);
    assert.equal(elements.get(`${id}_field`).getAttribute('aria-disabled'), String(!expected), key);
  };

  render();
  enabled('spreadDegrees', true);
  enabled('sweepTurns', false);
  enabled('falloffStart', false);
  enabled('headroom', true);
  enabled('lightnessMinimum', true);
  enabled('chromaMinimum', true);

  recipe.hue.harmony = PaletteV4.harmony.SQUARE;
  render();
  enabled('spreadDegrees', false);
  enabled('sweepTurns', false);

  recipe.hue.mode = PaletteV4.hueMode.SWEEP;
  render();
  enabled('spreadDegrees', false);
  enabled('sweepTurns', true);

  recipe.lightness.curve = PaletteV4.curve.CUSTOM;
  render();
  enabled('lightnessMinimum', false);
  enabled('chromaMinimum', true);

  recipe.domain = PaletteV4.domain.FALLOFF;
  render();
  enabled('falloffStart', true);
  enabled('headroom', true);

  recipe.chroma.basis = PaletteV4.chromaBasis.ABSOLUTE;
  render();
  enabled('headroom', false);
});

test('offset is available only when the engine is running and the window can move', () => {
  const { elements, context } = recipeSliderRig();
  const render = handler('renderRecipeWindow', context);
  for (const [span, halted, disabled] of [[1, false, true], [0.5, false, false], [0.5, true, true]]) {
    context.recipeModel.window = { offset: 0, span };
    context.engineHalted = halted;
    render();
    assert.equal(elements.get('offset').disabled, disabled);
    assert.equal(elements.get('gen_offset_field').classList.contains('is-disabled'), disabled);
    assert.equal(elements.get('gen_offset_field').getAttribute('aria-disabled'), String(disabled));
  }
});

test('recipe sliders expose the formatted visual readout as their accessible value', () => {
  const { elements, context } = recipeSliderRig();
  handler('renderRecipeSliders', context)();
  handler('renderRecipeWindow', context)();

  for (const [id, readoutId, formatted] of [
    ['spread', 'spread_value', '25.2°'],
    ['offset', 'gen_offset_value', '0.235'],
    ['span', 'gen_span_value', '0.457'],
  ]) {
    assert.equal(elements.get(id).getAttribute('aria-valuetext'), formatted);
    assert.equal(elements.get(readoutId).textContent, formatted);
  }
});
