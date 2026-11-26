// Layout check (an idea from Pygg's ui-check): opens every Canto screen at several window sizes,
// from full screen down to a narrow komorebi tile, and reports what does not fit:
//   - the page scrolls sideways
//   - text squeezed into a thin, tall column (as the Models settings once did)
//   - visible things cut off by the window's right or bottom edge
// It only reads the page. Run it with Canto running:  node scripts/ui-check.mjs
// It uses the Playwright that the browser connector installed (override with PLAYWRIGHT_CORE).
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const CORE = process.env.PLAYWRIGHT_CORE
  ?? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'pi-node', 'current', 'node_modules', '@playwright', 'mcp', 'node_modules', 'playwright-core');
const { chromium } = require(CORE);
const URL = process.env.CANTO_URL ?? 'http://127.0.0.1:4517/';

export const SIZES = [
  { name: 'full', width: 1440, height: 900 },
  { name: 'laptop', width: 1024, height: 700 },
  { name: 'tile', width: 948, height: 510 },
  { name: 'narrow tile', width: 640, height: 520 },
  { name: 'tall strip', width: 480, height: 820 },
];

// A team run as the server stores it, to draw the Team card without running a team. Four lanes in
// four states, a long title and a long model name, and a hand-on.
const now = Date.now();
export const TEAM_FIXTURE = {
  t: 'team', lead: 'claude:claude-opus-5-5', job: 'research',
  parts: [
    { title: 'Current price of Raspberry Pi 5 8GB', task: 'Find the current price of the Raspberry Pi 5 8GB at two shops.', model: 'api-groq:openai/gpt-oss-120b', status: 'done', startedAt: now - 41_000, endedAt: now - 9_000, handoffs: [],
      transcript: [{ role: 'tool', tool: 'mcp__web-search__search', args: { query: 'Raspberry Pi 5 8GB price' }, status: 'ok', result: 'Result one: $80. Result two: $85.' }, { role: 'tool', tool: 'mcp__web-search__fetch_content', args: { url: 'https://example.com/a-very-long-address/that/goes/on/and/on/and/on/for/a/while' }, status: 'ok', result: 'Page text '.repeat(60) }, { role: 'assistant', text: 'Pi 5 8GB costs about $80.' }], report: 'The Pi 5 8GB costs about **$80** at the main shops.' },
    { title: 'Current price of Orange Pi 5 8GB', task: 'Find the price.', model: 'api-kilo:kilo-auto/free', status: 'working', startedAt: now - 12_000, endedAt: null, handoffs: [],
      transcript: [{ role: 'tool', tool: 'mcp__web-search__search', args: { query: 'Orange Pi 5 8GB price' }, status: 'ok', result: 'Result.' }], report: '' },
    { title: 'Which has better community support, with a long title that has to be cut', task: 'Compare forums and docs.', model: 'omniroute:auto', status: 'handed-on', startedAt: now - 70_000, endedAt: null, handoffs: ['api-deepseek:deepseek-flash'],
      transcript: [{ role: 'note', text: 'omniroute:auto stopped (rate limited). Handed on to api-deepseek:deepseek-flash.' }], report: '' },
    { title: 'Shipping times', task: 'Find shipping times.', model: 'api-llm7:gpt-oss:20b', status: 'failed', startedAt: now - 190_000, endedAt: now - 10_000, handoffs: [],
      transcript: [{ role: 'note', text: 'It took longer than 3 minutes, so the lead goes on without it.' }], report: '' },
  ],
};

// The learned-memory journey as GET /api/learning returns it: one waiting change, a long entry,
// an undone change and its undo line, plus two skill suggestions (a new one and a change with a diff)
// and the journey lines of a saved skill.
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SKILL_BODY = '## Steps\n1. Run `node --test` once to see which test hangs.\n2. Add a timeout to the hanging test and close every server it opens.\n3. Run the whole suite again.\n\n## Pitfall\nA server left open keeps the test process alive, so always close it in a finally block (why: node waits for open handles).';
const SKILL_MD = (name, desc, body) => `---\nname: ${name}\ndescription: "${desc}"\n---\n\n${body}\n`;
export const SKILL_FIXTURE = [
  { id: uuid(20), at: new Date(now - 30_000).toISOString(), action: 'new', name: 'fix-hanging-node-tests', description: 'Use when node --test runs hang or never finish on Windows, with a very long description that has to wrap over more than one line in a narrow tile.',
    body: SKILL_BODY, why: 'Solved after eight tool calls in this chat', model: 'api-kilo:kilo-auto/free', chatId: 'c1', diff: null, before: null,
    skillMd: SKILL_MD('fix-hanging-node-tests', 'Use when node --test runs hang.', SKILL_BODY) },
  { id: uuid(21), at: new Date(now - 90_000).toISOString(), action: 'patch', name: 'deploy-canto', description: 'Use when deploying Canto to the installed copy.', body: 'step one\nstep two (new)', why: 'The chat found a missing step', model: 'omniroute:kr/free-model:free', chatId: 'c1',
    skillMd: SKILL_MD('deploy-canto', 'Use when deploying Canto to the installed copy.', 'step one\nstep two (new)'), before: SKILL_MD('deploy-canto', 'Use when deploying Canto.', 'step one'),
    diff: [{ t: ' ', text: '---' }, { t: ' ', text: 'name: deploy-canto' }, { t: '-', text: 'description: "Use when deploying Canto."' }, { t: '+', text: 'description: "Use when deploying Canto to the installed copy."' }, { t: ' ', text: '---' }, { t: ' ', text: '' }, { t: ' ', text: 'step one' }, { t: '+', text: 'step two (new) with a very long line that keeps going so that it has to wrap inside the diff box in a narrow window' }] },
];
export const JOURNEY_FIXTURE = {
  skills: SKILL_FIXTURE,
  pending: [{ id: uuid(9), at: new Date(now - 60_000).toISOString(), why: 'memory tool', model: 'api-kilo:kilo-auto/free', chatId: 'c1',
    ops: [{ op: 'patch', store: 'user', old: 'Prefers numbered steps', text: 'Prefers short numbered steps with a time estimate for each one' }] }],
  entries: [
    { id: uuid(6), at: new Date(now - 100_000).toISOString(), kind: 'skill', target: null, skill: 'fix-hanging-node-tests', action: 'new', why: 'Solved after eight tool calls', model: 'api-kilo:kilo-auto/free', added: [], removed: [], more: 0, approved: true, undone: false, canUndo: true },
    { id: uuid(5), at: new Date(now - 110_000).toISOString(), kind: 'skill-proposed', target: null, skill: 'fix-hanging-node-tests', action: 'new', why: 'Solved after eight tool calls', model: 'api-kilo:kilo-auto/free', added: [], removed: [], more: 0, undone: false, canUndo: false },
    { id: uuid(4), at: new Date(now - 120_000).toISOString(), kind: 'undo', target: 'notes', why: 'You undid a change', model: null, undoOf: uuid(3), added: [], removed: ['Vault lives in My Drive'], more: 0, undone: false, canUndo: false },
    { id: uuid(3), at: new Date(now - 300_000).toISOString(), kind: 'memory', target: 'notes', why: 'memory tool', model: 'claude:claude-sonnet-5-5', added: ['Vault lives in My Drive'], removed: [], more: 0, undone: true, canUndo: false },
    { id: uuid(2), at: new Date(now - 900_000).toISOString(), kind: 'memory', target: 'user', why: 'memory tool', model: 'api-groq:openai/gpt-oss-120b-with-a-long-model-name',
      added: ['Year 3 Data Science student at a university in Hanoi; strong with PC hardware and Windows, a beginner at coding (mostly Python), often up late at night'], removed: ['Year 3 student'], more: 0, undone: false, canUndo: true },
    { id: uuid(1), at: new Date(now - 3_600_000).toISOString(), kind: 'memory', target: 'user', why: 'You approved it', model: null, added: ['Prefers numbered steps'], removed: [], more: 2, undone: false, canUndo: true },
  ],
};

// Each screen: how to open it from a fresh page. All read-only clicks.
const SETTINGS = ['General', 'Appearance', 'Models', 'Usage', 'Tools', 'About'];
const SCREENS = [
  { name: 'main', open: async () => {} },
  { name: 'usage panel', open: async (p) => { await p.locator('#usage-bubble').dispatchEvent('pointerenter', { pointerType: 'mouse' }); } },
  { name: 'model menu', open: async (p) => { await p.locator('#model-button').click(); } },
  { name: 'side chat', open: async (p) => { await p.evaluate(() => document.getElementById('side-button').click()); await p.locator('.side-input').waitFor(); } },
  // The Team card, drawn from a stored team run (TEAM_FIXTURE) with two lanes opened.
  { name: 'team card', open: async (p) => {
    await p.evaluate(async (fixture) => {
      const { teamCard } = await import('./teamcard.js');
      const box = document.createElement('div');
      box.className = 'msg assistant';
      const card = teamCard(fixture);
      box.append(card);
      document.getElementById('thread').append(box);
      card.querySelector('.team-lane[data-i="0"]').click();
      card.querySelector('.team-lane[data-i="2"]').click();
      card.querySelector('.team-call')?.setAttribute('open', '');
    }, TEAM_FIXTURE);
    await p.locator('.team-thread').first().waitFor();
  } },
  // A real terminal starts here, and ends when the page closes.
  // "What Canto learned", drawn from JOURNEY_FIXTURE (the real /api/learning is not read).
  { name: 'memory panel', open: async (p) => {
    await p.route('**/api/learning', (r) => r.fulfill({ json: JOURNEY_FIXTURE }));
    await p.evaluate(() => document.getElementById('memory-button').click());
    await p.locator('.journey-row').first().waitFor();
  } },
  { name: 'journey in chat', open: async (p) => {
    await p.route('**/api/learning', (r) => r.fulfill({ json: JOURNEY_FIXTURE }));
    await p.locator('#input').fill('/journey');
    await p.locator('#input').press('Escape');
    await p.evaluate(() => document.getElementById('composer').requestSubmit());
    await p.locator('.journey-chat .journey-row').first().waitFor();
  } },
  // The note under a reply after a review suggested two skills, both opened, the first in Edit.
  { name: 'skill suggestion under a reply', open: async (p) => {
    await p.route('**/api/learning', (r) => r.fulfill({ json: JOURNEY_FIXTURE }));
    await p.evaluate(async (skills) => {
      const { learnedNote } = await import('./learned-note.js');
      const el = (tag, props = {}, ...children) => { const n = Object.assign(document.createElement(tag), props); n.append(...children); return n; };
      const api = async (path) => (await fetch(`/api/${path}`)).json();
      const box = document.createElement('div');
      box.className = 'msg assistant';
      box.append(learnedNote(el, { saved: 1, pending: 0, model: 'api-kilo:kilo-auto/free', skills: skills.map(({ id, name, action, why }) => ({ id, name, action, why })) }, api));
      document.getElementById('thread').append(box);
      for (const b of box.querySelectorAll('.learned-skill .learned-open')) b.click();
    }, SKILL_FIXTURE);
    await p.locator('.learned-skill .skill-proposal').nth(1).waitFor();
    await p.evaluate(() => {
      document.querySelectorAll('.learned-skill .skill-details').forEach((d) => { d.open = true; });
      [...document.querySelectorAll('.learned-skill .skill-proposal button')].find((b) => b.textContent === 'Edit')?.click();
    });
  } },
  { name: 'terminal', open: async (p) => { await p.evaluate(() => document.getElementById('terminal-button').click()); await p.locator('.term-screen .xterm-screen').waitFor(); await p.waitForTimeout(1500); } },
  ...SETTINGS.map((section) => ({
    name: `settings: ${section}`,
    open: async (p) => {
      await p.evaluate(() => document.getElementById('open-settings')?.click());
      await p.locator('.set-tab', { hasText: section }).first().click();
      // Open every collapsed part, so what is inside is checked too.
      await p.evaluate(() => document.querySelectorAll('#settings details:not([open])').forEach((d) => { d.open = true; }));
    },
  })),
];

// Runs in the page: the problems on screen now.
function findProblems() {
  const out = [];
  const W = innerWidth, H = innerHeight;
  const root = document.scrollingElement;
  if (root.scrollWidth > W + 1) out.push(`the page scrolls sideways (${root.scrollWidth}px wide in a ${W}px window)`);
  const label = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : '';
    const text = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ''}`;
  };
  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    // Inside a folded <details> (not its summary): Chrome still gives it a size, but it is not shown.
    const folded = el.closest('details:not([open])');
    if (folded && el.closest('summary')?.parentElement !== folded) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    // Inside a box that clips (a closed drawer, a collapsed panel), it shows only where the box is.
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (ps.overflow === 'visible' && ps.overflowX === 'visible' && ps.overflowY === 'visible') continue;
      const b = p.getBoundingClientRect();
      if (b.width < 1 || b.height < 1 || r.bottom <= b.top || r.top >= b.bottom || r.right <= b.left || r.left >= b.right) return false;
    }
    return true;
  };
  // Inside something that scrolls on purpose (a table wrapper, a code block, a list), overflow is fine.
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (/(auto|scroll)/.test(s.overflowX + s.overflowY) || s.overflow === 'hidden') return p;
    }
    return null;
  };
  const seen = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || el.closest('svg, canvas, #wallpaper, .wallpaper, [aria-hidden="true"]')) continue;
    const r = el.getBoundingClientRect();
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 25);
    // Squeezed text: a block of its own text that is very thin and very tall.
    if (own) {
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 18;
      if (r.width < 130 && r.height > lh * 7) {
        const key = `squeeze ${label(el)}`;
        if (!seen.has(key)) { seen.add(key); out.push(`text squeezed into a ${Math.round(r.width)}px column, ${Math.round(r.height / lh)} lines tall: ${label(el)}`); }
      }
    }
    // Cut off by the window edge, unless it sits in something that scrolls or clips on purpose.
    const leaf = el.children.length === 0 || own || el.matches('button, input, select, a, [role="menuitem"]');
    if (leaf && (r.right > W + 2 || (r.bottom > H + 2 && r.top < H))) {
      const box = inScroller(el);
      const clipped = box && (() => { const b = box.getBoundingClientRect(); return b.right <= W + 2 && b.bottom <= H + 2; })();
      if (!clipped) {
        const key = `cut ${label(el)}`;
        if (!seen.has(key)) { seen.add(key); out.push(`cut off at the window ${r.right > W + 2 ? 'right' : 'bottom'} edge: ${label(el)}`); }
      }
    }
  }
  return out;
}

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const report = [];
try {
  for (const size of SIZES) {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
    page.setDefaultTimeout(5000); // A screen that cannot be opened is reported, not waited on.
    for (const screen of SCREENS) {
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#composer', { timeout: 15_000 });
      await page.waitForTimeout(400);
      let problems;
      try {
        await screen.open(page);
        await page.waitForTimeout(500);
        problems = await page.evaluate(findProblems);
      } catch (err) {
        problems = [`could not open this screen: ${err.message.split('\n')[0].slice(0, 120)}`];
      }
      report.push({ size: `${size.name} ${size.width}x${size.height}`, screen: screen.name, problems });
    }
    await page.close();
  }
} finally {
  await browser.close();
}

let count = 0;
for (const r of report) {
  if (!r.problems.length) continue;
  count += r.problems.length;
  console.log(`\n${r.size} · ${r.screen}`);
  for (const p of r.problems) console.log(`  - ${p}`);
}
console.log(`\n${report.length} screens checked at ${SIZES.length} sizes: ${count ? `${count} problems` : 'no problems'}.`);
process.exit(count ? 1 : 0);
