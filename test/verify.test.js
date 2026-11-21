import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanSecrets, scanConsoleLogs, parseCoverage } from '../scripts/verify.mjs';

test('scanSecrets finds fake keys with line numbers and no matched text', () => {
  const fake = 'sk-' + 'abcdefghijklmnopqrstuvwx';
  const text = ['const a = 1;', `const k = "${fake}";`, '{', '  "apiKey": "abcdefghijklmnop"', '}'].join('\n');
  const hits = scanSecrets(text);
  assert.equal(hits.length, 2);
  const lines = hits.map((h) => h.line);
  assert.ok(lines.includes(2));
  assert.ok(lines.includes(4));
  for (const h of hits) {
    assert.deepEqual(Object.keys(h).sort(), ['line', 'pattern']);
    assert.ok(!JSON.stringify(h).includes(fake));
    assert.ok(!JSON.stringify(h).includes('abcdefghijklmnop'));
  }
});

test('scanSecrets returns nothing for normal code', () => {
  const text = 'import fs from "node:fs";\nconst token = process.env.TOKEN;\nfunction f() { return 1; }\n';
  assert.deepEqual(scanSecrets(text), []);
});

test('scanConsoleLogs returns correct line numbers', () => {
  const text = 'a();\nconsole.log("x");\nb();\n  console.log(1)\nconsole.error("no");';
  assert.deepEqual(scanConsoleLogs(text), [{ line: 2 }, { line: 4 }]);
});

test('parseCoverage reads per-file and all-files numbers', () => {
  const sample = [
    'ℹ start of coverage report',
    'ℹ ---------------------------------------------------------',
    'ℹ file           | line % | branch % | funcs % | uncovered lines',
    'ℹ ---------------------------------------------------------',
    'ℹ lib/jobs.js    |  91.20 |    80.00 |   95.00 | 12-14',
    'ℹ lib/chat.js    |  70.50 |    60.00 |   50.00 | 1-5 9',
    'ℹ server.js      | 100.00 |   100.00 |  100.00 | ',
    'ℹ ---------------------------------------------------------',
    'ℹ all files      |  85.10 |    75.20 |   80.00 | ',
    'ℹ ---------------------------------------------------------',
    'ℹ end of coverage report',
  ].join('\n');
  const r = parseCoverage(sample);
  assert.equal(r.files['lib/jobs.js'].line, 91.2);
  assert.equal(r.files['lib/chat.js'].line, 70.5);
  assert.equal(r.files['server.js'].line, 100);
  assert.deepEqual(r.all, { line: 85.1, branch: 75.2, funcs: 80 });
});

test('parseCoverage returns empty result on garbage', () => {
  const r = parseCoverage('nothing here');
  assert.deepEqual(r, { files: {}, all: null });
});
