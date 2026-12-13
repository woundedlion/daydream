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
  const [{ BranchingSimulator }, { default: createModule }] = await Promise.all([
    import('./branching_sim.js'),
    import('../../../generated/holosphere_wasm.js'),
  ]);
  const [primary, secondary] = await Promise.all([createModule(), createModule()]);
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const storage = resolveBranchingStorage(window);
  const saved = loadSavedBranchingState(storage);
  const sim = new BranchingSimulator(primary, saved?.params);
  const compareSim = new BranchingSimulator(secondary, comparisonParams(sim.params));
  const scene = createBranchingScene(sim, compareSim);
  const controller = createBranchingController(sim, {
    compareSim,
    syncScene: scene.sync,
    stepFrame: scene.stepFrame,
    resetCamera: scene.resetCamera,
    storage,
    initialPresetId: saved ? saved.activePresetId : BRANCHING_PRESETS[0].id,
    reducedMotion,
  });

  scene.start(controller);
  onPageTeardown(() => {
    scene.dispose();
    controller.dispose();
  });
};

bootstrapTool(init, 'Branching tool');
