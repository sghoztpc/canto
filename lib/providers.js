// Provider adapters. Each one exposes:
//   available(): Promise<{available, reason?, models, defaultModel}>
//   stream({system, messages, model, signal, effort, fast, onNotice}): async generator of text chunks
// messages: [{role: 'user'|'assistant', text}]. Errors are thrown as ProviderError.
// onNotice(text) reports something the user should know about a reply that still worked.

import { spawn, exec } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { retryAfterMs } from './cooldowns.js';

// status and retryAfter (ms) come from the provider's HTTP answer when there is one, so a rate
// limit or an empty balance can be remembered (lib/cooldowns.js).
export class ProviderError extends Error {
  constructor(message, { status = null, retryAfter = null } = {}) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

// ---------------------------------------------------------------- Gemini (REST)

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_DEFAULT = 'gemini-flash-lite-latest'; // The most reliable under load when this was built.
const GEMINI_NOT_CHAT = /(tts|image|banana|transcribe|robotics|computer-use|customtools|omni)/;
const FIRST_BYTE_TIMEOUT_MS = 30_000;
const hiddenThinkingNote = (tokens) => `Thought for ${tokens} tokens, but this model didn't share it`;
const RETRY_DELAYS_MS = [1000, 3000, 7000];

const GEMINI_RECHECK_MS = 24 * 60 * 60 * 1000;
const GEMINI_PROBE_TIMEOUT_MS = 10_000;
const GEMINI_SLOW_MS = 4000;

let geminiModels = null; // { checked, models, health }: the models this key can use.
let geminiChecking = null;
let geminiCacheFile = null;
let usage = null;

export function setGeminiCacheFile(file) { geminiCacheFile = file; }
export function setUsageStore(store) { usage = store; }

// How a model behaved the last time it was tried, for the caution beside its name.
export function geminiHealth(status, ms) {
  if (status === 429) return { status: 'limited' };
  if (status >= 500) return { status: 'busy' };
  if (status === 0) return { status: 'silent' };
  return { status: ms >= GEMINI_SLOW_MS ? 'slow' : 'ok', ms };
}

function saveGeminiCache() {
  if (!geminiCacheFile) return Promise.resolve();
  return mkdir(path.dirname(geminiCacheFile), { recursive: true })
    .then(() => writeFile(geminiCacheFile, JSON.stringify(geminiModels, null, 1)))
    .catch((err) => console.error('Could not save the Gemini list:', err.message));
}

function noteGeminiHealth(model, status, ms) {
  if (!geminiModels?.models.includes(model)) return;
  geminiModels.health = { ...geminiModels.health, [model]: geminiHealth(status, ms) };
  saveGeminiCache();
}

// The API lists every model, including ones this key may never call, so access can only be
// learned by trying. Only a clear refusal counts: a busy or slow model is still available.
export function geminiModelUsable(status, message = '') {
  if (status === 403 || status === 404) return false;
  return !(status === 429 && /limit: 0\b/.test(message));
}

// Returns { models, health }, or throws if the list itself can't be fetched.
async function probeGeminiModels(key) {
  const res = await fetch(`${GEMINI_BASE}/models?pageSize=200`, {
    headers: { 'x-goog-api-key': key },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { models = [] } = await res.json();
  const ids = models
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => m.name.replace('models/', ''))
    .filter((id) => id.startsWith('gemini-') && !GEMINI_NOT_CHAT.test(id));
  const results = await Promise.all(ids.map(async (id) => {
    const started = Date.now();
    try {
      const probe = await fetch(`${GEMINI_BASE}/models/${id}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 1 } }),
        signal: AbortSignal.timeout(GEMINI_PROBE_TIMEOUT_MS),
      });
      const body = await probe.json().catch(() => ({}));
      const ms = Date.now() - started;
      if (probe.ok) {
        usage?.geminiRequest(id);
        usage?.geminiTokens(id, body.usageMetadata?.totalTokenCount);
      }
      return { id, usable: geminiModelUsable(probe.status, body.error?.message), health: geminiHealth(probe.status, ms) };
    } catch {
      return { id, usable: true, health: geminiHealth(0) }; // No answer is not a refusal.
    }
  }));
  const kept = results.filter((r) => r.usable);
  return { models: kept.map((r) => r.id), health: Object.fromEntries(kept.map((r) => [r.id, r.health])) };
}

function refreshGeminiModels(key) {
  geminiChecking ??= (async () => {
    const { models, health } = await probeGeminiModels(key);
    if (!models.length) throw new Error('this API key was refused by every model');
    geminiModels = { checked: Date.now(), models, health };
    await saveGeminiCache();
  })().finally(() => { geminiChecking = null; });
  return geminiChecking;
}

async function loadGeminiCache() {
  if (geminiModels || !geminiCacheFile) return;
  try {
    const saved = JSON.parse(await readFile(geminiCacheFile, 'utf8'));
    // A list saved before cautions existed has no health, so have it checked again.
    if (Array.isArray(saved.models) && saved.models.length) geminiModels = saved.health ? saved : { ...saved, checked: 0, health: {} };
  } catch { /* Nothing saved yet. */ }
}

// Gemini 3 and later take a thinking level, up to "high". Older models do not take one.
const GEMINI_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };
export function geminiThinkingLevel(model, effort) {
  return /^gemini-[12]\./.test(model) ? null : (GEMINI_LEVELS[effort] ?? null);
}

const gemini = {
  id: 'gemini',
  name: 'Google',

  async available() {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return { available: false, reason: 'Set GEMINI_API_KEY and restart', models: [] };
    await loadGeminiCache();
    if (!geminiModels) {
      try {
        await refreshGeminiModels(key);
      } catch (err) {
        // Keep the provider usable when the listing fails, and retry the listing next time.
        return { available: true, models: [GEMINI_DEFAULT], defaultModel: GEMINI_DEFAULT, reason: `Model list unavailable: ${err.message}` };
      }
    } else if (Date.now() - geminiModels.checked > GEMINI_RECHECK_MS) {
      // Answer with what is known, and update it in the background.
      refreshGeminiModels(key).catch(() => {});
    }
    const { models, health: modelHealth } = geminiModels;
    if (!models.includes(GEMINI_DEFAULT)) return { available: true, models, modelHealth, defaultModel: models[0] };
    return { available: true, models: [GEMINI_DEFAULT, ...models.filter((m) => m !== GEMINI_DEFAULT)], modelHealth, defaultModel: GEMINI_DEFAULT };
  },

  async *stream({ system, messages, model, signal, effort, onNotice }) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new ProviderError('GEMINI_API_KEY is not set.');
    if (!/^[\w.-]+$/.test(model)) throw new ProviderError('Invalid model name.');

    let level = geminiThinkingLevel(model, effort);
    let wantThoughts = true;
    const makeBody = () => JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [
          ...(m.attachments ?? []).map((a) => ({ inlineData: { mimeType: a.mime, data: a.base64 } })),
          ...(m.text ? [{ text: m.text }] : []),
        ],
      })),
      ...(level || wantThoughts ? { generationConfig: { thinkingConfig: { ...(wantThoughts ? { includeThoughts: true } : {}), ...(level ? { thinkingLevel: level } : {}) } } } : {}),
    });
    let body = makeBody();

    const started = Date.now();
    let res;
    for (let attempt = 0; ; attempt++) {
      const firstByte = AbortSignal.timeout(FIRST_BYTE_TIMEOUT_MS);
      try {
        res = await fetch(`${GEMINI_BASE}/models/${model}:streamGenerateContent?alt=sse`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body,
          signal: AbortSignal.any([signal, firstByte]),
        });
      } catch (err) {
        if (signal.aborted) return;
        // A stalled model rarely recovers on retry, so fail now and let the user pick another.
        if (firstByte.aborted) {
          noteGeminiHealth(model, 0);
          throw new ProviderError(`${model} did not respond in ${FIRST_BYTE_TIMEOUT_MS / 1000}s. Retry, or choose another model.`);
        }
        if (attempt >= RETRY_DELAYS_MS.length) throw new ProviderError(`Could not reach Gemini: ${err.message}`);
        await sleep(RETRY_DELAYS_MS[attempt], signal);
        continue;
      }
      if (res.ok) break;
      // A model may refuse the thinking level. A reply at its default beats no reply.
      if (res.status === 400 && (level || wantThoughts)) {
        await res.body?.cancel();
        // Give up the effort level first, and asking to see its thinking only if that fails.
        if (level) {
          level = null;
          onNotice?.(`${model} does not take an effort level, so it used its default.`);
        } else {
          wantThoughts = false;
        }
        body = makeBody();
        attempt--;
        continue;
      }
      const retryable = res.status === 429 || res.status >= 500;
      if (res.status === 429) usage?.geminiLimited(model, await res.clone().json().catch(() => null));
      if (retryable && attempt < RETRY_DELAYS_MS.length) {
        await res.body?.cancel();
        await sleep(RETRY_DELAYS_MS[attempt], signal);
        if (signal.aborted) return;
        continue;
      }
      let message = `HTTP ${res.status}`;
      try { message = (await res.json()).error?.message ?? message; } catch { /* keep the status */ }
      const hint = retryable ? ` Retry, or choose another model.` : '';
      if (retryable) noteGeminiHealth(model, res.status);
      throw new ProviderError(`Gemini (${model}): ${message}${hint}`, { status: res.status, retryAfter: retryAfterMs(res.headers.get('retry-after')) });
    }

    usage?.geminiRequest(model);
    let buffer = '';
    let tokens = 0;
    let thoughtTokens = 0;
    let sawThoughts = false;
    let waiting = true;
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        // Time to the first words, since the reply headers arrive before any are written.
        if (waiting) { waiting = false; noteGeminiHealth(model, 200, Date.now() - started); }
        buffer += decoder.decode(chunk, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith('data:')) continue;
          const data = JSON.parse(line.slice(5));
          if (data.error) throw new ProviderError(`Gemini: ${data.error.message}`);
          tokens = data.usageMetadata?.totalTokenCount ?? tokens;
          thoughtTokens = data.usageMetadata?.thoughtsTokenCount ?? thoughtTokens;
          const candidate = data.candidates?.[0];
          if (data.promptFeedback?.blockReason) throw new ProviderError(`Gemini blocked this prompt (${data.promptFeedback.blockReason}).`);
          for (const part of candidate?.content?.parts ?? []) {
            if (!part.text) continue;
            if (part.thought) {
              sawThoughts = true;
              yield { thinking: part.text };
            } else {
              yield part.text;
            }
          }
          if (candidate?.finishReason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(candidate.finishReason)) {
            throw new ProviderError(`Gemini stopped early (${candidate.finishReason}).`);
          }
        }
      }
      if (thoughtTokens && !sawThoughts) onNotice?.(hiddenThinkingNote(thoughtTokens));
    } catch (err) {
      if (signal.aborted) return;
      throw err instanceof ProviderError ? err : new ProviderError(`Gemini stream failed: ${err.message}`);
    } finally {
      usage?.geminiTokens(model, tokens);
    }
  },
};

// ---------------------------------------------------------------- Claude (signed-in CLI)

// No Fable: the user's Pro plan does not include it, so it is not offered (2026-11-11).
export const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const CLAUDE_DEFAULT = 'claude-opus-5-5';
// Aliases the CLI resolves itself. Only subagents use them: see lib/agents.js.
export const CLAUDE_ALIASES = ['opus', 'sonnet', 'haiku', 'fable'];
const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
export const claudeSupportsFast = (model) => model === 'claude-opus-5-5';

// Every value here is fixed, allowlisted or generated by the caller, because this
// string goes through a shell.
export function claudeCommand({ model, effort, promptFile, settingsFile, jsonInput, showThinking }) {
  return [
    'claude -p --output-format stream-json --verbose --include-partial-messages',
    ...(showThinking ? ['--thinking-display summarized'] : []),
    ...(jsonInput ? ['--input-format stream-json'] : []),
    '--tools "" --strict-mcp-config --setting-sources "" --no-session-persistence',
    `--effort ${CLAUDE_EFFORTS.has(effort) ? effort : 'medium'} --model ${model} --system-prompt-file "${promptFile}"`,
    ...(settingsFile ? [`--settings "${settingsFile}"`] : []),
  ].join(' ');
}

export function killTree(child) {
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') exec(`taskkill /pid ${child.pid} /T /F`, () => {});
  else child.kill('SIGTERM');
}

// The CLI is stateless here, so earlier turns are sent as a transcript, in one user message.
// Each earlier message is its own content block, and the block for a message never changes
// once written. That lets Claude's prompt cache reuse everything up to the last call: a tool
// step then pays in full only for what is new, instead of for the whole chat again. (Measured:
// as one block of text, a 24,000-token chat was rewritten to the cache on every call; as
// blocks, the next call read 25,169 tokens from the cache and wrote 667.)
const TRANSCRIPT_INTRO = 'Below is the conversation so far, oldest first. Continue it as the assistant: reply to the last message.';

export function claudeBlocks(messages) {
  const content = [];
  const files = (message) => {
    for (const a of message.attachments ?? []) {
      const source = { type: 'base64', media_type: a.mime, data: a.base64 };
      content.push({ type: 'text', text: `Attached file: ${a.name}` });
      content.push(a.kind === 'pdf' ? { type: 'document', source } : { type: 'image', source });
    }
  };
  if (messages.length === 1) {
    files(messages[0]);
    content.push({ type: 'text', text: messages[0].text || 'Please look at the attached file.' });
    return content;
  }
  content.push({ type: 'text', text: TRANSCRIPT_INTRO });
  for (const message of messages) {
    files(message); // A file sits just before the message it came with, so it stays put too.
    content.push({ type: 'text', text: `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.text ?? ''}` });
  }
  return content;
}

export function claudeJsonInput(messages) {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: claudeBlocks(messages) } })}\n`;
}

let claudeCheck = null;

// --thinking-display isn't in the CLI's --help, so a future version could drop it. Without
// this, that would stop every Claude reply, rather than just the thinking.
let claudeShowsThinking = true;
export const refusedThinkingOption = (stderr) => /unknown option.*thinking-display/i.test(stderr);

const claude = {
  id: 'claude',
  name: 'Claude',

  async available() {
    claudeCheck ??= new Promise((resolve) => {
      exec('claude --version', { timeout: 15000, windowsHide: true }, (err) => resolve(!err));
    });
    return (await claudeCheck)
      ? { available: true, models: CLAUDE_MODELS, defaultModel: CLAUDE_DEFAULT }
      : { available: false, reason: 'Install Claude Code and sign in', models: [] };
  },

  async *stream(options) {
    const { system, messages, model, signal, effort, fast, onNotice, onUsage, onModel } = options;
    if (!CLAUDE_MODELS.includes(model) && !CLAUDE_ALIASES.includes(model)) throw new ProviderError('Unknown Claude model.');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'canto-'));
    const promptFile = path.join(dir, 'system.txt');
    await writeFile(promptFile, system);
    const wantsFast = !!fast && claudeSupportsFast(model);
    let settingsFile = null;
    if (wantsFast) {
      settingsFile = path.join(dir, 'settings.json');
      await writeFile(settingsFile, JSON.stringify({ fastMode: true }));
    }

    // The CLI's own tools, MCP servers and settings stay off. Canto's tool loop, with
    // its folder confinement and approvals, is the only way a model can act. The shell is
    // required to launch claude.cmd on Windows.
    const jsonInput = true; // Always blocks: see claudeBlocks.
    const command = claudeCommand({ model, effort, promptFile, settingsFile, jsonInput, showThinking: claudeShowsThinking });

    const child = spawn(command, { shell: true, cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const onAbort = () => killTree(child);
    signal.addEventListener('abort', onAbort, { once: true });

    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const exited = new Promise((resolve) => {
      child.on('close', resolve);
      child.on('error', () => resolve(-1));
    });
    child.stdin.on('error', () => {}); // The CLI may exit before reading stdin; the exit code reports that.
    child.stdin.end(claudeJsonInput(messages));

    let failure = null;
    let produced = false;
    let sawThinking = false;
    let outputTokens = 0;
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        if (!line.startsWith('{')) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        const delta = event.type === 'stream_event' && event.event?.type === 'content_block_delta' ? event.event.delta : null;
        if (event.type === 'stream_event' && event.event?.type === 'message_start' && event.event.message?.usage) {
          const u = event.event.message.usage;
          // The model that really answered, which an alias or a setting can change.
          if (event.event.message.model) onModel?.(event.event.message.model);
          onUsage?.({ calls: 1, input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 });
        } else if (event.type === 'stream_event' && event.event?.type === 'message_delta' && event.event.usage?.output_tokens) {
          outputTokens = event.event.usage.output_tokens;
        }
        if (delta?.type === 'text_delta') {
          produced = true;
          yield delta.text;
        } else if (delta?.type === 'thinking_delta') {
          if (delta.thinking) {
            sawThinking = true;
            yield { thinking: delta.thinking };
          }
        } else if (event.type === 'rate_limit_event') {
          usage?.claudeLimits(event.rate_limit_info);
        } else if (event.type === 'result') {
          if (event.is_error) failure = String(event.result || event.subtype || 'Claude returned an error.');
          else if (event.stop_reason === 'refusal') failure = 'Claude declined this request.';
          // The CLI can accept fast mode and still run at standard speed, so check what happened.
          if (wantsFast && !event.is_error && event.usage?.speed !== 'fast') {
            onNotice?.('Fast mode did not apply, so this ran at standard speed.');
          }
          const thoughtTokens = event.usage?.output_tokens_details?.thinking_tokens;
          if (thoughtTokens && !sawThinking) onNotice?.(hiddenThinkingNote(thoughtTokens));
        }
      }
      const code = await exited;
      if (signal.aborted) return;
      if (code !== 0 && !produced && claudeShowsThinking && refusedThinkingOption(stderr)) {
        claudeShowsThinking = false;
        yield* claude.stream(options);
        return;
      }
      if (failure) throw new ProviderError(`Claude: ${failure}`);
      if (code !== 0 && !produced) throw new ProviderError(`Claude CLI exited with code ${code}. ${stderr.trim()}`);
    } finally {
      if (outputTokens) onUsage?.({ output: outputTokens });
      signal.removeEventListener('abort', onAbort);
      killTree(child);
      // The folder is the CLI's working directory, so Windows refuses to delete it until
      // the CLI has exited. This runs in the background so the next step need not wait.
      exited.then(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })).catch((err) => {
        console.error(`Could not remove temp folder ${dir}: ${err.code ?? err.message}`);
      });
    }
  },
};

export const providers = { gemini, claude };
