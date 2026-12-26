import assert from 'node:assert/strict';

export { manifestEntries, servedPages } from '../../scripts/site-pages.mjs';

/** @param {string} html @param {Iterable<string>} ids @param {string} [label] */
export function assertIdsInMarkup(html, ids, label) {
  for (const id of ids) {
    const attribute = new RegExp(`\\sid\\s*=\\s*(["'])${RegExp.escape(id)}\\1`);
    assert.match(html, attribute, label ? `${label}: ${id}` : id);
  }
}

/** @param {string} html @returns {string} Generated import-map body. */
export function importMapText(html) {
  const match = html.match(/<script type="importmap">([^<]+)<\/script>/);
  assert.ok(match, 'expected a generated import-map script');
  return match[1];
}
