import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BLOCKED_STATES, ANSWERS, unansweredBlocked, blockerItems, buttonsFor, blockerKey, shouldPostCard, blockerCard, cardText, lastCardKey,
  checkMentionsSource, markSkipped, applySkips, allSkipped, resolvedForDone, retryItems, answerLines, checksAfterSkip, afterAnswer,
} from '../lib/blockers.js';
import { startJob, upsertSource, setAnswer, readJob, jobSummary, recordReview, updateScorecardChecks, parseJob, formatJob, setLocked } from '../lib/jobs.js';
import { decideAfterReview } from '../lib/jobloop.js';
import { canMove } from '../lib/jobstate.js';
import { ToolError } from '../lib/tools.js';

const src = (url, state, answer = '') => ({ url, state, note: '', answer });

// ---------------------------------------------------------------- the card

test('the card lists each unanswered blocked source with the buttons its state allows', () => {
  const sources = [
    src('https://x.sharepoint.com/a', 'needs-login'),
    src('https://docs.example/b', 'no-permission'),
    src('https://shop.example/c', 'bot-wall'),
    src('https://old.example/d', 'gone'),
    src('https://ok.example/e', 'open'),
    src('https://img.example/f', 'unreadable'), // Goes to OCR, not to the user.
    src('https://done.example/g', 'needs-login', 'skip'),
  ];
  const items = blockerItems(sources);
  assert.deepEqual(items.map((i) => i.url), ['https://x.sharepoint.com/a', 'https://docs.example/b', 'https://shop.example/c', 'https://old.example/d']);
  assert.deepEqual(items[0].buttons, ['signin', 'dropped', 'skip']); // Only a sign-in can be done in a window.
  for (const item of items.slice(1)) assert.deepEqual(item.buttons, ['dropped', 'skip'], item.state);
  assert.match(items[0].reason, /sign-in/);
  assert.match(items[1].reason, /permission/);
  assert.match(items[2].reason, /bot/);
  assert.match(items[3].reason, /exist/);
  assert.deepEqual(BLOCKED_STATES, ['needs-login', 'no-permission', 'bot-wall', 'gone']);
  assert.deepEqual(buttonsFor('needs-login'), ['signin', 'dropped', 'skip']);
});

test('the card is a message part with the drop folder path, and its text says what to do', () => {
  const card = blockerCard([src('https://a.example/1', 'needs-login'), src('https://b.example/2', 'bot-wall')], 'D:\\data\\jobs\\c\\drop');
  assert.equal(card.t, 'blockers');
  assert.equal(card.drop, 'D:\\data\\jobs\\c\\drop');
  assert.equal(card.items.length, 2);
  assert.ok(card.items.every((i) => i.answer === ''));
  assert.match(cardText(card), /2 sources are blocked/);
  assert.match(cardText(card), /D:\\data\\jobs\\c\\drop/);
  assert.match(cardText(blockerCard([src('https://a.example/1', 'gone')], '/drop')), /1 source is blocked and Canto cannot open it/);
});

test('the same set of blocked sources is not posted twice; a changed set is', () => {
  const a = src('https://a.example/1', 'needs-login');
  const b = src('https://b.example/2', 'bot-wall');
  const first = blockerCard([a, b], '/drop');
  assert.equal(shouldPostCard(blockerItems([a, b]), ''), true);
  assert.equal(shouldPostCard(blockerItems([a, b]), first.key), false); // Same set: no second card.
  assert.equal(shouldPostCard(blockerItems([b, a]), first.key), false); // Order does not matter.
  assert.equal(shouldPostCard(blockerItems([a]), first.key), true); // Fewer sources: a different set.
  assert.equal(shouldPostCard(blockerItems([a, b, src('https://c.example/3', 'gone')]), first.key), true); // A new one.
  assert.equal(shouldPostCard(blockerItems([src('https://a.example/1', 'needs-login', 'skip')]), first.key), false); // Nothing unanswered.
  assert.equal(shouldPostCard([], ''), false);
  assert.equal(blockerKey(blockerItems([a, b])), blockerKey(blockerItems([b, a])));
});

test('the last card key is read from the chat, so a restart does not post it again', () => {
  const card = blockerCard([src('https://a.example/1', 'needs-login')], '/drop');
  const messages = [
    { role: 'user', parts: [{ t: 'text', text: 'go' }] },
    { role: 'assistant', parts: [{ t: 'text', text: 'card' }, card] },
    { role: 'assistant', parts: [{ t: 'text', text: 'later' }] },
  ];
  assert.equal(lastCardKey(messages), card.key);
  assert.equal(lastCardKey([{ role: 'user', parts: [] }]), '');
  assert.equal(lastCardKey(undefined), '');
  assert.equal(shouldPostCard(blockerItems([src('https://a.example/1', 'needs-login')]), lastCardKey(messages)), false);
});

// ---------------------------------------------------------------- answers in the job file

const ID = '123e4567-e89b-12d3-a456-426614174000';
const jobsDir = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'canto-blk-')), 'jobs');

test('an answer is recorded in the Sources line, and survives edits and the file', async () => {
  const d = await jobsDir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await upsertSource(d, ID, { url: 'https://a.example/1', state: 'needs-login', note: 'blocked; next: public > profile > drop' });
  await upsertSource(d, ID, { url: 'https://b.example/2', state: 'bot-wall' });
  await setAnswer(d, ID, 'https://a.example/1', 'skip');
  await setAnswer(d, ID, 'https://b.example/2', 'dropped');
  await setLocked(d, ID, ['M01.md']);
  const text = await readFile(path.join(d, `${ID}.md`), 'utf8');
  assert.match(text, /- https:\/\/a\.example\/1 \| needs-login \| blocked; next: public > profile > drop \[answer: skip\]/);
  assert.match(text, /- https:\/\/b\.example\/2 \| bot-wall \| \[answer: dropped\]|- https:\/\/b\.example\/2 \| bot-wall \| \[answer: dropped\]$/m);
  const job = await readJob(d, ID);
  assert.deepEqual(job.sources.map((s) => [s.url, s.answer, s.note]), [['https://a.example/1', 'skip', 'blocked; next: public > profile > drop'], ['https://b.example/2', 'dropped', '']]);
  assert.deepEqual(parseJob(formatJob(job)), job);
  await assert.rejects(() => setAnswer(d, ID, 'https://nowhere.example/', 'skip'), /not in the job/);
  await assert.rejects(() => setAnswer(d, ID, 'https://a.example/1', 'maybe'), ToolError);
  assert.deepEqual(ANSWERS, ['signed-in', 'dropped', 'skip']);
  await rm(path.dirname(d), { recursive: true });
});

test('a skip stays; a sign-in answer holds only while the source reads, else the user is asked again', async () => {
  const d = await jobsDir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await upsertSource(d, ID, { url: 'https://a.example/1', state: 'needs-login' });
  await upsertSource(d, ID, { url: 'https://b.example/2', state: 'needs-login' });
  await setAnswer(d, ID, 'https://a.example/1', 'skip');
  await setAnswer(d, ID, 'https://b.example/2', 'signed-in');
  // The model tries both again: a is blocked still, b is blocked still.
  await upsertSource(d, ID, { url: 'https://a.example/1', state: 'needs-login', note: 'blocked again' });
  await upsertSource(d, ID, { url: 'https://b.example/2', state: 'needs-login', note: 'blocked again' });
  let job = await readJob(d, ID);
  assert.equal(job.sources[0].answer, 'skip');
  assert.equal(job.sources[1].answer, ''); // The sign-in did not work: unanswered, so the card can come back.
  assert.deepEqual(unansweredBlocked(job.sources).map((s) => s.url), ['https://b.example/2']);
  // Signed in and it reads now: the answer stays as a record.
  await setAnswer(d, ID, 'https://b.example/2', 'signed-in');
  await upsertSource(d, ID, { url: 'https://b.example/2', state: 'open', note: 'resolved' });
  job = await readJob(d, ID);
  assert.deepEqual([job.sources[1].state, job.sources[1].answer], ['open', 'signed-in']);
  await rm(path.dirname(d), { recursive: true });
});

test('the model is told which sources were skipped, signed in to, or dropped', async () => {
  const sources = [src('https://a.example/1', 'needs-login', 'skip'), src('https://b.example/2', 'needs-login', 'signed-in'), src('https://c.example/3', 'bot-wall', 'dropped'), src('https://d.example/4', 'gone')];
  const lines = answerLines(sources);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^Skipped by the user \(do not use\): https:\/\/a\.example\/1\.$/);
  assert.match(lines[1], /^The user signed in \(try again now\): https:\/\/b\.example\/2\.$/);
  assert.match(lines[2], /put files in the drop folder \(read them now\): https:\/\/c\.example\/3\.$/);
  const d = await jobsDir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  for (const s of sources) { await upsertSource(d, ID, { url: s.url, state: s.state }); if (s.answer) await setAnswer(d, ID, s.url, s.answer); }
  const summary = await jobSummary(d, ID);
  assert.match(summary, /Skipped by the user \(do not use\): https:\/\/a\.example\/1/);
  assert.match(summary, /The user signed in \(try again now\): https:\/\/b\.example\/2/);
  assert.ok(summary.length <= 4000);
  await rm(path.dirname(d), { recursive: true });
});

test('signed-in and dropped answers make a "try again" checklist item; a skip does not', () => {
  const sources = [src('https://a.example/1', 'needs-login', 'signed-in'), src('https://b.example/2', 'bot-wall', 'dropped'), src('https://c.example/3', 'needs-login', 'skip'), src('https://d.example/4', 'needs-login')];
  assert.deepEqual(retryItems(sources), [
    'Try https://a.example/1 again (the user signed in)',
    'Try https://b.example/2 again (the user put the files in the drop folder)',
  ]);
  assert.deepEqual(retryItems([]), []);
});

// ---------------------------------------------------------------- skip: resolved for done

const blocked = (id, gap) => ({ id, status: 'blocked', file: '', gap, fix: '' });
const passed = (id) => ({ id, status: 'pass', file: '', gap: '', fix: '' });

test('a check that names the skipped source is matched by address, host or last path part', () => {
  const url = 'https://x.sharepoint.com/sites/neu/Shared%20Documents/Lecture%2005.pptx';
  assert.equal(checkMentionsSource({ gap: `Cannot verify: ${url} needs sign-in` }, url), true);
  assert.equal(checkMentionsSource({ gap: 'L5 (Lecture 05.pptx) is blocked' }, url), true);
  assert.equal(checkMentionsSource({ gap: 'the SharePoint at x.sharepoint.com is blocked' }, url), true);
  assert.equal(checkMentionsSource({ gap: 'Unit 3 is missing' }, url), false);
  assert.equal(checkMentionsSource({ gap: '' }, url), false);
  assert.equal(checkMentionsSource({ gap: 'x' }, 'not a url'), false);
});

test('skip: the checks the source blocked become skipped (resolved); others are untouched', () => {
  const checks = [passed('M/C01'), blocked('M/C13', 'L2 at https://a.example/slides needs sign-in'), blocked('M/C15', 'https://b.example/other is blocked'), { id: 'M/C05', status: 'fail', file: 'M01.md', gap: 'g', fix: 'f' }];
  const out = markSkipped(checks, 'https://a.example/slides');
  assert.deepEqual(out.map((c) => c.status), ['pass', 'skipped', 'blocked', 'fail']);
  assert.match(out[1].gap, /^blocked by user choice: L2 at/);
  assert.equal(out[1].fix, '');
  assert.equal(markSkipped(out, 'https://a.example/slides')[1].gap, out[1].gap); // Not prefixed twice.
});

test('when every blocked source is skipped, every blocked check is skipped', () => {
  const checks = [passed('C01'), blocked('C13', 'one of the sources is blocked'), blocked('C15', 'gaps not stated')];
  const sources = [src('https://a.example/1', 'needs-login', 'skip'), src('https://b.example/2', 'bot-wall', 'skip')];
  assert.equal(allSkipped(sources), true);
  assert.deepEqual(checksAfterSkip(checks, sources, 'https://a.example/1').map((c) => c.status), ['pass', 'skipped', 'skipped']);
  const some = [src('https://a.example/1', 'needs-login', 'skip'), src('https://b.example/2', 'bot-wall')];
  assert.equal(allSkipped(some), false);
  assert.deepEqual(checksAfterSkip(checks, some, 'https://a.example/1').map((c) => c.status), ['pass', 'blocked', 'blocked']); // Unmatched ones wait.
  assert.equal(allSkipped([]), false);
});

test('a later review: the reviewer still says blocked, and the skip is applied again', () => {
  const results = [passed('M/C01'), blocked('M/C13', 'https://a.example/slides needs a sign-in')];
  const out = applySkips(results, [src('https://a.example/slides', 'needs-login', 'skip')]);
  assert.deepEqual(out.map((c) => c.status), ['pass', 'skipped']);
  assert.deepEqual(applySkips(results, [src('https://a.example/slides', 'needs-login', 'signed-in')]).map((c) => c.status), ['pass', 'blocked']);
});

test('skipped counts as resolved for done: the review decides done, not asking', () => {
  assert.equal(resolvedForDone([passed('C01'), { ...blocked('C13', 'g'), status: 'skipped' }]), true);
  assert.equal(resolvedForDone([passed('C01'), blocked('C13', 'g')]), false);
  assert.equal(resolvedForDone([passed('C01'), { id: 'C05', status: 'fail', gap: 'g', fix: 'f' }]), false);
  assert.equal(resolvedForDone([]), false);
  const card = { round: 3, tokens: 1, stall: 0, checks: [passed('C01'), { ...blocked('C13', 'g'), status: 'skipped' }] };
  assert.deepEqual(decideAfterReview({ card }), { state: 'done', fixes: [] });
  assert.equal(decideAfterReview({ card: { ...card, checks: [passed('C01'), blocked('C13', 'g')] } }).state, 'asking');
});

test('the scorecard in the file keeps skipped checks, and the summary does not list them as open', async () => {
  const d = await jobsDir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await recordReview(d, ID, { results: [passed('M/C01'), blocked('M/C13', 'https://a.example/slides blocked')] });
  await updateScorecardChecks(d, ID, markSkipped((await readJob(d, ID)).scorecard.checks, 'https://a.example/slides'));
  const job = await readJob(d, ID);
  assert.deepEqual(job.scorecard.checks.map((c) => c.status), ['pass', 'skipped']);
  assert.doesNotMatch(await jobSummary(d, ID), /Failed or blocked checks/);
  assert.deepEqual(parseJob(formatJob(job)), job);
  await rm(path.dirname(d), { recursive: true });
});

// ---------------------------------------------------------------- the state moves after an answer

test('asking -> working when every blocked source is answered; -> done when all checks are resolved', () => {
  const checks = [passed('C01'), blocked('C13', 'https://a.example/1 blocked')];
  const waiting = [src('https://a.example/1', 'needs-login', 'signed-in'), src('https://b.example/2', 'bot-wall')];
  assert.deepEqual(afterAnswer({ state: 'asking', sources: waiting, checks }), { next: null, say: '' }); // One still unanswered.
  const answered = [src('https://a.example/1', 'needs-login', 'signed-in'), src('https://b.example/2', 'bot-wall', 'dropped')];
  const toWork = afterAnswer({ state: 'asking', sources: answered, checks });
  assert.equal(toWork.next, 'working');
  assert.match(toWork.say, /Trying the sources again/);
  const skippedAll = [src('https://a.example/1', 'needs-login', 'skip')];
  const resolved = [passed('C01'), { ...blocked('C13', 'g'), status: 'skipped' }];
  assert.equal(afterAnswer({ state: 'asking', sources: skippedAll, checks: resolved }).next, 'done');
  // Only a job that is asking moves; a working job just carries on.
  for (const state of ['working', 'planning', 'reviewing', 'done', 'stopped']) assert.equal(afterAnswer({ state, sources: answered, checks }).next, null, state);
  // The state machine allows both moves.
  assert.ok(canMove('asking', 'working') && canMove('asking', 'done'));
});
