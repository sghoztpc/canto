import test from 'node:test';
import assert from 'node:assert/strict';
import { createCooldowns, retryAfterMs } from '../lib/cooldowns.js';
import { resolveChain } from '../lib/team.js';
import { ProviderError } from '../lib/providers.js';
import { restingCard } from '../public/usage-view.js';

test('Retry-After is read as seconds or as a date', () => {
  assert.equal(retryAfterMs('30'), 30_000);
  assert.equal(retryAfterMs(new Date(1_000_000 + 90_000).toUTCString(), 1_000_000), 90_000);
  assert.equal(retryAfterMs(null), null);
  assert.equal(retryAfterMs('soon'), null);
});

test('a 429 rests that model; 402 and 401 rest the whole provider; other errors do nothing', () => {
  let t = 1_000_000;
  const c = createCooldowns(null, { now: () => t });
  c.note('api-deepseek', 'deepseek-flash', new ProviderError('slow down', { status: 429, retryAfter: 30_000 }));
  assert.equal(c.active('api-deepseek', 'deepseek-flash').why, 'rate limited');
  assert.equal(c.active('api-deepseek', 'deepseek-v4-pro'), null); // Only that model.
  t += 31_000;
  assert.equal(c.active('api-deepseek', 'deepseek-flash'), null); // The rest is over.

  c.note('api-deepseek', 'deepseek-flash', new ProviderError('no money', { status: 402 }));
  assert.equal(c.active('api-deepseek', 'deepseek-v4-pro').why, 'no balance left');
  c.clear('api-deepseek');
  assert.equal(c.active('api-deepseek', 'deepseek-v4-pro'), null);

  assert.equal(c.note('gemini', 'x', new ProviderError('server broke', { status: 500 })), null);
  assert.equal(c.note('gemini', 'x', new ProviderError('no status')), null);
  // A 429 without Retry-After rests a minute, and never more than an hour.
  assert.equal(c.note('gemini', 'a', new ProviderError('', { status: 429 })).until - t, 60_000);
  assert.equal(c.note('gemini', 'b', new ProviderError('', { status: 429, retryAfter: 9e9 })).until - t, 3_600_000);
});

test('a resting model is skipped, unless every model on the list is resting', () => {
  const status = { 'api-deepseek': { available: true, models: ['deepseek-flash'] }, gemini: { available: true, models: ['gemini-flash-latest'] } };
  const entries = ['api-deepseek:deepseek-flash', 'gemini:gemini-flash-latest'];
  const one = resolveChain(entries, status, { resting: (p) => (p === 'api-deepseek' ? { label: 'rate limited, resting until 14:05' } : null) });
  assert.deepEqual(one.ready.map((r) => r.provider), ['gemini']);
  assert.match(one.skipped[0].why, /resting until/);
  const all = resolveChain(entries, status, { resting: () => ({ label: 'rate limited' }) });
  assert.deepEqual(all.ready.map((r) => r.provider), ['api-deepseek', 'gemini']); // Tried anyway, in order.
});

test('the usage panel lists resting models only when there are some', () => {
  assert.equal(restingCard([], 0), null);
  assert.equal(restingCard([{ key: 'gemini:x', until: 5, why: 'rate limited' }], 10), null); // Already over.
});
