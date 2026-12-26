import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createViewDisplayControls} from '../src/app/view_display_controls.js';
import {PovSweep} from '../src/renderer/pov_sweep.js';
import {fakeGui} from './helpers/fake_gui.js';

function fixture({hydratedView = {}, reducedMotion = false} = {}) {
  const gui = fakeGui('view', {hydrated: hydratedView});
  gui.domElement.ownerDocument = {
    ...gui.domElement.ownerDocument,
    defaultView: {matchMedia: (query) => ({matches: reducedMotion && query === '(prefers-reduced-motion: reduce)'})},
  };
  const driver = {
    labelAxes: false, cullBackSphere: true, showPip: true,
    povFidelity: false, povResponseScale: 1, showSweepBoundary: false,
    noBlackColumns: false, paused: false, invalidated: false,
    invalidate() { this.invalidated = true; },
    stepOnce() { this.steps = (this.steps ?? 0) + 1; },
    setDisplayGeometry(geometry) { Object.assign(this, geometry); },
    resetPovNow() { this.reset = 'now'; },
    resetPovOnNextFrame() { this.reset = 'next'; },
  };
  const writes = [];
  const segments = {
    setTemporalSampling: (value) => writes.push(['temporal', value]),
    setPoleLod: (value) => writes.push(['pole', value]),
    setDisplayCaps: (top, bottom) => writes.push(['caps', top, bottom]),
  };
  const host = {
    engine: null, adapter: null,
    invalidateView: () => writes.push(['invalidate']),
    refresh: () => writes.push(['refresh']),
  };
  const controls = createViewDisplayControls({gui, driver, host, segments,
    onGeometryChange: () => writes.push(['geometry'])});
  return {gui, driver, host, writes, controls};
}

test('display replay and accepted cap edits update the engine, geometry and worker pool', () => {
  const {gui, driver, host, writes, controls} = fixture();
  gui.ctrl('topCap').setValue(2);
  gui.ctrl('bottomCap').setValue(3);
  gui.ctrl('poleLod').setValue(1.5);
  let caps = [0, 0];
  host.engine = {
    setDisplayCaps: (top, bottom) => { caps = [top, bottom]; return true; },
    getDisplayNorthPhi: () => caps[0] / 100 * Math.PI,
    getDisplaySouthPhi: () => (1 - caps[1] / 100) * Math.PI,
    setPoleLod: (value) => writes.push(['engine-pole', value]),
  };
  const acceptCaps = host.engine.setDisplayCaps;
  const queuedCapsWrites = writes.filter(([operation, top, bottom]) =>
    operation === 'caps' && top === 2 && bottom === 3).length;

  assert.equal(controls.replay(), true);

  assert.equal(writes.filter(([operation, top, bottom]) =>
    operation === 'caps' && top === 2 && bottom === 3).length, queuedCapsWrites + 1);
  assert.deepEqual(caps, [2, 3]);
  assert.equal(controls.replay(), true);
  assert.equal(writes.filter(([operation]) => operation === 'geometry').length, 1);
  assert.equal(driver.DISPLAY_NORTH_PHI, 0.02 * Math.PI);
  assert.equal(driver.DISPLAY_SOUTH_PHI, 0.97 * Math.PI);
  assert.ok(writes.some(([operation, value]) => operation === 'engine-pole' && value === 1.5));
  host.engine.setDisplayCaps = () => false;
  const capsWritesBeforeRejection = writes.filter(([operation]) => operation === 'caps').length;
  assert.throws(() => gui.ctrl('topCap').setValue(4), /Engine rejected display cap settings/);
  assert.equal(writes.filter(([operation]) => operation === 'caps').length, capsWritesBeforeRejection);
  assert.equal(gui.ctrl('topCap').getValue(), 2);
  assert.equal(driver.DISPLAY_NORTH_PHI, 0.02 * Math.PI);
  assert.equal(controls.replay(), false);

  host.engine.setDisplayCaps = acceptCaps;
  const writesBeforeLiveEdit = writes.length;
  gui.ctrl('topCap').setValue(5);
  assert.equal(writes.filter(([operation]) => operation === 'geometry').length, 2);
  assert.deepEqual(writes.slice(writesBeforeLiveEdit).filter(([operation]) => operation === 'caps'),
    [['caps', 5, 3]]);
});

test('pole LOD applies on the next effect frame without advancing a paused simulation', () => {
  for (const paused of [false, true]) {
    const {gui, driver, host, writes, controls} = fixture();
    driver.paused = paused;
    driver.steps = 0;
    driver.invalidated = false;
    host.engine = {setPoleLod: (value) => writes.push(['engine-pole', value])};
    host.adapter = {drawFrame: () => assert.fail('LOD must not render another effect frame')};
    const pole = gui.ctrl('poleLod');

    pole.setValue(1.5);

    assert.equal(pole.label, 'Pole LOD (next frame)');
    if (paused) {
      assert.deepEqual(writes, []);
      controls.applyPending();
    }
    assert.ok(writes.some(([operation, value]) => operation === 'engine-pole' && value === 1.5));
    assert.ok(writes.some(([operation, value]) => operation === 'pole' && value === 1.5));
    assert.equal(driver.steps, 0);
    assert.equal(driver.paused, paused);
    assert.equal(driver.invalidated, true);
  }
});

test('paused fidelity and cap edits queue the latest settings for both engines', () => {
  const {gui, driver, host, writes, controls} = fixture();
  driver.paused = true;
  host.engine = {
    setTemporalSampling: (value) => writes.push(['engine-temporal', value]),
    setDisplayCaps: (top, bottom) => { writes.push(['engine-caps', top, bottom]); return true; },
    getDisplayNorthPhi: () => 0.03 * Math.PI,
    getDisplaySouthPhi: () => 0.98 * Math.PI,
  };
  host.adapter = {drawFrame: () => assert.fail('paused edits must not draw')};
  const fidelity = gui.ctrl('povFidelity');

  fidelity.setValue(true);
  fidelity.setValue(false);
  fidelity.setValue(true);
  gui.ctrl('topCap').setValue(2);
  gui.ctrl('topCap').setValue(3);
  gui.ctrl('bottomCap').setValue(2);
  assert.deepEqual(writes, []);

  controls.applyPending();
  controls.applyPending();
  assert.deepEqual(writes, [
    ['engine-temporal', true], ['temporal', true],
    ['engine-caps', 3, 2], ['geometry'], ['invalidate'], ['caps', 3, 2], ['refresh'],
  ]);
  assert.equal(driver.DISPLAY_NORTH_PHI, 0.03 * Math.PI);
  assert.equal(driver.DISPLAY_SOUTH_PHI, 0.98 * Math.PI);
  assert.equal(driver.reset, 'next');
});

test('column defaults preserve a hydrated choice until a live edit takes precedence', () => {
  const {gui, driver, host, controls} = fixture({hydratedView: {noBlackColumns: true}});
  assert.equal(controls.columnDefaultsReady(), false);
  driver.noBlackColumns = false;
  host.engine = {};
  controls.finishColumnDefaults();
  assert.equal(driver.noBlackColumns, true);
  assert.equal(controls.columnDefaultsReady(), true);

  const column = gui.ctrl('noBlackColumns');
  column.setValue(false);
  controls.finishColumnDefaults();
  assert.equal(driver.noBlackColumns, false);
});

test('POV fidelity warns about flicker before activation and describes the checkbox', () => {
  const {gui} = fixture();
  const checkbox = gui.ctrl('povFidelity').$input;
  const id = checkbox.getAttribute('aria-describedby');
  assert.ok(id);
  const warning = gui.domElement.querySelector(`#${id}`);
  assert.equal(warning.hidden, false);
  assert.match(warning.textContent, /flickers 16 times a second.*photosensitive epilepsy/);
});

test('reduced motion blocks shared POV fidelity settings but permits manual activation', () => {
  const {gui, driver, writes} = fixture({hydratedView: {povFidelity: true}, reducedMotion: true});
  assert.equal(driver.povFidelity, false);
  assert.equal(gui.ctrl('povResponseScale').disabled, true);
  assert.deepEqual(writes, []);
  gui.ctrl('povFidelity').setValue(true);
  assert.equal(driver.povFidelity, true);
  assert.deepEqual(writes, [['temporal', true]]);
});

test('toggling POV fidelity updates the driver and requests a repaint', () => {
  const { gui, driver } = fixture();
  const control = gui.ctrl('povFidelity');
  driver.invalidated = false;
  control.setValue(true);
  assert.equal(driver.povFidelity, true);
  assert.equal(driver.invalidated, true);
});

test('response timescale is a persistent view control', () => {
  const { gui, driver } = fixture();
  const control = gui.ctrl('povResponseScale');
  assert.deepEqual(control.args.slice(0, 2), [PovSweep.MIN_RESPONSE_SCALE, PovSweep.MAX_RESPONSE_SCALE]);
  assert.equal(control.session, undefined);
  assert.ok(gui.collectUrlKeys().includes('view.povResponseScale'));
  driver.invalidated = false;
  control.setValue(2);
  assert.equal(driver.povResponseScale, 2);
  assert.equal(driver.invalidated, true);
});

test('hydrated fidelity controls retain their response timescale', () => {
  for (const povFidelity of [false, true]) {
    const {gui} = fixture({hydratedView: {povFidelity, povResponseScale: 1.3}});
    const response = gui.ctrl('povResponseScale');
    assert.equal(response.disabled, !povFidelity);
    assert.equal(response.getValue(), 1.3);
  }
});

test('response availability follows fidelity without resetting its value', () => {
  const { gui } = fixture();
  const response = gui.ctrl('povResponseScale');
  const arms = gui.ctrl('showSweepBoundary');
  assert.equal(arms.disabled, true);
  assert.equal(response.disabled, true);
  gui.ctrl('povFidelity').setValue(true);
  assert.equal(arms.disabled, false);
  assert.equal(response.disabled, false);
  response.setValue(1.5);
  gui.ctrl('povFidelity').setValue(false);
  assert.equal(arms.disabled, true);
  assert.equal(response.disabled, true);
  assert.equal(response.getValue(), 1.5);
  gui.ctrl('povFidelity').setValue(true);
  assert.equal(response.disabled, false);
  assert.equal(response.getValue(), 1.5);
});

test('the sweep boundary persists as a view control and requests a repaint', () => {
  const { gui, driver } = fixture();
  const control = gui.ctrl('showSweepBoundary');
  assert.equal(control.label, 'Show arm positions');
  assert.equal(control.session, undefined);
  assert.ok(gui.collectUrlKeys().includes('view.showSweepBoundary'));
  driver.invalidated = false;
  control.setValue(true);
  assert.equal(driver.showSweepBoundary, true);
  assert.equal(driver.invalidated, true);
});
