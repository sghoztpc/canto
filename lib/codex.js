// Codex: the user's OpenAI Codex plan, signed in directly through the local Codex CLI (codex.exe),
// as a provider of its own (id "codex"). No OmniRoute required.
// Model catalog comes from ~/.codex/models_cache.json; streaming runs `codex exec --json` with
// built-in shell/exec tools disabled so Canto's own confined tool loop stays in control.
import { spawn, execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { ProviderError, killTree } from './providers.js';

export const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const FAMILIES = ['Astra', 'Sol', 'Terra', 'Luna'];
const MODEL = /^gpt-(\d+(?:\.\d+)*)-(astra|sol|terra|luna)$/;
const SAFE_MODEL_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const TRANSCRIPT_INTRO = 'Below is the conversation so far, oldest first. Continue it as the assistant: reply to the last message.';
const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp' };
// Strict allowlist of OS/runtime env vars passed to codex.exe (no API keys, tokens, or app secrets).
const ALLOWED_ENV = new Set([
  'PATH', 'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'PATHEXT', 'TEMP', 'TMP',
  'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA',
  'CODEX_HOME', 'LANG', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
]);

const versionParts = (v) => v.split('.').map(Number);
function newer(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

export function cleanCodexEnv(source = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined && ALLOWED_ENV.has(k.toUpperCase())) out[k] = v;
  }
  return out;
}

export function resolveCodexBin() {
  if (process.env.CODEX_BIN && existsSync(process.env.CODEX_BIN)) return process.env.CODEX_BIN;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const binRoot = path.join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
    if (existsSync(binRoot)) {
      try {
        const dirs = readdirSync(binRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => {
            const exe = path.join(binRoot, d.name, 'codex.exe');
            return existsSync(exe) ? { exe, mtime: statSync(exe).mtimeMs } : null;
          })
          .filter(Boolean)
          .sort((a, b) => b.mtime - a.mtime);
        if (dirs.length) return dirs[0].exe;
      } catch { /* fall through */ }
    }
  }
  const sandboxBin = path.join(os.homedir(), '.codex', '.sandbox-bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  if (existsSync(sandboxBin)) return sandboxBin;
  return process.platform === 'win32' ? 'codex.exe' : 'codex';
}

function buildFamilies(found) {
  return FAMILIES.map((name) => {
    const list = found
      .filter((f) => f.family === name.toLowerCase())
      .sort((a, b) => (newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0));
    return { name, models: list.map((f) => f.id) };
  }).filter((f) => f.models.length);
}

// Backwards-compatible catalog builder from `cx/<id>` list (kept for unit tests and OmniRoute parity).
export function codexCatalog(ids) {
  const set = new Set((ids ?? []).filter((id) => typeof id === 'string' && id.startsWith('cx/')).map((id) => id.slice(3)));
  const variants = {};
  const found = [];
  for (const id of set) {
    const m = MODEL.exec(id);
    if (!m) continue;
    found.push({ id, version: m[1], family: m[2] });
    variants[id] = CODEX_EFFORTS.filter((e) => set.has(`${id}-${e}`));
  }
  const families = buildFamilies(found);
  return { models: families.flatMap((f) => f.models), families, variants };
}

// Direct catalog builder from ~/.codex/models_cache.json.
export function codexCatalogFromCache(cache) {
  const list = Array.isArray(cache?.models) ? cache.models : [];
  const variants = {};
  const found = [];
  const seen = new Set();
  for (const entry of list) {
    const id = entry?.slug;
    if (typeof id !== 'string' || seen.has(id)) continue;
    const m = MODEL.exec(id);
    if (!m) continue;
    seen.add(id);
    found.push({ id, version: m[1], family: m[2] });
    const supported = new Set((entry.supported_reasoning_levels ?? []).map((r) => r?.effort));
    variants[id] = CODEX_EFFORTS.filter((e) => supported.has(e));
  }
  const families = buildFamilies(found);
  return { models: families.flatMap((f) => f.models), families, variants };
}

// Display wire name for route line: "<model>-<effort>" when that variant exists, else the base model.
export function codexWireModel(model, effort, variants = {}) {
  return CODEX_EFFORTS.includes(effort) && variants[model]?.includes(effort) ? `${model}-${effort}` : model;
}

export function formatCodexPrompt({ system, messages }) {
  const parts = [];
  if (system && String(system).trim()) {
    parts.push(`System instructions:\n${String(system).trim()}`);
  }
  const list = messages ?? [];
  if (list.length === 1) {
    parts.push(list[0].text || 'Please inspect the attached image.');
  } else if (list.length > 1) {
    const lines = [TRANSCRIPT_INTRO];
    for (const m of list) {
      lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text ?? ''}`);
    }
    parts.push(lines.join('\n\n'));
  }
  return parts.join('\n\n');
}

// Codex's own actions. Canto runs Codex with its tools switched off (read-only sandbox, --disable flags) and does every
// action itself, with the user's approval. If a Codex update renamed a flag, Codex could act on its own; such an event
// stops the run (kind "unexpected") instead of being skipped silently.
export const CODEX_ACTION_ITEMS = new Set(['command_execution', 'file_change', 'mcp_tool_call', 'web_search']);

export function parseCodexEvent(line) {
  if (!line || !line.startsWith('{')) return null;
  let ev;
  try { ev = JSON.parse(line); } catch { return null; }
  if (/^item\.(started|updated|completed)$/.test(ev.type) && CODEX_ACTION_ITEMS.has(ev.item?.type)) {
    return { kind: 'unexpected', itemType: ev.item.type };
  }
  if ((ev.type === 'item.updated' || ev.type === 'item.completed') && ev.item?.type === 'agent_message') {
    const text = typeof ev.item.text === 'string' ? ev.item.text : '';
    return text ? { kind: 'message', id: ev.item.id ?? null, text } : null;
  }
  if (ev.type === 'turn.completed') {
    const u = ev.usage;
    const usage = u ? {
      calls: 1,
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cached_input_tokens ?? 0,
    } : null;
    return { kind: 'done', usage };
  }
  if (ev.type === 'turn.failed') {
    return { kind: 'error', message: ev.error?.message || 'Codex CLI turn failed.' };
  }
  if (ev.type === 'error' && ev.message) {
    return { kind: 'error', message: ev.message };
  }
  return null;
}

const localDay = () => new Date().toLocaleDateString('en-CA');
let dailyUsage = { day: localDay(), calls: 0, input: 0, output: 0, cacheRead: 0, lastModel: null, lastAt: null };

function recordCodexUsage(u, model) {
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

export function getCodexUsage() {
  const today = localDay();
  if (dailyUsage.day !== today) {
    dailyUsage = { day: today, calls: 0, input: 0, output: 0, cacheRead: 0, lastModel: null, lastAt: null };
  }
  return { ...dailyUsage };
}

const FALLBACK_MODELS = ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'];
// The "--version" probe for a bare command name. A success is remembered; a failure (a timeout, Codex installed later)
// is tried again after a minute instead of marking Codex "not installed" until Canto restarts. Kept per executable.
const binChecks = new Map(); // bin -> { ok, at, pending }
const BIN_RETRY_MS = 60_000;

async function isBinRunnable(bin) {
  if (existsSync(bin)) return true;
  const known = binChecks.get(bin);
  if (known?.ok) return true;
  if (known?.pending) return known.pending;
  if (known && Date.now() - known.at < BIN_RETRY_MS) return false;
  const pending = new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 8000, windowsHide: true, env: cleanCodexEnv() }, (err) => resolve(!err));
  }).then((ok) => { binChecks.set(bin, { ok, at: Date.now() }); return ok; });
  binChecks.set(bin, { ok: false, at: Date.now(), pending });
  return pending;
}

async function loadDirectCatalog() {
  const codexDir = path.join(os.homedir(), '.codex');
  const authPath = path.join(codexDir, 'auth.json');
  const bin = resolveCodexBin();
  if (!(await isBinRunnable(bin))) {
    return { available: false, reason: 'Install Codex CLI and sign in.', models: [] };
  }
  if (!existsSync(authPath)) {
    return { available: false, reason: 'Sign in to Codex (missing ~/.codex/auth.json).', models: [] };
  }
  try {
    const cache = JSON.parse(await readFile(path.join(codexDir, 'models_cache.json'), 'utf8'));
    const cat = codexCatalogFromCache(cache);
    if (cat.models.length) {
      const defaultModel = cat.families.find((f) => f.name === 'Sol')?.models[0] ?? cat.models[0];
      return { available: true, ...cat, defaultModel };
    }
  } catch (err) {
    // No cache yet is normal; a broken one is worth a line in the log, since the fallback list may not match the account.
    if (err?.code !== 'ENOENT') console.warn('Codex models_cache.json could not be read, so the usual Codex families are listed:', err.message);
  }
  const fallbackIds = FALLBACK_MODELS.flatMap((m) => [`cx/${m}`, ...CODEX_EFFORTS.map((e) => `cx/${m}-${e}`)]);
  const cat = codexCatalog(fallbackIds);
  const defaultModel = cat.families.find((f) => f.name === 'Sol')?.models[0] ?? cat.models[0];
  return { available: true, ...cat, defaultModel };
}

function resolveModelAndEffort(model, effort, variants) {
  const baseModel = model.replace(/-(low|medium|high|xhigh|max)$/, '');
  const chosenEffort = CODEX_EFFORTS.includes(effort) && (!variants[baseModel]?.length || variants[baseModel].includes(effort))
    ? effort
    : (variants[baseModel]?.includes('medium') ? 'medium' : variants[baseModel]?.[0] ?? 'medium');
  return { baseModel, chosenEffort, wire: codexWireModel(baseModel, chosenEffort, variants) };
}

async function stageImageAttachments(dir, messages) {
  const imageArgs = [];
  let idx = 0;
  for (const m of messages ?? []) {
    for (const a of m.attachments ?? []) {
      if (a.kind === 'pdf') throw new ProviderError('Codex CLI does not support inline PDF attachments.');
      if (a.base64) {
        const ext = IMAGE_EXT[a.mime] ?? '.png';
        const imgPath = path.join(dir, `img-${idx++}${ext}`);
        await writeFile(imgPath, Buffer.from(a.base64, 'base64'));
        imageArgs.push('-i', imgPath);
      }
    }
  }
  return imageArgs;
}

async function* streamCodex({ system, messages, model, effort, signal, onModel, onUsage }) {
  if (typeof model !== 'string' || !SAFE_MODEL_RE.test(model)) {
    throw new ProviderError('Invalid Codex model id.');
  }
  if (signal?.aborted) throw new ProviderError('Request aborted.');

  const avail = await codex.available();
  if (!avail.available) throw new ProviderError(avail.reason || 'Codex is not available.');
  const { baseModel, chosenEffort, wire } = resolveModelAndEffort(model, effort, avail.variants ?? {});
  onModel?.(wire);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-codex-'));
  let child = null;
  let exited = Promise.resolve(0);
  const onAbort = () => { if (child) killTree(child); };

  try {
    if (signal?.aborted) throw new ProviderError('Request aborted.');
    const imageArgs = await stageImageAttachments(dir, messages);
    const args = [
      'exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
      '-s', 'read-only',
      '--disable', 'shell_tool',
      '--disable', 'unified_exec',
      '--disable', 'code_mode_host',
      '--disable', 'sleep_tool',
      '--disable', 'skill_search',
      '-m', baseModel,
      '-c', `model_reasoning_effort="${chosenEffort}"`,
      ...imageArgs, '-',
    ];

    child = spawn(resolveCodexBin(), args, {
      shell: false, cwd: dir, env: cleanCodexEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    exited = new Promise((resolve) => {
      child.on('close', (code, sig) => resolve(code ?? sig ?? -1));
      child.on('error', (err) => { stderr = (stderr + '\n' + err.message).slice(-2000); resolve(-1); });
    });
    child.stdin.on('error', () => {});
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { killTree(child); throw new ProviderError('Request aborted.'); }
    child.stdin.end(`${formatCodexPrompt({ system, messages })}\n`);

    const sentById = new Map();
    let failure = null;
    let produced = false;
    let confirmedDone = false;

    for await (const line of createInterface({ input: child.stdout })) {
      const parsed = parseCodexEvent(line);
      if (!parsed) continue;
      if (parsed.kind === 'message') {
        const prev = parsed.id ? (sentById.get(parsed.id) ?? 0) : 0;
        if (parsed.text.length > prev) {
          const delta = parsed.text.slice(prev);
          if (parsed.id) sentById.set(parsed.id, parsed.text.length);
          produced = true;
          yield delta;
        }
      } else if (parsed.kind === 'done') {
        confirmedDone = true;
        failure = null;
        if (parsed.usage) {
          recordCodexUsage(parsed.usage, wire);
          onUsage?.(parsed.usage);
        }
      } else if (parsed.kind === 'error') {
        failure = parsed.message;
      } else if (parsed.kind === 'unexpected') {
        killTree(child);
        throw new ProviderError(`Codex tried to use its own tool (${parsed.itemType}), which Canto does not allow; the run was stopped. Its tool flags may need updating.`);
      }
    }

    const exitVal = await exited;
    if (signal?.aborted) throw new ProviderError('Request aborted.');
    if (failure && !confirmedDone) {
      const limited = /usage limit|rate limit|too many requests|429/i.test(failure);
      throw new ProviderError(failure, limited ? { status: 429 } : {});
    }
    if (exitVal !== 0 && !confirmedDone) {
      const detail = stderr.trim();
      throw new ProviderError(detail ? `Codex CLI exited (${exitVal}): ${detail}` : `Codex CLI exited (${exitVal}).`);
    }
    if (!produced) throw new ProviderError('Codex CLI returned an empty response.');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (child && child.exitCode === null) {
      killTree(child);
      let timer;
      await Promise.race([exited, new Promise((r) => { timer = setTimeout(r, 3000); timer.unref?.(); })]);
      clearTimeout(timer);
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((err) => {
      console.error('Could not clean up Codex temp dir:', err.message);
    });
  }
}

export const codex = {
  id: 'codex',
  name: 'Codex',

  async available() {
    return loadDirectCatalog();
  },

  async *stream(options) {
    yield* streamCodex(options);
  },
};
