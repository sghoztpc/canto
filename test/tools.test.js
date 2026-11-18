import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execute, prepareCall, resolveInside, validateWorkspace, ToolError } from '../lib/tools.js';

let base, ws, outside;
const signal = new AbortController().signal;
const run = (name, args) => execute(ws, name, args, signal);

before(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tp-test-')));
  ws = path.join(base, 'ws');
  outside = path.join(base, 'outside');
  await mkdir(path.join(ws, 'src'), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(outside, 'secret.txt'), 'outside');
  await writeFile(path.join(ws, 'src', 'a.txt'), 'one\ntwo\ntwo\nthree\n');
  await writeFile(path.join(ws, '.env'), 'API_KEY=hunter2\n');
});
after(() => rm(base, { recursive: true, force: true }));

test('paths inside the folder resolve', async () => {
  assert.equal((await resolveInside(ws, 'src/a.txt')).relative, path.join('src', 'a.txt'));
  assert.equal((await resolveInside(ws, 'new/deep/file.txt')).relative, path.join('new', 'deep', 'file.txt'));
  assert.equal((await resolveInside(ws, '.')).relative, '.');
});

test('paths outside the folder are refused', async () => {
  for (const p of ['..', '../outside/secret.txt', 'src/../../outside/secret.txt', path.join(outside, 'secret.txt'), '../ws-sibling/x']) {
    await assert.rejects(resolveInside(ws, p), ToolError, p);
  }
});

test('symlinks cannot lead outside', async (t) => {
  try {
    await symlink(outside, path.join(ws, 'link'), 'junction');
  } catch {
    return t.skip('this machine cannot create links');
  }
  await assert.rejects(resolveInside(ws, 'link/secret.txt'), ToolError);
  await assert.rejects(resolveInside(ws, 'link/new.txt'), ToolError);
  await rm(path.join(ws, 'link'), { recursive: true, force: true });
});

test('workspace validation', async () => {
  assert.equal(await validateWorkspace(ws), ws);
  await assert.rejects(validateWorkspace('relative/path'), ToolError);
  await assert.rejects(validateWorkspace(path.parse(ws).root), ToolError);
  await assert.rejects(validateWorkspace(path.join(ws, 'missing')), ToolError);
  await assert.rejects(validateWorkspace(path.join(ws, 'src', 'a.txt')), ToolError);
});

test('approval rules', async () => {
  const ask = async (name, args) => (await prepareCall(ws, name, args));
  assert.equal((await ask('read_file', { path: 'src/a.txt' })).approval, false);
  assert.equal((await ask('list_dir', {})).approval, false);
  assert.equal((await ask('search_files', { query: 'x' })).approval, false);
  assert.equal((await ask('write_file', { path: 'n.txt', content: '' })).approval, true);
  assert.equal((await ask('edit_file', { path: 'src/a.txt', old: 'one', new: 'uno' })).approval, true);
  const command = await ask('run_command', { command: 'echo hi' });
  assert.deepEqual([command.approval, command.alwaysAsk], [true, true]);
  // Sensitive files always ask, even when edits are auto-approved.
  const env = await ask('read_file', { path: '.env' });
  assert.deepEqual([env.approval, env.alwaysAsk], [true, true]);
  assert.equal((await ask('write_file', { path: '.git/hooks/pre-commit', content: 'x' })).alwaysAsk, true);
  assert.equal((await ask('write_file', { path: 'normal.txt', content: 'x' })).alwaysAsk, false);
});

test('every file tool refuses a path outside the folder before asking for approval', async () => {
  const escape = '../outside/secret.txt';
  const calls = [
    ['read_file', { path: escape }],
    ['list_dir', { path: '..' }],
    ['search_files', { query: 'x', path: '..' }],
    ['write_file', { path: escape, content: 'x' }],
    ['edit_file', { path: escape, old: 'outside', new: 'x' }],
  ];
  for (const [name, args] of calls) await assert.rejects(prepareCall(ws, name, args), /outside the allowed folders/, name);
});

test('several allowed folders: relative paths start in the first, full paths reach the others', async () => {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'canto-folders-')));
  try {
    const own = path.join(base, 'own'); const shared = path.join(base, 'shared'); const outside = path.join(base, 'outside');
    for (const dir of [own, shared, outside]) await mkdir(dir, { recursive: true });
    await writeFile(path.join(own, 'a.txt'), 'in own');
    await writeFile(path.join(shared, 'b.txt'), 'in shared');
    await writeFile(path.join(outside, 'c.txt'), 'outside');
    await writeFile(path.join(shared, '.claude.json'), '{"token": "x"}');
    const access = [own, shared];
    assert.equal((await resolveInside(access, 'a.txt')).relative, 'a.txt');
    const other = await resolveInside(access, path.join(shared, 'b.txt'));
    assert.equal(other.relative, other.real); // Shown in full, as it is not in the first folder.
    assert.match(await execute(access, 'read_file', { path: path.join(shared, 'b.txt') }), /in shared/);
    await assert.rejects(resolveInside(access, path.join(outside, 'c.txt')), /outside the allowed folders/);
    await assert.rejects(resolveInside(access, '../outside/c.txt'), /outside the allowed folders/);
    // A token file in a shared folder still asks.
    assert.equal((await prepareCall(access, 'read_file', { path: path.join(shared, '.claude.json') })).approval, true);
    assert.equal((await prepareCall(access, 'read_file', { path: path.join(shared, 'b.txt') })).approval, false);
    assert.equal((await prepareCall(access, 'write_file', { path: path.join(shared, 'new.txt'), content: 'x' })).approval, true);
    const found = await execute(access, 'search_files', { query: 'in shared', path: shared });
    assert.match(found, new RegExp(path.join(shared, 'b.txt').replace(/\\/g, '\\\\')));
    await assert.rejects(prepareCall([], 'read_file', { path: 'a.txt' }), /No folder is connected/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
  assert.equal(await readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside');
});

test('calls without a folder, or to unknown tools, are refused', async () => {
  await assert.rejects(prepareCall(null, 'read_file', { path: 'a' }), /No folder/);
  await assert.rejects(prepareCall(ws, 'delete_everything', {}), /Unknown tool/);
});

test('read_file numbers lines and pages', async () => {
  assert.match(await run('read_file', { path: 'src/a.txt' }), /^1\tone\n2\ttwo/);
  assert.equal(await run('read_file', { path: 'src/a.txt', offset: 4, limit: 1 }), '4\tthree\n[Showing lines 4-4 of 5. Continue with offset 5.]');
});

test('read_file says when output is cut, and refuses binary', async () => {
  await writeFile(path.join(ws, 'big.txt'), Array(5000).fill('x'.repeat(50)).join('\n'));
  assert.match(await run('read_file', { path: 'big.txt' }), /\[Showing lines 1-\d+ of 5000\. Continue with offset \d+\.\]$/);
  await writeFile(path.join(ws, 'bin.dat'), Buffer.from([1, 0, 2]));
  await assert.rejects(run('read_file', { path: 'bin.dat' }), /binary/);
});

test('search finds text and skips sensitive files', async () => {
  const found = await run('search_files', { query: 'THREE' });
  assert.match(found, /a\.txt:4: three/);
  const secret = await run('search_files', { query: 'hunter2' });
  assert.doesNotMatch(secret, /API_KEY=/);
  assert.match(secret, /Not searched because they may hold secrets: \.env/);
});

test('write_file creates folders, edit_file needs one exact match', async () => {
  await run('write_file', { path: 'x/y/new.txt', content: 'hello' });
  assert.equal(await readFile(path.join(ws, 'x/y/new.txt'), 'utf8'), 'hello');
  await prepareCall(ws, 'edit_file', { path: 'x/y/new.txt', old: 'hello', new: 'bye' });
  await run('edit_file', { path: 'x/y/new.txt', old: 'hello', new: 'bye' });
  assert.equal(await readFile(path.join(ws, 'x/y/new.txt'), 'utf8'), 'bye');
  await assert.rejects(prepareCall(ws, 'edit_file', { path: 'src/a.txt', old: 'two', new: '2' }), /occurs 2 times/);
  await assert.rejects(prepareCall(ws, 'edit_file', { path: 'src/a.txt', old: 'nope', new: '2' }), /not found/);
});

test('run_command returns output and exit code, in the folder', async () => {
  const printCwd = process.platform === 'win32' ? '(Get-Location).Path' : 'pwd';
  const out = await run('run_command', { command: printCwd });
  assert.match(out, /^Exit code 0\./);
  assert.ok(out.includes(ws), out);
  assert.match(await run('run_command', { command: 'exit 3' }), /^Exit code 3\./);
});

test('run_command hides secrets from the environment', async () => {
  process.env.CANTO_TEST_API_KEY = 'hunter3';
  process.env.CANTO_TEST_PLAIN = 'visible';
  const show = process.platform === 'win32'
    ? 'Write-Output "[$env:CANTO_TEST_API_KEY][$env:CANTO_TEST_PLAIN]"'
    : 'echo "[$CANTO_TEST_API_KEY][$CANTO_TEST_PLAIN]"';
  assert.match(await run('run_command', { command: show }), /\[\]\[visible\]/);
});

test('run_command times out and can be stopped', async () => {
  const sleep = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30';
  const started = Date.now();
  assert.match(await run('run_command', { command: sleep, timeout_seconds: 1 }), /^Stopped after the 1s timeout/);
  assert.ok(Date.now() - started < 8000);

  const abort = new AbortController();
  const pending = execute(ws, 'run_command', { command: sleep }, abort.signal);
  setTimeout(() => abort.abort(), 500);
  await pending;
  assert.ok(Date.now() - started < 16000);
});

test('run_command output has no PowerShell progress noise', { skip: process.platform !== 'win32' }, async () => {
  // Get-ChildItem loads a module the first time, which shows a progress bar.
  const out = await run('run_command', { command: 'Get-ChildItem -Name' });
  assert.doesNotMatch(out, /CLIXML|<Objs/);
});

test('run_command handles quotes without shell mangling', async () => {
  const quoted = process.platform === 'win32' ? `Write-Output 'a "b" c'` : `echo 'a "b" c'`;
  assert.match(await run('run_command', { command: quoted }), /a "b" c/);
});
