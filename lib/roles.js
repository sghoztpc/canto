// Models by role, for a chat that has a job (a job checklist file exists for the chat):
//   writer     does the work in the main loop
//   reviewer   judges the output against the standard, in a fresh context (lib/review.js)
//   extractor  the team workers that read sources and save findings
// Each role is an ordered list of "PROVIDER:MODEL" entries, in the same form as the team lists
// (lib/team.js) and crews (lib/crew.js). Work moves along the same list only: when a model hits a limit
// the next one on that list takes over, and when the list is used up the job waits (it retries by itself every
// 15 minutes, see lib/jobwait.js). It never drops to a model of another role, so a hard job is never finished by
// a smaller model.
// An entry may end in "@effort" ("codex:gpt-6.2-astra@xhigh"): the model then runs at that effort.
// A chat without a job does not use roles: Auto routing is as it was.

import { DEFAULT_CREWS } from './crew.js';
import { claudeLast, resolveChain } from './team.js';

export const ROLE_NAMES = ['writer', 'reviewer', 'extractor'];
export const ROLE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export const DEFAULT_ROLES = {
  // Claude is always last (claudeLast in lib/team.js). The writer starts with Codex Sol at high effort, then
  // Codex Astra, then Claude Opus. The reviewer starts with Codex Astra at extra-high effort, then Claude Opus.
  // DeepSeek removed 2026-11-19.
  writer: ['codex:gpt-6.2-sol@high', 'codex:gpt-6.2-astra@high', 'claude:claude-opus-5-5'],
  reviewer: ['codex:gpt-6.2-astra@xhigh', 'claude:claude-opus-5-5'],
  // The free reading crew that team mode uses today.
  extractor: [...DEFAULT_CREWS.reading],
};

// "codex:gpt-6.2-astra@xhigh" -> { base: "codex:gpt-6.2-astra", effort: "xhigh" }; no @ -> effort null.
// An @ that is not followed by a known effort name is not an effort: the entry is then not valid (see validEntry).
export function parseRoleEntry(entry) {
  const text = String(entry ?? '');
  const at = text.lastIndexOf('@');
  if (at > 0 && ROLE_EFFORTS.includes(text.slice(at + 1))) return { base: text.slice(0, at), effort: text.slice(at + 1) };
  return { base: text, effort: null };
}

const validEntry = (e) => {
  if (typeof e !== 'string' || e.length > 200) return false;
  const { base } = parseRoleEntry(e);
  return /^[a-z][a-z0-9-]*:[^\s@]+$/.test(base) && !base.startsWith('auto:');
};

export const validRoles = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Roles as saved: only the three, each a list of valid, different entries (at most 12). A role that is
// missing, is not a list, or has nothing valid in it gets its default, so a job can always find a model.
export function cleanRoles(roles) {
  const out = {};
  for (const role of ROLE_NAMES) {
    const list = Array.isArray(roles?.[role]) ? [...new Set(roles[role].filter(validEntry))].slice(0, 12) : [];
    out[role] = claudeLast(list.length ? list : [...DEFAULT_ROLES[role]]);
  }
  return out;
}

// The entries of a role that can run now, in order: [{provider, model, entry, effort}]. effort is the "@effort"
// of the entry, or null. Models that are resting are left out (resolveChain would use them if nothing else could
// run, which a role must not). status: { [providerId]: {available, models, defaultModel} } as for resolveChain.
export function roleReady(roles, role, status, { resting = () => null, load = 0, guard = 100 } = {}) {
  const entries = roles?.[role] ?? [];
  const parsed = new Map(entries.map((e) => [parseRoleEntry(e).base, parseRoleEntry(e).effort]));
  const original = new Map(entries.map((e) => [parseRoleEntry(e).base, e]));
  const { ready, skipped } = resolveChain(entries.map((e) => parseRoleEntry(e).base), status, { load, guard, resting });
  return {
    ready: ready.filter((r) => !resting(r.provider, r.model)).map((r) => ({ ...r, entry: original.get(r.entry) ?? r.entry, effort: parsed.get(r.entry) ?? null })),
    skipped: skipped.map((s) => ({ ...s, entry: original.get(s.entry) ?? s.entry })),
  };
}

// The model a job chat's turn starts on and where it goes when that one hits a limit. fallbacks stay on
// the same list. When nothing on the list can run, ready is empty and the job waits.
export function planWriter(readyList) {
  return readyList.length ? { first: readyList[0], fallbacks: readyList.slice(1) } : null;
}

export const noModelNotice = (role, skipped = []) => `No ${role} model can run now${skipped.length ? ` (${skipped.slice(0, 4).map((s) => `${s.entry}: ${s.why}`).join('; ')})` : ''}. The job waits and Canto tries again by itself every 15 minutes. It will not use a smaller model. Or change the ${role} list in Settings.`;

// A model that hits a limit mid-turn: the next ready model of the same list that is not the current one,
// not resting. null when the list is used up.
export function nextInRole(fallbacks, current, resting = () => null) {
  return fallbacks.find((c) => !resting(c.provider, c.model) && !(c.provider === current.provider && c.model === current.model)) ?? null;
}
