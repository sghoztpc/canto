import test from 'node:test';
import assert from 'node:assert/strict';
import { codex, codexCatalog, codexWireModel, CODEX_EFFORTS, formatCodexPrompt, parseCodexEvent, cleanCodexEnv } from '../lib/codex.js';
import { pickModels } from '../lib/omniroute.js';
import { DEFAULT_TEAM, parseEntry, resolveChain, validTeam } from '../lib/team.js';
import { classOf } from '../lib/levels.js';
import { prettyModel } from '../public/controls.js';

const chatModels = ['codex-auto-review', 'gpt-6-astra', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-6.1-terra', 'gpt-5.6-terra', 'gpt-6-luna', 'gpt-5.6-luna', 'gpt-reserve'];
const cx = chatModels.flatMap((m) => [`cx/${m}`, ...CODEX_EFFORTS.map((e) => `cx/${m}-${e}`)]);
const aliases = ['codex/gpt-6.2-astra', 'codex/gpt-6-luna', 'codex/gpt-6.1-sol-image', 'codex/gpt-image-2'];
const bare = ['gpt-6-astra', 'gpt-5.6-luna', 'codex-auto-review'];
const ids = ['auto', 'my-combo', 'openrouter/x:free', ...cx, ...aliases, ...bare];

test('menu grouping: one family each, newest first, no images, reserve or auto-review', () => {
  const { models, families } = codexCatalog(ids);
  assert.deepEqual(families.map((f) => f.name), ['Astra', 'Sol', 'Terra', 'Luna']);
  assert.deepEqual(families.map((f) => f.models[0]), ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']);
  assert.deepEqual(families.find((f) => f.name === 'Sol').models, ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol']);
  assert.deepEqual(families.find((f) => f.name === 'Astra').models, ['gpt-6.2-astra', 'gpt-6-astra']);
  assert.ok(!models.some((m) => /image|reserve|review|-low|-max/.test(m)));
  assert.equal(new Set(models).size, models.length, 'no model twice');
  assert.equal(models.length, 10);
});

test('the OmniRoute list has no cx/, codex/ or bare Codex ids, and keeps combos and free models', () => {
  assert.deepEqual(pickModels(ids), ['my-combo', 'openrouter/x:free']);
});

test('effort picks the model: variant when it exists, else the base model', () => {
  const { variants } = codexCatalog(ids);
  for (const effort of CODEX_EFFORTS) assert.equal(codexWireModel('gpt-6.2-astra', effort, variants), `gpt-6.2-astra-${effort}`);
  assert.equal(codexWireModel('gpt-6.2-astra', 'max', variants), 'gpt-6.2-astra-max');
  // A model with only some variants (as in the older codex/ alias list).
  const some = { 'gpt-6-luna': ['low', 'high'] };
  assert.equal(codexWireModel('gpt-6-luna', 'high', some), 'gpt-6-luna-high');
  assert.equal(codexWireModel('gpt-6-luna', 'medium', some), 'gpt-6-luna', 'missing variant: the base model');
  assert.equal(codexWireModel('gpt-6-luna', 'high', {}), 'gpt-6-luna', 'no variants at all');
  assert.equal(codexWireModel('gpt-6-luna', undefined, some), 'gpt-6-luna', 'no effort: the base model');
  assert.equal(codexWireModel('gpt-6-luna', 'bogus', some), 'gpt-6-luna');
});

test('the ranking lists: Astra heavy, Sol and Terra standard, Luna light, after the current entries, no duplicates', () => {
  assert.equal(DEFAULT_TEAM.heavy[0], 'codex:gpt-6.2-astra');
  const codexOnly = (role) => DEFAULT_TEAM[role].filter((e) => e.startsWith('codex:'));
  assert.deepEqual(codexOnly('standard'), ['codex:gpt-6.2-sol', 'codex:gpt-6.1-terra']);
  assert.deepEqual(codexOnly('light'), ['codex:gpt-6-luna']);
  for (const role of ['light', 'standard', 'heavy']) assert.equal(new Set(DEFAULT_TEAM[role]).size, DEFAULT_TEAM[role].length, `no duplicates in ${role}`);
  assert.ok(validTeam(DEFAULT_TEAM));
  assert.deepEqual(parseEntry('codex:gpt-6.2-astra'), { provider: 'codex', model: 'gpt-6.2-astra' });
  // A Codex entry resolves in a chain once the provider lists the model.
  const { models, variants, families } = codexCatalog(ids);
  const { ready } = resolveChain(DEFAULT_TEAM.heavy, { codex: { available: true, models, variants, families } });
  assert.deepEqual(ready.map((r) => r.model), ['gpt-6.2-astra']);
});

test('the class of a Codex model comes from the lists, and its menu name reads well', () => {
  assert.equal(prettyModel('gpt-6.2-astra'), 'Astra 6.2');
  assert.equal(prettyModel('gpt-6-luna'), 'Luna 6');
  assert.ok(classOf('codex', 'gpt-6.2-astra'));
});

// lib/codex.js runs the Codex CLI directly now (no OmniRoute). These check its pieces without starting the CLI:
// a unit test must never reach the user's real Codex account.
test('direct Codex CLI: effort naming, the prompt, the JSON events, and an environment without secrets', () => {
  assert.equal(codexWireModel('gpt-6.2-astra', 'max', { 'gpt-6.2-astra': ['high', 'max'] }), 'gpt-6.2-astra-max');
  assert.equal(codexWireModel('gpt-6.2-astra', 'max', { 'gpt-6.2-astra': ['high'] }), 'gpt-6.2-astra'); // no such variant
  // The prompt: the system part first, then one message as is, or several as a transcript.
  assert.equal(formatCodexPrompt({ system: 'Be brief.', messages: [{ role: 'user', text: 'hi' }] }), 'System instructions:\nBe brief.\n\nhi');
  const many = formatCodexPrompt({ messages: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }, { role: 'user', text: 'c' }] });
  assert.match(many, /User: a\n\nAssistant: b\n\nUser: c$/);
  // JSON events from "codex exec --json".
  assert.deepEqual(parseCodexEvent(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', id: 'm1', text: 'OK' } })), { kind: 'message', id: 'm1', text: 'OK' });
  assert.deepEqual(parseCodexEvent(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 4 } })), { kind: 'done', usage: { calls: 1, input: 10, output: 2, cacheRead: 4 } });
  assert.equal(parseCodexEvent(JSON.stringify({ type: 'turn.failed', error: { message: 'limit' } })).message, 'limit');
  assert.equal(parseCodexEvent('not json'), null);
  // Codex acting by itself (a shell command, a file change...) is reported so the run can be stopped; harmless items are not.
  assert.deepEqual(parseCodexEvent(JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: 'dir' } })), { kind: 'unexpected', itemType: 'command_execution' });
  assert.deepEqual(parseCodexEvent(JSON.stringify({ type: 'item.completed', item: { type: 'file_change' } })), { kind: 'unexpected', itemType: 'file_change' });
  assert.equal(parseCodexEvent(JSON.stringify({ type: 'item.started', item: { type: 'todo_list' } })), null);
  assert.equal(parseCodexEvent(JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'x' } })), null);
  // The child process gets only the variables it needs: no API keys or tokens from Canto's own environment.
  const env = cleanCodexEnv({ PATH: 'p', CODEX_HOME: 'c', OPENAI_API_KEY: 'k', OMNIROUTE_API_KEY: 'k2', GITHUB_TOKEN: 't' });
  assert.deepEqual(Object.keys(env).sort(), ['CODEX_HOME', 'PATH']);
  assert.equal(typeof codex.stream, 'function');
});

test('classOf sorts Codex by family: Astra heavy, Sol and Terra standard, Luna light', () => {
  assert.equal(classOf('codex', 'gpt-6.2-astra'), 'heavy');
  assert.equal(classOf('codex', 'gpt-6-astra'), 'heavy');
  assert.equal(classOf('codex', 'gpt-6.2-sol'), 'standard');
  assert.equal(classOf('codex', 'gpt-5.6-terra'), 'standard');
  assert.equal(classOf('codex', 'gpt-6-luna'), 'light');
});
