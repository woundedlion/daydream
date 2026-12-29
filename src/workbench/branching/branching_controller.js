/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Interactive controls, presets, split-viewport comparison sync, editable 32-bit
 * seed, contextual mode notes, safe localStorage persistence, keyboard shortcuts,
 * telemetry readout, and parameter-record export for tools/branching.html.
 */

import { wireCopyBlock } from '../../shared/clipboard.js';
import { createSlider } from '../../shared/slider.js';
import { NOISE_LABELS, usesAnyNoise } from './branching_noise.js';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  PALETTES,
  SLIDER_SPECS,
  branchingCodeString,
  clampBranchingSeed,
  comparisonParams,
  describeBranchingMode,
  sanitizeBranchingParams,
} from './branching_params.js';

/** @typedef {import('./branching_params.js').BranchingParams} BranchingParams */
/** @typedef {import('./branching_params.js').BranchSliderKey} BranchSliderKey */

export const BRANCHING_STORAGE_KEY = 'daydream:branching:v1';
const MAX_SAVED_STATE_CHARS = 16384;

/** @type {Record<BranchSliderKey, string>} */
const SLIDER_TOOLTIPS = {
  growthSpeed: 'Tip propagation speed along spans and tendrils',
  spawnRate: 'Fresh root structures spawned per second in Continuous mode',
  maxActiveTips: 'Upper cap on simultaneously advancing branch tips',
  fadeDuration: 'Seconds each emitted segment takes to fade out',
  depthFadeScale: 'Lifetime multiplier per branch/fork generation (< 1 fades fine twigs faster)',
  rootCount: 'Independent starting structures grown under the current seed. A Polygon Loop uses at least three seeds.',
  maxDepth: 'Generations including the trunk. Depth 1 has no apical splits',
  splitInterval: 'Arc length of each primary span before splitting or relaying',
  lengthDecay: 'Child or side-bolt length relative to its parent span',
  speedDecay: 'Propagation speed multiplier per branch generation',
  subdivisions: 'Recursive midpoint bisections per span (0 = smooth flow tendrils)',
  forkDepth: 'Maximum side-bolt / lateral-shoot orders; higher values promote bright multi-tier forks',
  jaggedness: 'Perpendicular midpoint displacement amplitude relative to span length',
  roughness: 'Displacement scaling per subdivision level (1.0 = exact self-similarity)',
  midpointForkChance: 'Probability of sprouting a side bolt or tendril shoot at eligible joints',
  midpointBias: 'Shifts bisection off-center or narrows/widens Koch/Cesàro ridge canyons',
  childCount: 'Branch slots at apical splits (and side-bolt slots at midpoint joints)',
  branchAngle: 'Characteristic spread angle in degrees between parent and child branches',
  branchAsymmetry: 'Directional angular skew across sibling branches',
  lateralChance: 'Probability that one child continues as dominant leader while others bud laterally',
  spiral: 'Intrinsic geodesic or 3D curl curvature along each branch',
  angleJitter: 'Seeded random spread variation at splits and joints',
  intervalJitter: 'Seeded random span-length variation',
  terminationChance: 'Probability of pruning secondary branches at deeper generations',
  tropism: 'Vertical pull toward the north pole (+1) or south pole (-1). Sets the latitude of a Polygon Loop.',
  noiseSpeed: 'How fast the 3D noise field moves around its loop',
  noiseDrift: 'Scales the noise evolution rate by one plus this value',
  noiseScale: 'Spatial frequency — higher values make coherent noise vary over shorter distances',
  noiseStrength: 'How strongly the noise field bends tendrils or displaces midpoints',
  octaves: 'Number of FBM harmonic layers accumulated in multi-octave fields',
  lacunarity: 'Frequency multiplier for FBM octaves and midpoint subdivision levels',
  gain: 'Amplitude persistence between successive FBM octaves',
  smoothing: 'Steering inertia and stochastic crackle damping',
  lineWidth: 'Scan half-width in display pixels',
  widthTaper: 'Scan thinning across deeper branch and fork generations',
  glowIntensity: 'Plot brightness or Scan core brightness and halo size',
};

/** @type {BranchSliderKey[]} */
const CHILD_SCALE_SLIDERS = ['lengthDecay', 'speedDecay'];

/** @type {Array<{id: string, key: 'animateNoise'}>} */
const SWITCH_BINDINGS = [
  { id: 'toggleAnimateNoise', key: 'animateNoise' },
];

/** @type {Array<{id: string, key: 'growthMode'|'rootLayout'|'midpointMode'|'fadeCurve'|'noiseType'|'compareNoise'|'steeringMode'|'colorMode'|'palette'|'stroke'}>} */
const SELECT_BINDINGS = [
  { id: 'growthModeSelect', key: 'growthMode' },
  { id: 'rootLayoutSelect', key: 'rootLayout' },
  { id: 'midpointModeSelect', key: 'midpointMode' },
  { id: 'fadeCurveSelect', key: 'fadeCurve' },
  { id: 'noiseTypeSelect', key: 'noiseType' },
  { id: 'compareNoiseSelect', key: 'compareNoise' },
  { id: 'steeringModeSelect', key: 'steeringMode' },
  { id: 'colorModeSelect', key: 'colorMode' },
  { id: 'paletteSelect', key: 'palette' },
  { id: 'strokeSelect', key: 'stroke' },
];

/**
 * Probes `win.localStorage` safely, returning `null` in sandboxed or blocked contexts.
 * @param {{localStorage?: Storage}|null} [win]
 * @returns {Storage|null}
 */
export function resolveBranchingStorage(win = globalThis) {
  try {
    const store = win?.localStorage;
    if (!store) return null;
    const probeKey = `${BRANCHING_STORAGE_KEY}:probe`;
    store.setItem(probeKey, '1');
    store.removeItem(probeKey);
    return store;
  } catch {
    return null;
  }
}

/**
 * Loads and sanitizes saved workbench parameters from `storage`.
 * @param {Pick<Storage, 'getItem'>|null|undefined} storage
 * @returns {{params: BranchingParams, activePresetId: string}|null}
 */
export function loadSavedBranchingState(storage) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BRANCHING_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_SAVED_STATE_CHARS) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rawParams = parsed.params && typeof parsed.params === 'object' && !Array.isArray(parsed.params)
      ? parsed.params
      : {};
    const params = sanitizeBranchingParams(BRANCHING_DEFAULTS, rawParams);
    const preset = BRANCHING_PRESETS.find(({ id }) => id === parsed.activePresetId);
    if (!preset) return { params, activePresetId: '' };
    const expected = sanitizeBranchingParams(BRANCHING_DEFAULTS, preset.values);
    const keys = /** @type {(keyof BranchingParams)[]} */ (Object.keys(expected));
    const matches = keys.every((key) => key === 'seed' || key === 'compareNoise' || params[key] === expected[key]);
    return { params, activePresetId: matches ? preset.id : '' };
  } catch {
    return null;
  }
}

/**
 * Persists workbench parameters into `storage`, ignoring quota or permission errors.
 * @param {Pick<Storage, 'setItem'>|null|undefined} storage
 * @param {BranchingParams} params
 * @param {string} activePresetId
 */
export function saveBranchingState(storage, params, activePresetId) {
  if (!storage) return;
  try {
    const serialized = JSON.stringify({ params, activePresetId });
    if (serialized.length <= MAX_SAVED_STATE_CHARS) {
      storage.setItem(BRANCHING_STORAGE_KEY, serialized);
    }
  } catch {
    // Denied or full storage must never disrupt interactive rendering.
  }
}

/**
 * Mounts and wires the DOM controls for the Fractal Branching tool.
 * @param {import('./branching_sim.js').BranchingSimulator} sim
 * @param {{
 *   compareSim?: import('./branching_sim.js').BranchingSimulator | null,
 *   syncScene: () => void,
 *   stepFrame: () => void,
 *   resetCamera: () => void,
 *   doc?: Document,
 *   win?: Window & typeof globalThis,
 *   storage?: Pick<Storage, 'getItem'|'setItem'|'removeItem'> | null,
 *   initialPresetId?: string,
 *   reducedMotion?: boolean,
 * }} deps
 * @returns {{
 *   tick: () => void,
 *   isPaused: () => boolean,
 *   dispose: () => void,
 * }}
 */
export function createBranchingController(sim, deps) {
  const {
    compareSim = null,
    syncScene,
    stepFrame,
    resetCamera,
    doc = document,
    win = window,
    storage = null,
    initialPresetId = BRANCHING_PRESETS[0].id,
    reducedMotion = false,
  } = deps;

  let paused = reducedMotion;
  let activePresetId = initialPresetId;
  let lastStatsUpdateMs = -Infinity;
  let lastStatsText = '';
  /** @type {string|null} */
  let lastRefusal = null;
  let lastCodeText = '';
  /** @type {Array<() => void>} */
  const cleanups = [];
  const canApply = () => sim.live && (!compareSim || compareSim.live);

  /**
   * @param {EventTarget|null} target
   * @param {string} type
   * @param {EventListener} listener
   */
  const listen = (target, type, listener) => {
    if (!target) return;
    /** @param {Event} event */
    const guarded = (event) => { if (canApply()) listener(event); };
    target.addEventListener(type, guarded);
    cleanups.push(() => target.removeEventListener(type, guarded));
  };

  const persist = () => {
    saveBranchingState(storage, sim.params, activePresetId);
  };

  const regrowCompare = () => {
    if (!compareSim || sim.params.compareNoise === 'off') return;
    compareSim.params = comparisonParams(sim.params);
    compareSim.regrow();
  };

  const regrowSynchronized = () => {
    sim.regrow();
    regrowCompare();
  };

  /** @param {Partial<BranchingParams>} patch */
  const syncComparePatch = (patch) => {
    if (!compareSim || sim.params.compareNoise === 'off') return;
    compareSim.setParams({ ...patch, noiseType: sim.params.compareNoise, compareNoise: 'off' });
  };

  const sliderHandles = /** @type {Partial<Record<BranchSliderKey, ReturnType<typeof createSlider>>>} */ ({});

  for (const id of ['noiseTypeSelect', 'compareNoiseSelect']) {
    const select = /** @type {HTMLSelectElement|null} */ (doc.getElementById(id));
    if (!select) continue;
    const existing = new Set(Array.from(select.options, option => option.value));
    for (const [value, label] of Object.entries(NOISE_LABELS)) {
      if (existing.has(value)) continue;
      const option = doc.createElement('option');
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    }
  }

  const paletteSelect = /** @type {HTMLSelectElement|null} */ (doc.getElementById('paletteSelect'));
  if (paletteSelect && paletteSelect.children.length === 0) {
    for (const [id, entry] of Object.entries(PALETTES)) {
      const opt = doc.createElement('option');
      opt.value = id;
      opt.textContent = entry.name;
      paletteSelect.appendChild(opt);
    }
  }

  const presetGrid = doc.getElementById('presetGrid');
  const presetSelect = /** @type {HTMLSelectElement|null} */ (doc.getElementById('presetSelect'));
  /** @type {HTMLButtonElement[]} */
  const presetButtons = [];

  for (const preset of BRANCHING_PRESETS) {
    if (presetGrid) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'branch-preset-btn';
      btn.dataset.preset = preset.id;
      btn.setAttribute('aria-pressed', preset.id === activePresetId ? 'true' : 'false');
      btn.title = preset.desc;
      const titleSpan = doc.createElement('span');
      titleSpan.className = 'branch-preset-name';
      titleSpan.textContent = preset.name;
      const descSpan = doc.createElement('span');
      descSpan.className = 'branch-preset-desc';
      descSpan.textContent = preset.desc;
      btn.append(titleSpan, descSpan);
      listen(btn, 'click', () => selectPreset(preset.id));
      presetGrid.appendChild(btn);
      presetButtons.push(btn);
    }
    if (presetSelect) {
      const opt = doc.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.name;
      presetSelect.appendChild(opt);
    }
  }

  if (presetSelect) {
    listen(presetSelect, 'change', () => {
      if (presetSelect.value) selectPreset(presetSelect.value);
    });
  }

  const clearPresetSelection = () => {
    activePresetId = '';
    for (const btn of presetButtons) {
      btn.classList.remove('active');
      btn.setAttribute('aria-pressed', 'false');
    }
    if (presetSelect) presetSelect.value = '';
  };

  /** @param {string} id */
  const selectPreset = (id) => {
    if (!sim.applyPreset(id)) return;
    regrowCompare();
    activePresetId = id;
    persist();
    syncAllControls();
    syncScene();
    updateStats(true);
  };

  const commitParamChange = () => {
    syncControlAvailability();
    syncViewportChrome();
    persist();
    syncScene();
    updateCodeOutput();
    updateStats(true);
  };

  for (const key of /** @type {BranchSliderKey[]} */ (Object.keys(SLIDER_SPECS))) {
    const containerId = `${key}_container`;
    const containerEl = doc.getElementById(containerId);
    if (!containerEl) continue;
    containerEl.title = SLIDER_TOOLTIPS[key];
    const spec = SLIDER_SPECS[key];
    const handle = createSlider(containerId, {
      id: key,
      label: spec.label,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      value: sim.params[key],
      scale: spec.scale,
      decimals: spec.decimals,
      labelClass: 'w-20 text-left font-semibold text-white text-xs select-none',
      sliderClass: 'flex-grow',
      valueClass: 'slider-label w-16 text-right',
    }, (rawValue) => {
      if (!canApply()) return;
      const scaled = rawValue / spec.scale;
      const value = spec.integer ? Math.round(scaled) : scaled;
      clearPresetSelection();
      const patch = /** @type {Partial<BranchingParams>} */ ({ [key]: value });
      sim.setParams(patch);
      syncComparePatch(patch);
      commitParamChange();
    });
    if (key === 'glowIntensity' || key === 'lineWidth' || key === 'widthTaper') {
      listen(handle.slider, 'change', () => {
        if (paused) stepFrame();
      });
    }
    handle.slider.title = containerEl.title;
    sliderHandles[key] = handle;
  }

  for (const { id, key } of SELECT_BINDINGS) {
    const select = /** @type {HTMLSelectElement|null} */ (doc.getElementById(id));
    if (!select) continue;
    listen(select, 'change', () => {
      if (key !== 'compareNoise') clearPresetSelection();
      const prevCompare = sim.params.compareNoise;
      /** @type {Partial<BranchingParams>} */
      const patch = { [key]: /** @type {any} */ (select.value) };
      if (key === 'midpointMode' && sim.params.subdivisions === 0) {
        patch.subdivisions = 4;
      }
      sim.setParams(patch);

      if (sim.params.compareNoise !== 'off' && (key === 'noiseType' || sim.params.compareNoise !== prevCompare)) {
        regrowSynchronized();
      } else {
        syncComparePatch(patch);
      }

      if (patch.subdivisions !== undefined) {
        sliderHandles.subdivisions?.setValue(sim.params.subdivisions);
      }
      if (paused && (key === 'palette' || key === 'colorMode')) stepFrame();
      commitParamChange();
    });
  }

  for (const { id, key } of SWITCH_BINDINGS) {
    const btn = doc.getElementById(id);
    if (!btn) continue;
    listen(btn, 'click', () => {
      const nextVal = !sim.params[key];
      clearPresetSelection();
      const patch = /** @type {Partial<BranchingParams>} */ ({ [key]: nextVal });
      sim.setParams(patch);
      syncComparePatch(patch);
      syncSwitchState(btn, sim.params[key]);
      commitParamChange();
    });
  }

  /**
   * @param {HTMLElement} el
   * @param {boolean} on
   */
  const syncSwitchState = (el, on) => {
    el.classList.toggle('is-on', on);
    el.setAttribute('aria-checked', on ? 'true' : 'false');
  };

  /**
   * @param {BranchSliderKey} key
   * @param {boolean} disabled
   * @param {boolean} [dashWhenDisabled=false]
   */
  const setSliderDisabled = (key, disabled, dashWhenDisabled = false) => {
    const handle = sliderHandles[key];
    if (!handle) return;
    handle.slider.disabled = disabled;
    const container = doc.getElementById(`${key}_container`);
    container?.classList.toggle('opacity-50', disabled);
    if (disabled && dashWhenDisabled) {
      handle.valueSpan.textContent = '—';
      handle.slider.setAttribute('aria-valuetext', 'not applicable');
    } else {
      handle.setReadout(sim.params[key]);
    }
  };

  /**
   * Disables controls that do not participate in the active growth, fadeout,
   * seed-geometry, midpoint/fork, noise-basis, or color-mode configuration.
   */
  const syncControlAvailability = () => {
    const p = sim.params;
    const isContinuous = p.growthMode === 'continuous';
    const hasMidpoint = p.subdivisions > 0;
    const isFixedEdgeSeed = p.rootLayout === 'loop' || p.rootLayout === 'cage';
    const fixedNonRelay = isFixedEdgeSeed && p.growthMode !== 'relay';
    const inertForks = fixedNonRelay && !hasMidpoint;
    const noForks = p.forkDepth === 0 || p.midpointForkChance === 0;
    const flatMidpoints = p.jaggedness === 0 && noForks && p.colorMode !== 'noise';
    const noSideForks = fixedNonRelay && (!hasMidpoint || noForks);
    const inertField = inertForks || (noSideForks && p.jaggedness === 0);
    const noSplits = noSideForks || (p.maxDepth === 1 && noForks);
    const noBranching = noSplits && p.growthMode !== 'relay';
    const tipSplits = !isFixedEdgeSeed && p.maxDepth > 1;
    const trunkOnly = !tipSplits && (noForks || inertForks);
    const multipleChildren = tipSplits && p.childCount > 1;
    const midForks = hasMidpoint && !noForks;
    // Smooth spans bud lone side shoots, which take only the branch angle and child scales.
    const noSplitShape = !tipSplits && !midForks;
    const activeKinds = p.compareNoise === 'off'
      ? [p.noiseType]
      : [p.noiseType, p.compareNoise];
    const anyNoise = activeKinds.some(usesAnyNoise);
    const modulationUnread = !tipSplits
      && (!hasMidpoint || (p.jaggedness === 0 && noForks));
    const scalesMidpoints = (p.subdivisions >= 2 && p.jaggedness > 0
      && (p.noiseStrength > 0 || p.steeringMode === 'modulated'))
      || (p.subdivisions >= 3 && midForks && p.steeringMode === 'modulated');
    const noiseUnread = p.colorMode !== 'noise'
      && (inertField || (p.noiseStrength === 0
        && (p.steeringMode !== 'modulated' || modulationUnread)));

    const plotted = p.stroke === 'plot';
    setSliderDisabled('lineWidth', plotted, true);
    setSliderDisabled('widthTaper', plotted || trunkOnly, plotted);
    const note = doc.getElementById('strokeNote');
    if (note) note.textContent = plotted
      ? 'Plot draws a one-pixel line. Glow adjusts brightness. Choose Scan for width and taper.'
      : 'Width is the half-width in pixels. Glow brightens the core and expands the halo.';
    setSliderDisabled('spawnRate', !isContinuous);

    setSliderDisabled('noiseSpeed', !p.animateNoise || !anyNoise || noiseUnread, !anyNoise);
    setSliderDisabled('noiseStrength', !anyNoise || inertField, !anyNoise);
    setSliderDisabled('noiseDrift',
      !p.animateNoise || !anyNoise || noiseUnread || p.noiseSpeed === 0, !anyNoise);
    setSliderDisabled('noiseScale', !anyNoise || noiseUnread, !anyNoise);
    setSliderDisabled('octaves', !anyNoise || noiseUnread, !anyNoise);
    setSliderDisabled('lacunarity',
      !anyNoise || noiseUnread || (p.octaves === 1 && !scalesMidpoints), !anyNoise);
    setSliderDisabled('gain', !anyNoise || noiseUnread || p.octaves === 1, !anyNoise);

    setSliderDisabled('jaggedness', !hasMidpoint);
    setSliderDisabled('roughness', p.subdivisions < 2 || p.jaggedness === 0);
    setSliderDisabled('midpointBias', !hasMidpoint || flatMidpoints || p.midpointMode === 'flowsnake');
    setSliderDisabled('childCount', noSplitShape);
    setSliderDisabled('lateralChance', !multipleChildren && !midForks);
    setSliderDisabled('terminationChance', !(multipleChildren && p.maxDepth > 2)
      && !(midForks && p.subdivisions > 1 && p.forkDepth > 1));
    for (const key of CHILD_SCALE_SLIDERS) setSliderDisabled(key, noSplits);
    setSliderDisabled('depthFadeScale', trunkOnly);
    setSliderDisabled('branchAngle', noBranching);
    setSliderDisabled('branchAsymmetry', noSplitShape && p.growthMode !== 'relay');
    setSliderDisabled('angleJitter', noSplitShape && p.rootLayout !== 'single');
    setSliderDisabled('forkDepth', inertForks);
    const fixedMidpoints = p.midpointMode === 'koch' || p.midpointMode === 'flowsnake';
    setSliderDisabled('intervalJitter',
      isFixedEdgeSeed && (!hasMidpoint || flatMidpoints || (noForks && fixedMidpoints)));
    setSliderDisabled('midpointForkChance', inertForks || p.forkDepth === 0);

    setSliderDisabled('rootCount', p.rootLayout === 'cage');
    setSliderDisabled('spiral', noSideForks);
    setSliderDisabled('smoothing', inertForks || (hasMidpoint && p.jaggedness === 0));
    setSliderDisabled('tropism', noSideForks && p.rootLayout === 'cage');
    setSliderDisabled('splitInterval', fixedNonRelay);
    setSliderDisabled('maxDepth', noSideForks || (fixedNonRelay && p.colorMode !== 'depth'));

    const steeringSelect = /** @type {HTMLSelectElement|null} */ (doc.getElementById('steeringModeSelect'));
    if (steeringSelect) {
      steeringSelect.disabled = inertField
        || (modulationUnread && (hasMidpoint || !anyNoise || p.noiseStrength === 0));
    }
  };

  const modeNoteEl = doc.getElementById('modeNote');
  const splitDividerEl = doc.getElementById('splitDivider');
  const splitLabelsEl = doc.getElementById('splitLabels');
  const primaryPaneLabelEl = doc.getElementById('primaryPaneLabel');
  const comparePaneLabelEl = doc.getElementById('comparePaneLabel');
  const canvasEl = doc.getElementById('threeCanvas');

  const compareCanvas = doc.getElementById('compareCanvas');
  const keyboardHelp = 'Use arrow keys to orbit and plus or minus to zoom. ' +
    'Space pauses or resumes, and R regrows. ' +
    'While paused, Period or Right steps one frame, and Shift+Right orbits.';
  const syncViewportChrome = () => {
    const p = sim.params;
    if (modeNoteEl) {
      modeNoteEl.textContent = describeBranchingMode(p);
    }
    const isComparing = Boolean(compareSim && p.compareNoise !== 'off');
    if (splitDividerEl) splitDividerEl.hidden = !isComparing;
    if (splitLabelsEl) splitLabelsEl.hidden = !isComparing;
    if (primaryPaneLabelEl) {
      primaryPaneLabelEl.textContent = `Primary · ${NOISE_LABELS[p.noiseType]}`;
    }
    if (comparePaneLabelEl && p.compareNoise !== 'off') {
      compareCanvas?.setAttribute('aria-label',
        `${NOISE_LABELS[p.compareNoise]} comparison. Drag to orbit both views. ${keyboardHelp}`);
      comparePaneLabelEl.textContent = `Compare · ${NOISE_LABELS[p.compareNoise]}`;
    }
    if (canvasEl) {
      const label = isComparing && p.compareNoise !== 'off'
        ? `Split 3D comparison: ${NOISE_LABELS[p.noiseType]} vs ${NOISE_LABELS[p.compareNoise]}, seed ${p.seed}; drag to orbit both in lockstep`
        : `Noise-driven fractal and lightning sphere (${NOISE_LABELS[p.noiseType]}, seed ${p.seed}); drag to orbit`;
      canvasEl.setAttribute('aria-label', `${label}. ${keyboardHelp}`);
    }
  };

  const playPauseBtn = doc.getElementById('playPauseBtn');
  const stepBtn = doc.getElementById('stepBtn');
  const regrowBtn = doc.getElementById('regrowBtn');
  const reseedBtn = doc.getElementById('reseedBtn');
  const resetDefaultsBtn = doc.getElementById('resetDefaultsBtn');
  const resetCameraBtn = doc.getElementById('resetCameraBtn');
  const seedInput = /** @type {HTMLInputElement|null} */ (doc.getElementById('seedInput'));
  const seedStatus = doc.getElementById('seedStatus');

  const syncPlayPauseButton = () => {
    if (!playPauseBtn) return;
    playPauseBtn.textContent = paused ? 'Resume' : 'Pause';
    playPauseBtn.classList.toggle('is-paused', paused);
  };

  /** @param {boolean} nextPaused */
  const setPaused = (nextPaused) => {
    paused = Boolean(nextPaused);
    syncPlayPauseButton();
  };

  listen(playPauseBtn, 'click', () => setPaused(!paused));

  const stepOnce = () => {
    stepFrame();
    syncScene();
    updateStats(true);
  };

  listen(stepBtn, 'click', () => {
    stepOnce();
  });

  listen(regrowBtn, 'click', () => {
    regrowSynchronized();
    syncScene();
    updateStats(true);
  });

  /**
   * @param {number} candidateSeed
   * @param {boolean} announce
   */
  const applySeed = (candidateSeed, announce) => {
    const chosen = sim.reseed(candidateSeed);
    if (compareSim && sim.params.compareNoise !== 'off') {
      compareSim.reseed(chosen);
    }
    syncSeedControls(announce);
    syncViewportChrome();
    persist();
    updateCodeOutput();
    syncScene();
    updateStats(true);
  };

  listen(reseedBtn, 'click', () => {
    applySeed(win.crypto.getRandomValues(new Uint32Array(1))[0], true);
  });

  if (seedInput) {
    listen(seedInput, 'input', () => {
      const parsed = Number(seedInput.value);
      if (!Number.isFinite(parsed) || seedInput.value.trim() === '') return;
      applySeed(clampBranchingSeed(parsed), false);
    });
    listen(seedInput, 'change', () => {
      const parsed = Number(seedInput.value);
      const clamped = Number.isFinite(parsed) && seedInput.value.trim() !== ''
        ? clampBranchingSeed(parsed)
        : sim.params.seed;
      if (clamped === sim.params.seed) {
        syncSeedControls(true);
        return;
      }
      applySeed(clamped, true);
    });
  }

  listen(resetDefaultsBtn, 'click', () => {
    try {
      storage?.removeItem?.(BRANCHING_STORAGE_KEY);
    } catch {
      // Ignore storage errors on reset.
    }
    sim.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, {});
    activePresetId = BRANCHING_PRESETS[0].id;
    regrowSynchronized();
    syncAllControls(true);
    syncScene();
    updateStats(true);
  });

  listen(resetCameraBtn, 'click', () => resetCamera());

  const onKeyDown = (/** @type {Event} */ rawEvent) => {
    const event = /** @type {KeyboardEvent} */ (rawEvent);
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = /** @type {HTMLElement|null} */ (event.target);
    const tag = target?.tagName ?? '';
    if (target?.isContentEditable || tag === 'SELECT' || tag === 'TEXTAREA'
        || (tag === 'INPUT' && /** @type {HTMLInputElement} */ (target).type !== 'range')) return;

    if (event.key === ' ' && tag !== 'BUTTON') {
      event.preventDefault();
      if (event.repeat) return;
      setPaused(!paused);
    } else if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      if (event.repeat) return;
      regrowSynchronized();
      syncScene();
      updateStats(true);
    } else if (paused && (event.key === '.' || (event.key === 'ArrowRight' && !event.shiftKey && tag === 'CANVAS'))) {
      event.preventDefault();
      stepOnce();
    }
  };
  listen(win, 'keydown', onKeyDown);

  /** @param {boolean} [announce=false] */
  const syncSeedControls = (announce = false) => {
    if (seedInput && (announce || doc.activeElement !== seedInput)) {
      seedInput.value = String(sim.params.seed);
    }
    if (announce && seedStatus) {
      seedStatus.textContent = `Seed ${sim.params.seed}`;
    }
  };

  const updateCodeOutput = () => {
    const codeEl = doc.getElementById('branching_code_output');
    if (!codeEl) return;
    const text = branchingCodeString(sim.params);
    if (text !== lastCodeText) {
      codeEl.textContent = text;
      lastCodeText = text;
    }
  };

  const statsEl = doc.getElementById('branchStats');
  /** @param {boolean} [force] */
  const updateStats = (force = false) => {
    const now = performance.now();
    if (!force && now - lastStatsUpdateMs < 120) return;
    lastStatsUpdateMs = now;
    const isComparing = Boolean(compareSim && sim.params.compareNoise !== 'off');
    const refusal = sim.refusal ?? (isComparing ? compareSim?.refusal ?? null : null);
    if (refusal !== lastRefusal) {
      lastRefusal = refusal;
      if (refusal) console.warn(`Branching parameters were rejected: ${refusal}.`);
    }
    if (!statsEl) return;
    const s = sim.getStats();
    if (!s) return;
    const refusalPrefix = refusal ? `params rejected (${refusal}) · ` : '';
    const modeLabel = `${refusalPrefix}${s.activeTips} ${s.activeTips === 1 ? 'tip' : 'tips'}`;
    const splitSuffix = isComparing ? ' · 2× split' : '';
    const text = `${modeLabel} · ${s.liveNodes.toLocaleString('en-US')} nodes · depth ${s.maxGeneration + 1} · ${s.simTimeSec.toFixed(1)}s${splitSuffix}`;
    if (text !== lastStatsText) {
      statsEl.textContent = text;
      lastStatsText = text;
    }
  };

  const syncAllControls = (announceSeed = false) => {
    const p = sim.params;
    for (const key of /** @type {BranchSliderKey[]} */ (Object.keys(SLIDER_SPECS))) {
      const handle = sliderHandles[key];
      if (!handle) continue;
      handle.setValue(p[key]);
      handle.setReadout(p[key]);
    }
    for (const { id, key } of SELECT_BINDINGS) {
      const select = /** @type {HTMLSelectElement|null} */ (doc.getElementById(id));
      if (select) select.value = p[key];
    }
    for (const { id, key } of SWITCH_BINDINGS) {
      const btn = doc.getElementById(id);
      if (btn) syncSwitchState(btn, p[key]);
    }
    for (const btn of presetButtons) {
      const isSelected = btn.dataset.preset === activePresetId;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    }
    if (presetSelect) presetSelect.value = activePresetId;
    syncSeedControls(announceSeed);
    syncPlayPauseButton();
    syncControlAvailability();
    syncViewportChrome();
    updateCodeOutput();
  };

  const removeCopy = wireCopyBlock({
    source: doc.getElementById('branching_code_output'),
    button: doc.getElementById('copy_code_button'),
    prompt: doc.getElementById('copy_code_prompt'),
    block: doc.getElementById('code_pre_block'),
  });
  cleanups.push(removeCopy);

  if (compareSim && sim.params.compareNoise !== 'off') {
    regrowSynchronized();
  }
  syncAllControls();
  updateStats(true);

  const tick = () => updateStats(false);

  const dispose = () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      fn?.();
    }
    sim.dispose?.();
    compareSim?.dispose?.();
  };

  return {
    tick,
    isPaused: () => paused,
    dispose,
  };
}
