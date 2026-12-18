/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

// Page entry module; importing bootstrap.js alone does not start the simulator.
import '../shared/wasm_build_badge.js';
import { bootstrap } from './bootstrap.js';

void bootstrap();
