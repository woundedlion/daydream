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

test('sanitizeBranchingParams clamps unified ranges, rounds integers, and ignores invalid enums', () => {
  const clean = sanitizeBranchingParams(BRANCHING_DEFAULTS, {
    growthMode: /** @type {any} */ ('bogus'),
    midpointMode: /** @type {any} */ ('invalid-rule'),
    space: 'volume',
    rootLayout: 'cage',
    rootCount: 99,
    maxDepth: 0,
    childCount: 2.7,
    branchAngle: 200,
    subdivisions: 12,
    jaggedness: 9,
    roughness: 0.01,
    midpointBias: -2,
    spiral: 5,
    fadeDuration: -5,
    noiseStrength: Number.NaN,
    seed: -42.6,
    fadeEnabled: false,
    palette: 'plasma',
  });

  assert.equal(clean.growthMode, BRANCHING_DEFAULTS.growthMode);
  assert.equal(clean.midpointMode, BRANCHING_DEFAULTS.midpointMode);
  assert.equal(clean.space, 'volume');
  assert.equal(clean.rootLayout, 'cage');
  assert.equal(clean.rootCount, 16);
  assert.equal(clean.maxDepth, 1);
  assert.equal(clean.childCount, 3);
  assert.equal(clean.branchAngle, 160);
  assert.equal(clean.subdivisions, 8);
  assert.equal(clean.jaggedness, 0.65);
  assert.equal(clean.roughness, 0.35);
  assert.equal(clean.midpointBias, -0.35);
  assert.equal(clean.spiral, 1.5);
  assert.equal(clean.fadeDuration, 0.4);
  assert.equal(clean.noiseStrength, BRANCHING_DEFAULTS.noiseStrength);
  assert.equal(clean.seed, 43);
  assert.equal(clean.fadeEnabled, false);
  assert.equal(clean.palette, 'plasma');
  assert.ok(Object.keys(PALETTES).length >= 6);
});

test('progressive midpoint-forked lightning spawns secondary forks as the leader advances and fades forks faster', () => {
  const sim = new BranchingSimulator({
    growthMode: 'burst',
    space: 'surface',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 4,
    midpointMode: 'lightning',
    jaggedness: 0.34,
    roughness: 0.9,
    midpointForkChance: 1.0,
    splitInterval: 1.4,
    growthSpeed: 1.5,
    fadeEnabled: true,
    fadeDuration: 2.0,
    depthFadeScale: 0.4,
    animateNoise: true,
    noiseSpeed: 1.1,
  });

  assert.ok(sim.maxGenerationReached >= 1, 'midpoint forks reached secondary generations');
  assert.ok(sim.getStats().noiseTime > 0);

  // Main channel segments carry depth 0 (energy 1); midpoint forks carry depth >= 1 (lower energy).
  let mainSegs = 0;
  let forkSegs = 0;
  for (let i = 0; i < sim.segmentTotal; i++) {
    const gen = sim.segMeta[i * 4 + 1];
    const energy = sim.segMeta[i * 4 + 2];
    if (gen === 0) {
      mainSegs += 1;
      assert.equal(energy, 1);
    } else {
      forkSegs += 1;
      assert.ok(energy < 1);
    }
  }
  assert.ok(mainSegs > 0);
  assert.ok(forkSegs > 0);

  // Dynamic fadeDuration: shrinking fadeDuration immediately expires older segments without regrowing.
  sim.activeTips.length = 0;
  sim.simTime += 1.1;
  const liveAtTwoSec = sim.getStats().liveSegments;
  assert.ok(liveAtTwoSec > 0 && liveAtTwoSec < sim.segmentTotal, 'fork segments expire ahead of main trunk');
  sim.setParams({ fadeDuration: 0.5 });
  assert.equal(sim.getStats().liveSegments, 0, 'dynamic fadeDuration updates live segment expiry immediately');
});

test('continuous apical and hybrid branching spawns roots, splits across depths, and recovers from empty tips', () => {
  const sim = new BranchingSimulator({
    growthMode: 'continuous',
    rootLayout: 'bipolar',
    rootCount: 4,
    maxDepth: 5,
    subdivisions: 0,
    childCount: 2,
    splitInterval: 0.14,
    growthSpeed: 1.8,
    spawnRate: 4.0,
    spiral: 0.6,
    fadeEnabled: true,
    fadeDuration: 0.8,
    depthFadeScale: 0.65,
    animateNoise: true,
    noiseSpeed: 1.1,
  });

  for (let i = 0; i < 35; i++) sim.step(1 / 30);
  const midStats = sim.getStats();
  assert.ok(midStats.liveSegments > 20);
  assert.ok(midStats.maxGenerationReached >= 3);
  assert.ok(midStats.noiseTime > 1.0);

  sim.activeTips.length = 0;
  sim.spawnCarry = 0;
  sim.step(0.01);
  assert.ok(sim.activeTips.length > 0);
});

test('burst mode completes a wave and launches the next wave after fadeout', () => {
  const sim = new BranchingSimulator({
    growthMode: 'burst',
    rootLayout: 'symmetric',
    rootCount: 3,
    maxDepth: 3,
    subdivisions: 2,
    midpointMode: 'lightning',
    jaggedness: 0.2,
    midpointForkChance: 0.3,
    splitInterval: 0.12,
    growthSpeed: 2.8,
    fadeEnabled: true,
    fadeDuration: 0.6,
  });

  const initialSpawns = sim.spawnCounter;
  let sawQuietBetweenWaves = false;
  let sawNextWave = false;
  for (let i = 0; i < 45; i++) {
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

test('midpoint fractal motifs (lightning, dragon, levy, koch, flowsnake) produce distinct valid geometries in surface and volume domains', () => {
  /** @type {Map<string, number[]>} */
  const signatures = new Map();

  for (const midpointMode of /** @type {const} */ (['lightning', 'dragon', 'levy', 'koch', 'flowsnake'])) {
    const surfaceSim = new BranchingSimulator({
      growthMode: 'instant',
      space: 'surface',
      rootLayout: 'loop',
      rootCount: 3,
      maxDepth: 1,
      subdivisions: 3,
      midpointMode,
      jaggedness: 0.4,
      roughness: 1.0,
      midpointForkChance: 0.5,
      noiseStrength: 0,
      intervalJitter: 0,
      smoothing: 1,
    });
    assert.ok(surfaceSim.segmentTotal > 6, `surface ${midpointMode}`);
    signatures.set(midpointMode, [...surfaceSim.segEnd.slice(0, 18)]);

    for (let i = 0; i < surfaceSim.segmentTotal; i++) {
      const r = Math.hypot(
        surfaceSim.segEnd[i * 3],
        surfaceSim.segEnd[i * 3 + 1],
        surfaceSim.segEnd[i * 3 + 2],
      );
      assert.ok(Math.abs(r - 1) < 1e-4, `${midpointMode} surface radius=${r}`);
    }

    const volSim = new BranchingSimulator({
      growthMode: 'instant',
      space: 'volume',
      rootLayout: midpointMode === 'koch' ? 'cage' : 'loop',
      rootCount: 4,
      maxDepth: 1,
      subdivisions: 3,
      midpointMode,
      jaggedness: 0.35,
      roughness: 0.95,
      midpointForkChance: 0.4,
      steeringMode: midpointMode === 'flowsnake' ? 'align' : 'modulated',
      terminationChance: 0.2,
    });
    assert.ok(volSim.segmentTotal > 6, `volume ${midpointMode}`);
    for (let i = 0; i < volSim.segmentTotal; i++) {
      const r = Math.hypot(
        volSim.segEnd[i * 3],
        volSim.segEnd[i * 3 + 1],
        volSim.segEnd[i * 3 + 2],
      );
      assert.ok(r <= 1.021, `${midpointMode} volume radius=${r}`);
    }
  }

  assert.notDeepEqual(signatures.get('dragon'), signatures.get('levy'));
  assert.notDeepEqual(signatures.get('koch'), signatures.get('flowsnake'));
});

test('instant field-locked mode morphs both smooth and midpoint-subdivided structures with animated noise', () => {
  for (const subdivisions of [0, 4]) {
    const sim = new BranchingSimulator({
      growthMode: 'instant',
      rootLayout: 'equator',
      rootCount: 3,
      maxDepth: subdivisions === 0 ? 4 : 2,
      subdivisions,
      midpointMode: 'dragon',
      jaggedness: 0.35,
      midpointForkChance: 0.3,
      childCount: subdivisions === 0 ? 1 : 2,
      splitInterval: 0.35,
      noiseType: 'simplex',
      noiseStrength: 1.6,
      animateNoise: true,
      noiseSpeed: 1.2,
    });

    const snapshotBefore = sim.segEnd.slice(0, 30);
    sim.step(0.25);
    const snapshotAfter = sim.segEnd.slice(0, 30);
    assert.notDeepEqual([...snapshotAfter], [...snapshotBefore], `subdivisions=${subdivisions}`);

    sim.setParams({ animateNoise: false });
    const frozen = sim.segEnd.slice(0, 30);
    sim.step(0.25);
    assert.deepEqual([...sim.segEnd.slice(0, 30)], [...frozen]);
  }
});

test('all root layouts, 12 presets, reseed, non-positive dt guard, and C++ export work end-to-end', () => {
  for (const rootLayout of /** @type {const} */ ([
    'single', 'bipolar', 'equator', 'symmetric', 'scatter', 'loop', 'cage',
  ])) {
    const s = new BranchingSimulator({
      growthMode: 'instant',
      space: 'surface',
      rootLayout,
      rootCount: 4,
      maxDepth: 3,
      subdivisions: 2,
      steeringMode: rootLayout === 'bipolar' ? 'align' : 'modulated',
      lateralChance: 0.5,
      terminationChance: 0.2,
      tropism: 0.35,
    });
    assert.ok(s.segmentTotal > 0, `surface ${rootLayout}`);

    const v = new BranchingSimulator({
      growthMode: 'instant',
      space: 'volume',
      rootLayout,
      rootCount: 3,
      maxDepth: 2,
      subdivisions: 0,
    });
    assert.ok(v.segmentTotal > 0, `volume ${rootLayout}`);
  }

  const sim = new BranchingSimulator();
  assert.ok(BRANCHING_PRESETS.length >= 12);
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

  sim.setParams({ growthMode: 'instant', seed: 0 }, { rebuildInstant: false });
  assert.equal(sim.params.seed, 1);
  const nextSeed = sim.reseed(24680);
  assert.equal(nextSeed, 24680);
  sim.reseed(0);
  assert.equal(sim.params.seed, 1);
  const autoSeed = sim.reseed();
  assert.ok(autoSeed >= 1 && autoSeed <= 999999);

  const code = branchingCodeString(sim.params);
  assert.match(code, /^BranchingParams\{/);
  assert.match(code, /\.subdivisions = /);
  assert.match(code, /\.midpoint_fork = /);
  assert.match(code, new RegExp(`\\.seed = ${autoSeed},`));
});
