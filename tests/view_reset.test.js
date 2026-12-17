import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createViewReset} from '../src/renderer/driver_input.js';
import {fakeElement} from './helpers/fake_dom.js';

function resetHarness(reducedMotion = false) {
  const button = fakeElement('button'), canvas = fakeElement('canvas');
  const controls = Object.assign(fakeElement('div'), {target: new THREE.Vector3(1, 2, 3), update() {}});
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(10, 20, 30);
  let next = 1, paints = 0, clock = 0;
  const pending = new Map();
  const reset = createViewReset({doc: {getElementById: () => button}, canvas, controls, camera,
    win: {performance: {now: () => clock}, matchMedia: () => ({matches: reducedMotion}),
      requestAnimationFrame(fn) { const id = next++; pending.set(id, fn); return id; },
      cancelAnimationFrame(id) { pending.delete(id); }},
    invalidate() { paints++; }, durationMs: 250});
  const advance = (time) => {
    assert.equal(pending.size, 1);
    const [id, animate] = pending.entries().next().value;
    pending.delete(id);
    clock = time;
    animate(clock);
  };
  return {button, canvas, controls, camera, pending, reset, advance, paints: () => paints};
}

test('view reset disposal cancels animation and removes every input listener', () => {
  const {button, canvas, controls, pending, reset, paints} = resetHarness();
  button.dispatch('click');
  assert.equal(paints(), 1);
  assert.equal(pending.size, 1);
  controls.dispatch('start');
  assert.equal(pending.size, 0);
  canvas.dispatch('dblclick');
  assert.equal(pending.size, 1);
  canvas.dispatch('keydown');
  assert.equal(pending.size, 0);
  reset.reset();
  assert.equal(pending.size, 1);
  reset.dispose();
  assert.equal(pending.size, 0);
  assert.deepEqual(button.listeners, []);
  assert.deepEqual(canvas.listeners, []);
  assert.deepEqual(controls.listeners, []);
  const before = paints();
  button.dispatch('click');
  canvas.dispatch('dblclick');
  assert.equal(paints(), before);
});

const front = new THREE.Vector3(0, 0, 1);

test('reduced-motion view reset immediately recenters the orbit at the same radius', () => {
  const {button, controls, camera, pending} = resetHarness(true);
  const radius = camera.position.distanceTo(controls.target);
  button.dispatch('click');
  assert.equal(controls.target.length(), 0);
  assert.ok(camera.position.distanceTo(front.clone().multiplyScalar(radius)) < 1e-12);
  assert.equal(pending.size, 0);
});

test('animated view reset preserves a mid-animation resize refit', () => {
  const {button, controls, camera, advance} = resetHarness();
  button.dispatch('click');
  advance(100);
  const radius = 50;
  camera.position.sub(controls.target).setLength(radius).add(controls.target);
  advance(150);
  assert.ok(Math.abs(camera.position.distanceTo(controls.target) - radius) < 1e-12);
  advance(250);
  assert.ok(camera.position.distanceTo(front.clone().multiplyScalar(radius)) < 1e-12);
});

test('animated view reset approaches the front at the original orbit radius', () => {
  const {button, controls, camera, pending, advance} = resetHarness();
  const offset = () => camera.position.clone().sub(controls.target);
  const radius = offset().length();
  let angle = offset().angleTo(front);
  button.dispatch('click');
  for (const time of [50, 100, 150, 200, 250]) {
    advance(time);
    const current = offset();
    assert.ok(Math.abs(current.length() - radius) < 1e-12);
    const nextAngle = current.angleTo(front);
    assert.ok(nextAngle < angle, `view must approach the front at ${time} ms`);
    angle = nextAngle;
  }
  assert.equal(controls.target.length(), 0);
  assert.ok(camera.position.distanceTo(front.clone().multiplyScalar(radius)) < 1e-12);
  assert.equal(pending.size, 0);
});
