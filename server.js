// Canto harness server: chat storage, the agent loop and static files.
// No dependencies. Listens on this machine only.

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { antigravity, getAntigravityUsage, setAntigravityCacheFile } from './lib/antigravity.js';
import { PRESETS, API_PREFIX, createApiProvider, createApiStore, getRateLimits, setModelCacheFile, setRateLimitFile } from './lib/apiproviders.js';
import { createArtifactStore } from './lib/artifacts.js';
import { createAttachmentStore } from './lib/attachments.js';
import { codex, getCodexUsage } from './lib/codex.js';
import { ConnectorManager, connectorSummary as summarizeConnectors } from './lib/connectors.js';
import { createCooldowns, restLabel } from './lib/cooldowns.js';
import { emptyProfile } from './lib/learner.js';
import { createLearnReview } from './lib/learnreview.js';
import { omniroute, setOmniRouteKeyFile, omniRouteAccess } from './lib/omniroute.js';
import { appendPlaced, dropProvider, placeModels } from './lib/placement.js';
import { ponytailSkills } from './lib/ponytail.js';
import { providers, ProviderError, setUsageStore } from './lib/providers.js';
import { readProviderUsage } from './lib/providerusage.js';
import { describeSchedule, isDue, nextRun } from './lib/schedule.js';
import { mergeSettings } from './lib/settings.js';
import { assignCommands, findClaudeSkills, searchSkills } from './lib/skills.js';
import { loadPty, parseTerminalMessage, ptyProblem, startShell } from './lib/terminal.js';
import { validateWorkspace } from './lib/tools.js';
import { createUsageStore } from './lib/usage.js';
import { createCurator, createUsageTracker } from './lib/curator.js';
import { acceptWebSocket } from './lib/websocket.js';
import { createJobRunner } from './server/job-runner.js';
import { createAdminRoutes } from './server/routes-admin.js';
import { createChatRoutes } from './server/routes-chats.js';
import { createTeamRunner } from './server/team-runner.js';
import { createToolsAndAgents, planTask } from './server/tools-and-agents.js';
import { createTurnRunner } from './server/turn-runner.js';

export { planTask };

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA_FILE = path.join(ROOT, 'data', 'chats.json');
const SETTINGS_FILE = path.join(ROOT, 'data', 'settings.json');
const PORT = Number(process.env.PORT) || 4517;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const themes = JSON.parse(await readFile(path.join(PUBLIC, 'themes.json'), 'utf8'));
const themeIds = new Set(themes.map((t) => t.id));

// ---------------------------------------------------------------- storage

let chats = [];
try {
  chats = JSON.parse(await readFile(DATA_FILE, 'utf8'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err; // Never overwrite a chat file that failed to load.
}

let saving = Promise.resolve();
function save() {
  saving = saving.then(async () => {
    await mkdir(path.dirname(DATA_FILE), { recursive: true });
    const temp = `${DATA_FILE}.tmp`;
    await writeFile(temp, JSON.stringify(chats, null, 1));
    await rename(temp, DATA_FILE);
  }).catch((err) => console.error('Could not save chats:', err.message));
  return saving;
}

let settings = mergeSettings(
  await readFile(SETTINGS_FILE, 'utf8').then(JSON.parse).catch(() => ({})),
  {},
  themeIds,
);

async function saveSettings() {
  await mkdir(path.dirname(SETTINGS_FILE), { recursive: true });
  const temp = `${SETTINGS_FILE}.tmp`;
  await writeFile(temp, JSON.stringify(settings, null, 1));
  await rename(temp, SETTINGS_FILE);
}

// Small JSON files kept beside the chats.
const dataPath = (name) => path.join(ROOT, 'data', name);
setOmniRouteKeyFile(dataPath('omniroute.json'));
providers.omniroute = omniroute;
providers.codex = codex; // The Codex plan, through the signed-in Codex CLI directly (lib/codex.js).
providers.antigravity = antigravity; // Gemini through the user's Antigravity sign-in in OmniRoute (lib/antigravity.js).

// API providers (DeepSeek and any other OpenAI-style service), each one a provider of its own.
const apiStore = createApiStore(dataPath('api-providers.json'));
await Promise.all([
  setRateLimitFile(dataPath('rate-limits.json')),
  setModelCacheFile(dataPath('models-cache.json')),
  setAntigravityCacheFile(dataPath('antigravity-models-cache.json')),
]);
// The models Canto has already put in the team (data\placed.json), so one the user took out stays out.
let placedSeen = await readFile(dataPath('placed.json'), 'utf8').then(JSON.parse).catch(() => []);
if (!Array.isArray(placedSeen)) placedSeen = [];
// A provider's models, placed in the team and crews by lib/placement.js, when its list is read or it is added.
let placing = Promise.resolve();
const listsFull = new Map(); // provider id -> the lists that had no room for its models (shown on its Settings row).
function placeFromListing(providerId, listed) {
  placing = placing.then(async () => {
    const result = appendPlaced({ team: settings.team, crews: settings.crews }, placeModels(providerId, listed), placedSeen);
    if (result.full.length) listsFull.set(providerId, result.full); else listsFull.delete(providerId);
    if (!result.added) return;
    settings = mergeSettings(settings, { team: result.team, crews: result.crews }, themeIds);
    placedSeen = result.seen;
    await saveSettings();
    await writeFile(dataPath('placed.json'), JSON.stringify(placedSeen));
  }).catch((err) => console.error('Could not place models:', err.message));
  return placing;
}
// A removed provider's models leave every list.
async function forgetProvider(id) {
  const providerId = `${API_PREFIX}${id}`;
  const left = dropProvider({ team: settings.team, crews: settings.crews }, providerId);
  settings = mergeSettings(settings, { team: left.team, crews: left.crews }, themeIds);
  placedSeen = placedSeen.filter((e) => !e.startsWith(`${providerId}:`));
  await saveSettings();
  await writeFile(dataPath('placed.json'), JSON.stringify(placedSeen));
}
// Models resting after a rate limit or an empty balance (lib/cooldowns.js).
const cooldowns = createCooldowns(dataPath('cooldowns.json'));
await cooldowns.ready;
// The usage numbers the page shows, with the resting models.
let providerUsage = { at: 0, list: [] };
async function refreshProviderUsage() {
  try {
    const omni = await omniRouteAccess().catch(() => null);
    const apis = await apiStore.load();
    const deepseek = apis.find((c) => c.id === 'deepseek');
    const keyless = apis.filter((c) => PRESETS[c.preset]?.keyless && !PRESETS[c.preset]?.keyOptional).map((c) => c.name.replace(/\s*\(free\)$/i, ''));
    providerUsage = { at: Date.now(), list: await readProviderUsage({ omniBase: omni?.base, omniKey: omni?.key, deepseek, keyless, rateLimits: getRateLimits(), antigravity: getAntigravityUsage(), codex: getCodexUsage() }) };
  } catch (err) { console.error('Could not read provider usage:', err.message); }
}
refreshProviderUsage();
setInterval(refreshProviderUsage, 5 * 60_000).unref();
// A free source counts as used up when every account it has is (OmniRoute picks among its own).
const usedUp = (provider) => { const mine = providerUsage.list.filter((e) => e.provider === provider); return mine.length > 0 && mine.every((e) => e.exhausted); };
const usageView = () => ({ ...usage.summary(), resting: cooldowns.list(), providers: providerUsage.list, providersAt: providerUsage.at });
const resting = (provider, model) => {
  const e = cooldowns.active(provider, model);
  if (e) return { ...e, label: restLabel(e) };
  return usedUp(provider) ? { why: 'used up', label: 'its quota or balance is used up' } : null;
};
async function registerApiProviders() {
  for (const id of Object.keys(providers)) if (id.startsWith(API_PREFIX)) delete providers[id];
  for (const config of await apiStore.load()) providers[`${API_PREFIX}${config.id}`] = createApiProvider(config, { onModels: placeFromListing });
}
await registerApiProviders().catch((err) => console.error('Could not load API providers:', err.message));
// "Auto": not a model, but a choice of model per message. runTurn swaps in the real one.
providers.auto = {
  id: 'auto',
  name: 'Auto',
  available: async () => ({ available: true, models: ['auto'], defaultModel: 'auto' }),
  async *stream() { throw new ProviderError('Auto must be resolved to a real model first.'); },
};
const providerNames = () => Object.fromEntries(Object.values(providers).map((p) => [p.id, p.name]));
const usage = createUsageStore(dataPath('usage.json'));
await usage.load();
setUsageStore(usage);
// Claude only reports its limits with a reply, so keep a sample every few minutes for the chart.
setInterval(() => usage.sample(), 5 * 60 * 1000).unref();
const loadJson = (name, fallback) => readFile(dataPath(name), 'utf8').then(JSON.parse).catch((err) => {
  if (err.code === 'ENOENT') return fallback;
  throw new Error(`Could not read data/${name}: ${err.message}`); // Never overwrite a file that failed to load.
});
async function saveJson(name, value) {
  await mkdir(dataPath(''), { recursive: true });
  const temp = `${dataPath(name)}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 1));
  await rename(temp, dataPath(name));
}

const attachments = createAttachmentStore(path.join(ROOT, 'data', 'uploads'));

const artifacts = await createArtifactStore(path.join(ROOT, 'data', 'artifacts'));
let projects = await loadJson('projects.json', []);
let tasks = await loadJson('scheduled.json', []);
for (const task of tasks) task.running = false; // A run cut off by a restart is not still going.

// Branches share files with the chat they came from, so a file only goes when the last
// chat using it does.
async function removeOrphanedFiles(messages) {
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.t !== 'file') continue;
      const stillUsed = chats.some((c) => c.messages.some((m) => m.parts.some((p) => p.t === 'file' && p.id === part.id)));
      if (!stillUsed) await attachments.remove(part.id);
    }
  }
}

let learner = await loadJson('learner.json', emptyProfile());

// Plugins are saved prompts that become slash commands.
const STARTER_PLUGINS = [
  { id: randomUUID(), name: 'summarize', description: 'Summarize text in a few bullet points', prompt: 'Summarize this in a few short bullet points:\n\n{{input}}', enabled: true },
  { id: randomUUID(), name: 'explain', description: 'Explain something simply, with an example', prompt: 'Explain this step by step, in simple words, with one concrete example:\n\n{{input}}', enabled: true },
];
let plugins = await loadJson('plugins.json', STARTER_PLUGINS);
const RESERVED_COMMANDS = new Set(['theme', 'workspace', 'model', 'settings', 'new', 'learn', 'learn-skill', 'memory', 'init', 'context', 'undo', 'verify', 'journey']);

// Folders the model may work in from every chat, as Claude Code may in its trusted folders.
// Reads need no approval; edits, commands and secret-looking files still ask.
let allowedFolders = await loadJson('folders.json', []);

// The folders Claude Code has been trusted with, minus its throwaway session folders.
async function claudeCodeFolders() {
  const config = JSON.parse(await readFile(path.join(os.homedir(), '.claude.json'), 'utf8').catch(() => '{}'));
  const settings = JSON.parse(await readFile(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8').catch(() => '{}'));
  const candidates = [
    ...Object.entries(config.projects ?? {}).filter(([, p]) => p?.hasTrustDialogAccepted !== false).map(([dir]) => dir),
    ...(settings.permissions?.additionalDirectories ?? []),
  ];
  const found = [];
  for (const dir of candidates) {
    if (/scratch-workspaces/i.test(dir)) continue;
    try { found.push(await validateWorkspace(path.resolve(dir))); } catch { /* Gone, or not a folder. */ }
  }
  // The home folder first, as it covers most of the others.
  const home = await validateWorkspace(os.homedir()).catch(() => null);
  return [...new Set(found)].sort((a, b) => (b === home) - (a === home));
}

// Claude Code's skills and commands, found where Claude Code keeps them. Only the index is
// kept here. Each group can be switched off; a group missing from skillGroups is on.
let skills = await readFile(dataPath('skills-cache.json'), 'utf8').then(JSON.parse).catch(() => ({ scanned: 0, items: [] }));
if (!Array.isArray(skills?.items)) skills = { scanned: 0, items: [] };
let skillGroups = await loadJson('skill-groups.json', {});
// Skills Canto leaves out, though Claude Code keeps them. json-canvas makes Obsidian .canvas
// files; in a chat, tables and charts are drawn by Canto itself (see public/charts.js).
const HIDDEN_SKILLS = new Set(['json-canvas']);
// Big plugins keep only their core in Canto, so each message carries a short skill list.
// Claude Code still has all of them. obsidian-second-brain has 50; these are the daily loop:
// capture, recall, push back, daily note, weekly review, health, setup.
const PLUGIN_CORE = {
  'obsidian-second-brain': new Set(['obsidian-second-brain', 'obsidian-save', 'obsidian-find', 'obsidian-ingest', 'obsidian-challenge',
    'obsidian-daily', 'obsidian-review', 'obsidian-connect', 'obsidian-health', 'obsidian-init']),
};
async function scanSkills() {
  const found = (await findClaudeSkills({ home: os.homedir(), localAppData: process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), extra: ponytailSkills(ROOT) }))
    .filter((s) => !HIDDEN_SKILLS.has(s.name) && (!PLUGIN_CORE[s.group] || PLUGIN_CORE[s.group].has(s.name)));
  skills = { scanned: Date.now(), items: assignCommands(found, [...RESERVED_COMMANDS, ...plugins.map((p) => p.name)]) };
  await saveJson('skills-cache.json', skills).catch((err) => console.warn('Could not save skills cache:', err.message));
}
// Refresh skills in the background when a disk cache exists; otherwise scan immediately.
const skillsReady = skills.items.length
  ? (void scanSkills().catch((err) => console.error('Could not read Claude Code skills:', err.message)), Promise.resolve())
  : scanSkills().catch((err) => console.error('Could not read Claude Code skills:', err.message));
await skillsReady;
const findSkill = (command) => skills.items.find((s) => s.command === command && skillGroups[s.group] !== false);
function skillSummary() {
  const groups = new Map();
  for (const s of skills.items) groups.set(s.group, (groups.get(s.group) ?? 0) + 1);
  return {
    scanned: skills.scanned,
    groups: [...groups].map(([name, count]) => ({ name, count, enabled: skillGroups[name] !== false })),
    commands: skills.items.filter((s) => skillGroups[s.group] !== false).map((s) => ({ command: s.command, description: s.description.slice(0, 120), group: s.group })),
  };
}

const connectors = new ConnectorManager();
let connectorConfigs = await loadJson('connectors.json', []);
for (const config of connectorConfigs) if (config.enabled) connectors.start(config);
for (const signal of ['exit', 'SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    connectors.stopAll();
    if (signal !== 'exit') process.exit(0);
  });
}

// A short summary only: no command, arguments or environment values leave the server in a list.
// "Show command" asks for one command line at a time (GET /api/connectors/:id/command).
const connectorSummary = () => summarizeConnectors(connectorConfigs, connectors);

const summary = ({ messages, side, ...rest }) => ({ ...rest, busy: !!rest.busy });
const findChat = (id) => chats.find((c) => c.id === id);

// ---------------------------------------------------------------- helpers

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

async function readBytes(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error(`That file is over the ${Math.round(limit / 1024 / 1024)} MB limit.`), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Message is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    throw Object.assign(new Error('Invalid JSON.'), { status: 400 });
  }
}

// A page on another site must not be able to drive this server, spend the user's model
// quota, or approve a tool call.
function isLocalRequest(req) {
  const allowed = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  if (!allowed.includes(req.headers.host)) return false;
  const origin = req.headers.origin;
  return !origin || allowed.some((host) => origin === `http://${host}`);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon' };

async function serveStatic(pathname, res) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).slice(1);
  const file = path.resolve(PUBLIC, relative);
  if (!file.startsWith(PUBLIC + path.sep)) return sendJson(res, 403, { error: 'Forbidden' });
  try {
    const content = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

// ---------------------------------------------------------------- approvals

const pendingApprovals = new Map(); // tool call id -> {chatId, resolve}
const runningTurns = new Map(); // chat id -> AbortController
const MAX_RUNNING = 4;

const enabledSkills = () => skills.items.filter((s) => skillGroups[s.group] !== false);

// How often each learned skill is listed and used (lib/curator.js). Written a few seconds later, never during a turn.
const skillUsage = createUsageTracker({ dir: dataPath('learning') });
await skillUsage.refresh().catch((err) => console.error('Could not read skill usage:', err.message));

function findSkillsText(query) {
  const found = searchSkills(enabledSkills(), query, 8, { isStale: skillUsage.isStale });
  skillUsage.note(found.map((s) => s.learned).filter(Boolean), 'view');
  if (!found.length) return 'No skill matches those words. Try other keywords, or carry on without a skill.';
  return `${found.map((s) => `- ${s.command}: ${s.description || s.name}${s.kind === 'command' ? ' (a command)' : ''}`).join('\n')}\n\nLoad one with use_skill {"skill": "COMMAND"}.`;
}

// The skills started in this chat, by the user with a slash or by the model with use_skill.
// The model may read files from these.
function chatSkills(chat) {
  const commands = new Set(chat.messages.flatMap((m) => (m.role === 'user'
    ? m.parts.map((p) => p.skill).filter(Boolean)
    : m.parts.filter((p) => p.t === 'tool' && p.name === 'use_skill' && p.status === 'ok').map((p) => String(p.args?.skill ?? '').replace(/^\//, '')))));
  return [...commands].map(findSkill).filter(Boolean);
}

const {
  runTool, chatAgents, teamChains, roleCandidates, learnFromRound,
  chatHasJob, teamCandidates, routeTurn, checkDeadModels, getDeadModels,
} = createToolsAndAgents({
  ROOT, dataPath, getSettings: () => settings, pendingApprovals,
  save, providers, providerNames, connectors, cooldowns, resting, usage,
  findSkill, findSkillsText, chatSkills, skillUsage,
  dropDirOf: (...args) => dropDirOf(...args),
  noteSource: (...args) => noteSource(...args),
  outlineMissing: (...args) => outlineMissing(...args),
});

const {
  autoJobs, autoState, forgetAuto, armWait, clearWait,
  applyBlockerAnswer, jobFollowUp, scheduleAuto,
  dropDirOf, noteSource, probeJobSources, startSignin,
  outlineMissing, judgeWithReviewers,
} = createJobRunner({
  ROOT, dataPath, MAX_RUNNING,
  getChats: () => chats, getSettings: () => settings,
  getAllowedFolders: () => allowedFolders, getConnectorConfigs: () => connectorConfigs,
  pendingApprovals, runningTurns,
  save, providers, connectors, roleCandidates, learnFromRound,
  runTurn: (...args) => runTurn(...args),
});

const { modelContext, pickWorkers, runTeam } = createTeamRunner({
  dataPath, getSettings: () => settings, providers, providerNames, connectors,
  cooldowns, resting, save, dropDirOf, noteSource,
});

// Background memory review on free models only (lib/learnreview.js).
const learnReview = createLearnReview({
  dir: dataPath('learning'), getSettings: () => settings, providers, resting, cooldowns, modelContext, save,
});

const { chatMemory, composeSystem, runTurn } = createTurnRunner({
  ROOT, dataPath, themes, themeIds, MAX_RUNNING,
  getSettings: () => settings, getProjects: () => projects,
  getAllowedFolders: () => allowedFolders, getLearner: () => learner,
  getProviderUsage: () => providerUsage,
  runningTurns,
  sendJson, save, saveJson, providers, cooldowns, refreshProviderUsage, resting,
  attachments, artifacts, connectors,
  findSkill, enabledSkills, chatSkills,
  chatAgents, teamChains, roleCandidates, chatHasJob, routeTurn, runTool,
  modelContext, pickWorkers, runTeam,
  autoState, armWait, clearWait, probeJobSources, jobFollowUp, learnReview, skillUsage,
});

// The weekly tidy-up of learned skills (lib/curator.js): after 2 h idle, never with Learning off.
const curator = createCurator({
  dir: dataPath('learning'), claudeHome: path.join(os.homedir(), '.claude'),
  lastActivity: () => (runningTurns.size ? Date.now() : chats.reduce((t, c) => Math.max(t, Number(c.updated) || 0), 0)),
  enabled: () => !!settings.learning,
  onChange: async () => { await scanSkills(); await skillUsage.refresh(); },
});
curator.start();

// ---------------------------------------------------------------- scheduled tasks

const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const taskSummary = () => tasks.map(({ prompt, ...task }) => ({ ...task, prompt, when: describeSchedule(task.schedule) }));

// Runs a task in a new chat, through the same code as a normal turn. The "response" here
// just listens for an error, and gives up on a run that hangs.
async function runTask(task) {
  if (task.running) return;
  task.running = true;
  const chat = {
    id: randomUUID(), title: `${task.name} · ${new Date().toLocaleString()}`.slice(0, 80), pinned: false, updated: Date.now(), messages: [],
    theme: settings.defaultTheme !== 'same' ? settings.defaultTheme : 'ember', provider: task.provider, model: task.model,
    workspace: null, autoEdits: false, scheduled: true, taskId: task.id,
  };
  chats.push(chat);

  let error = null;
  const closers = [];
  const timer = setTimeout(() => { error = 'The run took too long and was stopped.'; closers.forEach((close) => close()); }, RUN_TIMEOUT_MS);
  const quietResponse = {
    writableEnded: false,
    headersSent: false,
    writeHead() {},
    write(text) {
      try {
        const event = JSON.parse(text.replace(/^data: /, ''));
        if (event.type === 'error') error = event.message;
      } catch { /* Not an event. */ }
    },
    end(text) {
      this.writableEnded = true;
      if (text) { try { error = JSON.parse(text).error ?? error; } catch { /* Not an error. */ } }
    },
    on(name, handler) { if (name === 'close') closers.push(handler); },
  };

  await runTurn(null, quietResponse, chat, { text: task.prompt, provider: task.provider, model: task.model }, { unattended: true })
    .catch((err) => { error = err.message; });
  clearTimeout(timer);
  chat.title = `${task.name} · ${new Date().toLocaleString()}`.slice(0, 80); // A normal turn titles it from the prompt.
  await save();

  task.running = false;
  task.lastRun = Date.now();
  task.lastError = error;
  task.unseen = (task.unseen ?? 0) + 1;
  task.runs = [chat.id, ...(task.runs ?? [])].slice(0, 5);
  await saveJson('scheduled.json', tasks);
}

async function tickSchedule() {
  const now = Date.now();
  for (const task of tasks) {
    if (!isDue(task, now)) continue;
    task.next = nextRun(task.schedule, now);
    runTask(task).catch((err) => console.error(`Scheduled task ${task.name} failed:`, err.message));
  }
}

// ---------------------------------------------------------------- routes

const handleAdminRoute = createAdminRoutes({
  sendJson, readJson, readBytes, dataPath, DATA_FILE, themeIds, RESERVED_COMMANDS,
  getChats: () => chats,
  getSettings: () => settings, setSettings: (v) => { settings = v; },
  getProjects: () => projects, setProjects: (v) => { projects = v; },
  getTasks: () => tasks, setTasks: (v) => { tasks = v; },
  getPlugins: () => plugins, setPlugins: (v) => { plugins = v; },
  getAllowedFolders: () => allowedFolders, setAllowedFolders: (v) => { allowedFolders = v; },
  getConnectorConfigs: () => connectorConfigs, setConnectorConfigs: (v) => { connectorConfigs = v; },
  getLearner: () => learner, setLearner: (v) => { learner = v; },
  getSkills: () => skills, getSkillGroups: () => skillGroups, getDeadModels,
  save, saveSettings, saveJson, providers, apiStore, listsFull, registerApiProviders, forgetProvider,
  cooldowns, usage, usageView, attachments, artifacts, connectors, connectorSummary, summary,
  skillSummary, findSkill, scanSkills, claudeCodeFolders, chatAgents, taskSummary, runTask,
  checkDeadModels, modelContext, judgeWithReviewers, startSignin, learnReview, curator, skillUsage,
});

const handleChatRoute = createChatRoutes({
  sendJson, readJson, dataPath, themeIds,
  getChats: () => chats, setChats: (v) => { chats = v; },
  getSettings: () => settings, getProjects: () => projects, getAllowedFolders: () => allowedFolders,
  pendingApprovals, runningTurns, autoJobs,
  save, findChat, summary, removeOrphanedFiles, providers, cooldowns,
  runTurn, autoState, scheduleAuto, forgetAuto, applyBlockerAnswer,
  teamCandidates, composeSystem, enabledSkills, chatAgents, chatMemory,
});

async function route(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
    return serveStatic(pathname, res);
  }

  const segments = pathname.split('/').slice(2);
  if (await handleAdminRoute(req, res, pathname, segments)) return;
  return handleChatRoute(req, res, segments);
}

// A crash mid-reply must not leave a chat locked, or a tool call looking like it still runs.
for (const chat of chats) {
  chat.busy = false;
  for (const message of chat.messages) {
    message.id ??= randomUUID(); // Chats saved before messages had ids.
    for (const part of message.parts) {
      if (part.t === 'team') {
        for (const p of part.parts) if (p.status === 'working' || p.status === 'handed-on') { p.status = 'failed'; p.endedAt ??= Date.now(); }
      }
      if (part.t === 'tool' && (part.status === 'running' || part.status === 'waiting')) {
        part.status = 'cancelled';
        part.result = 'Cancelled: the app restarted during this call, so it may or may not have completed.';
      }
    }
  }
}

const server = http.createServer(async (req, res) => {
  if (!isLocalRequest(req)) return sendJson(res, 403, { error: 'Forbidden' });
  try {
    await route(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    if (!res.headersSent) sendJson(res, err.status ?? 500, { error: err.status ? err.message : 'Server error.' });
    else res.end();
  }
});

// The terminal in the side panel: a WebSocket to a PowerShell on a pseudo-terminal. Only this
// page may open one (same host and origin check as every request), and the shell dies with the socket.
const MAX_TERMINALS = 8;
const shells = new Set();
const refuse = (socket, line) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`);
server.on('upgrade', async (req, socket, head) => {
  socket.on('error', () => {});
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/api/terminal/ws') return refuse(socket, '404 Not Found');
  if (!isLocalRequest(req)) return refuse(socket, '403 Forbidden');
  const chatId = url.searchParams.get('chat');
  const chat = chatId ? findChat(chatId) : null;
  if (chatId && !chat) return refuse(socket, '404 Not Found');
  if (shells.size >= MAX_TERMINALS) return refuse(socket, '429 Too Many Requests');
  const pty = await loadPty();
  if (!pty) { console.error(`Terminal unavailable: ${ptyProblem()}`); return refuse(socket, '503 Service Unavailable'); }
  const folder = await stat(chat?.workspace ?? '').then((s) => (s.isDirectory() ? chat.workspace : null), () => null) ?? os.homedir();
  let shell;
  try {
    shell = startShell(pty, { cwd: folder, cols: url.searchParams.get('cols'), rows: url.searchParams.get('rows') });
  } catch (err) {
    console.error('Could not start the terminal:', err.message);
    return refuse(socket, '500 Internal Server Error');
  }
  const ws = acceptWebSocket(req, socket, head);
  if (!ws) { try { shell.kill(); } catch { /* Already gone. */ } return; }
  shells.add(shell);
  const stop = () => { shells.delete(shell); try { shell.kill(); } catch { /* Already gone. */ } };
  shell.onData((data) => ws.send(data));
  shell.onExit(() => { shells.delete(shell); ws.close(1000); });
  ws.onMessage((text) => {
    const message = parseTerminalMessage(text);
    try {
      if (message.type === 'resize') shell.resize(message.cols, message.rows);
      else shell.write(message.data);
    } catch { /* The shell has just exited. */ }
  });
  ws.onClose(stop);
});
process.on('exit', () => { for (const shell of shells) { try { shell.kill(); } catch { /* Gone. */ } } });

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Canto is running at http://localhost:${PORT}`);
  // Pre-warm slow provider availability (agy CLI, claude CLI) in the background right after bind.
  void providers.antigravity.available().catch((err) => console.warn('Antigravity warm-up failed:', err.message));
  void providers.claude.available().catch((err) => console.warn('Claude warm-up failed:', err.message));
  // A minute after start (OmniRoute and the API hosts are up by then): list entries whose model is gone.
  setTimeout(() => checkDeadModels().catch((err) => console.error('Dead-model check failed:', err.message)), 60_000).unref();
  tickSchedule();
  setInterval(tickSchedule, 20_000).unref();
});
