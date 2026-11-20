// The review loop of a job, the parts that need no model and no server: which folders are the outputs,
// reviewing them, what the review decides, which files get locked, when to stop, and when the server may
// start the next round by itself. See lib/review.js (the checks) and lib/jobs.js (the job file).
//
//   working (checklist done) -> reviewing -> done | working (fixes added) | asking (blocked) | stopped

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { structureChecks, judgedReview, mergeModuleVerdicts, PER_MODULE, MODULE_FILE_CAP, STRUCTURE_IDS } from './review.js';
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
export function sourcesFromMessages(messages, { max = 40, exclude = () => false, agents = false } = {}) {
  const out = [];
  for (const m of [...(messages ?? [])].reverse()) {
    for (const p of [...(m.parts ?? [])].reverse()) {
      if (p.t !== 'tool' || (p.agent && !agents) || p.status !== 'ok' || String(p.result ?? '').length < 200) continue;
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
export const MODULE_PARALLEL = 3; // Module reviews that run at the same time.

// What a module call is told about its scope. Without it the reviewer saw one module beside a course map that
// links the others, and failed checks for "missing" modules (the 2026-11-21 mini test).
export const moduleScope = (file, all) => `This call judges only the module "${file}". The course map is there for context. The other modules (${all.filter((f) => f !== file).join(', ') || 'none'}) exist and are judged in their own calls: do not fail a check because they are not shown, and name only "${file}" in "file".`;

export async function reviewOutputs({ root, outputs, loadStandard, provider, model, sources = [], quoteSources = null, inventory, signal, onUsage, effort = 'high', judge = null }) {
  const usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const results = [];
  const failures = [];
  const filesByOutput = {};
  if (!outputs.length) return { results, failures: [{ output: '', error: 'No output folder was found. Declare one with the job tool (output), or write the course into a subfolder.' }], usage, filesByOutput };
  // judge: the server's reviewer list with its second opinion (judgeWithReviewers); else one provider.
  const call = async (args) => {
    const judged = judge
      ? await judge({ ...args, signal })
      : await judgedReview({ provider, model, effort, signal, onUsage: (u) => onUsage?.(u), ...args });
    // Per model ({"provider:model": {input, cacheRead, cacheWrite, output}}), for the job's cost record.
    for (const [m, u] of Object.entries(judged.models ?? {})) {
      const t = ((usage.models ??= {})[m] ??= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
      for (const k of Object.keys(t)) t[k] += Number(u?.[k]) || 0;
    }
    for (const k of ['calls', 'input', 'cacheRead', 'cacheWrite', 'output']) usage[k] += Number(judged.usage?.[k]) || 0;
    return judged;
  };
  for (const output of outputs) {
    try {
      const standard = await loadStandard(output.standard || 'course');
      const dir = path.join(root, output.path);
      const structure = await structureChecks(standard, dir, { sources: quoteSources ?? sources });
      const names = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.md'));
      filesByOutput[output.path] = names;
      const files = [];
      for (const name of names) files.push({ path: name, text: (await readFile(path.join(dir, name), 'utf8').catch(() => '')).replace(/^\uFEFF/, '') });
      const inv = inventory ?? inventoryText(sources);
      const todo = standard.checks.filter((c) => c.kind === 'judged' || !STRUCTURE_IDS.includes(c.id));
      const mods = files.filter((f) => /^M\d\d - /.test(f.path));
      const perModule = mods.length ? todo.filter((c) => PER_MODULE.includes(c.id)) : [];
      const courseWide = todo.filter((c) => !perModule.includes(c));
      // Course-wide checks: one call that sees every file (long files cut).
      const judgedAll = [];
      let error = '';
      if (courseWide.length) {
        const r = await call({ standard, checks: courseWide, inventory: inv, files, sources });
        if (r.ok) judgedAll.push(...r.checks); else error = r.error;
      }
      // Module checks: one call per module, the module whole and the course map beside it, a few at a time.
      if (perModule.length && !error) {
        const map = files.find((f) => f.path === '00 - Course Map.md');
        const verdicts = [];
        for (let i = 0; i < mods.length && !error; i += MODULE_PARALLEL) {
          const batch = await Promise.all(mods.slice(i, i + MODULE_PARALLEL).map(async (m) => ({
            file: m.path,
            r: await call({ standard, checks: perModule, inventory: `${inv}\n\n${moduleScope(m.path, mods.map((x) => x.path))}`, files: map ? [map, m] : [m], sources, fileCap: MODULE_FILE_CAP }),
          })));
          for (const b of batch) {
            if (!b.r.ok) { error = `${b.file}: ${b.r.error}`; break; }
            // Each call judges only its module; the course map is there for context.
            verdicts.push({ file: b.file, checks: b.r.checks });
          }
        }
        if (!error) judgedAll.push(...mergeModuleVerdicts(verdicts));
      }
      results.push(...prefixResults(output.path, structure));
      if (!error) results.push(...prefixResults(output.path, judgedAll));
      else failures.push({ output: output.path, error });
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
