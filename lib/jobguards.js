// Small rules about a job that server.js used to hold inline. Pure: the server reads the files and passes what it found.
import { needsOutline } from './quotes.js';

// Outline first (C25): should this write be refused? job: the job file; name: the file name being written;
// exists: the file is already there (it may be edited); mapText: "00 - Course Map.md" of the same folder, or null.
// Only a NEW "Mxx - ..." file of a working course job waits for the Units table. Planning has its own rule.
export function holdModule({ job, name, exists, mapText }) {
  if (!job || job.state !== 'working' || !job.outputs?.some((o) => o.standard === 'course')) return false;
  if (!/^M\d\d - /i.test(String(name))) return false;
  if (exists) return false;
  return needsOutline(name, mapText);
}

// After a review round: the writers that worked in that round and the share of checks that passed, for the learned
// order (lib/learnorder.js). costLines: the job's cost record. null when nobody worked or nothing was scored.
export function roundOutcome(card, costLines) {
  const writers = (costLines ?? []).filter((l) => l.role === 'writer' && l.round === card.round).map((l) => l.model);
  const total = card.checks?.length ?? 0;
  if (!writers.length || !total) return null;
  return { writers, rate: card.checks.filter((c) => c.status === 'pass').length / total };
}

// light 1, standard 2, heavy 3: a model's class in the team lists (2 when it is in none; the biggest class wins).
export function classRankOf(team, provider, model) {
  const has = (list) => (team?.[list] ?? []).some((e) => e === `${provider}:${model}`);
  return has('heavy') ? 3 : has('standard') ? 2 : has('light') ? 1 : 2;
}
