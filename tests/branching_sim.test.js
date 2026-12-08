import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  BranchingSimulator,
  MAX_SEED,
  PALETTES,
  branchingCodeString,
  describeBranchingMode,
  sanitizeBranchingParams,
} from '../src/workbench/branching/branching_sim.js';

test('sanitizeBranchingParams clamps unified ranges, 32-bit seeds, forkDepth, and compareNoise', () => {
  const clean = sanitizeBranchingParams(BRANCHING_DEFAULTS, {
    growthMode: /** @type {any} */ ('bogus'),
    midpointMode: /** @type {any} */ ('invalid-rule'),
    compareNoise: 'white',
    space: 'volume',
    rootLayout: 'cage',
    rootCount: 99,
    maxDepth: 0,
    childCount: 2.7,
    branchAngle: 200,
    subdivisions: 12,
    forkDepth: 9,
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
  assert.equal(clean.compareNoise, 'white');
  assert.equal(clean.space, 'volume');
  assert.equal(clean.rootLayout, 'cage');
  assert.equal(clean.rootCount, 16);
  assert.equal(clean.maxDepth, 1);
  assert.equal(clean.childCount, 3);
  assert.equal(clean.branchAngle, 160);
  assert.equal(clean.subdivisions, 8);
  assert.equal(clean.forkDepth, 5);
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

  const zeroSeed = sanitizeBranchingParams(BRANCHING_DEFAULTS, { seed: 0 });
  const maxSeed = sanitizeBranchingParams(BRANCHING_DEFAULTS, { seed: MAX_SEED + 500 });
  assert.equal(zeroSeed.seed, 0);
  assert.equal(maxSeed.seed, MAX_SEED);
});

test('branching export records simulation parameters independently of the render model', () => {
  const defaults = branchingCodeString(BRANCHING_DEFAULTS);
  const fields = [...defaults.matchAll(/\.(\w+) = /g)].map((match) => match[1]);
  assert.equal(fields.length, Object.keys(BRANCHING_DEFAULTS).filter((key) => key !== 'renderMode').length);
  assert.equal(branchingCodeString({ ...BRANCHING_DEFAULTS, renderMode: 'phantasm' }), defaults);
  assert.equal(new Set(fields).size, fields.length);
  assert.match(branchingCodeString({ ...BRANCHING_DEFAULTS, rootLayout: 'loop' }),
    /\.root_layout = "loop"/);
  assert.match(branchingCodeString({ ...BRANCHING_DEFAULTS, midpointMode: 'dragon' }),
    /\.midpoint_mode = "dragon"/);
});

test('changing the palette refreshes active tips without advancing growth', () => {
  const sim = new BranchingSimulator({ growthMode: 'continuous', palette: 'plasma' });
  assert.ok(sim.activeTips.length > 0);
  assert.deepEqual(sim.tipColors.slice(0, 3), Float32Array.from(PALETTES.plasma.stops[0]));
  const { simTime, tipsVersion } = sim;

  sim.setParams({ palette: 'glacier' });

  assert.deepEqual(sim.tipColors.slice(0, 3), Float32Array.from(PALETTES.glacier.stops[0]));
  assert.ok(sim.tipsVersion > tipsVersion);
  assert.equal(sim.simTime, simTime);
});

test('coarse surface plan ribbons stay above the backdrop in instant and continuous growth', () => {
  for (const growthMode of /** @type {const} */ (['instant', 'continuous'])) {
    const sim = new BranchingSimulator({
      growthMode,
      space: 'surface',
      rootLayout: 'loop',
      rootCount: 3,
      subdivisions: 0,
      growthSpeed: 4,
    });
    if (growthMode === 'continuous') {
      for (let i = 0; i < 8; i++) sim.step(0.1);
    }
    assert.ok(sim.segmentTotal > 3, growthMode);
    for (let i = 0; i < sim.segmentTotal * 3; i += 3) {
      const midpointRadius = 1.004 * Math.hypot(
        (sim.segStart[i] + sim.segEnd[i]) / 2,
        (sim.segStart[i + 1] + sim.segEnd[i + 1]) / 2,
        (sim.segStart[i + 2] + sim.segEnd[i + 2]) / 2,
      );
      assert.ok(midpointRadius > 0.992, `${growthMode} segment ${i / 3} clears the backdrop`);
    }
  }
});

test('multi-tier forkDepth governs side-bolt orders and dynamic fadeout', () => {
  const noForkSim = new BranchingSimulator({
    growthMode: 'instant',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 5,
    forkDepth: 0,
    midpointMode: 'lightning',
    midpointForkChance: 1.0,
    splitInterval: 1.4,
  });
  assert.equal(noForkSim.maxGenerationReached, 0, 'forkDepth=0 suppresses midpoint side-bolts');
  assert.equal(noForkSim.segmentTotal, 32, 'main bolt keeps all 2^5 segments without truncation');

  const shallowForkSim = new BranchingSimulator({
    growthMode: 'instant',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 5,
    forkDepth: 1,
    midpointMode: 'lightning',
    midpointForkChance: 1.0,
    terminationChance: 0,
    splitInterval: 1.4,
  });
  const deepForkSim = new BranchingSimulator({
    growthMode: 'instant',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 5,
    forkDepth: 4,
    midpointMode: 'lightning',
    midpointForkChance: 1.0,
    terminationChance: 0,
    splitInterval: 1.4,
  });
  assert.equal(shallowForkSim.maxGenerationReached, 1);
  assert.ok(deepForkSim.maxGenerationReached >= 3, 'higher forkDepth unlocks multi-tier side bolts');
  assert.ok(deepForkSim.segmentTotal > shallowForkSim.segmentTotal);

  const progressive = new BranchingSimulator({
    growthMode: 'burst',
    space: 'surface',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 4,
    forkDepth: 3,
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
  assert.ok(progressive.maxGenerationReached >= 1);
  progressive.activeTips.length = 0;
  progressive.simTime += 1.1;
  const liveMidFade = progressive.getStats().liveSegments;
  assert.ok(liveMidFade > 0 && liveMidFade < progressive.segmentTotal);
  progressive.setParams({ fadeDuration: 0.5 });
  assert.equal(progressive.getStats().liveSegments, 0);
});

test('relay growth grafts continuations onto terminal tips in surface and volume domains', () => {
  for (const space of /** @type {const} */ (['surface', 'volume'])) {
    const sim = new BranchingSimulator({
      growthMode: 'relay',
      space,
      rootLayout: 'single',
      rootCount: 1,
      maxDepth: 1,
      subdivisions: space === 'surface' ? 4 : 0,
      forkDepth: 2,
      midpointForkChance: 0.85,
      splitInterval: 0.55,
      growthSpeed: 2.6,
      fadeEnabled: true,
      fadeDuration: 1.5,
    });

    const initialSpawns = sim.spawnCounter;
    for (let i = 0; i < 40; i++) sim.step(0.05);

    assert.ok(sim.spawnCounter > initialSpawns + 1, `${space} relay grafted successive generations`);
    assert.ok(sim.activeTips.length > 0, `${space} relay maintains active wavefronts`);
    assert.ok(sim.activeTips.some((t) => t.relayGen >= 1), `${space} relay tips advance relayGen`);

    for (let i = 0; i < sim.segmentTotal; i++) {
      const r = Math.hypot(sim.segEnd[i * 3], sim.segEnd[i * 3 + 1], sim.segEnd[i * 3 + 2]);
      if (space === 'surface') {
        assert.ok(Math.abs(r - 1) < 1e-4);
      } else {
        assert.ok(r <= 1.021, 'volumetric relay rebounds inward near sphere wall');
      }
    }

    sim.activeTips.length = 0;
    sim.step(0.02);
    assert.ok(sim.activeTips.length > 0, `${space} relay recovers if activeTips empties`);
  }
});

test('smooth flow tendrils bud lateral side-shoots when forkDepth > 0 and midpointForkChance > 0', () => {
  const unbranched = new BranchingSimulator({
    growthMode: 'instant',
    space: 'surface',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 0,
    forkDepth: 0,
    midpointForkChance: 1.0,
    splitInterval: 1.2,
  });
  const branched = new BranchingSimulator({
    growthMode: 'instant',
    space: 'surface',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 0,
    forkDepth: 2,
    midpointForkChance: 1.0,
    splitInterval: 1.2,
  });
  assert.equal(unbranched.maxGenerationReached, 0);
  assert.ok(branched.maxGenerationReached >= 1);
  assert.ok(branched.segmentTotal > unbranched.segmentTotal);
});

test('continuous apical branching and burst wave cycles spawn and recover cleanly', () => {
  const sim = new BranchingSimulator({
    growthMode: 'continuous',
    rootLayout: 'bipolar',
    rootCount: 4,
    maxDepth: 5,
    subdivisions: 0,
    forkDepth: 0,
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
  assert.ok(sim.getStats().liveSegments > 20);
  assert.ok(sim.getStats().maxGenerationReached >= 3);

  sim.activeTips.length = 0;
  sim.spawnCarry = 0;
  sim.step(0.01);
  assert.ok(sim.activeTips.length > 0);

  const burst = new BranchingSimulator({
    growthMode: 'burst',
    rootLayout: 'symmetric',
    rootCount: 3,
    maxDepth: 3,
    subdivisions: 2,
    forkDepth: 2,
    midpointMode: 'lightning',
    jaggedness: 0.2,
    midpointForkChance: 0.3,
    splitInterval: 0.12,
    growthSpeed: 2.8,
    fadeEnabled: true,
    fadeDuration: 0.6,
  });

  const initialSpawns = burst.spawnCounter;
  let sawQuiet = false;
  let sawNextWave = false;
  for (let i = 0; i < 45; i++) {
    burst.step(0.04);
    if (burst.activeTips.length === 0) sawQuiet = true;
    if (sawQuiet && burst.spawnCounter > initialSpawns && burst.activeTips.length > 0) {
      sawNextWave = true;
      break;
    }
  }
  assert.equal(sawQuiet, true);
  assert.equal(sawNextWave, true);
});

test('midpoint fractal motifs and noise bases (none, white, value, fbm) produce valid distinct geometries', () => {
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
      forkDepth: 2,
      midpointMode,
      jaggedness: 0.4,
      roughness: 1.0,
      midpointForkChance: 0.5,
      noiseType: 'none',
      noiseStrength: 1.2,
      intervalJitter: 0,
      smoothing: 1,
    });
    assert.ok(surfaceSim.segmentTotal > 6, `surface ${midpointMode}`);
    signatures.set(midpointMode, [...surfaceSim.segEnd.slice(0, surfaceSim.segmentTotal * 3)]);

    const volSim = new BranchingSimulator({
      growthMode: 'instant',
      space: 'volume',
      rootLayout: midpointMode === 'koch' ? 'cage' : 'loop',
      rootCount: 4,
      maxDepth: 1,
      subdivisions: 3,
      forkDepth: 2,
      midpointMode,
      jaggedness: 0.35,
      roughness: 0.95,
      midpointForkChance: 0.4,
      noiseType: midpointMode === 'lightning' ? 'white' : 'value',
      steeringMode: midpointMode === 'flowsnake' ? 'align' : 'modulated',
      terminationChance: 0.2,
    });
    assert.ok(volSim.segmentTotal > 6, `volume ${midpointMode}`);
  }

  assert.notDeepEqual(signatures.get('dragon'), signatures.get('levy'));
  assert.notDeepEqual(signatures.get('koch'), signatures.get('flowsnake'));
});

test('instant field-locked mode morphs structures with animated white and coherent noise', () => {
  for (const noiseType of /** @type {const} */ (['white', 'simplex'])) {
    const sim = new BranchingSimulator({
      growthMode: 'instant',
      rootLayout: 'equator',
      rootCount: 3,
      maxDepth: 2,
      subdivisions: 4,
      forkDepth: 2,
      midpointMode: 'dragon',
      jaggedness: 0.35,
      midpointForkChance: 0.3,
      splitInterval: 0.35,
      noiseType,
      noiseStrength: 1.6,
      animateNoise: true,
      noiseSpeed: 1.2,
    });

    const snapshotBefore = sim.segEnd.slice(0, 30);
    sim.step(0.25);
    const snapshotAfter = sim.segEnd.slice(0, 30);
    assert.notDeepEqual([...snapshotAfter], [...snapshotBefore], noiseType);

    sim.setParams({ animateNoise: false });
    const frozen = sim.segEnd.slice(0, 30);
    sim.step(0.25);
    assert.deepEqual([...sim.segEnd.slice(0, 30)], [...frozen]);
  }
});

test('instant mode leaves static trees and segment ages steady until parameters change', () => {
  for (const patch of /** @type {const} */ ([
    { animateNoise: false },
    { noiseSpeed: 0 },
    { noiseType: 'none' },
  ])) {
    const sim = new BranchingSimulator({
      growthMode: 'instant',
      rootCount: 3,
      maxDepth: 2,
      noiseType: 'value',
      animateNoise: true,
      noiseSpeed: 1,
      ...patch,
    });
    const version = sim.segmentsVersion;
    const simTime = sim.simTime;
    const noiseTime = sim.noiseTime;
    sim.step(0.05);
    assert.equal(sim.segmentsVersion, version);
    assert.equal(sim.simTime, simTime);
    assert.equal(sim.noiseTime, 'noiseType' in patch ? noiseTime + 0.05 : noiseTime);

    sim.setParams({ rootCount: 5 });
    assert.ok(sim.segmentsVersion > version);
    assert.ok(sim.segmentTotal > 0);
  }
});

test('instant mode rebuilds only for changed growth parameters', () => {
  const sim = new BranchingSimulator({ growthMode: 'instant', rootCount: 3, maxDepth: 2 });
  const version = sim.segmentsVersion;
  sim.setParams({
    rootCount: 3, palette: 'glacier', colorMode: 'lineage', fadeCurve: 'crisp',
    noiseSpeed: 1.7, lineWidth: 2.8, renderMode: 'phantasm',
  });
  assert.equal(sim.segmentsVersion, version);
  assert.equal(sim.params.palette, 'glacier');
  assert.equal(sim.params.renderMode, 'phantasm');
  sim.setParams({ rootCount: 4, palette: 'ember' });
  assert.ok(sim.segmentsVersion > version);
});

test('presets, describeBranchingMode, 32-bit reseed, and C++ export work end-to-end', () => {
  const sim = new BranchingSimulator({ compareNoise: 'none' });
  assert.ok(BRANCHING_PRESETS.length >= 14);
  for (const preset of BRANCHING_PRESETS) {
    assert.equal(sim.applyPreset(preset.id), true, preset.id);
    assert.equal(sim.params.compareNoise, 'none', 'applyPreset preserves active compareNoise');
    assert.ok(sim.segmentTotal > 0, `${preset.id} produced segments`);
    const note = describeBranchingMode(sim.params);
    assert.match(note, /comparing .* vs No Noise/);
  }
  assert.equal(sim.applyPreset('missing-preset'), false);

  const noteTendril = describeBranchingMode({
    ...BRANCHING_DEFAULTS,
    subdivisions: 0,
    maxDepth: 1,
    forkDepth: 2,
    midpointForkChance: 0.5,
    growthMode: 'relay',
    compareNoise: 'off',
  });
  assert.match(noteTendril, /tendrils/);
  assert.match(noteTendril, /side-shoots/);
  assert.match(noteTendril, /grafting/);

  const fixedEdges = {
    ...BRANCHING_DEFAULTS,
    subdivisions: 0,
    forkDepth: 2,
    midpointForkChance: 1,
  };
  const surfaceNote = describeBranchingMode({ ...fixedEdges, rootLayout: 'loop', space: 'surface' });
  assert.match(surfaceNote, /great-circle edges/);
  assert.doesNotMatch(surfaceNote, /flow-steered|side-shoots/);
  const volumeNote = describeBranchingMode({ ...fixedEdges, rootLayout: 'cage', space: 'volume' });
  assert.match(volumeNote, /straight edges/);
  assert.doesNotMatch(volumeNote, /flow-steered|side-shoots/);

  const prevTime = sim.simTime;
  sim.step(0);
  sim.step(-1);
  sim.step(Number.NaN);
  assert.equal(sim.simTime, prevTime);

  assert.equal(sim.reseed(0), 0);
  assert.equal(sim.params.seed, 0);
  const bigSeed = 3054198960;
  assert.equal(sim.reseed(bigSeed), bigSeed);
  const autoSeed = sim.reseed();
  assert.ok(autoSeed >= 0 && autoSeed <= MAX_SEED);

  const code = branchingCodeString(sim.params);
  assert.match(code, /^BranchingParams\{/);
  assert.match(code, /\.fork_depth = /);
  assert.match(code, new RegExp(`\\.seed = ${autoSeed},`));
});
