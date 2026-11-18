import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FILE_LIMIT, findImports, findMemoryFiles, loadMemory, memoryPrompt, memorySummary } from '../lib/memory.js';

async function put(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

// The temp folder may sit under the real home folder, whose own CLAUDE.md files the upward
// walk would also find, so each test keeps only the files inside its own folder.
const inside = (root, files) => files.filter((f) => f.path.startsWith(root));

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-memory-'));
  const home = path.join(root, 'home');
  const repo = path.join(root, 'work', 'repo');
  const sub = path.join(repo, 'packages', 'app');
  await mkdir(sub, { recursive: true });
  return { root, home, repo, sub };
}

test('finds user, parent, project and local files, outermost first', async () => {
  const { root, home, repo, sub } = await setup();
  try {
    await put(path.join(home, '.claude', 'CLAUDE.md'), 'user rules');
    await put(path.join(root, 'work', 'CLAUDE.md'), 'parent rules');
    await put(path.join(repo, 'CLAUDE.md'), 'repo rules');
    await put(path.join(repo, '.claude', 'CLAUDE.md'), 'repo dot rules');
    await put(path.join(sub, 'CLAUDE.local.md'), 'my rules');
    await put(path.join(sub, 'claude.txt'), 'not memory');
    const files = inside(root, await findMemoryFiles({ home, folder: sub }));
    assert.deepEqual(files.map((f) => [path.relative(root, f.path), f.scope]), [
      [path.join('home', '.claude', 'CLAUDE.md'), 'user'],
      [path.join('work', 'CLAUDE.md'), 'project'],
      [path.join('work', 'repo', 'CLAUDE.md'), 'project'],
      [path.join('work', 'repo', '.claude', 'CLAUDE.md'), 'project'],
      [path.join('work', 'repo', 'packages', 'app', 'CLAUDE.local.md'), 'local'],
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('no folder means only the user file, and nothing at all is fine', async () => {
  const { root, home } = await setup();
  try {
    assert.deepEqual(inside(root, await findMemoryFiles({ home, folder: null })), []);
    await put(path.join(home, '.claude', 'CLAUDE.md'), 'user rules');
    assert.equal(inside(root, await findMemoryFiles({ home, folder: null })).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the user file is not read twice when the folder is the home folder', async () => {
  const { root, home } = await setup();
  try {
    await put(path.join(home, '.claude', 'CLAUDE.md'), 'user rules');
    const files = inside(root, await findMemoryFiles({ home, folder: home }));
    assert.equal(files.length, 1);
    assert.equal(files[0].scope, 'user');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('finds @imports but not emails or code', () => {
  const text = 'See @docs/style.md and @~/.claude/extra.md.\nMail me at a@b.com.\n`@not/this.md`\n```\n@nor/this.md\n```\n(@./near.md)';
  assert.deepEqual(findImports(text), ['docs/style.md', '~/.claude/extra.md', './near.md']);
});

test('reads imports relative to the importing file, once each, without loops', async () => {
  const { root, home, repo } = await setup();
  try {
    await put(path.join(repo, 'CLAUDE.md'), 'Main. See @docs/a.md');
    await put(path.join(repo, 'docs', 'a.md'), 'A. See @b.md and @../CLAUDE.md');
    await put(path.join(repo, 'docs', 'b.md'), 'B. Back to @a.md');
    await put(path.join(home, 'extra.md'), 'Extra');
    await put(path.join(home, '.claude', 'CLAUDE.md'), 'User. @~/extra.md @missing.md');
    const loaded = inside(root, await loadMemory({ home, folder: repo }));
    assert.deepEqual(loaded.map((f) => f.text.split('.')[0]), ['User', 'Extra', 'Main', 'A', 'B']);
    assert.equal(loaded[1].importedBy, path.join(home, '.claude', 'CLAUDE.md'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('cuts long files and says so', async () => {
  const { root, home, repo } = await setup();
  try {
    await put(path.join(repo, 'CLAUDE.md'), 'x'.repeat(FILE_LIMIT + 50));
    const [file] = inside(root, await loadMemory({ home, folder: repo }));
    assert.equal(file.truncated, true);
    assert.equal(file.text.length, FILE_LIMIT);
    assert.equal(file.size, FILE_LIMIT + 50);
    assert.match(memoryPrompt([file]), /cut off/);
    assert.equal('text' in memorySummary([file])[0], false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the prompt carries each file with its path, and empty files add nothing', () => {
  assert.equal(memoryPrompt([]), '');
  assert.equal(memoryPrompt([{ path: 'C:\\a\\CLAUDE.md', scope: 'project', text: '  \n' }]), '');
  const prompt = memoryPrompt([{ path: 'C:\\a\\CLAUDE.md', scope: 'project', text: 'Use tabs.' }]);
  assert.match(prompt, /Contents of C:\\a\\CLAUDE\.md \(project instructions\):\n\nUse tabs\./);
  assert.match(prompt, /override your default behaviour/);
});
