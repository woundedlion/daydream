/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import { Daydream } from '../../renderer/driver.js';
import { GUI } from '../../ui/gui.js';
import { createViewDisplayControls } from '../../app/view_display_controls.js';
import { DEFAULT_RESOLUTION, resolutionPresets } from '../../effects/effect_roster.js';
import { offeredResolutions } from '../../effects/effect_sequencing.js';
import { repointDisplayAliases } from '../../engine/display_aliases.js';

/** @typedef {import('./branching_sim.js').BranchingSimulator} BranchingSimulator */

/** @param {BranchingSimulator} sim @param {string} id */
function createPane(sim, id) {
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById(id));
  const driver = new Daydream({ canvas, pipOnRight: true });
  const { host } = sim;
  const display = /** @type {import('../../engine/display_aliases.js').DisplayDriver} */ (driver);
  host.onViewRefreshed = (view) => repointDisplayAliases(display, view);
  host.adapter = {
    drawFrame: () => sim.drawFrame(driver.presentation.interval),
    refreshPixelView: () => host.refresh(),
    getArenaMetrics: () => sim.engine.getArenaMetrics(),
    sync() {},
    captureReady: (advanced) => Boolean(advanced),
    retainsDisplay: () => false,
  };
  /** @param {number} seconds */
  const warmup = (seconds) => {
    const frames = Math.round(seconds / driver.frameInterval);
    for (let frame = 1; frame < frames; frame++) {
      driver.presentation.present(driver.frameInterval, true);
      sim.drawFrame(driver.presentation.interval);
    }
    driver.clock.reset();
  };
  let generation = -1;
  const sync = () => {
    if (generation !== sim.generation) {
      generation = sim.generation;
      driver.resetPresentationTime();
      if (driver.paused) warmup(0.45);
      driver.resetPovOnNextFrame();
      driver.stepOnce();
    }
    driver.invalidate();
  };
  /** @param {string} label */
  const resize = (label) => {
    const size = resolutionPresets[label];
    if (size.w !== driver.W || size.h !== driver.H || !driver.dotMesh) {
      if (generation !== -1) sim.setResolution(size);
      driver.updateResolution(size.w, size.h, size.dotSize);
      host.refresh();
      sync();
    }
  };
  driver.setStrobeColumns(sim.engine.strobeColumns());
  resize(DEFAULT_RESOLUTION);
  return { driver, adapter: host.adapter, sync, resize, warmup };
}

/** @param {Daydream} from @param {Daydream} to */
function linkOrbit(from, to) {
  const copy = () => {
    if (from.canvasParent.hidden || to.canvasParent.hidden) return;
    to.camera.position.copy(from.camera.position);
    to.camera.quaternion.copy(from.camera.quaternion);
    to.controls.target.copy(from.controls.target);
    to.invalidate();
  };
  from.controls.addEventListener('change', copy);
  return () => from.controls.removeEventListener('change', copy);
}

/** @param {BranchingSimulator} sim @param {BranchingSimulator} compareSim */
export function createBranchingScene(sim, compareSim) {
  const main = createPane(sim, 'threeCanvas');
  const other = createPane(compareSim, 'compareCanvas');
  const driver = main.driver;
  const peer = other.driver;
  const unlinkMain = linkOrbit(driver, peer);
  const unlinkPeer = linkOrbit(peer, driver);
  const gui = new GUI({ autoPlace: false, title: 'View' }, 'view');
  document.getElementById('branchView')?.appendChild(gui.domElement);
  const { labels } = offeredResolutions(resolutionPresets,
    sim.module.HolosphereEngine.getSupportedResolutions());
  gui.addSession({ resolution: DEFAULT_RESOLUTION }, 'resolution', labels)
    .name('Resolution').onChange((/** @type {string} */ label) => {
      main.resize(label);
      other.resize(label);
    });

  const views = createViewDisplayControls({
    gui, driver, host: sim.host,
    segments: {
      setTemporalSampling: (value) => compareSim.engine.setTemporalSampling(value),
      setPoleLod: (value) => compareSim.engine.setPoleLod(value),
      setDisplayCaps(top, bottom) {
        if (!compareSim.engine.setDisplayCaps(top, bottom))
          throw new Error('Comparison engine rejected display caps');
        const changed = peer.DISPLAY_NORTH_PHI !== driver.DISPLAY_NORTH_PHI
          || peer.DISPLAY_SOUTH_PHI !== driver.DISPLAY_SOUTH_PHI;
        peer.setDisplayGeometry(driverGeometry(driver));
        if (changed) {
          compareSim.regrow();
          other.sync();
        }
      },
    },
    onGeometryChange() {
      sim.regrow();
      main.sync();
    },
  });
  views.replay();
  views.finishColumnDefaults();
  for (const pane of [sim, compareSim]) {
    pane.engine.setTemporalSampling(driver.povFidelity);
    pane.engine.setPoleLod(sim.engine.getPoleLod());
  }

  const comparing = () => sim.params.compareNoise !== 'off';
  const sync = () => {
    const split = comparing();
    if (peer.canvasParent.hidden === split) {
      peer.canvasParent.hidden = !split;
      driver.setCanvasSize();
      if (split) {
        peer.setCanvasSize();
        peer.camera.position.copy(driver.camera.position);
        peer.controls.target.copy(driver.controls.target);
        peer.controls.update();
      }
    }
    peer.paused = driver.paused;
    main.sync();
    if (split) other.sync();
  };
  const stepFrame = () => {
    driver.stepOnce();
    if (comparing()) peer.stepOnce();
  };
  /** @param {{isPaused: () => boolean, tick: () => void}} controller */
  const start = (controller) => {
    sync();
    main.warmup(1);
    if (comparing()) other.warmup(1);
    driver.startFrameLoop(() => {
      if (document.hidden || driver.contextLost || (comparing() && peer.contextLost)) return;
      driver.paused = controller.isPaused();
      if (peer.paused !== driver.paused) {
        peer.paused = driver.paused;
        peer.invalidate();
      }
      if (!driver.paused || driver.stepFrames) views.applyPending();
      if (comparing()) {
        for (const key of /** @type {const} */ (['labelAxes', 'showPip', 'cullBackSphere',
          'noBlackColumns', 'povFidelity', 'showSweepBoundary'])) {
          if (peer[key] !== driver[key]) {
            peer[key] = driver[key];
            peer.invalidate();
          }
        }
        if (peer.povResponseScale !== driver.povResponseScale) {
          peer.povResponseScale = driver.povResponseScale;
          peer.invalidate();
        }
      }
      driver.render(main.adapter);
      if (comparing()) peer.render(other.adapter, driver.clock.getDelta());
      controller.tick();
    });
  };

  return {
    start, sync, stepFrame,
    resetCamera: () => driver.viewReset?.reset(),
    dispose() {
      unlinkMain();
      unlinkPeer();
      gui.destroy();
      peer.dispose();
      driver.dispose();
    },
  };
}

/** @param {Daydream} driver */
function driverGeometry(driver) {
  return {
    DISPLAY_NORTH_PHI: driver.DISPLAY_NORTH_PHI,
    DISPLAY_SOUTH_PHI: driver.DISPLAY_SOUTH_PHI,
  };
}
