import test from 'node:test';
import assert from 'node:assert/strict';
import { pickGemini, antigravityWire } from '../lib/antigravity.js';
import { pickModels } from '../lib/omniroute.js';
import { classOf } from '../lib/levels.js';
import { contextSize } from '../lib/contextsize.js';
import { omniRouteEntries } from '../lib/providerusage.js';

const IDS = [
  'antigravity/gemini-3.8-flash-high', 'antigravity/gemini-3.8-flash-low', 'antigravity/gemini-pro-agent', 'antigravity/gemini-3.1-flash-lite',
  'antigravity/gemini-3.1-flash-image', // an image model: not a chat model
  'antigravity/claude-opus-5-5-high', 'antigravity/claude-sonnet-5-5-low', 'antigravity/gpt-oss-120b-medium', // not Gemini
  'no-think/antigravity/claude-sonnet-4-6', // a no-think alias of a Claude model
  'openrouter/google/gemini-4-neon', 'dva/gemini-3-7-flash-high', // Gemini, but through other providers
  'cx/gpt-6.2-sol', 'my-combo',
];

test('pickGemini: only the Gemini chat models of the Antigravity connection, without the prefix, sorted', () => {
  assert.deepEqual(pickGemini(IDS), ['gemini-3.1-flash-lite', 'gemini-3.8-flash-high', 'gemini-3.8-flash-low', 'gemini-pro-agent']);
  assert.deepEqual(pickGemini([]), []);
  assert.deepEqual(pickGemini(['antigravity/claude-opus-5-5-high']), []);
});

test('antigravityWire puts the connection prefix back', () => {
  assert.equal(antigravityWire('gemini-3.8-flash-high'), 'antigravity/gemini-3.8-flash-high');
});

test('the OmniRoute provider no longer lists the Antigravity models (they have their own provider)', () => {
  const listed = pickModels([...IDS, 'openrouter/some:free']);
  assert.ok(!listed.some((id) => /antigravity/.test(id)), listed.join(', '));
  assert.ok(listed.includes('my-combo') && listed.includes('openrouter/some:free'));
});

test('classes: flash-lite light, flash standard, pro heavy; the context size is known', () => {
  assert.equal(classOf('antigravity', 'gemini-3.1-flash-lite'), 'light');
  assert.equal(classOf('antigravity', 'gemini-3.8-flash-high'), 'standard');
  assert.equal(classOf('antigravity', 'gemini-pro-agent'), 'heavy');
  assert.equal(classOf('antigravity', 'gemini-3.1-pro-low'), 'heavy');
  assert.ok(contextSize('antigravity', 'gemini-3.8-flash-high') >= 200_000);
});

test('the quota of an Antigravity connection belongs to the antigravity provider, so Auto skips it when it is used up', () => {
  const quota = { providers: [{ connectionId: 'c1', provider: 'antigravity' }, { connectionId: 'c2', provider: 'openrouter' }] };
  const limits = { caches: { c1: { quotas: { daily: { total: 100, used: 100, remainingPercentage: 0 } } }, c2: { quotas: { daily: { total: 50, used: 1 } } } } };
  const entries = omniRouteEntries(limits, quota);
  assert.deepEqual(entries.map((e) => [e.provider, e.name, e.exhausted]), [['antigravity', 'Antigravity', true], ['omniroute', 'OpenRouter', false]]);
});

test('visibleGemini: a model that failed for good (not in the live catalog) is hidden; a cooling-down one is not', async () => {
  const { visibleGemini } = await import('../lib/antigravity.js');
  const { markBroken, isBroken } = await import('../lib/omniroute.js');
  const ids = ['antigravity/gemini-3.8-flash-high', 'antigravity/gemini-pro-agent', 'antigravity/gemini-4-argon-high'];
  assert.deepEqual(visibleGemini(ids), ['gemini-3.8-flash-high', 'gemini-4-argon-high', 'gemini-pro-agent']);
  markBroken('antigravity/gemini-pro-agent', 1_000);
  assert.ok(isBroken('antigravity/gemini-pro-agent', 1_500));
  assert.deepEqual(visibleGemini(ids, 1_500), ['gemini-3.8-flash-high', 'gemini-4-argon-high']);
  assert.deepEqual(visibleGemini(ids, 1_000 + 25 * 3600_000), ['gemini-3.8-flash-high', 'gemini-4-argon-high', 'gemini-pro-agent']); // a day later it is tried again
});

test('omniroute: "all credentials are cooling down" is a rest, not a permanent failure', async () => {
  const { isPermanentFailure } = await import('../lib/omniroute.js');
  assert.equal(isPermanentFailure(404, "Model 'x' is not available in the active live catalog for provider 'antigravity'."), true);
  assert.equal(isPermanentFailure(400, 'Requested entity was not found.'), true);
  assert.equal(isPermanentFailure(400, 'All credentials for model gemini-3.1-flash-lite are cooling down'), false);
  assert.equal(isPermanentFailure(429, 'rate limited'), false);
  assert.equal(isPermanentFailure(404, 'quota exceeded'), false);
});
