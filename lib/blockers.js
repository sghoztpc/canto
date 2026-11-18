// The blocker card: when sources are blocked and Canto cannot unlock them itself, it asks the user once, with
// buttons, instead of the model asking in prose again and again. Pure: nothing here reads or writes a file.
//
//   a source is blocked when its state is needs-login, no-permission, bot-wall or gone
//   an answer is: signed-in (the sign-in window was closed), dropped (the files are in the drop folder), skip
//   unanswered blocked sources are listed on one card; the same set is not posted twice

export const BLOCKED_STATES = ['needs-login', 'no-permission', 'bot-wall', 'gone'];
export const ANSWERS = ['signed-in', 'dropped', 'skip'];

export const isBlocked = (source) => BLOCKED_STATES.includes(source?.state);

// Blocked sources the user has not answered yet.
export const unansweredBlocked = (sources) => (sources ?? []).filter((s) => isBlocked(s) && !s.answer);

const REASON = {
  'needs-login': 'It needs a sign-in.',
  'no-permission': 'Your account has no permission for it.',
  'bot-wall': 'A bot check blocks it.',
  gone: 'It no longer exists (404).',
};

// The buttons for each state. needs-login can be unlocked by signing in; the others only by files or a skip.
export const BUTTONS = {
  signin: 'Open sign-in window',
  dropped: 'Files are in the drop folder',
  skip: 'Skip this source',
};
export const buttonsFor = (state) => (state === 'needs-login' ? ['signin', 'dropped', 'skip'] : ['dropped', 'skip']);

// The items of a card: [{url, state, reason, buttons}].
export const blockerItems = (sources) => unansweredBlocked(sources).map((s) => ({ url: s.url, state: s.state, reason: REASON[s.state], buttons: buttonsFor(s.state) }));

// Identifies the set of blocked sources on a card, so the same set is not posted again.
export const blockerKey = (items) => (items ?? []).map((i) => `${i.state} ${i.url}`).sort().join('\n');

// Post a card only for a new set: something is blocked, and it is not the set already on the card last posted.
export const shouldPostCard = (items, lastKey) => items.length > 0 && blockerKey(items) !== (lastKey ?? '');

// The card as a message part. drop: the drop folder's path, shown on the card.
export const blockerCard = (sources, drop) => {
  const items = blockerItems(sources);
  return { t: 'blockers', key: blockerKey(items), drop: drop ?? '', items: items.map((i) => ({ ...i, answer: '' })) };
};

export const cardText = (card) => `${card.items.length} source${card.items.length === 1 ? ' is' : 's are'} blocked and Canto cannot open ${card.items.length === 1 ? 'it' : 'them'} by itself. For each one: sign in, put the files in the drop folder (${card.drop}), or skip it. The work on the other sources carries on.`;

// The key of the last card posted in a chat (so a restart does not post it again), or ''.
export function lastCardKey(messages) {
  for (const m of [...(messages ?? [])].reverse()) {
    const part = (m.parts ?? []).find((p) => p.t === 'blockers');
    if (part) return part.key ?? '';
  }
  return '';
}

// ---------------------------------------------------------------- skipping: checks blocked by a source

// Does a check's gap name this source? By its whole address, its host, or the last part of its path.
export function checkMentionsSource(check, url) {
  const gap = `${check?.gap ?? ''} ${check?.file ?? ''}`.toLowerCase();
  if (!gap.trim()) return false;
  const u = String(url ?? '').toLowerCase();
  if (u && gap.includes(u)) return true;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  const last = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).at(-1) ?? '').toLowerCase();
  if (last.length >= 4 && gap.includes(last)) return true;
  return gap.includes(parsed.hostname.replace(/^www\./, '').toLowerCase());
}

const skipped = (c) => ({ ...c, status: 'skipped', gap: c.gap.startsWith('blocked by user choice') ? c.gap : `blocked by user choice: ${c.gap}`.slice(0, 600), fix: '' });

// Checks that were blocked by a skipped source become `skipped` (resolved, not failed). When `all` is true
// every blocked check is skipped (the user skipped every source and none can be matched).
export function markSkipped(checks, url, { all = false } = {}) {
  return checks.map((c) => (c.status === 'blocked' && (all || checkMentionsSource(c, url)) ? skipped(c) : c));
}

// A fresh review's results, with the sources the user skipped applied again: the reviewer still says
// "blocked" for them, and that must not hold the job back.
export function applySkips(results, sources) {
  let out = results;
  for (const s of sources ?? []) if (s.answer === 'skip') out = markSkipped(out, s.url);
  return out;
}

// Every source has been answered and every answer is skip: nothing left to retry.
export const allSkipped = (sources) => {
  const blocked = (sources ?? []).filter(isBlocked);
  return blocked.length > 0 && blocked.every((s) => s.answer === 'skip');
};

// Resolved for `done`: nothing fails and nothing is blocked (skipped checks count as resolved).
export const resolvedForDone = (checks) => (checks ?? []).length > 0 && checks.every((c) => c.status === 'pass' || c.status === 'skipped');

// The checklist items that make the model try a source again after the user signed in or dropped files.
export const retryItems = (sources) => (sources ?? [])
  .filter((s) => isBlocked(s) && (s.answer === 'signed-in' || s.answer === 'dropped'))
  .map((s) => `Try ${s.url} again (${s.answer === 'signed-in' ? 'the user signed in' : 'the user put the files in the drop folder'})`.slice(0, 300));

// What the model is told about answered sources (in the job summary).
export function answerLines(sources) {
  const lines = [];
  const by = (a) => (sources ?? []).filter((s) => s.answer === a).map((s) => s.url.slice(0, 100));
  if (by('skip').length) lines.push(`Skipped by the user (do not use): ${by('skip').join(', ')}.`);
  if (by('signed-in').length) lines.push(`The user signed in (try again now): ${by('signed-in').join(', ')}.`);
  if (by('dropped').length) lines.push(`The user put files in the drop folder (read them now): ${by('dropped').join(', ')}.`);
  return lines;
}

// ---------------------------------------------------------------- what an answer changes

// The scorecard's checks after the user skipped `url`: the checks it blocked become `skipped`. When every
// blocked source has been skipped, every blocked check is (none can be tried again).
export function checksAfterSkip(checks, sources, url) {
  let out = markSkipped(checks, url);
  if (allSkipped(sources)) out = markSkipped(out, url, { all: true });
  return out;
}

// After an answer: should the job move? Only a job that is `asking` moves, and only when no blocked source
// is left unanswered: to `done` if every check is resolved (passed or skipped), otherwise back to `working`.
export function afterAnswer({ state, sources, checks }) {
  if (state !== 'asking' || unansweredBlocked(sources).length) return { next: null, say: '' };
  if (resolvedForDone(checks)) return { next: 'done', say: 'Every blocked check was skipped by your choice, and nothing else fails. The job is done.' };
  return { next: 'working', say: 'Thanks. Trying the sources again.' };
}
