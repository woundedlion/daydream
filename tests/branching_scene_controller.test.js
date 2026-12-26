import { test } from 'node:test';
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
const sliderContainers = Array.from(branchingHtml.matchAll(/\bid="(\w+)_container"/g), ([, key]) => key);

test('the branching page holds one container per slider', () => {
  assert.deepEqual(sliderContainers.toSorted(), Object.keys(SLIDER_SPECS).sort());
});

test('branching selects offer accepted modes and include every authored preset mode', () => {
  for (const [key, defaultValue] of Object.entries(BRANCHING_DEFAULTS)) {
    if (typeof defaultValue !== 'string' || key === 'palette') continue;
    const id = `${key}Select`;
    const options = selectOptions.get(id);
    assert.ok(options?.length, `${id} must carry options`);
    const fallback = { ...BRANCHING_DEFAULTS, [key]: null };
    const values = options.map(({ value }) => value);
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

  if (split) {
    byId.compareNoiseSelect.value = 'simplex';
    byId.compareNoiseSelect.dispatch('change');
  }
  return { byId, doc, winHost, sim, compareSim, mockStorage, backingStore,
    controller, expectSync, slider, select, set, cameraResets: () => cameraResets };
}

test('No Noise disables noise controls until a comparison pane requires them', (t) => {
  const { byId, sim, compareSim, expectSync } = branchingFixture(t);
  assert.equal(byId.splitDivider.hidden, true);
  assert.equal(byId.splitLabels.hidden, true);
  assert.ok(byId.modeNote.textContent.length > 15);
  assert.ok(byId.forkDepth_container.title.length > 10);
  assert.equal(byId.forkDepth_container.querySelector('input').title, byId.forkDepth_container.title);

  const noiseDriftInput = byId.noiseDrift_container.querySelector('input');
  byId.noiseTypeSelect.value = 'none';
  expectSync(() => byId.noiseTypeSelect.dispatch('change'));
  assert.equal(byId.noiseStrength_container.querySelector('input').disabled, true);
  assert.equal(byId.noiseScale_container.querySelector('input').disabled, true);
  assert.equal(noiseDriftInput.disabled, true);
  assert.equal(byId.octaves_container.querySelector('input').disabled, true);
  assert.equal(byId.noiseScale_container.querySelector('.slider-label').textContent, '—');

  byId.compareNoiseSelect.value = 'simplex';
  byId.compareNoiseSelect.dispatch('change');
  assert.equal(sim.params.compareNoise, 'simplex');
  assert.equal(compareSim.params.noiseType, 'simplex');
  assert.equal(byId.octaves_container.querySelector('input').disabled, false);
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
  const { byId } = branchingFixture(t);
  const gain = byId.gain_container.querySelector('input');
  const lacunarity = byId.lacunarity_container.querySelector('input');
  const roughness = byId.roughness_container.querySelector('input');
  const octaves = byId.octaves_container.querySelector('input');
  const subdivisions = byId.subdivisions_container.querySelector('input');
  octaves.value = '1';
  octaves.dispatch('input');
  assert.equal(gain.disabled, true);
  assert.notEqual(byId.gain_container.querySelector('.slider-label').textContent, '—');
  for (const levels of [2, 1, 0]) {
    subdivisions.value = String(levels);
    subdivisions.dispatch('input');
    assert.equal(lacunarity.disabled, levels < 2);
    assert.equal(roughness.disabled, levels < 2);
    assert.notEqual(byId.lacunarity_container.querySelector('.slider-label').textContent, '—');
  }
  octaves.value = '2';
  octaves.dispatch('input');
  assert.equal(gain.disabled, false);
  assert.equal(lacunarity.disabled, false);
  assert.equal(roughness.disabled, true);
});

test('zero warp disables the noise sliders unless steering or color reads the noise', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const noiseControls = ['noiseSpeed', 'noiseDrift', 'noiseScale', 'octaves', 'lacunarity', 'gain'];
  const disabled = () => noiseControls.filter((key) => slider(key).disabled);
  select(byId.colorModeSelect, 'age');
  for (const steering of ['deflect', 'align']) {
    select(byId.steeringModeSelect, steering);
    const warp = slider('noiseStrength').value;
    assert.deepEqual(disabled(), [], steering);
    set('noiseStrength', '0');
    assert.deepEqual(disabled(), noiseControls, steering);
    assert.equal(slider('noiseStrength').disabled, false);

    select(byId.colorModeSelect, 'noise');
    assert.deepEqual(disabled(), [], `${steering} with noise color`);
    select(byId.colorModeSelect, 'age');
    select(byId.steeringModeSelect, 'modulated');
    assert.deepEqual(disabled(), [], 'modulated');
    select(byId.steeringModeSelect, steering);
    assert.deepEqual(disabled(), noiseControls, steering);

    set('noiseStrength', warp);
    assert.deepEqual(disabled(), [], steering);
  }
});

test('modulated steering at zero warp disables noise sliders that nothing modulates', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const noiseControls = ['noiseSpeed', 'noiseDrift', 'noiseScale', 'octaves', 'lacunarity', 'gain'];
  const enabled = () => noiseControls.filter((key) => !slider(key).disabled);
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
  assert.deepEqual(enabled(), noiseControls, 'warp steers by the noise');
  set('noiseStrength', '0');
  assert.deepEqual(enabled(), [], 'smooth chains');
  assert.deepEqual(enabledWith('maxDepth', '2'), noiseControls, 'tip splits');

  set('subdivisions', '2');
  set('forkDepth', '0');
  assert.deepEqual(enabled(), noiseControls, 'midpoint displacement');
  set('jaggedness', '0');
  assert.deepEqual(enabled(), [], 'no displacement or forks');
  set('forkDepth', '1');
  assert.deepEqual(enabled(), noiseControls, 'midpoint forks');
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
  const { byId, sim, compareSim, expectSync } = branchingFixture(t, { split: true });
  const beforeNoise = [sim.generation, compareSim.generation];
  byId.noiseTypeSelect.value = 'ridged';
  expectSync(() => byId.noiseTypeSelect.dispatch('change'));
  assert.equal(sim.params.noiseType, 'ridged');
  assert.ok(sim.generation > beforeNoise[0], 'primary regrows');
  assert.ok(compareSim.generation > beforeNoise[1], 'compare pane regrows');
});

test('Animate Noise clears the saved preset and disables drift', (t) => {
  const { byId, sim, mockStorage, expectSync } = branchingFixture(t);
  const noiseDriftInput = byId.noiseDrift_container.querySelector('input');
  byId.presetSelect.value = 'storm';
  expectSync(() => byId.presetSelect.dispatch('change'));
  assert.equal(sim.params.palette, 'plasma');

  const stormBtn = byId.presetGrid.children.find((button) => button.dataset.preset === 'storm');
  assert.equal(stormBtn.getAttribute('aria-pressed'), 'true');

  expectSync(() => byId.toggleAnimateNoise.dispatch('click'));
  assert.equal(sim.params.animateNoise, false);
  assert.equal(noiseDriftInput.disabled, true);
  assert.equal(byId.presetSelect.value, '');
  assert.equal(stormBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(loadSavedBranchingState(mockStorage).activePresetId, '');
});

test('Regrow refreshes the scene', (t) => {
  const { byId, expectSync } = branchingFixture(t);
  expectSync(() => byId.regrowBtn.dispatch('click'));
});

test('fork depth gates midpoint fork chance', (t) => {
  const { byId, expectSync } = branchingFixture(t);
  byId.presetSelect.value = 'storm';
  expectSync(() => byId.presetSelect.dispatch('change'));
  const forkDepthInput = byId.forkDepth_container.querySelector('input');
  forkDepthInput.value = '0';
  expectSync(() => forkDepthInput.dispatch('input'));
  assert.equal(byId.midpointForkChance_container.querySelector('input').disabled, true);
  forkDepthInput.value = '2';
  expectSync(() => forkDepthInput.dispatch('input'));
  assert.equal(byId.midpointForkChance_container.querySelector('input').disabled, false);
});

test('a motif promotes zero subdivisions and controls midpoint bias', (t) => {
  const { byId, sim } = branchingFixture(t, { split: true });
  const tendrilsBtn = byId.presetGrid.children.find((b) => b.dataset.preset === 'tendrils');
  assert.ok(tendrilsBtn);
  tendrilsBtn.dispatch('click');
  assert.equal(sim.params.subdivisions, 0);
  assert.equal(sim.params.compareNoise, 'simplex', 'preset switch keeps compare pane active');
  assert.equal(byId.jaggedness_container.querySelector('input').disabled, true);
  assert.equal(byId.midpointForkChance_container.querySelector('input').disabled, false);

  byId.midpointModeSelect.value = 'dragon';
  byId.midpointModeSelect.dispatch('change');
  assert.equal(sim.params.subdivisions, 4);
  assert.equal(byId.jaggedness_container.querySelector('input').disabled, false);

  const midBiasInput = byId.midpointBias_container.querySelector('input');
  byId.midpointModeSelect.value = 'flowsnake';
  byId.midpointModeSelect.dispatch('change');
  assert.equal(midBiasInput.disabled, true);
  byId.midpointModeSelect.value = 'koch';
  byId.midpointModeSelect.dispatch('change');
  assert.equal(midBiasInput.disabled, false);
});

test('seed edits normalize on commit without redundant regrowth', (t) => {
  const { byId, doc, sim, compareSim, expectSync } = branchingFixture(t, { split: true });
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
  byId.seedInput.value = '000';
  byId.seedInput.dispatch('change');
  assert.deepEqual(regrowths(), afterInput);
  assert.equal(byId.seedInput.value, '0');
  assert.equal(byId.seedStatus.textContent, 'Seed 0');

  byId.seedInput.value = '4000000000';
  byId.seedInput.dispatch('change');
  assert.equal(sim.params.seed, 4000000000);
  assert.equal(byId.seedStatus.textContent, 'Seed 4000000000');

  const afterChange = regrowths();
  byId.seedInput.value = '';
  byId.seedInput.dispatch('change');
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
  const { byId, sim } = branchingFixture(t, { split: true });
  const spanArc = byId.splitInterval_container.querySelector('input');
  const levels = byId.subdivisions_container.querySelector('input');
  const splitShape = ['childCount', 'lateralChance', 'angleJitter', 'terminationChance', 'intervalJitter'];
  const forkControls = [
    'maxDepth', 'forkDepth', 'midpointForkChance', 'branchAngle', 'branchAsymmetry',
    'lengthDecay', 'speedDecay', 'depthFadeScale', 'spiral', 'smoothing', 'noiseStrength',
  ];
  const noiseControls = ['noiseSpeed', 'noiseDrift', 'noiseScale', 'octaves', 'lacunarity', 'gain'];
  for (const layout of ['loop', 'cage']) {
    byId.rootLayoutSelect.value = layout;
    byId.rootLayoutSelect.dispatch('change');
    for (const mode of ['continuous', 'burst', 'relay']) {
      byId.growthModeSelect.value = mode;
      byId.growthModeSelect.dispatch('change');
      assert.equal(sim.params.growthMode, mode);
      assert.equal(spanArc.disabled, mode !== 'relay');
      levels.value = '0';
      levels.dispatch('input');
      assert.equal(byId.steeringModeSelect.disabled, mode !== 'relay');
      assert.equal(byId.tropism_container.querySelector('input').disabled, layout === 'cage' && mode !== 'relay');
      for (const [colorMode, unread] of [['noise', false], ['age', mode !== 'relay']]) {
        byId.colorModeSelect.value = colorMode;
        byId.colorModeSelect.dispatch('change');
        for (const key of noiseControls) {
          assert.equal(byId[key + '_container'].querySelector('input').disabled, unread, `${colorMode} ${key}`);
        }
      }
      for (const key of forkControls) {
        assert.equal(byId[key + '_container'].querySelector('input').disabled, mode !== 'relay', key);
      }
      for (const key of splitShape) {
        assert.equal(byId[key + '_container'].querySelector('input').disabled, true, key);
      }
      levels.value = '2';
      levels.dispatch('input');
      assert.equal(byId.steeringModeSelect.disabled, false);
      assert.equal(byId.tropism_container.querySelector('input').disabled, false);
      for (const key of [...forkControls, ...splitShape, ...noiseControls]) {
        assert.equal(byId[key + '_container'].querySelector('input').disabled, false, key);
      }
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
  const { byId, slider, set } = branchingFixture(t);
  byId.rootLayoutSelect.value = 'cage';
  byId.rootLayoutSelect.dispatch('change');
  byId.growthModeSelect.value = 'continuous';
  byId.growthModeSelect.dispatch('change');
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
    for (const key of ['noiseSpeed', 'noiseDrift', 'noiseScale', 'octaves', 'lacunarity', 'gain']) {
      assert.equal(slider(key).disabled, mode !== 'noise', key);
    }
  }
});

test('Koch and Flowsnake fixed edges use span jitter only for side forks', (t) => {
  const { byId, select } = branchingFixture(t);
  const jitter = byId.intervalJitter_container.querySelector('input');
  const depth = byId.forkDepth_container.querySelector('input');
  select(byId.rootLayoutSelect, 'loop');
  for (const mode of ['koch', 'flowsnake']) {
    select(byId.midpointModeSelect, mode);
    select(byId.growthModeSelect, 'burst');
    depth.value = '0';
    depth.dispatch('input');
    assert.equal(jitter.disabled, true, mode);
    depth.value = '1';
    depth.dispatch('input');
    assert.equal(jitter.disabled, false, mode);
    depth.value = '0';
    depth.dispatch('input');
    select(byId.growthModeSelect, 'relay');
    assert.equal(jitter.disabled, true, mode);
    depth.value = '1';
    depth.dispatch('input');
    assert.equal(jitter.disabled, false, mode);
  }
});

test('fixed-edge relays without forks disable the sliders that only shape forks', (t) => {
  const { byId, slider, select, set } = branchingFixture(t);
  const forkOnly = ['childCount', 'lateralChance', 'terminationChance', 'angleJitter', 'depthFadeScale'];
  select(byId.growthModeSelect, 'relay');
  for (const layout of ['loop', 'cage']) {
    select(byId.rootLayoutSelect, layout);
    for (const levels of ['0', '2']) {
      set('subdivisions', levels);
      for (const [key, restored] of [['forkDepth', '3'], ['midpointForkChance', '58']]) {
        set(key, '0');
        assert.deepEqual(forkOnly.filter((fork) => !slider(fork).disabled), [], `${layout} ${levels} ${key}`);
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
  const { byId, slider, set } = branchingFixture(t);
  set('maxDepth', '1');
  for (const layout of ['single', 'bipolar']) {
    byId.rootLayoutSelect.value = layout;
    byId.rootLayoutSelect.dispatch('change');
    for (const mode of ['continuous', 'burst', 'relay']) {
      byId.growthModeSelect.value = mode;
      byId.growthModeSelect.dispatch('change');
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

test('keyboard shortcuts respect focus and key repeat', (t) => {
  const { byId, controller, doc, winHost, sim } = branchingFixture(t);
  byId.playPauseBtn.dispatch('click');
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
  const range = byId.growthSpeed_container.querySelector('input');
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
  const { byId, controller, winHost, sim, compareSim, expectSync } = branchingFixture(t, { split: true });
  const range = byId.growthSpeed_container.querySelector('input');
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
  const { byId, doc, win } = buildFakeBranchingDom();
  const sim = new BranchingSimulator(primary);
  t.after(() => sim.dispose());
  const controller = createBranchingController(sim, {
    syncScene() {}, resetCamera() {}, stepFrame() {}, doc, win, storage: null,
  });
  t.after(() => controller.dispose());
  const width = byId.lineWidth_container.querySelector('input');
  const taper = byId.widthTaper_container.querySelector('input');
  assert.equal(width.disabled, true);
  assert.equal(taper.disabled, true);
  assert.equal(byId.glowIntensity_container.querySelector('input').disabled, false);
  byId.strokeSelect.value = 'scan';
  byId.strokeSelect.dispatch('change');
  assert.equal(width.disabled, false);
  assert.equal(taper.disabled, false);
  assert.equal(sim.params.stroke, 'scan');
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

test('storage helpers and sparse/throwing environments degrade safely without throwing', (t) => {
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
  const resolved = resolveBranchingStorage(workingWin);
  assert.equal(resolved, workingWin.localStorage);

  assert.equal(loadSavedBranchingState(null), null);
  map.set(BRANCHING_STORAGE_KEY, '{bad json');
  assert.equal(loadSavedBranchingState(resolved), null);
  map.set(BRANCHING_STORAGE_KEY, '[1,2,3]');
  assert.equal(loadSavedBranchingState(resolved), null);
  map.set(BRANCHING_STORAGE_KEY, 'x'.repeat(20000));
  assert.equal(loadSavedBranchingState(resolved), null);

  const throwingStore = {
    getItem() { throw new Error('Denied'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('Denied'); },
  };
  assert.equal(loadSavedBranchingState(throwingStore), null);
  saveBranchingState(throwingStore, BRANCHING_DEFAULTS, 'storm');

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
  throwingController.dispose();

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

test('branching views render in sync and stop both panes after an engine trap', async (t) => {
  const { byId, doc, win } = buildFakeBranchingDom();
  const drivers = [];
  const gui = fakeGui('view');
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
  t.mock.module('../src/renderer/driver.js', { namedExports: { Daydream: Driver } });
  t.mock.module('../src/ui/gui.js', { namedExports: { GUI: class { constructor() { return gui; } } } });
  const { createBranchingScene } = await import('../src/workbench/branching/branching_scene.js');
  const sim = new BranchingSimulator(primary, {compareNoise: 'curl'});
  const peer = new BranchingSimulator(secondary, {noiseType: 'curl'});
  const scene = createBranchingScene(sim, peer);
  t.after(() => {
    scene.dispose();
    sim.dispose();
    peer.dispose();
    assert.ok(drivers.every((driver) => driver.disposed));
  });
  const controller = createBranchingController(sim, {
    compareSim: peer, syncScene: scene.sync, resetCamera: scene.resetCamera,
    stepFrame: scene.stepFrame, doc, win, storage: null,
  });
  let paused = false;
  const logError = t.mock.method(console, 'error', () => {});
  scene.start({ ...controller, isPaused: () => paused });
  const [main, other] = drivers;
  const frame = main.renderer.frame;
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

  paused = false;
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
  gui.ctrl('povFidelity').setValue(false);
  gui.ctrl('resolution').setValue('Holosphere (144x40)');
  frame();
  assert.equal(draw.mock.callCount(), 1);
  assert.equal(peer.getStats(), null);
  assert.equal(sim.getStats(), null);
});
