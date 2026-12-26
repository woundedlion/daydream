import { ownedEditors, MODULE, SCRATCH, workbench, handlerOf, onChange, CHAIN_STUDY, STUDY_PATTERN_CATALOG, editorWorkbench, stripChips, stripChip, paramControl, clickPlaneBandEntry, sampleFrequencySlider, stageEditor, undo, exportedValues } from "../helpers/shader_document_harness.js";
import { DEFAULT_LIMITS } from "../../generated/shader/shader_workbench.mjs";
import { fakeElement } from '../helpers/fake_dom.js';
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { shaderWorkbenchUrl, start } from "../../src/app/daydream.js";
import { decodeShaderStateHash, encodeShaderStateHash } from "../../src/workbench/shader/shader_deeplink.js";
import { SHADER_LINK_MAX_WAIT_MS } from "../../src/workbench/shader/shader_documents.js";

test('the workbench route carries the requested shader document', () => {
  assert.equal(
    shaderWorkbenchUrl('https://example.test/daydream/index.html?effect=alien-brain', 'alien-brain'),
    '/daydream/tools/shader.html?effect=alien-brain',
  );

  const location = 'https://example.test/daydream/index.html?effect=ShaderChain&view=simulator'
    + '&fx.__chainSnapshot=%7B%7D&view.poleLod=1.5#shader=v3.x';
  const url = new URL(shaderWorkbenchUrl(location), location);
  assert.equal(url.pathname, '/daydream/tools/shader.html');
  assert.equal(url.searchParams.get('effect'), 'shader-chain');
  assert.equal(url.searchParams.has('view'), false);
  assert.equal(url.searchParams.get('fx.__chainSnapshot'), '{}');
  assert.equal(url.searchParams.get('view.poleLod'), '1.5');
  assert.equal(url.hash, '#shader=v3.x');
});

// A canonical document id without view=simulator opens in the workbench.
test('the Ash Cloud document deep link routes the simulator to the workbench', () => {
  const replaced = [];
  const win = {
    location: { href: 'https://example.test/daydream/index.html?effect=ash-cloud',
                search: '?effect=ash-cloud',
                replace: (url) => replaced.push(url) },
    addEventListener() {}, removeEventListener() {},
  };
  const doc = { documentElement: { dataset: {} } };
  start({ doc, win });
  assert.deepEqual(replaced, ['/daydream/tools/shader.html?effect=ash-cloud']);
});

test('Open stays disabled until the workbench finishes loading its initial source', async () => {
  const {promise, resolve} = Promise.withResolvers();
  const {controller, elements} = workbench({
    wrapImportCompiler: (importer) => async () => {
      await promise;
      return importer();
    },
  });
  const open = elements.get('shader-document-open');
  assert.equal(open.disabled, true);
  const initializing = controller.init();
  assert.equal(open.disabled, true);
  resolve();
  assert.equal(await initializing, true);
  assert.equal(open.disabled, false);
});

test('a rejected file read is announced and the same file can be picked again', async () => {
  const { controller, elements } = workbench();
  await controller.init();
  const input = elements.get('shader-document-file');
  input.value = 'broken.shader.json';
  input.files = [{ name: 'broken.shader.json', size: 100, text: async () => { throw new Error('read failed'); } }];
  await onChange(input)();
  assert.equal(input.value, '');
  const status = elements.get('shader-document-status');
  assert.equal(status.dataset.status, 'error');
  assert.match(status.textContent, /Could not open shader document.*read failed/);
  input.value = 'broken.shader.json';
  await onChange(input)();
  assert.equal(input.value, '');
});

test('file import asks again before discarding edits made while reading', async () => {
  const harness = await editorWorkbench();
  const input = harness.elements.get('shader-document-file');
  const {promise, resolve} = Promise.withResolvers();
  input.files = [{name: 'imported.shader.json', size: 100, text: () => promise}];
  let confirmations = 0;
  harness.win.confirm = () => { confirmations += 1; return confirmations === 1; };
  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');
  const pending = onChange(input)();
  assert.equal(confirmations, 1);
  const slider = sampleFrequencySlider(harness);
  slider.value = '8';
  slider.dispatch('input');
  resolve(CHAIN_STUDY);
  await pending;
  assert.equal(confirmations, 2);
  assert.equal(sampleFrequencySlider(harness).value, '8');
});

test('a non-shader hash change leaves a pending source selection intact', async () => {
  const harness = await editorWorkbench({ source: null, patternCatalog: STUDY_PATTERN_CATALOG });
  const source = harness.elements.get('shader-document-select');
  source.value = 'ChainStudy';
  const pending = onChange(source)();
  harness.win.location.hash = '#details';
  await handlerOf(harness.win, 'hashchange')();
  await pending;
  assert.equal(source.value, 'ChainStudy');
  assert.ok(stripChip(harness, 'lens'));
});

test('a later source selection supersedes a pending file read', async () => {
  const harness = await editorWorkbench();
  const input = harness.elements.get('shader-document-file');
  const source = harness.elements.get('shader-document-select');
  const {promise, resolve} = Promise.withResolvers();
  input.files = [{name: 'imported.shader.json', size: 100, text: () => promise}];
  const pending = onChange(input)();
  source.value = '';
  await onChange(source)();
  resolve(CHAIN_STUDY);
  await pending;
  assert.equal(source.value, '');
  assert.equal(stripChip(harness, 'lens'), undefined);
});

test('Clear All restores the default source, preset, and preview state', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const preset = document.preset_bank.presets[1].preset_id;
  const hash = await encodeShaderStateHash({ document, preset, bypassed: ['lens'], paused: true });
  const harness = await editorWorkbench({ source: null, hash });
  const { elements, win, controller } = harness;
  const source = elements.get('shader-document-select');
  const clear = handlerOf(elements.get('shader-document-clear'), 'click');
  const loadedHash = win.location.hash;
  win.confirm = () => false;
  await clear();
  assert.equal(source.value, '__loaded-document__');
  assert.equal(win.location.hash, loadedHash);

  win.confirm = () => true;
  await clear();
  assert.equal(source.value, '');
  assert.equal(source.options.some(({ value }) => value === '__loaded-document__'), false);
  assert.equal(elements.get('shader-preset-select').value, SCRATCH.preset_bank.presets[0].preset_id);
  assert.equal(elements.get('shader-animation-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(elements.get('shader-parity-toggle').disabled, true);
  assert.equal(stripChip(harness, 'lens'), undefined);
  assert.equal(elements.get('chain-strip').querySelector('.chain-undo').disabled, true);

  const defaults = await editorWorkbench({ source: null });
  await controller.flushDeepLink();
  const reset = await decodeShaderStateHash(win.location.hash);
  const fresh = await decodeShaderStateHash(defaults.win.location.hash);
  assert.deepEqual(reset.document, fresh.document);
  assert.deepEqual(reset.bypassed, []);
  assert.equal(reset.paused, false);
});

test('an oversized file is rejected before reading and clears the picker', async () => {
  const { controller, elements, selections } = workbench();
  await controller.init();
  const previousSelections = [...selections];
  const source = elements.get('shader-document-select');
  const previousSource = source.value;
  const input = elements.get('shader-document-file');
  let reads = 0;
  input.value = 'huge.shader.json';
  input.files = [{
    name: 'huge.shader.json', size: DEFAULT_LIMITS.bytes + 1,
    text: async () => { ++reads; throw new Error('must not read'); },
  }];
  await onChange(input)();
  assert.equal(reads, 0);
  assert.equal(input.value, '');
  assert.equal(source.value, previousSource);
  assert.deepEqual(selections, previousSelections);
  const status = elements.get('shader-document-status');
  assert.equal(status.dataset.status, 'error');
  assert.match(status.textContent, /document byte limit was exceeded/);
});

test('disposing a document controller flushes edits and releases its whole UI', async () => {
  const harness = await editorWorkbench({ source: null, withPresetRail: true });
  const rail = harness.elements.get('shader-preset-rail');
  const toggle = harness.elements.get('shader-toolbar').parentElement.querySelector('.shader-panel-toggle');
  const events = [
    ['shader-document-select', 'change'], ['shader-preset-select', 'change'],
    ['shader-document-open', 'click'], ['shader-document-file', 'change'],
    ['shader-document-export', 'click'], ['shader-document-save-as', 'click'],
    ['shader-document-clear', 'click'],
    ['shader-animation-toggle', 'click'], ['shader-parity-toggle', 'click'],
    ['shader-document-digest', 'click'],
  ];
  for (const [id, type] of events)
    assert.equal(harness.elements.get(id).listeners.filter((entry) => entry.type === type).length, 1, id);
  assert.deepEqual(toggle.listeners.map((entry) => entry.type), ['click']);
  assert.deepEqual(rail.listeners.map((entry) => entry.type), ['pointerdown', 'keydown']);
  const lateAnimation = handlerOf(harness.elements.get('shader-animation-toggle'), 'click');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    harness.urls.length = 0;
    const slider = sampleFrequencySlider(harness);
    slider.value = '8';
    slider.dispatch('input');
    await harness.controller.dispose();
    ownedEditors.delete(harness.controller);
    assert.equal(harness.urls.length, 1);
    const linked = await decodeShaderStateHash(harness.win.location.hash);
    assert.equal(linked.document.preset_bank.presets[0].values['sample.pattern-freq'], 8);
    for (const [id, type] of events)
      assert.equal(harness.elements.get(id).listeners.filter((entry) => entry.type === type).length, 0, id);
    assert.equal(toggle.listeners.length, 0);
    assert.equal(rail.listeners.length, 0);
    assert.equal(rail.children.length, 0);
    assert.equal(stripChips(harness).length, 0);
    assert.equal(harness.elements.get('chain-strip').children[0].listeners.length, 0);
    assert.equal(harness.filters.at(-1), null);
    lateAnimation();
    const reads = harness.pausedReads();
    mock.timers.tick(SHADER_LINK_MAX_WAIT_MS * 2);
    assert.equal(harness.pausedReads(), reads, 'a disposed link writer schedules no later writes');
    assert.equal(harness.urls.length, 1);
  } finally {
    mock.timers.reset();
  }
});

test('catalog skew refuses initialization before any chain is applied', async () => {
  const original = MODULE.ShaderChainBindings.getShaderChainCatalog;
  MODULE.ShaderChainBindings.getShaderChainCatalog = () => '{}';
  try {
    const page = workbench();
    assert.equal(await page.controller.init(), false);
    assert.match(page.elements.get('shader-document-status').textContent, /does not match/);
    assert.equal(page.engine.chained.length, 0);
  } finally {
    MODULE.ShaderChainBindings.getShaderChainCatalog = original;
  }
});

test('source and file switches preserve edits when discard is refused', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  let confirmations = 0;
  harness.win.confirm = () => { confirmations += 1; return false; };
  stageEditor(harness, 'sample')('sample.pattern-freq', 3.5);
  await harness.controller.flushDeepLink();
  const hash = harness.win.location.hash;
  const source = harness.elements.get('shader-document-select');
  const before = source.value;
  source.value = source.options.find((option) => option.value !== before).value;
  assert.notEqual(source.value, before);
  await onChange(source)();
  assert.equal(source.value, before);
  assert.equal(harness.win.location.hash, hash);
  const file = harness.elements.get('shader-document-file');
  let reads = 0;
  file.files = [{ size: 100, name: 'new.shader.json', text: async () => {
    reads += 1;
    return CHAIN_STUDY;
  } }];
  await onChange(file)();
  assert.equal(reads, 0);
  assert.equal(confirmations, 2);
  assert.equal(harness.win.location.hash, hash);
  await harness.controller.exportShader();
  await onChange(source)();
  assert.equal(confirmations, 2, 'exporting clears the dirty marker');
});

test('refused replacement restores the previous compiled preset after switching effects', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  harness.elements.get('shader-parity-toggle').dispatch('click');
  harness.compiledEngine.selected.length = 0;
  assert.equal(await harness.controller.loadSource(
    JSON.parse(CHAIN_STUDY), null,
    { preset: JSON.parse(CHAIN_STUDY).preset_bank.presets[0].preset_id, bypassed: ['missing-stage'], paused: false }), false);
  assert.equal(harness.selections.at(-1), 'ChainStudy');
  assert.deepEqual(harness.compiledEngine.selected, [JSON.parse(CHAIN_STUDY).preset_bank.presets[0].preset_id]);
  assert.match(harness.elements.get('shader-document-status').textContent, /missing-stage/);
});

test('a refused interpreter re-apply keeps the error after parity drops', async () => {
  const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
  harness.elements.get('shader-parity-toggle').dispatch('click');
  harness.engine.bindings.setShaderChain = () => ({ code: 'ARENA_OVERFLOW', entryIndex: -1 });
  stageEditor(harness, 'sample')('sample.edge-width', 0.25);
  const status = harness.elements.get('shader-document-status');
  assert.equal(status.dataset.status, 'error');
  assert.match(status.textContent, /ARENA_OVERFLOW/);
});

test('a compiled slider declaration keeps its control through release and explains the parity drop', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const coverage = 'sample.coverage-mode';
  document.descriptor.parameters.find(({id}) => id === coverage).default = 'edge-fade';
  for (const preset of document.preset_bank.presets) preset.values[coverage] = 'edge-fade';
  const source = JSON.stringify(document);
  const harness = await editorWorkbench({source, patternCatalog: STUDY_PATTERN_CATALOG,
    sourceFiles: {'chain_study.shader.json': source}});
  fakeElement('section', {connected: true}).appendChild(harness.elements.get('chain-strip'));
  const sliderFor = () => paramControl(harness, 'sample', 'sample.edge-width');
  const toggle = harness.elements.get('shader-parity-toggle');
  toggle.dispatch('click');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  stripChip(harness, 'sample').querySelector('.chain-chip-pin').dispatch('click');
  const slider = sliderFor();
  assert.ok(!slider.closest('[hidden]'), 'the slider is visible');
  const strip = harness.elements.get('chain-strip');
  const notes = () => strip.querySelectorAll('.chain-param-note').length;
  const baked = notes();
  assert.ok(baked > 0);
  strip.querySelector('.chain-strip-viewport').scrollTop = 120;
  slider.offsetTop = 30;
  slider.focus();
  assert.ok(globalThis.document.activeElement === slider, 'the slider has focus during the drag');
  for (const value of [0.25, 0.3]) {
    slider.value = String(value);
    slider.dispatch('input');
    harness.animationFrames.flush();
    assert.equal(sliderFor() === slider, true, 'the slider stays mounted during the drag');
    assert.equal(notes(), baked);
    assert.equal(strip.querySelector('.chain-strip-viewport').scrollTop, 120);
    assert.ok(harness.engine.writes.some(([name, written]) =>
      name === 'sample.edge-width' && written === value));
  }
  assert.equal(harness.selections.at(-1), 'shader-chain');
  assert.match(harness.elements.get('shader-document-status').textContent,
    /back on the interpreter.*parity toggle is disarmed/);
  slider.dispatch('change');
  assert.equal(sliderFor() === slider, false, 'the panel refreshes after release');
  assert.equal(notes(), 0);
  assert.equal(strip.querySelector('.chain-strip-viewport').scrollTop, 90);
  assert.ok(globalThis.document.activeElement === sliderFor(), 'the rebuilt slider has focus');
  assert.equal(Number(sliderFor().value), 0.3);
});

for (const compiled of [false, true]) {
  test(`an omitted parameter edit declares it and updates parity from ${compiled ? 'compiled' : 'interpreter'} preview`, async () => {
    const harness = await editorWorkbench({ patternCatalog: STUDY_PATTERN_CATALOG });
    const toggle = harness.elements.get('shader-parity-toggle');
    const original = await exportedValues(harness);
    const before = JSON.parse(harness.copied.at(-1));
    const digest = harness.elements.get('shader-document-digest').dataset.digest;
    assert.equal(toggle.disabled, false);
    assert.equal(Object.hasOwn(original, 'sample.edge-width'), false);
    if (compiled) toggle.dispatch('click');
    stageEditor(harness, 'sample')('sample.edge-width', 0.25);
    assert.equal(toggle.disabled, true);
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    assert.ok(harness.engine.writes.some(([name, value]) =>
      name === 'sample.edge-width' && value === 0.25));
    assert.equal((await exportedValues(harness))['sample.edge-width'], 0.25);
    assert.notEqual(harness.elements.get('shader-document-digest').dataset.digest, digest);
    undo(harness);
    assert.equal(toggle.disabled, false);
    await exportedValues(harness);
    assert.deepEqual(JSON.parse(harness.copied.at(-1)), before);
    assert.equal(harness.elements.get('shader-document-digest').dataset.digest, digest);
  });
}

test('restored edits require discard confirmation and survive export', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  document.preset_bank.presets[0].values['sample.pattern-freq'] = 7.25;
  const hash = await encodeShaderStateHash({
    document, preset: document.preset_bank.presets[0].preset_id, bypassed: [], paused: false,
  });
  const harness = await editorWorkbench({ source: null, hash, patternCatalog: STUDY_PATTERN_CATALOG });
  let confirmations = 0;
  harness.win.confirm = () => { confirmations += 1; return false; };
  const source = harness.elements.get('shader-document-select');
  const before = source.value;
  source.value = '';
  await onChange(source)();
  assert.equal(confirmations, 1);
  assert.equal(source.value, before);
  assert.equal(await harness.controller.exportShader(), true);
  assert.equal(JSON.parse(harness.copied.at(-1)).preset_bank.presets[0].values['sample.pattern-freq'], 7.25);
});

test('imported documents have a named source and can switch directly to scratch', async () => {
  const harness = await editorWorkbench({ source: null });
  const input = harness.elements.get('shader-document-file');
  input.files = [{ name: 'study.shader.json', size: CHAIN_STUDY.length,
    text: async () => CHAIN_STUDY }];
  await onChange(input)();
  const source = harness.elements.get('shader-document-select');
  assert.equal(source.selectedOptions[0].textContent, 'Imported: study.shader.json');
  assert.equal(source.selectedOptions[0].disabled, true);
  assert.notEqual(source.value, '');
  source.value = '';
  await onChange(source)();
  assert.equal(source.value, '');
  assert.equal(source.selectedOptions[0].textContent, 'Scratch Chain');
  assert.equal(source.options.some((option) => option.value === '__loaded-document__'), false);
});

test('noncatalog shader links have their own source option', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const hash = await encodeShaderStateHash({ document,
    preset: document.preset_bank.presets[0].preset_id, bypassed: [], paused: false });
  const harness = await editorWorkbench({ source: null, hash });
  const source = harness.elements.get('shader-document-select');
  assert.equal(source.selectedOptions[0].textContent, 'Linked: linked.shader.json');
  assert.equal(source.selectedOptions[0].disabled, true);
  assert.notEqual(source.value, '');
});

test('the descriptor digest button uses the injected clipboard writer', async () => {
  const copied = [];
  let accepted = true;
  const harness = await editorWorkbench({copyText: async (text) => {
    copied.push(text);
    return accepted;
  }});
  const button = harness.elements.get('shader-document-digest');
  const status = harness.elements.get('shader-document-status');
  assert.equal(button.disabled, false);
  const digest = button.dataset.digest;
  assert.ok(digest.length > button.textContent.length);
  const onClick = handlerOf(button, 'click');
  await onClick();
  assert.deepEqual(copied, [digest]);
  assert.equal(status.textContent, `Copied the descriptor digest ${digest}.`);
  accepted = false;
  await onClick();
  assert.equal(status.textContent, 'The descriptor digest could not be copied.');
});

test('an untouched linked scratch chain keeps its source and saved baseline', async () => {
  const hash = await encodeShaderStateHash({ document: SCRATCH,
    preset: SCRATCH.preset_bank.presets[0].preset_id, bypassed: [], paused: false });
  const h = await editorWorkbench({ source: null, hash });
  const source = h.elements.get('shader-document-select');
  assert.equal(source.value, '');
  h.win.confirm = () => { throw new Error('unexpected discard prompt'); };
  source.value = '';
  await onChange(source)();
  assert.equal(await h.controller.exportShader(), true);
  assert.equal(JSON.parse(h.copied.at(-1)).document_id, SCRATCH.document_id);
});
