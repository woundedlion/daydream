/*
 * Loads every page site_manifest.txt serves in headless Chrome, over a server
 * that publishes exactly the manifest set, and requires each page to reach a
 * clean console, a painted frame and a quiet network.
 *
 *   node scripts/browser-smoke.mjs
 *
 * The browser and its flags come from scripts/browser.mjs.
 */
import puppeteer from 'puppeteer-core';

import { servedPages } from './site-pages.mjs';
import { BROWSER_ARGS, resolveBrowser } from './browser.mjs';
import { collectProblems, closeProbeResources, describeProbeFailure } from './probe_harness.mjs';
import { serveStagedSite } from './vendor-stage.mjs';

const VIEWPORT = { width: 1280, height: 900 };
// Navigation, readiness, drawing and network-idle waits are individually bounded.
const LOAD_TIMEOUT_MS = 30_000;
const READY_TIMEOUT_MS = 30_000;

const NETWORK_IDLE_MS = 500;
const NETWORK_IDLE_TIMEOUT_MS = 20_000;

/**
 * Readiness a page must reach beyond a painted frame, evaluated in the page.
 * The app paints its empty scene before the engine is up, so a frame alone would
 * pass over a WASM module that never loaded; it removes the loading overlay once
 * the engine has booted and the first effect applied. Every page that declares
 * `#loading-overlay` runs that startup, so each must clear it.
 */
const enginePainted = () => !document.getElementById('loading-overlay');

/**
 * The palette tool's readiness: it fills the effect-recipe list from the
 * engine's PaletteOps presets, and the markup ships that list holding nothing
 * but its placeholder option.
 */
const paletteRecipesListed = () =>
  (document.getElementById('effect_recipe_preset')?.children.length ?? 0) > 1;

/**
 * The solids tool's readiness: the mesh readout is written once the engine's
 * registry has supplied a solid and the scene has rendered it. Its own draw
 * count reaches one on the reference sphere the scaffold shows before any mesh
 * is built.
 */
const solidMeshBuilt = () =>
  (document.getElementById('meshStats')?.textContent ?? '').trim() !== '';

const branchingReady = () =>
  (document.getElementById('branchStats')?.textContent ?? '').trim() !== '';

const PAGE_READY = {
  'index.html': enginePainted,
  'tools/branching.html': branchingReady,
  'tools/lissajous.html': null,
  'tools/mobius.html': null,
  'tools/palettes.html': paletteRecipesListed,
  'tools/profiler.html': () => !!document.querySelector('#list tr[aria-selected="true"] button[aria-current="true"]') &&
    !!document.getElementById('readout')?.textContent,
  'tools/shader.html': enginePainted,
  'tools/solids.html': solidMeshBuilt,
};

/**
 * Counts the draw calls the page issues into its canvases, installed before any
 * page script runs. WebGL2's interface does not inherit WebGL1's, so both carry
 * their own copies of the draw entry points.
 * @returns {void}
 */
function installDrawProbe() {
  window.daydreamSmokeDraws = 0;
  window.daydreamSmokeGlDraws = 0;
  window.daydreamSmokeGlPixels = false;
  /**
   * @param {unknown} ctor - Context interface to instrument, when the browser has it.
   * @param {string[]} methods - Draw entry points on its prototype.
   * @param {boolean} [gl] - Whether the context renders WebGL pixels.
   */
  const probe = (ctor, methods, gl = false) => {
    if (typeof ctor !== 'function') return;
    for (const name of methods) {
      const original = ctor.prototype[name];
      if (typeof original !== 'function') continue;
      ctor.prototype[name] = function (...args) {
        window.daydreamSmokeDraws += 1;
        const result = original.apply(this, args);
        if (gl) {
          window.daydreamSmokeGlDraws += 1;
          if (!window.daydreamSmokeGlPixels && this.getParameter(this.FRAMEBUFFER_BINDING) === null) {
            const width = this.drawingBufferWidth;
            const height = this.drawingBufferHeight;
            const pixels = new Uint8Array(width * height * 4);
            this.readPixels(0, 0, width, height, this.RGBA, this.UNSIGNED_BYTE, pixels);
            const colors = new Set();
            for (let index = 0; index < pixels.length; index += 52) {
              colors.add((pixels[index] << 16) | (pixels[index + 1] << 8) | pixels[index + 2]);
              if (colors.size > 16) {
                window.daydreamSmokeGlPixels = true;
                break;
              }
            }
          }
        }
        return result;
      };
    }
  };
  const glDraws = [
    'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced',
  ];
  probe(window.WebGLRenderingContext, glDraws, true);
  probe(window.WebGL2RenderingContext, glDraws, true);
  probe(window.CanvasRenderingContext2D,
    ['drawImage', 'fill', 'fillRect', 'putImageData', 'stroke']);
}

/** @returns {void} */
function installSegmentProbe() {
  window.daydreamSegmentProbe = { modulePosts: 0, transferPosts: 0 };
  const postMessage = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, transferOrOptions) {
    if (message?.type === 'init'
        && message.wasmModule instanceof WebAssembly.Module) {
      window.daydreamSegmentProbe.modulePosts += 1;
    }
    const transfer = Array.isArray(transferOrOptions)
      ? transferOrOptions
      : transferOrOptions?.transfer;
    if (transfer?.length > 0) window.daydreamSegmentProbe.transferPosts += 1;
    return postMessage.call(this, message, transferOrOptions);
  };
}

/** @param {import('puppeteer-core').Page} tab @param {(phase: string) => void} setPhase */
async function smokeTwistParameters(tab, setPhase) {
  setPhase('Twist document import');
  await tab.evaluate(async () => {
    const { scratchChainDocument } = await import('../src/workbench/shader/chain_document_store.js');
    const catalog = await (await fetch('../generated/shader/engine_catalog.json')).json();
    const source = scratchChainDocument(catalog, [
      { label: 'twist', operator: 'sphere.lens.twist.v2' },
      { label: 'project', operator: 'project.stereographic.v2' },
      { label: 'sample', operator: 'sample.tessellation.v3' },
      { label: 'colorize', operator: 'colorize.generated-palette.v4' },
    ]);
    source.effect_metadata.display_name = 'Twist parameter smoke';
    source.descriptor.parameters = source.descriptor.parameters.filter(
      (parameter) => !parameter.id.startsWith('twist.'));
    source.descriptor.serialization.fields = source.descriptor.parameters.map(
      (parameter) => parameter.id);
    for (const preset of source.preset_bank.presets)
      for (const id of Object.keys(preset.values))
        if (id.startsWith('twist.')) delete preset.values[id];
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(source)], 'twist.shader.json',
      { type: 'application/json' }));
    const input = document.getElementById('shader-document-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await tab.waitForFunction(() => document.getElementById('shader-document-status')
    .textContent.startsWith('Twist parameter smoke'), { timeout: READY_TIMEOUT_MS });
  setPhase('Twist angle control');
  const chip = '.chain-chip[data-label="twist"]';
  await tab.click(`${chip} .chain-chip-header`);
  const input = `${chip} [data-parameter="twist.twist-angle"] .chain-param-value`;
  await tab.waitForSelector(input, { visible: true, timeout: READY_TIMEOUT_MS });
  const digest = await tab.$eval('#shader-document-digest', (element) => element.dataset.digest);
  await tab.$eval(input, (element) => {
    element.value = '2';
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  setPhase('Twist angle edit hash');
  await tab.waitForFunction(async () => {
    const { decodeShaderStateHash } = await import('../src/workbench/shader/shader_deeplink.js');
    const state = await decodeShaderStateHash(location.hash);
    return state?.document.preset_bank.presets[0].values['twist.twist-angle'] === 2;
  }, { timeout: READY_TIMEOUT_MS });
  const error = await tab.$eval('#shader-document-status', (element) =>
    element.dataset.status === 'error' ? element.textContent : null);
  if (error) throw new Error(error);
  setPhase('Twist angle undo digest');
  await tab.click('.chain-undo');
  await tab.waitForFunction((before) =>
    document.getElementById('shader-document-digest').dataset.digest === before,
  { timeout: READY_TIMEOUT_MS }, digest);
  console.log('  tools/shader.html: omitted Twist parameter edited and undone');
}

/** @param {import('puppeteer-core').Page} tab */
async function smokeBranchingForkFest(tab) {
  await tab.select('#presetSelect', 'storm');
  await tab.evaluate(async (timeoutMs) => {
    const { PHANTASM_DISPLAY: { w, h } } = await import('../src/renderer/frame_constants.js');
    const prototype = WebGL2RenderingContext.prototype;
    const draw = prototype.drawElementsInstanced;
    const stroke = /** @type {HTMLSelectElement|null} */ (document.getElementById('strokeSelect'));
    const widthInput = document.querySelector('#lineWidth_container input');
    if (!stroke || !(widthInput instanceof HTMLInputElement) || !widthInput.disabled)
      throw new Error('Plot must disable width');
    if (!document.getElementById('branchView')?.textContent?.includes('POV fidelity'))
      throw new Error('Branching View controls are missing');
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('The Phantasm lattice never lit Stepped Lightning')), timeoutMs);
        prototype.drawElementsInstanced = function (...args) {
          draw.apply(this, args);
          if (args[4] !== w * h || this.getParameter(this.FRAMEBUFFER_BINDING) !== null) return;
          const width = this.drawingBufferWidth;
          const height = this.drawingBufferHeight;
          const pixels = new Uint8Array(width * height * 4);
          this.readPixels(0, 0, width, height, this.RGBA, this.UNSIGNED_BYTE, pixels);
          for (let i = 0; i < pixels.length; i += 4) {
            if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 48) continue;
            clearTimeout(timeout);
            resolve(undefined);
            return;
          }
        };
        stroke.value = 'scan';
        stroke.dispatchEvent(new Event('change', { bubbles: true }));
        if (widthInput.disabled) reject(new Error('Scan must enable width'));
      });
    } finally {
      prototype.drawElementsInstanced = draw;
    }
  }, READY_TIMEOUT_MS);
  await tab.select('#compareNoiseSelect', 'curl');
  await tab.waitForFunction(() => {
    const pane = document.getElementById('comparePane');
    return pane && !pane.hidden && pane.clientWidth > 0
      && document.getElementById('branchStats')?.textContent?.includes('2× split');
  }, { timeout: READY_TIMEOUT_MS });
}

/** @param {import('puppeteer-core').Page} tab */
async function releaseBranchingWasmAfterLoad(tab) {
  const loaded = new Promise(resolve => tab.once('load', resolve));
  await tab.setRequestInterception(true);
  tab.on('request', async (request) => {
    if (new URL(request.url()).pathname.endsWith('/generated/holosphere_wasm.wasm')) await loaded;
    await request.continue();
  });
}

/**
 * Loads one page and collects everything that went wrong on it.
 * @param {import('puppeteer-core').Browser} browser - The running browser.
 * @param {string} origin - Origin the manifest server listens on.
 * @param {string} page - Repo-relative page path.
 * @returns {Promise<string[]>} One line per problem; empty when the page is clean.
 */
async function smokePage(browser, origin, page) {
  const problems = [];
  const tab = await browser.newPage();
  await tab.setViewport(page === 'index.html' ? { ...VIEWPORT, width: 1200 } : VIEWPORT);
  collectProblems(tab, origin, problems);

  await tab.evaluateOnNewDocument(installDrawProbe);
  if (page === 'tools/branching.html') await releaseBranchingWasmAfterLoad(tab);
  let phase = 'navigation';
  try {
    await tab.goto(`${origin}/${page}`, { timeout: LOAD_TIMEOUT_MS });
    const ready = PAGE_READY[page];
    phase = 'page readiness';
    if (ready) await tab.waitForFunction(ready, { timeout: READY_TIMEOUT_MS });
    phase = 'canvas draw';
    await tab.waitForFunction(
      () => window.daydreamSmokeDraws > 0, { timeout: READY_TIMEOUT_MS });
    if (page !== 'tools/palettes.html' && page !== 'tools/profiler.html') {
      phase = 'WebGL pixels';
      await tab.waitForFunction(() => window.daydreamSmokeGlDraws > 0 &&
        window.daydreamSmokeGlPixels, { timeout: READY_TIMEOUT_MS });
    }
    try {
      await tab.waitForNetworkIdle(
        { idleTime: NETWORK_IDLE_MS, timeout: NETWORK_IDLE_TIMEOUT_MS });
    } catch {
      problems.push(
        `network never went idle for ${NETWORK_IDLE_MS}ms within ` +
          `${NETWORK_IDLE_TIMEOUT_MS}ms`);
    }
    const draws = await tab.evaluate(() => window.daydreamSmokeDraws);
    if (page === 'tools/branching.html') {
      phase = 'ForkFest WASM lattice';
      await smokeBranchingForkFest(tab);
    }
    if (page === 'tools/shader.html') await smokeTwistParameters(tab, (value) => { phase = value; });
    if (page === 'index.html') {
      phase = 'desktop stats hit testing';
      for (const panel of ['.global-gui', '.effect-gui']) {
        const title = `#gui-container > ${panel} > .lil-title`;
        await tab.waitForSelector(title, { visible: true, timeout: READY_TIMEOUT_MS });
        const closedTitle = `#gui-container > ${panel}.lil-closed > .lil-title`;
        if (await tab.$(closedTitle)) await tab.click(closedTitle);
      }
      await tab.evaluate(() => {
        const stats = document.querySelectorAll('#global-stats-desktop th');
        if (stats.length === 0) throw new Error('Desktop stats are missing');
        for (const stat of stats) {
          const { x, y, width, height } = stat.getBoundingClientRect();
          if (!stat.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
            throw new Error(`${stat.textContent} is covered or clipped`);
        }
      });
      phase = 'canvas recording';
      await tab.evaluate(async () => {
        const { selectMimeType } = await import('./src/recording/recorder.js');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        document.body.appendChild(canvas);
        const context = canvas.getContext('2d');
        const stream = canvas.captureStream(0);
        const track = stream.getVideoTracks()[0];
        const mimeType = selectMimeType('auto');
        if (!mimeType) throw new Error('No supported recording codec');
        const recorder = new MediaRecorder(stream, { mimeType });
        let hasData = false;
        const stopped = new Promise((resolve, reject) => {
          recorder.ondataavailable = (event) => { hasData ||= event.data.size > 0; };
          recorder.onerror = reject;
          recorder.onstop = resolve;
        });
        try {
          const deadline = performance.now() + 15_000;
          recorder.start(200);
          for (let frame = 0; !hasData && performance.now() < deadline; frame++) {
            context.fillStyle = frame % 2 ? 'red' : 'blue';
            context.fillRect(0, 0, 32, 32);
            track.requestFrame();
            await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 200))]);
            if (recorder.state === 'inactive') break;
          }
          if (recorder.state !== 'inactive') recorder.stop();
          await stopped;
          if (!hasData) throw new Error('Canvas recording produced no data');
        } finally {
          for (const captured of stream.getTracks()) captured.stop();
          canvas.remove();
        }
      });
    }
    console.log(`  ${page}: ${draws} draw calls`);
  } catch (error) {
    problems.push(await describeProbeFailure(tab, phase, error));
  }
  await tab.close();
  return problems;
}

/**
 * Runs the segmented worker path in a real browser.
 * @param {import('puppeteer-core').Browser} browser
 * @param {string} origin
 * @returns {Promise<string[]>}
 */
async function smokeSegmentedMode(browser, origin) {
  const problems = [];
  const tab = await browser.newPage();
  await tab.setViewport(VIEWPORT);
  collectProblems(tab, origin, problems);
  await tab.evaluateOnNewDocument(installSegmentProbe);
  await tab.evaluateOnNewDocument(installDrawProbe);

  const url = new URL(`${origin}/index.html`);
  url.searchParams.set('view.Segmented POV.segmented', 'true');
  url.searchParams.set('view.Segmented POV.segments', '2');
  let phase = 'navigation';
  try {
    await tab.goto(url.href, { timeout: LOAD_TIMEOUT_MS });
    phase = 'engine overlay';
    await tab.waitForFunction(enginePainted, { timeout: READY_TIMEOUT_MS });
    phase = 'WebGL pixels';
    await tab.waitForFunction(() => window.daydreamSmokeGlDraws > 0 &&
      window.daydreamSmokeGlPixels, { timeout: READY_TIMEOUT_MS });
    phase = 'segmented worker telemetry';
    await tab.waitForFunction(() => {
      const overlay = document.getElementById('segment-stats');
      if (!overlay) return false;
      const rows = [...(overlay?.querySelectorAll('tr') ?? [])]
        .filter((row) => /^Seg \d+$/.test(
          row.querySelector('.seg-label')?.textContent ?? ''));
      const probe = window.daydreamSegmentProbe;
      return getComputedStyle(overlay).display !== 'none'
        && rows.length === 2
        && rows.every((row) => row.lastElementChild?.textContent !== '-')
        && probe.modulePosts === 2
        && probe.transferPosts > 0;
    }, { timeout: READY_TIMEOUT_MS });
    const probe = await tab.evaluate(() => window.daydreamSegmentProbe);
    console.log(`  index.html segmented: ${probe.modulePosts} module clones, `
      + `${probe.transferPosts} transferable posts`);
  } catch (error) {
    problems.push(await describeProbeFailure(tab, phase, error));
  }
  await tab.close();
  return problems;
}

const pages = servedPages();
if (pages.length === 0) {
  console.error(
    'browser-smoke: site_manifest.txt publishes no .html page — refusing to ' +
      'report a green run over an empty page set.',
  );
  process.exit(1);
}
const missingReadiness = pages.filter((page) => !Object.hasOwn(PAGE_READY, page));
const staleReadiness = Object.keys(PAGE_READY).filter((page) => !pages.includes(page));
if (missingReadiness.length > 0 || staleReadiness.length > 0) {
  console.error('browser-smoke: PAGE_READY must name every served page exactly; '
    + `missing [${missingReadiness.join(', ')}], stale [${staleReadiness.join(', ')}].`);
  process.exit(1);
}

let executablePath;
try {
  executablePath = resolveBrowser();
} catch (error) {
  console.error(`browser-smoke: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

console.log(`browser-smoke: ${pages.length} pages, ${executablePath}`);

let site = null;
let browser = null;
const failures = [];
try {
  site = await serveStagedSite();
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: BROWSER_ARGS,
  });
  for (const page of pages) {
    const problems = await smokePage(browser, site.origin, page);
    for (const problem of problems) failures.push(`${page}: ${problem}`);
  }
  const segmentedProblems = await smokeSegmentedMode(browser, site.origin);
  for (const problem of segmentedProblems)
    failures.push(`index.html segmented: ${problem}`);
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  await closeProbeResources(browser, site, failures);
}

if (failures.length > 0) {
  console.error(`browser-smoke: ${failures.length} problems across ${pages.length} pages:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`browser-smoke: ${pages.length} pages and segmented mode loaded clean and painted.`);
