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

import { readFile, writeFile, rename, mkdir, rm, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { ToolError } from './tools.js';
import { JOB_STATES, DEFAULT_STATE, canMove } from './jobstate.js';
import { ANSWERS, answerLines } from './blockers.js';
import { urlsIn } from './access.js';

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
const SCORE_LINE = /^- (.+?) \[(pass|fail|blocked|skipped|uncertain)\](?: (\{.*\}))?$/;
// Two more sections sit before the scorecard: the output folders and the locked files.
//   ## Outputs        - Marketing | course
//   ## Locked         - Marketing/M01 - Intro.md
const OUT_HEAD = '## Outputs';
const LOCK_HEAD = '## Locked';
// And the source inventory: every link and file the job meets, its state, and how it was resolved.
//   ## Sources        - https://example.org/x | needs-login | public route tried, then the profile
const SRC_HEAD = '## Sources';
// unvisited: the address is in the request, and nobody has opened it yet (Canto probes it before the first work round).
const SRC_LINE = /^- (.+?) \| (open|needs-login|no-permission|bot-wall|unreadable|gone|unvisited)(?: \| (.*))?$/;
export const SOURCE_STATES = ['open', 'needs-login', 'no-permission', 'bot-wall', 'unreadable', 'gone', 'unvisited'];
const MAX_SOURCES = 500;
// The user's answer for a blocked source (lib/blockers.js) is kept at the end of its note: "... [answer: skip]".
const ANSWER_TAIL = / ?\[answer: (signed-in|dropped|skip)\]$/;
function sourceFromLine(url, state, text) {
  const m = ANSWER_TAIL.exec(text);
  return { url, state, note: m ? text.slice(0, m.index) : text, answer: m ? m[1] : '' };
}
const sourceLine = (x) => {
  const note = `${x.note ?? ''}${x.answer ? `${x.note ? ' ' : ''}[answer: ${x.answer}]` : ''}`;
  return `- ${x.url} | ${x.state}${note ? ` | ${note}` : ''}`;
};
const HEADS = [OUT_HEAD, LOCK_HEAD, SRC_HEAD, SCORE_HEAD, NOTES_HEAD];
function sectionLines(lines, head) {
  const at = lines.indexOf(head);
  if (at < 0) return null;
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) if (HEADS.includes(lines[i])) { end = i; break; }
  return lines.slice(at + 1, end);
}

function parseScorecard(lines) {
  if (!lines.length) return null;
  const card = { round: 0, tokens: 0, stall: 0, note: '', checks: [] };
  for (const line of lines) {
    const r = /^Round:\s*(\d+)/.exec(line);
    const t = /^Tokens:\s*(\d+)/.exec(line);
    const st = /^Stall:\s*(\d+)/.exec(line);
    const nt = /^Note:\s*(.*)$/.exec(line);
    const c = SCORE_LINE.exec(line);
    if (r) card.round = Number(r[1]);
    else if (t) card.tokens = Number(t[1]);
    else if (st) card.stall = Number(st[1]);
    else if (nt) card.note = nt[1];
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
  return `${SCORE_HEAD}\nRound: ${card.round}\nTokens: ${card.tokens}\nStall: ${card.stall ?? 0}\n${card.note ? `Note: ${card.note}\n` : ''}${rows.join('\n')}${rows.length ? '\n' : ''}\n`;
}

export function parseJob(text) {
  const lines = String(text).split(/\r?\n/);
  const title = (lines.find((l) => l.startsWith('# ')) ?? '# Job').slice(2).trim();
  const notesAt = lines.indexOf(NOTES_HEAD);
  const listEnd = HEADS.map((h) => lines.indexOf(h)).filter((n) => n >= 0).reduce((a, b) => Math.min(a, b), lines.length);
  const items = [];
  for (const line of lines.slice(0, listEnd)) {
    const m = ITEM.exec(line);
    if (m) items.push({ done: m[1] === 'x', text: m[2] });
  }
  const scoreLines = (sectionLines(lines, SCORE_HEAD) ?? []).map((l) => l.trim()).filter(Boolean);
  const outputs = (sectionLines(lines, OUT_HEAD) ?? []).map((l) => /^- (.+?) \| ([a-z0-9-]+)$/.exec(l.trim())).filter(Boolean).map((m) => ({ path: m[1], standard: m[2] }));
  const locked = (sectionLines(lines, LOCK_HEAD) ?? []).map((l) => /^- (.+)$/.exec(l.trim())?.[1]).filter(Boolean);
  const notes = notesAt < 0 ? '' : lines.slice(notesAt + 1).join('\n').trim();
  const state = lines.slice(0, listEnd).map((l) => /^State: (\w+)$/.exec(l)?.[1]).find((v) => JOB_STATES.includes(v)) ?? DEFAULT_STATE;
  const sources = (sectionLines(lines, SRC_HEAD) ?? []).map((l) => SRC_LINE.exec(l.trim())).filter(Boolean).map((m) => sourceFromLine(m[1], m[2], m[3] ?? ''));
  return { title, state, items, outputs, locked, sources, notes, scorecard: parseScorecard(scoreLines) };
}

export function formatJob({ title, state, items, outputs = [], locked = [], sources = [], notes, scorecard = null }) {
  return `# ${title}\n\n${state ? `State: ${state}\n\n` : ''}## Checklist\n${items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n')}${items.length ? '\n' : ''}\n${outputs.length ? `${OUT_HEAD}\n${outputs.map((o) => `- ${o.path} | ${o.standard}`).join('\n')}\n\n` : ''}${locked.length ? `${LOCK_HEAD}\n${locked.map((p) => `- ${p}`).join('\n')}\n\n` : ''}${sources.length ? `${SRC_HEAD}\n${sources.map(sourceLine).join('\n')}\n\n` : ''}${scorecard ? formatScorecard(scorecard) : ''}${NOTES_HEAD}\n${notes ? `${notes}\n` : ''}`;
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
  const job = { title: oneLine(title, MAX_TITLE_CHARS), ...(planning ? { state: 'planning', outputs: old.outputs, sources: old.sources } : {}), items: list.map((text) => ({ done: false, text })), notes: planning ? old.notes : '' };
  await write(dir, chatId, job);
  return job;
}

// Canto starts a job by itself when a request is big (lib/jobstate.js startsJob): a job file in the
// `planning` state, with the request's first line as its title and an empty checklist. True when it made
// one, false when the chat already has a job.
// Every address in the request goes into ## Sources as `unvisited`, so none is skipped without being seen.
export async function beginPlanning(dir, chatId, request) {
  if (await readJob(dir, chatId)) return false;
  const title = oneLine(String(request ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '', MAX_TITLE_CHARS) || 'Job';
  const sources = urlsIn(request, MAX_SOURCES).map((url) => ({ url, state: 'unvisited', note: '', answer: '' }));
  await write(dir, chatId, { title, state: 'planning', items: [], notes: '', sources });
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

// skipped: blocked by a source the user chose to skip. uncertain: one reviewer failed it, a second one did not
// (lib/review.js mergeSecondOpinion): shown on the scorecard, but it adds no fix item.
const STATUS = ['pass', 'fail', 'blocked', 'skipped', 'uncertain'];
export const tokensOf = (usage) => ['input', 'cacheRead', 'cacheWrite', 'output'].reduce((n, k) => n + (Number(usage?.[k]) || 0), 0);

// Records one review round: the next round number, every check's status with its gap and fix, and the
// tokens spent so far (what the job file already holds plus this review's usage). results: [{id, status,
// file, gap, fix}], in the order to show. Returns the new scorecard.
export async function recordReview(dir, chatId, { results, usage = null, note = '' }) {
  if (!Array.isArray(results)) throw new ToolError('"results" must be a list of check results.');
  const job = await need(dir, chatId);
  const checks = results.map((r) => {
    if (!r || !/^(?:[^[\]|]+\/)?C\d+$/.test(String(r.id)) || !STATUS.includes(r.status)) throw new ToolError('A check result needs an id like C01 (or Marketing/C01) and a status of pass, fail or blocked.');
    return { id: r.id, status: r.status, file: oneLine(r.file, 2000), gap: oneLine(r.gap, 600), fix: oneLine(r.fix, 600) };
  });
  // The stop rule counts rounds with no newly passed check (lib/jobloop.js nextStall).
  const before = new Set((job.scorecard?.checks ?? []).filter((c) => c.status === 'pass').map((c) => c.id));
  const newly = checks.filter((c) => c.status === 'pass' && !before.has(c.id)).length;
  job.scorecard = { round: (job.scorecard?.round ?? 0) + 1, tokens: (job.scorecard?.tokens ?? 0) + tokensOf(usage), stall: newly > 0 ? 0 : (job.scorecard?.stall ?? 0) + 1, note: oneLine(note, 300), checks };
  await write(dir, chatId, job);
  return { ...job.scorecard, newlyPassed: newly };
}

// Output folders (relative to the connected folder), each with the standard it is reviewed against.
const STANDARD = /^[a-z0-9][a-z0-9-]{0,40}$/;
export function cleanOutputPath(value) {
  if (typeof value !== 'string') throw new ToolError('"path" must be a folder name, relative to the connected folder.');
  const p = value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '') || '.';
  if (p.length > 200 || /^[a-zA-Z]:|^\/|:/.test(p) || p.split('/').some((seg) => seg === '..' || seg === '')) throw new ToolError('"path" must be a folder inside the connected folder: no "..", no full path.');
  return p;
}
export async function addOutput(dir, chatId, { path: p, standard = 'course' } = {}) {
  const outPath = cleanOutputPath(p);
  if (typeof standard !== 'string' || !STANDARD.test(standard)) throw new ToolError('"standard" is a name like course (lowercase letters, digits, dashes).');
  const job = await need(dir, chatId);
  const others = (job.outputs ?? []).filter((o) => o.path !== outPath);
  if (others.length >= 20) throw new ToolError('At most 20 output folders.');
  job.outputs = [...others, { path: outPath, standard }];
  await write(dir, chatId, job);
  return job;
}

// The locked files (lib/jobloop.js computeLocks), replaced as a whole after each review.
export async function setLocked(dir, chatId, paths) {
  const job = await need(dir, chatId);
  job.locked = [...new Set((paths ?? []).map((x) => oneLine(x, 400)).filter(Boolean))].slice(0, 2000);
  await write(dir, chatId, job);
  return job.locked;
}

// ---------------------------------------------------------------- the source inventory

// Adds a source or updates it (one line for each address). A state of "open" replaces a blocked one, and the note
// says how it was resolved. Returns the job, or null when the chat has no job (nothing is written then).
export async function upsertSource(dir, chatId, { url, state, note = '' }) {
  if (typeof url !== 'string' || !url.trim() || !SOURCE_STATES.includes(state)) throw new ToolError('A source needs an address and a state.');
  const job = await readJob(dir, chatId);
  if (!job) return null;
  const entry = { url: oneLine(url, 500), state, note: oneLine(note, 200).replace(/\|/g, '/').replace(ANSWER_TAIL, ''), answer: '' };
  const at = job.sources.findIndex((x) => x.url === entry.url);
  // A skip stays. A sign-in or a drop is only an answer while the source then reads: if it is still blocked,
  // the answer did not work, and the user is asked again.
  const prev = at >= 0 ? job.sources[at].answer : '';
  entry.answer = prev === 'skip' ? 'skip' : state === 'open' ? prev : '';
  if (at >= 0) job.sources[at] = entry;
  else if (job.sources.length < MAX_SOURCES) job.sources.push(entry);
  else return job;
  await write(dir, chatId, job);
  return job;
}

// Records the user's answer for a source (signed-in, dropped or skip). Throws ToolError for an unknown source.
export async function setAnswer(dir, chatId, url, answer) {
  if (!ANSWERS.includes(answer)) throw new ToolError(`"answer" must be one of: ${ANSWERS.join(', ')}.`);
  const job = await need(dir, chatId);
  const source = job.sources.find((x) => x.url === url);
  if (!source) throw new ToolError('That source is not in the job.');
  source.answer = answer;
  await write(dir, chatId, job);
  return job;
}

// Replaces the checks of the latest scorecard (the user skipped a source: its blocked checks become `skipped`).
export async function updateScorecardChecks(dir, chatId, checks) {
  const job = await need(dir, chatId);
  if (!job.scorecard) return null;
  job.scorecard.checks = checks.map((c) => ({ id: c.id, status: c.status, file: oneLine(c.file, 2000), gap: oneLine(c.gap, 600), fix: oneLine(c.fix, 600) }));
  await write(dir, chatId, job);
  return job.scorecard;
}

// The inventory as text for the reviewer: one line each, with the state and the note.
export const sourcesInventory = (sources) => (sources?.length ? sources.map(sourceLine).join('\n') : '');

// {open, blocked, list} for the summary: how many sources can be read and which cannot.
export function sourceCounts(sources) {
  const unvisited = (sources ?? []).filter((x) => x.state === 'unvisited');
  const blocked = (sources ?? []).filter((x) => x.state !== 'open' && x.state !== 'unvisited');
  return { total: sources?.length ?? 0, open: (sources ?? []).filter((x) => x.state === 'open').length, blocked, unvisited };
}

// {round, passed, total, tokens} for the strip, or null when no review has run.
export const scoreOf = (job) => (job?.scorecard ? { round: job.scorecard.round, passed: job.scorecard.checks.filter((c) => c.status === 'pass').length, total: job.scorecard.checks.length, tokens: job.scorecard.tokens } : null);

// Deleting a chat: its job file and its data/jobs/<chatId>/ folder.
export async function removeJob(dir, chatId) {
  const file = fileOf(dir, chatId);
  await rm(file, { force: true });
  await rm(costFile(dir, chatId), { force: true }); // A reused id must not inherit old spending.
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
  let head = `Job: ${job.title}\nState: ${job.state}.${job.outputs?.length ? `\nOutputs: ${job.outputs.map((o) => `${o.path} (${o.standard})`).join(', ')}.` : ''}\nDone ${done} of ${total}.${open.length ? `\nNext open items:\n${next.join('\n')}${open.length > SUMMARY_NEXT ? `\n(${open.length - SUMMARY_NEXT} more open)` : ''}` : total ? '\nEvery item is done.' : '\nNo items yet.'}`;
  const counts = sourceCounts(job.sources);
  if (counts.total) head += `\nSources: ${counts.open} of ${counts.total} readable.${counts.blocked.length ? ` Blocked: ${counts.blocked.slice(0, 5).map((x) => `${oneLine(x.url, 80)} (${x.state})`).join(', ')}${counts.blocked.length > 5 ? ` and ${counts.blocked.length - 5} more` : ''}.` : ''}`;
  if (counts.unvisited.length) head += `\nNot visited yet: ${counts.unvisited.slice(0, 5).map((x) => oneLine(x.url, 80)).join(', ')}${counts.unvisited.length > 5 ? ` and ${counts.unvisited.length - 5} more` : ''}. Open each one, or say why it cannot be opened.`;
  for (const line of answerLines(job.sources)) head += `\n${line}`;
  // The latest review: its round, how many checks passed, and each failed or blocked check.
  const score = scoreOf(job);
  const open_ = (job.scorecard?.checks ?? []).filter((c) => c.status === 'fail' || c.status === 'blocked');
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

export const JOB_ACTIONS = ['start', 'add', 'done', 'note', 'output', 'show'];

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
  if (a.action === 'output') {
    const job = await addOutput(dir, chatId, { path: a.path, standard: a.standard ?? 'course' });
    return `Output declared: ${job.outputs.map((o) => `${o.path} (${o.standard})`).join(', ')}.`;
  }
  if (a.action === 'note') {
    const job = await addNote(dir, chatId, a.text);
    return `Note saved. ${doneLine(job)}`;
  }
  return (await jobSummary(dir, chatId)) || 'This chat has no job yet.';
}

const doneLine = (job) => { const { done, total } = progressOf(job); return `Done ${done} of ${total}.`; };

// ---------------------------------------------------------------- the cost record

// What a job spent, one JSON line per model turn or review call, beside the job file: <chat id>.cost.jsonl
//   {"at": ms, "role": "writer"|"reviewer", "model": "codex:gpt-6.2-sol", "round": 2, "input": n, "cacheRead": n, "cacheWrite": n, "output": n}
// round: the review round the spending was part of (a review) or led up to (a writer turn).
const costFile = (dir, chatId) => path.join(dir, `${path.basename(fileOf(dir, chatId), '.md')}.cost.jsonl`);
export async function appendCost(dir, chatId, entry) {
  const line = { at: Date.now(), role: String(entry?.role ?? ''), model: String(entry?.model ?? ''), round: Number(entry?.round) || 0 };
  for (const k of ['input', 'cacheRead', 'cacheWrite', 'output']) line[k] = Number(entry?.[k]) || 0;
  if (!tokensOf(line)) return false;
  await mkdir(dir, { recursive: true });
  await appendFile(costFile(dir, chatId), `${JSON.stringify(line)}\n`, 'utf8');
  return true;
}
// Lines -> {total, byModel, byRole, byRound}: tokens in each. Damaged lines are skipped by readCost.
export function costSummary(lines) {
  const out = { total: 0, byModel: {}, byRole: {}, byRound: {} };
  for (const l of lines) {
    const t = tokensOf(l);
    out.total += t;
    out.byModel[l.model] = (out.byModel[l.model] ?? 0) + t;
    out.byRole[l.role] = (out.byRole[l.role] ?? 0) + t;
    out.byRound[l.round] = (out.byRound[l.round] ?? 0) + t;
  }
  return out;
}
// The raw lines, for the learned writer order (which writer worked in which round).
export async function readCostLines(dir, chatId) {
  const text = await readFile(costFile(dir, chatId), 'utf8').catch(() => '');
  const lines = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { lines.push(JSON.parse(l)); } catch { /* A damaged line is skipped. */ }
  }
  return lines;
}
export async function readCost(dir, chatId) {
  const text = await readFile(costFile(dir, chatId), 'utf8').catch(() => '');
  const lines = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { lines.push(JSON.parse(l)); } catch { /* A damaged line is skipped. */ }
  }
  return costSummary(lines);
}
// "1.2M tokens: codex:gpt-6.2-sol 900k (writer), ..." for the scorecard message.
export function costLine(summary) {
  if (!summary?.total) return '';
  const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
  const models = Object.entries(summary.byModel).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([m, t]) => `${m} ${k(t)}`).join(', ');
  return `Spent so far: ${k(summary.total)} tokens (${models}).`;
}
