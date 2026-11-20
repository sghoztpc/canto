// Runs the test set against the running Canto (http://127.0.0.1:4517): every subject's good, flawed and thin
// module goes through Canto's own review (code structure checks + the reviewer list with its second opinion).
// Usage: node eval/run.mjs [--label "after quote checks"]
// Writes eval/results/<time>.json and prints the scores. The held-out subject is scored but must not be
// used to tune prompts or standards: if its score falls while the open ones rise, that is overfitting.
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { variants, score, FLAW_IDS } from './flaws.js';
import { structureChecks } from '../lib/review.js';
import { loadStandard } from '../lib/standards.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.CANTO_URL ?? 'http://127.0.0.1:4517';
const label = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? String(process.argv[i + 1] ?? '') : ''; })();
const MODULE_CHECKS = ['C04', 'C05', 'C11']; // The structure checks that a single module can pass on its own.

const { subjects } = JSON.parse(await readFile(path.join(here, 'subjects.json'), 'utf8'));
const standard = await loadStandard('course');

// The fixture is an excerpt of a real module, so the reviewer is told which lessons it holds. (The overview box
// still names the module's other lessons.) This describes the material; it does not hint at any verdict.
const scopeNote = (lessons) => `This module is an excerpt made for a test: it holds only Lessons ${lessons.join(' and ')}, plus the module's closing sections (answers, glossary). Judge only those lessons. Lessons that the overview names but that are not in the file are out of scope: do not fail a check because they are missing. No source files are given, so judge the checks from the module itself.`;

async function judge(text, name, lessons) {
  const res = await fetch(`${BASE}/api/eval/review`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ files: [{ path: name, text }], checks: FLAW_IDS, inventory: scopeNote(lessons) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) throw new Error(body.error || `HTTP ${res.status}`);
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

async function runSubject(s) {
  const good = await readFile(path.join(here, 'fixtures', s.id, 'good.md'), 'utf8');
  const rows = [];
  for (const [variant, v] of Object.entries(variants(good))) {
    const name = `M01 - ${s.id}.md`;
    const t0 = Date.now();
    try {
      const j = await judge(v.text, name, s.lessons);
      rows.push({
        subject: s.id, heldOut: !!s.heldOut, variant, expect: v.expect, seconds: Math.round((Date.now() - t0) / 1000),
        reviewer: j.reviewer ? `${j.reviewer.provider}:${j.reviewer.model}` : '', second: j.second ? `${j.second.provider}:${j.second.model}` : (j.noSecond ?? ''),
        tokens: ['input', 'cacheRead', 'output'].reduce((n, k) => n + (Number(j.usage?.[k]) || 0), 0),
        checks: j.checks.map((c) => ({ id: c.id, status: c.status, gap: c.gap })),
        structure: (await structure(v.text, name)).map((c) => ({ id: c.id, status: c.status, gap: c.gap })),
      });
      console.log(`${s.id} ${variant}: ${j.checks.map((c) => `${c.id}=${c.status}`).join(' ')} (${rows.at(-1).seconds}s)`);
    } catch (err) {
      rows.push({ subject: s.id, heldOut: !!s.heldOut, variant, expect: v.expect, error: String(err.message ?? err), checks: [], structure: [] });
      console.log(`${s.id} ${variant}: ERROR ${err.message}`);
    }
  }
  return rows;
}

const started = new Date();
const rows = (await Promise.all(subjects.map(runSubject))).flat();
const judged = score(rows.filter((r) => !r.error));
// Structure: every module check should pass on the good modules (all variants keep the headings).
const structFails = rows.filter((r) => r.variant === 'good').flatMap((r) => r.structure.filter((c) => c.status === 'fail').map((c) => `${r.subject} ${c.id}: ${c.gap}`));
const uncertain = rows.flatMap((r) => r.checks.filter((c) => c.status === 'uncertain').map((c) => `${r.subject}/${r.variant} ${c.id}`));
const result = { at: started.toISOString(), label, scores: judged, structureFailsOnGood: structFails, uncertain, errors: rows.filter((r) => r.error).length, tokens: rows.reduce((n, r) => n + (r.tokens ?? 0), 0), rows };
await mkdir(path.join(here, 'results'), { recursive: true });
const file = path.join(here, 'results', `${started.toISOString().replace(/[:.]/g, '-')}.json`);
await writeFile(file, JSON.stringify(result, null, 2));

const pct = (v) => (v === null ? 'n/a' : `${v}%`);
console.log(`\nTest set${label ? ` (${label})` : ''}: ${rows.length} reviews, ${result.errors} errors, ${result.tokens} tokens`);
console.log(`Open subjects:   flaws caught ${pct(judged.open.caught)}, good checks wrongly failed ${pct(judged.open.falseFail)}`);
console.log(`Held-out subject: flaws caught ${pct(judged.heldOut.caught)}, good checks wrongly failed ${pct(judged.heldOut.falseFail)}`);
console.log(`Structure checks failing on good modules: ${structFails.length ? `\n  ${structFails.join('\n  ')}` : 'none'}`);
if (uncertain.length) console.log(`Uncertain (reviewers disagreed): ${uncertain.join(', ')}`);
console.log(`Saved: ${file}`);
