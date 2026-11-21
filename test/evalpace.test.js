import test from 'node:test';
import assert from 'node:assert/strict';
import { isRateLimited, withRetry, paceFor } from '../eval/pace.js';

test('isRateLimited: cooldowns and 429-style errors are a wait, other errors are not', () => {
  assert.equal(isRateLimited('Antigravity (antigravity/gemini-4-neon-medium): All credentials for model gemini-4-neon-medium are cooling down Retry, or choose another model.'), true);
  assert.equal(isRateLimited('The reviewer could not be reached: Cerebras: Tokens per minute limit exceeded'), true);
  assert.equal(isRateLimited('HTTP 429 Too Many Requests'), true);
  assert.equal(isRateLimited('Groq: Rate limit reached for model'), true);
  assert.equal(isRateLimited('Model not in the live catalog'), false);
  assert.equal(isRateLimited('LLM7.io: The account has no balance left.'), false);
  assert.equal(isRateLimited(''), false);
});

test('withRetry: waits and tries again on a rate limit, gives up after the tries, and never retries other errors', async () => {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  let calls = 0;
  const flaky = async () => { calls++; if (calls < 3) { const e = new Error('cooling down'); throw e; } return 'done'; };
  assert.equal(await withRetry(flaky, { tries: 4, waitMs: 1000, sleep, shouldRetry: (e) => isRateLimited(e.message) }), 'done');
  assert.deepEqual(waits, [1000, 2000]); // the wait grows
  calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new Error('cooling down'); }, { tries: 3, waitMs: 10, sleep, shouldRetry: (e) => isRateLimited(e.message) }), /cooling down/);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new Error('no balance left'); }, { tries: 5, waitMs: 10, sleep, shouldRetry: (e) => isRateLimited(e.message) }), /no balance/);
  assert.equal(calls, 1);
});

test('withRetry also retries a result the caller marks as a rate limit (the eval routes answer with ok:false, not a throw)', async () => {
  const sleep = async () => {};
  const answers = [{ ok: false, error: 'All credentials are cooling down' }, { ok: true, text: 'hi' }];
  const out = await withRetry(async () => answers.shift(), { tries: 3, waitMs: 1, sleep, shouldRetryResult: (r) => !r.ok && isRateLimited(r.error) });
  assert.equal(out.ok, true);
});

test('paceFor: Gemini through Antigravity is paced one request at a time with a gap; others run as before', () => {
  assert.deepEqual(paceFor('antigravity:gemini-4-neon-high'), { serial: true, gapMs: 6000 });
  assert.deepEqual(paceFor('codex:gpt-6.2-sol@high'), { serial: false, gapMs: 0 });
  assert.deepEqual(paceFor('claude:claude-opus-5-5'), { serial: false, gapMs: 0 });
  assert.deepEqual(paceFor(''), { serial: false, gapMs: 0 });
});
