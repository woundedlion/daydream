// Slider validation, value snapping, accessibility and proxy controls.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeElement, installDocument, restoreDocumentAfterEach } from './helpers/fake_dom.js';

import { createSlider, createSliderProxy } from '../src/shared/slider.js';
import { stepContinuousSlider } from '../src/shared/dom.js';

restoreDocumentAfterEach();

let container;

beforeEach(() => {
  container = fakeElement('div');
  installDocument({
    getElementById: (id) => id === 'c' ? container : null,
    createElement: (tag) => fakeElement(tag),
  });
});

/** A valid config; tests override single fields to exercise one guard at a time. */
const base = { id: 's', label: 'L', min: 0, max: 10, step: 1, value: 5 };

test('continuous sliders use fractional key steps and publish only changed values', () => {
  const slider = fakeElement('input');
  Object.assign(slider, {type: 'range', step: 'any', min: '0', max: '1', value: '0'});
  const edits = [];
  slider.addEventListener('keydown', stepContinuousSlider);
  slider.addEventListener('input', () => edits.push(['input', slider.value]));
  slider.addEventListener('change', () => edits.push(['change', slider.value]));
  assert.equal(slider.dispatch('keydown', { key: 'ArrowRight' }).defaultPrevented, true);
  assert.deepEqual(edits, [['input', '0.01'], ['change', '0.01']]);
  slider.dispatch('keydown', { key: 'PageUp' });
  assert.equal(slider.value, '0.11');
  slider.dispatch('keydown', { key: 'ArrowLeft' });
  assert.equal(slider.value, '0.1');
  slider.dispatch('keydown', { key: 'PageDown' });
  assert.equal(slider.value, '0');
  slider.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(edits.length, 8);
  slider.step = '1';
  assert.equal(slider.dispatch('keydown', { key: 'ArrowRight' }).defaultPrevented, false);
  assert.equal(slider.value, '0');
});

test('continuous key steps follow the current bounds and clamp at either end', () => {
  const slider = fakeElement('input');
  Object.assign(slider, {type: 'range', step: 'any', min: '-5', max: '20', value: '0.125'});
  slider.addEventListener('keydown', stepContinuousSlider);
  slider.dispatch('keydown', { key: 'ArrowUp' });
  assert.equal(slider.value, '0.375');
  slider.min = '0';
  slider.max = '0.4';
  slider.dispatch('keydown', { key: 'PageUp' });
  assert.equal(slider.value, '0.4');
  slider.value = '0.01';
  slider.dispatch('keydown', { key: 'PageDown' });
  assert.equal(slider.value, '0');
});

test('throws when the container element is absent', () => {
  installDocument({ getElementById: () => null });
  assert.throws(() => createSlider('missing', base, null),
                /container #missing not found/);
});

test('throws when min is not less than max (including NaN bounds)', () => {
  assert.throws(() => createSlider('c', { ...base, min: 10, max: 0 }), /min .* must be < max/);
  assert.throws(() => createSlider('c', { ...base, min: 5, max: 5 }), /min .* must be < max/);
  assert.throws(() => createSlider('c', { ...base, min: NaN }), /min .* must be < max/);
  assert.throws(() => createSlider('c', { ...base, max: NaN }), /min .* must be < max/);
});

test('throws when step is not greater than zero', () => {
  assert.throws(() => createSlider('c', { ...base, step: 0 }), /step .* must be > 0/);
  assert.throws(() => createSlider('c', { ...base, step: -1 }), /step .* must be > 0/);
  assert.throws(() => createSlider('c', { ...base, step: NaN }), /step .* must be > 0/);
});

test('throws when scale is not greater than zero', () => {
  assert.throws(() => createSlider('c', { ...base, scale: 0 }), /scale .* must be > 0/);
  assert.throws(() => createSlider('c', { ...base, scale: -2 }), /scale .* must be > 0/);
  assert.throws(() => createSlider('c', { ...base, scale: NaN }), /scale .* must be > 0/);
});

test('throws when step * scale rounds below 1 in scaled units', () => {
  assert.throws(() => createSlider('c', { ...base, step: 0.4, scale: 1 }),
    /rounds to 0 in scaled units; must be >= 1/);
});

test('throws when the initial value is not finite', () => {
  assert.throws(() => createSlider('c', { ...base, value: NaN }), /value .* must be a finite number/);
  assert.throws(() => createSlider('c', { ...base, value: undefined }), /value .* must be a finite number/);
});

test('builds a slider, scaling bounds and rounding the step to integer units', () => {
  const { slider, valueSpan } = createSlider('c', { ...base, scale: 10, decimals: 1 }, null);
  assert.equal(slider.min, '0');
  assert.equal(slider.max, '100');
  assert.equal(slider.step, '10');
  assert.equal(slider.value, '50');
  assert.equal(valueSpan.textContent, '5.0');
  assert.equal(container.querySelector('label').htmlFor, slider.id);
  assert.ok(container.contains(slider) && container.contains(valueSpan));
});

test('initial value is clamped to the slider range', () => {
  const high = createSlider('c', { ...base, value: 42 }, null);
  assert.equal(high.slider.value, '10');
  assert.equal(high.valueSpan.textContent, '10.00');

  const low = createSlider('c', { ...base, value: -3 }, null);
  assert.equal(low.slider.value, '0');
  assert.equal(low.valueSpan.textContent, '0.00');
});

test('building a slider replaces existing container content', () => {
  const stale = fakeElement('span');
  container.appendChild(stale);

  const { slider } = createSlider('c', base, null);

  assert.equal(stale.parentNode, null);
  assert.ok(container.contains(slider), 'the new slider is mounted');
});

test('input updates the display value without a callback', () => {
  const { slider, valueSpan } = createSlider('c', { ...base, scale: 10, decimals: 1 });
  slider.value = '70';
  slider.dispatch('input');
  assert.equal(valueSpan.textContent, '7.0');
  assert.equal(slider.getAttribute('aria-valuetext'), '7.0');
});

test('input updates the readout and aria-valuetext before onInput', () => {
  let observed;
  const { slider, valueSpan } = createSlider(
    'c',
    { ...base, scale: 10, decimals: 1 },
    (raw) => {
      observed = {
        raw,
        text: valueSpan.textContent,
        aria: slider.getAttribute('aria-valuetext'),
      };
    },
  );

  slider.value = '70';
  slider.dispatch('input');

  assert.deepEqual(observed, { raw: 70, text: '7.0', aria: '7.0' });
});

test('setValue drives thumb, readout and aria-valuetext without firing onInput', () => {
  let calls = 0;
  const { slider, valueSpan, setValue } = createSlider(
    'c', { ...base, step: 0.1, scale: 10, decimals: 1 }, () => { calls += 1; });

  assert.equal(setValue(7.26), 7.3);
  assert.equal(slider.value, '73');
  assert.equal(valueSpan.textContent, '7.3');
  assert.equal(slider.getAttribute('aria-valuetext'), '7.3');
  assert.equal(calls, 0);
});

test('setReadout names an off-grid value while the thumb stays on the grid', () => {
  const { slider, valueSpan, setValue, setReadout } = createSlider(
    'c', { ...base, step: 0.2, value: 0, scale: 10, decimals: 3 }, null);

  setValue(7.26);
  assert.equal(slider.value, '72');
  setReadout(7.26);

  assert.equal(slider.value, '72', 'the thumb keeps the grid point');
  assert.equal(valueSpan.textContent, '7.260');
  assert.equal(slider.getAttribute('aria-valuetext'), '7.260');
});

/**
 * `<input type=range>` accepts only `min + k*step`, so a value merely rounded
 * into scaled units is re-snapped by the browser and the thumb leaves the
 * readout naming a position it is not at.
 */
test('setValue lands on the step grid the input accepts', () => {
  const { slider, valueSpan, setValue } = createSlider(
    'c', { ...base, step: 0.2, value: 0, scale: 10, decimals: 1 }, null);

  assert.equal(slider.step, '2');
  assert.equal(setValue(7.26), 7.2);
  assert.equal(slider.value, '72');
  assert.equal(valueSpan.textContent, '7.2');
  assert.equal(slider.getAttribute('aria-valuetext'), '7.2');
});

/**
 * The grid starts at `min`, and `max` need not land on it: the highest value
 * the control holds is then the last step below `max`, which is where the
 * browser parks a larger request.
 */
test('the step grid is anchored at min and never overshoots max', () => {
  const anchored = createSlider(
    'c', { ...base, min: 1, max: 10, step: 3, value: 1, decimals: 0 }, null);
  assert.equal(anchored.slider.min, '1');
  assert.equal(anchored.slider.step, '3');
  assert.equal(anchored.setValue(5), 4);
  assert.equal(anchored.setValue(6), 7);
  assert.equal(anchored.setValue(10), 10);

  const ragged = createSlider(
    'c', { ...base, min: 0, max: 10, step: 3, value: 5, decimals: 0 }, null);
  assert.equal(ragged.slider.value, '6', 'the initial value snaps to the grid too');
  assert.equal(ragged.setValue(10), 9);
  assert.equal(ragged.slider.value, '9');
  assert.equal(ragged.setValue(-4), 0);
});

test('setValue clamps to the slider range', () => {
  const { slider, valueSpan, setValue } = createSlider(
    'c', { ...base, scale: 10, decimals: 1 }, null);

  assert.equal(setValue(42), 10);
  assert.equal(slider.value, '100');
  assert.equal(valueSpan.textContent, '10.0');
  assert.equal(setValue(-3), 0);
  assert.equal(slider.value, '0');
  assert.equal(valueSpan.textContent, '0.0');
});

test('omitting ariaLabel leaves the visible label as the accessible name', () => {
  const { slider } = createSlider('c', base, null);
  assert.equal(slider.getAttribute('aria-label'), null);
  assert.equal(container.children[0].textContent, 'L:');
});

test('ariaLabel names the input and leaves the visible label short', () => {
  const { slider } = createSlider('c',
    { ...base, label: 'R', labelSuffix: '', ariaLabel: 'Base red' }, null);
  assert.equal(slider.getAttribute('aria-label'), 'Base red');
  assert.equal(container.children[0].textContent, 'R');
});

test('an empty ariaLabel sets no attribute', () => {
  const { slider } = createSlider('c', { ...base, ariaLabel: '' }, null);
  assert.equal(slider.getAttribute('aria-label'), null);
});

test('slider proxies expose label, bounds, orientation and shortcuts', () => {
  const config = { label: 'Hue', min: 0, max: 360, keys: 'ArrowLeft ArrowRight' };
  const proxy = createSliderProxy(config);
  assert.equal(proxy.tabIndex, 0);
  assert.equal(proxy.getAttribute('role'), 'slider');
  assert.equal(proxy.getAttribute('aria-label'), 'Hue');
  assert.equal(proxy.getAttribute('aria-valuenow'), '0');
  assert.equal(proxy.getAttribute('aria-valuemin'), '0');
  assert.equal(proxy.getAttribute('aria-valuemax'), '360');
  assert.equal(proxy.getAttribute('aria-orientation'), 'horizontal');
  assert.equal(proxy.getAttribute('aria-keyshortcuts'), config.keys);
  const vertical = createSliderProxy({ ...config, id: 'hue', orientation: 'vertical' },
    { createElement: fakeElement });
  assert.equal(vertical.id, 'hue');
  assert.equal(vertical.getAttribute('aria-orientation'), 'vertical');
});

test('scaled bounds must land on whole units', () => {
  const config = { ...base, min: 0.2, max: 0.8, step: 0.1, scale: 10 };
  assert.throws(() => createSlider('c', { ...config, min: 0.25 }, null), /whole scaled units/);
  assert.throws(() => createSlider('c', { ...config, max: 0.75 }, null), /whole scaled units/);
  const { slider } = createSlider('c', { ...config, max: 0.8 - Number.EPSILON }, null);
  assert.equal(slider.max, '8');
});
