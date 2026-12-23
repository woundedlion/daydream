// Pins the behaviour of the lil-gui build package.json pins, driving the real
// module over tests/helpers/fake_dom.js.
//
// add() picks a controller off `typeof object[prop]` and returns undefined,
// after logging, for anything it has no controller for.
import { wiring } from './helpers/effect_gui_harness.js';
import { enumChoices } from '../src/effects/param_sync.js';
import { GUI as DeepLinkGUI } from '../src/ui/gui.js';
import { createEffectGui } from '../src/ui/effect_gui.js';
import { addParamControl, presentReadonlyParam, updateParamRange } from '../src/ui/effect_param_controls.js';
import { syncParamAdvisories } from '../src/ui/effect_param_advisories.js';
import { forceNumberDisplay, isClosed } from '../src/ui/lil_gui_adapter.js';
import { installConsoleCapture } from './helpers/fake_console.js';
import { fakePanelGui } from './helpers/fake_gui.js';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  fakeElement, installDocument, restoreDocumentAfterEach, restoreWindowAfterEach, urlWindow,
} from './helpers/fake_dom.js';

restoreDocumentAfterEach();
restoreWindowAfterEach();

/** Installs the document and window surface lil-gui's constructors read.
 * @returns {Object} A container element the panel mounts into.
 */
function installHost() {
  installDocument({
    head: fakeElement('head'),
    body: fakeElement('body'),
    activeElement: null,
    createElement: (tag) => {
      const element = fakeElement(tag);
      if (tag === 'input') element.type = 'text';
      return element;
    },
  });
  globalThis.window = {
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
  };
  return fakeElement('div');
}

/** Builds a real lil-gui panel mounted in a fake container.
 * @returns {Promise<Object>} The GUI instance.
 */
async function realGUI() {
  const container = installHost();
  const { GUI } = await import('lil-gui');
  return new GUI({ container, autoPlace: false, injectStyles: false });
}

test('fold band decorates a real lil-gui slider without changing its range or value', async () => {
  const gui = await realGUI();
  try {
    const state = { strength: 0.7 };
    const controller = addParamControl(gui, state,
      { name: 'strength', value: 0.7, min: -1, max: 1 });
    syncParamAdvisories(new Map([['strength', controller]]),
      [{ name: 'strength', foldStrength: 0.2 }]);
    assert.ok(controller.domElement.querySelector('.lil-slider'));
    assert.equal(controller.domElement.classList.contains('param-fold-advisory'), true);
    assert.equal(controller.domElement.style.getPropertyValue('--param-fold-high'), '60%');
    assert.equal(controller.$input.type, 'text');
    assert.equal(controller.$input.value, '0.700');
    assert.equal(controller.getValue(), 0.7);
    controller.setValue(0.9);
    assert.equal(state.strength, 0.9);
  } finally { gui.destroy(); }
});

test('slider range changes rescale implicit steps and preserve integer steps', async () => {
  const gui = await realGUI();
  try {
    const state = { amount: 0, count: 0 };
    const amount = addParamControl(gui, state, { name: 'amount', value: 0, min: -4, max: 4 });
    const fresh = addParamControl(gui, { level: 0 }, { name: 'level', value: 0, min: 0, max: 1 });
    const bounds = (control) => {
      const id = control.$input.getAttribute('aria-describedby');
      assert.ok(id);
      return control.domElement.querySelector('#' + id).textContent;
    };
    assert.notEqual(bounds(amount), bounds(fresh));
    updateParamRange(amount, 0, 1);
    assert.equal(bounds(amount), bounds(fresh));
    amount.$input.dispatch('keydown', { code: 'ArrowUp' });
    assert.equal(state.amount, 0.01);
    amount.$input.value = '0.01234';
    amount.$input.dispatch('input');
    assert.equal(state.amount, 0.01234);
    updateParamRange(amount, 0, 0);
    amount.$input.dispatch('keydown', { code: 'ArrowUp' });
    assert.equal(state.amount, 0);
    const count = addParamControl(gui, state, { name: 'count', value: 0, min: 0, max: 64, step: 1 });
    updateParamRange(count, 0, 2);
    count.$input.dispatch('keydown', { code: 'ArrowUp' });
    assert.equal(state.count, 1);
  } finally { gui.destroy(); }
});

test('readonly sliders block drag and wheel handlers while preserving browser defaults', async () => {
  const gui = await realGUI();
  try {
    const state = { frames: 12 };
    const controller = addParamControl(gui, state,
      { name: 'frames', value: 12, min: 0, max: 100 });
    presentReadonlyParam(controller);
    let reached = 0;
    for (const widget of [controller.$slider, controller.$input]) {
      for (const type of ['mousedown', 'touchstart', 'wheel']) {
        widget.addEventListener(type, () => { reached++; });
        assert.equal(widget.dispatch(type).defaultPrevented, false);
        assert.equal(reached, 0, `${type} must not reach the widget`);
      }
    }
    assert.equal(reached, 0);
    assert.equal(state.frames, 12);
  } finally { gui.destroy(); }
});

for (const ownsDisplay of [false, true]) {
  test(`readonly numeric text refreshes during lil-gui focus (worker=${ownsDisplay})`, async () => {
    const gui = await realGUI();
    let values = [12, 0.9];
    const win = urlWindow('https://example.test/');
    const deps = wiring();
    const panel = createEffectGui({
      engine: {...deps.engine,
        getParameterDefinitions: () => [
          { name: 'Unfinished Rays', value: 0, min: 0, max: 42050, step: 1, readonly: true },
          { name: 'Speed', value: 0.1, min: 0, max: 1 },
        ],
        paramValues: () => values,
      },
      segments: {...deps.segments, ownsDisplay: () => ownsDisplay, paramValues: () => values, setParam: () => {} },
      host: {...deps.host,
        createGui: () => new DeepLinkGUI(gui, 'fx', null, win), container: () => null,
        isMobile: () => false, applyEffect: () => {}, dragTarget: fakeElement('window'),
        focusedElement: () => document.activeElement,
      },
    });
    try {
      panel.build();
      const telemetry = panel.active().controllerByName.get('Unfinished Rays');
      document.activeElement = telemetry.$input;
      telemetry.$input.dispatch('focus', {});
      panel.sync();
      assert.equal(telemetry.$input.value, '12');
      values = [27, 0.8];
      panel.sync();
      assert.equal(telemetry.$input.value, '27');
      assert.equal(document.activeElement, telemetry.$input);
      assert.equal(telemetry.$input.getAttribute('readonly'), 'readonly');

      const speed = panel.active().controllerByName.get('Speed');
      document.activeElement = speed.$input;
      speed.$input.dispatch('focus', {});
      values = [33, 0.2];
      panel.sync();
      assert.equal(speed.getValue(), 0.8);
      assert.equal(Number(speed.$input.value), 0.8);
    } finally { panel.destroy(); }
  });
}

for (const [press, move, point] of [
  ['mousedown', 'mousemove', (clientX) => ({ clientX, clientY: 0 })],
  ['touchstart', 'touchmove', (clientX) => ({ touches: [{ clientX, clientY: 0 }] })],
]) {
  for (const interruption of ['teardown', 'blur']) {
    test(`${interruption} ends a held ${press} drag in lil-gui`, async () => {
      const gui = await realGUI();
      const win = Object.assign(fakeElement('window', { allowRedundantRemoval: true }),
        { matchMedia: window.matchMedia });
      globalThis.window = win;
      const link = urlWindow('https://example.test/');
      const deps = wiring();
      const writes = [];
      const panel = createEffectGui({
        engine: {...deps.engine,
          getParameterDefinitions: () => [{ name: 'Speed', value: 0.1, min: 0, max: 1 }],
          paramValues: () => [0.1],
          setParam: (name, value) => { writes.push([name, value]); },
        },
        segments: {...deps.segments, setParam: () => {} },
        host: {...deps.host,
          createGui: () => new DeepLinkGUI(gui, 'fx', null, link), container: () => null,
          isMobile: () => false, applyEffect: () => {}, dragTarget: win,
        },
      });
      panel.build();
      const { $slider: slider } = panel.active().controllerByName.get('Speed');
      slider.offsetWidth = 100;
      slider.dispatch('pointerdown', { isPrimary: true, button: 0, pointerId: 1 });
      slider.dispatch(press, point(20));
      win.dispatch(move, point(50));
      assert.deepEqual(writes, [['Speed', 0.2], ['Speed', 0.5]]);

      if (interruption === 'blur') win.dispatch('blur');
      else panel.destroy();
      slider.offsetWidth = 0;
      win.dispatch(move, point(60));

      assert.deepEqual(win.listeners, []);
      assert.equal(writes.length, 2, 'the ended drag writes nothing more');
      if (interruption === 'blur') panel.destroy();
    });
  }
}

test('add() dispatches on the seeded value type', async () => {
  const gui = await realGUI();
  const params = { count: 1, label: 'x', on: true, run() {} };

  assert.equal(gui.add(params, 'count').constructor.name, 'NumberController');
  assert.equal(gui.add(params, 'label').constructor.name, 'StringController');
  assert.equal(gui.add(params, 'on').constructor.name, 'BooleanController');
  assert.equal(gui.add(params, 'run').constructor.name, 'FunctionController');
  assert.equal(gui.add(params, 'count', [1, 2, 3]).constructor.name, 'OptionController');
});

test('add() returns undefined for a value type it has no controller for', async (t) => {
  const gui = await realGUI();
  const params = { missing: undefined, nested: null };
  const logged = t.mock.method(console, 'error', () => {});

  assert.equal(gui.add(params, 'missing'), undefined,
    'an unseeded property yields no controller to chain onChange off');
  assert.equal(gui.add(params, 'nested'), undefined);
  assert.equal(gui.add(params, 'absent'), undefined);
  assert.equal(logged.mock.callCount(), 3, 'each refusal is reported');

  logged.mock.restore();
});

test('a controller carries the surface the GUI layer chains off it', async () => {
  const gui = await realGUI();
  const controller = gui.add({ count: 1 }, 'count', 0, 10, 1);

  for (const method of ['onChange', 'name', 'setValue', 'getValue',
                        'updateDisplay', 'disable', 'listen', 'destroy',
                        'decimals']) {
    assert.equal(typeof controller[method], 'function', `controller.${method}`);
  }
  // A single onChange slot.
  const calls = [];
  controller.onChange((v) => calls.push(['first', v]));
  controller.onChange((v) => calls.push(['second', v]));
  controller.setValue(4);

  assert.deepEqual(calls, [['second', 4]], 'the later registration replaced the earlier');
});

test('each controller exposes the focusable widget the GUI layer reaches for', async () => {
  const gui = await realGUI();
  const params = { count: 1, label: 'x', on: true, run() {} };

  for (const [prop, extra] of [['count', [0, 10, 1]], ['label', []], ['on', []]]) {
    const controller = gui.add(params, prop, ...extra);
    assert.equal(controller.$input?.tagName, 'INPUT', `${prop}.$input`);
    assert.equal(controller.$button, undefined, `${prop} carries a $button`);
    assert.equal(typeof controller.$input.focus, 'function');
  }

  const action = gui.add(params, 'run');
  assert.equal(action.$input, undefined, 'a button controller carries an $input');
  assert.ok(action.$button, 'FunctionController no longer exposes $button');
  assert.equal(action.domElement.contains(action.$button), true,
    'the button must sit inside the row the panel lays out');
  assert.equal(typeof action.$button.focus, 'function');
});

test('setValue() with the standing value fires no onChange', async () => {
  const gui = await realGUI();
  const controller = gui.add({ count: 1 }, 'count', 0, 10, 1);
  const calls = [];
  controller.onChange((v) => calls.push(v));

  controller.setValue(1);
  assert.deepEqual(calls, [], 'an unchanged write still notified');

  controller.setValue(2);
  controller.setValue(2);
  assert.deepEqual(calls, [2], 'the repeated write notified a second time');
});

test('destroy() throws when the controller row hangs off another parent', async () => {
  const gui = await realGUI();
  const controller = gui.add({ count: 1 }, 'count', 0, 10, 1);
  const elsewhere = fakeElement('div');
  elsewhere.appendChild(controller.domElement);

  assert.throws(() => controller.destroy(), /not a child/,
    'destroy() removes from the panel container, not from the current parent');
});

test('decimals chains and rounds the display without moving the value', async () => {
  const gui = await realGUI();

  const integral = gui.add({ v: 0 }, 'v', 0, 10, 1);
  assert.equal(integral.decimals(0), integral, 'decimals must return the receiver to chain off');
  integral.setValue(3.7);
  assert.equal(integral.$input.value, '4', 'an integer param rendered a fraction');
  assert.equal(integral.getValue(), 3.7, 'decimals rounded the value, not the display');

  const fractional = gui.add({ v: 0 }, 'v', 0, 10).decimals(3);
  fractional.setValue(3.14159);
  assert.equal(fractional.$input.value, '3.142');
});

// options() has two implementations.
test('options() on a dropdown updates it in place and returns the same controller',
  async () => {
    const gui = await realGUI();
    const params = { resolution: 'Lo' };
    const dropdown = gui.add(params, 'resolution', ['Lo', 'Hi']).name('Resolution');
    const changes = [];
    dropdown.onChange((v) => changes.push(v));

    const narrowed = dropdown.options(['Hi']);

    assert.equal(narrowed, dropdown,
      'OptionController overrides options() to mutate its own <select>');
    assert.equal(gui.controllers.length, 1, 'no replacement is appended');
    assert.deepEqual(narrowed.$select.children.map((o) => o.textContent), ['Hi'],
      'the offered rows are the narrowed list');
    assert.equal(narrowed.$name.textContent, 'Resolution', 'the name survives');

    narrowed.setValue('Hi');
    assert.deepEqual(changes, ['Hi'],
      'the handler registered before the narrowing still fires');
  });

test('options() on a non-dropdown destroys the receiver and appends a replacement',
  async () => {
    const gui = await realGUI();
    const params = { count: 1, other: 2 };
    const plain = gui.add(params, 'count').name('Count');
    gui.add(params, 'other');

    const replacement = plain.options([1, 2, 3]);

    assert.notEqual(replacement, plain,
      'the base Controller.options() cannot convert a controller in place');
    assert.equal(replacement.constructor.name, 'OptionController');
    assert.equal(replacement.$name.textContent, 'Count', 'the name is copied over');
    assert.equal(gui.controllers.at(-1), replacement,
      'the replacement lands at the end of the panel, not in the old slot');
    assert.equal(gui.controllers.includes(plain), false, 'the receiver is destroyed');
  });

test('isClosed tracks the collapse state open() and close() set', async () => {
  const gui = await realGUI();
  const folder = gui.addFolder('Shape');

  assert.equal(isClosed(gui), false, 'a panel starts open');
  assert.equal(isClosed(folder), false, 'a folder starts open');

  gui.close();
  assert.equal(isClosed(gui), true, 'close() did not record the collapse');
  assert.equal(isClosed(folder), false, 'a folder tracks its own state, not the parent panel');

  gui.open();
  assert.equal(isClosed(gui), false, 'open() did not record the expansion');

  folder.open(false);
  assert.equal(isClosed(folder), true, 'open(false) is the collapsing spelling');
  folder.open();
  assert.equal(isClosed(folder), false);
});

test('forceNumberDisplay repaints a focused number box and marks it read-only', async () => {
  const gui = await realGUI();
  const state = { frames: 12 };
  const controller = gui.add(state, 'frames', 0, 100, 1).decimals(0);
  controller.$input.dispatch('focus', {});
  state.frames = 27;
  controller.updateDisplay();
  assert.equal(controller.$input.value, '12', 'lil-gui leaves a focused number box alone');

  forceNumberDisplay(controller, 0);
  controller.updateDisplay();
  assert.equal(controller.$input.value, '27');
  assert.equal(controller.$input.readOnly, true);
});

test('the panel classes the scroll restore and the stylesheet select on hold',
  async () => {
    const gui = await realGUI();
    const dropdown = gui.add({ preset: '1' }, 'preset', ['1', '2']);

    assert.equal(gui.domElement.querySelector('.lil-children'), gui.$children,
      'the panel scroll container is no longer .lil-children');
    assert.equal(dropdown.domElement.querySelector('.lil-display'), dropdown.$display,
      'an OptionController no longer wraps its select in .lil-display');
    const css = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8');
    assert.match(css, /\.lil-gui select:focus-visible \+ \.lil-display\s*\{[^}]*outline: 2px solid var\(--focus-ring\);/);
  });

test('reduced-motion folders retain a transitionend event to finish opening', () => {
  const css = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.lil-gui\.lil-transition > \.lil-children\s*\{\s*transition: height 1ms !important;/);
});

test('addFolder returns a nested GUI', async () => {
  const gui = await realGUI();
  const folder = gui.addFolder('Shape');
  assert.equal(typeof folder.add, 'function');
  assert.equal(typeof folder.addFolder, 'function');
  assert.ok(folder.$children, 'a folder exposes the container custom content is appended to');
  assert.equal(folder.parent, gui);

  gui.destroy();
  assert.deepEqual(gui.children, [], 'destroy() empties the panel');
});

for (const search of ['', '?test.value=x']) {
  test(`DeepLinkGUI and its double reject unsupported values with URL ${search}`, async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const warnings = installConsoleCapture('warn');
    t.after(() => warnings.restore());
    const real = await realGUI();
    const gui = new DeepLinkGUI(real, 'test', null, {
      location: { search, pathname: '/', hash: '' },
      setTimeout: () => 1,
      clearTimeout: () => {},
    });
    const fake = fakePanelGui({ hydrated: search ? { value: 'x' } : {} });
    const factories = [() => ({}), () => ({ value: null }),
      () => ({ value: undefined }), () => ({ value: {} })];
    for (const factory of factories) {
      for (const target of [gui, fake]) {
        const object = factory();
        const before = object.value;
        assert.throws(() => target.add(object, 'value'), TypeError);
        assert.equal(object.value, before);
        assert.throws(() => target.addSession(object, 'value'), TypeError);
      }
    }
    assert.equal(logged.mock.callCount(), factories.length);
    assert.ok(gui.add({}, 'value', ['a', 'b']));
    assert.ok(fake.add({}, 'value', ['a', 'b']));
    assert.equal(warnings.messages.length, search ? 1 : 0);
    if (search) assert.match(warnings.messages[0], /ignoring out-of-range URL value/);
  });
}


test('real lil-gui maps the third sparse option to numeric ID six', async () => {
  const gui = await realGUI();
  const state = { Pattern: 6 };
  const controller = gui.add(state, 'Pattern',
    enumChoices(['Cubic', 'Octet Truss', 'Shells'], [0, 1, 6]));
  assert.equal(controller.getValue(), 6);
  assert.equal(controller.$select.selectedIndex, 2);
  controller.setValue(0);
  assert.equal(controller.$select.selectedIndex, 0);
  controller.$select.selectedIndex = 2;
  controller.$select.dispatch('change');
  assert.equal(state.Pattern, 6);
});

test('the deep-link wrapper exposes the real folder title', async () => {
  const raw = await realGUI();
  const gui = new DeepLinkGUI(raw);
  try { assert.equal(gui.titleElement, raw.$title); } finally { raw.destroy(); }
});
