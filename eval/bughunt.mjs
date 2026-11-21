// Scores a reviewer agent on a set of models: plant known problems in copies of real files (eval/planted.js), give the
// agent's own prompt and the files to a model, and count how many planted problems it finds and how many other
// findings it adds. Runs against the live Canto (POST /api/eval/ask).
//
//   node eval/bughunt.mjs --agent code-reviewer --models "codex:gpt-6.2-sol@high,api-groq:openai/gpt-oss-120b" [--repeat 2] [--set b]
//   node eval/bughunt.mjs --agent security-reviewer --models "codex:gpt-6.2-astra@high,claude:claude-opus-5-5"
//
// --set b (default) is the unseen set: defects the agent prompts never name. --set a is the first set, whose defects
// the first prompt versions echoed: use it only as a sanity check.
// code-reviewer is scored on the 5 logic bugs, security-reviewer on the 3 security holes. A model also gets the
// OTHER agent's files as a control: it should not call the clean file broken (extra findings are reported).
// A Claude model runs once whatever --repeat says (it spends the user's limit). Writes eval/results/bughunt-<time>.json.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETS, plant, excerptOf, parseFindings, scoreFindings } from './planted.js';
import { isRateLimited, paceFor, sleep, withRetry } from './pace.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const BASE = process.env.CANTO_URL ?? 'http://127.0.0.1:4517';
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? String(process.argv[i + 1] ?? '') : ''; };
const agent = arg('--agent');
const models = arg('--models').split(',').map((s) => s.trim()).filter(Boolean);
const REPEAT = Math.max(1, Math.min(5, Number(arg('--repeat')) || 1));
const PLAN_OF = { 'code-reviewer': 'bugs', 'security-reviewer': 'security' };
const SET = arg('--set') || 'b';
if (!SETS[SET]) { console.error('--set must be a or b'); process.exit(1); }
if (!PLAN_OF[agent] || !models.length) { console.error('Usage: node eval/bughunt.mjs --agent code-reviewer|security-reviewer --models "provider:model[@effort],..." [--repeat N]'); process.exit(1); }

// The agent's prompt: its file in ~/.claude/agents without the frontmatter.
const agentText = await readFile(path.join(os.homedir(), '.claude', 'agents', `${agent}.md`), 'utf8');
const system = agentText.replace(/^---[\s\S]*?\n---\n/, '').trim();

// The files, numbered the way a Read tool shows them, so a model can cite lines.
const numbered = (text) => text.split('\n').map((l, i) => `${String(i + 1).padStart(4)}: ${l}`).join('\n');
const plan = SETS[SET][PLAN_OF[agent]];
const planted = plant(await readFile(path.join(ROOT, plan.file), 'utf8'), plan);
const controlPlan = SETS[SET][PLAN_OF[agent] === 'bugs' ? 'security' : 'bugs'];
const control = excerptOf(await readFile(path.join(ROOT, controlPlan.file), 'utf8'), controlPlan); // unchanged
const task = (file, text) => `Review this file. The whole file is below with line numbers; there is no git here, so treat all of it as the change under review.\n\n<file path="${file}">\n${numbered(text)}\n</file>`;

async function ask(model, text) {
  // A rate-limit answer is waited out (45 s, 90 s, ...), not recorded as a failure; a paced model also gets a gap after each call.
  const r = await withRetry(() => askOnce(model, text), { tries: 4, waitMs: 45_000, shouldRetryResult: (x) => !x.ok && !x.tooSmall && isRateLimited(x.error) });
  const gap = paceFor(model).gapMs;
  if (gap) await sleep(gap);
  return r;
}

async function askOnce(model, text) {
  try {
    const res = await fetch(`${BASE}/api/eval/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, system, text }) });
    return await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  } catch (err) {
    // A model that hangs past the client's 5-minute header wait must not end the whole run.
    return { ok: false, error: `no answer from the server (${err.cause?.code ?? err.message})` };
  }
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
const results = [];
for (const model of models) {
  const repeats = /^claude:/.test(model) ? 1 : REPEAT;
  const row = { model, repeats, runs: [], status: '' };
  for (let r = 0; r < repeats && !row.status; r++) {
    const t0 = Date.now();
    const a = await ask(model, task(planted.file, planted.text));
    if (a.tooSmall) { row.status = `too small: ${a.error}`; break; }
    if (!a.ok) { row.status = a.unavailable ? `unavailable: ${a.error}` : `error: ${a.error}`; break; }
    const found = scoreFindings(parseFindings(a.text), planted.key, planted.file);
    const c = await ask(model, task(controlPlan.file, control));
    const clean = c.ok ? parseFindings(c.text).filter((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH').length : null;
    row.runs.push({ ...found, controlSerious: clean, tokens: (a.usage?.input ?? 0) + (a.usage?.cacheRead ?? 0) + (a.usage?.output ?? 0), seconds: Math.round((Date.now() - t0) / 1000), reply: a.text.slice(0, 4000) });
    console.log(`${model} #${r + 1}: found ${found.found.join(',') || 'none'} missed ${found.missed.join(',') || 'none'} extra ${found.extra} controlSerious ${clean} (${row.runs.at(-1).seconds}s)`);
  }
  results.push(row);
}

const total = planted.key.length;
console.log(`\n${agent} on ${planted.file}, set ${SET} (${total} planted problems)`);
console.log(`${'model'.padEnd(46)}${'found'.padEnd(10)}${'every run'.padEnd(11)}${'extra'.padEnd(7)}${'clean-file alarms'.padEnd(19)}${'tokens'.padEnd(8)}sec`);
for (const r of results) {
  if (r.status) { console.log(`${r.model.padEnd(46)}${r.status}`); continue; }
  const sets = r.runs.map((x) => new Set(x.found));
  const everyRun = [...sets[0]].filter((id) => sets.every((s) => s.has(id))).length;
  const anyRun = new Set(r.runs.flatMap((x) => x.found)).size;
  const avgExtra = (r.runs.reduce((n, x) => n + x.extra, 0) / r.runs.length).toFixed(1);
  const alarms = r.runs.reduce((n, x) => n + (x.controlSerious ?? 0), 0);
  const tokens = Math.round(r.runs.reduce((n, x) => n + x.tokens, 0) / r.runs.length);
  const sec = Math.round(r.runs.reduce((n, x) => n + x.seconds, 0) / r.runs.length);
  console.log(`${r.model.padEnd(46)}${pct(anyRun, total).padEnd(10)}${pct(everyRun, total).padEnd(11)}${avgExtra.padEnd(7)}${String(alarms).padEnd(19)}${String(tokens).padEnd(8)}${sec}`);
}
await mkdir(path.join(here, 'results'), { recursive: true });
const file = path.join(here, 'results', `bughunt-${agent}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
await writeFile(file, JSON.stringify({ at: new Date().toISOString(), agent, set: SET, plan: planted.file, key: planted.key, results }, null, 2));
console.log(`Saved: ${file}`);
