import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { countChanges, diffLines, fileChanges, hunks } from '../public/diff.js';
import { snapshot } from '../lib/tools.js';

const show = (ops) => ops.map((o) => `${{ same: ' ', add: '+', del: '-' }[o.type]}${o.text}`).join('\n');

test('a changed line shows as removed then added, with line numbers', () => {
  const ops = diffLines('a\nb\nc\n', 'a\nB\nc\n');
  assert.equal(show(ops), ' a\n-b\n+B\n c');
  assert.deepEqual(ops.map((o) => [o.a, o.b]), [[1, 1], [2, null], [null, 2], [3, 3]]);
  assert.deepEqual(countChanges(ops), { added: 1, removed: 1 });
});

test('a new file is all additions, and a deleted one all removals', () => {
  assert.equal(show(diffLines(null, 'x\ny')), '+x\n+y');
  assert.equal(show(diffLines('x', '')), '-x');
});

test('inserted lines line up with what is around them', () => {
  assert.equal(show(diffLines('1\n2\n3\n4', '1\n2\nnew\n3\n4')), ' 1\n 2\n+new\n 3\n 4');
  assert.equal(show(diffLines('keep\ndrop\nkeep2', 'keep\nkeep2')), ' keep\n-drop\n keep2');
});

test('Windows line endings do not count as changes', () => {
  assert.deepEqual(countChanges(diffLines('a\r\nb\r\n', 'a\nb\n')), { added: 0, removed: 0 });
});

test('hunks keep a few lines of context and drop the rest', () => {
  const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
  const after = before.replace('line 5', 'five').replace('line 25', 'twenty-five');
  const groups = hunks(diffLines(before, after), 2);
  assert.equal(groups.length, 2);
  assert.equal(groups[0][0].text, 'line 3');
  assert.equal(groups[0].at(-1).text, 'line 7');
});

test('a huge rewrite falls back to removed-then-added instead of freezing', () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n');
  const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
  const started = Date.now();
  const ops = diffLines(a, b);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(countChanges(ops), { added: 3000, removed: 3000 });
});

test('several edits to one file show as one change, from first to last', () => {
  const tool = (change, status = 'ok') => ({ t: 'tool', status, change });
  const files = fileChanges([
    tool({ path: 'a.txt', before: 'one', after: 'two' }),
    { t: 'text', text: 'hi' },
    tool({ path: 'b.txt', before: null, after: 'new' }),
    tool({ path: 'a.txt', before: 'two', after: 'three' }),
    tool({ path: 'a.txt', before: 'three', after: 'four' }, 'error'),
  ]);
  assert.deepEqual(files.map((f) => [f.path, f.before, f.after, f.edits]), [['a.txt', 'one', 'three', 2], ['b.txt', null, 'new', 1]]);
});

test('snapshots read text files and skip what should not be stored', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'canto-snap-')));
  try {
    await writeFile(path.join(dir, 'a.txt'), 'hello');
    await writeFile(path.join(dir, 'bin.dat'), Buffer.from([1, 0, 2]));
    await writeFile(path.join(dir, 'big.txt'), 'x'.repeat(250_000));
    assert.deepEqual(await snapshot(dir, 'a.txt'), { path: 'a.txt', text: 'hello' });
    assert.deepEqual(await snapshot(dir, 'missing.txt'), { path: 'missing.txt', text: null });
    assert.equal((await snapshot(dir, 'bin.dat')).skipped, 'not a text file');
    assert.equal((await snapshot(dir, 'big.txt')).skipped, 'too large to show');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
