// The "continue" loop: a model read many files, ran out of steps, and after each "continue" its
// reading was cut short, so it read everything again and never wrote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTINUE, trimLine, toModelMessages, OLD_RESULT_LIMIT } from '../lib/markers.js';
import { markerFromCall, cleanArgs } from '../lib/apiproviders.js';

const user = (text) => ({ role: 'user', parts: [{ t: 'text', text }] });
const reply = (result) => ({ role: 'assistant', parts: [{ t: 'tool', name: 'read_file', args: { path: 'a.md' }, status: 'ok', result }] });
const big = 'x'.repeat(OLD_RESULT_LIMIT * 5);

test('CONTINUE matches continue messages, with spaces and Vietnamese', () => {
  for (const t of ['continue', 'ok continue', 'Okay, go on.', 'tiếp tục', 'continue !']) assert.ok(CONTINUE.test(t), t);
  assert.ok(!CONTINUE.test('continue with the marketing course only'));
});

test('a "continue" keeps the trim line at the request it continues', () => {
  const chat = [user('read all the files and write courses'), reply(big), user('continue'), reply(big), user('continue')];
  assert.equal(trimLine(chat), 0);
  const sent = toModelMessages(chat, new Map(), { trimOld: true });
  const results = sent.filter((m) => m.text.startsWith('<tool_result'));
  assert.equal(results.length, 2);
  for (const r of results) assert.ok(r.text.length > big.length, 'read results stay whole');
});

test('a new request still trims what came before it', () => {
  const chat = [user('read the files'), reply(big), user('now something else')];
  assert.equal(trimLine(chat), 2);
  const sent = toModelMessages(chat, new Map(), { trimOld: true });
  assert.ok(sent.find((m) => m.text.startsWith('<tool_result')).text.length < 2000);
});

test('tool arguments beside the name are kept', () => {
  const marker = markerFromCall(JSON.stringify({ name: 'run_command', command: 'dir' }));
  assert.deepEqual(JSON.parse(marker.slice(11, -12)), { name: 'run_command', args: { command: 'dir' } });
});

test('a Windows path with lone backslashes still parses', () => {
  const raw = '{"name": "run_command", "args": {"command": "Get-ChildItem C:\\Users\\LazyMoon"}}';
  const marker = markerFromCall(raw);
  assert.ok(marker, 'not null');
  assert.equal(JSON.parse(marker.slice(11, -12)).args.command, 'Get-ChildItem C:\\Users\\LazyMoon');
  assert.deepEqual(cleanArgs('{"command": "dir C:\\Temp"}'), { command: 'dir C:\\Temp' });
});
