import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { appendPlaced, dropProvider, placeModels, sizeClass, sizeInBillions } from '../lib/placement.js';
import { PRESETS, creditNotice, createApiStore, isChatModel } from '../lib/apiproviders.js';
import { DEFAULT_TEAM } from '../lib/team.js';
import { DEFAULT_CREWS } from '../lib/crew.js';
import { shellEnv } from '../lib/terminal.js';
import { apiGroup } from '../lib/providerlist.js';
import { mergeSettings } from '../lib/settings.js';

test('sizes are read from the name: 8b, gpt-oss:20b, 2.4t, and not the active size of a mixture model', () => {
  assert.equal(sizeInBillions('llama-3.1-8b-instruct'), 8);
  assert.equal(sizeInBillions('gpt-oss:20b'), 20);
  assert.equal(sizeInBillions('Qwen3.5-397B-A17B'), 397);
  assert.equal(sizeInBillions('nvidia/nemotron-3-ultra-550b-a55b'), 550);
  assert.equal(sizeInBillions('qwen3.8-2.4t-a95b'), 2400);
  assert.equal(sizeInBillions('gemma-e4b'), null, 'a letter before the number is not a size');
  assert.equal(sizeInBillions('deepseek-v4-flash'), null);
});

test('small, mid and big: by size (20B or less, 200B or more) or by words in the name', () => {
  const cls = (id) => sizeClass(id);
  for (const id of ['gpt-oss-20b', 'llama-3.1-8b', 'deepseek-flash', 'gpt-5.4-mini', 'gemini-lite', 'mistral-small-4', 'gpt-5-nano', 'claude-instant', 'ministral-3b']) assert.equal(cls(id), 'small', id);
  for (const id of ['deepseek-v4-pro', 'mistral-large-latest', 'qwen3.8-max', 'nemotron-3-ultra', 'llama-3.1-405b', 'Qwen3.5-397B-A17B']) assert.equal(cls(id), 'big', id);
  for (const id of ['gpt-oss-120b', 'qwen3.8-27b', 'llama-3.3-70b-instruct', 'kilo-auto/free', 'minimax-m3']) assert.equal(cls(id), 'mid', id);
  assert.equal(sizeClass({ id: 'm1', size: '405B' }), 'big', 'a size from the listing counts');
  assert.equal(sizeClass({ id: 'm1', name: 'Tiny Flash' }), 'small', 'so does the display name');
});

test('placeModels: small to light, research and reading; mid to standard, code and writing; big to heavy', () => {
  const out = placeModels('api-test', ['m-flash', 'm-70b', 'm-pro']);
  assert.deepEqual(out, {
    light: ['api-test:m-flash'], standard: ['api-test:m-70b'], heavy: ['api-test:m-pro'],
    crews: { research: ['api-test:m-flash'], reading: ['api-test:m-flash'], code: ['api-test:m-70b'], writing: ['api-test:m-70b'] },
  });
});

test('placeModels: at most 2 a list, in the order given; never Claude, Gemini or Fable; no router key', () => {
  const out = placeModels('api-test', ['a-mini', 'b-mini', 'c-mini', 'x-claude-flash', 'google/gemini-flash', 'fable-pro', 'd-pro', 'e-pro', 'f-pro', 'bad id-mini']);
  assert.deepEqual(out.light, ['api-test:a-mini', 'api-test:b-mini']);
  assert.deepEqual(out.crews.research, ['api-test:a-mini', 'api-test:b-mini']);
  assert.deepEqual(out.heavy, ['api-test:d-pro', 'api-test:e-pro']);
  assert.ok(!('router' in out));
  for (const id of ['claude', 'gemini', 'auto']) assert.deepEqual(placeModels(id, ['m-mini']), placeModels('claude', []));
});

const team = { ...DEFAULT_TEAM, light: ['mine:a'], standard: ['mine:b'], heavy: ['claude:claude-opus-5-5', 'mine:c'] };

test('appending: new models go last, nothing is reordered or removed, the router list is untouched', () => {
  const placed = placeModels('api-new', ['n-flash', 'n-70b', 'n-pro']);
  const r = appendPlaced({ team, crews: DEFAULT_CREWS }, placed);
  assert.deepEqual(r.team.light, ['mine:a', 'api-new:n-flash']);
  assert.deepEqual(r.team.standard, ['mine:b', 'api-new:n-70b']);
  assert.deepEqual(r.team.heavy, ['claude:claude-opus-5-5', 'mine:c', 'api-new:n-pro']);
  assert.deepEqual(r.team.router, team.router);
  assert.deepEqual(r.crews.research.slice(0, DEFAULT_CREWS.research.length), DEFAULT_CREWS.research);
  assert.equal(r.crews.research.at(-1), 'api-new:n-flash');
  assert.equal(r.crews.code.at(-1), 'api-new:n-70b');
  assert.equal(r.crews.writing.at(-1), 'api-new:n-70b');
  assert.deepEqual(team.light, ['mine:a'], 'the input is not changed');
  assert.equal(r.added, 7, 'three classes and four crews');
});

test('appending: no duplicates, at most 2 a provider a list, lists stop at 12, a removed model stays out', () => {
  const first = appendPlaced({ team, crews: DEFAULT_CREWS }, placeModels('api-new', ['n-flash', 'o-flash']));
  const again = appendPlaced({ team: first.team, crews: first.crews }, placeModels('api-new', ['n-flash', 'o-flash']), first.seen);
  assert.equal(again.added, 0);
  assert.deepEqual(again.team.light, first.team.light);
  // The provider already has 2 in the list, so a third is not added.
  const third = appendPlaced({ team: first.team, crews: first.crews }, { light: ['api-new:z-flash'], standard: [], heavy: [], crews: {} });
  assert.deepEqual(third.team.light, first.team.light);
  // The user takes one out; the next refresh does not put it back.
  const trimmed = { ...first.team, light: first.team.light.filter((e) => e !== 'api-new:o-flash') };
  const back = appendPlaced({ team: trimmed, crews: first.crews }, placeModels('api-new', ['n-flash', 'o-flash']), first.seen);
  assert.ok(!back.team.light.includes('api-new:o-flash'));
  // A full list takes nothing.
  const full = { ...team, light: Array.from({ length: 12 }, (_, i) => `p:${i + 1}`) };
  const r = appendPlaced({ team: full, crews: {} }, placeModels('api-new', ['n-flash']));
  assert.equal(r.team.light.length, 12);
  assert.deepEqual(r.full, ['light']); // And says which list had no room.
});

test('appended lists still pass the settings check', () => {
  const r = appendPlaced({ team, crews: DEFAULT_CREWS }, placeModels('api-new', ['n-flash', 'n-70b', 'n-pro']));
  const merged = mergeSettings({}, { team: r.team, crews: r.crews }, new Set());
  assert.deepEqual(merged.team.light, r.team.light);
  assert.deepEqual(merged.crews.writing, r.crews.writing);
});

test('removing a provider takes its models out of every list', () => {
  const r = appendPlaced({ team, crews: DEFAULT_CREWS }, placeModels('api-new', ['n-flash', 'n-70b', 'n-pro']));
  const left = dropProvider({ team: { ...r.team, router: [...r.team.router, 'api-new:n-flash'] }, crews: r.crews }, 'api-new');
  assert.deepEqual(left.team.light, ['mine:a']);
  assert.deepEqual(left.team.heavy, ['claude:claude-opus-5-5', 'mine:c']);
  assert.deepEqual(left.team.router, team.router);
  assert.deepEqual(left.crews.research, DEFAULT_CREWS.research);
  assert.equal(JSON.stringify(left).includes('api-new'), false);
});

test('the new presets: official free providers only, each with an address and a note', () => {
  const added = ['cerebras', 'mistral', 'openrouter', 'opencode', 'huggingface', 'cloudflare', 'ollama', 'pollinations'];
  for (const id of added) {
    const p = PRESETS[id];
    assert.ok(p?.name && p.baseUrl && p.note, id);
    assert.ok(p.note.split(/[.!?]\s/).length <= 2, `${id}: a short note`);
    assert.equal(apiGroup({ preset: id }), 'free', id);
  }
  assert.deepEqual(Object.keys(PRESETS).filter((id) => PRESETS[id].keyless).sort(), ['kilo', 'llm7', 'ovh', 'pollinations']);
  assert.equal(PRESETS.cloudflare.baseUrl.includes('{ACCOUNT_ID}'), true);
  assert.deepEqual(PRESETS.cloudflare.fields.map((f) => f.label), ['Account ID']);
  for (const banned of ['electronhub', 'airforce', 'blaze', 'xkiro', 'unorouter', 'aclide']) assert.equal(banned in PRESETS, false);
});

test('model filters keep chat models only, and each preset keeps what it should', () => {
  for (const id of ['text-embedding-3-small', 'whisper-large-v3', 'orpheus-tts', 'flux-schnell', 'mistral-moderation-latest', 'llama-guard-4', 'mistral-ocr-latest']) assert.equal(isChatModel({ id }), false, id);
  assert.equal(isChatModel({ id: 'img-1', output_modalities: ['image'] }), false);
  assert.equal(isChatModel({ id: 'x', category: 'audio' }), false);
  assert.equal(isChatModel({ id: 'dark-beast', model_type: 'image', modalities: { output: ['image'] } }), false, 'LLM7 style listing');
  assert.equal(isChatModel({ id: 'gpt-oss-120b' }), true);
  assert.equal(PRESETS.kilo.filter({ id: 'kilo-auto/free' }), true);
  assert.equal(PRESETS.kilo.filter({ id: 'nvidia/nemotron-3.5-lightning:free' }), true);
  assert.equal(PRESETS.kilo.filter({ id: 'openai/gpt-6.2-astra-pro' }), false, 'paid on Kilo');
  assert.equal(PRESETS.llm7.filter({ id: 'a', usage_based_only: true }), false);
  assert.equal(PRESETS.llm7.filter({ id: 'gpt-oss:20b', usage_based_only: false }), true);
  assert.equal(PRESETS.openrouter.filter({ id: 'meta-llama/llama-3.3-70b-instruct:free' }), true);
  assert.equal(PRESETS.openrouter.filter({ id: 'meta-llama/llama-3.3-70b-instruct' }), false);
  for (const id of ['deepseek-v4-flash-free', 'big-pickle']) assert.equal(PRESETS.opencode.filter({ id }), true, id);
  for (const id of ['claude-sonnet-5', 'gpt-6']) assert.equal(PRESETS.opencode.filter({ id }), false, id);
  assert.equal(PRESETS.pollinations.filter({ id: 'openai/gpt-5.4-nano', paid_only: false }), true);
  assert.equal(PRESETS.pollinations.filter({ id: 'openai/gpt-6.2-astra', paid_only: true }), false);
  assert.equal(PRESETS.pollinations.filter({ id: 'community/x/y', paid_only: false }), false);
  assert.equal(PRESETS.pollinations.filter({ id: 'pollinations/midijourney', paid_only: false }), false);
  assert.match(PRESETS.opencode.headers({ apiKey: 'k' })['x-opencode-session'], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepEqual(PRESETS.cloudflare.messages([{ role: 'assistant', content: null, tool_calls: [] }]), [{ role: 'assistant', content: '', tool_calls: [] }]);
});

test('a preset with a field puts it in the address; a bad one is refused', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-fields-'));
  try {
    const store = createApiStore(path.join(dir, 'api.json'));
    await assert.rejects(store.add({ preset: 'cloudflare' }), /Account ID/);
    await assert.rejects(store.add({ preset: 'cloudflare', fields: { ACCOUNT_ID: 'not an id' } }), /Account ID/);
    const id = '0123456789abcdef0123456789abcdef';
    const entry = await store.add({ preset: 'cloudflare', fields: { ACCOUNT_ID: id } });
    assert.equal(entry.baseUrl, `https://api.cloudflare.com/client/v4/accounts/${id}/ai/v1`);
    assert.equal((await store.add({ preset: 'cerebras' })).baseUrl, 'https://api.cerebras.ai/v1');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('an out-of-credits notice sent as a reply is told apart from a real answer', () => {
  assert.ok(creditNotice('You do not have enough credits. Top up at pollinations.ai'));
  assert.equal(creditNotice('Credits are a nice topic.'), null);
  assert.equal(creditNotice('Hello!'), null);
});

test('the terminal shell never gets NO_COLOR, and always asks for color', () => {
  const env = shellEnv({ PATH: 'p', NO_COLOR: '1', no_color: '1', TERM: 'dumb' });
  assert.equal('NO_COLOR' in env || 'no_color' in env, false);
  assert.equal(env.PATH, 'p');
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.COLORTERM, 'truecolor');
});
