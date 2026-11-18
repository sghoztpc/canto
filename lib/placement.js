// Where a provider's models go in the team, by a fixed rule (no model is called, 0 tokens).
//   small or fast  -> the Light list, and the research and reading crews
//   mid            -> the Standard list, and the code and writing crews
//   big            -> the Heavy list
// Small: 20B parameters or fewer, or flash, mini, lite, small, nano or instant in the name.
// Big: 200B or more, or pro, max, large or ultra in the name (so also "v4-pro"; 405b is a size).
// Big wins over small if a name says both. Anything else is mid.
//
// New models are added at the END of each list, after the user's own entries, at most 2 per
// provider per list. Nothing is reordered or removed, nothing is twice in a list, the router
// (grader) list is never touched, and Claude, Gemini and Fable models are never placed.
import { validCrewEntry } from './crew.js';

export const MAX_PER_PROVIDER = 2;
export const MAX_LIST = 12; // The longest list a team or crew may have (lib/team.js, lib/crew.js).
const CLASSES = ['light', 'standard', 'heavy'];
const CREW_OF = { light: ['research', 'reading'], standard: ['code', 'writing'], heavy: [] };
const NEVER = /claude|gemini|fable/i;

const SMALL_WORDS = new Set(['flash', 'mini', 'lite', 'small', 'nano', 'instant', 'ministral']);
const BIG_WORDS = new Set(['pro', 'max', 'large', 'ultra']);

// A size in billions, from the model's id, name or listed size: "8b", "gpt-oss:20b", "2.4t". The largest
// wins, and the active size of a mixture model ("a55b", "a3b") is not counted. Null when none is given.
export function sizeInBillions(...texts) {
  let best = null;
  for (const text of texts) {
    for (const [, n, unit] of String(text ?? '').toLowerCase().matchAll(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s?([bt])(?![a-z0-9])/g)) {
      const size = Number(n) * (unit === 't' ? 1000 : 1);
      if (best === null || size > best) best = size;
    }
  }
  return best;
}

// 'small', 'mid' or 'big'. model: an id, or { id, name, size }.
export function sizeClass(model) {
  const m = typeof model === 'string' ? { id: model } : model ?? {};
  const words = new Set(`${m.id ?? ''} ${m.name ?? ''}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const size = sizeInBillions(m.id, m.name, m.size);
  if ((size !== null && size >= 200) || [...BIG_WORDS].some((w) => words.has(w))) return 'big';
  if ((size !== null && size <= 20) || [...SMALL_WORDS].some((w) => words.has(w))) return 'small';
  return 'mid';
}

const LEVEL = { small: 'light', mid: 'standard', big: 'heavy' };

// providerId: such as "api-groq". models: ids, or { id, name, size, context } as the listing gave them,
// already filtered to chat models. Returns the entries ("api-groq:model") for each list, at most
// MAX_PER_PROVIDER each, in the order the models came.
export function placeModels(providerId, models, { perList = MAX_PER_PROVIDER } = {}) {
  const out = { light: [], standard: [], heavy: [], crews: { research: [], reading: [], code: [], writing: [] } };
  if (!providerId || NEVER.test(providerId) || providerId === 'auto') return out;
  for (const model of models ?? []) {
    const id = typeof model === 'string' ? model : model?.id;
    const entry = `${providerId}:${id}`;
    if (typeof id !== 'string' || NEVER.test(`${id} ${model?.name ?? ''}`) || !validCrewEntry(entry)) continue;
    const level = LEVEL[sizeClass(model)];
    if (out[level].length < perList) out[level].push(entry);
    for (const job of CREW_OF[level]) if (out.crews[job].length < perList) out.crews[job].push(entry);
  }
  return out;
}

const providerOf = (entry) => String(entry).slice(0, Math.max(0, String(entry).indexOf(':')));

// Adds a placement to the team and crews. team and crews are as in settings; neither is changed.
// seen: the entries placed before, so a model the user took out is not put back. Returns the new
// team and crews, the new seen set (the old one and what was added now), and how many entries were added.
export function appendPlaced({ team, crews }, placed, seen = []) {
  const known = new Set(seen);
  const added = [];
  const full = new Set(); // Lists that had no room for a model that belonged in them.
  const next = (list, wanted, name) => {
    const out = [...(list ?? [])];
    for (const entry of wanted) {
      const provider = providerOf(entry);
      if (out.includes(entry) || known.has(entry)) continue;
      if (out.length >= MAX_LIST) { full.add(name); continue; }
      if (out.filter((e) => providerOf(e) === provider).length >= MAX_PER_PROVIDER) continue;
      out.push(entry);
      added.push(entry);
    }
    return out;
  };
  const nextTeam = { ...team };
  for (const level of CLASSES) nextTeam[level] = next(team?.[level], placed[level] ?? [], level); // The router list stays as it was.
  const nextCrews = { ...crews };
  for (const job of Object.keys(placed.crews ?? {})) nextCrews[job] = next(crews?.[job], placed.crews[job], `${job} crew`);
  return { team: nextTeam, crews: nextCrews, seen: [...new Set([...known, ...added])], added: added.length, full: [...full] };
}

// The team and crews without a provider's models, for when the provider is removed. Every list, the router too.
export function dropProvider({ team, crews }, providerId) {
  const keep = (list) => (list ?? []).filter((e) => providerOf(e) !== providerId);
  const nextTeam = { ...team };
  for (const role of Object.keys(team ?? {})) if (Array.isArray(team[role])) nextTeam[role] = keep(team[role]);
  const nextCrews = Object.fromEntries(Object.entries(crews ?? {}).map(([job, list]) => [job, keep(list)]));
  return { team: nextTeam, crews: nextCrews };
}
