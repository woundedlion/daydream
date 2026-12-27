import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stageControlLabel, stageGrouping } from '../src/effects/shader_stages.js';
import { kaleidoscopeSmoothParams, kaleidoscopeMeltParams } from './helpers/effect_gui_harness.js';

test('stageGrouping uses registered titles and pipeline order', () => {
  const params = kaleidoscopeMeltParams();
  const grouping = stageGrouping(params);
  assert.deepEqual(grouping.order, ['Camera', 'Surface Noise', 'Projection Frame', 'Projection', 'Function', 'Colorize']);
  assert.equal(grouping.titles.get('Surface Noise'), 'Curl');
  assert.equal(grouping.titles.get('Function'), 'Tessellation');
  assert.equal(grouping.assignments.size, params.length);
  const other = stageGrouping(kaleidoscopeSmoothParams());
  assert.equal(other.titles.get('Planar Warp 2'), 'Mirror + Affine');
});

test('stageGrouping assigns unfamiliar labels from engine metadata', () => {
  const grouping = stageGrouping([
    {name: 'Vapor Ridges', group: {name: 'Function', title: 'Cloud Shape', order: 7}},
    {name: 'View Jitter', group: {name: 'Camera', title: 'Camera', order: 0}},
    {name: 'Unassigned'},
  ]);
  assert.deepEqual(grouping.order, ['Camera', 'Function']);
  assert.deepEqual([...grouping.assignments], [['Vapor Ridges', 'Function'], ['View Jitter', 'Camera']]);
  assert.deepEqual([...grouping.titles], [['Camera', 'Camera'], ['Function', 'Cloud Shape']]);
});

test('stageGrouping does not infer a group from a familiar label', () => {
  assert.equal(stageGrouping([{name: 'Camera Wander'}, {name: 'Palette Chroma'}, {name: 'Mapping Frequency'}]), null);
  assert.equal(stageGrouping([]), null);
});

test('a shared planar warp stage identifies the affine speed separately', () => {
  assert.equal(stageControlLabel('Planar Warp 2', 'Planar Warp 2 Speed'), 'Speed');
  assert.equal(stageControlLabel('Planar Warp 2', 'Planar Warp Speed'), 'Affine Speed');
  assert.equal(stageControlLabel('Function', 'Planar Warp Speed'), 'Planar Warp Speed');
});

test('stage labels present raw field ids without merging resource names', () => {
  assert.equal(stageControlLabel('Function', 'weight-mode'), 'Weight Mode');
  assert.equal(stageControlLabel('Colorize', 'modulation.pattern-scale'), 'Modulation Pattern Scale');
  assert.equal(stageControlLabel('Colorize', 'modulate.pattern-scale'), 'Modulate Pattern Scale');
  assert.equal(stageControlLabel('Camera', 'Camera Wander'), 'Wander');
});
