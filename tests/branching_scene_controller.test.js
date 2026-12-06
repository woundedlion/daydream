import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  fakeElement,
  installDocument,
  installWindow,
  restoreDocumentAfterEach,
  restoreWindowAfterEach,
} from './helpers/fake_dom.js';
import { BranchingSimulator, SLIDER_SPECS } from '../src/workbench/branching/branching_sim.js';
import { createBranchingScene } from '../src/workbench/branching/branching_scene.js';
import { createBranchingController } from '../src/workbench/branching/branching_controller.js';

restoreDocumentAfterEach();
restoreWindowAfterEach();

test('createBranchingScene syncs live fade/taper GPU uniforms, attributes, camera reset, and disposal', () => {
  const sim = new BranchingSimulator({ growthMode: 'continuous', showTips: true });
  /** @type {(() => void)|null} */
  let animateCb = null;
  let sceneDisposed = 0;
  let controlUpdates = 0;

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
    return {
      scene,
      camera,
      renderer: /** @type {any} */ ({}),
      controls,
      sphere,
      lights: [],
      resize() {},
      dispose() { sceneDisposed += 1; },
    };
  };

  let frameSteps = 0;
  const handle = createBranchingScene(sim, {
    onFrame: (dt) => {
      frameSteps += 1;
      sim.step(dt);
    },
    initSceneFn: (_containerId, _canvasId, opts = {}) => {
      animateCb = /** @type {() => void} */ (opts.onAnimate ?? null);
      animateCb?.();
      return fakeSceneHandle();
    },
  });

  assert.ok(handle.segmentMesh.geometry.instanceCount > 0);
  assert.equal(handle.tipPoints.visible, true);
  assert.equal(handle.backdropMesh.material.depthWrite, true);

  animateCb?.();
  animateCb?.();
  assert.equal(frameSteps, 2);

  handle.syncGpuState();

  sim.setParams({
    space: 'volume',
    showNoiseField: false,
    fadeEnabled: false,
    fadeDuration: 9.5,
    depthFadeScale: 0.35,
    widthTaper: 0.92,
  });
  handle.syncGpuState();
  assert.equal(handle.backdropMesh.material.uniforms.uOpacity.value, 0.07);
  assert.equal(handle.segmentMesh.material.uniforms.uFadeDuration.value, 9.5);
  assert.equal(handle.segmentMesh.material.uniforms.uDepthFadeScale.value, 0.35);
  assert.equal(handle.segmentMesh.material.uniforms.uWidthTaper.value, 0.92);

  sim.setParams({
    space: 'volume',
    showNoiseField: true,
    palette: 'ember',
    fadeCurve: 'afterglow',
    colorMode: 'lineage',
    showWireframe: false,
    autoRotate: true,
  });
  handle.syncGpuState();
  assert.equal(handle.backdropMesh.material.depthWrite, false);
  assert.equal(handle.backdropMesh.material.uniforms.uShowNoise.value, 1);
  assert.equal(handle.controls.autoRotate, true);

  sim.setParams({ growthMode: 'instant' });
  handle.syncGpuState();
  assert.equal(handle.tipPoints.visible, false);

  handle.resetCamera();
  assert.ok(Math.abs(handle.camera.position.x - 1.55) < 1e-6);
  assert.equal(handle.controls.target.x, 0);
  assert.ok(controlUpdates > 0);

  const disposed = [];
  handle.backdropMesh.geometry.addEventListener('dispose', () => disposed.push('backdropGeo'));
  handle.backdropMesh.material.addEventListener('dispose', () => disposed.push('backdropMat'));
  handle.segmentMesh.geometry.addEventListener('dispose', () => disposed.push('ribbonGeo'));
  handle.segmentMesh.material.addEventListener('dispose', () => disposed.push('ribbonMat'));
  handle.tipPoints.geometry.addEventListener('dispose', () => disposed.push('tipGeo'));
  handle.tipPoints.material.addEventListener('dispose', () => disposed.push('tipMat'));

  handle.dispose();
  assert.equal(sceneDisposed, 1);
  assert.deepEqual(disposed, [
    'backdropGeo', 'backdropMat', 'ribbonGeo', 'ribbonMat', 'tipGeo', 'tipMat',
  ]);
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

  register('branchStats', 'div');
  register('seedReadout', 'span');
  register('playPauseBtn', 'button');
  register('stepBtn', 'button');
  register('regrowBtn', 'button');
  register('reseedBtn', 'button');
  register('resetCameraBtn', 'button');
  register('presetGrid', 'div');

  const presetSelect = register('presetSelect', 'select');
  const customOpt = fakeElement('option');
  customOpt.value = '';
  customOpt.textContent = 'Custom…';
  presetSelect.appendChild(customOpt);

  const addSelect = (/** @type {string} */ id, /** @type {string[]} */ values) => {
    const sel = register(id, 'select');
    for (const val of values) {
      const opt = fakeElement('option');
      opt.value = val;
      opt.textContent = val;
      sel.appendChild(opt);
    }
    return sel;
  };

  addSelect('growthModeSelect', ['continuous', 'burst', 'instant']);
  addSelect('spaceSelect', ['surface', 'volume']);
  addSelect('rootLayoutSelect', ['bipolar', 'single', 'equator', 'symmetric', 'loop', 'cage', 'scatter']);
  addSelect('midpointModeSelect', ['lightning', 'dragon', 'levy', 'koch', 'flowsnake']);
  addSelect('fadeCurveSelect', ['afterglow', 'smooth', 'linear', 'crisp']);
  addSelect('noiseTypeSelect', ['curl', 'simplex', 'ridged', 'warped', 'cellular']);
  addSelect('steeringModeSelect', ['deflect', 'align', 'modulated']);
  addSelect('colorModeSelect', ['age', 'depth', 'noise', 'lineage']);
  register('paletteSelect', 'select');

  for (const id of [
    'toggleFade', 'toggleAnimateNoise', 'toggleNoiseBackdrop',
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
    addEventListener: winHost.addEventListener.bind(winHost),
    removeEventListener: winHost.removeEventListener.bind(winHost),
  });

  return { byId, doc, win, winHost };
}

test('createBranchingController wires unified midpoint controls, presets, switches, transport, and teardown', () => {
  const { byId, doc, win, winHost } = buildFakeBranchingDom();
  const sim = new BranchingSimulator();
  let syncCalls = 0;
  let cameraResets = 0;

  const controller = createBranchingController(sim, {
    syncScene: () => { syncCalls += 1; },
    resetCamera: () => { cameraResets += 1; },
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    reducedMotion: false,
  });

  assert.equal(controller.isPaused(), false);
  assert.ok(byId.paletteSelect.children.length >= 6);
  assert.ok(byId.presetGrid.children.length >= 12);
  assert.match(byId.branchStats.textContent, /segs/);
  assert.match(byId.branching_code_output.textContent, /BranchingParams\{/);

  // Selecting Sea Fan (subdivisions === 0) disables midpoint displacement sliders;
  // picking a midpointMode rule auto-promotes subdivisions to 4 and re-enables them.
  const seafanBtn = byId.presetGrid.children.find((b) => b.dataset.preset === 'seafan');
  assert.ok(seafanBtn);
  seafanBtn.dispatch('click');
  assert.equal(sim.params.growthMode, 'instant');
  assert.equal(sim.params.subdivisions, 0);
  assert.equal(byId.jaggedness_container.querySelector('input').disabled, true);
  assert.equal(byId.toggleTips.disabled, true);

  byId.midpointModeSelect.value = 'dragon';
  byId.midpointModeSelect.dispatch('change');
  assert.equal(sim.params.midpointMode, 'dragon');
  assert.equal(sim.params.subdivisions, 4);
  assert.equal(byId.jaggedness_container.querySelector('input').disabled, false);

  // Setting subdivisions slider to 0 dims midpoint sliders dynamically.
  const subInput = byId.subdivisions_container.querySelector('input');
  subInput.value = '0';
  subInput.dispatch('input');
  assert.equal(sim.params.subdivisions, 0);
  assert.equal(byId.midpointForkChance_container.querySelector('input').disabled, true);

  // Polyhedral cage disables rootCount, splitInterval, and maxDepth.
  byId.rootLayoutSelect.value = 'cage';
  byId.rootLayoutSelect.dispatch('change');
  assert.equal(byId.rootCount_container.querySelector('input').disabled, true);
  assert.equal(byId.splitInterval_container.querySelector('input').disabled, true);
  assert.equal(byId.maxDepth_container.querySelector('input').disabled, true);

  const angleInput = byId.branchAngle_container.querySelector('input');
  angleInput.value = '120';
  angleInput.dispatch('input');
  assert.equal(sim.params.branchAngle, 120);
  assert.equal(byId.presetSelect.value, '');

  byId.growthModeSelect.value = 'continuous';
  byId.growthModeSelect.dispatch('change');
  assert.equal(sim.params.growthMode, 'continuous');
  assert.equal(byId.toggleTips.disabled, false);

  byId.presetSelect.value = 'storm';
  byId.presetSelect.dispatch('change');
  assert.equal(sim.params.palette, 'plasma');

  assert.equal(sim.params.fadeEnabled, true);
  byId.toggleFade.dispatch('click');
  assert.equal(sim.params.fadeEnabled, false);
  assert.equal(byId.fadeCurveSelect.disabled, true);

  byId.toggleRotate.dispatch('click');
  assert.equal(sim.params.autoRotate, true);

  const timeBeforeTick = sim.simTime;
  controller.tick(0.05);
  assert.ok(sim.simTime > timeBeforeTick);

  byId.playPauseBtn.dispatch('click');
  assert.equal(controller.isPaused(), true);
  const pausedTime = sim.simTime;
  controller.tick(0.05);
  assert.equal(sim.simTime, pausedTime);

  byId.stepBtn.dispatch('click');
  assert.ok(sim.simTime > pausedTime);

  const steppedTime = sim.simTime;
  winHost.dispatch('keydown', { key: '.', target: doc.body });
  assert.ok(sim.simTime > steppedTime);

  winHost.dispatch('keydown', { key: ' ', target: angleInput });
  assert.equal(controller.isPaused(), true);

  winHost.dispatch('keydown', { key: ' ', target: doc.body });
  assert.equal(controller.isPaused(), false);

  winHost.dispatch('keydown', { key: 'r', target: doc.body });
  assert.equal(sim.simTime, 0);
  assert.ok(sim.activeTips.length > 0);

  controller.setPaused(true);
  winHost.dispatch('keydown', { key: 'R', target: doc.body });
  assert.ok(sim.simTime > 0);

  byId.regrowBtn.dispatch('click');
  const oldSeed = sim.params.seed;
  byId.reseedBtn.dispatch('click');
  assert.notEqual(sim.params.seed, oldSeed);
  assert.equal(byId.seedReadout.textContent, `Seed ${sim.params.seed}`);

  byId.resetCameraBtn.dispatch('click');
  assert.equal(cameraResets, 1);
  assert.ok(syncCalls > 4);

  controller.dispose();
  assert.equal(winHost.listeners.length, 0);
});

test('branching scene and controller handle reduced motion, sparse DOM, and edge inputs', () => {
  const sim = new BranchingSimulator({ fadeEnabled: false });
  /** @type {(() => void)|null} */
  let animateNoHook = null;
  const bareHandle = createBranchingScene(sim, {
    initSceneFn: (_c, _v, opts = {}) => {
      animateNoHook = /** @type {() => void} */ (opts.onAnimate ?? null);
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
  animateNoHook?.();
  bareHandle.resetCamera();
  bareHandle.dispose();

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
    reducedMotion: true,
  });
  assert.equal(minimal.isPaused(), true);
  minimal.dispose();

  const { byId, doc, win, winHost } = buildFakeBranchingDom();
  const full = createBranchingController(sim, {
    syncScene() {},
    resetCamera() {},
    doc: /** @type {any} */ (doc),
    win: /** @type {any} */ (win),
    reducedMotion: true,
  });
  assert.equal(byId.playPauseBtn.textContent, 'Resume');
  byId.regrowBtn.dispatch('click');
  assert.ok(sim.simTime > 0);

  const speedInput = byId.growthSpeed_container.querySelector('input');
  speedInput.value = '150';
  speedInput.dispatch('input');
  assert.equal(sim.params.growthSpeed, 1.5);

  byId.toggleAnimateNoise.dispatch('click');
  assert.equal(sim.params.animateNoise, false);

  byId.presetSelect.value = '';
  byId.presetSelect.dispatch('change');

  winHost.dispatch('keydown', { key: ' ', ctrlKey: true, target: doc.body });
  assert.equal(full.isPaused(), true);
  full.setPaused(false);
  winHost.dispatch('keydown', { key: '.', target: doc.body });
  winHost.dispatch('keydown', { key: 'x', target: doc.body });
  full.dispose();
});
