import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createUsageStore } from '../lib/usage.js';
import { formatReset } from '../public/controls.js';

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

test('usage survives a restart', () => withStore(async ({ store, file, time }) => {
  store.claudeLimits({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: Math.floor(time.now / 1000) + 60 } } });
  await store.flush();
  const again = createUsageStore(file, { clock: () => time.now });
  await again.load();
  assert.equal(again.summary().claude.windows[0].percent, 50);
}));

test('a usage file from before the Gemini provider was removed still loads', () => withStore(async ({ store, file, time }) => {
  await writeFile(file, JSON.stringify({ gemini: { day: '2026-11-04', models: { 'gemini-3.5-flash': { requests: 3, tokens: 9 } }, limits: {}, lastLimited: null }, samples: [] }));
  await store.load();
  assert.equal('gemini' in store.summary(), false);
  assert.equal(store.summary().claude, null);
}));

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
