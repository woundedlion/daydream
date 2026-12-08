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
import {
  NOISE_LABELS,
  usesAnyNoise,
  usesMultiOctave,
  usesSpatialFrequency,
} from './branching_noise.js';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  MAX_SEED,
  PALETTES,
  SLIDER_SPECS,
  branchingCodeString,
  comparisonParams,
  describeBranchingMode,
  sanitizeBranchingParams,
} from './branching_sim.js';

/** @typedef {import('./branching_sim.js').BranchingParams} BranchingParams */
/** @typedef {import('./branching_sim.js').BranchSliderKey} BranchSliderKey */

export const BRANCHING_STORAGE_KEY = 'daydream:branching:v1';

/** @type {Record<BranchSliderKey, string>} */
const SLIDER_TOOLTIPS = {
  growthSpeed: 'Tip propagation speed along spans and tendrils',
  spawnRate: 'Fresh root structures spawned per second in Continuous mode',
  maxActiveTips: 'Upper cap on simultaneously advancing branch tips',
  fadeDuration: 'Seconds each emitted segment takes to fade out',
  depthFadeScale: 'Lifetime multiplier per branch/fork generation (< 1 fades fine twigs faster)',
  rootCount: 'Independent starting structures grown under the current seed',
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
  tropism: 'Vertical pull toward the north pole (+1) or south pole (-1)',
  noiseSpeed: 'How rapidly the 4D noise field evolves over time',
  noiseDrift: 'Directional advection wind carrying coherent noise across the sphere',
  noiseScale: 'Spatial frequency — higher values make coherent noise vary over shorter distances',
  noiseStrength: 'How strongly the noise field bends tendrils or displaces midpoints',
  octaves: 'Number of FBM harmonic layers accumulated in multi-octave fields',
  lacunarity: 'Frequency multiplier for FBM octaves and midpoint subdivision levels',
  gain: 'Amplitude persistence between successive FBM octaves',
  smoothing: 'Steering inertia and stochastic crackle damping',
  lineWidth: 'Base world-space ribbon width',
  widthTaper: 'Ribbon thinning across deeper branch and fork generations',
  glowIntensity: 'Incandescent core brightness boost',
};

/** @type {Array<{id: string, key: 'fadeEnabled'|'animateNoise'|'showNoiseField'|'showTips'|'showWireframe'|'autoRotate'}>} */
const SWITCH_BINDINGS = [
  { id: 'toggleFade', key: 'fadeEnabled' },
  { id: 'toggleAnimateNoise', key: 'animateNoise' },
  { id: 'toggleNoiseBackdrop', key: 'showNoiseField' },
  { id: 'toggleTips', key: 'showTips' },
  { id: 'toggleWireframe', key: 'showWireframe' },
  { id: 'toggleRotate', key: 'autoRotate' },
];

/** @type {Array<{id: string, key: 'growthMode'|'space'|'rootLayout'|'midpointMode'|'fadeCurve'|'noiseType'|'compareNoise'|'steeringMode'|'colorMode'|'palette'|'renderMode'}>} */
const SELECT_BINDINGS = [
  { id: 'growthModeSelect', key: 'growthMode' },
  { id: 'spaceSelect', key: 'space' },
  { id: 'rootLayoutSelect', key: 'rootLayout' },
  { id: 'midpointModeSelect', key: 'midpointMode' },
  { id: 'fadeCurveSelect', key: 'fadeCurve' },
  { id: 'noiseTypeSelect', key: 'noiseType' },
  { id: 'compareNoiseSelect', key: 'compareNoise' },
  { id: 'steeringModeSelect', key: 'steeringMode' },
  { id: 'colorModeSelect', key: 'colorMode' },
  { id: 'paletteSelect', key: 'palette' },
  { id: 'renderModeSelect', key: 'renderMode' },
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
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 16384) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rawParams = parsed.params && typeof parsed.params === 'object' && !Array.isArray(parsed.params)
      ? parsed.params
      : {};
    const params = sanitizeBranchingParams(BRANCHING_DEFAULTS, rawParams);
    const activePresetId = typeof parsed.activePresetId === 'string' ? parsed.activePresetId : '';
    return { params, activePresetId };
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
    if (serialized.length <= 16384) {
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
 *   resetCamera: () => void,
 *   doc?: Document,
 *   win?: Window & typeof globalThis,
 *   storage?: Pick<Storage, 'getItem'|'setItem'|'removeItem'> | null,
 *   initialPresetId?: string,
 *   reducedMotion?: boolean,
 * }} deps
 * @returns {{
 *   tick: (dt: number) => void,
 *   setPaused: (paused: boolean) => void,
 *   isPaused: () => boolean,
 *   syncAllControls: () => void,
 *   dispose: () => void,
 * }}
 */
export function createBranchingController(sim, deps) {
  const {
    compareSim = null,
    syncScene,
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
  let lastCodeText = '';
  /** @type {Array<() => void>} */
  const cleanups = [];

  /**
   * @param {EventTarget|null} target
   * @param {string} type
   * @param {EventListener} listener
   */
  const listen = (target, type, listener) => {
    if (!target) return;
    target.addEventListener(type, listener);
    cleanups.push(() => target.removeEventListener(type, listener));
  };

  const persist = () => {
    saveBranchingState(storage, sim.params, activePresetId);
  };

  /** @param {number} noiseTime @param {number} warmupSeconds */
  const regrowCompare = (noiseTime, warmupSeconds) => {
    if (!compareSim || sim.params.compareNoise === 'off') return;
    compareSim.params = comparisonParams(sim.params);
    compareSim.noiseTime = noiseTime;
    compareSim.regrow({ warmupSeconds });
  };

  /** Regrows both panes from the same clock and seed. @param {number} warmupSeconds */
  const regrowSynchronized = (warmupSeconds) => {
    const baseNoiseTime = sim.noiseTime;
    sim.regrow({ warmupSeconds });
    regrowCompare(baseNoiseTime, warmupSeconds);
  };

  /**
   * Propagates a parameter patch to `compareSim` when split view is active.
   * @param {Partial<BranchingParams>} patch
   * @param {number} preNoiseTime
   */
  const syncComparePatch = (patch, preNoiseTime) => {
    if (!compareSim || sim.params.compareNoise === 'off') return;
    compareSim.noiseTime = preNoiseTime;
    compareSim.setParams({
      ...patch,
      noiseType: sim.params.compareNoise,
      compareNoise: 'off',
    });
    compareSim.noiseTime = sim.noiseTime;
  };

  const sliderHandles = /** @type {Partial<Record<BranchSliderKey, ReturnType<typeof createSlider>>>} */ ({});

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
    const baseNoiseTime = sim.noiseTime;
    if (!sim.applyPreset(id)) return;
    regrowCompare(baseNoiseTime, sim.params.growthMode === 'instant' ? 0 : 0.45);
    activePresetId = id;
    persist();
    syncAllControls();
    syncScene();
    updateStats(true);
  };

  for (const key of /** @type {BranchSliderKey[]} */ (Object.keys(SLIDER_SPECS))) {
    const containerId = `${key}_container`;
    const containerEl = doc.getElementById(containerId);
    if (!containerEl) continue;
    containerEl.title = SLIDER_TOOLTIPS[key];
    const spec = SLIDER_SPECS[key];
    sliderHandles[key] = createSlider(containerId, {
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
      const scaled = rawValue / spec.scale;
      const value = spec.integer ? Math.round(scaled) : scaled;
      clearPresetSelection();
      const preNoiseTime = sim.noiseTime;
      const patch = /** @type {Partial<BranchingParams>} */ ({ [key]: value });
      sim.setParams(patch);
      syncComparePatch(patch, preNoiseTime);
      syncControlAvailability();
      syncViewportChrome();
      persist();
      syncScene();
      updateCodeOutput();
      updateStats(true);
    });
  }

  for (const { id, key } of SELECT_BINDINGS) {
    const select = /** @type {HTMLSelectElement|null} */ (doc.getElementById(id));
    if (!select) continue;
    listen(select, 'change', () => {
      if (key === 'renderMode') {
        const renderMode = select.value;
        if (renderMode !== 'ribbons' && renderMode !== 'phantasm') {
          select.value = sim.params.renderMode;
          return;
        }
        sim.setParams({ renderMode });
        compareSim?.setParams({ renderMode });
        syncViewportChrome();
        persist();
        syncScene();
        return;
      }
      if (key !== 'compareNoise') clearPresetSelection();
      const prevCompare = sim.params.compareNoise;
      const preNoiseTime = sim.noiseTime;
      /** @type {Partial<BranchingParams>} */
      const patch = { [key]: /** @type {any} */ (select.value) };
      if (key === 'midpointMode' && sim.params.subdivisions === 0) {
        patch.subdivisions = 4;
      }
      sim.setParams(patch);

      if (key === 'compareNoise' && sim.params.compareNoise !== 'off' && sim.params.compareNoise !== prevCompare) {
        regrowSynchronized(sim.params.growthMode === 'instant' ? 0 : 0.35);
      } else if (key === 'noiseType' && sim.params.compareNoise !== 'off') {
        regrowSynchronized(sim.params.growthMode === 'instant' ? 0 : 0.35);
      } else {
        syncComparePatch(patch, preNoiseTime);
      }

      if (patch.subdivisions !== undefined) {
        sliderHandles.subdivisions?.setValue(sim.params.subdivisions);
      }
      syncControlAvailability();
      syncViewportChrome();
      persist();
      syncScene();
      updateCodeOutput();
      updateStats(true);
    });
  }

  for (const { id, key } of SWITCH_BINDINGS) {
    const btn = doc.getElementById(id);
    if (!btn) continue;
    listen(btn, 'click', () => {
      const nextVal = !sim.params[key];
      if (key !== 'autoRotate' && key !== 'showWireframe') clearPresetSelection();
      const preNoiseTime = sim.noiseTime;
      const patch = /** @type {Partial<BranchingParams>} */ ({ [key]: nextVal });
      sim.setParams(patch);
      syncComparePatch(patch, preNoiseTime);
      syncSwitchState(btn, sim.params[key]);
      syncControlAvailability();
      syncViewportChrome();
      persist();
      syncScene();
      updateCodeOutput();
      updateStats(true);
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
   * seed-geometry, midpoint/fork, or noise-basis configuration.
   */
  const syncControlAvailability = () => {
    const p = sim.params;
    const isInstant = p.growthMode === 'instant';
    const isContinuous = p.growthMode === 'continuous';
    const hasMidpoint = p.subdivisions > 0;
    const canSideFork = p.forkDepth > 0;
    const isFixedEdgeSeed = p.rootLayout === 'loop' || p.rootLayout === 'cage';
    const activeKinds = p.compareNoise === 'off'
      ? [p.noiseType]
      : [p.noiseType, p.compareNoise];
    const anyNoise = activeKinds.some(usesAnyNoise);
    const anySpatial = activeKinds.some(usesSpatialFrequency);
    const anyMultiOctave = activeKinds.some(usesMultiOctave);
    const usesLacunarity = anyMultiOctave || (p.subdivisions > 1 && anySpatial);

    setSliderDisabled('spawnRate', !isContinuous);
    setSliderDisabled('growthSpeed', isInstant && !p.fadeEnabled);
    setSliderDisabled('speedDecay', isInstant && !p.fadeEnabled);
    setSliderDisabled('maxActiveTips', isInstant);
    setSliderDisabled('fadeDuration', !p.fadeEnabled);
    setSliderDisabled('depthFadeScale', !p.fadeEnabled);

    setSliderDisabled('noiseSpeed', !p.animateNoise || !anyNoise, !anyNoise);
    setSliderDisabled('noiseStrength', !anyNoise, !anyNoise);
    setSliderDisabled('noiseDrift', !anySpatial, !anySpatial);
    setSliderDisabled('noiseScale', !anySpatial, !anySpatial);
    setSliderDisabled('octaves', !anyMultiOctave, !anyMultiOctave);
    setSliderDisabled('lacunarity', !usesLacunarity, !usesLacunarity);
    setSliderDisabled('gain', !anyMultiOctave, !anyMultiOctave);

    setSliderDisabled('jaggedness', !hasMidpoint);
    setSliderDisabled('roughness', !hasMidpoint);
    setSliderDisabled('midpointBias', !hasMidpoint);
    setSliderDisabled('midpointForkChance', !canSideFork);

    setSliderDisabled('rootCount', p.rootLayout === 'cage');
    setSliderDisabled('splitInterval', isFixedEdgeSeed && p.growthMode !== 'relay');
    setSliderDisabled('maxDepth', isFixedEdgeSeed);

    const fadeCurveSelect = /** @type {HTMLSelectElement|null} */ (doc.getElementById('fadeCurveSelect'));
    if (fadeCurveSelect) fadeCurveSelect.disabled = !p.fadeEnabled;

    const steeringSelect = /** @type {HTMLSelectElement|null} */ (doc.getElementById('steeringModeSelect'));
    if (steeringSelect) steeringSelect.disabled = !anyNoise && p.steeringMode !== 'modulated';

    const toggleTips = doc.getElementById('toggleTips');
    if (toggleTips && 'disabled' in toggleTips) {
      /** @type {HTMLButtonElement} */ (toggleTips).disabled = isInstant;
    }
  };

  const modeNoteEl = doc.getElementById('modeNote');
  const splitDividerEl = doc.getElementById('splitDivider');
  const splitLabelsEl = doc.getElementById('splitLabels');
  const primaryPaneLabelEl = doc.getElementById('primaryPaneLabel');
  const comparePaneLabelEl = doc.getElementById('comparePaneLabel');
  const canvasEl = doc.getElementById('threeCanvas');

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
      comparePaneLabelEl.textContent = `Compare · ${NOISE_LABELS[p.compareNoise]}`;
    }
    if (canvasEl) {
      const label = isComparing && p.compareNoise !== 'off'
        ? `Split 3D comparison: ${NOISE_LABELS[p.noiseType]} vs ${NOISE_LABELS[p.compareNoise]}, seed ${p.seed}; drag to orbit both in lockstep`
        : `Noise-driven fractal and lightning sphere (${NOISE_LABELS[p.noiseType]}, seed ${p.seed}); drag to orbit, Space pauses, R regrows`;
      canvasEl.setAttribute('aria-label', p.renderMode === 'phantasm' ? `Phantasm LED preview. ${label}` : label);
    }
  };

  const playPauseBtn = doc.getElementById('playPauseBtn');
  const stepBtn = doc.getElementById('stepBtn');
  const regrowBtn = doc.getElementById('regrowBtn');
  const reseedBtn = doc.getElementById('reseedBtn');
  const resetDefaultsBtn = doc.getElementById('resetDefaultsBtn');
  const resetCameraBtn = doc.getElementById('resetCameraBtn');
  const seedReadout = doc.getElementById('seedReadout');
  const seedInput = /** @type {HTMLInputElement|null} */ (doc.getElementById('seedInput'));
  const seedStatus = doc.getElementById('seedStatus');

  const syncPlayPauseButton = () => {
    if (!playPauseBtn) return;
    playPauseBtn.textContent = paused ? 'Resume' : 'Pause';
    playPauseBtn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    playPauseBtn.classList.toggle('is-paused', paused);
  };

  /** @param {boolean} nextPaused */
  const setPaused = (nextPaused) => {
    paused = Boolean(nextPaused);
    syncPlayPauseButton();
  };

  listen(playPauseBtn, 'click', () => setPaused(!paused));

  const stepOnce = () => {
    sim.step(1 / 30);
    if (compareSim && sim.params.compareNoise !== 'off') {
      compareSim.step(1 / 30);
    }
    syncScene();
    updateStats(true);
  };

  listen(stepBtn, 'click', () => {
    stepOnce();
  });

  listen(regrowBtn, 'click', () => {
    regrowSynchronized(paused && sim.params.growthMode !== 'instant' ? 0.45 : 0);
    syncScene();
    updateStats(true);
  });

  /**
   * @param {number|undefined} candidateSeed
   * @param {boolean} announce
   */
  const applySeed = (candidateSeed, announce) => {
    const baseNoiseTime = sim.noiseTime;
    const chosen = sim.reseed(candidateSeed);
    if (compareSim && sim.params.compareNoise !== 'off') {
      compareSim.noiseTime = baseNoiseTime;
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
    const cryptoObj = win?.crypto;
    const randomSeed = typeof cryptoObj?.getRandomValues === 'function'
      ? cryptoObj.getRandomValues(new Uint32Array(1))[0]
      : undefined;
    applySeed(randomSeed, true);
  });

  if (seedInput) {
    listen(seedInput, 'input', () => {
      const parsed = Number(seedInput.value);
      if (!Number.isFinite(parsed) || seedInput.value.trim() === '') return;
      const clamped = Math.max(0, Math.min(MAX_SEED, Math.round(Math.abs(parsed))));
      applySeed(clamped, false);
    });
    listen(seedInput, 'change', () => {
      const parsed = Number(seedInput.value);
      const clamped = Number.isFinite(parsed) && seedInput.value.trim() !== ''
        ? Math.max(0, Math.min(MAX_SEED, Math.round(Math.abs(parsed))))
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
    sim.noiseTime = 0;
    activePresetId = BRANCHING_PRESETS[0].id;
    regrowSynchronized(0.45);
    syncAllControls();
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
      setPaused(!paused);
    } else if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      regrowSynchronized(paused && sim.params.growthMode !== 'instant' ? 0.45 : 0);
      syncScene();
      updateStats(true);
    } else if (event.key === '.' && paused) {
      event.preventDefault();
      stepOnce();
    }
  };
  listen(win, 'keydown', onKeyDown);

  /** @param {boolean} [announce=false] */
  const syncSeedControls = (announce = false) => {
    if (seedReadout) seedReadout.textContent = `Seed ${sim.params.seed}`;
    if (seedInput && doc.activeElement !== seedInput) {
      seedInput.value = String(sim.params.seed);
    } else if (seedInput && announce) {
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
    if (!statsEl) return;
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    if (!force && now - lastStatsUpdateMs < 120) return;
    lastStatsUpdateMs = now;
    const s = sim.getStats();
    const modeLabel = sim.params.growthMode === 'instant'
      ? 'Field-Locked'
      : `${s.activeTips} tips`;
    const splitSuffix = compareSim && sim.params.compareNoise !== 'off' ? ' · 2× split' : '';
    const text = `${modeLabel} · ${s.liveSegments.toLocaleString('en-US')} segs · depth ${s.maxGenerationReached} · field ${s.noiseTime.toFixed(1)}${splitSuffix}`;
    if (text !== lastStatsText) {
      statsEl.textContent = text;
      lastStatsText = text;
    }
  };

  const syncAllControls = () => {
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
    syncSeedControls(false);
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
    regrowSynchronized(sim.params.growthMode === 'instant' ? 0 : 0.45);
  }
  syncAllControls();
  updateStats(true);

  /** @param {number} dt */
  const tick = (dt) => {
    if (!paused) {
      sim.step(dt);
      if (compareSim && sim.params.compareNoise !== 'off') {
        compareSim.step(dt);
      }
      updateStats(false);
    }
  };

  const dispose = () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      fn?.();
    }
  };

  return {
    tick,
    setPaused,
    isPaused: () => paused,
    syncAllControls,
    dispose,
  };
}
