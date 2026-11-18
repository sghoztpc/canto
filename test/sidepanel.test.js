import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProviderList, GROUPS } from '../lib/providerlist.js';
import { ConnectorManager, connectorCommand, connectorSummary } from '../lib/connectors.js';
import { SideError, runSide, sideContext, sideSystem, stripToolMarkers } from '../lib/sidechat.js';
import { ProviderError } from '../lib/providers.js';
import { FrameParser, acceptKey, encodeFrame } from '../lib/websocket.js';
import { parseTerminalMessage } from '../lib/terminal.js';

// ---------------------------------------------------------------- GET /api/providers

const names = { claude: 'Claude', gemini: 'Gemini', omniroute: 'OmniRoute', 'api-deepseek': 'DeepSeek', 'api-groq': 'Groq (free)', 'api-kilo': 'Kilo Code (free)', 'api-mine': 'My server' };
const providers = Object.entries(names).map(([id, name]) => ({ id, name }));
const status = {
  claude: { available: true, models: ['claude-opus-5-5'] },
  gemini: { available: true, models: ['gemini-3.8-flash'] },
  omniroute: { available: true, models: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] },
  'api-deepseek': { available: false, reason: 'Add your DeepSeek API key', models: [] },
  'api-groq': { available: true, models: ['x', 'y'] },
  'api-kilo': { available: true, models: ['kilo-auto/free'] },
  'api-mine': { available: true, models: ['m'] },
};
const apiConfigs = [
  { id: 'deepseek', preset: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: '' },
  { id: 'groq', preset: 'groq', name: 'Groq (free)', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'SECRET-KEY-VALUE' },
  { id: 'kilo', preset: 'kilo', name: 'Kilo Code (free)', baseUrl: 'https://api.kilo.ai/api/gateway', apiKey: '' },
  { id: 'mine', preset: null, name: 'My server', baseUrl: 'http://localhost:1234/v1', apiKey: 'another-secret' },
];

test('the provider list groups Claude, Free, Paid and Grading, and says what each row can do', () => {
  const list = buildProviderList({ providers, status, apiConfigs });
  const byId = Object.fromEntries(list.map((p) => [p.id, p]));
  assert.deepEqual(Object.fromEntries(list.map((p) => [p.id, p.group])), {
    claude: 'claude', omniroute: 'free', 'api-groq': 'free', 'api-kilo': 'free', 'api-deepseek': 'paid', 'api-mine': 'paid', gemini: 'grading',
  });
  assert.deepEqual(list.map((p) => p.group), [...list.map((p) => p.group)].sort((a, b) => GROUPS.indexOf(a) - GROUPS.indexOf(b)), 'rows come in group order');
  assert.equal(byId.gemini.fact, 'Grading only');
  assert.equal(byId.omniroute.fact, '9 models · free');
  assert.equal(byId['api-groq'].fact, '2 models · free');
  assert.equal(byId['api-deepseek'].fact, 'Needs a key');
  assert.equal(byId['api-deepseek'].connected, false);
  assert.equal(byId.claude.connected, true);
  // Built-in rows have no actions; API providers can be removed, and re-keyed unless they need no key.
  for (const id of ['claude', 'gemini', 'omniroute']) assert.deepEqual([byId[id].canChangeKey, byId[id].canRemove], [false, false], id);
  assert.deepEqual([byId['api-groq'].canChangeKey, byId['api-groq'].canRemove], [true, true]);
  assert.deepEqual([byId['api-kilo'].canChangeKey, byId['api-kilo'].canRemove], [false, true], 'a keyless provider has no key to change');
  for (const p of list) {
    for (const key of ['id', 'name', 'group', 'fact', 'connected', 'canChangeKey', 'canRemove', 'detail']) assert.ok(key in p, `${p.id} has ${key}`);
  }
});

test('the provider list never carries a key', () => {
  const text = JSON.stringify(buildProviderList({ providers, status, apiConfigs }));
  assert.doesNotMatch(text, /SECRET-KEY-VALUE|another-secret|apiKey/);
  const groq = buildProviderList({ providers, status, apiConfigs }).find((p) => p.id === 'api-groq');
  assert.equal(groq.hasKey, true, 'it only says that a key exists');
});

// ---------------------------------------------------------------- connectors

test('the connector summary leaves out the command, arguments and environment', () => {
  const configs = [{ id: 'c1', name: 'files', command: 'npx -y server-filesystem C:\\private\\path', args: ['--token', 'ARG-SECRET'], env: { API_TOKEN: 'ENV-SECRET' }, enabled: true }];
  const manager = new ConnectorManager(); // Nothing started: the summary must not start anything.
  const summary = connectorSummary(configs, manager);
  assert.deepEqual(Object.keys(summary[0]).sort(), ['enabled', 'error', 'id', 'name', 'status', 'toolCount']);
  assert.deepEqual(summary[0], { id: 'c1', name: 'files', enabled: true, toolCount: 0, status: 'off', error: null });
  assert.doesNotMatch(JSON.stringify(summary), /ENV-SECRET|ARG-SECRET|private|npx|API_TOKEN|command|env/);
  assert.equal(manager.tools().length, 0, 'listing connectors did not start a server');
});

test('"Show command" gives the command line and never environment values', () => {
  const config = { id: 'c1', name: 'files', command: 'npx -y server-filesystem', args: ['C:\\data'], env: { API_TOKEN: 'ENV-SECRET' } };
  assert.equal(connectorCommand(config), 'npx -y server-filesystem C:\\data');
  assert.equal(connectorCommand({ command: 'node server.js' }), 'node server.js');
  assert.doesNotMatch(connectorCommand(config), /ENV-SECRET/);
});

// ---------------------------------------------------------------- side chat

const reply = (text) => ({ id: 'fake', name: 'Fake', async *stream() { yield { thinking: 'hmm' }; yield text; } });
const sampleChat = () => ({
  id: 'chat-1',
  messages: [
    { id: 'a', role: 'user', parts: [{ t: 'text', text: 'Plan a trip to Hue' }] },
    { id: 'b', role: 'assistant', parts: [{ t: 'text', text: 'Three days is enough.' }, { t: 'tool', name: 'read_file', args: { path: 'x' }, status: 'ok', result: 'SECRET RESULT' }] },
  ],
});

test('a side question answers from the chat but never changes chat.messages', async () => {
  const chat = sampleChat();
  const before = structuredClone(chat.messages);
  const seen = [];
  const providers = { fake: { stream: async function* (options) { seen.push(options); yield 'Travel.'; } } };
  const answer = await runSide({ chat, text: 'In one word, what is this chat about?', candidates: [{ provider: 'fake', model: 'm1' }], providers });
  assert.equal(answer.text, 'Travel.');
  assert.equal(answer.model, 'fake:m1');
  assert.deepEqual(chat.messages, before, 'the main chat is untouched');
  assert.deepEqual(chat.side.map((m) => [m.role, m.text]), [['user', 'In one word, what is this chat about?'], ['assistant', 'Travel.']]);
  // The model got the main chat as context, in the system text, and no tool results.
  assert.match(seen[0].system, /Plan a trip to Hue/);
  assert.match(seen[0].system, /Three days is enough/);
  assert.doesNotMatch(seen[0].system, /SECRET RESULT/);
  assert.match(seen[0].system, /no tools/i);
  assert.equal(seen[0].messages.at(-1).text, 'In one word, what is this chat about?');
});

test('the side chat keeps its own history and sends it with the next question', async () => {
  const chat = sampleChat();
  const sent = [];
  const providers = { fake: { stream: async function* (options) { sent.push(options.messages); yield `answer ${sent.length}`; } } };
  const candidates = [{ provider: 'fake', model: 'm' }];
  await runSide({ chat, text: 'first', candidates, providers });
  await runSide({ chat, text: 'second', candidates, providers });
  assert.deepEqual(sent[1].map((m) => [m.role, m.text]), [['user', 'first'], ['assistant', 'answer 1'], ['user', 'second']]);
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.side.length, 4);
});

test('tool-call markers in a side reply are stripped, and the reply is plain text', async () => {
  assert.equal(stripToolMarkers('Sure. <tool_call>{"name":"read_file","args":{"path":"a"}}</tool_call>'), 'Sure.');
  assert.equal(stripToolMarkers('Half <tool_call>{"name":"read'), 'Half');
  assert.equal(stripToolMarkers('Look: <invoke name="run_command"><parameter name="command">dir</parameter></invoke>'), 'Look:');
  assert.equal(stripToolMarkers('Fine [[set_theme:koi-pond]] answer'), 'Fine  answer');
  assert.equal(stripToolMarkers('Plain answer.'), 'Plain answer.');
  const chat = sampleChat();
  const providers = { fake: reply('Done.<tool_call>{"name":"run_command","args":{"command":"dir"}}</tool_call>') };
  const answer = await runSide({ chat, text: 'hi', candidates: [{ provider: 'fake', model: 'm' }], providers });
  assert.equal(answer.text, 'Done.');
});

test('a model that fails or answers with nothing is passed over for the next one', async () => {
  const chat = sampleChat();
  const noted = [];
  const providers = {
    bad: { stream: async function* () { throw new ProviderError('rate limited'); } },
    empty: reply('<tool_call>{"name":"x","args":{}}</tool_call>'),
    good: reply('Finally.'),
  };
  const candidates = [{ provider: 'bad', model: 'b' }, { provider: 'empty', model: 'e' }, { provider: 'good', model: 'g' }];
  const answer = await runSide({ chat, text: 'q', candidates, providers, note: (c, err) => noted.push([c.model, err.message]) });
  assert.equal(answer.model, 'good:g');
  assert.deepEqual(noted.map(([m]) => m), ['b', 'e']);
  // When nobody can answer, nothing is stored and the error says so.
  const lone = sampleChat();
  await assert.rejects(runSide({ chat: lone, text: 'q', candidates: [{ provider: 'bad', model: 'b' }], providers }), (err) => err instanceof SideError && err.status === 502);
  assert.equal(lone.side, undefined);
  assert.equal(lone.messages.length, 2);
});

test('an empty question, or no model to run, is refused without touching the chat', async () => {
  const chat = sampleChat();
  await assert.rejects(runSide({ chat, text: '   ', candidates: [{ provider: 'fake', model: 'm' }], providers: {} }), (err) => err instanceof SideError && err.status === 400);
  await assert.rejects(runSide({ chat, text: 'hi', candidates: [], providers: {} }), (err) => err instanceof SideError && err.status === 503);
  assert.equal(chat.side, undefined);
});

test('the main chat goes to the model as read-only text, cut from the front when long', () => {
  const messages = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', parts: [{ t: 'text', text: `message ${i} ${'x'.repeat(200)}` }] }));
  const text = sideContext(messages, 1000);
  assert.ok(text.length < 1100);
  assert.match(text, /^\[Earlier messages left out\.\]/);
  assert.match(text, /message 49/);
  assert.match(sideSystem({ messages: [] }), /Nothing has been said/);
});

// ---------------------------------------------------------------- terminal WebSocket

const maskedFrame = (opcode, text, { fin = true } = {}) => {
  const data = Buffer.from(text);
  const mask = Buffer.from([1, 2, 3, 4]);
  const body = Buffer.from(data.map((b, i) => b ^ mask[i % 4]));
  const header = data.length < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | data.length]) : Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, data.length >> 8, data.length & 255]);
  return Buffer.concat([header, mask, body]);
};

test('the WebSocket handshake key matches the RFC example', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('browser frames are unmasked, joined when split, and read even in pieces', () => {
  const parser = new FrameParser();
  const frame = maskedFrame(1, 'echo canto-ok\r');
  assert.deepEqual(parser.push(frame.subarray(0, 5)), []);
  const [message] = parser.push(frame.subarray(5));
  assert.equal(message.opcode, 1);
  assert.equal(message.payload.toString(), 'echo canto-ok\r');
  const long = 'y'.repeat(300);
  assert.equal(new FrameParser().push(maskedFrame(1, long))[0].payload.toString(), long);
  const split = new FrameParser();
  assert.deepEqual(split.push(maskedFrame(1, 'ab', { fin: false })), []);
  assert.equal(split.push(maskedFrame(0, 'cd'))[0].payload.toString(), 'abcd');
  assert.throws(() => new FrameParser().push(Buffer.from([0x81, 0x01, 0x41])), /masked/);
});

test('frames to the browser are never masked and use the right length form', () => {
  assert.deepEqual([...encodeFrame(1, 'hi')], [0x81, 2, 104, 105]);
  const medium = encodeFrame(1, 'z'.repeat(200));
  assert.deepEqual([...medium.subarray(0, 4)], [0x81, 126, 0, 200]);
  const big = encodeFrame(1, 'z'.repeat(70000));
  assert.equal(big[1], 127);
  assert.equal(big.readBigUInt64BE(2), 70000n);
});

test('terminal messages: resize and input, and plain text is typed as it is', () => {
  assert.deepEqual(parseTerminalMessage('{"type":"resize","cols":100,"rows":30}'), { type: 'resize', cols: 100, rows: 30 });
  assert.deepEqual(parseTerminalMessage('{"type":"resize","cols":99999,"rows":-4}'), { type: 'resize', cols: 500, rows: 3 });
  assert.deepEqual(parseTerminalMessage('{"type":"input","data":"ls\\r"}'), { type: 'input', data: 'ls\r' });
  assert.deepEqual(parseTerminalMessage('echo canto-ok\r'), { type: 'input', data: 'echo canto-ok\r' });
  assert.deepEqual(parseTerminalMessage('{not json'), { type: 'input', data: '{not json' });
});
