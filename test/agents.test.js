import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KIT_AGENTS, REPORT_LIMIT, agentReport, agentSystem, agentsPrompt, loadAgents, mentionedAgent, parseAgent, routeMatches } from '../lib/agents.js';
import { buildSystemPrompt, toModelMessages } from '../lib/markers.js';
import { DEFAULT_SETTINGS, mergeSettings } from '../lib/settings.js';

// The agent files exactly as the Smart Orchestrator Kit v2.1.3 ships them.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agents');
const kitFile = (name) => readFile(path.join(FIXTURES, `${name}.md`), 'utf8');

async function put(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

const READS = ['read_file', 'list_dir', 'search_files'];

test('the kit\'s five agent files load with the routes the kit sets', async () => {
  const expected = {
    architect: { model: 'opus', effort: 'high', permissionMode: 'plan', tools: READS },
    'deep-reasoner': { model: 'opus', effort: 'xhigh', permissionMode: 'plan', tools: READS },
    'fable-planner': { model: 'fable', effort: 'xhigh', permissionMode: 'plan', tools: READS },
    'fast-worker': { model: 'haiku', effort: 'low', permissionMode: 'default', tools: [...READS, 'edit_file', 'write_file', 'run_command'] },
    'qa-reviewer': { model: 'sonnet', effort: 'high', permissionMode: 'default', tools: [...READS, 'run_command'] },
  };
  assert.deepEqual([...KIT_AGENTS].sort(), Object.keys(expected).sort());
  for (const [name, route] of Object.entries(expected)) {
    const agent = parseAgent(await kitFile(name));
    assert.equal(agent.error, undefined, name);
    assert.equal(agent.name, name);
    assert.deepEqual({ model: agent.model, effort: agent.effort, permissionMode: agent.permissionMode, tools: agent.tools }, route, name);
    assert.ok(agent.description.length > 40 && agent.prompt.includes('Nested delegation is prohibited'), name);
  }
});

test('an agent file never gets more than it asks for, and a bad one is refused', () => {
  const file = (settings) => `---\nname: architect\ndescription: d\n${settings}\n---\n\nDo the work.`;
  // Bash and PowerShell are one tool here, and a tool Canto does not have is left out.
  const agent = parseAgent(file('tools: Read, Bash, PowerShell, NotebookEdit\nmodel: opus\neffort: high'));
  assert.deepEqual(agent.tools, ['read_file', 'run_command']);
  assert.equal(agent.permissionMode, 'default');
  assert.match(parseAgent(file('tools: Read\nmodel: gpt-9\neffort: high')).error, /model/);
  assert.match(parseAgent(file('tools: Read\nmodel: opus\neffort: turbo')).error, /effort/);
  assert.match(parseAgent(file('tools: Read\nmodel: opus\neffort: high\npermissionMode: bypassPermissions')).error, /permissionMode/);
  assert.match(parseAgent(file('tools: NotebookEdit\nmodel: opus\neffort: high')).error, /tool/);
  assert.match(parseAgent('no settings here').error, /settings block/);
  assert.match(parseAgent('---\nname: architect\ntools: Read\nmodel: opus\neffort: high\n---\n').error, /instructions/);
});

test('agents come from the user\'s folder, and a file in the chat\'s folder wins', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-agents-'));
  const home = path.join(root, 'home');
  const repo = path.join(root, 'repo');
  try {
    for (const name of KIT_AGENTS) await put(path.join(home, '.claude', 'agents', `${name}.md`), await kitFile(name));
    // Not one of the kit's five, so it is never loaded.
    await put(path.join(home, '.claude', 'agents', 'python-pro.md'), (await kitFile('architect')).replace('name: architect', 'name: python-pro'));
    let agents = await loadAgents({ home, folder: repo });
    assert.deepEqual(agents.map((a) => a.name), [...KIT_AGENTS, 'searcher']);

    await put(path.join(repo, '.claude', 'agents', 'architect.md'), (await kitFile('architect')).replace('effort: high', 'effort: max'));
    agents = await loadAgents({ home, folder: repo });
    assert.equal(agents.find((a) => a.name === 'architect').effort, 'max');
    assert.ok(agents.find((a) => a.name === 'architect').file.startsWith(repo));

    // A file that names another agent inside cannot stand in for this one.
    await put(path.join(repo, '.claude', 'agents', 'qa-reviewer.md'), await kitFile('fast-worker'));
    agents = await loadAgents({ home, folder: repo });
    assert.equal(agents.some((a) => a.name === 'qa-reviewer'), false);
    assert.equal(agents.length, 5, 'four kit agents and the searcher');

    assert.deepEqual((await loadAgents({ home: path.join(root, 'nobody'), folder: null })).map((a) => a.name), ['searcher']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an agent whose file was removed is not offered', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-agents-'));
  const home = path.join(root, 'home');
  try {
    // As on a plan without Fable: the user deleted fable-planner.md from Claude Code.
    for (const name of KIT_AGENTS.filter((n) => n !== 'fable-planner')) await put(path.join(home, '.claude', 'agents', `${name}.md`), await kitFile(name));
    const agents = await loadAgents({ home, folder: null });
    assert.deepEqual(agents.map((a) => a.name), ['architect', 'deep-reasoner', 'fast-worker', 'qa-reviewer', 'searcher']);
    assert.doesNotMatch(agentsPrompt(agents), /fable/i);
    assert.equal(mentionedAgent('@agent-fable-planner plan it', agents), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('@agent-NAME picks a known agent, and nothing else does', async () => {
  const agents = [parseAgent(await kitFile('architect')), parseAgent(await kitFile('qa-reviewer'))];
  assert.equal(mentionedAgent('@agent-architect look at this', agents).name, 'architect');
  assert.equal(mentionedAgent('please (@agent-qa-reviewer) check', agents).name, 'qa-reviewer');
  assert.equal(mentionedAgent('ask the architect about it', agents), null);
  assert.equal(mentionedAgent('mail me@agent-architect.com', agents), null);
  assert.equal(mentionedAgent('@agent-python-pro then @agent-architect', agents).name, 'architect');
});

test('the parent is told about delegate, each route, and the Fable rule', async () => {
  const agents = await Promise.all(KIT_AGENTS.map(async (name) => parseAgent(await kitFile(name))));
  const text = agentsPrompt(agents);
  assert.match(text, /delegate \{"agent": "NAME", "task": "\.\.\."\}/);
  assert.match(text, /- architect \(opus, high; reads only\)/);
  assert.match(text, /- deep-reasoner \(opus, xhigh; reads only\)/);
  assert.match(text, /- fast-worker \(haiku, low; edits and commands, which ask the user\)/);
  assert.match(text, /- qa-reviewer \(sonnet, high; reads and commands, no edits\)/);
  assert.match(text, /- fable-planner \(fable, xhigh; reads only\)/);
  assert.match(text, /only when the user asks for Fable by name/);
  assert.ok(text.length < 2600, `the list is in every message, so it stays short (${text.length})`);
  assert.equal(agentsPrompt([]), '');
});

test('the system prompt lists subagents only when a folder is connected', async () => {
  const agents = [parseAgent(await kitFile('architect'))];
  const themes = [{ id: 'koi-pond', name: 'Koi', desc: 'fish' }];
  assert.match(buildSystemPrompt(themes, 'koi-pond', { workspace: 'C:\\work', folders: ['C:\\work'], agents }), /Subagents: you can hand/);
  assert.doesNotMatch(buildSystemPrompt(themes, 'koi-pond', { workspace: 'C:\\work', folders: ['C:\\work'] }), /Subagents/);
  assert.doesNotMatch(buildSystemPrompt(themes, 'koi-pond', { agents, autoSkills: 3 }), /Subagents/);
});

test('an agent is told about its own tools and no others', async () => {
  const architect = agentSystem(parseAgent(await kitFile('architect')), { folders: ['C:\\work'], shell: 'Windows PowerShell 5.1' });
  assert.match(architect, /^You are the architecture specialist/);
  assert.match(architect, /- read_file \{/);
  assert.match(architect, /- list_dir \{/);
  assert.match(architect, /- search_files \{/);
  assert.doesNotMatch(architect, /- (edit_file|write_file|run_command) \{/);
  assert.doesNotMatch(architect, /Commands run in/);
  assert.doesNotMatch(architect, /delegate \{/);

  const qa = agentSystem(parseAgent(await kitFile('qa-reviewer')), { folders: ['C:\\work', 'D:\\more'], shell: 'Windows PowerShell 5.1' });
  assert.match(qa, /- run_command \{/);
  assert.match(qa, /Commands run in Windows PowerShell 5\.1/);
  assert.match(qa, /Bash or PowerShell is run_command/);
  assert.doesNotMatch(qa, /- (edit_file|write_file) \{/);
  assert.match(qa, /C:\\work \(relative paths and commands start here\)/);
});

test('a subagent\'s own tool calls are not sent to the parent model, but its report is', () => {
  const chat = [
    { role: 'user', parts: [{ t: 'text', text: '@agent-architect plan it' }] },
    { role: 'assistant', parts: [
      { t: 'tool', name: 'delegate', args: { agent: 'architect', task: 'plan it' }, status: 'ok', result: 'THE REPORT' },
      { t: 'tool', name: 'read_file', args: { path: 'secret-notes.txt' }, status: 'ok', result: 'FILE BODY', agent: 'architect' },
      { t: 'text', text: 'Here is the plan.' },
    ] },
  ];
  const sent = toModelMessages(chat).map((m) => m.text).join('\n');
  assert.match(sent, /"name":"delegate"/);
  assert.match(sent, /THE REPORT/);
  assert.doesNotMatch(sent, /FILE BODY|secret-notes/);
  assert.match(sent, /Here is the plan\./);
});

test('a report says which model ran, and flags a route that was overridden', async () => {
  const agent = parseAgent(await kitFile('architect'));
  assert.equal(routeMatches('opus', 'claude-opus-5-5'), true);
  assert.equal(routeMatches('fable', 'claude-opus-5-5'), false);
  assert.equal(routeMatches('opus', null), false);

  const good = agentReport({ agent, observed: 'claude-opus-5-5', steps: 3, text: 'Plan.', finished: true });
  assert.match(good, /^\[Subagent architect\. Configured: opus, effort high\. Model that ran: claude-opus-5-5\. Tool steps: 3\.\]\n\nPlan\.$/);
  assert.match(agentReport({ agent, observed: 'claude-sonnet-5-5', steps: 0, text: 'x', finished: true }), /NOT the configured opus family/);
  assert.match(agentReport({ agent, observed: null, steps: 0, text: 'x', finished: true }), /only configured/);
  assert.match(agentReport({ agent, observed: 'claude-opus-5-5', steps: 20, text: 'x', finished: false }), /ran out of tool steps/);
  assert.match(agentReport({ agent, observed: 'claude-opus-5-5', steps: 0, text: '', finished: true }), /returned no text/);
  const long = agentReport({ agent, observed: 'claude-opus-5-5', steps: 0, text: 'y'.repeat(REPORT_LIMIT + 50), finished: true });
  assert.match(long, /cut here/);
  assert.ok(long.length < REPORT_LIMIT + 300);
});

test('subagents are on by default and can be switched off', () => {
  assert.equal(DEFAULT_SETTINGS.orchestrator, true);
  assert.equal(mergeSettings({}, { orchestrator: false }, new Set()).orchestrator, false);
  assert.equal(mergeSettings({}, { orchestrator: 'yes' }, new Set()).orchestrator, true);
});

test('Fable is not offered as a chat model', async () => {
  const { CLAUDE_MODELS } = await import('../lib/providers.js');
  assert.deepEqual(CLAUDE_MODELS, ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
});

test("Claude Code's web tools become the web-search connector, and the agent is told how to call them", async () => {
  const { agentSystem } = await import('../lib/agents.js');
  const agent = parseAgent('---\nname: searcher\ndescription: d\ntools: Read, WebSearch, WebFetch\nmodel: haiku\neffort: low\n---\n\nFind things.');
  assert.deepEqual(agent.tools, ['read_file', 'mcp__web-search__search', 'mcp__web-search__fetch_content']);
  const system = agentSystem(agent, { folders: ['C:/work'], connectorTools: [{ name: 'mcp__web-search__search', schema: { query: 'string' }, description: 'Search DuckDuckGo' }, { name: 'mcp__browser__browser_click', schema: {}, description: 'Click' }] });
  assert.match(system, /- mcp__web-search__search \{"query":"string"\}: Search DuckDuckGo/);
  assert.doesNotMatch(system, /browser_click/);
});
