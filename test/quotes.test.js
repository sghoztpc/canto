import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, extractQuotes, quoteFound, checkModuleQuotes, parseUnits, checkUnits, needsOutline } from '../lib/quotes.js';
import { mergeModuleVerdicts } from '../lib/review.js';

test('normalize drops accents, case and punctuation', () => {
  assert.equal(normalize('Mức độ  Hài-lòng! Đạt'), 'muc do hai long dat');
});

test('extractQuotes finds quoted citations and ignores plain ones and code', () => {
  const t = 'A [L3 s5: "a merge keeps matching keys"] and [PDA §5.2] and [S8a s.4 · "card not present"].\n```\n[L9 s1: "in code"]\n```';
  const q = extractQuotes(t);
  assert.deepEqual(q.map((x) => x.cite), ['L3 s5', 'S8a s.4']);
  assert.equal(q[0].quote, 'a merge keeps matching keys');
});

test('quoteFound: exact after normalizing, small OCR slips pass, made-up quotes fail', () => {
  const corpus = normalize('Slide 5. An inner merge keeps only the rows whose keys appear in both tables. Slide 6. Outer joins keep everything.');
  assert.ok(quoteFound('An INNER merge keeps only the rows', corpus));
  assert.ok(quoteFound('inner merge keeps only the rovvs whose keys appear in both tables', corpus)); // one OCR slip
  assert.ok(!quoteFound('a left merge always doubles the number of rows', corpus));
  assert.ok(!quoteFound('the cat', corpus)); // short and absent
});

test('checkModuleQuotes: too few quotes fail, no source text is blocked, unfound over 10% fail', () => {
  const lessons = '## Lesson 1.1: A\n[L1 s1: "alpha beta gamma delta"] [L1 s2: "epsilon zeta eta theta"]\n## Lesson 1.2: B\n[L1 s3: "iota kappa lambda mu"] [L1 s4: "nu xi omicron pi"]\n';
  const corpus = normalize('alpha beta gamma delta. epsilon zeta eta theta. iota kappa lambda mu. nu xi omicron pi.');
  assert.equal(checkModuleQuotes(lessons, corpus).ok, true);
  assert.match(checkModuleQuotes('## Lesson 1.1: A\n[L1 s1: "alpha beta gamma delta"]\n', corpus).gap, /at least 2/);
  assert.equal(checkModuleQuotes(lessons, '').blocked, true);
  const wrong = lessons.replace('nu xi omicron pi', 'rho sigma tau upsilon');
  const r = checkModuleQuotes(wrong, corpus);
  assert.equal(r.ok, false);
  assert.equal(r.unfound[0].cite, 'L1 s4');
});

const MAP = '# Map\n## Units\n| Unit | Module | Note |\n|---|---|---|\n| L1 Intro | [[M01 - Intro]] | |\n| L2 + L3 | M02 | merged, both short |\n| L4 | - | slides unreadable |\n\n## Sources\n';

test('parseUnits reads the table and stops at the next heading', () => {
  assert.deepEqual(parseUnits(MAP), [
    { unit: 'L1 Intro', module: 'M01 - Intro', note: '' },
    { unit: 'L2 + L3', module: 'M02', note: 'merged, both short' },
    { unit: 'L4', module: '-', note: 'slides unreadable' },
  ]);
  assert.equal(parseUnits('# Map\n## Modules\n'), null);
});

test('checkUnits: every unit has a module or a reason, every module a unit', () => {
  const mods = ['M00 - Start.md', 'M01 - Intro.md', 'M02 - Two.md'];
  assert.deepEqual(checkUnits(MAP, mods), { ok: true });
  assert.match(checkUnits(MAP, [...mods, 'M03 - Extra.md']).gap, /no unit maps to M03/);
  assert.match(checkUnits(MAP, ['M01 - Intro.md']).gap, /M02, which does not exist/);
  assert.match(checkUnits(MAP.replace('slides unreadable', ''), mods).gap, /L4 has no module and no reason/);
  assert.match(checkUnits('# no table', mods).gap, /no "## Units" table/);
});

test('needsOutline: a module file waits for a Units table; other files never wait', () => {
  assert.equal(needsOutline('M01 - Intro.md', null), true);
  assert.equal(needsOutline('M01 - Intro.md', '# Map\n## Units\n| Unit | Module | Note |\n|---|---|---|\n'), true);
  assert.equal(needsOutline('M01 - Intro.md', MAP), false);
  assert.equal(needsOutline('00 - Course Map.md', null), false);
  assert.equal(needsOutline('Cheat Sheet.md', null), false);
});

test('mergeModuleVerdicts: the worst status wins, with the files that caused it', () => {
  const out = mergeModuleVerdicts([
    { file: 'M01 - A.md', checks: [{ id: 'C16', status: 'pass', gap: '', fix: '' }, { id: 'C17', status: 'uncertain', gap: 'g1', fix: '' }] },
    { file: 'M02 - B.md', checks: [{ id: 'C16', status: 'fail', gap: 'thin', fix: 'add depth' }, { id: 'C17', status: 'pass', gap: '', fix: '' }] },
  ]);
  const by = Object.fromEntries(out.map((c) => [c.id, c]));
  assert.equal(by.C16.status, 'fail');
  assert.equal(by.C16.file, 'M02 - B.md');
  assert.match(by.C16.gap, /^M02: thin/);
  assert.equal(by.C17.status, 'uncertain');
});

// ---------------------------------------------------------------- the QA review's cases (2026-11-21)

test('quotes: swapped words, tiny substrings and one-word quotes are not evidence; curly quotes count', () => {
  const src = 'A left join keeps every row from the left table and only matching rows from the right table.';
  assert.equal(quoteFound('keeps every row from the left table and only matching rows from the right', src), true);
  assert.equal(quoteFound('keeps every row from the right table and only matching rows from the left', src), false);
  assert.equal(quoteFound('keeps every row from the left tabel and only matching rows from the right', src), true); // OCR slip
  assert.equal(quoteFound('eft', src), false);
  assert.equal(quoteFound('only matching rows', src), true); // three words, exact
  assert.equal(quoteFound('only matchin rows', src), false); // three words may not differ
  assert.deepEqual(extractQuotes('[L4 s2: “a left join keeps rows”] [L4 s3: "join"]').map((q) => q.quote), ['a left join keeps rows']);
});

test('units table: any header words, a # column, and a heading with more after "Units"', () => {
  const mods = ['M00 - Start.md', 'M01 - A.md', 'M02 - B.md'];
  assert.deepEqual(checkUnits('## Units (map)\n| Lecture | Module |\n|---|---|\n| L1 | M01 |\n| L2 | M02 |\n', mods), { ok: true });
  assert.deepEqual(checkUnits('## Units\n| # | Unit | Module | Note |\n|---|---|---|---|\n| 1 | L1 | M01 | |\n| 2 | L2 | M02 | |\n', mods), { ok: true });
  assert.deepEqual(parseUnits('## Units\n| # | Unit | Module | Note |\n|---|---|---|---|\n| 1 | L3 | - | unreadable |\n'), [{ unit: 'L3', module: '-', note: 'unreadable' }]);
});

test('merge: a module check with no file named keeps the module it judged', () => {
  const out = mergeModuleVerdicts([
    { file: 'M01 - A.md', checks: [{ id: 'C16', status: 'fail', file: '', gap: 'short', fix: 'f' }] },
    { file: 'M02 - B.md', checks: [{ id: 'C16', status: 'fail', file: '', gap: 'short', fix: 'f' }] },
  ]);
  assert.equal(out[0].file, 'M01 - A.md | M02 - B.md');
  assert.match(out[0].gap, /^M01: short M02: short$/);
});
