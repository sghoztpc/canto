import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_TEAM, chainLabel, claudeLast, claudeLoad, parseEntry, resolveChain, validTeam } from '../lib/team.js';
import { PRESETS, createApiStore, markerFromCall, toOpenAIMessages, usageFrom, validBaseUrl } from '../lib/apiproviders.js';
import { SEARCHER, agentReport, agentRole, agentsPrompt } from '../lib/agents.js';
import { mergeSettings } from '../lib/settings.js';
import { providers } from '../lib/providers.js';

const status = {
  claude: { available: true, models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], defaultModel: 'claude-opus-5-5' },
  gemini: { available: true, models: ['gemini-3.8-flash', 'gemini-3.5-flash'], defaultModel: 'gemini-3.8-flash' },
  'api-kilo': { available: false, reason: 'Add your Kilo API key', models: ['kilo-auto/free'] },
  omniroute: { available: true, models: ['openrouter/a:free'], defaultModel: 'openrouter/a:free' },
};

test('the default team: cheap and free models work first, Claude always last; Codex Astra leads heavy work', () => {
  assert.equal(DEFAULT_TEAM.main, 'auto:auto', 'new chats pick a model by difficulty');
  assert.equal(DEFAULT_TEAM.heavy[0], 'codex:gpt-6.2-astra', 'Codex Astra leads the heavy class');
  assert.deepEqual([DEFAULT_TEAM.light[0], DEFAULT_TEAM.standard[0]], ['omniroute:auto', 'api-cerebras:gpt-oss-120b']);
  for (const role of ['light', 'standard', 'heavy']) {
    const list = DEFAULT_TEAM[role];
    const first = list.findIndex((e) => e.startsWith('claude:'));
    assert.ok(first > 0, `${role} has Claude entries, not first`);
    assert.ok(list.slice(first).every((e) => e.startsWith('claude:')), `Claude is last on ${role}`);
    assert.ok(!list.some((e) => e.startsWith('api-deepseek:')), `no DeepSeek on ${role}`);
  }
  assert.deepEqual(claudeLast(DEFAULT_TEAM.heavy), DEFAULT_TEAM.heavy, 'the defaults already obey the rule');
  assert.ok(validTeam(DEFAULT_TEAM));
  assert.deepEqual(parseEntry('omniroute:openrouter/x:free'), { provider: 'omniroute', model: 'openrouter/x:free' });
});

test('a chain skips what cannot run and resolves auto to the best model', () => {
  const { ready, skipped } = resolveChain(['claude:claude-sonnet-5-5', 'api-kilo:auto', 'gemini:auto'], status);
  assert.deepEqual(ready.map((r) => `${r.provider}:${r.model}`), ['gemini:gemini-3.8-flash', 'claude:claude-sonnet-5-5']);
  assert.equal(skipped[0].entry, 'api-kilo:auto');
  assert.match(skipped[0].why, /API key/);
});

test('Claude entries come after all others, and are passed over while a Claude limit is high', () => {
  const usage = { claude: { windows: [{ percent: 93, expired: false }, { percent: 40, expired: false }, { percent: 99, expired: true }] } };
  assert.equal(claudeLoad(usage), 93);
  const searchers = ['claude:claude-haiku-5-5', 'omniroute:auto'];
  const { ready, skipped } = resolveChain(searchers, status, { load: claudeLoad(usage), guard: 90 });
  assert.deepEqual(ready.map((r) => r.provider), ['omniroute']);
  assert.match(skipped[0].why, /93%/);
  assert.deepEqual(resolveChain(searchers, status, { load: 93, guard: 100 }).ready.map((r) => r.provider), ['omniroute', 'claude']);
});

test('claudeLast moves every Claude entry to the end, and resolveChain applies it', () => {
  assert.deepEqual(claudeLast(['claude:a', 'codex:b', 'claude:c', 'api-kilo:d']), ['codex:b', 'api-kilo:d', 'claude:a', 'claude:c']);
  const s = { ...status, codex: { available: true, models: ['gpt-6.2-astra'], defaultModel: 'gpt-6.2-astra' } };
  const { ready } = resolveChain(['claude:claude-opus-5-5', 'codex:gpt-6.2-astra'], s);
  assert.deepEqual(ready.map((r) => r.provider), ['codex', 'claude']);
});

test('team settings are checked, and a bad one falls back to the default', () => {
  assert.deepEqual(mergeSettings({}, {}, new Set()).team, DEFAULT_TEAM);
  const custom = { ...DEFAULT_TEAM, light: ['gemini:auto'] };
  assert.deepEqual(mergeSettings({}, { team: custom }, new Set()).team.light, ['gemini:auto']);
  assert.deepEqual(mergeSettings({}, { team: { ...DEFAULT_TEAM, light: ['bad entry'] } }, new Set()).team, DEFAULT_TEAM);
});

test('a team saved with the old workers, searchers and claudeGuard still loads, without them', () => {
  const old = { ...DEFAULT_TEAM, workers: ['bad entry'], searchers: [], claudeGuard: 10 };
  assert.ok(validTeam(old));
  const team = mergeSettings({ team: old }, {}, new Set()).team;
  assert.deepEqual(team, DEFAULT_TEAM);
  assert.ok(!('workers' in team) && !('searchers' in team) && !('claudeGuard' in team));
});

test('agents run on the class list that matches their model; the searcher on Light', () => {
  assert.deepEqual(SEARCHER.tools, ['read_file', 'list_dir', 'search_files']);
  assert.equal(agentRole(SEARCHER), 'light');
  assert.equal(agentRole({ name: 'fast-worker', model: 'sonnet' }), 'standard');
  assert.equal(agentRole({ name: 'architect', model: 'opus' }), 'heavy');
  assert.equal(agentRole({ name: 'x' }), 'standard');
  const prompt = agentsPrompt([{ ...SEARCHER }, { name: 'architect', model: 'opus', effort: 'high', tools: ['read_file'], description: 'Plans.' }],
    { light: 'OmniRoute → Kilo', standard: 'DeepSeek → OmniRoute', heavy: 'Opus 5.5 → Sonnet 5.5' });
  assert.match(prompt, /Sonnet agents such as fast-worker and qa-reviewer on Standard \(DeepSeek → OmniRoute\)/);
  assert.match(prompt, /send the searcher first/);
  assert.doesNotMatch(prompt, /\(opus, high/);
});

test('a team report names the model that ran and what was passed over', () => {
  const text = agentReport({ agent: { name: 'architect' }, observed: 'deepseek-chat', steps: 2, text: 'Plan.', finished: true,
    ran: { provider: 'api-deepseek', model: 'deepseek-chat' }, passed: [{ entry: 'claude:claude-sonnet-5-5', why: 'a Claude limit is at 95%' }] });
  assert.match(text, /^\[Subagent architect, worker\. Ran on api-deepseek:deepseek-chat\. Passed over first: claude:claude-sonnet-5-5 \(a Claude limit is at 95%\)\. Tool steps: 2\.\]/);
});

test('API providers: DeepSeek is there on first run, keys stay private, addresses are checked', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-api-'));
  try {
    const file = path.join(dir, 'api.json');
    const store = createApiStore(file);
    const list = await store.load();
    assert.deepEqual(list.map((c) => [c.id, c.baseUrl, c.apiKey]), [['deepseek', 'https://api.deepseek.com', '']]);
    await store.update('deepseek', { apiKey: ' sk-test ' });
    assert.equal(JSON.parse(await readFile(file, 'utf8'))[0].apiKey, 'sk-test');
    await assert.rejects(store.update('deepseek', { apiKey: 'two words' }), /API key/);
    await assert.rejects(store.add({ id: 'evil', name: 'Evil', baseUrl: 'http://example.com' }), /https/);
    const added = await store.add({ id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1/chat/completions' });
    assert.equal(added.baseUrl, 'https://api.groq.com/openai/v1');
    await assert.rejects(store.add({ preset: 'deepseek' }), /already added/);
    await store.remove('groq');
    assert.equal((await store.load()).length, 1);
    assert.equal(validBaseUrl('http://localhost:11434/v1'), true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('OpenAI-format messages and DeepSeek cache usage', () => {
  const msgs = toOpenAIMessages('SYS', [{ role: 'user', text: 'hi', attachments: [{ mime: 'image/png', base64: 'QQ==' }] }, { role: 'assistant', text: 'ok' }]);
  assert.equal(msgs[0].content, 'SYS');
  assert.equal(msgs[1].content[0].image_url.url, 'data:image/png;base64,QQ==');
  assert.equal(msgs[2].content, 'ok');
  assert.deepEqual(usageFrom({ prompt_tokens: 1000, prompt_cache_hit_tokens: 800, completion_tokens: 50 }), { calls: 1, input: 200, cacheRead: 800, cacheWrite: 0, output: 50 });
  assert.equal(usageFrom(null), null);
});

test('a native use_tool call becomes the tool marker Canto reads', () => {
  assert.equal(markerFromCall('{"name":"search_files","args":{"query":"exam"}}'), '<tool_call>{"name":"search_files","args":{"query":"exam"}}</tool_call>');
  assert.equal(markerFromCall('{"name":"list_dir"}'), '<tool_call>{"name":"list_dir","args":{}}</tool_call>');
  assert.equal(markerFromCall('{"name":'), null);
  assert.equal(markerFromCall('{"args":{}}'), null);
});

test('earlier tool calls go to the API in its own form, so the model stays on native calls', async () => {
  const { toNativeMessages } = await import('../lib/apiproviders.js');
  const out = toNativeMessages('SYS', [
    { role: 'user', text: 'find the exam' },
    { role: 'assistant', text: 'Looking.<tool_call>{"name":"search_files","args":{"query":"exam"}}</tool_call>' },
    { role: 'user', text: '<tool_result name="search_files" status="ok">\nnotes.md:2\n</tool_result>\n\nthanks' },
    { role: 'assistant', text: 'notes.md' },
  ]);
  assert.deepEqual(out.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'user', 'assistant']);
  assert.equal(out[2].content, 'Looking.');
  assert.equal(out[2].tool_calls[0].function.name, 'use_tool');
  assert.deepEqual(JSON.parse(out[2].tool_calls[0].function.arguments), { name: 'search_files', args: { query: 'exam' } });
  assert.equal(out[3].tool_call_id, out[2].tool_calls[0].id);
  assert.match(out[3].content, /^<tool_result name="search_files"/);
  assert.equal(out[4].content, 'thanks');
});

test("DeepSeek's own tool markup, written as text, becomes Canto's marker", async () => {
  const { markerFromDsml, DSML_START } = await import('../lib/apiproviders.js');
  const B = '\uFF5C\uFF5C';
  const dsml = `\n<${B}DSML${B} calls>\n<${B}DSML${B} invoke name="search_files">\n<${B}DSML${B} parameter name="query" string="true">exam</${B}DSML${B} parameter>\n<${B}DSML${B} parameter name="path" string="true">.</${B}DSML${B} parameter>\n<${B}DSML${B} parameter name="limit" string="false">5</${B}DSML${B} parameter>\n</${B}DSML${B} invoke>`;
  assert.ok(DSML_START.test(dsml));
  assert.equal(markerFromDsml(dsml), '<tool_call>{"name":"search_files","args":{"query":"exam","path":".","limit":5}}</tool_call>');
  assert.equal(markerFromDsml('plain text'), null);
});

test('wrapped or stringified tool arguments are unwrapped, as DeepSeek sent them', async () => {
  const { cleanArgs, markerFromCall } = await import('../lib/apiproviders.js');
  assert.deepEqual(cleanArgs({ args: { path: 'notes.md' } }), { path: 'notes.md' });
  assert.deepEqual(cleanArgs({ args: '{"path": "notes.md"}' }), { path: 'notes.md' });
  assert.deepEqual(cleanArgs({ args: true, path: 'notes.md' }), { path: 'notes.md' });
  assert.deepEqual(cleanArgs({ args: false }), {});
  assert.deepEqual(cleanArgs('{"path":"a"}'), { path: 'a' });
  assert.deepEqual(cleanArgs({ path: 'a', limit: 5 }), { path: 'a', limit: 5 });
  assert.equal(markerFromCall('{"name":"read_file","args":{"args":{"path":"notes.md"}}}'), '<tool_call>{"name":"read_file","args":{"path":"notes.md"}}</tool_call>');
});

test('a DeepSeek call left in a finished reply, even a broken one, still runs', async () => {
  const { dsmlToolCall } = await import('../lib/apiproviders.js');
  const broken = 'Checking the plans.\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="run_command":{"command":"Get-ChildItem \'Exam Plans\\*.md\' | ForEach-Object { $_.Name }"}"}</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
  const call = dsmlToolCall(broken);
  assert.equal(call.before, 'Checking the plans.');
  assert.deepEqual(JSON.parse(call.raw), { name: 'run_command', args: { command: "Get-ChildItem 'Exam Plans\\*.md' | ForEach-Object { $_.Name }" } });
  const proper = dsmlToolCall('x <｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path" string="true">a.md</｜DSML｜parameter></｜DSML｜invoke>');
  assert.deepEqual(JSON.parse(proper.raw), { name: 'read_file', args: { path: 'a.md' } });
  assert.equal(dsmlToolCall('no markup here'), null);
});

test('heavy work in Auto runs Claude as a guide that hands the work to the workers', async () => {
  const { GUIDE_PROMPT } = await import('../lib/levels.js');
  assert.match(GUIDE_PROMPT, /delegate/);
  assert.match(GUIDE_PROMPT, /fast-worker/);
  assert.match(GUIDE_PROMPT, /searcher/);
});

test('a DeepSeek call written as name="X","args":{...} still runs', async () => {
  const { dsmlToolCall } = await import('../lib/apiproviders.js');
  const text = 'Checking.\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="run_command","args":{"command":"dir"}}</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
  const call = dsmlToolCall(text);
  assert.equal(call.before, 'Checking.');
  assert.deepEqual(JSON.parse(call.raw), { name: 'run_command', args: { command: 'dir' } });
});

test('the Google provider (api-geminiweb) is a keyless free preset on the local proxy', () => {
  const p = PRESETS.geminiweb;
  assert.equal(p.name, 'Google');
  assert.equal(p.keyless, true);
  assert.equal(p.group, 'free');
  assert.match(p.baseUrl, /^http:\/\/127\.0\.0\.1:8081\/v1$/);
});

test('the default team has no gemini: entry, and the grader list starts with Google after Groq', () => {
  for (const [role, list] of Object.entries(DEFAULT_TEAM)) if (Array.isArray(list)) assert.ok(!list.some((e) => e.startsWith('gemini:')), role);
  assert.ok(DEFAULT_TEAM.router.includes('api-geminiweb:gemini-4-hydrogen'));
});

test('the built-in providers are Claude only', () => {
  assert.deepEqual(Object.keys(providers), ['claude']);
  assert.equal('gemini' in providers, false);
});

test('the grader list has no paid provider and no Claude entry', () => {
  assert.ok(!DEFAULT_TEAM.router.some((e) => /^(claude|api-deepseek):/.test(e)));
  assert.equal(DEFAULT_TEAM.router[0], 'api-groq:openai/gpt-oss-20b');
});
