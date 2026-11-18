import test from 'node:test';
import assert from 'node:assert/strict';
import { fitMessages, withExtraContext, WRAP_UP_NOTE } from '../lib/contextsize.js';
import { toModelMessages } from '../lib/markers.js';
import { TOOL_DOCS } from '../lib/tools.js';

// A2: the wrap-up note
test('the wrap-up note says tools are off and asks for done, not done, next', () => {
  assert.match(WRAP_UP_NOTE, /Tools are off now\. Write what is done, what is not, and the next step\./);
  const out = withExtraContext([{ role: 'user', text: '<tool_result>x</tool_result>' }], WRAP_UP_NOTE);
  assert.equal(out.length, 1);
  assert.ok(out[0].text.endsWith(WRAP_UP_NOTE));
});

// A3: keep the user's request
const big = (n) => 'x'.repeat(n);
const msg = (role, text, extra = {}) => ({ role, text, ...extra });

test('fitMessages keeps the request when it is the oldest message and the newest is "continue"', () => {
  const messages = [
    msg('user', 'REQUEST do the whole job', { request: true }),
    msg('assistant', big(3000)),
    msg('user', big(3000)),
    msg('assistant', big(3000)),
    msg('user', big(3000)),
    msg('assistant', 'wrote some files'),
    msg('user', 'continue'),
  ];
  const r = fitMessages({ system: '', messages, size: 1500, ratio: 1 }); // about 5,250 characters
  assert.ok(r.messages[0].text.startsWith('REQUEST'), 'request is still first');
  assert.equal(r.messages[0].role, 'user');
  assert.ok(r.messages.some((m) => m.text.includes('continue')), 'the newest message is kept');
  assert.ok(r.dropped > 0);
  for (let i = 1; i < r.messages.length; i++) assert.notEqual(r.messages[i].role, r.messages[i - 1].role, `alternates at ${i}`);
});

test('without a request flag fitMessages drops the oldest first, as before', () => {
  const messages = [msg('user', 'old ask'), msg('assistant', big(4000)), msg('user', 'new ask')];
  const r = fitMessages({ system: '', messages, size: 1000, ratio: 1 });
  assert.equal(r.messages[0].text, 'new ask');
});

test('toModelMessages flags the request message after merging, only when asked', () => {
  const chat = [
    { role: 'user', parts: [{ t: 'text', text: 'build the course' }] },
    { role: 'assistant', parts: [{ t: 'tool', name: 'list_dir', args: {}, status: 'ok', result: 'a' }, { t: 'text', text: 'done part' }] },
    { role: 'user', parts: [{ t: 'text', text: 'continue' }] },
  ];
  const plain = toModelMessages(chat);
  assert.ok(plain.every((m) => !('request' in m)));
  const marked = toModelMessages(chat, new Map(), { markRequest: true });
  assert.equal(marked.filter((m) => m.request).length, 1);
  assert.equal(marked.find((m) => m.request).text, 'build the course');
});

// A4: the long-script rule
test('TOOL_DOCS has the long-script rule', () => {
  assert.match(TOOL_DOCS, /For a script longer than about 20 lines, write it to a file with write_file first, then run the file\./);
});
