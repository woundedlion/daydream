import { paramRow, SCRATCH, ownedEditors, stageEditor, workbench, handlerOf, onChange, chooseCatalogSource, CHAIN_STUDY, KALEIDOSCOPE_STAINED_GLASS, STUDY_PATTERN_CATALOG, editorWorkbench, interceptDepartureParameters, clickPlaneBandEntry, stripChips, stripChip, sampleFrequencySlider, linkState } from "../helpers/shader_document_harness.js";
import { STUDY_CHAIN, withPreset } from "../helpers/chain_study.js";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { decodeShaderStateHash, encodeShaderStateHash } from "../../src/workbench/shader/shader_deeplink.js";
import { formatNumericValue } from "../../src/shared/shader_parameter_rules.js";
import { SHADER_LINK_DEBOUNCE_MS, SHADER_LINK_MAX_WAIT_MS } from "../../src/workbench/shader/shader_documents.js";
import { ParamSetResult } from "../helpers/fake_engine.js";
import { byLabel, transitionStudy } from "./fixture.js";

for (const action of ['catalog', 'scratch', 'clear']) {
  test(`${action} rechecks edits accepted while compressing the previous link`, async (t) => {
    const harness = await editorWorkbench({ source: null, patternCatalog: STUDY_PATTERN_CATALOG });
    const select = harness.elements.get('shader-document-select');
    if (action === 'scratch') {
      select.value = 'ChainStudy';
      await onChange(select)();
    }
    const previous = select.value;
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    t.mock.method(globalThis, 'CompressionStream', function () {
      const chunks = [];
      return new TransformStream({
        transform(chunk) { chunks.push(chunk); },
        async flush(controller) {
          started.resolve();
          await gate.promise;
          controller.enqueue(gzipSync(Buffer.concat(chunks)));
        },
      });
    });
    let prompts = 0;
    harness.win.confirm = () => ++prompts === 1;
    const slider = sampleFrequencySlider(harness);
    const edit = (value) => {
      slider.value = value;
      slider.dispatch('input');
      harness.animationFrames.flush();
    };
    edit('4');
    select.value = action === 'catalog' ? 'ChainStudy' : '';
    const pending = action === 'clear'
      ? handlerOf(harness.elements.get('shader-document-clear'), 'click')()
      : onChange(select)();
    await started.promise;
    edit('9');
    gate.resolve();
    await pending;
    assert.equal(prompts, 2);
    assert.equal(select.value, previous);
    assert.equal(Number(sampleFrequencySlider(harness).value), 9);
  });
}

test('a refused URL update reports a stale link and a later edit can replace it', async () => {
  const harness = await editorWorkbench({ source: null });
  const { history, location } = harness.win;
  const original = location.hash;
  const replaceState = history.replaceState;
  history.replaceState = () => { throw new Error('rate limited'); };
  const slider = sampleFrequencySlider(harness);
  const edit = async (value) => {
    slider.value = value;
    slider.dispatch('input');
    harness.animationFrames.flush();
    await harness.controller.flushDeepLink();
  };
  await edit('3');
  assert.equal(location.hash, original);
  assert.match(harness.elements.get('shader-document-status').textContent, /shader link could not be updated/);
  history.replaceState = replaceState;
  await edit('6');
  const state = await decodeShaderStateHash(location.hash);
  assert.equal(state.document.preset_bank.presets[0].values['sample.pattern-freq'], 6);
});

// The scratch source is a document like any other — returning to it
// reopens the default chain on the interpreter, rendering from the first frame.
test('returning to the scratch source reopens the default chain', async () => {
  const harness = workbench();
  await chooseCatalogSource(harness);
  const select = harness.elements.get('shader-document-select');
  select.value = '';

  await onChange(select)();

  assert.deepEqual(harness.selections, ['shader-chain', 'shader-chain', 'shader-chain']);
  const presets = harness.elements.get('shader-preset-select');
  assert.deepEqual(presets.options.map((option) => option.textContent),
    ['Preset 1']);
  assert.equal(presets.disabled, false);
  assert.equal(harness.elements.get('shader-document-export').disabled, false);
  assert.match(harness.elements.get('shader-document-status').textContent,
    /Scratch Chain · Preset 1/);
});

// The workbench opens on a valid, rendering document with the whole
// authoring surface live — the scratch chain is edited exactly like a load.
test('the scratch document opens as a live, editable chain', async () => {
  const harness = await editorWorkbench({ source: null });

  assert.deepEqual(harness.selections, ['shader-chain']);
  assert.deepEqual(harness.engine.chainCalls.at(-1).map((entry) => entry.operator),
    SCRATCH.descriptor.chain.map((entry) => entry.operator));
  assert.deepEqual(stripChips(harness).map((chip) => chip.dataset.label),
    SCRATCH.descriptor.chain.map((entry) => entry.label));
  assert.deepEqual(
    harness.elements.get('shader-preset-select').options.map((o) => o.value),
    ['catalog-defaults']);
  assert.ok(harness.engine.writes.some(([name]) => name === 'colorize.palette-chroma'),
    'the opening preview carries the catalog defaults');

  clickPlaneBandEntry(harness, 'warp.affine.v4');

  assert.equal(harness.engine.chainCalls.at(-1).length, SCRATCH.descriptor.chain.length + 1);
});

test('an effect the engine rejects leaves the loaded chain editor standing', async () => {
  let installs = true;
  const harness = await editorWorkbench({ selectEffect: () => installs });
  const before = stripChips(harness).map((chip) => chip.dataset.label);
  assert.ok(before.length > 0, 'the fixture must open with an editor to keep');

  installs = false;
  assert.equal(await harness.controller.loadSource(KALEIDOSCOPE_STAINED_GLASS), false);
  assert.match(harness.elements.get('shader-document-status').textContent,
    /rejected effect "ShaderChain"/);
  assert.deepEqual(stripChips(harness).map((chip) => chip.dataset.label), before,
    'the refused load must leave the editor it would have replaced');
  assert.equal(await harness.controller.exportShader(), true);
  assert.equal(JSON.parse(harness.copied.at(-1)).document_id, 'chain-study');
});

// The toolbar names the link's document only once it has loaded: a link that
// decodes but is refused falls through to the scratch chain, and the select has
// to fall through with it.
test('a refused shader link leaves the source select on the scratch chain', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const hash = await encodeShaderStateHash({
    document, preset: 'no-such-preset', bypassed: [], paused: false,
  });
  const harness = await editorWorkbench(
    { source: null, hash, patternCatalog: STUDY_PATTERN_CATALOG });

  assert.equal(harness.elements.get('shader-document-select').value, '');
  const message = harness.elements.get('shader-document-status').textContent;
  assert.match(message, /shader link could not be restored: .*no-such-preset/);
  assert.doesNotMatch(message, /\.\.$|Error: The/);
  await harness.controller.flushDeepLink();
  assert.equal(harness.win.location.hash, hash);
});

test('a link whose bypass the store refuses keeps the toolbar and preset rail', async () => {
  const harness = await editorWorkbench({ withPresetRail: true });
  const chips = stripChips(harness);
  const rail = harness.elements.get('shader-preset-rail');
  const digest = harness.elements.get('shader-document-digest').dataset.digest;
  const presets = harness.elements.get('shader-preset-select').options.map((o) => o.value);
  const programs = harness.engine.chainCalls.length;

  const document = withPreset(JSON.parse(CHAIN_STUDY), 'second');

  assert.equal(await harness.controller.loadSource(document, null,
    { preset: 'second', bypassed: ['nosuchstage'], paused: false }), false);

  assert.match(harness.elements.get('shader-document-status').textContent,
    /could not bypass "nosuchstage"/);
  assert.deepEqual(stripChips(harness), chips);
  assert.equal(harness.engine.chainCalls.length, programs,
    'the refused load must not reprogram the engine');
  assert.equal(harness.elements.get('shader-document-digest').dataset.digest, digest);
  assert.deepEqual(
    harness.elements.get('shader-preset-select').options.map((o) => o.value), presets,
    'the preset list must still be the loaded document, not the refused one');
  assert.deepEqual(rail.querySelectorAll('[data-preset]').map((tile) => tile.dataset.preset), presets);
  assert.equal(await harness.controller.exportShader(), true);
  assert.equal(JSON.parse(harness.copied.at(-1)).preset_bank.presets.length, presets.length,
    'Export must still copy the document the engine is rendering');
});

test('a load whose preset the engine refuses puts the program back', async () => {
  const harness = await editorWorkbench();
  const chips = stripChips(harness);
  const digest = harness.elements.get('shader-document-digest').dataset.digest;
  const presets = harness.elements.get('shader-preset-select').options.map((o) => o.value);
  const program = harness.engine.chainCalls.at(-1);

  const write = harness.engine.bindings.setShaderChainParameters;
  let refuse = true;
  harness.engine.bindings.setShaderChainParameters = (writes) => {
    if (!refuse) return write(writes);
    refuse = false;
    return ParamSetResult.READONLY;
  };

  assert.equal(await harness.controller.loadSource(
    KALEIDOSCOPE_STAINED_GLASS), false);

  assert.match(harness.elements.get('shader-document-status').textContent,
    /could not be applied: .*READONLY/,
    'the status names the refusal the engine answered');
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'error');
  assert.deepEqual(stripChips(harness), chips);
  assert.deepEqual(harness.engine.chainCalls.at(-1), program,
    'the canvas must be back on the chain the toolbar names');
  assert.equal(harness.elements.get('shader-document-digest').dataset.digest, digest);
  assert.deepEqual(
    harness.elements.get('shader-preset-select').options.map((o) => o.value), presets);
});

test('a refused preset restores the preview and dropdown while preserving the refusal', async () => {
  const harness = await editorWorkbench();
  const select = harness.elements.get('shader-preset-select');
  const previous = select.value;
  const previousWrites = harness.engine.writes.slice();
  const write = harness.engine.bindings.setShaderChainParameters;
  let refused = false;
  harness.engine.bindings.setShaderChainParameters = (writes) => {
    if (refused) return write(writes);
    refused = true;
    return ParamSetResult.INADMISSIBLE;
  };
  select.value = select.options.find((option) => option.value !== previous).value;
  select.dispatch('change');
  assert.equal(select.value, previous);
  const restored = harness.engine.writes.slice(previousWrites.length);
  assert.ok(restored.length > 0, 'the previous preset must be applied again');
  const expected = new Map(previousWrites);
  for (const [id, value] of restored) assert.equal(value, expected.get(id), id);
  assert.ok(restored.some(([id]) => id === 'sample.pattern-freq'));
  assert.match(harness.elements.get('shader-document-status').textContent, /INADMISSIBLE/);
});

test('a shader state link restores its document, preset, bypasses, and pause', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const preset = document.preset_bank.presets[1];
  preset.values['sample.pattern-freq'] = 7.25;
  const hash = await encodeShaderStateHash({
    document,
    preset: preset.preset_id,
    bypassed: ['camera'],
    paused: true,
  });

  const harness = await editorWorkbench({ source: null, hash });

  assert.equal(harness.elements.get('shader-preset-select').value, preset.preset_id);
  assert.equal(harness.animationsPaused(), true);
  assert.ok(harness.engine.writes.some(
    ([name, value]) => name === 'sample.pattern-freq' && value === 7.25));
  assert.deepEqual(harness.engine.chainCalls.at(-1).map((entry) => entry.instance),
    STUDY_CHAIN.map((entry) => entry.label).filter((label) => label !== 'camera'));
  assert.equal(stripChip(harness, 'camera')
    .querySelector('.chain-chip-bypass').getAttribute('aria-pressed'), 'true');
});

test('a Displacement link keeps its selection but hides it while the only warp is bypassed', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const id = 'modulation.modulation-source';
  const preset = document.preset_bank.presets[0];
  preset.values[id] = 'displacement';
  const hash = await encodeShaderStateHash({document, preset: preset.preset_id, bypassed: ['warp2'], paused: true});
  const harness = await editorWorkbench({source: null, hash});
  const select = () => paramRow(harness, 'modulation', id).querySelector('select');
  const displacement = () => select().options.find(option => option.value === 'displacement');
  assert.equal(select().value, 'displacement');
  assert.equal(displacement().hidden, true);
  assert.equal(displacement().disabled, true);
  assert.equal((await linkState(harness)).document.preset_bank.presets[0].values[id], 'displacement');
  select().value = 'noise';
  select().dispatch('change');
  assert.equal((await linkState(harness)).document.preset_bank.presets[0].values[id], 'noise');
  assert.equal(displacement().hidden, true);
  stripChip(harness, 'warp2').querySelector('.chain-chip-bypass').dispatch('click');
  assert.equal(displacement().hidden, false);
  assert.equal(displacement().disabled, false);
});

for (const refusal of ['bypass', 'snapshot']) {
  test(`a ${refusal} refusal during a held preview restores the resting preset`, async () => {
    const {document, from} = transitionStudy();
    const id = 'camera.wander';
    const harness = await editorWorkbench({source: JSON.stringify(document), withPresetRail: true,
      prepare(engine) {
        interceptDepartureParameters(engine, (binding, writes) =>
          binding.setShaderChainParameters(writes.filter(({name}) => name === id)));
      }});
    const snapshot = () => harness.engine.getShaderChainBindings().getSnapshot();
    const resting = snapshot();
    const rail = harness.elements.get('shader-preset-rail');
    const slider = byLabel(rail, 'input', 'Transition frame');
    slider.valueAsNumber = 2;
    slider.dispatch('input');
    harness.controller.stepPreview();
    const held = snapshot();
    assert.equal(held.parameters.find(({name}) => name === id).value, 0.25);
    const session = refusal === 'bypass' ? {bypassed: ['nosuchstage']} : {bypassed: [], chainSnapshot: held};
    assert.equal(await harness.controller.loadSource(document, null, {...session, preset: from, paused: false}), false);
    assert.match(harness.elements.get('shader-document-status').textContent,
      refusal === 'bypass' ? /could not bypass/ : /snapshot does not match/);
    assert.deepEqual(snapshot(), resting);
    const stop = byLabel(rail, 'button', 'Stop');
    assert.equal(stop.disabled, true);
  });
}

test('a modulation bypass link is refused without adopting a stuck stage', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const harness = await editorWorkbench();
  const chips = stripChips(harness);
  const programs = harness.engine.chainCalls.length;
  assert.equal(await harness.controller.loadSource(document, null,
    {preset: document.preset_bank.presets[0].preset_id, bypassed: ['modulation'], paused: false}), false);
  assert.match(harness.elements.get('shader-document-status').textContent,
    /uses its modulation-enabled parameter/);
  assert.deepEqual(stripChips(harness), chips);
  assert.equal(harness.engine.chainCalls.length, programs);
});

test('a disabled modulation link restores a stage that its toggle can enable', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const preset = document.preset_bank.presets[0];
  preset.values['modulation.modulation-enabled'] = 'disabled';
  const hash = await encodeShaderStateHash({document, preset: preset.preset_id,
    bypassed: [], paused: false});
  const harness = await editorWorkbench({source: null, hash});
  const chip = stripChip(harness, 'modulation');
  assert.equal(chip.classList.contains('chain-chip--bypassed'), true);
  assert.equal(chip.querySelector('.chain-modulation-enabled').getAttribute('aria-pressed'), 'true');
  chip.querySelector('.chain-modulation-enabled').dispatch('click');
  const restored = await linkState(harness);
  assert.equal(restored.document.preset_bank.presets[0].values['modulation.modulation-enabled'], 'enabled');
  assert.deepEqual(restored.bypassed, []);
  const enabled = stripChip(harness, 'modulation');
  assert.equal(enabled.classList.contains('chain-chip--bypassed'), false);
  assert.equal(enabled.querySelector('.chain-modulation-enabled').getAttribute('aria-pressed'), 'false');
});

test('an oversized document clears the previous shader state hash', async () => {
  const harness = await editorWorkbench({ source: null });
  assert.match(harness.win.location.hash, /^#shader=/);
  const document = JSON.parse(CHAIN_STUDY);
  document.preset_bank.presets = Array.from({ length: 140 }, (_, index) => ({
    ...document.preset_bank.presets[0], preset_id: `large-${index}`, description: 'x'.repeat(4000),
  }));
  document.preset_bank.edges = [];
  document.preset_bank.choreography = {
    generated_order: document.preset_bank.presets.map((preset) => preset.preset_id),
  };
  assert.equal(await harness.controller.loadSource(JSON.stringify(document)), true,
    harness.elements.get('shader-document-status').textContent);
  await harness.controller.flushDeepLink();
  assert.equal(harness.win.location.hash, '');
});

test('shader edits keep the full state hash current', async () => {
  const harness = await editorWorkbench({ source: null });
  clickPlaneBandEntry(harness, 'warp.affine.v4');
  stripChip(harness, 'rotate')
    .querySelector('.chain-chip-bypass').dispatch('click');
  const value = paramRow(harness, 'sample', 'sample.pattern-freq')
    .querySelector('.chain-param-value');
  value.value = '3.5';
  value.dispatch('change');
  harness.elements.get('shader-animation-toggle').dispatch('click');
  const state = await linkState(harness);
  assert.equal(state.document.descriptor.chain.length, SCRATCH.descriptor.chain.length + 1);
  assert.equal(state.preset, 'catalog-defaults');
  assert.deepEqual(state.bypassed, ['rotate']);
  assert.equal(state.paused, true);
  assert.equal(state.document.preset_bank.presets[0]
    .values['sample.pattern-freq'], 3.5);
});

// The chips carry the inline stage controls, and they render one preset's
// values.
test('a deep-linked preset builds the strip from the preset it renders', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  document.preset_bank.presets[0].values['sample.pattern-freq'] = 1.5;
  const preset = document.preset_bank.presets[1];
  preset.values['sample.pattern-freq'] = 7.25;
  const hash = await encodeShaderStateHash({
    document, preset: preset.preset_id, bypassed: [], paused: false,
  });

  const harness = await editorWorkbench({ source: null, hash });

  assert.equal(sampleFrequencySlider(harness).value, '7.25');
  assert.equal(paramRow(harness, 'sample', 'sample.pattern-freq')
    .querySelector('.chain-param-value').value, '7.25');
});

test('continuous shader edits debounce link writes and keep the latest state', async () => {
  const harness = await editorWorkbench({ source: null });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    harness.urls.length = 0;
    const slider = sampleFrequencySlider(harness);
    for (const value of [2, 3, 4, 5]) {
      slider.value = String(value);
      slider.dispatch('input');
      harness.animationFrames.flush();
      const edited = harness.pausedReads();
      mock.timers.tick(50);
      assert.equal(harness.pausedReads(), edited, 'a write started before the debounce elapsed');
    }

    const reads = harness.pausedReads();
    mock.timers.tick(SHADER_LINK_DEBOUNCE_MS);
    assert.ok(harness.pausedReads() > reads, 'the debounce timer started the write');
    mock.timers.reset();
    const state = await linkState(harness);
    assert.equal(harness.urls.length, 1);
    assert.equal(state.document.preset_bank.presets[0]
      .values['sample.pattern-freq'], 5);
  } finally {
    mock.timers.reset();
  }
});

test('continuous shader edits cannot postpone a link write indefinitely', async () => {
  const harness = await editorWorkbench({ source: null });
  let releaseEncode;
  const encodingGate = new Promise((resolve) => { releaseEncode = resolve; });
  let finishEncode;
  const encoded = new Promise((resolve) => { finishEncode = resolve; });
  const compression = mock.method(globalThis, 'CompressionStream', function () {
    const chunks = [];
    return new TransformStream({
      transform(chunk) { chunks.push(chunk); },
      async flush(controller) {
        await encodingGate;
        controller.enqueue(gzipSync(Buffer.concat(chunks)));
        finishEncode();
      },
    });
  });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    harness.urls.length = 0;
    const slider = sampleFrequencySlider(harness);
    const gap = SHADER_LINK_DEBOUNCE_MS - 1;
    const gaps = Math.floor((SHADER_LINK_MAX_WAIT_MS - 1) / gap);
    let reads;
    for (let index = 0; index <= gaps; index += 1) {
      slider.value = String(index + 2);
      slider.dispatch('input');
      harness.animationFrames.flush();
      reads = harness.pausedReads();
      if (index < gaps) {
        mock.timers.tick(gap);
        assert.equal(harness.pausedReads(), reads);
      }
    }
    mock.timers.tick(SHADER_LINK_MAX_WAIT_MS - gaps * gap);
    assert.ok(harness.pausedReads() > reads, 'the max-wait timer started the write');
    assert.equal(harness.urls.length, 0, 'the encoding is still in flight');

    slider.value = '9';
    slider.dispatch('input');
    harness.animationFrames.flush();
    releaseEncode();
    await encoded;
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(harness.urls.length, 1);
    const state = await decodeShaderStateHash(harness.win.location.hash);
    assert.equal(state.document.preset_bank.presets[0]
      .values['sample.pattern-freq'], gaps + 2);

    mock.timers.tick(SHADER_LINK_DEBOUNCE_MS);
    await harness.controller.flushDeepLink();
    assert.equal(harness.urls.length, 2);
    assert.equal((await decodeShaderStateHash(harness.win.location.hash))
      .document.preset_bank.presets[0].values['sample.pattern-freq'], 9);
  } finally {
    releaseEncode();
    compression.mock.restore();
    mock.timers.reset();
  }
});

test('ending a slider drag flushes its final link without waiting', async () => {
  const harness = await editorWorkbench({ source: null });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    harness.urls.length = 0;
    const slider = sampleFrequencySlider(harness);
    slider.value = '6.25';
    slider.dispatch('input');
    harness.animationFrames.flush();

    const reads = harness.pausedReads();
    slider.dispatch('change');
    assert.ok(harness.pausedReads() > reads, 'ending the drag started the write');
    const state = await linkState(harness);
    assert.equal(harness.urls.length, 1);
    assert.equal(state.document.preset_bank.presets[0]
      .values['sample.pattern-freq'], 6.25);
  } finally {
    mock.timers.reset();
  }
});

for (const name of ['slider', 'readout']) {
  test(`a key held on the ${name} coalesces its link writes`, async (t) => {
    const harness = await editorWorkbench({ source: null });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const readout = () => sampleFrequencySlider(harness)
        .closest('.chain-param').querySelector('.chain-param-value');
      const press = (repeat) => {
        if (name === 'readout') {
          readout().dispatch('keydown', { key: 'ArrowUp', repeat });
          return;
        }
        sampleFrequencySlider(harness).dispatch('keydown', { key: 'ArrowRight', repeat });
      };
      press(false);
      await harness.controller.flushDeepLink();
      harness.urls.length = 0;

      const encodes = t.mock.method(globalThis, 'CompressionStream', globalThis.CompressionStream);
      const pressed = readout().value;
      for (let repeat = 0; repeat < 5; repeat += 1) press(true);
      assert.notEqual(readout().value, pressed, 'the repeats did not edit');
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(encodes.mock.callCount(), 0, 'a repeat started a write');

      mock.timers.tick(SHADER_LINK_DEBOUNCE_MS);
      assert.equal(encodes.mock.callCount(), 1);
      const state = await linkState(harness);
      assert.equal(harness.urls.length, 1);
      assert.equal(formatNumericValue(state.document.preset_bank.presets[0].values['sample.pattern-freq']),
        readout().value);
    } finally {
      mock.timers.reset();
    }
  });
}

test('Export flushes the last slider input before its animation frame', async () => {
  const harness = await editorWorkbench({ source: null });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    harness.urls.length = 0;
    const slider = sampleFrequencySlider(harness);
    slider.value = '7.5';
    slider.dispatch('input');

    assert.equal(await harness.controller.exportShader(), true);
    assert.equal(JSON.parse(harness.copied.at(-1)).preset_bank.presets[0]
      .values['sample.pattern-freq'], 7.5);
    const state = await linkState(harness);
    assert.equal(harness.urls.length, 1);
    assert.equal(state.document.preset_bank.presets[0]
      .values['sample.pattern-freq'], 7.5);
  } finally {
    mock.timers.reset();
  }
});

test('a malformed shader state link falls back to an editable scratch chain', async () => {
  const harness = await editorWorkbench({
    source: null, hash: '#shader=v3.not-gzip',
  });

  assert.deepEqual(harness.engine.chainCalls.at(-1).map((entry) => entry.operator),
    SCRATCH.descriptor.chain.map((entry) => entry.operator));
  assert.match(harness.elements.get('shader-document-status').textContent,
    /shader link could not be restored: Error: invalid shader link payload/i);
});

test('hash navigation loads a new shader and disposal removes its listener', async () => {
  const h = await editorWorkbench({ source: null });
  assert.equal(h.win.listenerCount('hashchange'), 1);
  const document = structuredClone(SCRATCH);
  document.preset_bank.presets[0].values['sample.pattern-freq'] = 3.5;
  h.win.location.hash = await encodeShaderStateHash({ document,
    preset: document.preset_bank.presets[0].preset_id, bypassed: [], paused: false });
  await handlerOf(h.win, 'hashchange')();
  await h.controller.exportShader();
  assert.equal(JSON.parse(h.copied.at(-1)).preset_bank.presets[0]
    .values['sample.pattern-freq'], 3.5);
  await h.controller.dispose();
  ownedEditors.delete(h.controller);
  assert.equal(h.win.listenerCount('hashchange'), 0);
});

test('declined hash navigation restores the kept edits in the session link', async () => {
  const h = await editorWorkbench();
  stageEditor(h, 'sample')('sample.pattern-freq', 3.5);
  await h.controller.flushDeepLink();
  const keptHash = h.win.location.hash;
  let confirmations = 0;
  h.win.confirm = () => { confirmations += 1; return false; };
  const document = structuredClone(SCRATCH);
  h.win.location.hash = await encodeShaderStateHash({document,
    preset: document.preset_bank.presets[0].preset_id, bypassed: [], paused: false});
  assert.notEqual(h.win.location.hash, keptHash);
  await handlerOf(h.win, 'hashchange')();
  await h.controller.flushDeepLink();
  assert.equal(confirmations, 1);
  assert.equal(h.win.location.hash, keptHash);
});

test('hash navigation rechecks edits made after the initial discard approval', async () => {
  const h = await editorWorkbench({ source: null });
  const edit = stageEditor(h, 'sample');
  edit('sample.pattern-freq', 3.5);
  await h.controller.flushDeepLink();
  let confirmations = 0;
  h.win.confirm = () => {
    if (++confirmations !== 1) return false;
    queueMicrotask(() => edit('sample.pattern-freq', 6));
    return true;
  };
  h.win.location.hash = await encodeShaderStateHash({ document: SCRATCH,
    preset: SCRATCH.preset_bank.presets[0].preset_id, bypassed: [], paused: false });
  await handlerOf(h.win, 'hashchange')();
  const kept = await linkState(h);
  assert.equal(confirmations, 2);
  assert.equal(kept.document.preset_bank.presets[0].values['sample.pattern-freq'], 6);
});

test('a refused navigation keeps its original hash even with a pending editor write', async () => {
  const h = await editorWorkbench();
  stageEditor(h, 'sample')('sample.pattern-freq', 3.5);
  h.win.location.hash = '#shader=invalid';
  await handlerOf(h.win, 'hashchange')();
  await h.controller.flushDeepLink();
  assert.equal(h.win.location.hash, '#shader=invalid');
  assert.equal(h.controller.preservesOriginalLink(), true);
});
