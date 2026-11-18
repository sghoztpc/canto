// A job checklist for a chat: a small markdown file at <dir>/<chatId>.md that the model keeps with the
// `job` tool, so a big job (many files or sources) survives many turns and every "continue".
//
//   # Title
//
//   ## Checklist
//   - [ ] open item
//   - [x] finished item
//
//   ## Notes
//   what was learned or decided, newest last
//
// It is written by Canto into its own data folder, never into the user's folders, so the tool needs no
// connected folder and no approval. Files are UTF-8 with no BOM (node's writeFile adds none).

import { readFile, writeFile, rename, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { ToolError } from './tools.js';
import { JOB_STATES, DEFAULT_STATE, canMove } from './jobstate.js';

export const MAX_ITEMS = 200;
export const MAX_ITEM_CHARS = 300;
export const MAX_TITLE_CHARS = 120;
export const MAX_NOTE_CHARS = 2000;
export const SUMMARY_LIMIT = 4000;
export const SUMMARY_NEXT = 5;
export const SUMMARY_CHECKS = 10; // Failed or blocked checks shown in the summary.

const ID = /^[0-9a-f-]{36}$/;
const ITEM = /^- \[( |x)\] (.*)$/;
const NOTES_HEAD = '## Notes';

function fileOf(dir, chatId) {
  if (typeof chatId !== 'string' || !ID.test(chatId)) throw new ToolError('This chat has no valid id for a job.');
  return path.join(dir, `${chatId}.md`);
}

const oneLine = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function cleanItems(items) {
  if (!Array.isArray(items)) throw new ToolError('"items" must be a list of strings.');
  if (items.length > MAX_ITEMS) throw new ToolError(`At most ${MAX_ITEMS} items at a time.`);
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string') throw new ToolError('"items" must be a list of strings.');
    const text = oneLine(item, MAX_ITEM_CHARS);
    if (text) out.push(text);
  }
  return out;
}

// ---------------------------------------------------------------- the file

// The scorecard section sits between the checklist and the notes:
//   ## Scorecard
//   Round: 2
//   Tokens: 12345
//   - C01 [pass]
//   - C05 [fail] {"file":"M03 - X.md","gap":"...","fix":"..."}
const SCORE_HEAD = '## Scorecard';
const SCORE_LINE = /^- (C\d+) \[(pass|fail|blocked)\](?: (\{.*\}))?$/;

function parseScorecard(lines) {
  if (!lines.length) return null;
  const card = { round: 0, tokens: 0, checks: [] };
  for (const line of lines) {
    const r = /^Round:\s*(\d+)/.exec(line);
    const t = /^Tokens:\s*(\d+)/.exec(line);
    const c = SCORE_LINE.exec(line);
    if (r) card.round = Number(r[1]);
    else if (t) card.tokens = Number(t[1]);
    else if (c) {
      let extra = {};
      try { extra = c[3] ? JSON.parse(c[3]) : {}; } catch { /* A damaged line keeps its status. */ }
      card.checks.push({ id: c[1], status: c[2], file: String(extra.file ?? ''), gap: String(extra.gap ?? ''), fix: String(extra.fix ?? '') });
    }
  }
  return card;
}

function formatScorecard(card) {
  const rows = card.checks.map((c) => {
    const extra = c.status === 'pass' && !c.file && !c.gap && !c.fix ? '' : ` ${JSON.stringify({ file: c.file ?? '', gap: c.gap ?? '', fix: c.fix ?? '' })}`;
    return `- ${c.id} [${c.status}]${extra}`;
  });
  return `${SCORE_HEAD}\nRound: ${card.round}\nTokens: ${card.tokens}\n${rows.join('\n')}${rows.length ? '\n' : ''}\n`;
}

export function parseJob(text) {
  const lines = String(text).split(/\r?\n/);
  const title = (lines.find((l) => l.startsWith('# ')) ?? '# Job').slice(2).trim();
  const notesAt = lines.indexOf(NOTES_HEAD);
  const scoreAt = lines.indexOf(SCORE_HEAD);
  const listEnd = [notesAt, scoreAt].filter((n) => n >= 0).reduce((a, b) => Math.min(a, b), lines.length);
  const items = [];
  for (const line of lines.slice(0, listEnd)) {
    const m = ITEM.exec(line);
    if (m) items.push({ done: m[1] === 'x', text: m[2] });
  }
  const scoreLines = scoreAt < 0 ? [] : lines.slice(scoreAt + 1, notesAt > scoreAt ? notesAt : lines.length).map((l) => l.trim()).filter(Boolean);
  const notes = notesAt < 0 ? '' : lines.slice(notesAt + 1).join('\n').trim();
  const state = lines.slice(0, listEnd).map((l) => /^State: (\w+)$/.exec(l)?.[1]).find((v) => JOB_STATES.includes(v)) ?? DEFAULT_STATE;
  return { title, state, items, notes, scorecard: parseScorecard(scoreLines) };
}

export function formatJob({ title, state, items, notes, scorecard = null }) {
  return `# ${title}\n\n${state ? `State: ${state}\n\n` : ''}## Checklist\n${items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n')}${items.length ? '\n' : ''}\n${scorecard ? formatScorecard(scorecard) : ''}${NOTES_HEAD}\n${notes ? `${notes}\n` : ''}`;
}

async function write(dir, chatId, job) {
  const file = fileOf(dir, chatId);
  await mkdir(dir, { recursive: true });
  const temp = `${file}.tmp`;
  await writeFile(temp, formatJob(job), 'utf8');
  await rename(temp, file);
}

// The job as {title, items, notes}, or null when the chat has none.
export async function readJob(dir, chatId) {
  const file = fileOf(dir, chatId);
  const text = await readFile(file, 'utf8').catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
  return text === null ? null : parseJob(text);
}

const need = async (dir, chatId) => (await readJob(dir, chatId)) ?? (() => { throw new ToolError('This chat has no job yet. Start one first: job {"action": "start", "title": "...", "items": ["..."]}.'); })();

// ---------------------------------------------------------------- actions

// A job that is finished (every item ticked, or no items) may be replaced by a new one.
export async function startJob(dir, chatId, { title, items = [] } = {}) {
  if (typeof title !== 'string' || !oneLine(title, MAX_TITLE_CHARS)) throw new ToolError('"title" must be a non-empty string.');
  const list = cleanItems(items);
  const old = await readJob(dir, chatId);
  // In planning the model may (re)write the proposed checklist; the state stays `planning`.
  const planning = old?.state === 'planning';
  if (old && !planning && old.items.some((i) => !i.done)) throw new ToolError(`This chat already has an open job: "${old.title}". Use add, done, note or show on it.`);
  const job = { title: oneLine(title, MAX_TITLE_CHARS), ...(planning ? { state: 'planning' } : {}), items: list.map((text) => ({ done: false, text })), notes: planning ? old.notes : '' };
  await write(dir, chatId, job);
  return job;
}

// Canto starts a job by itself when a request is big (lib/jobstate.js startsJob): a job file in the
// `planning` state, with the request's first line as its title and an empty checklist. True when it made
// one, false when the chat already has a job.
export async function beginPlanning(dir, chatId, request) {
  if (await readJob(dir, chatId)) return false;
  const title = oneLine(String(request ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '', MAX_TITLE_CHARS) || 'Job';
  await write(dir, chatId, { title, state: 'planning', items: [], notes: '' });
  return true;
}

// Moves the job to another state if the rules allow it. Returns the job, or null when the chat has none.
export async function setJobState(dir, chatId, state) {
  const job = await readJob(dir, chatId);
  if (!job) return null;
  if (!JOB_STATES.includes(state)) throw new ToolError(`Unknown job state: ${String(state).slice(0, 20)}.`);
  if (!canMove(job.state, state)) throw new ToolError(`A job in the ${job.state} state cannot move to ${state}.`);
  if (job.state !== state) { job.state = state; await write(dir, chatId, job); }
  return job;
}

export async function addItems(dir, chatId, items) {
  const list = cleanItems(items);
  const job = await need(dir, chatId);
  if (job.items.length + list.length > MAX_ITEMS) throw new ToolError(`A job holds at most ${MAX_ITEMS} items.`);
  job.items.push(...list.map((text) => ({ done: false, text })));
  await write(dir, chatId, job);
  return job;
}

// item: a 1-based number, the exact text, or a text that only one open item contains.
export async function tickItem(dir, chatId, item) {
  if (typeof item !== 'string' && typeof item !== 'number') throw new ToolError('"item" must be the item text or its number.');
  const job = await need(dir, chatId);
  const key = String(item).trim();
  let at = /^\d+$/.test(key) ? Number(key) - 1 : -1;
  if (at < 0 || at >= job.items.length) {
    at = job.items.findIndex((i) => i.text.toLowerCase() === key.toLowerCase());
    if (at < 0) {
      const hits = job.items.map((i, n) => [i, n]).filter(([i]) => !i.done && key && i.text.toLowerCase().includes(key.toLowerCase()));
      if (hits.length === 1) at = hits[0][1];
      else throw new ToolError(hits.length ? `"${key.slice(0, 60)}" matches ${hits.length} open items. Use the exact text or the number.` : `No item matches "${key.slice(0, 60)}". Use job show to see the list.`);
    }
  }
  job.items[at].done = true;
  await write(dir, chatId, job);
  return { job, item: job.items[at] };
}

export async function addNote(dir, chatId, text) {
  if (typeof text !== 'string' || !text.trim()) throw new ToolError('"text" must be a non-empty string.');
  const job = await need(dir, chatId);
  const note = text.trim().slice(0, MAX_NOTE_CHARS).replace(/^## /gm, '- ');
  job.notes = [job.notes, note].filter(Boolean).join('\n\n');
  await write(dir, chatId, job);
  return job;
}

// ---------------------------------------------------------------- the scorecard

const STATUS = ['pass', 'fail', 'blocked'];
export const tokensOf = (usage) => ['input', 'cacheRead', 'cacheWrite', 'output'].reduce((n, k) => n + (Number(usage?.[k]) || 0), 0);

// Records one review round: the next round number, every check's status with its gap and fix, and the
// tokens spent so far (what the job file already holds plus this review's usage). results: [{id, status,
// file, gap, fix}], in the order to show. Returns the new scorecard.
export async function recordReview(dir, chatId, { results, usage = null }) {
  if (!Array.isArray(results)) throw new ToolError('"results" must be a list of check results.');
  const job = await need(dir, chatId);
  const checks = results.map((r) => {
    if (!r || !/^C\d+$/.test(String(r.id)) || !STATUS.includes(r.status)) throw new ToolError('A check result needs an id like C01 and a status of pass, fail or blocked.');
    return { id: r.id, status: r.status, file: oneLine(r.file, 200), gap: oneLine(r.gap, 600), fix: oneLine(r.fix, 600) };
  });
  job.scorecard = { round: (job.scorecard?.round ?? 0) + 1, tokens: (job.scorecard?.tokens ?? 0) + tokensOf(usage), checks };
  await write(dir, chatId, job);
  return job.scorecard;
}

// {round, passed, total, tokens} for the strip, or null when no review has run.
export const scoreOf = (job) => (job?.scorecard ? { round: job.scorecard.round, passed: job.scorecard.checks.filter((c) => c.status === 'pass').length, total: job.scorecard.checks.length, tokens: job.scorecard.tokens } : null);

// Deleting a chat: its job file and its data/jobs/<chatId>/ folder.
export async function removeJob(dir, chatId) {
  const file = fileOf(dir, chatId);
  await rm(file, { force: true });
  await rm(path.join(dir, chatId), { recursive: true, force: true });
}

// ---------------------------------------------------------------- what the model and the panel see

export const progressOf = (job) => ({ done: job.items.filter((i) => i.done).length, total: job.items.length });

// Counts, the next open items and the notes, at most 4,000 characters. When the notes do not fit, the
// oldest are cut. '' when the chat has no job.
export async function jobSummary(dir, chatId, { limit = SUMMARY_LIMIT } = {}) {
  const job = await readJob(dir, chatId);
  if (!job) return '';
  const { done, total } = progressOf(job);
  const open = job.items.map((i, n) => ({ ...i, n: n + 1 })).filter((i) => !i.done);
  const next = open.slice(0, SUMMARY_NEXT).map((i) => `- ${i.n}. ${i.text}`);
  let head = `Job: ${job.title}\nState: ${job.state}.\nDone ${done} of ${total}.${open.length ? `\nNext open items:\n${next.join('\n')}${open.length > SUMMARY_NEXT ? `\n(${open.length - SUMMARY_NEXT} more open)` : ''}` : total ? '\nEvery item is done.' : '\nNo items yet.'}`;
  // The latest review: its round, how many checks passed, and each failed or blocked check.
  const score = scoreOf(job);
  const open_ = (job.scorecard?.checks ?? []).filter((c) => c.status !== 'pass');
  const card = score
    ? `\nReview round ${score.round}: ${score.passed} of ${score.total} checks passed.${open_.length ? `\nFailed or blocked checks:\n${open_.slice(0, SUMMARY_CHECKS).map((c) => `- ${c.id} [${c.status}]${c.file ? ` ${c.file}` : ''}: ${oneLine(c.gap, 140)}${c.fix ? ` Fix: ${oneLine(c.fix, 100)}` : ''}`).join('\n')}${open_.length > SUMMARY_CHECKS ? `\n(${open_.length - SUMMARY_CHECKS} more)` : ''}` : ''}`
    : '';
  head += card;
  let notes = job.notes;
  const room = limit - head.length - '\nNotes:\n'.length;
  if (notes && room < 60) notes = '';
  else if (notes.length > room) notes = `[older notes cut]\n${notes.slice(notes.length - (room - '[older notes cut]\n'.length))}`;
  return `${head}${notes ? `\nNotes:\n${notes}` : ''}`.slice(0, limit);
}

// ---------------------------------------------------------------- the tool

export const JOB_ACTIONS = ['start', 'add', 'done', 'note', 'show'];

// Runs one `job` call and returns the text the model sees. Throws ToolError for bad arguments.
export async function runJobTool(dir, chatId, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (!JOB_ACTIONS.includes(a.action)) throw new ToolError(`"action" must be one of: ${JOB_ACTIONS.join(', ')}.`);
  if (a.action === 'start') {
    const job = await startJob(dir, chatId, { title: a.title, items: a.items ?? [] });
    return `Job started: "${job.title}" with ${job.items.length} items.`;
  }
  if (a.action === 'add') {
    const before = (await readJob(dir, chatId))?.items.length ?? 0;
    const job = await addItems(dir, chatId, a.items);
    return `Added ${job.items.length - before} items. ${doneLine(job)}`;
  }
  if (a.action === 'done') {
    const { job, item } = await tickItem(dir, chatId, a.item);
    return `Ticked: ${item.text}. ${doneLine(job)}`;
  }
  if (a.action === 'note') {
    const job = await addNote(dir, chatId, a.text);
    return `Note saved. ${doneLine(job)}`;
  }
  return (await jobSummary(dir, chatId)) || 'This chat has no job yet.';
}

const doneLine = (job) => { const { done, total } = progressOf(job); return `Done ${done} of ${total}.`; };
