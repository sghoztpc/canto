// What the tutor remembers about the learner across chats. Each concept has a mastery
// level from 0 to 5, and a higher level waits longer before coming back for review.

const DAY = 24 * 60 * 60 * 1000;
const REVIEW_DAYS = [0, 1, 2, 4, 8, 16];
const MASTERED_DAYS = 30;
const MAX_CONCEPTS = 500;
const RESULTS = new Set(['introduced', 'correct', 'partial', 'wrong']);

const clean = (value, limit) => String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, limit);

export const emptyProfile = () => ({ topics: {} });

// A model writes these values, so they are validated and capped before being stored.
export function recordProgress(profile, input, now = Date.now()) {
  const topic = clean(input?.topic, 60);
  const concept = clean(input?.concept, 80);
  const result = input?.result;
  if (!topic || !concept || !RESULTS.has(result)) return null;

  const concepts = (profile.topics[topic] ??= { concepts: {} }).concepts;
  const entry = (concepts[concept] ??= { mastery: 0, seen: 0, correct: 0, due: now, last: now });
  if (result === 'correct') { entry.mastery = Math.min(5, entry.mastery + 1); entry.correct += 1; }
  if (result === 'wrong') entry.mastery = Math.max(0, entry.mastery - 1);
  if (result !== 'introduced') entry.seen += 1;
  entry.last = now;
  // A wrong answer comes back straight away; otherwise the wait grows with mastery.
  const days = result === 'wrong' ? 0 : entry.mastery >= 5 ? MASTERED_DAYS : REVIEW_DAYS[entry.mastery];
  entry.due = now + days * DAY;
  const note = clean(input?.note, 200);
  if (note) entry.note = note;

  trim(profile);
  return { topic, concept, result, mastery: entry.mastery };
}

// Keeps the file from growing without limit by dropping the longest-untouched concepts.
function trim(profile) {
  const all = Object.entries(profile.topics).flatMap(([topic, t]) => Object.entries(t.concepts).map(([concept, c]) => ({ topic, concept, last: c.last })));
  if (all.length <= MAX_CONCEPTS) return;
  all.sort((a, b) => a.last - b.last);
  for (const { topic, concept } of all.slice(0, all.length - MAX_CONCEPTS)) {
    delete profile.topics[topic].concepts[concept];
    if (!Object.keys(profile.topics[topic].concepts).length) delete profile.topics[topic];
  }
}

export function learnerSummary(profile, now = Date.now()) {
  return Object.entries(profile.topics).map(([name, t]) => {
    const concepts = Object.values(t.concepts);
    return {
      name,
      concepts: concepts.length,
      mastered: concepts.filter((c) => c.mastery >= 4).length,
      due: concepts.filter((c) => c.due <= now).length,
      mastery: concepts.reduce((sum, c) => sum + c.mastery, 0) / Math.max(1, concepts.length),
    };
  }).sort((a, b) => b.due - a.due || a.name.localeCompare(b.name));
}

// The part of the profile a tutor needs, as data for the system prompt.
export function learnerDigest(profile, now = Date.now(), limit = 40) {
  const rows = Object.entries(profile.topics).flatMap(([topic, t]) => Object.entries(t.concepts).map(([concept, c]) => ({
    topic, concept, mastery: c.mastery, due: c.due <= now, ...(c.note ? { note: c.note } : {}), last: c.last,
  })));
  rows.sort((a, b) => Number(b.due) - Number(a.due) || b.last - a.last);
  return rows.slice(0, limit).map(({ last, ...row }) => row);
}
