import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  detectOutputs, prefixId, prefixResults, splitId, sourcesFromMessages, inventoryText, reviewOutputs, nextStall, shouldStop, STOP_ROUNDS,
  decideAfterReview, fixItem, computeLocks, isLocked, LOCK_REFUSAL, autoGuard, AUTO_CAP, scorecardMessage, normalizePath,
} from '../lib/jobloop.js';
import { loadStandard } from '../lib/standards.js';
import { startJob, addOutput, recordReview, readJob, setLocked, jobSummary, runJobTool, parseJob, formatJob, cleanOutputPath } from '../lib/jobs.js';
import { ToolError } from '../lib/tools.js';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'canto-loop-'));
const put = async (dir, files) => { await mkdir(dir, { recursive: true }); for (const [n, t] of Object.entries(files)) await writeFile(path.join(dir, n), t); };

// ---------------------------------------------------------------- outputs

test('declared outputs are used as they are', async () => {
  const root = await tmp();
  const r = await detectOutputs(root, [{ path: 'Marketing/', standard: 'course' }, { path: '.\\DPV', standard: 'course' }]);
  assert.deepEqual(r, { outputs: [{ path: 'Marketing', standard: 'course' }, { path: 'DPV', standard: 'course' }], detected: false, expanded: [] });
  await rm(root, { recursive: true });
});

test('with none declared: every direct subfolder with .md files; else the folder itself; else nothing', async () => {
  const root = await tmp();
  await put(path.join(root, 'Marketing'), { 'M01 - A.md': 'x' });
  await put(path.join(root, 'DPV'), { 'M00 - B.md': 'x', 'extra.txt': 'y' });
  await put(path.join(root, 'images'), { 'a.png': 'z' });
  await put(path.join(root, '.hidden'), { 'n.md': 'x' });
  await put(path.join(root, 'node_modules'), { 'n.md': 'x' });
  const r = await detectOutputs(root, []);
  assert.deepEqual(r.outputs.map((o) => o.path).sort(), ['DPV', 'Marketing']);
  assert.equal(r.detected, true);
  assert.ok(r.outputs.every((o) => o.standard === 'course'));
  const flat = await tmp();
  await put(flat, { '00 - Course Map.md': 'x' });
  assert.deepEqual((await detectOutputs(flat, [])).outputs, [{ path: '.', standard: 'course' }]);
  const empty = await tmp();
  assert.deepEqual((await detectOutputs(empty, [])).outputs, []);
  await rm(root, { recursive: true }); await rm(flat, { recursive: true }); await rm(empty, { recursive: true });
});

test('check ids are prefixed by the output, and split back', () => {
  assert.equal(prefixId('Marketing', 'C05'), 'Marketing/C05');
  assert.equal(prefixId('Data Prep/Part 1', 'C05'), 'Data Prep/Part 1/C05');
  assert.equal(prefixId('.', 'C05'), 'C05');
  assert.deepEqual(prefixResults('DPV', [{ id: 'C01', status: 'pass' }, { id: 'C02', status: 'fail', gap: 'g', fix: 'f' }]).map((r) => r.id), ['DPV/C01', 'DPV/C02']);
  assert.deepEqual(splitId('Data Prep/Part 1/C05'), { output: 'Data Prep/Part 1', id: 'C05' });
  assert.deepEqual(splitId('C05'), { output: '.', id: 'C05' });
  assert.equal(normalizePath('.\\a\\b\\'), 'a/b');
});

test('the output tool: valid paths, and no way out of the connected folder', async () => {
  for (const bad of ['..', '../x', 'a/../b', 'C:\\x', '/abs', 'a:b', '', 5, null]) {
    if (bad === '') continue; // Empty means the folder itself.
    assert.throws(() => cleanOutputPath(bad), ToolError, String(bad));
  }
  assert.equal(cleanOutputPath('Data Prep\\Part 1/'), 'Data Prep/Part 1');
  assert.equal(cleanOutputPath('.'), '.');
  const d = path.join(await tmp(), 'jobs');
  const ID = '123e4567-e89b-12d3-a456-426614174000';
  await startJob(d, ID, { title: 'T', items: ['a'] });
  assert.match(await runJobTool(d, ID, { action: 'output', path: 'Marketing' }), /Marketing \(course\)/);
  await runJobTool(d, ID, { action: 'output', path: 'DPV', standard: 'course' });
  await runJobTool(d, ID, { action: 'output', path: 'Marketing', standard: 'other' }); // The same path again replaces it.
  const job = await readJob(d, ID);
  assert.deepEqual(job.outputs, [{ path: 'DPV', standard: 'course' }, { path: 'Marketing', standard: 'other' }]);
  await assert.rejects(() => addOutput(d, ID, { path: 'x', standard: 'Bad Name' }), /standard/);
  assert.match(await jobSummary(d, ID), /Outputs: DPV \(course\), Marketing \(other\)\./);
  assert.deepEqual(parseJob(formatJob(job)), job);
  await rm(path.dirname(d), { recursive: true });
});

// ---------------------------------------------------------------- the review of outputs

const PARTS = ['Learning objectives', 'Why this matters', 'Core explanation', 'Worked examples', 'Visual aid', 'Common misconceptions', 'Check your understanding', 'Key takeaways', 'Sources'];
const lesson = (n) => `## Lesson ${n}: T\n${PARTS.map((p, i) => `### ${i + 1}. ${p}\n${i === 8 ? '- [L1 s5] x' : 'text'}\n`).join('')}`;
const goodCourse = {
  '00 - Course Map.md': '---\ncourse: C\nlecturer: L\ntotal_time: 1h\nbuilt: 2026\nstatus: d\ntags: [x]\n---\n## Course learning objectives\n## Prerequisites\n## Modules\n[[M00 - A]] [[M01 - B]] [[Master Glossary]] [[Cheat Sheet]]\n## Threshold concepts\n## Sources\n## Conventions\n## Known source problems\n',
  'M00 - A.md': `> [!abstract] a\n\n${lesson('0.1')}`,
  'M01 - B.md': `> [!abstract] b\n\n${lesson('1.1')}`,
  'Master Glossary.md': '| Term | Meaning |\n',
  'Cheat Sheet.md': '[[M01 - B]]',
  'Final Assessment.md': '> [!success]- a',
  'Course Wrap-up.md': '## Concept map',
};
const standard = await loadStandard('course');
const judgedIds = standard.checks.filter((c) => c.kind === 'judged' || c.id === 'C22').map((c) => c.id);
// A reply may be a function of the message: the review now asks course-wide checks in one call and the
// module checks once per module, so a stand-in answers exactly the ids it is asked.
const askedIds = (text) => [...String(text).matchAll(/^- (C\d+) · /gm)].map((m) => m[1]);
const fakeProvider = (replies, seen = []) => ({
  async *stream({ messages, model, onUsage }) {
    seen.push({ model, text: messages[0].text });
    onUsage?.({ calls: 1, input: 10, output: 5 });
    const r = replies.shift();
    yield typeof r === 'function' ? r(messages[0].text) : r;
  },
});
const allPass = (text) => JSON.stringify({ checks: askedIds(text).map((id) => ({ id, status: 'pass' })) });

test('each output is reviewed against its standard and its results are prefixed', async () => {
  const root = await tmp();
  await put(path.join(root, 'Marketing'), goodCourse);
  await put(path.join(root, 'DPV'), { ...goodCourse, 'Final Assessment.md': 'no folded answers' });
  const seen = [];
  const out = await reviewOutputs({
    root, outputs: [{ path: 'Marketing', standard: 'course' }, { path: 'DPV', standard: 'course' }],
    loadStandard: (n) => loadStandard(n), provider: fakeProvider(Array(6).fill(allPass), seen), model: 'opus',
    sources: [{ id: 'L1', tool: 'read_file', text: 'slide text '.repeat(40) }],
  });
  assert.deepEqual(out.failures, []);
  const by = Object.fromEntries(out.results.map((r) => [r.id, r.status]));
  assert.equal(by['Marketing/C08'], 'pass');
  assert.equal(by['DPV/C08'], 'fail');
  assert.equal(by['DPV/C03'], 'pass');
  assert.equal(by['DPV/C16'], 'pass');
  const structureCount = standard.checks.filter((c) => c.kind === 'structure' && c.id !== 'C22').length;
  assert.equal(out.results.length, 2 * (structureCount + judgedIds.length));
  // Per output: one course-wide call, then one call per module (M00, M01), each with the course map.
  assert.equal(seen.length, 6);
  assert.ok(seen[0].text.includes('M01 - B.md') && seen[0].text.includes('- L1 (read_file'));
  assert.ok(!askedIds(seen[0].text).includes('C16') && askedIds(seen[1].text).includes('C16'));
  assert.ok(seen[1].text.includes('00 - Course Map.md') && seen[1].text.includes('<file path="M00 - A.md"') && !seen[1].text.includes('<file path="M01 - B.md"'));
  assert.deepEqual(out.filesByOutput.Marketing.sort(), Object.keys(goodCourse).sort());
  assert.equal(out.usage.calls, 6);
  await rm(root, { recursive: true });
});

test('a reviewer that fails gives a failure for that output, never a pass', async () => {
  const root = await tmp();
  await put(path.join(root, 'A'), goodCourse);
  await put(path.join(root, 'B'), goodCourse);
  const out = await reviewOutputs({ root, outputs: [{ path: 'A' }, { path: 'B' }], loadStandard: (n) => loadStandard(n), provider: fakeProvider([allPass, allPass, allPass, 'no', 'no']), model: 'm' });
  assert.equal(out.failures.length, 1);
  assert.equal(out.failures[0].output, 'B');
  assert.ok(!out.results.some((r) => r.id.startsWith('B/C03')));
  const none = await reviewOutputs({ root, outputs: [], loadStandard: (n) => loadStandard(n), provider: fakeProvider([]), model: 'm' });
  assert.match(none.failures[0].error, /No output folder/);
  await rm(root, { recursive: true });
});

test('sources for the reviewer: the job\'s own read results, newest first, within limits', () => {
  const big = 'x'.repeat(300);
  const tool = (name, args, result = big, status = 'ok') => ({ t: 'tool', name, args, status, result });
  const messages = [
    { role: 'user', parts: [{ t: 'text', text: 'go' }] },
    { role: 'assistant', parts: [tool('read_file', { path: 'L1.txt' }), tool('list_dir', { path: '.' }), tool('mcp__web-search__fetch_content', { url: 'https://a.example/x' }), tool('read_file', { path: 'bad.txt' }, big, 'error'), tool('read_file', { path: 'short.txt' }, 'tiny')] },
    { role: 'assistant', parts: [tool('read_file', { path: 'Marketing/M01.md' }), tool('mcp__browser__browser_click', { ref: 1 }), tool('job', { action: 'show' }), { ...tool('read_file', { path: 'sub.txt' }), agent: 'x' }, tool('read_file', { path: 'L2.txt' })] },
  ];
  const all = sourcesFromMessages(messages, { exclude: (id) => id.startsWith('Marketing/') });
  assert.deepEqual(all.map((s) => s.id), ['L2.txt', 'https://a.example/x', 'L1.txt']);
  assert.equal(sourcesFromMessages(messages, { max: 1 }).length, 1);
  assert.match(inventoryText(all), /- L2\.txt \(read_file, 300 characters\)/);
  assert.match(inventoryText([]), /nothing was read/);
});

// ---------------------------------------------------------------- the stop rule and decisions

test('stop rule: three rounds in a row with no newly passed check', () => {
  assert.deepEqual(nextStall(null, ['A', 'B'], 0), { newly: 2, stall: 0 });
  assert.deepEqual(nextStall(['A', 'B'], ['A', 'B'], 0), { newly: 0, stall: 1 });
  assert.deepEqual(nextStall(['A', 'B'], ['A', 'B'], 1), { newly: 0, stall: 2 });
  assert.deepEqual(nextStall(['A', 'B'], ['A', 'B', 'C'], 2), { newly: 1, stall: 0 }); // A new pass resets it.
  assert.deepEqual(nextStall(null, [], 0), { newly: 0, stall: 1 }); // A first round with no pass counts.
  assert.deepEqual(nextStall(['A', 'B'], ['A'], 0), { newly: 0, stall: 1 }); // Losing a pass is not progress.
  assert.equal(shouldStop(STOP_ROUNDS - 1), false);
  assert.equal(shouldStop(STOP_ROUNDS), true);
  assert.equal(STOP_ROUNDS, 3);
});

test('recordReview keeps the stall count in the job file: three rounds with nothing new', async () => {
  const d = path.join(await tmp(), 'jobs');
  const ID = '123e4567-e89b-12d3-a456-426614174000';
  await startJob(d, ID, { title: 'T', items: ['a'] });
  const round = [{ id: 'Marketing/C01', status: 'pass' }, { id: 'Marketing/C05', status: 'fail', file: 'M01 - A.md', gap: 'g', fix: 'f' }];
  const stalls = [];
  for (let i = 0; i < 4; i++) stalls.push((await recordReview(d, ID, { results: round })).stall);
  assert.deepEqual(stalls, [0, 1, 2, 3]);
  assert.equal((await readJob(d, ID)).scorecard.stall, 3); // It survives the file.
  const better = await recordReview(d, ID, { results: [...round.slice(0, 1), { id: 'Marketing/C05', status: 'pass' }] });
  assert.deepEqual([better.stall, better.newlyPassed], [0, 1]);
  await recordReview(d, ID, { results: [{ id: 'Data Prep/C01', status: 'pass' }] }); // A space in the output name is fine.
  assert.equal((await readJob(d, ID)).scorecard.checks[0].id, 'Data Prep/C01');
  await rm(path.dirname(d), { recursive: true });
});

test('what a review decides: done, stopped, working with fix items, asking', () => {
  const card = (checks, stall = 0) => ({ round: 2, tokens: 10, stall, checks });
  const pass = { id: 'M/C01', status: 'pass' };
  const fail = { id: 'M/C05', status: 'fail', file: 'M01 - A.md', gap: 'missing', fix: 'Add section 5' };
  const blocked = { id: 'M/C13', status: 'blocked', gap: 'L2 needs sign-in' };
  assert.deepEqual(decideAfterReview({ card: card([pass]) }), { state: 'done', fixes: [] });
  assert.deepEqual(decideAfterReview({ card: card([pass, blocked]) }), { state: 'asking', fixes: [] });
  const work = decideAfterReview({ card: card([pass, fail, blocked]), existing: ['other'] });
  assert.equal(work.state, 'working');
  assert.deepEqual(work.fixes, ['Fix M/C05 (M01 - A.md): Add section 5']);
  assert.equal(fixItem({ id: 'C07', fix: 'x'.repeat(500) }).length, 300);
  assert.deepEqual(decideAfterReview({ card: card([fail], 3), existing: [] }), { state: 'stopped', fixes: [] });
  assert.equal(decideAfterReview({ card: card([fail], 2), existing: ['x'] }).state, 'working');
  // The fix is already an open item: not added twice. It is not a dead end while that item is open.
  const dup = decideAfterReview({ card: card([fail]), existing: ['fix m/c05 (m01 - a.md): add section 5'] });
  assert.deepEqual(dup, { state: 'working', fixes: [] });
  // Nothing open and no room for fixes: the job cannot move.
  assert.equal(decideAfterReview({ card: card([fail]), existing: [], capacity: 0 }).state, 'stopped');
  // Stopped does not hide blocked-only: that is a question for the user, not a stall.
  assert.equal(decideAfterReview({ card: card([blocked], 9) }).state, 'asking');
});

// ---------------------------------------------------------------- locks

test('lock rule: files that no failed or blocked check names are locked', () => {
  const card = { checks: [
    { id: 'Marketing/C01', status: 'pass', file: '' },
    { id: 'Marketing/C05', status: 'fail', file: 'M02 - B.md | M03 - C.md', gap: 'g', fix: 'f' },
    { id: 'Marketing/C13', status: 'blocked', file: 'Course Map.md', gap: 'g' },
    { id: 'DPV/C01', status: 'pass', file: '' },
  ] };
  const files = { Marketing: ['00 - Course Map.md', 'M01 - A.md', 'M02 - B.md', 'M03 - C.md', 'Course Map.md'], DPV: ['M01 - X.md'] };
  assert.deepEqual(computeLocks(card, files), ['Marketing/00 - Course Map.md', 'Marketing/M01 - A.md', 'DPV/M01 - X.md']);
});

test('a failed check that names no file locks nothing in its output (the whole output is open to fix)', () => {
  const card = { checks: [{ id: 'Marketing/C03', status: 'fail', file: '', gap: 'units missing', fix: 'write them' }, { id: 'DPV/C01', status: 'pass' }] };
  assert.deepEqual(computeLocks(card, { Marketing: ['M01.md'], DPV: ['M01.md'] }), ['DPV/M01.md']);
});

test('the output folder itself ("." ) gives plain names, and a path with the output prefix still matches', () => {
  const card = { checks: [{ id: 'C05', status: 'fail', file: 'M02.md', gap: 'g', fix: 'f' }] };
  assert.deepEqual(computeLocks(card, { '.': ['M01.md', 'M02.md'] }), ['M01.md']);
  const prefixed = { checks: [{ id: 'Marketing/C05', status: 'fail', file: 'Marketing/M02.md', gap: 'g', fix: 'f' }] };
  assert.deepEqual(computeLocks(prefixed, { Marketing: ['M01.md', 'M02.md'] }), ['Marketing/M01.md']);
});

test('isLocked compares the real path: relative, absolute, other slashes, other case on Windows', () => {
  const root = path.resolve(os.tmpdir(), 'canto-lock-root');
  const locked = ['Marketing/M01 - A.md'];
  assert.equal(isLocked(locked, root, 'Marketing/M01 - A.md'), true);
  assert.equal(isLocked(locked, root, 'Marketing\\M01 - A.md'), process.platform === 'win32');
  assert.equal(isLocked(locked, root, path.join(root, 'Marketing', 'M01 - A.md')), true);
  assert.equal(isLocked(locked, root, './Marketing/../Marketing/M01 - A.md'), true);
  assert.equal(isLocked(locked, root, 'Marketing/M02 - B.md'), false);
  assert.equal(isLocked(locked, root, 'M01 - A.md'), false);
  assert.equal(isLocked([], root, 'x.md'), false);
  assert.equal(isLocked(locked, root, 5), false);
  assert.equal(isLocked(locked, root, 'marketing/m01 - a.md'), process.platform === 'win32');
  assert.match(LOCK_REFUSAL, /passed review; fix only what the gap report names/);
});

test('locks are saved in the job file and survive other edits', async () => {
  const d = path.join(await tmp(), 'jobs');
  const ID = '123e4567-e89b-12d3-a456-426614174000';
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await setLocked(d, ID, ['Marketing/M01 - A.md', 'DPV/M01.md', 'DPV/M01.md']);
  await runJobTool(d, ID, { action: 'note', text: 'n' });
  assert.deepEqual((await readJob(d, ID)).locked, ['Marketing/M01 - A.md', 'DPV/M01.md']);
  assert.match(await readFile(path.join(d, `${ID}.md`), 'utf8'), /## Locked\n- Marketing\/M01 - A\.md\n- DPV\/M01\.md/);
  await rm(path.dirname(d), { recursive: true });
});

// ---------------------------------------------------------------- the runner guards

test('autoGuard: when the server may start the next round by itself', () => {
  const ok = { state: 'working', itemsOpen: 3, itemsTotal: 5, busy: false, stopped: false, approvalPending: false, errorsInRow: 0, idleTurns: 0, autoTurns: 0 };
  assert.deepEqual(autoGuard(ok), { start: true, why: 'ok' });
  assert.equal(autoGuard({ ...ok, state: 'approved', itemsOpen: 0, itemsTotal: 0 }).start, true); // The approval starts the rounds.
  const no = (change, why) => { const g = autoGuard({ ...ok, ...change }); assert.equal(g.start, false, why); assert.match(g.why, why); return g; };
  no({ busy: true }, /busy/);
  no({ stopped: true }, /Stop/);
  no({ approvalPending: true }, /approval/);
  no({ blockerOpen: true }, /waiting for the user/);
  for (const state of ['planning', 'asking', 'done', 'stopped', 'reviewing']) no({ state }, new RegExp(state));
  no({ errorsInRow: 2 }, /error/);
  assert.equal(autoGuard({ ...ok, errorsInRow: 1 }).start, true); // One error is retried once.
  no({ idleTurns: 2 }, /did nothing/);
  no({ itemsTotal: 0, itemsOpen: 0 }, /empty/);
  no({ itemsOpen: 0 }, /review comes first/);
  const cap = no({ autoTurns: AUTO_CAP }, /automatic turns/);
  assert.equal(cap.stop, true); // The safety cap marks the job stopped.
  assert.equal(AUTO_CAP, 40);
  assert.equal(autoGuard({ ...ok, autoTurns: AUTO_CAP - 1 }).start, true);
});

test('the scorecard message: round, counts, tokens, the open checks and what happens next', () => {
  const card = { round: 2, tokens: 12345, stall: 0, checks: [{ id: 'M/C01', status: 'pass' }, { id: 'M/C05', status: 'fail', file: 'M01.md', gap: 'a gap', fix: 'f' }] };
  const text = scorecardMessage(card, { state: 'working', fixes: ['Fix M/C05'] }, { note: 'No output folder was declared, so ...', failures: [] });
  assert.match(text, /Review round 2: 1 of 2 checks passed\. Tokens spent so far: 12345\./);
  assert.match(text, /- M\/C05 \[fail\] M01\.md: a gap/);
  assert.match(text, /1 fix added to the checklist/);
  assert.match(text, /No output folder was declared/);
  assert.match(scorecardMessage(card, { state: 'stopped', fixes: [] }), /No new check passed for 3 rounds in a row/);
  assert.match(scorecardMessage({ ...card, checks: [card.checks[0]] }, { state: 'done', fixes: [] }), /The job is done/);
});

test('a module call is told it judges only its module, and that the others exist', async () => {
  const root = await tmp();
  await put(path.join(root, 'A'), goodCourse);
  const seen = [];
  await reviewOutputs({ root, outputs: [{ path: 'A', standard: 'course' }], loadStandard: (n) => loadStandard(n), provider: fakeProvider([allPass, allPass, allPass], seen), model: 'm' });
  assert.match(seen[1].text, /judges only the module "M00 - A\.md"/);
  assert.match(seen[1].text, /other modules \(M01 - B\.md\) exist/);
  assert.doesNotMatch(seen[0].text, /judges only the module/);
  await rm(root, { recursive: true });
});
