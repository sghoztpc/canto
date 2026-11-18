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

export const MAX_ITEMS = 200;
export const MAX_ITEM_CHARS = 300;
export const MAX_TITLE_CHARS = 120;
export const MAX_NOTE_CHARS = 2000;
export const SUMMARY_LIMIT = 4000;
export const SUMMARY_NEXT = 5;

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

export function parseJob(text) {
  const lines = String(text).split(/\r?\n/);
  const title = (lines.find((l) => l.startsWith('# ')) ?? '# Job').slice(2).trim();
  const notesAt = lines.indexOf(NOTES_HEAD);
  const items = [];
  for (const line of notesAt < 0 ? lines : lines.slice(0, notesAt)) {
    const m = ITEM.exec(line);
    if (m) items.push({ done: m[1] === 'x', text: m[2] });
  }
  const notes = notesAt < 0 ? '' : lines.slice(notesAt + 1).join('\n').trim();
  return { title, items, notes };
}

export function formatJob({ title, items, notes }) {
  return `# ${title}\n\n## Checklist\n${items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n')}${items.length ? '\n' : ''}\n${NOTES_HEAD}\n${notes ? `${notes}\n` : ''}`;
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
  if (old && old.items.some((i) => !i.done)) throw new ToolError(`This chat already has an open job: "${old.title}". Use add, done, note or show on it.`);
  const job = { title: oneLine(title, MAX_TITLE_CHARS), items: list.map((text) => ({ done: false, text })), notes: '' };
  await write(dir, chatId, job);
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
  const head = `Job: ${job.title}\nDone ${done} of ${total}.${open.length ? `\nNext open items:\n${next.join('\n')}${open.length > SUMMARY_NEXT ? `\n(${open.length - SUMMARY_NEXT} more open)` : ''}` : total ? '\nEvery item is done.' : '\nNo items yet.'}`;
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
