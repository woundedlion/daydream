import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checks, isMain, runProbe } from './probe_harness.mjs';

const sweep = fileURLToPath(new URL('../tools/profiler.json', import.meta.url));
const ms = (us) => (us / 1000).toFixed(3);

/**
 * @param {import('puppeteer-core').Page} tab - The Profiler page.
 * @returns {Promise<string[]>} One entry per failed check.
 */
export async function probeProfiler(tab) {
  const { failures, check } = checks();
  await tab.waitForSelector('#list button');
  const { current, effects } = JSON.parse(readFileSync(sweep, 'utf8'));
  const row = effects.find((r) => r.effect !== current.worst && r.profile?.windows.length > 2);
  if (!row) throw new Error('The probe needs a second effect with counter windows.');
  const text = (selector) => tab.$eval(selector, (node) => node.textContent);
  const names = () => tab.$$eval('#list button', (buttons) => buttons.map((b) => b.textContent));
  await tab.select('#sort', 'effect');
  const alphabetical = await names();
  check(alphabetical.every((name, i) => !i || name.localeCompare(alphabetical[i - 1]) >= 0),
    'Sort by effect orders the names');
  await tab.select('#sort', 'peak_us');
  const peaks = await tab.$$eval('#list td:nth-child(2)', (cells) => cells.map((cell) => Number(cell.textContent)));
  check(peaks.length === effects.length && peaks.every((peak, i) => !i || peak <= peaks[i - 1]),
    'Sort by peak orders the full sweep from highest to lowest');

  await tab.type('#query', row.effect);
  const filtered = await names();
  check(filtered.length < effects.length && filtered.every((name) => name.includes(row.effect)),
    'Find effect narrows the table');
  await tab.click('#list tr[data-id="' + row.index + '"] button');
  check(await text('#title') === row.effect && await text('#stats strong') === ms(row.peak_us) + ' ms',
    'The filtered row opens its own effect and peak');

  const checkFrame = async (frame, us, action) => {
    check(await tab.$eval('#pos', (pos) => Number(pos.value)) === frame
      && await text('#readout .now') === ms(us) + ' ms', action);
  };
  await tab.click('#chart', { offset: { x: 1, y: 10 } });
  await checkFrame(2, row.trace[0], 'The chart starts at the first live draw');
  await tab.focus('#pos');
  await tab.keyboard.press('ArrowRight');
  await checkFrame(3, row.trace[1], 'Stepping the slider reads the next draw');
  await tab.click('#peak');
  await checkFrame(row.frame, row.peak_us, 'Jump to peak returns to the peak draw');

  const windows = row.profile.windows;
  const picked = () => tab.$eval('#window', (picker) => picker.selectedIndex);
  const hottest = Math.max(...windows.filter((win) => win.start > 1).map((win) => Math.max(...win.times)));
  await tab.select('#window', '0');
  const first = windows[0];
  const frameUs = first.rows.find(([, name]) => name === 'frame')[5];
  check(await text('#scope tr:first-child td:nth-child(3)') === ms(frameUs / first.times.length),
    'The window picker shows the captured scopes');
  await tab.click('#scope button');
  check(await tab.$$eval('#scope tr', (rows) => rows.length) < windows[0].rows.length,
    'Collapsing a scope hides its children');
  const frame = windows[1].start;
  await tab.$eval('#pos', (pos, target) => {
    pos.value = String(target);
    pos.dispatchEvent(new Event('input'));
  }, frame);
  await tab.click('#match');
  const found = windows[await picked()];
  check(found && frame >= found.start && frame < found.start + found.times.length,
    'Find frame selects the window starting at the boundary');
  await tab.click('#hottest');
  const live = windows[await picked()];
  check(live.start > 1 && Math.max(...live.times) === hottest,
    'Hottest live window selects the highest live counter peak');

  const colors = { '--mint': '#118811', '--lilac': '#773377', '--gold': '#ddaa11' };
  await tab.evaluate((colors) => {
    for (const [key, value] of Object.entries(colors)) document.documentElement.style.setProperty(key, value);
  }, colors);
  const [chooser] = await Promise.all([tab.waitForFileChooser(), tab.click('#open')]);
  await chooser.accept([sweep]);
  await tab.waitForFunction(() => document.querySelector('#query').value === '');
  check((await names()).length === effects.length && await text('#title') === current.worst,
    'Open sweep restores the full table and selects the worst effect');
  const strokes = await tab.$eval('#chart', (canvas) => {
    const ctx = canvas.getContext('2d');
    const stroke = ctx.stroke;
    const seen = [];
    ctx.stroke = () => {
      seen.push(ctx.strokeStyle);
      stroke.call(ctx);
    };
    document.getElementById('pos').dispatchEvent(new Event('input'));
    ctx.stroke = stroke;
    return seen;
  });
  const expected = [colors['--gold'], colors['--mint']];
  if (effects.find((effect) => effect.effect === current.worst).prior) expected.push(colors['--lilac']);
  check(expected.every((color) => strokes.includes(color)),
    'The reloaded chart takes its traces and limit from the legend colors');
  return failures;
}

if (isMain(import.meta.url)) await runProbe({
  name: 'profiler-probe',
  minimumChecks: 13,
  page: 'tools/profiler.html',
  timeoutMs: 30_000,
  success: 'Profiler controls agree with the bundled sweep.',
  run: async ({ open }) => probeProfiler(await open({ viewport: { width: 1280, height: 900 } })),
});
