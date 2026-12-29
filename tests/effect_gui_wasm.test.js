import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import createModule from '../generated/holosphere_wasm.js';
import { createEffectGui } from '../src/ui/effect_gui.js';
import { GUI } from '../src/ui/gui.js';
import { AppState, URLSync, roundUrlNumber } from '../src/app/state.js';
import { formatExportParams } from '../src/shared/export_params.js';
import { selectorControlValue } from '../src/effects/param_sync.js';
import { fakeGui } from './helpers/fake_gui.js';
import { fakeElement, urlWindow } from './helpers/fake_dom.js';

const compiled = await WebAssembly.compile(
  readFileSync(new URL('../generated/holosphere_wasm.wasm', import.meta.url)),
);

function loadEngineModule() {
  return createModule({
    print: () => {},
    instantiateWasm(imports, onInstance) {
      const instance = new WebAssembly.Instance(compiled, imports);
      onInstance(instance, compiled);
      return instance.exports;
    },
  });
}

function realEngineDeps(module, engine, win, { onWrite = () => {}, warnings }) {
  return {
    engine: {
      getParameterDefinitions: () => engine.getParameterDefinitions(),
      paramGeneration: () => engine.getParamGeneration(),
      paramValues: () => engine.getParamValues(),
      setParam: (name, value) => {
        const accepted = engine.setParameter(name, value) === module.ParamSetResult.APPLIED;
        onWrite({ name, value, accepted });
        return accepted;
      },
      setAnimationsPaused: (value) => engine.setAnimationsPaused(value),
      animationsPaused: () => engine.getAnimationsPaused(),
      getPresetCount: () => engine.getPresetCount(),
      getPresetIndex: () => engine.getPresetIndex(),
      synchronizePreset: (index) => engine.getPresetIndex() === index || engine.synchronizePreset(index),
      selectPreset: (index) => engine.selectPreset(index),
    },
    segments: { ownsDisplay: () => false, paramValues: () => null, setParam: () => {} },
    host: {
      logWarn: (...args) => warnings.push(args),
      createGui: () => new GUI(fakeGui('widgets'), 'fx', null, win),
      container: () => fakeElement('div'), isMobile: () => false,
      applyEffect: () => {}, dragTarget: fakeElement('window'),
    },
  };
}

function openPanel(module, effect, {url = 'https://example.test/?effect=' + effect,
  warnings = [], onWrite, engine: overrides} = {}) {
  const engine = new module.HolosphereEngine();
  assert.notEqual(engine.setResolution(96, 20), module.ResolutionSetResult.UNSUPPORTED, '96x20');
  const win = urlWindow(url);
  const sync = new URLSync(new AppState({effect}), ['effect'], {}, win);
  const deps = realEngineDeps(module, engine, win, {warnings, onWrite});
  Object.assign(deps.engine, overrides);
  const panel = createEffectGui(deps);
  const build = () => {
    assert.equal(engine.setEffect(effect), module.EffectSetResult.INSTALLED, effect);
    panel.build();
  };
  const load = () => {
    build();
    panel.applyAnimationPause();
  };
  const dispose = () => {
    panel.destroy();
    sync.dispose();
    engine.delete();
  };
  return {engine, win, sync, panel, deps, build, load, dispose};
}

const GENERATOR_SCENARIOS = [
  {name: 'raw', raw: true, accepted: false, identity: false},
  {name: 'companions', raw: true, accepted: true, identity: false},
  {name: 'accepted', raw: false, accepted: true, identity: false},
  {name: 'identity raw', raw: true, accepted: false, identity: true},
  {name: 'identity accepted', raw: false, accepted: true, identity: true},
];

for (const scenario of GENERATOR_SCENARIOS) {
  test(`Mobius generator URL hydration settles before canonicalization (${scenario.name})`, async () => {
    const module = await loadEngineModule();
    const target = {'Spin X': 1.25, 'Spin Y': -0.5, 'Spin Z': 0,
      'Push X': 2, 'Push Y': -0.25, 'Push Z': 0.75};
    if (scenario.identity) for (const name of Object.keys(target)) target[name] = 0;
    const url = new URL('https://example.test/?effect=MobiusGrid');
    for (const [name, value] of Object.entries(target)) {
      if (scenario.raw) url.searchParams.set(`fx.${name}`, value);
      if (scenario.accepted) url.searchParams.set(`fx.__accepted.${name}`, value);
    }
    const writes = [];
    const warnings = [];
    const {engine, win, sync, panel, build, dispose} = openPanel(module, 'MobiusGrid', {
      url, onWrite: (write) => writes.push(write), warnings,
    });
    try {
      build();
      panel.mount();
      sync.flush();
      assert.deepEqual(warnings, []);
      const actual = Object.fromEntries(engine.getParameterDefinitions()
        .filter((parameter) => Object.hasOwn(target, parameter.name))
        .map((parameter) => [parameter.name, parameter.acceptedValue]));
      assert.deepEqual(actual, target);
      const generatorWrites = writes.filter(({name}) => Object.hasOwn(target, name));
      assert.equal(generatorWrites.length, Object.keys(target).length * (scenario.raw && scenario.accepted ? 2 : 1));
      assert.ok(generatorWrites.every(({accepted}) => accepted));
      const stored = (key) => {
        const text = win.location.searchParams.get(key);
        assert.notEqual(text, null, `${key} is missing from the canonical URL`);
        return Number(text);
      };
      for (const [name, value] of Object.entries(target)) {
        if (scenario.raw) assert.equal(stored(`fx.${name}`), value);
        assert.equal(stored(`fx.__accepted.${name}`), value);
      }
    } finally {
      dispose();
    }
  });
}

test('a paused deep link reflects the engine selector after a refused enum write', async () => {
  const module = await loadEngineModule();
  const name = 'displace.term-1-l';
  const url = new URL('https://example.test/?effect=GridWarp&fx.pause=true');
  url.searchParams.set(`fx.${name}`, '0');
  const writes = [];
  const {engine, panel, build, dispose} = openPanel(module, 'GridWarp', {
    url, onWrite: (write) => writes.push(write),
  });
  try {
    build();
    assert.deepEqual(writes.filter((write) => write.name === name), [{name, value: 0, accepted: false}]);
    panel.applyAnimationPause();
    assert.equal(engine.getAnimationsPaused(), true);

    const definition = engine.getParameterDefinitions().find((parameter) => parameter.name === name);
    const expected = selectorControlValue(definition);
    assert.notEqual(expected, 0);
    assert.equal(panel.active().controllerByName.get(name).getValue(), expected);
  } finally {
    dispose();
  }
});

test('a paused segmented preset updates sliders and Export before the worker reply', async () => {
  const module = await loadEngineModule();
  const engine = new module.HolosphereEngine();
  const deps = realEngineDeps(module, engine, urlWindow('https://example.test/'), { warnings: [] });
  deps.segments.ownsDisplay = () => true;
  let copied;
  deps.host.copyText = async text => { copied = text; return true; };
  const panel = createEffectGui(deps);
  try {
    engine.setResolution(96, 20);
    engine.setEffect('AlienBrain');
    panel.build();
    const speed = panel.active().controllerByName.get('Speed');
    speed.setValue(0.01);
    const actions = new Map(panel.active().actions.focusTargets());
    actions.get('presetIndex').setValue(1);
    assert.equal(engine.getAnimationsPaused(), true);
    const params = engine.getParameterDefinitions();
    const values = engine.getParamValues();
    assert.equal(speed.getValue(), values[params.findIndex(p => p.name === 'Speed')]);
    await actions.get('export').object.export();
    assert.equal(copied, formatExportParams(params, values));
  } finally {
    panel.destroy();
    engine.delete();
  }
});

test('HyperLattice pattern defaults replace edited values across URL reload', async () => {
  const module = await loadEngineModule();
  const {engine, win, sync, panel, load, dispose} = openPanel(module, 'HyperLattice');
  const accepted = () => Object.fromEntries(engine.getParameterDefinitions()
    .filter(p => !p.readonly).map(p => [p.name, p.acceptedValue]));
  try {
    load();
    const controls = panel.active().controllerByName;
    controls.get('Cell Size').setValue(1.7);
    const edited = accepted()['Cell Size'];
    sync.flush();
    assert.equal(win.location.searchParams.get('fx.Cell Size'), '1.7');
    controls.get('Pattern').setValue(1);
    panel.sync();
    sync.flush();
    const expected = accepted();
    assert.notEqual(expected['Cell Size'], edited);
    assert.equal(win.location.searchParams.has('fx.Cell Size'), false);
    assert.equal(Number(win.location.searchParams.get('fx.__accepted.Cell Size')), roundUrlNumber(expected['Cell Size']));
    panel.destroy();
    load();
    assert.deepEqual(accepted(), expected);
  } finally {
    dispose();
  }
});

test('an IslamicStars link restores the selected solid and preset navigation', async () => {
  const module = await loadEngineModule();
  const warnings = [];
  const {engine, sync, panel, load, dispose} = openPanel(module, 'IslamicStars', {warnings});
  try {
    load();
    const initial = engine.getPresetIndex();
    assert.equal(panel.movePreset(1), true);
    const selected = engine.getPresetIndex();
    assert.notEqual(selected, initial);
    sync.flush();
    panel.destroy();
    load();
    assert.equal(engine.getPresetIndex(), selected);
    assert.equal(panel.active().actions.displayedPresetIndex(), selected);
    assert.equal(engine.getAnimationsPaused(), true);
    assert.equal(panel.movePreset(-1), true);
    assert.equal(engine.getPresetIndex(), initial);
    assert.deepEqual(warnings, []);
  } finally {
    dispose();
  }
});

test('preset values survive URL reload after flushed or pending parameter edits', async () => {
  const module = await loadEngineModule();
  const warnings = [];
  for (const mode of ['pending', 'flushed', 'drag', 'refused']) {
    const {engine, sync, panel, deps, load, dispose} = openPanel(module, 'AlienBrain', {
      warnings, engine: mode === 'refused' ? {selectPreset: () => false} : {},
    });
    const speed = () => engine.getParameterDefinitions()
      .find((parameter) => parameter.name === 'Speed').acceptedValue;
    const reload = () => {
      panel.destroy();
      load();
    };
    try {
      load();
      const slider = panel.active().controllerByName.get('Speed');
      if (mode === 'drag' || mode === 'refused')
        slider.domElement.dispatch('pointerdown', { isPrimary: true, button: 0, pointerId: 1 });
      slider.setValue(0.01);
      const edited = speed();
      if (mode === 'flushed') sync.flush();
      new Map(panel.active().actions.focusTargets()).get('presetIndex').setValue(1);
      const selected = engine.getPresetIndex();
      const presetSpeed = speed();
      if (mode === 'refused') assert.equal(presetSpeed, edited);
      else assert.notEqual(presetSpeed, edited);
      deps.host.dragTarget.dispatch('pointerup', { pointerId: 1 });
      sync.flush();
      reload();
      assert.equal(engine.getPresetIndex(), selected);
      assert.equal(speed(), presetSpeed);

      panel.active().controllerByName.get('Speed').setValue(0.02);
      const editedSpeed = speed();
      assert.notEqual(editedSpeed, presetSpeed);
      sync.flush();
      reload();
      assert.equal(engine.getPresetIndex(), selected);
      assert.equal(speed(), editedSpeed);
    } finally {
      dispose();
    }
    assert.deepEqual(warnings, []);
  }
});

test('URL numbers resolve every implicit slider step in live effect ranges', async () => {
  const module = await loadEngineModule();
  const engine = new module.HolosphereEngine();
  let checked = 0;
  try {
    for (const resolution of [[96, 20], [288, 144]]) {
      assert.notEqual(engine.setResolution(...resolution), module.ResolutionSetResult.UNSUPPORTED, resolution.join('x'));
      for (const effect of Object.keys(engine.getEffectSizes())) {
        assert.equal(engine.setEffect(effect), module.EffectSetResult.INSTALLED, effect);
        for (const param of engine.getParameterDefinitions()) {
          if (param.readonly || typeof param.value !== 'number' || param.step === 1 || param.options || !(param.max > param.min)) continue;
          const step = (param.max - param.min) / 1000;
          const seen = new Set(Array.from({ length: 1001 }, (_, k) =>
            String(roundUrlNumber(param.min + k * step))));
          assert.equal(seen.size, 1001, `${resolution.join("x")}/${effect}.${param.name} loses URL slider steps`);
          checked++;
        }
      }
    }
    assert.ok(checked > 0, 'no float slider ranges checked');
  } finally {
    engine.delete();
  }
});
