/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { FPS } from '../renderer/frame_constants.js';
import { PovSweep } from '../renderer/pov_sweep.js';
import { MAX_DISPLAY_CAP_PERCENT, createDisplayCapsBinding } from '../renderer/display_caps.js';
import { createPoleLodBinding } from '../renderer/pole_lod.js';
import { describeBy } from '../shared/aria_description.js';

/**
 * Binds display controls and replays their state when the engine becomes ready.
 * @param {object} deps
 * @param {import('../ui/gui.js').GUI} deps.gui - View GUI.
 * @param {import('../renderer/driver.js').Daydream} deps.driver - Renderer.
 * @param {import('../engine/engine_host.js').EngineHost} deps.host - Engine and active adapter.
 * @param {Pick<import('../segments/segment_controller.js').SegmentController,
 *   'setTemporalSampling'|'setPoleLod'|'setDisplayCaps'>} deps.segments - Worker-pool display controls.
 * @param {() => boolean} [deps.canApply] - Whether bridge calls are safe.
 * @param {() => void} [deps.onGeometryChange] - Restores preview state after a geometry change.
 * @returns {{replay: () => boolean, applyPending: () => void, finishColumnDefaults: () => void,
 *   columnDefaultsReady: () => boolean}} Startup replay, paused edits and column-default coordination.
 */
export function createViewDisplayControls({
  gui, driver, host, segments, onGeometryChange, canApply = () => true,
}) {
  let columnDefaultsReady = false;
  /** @type {Set<() => void>} */
  const pending = new Set();
  const deferChanges = () => driver.paused && host.adapter !== null;
  /** @param {() => void} apply */
  const applyOrDefer = (apply) => {
    if (!canApply()) return;
    if (deferChanges()) pending.add(apply);
    else {
      pending.delete(apply);
      apply();
    }
    driver.invalidate();
  };
  gui.add(driver, 'labelAxes').name('Show Axes').onChange(() => driver.invalidate());
  gui.add(driver, 'cullBackSphere').name('Cull Back Sphere').onChange(() => driver.invalidate());
  gui.add(driver, 'showPip').name('Show PiP').onChange(() => driver.invalidate());
  const doc = gui.domElement.ownerDocument;
  const reducedMotion = doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const povFidelity = /** @type {import('lil-gui').BooleanController} */ (reducedMotion
    ? gui.addUnhydrated(driver, 'povFidelity')
    : gui.add(driver, 'povFidelity'));
  povFidelity.name(`POV fidelity (${FPS} Hz)`);
  const warning = doc.createElement('div');
  warning.id = 'pov-fidelity-warning';
  warning.textContent = `POV fidelity flickers ${FPS} times a second and may affect people with photosensitive epilepsy.`;
  gui.appendElement(warning);
  describeBy(povFidelity.$input, warning.id);
  const povResponse = gui.add(driver, 'povResponseScale',
    PovSweep.MIN_RESPONSE_SCALE, PovSweep.MAX_RESPONSE_SCALE, 0.05).name('Response timescale');
  const armPositions = gui.add(driver, 'showSweepBoundary').name('Show arm positions');
  const syncPovControls = () => {
    for (const control of [povResponse, armPositions]) {
      if (driver.povFidelity) control.enable();
      else control.disable();
    }
  };
  const applyTemporalSampling = () => {
    host.engine?.setTemporalSampling(driver.povFidelity);
    segments.setTemporalSampling(driver.povFidelity);
  };
  povFidelity.onChange(() => {
    if (deferChanges() && driver.povFidelity) driver.resetPovNow();
    applyOrDefer(applyTemporalSampling);
    syncPovControls();
  });
  povResponse.onChange(() => driver.invalidate());
  armPositions.onChange(() => driver.invalidate());
  syncPovControls();
  /** @type {boolean|null} */
  let initialColumnOverride = null;
  let columnOverrideChanged = false;
  const finishColumnDefaults = () => {
    if (initialColumnOverride !== null && host.engine && !columnOverrideChanged) {
      driver.noBlackColumns = initialColumnOverride;
      driver.invalidate();
    }
    columnDefaultsReady = true;
  };
  gui.add(driver, 'noBlackColumns').name('No black columns').listen().onChange((/** @type {boolean} */ value) => {
    if (!host.engine) initialColumnOverride = value;
    else columnOverrideChanged = true;
    driver.invalidate();
  });

  const poleLod = createPoleLodBinding({
    getEngine: () => host.engine,
    onChange: () => driver.invalidate(),
  });
  const applyPoleLod = () => {
    const {poleLod: value} = poleLod.state;
    poleLod.apply(value);
    segments.setPoleLod(value);
  };
  gui.add(poleLod.state, 'poleLod', 0, 2, 0.05).name('Pole LOD (next frame)')
    .onChange(() => applyOrDefer(applyPoleLod));

  const displayCaps = createDisplayCapsBinding({
    getEngine: () => host.engine,
    onChange: (geometry) => {
      const changed = driver.DISPLAY_NORTH_PHI !== geometry.DISPLAY_NORTH_PHI
        || driver.DISPLAY_SOUTH_PHI !== geometry.DISPLAY_SOUTH_PHI;
      driver.setDisplayGeometry(geometry);
      if (changed) onGeometryChange?.();
      host.invalidateView();
      segments.setDisplayCaps(displayCaps.state.topCap, displayCaps.state.bottomCap);
      if (host.adapter) {
        host.refresh();
        driver.resetPovOnNextFrame();
      }
    },
  });
  let acceptedCaps = { ...displayCaps.state };
  /** @type {import('lil-gui').Controller[]} */
  const capControls = [];
  const rejectDisplayCaps = () => {
    Object.assign(displayCaps.state, acceptedCaps);
    for (const control of capControls) control.updateDisplay();
    throw new Error('Engine rejected display cap settings.');
  };
  const applyDisplayCaps = () => {
    if (!displayCaps.apply()) rejectDisplayCaps();
    acceptedCaps = { ...displayCaps.state };
    if (!host.engine) segments.setDisplayCaps(displayCaps.state.topCap, displayCaps.state.bottomCap);
  };
  const editDisplayCaps = () => {
    if (!displayCaps.valid()) rejectDisplayCaps();
    applyOrDefer(applyDisplayCaps);
  };
  capControls.push(gui.add(displayCaps.state, 'topCap', 0, MAX_DISPLAY_CAP_PERCENT, 0.1)
    .name('Top cap (%, next frame)').onChange(editDisplayCaps));
  capControls.push(gui.add(displayCaps.state, 'bottomCap', 0, MAX_DISPLAY_CAP_PERCENT, 0.1)
    .name('Bottom cap (%, next frame)').onChange(editDisplayCaps));

  return {
    replay() {
      poleLod.replay();
      return displayCaps.replay();
    },
    applyPending() {
      for (const apply of pending) {
        pending.delete(apply);
        apply();
      }
    },
    finishColumnDefaults,
    columnDefaultsReady: () => columnDefaultsReady,
  };
}
