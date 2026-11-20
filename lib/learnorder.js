// Learning the writer order from results. After each review round, every writer model that worked in that round
// gets the round's pass rate. The writer list is then reordered by those results, within the user's rules:
//   - Claude stays last (claudeLast in lib/team.js).
//   - A model moves ahead of another only if it is not from a smaller class (light < standard < heavy), so the
//     order never "drops to a smaller model".
//   - Only models with at least MIN_SAMPLES results move, and only for a clear lead (MARGIN).
// Pure: the server keeps the scores in data/model-scores.json and turns this off with settings.learnOrder = false.

export const KEEP = 20; // results kept per model: the last 20 rounds
export const MIN_SAMPLES = 3;
export const MARGIN = 0.05;

// scores: {"codex:gpt-6.2-sol": [{at, rate}]}. Returns new scores with `rate` (0..1) added for each model.
export function recordOutcome(scores, models, rate, at = Date.now()) {
  const out = { ...(scores ?? {}) };
  if (!Number.isFinite(rate)) return out;
  for (const m of new Set(models ?? [])) out[m] = [...(out[m] ?? []), { at, rate }].slice(-KEEP);
  return out;
}

export function average(scores, model) {
  const list = scores?.[model] ?? [];
  if (list.length < MIN_SAMPLES) return null;
  return list.reduce((n, r) => n + r.rate, 0) / list.length;
}

// ready: [{provider, model, entry}] in the list's order. rankOf(provider, model) -> 1 light, 2 standard, 3 heavy.
// Returns {order, moved: [{up, over, upRate, overRate}]}.
export function learnedOrder(ready, scores, rankOf) {
  const order = [...ready];
  const key = (r) => `${r.provider}:${r.model}`;
  const moved = [];
  for (let pass = 0; pass < order.length; pass++) {
    let swapped = false;
    for (let i = 0; i + 1 < order.length; i++) {
      const a = order[i];
      const b = order[i + 1];
      if (a.provider === 'claude' || b.provider === 'claude') continue;
      const ra = average(scores, key(a));
      const rb = average(scores, key(b));
      if (rb === null || (ra !== null && rb <= ra + MARGIN)) continue;
      if (ra === null) continue; // Nothing known about a: keep the user's order.
      if (rankOf(b.provider, b.model) < rankOf(a.provider, a.model)) continue;
      order[i] = b;
      order[i + 1] = a;
      moved.push({ up: key(b), over: key(a), upRate: Math.round(rb * 100), overRate: Math.round(ra * 100) });
      swapped = true;
    }
    if (!swapped) break;
  }
  return { order, moved };
}

export const orderNote = (moved) => (moved.length
  ? `Writer order learned from review results: ${moved.map((m) => `${m.up} (${m.upRate}% of checks passed) now goes before ${m.over} (${m.overRate}%)`).join('; ')}. To keep your own order, set "learnOrder": false in Settings.`
  : '');
