import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ImageError, VISION_MARK, ocrBudgetMs, describeWithGoogle, ocrPaths, parseSections, readImages, renderSections } from '../lib/images.js';
import { TOOL_DOCS, TOOL_NAMES, prepareCall, ToolError } from '../lib/tools.js';
import { blockedNote } from '../lib/access.js';

let base, data, fake, counter, picture;

before(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tp-img-')));
  data = path.join(base, 'data');
  counter = path.join(base, 'runs.txt');
  picture = path.join(base, 'deck.pptx');
  await writeFile(picture, 'not really a deck');
  // A fake ocr.py: "python" is node itself. It counts its runs, follows the real protocol (an ocr-plan line,
  // each section followed by <!--end-->, --done to skip finished slides) and for slide 2 keeps an image.
  // With FAKE_HANG set it stops after slide 1, like a script that ran out of time.
  fake = path.join(base, 'fake-ocr.js');
  await writeFile(fake, `
const fs = require('fs'); const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(counter)}, 'run ' + args.join(' ') + '\\n');
if (args[0].endsWith('broken.pptx')) { console.error('Traceback...\\nRuntimeError: engine exploded'); process.exit(1); }
const keep = args[args.indexOf('--keep') + 1];
const done = (args.includes('--done') ? args[args.indexOf('--done') + 1] : '').split(',').filter(Boolean).map(Number);
console.error('ocr-plan {"total":2,"ocr":' + (2 - done.length) + '}');
const sections = [[1, '## Slide 1\\n\\nĐăng nhập vào hệ thống bằng tài khoản của bạn\\n'], [2, '## Slide 2 [needs-vision]\\n\\nNH\\n']];
(async () => {
  for (const [n, text] of sections) {
    if (done.includes(n)) continue;
    if (n === 2) { fs.mkdirSync(keep, { recursive: true }); fs.writeFileSync(path.join(keep, '2.png'), 'png bytes'); if (process.env.FAKE_HANG) await new Promise(() => setInterval(() => {}, 1000)); }
    process.stdout.write(text + '<!--end-->\\n');
  }
})();
`);
});
after(() => rm(base, { recursive: true, force: true }));

const runs = async () => (await readFile(counter, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
const opts = (extra = {}) => ({ installDir: base, dataDir: data, python: process.execPath, script: fake, ...extra });

test('sections are parsed and written back', () => {
  const md = '## Slide 1\n\nHello\n\n## Slide 2 [needs-vision]\n\nx\n';
  const sections = parseSections(md);
  assert.deepEqual(sections.map((s) => [s.label, s.n, s.weak, s.text]), [['Slide', 1, false, 'Hello'], ['Slide', 2, true, 'x']]);
  sections[1].described = true;
  assert.match(renderSections(sections), new RegExp(`## Slide 2 \\(${VISION_MARK}\\)`));
});

test('the OCR environment is looked for under the install folder', () => {
  const p = ocrPaths(path.join('C:', 'app'));
  assert.ok(p.python.includes(path.join('tools', 'ocr', 'venv')));
  assert.ok(p.script.endsWith(path.join('tools', 'ocr', 'ocr.py')));
});

test('runs the script, caches by file hash, and does not run it twice', async () => {
  const before = await runs();
  const first = await readImages(picture, opts({ vision: false }));
  assert.match(first, /Đăng nhập vào hệ thống/);
  assert.match(first, /## Slide 2 \[needs-vision\]/);
  assert.equal(await runs(), before + 1);
  const second = await readImages(picture, opts({ vision: false }));
  assert.match(second, /from the cache/);
  assert.equal(await runs(), before + 1);
  const files = await readdir(path.join(data, 'ocr-cache'));
  assert.ok(files.some((f) => f.endsWith('.md')));
});

test('weak slides go to the vision model, and the answer is marked and cached', async () => {
  const calls = [];
  const describe = async ({ file }) => { calls.push(path.basename(file)); return 'A diagram of a login form with two fields.'; };
  const out = await readImages(picture, opts({ describe }));
  assert.deepEqual(calls, ['2.png']);
  assert.match(out, new RegExp(`## Slide 2 \\(${VISION_MARK}\\)`));
  assert.match(out, /diagram of a login form/);
  await readImages(picture, opts({ describe }));
  assert.equal(calls.length, 1, 'the description was cached');
});

test('a vision failure leaves the slide marked needs-vision and says why', async () => {
  const other = path.join(base, 'other.pptx');
  await writeFile(other, 'a different file');
  const describe = async () => { throw new ImageError('The vision model answered 429.'); };
  const out = await readImages(other, opts({ describe }));
  assert.match(out, /## Slide 2 \[needs-vision\]/);
  assert.match(out, /Vision step: Slide 2: The vision model answered 429/);
  assert.match(out, /could not be described/);
});

test('a timeout keeps the finished slides, and the next call resumes after them', async () => {
  const slow = path.join(base, 'slow.pptx');
  await writeFile(slow, 'a slow deck');
  const before = await runs();
  process.env.FAKE_HANG = '1';
  try {
    await assert.rejects(readImages(slow, opts({ vision: false, budget: () => 600 })), (err) => err instanceof ImageError && err.timedOut && /1 slides or pages are done/.test(err.message));
  } finally { delete process.env.FAKE_HANG; }
  const partial = (await readdir(path.join(data, 'ocr-cache'))).find((f) => f.endsWith('.partial.md'));
  assert.ok(partial, 'finished slides were written to the cache');
  assert.match(await readFile(path.join(data, 'ocr-cache', partial), 'utf8'), /Đăng nhập vào hệ thống/);
  const out = await readImages(slow, opts({ vision: false }));
  assert.match(out, /## Slide 1/);
  assert.match(out, /## Slide 2/);
  const log = (await readFile(counter, 'utf8')).split(String.fromCharCode(10)).filter(Boolean).slice(before);
  assert.equal(log.length, 2);
  assert.match(log[1], /--done 1/);
  assert.ok(!(await readdir(path.join(data, 'ocr-cache'))).some((f) => f.endsWith('.partial.md')), 'the partial file is gone once finished');
});

test('the time budget is 60 s plus 20 s per OCR slide, at most 30 minutes', () => {
  assert.equal(ocrBudgetMs(0), 60_000);
  assert.equal(ocrBudgetMs(10), 260_000);
  assert.equal(ocrBudgetMs(1000), 30 * 60_000);
});

test('a script that fails gives a plain error with its last line', async () => {
  const broken = path.join(base, 'broken.pptx');
  await writeFile(broken, 'x');
  await assert.rejects(readImages(broken, opts()), (err) => err instanceof ImageError && /exit 1/.test(err.message) && /engine exploded/.test(err.message));
});

test('a missing environment is reported as not installed', async () => {
  const lone = path.join(base, 'lone.pdf');
  await writeFile(lone, 'x');
  await assert.rejects(readImages(lone, { installDir: base, dataDir: data }), /not installed here/);
});

test('other file types are refused', async () => {
  const txt = path.join(base, 'a.txt');
  await writeFile(txt, 'hi');
  await assert.rejects(readImages(txt, opts()), /read_images reads/);
});

test('Google vision call sends the image as a data URL to the local proxy, with no key', async () => {
  const img = path.join(base, '2.png');
  await writeFile(img, 'png bytes');
  let seen;
  const fetchFn = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ choices: [{ message: { content: 'a described slide' } }] }) }; };
  const ensure = async () => null;
  const text = await describeWithGoogle({ file: img, fetchFn, ensure });
  assert.equal(text, 'a described slide');
  assert.equal(seen.url, 'http://127.0.0.1:8081/v1/chat/completions');
  assert.equal(seen.init.headers.authorization, undefined);
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'gemini-4-hydrogen');
  assert.match(body.messages[0].content[0].image_url.url, /^data:image\/png;base64,/);
  await assert.rejects(describeWithGoogle({ file: img, fetchFn, ensure: async () => 'gemini-web2api is not installed' }), /not installed/);
});

test('read_images is a read tool that needs no approval and stays inside the folders', async () => {
  assert.ok(TOOL_NAMES.includes('read_images'));
  assert.match(TOOL_DOCS, /- read_images /);
  const prep = await prepareCall(base, 'read_images', { path: 'deck.pptx' });
  assert.equal(prep.kind, 'read');
  assert.equal(prep.approval, false);
  await assert.rejects(prepareCall(base, 'read_images', { path: '../x.png' }), ToolError);
  await assert.rejects(prepareCall(base, 'read_images', { path: 'a.txt' }), /read_images reads/);
  await assert.rejects(prepareCall(base, 'read_images', { path: 'missing.png' }), /not found/i);
});

test('an unreadable source is told to use read_images', () => {
  const note = blockedNote({ url: 'https://x.example/', state: 'unreadable', order: ['ocr'], dropDir: '' });
  assert.match(note, /read_images/);
});

test('the check does not leave files in the real install', async () => {
  await assert.rejects(access(path.join(base, 'tools')));
});
