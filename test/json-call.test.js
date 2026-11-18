// A tool call written as bare JSON at the end of a reply runs instead of ending the turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonToolCall } from '../lib/markers.js';

test('a bare JSON call at the end is read, with the text before it kept', () => {
  const r = jsonToolCall(`I'll start by checking the connected folder.      {"name": "mcp__browser__browser_click", "args": {"ref": "e1-18"}}`);
  assert.equal(r.before, "I'll start by checking the connected folder.");
  assert.deepEqual(JSON.parse(r.raw), { name: 'mcp__browser__browser_click', args: { ref: 'e1-18' } });
});

test('a call in a code fence at the end is read', () => {
  const r = jsonToolCall('Listing it now.\n```json\n{"name": "list_dir", "args": {"path": "."}}\n```');
  assert.equal(r.before, 'Listing it now.');
  assert.equal(JSON.parse(r.raw).name, 'list_dir');
});

test('JSON that is not at the end, or not a call, is left alone', () => {
  assert.equal(jsonToolCall('Send {"name": "x", "args": {}} like this, then wait.'), null);
  assert.equal(jsonToolCall('The result was {"score": 3}'), null);
  assert.equal(jsonToolCall('Plain answer with no JSON.'), null);
  assert.equal(jsonToolCall('{"name": "has space", "args": {}}'), null);
  assert.equal(jsonToolCall('{"name": "list_dir", "args": [1]}'), null);
});
