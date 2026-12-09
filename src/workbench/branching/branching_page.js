/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Page entry module for tools/branching.html.
 */

import { bootstrapTool } from '../shared.js';
import { onPageTeardown } from '../../shared/page_lifecycle.js';
import { BRANCHING_PRESETS, comparisonParams } from './branching_params.js';
import { createBranchingScene } from './branching_scene.js';
import {
  createBranchingController,
  loadSavedBranchingState,
  resolveBranchingStorage,
} from './branching_controller.js';

const init = async () => {
  const { BranchingSimulator } = await import('./branching_sim.js');
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const storage = resolveBranchingStorage(window);
  const saved = loadSavedBranchingState(storage);
  const sim = new BranchingSimulator(saved?.params);
  const compareSim = new BranchingSimulator(comparisonParams(sim.params));
  /** @type {ReturnType<typeof createBranchingController>|null} */
  let controller = null;

  const scene = createBranchingScene(sim, {
    compareSim,
    onFrame: (dt) => controller?.tick(dt),
  });

  controller = createBranchingController(sim, {
    compareSim,
    syncScene: () => scene.syncGpuState(),
    resetCamera: () => scene.resetCamera(),
    storage,
    initialPresetId: saved ? saved.activePresetId : BRANCHING_PRESETS[0].id,
    reducedMotion,
  });

  onPageTeardown(() => {
    controller?.dispose();
    scene.dispose();
  });
};

bootstrapTool(init, 'Branching tool');
