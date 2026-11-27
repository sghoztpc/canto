import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SPILL_MIN, dropSpills, pruneSpill, readsSpill, removeSpills, spillDirOf, spillNote, spillResult } from '../lib/spill.js';

test('readsSpill spots a read of a saved copy', () => {
  const dir = path.resolve('/data/jobs', CHAT, 'spill');
  assert.equal(readsSpill(dir, { path: path.join(dir, 'p1.txt') }), true);
  assert.equal(readsSpill(dir, { path: path.resolve('/data/jobs/other.txt') }), false);
  assert.equal(readsSpill(dir, { path: 'notes.md' }), false);
  assert.equal(readsSpill(null, { path: path.join(dir, 'p1.txt') }), false);
});
import { toModelMessages, trimOldResult } from '../lib/markers.js';
import { shortenResult } from '../lib/contextsize.js';

const CHAT = '12345678-1234-1234-1234-123456789abc';
const tmp = () => mkdtemp(path.join(os.tmpdir(), 'canto-spill-'));

test('spillDirOf only takes a real chat id', () => {
  assert.equal(spillDirOf('/data/jobs', CHAT), path.join('/data/jobs', CHAT, 'spill'));
  assert.equal(spillDirOf('/data/jobs', '../etc'), null);
  assert.equal(spillDirOf('/data/jobs', undefined), null);
});

test('a long result is saved whole and the part learns the path', async () => {
  const dir = await tmp();
  try {
    const part = { id: 'p1', result: 'a'.repeat(SPILL_MIN + 500) };
    const file = await spillResult(dir, part);
    assert.equal(part.spill, file);
    assert.equal(await readFile(file, 'utf8'), part.result);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('short results, bad ids and no folder are not saved', async () => {
  const dir = await tmp();
  try {
    assert.equal(await spillResult(dir, { id: 'p1', result: 'short' }), null);
    assert.equal(await spillResult(dir, { id: '../x', result: 'a'.repeat(SPILL_MIN + 1) }), null);
    assert.equal(await spillResult(null, { id: 'p1', result: 'a'.repeat(SPILL_MIN + 1) }), null);
    assert.deepEqual(await readdir(dir), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a call that always asks (a secret file) is never saved', async () => {
  const dir = await tmp();
  try {
    assert.equal(await spillResult(dir, { id: 'p1', noSpill: true, result: 'a'.repeat(SPILL_MIN + 1) }), null);
    assert.deepEqual(await readdir(dir), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('removeSpills deletes only copies inside the folder; dropSpills clears fork paths', async () => {
  const dir = await tmp();
  const outside = await tmp();
  try {
    const inside = path.join(dir, 'p1.txt');
    const other = path.join(outside, 'keep.txt');
    await writeFile(inside, 'x');
    await writeFile(other, 'y');
    const removed = [{ role: 'assistant', parts: [{ t: 'tool', spill: inside }, { t: 'tool', spill: other }, { t: 'text', text: 'hi' }] }];
    assert.equal(await removeSpills(dir, removed), 1);
    assert.deepEqual(await readdir(dir), []);
    assert.deepEqual(await readdir(outside), ['keep.txt']);
    assert.equal(await removeSpills(null, removed), 0);
    dropSpills(removed);
    assert.equal(removed[0].parts[0].spill, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('pruneSpill keeps only the newest files', async () => {
  const dir = await tmp();
  try {
    for (let i = 0; i < 5; i++) {
      const f = path.join(dir, `p${i}.txt`);
      await writeFile(f, 'x');
      await utimes(f, 1000 + i, 1000 + i);
    }
    assert.equal(await pruneSpill(dir, 2), 3);
    assert.deepEqual((await readdir(dir)).sort(), ['p3.txt', 'p4.txt']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('an old cut result points to the saved copy instead of "run again"', () => {
  const long = 'b'.repeat(5000);
  assert.match(trimOldResult(long), /Run the tool again/);
  assert.match(trimOldResult(long, true), /saved copy/);
  const messages = [
    { role: 'user', parts: [{ t: 'text', text: 'look' }] },
    { role: 'assistant', parts: [{ t: 'tool', name: 'run_command', args: {}, status: 'ok', result: long, spill: 'C:\\data\\p1.txt' }] },
    { role: 'user', parts: [{ t: 'text', text: 'next question' }] },
  ];
  const out = toModelMessages(messages, new Map(), { trimOld: true });
  const result = out.find((m) => m.text.includes('<tool_result')).text;
  assert.match(result, /saved="C:\\data\\p1\.txt"/);
  assert.ok(result.includes(spillNote('C:\\data\\p1.txt')));
});

test('an uncut result gets no note', () => {
  const messages = [
    { role: 'user', parts: [{ t: 'text', text: 'look' }] },
    { role: 'assistant', parts: [{ t: 'tool', name: 'run_command', args: {}, status: 'ok', result: 'c'.repeat(3000), spill: 'C:\\data\\p2.txt' }] },
  ];
  const result = toModelMessages(messages, new Map()).find((m) => m.text.includes('<tool_result')).text;
  assert.ok(!result.includes('[Canto: the full output'));
});

test('fitMessages shortening names the saved file', () => {
  const text = `<tool_result name="x" status="ok" saved="C:\\data\\p3.txt">\n${'d'.repeat(4000)}\n</tool_result>`;
  const short = shortenResult(text, 600);
  assert.match(short, /saved at "C:\\\\data\\\\p3\.txt"/);
  assert.ok(short.endsWith('</tool_result>'));
  assert.match(shortenResult(`<tool_result name="x" status="ok">\n${'d'.repeat(4000)}\n</tool_result>`, 600), /context\. \.\.\.\]/);
});
