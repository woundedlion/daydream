/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {PresentationClock} from './presentation_clock.js';
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { DISPLAY_SPHERE_RADIUS, sphereDotMatrices } from "./geometry.js";
import { isViewLive } from "./pixel_view.js";
import { FPS } from "./frame_constants.js";
import { LabelPool } from "./label_pool.js";
import {ensurePovSweep, updatePovSweep, sweepFraction,
  resetPovNow, resetPovOnNextFrame, setStrobeColumns} from './driver_pov.js';
import { setupContextLossHandling } from "./driver_context.js";
import { setupKeyboardOrbit, createViewReset, keydown } from "./driver_input.js";
import { refreshLabels } from "./driver_labels.js";
import { renderMainView, renderPip, renderDisplayViews } from "./driver_views.js";
import { updateStats } from "./driver_capture.js";
import { setupDots } from "./driver_dots.js";
import { MOBILE_BREAKPOINT_PX, capPixelRatio } from "../shared/layout.js";

/** @typedef {Omit<THREE.InstancedBufferAttribute, 'array'> & {array: Uint16Array|null}} RgbAttribute */
/** @typedef {Omit<THREE.InstancedMesh, 'instanceColor'> & {instanceColor: RgbAttribute|null}} RgbMesh */
/** @typedef {import('../../generated/holosphere_wasm.js').ArenaMetrics} ArenaMetrics */


/**
 * Browser-side simulator: drives the three.js scene that renders the LED
 * sphere as instanced dots, on a fixed-timestep sim clock with on-demand
 * repainting. Holds all rendering config (camera, resolution, axes, PiP) and
 * the pixel color buffer alias.
 */
export class Daydream {
  /** @type {boolean} */
  contextLost = false;
  /** @type {HTMLElement|null} */
  contextLostDetail = null;
  /** @type {HTMLElement|null} */
  contextLostOverlay = null;
  /** @type {(event: Event) => void} */
  onContextLost = () => {};
  /** @type {() => void} */
  onContextRestored = () => {};
  /** @type {() => void} */
  onCanvasFocus = () => {};
  /** @type {() => void} */
  onCanvasBlur = () => {};
  /** @type {(event: KeyboardEvent) => void} */
  onCanvasKeyDown = () => {};
  /** @type {ReturnType<typeof createViewReset>|null} */
  viewReset = null;
  /** Last POV display version submitted to the color attribute. */
  povColorVersion = -1;
  /** @type {{uCameraPos: {value: THREE.Vector3}, uCullThreshold: {value: number}, uColumnFillArc: {value: number}}|null} */
  cullUniforms = null;
  /** @type {THREE.MeshBasicMaterial|null} */
  dotMaterial = null;
  static SCENE_ANTIALIAS = true;
  static SCENE_ALPHA = true;
  static SCENE_BACKGROUND_COLOR = 0x000000;

  static CAMERA_FOV = 20;
  static CAMERA_NEAR = 1;
  static CAMERA_FAR = 1300;
  static MIN_ORBIT_CLEARANCE = 100;
  static MAX_PAN_RADIUS = 300;
  static CAMERA_X = 0;
  static CAMERA_Y = 0;
  static CAMERA_Z = 220;

  // Keyboard orbit: radians of rotation per arrow press, dolly factor per +/-.
  static KEY_ORBIT_STEP = Math.PI / 36;
  static KEY_ZOOM_STEP = 1.1;
  static VIEW_RESET_MS = 250;

  static SPHERE_RADIUS = DISPLAY_SPHERE_RADIUS;
  static COLUMN_FILL_OVERLAP = 1.15;
  // Rescaled by the live camera distance at use.
  static LABEL_VISIBILITY_FRAMING_RATIO = Daydream.SPHERE_RADIUS / Daydream.CAMERA_Z;
  static DEFAULT_H = 20;
  static DEFAULT_W = 96;
  static FPS = FPS;
  // Bounds the post-stall frame backlog (clock consumes one interval per frame).
  static MAX_FRAME_BACKLOG_SECONDS = 0.25;
  static DEFAULT_DOT_SIZE = 2;

  static X_AXIS = new THREE.Vector3(1, 0, 0);
  static Y_AXIS = new THREE.Vector3(0, 1, 0);
  static Z_AXIS = new THREE.Vector3(0, 0, 1);
  static NEG_X_AXIS = new THREE.Vector3(-1, 0, 0);
  static NEG_Y_AXIS = new THREE.Vector3(0, -1, 0);
  static NEG_Z_AXIS = new THREE.Vector3(0, 0, -1);

  /** Floating labels drawn at the axis poles while labelAxes is on. */
  static AXIS_LABELS = [
    { position: Daydream.X_AXIS, content: "X" },
    { position: Daydream.Y_AXIS, content: "Y" },
    { position: Daydream.Z_AXIS, content: "Z" },
    { position: Daydream.NEG_X_AXIS, content: "-X" },
    { position: Daydream.NEG_Y_AXIS, content: "-Y" },
    { position: Daydream.NEG_Z_AXIS, content: "-Z" },
  ];

  /**
   * Build the renderer, cameras, controls, scene, and axis lines, and wire up
   * resize/camera-change observers. Starts unpaused with no dot mesh.
   * Call updateResolution() before driving render().
   * @param {Object} [dependencies] - Page seams, the same set start() threads
   *   through the rest of the app; a driver reads no globals of its own.
   * @param {Document} [dependencies.doc] - Document the canvas and overlays live in.
   * @param {Window & typeof globalThis} [dependencies.win] - Window the pixel
   *   ratio, the reload, the resize observer and the frame timer are read off.
   * @param {Navigator} [dependencies.nav] - Navigator carrying the webdriver flag.
   * @param {HTMLCanvasElement|null} [dependencies.canvas] - Canvas for a multi-view page.
   * @param {boolean} [dependencies.pipOnRight] - Anchor the PiP at the bottom right.
   * @param {boolean} [dependencies.presetArrowKeys] - Reserve plain horizontal arrows for running preset transport.
   * @param {Pick<import('../ui/global_stats_view.js').GlobalStatsView, 'update'|'clear'>|null} [dependencies.statsView] - Optional frame metrics view.
   */
  constructor({
    doc = globalThis.document,
    win = /** @type {Window & typeof globalThis} */ (globalThis),
    nav = globalThis.navigator,
    statsView = null,
    canvas = /** @type {HTMLCanvasElement|null} */ (doc.querySelector('#canvas')),
    pipOnRight = false,
    presetArrowKeys = false,
  } = {}) {
    THREE.ColorManagement.enabled = true;

    this.doc = doc;
    this.win = win;
    this.nav = nav;
    this.pipOnRight = pipOnRight;
    this.presetArrowKeys = presetArrowKeys;

    this.W = Daydream.DEFAULT_W;
    this.H = Daydream.DEFAULT_H;
    this.DISPLAY_NORTH_PHI = 0;
    this.DISPLAY_SOUTH_PHI = Math.PI;
    this.DOT_SIZE = Daydream.DEFAULT_DOT_SIZE;
    // Null until precomputeMatrices allocates a zeroed RGB16 placeholder;
    // the engine host then supplies the WASM view.
    /** @type {Uint16Array|null} */
    this.pixels = null;
    // Composed instance matrices per grid, keyed by resolution and latitude endpoints.
    /** @type {Map<string, Float32Array>} */
    this.matrixCache = new Map();

    const canvasParent = canvas?.parentElement;
    if (!canvas || !canvasParent) {
      throw new Error(canvas
        ? "Daydream: #canvas has no parent element to mount the renderer into"
        : "Daydream: #canvas element not found in the document");
    }

    this.canvas = canvas;
    this.canvasParent = canvasParent;

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: Daydream.SCENE_ANTIALIAS,
      alpha: Daydream.SCENE_ALPHA,
    });

    // Cap at CSS resolution.
    this.renderer.setPixelRatio(capPixelRatio(this.win.devicePixelRatio));

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.setupContextLossHandling();

    this.labelRenderer = new CSS2DRenderer({ element: this.doc.createElement("div") });
    this.labelRenderer.domElement.className = "labelLayer";
    this.canvasParent.appendChild(this.labelRenderer.domElement);

    this.camera = new THREE.PerspectiveCamera(
      Daydream.CAMERA_FOV,
      initialAspect(this.canvas),
      Daydream.CAMERA_NEAR,
      Daydream.CAMERA_FAR
    );

    this.pipCamera = this.camera.clone();

    // The initial orbit needs a nonzero offset from the controls target.
    this.camera.position.set(
      Daydream.CAMERA_X,
      Daydream.CAMERA_Y,
      Daydream.CAMERA_Z
    );

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.updateOrbitLimits();

    // On-demand rendering: a camera 'change' marks the frame dirty so an idle
    // scene does no GPU work. Starts dirty so the first frame always paints.
    this.needsRender = true;
    this.controls.addEventListener('change', () => { this.needsRender = true; });

    this.setupKeyboardOrbit();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(Daydream.SCENE_BACKGROUND_COLOR);
    this.paused = false;
    this.stepFrames = 0;
    // The capture sink exposes captureFrame(), abort(message), isRecording,
    // and captureSession for identifying the active session. Null disables capture.
    // The isRecording flag also suppresses the PiP corner.
    /** @type {import('../recording/recorder.js').VideoRecorder|null} */
    this.recorder = null;
    // Captures owed by advanced ticks whose repaint a detached view held.
    this.heldCaptures = 0;
    /** @type {MediaRecorder|null} */
    this.heldCaptureSession = null;

    this.presentation = new PresentationClock();
    this.clock = new THREE.Timer();
    this.clock.connect(this.doc);
    this.frameInterval = 1 / Daydream.FPS; // seconds per simulation frame
    this.timeAccumulator = 0;
    this.povFidelity = false;
    this.povResponseScale = 1;
    this.showSweepBoundary = false;
    /** @type {import('./pov_sweep.js').PovSweep|null} */
    this.povSweep = null;
    this.povResetPending = false;

    this.labelPool = new LabelPool(this.scene, Daydream.SPHERE_RADIUS, this.doc);

    // Built by updateResolution(); null means nothing to draw.
    /** @type {RgbMesh|null} */
    this.dotMesh = null;

    this.axisMaterial = new THREE.LineBasicMaterial({
      color: 0xffffff
    });

    const axisLine = (/** @type {THREE.Vector3} */ axis) => {
      const geometry = new THREE.BufferGeometry().setFromPoints([
        axis.clone().negate().multiplyScalar(Daydream.SPHERE_RADIUS * 0.95),
        axis.clone().multiplyScalar(Daydream.SPHERE_RADIUS * 0.95),
      ]);
      const line = new THREE.Line(geometry, this.axisMaterial);
      line.visible = false;
      this.scene.add(line);
      return line;
    };
    this.xAxis = axisLine(Daydream.X_AXIS);
    this.yAxis = axisLine(Daydream.Y_AXIS);
    this.zAxis = axisLine(Daydream.Z_AXIS);

    this.mainViewport = { x: 0, y: 0, width: 0, height: 0 };
    this.pipViewport = { x: 0, y: 0, width: 0, height: 0 };
    this.compactViewport = false;
    this.fittedDistance = 0;
    this.setCanvasSize();
    this.setupViewReset();

    this.resizePending = false;
    this.resizeObserver = this.observeCanvasSize();

    this.labelAxes = false;
    this.cullBackSphere = true;
    this.showPip = true;
    this.noBlackColumns = false;

    this.statsView = statsView;
  }

  /** @returns {ResizeObserver} Container observer that defers buffer changes until paint. */
  observeCanvasSize() {
    const observer = new this.win.ResizeObserver(() => {
      this.resizePending = true;
      this.invalidate();
    });
    observer.observe(this.canvasParent);
    return observer;
  }

  /** Bind canvas context-loss and restore handling. */
  setupContextLossHandling() {
    setupContextLossHandling(this);
  }

  /** Bind keyboard orbit controls. */
  setupKeyboardOrbit() {
    setupKeyboardOrbit(this, Daydream);
  }

  /** Bind the viewport reset button, double-click, and interruption listeners. */
  setupViewReset() {
    this.viewReset = createViewReset({doc: this.doc, win: this.win, canvas: this.canvas,
      controls: this.controls, camera: this.camera, invalidate: () => this.invalidate(),
      durationMs: Daydream.VIEW_RESET_MS});
  }

  /** Handle playback and preset keys.
   * @param {KeyboardEvent} e - Key event.
   * @param {(delta: number) => boolean} [movePreset] - Preset selector. */
  keydown(e, movePreset = () => false) {
    keydown(this, e, movePreset);
  }

  /**
   * Fits the renderer, label layer, and cameras to the container. A square PiP
   * uses `PIP_FRACTION` of the smaller dimension. Compact mode uses
   * `MOBILE_BREAKPOINT_PX` against the container width (window width for a right
   * PiP). The sphere refits to `SPHERE_FIT_COVERAGE` while the camera remains at
   * its fitted distance, preserving user zoom.
   */
  setCanvasSize() {
    const container = this.canvasParent;
    const width = container.clientWidth;
    const height = container.clientHeight;
    // Skip a 0×0 container: aspect = 0/0 = NaN would poison the projection matrix.
    // The ResizeObserver re-invokes once laid out.
    if (width <= 0 || height <= 0) return;
    this.compactViewport = (this.pipOnRight ? this.win.innerWidth : width) <= MOBILE_BREAKPOINT_PX;
    this.mainViewport.x = 0;
    this.mainViewport.y = 0;
    this.mainViewport.width = width;
    this.mainViewport.height = height;

    const pipSize = Math.floor(Math.min(width, height) * PIP_FRACTION);
    this.pipViewport.x = this.pipOnRight ? width - pipSize : 0;
    this.pipViewport.y = 0;
    this.pipViewport.width = pipSize;
    this.pipViewport.height = pipSize;

    this.pipCamera.aspect = 1.0;
    this.pipCamera.updateProjectionMatrix();

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    // Preserve user zoom; refit only while the radius equals the previous fit.
    const orbitOffset = this.camera.position.clone().sub(this.controls.target);
    const orbitRadius = orbitOffset.length();
    if (
      this.fittedDistance === 0 ||
      Math.abs(orbitRadius - this.fittedDistance) < 1e-3 * this.fittedDistance
    ) {
      this.fittedDistance = fitDistance(
        this.camera.aspect,
        this.controls.minDistance,
        this.controls.maxDistance
      );
      orbitOffset.setLength(this.fittedDistance);
      this.camera.position.copy(this.controls.target).add(orbitOffset);
    }

    this.renderer.setPixelRatio(capPixelRatio(this.win.devicePixelRatio));
    this.renderer.setSize(width, height);
    this.labelRenderer.setSize(width, height);

    this.needsRender = true;
  }

  /** Queues one simulation step and requests a repaint. */
  stepOnce() {
    this.stepFrames = Math.max(1, this.stepFrames);
    this.invalidate();
  }

  /**
   * Request a repaint on the next animation frame. Required after any visible
   * scene change that neither advances the simulation nor moves the camera.
   */
  invalidate() {
    this.needsRender = true;
  }

  /**
   * Animation-loop body, called once per animation frame with the active render
   * adapter. Advances the fixed-timestep simulation if an interval has accrued,
   * updates controls, and repaints the main view, labels, and PiP when the
   * simulation steps, the camera moves, the POV sweep advances, or invalidate()
   * is called. Hands this.recorder each newly completed frame the adapter
   * reports capture-ready.
   * @param {{drawFrame: () => void, prepareFrame?: () => void, sync?: (advanced: boolean) => void,
   *   getArenaMetrics?: () => ArenaMetrics|null, captureReady?: (advanced: boolean) => boolean,
   *   refreshPixelView?: () => void, presentationStepReady?: () => boolean, retainsDisplay?: () => boolean,
   *   afterPaint?: () => void}} adapter - Per-frame render adapter:
   *   `prepareFrame()` runs ahead of a simulation step, `drawFrame()` paints
   *   the pixel buffer, and `refreshPixelView()` re-fetches a detached pixel view.
   *   `sync(advanced)` reconciles the effect panel with the frame's step status,
   *   `getArenaMetrics()` feeds the stats overlay, `captureReady()` gates the
   *   recorder, and `retainsDisplay()` preserves the displayed frame until its
   *   replacement is ready. `presentationStepReady()` returning false defers a
   *   paused step or a recorded interval, and `afterPaint()` runs after a
   *   completed repaint.
   * @param {number} [frameDelta] - Elapsed seconds from a synchronized viewport.
   */
  render(adapter, frameDelta) {
    if (this.contextLost) return;

    ensurePovSweep(this);

    // A pending single-step must fire immediately, even while paused and before
    // the fixed-timestep clock has accrued a full interval; the frame clock still
    // advances once per frame either way.
    const previousSweepTime = this.timeAccumulator;
    const clockReady = this.advanceFrameClock(frameDelta);
    const advanced =
      (clockReady || this.stepFrames !== 0) && this.stepSimulation(adapter);
    const captureReady = typeof adapter?.captureReady === 'function'
      ? adapter.captureReady(advanced) : advanced;
    const panelDue = advanced || this.paused || this.needsRender;
    updatePovSweep(this, advanced, captureReady, previousSweepTime, adapter);
    if (panelDue) adapter?.sync?.(advanced);

    // Services live pointer interaction; emits 'change' (→ needsRender).
    this.controls.update();

    if (!advanced && !this.needsRender) return;

    const captureSession = this.recorder?.captureSession ?? null;
    if (this.heldCaptures > 0 && this.heldCaptureSession !== captureSession) {
      this.heldCaptures = 0;
      this.heldCaptureSession = null;
    }
    const captureDue = this.recorder?.isRecording === true && captureReady;

    // Three throws if an attribute's array byteLength differs from the size it gave
    // the GPU buffer, and a mid-frame heap growth detaches the aliased instanceColor
    // array (byteLength 0). needsUpdate only ever bumps version, so a flagged upload
    // cannot be cancelled — refresh the alias before retrying the repaint.
    if (this.dotMesh?.instanceColor && !isViewLive(this.dotMesh.instanceColor.array)) {
      adapter?.refreshPixelView?.();
      // The tick advanced and cannot be un-run, and the track is locked one frame
      // per tick. Capturing here would blit a canvas this task never painted (the
      // compositor already cleared it), so carry the frame to the next repaint.
      if (captureDue) {
        this.heldCaptureSession = captureSession;
        this.heldCaptures++;
      }
      this.needsRender = true;
      return;
    }

    // Resizing clears the drawing buffer, so wait until the frame can paint.
    if (this.resizePending) {
      this.resizePending = false;
      this.setCanvasSize();
    }
    this.needsRender = false;

    const colorAttribute = this.dotMesh?.instanceColor;
    const sourcePixels = colorAttribute?.array;
    if (this.povSweep && colorAttribute) {
      const fraction = sweepFraction(this.timeAccumulator, this.frameInterval);
      const pixels = this.povSweep.visualPixels(fraction, this.povResponseScale);
      colorAttribute.array = this.povSweep.displayPixels(this.showSweepBoundary, pixels);
      if (this.povColorVersion !== this.povSweep.version) {
        colorAttribute.needsUpdate = true;
        this.povColorVersion = this.povSweep.version;
      }
    }
    try {
      renderDisplayViews(this, captureDue);
    } finally {
      if (this.povSweep && colorAttribute)
        colorAttribute.array = /** @type {Uint16Array|null} */ (sourcePixels);
    }
    adapter?.afterPaint?.();
  }

  /**
   * Fixed-timestep gate. Accumulates real elapsed time (clamped to avoid a
   * spiral-of-death after a stall) and consumes one frame interval only when
   * enough has accrued to advance a frame. Backlog beyond the clamp is dropped,
   * not replayed: at most one frame advances per call. POV fidelity drops overdue
   * whole intervals and retains the current sweep phase.
   * @param {number} [frameDelta] - Shared elapsed seconds.
   * @returns {boolean} True when a frame interval was consumed and the sim should advance.
   */
  advanceFrameClock(frameDelta) {
    this.clock.update();
    const delta = frameDelta ?? this.clock.getDelta();
    // clock.update() runs while paused too, so unpausing does not replay the paused span.
    if (this.paused) return false;
    if (!this.recorder?.isRecording) this.presentation.accumulate(delta);
    this.timeAccumulator += delta;
    if (this.povFidelity) {
      if (this.timeAccumulator < this.frameInterval) return false;
      this.timeAccumulator %= this.frameInterval;
      return true;
    }
    if (this.timeAccumulator > Daydream.MAX_FRAME_BACKLOG_SECONDS)
      this.timeAccumulator = Daydream.MAX_FRAME_BACKLOG_SECONDS;
    if (this.timeAccumulator < this.frameInterval) return false;
    this.timeAccumulator -= this.frameInterval;
    return true;
  }

  /**
   * Advance the simulation one frame when running or single-stepping: clear the
   * pixel buffer, draw the effect, refresh stats.
   * @param {{drawFrame: () => void, prepareFrame?: () => void, presentationStepReady?: () => boolean,
   *   retainsDisplay?: () => boolean,
   *   getArenaMetrics?: () => ArenaMetrics|null}} adapter - Per-frame render adapter.
   * @returns {boolean} Whether the simulation actually advanced (false while paused without a queued step), so the caller can gate the recorder on the same decision.
   */
  stepSimulation(adapter) {
    const advanced = !this.paused || this.stepFrames !== 0;
    if (!advanced || (this.paused && adapter?.presentationStepReady?.() === false)) return false;

    adapter?.prepareFrame?.();
    if (this.stepFrames !== 0) this.stepFrames--;
    const recording = !!this.recorder?.isRecording;
    if (this.paused || !recording || adapter?.presentationStepReady?.() !== false)
      this.presentation.present(this.frameInterval, this.paused || recording);

    // A WASM-detached Uint16Array is still truthy but fill() on it throws; the
    // next drawFrame heals the view.
    if (isViewLive(this.pixels) && !adapter?.retainsDisplay?.())
      this.pixels.fill(0);

    const start = this.win.performance.now();
    if (adapter) {
      adapter.drawFrame();
    }
    const duration = this.win.performance.now() - start;

    this.updateStats(duration, adapter);

    // drawFrame() and updateStats() both call into WASM after the view heal, so a
    // heap growth can detach the array instanceColor aliases.
    const instanceColor = this.dotMesh?.instanceColor;
    if (instanceColor && isViewLive(instanceColor.array))
      instanceColor.needsUpdate = true;

    return true;
  }

  /** Start the installed effect's presentation epoch at the current timer reading. */
  resetPresentationTime() {
    this.clock.reset();
    this.timeAccumulator = 0;
    this.presentation.reset();
  }

  /** Replace POV history with the current displayed pixels. */
  resetPovNow() {
    resetPovNow(this);
  }

  /** Replace POV history when the next complete effect frame is displayed. */
  resetPovOnNextFrame() {
    resetPovOnNextFrame(this);
  }

  /** Refresh axis labels. */
  refreshLabels() {
    refreshLabels(this, Daydream);
  }

  /**
   * Update dot face visibility and shader uniforms for the current view.
   */
  updateCullUniforms() {
    if (this.cullUniforms) {
      if (this.dotMaterial) {
        this.dotMaterial.side = this.cullBackSphere ? THREE.FrontSide : THREE.DoubleSide;
      }
      this.cullUniforms.uCameraPos.value.copy(this.camera.position);
      this.cullUniforms.uCullThreshold.value = this.cullBackSphere
        ? -this.DOT_SIZE / Daydream.SPHERE_RADIUS
        : -2.0;
      this.cullUniforms.uColumnFillArc.value = this.noBlackColumns
        ? Daydream.COLUMN_FILL_OVERLAP * Math.PI * Daydream.SPHERE_RADIUS / this.W
        : 0;
    }
  }

  /**
   * Apply an effect's default column layout; the view control may override it.
   * @param {boolean} strobe - true to strobe columns, false to persist/smear.
   */
  setStrobeColumns(strobe) {
    setStrobeColumns(this, strobe);
  }

  /** Render the main sphere viewport. */
  renderMainView() {
    renderMainView(this);
  }

  /** Render the picture-in-picture viewport. */
  renderPip() {
    renderPip(this);
  }

  /** Dispose the dot mesh after detaching its WASM-aliased instanceColor array. */
  releaseDotMesh() {
    if (!this.dotMesh) return;
    this.scene.remove(this.dotMesh);
    this.dotMesh.geometry?.dispose();
    // instanceColor.array may alias WASM memory.
    if (this.dotMesh.instanceColor) this.dotMesh.instanceColor.array = null;
    this.dotMesh.dispose();
    this.dotMesh = null;
  }

  /** Build the pixel dot mesh. */
  setupDots() {
    setupDots(this);
  }

  /**
   * Compute each dot's instance matrix: map its pixel (x,y) to a point on the
   * sphere and orient the dot to face outward from the center. Also allocates
   * zeroed instanceColor placeholder, replaced by the view from the engine host.
   *
   * Placements are cached by grid dimensions and LED-center latitude endpoints.
   * @param {boolean} [resetColors=true] - Allocate colors for a new pixel grid.
   */
  precomputeMatrices(resetColors = true) {
    const mesh = /** @type {RgbMesh} */ (this.dotMesh);
    const key = `${this.W}x${this.H}x${this.DISPLAY_NORTH_PHI}x${this.DISPLAY_SOUTH_PHI}`;
    let matrices = this.matrixCache.get(key);

    if (!matrices) {
      matrices = sphereDotMatrices(this, Daydream.SPHERE_RADIUS);
      this.matrixCache.set(key, matrices);
    }
    mesh.instanceMatrix.array.set(matrices);

    if (resetColors) {
      const needed = mesh.count * 3;
      mesh.instanceColor = /** @type {RgbAttribute} */ (new THREE.InstancedBufferAttribute(
        new Uint16Array(needed), 3, true
      ));
      mesh.instanceColor.setUsage(THREE.StreamDrawUsage);
      this.pixels = mesh.instanceColor.array;
      mesh.instanceColor.needsUpdate = true;
    }

    mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Apply LED-center latitudes and discard placements from the previous profile.
   * @param {{DISPLAY_NORTH_PHI:number, DISPLAY_SOUTH_PHI:number}} geometry
   * @returns {void}
   */
  setDisplayGeometry(geometry) {
    if (this.DISPLAY_NORTH_PHI === geometry.DISPLAY_NORTH_PHI
        && this.DISPLAY_SOUTH_PHI === geometry.DISPLAY_SOUTH_PHI) return;
    Object.assign(this, geometry);
    this.matrixCache.clear();
    if (this.dotMesh) this.precomputeMatrices(false);
    this.invalidate();
  }

  /** Update the stats overlay.
   * @param {number} duration - Frame draw time in milliseconds.
   * @param {{getArenaMetrics?: () => ArenaMetrics|null}} adapter - Render adapter. */
  updateStats(duration, adapter) {
    return updateStats(this, duration, adapter);
  }

  /** Bounds panning, and zoom so the sphere stays inside the far plane at any pan. */
  updateOrbitLimits() {
    const extent = Daydream.SPHERE_RADIUS + this.DOT_SIZE + 0.01;
    this.controls.minDistance = Daydream.MIN_ORBIT_CLEARANCE + extent;
    this.controls.maxTargetRadius = Daydream.MAX_PAN_RADIUS;
    this.controls.maxDistance = Daydream.CAMERA_FAR - Daydream.MAX_PAN_RADIUS - extent;
    this.controls.update();
  }

  /**
   * Change the sphere's pixel grid to `w`x`h` with the given dot size, then
   * rebuild the dot mesh and its instance matrices/color buffer.
   * @param {number} w - New grid width in pixels.
   * @param {number} h - New grid height in pixels.
   * @param {number} dotSize - New dot radius in scene units.
   */
  updateResolution(w, h, dotSize) {
    this.povSweep = null;
    this.W = w;
    this.H = h;
    this.DOT_SIZE = dotSize;
    this.updateOrbitLimits();

    this.setupDots();

    this.precomputeMatrices();

    // The rebuilt color buffer is zeroed; without a repaint the pre-resize image
    // stays on screen while paused.
    this.invalidate();
  }

  /**
   * Drive `frame` once per animation frame, until dispose() stops the loop.
   * @param {() => void} frame - Per-frame callback.
   * @returns {void}
   */
  startFrameLoop(frame) {
    this.renderer.setAnimationLoop(frame);
  }

  /**
   * Release everything this instance owns and undo what it put on the page: the
   * animation loop, the ResizeObserver, the simulation timer, the context-loss
   * and canvas-keyboard listeners, the WebGL program/geometry/material
   * resources and drawing context, the OrbitControls, and the label and
   * context-lost layers. A fresh instance requires a new canvas: this method
   * loses the old context.
   */
  dispose() {
    // Stop the rAF callback first so it never fires into the nulled dotMesh /
    // disposed renderer on a real page discard.
    const renderer = this.renderer;
    renderer?.setAnimationLoop(null);
    // Three re-arms rAF after an in-progress callback returns.
    if (renderer) queueMicrotask(() => renderer.setAnimationLoop(null));
    this.statsView?.clear();
    this.resizeObserver?.disconnect();
    this.clock?.dispose();

    this.canvas.removeEventListener(
      "webglcontextlost", this.onContextLost, false);
    this.canvas.removeEventListener(
      "webglcontextrestored", /** @type {EventListener} */ (this.onContextRestored), false);
    this.contextLostOverlay?.remove();

    this.viewReset?.dispose();

    this.canvas.removeEventListener("keydown", this.onCanvasKeyDown);
    this.canvas.removeEventListener("focus", /** @type {EventListener} */ (this.onCanvasFocus));
    this.canvas.removeEventListener("blur", /** @type {EventListener} */ (this.onCanvasBlur));
    // The canvas outlives the driver.
    this.canvas.classList.remove("keyboard-focus");

    this.releaseDotMesh();
    this.pixels = null;
    this.povSweep = null;
    // Injected sink; not disposed here.
    this.recorder = null;
    this.matrixCache.clear();
    this.dotMaterial?.dispose();
    this.dotMaterial = null;

    for (const axis of [this.xAxis, this.yAxis, this.zAxis]) {
      if (!axis) continue;
      this.scene.remove(axis);
      axis.geometry?.dispose();
    }
    this.axisMaterial?.dispose();

    this.controls?.dispose();
    this.labelRenderer?.domElement?.remove();
    this.renderer?.dispose();
    // dispose() frees the GPU objects but keeps the drawing context, which the
    // browser caps at ~16 per page; only a context loss hands it back.
    this.renderer?.forceContextLoss();
  }
}

/**
 * Camera aspect for a canvas the page has not laid out yet.
 *
 * Both dimensions must be positive: width/0 yields a truthy Infinity that slips
 * past a `|| 1` guard and poisons the projection matrix.
 * @param {{width: number, height: number}} canvas - The render canvas.
 * @returns {number} width/height, or 1 while either dimension is still 0.
 */
export const initialAspect = (canvas) =>
  canvas.width > 0 && canvas.height > 0 ? canvas.width / canvas.height : 1;

/** Fraction of the smaller viewport dimension the square PiP spans. */
export const PIP_FRACTION = 0.3;

/** Fraction of the smaller view dimension the fitted sphere fills. */
export const SPHERE_FIT_COVERAGE = 0.85;

/**
 * Orbit radius at which the sphere fills `SPHERE_FIT_COVERAGE` of the smaller
 * view dimension, clamped into the orbit-control range.
 * @param {number} aspect - Viewport aspect ratio (width / height).
 * @param {number} minDistance - Closest orbit radius the controls allow.
 * @param {number} maxDistance - Farthest orbit radius the controls allow.
 * @returns {number} Clamped camera distance from the sphere center.
 */
export const fitDistance = (aspect, minDistance, maxDistance) => {
  const halfFov = THREE.MathUtils.degToRad(Daydream.CAMERA_FOV / 2);
  const tangent = Math.tan(halfFov) * SPHERE_FIT_COVERAGE * Math.min(1, aspect);
  return THREE.MathUtils.clamp(Daydream.SPHERE_RADIUS * Math.hypot(1, 1 / tangent), minDistance, maxDistance);
};
