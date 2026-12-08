/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** Simulation frames per second. */
export { FPS } from '../../generated/engine_contract.mjs';
import { FPS } from '../../generated/engine_contract.mjs';

/** Per-frame time (ms) above which a frame or segment is flagged as slow. */
export const SLOW_FRAME_MS = 1000 / FPS;

/** Phantasm LED lattice and dot radius in simulator units. */
export const PHANTASM_DISPLAY = { w: 288, h: 144, dotSize: 0.25 };
