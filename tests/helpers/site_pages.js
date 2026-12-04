import assert from 'node:assert/strict';

export { manifestEntries, servedPages } from '../../scripts/site-pages.mjs';

/** @param {string} html @param {Iterable<string>} ids @param {string} [label] */
export function assertIdsInMarkup(html, ids, label) {
  for (const id of ids) {
    const attribute = new RegExp(`\\sid\\s*=\\s*(["'])${RegExp.escape(id)}\\1`);
    assert.match(html, attribute, label ? `${label}: ${id}` : id);
  }
}
