import assert from 'node:assert/strict';
import {test} from 'node:test';
import init from '../generated/holosphere_wasm.js';
import {EFFECT_IDENTITIES} from '../generated/engine_contract.mjs';
import {SHADER_DOCUMENT_EFFECTS} from '../src/effects/effect_roster.js';
import {makeHarness} from './helpers/effect_gui_harness.js';
import {restoreDocumentAfterEach} from './helpers/fake_dom.js';

restoreDocumentAfterEach();
const module = await init();
const engine = new module.HolosphereEngine();
const catalog = JSON.parse(module.ShaderChainBindings.getShaderChainCatalog());
engine.setResolution(96, 20);

function build(effect) {
  assert.equal(engine.setEffect(effect), module.EffectSetResult.INSTALLED);
  const params = engine.getParameterDefinitions();
  const h = makeHarness({params, catalog, engineValues: params.map(p => p.value),
    presetCount: engine.getPresetCount()});
  h.panel.build();
  return h;
}

const shown = control => control.domElement.style.display !== 'none';
const visible = h => h.gui().controllers.filter(c => c.folder && shown(c));
const accessibleName = c => (c.$select ?? c.$input ?? c.$button).getAttribute('aria-label');
const fields = (h, folder) => visible(h).filter(c => c.folder === folder).map(c => c.property);
function choose(h, name, option) {
  const controller = h.gui().ctrl(name);
  assert.ok(Object.hasOwn(controller.args[0], option), name + ' offers ' + option);
  controller.setValue(controller.args[0][option]);
}

test('Knotwork follows live presets without losing engine order or writing defaults', () => {
  const h = build('Knotwork');
  const names = h.state.params.map(p => p.name);
  const panel = h.panel.active();
  for (let index = 0; index < engine.getPresetCount(); index++) {
    assert.ok(engine.selectPreset(index));
    h.state.params = engine.getParameterDefinitions();
    h.state.engineValues = engine.getParamValues();
    h.state.presetIndex = index;
    h.panel.sync();
    const choice = name => {
      const p = h.state.params.find(p => p.name === name);
      return p.options[p.value];
    };
    assert.equal(h.panel.active(), panel);
    assert.deepEqual(panel.paramNames, names);
    const type = choice('Palette Type');
    const palette = fields(h, 'Palette');
    assert.equal(palette.includes('Palette Name'), ['procedural', 'mutating'].includes(type));
    assert.equal(palette.includes('Palette Name B'), type === 'mutating');
    assert.equal(palette.includes('Palette Mode'), type === 'cycling-generated');
    assert.equal(palette.includes('Palette Harmony'), type === 'generated');
    assert.equal(palette.includes('Palette Diversity'), type === 'cycling-generated' && choice('Palette Mode') === 'journey');
    assert.equal(shown(h.gui().ctrl('coordinate.Repeats')), choice('coordinate.read') !== 'identity');
    assert.equal(shown(h.gui().ctrl('Seed')), choice('symmetry') === 'random');
    assert.ok(!shown(h.gui().ctrl('Ribbon Border')));
  }
  assert.ok(h.writes.every(write => !/^(engine|worker):/.test(write)));
});

test('hiding a focused shader row moves focus to the nearest visible title', () => {
  const h = build('Knotwork');
  h.panel.mount();
  const palette = h.panel.active().stageFolders.get('Palette');
  choose(h, 'Palette Type', 'mutating');
  h.state.focused = h.gui().ctrl('Palette Name B').$select;
  choose(h, 'Palette Type', 'gradient');
  assert.equal(document.activeElement, palette.titleElement);
  assert.deepEqual(palette.titleElement.focusOptions, {preventScroll: true});
  for (const title of [false, true]) {
    choose(h, 'Palette Type', 'gradient');
    h.state.focused = title ? h.panel.active().stageFolders.get('Gradient start').titleElement
      : h.gui().ctrl(fields(h, 'Gradient start')[0]).$input;
    choose(h, 'Palette Type', 'procedural');
    assert.deepEqual(h.gui().titleElement.focusOptions, {preventScroll: true});
  }
  assert.equal(h.gui().titleElement.focusCalls, 2);
});

test('a shader rebuild falls back to the panel title when the matching control is hidden', () => {
  for (const title of [false, true]) {
    const h = build('Knotwork');
    h.panel.mount();
    choose(h, 'Palette Type', title ? 'gradient' : 'mutating');
    h.state.focused = title ? h.panel.active().stageFolders.get('Gradient start').titleElement
      : h.gui().ctrl('Palette Name B').$select;
    const type = h.state.params.find(p => p.name === 'Palette Type');
    type.requestedValue = type.options.indexOf('procedural');
    h.state.generation++;
    h.panel.sync();
    const row = h.gui().ctrl('Palette Name B');
    assert.ok(!shown(row));
    assert.equal(row.$select.focusCalls, 0);
    assert.equal(document.activeElement, h.gui().titleElement);
  }
});

test('palette edits reveal only the settings used by the chosen recipe', () => {
  const h = build('Knotwork');
  const palette = () => fields(h, 'Palette');
  choose(h, 'Palette Type', 'procedural');
  assert.deepEqual(palette(), ['Palette Type', 'Palette Name', 'Palette Chroma']);
  choose(h, 'Palette Type', 'mutating');
  assert.deepEqual(palette(), ['Palette Type', 'Palette Name', 'Palette Name B', 'Palette Mutation', 'Palette Chroma']);
  choose(h, 'Palette Type', 'gradient');
  assert.equal(fields(h, 'Gradient start').length, 3);
  choose(h, 'Palette Type', 'generated');
  assert.ok(!shown(h.gui().folders.find(folder => folder.name === 'Gradient start')));
  choose(h, 'Palette Harmony', 'triadic');
  assert.ok(!palette().includes('Palette Spread'));
  choose(h, 'Palette Harmony', 'analogous');
  assert.ok(palette().includes('Palette Spread'));
  choose(h, 'Palette Type', 'cycling-generated');
  choose(h, 'Palette Mode', 'journey');
  assert.ok(palette().includes('Palette Contrast'));
  choose(h, 'Palette Mode', 'triadic');
  assert.ok(!palette().includes('Palette Contrast'));
  choose(h, 'Brightness Envelope', 'none');
  assert.ok(!shown(h.gui().ctrl('Brightness Top')));
  for (const gap of [0, 0.5, 0]) {
    h.gui().ctrl('Mapping Gap').setValue(gap);
    assert.equal(shown(h.gui().ctrl('Mapping Gap Mode')), gap !== 0);
    assert.equal(shown(h.gui().ctrl('Mapping Gap Profile')), gap !== 0);
  }
  choose(h, 'Phase Motion', 'sine');
  for (const depth of [0, 0.5, 0]) {
    h.gui().ctrl('Phase Oscillation Depth').setValue(depth);
    assert.equal(shown(h.gui().ctrl('Phase Oscillation Speed')), depth !== 0);
  }
  choose(h, 'Phase Motion', 'continuous');
  assert.ok(!shown(h.gui().ctrl('Phase Oscillation Depth')));
  assert.ok(shown(h.gui().ctrl('Phase Oscillation Speed')));
});

test('coordinate and face choices follow source edits and worker selectors', () => {
  const h = build('Knotwork');
  choose(h, 'coordinate.read', 'identity');
  choose(h, 'output', 'cell-glow');
  const read = h.state.params.find(p => p.name === 'coordinate.read');
  assert.equal(h.gui().ctrl('coordinate.read').args[0].depth, read.options.indexOf('depth'));
  assert.ok(!Object.hasOwn(h.gui().ctrl('coordinate.read').args[0], 'segment'));
  choose(h, 'coordinate.read', 'depth');
  assert.equal(h.gui().ctrl('coordinate.Repeats').args[2], 1);
  assert.ok(shown(h.gui().ctrl('coordinate.spacing')));
  h.state.ownsDisplay = true;
  const stream = h.state.params.map(p => p.value);
  h.state.segmentValues = stream;
  for (const [name, option] of [['solid', 'truncated-cuboctahedron'], ['output', 'ribbons'],
    ['coordinate.read', 'segment'], ['Palette Type', 'mutating']]) {
    const i = h.state.params.findIndex(p => p.name === name);
    stream[i] = h.state.params[i].options.indexOf(option);
  }
  h.panel.sync();
  assert.equal(h.gui().ctrl('middle-curve').label, '6-sided curve');
  assert.match(accessibleName(h.gui().ctrl('middle-curve')), /6-sided curve/);
  assert.ok(!shown(h.gui().ctrl('coordinate.spacing')));
  assert.ok(shown(h.gui().ctrl('Palette Name B')));
});

test('spiral center rows follow the coordinate system', () => {
  const h = build(EFFECT_IDENTITIES.find(({id}) => id === 'kaleidoscope-hex-oil').display_name);
  const centers = () => ['Center Azimuth', 'Center Polar Angle'].map(name => shown(h.gui().ctrl(name)));
  choose(h, 'coordinate-system', 'plane');
  assert.deepEqual(centers(), [false, false]);
  choose(h, 'coordinate-system', 'equirectangular');
  assert.deepEqual(centers(), [true, true]);
});

test('modulation layers independently follow amount, source and admissible ranges', () => {
  const h = build('Involution');
  const amount = h.gui().ctrl('modulate.modulation-amount');
  const other = fields(h, 'Modulation 1');
  choose(h, 'modulate.modulation-mechanic', 'hue-rotation');
  amount.setValue(0);
  assert.deepEqual(fields(h, 'Modulation 2'), ['modulate.modulation-enabled', amount.property]);
  amount.setValue(2);
  assert.deepEqual(Object.keys(h.gui().ctrl('modulate.modulation-mechanic').args[0]), ['hue-rotation']);
  amount.setValue(0.5);
  choose(h, 'modulate.modulation-mechanic', 'opacity');
  assert.deepEqual(amount.paramRange, [0, 1]);
  choose(h, 'modulate.modulation-enabled', 'disabled');
  assert.deepEqual(fields(h, 'Modulation 2'), ['modulate.modulation-enabled']);
  assert.deepEqual(fields(h, 'Modulation 1'), other);
});

test('single noise requires simplex and zero contrast on its layer', () => {
  const h = build('Elemental');
  for (const [name, value] of [
    ['modulation-enabled', 'enabled'], ['modulation-amount', 0.5], ['modulation-source', 'noise'],
    ['pattern-noise-variant', 'octave-contour'], ['pattern-noise-basis', 'simplex'], ['pattern-contrast', 1],
  ]) {
    const control = h.gui().ctrl('modulate.' + name);
    const setting = typeof value === 'string' ? control.args[0][value] : value;
    assert.equal(engine.setParameter(control.property, setting), module.ParamSetResult.APPLIED, name);
  }
  h.state.params = engine.getParameterDefinitions();
  h.state.engineValues = engine.getParamValues();
  h.state.generation++;
  h.panel.sync();
  const variant = 'modulate.pattern-noise-variant';
  const {options} = h.state.params.find(p => p.name === variant);
  const choices = () => ({...h.gui().ctrl(variant).args[0]});
  assert.deepEqual(choices(), {'octave-contour': options.indexOf('octave-contour')});
  h.gui().ctrl('modulate.pattern-contrast').setValue(0);
  assert.equal(choices()['configured-single'], options.indexOf('configured-single'));
  choose(h, 'modulate.pattern-noise-basis', 'fbm3');
  assert.deepEqual(choices(), {'octave-contour': options.indexOf('octave-contour')});
  choose(h, 'modulate.pattern-noise-basis', 'simplex');
  assert.equal(choices()['configured-single'], options.indexOf('configured-single'));
});

test('every promoted preset presents usable selectors and keeps inactive rows out of view', () => {
  const checked = new Set();
  for (const {id, display_name: name} of EFFECT_IDENTITIES) {
    if (!SHADER_DOCUMENT_EFFECTS.includes(id)) continue;
    const h = build(name);
    checked.add(id);
    for (let index = 0; index < Math.max(1, engine.getPresetCount()); index++) {
      if (index) assert.ok(engine.selectPreset(index));
      h.state.params = engine.getParameterDefinitions();
      h.state.engineValues = engine.getParamValues();
      h.state.generation++;
      h.panel.sync();
      const controls = visible(h);
      assert.ok(controls.length, name);
      assert.ok(controls.every(c => !c.isReadonly), name);
      const accessibleNames = new Set();
      for (const c of controls) {
        const accessible = accessibleName(c);
        assert.ok(accessible.toLowerCase().includes(c.label.toLowerCase()), `${name}: ${accessible} lacks ${c.label}`);
        assert.ok(!accessible.includes('.'), `${name}: ${accessible} is an engine id`);
        assert.ok(!accessibleNames.has(accessible), `${name}: duplicate ${accessible}`);
        accessibleNames.add(accessible);
      }
      assert.deepEqual(new Set(h.gui().folders.filter(shown).map(folder => folder.name)),
        new Set(controls.map(c => c.folder)));
      for (const c of controls.filter(c => c.isEnum)) {
        const original = c.getValue();
        const options = Object.values(c.args[0]);
        const key = name + ' ' + index + ' ' + c.property;
        assert.ok(options.includes(original), key);
        for (const value of options) {
          assert.equal(engine.setParameter(c.property, value), module.ParamSetResult.APPLIED, key + ' ' + value);
          assert.equal(engine.setParameter(c.property, original), module.ParamSetResult.APPLIED, key);
        }
      }
    }
    h.panel.destroy();
  }
  assert.deepEqual(checked, new Set(SHADER_DOCUMENT_EFFECTS));
});
