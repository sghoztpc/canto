// Connectors: local MCP servers, started as child processes and spoken to over stdio.
// Their tools join the agent's, and every call needs the user's approval, because a
// connector can do anything its server allows.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { killTree } from './providers.js';
import { SECRET_ENV, ToolError } from './tools.js';

const INIT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 120_000;
// Large connectors only send tool names with each message, so this can be generous.
const MAX_TOOLS = 150;
const MAX_RESULT_CHARS = 20_000;

export const toolPrefix = (name) => `mcp__${name}__`;
const NAME = /^[a-z0-9-]{1,30}$/;

class McpClient {
  #child; #buffer = ''; #nextId = 1; #pending = new Map();
  stderr = '';

  constructor(command, env, onExit) {
    // The shell lets a command such as "npx some-server" find npx.cmd on Windows.
    this.#child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (chunk) => this.#read(chunk));
    this.#child.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-1000); });
    this.#child.stdin.on('error', () => {});
    const failAll = (message) => {
      for (const { reject, timer } of this.#pending.values()) { clearTimeout(timer); reject(new Error(message)); }
      this.#pending.clear();
      onExit?.(message);
    };
    this.#child.on('error', (err) => failAll(`Could not start: ${err.message}`));
    this.#child.on('close', (code) => failAll(`The server stopped (exit code ${code}). ${this.stderr.trim()}`.trim()));
  }

  #read(chunk) {
    this.#buffer += chunk;
    let end;
    while ((end = this.#buffer.indexOf('\n')) !== -1) {
      const line = this.#buffer.slice(0, end).trim();
      this.#buffer = this.#buffer.slice(end + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; } // Servers may log to stdout.
      const waiting = this.#pending.get(message.id);
      if (!waiting) continue;
      this.#pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error) waiting.reject(new Error(message.error.message ?? 'The server returned an error.'));
      else waiting.resolve(message.result);
    }
  }

  request(method, params, timeout, signal) {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} timed out after ${timeout / 1000}s.`));
      }, timeout);
      this.#pending.set(id, { resolve, reject, timer });
      signal?.addEventListener('abort', () => {
        if (!this.#pending.delete(id)) return;
        clearTimeout(timer);
        reject(new Error('Cancelled.'));
      }, { once: true });
      this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method) {
    this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  stop() { killTree(this.#child); }
}

export class ConnectorManager {
  #items = new Map(); // id -> {config, client, tools, state, error}
  #counts = new Map(); // id -> the tool count last seen, kept after a stop so a list never has to start a server to count

  // A connector's server is someone else's code, so it does not get this app's secrets.
  // Anything it needs is listed in the connector's own settings.
  #env(config) {
    const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SECRET_ENV.test(key)));
    return { ...base, ...(config.env ?? {}) };
  }

  async start(config) {
    this.stop(config.id);
    const item = { config, client: null, tools: [], state: 'starting', error: null };
    this.#items.set(config.id, item);
    const onExit = (message) => {
      if (this.#items.get(config.id) !== item || item.stopping) return;
      item.state = 'error';
      item.error = message;
      item.client = null;
    };
    try {
      item.client = new McpClient(config.command, this.#env(config), onExit);
      await item.client.request('initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'canto', version: '0.1.0' },
      }, INIT_TIMEOUT_MS);
      item.client.notify('notifications/initialized');
      const tools = [];
      let cursor;
      do {
        const page = await item.client.request('tools/list', cursor ? { cursor } : {}, INIT_TIMEOUT_MS);
        tools.push(...(page.tools ?? []));
        cursor = page.nextCursor;
      } while (cursor && tools.length < MAX_TOOLS);
      item.tools = tools.slice(0, MAX_TOOLS);
      this.#counts.set(config.id, item.tools.length);
      if (item.state === 'starting') item.state = 'connected';
    } catch (err) {
      if (this.#items.get(config.id) === item && item.state !== 'error') {
        item.state = 'error';
        item.error = err.message;
        item.stopping = true;
        item.client?.stop();
        item.client = null;
      }
    }
    return this.status(config.id);
  }

  stop(id) {
    const item = this.#items.get(id);
    if (!item) return;
    item.stopping = true;
    item.client?.stop();
    this.#items.delete(id);
  }

  stopAll() { for (const id of [...this.#items.keys()]) this.stop(id); }

  status(id) {
    const item = this.#items.get(id);
    if (!item) return { state: 'off', tools: this.#counts.get(id) ?? 0, error: null };
    return { state: item.state, tools: item.tools.length, error: item.error };
  }

  // Tools from every running connector, named so they cannot clash with built-in ones.
  tools() {
    return [...this.#items.values()].filter((i) => i.state === 'connected').flatMap((item) => item.tools.map((tool) => ({
      name: `${toolPrefix(item.config.name)}${tool.name}`,
      description: String(tool.description ?? '').replace(/\s+/g, ' ').slice(0, 240),
      schema: tool.inputSchema?.properties ? { properties: tool.inputSchema.properties, required: tool.inputSchema.required } : {},
    })));
  }

  has(toolName) { return this.tools().some((t) => t.name === toolName); }

  // The full description and arguments of one connector's tools, for when the model
  // was only given their names.
  describe(connectorName, only = null) {
    let tools = this.tools().filter((t) => t.name.startsWith(toolPrefix(connectorName)));
    if (!tools.length) throw new ToolError(`No running connector is called "${connectorName}".`);
    if (Array.isArray(only) && only.length) {
      const wanted = new Set(only.map((n) => String(n).replace(toolPrefix(connectorName), '')));
      tools = tools.filter((t) => wanted.has(t.name.slice(toolPrefix(connectorName).length)));
      if (!tools.length) throw new ToolError(`None of those tools are in the ${connectorName} connector.`);
    }
    // A whole large connector at once would be huge, so it gets one line a tool. The model
    // then asks again for the few it wants.
    if (!(Array.isArray(only) && only.length) && tools.length > 20) {
      return `${tools.map((t) => `- ${t.name}: ${String(t.description ?? '').split('\n')[0].slice(0, 100)}`).join('\n')}\n\nAsk again with "tools": [...] for the arguments of the ones you need.`;
    }
    const text = JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, arguments: t.schema })), null, 1);
    return text.length > MAX_RESULT_CHARS * 2 ? `${text.slice(0, MAX_RESULT_CHARS * 2)}\n[Cut: this connector has too many tools to describe at once.]` : text;
  }

  async call(toolName, args, signal) {
    const item = [...this.#items.values()].find((i) => i.state === 'connected' && toolName.startsWith(toolPrefix(i.config.name)));
    if (!item) throw new ToolError(`That connector is not running: ${toolName}`);
    const name = toolName.slice(toolPrefix(item.config.name).length);
    let result;
    try {
      result = await item.client.request('tools/call', { name, arguments: args }, CALL_TIMEOUT_MS, signal);
    } catch (err) {
      throw new ToolError(`${item.config.name}: ${err.message}`);
    }
    const text = (result.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type} content not shown]`)).join('\n') || '(no output)';
    const shown = text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[${text.length - MAX_RESULT_CHARS} characters not shown.]` : text;
    if (result.isError) throw new ToolError(shown);
    return shown;
  }
}

// What the connector list sends the page: a short summary. No command, arguments or environment,
// so nothing a connector needs to run (or keeps secret) is on every page load. It only reads what
// the manager already knows; it never starts a server to count tools.
export function connectorSummary(configs, manager) {
  return configs.map((c) => {
    const { state, tools, error } = manager.status(c.id);
    return { id: c.id, name: c.name, enabled: !!c.enabled, toolCount: tools, status: state, error };
  });
}

// The command line of one connector, for "Show command". Never its environment values.
export const connectorCommand = (config) => [config.command, ...(Array.isArray(config.args) ? config.args : [])].join(' ');

export function validateConnector(input) {
  const name = String(input?.name ?? '').trim().toLowerCase();
  const command = String(input?.command ?? '').trim();
  if (!NAME.test(name)) throw new ToolError('The name can use lowercase letters, numbers and hyphens, up to 30 characters.');
  if (!command) throw new ToolError('Enter the command that starts the server.');
  const env = {};
  for (const line of String(input?.env ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    const key = at > 0 ? line.slice(0, at).trim() : '';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new ToolError(`Environment lines look like NAME=value. This one does not: ${line.slice(0, 40)}`);
    env[key] = line.slice(at + 1);
  }
  return { id: randomUUID(), name, command, env, enabled: true };
}
