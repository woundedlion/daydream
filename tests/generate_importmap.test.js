// scripts/generate-importmap.mjs rewrites each tracked HTML page's static import
// map and CSP hash. The subprocess reads package.json and tracked sources from the
// temporary fixture selected by `--root`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fixtureRepo,
  expectFailure,
  isolatedGitEnv,
} from './helpers/fixture_repo.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT_SRC = resolve(HERE, '../scripts/generate-importmap.mjs');

const PKG = JSON.stringify({
  dependencies: { three: '0.183.1', 'lil-gui': '0.21.0' },
}, null, 2);

// A page whose map and policy predate the pins in PKG.
const PAGE = '<html><head><meta http-equiv="Content-Security-Policy" ' +
  'content="default-src \'self\'; script-src \'self\' \'unsafe-inline\' https://cdn.jsdelivr.net ' +
  'https://cdn.jsdelivr.net/npm/three@0.0.0/">' +
  '<script type="importmap">{"imports":{}}</script></head><body>tail</body></html>\n';

// Stand-in module bodies; the test asserts the baked hash is of exactly these.
const THREE_BODY = '// fixture three.module.js\n';
const ORBIT_BODY = '// fixture OrbitControls.js\n';
const LIL_BODY = '// fixture lil-gui.esm.min.js\n';
const sri = (body) => `sha384-${createHash('sha384').update(body).digest('base64')}`;

/** Recreates the fixture's package, page and source tree. */
const buildRoot = () => {
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  writeFileSync(join(root, 'package.json'), PKG);
  writeFileSync(join(root, 'index.html'), PAGE);
  execFileSync('git', ['init', '-q'], { cwd: root, env });
  execFileSync('git', ['add', 'package.json', 'index.html'], { cwd: root, env });
};

const root = fixtureRepo('importmap-', buildRoot);

const env = isolatedGitEnv();

const CDN = 'https://cdn.jsdelivr.net/npm';
const THREE = `${CDN}/three@0.183.1`;
const LIL_GUI = `${CDN}/lil-gui@0.21.0/dist/lil-gui.esm.min.js`;
const addonUrl = (path) => `${THREE}/examples/jsm/${path}`;

/** Reads the import-map text of a generated page. */
const mapText = (page) => page.match(/<script type="importmap">([^<]+)<\/script>/)[1];

/** Runs the tracked script against the fixture with the given args and returns the page's import map. */
const run = (...args) => {
  writeFileSync(join(root, 'index.html'), PAGE);
  execFileSync(process.execPath, [SCRIPT_SRC, '--root', root, ...args],
    { env });
  return JSON.parse(mapText(readFileSync(join(root, 'index.html'), 'utf8')));
};

/** Runs the tracked script against the fixture expecting failure and returns its stderr. */
const runExpectingFailure = (...args) => expectFailure(process.execPath,
  [SCRIPT_SRC, '--root', root, ...args], { env });

/**
 * Installs the node_modules copies the CDN integrity hashes are computed from,
 * plus a source file importing an addon so the addon scan has something to find.
 * @param {{threeVersion?: string, lilGuiVersion?: string}} [opts] - Installed versions.
 */
const installModules = ({ threeVersion = '0.183.1', lilGuiVersion = '0.21.0' } = {}) => {
  const three = join(root, 'node_modules', 'three');
  mkdirSync(join(three, 'build'), { recursive: true });
  mkdirSync(join(three, 'examples', 'jsm', 'controls'), { recursive: true });
  writeFileSync(join(three, 'package.json'), JSON.stringify({ version: threeVersion }));
  writeFileSync(join(three, 'build', 'three.module.js'), THREE_BODY);
  writeFileSync(join(three, 'examples', 'jsm', 'controls', 'OrbitControls.js'), ORBIT_BODY);

  const lil = join(root, 'node_modules', 'lil-gui');
  mkdirSync(join(lil, 'dist'), { recursive: true });
  writeFileSync(join(lil, 'package.json'), JSON.stringify({ version: lilGuiVersion }));
  writeFileSync(join(lil, 'dist', 'lil-gui.esm.min.js'), LIL_BODY);

  mkdirSync(join(root, 'src/renderer'), { recursive: true });
  writeFileSync(join(root, 'src/renderer/driver.js'),
    "import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\n");
  execFileSync('git', ['add', 'src/renderer/driver.js'], { cwd: root, env });
};

/** Places the vendored entry points the --local probes require under ROOT. */
const vendorLocal = () => {
  mkdirSync(join(root, 'three.js', 'build'), { recursive: true });
  writeFileSync(join(root, 'three.js', 'build', 'three.module.js'), '');
  mkdirSync(join(root, 'node_modules', 'lil-gui', 'dist'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'lil-gui', 'dist', 'lil-gui.esm.min.js'), '');
};

test('default mode maps both libraries to their pinned CDN versions', () => {
  installModules();
  assert.deepEqual(run().imports, {
    three: `${THREE}/build/three.module.js`,
    'three/addons/': `${THREE}/examples/jsm/`,
    'lil-gui': LIL_GUI,
  });
  assert.ok(readFileSync(join(root, 'index.html'), 'utf8').endsWith('<body>tail</body></html>\n'),
    'the page body is preserved');
});

/** Verifies each CDN module's hash is the sha384 of the installed node_modules bytes. */
test('default mode bakes sha384 hashes of the installed modules', () => {
  installModules();
  assert.deepEqual(run().integrity, {
    [`${THREE}/build/three.module.js`]: sri(THREE_BODY),
    [addonUrl('controls/OrbitControls.js')]: sri(ORBIT_BODY),
    [LIL_GUI]: sri(LIL_BODY),
  });
});

/** Verifies only the addons the sources actually import are pinned (integrity keys are exact URLs). */
test('the addon scan pins only the addons the sources import', () => {
  installModules();
  mkdirSync(join(root, 'node_modules', 'three', 'examples', 'jsm', 'renderers'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'three', 'examples', 'jsm', 'renderers', 'CSS2DRenderer.js'), '');
  const { integrity } = run();
  assert.ok(addonUrl('controls/OrbitControls.js') in integrity);
  assert.ok(!(addonUrl('renderers/CSS2DRenderer.js') in integrity),
    'an installed but unimported addon is not pinned');
});

/** Verifies a served .mjs is scanned too. */
test('the addon scan reaches .mjs sources', () => {
  installModules();
  mkdirSync(join(root, 'node_modules', 'three', 'examples', 'jsm', 'renderers'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'three', 'examples', 'jsm', 'renderers', 'CSS2DRenderer.js'), '');
  mkdirSync(join(root, 'shader'), { recursive: true });
  writeFileSync(join(root, 'shader', 'workbench.mjs'),
    "import 'three/addons/renderers/CSS2DRenderer.js';\n");
  execFileSync('git', ['add', 'shader/workbench.mjs'], { cwd: root, env });
  assert.ok(addonUrl('renderers/CSS2DRenderer.js') in run().integrity,
    'an addon a browser-loaded .mjs imports must be pinned, or it ships with no SRI hash');
});

/** Verifies ignored or otherwise untracked sources cannot steer generated entries. */
test('the addon scan ignores untracked working-tree files', () => {
  installModules();
  mkdirSync(join(root, 'prompts'), { recursive: true });
  writeFileSync(join(root, 'prompts', 'draft.html'),
    "<script type='module'>import 'three/addons/renderers/UntrackedRenderer.js';</script>\n");
  assert.ok(!(addonUrl('renderers/UntrackedRenderer.js') in run().integrity));
});

/** Verifies a node_modules that does not match the pinned version is refused, not hashed. */
test('a node_modules version mismatch fails instead of baking an unservable hash', () => {
  installModules({ threeVersion: '0.182.0' });
  const err = runExpectingFailure();
  assert.match(err, /node_modules\/three is 0\.182\.0 but package\.json pins 0\.183\.1/);
});

/** Verifies a missing node_modules fails rather than emitting a hash-free import map. */
test('a missing node_modules fails with an npm ci hint', () => {
  const err = runExpectingFailure();
  assert.match(err, /node_modules\/three is missing/);
  assert.match(err, /npm ci/);
});

/** Verifies --local resolves each library to 'local' only when its vendored entry point exists. */
test('--local mode bakes local resolution when the entry points are present', () => {
  vendorLocal();
  assert.deepEqual(run('--local'), {
    imports: {
      three: './three.js/build/three.module.js',
      'three/addons/': './three.js/examples/jsm/',
      'lil-gui': './node_modules/lil-gui/dist/lil-gui.esm.min.js',
    },
  });
});

/** Verifies --local falls back to cdn for a library whose entry point is missing. */
test('--local falls back to cdn when an entry point is absent', () => {
  installModules();
  const { imports, integrity } = run('--local');
  assert.equal(imports.three, `${THREE}/build/three.module.js`);
  assert.equal(imports['lil-gui'], './node_modules/lil-gui/dist/lil-gui.esm.min.js');
  assert.equal(integrity[imports.three], sri(THREE_BODY), 'the cdn-resolved library is still hashed');
  assert.equal(integrity[imports['lil-gui']], undefined, 'the locally vendored one is not');
});

test('--pages-root redirects the output without touching the tracked page', () => {
  installModules();
  const pages = join(root, 'pages.out');
  mkdirSync(pages);
  run('--pages-root', pages);
  assert.equal(JSON.parse(mapText(readFileSync(join(pages, 'index.html'), 'utf8'))).imports['lil-gui'], LIL_GUI);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), PAGE);
});

test('--pages-root requires a path', () => {
  assert.match(runExpectingFailure('--pages-root'), /--pages-root requires a path/);
  assert.match(runExpectingFailure('--pages-root', '--local'), /--pages-root requires a path/);
});

test('computed addon imports cannot bypass the integrity inventory', () => {
  installModules();
  writeFileSync(join(root, 'computed.js'), "const base = 'three/addons/'; import(base + 'controls/OrbitControls.js');");
  execFileSync('git', ['add', 'computed.js'], { cwd: root, env });
  assert.match(runExpectingFailure(), /module imports must use literal specifiers/);
});

test('escaped literal addon specifiers are included in the integrity inventory', () => {
  installModules();
  const renderers = join(root, 'node_modules/three/examples/jsm/renderers');
  mkdirSync(renderers, { recursive: true });
  writeFileSync(join(renderers, 'CSS2DRenderer.js'), '// CSS2DRenderer fixture\n');
  writeFileSync(join(root, 'escaped.js'), "import('three/addons/renderers/CSS2DRenderer\\u002ejs');");
  execFileSync('git', ['add', 'escaped.js'], { cwd: root, env });
  assert.ok(addonUrl('renderers/CSS2DRenderer.js') in run().integrity);
});

test('--root requires a path', () => {
  assert.match(expectFailure(process.execPath, [SCRIPT_SRC, '--root'], { env }),
    /--root requires a path/);
  assert.match(expectFailure(process.execPath, [SCRIPT_SRC, '--root', '--local'], { env }),
    /--root requires a path/);
});

test('--vendor-root requires a path', () => {
  assert.match(expectFailure(process.execPath, [SCRIPT_SRC, '--root', root, '--vendor-root'], {env}),
    /--vendor-root requires a path/);
  assert.match(expectFailure(process.execPath, [SCRIPT_SRC, '--root', root, '--vendor-root', '--local'], {env}),
    /--vendor-root requires a path/);
});

test('transitive Three imports cannot escape the package', () => {
  installModules();
  writeFileSync(join(root, 'node_modules/three/build/three.module.js'),
    "import '../../outside.js';\n");
  assert.match(runExpectingFailure(), /Three import escapes its package: \.\.\/\.\.\/outside\.js/);
});

test('transitive Three module and addon imports receive hashes for their own bytes', () => {
  installModules();
  const bodies = {
    'build/three.module.js': "export * from './three.core.js';\n",
    'build/three.core.js': "import './chunk.js';\n",
    'build/chunk.js': '// shared chunk\n',
    'examples/jsm/controls/OrbitControls.js': "import './sibling.js';\n",
    'examples/jsm/controls/sibling.js': '// addon sibling\n',
  };
  for (const [path, body] of Object.entries(bodies))
    writeFileSync(join(root, 'node_modules/three', path), body);
  const { imports, integrity } = run();
  for (const [path, body] of Object.entries(bodies)) {
    const url = new URL(`../${path}`, imports.three);
    assert.equal(integrity[url.href], sri(body), path);
  }
});

for (const dependency of ['three', 'lil-gui']) {
  test(`the ${dependency} dependency must use an exact version`, () => {
    installModules();
    const pkg = JSON.parse(PKG);
    pkg.dependencies[dependency] = `^${pkg.dependencies[dependency]}`;
    writeFileSync(join(root, 'package.json'), JSON.stringify(pkg));
    assert.match(runExpectingFailure(), /must be an exact version, not a range/);
  });
}

test('a tree with no import-map page fails without rewriting its pages', () => {
  installModules();
  const source = '<html></html>\n';
  writeFileSync(join(root, 'index.html'), source);
  assert.match(runExpectingFailure(), /no tracked page carries an import map/);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), source);
});

test('static page regeneration updates the import map and its CSP package sources and hash', () => {
  installModules();
  run();
  const output = readFileSync(join(root, 'index.html'), 'utf8');
  const body = mapText(output);
  assert.equal(JSON.parse(body).imports.three,
    'https://cdn.jsdelivr.net/npm/three@0.183.1/build/three.module.js');
  assert.deepEqual(output.match(/script-src ([^"]+)"/)[1].split(' '), [
    "'self'",
    'https://cdn.jsdelivr.net/npm/three@0.183.1/',
    'https://cdn.jsdelivr.net/npm/lil-gui@0.21.0/',
    `'sha256-${createHash('sha256').update(body).digest('base64')}'`,
  ]);

  vendorLocal();
  run('--local');
  const local = readFileSync(join(root, 'index.html'), 'utf8');
  const localBody = mapText(local);
  assert.equal(JSON.parse(localBody).imports.three, './three.js/build/three.module.js');
  assert.deepEqual(local.match(/script-src ([^"]+)"/)[1].split(' '), [
    "'self'",
    `'sha256-${createHash('sha256').update(localBody).digest('base64')}'`,
  ]);
});
