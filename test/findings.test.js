import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile, symlink, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workerToolAllowed, findingsName, findingsDirOf, writeFinding, findingsFiles, mergeBlock, workerSystem, newTeamPart, FINDINGS_REFUSAL } from '../lib/teamrun.js';
import { resolveInside, ToolError } from '../lib/tools.js';

const CHAT = '123e4567-e89b-12d3-a456-426614174000';
const OTHER = '99999999-e89b-12d3-a456-426614174999';

const BAD = [
  'part-1.txt', 'part-1', '', 'part-1.md ', '.md', '..md/x', '../part-1.md', '..\\part-1.md', '..\\..\\part-1.md', '..\\..\\..\\Windows\\x.md',
  'findings/../part-1.md', 'findings\\..\\..\\part-1.md', 'sub/part-1.md', 'findings/sub/part-1.md', '/part-1.md', '\\part-1.md',
  'C:\\Users\\LazyMoon\\My Drive\\Obsidian\\part-1.md',
  'C:/Users/LazyMoon/My Drive/Obsidian/part-1.md',
  'C:\\Users\\LazyMoon\\My Drive\\Obsidian\\Năm 3\\part-1.md',
  'C:part-1.md', 'part-1.md:stream', 'con.md', 'NUL.md', 'aux.md', 'findings/COM1.md',
  `${OTHER}/findings/part-1.md`, `..\\${OTHER}\\findings\\part-1.md`, `..\\..\\${OTHER}\\findings\\part-1.md`,
  null, undefined, 5, {}, ['part-1.md'],
];

test('workerToolAllowed: write_file only for a findings file name; reads as before', () => {
  assert.equal(workerToolAllowed('write_file'), false);
  assert.equal(workerToolAllowed('write_file', {}), false);
  assert.equal(workerToolAllowed('write_file', { path: 'part-1.md' }), true);
  assert.equal(workerToolAllowed('write_file', { path: 'findings/part-2.md' }), true);
  assert.equal(workerToolAllowed('write_file', { path: 'findings\\part-2.md' }), true);
  for (const bad of BAD) assert.equal(workerToolAllowed('write_file', { path: bad }), false, String(bad));
  for (const name of ['edit_file', 'run_command', 'delegate', 'job']) assert.equal(workerToolAllowed(name, { path: 'part-1.md' }), false, name);
  for (const name of ['read_file', 'list_dir', 'search_files']) assert.equal(workerToolAllowed(name), true, name);
});

test('findingsName gives the plain file name', () => {
  assert.equal(findingsName('part-1.md'), 'part-1.md');
  assert.equal(findingsName('findings/part-1.md'), 'part-1.md');
  for (const bad of BAD) assert.equal(findingsName(bad), null, String(bad));
});

test('the findings folder needs a UUID chat id', () => {
  assert.equal(findingsDirOf('/data/jobs', CHAT), path.join('/data/jobs', CHAT, 'findings'));
  for (const bad of ['../x', 'abc', '', null, undefined, `${CHAT}/..`]) assert.equal(findingsDirOf('/data/jobs', bad), null);
});

const tmp = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-findings-'));
  return { root, jobs: path.join(root, 'jobs'), dir: path.join(root, 'jobs', CHAT, 'findings') };
};
const everything = async (root) => {
  const out = [];
  const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); out.push(path.relative(root, p)); if (e.isDirectory()) await walk(p); } };
  await walk(root);
  return out.sort();
};

test('writeFinding saves an allowed file, UTF-8 with no BOM, and creates the folder', async () => {
  const { root, dir } = await tmp();
  const saved = await writeFinding(dir, 'findings/part-1.md', 'Key points: Năm 3');
  assert.deepEqual(saved, { name: 'part-1.md', size: 'Key points: Năm 3'.length });
  const bytes = await readFile(path.join(dir, 'part-1.md'));
  assert.notEqual(bytes[0], 0xef);
  assert.equal(bytes.toString('utf8'), 'Key points: Năm 3');
  await writeFinding(dir, 'part-2.md', 'two');
  assert.deepEqual((await findingsFiles(dir)).map((f) => f.name), ['part-1.md', 'part-2.md']);
  await rm(root, { recursive: true });
});

test('writeFinding refuses every bad path and writes nothing anywhere', async () => {
  const { root, dir } = await tmp();
  await mkdir(path.join(root, 'jobs', OTHER, 'findings'), { recursive: true });
  const before = await everything(root);
  for (const bad of BAD) {
    await assert.rejects(() => writeFinding(dir, bad, 'x'), (err) => err instanceof ToolError && err.message === FINDINGS_REFUSAL, String(bad));
  }
  await assert.rejects(() => writeFinding(null, 'part-1.md', 'x'), ToolError);
  await assert.rejects(() => writeFinding(dir, 'part-1.md', 42), /"content" must be a string/);
  assert.deepEqual(await everything(root), before);
  await rm(root, { recursive: true });
});

test('a link inside the findings folder cannot lead out of it', async () => {
  const { root, dir } = await tmp();
  await mkdir(dir, { recursive: true });
  const outside = path.join(root, 'outside.md');
  await writeFile(outside, 'keep me');
  try { await symlink(outside, path.join(dir, 'part-1.md'), 'file'); } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') { await rm(root, { recursive: true }); return; } // No link rights on this machine.
    throw err;
  }
  await assert.rejects(() => writeFinding(dir, 'part-1.md', 'overwritten'), ToolError);
  assert.equal(await readFile(outside, 'utf8'), 'keep me');
  await rm(root, { recursive: true });
});

test('the lead reads the findings folder as an extra root, and cannot leave it', async () => {
  const { root, dir } = await tmp();
  const project = path.join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFinding(dir, 'part-1.md', 'findings text');
  const ok = await resolveInside([project, dir], path.join(dir, 'part-1.md'));
  assert.equal(path.basename(ok.real), 'part-1.md');
  await assert.rejects(() => resolveInside([project, dir], path.join(root, 'jobs', OTHER, 'findings', 'part-1.md')), ToolError);
  await assert.rejects(() => resolveInside([project, dir], path.join(dir, '..', '..', OTHER, 'x.md')), ToolError);
  await rm(root, { recursive: true });
});

test('the team block lists the findings files with sizes, and keeps every text report', () => {
  const part = newTeamPart({ lead: 'l', job: 'reading', parts: [{ title: 'A', task: 'a', model: 'm1' }, { title: 'B', task: 'b', model: 'm2' }] });
  part.parts[0].status = 'done'; part.parts[0].report = 'report A';
  part.parts[1].status = 'done'; part.parts[1].report = 'report B (no file saved)';
  const plain = mergeBlock(part.parts);
  assert.doesNotMatch(plain, /Findings files/);
  const dir = path.join('data', 'jobs', CHAT, 'findings');
  const block = mergeBlock(part.parts, [{ name: 'part-1.md', size: 1234 }], dir);
  assert.match(block, /Findings files the workers saved/);
  assert.ok(block.includes(`${path.join(dir, 'part-1.md')} (1234 bytes)`));
  assert.ok(!block.includes('part-2.md'));
  assert.match(block, /report A/);
  assert.match(block, /report B \(no file saved\)/);
  assert.ok(block.trimEnd().endsWith('</team_reports>'));
});

test('the worker prompt names its findings file only when it may save one', () => {
  assert.match(workerSystem({ folders: ['/p'], docs: 'd', file: 'part-2.md' }), /findings\/part-2\.md with write_file[^]*short report that names the file/);
  assert.doesNotMatch(workerSystem({ folders: ['/p'], docs: 'd' }), /findings\//);
});
