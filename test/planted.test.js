import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SETS, plant, excerptOf, parseFindings, scoreFindings } from '../eval/planted.js';

test('every plant of every set still matches exactly one place in the real files (the key must follow the files)', async () => {
  for (const [name, set] of Object.entries(SETS)) {
    for (const plan of Object.values(set)) {
      const text = await readFile(new URL(`../${plan.file}`, import.meta.url), 'utf8');
      const planted = plant(text, plan);
      assert.equal(planted.key.length, plan.plants.length, `${name} ${plan.file}`);
      for (const k of planted.key) assert.ok(k.line > 0, `${k.id} has a line`);
      assert.notEqual(planted.text, excerptOf(text, plan));
      // The change is on the line the key names.
      for (const [i, p] of plan.plants.entries()) {
        const changed = planted.text.split('\n')[planted.key[i].line - 1];
        const firstDiff = [...p.to].findIndex((c, j) => c !== p.from[j]);
        assert.ok(p.to.slice(firstDiff).split('\n')[0].length === 0 || changed.includes(p.to.slice(firstDiff).split('\n')[0].trim().slice(0, 12)), `${p.id}: line ${planted.key[i].line} holds the change`);
      }
    }
  }
});

test('plant: changes the named text, reports its line in the changed text, and refuses text that vanished or repeats', () => {
  const plan = { file: 'x.js', plants: [{ id: 'A', from: 'const a = 1;', to: 'const a = 2;', about: 'a' }, { id: 'B', from: 'return a;', to: 'return a;\n  log();', about: 'b' }] };
  const out = plant('line1\nconst a = 1;\nline3\nreturn a;\nend', plan);
  assert.equal(out.text, 'line1\nconst a = 2;\nline3\nreturn a;\n  log();\nend');
  assert.deepEqual(out.key.map((k) => [k.id, k.line]), [['A', 2], ['B', 4]]); // B's added text starts where "return a;" ends
  assert.throws(() => plant('nothing here', plan), /planted bug A: the text is not in x\.js/);
  assert.throws(() => plant('const a = 1;\nconst a = 1;\nreturn a;', plan), /appears twice/);
  // A plant spanning two lines is keyed on the line that really changes.
  const two = plant('x\nif (ok) {\n  n = sum / count;\n}', { file: 'y.js', plants: [{ id: 'T', from: 'if (ok) {\n  n = sum / count;', to: 'if (ok) {\n  n = sum / (count - 1);', about: 't' }] });
  assert.equal(two.key[0].line, 3);
});

test('excerptOf: a plan with an extract covers only that part, with its prelude; a missing marker throws', () => {
  const plan = { file: 's.js', extract: { from: 'function a() {', to: '// ---- b', prelude: '// excerpt\n\n' }, plants: [] };
  assert.equal(excerptOf('top\nfunction a() {\n  return 1;\n}\n\n// ---- b\nrest', plan), '// excerpt\n\nfunction a() {\n  return 1;\n}\n');
  assert.throws(() => excerptOf('no markers', plan), /excerpt of s\.js is not there/);
  assert.equal(excerptOf('a\r\nb', { file: 'f.js', plants: [] }), 'a\nb');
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

test('scoreFindings: nearest plant, found once, duplicates are not extras, other findings are extras', () => {
  const key = [{ id: 'B1', line: 24 }, { id: 'B2', line: 10 }, { id: 'B3', line: 43 }, { id: 'B5', line: 45 }];
  const f = (line, file = 'lib/learnorder.js') => ({ file, line });
  // The QA review's case: B3 and B5 are 2 apart. A finding on 45 is B5, not "the first plant in range".
  assert.deepEqual(scoreFindings([f(45)], key, 'lib/learnorder.js').found, ['B5']);
  assert.deepEqual(scoreFindings([f(43)], key, 'lib/learnorder.js').found, ['B3']);
  // The same finding twice is one find and no extra: it must not also credit the neighbour.
  const twice = scoreFindings([f(45), f(45)], key, 'lib/learnorder.js');
  assert.deepEqual(twice.found, ['B5']);
  assert.equal(twice.extra, 0);
  assert.deepEqual(twice.missed.sort(), ['B1', 'B2', 'B3']);
  // A finding between two plants (44) goes to the nearer one by distance, a tie goes to the earlier plant.
  assert.equal(scoreFindings([f(44)], key, 'lib/learnorder.js').found.length, 1);
  // Within 2 lines counts, 3 does not; another file and a far line are extras; a short file name works.
  const s = scoreFindings([f(26), f(60), f(9, 'learnorder.js'), f(43, 'lib/other.js')], key, 'lib/learnorder.js');
  assert.deepEqual(s.found.sort(), ['B1', 'B2']);
  assert.deepEqual(s.missed.sort(), ['B3', 'B5']);
  assert.equal(s.extra, 2);
  assert.deepEqual(scoreFindings([f(27)], key, 'lib/learnorder.js').found, []); // 3 away from B1
});
