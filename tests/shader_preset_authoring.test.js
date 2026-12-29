import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileShaderDocument, promotionDiagnostics, validateShaderDocument} from '../generated/shader/shader_workbench.mjs';
import {createChainDocumentStore, scratchChainDocument} from '../src/workbench/shader/chain_document_store.js';
import {DEFAULT_PRESET_DWELL, DEFAULT_TRANSITION_DURATION, DEFAULT_POLAR_TRANSITION_DURATION} from '../src/workbench/shader/chain_preset_bank.js';
import {createPresetTransport} from '../src/workbench/shader/chain_preset_transport.js';
import {CATALOG as catalog, withoutDeclaration} from './helpers/chain_study.js';

const sourceChain = [
  {label: 'project', operator: 'project.equirectangular.v2'},
  {label: 'paint', operator: 'sample.grid.v4'},
  {label: 'color', operator: 'colorize.generated-palette.v4'},
];

const fixture = () => scratchChainDocument(catalog, sourceChain);
const open = (document = fixture()) => createChainDocumentStore({document, catalog});
const first = 'catalog-defaults';
const bank = (store) => store.document().preset_bank;
const edges = (store) => bank(store).edges.map(({from, to, duration, easing}) => [from, to, duration, easing]);

test('bank edits preserve surviving edges and undo and redo the ring atomically', async () => {
  const store = await open();
  assert.equal(store.deletePreset(first).ok, false);
  assert.equal(store.canUndo(), false);
  const a = store.appendPreset(first);
  assert.equal(a.ok, true);
  const b = store.appendPreset(a.presetId);
  assert.equal(b.ok, true);
  const {presetId: second} = a;
  const {presetId: third} = b;
  assert.equal(store.setPresetEdge(first, second, {duration: 63, easing: 'LINEAR'}).ok, true);
  assert.ok(bank(store).presets.every((preset) => !Object.hasOwn(preset, 'display_name')));
  assert.deepEqual(edges(store), [
    [first, second, 63, 'LINEAR'], [second, third, DEFAULT_TRANSITION_DURATION, 'EASE_IN_OUT_SIN'], [third, first, DEFAULT_TRANSITION_DURATION, 'EASE_IN_OUT_SIN'],
  ]);
  assert.equal(store.movePreset(third, 1).ok, true);
  assert.deepEqual(bank(store).choreography.generated_order, [first, third, second]);
  assert.deepEqual(edges(store), [
    [first, third, 63, 'LINEAR'], [third, second, DEFAULT_TRANSITION_DURATION, 'EASE_IN_OUT_SIN'], [second, first, DEFAULT_TRANSITION_DURATION, 'EASE_IN_OUT_SIN'],
  ]);
  const moved = store.document();
  assert.equal(store.undo(), true);
  assert.equal(edges(store)[0][2], 63);
  assert.equal(store.redo(), true);
  assert.deepEqual(store.document(), moved);
  assert.equal(store.deletePreset(third).ok, true);
  assert.deepEqual(edges(store), [[second, first, DEFAULT_TRANSITION_DURATION, 'EASE_IN_OUT_SIN'], [first, second, 63, 'LINEAR']]);
  assert.deepEqual(validateShaderDocument(store.exportDocument(), {catalog}), []);
});

test('leaving a polar segue resets only an untouched timing pair', async () => {
  const store = await open();
  const second = store.appendPreset(first).presetId;
  const set = (settings) => assert.equal(store.setPresetEdge(first, second, settings).ok, true);
  set({segue: 'FADE'});
  set({segue: 'CRUMBLE'});
  assert.deepEqual(edges(store)[0], [first, second, DEFAULT_POLAR_TRANSITION_DURATION, 'LINEAR']);
  set({segue: 'MELT'});
  assert.deepEqual(edges(store)[0], [first, second, DEFAULT_POLAR_TRANSITION_DURATION, 'LINEAR']);
  set({segue: 'FADE'});
  assert.deepEqual(edges(store)[0], [first, second, DEFAULT_TRANSITION_DURATION, 'EASE_IN_OUT_SIN']);
  set({segue: 'CRUMBLE'});
  set({duration: 51});
  set({segue: 'CIRCLE'});
  assert.deepEqual(edges(store)[0], [first, second, 51, 'LINEAR']);
  set({segue: 'MELT'});
  set({easing: 'EASE_OUT_EXPO'});
  set({segue: 'FADE'});
  assert.deepEqual(edges(store)[0], [first, second, DEFAULT_POLAR_TRANSITION_DURATION, 'EASE_OUT_EXPO']);
});

test('editing a lerp uses a parallel path without changing other imported edges', async () => {
  const seed = await open();
  const second = seed.appendPreset(first).presetId;
  const document = seed.document();
  const groups = new Set(document.descriptor.parameters.map((param) => param.interpolation.group ?? param.id));
  document.descriptor.path_policies = [{id: 'parallel', kind: 'STAGGERED_ORDERED', groups: [...groups]}];
  const store = await open(document);
  assert.equal(store.setPresetEdge(first, second, {segue: 'LERP'}).ok, true);
  const edited = store.document();
  const path = edited.descriptor.path_policies.find((policy) => policy.kind === 'PARALLEL');
  assert.equal(edited.preset_bank.edges.find((edge) => edge.from === first).path_policy, path.id);
  assert.equal(edited.preset_bank.edges.find((edge) => edge.from === second).path_policy, 'parallel');
  assert.equal(store.undo(), true);
  assert.deepEqual(store.document(), document);
});

test('reordering keeps each outgoing transition shorter than its Knotwork hold', async () => {
  const document = JSON.parse(readFileSync(new URL('../generated/shader/patterns/knotwork.shader.json', import.meta.url)));
  const store = await open(document);
  const original = bank(store);
  const order = [...original.choreography.generated_order];
  const [girih] = order.splice(3, 1);
  order.splice(2, 0, girih);
  assert.equal(store.movePreset(girih, 2).ok, true);
  assert.deepEqual(bank(store).choreography.generated_order, order);
  for (const [i, from] of order.entries()) {
    const before = original.edges.find((edge) => edge.from === from);
    const after = bank(store).edges.find((edge) => edge.from === from);
    assert.deepEqual(after, {...before, to: order[(i + 1) % order.length]});
  }
  assert.deepEqual(promotionDiagnostics(store.document(), {catalog}).filter(
    (issue) => issue.code === 'DEPARTURE_OUTLASTS_DWELL'), []);
  assert.equal(store.undo(), true);
  assert.deepEqual(bank(store), original);
  assert.equal(store.redo(), true);
  assert.deepEqual(bank(store).choreography.generated_order, order);
});

test('off-rail edges remain available to review after dwell and bank edits', async () => {
  const seed = await open();
  const second = seed.appendPreset(first).presetId;
  const third = seed.appendPreset(second).presetId;
  const document = seed.document();
  document.preset_bank.edges.push({from: first, to: third, duration: 91, easing: 'LINEAR', path_policy: 'parallel'});
  const store = await open(document);
  assert.equal(store.setPresetDwell(second, 300).ok, true);
  assert.deepEqual(bank(store).choreography.dwell, {[first]: DEFAULT_PRESET_DWELL, [second]: 300, [third]: DEFAULT_PRESET_DWELL});
  assert.equal(store.setPresetDwell(third, 450).ok, true);
  assert.deepEqual(bank(store).choreography.dwell, {[first]: DEFAULT_PRESET_DWELL, [second]: 300, [third]: 450});
  assert.deepEqual(edges(store).at(-1), [first, third, 91, 'LINEAR']);
  assert.equal(store.undo(), true);
  assert.deepEqual(bank(store).choreography.dwell, {[first]: DEFAULT_PRESET_DWELL, [second]: 300, [third]: DEFAULT_PRESET_DWELL});
  assert.equal(store.movePreset(third, 1).ok, true);
  assert.deepEqual(edges(store).filter(([from]) => from === first), [[first, third, 91, 'LINEAR']]);
});

test('active preset writes coalesce and a rejected batch leaves the bank intact', async () => {
  const store = await open();
  const second = store.appendPreset(first).presetId;
  assert.equal(store.setPresetValues(first, {'paint.pattern-freq': 3}).ok, true);
  const before = store.document();
  assert.equal(store.setPresetValues(second, {'paint.pattern-freq': 2}).ok, true);
  assert.equal(store.setPresetValues(second, {'paint.pattern-freq': 5}).ok, true);
  assert.deepEqual(bank(store).presets.map(({values}) => values['paint.pattern-freq']), [3, 5]);
  assert.equal(store.setPresetValues(second, {'paint.pattern-freq': 0}).ok, false);
  assert.deepEqual(bank(store).presets.map(({values}) => values['paint.pattern-freq']), [3, 5]);
  assert.equal(store.undo(), true);
  assert.deepEqual(store.document(), before);
});

test('changing an undeclared planar source keeps the default on other presets and undoes atomically', async () => {
  const chain = sourceChain.map((entry) => entry.label === 'paint' ? {...entry, operator: 'sample.planar.v1'} : entry);
  const store = await open(withoutDeclaration(scratchChainDocument(catalog, chain), 'paint.source'));
  const second = store.appendPreset(first).presetId;
  const third = store.appendPreset(second).presetId;
  const before = store.document();
  assert.equal(store.setSourceKind('paint', second, 'spiral').ok, true);
  assert.equal(store.presetValuesView(first)['paint.source'], 'grid');
  assert.equal(store.presetValuesView(second)['paint.source'], 'spiral');
  assert.equal(store.presetValuesView(third)['paint.source'], 'grid');
  assert.equal(store.undo(), true);
  assert.deepEqual(store.document(), before);
});

test('a planar upgrade preserves independent values and a simplify restores the legacy digests', async () => {
  const store = await createChainDocumentStore({document: fixture(), catalog});
  const second = store.appendPreset(first).presetId;
  assert.equal(store.setPresetValues(first, {'paint.pattern-freq': 2}).ok, true);
  assert.equal(store.setPresetValues(second, {'paint.pattern-freq': 3}).ok, true);
  const original = store.compile();
  assert.equal(store.setSourceKind('paint', second, 'spiral').ok, true);
  assert.equal(store.chain().find((entry) => entry.label === 'paint').operator, 'sample.planar.v1');
  assert.equal(store.presetValuesView(first)['paint.grid-pattern-freq'], 2);
  assert.equal(store.presetValuesView(second)['paint.grid-pattern-freq'], 3);
  assert.equal(store.presetValuesView(first)['paint.source'], 'grid');
  assert.equal(store.presetValuesView(second)['paint.source'], 'spiral');
  assert.equal(store.simplifySource('paint').ok, false);
  assert.equal(store.setPresetValues(second, {'paint.spiral-pattern-freq': 4}).ok, true);
  assert.equal(store.setSourceKind('paint', first, 'spiral').ok, true);
  const spiralDefault = store.parameterDeclarations().find(({id}) => id === 'paint.spiral-pattern-freq').default;
  assert.notEqual(spiralDefault, 4);
  assert.equal(store.presetValuesView(first)['paint.spiral-pattern-freq'], spiralDefault);
  assert.equal(store.presetValuesView(second)['paint.spiral-pattern-freq'], 4);
  assert.equal(store.setSourceKind('paint', first, 'grid').ok, true);
  assert.equal(store.setSourceKind('paint', second, 'grid').ok, true);
  const retained = compileShaderDocument(store.exportDocument(), {catalog});
  assert.equal(retained.document.descriptor.chain.find((entry) => entry.label === 'paint').operator, 'sample.planar.v1');
  assert.equal(store.simplifySource('paint').ok, false);
  assert.equal(store.setPresetValues(second, {'paint.grid-pattern-freq': 2}).ok, true);
  const identical = await createChainDocumentStore({document: original.document, catalog});
  assert.equal(identical.setPresetValues(second, {'paint.pattern-freq': 2}).ok, true);
  const exported = compileShaderDocument(store.exportDocument(), {catalog});
  assert.equal(exported.descriptor_digest, original.descriptor_digest);
  assert.equal(exported.preset_bank_digest, identical.compile().preset_bank_digest);
  assert.equal(store.simplifySource('paint').ok, true);
  assert.equal(store.undo(), true);
  assert.equal(store.presetValuesView(first)['paint.spiral-pattern-freq'], spiralDefault);
  assert.equal(store.presetValuesView(second)['paint.spiral-pattern-freq'], 4);
});

for (const [operator, selected, values] of [
  ['sample.tessellation.v3', 'tessellation-hexagonal-edges', {'paint.kind': 'hexagonal', 'paint.fill': 'edges'}],
  ['sample.projected-noise.v2', 'projected-noise-ridged3', {'paint.basis': 'ridged3'}],
]) {
  test(`simplifying ${selected} restores the declaration defaults and preset values`, async () => {
    const chain = sourceChain.map((entry) => entry.label === 'paint' ? {...entry, operator} : entry);
    const store = await createChainDocumentStore({document: scratchChainDocument(catalog, chain), catalog});
    assert.equal(store.setPresetValues(first, values).ok, true);
    const original = store.compile();
    assert.equal(store.setSourceKind('paint', first, 'grid').ok, true);
    assert.equal(store.setSourceKind('paint', first, selected).ok, true);
    assert.equal(store.simplifySource('paint').ok, true);
    const simplified = store.compile();
    assert.equal(simplified.descriptor_digest, original.descriptor_digest);
    assert.equal(simplified.preset_bank_digest, original.preset_bank_digest);
  });
}

function transportFixture(overrides) {
  return createPresetTransport({
    snap: () => true,
    start: () => true,
    evaluate: () => true,
    adopt: assert.fail,
    update() {},
    requestFrame() {},
    announce: assert.fail,
    ...overrides,
  });
}

test('Next evaluates one frame at a time and adopts the destination after its final frame', () => {
  let preset = 'a';
  const events = [];
  const ab = {from: 'a', to: 'b', duration: 3, easing: 'LINEAR', path_policy: 'parallel'};
  const ba = {...ab, from: 'b', to: 'a'};
  const bank = {edges: [ab, ba], choreography: {generated_order: ['a', 'b'], dwell: {a: 3, b: 4}}};
  const transport = transportFixture({
    bank: () => bank, preset: () => preset,
    snap: (id) => { preset = id; return true; },
    adopt: (id) => { preset = id; events.push(['adopt', id]); },
    start: (edge) => { events.push(['start', edge.from, edge.to]); return true; },
    evaluate: (edge, frame, seek) => { events.push([edge.from, frame, seek]); return true; },
  });
  transport.next();
  for (let frame = 1; frame <= 3; frame++) {
    transport.tick();
    assert.equal(transport.view().active.frame, frame);
    assert.equal(preset, 'a');
  }
  transport.tick();
  assert.equal(preset, 'b');
  assert.deepEqual(events, [['start', 'a', 'b'], ['a', 1, false], ['a', 2, false], ['a', 3, false], ['adopt', 'b']]);
  transport.selectEdge(ba);
  transport.seek(2);
  transport.tick();
  transport.tick();
  assert.deepEqual(events.slice(-1), [['b', 2, true]]);
  assert.equal(transport.view().active.frame, 2);
  transport.stop();
  assert.equal(transport.view().active, null);
});

test('Next plays the selected edge outside the neighbour rail', () => {
  const ab = {from: 'a', to: 'b', duration: 3, easing: 'LINEAR', path_policy: 'parallel'};
  const ac = {...ab, to: 'c'};
  const calls = [];
  const transport = transportFixture({
    bank: () => ({edges: [ab, ac], choreography: {generated_order: ['a', 'b', 'c']}}),
    preset: () => 'a',
    start: (edge) => { calls.push(['start', edge]); return true; },
    evaluate: (edge, frame, seek) => { calls.push(['evaluate', edge, frame, seek]); return true; },
  });
  transport.selectEdge(ac);
  transport.next();
  transport.tick();
  assert.deepEqual(calls, [['start', ac], ['evaluate', ac, 1, false]]);
});

test('Show waits for authored dwell and loops the neighbour rail', () => {
  let preset = 'a';
  const frames = [];
  const bank = {edges: [{from: 'a', to: 'b', duration: 1}, {from: 'b', to: 'a', duration: 1}],
    choreography: {generated_order: ['a', 'b'], dwell: {a: 2, b: 3}}};
  const transport = transportFixture({
    bank: () => bank, preset: () => preset,
    adopt: (id) => { preset = id; },
    evaluate: (edge) => { frames.push(edge.from); return true; },
  });
  transport.show();
  transport.tick();
  assert.deepEqual(frames, []);
  transport.tick();
  assert.deepEqual(frames, ['a']);
  transport.tick();
  assert.equal(preset, 'b');
  transport.tick();
  assert.deepEqual(frames, ['a']);
  transport.tick();
  assert.deepEqual(frames, ['a', 'b']);
  transport.tick();
  assert.equal(preset, 'a');
  assert.equal(transport.view().showing, true);
});

test('Pause preserves dwell and allows one held seek before playback resumes', () => {
  const edge = {from: 'a', to: 'b', segue: 'LERP', duration: 3};
  const bank = {edges: [edge], choreography: {generated_order: ['a', 'b'], dwell: {a: 2, b: 3}}};
  const frames = [];
  const pauses = [];
  const transport = transportFixture({
    bank: () => bank, preset: () => 'a',
    evaluate: (_, frame, seek) => { frames.push([frame, seek]); return true; },
    setTransitionPaused: (paused) => { pauses.push(paused); },
  });

  assert.equal(transport.view().playing, false);
  transport.togglePlayback();
  transport.tick();
  transport.togglePlayback();
  transport.tick();
  assert.deepEqual(frames, []);
  assert.equal(transport.view().playing, false);

  transport.togglePlayback();
  transport.tick();
  assert.deepEqual(frames, [[1, false]]);
  transport.togglePlayback();
  transport.refreshHeldPreview();
  transport.tick();
  transport.tick();
  assert.equal(transport.view().active.frame, 1);
  assert.equal(transport.view().playing, false);
  assert.deepEqual(frames, [[1, false], [1, true]]);

  transport.togglePlayback();
  transport.tick();
  assert.equal(transport.view().playing, true);
  assert.deepEqual(frames, [[1, false], [1, true], [2, false]]);
  assert.deepEqual(pauses, [true, false, true, false]);

  transport.stop();
  assert.equal(transport.view().playing, false);
  assert.equal(transport.view().active, null);
});

test('a geometry change re-seeks a playing interpreter edge before its next step', () => {
  const edge = {from: 'a', to: 'b', segue: 'CIRCLE', duration: 5};
  for (const compiled of [false, true]) {
    const frames = [];
    const transport = transportFixture({
      bank: () => ({edges: [edge], choreography: {generated_order: ['a', 'b']}}),
      preset: () => 'a',
      evaluate: (_, frame, seek) => { frames.push([frame, seek]); return true; },
      replaySeek: () => compiled,
    });
    transport.next();
    for (let i = 0; i < 3; i++) transport.tick();
    transport.refreshHeldPreview();
    assert.equal(transport.view().playing, true);
    transport.tick();
    transport.tick();
    assert.deepEqual(frames, [[0, false], [1, false], [2, false],
      ...(compiled ? [[3, false], [4, false]] : [[2, true], [3, false]])]);
  }
});

for (const looping of [false, true]) {
  test(`Next leaves a playing transition alone ${looping ? 'during a show' : 'on its own'}`, () => {
    const edge = {from: 'a', to: 'b', segue: 'LERP', duration: 5};
    let starts = 0;
    const transport = transportFixture({
      bank: () => ({edges: [edge], choreography: {generated_order: ['a', 'b'], dwell: {a: 1}}}),
      preset: () => 'a',
      start: () => { starts++; return true; },
    });
    if (looping) transport.show();
    else transport.next();
    transport.tick();
    transport.tick();
    assert.equal(transport.view().active.frame, 2);
    transport.next();
    assert.equal(transport.view().active.frame, 2);
    transport.tick();
    assert.equal(transport.view().active.frame, 3);
    assert.equal(transport.view().showing, looping);
    assert.equal(starts, 1);

    transport.seek(4);
    transport.next();
    assert.equal(transport.view().active.frame, 0);
    assert.equal(starts, 2);
  });
}

test('Play after a scrub starts the looping show on both preview backends', () => {
  const edge = {from: 'a', to: 'b', segue: 'LERP', duration: 3};
  for (const compiled of [false, true]) {
    const transport = transportFixture({
      bank: () => ({edges: [edge], choreography: {generated_order: ['a', 'b']}}),
      preset: () => 'a',
      replaySeek: () => compiled,
    });
    transport.seek(2);
    for (let i = 0; i < 3; i++) transport.tick();
    assert.equal(transport.view().active.frame, 2);
    transport.togglePlayback();
    assert.equal(transport.view().showing, true);
    assert.equal(transport.view().playing, true);
    assert.equal(transport.view().active, null);
  }
});

test('Show primes the source of an edge only for the interpreter preview', () => {
  const edge = {from: 'a', to: 'b', segue: 'CIRCLE', duration: 3};
  for (const compiled of [false, true]) {
    const frames = [];
    let preset = 'a';
    const transport = transportFixture({
      bank: () => ({edges: [edge], choreography: {generated_order: ['a', 'b'], dwell: {a: 2, b: 100}}}),
      preset: () => preset,
      adopt: (id) => { preset = id; },
      evaluate: (_, frame) => { frames.push(frame); return true; },
      replaySeek: () => compiled,
    });
    transport.show();
    for (let i = 0; i < 8; i++) transport.tick();
    assert.equal(preset, 'b');
    assert.deepEqual(frames, compiled ? [1, 2, 3] : [0, 1, 2, 3]);
  }
});

test('Show switches Snap edges at the dwell boundary without a transition', () => {
  let preset = 'a';
  const bank = {edges: [{from: 'a', to: 'b', segue: 'SNAP', duration: 480},
    {from: 'b', to: 'a', segue: 'SNAP', duration: 480}],
    choreography: {generated_order: ['a', 'b'], dwell: {a: 2, b: 3}}};
  const transport = transportFixture({
    bank: () => bank, preset: () => preset,
    snap: (id) => { preset = id; return true; },
    start: assert.fail, evaluate: assert.fail,
  });
  transport.show();
  for (const expected of ['a', 'b', 'b', 'b', 'a']) {
    transport.tick();
    assert.equal(preset, expected);
    assert.equal(transport.view().active, null);
    assert.equal(transport.view().showing, true);
  }
});

test('the transport primes frozen, polar and circle edges once and snaps zero durations', () => {
  for (const segue of ['LERP', 'FADE', 'COLLAPSE', 'CRUMBLE', 'MELT', 'CIRCLE']) {
    for (const freeze_outgoing of [undefined, true, false]) {
      const edge = {from: 'a', to: 'b', segue, duration: 5};
      if (freeze_outgoing !== undefined) edge.freeze_outgoing = freeze_outgoing;
      const frames = [];
      const transport = transportFixture({
        bank: () => ({edges: [edge], choreography: {generated_order: ['a', 'b']}}),
        preset: () => 'a',
        snap: (id) => { frames.push(id); return true; },
        adopt: (id) => frames.push(id),
        evaluate: (_, frame) => { frames.push(frame); return true; },
      });
      transport.next();
      for (let i = 0; i < 7; ++i) transport.tick();
      const prime = freeze_outgoing || ['CRUMBLE', 'MELT', 'CIRCLE'].includes(segue);
      assert.deepEqual(frames, ['a', ...(prime ? [0] : []), 1, 2, 3, 4, 5, 'b']);
      frames.length = 0;
      edge.duration = 0;
      transport.next();
      transport.seek(0);
      transport.tick();
      assert.deepEqual(frames, ['b']);
    }
  }
});

test('scrubbing during a show dwell previews the next edge', () => {
  const edges = [
    {from: 'a', to: 'b', duration: 2},
    {from: 'b', to: 'c', duration: 5},
  ];
  let current = 'a';
  let evaluated;
  const transport = transportFixture({
    bank: () => ({edges, choreography: {generated_order: ['a', 'b', 'c'], dwell: {a: 1, b: 8}}}),
    preset: () => current,
    adopt: (id) => { current = id; },
    evaluate: (edge, frame, seek) => { evaluated = {edge, frame, seek}; return true; },
  });
  transport.show();
  for (let frame = 0; frame < 3; frame++) transport.tick();
  assert.equal(current, 'b');
  assert.equal(transport.view().active, null);
  assert.deepEqual(transport.view().selected, edges[1]);
  transport.seek(4);
  transport.tick();
  assert.deepEqual(evaluated, {edge: edges[1], frame: 4, seek: true});
});

test('sparse preset banks retain missing edges across independent edits', async () => {
  const initial = await open();
  const second = initial.appendPreset(first).presetId;
  const document = initial.document();
  document.preset_bank.absent_edge_fallback.automatic = 'SNAP';
  document.preset_bank.edges = [];
  const store = await open(document);
  assert.equal(store.setPresetDwell(first, 30).ok, true);
  assert.deepEqual(edges(store), []);
  assert.equal(store.setPresetEdge(first, second, {}).ok, true);
  assert.deepEqual(edges(store), [[first, second, DEFAULT_TRANSITION_DURATION, 'EASE_IN_OUT_SIN']]);
});

for (const action of ['move', 'next']) {
  test(`${action} honors the manual missing-edge policy independently of Show`, () => {
    for (const manual of ['REJECT', 'SNAP']) {
      const automatic = manual === 'SNAP' ? 'REJECT' : 'SNAP';
      const bank = {edges: [], choreography: {generated_order: ['a', 'b']},
        absent_edge_fallback: {manual, automatic}};
      let current = 'a';
      let requested = false;
      const notices = [];
      const transport = transportFixture({
        bank: () => bank, preset: () => current,
        snap(id) { current = id; return true; },
        requestFrame() { requested = true; },
        announce(message, title) { notices.push([message, title]); },
      });
      const {move, next} = transport;
      if (action === 'move') move(1);
      else next();
      if (manual === 'SNAP') {
        assert.equal(current, 'b');
        assert.ok(requested);
        assert.deepEqual(notices, []);
      } else {
        assert.equal(current, 'a');
        assert.deepEqual(notices, [['Transition from Preset 1 to Preset 2 was refused because the edge is missing.', 'a → b']]);
      }
    }
  });
}

test('show honors missing-edge policy after dwell', () => {
  for (const policy of ['REJECT', 'SNAP']) {
    const bank = {edges: [], choreography: {generated_order: ['a', 'b'], dwell: {a: 1, b: 1}},
      absent_edge_fallback: {automatic: policy}};
    let current = 'a';
    const notices = [];
    const updates = [];
    const transport = transportFixture({
      bank: () => bank, preset: () => current,
      snap(id) { current = id; return true; },
      update(active) { updates.push({preset: current, active}); },
      announce(message, title) { notices.push([message, title]); },
    });
    transport.show();
    updates.length = 0;
    transport.tick();
    assert.equal(current, policy === 'SNAP' ? 'b' : 'a');
    assert.equal(transport.inProgress(), policy === 'SNAP');
    if (policy === 'SNAP') assert.deepEqual(updates, [{preset: 'b', active: null}]);
    else assert.deepEqual(notices, [['Automatic transition from Preset 1 to Preset 2 was refused because the edge is missing.', 'a → b']]);
  }
});
