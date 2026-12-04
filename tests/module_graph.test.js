import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticSpecifiers, relativeImports, reachableModules } from './helpers/module_graph.js';

test('static specifiers include long import clauses and retain source order', () => {
  const names = Array.from({ length: 60 }, (_, index) => `long_name_${index}`).join(',\n');
  assert.deepEqual(staticSpecifiers(`import 'first';\nimport {${names}} from 'three';
    export { value } from 'second'; export * from 'third';
    // import './ignored_cases.js';
    /** @type {import('./ignored_type_cases.js').Value} */
    const text = "import 'ignored'"; import('dynamic');`),
  ['first', 'three', 'second', 'third']);
});

test('text imports resolve static, dynamic, JSDoc and worker dependencies across extensions', () => {
  assert.deepEqual(relativeImports(`import './side.mjs';
    export * from '../shared/base.js'; import('bare'); import('./dynamic.js');
    /** @type {import('../types/value.js').Value} */
    new Worker(new URL('./worker.js', import.meta.url));`, 'src/page/main.js'), [
    'src/page/side.mjs', 'src/shared/base.js', 'src/page/dynamic.js',
    'src/types/value.js', 'src/page/worker.js',
  ]);
});

test('reachability visits shared cycles once and respects caller exclusions', () => {
  const graph = { a: ['b', 'c'], b: ['a', 'd'], c: ['d'], d: ['unread'] };
  const visited = [];
  const reached = reachableModules(['a', 'a'], (file) => {
    visited.push(file);
    return graph[file];
  }, (file) => file !== 'd');
  assert.deepEqual([...reached], ['a', 'b', 'c']);
  assert.deepEqual(visited, ['a', 'b', 'c']);
});

test('every tests/**/*_cases.js module is imported by a test file', () => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const files = readdirSync(new URL('.', import.meta.url), { recursive: true })
    .map((file) => 'tests/' + String(file).replaceAll('\\', '/'));
  const cases = files.filter((file) => file.endsWith('_cases.js'));
  const imported = new Set(files.filter((file) => /\.(?:test|spec)\.m?js$/.test(file))
    .flatMap((file) => staticSpecifiers(readFileSync(repo + file, 'utf8'))
      .filter((specifier) => specifier.startsWith('./') || specifier.startsWith('../'))
      .map((specifier) => posix.normalize(posix.join(posix.dirname(file), specifier)))));
  assert.ok(cases.length > 0);
  assert.deepEqual(cases.filter((file) => !imported.has(file)), []);
});
