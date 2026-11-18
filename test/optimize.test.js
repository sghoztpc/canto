import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeBlocks, claudeJsonInput } from '../lib/providers.js';
import { OLD_RESULT_LIMIT, buildSystemPrompt, toModelMessages, trimOldResult } from '../lib/markers.js';
import { searchSkills } from '../lib/skills.js';

const texts = (blocks) => blocks.map((b) => b.text);

test('a longer chat keeps every earlier block the same, so the cache can reuse it', () => {
  const first = [{ role: 'user', text: 'read a.txt' }, { role: 'assistant', text: '<tool_call>…</tool_call>' }, { role: 'user', text: '<tool_result>AAA</tool_result>' }];
  const second = [...first, { role: 'assistant', text: 'It says AAA.' }, { role: 'user', text: 'thanks' }];
  const a = texts(claudeBlocks(first));
  const b = texts(claudeBlocks(second));
  assert.deepEqual(b.slice(0, a.length), a);
  assert.equal(b.length, a.length + 2);
  assert.match(a[0], /conversation so far/);
  assert.equal(a.at(-1), 'User: <tool_result>AAA</tool_result>');
});

test('a single message goes in as it is, and a file sits before its own message', () => {
  assert.deepEqual(texts(claudeBlocks([{ role: 'user', text: 'hi' }])), ['hi']);
  const image = { name: 'p.png', kind: 'image', mime: 'image/png', base64: 'QUJD' };
  const blocks = claudeBlocks([{ role: 'user', text: 'one' }, { role: 'assistant', text: 'ok' }, { role: 'user', text: 'look', attachments: [image] }]);
  assert.deepEqual(blocks.map((b) => b.type), ['text', 'text', 'text', 'text', 'image', 'text']);
  assert.equal(blocks.at(-1).text, 'User: look');
  const sent = JSON.parse(claudeJsonInput([{ role: 'user', text: 'hi' }]));
  assert.equal(sent.message.content[0].text, 'hi');
});

test('long results from earlier turns are cut, and this turn is sent whole', () => {
  const long = 'x'.repeat(OLD_RESULT_LIMIT * 3);
  const tool = (result) => ({ t: 'tool', name: 'read_file', args: { path: 'a' }, status: 'ok', result });
  const chat = [
    { role: 'user', parts: [{ t: 'text', text: 'first' }] },
    { role: 'assistant', parts: [tool(long), { t: 'text', text: 'done' }] },
    { role: 'user', parts: [{ t: 'text', text: 'second' }] },
    { role: 'assistant', parts: [tool(long)] },
  ];
  const whole = toModelMessages(chat);
  const cut = toModelMessages(chat, new Map(), { trimOld: true });
  assert.deepEqual(cut.map((m) => m.role), whole.map((m) => m.role));
  // [0] first, [1] the tool call, [2] its result plus the next user message.
  assert.ok(cut[2].text.length < 2200, 'the earlier result is short');
  assert.match(cut[2].text, /left out to save tokens/);
  assert.equal(cut.at(-1).text, whole.at(-1).text, 'the current turn is untouched');
  assert.equal(trimOldResult('short'), 'short');
  // A step later in the same turn sends the same text for everything already sent.
  const later = toModelMessages([...chat.slice(0, 3), { role: 'assistant', parts: [tool(long), tool('more')] }], new Map(), { trimOld: true });
  assert.equal(later[2].text, cut[2].text);
});

test('skills are found by name first, then description', () => {
  const items = [
    { command: 'plan-writing', name: 'plan-writing', description: 'Write a structured plan.', group: 'Your skills' },
    { command: 'study-plan', name: 'study-plan', description: 'Build a study schedule for an exam.', group: 'study-desk' },
    { command: 'seaborn', name: 'seaborn', description: 'Statistical charts in Python.', group: 'Your skills' },
    { command: 'exam-helper', name: 'exam-helper', description: 'Plan revision before a test.', group: 'Your skills' },
  ];
  assert.deepEqual(searchSkills(items, 'study plan exam').map((s) => s.command), ['study-plan', 'exam-helper', 'plan-writing']);
  assert.deepEqual(searchSkills(items, '   '), []);
  assert.deepEqual(searchSkills(items, 'kubernetes'), []);
});

test('the prompt offers skills and working rules only when they are on', () => {
  const themes = [{ id: 'ember', name: 'Ember', desc: 'warm' }];
  const plain = buildSystemPrompt(themes, 'ember', {});
  assert.doesNotMatch(plain, /find_skill|Working rules/);
  const on = buildSystemPrompt(themes, 'ember', { autoSkills: 317, lean: true });
  assert.match(on, /the user has 317 skills/);
  assert.match(on, /find_skill \{"query"/);
  assert.match(on, /Working rules/);
  assert.match(on, /<tool_call>/, 'the tool format is explained even without a folder');
});
