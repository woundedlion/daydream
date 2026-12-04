import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeElement } from './helpers/fake_dom.js';
import { describeBy } from '../src/shared/aria_description.js';

test('repeated description updates preserve one reference', () => {
  const widget = fakeElement('button');
  widget.setAttribute('aria-describedby', 'other');
  describeBy(widget, 'note');
  describeBy(widget, 'note');
  assert.equal(widget.getAttribute('aria-describedby'), 'other note');
  describeBy(widget, 'note', false);
  assert.equal(widget.getAttribute('aria-describedby'), 'other');
});
