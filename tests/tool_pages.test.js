import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { relativeImports, reachableModules } from './helpers/module_graph.js';
import { servedPages } from './helpers/site_pages.js';
import { fakeElement, stashGlobals } from './helpers/fake_dom.js';
import { buildOpRow } from '../src/workbench/solids/solid_op_rows.js';
import { MOBILE_BREAKPOINT_PX } from '../src/shared/layout.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = servedPages()
  .filter((page) => page.startsWith('tools/'))
  .map((page) => posix.basename(page, '.html'));
const read = (...p) => readFileSync(join(REPO, ...p), 'utf8');
const pageSrc = (name) => read('tools', `${name}.html`);
const headOf = (src) => src.slice(src.indexOf('<head>'), src.indexOf('</head>'));

test('the served site carries tool pages', () => {
  assert.ok(PAGES.length > 0, 'no served page lives under tools/');
});

test('the simulator links to Profiler and its bundled sweep matches the live frame totals', () => {
  assert.match(read('index.html'), /<a href="tools\/profiler\.html"[^>]*>Profiler /);
  const { current, effects } = JSON.parse(read('tools', 'profiler.json'));
  assert.ok(effects.length > 0);
  assert.equal(new Set(effects.map(row => row.effect)).size, effects.length);
  assert.equal(effects.reduce((sum, row) => sum + row.trace.length, 0), current.frames);
  for (const row of effects) {
    assert.equal(row.trace.length, row.frames, row.effect);
    assert.equal(row.trace[row.frame - 2], row.peak_us, row.effect);
    assert.equal(row.trace.reduce((peak, time) => Math.max(peak, time), 0), row.peak_us, row.effect);
    if (row.profile) {
      assert.equal(row.profile.effect, row.effect);
      assert.ok(row.profile.windows.length > 0);
    }
  }
});

test('every tool page inherits the reduced-motion stylesheet fence', () => {
  const css = read('tools', 'tools.css');
  assert.match(css,
    /@media \(prefers-reduced-motion: reduce\) \{[^{}]*\{[^{}]*animation: none !important;[^{}]*transition: none !important;/);
  for (const page of PAGES)
    assert.match(headOf(pageSrc(page)), /href="tools\.css"/, page);
});

test('the solids rotation switch starts unchecked', () => {
  const source = pageSrc('solids');
  assert.match(source,
    /<label id="toggleRotateLabel" for="toggleRotate"[^>]*>Auto Rotate<\/label>/);
  assert.match(source,
    /<button id="toggleRotate" type="button"[^>]*role="switch"[^>]*aria-checked="false"/);
});

// Knob-only switches carry explicit aria-labelledby associations for robust names.
test('every solids visualization switch carries an accessible name', () => {
  const source = pageSrc('solids');
  const switches = [...source.matchAll(/<button\b[^>]*role="switch"[^>]*>/g)]
    .map(([tag]) => tag);
  assert.ok(switches.length > 0);
  for (const tag of switches) {
    const id = tag.match(/\bid="([^"]+)"/)?.[1];
    const labelledBy = tag.match(/\baria-labelledby="([^"]+)"/)?.[1];
    assert.ok(labelledBy, `${id} announces as an unnamed switch`);
    const label = new RegExp(
      `<label id="${labelledBy}" for="${id}"[^>]*>([^<]+)</label>`).exec(source);
    assert.ok(label, `${labelledBy} names no label of ${id}`);
    assert.ok(label[1].trim().length > 0, `${labelledBy} carries no text`);
  }
});

/** @param {string} page Repo-relative page path. @returns {string[][]} Reached module paths. */
const scriptsOf = (page) => [...reachableModules([page], (file) => {
  const source = read(file);
  const scripts = file.endsWith('.html')
    ? [...source.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
      .map(([, spec]) => spec).filter((spec) => !spec.includes('://'))
      .map((spec) => posix.join(posix.dirname(file), spec))
    : [];
  return [...scripts, ...relativeImports(source, file)];
}, (file) => existsSync(join(REPO, file)))]
  .filter((file) => /\.m?js$/.test(file)).sort().map((file) => file.split('/'));

/**
 * The existing repository stylesheets a page links.
 * @param {string} page - Repo-relative page path.
 * @returns {string[][]} Path segments of each stylesheet.
 */
const sheetsOf = (page) => {
  const found = [];
  for (const [tag] of headOf(read(page)).matchAll(/<link\b[^>]*>/g)) {
    if (!/\brel="stylesheet"/.test(tag)) continue;
    const href = tag.match(/\bhref="([^"]+)"/)?.[1];
    if (!href || href.includes('://')) continue;
    const path = posix.normalize(posix.join(posix.dirname(page), href));
    if (existsSync(join(REPO, path))) found.push(path.split('/'));
  }
  return found;
};

test('the driver pages use the mobile breakpoint in linked stylesheets', () => {
  const toolPanelsRule = /@media\s*\(\s*max-width\s*:\s*640px\s*\)\s*\{\s*\.tool-panel\s*\{[^{}]*\}\s*\.tool-stage\s*\{[^{}]*\}\s*\}/;
  const tailwindMinWidthRule = /@media\s*\(min-width:\s*\d+px\)\s*\{((?:[^{}]+\{[^{}]*\})+)\}/g;
  const widthQuery = /\(\s*(?:width\s*([<>]=?)\s*|(max|min)-width\s*:\s*)(\d+)px\s*\)/g;
  for (const page of ['index.html', 'tools/shader.html']) {
    const sheets = sheetsOf(page).map(parts => parts.join('/'));
    assert.ok(sheets.includes('styles/index.css'), page);
    const pageClasses = referencedClasses(read(page));
    for (const path of scriptsOf(page)) {
      for (const name of scriptClasses(read(...path))) pageClasses.add(name);
    }
    for (const path of sheets) {
      let css = read(path);
      if (path === 'tools/tools.css') {
        assert.match(css, toolPanelsRule, 'the tool panel breakpoint allowance is stale');
        for (const name of ['tool-panel', 'tool-stage']) {
          assert.ok(!pageClasses.has(name), page + ' uses ' + name);
        }
        css = css.replace(toolPanelsRule, '');
      }
      if (path === 'tools/tailwind.css') {
        css = css.replace(tailwindMinWidthRule, (rule, body) => {
          const classes = [...body.matchAll(/([^{}]+)\{[^{}]*\}/g)]
            .map(([, selector]) => /^\s*\.((?:[\w-]|\\.)+)\s*$/.exec(selector)?.[1].replace(/\\/g, ''));
          return classes.every((name) => name && !pageClasses.has(name)) ? '' : rule;
        });
      }
      const queries = [...css.matchAll(/@media\b([^{]*)\{/g)]
        .flatMap(([, conditions]) => [...conditions.matchAll(widthQuery)])
        .map(([, range, bound, width]) => [range ?? (bound === 'max' ? '<=' : '>='), Number(width)]);
      if (path === 'styles/index.css') {
        assert.deepEqual(queries.map(([op]) => op).sort(), ['<=', '>']);
      }
      for (const [, width] of queries) assert.equal(width, MOBILE_BREAKPOINT_PX, path);
    }
  }
});

// Every page the app serves, paired with the stylesheets it links.
const SERVED_PAGES = servedPages().map((page) => ({
  page,
  sheets: sheetsOf(page),
  scripts: scriptsOf(page),
}));

const { dependencies } = JSON.parse(read('package.json'));
const CDN_PACKAGES = [
  `https://cdn.jsdelivr.net/npm/three@${dependencies.three}/`,
  `https://cdn.jsdelivr.net/npm/lil-gui@${dependencies['lil-gui']}/`,
];
const SCRIPT_SRC = {
  'tools/branching.html': ["'self'", "'wasm-unsafe-eval'", ...CDN_PACKAGES],
  'tools/lissajous.html': ["'self'", ...CDN_PACKAGES],
  'tools/mobius.html': ["'self'", ...CDN_PACKAGES],
  'tools/palettes.html': ["'self'", "'wasm-unsafe-eval'"],
  'tools/profiler.html': ["'self'"],
  'tools/shader.html': ["'self'", "'wasm-unsafe-eval'", ...CDN_PACKAGES],
  'tools/solids.html': ["'self'", "'wasm-unsafe-eval'", ...CDN_PACKAGES],
  'index.html': ["'self'", "'wasm-unsafe-eval'", ...CDN_PACKAGES],
};

/**
 * A page's Content-Security-Policy.
 * @param {string} page - Repo-relative page path.
 * @returns {?string} The meta tag's policy, or null where the page carries none.
 */
const cspOf = (page) =>
  read(page).match(
    /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1] ?? null;

/**
 * One directive's source list.
 * @param {string} csp - Policy text.
 * @param {string} name - Directive name, e.g. 'script-src'.
 * @returns {?string[]} Its tokens in source order, or null where the policy does
 *   not name the directive.
 */
const directive = (csp, name) =>
  csp.split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([d]) => d === name)?.slice(1) ?? null;

/**
 * Class names a stylesheet defines. Tailwind escapes the characters it allows in
 * a class but not in a selector (`.text-\[0\.65rem\]`), so the backslashes come
 * back out to recover the token as authored.
 * @param {string} css - Stylesheet source.
 * @returns {Set<string>} Defined class names.
 */
const definedClasses = (css) => {
  const names = new Set();
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, name] of source.matchAll(/\.((?:[\w-]|\\.)+)/g)) {
    names.add(name.replace(/\\/g, ''));
  }
  return names;
};

/**
 * Splits a class attribute value into `tokens`. Inline scripts build markup from
 * template literals, so tokens carrying interpolation or JS punctuation are
 * dropped rather than reported as undefined classes.
 * @param {Set<string>} tokens - Set the tokens are added to.
 * @param {string} value - Whitespace-separated class list.
 * @returns {void}
 */
const addTokens = (tokens, value) => {
  for (const token of value.split(/\s+/)) {
    if (token && !/[${}<>()'"+=?]/.test(token)) tokens.add(token);
  }
};

/**
 * Class tokens a page's static markup references.
 * @param {string} src - Page source.
 * @returns {Set<string>} Referenced class tokens.
 */
const referencedClasses = (src) => {
  const tokens = new Set();
  for (const [, value] of src.matchAll(/class="([^"]*)"/g)) addTokens(tokens, value);
  return tokens;
};

/**
 * The text between a call's parentheses.
 * @param {string} src - Script source.
 * @param {number} open - Index of the call's opening parenthesis.
 * @returns {string} The argument text, empty where the call never closes.
 */
const callArgs = (src, open) => {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const end = src.indexOf(c, i + 1);
      if (end < 0) return '';
      i = end;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return src.slice(open + 1, i);
  }
  return '';
};

/**
 * Class tokens a script puts on the elements it builds, read from
 * `className =`, `classList.add`/`toggle`, `*Class`/`*Classes` options, and
 * the class arguments of `el`, `makeDiv`, and `buildButton`. A class assembled any
 * other way goes ungated.
 * @param {string} src - Script source.
 * @returns {Set<string>} Referenced class tokens.
 */
const scriptClasses = (src) => {
  const tokens = new Set();
  const literals = (s) => [...s.matchAll(/(['"`])([^'"`]*)\1/g)].map(([, , v]) => v);
  for (const [, , value] of src.matchAll(/\.className\s*=\s*(['"`])([^'"`]*)\1/g)) {
    addTokens(tokens, value);
  }
  for (const [, , value] of src.matchAll(/\bmakeDiv\(\s*(['"`])([^'"`]*)\1/g)) {
    addTokens(tokens, value);
  }
  for (const [, method, args] of src.matchAll(/\.classList\.(add|toggle)\(([^)]*)\)/g)) {
    // toggle's second argument is a force flag, not a class.
    const values = literals(args);
    for (const value of method === 'toggle' ? values.slice(0, 1) : values) {
      addTokens(tokens, value);
    }
  }
  for (const [, binding] of src.matchAll(
    /\b\w*[Cc]lass(?:es)?\s*[:=]\s*(\[[^\]]*\]|(['"`])[^'"`]*\2)/g)) {
    for (const value of literals(binding)) addTokens(tokens, value);
  }
  for (const [, , classes] of src.matchAll(/\bbuildButton\(\s*\w+\s*,\s*(['"`])([^'"`]*)\1/g)) {
    addTokens(tokens, classes);
  }
  // An `el(tag, classes)` builder's class list is the call's second argument.
  for (const match of src.matchAll(/\bel\(\s*(['"`])[a-z]+\1\s*,/g)) {
    for (const value of literals(callArgs(src, match.index + 2)).slice(1)) {
      addTokens(tokens, value);
    }
  }
  return tokens;
};

test('class discovery includes literal element-builder class lists', () => {
  assert.deepEqual([...scriptClasses("makeDiv('complex-plane-inner axis-h', 'id'); makeDiv(className, id); buildButton(doc, 'move-op-btn move-op-up', 'up');")],
    ['complex-plane-inner', 'axis-h', 'move-op-btn', 'move-op-up']);
});

test('tool pages load no Tailwind CDN code', () => {
  for (const name of PAGES) {
    const src = pageSrc(name);
    assert.doesNotMatch(src, /cdn\.tailwindcss\.com/,
      `${name}.html still references the Tailwind CDN`);
    assert.doesNotMatch(src, /vendor\/tailwindcss\.js/,
      `${name}.html still loads a vendored Tailwind build`);
  }
});

test('tool page controllers are external modules', () => {
  for (const name of PAGES) {
    const src = pageSrc(name);
    assert.match(src, /<script\b[^>]*\btype="module"[^>]*\bsrc="[^"]+"[^>]*>/,
      `${name}.html has no external module controller`);
    assert.doesNotMatch(src,
      /<script\b(?=[^>]*\btype="module")(?![^>]*\bsrc=)[^>]*>/,
      `${name}.html keeps its module controller inline`);
  }
});

test('every served page carries a CSP permitting no Tailwind CDN origin or blanket eval', () => {
  for (const { page } of SERVED_PAGES) {
    const csp = cspOf(page);
    assert.ok(csp, `${page} has no Content-Security-Policy meta`);
    assert.doesNotMatch(csp, /tailwindcss\.com/,
      `${page} CSP still allows the Tailwind CDN`);
    // The quote is what separates the two tokens: 'wasm-unsafe-eval', which
    // WebAssembly.instantiate needs, does not match.
    assert.doesNotMatch(csp, /'unsafe-eval'/,
      `${page} CSP grants blanket 'unsafe-eval'; instantiating WASM needs only 'wasm-unsafe-eval'`);
    assert.deepEqual(directive(csp, 'default-src'), ["'self'"], page);
    assert.deepEqual(directive(csp, 'object-src'), ["'none'"], page);
    assert.deepEqual(directive(csp, 'base-uri'), ["'self'"], page);
  }
});

/**
 * Every served page forbids form submission; `default-src` does not cover
 * `form-action`. `frame-ancestors` is absent because a meta policy strips it.
 */
test('every served page CSP forbids form submission', () => {
  for (const { page } of SERVED_PAGES) {
    const csp = cspOf(page);
    assert.deepEqual(directive(csp, 'form-action'), ["'none'"],
      `${page} CSP leaves form-action open`);
    assert.equal(directive(csp, 'frame-ancestors'), null,
      `${page} CSP declares frame-ancestors, which a meta policy drops`);
  }
});

/**
 * Pins each served page's script-src to its exact token list.
 */
test('every served page\'s script-src is exactly its committed token list', () => {
  assert.deepEqual(Object.keys(SCRIPT_SRC).sort(), SERVED_PAGES.map(({ page }) => page).sort(),
    'the committed script-src lists and the served set have drifted apart');
  for (const { page } of SERVED_PAGES) {
    const want = [...SCRIPT_SRC[page]];
    const body = /<script\b[^>]*type="importmap"[^>]*>([\s\S]*?)<\/script>/
      .exec(read(page))?.[1];
    if (body) want.push(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
    assert.doesNotMatch(read(page), /<script\b[^>]*src="[^"]*vendor-importmap\.js"/);
    const tokens = directive(cspOf(page), 'script-src');
    assert.ok(tokens, `${page} CSP declares no script-src of its own`);
    assert.deepEqual([...tokens].sort(), [...want].sort(),
      `${page} script-src drifted from its committed token list`);
  }
});

test('every tool page loads its fonts from the same origin', () => {
  for (const name of PAGES) {
    const csp = cspOf(`tools/${name}.html`);
    const fontLink = headOf(pageSrc(name))
      .match(/<link\b[^>]*href="\.\.\/styles\/fonts\.css"[^>]*>/)?.[0];
    assert.ok(fontLink, `${name}.html links no font stylesheet`);
    assert.doesNotMatch(fontLink, /onerror=/, `${name}.html`);
    assert.deepEqual(directive(csp, 'style-src'), ["'self'", "'unsafe-inline'"], `${name}.html`);
    assert.deepEqual(directive(csp, 'font-src'), ["'self'", 'data:'], `${name}.html`);
  }
});

test('tool pages link tailwind.css last so utilities outrank page rules', () => {
  for (const name of PAGES) {
    const head = headOf(pageSrc(name));
    const links = [...head.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)];
    assert.ok(links.length > 0, `${name}.html links no stylesheet`);
    const last = links.at(-1);
    assert.match(last[0], /href="tailwind\.css"/,
      `${name}.html must link tailwind.css after every other stylesheet`);
    const lastStyle = head.lastIndexOf('<style');
    assert.ok(lastStyle < last.index,
      `${name}.html inlines a <style> after tailwind.css`);
  }
});

// Behavior-only hooks need no stylesheet. The banner's two are inline-styled
// because it has to render when a page stylesheet fails. The chain strip's replace
// options are painted by the <select> around them, and --stage is the base chip style
// --socket departs from.
const CLASS_EXEMPTIONS = new Set([
  'op-param', 'move-op-up', 'move-op-down',
  'fatal-error-message', 'fatal-error-dismiss',
  'chain-chip-replace-option', 'chain-chip--stage',
  'chain-palette-type', 'chain-modulation-enabled', 'chain-undo', 'chain-redo',
]);

// daydream.js loads the shader-document graph on both simulator pages, but it
// creates the chain strip only in the shader-workbench mode.
const NON_RENDERING_CLASS_SOURCES = new Map([
  ['index.html', new Set(['src/workbench/shader/chain_strip.js',
    'src/workbench/shader/chain_chip_element.js',
    'src/workbench/shader/chain_planar_controls.js',
    'src/workbench/shader/chain_strip_commands.js', 'src/workbench/shader/chain_strip_history.js',
    'src/workbench/shader/chain_palette.js', 'src/workbench/shader/chain_param_rows.js',
    'src/workbench/shader/chain_chip_drag.js', 'src/workbench/shader/chain_viewport.js',
    'src/workbench/shader/chain_row_controls.js', 'src/workbench/shader/chain_preset_rail.js',
    'src/workbench/shader/chain_preset_drag.js'])],
]);

const classSourcesFor = ({ page, scripts }) => scripts
  .map((segments) => segments.join('/'))
  .filter((source) => !NON_RENDERING_CLASS_SOURCES.get(page)?.has(source));

test('every served page\'s stylesheets define every class it uses', () => {
  const referenced = new Set();
  const styled = new Set();
  for (const { page, sheets, scripts } of SERVED_PAGES) {
    const src = read(page);
    assert.ok(sheets.length > 0, `${page} links no stylesheet in the repo`);
    const defined = new Set(CLASS_EXEMPTIONS);
    for (const sheet of sheets) {
      for (const name of definedClasses(read(...sheet))) {
        defined.add(name);
        styled.add(name);
      }
    }
    for (const [, css] of src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
      for (const cls of definedClasses(css)) {
        defined.add(cls);
        styled.add(cls);
      }
    }
    // Dynamic utility names must also exist in the generated stylesheet.
    const sources = [[page, referencedClasses(src)],
      ...classSourcesFor({ page, scripts })
        .map((source) => [source, scriptClasses(read(source))])];
    for (const [source, tokens] of sources) {
      for (const cls of tokens) referenced.add(cls);
      const missing = [...tokens].filter((c) => !defined.has(c));
      assert.deepEqual(missing, [],
        `${source} uses classes no stylesheet ${page} loads defines: ${missing.join(', ')}`);
    }
  }
  for (const cls of CLASS_EXEMPTIONS) {
    assert.ok(referenced.has(cls), `${cls} is an unreferenced class exemption`);
    assert.ok(!styled.has(cls), `${cls} has a stylesheet rule and needs no exemption`);
  }
  for (const [page, sources] of NON_RENDERING_CLASS_SOURCES) {
    const entry = SERVED_PAGES.find((entry) => entry.page === page);
    assert.ok(entry, `${page} is no longer served`);
    const scripts = new Set(entry.scripts.map((segments) => segments.join('/')));
    for (const source of sources)
      assert.ok(scripts.has(source), `${page} no longer loads exempted ${source}`);
  }
});

// A module that builds no element carries no class.
const BUILDS_ELEMENTS = /\bcreateElement\(|\.className\b|\.classList\b/;

test('every source module that builds an element can render on a served page', () => {
  const gated = new Set(SERVED_PAGES.flatMap(classSourcesFor));
  const files = readdirSync(join(REPO, 'src'), { recursive: true })
    .filter((file) => file.endsWith('.js'))
    .map((file) => `src/${file.replaceAll('\\', '/')}`);
  assert.ok(files.length > 0);
  for (const path of files) {
    if (!BUILDS_ELEMENTS.test(read(path))) continue;
    assert.ok(gated.has(path),
      `${path} builds elements but no served page renders it, so nothing gates its classes`);
  }
});

test('tailwind.css keeps the upstream license banner of the pinned Tailwind', () => {
  const version = JSON.parse(read('package.json')).devDependencies.tailwindcss;
  assert.ok(read('LICENSE.txt').includes(`## Tailwind CSS ${version}\n`));
  assert.ok(read('tools', 'tailwind.css').includes(`! tailwindcss v${version} | MIT License`),
    `tools/tailwind.css is not the tailwindcss ${version} build`);
});

// WCAG 2.1 SC 1.4.3, normal-size text: anything under 18.66px, or under 24px
// and not bold.
const AA_CONTRAST = 4.5;

const WASM_BUILD_SURFACES = {
  'index.html': '.nav-tabs',
  'tools/branching.html': ['.tool-panel', 'body'],
  'tools/lissajous.html': ['.tool-panel', 'body'],
  'tools/mobius.html': ['#controls', 'body'],
  'tools/palettes.html': 'body',
  'tools/shader.html': '.layout-container',
  'tools/solids.html': ['#sidebar', 'body'],
};

// Sheet -> text rule -> the rule painting the surface under it, front to back
// where the nearer fill is translucent. Swept color rules are listed here
// or in CONTRAST_EXEMPT. tailwind.css is generated
// from the page and source classes: its rules stay in the cascade but out of the sweep.
const CONTRAST_SURFACES = {
  'profiler.css': {
    body: 'body', 'main small,p,th,footer,.legend': 'th',
    '.now': 'section', '.then': 'section', '.warn': 'section',
    'main input,main select': 'main input,main select', button: 'tr[aria-selected=true]', summary: 'section',
  },
  'wasm-build.css': {
    '.wasm-build': (page) => WASM_BUILD_SURFACES[page],
  },
  'index.css': {
    '.nav-label': '.nav-tabs',
    '.tab': ['.tab', '.nav-tabs'],
    '.global-stats': '.nav-tabs',
    '.global-stats .stats-head': '.nav-tabs',
    '.global-stats .perf-time': '.nav-tabs',
    '.global-stats .perf-time.slow': '.nav-tabs',
    '.loading-overlay': '.loading-overlay',
    '.loading-overlay.error': '.loading-overlay',
    '.load-error-detail': '.loading-overlay',
    '.load-error-remedy': '.loading-overlay',
    '.apply-notice-body': '.apply-notice-body',
    '.apply-notice-dismiss': '.apply-notice-body',
    '.context-lost-reload': '.context-lost-reload',
    '.effect-sidebar-heading': ['.effect-sidebar', '.layout-container'],
    '.effect-button': ['.effect-sidebar', '.layout-container'],
    '.effect-size': ['.effect-sidebar', '.layout-container'],
    '.sort-btn': ['.sort-btn', '.effect-sidebar', '.layout-container'],
    '.sort-btn:hover': ['.sort-btn:hover', '.effect-sidebar', '.layout-container'],
    '.sort-btn.active': ['.sort-btn', '.effect-sidebar', '.layout-container'],
    '.effect-button:hover': ['.effect-button:hover', '.effect-sidebar', '.layout-container'],
  },
  'tools.css': {
    'body': 'body',
    '.slider-label': '.param-group',
    '.btn-secondary': '.btn-secondary',
  },
  'branching.css': {
    '.branch-stats-pill': '.branch-stats-pill',
    '.branch-cam-btn': '.branch-cam-btn',
    '.branch-cam-btn:hover': '.branch-cam-btn:hover',
    '.branch-pane-badge': '.branch-pane-badge',
    '.branch-seed-input': '.branch-seed-input',
    '.branch-mode-note': '.branch-mode-note',
    '.branch-transport-btn': '.branch-transport-btn',
    '.branch-transport-btn:hover': '.branch-transport-btn:hover',
    '.branch-transport-btn.is-paused': '.branch-transport-btn.is-paused',
    '.branch-preset-btn': '.branch-preset-btn',
    '.branch-preset-btn:hover': '.branch-preset-btn:hover',
    '.branch-preset-btn.active': '.branch-preset-btn.active',
    '.branch-preset-desc': '.branch-preset-btn',
    '.branch-preset-btn.active .branch-preset-desc': '.branch-preset-btn.active',
    '.branch-select': '.branch-select',
  },
  'mobius.css': {
    '.preset-btn': '.preset-btn',
    '.preset-btn.active': ['.preset-btn.active', '#presetSidebar', 'body'],
    '.preset-desc': '.preset-btn',
    '.complex-plane-label': '.param-group',
  },
  'palettes.css': {
    '#gen_status, #hue_key_status': '.tab-content',
    '#gen_status[data-status="error"], #hue_key_status': '.tab-content',
    '.recipe-preset': '.recipe-preset',
    '.recipe-preset-select': '.recipe-preset-select',
    '.recipe-field > label': '.param-group',
    '.wave-legend': '.param-group',
    '.export-trigger': '.export-trigger',
    '.palette-copy-feedback code': '.palette-copy-feedback',
    '.palette-swatch-label': '.param-group',
    '.tab-btn': '.tab-btn',
    '.tab-btn.active': '.tab-btn.active',
  },
  'shader.css': {
    '.nav-tabs .tab': '.layout-container',
    '.nav-tabs .tab:first-child': '.layout-container',
    '.nav-tabs .tab svg': '.layout-container',
    '.nav-tabs .tab:hover': '.layout-container',
    '.shader-header :is(button, select), .shader-document-digest': '.shader-header :is(button, select), .shader-document-digest',
    '#shader-document-export': '#shader-document-export',
    '#shader-document-clear': '.shader-toolbar',
    '.shader-document-digest': '.shader-document-digest',
    '#reset-view': '#reset-view',
    '#chain-strip :is(select, input:not([type="range"], [type="checkbox"]))': '#chain-strip :is(select, input:not([type="range"], [type="checkbox"]))',
    '#chain-strip .chain-param[data-deactivated="true"] :is(select, input)':
      '#chain-strip :is(select, input:not([type="range"], [type="checkbox"]))',
    '.shader-preset-transport output': '.shader-preset-rail',
    '.shader-preset-rail .preset-icon': '.shader-preset-rail',
    '.shader-preset-transport .preset-show[data-playing="true"]': '.shader-preset-transport .preset-show[data-playing="true"]',
    '.preset-actions > button': '.preset-actions > button',
    '.preset-total': '.shader-preset-rail',
    '.preset-units button': '.preset-units',
    '.preset-units button[aria-pressed="true"]': '.preset-units button[aria-pressed="true"]',
    '.shader-preset-rail summary': '.shader-preset-rail',
    '.shader-preset-tile:has(> [aria-pressed="true"])': '.shader-preset-tile:has(> [aria-pressed="true"])',
    '.shader-preset-tile > button[aria-pressed="true"]': '.shader-preset-tile:has(> [aria-pressed="true"])',
    '.shader-preset-edge': '.shader-preset-tile',
    '.shader-preset-edge > select': '.shader-preset-tile',
    '.preset-time': '.shader-preset-tile',
    '.preset-time > span': '.preset-time input[type="number"]',
    '.preset-time input[type="number"]': '.preset-time input[type="number"]',
    '.preset-time input[type="number"]:is(:hover, :focus)': '.preset-time input[type="number"]:is(:hover, :focus)',
    '.shader-preset-tile > .preset-delete': '.shader-preset-tile',
    '.preset-drag-preview': '.preset-drag-preview',
    '.chain-strip-region': ['.chain-strip-region', '.layout-container'],
    '.chain-band-title': ['.chain-strip-region', '.layout-container'],
    '.chain-band-add': ['.chain-strip-region', '.layout-container'],
    '.chain-strip-actions button': '.chain-strip-actions button',
    '.chain-strip-note': ['.chain-strip-region', '.layout-container'],
    '.shader-toolbar': ['.shader-toolbar', '.layout-container'],
    '.shader-preset-rail': ['.shader-preset-rail', '.layout-container'],
    ['.shader-preset-rail button, .shader-preset-rail select, .shader-preset-rail input:not([type="range"]),'
      + ' .chain-source-simplify']:
      '.shader-preset-rail button, .shader-preset-rail select, .shader-preset-rail input:not([type="range"]),'
        + ' .chain-source-simplify',
    '.chain-source-kinds': '.chain-chip',
    '.shader-toolbar label': ['.shader-toolbar', '.layout-container'],
    '.shader-toolbar select': '.shader-toolbar select',
    '.shader-toolbar button': '.shader-header :is(button, select), .shader-document-digest',
    '.shader-toolbar button:hover:not(:disabled), .shader-toolbar button:focus-visible':
      '.shader-header :is(button, select), .shader-document-digest',
    '.shader-panel-toggle[aria-expanded="true"], .shader-toolbar button[aria-pressed="true"]:not(:disabled)':
      '.shader-panel-toggle[aria-expanded="true"], .shader-toolbar button[aria-pressed="true"]:not(:disabled)',
    '.shader-document-status': ['.shader-toolbar', '.layout-container'],
    '.shader-document-status[data-status="error"]': ['.shader-toolbar', '.layout-container'],
    '.chain-scroll-button': '.chain-scroll-button',
    '.chain-scroll-button:hover, .chain-scroll-button:focus-visible': '.chain-scroll-button',
    '.chain-chip': '.chain-chip',
    '.chain-drag-preview': '.chain-drag-preview',
    '.chain-chip:hover, .chain-chip:focus-visible': '.chain-chip',
    '.chain-chip[aria-current="true"]': '.chain-chip[aria-current="true"]',
    '.chain-chip--bypassed .chain-chip-name': '.chain-chip',
    '.chain-chip-pin, .chain-chip-reset, .chain-chip-remove, .chain-chip-bypass': '.chain-chip',
    ['.chain-chip-pin:hover, .chain-chip-pin:focus-visible, .chain-chip-reset:hover:not(:disabled), .chain-chip-reset:focus-visible,'
      + ' .chain-chip-remove:hover, .chain-chip-remove:focus-visible,'
      + ' .chain-chip-bypass:hover:not(:disabled), .chain-chip-bypass:focus-visible']: '.chain-chip',
    '.chain-chip-pin[aria-pressed="true"], .chain-chip-bypass[aria-pressed="true"]': '.chain-chip',
    '.chain-chip-function-label': '.chain-chip',
    '.chain-param-name': '.chain-chip--expanded',
    '.chain-param-group-title': '.chain-chip--expanded',
    '.chain-param-note': '.chain-chip--expanded',
    '.chain-param[data-deactivated="true"] > :not(.chain-param-note)': '.chain-chip--expanded',
    '.chain-param-control': '.chain-chip',
    '.chain-param-option': '.chain-param-option',
    ['.chain-palette-entry:hover, .chain-palette-entry:focus-visible,'
      + ' .chain-palette-entry[aria-selected="true"]']:
      '.chain-palette-entry:hover, .chain-palette-entry:focus-visible, .chain-palette-entry[aria-selected="true"]',
  },
  'solids.css': {
    '.thumb-btn .thumb-label': '.thumb-btn',
    '.thumb-name-full': ['.thumb-name-full', '.thumb-btn'],
    '.move-op-btn': '.op-item',
    '.saved-item .title': '.saved-item',
    '.saved-item .details': '.saved-item',
    '.saved-item .saved-stats, .saved-item .saved-row-label': '.saved-item',
    '.action-btn': '.action-btn',
    '.action-btn:hover': '.action-btn:hover',
    '.del-btn:hover': '.del-btn:hover',
  },
};

const STATE_SURFACES = {
  'profiler.css': {
    'tr[data-id]:hover': [['button', 'tr[data-id]:hover']],
    'tr[aria-selected=true]': [['button', 'tr[aria-selected=true]']],
  },
  'index.css': {
    '.tab:hover': [['.tab', ['.tab:hover', '.nav-tabs']]],
    '.context-lost-reload:hover': [['.context-lost-reload', '.context-lost-reload:hover']],
  },
  'tools.css': {
    '.btn-secondary:hover': [['.btn-secondary', '.btn-secondary:hover']],
  },
  'solids.css': Object.fromEntries(
    ['.thumb-btn:hover', '.thumb-btn.thumb-star:hover', '.thumb-btn.active'].map((selector) =>
      [selector, [
        ['.thumb-btn .thumb-label', [selector, 'body']],
        ['.thumb-name-full', ['.thumb-name-full', selector, 'body']],
      ]])),
};

// Sheet -> text rule -> why no pair measures it. An empty reason is no
// exemption: the sweep falls back to demanding a surface for it.
const CONTRAST_EXEMPT = {
  'index.css': {
    '.effect-sidebar::-webkit-scrollbar-thumb:hover, .effect-list::-webkit-scrollbar-thumb:hover':
      'scrollbar graphics contain no text',
    '.license-link': 'translucent text over the live canvas',
    '.license-link:hover': 'text over the live canvas',
    '.rec-duration': 'text over the live canvas',
    '.viewport-reset': 'an SVG icon, not text; SC 1.4.3 is a text criterion',
    '.viewport-reset:hover, .viewport-reset:focus-visible': 'an SVG icon, not text; SC 1.4.3 is a text criterion',
    '.effect-button.active': 'text over a gradient fill',
    '.effect-button.active .effect-size': 'text over a gradient fill',
    '.scroll-arrow': 'translucent text over a gradient fill',
    '.gui-container .effect-gui .lil-controller.param-readonly > .lil-name':
      'lil-gui supplies its own background in its vendored stylesheet',
    '.gui-container .effect-gui .lil-controller.param-readonly > .lil-widget':
      'lil-gui supplies its own background in its vendored stylesheet',
    '.gui-container .effect-gui .lil-controller.param-warning > .lil-name::after':
      'lil-gui supplies its own background in its vendored stylesheet',
    '.gui-container .effect-gui .param-warning-note, .gui-container .effect-gui .param-fold-note':
      'lil-gui supplies its own background in its vendored stylesheet',
    'div.label': 'text over the live canvas',
    '.segment-stats': 'measured separately over a white canvas',
    '.segment-stats th': 'measured separately over a white canvas',
    '.segment-stats .seg-label': 'measured separately over a white canvas',
    '.segment-stats .seg-label.seg-diverged': 'measured separately over a white canvas',
    '.segment-stats .seg-time': 'measured separately over a white canvas',
    '.segment-stats .seg-time.slow': 'measured separately over a white canvas',
    '.segment-stats .seg-status': 'measured separately over a white canvas',
    '.segment-stats .seg-status.seg-fault': 'measured separately over a white canvas',
    '.segment-stats .seg-detail': 'measured separately over a white canvas',
    '.segment-stats .seg-notices': 'measured separately over a white canvas',
  },
  'shader.css': {
    '#gui-container .lil-boolean input:checked': 'the switch track has no text',
    '#gui-container .lil-boolean input:checked::after': 'the switch thumb has no text',
    '#layout-container input[type="range"]:disabled::-webkit-slider-thumb': 'disabled slider graphics contain no text',
    '#layout-container input[type="range"]:disabled::-moz-range-thumb': 'disabled slider graphics contain no text',
    '.shader-toolbar button:disabled':
      'inactive control, which SC 1.4.3 exempts from the contrast floor',
    '.chain-strip-actions button:disabled':
      'inactive control, which SC 1.4.3 exempts from the contrast floor',
    '.chain-chip-bypass:disabled, .chain-chip-reset:disabled':
      'inactive controls, which SC 1.4.3 exempts from the contrast floor',
    '.chain-chip-bypass:disabled[aria-pressed="true"]':
      'inactive control, which SC 1.4.3 exempts from the contrast floor',
    ['#gui-container .lil-controller.lil-option select,'
      + ' #gui-container .lil-controller.lil-option option']:
      'lil-gui sets --text-color and --background-color in its own vendored stylesheet',
  },
  'branching.css': {
    '.branch-pane .labelLayer': 'text over the live canvas',
  },
  'solids.css': {
    '#footer::-webkit-scrollbar-thumb:hover': 'scrollbar graphics contain no text',
    '.drag-handle': 'an SVG grip, not text; SC 1.4.3 is a text criterion',
    '#meshStats': 'measured separately over a white canvas',
    '#arenaStats': 'translucent readout measured separately over a white canvas',
  },
  'mobius.css': {
    '.complex-plane-control:has([aria-orientation="horizontal"]:focus-visible) .axis-h, .complex-plane-control:has([aria-orientation="vertical"]:focus-visible) .axis-v':
      'focused axis lines contain no text',
  },
  'tools.css': {
    '.toggle-switch.is-on': 'the switch pill contains a knob; its text label is outside',
    'input[type=range]:disabled': 'disabled slider graphics contain no text',
    'input[type=range]:disabled::-webkit-slider-thumb': 'disabled slider graphics contain no text',
    'input[type=range]:disabled::-moz-range-thumb': 'disabled slider graphics contain no text',
  },
};

const cssRuleCache = new Map();

/**
 * Every rule in a stylesheet, comments dropped and selector whitespace
 * collapsed to the single spaces the tables spell them with.
 * @param {string} css - Stylesheet text.
 * @returns {Array<[string, string, string[]]>} Selector, declarations and enclosing at-rules in source order.
 */
const rules = (css) => {
  const cached = cssRuleCache.get(css);
  if (cached) return cached;

  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = [];
  const collect = (start, end, scope) => {
    let cursor = start;
    while (cursor < end) {
      const open = source.indexOf('{', cursor);
      if (open < 0 || open >= end) return;
      let depth = 1;
      let close = open + 1;
      while (close < end && depth > 0) {
        if (source[close] === '{') depth += 1;
        else if (source[close] === '}') depth -= 1;
        close += 1;
      }
      const selector = source.slice(cursor, open).replace(/\s+/g, ' ').trim();
      if (selector.startsWith('@')) collect(open + 1, close - 1, [...scope, selector]);
      else found.push([selector, source.slice(open + 1, close - 1), scope]);
      cursor = close;
    }
  };
  collect(0, source.length, []);
  cssRuleCache.set(css, found);
  return found;
};

const forcedColorRules = (sheet) => new Map(rules(read('tools', sheet))
  .filter(([, , scope]) => scope.includes('@media (forced-colors: active)'))
  .flatMap(([selectors, body]) => selectors.split(',').map((selector) => [selector.trim(), body])));

test('the profiler chart and legend retain their dark surface in forced colors', () => {
  const forcedColors = forcedColorRules('profiler.css');
  const panel = fill(read('tools', 'profiler.css'), 'section');
  for (const selector of ['canvas', '.legend']) {
    const body = forcedColors.get(selector) ?? '';
    assert.match(body, /forced-color-adjust:\s*none;/, selector);
    assert.equal(body.match(/background:\s*([^;]+)/)?.[1].trim(), panel, selector);
  }
});

test('the shader workbench keeps icons, drop markers and switches visible in forced colors', () => {
  const forcedColors = forcedColorRules('shader.css');
  assert.match(forcedColors.get('#gui-container .lil-boolean input') ?? '', /border:\s*1px solid ButtonText;/);
  const pseudoElements = [
    ['#gui-container .lil-boolean input::after', 'ButtonText'],
    ['#gui-container .lil-boolean input:checked::after', 'ButtonText'],
    ['.preset-icon::before', 'ButtonText'],
    ['.chain-chip--drop-before::before', 'Highlight'],
    ['.chain-chip--drop-after::after', 'Highlight'],
    ['.preset-before::after', 'Highlight'],
    ['.preset-after::after', 'Highlight'],
  ];
  for (const [selector, color] of pseudoElements) {
    const body = forcedColors.get(selector) ?? '';
    assert.match(body, /forced-color-adjust:\s*none;/, selector);
    assert.match(body, new RegExp(`background:\\s*${color};`), selector);
  }
});

/** Whether a declaration block sets `color` itself, not `background-color`. */
const declaresColor = (declarations) => /(?:^|;)\s*color\s*:/.test(declarations);

/** A state selector that changes its fill while inheriting text color. */
const backgroundState = ([selector, declarations]) =>
  /(?:^|;)\s*background(?:-color)?\s*:/.test(declarations) && !declaresColor(declarations)
  && /:(?:hover|focus(?:-visible|-within)?|active|disabled|checked)\b|\.(?:active|selected|is-[\w-]+)\b|\[(?:aria|data)-[^\]]+\]/.test(selector);

const withinScope = (ruleScope, scope) => ruleScope.every((rule, index) => rule === scope[index]);

/** The base cascade and each conditional cascade affecting these selectors. */
function contrastScopes(css, selectors) {
  const scopes = new Map([['[]', []]]);
  for (const [selector, , scope] of rules(css)) {
    if (selector === ':root' || selectors.includes(selector)) {
      scopes.set(JSON.stringify(scope), scope);
    }
  }
  return scopes.values();
}

function declarationsFor(css, selector, scope) {
  return rules(css)
    .filter(([name, , ruleScope]) => name === selector && withinScope(ruleScope, scope))
    .map(([, body]) => body).join(';');
}

/**
 * Declarations for one selector in the base cascade and any active enclosing at-rules.
 * @param {string} css - Stylesheet text.
 * @param {string} selector - The rule's selector, exactly as written.
 * @param {string[]} [scope] - Active at-rules, outermost first.
 * @returns {string} Declarations in source order.
 */
function ruleBody(css, selector, scope = []) {
  const declarations = declarationsFor(css, selector, scope);
  assert.ok(declarations, `the cascade declares no ${selector} rule`);
  return declarations;
}

/**
 * A property's value, with every `var()` reference resolved against :root.
 * @param {string} css - Stylesheet text.
 * @param {string} selector - Rule to read.
 * @param {string} property - Property to read.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {string} The value, as a colour literal.
 */
function color(css, selector, property, scope = []) {
  const body = ruleBody(css, selector, scope);
  const declarations = [...body
    .matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g'))];
  const declared = declarations.at(-1);
  assert.ok(declared, `${selector} declares no ${property}`);
  let value = declared[1].trim();
  for (let depth = 0; value.includes('var('); depth += 1) {
    assert.ok(depth < 8,
      `${selector} ${property} resolves to ${value}, a var() this reader loops on`);
    value = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]+))?\)/g,
      (_, token, fallback) => {
        const local = [...body.matchAll(
          new RegExp(`(?:^|;)\\s*${token}\\s*:\\s*([^;]+)`, 'g'))].at(-1);
        if (local) return local[1].trim();
        const root = declarationsFor(css, ':root', scope).includes(`${token}:`);
        return root ? color(css, ':root', token, scope) : fallback ?? color(css, ':root', token, scope);
      });
  }
  return value;
}

/**
 * A rule's fill, whichever of the two properties declares it.
 * @param {string} css - Stylesheet text.
 * @param {string} selector - Rule to read.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {string} The value, as a colour literal.
 */
const fill = (css, selector, scope = []) => {
  const declarations = [...ruleBody(css, selector, scope)
    .matchAll(/(?:^|;)\s*(background-color|background)\s*:/g)];
  const property = declarations.at(-1)?.[1];
  assert.ok(property, `${selector} declares no background`);
  return color(css, selector, property, scope);
};

/**
 * A colour literal's channels.
 * @param {string} value - A `#rgb`, `#rrggbb`, `white`, `rgb()`, `rgba()` or
 *   `color-mix(in srgb, #rrggbb N%, #rrggbb|transparent)` literal.
 * @returns {number[]} `[red, green, blue]` over 255, then alpha over 1.
 */
function channels(value) {
  const literal = value.trim() === 'white' ? '#ffffff' : value.trim();
  const mixed = literal.match(/^color-mix\(in srgb, (#[0-9a-f]{6}) ([\d.]+)%, (#[0-9a-f]{6}|transparent)\)$/i);
  if (mixed) {
    const first = channels(mixed[1]);
    const second = mixed[3] === 'transparent' ? [0, 0, 0, 0] : channels(mixed[3]);
    const weight = Number(mixed[2]) / 100;
    const alpha = first[3] * weight + second[3] * (1 - weight);
    return [...first.slice(0, 3).map((value, index) => alpha === 0 ? 0
      : (value * first[3] * weight + second[index] * second[3] * (1 - weight)) / alpha), alpha];
  }
  const hex = literal.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hex) {
    const pairs = hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g);
    return [...pairs.map((pair) => parseInt(pair, 16)), 1];
  }
  const inside = literal.match(/^rgba?\(([^)]*)\)$/)?.[1];
  const parts = inside?.replace('/', ' ').trim().split(/[\s,]+/).map(Number);
  if (parts && (parts.length === 3 || parts.length === 4) && parts.every((n) => !Number.isNaN(n))) {
    return [...parts.slice(0, 3), parts.length === 4 ? parts[3] : 1];
  }
  return assert.fail(`${value} is a colour this reader cannot measure`);
}

/**
 * WCAG relative luminance of a colour.
 * @param {number[]} rgb - Channels over 255.
 * @returns {number} Its luminance in [0, 1].
 */
function luminance(rgb) {
  const linear = rgb.slice(0, 3).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/**
 * The colour a stack of fills composites to, front to back.
 * @param {string} css - Stylesheet text.
 * @param {string|string[]} selectors - Rules declaring the fills.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {number[]} Channels of the opaque result.
 */
function surface(css, selectors, scope = []) {
  const stack = [].concat(selectors).map((selector) => channels(fill(css, selector, scope)));
  assert.equal(stack.at(-1)[3], 1,
    `${[].concat(selectors).at(-1)} is the backmost fill of a pair and has to be opaque`);
  return stack.reduceRight((back, front) => [
    ...front.slice(0, 3).map((c, at) => c * front[3] + back[at] * (1 - front[3])), 1]);
}

/**
 * Contrast ratio between one rule's text colour and the surface under it.
 * @param {string} css - Stylesheet text.
 * @param {string} text - Rule declaring `color`.
 * @param {string|string[]} surfaces - Rules declaring the fills under it.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {number} The WCAG contrast ratio.
 */
function contrast(css, text, surfaces, scope = []) {
  const ink = channels(color(css, text, 'color', scope));
  assert.equal(ink[3], 1, `${text} is translucent; measure it against what it composites over`);
  const [light, dark] = [ink, surface(css, surfaces, scope)].map(luminance).sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

function assertScopedContrast(css, selector, fills) {
  for (const scope of contrastScopes(css, [selector, ...fills])) {
    const ratio = contrast(css, selector, fills, scope);
    assert.ok(ratio >= AA_CONTRAST,
      `${[selector, ...scope].join(' ')} contrast is ${ratio.toFixed(2)}:1`);
  }
}

test('canvas contrast catches a mobile override', () => {
  const css = '#meshStats { color: #fff; background: #111; } .white-canvas { background: #fff; }';
  const fills = ['#meshStats', '.white-canvas'];
  assertScopedContrast(css, '#meshStats', fills);
  assert.throws(() => assertScopedContrast(
    `${css} @media (max-width: 600px) { #meshStats { color: #111; } }`, '#meshStats', fills),
  /#meshStats .*max-width.*contrast is 1\.00/);
});

test('segment stats text retains AA contrast over a white canvas', () => {
  const sheet = read('styles', 'index.css');
  const css = `${sheet} .white-canvas { background: #fff; }`;
  const selectors = rules(sheet)
    .filter(([selector, declarations]) => selector.startsWith('.segment-stats')
      && /(?:^|;)\s*color\s*:/.test(declarations))
    .map(([selector]) => selector);
  assert.ok(selectors.length > 0);
  for (const selector of selectors) {
    assertScopedContrast(css, selector, ['.segment-stats', '.white-canvas']);
  }
});

test('solids stats retain AA contrast over a white canvas', () => {
  const css = `${read('tools', 'tools.css')} ${read('tools', 'solids.css')}
    .white-canvas { background: #fff; }`;
  for (const selector of ['#arenaStats', '#meshStats']) {
    assertScopedContrast(css, selector, [selector, '.white-canvas']);
  }
});

test('CSS readers ignore comments and honor later declarations', () => {
  const css = '/* .comment-only {} */ .real { color: #111111; } .real { color: #222222; }';
  assert.deepEqual([...definedClasses(css)], ['real']);
  assert.equal(color(css, '.real', 'color'), '#222222');
  assert.equal(fill('.x { background-color: #111111 } .x { background: #222222 }', '.x'), '#222222');
  assert.equal(fill('.x { background: #111111 } .x { background-color: #222222 }', '.x'), '#222222');
  assert.equal(color('.x { --ink: #111111; color: var(--ink) } .x { --ink: #222222 }',
    '.x', 'color'), '#222222');
  assert.deepEqual(channels('rgb(20 20 20 / 0.95)'), [20, 20, 20, 0.95]);
  assert.deepEqual(channels('#48f'), [68, 136, 255, 1]);
  assert.deepEqual(channels('color-mix(in srgb, #0f172a 92%, transparent)'), [15, 23, 42, 0.92]);
  assert.deepEqual(channels('color-mix(in srgb, #000000 25%, #ffffff)'), [191.25, 191.25, 191.25, 1]);
  assert.deepEqual(channels('color-mix(in srgb, #ffffff 0%, transparent)'), [0, 0, 0, 0]);
  assert.deepEqual(rules('@media (width > 1px) { .nested { color: #123456; } }'),
    [['.nested', ' color: #123456; ', ['@media (width > 1px)']]]);
});

test('CSS contrast measures base and conditional colours separately', () => {
  const narrow = '@media (width <= 900px)';
  const reduced = '@media (prefers-reduced-motion: reduce)';
  const css = `
    :root { --ink: #bbb; }
    .text { color: var(--ink); }
    .panel { background: #fff; }
    ${narrow} {
      :root { --ink: #111; }
      ${reduced} { .panel { background: #222; } }
    }
  `;
  const scopes = [...contrastScopes(css, ['.text', '.panel'])];
  assert.deepEqual(scopes, [[], [narrow], [narrow, reduced]]);
  assert.ok(contrast(css, '.text', '.panel') < AA_CONTRAST);
  assert.ok(contrast(css, '.text', '.panel', [narrow]) >= AA_CONTRAST);
  assert.ok(contrast(css, '.text', '.panel', [narrow, reduced]) < AA_CONTRAST);
});

/**
 * Sweeps simulator and tool text colours against the WCAG AA floor,
 * each in the cascade its page builds.
 */
test('every simulator and tool stylesheet colour clears the WCAG AA floor or says why not', () => {
  const sweptNames = new Set();
  let measured = 0;
  for (const { page, sheets } of SERVED_PAGES) {
    const cascade = sheets.map((sheet) => read(...sheet)).join('\n');
    for (const sheet of sheets.filter(([, name]) => name !== 'tailwind.css')) {
      const name = sheet.at(-1);
      const surfaces = CONTRAST_SURFACES[name] ?? {};
      const exempt = CONTRAST_EXEMPT[name] ?? {};
      const selectors = [...new Set(rules(read(...sheet)).filter(([, body]) => declaresColor(body))
        .map(([selector]) => selector))];
      if (selectors.length) sweptNames.add(name);
      for (const selector of selectors) {
        if (exempt[selector]) continue;
        const entry = surfaces[selector];
        const fillRules = typeof entry === 'function' ? entry(page) : entry;
        assert.ok(fillRules,
          `${page}: ${name} colours ${selector} against no listed surface and no exemption`);
        const fills = [].concat(fillRules);
        const carriers = name === 'shader.css' && ['.chain-band-title', '.chain-band-add'].includes(selector)
          ? ['sphere', 'plane', 'field', 'color'] : [''];
        for (const carrier of carriers) {
          const carrierRule = carrier ? `[data-carrier="${carrier}"]` : '';
          for (const scope of contrastScopes(cascade, [selector, ...fills, carrierRule])) {
            if (!declaresColor(declarationsFor(cascade, selector, scope))) continue;
            const scoped = carrier
              ? `${cascade} :root {${ruleBody(cascade, carrierRule, scope)}}` : cascade;
            const ratio = contrast(scoped, selector, fills, scope);
            const label = [name, selector, carrier || fills.join(', '), ...scope].join(' ');
            assert.ok(ratio >= AA_CONTRAST,
              `${label} measures ${ratio.toFixed(2)}:1, under the ${AA_CONTRAST}:1 AA floor`);
            measured += 1;
          }
        }
      }
      const listed = [...Object.keys(surfaces), ...Object.keys(exempt)];
      const states = rules(read(...sheet)).filter(backgroundState).map(([selector]) => selector);
      assert.deepEqual(listed.filter((selector) => !selectors.includes(selector) && !states.includes(selector)), [],
        `${name} lists rules that declare no color or inherited-text state fill`);
    }
  }
  assert.deepEqual([...sweptNames].sort(),
    [...new Set([...Object.keys(CONTRAST_SURFACES), ...Object.keys(CONTRAST_EXEMPT)])].sort());
  assert.ok(measured > 0);
});

test('background-only states retain AA contrast with their inherited text', () => {
  const sweptNames = new Set();
  let measured = 0;
  for (const {page, sheets} of SERVED_PAGES) {
    const cascade = sheets.map((sheet) => read(...sheet)).join('\n');
    for (const sheet of sheets.filter(([, name]) => name !== 'tailwind.css')) {
      const name = sheet.at(-1);
      sweptNames.add(name);
      const selectors = [...new Set(rules(read(...sheet)).filter(backgroundState)
        .map(([selector]) => selector))];
      const listed = STATE_SURFACES[name] ?? {};
      for (const selector of selectors) {
        if (CONTRAST_EXEMPT[name]?.[selector]) continue;
        assert.ok(listed[selector], `${page}: ${name} state ${selector} has no inherited-text pairing`);
        for (const [text, surfaces] of listed[selector]) {
          for (const scope of contrastScopes(cascade, [selector, text].concat(surfaces))) {
            if (!backgroundState([selector, declarationsFor(cascade, selector, scope)])) continue;
            const ratio = contrast(cascade, text, surfaces, scope);
            const label = [name, text, 'in', selector, ...scope].join(' ');
            assert.ok(ratio >= AA_CONTRAST, `${label} measures ${ratio.toFixed(2)}:1`);
            measured++;
          }
        }
      }
      assert.deepEqual(Object.keys(listed).filter((selector) => !selectors.includes(selector)), [],
        `${name} lists stale inherited-text state pairings`);
    }
  }
  assert.deepEqual(Object.keys(STATE_SURFACES).filter((name) => !sweptNames.has(name)), []);
  assert.ok(measured > 0);
});


test('expanded shader chips and active preset tiles retain AA contrast', () => {
  const page = SERVED_PAGES.find(({ page }) => page === 'tools/shader.html');
  assert.ok(page);
  const cascade = page.sheets.map((sheet) => read(...sheet)).join('\n');
  for (const selector of [
    '.chain-chip-function-label',
    '.chain-chip-pin, .chain-chip-reset, .chain-chip-remove, .chain-chip-bypass',
    '.chain-chip--bypassed .chain-chip-name',
  ]) {
    assertScopedContrast(cascade, selector, ['.chain-chip--expanded']);
  }
  for (const selector of ['.shader-preset-edge', '.preset-time']) {
    assertScopedContrast(cascade, selector, ['.shader-preset-tile:has(> [aria-pressed="true"])']);
  }
});

test('branching preset descriptions retain AA contrast on hover', () => {
  const page = SERVED_PAGES.find(({ page }) => page === 'tools/branching.html');
  assert.ok(page);
  const cascade = page.sheets.map((sheet) => read(...sheet)).join('\n');
  assertScopedContrast(cascade, '.branch-preset-desc', ['.branch-preset-btn:hover']);
});

test('Mobius preset descriptions retain AA contrast on hover', () => {
  const page = SERVED_PAGES.find(({ page }) => page === 'tools/mobius.html');
  assert.ok(page);
  const cascade = page.sheets.map((sheet) => read(...sheet)).join('\n');
  assert.doesNotMatch(ruleBody(cascade, '.preset-btn:hover'),
    /(?:^|;)\s*background(?:-color)?\s*:/);
  assert.ok(contrast(cascade, '.preset-desc', '.preset-btn') >= AA_CONTRAST);
});

test('Mobius preset descriptions retain AA contrast when active', () => {
  const page = SERVED_PAGES.find(({ page }) => page === 'tools/mobius.html');
  assert.ok(page);
  const cascade = page.sheets.map((sheet) => read(...sheet)).join('\n');
  const ratio = contrast(cascade, '.preset-desc',
    ['.preset-btn.active', '#presetSidebar', 'body']);
  assert.ok(ratio >= AA_CONTRAST,
    `active preset description measures ${ratio.toFixed(2)}:1`);
});


for (const { page } of SERVED_PAGES) {
  test(`${page} loads the shared classic guard before its module`, () => {
    const source = read(...page.split('/'));
    const guard = source.match(/<script src="((?:\.\.\/)?src\/shared\/module_load_guard\.js)"><\/script>/);
    assert.ok(guard);
    assert.ok(guard.index < source.indexOf('<script type="module"'));
    assert.doesNotMatch(source, /showLoadFailure|handleModuleSyntaxError/);
  });
}

test('the shared module load guard reports resource and syntax failures', async (t) => {
  t.after(stashGlobals('window', 'document', 'HTMLScriptElement'));
  class Script {
    constructor(type) { this.type = type; }
  }
  let current = fakeElement('div');
  const listeners = [];
  globalThis.HTMLScriptElement = Script;
  let importMap = {textContent: '{"imports":{"three":"https://cdn.jsdelivr.net/npm/three"}}'};
  globalThis.document = {
    querySelector: (selector) => selector === 'script[type="importmap"]' ? importMap : null,
    getElementById: () => current, createElement: fakeElement,
    body: {appendChild: (element) => { current = element; }},
  };
  globalThis.window = {addEventListener: (type, listener, capture) => listeners.push({type, listener, capture})};
  await import('../src/shared/module_load_guard.js?resource-and-syntax-failures');
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].type, 'error');
  assert.equal(listeners[0].capture, true, 'resource error events do not bubble');
  const fail = listeners[0].listener;
  for (const event of [{error: new Error('ordinary')}, {target: new Script('')}, {target: {tagName: 'LINK'}}])
    fail(event);
  assert.equal(current.dataset.moduleLoadFailure, undefined);
  fail({target: new Script('module')});
  assert.equal(current.dataset.moduleLoadFailure, 'true');
  assert.equal(current.getAttribute('role'), 'alert');
  assert.match(current.textContent, /Unable to load the application.*Hard-reload/);
  assert.match(current.textContent, /cdn\.jsdelivr\.net/);
  current.textContent = 'existing failure';
  fail({error: new SyntaxError('bad module')});
  assert.equal(current.textContent, 'existing failure');
  current = fakeElement('div');
  current.classList.add('error');
  current.textContent = 'application boot failure';
  fail({error: new SyntaxError('late failure')});
  assert.equal(current.textContent, 'application boot failure');
  current = fakeElement('div');
  fail({error: new SyntaxError('bad module')});
  assert.equal(current.getAttribute('role'), 'alert');
  assert.match(current.textContent, /Unable to load the application.*Hard-reload/);
  assert.doesNotMatch(current.textContent, /cdn\.jsdelivr\.net/);
  current = fakeElement('div');
  importMap = {textContent: '{"imports":{"three":"./three.js"}}'};
  fail({target: new Script('module')});
  assert.doesNotMatch(current.textContent, /cdn\.jsdelivr\.net/);
  importMap = null;
  current = null;
  assert.doesNotThrow(() => fail({target: new Script('module')}));
  assert.equal(current.id, 'loading-overlay');
  assert.equal(current.getAttribute('role'), 'alert');
  assert.match(current.style.cssText, /position:fixed/);
  const zIndex = Number(current.style.cssText.match(/z-index:\s*(-?\d+)/)?.[1]);
  const stacked = SERVED_PAGES.flatMap(({ sheets }) => sheets)
    .flatMap((sheet) => [...read(...sheet).matchAll(/z-index:\s*(-?\d+)/g)].map(([, z]) => Number(z)));
  assert.ok(stacked.length > 0);
  assert.ok(zIndex >= Math.max(...stacked), 'the failure banner overlays every page layer');
  assert.match(current.textContent, /Unable to load the application/);
  assert.doesNotMatch(current.textContent, /cdn\.jsdelivr\.net/);
  current = null;
  document.readyState = 'complete';
  fail({error: new SyntaxError('failure after boot')});
  assert.equal(current, null);
});


test('shared keyboard rings outrank Firefox preflight without changing stylesheet order', () => {
  assert.match(read('tools', 'tailwind.css'), /:-moz-focusring\{outline:auto\}/);
  for (const [path, selector, token] of [
    [['tools', 'tools.css'], ':root :focus-visible', '--indigo-300'],
    [['styles', 'index.css'], ':root :focus-visible:not(:where(#canvas))', '--focus-ring'],
  ]) {
    const body = rules(read(...path)).find(([names]) => names.split(/,\s*/).includes(selector))?.[1];
    assert.ok(body, `${path.join("/")} has no scoped keyboard ring`);
    assert.match(body, new RegExp(`outline: 2px solid var\\(${token}\\)`));
    assert.match(body, /outline-offset: 2px/);
  }
});

test('tool canvases draw the keyboard ring inset', () => {
  const css = rules(read('tools', 'tools.css'));
  const shared = css.findIndex(([names]) => names.split(/,\s*/).includes(':root :focus-visible'));
  const canvas = css.findIndex(([names]) => names === ':root canvas:focus-visible');
  assert.ok(canvas > shared && shared >= 0, 'the canvas ring must follow the shared ring');
  assert.match(css[canvas][1], /outline-offset: -2px/);
});


test('the rendered solids remove glyph clears AA against its op-row fill', () => {
  const row = buildOpRow({op: 'dual', params: {}}, 0, {opDef: {params: {}}, count: 1,
    on: {wireDrag() {}, move() {}, remove() {}, setParam() {}},
    doc: {createElement: tag => fakeElement(tag), createElementNS: (ns, tag) => fakeElement(tag)}});
  const remove = row.querySelector('.remove-op-btn');
  const textClass = remove.className.split(/\s+/).find(name => /^text-slate-/.test(name));
  assert.ok(textClass, 'the remove glyph has no text color');
  const cascade = ['tools.css', 'solids.css', 'tailwind.css'].map(name => read('tools', name)).join('\n');
  assert.ok(contrast(cascade, `.${textClass}`, '.op-item') >= AA_CONTRAST);
  assert.ok(contrast(`${cascade} .dim {color: #64748b}`, '.dim', '.op-item') < AA_CONTRAST,
    'slate-500 text on the op-row fill must measure under the AA floor');
});


test('disabled shader sliders lose their pointer cursor and accent thumb', () => {
  const css = read('tools', 'shader.css');
  const slider = '#layout-container input[type="range"]';
  assert.match(ruleBody(css, `${slider}:disabled`), /cursor: default/);
  for (const thumb of ['::-webkit-slider-thumb', '::-moz-range-thumb']) {
    assert.match(ruleBody(css, `${slider}:disabled${thumb}`), /box-shadow: none/);
    assert.ok(luminance(channels(fill(css, `${slider}:disabled${thumb}`)))
      < luminance(channels(fill(css, `${slider}${thumb}`))));
  }
});


test('disabled slider track and thumbs use inactive cursors and muted fills', () => {
  const css = read('tools', 'tools.css');
  const page = luminance(surface(css, 'body'));
  assert.match(ruleBody(css, 'input[type=range]:disabled'), /cursor: default/);
  for (const pseudo of ['::-webkit-slider-thumb', '::-moz-range-thumb']) {
    const enabledSelector = `input[type=range]${pseudo}`;
    const disabledSelector = `input[type=range]:disabled${pseudo}`;
    assert.match(ruleBody(css, enabledSelector), /cursor: pointer/);
    assert.match(ruleBody(css, disabledSelector), /cursor: default/);
    const enabled = channels(fill(css, enabledSelector));
    const disabled = channels(fill(css, disabledSelector));
    assert.notDeepEqual(disabled, enabled, `${disabledSelector} keeps the enabled fill`);
    assert.ok(Math.abs(luminance(disabled) - page) < Math.abs(luminance(enabled) - page),
      `${disabledSelector} is no closer to the page background than the enabled thumb`);
  }
});
