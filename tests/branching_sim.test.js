import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  BranchingSimulator,
  PALETTES,
  branchingCodeString,
  sanitizeBranchingParams,
} from '../src/workbench/branching/branching_sim.js';

test('sanitizeBranchingParams clamps ranges, rounds integers, and ignores invalid enums', () => {
  const clean = sanitizeBranchingParams(BRANCHING_DEFAULTS, {
    growthMode: /** @type {any} */ ('bogus'),
    space: 'volume',
    rootCount: 99,
    maxDepth: 0,
    childCount: 2.7,
    fadeDuration: -5,
    noiseStrength: Number.NaN,
    seed: -42.6,
    fadeEnabled: false,
    palette: 'plasma',
  });

  assert.equal(clean.growthMode, BRANCHING_DEFAULTS.growthMode);
  assert.equal(clean.space, 'volume');
  assert.equal(clean.rootCount, 16);
  assert.equal(clean.maxDepth, 1);
  assert.equal(clean.childCount, 3);
  assert.equal(clean.fadeDuration, 0.4);
  assert.equal(clean.noiseStrength, BRANCHING_DEFAULTS.noiseStrength);
  assert.equal(clean.seed, 43);
  assert.equal(clean.fadeEnabled, false);
  assert.equal(clean.palette, 'plasma');
  assert.ok(Object.keys(PALETTES).length >= 6);
});

test('continuous branching spawns new roots, splits across depths, and fades old segments out', () => {
  const sim = new BranchingSimulator({
    growthMode: 'continuous',
    rootLayout: 'bipolar',
    rootCount: 4,
    maxDepth: 5,
    childCount: 2,
    splitInterval: 0.12,
    growthSpeed: 1.8,
    spawnRate: 4.0,
    fadeEnabled: true,
    fadeDuration: 0.8,
    depthFadeScale: 0.65,
    animateNoise: true,
    noiseSpeed: 1.1,
  });

  for (let i = 0; i < 40; i++) sim.step(1 / 30);
  const midStats = sim.getStats();
  assert.ok(midStats.liveSegments > 20);
  assert.ok(midStats.maxGenerationReached >= 3);
  assert.ok(midStats.noiseTime > 1.0);

  // Stop further spawning and kill active tips: existing segments must expire past fadeDuration.
  sim.activeTips.length = 0;
  sim.setParams({ spawnRate: 0.2 });
  const beforeFade = sim.getStats().liveSegments;
  assert.ok(beforeFade > 0);
  sim.simTime += 2.0;
  assert.equal(sim.getStats().liveSegments, 0);
});

test('burst mode completes a wave and launches the next wave after fadeout', () => {
  const sim = new BranchingSimulator({
    growthMode: 'burst',
    rootLayout: 'symmetric',
    rootCount: 3,
    maxDepth: 3,
    splitInterval: 0.08,
    growthSpeed: 2.5,
    fadeEnabled: true,
    fadeDuration: 0.6,
  });

  const initialSpawns = sim.spawnCounter;
  let sawQuietBetweenWaves = false;
  let sawNextWave = false;
  for (let i = 0; i < 40; i++) {
    sim.step(0.04);
    if (sim.activeTips.length === 0) sawQuietBetweenWaves = true;
    if (sawQuietBetweenWaves && sim.spawnCounter > initialSpawns && sim.activeTips.length > 0) {
      sawNextWave = true;
      break;
    }
  }
  assert.equal(sawQuietBetweenWaves, true, 'first burst completed all active tips');
  assert.equal(sawNextWave, true, 'burst mode respawned roots after fadeout cooldown');
});

test('instant field-locked mode rebuilds the full tree and morphs smoothly with animated noise', () => {
  const sim = new BranchingSimulator({
    growthMode: 'instant',
    rootLayout: 'equator',
    rootCount: 3,
    maxDepth: 5,
    childCount: 2,
    splitInterval: 0.18,
    noiseType: 'simplex',
    noiseStrength: 1.8,
    animateNoise: true,
    noiseSpeed: 1.2,
  });

  const countBefore = sim.segmentTotal;
  assert.ok(countBefore > 40);
  assert.equal(sim.getStats().maxGenerationReached, 5);
  const snapshotBefore = sim.segEnd.slice(0, 30);

  sim.step(0.25);
  assert.equal(sim.segmentTotal, countBefore);
  const snapshotAfter = sim.segEnd.slice(0, 30);
  assert.notDeepEqual([...snapshotAfter], [...snapshotBefore]);

  // With animateNoise disabled, stepping leaves the instant tree coordinates unchanged.
  sim.setParams({ animateNoise: false });
  const frozen = sim.segEnd.slice(0, 30);
  sim.step(0.25);
  assert.deepEqual([...sim.segEnd.slice(0, 30)], [...frozen]);
});

test('surface mode stays on the unit sphere and volume mode stays bounded inside', () => {
  for (const rootLayout of /** @type {const} */ (['single', 'bipolar', 'equator', 'symmetric', 'scatter'])) {
    const surfaceSim = new BranchingSimulator({
      growthMode: 'instant',
      space: 'surface',
      rootLayout,
      rootCount: 4,
      maxDepth: 4,
      steeringMode: rootLayout === 'bipolar' ? 'align' : 'modulated',
      lateralChance: 0.5,
      terminationChance: 0.2,
      tropism: 0.35,
    });
    assert.ok(surfaceSim.segmentTotal > 0, rootLayout);
    for (let i = 0; i < surfaceSim.segmentTotal; i++) {
      const r = Math.hypot(
        surfaceSim.segEnd[i * 3],
        surfaceSim.segEnd[i * 3 + 1],
        surfaceSim.segEnd[i * 3 + 2],
      );
      assert.ok(Math.abs(r - 1) < 1e-4, `${rootLayout} radius=${r}`);
    }
  }

  const volumeSim = new BranchingSimulator({
    growthMode: 'instant',
    space: 'volume',
    rootLayout: 'symmetric',
    rootCount: 5,
    maxDepth: 5,
    splitInterval: 0.3,
    noiseStrength: 2.0,
  });
  assert.ok(volumeSim.segmentTotal > 0);
  let sawInterior = false;
  for (let i = 0; i < volumeSim.segmentTotal; i++) {
    const r = Math.hypot(
      volumeSim.segEnd[i * 3],
      volumeSim.segEnd[i * 3 + 1],
      volumeSim.segEnd[i * 3 + 2],
    );
    if (r < 0.85) sawInterior = true;
    assert.ok(r <= 1.021, `volume radius=${r}`);
  }
  assert.equal(sawInterior, true);
});

test('presets, reseed, non-positive dt guard, and C++ export work end-to-end', () => {
  const sim = new BranchingSimulator();
  for (const preset of BRANCHING_PRESETS) {
    assert.equal(sim.applyPreset(preset.id), true, preset.id);
    assert.ok(sim.segmentTotal > 0, `${preset.id} produced segments`);
  }
  assert.equal(sim.applyPreset('missing-preset'), false);

  const prevTime = sim.simTime;
  sim.step(0);
  sim.step(-1);
  sim.step(Number.NaN);
  assert.equal(sim.simTime, prevTime);

  const nextSeed = sim.reseed(24680);
  assert.equal(nextSeed, 24680);
  const autoSeed = sim.reseed();
  assert.ok(autoSeed >= 1 && autoSeed <= 999999);

  const code = branchingCodeString(sim.params);
  assert.match(code, /^BranchingParams\{/);
  assert.match(code, new RegExp(`\\.seed = ${autoSeed},`));

  // Cover volume root layouts, zero-seed fallback, deferred instant rebuild, and empty-tip continuous recovery.
  for (const rootLayout of /** @type {const} */ (['single', 'bipolar', 'equator', 'scatter'])) {
    const vol = new BranchingSimulator({ growthMode: 'instant', space: 'volume', rootLayout, rootCount: 3, maxDepth: 2 });
    assert.ok(vol.segmentTotal > 0, `volume ${rootLayout}`);
  }
  sim.setParams({ growthMode: 'instant', seed: 0 }, { rebuildInstant: false });
  assert.equal(sim.params.seed, 1);
  sim.reseed(0);
  assert.equal(sim.params.seed, 1);
  sim.setParams({ growthMode: 'continuous', spawnRate: 0.2 });
  sim.activeTips.length = 0;
  sim.spawnCarry = 0;
  sim.step(0.01);
  assert.ok(sim.activeTips.length > 0);
});
