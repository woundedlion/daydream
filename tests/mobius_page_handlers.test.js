import { test } from 'node:test';
import assert from 'node:assert/strict';
import { axisKeyValue } from '../src/workbench/mobius/mobius_transforms.js';
import { pageHandlers } from './helpers/page_handlers.js';
const handler = pageHandlers(new URL('../src/workbench/mobius/mobius_page.js', import.meta.url));

test('animated snippets throttle formatting and flush the final stopped value', () => {
  let now = 0, formats = 0;
  const output = { textContent: '' };
  const context = { isAnimating: true, lastCode: null, codeOutput: null, lastCodeTime: -Infinity,
    config: {}, performance: { now: () => now },
    document: { getElementById: () => output },
    mobiusCodeString: () => String(++formats) };
  const update = handler('updateCodeSnippet', context);
  update();
  update();
  assert.equal(formats, 1, 'a frame at the same instant reuses the snippet');
  now = 10_000;
  update();
  assert.equal(formats, 2);
  assert.equal(output.textContent, '2');
  context.isAnimating = false;
  now = 10_001;
  update();
  assert.equal(output.textContent, '3');
});

test('identity reset copies fresh coefficients into the pad-owned objects', () => {
  const identity = handler('identityCoefficients', {});
  const config = identity();
  const refs = Object.values(config);
  config.A.re = 7;
  const reset = identity();
  assert.equal(reset.A.re, 1);
  handler('applyConfig', {config, uiUpdaters: {}, refreshTransform() {}})(reset);
  assert.equal(config.A.re, 1);
  Object.values(config).forEach((value, i) => assert.equal(value, refs[i]));
});

test('axis handles leave modified keys to the browser', () => {
  const keydown = handler('onAxisKeyDown', {
    axisKeyValue, maxExtent: 4, paramObj: { re: 1, im: 1 },
    commit: () => assert.fail('edited coefficient'),
  })('re');
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
    for (const key of ['0', 'ArrowLeft']) {
      keydown({ key, [modifier]: true, preventDefault: () => assert.fail(`prevented ${modifier}+${key}`) });
    }
  }
});

test('axis keys commit one component or recenter both', () => {
  const writes = [];
  let prevented = 0;
  const onAxisKeyDown = handler('onAxisKeyDown', {
    axisKeyValue, maxExtent: 4, paramObj: { re: 1, im: -2 },
    commit: (re, im) => writes.push([re, im]),
  });
  const press = (axis, key, shiftKey = false) =>
    onAxisKeyDown(axis)({ key, shiftKey, preventDefault: () => { prevented++; } });
  press('re', 'ArrowRight');
  press('im', 'ArrowUp');
  press('re', 'ArrowRight', true);
  press('im', 'ArrowUp', true);
  press('re', '0');
  press('im', '0');
  assert.deepEqual(writes, [[1.05, -2], [1, -1.95], [1.2, -2], [1, -1.8], [0, 0], [0, 0]]);
  assert.equal(prevented, writes.length);
});

test('the axis handles advertise Home, End and 0', () => {
  const keys = [];
  const element = () => ({ setAttribute() {}, append() {}, replaceChildren() {} });
  handler('createComplexPlaneElements', {
    document: { getElementById: element, createElement: element },
    createSliderProxy: (options) => { keys.push(options.keys.split(' ')); return element(); },
  })('A', 4);
  assert.equal(keys.length, 2);
  for (const shortcuts of keys) {
    for (const key of ['Home', 'End', '0']) assert.ok(shortcuts.includes(key), key);
  }
});
