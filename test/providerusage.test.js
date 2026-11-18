import test from 'node:test';
import assert from 'node:assert/strict';
import { omniRouteEntries, deepSeekEntry, geminiEntry, readProviderUsage } from '../lib/providerusage.js';

test("OmniRoute's own quota becomes one entry per account, with what is left", () => {
  const limits = { caches: { abc12345: { quotas: {
    free_daily: { used: 50, total: 50, remainingPercentage: 0, resetAt: '2026-11-18T00:00:00.000Z', displayName: 'Free-tier requests (daily)' },
    free_rpm: { used: 2, total: 20, remainingPercentage: 90, resetAt: null, displayName: 'Per minute' },
    tokens: { unlimited: true },
  } } } };
  const quota = { providers: [{ connectionId: 'abc12345', name: 'OpenRouter Primary' }] };
  const [e] = omniRouteEntries(limits, quota);
  assert.equal(e.name, 'OpenRouter (OmniRoute)');
  assert.equal(e.lines.length, 2); // The unlimited one is left out.
  assert.equal(e.lines[0].left, 0);
  assert.equal(e.exhausted, true);
  assert.deepEqual(omniRouteEntries({}, null), []);
});

test("DeepSeek's balance and Canto's Gemini count read as entries", () => {
  const d = deepSeekEntry({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '4.20' }] });
  assert.match(d.note, /4\.20 USD/);
  assert.equal(d.exhausted, false);
  assert.equal(deepSeekEntry({ is_available: false, balance_infos: [] }).exhausted, true);
  const g = geminiEntry({ requests: 7, resetsAt: 1, models: [{ id: 'flash', requests: 5, limit: 5 }, { id: 'lite', requests: 2, limit: null }], lastLimited: { model: 'flash' } });
  assert.equal(g.lines[0].left, 0);
  assert.equal(g.exhausted, true);
  assert.match(g.note, /7 requests today.*flash/);
  assert.equal(geminiEntry(null), null);
});

test('a source that fails shows its error and the others still come back', async () => {
  const list = await readProviderUsage({ omniBase: 'http://127.0.0.1:1', omniKey: 'x', gemini: { requests: 0, models: [] } });
  assert.equal(list[0].provider, 'omniroute');
  assert.match(list[0].note, /Could not read/);
  assert.equal(list[1].provider, 'gemini');
});

test("Groq's limits from its reply headers show as a usage entry", async () => {
  const { noteRateLimits, getRateLimits, durationMs } = await import('../lib/apiproviders.js');
  const { rateLimitEntries } = await import('../lib/providerusage.js');
  assert.equal(durationMs('1m26.4s'), 86_400);
  assert.equal(durationMs('577ms'), 577);
  const h = new Map([['x-ratelimit-limit-requests', '1000'], ['x-ratelimit-remaining-requests', '999'], ['x-ratelimit-reset-requests', '1m26.4s'], ['x-ratelimit-limit-tokens', '8000'], ['x-ratelimit-remaining-tokens', '7923'], ['x-ratelimit-reset-tokens', '577ms']]);
  noteRateLimits('api-groq', 'Groq (free)', h, 1_000_000);
  const [e] = rateLimitEntries({ 'api-groq': getRateLimits()['api-groq'] }, 1_000_000);
  assert.equal(e.name, 'Groq');
  assert.deepEqual([e.lines[0].used, e.lines[0].total], [1, 1000]);
  // After the reset time the day's count is full again.
  assert.equal(rateLimitEntries({ 'api-groq': getRateLimits()['api-groq'] }, 1_000_000 + 100_000)[0].lines[0].used, 0);
  noteRateLimits('api-none', 'None', new Map(), 1); // No headers: nothing kept.
  assert.equal(getRateLimits()['api-none'], undefined);
});
