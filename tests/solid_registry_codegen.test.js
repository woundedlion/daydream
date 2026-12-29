import {fixture} from './helpers/fixture.js';
import { KNOWN_OPS, PARAMETERIZED_OPS, SIMPLE_SEEDS, seedOpParams } from '../src/workbench/solids/solid_op_params.js';
import { MAX_RECIPE_STEPS } from '../src/workbench/solids/solid_validation.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { upperSnake, opStepCpp, generateRegistryCpp, validateRegistryFaces, MAX_BUILD_STEPS, MAX_BUILD_FACES, LOWERING } from '../src/workbench/solids/solid_registry_codegen.js';

test('upperSnake splits camelCase runs and uppercases the rest', () => {
  assert.equal(upperSnake('truncatedIcosahedron_hk58_chamfer63'),
    'TRUNCATED_ICOSAHEDRON_HK58_CHAMFER63');
  assert.equal(upperSnake('cube'), 'CUBE');
  assert.equal(upperSnake('snubDodecahedron'), 'SNUB_DODECAHEDRON');
  assert.equal(upperSnake('icosahedronHk62Ambo'), 'ICOSAHEDRON_HK62_AMBO');
});

test('opStepCpp emits the engine-unit OpStep initializer per op shape', () => {
  assert.equal(opStepCpp({ op: 'hankin', params: { angle: 62 } }),
    '{Op::HANKIN, 62.0f * IslamicStarPatterns::D2R}');
  assert.equal(opStepCpp({ op: 'snub', params: { t: 0.5, twist: 0.25 } }),
    '{Op::SNUB, 0.5f, 0.25f}');
  assert.equal(opStepCpp({ op: 'relax', params: { iter: 100 } }),
    '{Op::RELAX, 100.0f}');
  assert.equal(opStepCpp({ op: 'truncate', params: { t: 0.33 } }),
    '{Op::TRUNCATE, 0.33f}');
  assert.equal(opStepCpp({ op: 'bevel', params: { t: 0.25 } }),
    '{Op::BEVEL, 0.25f}');
  assert.equal(opStepCpp('ambo'), '{Op::AMBO}');
  assert.equal(opStepCpp({ op: 'dual' }), '{Op::DUAL}');
});

test('opStepCpp names an Op enumerator for every op the tool offers', () => {
  for (const op of KNOWN_OPS) {
    assert.match(opStepCpp({ op, params: seedOpParams(op, null) }),
      new RegExp(`^\\{Op::${op.toUpperCase()}[,}]`),
      `${op} must emit its own Op:: enumerator`);
  }
});

test('opStepCpp rejects a relax with zero iterations', () => {
  assert.throws(() => opStepCpp({ op: 'relax', params: { iter: 0 } }),
    /relax param "iter" must be at least 1/);
});

test('opStepCpp rejects non-positive hankin angles', () => {
  for (const angle of [0, -0, -1]) {
    assert.throws(() => opStepCpp({ op: 'hankin', params: { angle } }),
      /opStepCpp: hankin param "angle" must be positive/);
  }
  for (const angle of [1, 90]) {
    assert.equal(opStepCpp({ op: 'hankin', params: { angle } }),
      `{Op::HANKIN, ${angle}.0f * IslamicStarPatterns::D2R}`);
  }
});

test('generateRegistryCpp rejects an authored zero-angle hankin', () => {
  const item = { base: 'icosahedron', ops: [{ op: 'hankin', params: { angle: 0 } }] };
  assert.throws(() => generateRegistryCpp(item), /hankin param "angle"/);
});

test('opStepCpp rejects an unknown op instead of dereferencing a missing entry', () => {
  assert.throws(() => opStepCpp({ op: 'notAnOp', params: {} }), /unknown op "notAnOp"/);
  assert.throws(() => opStepCpp('notAnOp'), /unknown op "notAnOp"/);
});

test('opStepCpp rejects a parameterized op with no params object', () => {
  for (const op of PARAMETERIZED_OPS) {
    assert.throws(() => opStepCpp(op), /requires a params object/,
      `bare "${op}" must be rejected`);
    assert.throws(() => opStepCpp({ op }), /requires a params object/,
      `params-less "${op}" must be rejected`);
  }
});

test('generateRegistryCpp emits an authored Recipe for a hankin-free chain too', () => {
  const item = { base: 'cube', ops: [{ op: 'truncate', params: { t: 0.33 } }] };
  assert.equal(generateRegistryCpp(item),
    fixture('registry-cube-truncate33.cpp'));
});

// Short seed and step-table names fit the `make_recipe` call on one continuation line.
test('generateRegistryCpp packs a short Recipe body onto one continuation line', () => {
  const code = generateRegistryCpp({ base: 'cube', ops: ['kis'] });
  assert.match(code, /\n {4}make_recipe\(BaseMesh::CUBE, CUBE_KIS_STEPS\);\n/);
  for (const line of code.split('\n')) {
    assert.ok(line.length <= 80, `"${line}" is ${line.length} columns`);
  }
});

test('registry pastes use the derived count and complex category', () => {
  for (const item of [
    { base: 'cube', ops: ['ambo'] },
    { base: 'icosahedron', ops: [{ op: 'hankin', params: { angle: 62 } }] },
  ]) {
    const code = generateRegistryCpp(item);
    assert.match(code, /Category::COMPLEX/);
    assert.doesNotMatch(code, /ISLAMIC_COUNT|Category::SIMPLE/);
  }
});

test('registry pastes warn when the lowered chain cannot morph', () => {
  const code = generateRegistryCpp({ base: 'cube', ops: [{ op: 'expand', params: { t: 0.5 } }] });
  assert.match(code, /expand is not swept/);
  assert.match(code, /islamic_registry entries must be morph-feasible/);
  assert.doesNotMatch(code, /Append this Entry/);
  for (const line of code.split('\n')) assert.ok(line.length <= 80, line);

  const swept = generateRegistryCpp({ base: 'cube', ops: [{ op: 'bevel', params: { t: 0.5 } }] });
  assert.doesNotMatch(swept, /morph-feasible/);
});

test('generateRegistryCpp refuses a Catalan seed, which no Recipe can index', () => {
  assert.throws(
    () => generateRegistryCpp({ base: 'rhombicDodecahedron', ops: ['ambo'] }),
    /is a Catalan solid/);
});

test('generateRegistryCpp seeds every recipe by its BaseMesh name', () => {
  for (const seed of SIMPLE_SEEDS) {
    const code = generateRegistryCpp({ base: seed, ops: ['ambo'] });
    assert.match(code, new RegExp(`make_recipe\\(\\s*BaseMesh::${upperSnake(seed)},\\s`), seed);
    assert.doesNotMatch(code, /SEED_|uint8_t/, seed);
  }
});

test('generateRegistryCpp refuses a seed that indexes no simple_registry entry', () => {
  assert.throws(
    () => generateRegistryCpp({ base: 'dodecahedron_hk62_ambo', ops: ['dual'] }),
    /names no Platonic or Archimedean solid/);
});

test('generateRegistryCpp emits a step table and authored Recipe for a hankin chain', () => {
  const item = {
    base: 'dodecahedron',
    ops: [{ op: 'hankin', params: { angle: 62 } }, 'ambo'],
  };
  assert.equal(generateRegistryCpp(item),
    fixture('registry-hankin-ambo.cpp'));
});

test('a registry Entry instantiates its authored recipe generator', () => {
  const code = generateRegistryCpp({base: 'icosahedron', ops: [{op: 'hankin', params: {angle: 62}}]});
  const entry = code.split('// Append this Entry to islamic_registry.')[1].replace(/\s/g, '');
  assert.equal(entry, '{"icosahedron_hk62",generate_recipe<ICOSAHEDRON_HK62_RECIPE>,Category::COMPLEX,&ICOSAHEDRON_HK62_RECIPE},');
  assert.match(code, /Authored recipe for icosahedron_hk62\./);
  assert.doesNotMatch(code, /IslamicStarPatterns::icosahedron_hk62/);
});

test('generateRegistryCpp wraps a long paste in the tool format', () => {
  const item = {
    base: 'truncatedIcosahedron',
    ops: [
      'ambo',
      { op: 'relax', params: { iter: 100 } },
      { op: 'truncate', params: { t: 0.01 } },
      { op: 'hankin', params: { angle: 59 } },
    ],
  };
  assert.equal(generateRegistryCpp(item),
    fixture('registry-live-relax.cpp'));
});

test('no paste line exceeds the column limit solids.h is formatted at', () => {
  const chains = [
    ['ambo'],
    [{ op: 'hankin', params: { angle: 62 } }, 'ambo'],
    ['ambo', { op: 'relax', params: { iter: 100 } },
      { op: 'truncate', params: { t: 0.01 } },
      { op: 'hankin', params: { angle: 59 } }],
    [{ op: 'bevel', params: { t: 0.5 } }, { op: 'relax', params: { iter: 100 } },
      { op: 'hankin', params: { angle: 77 } }],
  ];
  for (const base of SIMPLE_SEEDS) {
    for (const ops of chains) {
      for (const line of generateRegistryCpp({ base, ops }).split('\n')) {
        assert.ok(line.length <= 80,
          `"${line}" is ${line.length} columns for base "${base}"`);
      }
    }
  }
});

/** A step chain per step-table head shape: brace on the declarator line, brace
 * alone on the continuation line, declarator moved below its type. */
const HEAD_SHAPE_CHAINS = [
  ['ambo', 'dual', 'kis', 'ambo', 'dual'],
  ['ambo'],
  ['kis', 'gyro'],
  [{ op: 'hankin', params: { angle: 62 } }, 'ambo'],
  [{ op: 'truncate', params: { t: 0.33 } }, { op: 'truncate', params: { t: 0.33 } },
    { op: 'truncate', params: { t: 0.33 } }],
  ['ambo', { op: 'relax', params: { iter: 100 } },
    { op: 'truncate', params: { t: 0.01 } },
    { op: 'hankin', params: { angle: 59 } }],
];

/**
 * Format guards preserve one step per line at every table length.
 */
test('every step table emits one step per line, last step comma-terminated', () => {
  for (const base of SIMPLE_SEEDS) {
    for (const ops of HEAD_SHAPE_CHAINS) {
      const code = generateRegistryCpp({ base, ops });
      assert.match(code, /\/\/ clang-format off\n\/\*\*(?: |\n \* )Step table for/);
      assert.match(code, /\n};\n\/\/ clang-format on\n/);
      const start = code.indexOf('inline constexpr OpStep');
      const close = code.indexOf('\n};\n', start);
      assert.ok(close > start,
        `the table for "${base}" must close with '};' in column 0`);
      const steps = code.slice(start, close).split('\n')
        .filter(line => line.trimStart().startsWith('{Op::'));
      assert.equal(steps.length, ops.length,
        `the table for "${base}" must carry one step per line`);
      for (const line of steps) {
        assert.ok(line.endsWith(','), `"${line}" must end in a comma`);
      }
    }
  }
});

test('a step table head that fills the column limit breaks before its brace', () => {
  const truncate33 = { op: 'truncate', params: { t: 0.33 } };
  assert.match(
    generateRegistryCpp({ base: 'dodecahedron', ops: [truncate33, truncate33, truncate33] }),
    /inline constexpr OpStep DODECAHEDRON_TRUNCATE33_TRUNCATE33_TRUNCATE33_STEPS\[\] =\n {4}\{\n {8}\{Op::TRUNCATE, 0\.33f\},\n {8}\{Op::TRUNCATE, 0\.33f\},\n {8}\{Op::TRUNCATE, 0\.33f\},\n\};\n/);
});

test('generateRegistryCpp uses the singular for one live relax iteration', () => {
  const item = { base: 'icosahedron', ops: [{ op: 'relax', params: { iter: 1 } }] };
  assert.match(generateRegistryCpp(item), /\/\/ Live relax: 1 iteration runs on the device;/);
});

test('generateRegistryCpp rejects an invalid base', () => {
  assert.throws(() => generateRegistryCpp({ base: 'ico sahedron', ops: ['ambo'] }),
    /is not a valid C\+\+ identifier/);
  assert.throws(() => generateRegistryCpp({ base: '', ops: ['ambo'] }),
    /is not a valid C\+\+ identifier/);
});

test('generateRegistryCpp rejects an empty op chain', () => {
  assert.throws(() => generateRegistryCpp({ base: 'cube', ops: [] }),
    /op chain is empty/);
});

/** A chain of `count` steps: one hankin, then parameterless ops. */
function longOps(count) {
  return [{ op: 'hankin', params: { angle: 62 } }, ...Array(count - 1).fill('dual')];
}

test('generateRegistryCpp emits a step table at the engine build ceiling', () => {
  const code = generateRegistryCpp({ base: 'cube', ops: longOps(MAX_BUILD_STEPS) });
  assert.equal(code.split('{Op::').length - 1, MAX_BUILD_STEPS);
});

test('generateRegistryCpp reports the primitive budget for oversized chains', () => {
  assert.throws(() => generateRegistryCpp(
    { base: 'cube', ops: longOps(MAX_RECIPE_STEPS + 1) }),
  new RegExp(`lowers to ${MAX_RECIPE_STEPS + 1} primitive steps; IslamicStars supports at most ${MAX_BUILD_STEPS}`));
});

test('registry limits count composite operations after lowering', () => {
  const code = generateRegistryCpp({
    base: 'cube', ops: ['meta', 'meta', 'dual', 'dual'],
  });
  assert.deepEqual([...code.matchAll(/\{Op::([A-Z]+)\}/g)].map((match) => match[1]),
    ['META', 'META', 'DUAL', 'DUAL']);
  const lowered = (ops) => ops.reduce((count, op) =>
    count + (LOWERING[typeof op === 'string' ? op : op.op]?.(op).length ?? 1), 0);
  const pastCeiling = (cycle) => {
    const ops = [];
    while (lowered(ops) <= MAX_BUILD_STEPS) ops.push(cycle[ops.length % cycle.length]);
    assert.ok(ops.length <= MAX_BUILD_STEPS, 'the authored op count alone fits the ceiling');
    return ops;
  };
  for (const cycle of [['meta'], ['gyro', 'needle', 'zip', { op: 'bevel', params: { t: 0.3 } }]]) {
    const ops = pastCeiling(cycle);
    assert.throws(() => generateRegistryCpp({ base: 'cube', ops }),
      new RegExp(`lowers to ${lowered(ops)} primitive steps`));
  }
});

test('registry exports refuse meshes beyond the effect face budget', () => {
  const item = { base: 'truncatedIcosidodecahedron', ops: ['kis', 'kis', 'kis'], fCount: MAX_BUILD_FACES + 1 };
  assert.throws(() => generateRegistryCpp(item), new RegExp(`${MAX_BUILD_FACES + 1} faces.*${MAX_BUILD_FACES}`));
  assert.doesNotThrow(() => generateRegistryCpp({ ...item, fCount: MAX_BUILD_FACES }));
});

test('registry arguments wrap after the function when that saves a line', () => {
  assert.equal(generateRegistryCpp({ base: 'truncatedTetrahedron', ops: ['kis', 'gyro'] }),
    fixture('registry-wrapped-arguments.cpp'));
});

test('long registry arguments move below a wrapped function call', () => {
  const ops = Array.from({ length: 3 }, () => ({ op: 'truncate', params: { t: 0.33 } }));
  assert.equal(generateRegistryCpp({ base: 'truncatedCuboctahedron', ops }),
    fixture('registry-wrapped-call.cpp'));
});

test('registry validation refuses unavailable engines and rejected seeds', async () => {
  const item = { name: 'Rejected', base: 'cube', ops: [] };
  await assert.rejects(validateRegistryFaces({ withValidator: async (task) => task(null) }, item),
    /validation engine unavailable/);
  let cleared = 0;
  const failures = [];
  const validator = {
    withValidator: async (task) => task({ MeshOps: {
      fromSolidName: () => null, clearToolingMemory: () => { cleared++; },
    } }),
    noteDeath: (error) => failures.push(error),
  };
  await assert.rejects(validateRegistryFaces(validator, item), /Registry mesh failed/);
  assert.equal(cleared, 1);
  assert.equal(failures.length, 1);
});


test('registry null faces preserve the engine failure before flushing', async () => {
  let reason = 7;
  let deleted = false;
  const mod = { MeshOpResult: { ARENA_EXHAUSTED: 7 }, MeshOps: {
    getLastResult: () => reason,
    fromSolidName: () => ({ getFaces: () => null, delete: () => { deleted = true; } }),
    clearToolingMemory: () => { reason = 0; },
  } };
  const validator = { withValidator: async (task) => task(mod), noteDeath: () => {} };
  await assert.rejects(validateRegistryFaces(validator, { base: 'cube', ops: [] }),
    /Registry faces failed:.*needs more tooling memory.*remove an op/i);
  assert.equal(reason, 0);
  assert.equal(deleted, true);
});


test('registry validator traps become ordinary errors', async () => {
  const trap = new WebAssembly.RuntimeError('unreachable');
  const deaths = [];
  const mod = { MeshOps: { fromSolidName: () => { throw trap; }, clearToolingMemory: () => {} } };
  const validator = { withValidator: async (task) => task(mod), noteDeath: (error) => deaths.push(error) };
  await assert.rejects(validateRegistryFaces(validator, { base: 'cube', ops: [] }), (error) => {
    assert.equal(error instanceof WebAssembly.RuntimeError, false);
    assert.match(error.message, /exceeded an engine mesh limit/);
    assert.equal(error.cause, trap);
    return true;
  });
  assert.deepEqual(deaths, [trap]);
});


test('registry validation checks standalone kis, dual and dt bridge intermediates', async () => {
  const validatorFor = (edges, endpointEdges, endpointFaces) => {
    const mesh = (e, f) => ({
      getFaces: () => ({ counts: [2 * e, ...Array(f - 1).fill(0)] }),
      kis: () => mesh(endpointEdges, endpointFaces),
      dual: () => mesh(endpointEdges, endpointFaces),
      delete: () => {},
    });
    return {
      withValidator: async (task) => task({ MeshOps: {
        fromSolidName: () => mesh(edges, 32), clearToolingMemory: () => {},
      } }),
      noteDeath: () => {},
    };
  };
  await assert.rejects(validateRegistryFaces(validatorFor(540, 1620, 1080),
    { base: 'custom', ops: ['kis'] }), /bridge has 1622 faces/);
  await assert.rejects(validateRegistryFaces(validatorFor(1152, 1152, 32),
    { base: 'custom', ops: ['dual'] }), /bridge has 1154 faces/);
  await assert.rejects(validateRegistryFaces(validatorFor(540, 540, 1080),
    { base: 'custom', ops: ['dual', 'kis'] }), /bridge has 1622 faces/);
  await assert.doesNotReject(validateRegistryFaces(validatorFor(180, 540, 1080),
    { base: 'custom', ops: ['dual', 'kis'] }));
});


test('registry cleanup runs on healthy completion and ordinary errors but skips a halted mesh', async () => {
  for (const outcome of ['success', 'error', 'trap']) {
    const calls = [];
    const mesh = {
      getFaces() {
        if (outcome === 'trap') throw new WebAssembly.RuntimeError('unreachable');
        if (outcome === 'error') throw new Error('bad faces');
        return { counts: [4, 4, 4, 4, 4, 4] };
      },
      delete() { calls.push('delete'); },
    };
    const mod = { MeshOps: { fromSolidName: () => mesh,
      clearToolingMemory: () => calls.push('clear') } };
    const validator = { withValidator: async task => task(mod), noteDeath() {} };
    const result = validateRegistryFaces(validator, { base: 'cube', ops: [] });
    if (outcome === 'success') await result;
    else await assert.rejects(result, outcome === 'trap' ? /engine mesh limit/ : /bad faces/);
    assert.deepEqual(calls, outcome === 'trap' ? [] : ['delete', 'clear']);
  }
});
