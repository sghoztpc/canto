import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JOB_STATES, canMove, refusedWhilePlanning, isApproval, startsJob, PLAN_REFUSAL, PLANNING_PROMPT } from '../lib/jobstate.js';
import { beginPlanning, setJobState, readJob, startJob, addItems, tickItem, addNote, jobSummary, runJobTool, recordReview } from '../lib/jobs.js';
import { jobLine } from '../public/jobcard.js';
import { ToolError } from '../lib/tools.js';

test('the states and the moves the rules allow', () => {
  assert.deepEqual(JOB_STATES, ['planning', 'approved', 'working', 'reviewing', 'asking', 'done', 'stopped']);
  const yes = [['planning', 'approved'], ['approved', 'working'], ['working', 'reviewing'], ['reviewing', 'working'], ['reviewing', 'asking'], ['reviewing', 'done'], ['reviewing', 'stopped'], ['asking', 'working'], ['stopped', 'working'], ['working', 'working']];
  for (const [a, b] of yes) assert.ok(canMove(a, b), `${a} -> ${b}`);
  const no = [['planning', 'working'], ['planning', 'reviewing'], ['planning', 'done'], ['approved', 'reviewing'], ['working', 'done'], ['working', 'asking'], ['working', 'planning'], ['done', 'reviewing'], ['nope', 'working']];
  for (const [a, b] of no) assert.ok(!canMove(a, b), `${a} -> ${b}`);
});

test('while planning, work tools are refused and reading tools are not', () => {
  for (const n of ['write_file', 'edit_file', 'run_command', 'delegate', 'mcp__browser__browser_click', 'mcp__x__create_page', 'mcp__x__send']) assert.equal(refusedWhilePlanning(n), true, n);
  for (const n of ['list_dir', 'read_file', 'search_files', 'job', 'find_skill', 'use_skill', 'read_skill_file', 'mcp__web-search__fetch_content', 'mcp__browser__browser_markdown', 'mcp__browser__browser_snapshot', 'mcp__youtube__get_transcript']) assert.equal(refusedWhilePlanning(n), false, n);
  assert.equal(PLAN_REFUSAL, 'The plan is not approved yet. Ask your questions and show the plan; the user approves it with the Approve plan button or by replying yes.');
  assert.match(PLANNING_PROMPT, /numbered questions[^]*recommended answer[^]*checklist/);
});

test('a reply approves the plan: yes, all yes (with or without more), ok, go, start, Vietnamese', () => {
  for (const t of ['yes', 'Yes', 'all yes', 'All yes, but skip L3', 'ok', 'OK.', 'approve', 'approved', 'go', 'go!', 'start', 'yes, start', 'yes start', 'đồng ý', 'Đồng ý!', 'ok luôn', '  yes please', 'yes\nand use slides only']) assert.equal(isApproval(t), true, JSON.stringify(t));
  for (const t of ['yesterday I read it', 'okay', 'goal: 5 modules', 'started already?', 'no', 'not yes', 'what is the plan?', '', null, undefined, 'all of it', 'đồng ýkiến']) assert.equal(isApproval(t), false, JSON.stringify(t));
});

test('a request starts a job at step 7 or over many sources, with a folder, and not on "continue"', () => {
  assert.equal(startsJob({ step: 7, hasFolder: true }), true);
  assert.equal(startsJob({ step: 3, sources: 3, hasFolder: true }), true);
  assert.equal(startsJob({ step: 6, sources: 1, hasFolder: true }), false);
  assert.equal(startsJob({ step: 7, hasFolder: false }), false); // No folder: the job tool is not offered.
  assert.equal(startsJob({ step: 7, hasFolder: true, isContinue: true }), false);
  assert.equal(startsJob({}), false);
  assert.equal(startsJob({ step: 4, sources: 2, hasFolder: true, text: 'Build a study course for my subject from these sources: https://x.y/z' }), true);
  assert.equal(startsJob({ step: 4, hasFolder: true, text: 'Build me a small script' }), false);
});

// ---------------------------------------------------------------- the job file

const ID = '123e4567-e89b-12d3-a456-426614174000';
const dir = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'canto-state-')), 'jobs');

test('beginPlanning makes a planning job titled by the first line, once', async () => {
  const d = await dir();
  assert.equal(await beginPlanning(d, ID, '\n\nBuild a course from these links\nmore detail here'), true);
  const job = await readJob(d, ID);
  assert.deepEqual([job.title, job.state, job.items.length], ['Build a course from these links', 'planning', 0]);
  assert.equal(await beginPlanning(d, ID, 'another request'), false);
  assert.equal((await readJob(d, ID)).title, 'Build a course from these links');
  await rm(path.dirname(d), { recursive: true });
});

test('an old job file with no State line is a job in progress; the state survives every edit', async () => {
  const d = await dir();
  await mkdir(d, { recursive: true });
  await writeFile(path.join(d, `${ID}.md`), '# Old\n\n## Checklist\n- [ ] a\n\n## Notes\n');
  assert.equal((await readJob(d, ID)).state, 'working');
  await rm(path.dirname(d), { recursive: true });
  const e = await dir();
  await beginPlanning(e, ID, 'Big job');
  await addItems(e, ID, ['one', 'two']);
  await addNote(e, ID, 'a note');
  await tickItem(e, ID, 'one');
  await recordReview(e, ID, { results: [{ id: 'C01', status: 'pass' }] });
  assert.equal((await readJob(e, ID)).state, 'planning');
  await rm(path.dirname(e), { recursive: true });
});

test('setJobState follows the rules: approve, work, and refuse a jump', async () => {
  const d = await dir();
  assert.equal(await setJobState(d, ID, 'approved'), null); // No job.
  await beginPlanning(d, ID, 'Big job');
  await assert.rejects(() => setJobState(d, ID, 'working'), /planning state cannot move to working/);
  await assert.rejects(() => setJobState(d, ID, 'bogus'), ToolError);
  await setJobState(d, ID, 'approved');
  assert.equal((await readJob(d, ID)).state, 'approved');
  await setJobState(d, ID, 'working');
  assert.equal((await readJob(d, ID)).state, 'working');
  await rm(path.dirname(d), { recursive: true });
});

test('in planning, job start rewrites the proposed checklist and keeps the state and notes', async () => {
  const d = await dir();
  await beginPlanning(d, ID, 'Big job');
  await addItems(d, ID, ['draft 1']);
  await addNote(d, ID, 'kept');
  assert.match(await runJobTool(d, ID, { action: 'start', title: 'Course: Marketing', items: ['L1', 'L2'] }), /started: "Course: Marketing" with 2 items/);
  const job = await readJob(d, ID);
  assert.deepEqual([job.state, job.title, job.items.map((i) => i.text), job.notes], ['planning', 'Course: Marketing', ['L1', 'L2'], 'kept']);
  // Outside planning the old rule holds: an open job is not replaced.
  await setJobState(d, ID, 'approved');
  await assert.rejects(() => startJob(d, ID, { title: 'Again' }), /already has an open job/);
  await rm(path.dirname(d), { recursive: true });
});

test('the summary shows the state', async () => {
  const d = await dir();
  await beginPlanning(d, ID, 'Big job');
  assert.match(await jobSummary(d, ID), /State: planning\./);
  await rm(path.dirname(d), { recursive: true });
});

test('the strip line says when the plan waits or is approved, and is unchanged otherwise', () => {
  const base = { title: 'T', done: 0, total: 3, next: ['a', 'b'] };
  assert.equal(jobLine({ ...base, state: 'planning' }), 'T · plan waiting for approval · 0/3 done · next: a · b');
  assert.equal(jobLine({ ...base, state: 'approved' }), 'T · Plan approved — send any message to start · 0/3 done · next: a · b');
  assert.equal(jobLine({ ...base, state: 'working' }), 'T · 0/3 done · next: a · b');
  assert.equal(jobLine(base), 'T · 0/3 done · next: a · b');
});
