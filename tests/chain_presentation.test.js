import { test } from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createChainPresentation} from '../src/workbench/shader/chain_presentation.js';
import {
  AFFINE_OPERATOR, MOBIUS_OPERATOR, POLAR_CHART_OPERATOR, TWIST_OPERATOR,
  effectiveNumericDeclaration, formatNumericValue, colorParameterHidden, hasDisplacementProvider,
  deactivatedParameterIds, labelOf, mappingRepeatsWholeNumber, PALETTE_OPERATOR,
  snapWholeMappingRepeats,
} from '../src/shared/shader_parameter_rules.js';

const CATALOG = JSON.parse(readFileSync(
  new URL('../generated/shader/engine_catalog.json', import.meta.url), 'utf8'));

test('Displacement is offered only for operators that measure path length', () => {
  for (const id of [AFFINE_OPERATOR, TWIST_OPERATOR, MOBIUS_OPERATOR, POLAR_CHART_OPERATOR])
    assert.ok(CATALOG.operators.some((operator) => operator.id === id), id);
  const program = (...operators) => operators.map((operator, index) => ({instance: 'op' + index, operator}));
  const noise = program('sphere.rotate.v2', 'sample.spherical-noise.v1', 'colorize.generated-palette.v4');
  assert.equal(hasDisplacementProvider(noise, {}), false);
  for (const operator of ['sphere.lens.glitch.v2', 'sphere.lens.kaleidoscope.v2', POLAR_CHART_OPERATOR])
    assert.equal(hasDisplacementProvider(program(operator), {}), false, operator);
  for (const operator of ['sphere.displace.curl.v2', TWIST_OPERATOR, MOBIUS_OPERATOR,
    'warp.wave-shear.v2', 'warp.vortex.v2', 'warp.curl-flow.v2'])
    assert.equal(hasDisplacementProvider(program(AFFINE_OPERATOR, operator), {'op0.path-length': 'off'}),
      true, operator);
});

test('parameter labels end at the first dot and dotless ids have no label', () => {
  assert.equal(labelOf('warp.center.x'), 'warp');
  assert.equal(labelOf('speed'), '');
  assert.equal(labelOf(''), '');
  assert.equal(labelOf('.speed'), '');
});

test('numeric readouts retain the shortest binary32 spelling across scales', () => {
  for (const [value, text] of [
    [3.14159274, '3.1415927'], [0.100000001, '0.1'],
    [1e-7, '1e-7'], [47.8000031, '47.800003'],
  ]) {
    assert.equal(formatNumericValue(value), text);
    assert.equal(Math.fround(Number(text)), Math.fround(value));
  }
  for (const value of [1 / 3, 1.00000016]) {
    const text = formatNumericValue(value);
    assert.equal(Math.fround(Number(text)), Math.fround(value));
    assert.equal(text.replace('.', '').replace(/^0+/, '').length, 8);
  }
});

const op = (id, input, output = input) => ({ id, input, output, name: id, params: [] });
const rotate = op('rotate', 'sphere');
const project = op('project', 'sphere', 'plane');
const sample = op('sample', 'plane', 'field');
const direct = op('direct', 'sphere', 'field');
const color = op('color', 'field', 'color');
const catalog = { carriers: ['sphere', 'plane', 'field', 'color'],
  operators: [rotate, project, sample, direct, color] };
const entry = (operator, label = operator.id) => ({ label, operator: operator.id });

test('band presentation reads the current chain and omits skipped carriers', () => {
  let chain = [entry(rotate), entry(project), entry(sample), entry(color)];
  const model = createChainPresentation({ catalog, chain: () => chain, legalSequences: () => [] });
  assert.deepEqual(model.bandLayout(), [
    { carrier: 'sphere', gaps: [0, 1], chips: [0], socket: 1 },
    { carrier: 'plane', gaps: [2], chips: [], socket: 2 },
    { carrier: 'field', gaps: [3], chips: [], socket: 3 },
  ]);
  chain = [entry(direct), entry(color)];
  assert.deepEqual(model.bandLayout(), [
    { carrier: 'sphere', gaps: [0], chips: [], socket: 0 },
    { carrier: 'field', gaps: [1], chips: [], socket: 1 },
  ]);
});

test('replacement offers preserve matching instance labels without inventing labels', () => {
  const chain = [entry(project, 'projection'), entry(sample, 'source'), entry(color)];
  const model = createChainPresentation({ catalog, chain: () => chain, legalSequences: () => [] });
  assert.deepEqual(model.choiceEntries({ start: 0, deleteCount: 2, operators: [project, sample, color] }),
    [entry(project, 'projection'), entry(sample, 'source'), { operator: 'color' }]);
  assert.deepEqual(model.choiceEntries({ start: 0, deleteCount: 2, operators: [direct] }),
    [{ operator: 'direct' }]);
});

test('socket choices prefer the narrowest span and preserve entry-carrier stages', () => {
  const chain = [entry(rotate), entry(project), entry(sample), entry(color)];
  const calls = [];
  const model = createChainPresentation({ catalog, chain: () => chain,
    legalSequences: (start, count, max) => {
      calls.push([start, count, max]);
      return [{ operators: [direct] }];
    } });
  assert.deepEqual(model.socketChoices(2), [{ start: 2, deleteCount: 1, operators: [direct] }]);
  assert.deepEqual(calls, [[2, 1, 3], [1, 2, 1]]);
  assert.equal(model.sharesBand(0, 1), false);
});

test('a source can replace a projected band containing several planar stages', () => {
  const warp = op('warp', 'plane');
  const chain = [entry(rotate), entry(project), entry(warp, 'warp-a'),
    entry(warp, 'warp-b'), entry(sample), entry(color)];
  const calls = [];
  const model = createChainPresentation({ catalog: { ...catalog, operators: [...catalog.operators, warp] },
    chain: () => chain,
    legalSequences: (start, count, max) => {
      calls.push([start, count, max]);
      if (start === 4) return [{ operators: [sample] }];
      if (start === 1) return [{ operators: [direct] }];
      return [];
    } });
  assert.deepEqual(model.socketChoices(4), [
    { start: 4, deleteCount: 1, operators: [sample] },
    { start: 1, deleteCount: 4, operators: [direct] },
  ]);
  assert.deepEqual(calls, [[4, 1, 3], [1, 4, 1]]);
});


test('terminal color endomorphisms form an ordered band after the palette', () => {
  const modulate = op('color.modulate.v1', 'color');
  const extended = {...catalog, operators: [...catalog.operators, modulate]};
  let chain = [entry(direct), entry(color)];
  const model = createChainPresentation({catalog: extended, chain: () => chain, legalSequences: () => []});
  assert.deepEqual(model.bandLayout().at(-1), {carrier: 'color', gaps: [2], chips: [], socket: null});
  chain = [...chain, entry(modulate, 'modulation'), entry(modulate, 'modulation1')];
  assert.deepEqual(model.bandLayout().at(-1), {carrier: 'color', gaps: [2, 3, 4], chips: [2, 3], socket: null});
  assert.equal(model.sharesBand(2, -1), false);
  assert.equal(model.sharesBand(2, 1), true);
});


test('palette families reveal their own controls and keep mapping brightness and opacity common', () => {
  const owned = {
    'cycling-generated': ['palette-mode'],
    generated: ['palette-harmony', 'palette-lightness-curve'],
    procedural: ['palette-name'],
    gradient: [],
    mutating: ['palette-name', 'palette-name-b'],
  };
  for (const [type, fields] of Object.entries(owned)) {
    const value = (field) => field === 'palette-type' ? type : undefined;
    for (const field of Object.values(owned).flat())
      assert.equal(colorParameterHidden(field, value), !fields.includes(field), `${type}: ${field}`);
    for (const field of ['palette-type', 'palette-chroma', 'palette-mapping', 'mapping-frequency',
      'mapping-gap', 'mapping-gap-mode', 'mapping-gap-profile', 'brightness-envelope',
      'value-opacity-low', 'value-opacity-high'])
      assert.equal(colorParameterHidden(field, value), false, `${type}: ${field}`);
  }
});

test('generated palettes hide unused spread and lightness range controls', () => {
  const values = {'palette-type': 'generated', 'palette-lightness-curve': 'constant'};
  const value = (field) => values[field];
  for (const harmony of ['monochromatic', 'complementary', 'triadic', 'square']) {
    values['palette-harmony'] = harmony;
    assert.equal(colorParameterHidden('palette-spread', value), true, harmony);
  }
  values['palette-harmony'] = 'analogous';
  assert.equal(colorParameterHidden('palette-spread', value), false);
  assert.equal(colorParameterHidden('palette-lightness-range', value), true);
  values['palette-lightness-curve'] = 'ascending';
  assert.equal(colorParameterHidden('palette-lightness-range', value), false);
});

test('catalog palette gates own numeric family visibility', () => {
  const operator = CATALOG.operators.find(({id}) => id === PALETTE_OPERATOR);
  const gated = operator.params.filter(parameter => parameter.gated_by?.field === 'palette-type');
  assert.ok(gated.length > 0);
  const declarations = gated.map(({id}) => ({id: `color.${id}`}));
  for (const type of operator.params.find(({id}) => id === 'palette-type').values) {
    const off = deactivatedParameterIds(declarations, {'color.palette-type': type},
      [{label: 'color', operator: PALETTE_OPERATOR}], CATALOG);
    for (const parameter of gated) {
      assert.equal(off.has(`color.${parameter.id}`), !parameter.gated_by.values.includes(type));
      assert.equal(colorParameterHidden(parameter.id, () => type), false);
    }
  }
});

test('palette-cycle-speed is active only for cycling-generated palettes', () => {
  const operator = CATALOG.operators.find(({id}) => id === PALETTE_OPERATOR);
  for (const type of operator.params.find(({id}) => id === 'palette-type').values) {
    const off = deactivatedParameterIds([{id: 'color.palette-cycle-speed'}],
      {'color.palette-type': type}, [{label: 'color', operator: PALETTE_OPERATOR}], CATALOG);
    assert.equal(off.has('color.palette-cycle-speed'), type !== 'cycling-generated');
  }
});

test('whole mapping repeats clamp to the catalog maximum', () => {
  const operator = CATALOG.operators.find(({id}) => id === PALETTE_OPERATOR);
  const freq = operator.params.find(({id}) => id === 'mapping-frequency');
  assert.equal(snapWholeMappingRepeats(Number.MAX_VALUE), freq.max);
});

test('mapping-gap is active for every palette type', () => {
  const operator = CATALOG.operators.find(({id}) => id === PALETTE_OPERATOR);
  for (const type of operator.params.find(({id}) => id === 'palette-type').values) {
    const off = deactivatedParameterIds(
      [{id: 'color.mapping-gap'}, {id: 'color.mapping-gap-mode'}, {id: 'color.mapping-gap-profile'}],
      {'color.palette-type': type}, [{label: 'color', operator: PALETTE_OPERATOR}], CATALOG);
    assert.equal(off.has('color.mapping-gap'), false);
    assert.equal(off.has('color.mapping-gap-mode'), false);
    assert.equal(off.has('color.mapping-gap-profile'), false);
  }
});

test('continuous palette phase motion hides depth and keeps speed available', () => {
  const operator = CATALOG.operators.find(({id}) => id === PALETTE_OPERATOR);
  const motion = operator.params.find(({id}) => id === 'phase-motion');
  const chain = [{label: 'color', operator: PALETTE_OPERATOR}];
  const depth = 'color.phase-oscillation-depth';
  const speed = 'color.phase-oscillation-speed';
  for (const mode of motion.values) {
    const off = deactivatedParameterIds([{id: depth}, {id: speed}],
      {'color.phase-motion': mode}, chain, CATALOG);
    assert.equal(off.has(depth), mode === 'continuous');
    assert.equal(off.has(speed), false);
  }
});

test('deactivatedParameterIds follows the engine topology gates', () => {
  const parameters = [
    { id: 'sample.coverage-mode', storage: 'enum8' },
    { id: 'sample.edge-width', storage: 'binary32' },
    { id: 'warp1.envelope', storage: 'enum8' },
    { id: 'warp1.edge-width', storage: 'binary32' },
    { id: 'camera.wander', storage: 'binary32' },
    { id: 'colorize.brightness-envelope', storage: 'enum8' },
    { id: 'colorize.brightness-bottom', storage: 'binary32' },
    { id: 'colorize.brightness-top', storage: 'binary32' },
  ];
  const values = {
    'sample.coverage-mode': 'weight',
    'sample.edge-width': 0.1,
    'warp1.envelope': 'edge-fade',
    'warp1.edge-width': 0.1,
    'camera.wander': 0,
    'colorize.brightness-envelope': 'none',
    'colorize.brightness-bottom': 0,
    'colorize.brightness-top': 1,
  };
  const chain = [
    { label: 'sample', operator: 'sample.grid.v4' },
    { label: 'warp1', operator: 'warp.wave-shear.v2' },
    { label: 'camera', operator: 'sphere.rotate.v2' },
    { label: 'colorize', operator: 'colorize.generated-palette.v4' },
  ];
  assert.deepEqual([...deactivatedParameterIds(parameters, values, chain, CATALOG)],
    ['sample.edge-width', 'colorize.brightness-bottom',
      'colorize.brightness-top']);
  assert.deepEqual([...deactivatedParameterIds(
    [{ id: 'sample.edge-width', storage: 'binary32' }],
    { 'sample.edge-width': 0.1 }, chain, CATALOG)],
  [], 'an unset gate field deactivates nothing');
});

test('mappingRepeatsWholeNumber detects periodic fragment reads directly feeding colorize', () => {
  const base = [
    { label: 'knot', operator: 'sample.spherical-knotwork.v1' },
    { label: 'coord', operator: 'field.transfer.fragment-coordinate.v1' },
    { label: 'color', operator: 'colorize.generated-palette.v4' },
  ];
  assert.equal(mappingRepeatsWholeNumber(base, () => 'progress'), true);
  assert.equal(mappingRepeatsWholeNumber(base, () => 'segment'), true);
  assert.equal(mappingRepeatsWholeNumber(base, () => 'identity'), false);
  assert.equal(mappingRepeatsWholeNumber(base, () => 'depth'), false);
  assert.equal(mappingRepeatsWholeNumber([base[0], base[2]], () => 'progress'), false);
  assert.equal(mappingRepeatsWholeNumber([
    base[0], base[1], { label: 'cut', operator: 'field.coverage.value-cutout.v2' }, base[2],
  ], () => 'progress'), true);
  assert.equal(mappingRepeatsWholeNumber([
    base[0], base[1], { label: 'ridge', operator: 'field.transfer.ridge.v2' }, base[2],
  ], () => 'progress'), false);

  assert.equal(snapWholeMappingRepeats(0.31498), 1);
  assert.equal(snapWholeMappingRepeats(2.6), 3);

  const continuous = {
    id: 'color.mapping-frequency',
    storage: 'binary32',
    domain: { minimum: 0.125, maximum: 32 },
    interpolation: { kind: 'LOG_POSITIVE' },
  };
  assert.equal(effectiveNumericDeclaration(continuous, false), continuous);
  const snapped = effectiveNumericDeclaration(continuous, true);
  assert.equal(snapped.unit, 'count');
  assert.equal(snapped.interpolation.kind, 'SNAP');
  assert.equal(snapped.domain.minimum, 1);
  assert.equal(snapped.domain.maximum, 32);
});

test('parameter gate predicates match every catalog live value', () => {
  const gates = CATALOG.operators.flatMap(operator => operator.params
    .filter(parameter => parameter.gated_by)
    .map(parameter => ({ operator, parameter })));
  assert.ok(gates.length > 0);
  for (const { operator, parameter } of gates) {
    const gate = parameter.gated_by;
    const choices = operator.params.find(candidate => candidate.id === gate.field).values;
    const kinds = parameter.sources
      ? operator.params.find((field) => field.id === 'source').values : [undefined];
    for (const kind of kinds) {
      const active = choices.filter((value) => {
        const result = deactivatedParameterIds([{ id: `stage.${parameter.id}` }],
          { 'stage.source': kind, [`stage.${gate.field}`]: value }, [{ label: 'stage', operator: operator.id }], CATALOG);
        return !result.has(`stage.${parameter.id}`);
      });
      const expected = gate.field === 'source' || !parameter.sources || parameter.sources.includes(kind)
        ? gate.values : [];
      assert.deepEqual(active, expected, `${operator.id}.${parameter.id}.${kind}`);
    }
  }
});
