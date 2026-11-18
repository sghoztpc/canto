// What Canto knows about usage limits. The two providers report very different things:
// Claude's CLI gives real percentages of the plan's limits with each reply. Google reports
// nothing about remaining quota, so for Gemini this only counts what Canto itself sent.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const WINDOW_LABELS = {
  five_hour: 'Current session',
  seven_day: 'Weekly, all models',
  seven_day_opus: 'Weekly, Opus',
  seven_day_sonnet: 'Weekly, Sonnet',
};
const WINDOW_ORDER = Object.keys(WINDOW_LABELS);

function windowLabel(id) {
  return WINDOW_LABELS[id] ?? id.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

const PACIFIC_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
const PACIFIC_CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

// Google resets daily Gemini quotas at midnight Pacific time.
export const pacificDay = (now) => PACIFIC_DAY.format(now);

export function nextPacificMidnight(now) {
  const parts = Object.fromEntries(PACIFIC_CLOCK.formatToParts(now).map((p) => [p.type, Number(p.value)]));
  const elapsed = parts.hour * 3600 + parts.minute * 60 + parts.second;
  return now + (86400 - elapsed) * 1000;
}

// A sample of the Claude windows is kept at most every 5 minutes, for 8 days, so the usage
// panel can draw how the current window has filled up.
export const SAMPLE_GAP = 5 * 60 * 1000;
export const SAMPLE_KEEP = 8 * 24 * 3600 * 1000;

const emptyGemini = (day) => ({ day, models: {}, limits: {}, lastLimited: null });

export function createUsageStore(file, { clock = Date.now } = {}) {
  let claude = null;
  let gemini = emptyGemini(pacificDay(clock()));
  let samples = []; // [{ t, w: { five_hour: 12.5, seven_day: 40 } }], percent of each window
  let saving = Promise.resolve();

  function save() {
    saving = saving.then(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      await writeFile(temp, JSON.stringify({ claude, gemini, samples }));
      await rename(temp, file);
    }).catch((err) => console.error('Could not save usage:', err.message));
    return saving;
  }

  // Adds a sample of the windows as last reported. Windows that have reset since are left out.
  function addSample() {
    const now = clock();
    if (!claude || (samples.length && now - samples.at(-1).t < SAMPLE_GAP)) return false;
    const w = {};
    for (const [id, x] of Object.entries(claude.windows)) {
      if (!x.resetsAt || x.resetsAt > now) w[id] = Math.round(x.utilization * 1000) / 10;
    }
    if (!Object.keys(w).length) return false;
    samples.push({ t: now, w });
    while (samples.length && samples[0].t < now - SAMPLE_KEEP) samples.shift();
    return true;
  }

  // A new Pacific day clears the counts, but a daily limit Google told us about still applies.
  function today() {
    const day = pacificDay(clock());
    if (gemini.day !== day) gemini = { ...emptyGemini(day), limits: gemini.limits };
    return gemini;
  }

  function modelEntry(model) {
    const { models } = today();
    if (!Object.hasOwn(models, model)) models[model] = { requests: 0, tokens: 0 };
    return models[model];
  }

  return {
    async load() {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8'));
        claude = saved.claude ?? null;
        if (Array.isArray(saved.samples)) samples = saved.samples.filter((x) => Number.isFinite(x?.t) && x.w && typeof x.w === 'object');
        if (saved.gemini?.models) gemini = { ...emptyGemini(saved.gemini.day), ...saved.gemini };
      } catch { /* Nothing saved yet. */ }
    },

    flush: () => saving,

    // Takes a sample now, unless one was taken in the last 5 minutes. True when one was added.
    sample() {
      const added = addSample();
      if (added) save();
      return added;
    },

    history: () => samples.slice(),

    // From the CLI's rate_limit_event. It comes from outside, so every value is checked.
    claudeLimits(info) {
      if (!info || typeof info !== 'object') return;
      const reported = info.unifiedWindows && typeof info.unifiedWindows === 'object'
        ? info.unifiedWindows
        : (info.rateLimitType ? { [info.rateLimitType]: info } : {});
      const windows = { ...(claude?.windows ?? {}) };
      for (const [id, w] of Object.entries(reported)) {
        if (!/^[a-z0-9_]+$/.test(id) || typeof w?.utilization !== 'number' || !Number.isFinite(w.utilization)) continue;
        windows[id] = {
          utilization: Math.min(1, Math.max(0, w.utilization)),
          resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null,
          status: typeof w.status === 'string' ? w.status : null,
        };
      }
      if (!Object.keys(windows).length) return;
      claude = { updated: clock(), windows };
      addSample();
      save();
    },

    geminiRequest(model) {
      modelEntry(model).requests++;
      save();
    },

    geminiTokens(model, tokens) {
      if (!Number.isFinite(tokens) || tokens <= 0) return;
      modelEntry(model).tokens += tokens;
      save();
    },

    // From a 429 reply. Google only sometimes says what the limit is.
    geminiLimited(model, body) {
      const state = today();
      const violations = body?.error?.details?.find?.((d) => Array.isArray(d.violations))?.violations ?? [];
      const daily = violations.find((v) => /PerDay/.test(v.quotaId ?? ''));
      const value = Number(daily?.quotaValue);
      if (value > 0 && /Requests/.test(daily.quotaId)) state.limits[model] = value;
      state.lastLimited = { model, at: clock(), daily: !!daily };
      save();
    },

    summary() {
      const now = clock();
      const state = today();
      const ids = Object.keys(claude?.windows ?? {}).sort((a, b) => {
        const rank = (id) => (WINDOW_ORDER.includes(id) ? WINDOW_ORDER.indexOf(id) : WINDOW_ORDER.length);
        return rank(a) - rank(b);
      });
      const models = Object.entries(state.models)
        .map(([id, m]) => ({ id, ...m, limit: state.limits[id] ?? null }))
        .sort((a, b) => b.requests - a.requests);
      return {
        claude: claude && {
          updated: claude.updated,
          windows: ids.map((id) => {
            const w = claude.windows[id];
            // A window that has since reset starts again from nothing.
            const expired = !!w.resetsAt && w.resetsAt <= now;
            return { id, label: windowLabel(id), percent: expired ? 0 : Math.round(w.utilization * 100), resetsAt: expired ? null : w.resetsAt, expired, status: expired ? null : w.status };
          }),
        },
        gemini: {
          resetsAt: nextPacificMidnight(now),
          requests: models.reduce((sum, m) => sum + m.requests, 0),
          tokens: models.reduce((sum, m) => sum + m.tokens, 0),
          models,
          lastLimited: state.lastLimited,
        },
      };
    },
  };
}
