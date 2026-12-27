import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRANCHING_DEFAULTS,
  BRANCHING_PRESETS,
  MAX_SEED,
  MAX_TIP_CAP,
  SLIDER_SPECS,
  branchingCodeString,
  describeBranchingMode,
  sanitizeBranchingParams,
} from '../src/workbench/branching/branching_params.js';
import createModule from '../generated/holosphere_wasm.js';
import { BranchingSimulator } from '../src/workbench/branching/branching_sim.js';

const wasm = await createModule();

test('sanitizeBranchingParams clamps unified ranges, 32-bit seeds, forkDepth, and compareNoise', () => {
  const clean = sanitizeBranchingParams(BRANCHING_DEFAULTS, {
    growthMode: /** @type {any} */ ('bogus'),
    midpointMode: /** @type {any} */ ('invalid-rule'),
    compareNoise: 'curl',
    rootLayout: 'cage',
    rootCount: 99,
    maxDepth: 0,
    maxActiveTips: 900,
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
    palette: 'plasma',
  });

  assert.equal(clean.growthMode, BRANCHING_DEFAULTS.growthMode);
  assert.equal(clean.midpointMode, BRANCHING_DEFAULTS.midpointMode);
  assert.equal(clean.compareNoise, 'curl');
  assert.equal(clean.rootLayout, 'cage');
  for (const [key, bound] of [
    ['rootCount', 'max'], ['maxDepth', 'min'], ['branchAngle', 'max'],
    ['subdivisions', 'max'], ['forkDepth', 'max'], ['jaggedness', 'max'],
    ['roughness', 'min'], ['midpointBias', 'min'], ['spiral', 'max'], ['fadeDuration', 'min'],
  ]) {
    const spec = SLIDER_SPECS[key];
    const limit = spec[bound];
    assert.equal(clean[key], spec.integer ? Math.round(limit) : limit, key);
  }
  assert.equal(clean.maxActiveTips, MAX_TIP_CAP);
  assert.equal(clean.childCount, 3);
  assert.equal(clean.noiseStrength, BRANCHING_DEFAULTS.noiseStrength);
  assert.equal(clean.seed, 43);
  assert.equal(clean.palette, 'plasma');

  const zeroSeed = sanitizeBranchingParams(BRANCHING_DEFAULTS, { seed: 0 });
  const maxSeed = sanitizeBranchingParams(BRANCHING_DEFAULTS, { seed: MAX_SEED + 500 });
  assert.equal(zeroSeed.seed, 0);
  assert.equal(maxSeed.seed, MAX_SEED);
});

test('branching export records simulation parameters independently of the render model', () => {
  const defaults = branchingCodeString(BRANCHING_DEFAULTS);
  const fields = [...defaults.matchAll(/\.(\w+) = /g)].map((match) => match[1]);
  assert.equal(fields.length, Object.keys(BRANCHING_DEFAULTS).length - 1);
  assert.equal(branchingCodeString({ ...BRANCHING_DEFAULTS, compareNoise: 'curl' }), defaults);
  assert.equal(new Set(fields).size, fields.length);
  assert.match(defaults, /^Animation::BranchingParams\{/);
  assert.match(branchingCodeString({ ...BRANCHING_DEFAULTS, rootLayout: 'loop' }),
    /\.root_layout = Animation::BranchRootLayout::LOOP,/);
  assert.match(branchingCodeString({ ...BRANCHING_DEFAULTS, midpointMode: 'dragon' }),
    /\.midpoint_mode = Animation::BranchMidpointMode::DRAGON,/);
  assert.match(branchingCodeString({ ...BRANCHING_DEFAULTS, stroke: 'scan' }),
    /\.stroke = Animation::BranchStroke::SCAN,/);
});

class GrowthProbe {
  constructor(initial) {
    this.session = new wasm.BranchGrowthSession(16);
    this.params = sanitizeBranchingParams(BRANCHING_DEFAULTS, initial);
    this.session.regrow(this.params);
    this.step(7 / 16);
  }

  step(dt) {
    this.session.advance(dt * 16);
    this.segmentTotal = this.session.packSegments(16384);
  }
  dispose() { this.session.delete(); }
  setParams(patch) {
    Object.assign(this.params, patch);
    this.session.setParams(this.params);
  }
  get tipCount() { return this.session.packTips(MAX_TIP_CAP); }
  get maxGenerationReached() { return this.session.stats().maxGeneration; }
  get segStart() { return this.session.segStartView(); }
  get segEnd() { return this.session.segEndView(); }
  get segTiming() { return this.session.segTimingView(); }
  get segMeta() { return this.session.segMetaView(); }
}

test('WASM retains the noise phase and per-segment fade timing', (t) => {
  const sim = new GrowthProbe({
    growthMode: 'continuous',
    rootLayout: 'single',
    noiseType: 'ridged',
    fadeDuration: 2.0,
    fadeCurve: 'afterglow',
  });
  t.after(() => sim.dispose());

  sim.step(0.1);
  sim.session.setNoisePhase(0.25);
  assert.equal(sim.session.noisePhase(), 0.25);

  assert.ok(sim.segmentTotal > 0);
  let gen0Idx = -1;
  for (let i = 0; i < sim.segmentTotal; i++) {
    if (sim.segMeta[i * 4 + 1] === 0) {
      gen0Idx = i;
      break;
    }
  }
  assert.ok(gen0Idx >= 0);
  const initialLife = sim.segTiming[gen0Idx * 4 + 2];
  const initialCurve = sim.segTiming[gen0Idx * 4 + 3];
  assert.ok(Math.abs(initialLife - 2.0) < 0.15);
  assert.equal(initialCurve, 2);

  // Changing fadeDuration/fadeCurve later preserves already-written blocks' timing while new roots adopt updated settings.
  sim.setParams({ fadeDuration: 9.0, fadeCurve: 'crisp' });
  for (let s = 0; s < 8; s++) sim.step(0.0625);
  let sawOldCurve = false;
  let sawNewCurve = false;
  for (let i = 0; i < sim.segmentTotal; i++) {
    const curve = sim.segTiming[i * 4 + 3];
    const life = sim.segTiming[i * 4 + 2];
    if (curve === 2 && Math.abs(life - initialLife) < 1e-4) sawOldCurve = true;
    if (curve === 3 && Math.abs(life - 9.0) < 0.25) sawNewCurve = true;
  }
  assert.equal(sawOldCurve, true);
  assert.equal(sawNewCurve, true);
});

test('coarse surface plan chords stay near the sphere in continuous growth', (t) => {
  const sim = new GrowthProbe({
    growthMode: 'continuous',
    rootLayout: 'loop',
    rootCount: 3,
    subdivisions: 0,
    growthSpeed: 4,
  });
  t.after(() => sim.dispose());
  for (let i = 0; i < 8; i++) sim.step(0.1);
  assert.ok(sim.segmentTotal > 3);
  const minMidpointRadius = 0.988;
  for (let i = 0; i < sim.segmentTotal * 3; i += 3) {
    const midpointRadius = Math.hypot(
      (sim.segStart[i] + sim.segEnd[i]) / 2,
      (sim.segStart[i + 1] + sim.segEnd[i + 1]) / 2,
      (sim.segStart[i + 2] + sim.segEnd[i + 2]) / 2,
    );
    assert.ok(midpointRadius > minMidpointRadius, `segment ${i / 3} stays near the sphere`);
  }
});

test('forkDepth limits the number of side-bolt orders', (t) => {
  const noForkSim = new GrowthProbe({
    growthMode: 'burst',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 5,
    forkDepth: 0,
    midpointMode: 'lightning',
    midpointForkChance: 1.0,
    splitInterval: 1.4,
    growthSpeed: 4.0,
    fadeDuration: 6.0,
  });
  t.after(() => noForkSim.dispose());
  for (let i = 0; i < 40; i++) noForkSim.step(0.05);
  assert.equal(noForkSim.maxGenerationReached, 0, 'forkDepth=0 suppresses midpoint side-bolts');
  assert.ok(noForkSim.segmentTotal >= 32, 'main bolt emits at least its 2^5 plan segments');

  const forkConfig = {
    growthMode: 'burst',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 5,
    midpointMode: 'lightning',
    noiseType: 'none',
    steeringMode: 'deflect',
    midpointForkChance: 1.0,
    terminationChance: 0,
    splitInterval: 1.4,
    lengthDecay: 0.78,
    growthSpeed: 4.0,
    fadeDuration: 6.0,
    depthFadeScale: 0.9,
  };
  const shallowForkSim = new GrowthProbe({ ...forkConfig, forkDepth: 1 });
  t.after(() => shallowForkSim.dispose());
  const deepForkSim = new GrowthProbe({ ...forkConfig, forkDepth: 4 });
  t.after(() => deepForkSim.dispose());
  for (let i = 0; i < 60; i++) {
    shallowForkSim.step(0.05);
    deepForkSim.step(0.05);
  }
  assert.equal(shallowForkSim.maxGenerationReached, 1);
  assert.ok(deepForkSim.maxGenerationReached >= 3, 'higher forkDepth unlocks multi-tier side bolts');
  assert.ok(deepForkSim.segmentTotal > shallowForkSim.segmentTotal);
});

test('depthFadeScale shortens segment lifetimes by generation', (t) => {
  const progressive = new GrowthProbe({
    growthMode: 'burst',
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
    fadeDuration: 2.0,
    depthFadeScale: 0.4,
    animateNoise: true,
    noiseSpeed: 1.1,
  });
  t.after(() => progressive.dispose());
  for (let i = 0; i < 14; i++) progressive.step(0.08);
  const generations = new Set();
  for (let i = 0; i < progressive.segmentTotal; i++) {
    const generation = progressive.segMeta[i * 4 + 1];
    const lifetime = progressive.segTiming[i * 4 + 2];
    const expected = 2.0 * 0.4 ** generation;
    assert.ok(Math.abs(lifetime - expected) < expected * 0.01,
      `generation ${generation} lifetime: expected ${expected}s, got ${lifetime}s`);
    generations.add(generation);
  }
  assert.ok(generations.size >= 2, 'packed segments include multiple generations');
});

test('relay growth grafts continuations onto terminal tips on the sphere surface', (t) => {
  const sim = new GrowthProbe({
    growthMode: 'relay',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 4,
    forkDepth: 2,
    midpointForkChance: 0.85,
    splitInterval: 0.55,
    growthSpeed: 2.6,
    fadeDuration: 1.5,
  });
  t.after(() => sim.dispose());

  const initialSegs = sim.segmentTotal;
  for (let i = 0; i < 40; i++) sim.step(0.05);

  assert.ok(sim.segmentTotal > initialSegs, 'relay grafted successive generations');
  assert.ok(sim.tipCount > 0, 'relay maintains active wavefronts');

  for (let i = 0; i < sim.segmentTotal; i++) {
    const r = Math.hypot(sim.segEnd[i * 3], sim.segEnd[i * 3 + 1], sim.segEnd[i * 3 + 2]);
    assert.ok(Math.abs(r - 1) < 1e-3);
  }

  for (let i = 0; i < 20; i++) sim.step(0.05);
  assert.ok(sim.tipCount > 0, 'relay keeps active tips running');
});

test('smooth flow tendrils bud lateral side-shoots when forkDepth > 0 and midpointForkChance > 0', (t) => {
  const unbranched = new GrowthProbe({
    growthMode: 'burst',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 0,
    forkDepth: 0,
    midpointForkChance: 1.0,
    splitInterval: 1.2,
    growthSpeed: 3.0,
  });
  t.after(() => unbranched.dispose());
  const branched = new GrowthProbe({
    growthMode: 'burst',
    rootLayout: 'single',
    rootCount: 1,
    maxDepth: 1,
    subdivisions: 0,
    forkDepth: 2,
    midpointForkChance: 1.0,
    splitInterval: 1.2,
    growthSpeed: 3.0,
  });
  t.after(() => branched.dispose());
  for (let i = 0; i < 40; i++) {
    unbranched.step(0.05);
    branched.step(0.05);
  }
  assert.equal(unbranched.maxGenerationReached, 0);
  assert.ok(branched.maxGenerationReached >= 1);
  assert.ok(branched.segmentTotal > unbranched.segmentTotal);
});

test('continuous apical branching sustains active tips across generations', (t) => {
  const sim = new GrowthProbe({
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
    fadeDuration: 0.8,
    depthFadeScale: 0.65,
    animateNoise: true,
    noiseSpeed: 1.1,
  });
  t.after(() => sim.dispose());

  for (let i = 0; i < 35; i++) sim.step(1 / 30);
  assert.ok(sim.segmentTotal > 20);
  assert.ok(sim.maxGenerationReached + 1 >= 3);

  sim.step(0.06);
  assert.ok(sim.tipCount > 0);
});

test('burst growth starts a new wave after a quiet interval', (t) => {
  const burst = new GrowthProbe({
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
    fadeDuration: 0.6,
  });
  t.after(() => burst.dispose());

  let sawQuiet = false;
  let sawNextWave = false;
  for (let i = 0; i < 60; i++) {
    burst.step(0.04);
    if (burst.tipCount === 0) sawQuiet = true;
    if (sawQuiet && burst.tipCount > 0) {
      sawNextWave = true;
      break;
    }
  }
  assert.equal(sawQuiet, true);
  assert.equal(sawNextWave, true);
});

test('midpoint fractal motifs produce valid distinct surface geometries', () => {
  /** @type {Map<string, number[]>} */
  const signatures = new Map();

  for (const midpointMode of /** @type {const} */ (['lightning', 'dragon', 'levy', 'koch', 'flowsnake'])) {
    const surfaceSim = new GrowthProbe({
      growthMode: 'burst',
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
      growthSpeed: 4.0,
    });
    try {
      for (let i = 0; i < 40; i++) surfaceSim.step(0.05);
      assert.ok(surfaceSim.segmentTotal > 6, `surface ${midpointMode}`);
      signatures.set(midpointMode, [...surfaceSim.segEnd.slice(0, surfaceSim.segmentTotal * 3)]);
    } finally {
      surfaceSim.dispose();
    }
  }

  const modes = [...signatures.keys()];
  for (const [i, a] of modes.entries()) {
    for (const b of modes.slice(i + 1)) {
      assert.notDeepEqual(signatures.get(a), signatures.get(b), `${a} and ${b}`);
    }
  }
});

test('workbench presets fit the growth pools in both strokes', () => {
  for (const { id, values } of BRANCHING_PRESETS) {
    for (const stroke of ['plot', 'scan']) {
      const session = new wasm.BranchGrowthSession(16);
      try {
        const params = sanitizeBranchingParams(BRANCHING_DEFAULTS, { ...values, stroke });
        assert.equal(session.regrow(params), wasm.ParamSetResult.APPLIED, `${id} ${stroke}`);
        for (let frame = 0; frame < 480; frame++) session.advance(1);
        const stats = session.stats();
        for (const counter of ['droppedSpawns', 'droppedForks', 'droppedEvents']) {
          assert.equal(stats[counter], 0, `${id} ${stroke} ${counter}`);
        }
      } finally {
        session.delete();
      }
    }
  }
});

test('presets render while preserving the active comparison', (t) => {
  const sim = new BranchingSimulator(wasm, { compareNoise: 'none' });
  t.after(() => sim.dispose());
  assert.ok(BRANCHING_PRESETS.length > 0);
  assert.equal(new Set(BRANCHING_PRESETS.map(({ id }) => id)).size, BRANCHING_PRESETS.length);
  for (const preset of BRANCHING_PRESETS) {
    assert.equal(sim.applyPreset(preset.id), true, preset.id);
    assert.equal(sim.params.compareNoise, 'none', 'applyPreset preserves active compareNoise');
    for (let i = 0; i < 7; i++) sim.drawFrame();
    assert.ok(sim.host.view().some(Boolean), `${preset.id} produced segments`);
    const note = describeBranchingMode(sim.params);
    assert.match(note, /comparing .* vs No Noise/);
  }
  assert.equal(sim.applyPreset('missing-preset'), false);
});

test('describeBranchingMode distinguishes tendrils, fixed edges and relay forks', () => {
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
  assert.match(noteTendril, /2 tiers of lateral side-shoots/);
  assert.match(noteTendril, /grafting/);

  const singleFork = { ...BRANCHING_DEFAULTS, forkDepth: 1, midpointForkChance: 0.5 };
  assert.match(describeBranchingMode({ ...singleFork, subdivisions: 0 }), /1 tier of lateral side-shoots/);
  assert.match(describeBranchingMode({ ...singleFork, subdivisions: 2 }), /1 order of joint side-bolts/);

  const fixedEdges = {
    ...BRANCHING_DEFAULTS,
    subdivisions: 0,
    forkDepth: 2,
    midpointForkChance: 1,
  };
  for (const rootLayout of ['loop', 'cage']) {
    for (const growthMode of ['burst', 'continuous']) {
      const surfaceNote = describeBranchingMode({ ...fixedEdges, rootLayout, growthMode });
      assert.match(surfaceNote, /great-circle edges/);
      assert.doesNotMatch(surfaceNote, /flow-steered|side-shoots/);
    }
    const relay = { ...fixedEdges, rootLayout, growthMode: 'relay' };
    assert.match(describeBranchingMode(relay), /great-circle edges.*flow-steered.*side-shoots/);
    assert.doesNotMatch(describeBranchingMode({ ...relay, forkDepth: 0 }), /side-shoots/);
    assert.doesNotMatch(describeBranchingMode({ ...relay, midpointForkChance: 0 }), /side-shoots/);
  }
});

test('reseed accepts zero and unsigned 32-bit seeds', (t) => {
  const sim = new BranchingSimulator(wasm);
  t.after(() => sim.dispose());
  assert.equal(sim.reseed(0), 0);
  assert.equal(sim.params.seed, 0);
  const bigSeed = 3054198960;
  assert.equal(sim.reseed(bigSeed), bigSeed);
});

test('C++ export includes the current seed and stroke', (t) => {
  const bigSeed = 3054198960;
  const sim = new BranchingSimulator(wasm, { seed: bigSeed, stroke: 'scan' });
  t.after(() => sim.dispose());
  const code = branchingCodeString(sim.params);
  assert.match(code, /^Animation::BranchingParams\{/);
  assert.match(code, /\.fork_depth = /);
  assert.match(code, new RegExp(`\\.seed = ${bigSeed}u,`));
  assert.match(code, new RegExp(`\\.stroke = Animation::BranchStroke::${sim.params.stroke.toUpperCase()},`));

  sim.setParams({ seed: 777 });
  assert.equal(sim.params.seed, 777);
  sim.setParams({ stroke: 'plot' });
  assert.match(branchingCodeString(sim.params), /\.stroke = Animation::BranchStroke::PLOT,/);
});

test('disposing the simulator releases the pixel view', (t) => {
  const sim = new BranchingSimulator(wasm);
  t.after(() => sim.dispose());
  sim.drawFrame();
  assert.ok(sim.host.view());
  sim.dispose();
  assert.equal(sim.host.view(), null);
});

test('BranchingSimulator records an engine-refused params write until one applies', (t) => {
  const sim = new BranchingSimulator(wasm, { growthMode: 'burst', rootCount: 1 });
  t.after(() => sim.dispose());
  assert.equal(sim.refusal, null);

  const clean = sim.params;
  sim.params = /** @type {any} */ ({ ...clean, uncloneable() {} });
  sim.regrow();
  assert.equal(sim.refusal, 'MALFORMED_PAYLOAD');
  sim.setParams({ fadeDuration: 2 });
  assert.equal(sim.refusal, 'MALFORMED_PAYLOAD');

  sim.params = clean;
  sim.setParams({ fadeDuration: 3 });
  assert.equal(sim.refusal, null);
});

test('ForkFest renders Plot at fixed width and Scan with authored width and taper', (t) => {
  const sim = new BranchingSimulator(wasm, { growthMode: 'burst', rootCount: 2, maxDepth: 2 });
  t.after(() => sim.dispose());
  function render(stroke, lineWidth, widthTaper, seed = 4294967295) {
    Object.assign(sim.params, { stroke, lineWidth, widthTaper, seed });
    sim.regrow();
    for (let i = 0; i < 9; i++) sim.drawFrame();
    assert.equal(sim.refusal, null);
    assert.ok(sim.getStats().liveNodes > 0);
    const pixels = sim.host.view();
    assert.equal(pixels.length, 288 * 144 * 3);
    assert.ok(pixels.some(Boolean));
    return pixels.slice();
  }
  const thin = render('plot', 0.5, 0);
  assert.ok(render('plot', 5, 1).every((v, i) => v === thin[i]));
  assert.ok(render('plot', 5, 1, 4294967294).some((v, i) => v !== thin[i]));
  const scan = render('scan', 5, 0);
  assert.ok(render('scan', 0.5, 0).some((v, i) => v !== scan[i]));
  assert.ok(render('scan', 5, 1).some((v, i) => v !== scan[i]));
});
