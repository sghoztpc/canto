// API providers: any service with an OpenAI-style chat API, added in Settings, Models.
// DeepSeek comes ready to fill in. Others (OpenRouter, Groq, Mistral, a local server...) use the
// same form with their own address. Each one becomes a provider like Claude, with the
// id "api-NAME", so chats, the model menu and the team settings can all use it.
//
// Settings are kept in data\api-providers.json. A key is kept there too, on this machine only,
// and is never sent back to the page.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ProviderError } from './providers.js';
import { retryAfterMs } from './cooldowns.js';
import { apiReasoningEffort } from './levels.js';
import { GEMINIWEB_BASE, ensureGeminiWeb } from './geminiweb.js';

// Every OpenAI-style provider goes through the one adapter below (createApiProvider), driven by its
// entry in PRESETS. An entry may have:
//   name, baseUrl       the address may hold {FIELD} marks that the add form fills (see fields)
//   keyless             no key is needed; keyOptional: a key may still be added
//   group               'free' puts it under Free in Settings, Models; the default is Paid
//   compact             a short prompt, for a free tier with a small tokens-a-minute limit
//   models              the usual models, shown until the real list can be read
//   keyUrl, note        where to get a key; one sentence for the row's tooltip
//   fields              extra things the add form asks for: [{ name, label, placeholder, pattern }]
//   filter(m)           true to keep a listed model, on top of the chat-only filter
//   headers(config)     extra request headers
//   messages(list)      the messages, fixed up for a service that is picky about them
//   ensure()            async; null when the service is ready (it may start it), else why it is unavailable
//   creditNotice        the service answers 200 with an "out of credits" text: turn it into an error
const keep = (re) => (m) => re.test(m.id);
const openCodeSession = (key) => { const h = createHash('sha256').update(String(key ?? '')).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`; };
// Cloudflare refuses content: null on a tool-calling assistant message, and array content without images.
const plainContent = (list) => list.map((m) => {
  if (m.content === null || m.content === undefined) return { ...m, content: '' };
  if (Array.isArray(m.content) && !m.content.some((x) => x.type === 'image_url')) return { ...m, content: m.content.map((x) => x.text ?? '').join('') };
  return m;
});

export const PRESETS = {
  deepseek: {
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    // Used until the API's own list can be read with a key.
    models: ['deepseek-flash', 'deepseek-v4-pro'], // As the API listed them on 2026-11-13.
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  // Free providers from mnfst/awesome-free-llm-apis (its data.json of 2026-11-15). keyless ones
  // need no account at all; the rest need a free account and a key the user pastes in.
  // Tested 2026-11-18: all three keyless ones answered and made a correct tool call.
  // Its list holds paid models too; only the ":free" ones and kilo-auto/free work with no key.
  kilo: { name: 'Kilo Code (free)', group: 'free', baseUrl: 'https://api.kilo.ai/api/gateway', keyless: true, filter: keep(/(:free|\/free)$/), models: ['kilo-auto/free'], note: 'No key needed. Its free auto-router, about 200 requests an hour.' },
  // Its list marks the paid models with usage_based_only.
  llm7: { name: 'LLM7.io (free)', group: 'free', baseUrl: 'https://api.llm7.io/v1', keyless: true, filter: (m) => m.usage_based_only !== true, models: ['gpt-oss:20b', 'mistral-Nemo-Instruct-2407', 'codestral-latest'], keyUrl: 'https://token.llm7.io', note: 'No key needed; a free token raises its limits.' },
  ovh: { name: 'OVHcloud (free)', group: 'free', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1', keyless: true, models: ['gpt-oss-120b', 'Qwen3.5-397B-A17B', 'gpt-oss-20b'], note: 'No key needed, but only 2 requests a minute per model.' },
  // Gemini through the local gemini-web2api proxy (lib/geminiweb.js), shown as "Google". Not a paid or key service.
  geminiweb: { name: 'Google', group: 'free', baseUrl: GEMINIWEB_BASE, keyless: true, ensure: ensureGeminiWeb, models: ['gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-flash-lite', 'gemini-3.5-flash-thinking'], note: 'Gemini through the gemini-web2api proxy on this PC. No key or sign-in needed.' },
  // compact: its free tier takes 8,000 tokens a minute, so Canto sends it a shorter prompt.
  groq: { name: 'Groq (free)', group: 'free', compact: true, baseUrl: 'https://api.groq.com/openai/v1', models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'], keyUrl: 'https://console.groq.com/keys', note: 'Very fast. 1,000 requests and 200K tokens a day.' },
  nvidia: { name: 'NVIDIA NIM (free)', group: 'free', baseUrl: 'https://integrate.api.nvidia.com/v1', models: ['nvidia/nemotron-3-ultra-550b-a55b', 'openai/gpt-oss-20b'], keyUrl: 'https://build.nvidia.com/explore/discover', note: '100+ models with a free NVIDIA Developer account.' },
  axforge: { name: 'AxForge (free)', group: 'free', baseUrl: 'https://api.axforge.ai/v1', models: ['qwen3.8-27b', 'qwen3.8-flash-next', 'glm-5.3-flash'], keyUrl: 'https://console.axforge.ai/', note: '3M tokens every 30 days.' },
  zai: { name: 'Z AI (free)', group: 'free', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4.7-flash', 'glm-4.6v-flash'], keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys', note: 'GLM Flash models, free, one request at a time.' },
  cohere: { name: 'Cohere (free trial)', group: 'free', baseUrl: 'https://api.cohere.ai/compatibility/v1', models: ['command-a-03-2025', 'command-a-plus-05-2026'], keyUrl: 'https://dashboard.cohere.com/api-keys', note: '1,000 calls a month, non-commercial use only.' },
  aion: { name: 'Aion Labs (free)', group: 'free', baseUrl: 'https://api.aionlabs.ai/v1', models: ['aion-labs/aion-3.0-mini', 'aion-labs/aion-3.0'], keyUrl: 'https://www.aionlabs.ai/app/api-keys/', note: '20K tokens a day; made for stories and role-play.' },
  gonka: { name: 'Gonka (free)', group: 'free', baseUrl: 'https://proxy.gonkabroker.com/v1', models: ['deepseek-ai/DeepSeek-V4-Flash-0731', 'zai-org/GLM-5.3-Flash'], keyUrl: 'https://app.gonkabroker.com/signup', note: 'About 1M tokens a month; needs phone verification.' },
  // Official providers only (no resellers or gateways), added 2026-11-18 after tashfeenahmed/freellmapi.
  cerebras: { name: 'Cerebras (free)', group: 'free', baseUrl: 'https://api.cerebras.ai/v1', keyUrl: 'https://cloud.cerebras.ai/', note: 'Very fast. A free tier with daily token limits.' },
  mistral: { name: 'Mistral (free)', group: 'free', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys', note: 'The free "Experiment" tier; low limits, and prompts may be used for training.' },
  openrouter: { name: 'OpenRouter (free)', group: 'free', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys', filter: keep(/:free$/), headers: () => ({ 'x-title': 'Canto' }), note: 'Only the ":free" models: about 20 requests a minute and 50 a day.' },
  // Free models are "...-free" and big-pickle. Its gateway wants a session id on every chat call.
  opencode: { name: 'OpenCode Zen (free)', group: 'free', baseUrl: 'https://opencode.ai/zen/v1', keyUrl: 'https://opencode.ai/auth', filter: keep(/(-free|^big-pickle)$/), headers: (c) => ({ 'x-opencode-session': openCodeSession(c.apiKey) }), note: 'Only its free promo models; they may refuse apps other than OpenCode.' },
  huggingface: { name: 'Hugging Face (free credit)', group: 'free', baseUrl: 'https://router.huggingface.co/v1', keyUrl: 'https://huggingface.co/settings/tokens', note: 'About $0.10 of free router credit a month.' },
  cloudflare: {
    name: 'Cloudflare Workers AI (free)', group: 'free', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1',
    fields: [{ name: 'ACCOUNT_ID', label: 'Account ID', placeholder: 'Account ID', pattern: '^[0-9a-fA-F]{32}$' }],
    models: ['@cf/openai/gpt-oss-120b', '@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/zai-org/glm-4.7-flash'], messages: plainContent,
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens', note: 'The free Workers AI quota (10,000 neurons a day). Needs the API token and your Account ID.',
  },
  ollama: { name: 'Ollama Cloud (free)', group: 'free', baseUrl: 'https://ollama.com/v1', keyUrl: 'https://ollama.com/settings/keys', note: 'A free plan, one model at a time; some models need a paid plan.' },
  // Its main server (gen.pollinations.ai) answered 401 with no key on 2026-11-18, so this is not switched on
  // by itself; a free key from enter.pollinations.ai works. Free text models only, none from "community/" or its own music tools.
  pollinations: {
    name: 'Pollinations (free)', group: 'free', baseUrl: 'https://gen.pollinations.ai/v1', keyless: true, keyOptional: true, creditNotice: true,
    filter: (m) => m.paid_only !== true && !/^(community|pollinations)\//.test(m.id), keyUrl: 'https://enter.pollinations.ai/keys',
    note: 'Free shared capacity. Its server may ask for a free key; add one if it says 401.',
  },
};
// A provider that works without a key: its preset says so.
export const isKeyless = (c) => !!PRESETS[c?.preset]?.keyless;

// Rate limits a provider reports in its reply headers (OpenAI style, as Groq sends them):
// x-ratelimit-limit-requests / -remaining-requests / -reset-requests, and the same for tokens.
// There is no usage API for these, so the last reply's numbers are kept, per provider, in
// data\rate-limits.json, for the usage panel (lib/providerusage.js).
const rateLimits = new Map(); // provider id -> { name, at, requests: {limit, left, resetAt}, tokens: {...} }
let rateLimitFile = null;
export async function setRateLimitFile(file) {
  rateLimitFile = file;
  try { for (const [id, v] of Object.entries(JSON.parse(await readFile(file, 'utf8')))) rateLimits.set(id, v); } catch { /* None saved yet. */ }
}
export const getRateLimits = () => Object.fromEntries(rateLimits);

// "1m26.4s", "577ms", "2h3m" -> ms.
export function durationMs(text) {
  let ms = 0;
  for (const [, n, unit] of String(text ?? '').matchAll(/([\d.]+)\s*(ms|h|m|s)/g)) ms += Number(n) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit];
  return ms;
}

export function noteRateLimits(id, name, headers, now = Date.now()) {
  const read = (kind) => {
    const limit = Number(headers.get(`x-ratelimit-limit-${kind}`));
    const left = Number(headers.get(`x-ratelimit-remaining-${kind}`));
    if (!Number.isFinite(limit) || !Number.isFinite(left) || limit <= 0) return null;
    return { limit, left, resetAt: now + durationMs(headers.get(`x-ratelimit-reset-${kind}`)) };
  };
  const requests = read('requests');
  const tokens = read('tokens');
  if (!requests && !tokens) return;
  rateLimits.set(id, { name, at: now, requests, tokens });
  if (rateLimitFile) writeFile(rateLimitFile, JSON.stringify(Object.fromEntries(rateLimits))).catch(() => {});
}

// The model lists, kept in one file (data\models-cache.json) and read from the service at most once a
// day per provider. provider id -> { at, base, list, contexts }. A new key or a removal drops its entry.
const MODELS_TTL_MS = 24 * 60 * 60 * 1000;
const modelCache = new Map();
let modelCacheFile = null;
export async function setModelCacheFile(file) {
  modelCacheFile = file;
  try { for (const [id, v] of Object.entries(JSON.parse(await readFile(file, 'utf8')))) modelCache.set(id, v); } catch { /* None saved yet. */ }
}
const saveModelCache = () => { if (modelCacheFile) writeFile(modelCacheFile, JSON.stringify(Object.fromEntries(modelCache))).catch(() => {}); };
export function dropModelCache(id) { if (modelCache.delete(id)) saveModelCache(); }
export const API_PREFIX = 'api-';

// Chat models only: not image, audio, embedding, speech, moderation or ranking ones. Uses what the
// listing says when it says (output types, category), and the name when it does not.
const NOT_CHAT = /(embed|whisper|tts|image|moderation|rerank|transcri|speech|audio|realtime|guard|diffusion|\bocr\b|dall-e|flux|video)/i;
export function isChatModel(m) {
  if (typeof m?.id !== 'string' || NOT_CHAT.test(m.id)) return false;
  const out = m.output_modalities ?? m.architecture?.output_modalities ?? m.modalities?.output;
  if (typeof m.model_type === 'string' && m.model_type !== 'chat') return false;
  if (Array.isArray(out) && out.some((x) => x !== 'text')) return false;
  if (typeof m.category === 'string' && m.category !== 'text') return false;
  if (m.capabilities?.completion_chat === false) return false;
  return true;
}
// A size the listing states, such as "70B", for lib/placement.js.
const listedSize = (m) => [m.parameter_size, m.parameters, m.size].find((v) => typeof v === 'string' && /\d\s*[bt]/i.test(v)) ?? null;
const contextOf = (m) => { const n = Number(m.context_length ?? m.context_window ?? m.max_model_len ?? m.max_context_length); return Number.isFinite(n) && n >= 1000 ? n : null; };

export const validId = (id) => typeof id === 'string' && /^[a-z][a-z0-9-]{0,24}$/.test(id);
export function validBaseUrl(value) {
  try {
    const url = new URL(value);
    // Plain http only for this machine: a key must not cross the network unencrypted.
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch { return false; }
}
const cleanBase = (value) => value.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');

// What the page may see of a provider: everything except the key.
export const publicView = (c) => ({ id: c.id, name: c.name, baseUrl: c.baseUrl, preset: c.preset ?? null, hasKey: !!c.apiKey || isKeyless(c), keyless: isKeyless(c), keyUrl: PRESETS[c.preset]?.keyUrl ?? null, note: PRESETS[c.preset]?.note ?? null });

export function createApiStore(file) {
  let list = null;
  const load = async () => {
    if (list) return list;
    try { list = JSON.parse(await readFile(file, 'utf8')); } catch { list = null; }
    if (!Array.isArray(list)) {
      // First run: DeepSeek is there, waiting for a key.
      list = [{ id: 'deepseek', preset: 'deepseek', name: PRESETS.deepseek.name, baseUrl: PRESETS.deepseek.baseUrl, apiKey: '' }];
      await save();
    }
    return list;
  };
  const save = () => writeFile(file, JSON.stringify(list, null, 2), { mode: 0o600 });
  return {
    load,
    async add({ preset, id, name, baseUrl, fields }) {
      await load();
      const from = PRESETS[preset];
      let address = from?.baseUrl;
      // What the preset asks for, such as an account id, goes into its address.
      for (const f of from?.fields ?? []) {
        const value = String(fields?.[f.name] ?? '').trim();
        if (!value || (f.pattern && !new RegExp(f.pattern).test(value))) throw new ProviderError(`Enter the ${f.label} from your ${from.name.replace(/\s*\(.*\)$/, '')} account.`);
        address = address.replaceAll(`{${f.name}}`, encodeURIComponent(value));
      }
      const entry = from
        ? { id: preset, preset, name: from.name, baseUrl: address, apiKey: '' }
        : { id: String(id ?? '').trim().toLowerCase(), preset: null, name: String(name ?? '').trim().slice(0, 40), baseUrl: cleanBase(String(baseUrl ?? '')), apiKey: '' };
      if (!validId(entry.id)) throw new ProviderError('The id must be a short lowercase name, such as "groq".');
      if (!entry.name) throw new ProviderError('Give the provider a name.');
      if (!validBaseUrl(entry.baseUrl)) throw new ProviderError('The address must start with https:// (or http://localhost for a server on this PC).');
      if (list.some((c) => c.id === entry.id)) throw new ProviderError(`${entry.name} is already added.`);
      list.push(entry);
      await save();
      return entry;
    },
    async update(id, changes) {
      await load();
      const entry = list.find((c) => c.id === id);
      if (!entry) throw new ProviderError('That provider is not in the list.');
      if (typeof changes.name === 'string' && changes.name.trim()) entry.name = changes.name.trim().slice(0, 40);
      if (typeof changes.baseUrl === 'string') {
        const base = cleanBase(changes.baseUrl);
        if (!validBaseUrl(base)) throw new ProviderError('The address must start with https:// (or http://localhost for a server on this PC).');
        entry.baseUrl = base;
      }
      if (typeof changes.apiKey === 'string') {
        const key = changes.apiKey.trim();
        if (key.length > 500 || /\s/.test(key)) throw new ProviderError('That does not look like an API key.');
        entry.apiKey = key;
      }
      await save();
      return entry;
    },
    async remove(id) {
      await load();
      list = list.filter((c) => c.id !== id);
      await save();
    },
  };
}

// The messages in the OpenAI chat format. Images go as data URLs; other files as their text.
export function toOpenAIMessages(system, messages) {
  return [
    { role: 'system', content: system },
    ...messages.map((m) => {
      const images = (m.attachments ?? []).filter((a) => a.mime?.startsWith('image/'));
      return {
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: images.length
          ? [...images.map((a) => ({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${a.base64}` } })), { type: 'text', text: m.text || ' ' }]
          : m.text || ' ',
      };
    }),
  ];
}

const CALL_AT_END = /<tool_call>([\s\S]*?)<\/tool_call>\s*$/;
const RESULT_AT_START = /^<tool_result[^>]*>[\s\S]*?<\/tool_result>/;

// The same, but with earlier tool calls in the API's own form: an assistant message carrying
// tool_calls, then a "tool" message with the result. Shown its past calls as plain text, a model
// trained on native tools starts writing its own markup again, so this keeps it on one format.
export function toNativeMessages(system, messages) {
  const plain = toOpenAIMessages(system, messages);
  const out = [plain[0]];
  let pending = null;
  plain.slice(1).forEach((m, i) => {
    const text = typeof m.content === 'string' ? m.content : null;
    if (pending) {
      const result = text !== null ? RESULT_AT_START.exec(text) : null;
      out.push({ role: 'tool', tool_call_id: pending, content: result ? result[0] : '(no result was recorded)' });
      pending = null;
      if (result) {
        const rest = text.slice(result[0].length).trim();
        if (rest) out.push({ role: 'user', content: rest });
        return;
      }
    }
    const call = m.role === 'assistant' && text !== null ? CALL_AT_END.exec(text) : null;
    let args = null;
    try { args = call && JSON.parse(call[1]); } catch { args = null; }
    if (args && typeof args.name === 'string') {
      pending = `call_${i}`;
      const before = text.slice(0, call.index).trim();
      out.push({ role: 'assistant', content: before || null, tool_calls: [{ id: pending, type: 'function', function: { name: 'use_tool', arguments: JSON.stringify({ name: args.name, args: args.args ?? {} }) } }] });
      return;
    }
    out.push(m);
  });
  return out;
}

// DeepSeek's own tool markup, for when it writes it as text anyway:
//   <｜DSML｜invoke name="search_files"><｜DSML｜parameter name="query" string="true">exam</｜DSML｜parameter>...
// The first invoke becomes Canto's marker. Null when there is none.
const BAR = '[|｜]+';
// It also writes a broken form, with the arguments as JSON straight after the name:
//   <｜｜DSML｜｜ invoke name="run_command":{"command":"dir"}"}</｜｜DSML｜｜ parameter>
// or with an "args" label: invoke name="run_command","args":{"command":"dir"}}
const INVOKE = new RegExp(`<${BAR}DSML${BAR}\\s*invoke name="([^"]+)"\\s*(>|:|,)?([\\s\\S]*?)(?:</${BAR}DSML${BAR}\\s*invoke>|$)`);
const PARAM = new RegExp(`<${BAR}DSML${BAR}\\s*parameter name="([^"]+)"(?:\\s+string="(true|false)")?\\s*>([\\s\\S]*?)</${BAR}DSML${BAR}\\s*parameter>`, 'g');
const TAG = new RegExp(`</?${BAR}DSML`);
export const DSML_START = new RegExp(`<${BAR}DSML`);
// Markup that is not a call Canto can read ("<｜｜DSML｜｜ calls>" on its own once ended a reply):
// the tags go, and any plain text between them stays.
const ANY_TAG = new RegExp(`</?${BAR}DSML${BAR}[^>\\n]*>?`, 'g');
export const stripDsml = (text) => String(text ?? '').replace(ANY_TAG, '').trim();

// The longest start of the text that is a whole JSON object, or null.
// A Windows path's single backslash (Plans\*.md) is not valid JSON, so that is tried doubled too.
function leadingJson(text) {
  for (const t of [text.trim(), text.trim().replace(/\\(?!["\\/bfnrtu])/g, '\\\\')]) {
    if (!t.startsWith('{')) return null;
    for (let end = t.lastIndexOf('}'); end > 0; end = t.lastIndexOf('}', end - 1)) {
      try { const value = JSON.parse(t.slice(0, end + 1)); if (value && typeof value === 'object') return value; } catch { /* shorter */ }
    }
  }
  return null;
}

export function markerFromDsml(text) {
  const invoke = INVOKE.exec(String(text));
  if (!invoke) return null;
  if (invoke[2] !== '>') {
    const body = invoke[3].split(TAG)[0].replace(/^\s*"args"\s*:\s*/, ''); // The "args": label goes.
    const json = leadingJson(body);
    if (!json) return null;
    const args = invoke[1] === 'use_tool' && typeof json.name === 'string' ? json : { name: invoke[1], args: json };
    return `<tool_call>${JSON.stringify({ name: args.name, args: cleanArgs(args.args ?? {}) })}</tool_call>`;
  }
  const args = {};
  for (const [, name, isString, value] of invoke[3].matchAll(PARAM)) {
    if (isString === 'false') { try { args[name] = JSON.parse(value); continue; } catch { /* keep as text */ } }
    args[name] = value;
  }
  // It may also write the call to use_tool itself in this markup.
  if (invoke[1] === 'use_tool' && typeof args.name === 'string') {
    return `<tool_call>${JSON.stringify({ name: args.name, args: cleanArgs(args.args ?? {}) })}</tool_call>`;
  }
  return `<tool_call>${JSON.stringify({ name: invoke[1], args: cleanArgs(args) })}</tool_call>`;
}

// For a finished reply that still has DSML in it: the text before the markup, and the call as
// Canto's JSON. Null when there is none, or it cannot be read.
export function dsmlToolCall(text) {
  const t = String(text ?? '');
  const at = t.search(DSML_START);
  if (at < 0) return null;
  const marker = markerFromDsml(t.slice(at));
  if (!marker) return null;
  return { before: t.slice(0, at).trimEnd(), raw: marker.slice('<tool_call>'.length, -'</tool_call>'.length) };
}

// The usage numbers in Canto's shape. DeepSeek reports cache hits as prompt_cache_hit_tokens;
// OpenAI-style servers as prompt_tokens_details.cached_tokens.
export function usageFrom(u) {
  if (!u) return null;
  const cached = u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0;
  return { calls: 1, input: Math.max(0, (u.prompt_tokens ?? 0) - cached), cacheRead: cached, cacheWrite: 0, output: u.completion_tokens ?? 0 };
}

// Models such as DeepSeek are trained to call tools through the API, and asked to write
// <tool_call> text instead, they write their own native markup that Canto cannot read. So they
// get one native tool that stands for all of Canto's, and its call becomes the usual marker.
export const USE_TOOL = {
  type: 'function',
  function: {
    name: 'use_tool',
    description: 'Run one of the tools described in the system prompt. One call per reply; the result comes back in the next message.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The tool name, such as read_file or search_files.' },
        args: { type: 'object', description: 'The tool\'s arguments, as the system prompt describes them.' },
      },
      required: ['name', 'args'],
    },
  },
};

// The marker text for a finished use_tool call, or null if its arguments are not JSON.
// A tool's arguments as an object. Models often wrap them once more ({"args": {...}}), send
// them as a JSON string, or add a stray "args": true. Each of those is undone here, so the
// call runs instead of failing and costing the model another step.
export function cleanArgs(value) {
  let args = value;
  for (let i = 0; i < 3; i++) {
    if (typeof args === 'string') {
      const fixed = parseLoose(args);
      if (fixed === undefined) return {};
      args = fixed;
      continue;
    }
    if (args && typeof args === 'object' && !Array.isArray(args) && 'args' in args) {
      const { args: inner, ...rest } = args;
      const unwrapped = typeof inner === 'string' ? (() => { try { return JSON.parse(inner); } catch { return null; } })() : inner;
      args = unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped) ? { ...rest, ...unwrapped } : rest;
      continue;
    }
    break;
  }
  return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

// JSON, or the same with a Windows path's lone backslash (C:\Users) doubled. undefined if neither reads.
function parseLoose(text) {
  for (const t of [String(text), String(text).replace(/\\(?!["\\/bfnrtu])/g, '\\\\')]) {
    try { return JSON.parse(t); } catch { /* next */ }
  }
  return undefined;
}

export function markerFromCall(argumentsText) {
  const parsed = parseLoose(argumentsText || '{}');
  if (!parsed || typeof parsed.name !== 'string') return null;
  // Sometimes the arguments sit beside the name ({"name": "run_command", "command": "dir"}) with no
  // "args" at all. They were dropped, and the tool said "command" must be a string, again and again.
  const { name, args, ...rest } = parsed;
  return `<tool_call>${JSON.stringify({ name, args: cleanArgs(args ?? rest) })}</tool_call>`;
}

// A 200 reply that is really an "out of credits" notice (Pollinations does this), as its text or null.
export function creditNotice(text) {
  const t = String(text ?? '').toLowerCase();
  if (!(t.includes('enough credits') || t.includes('insufficient credit'))) return null;
  return t.includes('top up') || t.includes('top-up') || t.includes('complete a quest') || t.includes('pollinations') ? String(text).trim().slice(0, 200) : null;
}

// A short reply is held until it ends, so a notice can become an error before any of it is shown.
async function* guardNotice(replies, name) {
  let held = '';
  let holding = true;
  for await (const piece of replies) {
    if (typeof piece !== 'string' || !holding) { yield piece; continue; }
    held += piece;
    if (held.length > 300) { holding = false; yield held; held = ''; }
  }
  if (!holding || !held) return;
  const notice = creditNotice(held);
  if (notice) throw new ProviderError(`${name}: ${notice}`, { status: 402 });
  yield held;
}

// options.onModels(providerId, models) is told of a list just read from the service (not one
// from the cache), so the models can be placed in the team (lib/placement.js).
export function createApiProvider(config, { onModels } = {}) {
  const preset = PRESETS[config.preset] ?? {};
  const providerId = `${API_PREFIX}${config.id}`;
  // A keyless provider gets no authorization header unless a key was added anyway.
  const headers = () => ({ ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}), 'content-type': 'application/json', ...(preset.headers?.(config) ?? {}) });
  const needsKey = () => !config.apiKey && !isKeyless(config);
  const fallbackModels = () => preset.models ?? [];
  const fixMessages = (list) => (preset.messages ? preset.messages(list) : list);

  const adapter = {
    id: providerId,
    name: config.name,
    kind: 'api',
    config,
    compact: !!preset.compact,

    async available() {
      const blocked = await preset.ensure?.();
      if (blocked) return { available: false, reason: blocked, models: fallbackModels() };
      if (needsKey()) return { available: false, reason: `Add your ${config.name} API key in Settings, Models`, models: fallbackModels() };
      const cached = modelCache.get(providerId);
      if (cached && cached.base === config.baseUrl && Date.now() - cached.at < MODELS_TTL_MS) return { available: true, models: cached.list, defaultModel: cached.list[0], contexts: cached.contexts };
      try {
        const res = await fetch(`${config.baseUrl}/models`, { headers: headers(), signal: AbortSignal.timeout(8000) });
        if (res.status === 401 || res.status === 403) return { available: false, reason: `${config.name} refused the API key. Check it in Settings, Models.`, models: fallbackModels() };
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        const chat = (Array.isArray(body.data) ? body.data : []).filter((m) => isChatModel(m) && (preset.filter?.(m) ?? true));
        const list = chat.map((m) => m.id);
        if (!list.length) throw new Error('no chat models listed');
        // The size of each model's context, when the service says (lib/contextsize.js uses it).
        const contexts = {};
        for (const m of chat) { const size = contextOf(m); if (size) contexts[m.id] = size; }
        modelCache.set(providerId, { at: Date.now(), base: config.baseUrl, list, contexts });
        saveModelCache();
        Promise.resolve(onModels?.(providerId, chat.map((m) => ({ id: m.id, name: m.name ?? m.title ?? null, size: listedSize(m), context: contexts[m.id] ?? null }))))
          .catch((err) => console.error(`Could not place ${config.name}'s models:`, err.message));
        return { available: true, models: list, defaultModel: list[0], contexts };
      } catch (err) {
        // The key may still work for chat. Offer the known models and say why the list is old.
        const list = fallbackModels();
        if (!list.length) return { available: false, reason: `Could not reach ${config.name}: ${err.message}`, models: [] };
        return { available: true, models: list, defaultModel: list[0], reason: `Model list unavailable (${err.message}), so the usual ones are shown.` };
      }
    },

    async *run({ system, messages, model, signal, onUsage, onModel, effort }) {
      if (needsKey()) throw new ProviderError(`Add your ${config.name} API key in Settings, Models.`);
      const blocked = await preset.ensure?.();
      if (blocked) throw new ProviderError(`${config.name}: ${blocked}.`);
      // Tools only when Canto's tool loop is in the prompt. A server that refuses the tools
      // field gets the request again without it.
      let withTools = system.includes('<tool_call>');
      // The effort, in the OpenAI form. A service that refuses it gets the request again
      // without it, before giving up the tools.
      let reasoning = apiReasoningEffort(effort);
      let res;
      for (;;) {
        try {
          res = await fetch(`${config.baseUrl}/chat/completions`, {
            method: 'POST', headers: headers(), signal,
            body: JSON.stringify({
              model, stream: true, stream_options: { include_usage: true }, messages: fixMessages(withTools ? toNativeMessages(system, messages) : toOpenAIMessages(system, messages)),
              ...(withTools ? { tools: [USE_TOOL], tool_choice: 'auto' } : {}),
              ...(reasoning ? { reasoning_effort: reasoning } : {}),
            }),
          });
        } catch (err) {
          if (signal?.aborted) return;
          throw new ProviderError(`Could not reach ${config.name}: ${err.message}`);
        }
        if (res.status === 400 && reasoning) { await res.body?.cancel(); reasoning = null; continue; }
        if (res.status === 400 && withTools) { await res.body?.cancel(); withTools = false; continue; }
        break;
      }
      noteRateLimits(`${API_PREFIX}${config.id}`, config.name, res.headers); // Kept even from a refusal.
      if (!res.ok) {
        let message = `HTTP ${res.status}`;
        try { const j = await res.json(); message = j.error?.message ?? j.message ?? message; } catch { /* keep the status */ }
        if (res.status === 401) message = 'The API key was refused. Check it in Settings, Models.';
        if (res.status === 402) message = 'The account has no balance left.';
        throw new ProviderError(`${config.name} (${model}): ${message}`, { status: res.status, retryAfter: retryAfterMs(res.headers.get('retry-after')) });
      }
      const decoder = new TextDecoder();
      let buffer = '';
      let named = false;
      let callArgs = null; // The use_tool call being streamed, as its arguments arrive.
      // Reply text passes straight through, except DeepSeek's own tool markup, which is held
      // until the reply ends and then turned into Canto's marker. A "<" at the end of a piece
      // waits for the next one, in case the markup starts there.
      let pending = '';
      let held = null;
      const text = function* (piece) {
        if (held !== null) { held += piece; return; }
        pending += piece;
        const at = pending.search(DSML_START);
        if (at >= 0) {
          if (at > 0) yield pending.slice(0, at);
          held = pending.slice(at);
          pending = '';
          return;
        }
        const lt = pending.lastIndexOf('<');
        const keep = lt >= 0 && pending.length - lt < 12 ? lt : pending.length;
        if (keep > 0) yield pending.slice(0, keep);
        pending = pending.slice(keep);
      };
      const finishCall = function* () {
        if (pending) { yield pending; pending = ''; }
        if (held !== null) {
          const marker = markerFromDsml(held);
          const rest = marker ? null : stripDsml(held);
          if (marker) yield marker;
          else if (rest) yield rest;
          held = null;
        }
        if (callArgs === null) return;
        const marker = markerFromCall(callArgs);
        callArgs = null;
        if (marker) yield marker;
        else throw new ProviderError(`${config.name} sent a tool call that is not valid JSON.`);
      };
      try {
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let newline;
          while ((newline = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') { yield* finishCall(); return; }
            let json;
            try { json = JSON.parse(data); } catch { continue; }
            if (json.error) throw new ProviderError(`${config.name}: ${json.error.message ?? 'error'}`);
            if (!named && json.model) { named = true; onModel?.(json.model); }
            const usage = usageFrom(json.usage);
            if (usage) onUsage?.(usage);
            const choice = json.choices?.[0];
            const delta = choice?.delta ?? {};
            const thinking = delta.reasoning_content ?? delta.reasoning;
            if (typeof thinking === 'string' && thinking) yield { thinking };
            if (typeof delta.content === 'string' && delta.content) yield* text(delta.content);
            for (const call of delta.tool_calls ?? []) {
              // Only the first call counts: Canto runs one tool per reply.
              if ((call.index ?? 0) !== 0) continue;
              callArgs = (callArgs ?? '') + (call.function?.arguments ?? '');
            }
            if (choice?.finish_reason) yield* finishCall();
          }
        }
        yield* finishCall();
      } catch (err) {
        if (signal?.aborted) return;
        throw err instanceof ProviderError ? err : new ProviderError(`${config.name} stream failed: ${err.message}`);
      }
    },
  };
  // The service's replies as they come; one that may send a credit notice in place of text is guarded.
  return { ...adapter, stream: (args) => (preset.creditNotice ? guardNotice(adapter.run(args), config.name) : adapter.run(args)) };
}
