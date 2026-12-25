// Source-text parity between the browser tools' hand-transcribed engine values
// and the C++ headers they are transcribed from, at the engine revision
// recorded alongside the installed WASM. Dirty installs must be rebuilt from a clean tree.
//
// Without an engine checkout the cases skip, unless HOLOSPHERE_ENGINE_REQUIRED=1,
// under which a missing tree fails.
import { constructorToObject, glslConstants } from './helpers/source_transpile.js';
import { engineFileAtPin as header, engineSkip } from './helpers/engine_checkout.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { generativePaletteCpp } from '../src/workbench/palettes/palette_math.js';
import { defaultPaletteRecipe } from '../src/workbench/palettes/palette_controls.js';
import { branchingCodeString, BRANCHING_DEFAULTS, PALETTES } from '../src/workbench/branching/branching_params.js';
import { closingDomain, lissajousCodeString } from '../src/workbench/lissajous/lissajous_math.js';
import * as MB from '../src/workbench/mobius/mobius_transforms.js';
import { generateFuncAndRecipe } from '../src/workbench/solids/solid_codegen.js';
import { SIMPLE_SEEDS, KNOWN_OPS } from '../src/workbench/solids/solid_op_params.js';
import { generateRegistryCpp, MAX_BUILD_FACES, MAX_BUILD_STEPS, upperSnake, LOWERING } from '../src/workbench/solids/solid_registry_codegen.js';

const STEREO_H = 'core/math/stereographic.h';
const MOBIUS_H = 'core/math/mobius.h';
const MATH_CONSTANTS_H = 'core/math/math_constants.h';
const PALETTE_RECIPE_H = 'core/color/palette_recipe.h';
const SOLIDS_H = 'core/mesh/solids.h';
const ISLAMIC_STARS_H = 'effects/IslamicStars.h';

/**
 * The body of a single named function, for either language.
 * @param {string} source - File text.
 * @param {string} name - Function name.
 * @returns {string} Everything between the opening brace and the closing brace
 *   at the signature line's indentation.
 */
function functionBody(source, name) {
  const m = source.match(new RegExp(`^([\\t ]*)[^\\n]*?\\b${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\1\\}`, 'm'));
  assert.ok(m, `${name} not found - the parity reader is out of date with the source`);
  return m[2];
}

test('functionBody isolates indented members from later methods', () => {
  const source = `class Engine {
  bool setDisplayCaps(double top_percent, double bottom_percent) {
    if (top_percent > 50) {
      return false;
    }
    return bottom_percent <= 50;
  }
  bool later(double top_percent) {
    return top_percent > 75;
  }
};`;
  const body = functionBody(source, 'bool setDisplayCaps');
  assert.match(body, /top_percent > 50/);
  assert.match(body, /return bottom_percent <= 50/);
  assert.doesNotMatch(body, /later|75/);
});

/**
 * Evaluates an inline or static constexpr float definition from an engine header.
 * @param {string} source - Header text.
 * @param {string} name - Constant name.
 * @param {string} path - The header `source` was read from, named in the diagnostic.
 * @param {Object<string, number>} scope - Constants its expression may name.
 * @returns {number} The value, computed in double precision.
 */
function engineConstant(source, name, path, scope = {}) {
  const m = source.match(new RegExp(`(?:inline|static) constexpr float ${name}\\s*=\\s*([^;]+);`));
  assert.ok(m, `${name} not found in ${path} - the parity reader is out of date`);
  const expr = m[1].replace(/\s+/g, ' ')
    .replaceAll('math::', '')
    .replace(/0x([0-9a-f]+)p([+-]?\d+)f?\b/gi,
      (_, significand, exponent) => String(parseInt(significand, 16) * 2 ** Number(exponent)))
    .replace(/(\d)f\b/g, '$1');
  // Guards the eval below: arithmetic over the named constants, nothing else.
  assert.match(expr, /^[\w\s.+\-*/()]+$/, `${name} = ${expr} is not a plain arithmetic expression`);
  const names = Object.keys(scope);
  const identifiers = expr.replace(/\b\d+(?:\.\d*)?(?:e[+-]?\d+)?\b/gi, '')
    .match(/[A-Za-z_]\w*/g) ?? [];
  assert.ok(identifiers.every((identifier) => Object.hasOwn(scope, identifier)),
    `${name} = ${expr} names an unknown constant`);
  return Function(...names, `return ${expr};`)(...names.map((k) => scope[k]));
}

test('engine constant expressions reject unknown identifiers', () => {
  assert.throws(() => engineConstant('inline constexpr float X = process.exit(1);',
    'X', 'fixture'), /unknown constant/);
  assert.equal(engineConstant('inline constexpr float X = A * 1e-3f;',
    'X', 'fixture', { A: 2000 }), 2);
});

/**
 * Reads the stereographic-projection constants from core/math/stereographic.h,
 * evaluating STEREO_POLE_EPS against the engine STEREO_INF.
 * @returns {{STEREO_INF: number, STEREO_POLE_EPS: number, STEREO_AZIMUTH_EPS: number}} The engine values.
 */
const stereoConstants = () => {
  const src = header(STEREO_H);
  const inf = engineConstant(src, 'STEREO_INF', STEREO_H);
  return {
    STEREO_INF: inf,
    STEREO_POLE_EPS: engineConstant(src, 'STEREO_POLE_EPS', STEREO_H, { STEREO_INF: inf }),
    STEREO_AZIMUTH_EPS: engineConstant(src, 'STEREO_AZIMUTH_EPS', STEREO_H),
  };
};

/**
 * Pins the stereographic-projection constants mobius_transforms.js mirrors to
 * their definitions in core/math/stereographic.h. STEREO_POLE_EPS is derived from
 * STEREO_INF on both sides, so the engine's expression is evaluated.
 */
test('projection constants match core/math/stereographic.h', { skip: engineSkip }, () => {
  const engine = stereoConstants();
  assert.equal(MB.STEREO_INF, engine.STEREO_INF, 'STEREO_INF drifted from the engine sentinel');
  assert.equal(MB.STEREO_POLE_EPS, engine.STEREO_POLE_EPS,
    'STEREO_POLE_EPS drifted from the engine pole cap');
  assert.equal(MB.STEREO_AZIMUTH_EPS, engine.STEREO_AZIMUTH_EPS,
    'STEREO_AZIMUTH_EPS drifted from the engine azimuth floor');
});

/**
 * Pins the GLSL prelude the mobius.html shader compiles to the same engine
 * definitions.
 */
test('glslProjectionFunctions constants match core/math/stereographic.h', { skip: engineSkip }, () => {
  const glsl = MB.glslProjectionFunctions;
  const { values } = glslConstants(glsl);
  for (const [name, value] of Object.entries(stereoConstants())) {
    const m = glsl.match(new RegExp(`const float ${name}\\s*=\\s*([^;]+);`));
    assert.ok(m, `glslProjectionFunctions does not declare ${name}`);
    assert.equal(values[name], value,
      `the shader's ${name} drifted from the engine`);
  }
});

// The spellings an engine projection or Mobius Complex body uses, paired
// with the JS the mobius_transforms port writes them as. Comments are stripped
// first so a `//` cannot swallow a later substitution.
const ENGINE_CPP_TO_JS = [
  [/\/\/[^\n]*/g, ''],
  [/std::numeric_limits<float>::min\(\)/g, '(2 ** -1022)'],
  [/\bstatic_cast<float>/g, ''],
  [/\bconst(?:expr)? (?:float|double)\b/g, 'const'],
  [/\b(?:float|double)\b/g, 'let'],
  [/\[\[unlikely\]\]/g, ''],
  [/\bstd::isfinite\(/g, 'Number.isFinite('],
  [/return\s*\{\s*([^,{}]+),\s*([^{}]+?)\s*\};/g, 'return { re: $1, im: $2 };'],
  [/\bstd::(max|min|abs)\(/g, 'Math.$1('],
  [/\bf(max|min)f\(/g, 'Math.$1('],
  [/\bsqrtf\(/g, 'Math.sqrt('],
  [/\bmath::Complex\b/g, 'Complex'],
  [/\b(?:projections::)?stereographic_detail::radial_scale\b/g, 'radial_scale'],
  [/\bmobius_detail::saturated_quotient\b/g, 'saturated_quotient'],
  [/\bprojections::(STEREO_[A-Z_]+)\b/g, '$1'],
  [/(\d)f\b/g, '$1'],
];

/**
 * Transpiles one `inline Complex NAME(...)` engine body into a JS function.
 * Both sides evaluate in doubles, so agreement is exact.
 * @param {string} src - The header defining this function.
 * @param {string} name - The function's C++ name.
 * @param {string[]} params - JS parameter names, in signature order.
 * @param {Object<string, number|Function>} bindings - Engine constants and
 *   source-transpiled helpers the body names.
 * @returns {(...args: any[]) => {re: number, im: number}} The transpiled function.
 */
function transpileEngineComplex(src, name, params, bindings) {
  let body = functionBody(src, name);
  for (const [pattern, replacement] of ENGINE_CPP_TO_JS) {
    body = body.replace(pattern, /** @type {string} */ (replacement));
  }
  body = constructorToObject(body, 'Complex');
  assert.doesNotMatch(body, /::|\b(?:sqrtf|fminf|fmaxf|float|Complex)\b/,
    `${name} still holds C++ this reader cannot translate: ${body}`);
  return Function(...Object.keys(bindings),
    `return function(${params.join(', ')}) { ${body} };`)(...Object.values(bindings));
}

// Sphere points the projection is compared over: the equator, a generic point,
// both poles, and the pole cap sampled off-axis so the azimuth branch runs.
const STEREO_POINTS = (() => {
  const points = [
    { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: -1, y: 0, z: 0 },
    { x: 0.48, y: 0.6, z: 0.64 }, { x: -0.36, y: 0.48, z: -0.8 },
    { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 },
  ];
  for (const y of [1 - MB.STEREO_POLE_EPS / 2, 1 - MB.STEREO_POLE_EPS * 1.5, 1 - 1e-4]) {
    const r = Math.sqrt(1 - y * y);
    for (const [ux, uz] of [[1, 0], [0, 1], [-Math.SQRT1_2, Math.SQRT1_2]]) {
      points.push({ x: r * ux, y, z: r * uz });
    }
  }
  return points;
})();

// Numerator/divisor pairs spanning project_div's branches: ordinary quotients,
// numerators that saturate on the relative test over real and non-real
// divisors, a divisor small enough that an absolute-guard division would zero it
// out, the 0/0 indeterminate form, magnitudes whose square leaves the
// representable range, and a nonzero divisor whose square underflows to zero,
// which the lift branch divides rather than reads as the pole.
const PROJECT_DIV_PAIRS = [
  [{ re: 4, im: 2 }, { re: 2, im: 0 }],
  [{ re: 1, im: -3 }, { re: -0.5, im: 0.25 }],
  [{ re: 1e5, im: 0 }, { re: 1, im: 0 }],
  [{ re: 1e5, im: 1e5 }, { re: 1, im: 0 }],
  [{ re: 1e4, im: 0 }, { re: 0, im: -1 }],
  [{ re: 1e-6, im: 0 }, { re: 4e-4, im: 0 }],
  [{ re: 0, im: 0 }, { re: 0, im: 0 }],
  [{ re: 1, im: 1 }, { re: 0, im: 0 }],
  [{ re: 1e20, im: 0 }, { re: 1e20, im: 0 }],
  [{ re: 3e30, im: -1e30 }, { re: 1e30, im: 0 }],
  [{ re: 3e200, im: -1e200 }, { re: 1, im: 0 }],
  [{ re: 1e-200, im: 1e-200 }, { re: 1e-260, im: 0 }],
  [{ re: 3e-160, im: -1e-160 }, { re: 1e-160, im: 0 }],
  [{ re: 2e-170, im: -1e-170 }, { re: 1e-170, im: 0 }],
  [{ re: 0, im: 3e-170 }, { re: 0, im: -1e-170 }],
  [{ re: 1e-160, im: 0 }, { re: 1e-170, im: 0 }],
];

/**
 * Pins mobius_transforms.js's stereo and projectDiv to the bodies of stereo and
 * project_div in stereographic.h and mobius.h, transpiled from the headers. No
 * WASM export reaches either in isolation.
 */
test('stereo and projectDiv match their engine projection and Mobius headers', { skip: engineSkip }, () => {
  const src = header(STEREO_H);
  const constants = stereoConstants();
  const radial_scale = transpileEngineComplex(
    src, 'radial_scale', ['direction', 'length', 'radius'], {});
  const lift = engineConstant(header(MATH_CONSTANTS_H), 'COMPLEX_UNDERFLOW_LIFT', MATH_CONSTANTS_H);
  assert.equal(MB.STEREO_UNDERFLOW_LIFT, lift);
  const bindings = { ...constants, radial_scale, COMPLEX_UNDERFLOW_LIFT: lift };
  const engineStereo = transpileEngineComplex(src, 'stereo', ['v'], bindings);
  const mobiusSrc = header(MOBIUS_H);
  const saturated_quotient = transpileEngineComplex(
    mobiusSrc, 'saturated_quotient', ['num', 'den'], bindings);
  const engineProjectDiv = transpileEngineComplex(
    mobiusSrc, 'project_div', ['num', 'den'], { ...bindings, saturated_quotient });

  for (const v of STEREO_POINTS) {
    const want = engineStereo(v);
    const got = MB.stereo(v);
    assert.equal(got.re, want.re, `stereo(${JSON.stringify(v)}).re drifted from the engine`);
    assert.equal(got.im, want.im, `stereo(${JSON.stringify(v)}).im drifted from the engine`);
  }
  for (const [num, den] of PROJECT_DIV_PAIRS) {
    const pair = `${JSON.stringify(num)} / ${JSON.stringify(den)}`;
    const want = engineProjectDiv(num, den);
    const got = MB.projectDiv(num, den);
    assert.equal(got.re, want.re, `projectDiv ${pair} .re drifted from the engine`);
    assert.equal(got.im, want.im, `projectDiv ${pair} .im drifted from the engine`);
  }
});

/**
 * The enumerators of an `enum class` whose members may carry explicit values,
 * keyed by the value each one is pinned to. A trailing unvalued COUNT is the
 * roster's size rather than a member of it.
 * @param {string} source - Engine header text.
 * @param {string} name - The enum's C++ name.
 * @returns {{roster: Map<number, string>, count: ?number}} Value -> enumerator
 *   name, and the COUNT sentinel's value when the enum declares one.
 */
function engineValuedEnumerators(source, name) {
  const m = source.match(new RegExp(`enum class ${name}\\s*:\\s*uint8_t\\s*\\{([^}]*)\\}`));
  assert.ok(m, `enum class ${name} not found - the reader is out of date`);
  const roster = new Map();
  let count = null;
  let next = 0;
  const members = m[1].replace(/\/\/[^\n]*/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const [at, member] of members.entries()) {
    const parsed = member.match(/^([A-Z][A-Z0-9_]*)(?:\s*=\s*(\d+))?$/);
    assert.ok(parsed, `${name}::${member} is not an enumerator this reader can value`);
    if (parsed[1] === 'COUNT') {
      assert.ok(parsed[2] === undefined && at === members.length - 1,
        `${name}::COUNT is not a trailing unvalued sentinel, so it does not give the size`);
      count = next;
      break;
    }
    next = parsed[2] === undefined ? next : Number(parsed[2]);
    roster.set(next, parsed[1]);
    next += 1;
  }
  return { roster, count };
}

/**
 * The non-static data members of a plain struct, in declaration order.
 * @param {string} source - Engine header text.
 * @param {string} name - The struct's C++ name.
 * @returns {{type: string, field: string}[]} Each member's declared type and name.
 */
function engineStructFields(source, name) {
  const m = source.match(new RegExp(`struct ${name} \\{([\\s\\S]*?)\\n\\};`));
  assert.ok(m, `struct ${name} not found - the reader is out of date`);
  const fields = [];
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  for (const decl of body.split(';')) {
    const text = decl.trim();
    if (!text || text.startsWith('static')) continue;
    if (/^(?:HS_SIZE_FLASH_MEMBER\s+)?bool\s+operator==\([^)]*\)\s+const\s*=\s*default$/.test(text)) continue;
    const member = text.match(/^(std::array<[^>]+>|[\w:]+)\s+(\w+)\s*(?:=[\s\S]+|\{\s*(?:\.\w+\s*=\s*[\w:]+\s*)?\})?$/);
    assert.ok(member, `unreadable member "${text}" in struct ${name} - the reader is out of date`);
    fields.push({ type: member[1], field: member[2] });
  }
  return fields;
}

test('the engine struct reader retains fields around a designated default', () => {
  const source = `struct Recipe {
  uint8_t schema_version = VERSION;
  AxisControls lightness{
      .center = PALETTE_DEFAULT_LIGHTNESS};
  std::array<float, 4> custom{};
  float hue_torsion = 0.0f;
};`;
  assert.deepEqual(engineStructFields(source, 'Recipe'), [
    { type: 'uint8_t', field: 'schema_version' },
    { type: 'AxisControls', field: 'lightness' },
    { type: 'std::array<float, 4>', field: 'custom' },
    { type: 'float', field: 'hue_torsion' },
  ]);
  for (const declaration of [
    'AxisControls lightness{.center = DEFAULT;',
    'AxisControls lightness{.center = };',
    'AxisControls lightness{DEFAULT};',
    'float next() const;',
  ]) {
    assert.throws(() => engineStructFields(`struct Recipe {\n${declaration}\n};`, 'Recipe'),
      /unreadable member/, declaration);
  }
});

function branchingLayout() {
  return header('core/animation/branch_growth/layout.h');
}

/**
 * The workbench names one enum field of the engine's branching decoder accepts.
 * @param {string} binding - Binding header text.
 * @param {string} decode - Body of its `decode_params`.
 * @param {string} field - Engine field name.
 * @param {string} key - Workbench parameter the field must be read from.
 * @param {string} type - Engine enum the names must select.
 * @returns {Map<string, string>} Workbench name -> enumerator.
 */
function engineNameTable(binding, decode, field, key, type) {
  const call = decode.match(new RegExp(
    `p\\.${field}\\s*=\\s*parse_name\\(\\s*read_str_field\\(js,\\s*"${key}"\\),\\s*(\\w+),\\s*p\\.${field}\\);`));
  assert.ok(call, `${field} is not decoded from ${key} - the parity reader is out of date`);
  const table = binding.match(new RegExp(
    `NamedValue<Animation::${type}>\\s+${call[1]}\\[\\]\\s*=\\s*\\{([\\s\\S]*?)\\};`));
  assert.ok(table, `${call[1]} not found for ${type} - the parity reader is out of date`);
  const rows = Array.from(table[1].matchAll(new RegExp(`\\{"([^"]+)",\\s*Animation::${type}::(\\w+)\\}`, 'g')),
    ([, name, value]) => /** @type {[string, string]} */ ([name, value]));
  assert.equal(rows.length, table[1].split('{').length - 1, `unreadable row in ${call[1]}`);
  return new Map(rows);
}

test('branching palette choices follow the engine enum order', { skip: engineSkip }, () => {
  const { roster } = engineValuedEnumerators(branchingLayout(), 'BranchPalette');
  assert.deepEqual(Object.keys(PALETTES), Array.from(roster.values(), (name) => name.toLowerCase()));
});

test('branchingCodeString exports scalar values in engine units', { skip: engineSkip }, () => {
  const decode = functionBody(header('targets/wasm/branch_growth_bindings.h'), 'decode_params');
  const pairs = Array.from(decode.matchAll(/p\.(\w+)\s*=\s*read_(\w+)_field\(js,\s*"([^"]+)"/g),
    ([, field, kind, key]) => ({field, kind, key}));
  const scalars = engineStructFields(branchingLayout(), 'BranchingParams')
    .filter(({type}) => !type.startsWith('Branch'));
  assert.deepEqual(pairs.map(({field}) => field).sort(), scalars.map(({field}) => field).sort());

  const params = {...BRANCHING_DEFAULTS};
  for (const [index, {key, kind}] of pairs.entries()) {
    if (kind !== 'bool') params[key] = kind === 'float' ? (index + 1) / 100 : index + 1;
  }
  for (const animateNoise of [true, false]) {
    const code = branchingCodeString({...params, animateNoise});
    const literals = new Map(Array.from(code.matchAll(/\.(\w+)\s*=\s*([^,\s]+),/g),
      ([, field, literal]) => [field, literal]));
    for (const {field, key, kind} of pairs) {
      const literal = literals.get(field);
      assert.ok(literal, field);
      if (kind === 'bool') {
        assert.equal(literal, String(animateNoise), field);
      } else {
        const expected = key === 'branchAngle' ? params[key] * Math.PI / 180 : params[key];
        assert.equal(Math.fround(Number(literal.replace(/[fu]$/, ''))), Math.fround(expected), field);
      }
    }
  }
});

test('branchingCodeString follows the engine field order and enum declarations', { skip: engineSkip }, () => {
  const cpp = branchingLayout();
  const fields = engineStructFields(cpp, 'BranchingParams');
  const emitted = Array.from(branchingCodeString(BRANCHING_DEFAULTS).matchAll(/\.(\w+)\s*=/g),
    ([, field]) => field);
  assert.deepEqual(emitted, fields.map(({ field }) => field));

  const source = readFileSync(new URL('../src/workbench/branching/branching_params.js', import.meta.url), 'utf8');
  const binding = header('targets/wasm/branch_growth_bindings.h');
  const decode = functionBody(binding, 'decode_params');
  const keys = Array.from(decode.matchAll(/read_\w+_field\(js,\s*"([^"]+)"/g), ([, key]) => key);
  assert.deepEqual(keys.sort(), Object.keys(BRANCHING_DEFAULTS).filter((key) => key !== 'compareNoise').sort());
  const optionSets = {
    growth_mode: ['growthMode', 'GROWTH_MODES'],
    root_layout: ['rootLayout', 'ROOT_LAYOUTS'],
    midpoint_mode: ['midpointMode', 'MIDPOINT_MODES'],
    fade_curve: ['fadeCurve', 'FADE_CURVES'],
    noise_type: ['noiseType', 'NOISE_TYPES'],
    steering_mode: ['steeringMode', 'STEERING_MODES'],
    color_mode: ['colorMode', 'COLOR_MODES'],
    palette: ['palette', null],
    stroke: ['stroke', 'STROKES'],
  };
  const enumFields = fields.filter(({ type }) => type.startsWith('Branch'));
  assert.deepEqual(enumFields.map(({ field }) => field).sort(), Object.keys(optionSets).sort());
  for (const { field, type } of enumFields) {
    const [key, setName] = optionSets[/** @type {keyof typeof optionSets} */ (field)];
    let options = Object.keys(PALETTES);
    if (setName) {
      const declaration = source.match(new RegExp(`const ${setName} = new Set\\((\\[[^\\]]+\\])\\);`));
      assert.ok(declaration, `could not read branching option set ${setName}`);
      options = JSON.parse(declaration[1].replaceAll("'", '"'));
    }
    assert.deepEqual(engineNameTable(binding, decode, field, key, type),
      new Map(options.map((option) => [option, option.toUpperCase()])), key);
    const { roster } = engineValuedEnumerators(cpp, type);
    for (const option of options) {
      const value = option.toUpperCase();
      assert.ok([...roster.values()].includes(value), `${type} does not declare ${value}`);
      const code = branchingCodeString({ ...BRANCHING_DEFAULTS, [key]: option });
      assert.ok(code.includes(`.${field} = Animation::${type}::${value},`),
        `${key}=${option} does not export to ${type}::${value}`);
    }
  }
});

/**
 * Every leaf field below a struct, keyed by the dotted path a C++ assignment
 * reaches it through.
 * @param {string} source - core/color/palette_recipe.h text.
 * @param {string} name - The root struct's C++ name.
 * @returns {Map<string, string>} Path -> the leaf's declared C++ type.
 */
function engineLeafFields(source, name) {
  const leaves = new Map();
  for (const { type, field } of engineStructFields(source, name)) {
    if (new RegExp(`struct ${type} \\{`).test(source)) {
      for (const [path, leafType] of engineLeafFields(source, type)) {
        leaves.set(`${field}.${path}`, leafType);
      }
    } else {
      leaves.set(field, type);
    }
  }
  return leaves;
}

/**
 * Checks the C++ generativePaletteCpp emits for a canonical recipe against the
 * declarations of PaletteRecipe and its nested control structs.
 */
test('generativePaletteCpp assigns the fields core/color/palette_recipe.h declares', { skip: engineSkip }, () => {
  const cpp = header(PALETTE_RECIPE_H);
  const want = engineLeafFields(cpp, 'PaletteRecipe');
  assert.ok(want.size >= 20, `read only ${want.size} recipe fields - the reader is out of date`);

  const recipe = defaultPaletteRecipe();
  recipe.domain = 4;
  recipe.hue.harmony = 5;
  recipe.lightness.curve = 1;
  recipe.chroma.curve = 0;
  const emitted = new Map([...generativePaletteCpp(recipe)
    .matchAll(/^recipe\.([\w.]+) = (.+);$/gm)].map(([, path, value]) => [path, value]));
  assert.deepEqual([...emitted.keys()].sort(), [...want.keys()].sort(),
    'the emitted paste no longer assigns exactly the PaletteRecipe fields the engine declares');

  for (const [path, type] of want) {
    const value = /** @type {string} */ (emitted.get(path));
    if (new RegExp(`enum class ${type}\\s*:`).test(cpp)) {
      const enumerator = value.match(new RegExp(`^${type}::([A-Z0-9_]+)$`));
      assert.ok(enumerator, `recipe.${path} is a ${type} but the paste assigns "${value}"`);
      const { roster } = engineValuedEnumerators(cpp, type);
      if (type === 'AxisCurve') {
        const curve = path === 'chroma.axis.curve' ? recipe.chroma.curve : recipe.lightness.curve;
        assert.equal(enumerator[1], roster.get(curve), path);
      } else assert.ok([...roster.values()].includes(enumerator[1]),
        `recipe.${path} assigns ${value}, which enum class ${type} does not declare`);
    } else if (type.startsWith('std::array<')) {
      const extent = type.match(/^std::array<float,\s*(\w+)>$/);
      assert.ok(extent, `recipe.${path} has an unreadable array type ${type}`);
      const size = /^\d+$/.test(extent[1]) ? Number(extent[1])
        : Number(cpp.match(new RegExp(`inline constexpr \\w+ ${extent[1]}\\s*=\\s*(\\d+);`))?.[1]);
      assert.ok(size > 0, `the extent ${extent[1]} of recipe.${path} was not found`);
      const braced = value.match(/^\{([^}]*)\}$/);
      assert.ok(braced, `recipe.${path} is a ${type} but the paste assigns "${value}"`);
      const elements = braced[1].split(',').map((element) => element.trim());
      assert.equal(elements.length, size, `recipe.${path} brace-initializes ${elements.length} of ${size} elements`);
      for (const element of elements) {
        assert.match(element, /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?f$/,
          `recipe.${path} element "${element}" is not a float literal`);
      }
    } else if (type === 'float') {
      assert.match(value, /^-?\d+\.\d+f$/, `recipe.${path} is not a float literal`);
    } else {
      assert.match(value, /^\d+$/, `recipe.${path} is not an integer literal`);
    }
  }
});

test('SIMPLE_SEEDS follows the leading BaseMesh enumerators', { skip: engineSkip }, () => {
  const names = [...header('core/mesh/base_mesh.h').matchAll(/\bX\((\w+),\s*"[^"]*"\)/g)]
    .map(([, name]) => name);
  assert.deepEqual(names.slice(0, SIMPLE_SEEDS.length), SIMPLE_SEEDS.map(upperSnake));
});

/** @param {string} source @returns {string} Body of `namespace IslamicStarsDetail`. */
function islamicStarsDetail(source) {
  const block = /namespace IslamicStarsDetail\s*\{([\s\S]*?)^\} \/\/ namespace IslamicStarsDetail/m.exec(source);
  assert.ok(block, 'namespace IslamicStarsDetail not found');
  return block[1];
}

for (const [name, engineName, value] of [
  ['MAX_BUILD_STEPS', 'MAX_BUILD_OPS', MAX_BUILD_STEPS],
  ['MAX_BUILD_FACES', 'MAX_BUILD_FACES', MAX_BUILD_FACES],
]) {
  test(`${name} matches the pinned shared build budget`, { skip: engineSkip }, () => {
    const source = header(ISLAMIC_STARS_H);
    assert.match(source, new RegExp(`static constexpr size_t ${name}\\s*=\\s*IslamicStarsDetail::${engineName};`));
    const match = new RegExp(`inline constexpr size_t ${engineName}\\s*=\\s*(\\d+);`)
      .exec(islamicStarsDetail(source));
    assert.ok(match, `IslamicStarsDetail::${engineName} not found`);
    assert.equal(value, Number(match[1]));
  });
}

test('every operator primitive count matches the installed engine lowering', { skip: engineSkip }, () => {
  const body = functionBody(header('core/mesh/recipe.h'), 'lower_step');
  const counts = new Map();
  for (const group of body.matchAll(/((?:\s*case Op::[A-Z_]+:)+)([\s\S]*?)break;/g)) {
    // Bevel emits one more primitive on either side of the half-step branch.
    const steps = group[2].replace(
      /if\s*\(step\.param == 0\.5f\)\s*(emit\([^;]+\);)\s*else\s*emit\([^;]+\);/, '$1');
    assert.doesNotMatch(steps, /\b(?:if|else)\b/, 'unrecognized conditional lowering');
    const count = [...steps.matchAll(/\bemit\(/g)].length;
    for (const entry of group[1].matchAll(/case Op::([A-Z_]+):/g)) {
      counts.set(entry[1].toLowerCase(), count);
    }
  }
  assert.deepEqual([...counts.keys()].sort(), [...KNOWN_OPS].sort(),
    'the lowering reader must account for every operator');
  for (const [op, count] of counts) assert.equal(LOWERING[op]?.(op).length ?? 1, count, op);
});

test('Lissajous initializer follows the engine aggregate member order', { skip: engineSkip }, () => {
  assert.deepEqual(engineStructFields(header('core/math/spherical.h'), 'LissajousParams'),
    ['m1', 'm2', 'a', 'domain'].map((field) => ({ type: 'float', field })));
  const emitted = lissajousCodeString(2, 3, 0.25, 1.5);
  assert.equal(emitted, 'math::LissajousParams{2.0f, 3.0f, 0.25f, 1.5f}');
});

test('engine struct reader ignores semicolons inside member comments', () => {
  const source = `struct Controls {
    /** Three active keys; the fourth is reserved. */
    float value = 1.0f;
    // Second field; still one declaration.
    float other = 2.0f;
};`;
  assert.deepEqual(engineStructFields(source, 'Controls'), [
    { type: 'float', field: 'value' }, { type: 'float', field: 'other' },
  ]);
});

test('closingDomain follows the pinned Comets traversal', { skip: engineSkip }, () => {
  const body = functionBody(header('effects/Comets.h'), 'static float closing_domain')
    .replace(/HS_CHECK\([\s\S]*?\);/, '').replace(/\s+/g, '');
  assert.equal(body, 'floatclosing_cycles=std::round(config.m2*config.domain/(2*math::PI_F));'
    + 'if(closing_cycles<1.0f)closing_cycles=1.0f;return2*math::PI_F*closing_cycles/config.m2;');
  const f32 = Math.fround;
  const twoPi = 2 * f32(Math.PI);
  for (const [m2, domain] of [[1, 4 * Math.PI], [1.06, 5.909], [1, 1],
    [4.01, 3.132], [62.16, 0.404], [8.75, 2.872], [1, 7 * Math.PI], [1, 5 * Math.PI]]) {
    const cycles = Math.max(1, Math.round(f32(f32(f32(m2) * f32(domain)) / twoPi)));
    assert.equal(closingDomain(m2, domain), f32(f32(twoPi * cycles) / f32(m2)));
  }
});

test('solid exports name engine categories and generator identifiers', { skip: engineSkip }, () => {
  const solids = header(SOLIDS_H);
  const generators = header('core/mesh/procedural_solids.h');
  const generated = generateRegistryCpp({ base: 'cube', ops: ['kis'] });
  const registryEntry = /\{"\w+",\s*generate_recipe<(\w+)>,\s*Category::COMPLEX,\s*&\1\}/;
  assert.match(solids, registryEntry);
  assert.match(generated, registryEntry);
  const category = generated.match(/Category::(\w+)/)[1];
  assert.match(solids, new RegExp(`enum class Category {[^}]*\\b${category}\\b`));
  const entries = [...solids.matchAll(/\{"(\w+)",\s*(\w+)::(\w+),/g)];
  assert.ok(entries.length > SIMPLE_SEEDS.length);
  for (const [, base, namespace, identifier] of entries) {
    const { funcName, recipe } = generateFuncAndRecipe({ base, ops: ['kis'] }, namespace);
    assert.equal(funcName, `${identifier}_kis`, base);
    assert.match(recipe, new RegExp(`${namespace}::${identifier}\\(a, b\\)`));
    assert.match(generators, new RegExp(`\\b${identifier}\\s*\\(`));
  }
});
