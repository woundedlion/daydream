// GlobalStatsView, the single-engine stats bar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertIdsInMarkup } from './helpers/site_pages.js';
import { fakeElement, installDocument, stashGlobals } from './helpers/fake_dom.js';
import { captureConsole } from './helpers/fake_console.js';

import { SLOW_FRAME_MS } from '../src/renderer/frame_constants.js';
import { GlobalStatsView, STATS_CELL_IDS } from '../src/ui/global_stats_view.js';

const STATS_PAGES = ['../index.html', '../tools/shader.html'];

test('the simulator and shader pages provide every stats cell the view resolves', () => {
  for (const page of STATS_PAGES) {
    const html = readFileSync(new URL(page, import.meta.url), 'utf8');
    for (const [row, ids] of Object.entries(STATS_CELL_IDS))
      assertIdsInMarkup(html, ids, `${page} ${row}`);
  }
});

test('global stats inherit single-line headers and values at both viewport sizes', () => {
  const css = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8');
  const table = css.match(/\.global-stats\s*\{([^}]+)\}/)?.[1];
  assert.ok(table, 'shared table styles exist');
  assert.match(table, /white-space:\s*nowrap\s*;/);
});

test('both stats bars expose horizontal overflow to pointer and keyboard scrolling', () => {
  const css = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8');
  const bars = css.match(/#global-stats-desktop,\s*\.stats-bar\s*\{([^}]+)\}/)?.[1];
  assert.ok(bars, 'shared scroll container styles exist');
  assert.match(bars, /min-width:\s*0\s*;/);
  assert.match(bars, /overflow-x:\s*auto\s*;/);
  const finePointerBars = css.match(/@media\s*\(pointer:\s*fine\)\s*\{\s*#global-stats-desktop,\s*\.stats-bar\s*\{([^}]+)\}/)?.[1];
  assert.ok(finePointerBars, 'fine-pointer scroll container styles exist');
  assert.match(finePointerBars, /scrollbar-width:\s*(?:auto|thin)\s*;/);
  const desktopBar = css.match(/#global-stats-desktop\s*\{([^}]+)\}/)?.[1];
  assert.ok(desktopBar, 'desktop stats bar rule exists');
  assert.match(desktopBar, /flex:\s*1\s*;/);

  for (const page of STATS_PAGES) {
    const html = readFileSync(new URL(page, import.meta.url), 'utf8');
    for (const id of ['global-stats-desktop', 'stats-bar']) {
      const bar = html.match(new RegExp(`<div\\b[^>]*\\bid="${id}"[^>]*>`))?.[0];
      const context = `${page} ${id}`;
      assert.ok(bar, context);
      assert.match(bar, /\btabindex="0"/, context);
      assert.match(bar, /\brole="region"/, context);
      assert.match(bar, /\baria-label="[^"]+"/, context);
    }
  }
});

/**
 * Document stand-in holding one element per stats cell id, counting the lookups
 * so the latch is observable.
 * @param {Array<string>} [absent] - Ids the document does NOT contain yet.
 * @returns {{doc: Object, byId: Object, lookups: Array<string>}} Document, its elements, and the lookup log.
 */
function makeDoc(absent = []) {
  const byId = {};
  const lookups = [];
  for (const ids of Object.values(STATS_CELL_IDS)) {
    for (const id of ids) if (!absent.includes(id)) byId[id] = fakeElement('span');
  }
  return {
    doc: {
      getElementById: (id) => { lookups.push(id); return byId[id] || null; },
    },
    byId,
    lookups,
  };
}

/**
 * Arena metrics whose every field is distinct, so a value written into a
 * neighbouring row is visible.
 * @param {Object} [over] - Fields to override.
 * @returns {Object} Metrics for update().
 */
function metrics(over = {}) {
  return {
    scratch_arena_a: { usage: 1024, high_water_mark: 2048, capacity: 4096 },
    scratch_arena_b: { usage: 3072, high_water_mark: 5120, capacity: 8192 },
    persistent_arena: { usage: 6144, high_water_mark: 7168, capacity: 16384 },
    stack: { high_water_mark: 9216, capacity: 32768 },
    ...over,
  };
}

/**
 * Runs `body` with console.error and console.warn captured.
 * @param {Function} body - Code to run under the capture.
 * @returns {Array<string>} One joined message per call.
 */
const captureWarnings = (body) => captureConsole(body).messages;

test('update writes the frame duration into both perf cells', () => {
  const { doc, byId } = makeDoc();
  new GlobalStatsView(doc).update(1.5, null);

  for (const id of STATS_CELL_IDS.perf) {
    assert.equal(byId[id].textContent, '1.500 ms');
  }
});

test('update reddens the perf cells only past the slow-frame threshold', () => {
  const { doc, byId } = makeDoc();
  const view = new GlobalStatsView(doc);

  view.update(SLOW_FRAME_MS, null);
  assert.equal(byId['perf-stats'].className, 'perf-time');
  assert.equal(byId['perf-stats-mobile'].className, 'perf-time');

  view.update(SLOW_FRAME_MS + 0.001, null);
  assert.equal(byId['perf-stats'].className, 'perf-time slow');
  assert.equal(byId['perf-stats-mobile'].className, 'perf-time slow');
});

test('a steady frame rewrites neither the arena rows nor the perf class', () => {
  const { doc, byId } = makeDoc();
  const view = new GlobalStatsView(doc);
  view.update(1, metrics());

  const writes = [];
  for (const [row, ids] of Object.entries(STATS_CELL_IDS)) {
    for (const id of ids) {
      const el = byId[id];
      let text = el.textContent;
      Object.defineProperty(el, 'textContent', {
        configurable: true,
        get: () => text,
        set(value) { text = value; writes.push(`${row}:text`); },
      });
      let className = el.className;
      Object.defineProperty(el, 'className', {
        configurable: true,
        get: () => className,
        set(value) { className = value; writes.push(`${row}:class`); },
      });
    }
  }

  view.update(1, metrics());

  assert.deepEqual(writes.filter((write) => write !== 'perf:text'), []);

  const perfText = byId['perf-stats'].textContent;
  view.update(2, metrics());
  assert.notEqual(byId['perf-stats'].textContent, perfText);
  assert.equal(byId['perf-stats-mobile'].textContent, byId['perf-stats'].textContent);
  assert.deepEqual(writes.filter((write) => write !== 'perf:text'), []);
});

test('update lands each arena in its own row as usage|high-water|capacity KiB', () => {
  const { doc, byId } = makeDoc();
  new GlobalStatsView(doc).update(1, metrics());

  assert.equal(byId['stat-scratch-a'].textContent, '1.0|2.0|4');
  assert.equal(byId['stat-scratch-b'].textContent, '3.0|5.0|8');
  assert.equal(byId['stat-persistent'].textContent, '6.0|7.0|16');
  // The stack reports no usage, only its high-water mark and capacity.
  assert.equal(byId['stat-stack'].textContent, '9.0|32');
});

test('update mirrors every stats row into the mobile cells', () => {
  const { doc, byId } = makeDoc();
  new GlobalStatsView(doc).update(1, metrics());

  for (const row of Object.keys(STATS_CELL_IDS)) {
    assert.notEqual(byId[STATS_CELL_IDS[row][0]].textContent, '', row);
  }

  for (const [desktop, mobile] of Object.values(STATS_CELL_IDS)) {
    assert.equal(byId[mobile].textContent, byId[desktop].textContent);
  }
});

test('update marks arena rows unavailable when the effect reports none', () => {
  const { doc, byId } = makeDoc();
  const view = new GlobalStatsView(doc);
  view.update(1, metrics());
  view.update(2, null);

  assert.equal(byId['perf-stats'].textContent, '2.000 ms');
  for (const row of ['scratchA', 'scratchB', 'persist', 'stack'])
    for (const id of STATS_CELL_IDS[row])
      assert.equal(byId[id].textContent, 'Unavailable', id);
});

test('update omits the stack row when the metrics carry no stack', () => {
  const { doc, byId } = makeDoc();
  new GlobalStatsView(doc).update(1, metrics({ stack: undefined }));

  assert.equal(byId['stat-stack'].textContent, '');
  assert.equal(byId['stat-persistent'].textContent, '6.0|7.0|16');
});

test('update omits an arena row the metrics do not carry', () => {
  const { doc, byId } = makeDoc();
  const view = new GlobalStatsView(doc);
  view.update(1, metrics());

  assert.doesNotThrow(() => view.update(2, metrics({ scratch_arena_b: undefined })));
  assert.equal(byId['stat-scratch-b'].textContent, '3.0|5.0|8',
    'a partial metrics object blanked the last known arena usage');
  assert.equal(byId['stat-persistent'].textContent, '6.0|7.0|16');
});

test('a fully resolved panel is looked up once, not every frame', () => {
  const { doc, lookups } = makeDoc();
  const view = new GlobalStatsView(doc);

  view.update(1, null);
  const first = lookups.length;
  view.update(2, null);

  assert.equal(first, Object.values(STATS_CELL_IDS).flat().length, 'expected one lookup per desktop/mobile cell');
  assert.equal(lookups.length, first, 'the resolved panel was re-queried');
});

test('a partially mounted panel keeps re-querying and warns once', () => {
  const { doc, byId, lookups } = makeDoc(['stat-stack-m']);
  const view = new GlobalStatsView(doc);

  const messages = captureWarnings(() => { view.update(1, null); view.update(2, null); });

  assert.ok(lookups.length > Object.values(STATS_CELL_IDS).flat().length, 'gave up on a cell that had not mounted yet');
  assert.equal(messages.length, 1, 'the absent-cell warning repeats every frame');
  assert.match(messages[0], /stat-stack-m/);
  // The cells that did resolve still repaint while the missing one is awaited.
  assert.equal(byId['perf-stats'].textContent, '2.000 ms');
});

test('a cell that mounts later is picked up and latched', () => {
  const { doc, byId, lookups } = makeDoc(['stat-stack-m']);
  const view = new GlobalStatsView(doc);
  captureWarnings(() => view.update(1, null));

  byId['stat-stack-m'] = fakeElement('span');
  view.update(2, metrics());
  assert.equal(byId['stat-stack-m'].textContent, '9.0|32');

  const settled = lookups.length;
  view.update(3, metrics());
  assert.equal(lookups.length, settled, 'the now-complete panel was re-queried');
});

test('the view reads only the injected document', () => {
  const { doc, byId } = makeDoc();
  const restore = stashGlobals('document');
  installDocument({ getElementById: () => { throw new Error('global document read'); } });
  try {
    new GlobalStatsView(doc).update(1, null);
  } finally {
    restore();
  }

  assert.equal(byId['perf-stats'].textContent, '1.000 ms');
});


test('clear replaces every desktop and mobile metric and clears slow-frame styling', () => {
  const {doc, byId} = makeDoc();
  const view = new GlobalStatsView(doc);
  view.update(SLOW_FRAME_MS + 1, metrics());
  for (const ids of Object.values(STATS_CELL_IDS))
    for (const id of ids) assert.notEqual(byId[id].textContent, 'Unavailable', id);
  view.clear();
  for (const ids of Object.values(STATS_CELL_IDS))
    for (const id of ids) assert.equal(byId[id].textContent, 'Unavailable', id);
  for (const id of STATS_CELL_IDS.perf) assert.equal(byId[id].className, 'perf-time');
  view.update(1, metrics());
  for (const ids of Object.values(STATS_CELL_IDS))
    for (const id of ids) assert.notEqual(byId[id].textContent, 'Unavailable', id);
  for (const id of STATS_CELL_IDS.perf) assert.equal(byId[id].className, 'perf-time');
});

test('clear resolves a partially mounted panel and warns once without throwing', () => {
  const {doc, byId, lookups} = makeDoc(['stat-stack-m']);
  const view = new GlobalStatsView(doc);
  const warnings = captureWarnings(() => {view.clear(); view.clear();});
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /stat-stack-m/);
  assert.ok(lookups.length > Object.values(STATS_CELL_IDS).flat().length);
  for (const cell of Object.values(byId)) assert.equal(cell.textContent, 'Unavailable');
  byId['stat-stack-m'] = fakeElement('span');
  view.clear();
  assert.equal(byId['stat-stack-m'].textContent, 'Unavailable');
});
