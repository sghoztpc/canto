// How much is left on the models other than Claude, in one shape, from the best source each has:
//   OmniRoute  its own quota API (/api/usage/provider-limits, /api/usage/quota): per account,
//              each limit with used, total and reset. OmniRoute already measures every free tier
//              it routes to, so Canto reads it rather than counting again.
//   DeepSeek   the official balance endpoint (/user/balance), as ppinkhasov/ai-usage reads it.
//   Gemini     Google has no "quota left" API, so Canto's own count (lib/usage.js) is used.
// Each entry: { id, name, free, lines: [{ label, used, total, left, resetAt }], note, exhausted }.

export const FREE_PROVIDERS = new Set(['omniroute', 'gemini']);

// Providers that report limits in their reply headers (Groq): what the last reply said.
// The minute's token window refills fast, so the daily request count is the main line.
export function rateLimitEntries(limits = {}, now = Date.now()) {
  return Object.entries(limits).map(([id, v]) => {
    const lines = [];
    if (v.requests) {
      const fresh = v.requests.resetAt > now; // Past the reset, the count is full again.
      lines.push({ label: 'Requests in its current limit window', used: fresh ? v.requests.limit - v.requests.left : 0, total: v.requests.limit, left: fresh ? Math.round((v.requests.left / v.requests.limit) * 100) : 100, resetAt: fresh ? v.requests.resetAt : null });
    }
    if (v.tokens) lines.push({ label: 'Tokens in its current limit window', used: 0, total: v.tokens.limit, left: 100, resetAt: null });
    const name = String(v.name ?? id).replace(/\s*\(free\)$/i, '');
    return { id, provider: id, name, tag: 'free', free: true, lines, note: `From its last reply, ${new Date(v.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}.`, exhausted: lines.some((l) => l.left === 0) };
  });
}

const pct = (used, total) => (total ? Math.max(0, Math.round(100 - (used / total) * 100)) : null);

// How OmniRoute names its connection types. Anything else is the type's id, capitalised.
const SERVICE_NAMES = { codex: 'Codex', openrouter: 'OpenRouter', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', 'github-copilot': 'GitHub Copilot', kilocode: 'Kilo Code' };
const serviceName = (type) => SERVICE_NAMES[type] ?? String(type).split(/[-_ ]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
// A limit with no display name is called by its key: "session" reads "Session".
const limitLabel = (key, q) => q.displayName || (key ? key[0].toUpperCase() + key.slice(1).replace(/[_-]+/g, ' ') : 'limit');

// OmniRoute: one entry per connection, named by the SERVICE it connects to (Codex, OpenRouter), never
// by the account: the account name is an email address. A connection whose service is unknown is
// "OmniRoute account N". The Codex plan's entry belongs to the codex provider (lib/codex.js), so
// when its limit is used up Auto skips Codex, not OmniRoute.
export function omniRouteEntries(limits, quota) {
  const types = new Map((quota?.providers ?? []).map((p) => [p.connectionId, typeof p.provider === 'string' ? p.provider.toLowerCase() : '']));
  const out = [];
  const seen = new Map(); // service name -> how many so far, so two of one service stay apart
  let n = 0;
  for (const [id, cache] of Object.entries(limits?.caches ?? {})) {
    n += 1;
    const lines = Object.entries(cache?.quotas ?? {})
      .filter(([, q]) => q && !q.unlimited && Number.isFinite(q.total) && q.total > 0)
      .map(([key, q]) => ({ label: limitLabel(key, q), used: q.used ?? 0, total: q.total, left: q.remainingPercentage ?? pct(q.used ?? 0, q.total), resetAt: q.resetAt ? Date.parse(q.resetAt) : null }));
    const type = types.get(id) || '';
    let name = type ? serviceName(type) : `OmniRoute account ${n}`;
    seen.set(name, (seen.get(name) ?? 0) + 1);
    if (seen.get(name) > 1) name = `${name} ${seen.get(name)}`;
    const isCodex = type === 'codex';
    out.push({ id: `omniroute:${id}`, provider: isCodex ? 'codex' : 'omniroute', name, tag: isCodex ? 'plan' : 'free', free: !isCodex, lines, exhausted: lines.some((l) => l.left === 0) });
  }
  return out;
}

// DeepSeek's answer: { is_available, balance_infos: [{ currency, total_balance }] }.
export function deepSeekEntry(balance) {
  const infos = balance?.balance_infos ?? [];
  const text = infos.map((b) => `${b.total_balance} ${b.currency}`).join(' + ') || 'unknown';
  const empty = balance && balance.is_available === false;
  const short = infos.map((b) => `${b.currency === 'CNY' ? '¥' : b.currency === 'USD' ? '$' : `${b.currency} `}${b.total_balance}`).join(' + ') || '?';
  return { id: 'api-deepseek', provider: 'api-deepseek', name: 'DeepSeek', tag: 'paid', free: false, lines: [], balance: short, note: `Balance: ${text}${empty ? ' (not enough to run)' : ''}`, exhausted: !!empty };
}

// Gemini from Canto's own count: today's requests per model, and its limit once Google named one.
export function geminiEntry(gemini) {
  if (!gemini) return null;
  const lines = (gemini.models ?? []).filter((m) => m.requests).map((m) => ({ label: m.id, used: m.requests, total: m.limit ?? null, left: m.limit ? pct(m.requests, m.limit) : null, resetAt: gemini.resetsAt ?? null }));
  const note = `${gemini.requests ?? 0} requests today (counted by Canto; Google shows no quota left)${gemini.lastLimited ? `, last limit hit on ${gemini.lastLimited.model}` : ''}`;
  const perModel = lines.map((l) => `${l.label} ${l.used}`).join(', ');
  return { id: 'gemini', provider: 'gemini', name: 'Google', tag: 'grading', free: true, lines: lines.filter((l) => l.total), requests: gemini.requests ?? 0, note: perModel ? `${note}
Today: ${perModel}` : note, exhausted: lines.some((l) => l.left === 0) };
}

const getJson = async (url, headers, ms = 6000) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

// Reads every source; one that fails shows its error instead of stopping the rest.
export async function readProviderUsage({ omniBase, omniKey, deepseek, gemini = null, keyless = [], rateLimits = {} }) {
  const out = [];
  if (omniBase && omniKey) {
    try {
      const h = { authorization: `Bearer ${omniKey}` };
      const [limits, quota] = await Promise.all([getJson(`${omniBase}/api/usage/provider-limits`, h), getJson(`${omniBase}/api/usage/quota`, h).catch(() => null)]);
      out.push(...omniRouteEntries(limits, quota));
    } catch (err) {
      out.push({ id: 'omniroute', provider: 'omniroute', name: 'OmniRoute', free: true, lines: [], note: `Could not read its quota: ${err.message}` });
    }
  }
  if (deepseek?.apiKey) {
    try {
      const base = deepseek.baseUrl.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
      out.push(deepSeekEntry(await getJson(`${base}/user/balance`, { authorization: `Bearer ${deepseek.apiKey}` })));
    } catch (err) {
      out.push({ id: 'api-deepseek', provider: 'api-deepseek', name: 'DeepSeek', free: false, lines: [], note: `Could not read the balance: ${err.message}` });
    }
  }
  out.push(...rateLimitEntries(rateLimits));
  // Gemini only grades now, so its count is no longer shown (geminiEntry is kept for its tests).
  const g = gemini ? geminiEntry(gemini) : null;
  if (g) out.push(g);
  if (keyless?.length) out.push({ id: 'keyless', provider: 'keyless', name: keyless.join(' · '), tag: 'free', free: true, lines: [], status: 'no account', note: 'Free with no account. They show no quota; Canto rests one when it says "too many requests".' });
  return out;
}
