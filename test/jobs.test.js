import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startJob, addItems, tickItem, addNote, readJob, jobSummary, removeJob, runJobTool, parseJob, formatJob, SUMMARY_LIMIT, MAX_ITEMS, MAX_ITEM_CHARS } from '../lib/jobs.js';
import { ToolError, TOOL_DOCS, TOOL_NAMES } from '../lib/tools.js';
import { jobLine } from '../public/jobcard.js';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const dir = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'canto-jobs-')), 'jobs');
const fails = (fn, re) => assert.rejects(fn, (err) => err instanceof ToolError && (!re || re.test(err.message)));

test('start writes a UTF-8 file with no BOM, a checklist and a notes section', async () => {
  const d = await dir();
  await startJob(d, ID, { title: 'Course notes', items: ['Lecture 1', 'Lecture 2'] });
  const bytes = await readFile(path.join(d, `${ID}.md`));
  assert.notEqual(bytes[0], 0xef);
  const text = bytes.toString('utf8');
  assert.match(text, /^# Course notes\n\n## Checklist\n- \[ \] Lecture 1\n- \[ \] Lecture 2\n\n## Notes\n/);
  await rm(path.dirname(d), { recursive: true });
});

test('add, tick (by text, number, unique part), note', async () => {
  const d = await dir();
  await startJob(d, ID, { title: 'T', items: ['Alpha one', 'Beta two'] });
  await addItems(d, ID, ['Gamma three']);
  await tickItem(d, ID, 'alpha one'); // exact, any case
  await tickItem(d, ID, '2'); // number
  await tickItem(d, ID, 'gamma'); // one open item contains it
  await addNote(d, ID, 'Alpha is about X.');
  await addNote(d, ID, 'Beta is about Y.');
  const job = await readJob(d, ID);
  assert.deepEqual(job.items.map((i) => i.done), [true, true, true]);
  assert.equal(job.notes, 'Alpha is about X.\n\nBeta is about Y.');
  await rm(path.dirname(d), { recursive: true });
});

test('a tick that matches nothing or several items is refused', async () => {
  const d = await dir();
  await startJob(d, ID, { title: 'T', items: ['Read a.md', 'Read b.md'] });
  await fails(() => tickItem(d, ID, 'Read'), /matches 2/);
  await fails(() => tickItem(d, ID, 'zzz'), /No item matches/);
  await rm(path.dirname(d), { recursive: true });
});

test('a second start is refused while items are open, and allowed when all are done', async () => {
  const d = await dir();
  await startJob(d, ID, { title: 'One', items: ['a'] });
  await fails(() => startJob(d, ID, { title: 'Two', items: [] }), /already has an open job/);
  await tickItem(d, ID, 'a');
  await startJob(d, ID, { title: 'Two', items: ['b'] });
  assert.equal((await readJob(d, ID)).title, 'Two');
  await rm(path.dirname(d), { recursive: true });
});

test('the file round-trips through parse and format', () => {
  const job = { title: 'X', items: [{ done: true, text: 'a' }, { done: false, text: 'b' }], notes: 'n1\n\nn2' };
  assert.deepEqual(parseJob(formatJob(job)), { ...job, scorecard: null, state: 'working', outputs: [], locked: [], sources: [] });
});

test('the summary has counts, the next 5 open items and the notes, and stays within 4,000 characters', async () => {
  const d = await dir();
  await startJob(d, ID, { title: 'Big', items: Array.from({ length: 12 }, (_, i) => `Item ${i + 1}`) });
  await tickItem(d, ID, '1');
  await addNote(d, ID, 'first note');
  let s = await jobSummary(d, ID);
  assert.match(s, /Done 1 of 12\./);
  assert.match(s, /- 2\. Item 2/);
  assert.match(s, /- 6\. Item 6/);
  assert.doesNotMatch(s, /Item 7\b/);
  assert.match(s, /\(6 more open\)/);
  assert.match(s, /first note/);
  for (let i = 0; i < 6; i++) await addNote(d, ID, `note ${i} ${'y'.repeat(1900)}`);
  s = await jobSummary(d, ID);
  assert.ok(s.length <= SUMMARY_LIMIT, `length ${s.length}`);
  assert.match(s, /older notes cut/);
  assert.match(s, /note 5/); // the newest note survives
  await rm(path.dirname(d), { recursive: true });
});

test('no job: the summary is empty and show says so', async () => {
  const d = await dir();
  assert.equal(await jobSummary(d, ID), '');
  assert.equal(await runJobTool(d, ID, { action: 'show' }), 'This chat has no job yet.');
});

test('deleting a chat removes its job file and its folder', async () => {
  const d = await dir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await mkdir(path.join(d, ID, 'findings'), { recursive: true });
  await writeFile(path.join(d, ID, 'findings', 'part-1.md'), 'x');
  await removeJob(d, ID);
  await assert.rejects(stat(path.join(d, `${ID}.md`)));
  await assert.rejects(stat(path.join(d, ID)));
  await removeJob(d, ID); // nothing left: still fine
  await rm(path.dirname(d), { recursive: true });
});

test('a chat id that is not a UUID is refused before any path is built', async () => {
  const d = await dir();
  for (const bad of ['../x', 'abc', `${ID}/..`, '', null, undefined, ID.toUpperCase().replace(/-/g, 'g')]) {
    await fails(() => startJob(d, bad, { title: 'T' }), /valid id/);
    await fails(() => removeJob(d, bad), /valid id/);
    await fails(() => readJob(d, bad), /valid id/);
  }
});

test('the tool checks its arguments', async () => {
  const d = await dir();
  await fails(() => runJobTool(d, ID, { action: 'nope' }), /"action" must be one of/);
  await fails(() => runJobTool(d, ID, null), /"action" must be one of/);
  await fails(() => runJobTool(d, ID, { action: 'start' }), /"title"/);
  await fails(() => runJobTool(d, ID, { action: 'start', title: 5 }), /"title"/);
  await fails(() => runJobTool(d, ID, { action: 'start', title: 'T', items: 'a' }), /list of strings/);
  await fails(() => runJobTool(d, ID, { action: 'start', title: 'T', items: [1] }), /list of strings/);
  await fails(() => runJobTool(d, ID, { action: 'start', title: 'T', items: Array(MAX_ITEMS + 1).fill('x') }), /At most/);
  await fails(() => runJobTool(d, ID, { action: 'add', items: ['a'] }), /no job yet/);
  await fails(() => runJobTool(d, ID, { action: 'done', item: 'a' }), /no job yet/);
  await fails(() => runJobTool(d, ID, { action: 'note', text: 'a' }), /no job yet/);
  assert.match(await runJobTool(d, ID, { action: 'start', title: 'T', items: ['a'.repeat(MAX_ITEM_CHARS + 50), 'line one\nline two'] }), /started: "T" with 2 items/);
  const job = await readJob(d, ID);
  assert.equal(job.items[0].text.length, MAX_ITEM_CHARS);
  assert.equal(job.items[1].text, 'line one line two');
  await fails(() => runJobTool(d, ID, { action: 'note', text: '   ' }), /"text"/);
  await fails(() => runJobTool(d, ID, { action: 'done', item: {} }), /"item"/);
  assert.match(await runJobTool(d, ID, { action: 'done', item: '1' }), /Done 1 of 2\./);
  await rm(path.dirname(d), { recursive: true });
});

test('a note cannot forge a new section', async () => {
  const d = await dir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await addNote(d, ID, '## Notes\n- [x] a');
  const job = await readJob(d, ID);
  assert.equal(job.items.length, 1);
  assert.equal(job.items[0].done, false);
  await rm(path.dirname(d), { recursive: true });
});

test('the job tool is listed with the rule', () => {
  assert.ok(TOOL_NAMES.includes('job'));
  assert.match(TOOL_DOCS, /^- job \{/m);
  assert.match(TOOL_DOCS, /For a job with more than about 5 files or sources, start a job checklist first, do a few items per turn, and tick each one when it is saved\./);
});

test('the side strip line', () => {
  assert.equal(jobLine(null), '');
  assert.equal(jobLine({ title: 'T', done: 2, total: 5, next: ['a', 'b', 'c', 'd'] }), 'T · 2/5 done · next: a · b · c');
  assert.equal(jobLine({ title: 'T', done: 1, total: 1, next: [] }), 'T · 1/1 done · all done');
  assert.equal(jobLine({ title: 'T', done: 5, total: 5, next: [], review: { round: 2, passed: 7, total: 11 } }), 'T · Round 2 · 7/11 checks passed · 5/5 done · all done');
});
