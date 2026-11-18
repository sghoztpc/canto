import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { APP_SKILLS, OWN_COMMANDS, OWN_SKILLS, assignCommands, findClaudeSkills, parseSkill, readSkillFile, skillPrompt, slug } from '../lib/skills.js';
import { buildSystemPrompt } from '../lib/markers.js';

async function put(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}
const skillText = (name, description, body = 'Do the thing.') => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

// A small copy of how Claude Code lays its files out.
async function fakeHome() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-skills-'));
  const home = path.join(root, 'home');
  const local = path.join(root, 'local');
  const claude = path.join(home, '.claude');
  await put(path.join(claude, 'skills', 'brainstorming', 'SKILL.md'), skillText('brainstorming', 'Explore ideas first', 'Ask one question at a time.\nSee references/tips.md.'));
  await put(path.join(claude, 'skills', 'brainstorming', 'references', 'tips.md'), '# Tips\nBe curious.');
  await put(path.join(claude, 'skills', 'brainstorming', 'image.png'), 'not text');
  await put(path.join(claude, 'skills', 'synced', 'x', 'pdf', 'SKILL.md'), skillText('pdf', 'synced copy, skipped'));
  await put(path.join(claude, 'commands', 'explain-code.md'), 'Explain this code: $ARGUMENTS');
  await put(path.join(local, 'Claude-Data', 'p', 'local-agent-mode-sessions', 'skills-plugin', 'a', 'b', 'skills', 'pdf', 'SKILL.md'), skillText('pdf', 'Work with PDFs'));
  // An enabled plugin, a disabled one, and one synced twice.
  await put(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: {
    'mem@x': [{ installPath: path.join(claude, 'plugins', 'cache', 'mem') }],
    'off@x': [{ installPath: path.join(claude, 'plugins', 'cache', 'off') }],
  } }));
  await put(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'mem@x': true, 'off@x': false } }));
  await put(path.join(claude, 'plugins', 'cache', 'mem', '.claude-plugin', 'plugin.json'), '{"name": "mem"}');
  await put(path.join(claude, 'plugins', 'cache', 'mem', 'skills', 'search', 'SKILL.md'), skillText('search', 'Search memory'));
  await put(path.join(claude, 'plugins', 'cache', 'mem', 'commands', 'recall.md'), '---\ndescription: Recall things\n---\nRecall $ARGUMENTS');
  await put(path.join(claude, 'plugins', 'cache', 'off', '.claude-plugin', 'plugin.json'), '{"name": "off"}');
  await put(path.join(claude, 'plugins', 'cache', 'off', 'skills', 'hidden', 'SKILL.md'), skillText('hidden', 'Should not appear'));
  const synced = path.join(claude, 'plugins', 'synced', 'acct');
  for (const [copy, age] of [['one', 1000], ['one~g2', 0]]) {
    await put(path.join(synced, copy, '.claude-plugin', 'plugin.json'), '{"name": "superpowers"}');
    await put(path.join(synced, copy, 'skills', 'brainstorming', 'SKILL.md'), skillText('brainstorming', `Superpowers version ${copy}`));
    const t = new Date(Date.now() - age * 1000);
    await utimes(path.join(synced, copy, '.claude-plugin', 'plugin.json'), t, t);
  }
  await put(path.join(synced, '.staging', 'zip', '.claude-plugin', 'plugin.json'), '{"name": "half-downloaded"}');
  return { root, home, local };
}

test('a skill header is read, including quoted and folded descriptions', () => {
  assert.deepEqual(parseSkill(skillText('pdf', 'Work with PDFs', 'Body')), { name: 'pdf', description: 'Work with PDFs', body: 'Body' });
  assert.equal(parseSkill('---\nname: x\ndescription: "Say \\"hi\\""\n---\nB').description, 'Say "hi"');
  assert.equal(parseSkill('---\nname: x\ndescription: >-\n  One line\n  and more\nother: y\n---\nB').description, 'One line and more');
  assert.deepEqual(parseSkill('No header here'), { name: null, description: '', body: 'No header here' });
  assert.equal(parseSkill('﻿---\r\nname: bom\r\n---\r\nBody').name, 'bom');
});

test('command names are safe and short', () => {
  assert.equal(slug('superpowers:Brainstorming'), 'superpowers-brainstorming');
  assert.equal(slug('a'.repeat(40)).length, 30);
  assert.equal(slug('--x--'), 'x');
});

test('skills are found where Claude Code keeps them', async () => {
  const { root, home, local } = await fakeHome();
  try {
    const items = await findClaudeSkills({ home, localAppData: local });
    const seen = items.map((i) => `${i.group}:${i.kind}:${i.name}`).sort();
    assert.deepEqual(seen, [
      `${APP_SKILLS}:skill:pdf`,
      `${OWN_COMMANDS}:command:explain-code`,
      `${OWN_SKILLS}:skill:brainstorming`,
      'mem:command:recall',
      'mem:skill:search',
      'superpowers:skill:brainstorming',
    ]);
    // Of two synced copies, the newer one wins.
    assert.equal(items.find((i) => i.group === 'superpowers').description, 'Superpowers version one~g2');
    assert.equal(items.find((i) => i.name === 'recall').description, 'Recall things');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the first to want a name gets it, and later ones are prefixed', () => {
  const items = [
    { name: 'brainstorming', group: OWN_SKILLS },
    { name: 'brainstorming', group: 'superpowers' },
    { name: 'brainstorming', group: 'superpowers' },
    { name: 'theme', group: 'x' },
  ];
  assert.deepEqual(assignCommands(items, ['theme']).map((i) => i.command), ['brainstorming', 'superpowers-brainstorming', 'superpowers-brainstorming-2', 'x-theme']);
});

test('a skill prompt carries the skill, its files and the request', async () => {
  const { root, home, local } = await fakeHome();
  try {
    const [item] = assignCommands((await findClaudeSkills({ home, localAppData: local })).filter((i) => i.group === OWN_SKILLS), []);
    const prompt = await skillPrompt(item, 'a name for my app');
    assert.match(prompt, /Ask one question at a time/);
    assert.match(prompt, /- references\/tips\.md/);
    assert.doesNotMatch(prompt, /image\.png/);
    assert.match(prompt, /"skill": "brainstorming"/);
    assert.match(prompt, /The request:\n\na name for my app$/);
    assert.doesNotMatch(prompt, /^---/m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a command fills in $ARGUMENTS', async () => {
  const { root, home, local } = await fakeHome();
  try {
    const [item] = assignCommands((await findClaudeSkills({ home, localAppData: local })).filter((i) => i.kind === 'command' && i.group === OWN_COMMANDS), []);
    assert.match(await skillPrompt(item, 'x = 1'), /Explain this code: x = 1/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a skill whose file has gone says how to fix it', async () => {
  await assert.rejects(skillPrompt({ kind: 'skill', name: 'gone', command: 'gone', file: path.join(os.tmpdir(), 'no-such-skill', 'SKILL.md') }, ''), /Import again/);
});

test('only files inside a skill\'s own folder can be read', async () => {
  const { root, home, local } = await fakeHome();
  try {
    const item = (await findClaudeSkills({ home, localAppData: local })).find((i) => i.group === OWN_SKILLS);
    assert.match(await readSkillFile(item, 'references/tips.md'), /Be curious/);
    await assert.rejects(readSkillFile(item, '../../commands/explain-code.md'), /outside/);
    await assert.rejects(readSkillFile(item, path.join(home, '.claude', 'settings.json')), /outside/);
    await assert.rejects(readSkillFile(item, 'references'), /not a file/);
    await assert.rejects(readSkillFile(item, 'nope.md'), /not in this skill/);
    await assert.rejects(readSkillFile(item, ''), /Say which file/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('many connector tools are listed by name only, with a lookup tool', async () => {
  const { describeConnectors, CONNECTOR_DOCS_LIMIT } = await import('../lib/markers.js');
  const tool = (connector, name, size = 50) => ({ name: `mcp__${connector}__${name}`, description: 'd'.repeat(size), schema: { properties: { q: { type: 'string' } } } });
  const few = describeConnectors([tool('docs', 'search')]);
  assert.match(few, /mcp__docs__search \{"properties"/);
  assert.doesNotMatch(few, /connector_tools/);
  const many = Array.from({ length: 120 }, (_, i) => tool(i % 2 ? 'rea' : 'notes', `tool_${i}`, 200));
  const compact = describeConnectors(many);
  assert.match(compact, /connector_tools \{"connector": "NAME", "tools"/);
  assert.match(compact, /- rea: tool_1, tool_3/);
  assert.doesNotMatch(compact, /"properties"/);
  assert.ok(compact.length < CONNECTOR_DOCS_LIMIT, `${compact.length} characters`);
  assert.equal(describeConnectors([]), '');
});

test('the skill file tool is described only once a skill is in use', () => {
  const themes = [{ id: 'ember', name: 'Ember', desc: 'x' }];
  assert.doesNotMatch(buildSystemPrompt(themes, 'ember', {}), /read_skill_file/);
  const prompt = buildSystemPrompt(themes, 'ember', { skills: [{ command: 'pdf', name: 'pdf' }] });
  assert.match(prompt, /read_skill_file/);
  assert.match(prompt, /<tool_call>/);
  assert.match(prompt, /file and command tools are unavailable/);
});

test('a skill marked disable-model-invocation is started by name only, never found by the model', async () => {
  const { parseSkill, searchSkills } = await import('../lib/skills.js');
  assert.equal(parseSkill('---\nname: grill-me\ndescription: interview\ndisable-model-invocation: true\n---\nbody').byNameOnly, true);
  assert.equal(parseSkill('---\nname: x\ndescription: interview\n---\nbody').byNameOnly, undefined);
  const items = [{ command: 'grill-me', name: 'grill-me', description: 'interview the user', group: 'g', byNameOnly: true }, { command: 'grilling', name: 'grilling', description: 'interview the user', group: 'g' }];
  assert.deepEqual(searchSkills(items, 'interview').map((s) => s.command), ['grilling']);
});
