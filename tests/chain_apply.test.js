// Tests for src/workbench/shader/chain_apply.js, which applies a compiled chain
// document to the chain engine: setShaderChain, then the preset values by
// parameter id, then the GUI resync and repaint.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyChainDocument, resolveParameterWrite, writeChainParameters } from '../src/workbench/shader/chain_apply.js';

import {
  FakeChainEngine, ParamSetResult,
} from './helpers/fake_engine.js';

const sparseDefinitions = [{name: 'speed'}, {name: 'mode', options: ['One', 'Six'], optionValues: [1, 6]}];

test('parameter writes refuse nonnumeric values', () => {
  const definitions = sparseDefinitions;
  for (const value of [null, undefined, true, {}, NaN, Infinity, -Infinity])
    assert.match(resolveParameterWrite(definitions, 'speed', value), /no numeric value/);
});

test('parameter writes refuse unknown option labels', () => {
  const definitions = sparseDefinitions;
  assert.match(resolveParameterWrite(definitions, 'speed', '1'), /no option/);
});

test('parameter writes preserve numeric values', () => {
  const definitions = sparseDefinitions;
  assert.deepEqual(resolveParameterWrite(definitions, 'speed', 1), {name: 'speed', stored: 1});
});

test('parameter writes resolve sparse option labels', () => {
  const definitions = sparseDefinitions;
  assert.deepEqual(resolveParameterWrite(definitions, 'mode', 'Six'), {name: 'mode', stored: 6});
});

test('parameter writes refuse sparse numeric gaps', () => {
  const definitions = sparseDefinitions;
  assert.match(resolveParameterWrite(definitions, 'mode', 2), /no option value/);
});

const MODULE = { ParamSetResult };

test('plain transition writes preserve enum blend endpoints, weights, and scalar values', () => {
  const calls = [];
  const engine = {getShaderChainBindings: () => ({
    setShaderChainTransitionParameters(writes) {
      calls.push(writes);
      return ParamSetResult.APPLIED;
    },
    delete() {},
  })};
  const render = (to) => writeChainParameters(engine, MODULE, sparseDefinitions,
    [['mode', {from: 'One', to, mix: 0.25}], ['speed', 0.5]], {transition: true});

  assert.deepEqual(render('Six'), {refusal: null, code: null});
  assert.deepEqual(calls, [[
    {name: 'mode', value: {from: 1, to: 6, mix: 0.25}},
    {name: 'speed', value: 0.5},
  ]]);
  assert.match(render('Missing').refusal, /"mode" has no option "Missing"/);
  assert.equal(calls.length, 1);
});

test('only admitted seeks clear the previous frame after a transition or segue write', () => {
  for (const envelope of [undefined, {opacity: 0.25, heightScale: 1}, {opacity: 1, heightScale: 0.5}]) {
    const calls = [];
    let result = ParamSetResult.APPLIED;
    const method = envelope ? 'setShaderChainSegueParameters' : 'setShaderChainTransitionParameters';
    const engine = {getShaderChainBindings: () => ({
      [method]() { calls.push('write'); return result; },
      clearShaderChainHistory() { calls.push('clear'); },
      delete() {},
    })};
    const frame = (seek) => writeChainParameters(engine, MODULE, sparseDefinitions,
      [['speed', 0.5]], {transition: true, envelope, seek});
    assert.equal(frame(true).code, null);
    assert.deepEqual(calls, ['write', 'clear']);
    assert.equal(frame(false).code, null);
    result = ParamSetResult.NO_EFFECT;
    assert.equal(frame(true).code, result);
    assert.deepEqual(calls, ['write', 'clear', 'write', 'write']);
  }
});

test('source morph writes encode both authored endpoint maps in the atomic preview batch', () => {
  let batch;
  const engine = {getShaderChainBindings: () => ({
    setShaderChainSourceMorphParameters(writes, morph) {
      batch = {writes, morph};
      return ParamSetResult.APPLIED;
    },
    delete() {},
  })};
  const sourceMorph = {instance: 'sample', evaluation: 2, duration: 8, easing: 'LINEAR',
    from: {'sample.mode': 'Six', 'sample.scale': 1},
    to: {'sample.mode': 'Six', 'sample.scale': 8}};
  const definitions = [{name: 'sample.mode', options: ['One', 'Six'], optionValues: [1, 6]},
    {name: 'sample.scale'}, {name: 'camera.wander'}];
  const entries = [['sample.scale', 2], ['camera.wander', 0.5]];
  assert.deepEqual(writeChainParameters(engine, MODULE, definitions, entries, {transition: true, sourceMorph, seek: true}),
    {refusal: null, code: null});
  assert.deepEqual(batch, {
    writes: [{name: 'sample.scale', value: 2}, {name: 'camera.wander', value: 0.5}],
    morph: {...sourceMorph, from: {'sample.mode': 6, 'sample.scale': 1},
      to: {'sample.mode': 6, 'sample.scale': 8}, snap: true},
  });
  batch = undefined;
  const invalid = {...sourceMorph, to: {'sample.mode': 'Missing'}};
  assert.match(writeChainParameters(engine, MODULE, definitions, entries, {transition: true, sourceMorph: invalid}).refusal,
    /has no option "Missing"/);
  assert.equal(batch, undefined);
});

test('a preview frame admits all modulation endpoints in one write', () => {
  const definitions = [
    {name: 'hue.source', options: ['Noise', 'Displacement'], optionValues: [0, 6]},
    {name: 'hue.amount'}, {name: 'lift.amount'}, {name: 'sample.scale'},
  ];
  const hue = {instance: 'hue', mix: 0.25, from: {'hue.source': 'Noise', 'hue.amount': 0.25},
    to: {'hue.source': 'Displacement', 'hue.amount': 2}};
  const lift = {instance: 'lift', mix: 0.75, from: {'lift.amount': 0.5}, to: {'lift.amount': 1}};
  const source = {instance: 'sample', evaluation: 2, duration: 8, easing: 'LINEAR',
    from: {'sample.scale': 1}, to: {'sample.scale': 2}};
  const calls = [];
  const engine = {getShaderChainBindings: () => ({
    setShaderChainMorphParameters(...args) { calls.push(args); return ParamSetResult.APPLIED; },
    delete() {},
  })};
  const write = (layers, sourceMorph) => writeChainParameters(engine, MODULE, definitions, [['sample.scale', 1.25]],
    {transition: true, sourceMorph, modulationMorphs: layers, seek: true});
  assert.deepEqual(write([hue, lift], source), {refusal: null, code: null});
  assert.deepEqual(calls[0], [[{name: 'sample.scale', value: 1.25}], {...source, snap: true}, [
    {...hue, from: {'hue.source': 0, 'hue.amount': 0.25}, to: {'hue.source': 6, 'hue.amount': 2}, snap: true},
    {...lift, snap: true},
  ]]);
  assert.deepEqual(write([hue]), {refusal: null, code: null});
  assert.equal(calls[1][1], null);
  assert.match(write([hue, {...lift, to: {'missing.amount': 1}}], source).refusal, /missing.amount/);
  assert.equal(calls.length, 2);
});

test('a palette morph encodes both authored recipes with the source and modulation batch', () => {
  const definitions = [
    {name: 'colorize.palette-type', options: ['Procedural', 'Gradient'], optionValues: [2, 3]},
    {name: 'colorize.palette-name'},
  ];
  const palette = {
    instance: 'colorize', mix: 0.75,
    from: {'colorize.palette-type': 'Gradient', 'colorize.palette-name': 23},
    to: {'colorize.palette-type': 'Procedural', 'colorize.palette-name': 17},
  };
  const calls = [];
  const engine = {getShaderChainBindings: () => ({
    setShaderChainPaletteMorphParameters(...args) {
      calls.push(args);
      return ParamSetResult.APPLIED;
    },
    delete() {},
  })};
  const render = (paletteMorph) => writeChainParameters(engine, MODULE, definitions, [],
    {transition: true, paletteMorph, seek: true});
  assert.deepEqual(render(palette), {refusal: null, code: null});
  assert.deepEqual(calls, [[[], null, [], {
    ...palette,
    from: {'colorize.palette-type': 3, 'colorize.palette-name': 23},
    to: {'colorize.palette-type': 2, 'colorize.palette-name': 17},
    snap: true,
  }]]);
  assert.match(render({...palette, to: {'colorize.palette-type': 'Unknown'}}).refusal, /has no option/);
  assert.equal(calls.length, 1);
});

const CHAIN = [
  { label: 'camera', operator: 'sphere.rotate.v2' },
  { label: 'project', operator: 'project.stereographic.v2' },
  { label: 'sample', operator: 'sample.grid.v4' },
  { label: 'colorize', operator: 'colorize.generated-palette.v4' },
];

/**
 * A compiled-document shape carrying the minimal chain and presets.
 * @param {Object} [values] - First preset's values.
 * @param {Object} [second] - Optional second preset's values.
 */
const compiledDocument = (values = {}, second = null) => ({
  document: {
    descriptor: { chain: CHAIN.map((entry) => ({ ...entry })) },
    preset_bank: { presets: [
      { preset_id: 'noon', values },
      ...(second === null ? [] : [{ preset_id: 'dusk', values: second }]),
    ] },
  },
});

/** A harness over one FakeChainEngine, recording the call order. */
function harness() {
  const engine = new FakeChainEngine();
  engine.setEffect('ShaderChain');
  const order = [];
  const originalChain = engine.bindings.setShaderChain;
  engine.bindings.setShaderChain = (entries) => {
    order.push('setShaderChain');
    return originalChain(entries);
  };
  const originalWrite = engine.bindings.setShaderChainParameters;
  engine.bindings.setShaderChainParameters = (writes) => {
    order.push('setShaderChainParameters');
    return originalWrite(writes);
  };
  const run = (compiled, presetId = 'noon') => applyChainDocument({
    engine,
    module: MODULE,
    compiled,
    presetId,
    syncEffectGui: () => order.push('syncEffectGui'),
    invalidate: () => order.push('invalidate'),
  });
  return { engine, order, run };
}

test('unknown preset refuses before installing the chain', () => {
  const { run, order } = harness();
  assert.match(run(compiledDocument(), 'missing'), /no preset "missing"/);
  assert.deepEqual(order, []);
});

test('apply runs setShaderChain, the writes, the resync and the repaint in order', () => {
  const { engine, order, run } = harness();

  assert.equal(run(compiledDocument({
    'sample.pattern-freq': 3,
    'camera.wander': 0.5,
  })), null);
  assert.deepEqual(order, [
    'setShaderChain',
    'setShaderChainParameters',
    'syncEffectGui',
    'invalidate',
  ]);
  assert.deepEqual(engine.chainCalls, [CHAIN.map(
    (entry) => ({ instance: entry.label, operator: entry.operator }))]);
  assert.deepEqual(engine.writes,
    [['sample.pattern-freq', 3], ['camera.wander', 0.5]]);
});

test('an enum8 value is written as its option index from the fresh definitions', () => {
  const { engine, run } = harness();

  assert.equal(run(compiledDocument({
    'sample.coverage-mode': 'edge-fade-squared',
    'colorize.palette-mode': 'analogous',
  })), null);
  const optionsOf = (name) => engine.getParameterDefinitions()
    .find((definition) => definition.name === name).options;
  const sample = CHAIN.find((entry) => entry.label === 'sample').operator;
  assert.deepEqual(optionsOf('sample.coverage-mode'), engine.catalog.operators
    .find((operator) => operator.id === sample).params
    .find((param) => param.id === 'coverage-mode').values,
  'the catalog enum values are the option roster, in order');
  assert.deepEqual(engine.writes, [
    ['sample.coverage-mode', optionsOf('sample.coverage-mode').indexOf('edge-fade-squared')],
    ['colorize.palette-mode', optionsOf('colorize.palette-mode').indexOf('analogous')],
  ]);
});

test('the named preset is the one applied', () => {
  for (const [preset, value] of [['noon', 0.1], ['dusk', 0.9]]) {
    const h = harness();
    assert.equal(h.run(compiledDocument({ 'sample.speed': 0.1 }, { 'sample.speed': 0.9 }), preset), null);
    assert.deepEqual(h.engine.writes, [['sample.speed', value]]);
  }
});

test('a setShaderChain refusal is surfaced verbatim and stops the apply', () => {
  const { engine, order, run } = harness();
  engine.nextChainResult = { code: 'ARENA_OVERFLOW', entryIndex: -1 };

  const refusal = run(compiledDocument({ 'sample.speed': 0.5 }));
  assert.match(refusal, /ARENA_OVERFLOW/);
  assert.doesNotMatch(refusal, /entry/,
    'entryIndex -1 blames the whole chain, not an entry');
  assert.deepEqual(order, ['setShaderChain'],
    'a refused chain writes no values and repaints nothing');
});

test('an entry-level refusal names the offending chain entry', () => {
  for (const index of [0, 1]) {
    const { run } = harness();
    const compiled = compiledDocument({});
    compiled.document.descriptor.chain[index] = { label: 'unknown', operator: 'project.unknown.v9' };
    assert.match(run(compiled), new RegExp(`UNKNOWN_OPERATOR.*chain entry ${index}`));
  }
});

test('a value the chain never registered still resyncs rebuilt definitions', () => {
  const { order, run } = harness();

  const refusal = run(compiledDocument({ 'ghost.speed': 0.5 }));
  assert.match(refusal, /no parameter "ghost\.speed"/);
  assert.ok(order.includes('syncEffectGui'));
  assert.ok(order.includes('invalidate'));
});

test('an enum value outside the option roster is refused by name', () => {
  const { engine, run } = harness();

  const refusal = run(compiledDocument({ 'sample.coverage-mode': 'shadow' }));
  assert.match(refusal, /"sample\.coverage-mode" has no option "shadow"/);
  assert.deepEqual(engine.writes, []);
});

test('an unresolvable value aborts before the first write', () => {
  const { engine, order, run } = harness();

  const refusal = run(compiledDocument({
    'sample.pattern-freq': 3,
    'sample.coverage-mode': 'shadow',
    'camera.wander': 0.5,
  }));
  assert.match(refusal, /"sample\.coverage-mode" has no option "shadow"/);
  assert.deepEqual(engine.writes, [],
    'the values resolve up front, so a late refusal writes none of them');
  assert.ok(!order.includes('setShaderChainParameters'));
});

test('a read-only parameter is refused before the first write', () => {
  const { engine, run } = harness();
  const original = engine.getParameterDefinitions.bind(engine);
  engine.getParameterDefinitions = () => original().map((definition) =>
    (definition.name === 'camera.wander'
      ? { ...definition, readonly: true } : definition));

  const refusal = run(compiledDocument({
    'sample.speed': 0.5, 'camera.wander': 0.5,
  }));
  assert.match(refusal, /"camera\.wander" is read-only/);
  assert.deepEqual(engine.writes, []);
});

test('a non-numeric value is refused before the first write', () => {
  const { engine, run } = harness();

  const refusal = run(compiledDocument({
    'sample.speed': 0.5, 'camera.wander': null,
  }));
  assert.match(refusal, /"camera\.wander" has no numeric value/);
  assert.deepEqual(engine.writes, []);
});

test('an inadmissible preset is submitted together and reports native refusal', () => {
  const { engine, order, run } = harness();
  const values = { 'sample.speed': 0.5, 'camera.wander': 0.75 };
  engine.bindings.setShaderChainParameters = (writes) => {
    order.push('batch-refused');
    assert.deepEqual(writes, Object.entries(values).map(([name, value]) => ({ name, value })));
    return ParamSetResult.INADMISSIBLE;
  };
  engine.setParameter = () => { throw new Error('preset fields must be admitted together'); };

  assert.match(run(compiledDocument(values)), /preset: INADMISSIBLE/);
  assert.deepEqual(order, ['setShaderChain', 'batch-refused', 'syncEffectGui', 'invalidate']);
});

test('chain presets write sparse option IDs', () => {
  for (const value of ['Shells', 6]) {
    const { engine, run } = harness();
    engine.getParameterDefinitions = () => [{ name: 'sample.pattern',
      options: ['Cubic', 'Octet Truss', 'Shells'], optionValues: [0, 1, 6] }];
    engine.bindings.setShaderChainParameters = writes => {
      engine.writes.push(...writes.map(({ name, value }) => [name, value]));
      return ParamSetResult.APPLIED;
    };
    assert.equal(run(compiledDocument({ 'sample.pattern': value })), null);
    assert.deepEqual(engine.writes, [['sample.pattern', 6]]);
  }
});

test('chain presets refuse sparse numeric gaps before writing', () => {
  const { engine, run } = harness();
  engine.getParameterDefinitions = () => [{name: 'sample.pattern',
    options: ['Cubic', 'Octet Truss', 'Shells'], optionValues: [0, 1, 6]}];
  assert.match(run(compiledDocument({'sample.pattern': 2})), /has no option value 2/);
  assert.deepEqual(engine.writes, []);
});
