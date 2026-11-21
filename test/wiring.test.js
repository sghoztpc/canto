// The logic that used to sit inside server.js, now in lib/ with its dependencies passed in (2026-11-22, written
// before the code moved): the reviewer chain, the outline guard, the learned-order record, the vision step, the
// dead-model lists and OmniRoute's usage chunk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeChain, listsFromSettings } from '../lib/reviewers.js';
import { holdModule, roundOutcome, classRankOf } from '../lib/jobguards.js';
import { describeWith, looksLikeRefusal, imageMime } from '../lib/vision.js';
import { usageFromChunk } from '../lib/omniroute.js';

const cand = (provider, model) => ({ provider, model, entry: `${provider}:${model}`, effort: null });
const ok = (checks, usage = { calls: 1, input: 10, output: 5 }) => ({ ok: true, checks, usage });
const chk = (id, status, gap = '') => ({ id, status, gap, fix: status === 'fail' ? 'f' : '', file: '' });
const wanted = [{ id: 'C16' }, { id: 'C17' }];

test('judgeChain: the first usable reviewer judges, and a failed check goes to a different second reviewer', async () => {
  const calls = [];
  const review = async (c, todo) => {
    calls.push(`${c.model}:${todo.map((t) => t.id).join(',')}`);
    return c.model === 'a' ? ok([chk('C16', 'fail', 'thin'), chk('C17', 'pass')]) : ok([chk('C16', 'pass')]);
  };
  const r = await judgeChain({ ready: [cand('p', 'a'), cand('p', 'b')], skipped: [], review, checks: wanted });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, ['a:C16,C17', 'b:C16']); // the second one is asked only about the fail
  assert.equal(r.checks.find((c) => c.id === 'C16').status, 'uncertain'); // b passed what a failed
  assert.equal(r.checks.find((c) => c.id === 'C17').status, 'pass');
  assert.equal(r.reviewer.model, 'a');
  assert.equal(r.second.model, 'b');
  assert.equal(r.noSecond, '');
  assert.equal(r.usage.calls, 2);
  assert.deepEqual(Object.keys(r.models), ['p:a', 'p:b']);
});

test('judgeChain: a failing first reviewer hands over to the next, and is remembered in `avoid`', async () => {
  const avoid = new Set();
  const review = async (c) => (c.model === 'a' ? { ok: false, error: 'limit', checks: [], usage: {} } : ok([chk('C16', 'pass')]));
  const r = await judgeChain({ ready: [cand('p', 'a'), cand('p', 'b')], skipped: [], review, checks: wanted, avoid });
  assert.equal(r.reviewer.model, 'b');
  assert.ok(avoid.has('p:a'));
  // The next call in the same review skips the one that failed, and never skips all of them.
  const again = await judgeChain({ ready: [cand('p', 'a'), cand('p', 'b')], skipped: [], review, checks: wanted, avoid });
  assert.equal(again.reviewer.model, 'b');
  const all = await judgeChain({ ready: [cand('p', 'a')], skipped: [], review: async () => ok([chk('C16', 'pass')]), checks: wanted, avoid });
  assert.equal(all.ok, true);
});

test('judgeChain: nothing ready, everything failing, and a missing or broken second reviewer say why', async () => {
  const none = await judgeChain({ ready: [], skipped: [{ entry: 'codex:x', why: 'quota' }], review: async () => ok([]), checks: wanted });
  assert.equal(none.ok, false);
  assert.match(none.error, /No reviewer/);
  const bad = await judgeChain({ ready: [cand('p', 'a'), cand('p', 'b')], skipped: [], review: async () => ({ ok: false, error: 'boom', checks: [], usage: {} }), checks: wanted });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'boom');
  const solo = await judgeChain({ ready: [cand('p', 'a')], skipped: [{ entry: 'codex:x', why: 'its quota is used up' }], review: async () => ok([chk('C16', 'fail', 'g')]), checks: wanted });
  assert.match(solo.noSecond, /no second reviewer can run \(codex:x: its quota is used up\)/);
  assert.equal(solo.checks[0].status, 'fail'); // a lone reviewer's fail stays a fail
  const flaky = await judgeChain({ ready: [cand('p', 'a'), cand('p', 'b')], skipped: [], review: async (c) => (c.model === 'a' ? ok([chk('C16', 'fail', 'g')]) : { ok: false, error: 'nope', checks: [], usage: {} }), checks: wanted });
  assert.match(flaky.noSecond, /second reviewer gave no usable answer \(p:b: nope\)/);
  assert.equal(flaky.checks[0].status, 'fail');
  const clean = await judgeChain({ ready: [cand('p', 'a'), cand('p', 'b')], skipped: [], review: async () => ok([chk('C16', 'pass')]), checks: wanted });
  assert.equal(clean.noSecond, 'nothing failed');
});

test('listsFromSettings: team and role lists, arrays only', () => {
  const lists = listsFromSettings({ team: { main: 'auto:auto', light: ['a:b'], standard: ['c:d'] }, roles: { writer: ['e:f'], reviewer: 'nope' } });
  assert.deepEqual(lists, { 'team.light': ['a:b'], 'team.standard': ['c:d'], 'roles.writer': ['e:f'] });
  assert.deepEqual(listsFromSettings({}), {});
});

const courseJob = { state: 'working', outputs: [{ path: 'C', standard: 'course' }] };
const MAP_WITH = '## Units\n| Unit | Module | Note |\n|---|---|---|\n| L1 | M01 | |\n';

test('holdModule: only a NEW module of a working course job, before the Units table', () => {
  const base = { job: courseJob, name: 'M01 - Intro.md', exists: false, mapText: null };
  assert.equal(holdModule(base), true); // no map yet
  assert.equal(holdModule({ ...base, mapText: '# Map\n## Modules\n' }), true); // a map without the table
  assert.equal(holdModule({ ...base, mapText: MAP_WITH }), false); // the table exists
  assert.equal(holdModule({ ...base, exists: true }), false); // a file that exists may be edited
  assert.equal(holdModule({ ...base, name: 'Cheat Sheet.md' }), false); // not a module
  assert.equal(holdModule({ ...base, name: '00 - Course Map.md' }), false);
  assert.equal(holdModule({ ...base, job: { ...courseJob, state: 'planning' } }), false); // planning has its own rule
  assert.equal(holdModule({ ...base, job: { state: 'working', outputs: [{ path: 'x', standard: 'essay' }] } }), false);
  assert.equal(holdModule({ ...base, job: null }), false);
});

test('roundOutcome: the pass rate of a round goes to the writers that worked in it', () => {
  const card = { round: 2, checks: [{ status: 'pass' }, { status: 'pass' }, { status: 'fail' }, { status: 'uncertain' }] };
  const lines = [
    { role: 'writer', round: 2, model: 'codex:sol' }, { role: 'writer', round: 2, model: 'codex:sol' }, { role: 'writer', round: 1, model: 'codex:old' },
    { role: 'reviewer', round: 2, model: 'claude:opus' }, { role: 'writer', round: 2, model: 'claude:opus' },
  ];
  assert.deepEqual(roundOutcome(card, lines), { writers: ['codex:sol', 'codex:sol', 'claude:opus'], rate: 0.5 });
  assert.equal(roundOutcome(card, []), null); // nobody worked
  assert.equal(roundOutcome({ round: 1, checks: [] }, lines), null); // nothing to score
});

test('classRankOf: heavy 3, standard 2, light 1, unknown 2', () => {
  const team = { light: ['a:x'], standard: ['b:y'], heavy: ['c:z'] };
  assert.deepEqual([classRankOf(team, 'a', 'x'), classRankOf(team, 'b', 'y'), classRankOf(team, 'c', 'z'), classRankOf(team, 'q', 'q'), classRankOf(null, 'a', 'x')], [1, 2, 3, 2, 2]);
  assert.equal(classRankOf({ light: ['a:x'], heavy: ['a:x'] }, 'a', 'x'), 3);
});

test('vision: refusals are not descriptions, and only real image types are read', () => {
  assert.equal(looksLikeRefusal("I can't view images in this chat."), true);
  assert.equal(looksLikeRefusal('Unable to access the attachment.'), true);
  assert.equal(looksLikeRefusal('No image was attached to your message.'), true);
  assert.equal(looksLikeRefusal('Visible text: Merge keys. Chart: a bar chart with four bars.'), false);
  assert.equal(imageMime('x/chart.PNG'), 'image/png');
  assert.equal(imageMime('slide.jpeg'), 'image/jpeg');
  assert.equal(imageMime('doc.pdf'), null);
});

test('describeWith: the first model that really describes wins; refusals and errors move on; none throws', async () => {
  const ready = [cand('codex', 'a'), cand('claude', 'b'), cand('api-x', 'c')];
  const stream = (replies) => async function* (c) {
    const r = replies[c.model];
    if (r instanceof Error) throw r;
    yield r;
  };
  const text = await describeWith({ ready, stream: stream({ a: "I can't see the image.", b: 'Visible text: Hello world slide. Chart: four bars of different heights.' }) });
  assert.match(text, /four bars/);
  assert.match(text, /\(claude:b\)$/);
  const skipped = [];
  const viaError = await describeWith({ ready, stream: stream({ a: new Error('limit'), b: 'A long enough description of the figure on this slide.' }), onError: (c, e) => skipped.push(`${c.model}:${e.message}`) });
  assert.match(viaError, /\(claude:b\)$/);
  assert.deepEqual(skipped, ['a:limit']);
  // api-x is not asked: only Codex and Claude read images.
  await assert.rejects(describeWith({ ready, stream: stream({ a: 'short', b: "Unable to view this." }) }), /no model on the writer list that reads images/);
  await assert.rejects(describeWith({ ready: [], stream: stream({}) }), /no model on the writer list that reads images/);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(describeWith({ ready, signal: aborted.signal, stream: stream({ a: new Error('stopped') }) }), /stopped/);
});

test('usageFromChunk: OmniRoute counts, cached tokens split out', () => {
  assert.deepEqual(usageFromChunk({ usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 600 } } }), { calls: 1, input: 400, cacheRead: 600, cacheWrite: 0, output: 50 });
  assert.deepEqual(usageFromChunk({ usage: { prompt_tokens: 10, completion_tokens: 2 } }), { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 2 });
  assert.equal(usageFromChunk({ choices: [] }), null);
  assert.equal(usageFromChunk(null), null);
  assert.deepEqual(usageFromChunk({ usage: { prompt_tokens: 5, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 9 } } }).input, 0); // never negative
});
