// The static import graph of a repo module, read from source text.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'espree';

const STATIC_MODULE_TYPES = new Set(['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration']);
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const RELATIVE_SPECIFIER = /\b(?:(?:from|import)\s*\(?|new\s+Worker\s*\(\s*new\s+URL\s*\()\s*["'](\.{1,2}\/[^"']+)["']/g;

/**
 * Text-level relative imports, including dynamic/JSDoc imports and Worker URLs.
 * @param {string} source @param {string} importer Repo-relative path.
 * @returns {string[]} Resolved repo-relative paths, in source order.
 */
export function relativeImports(source, importer) {
  return [...source.matchAll(RELATIVE_SPECIFIER)]
    .map(([, specifier]) => posix.normalize(posix.join(posix.dirname(importer), specifier)));
}

/**
 * @param {string[]} entries Entry paths.
 * @param {(file: string) => string[]} importsOf Resolved dependencies of a path.
 * @param {(file: string) => boolean} [accept] Whether to enter a path.
 * @returns {Set<string>} Accepted reachable paths, including entries.
 */
export function reachableModules(entries, importsOf, accept = () => true) {
  const reached = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.shift();
    if (reached.has(file) || !accept(file)) continue;
    reached.add(file);
    queue.push(...importsOf(file));
  }
  return reached;
}

/**
 * @param {string} source - Module source text.
 * @param {{includeDynamic?: boolean}} [options] - Whether to collect literal dynamic imports.
 * @returns {string[]} Specifiers, in source order.
 */
export function moduleSpecifiers(source, {includeDynamic = true} = {}) {
  const {body} = parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
  const specifiers = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if ((STATIC_MODULE_TYPES.has(node.type) || (includeDynamic && node.type === 'ImportExpression'))
        && typeof node.source?.value === 'string')
      specifiers.push(node.source.value);
    if (includeDynamic) {
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else visit(value);
      }
    }
  };
  body.forEach(visit);
  return specifiers;
}

/**
 * @param {string} source - Module source text.
 * @returns {string[]} Static import/export-from specifiers, in source order.
 */
export function staticSpecifiers(source) {
  return moduleSpecifiers(source, {includeDynamic: false});
}

/**
 * Walks a module's static import graph. Only a relative specifier is followed;
 * a bare one is recorded as an edge and left unresolved, so the caller decides
 * whether it is a defect.
 * @param {string} entry - Repo-relative, forward-slashed module path.
 * @returns {{modules: string[], edges: Array<{from: string, specifier: string}>}}
 *   Every module reached, sorted, and every static import found on the way.
 */
export function staticModuleGraph(entry) {
  const edges = [];
  const reached = reachableModules([entry], (file) => {
    const source = readFileSync(join(REPO, file), 'utf8');
    const imports = [];
    for (const specifier of staticSpecifiers(source)) {
      edges.push({ from: file, specifier });
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        imports.push(posix.normalize(posix.join(posix.dirname(file), specifier)));
      }
    }
    return imports;
  });
  return { modules: [...reached].sort(), edges };
}
