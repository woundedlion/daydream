import { STUDY_PATTERN_CATALOG, stageEditor, displayedParameter, ENGINE_CATALOG, handlerOf, onChange, CHAIN_STUDY, editorWorkbench, clickPlaneBandEntry, stripChip, expectStageAbsent } from "../helpers/shader_document_harness.js";
import { compileShaderDocument, exportShaderDocumentJson, validateShaderDocument } from "../../generated/shader/shader_workbench.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { STUDY_CHAIN } from "../helpers/chain_study.js";

test('Export copies the canonical v2 serialization', async () => {
  const harness = await editorWorkbench();

  const button = harness.elements.get('shader-document-export');
  await handlerOf(button, 'click')();
  const source = harness.copied.at(-1);
  assert.equal(source, exportShaderDocumentJson(compileShaderDocument(
    CHAIN_STUDY, {catalog: JSON.parse(ENGINE_CATALOG)}).document));
});

test('Save As downloads a canonical copy with its own document id', async () => {
  const harness = await editorWorkbench();
  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');
  const button = harness.elements.get('shader-document-save-as');
  assert.equal(button.disabled, false);
  assert.equal(await handlerOf(button, 'click')(), true);
  const [filename, source] = harness.downloads.at(-1);
  const document = JSON.parse(source);
  assert.equal(filename, 'chain-study-copy1.shader.json');
  assert.equal(document.document_id, 'chain-study-copy1');
  assert.equal(document.descriptor.chain.length, STUDY_CHAIN.length + 1);
  assert.equal(source, exportShaderDocumentJson(document));
  assert.deepEqual(validateShaderDocument(document, { catalog: JSON.parse(ENGINE_CATALOG) }), []);

  assert.equal(await harness.controller.exportShader(), true);
  assert.equal(JSON.parse(harness.copied.at(-1)).document_id, 'chain-study');
  assert.equal(await harness.controller.saveAs(), true);
  assert.equal(harness.downloads.at(-1)[0], 'chain-study-copy2.shader.json');
});

test('Save As opens the picker immediately and writes to the chosen file', async () => {
  const harness = await editorWorkbench();
  let suggestedName;
  let source;
  let closed = false;
  harness.win.showSaveFilePicker = (options) => {
    suggestedName = options.suggestedName;
    return Promise.resolve({
      name: 'study.json',
      createWritable: async () => ({
        write: async (value) => { source = value; },
        close: async () => { closed = true; },
      }),
    });
  };
  const pending = harness.controller.saveAs();
  assert.equal(suggestedName, 'chain-study-copy1.shader.json');
  assert.equal(await pending, true);
  assert.equal(closed, true);
  assert.equal(JSON.parse(source).document_id, 'chain-study-copy1');
  assert.deepEqual(harness.downloads, []);
  assert.equal(harness.elements.get('shader-document-status').textContent, 'Saved study.json.');
});

test('cancelling Save As or entering a blank filename preserves the document and copy number', async () => {
  const harness = await editorWorkbench();
  const status = harness.elements.get('shader-document-status').textContent;
  harness.win.prompt = () => null;
  assert.equal(await harness.controller.saveAs(), false);
  harness.win.showSaveFilePicker = async () => { throw new DOMException('Cancelled', 'AbortError'); };
  assert.equal(await harness.controller.saveAs(), false);
  assert.equal(harness.elements.get('shader-document-status').textContent, status);
  assert.deepEqual(harness.downloads, []);

  delete harness.win.showSaveFilePicker;
  harness.win.prompt = () => '  ';
  assert.equal(await harness.controller.saveAs(), false);
  assert.deepEqual(harness.downloads, []);
  assert.equal(harness.elements.get('shader-document-status').dataset.status, 'error');

  harness.win.prompt = () => 'Renamed study';
  assert.equal(await harness.controller.saveAs(), true);
  const [filename, source] = harness.downloads.at(-1);
  assert.equal(filename, 'Renamed study.shader.json');
  assert.equal(JSON.parse(source).document_id, 'chain-study-copy1');

  for (const entered of ['study.shader', 'study.SHADER']) {
    harness.win.prompt = () => entered;
    assert.equal(await harness.controller.saveAs(), true);
    assert.equal(harness.downloads.at(-1)[0], 'study.shader.json', entered);
  }
});

test('a failed Save As write aborts the stream and reports the error', async () => {
  const harness = await editorWorkbench();
  let aborted = false;
  let closed = false;
  harness.win.showSaveFilePicker = async () => ({
    name: 'study.json',
    createWritable: async () => ({
      write: async () => { throw new Error('Disk full'); },
      close: async () => { closed = true; },
      abort: async () => { aborted = true; },
    }),
  });
  assert.equal(await harness.controller.saveAs(), false);
  assert.equal(aborted, true);
  assert.equal(closed, false);
  assert.deepEqual(harness.downloads, []);
  assert.match(harness.elements.get('shader-document-status').textContent, /could not be saved: Error: Disk full/);
});

test('Export carries the edits made since the load', async () => {
  const harness = await editorWorkbench();
  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');

  assert.equal(await harness.controller.exportShader(), true);
  const copy = JSON.parse(harness.copied.at(-1));
  assert.equal(copy.descriptor.chain.length, STUDY_CHAIN.length + 1);
  assert.deepEqual(
    validateShaderDocument(copy, { catalog: JSON.parse(ENGINE_CATALOG) }), []);
});

test('Export omits bypassed stages and keeps them in the editor', async () => {
  const harness = await editorWorkbench();
  const bypass = () => stripChip(harness, 'lens')
    .querySelector('.chain-chip-bypass').dispatch('click');
  bypass();

  assert.equal(await harness.controller.exportShader(), true);
  expectStageAbsent(JSON.parse(harness.copied.at(-1)), 'lens');
  assert.equal(stripChip(harness, 'lens')
    .classList.contains('chain-chip--bypassed'), true);

  bypass();
  assert.equal(await harness.controller.exportShader(), true);
  assert.equal(JSON.parse(harness.copied.at(-1)).descriptor.chain
    .some((entry) => entry.label === 'lens'), true);
});

test('Export omits a modulation stage only when every preset disables it', async () => {
  const document = JSON.parse(CHAIN_STUDY);
  const [first, second] = document.preset_bank.presets;
  first.values['modulation.modulation-enabled'] = 'disabled';
  const source = exportShaderDocumentJson(document);
  const harness = await editorWorkbench({ source });

  assert.equal(await harness.controller.exportShader(), true);
  assert.equal(JSON.parse(harness.copied.at(-1)).descriptor.chain
    .some((entry) => entry.label === 'modulation'), true);

  second.values['modulation.modulation-enabled'] = 'disabled';
  const disabled = exportShaderDocumentJson(document);
  const disabledHarness = await editorWorkbench({ source: disabled });
  assert.equal(await disabledHarness.controller.exportShader(), true);
  expectStageAbsent(JSON.parse(disabledHarness.copied.at(-1)), 'modulation');
});

test('Export still prompts before discarding an edited stage omitted from the clipboard', async () => {
  const harness = await editorWorkbench();
  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');
  const added = stripChip(harness, 'warp');
  assert.ok(added);
  added.querySelector('.chain-chip-bypass').dispatch('click');
  assert.equal(await harness.controller.exportShader(), true);
  expectStageAbsent(JSON.parse(harness.copied.at(-1)), 'warp');

  let confirmations = 0;
  harness.win.confirm = () => { confirmations += 1; return false; };
  const source = harness.elements.get('shader-document-select');
  source.value = '';
  await onChange(source)();
  assert.equal(confirmations, 1);
  assert.ok(stripChip(harness, 'warp'));
});

function choosePlanar(harness, kind) {
  const select = stripChip(harness, 'sample').querySelector('.chain-chip-replace');
  select.value = `planar:${kind}`;
  select.dispatch('change');
}

for (const action of ['exportShader', 'saveAs']) {
  test(`${action} clears the dirty marker when source simplification preserves the edits`, async () => {
    const harness = await editorWorkbench({ source: null, patternCatalog: STUDY_PATTERN_CATALOG });
    choosePlanar(harness, 'grid');
    stageEditor(harness, 'sample')('sample.grid-pattern-freq', 4);
    assert.equal(await harness.controller[action](), true);
    const copy = JSON.parse(harness.copied.at(-1) ?? harness.downloads.at(-1)[1]);
    assert.equal(copy.descriptor.chain.find(({label}) => label === 'sample').operator, 'sample.grid.v4');
    assert.equal(copy.preset_bank.presets[0].values['sample.pattern-freq'], 4);

    harness.win.confirm = () => assert.fail('unexpected discard prompt');
    const source = harness.elements.get('shader-document-select');
    source.value = source.options[1].value;
    await onChange(source)();
    assert.ok(stripChip(harness, 'lens'));
  });

  test(`${action} protects settings omitted by source simplification`, async () => {
    const harness = await editorWorkbench({ source: null, patternCatalog: STUDY_PATTERN_CATALOG });
    choosePlanar(harness, 'grid');
    choosePlanar(harness, 'spiral');
    const frequency = 'sample.spiral-pattern-freq';
    stageEditor(harness, 'sample')(frequency, 4);
    choosePlanar(harness, 'grid');
    assert.equal(await harness.controller[action](), true);
    const copy = JSON.parse(harness.copied.at(-1) ?? harness.downloads.at(-1)[1]);
    assert.equal(copy.descriptor.chain.find(({label}) => label === 'sample').operator, 'sample.grid.v4');
    assert.equal(copy.preset_bank.presets[0].values[frequency], undefined);

    let confirmations = 0;
    harness.win.confirm = () => { confirmations += 1; return false; };
    const source = harness.elements.get('shader-document-select');
    source.value = source.options[1].value;
    await onChange(source)();
    assert.equal(confirmations, 1);
    choosePlanar(harness, 'spiral');
    assert.equal(Number(displayedParameter(harness, 'sample', frequency)), 4);
  });
}

test('clipboard failure leaves shader edits unexported', async () => {
  const harness = await editorWorkbench({ copyText: async () => false });
  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');
  assert.equal(await harness.controller.exportShader(), false);
  const status = harness.elements.get('shader-document-status');
  assert.match(status.textContent, /could not be copied to the clipboard/);
  assert.equal(status.dataset.status, 'error');

  let confirmations = 0;
  harness.win.confirm = () => { confirmations += 1; return false; };
  await onChange(harness.elements.get('shader-document-select'))();
  assert.equal(confirmations, 1);
});

test('Export leaves edits made during the clipboard write unexported', async () => {
  let finish;
  const writing = new Promise((resolve) => { finish = resolve; });
  const harness = await editorWorkbench({ copyText: () => writing });
  const pending = harness.controller.exportShader();
  clickPlaneBandEntry(harness, 'warp.wave-shear.v2');
  finish(true);
  assert.equal(await pending, true);

  let confirmations = 0;
  harness.win.confirm = () => { confirmations += 1; return false; };
  await onChange(harness.elements.get('shader-document-select'))();
  assert.equal(confirmations, 1);
});
