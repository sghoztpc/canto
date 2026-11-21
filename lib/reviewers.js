// The reviewer chain: who judges a review, and who is asked a second time. Pure apart from the `review` function
// it is given (server.js passes one that calls the model), so every branch can be tested without a server.
import { mergeSecondOpinion } from './review.js';

const key = (c) => `${c.provider}:${c.model}`;

// ready: the reviewer list's candidates that can run now, in order; skipped: the ones that cannot, with why
// ([{entry, why}]); review(candidate, checks) -> the judgedReview shape {ok, checks, usage, error}; checks: what to
// judge (the standard's check objects); avoid: a Set of "provider:model" that already failed in this review (shared
// across its module calls, so a dead reviewer is not asked again for every module; never all of them).
//
// The first reviewer that gives a usable answer judges. Then a second, different reviewer re-judges only the checks
// that failed: a fail that one does not repeat becomes `uncertain` (lib/review.js mergeSecondOpinion).
// Returns {ok, checks, usage, models, reviewer, second, noSecond} or {ok: false, error, checks: [], usage, models?}.
// models: {"provider:model": {input, cacheRead, cacheWrite, output}}; noSecond: why no second opinion was asked.
export async function judgeChain({ ready: all = [], skipped = [], review, checks, avoid = null }) {
  const ready = avoid?.size && all.some((c) => !avoid.has(key(c))) ? all.filter((c) => !avoid.has(key(c))) : all;
  if (!ready.length) return { ok: false, error: 'No reviewer model can run now.', checks: [], usage: {}, skipped };
  const models = {};
  const usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const run = async (c, todo) => {
    const r = await review(c, todo);
    const t = (models[key(c)] ??= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
    for (const k of Object.keys(t)) t[k] += Number(r.usage?.[k]) || 0;
    for (const k of Object.keys(usage)) usage[k] += Number(r.usage?.[k]) || 0;
    return r;
  };
  let first = null;
  let reviewer = null;
  let error = '';
  for (const c of ready) {
    const r = await run(c, checks);
    if (r.ok) { first = r; reviewer = c; break; }
    error = r.error;
    avoid?.add(key(c));
  }
  if (!first) return { ok: false, error, checks: [], usage, models };
  const failedIds = new Set(first.checks.filter((c) => c.status === 'fail').map((c) => c.id));
  const other = ready.find((c) => key(c) !== key(reviewer));
  let result = first.checks;
  let second = null;
  let secondError = '';
  if (failedIds.size && other) {
    const r = await run(other, checks.filter((c) => failedIds.has(c.id)));
    if (r.ok) { result = mergeSecondOpinion(first.checks, r.checks); second = other; } else secondError = `${key(other)}: ${String(r.error).slice(0, 200)}`;
  }
  const noSecond = second ? '' : !failedIds.size ? 'nothing failed' : !other ? `no second reviewer can run (${skipped.map((x) => `${x.entry}: ${x.why}`).join('; ') || 'the reviewer list has one model'})` : `the second reviewer gave no usable answer (${secondError})`;
  return { ok: true, checks: result, usage, models, reviewer, second, noSecond };
}

// Settings -> {"team.light": [...], "roles.writer": [...]}: every list of model entries, for the dead-model check.
export function listsFromSettings(settings) {
  const lists = {};
  for (const [k, v] of Object.entries(settings?.team ?? {})) if (Array.isArray(v)) lists[`team.${k}`] = v;
  for (const [k, v] of Object.entries(settings?.roles ?? {})) if (Array.isArray(v)) lists[`roles.${k}`] = v;
  return lists;
}
