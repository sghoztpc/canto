// Pacing for the eval runners (eval/run.mjs, eval/bughunt.mjs). Some providers limit requests per minute per model:
// Gemini 4 through Antigravity answers "429, all credentials are cooling down" after a short burst, and a call made
// during the cooldown fails at once. A run that sends three requests together then loses everything behind them.
// So: those models run one request at a time with a gap, and a rate-limit answer is waited out, not recorded as a failure.

export const isRateLimited = (message) => /cooling down|rate limit|too many requests|\b429\b|tokens per minute|requests per minute/i.test(String(message ?? ''));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fn: async () => result. Tries up to `tries` times. A throw that shouldRetry accepts, or a result that
// shouldRetryResult accepts, waits waitMs (doubling each time) and tries again; the last failure is returned/thrown.
export async function withRetry(fn, { tries = 4, waitMs = 45_000, sleep: wait = sleep, shouldRetry = () => false, shouldRetryResult = () => false } = {}) {
  let delay = waitMs;
  for (let attempt = 1; ; attempt++) {
    let result;
    try {
      result = await fn();
    } catch (err) {
      if (attempt >= tries || !shouldRetry(err)) throw err;
      await wait(delay); delay *= 2;
      continue;
    }
    if (attempt >= tries || !shouldRetryResult(result)) return result;
    await wait(delay); delay *= 2;
  }
}

// The pace of one model entry ("provider:model[@effort]"): serial = its calls run one at a time; gapMs = pause between them.
export function paceFor(model) {
  return /^antigravity:/.test(String(model ?? '')) ? { serial: true, gapMs: 6000 } : { serial: false, gapMs: 0 };
}
