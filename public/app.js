import { createChatStream } from './chat-stream.js';
import { createComposer } from './composer.js';
import { createModelMenu, createSettings, prettyModel } from './controls.js';
import './diagrams.js'; // Draws mermaid diagrams wherever they appear.
import { renderJob } from './jobcard.js';
import { markdown } from './markdown.js';
import { contextFill } from './pace.js';
import { createPlusMenu } from './plus.js';
import { createShellControls } from './shell-controls.js';
import { createSidePanel } from './side-panel.js';
import { createThreadView } from './thread-view.js';
import { usageBubble, usagePanel } from './usage-view.js';
import { createViews } from './views.js';
import { Wallpaper, drawPip, revealFrom, setWallpaperMotion } from './wallpapers.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const themes = await (await fetch('themes.json')).json();
const themeById = Object.fromEntries(themes.map((t) => [t.id, t]));

const state = { providers: [], chats: [], chat: null, streaming: null, polling: null, pickerIndex: 0, pickerRevert: null, slashIndex: 0, settings: {}, selection: {}, dataFolder: '', connectors: [], plugins: [], learner: [], pending: [], projects: [], tasks: [] };

const wall = new Wallpaper($('wallpaper'), { fps: 30 });

// The "Approve plan" button: sets the job to approved. The work starts with the next message.
function approveJobPlan(id) {
  api(`chats/${id}/job/approve`, { method: 'POST' }).catch((err) => showError(err.message)).finally(refreshJob);
}

// The job strip above the thread: shown while the open chat has a job checklist.
let jobWatch = null;
function refreshJob() {
  clearTimeout(jobWatch);
  const id = state.chat?.id;
  if (!id) { renderJob($('job-strip'), null); return; }
  api(`chats/${id}/job`).then(({ job }) => {
    if (state.chat?.id !== id) return;
    renderJob($('job-strip'), job, { onApprove: () => approveJobPlan(id) });
    if (job && ['working', 'approved', 'reviewing', 'asking'].includes(job.state)) jobWatch = setTimeout(() => followJob(id, job), 4000);
  }).catch((err) => console.warn('Could not refresh job status:', err?.message ?? err));
}

// A round the server started by itself: pick the chat up and follow it like a reply this page did not start.
async function followJob(id, job) {
  if (state.chat?.id !== id) return;
  if (!currentBusy() && (job?.busy || job?.messages !== state.chat.messages.length)) {
    const fresh = await api(`chats/${id}`).catch(() => null);
    if (fresh && state.chat?.id === id && !currentBusy()) {
      Object.assign(state.chat, fresh);
      renderHeader();
      renderThread();
      if (fresh.busy) { startPoll(state.chat); setStreaming(true); }
    }
  }
  refreshJob();
}

// ---------------------------------------------------------------- api

async function api(path, options = {}) {
  const res = await fetch(`/api/${path}`, {
    ...options,
    headers: { 'content-type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------------------------------------------------------------- theme

let shownTheme = null;
let shownFrost = false;

const READING = {
  clear: { dark: .8, light: .78, bright: .1, blur: 8 },
  balanced: { dark: .72, light: .62, bright: .12, blur: 5 },
  seethrough: { dark: .3, light: .1, bright: 0, blur: 0 },
};

function applyReadingBackdrop() {
  const theme = themeById[shownTheme] ?? themes[0];
  const body = document.body;
  const level = READING[state.settings.readability] ?? READING.clear;
  const ui = body.dataset.ui;
  const tint = ui === 'dark' || theme.ink ? theme.glass : [255, 255, 255];
  const cover = level[ui] + (theme.bright ? level.bright : 0);
  const alpha = shownFrost ? Math.max(cover, .34) : cover;
  body.style.setProperty('--column', `rgba(${tint.join(',')},${alpha})`);
  body.style.setProperty('--column-blur', `${shownFrost ? Math.max(level.blur, 9) : level.blur}px`);
}

function showTheme(id, frost = false) {
  const theme = themeById[id] ?? themes[0];
  shownTheme = theme.id;
  wall.setScene(theme.id);
  const body = document.body;
  const ui = frost && theme.bright ? 'light' : theme.ui;
  body.dataset.ui = ui;
  body.dataset.base = theme.ui;
  document.documentElement.style.colorScheme = `only ${ui}`;
  body.classList.toggle('frost', frost);
  const tints = ui === 'dark'
    ? { '--glass': theme.bright ? .86 : .68, '--glass-strong': theme.bright ? .92 : .86, '--bubble': .9 }
    : theme.ink ? { '--glass': .9, '--glass-strong': .94, '--bubble': .94 } : {};
  shownFrost = frost;
  for (const name of ['--glass', '--glass-strong', '--bubble']) {
    if (tints[name]) body.style.setProperty(name, `rgba(${theme.glass.join(',')},${tints[name]})`);
    else body.style.removeProperty(name);
  }
  if (theme.ink) {
    body.style.setProperty('--ink', theme.ink);
    body.style.setProperty('--muted', theme.muted);
  } else {
    body.style.removeProperty('--ink');
    body.style.removeProperty('--muted');
  }
  document.documentElement.style.setProperty('--accent', theme.accent);
  document.documentElement.style.setProperty('--on-accent', theme.onAccent ?? '#101010');
  const menuTint = ui === 'dark' || theme.ink ? theme.glass : [255, 255, 255];
  body.style.setProperty('--menu-bg', `rgba(${menuTint.join(',')},.95)`);
  applyReadingBackdrop();
  drawMascot();
}

const centerOf = (element) => {
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

function revealTheme(id, frost, point) {
  if (state.settings.reveal === false) return showTheme(id, frost);
  revealFrom(point ?? centerOf($('composer')), $('reveal-ring'), () => showTheme(id, frost));
}

async function applyTheme(id, { hop = true, frost = false, point = null } = {}) {
  revealTheme(id, frost, point);
  if (hop) hopPip();
  if (!state.chat) return;
  state.chat.theme = id;
  state.chat.frost = frost;
  threadView.refreshThemeCards();
  await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { theme: id, frost } }).catch(showFatal);
}

// ---------------------------------------------------------------- mascot

const pip = $('pip');
let pipFrame = 0;

function drawMascot() {
  drawPip(pip, (themeById[shownTheme] ?? themes[0]).accent, pipFrame);
}
function hopPip() {
  pip.classList.remove('hop');
  void pip.offsetWidth;
  pip.classList.add('hop');
}
setInterval(() => {
  if (currentBusy()) { pipFrame++; drawMascot(); }
}, 220);

function showFatal(err) {
  $('thread').append(el('div', { className: 'error', role: 'alert' }, el('span', { textContent: err.message })));
  $('scroller').scrollTop = $('scroller').scrollHeight;
}

async function undoEdits(messageId = null) {
  if (currentBusy() || !state.chat) return;
  const msgs = state.chat.messages ?? [];
  const target = messageId
    ? msgs.find((m) => m.id === messageId && m.role === 'assistant' && !m.undone)
    : [...msgs].reverse().find((m) => m.role === 'assistant' && !m.undone && m.parts.some((p) => p.t === 'tool' && p.change && !p.change.skipped));
  if (!target) { showFatal(new Error('Nothing to undo in this chat.')); return; }
  const paths = [...new Set(target.parts.filter((p) => p.t === 'tool' && p.change && !p.change.skipped).map((p) => p.change.path))];
  if (!paths.length) { showFatal(new Error('Nothing to undo in this turn.')); return; }
  if (!confirm(`Undo file edits from this turn?\n\nFiles affected:\n- ${paths.join('\n- ')}`)) return;
  try {
    const res = await api(`chats/${state.chat.id}/undo`, { method: 'POST', body: messageId ? { messageId } : {} });
    target.undone = true;
    renderThread();
    refreshPanel();
    const parts = [];
    if (res.restored?.length) parts.push(`restored ${res.restored.length}`);
    if (res.deleted?.length) parts.push(`removed ${res.deleted.length}`);
    if (res.skipped?.length) parts.push(`skipped ${res.skipped.length}`);
    if (parts.length) {
      $('thread').append(el('div', { className: 'progress-note', textContent: `Undo complete: ${parts.join(', ')}.` }));
      $('scroller').scrollTop = $('scroller').scrollHeight;
    }
  } catch (err) {
    showFatal(err);
  }
}

// ---------------------------------------------------------------- extracted UI modules

const sidePanel = createSidePanel({
  $, el, state, api, showFatal,
  folderName: (f) => folderName(f),
  send: (...args) => send(...args),
  undoEdits,
});
const { openPanel, refreshPanel, runInit } = sidePanel;

const threadView = createThreadView({
  $, el, state, api, themeById, centerOf,
  applyTheme, revealTheme,
  currentBusy: () => currentBusy(),
  showFatal,
  openPanel,
  openArtifact: (id) => views.openArtifact(id),
  setInput: (v) => setInput(v),
  send: (...args) => send(...args),
  openChat: (id) => openChat(id),
  undoEdits,
  recentFolders: () => recentFolders(),
  folderName: (f) => folderName(f),
  setWorkspace: (v) => setWorkspace(v),
  chooseFolder: () => chooseFolder(),
});
const { renderThread, showError } = threadView;

const shellControls = createShellControls({
  $, el, state, api, showFatal,
  closePicker: (...args) => closePicker(...args),
  closeSlash: () => closeSlash(),
  getInput: () => input,
  renderSidebar: () => renderSidebar(),
  renderThread,
  renderHeader: () => renderHeader(),
  newChat: (...args) => newChat(...args),
});
const {
  renderWorkspace, openWorkspacePanel, chooseFolder, closeWorkspacePanel, setWorkspace,
  chatMode, renderMode, setMode, cycleMode, setVerifyCmd,
  setSidebarClosed, showTopBar,
} = shellControls;

const chatStream = createChatStream({
  $, el, state, api, centerOf,
  selectedModel: () => selectedModel(),
  newChat: (...args) => newChat(...args),
  showFatal, showError,
  threadView, refreshPanel, refreshJob,
  renderHeader: () => renderHeader(),
  renderSidebar: () => renderSidebar(),
  renderMode, chatMode, setMode,
  openPicker: () => openPicker(),
  revealTheme, hopPip,
  loadUsage: () => loadUsage(),
});
const {
  currentBusy, setStreaming, renderAttachments, addFiles,
  detachStream, startPoll, stopCurrentChat, send,
} = chatStream;

const composer = createComposer({
  $, el, state, api, themes, centerOf,
  getShownTheme: () => shownTheme,
  applyTheme,
  closeWorkspacePanel, openWorkspacePanel,
  openModelMenu: () => modelMenu.open(),
  openSettings: (s) => settingsWindow.open(s),
  newChat: (...args) => newChat(...args),
  openPanel, runInit, undoEdits, setVerifyCmd, cycleMode,
  currentBusy, stopCurrentChat,
  setStudy: (on) => setStudy(on),
  renderAttachments, send, showFatal,
  setSidebarClosed,
});
const { input, setInput, openPicker, closePicker, closeSlash } = composer;

// ---------------------------------------------------------------- model selection

const selectedModel = () => state.selection;

function modelIsAvailable(provider, model) {
  const entry = state.providers.find((p) => p.id === provider);
  return !!entry?.available && entry.models.includes(model);
}

async function chooseModel(provider, model) {
  state.selection = { provider, model };
  try { localStorage.setItem('canto.model', `${provider}|${model}`); } catch { /* Convenience only. */ }
  modelMenu.refresh();
  if (!state.chat) return;
  state.chat.provider = provider;
  state.chat.model = model;
  await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { provider, model } }).catch(showFatal);
}

// ---------------------------------------------------------------- chats & study mode

function renderHeader() {
  $('chat-title').value = state.chat?.title ?? 'New chat';
  document.title = state.chat ? `${state.chat.title} · Canto` : 'Canto';
  renderWorkspace();
  renderStudy();
}

function renderStudy() {
  const project = state.projects.find((p) => p.id === state.chat?.projectId);
  $('project-chip').hidden = !project;
  $('project-chip').textContent = project?.name ?? '';
  const on = !!state.chat?.study;
  $('study-chip').hidden = !on;
  input.placeholder = on ? 'What do you want to learn?' : 'Type / for commands';
}

async function setStudy(on) {
  if (!state.chat) return;
  state.chat.study = on;
  renderStudy();
  await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { study: on } }).catch(showFatal);
}

$('study-chip').onclick = () => setStudy(false);

// ---------------------------------------------------------------- sidebar & chat list

function chatRow(chat) {
  const open = el('button', { type: 'button', className: 'open', title: chat.title });
  if (chat.busy) open.append(el('span', { className: 'chat-busy', title: 'Working' }));
  open.append(chat.title);
  open.onclick = () => openChat(chat.id);
  const pin = el('button', { type: 'button', textContent: chat.pinned ? '★' : '☆', title: chat.pinned ? 'Unpin' : 'Pin' });
  pin.setAttribute('aria-label', `${pin.title} ${chat.title}`);
  pin.onclick = async () => {
    chat.pinned = !chat.pinned;
    renderSidebar();
    await api(`chats/${chat.id}`, { method: 'PATCH', body: { pinned: chat.pinned } }).catch(showFatal);
  };
  const remove = el('button', { type: 'button', textContent: '×', title: 'Delete' });
  remove.setAttribute('aria-label', `Delete ${chat.title}`);
  remove.onclick = async () => {
    if (!confirm(`Delete "${chat.title}"? This cannot be undone.`)) return;
    await api(`chats/${chat.id}`, { method: 'DELETE' }).catch(showFatal);
    state.chats = state.chats.filter((c) => c.id !== chat.id);
    if (state.chat?.id === chat.id) {
      state.chat = null;
      if (state.chats.length) await openChat(newest()[0].id);
      else await newChat();
    }
    renderSidebar();
  };
  return el('div', { className: `chat-row${state.chat?.id === chat.id ? ' active' : ''}` }, open, el('div', { className: 'acts' }, pin, remove));
}

const newest = () => state.chats.filter((c) => !c.scheduled).sort((a, b) => b.updated - a.updated);
const folderName = (folder) => folder?.split(/[\\/]/).filter(Boolean).at(-1) ?? 'No folder';

function recentFolders() {
  return [...new Set([...newest().map((c) => c.workspace), ...(state.folders ?? [])].filter(Boolean))];
}

function renderSidebar() {
  const list = $('chat-list');
  list.replaceChildren();
  const sorted = newest();
  const pinned = sorted.filter((c) => c.pinned);
  if (pinned.length) list.append(el('div', { className: 'group-label', textContent: 'Pinned' }), ...pinned.map(chatRow));
  const groups = new Map();
  for (const chat of sorted.filter((c) => !c.pinned)) {
    const key = chat.workspace ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(chat);
  }
  for (const [folder, chats] of groups) {
    const add = el('button', { type: 'button', className: 'folder-new', textContent: '+', title: folder ? `New chat in ${folder}` : 'New chat with no folder' });
    add.setAttribute('aria-label', add.title);
    add.onclick = () => newChat(null, folder || null);
    const head = el('div', { className: 'group-label folder-label', title: folder || 'Chats without a folder' },
      el('span', { className: 'folder-name', textContent: folder ? folderName(folder) : 'No folder' }), add);
    list.append(head, ...chats.map(chatRow));
  }
}

function syncModelSelect() {
  const chat = state.chat;
  if (chat?.provider && chat?.model && modelIsAvailable(chat.provider, chat.model)) {
    state.selection = { provider: chat.provider, model: chat.model };
  }
  modelMenu.refresh();
}

async function openChat(id) {
  detachStream();
  closePicker(false);
  const chat = await api(`chats/${id}`);
  const summaryEntry = state.chats.find((c) => c.id === id);
  if (summaryEntry) Object.assign(summaryEntry, { title: chat.title, theme: chat.theme, busy: !!chat.busy });
  detachStream();
  state.chat = chat;
  if (chat.busy) startPoll(chat);
  setStreaming(currentBusy());
  try { localStorage.setItem('canto.chat', id); } catch { /* Convenience only. */ }
  showTheme(chat.theme, !!chat.frost);
  syncModelSelect();
  renderHeader();
  renderSidebar();
  renderThread();
  state.liveParts = null;
  refreshPanel();
  refreshJob();
  if (innerWidth <= 800) setSidebarClosed(true);
}

async function newChat(projectId = null, folder) {
  detachStream();
  const { provider, model } = teamMain() ?? selectedModel();
  if (teamMain()) state.selection = { provider, model };
  const preferred = state.settings.defaultTheme;
  const theme = preferred && preferred !== 'same' ? preferred : (shownTheme ?? 'ember');
  const workspace = folder !== undefined ? folder : (state.chat ? state.chat.workspace : newest().find((c) => c.workspace)?.workspace) ?? null;
  const chat = await api('chats', { method: 'POST', body: { theme, provider, model, ...(workspace ? { workspace } : {}), ...(typeof projectId === 'string' ? { projectId } : {}) } }).catch(async (err) => {
    if (!workspace) throw err;
    return api('chats', { method: 'POST', body: { theme, provider, model, ...(typeof projectId === 'string' ? { projectId } : {}) } });
  });
  const { messages, ...entry } = chat;
  state.chats.push(entry);
  await openChat(chat.id);
  input.focus();
}

// ---------------------------------------------------------------- settings & usage

function applySettings() {
  const { mascot, motion, textSize, autoHideTopBar } = state.settings;
  $('pip').hidden = !mascot;
  document.body.classList.toggle('autohide-top', !!autoHideTopBar);
  if (!autoHideTopBar) document.body.classList.remove('top-show');
  setWallpaperMotion(motion);
  document.documentElement.style.fontSize = { small: '13px', medium: '14px', large: '15.5px' }[textSize] ?? '14px';
  if (shownTheme) applyReadingBackdrop();
}

async function loadUsage() {
  state.usage = await api('usage');
  renderUsageBubble();
}

async function loadUsageHistory() {
  state.usageHistory = (await api('usage/history')).samples;
}

const CONTEXT_WINDOW = 200_000;
async function chatContext() {
  if (!state.chat) return null;
  const c = await api(`chats/${state.chat.id}/context`);
  const fill = contextFill(c.lastTurn, CONTEXT_WINDOW);
  if (fill) return { ...fill, size: CONTEXT_WINDOW, basis: `From what the last reply read, per model call, against an assumed ${CONTEXT_WINDOW / 1000}k window.` };
  const tokens = Math.round((c.system.total + c.history.sent) / 4);
  return { tokens, percent: Math.min(100, Math.round((100 * tokens) / CONTEXT_WINDOW)), size: CONTEXT_WINDOW, basis: `Estimated from the text length, as this model reports no usage, against an assumed ${CONTEXT_WINDOW / 1000}k window. It is what the next message would send.` };
}

const bubble = $('usage-bubble');
const bubblePanel = $('usage-panel');
let bubbleTimer = null;
const USAGE_SHORT = { five_hour: 'Session', seven_day: 'Week' };

function renderUsageBubble() {
  const windows = state.usage?.claude?.windows ?? [];
  bubble.replaceChildren(usageBubble(windows));
  const lines = windows.filter((w) => USAGE_SHORT[w.id]).map((w) => `${USAGE_SHORT[w.id]}: ${w.percent}%`);
  bubble.title = lines.length ? `${lines.join(' · ')}. Click for details.` : 'Usage';
  bubble.setAttribute('aria-label', bubble.title);
  if (!bubblePanel.hidden) drawUsagePanel();
}
function drawUsagePanel() {
  bubblePanel.replaceChildren(usagePanel({ usage: state.usage, samples: state.usageHistory ?? [], context: state.contextInfo }));
}
function setBubblePanel(open) {
  clearTimeout(bubbleTimer);
  bubblePanel.hidden = !open;
  bubble.setAttribute('aria-expanded', String(open));
  if (!open) { showTopBar(false); return; }
  state.contextInfo = undefined;
  drawUsagePanel();
  Promise.all([loadUsageHistory(), chatContext().then((info) => { state.contextInfo = info; })])
    .then(() => { if (!bubblePanel.hidden) drawUsagePanel(); }).catch((err) => console.warn('Could not update usage panel:', err?.message ?? err));
}
const closeBubbleLater = () => { clearTimeout(bubbleTimer); bubbleTimer = setTimeout(() => setBubblePanel(false), 300); };
const bubbleWrap = bubble.parentElement;
bubbleWrap.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') setBubblePanel(true); });
bubbleWrap.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') closeBubbleLater(); });
bubbleWrap.addEventListener('focusin', () => { if (bubblePanel.hidden && bubble.matches(':focus-visible')) setBubblePanel(true); });
bubbleWrap.addEventListener('focusout', (e) => { if (!bubbleWrap.contains(e.relatedTarget)) closeBubbleLater(); });
bubbleWrap.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !bubblePanel.hidden) { setBubblePanel(false); bubble.focus(); } });
bubble.onclick = () => { setBubblePanel(false); settingsWindow.open('Usage'); };

async function updateSettings(changes) {
  state.settings = await api('settings', { method: 'PATCH', body: changes }).catch((err) => { showFatal(err); return state.settings; });
  applySettings();
  modelMenu.refresh();
  settingsWindow.refresh();
}

const modelMenu = createModelMenu({
  button: $('model-button'),
  menu: $('model-menu'),
  getProviders: () => state.providers,
  getSelection: () => state.selection,
  select: chooseModel,
  getSettings: () => state.settings,
  updateSettings,
  openSettings: (section) => settingsWindow.open(section),
  getUsage: () => state.usage,
  loadUsage,
  onClose: () => input.focus(),
});

const settingsWindow = createSettings({
  dialog: $('settings'),
  getProviders: () => state.providers,
  getSettings: () => state.settings,
  updateSettings,
  getThemes: () => themes,
  getDataFolder: () => state.dataFolder,
  extras: {
    getUsage: () => state.usage,
    loadUsage,
    getUsageHistory: () => state.usageHistory ?? [],
    loadUsageHistory,
    getContext: chatContext,
    async refreshUsage() { state.usage = await api('usage/refresh', { method: 'POST' }); renderUsageBubble(); },
    getConnectors: () => state.connectors,
    async addConnector(values) { state.connectors = await api('connectors', { method: 'POST', body: values }); plusMenu.refresh(); },
    toggleConnector,
    async removeConnector(id) { state.connectors = await api(`connectors/${id}`, { method: 'DELETE' }); plusMenu.refresh(); },
    getPlugins: () => state.plugins,
    getFolders: () => state.folders,
    async addFolder(values) { state.folders = await api('folders', { method: 'POST', body: { path: values.path } }); renderWorkspace(); },
    async removeFolder(folder) { state.folders = await api('folders', { method: 'DELETE', body: { path: folder } }); renderWorkspace(); },
    getOmniRouteKey: () => api('omniroute/key'),
    getApiProviders: () => state.apiProviders,
    getProviderList: () => state.providerList,
    async loadProviderList() { state.providerList = await api('providers'); },
    getConnectorCommand: async (id) => (await api(`connectors/${id}/command`)).command,
    async addApiProvider(values) { state.apiProviders = { ...state.apiProviders, ...(await api('api-providers', { method: 'POST', body: values })) }; await refreshProviders(); },
    async updateApiProvider(id, changes) { state.apiProviders = { ...state.apiProviders, ...(await api(`api-providers/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes })) }; await refreshProviders(); },
    async removeApiProvider(id) { state.apiProviders = { ...state.apiProviders, ...(await api(`api-providers/${encodeURIComponent(id)}`, { method: 'DELETE' })) }; await refreshProviders(); },
    async saveOmniRouteKey(apiKey) {
      const result = await api('omniroute/key', { method: 'POST', body: { apiKey } });
      state.providers = (await api('state')).providers;
      modelMenu.refresh();
      return result;
    },
    async copyClaudeFolders() { state.folders = await api('folders/claude-code', { method: 'POST' }); renderWorkspace(); },
    getSkills: () => state.skills,
    async rescanSkills() { state.skills = await api('skills/scan', { method: 'POST' }); },
    async toggleSkillGroup(group, enabled) { state.skills = await api('skills/groups', { method: 'PATCH', body: { group, enabled } }).catch((err) => { showFatal(err); return state.skills; }); },
    async addPlugin(values) { state.plugins = await api('plugins', { method: 'POST', body: values }); plusMenu.refresh(); },
    togglePlugin,
    async removePlugin(id) { state.plugins = await api(`plugins/${id}`, { method: 'DELETE' }); plusMenu.refresh(); },
    getLearner: () => state.learner,
    async deleteTopic(name) { state.learner = await api(`learner/${encodeURIComponent(name)}`, { method: 'DELETE' }); },
    async resetLearner() { state.learner = await api('learner', { method: 'DELETE' }); },
  },
  async exportChats() {
    const chats = await api('export');
    const link = el('a', {
      href: URL.createObjectURL(new Blob([JSON.stringify(chats, null, 2)], { type: 'application/json' })),
      download: `canto-chats-${new Date().toISOString().slice(0, 10)}.json`,
    });
    link.click();
    URL.revokeObjectURL(link.href);
  },
});

// ---------------------------------------------------------------- sidebar views

function startArtifact() {
  newChat().then(() => {
    setInput('Create an artifact: ');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }).catch(showFatal);
}

const views = createViews({
  dialog: $('view'),
  viewer: $('viewer'),
  api,
  state,
  openChat,
  newChatIn: (projectId) => newChat(projectId),
  startArtifact,
  prettyModel,
  markdown,
  onTasksChanged: renderScheduledBadge,
});

function renderScheduledBadge() {
  const unseen = state.tasks.reduce((sum, task) => sum + (task.unseen ?? 0), 0);
  $('scheduled-badge').hidden = !unseen;
  $('scheduled-badge').textContent = unseen;
  $('scheduled-badge').title = `${unseen} new scheduled run${unseen === 1 ? '' : 's'}`;
  renderSidebar();
}

$('nav-search').onclick = () => views.openSearch();
$('nav-projects').onclick = () => views.openProjects();
$('nav-artifacts').onclick = () => views.openArtifacts();
$('nav-artifact-new').onclick = startArtifact;
$('nav-scheduled').onclick = () => views.openScheduled();
$('project-chip').onclick = () => views.openProject(state.chat?.projectId);
$('view').addEventListener('close', () => { renderHeader(); input.focus(); });
$('viewer').addEventListener('close', () => input.focus());

addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (!$('view').open) views.openSearch();
  }
});

setInterval(async () => {
  const fresh = await api('state').catch(() => null);
  if (!fresh) return;
  state.tasks = fresh.tasks;
  state.usage = fresh.usage;
  if (fresh.skills) state.skills = fresh.skills;
  renderUsageBubble();
  state.providers = fresh.providers;
  for (const chat of fresh.chats) if (!state.chats.some((c) => c.id === chat.id)) state.chats.push(chat);
  renderScheduledBadge();
}, 30_000);

async function toggleConnector(id, enabled) {
  state.connectors = await api(`connectors/${id}`, { method: 'PATCH', body: { enabled } }).catch((err) => { showFatal(err); return state.connectors; });
}
async function togglePlugin(id, enabled) {
  state.plugins = await api(`plugins/${id}`, { method: 'PATCH', body: { enabled } }).catch((err) => { showFatal(err); return state.plugins; });
}

const plusMenu = createPlusMenu({
  button: $('plus-button'),
  menu: $('plus-menu'),
  getConnectors: () => state.connectors,
  getPlugins: () => state.plugins,
  isStudying: () => !!state.chat?.study,
  onClose: () => input.focus(),
  actions: {
    addFiles: () => $('file-input').click(),
    addFolder: () => openWorkspacePanel(),
    toggleConnector,
    togglePlugin,
    toggleStudy: () => setStudy(!state.chat?.study),
    openSettings: (section) => settingsWindow.open(section),
  },
});

$('file-input').addEventListener('change', (e) => {
  addFiles(e.target.files);
  e.target.value = '';
  input.focus();
});
input.addEventListener('paste', (e) => {
  if (e.clipboardData?.files?.length) {
    e.preventDefault();
    addFiles(e.clipboardData.files);
  }
});
addEventListener('dragover', (e) => {
  if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
  e.preventDefault();
  document.body.classList.add('drag-over');
});
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drag-over'); });
addEventListener('drop', (e) => {
  document.body.classList.remove('drag-over');
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  addFiles(e.dataTransfer.files);
});

$('open-settings').onclick = () => settingsWindow.open();
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === ',') {
    e.preventDefault();
    settingsWindow.open();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'u') {
    e.preventDefault();
    $('file-input').click();
  }
});
$('settings').addEventListener('close', () => input.focus());

// ---------------------------------------------------------------- start

async function refreshProviders() {
  state.providers = (await api('state')).providers;
  state.providerList = await api('providers').catch(() => state.providerList);
  modelMenu.refresh();
}

function teamMain() {
  const entry = state.settings.team?.main;
  if (!entry) return null;
  const at = entry.indexOf(':');
  const provider = entry.slice(0, at);
  const model = entry.slice(at + 1);
  return modelIsAvailable(provider, model) ? { provider, model } : null;
}

function initialSelection() {
  const main = teamMain();
  if (main) return main;
  let remembered = null;
  try { remembered = localStorage.getItem('canto.model'); } catch { /* Convenience only. */ }
  if (remembered) {
    const [provider, ...rest] = remembered.split('|');
    const model = rest.join('|');
    if (modelIsAvailable(provider, model)) return { provider, model };
  }
  const fallback = state.providers.find((p) => p.available);
  return fallback ? { provider: fallback.id, model: fallback.defaultModel } : {};
}

const [initial, apiProviders] = await Promise.all([
  api('state'),
  api('api-providers').catch(() => ({ providers: [], presets: [] })),
]);
state.providers = initial.providers;
state.apiProviders = apiProviders;
state.chats = initial.chats;
state.settings = initial.settings;
state.usage = initial.usage;
renderUsageBubble();
state.dataFolder = initial.dataFolder;
state.connectors = initial.connectors;
state.plugins = initial.plugins;
state.skills = initial.skills;
state.folders = initial.folders ?? [];
state.learner = initial.learner;
state.projects = initial.projects;
state.tasks = initial.tasks;
state.selection = initialSelection();
applySettings();
modelMenu.refresh();
showTheme('ember');

let lastChat = null;
try { lastChat = localStorage.getItem('canto.chat'); } catch { /* Convenience only. */ }
if (state.chats.some((c) => c.id === lastChat)) await openChat(lastChat);
else if (newest().length) await openChat(newest()[0].id);
else await newChat();
renderScheduledBadge();

if (innerWidth <= 800) setSidebarClosed(true);
matchMedia('(max-width: 800px)').addEventListener('change', (e) => { if (e.matches) setSidebarClosed(true); });
input.focus();

// For automated checks only: lets a test read and set the current wallpaper.
window.__canto = {
  get theme() { return shownTheme; },
  showTheme,
  themes,
  setReadability(value) { state.settings.readability = value; applyReadingBackdrop(); },
};
