// Renderer lifecycle, frame capture, playback, controls and GPU state.
import {PresentationClock} from '../src/renderer/presentation_clock.js';
import { detachedView } from './helpers/fake_buffer.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'espree';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  Daydream, fitDistance, initialAspect, PIP_FRACTION, SPHERE_FIT_COVERAGE,
} from '../src/renderer/driver.js';
import { dotDetailFor, MAX_DOT_SEGMENTS, MIN_DOT_SEGMENTS } from '../src/renderer/dot_detail.js';
import { MOBILE_BREAKPOINT_PX } from '../src/shared/layout.js';
import { repointDisplayAliases } from '../src/engine/display_aliases.js';
import { captureConsole } from './helpers/fake_console.js';
import { fakeElement } from './helpers/fake_dom.js';
import { daydreamFields } from './helpers/fake_app.js';
import { fakeColorAttribute, fakeMatrixAttribute } from './helpers/fake_three.js';
import { staticSpecifiers } from './helpers/module_graph.js';

// ---------------------------------------------------------------------------
// dotDetailFor
// ---------------------------------------------------------------------------

test('dotDetailFor decays the segment count as the pixel count rises', () => {
  assert.equal(dotDetailFor(0), MAX_DOT_SEGMENTS);
  assert.ok(dotDetailFor(96 * 20) <= MAX_DOT_SEGMENTS);
  assert.ok(dotDetailFor(288 * 144) < dotDetailFor(96 * 20));
  assert.ok(dotDetailFor(288 * 144) >= MIN_DOT_SEGMENTS);
});

test('dotDetailFor floors at 3 segments however large the grid', () => {
  assert.equal(dotDetailFor(100000), MIN_DOT_SEGMENTS);
  assert.equal(dotDetailFor(1e9), MIN_DOT_SEGMENTS);
});

test('dotDetailFor is monotonically non-increasing', () => {
  let previous = dotDetailFor(0);
  for (let n = 1000; n <= 200000; n += 1000) {
    const detail = dotDetailFor(n);
    assert.ok(detail <= previous, `detail rose at ${n}: ${previous} -> ${detail}`);
    previous = detail;
  }
});

// ---------------------------------------------------------------------------
// fitDistance
// ---------------------------------------------------------------------------

// Camera vertical half field of view, in radians.
const halfFovRad = THREE.MathUtils.degToRad(Daydream.CAMERA_FOV / 2);

for (const aspect of [16 / 9, 0.5]) test(`fitDistance frames the sphere silhouette at aspect ${aspect}`, () => {
  const distance = fitDistance(aspect, 0, Infinity);
  const angularRadius = Math.asin(Daydream.SPHERE_RADIUS / distance);
  const coverage = Math.tan(angularRadius) / Math.tan(halfFovRad) / Math.min(1, aspect);
  assert.ok(Math.abs(coverage - SPHERE_FIT_COVERAGE) < 1e-12);
});

test('fitDistance is height-driven for any aspect >= 1', () => {
  const square = fitDistance(1, 0, Infinity);
  assert.ok(Math.abs(fitDistance(3, 0, Infinity) - square) < 1e-12);
});

test('fitDistance clamps into the orbit-control range', () => {
  assert.equal(fitDistance(1, 5000, 6000), 5000);
  assert.equal(fitDistance(1, 1, 10), 10);
});

// ---------------------------------------------------------------------------
// initialAspect
// ---------------------------------------------------------------------------

test('initialAspect reports the canvas ratio once it has a size', () => {
  assert.equal(initialAspect({ width: 1200, height: 800 }), 1.5);
});

test('initialAspect falls back to square while a dimension is still 0', () => {
  // width/0 is Infinity, which is truthy: a `|| 1` guard passes it straight
  // into the projection matrix.
  assert.equal(initialAspect({ width: 1200, height: 0 }), 1);
  assert.equal(initialAspect({ width: 0, height: 800 }), 1);
  assert.equal(initialAspect({ width: 0, height: 0 }), 1);
});

// ---------------------------------------------------------------------------
// setCanvasSize
// ---------------------------------------------------------------------------

/**
 * Minimal `this` for setCanvasSize: real perspective cameras (so aspect and the
 * projection matrix behave), an orbit stand-in at the class's distance limits,
 * and viewports seeded to a sentinel so an untouched one is visible.
 * @param {number} width - Container client width.
 * @param {number} height - Container client height.
 * @returns {Object} Context object for prototype.call.
 */
function sizeCtx(width, height) {
  const camera = new THREE.PerspectiveCamera(
    Daydream.CAMERA_FOV, 1, Daydream.CAMERA_NEAR, Daydream.CAMERA_FAR);
  camera.position.set(0, 0, Daydream.CAMERA_Z);
  const sized = [];
  const sentinel = () => ({ x: -1, y: -1, width: -1, height: -1 });
  const ctx = {
    sized,
    win: { devicePixelRatio: 1 },
    canvasParent: { clientWidth: width, clientHeight: height },
    mainViewport: sentinel(),
    pipViewport: sentinel(),
    compactViewport: null,
    fittedDistance: 0,
    needsRender: false,
    camera,
    pipCamera: new THREE.PerspectiveCamera(
      Daydream.CAMERA_FOV, 3, Daydream.CAMERA_NEAR, Daydream.CAMERA_FAR),
    DOT_SIZE: Daydream.DEFAULT_DOT_SIZE,
    controls: { target: new THREE.Vector3(), update() {} },
    renderer: {
      pixelRatio: null,
      setPixelRatio(r) { this.pixelRatio = r; },
      setSize: (w, h) => sized.push(`renderer:${w}x${h}`),
    },
    labelRenderer: { setSize: (w, h) => sized.push(`labels:${w}x${h}`) },
  };
  Daydream.prototype.updateOrbitLimits.call(ctx);
  return ctx;
}

/** Resizes the container and re-runs the layout.
 * @param {Object} ctx - Context from sizeCtx().
 * @param {number} width - New container client width.
 * @param {number} height - New container client height.
 * @param {number} [dpr=1] - devicePixelRatio for this pass.
 * @returns {void}
 */
function resize(ctx, width, height, dpr = 1) {
  ctx.canvasParent.clientWidth = width;
  ctx.canvasParent.clientHeight = height;
  ctx.win.devicePixelRatio = dpr;
  Daydream.prototype.setCanvasSize.call(ctx);
}

/** Orbit radius the context's camera currently sits at.
 * @param {Object} ctx - Context from sizeCtx().
 * @returns {number} Distance from the orbit target.
 */
const orbitRadius = (ctx) => ctx.camera.position.distanceTo(ctx.controls.target);

/** Fraction of the view height the sphere's diameter covers at the current fit.
 * @param {Object} ctx - Context from sizeCtx().
 * @returns {number} Vertical coverage, 0..1.
 */
function verticalCoverage(ctx) {
  return Math.tan(Math.asin(Daydream.SPHERE_RADIUS / orbitRadius(ctx))) / Math.tan(halfFovRad);
}

test('setCanvasSize leaves everything alone on a 0-sized container', () => {
  const ctx = sizeCtx(0, 0);
  resize(ctx, 0, 0);

  // aspect = 0/0 would poison the projection matrix for every later frame.
  assert.equal(ctx.camera.aspect, 1);
  assert.deepEqual(ctx.mainViewport, { x: -1, y: -1, width: -1, height: -1 });
  assert.deepEqual(ctx.sized, []);
  assert.equal(ctx.needsRender, false);

  resize(ctx, 1200, 0);
  assert.deepEqual(ctx.sized, [], 'a zero-height container still laid out');
});

test('setCanvasSize fits the renderer, label layer, and camera to the container', () => {
  const ctx = sizeCtx(1200, 800);
  resize(ctx, 1200, 800);

  assert.deepEqual(ctx.mainViewport, { x: 0, y: 0, width: 1200, height: 800 });
  assert.deepEqual(ctx.sized, ['renderer:1200x800', 'labels:1200x800']);
  assert.equal(ctx.camera.aspect, 1200 / 800);
  const matrix = ctx.camera.projectionMatrix.elements;
  assert.ok(Math.abs(matrix[5] / matrix[0] - 1200 / 800) < 1e-9);
  assert.equal(ctx.needsRender, true);
});

test('setCanvasSize switches to the compact layout at the breakpoint', () => {
  const wide = sizeCtx(MOBILE_BREAKPOINT_PX + 1, 600);
  resize(wide, MOBILE_BREAKPOINT_PX + 1, 600);
  assert.equal(wide.compactViewport, false);

  const narrow = sizeCtx(MOBILE_BREAKPOINT_PX, 600);
  resize(narrow, MOBILE_BREAKPOINT_PX, 600);
  assert.equal(narrow.compactViewport, true);
});

test('setCanvasSize anchors a square PiP to the bottom-left corner', () => {
  const ctx = sizeCtx(1200, 800);
  resize(ctx, 1200, 800);

  const { x, y, width, height } = ctx.pipViewport;
  assert.equal(width, height, 'the PiP viewport is not square');
  assert.equal(height, Math.floor(800 * PIP_FRACTION), 'the PiP does not scale with the smaller dimension');
  assert.equal(x, 0, 'the PiP is not flush with the left edge');
  assert.equal(y, 0, 'setViewport measures from the lower left, so y 0 is the bottom edge');
  assert.equal(ctx.pipCamera.aspect, 1, 'a non-square PiP camera distorts the corner view');
  const matrix = ctx.pipCamera.projectionMatrix.elements;
  assert.ok(Math.abs(matrix[5] / matrix[0] - 1) < 1e-9);
});

test('a right PiP stays visible beside a sidebar on desktop and follows resizes', () => {
  const ctx = sizeCtx(896, 800);
  ctx.pipOnRight = true;
  ctx.win = { ...ctx.win, innerWidth: 1280 };
  resize(ctx, 896, 800);
  assert.equal(ctx.compactViewport, false);
  assert.equal(ctx.pipViewport.x + ctx.pipViewport.width, 896);
  assert.equal(ctx.pipViewport.y, 0);

  ctx.win.innerWidth = 800;
  resize(ctx, 440, 600);
  assert.equal(ctx.compactViewport, true);
  assert.equal(ctx.pipViewport.x + ctx.pipViewport.width, 440);
});

test('setCanvasSize sizes the PiP off the short side on a portrait container', () => {
  const ctx = sizeCtx(400, 1000);
  resize(ctx, 400, 1000);

  assert.equal(ctx.pipViewport.width, Math.floor(400 * PIP_FRACTION));
});

test('setCanvasSize frames the sphere on the first layout', () => {
  const ctx = sizeCtx(1200, 800);
  resize(ctx, 1200, 800);

  assert.ok(Math.abs(verticalCoverage(ctx) - SPHERE_FIT_COVERAGE) < 1e-12);
  // setLength rescales the radius only, so the starting orbit direction survives.
  assert.equal(ctx.camera.position.x, 0);
  assert.equal(ctx.camera.position.y, 0);
});

test('setCanvasSize backs the camera off when the container turns portrait', () => {
  const ctx = sizeCtx(1200, 800);
  resize(ctx, 1200, 800);
  const landscape = orbitRadius(ctx);

  resize(ctx, 800, 1200);
  assert.ok(orbitRadius(ctx) > landscape, 'a portrait view clipped the sphere');
  // Width is the binding dimension below aspect 1.
  assert.ok(Math.abs(verticalCoverage(ctx) / ctx.camera.aspect - SPHERE_FIT_COVERAGE) < 1e-9);
});

test('setCanvasSize preserves a user zoom across a later resize', () => {
  const ctx = sizeCtx(1200, 800);
  resize(ctx, 1200, 800);
  const fitted = ctx.fittedDistance;

  ctx.camera.position.setLength(fitted * 1.8); // the user dollied out
  resize(ctx, 800, 1200);

  assert.ok(Math.abs(orbitRadius(ctx) - fitted * 1.8) < 1e-9,
    'the resize stole the user zoom');
  assert.equal(ctx.fittedDistance, fitted, 'a preserved zoom moved the fit anchor');
});

test('setCanvasSize re-fits a radius still within a permille of the fit', () => {
  const ctx = sizeCtx(1200, 800);
  resize(ctx, 1200, 800);
  const fitted = ctx.fittedDistance;

  // Float noise from the orbit controls, not a user zoom: snapped back.
  ctx.camera.position.setLength(fitted * (1 + 5e-4));
  resize(ctx, 1200, 800, 2);
  assert.ok(Math.abs(orbitRadius(ctx) - fitted) < 1e-9, 'sub-permille drift was read as a zoom');

  // A tenfold larger offset is a deliberate zoom and survives the same resize.
  ctx.camera.position.setLength(fitted * (1 + 5e-3));
  resize(ctx, 1200, 800, 1);
  assert.ok(Math.abs(orbitRadius(ctx) - fitted * (1 + 5e-3)) < 1e-9,
    'a real zoom was snapped back to the fit');
});

test('setCanvasSize re-fits after a rotation, which leaves the radius alone', () => {
  const ctx = sizeCtx(1200, 800);
  resize(ctx, 1200, 800);
  const fitted = ctx.fittedDistance;

  ctx.camera.position.set(fitted, 0, 0); // orbited, same radius
  resize(ctx, 800, 1200);

  assert.ok(ctx.fittedDistance > fitted, 'rotation blocked the portrait re-fit');
  assert.ok(Math.abs(ctx.camera.position.x - ctx.fittedDistance) < 1e-9,
    're-fitting rotated the camera');
  assert.equal(ctx.camera.position.y, 0);
});

test('setCanvasSize caps the pixel ratio at the CSS resolution', () => {
  const ctx = sizeCtx(1200, 800);

  resize(ctx, 1200, 800, 3);
  assert.equal(ctx.renderer.pixelRatio, 1, 'a 3x display rendered at 3x fill cost');

  resize(ctx, 1200, 800, 0.75);
  assert.equal(ctx.renderer.pixelRatio, 0.75, 'a sub-1x display was upscaled');
});

// ---------------------------------------------------------------------------
// setupDots / dispose
// ---------------------------------------------------------------------------

/**
 * Stand-in for an InstancedMesh already in the scene. Every teardown step
 * appends to `log`, and mesh.dispose() records whether instanceColor.array was
 * already detached when it ran.
 * @param {Array<string>} log - Ordered event sink.
 * @returns {Object} Fake mesh exposing geometry/instanceColor/dispose.
 */
function fakeMesh(log) {
  let colors = new Uint16Array(3);
  const instanceColor = {
    get array() { return colors; },
    set array(v) { colors = v; log.push(v === null ? 'detach' : 'attach'); },
  };
  return {
    instanceColor,
    geometry: { dispose: () => log.push('geometry.dispose') },
    dispose: () =>
      log.push(`mesh.dispose(${colors === null ? 'detached' : 'attached'})`),
  };
}

/** Minimal `this` for setupDots: a scene stub, the grid, and the old mesh.
 * @param {Object} mesh - Existing dot mesh the rebuild must tear down.
 * @param {Array<string>} log - Ordered event sink.
 * @returns {Object} Context object for prototype.call.
 */
function setupCtx(mesh, log) {
  return {
    releaseDotMesh: Daydream.prototype.releaseDotMesh,
    W: 8,
    H: 4,
    DOT_SIZE: 3,
    dotMesh: mesh,
    matrixCache: new Map(),
    scene: {
      add: () => log.push('scene.add'),
      remove: () => log.push('scene.remove'),
    },
  };
}

/** Minimal `this` for dispose: every field a dispose branch guards on is populated.
 * @param {Object} mesh - Dot mesh to release.
 * @param {Array<string>} log - Ordered event sink.
 * @returns {Object} Context object for prototype.call.
 */
function disposeCtx(mesh, log) {
  const axis = (name) => ({
    name,
    geometry: { dispose: () => log.push(`${name}.geometry.dispose`) },
  });
  const handlers = {
    onContextLost: () => {},
    onContextRestored: () => {},
    onCanvasKeyDown: () => {},
    onCanvasFocus: () => {},
    onCanvasBlur: () => {},
  };
  // Pre-registered exactly as setupContextLossHandling() and
  // setupKeyboardOrbit() register them.
  const canvas = fakeElement('canvas');
  canvas.addEventListener('webglcontextlost', handlers.onContextLost, false);
  canvas.addEventListener('webglcontextrestored', handlers.onContextRestored, false);
  canvas.addEventListener('keydown', handlers.onCanvasKeyDown);
  canvas.addEventListener('focus', handlers.onCanvasFocus);
  canvas.addEventListener('blur', handlers.onCanvasBlur);
  return {
    resizeObserver: { disconnect: () => log.push('observer.disconnect') },
    releaseDotMesh: Daydream.prototype.releaseDotMesh,
    clock: { dispose: () => log.push('timer.dispose') },
    canvas,
    ...handlers,
    contextLostOverlay: { remove: () => log.push('overlay.remove') },
    statsView: { clear: () => log.push('stats.clear') },
    scene: { remove: (obj) => log.push(`scene.remove:${obj?.name ?? 'dotMesh'}`) },
    dotMesh: mesh,
    pixels: mesh.instanceColor.array,
    recorder: { captureFrame: () => log.push('recorder.captureFrame') },
    matrixCache: new Map(),
    dotMaterial: { dispose: () => log.push('material.dispose') },
    xAxis: axis('xAxis'),
    yAxis: axis('yAxis'),
    zAxis: axis('zAxis'),
    axisMaterial: { dispose: () => log.push('axisMaterial.dispose') },
    viewReset: { dispose: () => log.push('viewReset.dispose') },
    controls: { dispose: () => log.push('controls.dispose') },
    labelRenderer: { domElement: { remove: () => log.push('labelLayer.remove') } },
    renderer: {
      setAnimationLoop: () => log.push('renderer.stopLoop'),
      dispose: () => log.push('renderer.dispose'),
      forceContextLoss: () => log.push('renderer.loseContext'),
    },
  };
}

test('setupDots tears the old mesh down before building the new one', () => {
  const log = [];
  const ctx = setupCtx(fakeMesh(log), log);
  Daydream.prototype.setupDots.call(ctx);

  assert.deepEqual(log.slice(0, 4), [
    'scene.remove', 'geometry.dispose', 'detach', 'mesh.dispose(detached)',
  ]);
  assert.equal(log.at(-1), 'scene.add');
});

test('setupDots sizes the rebuilt mesh from the instance grid', () => {
  const log = [];
  const ctx = setupCtx(fakeMesh(log), log);
  Daydream.prototype.setupDots.call(ctx);

  assert.ok(ctx.dotMesh instanceof THREE.InstancedMesh);
  assert.equal(ctx.dotMesh.count, 8 * 4);
  assert.equal(ctx.dotMesh.frustumCulled, false);
  assert.equal(ctx.dotMesh.geometry.parameters.radius, 3);
  assert.equal(ctx.dotMesh.geometry.parameters.widthSegments, dotDetailFor(8 * 4));
});

test('setupDots builds outward-facing hemispheres shaded on the front side only', () => {
  const log = [];
  const ctx = setupCtx(fakeMesh(log), log);
  Daydream.prototype.setupDots.call(ctx);

  assert.equal(ctx.dotMesh.geometry.parameters.phiStart, 0);
  assert.equal(ctx.dotMesh.geometry.parameters.phiLength, Math.PI);
  assert.equal(ctx.dotMaterial.side, THREE.FrontSide);
});

test('setupDots builds the cull uniforms once and reuses the material', () => {
  const log = [];
  const ctx = setupCtx(fakeMesh(log), log);
  Daydream.prototype.setupDots.call(ctx);
  const material = ctx.dotMaterial;
  const uniforms = ctx.cullUniforms;

  ctx.dotMesh = fakeMesh(log);
  Daydream.prototype.setupDots.call(ctx);
  assert.equal(ctx.dotMaterial, material);
  assert.equal(ctx.cullUniforms, uniforms);
});

test('dispose detaches instanceColor before disposing the mesh', () => {
  const log = [];
  const ctx = disposeCtx(fakeMesh(log), log);
  Daydream.prototype.dispose.call(ctx);

  const meshTeardown = log.filter((step) => [
    'geometry.dispose', 'detach', 'mesh.dispose(detached)',
  ].includes(step));
  assert.deepEqual(meshTeardown, [
    'geometry.dispose', 'detach', 'mesh.dispose(detached)',
  ]);
});

test('dispose releases the observer, listeners, and GPU resources', () => {
  const log = [];
  const ctx = disposeCtx(fakeMesh(log), log);
  Daydream.prototype.dispose.call(ctx);

  for (const step of ['observer.disconnect', 'timer.dispose',
                      'overlay.remove', 'material.dispose', 'axisMaterial.dispose',
                      'viewReset.dispose', 'controls.dispose', 'labelLayer.remove',
                      'renderer.dispose', 'renderer.loseContext']) {
    assert.ok(log.includes(step), `dispose skipped ${step}`);
  }
  assert.deepEqual(ctx.canvas.listeners, [],
    'a listener outlived the canvas it was bound to');
  assert.equal(ctx.recorder, null,
    'the driver kept the recorder the engine host disposes on the same teardown');
  assert.equal(log[0], 'renderer.stopLoop',
    'the rAF callback outlived a teardown step it could fire into');
  assert.ok(log.indexOf('renderer.dispose') < log.indexOf('renderer.loseContext'),
    'the drawing context was released before the renderer freed its objects');
});

// The loop's stop is dispose()'s; its start belongs to the same owner.
test('startFrameLoop drives the callback through the renderer', () => {
  const loops = [];
  const ctx = { renderer: { setAnimationLoop: (frame) => loops.push(frame) } };
  const frame = () => {};

  Daydream.prototype.startFrameLoop.call(ctx, frame);
  assert.deepEqual(loops, [frame]);
});

test('dispose hands the canvas back without the keyboard-orbit latch', () => {
  const log = [];
  const ctx = disposeCtx(fakeMesh(log), log);
  ctx.canvas.classList.add('keyboard-focus');

  Daydream.prototype.dispose.call(ctx);

  assert.equal(ctx.canvas.classList.contains('keyboard-focus'), false,
    'the retired canvas kept its keyboard-focus ring');
});

test('dispose removes each axis from the scene and frees its geometry', () => {
  const log = [];
  const ctx = disposeCtx(fakeMesh(log), log);
  Daydream.prototype.dispose.call(ctx);

  for (const name of ['xAxis', 'yAxis', 'zAxis']) {
    assert.ok(log.includes(`scene.remove:${name}`), `${name} left in the scene`);
    assert.ok(log.includes(`${name}.geometry.dispose`), `${name} geometry leaked`);
  }
});

test('dispose drops retained display buffers and meshes', () => {
  const log = [];
  const ctx = disposeCtx(fakeMesh(log), log);
  ctx.povSweep = { emissions: [{ pixels: new Uint16Array(3) }] };
  Daydream.prototype.dispose.call(ctx);

  assert.equal(ctx.dotMesh, null);
  assert.equal(ctx.dotMaterial, null);
  assert.equal(ctx.pixels, null);
  assert.equal(ctx.povSweep, null);
});

test('dispose during a real Three animation callback cancels the rearmed frame', async () => {
  const { WebGLAnimation } = await import(
    'three/src/renderers/webgl/WebGLAnimation.js');
  const animation = WebGLAnimation();
  const requests = new Map();
  let id = 0;
  animation.setContext({
    requestAnimationFrame(callback) { requests.set(++id, callback); return id; },
    cancelAnimationFrame(request) { requests.delete(request); },
  });
  const log = [];
  const ctx = disposeCtx(fakeMesh(log), log);
  ctx.renderer.setAnimationLoop = () => animation.stop();
  animation.setAnimationLoop(() => Daydream.prototype.dispose.call(ctx));
  animation.start();
  const callback = requests.get(id);
  requests.delete(id);
  callback(0);
  assert.equal(requests.size, 1);
  await Promise.resolve();
  assert.equal(requests.size, 0);
});

test('dot shader injection uses the current Three chunk and refuses a missing one', () => {
  const ctx = setupCtx(null, []);
  Daydream.prototype.setupDots.call(ctx);
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader };
  ctx.dotMaterial.onBeforeCompile(shader);
  for (const name of ['uCameraPos', 'uCullThreshold', 'uColumnFillArc']) {
    assert.equal(shader.uniforms[name], ctx.cullUniforms[name]);
    const mentions = shader.vertexShader.match(new RegExp(`\\b${name}\\b`, 'g'));
    assert.ok(mentions?.length >= 2, `vertex shader must declare and use ${name}`);
  }
  assert.match(shader.vertexShader, /instanceColor/);
  assert.throws(() => ctx.dotMaterial.onBeforeCompile({ uniforms: {}, vertexShader: 'void main() {}' }),
    /missing the begin_vertex chunk/);
});

test('dispose clears the stats view', () => {
  const log = [];
  const ctx = disposeCtx(fakeMesh(log), log);
  Daydream.prototype.dispose.call(ctx);
  assert.ok(log.includes('stats.clear'));
});

// ---------------------------------------------------------------------------
// stepSimulation / render
// ---------------------------------------------------------------------------

/** Minimal `this` for stepSimulation: a running sim over the given color array.
 * @param {Uint16Array} colors - Array the dot mesh's instanceColor aliases.
 * @returns {Object} Context object for prototype.call.
 */
function stepCtx(colors) {
  return {
    presentation: new PresentationClock(),
    frameInterval: 1 / Daydream.FPS,
    // stepSimulation times the draw off the injected window, not a global.
    win: { performance },
    paused: false,
    stepFrames: 0,
    pixels: colors,
    dotMesh: { count: colors.length / 3, instanceColor: fakeColorAttribute(colors) },
    updateStats: () => {},
  };
}

test('stepSimulation flags the color upload on a normal frame', () => {
  const ctx = stepCtx(new Uint16Array(3));
  assert.equal(Daydream.prototype.stepSimulation.call(ctx, { drawFrame: () => {} }), true);
  assert.equal(ctx.dotMesh.instanceColor.version, 1);
});

test('stepSimulation holds the displayed frame until the adapter can replace it', () => {
  const ctx = stepCtx(new Uint16Array(3).fill(123));
  let retain = true;
  const adapter = {retainsDisplay: () => retain, drawFrame: () => {}};
  assert.equal(Daydream.prototype.stepSimulation.call(ctx, adapter), true);
  assert.deepEqual([...ctx.pixels], [123, 123, 123]);
  retain = false;
  adapter.drawFrame = () => { ctx.pixels.fill(456); };
  Daydream.prototype.stepSimulation.call(ctx, adapter);
  assert.deepEqual([...ctx.pixels], [456, 456, 456]);
  adapter.drawFrame = () => {};
  Daydream.prototype.stepSimulation.call(ctx, adapter);
  assert.deepEqual([...ctx.pixels], [0, 0, 0]);
});

test('stepSimulation adds no upload flag when a mid-frame heap growth detached the view', () => {
  const ctx = stepCtx(new Uint16Array(3));
  // The draw flags the upload, then a heap growth detaches the view it just
  // flagged.
  const effect = {
    drawFrame: () => {
      ctx.dotMesh.instanceColor.needsUpdate = true;
      ctx.dotMesh.instanceColor.array = detachedView(6);
    },
  };

  assert.equal(Daydream.prototype.stepSimulation.call(ctx, effect), true);
  assert.equal(ctx.dotMesh.instanceColor.version, 1, 'driver flagged a detached array');
});

/** Render adapter tallying the frames it was asked to draw.
 * @returns {{drawFrame: () => void, frames: number}} The adapter.
 */
const countingAdapter = () => ({ frames: 0, drawFrame() { this.frames++; } });

test('stepSimulation advances nothing while paused', () => {
  const ctx = stepCtx(new Uint16Array([7, 7, 7]));
  ctx.paused = true;
  let stats = 0;
  ctx.updateStats = () => { stats++; };
  const adapter = countingAdapter();

  assert.equal(Daydream.prototype.stepSimulation.call(ctx, adapter), false);
  assert.equal(adapter.frames, 0, 'a paused sim drew a frame');
  assert.deepEqual([...ctx.pixels], [7, 7, 7], 'a paused sim cleared the buffer');
  assert.equal(stats, 0, 'a paused sim charged the stats a frame time');
  assert.equal(ctx.dotMesh.instanceColor.version, 0);
});

test('a queued single step advances one frame and spends itself', () => {
  const ctx = stepCtx(new Uint16Array([7, 7, 7]));
  ctx.paused = true;
  ctx.stepFrames = 2;
  const adapter = countingAdapter();

  assert.equal(Daydream.prototype.stepSimulation.call(ctx, adapter), true);
  assert.equal(ctx.stepFrames, 1, 'the step was not spent, so it repeats forever');
  assert.equal(adapter.frames, 1);
  assert.deepEqual([...ctx.pixels], [0, 0, 0], 'the stepped frame kept stale pixels');

  assert.equal(Daydream.prototype.stepSimulation.call(ctx, adapter), true);
  assert.equal(ctx.stepFrames, 0);
  assert.equal(Daydream.prototype.stepSimulation.call(ctx, adapter), false,
    'the paused sim advanced past the steps it was given');
  assert.equal(adapter.frames, 2);
});

/** Minimal `this` for render(): a paused sim with a pending repaint.
 * @param {Uint16Array} colors - Array the dot mesh's instanceColor aliases.
 * @param {Array<string>} log - Ordered event sink.
 * @returns {Object} Context object for prototype.call.
 */
function renderCtx(colors, log) {
  return {
    presentation: new PresentationClock(),
    win: { performance },
    contextLost: false,
    paused: true,
    stepFrames: 0,
    timeAccumulator: 0,
    // render() drives the real advanceFrameClock, so the cadence has to be the
    // one the constructor installs.
    frameInterval: 1 / Daydream.FPS,
    needsRender: true,
    labelAxes: false,
    recorder: null,
    heldCaptures: 0,
    heldCaptureSession: null,
    clock: { update: () => {}, getDelta: () => 0 },
    advanceFrameClock: Daydream.prototype.advanceFrameClock,
    controls: { update: () => log.push('controls.update') },
    dotMesh: { count: colors.length / 3 || 1, instanceColor: fakeColorAttribute(colors) },
    xAxis: {}, yAxis: {}, zAxis: {},
    labelPool: { activeCount: 0 },
    labelRenderer: { render: () => log.push('labelRenderer.render') },
    renderer: { setScissorTest: (on) => log.push(`scissor:${on}`) },
    updateCullUniforms: () => log.push('updateCullUniforms'),
    renderMainView: () => log.push('renderMainView'),
    refreshLabels: () => log.push('refreshLabels'),
    renderPip: () => log.push('renderPip'),
  };
}

test('render steps on the delta its viewport supplies', () => {
  const ctx = renderCtx(new Uint16Array(3), []);
  Object.assign(ctx, {
    paused: false, needsRender: false,
    stepSimulation: Daydream.prototype.stepSimulation, updateStats() {},
  });
  const adapter = countingAdapter();

  Daydream.prototype.render.call(ctx, adapter);
  assert.equal(adapter.frames, 0, 'the viewport timer has accrued nothing');
  Daydream.prototype.render.call(ctx, adapter, ctx.frameInterval);
  assert.equal(adapter.frames, 1);
});

// ---------------------------------------------------------------------------
// POV presentation
// ---------------------------------------------------------------------------

function presentationRig() {
  const colors = new Uint16Array(8 * 2 * 3).fill(10000);
  const ctx = renderCtx(colors, []);
  Object.assign(ctx, {
    W: 8, H: 2, pixels: colors, povFidelity: true, povSweep: null,
    povResponseScale: 1, paused: false,
    stepSimulation: Daydream.prototype.stepSimulation,
  });
  let painted, paints = 0, delta = 0;
  ctx.clock.getDelta = () => delta;
  ctx.renderMainView = () => {
    painted = ctx.dotMesh.instanceColor.array.slice();
    paints++;
  };
  const render = () => Daydream.prototype.render.call(ctx, {
    drawFrame: () => assert.fail('presentation advanced the engine'),
  });
  return {ctx, colors, render, get painted() { return painted; },
    get paints() { return paints; }, set delta(value) { delta = value; }};
}

function warmPresentationRig() {
  const h = presentationRig();
  h.render();
  h.delta = h.ctx.frameInterval * 0.2;
  h.render();
  const earlier = h.painted[0];
  h.delta = h.ctx.frameInterval * 0.02;
  h.render();
  return {h, earlier};
}

function pausedPresentationRig() {
  const {h, earlier} = warmPresentationRig();
  h.ctx.paused = true;
  h.render();
  const history = h.ctx.povSweep.emissions.map(({pixels}) => pixels.slice());
  h.ctx.povResponseScale = 2;
  h.ctx.needsRender = true;
  h.render();
  return {h, earlier, history};
}

test('visual presentation repaints between column advances and restores engine aliases', () => {
  const h = presentationRig();
  h.render();
  assert.ok(h.painted.every((value) => value === 0));
  h.delta = h.ctx.frameInterval * 0.2;
  h.render();
  const earlier = h.painted[0];
  assert.ok(earlier > 0);
  h.delta = h.ctx.frameInterval * 0.02;
  h.render();
  assert.equal(h.ctx.povSweep.column, 1);
  assert.ok(h.painted[0] > earlier);
  assert.equal(h.paints, 3);
  assert.equal(h.ctx.dotMesh.instanceColor.array, h.colors);
});

test('visual presentation does not repaint a paused unchanged frame', () => {
  const {h} = warmPresentationRig();
  h.ctx.paused = true;
  h.render();
  assert.equal(h.paints, 3);
});

test('a paused response-scale edit reuses the frozen sweep samples', () => {
  const {h, earlier, history} = pausedPresentationRig();
  assert.ok(h.painted[0] < earlier);
  const frozen = h.painted.slice();
  h.colors.fill(20000);
  h.ctx.needsRender = true;
  h.render();
  assert.deepEqual(h.painted, frozen);
  assert.deepEqual(h.ctx.povSweep.emissions.map(({ pixels }) => pixels), history);
});

test('paused POV camera repaints reuse the uploaded response and boundary overlay', () => {
  const {h} = warmPresentationRig();
  h.ctx.paused = true;
  h.render();
  const attribute = h.ctx.dotMesh.instanceColor;
  const repaint = () => { h.ctx.needsRender = true; h.render(); };
  const held = attribute.version;
  repaint();
  assert.equal(attribute.version, held);
  h.ctx.showSweepBoundary = true;
  repaint();
  assert.equal(attribute.version, held + 1);
  const boundary = h.ctx.povSweep.boundaryPixels;
  const set = boundary.set.bind(boundary);
  let copies = 0;
  boundary.set = (...args) => { copies++; set(...args); };
  repaint();
  assert.equal(attribute.version, held + 1);
  assert.equal(copies, 0);
  h.ctx.povResponseScale = 2;
  repaint();
  assert.equal(attribute.version, held + 2);
  assert.equal(copies, 1);
  h.ctx.showSweepBoundary = false;
  repaint();
  assert.equal(attribute.version, held + 3);
});

test('disabling POV presentation restores the live engine colors', () => {
  const {h} = pausedPresentationRig();
  h.colors.fill(20000);
  h.ctx.needsRender = true;
  h.render();
  const version = h.ctx.dotMesh.instanceColor.version;
  h.ctx.povFidelity = false;
  h.render();
  assert.ok(h.ctx.dotMesh.instanceColor.version > version);
  assert.deepEqual(h.painted, h.colors);
});

test('POV fidelity records a frame whose pixel view detaches during the tick', () => {
  const pixels = new Uint16Array(48).fill(1000);
  const sentinel = new Uint16Array(48).fill(23000);
  const ctx = renderCtx(pixels, []);
  Object.assign(ctx, {
    W: 8, H: 2, pixels, povFidelity: true, paused: false,
    stepSimulation: Daydream.prototype.stepSimulation, updateStats() {},
  });
  ctx.clock.getDelta = () => ctx.frameInterval;
  Daydream.prototype.render.call(ctx, {
    drawFrame() { structuredClone(pixels.buffer, { transfer: [pixels.buffer] }); },
    refreshPixelView() { repointDisplayAliases(ctx, sentinel); },
  });
  assert.deepEqual(ctx.povSweep.emissions.at(-1).pixels, sentinel);
});

test('effect history waits for complete worker publication and swaps while paused', () => {
  const pixels = new Uint16Array(48).fill(1000);
  const ctx = renderCtx(pixels, []);
  Object.assign(ctx, { W: 8, H: 2, pixels, povFidelity: true,
    povResponseScale: 1, paused: true, needsRender: true });
  let ready = false, calls = 0;
  const adapter = { captureReady() { calls++; return ready; } };
  const render = () => Daydream.prototype.render.call(ctx, adapter);
  render();
  Daydream.prototype.resetPovOnNextFrame.call(ctx);
  pixels.fill(0);
  ctx.needsRender = true;
  render();
  assert.equal(ctx.povResetPending, true);
  assert.ok(ctx.povSweep.emissions.every(({ pixels }) => pixels.every(value => value === 1000)));
  pixels.fill(2000);
  ready = true;
  ctx.needsRender = true;
  render();
  assert.equal(ctx.povResetPending, false);
  assert.ok(ctx.povSweep.emissions.every(frame => frame.pixels.every(value => value === 2000)));
  assert.equal(ctx.dotMesh.instanceColor.array, pixels);
  assert.equal(calls, 3, 'capture readiness is consumed once per repaint');
  assert.equal(ctx.paused, true);
});

test('the sweep marker selects a separate display buffer only in fidelity mode', () => {
  const colors = new Uint16Array(8 * 2 * 3).fill(10);
  const ctx = renderCtx(colors, []);
  Object.assign(ctx, {
    W: 8, H: 2, pixels: colors, povFidelity: true, povSweep: null,
    showSweepBoundary: true, timeAccumulator: 0.5 * ctx.frameInterval,
  });
  let painted;
  ctx.renderMainView = () => { painted = ctx.dotMesh.instanceColor.array; };
  const render = () => Daydream.prototype.render.call(ctx, {});
  render();
  assert.equal(painted, ctx.povSweep.boundaryPixels);
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 8; x++) {
      const index = (y * 8 + x) * 3;
      assert.deepEqual(painted.slice(index, index + 3),
        new Uint16Array(x % 4 === 3 ? [65535, 0, 65535] : [0, 0, 0]));
    }
  }
  assert.equal(ctx.timeAccumulator, 0.5 * ctx.frameInterval);
  assert.equal(ctx.povSweep.column, 3);
  assert.ok(ctx.povSweep.emissions.at(-1).pixels.every((value) => value === 10));
  assert.ok(colors.every((value) => value === 10));
  assert.equal(ctx.dotMesh.instanceColor.array, colors);

  ctx.showSweepBoundary = false;
  ctx.needsRender = true;
  render();
  assert.equal(painted, ctx.povSweep.responsePixels);
  ctx.showSweepBoundary = true;
  ctx.povFidelity = false;
  render();
  assert.equal(painted, colors);
});

function fidelitySweepRig() {
  const colors = new Uint16Array(8 * 2 * 3);
  const ctx = renderCtx(colors, []);
  Object.assign(ctx, {
    W: 8, H: 2, pixels: colors, povFidelity: true, povSweep: null,
    paused: false,
    stepSimulation: Daydream.prototype.stepSimulation,
    updateStats: () => {},
  });
  let delta = ctx.frameInterval;
  let frames = 0;
  let painted;
  ctx.clock.getDelta = () => delta;
  ctx.renderMainView = () => { painted = ctx.dotMesh.instanceColor.array.slice(); };
  ctx.renderPip = () => assert.deepEqual(ctx.dotMesh.instanceColor.array, painted);
  const adapter = { drawFrame: () => colors.fill(++frames * 10) };
  const render = () => Daydream.prototype.render.call(ctx, adapter);
  return {ctx, colors, render, get painted() { return painted; },
    get frames() { return frames; }, set delta(value) { delta = value; }};
}

function advancedSweepRig() {
  const h = fidelitySweepRig();
  h.render();
  const history = h.ctx.povSweep.emissions.map(({pixels}) => pixels.slice());
  h.delta = h.ctx.frameInterval / 4;
  h.render();
  return {h, history};
}

function frozenSweepRig() {
  const {h, history} = advancedSweepRig();
  h.ctx.paused = true;
  const frozen = h.painted;
  h.ctx.needsRender = true;
  h.render();
  return {h, history, frozen};
}

test('POV fidelity sweeps between engine ticks and restores engine aliases', () => {
  const h = fidelitySweepRig();
  h.render();
  assert.equal(h.frames, 1);
  assert.equal(h.ctx.povSweep.column, 1);
  assert.deepEqual(h.ctx.povSweep.emissions.at(-1).pixels, h.colors);
  const history = h.ctx.povSweep.emissions.map(({ pixels }) => pixels.slice());
  h.delta = h.ctx.frameInterval / 4;
  h.render();
  assert.equal(h.frames, 1);
  assert.equal(h.ctx.povSweep.column, 2);
  assert.deepEqual(h.ctx.povSweep.emissions.map(({ pixels }) => pixels), history);
  assert.equal(h.ctx.pixels, h.colors);
  assert.equal(h.ctx.dotMesh.instanceColor.array, h.colors);
});

test('paused POV sweeps retain their published history and displayed colors', () => {
  const {h, history, frozen} = frozenSweepRig();
  assert.deepEqual(h.painted, frozen);
  h.colors.fill(15);
  h.ctx.needsRender = true;
  h.render();
  assert.deepEqual(h.ctx.povSweep.emissions.map(({ pixels }) => pixels), history);
  assert.deepEqual(h.painted, frozen);
  assert.equal(h.frames, 1);
});

test('a paused frame step appends one new POV emission', () => {
  const {h, history} = frozenSweepRig();
  h.colors.fill(15);
  h.ctx.needsRender = true;
  h.render();
  h.ctx.stepFrames = 1;
  h.render();
  assert.equal(h.frames, 2);
  assert.deepEqual(h.ctx.povSweep.emissions.at(-1).pixels, h.colors);
  assert.deepEqual(h.ctx.povSweep.emissions.at(-2).pixels, history.at(-1));
});

test('disabling POV fidelity clears its sweep and restores the engine aliases', () => {
  const {h} = frozenSweepRig();
  h.ctx.stepFrames = 1;
  h.render();
  h.ctx.povFidelity = false;
  h.render();
  assert.equal(h.ctx.povSweep, null);
  assert.equal(h.ctx.dotMesh.instanceColor.array, h.colors);
  assert.ok(h.painted.every((v) => v === 20));
});

test('POV fidelity records only advanced frames through lag and paused frame steps', () => {
  const timestampFrame = (start) => new Uint16Array(
    Array.from({ length: 8 * 3 }, (_, i) => start + Math.floor(i / 3) % 4));
  const colors = timestampFrame(0);
  const ctx = renderCtx(colors, []);
  Object.assign(ctx, {
    W: 8, H: 1, pixels: colors, povFidelity: true, povSweep: null,
    paused: false,
    stepSimulation: Daydream.prototype.stepSimulation,
    updateStats: () => {},
  });
  ctx.clock.getDelta = () => ctx.frameInterval * 2.25;
  let frame = 0;
  const adapter = { drawFrame: () => colors.set(timestampFrame(++frame * 4)) };
  const render = () => Daydream.prototype.render.call(ctx, adapter);
  render();
  assert.equal(frame, 1);
  assert.equal(ctx.timeAccumulator, ctx.frameInterval / 4);
  assert.equal(ctx.povSweep.column, 2);
  assert.deepEqual(ctx.povSweep.emissions.at(-2).pixels, timestampFrame(0));
  assert.deepEqual(ctx.povSweep.emissions.at(-1).pixels, timestampFrame(4));

  ctx.paused = true;
  ctx.stepFrames = 1;
  render();
  assert.equal(frame, 2);
  assert.equal(ctx.timeAccumulator, ctx.frameInterval / 4);
  assert.equal(ctx.povSweep.column, 2);
  assert.deepEqual(ctx.povSweep.emissions.at(-2).pixels, timestampFrame(4));
  assert.deepEqual(ctx.povSweep.emissions.at(-1).pixels, timestampFrame(8));
  const history = ctx.povSweep.emissions.map(({ pixels }) => pixels.slice());
  const visual = ctx.povSweep.visualPixels(0.25).slice();

  colors.set(timestampFrame(12));
  ctx.needsRender = true;
  render();
  assert.equal(frame, 2);
  assert.deepEqual(ctx.povSweep.emissions.map(({ pixels }) => pixels), history);
  assert.deepEqual(ctx.povSweep.visualPixels(0.25), visual);
});

test('POV fidelity reseeds after resize and restores aliases if drawing throws', () => {
  const colors = new Uint16Array(8 * 2 * 3).fill(10);
  const ctx = renderCtx(colors, []);
  Object.assign(ctx, { W: 8, H: 2, pixels: colors, povFidelity: true, povSweep: null });
  Daydream.prototype.render.call(ctx, {});
  const resized = new Uint16Array(4 * 2 * 3).fill(20);
  ctx.W = 4;
  ctx.pixels = resized;
  ctx.dotMesh.count = ctx.W * ctx.H;
  ctx.dotMesh.instanceColor = fakeColorAttribute(resized);
  ctx.needsRender = true;
  ctx.renderMainView = () => {
    assert.equal(ctx.dotMesh.instanceColor.array.length, resized.length);
    assert.ok(ctx.dotMesh.instanceColor.array.every((value) => value === 0));
    throw new Error('GPU failed');
  };
  assert.throws(() => Daydream.prototype.render.call(ctx, {}), /GPU failed/);
  assert.equal(ctx.povSweep.width, 4);
  assert.equal(ctx.dotMesh.instanceColor.array, resized);
  assert.equal(ctx.pixels, resized);
});

test('enabling POV fidelity while paused normalizes an existing frame backlog', () => {
  const colors = new Uint16Array(
    Array.from({ length: 8 * 3 }, (_, i) => Math.floor(i / 3) % 4));
  const ctx = renderCtx(colors, []);
  Object.assign(ctx, {
    W: 8, H: 1, pixels: colors, povFidelity: true, povSweep: null,
    stepFrames: 1, timeAccumulator: ctx.frameInterval * 2.25,
    stepSimulation: Daydream.prototype.stepSimulation,
    updateStats: () => {},
  });
  Daydream.prototype.render.call(ctx, {
    drawFrame: () => colors.forEach((value, i) => { colors[i] = 4 + Math.floor(i / 3) % 4; }),
  });
  assert.equal(ctx.stepFrames, 0);
  assert.equal(ctx.povSweep.column, 2);
  assert.deepEqual(Array.from({ length: 8 }, (_, x) => ctx.povSweep.emissions.at(-1).pixels[x * 3]),
    [4, 5, 6, 7, 4, 5, 6, 7]);
  assert.deepEqual(Array.from({ length: 8 }, (_, x) => ctx.povSweep.emissions.at(-2).pixels[x * 3]),
    [0, 1, 2, 3, 0, 1, 2, 3]);
});

// ---------------------------------------------------------------------------
// render: repaint, panel sync and capture
// ---------------------------------------------------------------------------

test('render repaints a pending frame while paused', () => {
  const log = [];
  const ctx = renderCtx(new Uint16Array(3), log);
  Daydream.prototype.render.call(ctx, null);

  assert.ok(log.includes('renderMainView'));
  assert.equal(ctx.needsRender, false);
});

test('container changes coalesce into one resize immediately before repaint', () => {
  const events = [];
  const ctx = renderCtx(detachedView(6), []);
  ctx.needsRender = false;
  ctx.invalidate = Daydream.prototype.invalidate;
  ctx.setCanvasSize = () => { events.push('resize'); ctx.invalidate(); };
  ctx.renderMainView = () => events.push('paint');
  ctx.canvasParent = {};
  ctx.win.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(element) { assert.equal(element, ctx.canvasParent); }
  };
  const observer = Daydream.prototype.observeCanvasSize.call(ctx);
  observer.callback();
  observer.callback();
  assert.deepEqual(events, []);
  assert.equal(ctx.needsRender, true);

  ctx.contextLost = true;
  Daydream.prototype.render.call(ctx, null);
  assert.deepEqual(events, []);
  ctx.contextLost = false;
  Daydream.prototype.render.call(ctx, null);
  assert.deepEqual(events, []);
  ctx.dotMesh.instanceColor.array = new Uint16Array(3);
  Daydream.prototype.render.call(ctx, null);
  assert.deepEqual(events, ['resize', 'paint']);
  Daydream.prototype.render.call(ctx, null);
  assert.deepEqual(events, ['resize', 'paint']);
});

test('render preserves the pending frame while the WebGL context is lost', () => {
  const log = [];
  const ctx = renderCtx(new Uint16Array(3), log);
  ctx.contextLost = true;
  ctx.paused = false;
  ctx.clock.update = () => log.push('clock.update');
  ctx.clock.getDelta = () => 1;
  ctx.stepSimulation = () => log.push('stepSimulation');
  Daydream.prototype.render.call(ctx, null);
  assert.deepEqual(log, []);
  assert.equal(ctx.needsRender, true);
});

test('render reconciles the effect panel while simulation is paused', () => {
  const log = [];
  const ctx = renderCtx(new Uint16Array(3), log);
  ctx.needsRender = false;
  const adapter = {
    draws: 0,
    syncs: 0,
    drawFrame() { this.draws++; },
    sync() { this.syncs++; },
  };

  Daydream.prototype.render.call(ctx, adapter);

  assert.equal(adapter.syncs, 1);
  assert.equal(adapter.draws, 0);
  assert.equal(ctx.needsRender, false);
});

test('render holds the repaint while instanceColor aliases a detached view', () => {
  const log = [];
  const ctx = renderCtx(detachedView(6), log);
  Daydream.prototype.render.call(ctx, null);

  // renderer.render() would throw on the attribute size check.
  assert.ok(!log.includes('renderMainView'), 'rendered from a detached array');
  assert.ok(!log.includes('scissor:true'));
  assert.equal(ctx.needsRender, true, 'repaint was dropped instead of deferred');
});

/** Recorder stand-in counting the frames a session was asked to capture.
 * @param {Array<string>} [log] - Ordered event sink shared with renderCtx().
 * @returns {Object} Recorder exposing `frames` and captureFrame().
 */
function fakeRecorder(log) {
  return {
    isRecording: true,
    captureSession: {},
    frames: 0,
    captureFrame() { this.frames++; log?.push('captureFrame'); },
  };
}

/** Turns a render context into one whose clock releases a simulation tick.
 * @param {Object} ctx - Context from renderCtx().
 * @param {Array<string>} [log] - Ordered event sink shared with renderCtx().
 * @returns {Object} The same context, running with one interval accrued.
 */
function runningCtx(ctx, log) {
  ctx.paused = false;
  ctx.timeAccumulator = 1; // clamped to the backlog cap, then one interval consumed
  ctx.stepSimulation = () => true;
  ctx.recorder = fakeRecorder(log);
  return ctx;
}

test('render reconciles once after an advanced simulation frame', () => {
  const log = [];
  const ctx = runningCtx(renderCtx(new Uint16Array(3), log), log);
  ctx.stepSimulation = (adapter) => {
    adapter.drawFrame();
    return true;
  };
  const stepped = [];
  const adapter = {
    drawFrame: () => log.push('drawFrame'),
    sync: (advanced) => { log.push('effectGui.sync'); stepped.push(advanced); },
  };

  Daydream.prototype.render.call(ctx, adapter);

  assert.ok(log.indexOf('drawFrame') >= 0 && log.indexOf('drawFrame') < log.indexOf('effectGui.sync'),
    `the panel syncs after the frame it reports: ${log.join(', ')}`);
  assert.equal(log.filter((entry) => entry === 'effectGui.sync').length, 1);
  assert.deepEqual(stepped, [true], 'the panel is told the simulation stepped');
});

test('render tells the panel a paused frame did not step the simulation', () => {
  const log = [];
  const ctx = renderCtx(new Uint16Array(3), log);
  ctx.paused = true;
  ctx.needsRender = true;
  const stepped = [];
  const adapter = {
    drawFrame: () => log.push('drawFrame'),
    sync: (advanced) => stepped.push(advanced),
  };

  Daydream.prototype.render.call(ctx, adapter);

  assert.deepEqual(stepped, [false]);
  assert.equal(log.includes('drawFrame'), false, 'and the simulation did not draw');
});

test('render captures one frame per advanced tick, after painting it', () => {
  const log = [];
  const ctx = runningCtx(renderCtx(new Uint16Array(3), log), log);
  Daydream.prototype.render.call(ctx, null);

  assert.equal(ctx.recorder.frames, 1);
  assert.deepEqual(
    log.filter((e) => e === 'renderMainView' || e === 'captureFrame'),
    ['renderMainView', 'captureFrame'],
    'captured a canvas this task had not painted');
});

test('a tick whose repaint a heap growth held captures on the next repaint', () => {
  const log = [];
  const ctx = runningCtx(renderCtx(detachedView(6), log), log);
  Daydream.prototype.render.call(ctx, null);

  assert.ok(!log.includes('renderMainView'), 'rendered from a detached array');
  assert.equal(ctx.needsRender, true);
  assert.equal(ctx.recorder.frames, 0, 'blitted a canvas this task never painted');
  assert.equal(ctx.heldCaptures, 1);

  // The next drawFrame re-points the alias, so the deferred frame lands with it.
  ctx.dotMesh.instanceColor.array = new Uint16Array(3);
  ctx.timeAccumulator = 1;
  Daydream.prototype.render.call(ctx, null);

  assert.ok(log.includes('renderMainView'));
  // Two requestFrame calls in one task share a timestamp and reach the stream as
  // one frame, so this repaint takes its own tick's capture and holds the other.
  assert.equal(ctx.recorder.frames, 1, 'spent two captures on one painted canvas');
  assert.equal(ctx.heldCaptures, 1);
  assert.equal(ctx.needsRender, true, 'nothing was scheduled to drain the backlog');

  // A repaint the frame clock releases no tick for: the backlog is all it owes.
  ctx.timeAccumulator = 0;
  Daydream.prototype.render.call(ctx, null);

  assert.equal(ctx.recorder.frames, 2, 'an advanced tick produced no video frame');
  assert.equal(ctx.heldCaptures, 0);
  assert.equal(ctx.needsRender, false, 'kept repainting past an empty backlog');
});

test('render single-steps a paused sim through the real step', () => {
  const log = [];
  const colors = new Uint16Array([7, 7, 7]);
  const ctx = renderCtx(colors, log);
  ctx.pixels = colors;
  ctx.updateStats = () => log.push('updateStats');
  ctx.stepSimulation = Daydream.prototype.stepSimulation;
  ctx.needsRender = false;
  ctx.stepFrames = 1;
  const adapter = countingAdapter();

  Daydream.prototype.render.call(ctx, adapter);

  assert.equal(adapter.frames, 1, 'the queued step drew no frame');
  assert.equal(ctx.stepFrames, 0);
  assert.deepEqual([...colors], [0, 0, 0]);
  assert.ok(log.includes('renderMainView'));

  // The queue is empty and the clock releases nothing, so the paused sim now
  // neither advances nor repaints.
  log.length = 0;
  Daydream.prototype.render.call(ctx, adapter);

  assert.equal(adapter.frames, 1, 'a paused sim with no queued step advanced');
  assert.deepEqual(log, ['controls.update']);
});

test('a held repaint that advanced no tick captures nothing', () => {
  const log = [];
  const ctx = renderCtx(detachedView(6), log);
  ctx.recorder = fakeRecorder(log);
  Daydream.prototype.render.call(ctx, null);

  assert.equal(ctx.recorder.frames, 0);
  assert.equal(ctx.heldCaptures, 0);
});

test('an idle recorder does not accrue a held capture', () => {
  const ctx = runningCtx(renderCtx(detachedView(6), []));
  ctx.recorder.isRecording = false;

  Daydream.prototype.render.call(ctx, null);

  assert.equal(ctx.recorder.frames, 0);
  assert.equal(ctx.heldCaptures, 0);
});

test('a repaint drops held captures from an idle or replaced recording session', () => {
  for (const restart of [false, true]) {
    const ctx = renderCtx(new Uint16Array(3), []);
    ctx.recorder = fakeRecorder();
    ctx.heldCaptures = 3;
    ctx.heldCaptureSession = ctx.recorder.captureSession;
    ctx.recorder.isRecording = restart;
    if (restart) ctx.recorder.captureSession = {};

    Daydream.prototype.render.call(ctx, null);

    assert.equal(ctx.recorder.frames, 0);
    assert.equal(ctx.heldCaptures, 0);
  }
});

test('a paused detached view heals without advancing the simulation', () => {
  const log = [];
  const ctx = renderCtx(detachedView(6), log);
  ctx.paused = true;
  const adapter = {
    drawFrame: () => assert.fail('paused simulation advanced'),
    refreshPixelView: () => {
      ctx.dotMesh.instanceColor.array = new Uint16Array(3);
    },
  };
  Daydream.prototype.render.call(ctx, adapter);
  Daydream.prototype.render.call(ctx, adapter);
  assert.ok(log.includes('renderMainView'));
  assert.equal(ctx.needsRender, false);
});

test('a held tick honours captureReady before capturing', () => {
  const log = [];
  const ctx = runningCtx(renderCtx(detachedView(6), log), log);
  Daydream.prototype.render.call(ctx, { captureReady: () => false });

  assert.equal(ctx.recorder.frames, 0, 'captured the cleared pre-composite buffer');
  assert.equal(ctx.heldCaptures, 0, 'deferred a capture captureReady refused');
});

test('running display frames between simulation ticks do not poll the panel', () => {
  const ctx = renderCtx(new Uint16Array(3), []);
  ctx.paused = false;
  ctx.needsRender = false;
  ctx.advanceFrameClock = () => false;
  let syncs = 0;
  Daydream.prototype.render.call(ctx, { drawFrame() {}, sync() { syncs++; } });
  assert.equal(syncs, 0);
});

test('a POV sweep-only repaint leaves the panel alone until invalidation', () => {
  const log = [];
  const pixels = new Uint16Array(2 * 2 * 3);
  const ctx = renderCtx(pixels, log);
  Object.assign(ctx, {
    W: 2, H: 2, pixels, povFidelity: true, povSweep: null, paused: false,
    needsRender: false, timeAccumulator: 0, frameInterval: 1,
    advanceFrameClock() { this.timeAccumulator += 0.1; return false; },
  });
  const syncs = [];
  const adapter = { sync: (advanced) => syncs.push(advanced) };

  Daydream.prototype.render.call(ctx, adapter);

  assert.ok(log.includes('renderMainView'));
  assert.deepEqual(syncs, []);
  ctx.needsRender = true;
  Daydream.prototype.render.call(ctx, adapter);
  assert.deepEqual(syncs, [false]);
});

test('render shows axes and labels before the inset view', () => {
  const log = [];
  const ctx = renderCtx(new Uint16Array(3), log);
  ctx.labelAxes = true;
  ctx.labelPool.activeCount = 1;
  Daydream.prototype.render.call(ctx, null);
  for (const axis of [ctx.xAxis, ctx.yAxis, ctx.zAxis]) assert.equal(axis.visible, true);
  for (const step of ['refreshLabels', 'labelRenderer.render', 'renderPip']) {
    assert.ok(log.includes(step), `missing render step: ${step}`);
  }
  assert.ok(log.indexOf('refreshLabels') < log.indexOf('labelRenderer.render'));
  assert.ok(log.indexOf('labelRenderer.render') < log.indexOf('renderPip'));
});

test('stats receive arena metrics from the adapter or null when unavailable', () => {
  const calls = [];
  const ctx = { statsView: { update: (...args) => calls.push(args) } };
  for (const adapter of [null, {}, { getArenaMetrics: () => undefined }])
    Daydream.prototype.updateStats.call(ctx, 12, adapter);
  assert.deepEqual(calls, [[12, null], [12, null], [12, null]]);

  const metrics = { stack: 42 };
  Daydream.prototype.updateStats.call(ctx, 15, { getArenaMetrics: () => metrics });
  assert.equal(calls[3][0], 15);
  assert.equal(calls[3][1], metrics);
});

test('immediate POV reset seeds matching history and ignores stale pixel views', () => {
  const pixels = new Uint16Array([1, 2, 3, 4, 5, 6]);
  const ctx = {W: 2, H: 1, pixels, povFidelity: true, povSweep: null,
    timeAccumulator: 0, frameInterval: 1 / Daydream.FPS};
  Daydream.prototype.resetPovNow.call(ctx);
  assert.ok(ctx.povSweep.visualPixels(0).some((value) => value > 0));

  const sweep = ctx.povSweep;
  ctx.W = 4;
  assert.doesNotThrow(() => Daydream.prototype.resetPovNow.call(ctx));
  assert.equal(ctx.povSweep, sweep);
  structuredClone(pixels, {transfer: [pixels.buffer]});
  assert.doesNotThrow(() => Daydream.prototype.resetPovNow.call(ctx));
});

// ---------------------------------------------------------------------------
// renderMainView
// ---------------------------------------------------------------------------

/** Minimal `this` for renderMainView: the main pass over a spying renderer.
 * @param {Array<string>} log - Ordered event sink.
 * @returns {Object} Context object for prototype.call.
 */
function mainCtx(log) {
  return {
    scene: { tag: 'scene' },
    camera: { tag: 'camera' },
    pipCamera: { tag: 'pipCamera' },
    mainViewport: { x: 0, y: 0, width: 1200, height: 800 },
    pipViewport: { x: 0, y: 0, width: 240, height: 240 },
    renderer: {
      setViewport: (...a) => log.push(`viewport:${a.join(',')}`),
      setScissor: (...a) => log.push(`scissor:${a.join(',')}`),
      render: (scene, camera) => log.push(`render:${scene.tag},${camera.tag}`),
    },
  };
}

test('renderMainView scissors the main pass to the main viewport', () => {
  const log = [];
  const ctx = mainCtx(log);
  Daydream.prototype.renderMainView.call(ctx);

  // Without resetting the scissor box, the main pass clears and draws only
  // the previous frame's PiP viewport.
  assert.deepEqual(log, [
    'viewport:0,0,1200,800',
    'scissor:0,0,1200,800',
    'render:scene,camera',
  ]);
});

test('renderMainView paints the region setCanvasSize laid out, not the corner', () => {
  const laid = sizeCtx(1200, 800);
  resize(laid, 1200, 800);

  const log = [];
  const ctx = mainCtx(log);
  ctx.mainViewport = laid.mainViewport;
  ctx.pipViewport = laid.pipViewport;
  Daydream.prototype.renderMainView.call(ctx);

  const rect = (v) => `${v.x},${v.y},${v.width},${v.height}`;
  assert.deepEqual(log, [
    `viewport:${rect(laid.mainViewport)}`,
    `scissor:${rect(laid.mainViewport)}`,
    'render:scene,camera',
  ]);
  assert.notEqual(rect(laid.mainViewport), rect(laid.pipViewport),
    'the two viewports coincide, so this proves nothing');
});

test('render drives the real main pass inside the scissor test', () => {
  const log = [];
  const ctx = Object.assign(renderCtx(new Uint16Array(3), log), mainCtx(log));
  ctx.renderer.setScissorTest = (on) => log.push(`scissorTest:${on}`);
  ctx.renderMainView = Daydream.prototype.renderMainView;
  Daydream.prototype.render.call(ctx, null);

  const on = log.indexOf('scissorTest:true');
  const off = log.indexOf('scissorTest:false');
  assert.ok(on >= 0 && off > on, `scissor test not bracketed: ${log.join(', ')}`);
  assert.deepEqual(log.slice(on + 1, on + 4), [
    'viewport:0,0,1200,800',
    'scissor:0,0,1200,800',
    'render:scene,camera',
  ]);
  const pip = log.indexOf('renderPip');
  assert.ok(pip > on && pip < off, 'the PiP renders outside the scissor test');
  for (const step of ['updateCullUniforms', 'render:scene,camera']) {
    assert.ok(log.includes(step), `missing render step: ${step}`);
  }
  assert.ok(log.indexOf('updateCullUniforms') < log.indexOf('render:scene,camera'),
    'the main pass renders before the cull uniforms are updated');
});

// ---------------------------------------------------------------------------
// renderPip
// ---------------------------------------------------------------------------

/** Minimal `this` for renderPip: a desktop view with the toggle on.
 * @param {Array<string>} log - Ordered event sink.
 * @returns {Object} Context object for prototype.call.
 */
function pipCtx(log) {
  return {
    showPip: true,
    compactViewport: false,
    recorder: null,
    nav: { webdriver: false },
    pipViewport: { x: 70, y: 0, width: 30, height: 30 },
    camera: { position: new THREE.Vector3(0, 40, 90) },
    pipCamera: new THREE.PerspectiveCamera(),
    controls: { target: new THREE.Vector3() },
    cullUniforms: { uCameraPos: { value: new THREE.Vector3() } },
    renderer: {
      setViewport: (...a) => log.push(`viewport:${a.join(',')}`),
      setScissor: (...a) => log.push(`scissor:${a.join(',')}`),
      render: () => log.push('render'),
    },
  };
}

test('renderPip draws the corner view into its own scissored viewport', () => {
  const log = [];
  const ctx = pipCtx(log);
  Daydream.prototype.renderPip.call(ctx);

  assert.deepEqual(log, ['viewport:70,0,30,30', 'scissor:70,0,30,30', 'render']);
});

test('renderPip views the sphere from the antipode of the main camera', () => {
  const log = [];
  const ctx = pipCtx(log);
  Daydream.prototype.renderPip.call(ctx);

  assert.deepEqual(ctx.pipCamera.position.toArray(), [0, -40, -90]);
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(ctx.pipCamera.quaternion);
  const toTarget = ctx.pipCamera.position.clone().negate().normalize();
  assert.ok(forward.distanceTo(toTarget) < 1e-6,
    'the PiP camera does not look back at the orbit target');
});

test('renderPip reflects the camera about a panned target and faces it', () => {
  const ctx = pipCtx([]);
  const target = ctx.controls.target.set(12, -7, 9);
  Daydream.prototype.renderPip.call(ctx);

  assert.deepEqual(ctx.camera.position.clone().lerp(ctx.pipCamera.position, 0.5), target);
  const forward = ctx.pipCamera.getWorldDirection(new THREE.Vector3());
  assert.ok(forward.distanceTo(target.clone().sub(ctx.pipCamera.position).normalize()) < 1e-6);
});

test('renderPip re-aims the hemisphere cull at the PiP camera', () => {
  const log = [];
  const ctx = pipCtx(log);
  Daydream.prototype.renderPip.call(ctx);

  assert.deepEqual(ctx.cullUniforms.uCameraPos.value.toArray(),
    ctx.pipCamera.position.toArray());
});

test('renderPip skips the second mesh pass while the toggle is off', () => {
  const log = [];
  const ctx = pipCtx(log);
  ctx.showPip = false;
  Daydream.prototype.renderPip.call(ctx);

  assert.deepEqual(log, [], 'the toggle did not suppress the PiP pass');
});

test('renderPip stays suppressed on mobile', () => {
  const log = [];
  const ctx = pipCtx(log);
  ctx.compactViewport = true;
  Daydream.prototype.renderPip.call(ctx);
  assert.deepEqual(log, []);
});

test('renderPip stays suppressed under headless automation', () => {
  const log = [];
  const ctx = pipCtx(log);
  ctx.nav.webdriver = true;
  Daydream.prototype.renderPip.call(ctx);

  assert.deepEqual(log, []);
});

test('a live recording suppresses the PiP even with the toggle on', () => {
  const log = [];
  const ctx = pipCtx(log);
  ctx.recorder = { isRecording: false };
  Daydream.prototype.renderPip.call(ctx);
  assert.ok(log.includes('render'));

  log.length = 0;
  ctx.recorder.isRecording = true;
  Daydream.prototype.renderPip.call(ctx);
  assert.deepEqual(log, []);
});

// ---------------------------------------------------------------------------
// setupContextLossHandling
// ---------------------------------------------------------------------------

/**
 * Minimal `this` for setupContextLossHandling: a document the overlay is built
 * in and a window the reload runs against. Registered listeners land in
 * `handlers`.
 * @param {Object} [recorder] - Recorder stand-in, or null/omitted for no session.
 * @returns {Object} Context object for prototype.call.
 */
function contextLossCtx(recorder = null) {
  const handlers = {};
  return {
    handlers,
    recorder,
    doc: { createElement: (tag) => fakeElement(tag) },
    win: { location: { reload: () => {} } },
    canvasParent: fakeElement(),
    canvas: {
      addEventListener: (type, fn) => { handlers[type] = fn; },
      focus: () => {},
    },
  };
}

test('setupContextLossHandling starts unlost with a working reload button', (t) => {
  const ctx = contextLossCtx();
  const reloadPage = t.mock.method(ctx.win.location, 'reload');
  Daydream.prototype.setupContextLossHandling.call(ctx);

  assert.equal(ctx.contextLost, false);
  assert.equal(typeof ctx.handlers.webglcontextlost, 'function');
  assert.equal(typeof ctx.handlers.webglcontextrestored, 'function');
  assert.ok(ctx.canvasParent.children.includes(ctx.contextLostOverlay),
    'the overlay never reached the canvas parent');
  assert.equal(ctx.contextLostOverlay.getAttribute('role'), 'alert');
  assert.equal(ctx.contextLostOverlay.tabIndex, -1);
  assert.equal(ctx.contextLostOverlay.style.display, 'none');
  assert.ok(ctx.contextLostOverlay.querySelector('.load-error-title'));
  assert.ok(ctx.contextLostOverlay.children.includes(ctx.contextLostDetail));
  const reload = ctx.contextLostOverlay.querySelector('.context-lost-reload');
  assert.equal(reload.tagName, 'BUTTON');
  // An untyped button defaults to submit inside a form.
  assert.equal(reload.type, 'button');
  reload.dispatch('click');
  assert.equal(reloadPage.mock.callCount(), 1);
});

test('a lost context claims the restore, shows the reason, and aborts the recording', () => {
  const aborted = [];
  const ctx = contextLossCtx({ abort: (message) => aborted.push(message) });
  Daydream.prototype.setupContextLossHandling.call(ctx);
  const focusCalls = [];
  ctx.contextLostOverlay.focus = (options) => focusCalls.push(options);

  let prevented = false;
  const { messages } = captureConsole(() => ctx.handlers.webglcontextlost({
    preventDefault: () => { prevented = true; },
    statusMessage: 'GPU process reset',
  }));

  assert.equal(prevented, true, 'the browser only restores a context the page claimed');
  assert.equal(ctx.contextLost, true);
  assert.equal(ctx.contextLostOverlay.style.display, 'flex');
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);
  assert.match(ctx.contextLostDetail.textContent, /GPU process reset/);
  assert.equal(aborted.length, 1, 'the frozen recording was left running');
  assert.match(aborted[0], /GPU process reset/);
  assert.match(messages.join('\n'), /WebGL context lost: GPU process reset/);
});

test('a lost context with no recorder or reason still reports the loss', () => {
  const ctx = contextLossCtx();
  Daydream.prototype.setupContextLossHandling.call(ctx);

  const { messages } = captureConsole(
    () => ctx.handlers.webglcontextlost({ preventDefault: () => {} }));

  assert.equal(ctx.contextLost, true);
  assert.match(ctx.contextLostDetail.textContent, /no reason reported/);
  assert.match(messages.join('\n'), /no reason reported/);
});

test('a restored context clears the flag and forces a repaint', () => {
  const ctx = contextLossCtx();
  Daydream.prototype.setupContextLossHandling.call(ctx);

  captureConsole(() => {
    ctx.handlers.webglcontextlost({ preventDefault: () => {} });
    ctx.handlers.webglcontextrestored();
  });

  assert.equal(ctx.contextLost, false);
  assert.equal(ctx.contextLostOverlay.style.display, 'none');
  assert.equal(ctx.needsRender, true, 'the canvas would stay dark while paused');
});

test('a restored context returns overlay focus to the canvas without stealing other focus', () => {
  for (const inside of [false, true]) {
    const ctx = contextLossCtx();
    Daydream.prototype.setupContextLossHandling.call(ctx);
    ctx.doc.activeElement = inside ? ctx.contextLostOverlay : fakeElement();
    let focused = 0;
    ctx.canvas.focus = options => {
      assert.equal(options.preventScroll, true);
      assert.equal(ctx.contextLostOverlay.style.display, 'flex');
      focused++;
    };
    ctx.contextLostOverlay.style.display = 'flex';
    captureConsole(() => ctx.handlers.webglcontextrestored());
    assert.equal(focused, inside ? 1 : 0);
  }
});

// ---------------------------------------------------------------------------
// setupKeyboardOrbit
// ---------------------------------------------------------------------------

/** Minimal `this` for setupKeyboardOrbit: a canvas recording its class list.
 * @param {Object} state - Mutable `{ focusVisible }` the fake `matches` reads.
 * @returns {Object} Context object exposing `handlers` and `classes`.
 */
function orbitCtx(state) {
  const handlers = {};
  const classes = new Set();
  return {
    handlers,
    classes,
    canvas: {
      classList: {
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
        remove: (c) => classes.delete(c),
      },
      matches: () => state.focusVisible,
      addEventListener: (type, fn) => { handlers[type] = fn; },
    },
  };
}

test('a pointer-focused canvas stays unringed when a later keypress promotes it', () => {
  const state = { focusVisible: false };
  const ctx = orbitCtx(state);
  Daydream.prototype.setupKeyboardOrbit.call(ctx);

  ctx.handlers.focus();
  state.focusVisible = true; // any keydown promotes :focus-visible

  let defaultPrevented = false;
  ctx.handlers.keydown({
    key: 'ArrowLeft', preventDefault: () => { defaultPrevented = true; },
  });

  assert.equal(ctx.classes.has('keyboard-focus'), false);
  assert.equal(defaultPrevented, false, 'arrow key was stolen from the frame step');
});

function keyboardOrbitRig() {
  const state = { focusVisible: true };
  const ctx = orbitCtx(state);
  ctx.camera = new THREE.PerspectiveCamera();
  ctx.camera.position.set(0, 0, 100);
  ctx.controls = {
    target: new THREE.Vector3(),
    minPolarAngle: 0,
    maxPolarAngle: Math.PI,
    minDistance: 1,
    maxDistance: 1000,
    update: () => {},
  };
  Daydream.prototype.setupKeyboardOrbit.call(ctx);

  ctx.handlers.focus();

  const keydown = (key, shiftKey = false) => {
    let prevented = false;
    let stopped = false;
    ctx.handlers.keydown({ key, shiftKey,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; },
    });
    return { prevented, stopped };
  };
  const spherical = () => new THREE.Spherical().setFromVector3(
    ctx.camera.position.clone().sub(ctx.controls.target));

  return {ctx, keydown, spherical};
}

test('a keyboard-focused canvas rings until blur', () => {
  const {ctx} = keyboardOrbitRig();
  assert.equal(ctx.classes.has('keyboard-focus'), true);
  ctx.handlers.blur();
  assert.equal(ctx.classes.has('keyboard-focus'), false);
});

test('horizontal arrow keys orbit and request a repaint', () => {
  const {ctx, keydown} = keyboardOrbitRig();
  assert.deepEqual(keydown('ArrowLeft'), { prevented: true, stopped: true });
  assert.ok(Math.abs(ctx.camera.position.x) > 1e-6, 'arrow key did not orbit');
  assert.equal(ctx.needsRender, true);
});

test('the workbench canvas reserves plain horizontal arrows for preset transport', () => {
  const {ctx, keydown} = keyboardOrbitRig();
  ctx.presetArrowKeys = true;
  const before = ctx.camera.position.clone();
  assert.deepEqual(keydown('ArrowLeft'), {prevented: false, stopped: false});
  assert.deepEqual(keydown('ArrowRight'), {prevented: false, stopped: false});
  assert.deepEqual(ctx.camera.position, before);
  assert.deepEqual(keydown('ArrowRight', true), {prevented: true, stopped: true});
  assert.ok(ctx.camera.position.x > before.x);
});

test('keyboard orbit preserves the radius about a panned target and faces it', () => {
  const {ctx, keydown, spherical} = keyboardOrbitRig();
  const target = ctx.controls.target.set(12, -7, 9);
  const before = spherical();
  keydown('ArrowLeft');

  assert.ok(spherical().theta < before.theta);
  assert.ok(Math.abs(spherical().radius - before.radius) < 1e-9);
  const forward = ctx.camera.getWorldDirection(new THREE.Vector3());
  assert.ok(forward.distanceTo(target.clone().sub(ctx.camera.position).normalize()) < 1e-6);
});

test('a paused right arrow stays free for frame stepping and left still orbits', () => {
  const {ctx, keydown} = keyboardOrbitRig();
  ctx.paused = true;
  const beforeStep = ctx.camera.position.clone();
  assert.deepEqual(keydown('ArrowRight'), { prevented: false, stopped: false });
  assert.deepEqual(ctx.camera.position, beforeStep);
  assert.deepEqual(keydown('ArrowLeft'), { prevented: true, stopped: true });
  assert.ok(ctx.camera.position.x < beforeStep.x);
});

test('shifted horizontal arrows orbit while paused', () => {
  const {ctx, keydown} = keyboardOrbitRig();
  ctx.paused = true;
  const beforeStep = ctx.camera.position.clone();
  assert.deepEqual(keydown('ArrowRight', true), { prevented: true, stopped: true });
  assert.ok(ctx.camera.position.x > beforeStep.x);
});

test('vertical arrow keys move the orbit polar angle', () => {
  const {keydown, spherical} = keyboardOrbitRig();
  const beforeUp = spherical();
  assert.deepEqual(keydown('ArrowUp'), { prevented: true, stopped: true });
  assert.ok(spherical().phi < beforeUp.phi);

  const beforeDown = spherical();
  assert.deepEqual(keydown('ArrowDown'), { prevented: true, stopped: true });
  assert.ok(spherical().phi > beforeDown.phi);
});

test('plus and minus variants dolly the orbit', () => {
  const {keydown, spherical} = keyboardOrbitRig();
  const beforeIn = spherical();
  assert.deepEqual(keydown('+'), { prevented: true, stopped: true });
  assert.ok(spherical().radius < beforeIn.radius);

  const beforeOut = spherical();
  assert.deepEqual(keydown('-'), { prevented: true, stopped: true });
  assert.ok(spherical().radius > beforeOut.radius);

  const beforeEqual = spherical().radius;
  assert.deepEqual(keydown('='), { prevented: true, stopped: true });
  assert.ok(spherical().radius < beforeEqual);

  const beforeUnderscore = spherical().radius;
  assert.deepEqual(keydown('_'), { prevented: true, stopped: true });
  assert.ok(spherical().radius > beforeUnderscore);
});

test('keyboard orbit respects polar and distance clamps', () => {
  const {ctx, keydown, spherical} = keyboardOrbitRig();
  ctx.controls.minPolarAngle = 0.2;
  ctx.controls.maxPolarAngle = 0.4;
  ctx.controls.minDistance = 2;
  ctx.controls.maxDistance = 3;
  for (const [key, radius, phi, expectedRadius, expectedPhi] of [
    ['ArrowUp', 2.5, 0.2, 2.5, 0.2],
    ['ArrowDown', 2.5, 0.4, 2.5, 0.4],
    ['+', 2, 0.3, 2, 0.3],
    ['-', 3, 0.3, 3, 0.3],
  ]) {
    ctx.camera.position.setFromSpherical(new THREE.Spherical(radius, phi, 0));
    assert.deepEqual(keydown(key), {prevented: true, stopped: true});
    assert.ok(Math.abs(spherical().radius - expectedRadius) < 1e-12);
    assert.ok(Math.abs(spherical().phi - expectedPhi) < 1e-12);
  }
});

test('keyboard orbit leaves browser chords and unowned keys untouched', () => {
  const {ctx} = keyboardOrbitRig();
  const position = ctx.camera.position.clone();
  for (const event of [{ key: ' ' }, { key: 'ArrowLeft', ctrlKey: true },
    { key: 'ArrowLeft', altKey: true }, {key: 'ArrowLeft', metaKey: true}]) {
    ctx.handlers.keydown({ ...event,
      preventDefault: () => assert.fail('unowned key prevented'),
      stopPropagation: () => assert.fail('unowned key stopped'),
    });
    assert.deepEqual(ctx.camera.position, position);
  }
});

test('orbiting after a pan at minimum zoom keeps the nearest cap beyond the near plane', () => {
  const {ctx, keydown} = keyboardOrbitRig();
  ctx.DOT_SIZE = 0.25;
  Daydream.prototype.updateOrbitLimits.call(ctx);
  ctx.controls.target.set(6, 0, 0);
  ctx.camera.position.set(6, 0, ctx.controls.minDistance);
  for (let i = 0; i < Math.round(Math.PI / 2 / Daydream.KEY_ORBIT_STEP); i++) keydown('ArrowLeft');

  const forward = ctx.camera.getWorldDirection(new THREE.Vector3());
  const centerDepth = -ctx.camera.position.dot(forward);
  assert.ok(centerDepth - Daydream.SPHERE_RADIUS - ctx.DOT_SIZE > Daydream.CAMERA_NEAR);
});

test('orbiting at the pan limit and maximum zoom-out keeps the farthest cap inside the far plane', () => {
  for (const size of [0.25, 2, 5]) {
    const {ctx, keydown, spherical} = keyboardOrbitRig();
    ctx.controls = new OrbitControls(ctx.camera);
    ctx.DOT_SIZE = size;
    Daydream.prototype.updateOrbitLimits.call(ctx);
    ctx.controls.target.set(1e4, 0, 0);
    ctx.camera.position.set(1e4, 0, ctx.controls.maxDistance);
    for (let i = 0; i < Math.round(Math.PI / 2 / Daydream.KEY_ORBIT_STEP); i++) keydown('ArrowRight');

    assert.ok(Math.abs(spherical().radius - ctx.controls.maxDistance) < 1e-6);
    const forward = ctx.camera.getWorldDirection(new THREE.Vector3());
    const centerDepth = -ctx.camera.position.dot(forward);
    assert.ok(centerDepth > ctx.controls.maxDistance, 'the sphere lies beyond the target');
    assert.ok(centerDepth + Daydream.SPHERE_RADIUS + size < Daydream.CAMERA_FAR);
  }
});

test('centered orbit bounds keep cap tops strictly inside both clipping planes at every dot size', () => {
  let updates = 0;
  const ctx = {controls: {update() { updates++; }}};
  for (const size of [0.25, 2, 5]) {
    ctx.DOT_SIZE = size;
    Daydream.prototype.updateOrbitLimits.call(ctx);
    const capRadius = Daydream.SPHERE_RADIUS + size;
    assert.ok(ctx.controls.minDistance - capRadius > Daydream.CAMERA_NEAR);
    assert.ok(ctx.controls.maxDistance + capRadius < Daydream.CAMERA_FAR);
    assert.ok(ctx.controls.minDistance < Daydream.CAMERA_Z);
    assert.ok(ctx.controls.maxDistance > Daydream.CAMERA_Z);
  }
  assert.equal(updates, 3, 'a resolution change reclamps the live orbit');
});

// ---------------------------------------------------------------------------
// precomputeMatrices / updateResolution
// ---------------------------------------------------------------------------

/** Minimal `this` for precomputeMatrices: a grid and a mesh recording its matrices.
 * @param {number} w - Grid width in pixels.
 * @param {number} h - Grid height in pixels.
 * @returns {Object} Context object for prototype.call, carrying the matrix log.
 */
function matricesCtx(w, h) {
  // Backed like the real attribute, the one destination the composed layout
  // is copied into.
  const instanceMatrix = fakeMatrixAttribute(new Float32Array(w * h * 16));
  return {
    W: w,
    H: h,
    DISPLAY_NORTH_PHI: 0,
    DISPLAY_SOUTH_PHI: Math.PI,
    pixels: null,
    matrixCache: new Map(),
    dotMesh: {
      count: w * h,
      instanceColor: null,
      instanceMatrix,
    },
  };
}

/** One instance's matrix, read back out of the attribute the driver filled.
 * @param {Object} ctx - Context from matricesCtx() after the call.
 * @param {number} i - Instance index.
 * @returns {THREE.Matrix4} The composed matrix.
 */
const matrixAt = (ctx, i) =>
  new THREE.Matrix4().fromArray(ctx.dotMesh.instanceMatrix.array, i * 16);

/** Instance position for pixel index `i`.
 * @param {Object} ctx - Context from matricesCtx() after the call.
 * @param {number} i - Instance index.
 * @returns {THREE.Vector3} The dot centre.
 */
const dotAt = (ctx, i) =>
  new THREE.Vector3().setFromMatrixPosition(matrixAt(ctx, i));

test('precomputeMatrices places one dot per pixel on the sphere surface', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);

  assert.equal(ctx.dotMesh.instanceMatrix.array.length, 8 * 5 * 16);
  for (let i = 0; i < 8 * 5; i++) {
    assert.ok(Math.abs(dotAt(ctx, i).length() - Daydream.SPHERE_RADIUS) < 1e-4,
      `instance ${i} left the sphere surface`);
  }
});

/**
 * Reference world position of a pixel's dot, written out independently of
 * geometry.js: polar angle π*y/(H-1) from +Y, azimuth from +X toward +Z, on the
 * sphere the camera frames.
 * @param {number} x - Pixel column index in [0, w).
 * @param {number} y - Pixel row index in [0, h).
 * @param {number} w - Grid width in pixels.
 * @param {number} h - Grid height in pixels.
 * @returns {THREE.Vector3} Where that pixel's dot belongs in the scene.
 */
function dotPosition(x, y, w, h) {
  const phi = (y * Math.PI) / (h - 1);
  const theta = (x * 2 * Math.PI) / w;
  return new THREE.Vector3(
    Math.sin(phi) * Math.cos(theta),
    Math.cos(phi),
    Math.sin(phi) * Math.sin(theta),
  ).multiplyScalar(Daydream.SPHERE_RADIUS);
}

/**
 * Every instance carries the engine's own pixel, in the engine's frame; only
 * the position separates a mirrored azimuth or a transposed index.
 */
test('precomputeMatrices puts each instance on the pixel its index names', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);

  for (let i = 0; i < 8 * 5; i++) {
    const x = i % 8;
    const y = Math.floor(i / 8);
    const want = dotPosition(x, y, 8, 5);
    assert.ok(dotAt(ctx, i).distanceTo(want) < 1e-4,
      `instance ${i} is pixel (${x},${y}) at ${want.toArray()}, drawn at ${dotAt(ctx, i).toArray()}`);
  }
});

test('precomputeMatrices faces dots outward and aligns column fill with latitude', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);

  for (let i = 0; i < ctx.W * ctx.H; i++) {
    const e = matrixAt(ctx, i).elements;
    const p = dotAt(ctx, i).normalize();
    const forward = new THREE.Vector3(e[8], e[9], e[10]).normalize();
    assert.ok(forward.dot(p) > 1 - 1e-6,
      `instance ${i} faces into the sphere`);
    const y = Math.floor(i / ctx.W);
    if (y === 0 || y === ctx.H - 1) continue;
    const tangent = new THREE.Vector3(-p.z, 0, p.x).normalize();
    const localX = new THREE.Vector3(e[0], e[1], e[2]).normalize();
    assert.ok(Math.abs(tangent.dot(localX)) > 1 - 1e-6,
      `instance ${i} extends off its latitude`);
  }
});

test('precomputeMatrices lays rows out north to south and columns apart', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);

  for (let y = 1; y < 5; y++) {
    assert.ok(dotAt(ctx, y * 8).y < dotAt(ctx, (y - 1) * 8).y,
      `row ${y} did not descend`);
  }
  const seen = new Set();
  for (let x = 0; x < 8; x++) {
    const p = dotAt(ctx, 8 + x);
    seen.add(`${p.x.toFixed(5)},${p.z.toFixed(5)}`);
  }
  assert.equal(seen.size, 8, 'columns of one row shared a position');
});

test('precomputeMatrices allocates a zeroed color buffer the driver aliases', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);

  const attribute = ctx.dotMesh.instanceColor;
  assert.equal(attribute.itemSize, 3);
  assert.equal(attribute.array.length, 8 * 5 * 3);
  assert.ok(attribute.array.every((v) => v === 0));
  assert.equal(ctx.pixels, attribute.array, 'driver.pixels does not alias the buffer');
});

/**
 * The engine writes 16-bit linear channels straight into this buffer; the
 * attribute's normalized flag scales them to the shader's [0,1].
 */
test('the color buffer uploads as normalized Uint16, so full scale reads as 1', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);
  const attribute = ctx.dotMesh.instanceColor;

  assert.equal(attribute.array.constructor.name, 'Uint16Array',
    'the attribute must alias the engine buffer, which is 16-bit linear');
  assert.equal(attribute.normalized, true,
    'without the flag the shader reads 0..65535 instead of 0..1');

  const lit = 5;
  attribute.array.set([65535, 0, 32768], lit * 3);
  assert.equal(attribute.getX(lit), 1, 'full scale is white, not 65535');
  assert.equal(attribute.getY(lit), 0);
  assert.ok(Math.abs(attribute.getZ(lit) - 32768 / 65535) < 1e-9);
});

/**
 * The engine's buffer replaces the JS-owned one on every heap growth and
 * resolution change. The flag lives on the attribute, not on the array, so the
 * re-pointed view must read back on the same scale.
 */
test('a re-pointed engine view keeps the normalized read-back', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);
  const view = new Uint16Array(8 * 5 * 3);
  view.set([65535, 32768, 0], 2 * 3);

  repointDisplayAliases(ctx, view);

  assert.equal(ctx.pixels, view);
  assert.equal(ctx.dotMesh.instanceColor.array, view);
  assert.equal(ctx.dotMesh.instanceColor.getX(2), 1);
  assert.ok(Math.abs(ctx.dotMesh.instanceColor.getY(2) - 32768 / 65535) < 1e-9);
});

test('precomputeMatrices flags both instance attributes for upload', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);

  assert.equal(ctx.dotMesh.instanceMatrix.version, 1);
  assert.equal(ctx.dotMesh.instanceColor.version, 1);
});

test('precomputeMatrices reuses a grid it has already composed', () => {
  const first = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(first);

  const again = matricesCtx(8, 5);
  again.matrixCache = first.matrixCache;
  Daydream.prototype.precomputeMatrices.call(again);

  assert.equal(first.matrixCache.size, 1, 'one entry per grid');
  // The attribute array is what the cache stores and the GPU reads, so the
  // replay is exact or it is not a replay.
  assert.deepEqual(again.dotMesh.instanceMatrix.array,
    first.dotMesh.instanceMatrix.array, 'the replayed grid is not bit-identical');
  // A layout no composition produces: a hit copies it through untouched.
  const marked = matricesCtx(8, 5);
  marked.matrixCache = new Map([[[...first.matrixCache.keys()][0],
    new Float32Array(8 * 5 * 16).fill(7)]]);
  Daydream.prototype.precomputeMatrices.call(marked);
  assert.ok(marked.dotMesh.instanceMatrix.array.every((v) => v === 7),
    'the replay composed matrices the cache already holds in the target layout');

  const wider = matricesCtx(9, 5);
  wider.matrixCache = first.matrixCache;
  Daydream.prototype.precomputeMatrices.call(wider);
  assert.equal(first.matrixCache.size, 2, 'another grid composes its own entry');
  // Row 0 is the north pole, where every column shares a position; row 1 is the
  // first that separates the two column counts.
  assert.notDeepEqual(matrixAt(wider, 9).elements, matrixAt(first, 9).elements,
    'the wider grid took the cached grid\'s matrices');
});

test('updateResolution rebuilds the mesh and buffer at the new grid', () => {
  const log = [];
  const ctx = setupCtx(fakeMesh(log), log);
  ctx.DISPLAY_NORTH_PHI = 0;
  ctx.DISPLAY_SOUTH_PHI = Math.PI;
  ctx.setupDots = Daydream.prototype.setupDots;
  ctx.precomputeMatrices = Daydream.prototype.precomputeMatrices;
  ctx.invalidate = Daydream.prototype.invalidate;
  ctx.updateOrbitLimits = Daydream.prototype.updateOrbitLimits;
  ctx.controls = {update() {}};

  Daydream.prototype.updateResolution.call(ctx, 12, 6, 5);

  assert.equal(ctx.W, 12);
  assert.equal(ctx.H, 6);
  assert.equal(ctx.DOT_SIZE, 5);
  assert.ok(ctx.controls.minDistance - Daydream.SPHERE_RADIUS - 5 > Daydream.CAMERA_NEAR);
  assert.ok(ctx.controls.maxDistance + Daydream.SPHERE_RADIUS + 5 < Daydream.CAMERA_FAR);
  assert.equal(ctx.dotMesh.count, 12 * 6);
  assert.equal(ctx.dotMesh.geometry.parameters.radius, 5);
  assert.equal(ctx.pixels.length, 12 * 6 * 3);
  // The rebuilt buffer is black; without a repaint the pre-resize image sticks.
  assert.equal(ctx.needsRender, true);
});

test('changing latitude endpoints rebuilds cached LED placement', () => {
  const ctx = matricesCtx(8, 5);
  Daydream.prototype.precomputeMatrices.call(ctx);
  const pole = dotAt(ctx, 0).clone();
  ctx.DISPLAY_NORTH_PHI = 0.02 * Math.PI;
  ctx.DISPLAY_SOUTH_PHI = 0.98 * Math.PI;
  Daydream.prototype.precomputeMatrices.call(ctx);
  assert.equal(ctx.matrixCache.size, 2);
  assert.ok(dotAt(ctx, 0).distanceTo(pole) > 1);
  assert.ok(dotAt(ctx, 0).distanceTo(dotAt(ctx, 4)) > 3);
  assert.ok(dotAt(ctx, 32).distanceTo(dotAt(ctx, 36)) > 3);
});

test('cap slider changes bound the matrix cache and update live placement', () => {
  const ctx = matricesCtx(8, 5);
  ctx.precomputeMatrices = (...args) => Daydream.prototype.precomputeMatrices.call(ctx, ...args);
  ctx.precomputeMatrices();
  const colors = ctx.dotMesh.instanceColor;
  ctx.invalidate = () => { ctx.invalidated = true; };
  for (let cap = 1; cap < 100; cap++) {
    const matrixVersion = ctx.dotMesh.instanceMatrix.version;
    Daydream.prototype.setDisplayGeometry.call(ctx, {
      DISPLAY_NORTH_PHI: cap / 1000,
      DISPLAY_SOUTH_PHI: Math.PI - cap / 1000,
    });
    assert.ok(ctx.dotMesh.instanceMatrix.version > matrixVersion);
    assert.ok(ctx.matrixCache.size <= 1);
    assert.equal(ctx.dotMesh.instanceColor, colors);
  }
  assert.equal(ctx.invalidated, true);
  assert.ok(dotAt(ctx, 0).distanceTo(dotAt(ctx, 4)) > 3);
  ctx.dotMesh = null;
  Daydream.prototype.setDisplayGeometry.call(ctx, {
    DISPLAY_NORTH_PHI: 0, DISPLAY_SOUTH_PHI: Math.PI,
  });
  assert.equal(ctx.matrixCache.size, 0);
});

// ---------------------------------------------------------------------------
// updateCullUniforms
// ---------------------------------------------------------------------------

/** Minimal `this` for updateCullUniforms: a bound material's uniform block.
 * @returns {Object} Context object for prototype.call.
 */
function cullCtx() {
  return {
    W: 96,
    DOT_SIZE: Daydream.DEFAULT_DOT_SIZE,
    camera: { position: new THREE.Vector3(3, -4, 12) },
    cullBackSphere: false,
    noBlackColumns: false,
    cullUniforms: {
      uCameraPos: { value: new THREE.Vector3() },
      uCullThreshold: { value: NaN },
      uColumnFillArc: { value: NaN },
    },
  };
}

/** Stable serialization of a context: own keys in order, Vector3s flattened.
 * three.js objects defeat structuredClone, so compare projections instead.
 * @param {Object} ctx - Context object to project.
 * @returns {string} JSON serialization with Vector3 coordinates flattened.
 */
function cullCtxProjection(ctx) {
  return JSON.stringify(ctx, (key, value) =>
    value && value.isVector3 ? value.toArray() : value);
}

test('updateCullUniforms publishes the live camera position', () => {
  const ctx = cullCtx();
  Daydream.prototype.updateCullUniforms.call(ctx);

  assert.deepEqual(ctx.cullUniforms.uCameraPos.value.toArray(), [3, -4, 12]);
});

test('updateCullUniforms culls nothing until back-face culling is on', () => {
  const ctx = cullCtx();
  ctx.dotMaterial = { side: THREE.FrontSide };
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.equal(ctx.dotMaterial.side, THREE.DoubleSide);
  // The shader compares a normalized dot product, so nothing reaches below -1.
  assert.ok(ctx.cullUniforms.uCullThreshold.value < -1,
    'the far hemisphere was culled with the toggle off');

  ctx.cullBackSphere = true;
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.equal(ctx.dotMaterial.side, THREE.FrontSide);
  const threshold = ctx.cullUniforms.uCullThreshold.value;
  assert.ok(threshold > -1, 'culling kept the far hemisphere');
  assert.ok(threshold < 0, 'culling ate the visible hemisphere');
});

test('updateCullUniforms gap-fills columns for a persisting effect', () => {
  const ctx = cullCtx();
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.equal(ctx.cullUniforms.uColumnFillArc.value, 0, 'strobed dots were smeared');

  ctx.invalidate = () => {};
  Daydream.prototype.setStrobeColumns.call(ctx, false);
  assert.equal(ctx.noBlackColumns, true);
  Daydream.prototype.updateCullUniforms.call(ctx);
  const arc = ctx.cullUniforms.uColumnFillArc.value;
  assert.ok(arc > 0);

  assert.ok(arc > Math.PI * Daydream.SPHERE_RADIUS / ctx.W);
  // Twice the columns halve the overlapping column arc.
  ctx.W = 192;
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.ok(Math.abs(ctx.cullUniforms.uColumnFillArc.value - arc / 2) < 1e-9);
});

test('the view toggle overrides both persisting and strobed effect defaults', () => {
  const ctx = cullCtx();
  let invalidations = 0;
  ctx.invalidate = () => { invalidations += 1; };
  Daydream.prototype.setStrobeColumns.call(ctx, false);
  assert.equal(ctx.noBlackColumns, true);
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.ok(ctx.cullUniforms.uColumnFillArc.value > 0);

  ctx.noBlackColumns = false;
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.equal(ctx.cullUniforms.uColumnFillArc.value, 0);

  Daydream.prototype.setStrobeColumns.call(ctx, true);
  assert.equal(ctx.noBlackColumns, false);
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.equal(ctx.cullUniforms.uColumnFillArc.value, 0);
  ctx.noBlackColumns = true;
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.ok(ctx.cullUniforms.uColumnFillArc.value > 0);
  assert.equal(invalidations, 2);
});

test('updateCullUniforms is a no-op before setupDots builds the dot material', () => {
  const ctx = cullCtx();
  ctx.cullUniforms = null;
  const before = cullCtxProjection(ctx);
  Daydream.prototype.updateCullUniforms.call(ctx);
  assert.equal(cullCtxProjection(ctx), before,
    'the uncompiled-material path wrote to the context');
});

// ---------------------------------------------------------------------------
// refreshLabels
// ---------------------------------------------------------------------------

/** Minimal `this` for refreshLabels: a label pool recording what it was handed.
 * @param {THREE.Vector3} cameraPosition - Where the camera sits this frame.
 * @returns {Object} Context object for prototype.call, carrying `acquired`.
 */
function labelCtx(cameraPosition) {
  const acquired = [];
  return {
    acquired,
    labelAxes: true,
    camera: { position: cameraPosition },
    labelPool: {
      activeCount: 0,
      cleanups: 0,
      reset() { acquired.length = 0; },
      acquire(position, content) { acquired.push({ position, content }); },
      cleanup() { this.cleanups++; },
    },
  };
}

/** Label texts acquired this frame.
 * @param {Object} ctx - Context from labelCtx() after the call.
 * @returns {Array<string>} Acquired label contents.
 */
const labelTexts = (ctx) => ctx.acquired.map((a) => a.content);

test('refreshLabels acquires only the camera-facing axis ends', () => {
  const ctx = labelCtx(new THREE.Vector3(1, 1, 1).setLength(Daydream.CAMERA_Z));
  Daydream.prototype.refreshLabels.call(ctx);

  assert.deepEqual(labelTexts(ctx), ['X', 'Y', 'Z']);
  assert.equal(ctx.labelPool.cleanups, 1, 'surplus labels from last frame were left up');
});

test('refreshLabels keeps the visible set the same at any orbit distance', () => {
  const direction = new THREE.Vector3(0.2, 1, 0.4).normalize();

  const near = labelCtx(direction.clone().setLength(140));
  Daydream.prototype.refreshLabels.call(near);
  const far = labelCtx(direction.clone().setLength(900));
  Daydream.prototype.refreshLabels.call(far);

  assert.deepEqual(labelTexts(far), labelTexts(near));
  const visible = labelTexts(near);
  assert.ok(visible.includes('X'), 'the near X axis discriminates a fixed CAMERA_Z cutoff');
  assert.ok(visible.length > 0, 'no axis label was placed at all');
  assert.ok(visible.length < 6, 'every axis end was labelled, so nothing was culled');
});

test('refreshLabels hands the pool the unscaled axis direction', () => {
  const ctx = labelCtx(new THREE.Vector3(0, 0, Daydream.CAMERA_Z));
  Daydream.prototype.refreshLabels.call(ctx);

  assert.deepEqual(labelTexts(ctx), ['Z']);
  assert.equal(ctx.acquired[0].position, Daydream.Z_AXIS);
});

test('refreshLabels acquires nothing while the axes are hidden', () => {
  const ctx = labelCtx(new THREE.Vector3(1, 1, 1).setLength(Daydream.CAMERA_Z));
  ctx.labelAxes = false;
  Daydream.prototype.refreshLabels.call(ctx);

  assert.deepEqual(labelTexts(ctx), []);
  assert.equal(ctx.labelPool.cleanups, 1, 'labels from the previous frame were stranded');
});

test('refreshLabels culls an axis below the scaled facing cutoff at both orbit distances', () => {
  const direction = new THREE.Vector3(0.1, 1, 0.4).normalize();
  for (const distance of [140, 900]) {
    const ctx = labelCtx(direction.clone().setLength(distance));
    Daydream.prototype.refreshLabels.call(ctx);
    const visible = labelTexts(ctx);
    assert.ok(!visible.includes('X'), 'a raw ratio cutoff would expose X');
    assert.ok(visible.includes('Y'));
    assert.ok(visible.includes('Z'));
  }
});

// ---------------------------------------------------------------------------
// keydown (pause / single-step / presets)
// ---------------------------------------------------------------------------

/** Keydown event stand-in recording whether the default was prevented.
 * @param {string} key - The pressed key.
 * @returns {Object} Event with a `prevented` flag.
 */
function keyEvent(key) {
  return { key, prevented: false, preventDefault() { this.prevented = true; } };
}

test('space pauses and resumes, dropping any queued step on resume', () => {
  const ctx = { paused: false, stepFrames: 3 };

  const pause = keyEvent(' ');
  Daydream.prototype.keydown.call(ctx, pause);
  assert.equal(ctx.paused, true);
  // Space also scrolls the page on the mobile layout.
  assert.equal(pause.prevented, true);

  const repeated = { ...keyEvent(' '), repeat: true };
  Daydream.prototype.keydown.call(ctx, repeated);
  assert.equal(ctx.paused, true);
  assert.equal(repeated.prevented, true);

  Daydream.prototype.keydown.call(ctx, keyEvent(' '));
  assert.equal(ctx.paused, false);
  assert.equal(ctx.stepFrames, 0, 'a queued step survived the resume');
});

test('left and right arrows select presets while running', () => {
  const ctx = { paused: false, stepFrames: 0 };
  const moves = [];
  const movePreset = (delta) => {
    moves.push(delta);
    return true;
  };

  const previous = keyEvent('ArrowLeft');
  Daydream.prototype.keydown.call(ctx, previous, movePreset);
  const next = keyEvent('ArrowRight');
  Daydream.prototype.keydown.call(ctx, next, movePreset);

  assert.deepEqual(moves, [-1, 1]);
  assert.equal(ctx.stepFrames, 0);
  assert.equal(previous.prevented, true);
  assert.equal(next.prevented, true);
});

test('right-arrow queues single frames only while paused', () => {
  const ctx = { paused: true, stepFrames: 0 };
  const moves = [];
  const movePreset = (delta) => {
    moves.push(delta);
    return true;
  };

  const stepped = keyEvent('ArrowRight');
  Daydream.prototype.keydown.call(ctx, stepped, movePreset);
  Daydream.prototype.keydown.call(ctx, keyEvent('ArrowRight'), movePreset);
  assert.equal(ctx.stepFrames, 2, 'held steps did not queue');
  assert.equal(stepped.prevented, true);
  assert.deepEqual(moves, []);
});

test('a held right-arrow steps on without piling up steps the renderer has not drained', () => {
  const ctx = { paused: true, stepFrames: 0 };
  const repeat = () => {
    const event = { ...keyEvent('ArrowRight'), repeat: true };
    Daydream.prototype.keydown.call(ctx, event);
    assert.equal(event.prevented, true);
  };
  Daydream.prototype.keydown.call(ctx, keyEvent('ArrowRight'));
  const queued = ctx.stepFrames;
  repeat();
  assert.equal(ctx.stepFrames, queued, 'a repeat queued behind a pending step');
  ctx.stepFrames = 0;
  repeat();
  assert.equal(ctx.stepFrames, 1, 'a repeat after the drain did not step');
});

/**
 * Ctrl+Space and Cmd+Space are the OS input-method and Spotlight chords, and
 * Alt/Ctrl+Arrow are browser navigation: none of them is a playback shortcut.
 */
test('keydown leaves a modifier chord to the browser and the OS', () => {
  const moves = [];
  const movePreset = (delta) => { moves.push(delta); return true; };

  for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
    const ctxRunning = { paused: false, stepFrames: 0 };
    const chord = { ...keyEvent(' '), [modifier]: true };
    Daydream.prototype.keydown.call(ctxRunning, chord, movePreset);
    assert.equal(ctxRunning.paused, false, `${modifier}+Space toggled pause`);
    assert.equal(chord.prevented, false, `${modifier}+Space was swallowed`);

    const ctxPaused = { paused: true, stepFrames: 0 };
    const step = { ...keyEvent('ArrowRight'), [modifier]: true };
    Daydream.prototype.keydown.call(ctxPaused, step, movePreset);
    assert.equal(ctxPaused.stepFrames, 0, `${modifier}+ArrowRight queued a frame step`);
    assert.equal(step.prevented, false, `${modifier}+ArrowRight was swallowed`);
  }
  assert.deepEqual(moves, [], 'a chord reached the preset walk');
});

test('paused left arrow leaves preset navigation untouched', () => {
  const ctx = { paused: true, stepFrames: 0 };
  const other = keyEvent('ArrowLeft');
  const moves = [];
  Daydream.prototype.keydown.call(ctx, other, (direction) => moves.push(direction));
  assert.deepEqual(moves, []);

  assert.equal(ctx.paused, true);
  assert.equal(ctx.stepFrames, 0);
  assert.equal(other.prevented, false);
});

test('an unavailable preset leaves the running arrow key unclaimed', () => {
  const ctx = { paused: false, stepFrames: 0 };
  const arrow = keyEvent('ArrowLeft');

  Daydream.prototype.keydown.call(ctx, arrow, () => false);

  assert.equal(arrow.prevented, false);
});

test('stepOnce always queues at least one frame', () => {
  let invalidations = 0;
  const ctx = { paused: true, stepFrames: 0, invalidate() { invalidations += 1; } };
  Daydream.prototype.stepOnce.call(ctx);
  assert.equal(ctx.stepFrames, 1);
  Daydream.prototype.stepOnce.call(ctx);
  assert.equal(ctx.stepFrames, 1);
  ctx.stepFrames = 3;
  Daydream.prototype.stepOnce.call(ctx);
  assert.equal(ctx.stepFrames, 3);
  assert.equal(invalidations, 3);
});

// ---------------------------------------------------------------------------
// source-read checks
// ---------------------------------------------------------------------------

// The constructor needs a WebGL context, so its wiring and the class's field
// roster are read out of the source.
const DRIVER_SOURCE = readFileSync(new URL('../src/renderer/driver.js', import.meta.url), 'utf8');

test('driver collaborators have no runtime dependency on the driver facade', () => {
  const facade = new URL('../src/renderer/driver.js', import.meta.url);
  const collaborators = staticSpecifiers(DRIVER_SOURCE).filter((specifier) => /^\.\/driver_\w+\.js$/u.test(specifier));
  assert.ok(collaborators.length > 0);
  for (const file of collaborators) {
    const url = new URL(file, facade);
    const source = readFileSync(url, 'utf8');
    assert.equal(staticSpecifiers(source).some((specifier) => new URL(specifier, url).href === facade.href),
      false, `${file} imports the driver facade at runtime`);
  }
});

/**
 * The driver reads no globals of its own, so every collaborator that defaults
 * its document to the global is handed the driver's.
 */
test('the driver hands its own document to every collaborator that defaults to the global', () => {
  // Every class the driver could build whose constructor takes an optional doc,
  // derived from its own module.
  const imports = [...DRIVER_SOURCE.matchAll(/^import \{([^}]*)\} from ['"](\.{1,2}\/[^'"]+)['"]/gmu)];
  assert.ok(imports.length > 0, 'the relative named import scan stopped matching');
  const modules = imports
    .flatMap(([, names, path]) => {
      const source = readFileSync(new URL(path, new URL('../src/renderer/driver.js', import.meta.url)), 'utf8');
      return names.split(',').map((n) => n.trim())
        .filter((name) => new RegExp(`class ${name}\\b[\\s\\S]*?constructor\\([^)]*doc = globalThis\\.document`)
          .test(source));
    });
  // Classes the driver module declares itself carry the same hazard.
  const local = [...DRIVER_SOURCE.matchAll(
    /export class (\w+)(?:(?!export class)[\s\S])*?constructor\([^)]*doc = globalThis\.document/gu)]
    .map(([, name]) => name).filter((name) => name !== 'Daydream');
  assert.ok(modules.includes('LabelPool'),
    'the doc-defaulting collaborator pattern missed LabelPool');
  const collaborators = [...modules, ...local];

  for (const name of collaborators) {
    const calls = [...DRIVER_SOURCE.matchAll(new RegExp(`new ${name}\\(([^)]*)\\)`, 'gu'))];
    assert.ok(calls.length > 0, `driver.js no longer builds a ${name}`);
    for (const [call, args] of calls) {
      assert.match(args, /\bthis\.doc\b/u,
        `${call} takes the global document, not the one start() threaded in`);
    }
  }
  assert.match(DRIVER_SOURCE, /\bnew CSS2DRenderer\(\{\s*element:\s*this\.doc\.createElement\(['"]div['"]\)/u);
});

const DRIVER_FIELDS = daydreamFields();

// Keys a context carries that are not driver state: the sinks a test reads its
// assertions out of.
const CONTEXT_SINKS = new Set(['sized', 'handlers', 'classes', 'acquired', 'invalidated']);

/** Context keys that are neither driver state, a stand-in for a prototype
 *  method, nor a declared test sink.
 * @param {Object} ctx - Context object from a context factory.
 * @returns {Array<string>} Unpinned key names, sorted.
 */
function unpinnedContextFields(ctx) {
  return Object.keys(ctx)
    .filter((key) => !DRIVER_FIELDS.has(key)
      && !CONTEXT_SINKS.has(key)
      && typeof Daydream.prototype[key] !== 'function')
    .sort();
}

test('every hand-built context stands in only for state the driver has', () => {
  const contexts = {
    mainCtx: mainCtx([]),
    sizeCtx: sizeCtx(1200, 800),
    setupCtx: setupCtx(fakeMesh([]), []),
    disposeCtx: disposeCtx(fakeMesh([]), []),
    stepCtx: stepCtx(new Uint16Array(3)),
    renderCtx: renderCtx(new Uint16Array(3), []),
    pipCtx: pipCtx([]),
    contextLossCtx: contextLossCtx(),
    orbitCtx: orbitCtx({ focusVisible: false }),
    matricesCtx: matricesCtx(4, 2),
    cullCtx: cullCtx(),
    labelCtx: labelCtx(new THREE.Vector3(0, 0, 1)),
  };

  for (const [name, ctx] of Object.entries(contexts)) {
    assert.deepEqual(unpinnedContextFields(ctx), [],
      `${name} carries fields the Daydream class never assigns`);
  }
});

test('ad-hoc contexts use fields assigned by the driver', () => {
  const source = readFileSync(new URL(import.meta.url), 'utf8');
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  let checked = 0;
  const checkProperties = (properties) => {
    checked += 1;
    const fields = Object.fromEntries(properties
      .filter((property) => property.type === 'Property')
      .map((property) => [property.key.name ?? property.key.value, null]));
    assert.deepEqual(unpinnedContextFields(fields), []);
  };
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && /^ctx/.test(node.id.name)
        && node.init?.type === 'ObjectExpression') {
      checkProperties(node.init.properties);
    }
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression'
        && !node.callee.computed && node.callee.object.name === 'Object'
        && node.callee.property.name === 'assign'
        && node.arguments[0]?.type === 'Identifier' && /^ctx/.test(node.arguments[0].name)) {
      for (const argument of node.arguments.slice(1)) {
        if (argument.type === 'ObjectExpression') checkProperties(argument.properties);
      }
    }
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && !node.left.computed) {
      const receiver = node.left.object;
      if ((receiver.type === 'Identifier' && /^ctx/.test(receiver.name))
          || (receiver.type === 'MemberExpression' && !receiver.computed && receiver.property.name === 'ctx')) {
        checked += 1;
        assert.deepEqual(unpinnedContextFields({ [node.left.property.name]: null }), []);
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  };
  visit(tree);
  assert.ok(checked > 0);
});
