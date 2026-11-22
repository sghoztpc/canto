// Rate-limit memory (an idea from Pygg): when a provider says "too many requests" or "no
// balance", the model (or the whole provider) rests, and Auto and the agents skip it until then
// instead of trying it again on every message. Kept in data/cooldowns.json, so a restart keeps it.
//   429 too many requests  -> that model, for the provider's Retry-After (60 s if none, 1 h at most)
//   402 no balance         -> the whole provider, 6 hours
//   401/403 key refused    -> the whole provider, until its key changes (24 h at most)
import { readFile, writeFile } from 'node:fs/promises';

const MINUTE = 60_000;
const RULES = {
  429: { scope: 'model', ms: (retry) => Math.min(Math.max(retry ?? MINUTE, 5_000), 60 * MINUTE), why: 'rate limited' },
  402: { scope: 'provider', ms: () => 6 * 60 * MINUTE, why: 'no balance left' },
  401: { scope: 'provider', ms: () => 24 * 60 * MINUTE, why: 'API key refused' },
  403: { scope: 'provider', ms: () => 24 * 60 * MINUTE, why: 'API key refused' },
};

// "Retry-After: 30" or an HTTP date, in ms; null when missing or unreadable.
export function retryAfterMs(header, now = Date.now()) {
  if (header == null || header === '') return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export function createCooldowns(file, { now = () => Date.now() } = {}) {
  let entries = {}; // "provider:model" or "provider:*" -> { until, why, status }
  const ready = file ? readFile(file, 'utf8').then((t) => { entries = JSON.parse(t) ?? {}; }).catch((err) => { if (err?.code !== 'ENOENT') console.error('Could not load cooldowns:', err.message); }) : Promise.resolve();
  const save = () => (file ? writeFile(file, JSON.stringify(entries)).catch((err) => console.error('Could not save cooldowns:', err.message)) : Promise.resolve());
  const prune = () => { for (const [k, e] of Object.entries(entries)) if (e.until <= now()) delete entries[k]; };

  return {
    ready,
    // Records an error if it is one that calls for a rest. Returns the entry, or null.
    note(provider, model, err) {
      const rule = RULES[err?.status];
      if (!rule || !provider) return null;
      const key = `${provider}:${rule.scope === 'model' ? model : '*'}`;
      const entry = { until: now() + rule.ms(err.retryAfter), why: rule.why, status: err.status };
      entries[key] = entry;
      save();
      return entry;
    },
    // Why this model is resting now, or null.
    active(provider, model) {
      prune();
      return entries[`${provider}:${model}`] ?? entries[`${provider}:*`] ?? null;
    },
    // A provider's rests end, for example when its key is changed.
    clear(provider) {
      for (const k of Object.keys(entries)) if (k.startsWith(`${provider}:`)) delete entries[k];
      save();
    },
    list() {
      prune();
      return Object.entries(entries).map(([key, e]) => ({ key, ...e }));
    },
  };
}

// "rate limited, resting until 14:05"
export const restLabel = (entry) => `${entry.why}, resting until ${new Date(entry.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;
