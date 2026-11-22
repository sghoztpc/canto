import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import {
  SESSION_MEMORY_LIMIT,
  folderKey,
  readSessionMemory,
  writeSessionMemory,
  buildSessionSummaryFallback,
  sessionMemoryPrompt,
} from '../lib/sessionmemory.js';
import { compactBoundaryMessages } from '../lib/contextsize.js';
import { sanitizeSkillName, formatSkillMarkdown, saveLearnedSkill } from '../lib/learnskill.js';

test('Tier 2 #6: session memory hashes folder safely, caps length, and formats prompt', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'canto-sm-'));
  try {
    const folder = 'C:\\Users\\Test\\Projects\\Demo';
    assert.equal(folderKey(folder), folderKey(folder.toLowerCase()));
    assert.match(folderKey(folder), /^[a-f0-9]{16}$/);
    assert.equal(await readSessionMemory(tmp, folder), null);

    const longText = 'x'.repeat(SESSION_MEMORY_LIMIT + 500);
    const saved = await writeSessionMemory(tmp, folder, longText);
    assert.equal(saved.summary.length, SESSION_MEMORY_LIMIT);

    const loaded = await readSessionMemory(tmp, folder);
    assert.equal(loaded.summary.length, SESSION_MEMORY_LIMIT);
    const block = sessionMemoryPrompt(loaded);
    assert.match(block, /Recent session memory for this folder/);
    assert.equal(sessionMemoryPrompt(null), '');

    const fb = buildSessionSummaryFallback([
      { role: 'user', parts: [{ t: 'text', text: 'Fix login bug' }] },
      { role: 'assistant', parts: [{ t: 'text', text: 'Fixed token refresh in auth.js and all tests pass.' }] },
    ]);
    assert.match(fb, /Fix login bug/);
    assert.match(fb, /auth\.js/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Tier 2 #7: compactBoundaryMessages compacts older turns at task boundary while keeping recent turns', () => {
  const msgs = [
    { role: 'user', text: 'Original goal', request: true },
    { role: 'assistant', text: 'Step 1 output' },
    { role: 'user', text: '<tool_result>huge tool output 1</tool_result>' },
    { role: 'assistant', text: 'Step 2 output' },
    { role: 'user', text: 'approve plan' },
    { role: 'assistant', text: 'Starting build' },
    { role: 'user', text: 'continue' },
    { role: 'assistant', text: 'Done phase 1' },
  ];
  const res = compactBoundaryMessages(msgs, { keepRecent: 4, summary: 'Plan approved for 3 files.' });
  assert.equal(res.compacted, true);
  assert.ok(res.dropped >= 3);
  assert.equal(res.messages[0].text, 'Original goal');
  assert.match(res.messages[1].text, /Strategic compaction/);
  assert.match(res.messages[1].text, /Plan approved for 3 files/);
  assert.equal(res.messages.at(-1).text, 'Done phase 1');
  // Verify valid user/assistant alternation (no two consecutive assistant messages, starts with user).
  assert.equal(res.messages[0].role, 'user');
  for (let i = 1; i < res.messages.length; i++) {
    assert.notEqual(res.messages[i].role, res.messages[i - 1].role);
  }

  // Without `request: true` and with odd length, still maintains valid alternation.
  const plainMsgs = msgs.map(({ request, ...rest }) => rest).slice(0, 7);
  const plainRes = compactBoundaryMessages(plainMsgs, { keepRecent: 4, summary: 'Boundary' });
  assert.equal(plainRes.compacted, true);
  assert.equal(plainRes.messages[0].role, 'user');
  for (let i = 1; i < plainRes.messages.length; i++) {
    assert.notEqual(plainRes.messages[i].role, plainRes.messages[i - 1].role);
  }

  // Short conversations are not compacted.
  const shortRes = compactBoundaryMessages(msgs.slice(0, 3), { keepRecent: 4 });
  assert.equal(shortRes.compacted, false);
  assert.equal(shortRes.dropped, 0);
});

test('Tier 2 #8: learnskill sanitizes names, formats valid frontmatter, refuses overwrites, and saves to Claude + Antigravity', async () => {
  assert.equal(sanitizeSkillName('Fix Windows BOM!'), 'fix-windows-bom');
  assert.equal(sanitizeSkillName('../etc/passwd'), 'etc-passwd');
  assert.equal(sanitizeSkillName('!!!'), '');
  assert.equal(sanitizeSkillName('CON'), '');
  assert.equal(sanitizeSkillName('nul'), '');

  const md = formatSkillMarkdown({
    name: 'fix-windows-bom',
    description: 'Avoid UTF-8 BOM when writing JSON on Windows PowerShell 5.1.',
    body: '## Steps\nUse Node or Python UTF-8 without BOM.',
  });
  assert.match(md, /^---\nname: fix-windows-bom\ndescription: "Avoid UTF-8 BOM/);

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'canto-learn-'));
  try {
    const claudeHome = path.join(tmp, 'claude');
    const agySkills = path.join(tmp, 'agy-skills');
    await (await import('node:fs/promises')).mkdir(agySkills, { recursive: true });
    const out = await saveLearnedSkill({
      name: 'Fix Windows BOM',
      description: 'Avoid UTF-8 BOM on Windows.',
      body: 'Use Python or Node.',
      claudeHome,
      agyPluginSkillsDir: agySkills,
    });
    assert.equal(out.slug, 'fix-windows-bom');
    const cText = await readFile(out.claudePath, 'utf8');
    const aText = await readFile(out.agyPath, 'utf8');
    assert.equal(cText, aText);
    assert.match(cText, /name: fix-windows-bom/);

    // Overwrite protection: refuses silently overwriting an existing skill.
    await assert.rejects(() => saveLearnedSkill({
      name: 'Fix Windows BOM',
      description: 'Overwrite attempt.',
      body: 'Should fail.',
      claudeHome,
      agyPluginSkillsDir: agySkills,
    }), /already exists/i);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
