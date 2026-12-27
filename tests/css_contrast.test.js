import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AA_CONTRAST, channels, color, contrast, contrastScopes, fill, rules } from './helpers/css_contrast.js';

test('CSS readers ignore comments and honor later declarations', () => {
  const css = '/* .comment-only {} */ .real { color: #111111; } .real { color: #222222; }';
  assert.equal(color(css, '.real', 'color'), '#222222');
  assert.equal(fill('.x { background-color: #111111 } .x { background: #222222 }', '.x'), '#222222');
  assert.equal(fill('.x { background: #111111 } .x { background-color: #222222 }', '.x'), '#222222');
  assert.equal(color('.x { --ink: #111111; color: var(--ink) } .x { --ink: #222222 }',
    '.x', 'color'), '#222222');
  assert.deepEqual(channels('rgb(20 20 20 / 0.95)'), [20, 20, 20, 0.95]);
  assert.deepEqual(channels('#48f'), [68, 136, 255, 1]);
  assert.deepEqual(channels('color-mix(in srgb, #0f172a 92%, transparent)'), [15, 23, 42, 0.92]);
  assert.deepEqual(channels('color-mix(in srgb, #000000 25%, #ffffff)'), [191.25, 191.25, 191.25, 1]);
  assert.deepEqual(channels('color-mix(in srgb, #ffffff 0%, transparent)'), [0, 0, 0, 0]);
  assert.deepEqual(rules('@media (width > 1px) { .nested { color: #123456; } }'),
    [['.nested', ' color: #123456; ', ['@media (width > 1px)']]]);
});

test('CSS contrast measures base and conditional colours separately', () => {
  const narrow = '@media (width <= 900px)';
  const reduced = '@media (prefers-reduced-motion: reduce)';
  const css = `
    :root { --ink: #bbb; }
    .text { color: var(--ink); }
    .panel { background: #fff; }
    ${narrow} {
      :root { --ink: #111; }
      ${reduced} { .panel { background: #222; } }
    }
  `;
  const scopes = [...contrastScopes(css, ['.text', '.panel'])];
  assert.deepEqual(scopes, [[], [narrow], [narrow, reduced]]);
  assert.ok(contrast(css, '.text', '.panel') < AA_CONTRAST);
  assert.ok(contrast(css, '.text', '.panel', [narrow]) >= AA_CONTRAST);
  assert.ok(contrast(css, '.text', '.panel', [narrow, reduced]) < AA_CONTRAST);
});

test('CSS contrast includes grouped conditional fills and keeps nested commas intact', () => {
  const narrow = '@media (width <= 900px)';
  const group = ':is(.one, .nested, .two), .panel, [data-test="x], .other, y"]';
  const css = `
    .text { color: #fff; }
    .panel { background: #111; }
    ${narrow} { ${group} { background: #eee; } }
  `;
  assert.deepEqual([...contrastScopes(css, ['.text', '.panel'])], [[], [narrow]]);
  assert.ok(contrast(css, '.text', '.panel') >= AA_CONTRAST);
  assert.ok(contrast(css, '.text', '.panel', [narrow]) < AA_CONTRAST);
  assert.equal(fill(css, group, [narrow]), '#eee');
  assert.deepEqual([...contrastScopes(css, ['.nested', '.other'])], [[]]);
});
