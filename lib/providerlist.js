// The list Settings, Models shows: every model source as one short row. Built here, on the server,
// so the page does not have to put it together from several requests. Nothing secret is in it:
// only whether a key exists.

import { PRESETS, API_PREFIX, isKeyless } from './apiproviders.js';

export const GROUPS = ['claude', 'antigravity', 'codex', 'free', 'paid', 'grading'];

// Where an API provider sits: Free for a preset that says so (every keyless one does), else Paid.
// DeepSeek, and anything the user added by hand, is Paid.
export function apiGroup(config) {
  return isKeyless(config) ? 'free' : PRESETS[config?.preset]?.group ?? 'paid';
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// providers: the provider objects ({id, name}); status: id -> what available() returned;
// apiConfigs: the saved API providers (with or without their keys, only hasKey is read).
// listsFull: provider id -> the team or crew lists that had no room for its models.
export function buildProviderList({ providers, status = {}, apiConfigs = [], listsFull = new Map() }) {
  const out = [];
  const stateOf = (id) => status[id] ?? { available: false, models: [] };
  const byId = (id) => providers.find((p) => p.id === id);

  const claude = byId('claude');
  if (claude) {
    const s = stateOf('claude');
    out.push({
      id: 'claude', name: claude.name, group: 'claude', fact: s.available ? 'Your plan' : 'Not signed in', connected: !!s.available,
      canChangeKey: false, canRemove: false, detail: s.available ? 'The signed-in claude command.' : (s.reason ?? 'The claude command is not signed in.'),
    });
  }

  const ag = byId('antigravity');
  if (ag) {
    const s = stateOf('antigravity');
    const n = s.models?.length ?? 0;
    out.push({
      id: 'antigravity', name: ag.name, group: 'antigravity', fact: s.available ? `${plural(n, 'model')} · direct CLI` : 'Not signed in', connected: !!s.available,
      canChangeKey: false, canRemove: false, detail: s.available ? `${plural(n, 'Gemini model')}, directly through the signed-in agy CLI.` : (s.reason ?? 'Install Antigravity CLI (agy) and sign in.'),
    });
  }

  const cx = byId('codex');
  if (cx) {
    const s = stateOf('codex');
    const n = s.models?.length ?? 0;
    out.push({
      id: 'codex', name: cx.name, group: 'codex', fact: s.available ? `${plural(n, 'model')} · direct CLI` : 'Not signed in', connected: !!s.available,
      canChangeKey: false, canRemove: false, detail: s.available ? `${plural(n, 'Codex model')}, directly through the signed-in codex CLI.` : (s.reason ?? 'Install Codex CLI and sign in.'),
    });
  }

  const omni = byId('omniroute');
  if (omni) {
    const s = stateOf('omniroute');
    const n = s.models?.length ?? 0;
    out.push({
      id: 'omniroute', name: omni.name, group: 'free', fact: s.available ? `${plural(n, 'model')} · free` : 'Not running', connected: !!s.available,
      canChangeKey: false, canRemove: false, detail: s.available ? `${plural(n, 'free model')} and combos, through OmniRoute on this PC.` : (s.reason ?? 'OmniRoute is not reachable.'),
    });
  }

  for (const config of apiConfigs) {
    const id = `${API_PREFIX}${config.id}`;
    const s = stateOf(id);
    const group = apiGroup(config);
    const keyless = isKeyless(config);
    const n = s.models?.length ?? 0;
    const note = PRESETS[config.preset]?.note ?? '';
    out.push({
      id, name: config.name, group,
      fact: s.available ? `${plural(n, 'model')}${group === 'free' ? ' · free' : ''}${listsFull.get(id)?.length ? ` · ${listsFull.get(id).join(', ')} full` : ''}` : (keyless ? 'Not reachable' : 'Needs a key'),
      connected: !!s.available, canChangeKey: !keyless || !!PRESETS[config.preset]?.keyOptional, canRemove: true,
      hasKey: !!config.hasKey || !!config.apiKey || keyless, keyUrl: PRESETS[config.preset]?.keyUrl ?? null,
      detail: [s.available ? null : s.reason, note, config.baseUrl].filter(Boolean).join(' '),
    });
  }

  // Stable order: by group, then as built.
  return out.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
}
