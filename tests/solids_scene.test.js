import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {fakeElement} from './helpers/fake_dom.js';
import {createSolidsPage} from '../src/workbench/solids/solids_state.js';
import {createSolidsScene} from '../src/workbench/solids/solids_scene.js';

test('mounting the solids scene wires its callbacks and disposes every owned resource', () => {
  const reducedMotion = {matches: false};
  const page = createSolidsPage(reducedMotion);
  const canvas = fakeElement('canvas');
  const labels = fakeElement('div');
  const disposals = [];
  const teardown = [];
  const wired = [];
  const mounted = {scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(),
    renderer: {}, controls: {autoRotate: true}, dispose: () => disposals.push('scene')};
  let options;
  let materials;
  let reducedMotionChanged;
  const actions = {
    scheduleUpdate: {cancel: () => disposals.push('frame')},
    wireViewToggles: () => disposals.push('toggles-wired'),
    wireCanvasTap: element => wired.push(element),
    updateLabels() {},
    setAutoRotate(on) { page.view.autoRotate = on; },
  };
  const injected = {
    ...THREE,
    DoubleSide: THREE.FrontSide,
    MeshPhongMaterial: class extends THREE.MeshPhongMaterial {},
    PointsMaterial: class extends THREE.PointsMaterial {},
    LineBasicMaterial: class extends THREE.LineBasicMaterial {},
  };
  const scene = createSolidsScene(page, actions, {
    THREE: injected,
    document: {getElementById: id => id === 'canvas' ? canvas : labels},
    initScene(container, id, settings) {
      assert.equal(container, 'canvas-container');
      assert.equal(id, 'canvas');
      options = settings;
      return mounted;
    },
    watchMediaMatch(media, changed) {
      assert.equal(media, reducedMotion);
      reducedMotionChanged = changed;
      return () => disposals.push('media');
    },
    onPageTeardown: callback => teardown.push(callback),
    createMeshRenderer(context) {
      assert.equal(context.scene, mounted.scene);
      assert.equal(context.labelsContainer, labels);
      materials = context.materials;
      for (const [name, material] of Object.entries(materials))
        material.addEventListener('dispose', () => disposals.push(name));
      return {disposeGeometry: () => disposals.push('geometry')};
    },
  });
  scene.mountSolidScene();
  assert.deepEqual(wired, [canvas]);
  assert.equal(page.scene.camera, mounted.camera);
  assert.equal(page.scene.renderer, mounted.renderer);
  assert.equal(page.scene.controls, mounted.controls);
  assert.equal(options.onAfterRender, actions.updateLabels);
  assert.equal(options.autoRotate, true);
  assert.ok(options.maxDistance + 1 < options.far, 'the unit solid stays inside the far plane');
  assert.equal(options.cameraPosition.length, 3);
  assert.ok(options.cameraPosition.every(Number.isFinite));
  assert.ok(options.cameraPosition.some((component) => component !== 0));
  assert.ok(materials.face instanceof injected.MeshPhongMaterial);
  assert.ok(materials.faceColorize instanceof injected.MeshPhongMaterial);
  assert.ok(materials.vert instanceof injected.PointsMaterial);
  assert.ok(materials.edge instanceof injected.LineBasicMaterial);
  assert.ok(materials.normal instanceof injected.LineBasicMaterial);
  assert.equal(materials.face.side, injected.DoubleSide);
  assert.equal(materials.face.polygonOffset, true);
  assert.equal(materials.faceColorize.vertexColors, true);
  assert.equal(materials.normal.vertexColors, false);
  options.onAfterResize();
  assert.equal(page.scene.labelsNeedReproject, true);
  reducedMotionChanged();
  assert.equal(page.view.autoRotate, false);
  assert.deepEqual(disposals, ['toggles-wired']);
  teardown[0]();
  assert.deepEqual(disposals, ['toggles-wired', 'media', 'frame', 'geometry',
    'face', 'faceColorize', 'vert', 'edge', 'normal', 'scene']);
});

test('renderMesh positions rebuilt indices before returning even with a stationary camera', () => {
  const page = createSolidsPage(undefined);
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 3;
  camera.updateMatrixWorld();
  page.scene.camera = camera;
  page.scene.renderer = {getSize: size => size.set(400, 200)};
  page.mesh.currentMesh = {vertices: [new THREE.Vector3(0, 0, 1)], faces: []};
  page.view.showIndices = true;
  const labels = fakeElement('div');
  page.scene.labelsContainer = labels;
  page.scene.meshRenderer = {render() {
    const label = fakeElement('div');
    label.dataset.index = '0';
    labels.replaceChildren(label);
    return {edgeCount: 0, labelsBuilt: true};
  }};
  const actions = {renderBaseSolid() {}};
  Object.assign(actions, createSolidsScene(page, actions, {document: {getElementById: () => null}}));
  actions.renderMesh();
  actions.renderMesh();
  assert.equal(labels.children[0].style.left, '200px');
  assert.equal(labels.children[0].style.top, '100px');
});

test('vertex labels cull hidden vertices and reproject only for changed camera or viewport', () => {
  const page = createSolidsPage(undefined);
  const camera = new THREE.PerspectiveCamera(45, 2, 0.1, 2.5);
  camera.position.set(0, 0, 3);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  page.scene.camera = camera;
  const labels = fakeElement('div');
  const front = fakeElement('span');
  const back = fakeElement('span');
  const distant = fakeElement('span');
  const missing = fakeElement('span');
  const near = fakeElement('span');
  [front, back, distant, near, missing].forEach((label, index) => {
    label.dataset.index = index;
    labels.appendChild(label);
  });
  page.scene.labelsContainer = labels;
  page.mesh.currentMesh = {vertices: [new THREE.Vector3(0.2, 0.1, 1),
    new THREE.Vector3(1.4, 0, 0.6), new THREE.Vector3(0, 0, 0.1), new THREE.Vector3(0, 0, 2.95)], faces: []};
  page.view.showIndices = true;
  let projections = 0;
  class LabelSize extends THREE.Vector2 {}
  page.scene.renderer = {getSize(size) {
    assert.ok(size instanceof LabelSize);
    projections++;
    return size.set(400, 200);
  }};
  const actions = {};
  Object.assign(actions, createSolidsScene(page, actions, {THREE: {...THREE, Vector2: LabelSize}}));
  actions.updateLabels();
  assert.equal(projections, 1);
  assert.equal(front.style.display, 'block');
  assert.ok(parseFloat(front.style.left) > 200);
  assert.ok(parseFloat(front.style.top) < 100);
  assert.equal(back.style.display, 'none');
  assert.equal(distant.style.display, 'none');
  assert.equal(near.style.display, 'none');
  assert.equal(missing.style.display, '');
  actions.updateLabels();
  assert.equal(projections, 1);
  page.scene.labelsNeedReproject = true;
  actions.updateLabels();
  assert.equal(projections, 2);
  assert.equal(page.scene.labelsNeedReproject, false);
  camera.position.x = 0.1;
  camera.updateMatrixWorld();
  actions.updateLabels();
  assert.equal(projections, 3);
  camera.quaternion.x += 0.01;
  actions.updateLabels();
  assert.equal(projections, 4);
  page.view.showIndices = false;
  actions.updateLabels();
  assert.equal(projections, 4);
});
