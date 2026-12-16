import { CHAIN_SNAPSHOT_SCHEMA_VERSION } from '../src/workbench/shader/shader_deeplink.js';
import { CHAIN_SNAPSHOT_STORAGE_KEY } from '../src/effects/effect_persistence.js';
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { restoreDocumentAfterEach } from './helpers/fake_dom.js';

import { EXPORT_COPIED, EXPORT_FAILED, EXPORT_REFUSED, FLASH_MS } from '../src/ui/effect_actions.js';
import {
  chainSnapshot,
  chainSnapshotParams,
  kaleidoscopeMeltParams,
  fakeCopyText,
  exportName,
  exportStatus,
  makeHarness,
  SPEED,
  GLOW,
  TELEMETRY,
  pointerDown,
  pointerUp,
  chainParams,
} from './helpers/effect_gui_harness.js';

restoreDocumentAfterEach();

// createEffectGui's Export, mount, drag latch, destroy and external-parameter
// filter, driven over doubles for every injected collaborator.

afterEach(() => { mock.timers.reset(); });

// The Export action copies the live values, and reports the outcome on its own
// button.
test('Export copies the live values as a C++ brace-init list', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({ params: [SPEED, GLOW], engineValues: [0.25, 1] });
  h.panel.build();

  await h.gui().ctrl('export').object.export();

  assert.deepEqual(h.state.copyText.copied, ['{ 0.25f, true }']);
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_COPIED);
  assert.equal(h.gui().ctrl('export').$button.getAttribute('title'), EXPORT_COPIED);
  assert.equal(exportStatus(h).textContent, EXPORT_COPIED);
});

test('the Export outcome is announced in a polite live region', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({ params: [SPEED], engineValues: [0.25], copyText: null });
  h.panel.build();
  const status = exportStatus(h);

  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(status.getAttribute('aria-live'), 'polite');
  assert.equal(status.textContent, '');

  h.gui().ctrl('export').object.export();
  assert.equal(status.textContent, EXPORT_REFUSED);
  h.gui().ctrl('export').object.export();
  assert.notEqual(status.textContent, EXPORT_REFUSED, 'a repeated outcome rewrites the live region');
  assert.ok(status.textContent.startsWith(EXPORT_REFUSED));

  mock.timers.tick(FLASH_MS);
  assert.equal(status.textContent, '',
    'a live region re-announces a repeat only after the text changes');
});

test('ShaderChain Export copies the versioned chain snapshot', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const snapshot = chainSnapshot(0);
  const h = makeHarness({
    params: chainSnapshotParams(), chainSnapshotEnabled: true,
    chainSnapshot: snapshot,
  });
  h.panel.build();

  await h.gui().ctrl('export').object.export();

  assert.deepEqual(h.state.copyText.copied, [JSON.stringify(snapshot, null, 2)]);
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_COPIED);
});

test('Export copies displayed values while a segmented snapshot is pending', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({
    params: [SPEED, GLOW],
    segmentValues: null,
    ownsDisplay: true,
  });
  h.panel.build();
  h.gui().ctrl('Speed').setValue(0.75);
  h.gui().ctrl('Glow').setValue(true);

  await h.gui().ctrl('export').object.export();

  assert.deepEqual(h.state.copyText.copied, ['{ 0.75f, true }']);
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_COPIED);
});

test('Export does not fall back to controls from a stale schema', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({
    params: [SPEED],
    segmentValues: null,
    ownsDisplay: true,
    generation: 4,
  });
  h.panel.build();
  h.state.generation = 5;

  h.gui().ctrl('export').object.export();

  assert.deepEqual(h.state.copyText.copied, []);
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_REFUSED);
  assert.match(h.warnings[0], /no parameter values matching/);
  assert.equal(exportStatus(h).textContent, EXPORT_REFUSED);
  assert.match(h.actionNotices[0], /no parameter values matching/);
});

test('Export omits engine-written readonly params from the preset', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({
    params: [SPEED, TELEMETRY],
    engineValues: [0.25, 1234],
  });
  h.panel.build();

  await h.gui().ctrl('export').object.export();

  assert.deepEqual(h.state.copyText.copied, ['{ 0.25f }']);
});

test('Export without a copy operation reports the failure', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({ params: [SPEED], engineValues: [0.25], copyText: null });
  h.panel.build();

  h.gui().ctrl('export').object.export();

  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_REFUSED);
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /clipboard copy unavailable/);
});

test('ShaderChain Export names a missing clipboard operation', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({
    params: chainSnapshotParams(),
    chainSnapshotEnabled: true,
    chainSnapshot: { schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION },
    copyText: null,
  });
  h.panel.build();

  h.gui().ctrl('export').object.export();

  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_REFUSED);
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /clipboard copy unavailable/);
});

test('chain Export fails visibly when the typed snapshot is unavailable', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({
    params: chainSnapshotParams(),
    chainSnapshotEnabled: true,
    chainSnapshot: null,
  });
  h.panel.build();

  h.gui().ctrl('export').object.export();

  assert.deepEqual(h.state.copyText.copied, []);
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_REFUSED);
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /chain snapshot is unavailable/);
  assert.equal(exportStatus(h).textContent, EXPORT_REFUSED);
  assert.deepEqual(h.actionNotices, h.warnings);
});

test('Export refuses a value stream that has skewed from the panel', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({ params: [SPEED, GLOW], engineValues: [0.25] });
  h.panel.build();

  h.gui().ctrl('export').object.export();

  assert.deepEqual(h.state.copyText.copied, []);
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_REFUSED);
  assert.match(h.warnings[0], /param\/value length skew \(2 vs 1\)/);
});

test('a rejected clipboard copy reports the failure', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({
    params: [SPEED],
    engineValues: [0.25],
    copyText: fakeCopyText(new Error('denied')),
  });
  h.panel.build();

  await h.gui().ctrl('export').object.export();

  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_FAILED);
  assert.match(h.warnings[0], /clipboard copy failed/);
  assert.equal(exportStatus(h).textContent, EXPORT_FAILED);
});

test('a copy operation that exhausts its fallbacks reports the failure', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({
    params: [SPEED],
    engineValues: [0.25],
    copyText: fakeCopyText(false),
  });
  h.panel.build();

  await h.gui().ctrl('export').object.export();

  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_FAILED);
  assert.match(h.warnings[0], /clipboard copy failed/);
});

test('an Export that lands after an effect switch does not flash the old panel', async () => {
  const h = makeHarness({ params: [SPEED], engineValues: [0.25] });
  h.panel.build();
  const stale = h.gui();

  const completion = stale.ctrl('export').object.export();
  h.panel.destroy();
  h.panel.build();
  await completion;

  assert.deepEqual(h.state.copyText.copied, ['{ 0.25f }']);
  assert.equal(exportName(stale.ctrl('export')), 'Export',
    'the replaced panel is left alone');
});

test('Export reports a parameter formatting failure', () => {
  const h = makeHarness({
    params: [{ name: 'Mode', value: 0, min: 0, max: 1, exportOptions: ['Mode::A'] }],
    engineValues: [1],
  });
  h.panel.build();
  h.gui().ctrl('export').object.export();
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_REFUSED);
  assert.match(h.warnings[0], /parameter formatting failed/);
  assert.deepEqual(h.state.copyText.copied, []);
  h.panel.destroy();
});

test('the Export flash reverts to the default label', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({ params: [SPEED], engineValues: [0.25], copyText: null });
  h.panel.build();

  h.gui().ctrl('export').object.export();
  assert.equal(exportName(h.gui().ctrl('export')), EXPORT_REFUSED);

  mock.timers.tick(FLASH_MS);
  assert.equal(exportName(h.gui().ctrl('export')), 'Export');
  assert.equal(h.gui().ctrl('export').$button.getAttribute('title'), 'Export');
});

test('destroy cancels a pending Export flash', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = makeHarness({ params: [SPEED], engineValues: [0.25], copyText: null });
  h.panel.build();
  const stale = h.gui();

  stale.ctrl('export').object.export();
  h.panel.destroy();
  mock.timers.tick(FLASH_MS);

  assert.equal(exportName(stale.ctrl('export')), EXPORT_REFUSED,
    'the flash timer fired into a destroyed controller');
});

// mount() places the built panel in the page.

test('mount hands the panel to the container as the effect GUI', () => {
  const h = makeHarness({ params: [SPEED] });
  h.panel.build();

  h.panel.mount();

  const dom = h.gui().domElement;
  assert.deepEqual(h.container.children, [dom]);
  assert.equal(dom.classList.contains('effect-gui'), true);
  assert.equal(dom.classList.contains('global-gui'), false);
  assert.equal(h.gui().closed, false);
});

test('a mobile layout mounts the panel collapsed', () => {
  const h = makeHarness({ params: [SPEED], isMobile: true });
  h.panel.build();

  h.panel.mount();

  assert.equal(h.gui().closed, true);
});

test('a page with no GUI container mounts nothing', () => {
  const h = makeHarness({ params: [SPEED] });
  h.panel.build();
  h.state.container = null;

  h.panel.mount();

  assert.equal(h.gui().domElement.parentNode, null);
});

test('mount before build does nothing', () => {
  const h = makeHarness({ params: [SPEED] });

  h.panel.mount();

  assert.deepEqual(h.container.children, []);
});

test('a drag registers window listeners that the pointer release drains', () => {
  const h = makeHarness({ params: [SPEED] });
  h.panel.build();
  const controller = h.gui().ctrl('Speed');

  controller.domElement.dispatch('pointerdown', pointerDown());
  assert.equal(controller.dragging, true);
  assert.deepEqual(h.dragTarget.listeners.map((l) => l.type).sort(),
    ['blur', 'pointercancel', 'pointerup']);

  h.dragTarget.dispatch('pointerup', pointerUp());
  assert.equal(controller.dragging, false);
  assert.deepEqual(h.dragTarget.listeners, []);
  assert.equal(h.panel.active().edits.activeDragEnds.size, 0);
});

test('destroy drains the drag listeners of a panel torn down mid-drag', () => {
  const h = makeHarness({ params: [SPEED] });
  h.panel.build();
  h.gui().ctrl('Speed').domElement.dispatch('pointerdown', pointerDown());

  h.panel.destroy();

  assert.deepEqual(h.dragTarget.listeners, []);
  assert.equal(h.panel.active(), null);
});

test('a slider drag defers persistence to the pointer release', () => {
  const speed = { ...SPEED };
  const h = makeHarness({
    params: [speed],
    onEngineParam: (name, value) => { speed.value = value; },
  });
  h.panel.build();
  const controller = h.gui().ctrl('Speed');
  h.gui().storedWrites.length = 0;

  controller.domElement.dispatch('pointerdown', pointerDown());
  controller.setValue(0.2);
  controller.setValue(0.3);

  assert.deepEqual(h.gui().storedWrites, [], 'no per-pointermove persistence');

  h.dragTarget.dispatch('pointerup', pointerUp());

  assert.deepEqual(h.gui().storedWrites, [['__accepted.Speed', 0.3]]);
});

test('a ShaderChain drag writes one chain snapshot, at the release', () => {
  const h = makeHarness({
    params: chainSnapshotParams(),
    chainSnapshotEnabled: true,
    chainSnapshot: chainSnapshot(0),
    onEngineParam: (name, value, state) => {
      if (name === 'colorize.hue-shift') state.chainSnapshot = chainSnapshot(value);
    },
  });
  h.panel.build();
  const controller = h.gui().ctrl('colorize.hue-shift');
  h.gui().storedWrites.length = 0;

  controller.domElement.dispatch('pointerdown', pointerDown());
  controller.setValue(0.25);
  controller.setValue(0.5);

  assert.deepEqual(h.gui().storedWrites, [], 'no snapshot per pointermove');

  h.dragTarget.dispatch('pointerup', pointerUp());

  assert.deepEqual(h.gui().storedWrites, [
    [CHAIN_SNAPSHOT_STORAGE_KEY, JSON.stringify(chainSnapshot(0.5))],
  ], 'the release deep-links the state the last move would have');
});
test('a schema rebuild mid-drag still lands the write the drag deferred', () => {
  const speed = { ...SPEED };
  const h = makeHarness({
    params: [speed],
    engineValues: [0.1],
    generation: 3,
    onEngineParam: (name, value) => { speed.value = value; },
  });
  h.panel.build();
  h.panel.mount();
  const controller = h.gui().ctrl('Speed');
  const dragged = h.gui();
  dragged.storedWrites.length = 0;

  controller.domElement.dispatch('pointerdown', pointerDown());
  controller.setValue(0.75);

  assert.deepEqual(dragged.storedWrites, [], 'the drag defers the write');

  // The rebuild discards the record the pointer release would have run on.
  h.state.generation = 4;
  h.state.engineValues = [0.75];
  h.panel.sync();

  assert.equal(h.guis.length, 2, 'the schema rebuilt under the drag');
  assert.deepEqual(dragged.storedWrites, [['__accepted.Speed', 0.75]]);
  assert.deepEqual(h.dragTarget.listeners, []);
});

test('a schema rebuild mid-drag lands the whole workbench snapshot', () => {
  const h = makeHarness({
    params: chainSnapshotParams(),
    chainSnapshotEnabled: true,
    chainSnapshot: chainSnapshot(0),
    generation: 3,
    onEngineParam: (name, value, state) => {
      if (name === 'colorize.hue-shift') state.chainSnapshot = chainSnapshot(value);
    },
  });
  h.panel.build();
  h.panel.mount();
  const controller = h.gui().ctrl('colorize.hue-shift');
  const dragged = h.gui();
  dragged.storedWrites.length = 0;

  controller.domElement.dispatch('pointerdown', pointerDown());
  controller.setValue(0.5);
  h.state.generation = 4;
  h.panel.sync();

  assert.equal(h.guis.length, 2, 'the schema rebuilt under the drag');
  assert.deepEqual(dragged.storedWrites, [
    [CHAIN_SNAPSHOT_STORAGE_KEY, JSON.stringify(chainSnapshot(0.5))],
  ], 'the configuration a reload restores is the dragged one');
});

test('a teardown mid-drag persists the deferred write, and a release only once',
  () => {
    const harness = () => {
      const speed = { ...SPEED };
      return makeHarness({
        params: [speed],
        onEngineParam: (name, value) => { speed.value = value; },
      });
    };

    const torn = harness();
    torn.panel.build();
    torn.gui().storedWrites.length = 0;
    torn.gui().ctrl('Speed').domElement.dispatch('pointerdown', pointerDown());
    torn.gui().ctrl('Speed').setValue(0.4);
    torn.panel.destroy();

    assert.deepEqual(torn.gui().storedWrites, [['__accepted.Speed', 0.4]]);

    const released = harness();
    released.panel.build();
    released.gui().storedWrites.length = 0;
    released.gui().ctrl('Speed').domElement.dispatch('pointerdown', pointerDown());
    released.gui().ctrl('Speed').setValue(0.6);
    released.dragTarget.dispatch('pointerup', pointerUp());
    released.panel.destroy();

    assert.deepEqual(released.gui().storedWrites, [['__accepted.Speed', 0.6]],
      'the release cleared the slot the teardown would have flushed');
  });

test('a release that changed no value persists nothing', () => {
  const h = makeHarness({ params: [SPEED] });
  h.panel.build();
  h.gui().storedWrites.length = 0;

  h.gui().ctrl('Speed').domElement.dispatch('pointerdown', pointerDown());
  h.dragTarget.dispatch('pointerup', pointerUp());

  assert.deepEqual(h.gui().storedWrites, []);
});

test('a toggle persists without waiting for a pointer release', () => {
  const glow = { ...GLOW };
  const h = makeHarness({
    params: [glow],
    onEngineParam: (name, value) => { glow.value = value > 0.5; },
  });
  h.panel.build();
  h.gui().storedWrites.length = 0;

  h.gui().ctrl('Glow').setValue(true);

  assert.deepEqual(h.gui().storedWrites, [['__accepted.Glow', 1]]);
});

test('a parameter edit persists only that parameter\'s accepted value', () => {
  const speed = { ...SPEED };
  const glow = { ...GLOW };
  const h = makeHarness({
    params: [speed, glow],
    onEngineParam: (name, value) => {
      if (name === speed.name) speed.value = value;
    },
  });
  h.panel.build();
  h.gui().storedWrites.length = 0;

  h.gui().ctrl('Speed').setValue(0.4);

  assert.deepEqual(h.gui().ctrl('Speed').acceptedUrlValues, [0.4]);
  assert.deepEqual(h.gui().storedWrites, [['__accepted.Speed', 0.4]]);
});

test('a per-keystroke persist re-reads no parameter definitions', () => {
  const speed = { ...SPEED };
  const h = makeHarness({
    params: [speed, { ...GLOW }],
    onEngineParam: (name, value) => {
      if (name === speed.name) speed.value = value;
    },
  });
  h.panel.build();
  const before = h.paramDefinitionReads();

  h.gui().ctrl('Speed').setValue(0.4);
  h.gui().ctrl('Speed').setValue(0.5);

  assert.equal(h.paramDefinitionReads(), before);
  assert.deepEqual(h.gui().storedWrites.slice(-2),
    [['__accepted.Speed', 0.4], ['__accepted.Speed', 0.5]]);
});

test('a refused parameter edit keeps the accepted deep-link value', () => {
  const speed = {
    name: 'Speed', value: 0.2, requestedValue: 0.2, acceptedValue: 0.2,
    min: 0, max: 1, animated: true,
  };
  const h = makeHarness({
    params: [speed],
    onEngineParam: () => false,
  });
  h.panel.build();
  h.gui().storedWrites.length = 0;
  const controller = h.gui().ctrl('Speed');

  controller.setValue(0.8);

  assert.equal(controller.getValue(), 0.8);
  assert.deepEqual(controller.acceptedUrlValues, [0.2]);
  assert.deepEqual(h.gui().storedWrites, [['__accepted.Speed', 0.2]]);
  assert.deepEqual(h.writes, ['engine:Speed=0.8'],
    'a write refused by the main engine never reaches the segment workers');
});

test('a refused edit after preset selection persists the newly accepted value', () => {
  const h = makeHarness({
    params: [{ ...SPEED, acceptedValue: 0.2 }],
    presetCount: 2,
    onEngineParam: () => false,
  });
  h.panel.build();
  const controller = h.gui().ctrl('Speed');
  h.state.params = [{ ...SPEED, value: 0.4, acceptedValue: 0.6 }];
  assert.equal(h.panel.movePreset(1), true);
  h.gui().storedWrites.length = 0;

  controller.setValue(0.8);

  assert.equal(h.gui().ctrl('Speed'), controller);
  assert.equal(controller.acceptedUrlValues.at(-1), 0.6);
  assert.deepEqual(h.gui().storedWrites, [['__accepted.Speed', 0.6]]);
});

test('a definition with no accepted value falls back to its requested target', () => {
  const speed = {
    name: 'Speed', value: 0.7, requestedValue: 0.2, min: 0, max: 1, animated: true,
  };
  const h = makeHarness({ params: [speed], onEngineParam: () => false });
  h.panel.build();
  h.gui().storedWrites.length = 0;
  const controller = h.gui().ctrl('Speed');

  assert.equal(controller.getValue(), 0.7, 'the control shows the rendered value');

  controller.setValue(0.8);

  assert.deepEqual(controller.acceptedUrlValues, [0.2],
    'the writable target survives a refused write, not the animation frame');
  assert.deepEqual(h.gui().storedWrites, [['__accepted.Speed', 0.2]],
    'the rung the whole-list persist writes');
});

test('a drag whose release never lands ends when the window loses focus', () => {
  const warning = 'Speed is faster than the segment stream can follow.';
  const speed = { ...SPEED };
  const h = makeHarness({
    params: [speed],
    engineValues: [0.1],
    onEngineParam(name, value, state) {
      state.params = [value > 0.5 ? { ...speed, warning } : { ...speed }];
    },
  });
  h.panel.build();
  h.panel.mount();
  const controller = h.gui().ctrl('Speed');

  controller.domElement.dispatch('pointerdown', pointerDown());
  controller.setValue(0.9);
  h.panel.sync();
  assert.equal(h.guis.length, 1, 'the latch holds the rebuild off mid-gesture');

  // The release the page never sees: it lands on whatever took the focus.
  h.dragTarget.dispatch('blur');

  assert.equal(controller.dragging, false);
  assert.deepEqual(h.dragTarget.listeners, [], 'the end listeners drain');
  assert.equal(h.panel.active().edits.activeDragEnds.size, 0);
  assert.deepEqual(h.gui().storedWrites, [['__accepted.Speed', 0.9]]);

  h.panel.sync();

  assert.equal(h.guis.length, 2, 'the panel rebuilds again');
  assert.equal(h.gui().ctrl('Speed').domElement
    .querySelector('.param-warning-note').textContent, warning);
});

// A second finger landing while a slider is held must neither re-latch the
// control nor release it: the release the panel acts on is the opening
// pointer's alone.
test('a second pointer neither re-latches a held control nor releases it', () => {
  const speed = { ...SPEED };
  const h = makeHarness({
    params: [speed],
    onEngineParam: (name, value) => { speed.value = value; },
  });
  h.panel.build();
  const controller = h.gui().ctrl('Speed');
  h.gui().storedWrites.length = 0;

  controller.domElement.dispatch('pointerdown', pointerDown(3));
  controller.setValue(0.4);
  controller.domElement.dispatch('pointerdown', pointerDown(9));

  assert.deepEqual(h.dragTarget.listeners.map((l) => l.type).sort(),
    ['blur', 'pointercancel', 'pointerup'],
    'the second pointer registers no end set of its own');
  assert.equal(h.panel.active().edits.activeDragEnds.size, 1);

  h.dragTarget.dispatch('pointerup', pointerUp(9));

  assert.equal(controller.dragging, true, 'the drag survives the other release');
  assert.deepEqual(h.gui().storedWrites, [], 'nothing is flushed mid-gesture');

  h.dragTarget.dispatch('pointerup', pointerUp(3));

  assert.equal(controller.dragging, false);
  assert.deepEqual(h.dragTarget.listeners, []);
  assert.deepEqual(h.gui().storedWrites, [['__accepted.Speed', 0.4]]);
});

test('a non-primary or secondary-button pointerdown starts no drag', () => {
  for (const extra of [{ isPrimary: false }, { button: 1 }, { button: 2 }]) {
    const h = makeHarness({ params: [SPEED] });
    h.panel.build();
    const controller = h.gui().ctrl('Speed');

    controller.domElement.dispatch('pointerdown', { ...pointerDown(), ...extra });

    assert.equal(controller.dragging, false, `${JSON.stringify(extra)} must not latch`);
    assert.deepEqual(h.dragTarget.listeners, []);
  }
});

test('a readonly control is never drag-tracked', () => {
  const h = makeHarness({ params: [TELEMETRY] });
  h.panel.build();

  h.gui().ctrl('Frames').domElement.dispatch('pointerdown', pointerDown());

  assert.deepEqual(h.dragTarget.listeners, []);
});

test('toggles and dropdowns are never drag-tracked', () => {
  const mode = { name: 'Mode', value: 0, options: ['Off', 'On'] };
  const h = makeHarness({ params: [GLOW, mode] });
  h.panel.build();

  h.gui().ctrl('Glow').domElement.dispatch('pointerdown', pointerDown());
  h.gui().ctrl('Mode').domElement.dispatch('pointerdown', pointerDown());

  assert.deepEqual(h.dragTarget.listeners, []);
});

// destroy() must leave nothing of the panel behind.
test('destroy detaches the panel DOM and tears the GUI down', () => {
  const h = makeHarness({ params: [SPEED] });
  h.panel.build();
  h.panel.mount();
  const gui = h.gui();

  h.panel.destroy();

  assert.deepEqual(h.container.children, []);
  assert.equal(gui.domElement.parentNode, null);
  assert.equal(gui.destroyed, 1);
  assert.equal(h.panel.active(), null);
  assert.deepEqual(h.warnings, []);
});

test('a lil-gui teardown fault still clears the panel', () => {
  const h = makeHarness({ params: [SPEED] });
  h.panel.build();
  h.gui().destroyThrows = new Error('lil-gui blew up');

  h.panel.destroy();

  assert.equal(h.panel.active(), null);
  assert.match(h.warnings[0], /GUI destroy warning/);
});

test('destroy on an unbuilt panel is a no-op', () => {
  const h = makeHarness({ params: [SPEED] });

  h.panel.destroy();

  assert.equal(h.panel.active(), null);
  assert.deepEqual(h.warnings, []);
});

// The chain editor's external-parameter filter.

// External parameters retain their slots in the positional value stream.
test('the external filter builds no parameter controls', () => {
  const params = chainParams();
  const h = makeHarness({
    params,
    engineValues: params.map((parameter) => parameter.value),
  });
  h.state.paramFilter = { external: true };

  h.panel.build();
  const fx = h.panel.active();

  assert.deepEqual([...fx.controllerByName.keys()], []);
  assert.deepEqual(fx.paramNames, params.map((parameter) => parameter.name),
    'the value-stream order stays whole');
  assert.equal(fx.hasParams, false, 'nothing to sync per frame');
});

test('external parameter export refuses missing live values without controller fallback', () => {
  mock.timers.enable({apis: ['setTimeout']});
  const h = makeHarness({params: [SPEED], engineValues: []});
  h.state.paramFilter = {external: true};
  h.panel.build();
  assert.equal(h.panel.active().paramsExternal, true);
  assert.deepEqual([...h.panel.active().controllerByName.keys()], []);
  h.gui().ctrl('export').object.export();
  assert.deepEqual(h.state.copyText.copied, []);
  assert.equal(exportStatus(h).textContent, EXPORT_REFUSED);
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /no parameter values/);
});

test('a filter change rebuilds the panel on the next sync', () => {
  const params = chainParams();
  const h = makeHarness({
    params,
    engineValues: params.map((parameter) => parameter.value),
  });
  h.panel.build();
  assert.equal(h.panel.active().controllerByName.has('camera.wander'), true);

  h.state.paramFilter = { external: true };
  h.panel.sync();
  assert.equal(h.panel.active().controllerByName.has('camera.wander'), false);
  assert.equal(h.panel.active().controllerByName.has('sample.pattern-freq'), false);

  h.state.paramFilter = null;
  h.panel.sync();
  assert.equal(h.panel.active().controllerByName.has('camera.wander'), true,
    'clearing the filter restores the unfiltered panel');
});

test('externally rendered stage parameters build no stage folders', () => {
  const params = kaleidoscopeMeltParams();
  const h = makeHarness({ params, engineValues: params.map((parameter) => parameter.value) });
  h.state.paramFilter = { external: true };
  h.panel.build();
  assert.equal(h.panel.active().stageFolders.size, 0);
  assert.deepEqual(h.panel.active().paramNames, params.map((parameter) => parameter.name));
});

for (const move of [false, true]) {
  test(`same-count warnings refresh when ${move ? 'the parameter changes' : 'the text changes'}`, () => {
    const h = makeHarness({ params: [{ ...SPEED, warning: 'first warning' }, { ...GLOW }] });
    h.panel.build();
    h.panel.mount();
    h.state.params = move ? [{ ...SPEED }, { ...GLOW, warning: 'moved warning' }]
      : [{ ...SPEED, warning: 'new warning' }, { ...GLOW }];
    h.gui().ctrl('Speed').setValue(0.8);
    h.panel.sync();
    const speed = h.gui().ctrl('Speed').domElement;
    const glow = h.gui().ctrl('Glow').domElement;
    const marked = move ? glow : speed;
    const clear = move ? speed : glow;
    assert.equal(marked.querySelector('.param-warning-note').textContent,
      move ? 'moved warning' : 'new warning');
    assert.equal(marked.querySelector('input').getAttribute('aria-invalid'), 'true');
    assert.equal(clear.querySelector('.param-warning-note'), null);
    assert.notEqual(clear.querySelector('input').getAttribute('aria-invalid'), 'true');
  });
}
