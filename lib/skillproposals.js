// Skill proposals (self-learning phase 4). The background review (lib/learnreview.js) may suggest a
// new learned skill or a change to one. Nothing is ever saved directly:
//   - a suggestion waits in data/learning/pending/<id>.json (kind "skill") with a "skill-proposed"
//     journey line, until the user picks Save, Edit (then Save) or Reject;
//   - Save goes through saveLearnedSkill (lib/learnskill.js), records who made the skill in
//     data/learning/usage.json, and writes a "skill" journey line whose Undo puts the old SKILL.md
//     back, or removes a new skill;
//   - Reject remembers the name and a hash of the why (rejected-skills.json), so the same idea is
//     not suggested again.
// Only skills inside ~/.claude/skills/learned/ are ever read for patching or written: hand-written
// and plugin skills are never touched. A symlink or junction that leads out of learned/ is refused.
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdir, readdir, readFile, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { formatSkillMarkdown, MAX_BODY_LEN, MAX_DESCRIPTION_LEN, sanitizeSkillName, saveLearnedSkill } from './learnskill.js';
import { scanSkillText } from './learnscan.js';
import { isLearnId, MemoryError, readJourney, serialize, undoJourney, undoneSet } from './learnstore.js';
import { parseSkill } from './skills.js';
import { undoCurator } from './curator.js';

export const MAX_SKILL_ITEMS = 2; // Suggestions per review.
export const MAX_PENDING_SKILLS = 10;
export const MAX_SKILL_WHY = 200;
const MAX_REJECTED = 200;
const MAX_SKILL_READ = 120_000;
const MAX_PENDING_READ = 200_000;
const JOURNEY = 'journey.jsonl';
const PENDING_DIR = 'pending';
const REJECTED_FILE = 'rejected-skills.json';
const USAGE_FILE = 'usage.json';
const SKILL_KEYS = new Set(['action', 'target', 'name', 'description', 'body', 'why']);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
// C0 and C1 controls (a tab and line breaks are fine in a body), and the line and paragraph separators.
const BODY_BAD = new RegExp(`[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f${String.fromCharCode(0x2028, 0x2029)}]`);
const LINE_BAD = new RegExp(`[\u0000-\u001f\u007f-\u009f${String.fromCharCode(0x2028, 0x2029)}]`);

export const learnedRoot = (claudeHome) => path.join(claudeHome, 'skills', 'learned');
export const isSkillSlug = (v) => typeof v === 'string' && SLUG_RE.test(v) && sanitizeSkillName(v) === v;
export const whyHash = (why) => createHash('sha256').update(String(why ?? '').toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

// ---------------------------------------------------------------- the path guard

const refused = (what) => new MemoryError(`Refused: ${what} is not a plain skill folder inside ~/.claude/skills/learned/. Canto only changes skills it learned.`);

// learned/<slug>/SKILL.md, checked: the name is a plain slug, the folder is a real folder (not a
// symlink or junction) whose real path sits directly inside learned/, and SKILL.md is a plain file.
// Returns { root, dir, file, exists }. mustExist: a missing skill is an error.
export async function learnedSkillFile(claudeHome, slug, { mustExist = false } = {}) {
  if (!isSkillSlug(slug)) throw refused(`"${String(slug).slice(0, 60)}"`);
  const root = learnedRoot(claudeHome);
  const missing = () => {
    if (mustExist) throw new MemoryError(`There is no learned skill called "${slug}".`);
    return { root, dir: path.join(root, slug), file: path.join(root, slug, 'SKILL.md'), exists: false };
  };
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat) return missing();
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw refused('the learned folder');
  const realRoot = await realpath(root);
  const dir = path.join(realRoot, slug);
  const dirStat = await lstat(dir).catch(() => null);
  if (!dirStat) return missing();
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw refused(`"${slug}"`);
  const realDir = await realpath(dir);
  if (path.dirname(realDir).toLowerCase() !== realRoot.toLowerCase()) throw refused(`"${slug}"`);
  const file = path.join(realDir, 'SKILL.md');
  const fileStat = await lstat(file).catch(() => null);
  if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) throw refused(`"${slug}/SKILL.md"`);
  if (!fileStat) return mustExist ? missing() : { root: realRoot, dir: realDir, file, exists: false };
  return { root: realRoot, dir: realDir, file, exists: true };
}

async function readSkillMd(file) {
  const raw = await readFile(file, 'utf8');
  if (raw.length > MAX_SKILL_READ) throw new MemoryError('That skill file is too large to change here.');
  return raw;
}

// The learned skills as the reviewer sees them: [{ name, description, body }], by name.
export async function listLearnedSkills(claudeHome, { limit = 40 } = {}) {
  let entries;
  try {
    entries = await readdir(learnedRoot(claudeHome), { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= limit) break;
    if (!e.isDirectory() || !isSkillSlug(e.name)) continue;
    try {
      const at = await learnedSkillFile(claudeHome, e.name, { mustExist: true });
      const parsed = parseSkill(await readSkillMd(at.file));
      out.push({ name: e.name, description: parsed.description, body: parsed.body });
    } catch { /* Skipped: not a plain learned skill. */ }
  }
  return out;
}

// ---------------------------------------------------------------- checking a suggestion

function cleanField(v, what, max, { lines = false } = {}) {
  if (typeof v !== 'string') throw new Error(`${what} must be text`);
  const t = v.replace(/\r\n/g, '\n').trim();
  if (!t) throw new Error(`${what} is empty`);
  if (t.length > max) throw new Error(`${what} is longer than ${max} characters`);
  if ((lines ? BODY_BAD : LINE_BAD).test(t)) throw new Error(`${what} has a ${lines ? 'control' : 'line break or control'} character`);
  return t;
}

// One "skills" item from the model's JSON, checked for shape. Throws Error. Returns
// { action, name, description, body, why } where name is the skill's folder name (for a patch, the target).
export function checkSkillItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('is not an object');
  if (Object.keys(raw).some((k) => !SKILL_KEYS.has(k))) throw new Error('has unexpected keys');
  if (raw.action !== 'patch' && raw.action !== 'new') throw new Error('"action" must be patch or new');
  let name;
  if (raw.action === 'patch') {
    if (!isSkillSlug(raw.target)) throw new Error('"target" must be the name of a learned skill');
    if (raw.name !== undefined && raw.name !== null && sanitizeSkillName(String(raw.name)) !== raw.target) throw new Error('a patch cannot rename the skill');
    name = raw.target;
  } else {
    if (raw.target !== undefined && raw.target !== null && raw.target !== '') throw new Error('"new" takes no "target"');
    name = sanitizeSkillName(cleanField(raw.name, '"name"', 60));
    if (!name) throw new Error('"name" has no letters or numbers');
  }
  return {
    action: raw.action,
    name,
    description: cleanField(raw.description, '"description"', MAX_DESCRIPTION_LEN),
    body: cleanField(raw.body, '"body"', MAX_BODY_LEN, { lines: true }),
    why: cleanField(raw.why, '"why"', MAX_SKILL_WHY),
  };
}

// Every field through the secret and injection scan. Returns null when safe, else the reason.
export function scanSkillItem(item) {
  for (const [field, max] of [['name', 60], ['description', MAX_DESCRIPTION_LEN], ['body', MAX_BODY_LEN], ['why', MAX_SKILL_WHY]]) {
    const scan = scanSkillText(item[field], max);
    if (!scan.ok) return `${field}: ${scan.reason}`;
  }
  return null;
}

// ---------------------------------------------------------------- files

async function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

async function readJsonFile(file, fallback, max = 512 * 1024) {
  try {
    const raw = await readFile(file, 'utf8');
    const v = raw.length <= max ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
  } catch (err) {
    if (err.code === 'ENOENT' || err instanceof SyntaxError) return fallback;
    throw err;
  }
}

const appendJourney = (dir, entry) => appendFile(path.join(dir, JOURNEY), `${JSON.stringify(entry)}\n`, 'utf8');
const voidJourney = (dir, id) => appendJourney(dir, { id: randomUUID(), at: new Date().toISOString(), kind: 'void', voidOf: id })
  .catch((e) => console.error('Skill journey: could not cancel a line:', e.code ?? e.message));

const pendingFile = (dir, id) => path.join(dir, PENDING_DIR, `${id}.json`);

async function readProposal(dir, id) {
  let raw;
  try {
    raw = await readFile(pendingFile(dir, id), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new MemoryError('That skill suggestion is gone (it was already saved or rejected).');
    throw err;
  }
  let item = null;
  try { item = raw.length <= MAX_PENDING_READ ? JSON.parse(raw) : null; } catch { /* below */ }
  if (!item || item.kind !== 'skill' || item.id !== id || !isSkillSlug(item.name) || (item.action !== 'patch' && item.action !== 'new')) {
    throw new MemoryError('That skill suggestion file is damaged. Reject it.', { damaged: true });
  }
  return item;
}

async function allProposals(dir) {
  let names;
  try {
    names = await readdir(path.join(dir, PENDING_DIR));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const name of names) {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    if (!isLearnId(id)) continue;
    const item = await readProposal(dir, id).catch(() => null);
    if (item) out.push(item);
  }
  return out;
}

async function readRejected(dir) {
  const v = await readJsonFile(path.join(dir, REJECTED_FILE), { v: 1, items: [] });
  return Array.isArray(v.items) ? v.items.filter((r) => r && typeof r === 'object') : [];
}

// The names the user rejected, oldest first, for the reviewer's "do not suggest again" line.
export const readRejectedNames = async (dir) => [...new Set((await readRejected(dir)).map((r) => r.name).filter(isSkillSlug))];

export const wasRejected = (rejected, item) => rejected.some((r) => r.name === item.name
  && (r.whyHash === whyHash(item.why) || (item.action === 'new' && r.action === 'new')));

// ---------------------------------------------------------------- proposing

// Turns checked suggestions into pending proposals. Each one is checked again here (scan, the path
// guard, the target exists for a patch and not for a new skill, not rejected before, not waiting
// already), and refused ones are counted, not thrown. Returns { proposed: [{ id, name, action, why }], refused, notes }.
export function proposeSkills(dir, items, { claudeHome, chatId = null, model = null, patchable = null } = {}) {
  return serialize(dir, async () => {
    const proposed = [];
    const notes = [];
    let refusedCount = 0;
    const rejected = await readRejected(dir);
    const waiting = await allProposals(dir);
    for (const item of items.slice(0, MAX_SKILL_ITEMS)) {
      try {
        const unsafe = scanSkillItem(item);
        if (unsafe) throw new MemoryError(`Refused (${unsafe}).`);
        if (wasRejected(rejected, item)) throw new MemoryError(`"${item.name}" was rejected before.`);
        if (waiting.some((w) => w.name === item.name)) throw new MemoryError(`A suggestion for "${item.name}" already waits.`);
        if (waiting.length >= MAX_PENDING_SKILLS) throw new MemoryError(`${MAX_PENDING_SKILLS} skill suggestions already wait.`);
        const at = await learnedSkillFile(claudeHome, item.name, { mustExist: item.action === 'patch' });
        if (item.action === 'patch' && patchable && !patchable.has(item.name)) throw new MemoryError(`"${item.name}" was not shown in full, so it cannot be patched.`);
        if (item.action === 'new' && at.exists) throw new MemoryError(`"${item.name}" already exists; a change must be a patch.`);
        const before = item.action === 'patch' ? await readSkillMd(at.file) : null;
        const after = formatSkillMarkdown(item);
        if (before !== null && before.replace(/\r\n/g, '\n') === after) throw new MemoryError(`The patch for "${item.name}" changes nothing.`);
        const proposal = {
          id: randomUUID(), at: new Date().toISOString(), kind: 'skill', action: item.action, name: item.name,
          description: item.description, body: item.body, why: item.why, whyHash: whyHash(item.why), before, chatId, model,
        };
        await mkdir(path.join(dir, PENDING_DIR), { recursive: true });
        await writeAtomic(pendingFile(dir, proposal.id), JSON.stringify(proposal));
        await appendJourney(dir, { id: randomUUID(), at: proposal.at, kind: 'skill-proposed', target: item.name, action: item.action, proposal: proposal.id, why: item.why, chatId, model })
          .catch((e) => console.error('Skill journey line not written:', e.code ?? e.message));
        waiting.push(proposal);
        proposed.push({ id: proposal.id, name: item.name, action: item.action, why: item.why });
      } catch (err) {
        if (!(err instanceof MemoryError) && !/^Skill |^Invalid/.test(String(err?.message))) throw err;
        refusedCount++;
        notes.push(String(err.message).slice(0, 200));
      }
    }
    return { proposed, refused: refusedCount, notes };
  });
}

// ---------------------------------------------------------------- a line diff for patches

// Longest-common-subsequence diff by line. Returns [{ t: ' ' | '+' | '-', text }], or null when the
// files are too long to compare here (the page then shows both in full).
export function lineDiff(before, after, maxLines = 1500) {
  const a = String(before ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = String(after ?? '').replace(/\r\n/g, '\n').split('\n');
  if (a.length > maxLines || b.length > maxLines) return null;
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: ' ', text: a[i] }); i++; j++; } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ t: '-', text: a[i++] });
    else out.push({ t: '+', text: b[j++] });
  }
  while (i < n) out.push({ t: '-', text: a[i++] });
  while (j < m) out.push({ t: '+', text: b[j++] });
  return out;
}

// What the page shows, newest first: the full SKILL.md, and for a patch the diff against the skill
// as it was when the suggestion was made.
export async function listSkillProposals(dir) {
  const out = [];
  for (const p of await allProposals(dir)) {
    let after;
    try { after = formatSkillMarkdown(p); } catch { continue; }
    out.push({
      id: p.id, at: String(p.at ?? '').slice(0, 40), action: p.action, name: p.name, description: String(p.description).slice(0, MAX_DESCRIPTION_LEN),
      body: String(p.body).slice(0, MAX_BODY_LEN), why: String(p.why ?? '').slice(0, MAX_SKILL_WHY), model: typeof p.model === 'string' ? p.model.slice(0, 100) : null,
      chatId: typeof p.chatId === 'string' ? p.chatId.slice(0, 100) : null, skillMd: after,
      diff: p.action === 'patch' && typeof p.before === 'string' ? lineDiff(p.before, after) : null,
      before: p.action === 'patch' && typeof p.before === 'string' ? p.before.slice(0, MAX_SKILL_READ) : null,
    });
  }
  return out.sort((x, y) => y.at.localeCompare(x.at));
}

// ---------------------------------------------------------------- usage.json

async function updateUsage(dir, slug, fn) {
  const file = path.join(dir, USAGE_FILE);
  const usage = await readJsonFile(file, { v: 1, skills: {} });
  const skills = usage.skills && typeof usage.skills === 'object' && !Array.isArray(usage.skills) ? usage.skills : {};
  const next = fn(Object.hasOwn(skills, slug) ? skills[slug] : null);
  const all = Object.assign(Object.create(null), skills);
  if (next) all[slug] = next;
  else delete all[slug];
  await mkdir(dir, { recursive: true });
  await writeAtomic(file, JSON.stringify({ ...usage, v: 1, skills: all }, null, 1));
}

export async function readUsage(dir) {
  const usage = await readJsonFile(path.join(dir, USAGE_FILE), { v: 1, skills: {} });
  return usage.skills && typeof usage.skills === 'object' ? usage.skills : {};
}

// ---------------------------------------------------------------- save, reject, undo

// Saves a waiting suggestion. edits: { name (new skills only), description, body } from the Edit
// box; everything is checked again. A patch is refused when the skill changed since the suggestion,
// so the user always saves what the diff showed. Returns { slug, path, journeyId }.
export function saveProposal(dir, id, { claudeHome, edits = {} } = {}) {
  if (!isLearnId(id)) return Promise.reject(new MemoryError('That is not a skill suggestion.'));
  return serialize(dir, async () => {
    const p = await readProposal(dir, id);
    let item;
    try {
      item = checkSkillItem({
        action: p.action, why: p.why,
        ...(p.action === 'patch' ? { target: p.name } : { name: typeof edits.name === 'string' ? edits.name : p.name }),
        description: typeof edits.description === 'string' ? edits.description : p.description,
        body: typeof edits.body === 'string' ? edits.body : p.body,
      });
    } catch (err) {
      throw new MemoryError(`Not saved: ${err.message}.`);
    }
    const unsafe = scanSkillItem(item);
    if (unsafe) throw new MemoryError(`Not saved: refused (${unsafe}).`);
    const at = await learnedSkillFile(claudeHome, item.name, { mustExist: item.action === 'patch' });
    let before = null;
    if (item.action === 'patch') {
      before = await readSkillMd(at.file);
      if (typeof p.before === 'string' && before.replace(/\r\n/g, '\n') !== p.before.replace(/\r\n/g, '\n')) {
        throw new MemoryError(`Not saved: "${item.name}" changed since this was suggested. Reject it; a new suggestion can follow.`, { conflict: true });
      }
    } else if (at.exists) {
      throw new MemoryError(`Not saved: a learned skill called "${item.name}" already exists. Edit the name, or reject this.`, { conflict: true });
    }
    const after = formatSkillMarkdown(item);
    const entry = {
      id: randomUUID(), at: new Date().toISOString(), kind: 'skill', target: item.name, action: item.action,
      before, after, why: item.why, chatId: p.chatId ?? null, model: p.model ?? null, approved: id,
    };
    // The journey line goes first, so a saved skill always has its undo record (as in learnstore).
    await mkdir(dir, { recursive: true });
    await appendJourney(dir, entry);
    let saved;
    try {
      saved = await saveLearnedSkill({ name: item.name, description: item.description, body: item.body, claudeHome, overwrite: item.action === 'patch' });
    } catch (err) {
      await voidJourney(dir, entry.id);
      throw new MemoryError(`Not saved: ${String(err.message ?? err).slice(0, 200)}`);
    }
    const now = entry.at;
    await updateUsage(dir, item.name, (prev) => (item.action === 'new'
      ? { createdBy: 'canto-review', createdAt: now, patches: 0, views: 0, uses: 0, pinned: false, state: 'active', proposal: id }
      : { ...(prev ?? {}), patches: (Number(prev?.patches) || 0) + 1, lastPatchedBy: 'canto-review', lastPatchedAt: now }))
      .catch((err) => console.error('Skill usage not saved:', err.message));
    await unlink(pendingFile(dir, id)).catch((err) => { if (err.code !== 'ENOENT') console.error('Saved, but the suggestion file could not be removed:', err.code ?? err.message); });
    return { slug: saved.slug, path: saved.claudePath, journeyId: entry.id };
  });
}

// Drops a suggestion and remembers it, so the same idea is not suggested again.
export function rejectProposal(dir, id) {
  if (!isLearnId(id)) return Promise.reject(new MemoryError('That is not a skill suggestion.'));
  return serialize(dir, async () => {
    let p = null;
    try {
      p = await readProposal(dir, id);
    } catch (err) {
      if (!err.damaged) throw err;
    }
    if (p) {
      const items = (await readRejected(dir)).slice(-(MAX_REJECTED - 1));
      items.push({ name: p.name, action: p.action, whyHash: typeof p.whyHash === 'string' ? p.whyHash : whyHash(p.why), at: new Date().toISOString() });
      await mkdir(dir, { recursive: true });
      await writeAtomic(path.join(dir, REJECTED_FILE), JSON.stringify({ v: 1, items }));
      await appendJourney(dir, { id: randomUUID(), at: new Date().toISOString(), kind: 'skill-rejected', target: p.name, action: p.action, proposal: id, why: String(p.why ?? '').slice(0, MAX_SKILL_WHY), chatId: p.chatId ?? null, model: p.model ?? null })
        .catch((e) => console.error('Skill journey line not written:', e.code ?? e.message));
    }
    await unlink(pendingFile(dir, id)).catch((err) => { if (err.code !== 'ENOENT') throw err; });
    return { rejected: id };
  });
}

// Undoes a saved skill: the old SKILL.md comes back, or a new skill is removed. Refused when the
// skill changed since (a newer save or a hand edit), so undo never wipes newer work.
export function undoSkill(dir, journeyId, { claudeHome } = {}) {
  if (!isLearnId(journeyId)) return Promise.reject(new MemoryError('That is not a journey entry.'));
  return serialize(dir, async () => {
    const all = await readJourney(dir);
    const entry = all.find((e) => e.id === journeyId);
    if (!entry || entry.kind !== 'skill') throw new MemoryError('That skill change is not in the journey any more.');
    if (undoneSet(all).has(journeyId)) throw new MemoryError('That change was already undone.');
    if (typeof entry.after !== 'string' || (entry.before !== null && typeof entry.before !== 'string')) throw new MemoryError('That entry cannot be undone.');
    const at = await learnedSkillFile(claudeHome, entry.target, { mustExist: true });
    const now = (await readSkillMd(at.file)).replace(/\r\n/g, '\n');
    if (now !== entry.after.replace(/\r\n/g, '\n')) {
      throw new MemoryError(`Not undone: "${entry.target}" has changed since then, and undoing this would wipe the newer change. Undo the newer change first, or edit the skill by hand.`, { conflict: true });
    }
    const undo = {
      id: randomUUID(), at: new Date().toISOString(), kind: 'undo', skill: true, target: entry.target,
      before: entry.after, after: entry.before, why: 'You undid a skill change', undoOf: journeyId,
    };
    await appendJourney(dir, undo);
    try {
      if (entry.before === null) {
        await unlink(at.file);
        await rmdir(at.dir).catch(() => {}); // Only if empty: other files the user added stay.
      } else {
        await writeAtomic(at.file, entry.before);
      }
    } catch (err) {
      await voidJourney(dir, undo.id);
      throw new MemoryError(`Not undone: the skill file could not be changed (${err.code ?? 'error'}).`);
    }
    if (entry.before === null) {
      await updateUsage(dir, entry.target, (prev) => (prev?.createdBy === 'canto-review' ? null : prev))
        .catch((err) => console.error('Skill usage not saved:', err.message));
    }
    return { undone: journeyId, id: undo.id, removed: entry.before === null };
  });
}

// The journey's Undo button: a skill line goes to undoSkill, a tidy-up line to undoCurator (curator.js),
// a memory line to learnstore.
export async function undoAny(dir, journeyId, { claudeHome } = {}) {
  if (!isLearnId(journeyId)) throw new MemoryError('That is not a journey entry.');
  const entry = (await readJourney(dir)).find((e) => e.id === journeyId);
  if (entry?.kind === 'skill') return undoSkill(dir, journeyId, { claudeHome });
  if (entry?.kind === 'curator') return undoCurator(dir, journeyId, { claudeHome });
  return undoJourney(dir, journeyId);
}
