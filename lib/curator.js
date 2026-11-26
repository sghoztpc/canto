// Self-learning phase 5: skill usage tracking and the curator (a deterministic tidy-up, no LLM).
//
// Usage lives in data/learning/usage.json: { v: 1, skills: { [slug]: { createdBy, createdAt,
// views, uses, patches, lastUsed, pinned, state, ... } } } for skills in ~/.claude/skills/learned/.
//   - a view is find_skill listing the skill; a use is use_skill or a slash command loading it;
//   - counts are buffered in memory and written a few seconds later, so a turn never waits.
//
// The curator (copied from Hermes's curator, with its LLM merge step left out):
//   - only skills whose createdBy is "canto-review" or "learn-skill"; hand-written ("user" or no
//     record), plugin and pinned skills are never touched;
//   - unused for 14 days -> "stale" (ranked lower by find_skill, still usable);
//   - unused for 30 days -> moved to learned/.archive/<slug>/ (never deleted);
//   - a skill never used is judged by its creation date (or the last restore, if later);
//   - runs when Canto has been idle for 2 h and the last run was over 7 days ago;
//   - every change is a journey line ("curator") that Undo reverses.
// All usage.json and journey writes go through serialize(dir), the same queue as skillproposals.js.
import { randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdir, readdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isLearnId, MemoryError, readJourney, serialize, undoneSet } from './learnstore.js';
import { isSkillSlug, learnedRoot, learnedSkillFile } from './skillproposals.js';

const DAY = 24 * 60 * 60 * 1000;
export const STALE_AFTER = 14 * DAY;
export const ARCHIVE_AFTER = 30 * DAY;
export const IDLE_BEFORE_RUN = 2 * 60 * 60 * 1000;
export const RUN_EVERY = 7 * DAY;
export const CHECK_EVERY = 30 * 60 * 1000;
export const ARCHIVE_DIR = '.archive';
export const CURATED_BY = new Set(['canto-review', 'learn-skill']);
const USAGE_FILE = 'usage.json';
const STATE_FILE = 'state.json';
const JOURNEY = 'journey.jsonl';
const FLUSH_DELAY = 3000;
const MAX_LISTED = 200;

// ---------------------------------------------------------------- small file helpers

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

async function readObject(file, max = 512 * 1024) {
  try {
    const raw = await readFile(file, 'utf8');
    const v = raw.length <= max ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (err) {
    if (err.code === 'ENOENT' || err instanceof SyntaxError) return null;
    throw err;
  }
}

const appendJourney = (dir, entry) => appendFile(path.join(dir, JOURNEY), `${JSON.stringify(entry)}\n`, 'utf8');
const voidJourney = (dir, id) => appendJourney(dir, { id: randomUUID(), at: new Date().toISOString(), kind: 'void', voidOf: id })
  .catch((e) => console.error('Curator journey: could not cancel a line:', e.code ?? e.message));

const time = (v) => {
  const t = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------- usage.json

// A usage.json that cannot be read (broken JSON, too large) is kept as usage.json.bad-<time> before
// a fresh one is started, so pins and createdBy records are never silently overwritten.
async function readUsageAll(dir) {
  const file = path.join(dir, USAGE_FILE);
  let usage = await readObject(file);
  if (!usage) {
    const there = await lstat(file).catch(() => null);
    if (there?.isFile()) {
      const bad = `${file}.bad-${Date.now()}`;
      await rename(file, bad);
      console.error(`usage.json could not be read, so it was kept as ${path.basename(bad)} and a new one started.`);
    }
    usage = { v: 1, skills: {} };
  }
  const skills = usage.skills && typeof usage.skills === 'object' && !Array.isArray(usage.skills) ? usage.skills : {};
  return { usage, skills: Object.assign(Object.create(null), skills) };
}

async function writeUsageAll(dir, usage, skills) {
  await mkdir(dir, { recursive: true });
  await writeAtomic(path.join(dir, USAGE_FILE), JSON.stringify({ ...usage, v: 1, skills }, null, 1));
}

// A record for a learned skill that has none: of unknown origin, so treated as hand-written.
const blankRecord = () => ({ createdBy: 'user', views: 0, uses: 0, patches: 0, pinned: false, state: 'active' });

// Changes usage.json inside the dir's queue. fn(skills) edits the map in place.
export function changeUsage(dir, fn) {
  return serialize(dir, async () => {
    const { usage, skills } = await readUsageAll(dir);
    const out = await fn(skills);
    await writeUsageAll(dir, usage, skills);
    return out;
  });
}

// Records who made a skill (the /learn-skill route and others). Keeps counts already there.
export function recordCreated(dir, slug, createdBy, { now = Date.now() } = {}) {
  if (!isSkillSlug(slug)) return Promise.reject(new MemoryError('That is not a learned skill name.'));
  return changeUsage(dir, (skills) => {
    const prev = Object.hasOwn(skills, slug) ? skills[slug] : null;
    skills[slug] = { ...blankRecord(), ...(prev ?? {}), createdBy, createdAt: iso(now), state: 'active' };
  });
}

// Buffers views and uses and writes them a few seconds later, so a turn never waits on a file.
// note(slugs, 'view' | 'use'). flush() writes now (tests, shutdown). isStale(slug) for find_skill.
export function createUsageTracker({ dir, now = () => Date.now(), delay = FLUSH_DELAY } = {}) {
  const buffer = new Map(); // slug -> { views, uses, lastUsed, lastViewed }
  const stale = new Set();
  let timer = null;
  let flushing = Promise.resolve();

  async function refresh() {
    const { skills } = await readUsageAll(dir);
    stale.clear();
    for (const [slug, rec] of Object.entries(skills)) if (rec?.state === 'stale') stale.add(slug);
  }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!buffer.size) return flushing;
    const batch = new Map(buffer);
    buffer.clear();
    flushing = flushing.then(() => changeUsage(dir, (skills) => {
      for (const [slug, add] of batch) {
        const rec = { ...blankRecord(), ...(Object.hasOwn(skills, slug) ? skills[slug] : {}) };
        rec.views = (Number(rec.views) || 0) + add.views;
        rec.uses = (Number(rec.uses) || 0) + add.uses;
        if (add.lastViewed) rec.lastViewed = iso(add.lastViewed);
        if (add.lastUsed) {
          rec.lastUsed = iso(add.lastUsed);
          if (rec.state === 'stale') rec.state = 'active'; // Used again: no longer stale.
        }
        skills[slug] = rec;
        if (rec.state === 'stale') stale.add(slug);
        else stale.delete(slug);
      }
    })).catch((err) => console.error('Skill usage not saved:', err.message));
    return flushing;
  }

  function note(slugs, kind) {
    const t = now();
    for (const slug of [].concat(slugs)) {
      if (!isSkillSlug(slug)) continue;
      const b = buffer.get(slug) ?? { views: 0, uses: 0, lastUsed: 0, lastViewed: 0 };
      if (kind === 'use') { b.uses++; b.lastUsed = t; stale.delete(slug); } else if (kind === 'view') { b.views++; b.lastViewed = t; } else continue;
      buffer.set(slug, b);
    }
    if (buffer.size && !timer) {
      timer = setTimeout(flush, delay);
      timer.unref?.();
    }
  }

  return { note, flush, refresh, isStale: (slug) => stale.has(slug) };
}

// ---------------------------------------------------------------- the archive path guard

const refused = (what) => new MemoryError(`Refused: ${what} is not a plain skill folder inside ~/.claude/skills/learned/${ARCHIVE_DIR}/. Canto only moves skills it learned.`);

// learned/.archive/<slug>, checked like learnedSkillFile: a plain slug, the learned and archive
// folders are real folders (not symlinks or junctions), and the result sits directly inside them.
// create: make .archive when missing. Returns { archiveRoot, dir, exists }.
export async function archivedSkillDir(claudeHome, slug, { create = false } = {}) {
  if (!isSkillSlug(slug)) throw refused(`"${String(slug).slice(0, 60)}"`);
  const root = learnedRoot(claudeHome);
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat) {
    if (!create) return { archiveRoot: null, dir: null, exists: false };
    await mkdir(root, { recursive: true });
  } else if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw refused('the learned folder');
  const realRoot = await realpath(root);
  const archiveRoot = path.join(realRoot, ARCHIVE_DIR);
  let st = await lstat(archiveRoot).catch(() => null);
  if (!st) {
    if (!create) return { archiveRoot, dir: path.join(archiveRoot, slug), exists: false };
    await mkdir(archiveRoot);
    st = await lstat(archiveRoot);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw refused(`the ${ARCHIVE_DIR} folder`);
  const realArchive = await realpath(archiveRoot);
  if (path.dirname(realArchive).toLowerCase() !== realRoot.toLowerCase()) throw refused(`the ${ARCHIVE_DIR} folder`);
  const dir = path.join(realArchive, slug);
  const dirStat = await lstat(dir).catch(() => null);
  if (!dirStat) return { archiveRoot: realArchive, dir, exists: false };
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw refused(`"${ARCHIVE_DIR}/${slug}"`);
  const realDir = await realpath(dir);
  if (path.dirname(realDir).toLowerCase() !== realArchive.toLowerCase()) throw refused(`"${ARCHIVE_DIR}/${slug}"`);
  return { archiveRoot: realArchive, dir: realDir, exists: true };
}

// The folder of an active learned skill (it must exist and pass the guard).
async function activeSkillDir(claudeHome, slug) {
  return (await learnedSkillFile(claudeHome, slug, { mustExist: true })).dir;
}

async function moveToArchive(claudeHome, slug) {
  const from = await activeSkillDir(claudeHome, slug);
  const to = await archivedSkillDir(claudeHome, slug, { create: true });
  if (to.exists) throw new MemoryError(`"${slug}" is already in the archive; restore or remove that copy first.`, { conflict: true });
  await rename(from, to.dir);
}

async function moveFromArchive(claudeHome, slug) {
  const from = await archivedSkillDir(claudeHome, slug);
  if (!from.exists) throw new MemoryError(`"${slug}" is not in the archive.`, { conflict: true });
  const at = await learnedSkillFile(claudeHome, slug);
  const taken = await lstat(at.dir).catch(() => null);
  if (taken) throw new MemoryError(`A skill called "${slug}" is already active, so the archived copy was left where it is.`, { conflict: true });
  await rename(from.dir, at.dir);
}

// ---------------------------------------------------------------- deciding

// The time a skill's "unused" clock starts: its last use, else its creation, moved forward by a
// restore. null when it cannot be judged (no dates).
export function lastActive(rec) {
  const base = time(rec?.lastUsed) ?? time(rec?.createdAt);
  const restored = time(rec?.restoredAt);
  if (base === null) return restored;
  return restored !== null && restored > base ? restored : base;
}

// What the curator would do with one record: 'archive', 'stale' or null.
export function judge(rec, now) {
  if (!rec || typeof rec !== 'object' || !CURATED_BY.has(rec.createdBy) || rec.pinned === true) return null;
  if (rec.state === 'archived') return null;
  const since = lastActive(rec);
  if (since === null) return null;
  const idle = now - since;
  if (idle >= ARCHIVE_AFTER) return 'archive';
  if (idle >= STALE_AFTER && rec.state !== 'stale') return 'stale';
  return null;
}

// ---------------------------------------------------------------- running

// One tidy-up. Returns { at, staled: [slug], archived: [slug], skipped: [{ slug, reason }] }.
// Only folders that exist in learned/ are judged; a record whose folder is gone is left alone.
export function runCurator(dir, { claudeHome, now = Date.now() } = {}) {
  return serialize(dir, async () => {
    const { usage, skills } = await readUsageAll(dir);
    const out = { at: iso(now), staled: [], archived: [], skipped: [] };
    const slugs = Object.keys(skills).filter(isSkillSlug).sort();
    let changed = false;
    for (const slug of slugs) {
      const rec = skills[slug];
      const action = judge(rec, now);
      if (!action) continue;
      try {
        await activeSkillDir(claudeHome, slug); // The guard: only plain folders inside learned/.
        if (action === 'archive' && (await archivedSkillDir(claudeHome, slug)).exists) {
          throw new MemoryError(`"${slug}" is already in the archive; restore or remove that copy first.`);
        }
      } catch (err) {
        out.skipped.push({ slug, reason: String(err.message).slice(0, 200) });
        continue;
      }
      const before = { state: rec.state ?? 'active' };
      const after = { state: action === 'archive' ? 'archived' : 'stale' };
      const entry = {
        id: randomUUID(), at: iso(now), kind: 'curator', action, target: slug, before, after,
        why: action === 'archive' ? 'Not used for 30 days, so moved to the archive' : 'Not used for 14 days, so ranked lower',
      };
      await mkdir(dir, { recursive: true });
      await appendJourney(dir, entry); // First, so every change has its undo record.
      try {
        if (action === 'archive') await moveToArchive(claudeHome, slug);
      } catch (err) {
        await voidJourney(dir, entry.id);
        out.skipped.push({ slug, reason: String(err.message).slice(0, 200) });
        continue;
      }
      skills[slug] = { ...rec, state: after.state, ...(action === 'archive' ? { archivedAt: iso(now) } : { staleAt: iso(now) }) };
      changed = true;
      (action === 'archive' ? out.archived : out.staled).push(slug);
    }
    if (changed) await writeUsageAll(dir, usage, skills);
    return out;
  });
}

// Undoes one curator journey line: an archived skill moves back, a stale one is active again.
// The skill's clock restarts (restoredAt), so the next run does not undo the undo.
export function undoCurator(dir, journeyId, { claudeHome, now = Date.now() } = {}) {
  if (!isLearnId(journeyId)) return Promise.reject(new MemoryError('That is not a journey entry.'));
  return serialize(dir, async () => {
    const all = await readJourney(dir);
    const entry = all.find((e) => e.id === journeyId);
    if (!entry || entry.kind !== 'curator' || !isSkillSlug(entry.target)) throw new MemoryError('That tidy-up is not in the journey any more.');
    if (entry.action !== 'stale' && entry.action !== 'archive') throw new MemoryError('That entry cannot be undone.');
    if (undoneSet(all).has(journeyId)) throw new MemoryError('That change was already undone.');
    return restoreNow(dir, entry.target, { claudeHome, now, undoOf: journeyId, expect: entry.action });
  });
}

// Puts an archived or stale skill back to active, and marks the curator line that caused it as
// undone. Runs inside serialize(dir).
async function restoreNow(dir, slug, { claudeHome, now, undoOf = null, expect = null }) {
  const { usage, skills } = await readUsageAll(dir);
  const rec = Object.hasOwn(skills, slug) ? skills[slug] : null;
  const archived = (await archivedSkillDir(claudeHome, slug)).exists;
  const state = archived ? 'archived' : rec?.state === 'stale' ? 'stale' : 'active';
  if (expect === 'archive' && !archived) throw new MemoryError(`Not undone: "${slug}" is no longer in the archive.`, { conflict: true });
  if (expect === 'stale' && state !== 'stale') throw new MemoryError(`Not undone: "${slug}" is not stale any more.`, { conflict: true });
  if (state === 'active') throw new MemoryError(`"${slug}" is already active.`, { conflict: true });
  const undo = {
    id: randomUUID(), at: iso(now), kind: 'undo', skill: true, curator: true, target: slug,
    before: { state }, after: { state: 'active' }, why: 'You restored a skill the tidy-up put away', ...(undoOf ? { undoOf } : {}),
  };
  await mkdir(dir, { recursive: true });
  await appendJourney(dir, undo);
  try {
    if (archived) await moveFromArchive(claudeHome, slug);
  } catch (err) {
    await voidJourney(dir, undo.id);
    throw err instanceof MemoryError ? err : new MemoryError(`Not restored: the folder could not be moved (${err.code ?? 'error'}).`);
  }
  skills[slug] = { ...blankRecord(), ...(rec ?? {}), state: 'active', restoredAt: iso(now) };
  delete skills[slug].archivedAt;
  delete skills[slug].staleAt;
  await writeUsageAll(dir, usage, skills);
  return { restored: slug, id: undo.id, ...(undoOf ? { undone: undoOf } : {}) };
}

// The Restore button: undoes the newest curator line for this skill when there is one.
export function restoreSkill(dir, slug, { claudeHome, now = Date.now() } = {}) {
  if (!isSkillSlug(slug)) return Promise.reject(new MemoryError('That is not a learned skill name.'));
  return serialize(dir, async () => {
    const all = await readJourney(dir);
    const undone = undoneSet(all);
    const last = all.findLast((e) => e.kind === 'curator' && e.target === slug && (e.action === 'archive' || e.action === 'stale') && !undone.has(e.id));
    return restoreNow(dir, slug, { claudeHome, now, undoOf: last?.id ?? null });
  });
}

// Pin or unpin. A pinned skill is never tidied. Archived skills are restored before pinning.
export function pinSkill(dir, slug, pinned, { claudeHome } = {}) {
  if (!isSkillSlug(slug)) return Promise.reject(new MemoryError('That is not a learned skill name.'));
  return serialize(dir, async () => {
    if ((await archivedSkillDir(claudeHome, slug)).exists) throw new MemoryError(`"${slug}" is in the archive. Restore it first.`, { conflict: true });
    await activeSkillDir(claudeHome, slug);
    const { usage, skills } = await readUsageAll(dir);
    skills[slug] = { ...blankRecord(), ...(Object.hasOwn(skills, slug) ? skills[slug] : {}), pinned: !!pinned };
    await writeUsageAll(dir, usage, skills);
    return { slug, pinned: !!pinned };
  });
}

// ---------------------------------------------------------------- the list for the page

async function slugDirs(dirPath) {
  try {
    return (await readdir(dirPath, { withFileTypes: true })).filter((e) => e.isDirectory() && isSkillSlug(e.name)).map((e) => e.name);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// Every learned skill (active, stale and archived) with its usage, by name.
export async function listLearnedUsage(dir, { claudeHome } = {}) {
  const { skills } = await readUsageAll(dir);
  const root = learnedRoot(claudeHome);
  const active = new Set(await slugDirs(root));
  const archived = new Set(await slugDirs(path.join(root, ARCHIVE_DIR)));
  const names = [...new Set([...active, ...archived])].sort().slice(0, MAX_LISTED);
  return names.map((slug) => {
    const rec = Object.hasOwn(skills, slug) && skills[slug] && typeof skills[slug] === 'object' ? skills[slug] : {};
    const createdBy = CURATED_BY.has(rec.createdBy) ? rec.createdBy : 'user';
    const state = active.has(slug) ? (rec.state === 'stale' ? 'stale' : 'active') : 'archived';
    const str = (v) => (typeof v === 'string' ? v.slice(0, 40) : null);
    return {
      name: slug, state, createdBy, pinned: rec.pinned === true, tidied: CURATED_BY.has(createdBy),
      uses: Number(rec.uses) || 0, views: Number(rec.views) || 0, patches: Number(rec.patches) || 0,
      lastUsed: str(rec.lastUsed), createdAt: str(rec.createdAt),
    };
  });
}

// ---------------------------------------------------------------- when to run

// state.json is shared with lib/learnreview.js; both change it through this queue.
export function changeState(dir, fn) {
  const file = path.join(dir, STATE_FILE);
  return serialize(file, async () => {
    const state = (await readObject(file)) ?? { v: 1, chats: {} };
    const out = await fn(state);
    await mkdir(dir, { recursive: true });
    await writeAtomic(file, JSON.stringify(state));
    return out;
  });
}

export async function readCuratorState(dir) {
  const state = await readObject(path.join(dir, STATE_FILE));
  const c = state?.curator && typeof state.curator === 'object' ? state.curator : {};
  return { lastRunAt: typeof c.lastRunAt === 'string' ? c.lastRunAt : null, last: c.last && typeof c.last === 'object' ? c.last : null };
}

// True when the curator should run now: idle for 2 h and no run in the last 7 days.
export function isDue({ now, lastActivity, lastRunAt }) {
  if (Number.isFinite(lastActivity) && now - lastActivity < IDLE_BEFORE_RUN) return false;
  const last = time(lastRunAt);
  return last === null || now - last > RUN_EVERY;
}

// The background side: a timer (every 30 min) and a check at startup.
// deps: dir, claudeHome, now(), lastActivity() -> ms of the newest chat activity (busy -> now),
// enabled() -> the Learning switch, onChange() after skills moved (refresh the skill index).
export function createCurator({ dir, claudeHome, now = () => Date.now(), lastActivity = () => 0, enabled = () => true, onChange = async () => {}, every = CHECK_EVERY }) {
  let timer = null;
  let running = null;

  async function run({ force = false } = {}) {
    if (running) return running;
    running = (async () => {
      const t = now();
      if (!force) {
        if (!enabled()) return null;
        const { lastRunAt } = await readCuratorState(dir);
        if (!isDue({ now: t, lastActivity: lastActivity(), lastRunAt })) return null;
      }
      const result = await runCurator(dir, { claudeHome, now: t });
      const last = { staled: result.staled.length, archived: result.archived.length, skipped: result.skipped.length };
      await changeState(dir, (state) => { state.curator = { lastRunAt: result.at, last }; });
      if (result.staled.length || result.archived.length) await onChange(result);
      return result;
    })().finally(() => { running = null; });
    return running;
  }

  const check = () => run().catch((err) => console.error('Skill tidy-up failed:', err.message));

  function start() {
    if (timer) return;
    void check();
    timer = setInterval(check, every);
    timer.unref?.();
  }
  const stop = () => { if (timer) clearInterval(timer); timer = null; };

  return { run, check, start, stop };
}
