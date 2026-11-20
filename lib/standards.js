// A standard is a markdown file of checks that a job's output must meet (see standards/course.md).
// The repo holds the approved copy at standards/<name>.md. If data/standards/<name>.md exists it wins, so
// the user can edit a standard without touching the app. Each check is a heading
//
//   ### C12 · judged · Claims match the sources
//   - Pass: what passes
//   - Why: why it matters
//
// kind is `structure` (code can check it: lib/review.js structureChecks) or `judged` (the reviewer model decides).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_STANDARDS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'standards');
export const KINDS = ['structure', 'judged'];

const HEADING = /^###\s+(C\d+)\s+[··|-]\s+(structure|judged)\s+[··|-]\s+(.+?)\s*$/;

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const meta = {};
  if (!m) return meta;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  return meta;
}

// Text -> {name, version, meta, checks: [{id, kind, title, pass, why, group}]}. Throws Error on a broken
// standard (no checks, a repeated id, a check with no Pass line), so a bad edit is seen at once.
export function parseStandard(text, fallbackName = '') {
  text = String(text ?? '').replace(/^\uFEFF/, '');
  const meta = frontmatter(text);
  const checks = [];
  let group = '';
  let current = null;
  let field = null; // 'pass' | 'why': the line a continuation belongs to.
  for (const line of text.split(/\r?\n/)) {
    const h = HEADING.exec(line);
    if (h) {
      current = { id: h[1], kind: h[2], title: h[3], pass: '', why: '', group };
      checks.push(current);
      field = null;
      continue;
    }
    const section = /^##\s+(.+?)\s*$/.exec(line);
    if (section) { group = section[1]; current = null; field = null; continue; }
    if (/^#{1,3}\s/.test(line)) { current = null; field = null; continue; }
    if (!current) continue;
    const kv = /^-\s+(Pass|Why):\s*(.*)$/.exec(line);
    if (kv) { field = kv[1].toLowerCase(); current[field] = kv[2].trim(); continue; }
    if (field && line.trim() && /^\s+\S/.test(line)) current[field] += ` ${line.trim()}`;
    else if (!line.trim()) field = null;
  }
  if (!checks.length) throw new Error('The standard has no checks. A check is a "### C01 · structure · Title" heading.');
  const seen = new Set();
  for (const c of checks) {
    if (seen.has(c.id)) throw new Error(`The standard repeats check ${c.id}.`);
    seen.add(c.id);
    if (!c.pass) throw new Error(`Check ${c.id} has no "- Pass:" line.`);
  }
  return { name: meta.standard || fallbackName, version: Number(meta.version) || 1, meta, checks };
}

const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

// Loads standards/<name>.md, or data/standards/<name>.md when that exists. dataDir is the app's data
// folder; repoDir defaults to the repo's standards folder. Returns the parsed standard plus `source`.
export async function loadStandard(name, { dataDir = null, repoDir = REPO_STANDARDS } = {}) {
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('A standard name is lowercase letters, digits and dashes.');
  const places = [];
  if (dataDir) places.push(path.join(dataDir, 'standards', `${name}.md`));
  places.push(path.join(repoDir, `${name}.md`));
  for (const file of places) {
    const text = await readFile(file, 'utf8').catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
    if (text !== null) return { ...parseStandard(text, name), source: file };
  }
  throw new Error(`No standard called "${name}".`);
}

// The standard as the writer sees it while it works: every check with its pass rule. The review tests
// the finished work against these, so the writer follows them from the first file, not after the review.
export const standardBrief = (standard) => `The finished work is reviewed against the "${standard.name}" standard. Follow these rules while you write (file names and layout included), not afterwards:\n${standard.checks.map((c) => `- ${c.id} ${c.title}: ${c.pass}`).join('\n')}`;

export const checksOfKind =(standard, kind) => standard.checks.filter((c) => c.kind === kind);
