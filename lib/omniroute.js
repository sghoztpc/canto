// OmniRoute: a local AI gateway (https://github.com/diegosouzapw/OmniRoute) that serves many
// providers' models through one OpenAI-style endpoint, with fallback between them. Canto talks to
// it like any other provider. It starts OmniRoute if it isn't running, and lists only the free
// models and the user's combos, since paid ones would bill the user's provider accounts.
//
// The client API key is made in OmniRoute's dashboard and pasted into Settings, Models. It is kept
// in data\omniroute.json and never sent back to the page. OMNIROUTE_API_KEY works too.
import { spawn } from 'node:child_process';
import { readFile, writeFile, rm, open, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProviderError } from './providers.js';
import { retryAfterMs } from './cooldowns.js';

// A ProviderError, so the chat shows the message instead of a crash.
export class OmniRouteError extends ProviderError {}

const BASE = (process.env.OMNIROUTE_BASE_URL ?? 'http://127.0.0.1:20128').replace(/\/+$/, '').replace(/\/v1$/, '');
const MODELS_TTL_MS = 10 * 60 * 1000;
const START_WAIT_MS = 45_000; // It took 20 seconds to start on this machine.

let keyFile = null;
let savedKey = null;
let modelCache = null; // { at, models }
let starting = null;
let startFailed = false;

export function setOmniRouteKeyFile(file) { keyFile = file; }

async function apiKey() {
  if (process.env.OMNIROUTE_API_KEY) return process.env.OMNIROUTE_API_KEY;
  if (savedKey === null && keyFile) {
    try { savedKey = JSON.parse(await readFile(keyFile, 'utf8')).apiKey ?? ''; } catch { savedKey = ''; }
  }
  return savedKey || null;
}

export async function hasOmniRouteKey() { return !!(await apiKey()); }
// For the usage meter (lib/providerusage.js): OmniRoute's address and key, or null without a key.
export async function omniRouteAccess() { const key = await apiKey(); return key ? { base: BASE, key } : null; }

export async function saveOmniRouteKey(value) {
  if (typeof value !== 'string' || value.length > 500 || /\s/.test(value.trim())) throw new OmniRouteError('That does not look like an API key.');
  savedKey = value.trim();
  modelCache = null;
  idsCache = null;
  if (savedKey) await writeFile(keyFile, JSON.stringify({ apiKey: savedKey }), { mode: 0o600 });
  else await rm(keyFile, { force: true });
}

async function healthy() {
  try { return (await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; }
}

// Starts "omniroute serve" in the background, once, when it is installed on this machine.
// OmniRoute's own script, from the global npm folder that holds the omniroute command.
async function omnirouteScript() {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const file = path.join(dir, 'node_modules', 'omniroute', 'bin', 'omniroute.mjs');
    try { await access(file); return file; } catch { /* not here */ }
  }
  return null;
}

function ensureRunning() {
  starting ??= (async () => {
    if (await healthy()) return true;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) return false; // Someone else's server.
    const logs = path.join(os.homedir(), '.omniroute', 'logs');
    const script = await omnirouteScript();
    if (!script) return false;
    try {
      // Node runs OmniRoute's script directly, hidden, so no console window shows. --no-open
      // stops it opening its dashboard in the browser, and --no-tray keeps it out of the tray.
      const out = await open(path.join(logs, 'serve-out.log'), 'a');
      const err = await open(path.join(logs, 'serve-err.log'), 'a');
      const child = spawn(process.execPath, [script, 'serve', '--no-open', '--no-tray'], {
        detached: true, windowsHide: true, stdio: ['ignore', out.fd, err.fd],
      });
      child.on('error', () => {});
      child.unref();
      await out.close();
      await err.close();
    } catch { return false; }
    for (let waited = 0; waited < START_WAIT_MS; waited += 500) {
      await new Promise((r) => setTimeout(r, 500));
      if (await healthy()) return true;
    }
    return false;
  })().finally(() => { starting = null; });
  return starting;
}

// Free models and combos first. Everything else costs money on the user's provider accounts.
// Not chat models: video, image and speech ones can't answer a message.
const NOT_CHAT = /(^|[/-])(veo|seedance|sora|kling|image|imagen|flux|tts|whisper|embed)/i;

export function pickModels(ids) {
  const all = new Set(ids);
  // The Codex plan has its own provider (lib/codex.js). Its models come through OmniRoute as cx/...,
  // codex/... and a bare name (such as gpt-6-astra) that has a cx/ twin, so none of them is listed here.
  const isCodex = (id) => id.startsWith('cx/') || id.startsWith('codex/') || (!id.includes('/') && all.has(`cx/${id}`));
  // The Antigravity connection (Gemini) has its own provider too (lib/antigravity.js).
  const isAntigravity = (id) => id.startsWith('antigravity/') || id.startsWith('no-think/antigravity/');
  const chat = ids.filter((id) => !NOT_CHAT.test(id) && !isCodex(id) && !isAntigravity(id));
  // Plain "auto" may route to a paid model, so only the user's own combos count.
  const combos = chat.filter((id) => !id.includes('/') && id !== 'auto');
  // Named free models only. OmniRoute's auto/* routes go to keyless providers that need extra
  // setup, and "openrouter/free" is ambiguous inside OmniRoute; both failed on this machine.
  const free = chat.filter((id) => id.includes('/') && !id.startsWith('auto/') && /:free\b/i.test(id));
  return [...combos.sort(), ...free.sort()];
}

// Models that failed for a reason a retry won't fix (blocked, removed, ambiguous) are hidden
// for a day. Free models come and go, and probing them all would use up the daily free requests.
const HIDE_MS = 24 * 60 * 60 * 1000;
const broken = new Map(); // model -> hidden until
export const markBroken = (model, now = Date.now()) => { broken.set(model, now + HIDE_MS); modelCache = null; };
export const isBroken = (model, now = Date.now()) => (broken.get(model) ?? 0) > now;
// A failure a retry will not fix (blocked, removed, not in the account's catalog). A rate limit, a quota or "cooling down" is only a rest.
export const isPermanentFailure = (status, message) => [400, 403, 404].includes(status) && !/rate|limit|quota|busy|overload|cooling/i.test(message);
const permanent = isPermanentFailure;

async function request(url, init = {}) {
  const key = await apiKey();
  return fetch(url, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${key}` } });
}

// Every model id OmniRoute lists, shared by the OmniRoute provider and the Codex one (lib/codex.js).
// Returns { ids } (cached for ten minutes), or { available: false, reason, models: [] }.
let idsCache = null; // { at, ids }
export async function listing() {
  if (!(await apiKey())) return { available: false, reason: 'Add your OmniRoute API key in Settings, Models', models: [] };
  if (idsCache && Date.now() - idsCache.at < MODELS_TTL_MS) return { ids: idsCache.ids };
  // Starting takes about 20 seconds, so the app does not wait for it: it starts in the
  // background, and the model menu picks it up at its next refresh.
  if (!(await healthy())) {
    if (startFailed) return { available: false, reason: 'OmniRoute is not running, and could not be started. Run "omniroute serve".', models: [] };
    ensureRunning().then((ok) => { startFailed = !ok; });
    return { available: false, reason: 'OmniRoute is starting. Its models appear here in about half a minute.', models: [] };
  }
  startFailed = false;
  try {
    const res = await request(`${BASE}/v1/models`, { signal: AbortSignal.timeout(8000) });
    if (res.status === 401 || res.status === 403) return { available: false, reason: 'OmniRoute refused the API key. Check it in Settings, Models.', models: [] };
    if (!res.ok) return { available: false, reason: `OmniRoute answered HTTP ${res.status}`, models: [] };
    const body = await res.json();
    const ids = (body.data ?? []).map((m) => m.id).filter((id) => typeof id === 'string');
    idsCache = { at: Date.now(), ids };
    return { ids };
  } catch (err) {
    return { available: false, reason: `Could not reach OmniRoute: ${err.message}`, models: [] };
  }
}

export const omniroute = {
  id: 'omniroute',
  name: 'OmniRoute',

  async available() {
    if (modelCache && (await apiKey()) && Date.now() - modelCache.at < MODELS_TTL_MS) return { available: true, models: modelCache.models, defaultModel: modelCache.models[0] };
    const listed = await listing();
    if (!listed.ids) return listed;
    const models = pickModels(listed.ids).filter((id) => !isBroken(id));
    if (!models.length) return { available: false, reason: 'OmniRoute has no free models or combos. Add a provider in its dashboard.', models: [] };
    modelCache = { at: Date.now(), models };
    return { available: true, models, defaultModel: models[0] };
  },

  stream: (options) => chatStream(options),
};

// One streamed chat call. The OmniRoute provider and the Codex provider both use it.
// hide: whether a model that fails for good is hidden for a day (not for Codex, whose variants may be missing).
// A stream chunk's token counts as Canto's usage object, or null when the chunk has none. Cached prompt tokens are
// counted as cacheRead, the rest of the prompt as input.
export function usageFromChunk(json) {
  const u = json?.usage;
  if (!u) return null;
  const cached = Number(u.prompt_tokens_details?.cached_tokens) || 0;
  return { calls: 1, input: Math.max(0, (Number(u.prompt_tokens) || 0) - cached), cacheRead: cached, cacheWrite: 0, output: Number(u.completion_tokens) || 0 };
}

// onUsage: the token counts, from the last stream chunk (stream_options.include_usage), for the cost record.
export async function* chatStream({ system, messages, model, signal, name = 'OmniRoute', hide = true, onUsage = null }) {
    if (!(await apiKey())) throw new OmniRouteError('Add your OmniRoute API key in Settings, Models.');
    if (!(await ensureRunning())) throw new OmniRouteError('OmniRoute is not running. Run "omniroute serve".');
    const body = {
      model,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: system },
        ...messages.map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.attachments?.some((a) => a.mime?.startsWith('image/'))
            ? [
              ...m.attachments.filter((a) => a.mime.startsWith('image/')).map((a) => ({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${a.base64}` } })),
              { type: 'text', text: m.text || ' ' },
            ]
            : m.text || ' ',
        })),
      ],
    };
    let res;
    try {
      res = await request(`${BASE}/v1/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      });
    } catch (err) {
      if (signal?.aborted) return;
      throw new OmniRouteError(`Could not reach OmniRoute: ${err.message}`);
    }
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try { const j = await res.json(); message = j.error?.message ?? j.message ?? message; } catch { /* keep the status */ }
      if (res.status === 401) message = 'OmniRoute refused the API key. Check it in Settings, Models.';
      if (hide && permanent(res.status, message)) {
        markBroken(model);
        throw new OmniRouteError(`${name} (${model}): ${message} This model is hidden for a day. Choose another one.`);
      }
      throw new OmniRouteError(`${name} (${model}): ${message} Retry, or choose another model.`, { status: res.status, retryAfter: retryAfterMs(res.headers.get('retry-after')) });
    }
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') return;
          let json;
          try { json = JSON.parse(data); } catch { continue; }
          if (json.error) throw new OmniRouteError(`OmniRoute: ${json.error.message ?? 'error'}`);
          const used = onUsage ? usageFromChunk(json) : null;
          if (used) onUsage(used);
          const delta = json.choices?.[0]?.delta ?? {};
          const thinking = delta.reasoning_content ?? delta.reasoning;
          if (typeof thinking === 'string' && thinking) yield { thinking };
          if (typeof delta.content === 'string' && delta.content) yield delta.content;
        }
      }
    } catch (err) {
      if (signal?.aborted) return;
      throw err instanceof OmniRouteError ? err : new OmniRouteError(`OmniRoute stream failed: ${err.message}`);
    }
}
