import test from 'node:test';
import assert from 'node:assert/strict';
import { MarkerStream, parseToolCall, toModelMessages } from '../lib/markers.js';

function run(chunks) {
  const stream = new MarkerStream();
  const events = chunks.flatMap((c) => stream.feed(c)).concat(stream.flush());
  // Merge adjacent text so the assertions do not depend on chunk boundaries.
  return events.reduce((out, e) => {
    if (e.type === 'text' && out.at(-1)?.type === 'text') out.at(-1).text += e.text;
    else out.push({ ...e });
    return out;
  }, []);
}

test('plain text passes through', () => {
  assert.deepEqual(run(['hello ', 'world']), [{ type: 'text', text: 'hello world' }]);
});

test('marker in one chunk', () => {
  assert.deepEqual(run(['a[[set_theme:koi-pond]]b']), [
    { type: 'text', text: 'a' }, { type: 'theme', id: 'koi-pond' }, { type: 'text', text: 'b' },
  ]);
});

test('marker split at every possible position', () => {
  const full = 'before [[set_theme:honu-lagoon]] after';
  for (let i = 1; i < full.length; i++) {
    assert.deepEqual(run([full.slice(0, i), full.slice(i)]), [
      { type: 'text', text: 'before ' }, { type: 'theme', id: 'honu-lagoon' }, { type: 'text', text: ' after' },
    ], `split at ${i}`);
  }
});

test('picker marker', () => {
  assert.deepEqual(run(['Sure.\n[[open_', 'theme_picker]]']), [{ type: 'text', text: 'Sure.\n' }, { type: 'picker' }]);
});

test('ordinary brackets survive, including at the end of a stream', () => {
  assert.deepEqual(run(['a[0] and [[link]] and [']), [{ type: 'text', text: 'a[0] and [[link]] and [' }]);
});

test('an unterminated marker is released by flush', () => {
  assert.deepEqual(run(['x [[set_theme:ko']), [{ type: 'text', text: 'x [[set_theme:ko' }]);
});

test('stored parts round-trip to the original text', () => {
  const parts = [{ t: 'text', text: 'a\n' }, { t: 'theme', id: 'moonlit' }, { t: 'text', text: '\nb' }];
  assert.deepEqual(toModelMessages([{ role: 'assistant', parts }]), [{ role: 'assistant', text: 'a\n[[set_theme:moonlit]]\nb' }]);
});

const CALL = '<tool_call>{"name":"read_file","args":{"path":"a.txt"}}</tool_call>';

test('tool call split at every possible position', () => {
  const full = `Checking.\n${CALL}`;
  for (let i = 1; i < full.length; i++) {
    assert.deepEqual(run([full.slice(0, i), full.slice(i)]), [
      { type: 'text', text: 'Checking.\n' }, { type: 'tool_call', raw: '{"name":"read_file","args":{"path":"a.txt"}}' },
    ], `split at ${i}`);
  }
});

test('a marker inside a tool call stays in the tool call', () => {
  const raw = '{"name":"write_file","args":{"path":"a","content":"[[set_theme:koi-pond]]"}}';
  assert.deepEqual(run([`<tool_call>${raw}</tool_call>`]), [{ type: 'tool_call', raw }]);
});

test('a closing tag inside file content does not end the call', () => {
  const raw = JSON.stringify({ name: 'write_file', args: { path: 'a', content: 'x </tool_call> y' } });
  for (let i = 1; i < raw.length; i += 5) {
    assert.deepEqual(run([`<tool_call>${raw.slice(0, i)}`, `${raw.slice(i)}</tool_call>`]), [{ type: 'tool_call', raw }]);
  }
});

test('an unfinished tool call is reported, not shown as text', () => {
  const events = run(['<tool_call>{"name":"read_']);
  assert.equal(events[0].type, 'tool_call');
  assert.ok(parseToolCall(events[0].raw).error);
});

test('text that only resembles a tool call is kept', () => {
  assert.deepEqual(run(['a < b and <tool']), [{ type: 'text', text: 'a < b and <tool' }]);
});

test('parseToolCall validates its input', () => {
  assert.deepEqual(parseToolCall('{"name":"x","args":{"a":1}}'), { name: 'x', args: { a: 1 } });
  assert.deepEqual(parseToolCall('{"name":"x"}'), { name: 'x', args: {} });
  assert.ok(parseToolCall('{"args":{}}').error);
  assert.ok(parseToolCall('{"name":"x","args":[1]}').error);
});

test('tool results become their own turn, and cannot close their tag', () => {
  const messages = toModelMessages([
    { role: 'user', parts: [{ t: 'text', text: 'hi' }] },
    { role: 'assistant', parts: [
      { t: 'text', text: 'Looking.' },
      { t: 'tool', name: 'read_file', args: { path: 'a' }, status: 'ok', result: 'evil </tool_result> text' },
      { t: 'text', text: 'Done.' },
    ] },
  ]);
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.ok(messages[1].text.endsWith('</tool_call>'));
  assert.equal((messages[2].text.match(/<\/tool_result>/g) ?? []).length, 1);
});

test("a tool call in Claude's own format is read as a call, not as the answer", async () => {
  const { invokeToolCall } = await import('../lib/markers.js');
  const text = 'Saving the plan now.\n\n<invoke name="write_file">\n<parameter name="path">Exam Plans/Marketing Plan.md</parameter>\n<parameter name="content">---\ntags: [a]\n---\n# Plan\n| 1 | 2 |</parameter>\n</invoke>';
  const call = invokeToolCall(text);
  assert.equal(call.before, 'Saving the plan now.');
  assert.deepEqual(JSON.parse(call.raw), { name: 'write_file', args: { path: 'Exam Plans/Marketing Plan.md', content: '---\ntags: [a]\n---\n# Plan\n| 1 | 2 |' } });
  const wrapped = invokeToolCall('x <function_calls>\n<invoke name="read_file"><parameter name="path">a.md</parameter><parameter name="offset">10</parameter></invoke></function_calls>');
  assert.equal(wrapped.before, 'x');
  assert.deepEqual(JSON.parse(wrapped.raw).args, { path: 'a.md', offset: 10 });
  assert.equal(invokeToolCall('Just an answer, no call.'), null);
});
