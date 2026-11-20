import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseStandard, loadStandard, checksOfKind, standardBrief } from '../lib/standards.js';
import { STRUCTURE_IDS, unimplementedStructure } from '../lib/review.js';

const SAMPLE = `---
standard: demo
version: 3
---

# Standard: demo

## Group one

### C01 · structure · First check
- Pass: the file exists
  and it has a heading.
- Why: because.

### C02 · judged · Second check
- Pass: the reviewer agrees.

## Scoring
- Not a check.
`;

test('parseStandard reads the checks, kinds, pass and why lines, and the frontmatter', () => {
  const s = parseStandard(SAMPLE);
  assert.equal(s.name, 'demo');
  assert.equal(s.version, 3);
  assert.deepEqual(s.checks.map((c) => [c.id, c.kind, c.title]), [['C01', 'structure', 'First check'], ['C02', 'judged', 'Second check']]);
  assert.equal(s.checks[0].pass, 'the file exists and it has a heading.');
  assert.equal(s.checks[0].why, 'because.');
  assert.equal(s.checks[0].group, 'Group one');
  assert.equal(s.checks[1].why, '');
  assert.equal(checksOfKind(s, 'judged').length, 1);
});

test('a broken standard is refused with a clear reason', () => {
  assert.throws(() => parseStandard('# nothing here'), /no checks/);
  assert.throws(() => parseStandard('### C01 · structure · A\n- Pass: x\n### C01 · judged · B\n- Pass: y'), /repeats check C01/);
  assert.throws(() => parseStandard('### C01 · structure · A\n- Why: only why'), /no "- Pass:" line/);
});

test('the approved course standard parses: 25 checks, and every structure check is accounted for', async () => {
  const s = await loadStandard('course');
  assert.equal(s.name, 'course');
  assert.equal(s.checks.length, 25);
  assert.deepEqual(s.checks.map((c) => c.id), Array.from({ length: 25 }, (_, i) => `C${String(i + 1).padStart(2, '0')}`));
  assert.ok(s.checks.every((c) => c.pass.length > 10));
  assert.ok(checksOfKind(s, 'judged').length >= 10);
  // Code runs C01, C02, C04-C11, C23, C24 and C25. C22 has no code, so the reviewer judges it.
  assert.deepEqual(STRUCTURE_IDS.sort(), ['C01', 'C02', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C23', 'C24', 'C25']);
  assert.deepEqual(unimplementedStructure(s), ['C22']);
});

test('data/standards/<name>.md overrides the repo copy', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-standards-'));
  const repo = path.join(root, 'repo');
  const data = path.join(root, 'data');
  await mkdir(repo, { recursive: true });
  await mkdir(path.join(data, 'standards'), { recursive: true });
  await writeFile(path.join(repo, 'demo.md'), SAMPLE);
  assert.equal((await loadStandard('demo', { dataDir: data, repoDir: repo })).checks.length, 2);
  await writeFile(path.join(data, 'standards', 'demo.md'), '### C09 · judged · Mine\n- Pass: yes');
  const mine = await loadStandard('demo', { dataDir: data, repoDir: repo });
  assert.deepEqual(mine.checks.map((c) => c.id), ['C09']);
  assert.match(mine.source, /data/);
  await rm(root, { recursive: true });
});

test('a standard name cannot be a path, and a missing one is reported', async () => {
  for (const bad of ['../course', 'a/b', 'Course', '', null, 'c:\\x']) await assert.rejects(() => loadStandard(bad), /lowercase letters/);
  await assert.rejects(() => loadStandard('nothing-here-at-all'), /No standard called/);
});

test('standardBrief gives the writer every check with its pass rule', async () => {
  const std = await loadStandard('course');
  const brief = standardBrief(std);
  assert.match(brief, /00 - Course Map\.md/);
  assert.match(brief, /C05/);
  assert.equal(brief.split('\n').length, std.checks.length + 1);
});
