// Check transactional chain edits, reconciliation, undo and session bypass
// against a two-preset study document and the pinned engine catalog.
import {modulationRecipe} from './helpers/fake_engine.js';
import { test } from 'node:test';
import * as compiler from '../generated/shader/shader_workbench.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DEFAULT_SCRATCH_CHAIN,
  UNDO_DEPTH,
  createChainDocumentStore,
  documentFromChainSnapshot,
  scratchChainDocument,
} from '../src/workbench/shader/chain_document_store.js';
import { CHAIN_SNAPSHOT_SCHEMA_VERSION } from '../src/workbench/shader/shader_deeplink.js';
import {
  STUDY_CHAIN, chainStudyDocument, withPreset, withoutDeclaration,
} from './helpers/chain_study.js';

const CATALOG = JSON.parse(readFileSync(
  new URL('../generated/shader/engine_catalog.json', import.meta.url), 'utf8'));
const BASE = compiler.compileShaderDocument(withPreset(chainStudyDocument(CATALOG), 'study-alt'),
  { catalog: CATALOG });
assert.equal(BASE.status, 'VALID');
const [FIRST, SECOND] = BASE.document.preset_bank.presets.map((preset) => preset.preset_id);
const STAINED_GLASS = compiler.compileShaderDocument(readFileSync(
  new URL('../generated/shader/patterns/kaleidoscope_stained_glass.shader.json', import.meta.url), 'utf8'),
{ catalog: CATALOG });
assert.equal(STAINED_GLASS.status, 'VALID');

const PROJECT = STUDY_CHAIN.findIndex((entry) => entry.label === 'project');
const WARP = STUDY_CHAIN.findIndex((entry) => entry.label === 'warp2');
const SAMPLE = STUDY_CHAIN.findIndex((entry) => entry.label === 'sample');

/**
 * A store over a fresh copy of the fixture document.
 * @param {Object} [options]
 * @param {(document: Object) => void} [options.mutate] - Edits the fixture copy.
 * @param {Object} [options.catalog] - Overrides the pinned catalog.
 */
const makeStore = ({ mutate, catalog = CATALOG } = {}) => {
  const document = structuredClone(BASE.document);
  if (mutate) mutate(document);
  return createChainDocumentStore({ document, catalog });
};

test('an affine fallback lattice period stays authored across cell-scale edits', async () => {
  const document = scratchChainDocument(CATALOG, [
    { label: 'project', operator: 'project.stereographic.v2' },
    { label: 'warp', operator: 'warp.affine.v4' },
    { label: 'sample', operator: 'sample.tessellation.v3' },
    { label: 'colorize', operator: 'colorize.generated-palette.v4' },
  ]);
  const store = await createChainDocumentStore({ document, catalog: CATALOG });
  const period = () => store.document().preset_bank.presets[0].values['warp.lattice-period'];
  assert.equal(period(), 1);
  assert.equal(store.setPresetValue('catalog-defaults', 'sample.cell-scale', 2.7).ok, true);
  assert.equal(period(), 1);
  assert.equal(store.setPresetValue('catalog-defaults', 'warp.lattice-period', 7).ok, true);
  assert.equal(period(), 7);
});

/** Asserts the store's current document passes the v2 validator. */
const assertGreen = (store) =>
  assert.deepEqual(compiler.validateShaderDocument(store.document(), { catalog: CATALOG }), []);

/**
 * Asserts no parameter, serialized field, staggered group or preset value
 * keeps an id under a label prefix.
 * @param {object} document - Shader document to inspect.
 * @param {string} prefix - Id prefix that must be absent, e.g. `warp2.`.
 */
const assertNoIdsWithPrefix = (document, prefix) => {
  const stray = (id) => id.startsWith(prefix);
  assert.equal(document.descriptor.parameters.some((parameter) => stray(parameter.id)), false);
  assert.equal(document.descriptor.serialization.fields.some(stray), false);
  const staggered = document.descriptor.path_policies.find((policy) => policy.id === 'staggered');
  assert.equal(staggered.groups.some(stray), false);
  for (const preset of document.preset_bank.presets)
    assert.equal(Object.keys(preset.values).some(stray), false);
};

/** Adds a STAGGERED_ORDERED policy scheduling every interpolation group. */
const addStaggered = (document) => {
  document.descriptor.path_policies.push({
    id: 'staggered',
    kind: 'STAGGERED_ORDERED',
    groups: [...new Set(document.descriptor.parameters.map(
      (parameter) => parameter.interpolation.group ?? parameter.id))],
  });
};

/**
 * Makes the two presets differ in exactly the given values and wires a
 * transition edge each way between them.
 */
const presetsDifferBy = (document, values) => {
  const [a, b] = document.preset_bank.presets;
  b.values = { ...structuredClone(a.values), ...values };
  document.preset_bank.edges = [
    { from: a.preset_id, to: b.preset_id, path_policy: 'parallel', easing: 'LINEAR', duration: 120 },
    { from: b.preset_id, to: a.preset_id, path_policy: 'parallel', easing: 'LINEAR', duration: 120 },
  ];
};

const labels = (store) => store.chain().map((entry) => entry.label);

/** @param {string} operatorId @returns {Array<{id: string, default: *}>} The operator's catalog fields. */
const catalogFields = (operatorId) => CATALOG.operators.find((operator) => operator.id === operatorId).params;

test('installed pattern documents use canonical catalog units', () => {
  const patterns = new URL('../generated/shader/patterns/', import.meta.url);
  const patternCatalog = JSON.parse(readFileSync(new URL('catalog.json', patterns), 'utf8'));
  const files = Object.values(patternCatalog.source_documents);
  assert.ok(files.length > 0, 'pattern catalog lists source documents');
  for (const file of files) {
    const { descriptor } = JSON.parse(readFileSync(new URL(file, patterns), 'utf8'));
    const canonicalUnits = new Map();
    for (const { label, operator } of descriptor.chain) {
      for (const field of catalogFields(operator)) {
        const { id, unit } = compiler.declarationFromCatalogField(label, field, operator);
        canonicalUnits.set(id, unit);
      }
    }
    for (const { id, unit } of descriptor.parameters) {
      assert.ok(canonicalUnits.has(id), `${file}: ${id} has a catalog field`);
      assert.equal(unit, canonicalUnits.get(id), `${file}: ${id} unit`);
    }
  }
});

/** @param {string} operatorId @param {string} field @returns {*} The field's catalog default. */
const catalogDefault = (operatorId, field) =>
  catalogFields(operatorId).find((param) => param.id === field).default;

const presetValue = (store, presetId, parameterId) => store.document()
  .preset_bank.presets.find((preset) => preset.preset_id === presetId)
  .values[parameterId];

test('preset views reuse the current values until a committed edit replaces them', async () => {
  const store = await makeStore();
  const [{preset_id: id}, {preset_id: other, values: otherValues}] = store.document().preset_bank.presets;
  const parameter = 'sample.pattern-freq';
  const view = store.presetValuesView(id);
  assert.equal(store.presetValuesView(id), view);
  assert.deepEqual(store.presetValuesView(other), otherValues);
  assert.equal(store.presetValuesView('unknown'), null);

  const original = view[parameter];
  assert.equal(store.setPresetValue(id, parameter, 2.5).ok, true);
  assert.equal(store.presetValuesView(id)[parameter], 2.5);
  assert.equal(view[parameter], original);
});

test('the store refuses an invalid starting document', async () => {
  await assert.rejects(
    makeStore({ mutate: (document) => {
      delete document.preset_bank.presets[0].values['sample.pattern-freq'];
    } }),
    /MISSING_PRESET_VALUE/);
  await assert.rejects(
    createChainDocumentStore({ document: BASE.document, catalog: { operators: [] } }),
    /operator catalog/);
});

test('insertion backfills presets, fields and staggered groups atomically', async () => {
  const store = await makeStore({ mutate: addStaggered });
  const result = store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]);
  assert.equal(result.ok, true);
  assert.deepEqual(labels(store),
    ['camera', 'lens', 'project', 'warp', 'warp2', 'sample', 'colorize', 'modulation']);
  const document = store.document();
  const fields = catalogFields('warp.wave-shear.v2');
  const ids = fields.map((field) => `warp.${field.id}`);
  const declared = new Set(document.descriptor.parameters.map((parameter) => parameter.id));
  for (const id of ids) assert.ok(declared.has(id), `${id} is declared`);
  for (const id of ids)
    assert.ok(document.descriptor.serialization.fields.includes(id), `${id} serialized`);
  const staggered = document.descriptor.path_policies.find((policy) => policy.id === 'staggered');
  for (const id of ids) assert.ok(staggered.groups.includes(id), `${id} scheduled`);
  for (const preset of document.preset_bank.presets) {
    for (const field of fields) assert.equal(preset.values[`warp.${field.id}`], field.default);
  }
  const frequency = document.descriptor.parameters.find(
    (parameter) => parameter.id === 'warp.frequency');
  assert.equal(frequency.interpolation.kind, 'LOG_POSITIVE');
  const angle = document.descriptor.parameters.find(
    (parameter) => parameter.id === 'warp.field-angle');
  assert.equal(angle.interpolation.kind, 'SHORTEST_PERIODIC');
  assert.equal(angle.interpolation.period, angle.domain.maximum);
  assertGreen(store);
});

test('a second instance of a declared operator carries the whole catalog schema', async () => {
  const store = await makeStore({ mutate: (document) => {
    withoutDeclaration(document, 'camera.spin-speed');
    addStaggered(document);
  } });
  const camera = store.document().descriptor.parameters.find(
    (parameter) => parameter.id === 'camera.wander');

  assert.deepEqual(store.replaceSpan(0, 0, [{ label: 'orbit', operator: 'sphere.rotate.v2' }]),
    { ok: true });

  const document = store.document();
  const declared = document.descriptor.parameters.filter(
    (parameter) => parameter.id.startsWith('orbit.'));
  assert.deepEqual(declared.map((parameter) => parameter.id),
    catalogFields('sphere.rotate.v2').map((field) => `orbit.${field.id}`));
  for (const parameter of declared) {
    assert.ok(document.descriptor.serialization.fields.includes(parameter.id));
    for (const preset of document.preset_bank.presets)
      assert.equal(preset.values[parameter.id], parameter.default);
  }
  const staggered = document.descriptor.path_policies.find(
    (policy) => policy.id === 'staggered');
  assert.ok(staggered.groups.includes('orbit.spin-speed'));
  assert.equal(declared[0].default, camera.default, 'a declared field keeps its value');
  assert.equal(declared[1].default, catalogDefault('sphere.rotate.v2', 'spin-speed'),
    'the widened field takes the catalog default');
  assertGreen(store);
});

test('an operator with a snap-curve field commits', async () => {
  const store = await makeStore();
  const FIELD_GAP = SAMPLE + 1;
  const candidate = store.legalInsertions(FIELD_GAP).find(
    (entry) => entry.operator.id === 'field.transfer.smooth-bands.v2');
  assert.equal(candidate.legal, true);
  assert.deepEqual(store.replaceSpan(FIELD_GAP, 0, [{ operator: 'field.transfer.smooth-bands.v2' }]), { ok: true });
  const bands = store.document().descriptor.parameters.find(
    (parameter) => parameter.id.endsWith('.band-count'));
  assert.equal(bands.interpolation.kind, 'SNAP');
  assertGreen(store);
});

test('insertion bounds accommodate binary32 catalog defaults', async () => {
  const catalog = structuredClone(CATALOG);
  catalog.operators = catalog.operators.filter(
    (operator) => operator.id !== 'sphere.displace.ripple.v2');
  catalog.operators.push({
    id: 'sphere.displace.ripple.v2', name: 'Ripple',
    input: 'sphere', output: 'sphere',
    blocks: {
      param: { size: 4, align: 4 }, prepared: { size: 4, align: 4 },
      state: { size: 4, align: 4 },
    },
    params: [{
      id: 'strength', name: 'Ripple Strength', min: 0, max: 0.15,
      default: 0.15, curve: 'lerp',
    }],
  });
  const store = await makeStore({ catalog });

  const result = store.replaceSpan(PROJECT, 0,
    [{ operator: 'sphere.displace.ripple.v2' }]);
  assert.equal(result.ok, true);
  const document = store.document();
  const parameter = document.descriptor.parameters.find(
    (entry) => entry.id === 'displace.strength');
  const stored = Math.fround(0.15);
  assert.equal(parameter.domain.maximum, stored);
  assert.equal(parameter.default, 0.15);
  assert.equal(document.preset_bank.presets[0].values['displace.strength'], 0.15);
  assert.deepEqual(compiler.validateShaderDocument(document, { catalog }), []);
});

test('a shortest-turn field backfills as a period-1 periodic parameter', async () => {
  const store = await makeStore();
  const legal = store.legalInsertions(PROJECT)
    .find((entry) => entry.operator.id === 'sphere.displace.direct.v2');
  assert.equal(legal.legal, true);

  const result = store.replaceSpan(PROJECT, 0,
    [{ operator: 'sphere.displace.direct.v2' }]);
  assert.equal(result.ok, true);
  const direction = store.document().descriptor.parameters.find(
    (parameter) => parameter.id === 'displace.direction');
  assert.equal(direction.unit, 'turn');
  assert.deepEqual(direction.interpolation, { kind: 'SHORTEST_PERIODIC', period: 1 });
  assertGreen(store);
});

test('an unknown catalog curve is refused instead of becoming linear', async () => {
  const catalog = structuredClone(CATALOG);
  const operator = catalog.operators.find(
    (entry) => entry.id === 'sphere.displace.ripple.v2');
  operator.params[0].curve = 'future-curve';
  const store = await makeStore({ catalog });

  const before = store.document();
  const result = store.replaceSpan(PROJECT, 0, [{ operator: operator.id }]);
  assert.equal(result.ok, false);
  assert.match(result.diagnostics[0].message, /unknown catalog curve "future-curve"/);
  assert.equal(result.diagnostics[0].code, 'INVALID_CATALOG_FIELD');
  assert.equal(store.canUndo(), false);
  assert.equal(store.canRedo(), false);
  assert.equal(store.undo(), false);
  assert.deepEqual(store.document(), before);
});

test('auto labels take the operator stem, numbered only where it is taken', async () => {
  const store = await makeStore();
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.curl-flow.v2' }]).ok, true);
  assert.deepEqual(labels(store).slice(3, 7), ['warp3', 'warp1', 'warp', 'warp2'],
    'the stem every shipped document spells, then the lowest free suffix');
  assertGreen(store);
});

test('auto labels within one sequence do not collide with each other', async () => {
  const store = await makeStore();
  assert.deepEqual(store.replaceSpan(WARP, 0, [
    { operator: 'warp.wave-shear.v2' }, { operator: 'warp.wave-shear.v2' },
  ]), { ok: true });
  assert.deepEqual(labels(store).slice(WARP, WARP + 3), ['warp', 'warp1', 'warp2']);
  assertGreen(store);
});

test('auto labels reuse the label the replaced span releases', async () => {
  const store = await makeStore();

  assert.equal(store.replaceSpan(WARP, 1, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  assert.equal(labels(store)[WARP], 'warp');
  assert.equal(store.replaceSpan(WARP, 1, [{ operator: 'warp.curl-flow.v2' }]).ok, true);
  assert.equal(labels(store)[WARP], 'warp',
    'the span under replacement does not hold its own label against it');
  assertGreen(store);
});

test('a duplicate explicit label is refused before commit', async () => {
  const store = await makeStore();
  const before = store.document();
  const result = store.replaceSpan(WARP, 0,
    [{ label: 'sample', operator: 'warp.wave-shear.v2' }]);
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].code, 'DUPLICATE_LABEL');
  assert.deepEqual(store.document(), before);
  assert.equal(store.canUndo(), false);
});

test('an unknown operator is refused', async () => {
  const store = await makeStore();
  const result = store.replaceSpan(WARP, 0, [{ operator: 'warp.nope.v2' }]);
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].code, 'UNKNOWN_OPERATOR');
});

test('removing an endomorphism drops its instance everywhere', async () => {
  const store = await makeStore({ mutate: addStaggered });
  assert.equal(store.replaceSpan(WARP, 1, []).ok, true);
  assertNoIdsWithPrefix(store.document(), 'warp2.');
  assertGreen(store);
});

test('removing an instance drops the staggered groups it shared', async () => {
  const store = await makeStore({ mutate: (document) => {
    const shared = document.descriptor.parameters
      .filter((parameter) => parameter.id.startsWith('warp2.')
        && parameter.storage === 'binary32')
      .slice(0, 2);
    for (const parameter of shared)
      parameter.interpolation = { ...parameter.interpolation, group: 'warp-mix' };
    addStaggered(document);
  } });
  const staggeredGroups = () => store.document().descriptor.path_policies
    .find((policy) => policy.id === 'staggered').groups;
  assert.ok(staggeredGroups().includes('warp-mix'));
  assert.equal(store.replaceSpan(WARP, 1, []).ok, true);
  assert.equal(staggeredGroups().includes('warp-mix'), false,
    'a group no surviving parameter declares is not schedulable');
  assertGreen(store);
});

test('shared interpolation groups schedule once and survive unrelated edits', async () => {
  /** @type {string[]} */
  let sharers = [];
  const store = await makeStore({ mutate: (document) => {
    const shared = document.descriptor.parameters
      .filter((parameter) => parameter.id.startsWith('warp2.')
        && parameter.storage === 'binary32')
      .slice(0, 2);
    sharers = shared.map((parameter) => parameter.id.slice('warp2.'.length));
    for (const parameter of shared)
      parameter.interpolation = { ...parameter.interpolation, group: 'warp2.mix' };
    addStaggered(document);
  } });
  assert.equal(sharers.length, 2);
  const staggeredGroups = () => store.document().descriptor.path_policies
    .find((policy) => policy.id === 'staggered').groups;
  const operator = store.chain().find((entry) => entry.label === 'warp2').operator;

  assert.equal(store.replaceSpan(WARP, 0, [{ label: 'warp3', operator }]).ok, true);
  assert.equal(staggeredGroups().filter((group) => group === 'warp3.mix').length, 1);
  for (const field of sharers)
    assert.equal(staggeredGroups().includes(`warp3.${field}`), false, field);
  assertGreen(store);

  assert.equal(store.replaceSpan(1, 1, []).ok, true);
  assert.ok(staggeredGroups().includes('warp2.mix'));
  assert.ok(staggeredGroups().includes('warp3.mix'));
  assertGreen(store);
});

test('a crossing cannot be removed, only replaced', async () => {
  const store = await makeStore();
  const before = store.document();
  const removal = store.replaceSpan(PROJECT, 1, []);
  assert.equal(removal.ok, false);
  assert.ok(removal.diagnostics.some((diagnostic) =>
    diagnostic.code === 'CARRIER_MISMATCH' || diagnostic.code === 'FAMILY_ORDER'));
  assert.deepEqual(store.document(), before);

  const replacement = store.replaceSpan(PROJECT, 3, [
    { operator: 'project.equirectangular.v2' },
    { operator: 'sample.grid.v4' },
  ]);
  assert.equal(replacement.ok, true);
  assert.deepEqual(labels(store),
    ['camera', 'lens', 'project', 'sample', 'colorize', 'modulation']);
  const document = store.document();
  for (const preset of document.preset_bank.presets) {
    assert.equal(preset.values['sample.complexity'], catalogDefault('sample.grid.v4', 'complexity'));
    assert.equal(preset.values['project.singularity-fade'],
      catalogDefault('project.equirectangular.v2', 'singularity-fade'));
    assert.equal('warp2.rotation' in preset.values, false);
  }
  assertGreen(store);
});

test('a move is an m-for-m replacement that keeps instance values', async () => {
  const store = await makeStore();
  const before = store.document();
  const result = store.replaceSpan(0, 2, [
    { label: 'lens', operator: 'sphere.lens.kaleidoscope.v2' },
    { label: 'camera', operator: 'sphere.rotate.v2' },
  ]);
  assert.equal(result.ok, true);
  const document = store.document();
  assert.deepEqual(labels(store).slice(0, 2), ['lens', 'camera']);
  assert.deepEqual(document.preset_bank.presets, before.preset_bank.presets);
  assert.deepEqual(document.descriptor.parameters, before.descriptor.parameters);
  assertGreen(store);
});

test('a move that breaks carrier agreement is refused', async () => {
  const store = await makeStore();
  const before = store.document();
  const [project, warp] = store.chain().slice(PROJECT, PROJECT + 2);
  const result = store.replaceSpan(PROJECT, 2, [warp, project]);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(({ code }) => code === 'CARRIER_MISMATCH' || code === 'FAMILY_ORDER'));
  assert.deepEqual(store.document(), before);
  assert.equal(store.canUndo(), false);
});

test('removing and reinserting one operator preserves its descriptor digest', async () => {
  const store = await createChainDocumentStore({
    document: structuredClone(STAINED_GLASS.document), catalog: CATALOG,
  });
  const warpIndex = store.chain().findIndex((entry) => entry.label === 'warp1');
  assert.ok(warpIndex >= 0);
  const roundTrip = () => {
    assert.equal(store.replaceSpan(warpIndex, 1, []).ok, true);
    assert.equal(store.replaceSpan(warpIndex, 0, [
      { label: 'warp1', operator: 'warp.vector-noise.v2' },
    ]).ok, true);
  };

  // The fixture declares vector-noise's edge-width and envelope on no
  // instance, so the first reinsertion widens warp1 to the catalog schema.
  roundTrip();
  const widened = store.document().descriptor.parameters
    .filter((parameter) => parameter.id.startsWith('warp1.'))
    .map((parameter) => parameter.id);
  assert.ok(widened.includes('warp1.edge-width') && widened.includes('warp1.envelope'));
  const digest = store.compile().descriptor_digest;

  roundTrip();

  assert.equal(store.compile().descriptor_digest, digest);
  assertGreen(store);
});

test('reusing a label under a new operator re-seeds it from catalog defaults', async () => {
  const store = await makeStore({ mutate: (document) => {
    withoutDeclaration(document, 'sample.edge-width');
    for (const preset of document.preset_bank.presets) preset.values['sample.pattern-freq'] = 7;
  } });
  const result = store.replaceSpan(SAMPLE, 1, [{ label: 'sample', operator: 'sample.grid.v4' }]);
  assert.equal(result.ok, true);
  const document = store.document();
  assert.notEqual(catalogDefault('sample.grid.v4', 'pattern-freq'), 7);
  for (const preset of document.preset_bank.presets) {
    for (const field of catalogFields('sample.grid.v4'))
      assert.equal(preset.values[`sample.${field.id}`], field.default);
  }
  assertGreen(store);
});

test('relabel rewrites every derived id in place', async () => {
  const store = await makeStore({ mutate: (document) => {
    addStaggered(document);
    presetsDifferBy(document, { 'warp2.rotation': 1.5 });
  } });
  const rotationBefore = new Map(store.document().preset_bank.presets
    .map((preset) => [preset.preset_id, preset.values['warp2.rotation']]));
  assert.equal(store.setSelectedLabel('warp2'), true);
  const result = store.relabel('warp2', 'mirror');
  assert.equal(result.ok, true);
  const document = store.document();
  assert.deepEqual(labels(store)[WARP], 'mirror');
  assertNoIdsWithPrefix(document, 'warp2.');
  assert.ok(document.descriptor.serialization.fields.includes('mirror.rotation'));
  const staggered = document.descriptor.path_policies.find((policy) => policy.id === 'staggered');
  assert.ok(staggered.groups.includes('mirror.rotation'));
  for (const preset of document.preset_bank.presets)
    assert.equal(preset.values['mirror.rotation'], rotationBefore.get(preset.preset_id));
  assert.equal(store.selectedLabel(), 'mirror');
  assertGreen(store);
});

test('relabel refuses collisions, unknown labels and malformed labels', async () => {
  const store = await makeStore();
  assert.equal(store.relabel('warp2', 'sample').diagnostics[0].code, 'DUPLICATE_LABEL');
  assert.equal(store.relabel('nope', 'fine').diagnostics[0].code, 'UNKNOWN_LABEL');
  assert.equal(store.relabel('warp2', 'Not.Valid').diagnostics[0].code, 'INVALID_LABEL');
  assert.equal(store.relabel('warp2', 'warp2').ok, true);
  assert.equal(store.canUndo(), false);
});

test('relabel refuses to merge two scheduled interpolation groups', async () => {
  const store = await makeStore({ mutate: (document) => {
    const parameters = document.descriptor.parameters;
    parameters.find((parameter) => parameter.id === 'warp2.rotation').interpolation.group = 'warp2.spin';
    parameters.find((parameter) => parameter.id === 'camera.wander').interpolation.group = 'mirror.spin';
    addStaggered(document);
  } });
  const before = store.document();

  const result = store.relabel('warp2', 'mirror');

  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(({ code }) => code === 'INVALID_PATH_GROUP'));
  assert.deepEqual(store.document(), before);
});

test('undo reverts a whole structural edit atomically', async () => {
  const store = await makeStore({ mutate: addStaggered });
  const before = store.document();
  assert.equal(store.undo(), false);
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  const after = store.document();
  assert.notDeepEqual(after, before);
  assert.equal(store.undo(), true);
  assert.deepEqual(store.document(), before);
  assert.equal(store.canRedo(), true);
  assert.equal(store.redo(), true);
  assert.deepEqual(store.document(), after);
  assert.equal(store.redo(), false);
  assertGreen(store);
});

test('a new edit clears the redo history', async () => {
  const store = await makeStore();
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  assert.equal(store.undo(), true);
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.curl-flow.v2' }]).ok, true);
  assert.equal(store.canRedo(), false);
});

test('bypass shapes the program without touching the document', async () => {
  const store = await makeStore();
  const digestBefore = store.compile().descriptor_digest;
  assert.match(digestBefore, /^[0-9a-f]{64}$/);
  assert.equal(store.setBypassed('lens', true).ok, true);
  assert.deepEqual(store.bypassedLabels(), ['lens']);
  assert.deepEqual(store.programShape().map((entry) => entry.instance),
    ['camera', 'project', 'warp2', 'sample', 'colorize', 'modulation']);
  assert.deepEqual(store.programShape()[0],
    { instance: 'camera', operator: 'sphere.rotate.v2' });
  assert.ok(store.chain().some((entry) => entry.label === 'lens'));
  assert.equal(store.compile().descriptor_digest, digestBefore);
  assert.equal(store.setBypassed('lens', false).ok, true);
  assert.deepEqual(store.bypassedLabels(), []);
});

test('a crossing gets no bypass toggle', async () => {
  const store = await makeStore();
  const result = store.setBypassed('project', true);
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].code, 'BYPASS_CROSSING');
  assert.equal(store.setBypassed('nope', true).diagnostics[0].code, 'UNKNOWN_LABEL');
  assert.equal(store.programShape().length, store.chain().length);
});

test('modulation uses its enabled parameter and refuses session bypass', async () => {
  const store = await makeStore();
  assert.equal(store.setBypassed('modulation', true).diagnostics[0].code, 'BYPASS_MODULATION');
  assert.deepEqual(store.bypassedLabels(), []);
  assert.ok(store.programShape().some((entry) => entry.instance === 'modulation'));
  assert.equal(store.setPresetValue(FIRST, 'modulation.modulation-enabled', 'disabled').ok, true);
  assert.equal(presetValue(store, FIRST, 'modulation.modulation-enabled'), 'disabled');
  assert.equal(store.setPresetValue(FIRST, 'modulation.modulation-enabled', 'enabled').ok, true);
  assert.equal(presetValue(store, FIRST, 'modulation.modulation-enabled'), 'enabled');
});

test('bypass is pruned by removal and not restored by undo', async () => {
  const store = await makeStore();
  assert.equal(store.setBypassed('lens', true).ok, true);
  assert.equal(store.replaceSpan(1, 1, []).ok, true);
  assert.deepEqual(store.bypassedLabels(), []);
  assert.equal(store.undo(), true);
  assert.ok(store.chain().some((entry) => entry.label === 'lens'));
  assert.deepEqual(store.bypassedLabels(), []);
});

test('a bypassed label reused by a crossing loses its bypass', async () => {
  const store = await makeStore();
  assert.equal(store.setBypassed('warp2', true).ok, true);
  assert.equal(store.replaceSpan(PROJECT, 2,
    [{ label: 'warp2', operator: 'project.equirectangular.v2' }]).ok, true);
  assert.deepEqual(labels(store), ['camera', 'lens', 'warp2', 'sample', 'colorize', 'modulation']);
  assert.deepEqual(store.bypassedLabels(), []);
  assert.ok(store.programShape().some((entry) => entry.instance === 'warp2'));
});

test('modulation cannot inherit bypass from a reused label, including on redo', async () => {
  const store = await createChainDocumentStore({ document: scratchChainDocument(CATALOG), catalog: CATALOG });
  const replacement = [...store.chain().slice(1), {label: 'rotate', operator: 'color.modulate.v1'}];
  assert.equal(store.setBypassed('rotate', true).ok, true);
  assert.equal(store.replaceSpan(0, 4, replacement).ok, true);
  assert.deepEqual(store.bypassedLabels(), []);
  assert.equal(store.undo(), true);
  assert.equal(store.setBypassed('rotate', true).ok, true);
  assert.equal(store.redo(), true);
  assert.deepEqual(store.bypassedLabels(), []);
  assert.equal(store.programShape().at(-1).instance, 'rotate');
  assert.equal(store.exportDocument().descriptor.chain.at(-1).operator, 'color.modulate.v1');
});

test('a preset value write lands in the document and is validated', async () => {
  const store = await makeStore();
  const untouched = presetValue(store, SECOND, 'sample.pattern-freq');
  assert.equal(store.setPresetValue(FIRST, 'sample.pattern-freq', 7).ok, true);
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), 7);
  assert.equal(presetValue(store, SECOND, 'sample.pattern-freq'), untouched,
    'the write names one preset, never the bank');
  assert.equal(store.setPresetValue(FIRST, 'colorize.palette-mapping', 'bell').ok,
    true);
  assert.equal(presetValue(store, FIRST, 'colorize.palette-mapping'), 'bell');
  assertGreen(store);
});

test('a write outside the parameter domain leaves the store untouched', async () => {
  const store = await makeStore();
  const before = store.document();

  const wide = store.setPresetValue(FIRST, 'sample.pattern-freq', 500);
  assert.equal(wide.ok, false);
  assert.equal(wide.diagnostics[0].code, 'VALUE_OUT_OF_RANGE');
  const option = store.setPresetValue(FIRST, 'colorize.palette-mapping', 'plaid');
  assert.equal(option.diagnostics[0].code, 'INVALID_ENUM_VALUE');
  assert.equal(store.setPresetValue('dawn', 'sample.pattern-freq', 2).diagnostics[0].code,
    'UNKNOWN_PRESET');
  assert.equal(store.setPresetValue(FIRST, 'sample.nope', 2).diagnostics[0].code,
    'UNKNOWN_PARAMETER');
  assert.deepEqual(store.document(), before);
  assert.equal(store.canUndo(), false);
});

// A drag emits an onChange per pointermove: the run is one undo step, and undo
// restores the value the control held before the drag started.
test('consecutive writes to one control coalesce into one undo step', async () => {
  const store = await makeStore();
  const opening = presetValue(store, FIRST, 'sample.pattern-freq');
  for (const value of [2, 3, 4, 5]) {
    assert.equal(store.setPresetValue(FIRST, 'sample.pattern-freq', value).ok, true);
  }
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), 5);

  assert.equal(store.undo(), true);
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), opening);
  assert.equal(store.canUndo(), false);
  assert.equal(store.redo(), true);
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), 5);
});

test('ending a value run gives the next drag its own undo entry', async () => {
  const store = await makeStore();
  const opening = presetValue(store, FIRST, 'sample.pattern-freq');
  store.setPresetValue(FIRST, 'sample.pattern-freq', 2);
  store.setPresetValue(FIRST, 'sample.pattern-freq', 3);
  store.endValueRun();
  store.setPresetValue(FIRST, 'sample.pattern-freq', 4);
  store.setPresetValue(FIRST, 'sample.pattern-freq', 5);

  assert.equal(store.undo(), true);
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), 3);
  assert.equal(store.undo(), true);
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), opening);
});

test('the history keeps UNDO_DEPTH entries and drops the oldest past it', async () => {
  const store = await makeStore();
  const overflow = 5;
  // The controls alternate so each write opens its own entry.
  const walked = [];
  const refused = [];
  for (let step = 0; step < UNDO_DEPTH + overflow; step += 1) {
    const parameter = step % 2 === 0 ? 'sample.pattern-freq' : 'camera.wander';
    const value = step % 2 === 0 ? 2 + (step % 5) : (step % 10) / 10;
    if (!store.setPresetValue(FIRST, parameter, value).ok) refused.push(step);
    walked.push(presetValue(store, FIRST, 'sample.pattern-freq'));
  }
  assert.deepEqual(refused, [], 'every write must commit for the depth to be read');

  let undone = 0;
  while (store.undo()) undone += 1;
  assert.equal(undone, UNDO_DEPTH, 'the history must stop at its depth');
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'),
    walked[overflow - 1],
    'the dropped entries are the oldest, so the opening document is unreachable');

  let redone = 0;
  while (store.redo()) redone += 1;
  assert.equal(redone, UNDO_DEPTH, 'every kept entry must reapply');
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'),
    walked.at(-1));
});

test('another control, a structural edit, an undo or a redo ends the run', async () => {
  const store = await makeStore();
  assert.equal(store.setPresetValue(FIRST, 'sample.pattern-freq', 2).ok, true);
  assert.equal(store.setPresetValue(FIRST, 'camera.wander', 0.5).ok, true);
  assert.equal(store.setPresetValue(SECOND, 'camera.wander', 0.25).ok, true);
  assert.equal(store.undo(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.canUndo(), false);

  assert.equal(store.setPresetValue(FIRST, 'sample.pattern-freq', 3).ok, true);
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  assert.equal(store.setPresetValue(FIRST, 'sample.pattern-freq', 4).ok, true);
  assert.equal(store.undo(), true);
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), 3);
  assert.equal(labels(store).includes('warp'), true,
    'the structural edit opened its own entry and survives the value undo');

  assert.equal(store.redo(), true);
  assert.equal(store.setPresetValue(FIRST, 'sample.pattern-freq', 6).ok, true);
  assert.equal(store.undo(), true);
  assert.equal(presetValue(store, FIRST, 'sample.pattern-freq'), 4,
    'a redo ends the run, so the write after it opens a new entry');
});

test('legality lists every operator with reasons for the illegal', async () => {
  const store = await makeStore();
  const gap = store.legalInsertions(WARP);
  assert.equal(gap.length, CATALOG.operators.length);
  const byId = new Map(gap.map((entry) => [entry.operator.id, entry]));
  assert.deepEqual(byId.get('warp.wave-shear.v2'),
    { operator: CATALOG.operators.find((operator) => operator.id === 'warp.wave-shear.v2'), legal: true });
  assert.equal(byId.get('sphere.rotate.v2').legal, false);
  assert.match(byId.get('sphere.rotate.v2').reason, /consumes the sphere carrier/);
  assert.equal(byId.get('sample.grid.v4').legal, false);
  assert.match(byId.get('sample.grid.v4').reason, /produces the field carrier/);

  const span = store.legalReplacements(PROJECT, 1);
  const spanById = new Map(span.map((entry) => [entry.operator.id, entry]));
  assert.equal(spanById.get('project.bonne.v3').legal, true);
  assert.equal(spanById.get('warp.affine.v4').legal, false);
  assert.throws(() => store.legalInsertions(99), RangeError);
});

test('the palette socket is replaceable only by operators that exit on the color carrier', async () => {
  const store = await makeStore();
  const palette = store.chain().findIndex((entry) => entry.operator === 'colorize.generated-palette.v4');
  const exits = CATALOG.operators
    .filter((operator) => operator.input === 'field' && operator.output === 'color')
    .map((operator) => operator.id);
  assert.ok(exits.length > 0);
  assert.deepEqual(store.legalReplacements(palette, 1)
    .filter((entry) => entry.legal).map((entry) => entry.operator.id), exits);
  const transfer = store.legalReplacements(palette, 1)
    .find((entry) => entry.operator.id === 'field.transfer.ridge.v2');
  assert.equal(transfer.legal, false);
  assert.match(transfer.reason, /the chain needs color here/);
});

test('a refused multi-parameter edit preserves the document and undo history', async () => {
  const store = await makeStore();
  const before = store.document();
  const preset = before.preset_bank.presets[0].preset_id;
  const result = store.setPresetValues(preset, {'sample.pattern-freq': 3, 'camera.wander': 99});
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].code, 'VALUE_OUT_OF_RANGE');
  assert.deepEqual(store.document(), before);
  assert.equal(store.canUndo(), false);
});

test('legality agrees with replaceSpan', async () => {
  const store = await makeStore();
  const before = store.document();
  for (const remove of [0, 1]) {
    const length = store.chain().length;
    for (let index = 0; index <= length - remove; index += 1) {
      const entries = remove === 0 ? store.legalInsertions(index) : store.legalReplacements(index, 1);
      assert.ok(entries.length > 0);
      for (const entry of entries) {
        const result = store.replaceSpan(index, remove, [{ operator: entry.operator.id }]);
        assert.equal(result.ok, entry.legal, `${index}/${remove}/${entry.operator.id}`);
        if (result.ok) store.undo();
        assert.deepEqual(store.document(), before);
      }
    }
  }
});

test('legalSequences bridges a span with a run of crossings', async () => {
  const store = await makeStore();
  /** @param {Array<{operators: Array<{id: string}>}>} entries */
  const ids = (entries) => entries.map(({ operators }) =>
    operators.map((operator) => operator.id).join(' '));

  // A plane endomorphism's span takes the removal and every plane-to-plane operator.
  const endomorphism = store.legalSequences(WARP, 1, 3);
  assert.equal(ids(endomorphism)[0], '');
  assert.equal(endomorphism.every(({ operators }) => operators.length <= 1), true);
  assert.deepEqual(ids(store.legalSequences(PROJECT, 1, 3)),
    store.legalReplacements(PROJECT, 1)
      .filter((entry) => entry.legal).map((entry) => entry.operator.id),
    'a span no longer run can bridge keeps its one-operator set');

  // With the warp removed, Project and Sample are adjacent crossings.
  assert.equal(store.replaceSpan(WARP, 1, []).ok, true);
  const expansions = ids(store.legalSequences(PROJECT, 2, 3));
  const crossings = (input, output) => CATALOG.operators.filter(
    (operator) => operator.input === input && operator.output === output).length;
  assert.equal(expansions.length, crossings('sphere', 'field')
    + crossings('sphere', 'plane') * crossings('plane', 'field'));
  assert.equal(expansions.includes('project.stereographic.v2 sample.grid.v4'), true);
  assert.deepEqual(ids(store.legalSequences(PROJECT, 2, 2)), expansions,
    'a run exactly maxLength crossings long is enumerated');
  assert.equal(store.replaceSpan(PROJECT, 2, [
    { operator: 'project.stereographic.v2' }, { operator: 'sample.grid.v4' }]).ok, true);
  assert.deepEqual(store.chain().slice(PROJECT).map((entry) => entry.operator),
    ['project.stereographic.v2', 'sample.grid.v4', 'colorize.generated-palette.v4',
      'color.modulate.v1']);
  assertGreen(store);
  assert.throws(() => store.legalSequences(99, 0, 1), RangeError);
});

test('an exhausted operator budget refuses insertion but not replacement', async () => {
  const catalog = structuredClone(CATALOG);
  catalog.budgets.max_chain_ops = 7;
  const store = await makeStore({ catalog });
  for (const entry of store.legalInsertions(WARP)) {
    assert.equal(entry.legal, false);
    assert.match(entry.reason, /carrier|operator budget/);
  }
  const insertion = store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]);
  assert.equal(insertion.ok, false);
  assert.equal(insertion.diagnostics[0].code, 'BUDGET_EXCEEDED');
  const swap = store.legalReplacements(WARP, 1);
  assert.equal(swap.find((entry) => entry.operator.id === 'warp.affine.v4').legal, true);
});

test('arena accounting honors per_param_name_bytes when declared', async () => {
  const catalog = structuredClone(CATALOG);
  const operators = new Map(catalog.operators.map((operator) => [operator.id, operator]));
  const baseOps = BASE.document.descriptor.chain.map((entry) => operators.get(entry.operator));
  const insertionOps = [...baseOps, operators.get('warp.wave-shear.v2')];
  const budget = Math.floor((compiler.chainArenaBytes(baseOps, catalog.budgets)
    + compiler.chainArenaBytes(insertionOps, catalog.budgets)) / 2);
  catalog.budgets.arena_bytes = budget;
  const store = await makeStore({ catalog });
  const entry = store.legalInsertions(WARP)
    .find((candidate) => candidate.operator.id === 'warp.wave-shear.v2');
  assert.equal(entry.legal, false);
  assert.match(entry.reason, /arena bytes/);
  const unnamed = structuredClone(CATALOG);
  delete unnamed.budgets.per_param_name_bytes;
  unnamed.budgets.arena_bytes = budget;
  const uncounted = await makeStore({ catalog: unnamed });
  assert.equal(uncounted.legalInsertions(WARP)
    .find((candidate) => candidate.operator.id === 'warp.wave-shear.v2').legal, true);
  const base = await makeStore();
  assert.equal(base.legalInsertions(WARP)
    .find((candidate) => candidate.operator.id === 'warp.wave-shear.v2').legal, true);
});

test('insertion legality costs the operator at its gap, not at the chain end', async () => {
  const fixture = structuredClone(CATALOG);
  fixture.budgets.per_op_overhead_bytes = 0;
  fixture.budgets.per_param_name_bytes = 0;
  for (const operator of fixture.operators) operator.blocks = {};
  const operators = new Map(fixture.operators.map((operator) => [operator.id, operator]));
  operators.get('sphere.rotate.v2').blocks = { param: { size: 1, align: 8 } };
  operators.get('project.stereographic.v2').blocks = { param: { size: 1, align: 8 } };
  operators.get('sphere.lens.glitch.v2').blocks = { param: { size: 1, align: 1 } };
  operators.get('sphere.lens.twist.v2').blocks = { param: { size: 4, align: 4 } };
  const baseOps = BASE.document.descriptor.chain.map((entry) => operators.get(entry.operator));
  const bytesAt = (id, index) => compiler.chainArenaBytes(
    [...baseOps.slice(0, index), operators.get(id), ...baseOps.slice(index)], fixture.budgets);
  const legalityAt = async (id, index, arenaBytes) => {
    const catalog = structuredClone(fixture);
    catalog.budgets.arena_bytes = arenaBytes;
    const store = await makeStore({ catalog });
    const entry = store.legalInsertions(index).find((candidate) => candidate.operator.id === id);
    assert.equal(store.replaceSpan(index, 0, [{ operator: id }]).ok, entry.legal);
    return entry;
  };

  const glitch = 'sphere.lens.glitch.v2';
  assert.ok(bytesAt(glitch, 0) > bytesAt(glitch, baseOps.length),
    'alignment padding makes the gap dearer than the end');
  const dearer = await legalityAt(glitch, 0, bytesAt(glitch, 0) - 1);
  assert.equal(dearer.legal, false);
  assert.match(dearer.reason, /arena bytes/);

  const twist = 'sphere.lens.twist.v2';
  assert.ok(bytesAt(twist, PROJECT) < bytesAt(twist, baseOps.length),
    'alignment padding makes the end dearer than the gap');
  assert.equal((await legalityAt(twist, PROJECT, bytesAt(twist, PROJECT))).legal, true);
});

test('chainArenaBytes matches a mixed-alignment golden and validator diagnostic wiring', () => {
  // The validator reports the shared cursor's cost.
  const probe = structuredClone(CATALOG);
  probe.budgets.arena_bytes = 0;
  const operators = new Map(CATALOG.operators.map(
    (operator) => [operator.id, operator]));
  const validatorBytes = (chain) => {
    const diagnostic = compiler.validateShaderDocument(
      scratchChainDocument(probe, chain), { catalog: probe })
      .find((entry) => entry.message.includes('arena bytes'));
    assert.ok(diagnostic, 'the validator reports an arena figure');
    return Number(/needs (\d+) arena bytes/.exec(diagnostic.message)[1]);
  };
  const aligned = structuredClone(probe);
  aligned.budgets.per_op_overhead_bytes = 1;
  aligned.budgets.per_param_name_bytes = 0;
  for (const operator of aligned.operators) operator.blocks = {};
  const alignedOperators = new Map(aligned.operators.map((operator) => [operator.id, operator]));
  alignedOperators.get('sphere.rotate.v2').blocks = {
    param: { size: 5, align: 8 },
    prepared: { size: 3, align: 16 },
    state: { size: 7, align: 4 },
  };
  alignedOperators.get('project.equirectangular.v2').blocks = {
    param: { size: 2, align: 32 },
  };
  // Block ends: 5, 19, 27; overhead -> 28; projection -> 34; overheads -> 37.
  assert.equal(compiler.chainArenaBytes(DEFAULT_SCRATCH_CHAIN.map(
    (entry) => alignedOperators.get(entry.operator)), aligned.budgets), 37);
  const chains = [
    DEFAULT_SCRATCH_CHAIN,
    BASE.document.descriptor.chain,
    [
      { label: 'camera', operator: 'sphere.rotate.v2' },
      { label: 'glitch', operator: 'sphere.lens.glitch.v2' },
      { label: 'project', operator: 'project.stereographic.v2' },
      { label: 'sample', operator: 'sample.tessellation.v3' },
      { label: 'colorize', operator: 'colorize.generated-palette.v4' },
    ],
  ];
  const endomorphisms = [
    'sphere.lens.glitch.v2', 'sphere.lens.twist.v2',
    'sphere.lens.kaleidoscope.v2', 'sphere.displace.curl.v2',
  ];
  for (const operator of endomorphisms) {
    for (const count of [1, 2, 3, 7, 13]) {
      chains.push([
        ...Array.from({ length: count },
          (unused, index) => ({ label: `endo${index}`, operator })),
        { label: 'project', operator: 'project.stereographic.v2' },
        { label: 'sample', operator: 'sample.grid.v4' },
        { label: 'colorize', operator: 'colorize.generated-palette.v4' },
      ]);
    }
  }
  for (const chain of chains) {
    const ops = chain.map((entry) => operators.get(entry.operator));
    assert.equal(compiler.chainArenaBytes(ops, probe.budgets), validatorBytes(chain),
      chain.map((entry) => entry.operator).join(' -> '));
  }
});

test('a removal preserves neighbouring edges when their presets become identical', async () => {
  const store = await makeStore({
    mutate: (document) => presetsDifferBy(document, { 'warp2.rotation': 1.5 }),
  });
  const edges = store.document().preset_bank.edges;
  assert.equal(store.replaceSpan(WARP, 1, []).ok, true);
  const bank = store.document().preset_bank;
  assert.deepEqual(bank.presets[0].values, bank.presets[1].values);
  assert.deepEqual(bank.edges, edges);
  assertGreen(store);
});

test('automatic labels reserve later explicit labels in the sequence', async () => {
  const store = await makeStore();
  assert.deepEqual(store.replaceSpan(WARP, 0, [
    { operator: 'warp.wave-shear.v2' },
    { label: 'warp', operator: 'warp.wave-shear.v2' },
  ]), { ok: true });
  assert.deepEqual(store.chain().slice(WARP, WARP + 2).map((entry) => entry.label),
    ['warp1', 'warp']);
  assertGreen(store);
});

test('a removal preserves authored edges between identical presets', async () => {
  const store = await makeStore({ mutate: (document) => presetsDifferBy(document, {}) });
  const edges = store.document().preset_bank.edges;
  assert.equal(store.replaceSpan(WARP, 1, []).ok, true);
  assert.deepEqual(store.document().preset_bank.edges, edges);
  assertGreen(store);
});

test('edges between presets that still differ survive a removal', async () => {
  const store = await makeStore({
    mutate: (document) => presetsDifferBy(document,
      { 'warp2.rotation': 1.5, 'sample.speed': 0.2 }),
  });
  assert.equal(store.replaceSpan(WARP, 1, []).ok, true);
  assert.equal(store.document().preset_bank.edges.length, 2);
  assertGreen(store);
});

test('selection tracks the live chain', async () => {
  const store = await makeStore();
  assert.equal(store.selectedLabel(), null);
  assert.equal(store.setSelectedLabel('nope'), false);
  assert.equal(store.setSelectedLabel('warp2'), true);
  assert.equal(store.selectedLabel(), 'warp2');
  assert.equal(store.replaceSpan(WARP, 1, []).ok, true);
  assert.equal(store.selectedLabel(), null);
  assert.equal(store.setSelectedLabel(null), true);
});

test('compile recomputes digests on demand', async () => {
  const store = await makeStore();
  const first = store.compile();
  assert.equal(first.status, 'VALID');
  assert.equal(first.descriptor_digest, BASE.descriptor_digest);
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  const second = store.compile();
  assert.equal(second.status, 'VALID');
  assert.notEqual(second.descriptor_digest, first.descriptor_digest);
});

test('document() returns an isolated copy', async () => {
  const store = await makeStore();
  const copy = store.document();
  copy.descriptor.chain.length = 0;
  copy.preset_bank.presets[0].values['sample.speed'] = 99;
  assertGreen(store);
  assert.equal(store.chain().length, 7);
});

test('a malformed span or sequence is refused without side effects', async () => {
  const store = await makeStore();
  assert.equal(store.replaceSpan(-1, 0, []).diagnostics[0].code, 'INVALID_SPAN');
  assert.equal(store.replaceSpan(0, 99, []).diagnostics[0].code, 'INVALID_SPAN');
  assert.equal(store.replaceSpan(2.5, 0, []).diagnostics[0].code, 'INVALID_SPAN');
  assert.equal(store.replaceSpan(0, 0, 'nope').diagnostics[0].code, 'INVALID_SEQUENCE');
  assert.equal(store.replaceSpan(0, 0, [null]).diagnostics[0].code, 'INVALID_SEQUENCE');
  assert.equal(store.canUndo(), false);
  assertGreen(store);
});

// The workbench opens on this document, so it must be valid by construction.
test('the scratch document compiles clean against the catalog', async () => {
  const compiled = compiler.compileShaderDocument(scratchChainDocument(CATALOG),
    { catalog: CATALOG });
  assert.equal(compiled.status, 'VALID');
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(compiled.document.descriptor.chain, [...DEFAULT_SCRATCH_CHAIN]);
  assert.equal(compiled.document.preset_bank.presets.length, 1);
  const values = compiled.document.preset_bank.presets[0].values;
  assert.equal(values['sample.coordinate-system'], 'equirectangular');
  for (const { label, operator } of DEFAULT_SCRATCH_CHAIN) {
    for (const field of catalogFields(operator)) {
      if (`${label}.${field.id}` === 'sample.coordinate-system') continue;
      assert.equal(values[`${label}.${field.id}`], field.default,
        'the one preset carries the catalog defaults');
    }
  }
  assert.deepEqual(Object.keys(values).sort(),
    compiled.document.descriptor.parameters.map((parameter) => parameter.id).sort());
  const units = new Map(compiled.document.descriptor.parameters.map(
    (parameter) => [parameter.id, parameter.unit]));
  assert.equal(units.get('colorize.phase-oscillation-speed'), 'turn-per-frame');
  assert.equal(units.get('project.projection-spin-speed'), 'radian-per-frame');
  assert.equal(units.get('sample.center-azimuth'), 'radian');
  assert.equal(units.get('sample.center-polar'), 'radian');
  assert.equal(units.get('colorize.palette-mapping'), 'mode');
  assert.equal(units.get('colorize.palette-cycle-speed'), 'ratio');
});

test('the store adopts the scratch document and edits it', async () => {
  const store = await createChainDocumentStore({
    document: scratchChainDocument(CATALOG), catalog: CATALOG,
  });
  const scratch = DEFAULT_SCRATCH_CHAIN.map((entry) => entry.label);
  assert.deepEqual(labels(store), scratch);

  assert.equal(store.replaceSpan(1, 0, [{ operator: 'sphere.lens.mobius.v3' }]).ok, true);
  assertGreen(store);
  assert.deepEqual(labels(store), [scratch[0], 'lens', ...scratch.slice(1)]);
});

test('the scratch builder refuses an operator the catalog lacks', () => {
  assert.throws(() => scratchChainDocument(CATALOG,
    [...DEFAULT_SCRATCH_CHAIN, { label: 'ghost', operator: 'warp.nope.v2' }]),
  /carries no operator "warp\.nope\.v2"/);
  assert.throws(() => scratchChainDocument({}), /carries no operator "sphere\.rotate\.v2"/);
});

test('the scratch document owns its chain', () => {
  const chain = DEFAULT_SCRATCH_CHAIN.map((entry) => ({ ...entry }));
  const document = scratchChainDocument(CATALOG, chain);
  assert.deepEqual(document.descriptor.chain, chain);
  document.descriptor.chain[0].label = 'spin';
  document.descriptor.chain.pop();
  assert.deepEqual(chain, DEFAULT_SCRATCH_CHAIN);
  const defaults = scratchChainDocument(CATALOG);
  assert.equal(Object.isFrozen(defaults.descriptor.chain), false);
  assert.equal(Object.isFrozen(defaults.descriptor.chain[0]), false);
});

test('an injected compiler handles store validation', async () => {
  let imports = 0;
  let validations = 0;
  const store = await createChainDocumentStore({
    document: structuredClone(BASE.document), catalog: CATALOG,
    importCompiler: async () => {
      imports++;
      return { ...compiler, validateShaderDocument: (...args) => {
        validations++;
        return compiler.validateShaderDocument(...args);
      } };
    },
  });
  assert.equal(imports, 1);
  assert.ok(validations > 0);
  const constructionValidations = validations;
  assert.equal(store.replaceSpan(1, 0, [{ operator: 'sphere.lens.mobius.v3' }]).ok, true);
  assert.ok(validations > constructionValidations);
  assertGreen(store);
});

test('a thrown document error refuses the edit with its diagnostic', async () => {
  /** @type {Error|null} */
  let failure = null;
  const store = await createChainDocumentStore({
    document: structuredClone(BASE.document), catalog: CATALOG,
    importCompiler: async () => ({ ...compiler, validateShaderDocument: (...args) => {
      if (failure !== null) throw failure;
      return compiler.validateShaderDocument(...args);
    } }),
  });
  const before = store.document();
  const documentError = new compiler.ShaderDocumentError(
    'parse', 'STRING_LIMIT', '$.descriptor', 'The document string limit was exceeded.');
  failure = documentError;
  assert.deepEqual(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]),
    { ok: false, diagnostics: [documentError.diagnostic()] });
  assert.deepEqual(store.document(), before);
  assert.equal(store.canUndo(), false);
  failure = new Error('validator crashed');
  assert.throws(() => store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]),
    /validator crashed/);
});

test('renaming a bypassed stage carries its bypass onto the new label', async () => {
  const store = await makeStore();
  assert.equal(store.setBypassed('lens', true).ok, true);
  assert.equal(store.relabel('lens', 'mirror').ok, true);
  assert.deepEqual(store.bypassedLabels(), ['mirror']);
  assert.ok(store.chain().some((entry) => entry.label === 'mirror'));
  assert.ok(store.programShape().every((entry) => entry.instance !== 'mirror'));
  assert.equal(store.setBypassed('mirror', false).ok, true);
  assert.ok(store.programShape().some((entry) => entry.instance === 'mirror'));
});

test('a refused structural edit preserves the redo document', async () => {
  const store = await makeStore();
  assert.equal(store.replaceSpan(WARP, 0, [{ operator: 'warp.wave-shear.v2' }]).ok, true);
  const edited = store.document();
  assert.equal(store.undo(), true);
  const undone = store.document();
  assert.equal(store.replaceSpan(PROJECT, 1, []).ok, false);
  assert.deepEqual(store.document(), undone);
  assert.equal(store.canRedo(), true);
  assert.equal(store.redo(), true);
  assert.deepEqual(store.document(), edited);
});

test('chain labels use the compiler grammar', async () => {
  for (const [label, valid] of [
    ['orbit', true], ['orbit-two', true], ['orbit2', true], ['Orbit', false],
    ['2orbit', false], ['orbit--two', false], ['orbit_', false], ['', false],
  ]) {
    const store = await makeStore();
    assert.equal(store.relabel('camera', label).ok, valid, label);
  }
});

test('radian periodicity is independent of a catalog field bound', () => {
  const catalog = structuredClone(CATALOG);
  const peirce = catalog.operators.find((operator) => operator.id === 'project.peirce.v3');
  const field = peirce.params.find((parameter) => parameter.curve === 'shortest-periodic');
  assert.ok(field);
  field.max = Math.PI;
  const document = scratchChainDocument(catalog, DEFAULT_SCRATCH_CHAIN.map((entry) =>
    entry.label === 'project' ? { ...entry, operator: 'project.peirce.v3' } : entry));
  const parameter = document.descriptor.parameters.find((entry) => entry.id === `project.${field.id}`);
  assert.equal(parameter.domain.maximum, Math.fround(Math.PI));
  assert.equal(parameter.interpolation.period, Math.fround(2 * Math.PI));
  assert.deepEqual(compiler.validateShaderDocument(document, { catalog }), []);
});

test('catalog fallback declarations preserve authored domains and leave load untouched', async () => {
  const store = await makeStore();
  const before = store.document();
  const digest = store.compile().descriptor_digest;
  const declarations = store.parameterDeclarations();
  for (const authored of before.descriptor.parameters)
    assert.deepEqual(declarations.find((parameter) => parameter.id === authored.id), authored);
  for (const entry of store.chain()) {
    const operator = CATALOG.operators.find((operator) => operator.id === entry.operator);
    for (const field of operator.params)
      assert.ok(declarations.some((parameter) => parameter.id === `${entry.label}.${field.id}`));
  }
  declarations[0].default = -999;
  assert.deepEqual(store.document(), before);
  assert.equal(store.compile().descriptor_digest, digest);
  assert.equal(store.canUndo(), false);
});

test('editing an undeclared field backfills presets and policies atomically with undo', async () => {
  const store = await makeStore({ mutate: addStaggered });
  const before = store.document();
  const parameter = store.parameterDeclarations().find((parameter) =>
    !before.descriptor.parameters.some((authored) => authored.id === parameter.id));
  assert.ok(parameter);
  const presetId = before.preset_bank.presets[0].preset_id;
  assert.equal(store.setPresetValue(presetId, parameter.id, parameter.domain.maximum + 1).ok, false);
  assert.deepEqual(store.document(), before);
  assert.equal(store.canUndo(), false);
  assert.equal(store.setPresetValue(presetId, parameter.id, parameter.domain.maximum).ok, true);
  const after = store.document();
  assert.deepEqual(after.descriptor.parameters.at(-1), parameter);
  assert.equal(after.descriptor.serialization.fields.at(-1), parameter.id);
  assert.ok(after.descriptor.path_policies.find((policy) => policy.id === 'staggered')
    .groups.includes(parameter.id));
  for (const preset of after.preset_bank.presets)
    assert.equal(preset.values[parameter.id], preset.preset_id === presetId
      ? parameter.domain.maximum : parameter.default);
  assertGreen(store);
  store.undo();
  assert.deepEqual(store.document(), before);
  store.redo();
  assert.deepEqual(store.document(), after);
});

test('new kaleidoscope instances retain the loaded authored symmetry default', async () => {
  const authored = catalogFields('sphere.lens.kaleidoscope.v2')
    .find((field) => field.id === 'symmetry').values.at(-1);
  assert.notEqual(authored, catalogDefault('sphere.lens.kaleidoscope.v2', 'symmetry'));
  const store = await makeStore({ mutate: (document) => {
    document.descriptor.parameters.find((p) => p.id === 'lens.symmetry').default = authored;
  } });
  assert.deepEqual(store.replaceSpan(1, 0,
    [{ label: 'mirror2', operator: 'sphere.lens.kaleidoscope.v2' }]), { ok: true });
  const doc = store.document();
  assert.equal(doc.descriptor.parameters.find((p) => p.id === 'mirror2.symmetry').default,
    authored);
  for (const preset of doc.preset_bank.presets)
    assert.equal(preset.values['mirror2.symmetry'], authored);
});

test('relabel rewrites an authored interpolation group', async () => {
  const store = await makeStore({ mutate: (doc) => {
    const parameter = doc.descriptor.parameters.find((p) => p.id === 'warp2.rotation');
    parameter.interpolation.group = 'warp2.mix';
  } });
  assert.equal(store.relabel('warp2', 'warp').ok, true);
  assert.equal(store.document().descriptor.parameters.find((p) => p.id === 'warp.rotation')
    .interpolation.group, 'warp.mix');
});

test('new instances remap authored interpolation groups to their own labels', async () => {
  const store = await makeStore({ mutate: (doc) => {
    doc.descriptor.parameters.find((p) => p.id === 'warp2.rotation').interpolation.group = 'warp2.mix';
  } });
  const operator = store.chain().find((entry) => entry.label === 'warp2').operator;
  assert.equal(store.replaceSpan(3, 0, [{ label: 'warp3', operator }]).ok, true);
  assert.equal(store.document().descriptor.parameters.find((p) => p.id === 'warp3.rotation')
    .interpolation.group, 'warp3.mix');
});

test('declaration queries avoid cloning and follow committed replacement and undo', async () => {
  const store = await makeStore();
  const clone = globalThis.structuredClone;
  try {
    globalThis.structuredClone = () => assert.fail('declaration lookup cloned the document');
    assert.equal(store.declares('project.singularity-fade'), true);
    assert.equal(store.declares('missing.parameter'), false);
  } finally {
    globalThis.structuredClone = clone;
  }
  assert.equal(store.replaceSpan(PROJECT, 1,
    [{ label: 'project', operator: 'project.bonne.v3' }]).ok, true);
  assert.equal(store.declares('project.singularity-fade'), false);
  assert.equal(store.declares('project.central-meridian'), true);
  store.undo();
  assert.equal(store.declares('project.singularity-fade'), true);
});

const SNAPSHOT_CHAIN = DEFAULT_SCRATCH_CHAIN.map(({ label, operator }) => ({ instance: label, operator }));

test('a chain snapshot imports its chain and maps enum indices to option ids', () => {
  const document = documentFromChainSnapshot({ schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION,
    chain: SNAPSHOT_CHAIN, modulation: [], parameters: [
      { name: 'sample.coverage-mode', value: 2 },
      { name: 'rotate.wander', value: 0.25 },
    ] }, CATALOG);
  assert.deepEqual(document.descriptor.chain, [...DEFAULT_SCRATCH_CHAIN]);
  assert.equal(document.document_id, 'imported-chain');
  const values = document.preset_bank.presets[0].values;
  assert.equal(values['sample.coverage-mode'], 'weight-squared');
  assert.equal(values['rotate.wander'], 0.25);
});

test('a chain snapshot imports current Twist angles unchanged', () => {
  const twist = CATALOG.operators.find((operator) => operator.id === 'sphere.lens.twist.v2');
  const snapshot = {schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION, modulation: [],
    chain: [{instance: 'lens', operator: twist.id}, ...SNAPSHOT_CHAIN],
    parameters: [{name: 'lens.twist-angle', value: -8}, {name: 'lens.twist-distribution', value: 0.5}],
  };
  const before = structuredClone(snapshot);
  const document = documentFromChainSnapshot(snapshot, CATALOG);
  const values = document.preset_bank.presets[0].values;
  assert.equal(values['lens.twist-angle'], -8);
  assert.equal(values['lens.twist-distribution'], 0.5);
  assert.deepEqual(compiler.validateShaderDocument(document, {catalog: CATALOG}), []);
  assert.deepEqual(snapshot, before);
});

test('a chain snapshot refuses retired Twist rate parameters', () => {
  const snapshot = {schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION, modulation: [],
    chain: [{instance: 'lens', operator: 'sphere.lens.twist.v2'}, ...SNAPSHOT_CHAIN],
    parameters: [{name: 'lens.twist-rate', value: -4}],
  };
  assert.throws(() => documentFromChainSnapshot(snapshot, CATALOG),
    /unknown chain snapshot parameter: lens\.twist-rate/);
});

test('a chain snapshot import refuses unknown parameters and unsupported shapes', () => {
  assert.throws(() => documentFromChainSnapshot({ schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION,
    chain: SNAPSHOT_CHAIN, modulation: [], parameters: [{ name: 'missing.parameter', value: 0 }] }, CATALOG),
  /unknown chain snapshot parameter: missing\.parameter/);
  for (const snapshot of [null, { schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION + 1, chain: SNAPSHOT_CHAIN, modulation: [], parameters: [] },
    { schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION, chain: null, parameters: [], modulation: [] },
    { schemaVersion: 4, chain: SNAPSHOT_CHAIN, parameters: [], modulation: [] },
    { schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION, chain: SNAPSHOT_CHAIN, parameters: [] },
    { schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION, chain: SNAPSHOT_CHAIN, modulation: [], parameters: null }])
    assert.throws(() => documentFromChainSnapshot(snapshot, CATALOG), /unsupported chain snapshot/);
});

test('a chain snapshot imports every modulation field under its instance label', () => {
  const recipe = modulationRecipe();
  Object.assign(recipe, {enabled: false, source: 3, evaluation: 0});
  Object.assign(recipe.noise, {scale: 2.5, speed: -0.4, contrast: 1.2, basis: 2, variant: 1});
  Object.assign(recipe.mechanic, {kind: 2, amount: 0.75});
  for (const [index, source] of ['sine', 'interference', 'grid'].entries()) {
    Object.assign(recipe[source], {axis: [1, 2, 3], frequency: 4 + index, offset: -2, speed: 0.5});
    if (source !== 'sine') Object.assign(recipe[source], {axisB: [-3, -2, -1], frequencyB: 7, offsetB: 8});
  }
  const chain = [...SNAPSHOT_CHAIN, {instance: 'ink', operator: 'color.modulate.v1'}];
  const document = documentFromChainSnapshot({schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION, chain, parameters: [],
    modulation: [{instance: 'ink', recipe}]}, CATALOG);
  const expected = {
    'modulation-enabled': 'disabled', 'modulation-source': 'sphere-smooth-grid',
    'modulation-evaluation': 'direct', 'modulation-mechanic': 'opacity', 'modulation-amount': 0.75,
    'pattern-noise-basis': 'ridged3', 'pattern-noise-variant': 'octave-contour',
    'pattern-scale': 2.5, 'pattern-speed': -0.4, 'pattern-contrast': 1.2,
  };
  for (const [index, source] of ['sine', 'interference', 'grid'].entries()) {
    for (const [component, axis] of ['x', 'y', 'z'].entries()) {
      expected[`${source}-axis-${axis}`] = component + 1;
      if (source !== 'sine') expected[`${source}-axis-b-${axis}`] = component - 3;
    }
    Object.assign(expected, {[`${source}-frequency`]: 4 + index,
      [`${source}-offset`]: -2, [`${source}-speed`]: 0.5});
    if (source !== 'sine') Object.assign(expected, {[`${source}-frequency-b`]: 7, [`${source}-offset-b`]: 8});
  }
  const values = document.preset_bank.presets[0].values;
  for (const [field, value] of Object.entries(expected)) assert.equal(values[`ink.${field}`], value, field);
});
