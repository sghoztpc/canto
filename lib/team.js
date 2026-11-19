// The team: which model does which job.
//   main       the model new chats start with, which plans and answers. Auto by default.
//   light, standard, heavy  one list of models per class: see lib/levels.js. Agents run on the class of their model.
//   router     the models that grade unclear messages.
// Each entry is "PROVIDER:MODEL". "auto" as the model means that provider's best available one,
// which suits Gemini and OmniRoute, whose lists change.
//
// When a model cannot run (not set up, its limit reached, an error before it wrote anything),
// the next one in the list takes over, and the report says so.

export const DEFAULT_TEAM = {
  // "auto:auto" picks the model for each message by its difficulty: see lib/router.js.
  main: 'auto:auto',
  // One list per class of model (see lib/levels.js), tried in order. Auto picks the class and
  // the effort; the effort goes with whichever model in the list runs.
  // Cheap and free models do the work; Claude is last on the light and standard lists, so its
  // limit lasts. On heavy work Claude only guides: it plans, hands the work to the workers and
  // checks it (see GUIDE_PROMPT in lib/levels.js). Changed 2026-11-18.
  // Gemini does no work (it is weak with tools); its free quota goes on grading instead. 2026-11-18.
  // Codex (lib/codex.js) comes after the entries already there: Astra is heavy, Sol and Terra standard, Luna light.
  // Auto's effort for the step picks the Codex variant (gpt-6.2-astra-high, ...). Added 2026-11-20.
  light: ['omniroute:auto', 'api-deepseek:deepseek-flash', 'claude:claude-haiku-5-5', 'codex:gpt-6-luna'],
  standard: ['api-deepseek:deepseek-flash', 'omniroute:auto', 'claude:claude-sonnet-5-5', 'codex:gpt-6.2-sol', 'codex:gpt-6.1-terra'],
  heavy: ['claude:claude-opus-5-5', 'claude:claude-sonnet-5-5', 'api-deepseek:deepseek-v4-pro', 'codex:gpt-6.2-astra'],
  // Grades the unclear requests. DeepSeek Flash answers in about a second for a fraction of a
  // cent; free Gemini Flash Lite often takes 7-8 seconds, so it comes second.
  // Measured 2026-11-18: Gemini Flash Lite graded 4/4 in about 1.4 s each; Gemini Flash timed out.
  // DeepSeek last: it costs money, the others are free.
  router: ['gemini:gemini-flash-lite-latest', 'gemini:gemini-3.1-flash-lite', 'omniroute:auto', 'api-deepseek:deepseek-flash'],
};

export const ROLES = ['light', 'standard', 'heavy', 'router'];

export function parseEntry(entry) {
  const text = String(entry ?? '');
  const at = text.indexOf(':');
  if (at <= 0) return null;
  return { provider: text.slice(0, at), model: text.slice(at + 1) };
}

const validEntry = (e) => typeof e === 'string' && e.length <= 200 && /^[a-z][a-z0-9-]*:[^\s]+$/.test(e);

// Unknown keys are ignored, so a team saved with the old workers, searchers or claudeGuard still loads.
export function validTeam(team) {
  if (!team || typeof team !== 'object') return false;
  if (!validEntry(team.main)) return false;
  for (const role of ROLES) {
    if (!Array.isArray(team[role]) || team[role].length > 12 || !team[role].every(validEntry)) return false;
  }
  return true;
}

// The team with only the keys that are still used, for saving.
export const cleanTeam = (team) => Object.fromEntries(['main', ...ROLES].map((key) => [key, team[key]]));

// The highest Claude limit right now, from the usage the CLI reported. Windows that have reset
// since don't count.
export function claudeLoad(usage) {
  const windows = (usage?.claude?.windows ?? []).filter((w) => !w.expired && Number.isFinite(w.percent));
  return windows.length ? Math.max(...windows.map((w) => w.percent)) : 0;
}

// The entries of a role that can run now, in order, and why the others can't.
// status: { [providerId]: { available, models, defaultModel } }
// resting(provider, model) gives a rate-limit rest (lib/cooldowns.js) or null. A resting model
// is skipped, unless every model on the list is resting: then they are tried anyway, in order.
export function resolveChain(entries, status, { load = 0, guard = 100, resting = () => null } = {}) {
  const ready = [];
  const skipped = [];
  const rested = [];
  for (const entry of entries ?? []) {
    const parsed = parseEntry(entry);
    if (!parsed) continue;
    const s = status[parsed.provider];
    if (!s) { skipped.push({ entry, why: 'not set up' }); continue; }
    if (!s.available) { skipped.push({ entry, why: s.reason || 'not available' }); continue; }
    if (parsed.provider === 'claude' && load >= guard) { skipped.push({ entry, why: `a Claude limit is at ${load}%` }); continue; }
    const model = parsed.model === 'auto' ? s.defaultModel ?? s.models?.[0] : parsed.model;
    if (!model || (parsed.model !== 'auto' && !s.models?.includes(model))) { skipped.push({ entry, why: 'that model is not offered now' }); continue; }
    if (ready.some((r) => r.provider === parsed.provider && r.model === model)) continue;
    const rest = resting(parsed.provider, model);
    if (rest) { skipped.push({ entry, why: rest.label ?? rest.why }); rested.push({ provider: parsed.provider, model, entry }); continue; }
    ready.push({ provider: parsed.provider, model, entry });
  }
  return { ready: ready.length ? ready : rested, skipped };
}

// "Sonnet 5.5 → DeepSeek → Gemini", for prompts and the settings page.
const PROVIDER_NAMES = { claude: 'Claude', gemini: 'Gemini', omniroute: 'OmniRoute', codex: 'Codex' };
export function entryLabel(entry, names = {}) {
  const parsed = parseEntry(entry);
  if (!parsed) return String(entry);
  const provider = names[parsed.provider] ?? PROVIDER_NAMES[parsed.provider] ?? parsed.provider.replace(/^api-/, '');
  if (parsed.provider === 'claude') return parsed.model.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/^\w/, (c) => c.toUpperCase());
  return parsed.model === 'auto' ? provider : `${provider} ${parsed.model.split('/').at(-1).replace(/:free$/, '')}`;
}
export const chainLabel = (entries, names) => (entries ?? []).map((e) => entryLabel(e, names)).join(' → ');
