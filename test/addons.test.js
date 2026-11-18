import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isBroken, markBroken, pickModels } from '../lib/omniroute.js';
import { ponytailApplies, ponytailPrompt, ponytailSkills } from '../lib/ponytail.js';
import { findClaudeSkills } from '../lib/skills.js';

test('OmniRoute lists combos first, then free models, and nothing paid', () => {
  const ids = ['openrouter/openai/gpt-5', 'my-combo', 'openrouter/meta-llama/llama-3.3-70b-instruct:free', 'auto', 'openrouter/qwen/qwen3:free'];
  assert.deepEqual(pickModels(ids), ['my-combo', 'openrouter/meta-llama/llama-3.3-70b-instruct:free', 'openrouter/qwen/qwen3:free']);
  assert.deepEqual(pickModels(['openrouter/openai/gpt-5']), []);
  // As this OmniRoute lists them: no plain auto (may be paid), no video models.
  assert.deepEqual(pickModels(['auto', 'auto/best-free', 'auto/coding:free', 'openrouter/free', 'veo-free/veo', 'veo-free/seedance', 'openrouter/google/gemma-4-31b-it:free']),
    ['openrouter/google/gemma-4-31b-it:free']);
});

test('a model that failed for good is hidden for a day', () => {
  markBroken('x/y:free', 1000);
  assert.equal(isBroken('x/y:free', 1000 + 60_000), true);
  assert.equal(isBroken('x/y:free', 1000 + 25 * 60 * 60 * 1000), false);
  assert.equal(isBroken('other:free', 1000), false);
});

test('Ponytail applies in folders with code, by setting', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-ponytail-'));
  try {
    const notes = path.join(root, 'notes');
    const code = path.join(root, 'code');
    await mkdir(notes); await mkdir(code);
    await writeFile(path.join(notes, 'Week 1.md'), '# Notes');
    await writeFile(path.join(code, 'main.py'), 'print(1)');
    assert.equal(await ponytailApplies('folder', { workspace: code }), true);
    assert.equal(await ponytailApplies('folder', { workspace: notes }), false);
    assert.equal(await ponytailApplies('folder', { workspace: null }), false);
    assert.equal(await ponytailApplies('always', {}), true);
    assert.equal(await ponytailApplies('off', { workspace: code }), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Ponytail adds its rules plus the workflow notes, and nothing when missing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-ponytail-'));
  try {
    assert.equal(await ponytailPrompt(root), '');
    const rules = path.join(root, 'addons', 'ponytail', '.agents', 'rules');
    await mkdir(rules, { recursive: true });
    await writeFile(path.join(rules, 'ponytail.md'), '# Ponytail\n\nThe best code is the code never written.');
    const prompt = await ponytailPrompt(root);
    assert.match(prompt, /code never written/);
    assert.match(prompt, /not the teaching/);
    assert.match(prompt, /PowerShell 5\.1/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Ponytail skills are indexed as their own group', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-ponytail-'));
  try {
    const skill = path.join(root, 'addons', 'ponytail', 'skills', 'ponytail-review');
    await mkdir(skill, { recursive: true });
    await writeFile(path.join(skill, 'SKILL.md'), '---\nname: ponytail-review\ndescription: Review a diff.\n---\n\nReview it.');
    const home = path.join(root, 'home');
    const items = await findClaudeSkills({ home, localAppData: path.join(root, 'local'), extra: ponytailSkills(root) });
    assert.deepEqual(items.map((i) => [i.group, i.name]), [['Ponytail', 'ponytail-review']]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
