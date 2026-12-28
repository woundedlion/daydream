/*
 * Exercises the shader workbench's pipeline controls in headless Chrome over
 * the same manifest server scripts/browser-smoke.mjs uses.
 *
 *   node scripts/workbench-probe.mjs [strip|documents|controls]
 */
import { boxOf, centre, checks, describeProbeFailure, dragBetween, isMain, runProbe } from './probe_harness.mjs';
import { decodeShaderStateHash } from '../src/workbench/shader/shader_deeplink.js';

const PAGE = 'tools/shader.html';
const VIEWPORT = { width: 1674, height: 543 };
const SHORT_POINTER_VIEWPORT = { ...VIEWPORT, height: 350 };
const SHORT_RAIL_VIEWPORT = { width: 1000, height: 560 };
const NARROW_VIEWPORTS = [{ width: 390, height: 844 }, { width: 768, height: 1024 }];
// Shorter than the anchored palette, so its vertical clamp has to engage.
const SHORT_HEIGHT = 170;
const TIMEOUT_MS = 90_000;
const SLIDER_FRACTION = 0.75;
// A fraction of a domain that lands on no round step grid.
const OFF_GRID_FRACTION = 0.3170159;
const VALUE_TOLERANCE = 1e-4;

/**
 * @param {{x: number, y: number, width: number, height: number}} a
 * @param {{x: number, y: number, width: number, height: number}} b
 */
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width
  && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * @param {import('puppeteer-core').Page} tab
 * @param {{width: number, height: number}} viewport
 */
export async function resizeViewport(tab, viewport) {
  const state = await tab.evaluateHandle(({ width, height }) => {
    const state = {
      resized: window.innerWidth === width && window.innerHeight === height,
      settling: false,
      settled: false,
      cleanup: () => window.removeEventListener('resize', resized),
    };
    const resized = () => { state.resized = true; };
    window.addEventListener('resize', resized);
    return state;
  }, viewport);
  try {
    await tab.setViewport(viewport);
    await tab.waitForFunction((state, { width, height }) => {
      if (!state.resized || window.innerWidth !== width || window.innerHeight !== height)
        return false;
      if (!state.settling) {
        state.settling = true;
        requestAnimationFrame(() => requestAnimationFrame(() => { state.settled = true; }));
      }
      return state.settled;
    }, { timeout: TIMEOUT_MS }, state, viewport);
  } finally {
    try { await tab.evaluate((state) => state.cleanup(), state); }
    finally { await state.dispose(); }
  }
}

/** @param {import('puppeteer-core').Page} tab */
async function exportedDocument(tab) {
  await tab.evaluate(() => {
    window.exported = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async (source) => { window.exported = source; } } });
  });
  await (await tab.waitForSelector('#shader-document-export')).click();
  await tab.waitForFunction(() => window.exported !== '');
  return JSON.parse(await tab.evaluate(() => window.exported));
}

/** @param {import('puppeteer-core').Page} tab */
export async function probeStrip(tab) {
  const { failures, check } = checks();

  check(await tab.$('#gui-container > .effect-gui') === null,
    'the local effect panel is absent');
  check(await tab.$('#gui-container > .global-gui') !== null,
    'global controls remain mounted');
  // Insertion stays in the strip; native HTML dragging is disabled.
  const regions = await tab.$$eval('.main-area > *',
    (nodes) => nodes.map((node) => node.id).join());
  const draggable = await tab.$('#chain-strip [draggable="true"]');
  check(regions === 'chain-strip,canvas-container,gui-container'
      && draggable === null,
  `the main area mounts ${regions} beside no stage library or draggable chip`);

  const initialStages = await tab.$$eval('.chain-chip', (nodes) => nodes.map(
    (node) => ({ expanded: String(node.classList.contains('chain-chip--expanded')),
      controls: getComputedStyle(node.querySelector('.chain-chip-params')).display,
      controlsHeight: node.querySelector('.chain-chip-params').getBoundingClientRect().height,
      controlsVisibility: getComputedStyle(
        node.querySelector('.chain-chip-params')).visibility })));
  check(initialStages.length > 0
      && initialStages.every((stage) => stage.expanded === 'false'
        && stage.controls === 'grid'
        && stage.controlsHeight === 0
        && stage.controlsVisibility === 'hidden'),
  `${initialStages.length} stage cards start as single collapsed header rows`);
  const closedHeaders = await tab.evaluate(() => {
    const rotate = document.querySelector('.chain-chip[data-label="rotate"]');
    const project = document.querySelector('.chain-chip[data-label="project"]');
    const projectHeader = project.querySelector('.chain-chip-header');
    const functionLabel = project.querySelector('.chain-chip-function-label');
    return {
      icons: [...rotate.querySelectorAll('.chain-chip-header button')]
        .map((button) => button.textContent),
      rotateChildren: [...rotate.querySelector('.chain-chip-header').children]
        .map((child) => child.className),
      projectChildren: [...projectHeader.children].map((child) => child.className),
      projectPrefix: functionLabel.firstChild.textContent,
      projectSelector: getComputedStyle(functionLabel).display,
    };
  });
  check(closedHeaders.icons.join('') === '◉×'
      && closedHeaders.rotateChildren.join(' ') === 'chain-chip-name '
        + 'chain-chip-bypass chain-chip-reset chain-chip-pin chain-chip-remove'
      && closedHeaders.projectChildren.join(' ') === 'chain-chip-function-label chain-chip-reset chain-chip-pin'
      && closedHeaders.projectPrefix === 'Projection: '
      && closedHeaders.projectSelector !== 'none',
  'closed domain and transition cards omit instance ids');
  const closedGeometry = await tab.evaluate(() => {
    const box = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height };
    };
    const band = document.querySelector('.chain-band[data-carrier="sphere"]');
    return {
      domain: box('.chain-chip[data-label="rotate"]'),
      transition: box('.chain-chip[data-label="project"]'),
      titleTop: band.querySelector('.chain-band-title').getBoundingClientRect().top - band.getBoundingClientRect().top,
    };
  });
  check(closedGeometry.transition.top >= closedGeometry.domain.bottom
      && Math.abs(closedGeometry.transition.left - closedGeometry.domain.left) < 2
      && Math.abs(closedGeometry.transition.right - closedGeometry.domain.right) < 2
      && closedGeometry.domain.height <= 32 && closedGeometry.transition.height <= 32,
  `closed domain/transition cards stack at ${Math.round(closedGeometry.domain.top)}`
    + `/${Math.round(closedGeometry.transition.top)}px and stand `
    + `${Math.round(closedGeometry.domain.height)}`
    + `/${Math.round(closedGeometry.transition.height)}px tall`);
  check(closedGeometry.titleTop >= 0,
    'domain titles begin inside the vertical clipping boundary');
  check(await tab.$('.chain-band[data-carrier="sphere"]') !== null
      && await tab.$('.chain-band[data-carrier="plane"]') !== null,
    'sphere and plane carriers render bands');
  check(await tab.$('.chain-band[data-carrier="color"]') !== null,
    'the Color carrier renders a separate container after Palette');

  const projectChip = '.chain-chip[data-label="project"]';
  const projectHeader = `${projectChip} .chain-chip-header`;
  const rotateChip = '.chain-chip[data-label="rotate"]';
  const rotateHeader = `${rotateChip} .chain-chip-header`;
  const clickHeader = async (selector) => {
    const header = await tab.waitForSelector(selector);
    await header.scrollIntoView();
    const box = await boxOf(tab, selector);
    await tab.mouse.click(box.x + 3, centre(box).y);
  };
  const closedCard = await boxOf(tab, projectChip);
  const closedHeader = await boxOf(tab, projectHeader);
  const closedBackground = await tab.$eval(projectChip,
    (node) => getComputedStyle(node).backgroundColor);
  await (await tab.waitForSelector(projectHeader)).hover();
  check(await tab.$eval(projectChip, (node) => !node.classList.contains('chain-chip--expanded')),
    'hover leaves a stage collapsed');
  await clickHeader(projectHeader);
  const openCard = await boxOf(tab, projectChip);
  const openHeader = await boxOf(tab, projectHeader);
  check(Math.abs(openCard.width - closedCard.width) < 1
      && Math.abs(openHeader.width - closedHeader.width) < 1
      && Math.abs(openHeader.height - closedHeader.height) < 1,
  `the header stays ${Math.round(openHeader.width)} x ${Math.round(openHeader.height)}px when open`);
  check(await tab.$eval(projectChip, (node) =>
    node.classList.contains('chain-chip--expanded')
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'true'
      && node.querySelector('.chain-chip-name') === null
      && getComputedStyle(node.querySelector('.chain-chip-function-label')).display !== 'none'),
  'clicking a transition header expands and pins its selector-only card');
  await tab.mouse.move(0, 0);
  check(await tab.$eval(projectChip, (node) => node.classList.contains('chain-chip--expanded')),
    'mouse leave preserves a clicked stage');
  await clickHeader(projectHeader);
  check(await tab.$eval(projectChip, (node) =>
    !node.classList.contains('chain-chip--expanded') && document.activeElement === node
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'false'),
  'a second header click collapses and unpins while its pointer and focus remain');

  await tab.$eval(rotateChip, (node) => node.focus());
  check(await tab.$eval(rotateChip, (node) => !node.classList.contains('chain-chip--expanded')),
    'keyboard focus leaves a tile collapsed');
  await tab.keyboard.press('Enter');
  check(await tab.$eval(rotateChip, (node) =>
    node.classList.contains('chain-chip--expanded')
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'true'
      && node.querySelector('.chain-chip-params').getBoundingClientRect().height > 0),
  'Enter expands and pins the focused tile');
  await tab.keyboard.press('Space');
  check(await tab.$eval(rotateChip, (node) =>
    !node.classList.contains('chain-chip--expanded') && document.activeElement === node
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'false'),
  'Space collapses and unpins without focus reopening the tile');

  await clickHeader(rotateHeader);
  const rotateReadout = `${rotateChip} .chain-param-value`;
  await (await tab.waitForSelector(rotateReadout)).click();
  check(await tab.$eval(rotateChip, (node) =>
    node.classList.contains('chain-chip--expanded')
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'true'
      && node.getAttribute('aria-current') === 'true'),
  'clicking an inline control preserves the tile pin and selection');
  await tab.mouse.move(0, 0);
  await tab.keyboard.press('Escape');
  check(await tab.$eval(rotateChip, (node) => node.classList.contains('chain-chip--expanded')),
    'pointer exit and Escape preserve a clicked tile');
  await tab.$eval(rotateChip, (node) => {
    const controls = node.querySelectorAll('input:not(:disabled), select:not(:disabled)');
    const last = controls[controls.length - 1];
    if (last instanceof HTMLElement) last.focus();
  });
  await tab.keyboard.press('Tab');
  check(await tab.$eval(rotateChip, (node) => node.classList.contains('chain-chip--expanded')),
    'Tab leaving a stage preserves its pin');

  const dragTrack = await boxOf(tab, `${rotateChip} input[type="range"]`);
  await tab.mouse.move(dragTrack.x + dragTrack.width / 2, centre(dragTrack).y);
  await tab.mouse.down();
  await tab.mouse.move(dragTrack.x + dragTrack.width / 2, 0);
  check(await tab.$eval(rotateChip, (node) => node.classList.contains('chain-chip--expanded')),
    'a slider drag keeps its controls visible after leaving the stage');
  await tab.mouse.up();
  check(await tab.$eval(rotateChip, (node) => node.classList.contains('chain-chip--expanded')),
    'releasing a slider outside preserves its clicked tile');

  const projectPin = `${projectChip} .chain-chip-pin`;
  const rotatePin = `${rotateChip} .chain-chip-pin`;
  await clickHeader(projectHeader);
  await tab.mouse.move(0, 0);
  check(await tab.$$eval('.chain-chip-pin[aria-pressed="true"]', (pins) =>
    pins.length === 2 && pins.every((pin) =>
      pin.getAttribute('title') === 'Unpin panel'
      && pin.closest('.chain-chip').classList.contains('chain-chip--expanded'))),
  'clicking multiple headers independently pins their panels');
  const pinnedBackground = await tab.$eval(projectChip, (node) => getComputedStyle(node).backgroundColor);
  check(pinnedBackground.startsWith('rgb(') && pinnedBackground !== closedBackground,
    'a pinned stage has a distinct opaque panel');
  await tab.$eval(rotatePin, (node) => node.focus());
  await tab.keyboard.press('Space');
  check(await tab.$eval(rotateChip, (node) =>
    !node.classList.contains('chain-chip--expanded')
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'false'),
  'keyboard unpin immediately collapses its tile');
  check(await tab.$eval(projectPin, (node) => node.getAttribute('aria-pressed') === 'true'),
    'unpinning one panel preserves the other pin');
  await tab.$eval(projectPin, (node) => node.focus());
  await tab.keyboard.press('Enter');
  check(await tab.$eval(projectChip, (node) =>
    !node.classList.contains('chain-chip--expanded')
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'false'),
  'Enter toggles the focused pin button and collapses its tile');

  const domainGeometry = () => tab.$eval('.chain-band[data-carrier="sphere"]', (node) => ({
    band: node.getBoundingClientRect().height,
    card: node.querySelector('.chain-chip').getBoundingClientRect().height,
  }));
  const collapsedDomain = await domainGeometry();
  await clickHeader(rotateHeader);
  const openDomain = await domainGeometry();
  check(openDomain.band > collapsedDomain.band
      && Math.abs((openDomain.card - collapsedDomain.card)
        - (openDomain.band - collapsedDomain.band)) < 1,
  `an open stage grows its enclosing domain to ${Math.round(openDomain.band)}px`);
  await clickHeader(rotateHeader);
  await tab.mouse.move(0, 0);

  const layout = await tab.evaluate(() => {
    const box = (node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top,
        bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const chipBoxes = [...document.querySelectorAll('.chain-chip')].map(box);
    const bandChips = [...document.querySelectorAll('.chain-band > .chain-chip--stage')];
    const sockets = document.querySelectorAll('.chain-strip > .chain-chip--socket');
    const contained = bandChips.length > 0
      && bandChips.length + sockets.length === chipBoxes.length
      && bandChips.every((chip) => {
        const child = chip.getBoundingClientRect();
        const parent = chip.parentElement.getBoundingClientRect();
        return child.left >= parent.left && child.right <= parent.right;
      });
    const separate = chipBoxes.every((chip, index) => chipBoxes.slice(index + 1)
      .every((other) => chip.right <= other.left || other.right <= chip.left
        || chip.bottom <= other.top || other.bottom <= chip.top));
    return {
      chipBoxes,
      contained,
      separate,
      strip: box(document.getElementById('chain-strip')),
      main: box(document.querySelector('.main-area')),
      footer: box(document.querySelector('.shader-footer')),
      presetRail: box(document.getElementById('shader-preset-rail')),
      preview: box(document.getElementById('canvas-container')),
      stripOpacity: getComputedStyle(document.getElementById('chain-strip')).opacity,
      textOpacities: [...document.querySelectorAll(
        '#chain-strip .chain-chip-function-label, #chain-strip .chain-param-name')]
        .filter((label) => !label.closest('.chain-param[data-deactivated="true"]'))
        .map((label) => {
          let opacity = 1;
          for (let ancestor = label; ancestor; ancestor = ancestor.parentElement)
            opacity *= Number(getComputedStyle(ancestor).opacity);
          return opacity;
        }),
      stripPosition: getComputedStyle(document.getElementById('chain-strip')).position,
    };
  });
  check(layout.contained && layout.separate,
    'stage cards stay inside their bands without overlapping');
  check(layout.strip.width <= 340 && layout.chipBoxes.every((box) => box.width <= layout.strip.width),
    'the chain panel stays compact on wide screens and contains its stage headers');
  check(layout.stripPosition === 'relative'
      && layout.strip.right <= layout.preview.left
      && Math.abs(layout.strip.height - layout.preview.height) < 1
      && Math.abs(layout.strip.top - layout.main.top) < 1
      && Number(layout.stripOpacity) === 1
      && layout.textOpacities.length > 0
      && layout.textOpacities.every((opacity) => opacity === 1),
  'the pipeline sits beside the preview with fully opaque active text');
  check(layout.presetRail.height > 0 && layout.presetRail.height <= VIEWPORT.height * 0.35 + 1
      && Math.abs(layout.preview.bottom - layout.main.bottom) < 1
      && layout.preview.bottom <= layout.presetRail.top
      && layout.presetRail.bottom <= layout.footer.top
      && Math.abs(layout.footer.bottom - VIEWPORT.height) < 1,
  `the preview fills ${Math.round(layout.preview.height)}px above the preset rail`);

  const scrollHits = await tab.$$eval('.chain-scroll-button', (nodes) => nodes.map((node) => {
    const rect = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(
      rect.x + rect.width / 2, rect.y + rect.height / 2));
  }));
  check(scrollHits.length === 2 && scrollHits.every((reached) => reached),
    'the floating panels leave both scroll buttons on top');
  const scrollIcons = await tab.$$eval('.chain-scroll-button', (nodes) => nodes.map((node) => {
    const button = node.getBoundingClientRect();
    const icon = node.querySelector('.chain-scroll-icon').getBoundingClientRect();
    return Math.abs((icon.top + icon.bottom) - (button.top + button.bottom)) < 1
      && Math.abs((icon.left + icon.right) - (button.left + button.right)) < 1;
  }));
  check(scrollIcons.length === 2 && scrollIcons.every(Boolean),
    'both scroll chevrons are centered horizontally and vertically in their buttons');

  // A `<input type=range>` re-snaps its value onto its step grid, and a fake DOM
  // does not: only a real browser shows whether an authored value survives being
  // written to the control it is edited through.
  const held = await tab.$$eval('.chain-param-control[type="range"]', (nodes, fraction) => nodes
    .filter((node) => node instanceof HTMLInputElement)
    .map((node) => {
      const minimum = Number(node.min);
      const probe = minimum + (Number(node.max) - minimum) * fraction;
      const authored = node.value;
      node.value = String(probe);
      const kept = Math.abs(Number(node.value) - probe) <= Math.abs(probe) * 1e-6;
      node.value = authored;
      const row = node.closest('.chain-param');
      return { kept, parameter: row instanceof HTMLElement ? row.dataset.parameter ?? '' : '' };
    }), OFF_GRID_FRACTION);
  const snapped = held.filter((entry) => !entry.kept).map((entry) => entry.parameter);
  check(held.length > 0 && snapped.length === 0,
    `${held.length} inline sliders hold an off-grid value unsnapped`
      + (snapped.length > 0 ? ` (${snapped.join(', ')} re-snapped)` : ''));

  // Constraint validation is the browser's, so only a real browser reports
  // whether the readouts are showing values their own control calls invalid.
  const readouts = await tab.$$eval('.chain-param-value', (nodes) => nodes
    .filter((node) => node instanceof HTMLInputElement)
    .map((node) => {
      const row = node.closest('.chain-param');
      return { valid: node.validity.valid, mismatch: node.validity.stepMismatch,
        parameter: row instanceof HTMLElement ? row.dataset.parameter ?? '' : '' };
    }));
  const invalid = readouts.filter((entry) => !entry.valid).map((entry) => entry.parameter);
  check(readouts.length > 0 && invalid.length === 0,
    `${readouts.length} inline readouts report their stored value valid`
      + (invalid.length > 0 ? ` (${invalid.join(', ')} do not)` : ''));

  const add = '.chain-band[data-carrier="plane"] .chain-band-add';
  await tab.mouse.move(0, 0);
  await tab.focus(add);
  await (await tab.waitForSelector(add)).click();
  await tab.waitForSelector('.chain-palette-entry');
  const choices = await tab.$$eval('.chain-palette-entry', (nodes) => nodes.map((node) => ({
    operator: node instanceof HTMLElement ? node.dataset.operator ?? '' : '',
    disabled: node.getAttribute('aria-disabled'),
  })));
  check(choices.length > 0 && choices.every((choice) => choice.disabled === null),
    `the + menu contains ${choices.length} valid choices and no disabled rows`);
  check(!choices.some((choice) => choice.operator === 'sphere.rotate.v2'),
    'the plane + menu omits an invalid sphere stage');
  await (await tab.waitForSelector(
    '.chain-palette-entry[data-operator="warp.wave-shear.v2"]')).click();
  const wave = '.chain-band[data-carrier="plane"] .chain-chip--stage[aria-label^="Wave Shear · "]';
  await tab.waitForSelector(wave);
  const landed = await tab.$eval(wave, (node) => ({
    title: node.querySelector('.chain-chip-name').textContent,
    current: node.getAttribute('aria-current'),
    expanded: String(node.classList.contains('chain-chip--expanded')),
  }));
  check(landed.title === 'Wave Shear', 'an inserted stage shows its operator');
  check(landed?.current === 'true' && landed?.expanded === 'true',
    'the inserted stage is selected with its controls open');

  // A palette that survives a press elsewhere outlives the chain it was opened
  // over; the fake DOM models neither the press nor the focus move.
  await tab.mouse.move(0, 0);
  await tab.focus(add);
  await (await tab.waitForSelector(add)).click();
  await tab.waitForSelector('.chain-palette-entry');
  check(await tab.$eval('.chain-palette .chain-palette-entry',
    (node) => node.getAttribute('aria-selected')) === 'true',
  'the opened palette marks its focused option selected');

  // A computed backgroundColor spells its alpha only when that alpha is below
  // one, so an rgb() is exactly a surface nothing reads through.
  const entrySelector = '.chain-palette .chain-palette-entry:nth-child(2)';
  const entryBox = await boxOf(tab, entrySelector);
  check(await tab.$eval(entrySelector,
    (node) => node.getAttribute('aria-selected')) !== 'true',
  'the hover probe starts on an unselected palette row');
  const painted = async () => tab.evaluate((entrySelector) => {
    const paint = (selector) => {
      const node = document.querySelector(selector);
      return node === null ? 'absent' : getComputedStyle(node).backgroundColor;
    };
    return {
      card: paint('.chain-chip--socket'),
      palette: paint('.chain-palette'),
      entry: paint(entrySelector),
    };
  }, entrySelector);
  const resting = await painted();
  await tab.mouse.move(centre(entryBox).x, centre(entryBox).y);
  const hovered = await painted();
  const surfaces = Object.entries({
    'transition card': resting.card,
    palette: resting.palette,
    'palette row': resting.entry,
    'hovered palette row': hovered.entry,
  });
  check(surfaces.every(([, color]) => color.startsWith('rgb(')),
    `the transition card and its palette paint opaque (${
      surfaces.map(([what, color]) => `${what} ${color}`).join(', ')})`);
  check(hovered.entry !== resting.entry,
    `hover raises the palette row from ${resting.entry} to ${hovered.entry}`);
  const anchorBox = await boxOf(tab, add);
  const paletteBox = await boxOf(tab, '.chain-palette');
  const palettePosition = await tab.$eval('.chain-palette',
    (node) => getComputedStyle(node).position);
  const expectedPaletteLeft = Math.max(8,
    Math.min(anchorBox.x, VIEWPORT.width - paletteBox.width - 8));
  const expectedPaletteTop = Math.max(8,
    Math.min(anchorBox.y + anchorBox.height + 4, VIEWPORT.height - paletteBox.height - 8));
  check(palettePosition === 'fixed'
      && Math.abs(paletteBox.x - expectedPaletteLeft) < 1
      && Math.abs(paletteBox.y - expectedPaletteTop) < 1,
  `the palette stays anchored within the viewport at ${Math.round(paletteBox.x)},`
    + `${Math.round(paletteBox.y)}px`);
  const elsewhere = await boxOf(tab,
    '.chain-band[data-carrier="sphere"] .chain-band-title');
  check(!overlaps(await boxOf(tab, '.chain-palette'), elsewhere),
    'the dismissal target sits clear of the open palette');
  await tab.mouse.click(centre(elsewhere).x, centre(elsewhere).y);
  check(await tab.$('.chain-palette') === null,
    'a press outside the palette dismisses it');

  const source = '.chain-chip-replace[aria-label="Source function"]';
  const sourceChoices = await tab.$eval(source, (node) => ({
    count: node.querySelectorAll('option').length,
    groups: [...node.querySelectorAll('optgroup')].map((group) => ({label: group.label,
      values: [...group.querySelectorAll('option')].map((option) => option.value)})),
  }));
  const planar = sourceChoices.groups.find((group) => group.label === 'Planar sources')?.values ?? [];
  const spherical = sourceChoices.groups.find((group) => group.label === 'Spherical sources')?.values ?? [];
  check(sourceChoices.groups.length === 2 && sourceChoices.count === planar.length + spherical.length
      && planar.includes('planar:grid') && planar.includes('planar:spiral')
      && planar.every((value) => value.startsWith('planar:'))
      && ['sample.spherical-noise.v1', 'sample.spherical-cells.v1', 'sample.spherical-tiling.v1']
        .every((operator) => spherical.includes(operator))
      && spherical.every((value) => value.startsWith('sample.spherical-')),
  `the Source function selector groups ${planar.length} planar and ${spherical.length} spherical sources`);
  const previousSource = await tab.$eval(source, (node) => node.value);
  await tab.select(source, 'planar:grid');
  const gridDocument = await exportedDocument(tab);
  check(previousSource !== 'planar:grid'
      && await tab.$eval(source, (node) => node.value) === 'planar:grid'
      && gridDocument.descriptor.chain.some((entry) => entry.operator === 'sample.grid.v4'),
  'changing the planar source selector updates the exported chain');

  const sphereBandBefore = await boxOf(tab, '.chain-band[data-carrier="sphere"]');
  await (await tab.waitForSelector(
    '.chain-band[data-carrier="sphere"] .chain-band-add')).click();
  await (await tab.waitForSelector(
    '.chain-palette-entry[data-operator="sphere.lens.twist.v2"]')).click();
  await tab.waitForFunction(() => document.querySelectorAll(
    '.chain-band[data-carrier="sphere"] .chain-chip').length === 2);
  const sphereBandAfter = await boxOf(tab, '.chain-band[data-carrier="sphere"]');
  check(sphereBandAfter.height > sphereBandBefore.height
      && Math.abs(sphereBandAfter.width - sphereBandBefore.width) < 1,
    `adding a stage grows its domain vertically (${Math.round(sphereBandBefore.height)}px → ${Math.round(sphereBandAfter.height)}px)`);
  await tab.$$eval('.chain-band[data-carrier="sphere"] .chain-chip--expanded .chain-chip-pin',
    (pins) => pins.forEach((pin) => pin.click()));
  const sphereOrder = () => tab.$$eval('.chain-band[data-carrier="sphere"] .chain-chip',
    (nodes) => nodes.map((node) => node.getAttribute('data-label')));
  const sphereLabels = await sphereOrder();
  const firstHeader = `.chain-chip[data-label="${sphereLabels[0]}"] .chain-chip-header`;
  const lastHeader = `.chain-chip[data-label="${sphereLabels.at(-1)}"] .chain-chip-header`;
  const selectedBeforeDrag = await tab.$eval('.chain-chip[aria-current="true"]',
    (node) => node.getAttribute('data-label')).catch(() => null);
  const pinState = () => tab.$$eval('.chain-chip-pin',
    (pins) => pins.map((pin) => `${pin.closest('.chain-chip').getAttribute('data-label')}:${pin.getAttribute('aria-pressed')}`)
      .sort().join());
  const pinsBeforeDrag = await pinState();
  await tab.$eval('.chain-strip-viewport', (node) => { node.scrollTop = 0; });
  const dragged = await boxOf(tab, firstHeader);
  const onto = await boxOf(tab, lastHeader);
  await tab.mouse.move(dragged.x + 12, centre(dragged).y);
  await tab.mouse.down();
  await tab.mouse.move(onto.x + 12, onto.y + onto.height - 1, { steps: 8 });
  check(await tab.$('.chain-drag-preview') !== null
      && await tab.$('.chain-chip--dragging') !== null
      && await tab.$('.chain-chip--drop-after') !== null,
  'dragging a header shows a moving preview and an insertion marker');
  await tab.mouse.up();
  const sphereAfter = await sphereOrder();
  check(sphereAfter.join() === [...sphereLabels].reverse().join(),
    `dragging a header reorders its stages (${sphereAfter.join(', ')})`);
  check(await tab.$('.chain-drag-preview, .chain-chip--dragging, .chain-chip--drop-after') === null,
    'dropping removes the preview and insertion marker');
  const selectedAfterDrag = await tab.$eval('.chain-chip[aria-current="true"]',
    (node) => node.getAttribute('data-label')).catch(() => null);
  check(await pinState() === pinsBeforeDrag && selectedAfterDrag === selectedBeforeDrag,
    'a completed drag preserves every pin and the selected stage');

  const upward = await boxOf(tab, firstHeader);
  const beforeFirst = await boxOf(tab, lastHeader);
  await tab.mouse.move(upward.x + 12, centre(upward).y);
  await tab.mouse.down();
  await tab.mouse.move(beforeFirst.x + 12, beforeFirst.y + 1, { steps: 8 });
  check(await tab.$('.chain-chip--drop-before') !== null,
    'dragging upward shows the insertion marker before its target');
  await tab.mouse.up();
  check((await sphereOrder()).join() === sphereLabels.join(),
    'dragging a header upward restores the original stage order');

  const cancelFrom = await boxOf(tab, firstHeader);
  await tab.mouse.move(cancelFrom.x + 12, centre(cancelFrom).y);
  await tab.mouse.down();
  await tab.mouse.move(cancelFrom.x + cancelFrom.width + 50, centre(cancelFrom).y, { steps: 8 });
  await tab.mouse.up();
  check((await sphereOrder()).join() === sphereLabels.join()
      && await pinState() === pinsBeforeDrag
      && await tab.$('.chain-drag-preview') === null,
  'releasing outside the carrier band cancels reordering without toggling a pin');
  await tab.focus('#shader-document-select');
  const escapeFrom = await boxOf(tab, firstHeader);
  const escapeTo = await boxOf(tab, lastHeader);
  await tab.mouse.move(escapeFrom.x + 12, centre(escapeFrom).y);
  await tab.mouse.down();
  await tab.mouse.move(escapeTo.x + 12, escapeTo.y + escapeTo.height - 1, {steps: 8});
  await tab.keyboard.press('Escape');
  await tab.mouse.up();
  check(await tab.$('.chain-drag-preview, .chain-chip--dragging') === null
      && (await sphereOrder()).join() === sphereLabels.join()
      && await pinState() === pinsBeforeDrag,
  'Escape cancels a header drag even when focus started outside the tile');
  await clickHeader(firstHeader);
  check(await tab.$eval(`.chain-chip[data-label="${sphereLabels[0]}"]`, (node) =>
    node.classList.contains('chain-chip--expanded')
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'true'),
  'an ordinary click on a draggable header still expands and pins its tile');
  await clickHeader(firstHeader);
  check(await tab.$eval(`.chain-chip[data-label="${sphereLabels[0]}"]`, (node) =>
    !node.classList.contains('chain-chip--expanded')
      && node.querySelector('.chain-chip-pin').getAttribute('aria-pressed') === 'false'),
  'clicking the draggable header again immediately collapses and unpins it');

  const touchSession = await tab.createCDPSession();
  await touchSession.send('Emulation.setTouchEmulationEnabled', {enabled: true});
  try {
    const touchFrom = await boxOf(tab, firstHeader);
    const touchTo = await boxOf(tab, lastHeader);
    const finger = await tab.touchscreen.touchStart(touchFrom.x + 12, centre(touchFrom).y);
    await finger.move(touchTo.x + 12, touchTo.y + touchTo.height - 1);
    await finger.end();
    check((await sphereOrder()).join() === [...sphereLabels].reverse().join()
        && await pinState() === pinsBeforeDrag,
    'a touch drag reorders stages without toggling their pins');
  } finally {
    await touchSession.send('Emulation.setTouchEmulationEnabled', {enabled: false});
    await touchSession.detach();
  }


  const track = '.chain-chip[data-label="rotate"]'
    + ' .chain-param[data-parameter="rotate.wander"] .chain-param-control';
  await (await tab.waitForSelector(
    '.chain-chip[data-label="rotate"] .chain-chip-pin')).click();
  const before = Number(await tab.$eval(track, (node) => node.value));
  const slider = await boxOf(tab, track);
  await tab.mouse.click(slider.x + slider.width * SLIDER_FRACTION, centre(slider).y);
  const shown = Number(await tab.$eval(track, (node) => node.value));
  const stored = (await exportedDocument(tab)).preset_bank.presets[0].values['rotate.wander'];
  check(shown !== before && Math.abs(stored - shown) < VALUE_TOLERANCE,
    `Export includes the inline control value (${stored})`);

  await (await tab.waitForSelector('.chain-chip[data-label="rotate"] .chain-chip-reset')).click();
  const resetValue = Number(await tab.$eval(track, (node) => node.value));
  check(resetValue === 0
      && (await exportedDocument(tab)).preset_bank.presets[0].values['rotate.wander'] === 0,
  'a card reset restores its default in the controls and exported document');
  await (await tab.waitForSelector('.chain-undo')).click();
  check(Math.abs(Number(await tab.$eval(track, (node) => node.value)) - shown) < VALUE_TOLERANCE,
    'one undo restores the value from before the card reset');

  // The step grid the readout gives up to stay valid comes back as arrow keys.
  const readout = '.chain-chip[data-label="rotate"]'
    + ' .chain-param[data-parameter="rotate.wander"] .chain-param-value';
  const readBefore = await tab.$eval(readout, (node) => {
    node.focus();
    return Number(node.value);
  });
  await tab.keyboard.press('ArrowUp');
  const readAfter = await tab.$eval(readout, (node) => Number(node.value));
  check(readAfter > readBefore && readAfter - readBefore < 0.01,
    `an arrow key nudges the readout ${readBefore} to ${readAfter}`);

  const animation = await tab.$eval('#shader-animation-toggle', (node) => ({
    disabled: node instanceof HTMLButtonElement ? node.disabled : true,
    text: node.textContent ?? '',
  }));
  check(!animation.disabled && animation.text === 'Pause Presets',
    `animation is running after preset/control writes (${animation.text})`);

  const panels = await boxOf(tab, '#gui-container');
  const toolbar = await boxOf(tab, '#shader-toolbar');
  check(!overlaps(panels, toolbar), 'global controls clear #shader-toolbar');

  await resizeViewport(tab, { width: 700, height: VIEWPORT.height });
  await tab.mouse.move(0, 0);
  await tab.focus(add);
  await (await tab.waitForSelector(add)).click();
  await tab.waitForSelector('.chain-palette-entry');
  const narrowAnchor = await boxOf(tab, add);
  const narrowPalette = await boxOf(tab, '.chain-palette');
  const narrowLeft = Math.max(8,
    Math.min(narrowAnchor.x, 700 - narrowPalette.width - 8));
  const narrowTop = Math.max(8, Math.min(narrowAnchor.y + narrowAnchor.height + 4,
    VIEWPORT.height - narrowPalette.height - 8));
  check(Math.abs(narrowPalette.x - narrowLeft) < 1
      && Math.abs(narrowPalette.y - narrowTop) < 1
      && narrowPalette.x >= 8 && narrowPalette.x + narrowPalette.width <= 692
      && narrowPalette.y >= 8
      && narrowPalette.y + narrowPalette.height <= VIEWPORT.height - 8 + 1,
  `the narrow palette ${JSON.stringify(narrowPalette)} stays clamped to `
    + `${narrowLeft},${narrowTop} from anchor ${JSON.stringify(narrowAnchor)}`);
  await tab.keyboard.press('Escape');

  await resizeViewport(tab, SHORT_POINTER_VIEWPORT);
  const view = await boxOf(tab, '#gui-container > .global-gui');
  const mainArea = await boxOf(tab, '.main-area');
  const scrolls = await tab.$eval('#gui-container > .global-gui > .lil-children', (node) => {
    node.scrollTop = node.scrollHeight;
    const moved = node.scrollTop > 0;
    node.scrollTop = 0;
    return moved && getComputedStyle(node).overflowY === 'auto';
  });
  check(view.y + view.height <= mainArea.y + mainArea.height + 1 && scrolls,
    'the View panel fits the short preview and scrolls to its remaining controls');
  const togglePresets = '.shader-panel-toggle[aria-controls="shader-preset-rail"]';
  await tab.click(togglePresets);
  check(await tab.$eval('#shader-preset-rail', (node) => node.hidden && !node.getClientRects().length),
    'the Presets toggle frees the rail space on a short screen');
  await tab.mouse.move(0, 0);
  await tab.$eval(add, (node) => {
    node.scrollIntoView({block: 'end'});
    node.focus();
  });
  await (await tab.waitForSelector(add)).click();
  await tab.waitForSelector('.chain-palette-entry');
  const liftedAnchor = await boxOf(tab, add);
  const liftedPalette = await boxOf(tab, '.chain-palette');
  check(liftedPalette.y < liftedAnchor.y + liftedAnchor.height
      && liftedPalette.y >= 8
      && liftedPalette.y + liftedPalette.height <= SHORT_POINTER_VIEWPORT.height - 8 + 1,
  `the palette ${JSON.stringify(liftedPalette)} lifts above its anchor ${JSON.stringify(liftedAnchor)} inside a short sidebar`);
  await tab.keyboard.press('Escape');

  await tab.click(togglePresets);
  await resizeViewport(tab, { width: VIEWPORT.width, height: SHORT_HEIGHT });
  await tab.$eval(add, (node) => node.focus());
  await tab.keyboard.press('Enter');
  await tab.waitForSelector('.chain-palette-entry');
  const shortAnchor = await boxOf(tab, add);
  const shortPalette = await boxOf(tab, '.chain-palette');
  const capped = await tab.$eval('.chain-palette', (node) => ({
    overflow: getComputedStyle(node).overflowY,
    scrollable: node.scrollHeight > node.clientHeight,
    scrollbarCenter: (node.offsetWidth + node.clientWidth) / 2,
  }));
  check(shortPalette.y + shortPalette.height <= SHORT_HEIGHT - 8 + 1
      && shortPalette.y >= 8
      && shortPalette.y < shortAnchor.y + shortAnchor.height,
  `the palette is lifted to ${Math.round(shortPalette.y)}px and ends `
    + `${Math.round(SHORT_HEIGHT - shortPalette.y - shortPalette.height)}px `
    + 'above a short viewport');
  check(capped.overflow === 'auto' && capped.scrollable,
    'the capped palette scrolls to its remaining entries');
  const x = shortPalette.x + capped.scrollbarCenter;
  await dragBetween(tab, { x, y: shortPalette.y + shortPalette.height / 4 },
    { x, y: shortPalette.y + shortPalette.height / 2 });
  check(await tab.evaluate(() => {
    const palette = document.querySelector('.chain-palette');
    return palette?.scrollTop > 0 && palette.contains(document.activeElement);
  }), 'dragging the scrollbar scrolls the palette and keeps focus inside it');
  await tab.keyboard.press('Escape');
  await resizeViewport(tab, VIEWPORT);
  return failures;
}

/**
 * Keyboard edits cross rebuilt DOM nodes while keeping the selected instance.
 * @param {import('puppeteer-core').Page} tab
 * @returns {Promise<string[]>} The failed checks.
 */
export async function probeStripHistory(tab) {
  const { failures, check } = checks();
  await tab.select('#shader-document-select', 'kaleidoscope-hex-bright');
  await tab.waitForSelector('.chain-chip[data-label="camera"]');
  await tab.waitForSelector('.chain-chip[data-label="lens"]');
  const labels = () => tab.$$eval('.chain-chip', nodes => nodes.map(node => node.dataset.label));
  const before = await labels();
  const first = before[0];
  const second = before[1];
  await tab.$eval('.chain-chip', node => node.focus());
  await tab.keyboard.down('Alt');
  await tab.keyboard.press('ArrowRight');
  await tab.keyboard.up('Alt');
  await tab.waitForFunction((label) => document.querySelector('.chain-chip')?.dataset.label === label, {}, second);
  const reordered = await labels();
  check(reordered[0] === second && reordered[1] === first,
    'Alt+Arrow commits a same-band reorder through the live DOM');
  check(await tab.evaluate(label => document.activeElement?.dataset.label === label, first),
    'reorder restores focus to the moved instance after rebuilding');

  await tab.keyboard.press('Delete');
  check(await tab.waitForFunction((label) => ![...document.querySelectorAll('.chain-chip')]
    .some((node) => node.dataset.label === label), {}, first).then(() => true, () => false), 'Delete removes the focused instance');
  check(await tab.evaluate(() => document.activeElement?.classList.contains('chain-chip')),
    'removal leaves focus on a surviving chip');
  await tab.keyboard.down('Control');
  await tab.keyboard.press('z');
  await tab.keyboard.up('Control');
  check(await tab.waitForFunction((wanted) => JSON.stringify([...document.querySelectorAll('.chain-chip')]
    .map((node) => node.dataset.label)) === wanted, {}, JSON.stringify(reordered))
    .then(() => true, () => false),
    'the history shortcut bubbles from the replacement chip and restores the removed instance');
  await tab.keyboard.down('Control');
  await tab.keyboard.press('z');
  await tab.keyboard.up('Control');
  check(await tab.waitForFunction((wanted) => JSON.stringify([...document.querySelectorAll('.chain-chip')]
    .map((node) => node.dataset.label)) === wanted, {}, JSON.stringify(before))
    .then(() => true, () => false),
    'a second undo restores the original order');
  check(await tab.$$eval('.chain-chip[tabindex="0"]', nodes => nodes.length === 1),
    'the rebuilt strip retains one roving tab stop');

  const crossing = '.chain-chip[data-label="project"]';
  await tab.$eval(crossing, node => node.focus());
  await tab.keyboard.press('Delete');
  await tab.waitForSelector('.chain-palette');
  check(await tab.evaluate(() => Boolean(document.activeElement?.closest('.chain-palette'))),
    'a crossing replacement palette receives keyboard focus');
  await tab.keyboard.press('Escape');
  check(await tab.$('.chain-palette') === null
    && await tab.evaluate(() => document.activeElement?.dataset.label === 'project'),
  'Escape removes the palette and restores its anchor focus');
  check(JSON.stringify(await labels()) === JSON.stringify(before),
    'dismissing a replacement palette leaves the chain intact');
  return failures;
}

const PARITY_EFFECT = 'alien-core';
const PARITY_TITLE = 'Alien Core';

/** @param {import('puppeteer-core').Page} tab */
async function switchToInterpreter(tab) {
  const toggle = await tab.waitForSelector('#shader-parity-toggle:enabled[aria-pressed="true"]');
  await toggle.click();
  await tab.waitForFunction(() => document.getElementById('shader-document-status')
    ?.textContent.endsWith('interpreter'));
}

/**
 * Switches a promoted document to the interpreter and back to its compiled build. The
 * swap re-applies writable authored values through the effect's registered
 * controls, skipping baked constants and derived bindings. An unmatched
 * remaining id refuses the preset and the status reports the error.
 * @param {import('puppeteer-core').Page} tab
 * @returns {Promise<string[]>} The failed checks.
 */
export async function probeParity(tab) {
  const { failures, check } = checks();

  await tab.select('#shader-document-select', 'ash-cloud');
  await tab.waitForFunction(() => document.getElementById('shader-document-status')?.textContent?.startsWith('Ash Cloud'));
  check(await tab.$eval('#shader-parity-toggle', (node) => !node.disabled)
    && await tab.$('.chain-band[data-carrier="color"] .chain-chip') !== null,
  'the promoted Ash Cloud document previews its modulation stages and arms compiled parity');
  await tab.select('#shader-document-select', PARITY_EFFECT);
  await tab.waitForFunction((title) => document
    .getElementById('shader-document-status')?.textContent?.startsWith(title),
  {}, PARITY_TITLE);
  const loaded = await tab.$eval('#shader-parity-toggle', (node) => ({
    armed: node instanceof HTMLButtonElement && !node.disabled,
    status: document.getElementById('shader-document-status')?.dataset.status,
  }));
  check(loaded.armed && loaded.status === 'ok',
    `the parity toggle arms on the loaded ${PARITY_EFFECT} document`);

  await switchToInterpreter(tab);
  await (await tab.waitForSelector('#shader-parity-toggle')).click();
  await tab.waitForFunction(() => document.getElementById('shader-document-status')
    ?.textContent.endsWith('compiled build'));
  const applied = await tab.$eval('#shader-document-status', (node) => ({
    text: node.textContent ?? '',
    status: node instanceof HTMLElement ? node.dataset.status : 'error',
  }));
  check(applied.status === 'ok' && applied.text.endsWith('compiled build'),
    `the compiled build takes every authored value (${applied.text})`);
  return failures;
}

/** @param {import('puppeteer-core').Page} tab */
export async function probeDocumentActions(tab) {
  const { failures, check } = checks();
  const chip = '.chain-chip[data-label="rotate"]';
  const toggle = `${chip} .chain-chip-bypass`;
  await tab.click(toggle);
  check(await tab.waitForFunction((selector) => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true', {}, toggle)
    .then(() => true, () => false),
    'the bypass button bypasses the stage');
  await tab.focus(chip);
  await tab.keyboard.press('Enter');
  await tab.keyboard.press('b');
  check(await tab.waitForFunction((selector) => document.querySelector(selector)?.getAttribute('aria-pressed') === 'false', {}, toggle)
    .then(() => true, () => false),
    'the b shortcut restores the stage');
  check(await tab.$('.chain-chip-rename') === null, 'stage controls omit the instance name editor');
  const topology = await tab.$eval('select.chain-param-control', (node) => ({
    id: node.closest('.chain-param').dataset.parameter,
    original: node.value,
    value: [...node.options].find((option) => option.value !== node.value).value,
  }));
  const control = `[data-parameter="${topology.id}"] select`;
  await tab.select(control, topology.value);
  await tab.click('.chain-undo');
  check(await tab.$eval(control, (node) => node.value) === topology.original, 'undo restores the original topology');
  await tab.click('.chain-redo');
  check(await tab.$eval(control, (node) => node.value) === topology.value, 'redo restores the edited topology');
  const exported = await exportedDocument(tab);
  check(exported.descriptor.chain[0].label === 'rotate', 'export preserves the stage identifier');
  check(exported.preset_bank.presets[0].values[topology.id] === topology.value,
    'a topology select edit reaches the exported preset');
  check(await tab.$eval('#shader-document-status', (node) => node.textContent)
    === 'Copied the shader document to the clipboard.', 'Export announces the clipboard copy');
  await tab.evaluate(() => {
    window.copiedDigest = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async (text) => { window.copiedDigest = text; } } });
  });
  await tab.click('#shader-document-digest');
  check(await tab.waitForFunction(() => /^[a-f0-9]{64}$/.test(window.copiedDigest))
    .then(() => true, () => false),
    'the digest button copies the full descriptor digest');
  await tab.click('#shader-animation-toggle');
  const linked = await (await tab.waitForFunction(async () => {
    const { decodeShaderStateHash } = await import('../src/workbench/shader/shader_deeplink.js');
    const state = await decodeShaderStateHash(location.hash);
    return state?.paused && state;
  })).jsonValue();
  check(linked.document.preset_bank.presets[0].values[topology.id] === topology.value && linked.bypassed.length === 0,
    'the live location hash preserves the edited chain and bypass state');
  const pausedHash = await tab.evaluate(() => location.hash);
  await tab.click('#shader-document-clear');
  await tab.waitForFunction((hash) => location.hash !== hash, {}, pausedHash);
  check(await tab.$eval(control, (node) => node.value) === topology.original,
    'Clear All restores the default topology');
  check(await tab.$eval('#shader-preset-select', (node) => node.value) === 'catalog-defaults',
    'Clear All restores Catalog Defaults');
  check(await tab.$eval('#shader-animation-toggle', (node) => node.getAttribute('aria-pressed')) === 'false',
    'Clear All resumes preset animations');
  check(await tab.$eval('.chain-undo', (node) => node.disabled), 'Clear All resets chain history');
  const reset = await tab.evaluate(async () => {
    const { decodeShaderStateHash } = await import('../src/workbench/shader/shader_deeplink.js');
    return decodeShaderStateHash(location.hash);
  });
  check(reset.document.descriptor.chain[0].label === 'rotate' && !reset.paused,
    'Clear All writes the default chain to the share link');
  return failures;
}

/** @param {import('puppeteer-core').Page} tab */
export async function probeSnapshotImport(tab) {
  const { failures, check } = checks();
  await tab.waitForFunction(() => location.hash.startsWith('#shader='));
  const snapshot = await tab.evaluate(async () => {
    const {decodeShaderStateHash} = await import('../src/workbench/shader/shader_deeplink.js');
    return (await decodeShaderStateHash(location.hash)).chainSnapshot;
  });
  const url = new URL(tab.url());
  url.hash = '';
  url.search = new URLSearchParams({effect: 'ShaderChain',
    'fx.__chainSnapshot': JSON.stringify(snapshot)}).toString();
  await tab.goto(url.href, {timeout: TIMEOUT_MS});
  await tab.waitForFunction(() => !document.getElementById('loading-overlay'));
  await tab.waitForFunction(() => location.hash.startsWith('#shader='));
  const imported = await tab.evaluate(async () => {
    const {decodeShaderStateHash} = await import('../src/workbench/shader/shader_deeplink.js');
    return decodeShaderStateHash(location.hash);
  });
  check(JSON.stringify(imported.chainSnapshot) === JSON.stringify(snapshot),
    'query snapshot import restores the complete typed state');
  await tab.reload({timeout: TIMEOUT_MS});
  await tab.waitForFunction(() => !document.getElementById('loading-overlay'));
  const restored = await tab.evaluate(async () => {
    const {decodeShaderStateHash} = await import('../src/workbench/shader/shader_deeplink.js');
    return decodeShaderStateHash(location.hash);
  });
  // The link is rewritten after load, when runtime and palette state may have advanced.
  const authored = ({chainSnapshot}) => JSON.stringify({...chainSnapshot, runtime: undefined, paletteBank: undefined});
  check(authored(restored) === authored(imported),
    'reloading the snapshot link preserves its authored state');
  url.search = new URLSearchParams({effect: 'ShaderChain',
    'fx.__chainSnapshot': JSON.stringify({...snapshot, schemaVersion: 0})}).toString();
  await tab.goto(url.href, {timeout: TIMEOUT_MS});
  await tab.waitForFunction(() => !document.getElementById('loading-overlay'));
  await tab.waitForFunction(() => document.getElementById('shader-document-status')
    ?.textContent.includes('could not be restored'));
  const refusal = await tab.evaluate(() => ({search: location.search, hash: location.hash,
    notice: document.getElementById('shader-document-status').textContent}));
  check(refusal.search === url.search && refusal.hash === '',
    'a refused chain snapshot retains its original URL');
  check(refusal.notice.includes('could not be restored'),
    'a refused chain snapshot shows an explicit restore notice');
  return failures;
}

/** @param {import('puppeteer-core').Page} tab @param {() => void} [releaseCatalog] @param {Promise<boolean>} [heldCatalog] */
export async function probeStartupPersistence(tab, releaseCatalog = () => {}, heldCatalog = Promise.resolve(true)) {
  const {failures, check} = checks();
  let timeout;
  try {
    const held = await Promise.race([heldCatalog, new Promise((resolve) => {
      timeout = setTimeout(() => resolve(false), TIMEOUT_MS);
    })]);
    clearTimeout(timeout);
    check(held, 'slow startup intercepted and held the catalog request');
    if (!held) return failures;
    await new Promise((resolve) => setTimeout(resolve, 600));
    check(await tab.evaluate(() => !new URLSearchParams(location.search).has('fx.__chainSnapshot')),
      'slow workbench startup keeps factory defaults out of the original URL');
  } finally {
    releaseCatalog();
  }
  await tab.waitForFunction(() => !document.getElementById('loading-overlay'));
  await tab.waitForSelector('.chain-chip[data-label="rotate"]');
  check(await tab.$eval('#shader-document-status', (node) => node.textContent.includes('Scratch Chain')),
    'slow workbench startup opens the scratch document');
  return failures;
}

/** @param {import('puppeteer-core').Page} tab */
async function openGridSpaceInterpreter(tab) {
  await tab.select('#shader-document-select', 'grid-space');
  await tab.waitForFunction(() => document.getElementById('shader-document-status')
    ?.textContent.startsWith('Grid Space'));
  await switchToInterpreter(tab);
}

/** @param {import('puppeteer-core').Page} tab @returns {Promise<string[]>} */
export async function probeColorCard(tab) {
  const { failures, check } = checks();
  await openGridSpaceInterpreter(tab);
  const color = '.chain-chip[data-label="modulation"]';
  await tab.$eval(`${color} .chain-chip-pin`, (node) => node.click());
  const row = (field) => `${color} [data-parameter="modulation.${field}"]`;
  const visible = (field) => tab.$eval(row(field), (node) => !node.hidden);
  check(await visible('pattern-scale') && !await visible('interference-frequency'),
    'Grid Space exposes modulation noise controls and hides unused sources');
  await tab.select(`${row('modulation-source')} select`, 'sphere-interference');
  check(await tab.$eval(`${row('modulation-source')} select`, (node) => node.value)
      === 'sphere-interference' && await visible('interference-frequency')
      && !await visible('pattern-scale'),
    'interference selection stays selected and reveals its own controls');
  check(await tab.$eval(`${row('modulation-evaluation')} select`, (node) => node.value)
      === 'baked-cube',
    'interference within the baked band keeps baked sampling');
  await tab.select(`${row('modulation-evaluation')} select`, 'direct');
  for (const [field, value] of [['interference-frequency', '3'], ['interference-speed', '0.01']]) {
    await tab.$eval(`${row(field)} .chain-param-value`, (node, value) => {
      node.value = value;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  }
  await tab.waitForFunction(() => location.hash.startsWith('#shader='));
  let recipe;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const state = await decodeShaderStateHash(await tab.evaluate(() => location.hash));
    recipe = state?.chainSnapshot?.modulation.find((entry) => entry.instance === 'modulation')?.recipe;
    if (recipe?.interference.speed === Math.fround(0.01)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  check(recipe?.source === 2 && recipe.evaluation === 0
      && recipe.interference.frequency === 3
      && recipe.interference.speed === Math.fround(0.01),
    'the live engine snapshot and share link contain the edited interference recipe');
  check(await tab.$eval('#shader-document-status', (node) => node.dataset.status) === 'ok',
    'interference edits produce no shader link error');
  await tab.reload();
  await tab.waitForSelector(`${row('modulation-source')} select`);
  check(await tab.$eval(`${row('modulation-source')} select`, (node) => node.value)
      === 'sphere-interference'
      && await tab.$eval(`${row('interference-frequency')} .chain-param-value`, (node) => Number(node.value)) === 3,
    'reloading the share link restores interference and its edited frequency');
  return failures;
}

/** @param {import('puppeteer-core').Page} tab @returns {Promise<string[]>} */
export async function probeNoiseScaleDrag(tab) {
  const { failures, check } = checks();
  await openGridSpaceInterpreter(tab);
  await tab.$eval('.chain-chip[data-label="modulation"] .chain-chip-pin', (node) => node.click());
  const selector = '[data-parameter="modulation.pattern-scale"] input[type="range"]';
  await tab.$eval(selector, (node) => node.scrollIntoView({ block: 'center' }));
  const start = await tab.$eval(selector, (node) => {
    node.dataset.dragProbe = 'noise-scale';
    const box = node.getBoundingClientRect();
    return { x: box.left, y: box.top + box.height / 2, width: box.width,
      fraction: (Number(node.value) - Number(node.min)) / (Number(node.max) - Number(node.min)),
      scroll: document.querySelector('.chain-strip-viewport').scrollTop };
  });
  await tab.mouse.move(start.x + 8 + start.fraction * (start.width - 16), start.y);
  await tab.mouse.down();
  await tab.mouse.move(start.x + start.width * 0.9, start.y, { steps: 15 });
  await tab.mouse.up();
  const edited = await tab.$eval(selector, (node) => ({
    retained: node.dataset.dragProbe === 'noise-scale', position: Number(node.value),
    value: 2 ** Number(node.value),
    scroll: document.querySelector('.chain-strip-viewport').scrollTop,
    status: document.getElementById('shader-document-status').dataset.status,
  }));
  check(edited.retained && Math.abs(edited.scroll - start.scroll) < 1,
    'dragging Noise scale keeps the slider mounted and the column at the same scroll position');
  const displayed = await tab.$eval(
    '[data-parameter="modulation.pattern-scale"] .chain-param-value', (node) => Number(node.value));
  check(edited.value > 3 && edited.value <= 8 && edited.status === 'ok',
    `the Noise scale drag changes the value within the baked sampling limit`
      + ` (position ${edited.position}, scale ${edited.value}, displayed ${displayed}, status ${edited.status})`);
  const parameter = (field) => `[data-parameter="modulation.${field}"]`;
  await tab.select(`${parameter('pattern-noise-variant')} select`, 'octave-contour');
  await tab.select(`${parameter('pattern-noise-basis')} select`, 'fbm3');
  for (const [field, value] of [['pattern-contrast', '2'], ['modulation-amount', '2']]) {
    await tab.$eval(`${parameter(field)} .chain-param-value`, (node, value) => {
      node.value = value;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  }
  await tab.select(`${parameter('modulation-mechanic')} select`, 'positive-lightness-lift');
  check(await tab.$eval(`${parameter('modulation-mechanic')} select`, (node) => node.value)
      === 'positive-lightness-lift'
      && await tab.$eval(`${parameter('pattern-noise-basis')} select`, (node) => node.value) === 'fbm3'
      && await tab.$eval(`${parameter('pattern-contrast')} .chain-param-value`, (node) => Number(node.value)) === 2,
    'lightness lift preserves the layered noise basis and contrast');
  let recipe;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const state = await decodeShaderStateHash(await tab.evaluate(() => location.hash));
    recipe = state?.chainSnapshot?.modulation.find((entry) => entry.instance === 'modulation')?.recipe;
    if (recipe?.mechanic.kind === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  check(recipe?.mechanic.kind === 1 && recipe.mechanic.amount === 1
      && recipe.noise.variant === 1 && recipe.noise.basis === 1 && recipe.noise.contrast === 2
      && await tab.$eval('#shader-document-status', (node) => node.dataset.status) === 'ok',
    'the live engine and share link admit layered noise with lightness lift');
  return failures;
}

/**
 * Tab out of an edited readout reaches the next control when the edit rebuilds
 * the strip for the interpreter.
 * @param {import('puppeteer-core').Page} tab
 * @returns {Promise<string[]>} The failed checks.
 */
export async function probeReadoutTab(tab) {
  const { failures, check } = checks();
  await tab.select('#shader-document-select', 'ash-cloud');
  await tab.waitForFunction(() => /^Ash Cloud.*compiled build$/
    .test(document.getElementById('shader-document-status')?.textContent ?? ''));
  const readout = '.chain-param-value[aria-label="Burst Rate value"]';
  await tab.$eval(readout, (node) => node.closest('.chain-chip').querySelector('.chain-chip-pin').click());
  await tab.click(readout, { count: 3 });
  const edited = await tab.$eval(readout, (node) => {
    window.editedReadout = node;
    return String((Number(node.min) + Number(node.value)) / 2);
  });
  await tab.keyboard.type(edited);
  await tab.keyboard.press('Tab');
  const landed = await tab.evaluate((selector) => ({
    rebuilt: !window.editedReadout.isConnected,
    value: Number(document.querySelector(selector).value),
    focused: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName,
  }), readout);
  check(landed.rebuilt && Math.abs(landed.value - Number(edited)) <= VALUE_TOLERANCE,
    `the committed readout rebuilds the strip at ${landed.value}`);
  check(landed.focused === 'Decay', `Tab after the edit focuses ${landed.focused}`);
  return failures;
}

/** @param {import('puppeteer-core').Page} tab @returns {Promise<string[]>} */
export async function probePaletteAndModulations(tab) {
  const { failures, check } = checks();
  const row = (label, field) => `[data-parameter="${label}.${field}"]`;
  await tab.$eval('.chain-chip[data-label="colorize"] .chain-chip-pin', (node) => node.click());
  for (const [family, shown, hidden] of [
    ['generated', 'palette-harmony', 'palette-name'],
    ['procedural', 'palette-name', 'palette-harmony'],
    ['gradient', 'gradient-start-r', 'palette-name'],
    ['mutating', 'palette-name-b', 'gradient-start-r'],
    ['cycling-generated', 'palette-mode', 'palette-harmony'],
  ]) {
    await tab.select('.chain-chip[data-label="colorize"] .chain-palette-type', family);
    const visible = await tab.$eval(row('colorize', shown), (node) => !node.hidden);
    const absent = await tab.$eval(row('colorize', hidden), (node) => node.hidden);
    check(visible && absent && await tab.$eval('#shader-document-status', (node) => node.dataset.status) === 'ok',
      `${family} reveals its own palette controls and reaches the live engine`);
  }
  check(await tab.$$eval(`${row('colorize', 'palette-harmony')} option`, (nodes) => nodes.length) === 8
    && await tab.$$eval(`${row('colorize', 'palette-name')} option`, (nodes) => nodes.length) === 27,
  'the Palette card exposes every harmony and named palette');
  const stack = '.chain-band[data-carrier="color"]';
  const layer = (label) => `${stack} .chain-chip[data-label="${label}"]`;
  const add = async () => {
    await tab.$eval(`${stack} .chain-band-add`, (node) => node.click());
    const label = await tab.$$eval(`${stack} .chain-chip`, (nodes) => nodes.at(-1).dataset.label);
    await tab.$eval(`${layer(label)} .chain-chip-header`, (node) => node.click());
    return label;
  };
  const first = await add();
  const second = await add();
  const hue = await add();
  await tab.select(`${row(hue, 'modulation-source')} select`, 'displacement');
  for (const [label, amount] of [[first, '0.3'], [second, '0.6']]) {
    await tab.$eval(`${row(label, 'modulation-amount')} .chain-param-value`, (node, amount) => {
      node.value = amount;
      node.dispatchEvent(new Event('change', {bubbles: true}));
    }, amount);
  }
  await tab.$eval(layer(second), (node) => node.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'ArrowUp', altKey: true, bubbles: true})));
  check((await tab.$$eval(`${stack} .chain-chip`, (nodes) => nodes.map((node) => node.dataset.label))).join()
    === [second, first, hue].join(), 'independent modulation stages reorder inside the Color container');
  await tab.$eval(`${layer(first)} .chain-modulation-enabled`, (node) => {
    node.click();
  });
  const document = await exportedDocument(tab);
  const shared = await (await tab.waitForFunction(async (label) => {
    const {decodeShaderStateHash} = await import('../src/workbench/shader/shader_deeplink.js');
    const state = await decodeShaderStateHash(location.hash);
    const recipe = state?.chainSnapshot?.modulation.find((entry) => entry.instance === label)?.recipe;
    return recipe?.enabled === false && state;
  }, {timeout: TIMEOUT_MS}, first)).jsonValue();
  const recipe = shared.chainSnapshot.modulation.find((entry) => entry.instance === first)?.recipe;
  const editorOrder = await tab.$$eval(`${stack} .chain-chip`, (nodes) => nodes.map((node) => node.dataset.label));
  check(editorOrder.join() === [second, first, hue].join()
    && shared.document.descriptor.chain.slice(-3).map((entry) => entry.label).join() === [second, first, hue].join()
    && Math.abs((recipe?.mechanic.amount ?? 0) - 0.3) <= VALUE_TOLERANCE,
  'the disabled layer retains its authored order and settings in the editor and share link');
  check(document.descriptor.chain.slice(-2).map((entry) => entry.label).join() === [second, hue].join()
    && document.descriptor.chain.every((entry) => entry.label !== first),
  'Export omits the disabled modulation and keeps the enabled layers in order');
  await tab.$eval(`${layer(hue)} .chain-chip-remove`, (node) => node.click());
  check(await tab.$(layer(hue)) === null && await tab.$('.chain-chip[data-label="colorize"]') !== null,
    'removing a modulation preserves the permanent Palette card');
  return failures;
}

/** @param {import('puppeteer-core').Page} tab @returns {Promise<string[]>} */
export async function probeColorStageDrag(tab) {
  const { failures, check } = checks();
  const band = '.chain-band[data-carrier="color"]';
  for (let index = 0; index < 2; index += 1) {
    await tab.$eval(`${band} .chain-band-add`, (node) => node.click());
    await tab.$eval(`${band} .chain-chip:last-of-type .chain-chip-pin`, (node) => node.click());
  }
  const labels = () => tab.$$eval(`${band} .chain-chip`, (nodes) => nodes.map((node) => node.dataset.label));
  const before = await labels();
  const stage = `${band} .chain-chip[data-label="${before[0]}"]`;
  const title = `${stage} .chain-chip-name`;
  await (await tab.waitForSelector(title)).click();
  check(await tab.$eval(stage, (node) => node.classList.contains('chain-chip--expanded')),
    'clicking a Color stage opens its own parameter panel');
  await (await tab.waitForSelector(title)).click();
  check(await tab.$eval(stage, (node) => !node.classList.contains('chain-chip--expanded')),
    'clicking the Color header again closes its parameter panel');
  await tab.$eval(band, (node) => node.scrollIntoView({block: 'center'}));
  const first = await boxOf(tab, title);
  const second = await boxOf(tab, `${band} .chain-chip[data-label="${before[1]}"] .chain-chip-name`);
  await dragBetween(tab, {x: second.x + 8, y: second.y + second.height / 2},
    {x: first.x + 8, y: first.y + 1});
  check((await labels()).join() === [...before].reverse().join(),
    'dragging a Color stage header reorders the stages in their own container');
  const document = await exportedDocument(tab);
  check(document.descriptor.chain.slice(-2).map((entry) => entry.label).join() === [...before].reverse().join(),
    'Export retains the order committed by the Color header drag');
  return failures;
}

/** @param {import('puppeteer-core').Page} tab @returns {Promise<string[]>} */
export async function probeSphericalSources(tab) {
  const { failures, check } = checks();
  await tab.select('#shader-document-select', 'kaleidoscope-hex-bright');
  const sourceSelector = '.chain-chip-replace[aria-label="Source function"]';
  await tab.waitForFunction((selector) => document.querySelector(selector)?.value === 'planar:twin-wave',
    {timeout: TIMEOUT_MS}, sourceSelector);
  const sphereLabels = await tab.$$eval('.chain-band[data-carrier="sphere"] .chain-chip',
    (nodes) => nodes.map((node) => node.dataset.label).join());
  const planarRoute = 'project.equirectangular.v2 sample.spiral.v3';
  for (const operator of ['sample.spherical-noise.v1', 'sample.spherical-cells.v1']) {
    await tab.select(sourceSelector, operator);
    const state = await (await tab.waitForFunction(async (expected) => {
      const {decodeShaderStateHash} = await import('../src/workbench/shader/shader_deeplink.js');
      const state = await decodeShaderStateHash(location.hash);
      return state?.chainSnapshot?.chain.some((entry) => entry.operator === expected) && state;
    }, {timeout: TIMEOUT_MS}, operator)).jsonValue();
    check(await tab.$('.chain-band[data-carrier="plane"]') === null
        && await tab.$('.chain-chip-replace[aria-label="Projection"]') === null
        && await tab.$$eval('.chain-band[data-carrier="sphere"] .chain-chip',
          (nodes) => nodes.map((node) => node.dataset.label).join()) === sphereLabels,
    `${operator} hides planar controls and preserves the sphere stages`);
    check(state.document.descriptor.chain.some((entry) => entry.operator === operator)
        && !state.chainSnapshot.chain.some((entry) => entry.operator.startsWith('project.')
          || entry.operator.startsWith('warp.')),
    `${operator} reaches the live engine snapshot and shared document`);
    const render = await tab.evaluate(async (snapshot) => {
      const {default: createModule} = await import('../generated/holosphere_wasm.js');
      const {restoreChainSnapshot} = await import('../src/engine/workbench_bindings.js');
      const module = await createModule({print: () => {}});
      const engine = new module.HolosphereEngine();
      try {
        engine.setResolution(96, 20);
        engine.setEffect('ShaderChain');
        const restored = restoreChainSnapshot(engine, module, snapshot)
          === module.ChainSnapshotRestoreResult.APPLIED;
        if (!restored) return {restored, colors: 0};
        engine.setTemporalSampling(false);
        engine.drawFrame();
        return {restored, colors: new Set(engine.getPixels()).size};
      } finally {
        engine.delete();
      }
    }, state.chainSnapshot);
    check(render.restored && render.colors > 8,
      `${operator} restores and renders a spatially varying frame in the WASM engine`);
    const saved = await exportedDocument(tab);
    check(saved.descriptor.chain.some((entry) => entry.operator === operator)
        && !saved.descriptor.chain.some((entry) => entry.operator.startsWith('project.')
          || entry.operator.startsWith('warp.')),
    `Export includes the direct spherical route for ${operator}`);
    await tab.select(sourceSelector, planarRoute);
    check(await tab.$('.chain-band[data-carrier="plane"]') !== null
        && await tab.$('.chain-chip-replace[aria-label="Projection"]') !== null
        && await tab.$eval(sourceSelector, (node) => node.value) === 'planar:spiral',
    `${operator} can return to a projected planar source`);
    await tab.$eval('.chain-undo', (node) => node.click());
    await tab.waitForFunction((selector, expected) => document.querySelector(selector)?.value === expected,
      {timeout: TIMEOUT_MS}, sourceSelector, operator);
    await tab.$eval('.chain-undo', (node) => node.click());
    check(await tab.$eval(sourceSelector, (node) => node.value) === 'planar:twin-wave'
        && await tab.$('.chain-chip[data-label="warp2"]') !== null,
    `${operator} undo restores the original projection and authored planar warp`);
  }
  return failures;
}

/**
 * A page loaded at a phone or tablet width stacks the strip, preview and
 * controls in a scrolling page.
 * @param {import('puppeteer-core').Page} tab
 * @returns {Promise<string[]>} The failed checks.
 */
export async function probeNarrowLayout(tab) {
  const { failures, check } = checks();
  const viewport = tab.viewport();
  await tab.evaluate(async () => {
    const closedTitles = document.querySelectorAll('#gui-container .lil-gui > .lil-title[aria-expanded="false"]');
    for (const title of closedTitles)
      /** @type {HTMLElement} */ (title).click();

    // lil-gui sets the target height on the second animation frame.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const animations = [...document.querySelectorAll('#gui-container .lil-gui > .lil-children')]
      .flatMap((children) => children.getAnimations());
    await Promise.allSettled(animations.map((animation) => animation.finished));
  });
  const size = `${viewport?.width}x${viewport?.height}`;
  const canvas = await boxOf(tab, '#canvas');
  const strip = await boxOf(tab, '#chain-strip');
  const panels = await tab.$$eval('#gui-container > .lil-gui', (nodes) => nodes.map((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  }));
  check(canvas.width > 0 && canvas.height > 0 && !overlaps(canvas, strip),
    `at ${size} the preview ${JSON.stringify(canvas)} clears the chain strip ${JSON.stringify(strip)}`);
  check(panels.length > 0 && panels.every((panel) => !overlaps(panel, canvas)),
    `at ${size} no expanded control panel covers the preview ${JSON.stringify(canvas)}`);
  const page = await tab.evaluate(() => ({
    scrollHeight: document.scrollingElement?.scrollHeight ?? 0, innerHeight: window.innerHeight,
  }));
  check(page.scrollHeight > page.innerHeight,
    `at ${size} the page scrolls (${page.scrollHeight} > ${page.innerHeight})`);
  await tab.$eval('#canvas', (node) => node.scrollIntoView({ block: 'center' }));
  const shown = await tab.$eval('#canvas', (node) => {
    const { top, bottom } = node.getBoundingClientRect();
    return top >= 0 && bottom <= window.innerHeight;
  });
  check(shown, `at ${size} scrolling brings the whole preview into view`);

  await tab.click('[aria-label="Add preset"]');
  const tile = '.shader-preset-tile:first-child';
  const menu = `${tile} [aria-label="Segue"]`;
  for (const [segue, parameter] of [['FADE', 'Easing'], ['MELT', 'Viscosity'], ['CRUMBLE', 'Noise']]) {
    await tab.select(menu, segue);
    await tab.select(`${tile} [aria-label="Easing"]`, 'EASE_IN_OUT_CUBIC');
    const card = await boxOf(tab, tile);
    const fields = ['[data-rail-focus="dwell"]', '[aria-label="Freeze outgoing"]', '[aria-label="Segue"]',
      '[data-rail-focus="duration"]', '[aria-label="Easing"]'];
    if (parameter !== 'Easing') fields.push(`[aria-label="${parameter}"]`);
    const boxes = await Promise.all(fields.map((field) => boxOf(tab, `${tile} ${field}`)));
    const [hold] = boxes;
    check(boxes.slice(1).every((box, i) => boxes[i].x + boxes[i].width <= box.x
        && Math.abs(box.y + box.height / 2 - hold.y - hold.height / 2) < 1),
    `at ${size} ${segue} keeps all controls in one row (${Math.ceil(card.width)}px)`);
  }
  return failures;
}

/**
 * A preset rail taller than its share of a short window scrolls its tiles below
 * the transport and action buttons.
 * @param {import('puppeteer-core').Page} tab
 * @returns {Promise<string[]>} The failed checks.
 */
export async function probeShortPresetRail(tab) {
  const { failures, check } = checks();
  await tab.select('#shader-document-select', 'knotwork');
  await tab.waitForFunction(() => document.getElementById('shader-document-status')
    ?.textContent.startsWith('Knotwork'));
  const rail = await tab.$eval('#shader-preset-rail', (node) => {
    const track = node.querySelector('.shader-preset-track');
    const buttons = [...node.querySelectorAll('.shader-preset-transport button, .preset-actions button')];
    return {
      content: track.scrollHeight, visible: track.clientHeight, buttons: buttons.length,
      covered: buttons.filter((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button') !== button;
      }).map((button) => button.getAttribute('aria-label') ?? button.textContent),
    };
  });
  check(rail.content > rail.visible,
    `the short preset rail scrolls its tiles (${rail.content}px in ${rail.visible}px)`);
  check(rail.buttons > 0 && rail.covered.length === 0,
    `no tile covers the ${rail.buttons} preset rail buttons (${rail.covered.join(', ') || 'none'})`);
  return failures;
}

const SECTION_VIEWPORTS = new Map([
  [probeNarrowLayout, NARROW_VIEWPORTS],
  [probeShortPresetRail, [SHORT_RAIL_VIEWPORT]],
]);

const WORKBENCH_SECTIONS = [
  ['documents', probeDocumentActions],
  ['strip', probeStripHistory],
  ['strip', probeStrip],
  ['documents', probeParity],
  ['documents', probeSnapshotImport],
  ['documents', probeStartupPersistence],
  ['documents', probeColorCard],
  ['strip', probeNarrowLayout],
  ['strip', probeShortPresetRail],
  ['controls', probeNoiseScaleDrag],
  ['controls', probeReadoutTab],
  ['controls', probePaletteAndModulations],
  ['controls', probeColorStageDrag],
  ['controls', probeSphericalSources],
];
export const WORKBENCH_GROUPS = new Map([
  ['strip', 79],
  ['documents', 27],
  ['controls', 29],
].map(([name, minimumChecks]) => [name, {
  minimumChecks,
  sections: WORKBENCH_SECTIONS.filter(([group]) => group === name).map(([, section]) => section),
}]));
const ALL_SECTIONS = WORKBENCH_SECTIONS.map(([, section]) => section);

export async function runWorkbenchSections(open, sections = ALL_SECTIONS) {
  const failures = [];
  const runs = sections.flatMap((section) =>
    (SECTION_VIEWPORTS.get(section) ?? [VIEWPORT]).map((viewport) => ({ section, viewport })));
  for (const { section, viewport } of runs) {
    const label = `${section.name} (${viewport.width}x${viewport.height})`;
    const startedAt = performance.now();
    console.log(`workbench-probe: starting ${label}`);
    let tab;
    let phase = 'navigation';
    let releaseCatalog = () => {};
    const catalogReady = new Promise((resolve) => { releaseCatalog = () => resolve(undefined); });
    let signalHeld = () => {};
    const heldCatalog = new Promise((resolve) => { signalHeld = () => resolve(true); });
    try {
      tab = await open({ viewport,
        ...(section === probeStartupPersistence ? {prepare: async (page) => {
          await page.setRequestInterception(true);
          page.on('request', async (request) => {
            if (new URL(request.url()).pathname.endsWith('/generated/shader/engine_catalog.json')) {
              signalHeld();
              await catalogReady;
            }
            await request.continue();
          });
        }} : {}),
      });
      if (section !== probeStartupPersistence) {
        phase = 'engine overlay';
        await tab.waitForFunction(() => !document.getElementById('loading-overlay'));
        phase = 'document chips';
        await tab.waitForSelector('.chain-chip');
      }
      phase = 'interaction';
      failures.push(...await (section === probeStartupPersistence ? section(tab, releaseCatalog, heldCatalog) : section(tab)));
    } catch (error) {
      failures.push(`${section.name}: ${await describeProbeFailure(tab, phase, error)}`);
    } finally {
      releaseCatalog();
      if (tab) {
        try { await tab.close(); }
        catch (error) { failures.push(`${section.name} close: ${error}`); }
      }
      console.log(`workbench-probe: finished ${label} in ${((performance.now() - startedAt) / 1000).toFixed(1)}s`);
    }
  }
  return failures;
}

function workbenchProbe(groupName) {
  const group = groupName === undefined ? { minimumChecks: 135, sections: ALL_SECTIONS } : WORKBENCH_GROUPS.get(groupName);
  if (!group) throw new Error(`Unknown workbench group "${groupName}". Choose ${[...WORKBENCH_GROUPS.keys()].join(', ')}.`);
  return {
    name: groupName === undefined ? 'workbench-probe' : `workbench-probe (${groupName})`,
    minimumChecks: group.minimumChecks,
    ignoreDefaultArgs: group.sections.includes(probeStrip) ? ['--hide-scrollbars'] : [],
    page: PAGE,
    timeoutMs: TIMEOUT_MS,
    success: 'every selected pipeline control behaved.',
    run: ({ open }) => runWorkbenchSections(open, group.sections),
  };
}

if (isMain(import.meta.url)) await runProbe(workbenchProbe(process.argv[2]));
