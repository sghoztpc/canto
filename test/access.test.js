import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classify, finalUrlOf, hostOf, publicRoutesFor, originalOf, resolveOrder, blockedNote, sourceUrl, readRegistry, noteWorked, knownRoute,
  useProfile, playwrightPathFromCommand, PUBLIC_ROUTES, STATES,
} from '../lib/access.js';
import { startJob, upsertSource, readJob, sourcesInventory, sourceCounts, jobSummary, parseJob, formatJob, setLocked, recordReview } from '../lib/jobs.js';
import { reviewOutputs } from '../lib/jobloop.js';
import { loadStandard } from '../lib/standards.js';
import { ToolError } from '../lib/tools.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'access');
const page = (name) => readFile(path.join(FIX, name), 'utf8');

// ---------------------------------------------------------------- classify, with saved sample pages

test('an ordinary page is open, even with a "Log in" link in its menu (English and Vietnamese)', async () => {
  assert.equal(classify('https://school.example/lesson3', 200, '', await page('open-article.txt')), 'open');
  assert.equal(classify('https://truong.example/bai3', 200, '', await page('vi-article.txt')), 'open');
});

test('a redirect to a sign-in host or a /login-style address means needs-login', async () => {
  assert.equal(classify('https://x.sharepoint.com/f', 200, 'https://login.microsoftonline.com/common/oauth2/authorize?x=1', await page('ms-login.txt')), 'needs-login');
  assert.equal(classify('https://docs.google.com/d/1', 200, 'https://accounts.google.com/ServiceLogin?x', await page('google-signin.txt')), 'needs-login');
  assert.equal(classify('https://github.com/org/private', 200, 'https://github.com/login?return_to=%2Forg%2Fprivate', await page('github-login.txt')), 'needs-login');
  for (const landed of ['https://site.example/login', 'https://site.example/users/signin?next=/a', 'https://site.example/sso/start', 'https://site.example/oauth/authorize', 'https://site.example/sign-in/']) {
    assert.equal(classify('https://site.example/page', 200, landed, 'Welcome back.'.repeat(300)), 'needs-login', landed);
  }
  assert.equal(classify('https://site.example/blog/login-tips', 200, '', 'a long article. '.repeat(200)), 'open'); // "login" in the address of a real page.
});

test('sign-in words on a short page mean needs-login, in English and Vietnamese', async () => {
  assert.equal(classify('https://a.example/x', 200, '', await page('ms-login.txt')), 'needs-login');
  assert.equal(classify('https://a.example/x', 200, '', await page('github-login.txt')), 'needs-login');
  assert.equal(classify('https://a.example/x', 200, '', await page('vi-login.txt')), 'needs-login');
});

test('permission pages mean no-permission (English and Vietnamese); a 403 too', async () => {
  assert.equal(classify('https://a.example/x', 200, '', await page('request-access-en.txt')), 'no-permission');
  assert.equal(classify('https://a.example/x', 200, '', await page('request-access-vi.txt')), 'no-permission');
  assert.equal(classify('https://a.example/x', 403, '', 'Forbidden'), 'no-permission');
});

test('captcha and bot checks mean bot-wall, even on a 403 or a 429', async () => {
  assert.equal(classify('https://a.example/x', 200, '', await page('captcha-cloudflare.txt')), 'bot-wall');
  assert.equal(classify('https://a.example/x', 403, '', await page('captcha-cloudflare.txt')), 'bot-wall');
  assert.equal(classify('https://a.example/x', 429, '', 'Too many requests'), 'bot-wall');
  assert.equal(classify('https://a.example/x', 200, '', 'Vui lòng xác minh bạn là người trước khi tiếp tục.'), 'bot-wall');
});

test('gone, unreadable and the status codes', async () => {
  assert.equal(classify('https://a.example/x', 404, '', 'whatever'), 'gone');
  assert.equal(classify('https://a.example/x', 410, '', ''), 'gone');
  assert.equal(classify('https://a.example/x', 200, '', await page('not-found.txt')), 'gone');
  assert.equal(classify('https://nowhere.example/', 0, '', 'net::ERR_NAME_NOT_RESOLVED at https://nowhere.example/'), 'gone');
  assert.equal(classify('https://a.example/x', 200, '', await page('empty-listing.txt')), 'unreadable');
  assert.equal(classify('https://a.example/x', 200, '', ''), 'unreadable');
  assert.equal(classify('https://a.example/x', 503, '', 'Service unavailable. '.repeat(200)), 'unreadable');
  assert.equal(classify('https://a.example/x', 401, '', 'x'), 'needs-login');
});

test('every state classify can return is a known state', async () => {
  const seen = new Set();
  for (const name of ['open-article.txt', 'ms-login.txt', 'request-access-en.txt', 'captcha-cloudflare.txt', 'not-found.txt', 'empty-listing.txt']) seen.add(classify('https://a.example/x', 200, '', await page(name)));
  for (const s of seen) assert.ok(STATES.includes(s), s);
  assert.deepEqual([...STATES], ['open', 'needs-login', 'no-permission', 'bot-wall', 'unreadable', 'gone']);
});

test('finalUrlOf reads the address a browser tool printed', () => {
  assert.equal(finalUrlOf('### Page state\n- Page URL: https://login.microsoftonline.com/x?y=1\n- Page Title: Sign in'), 'https://login.microsoftonline.com/x?y=1');
  assert.equal(finalUrlOf('no address here'), '');
  assert.equal(hostOf('https://www.Example.org/a'), 'example.org');
  assert.equal(hostOf('not a url'), '');
});

// ---------------------------------------------------------------- public routes: the table, and nothing else

test('the table holds the Drive folder and the GitHub repo routes, and only those', () => {
  assert.deepEqual(PUBLIC_ROUTES.map((r) => r.name), ['google-drive-folder', 'github-repo']);
  assert.deepEqual(publicRoutesFor('https://drive.google.com/drive/folders/1AbC-dEf_9?usp=sharing'), [{ name: 'embeddedfolderview', url: 'https://drive.google.com/embeddedfolderview?id=1AbC-dEf_9#list' }]);
  assert.deepEqual(publicRoutesFor('https://github.com/acme/course-notes').map((r) => r.url), ['https://api.github.com/repos/acme/course-notes/contents']);
  assert.deepEqual(publicRoutesFor('https://github.com/acme/course-notes/tree/main/slides/week1').map((r) => r.url), ['https://api.github.com/repos/acme/course-notes/contents/slides/week1?ref=main']);
  assert.deepEqual(publicRoutesFor('https://github.com/acme/course-notes/blob/main/week1/intro.md').map((r) => r.url), ['https://raw.githubusercontent.com/acme/course-notes/main/week1/intro.md']);
  for (const other of ['https://example.org/folder', 'https://x.sharepoint.com/sites/a', 'https://docs.google.com/document/d/1', 'https://youtube.com/watch?v=1', 'not a url']) assert.deepEqual(publicRoutesFor(other), [], other);
});

test('a route address maps back to the source it stands for', () => {
  assert.equal(originalOf('https://drive.google.com/embeddedfolderview?id=1AbC#list'), 'https://drive.google.com/drive/folders/1AbC');
  assert.equal(originalOf('https://api.github.com/repos/acme/notes/contents/a?ref=main'), 'https://github.com/acme/notes');
  assert.equal(originalOf('https://raw.githubusercontent.com/acme/notes/main/a.md'), 'https://github.com/acme/notes');
  assert.equal(originalOf('https://example.org/x'), null);
});

// ---------------------------------------------------------------- the order of unlocking

test('the resolve order: public route, saved profile, drop folder; the last route that worked goes first', () => {
  assert.deepEqual(resolveOrder('needs-login'), ['public', 'profile', 'drop']);
  assert.deepEqual(resolveOrder('needs-login', 'profile'), ['profile', 'public', 'drop']);
  assert.deepEqual(resolveOrder('needs-login', 'drop'), ['drop', 'public', 'profile']);
  assert.deepEqual(resolveOrder('needs-login', 'nonsense'), ['public', 'profile', 'drop']);
  assert.deepEqual(resolveOrder('bot-wall', 'profile'), ['drop']); // Straight to the drop folder.
  assert.deepEqual(resolveOrder('no-permission'), ['drop']);
  assert.deepEqual(resolveOrder('unreadable'), ['ocr']);
  assert.deepEqual(resolveOrder('open'), []);
  assert.deepEqual(resolveOrder('gone'), []);
});

test('the note for a blocked result lists the steps in order and never asks for a password', () => {
  const url = 'https://drive.google.com/drive/folders/1AbC';
  const note = blockedNote({ url, state: 'needs-login', order: resolveOrder('needs-login'), dropDir: 'D:\\data\\jobs\\c\\drop' });
  assert.match(note, /^\[Canto: https:\/\/drive\.google\.com\/drive\/folders\/1AbC is needs-login/);
  assert.match(note, /1\. try the public route https:\/\/drive\.google\.com\/embeddedfolderview\?id=1AbC#list; 2\. use the browser with the saved profile.*do not ask for or type a password\); 3\. ask the user to put the files in D:\\data\\jobs\\c\\drop/);
  const wall = blockedNote({ url: 'https://x.example/', state: 'bot-wall', order: resolveOrder('bot-wall'), dropDir: '/drop' });
  assert.doesNotMatch(wall, /public route|saved profile/);
  assert.match(wall, /put the files in \/drop/);
  const noBrowser = blockedNote({ url: 'https://x.example/', state: 'needs-login', order: resolveOrder('needs-login'), dropDir: '/drop', signinOk: false });
  assert.doesNotMatch(noBrowser, /saved profile/);
  assert.match(blockedNote({ url: 'https://x.example/', state: 'unreadable', order: ['ocr'], dropDir: '' }), /image reader/);
});

test('which tool calls are sources', () => {
  const u = 'https://example.org/page';
  for (const name of ['mcp__web-search__fetch_content', 'mcp__browser__browser_navigate', 'mcp__browser__browser_markdown', 'mcp__browser-full__browser_navigate', 'mcp__browser-full__browser_snapshot', 'mcp__youtube__get_transcript']) {
    assert.equal(sourceUrl({ name, args: { url: u } }), u, name);
  }
  assert.equal(sourceUrl({ name: 'mcp__browser__browser_click', args: { url: u } }), null);
  assert.equal(sourceUrl({ name: 'read_file', args: { url: u } }), null);
  assert.equal(sourceUrl({ name: 'mcp__web-search__fetch_content', args: { url: 'file:///C:/secret' } }), null);
  assert.equal(sourceUrl({ name: 'mcp__web-search__fetch_content', args: {} }), null);
  assert.equal(sourceUrl(null), null);
});

// ---------------------------------------------------------------- the registry (data/access.json)

test('the registry is written with node, no BOM, and read back; a bad file does not stop anything', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-access-'));
  const file = path.join(dir, 'sub', 'access.json');
  assert.deepEqual(await readRegistry(file), {});
  await noteWorked(file, 'drive.google.com', 'public', 1000);
  await noteWorked(file, 'x.sharepoint.com', 'profile', 2000);
  await noteWorked(file, 'drive.google.com', 'profile', 3000); // The latest route that worked replaces the old one.
  const bytes = await readFile(file);
  assert.notEqual(bytes[0], 0xef);
  const registry = await readRegistry(file);
  assert.deepEqual(registry, { 'drive.google.com': { route: 'profile', at: 3000 }, 'x.sharepoint.com': { route: 'profile', at: 2000 } });
  assert.equal(knownRoute(registry, 'drive.google.com'), 'profile');
  assert.equal(knownRoute(registry, 'other.example'), null);
  assert.equal(knownRoute({ 'a.example': { route: 'direct' } }, 'a.example'), null); // "direct" means nothing was blocked.
  assert.equal(await noteWorked(file, '', 'public'), null);
  assert.equal(await noteWorked(file, 'a.example', 'nonsense'), null);
  await writeFile(file, '{ not json');
  assert.deepEqual(await readRegistry(file), {});
  await writeFile(file, '\uFEFF{"a.example":{"route":"drop","at":1}}'); // A BOM from another tool still reads.
  assert.equal(knownRoute(await readRegistry(file), 'a.example'), 'drop');
  await rm(dir, { recursive: true });
});

// ---------------------------------------------------------------- the saved browser profile

test('useProfile replaces --isolated with a saved profile and keeps --headless', () => {
  const profile = 'C:\\Users\\LazyMoon\\AppData\\Local\\Programs\\Canto\\data\\browser-profile';
  const before = '"C:\\Users\\LazyMoon\\AppData\\Local\\pi-node\\current\\node.exe" "C:\\Users\\LazyMoon\\AppData\\Local\\pi-node\\current\\node_modules\\@playwright\\mcp\\cli.js" --browser chromium --headless --isolated true';
  const after = useProfile(before, profile);
  assert.equal(after, `"C:\\Users\\LazyMoon\\AppData\\Local\\pi-node\\current\\node.exe" "C:\\Users\\LazyMoon\\AppData\\Local\\pi-node\\current\\node_modules\\@playwright\\mcp\\cli.js" --browser chromium --headless --user-data-dir "${profile}"`);
  assert.ok(after.includes('--headless') && !after.includes('--isolated'));
  assert.equal(useProfile(after, profile), after); // Safe to run twice.
  assert.equal(useProfile('node cli.js --headless --isolated', 'P'), 'node cli.js --headless --user-data-dir "P"');
  assert.equal(useProfile('node cli.js --headless', 'P'), 'node cli.js --headless --user-data-dir "P"');
  assert.equal(useProfile('node cli.js --isolated false --headless', 'P'), 'node cli.js --user-data-dir "P" --headless');
});

test('the playwright package of the connector is found from its command', () => {
  const cmd = '"C:\\Users\\X\\pi-node\\current\\node.exe" "C:\\Users\\X\\pi-node\\current\\node_modules\\@playwright\\mcp\\cli.js" --headless';
  assert.equal(playwrightPathFromCommand(cmd), path.join('C:\\Users\\X\\pi-node\\current\\node_modules\\@playwright\\mcp', 'node_modules', 'playwright'));
  assert.equal(playwrightPathFromCommand('node other.js'), null);
  assert.equal(playwrightPathFromCommand(undefined), null);
});

// ---------------------------------------------------------------- the ## Sources section of the job file

const ID = '123e4567-e89b-12d3-a456-426614174000';
const jobsDir = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'canto-src-')), 'jobs');

test('upsertSource adds a line for each address, and a later result replaces it', async () => {
  const d = await jobsDir();
  assert.equal(await upsertSource(d, ID, { url: 'https://a.example/x', state: 'open' }), null); // No job: nothing written.
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await upsertSource(d, ID, { url: 'https://drive.google.com/drive/folders/1AbC', state: 'needs-login', note: 'blocked; next: public > profile > drop' });
  await upsertSource(d, ID, { url: 'https://a.example/x', state: 'open', note: 'read' });
  await upsertSource(d, ID, { url: 'https://drive.google.com/drive/folders/1AbC', state: 'open', note: 'resolved: read through the public route' });
  const job = await readJob(d, ID);
  assert.deepEqual(job.sources, [
    { url: 'https://drive.google.com/drive/folders/1AbC', state: 'open', note: 'resolved: read through the public route', answer: '' },
    { url: 'https://a.example/x', state: 'open', note: 'read', answer: '' },
  ]);
  assert.match(await readFile(path.join(d, `${ID}.md`), 'utf8'), /## Sources\n- https:\/\/drive\.google\.com\/drive\/folders\/1AbC \| open \| resolved: read through the public route\n- https:\/\/a\.example\/x \| open \| read\n/);
  await rm(path.dirname(d), { recursive: true });
});

test('sources survive every other edit, round-trip through the file, and reject bad input', async () => {
  const d = await jobsDir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await upsertSource(d, ID, { url: 'https://a.example/x?a=1&b=2', state: 'bot-wall', note: 'has | a bar and\nnewline' });
  await setLocked(d, ID, ['M01.md']);
  await recordReview(d, ID, { results: [{ id: 'C01', status: 'pass' }] });
  const job = await readJob(d, ID);
  assert.deepEqual(job.sources, [{ url: 'https://a.example/x?a=1&b=2', state: 'bot-wall', note: 'has / a bar and newline', answer: '' }]);
  assert.deepEqual(parseJob(formatJob(job)), job);
  await assert.rejects(() => upsertSource(d, ID, { url: '', state: 'open' }), ToolError);
  await assert.rejects(() => upsertSource(d, ID, { url: 'https://a.example', state: 'maybe' }), ToolError);
  await rm(path.dirname(d), { recursive: true });
});

test('the summary counts readable sources and names the blocked ones; the inventory text lists them all', async () => {
  const d = await jobsDir();
  await startJob(d, ID, { title: 'T', items: ['a'] });
  await upsertSource(d, ID, { url: 'https://a.example/1', state: 'open', note: 'read' });
  await upsertSource(d, ID, { url: 'https://b.example/2', state: 'needs-login', note: 'blocked; next: public > profile > drop' });
  await upsertSource(d, ID, { url: 'https://c.example/3', state: 'bot-wall' });
  const job = await readJob(d, ID);
  assert.deepEqual(sourceCounts(job.sources).open, 1);
  assert.match(await jobSummary(d, ID), /Sources: 1 of 3 readable\. Blocked: https:\/\/b\.example\/2 \(needs-login\), https:\/\/c\.example\/3 \(bot-wall\)\./);
  const text = sourcesInventory(job.sources);
  assert.match(text, /- https:\/\/a\.example\/1 \| open \| read/);
  assert.match(text, /- https:\/\/c\.example\/3 \| bot-wall$/m);
  assert.equal(sourcesInventory([]), '');
  await rm(path.dirname(d), { recursive: true });
});

test('the reviewer is given the recorded inventory, and the stand-in only when there is none', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'canto-inv-'));
  await mkdtempFiles(root);
  const standard = await loadStandard('course');
  // The stand-in answers exactly the ids it is asked (course-wide checks, then each module's).
  const reply = (text) => JSON.stringify({ checks: [...text.matchAll(/^- (C\d+) · /gm)].map((m) => ({ id: m[1], status: 'pass' })) });
  const seen = [];
  const provider = { async *stream({ messages }) { seen.push(messages[0].text); yield reply(messages[0].text); } };
  const sources = [{ id: 'L1.txt', tool: 'read_file', text: 'slide text '.repeat(40) }];
  await reviewOutputs({ root, outputs: [{ path: 'A', standard: 'course' }], loadStandard: (n) => loadStandard(n), provider, model: 'm', sources, inventory: '- https://b.example/2 | needs-login | blocked' });
  await reviewOutputs({ root, outputs: [{ path: 'A', standard: 'course' }], loadStandard: (n) => loadStandard(n), provider, model: 'm', sources });
  // Each review is two calls: the course-wide checks, then the one module's checks (C12 with the excerpts).
  assert.equal(seen.length, 4);
  assert.match(seen[0], /- https:\/\/b\.example\/2 \| needs-login \| blocked/);
  assert.ok(!seen[0].includes('- L1.txt (read_file')); // The recorded inventory replaces the stand-in...
  assert.ok(seen[1].includes('<source id="L1.txt">')); // ...and the excerpts stay, for the module's C12.
  assert.ok(seen[2].includes('- L1.txt (read_file'));
  await rm(root, { recursive: true });
});

async function mkdtempFiles(root) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(path.join(root, 'A'), { recursive: true });
  await writeFile(path.join(root, 'A', 'M01 - X.md'), '# x');
}
