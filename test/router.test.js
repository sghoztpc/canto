import test from 'node:test';
import assert from 'node:assert/strict';
import { answersQuestion, heuristic, manySources, parseRoute, routerMessage, ROUTER_SYSTEM } from '../lib/router.js';
import { stripDsml } from '../lib/apiproviders.js';
import { LADDER, apiReasoningEffort, capEffort, classOf, effortPrompt } from '../lib/levels.js';

const stepOf = (text, extra = {}) => heuristic({ text, ...extra }).step;

test('the ladder: 7 steps from Light Low to Heavy High, never past Opus High', () => {
  assert.equal(LADDER.length, 7);
  assert.deepEqual([LADDER[0].cls, LADDER[0].effort], ['light', 'low']);
  assert.deepEqual([LADDER[6].cls, LADDER[6].effort], ['heavy', 'high']);
  assert.ok(!LADDER.some((s) => s.effort === 'xhigh' || s.effort === 'max'));
  assert.equal(capEffort('xhigh'), 'high');
  assert.equal(capEffort('max'), 'high');
  assert.equal(capEffort('low'), 'low');
  assert.equal(capEffort('nonsense'), 'medium');
});

test('the free check settles clear requests by their words', () => {
  assert.equal(stepOf('hi'), 1);
  assert.equal(stepOf('thanks, that works'), 1);
  assert.equal(stepOf('what is the capital of France?'), 2);
  // Found by a live test: a topic word made this a coding task.
  assert.equal(stepOf('what does len() do in Python?'), 2);
  assert.equal(stepOf('fix the typo in grades.py'), 3);
  assert.equal(stepOf('write a python function that removes duplicates from a list, explain how it works line by line, and say when a set would be a better choice'), 4);
  const long = `Design a plan to refactor the whole app into modules. ${'Consider each part carefully. '.repeat(70)}`;
  assert.deepEqual([heuristic({ text: long }).step, heuristic({ text: long }).sure], [7, true]);
});

test('unclear requests are left to the router model, with a guess in case it fails', () => {
  const d = heuristic({ text: 'Design a plan to refactor this app into modules, with trade-offs' });
  assert.equal(d.sure, false);
  assert.equal(d.step, 6);
  assert.equal(d.cls, 'heavy');
});

test('plan mode is step 7 (Opus High) for work, not for a plain question; checking a plan is step 4', () => {
  const plan = heuristic({ text: 'Build me a script that renames my photos by date and sorts them into folders', mode: 'plan' });
  assert.deepEqual([plan.step, plan.cls, plan.effort, plan.sure], [7, 'heavy', 'high', true]);
  const question = heuristic({ text: 'what is the latest version of Python?', mode: 'plan' });
  assert.equal(question.step, 2);
  assert.match(question.why, /nothing to plan/);
  const check = heuristic({ text: 'The plan is approved.', approvePlan: true });
  assert.deepEqual([check.step, check.cls, check.effort], [4, 'standard', 'medium']);
});

test('the router model answer is read safely', () => {
  const r = parseRoute('{"step": 6, "why": "architecture across files"}');
  assert.deepEqual([r.step, r.cls, r.effort, r.why], [6, 'heavy', 'medium', 'architecture across files']);
  assert.equal(parseRoute('Sure!\n```json\n{"step":1,"why":"greeting"}\n```').cls, 'light');
  assert.equal(parseRoute('{"step": 8}'), null);
  assert.equal(parseRoute('{"step": 2.5}'), null);
  assert.equal(parseRoute('no json here'), null);
  assert.match(ROUTER_SYSTEM, /7\. planning, architecture/);
  assert.match(routerMessage('x'.repeat(5000), { folder: true, attachments: 2 }), /^\[The assistant is working in a folder of files\.\] \[2 file\(s\) attached\.\] Request:\nx{2000}$/);
});

test('every provider\'s models map onto the three classes', () => {
  assert.deepEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'].map((m) => classOf('claude', m)), ['light', 'standard', 'heavy']);
  assert.deepEqual(['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-pro-preview'].map((m) => classOf('gemini', m)), ['light', 'standard', 'heavy']);
  assert.deepEqual(['deepseek-flash', 'deepseek-v4-pro'].map((m) => classOf('api-deepseek', m)), ['standard', 'heavy']);
  assert.equal(classOf('omniroute', 'openrouter/liquid/lfm-3-1.7b:free'), 'light');
  assert.equal(classOf('omniroute', 'openrouter/google/gemma-4-31b-it:free'), 'standard');
  assert.equal(classOf('omniroute', 'openrouter/nvidia/nemotron-3-ultra-550b-a55b:free'), 'heavy');
  assert.equal(classOf('omniroute', 'openrouter/recursive/flint-v1.0:free'), 'standard');
});

test('effort reaches models other than Claude as a setting and as written rules', () => {
  assert.equal(apiReasoningEffort('xhigh'), 'high');
  assert.equal(apiReasoningEffort('low'), 'low');
  assert.equal(effortPrompt('claude', 'high'), '', 'Claude has its own effort setting');
  assert.match(effortPrompt('api-deepseek', 'low'), /Effort for this reply: low\. Answer directly and briefly/);
  assert.match(effortPrompt('gemini', 'high'), /check your result against the request/);
  assert.match(effortPrompt('omniroute', 'xhigh'), /Effort for this reply: extra\./);
});

test('a long piece of writing is heavy work, however it is asked', () => {
  const essay = heuristic({ text: 'alright....write me a 10000 words essay about this academic topic: life, death and suiside. You can use this youtube playlist for bone structure: https://youtube.com/playlist?list=PL1' });
  assert.equal(essay.cls, 'heavy');
  assert.match(essay.why, /long piece of writing \(about 10,000 words\)/);
  assert.equal(heuristic({ text: 'write a 3,000-word report on inflation' }).cls, 'heavy');
  assert.equal(heuristic({ text: 'write a 5k words story' }).cls, 'heavy');
  assert.equal(heuristic({ text: 'summarise this in 200 words' }).cls, 'standard'); // Short stays as it was.
});

test('answers to the assistant\'s questions keep the turn before\'s grade', () => {
  const asked = 'Answer the 6 questions below.\n1. Is this for a class or your own study?\n2. Which view?';
  assert.equal(answersQuestion(asked, '1. Own study\n2. neutral summary\n3. lecture + classic texts'), true);
  assert.equal(answersQuestion(asked, 'go'), true);
  // The turn before asked nothing: a new short message is graded by itself.
  assert.equal(answersQuestion('Done. The essay is in your vault.', 'thanks'), false);
  // A long new request is not an answer.
  assert.equal(answersQuestion(asked, 'word '.repeat(200)), false);
  assert.equal(answersQuestion(asked, '   '), false);
});

test('the grader is told that a lot of reading can split into parts', () => {
  assert.match(ROUTER_SYSTEM, /playlist/);
});

test('DSML markup that is not a call is stripped, and plain text stays', () => {
  assert.equal(stripDsml('<｜｜DSML｜｜ calls>'), '');
  assert.equal(stripDsml('Fixed it. <｜DSML｜function_calls>\n</｜DSML｜function_calls>'), 'Fixed it.');
  assert.equal(stripDsml('no markup here'), 'no markup here');
});

test('many sources start a team by the words', () => {
  assert.equal(manySources('write an essay. You can use this youtube playlist: https://youtube.com/playlist?list=PLEA18FAF1AD9047B0&si=x'), 3);
  assert.equal(manySources('compare https://a.com/x https://b.com/y'), 2);
  assert.equal(manySources('a b c d e: https://1.com https://2.com https://3.com https://4.com https://5.com'), 4);
  assert.equal(manySources('summarise all the transcripts in this folder'), 3);
  assert.equal(manySources('write me an essay about death'), 1);
  assert.equal(manySources('read https://a.com/x'), 1);
});
