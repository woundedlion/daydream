import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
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
import { createBranchingScene } from '../src/workbench/branching/branching_scene.js';
import { createBranchingPhantasm } from '../src/workbench/branching/branching_phantasm.js';
import { PHANTASM_DISPLAY } from '../src/renderer/frame_constants.js';
import {
  BRANCHING_STORAGE_KEY,
  createBranchingController,
  loadSavedBranchingState,
  resolveBranchingStorage,
  saveBranchingState,
} from '../src/workbench/branching/branching_controller.js';

restoreDocumentAfterEach();
restoreWindowAfterEach();

const branchingHtml = readFileSync(new URL('../tools/branching.html', import.meta.url), 'utf8');
const selectOptions = new Map(Array.from(
  branchingHtml.matchAll(/<select\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g),
  ([, id, options]) => [id, Array.from(options.matchAll(/<option\b[^>]*\bvalue="([^"]*)"[^>]*>([^<]*)<\/option>/g),
    ([, value, label]) => ({ value, label }))],
));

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

test('createBranchingScene syncs GPU state, split-viewport comparison scissors, visibility pause, and disposal', (t) => {
  const sim = new BranchingSimulator({ growthMode: 'continuous', showTips: true, compareNoise: 'off' });
  t.after(() => sim.dispose());
  const compareSim = new BranchingSimulator({ growthMode: 'continuous', noiseType: 'none', compareNoise: 'off' });
  t.after(() => compareSim.dispose());
  /** @type {(() => void)|null} */
  let animateCb = null;
  /** @type {(() => void)|null} */
  let afterRenderCb = null;
  /** @type {(() => void)|null} */
  let afterResizeCb = null;
  let sceneDisposed = 0;
  let controlUpdates = 0;
  /** @type {boolean[]} */
  const scissorStates = [];
  /** @type {Array<[number, number, number, number]>} */
  const viewports = [];
  let scissor;
  const pane = () => ({ enabled: scissorStates.at(-1), viewport: viewports.at(-1), scissor });
  const compareRenders = [];

  const stageEl = { clientWidth: 800, clientHeight: 600 };
  const fakeDoc = /** @type {any} */ ({
    hidden: false,
    listeners: new Map(),
    getElementById: (/** @type {string} */ id) => (id === 'canvasContainer' ? stageEl : null),
    addEventListener(/** @type {string} */ type, /** @type {Function} */ fn) {
      this.listeners.set(type, fn);
    },
    removeEventListener(/** @type {string} */ type, /** @type {Function} */ fn) {
      if (this.listeners.get(type) === fn) this.listeners.delete(type);
    },
  });

  const fakeSceneHandle = () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(5, 5, 5);
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 8), new THREE.MeshBasicMaterial());
    scene.add(sphere);
    const controls = /** @type {any} */ ({
      autoRotate: false,
      target: new THREE.Vector3(1, 2, 3),
      update() { controlUpdates += 1; },
      dispose() {},
    });
    const renderer = /** @type {any} */ ({
      setScissorTest(/** @type {boolean} */ on) { scissorStates.push(on); },
      setViewport(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) {
        viewports.push([x, y, w, h]);
      },
      setScissor(...bounds) { scissor = bounds; },
      render() { compareRenders.push(pane()); },
    });
    return {
      scene,
      camera,
      renderer,
      controls,
      sphere,
      lights: [],
      resize() {},
      dispose() { sceneDisposed += 1; },
    };
  };

  let frameSteps = 0;
  const handle = createBranchingScene(sim, {
    compareSim,
    doc: fakeDoc,
    onFrame: (dt) => {
      frameSteps += 1;
      sim.step(dt);
      if (sim.params.compareNoise !== 'off') compareSim.step(dt);
    },
    initSceneFn: (containerId, canvasId, opts = {}) => {
      animateCb = /** @type {() => void} */ (opts.onAnimate ?? null);
      afterRenderCb = /** @type {() => void} */ (opts.onAfterRender ?? null);
      afterResizeCb = /** @type {() => void} */ (opts.onAfterResize ?? null);
      animateCb?.();
      return fakeSceneHandle();
    },
  });

  assert.ok(handle.segmentMesh.geometry.instanceCount > 0);
  assert.ok(handle.compareSegmentMesh);
  assert.equal(handle.tipPoints.visible, true);

  // Single-view frame renders primary only (no compare pass).
  animateCb?.();
  afterRenderCb?.();
  assert.equal(frameSteps, 1);
  assert.equal(compareRenders.length, 0);
  assert.equal(handle.camera.fov, 45);

  sim.setParams({ compareNoise: 'none' });
  for (const width of [800, 801]) {
    stageEl.clientWidth = width;
    const left = [0, 0, 400, 600];
    const right = [400, 0, width - 400, 600];
    animateCb?.();
    assert.deepEqual(pane(), { enabled: true, viewport: left, scissor: left });
    afterRenderCb?.();
    assert.deepEqual(compareRenders.splice(0), [{ enabled: true, viewport: right, scissor: right }]);
    assert.ok(handle.camera.fov > 45);
  }

  handle.resetCamera();
  const sphereRadiusAngle = Math.asin(1 / handle.camera.position.length());
  const assertFits = () => {
    const horizontalHalfAngle = Math.atan(1 / handle.camera.projectionMatrix.elements[0]);
    assert.ok(horizontalHalfAngle > sphereRadiusAngle);
  };
  stageEl.clientWidth = 585;
  stageEl.clientHeight = 768;
  afterResizeCb?.();
  animateCb?.();
  assert.equal(handle.camera.aspect, 292 / 768);
  assertFits();
  afterRenderCb?.();
  assert.equal(handle.camera.aspect, 293 / 768);
  assertFits();

  handle.camera.position.multiplyScalar(0.7);
  const zoomedPosition = handle.camera.position.clone();
  stageEl.clientWidth = 801;
  stageEl.clientHeight = 600;

  // Resize hook + returning to single view disables scissor test and restores full viewport.
  afterResizeCb?.();
  sim.setParams({ compareNoise: 'off' });
  viewports.length = 0;
  animateCb?.();
  afterRenderCb?.();
  assert.equal(scissorStates.at(-1), false);
  assert.deepEqual(viewports, [[0, 0, 801, 600]]);
  assert.deepEqual(handle.camera.position, zoomedPosition);
  assert.equal(handle.camera.fov, 45);

  // Hidden-tab visibility guard skips frame stepping cleanly.
  fakeDoc.hidden = true;
  fakeDoc.listeners.get('visibilitychange')?.();
  const stepsBeforeHidden = frameSteps;
  animateCb?.();
  assert.equal(frameSteps, stepsBeforeHidden);
  fakeDoc.hidden = false;

  sim.setParams({
    showNoiseField: true,
    noiseType: 'curl',
    palette: 'ember',
    fadeCurve: 'afterglow',
    colorMode: 'lineage',
    showWireframe: false,
    autoRotate: true,
    lineWidth: 3.0,
  });
  handle.syncGpuState();
  assert.equal(handle.backdropMesh.material.depthWrite, true);
  assert.equal(handle.backdropMesh.material.uniforms.uNoiseType.value, 1);
  assert.ok(Math.abs(handle.segmentMesh.material.uniforms.uBaseWorldWidth.value - 3.0 * Math.PI / 144) < 1e-6);
  assert.equal(handle.controls.autoRotate, true);

  handle.resetCamera();
  assert.ok(Math.abs(handle.camera.position.x - 1.55) < 1e-6);
  assert.equal(handle.controls.target.x, 0);
  assert.ok(controlUpdates > 0);

  const disposed = [];
  handle.backdropMesh.geometry.addEventListener('dispose', () => disposed.push('primaryBackdrop'));
  handle.compareSegmentMesh.geometry.addEventListener('dispose', () => disposed.push('compareRibbon'));

  handle.dispose();
  assert.equal(sceneDisposed, 1);
  assert.equal(fakeDoc.listeners.size, 0);
  assert.deepEqual(disposed, ['primaryBackdrop', 'compareRibbon']);
});

test('ribbon uploads cover the latest packed segments after steps and regrows', (t) => {
  const sim = new BranchingSimulator({
    noiseType: 'none', growthMode: 'continuous', growthSpeed: 4,
    rootCount: 16, maxDepth: 6, subdivisions: 0, spawnRate: 16,
  });
  t.after(() => sim.dispose());
  const handle = createBranchingScene(sim, {
    doc: /** @type {any} */ (null),
    initSceneFn: () => ({
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      renderer: /** @type {any} */ ({}),
      controls: /** @type {any} */ ({}),
      sphere: null,
      lights: [],
      resize() {},
      dispose() {},
    }),
  });
  t.after(handle.dispose);
  const geometry = handle.segmentMesh.geometry;
  const attrs = ['aStart', 'aEnd', 'aMeta', 'aTiming', 'aExtra'].map((name) =>
    /** @type {THREE.InstancedBufferAttribute} */ (geometry.getAttribute(name)));
  /** @param {{start: number, count: number}[]} ranges Ranges in segment slots. */
  const assertRanges = (ranges) => {
    for (const { itemSize, updateRanges } of attrs) {
      assert.deepEqual(updateRanges, ranges.map(({start, count}) => ({
        start: start * itemSize, count: count * itemSize,
      })));
    }
    assert.equal(geometry.instanceCount, sim.segmentTotal);
  };
  const recordUpload = () => {
    for (const attr of attrs) attr.onUploadCallback();
  };

  assertRanges([{ start: 0, count: sim.segmentTotal }]);
  recordUpload();

  sim.step(0.1);
  handle.syncGpuState();
  sim.step(0.1);
  handle.syncGpuState();
  assertRanges([{ start: 0, count: sim.segmentTotal }]);
  recordUpload();

  sim.regrow();
  handle.syncGpuState();
  assertRanges(sim.segmentTotal > 0 ? [{ start: 0, count: sim.segmentTotal }] : []);
  recordUpload();
  sim.step(0.1);
  handle.syncGpuState();
  assertRanges([{ start: 0, count: sim.segmentTotal }]);
  recordUpload();
});

test('Phantasm binds the GPU capture to the LED material and restores the render target', () => {
  const previousTarget = new THREE.WebGLCubeRenderTarget(1);
  /** @type {THREE.WebGLRenderTarget|null} */
  let target = previousTarget;
  let face = 3;
  /** @type {THREE.WebGLRenderTarget[]} */
  const captures = [];
  const renderer = /** @type {any} */ ({
    coordinateSystem: THREE.WebGLCoordinateSystem,
    xr: { enabled: false },
    getRenderTarget: () => target,
    getActiveCubeFace: () => face,
    getActiveMipmapLevel: () => 0,
    setRenderTarget(/** @type {THREE.WebGLRenderTarget|null} */ next, nextFace = 0) {
      target = next;
      face = nextFace;
    },
    render() {
      if (target && !(target instanceof THREE.WebGLCubeRenderTarget)) captures.push(target);
    },
  });
  const phantasm = createBranchingPhantasm(renderer, new THREE.Scene(), new THREE.Scene());
  try {
    const { w, h } = PHANTASM_DISPLAY;
    const compile = /** @type {any} */ ({
      uniforms: {},
      vertexShader: THREE.ShaderLib.basic.vertexShader,
      fragmentShader: THREE.ShaderLib.basic.fragmentShader,
    });
    phantasm.mesh.material.onBeforeCompile(compile, renderer);
    const texture = compile.uniforms.uDotColorTexture.value;
    assert.equal(texture.format, THREE.RGBAIntegerFormat);
    assert.equal(texture.type, THREE.UnsignedShortType);
    assert.equal(phantasm.mesh.count, w * h);
    for (let frame = 0; frame < 2; frame++) {
      phantasm.update();
      assert.equal(captures.length, 2 * (frame + 1));
      const captured = captures.at(-1);
      assert.ok(captured);
      assert.equal(captured.texture, texture);
      assert.equal(captured.width, w);
      assert.equal(captured.height, h);
      assert.equal(target, previousTarget);
      assert.equal(face, 3);
    }
  } finally {
    phantasm.dispose();
    previousTarget.dispose();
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

  for (const id of [
    'toggleAnimateNoise', 'toggleNoiseBackdrop',
    'toggleTips', 'toggleWireframe', 'toggleRotate',
  ]) {
    register(id, 'button');
  }

  for (const key of Object.keys(SLIDER_SPECS)) {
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

test('branching steering and lacunarity follow the active noise and midpoint modes', () => {
  const { byId, doc, win } = buildFakeBranchingDom();
  const sim = new BranchingSimulator({
    growthMode: 'burst', rootCount: 1, subdivisions: 2,
    noiseType: 'none', compareNoise: 'none', steeringMode: 'modulated',
  });
  const compareSim = new BranchingSimulator({ noiseType: 'none' });
  const controller = createBranchingController(sim, {
    compareSim,
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    storage: null,
  });
  const steering = byId.steeringModeSelect;
  const compare = byId.compareNoiseSelect;
  const lacunarity = byId.lacunarity_container.querySelector('input');
  const subdivisions = byId.subdivisions_container.querySelector('input');

  assert.equal(steering.disabled, false);
  steering.value = 'deflect';
  steering.dispatch('change');
  assert.equal(sim.params.steeringMode, 'deflect');
  assert.equal(compareSim.params.steeringMode, 'deflect');
  assert.equal(steering.disabled, true);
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
  controller.dispose();
});

test('branching stats surface an engine-refused params write until one applies', () => {
  const { byId, doc, win } = buildFakeBranchingDom();
  const sim = new BranchingSimulator({ growthMode: 'burst', rootCount: 1, compareNoise: 'off' });
  const controller = createBranchingController(sim, {
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    storage: null,
  });
  assert.doesNotMatch(byId.branchStats.textContent, /rejected/);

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
  controller.dispose();
});

test('createBranchingController wires split comparison, noise ladder disabling, seed input, persistence, and reset', () => {
  const { byId, doc, win, winHost } = buildFakeBranchingDom();
  const sim = new BranchingSimulator();
  const compareSim = new BranchingSimulator({ noiseType: 'none' });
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
    syncScene: () => { syncCalls += 1; },
    resetCamera: () => { cameraResets += 1; },
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    storage: mockStorage,
    reducedMotion: false,
  });

  assert.equal(controller.isPaused(), false);
  assert.equal(byId.splitDivider.hidden, true);
  assert.equal(byId.splitLabels.hidden, true);
  assert.ok(byId.modeNote.textContent.length > 15);
  assert.ok(byId.forkDepth_container.title.length > 10);

  const noiseDriftInput = byId.noiseDrift_container.querySelector('input');
  // Noise ladder control disabling and '—' readout:
  // 1) 'none' disables strength, frequency, and octaves.
  byId.noiseTypeSelect.value = 'none';
  byId.noiseTypeSelect.dispatch('change');
  assert.equal(byId.noiseStrength_container.querySelector('input').disabled, true);
  assert.equal(byId.noiseScale_container.querySelector('input').disabled, true);
  assert.equal(noiseDriftInput.disabled, true);
  assert.equal(byId.octaves_container.querySelector('input').disabled, true);
  assert.equal(byId.noiseScale_container.querySelector('.slider-label').textContent, '—');

  // 2) Enabling Compare With 'simplex' unlocks multi-octave sliders and shows split HUD badges.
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

  // Changing primary noiseType while compareNoise is active regrows both viewports in lockstep.
  byId.noiseTypeSelect.value = 'ridged';
  byId.noiseTypeSelect.dispatch('change');
  assert.equal(sim.params.noiseType, 'ridged');

  // Lockstep tick advances both primary and compare simulators identically.
  const t0 = sim.simTime;
  controller.tick(0.05);
  assert.ok(sim.simTime > t0);
  assert.equal(compareSim.simTime, sim.simTime);

  // Switch toggles (animateNoise clears preset; autoRotate preserves preset) & presetSelect dropdown.
  byId.presetSelect.value = 'storm';
  byId.presetSelect.dispatch('change');
  assert.equal(sim.params.palette, 'plasma');

  byId.toggleRotate.dispatch('click');
  assert.equal(sim.params.autoRotate, true);
  assert.equal(byId.presetSelect.value, 'storm');

  const stormBtn = byId.presetGrid.children.find((button) => button.dataset.preset === 'storm');
  assert.equal(stormBtn.getAttribute('aria-pressed'), 'true');

  byId.toggleAnimateNoise.dispatch('click');
  assert.equal(sim.params.animateNoise, false);
  assert.equal(noiseDriftInput.disabled, true);
  assert.equal(byId.presetSelect.value, '');
  assert.equal(stormBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(loadSavedBranchingState(mockStorage).activePresetId, '');

  byId.regrowBtn.dispatch('click');

  // Fork depth 0 disables midpointForkChance; forkDepth > 0 re-enables it even at subdivisions=0.
  const forkDepthInput = byId.forkDepth_container.querySelector('input');
  forkDepthInput.value = '0';
  forkDepthInput.dispatch('input');
  assert.equal(byId.midpointForkChance_container.querySelector('input').disabled, true);
  forkDepthInput.value = '2';
  forkDepthInput.dispatch('input');
  assert.equal(byId.midpointForkChance_container.querySelector('input').disabled, false);

  // Selecting Flow Tendrils (subdivisions === 0) disables midpoint displacement sliders;
  // picking 'dragon' promotes subdivisions to 4.
  const tendrilsBtn = byId.presetGrid.children.find((b) => b.dataset.preset === 'tendrils');
  assert.ok(tendrilsBtn);
  tendrilsBtn.dispatch('click');
  assert.equal(sim.params.subdivisions, 0);
  assert.equal(sim.params.compareNoise, 'simplex', 'preset switch keeps compare pane active');
  assert.equal(byId.jaggedness_container.querySelector('input').disabled, true);

  byId.midpointModeSelect.value = 'dragon';
  byId.midpointModeSelect.dispatch('change');
  assert.equal(sim.params.subdivisions, 4);
  assert.equal(byId.jaggedness_container.querySelector('input').disabled, false);

  // Direct editable 32-bit seed input + crypto Reseed button.
  byId.seedInput.value = '0';
  byId.seedInput.dispatch('input');
  assert.equal(sim.params.seed, 0);
  assert.equal(compareSim.params.seed, 0);

  const segmentVersions = () => [sim.segmentsVersion, compareSim.segmentsVersion];
  const afterInput = segmentVersions();
  byId.seedInput.value = '000';
  byId.seedInput.dispatch('change');
  assert.deepEqual(segmentVersions(), afterInput);
  assert.equal(byId.seedInput.value, '0');
  assert.equal(byId.seedStatus.textContent, 'Seed 0');

  byId.seedInput.value = '4000000000';
  byId.seedInput.dispatch('change');
  assert.equal(sim.params.seed, 4000000000);
  assert.equal(byId.seedStatus.textContent, 'Seed 4000000000');

  const afterChange = segmentVersions();
  byId.seedInput.value = '';
  byId.seedInput.dispatch('change');
  assert.equal(sim.params.seed, 4000000000);
  assert.equal(byId.seedInput.value, '4000000000');
  assert.deepEqual(segmentVersions(), afterChange);

  byId.reseedBtn.dispatch('click');
  assert.equal(sim.params.seed, 246813579);
  assert.equal(compareSim.params.seed, 246813579);
  assert.equal(byId.seedInput.value, '246813579');

  // Saved state round-trips through loadSavedBranchingState.
  const loaded = loadSavedBranchingState(mockStorage);
  assert.ok(loaded);
  assert.equal(loaded.params.seed, 246813579);
  assert.equal(loaded.params.compareNoise, 'simplex');

  const spanArc = byId.splitInterval_container.querySelector('input');
  byId.growthModeSelect.value = 'continuous';
  byId.growthModeSelect.dispatch('change');
  byId.rootLayoutSelect.value = 'loop';
  byId.rootLayoutSelect.dispatch('change');
  assert.equal(spanArc.disabled, true);

  // Transport, keyboard shortcuts, and Reset Defaults.
  byId.growthModeSelect.value = 'relay';
  byId.growthModeSelect.dispatch('change');
  assert.equal(sim.params.growthMode, 'relay');
  assert.equal(spanArc.disabled, false);
  byId.rootLayoutSelect.value = 'cage';
  byId.rootLayoutSelect.dispatch('change');
  assert.equal(spanArc.disabled, false);

  byId.playPauseBtn.dispatch('click');
  assert.equal(controller.isPaused(), true);
  const pausedTime = sim.simTime;
  byId.stepBtn.dispatch('click');
  assert.ok(sim.simTime > pausedTime);
  assert.equal(compareSim.simTime, sim.simTime);

  winHost.dispatch('keydown', { key: '.', target: doc.body });
  winHost.dispatch('keydown', { key: ' ', target: byId.seedInput });
  assert.equal(controller.isPaused(), true);
  winHost.dispatch('keydown', { key: ' ', target: byId.playPauseBtn });
  assert.equal(controller.isPaused(), true);
  const range = byId.growthSpeed_container.querySelector('input');
  assert.equal(range.type, 'range');
  winHost.dispatch('keydown', { key: ' ', target: range });
  assert.equal(controller.isPaused(), false);

  for (const target of [range, byId.playPauseBtn]) {
    controller.tick(0.04);
    assert.ok(sim.simTime > 0);
    winHost.dispatch('keydown', { key: 'r', target });
    assert.equal(sim.simTime, 0);
    assert.equal(compareSim.simTime, 0);
  }

  byId.resetDefaultsBtn.dispatch('click');
  assert.equal(sim.params.seed, BRANCHING_DEFAULTS.seed);
  assert.equal(sim.params.compareNoise, 'off');
  assert.equal(byId.splitDivider.hidden, true);
  assert.equal(backingStore.has(BRANCHING_STORAGE_KEY), false);

  byId.resetCameraBtn.dispatch('click');
  assert.equal(cameraResets, 1);
  assert.ok(syncCalls > 6);

  controller.dispose();
  assert.equal(winHost.listeners.length, 0);
});

test('render model stays a shared view setting across presets and storage', (t) => {
  const { byId, doc, win } = buildFakeBranchingDom();
  const sim = new BranchingSimulator({ compareNoise: 'simplex' });
  const compareSim = new BranchingSimulator({ noiseType: 'simplex' });
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const controller = createBranchingController(sim, {
    compareSim, doc, win, storage, syncScene: () => {}, resetCamera: () => {},
  });

  byId.presetGrid.children.find((button) => button.dataset.preset === 'cesaro').dispatch('click');
  assert.equal(byId.renderModeSelect.value, 'ribbons');
  const versions = [sim.segmentsVersion, compareSim.segmentsVersion];
  const exported = byId.branching_code_output.textContent;

  byId.renderModeSelect.value = 'phantasm';
  byId.renderModeSelect.dispatch('change');
  assert.equal(sim.params.renderMode, 'phantasm');
  assert.equal(compareSim.params.renderMode, 'phantasm');
  assert.deepEqual([sim.segmentsVersion, compareSim.segmentsVersion], versions);
  assert.equal(byId.branching_code_output.textContent, exported);
  assert.equal(byId.presetSelect.value, 'cesaro');
  assert.match(byId.threeCanvas.getAttribute('aria-label'), /Phantasm LED preview/);

  byId.presetGrid.children.find((button) => button.dataset.preset === 'storm').dispatch('click');
  assert.equal(byId.renderModeSelect.value, 'phantasm');
  const saved = loadSavedBranchingState(storage);
  assert.equal(saved.activePresetId, 'storm');
  const restored = new BranchingSimulator(saved.params);
  t.after(() => restored.dispose());
  assert.equal(restored.params.renderMode, 'phantasm');

  byId.renderModeSelect.value = 'ribbons';
  byId.renderModeSelect.dispatch('change');
  assert.equal(sim.params.renderMode, 'ribbons');
  assert.equal(compareSim.params.renderMode, 'ribbons');
  controller.dispose();
});

test('saved palette arrays fall back to the default in the branching export', () => {
  const storage = { getItem: () => JSON.stringify({ params: { palette: ['ember'] } }) };
  const saved = loadSavedBranchingState(storage);
  assert.equal(saved.params.palette, BRANCHING_DEFAULTS.palette);
  const sim = new BranchingSimulator(saved.params);
  assert.ok(branchingCodeString(sim.params).includes(`BranchPalette::${BRANCHING_DEFAULTS.palette.toUpperCase()}`));
});

test('storage helpers and sparse/throwing environments degrade safely without throwing', () => {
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

  const sim = new BranchingSimulator({ compareNoise: 'curl' });
  const compareSim = new BranchingSimulator({ noiseType: 'curl' });
  /** @type {(() => void)|null} */
  let bareAnim = null;
  /** @type {(() => void)|null} */
  let bareAfter = null;
  const bareScene = createBranchingScene(sim, {
    doc: /** @type {any} */ (null),
    initSceneFn: (containerId, canvasId, opts = {}) => {
      bareAnim = /** @type {() => void} */ (opts.onAnimate ?? null);
      bareAfter = /** @type {() => void} */ (opts.onAfterRender ?? null);
      return {
        scene: new THREE.Scene(),
        camera: new THREE.PerspectiveCamera(45, 1, 0.1, 100),
        renderer: /** @type {any} */ ({}),
        controls: /** @type {any} */ ({ autoRotate: false, update() {}, dispose() {} }),
        sphere: null,
        lights: [],
        resize() {},
        dispose() {},
      };
    },
  });
  bareAnim?.();
  bareAfter?.();
  bareScene.resetCamera();
  bareScene.dispose();

  const { byId: throwById, doc: throwDoc, win: throwWin } = buildFakeBranchingDom();
  throwDoc.activeElement = throwById.seedInput;
  const throwingController = createBranchingController(sim, {
    compareSim,
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (throwDoc),
    win: /** @type {any} */ (throwWin),
    storage: throwingStore,
    reducedMotion: true,
  });
  throwById.reseedBtn.dispatch('click');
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
  const minimal = createBranchingController(sim, {
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (emptyDoc),
    win: /** @type {any} */ (emptyWin),
    storage: throwingStore,
    reducedMotion: true,
  });
  assert.equal(minimal.isPaused(), true);
  minimal.dispose();
});
