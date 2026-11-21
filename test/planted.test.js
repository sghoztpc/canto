import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PLANS, plant, parseFindings, scoreFindings } from '../eval/planted.js';

test('every plant still matches exactly one line of the real files (the key must follow the files)', async () => {
  for (const plan of Object.values(PLANS)) {
    const text = await readFile(new URL(`../${plan.file}`, import.meta.url), 'utf8');
    const planted = plant(text, plan);
    assert.equal(planted.key.length, plan.plants.length);
    for (const k of planted.key) assert.ok(k.line > 0, `${k.id} has a line`);
    assert.notEqual(planted.text, text.replace(/\r\n/g, '\n'));
  }
});

test('plant: changes the named line, reports its line number in the changed text, and refuses a vanished line', () => {
  const plan = { file: 'x.js', plants: [{ id: 'A', from: 'const a = 1;', to: 'const a = 2;', about: 'a' }, { id: 'B', from: 'return a;', to: 'return a;\n  log();', about: 'b' }] };
  const out = plant('line1\nconst a = 1;\nline3\nreturn a;\nend', plan);
  assert.equal(out.text, 'line1\nconst a = 2;\nline3\nreturn a;\n  log();\nend');
  assert.deepEqual(out.key.map((k) => [k.id, k.line]), [['A', 2], ['B', 4]]);
  assert.throws(() => plant('nothing here', plan), /planted bug A: the line is not in x\.js/);
  assert.throws(() => plant('const a = 1;\nconst a = 1;\nreturn a;', plan), /appears twice/);
});

test('parseFindings reads the one-line format and ignores everything else', () => {
  const reply = [
    'Here is my review:',
    'HIGH lib/learnorder.js:24 - the average divides by one less than the count - use list.length',
    'CRITICAL lib\\tools.js:99 - prefix check - add a separator',
    '- MEDIUM lib/learnorder.js:31 - long line',
    'No finding on this line.',
    'VERDICT: BLOCK',
  ].join('\n');
  assert.deepEqual(parseFindings(reply).map((f) => [f.severity, f.file, f.line]), [['HIGH', 'lib/learnorder.js', 24], ['CRITICAL', 'lib/tools.js', 99], ['MEDIUM', 'lib/learnorder.js', 31]]);
  assert.deepEqual(parseFindings(''), []);
  assert.deepEqual(parseFindings(null), []);
});

test('scoreFindings: a finding near a plant finds it once; findings elsewhere are extras', () => {
  const key = [{ id: 'B1', line: 24 }, { id: 'B2', line: 10 }, { id: 'B3', line: 40 }];
  const findings = [
    { file: 'lib/learnorder.js', line: 25 }, // B1 (within 3)
    { file: 'lib/learnorder.js', line: 24 }, // the same plant again: not a second find, and not an extra
    { file: 'lib/learnorder.js', line: 60 }, // nothing there
    { file: 'learnorder.js', line: 9 }, // B2 by short name
    { file: 'lib/other.js', line: 40 }, // another file: extra
  ];
  const s = scoreFindings(findings, key, 'lib/learnorder.js');
  assert.deepEqual(s.found.sort(), ['B1', 'B2']);
  assert.deepEqual(s.missed, ['B3']);
  assert.equal(s.extra, 2);
});
