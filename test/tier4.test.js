import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import {
  toClaudeToolEvent,
  normalizeHooksConfig,
  mergeHooksConfigs,
  hookMatches,
  loadHooks,
  runHooks,
  defaultRunCommand,
} from '../lib/hooks.js';
import { findMemoryFiles, loadMemory, memoryPrompt, parseRuleFrontmatter } from '../lib/memory.js';
import { foundSoFar, formatStructuredHandoff } from '../lib/contextsize.js';
import { agentReport, agentSystem, parseAgent } from '../lib/agents.js';

// ---------------------------------------------------------------- Tier 4 #16: Hooks

test('Tier 4 #16: toClaudeToolEvent maps Canto tools and relative paths to Claude Code format', () => {
  const mapped = toClaudeToolEvent('edit_file', { path: 'src/app.py', old: 'a', new: 'b' }, 'C:\\Repo');
  assert.equal(mapped.claudeName, 'Edit');
  assert.equal(mapped.cantoName, 'edit_file');
  assert.equal(mapped.toolInput.file_path, path.resolve('C:\\Repo', 'src/app.py'));

  const abs = toClaudeToolEvent('write_file', { path: 'C:\\Repo\\out.txt', content: 'hi' }, 'C:\\Repo');
  assert.equal(abs.claudeName, 'Write');
  assert.equal(abs.toolInput.file_path, 'C:\\Repo\\out.txt');
});

test('Tier 4 #16: normalizeHooksConfig, mergeHooksConfigs, and hookMatches work with Claude Code settings.json and data/hooks.json', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'canto-hooks-'));
  try {
    const home = path.join(tmp, 'home');
    const claudeDir = path.join(home, '.claude');
    await mkdir(claudeDir, { recursive: true });
    await writeFile(path.join(claudeDir, 'settings.json'), JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'echo backup', timeout: 5 }] },
        ],
      },
    }));
    const hooksFile = path.join(tmp, 'hooks.json');
    await writeFile(hooksFile, JSON.stringify({
      PreToolUse: [
        { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'echo backup' }, { type: 'command', command: 'echo check' }] },
      ],
      PostToolUse: [
        { matcher: 'Edit', hooks: [{ type: 'command', command: 'echo format' }] },
      ],
      Stop: [
        { hooks: [{ type: 'command', command: 'echo done' }] },
      ],
    }));

    const loaded = await loadHooks({ home, hooksFile });
    assert.equal(loaded.PreToolUse.length, 2);
    // Duplicate (Edit|Write :: echo backup) is deduplicated across ~/.claude/settings.json and data/hooks.json.
    const preCmds = loaded.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
    assert.deepEqual(preCmds, ['echo backup', 'echo check']);
    assert.equal(loaded.PostToolUse[0].hooks[0].command, 'echo format');
    assert.equal(loaded.Stop[0].hooks[0].command, 'echo done');

    assert.equal(hookMatches('Edit|Write|MultiEdit', 'edit_file'), true);
    assert.equal(hookMatches('Edit|Write|MultiEdit', 'write_file'), true);
    assert.equal(hookMatches('Edit|Write|MultiEdit', 'read_file'), false);
    assert.equal(hookMatches('*', 'read_file'), true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Tier 4 #16: runHooks blocks PreToolUse on exit code 2, warns on other non-zero exit codes, and runs real commands', async () => {
  const hooksConfig = normalizeHooksConfig({
    PreToolUse: [
      { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'guard-cmd' }] },
    ],
    PostToolUse: [
      { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'format-cmd' }] },
    ],
  });

  // Exit code 2 blocks PreToolUse and returns stderr as reason.
  const blocked = await runHooks({
    event: 'PreToolUse',
    hooksConfig,
    chatId: 'c1',
    workspace: 'C:\\Work',
    toolName: 'write_file',
    toolArgs: { path: 'secret.py' },
    exec: async () => ({ code: 2, stdout: '', stderr: 'Cannot overwrite secret.py' }),
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.reason, 'Cannot overwrite secret.py');
  assert.equal(blocked.ran, 1);

  // Non-matching tool skips the hook completely.
  const skipped = await runHooks({
    event: 'PreToolUse',
    hooksConfig,
    toolName: 'read_file',
    toolArgs: { path: 'secret.py' },
    exec: async () => { throw new Error('Should not run'); },
  });
  assert.equal(skipped.blocked, false);
  assert.equal(skipped.ran, 0);

  // Exit code 1 on PostToolUse records a warning without blocking.
  const warned = await runHooks({
    event: 'PostToolUse',
    hooksConfig,
    toolName: 'edit_file',
    toolArgs: { path: 'a.py' },
    toolResult: 'Edited a.py',
    exec: async () => ({ code: 1, stdout: '', stderr: 'black not installed' }),
  });
  assert.equal(warned.blocked, false);
  assert.equal(warned.warnings.length, 1);
  assert.match(warned.warnings[0], /black not installed/);

  // Real subprocess execution via defaultRunCommand.
  const realRes = await defaultRunCommand(
    `"${process.execPath}" -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const j=JSON.parse(d);process.stdout.write(j.tool_name+':'+j.tool_input.file_path);})"`,
    JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'test.py' } }),
    { timeoutMs: 5000 },
  );
  assert.equal(realRes.code, 0);
  assert.equal(realRes.stdout, 'Edit:test.py');
});

// ---------------------------------------------------------------- Tier 4 #17: Modular rules/*.md

test('Tier 4 #17: parseRuleFrontmatter extracts optional paths/globs and findMemoryFiles/loadMemory load rules/*.md', async () => {
  const parsed = parseRuleFrontmatter('---\npaths:\n  - "src/**/*.ts"\n  - "lib/*.js"\n---\nUse strict types.');
  assert.deepEqual(parsed.paths, ['src/**/*.ts', 'lib/*.js']);
  assert.equal(parsed.body, 'Use strict types.');

  const inlineParsed = parseRuleFrontmatter('---\npaths: ["test/*.test.js"]\n---\nAlways assert.');
  assert.deepEqual(inlineParsed.paths, ['test/*.test.js']);
  assert.equal(inlineParsed.body, 'Always assert.');

  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-rules-'));
  try {
    const home = path.join(root, 'home');
    const repo = path.join(root, 'repo');
    await mkdir(path.join(home, '.claude', 'rules'), { recursive: true });
    await mkdir(path.join(repo, '.claude', 'rules', 'sub'), { recursive: true });

    await writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'User main');
    await writeFile(path.join(home, '.claude', 'rules', '01-style.md'), 'User style rule');
    await writeFile(path.join(repo, 'CLAUDE.md'), 'Repo main');
    await writeFile(path.join(repo, '.claude', 'rules', 'api.md'), '---\npaths:\n  - "server/*.js"\n---\nAPI rule body');
    await writeFile(path.join(repo, '.claude', 'rules', 'sub', 'nested.md'), 'Nested rule');

    const found = (await findMemoryFiles({ home, folder: repo })).filter((f) => f.path.startsWith(root));
    assert.equal(found.length, 5);
    assert.equal(found[1].rule, true);
    assert.equal(found[1].scope, 'user');
    assert.equal(found[3].rule, true);
    assert.equal(found[3].scope, 'project');

    const loaded = (await loadMemory({ home, folder: repo })).filter((f) => f.path.startsWith(root));
    const apiRule = loaded.find((f) => f.path.endsWith('api.md'));
    assert.equal(apiRule.rule, true);
    assert.deepEqual(apiRule.paths, ['server/*.js']);
    assert.equal(apiRule.text, 'API rule body');

    const prompt = memoryPrompt(loaded);
    assert.match(prompt, /applies to: server\/\*\.js/);
    assert.match(prompt, /API rule body/);
    assert.match(prompt, /Nested rule/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- Tier 4 #18: Structured Agent Handoff

test('Tier 4 #18: foundSoFar and agentReport produce structured handoff (Context / Files / Findings / Open questions)', () => {
  const note = foundSoFar([
    { name: 'read_file', args: { path: 'lib/auth.js' }, status: 'ok', result: 'token check at line 42' },
    { name: 'run_command', args: { command: 'npm test' }, status: 'error', result: '1 test failed' },
  ]);
  assert.match(note, /## Context/);
  assert.match(note, /## Files\n- lib\/auth\.js/);
  assert.match(note, /## Findings/);
  assert.match(note, /## Open questions\nUnresolved tool errors: run_command \(error\)\./);

  const doc = formatStructuredHandoff({
    context: 'Investigated login timeout',
    files: ['lib/auth.js'],
    findings: ['- Token expires before refresh\n'],
    openQuestions: 'Should refresh window be 5m?',
  });
  assert.match(doc, /## Context\nInvestigated login timeout/);
  assert.match(doc, /## Files\n- lib\/auth\.js/);
  assert.match(doc, /## Findings\n- Token expires before refresh/);
  assert.match(doc, /## Open questions\nShould refresh window be 5m\?/);

  const agent = parseAgent('---\nname: searcher\ndescription: d\ntools: Read\nmodel: haiku\neffort: low\n---\n\nFind things.');
  const sys = agentSystem(agent, { folders: ['C:\\work'] });
  assert.match(sys, /## Context/);
  assert.match(sys, /## Findings/);
  assert.match(sys, /## Files/);
  assert.match(sys, /## Open questions/);

  const rep = agentReport({
    agent,
    observed: 'claude-haiku-5-5',
    steps: 2,
    text: '## Context\nSearched auth.\n\n## Findings\n- Found bug.\n\n## Files\n- lib/auth.js\n\n## Open questions\nNone.',
    finished: true,
    files: ['lib/auth.js', 'lib/auth.js'],
  });
  assert.match(rep, /\[Handoff — Files: lib\/auth\.js\]$/);
});
