/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * The solids tool page's registry-paste generator: the C++ text a saved solid
 * contributes to solids.h: a registry Entry, OpStep table and authored Recipe.
 * Output is pasted verbatim into the engine.
 */

import {
  applyOp, meshOpFailure, releaseMesh, replayMeshOps, requireParams, unsweepableReason,
} from './solid_validation.js';
import {
  CATALAN_BASES, KNOWN_OPS, OP_DEFS, SIMPLE_SEEDS, chainOpName, opParams, opTopologyKey,
} from './solid_op_params.js';
import { generateFuncAndRecipe, snakeIdentifier } from './solid_codegen.js';
import { engineHalted } from '../../shared/engine_halt.js';
import { COLUMN_LIMIT, fillColumns, formatFloatCpp } from '../../shared/cpp_format.js';

const MAKE_RECIPE_ARGUMENT_COLUMN = 'make_recipe('.length;

/** Maximum lowered primitive steps accepted by the effect. */
export const MAX_BUILD_STEPS = 8;
/** Maximum face count of replay endpoints and morph intermediates. */
export const MAX_BUILD_FACES = 1152;
/** Composite operations expanded into engine primitives.
 * @type {Record<string, (op: import('./solid_op_params.js').ChainOp) => import('./solid_op_params.js').ChainOp[]>} */
export const LOWERING = {
  meta: () => ['ambo', 'dual', 'kis'],
  needle: () => ['dual', 'kis'],
  zip: () => ['kis', 'dual'],
  gyro: () => [{ op: 'snub', params: { t: 0.5, twist: 0 } }, 'dual'],
  bevel: (op) => ['ambo', opTopologyKey(op) === 'bevel:ambo'
    ? 'ambo' : { op: 'truncate', params: opParams(op) }],
};

/**
 * @param {import('./solid_op_params.js').ChainOp} op - Authored operation.
 * @returns {import('./solid_op_params.js').ChainOp[]} Lowered primitives.
 */
function lowerOp(op) {
  return LOWERING[chainOpName(op)]?.(op) ?? [op];
}

/**
 * Replays lowered primitives on the sacrificial validator and checks endpoint and bridge budgets.
 * @param {import('./solid_validation.js').ChainValidator} validator - Sacrificial engine provider.
 * @param {import('./solid_codegen.js').SolidSpec} item - Saved solid and authored operations.
 * @returns {Promise<void>} Resolves when every primitive endpoint and bridge fits.
 * @throws {Error} Rejects if the validator is unavailable, a mesh operation is
 *   refused, or an endpoint or bridge exceeds the face budget.
 */
export async function validateRegistryFaces(validator, item) {
  await validator.withValidator((mod) => {
    if (!mod) throw new Error('Registry validation engine unavailable');
    /** @type {{mesh: import('./solid_validation.js').MeshWrapper|null}} */
    const replay = { mesh: null };
    let halted = false;
    try {
      replay.mesh = mod.MeshOps.fromSolidName(item.base);
      const check = () => {
        if (!replay.mesh) throw new Error(meshOpFailure(mod, 'Registry mesh').message);
        const result = replay.mesh.getFaces();
        if (!result) throw new Error(meshOpFailure(mod, 'Registry faces').message);
        const faces = result.counts.length;
        if (faces > MAX_BUILD_FACES)
          throw new Error(`Registry endpoint has ${faces} faces; maximum is ${MAX_BUILD_FACES}`);
      };
      check();
      const primitives = item.ops.flatMap(lowerOp);
      const swept = primitives.every((primitive) => !unsweepableReason(primitive));
      let previousName = '';
      let currentName = '';
      let bridgeFaces = 0;
      replayMeshOps(replay, primitives, {
        before: (mesh, primitive, index) => {
          currentName = chainOpName(primitive);
          bridgeFaces = 0;
          if (currentName === 'dual' || (currentName === 'kis' && previousName !== 'dual')) {
            const faces = mesh.getFaces();
            if (!faces) throw new Error(meshOpFailure(mod, 'Registry faces').message);
            let indices = 0;
            for (const count of faces.counts) indices += count;
            const edges = indices / 2;
            const nextName = chainOpName(primitives[index + 1]);
            // Closed genus-zero meshes: ambo has E+2 faces; truncate has 3E edges.
            bridgeFaces = currentName === 'dual' && nextName !== 'kis' ? edges + 2 : 3 * edges + 2;
          }
        },
        apply: (mesh, primitive) => {
          try {
            return applyOp(mesh, primitive);
          } catch (error) {
            if (engineHalted(error, mod)) throw error;
            throw new Error(meshOpFailure(mod, `Op "${currentName}"`).message, { cause: error });
          }
        },
        after: () => {
          check();
          if (swept && bridgeFaces > MAX_BUILD_FACES)
            throw new Error(`Registry bridge has ${bridgeFaces} faces; maximum is ${MAX_BUILD_FACES}`);
          previousName = currentName;
        },
      });
    } catch (error) {
      halted = engineHalted(error, mod);
      validator.noteDeath(error);
      if (halted)
        throw new Error('Registry validation exceeded an engine mesh limit', { cause: error });
      throw error;
    } finally {
      if (!halted) {
        releaseMesh(mod, replay.mesh);
      }
    }
  });
}

/**
 * Converts a generator or registry name to UPPER_SNAKE for solids.h tables.
 * `truncated_icosahedron_hk58_chamfer63` becomes `TRUNCATED_ICOSAHEDRON_HK58_CHAMFER63`.
 * @param {string} name - The generator / registry name.
 * @returns {string} The UPPER_SNAKE form.
 */
export function upperSnake(name) {
  return snakeIdentifier(name).toUpperCase();
}

/**
 * One solids.h OpStep initializer. HANKIN carries radians (emitted as
 * `deg * D2R`), SNUB a (t, twist) pair, RELAX a live iteration count.
 * @param {import('./solid_op_params.js').ChainOp} o - The op, as a bare name or an {op, params} object.
 * @returns {string} The OpStep initializer.
 * @throws {Error} When the op is unknown, a parameterized op arrives without params, a
 *   hankin angle is not positive, or a relax iteration count is below 1.
 */
export function opStepCpp(o) {
  const opName = chainOpName(o);
  if (!KNOWN_OPS.has(opName)) {
    throw new Error(`opStepCpp: unknown op "${opName}" ` +
      `(expected one of ${[...KNOWN_OPS].join(', ')})`);
  }
  requireParams('opStepCpp', opName, o);
  const params = opParams(o);
  if (opName === 'hankin') {
    if (!(params.angle > 0)) {
      throw new Error(`opStepCpp: hankin param "angle" must be positive, got ${params.angle}`);
    }
    return `{Op::HANKIN, ${formatFloatCpp(params.angle)} * IslamicStarPatterns::D2R}`;
  }
  if (opName === 'snub') {
    return `{Op::SNUB, ${formatFloatCpp(params.t)}, ${formatFloatCpp(params.twist)}}`;
  }
  if (opName === 'relax') {
    // The engine's apply_step refuses a bake-less RELAX below one iteration.
    if (!(params.iter >= 1)) {
      throw new Error(`opStepCpp: relax param "iter" must be at least 1, got ${params.iter}`);
    }
    return `{Op::RELAX, ${formatFloatCpp(params.iter)}}`;
  }
  if (OP_DEFS[opName].params.t) {
    return `{Op::${opName.toUpperCase()}, ${formatFloatCpp(params.t)}}`;
  }
  return `{Op::${opName.toUpperCase()}}`;
}

const INDENT = 4;

/**
 * A doc comment on one line where it fits, otherwise filled at the column limit.
 * @param {string} text - The comment body, one line of words.
 * @returns {string} The comment.
 */
function docCommentCpp(text) {
  const single = `/** ${text} */`;
  if (single.length <= COLUMN_LIMIT) return single;
  return ['/**', ...fillColumns(text.split(' '), ' * '), ' */'].join('\n');
}

/**
 * Greedy fill of a token list at the column limit, matching clang-format.
 * @param {Array<string>} tokens - The space-separated tokens, in order.
 * @param {number} first - Column the first line starts at.
 * @param {number} rest - Column every later line starts at.
 * @returns {string} The filled text.
 */
function fillCpp(tokens, first, rest) {
  return fillColumns(tokens, ' '.repeat(first), ' '.repeat(rest)).map((line) => {
    if (line.length <= COLUMN_LIMIT || !line.includes('generate_recipe<')) return line;
    const split = line.indexOf('generate_recipe<') + 'generate_recipe<'.length;
    return `${line.slice(0, split)}\n${' '.repeat(rest + INDENT)}${line.slice(split)}`;
  }).join('\n');
}

/**
 * The head of a namespace-scope constant definition, wrapped as clang-format
 * does, with initializer elements starting on a new line.
 * @param {string} type - The declared type.
 * @param {string} declarator - The declared name plus any array suffix.
 * @returns {{prefix: string, indent: number}} The text up to and including the
 *   first initializer element's indentation, and the column that element
 *   starts at.
 */
function definitionHeadCpp(type, declarator) {
  const assign = `inline constexpr ${type} ${declarator} =`;
  const pad = ' '.repeat(INDENT);
  const deeper = ' '.repeat(2 * INDENT);
  // ' {' is what the one-line form adds past the assignment.
  if (assign.length + 2 <= COLUMN_LIMIT) {
    return { prefix: `${assign} {\n${pad}`, indent: INDENT };
  }
  if (assign.length <= COLUMN_LIMIT) {
    return { prefix: `${assign}\n${pad}{\n${deeper}`, indent: 2 * INDENT };
  }
  return {
    prefix: `inline constexpr ${type}\n${pad}${declarator} = {\n${deeper}`,
    indent: 2 * INDENT,
  };
}

/**
 * @param {string} name - Recipe identifier.
 * @param {string} seed - Qualified seed expression.
 * @param {string} steps - Primitive-step array expression.
 * @returns {string} Formatted C++ recipe definition.
 */
function recipeDefinitionCpp(name, seed, steps) {
  const declaration = `inline constexpr Recipe ${name} =`;
  const call = `make_recipe(${seed}, ${steps});`;
  if (`${declaration} ${call}`.length <= COLUMN_LIMIT) return `${declaration} ${call}`;
  const splitDeclaration = declaration.length > COLUMN_LIMIT;
  const head = splitDeclaration ? `inline constexpr Recipe\n    ${name} =` : declaration;
  const indent = splitDeclaration ? 8 : 4;
  const pad = ' '.repeat(indent);
  if (indent + call.length <= COLUMN_LIMIT) return `${head}\n${pad}${call}`;
  const argumentsFit = indent + seed.length + steps.length + 4 <= COLUMN_LIMIT;
  const alignedStepsFit = indent + MAKE_RECIPE_ARGUMENT_COLUMN + steps.length + 2 <= COLUMN_LIMIT;
  if ((argumentsFit || !alignedStepsFit)
      && (head.split('\n').at(-1) ?? '').length + ' make_recipe('.length <= COLUMN_LIMIT) {
    const argumentsText = fillColumns([`${seed},`, `${steps});`], pad).join('\n');
    return `${head} make_recipe(\n${argumentsText}`;
  }
  if (!alignedStepsFit) {
    const argumentsText = fillColumns([`${seed},`, `${steps});`], ' '.repeat(indent + 4)).join('\n');
    return `${head}\n${pad}make_recipe(\n${argumentsText}`;
  }
  return `${head}\n${pad}make_recipe(${seed},\n${' '.repeat(indent + MAKE_RECIPE_ARGUMENT_COLUMN)}${steps});`;
}

/**
 * @param {import('./solid_codegen.js').SolidSpec} item - The solid spec.
 * @param {string} funcName - Its generated C++ function name.
 * @returns {string} The engine registry display name.
 */
export function registryDisplayName(item, funcName) {
  return item.base + funcName.slice(snakeIdentifier(item.base).length);
}

/**
 * Emits the solids.h registry paste for a saved solid: a Category::COMPLEX
 * islamic_registry entry naming its recipe generator, OpStep table and authored Recipe.
 * @param {import('./solid_codegen.js').SolidSpec} item - The solid spec (see generateFuncAndRecipe).
 * @returns {string} The C++ paste.
 * @throws {Error} When the spec is invalid, the seed is absent from simple_registry,
 *   or the lowered chain or mesh exceeds the effect's build limits.
 */
export function generateRegistryCpp(item) {
  const { funcName } = generateFuncAndRecipe(item);
  const displayName = registryDisplayName(item, funcName);
  if ((item.fCount ?? 0) > MAX_BUILD_FACES) {
    throw new Error(`generateRegistryCpp: mesh has ${item.fCount} faces; IslamicStars supports at most ${MAX_BUILD_FACES}`);
  }

  const seedName = item.base;
  if (CATALAN_BASES.has(seedName)) {
    throw new Error(`generateRegistryCpp: seed "${seedName}" is a Catalan solid, `
      + 'which Recipe::seed cannot index — no registry takes this solid; '
      + 'rebuild the chain from a Platonic or Archimedean seed');
  }
  if (!SIMPLE_SEEDS.includes(seedName)) {
    throw new Error(`generateRegistryCpp: seed "${seedName}" names no Platonic or Archimedean solid`);
  }

  const stepsName = `${upperSnake(funcName)}_STEPS`;
  const recipeName = `${upperSnake(funcName)}_RECIPE`;
  const stepList = item.ops.map(opStepCpp);
  const primitives = item.ops.flatMap(lowerOp);
  if (primitives.length > MAX_BUILD_STEPS) {
    throw new Error(`generateRegistryCpp: the chain lowers to ${primitives.length} `
      + `primitive steps; IslamicStars supports at most ${MAX_BUILD_STEPS}`);
  }
  const reason = primitives.map(unsweepableReason).find(Boolean);
  const morphNotice = reason ? '// islamic_registry entries must be morph-feasible.\n'
    + fillColumns(reason.split(' '), '// ').join('\n') + '\n' : '';
  const table = definitionHeadCpp('OpStep', `${stepsName}[]`);
  const liveRelaxIterations = item.ops.reduce((count, step) => count
    + (typeof step !== 'string' && step.op === 'relax' ? opParams(step).iter : 0), 0);
  const relaxNotice = liveRelaxIterations > 0
    ? `// Live relax: ${liveRelaxIterations} ${liveRelaxIterations === 1 ? 'iteration runs' : 'iterations run'} on the device;\n`
      + '// add a RelaxBakes entry before shipping.\n' : '';
  return morphNotice + relaxNotice
    + `// clang-format off\n${docCommentCpp(`Step table for ${funcName}.`)}\n`
    + `${table.prefix}${stepList.join(`,\n${' '.repeat(table.indent)}`)},\n};\n// clang-format on\n`
    + `${docCommentCpp(`Authored recipe for ${funcName}.`)}\n`
    + `${recipeDefinitionCpp(recipeName, `BaseMesh::${upperSnake(seedName)}`, stepsName)}\n\n`
    + (reason ? '' : '// Append this Entry to islamic_registry.\n')
    + fillCpp([
      `{"${displayName}",`,
      `generate_recipe<${recipeName}>,`,
      'Category::COMPLEX,',
      `&${recipeName}},`,
    ], INDENT, INDENT + 1);
}
