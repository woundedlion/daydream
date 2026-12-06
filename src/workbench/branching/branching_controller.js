/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Interactive controls, presets, keyboard shortcuts, telemetry readout, and C++
 * export wiring for tools/branching.html.
 */

import { wireCopyBlock } from '../../shared/clipboard.js';
import { createSlider } from '../../shared/slider.js';
import {
  BRANCHING_PRESETS,
  PALETTES,
  SLIDER_SPECS,
  branchingCodeString,
} from './branching_sim.js';

/** @typedef {import('./branching_sim.js').BranchingParams} BranchingParams */
/** @typedef {import('./branching_sim.js').BranchSliderKey} BranchSliderKey */

/** @type {Array<{id: string, key: 'fadeEnabled'|'animateNoise'|'showNoiseField'|'showTips'|'showWireframe'|'autoRotate'}>} */
const SWITCH_BINDINGS = [
  { id: 'toggleFade', key: 'fadeEnabled' },
  { id: 'toggleAnimateNoise', key: 'animateNoise' },
  { id: 'toggleNoiseBackdrop', key: 'showNoiseField' },
  { id: 'toggleTips', key: 'showTips' },
  { id: 'toggleWireframe', key: 'showWireframe' },
  { id: 'toggleRotate', key: 'autoRotate' },
];

/** @type {Array<{id: string, key: 'growthMode'|'space'|'rootLayout'|'midpointMode'|'fadeCurve'|'noiseType'|'steeringMode'|'colorMode'|'palette'}>} */
const SELECT_BINDINGS = [
  { id: 'growthModeSelect', key: 'growthMode' },
  { id: 'spaceSelect', key: 'space' },
  { id: 'rootLayoutSelect', key: 'rootLayout' },
  { id: 'midpointModeSelect', key: 'midpointMode' },
  { id: 'fadeCurveSelect', key: 'fadeCurve' },
  { id: 'noiseTypeSelect', key: 'noiseType' },
  { id: 'steeringModeSelect', key: 'steeringMode' },
  { id: 'colorModeSelect', key: 'colorMode' },
  { id: 'paletteSelect', key: 'palette' },
];

/**
 * Mounts and wires the DOM controls for the Fractal Branching tool.
 * @param {import('./branching_sim.js').BranchingSimulator} sim
 * @param {{
 *   syncScene: () => void,
 *   resetCamera: () => void,
 *   doc?: Document,
 *   win?: Window & typeof globalThis,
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
    syncScene,
    resetCamera,
    doc = document,
    win = window,
    reducedMotion = false,
  } = deps;

  let paused = reducedMotion;
  let activePresetId = BRANCHING_PRESETS[0].id;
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
    if (!sim.applyPreset(id)) return;
    activePresetId = id;
    syncAllControls();
    syncScene();
    updateStats(true);
  };

  for (const key of /** @type {BranchSliderKey[]} */ (Object.keys(SLIDER_SPECS))) {
    const containerId = `${key}_container`;
    if (!doc.getElementById(containerId)) continue;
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
      sim.setParams(/** @type {Partial<BranchingParams>} */ ({ [key]: value }));
      if (key === 'subdivisions' || key === 'rootCount') syncControlAvailability();
      syncScene();
      updateCodeOutput();
      updateStats(true);
    });
  }

  for (const { id, key } of SELECT_BINDINGS) {
    const select = /** @type {HTMLSelectElement|null} */ (doc.getElementById(id));
    if (!select) continue;
    listen(select, 'change', () => {
      clearPresetSelection();
      /** @type {Partial<BranchingParams>} */
      const patch = { [key]: /** @type {any} */ (select.value) };
      if (key === 'midpointMode' && sim.params.subdivisions === 0) {
        patch.subdivisions = 4;
      }
      sim.setParams(patch);
      if (patch.subdivisions !== undefined) {
        sliderHandles.subdivisions?.setValue(sim.params.subdivisions);
        sliderHandles.subdivisions?.setReadout(sim.params.subdivisions);
      }
      syncControlAvailability();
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
      sim.setParams(/** @type {Partial<BranchingParams>} */ ({ [key]: nextVal }));
      syncSwitchState(btn, sim.params[key]);
      syncControlAvailability();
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
   * Disables controls that do not participate in the active growth, fadeout,
   * seed-geometry, or midpoint-subdivision configuration.
   */
  const syncControlAvailability = () => {
    const p = sim.params;
    const isInstant = p.growthMode === 'instant';
    const isContinuous = p.growthMode === 'continuous';
    const hasMidpoint = p.subdivisions > 0;
    const isFixedEdgeSeed = p.rootLayout === 'loop' || p.rootLayout === 'cage';

    setSliderDisabled('spawnRate', !isContinuous);
    setSliderDisabled('growthSpeed', isInstant);
    setSliderDisabled('speedDecay', isInstant);
    setSliderDisabled('maxActiveTips', isInstant);
    setSliderDisabled('fadeDuration', !p.fadeEnabled);
    setSliderDisabled('depthFadeScale', !p.fadeEnabled);
    setSliderDisabled('noiseSpeed', !p.animateNoise);

    setSliderDisabled('jaggedness', !hasMidpoint);
    setSliderDisabled('roughness', !hasMidpoint);
    setSliderDisabled('midpointForkChance', !hasMidpoint);
    setSliderDisabled('midpointBias', !hasMidpoint);

    setSliderDisabled('rootCount', p.rootLayout === 'cage');
    setSliderDisabled('splitInterval', isFixedEdgeSeed);
    setSliderDisabled('maxDepth', isFixedEdgeSeed);

    const fadeCurveSelect = /** @type {HTMLSelectElement|null} */ (doc.getElementById('fadeCurveSelect'));
    if (fadeCurveSelect) fadeCurveSelect.disabled = !p.fadeEnabled;

    const toggleTips = doc.getElementById('toggleTips');
    if (toggleTips && 'disabled' in toggleTips) {
      /** @type {HTMLButtonElement} */ (toggleTips).disabled = isInstant;
    }
  };

  /**
   * @param {BranchSliderKey} key
   * @param {boolean} disabled
   */
  const setSliderDisabled = (key, disabled) => {
    const handle = sliderHandles[key];
    if (!handle) return;
    handle.slider.disabled = disabled;
    const container = doc.getElementById(`${key}_container`);
    container?.classList.toggle('opacity-50', disabled);
  };

  const playPauseBtn = doc.getElementById('playPauseBtn');
  const stepBtn = doc.getElementById('stepBtn');
  const regrowBtn = doc.getElementById('regrowBtn');
  const reseedBtn = doc.getElementById('reseedBtn');
  const resetCameraBtn = doc.getElementById('resetCameraBtn');
  const seedReadout = doc.getElementById('seedReadout');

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
    syncScene();
    updateStats(true);
  };

  listen(stepBtn, 'click', () => {
    stepOnce();
  });

  listen(regrowBtn, 'click', () => {
    sim.regrow({ warmupSeconds: paused && sim.params.growthMode !== 'instant' ? 0.45 : 0 });
    syncScene();
    updateStats(true);
  });

  listen(reseedBtn, 'click', () => {
    sim.reseed();
    syncSeedReadout();
    updateCodeOutput();
    syncScene();
    updateStats(true);
  });

  listen(resetCameraBtn, 'click', () => resetCamera());

  const onKeyDown = (/** @type {Event} */ rawEvent) => {
    const event = /** @type {KeyboardEvent} */ (rawEvent);
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = /** @type {HTMLElement|null} */ (event.target);
    const tag = target?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (event.key === ' ' && tag !== 'BUTTON') {
      event.preventDefault();
      setPaused(!paused);
    } else if ((event.key === 'r' || event.key === 'R') && tag !== 'BUTTON') {
      event.preventDefault();
      sim.regrow({ warmupSeconds: paused && sim.params.growthMode !== 'instant' ? 0.45 : 0 });
      syncScene();
      updateStats(true);
    } else if (event.key === '.' && paused) {
      event.preventDefault();
      stepOnce();
    }
  };
  listen(win, 'keydown', onKeyDown);

  const syncSeedReadout = () => {
    if (seedReadout) seedReadout.textContent = `Seed ${sim.params.seed}`;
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
      ? 'Instant'
      : `${s.activeTips} tips`;
    const text = `${modeLabel} · ${s.liveSegments.toLocaleString('en-US')} segs · depth ${s.maxGenerationReached} · field ${s.noiseTime.toFixed(1)}`;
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
    syncSeedReadout();
    syncPlayPauseButton();
    syncControlAvailability();
    updateCodeOutput();
  };

  const removeCopy = wireCopyBlock({
    source: doc.getElementById('branching_code_output'),
    button: doc.getElementById('copy_code_button'),
    prompt: doc.getElementById('copy_code_prompt'),
    block: doc.getElementById('code_pre_block'),
  });
  cleanups.push(removeCopy);

  syncAllControls();
  updateStats(true);

  /** @param {number} dt */
  const tick = (dt) => {
    if (!paused) {
      sim.step(dt);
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
