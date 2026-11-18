import test from 'node:test';
import assert from 'node:assert/strict';
import { toModelMessages, cutCount, OLD_RESULT_LIMIT } from '../lib/markers.js';
import { TOOL_DOCS } from '../lib/tools.js';

test('cutCount moves only every 8 steps and keeps the newest 8 whole', () => {
  const expected = { 0: 0, 8: 0, 9: 0, 15: 0, 16: 8, 23: 8, 24: 16, 31: 16, 32: 24 };
  for (const [n, cut] of Object.entries(expected)) assert.equal(cutCount(Number(n)), cut, `N=${n}`);
  for (let n = 0; n < 100; n++) {
    assert.ok(n - cutCount(n) >= Math.min(n, 8), `newest 8 whole at N=${n}`);
    assert.equal(cutCount(n) % 8, 0);
  }
});

const BIG = 'x'.repeat(OLD_RESULT_LIMIT + 3000);
const tool = (i, name = 'read_file') => ({ t: 'tool', name, args: { path: `f${i}` }, status: 'ok', result: `${i}:${BIG}` });
// A request, then one assistant message that holds `n` tool steps.
const chatWith = (n, { job = [] } = {}) => [
  { role: 'user', parts: [{ t: 'text', text: 'do the whole job' }] },
  { role: 'assistant', parts: Array.from({ length: n }, (_, i) => tool(i, job.includes(i) ? 'job' : 'read_file')) },
];
const results = (messages) => messages.filter((m) => m.role === 'user' && m.text.startsWith('<tool_result')).map((m) => m.text);
const isCut = (text) => text.includes('were left out to save tokens');

test('20 tool steps: the oldest 8 are cut, the newest 12 stay whole', () => {
  const r = results(toModelMessages(chatWith(20), new Map(), { trimWithin: true }));
  assert.equal(r.length, 20);
  assert.deepEqual(r.map(isCut), Array.from({ length: 20 }, (_, i) => i < 8));
});

test('24 tool steps: the oldest 16 are cut; at 15 nothing is cut', () => {
  assert.equal(results(toModelMessages(chatWith(24), new Map(), { trimWithin: true })).filter(isCut).length, 16);
  assert.equal(results(toModelMessages(chatWith(15), new Map(), { trimWithin: true })).filter(isCut).length, 0);
});

test('the sent text of an old result stays the same while the block does not move', () => {
  const a = results(toModelMessages(chatWith(17), new Map(), { trimWithin: true }));
  const b = results(toModelMessages(chatWith(23), new Map(), { trimWithin: true }));
  assert.deepEqual(a.slice(0, 8), b.slice(0, 8)); // the same 8 cut results, byte for byte
});

test('off by default: nothing is cut without trimWithin', () => {
  assert.equal(results(toModelMessages(chatWith(30))).filter(isCut).length, 0);
});

test('the job tool results are never cut', () => {
  const r = results(toModelMessages(chatWith(20, { job: [0, 1] }), new Map(), { trimWithin: true }));
  assert.equal(isCut(r[0]), false);
  assert.equal(isCut(r[1]), false);
  assert.equal(isCut(r[2]), true);
});

test('only the current request counts: steps before it are not counted again', () => {
  const chat = [
    { role: 'user', parts: [{ t: 'text', text: 'first' }] },
    { role: 'assistant', parts: Array.from({ length: 10 }, (_, i) => tool(i)) },
    { role: 'user', parts: [{ t: 'text', text: 'second request' }] },
    { role: 'assistant', parts: Array.from({ length: 5 }, (_, i) => tool(i)) },
  ];
  const r = results(toModelMessages(chat, new Map(), { trimWithin: true }));
  assert.equal(r.length, 15);
  assert.equal(r.filter(isCut).length, 0); // only 5 steps since the second request
});

test('steps across a "continue" count from the request it continues', () => {
  const chat = [
    { role: 'user', parts: [{ t: 'text', text: 'build it' }] },
    { role: 'assistant', parts: Array.from({ length: 10 }, (_, i) => tool(i)) },
    { role: 'user', parts: [{ t: 'text', text: 'continue' }] },
    { role: 'assistant', parts: Array.from({ length: 6 }, (_, i) => tool(i + 10)) },
  ];
  const r = results(toModelMessages(chat, new Map(), { trimWithin: true }));
  assert.equal(r.filter(isCut).length, 8); // 16 steps since the request: the oldest 8
});

test('TOOL_DOCS asks for a job note before moving on', () => {
  assert.match(TOOL_DOCS, /After reading a file, write its key points with job note before moving on; old results are shortened after 8 steps\./);
});
