// Check both typecheck rosters against reachable imports, @ts-check files,
// and every root, src/ and scripts/ module.
import { relativeImports, reachableModules } from './helpers/module_graph.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sep } from 'node:path';
import { scratchDir, writeFileAt } from './helpers/fixture_repo.js';

const ROOT = new URL('../', import.meta.url);

// Engine-installed Emscripten glue and shader compiler are checked upstream.
// Compiled glue imports resolve through their emitted .d.ts siblings.
const NOT_CHECKED = new Set([
  'generated/holosphere_wasm.js', 'generated/segment_geometry.js', 'generated/shader/shader_workbench.mjs',
  'generated/shader/composed_effect_roster.mjs',
]);

// Top-level directories never entered: dependency and git metadata, the linked worktrees, the vendored
// third-party drops, the engine checkout and its installed bundle, the staged site (_site), local agent
// tooling (.claude, prompts), and tests/, which tsconfig.json puts out of scope.
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.worktrees', 'vendor', 'three.js', 'tests', 'engine', 'engine-bundle',
  '_site', '.claude', 'prompts',
]);

/**
 * Reads both typecheck configs, accepting whole-line comments in tsconfig.json.
 * @returns {Object} Main and scripts configs, with the combined roster and each entry's source config.
 */
function readTsconfig() {
  const text = readFileSync(new URL('tsconfig.json', ROOT), 'utf8');
  const stripped = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');
  const config = JSON.parse(stripped);
  const scripts = JSON.parse(readFileSync(new URL('tsconfig.scripts.json', ROOT), 'utf8'));
  config.fileSources = new Map([
    ...config.files.map((file) => [file, 'tsconfig.json']),
    ...scripts.files.map((file) => [file, 'tsconfig.scripts.json']),
  ]);
  config.files.push(...scripts.files);
  return {...config, scripts};
}

/**
 * The relative-module specifiers one file imports, resolved against the
 * importing file's directory.
 * @param {string} file - Repo-relative module path.
 * @returns {string[]} Imported module paths, repo-relative.
 */
function importsOf(file) {
  const importer = new URL(file, ROOT);
  const source = readFileSync(importer, 'utf8');
  return relativeImports(source, file).map((relative) => {
    const declaration = relative.replace(/\.js$/, '.d.ts');
    return !existsSync(new URL(relative, ROOT)) && existsSync(new URL(declaration, ROOT))
      ? declaration : relative;
  });
}

/**
 * Every module reachable from the roster, the roster included.
 * @param {string[]} roster - The combined typecheck `files` rosters.
 * @returns {Set<string>} The transitive closure, minus what is not checked.
 */
function reachableFrom(roster) {
  return reachableModules(roster, importsOf, (file) => !NOT_CHECKED.has(file));
}

/**
 * Every in-scope source carrying a `// @ts-check` pragma.
 * @param {string} dir - Repo-relative directory, '' for the root.
 * @param {URL} [root] - Root directory URL.
 * @returns {string[]} Repo-relative module paths.
 */
function pragmaFilesUnder(dir, root = ROOT) {
  const found = [];
  for (const entry of readdirSync(new URL(dir, root), { withFileTypes: true })) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      if (dir === '' && (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.hs-tmp-'))) continue;
      found.push(...pragmaFilesUnder(`${path}/`, root));
    } else if (/\.m?js$/.test(entry.name) && !NOT_CHECKED.has(path)) {
      if (/^\s*\/\/\s*@ts-check\s*$/m.test(readFileSync(new URL(path, root), 'utf8'))) {
        found.push(path);
      }
    }
  }
  return found;
}

test('pragma discovery excludes installer recovery copies', (t) => {
  const root = scratchDir(t, 'roster-recovery-');
  const module = 'generated/engine_contract.mjs';
  writeFileAt(root, module, '// @ts-check\n');
  writeFileAt(root, `.hs-tmp-recovery/${module}`, '// @ts-check\n');
  writeFileAt(root, '_site/src/segments/segment_worker.js', '// @ts-check\n');
  writeFileAt(root, '_site/generated/holosphere_wasm.js', '// @ts-check\n');
  assert.deepEqual(pragmaFilesUnder('', pathToFileURL(root + sep)), [module]);
});

test('every module the typecheck roster reaches is itself on the roster', () => {
  const roster = readTsconfig().files;
  const missing = [...reachableFrom(roster)].filter((f) => !roster.includes(f));

  assert.deepEqual(missing, [],
    'add each reached module to tsconfig.json files so its coverage is explicit');
});

test('every `// @ts-check` module is on the typecheck roster', () => {
  const roster = readTsconfig().files;
  const inert = pragmaFilesUnder('').filter((f) => !roster.includes(f));

  assert.deepEqual(inert, [],
    'the pragma only bites on a file tsc actually compiles — add it to '
    + 'tsconfig.json "files" or drop the pragma, which otherwise reads as '
    + 'coverage the file does not have');
});

test('the typecheck roster lists no module that has gone away', () => {
  const { files, fileSources } = readTsconfig();
  for (const file of files) {
    assert.ok(existsSync(fileURLToPath(new URL(file, ROOT))),
      `${fileSources.get(file)} "files" lists ${file}, which no longer exists`);
  }
});

test('both typechecks check JavaScript, nullability and implicit any', () => {
  const {compilerOptions: options, scripts} = readTsconfig();
  assert.equal(options.strictNullChecks, true,
    'the roster exists to catch drift in the postMessage payloads; with '
    + 'strictNullChecks off a null field reads as its own type and nothing trips');
  assert.equal(options.noImplicitAny, true,
    'an unannotated parameter degrades to `any` and stops checking its callers');
  assert.equal(scripts.extends, './tsconfig.json');
  const scriptOptions = {...options, ...scripts.compilerOptions};
  for (const config of [options, scriptOptions]) {
    assert.equal(config.checkJs, true);
    assert.equal(config.noCheck ?? false, false);
  }
  assert.equal(scriptOptions.strictNullChecks, true);
  assert.equal(scriptOptions.noImplicitAny, true);
});

test('every not-checked module has a declaration file on the roster', () => {
  const { files: roster, fileSources } = readTsconfig();
  for (const file of NOT_CHECKED) {
    const declaration = file.endsWith('.mjs')
      ? file.replace(/\.mjs$/, '.d.mts') : file.replace(/\.js$/, '.d.ts');
    assert.ok(roster.includes(declaration),
      `${file} is exempt from the typecheck but a rostered module imports it; `
      + `without ${declaration} on tsconfig.json "files" the import has no `
      + 'checked contract for generated code');
    assert.ok(existsSync(fileURLToPath(new URL(declaration, ROOT))),
      `${fileSources.get(declaration)} "files" lists ${declaration}, which does not exist`);
  }
});

test('the typecheck roster stays inside its stated scope', () => {
  const { files, fileSources } = readTsconfig();
  for (const file of files) {
    assert.ok(!file.startsWith('tests/'),
      `${fileSources.get(file)} "files" lists ${file}: tests/ is deliberately out of scope`);
    assert.ok(!NOT_CHECKED.has(file),
      `${fileSources.get(file)} "files" lists ${file}, which is a generated install output`);
  }
});

const SOURCE_EXEMPTIONS = {
  'eslint.config.mjs': 'ESLint configuration loaded by the lint gate; no application callers.',
  'scripts/browser-smoke.mjs': 'Browser automation entry point; browser harness types are not yet declared.',
  'scripts/browser.mjs': 'Browser discovery and launch helpers require typed Puppeteer options.',
  'scripts/check-cdn-integrity.mjs': 'Required CI gate; not yet annotated.',
  'scripts/generate-importmap.mjs': 'Generated import-map writer validated by output parity tests.',
  'scripts/lissajous-probe.mjs': 'Browser probe callbacks require DOM element narrowing.',
  'scripts/mobius-probe.mjs': 'Browser probe callbacks require DOM element narrowing.',
  'scripts/palettes-probe.mjs': 'Browser probe callbacks require DOM element narrowing.',
  'scripts/panel-probe.mjs': 'Browser probe callbacks require DOM element narrowing.',
  'scripts/probe_harness.mjs': 'Shared browser probe harness needs Puppeteer callback types.',
  'scripts/record-module-loads.mjs': 'Node loader hook checked through test discovery integration.',
  'scripts/require-tests.mjs': 'Test-discovery bootstrap outside deployment staging.',
  'scripts/run-tests.mjs': 'Test runner wrapper outside deployment staging.',
  'scripts/solids-probe.mjs': 'Browser probe callbacks require DOM element narrowing.',
  'scripts/vendor-imports.mjs': 'Import parser helpers require AST node types.',
  'scripts/workbench-probe.mjs': 'Browser probe callbacks require DOM element narrowing.',
  'vendor-importmap.js': 'Offline import-map model; its source and generated variants are evaluated by sandbox tests.',
};

test('every source module is typechecked or has a written exemption', () => {
  const roster = readTsconfig().files;
  const modules = readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.m?js$/.test(entry.name))
    .map((entry) => entry.name);
  const collect = (directory) => {
    for (const entry of readdirSync(new URL(directory, ROOT), { withFileTypes: true })) {
      const path = `${directory}${entry.name}`;
      if (entry.isDirectory()) collect(`${path}/`);
      else if (/\.m?js$/.test(entry.name)) modules.push(path);
    }
  };
  collect('src/');
  collect('scripts/');
  const exemptions = SOURCE_EXEMPTIONS;
  for (const [file, reason] of Object.entries(exemptions)) assert.ok(reason.trim(), file);
  assert.deepEqual(modules.filter((file) => !roster.includes(file)).sort(),
    Object.keys(exemptions).sort(),
    'add each source module to tsconfig.json or explain its exemption; remove stale exemptions');
});
