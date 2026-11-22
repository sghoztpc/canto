// Antigravity: the user's Google account signed in directly through the Antigravity CLI (agy),
// as a provider of its own (id "antigravity"), for Gemini chat models. No OmniRoute required.
// Model ids are the bare agy slugs ("gemini-3.8-flash-high", "gemini-4-neon-high", ...).
import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { ProviderError, killTree } from './providers.js';

const NOT_CHAT = /(^|[/-])(image|imagen|veo|tts|whisper|embed|orchestrator)/i;
const SAFE_MODEL_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const SECRET_ENV_RE = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH)(?:$|_)/i;
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const ERROR_CACHE_TTL_MS = 30 * 1000;
const DISK_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const TRANSCRIPT_INTRO = 'Below is the conversation so far, oldest first. Continue it as the assistant: reply to the last message.';
// Strict tool permission prevents agy from running its own tools while Canto's tool loop owns execution.
const AGY_SETTINGS_JSON = JSON.stringify({ toolPermission: 'strict' });

export const ANTIGRAVITY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const ANTIGRAVITY_FAMILY_ORDER = ['Hydrogen', 'Neon', 'Argon', 'Carbon', 'Flash', 'Flash Lite'];
const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/;
const VERSION_FAMILY_RE = /^gemini-(\d+(?:\.\d+)*)-(.+)$/;
const EFFORT_FALLBACK = {
  low: ['low', 'medium', 'high', 'xhigh', 'max'],
  medium: ['medium', 'high', 'low', 'xhigh', 'max'],
  high: ['high', 'xhigh', 'medium', 'low', 'max'],
  xhigh: ['xhigh', 'high', 'max', 'medium', 'low'],
  max: ['max', 'xhigh', 'high', 'medium', 'low'],
};

const versionParts = (v) => v.split('.').map(Number);
function newerVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

function titleWords(slug) {
  return slug.split('-').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : '')).join(' ');
}

// Group raw agy slugs ("gemini-4-hydrogen-high", "gemini-4-hydrogen-medium") into base model ids
// ("gemini-4-hydrogen"), families (newest version first, matching Codex), and effort variants.
export function antigravityCatalog(rawIds) {
  const variants = Object.create(null);
  const bases = new Set();
  for (const raw of rawIds ?? []) {
    if (typeof raw !== 'string' || !SAFE_MODEL_RE.test(raw)) continue;
    const m = EFFORT_SUFFIX_RE.exec(raw);
    if (m) {
      const base = raw.slice(0, -m[0].length);
      bases.add(base);
      if (!variants[base]) variants[base] = [];
      if (!variants[base].includes(m[1])) variants[base].push(m[1]);
    } else {
      bases.add(raw);
      if (!variants[raw]) variants[raw] = [];
    }
  }
  for (const base of Object.keys(variants)) {
    variants[base].sort((a, b) => ANTIGRAVITY_EFFORTS.indexOf(a) - ANTIGRAVITY_EFFORTS.indexOf(b));
  }
  const byFamily = new Map();
  for (const id of bases) {
    const m = VERSION_FAMILY_RE.exec(id);
    const version = m ? m[1] : '0';
    const name = m ? titleWords(m[2]) : titleWords(id.replace(/^gemini-/, ''));
    if (!byFamily.has(name)) byFamily.set(name, []);
    byFamily.get(name).push({ id, version });
  }
  const familyNames = [...byFamily.keys()].sort((a, b) => {
    const ia = ANTIGRAVITY_FAMILY_ORDER.indexOf(a);
    const ib = ANTIGRAVITY_FAMILY_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    return a.localeCompare(b);
  });
  const families = familyNames.map((name) => {
    const list = byFamily.get(name).sort((a, b) => (newerVersion(a.version, b.version) ? -1 : newerVersion(b.version, a.version) ? 1 : a.id.localeCompare(b.id)));
    return { name, models: list.map((x) => x.id) };
  });
  const models = families.flatMap((f) => f.models);
  return { models, families, variants };
}

// Resolve a Canto model id + effort into the concrete agy slug.
// - Explicit effort-suffixed ids (e.g. "gemini-4-argon-high" from eval scripts) pass through as-is.
// - Base ids (e.g. "gemini-4-hydrogen") pick the variant matching effort, falling back to the nearest available.
export function antigravityWireModel(model, effort, variants = {}) {
  if (typeof model !== 'string' || !SAFE_MODEL_RE.test(model)) return model;
  if (EFFORT_SUFFIX_RE.test(model)) return model;
  const avail = variants && Object.hasOwn(variants, model) ? variants[model] : null;
  if (!Array.isArray(avail) || !avail.length) return model;
  const order = Object.hasOwn(EFFORT_FALLBACK, effort) ? EFFORT_FALLBACK[effort] : EFFORT_FALLBACK.medium;
  const chosen = order.find((e) => avail.includes(e)) ?? avail[0];
  return `${model}-${chosen}`;
}

export function cleanEnv(source = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined && !SECRET_ENV_RE.test(k)) out[k] = v;
  }
  return out;
}

export function resolveAgyBin() {
  if (process.env.AGY_BIN && existsSync(process.env.AGY_BIN)) return process.env.AGY_BIN;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const localBin = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    if (existsSync(localBin)) return localBin;
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

// Parse `agy models` output ("<slug>\t<Display Name>") -> sorted Gemini chat model slugs.
export function parseAgyModels(stdout) {
  const ids = [];
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const slug = line.split(/\s+/)[0];
    if (/^gemini-/.test(slug) && !NOT_CHAT.test(slug) && !/-disabled$/.test(slug)) {
      ids.push(slug);
    }
  }
  return [...new Set(ids)].sort();
}

export function formatAgyPrompt({ system, messages }) {
  const parts = [];
  if (system && String(system).trim()) {
    parts.push(`System instructions:\n${String(system).trim()}`);
  }
  const list = messages ?? [];
  if (list.length === 1) {
    parts.push(list[0].text ?? '');
  } else if (list.length > 1) {
    const lines = [TRANSCRIPT_INTRO];
    for (const m of list) {
      lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text ?? ''}`);
    }
    parts.push(lines.join('\n\n'));
  }
  return parts.join('\n\n');
}

export function parseAgyEvent(line) {
  if (!line || !line.startsWith('{')) return null;
  let ev;
  try { ev = JSON.parse(line); } catch { return null; }
  if (ev.event === 'step_update' && ev.step_update?.step_type === 'agent_response') {
    const delta = ev.step_update.text_delta;
    return typeof delta === 'string' && delta.length > 0 ? { kind: 'delta', text: delta } : null;
  }
  if (ev.event === 'result' && ev.result) {
    const r = ev.result;
    const usage = r.usage ? {
      calls: 1,
      input: r.usage.input_tokens ?? 0,
      output: r.usage.output_tokens ?? 0,
      cacheRead: r.usage.cache_read_tokens ?? 0,
    } : null;
    let error = null;
    if (r.status && r.status !== 'SUCCESS') error = r.error || `Antigravity CLI ended with status ${r.status}.`;
    else if (r.finished_reason === 'print_timeout') error = 'Antigravity CLI timed out before completing the turn.';
    return {
      kind: 'result',
      usage,
      error,
      ok: !error && r.status === 'SUCCESS',
      response: typeof r.response === 'string' ? r.response : '',
    };
  }
  return null;
}

// Gemini sometimes answers a safe coding or security request with a notice that it was blocked by its filters, as if that
// were the reply. That is not an answer: it becomes an error, so the review chain or the writer list moves on to the next
// model. Chunks are held back only until the start of the reply shows what it is.
const BLOCKED = /^\s*This request was blocked by Gemini'?s filters/i;
export async function* refuseBlocked(source) {
  let held = '';
  let decided = false;
  for await (const chunk of source) {
    if (decided || typeof chunk !== 'string') { yield chunk; continue; }
    held += chunk;
    if (held.trimStart().length < 60) continue; // not enough non-whitespace yet to tell
    if (BLOCKED.test(held)) throw new ProviderError('Gemini blocked the request with its safety filters, so there is no answer. Another model should take it.');
    decided = true;
    yield held;
  }
  if (!decided && held) {
    if (BLOCKED.test(held)) throw new ProviderError('Gemini blocked the request with its safety filters, so there is no answer. Another model should take it.');
    yield held;
  }
}

let modelCache = null;
let modelsInFlight = null;
let modelCacheFile = null;

// Loads the last known agy model list from disk so startup /api/state returns in <5ms instead of
// blocking ~1.7s on `agy models`, while refreshing in the background.
export async function setAntigravityCacheFile(file) {
  modelCacheFile = file;
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    if (raw?.result?.available && Array.isArray(raw.result.models) && raw.result.models.length && Date.now() - (raw.at ?? 0) < DISK_CACHE_TTL_MS) {
      modelCache = { at: raw.at, result: raw.result, fromDisk: true };
    }
  } catch { /* No cache yet. */ }
}

async function persistModelCache(entry) {
  if (!modelCacheFile || !entry?.result?.available) return;
  try {
    await mkdir(path.dirname(modelCacheFile), { recursive: true });
    const tmp = `${modelCacheFile}.tmp`;
    await writeFile(tmp, JSON.stringify({ at: entry.at, result: entry.result }, null, 1));
    await rename(tmp, modelCacheFile);
  } catch (err) {
    console.warn('Could not save Antigravity model cache:', err.message);
  }
}

const localDay = () => new Date().toLocaleDateString('en-CA');
let dailyUsage = { day: localDay(), calls: 0, input: 0, output: 0, cacheRead: 0, lastModel: null, lastAt: null };

function recordAntigravityUsage(u, model) {
  const today = localDay();
  if (dailyUsage.day !== today) {
    dailyUsage = { day: today, calls: 0, input: 0, output: 0, cacheRead: 0, lastModel: null, lastAt: null };
  }
  dailyUsage.calls += u.calls ?? 1;
  dailyUsage.input += u.input ?? 0;
  dailyUsage.output += u.output ?? 0;
  dailyUsage.cacheRead += u.cacheRead ?? 0;
  dailyUsage.lastModel = model ?? dailyUsage.lastModel;
  dailyUsage.lastAt = Date.now();
}

export function getAntigravityUsage() {
  const today = localDay();
  if (dailyUsage.day !== today) {
    dailyUsage = { day: today, calls: 0, input: 0, output: 0, cacheRead: 0, lastModel: null, lastAt: null };
  }
  return { ...dailyUsage };
}

function refreshModelsInBackground() {
  if (modelsInFlight) return modelsInFlight;
  const bin = resolveAgyBin();
  modelsInFlight = new Promise((resolve) => {
    execFile(bin, ['models'], { timeout: 15000, windowsHide: true, env: cleanEnv() }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || '').trim().slice(0, 200);
        resolve({ available: false, reason: `Install Antigravity CLI (agy) and sign in.${detail ? ` (${detail})` : ''}`, models: [] });
        return;
      }
      const rawModels = parseAgyModels(stdout);
      const { models, families, variants } = antigravityCatalog(rawModels);
      if (!models.length) {
        resolve({ available: false, reason: 'Antigravity CLI (agy) listed no Gemini chat models. Run `agy` to sign in.', models: [] });
        return;
      }
      const defaultModel = families.find((f) => f.name === 'Flash')?.models[0] ?? models[0];
      resolve({ available: true, models, defaultModel, families, variants });
    });
  }).then((result) => {
    modelCache = { at: Date.now(), result, fromDisk: false };
    if (result.available) {
      void persistModelCache(modelCache);
    }
    return result;
  }).finally(() => { modelsInFlight = null; });
  return modelsInFlight;
}

async function fetchModels() {
  if (modelCache) {
    const ttl = modelCache.result.available ? MODEL_CACHE_TTL_MS : ERROR_CACHE_TTL_MS;
    const stale = modelCache.fromDisk || Date.now() - modelCache.at >= ttl;
    if (stale) void refreshModelsInBackground();
    return modelCache.result;
  }
  return refreshModelsInBackground();
}

async function* streamAgy({ system, messages, model, signal, onUsage }) {
  if (typeof model !== 'string' || !SAFE_MODEL_RE.test(model)) {
    throw new ProviderError('Invalid Antigravity model id.');
  }
  if ((messages ?? []).some((m) => (m.attachments ?? []).length > 0)) {
    throw new ProviderError('Antigravity CLI does not support inline image or PDF attachments.');
  }
  if (signal?.aborted) throw new ProviderError('Request aborted.');

  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-agy-'));
  let child = null;
  let exited = Promise.resolve(0);
  const onAbort = () => { if (child) killTree(child); };

  try {
    if (signal?.aborted) throw new ProviderError('Request aborted.');
    const args = [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--disable-slash-commands',
      '--model', model,
      '--settings', AGY_SETTINGS_JSON,
      '--print-timeout', '10m',
    ];
    child = spawn(resolveAgyBin(), args, {
      shell: false,
      cwd: dir,
      env: cleanEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { killTree(child); throw new ProviderError('Request aborted.'); }

    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    exited = new Promise((resolve) => {
      child.on('close', (code, sig) => resolve(code ?? sig ?? -1));
      child.on('error', (err) => {
        stderr = (stderr + '\n' + err.message).slice(-2000);
        resolve(-1);
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`${JSON.stringify({ event: 'user', message: { content: formatAgyPrompt({ system, messages }) } })}\n`);

    let failure = null;
    let produced = false;
    let confirmedSuccess = false;
    for await (const line of createInterface({ input: child.stdout })) {
      const parsed = parseAgyEvent(line);
      if (!parsed) continue;
      if (parsed.kind === 'delta') {
        produced = true;
        yield parsed.text;
      } else if (parsed.kind === 'result') {
        if (parsed.usage) {
          recordAntigravityUsage(parsed.usage, model);
          onUsage?.(parsed.usage);
        }
        if (parsed.error) failure = parsed.error;
        if (parsed.ok) confirmedSuccess = true;
        if (!produced && parsed.response) {
          produced = true;
          yield parsed.response;
        }
      }
    }
    const exitVal = await exited;
    if (signal?.aborted) throw new ProviderError('Request aborted.');
    if (failure) throw new ProviderError(failure);
    if (exitVal !== 0 && !confirmedSuccess) {
      const detail = stderr.trim();
      throw new ProviderError(detail ? `Antigravity CLI exited (${exitVal}): ${detail}` : `Antigravity CLI exited (${exitVal}).`);
    }
    if (!produced) throw new ProviderError('Antigravity CLI returned an empty response.');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (child) {
      killTree(child);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((err) => { if (err?.code !== 'ENOENT') console.error('Antigravity temp dir cleanup failed:', err.message); });
  }
}

export const antigravity = {
  id: 'antigravity',
  name: 'Antigravity (Gemini)',

  async available() {
    return fetchModels();
  },

  async *stream({ system, messages, model, effort, signal, onModel, onUsage }) {
    if (typeof model !== 'string' || !SAFE_MODEL_RE.test(model)) {
      throw new ProviderError('Invalid Antigravity model id.');
    }
    if ((messages ?? []).some((m) => (m.attachments ?? []).length > 0)) {
      throw new ProviderError('Antigravity CLI does not support inline image or PDF attachments.');
    }
    if (signal?.aborted) throw new ProviderError('Request aborted.');
    let wire = model;
    if (!EFFORT_SUFFIX_RE.test(model)) {
      const info = await this.available();
      if (!info.available) {
        throw new ProviderError(info.reason || 'Antigravity CLI is not available.');
      }
      wire = antigravityWireModel(model, effort, info.variants ?? {});
    }
    onModel?.(wire);
    yield* refuseBlocked(streamAgy({ system, messages, model: wire, signal, onUsage }));
  },
};
