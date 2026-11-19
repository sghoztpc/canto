import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_ROLES, cleanRoles, parseRoleEntry, planWriter, roleReady } from '../lib/roles.js';
import { WAIT_MS, REVIEW_WAIT_NOTICE, waitNotice, waitText, waitView } from '../lib/jobwait.js';
import { detectOutputs, failUnvisited } from '../lib/jobloop.js';
import { classify, finalUrlOf, urlsIn } from '../lib/access.js';
import { beginPlanning, jobSummary, readJob, sourceCounts, startJob, tickItem, upsertSource, addItems } from '../lib/jobs.js';
import { needsProbe, probeSources } from '../lib/probe.js';
import { unansweredBlocked } from '../lib/blockers.js';
import { PLANNING_PROMPT } from '../lib/jobstate.js';
import { jobLine } from '../public/jobcard.js';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const jobsDir = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'canto-c-')), 'jobs');
const up = (...models) => ({ available: true, models, defaultModel: models[0] });
const status = {
  'api-deepseek': up('deepseek-v4-pro'),
  codex: up('gpt-6.2-sol', 'gpt-6.2-astra'),
  claude: up('claude-opus-5-5'),
};

// ---------------------------------------------------------------- C1 and C2: role lists with an effort per entry

test('role entries may end in @effort; entries without it keep working; a bad effort is not a valid entry', () => {
  assert.deepEqual(parseRoleEntry('codex:gpt-6.2-astra@xhigh'), { base: 'codex:gpt-6.2-astra', effort: 'xhigh' });
  assert.deepEqual(parseRoleEntry('claude:claude-opus-5-5'), { base: 'claude:claude-opus-5-5', effort: null });
  const roles = cleanRoles({ writer: ['codex:gpt-6.2-sol@high', 'claude:claude-opus-5-5', 'codex:gpt-6.2-sol@bogus', 'x:y@', 'codex:a@b@max'] });
  assert.deepEqual(roles.writer, ['codex:gpt-6.2-sol@high', 'claude:claude-opus-5-5']);
});

test('the default lists: writer DeepSeek, Codex Sol at high, Opus; reviewer Codex Astra at xhigh, then Opus', () => {
  assert.deepEqual(DEFAULT_ROLES.writer, ['api-deepseek:deepseek-v4-pro', 'codex:gpt-6.2-sol@high', 'claude:claude-opus-5-5']);
  assert.deepEqual(DEFAULT_ROLES.reviewer, ['codex:gpt-6.2-astra@xhigh', 'claude:claude-opus-5-5']);
});

test('roleReady carries each entry\'s effort, and the reviewer is the first entry that can run', () => {
  const reviewer = roleReady(DEFAULT_ROLES, 'reviewer', status).ready;
  assert.deepEqual(reviewer.map((r) => [r.provider, r.model, r.effort]), [['codex', 'gpt-6.2-astra', 'xhigh'], ['claude', 'claude-opus-5-5', null]]);
  assert.equal(reviewer[0].entry, 'codex:gpt-6.2-astra@xhigh');
  const writer = planWriter(roleReady(DEFAULT_ROLES, 'writer', status).ready);
  assert.equal(writer.first.model, 'deepseek-v4-pro');
  assert.equal(writer.fallbacks[0].effort, 'high');
  // Codex resting: the review goes to Opus.
  const resting = (provider) => (provider === 'codex' ? { why: 'rate limit' } : null);
  assert.deepEqual(roleReady(DEFAULT_ROLES, 'reviewer', status, { resting }).ready.map((r) => r.model), ['claude-opus-5-5']);
});

test('a provider whose usage says used up (no balance) is not tried: it counts as resting for the role lists', () => {
  // server.js: resting() returns { why: 'used up' } for a provider whose usage rows are all exhausted.
  const usedUp = (provider) => (provider === 'api-deepseek' ? { why: 'used up', label: 'its quota or balance is used up' } : null);
  const { ready, skipped } = roleReady(DEFAULT_ROLES, 'writer', status, { resting: usedUp });
  assert.deepEqual(ready.map((r) => r.provider), ['codex', 'claude']);
  assert.ok(!ready.some((r) => r.provider === 'api-deepseek'));
  assert.ok(skipped.some((s) => /used up/.test(s.why)));
});

test('when no writer or reviewer can run: one message, then only the strip, and the retry is every 15 minutes', () => {
  assert.equal(WAIT_MS, 15 * 60_000);
  const noticed = {};
  assert.match(waitNotice(noticed, 'review', REVIEW_WAIT_NOTICE), /15 minutes/);
  noticed.review = true;
  assert.equal(waitNotice(noticed, 'review', REVIEW_WAIT_NOTICE), null, 'the second wait posts nothing');
  assert.match(waitNotice(noticed, 'writer', 'x'), /x/, 'a writer wait has its own message');
  const at = new Date(2026, 10, 20, 2, 15).getTime();
  assert.equal(waitText('review', at), 'Review waiting for a model, next try 02:15');
  assert.equal(waitText('writer', at), 'Waiting for a writer, next try 02:15');
  assert.deepEqual(waitView(null), null);
  assert.equal(waitView({ kind: 'writer', next: at }).text, 'Waiting for a writer, next try 02:15');
});

// ---------------------------------------------------------------- C3: every subject is reviewed

test('outputs reviewed = the declared ones plus every direct subfolder of a declared folder that holds .md files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-c3-'));
  const put = async (dir, files) => { await mkdir(dir, { recursive: true }); for (const [n, t] of Object.entries(files)) await writeFile(path.join(dir, n), t); };
  await put(path.join(root, 'Final2', 'Marketing'), { 'M00 - A.md': 'x' });
  await put(path.join(root, 'Final2', 'DPV'), { 'M00 - B.md': 'x' });
  await put(path.join(root, 'Final2', 'Ecommerce'), { 'M00 - C.md': 'x' });
  await put(path.join(root, 'Final2', 'images'), { 'a.png': 'z' });
  await put(path.join(root, 'Final2', '.cache'), { 'n.md': 'x' });
  await put(path.join(root, 'Final2', 'Lone'), { 'M00 - D.md': 'x' });
  const r = await detectOutputs(root, [{ path: 'Final2/Marketing', standard: 'course' }, { path: 'Final2', standard: 'course' }]);
  assert.deepEqual(r.outputs.map((o) => o.path), ['Final2/Marketing', 'Final2', 'Final2/DPV', 'Final2/Ecommerce', 'Final2/Lone']);
  assert.deepEqual(r.expanded, ['Final2/DPV', 'Final2/Ecommerce', 'Final2/Lone']);
  assert.ok(r.outputs.every((o) => o.standard === 'course'));
  assert.equal(r.detected, false);
  await rm(root, { recursive: true });
});

test('the planning prompt asks for one output per subject', () => {
  assert.match(PLANNING_PROMPT, /ONE OUTPUT PER SUBJECT/);
});

// ---------------------------------------------------------------- C4: no link skipped silently

test('every address in a request is found once, without trailing punctuation', () => {
  const text = 'Make it from https://a.example/x?y=1, and (https://b.example/p), also https://a.example/x?y=1. Then https://c.example/.\nNot a link: example.com';
  assert.deepEqual(urlsIn(text), ['https://a.example/x?y=1', 'https://b.example/p', 'https://c.example/']);
  assert.deepEqual(urlsIn('no links here'), []);
  assert.deepEqual(urlsIn('http://'), []);
});

test('planning puts every URL of the request in ## Sources as unvisited, and they survive the checklist being written', async () => {
  const d = await jobsDir();
  await beginPlanning(d, ID, 'Build the course from https://one.example/a and https://two.example/b');
  let job = await readJob(d, ID);
  assert.deepEqual(job.sources.map((s) => [s.url, s.state]), [['https://one.example/a', 'unvisited'], ['https://two.example/b', 'unvisited']]);
  await startJob(d, ID, { title: 'Course', items: ['Read https://one.example/a', 'Write it'] }); // The model writes the checklist in planning.
  job = await readJob(d, ID);
  assert.equal(job.sources.length, 2);
  assert.deepEqual(sourceCounts(job.sources).unvisited.length, 2);
  assert.equal(unansweredBlocked(job.sources).length, 0, 'unvisited is not blocked');
  assert.match(await jobSummary(d, ID), /Not visited yet: https:\/\/one\.example\/a, https:\/\/two\.example\/b/);
  await rm(path.dirname(d), { recursive: true });
});

test('ticking a checklist item that names a source does not change its state', async () => {
  const d = await jobsDir();
  await beginPlanning(d, ID, 'Use https://one.example/a');
  await startJob(d, ID, { title: 'T', items: ['Read https://one.example/a'] });
  await tickItem(d, ID, 'Read https://one.example/a');
  assert.equal((await readJob(d, ID)).sources[0].state, 'unvisited');
  await addItems(d, ID, ['more']);
  assert.equal((await readJob(d, ID)).sources[0].state, 'unvisited');
  await rm(path.dirname(d), { recursive: true });
});

test('C13 fails while any source is still unvisited, in every output, whatever the reviewer said', () => {
  const results = [
    { id: 'Marketing/C12', status: 'pass', file: '', gap: '', fix: '' },
    { id: 'Marketing/C13', status: 'pass', file: '', gap: '', fix: '' },
    { id: 'DPV/C13', status: 'pass', file: '', gap: '', fix: '' },
    { id: 'C13', status: 'pass', file: '', gap: '', fix: '' },
  ];
  const sources = [{ url: 'https://a.example/x', state: 'unvisited' }, { url: 'https://b.example/y', state: 'open' }];
  const out = failUnvisited(results, sources);
  assert.deepEqual(out.map((r) => r.status), ['pass', 'fail', 'fail', 'fail']);
  assert.match(out[1].gap, /1 source was never visited: https:\/\/a\.example\/x/);
  assert.equal(failUnvisited(results, [{ url: 'https://b.example/y', state: 'open' }]), results, 'nothing unvisited: unchanged');
});

test('the probe opens each unvisited address once and classifies it; a sign-in page becomes needs-login', async () => {
  const sources = [
    { url: 'https://pub.example/page', state: 'unvisited', note: '' },
    { url: 'https://school.sharepoint.example/doc', state: 'unvisited', note: '' },
    { url: 'https://seen.example/', state: 'open', note: 'read' },
    { url: 'https://down.example/', state: 'unvisited', note: 'probe failed: the browser-full connector is not running' },
  ];
  assert.deepEqual(sources.map(needsProbe), [true, true, false, false]);
  const pages = {
    'https://pub.example/page': { status: 'ok', result: `### Page state\n- Page URL: https://pub.example/page\n${'A long article. '.repeat(120)}` },
    'https://school.sharepoint.example/doc': { status: 'ok', result: '- Page URL: https://login.microsoftonline.com/common/oauth2/authorize\nSign in to your account' },
  };
  const visited = [];
  const states = {};
  const probed = await probeSources(sources, {
    visit: async (url) => { visited.push(url); return pages[url]; },
    record: async (url, seen) => { states[url] = classify(url, 0, finalUrlOf(seen.result), seen.result); },
  });
  assert.deepEqual(probed, ['https://pub.example/page', 'https://school.sharepoint.example/doc']);
  assert.deepEqual(visited, probed, 'once each, and not the open or failed ones');
  assert.deepEqual(states, { 'https://pub.example/page': 'open', 'https://school.sharepoint.example/doc': 'needs-login' });
});

test('with the browser connector down, the address stays unvisited (probe failed) and is not probed again', async () => {
  const d = await jobsDir();
  await beginPlanning(d, ID, 'Read https://one.example/a');
  const seen = [];
  const run = async () => probeSources((await readJob(d, ID)).sources, {
    visit: async () => ({ status: 'down', result: 'the browser-full connector is not running' }),
    record: async (url, v) => { seen.push(url); await upsertSource(d, ID, { url, state: 'unvisited', note: `probe failed: ${v.result}` }); },
  });
  assert.equal((await run()).length, 1);
  const job = await readJob(d, ID);
  assert.equal(job.sources[0].state, 'unvisited');
  assert.match(job.sources[0].note, /^probe failed/);
  assert.equal((await run()).length, 0, 'the second round does not probe it again');
  assert.equal(seen.length, 1);
  await rm(path.dirname(d), { recursive: true });
});

test('the job strip shows the wait and the next try', () => {
  const at = new Date(2026, 10, 20, 2, 15).getTime();
  const line = jobLine({ title: 'Course', state: 'working', done: 1, total: 3, next: ['x'], wait: waitView({ kind: 'writer', next: at }) });
  assert.match(line, /Waiting for a writer, next try 02:15/);
  assert.doesNotMatch(jobLine({ title: 'Course', state: 'working', done: 1, total: 3, next: [] }), /next try/);
});
