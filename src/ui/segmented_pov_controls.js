/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * The Segmented POV panel: the folder, its Enabled toggle and Segments slider,
 * and the device-bounded spawn callback they drive.
 */

import { MOBILE_MEDIA_QUERY } from "../shared/layout.js";
import { pageWarmer } from "../segments/module_warmer.js";
import {
  createSegmentSpawnGuard,
  createSegmentedFallback,
  maxSegmentCount,
} from "../segments/segment_policy.js";

/**
 * Creates the worker-pool spawn callback from live layout and count state.
 * @param {Pick<import('../segments/segment_controller.js').SegmentController, 'create'>} segments - Segment controller receiving the bounded count.
 * @param {() => number} requestedCount - Current GUI-requested segment count.
 * @param {Navigator | {deviceMemory?: number}} nav - Source of the device hint.
 * @param {() => boolean} isMobile - Current layout state.
 * @returns {() => void} A callback that creates the bounded pool.
 */
export function createSegmentPoolSpawner(segments, requestedCount, nav, isMobile) {
  return () => segments.create(
    Math.min(requestedCount(), maxSegmentCount(nav, isMobile())));
}

/**
 * Build the Segmented POV controls: the folder, its Enabled toggle and Segments
 * slider, the spawn guard they drive, and the fallback a failed spawn or
 * teardown runs.
 *
 * @param {Object} deps - Injected app collaborators.
 * @param {{addFolder: (title: string) => *}} deps.gui - The global GUI root the
 *   folder is added under.
 * @param {import('../segments/segment_controller.js').SegmentController} deps.segments - The SegmentController the controls drive.
 * @param {Navigator | {deviceMemory?: number}} deps.nav - Source of the device hint.
 * @param {Window | typeof globalThis} [deps.win] - Window supplying the page layout media query.
 * @param {(message: string) => void} deps.showNotice - Owner-tagged sink for the
 *   fallback report.
 * @returns {ReturnType<typeof createSegmentSpawnGuard> & {dispose: () => void}} The spawn guard plus dispose(),
 *   which page teardown runs to detach the layout listener and strand pending spawns.
 */
export function createSegmentedPovControls({
  gui,
  segments,
  nav,
  win = globalThis,
  showNotice,
}) {
  // The folder name and segmented/segments properties form shared URL keys
  // (view.Segmented POV.<prop>); boundaries is session-only.
  const segFolder = gui.addFolder('Segmented POV');
  segFolder.close();
  const layout = win.matchMedia?.(MOBILE_MEDIA_QUERY);
  const isMobile = () => layout?.matches ?? false;
  const segmentMax = () => maxSegmentCount(nav, isMobile());
  /** @param {number} max */
  const segmentLabel = (max) => {
    if (max === 2) return 'Segments (max 2, sim only)';
    if (max < 6) return `Segments (max ${max}, 2 = sim only)`;
    return 'Segments (2, 6 = sim only)';
  };
  const segMax = segmentMax();
  const segState = {
    segmented: segments.active,
    segments: Math.min(segments.count, segMax),
    boundaries: segments.showBoundaries,
  };
  // Requested size; segments.count follows the live pool and lags this across
  // the warmModules() await.
  let segCount = segState.segments;
  // Unset until after the Enabled toggle, whose deep-linked handler may call syncSegmentCount.
  /** @type {{updateDisplay: () => void, setValue: (value: number) => void, onChange: Function, max?: (value: number) => *, name: (label: string) => *}} */
  let segCountCtrl;
  const syncSegmentCount = () => {
    const live = segments.count;
    if (!segCountCtrl || !Number.isFinite(live) || live === segCount) return;
    segCount = live;
    segCountCtrl.setValue(live);
  };
  const segSpawn = createSegmentSpawnGuard({
    warmModules: () => pageWarmer.warm(),
    spawn: createSegmentPoolSpawner(
      segments, () => segCount, nav, isMobile),
    isActive: () => segments.active,
  });
  // Assigned before its handler is wired: a deep-linked `segmented` replays the
  // handler synchronously at registration, and a throw reaches showToggle.
  /** @type {{setValue: (value: boolean) => void, onChange: Function}} */
  let segEnabledCtrl;
  const segmentedFailed = createSegmentedFallback({
    segments,
    strand: () => segSpawn.strand(),
    showNotice,
    // No-ops when the toggle is already false.
    showToggle: (on) => segEnabledCtrl.setValue(on),
  });
  segEnabledCtrl = segFolder.add(segState, 'segmented').name('Enabled');
  segEnabledCtrl.onChange(async (/** @type {boolean} */ v) => {
    try {
      segments.active = v;
      if (v) {
        if (await segSpawn.respawn()) syncSegmentCount();
      } else {
        segSpawn.strand();
        segments.destroy();
      }
    } catch (e) {
      segmentedFailed(v ? 'enable' : 'teardown', e);
    }
  });
  segCountCtrl = (segMax === 2
    ? segFolder.add(segState, 'segments', [2])
    : segFolder.add(segState, 'segments', 2, segMax, 2)).name(segmentLabel(segMax));
  segCountCtrl.onChange(async (/** @type {number} */ v) => {
    // A reconcile writes the value the handler already acted on.
    if (v === segCount) return;
    try {
      segCount = v;
      if (segments.active && await segSpawn.respawn()) syncSegmentCount();
    } catch (e) {
      segmentedFailed('resize', e);
    }
  });
  segFolder.addSession(segState, 'boundaries').name('Show Boundaries').onChange((/** @type {boolean} */ v) => {
    segments.showBoundaries = v;
  });
  const layoutChanged = () => {
    const max = segmentMax();
    segCountCtrl.max?.(max);
    segCountCtrl.name(segmentLabel(max)).updateDisplay();
    if (segCount > max) segCountCtrl.setValue(max);
  };
  layout?.addEventListener?.('change', layoutChanged);
  return { ...segSpawn, dispose: () => {
    layout?.removeEventListener?.('change', layoutChanged);
    segSpawn.strand();
  } };
}
