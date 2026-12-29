import { mock, test } from 'node:test';
import { Vector3, Quaternion } from 'three';
import { fakeGui } from './helpers/fake_gui.js';
import { fakeDriver } from './helpers/fake_app.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  fakeElement,
  installDocument,
  installWindow,
  restoreDocumentAfterEach,
  restoreWindowAfterEach,
} from './helpers/fake_dom.js';
import { captureConsole } from './helpers/fake_console.js';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  SLIDER_SPECS,
  branchingCodeString,
  sanitizeBranchingParams,
} from '../src/workbench/branching/branching_params.js';
import { BranchingSimulator } from '../src/workbench/branching/branching_sim.js';
import { NOISE_LABELS } from '../src/workbench/branching/branching_noise.js';
import createModule from '../generated/holosphere_wasm.js';
import {
  BRANCHING_STORAGE_KEY,
  createBranchingController,
  loadSavedBranchingState,
  resolveBranchingStorage,
  saveBranchingState,
} from '../src/workbench/branching/branching_controller.js';

const [primary, secondary] = await Promise.all([createModule(), createModule()]);

restoreDocumentAfterEach();
restoreWindowAfterEach();

const branchingHtml = readFileSync(new URL('../tools/branching.html', import.meta.url), 'utf8');
const selectOptions = new Map(Array.from(
  branchingHtml.matchAll(/<select\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g),
  ([, id, options]) => [id, Array.from(options.matchAll(/<option\b[^>]*\bvalue="([^"]*)"[^>]*>([^<]*)<\/option>/g),
    ([, value, label]) => ({ value, label }))],
));
const NOISE_SLIDERS = ['noiseSpeed', 'noiseDrift', 'noiseScale', 'octaves', 'lacunarity', 'gain'];
const sliderContainers = Array.from(branchingHtml.matchAll(/\bid="(\w+)_container"/g), ([, key]) => key);

test('the branching page holds one container per slider', () => {
  assert.deepEqual(sliderContainers.toSorted(), Object.keys(SLIDER_SPECS).sort());
});

test('branching selects offer accepted modes and include every authored preset mode', (t) => {
  const { byId } = branchingFixture(t);
  for (const [key, defaultValue] of Object.entries(BRANCHING_DEFAULTS)) {
    if (typeof defaultValue !== 'string' || key === 'palette') continue;
    const id = `${key}Select`;
    const options = byId[id]?.options;
    assert.ok(options?.length, `${id} must carry options`);
    const fallback = { ...BRANCHING_DEFAULTS, [key]: null };
    const values = Array.from(options, ({ value }) => value);
    if (key === 'noiseType') assert.deepEqual(values, Object.keys(NOISE_LABELS));
    if (key === 'compareNoise') assert.deepEqual(values, ['off', ...Object.keys(NOISE_LABELS)]);
    for (const value of values) {
      assert.equal(sanitizeBranchingParams(fallback, { [key]: value })[key], value,
        `${id} must accept ${value}`);
    }
    assert.ok(values.includes(defaultValue), `${id} is missing the default ${defaultValue}`);
    for (const { id: preset, values: params } of BRANCHING_PRESETS) {
      if (params[key] === undefined) continue;
      assert.ok(values.includes(params[key]), `${id} is missing ${params[key]} from ${preset}`);
    }
  }
});

function buildFakeBranchingDom() {
  /** @type {Record<string, any>} */
  const byId = {};
  const register = (/** @type {string} */ id, /** @type {string} */ tag = 'div') => {
    const el = fakeElement(tag, { connected: true });
    el.id = id;
    byId[id] = el;
    return el;
  };

  register('threeCanvas', 'canvas');
  register('compareCanvas', 'canvas');
  register('branchStats', 'div');
  register('splitDivider', 'div');
  register('splitLabels', 'div');
  register('primaryPaneLabel', 'span');
  register('comparePaneLabel', 'span');
  register('seedInput', 'input');
  register('seedStatus', 'span');
  register('modeNote', 'p');
  register('playPauseBtn', 'button');
  register('stepBtn', 'button');
  register('regrowBtn', 'button');
  register('reseedBtn', 'button');
  register('resetDefaultsBtn', 'button');
  register('resetCameraBtn', 'button');
  register('presetGrid', 'div');

  for (const [id, options] of selectOptions) {
    const sel = register(id, 'select');
    for (const { value, label } of options) {
      const opt = fakeElement('option');
      opt.value = value;
      opt.textContent = label;
      sel.appendChild(opt);
    }
  }

  register('toggleAnimateNoise', 'button');

  for (const key of sliderContainers) {
    register(`${key}_container`, 'div');
  }

  register('branching_code_output', 'code');
  register('copy_code_button', 'button');
  register('copy_code_prompt', 'span');
  register('code_pre_block', 'pre');

  const doc = installDocument({
    body: fakeElement('body', { connected: true }),
    getElementById: (/** @type {string} */ id) => byId[id] ?? null,
    createElement: (/** @type {string} */ tag) => fakeElement(tag),
  });
  const winHost = fakeElement('div', { connected: true });
  const win = installWindow({
    crypto: /** @type {any} */ ({
      getRandomValues(/** @type {Uint32Array} */ arr) {
        arr[0] = 246813579;
        return arr;
      },
    }),
    addEventListener: winHost.addEventListener.bind(winHost),
    removeEventListener: winHost.removeEventListener.bind(winHost),
  });

  return { byId, doc, win, winHost };
}

test('branching steering and lacunarity follow the active noise and midpoint modes', (t) => {
  const { byId, doc, win } = buildFakeBranchingDom();
  const sim = new BranchingSimulator(primary, {
    growthMode: 'burst', rootCount: 1, subdivisions: 2,
    noiseType: 'none', compareNoise: 'none', steeringMode: 'modulated',
  });
  t.after(() => sim.dispose());
  const compareSim = new BranchingSimulator(secondary, { noiseType: 'none' });
  t.after(() => compareSim.dispose());
  const controller = createBranchingController(sim, {
    compareSim,
    stepFrame() {},
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    storage: null,
  });
  t.after(() => controller.dispose());
  const steering = byId.steeringModeSelect;
  const compare = byId.compareNoiseSelect;
  const lacunarity = byId.lacunarity_container.querySelector('input');
  const subdivisions = byId.subdivisions_container.querySelector('input');

  assert.equal(steering.disabled, false);
  steering.value = 'deflect';
  steering.dispatch('change');
  assert.equal(sim.params.steeringMode, 'deflect');
  assert.equal(compareSim.params.steeringMode, 'deflect');
  assert.equal(steering.disabled, false);
  assert.equal(lacunarity.disabled, true);

  compare.value = 'simplex';
  compare.dispatch('change');
  assert.equal(steering.disabled, false);
  assert.equal(lacunarity.disabled, false);

  subdivisions.value = '1';
  subdivisions.dispatch('input');
  assert.equal(lacunarity.disabled, false);

  compare.value = 'off';
  compare.dispatch('change');
  assert.equal(lacunarity.disabled, true);

  subdivisions.value = '0';
  subdivisions.dispatch('input');
  assert.equal(lacunarity.disabled, true);

  compare.value = 'simplex';
  compare.dispatch('change');
  assert.equal(lacunarity.disabled, false);
});

test('branching stats surface an engine-refused params write until one applies', (t) => {
  const { byId, doc, win } = buildFakeBranchingDom();
  const sim = new BranchingSimulator(primary, { growthMode: 'burst', rootCount: 1, compareNoise: 'off' });
  t.after(() => sim.dispose());
  const controller = createBranchingController(sim, {
    stepFrame() {},
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    storage: null,
  });
  t.after(() => controller.dispose());
  assert.match(byId.branchStats.textContent, /^1 tip · /);

  const clean = sim.params;
  sim.params = /** @type {any} */ ({ ...clean, uncloneable() {} });
  const refused = captureConsole(() => {
    byId.regrowBtn.dispatch('click');
    byId.regrowBtn.dispatch('click');
  });
  assert.match(byId.branchStats.textContent, /^params rejected \(MALFORMED_PAYLOAD\) /);
  assert.deepEqual(refused.messages, ['Branching parameters were rejected: MALFORMED_PAYLOAD.']);

  sim.params = clean;
  byId.regrowBtn.dispatch('click');
  assert.doesNotMatch(byId.branchStats.textContent, /rejected/);
});

/** @param {import('node:test').TestContext} t */
function branchingFixture(t, { split = false } = {}) {
  const { byId, doc, win, winHost } = buildFakeBranchingDom();
  const sim = new BranchingSimulator(primary);
  const compareSim = new BranchingSimulator(secondary, { noiseType: 'none' });
  /** @type {Map<string, string>} */
  const backingStore = new Map();
  const mockStorage = {
    getItem: (/** @type {string} */ k) => backingStore.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => { backingStore.set(k, v); },
    removeItem: (/** @type {string} */ k) => { backingStore.delete(k); },
  };
  let syncCalls = 0;
  let cameraResets = 0;

  const controller = createBranchingController(sim, {
    compareSim,
    stepFrame() { sim.drawFrame(); compareSim.drawFrame(); },
    syncScene: () => { syncCalls += 1; },
    resetCamera: () => { cameraResets += 1; },
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    storage: mockStorage,
    reducedMotion: false,
  });
  t.after(() => {
    controller.dispose();
    assert.equal(winHost.listeners.length, 0);
  });

  /** @param {() => void} action */
  function expectSync(action) {
    const before = syncCalls;
    action();
    assert.ok(syncCalls > before, 'the control should refresh the scene');
  }

  /** @param {string} key */
  const slider = (key) => byId[key + '_container'].querySelector('input');
  /** @param {any} input @param {string} value */
  const select = (input, value) => {
    input.value = value;
    input.dispatch('change');
  };
  /** @param {string} key @param {string} value */
  const set = (key, value) => {
    slider(key).value = value;
    slider(key).dispatch('input');
  };

  if (split) select(byId.compareNoiseSelect, 'simplex');
  return { byId, doc, winHost, sim, compareSim, mockStorage, backingStore,
    controller, expectSync, slider, select, set, cameraResets: () => cameraResets };
}

test('No Noise disables noise controls until a comparison pane requires them', (t) => {
  const { byId, sim, compareSim, expectSync, slider, select } = branchingFixture(t);
  assert.equal(byId.splitDivider.hidden, true);
  assert.equal(byId.splitLabels.hidden, true);
  assert.ok(byId.modeNote.textContent.length > 15);
  assert.ok(byId.forkDepth_container.title.length > 10);
  assert.equal(slider('forkDepth').title, byId.forkDepth_container.title);

  const noiseDriftInput = slider('noiseDrift');
  expectSync(() => select(byId.noiseTypeSelect, 'none'));
  assert.equal(slider('noiseStrength').disabled, true);
  assert.equal(slider('noiseScale').disabled, true);
  assert.equal(noiseDriftInput.disabled, true);
  assert.equal(slider('octaves').disabled, true);
  assert.equal(byId.noiseScale_container.querySelector('.slider-label').textContent, '—');

  select(byId.compareNoiseSelect, 'simplex');
  assert.equal(sim.params.compareNoise, 'simplex');
  assert.equal(compareSim.params.noiseType, 'simplex');
  assert.equal(slider('octaves').disabled, false);
  assert.equal(noiseDriftInput.disabled, false);
  assert.equal(byId.splitDivider.hidden, false);
  assert.equal(byId.splitLabels.hidden, false);
  assert.match(byId.primaryPaneLabel.textContent, /No Noise/);
  assert.match(byId.comparePaneLabel.textContent, /Gradient FBM/);
  assert.match(byId.branchStats.textContent, /2× split/);
  assert.match(byId.threeCanvas.getAttribute('aria-label'), /Split 3D comparison/);
  assert.match(byId.compareCanvas.getAttribute('aria-label'), /Gradient FBM comparison/);
  for (const canvas of [byId.threeCanvas, byId.compareCanvas]) {
    assert.match(canvas.getAttribute('aria-label'), /arrow keys.*zoom.*Space.*R regrows.*steps one frame.*Shift/);
  }
});

test('octaves and midpoint levels gate gain, lacunarity and roughness', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const gain = slider('gain');
  const lacunarity = slider('lacunarity');
  const roughness = slider('roughness');
  set('octaves', '1');
  assert.equal(gain.disabled, true);
  assert.notEqual(byId.gain_container.querySelector('.slider-label').textContent, '—');
  for (const levels of [2, 1, 0]) {
    set('subdivisions', String(levels));
    assert.equal(lacunarity.disabled, levels < 2);
    assert.equal(roughness.disabled, levels < 2);
    assert.notEqual(byId.lacunarity_container.querySelector('.slider-label').textContent, '—');
  }
  set('octaves', '2');
  assert.equal(gain.disabled, false);
  assert.equal(lacunarity.disabled, false);
  assert.equal(roughness.disabled, true);

  select(byId.colorModeSelect, 'noise');
  set('octaves', '1');
  set('subdivisions', '2');
  set('noiseStrength', '0');
  for (const mode of ['deflect', 'align', 'modulated']) {
    select(byId.steeringModeSelect, mode);
    assert.equal(lacunarity.disabled, mode !== 'modulated', mode);
  }
  assert.equal(slider('noiseScale').disabled, false);
});

test('undisplaced midpoints use single-octave lacunarity only for modulated forks', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  set('octaves', '1');
  set('subdivisions', '2');
  set('jaggedness', '0');
  set('forkDepth', '1');
  select(byId.steeringModeSelect, 'modulated');
  assert.equal(slider('lacunarity').disabled, true);
  set('subdivisions', '3');
  for (const mode of ['deflect', 'align', 'modulated']) {
    select(byId.steeringModeSelect, mode);
    assert.equal(slider('lacunarity').disabled, mode !== 'modulated', mode);
  }
  set('forkDepth', '0');
  assert.equal(slider('lacunarity').disabled, true);
  set('octaves', '2');
  assert.equal(slider('lacunarity').disabled, false);
});

test('zero warp disables the noise sliders unless steering or color reads the noise', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const disabled = () => NOISE_SLIDERS.filter((key) => slider(key).disabled);
  select(byId.colorModeSelect, 'age');
  for (const steering of ['deflect', 'align']) {
    select(byId.steeringModeSelect, steering);
    const warp = slider('noiseStrength').value;
    assert.deepEqual(disabled(), [], steering);
    set('noiseStrength', '0');
    assert.deepEqual(disabled(), NOISE_SLIDERS, steering);
    assert.equal(slider('noiseStrength').disabled, false);

    select(byId.colorModeSelect, 'noise');
    assert.deepEqual(disabled(), [], `${steering} with noise color`);
    select(byId.colorModeSelect, 'age');
    select(byId.steeringModeSelect, 'modulated');
    assert.deepEqual(disabled(), [], 'modulated');
    select(byId.steeringModeSelect, steering);
    assert.deepEqual(disabled(), NOISE_SLIDERS, steering);

    set('noiseStrength', warp);
    assert.deepEqual(disabled(), [], steering);
  }
});

test('modulated steering at zero warp disables noise sliders that nothing modulates', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const enabled = () => NOISE_SLIDERS.filter((key) => !slider(key).disabled);
  const enabledWith = (key, value) => {
    const resting = slider(key).value;
    set(key, value);
    const keys = enabled();
    set(key, resting);
    return keys;
  };
  byId.presetGrid.children.find((button) => button.dataset.preset === 'tendrils').dispatch('click');
  select(byId.steeringModeSelect, 'modulated');
  select(byId.colorModeSelect, 'age');
  set('octaves', '2');
  assert.deepEqual(enabled(), NOISE_SLIDERS, 'warp steers by the noise');
  assert.equal(byId.steeringModeSelect.disabled, false);
  set('noiseStrength', '0');
  assert.deepEqual(enabled(), [], 'smooth chains');
  assert.equal(byId.steeringModeSelect.disabled, true, 'smooth chains');
  assert.deepEqual(enabledWith('maxDepth', '2'), NOISE_SLIDERS, 'tip splits');

  set('subdivisions', '2');
  set('forkDepth', '0');
  assert.deepEqual(enabled(), NOISE_SLIDERS, 'midpoint displacement');
  set('jaggedness', '0');
  assert.deepEqual(enabled(), [], 'no displacement or forks');
  assert.equal(byId.steeringModeSelect.disabled, true);
  set('maxDepth', '2');
  assert.equal(byId.steeringModeSelect.disabled, false, 'tip splits');
  set('maxDepth', '1');
  set('forkDepth', '1');
  assert.equal(byId.steeringModeSelect.disabled, false, 'midpoint forks');
  assert.deepEqual(enabled(), NOISE_SLIDERS, 'midpoint forks');
});

test('smooth chains without tip splits need noise in either pane for field coupling', (t) => {
  const { byId, select, set } = branchingFixture(t);
  set('subdivisions', '0');
  set('maxDepth', '1');
  select(byId.noiseTypeSelect, 'none');
  assert.equal(byId.steeringModeSelect.disabled, true);
  select(byId.compareNoiseSelect, 'simplex');
  assert.equal(byId.steeringModeSelect.disabled, false);
  select(byId.compareNoiseSelect, 'none');
  assert.equal(byId.steeringModeSelect.disabled, true);
});

test('zero midpoint displacement disables roughness and inertia', (t) => {
  const { slider, set } = branchingFixture(t);
  const disabled = () => ['roughness', 'smoothing', 'jaggedness'].filter((key) => slider(key).disabled);
  set('subdivisions', '2');
  const displacement = slider('jaggedness').value;
  assert.deepEqual(disabled(), []);
  set('jaggedness', '0');
  assert.deepEqual(disabled(), ['roughness', 'smoothing']);
  set('subdivisions', '0');
  assert.equal(slider('smoothing').disabled, false, 'smooth chains steer with inertia');
  set('subdivisions', '2');
  set('jaggedness', displacement);
  assert.deepEqual(disabled(), []);
});

test('changing primary noise regrows both panes', (t) => {
  const { byId, sim, compareSim, expectSync, select } = branchingFixture(t, { split: true });
  const beforeNoise = [sim.generation, compareSim.generation];
  expectSync(() => select(byId.noiseTypeSelect, 'ridged'));
  assert.equal(sim.params.noiseType, 'ridged');
  assert.ok(sim.generation > beforeNoise[0], 'primary regrows');
  assert.ok(compareSim.generation > beforeNoise[1], 'compare pane regrows');
});

test('Animate Noise clears the saved preset and disables speed and drift', (t) => {
  const { byId, sim, mockStorage, expectSync, slider, select } = branchingFixture(t);
  const noiseDriftInput = slider('noiseDrift');
  expectSync(() => select(byId.presetSelect, 'lichtenberg'));
  assert.equal(sim.params.palette, 'ember');

  const presetBtn = byId.presetGrid.children.find((button) => button.dataset.preset === 'lichtenberg');
  assert.equal(presetBtn.getAttribute('aria-pressed'), 'true');

  assert.equal(byId.toggleAnimateNoise.getAttribute('aria-checked'), 'true');
  expectSync(() => byId.toggleAnimateNoise.dispatch('click'));
  assert.equal(byId.toggleAnimateNoise.getAttribute('aria-checked'), 'false');
  assert.equal(sim.params.animateNoise, false);
  assert.equal(slider('noiseSpeed').disabled, true);
  assert.equal(noiseDriftInput.disabled, true);
  assert.equal(byId.presetSelect.value, '');
  assert.equal(presetBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(loadSavedBranchingState(mockStorage).activePresetId, '');
});

test('zero noise speed disables drift but leaves speed editable', (t) => {
  const { slider, set } = branchingFixture(t);
  set('noiseSpeed', '0');
  assert.equal(slider('noiseDrift').disabled, true);
  assert.equal(slider('noiseSpeed').disabled, false);
  set('noiseSpeed', '100');
  assert.equal(slider('noiseDrift').disabled, false);
});

test('Regrow refreshes the scene', (t) => {
  const { byId, expectSync } = branchingFixture(t);
  expectSync(() => byId.regrowBtn.dispatch('click'));
});

test('fork depth gates midpoint fork chance', (t) => {
  const { byId, expectSync, slider, select, set } = branchingFixture(t);
  expectSync(() => select(byId.presetSelect, 'storm'));
  expectSync(() => set('forkDepth', '0'));
  assert.equal(slider('midpointForkChance').disabled, true);
  expectSync(() => set('forkDepth', '2'));
  assert.equal(slider('midpointForkChance').disabled, false);
});

test('a motif promotes zero subdivisions and controls midpoint bias', (t) => {
  const { byId, sim, slider, select } = branchingFixture(t, { split: true });
  const tendrilsBtn = byId.presetGrid.children.find((b) => b.dataset.preset === 'tendrils');
  assert.ok(tendrilsBtn);
  tendrilsBtn.dispatch('click');
  assert.equal(sim.params.subdivisions, 0);
  assert.equal(sim.params.compareNoise, 'simplex', 'preset switch keeps compare pane active');
  assert.equal(slider('jaggedness').disabled, true);
  assert.equal(slider('midpointForkChance').disabled, false);

  select(byId.midpointModeSelect, 'dragon');
  assert.equal(sim.params.subdivisions, 4);
  assert.equal(slider('jaggedness').disabled, false);

  const midBiasInput = slider('midpointBias');
  select(byId.midpointModeSelect, 'flowsnake');
  assert.equal(midBiasInput.disabled, true);
  select(byId.midpointModeSelect, 'koch');
  assert.equal(midBiasInput.disabled, false);
});

test('seed edits normalize on commit without redundant regrowth', (t) => {
  const { byId, doc, sim, compareSim, expectSync, select } = branchingFixture(t, { split: true });
  doc.activeElement = byId.seedInput;
  byId.seedInput.value = '007';
  expectSync(() => byId.seedInput.dispatch('input'));
  assert.equal(sim.params.seed, 7);
  assert.equal(byId.seedInput.value, '007');
  byId.seedInput.dispatch('change');
  assert.equal(byId.seedInput.value, '7');
  doc.activeElement = null;

  byId.seedInput.value = '0';
  expectSync(() => byId.seedInput.dispatch('input'));
  assert.equal(sim.params.seed, 0);
  assert.equal(compareSim.params.seed, 0);

  const regrowths = () => [sim.generation, compareSim.generation];
  const afterInput = regrowths();
  select(byId.seedInput, '000');
  assert.deepEqual(regrowths(), afterInput);
  assert.equal(byId.seedInput.value, '0');
  assert.equal(byId.seedStatus.textContent, 'Seed 0');

  select(byId.seedInput, '4000000000');
  assert.equal(sim.params.seed, 4000000000);
  assert.equal(byId.seedStatus.textContent, 'Seed 4000000000');

  const afterChange = regrowths();
  select(byId.seedInput, '');
  assert.equal(sim.params.seed, 4000000000);
  assert.equal(byId.seedInput.value, '4000000000');
  assert.deepEqual(regrowths(), afterChange);
});

test('Reseed persists the shared seed and comparison mode', (t) => {
  const { byId, sim, compareSim, mockStorage, expectSync } = branchingFixture(t, { split: true });
  expectSync(() => byId.reseedBtn.dispatch('click'));
  assert.equal(sim.params.seed, 246813579);
  assert.equal(compareSim.params.seed, 246813579);
  assert.equal(byId.seedInput.value, '246813579');

  const loaded = loadSavedBranchingState(mockStorage);
  assert.ok(loaded);
  assert.equal(loaded.params.seed, 246813579);
  assert.equal(loaded.params.compareNoise, 'simplex');
});

test('fixed edges gate fork and noise controls by growth mode, subdivision and color mode', (t) => {
  const { byId, sim, slider, select, set } = branchingFixture(t, { split: true });
  const spanArc = slider('splitInterval');
  const splitShape = ['childCount', 'lateralChance', 'angleJitter', 'terminationChance', 'intervalJitter'];
  const forkControls = [
    'maxDepth', 'forkDepth', 'midpointForkChance', 'branchAngle', 'branchAsymmetry',
    'lengthDecay', 'speedDecay', 'depthFadeScale', 'spiral', 'smoothing', 'noiseStrength',
  ];
  for (const layout of ['loop', 'cage']) {
    select(byId.rootLayoutSelect, layout);
    for (const mode of ['continuous', 'burst', 'relay']) {
      select(byId.growthModeSelect, mode);
      assert.equal(sim.params.growthMode, mode);
      assert.equal(spanArc.disabled, mode !== 'relay');
      assert.equal(slider('spawnRate').disabled, mode !== 'continuous');
      assert.equal(slider('rootCount').disabled, layout === 'cage');
      set('subdivisions', '0');
      assert.equal(byId.steeringModeSelect.disabled, mode !== 'relay');
      assert.equal(slider('tropism').disabled, layout === 'cage' && mode !== 'relay');
      for (const [colorMode, unread] of [['noise', false], ['age', mode !== 'relay']]) {
        select(byId.colorModeSelect, colorMode);
        for (const key of NOISE_SLIDERS) {
          assert.equal(slider(key).disabled, unread, `${colorMode} ${key}`);
        }
      }
      for (const key of forkControls) {
        assert.equal(slider(key).disabled, mode !== 'relay', key);
      }
      for (const key of splitShape) {
        assert.equal(slider(key).disabled, true, key);
      }
      set('subdivisions', '2');
      assert.equal(byId.steeringModeSelect.disabled, false);
      assert.equal(slider('tropism').disabled, false);
      for (const key of [...forkControls, ...splitShape, ...NOISE_SLIDERS]) {
        assert.equal(slider(key).disabled, key === 'maxDepth' && mode !== 'relay', key);
      }
      select(byId.colorModeSelect, 'depth');
      assert.equal(slider('maxDepth').disabled, false);
    }
  }
});

test('lone smooth side shoots disable the sliders that only shape splits', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const disabled = (keys) => keys.filter((key) => slider(key).disabled);
  const splitShape = ['childCount', 'lateralChance', 'terminationChance', 'angleJitter'];
  const childScales = ['branchAngle', 'lengthDecay', 'speedDecay', 'depthFadeScale'];
  byId.presetGrid.children.find((button) => button.dataset.preset === 'tendrils').dispatch('click');
  assert.deepEqual(disabled([...splitShape, ...childScales, 'branchAsymmetry']), splitShape);

  select(byId.growthModeSelect, 'continuous');
  assert.equal(slider('branchAsymmetry').disabled, true, 'only a relay graft reads skew');
  select(byId.rootLayoutSelect, 'single');
  assert.equal(slider('angleJitter').disabled, false, 'the root heading reads jitter');

  for (const [key, value, inactive] of [
    ['maxDepth', '2', ['terminationChance']],
    ['maxDepth', '3', []],
    ['subdivisions', '1', ['terminationChance']],
    ['subdivisions', '2', []],
  ]) {
    const resting = slider(key).value;
    set(key, value);
    assert.deepEqual(disabled([...splitShape, 'branchAsymmetry']), inactive, key + '=' + value);
    set(key, resting);
    assert.deepEqual(disabled(splitShape), splitShape.slice(0, 3), key);
  }
});

test('one child disables Leader and Prune unless midpoint forks use them', (t) => {
  const { slider, set } = branchingFixture(t);
  set('maxDepth', '3');
  set('subdivisions', '0');
  set('childCount', '1');
  assert.equal(slider('lateralChance').disabled, true);
  assert.equal(slider('terminationChance').disabled, true);
  set('subdivisions', '2');
  set('forkDepth', '1');
  assert.equal(slider('lateralChance').disabled, false);
  assert.equal(slider('terminationChance').disabled, true);
  set('forkDepth', '2');
  assert.equal(slider('terminationChance').disabled, false);
});

test('fixed edges with midpoint subdivisions disable unused side-fork controls', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  select(byId.rootLayoutSelect, 'cage');
  select(byId.growthModeSelect, 'continuous');
  set('subdivisions', '2');

  for (const [key, restored] of [['forkDepth', '3'], ['midpointForkChance', '58']]) {
    set(key, '0');
    for (const fork of ['childCount', 'branchAngle', 'branchAsymmetry', 'lateralChance', 'angleJitter',
      'terminationChance', 'lengthDecay', 'speedDecay', 'depthFadeScale', 'maxDepth', 'spiral', 'tropism']) {
      assert.equal(slider(fork).disabled, true, fork);
    }
    for (const active of [key, 'intervalJitter', 'smoothing', 'noiseStrength']) {
      assert.equal(slider(active).disabled, false, active);
    }
    assert.equal(byId.steeringModeSelect.disabled, false);
    set(key, restored);
    assert.equal(slider('childCount').disabled, false);
  }
});

test('undisplaced fixed edges without forks read noise only for color', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  select(byId.rootLayoutSelect, 'loop');
  select(byId.growthModeSelect, 'burst');
  set('subdivisions', '2');
  set('forkDepth', '0');
  set('jaggedness', '0');
  for (const mode of ['age', 'noise']) {
    select(byId.colorModeSelect, mode);
    assert.equal(byId.steeringModeSelect.disabled, true);
    assert.equal(slider('noiseStrength').disabled, true);
    for (const key of [...NOISE_SLIDERS, 'midpointBias', 'intervalJitter']) {
      assert.equal(slider(key).disabled, mode !== 'noise', key);
    }
  }
});

test('Koch and Flowsnake fixed edges use span jitter only for side forks', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const jitter = slider('intervalJitter');
  select(byId.rootLayoutSelect, 'loop');
  for (const mode of ['koch', 'flowsnake']) {
    select(byId.midpointModeSelect, mode);
    select(byId.growthModeSelect, 'burst');
    set('forkDepth', '0');
    assert.equal(jitter.disabled, true, mode);
    set('forkDepth', '1');
    assert.equal(jitter.disabled, false, mode);
    set('forkDepth', '0');
    select(byId.growthModeSelect, 'relay');
    assert.equal(jitter.disabled, true, mode);
    set('forkDepth', '1');
    assert.equal(jitter.disabled, false, mode);
  }
});

test('fixed-edge relays without forks disable the sliders that only shape forks', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const forkOnly = ['childCount', 'lateralChance', 'terminationChance', 'angleJitter', 'depthFadeScale'];
  select(byId.growthModeSelect, 'relay');
  set('jaggedness', '0');
  for (const layout of ['loop', 'cage']) {
    select(byId.rootLayoutSelect, layout);
    for (const levels of ['0', '2']) {
      set('subdivisions', levels);
      for (const [key, restored] of [['forkDepth', '3'], ['midpointForkChance', '58']]) {
        set(key, '0');
        assert.deepEqual(forkOnly.filter((fork) => !slider(fork).disabled), [], `${layout} ${levels} ${key}`);
        assert.equal(byId.steeringModeSelect.disabled, levels !== '0');
        for (const active of ['maxDepth', 'lengthDecay', 'speedDecay', 'branchAngle', 'branchAsymmetry']) {
          assert.equal(slider(active).disabled, false, active);
        }
        set(key, restored);
        assert.equal(slider('depthFadeScale').disabled, false);
      }
    }
  }
});

test('open layouts disable branch controls when neither tips nor sides can fork', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  set('maxDepth', '1');
  for (const layout of ['single', 'bipolar']) {
    select(byId.rootLayoutSelect, layout);
    for (const mode of ['continuous', 'burst', 'relay']) {
      select(byId.growthModeSelect, mode);
      for (const [key, restored] of [['forkDepth', '3'], ['midpointForkChance', '58']]) {
        set(key, '0');
        for (const fork of ['childCount', 'lateralChance',
          'terminationChance', 'lengthDecay', 'speedDecay', 'depthFadeScale']) {
          assert.equal(slider(fork).disabled, true, fork);
        }
        assert.equal(slider('branchAngle').disabled, mode !== 'relay');
        assert.equal(slider('branchAsymmetry').disabled, mode !== 'relay');
        assert.equal(slider('angleJitter').disabled, layout !== 'single');
        assert.equal(slider('spiral').disabled, false);
        assert.equal(slider('tropism').disabled, false);
        set('maxDepth', '2');
        assert.equal(slider('childCount').disabled, false);
        set('maxDepth', '1');
        set(key, restored);
        assert.equal(slider('childCount').disabled, false);
      }
    }
  }
});

test('stepping while paused advances both panes', (t) => {
  const { byId, controller, sim, compareSim } = branchingFixture(t, { split: true });
  assert.equal(controller.isPaused(), false);
  byId.playPauseBtn.dispatch('click');
  assert.equal(controller.isPaused(), true);
  const pausedTime = sim.getStats().simTimeSec;
  byId.stepBtn.dispatch('click');
  assert.ok(sim.getStats().simTimeSec > pausedTime);
  assert.equal(compareSim.getStats().simTimeSec, sim.getStats().simTimeSec);
});

test('paused appearance edits step both panes once without regrowing', (t) => {
  const { byId, controller, sim, compareSim, select, set, slider } = branchingFixture(t, { split: true });
  select(byId.strokeSelect, 'scan');
  const generation = sim.generation;
  const draw = t.mock.method(sim, 'drawFrame');
  const compareDraw = t.mock.method(compareSim, 'drawFrame');
  select(byId.paletteSelect, 'ember');
  byId.playPauseBtn.dispatch('click');
  set('growthSpeed', '50');
  assert.equal(draw.mock.callCount(), 0);

  select(byId.paletteSelect, 'glacier');
  assert.equal(sim.params.palette, 'glacier');
  assert.equal(compareSim.params.palette, 'glacier');
  assert.equal(draw.mock.callCount(), 1);
  assert.equal(compareDraw.mock.callCount(), 1);
  select(byId.colorModeSelect, 'depth');
  let frames = 2;
  for (const key of ['glowIntensity', 'lineWidth', 'widthTaper']) {
    for (const value of ['10', '20', '30']) set(key, value);
    assert.equal(draw.mock.callCount(), frames, key);
    assert.equal(compareDraw.mock.callCount(), frames, key);
    slider(key).dispatch('change');
    frames += 1;
    assert.equal(draw.mock.callCount(), frames, key);
    assert.equal(compareDraw.mock.callCount(), frames, key);
  }
  assert.equal(sim.generation, generation);
  assert.equal(controller.isPaused(), true);
});

test('keyboard shortcuts respect focus and key repeat', (t) => {
  const { byId, controller, doc, winHost, sim, slider } = branchingFixture(t);
  byId.playPauseBtn.dispatch('click');
  assert.equal(byId.playPauseBtn.textContent, 'Resume');
  const beforePeriod = sim.getStats().simTimeSec;
  winHost.dispatch('keydown', { key: '.', target: doc.body, repeat: true });
  assert.ok(sim.getStats().simTimeSec > beforePeriod);
  const repeatedSpace = winHost.dispatch('keydown', { key: ' ', target: doc.body, repeat: true });
  assert.equal(repeatedSpace.defaultPrevented, true);
  assert.equal(controller.isPaused(), true);
  winHost.dispatch('keydown', { key: ' ', target: byId.seedInput });
  assert.equal(controller.isPaused(), true);
  winHost.dispatch('keydown', { key: ' ', target: byId.playPauseBtn });
  assert.equal(controller.isPaused(), true);
  const range = slider('growthSpeed');
  assert.equal(range.type, 'range');
  const beforeRight = sim.getStats().simTimeSec;
  const right = winHost.dispatch('keydown', { key: 'ArrowRight', target: byId.threeCanvas });
  assert.equal(right.defaultPrevented, true);
  const afterRight = sim.getStats().simTimeSec;
  assert.ok(afterRight > beforeRight);
  for (const options of [{ target: byId.threeCanvas, shiftKey: true }, { target: range }]) {
    const event = winHost.dispatch('keydown', { key: 'ArrowRight', ...options });
    assert.equal(event.defaultPrevented, false);
    assert.equal(sim.getStats().simTimeSec, afterRight);
  }
  winHost.dispatch('keydown', { key: ' ', target: range });
  assert.equal(byId.playPauseBtn.textContent, 'Pause');
  assert.equal(controller.isPaused(), false);
});

test('modified R shortcuts leave the forest and browser action alone', (t) => {
  const { doc, winHost, sim } = branchingFixture(t);
  const generation = sim.generation;
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    const event = winHost.dispatch('keydown', { key: 'r', target: doc.body, [modifier]: true });
    assert.equal(event.defaultPrevented, false, modifier);
    assert.equal(sim.generation, generation, modifier);
  }
});

test('R regrows both panes once per press from a slider or button', (t) => {
  const { byId, controller, winHost, sim, compareSim, expectSync, slider } = branchingFixture(t, { split: true });
  const range = slider('growthSpeed');
  for (const target of [range, byId.playPauseBtn]) {
    sim.drawFrame();
    controller.tick();
    assert.ok(sim.getStats().simTimeSec > 0);
    expectSync(() => winHost.dispatch('keydown', { key: 'r', target }));
    assert.equal(sim.getStats().simTimeSec, 0);
    assert.equal(compareSim.getStats().simTimeSec, 0);
    const generations = [sim.generation, compareSim.generation];
    const repeated = winHost.dispatch('keydown', { key: 'r', target, repeat: true });
    assert.equal(repeated.defaultPrevented, true);
    assert.deepEqual([sim.generation, compareSim.generation], generations);
  }
});

test('Reset clears saved settings and closes the comparison pane', (t) => {
  const { byId, sim, backingStore, expectSync } = branchingFixture(t, { split: true });
  expectSync(() => byId.reseedBtn.dispatch('click'));
  assert.notEqual(sim.params.seed, BRANCHING_DEFAULTS.seed);
  assert.ok(backingStore.has(BRANCHING_STORAGE_KEY));
  expectSync(() => byId.resetDefaultsBtn.dispatch('click'));
  assert.equal(sim.params.seed, BRANCHING_DEFAULTS.seed);
  assert.equal(byId.seedStatus.textContent, `Seed ${BRANCHING_DEFAULTS.seed}`);
  assert.equal(sim.params.compareNoise, 'off');
  assert.equal(byId.splitDivider.hidden, true);
  assert.equal(backingStore.has(BRANCHING_STORAGE_KEY), false);
});

test('camera reset reaches the scene', (t) => {
  const { byId, cameraResets } = branchingFixture(t);
  byId.resetCameraBtn.dispatch('click');
  assert.equal(cameraResets(), 1);
});

test('Plot locks width and taper while keeping glow available', (t) => {
  const { byId, sim, slider, select } = branchingFixture(t);
  const width = slider('lineWidth');
  const taper = slider('widthTaper');
  assert.equal(width.disabled, true);
  assert.equal(taper.disabled, true);
  assert.equal(slider('glowIntensity').disabled, false);
  select(byId.strokeSelect, 'scan');
  assert.equal(width.disabled, false);
  assert.equal(taper.disabled, false);
  assert.equal(sim.params.stroke, 'scan');
});

test('Scan enables taper when tips can split or forks can grow', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  select(byId.strokeSelect, 'scan');
  set('maxDepth', '1');
  set('forkDepth', '0');
  assert.equal(slider('widthTaper').disabled, true);
  set('maxDepth', '2');
  assert.equal(slider('widthTaper').disabled, false);
  set('maxDepth', '1');
  set('forkDepth', '1');
  assert.equal(slider('widthTaper').disabled, false);
});

test('saved preset selection requires matching parameters except for seed and comparison', () => {
  const params = { ...BRANCHING_DEFAULTS, seed: 211, compareNoise: 'curl' };
  const state = { activePresetId: 'storm', params };
  const storage = { getItem: () => JSON.stringify(state) };
  assert.equal(loadSavedBranchingState(storage).activePresetId, 'storm');
  params.subdivisions = 0;
  const saved = loadSavedBranchingState(storage);
  assert.equal(saved.activePresetId, '');
  assert.equal(saved.params.subdivisions, 0);
  params.subdivisions = BRANCHING_DEFAULTS.subdivisions;
  state.activePresetId = 'missing';
  assert.equal(loadSavedBranchingState(storage).activePresetId, '');
});

test('saved palette arrays fall back to the default in the branching export', () => {
  const storage = { getItem: () => JSON.stringify({ params: { palette: ['ember'] } }) };
  const saved = loadSavedBranchingState(storage);
  assert.equal(saved.params.palette, BRANCHING_DEFAULTS.palette);
  assert.ok(branchingCodeString(saved.params).includes(`BranchPalette::${BRANCHING_DEFAULTS.palette.toUpperCase()}`));
});

const throwingStore = {
  getItem() { throw new Error('Denied'); },
  setItem() { throw new Error('QuotaExceededError'); },
  removeItem() { throw new Error('Denied'); },
};

test('resolveBranchingStorage returns storage only when the probe succeeds', () => {
  assert.equal(resolveBranchingStorage(null), null);
  assert.equal(resolveBranchingStorage({
    get localStorage() { throw new Error('SecurityError'); },
  }), null);

  /** @type {Map<string, string>} */
  const map = new Map();
  const workingWin = {
    localStorage: /** @type {any} */ ({
      getItem: (/** @type {string} */ k) => map.get(k) ?? null,
      setItem: (/** @type {string} */ k, /** @type {string} */ v) => { map.set(k, v); },
      removeItem: (/** @type {string} */ k) => { map.delete(k); },
    }),
  };
  const writeDenied = { ...workingWin.localStorage, setItem: throwingStore.setItem };
  assert.equal(resolveBranchingStorage({ localStorage: writeDenied }), null);
  const resolved = resolveBranchingStorage(workingWin);
  assert.equal(resolved, workingWin.localStorage);
  assert.equal(map.size, 0);
});

test('saved branching state must be a valid object within the size limit', () => {
  const map = new Map();
  const storage = { getItem: (key) => map.get(key) ?? null };
  assert.equal(loadSavedBranchingState(null), null);
  map.set(BRANCHING_STORAGE_KEY, '{bad json');
  assert.equal(loadSavedBranchingState(storage), null);
  map.set(BRANCHING_STORAGE_KEY, '[1,2,3]');
  assert.equal(loadSavedBranchingState(storage), null);
  const saved = JSON.stringify({ params: BRANCHING_DEFAULTS, activePresetId: 'storm' });
  map.set(BRANCHING_STORAGE_KEY, saved);
  assert.equal(loadSavedBranchingState(storage).activePresetId, 'storm');
  map.set(BRANCHING_STORAGE_KEY, saved + ' '.repeat(20000));
  assert.equal(loadSavedBranchingState(storage), null);
});

test('branching persistence tolerates denied reads and writes', () => {
  assert.equal(loadSavedBranchingState(throwingStore), null);
  saveBranchingState(throwingStore, BRANCHING_DEFAULTS, 'storm');
});

test('reseed and reset work in both panes when storage is denied', (t) => {
  const sim = new BranchingSimulator(primary, { compareNoise: 'curl' });
  t.after(() => sim.dispose());
  const compareSim = new BranchingSimulator(secondary, { noiseType: 'curl' });
  t.after(() => compareSim.dispose());
  const { byId: throwById, doc: throwDoc, win: throwWin } = buildFakeBranchingDom();
  throwDoc.activeElement = throwById.seedInput;
  const throwingController = createBranchingController(sim, {
    compareSim,
    stepFrame() {},
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (throwDoc),
    win: /** @type {any} */ (throwWin),
    storage: throwingStore,
    reducedMotion: true,
  });
  t.after(() => throwingController.dispose());
  throwById.reseedBtn.dispatch('click');
  assert.equal(throwById.seedInput.value, '246813579');
  assert.equal(sim.params.seed, 246813579);
  assert.equal(compareSim.params.seed, 246813579);
  throwById.resetDefaultsBtn.dispatch('click');
  assert.equal(sim.params.seed, BRANCHING_DEFAULTS.seed);
  assert.equal(sim.params.compareNoise, 'off');
});

test('a branching controller with no page elements starts paused under reduced motion', (t) => {
  const emptyDoc = installDocument({
    body: fakeElement('body', { connected: true }),
    getElementById: () => null,
    createElement: (/** @type {string} */ tag) => fakeElement(tag),
  });
  const emptyWinHost = fakeElement('div', { connected: true });
  const emptyWin = installWindow({
    addEventListener: emptyWinHost.addEventListener.bind(emptyWinHost),
    removeEventListener: emptyWinHost.removeEventListener.bind(emptyWinHost),
  });
  const minimalSim = new BranchingSimulator(primary);
  t.after(() => minimalSim.dispose());
  const minimal = createBranchingController(minimalSim, {
    stepFrame() {},
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (emptyDoc),
    win: /** @type {any} */ (emptyWin),
    storage: throwingStore,
    reducedMotion: true,
  });
  t.after(() => minimal.dispose());
  assert.equal(minimal.isPaused(), true);
});

let drivers;
let gui;
class Driver {
  constructor() {
    const driver = Object.assign(fakeDriver(), {
      canvasParent: { hidden: drivers.length === 1 },
      camera: { position: new Vector3(), quaternion: new Quaternion() },
      controls: Object.assign(new EventTarget(), { target: new Vector3(), update() {} }),
      setCanvasSize() {},
      clock: { reset() {}, getDelta: () => 1 / 16 },
    });
    drivers.push(driver);
    return driver;
  }
}
mock.module('../src/renderer/driver.js', { namedExports: { Daydream: Driver } });
mock.module('../src/ui/gui.js', { namedExports: { GUI: class { constructor() { return gui; } } } });
const { createBranchingScene } = await import('../src/workbench/branching/branching_scene.js');

function sceneFixture(t, peerModule, isPaused = () => false) {
  const { byId, doc, win } = buildFakeBranchingDom();
  drivers = [];
  gui = fakeGui('view');
  const sim = new BranchingSimulator(primary, {compareNoise: 'curl'});
  const peer = new BranchingSimulator(peerModule, {noiseType: 'curl'});
  const scene = createBranchingScene(sim, peer);
  const controller = createBranchingController(sim, {
    compareSim: peer, syncScene: scene.sync, resetCamera: scene.resetCamera,
    stepFrame: scene.stepFrame, doc, win, storage: null,
  });
  t.after(() => {
    scene.dispose();
    controller.dispose();
    assert.ok(drivers.every((driver) => driver.disposed));
  });
  scene.start({ ...controller, isPaused });
  const [main, other] = drivers;
  return { byId, doc, sim, peer, scene, main, other, frame: main.renderer.frame };
}

test('branching views keep their cameras, display controls and simulation times in sync', (t) => {
  let paused = false;
  const { sim, peer, scene, main, other, frame } = sceneFixture(t, secondary, () => paused);
  frame();
  assert.equal(other.canvasParent.hidden, false);
  assert.equal(main.pixels, sim.host.view());
  assert.equal(main.pixels.buffer, sim.engine.getPixels().buffer);
  assert.equal(other.pixels, peer.host.view());
  assert.equal(sim.getStats().simTimeSec, peer.getStats().simTimeSec);
  main.camera.position.set(1, 2, 3);
  main.controls.dispatchEvent(new Event('change'));
  assert.deepEqual(other.camera.position, main.camera.position);
  gui.ctrl('povFidelity').setValue(true);
  gui.ctrl('labelAxes').setValue(true);
  gui.ctrl('topCap').setValue(3);
  gui.ctrl('poleLod').setValue(1);
  frame();
  assert.ok(other.povFidelity && other.labelAxes);
  assert.equal(peer.engine.getPoleLod(), 1);
  assert.equal(other.DISPLAY_NORTH_PHI, main.DISPLAY_NORTH_PHI);
  assert.ok(main.DISPLAY_NORTH_PHI > 0);
  paused = true;
  const at = sim.getStats().simTimeSec;
  frame();
  assert.equal(sim.getStats().simTimeSec, at);
  scene.stepFrame();
  frame();
  assert.equal(sim.getStats().simTimeSec, at + 1 / 16);
  assert.equal(peer.getStats().simTimeSec, at + 1 / 16);
  gui.ctrl('resolution').setValue('Holosphere (96x20)');
  frame();
  assert.equal(main.pixels.length, 96 * 20 * 3);
  assert.equal(other.pixels.length, main.pixels.length);
  const beforeCap = main.DISPLAY_NORTH_PHI;
  gui.ctrl('topCap').setValue(5);
  assert.equal(main.DISPLAY_NORTH_PHI, beforeCap);
  paused = false;
  frame();
  assert.notEqual(main.DISPLAY_NORTH_PHI, beforeCap);
  assert.equal(other.DISPLAY_NORTH_PHI, main.DISPLAY_NORTH_PHI);
  assert.equal(sim.getStats().simTimeSec, peer.getStats().simTimeSec);
  for (const pauseWhileHidden of [false, true]) {
    sim.setParams({compareNoise: 'off'});
    scene.sync();
    assert.equal(other.canvasParent.hidden, true);
    paused = pauseWhileHidden;
    frame();
    sim.setParams({compareNoise: 'curl'});
    sim.regrow();
    peer.regrow();
    scene.sync();
    frame();
    assert.equal(sim.getStats().simTimeSec, peer.getStats().simTimeSec);
  }
});

test('enabling POV fidelity while paused keeps the comparison pane lit without advancing it', (t) => {
  const { peer, other, frame } = sceneFixture(t, secondary, () => true);
  frame();
  const at = peer.getStats().simTimeSec;
  let painted;
  other.renderMainView = () => { painted = other.dotMesh.instanceColor.array.slice(); };
  gui.ctrl('povFidelity').setValue(true);
  frame();
  assert.equal(peer.getStats().simTimeSec, at);
  assert.ok(other.povFidelity);
  assert.ok(painted?.some(value => value > 0));
});

test('a comparison engine trap stops both branching panes and disables controls', async (t) => {
  const peerModule = await createModule();
  const logError = t.mock.method(console, 'error', () => {});
  const { byId, doc, sim, peer, frame } = sceneFixture(t, peerModule);
  const draw = t.mock.method(peer.engine, 'drawFrame', () => {
    throw new WebAssembly.RuntimeError('trapped');
  });
  frame();
  assert.match(logError.mock.calls[0].arguments[0], /rendering engine trapped/);
  assert.match(doc.body.querySelector('.fatal-error-message').textContent, /unrecoverable/);
  assert.ok(drivers.every((driver) => driver.disposed));
  assert.equal(peer.host.moduleDead(), true);
  assert.equal(sim.host.moduleDead(), false);

  const rejectEngineCall = () => assert.fail('halted workbench called the engine');
  for (const { engine } of [sim, peer]) {
    engine.setEffect = rejectEngineCall;
    engine.setBranchingParams = rejectEngineCall;
    engine.getBranchingStats = rejectEngineCall;
    engine.setTemporalSampling = rejectEngineCall;
    engine.setResolution = rejectEngineCall;
  }
  byId.growthSpeed_container.querySelector('input').dispatch('input');
  byId.regrowBtn.dispatch('click');
  byId.reseedBtn.dispatch('click');
  byId.stepBtn.dispatch('click');
  gui.ctrl('povFidelity').setValue(true);
  gui.ctrl('resolution').setValue('Holosphere (144x40)');
  frame();
  assert.equal(draw.mock.callCount(), 1);
  assert.equal(peer.getStats(), null);
  assert.equal(sim.getStats(), null);
});
