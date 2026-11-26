// Self-learning phase 5: usage tracking and the curator (lib/curator.js), with fake clocks and a
// temporary ~/.claude. Nothing real is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ARCHIVE_AFTER, archivedSkillDir, createCurator, createUsageTracker, IDLE_BEFORE_RUN, isDue, judge, listLearnedUsage,
  pinSkill, readCuratorState, recordCreated, restoreSkill, RUN_EVERY, runCurator, STALE_AFTER, undoCurator, changeState,
} from '../lib/curator.js';
import { journeyList, readJourney } from '../lib/learnstore.js';
import { readUsage, undoAny } from '../lib/skillproposals.js';
import { findClaudeSkills, LEARNED_SKILLS, searchSkills } from '../lib/skills.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-01-01T00:00:00Z');

async function withDirs(fn) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'canto-curator-'));
  const dir = path.join(base, 'learning');
  const claudeHome = path.join(base, 'claude');
  await mkdir(dir, { recursive: true });
  try { return await fn({ base, dir, claudeHome }); } finally { await rm(base, { recursive: true, force: true }); }
}

const learnedDir = (claudeHome, name) => path.join(claudeHome, 'skills', 'learned', name);
const archiveDir = (claudeHome, name) => path.join(claudeHome, 'skills', 'learned', '.archive', name);
const exists = (p) => readdir(p).then(() => true, () => false);
async function writeSkill(claudeHome, name, root = learnedDir(claudeHome, name)) {
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'SKILL.md'), `---\nname: ${name}\ndescription: "About ${name}"\n---\n\nSteps for ${name}.\n`, 'utf8');
}
async function setUsage(dir, skills) {
  await writeFile(path.join(dir, 'usage.json'), JSON.stringify({ v: 1, skills }), 'utf8');
}
const made = (createdBy, createdAt, more = {}) => ({ createdBy, createdAt: new Date(createdAt).toISOString(), views: 0, uses: 0, patches: 0, pinned: false, state: 'active', ...more });

// ---------------------------------------------------------------- judging

test('judge: stale at 14 days, archive at 30, by last use, never-used by creation', () => {
  assert.equal(judge(made('canto-review', T0), T0 + 13 * DAY), null);
  assert.equal(judge(made('canto-review', T0), T0 + 14 * DAY), 'stale');
  assert.equal(judge(made('learn-skill', T0), T0 + 30 * DAY), 'archive');
  assert.equal(judge(made('canto-review', T0, { state: 'stale' }), T0 + 20 * DAY), null, 'already stale');
  // Created long ago but used recently: judged by the last use.
  assert.equal(judge(made('canto-review', T0, { lastUsed: new Date(T0 + 40 * DAY).toISOString() }), T0 + 50 * DAY), null);
  assert.equal(judge(made('canto-review', T0, { lastUsed: new Date(T0 + 40 * DAY).toISOString() }), T0 + 54 * DAY), 'stale');
  // A restore restarts the clock.
  assert.equal(judge(made('canto-review', T0, { restoredAt: new Date(T0 + 35 * DAY).toISOString() }), T0 + 40 * DAY), null);
});

test('judge: hand-written, unknown, pinned, archived and undated records are never touched', () => {
  const late = T0 + 400 * DAY;
  assert.equal(judge(made('user', T0), late), null);
  assert.equal(judge({ createdAt: new Date(T0).toISOString() }, late), null);
  assert.equal(judge(made('canto-review', T0, { pinned: true }), late), null);
  assert.equal(judge(made('canto-review', T0, { state: 'archived' }), late), null);
  assert.equal(judge({ createdBy: 'canto-review' }, late), null);
  assert.equal(judge(null, late), null);
  assert.equal(STALE_AFTER, 14 * DAY);
  assert.equal(ARCHIVE_AFTER, 30 * DAY);
});

// ---------------------------------------------------------------- running

test('runCurator marks stale, archives, and leaves pinned, hand-written and plugin skills alone', async () => withDirs(async ({ dir, claudeHome }) => {
  for (const n of ['fresh', 'old-stale', 'very-old', 'pinned-one', 'hand-made', 'no-record']) await writeSkill(claudeHome, n);
  // A plugin-style skill outside learned/, with a record that would otherwise be archived.
  await writeSkill(claudeHome, 'plugin-skill', path.join(claudeHome, 'skills', 'plugin-skill'));
  const now = T0 + 31 * DAY;
  await setUsage(dir, {
    fresh: made('canto-review', now - 2 * DAY),
    'old-stale': made('canto-review', now - 15 * DAY),
    'very-old': made('learn-skill', T0),
    'pinned-one': made('canto-review', T0, { pinned: true }),
    'hand-made': made('user', T0),
    'plugin-skill': made('canto-review', T0),
  });
  const out = await runCurator(dir, { claudeHome, now });
  assert.deepEqual(out.staled, ['old-stale']);
  assert.deepEqual(out.archived, ['very-old']);
  assert.equal(out.skipped.length, 1, 'the plugin skill is skipped: it is not in learned/');
  assert.equal(out.skipped[0].slug, 'plugin-skill');
  assert.ok(await exists(archiveDir(claudeHome, 'very-old')));
  assert.ok(!(await exists(learnedDir(claudeHome, 'very-old'))));
  for (const n of ['fresh', 'old-stale', 'pinned-one', 'hand-made', 'no-record']) assert.ok(await exists(learnedDir(claudeHome, n)), n);
  assert.ok(await exists(path.join(claudeHome, 'skills', 'plugin-skill')));
  const usage = await readUsage(dir);
  assert.equal(usage['old-stale'].state, 'stale');
  assert.equal(usage['very-old'].state, 'archived');
  assert.equal(usage['pinned-one'].state, 'active');
  assert.equal(usage['hand-made'].state, 'active');
  const journey = await readJourney(dir);
  assert.deepEqual(journey.map((e) => `${e.kind}:${e.action}:${e.target}`).sort(), ['curator:archive:very-old', 'curator:stale:old-stale']);
  // A second run changes nothing.
  const again = await runCurator(dir, { claudeHome, now });
  assert.deepEqual([again.staled, again.archived], [[], []]);
}));

test('a never-used skill is judged only by its creation date', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'never-used');
  await setUsage(dir, { 'never-used': made('canto-review', T0) });
  assert.deepEqual((await runCurator(dir, { claudeHome, now: T0 + 13 * DAY })).staled, []);
  assert.deepEqual((await runCurator(dir, { claudeHome, now: T0 + 14 * DAY })).staled, ['never-used']);
  assert.deepEqual((await runCurator(dir, { claudeHome, now: T0 + 30 * DAY })).archived, ['never-used']);
}));

// ---------------------------------------------------------------- undo and restore

test('undo puts an archived skill back and makes it active; undo of stale sets it active', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'gone');
  await writeSkill(claudeHome, 'dusty');
  await setUsage(dir, { gone: made('canto-review', T0), dusty: made('learn-skill', T0 + 16 * DAY) });
  const now = T0 + 31 * DAY;
  await runCurator(dir, { claudeHome, now });
  const rows = await journeyList(dir);
  const archived = rows.find((r) => r.kind === 'curator' && r.action === 'archive');
  const staled = rows.find((r) => r.kind === 'curator' && r.action === 'stale');
  assert.equal(archived.skill, 'gone');
  assert.ok(archived.canUndo && staled.canUndo);

  const back = await undoAny(dir, archived.id, { claudeHome });
  assert.equal(back.restored, 'gone');
  assert.ok(await exists(learnedDir(claudeHome, 'gone')));
  assert.ok(!(await exists(archiveDir(claudeHome, 'gone'))));
  await undoAny(dir, staled.id, { claudeHome });
  const usage = await readUsage(dir);
  assert.equal(usage.gone.state, 'active');
  assert.equal(usage.dusty.state, 'active');
  assert.ok(usage.gone.restoredAt);

  const after = await journeyList(dir);
  assert.ok(after.find((r) => r.id === archived.id).undone);
  assert.equal(after.find((r) => r.id === archived.id).canUndo, false);
  assert.equal(after[0].action, 'restore');
  await assert.rejects(undoCurator(dir, archived.id, { claudeHome }), /already undone/);
  // The restore restarted the clock: the next run right away changes nothing.
  const next = await runCurator(dir, { claudeHome, now: Date.now() });
  assert.deepEqual([next.staled, next.archived], [[], []]);
}));

test('undo refuses when the archived copy was already moved back by hand', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'moved');
  await setUsage(dir, { moved: made('canto-review', T0) });
  await runCurator(dir, { claudeHome, now: T0 + 31 * DAY });
  const id = (await readJourney(dir))[0].id;
  await rm(archiveDir(claudeHome, 'moved'), { recursive: true });
  await assert.rejects(undoCurator(dir, id, { claudeHome }), /no longer in the archive/);
  await assert.rejects(undoCurator(dir, 'not-an-id', { claudeHome }), /not a journey entry/);
}));

test('restoreSkill brings back an archived skill and marks its tidy-up line undone', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'restore-me');
  await setUsage(dir, { 'restore-me': made('canto-review', T0) });
  await runCurator(dir, { claudeHome, now: T0 + 31 * DAY });
  const listed = await listLearnedUsage(dir, { claudeHome });
  assert.equal(listed.find((s) => s.name === 'restore-me').state, 'archived');
  const out = await restoreSkill(dir, 'restore-me', { claudeHome });
  assert.ok(out.undone);
  assert.ok(await exists(learnedDir(claudeHome, 'restore-me')));
  assert.equal((await listLearnedUsage(dir, { claudeHome }))[0].state, 'active');
  await assert.rejects(restoreSkill(dir, 'restore-me', { claudeHome }), /already active/);
  // A same-named active skill blocks the move back, and nothing is lost.
  await runCurator(dir, { claudeHome, now: Date.now() + 31 * DAY });
  await writeSkill(claudeHome, 'restore-me');
  await assert.rejects(restoreSkill(dir, 'restore-me', { claudeHome }), /already active, so the archived copy was left/);
  assert.ok(await exists(archiveDir(claudeHome, 'restore-me')));
}));

test('pin keeps a skill from the tidy-up; unpin lets it go; an archived skill cannot be pinned', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'keep');
  await setUsage(dir, { keep: made('canto-review', T0) });
  await pinSkill(dir, 'keep', true, { claudeHome });
  assert.deepEqual((await runCurator(dir, { claudeHome, now: T0 + 60 * DAY })).archived, []);
  await pinSkill(dir, 'keep', false, { claudeHome });
  assert.deepEqual((await runCurator(dir, { claudeHome, now: T0 + 60 * DAY })).archived, ['keep']);
  await assert.rejects(pinSkill(dir, 'keep', true, { claudeHome }), /Restore it first/);
  await assert.rejects(pinSkill(dir, 'missing', true, { claudeHome }), /no learned skill/);
  // Pinning a skill with no record makes a hand-written record, which the tidy-up skips anyway.
  await writeSkill(claudeHome, 'mine');
  await pinSkill(dir, 'mine', true, { claudeHome });
  assert.equal((await readUsage(dir)).mine.createdBy, 'user');
}));

// ---------------------------------------------------------------- the path guard

test('the path guard refuses anything outside learned/', async () => withDirs(async ({ base, dir, claudeHome }) => {
  for (const bad of ['../x', '..', '.archive', 'a/b', 'A-B', '', 'con']) {
    await assert.rejects(archivedSkillDir(claudeHome, bad), /Refused/, bad);
    await assert.rejects(pinSkill(dir, bad, true, { claudeHome }), /not a learned skill name/, bad);
    await assert.rejects(restoreSkill(dir, bad, { claudeHome }), /not a learned skill name/, bad);
  }
  await assert.rejects(recordCreated(dir, '../evil', 'canto-review'), /not a learned skill name/);

  // A junction inside learned/ that leads outside is skipped, and the outside folder stays.
  const outside = path.join(base, 'outside', 'linked');
  await writeSkill(claudeHome, 'linked', outside);
  await mkdir(path.join(claudeHome, 'skills', 'learned'), { recursive: true });
  await symlink(outside, learnedDir(claudeHome, 'linked'), 'junction');
  await setUsage(dir, { linked: made('canto-review', T0) });
  const out = await runCurator(dir, { claudeHome, now: T0 + 60 * DAY });
  assert.deepEqual(out.archived, []);
  assert.equal(out.skipped[0].slug, 'linked');
  assert.match(out.skipped[0].reason, /Refused/);
  assert.ok(await exists(outside));
  assert.deepEqual(await readJourney(dir), [], 'a refused move leaves no journey line');

  // An .archive that is a junction to somewhere else is refused too.
  await rm(learnedDir(claudeHome, 'linked'), { recursive: true }).catch(() => {});
  const elsewhere = path.join(base, 'elsewhere');
  await mkdir(elsewhere, { recursive: true });
  await symlink(elsewhere, path.join(claudeHome, 'skills', 'learned', '.archive'), 'junction');
  await writeSkill(claudeHome, 'victim');
  await setUsage(dir, { victim: made('canto-review', T0) });
  const out2 = await runCurator(dir, { claudeHome, now: T0 + 60 * DAY });
  assert.deepEqual(out2.archived, []);
  assert.match(out2.skipped[0].reason, /Refused/);
  assert.ok(await exists(learnedDir(claudeHome, 'victim')), 'the skill stays where it was');
  assert.deepEqual(await readdir(elsewhere), []);
  assert.deepEqual((await readJourney(dir)).map((e) => e.kind), [], 'the journey line was cancelled');
}));

// ---------------------------------------------------------------- when it runs

test('isDue: only after 2 h idle and more than 7 days since the last run', () => {
  const now = T0 + 100 * DAY;
  assert.equal(isDue({ now, lastActivity: now - IDLE_BEFORE_RUN + 1, lastRunAt: null }), false);
  assert.equal(isDue({ now, lastActivity: now - IDLE_BEFORE_RUN, lastRunAt: null }), true);
  assert.equal(isDue({ now, lastActivity: 0, lastRunAt: new Date(now - RUN_EVERY).toISOString() }), false);
  assert.equal(isDue({ now, lastActivity: 0, lastRunAt: new Date(now - RUN_EVERY - 1).toISOString() }), true);
  assert.equal(isDue({ now, lastActivity: NaN, lastRunAt: 'garbage' }), true);
});

test('createCurator: gated by idle, the weekly run and the Learning switch; force runs now', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'old');
  await setUsage(dir, { old: made('canto-review', T0) });
  let clock = T0 + 40 * DAY;
  let active = clock - 60_000;
  let on = true;
  const changes = [];
  const curator = createCurator({ dir, claudeHome, now: () => clock, lastActivity: () => active, enabled: () => on, onChange: async (r) => { changes.push(r); } });
  assert.equal(await curator.run(), null, 'busy a minute ago');
  active = clock - IDLE_BEFORE_RUN;
  on = false;
  assert.equal(await curator.run(), null, 'Learning is off');
  on = true;
  const first = await curator.run();
  assert.deepEqual(first.archived, ['old']);
  assert.equal(changes.length, 1);
  assert.equal((await readCuratorState(dir)).lastRunAt, new Date(clock).toISOString());
  clock += 3 * DAY;
  active = clock - IDLE_BEFORE_RUN;
  assert.equal(await curator.run(), null, 'ran 3 days ago');
  const forced = await curator.run({ force: true });
  assert.deepEqual(forced.archived, []);
  clock += 8 * DAY; // The forced run counts as a run too.
  assert.ok(await curator.run(), 'over 7 days since the last run');
  // The state file keeps other keys (the memory review's counters).
  await changeState(dir, (s) => { s.chats = { c1: { turns: 3 } }; });
  await curator.run({ force: true });
  const state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(state.chats.c1.turns, 3);
  assert.ok(state.curator.lastRunAt);
  curator.start();
  curator.start();
  curator.stop();
  await curator.check();
}));

// ---------------------------------------------------------------- usage tracking

test('the usage tracker counts views and uses later, and a use makes a stale skill active', async () => withDirs(async ({ dir }) => {
  await setUsage(dir, { busy: made('canto-review', T0, { state: 'stale' }) });
  let clock = T0 + 20 * DAY;
  const tracker = createUsageTracker({ dir, now: () => clock, delay: 60_000 });
  await tracker.refresh();
  assert.equal(tracker.isStale('busy'), true);
  tracker.note(['busy', 'other', '../bad'], 'view');
  tracker.note('busy', 'use');
  tracker.note('busy', 'nonsense');
  assert.equal(tracker.isStale('busy'), false, 'a use counts at once for ranking');
  assert.deepEqual(await readUsage(dir), { busy: made('canto-review', T0, { state: 'stale' }) }, 'nothing written yet');
  await tracker.flush();
  const usage = await readUsage(dir);
  assert.equal(usage.busy.views, 1);
  assert.equal(usage.busy.uses, 1);
  assert.equal(usage.busy.state, 'active');
  assert.equal(usage.busy.lastUsed, new Date(clock).toISOString());
  assert.equal(usage.other.createdBy, 'user', 'an unknown skill is treated as hand-written');
  assert.equal(usage.other.views, 1);
  assert.equal(usage['../bad'], undefined);
  await tracker.flush(); // Nothing waiting: no write.
  // The timer flushes by itself.
  const quick = createUsageTracker({ dir, now: () => clock, delay: 5 });
  quick.note('other', 'use');
  await new Promise((r) => setTimeout(r, 50));
  await quick.flush();
  assert.equal((await readUsage(dir)).other.uses, 1);
}));

test('recordCreated marks a /learn-skill skill so the tidy-up may look after it', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'from-learn');
  await recordCreated(dir, 'from-learn', 'learn-skill', { now: T0 });
  const rec = (await readUsage(dir))['from-learn'];
  assert.equal(rec.createdBy, 'learn-skill');
  assert.equal(rec.createdAt, new Date(T0).toISOString());
  assert.deepEqual((await runCurator(dir, { claudeHome, now: T0 + 30 * DAY })).archived, ['from-learn']);
  const listed = await listLearnedUsage(dir, { claudeHome });
  assert.deepEqual(listed.map((s) => [s.name, s.state, s.tidied]), [['from-learn', 'archived', true]]);
  assert.deepEqual(await listLearnedUsage(path.join(dir, 'none'), { claudeHome: path.join(dir, 'nohome') }), []);
}));

// ---------------------------------------------------------------- the skill index

test('learned skills are indexed for find_skill, the archive is not, and stale ones rank lower', async () => withDirs(async ({ base, claudeHome }) => {
  const home = path.join(base, 'home');
  const learnedHere = path.join(home, '.claude', 'skills', 'learned');
  await writeSkill(path.join(home, '.claude'), 'deploy-steps');
  await writeSkill(path.join(home, '.claude'), 'deploy-old');
  await writeSkill(path.join(home, '.claude'), 'deploy-archived', path.join(learnedHere, '.archive', 'deploy-archived'));
  const items = await findClaudeSkills({ home, localAppData: path.join(base, 'appdata') });
  const learned = items.filter((s) => s.group === LEARNED_SKILLS);
  assert.deepEqual(learned.map((s) => s.learned).sort(), ['deploy-old', 'deploy-steps']);
  const withCommands = learned.map((s) => ({ ...s, command: s.name }));
  // deploy-old would rank first (shorter is not it: same score, so compare); stale pushes it down.
  const plain = searchSkills(withCommands, 'deploy old');
  assert.equal(plain[0].learned, 'deploy-old');
  const ranked = searchSkills(withCommands, 'deploy old', 8, { isStale: (slug) => slug === 'deploy-old' });
  assert.equal(ranked[0].learned, 'deploy-steps');
  assert.equal(ranked.length, 2, 'stale skills are still listed');
  assert.ok(claudeHome);
}));

test('a broken usage.json is kept aside, never silently overwritten', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'keep-me');
  await writeFile(path.join(dir, 'usage.json'), '{ not json', 'utf8');
  await pinSkill(dir, 'keep-me', true, { claudeHome });
  const names = await readdir(dir);
  const bad = names.find((n) => n.startsWith('usage.json.bad-'));
  assert.ok(bad, 'the broken file was kept');
  assert.equal(await readFile(path.join(dir, bad), 'utf8'), '{ not json');
  assert.equal((await readUsage(dir))['keep-me'].pinned, true);
}));

test('a skill whose archive slot is taken is skipped without a journey line', async () => withDirs(async ({ dir, claudeHome }) => {
  await writeSkill(claudeHome, 'twice');
  await writeSkill(claudeHome, 'twice', archiveDir(claudeHome, 'twice'));
  await setUsage(dir, { twice: made('canto-review', T0) });
  const out = await runCurator(dir, { claudeHome, now: T0 + 40 * DAY });
  assert.deepEqual(out.archived, []);
  assert.match(out.skipped[0].reason, /already in the archive/);
  assert.deepEqual(await readJourney(dir), []);
  assert.ok(await exists(learnedDir(claudeHome, 'twice')));
}));

test('a learned skill never takes a command name from a hand-written command', async () => withDirs(async ({ base }) => {
  const home = path.join(base, 'home');
  await mkdir(path.join(home, '.claude', 'commands'), { recursive: true });
  await writeFile(path.join(home, '.claude', 'commands', 'commit.md'), '---\ndescription: "Mine"\n---\n\nMy commit steps.\n', 'utf8');
  await writeSkill(path.join(home, '.claude'), 'commit');
  const { assignCommands } = await import('../lib/skills.js');
  const items = assignCommands(await findClaudeSkills({ home, localAppData: path.join(base, 'appdata') }), []);
  assert.equal(items.find((s) => s.command === 'commit').group, 'Your commands');
  assert.notEqual(items.find((s) => s.learned === 'commit').command, 'commit');
}));
