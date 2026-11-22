// Lifecycle hooks (PreToolUse, PostToolUse, Stop) compatible with Claude Code's settings.json hooks format
// and Canto's own data/hooks.json (Tier 4 #16).
//
// Hook configuration format (matches Claude Code):
// {
//   "PreToolUse":  [{ "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "...", "timeout": 10 }] }],
//   "PostToolUse": [{ "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "...", "timeout": 10 }] }],
//   "Stop":        [{ "hooks": [{ "type": "command", "command": "...", "timeout": 10 }] }]
// }
//
// Protocol:
// - Stdin receives JSON: { hook_event_name, session_id, cwd, tool_name?, tool_input?, tool_response? }
// - Exit code 0: success.
// - Exit code 2 on PreToolUse: blocks the tool call and returns stderr (or stdout) as the refusal reason.
// - Any other exit code or timeout: logged as a non-fatal warning; never crashes the turn.

import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'Stop'];
export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;
const MAX_HOOK_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 4_000;
const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;

function cleanHookEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !SECRET_ENV.test(k)));
}

function killHookTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.on('error', () => {});
  } else {
    try { child.kill('SIGKILL'); } catch { /* Already exited. */ }
  }
}

// Maps Canto tool names and arguments to Claude Code's tool_name and tool_input shape so existing
// Claude Code hooks (such as ds_hooks.py expecting Edit/Write and tool_input.file_path) work unchanged.
const CANTO_TO_CLAUDE_TOOL = {
  read_file: 'Read',
  list_dir: 'Glob',
  search_files: 'Grep',
  edit_file: 'Edit',
  write_file: 'Write',
  run_command: 'Bash',
  delegate: 'Agent',
};

export function toClaudeToolEvent(toolName, args = {}, workspace = null) {
  const name = String(toolName ?? '');
  const claudeName = CANTO_TO_CLAUDE_TOOL[name] ?? name;
  const rawArgs = args && typeof args === 'object' ? args : {};
  const toolInput = { ...rawArgs };
  if (typeof rawArgs.path === 'string' && !toolInput.file_path) {
    toolInput.file_path = workspace && !path.isAbsolute(rawArgs.path)
      ? path.resolve(workspace, rawArgs.path)
      : rawArgs.path;
  }
  return { claudeName, cantoName: name, toolInput };
}

export function normalizeHooksConfig(raw) {
  const out = { PreToolUse: [], PostToolUse: [], Stop: [] };
  if (!raw || typeof raw !== 'object') return out;
  const source = raw.hooks && typeof raw.hooks === 'object' && !Array.isArray(raw.hooks) ? raw.hooks : raw;
  for (const event of HOOK_EVENTS) {
    const entries = Array.isArray(source[event]) ? source[event] : [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const matcher = typeof entry.matcher === 'string' && entry.matcher.trim() ? entry.matcher.trim() : '*';
      const hooks = Array.isArray(entry.hooks) ? entry.hooks : [];
      const validHooks = [];
      for (const h of hooks) {
        if (!h || typeof h !== 'object') continue;
        if (h.type && h.type !== 'command') continue;
        if (typeof h.command !== 'string' || !h.command.trim()) continue;
        const timeoutSec = Number(h.timeout);
        const timeoutMs = Number.isFinite(timeoutSec) && timeoutSec > 0
          ? Math.min(MAX_HOOK_TIMEOUT_MS, Math.round(timeoutSec * 1000))
          : DEFAULT_HOOK_TIMEOUT_MS;
        validHooks.push({ type: 'command', command: h.command.trim(), timeoutMs });
      }
      if (validHooks.length) out[event].push({ matcher, hooks: validHooks });
    }
  }
  return out;
}

export function mergeHooksConfigs(...configs) {
  const merged = { PreToolUse: [], PostToolUse: [], Stop: [] };
  const seen = { PreToolUse: new Set(), PostToolUse: new Set(), Stop: new Set() };
  for (const cfg of configs) {
    const norm = normalizeHooksConfig(cfg);
    for (const event of HOOK_EVENTS) {
      for (const group of norm[event]) {
        const uniqueHooks = [];
        for (const h of group.hooks) {
          const key = `${group.matcher}::${h.command}`;
          if (seen[event].has(key)) continue;
          seen[event].add(key);
          uniqueHooks.push(h);
        }
        if (uniqueHooks.length) merged[event].push({ matcher: group.matcher, hooks: uniqueHooks });
      }
    }
  }
  return merged;
}

// Checks whether a hook group's matcher matches the tool call.
// Matchers in Claude Code can be "*", "", or a regex / pipe-separated pattern like "Edit|Write|MultiEdit".
export function hookMatches(matcher, toolName, workspace = null) {
  const pattern = String(matcher ?? '*').trim();
  if (!pattern || pattern === '*') return true;
  const { claudeName, cantoName } = toClaudeToolEvent(toolName, {}, workspace);
  try {
    const re = new RegExp(`^(?:${pattern})$`, 'i');
    return re.test(claudeName) || re.test(cantoName);
  } catch {
    return pattern.toLowerCase() === claudeName.toLowerCase() || pattern.toLowerCase() === cantoName.toLowerCase();
  }
}

async function readJsonSafe(file) {
  try {
    const text = await readFile(file, 'utf8');
    return { ok: true, value: JSON.parse(text.replace(/^\uFEFF/, '')) };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true, value: null };
    return { ok: false, value: null };
  }
}

const hooksCache = new Map();
const MAX_HOOKS_CACHE = 32;

export function clearHooksCache() {
  hooksCache.clear();
}

async function fileSig(file) {
  if (!file) return 'none';
  try {
    const s = await stat(file);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return 'missing';
  }
}

// Loads and merges hooks from ~/.claude/settings.json and Canto's data/hooks.json.
// Cached in memory and invalidated automatically whenever either file's mtime or size changes.
export async function loadHooks({ home = null, hooksFile = null } = {}) {
  const claudeFile = home ? path.join(home, '.claude', 'settings.json') : null;
  const key = `${claudeFile ?? ''}|${hooksFile ?? ''}`;
  const [sig1, sig2] = await Promise.all([fileSig(claudeFile), fileSig(hooksFile)]);
  const sig = `${sig1}|${sig2}`;
  const cached = hooksCache.get(key);
  if (cached && cached.sig === sig) return cached.config;

  const [claudeRes, cantoRes] = await Promise.all([
    claudeFile ? readJsonSafe(claudeFile) : Promise.resolve({ ok: true, value: null }),
    hooksFile ? readJsonSafe(hooksFile) : Promise.resolve({ ok: true, value: null }),
  ]);
  const config = mergeHooksConfigs(claudeRes.value, cantoRes.value);
  if (claudeRes.ok && cantoRes.ok) {
    if (!hooksCache.has(key) && hooksCache.size >= MAX_HOOKS_CACHE) hooksCache.delete(hooksCache.keys().next().value);
    hooksCache.set(key, { sig, config });
  }
  return config;
}

// Default command runner: spawns a shell command, writes payload JSON to stdin, and collects exit code + output.
export function defaultRunCommand(command, payloadJson, { cwd = process.cwd(), timeoutMs = DEFAULT_HOOK_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawn(command, {
        cwd: cwd || process.cwd(),
        env: cleanHookEnv(),
        shell: true,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      done({ code: 1, stdout: '', stderr: err.message, timedOut: false });
      return;
    }

    const timer = setTimeout(() => {
      killHookTree(child);
      done({ code: 124, stdout: stdout.slice(0, MAX_OUTPUT_CHARS), stderr: 'Hook timed out.', timedOut: true });
    }, timeoutMs);

    child.stdin?.on('error', () => {});
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += String(chunk);
    });
    child.on('error', (err) => {
      done({ code: 1, stdout: stdout.slice(0, MAX_OUTPUT_CHARS), stderr: err.message, timedOut: false });
    });
    child.on('close', (code) => {
      done({ code: code ?? 0, stdout: stdout.slice(0, MAX_OUTPUT_CHARS).trim(), stderr: stderr.slice(0, MAX_OUTPUT_CHARS).trim(), timedOut: false });
    });

    try {
      child.stdin?.write(payloadJson);
      child.stdin?.end();
    } catch { /* Child may close stdin immediately. */ }
  });
}

// Runs all matching hooks for an event (`PreToolUse`, `PostToolUse`, `Stop`).
// Returns `{ blocked: boolean, reason: string, ran: number, warnings: string[] }`.
export async function runHooks({
  event,
  hooksConfig,
  chatId = null,
  workspace = null,
  toolName = null,
  toolArgs = null,
  toolResult = null,
  exec = defaultRunCommand,
} = {}) {
  const norm = normalizeHooksConfig(hooksConfig);
  const groups = norm[event] ?? [];
  if (!groups.length) return { blocked: false, reason: '', ran: 0, warnings: [] };

  const { claudeName, cantoName, toolInput } = toolName
    ? toClaudeToolEvent(toolName, toolArgs, workspace)
    : { claudeName: null, cantoName: null, toolInput: null };

  const payload = JSON.stringify({
    hook_event_name: event,
    session_id: chatId ?? 'canto',
    cwd: workspace ?? process.cwd(),
    ...(claudeName ? { tool_name: claudeName, canto_tool_name: cantoName, tool_input: toolInput } : {}),
    ...(toolResult !== null && toolResult !== undefined ? { tool_response: String(toolResult).slice(0, MAX_OUTPUT_CHARS) } : {}),
  });

  let ran = 0;
  const warnings = [];
  for (const group of groups) {
    if (toolName && !hookMatches(group.matcher, toolName, workspace)) continue;
    for (const h of group.hooks) {
      ran++;
      const res = await exec(h.command, payload, { cwd: workspace ?? process.cwd(), timeoutMs: h.timeoutMs });
      if (res.code === 2 && event === 'PreToolUse') {
        const reason = res.stderr || res.stdout || `Blocked by PreToolUse hook: ${h.command}`;
        return { blocked: true, reason, ran, warnings };
      }
      if (res.code !== 0) {
        warnings.push(`Hook (${event}) exited with code ${res.code}: ${res.stderr || h.command}`);
      }
    }
  }
  return { blocked: false, reason: '', ran, warnings };
}
