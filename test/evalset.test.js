import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { variants, score, splitLessons, pickLessons, FLAWS } from '../eval/flaws.js';
import { mergeSecondOpinion } from '../lib/review.js';
import { appendCost, readCost, costSummary, costLine } from '../lib/jobs.js';

const lesson = (n) => `## Lesson ${n}: Topic ${n}

### 1. Learning objectives
- Explain the topic.

### 2. Why this matters
It matters.

### 3. Core explanation
${'The idea works like this, step by step, with detail. '.repeat(20)}A key term *index (chỉ mục)* appears.

### 4. Worked examples
\`\`\`python
print(1 + 1)
# 2
\`\`\`

### 5. Visual aid
\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`

### 6. Common misconceptions
- **Mistake one**: why it is wrong.
- **Mistake two**: why it is wrong.

### 7. Check your understanding
1. Question one?
2. Question two?
3. Question three?
> [!success]- Answers
> 1. A

### 8. Key takeaways
- One.

### 9. Sources
[L1 s2]

`;
const MODULE = `# M01: Demo\n\n> [!abstract] At a glance\n> Lessons 1.1, 1.2\n\n${lesson('1.1')}${lesson('1.2')}${lesson('1.10')}`;

test('pickLessons keeps the opening and only the named lessons (1.1 is not 1.10)', () => {
  const out = pickLessons(MODULE, ['1.1', '1.2']);
  assert.match(out, /\[!abstract\]/);
  assert.equal(splitLessons(out).lessons.length, 2);
  assert.doesNotMatch(out, /Lesson 1\.10/);
  assert.throws(() => pickLessons(MODULE, ['9.9']), /Found 0/);
});

test('each flaw changes only its own section and keeps every heading', () => {
  const one = lesson('1.1');
  for (const [id, f] of Object.entries(FLAWS)) {
    const out = f.apply(one);
    assert.notEqual(out, one, `${id} changed nothing`);
    for (let n = 1; n <= 9; n++) assert.match(out, new RegExp(`^### ${n}\\. `, 'm'), `${id} lost heading ${n}`);
  }
  assert.doesNotMatch(FLAWS.C21.apply(one), /chỉ mục/);
  assert.doesNotMatch(FLAWS.C17.apply(one), /print\(1 \+ 1\)/);
  assert.doesNotMatch(FLAWS.C19.apply(one), /mermaid/);
  assert.doesNotMatch(FLAWS.C18.apply(one), /\[!success\]/);
});

test('variants: flawed breaks only the last lesson (C21 everywhere), thin breaks every lesson', () => {
  const good = pickLessons(MODULE, ['1.1', '1.2']);
  const v = variants(good);
  assert.equal(v.good.text, good);
  assert.deepEqual(v.good.expect, []);
  const [first, last] = splitLessons(v.flawed.text).lessons;
  assert.match(first, /print\(1 \+ 1\)/);
  assert.doesNotMatch(last, /print\(1 \+ 1\)/);
  assert.doesNotMatch(v.flawed.text, /chỉ mục/);
  assert.doesNotMatch(v.thin.text, /print\(1 \+ 1\)/);
});

test('score: caught flaws and wrongly failed good checks, open and held out apart', () => {
  const rows = [
    { subject: 'a', heldOut: false, variant: 'good', expect: [], checks: [{ id: 'C16', status: 'pass' }, { id: 'C17', status: 'fail' }] },
    { subject: 'a', heldOut: false, variant: 'flawed', expect: ['C16', 'C17'], checks: [{ id: 'C16', status: 'fail' }, { id: 'C17', status: 'uncertain' }] },
    { subject: 'b', heldOut: true, variant: 'flawed', expect: ['C16'], checks: [{ id: 'C16', status: 'fail' }] },
  ];
  const s = score(rows);
  assert.equal(s.open.caught, 50);
  assert.equal(s.open.falseFail, 50);
  assert.equal(s.heldOut.caught, 100);
  assert.equal(s.heldOut.falseFail, null);
});

test('mergeSecondOpinion: a fail the second reviewer passes becomes uncertain; agreed fails stay', () => {
  const first = [
    { id: 'C16', status: 'fail', gap: 'thin', fix: 'x' },
    { id: 'C17', status: 'fail', gap: 'no code', fix: 'y' },
    { id: 'C18', status: 'pass', gap: '', fix: '' },
  ];
  const merged = mergeSecondOpinion(first, [{ id: 'C16', status: 'pass', gap: '' }, { id: 'C17', status: 'fail', gap: 'no code' }]);
  assert.equal(merged[0].status, 'uncertain');
  assert.match(merged[0].gap, /second reviewer/);
  assert.equal(merged[1].status, 'fail');
  assert.equal(merged[2].status, 'pass');
  assert.deepEqual(mergeSecondOpinion(first, null), first);
});

test('the cost record adds tokens by model, role and round', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-cost-'));
  const id = '11111111-2222-3333-4444-555555555555';
  try {
    assert.equal(await appendCost(dir, id, { role: 'writer', model: 'codex:a', round: 1, input: 100, output: 50 }), true);
    await appendCost(dir, id, { role: 'reviewer', model: 'claude:b', round: 1, input: 1000, cacheRead: 500, output: 20 });
    assert.equal(await appendCost(dir, id, { role: 'writer', model: 'codex:a', round: 2 }), false); // nothing spent: no line
    const c = await readCost(dir, id);
    assert.equal(c.total, 1670);
    assert.equal(c.byModel['codex:a'], 150);
    assert.equal(c.byRole.reviewer, 1520);
    assert.equal(c.byRound[1], 1670);
    assert.match(costLine(c), /^Spent so far: 2k tokens \(claude:b 2k, codex:a 150\)\.$/);
    assert.equal(costLine(costSummary([])), '');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('removeJob removes the cost record too', async () => {
  const { removeJob } = await import('../lib/jobs.js');
  const { readdir } = await import('node:fs/promises');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-cost-rm-'));
  const id = '11111111-2222-3333-4444-555555555555';
  try {
    await appendCost(dir, id, { role: 'writer', model: 'codex:a', round: 1, input: 10 });
    await removeJob(dir, id);
    assert.deepEqual(await readdir(dir), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('scoreRepeats: pass^k on good modules, pass@k on flaws, and how often the judge flips', async () => {
  const { scoreRepeats, againstBaseline } = await import('../eval/flaws.js');
  const row = (variant, repeat, checks, expect = [], extra = {}) => ({ subject: 'a', heldOut: false, variant, repeat, expect, checks: checks.map(([id, status]) => ({ id, status })), ...extra });
  const rows = [
    // good: C16 passes 3 of 3, C17 passes 2 of 3 (a flip)
    row('good', 0, [['C16', 'pass'], ['C17', 'pass']]), row('good', 1, [['C16', 'pass'], ['C17', 'fail']]), row('good', 2, [['C16', 'pass'], ['C17', 'pass']]),
    // flawed: C16 caught only in repeat 2; C17 caught every time; uncertain is a miss
    row('flawed', 0, [['C16', 'pass'], ['C17', 'fail']], ['C16', 'C17']), row('flawed', 1, [['C16', 'uncertain'], ['C17', 'fail']], ['C16', 'C17']), row('flawed', 2, [['C16', 'fail'], ['C17', 'fail']], ['C16', 'C17']),
    // held out
    row('good', 0, [['C16', 'pass']], [], { subject: 'b', heldOut: true }),
  ];
  const s = scoreRepeats(rows);
  assert.equal(s.k, 3);
  assert.equal(s.open.passK, 50); // C16 stable, C17 not
  assert.equal(s.open.caughtAtK, 100); // both caught at least once
  assert.equal(s.open.caughtAt1, 50); // only C17 on the first repeat
  assert.equal(s.open.flip, 50); // 2 of 4 pairs flipped: good C17 and flawed C16 (good C16 and flawed C17 never change)
  assert.equal(s.heldOut.passK, 100);
  assert.deepEqual(againstBaseline({ open: { caught: 60, falseFail: 40 }, heldOut: { caught: 90, falseFail: 10 } }, { scores: { open: { caught: 100, falseFail: 25 }, heldOut: { caught: 90, falseFail: 10 } } }),
    ['open flaws caught: 60% now, 100% at the baseline', 'open good checks wrongly failed: 40% now, 25% at the baseline']);
  assert.deepEqual(againstBaseline({ open: { caught: 100 } }, null), []);
});
