import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createUsageStore, nextPacificMidnight, pacificDay } from '../lib/usage.js';
import { geminiHealth } from '../lib/providers.js';
import { formatReset, geminiGroups, modelCaution } from '../public/controls.js';

async function withStore(fn, start = Date.UTC(2026, 10, 4, 12)) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-usage-'));
  const file = path.join(dir, 'usage.json');
  const time = { now: start };
  const store = createUsageStore(file, { clock: () => time.now });
  try {
    await fn({ store, file, time });
  } finally {
    await store.flush();
    await rm(dir, { recursive: true, force: true });
  }
}

// The shape the Claude CLI really sends, trimmed.
const EVENT = {
  status: 'allowed_warning', resetsAt: 1794232800, rateLimitType: 'seven_day', utilization: 0.68,
  unifiedWindows: {
    seven_day: { utilization: 0.68, resetsAt: 1794232800, status: 'allowed' },
    five_hour: { utilization: 0.18, resetsAt: 1793808000, status: 'allowed' },
  },
};

test('Claude limits become percentages, session first', () => withStore(({ store, time }) => {
  time.now = 1793800000000;
  store.claudeLimits(EVENT);
  const { windows, updated } = store.summary().claude;
  assert.equal(updated, time.now);
  assert.deepEqual(windows.map((w) => [w.id, w.label, w.percent]), [['five_hour', 'Current session', 18], ['seven_day', 'Weekly, all models', 68]]);
  assert.equal(windows[0].resetsAt, 1793808000000);
}));

test('a limit window that has reset reads as empty', () => withStore(({ store, time }) => {
  time.now = 1793800000000;
  store.claudeLimits(EVENT);
  time.now = 1793808000001;
  const [session, week] = store.summary().claude.windows;
  assert.equal(session.percent, 0);
  assert.equal(session.expired, true);
  assert.equal(week.percent, 68);
}));

test('bad limit data from outside is ignored', () => withStore(({ store }) => {
  store.claudeLimits(null);
  store.claudeLimits({ unifiedWindows: { five_hour: { utilization: 'lots' }, '../evil': { utilization: 0.5 } } });
  assert.equal(store.summary().claude, null);
  store.claudeLimits({ unifiedWindows: { five_hour: { utilization: 7 } } });
  assert.equal(store.summary().claude.windows[0].percent, 100);
}));

test('Gemini counts add up, and a new Pacific day clears them', () => withStore(({ store, time }) => {
  store.geminiRequest('gemini-3.5-flash');
  store.geminiRequest('gemini-3.5-flash');
  store.geminiTokens('gemini-3.5-flash', 120);
  store.geminiTokens('gemini-3.5-flash', undefined);
  store.geminiRequest('gemini-flash-lite-latest');
  const summary = store.summary().gemini;
  assert.equal(summary.requests, 3);
  assert.equal(summary.tokens, 120);
  assert.equal(summary.models[0].id, 'gemini-3.5-flash');
  time.now += 24 * 3600 * 1000;
  assert.equal(store.summary().gemini.requests, 0);
}));

test('a Gemini daily limit is kept only when Google states it', () => withStore(({ store, time }) => {
  const reply = (quotaId, quotaValue) => ({ error: { details: [{ violations: [{ quotaId, quotaValue }] }] } });
  store.geminiRequest('a');
  store.geminiRequest('b');
  store.geminiLimited('a', reply('GenerateRequestsPerDayPerProjectPerModel-FreeTier', '20'));
  store.geminiLimited('b', reply('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '5'));
  store.geminiLimited('b', null);
  const summary = store.summary().gemini;
  assert.equal(summary.models.find((m) => m.id === 'a').limit, 20);
  assert.equal(summary.models.find((m) => m.id === 'b').limit, null);
  assert.equal(summary.lastLimited.model, 'b');
  time.now += 24 * 3600 * 1000;
  store.geminiRequest('a');
  assert.equal(store.summary().gemini.models[0].limit, 20);
  assert.equal(store.summary().gemini.lastLimited, null);
}));

test('usage survives a restart', () => withStore(async ({ store, file, time }) => {
  store.geminiRequest('gemini-3.5-flash');
  store.claudeLimits({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: Math.floor(time.now / 1000) + 60 } } });
  await store.flush();
  const again = createUsageStore(file, { clock: () => time.now });
  await again.load();
  assert.equal(again.summary().gemini.requests, 1);
  assert.equal(again.summary().claude.windows[0].percent, 50);
}));

test('the Pacific day boundary is midnight there', () => {
  const beforeMidnight = Date.UTC(2026, 10, 5, 7, 59, 0); // 23:59 PST.
  assert.equal(pacificDay(beforeMidnight), '2026-11-04');
  assert.equal(nextPacificMidnight(beforeMidnight), Date.UTC(2026, 10, 5, 8, 0, 0));
  assert.equal(pacificDay(nextPacificMidnight(beforeMidnight)), '2026-11-05');
});

test('model health reads from the status and the wait', () => {
  assert.deepEqual(geminiHealth(200, 900), { status: 'ok', ms: 900 });
  assert.deepEqual(geminiHealth(200, 4800), { status: 'slow', ms: 4800 });
  assert.equal(geminiHealth(503).status, 'busy');
  assert.equal(geminiHealth(429).status, 'limited');
  assert.equal(geminiHealth(0).status, 'silent');
});

test('Gemini models group by star, newest first', () => {
  const groups = geminiGroups(['gemini-flash-lite-latest', 'gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3-flash-preview', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-argon']);
  assert.deepEqual(groups.map((g) => g.name), ['Alhena', 'Castor', 'Wasat']);
  assert.deepEqual(groups[0].versions.map((v) => v.label), ['Latest', '3.5', '3.1', '3.1 Preview']);
  assert.deepEqual(groups[1].versions.map((v) => v.label), ['Latest', '3.8', '3.5', '3 Preview', '2.5']);
  assert.equal(groups[0].versions[3].id, 'gemini-3.1-flash-lite-preview');
});

test('only a troubled model gets a caution', () => {
  assert.equal(modelCaution(undefined), null);
  assert.equal(modelCaution({ status: 'ok', ms: 900 }), null);
  assert.equal(modelCaution({ status: 'slow', ms: 4800 }).chip, '⚠ Slow');
  assert.match(modelCaution({ status: 'slow', ms: 4800 }).title, /4\.8 s/);
  assert.equal(modelCaution({ status: 'busy' }).chip, '⚠ Busy');
  assert.equal(modelCaution({ status: 'silent' }).chip, '⚠ May stall');
});

test('reset times read naturally', () => {
  const now = Date.UTC(2026, 10, 4, 12);
  assert.equal(formatReset(now + 200 * 60000, now), 'Resets in 3 hr 20 min');
  assert.equal(formatReset(now + 5 * 60000, now), 'Resets in 5 min');
  assert.equal(formatReset(null, now), 'Has reset');
  assert.match(formatReset(now + 3 * 86400000, now), /^Resets \w+ /);
});

test('usage samples are kept at most every 5 minutes, for 8 days', async () => {
  await withStore(async ({ store, file, time }) => {
    store.claudeLimits(EVENT);
    assert.equal(store.history().length, 1);
    assert.deepEqual(store.history()[0].w, { seven_day: 68, five_hour: 18 });
    time.now += 2 * 60 * 1000;
    store.claudeLimits(EVENT);
    assert.equal(store.sample(), false, 'too soon after the last one');
    assert.equal(store.history().length, 1);
    time.now += 4 * 60 * 1000;
    assert.equal(store.sample(), true);
    assert.equal(store.history().length, 2);
    // After the 5-hour window has reset it is left out, and the 7-day one stays.
    time.now = 1793808000 * 1000 + 60000;
    assert.equal(store.sample(), true);
    assert.deepEqual(Object.keys(store.history().at(-1).w), ['seven_day']);
    // Old samples fall away after 8 days, and the rest survives a restart.
    time.now += 9 * 24 * 3600 * 1000;
    store.claudeLimits({ rateLimitType: 'seven_day', utilization: 0.1, resetsAt: Math.floor(time.now / 1000) + 3600 });
    assert.equal(store.history().length, 1);
    await store.flush();
    const again = createUsageStore(file, { clock: () => time.now });
    await again.load();
    assert.equal(again.history().length, 1);
  });
});
