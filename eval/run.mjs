// Runs the test set against the running Canto (http://127.0.0.1:4517): every subject's good, flawed and thin
// module goes through Canto's own review (code structure checks + the judged checks).
//
//   node eval/run.mjs [--label "after quote checks"]
//       the reviewer list with its second opinion, as a real job runs it.
//   node eval/run.mjs --repeat 3
//       every module judged 3 times: pass^3 on good modules (must pass every time), pass@3 on flawed ones
//       (caught at least once), and how often the judge flips between runs.
//   node eval/run.mjs --reviewer codex:gpt-6.2-sol@high [--repeat 3]
//       ONE model judges, with no list and no second opinion. A model too small for a module is reported "too small".
//   node eval/run.mjs --matrix "codex:gpt-6.2-astra@xhigh,claude:claude-opus-5-5,api-groq:openai/gpt-oss-120b" [--repeat 3]
//       one table: every model against the same test set. A Claude model is run once per module whatever --repeat
//       says (it spends the Claude limit); every other model runs --repeat times.
//   --save-baseline   keep this run's scores in eval/baseline.json (with the git commit); every later run prints
//                     the numbers that got worse against it.
//
// Writes eval/results/<time>.json. The held-out subject is scored but must not be used to tune prompts or
// standards: if its score falls while the open ones rise, that is overfitting.
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { variants, score, scoreRepeats, againstBaseline, FLAW_IDS } from './flaws.js';
import { structureChecks } from '../lib/review.js';
import { isRateLimited, paceFor, sleep, withRetry } from './pace.js';
import { loadStandard } from '../lib/standards.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.CANTO_URL ?? 'http://127.0.0.1:4517';
const arg = (name) => { const i = process.argv.indexOf(name); const v = i > 0 ? String(process.argv[i + 1] ?? '') : ''; return v.startsWith('--') ? '' : v; };
const flag = (name) => process.argv.includes(name);
const label = arg('--label');
const REPEAT = Math.max(1, Math.min(10, Number(arg('--repeat')) || 1));
const matrix = arg('--matrix').split(',').map((s) => s.trim()).filter(Boolean);
const oneReviewer = arg('--reviewer');
const MODULE_CHECKS = ['C04', 'C05', 'C11']; // The structure checks that a single module can pass on its own.

const { subjects } = JSON.parse(await readFile(path.join(here, 'subjects.json'), 'utf8'));
const standard = await loadStandard('course');

// The fixture is an excerpt of a real module, so the reviewer is told which lessons it holds. (The overview box
// still names the module's other lessons.) This describes the material; it does not hint at any verdict.
const scopeNote = (lessons) => `This module is an excerpt made for a test: it holds only Lessons ${lessons.join(' and ')}, plus the module's closing sections (answers, glossary). Judge only those lessons. Lessons that the overview names but that are not in the file are out of scope: do not fail a check because they are missing. No source files are given, so judge the checks from the module itself.`;

async function judge(text, name, lessons, reviewer) {
  return withRetry(() => judgeOnce(text, name, lessons, reviewer), { tries: 4, waitMs: 45_000, shouldRetry: (e) => !e.tooSmall && isRateLimited(e.message) });
}

async function judgeOnce(text, name, lessons, reviewer) {
  const res = await fetch(`${BASE}/api/eval/review`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ files: [{ path: name, text }], checks: FLAW_IDS, inventory: scopeNote(lessons), ...(reviewer ? { reviewer } : {}) }),
  });
  const body = await res.json().catch(() => ({}));
  if (body.tooSmall) { const e = new Error(body.error); e.tooSmall = true; throw e; }
  if (!res.ok || !body.ok) { const e = new Error(body.error || `HTTP ${res.status}`); e.unavailable = !!body.unavailable; throw e; }
  return body;
}

async function structure(text, name) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-eval-'));
  try {
    await writeFile(path.join(dir, name), text);
    const all = await structureChecks(standard, dir);
    return all.filter((c) => MODULE_CHECKS.includes(c.id));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// One reviewer (or the list, when reviewer is '') against the whole test set, `repeats` times per module.
async function runSet(reviewer, repeats) {
  const pace = paceFor(reviewer); // Gemini through Antigravity: one request at a time, with a gap
  const state = { stop: '' }; // set when the model is unavailable or too small: no point asking it again
  const runSubject = async (s) => {
    const good = await readFile(path.join(here, 'fixtures', s.id, 'good.md'), 'utf8');
    const rows = [];
    for (const [variant, v] of Object.entries(variants(good))) {
      const name = `M01 - ${s.id}.md`;
      for (let repeat = 0; repeat < repeats; repeat++) {
        if (state.stop) return rows;
        const t0 = Date.now();
        try {
          const j = await judge(v.text, name, s.lessons, reviewer);
          if (pace.gapMs) await sleep(pace.gapMs);
          rows.push({
            subject: s.id, heldOut: !!s.heldOut, variant, repeat, expect: v.expect, seconds: Math.round((Date.now() - t0) / 1000),
            reviewer: j.reviewer ? `${j.reviewer.provider}:${j.reviewer.model}` : '', second: j.second ? `${j.second.provider}:${j.second.model}` : (j.noSecond ?? ''),
            tokens: ['input', 'cacheRead', 'output'].reduce((n, k) => n + (Number(j.usage?.[k]) || 0), 0),
            checks: j.checks.map((c) => ({ id: c.id, status: c.status, gap: c.gap })),
            structure: repeat === 0 ? (await structure(v.text, name)).map((c) => ({ id: c.id, status: c.status, gap: c.gap })) : [],
          });
          console.log(`${reviewer || 'list'} ${s.id} ${variant}#${repeat + 1}: ${j.checks.map((c) => `${c.id}=${c.status}`).join(' ')} (${rows.at(-1).seconds}s)`);
        } catch (err) {
          if (err.tooSmall || err.unavailable) { state.stop = err.tooSmall ? `too small: ${err.message}` : `unavailable: ${err.message}`; console.log(`${reviewer}: ${state.stop}`); return rows; }
          rows.push({ subject: s.id, heldOut: !!s.heldOut, variant, repeat, expect: v.expect, error: String(err.message ?? err).slice(0, 200), checks: [], structure: [] });
          console.log(`${reviewer || 'list'} ${s.id} ${variant}#${repeat + 1}: ERROR ${String(err.message).slice(0, 120)}`);
        }
      }
    }
    return rows;
  };
  let rows;
  if (pace.serial) { rows = []; for (const s of subjects) rows.push(...(await runSubject(s))); } else rows = (await Promise.all(subjects.map(runSubject))).flat();
  return { rows, stopped: state.stop };
}

// Everything the report needs from one set of rows.
function summarize(rows) {
  const ok = rows.filter((r) => !r.error);
  const single = score(ok.filter((r) => (r.repeat ?? 0) === 0));
  const repeated = scoreRepeats(ok);
  const seconds = ok.length ? Math.round(ok.reduce((n, r) => n + (r.seconds ?? 0), 0) / ok.length) : null;
  return {
    scores: single, repeated, errors: rows.filter((r) => r.error).length, reviews: ok.length,
    tokens: ok.reduce((n, r) => n + (r.tokens ?? 0), 0), avgSeconds: seconds,
    uncertain: ok.flatMap((r) => r.checks.filter((c) => c.status === 'uncertain').map((c) => `${r.subject}/${r.variant} ${c.id}`)),
    structureFailsOnGood: ok.filter((r) => r.variant === 'good' && (r.repeat ?? 0) === 0).flatMap((r) => r.structure.filter((c) => c.status === 'fail').map((c) => `${r.subject} ${c.id}: ${c.gap}`)),
  };
}

const pct = (v) => (v === null || v === undefined ? 'n/a' : `${v}%`);
const pad = (s, n) => String(s).padEnd(n);
const git = (...a) => spawnSync('git', a, { cwd: path.join(here, '..'), encoding: 'utf8' }).stdout?.trim() ?? '';
const baselineFile = path.join(here, 'baseline.json');
const baseline = JSON.parse(await readFile(baselineFile, 'utf8').catch(() => 'null'));

const started = new Date();
await mkdir(path.join(here, 'results'), { recursive: true });
const stamp = started.toISOString().replace(/[:.]/g, '-');
let output;

if (matrix.length) {
  // The per-model table. Claude models run once per module (the user's limit), the others --repeat times.
  const table = [];
  for (const m of matrix) {
    const repeats = /^claude:/.test(m) ? 1 : REPEAT;
    const { rows, stopped } = await runSet(m, repeats);
    const s = summarize(rows);
    table.push({ model: m, repeats, stopped, ...s, rows });
  }
  console.log('\nPer-model reviewer matrix' + (label ? ` (${label})` : ''));
  console.log(`${pad('model', 44)}${pad('runs', 6)}${pad('caught', 8)}${pad('good failed', 13)}${pad('pass^k', 8)}${pad('flip', 6)}${pad('tokens', 9)}${pad('sec', 5)}`);
  for (const t of table) {
    if (t.stopped) { console.log(`${pad(t.model, 44)}${t.stopped}${t.reviews ? ` (${t.reviews} reviews finished before that; they are in the saved file)` : ''}`); continue; }
    const a = t.scores.all;
    console.log(`${pad(t.model, 44)}${pad(`${t.repeats}x`, 6)}${pad(pct(a.caught), 8)}${pad(pct(a.falseFail), 13)}${pad(t.repeats > 1 ? pct(t.repeated.all.passK) : '-', 8)}${pad(t.repeats > 1 ? pct(t.repeated.all.flip) : '-', 6)}${pad(t.tokens, 9)}${pad(t.avgSeconds ?? '-', 5)}${t.errors ? `  (${t.errors} errors)` : ''}`);
  }
  if (flag('--save-baseline')) console.log('Baseline NOT saved: a baseline comes from a clean run of the reviewer list, not a matrix.');
  output = { at: started.toISOString(), label, commit: git('rev-parse', '--short', 'HEAD'), repeat: REPEAT, matrix: table.map(({ rows, ...rest }) => rest), rows: table.flatMap((t) => t.rows.map((r) => ({ ...r, model: t.model }))) };
} else {
  const { rows, stopped } = await runSet(oneReviewer, REPEAT);
  const s = summarize(rows);
  output = { at: started.toISOString(), label, commit: git('rev-parse', '--short', 'HEAD'), repeat: REPEAT, reviewer: oneReviewer || 'list', stopped, ...s, rows };
  console.log(`\nTest set${label ? ` (${label})` : ''}${oneReviewer ? ` with ${oneReviewer}` : ''}: ${s.reviews} reviews, ${s.errors} errors, ${s.tokens} tokens${stopped ? `, STOPPED: ${stopped}` : ''}`);
  console.log(`Open subjects:    flaws caught ${pct(s.scores.open.caught)}, good checks wrongly failed ${pct(s.scores.open.falseFail)}`);
  console.log(`Held-out subject: flaws caught ${pct(s.scores.heldOut.caught)}, good checks wrongly failed ${pct(s.scores.heldOut.falseFail)}`);
  if (REPEAT > 1) {
    const r = s.repeated;
    console.log(`Repeated x${r.k} (open):     good pass^${r.k} ${pct(r.open.passK)}, flaws caught at least once ${pct(r.open.caughtAtK)} (first try ${pct(r.open.caughtAt1)}), verdict flips ${pct(r.open.flip)}`);
    console.log(`Repeated x${r.k} (held-out): good pass^${r.k} ${pct(r.heldOut.passK)}, flaws caught at least once ${pct(r.heldOut.caughtAtK)} (first try ${pct(r.heldOut.caughtAt1)}), verdict flips ${pct(r.heldOut.flip)}`);
  }
  console.log(`Structure checks failing on good modules: ${s.structureFailsOnGood.length ? `\n  ${s.structureFailsOnGood.join('\n  ')}` : 'none'}`);
  if (s.uncertain.length) console.log(`Uncertain (reviewers disagreed): ${s.uncertain.join(', ')}`);
  // Against the baseline: only numbers that got worse, and only when the same kind of run (list or one model).
  if (!oneReviewer && baseline && !stopped) {
    const worse = againstBaseline(s.scores, baseline);
    console.log(worse.length ? `WORSE than the baseline (${baseline.commit}, ${baseline.at.slice(0, 10)}):\n  ${worse.join('\n  ')}` : `No number is worse than the baseline (${baseline.commit}, ${baseline.at.slice(0, 10)}).`);
  }
  if (flag('--save-baseline')) {
    if (oneReviewer || stopped || s.errors) console.log('Baseline NOT saved: it must come from a clean run of the reviewer list.');
    else {
      await writeFile(baselineFile, JSON.stringify({ at: started.toISOString(), commit: output.commit, label, scores: s.scores, repeated: s.repeated }, null, 2));
      console.log(`Baseline saved: ${baselineFile}`);
    }
  }
}

const file = path.join(here, 'results', `${stamp}.json`);
await writeFile(file, JSON.stringify(output, null, 2));
console.log(`Saved: ${file}`);
