// The review loop of a job, the parts that need no model and no server: which folders are the outputs,
// reviewing them, what the review decides, which files get locked, when to stop, and when the server may
// start the next round by itself. See lib/review.js (the checks) and lib/jobs.js (the job file).
//
//   working (checklist done) -> reviewing -> done | working (fixes added) | asking (blocked) | stopped

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { structureChecks, judgedReview } from './review.js';
import { isMcpReadTool } from './repeatguard.js';

export const STOP_ROUNDS = 3; // Rounds in a row with no newly passed check, then the job stops.
export const AUTO_DELAY_MS = 3000;
export const AUTO_CAP = 40; // Automatic turns for one job, as a safety limit.
export const AUTO_TEXT = 'Next round: carry on with the checklist.';

const SKIP_DIRS = new Set(['node_modules']);
const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '') || '.';
export const normalizePath = norm;

// ---------------------------------------------------------------- outputs

// The job's output folders, relative to the connected folder. Declared ones (job output) are used as they
// are. With none declared: every direct subfolder that holds .md files, or the folder itself if it holds
// .md files. detected says the list was worked out, not declared; the scorecard notes that.
export async function detectOutputs(root, declared = []) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const hasMd = async (dir) => (await readdir(dir).catch(() => [])).some((f) => f.endsWith('.md'));
  if (declared.length) {
    // Every subject is reviewed: the declared outputs PLUS every direct subfolder of a declared (main) output
    // folder that holds .md files, so a subject the model forgot to declare is not left out.
    const outputs = declared.map((o) => ({ path: norm(o.path), standard: o.standard || 'course' }));
    const have = new Set(outputs.map((o) => o.path));
    const expanded = [];
    for (const o of [...outputs]) {
      const subs = await readdir(path.join(root, o.path), { withFileTypes: true }).catch(() => []);
      for (const e of subs.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
        const sub = o.path === '.' ? e.name : `${o.path}/${e.name}`;
        if (have.has(sub) || !(await hasMd(path.join(root, sub)))) continue;
        have.add(sub);
        outputs.push({ path: sub, standard: o.standard });
        expanded.push(sub);
      }
    }
    return { outputs, detected: false, expanded };
  }
  const outputs = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    if (await hasMd(path.join(root, e.name))) outputs.push({ path: e.name, standard: 'course' });
  }
  if (!outputs.length && entries.some((e) => e.isFile() && e.name.endsWith('.md'))) outputs.push({ path: '.', standard: 'course' });
  return { outputs, detected: true };
}

// "Marketing" + "C05" -> "Marketing/C05". The folder itself ("." ) has no prefix.
export const prefixId = (outputPath, id) => (norm(outputPath) === '.' ? id : `${norm(outputPath)}/${id}`);
export const prefixResults = (outputPath, results) => results.map((r) => ({ ...r, id: prefixId(outputPath, r.id) }));
// "Marketing/C05" -> {output: "Marketing", id: "C05"}.
export function splitId(prefixed) {
  const at = String(prefixed).lastIndexOf('/');
  return at < 0 ? { output: '.', id: String(prefixed) } : { output: String(prefixed).slice(0, at), id: String(prefixed).slice(at + 1) };
}

// ---------------------------------------------------------------- sources for the reviewer (until Phase 6)

const SOURCE_TOOL = /(fetch|read|get|markdown|transcript|snapshot|extract)/i;

// What the job read, newest first: [{id, tool, text}]. A source is the result of read_file or of an MCP read
// tool. Failed calls, short results and what exclude() says (the output's own files) are left out.
export function sourcesFromMessages(messages, { max = 40, exclude = () => false } = {}) {
  const out = [];
  for (const m of [...(messages ?? [])].reverse()) {
    for (const p of [...(m.parts ?? [])].reverse()) {
      if (p.t !== 'tool' || p.agent || p.status !== 'ok' || String(p.result ?? '').length < 200) continue;
      const mcpRead = /^mcp__/.test(p.name) && isMcpReadTool(p.name) && SOURCE_TOOL.test(p.name);
      if (p.name !== 'read_file' && p.name !== 'read_images' && !mcpRead) continue;
      const id = String(p.args?.url ?? p.args?.path ?? p.name).slice(0, 200);
      if (exclude(id)) continue;
      out.push({ id, tool: p.name, text: String(p.result) });
      if (out.length >= max) return out;
    }
  }
  return out;
}

export const inventoryText = (sources) => (sources.length ? sources.map((s) => `- ${s.id} (${s.tool}, ${s.text.length} characters)`).join('\n') : '(nothing was read in this job yet)');

// ---------------------------------------------------------------- reviewing

// Runs the structure checks and the judged review for each output. Results come back with ids prefixed by
// the output ("Marketing/C05"). A reviewer that fails for an output is listed in failures, and its judged
// checks are not in results (a failed review is never a pass). Returns {results, failures, usage, files}.
export async function reviewOutputs({ root, outputs, loadStandard, provider, model, sources = [], inventory, signal, onUsage, effort = 'high', judge = null }) {
  const usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const results = [];
  const failures = [];
  const filesByOutput = {};
  if (!outputs.length) return { results, failures: [{ output: '', error: 'No output folder was found. Declare one with the job tool (output), or write the course into a subfolder.' }], usage, filesByOutput };
  for (const output of outputs) {
    try {
      const standard = await loadStandard(output.standard || 'course');
      const dir = path.join(root, output.path);
      const structure = await structureChecks(standard, dir);
      const names = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.md'));
      filesByOutput[output.path] = names;
      const files = [];
      for (const name of names) files.push({ path: name, text: (await readFile(path.join(dir, name), 'utf8').catch(() => '')).replace(/^\uFEFF/, '') });
      // judge: the server's reviewer list with its second opinion (judgeWithReviewers); else one provider.
      const judged = judge
        ? await judge({ standard, inventory: inventory ?? inventoryText(sources), files, sources, signal })
        : await judgedReview({
          provider, model, standard, inventory: inventory ?? inventoryText(sources), files, sources, effort, signal,
          onUsage: (u) => onUsage?.(u),
        });
      // Per model ({"provider:model": {input, cacheRead, cacheWrite, output}}), for the job's cost record.
      for (const [m, u] of Object.entries(judged.models ?? {})) {
        const t = ((usage.models ??= {})[m] ??= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
        for (const k of Object.keys(t)) t[k] += Number(u?.[k]) || 0;
      }
      for (const k of ['calls', 'input', 'cacheRead', 'cacheWrite', 'output']) usage[k] += Number(judged.usage?.[k]) || 0;
      results.push(...prefixResults(output.path, structure));
      if (judged.ok) results.push(...prefixResults(output.path, judged.checks));
      else failures.push({ output: output.path, error: judged.error });
    } catch (err) {
      if (signal?.aborted) throw err;
      failures.push({ output: output.path, error: String(err.message ?? err).slice(0, 200) });
    }
  }
  return { results, failures, usage, filesByOutput };
}

// ---------------------------------------------------------------- sources nobody has visited

// C13 (every readable source used) cannot pass while a source in the inventory is still `unvisited`: whatever the
// reviewer said, its C13 result for each output becomes a fail that names the sources.
export function failUnvisited(results, sources) {
  const open = (sources ?? []).filter((s) => s.state === 'unvisited');
  if (!open.length) return results;
  const list = open.slice(0, 6).map((s) => s.url).join(', ') + (open.length > 6 ? `, and ${open.length - 6} more` : '');
  return results.map((r) => (/(^|\/)C13$/.test(r.id)
    ? { ...r, status: 'fail', file: r.file || '', gap: `${open.length} source${open.length === 1 ? ' was' : 's were'} never visited: ${list}.`, fix: 'Open each source and record what it holds, or say why it cannot be opened.' }
    : r));
}

// ---------------------------------------------------------------- what a review decides

// Stop rule: how many rounds in a row had no newly passed check. prev: ids that passed last round (or null
// before the first review); now: ids that pass now. The first round with no pass at all counts as one.
export function nextStall(prev, now, prevStall = 0) {
  const before = new Set(prev ?? []);
  const newly = now.filter((id) => !before.has(id)).length;
  return { newly, stall: newly > 0 ? 0 : prevStall + 1 };
}
export const shouldStop = (stall) => stall >= STOP_ROUNDS;

const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
export const fixItem = (c) => `Fix ${c.id}${c.file ? ` (${clean(c.file).slice(0, 60)})` : ''}: ${clean(c.fix || c.gap)}`.slice(0, 300);

// The scorecard after a review -> the next state and the checklist items to add.
//   done      every check passes
//   stopped   something fails and the stall rule says stop
//   working   something fails: its fix lines become checklist items
//   asking    nothing fails but something is blocked: the user is asked (Phase 7)
export function decideAfterReview({ card, existing = [], capacity = 200 }) {
  const failed = card.checks.filter((c) => c.status === 'fail');
  const blocked = card.checks.filter((c) => c.status === 'blocked');
  if (!failed.length && !blocked.length) return { state: 'done', fixes: [] };
  if (!failed.length) return { state: 'asking', fixes: [] };
  if (shouldStop(card.stall ?? 0)) return { state: 'stopped', fixes: [] };
  const have = new Set(existing.map((t) => clean(t).toLowerCase()));
  const fixes = [];
  for (const c of failed) {
    const text = fixItem(c);
    if (!have.has(text.toLowerCase())) { fixes.push(text); have.add(text.toLowerCase()); }
  }
  const room = fixes.slice(0, Math.max(0, capacity));
  // Nothing to do and nothing open (the checklist is full): the job cannot move, so it stops.
  if (!room.length && !existing.length) return { state: 'stopped', fixes: [] };
  return { state: 'working', fixes: room };
}

// ---------------------------------------------------------------- locks

const splitFiles = (file) => String(file ?? '').split(/\s*\|\s*/).map((f) => f.trim()).filter(Boolean);

// A file is locked when every check that names it passed in the latest review: the files of each output
// that no failed or blocked check names. If a failed check in an output names no file (a gap about the
// whole output), nothing in that output is locked, so the fix is not blocked. Paths are relative to the
// connected folder, with "/" separators. filesByOutput: {outputPath: [file names at review time]}.
export function computeLocks(card, filesByOutput) {
  const locked = [];
  for (const [outputPath, names] of Object.entries(filesByOutput)) {
    const mine = card.checks.filter((c) => c.status !== 'pass' && splitId(c.id).output === norm(outputPath));
    if (mine.some((c) => !splitFiles(c.file).length)) continue;
    const named = new Set();
    for (const c of mine) for (const f of splitFiles(c.file)) named.add(norm(f).replace(new RegExp(`^${norm(outputPath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), ''));
    for (const name of names) if (!named.has(name)) locked.push(norm(outputPath) === '.' ? name : `${norm(outputPath)}/${name}`);
  }
  return locked;
}

// Is `requested` (a path the model gave, relative to the connected folder or absolute) a locked file?
export function isLocked(locked, root, requested) {
  if (!locked?.length || typeof requested !== 'string' || !requested) return false;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const target = fold(path.resolve(root, requested));
  return locked.some((rel) => fold(path.resolve(root, rel)) === target);
}

export const LOCK_REFUSAL = 'This file passed review; fix only what the gap report names.';

// ---------------------------------------------------------------- the runner

// May the server start the next round by itself? s: {state, itemsOpen, itemsTotal, busy, stopped,
// approvalPending, errorsInRow, idleTurns, autoTurns}. Returns {start, why, stop?}; stop means the job
// should be marked stopped (the safety cap).
export function autoGuard(s) {
  const no = (why, extra = {}) => ({ start: false, why, ...extra });
  if (s.busy) return no('the chat is busy');
  if (s.stopped) return no('the user pressed Stop');
  if (s.approvalPending) return no('a tool approval is waiting');
  if (s.blockerOpen) return no('a sign-in or file question is waiting for the user');
  if (!['working', 'approved'].includes(s.state)) return no(`the job is ${s.state}`);
  if ((s.errorsInRow ?? 0) >= 2) return no('the last two turns ended in an error');
  if ((s.autoTurns ?? 0) >= AUTO_CAP) return no(`${AUTO_CAP} automatic turns have run`, { stop: true });
  if ((s.idleTurns ?? 0) >= 2) return no('the last two turns did nothing');
  if (s.state === 'working' && !s.itemsTotal) return no('the checklist is empty');
  if (s.state === 'working' && !s.itemsOpen) return no('every item is ticked, so the review comes first');
  return { start: true, why: 'ok' };
}

// ---------------------------------------------------------------- the message after a review

export function scorecardMessage(card, decision, { note = '', failures = [] } = {}) {
  const passed = card.checks.filter((c) => c.status === 'pass').length;
  const open = card.checks.filter((c) => c.status !== 'pass');
  const unsure = card.checks.filter((c) => c.status === 'uncertain').length;
  const next = {
    done: unsure ? `No check failed for sure. ${unsure} ${unsure === 1 ? 'is' : 'are'} uncertain (two reviewers disagreed): please look at ${unsure === 1 ? 'it' : 'them'} yourself. The job is done.` : 'Every check passed. The job is done.',
    working: `${decision.fixes.length} fix${decision.fixes.length === 1 ? '' : 'es'} added to the checklist. Working on them next.`,
    asking: 'Only blocked checks are left. They need your answer.',
    stopped: `No new check passed for ${STOP_ROUNDS} rounds in a row, so the job stopped. This is the scorecard.`,
  }[decision.state] ?? '';
  const lines = [
    `Review round ${card.round}: ${passed} of ${card.checks.length} checks passed. Tokens spent so far: ${card.tokens}.`,
    ...(note ? [note] : []),
    ...failures.map((f) => `The reviewer could not judge ${f.output || 'the output'}: ${f.error}`),
    ...open.slice(0, 12).map((c) => `- ${c.id} [${c.status}]${c.file ? ` ${c.file}` : ''}: ${clean(c.gap).slice(0, 160)}`),
    ...(open.length > 12 ? [`- and ${open.length - 12} more`] : []),
    next,
  ];
  return lines.join('\n');
}
