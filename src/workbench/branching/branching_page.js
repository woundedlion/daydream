/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Page entry module for tools/branching.html.
 */

import { bootstrapTool } from '../shared.js';
import { onPageTeardown } from '../../shared/page_lifecycle.js';
import { BranchingSimulator } from './branching_sim.js';
import { createBranchingScene } from './branching_scene.js';
import { createBranchingController } from './branching_controller.js';

const init = () => {
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const sim = new BranchingSimulator();
  /** @type {ReturnType<typeof createBranchingController>|null} */
  let controller = null;

  const scene = createBranchingScene(sim, {
    onFrame: (dt) => controller?.tick(dt),
  });

  controller = createBranchingController(sim, {
    syncScene: () => scene.syncGpuState(),
    resetCamera: () => scene.resetCamera(),
    reducedMotion,
  });

  onPageTeardown(() => {
    controller?.dispose();
    scene.dispose();
  });
};

bootstrapTool(init, 'Branching tool');
