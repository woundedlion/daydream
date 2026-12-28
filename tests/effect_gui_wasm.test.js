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
    const engine = new module.HolosphereEngine();
    assert.notEqual(engine.setResolution(96, 20), module.ResolutionSetResult.UNSUPPORTED, '96x20');
    assert.equal(engine.setEffect('MobiusGrid'), module.EffectSetResult.INSTALLED, 'MobiusGrid');
    const target = {'Spin X': 1.25, 'Spin Y': -0.5, 'Spin Z': 0,
      'Push X': 2, 'Push Y': -0.25, 'Push Z': 0.75};
    if (scenario.identity) for (const name of Object.keys(target)) target[name] = 0;
    const url = new URL('https://example.test/?effect=MobiusGrid');
    for (const [name, value] of Object.entries(target)) {
      if (scenario.raw) url.searchParams.set(`fx.${name}`, value);
      if (scenario.accepted) url.searchParams.set(`fx.__accepted.${name}`, value);
    }
    const win = urlWindow(url);
    const sync = new URLSync(new AppState({effect: 'MobiusGrid'}), ['effect'], {}, win);
    const writes = [];
    const warnings = [];
    const panel = createEffectGui(realEngineDeps(module, engine, win, {
      onWrite: (write) => writes.push(write), warnings,
    }));
    try {
      panel.build();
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
      panel.destroy();
      sync.dispose();
      engine.delete();
    }
  });
}

test('a paused deep link reflects the engine selector after a refused enum write', async () => {
  const module = await loadEngineModule();
  const engine = new module.HolosphereEngine();
  const name = 'displace.term-1-l';
  const url = new URL('https://example.test/?effect=GridWarp&fx.pause=true');
  url.searchParams.set(`fx.${name}`, '0');
  const writes = [];
  const win = urlWindow(url);
  const sync = new URLSync(new AppState({ effect: 'GridWarp' }), ['effect'], {}, win);
  const panel = createEffectGui(realEngineDeps(module, engine, win, {
    onWrite: (write) => writes.push(write), warnings: [],
  }));
  try {
    assert.notEqual(engine.setResolution(96, 20), module.ResolutionSetResult.UNSUPPORTED);
    assert.equal(engine.setEffect('GridWarp'), module.EffectSetResult.INSTALLED);
    panel.build();
    assert.deepEqual(writes.filter((write) => write.name === name), [{name, value: 0, accepted: false}]);
    panel.applyAnimationPause();
    assert.equal(engine.getAnimationsPaused(), true);

    const definition = engine.getParameterDefinitions().find((parameter) => parameter.name === name);
    const expected = selectorControlValue(definition);
    assert.notEqual(expected, 0);
    assert.equal(panel.active().controllerByName.get(name).getValue(), expected);
  } finally {
    panel.destroy();
    sync.dispose();
    engine.delete();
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
    assert.equal(deps.segments.paramValues(), null);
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
  const engine = new module.HolosphereEngine();
  const win = urlWindow('https://example.test/?effect=HyperLattice');
  const sync = new URLSync(new AppState({ effect: 'HyperLattice' }), ['effect'], {}, win);
  const panel = createEffectGui(realEngineDeps(module, engine, win, { warnings: [] }));
  const accepted = () => Object.fromEntries(engine.getParameterDefinitions()
    .filter(p => !p.readonly).map(p => [p.name, p.acceptedValue]));
  const load = () => {
    assert.equal(engine.setEffect('HyperLattice'), module.EffectSetResult.INSTALLED);
    panel.build();
    panel.applyAnimationPause();
  };
  try {
    engine.setResolution(96, 20);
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
    panel.destroy();
    sync.dispose();
    engine.delete();
  }
});

test('an IslamicStars link restores the selected solid and preset navigation', async () => {
  const module = await loadEngineModule();
  const engine = new module.HolosphereEngine();
  const win = urlWindow('https://example.test/?effect=IslamicStars');
  const sync = new URLSync(new AppState({ effect: 'IslamicStars' }), ['effect'], {}, win);
  const warnings = [];
  const panel = createEffectGui(realEngineDeps(module, engine, win, { warnings }));
  const load = () => {
    assert.equal(engine.setEffect('IslamicStars'), module.EffectSetResult.INSTALLED);
    panel.build();
    panel.applyAnimationPause();
  };
  try {
    engine.setResolution(96, 20);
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
    panel.destroy();
    sync.dispose();
    engine.delete();
  }
});

test('preset values survive URL reload after flushed or pending parameter edits', async () => {
  const module = await loadEngineModule();
  const warnings = [];
  for (const mode of ['pending', 'flushed', 'drag', 'refused']) {
    const win = urlWindow('https://example.test/?effect=AlienBrain');
    const sync = new URLSync(new AppState({ effect: 'AlienBrain' }), ['effect'], {}, win);
    const engine = new module.HolosphereEngine();
    assert.notEqual(engine.setResolution(96, 20), module.ResolutionSetResult.UNSUPPORTED, '96x20');
    assert.equal(engine.setEffect('AlienBrain'), module.EffectSetResult.INSTALLED, 'AlienBrain');
    const deps = realEngineDeps(module, engine, win, { warnings });
    if (mode === 'refused') deps.engine.selectPreset = () => false;
    const panel = createEffectGui(deps);
    const speed = () => engine.getParameterDefinitions()
      .find((parameter) => parameter.name === 'Speed').acceptedValue;
    const reload = () => {
      panel.destroy();
      assert.equal(engine.setEffect('AlienBrain'), module.EffectSetResult.INSTALLED, 'AlienBrain');
      panel.build();
      panel.applyAnimationPause();
    };
    try {
      panel.build();
      panel.applyAnimationPause();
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
      panel.destroy();
      sync.dispose();
      engine.delete();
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
