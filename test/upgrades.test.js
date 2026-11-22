import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { extractTurnCheckpoint, findUndoTarget, restoreCheckpoint } from '../lib/checkpoints.js';
import { clearHooksCache, loadHooks } from '../lib/hooks.js';
import { isParallelReadCall, toModelMessages, PARALLEL_READ_TOOLS, MAX_PARALLEL_READS } from '../lib/markers.js';
import { loadMemory, matchesRulePaths } from '../lib/memory.js';
import { buildRepoMap, extractSymbols, repoMapPrompt } from '../lib/repomap.js';
import { mergeSettings } from '../lib/settings.js';
import { resolveInside, ToolError } from '../lib/tools.js';
import { detectVerifyCmd } from '../lib/verify.js';
import { stepBudgetFor } from '../server/turn-runner.js';

describe('Upgrade 1: Parallel Read-Only Tool Calls', () => {
  it('identifies parallel read-only calls and rejects mutating or malformed calls', () => {
    assert.equal(MAX_PARALLEL_READS, 6);
    assert.ok(PARALLEL_READ_TOOLS.has('read_file'));
    assert.ok(PARALLEL_READ_TOOLS.has('list_dir'));
    assert.ok(PARALLEL_READ_TOOLS.has('search_files'));

    assert.equal(isParallelReadCall(JSON.stringify({ name: 'read_file', args: { path: 'a.js' } })), true);
    assert.equal(isParallelReadCall(JSON.stringify({ name: 'list_dir', args: { path: '.' } })), true);
    assert.equal(isParallelReadCall(JSON.stringify({ name: 'search_files', args: { query: 'foo' } })), true);

    assert.equal(isParallelReadCall(JSON.stringify({ name: 'write_file', args: { path: 'a.js', content: '' } })), false);
    assert.equal(isParallelReadCall(JSON.stringify({ name: 'edit_file', args: { path: 'a.js', old: 'a', new: 'b' } })), false);
    assert.equal(isParallelReadCall(JSON.stringify({ name: 'run_command', args: { command: 'ls' } })), false);
    assert.equal(isParallelReadCall('not-json'), false);
    assert.equal(isParallelReadCall(''), false);
  });

  it('groups batched tool calls in toModelMessages while preserving single-tool messages', () => {
    const messages = [
      { role: 'user', parts: [{ t: 'text', text: 'Read two files' }] },
      {
        role: 'assistant',
        parts: [
          { t: 'text', text: 'Reading both.' },
          { t: 'tool', id: 't1', batchId: 'b1', name: 'read_file', args: { path: 'a.js' }, result: 'content A' },
          { t: 'tool', id: 't2', batchId: 'b1', name: 'read_file', args: { path: 'b.js' }, result: 'content B' },
          { t: 'tool', id: 't3', name: 'edit_file', args: { path: 'a.js', old: '1', new: '2' }, result: 'Edited a.js.' },
          { t: 'text', text: 'Done.' },
        ],
      },
    ];
    const out = toModelMessages(messages);
    assert.equal(out.length, 6);
    assert.equal(out[1].role, 'assistant');
    assert.ok(out[1].text.includes('Reading both.'));
    assert.ok(out[1].text.includes('"a.js"'));
    assert.ok(out[1].text.includes('"b.js"'));
    assert.equal(out[2].role, 'user');
    assert.ok(out[2].text.includes('content A'));
    assert.ok(out[2].text.includes('content B'));
    assert.equal(out[3].role, 'assistant');
    assert.ok(out[3].text.includes('"edit_file"'));
    assert.equal(out[4].role, 'user');
    assert.ok(out[4].text.includes('Edited a.js.'));
    assert.equal(out[5].role, 'assistant');
    assert.equal(out[5].text, 'Done.');
  });
});

describe('Upgrade 2: Auto-Generated Repo Map', () => {
  it('extracts JS/TS and Python top-level symbols cleanly', () => {
    const js = [
      'export async function loadData() {}',
      'export const API_URL = "http://localhost";',
      'export class Store {}',
      'function helperFn() {}',
      'const ignoredLocal = 1;',
    ].join('\n');
    assert.deepEqual(extractSymbols('.js', js), ['loadData', 'API_URL', 'Store', 'helperFn']);

    const py = [
      'class Model:',
      '    pass',
      'def train_model():',
      '    pass',
      'async def fetch_batch():',
      '    pass',
      'def _private_helper():',
      '    pass',
    ].join('\n');
    assert.deepEqual(extractSymbols('.py', py), ['Model', 'train_model', 'fetch_batch']);
    assert.deepEqual(extractSymbols('.js', ''), []);
  });

  it('builds a compact repo map skipping ignored directories and respecting maxChars', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-repomap-'));
    try {
      await mkdir(path.join(dir, 'src'), { recursive: true });
      await mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
      await mkdir(path.join(dir, '.git'), { recursive: true });
      await writeFile(path.join(dir, 'index.js'), 'export function main() {}\n');
      await writeFile(path.join(dir, 'src', 'utils.py'), 'def parse_csv():\n    pass\n');
      await writeFile(path.join(dir, 'node_modules', 'pkg', 'ignored.js'), 'export function nope() {}\n');
      await writeFile(path.join(dir, '.git', 'config.js'), 'export function nope2() {}\n');
      await writeFile(path.join(dir, 'README.md'), '# Ignore non-code\n');

      const map = await buildRepoMap(dir);
      assert.equal(map.fileCount, 2);
      assert.equal(map.truncated, false);
      assert.ok(map.text.includes('index.js: main'));
      assert.ok(map.text.includes('src/utils.py: parse_csv'));
      assert.ok(!map.text.includes('ignored.js'));
      assert.ok(!map.text.includes('config.js'));

      const prompt = repoMapPrompt(map);
      assert.ok(prompt.includes('# Workspace Map'));
      assert.equal(repoMapPrompt({ text: '' }), '');

      const small = await buildRepoMap(dir, { maxChars: 55 });
      assert.equal(small.truncated, true);
      assert.ok(small.text.includes('...'));

      const missing = await buildRepoMap(path.join(dir, 'does-not-exist'));
      assert.equal(missing.fileCount, 0);
      assert.equal(missing.text, '');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Upgrade 3: File Checkpoints and /undo', () => {
  it('extracts earliest pre-turn snapshot per path and finds latest undoable turn', () => {
    const msg1 = {
      id: 'm1',
      role: 'assistant',
      parts: [
        { t: 'tool', name: 'edit_file', change: { path: 'a.txt', before: 'v0', after: 'v1' } },
        { t: 'tool', name: 'edit_file', change: { path: 'a.txt', before: 'v1', after: 'v2' } },
        { t: 'tool', name: 'write_file', change: { path: 'new.txt', before: null, after: 'hello' } },
        { t: 'tool', name: 'write_file', change: { path: 'bin.dat', skipped: 'binary' } },
      ],
    };
    const msg2 = {
      id: 'm2',
      role: 'assistant',
      undone: true,
      parts: [{ t: 'tool', name: 'edit_file', change: { path: 'b.txt', before: 'x', after: 'y' } }],
    };

    const cp = extractTurnCheckpoint(msg1);
    assert.deepEqual(cp, [
      { path: 'a.txt', before: 'v0' },
      { path: 'new.txt', before: null },
    ]);

    const latest = findUndoTarget([msg1, msg2]);
    assert.equal(latest?.message.id, 'm1');
    assert.equal(findUndoTarget([msg1, msg2], 'm2'), null);
    assert.equal(findUndoTarget([msg1, msg2], 'm1')?.message.id, 'm1');
  });

  it('restores modified files, deletes newly created files, and blocks path traversal', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-undo-'));
    try {
      const existing = path.join(dir, 'a.txt');
      const created = path.join(dir, 'new.txt');
      await writeFile(existing, 'modified content', 'utf8');
      await writeFile(created, 'brand new', 'utf8');

      // Path escape must abort BEFORE touching disk
      await assert.rejects(
        () => restoreCheckpoint([dir], [
          { path: 'a.txt', before: 'original' },
          { path: '../escape.txt', before: 'pwn' },
        ], { resolveInside }),
        ToolError,
      );
      assert.equal(await readFile(existing, 'utf8'), 'modified content');

      // Valid restore
      const res = await restoreCheckpoint([dir], [
        { path: 'a.txt', root: dir, before: 'original' },
        { path: 'new.txt', root: dir, before: null },
        { path: '.env', root: dir, before: 'SECRET=1' },
      ], { resolveInside });
      assert.deepEqual(res.restored, ['a.txt']);
      assert.deepEqual(res.deleted, ['new.txt']);
      assert.equal(res.skipped.length, 1);
      assert.equal(res.skipped[0].path, '.env');
      assert.equal(await readFile(existing, 'utf8'), 'original');
      await assert.rejects(() => stat(created), { code: 'ENOENT' });

      // Wrong originating workspace root must be rejected
      const otherDir = await mkdtemp(path.join(os.tmpdir(), 'canto-undo-other-'));
      try {
        await assert.rejects(
          () => restoreCheckpoint([dir], [{ path: 'a.txt', root: otherDir, before: 'x' }], { resolveInside }),
          ToolError,
        );
      } finally {
        await rm(otherDir, { recursive: true, force: true });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Compact Mode Menu Defaults', () => {
  it('validates and preserves defaultMode, defaultContext, defaultTeam, and defaultVerifyCmd', () => {
    const themeIds = new Set(['ember']);
    const s = mergeSettings({}, {
      defaultMode: 'acceptEdits',
      defaultContext: 'dev',
      defaultTeam: 'off',
      defaultVerifyCmd: 'npm test',
    }, themeIds);
    assert.equal(s.defaultMode, 'acceptEdits');
    assert.equal(s.defaultContext, 'dev');
    assert.equal(s.defaultTeam, 'off');
    assert.equal(s.defaultVerifyCmd, 'npm test');

    const bad = mergeSettings(s, {
      defaultContext: 'invalid',
      defaultTeam: 'invalid',
      defaultVerifyCmd: 'x'.repeat(301),
    }, themeIds);
    assert.equal(bad.defaultContext, 'dev');
    assert.equal(bad.defaultTeam, 'off');
    assert.equal(bad.defaultVerifyCmd, 'npm test');
  });

  it('auto-detects project verify commands from workspace files', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-verify-detect-'));
    try {
      assert.equal(await detectVerifyCmd(dir), null);
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
      assert.equal(await detectVerifyCmd(dir), null);
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
      assert.equal(await detectVerifyCmd(dir), 'npm test');
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { verify: 'node scripts/verify.mjs', test: 'node --test' } }));
      assert.equal(await detectVerifyCmd(dir), 'npm run verify');
      await rm(path.join(dir, 'package.json'));
      await writeFile(path.join(dir, 'pyproject.toml'), '[tool.pytest]\n');
      assert.equal(await detectVerifyCmd(dir), 'pytest');
      await rm(path.join(dir, 'pyproject.toml'));
      await writeFile(path.join(dir, 'Cargo.toml'), '[package]\n');
      assert.equal(await detectVerifyCmd(dir), 'cargo test');
      await rm(path.join(dir, 'Cargo.toml'));
      await writeFile(path.join(dir, 'go.mod'), 'module example\n');
      assert.equal(await detectVerifyCmd(dir), 'go test ./...');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Heavy-Task Bottleneck Fixes', () => {
  it('filters path-scoped rules/*.md against activePaths', async () => {
    assert.equal(matchesRulePaths(['src/*.js'], ['src/app.js']), true);
    assert.equal(matchesRulePaths(['src/**/*.ts'], ['src/a/b/c.ts']), true);
    assert.equal(matchesRulePaths(['*.sql'], ['db/schema.sql']), true);
    assert.equal(matchesRulePaths(['src/*.js'], ['docs/readme.md']), false);
    const t0 = Date.now();
    assert.equal(matchesRulePaths(['**/**/**/**/**/**/**/**/**/**/**/x'], ['a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/y']), false);
    assert.ok(Date.now() - t0 < 200, 'glob matching is ReDoS-proof');

    const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-rules-scope-'));
    try {
      await mkdir(path.join(dir, '.claude', 'rules'), { recursive: true });
      await writeFile(path.join(dir, '.claude', 'rules', 'global.md'), 'Always be concise.\n');
      await writeFile(path.join(dir, '.claude', 'rules', 'js-only.md'), '---\npaths: ["src/*.js"]\n---\nUse strict mode.\n');
      await writeFile(path.join(dir, '.claude', 'rules', 'sql-only.md'), '---\npaths: ["*.sql"]\n---\nUppercase SQL.\n');

      const loaded = await loadMemory({ home: null, folder: dir, activePaths: ['src/index.js'] });
      const byName = Object.fromEntries(loaded.map((f) => [path.basename(f.path), f]));
      assert.equal(byName['global.md'].skippedByPath, undefined);
      assert.ok(byName['global.md'].text.includes('Always be concise'));
      assert.equal(byName['js-only.md'].skippedByPath, undefined);
      assert.ok(byName['js-only.md'].text.includes('Use strict mode'));
      assert.equal(byName['sql-only.md'].skippedByPath, true);
      assert.equal(byName['sql-only.md'].text, '');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('caches loadHooks() in memory and invalidates when mtime/size changes', async () => {
    clearHooksCache();
    const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-hooks-cache-'));
    try {
      const hooksFile = path.join(dir, 'hooks.json');
      await writeFile(hooksFile, JSON.stringify({ PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo v1' }] }] }));
      const first = await loadHooks({ home: null, hooksFile });
      const second = await loadHooks({ home: null, hooksFile });
      assert.equal(first, second, 'returns exact cached object reference when file unchanged');
      assert.equal(first.PreToolUse[0].hooks[0].command, 'echo v1');

      await writeFile(hooksFile, JSON.stringify({ PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo v2-longer' }] }] }));
      const third = await loadHooks({ home: null, hooksFile });
      assert.notEqual(third, first, 'invalidates cache when file changes');
      assert.equal(third.PreToolUse[0].hooks[0].command, 'echo v2-longer');
    } finally {
      clearHooksCache();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('scales step budget for heavy Auto Step 6-7, plan-build, and job turns', () => {
    assert.deepEqual(stepBudgetFor({ routeStep: 3 }), { maxSteps: 30, warnAt: 6, checkInAt: 0 });
    assert.deepEqual(stepBudgetFor({ routeStep: 6 }), { maxSteps: 50, warnAt: 8, checkInAt: 25 });
    assert.deepEqual(stepBudgetFor({ approvePlan: true }), { maxSteps: 50, warnAt: 8, checkInAt: 25 });
    assert.deepEqual(stepBudgetFor({ jobChat: true }), { maxSteps: 50, warnAt: 8, checkInAt: 25 });
  });
});
