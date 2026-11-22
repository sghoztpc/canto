import { Wallpaper, drawPip, revealFrom, setWallpaperMotion } from './wallpapers.js';
import { createModelMenu, createSettings, prettyModel, effortLabel, effectiveEffort } from './controls.js';
import { createPlusMenu } from './plus.js';
import { createViews, copyText, timeAgo } from './views.js';
import { markdown } from './markdown.js';
import './diagrams.js'; // Draws mermaid diagrams wherever they appear.
import { usageBubble, usagePanel } from './usage-view.js';
import { contextFill } from './pace.js';
import { countChanges, diffLines, fileChanges, hunks } from './diff.js';
import { startTeamClock, teamCard } from './teamcard.js';
import { renderJob } from './jobcard.js';
import { blockersCard } from './blockerscard.js';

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
    // While a job works, the server starts the rounds itself, so look again now and then.
    if (job && ['working', 'approved', 'reviewing', 'asking'].includes(job.state)) jobWatch = setTimeout(() => followJob(id, job), 4000);
  }).catch((err) => console.warn('Could not refresh job status:', err?.message ?? err));
}

// A round the server started by itself: pick the chat up and follow it like a reply this page did not start.
async function followJob(id, job) {
  if (state.chat?.id !== id) return;
  // A round the server started, or a message it added (the scorecard, the blocker card): pick the chat up.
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

// How strongly the reading column covers the wallpaper, for each "Behind the text" choice.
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
  // A frosted bright theme has pale panels over a dark wallpaper, so its column is white.
  const tint = ui === 'dark' || theme.ink ? theme.glass : [255, 255, 255];
  // Frosting always softens the sprites, and needs enough glass to read as glass.
  // Bright wallpapers need more cover, as their pale bands fight with any text colour.
  const cover = level[ui] + (theme.bright ? level.bright : 0);
  const alpha = shownFrost ? Math.max(cover, .34) : cover;
  body.style.setProperty('--column', `rgba(${tint.join(',')},${alpha})`);
  body.style.setProperty('--column-blur', `${shownFrost ? Math.max(level.blur, 9) : level.blur}px`);
}

// Each wallpaper tints the panels. Frosted is the state a model applies: bright wallpapers
// get pale glass, and sprites blur behind the text.
function showTheme(id, frost = false) {
  const theme = themeById[id] ?? themes[0];
  shownTheme = theme.id;
  wall.setScene(theme.id);
  const body = document.body;
  const ui = frost && theme.bright ? 'light' : theme.ui;
  body.dataset.ui = ui;
  body.dataset.base = theme.ui;
  // "only" stops a browser's forced dark mode recolouring the panels and text, which
  // left light wallpapers behind dark panels. The wallpaper canvas can't be recoloured.
  document.documentElement.style.colorScheme = `only ${ui}`; // Whether the wallpaper itself is dark, whatever the panels do.
  body.classList.toggle('frost', frost);
  // Dark panels and any tinted light panels (a theme with "ink") take the theme's colour.
  // Bright themes frosted over a dark wallpaper use the plain pale glass from the stylesheet.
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
  // Menus and the settings window use a near-solid version of the panel colour.
  const menuTint = ui === 'dark' || theme.ink ? theme.glass : [255, 255, 255];
  body.style.setProperty('--menu-bg', `rgba(${menuTint.join(',')},.95)`);
  applyReadingBackdrop();
  drawMascot();
}

const centerOf = (element) => {
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

// Spreads the new theme out from a point, across the whole window.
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
  refreshThemeCards();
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
  void pip.offsetWidth; // Restart the animation.
  pip.classList.add('hop');
}
setInterval(() => {
  if (currentBusy()) { pipFrame++; drawMascot(); }
}, 220);

// ---------------------------------------------------------------- thread

const thread = $('thread');
const scroller = $('scroller');
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };

function themeCard(id) {
  const theme = themeById[id];
  const canvas = el('canvas');
  const card = el('div', { className: 'theme-card' });
  card.dataset.theme = id;
  const applied = el('button', { type: 'button', className: 'btn solid apply' });
  applied.onclick = () => applyTheme(id, { frost: true, point: centerOf(applied) });
  const preview = el('button', { type: 'button', className: 'btn', textContent: 'Preview' });
  preview.onclick = () => peek(id, centerOf(preview));
  card.append(
    canvas,
    el('div', {}, el('div', { className: 'name', textContent: theme.name }),
      el('div', { className: 'desc', textContent: `Chat theme · ${theme.desc}` }),
      el('div', { className: 'acts' }, applied, preview)),
  );
  queueMicrotask(() => new Wallpaper(canvas, { cell: 4, fps: 14, sceneId: id }));
  updateCard(card);
  return card;
}
function updateCard(card) {
  const on = state.chat?.theme === card.dataset.theme;
  const button = card.querySelector('.apply');
  button.textContent = on ? '✓ Applied' : 'Apply';
  button.setAttribute('aria-pressed', on);
}
function refreshThemeCards() {
  thread.querySelectorAll('.theme-card').forEach(updateCard);
}

let peekTimer = 0;
function peek(id, point) {
  revealTheme(id, false, point);
  document.body.classList.add('peek');
  const end = () => {
    clearTimeout(peekTimer);
    document.body.classList.remove('peek');
    removeEventListener('pointerdown', end);
    removeEventListener('keydown', end);
    if (state.chat) revealTheme(state.chat.theme, !!state.chat.frost, point);
  };
  peekTimer = setTimeout(end, 3500);
  addEventListener('pointerdown', end);
  addEventListener('keydown', end);
}

function modelTag(message) {
  const name = prettyModel(message.model);
  const details = [message.provider === 'claude' ? `Claude ${name}` : name];
  if (message.wire) details[0] = message.wire; // Codex: the variant that ran, such as gpt-6.2-astra-max.
  // A message Auto routed says so, and why, on hover.
  if (message.route) details.unshift(message.route.step ? `Auto ${message.route.step}/7` : `Auto: ${message.route.level}`);
  if (message.effort) details.push(effortLabel(effectiveEffort(message.provider, message.effort)));
  if (message.notice) details.push(message.notice);
  const tag = el('div', { className: 'who', textContent: details.join(' · ') });
  if (message.route) tag.title = `Step ${message.route.step ?? '?'} of 7 (${message.route.cls ?? message.route.level}, ${message.route.effort ?? message.effort} effort), graded by ${message.route.by}: ${message.route.why}`;
  return tag;
}

// ---------------------------------------------------------------- tool cards

const STATE_TEXT = { waiting: 'Needs your approval', running: 'Running…', ok: '', error: 'Failed', denied: 'Denied', cancelled: 'Cancelled' };
const STATE_MARK = { waiting: '?', running: '✻', ok: '✓', error: '!', denied: '×', cancelled: '×' };

const labelled = (label, text, className = '') => [
  el('p', { className: 'detail-label', textContent: label }),
  el('pre', { className, textContent: text }),
];

// What the user is approving: always the full text, built only with textContent.
function toolArgsView(name, args) {
  if (name === 'run_command') return labelled('Command', String(args.command ?? ''));
  if (name === 'delegate') return labelled(`Task given to the ${args.agent} agent`, String(args.task ?? ''));
  if (name === 'write_file') return labelled(`Content of ${args.path}`, String(args.content ?? ''), 'added');
  if (name === 'edit_file') return [...labelled('Replace', String(args.old ?? ''), 'removed'), ...labelled('With', String(args.new ?? ''), 'added')];
  if (name?.startsWith('mcp__')) return labelled('Sends this to the connector', JSON.stringify(args, null, 2));
  return [];
}

function setToolState(card, status) {
  card.dataset.status = status;
  card.querySelector('.state').textContent = STATE_TEXT[status] ?? '';
  card.querySelector('.mark').textContent = STATE_MARK[status] ?? '';
}

function toolCard(part) {
  const card = el('details', { className: 'tool' });
  card.dataset.id = part.id;
  card.append(el('summary', {},
    el('span', { className: 'mark' }),
    el('span', { className: 'label', textContent: part.summary, title: part.summary }),
    el('span', { className: 'state' })));
  const detail = el('div', { className: 'detail' }, ...toolArgsView(part.name, part.args));
  card.append(detail);
  if (part.status !== 'running' && part.status !== 'waiting' && part.result) detail.append(...labelled('Result', part.result));
  if (part.change) detail.append(changeLink(part.change));
  setToolState(card, part.status);
  return card;
}

const changeLink = (change) => el('button', { type: 'button', className: 'btn change-link', textContent: 'Show in Changes', onclick: () => openPanel('changes', change.path) });

// ---------------------------------------------------------------- Changes and Memory panel
// As in Claude Code: what the model changed in this chat, file by file, and the CLAUDE.md files it reads.

state.panel = null; // 'changes', 'memory', 'side', 'terminal' or null.

function panelParts() {
  const parts = (state.chat?.messages ?? []).filter((m) => m.role === 'assistant').flatMap((m) => m.parts.map((p) => ({ ...p, at: m.at })));
  return state.liveParts ? [...parts, ...state.liveParts.map((p) => ({ ...p, at: Date.now() }))] : parts;
}

function openPanel(tab, focusPath) {
  state.panel = tab;
  document.body.classList.add('panel-open');
  $('side-panel').hidden = false;
  renderPanel(focusPath);
}

function closePanel() {
  state.panel = null;
  document.body.classList.remove('panel-open');
  $('side-panel').hidden = true;
  renderPanelButtons();
}

const togglePanel = (tab) => (state.panel === tab ? closePanel() : openPanel(tab));

function renderPanelButtons() {
  const files = fileChanges(panelParts()).length;
  const count = $('changes-button').querySelector('.pane-count');
  count.hidden = !files;
  count.textContent = files;
  for (const [id, tab] of [['changes-button', 'changes'], ['memory-button', 'memory'], ['side-button', 'side'], ['terminal-button', 'terminal']]) $(id).setAttribute('aria-pressed', String(state.panel === tab));
  $('changes-button').title = files ? `Changes: ${files} file${files === 1 ? '' : 's'}` : 'Changes';
  for (const button of $('side-panel').querySelectorAll('[data-tab]')) {
    button.setAttribute('aria-selected', String(button.dataset.tab === state.panel));
    // The title bar's buttons hide while the panel is open, so its tab carries the count.
    if (button.dataset.tab === 'changes') button.textContent = files ? `Changes (${files})` : 'Changes';
  }
}

// Redraws only what changed while a reply streams, and keeps the scroll position.
function refreshPanel() {
  renderPanelButtons();
  // The Memory tab reads files from disk, so it redraws only when opened, not on every token. The
  // Side chat and Terminal do not depend on the reply that is streaming.
  if (!state.panel || state.panel !== 'changes') return;
  const body = $('panel-body');
  const scroll = body.scrollTop;
  renderPanel();
  body.scrollTop = scroll;
}

function renderPanel(focusPath) {
  renderPanelButtons();
  const body = $('panel-body');
  body.classList.toggle('flush', state.panel === 'side' || state.panel === 'terminal');
  if (state.panel === 'terminal') {
    body.replaceChildren(...terminalView());
    afterTerminalShown();
  } else {
    body.replaceChildren(...(state.panel === 'memory' ? memoryView() : state.panel === 'side' ? sideView() : changesView(focusPath)));
  }
}

// ---------------------------------------------------------------- Side chat
// A quick question beside the chat, like Claude Code's /btw. It reads the chat but never changes it,
// has no tools, and its messages are kept apart (chat.side). Answered by the Light class's models.

state.sideDraft = '';
state.sideBusy = null; // The chat id a question is in flight for.

function sideView() {
  const box = el('div', { className: 'side-chat' });
  const chat = state.chat;
  if (!chat) {
    box.append(el('p', { className: 'panel-empty', textContent: 'Open a chat first' }));
    return [box];
  }
  const messages = chat.side ?? [];
  const list = el('div', { className: 'side-list' });
  if (!messages.length && state.sideBusy !== chat.id) {
    list.append(el('p', { className: 'panel-empty', textContent: 'Ask a quick question about this chat. It reads the chat, answers briefly, and never changes it.' }));
  }
  for (const m of messages) {
    const bubble = el('div', { className: `side-msg ${m.role}` }, el('div', { className: 'side-text', textContent: m.text }));
    if (m.role === 'assistant' && m.model) {
      const [, ...rest] = m.model.split(':');
      bubble.append(el('div', { className: 'side-model', textContent: prettyModel(rest.join(':') || m.model), title: m.model }));
    }
    list.append(bubble);
  }
  if (state.sideBusy === chat.id) list.append(el('div', { className: 'side-msg assistant' }, el('div', { className: 'side-text side-wait', textContent: 'Thinking…' })));
  const error = el('p', { className: 'panel-error', hidden: !state.sideError, textContent: state.sideError ?? '' });
  const input = el('textarea', { className: 'side-input', rows: 2, placeholder: 'Ask about this chat', spellcheck: false, value: state.sideDraft, disabled: state.sideBusy === chat.id });
  input.setAttribute('aria-label', 'Side chat message');
  input.addEventListener('input', () => { state.sideDraft = input.value; });
  const send = el('button', { type: 'submit', className: 'btn solid', textContent: 'Send', disabled: state.sideBusy === chat.id });
  const form = el('form', { className: 'side-form' }, input, send);
  form.onsubmit = (e) => { e.preventDefault(); sendSide(input.value); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  const clear = el('button', { type: 'button', className: 'btn', textContent: 'Clear', disabled: !messages.length || state.sideBusy === chat.id, onclick: () => clearSide() });
  box.append(el('div', { className: 'side-top' }, el('span', { className: 'side-hint', textContent: 'Side chat: reads this chat, changes nothing' }), clear), list, error, form);
  queueMicrotask(() => { list.scrollTop = list.scrollHeight; if (!input.disabled && state.sideFocus) input.focus(); state.sideFocus = false; });
  return [box];
}

async function sendSide(raw) {
  const chat = state.chat;
  const text = raw.trim();
  if (!chat || !text || state.sideBusy) return;
  state.sideBusy = chat.id;
  state.sideError = null;
  chat.side = [...(chat.side ?? []), { role: 'user', text, at: Date.now() }]; // Shown at once; the server's list replaces it.
  state.sideDraft = '';
  state.sideFocus = true;
  if (state.panel === 'side') renderPanel();
  try {
    const reply = await api(`chats/${chat.id}/side`, { method: 'POST', body: { text } });
    chat.side = reply.side;
  } catch (err) {
    chat.side = (chat.side ?? []).slice(0, -1); // The question was not kept.
    state.sideDraft = text;
    state.sideError = err.message;
  } finally {
    state.sideBusy = null;
    state.sideFocus = true;
  }
  if (state.panel === 'side' && state.chat === chat) renderPanel();
}

async function clearSide() {
  const chat = state.chat;
  if (!chat) return;
  try {
    await api(`chats/${chat.id}/side`, { method: 'DELETE' });
    chat.side = [];
    state.sideError = null;
  } catch (err) {
    state.sideError = err.message;
  }
  if (state.panel === 'side' && state.chat === chat) renderPanel();
}

function openSideChat() {
  state.sideFocus = true;
  if (state.panel === 'side') renderPanel();
  else openPanel('side');
}

// ---------------------------------------------------------------- Terminal
// A real PowerShell in the panel: xterm.js here, a pseudo-terminal on the server, joined by a
// WebSocket. If it cannot start, one line says so and a button opens Windows Terminal instead.

state.terms = []; // {id, title, term, fit, holder, ws, state: 'connecting'|'open'|'ended'|'failed'}
state.termActive = null;
let termSeq = 0;
const termHost = el('div', { className: 'term-host' });
let xtermReady = null;
// The terminal's colors: all 16 ANSI ones set, dark, each clearly different, with Canto's coral as the cursor.
const TERM_THEME = {
  background: '#0c0c0c', foreground: '#d8d2ce', cursor: '#e8876a', cursorAccent: '#0c0c0c', selectionBackground: 'rgba(232, 135, 106, .35)',
  black: '#1c1c1c', red: '#e05a5a', green: '#6cc070', yellow: '#e0b84e', blue: '#5a9be0', magenta: '#c47ad9', cyan: '#4cc2c2', white: '#d8d2ce',
  brightBlack: '#7a7571', brightRed: '#ff7b7b', brightGreen: '#8ee68f', brightYellow: '#ffd76e', brightBlue: '#7db6ff', brightMagenta: '#e09bf2', brightCyan: '#74e0e0', brightWhite: '#ffffff',
};

// xterm.js and its fit addon are files of this app (public/vendor), loaded the first time a terminal opens.
function loadXterm() {
  xtermReady ??= new Promise((resolve, reject) => {
    document.head.append(el('link', { rel: 'stylesheet', href: 'vendor/xterm-5.5.0.css' }));
    const load = (src) => new Promise((ok, fail) => document.head.append(el('script', { src, onload: ok, onerror: () => fail(new Error(`Could not load ${src}`)) })));
    load('vendor/xterm-5.5.0.js').then(() => load('vendor/xterm-addon-fit-0.10.0.js')).then(resolve, (err) => { xtermReady = null; reject(err); });
  });
  return xtermReady;
}

const activeTerm = () => state.terms.find((t) => t.id === state.termActive) ?? null;

function fitTerm(t) {
  if (!t || t.holder.hidden || !termHost.isConnected || !termHost.clientWidth) return;
  try { t.fit.fit(); } catch { /* Not on screen yet. */ }
}

function terminalView() {
  const bar = el('div', { className: 'term-bar' });
  for (const t of state.terms) {
    bar.append(el('span', { className: `term-tab${t.id === state.termActive ? ' on' : ''}` },
      el('button', { type: 'button', className: 'term-name', textContent: t.title, onclick: () => activateTerm(t.id) }),
      el('button', { type: 'button', className: 'term-x', textContent: '×', title: `Close ${t.title}`, 'aria-label': `Close ${t.title}`, onclick: () => closeTerm(t.id) })));
  }
  bar.append(el('button', { type: 'button', className: 'term-plus', textContent: '+', title: 'New terminal', 'aria-label': 'New terminal', onclick: () => newTerm() }));
  const parts = [bar, termHost];
  if (!state.terms.length) parts.splice(1, 0, el('p', { className: 'panel-empty', textContent: 'No terminal open. Press + to start one.' }));
  return parts;
}

function afterTerminalShown() {
  for (const t of state.terms) t.holder.hidden = t.id !== state.termActive;
  const t = activeTerm();
  if (t) requestAnimationFrame(() => { fitTerm(t); t.term.focus(); });
}

function activateTerm(id) {
  state.termActive = id;
  renderPanel();
}

function closeTerm(id) {
  const at = state.terms.findIndex((t) => t.id === id);
  if (at === -1) return;
  const [t] = state.terms.splice(at, 1);
  t.closing = true;
  try { t.ws?.close(); } catch { /* Already closed. */ }
  t.term.dispose();
  t.holder.remove();
  if (state.termActive === id) state.termActive = (state.terms[at] ?? state.terms[at - 1])?.id ?? null;
  if (state.panel === 'terminal') renderPanel();
}

// The page's own address, so the server's host and origin check passes.
const terminalUrl = (cols, rows) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal/ws?${new URLSearchParams({ ...(state.chat ? { chat: state.chat.id } : {}), cols, rows })}`;

function failTerm(t) {
  if (t.closing || t.state === 'failed') return;
  t.state = 'failed';
  t.holder.append(el('div', { className: 'term-fail' },
    el('p', { textContent: "Couldn't start the terminal" }),
    el('button', { type: 'button', className: 'btn solid', textContent: 'Open Windows Terminal', onclick: openWindowsTerminal })));
}

function connectTerm(t) {
  let opened = false;
  let ws;
  try { ws = new WebSocket(terminalUrl(t.term.cols, t.term.rows)); } catch { failTerm(t); return; }
  t.ws = ws;
  ws.onopen = () => {
    opened = true;
    t.state = 'open';
    ws.send(JSON.stringify({ type: 'resize', cols: t.term.cols, rows: t.term.rows }));
  };
  ws.onmessage = (e) => t.term.write(e.data);
  ws.onclose = () => {
    if (t.closing) return;
    if (!opened) failTerm(t);
    else { t.state = 'ended'; t.term.write('\r\n[The terminal has ended. Close this tab, or press + for a new one.]\r\n'); }
  };
  t.term.onData((data) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data })); });
  t.term.onResize(({ cols, rows }) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows })); });
}

async function newTerm() {
  try {
    await loadXterm();
  } catch (err) {
    showFatal(err);
    return;
  }
  const id = ++termSeq;
  const holder = el('div', { className: 'term-screen' });
  termHost.append(holder);
  const term = new Terminal({ fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, allowProposedApi: false, theme: TERM_THEME });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const t = { id, title: `Terminal ${id}`, term, fit, holder, ws: null, state: 'connecting' };
  state.terms.push(t);
  state.termActive = id;
  if (state.panel !== 'terminal') openPanel('terminal');
  else renderPanel();
  term.open(holder);
  holder.hidden = false;
  fitTerm(t);
  connectTerm(t);
  term.focus();
}

// One resize watcher covers dragging the panel's edge, the window and showing or hiding the panel.
new ResizeObserver(() => fitTerm(activeTerm())).observe(termHost);
addEventListener('resize', () => fitTerm(activeTerm()));

async function openWindowsTerminal() {
  if (!state.chat) { showFatal(new Error('Open a chat first')); return; }
  try {
    const opened = await api(`chats/${state.chat.id}/terminal`, { method: 'POST' });
    if (opened.note) showFatal(new Error(opened.note));
  } catch (err) {
    showFatal(err);
  }
}

// The Terminal button and Ctrl+`: show the panel's Terminal tab, with a first session.
function openTerminal() {
  if (state.panel === 'terminal') return closePanel();
  openPanel('terminal');
  if (!state.terms.length) newTerm();
}

function changesView(focusPath) {
  const files = fileChanges(panelParts());
  if (!files.length) return [el('p', { className: 'panel-empty', textContent: 'No files have been changed in this chat yet. When the model creates or edits a file, the change shows here, line by line.' })];
  const totals = files.map((f) => (f.skipped ? { added: 0, removed: 0 } : countChanges(diffLines(f.before, f.after))));
  const sum = totals.reduce((t, c) => ({ added: t.added + c.added, removed: t.removed + c.removed }), { added: 0, removed: 0 });
  const views = files.map((file, i) => {
    const { added, removed } = totals[i];
    const state_ = file.before === null && file.after !== null ? 'new' : file.after === null && !file.skipped ? 'deleted' : null;
    const card = el('details', { className: 'file-diff', open: focusPath ? file.path === focusPath : files.length <= 3 },
      el('summary', {},
        el('span', { className: 'file-diff-path', textContent: file.path, title: file.path }),
        ...(state_ ? [el('span', { className: 'file-diff-tag', textContent: state_ })] : []),
        ...(file.edits > 1 ? [el('span', { className: 'file-diff-tag', textContent: `${file.edits} edits` })] : []),
        el('span', { className: 'diff-plus', textContent: `+${added}` }),
        el('span', { className: 'diff-minus', textContent: `−${removed}` })));
    if (file.skipped) {
      card.append(el('p', { className: 'panel-empty', textContent: `This file is ${file.skipped}, so its lines are not shown.` }));
    } else {
      const ops = diffLines(file.before, file.after);
      const table = el('div', { className: 'diff' });
      hunks(ops).forEach((hunk, h) => {
        if (h > 0 || hunk[0] !== ops[0]) table.append(el('div', { className: 'diff-gap', textContent: '⋯' }));
        for (const op of hunk) {
          table.append(el('div', { className: `diff-line ${op.type}` },
            el('span', { className: 'diff-no', textContent: op.a ?? '' }),
            el('span', { className: 'diff-no', textContent: op.b ?? '' }),
            el('span', { className: 'diff-sign', textContent: { add: '+', del: '−', same: ' ' }[op.type] }),
            el('span', { className: 'diff-text', textContent: op.text || ' ' })));
        }
      });
      if (!table.children.length) table.append(el('p', { className: 'panel-empty', textContent: 'No difference in the text.' }));
      card.append(table);
    }
    if (file.path === focusPath) queueMicrotask(() => card.scrollIntoView({ block: 'start' }));
    return card;
  });
  return [el('p', { className: 'panel-summary' }, `${files.length} file${files.length === 1 ? '' : 's'} changed `, el('span', { className: 'diff-plus', textContent: `+${sum.added}` }), ' ', el('span', { className: 'diff-minus', textContent: `−${sum.removed}` })), ...views];
}

// The CLAUDE.md files this chat reads, as Claude Code's /memory shows them.
const MEMORY_SCOPES = { user: 'You', project: 'Project', local: 'Local' };

function memoryView() {
  const box = el('div', { className: 'memory' }, el('p', { className: 'panel-empty', textContent: 'Looking for CLAUDE.md files…' }));
  if (state.chat) fillMemory(box, state.chat.id);
  else box.replaceChildren(el('p', { className: 'panel-empty', textContent: 'Start a chat to see the CLAUDE.md files it reads.' }));
  return [box];
}

async function fillMemory(box, chatId) {
  let info;
  try {
    info = await api(`chats/${chatId}/memory`);
  } catch (err) {
    box.replaceChildren(el('p', { className: 'panel-error', textContent: err.message }));
    return;
  }
  if (state.chat?.id !== chatId || state.panel !== 'memory') return;
  const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
  const open = async (file) => {
    try {
      await api(`chats/${chatId}/memory/open`, { method: 'POST', body: { file } });
      if (state.panel === 'memory') renderPanel();
    } catch (err) {
      showFatal(err);
    }
  };
  const button = (label, onclick, className = 'btn') => {
    const b = el('button', { type: 'button', className, textContent: label });
    b.onclick = onclick;
    return b;
  };
  const rows = info.files.map((f) => el('div', { className: 'memory-file' },
    el('div', { className: 'memory-head' },
      el('span', { className: 'file-diff-tag', textContent: f.importedBy ? 'Imported' : MEMORY_SCOPES[f.scope] }),
      el('span', { className: 'memory-size', textContent: `${(f.size / 1024).toFixed(1)} KB${f.truncated ? ', cut off' : ''}` }),
      button('Open', () => open(f.path))),
    el('div', { className: 'memory-path', textContent: f.path, title: f.importedBy ? `Imported by ${f.importedBy}` : f.path })));
  const hasUser = info.files.some((f) => same(f.path, info.user));
  const hasProject = info.project && info.files.some((f) => same(f.path, info.project));
  const actions = el('div', { className: 'memory-actions' });
  if (!hasUser) actions.append(button('Create your CLAUDE.md', () => open(info.user)));
  if (info.project && !hasProject) {
    actions.append(button(`Create one in ${folderName(state.chat.workspace)}`, () => open(info.project)));
    actions.append(button('/init: let the model write it', () => runInit(), 'btn solid'));
  }
  box.replaceChildren(
    el('p', { className: 'panel-note memory-intro', textContent: info.enabled
      ? 'This chat reads these files with every message, as Claude Code does. The ones lower down are nearer its folder and win. Edits apply from the next message.'
      : 'Reading CLAUDE.md files is off, so this chat ignores them. Turn it on in Settings, General.' }),
    ...(rows.length ? rows : [el('p', { className: 'panel-empty', textContent: info.folder ? `No CLAUDE.md files for ${info.folder} or the folders above it.` : 'No CLAUDE.md files. Pick a folder for this chat to read its project files.' })]),
    ...(actions.children.length ? [actions] : []),
    el('p', { className: 'panel-note', textContent: 'Your CLAUDE.md applies in every folder. A project CLAUDE.md is read in its folder and every folder below it, and CLAUDE.local.md is the same but for notes you keep out of git. Write @path in a file to pull in another one.' }),
    contextBox(chatId));
}

// Where this chat's tokens go, as Claude Code's /context shows it. Sizes are estimates from
// the text's length (about 4 characters a token; Vietnamese takes more). The usage lines are
// what Claude reported.
function contextBox(chatId) {
  const box = el('div', { className: 'context-box' }, el('h3', { textContent: 'Context' }), el('p', { className: 'panel-empty', textContent: 'Measuring…' }));
  api(`chats/${chatId}/context`).then((c) => {
    const tokens = (chars) => `~${Math.round(chars / 4).toLocaleString()}`;
    const line = (label, value, note) => el('div', { className: 'context-row' }, el('span', { textContent: label }), el('span', { className: 'context-num', textContent: value }), el('span', { className: 'context-note', textContent: note ?? '' }));
    const rows = [
      line('Instructions and tools', tokens(c.system.core), 'tokens'),
      ...(c.system.connectors ? [line('Connectors', tokens(c.system.connectors), 'tokens')] : []),
      ...(c.system.memory ? [line('CLAUDE.md files', tokens(c.system.memory), 'tokens')] : []),
      ...(c.system.ponytail ? [line('Ponytail rules', tokens(c.system.ponytail), 'tokens')] : []),
      ...(c.system.agents ? [line('Subagent list', tokens(c.system.agents), 'tokens')] : []),
      line('This chat so far', tokens(c.history.sent), c.history.sent < c.history.whole ? `tokens, cut from ${tokens(c.history.whole)}` : 'tokens'),
      line('Sent with the next message', tokens(c.system.total + c.history.sent), 'tokens'),
    ];
    const used = (u, label) => {
      const fresh = u.input + u.cacheWrite;
      const all = fresh + u.cacheRead;
      return el('p', { className: 'panel-note', textContent: `${label}: ${u.calls} model call${u.calls === 1 ? '' : 's'}, ${all.toLocaleString()} tokens in (${all ? Math.round((u.cacheRead / all) * 100) : 0}% read from the cache), ${u.output.toLocaleString()} out.` });
    };
    box.replaceChildren(
      el('h3', { textContent: 'Context' }),
      ...rows,
      ...(c.lastTurn ? [used(c.lastTurn, 'Last reply')] : []),
      ...(c.total && c.total.calls !== c.lastTurn?.calls ? [used(c.total, 'This chat')] : []),
      el('p', { className: 'panel-note', textContent: [
        c.saveTokens ? 'Save tokens is on.' : 'Save tokens is off.',
        c.autoSkills ? `The model can pick from ${c.autoSkills} skills by itself.` : 'Skills start only with a slash command.',
        c.agents?.length ? `Subagents here: ${c.agents.join(', ')}.` : 'No subagents in this chat.',
        'Tokens read from the cache count far less against your limits. Only Claude reports usage.',
      ].join(' ') }));
  }).catch((err) => box.replaceChildren(el('p', { className: 'panel-error', textContent: err.message })));
  return box;
}

const INIT_PROMPT = `Please look through this folder and create a CLAUDE.md file in it for future sessions. Include:
1. The commands for building, running, linting and testing, including how to run a single test.
2. The big-picture structure that needs several files to understand.
3. Anything non-obvious a newcomer would get wrong.

Keep it short and specific to this folder. Don't list every file or repeat generic advice. If a CLAUDE.md already exists, suggest improvements to it instead. Start the file with:

# CLAUDE.md

This file guides Claude Code and Canto when working in this folder.`;

function runInit() {
  if (!state.chat?.workspace) {
    showFatal(new Error('/init writes a CLAUDE.md for this chat\'s folder. Pick a folder with Working in, or /workspace, first.'));
    return;
  }
  send({ text: INIT_PROMPT, display: '/init' });
}

$('changes-button').onclick = () => togglePanel('changes');
$('memory-button').onclick = () => togglePanel('memory');
$('terminal-button').onclick = openTerminal;
$('side-button').onclick = () => (state.panel === 'side' ? closePanel() : openSideChat());
$('panel-close').onclick = closePanel;
for (const button of $('side-panel').querySelectorAll('[data-tab]')) {
  button.onclick = () => {
    if (button.dataset.tab === 'terminal') { openPanel('terminal'); if (!state.terms.length) newTerm(); } else if (button.dataset.tab === 'side') openSideChat();
    else openPanel(button.dataset.tab);
  };
}
addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === '`') { e.preventDefault(); openTerminal(); }
  if (e.ctrlKey && e.key === ';') { e.preventDefault(); openSideChat(); }
});

function askApproval(card, event) {
  setToolState(card, 'waiting');
  card.open = true; // Details are shown before anything is decided.
  const decide = async (decision) => {
    ask.remove();
    setToolState(card, decision === 'deny' ? 'denied' : 'running');
    try {
      await api(`chats/${state.chat.id}/approve`, { method: 'POST', body: { id: event.id, decision } });
    } catch (err) {
      showFatal(err);
    }
    $('input').focus();
  };
  const button = (label, decision, className = 'btn') => {
    const b = el('button', { type: 'button', className, textContent: label });
    b.onclick = () => decide(decision);
    return b;
  };
  const ask = el('div', { className: 'ask' }, button('Allow', 'allow', 'btn solid'), button('Deny', 'deny'));
  if (event.canAutoEdit) ask.append(button('Allow edits for this chat', 'allow_edits'));
  if (event.name === 'read_file') {
    card.querySelector('.detail').append(el('p', { className: 'detail-label', textContent: `${event.args.path} may hold secrets. If you allow this, its contents are sent to the model's provider.` }));
  }
  card.querySelector('.detail').append(ask);
  toBottom();
}

// ---------------------------------------------------------------- message actions

const ACTION_ICONS = {
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1"/>',
  done: '<path d="m3.5 8.5 3 3 6-7"/>',
  retry: '<path d="M3 8a5 5 0 1 0 1.6-3.6M3 2.8v2.6h2.6"/>',
  revert: '<path d="M6 3 2.5 6.5 6 10"/><path d="M2.5 6.5H10a3.5 3.5 0 0 1 0 7H7"/>',
  branch: '<circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="6" r="1.5"/><path d="M4 5v6M12 7.5c0 2.5-3 2.5-8 3.5"/>',
};
const actionIcon = (name) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ACTION_ICONS[name]}</svg>`;

function actionButton(label, icon, onClick) {
  const button = el('button', { type: 'button', title: label });
  button.setAttribute('aria-label', label);
  button.innerHTML = actionIcon(icon);
  button.onclick = () => onClick(button);
  return button;
}

// Only what the user reads: no markers, tool calls or notes.
// A plugin message reads as the command that was typed, so copy and revert give that back.
const messageText = (message) => message.parts.filter((p) => p.t === 'text').map((p) => p.display ?? p.text).join('\n\n').trim();

async function copyMessage(message, button) {
  const copied = await copyText(messageText(message));
  if (copied) button.innerHTML = actionIcon('done');
  button.title = copied ? 'Copied' : 'Could not copy';
  setTimeout(() => { button.innerHTML = actionIcon('copy'); button.title = 'Copy'; }, 1500);
}

async function retryMessage(message) {
  if (currentBusy() || !message.id) return;
  const chat = state.chat;
  const at = chat.messages.findIndex((m) => m.id === message.id);
  const later = chat.messages.slice(at + 1).filter((m) => m.role === 'user').length;
  const usedTools = chat.messages.slice(at).some((m) => m.parts.some((p) => p.t === 'tool' && p.name !== 'read_file' && p.name !== 'list_dir' && p.name !== 'search_files'));
  if (later || usedTools) {
    const warnings = [];
    if (later) warnings.push(later === 1 ? 'This also removes the message you sent after this reply, and its answer.' : `This also removes the ${later} messages you sent after this reply, and their answers.`);
    if (usedTools) warnings.push('File edits and commands already run are not undone.');
    if (!confirm(`Generate this reply again?\n\n${warnings.join('\n')}`)) return;
  }
  try {
    const fresh = await api(`chats/${chat.id}/rewind`, { method: 'POST', body: { messageId: message.id } });
    chat.messages = fresh.messages;
  } catch (err) {
    return showFatal(err);
  }
  renderThread();
  thread.querySelector('.error')?.remove();
  send({ retry: true });
}

// Takes the chat back to just before this message and puts its words back in the composer.
async function revertToMessage(message) {
  if (currentBusy() || !message.id) return;
  const chat = state.chat;
  const after = chat.messages.slice(chat.messages.findIndex((m) => m.id === message.id));
  const others = after.filter((m) => m.role === 'user').length - 1;
  const warnings = [others === 0
    ? 'This removes this message and its answer.'
    : `This removes this message, the ${others === 1 ? 'message' : `${others} messages`} you sent after it, and the answers.`];
  if (message.parts.some((p) => p.t === 'file')) warnings.push('Its attached files are removed too, so you would need to add them again.');
  if (after.some((m) => m.parts.some((p) => p.t === 'tool' && !['read_file', 'list_dir', 'search_files'].includes(p.name)))) warnings.push('File edits and commands already run are not undone.');
  if (!confirm(`Revert to this message?\n\n${warnings.join('\n')}`)) return;
  const text = messageText(message);
  try {
    const fresh = await api(`chats/${chat.id}/revert`, { method: 'POST', body: { messageId: message.id } });
    chat.messages = fresh.messages;
  } catch (err) {
    return showFatal(err);
  }
  renderThread();
  setInput(text);
  input.focus();
}

async function branchFrom(message) {
  if (!message.id) return;
  try {
    const branch = await api(`chats/${state.chat.id}/fork`, { method: 'POST', body: { messageId: message.id } });
    const { messages, ...entry } = branch;
    state.chats.push(entry);
    await openChat(branch.id);
  } catch (err) {
    showFatal(err);
  }
}

function messageActions(message) {
  const row = el('div', { className: 'msg-actions' });
  if (message.role === 'user') row.append(el('span', { className: 'sent-mark', textContent: '✓✓', title: 'Sent' }));
  if (message.at) {
    const time = el('span', { className: 'msg-time', textContent: timeAgo(message.at), title: new Date(message.at).toLocaleString() });
    time.dataset.at = message.at;
    row.append(time);
  }
  if (messageText(message)) row.append(actionButton('Copy', 'copy', (button) => copyMessage(message, button)));
  if (message.role === 'user') row.append(actionButton('Revert to this message', 'revert', () => revertToMessage(message)));
  if (message.role === 'assistant') {
    row.append(actionButton('Retry', 'retry', () => retryMessage(message)), actionButton('Branch into a new chat', 'branch', () => branchFrom(message)));
  }
  return row;
}

setInterval(() => {
  for (const time of thread.querySelectorAll('.msg-time[data-at]')) time.textContent = timeAgo(Number(time.dataset.at));
}, 30_000);

const artifactIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>';

function artifactCard(part) {
  const card = el('button', { type: 'button', className: 'artifact-card', onclick: () => views.openArtifact(part.id) });
  const icon = el('span');
  icon.innerHTML = artifactIcon;
  card.append(icon, el('span', {}, el('span', { className: 'name', textContent: part.title }), el('span', { className: 'desc', textContent: `${part.kind === 'html' ? 'Page' : 'Document'} · Click to open` })));
  return card;
}

const thoughtLabel = (part) => (part.ms ? `Thought for ${Math.max(1, Math.round(part.ms / 1000))} s` : 'Thought');

// What the model shares of its thinking. Open while it is thinking, and folded away after,
// unless the "Keep thinking open" setting says otherwise.
function thoughtCard(part, live = false) {
  const card = el('details', { className: `thought${live ? ' live' : ''}`, open: live || !!state.settings.thinkingOpen });
  const summary = el('summary', {}, el('i', { className: 'thought-mark', textContent: '✻' }), el('span', { className: 'thought-label', textContent: live ? 'Thinking…' : thoughtLabel(part) }));
  // Once someone opens or closes it themselves, it stays how they left it.
  summary.addEventListener('click', () => { card.dataset.touched = 'true'; });
  const body = el('div', { className: 'thought-body' });
  body.innerHTML = markdown(part.text);
  card.append(summary, body);
  return card;
}

function renderAssistant(message) {
  const box = el('div', { className: 'msg assistant' });
  if (message.id) box.dataset.mid = message.id;
  for (const part of message.parts) {
    if (part.t === 'thinking') {
      box.append(thoughtCard(part));
    } else if (part.t === 'text') {
      const text = el('div', { className: 'text' });
      text.innerHTML = markdown(part.text);
      box.append(text);
    } else if (part.t === 'theme' && themeById[part.id]) {
      box.append(themeCard(part.id));
    } else if (part.t === 'tool') {
      const card = toolCard(part);
      box.append(card);
      // A call still waiting for an answer, seen from a page that was not there when it began.
      if (part.status === 'waiting') askApproval(card, { id: part.id, name: part.name, args: part.args });
    } else if (part.t === 'progress') {
      box.append(progressNote(part));
    } else if (part.t === 'team') {
      box.append(teamCard(part));
    } else if (part.t === 'blockers') {
      box.append(blockersCard(part, {
        onSignin: (item) => api('access/signin', { method: 'POST', body: { url: item.url, chatId: state.chat?.id } }),
        onAnswer: (item, answer) => api(`chats/${state.chat.id}/job/blocker`, { method: 'POST', body: { url: item.url, answer } }),
      }));
    } else if (part.t === 'artifact' && part.id) {
      box.append(artifactCard(part));
    }
  }
  box.append(modelTag(message), messageActions(message));
  return box;
}

// A quiet line showing what the tutor just recorded.
function progressNote(part) {
  return el('div', { className: 'progress-note', title: `Mastery ${part.mastery} of 5` },
    el('span', { className: 'dots', textContent: '●'.repeat(part.mastery) + '○'.repeat(5 - part.mastery) }),
    el('span', { textContent: `${part.topic} · ${part.concept}` }));
}

const fileChip = (part) => el('span', { className: 'file-chip', title: part.name }, el('span', { textContent: part.kind === 'pdf' ? '📄' : '📝' }), el('span', { className: 'name', textContent: part.name }));

function renderUser(message) {
  const bubble = el('div');
  for (const part of message.parts) {
    if (part.t === 'file' && part.kind === 'image') bubble.append(el('img', { src: `/api/uploads/${part.id}`, alt: part.name, title: part.name }));
    else if (part.t === 'file') bubble.append(fileChip(part));
    else if (part.t === 'text') bubble.append(el('span', { className: 'user-text', textContent: part.display ?? part.text, title: part.display ? 'Sent with this plugin\'s full prompt' : '' }));
  }
  const node = el('div', { className: message.auto ? 'msg user auto' : 'msg user' }, bubble, messageActions(message));
  if (message.id) node.dataset.mid = message.id;
  return node;
}

// On a new chat: which folder it works in, as a Claude Code session starts in one.
function folderPicker() {
  const current = state.chat?.workspace ?? null;
  const toggle = el('button', { type: 'button', className: 'folder-pick', title: current ?? 'No folder' },
    el('span', { textContent: folderName(current) }), el('span', { className: 'folder-caret', textContent: '▾' }));
  toggle.setAttribute('aria-haspopup', 'listbox');
  toggle.setAttribute('aria-expanded', 'false');
  const options = el('div', { className: 'folder-options', hidden: true });
  options.setAttribute('role', 'listbox');
  const close = () => { options.hidden = true; toggle.setAttribute('aria-expanded', 'false'); };
  const option = (label, hint, onclick, on) => {
    const row = el('button', { type: 'button', className: `folder-option${on ? ' on' : ''}`, title: hint ?? '' },
      el('span', { className: 'folder-option-name', textContent: label }), ...(hint ? [el('span', { className: 'folder-option-path', textContent: hint })] : []));
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', !!on);
    row.onclick = () => { close(); onclick(); };
    return row;
  };
  options.append(
    ...recentFolders().slice(0, 8).map((f) => option(folderName(f), f, () => setWorkspace(f), f === current)),
    option('Other folder…', null, () => chooseFolder()),
    option('No folder', null, () => setWorkspace(null), !current),
  );
  toggle.onclick = () => { options.hidden = !options.hidden; toggle.setAttribute('aria-expanded', String(!options.hidden)); };
  options.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); toggle.focus(); } });
  return el('div', { className: 'folder-start' }, el('span', { className: 'folder-start-label', textContent: 'Working in' }), toggle, options);
}

function renderThread() {
  thread.replaceChildren();
  const chat = state.chat;
  if (!chat?.messages.length) {
    thread.append(el('div', { className: 'empty' }, el('strong', { textContent: 'What are we making?' }), 'Type a message, or / for commands.', folderPicker()));
    return;
  }
  for (const m of chat.messages) {
    thread.append(m.role === 'user' ? renderUser(m) : renderAssistant(m));
  }
  const last = chat.messages.at(-1);
  const unfinished = last.role === 'user' || last.parts.at(-1)?.t === 'tool';
  if (unfinished && !currentBusy()) showError('This turn stopped before the model finished.');
  toBottom();
}

function showError(message) {
  thread.querySelector('.error')?.remove();
  const retry = el('button', { type: 'button', className: 'btn', textContent: 'Retry' });
  retry.onclick = () => send({ retry: true });
  thread.append(el('div', { className: 'error', role: 'alert' }, el('span', { textContent: message }), retry));
  toBottom();
}
function showFatal(err) {
  thread.append(el('div', { className: 'error', role: 'alert' }, el('span', { textContent: err.message })));
  toBottom();
}

// ---------------------------------------------------------------- sending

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

// Is the chat on screen replying, either through a stream this page holds or one it is polling?
function currentBusy() {
  const id = state.chat?.id;
  return !!id && (state.streaming?.chatId === id || state.polling?.chatId === id);
}

// Only the send button and the busy look. Who is replying lives in state.streaming and state.polling.
function setStreaming(active) {
  document.body.classList.toggle('thinking-now', !!active);
  const button = $('send');
  button.classList.toggle('stop', !!active);
  button.title = active ? 'Stop' : 'Send';
  button.setAttribute('aria-label', button.title);
  button.innerHTML = active
    ? '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>'
    : '<svg viewBox="0 0 16 16"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>';
}

// ---------------------------------------------------------------- attachments

function renderAttachments() {
  const area = $('attachments');
  area.hidden = !state.pending.length;
  area.replaceChildren(...state.pending.map((item) => {
    const remove = el('button', { type: 'button', textContent: '×', title: 'Remove' });
    remove.setAttribute('aria-label', `Remove ${item.name}`);
    remove.onclick = () => {
      state.pending = state.pending.filter((p) => p !== item);
      if (item.id) api(`uploads/${item.id}`, { method: 'DELETE' }).catch((err) => console.warn('Could not delete upload:', err?.message ?? err));
      renderAttachments();
      input.focus();
    };
    const chip = el('span', { className: `attach-chip${item.error ? ' failed' : ''}`, title: item.name });
    if (item.kind === 'image' && item.id) chip.append(el('img', { src: `/api/uploads/${item.id}`, alt: '' }));
    chip.append(el('span', { className: 'name', textContent: item.error ?? (item.uploading ? `${item.name} (uploading…)` : item.name) }), remove);
    return chip;
  }));
}

async function addFiles(files) {
  const uploads = [...files].map(async (file) => {
    const item = { name: file.name, uploading: true };
    state.pending.push(item);
    renderAttachments();
    try {
      const res = await fetch(`/api/uploads?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Could not upload ${file.name}.`);
      Object.assign(item, data);
    } catch (err) {
      item.error = err.message;
    }
    item.uploading = false;
    renderAttachments();
  });
  await Promise.all(uploads);
}

async function send({ text, display = null, skill = null, retry = false, files = [], approvePlan = false }) {
  if (currentBusy()) return;
  const { provider, model } = selectedModel();
  if (!provider || !model) return showFatal(new Error('No model is available. Open the model menu beside the message box to see why.'));
  const turnEffort = state.settings.effort;
  let notice = null;
  let wire = null; // Codex: the model variant that ran.
  let routed = null; // Which model Auto picked for this turn, and why.
  if (!state.chat) await newChat();
  const chat = state.chat;

  thread.querySelector('.empty')?.remove();
  for (const bar of thread.querySelectorAll('.plan-actions')) bar.remove(); // A new message moves on from the plan.
  thread.querySelector('.error')?.remove();
  let userMessage = null;
  let userNode = null;
  let turnId = null;
  if (!retry) {
    const userParts = [...files.map(({ id, name, kind, mime }) => ({ t: 'file', id, name, kind, mime })), ...(text ? [{ t: 'text', text, ...(display ? { display } : {}), ...(skill ? { skill } : {}) }] : [])];
    userMessage = { role: 'user', at: Date.now(), parts: userParts };
    chat.messages.push(userMessage);
    userNode = renderUser(userMessage);
    thread.append(userNode);
  }

  const box = el('div', { className: 'msg assistant' });
  const thinking = el('div', { className: 'thinking' }, el('i', { textContent: '✻' }), ' Thinking…');
  box.append(thinking);
  thread.append(box);
  toBottom();

  const abort = new AbortController();
  const stream = { chatId: chat.id, controller: abort, detached: false };
  state.streaming = stream;
  setStreaming(true);

  const parts = [];
  state.liveParts = parts; // So the side panel can show this reply's edits and commands as they happen.
  let textNode = null;
  let textPart = null;
  let shown = 0;
  let typing = false;
  const render = () => {
    if (!textNode) return;
    const stick = nearBottom();
    textNode.innerHTML = markdown(textPart.text.slice(0, shown));
    if (stick) toBottom();
  };
  // Types the reply out, however large the chunks the provider sends.
  const type = () => {
    typing = false;
    if (!textPart || shown >= textPart.text.length) return;
    shown = Math.min(textPart.text.length, shown + Math.max(1, Math.ceil((textPart.text.length - shown) / 40)));
    render();
    typing = true;
    requestAnimationFrame(type);
  };
  // Shows all text received so far at once.
  const paint = () => {
    if (!textPart) return;
    shown = textPart.text.length;
    render();
  };
  // Lets typing finish after the stream ends, without waiting long.
  const finishTyping = async () => {
    const started = performance.now();
    while (textPart && shown < textPart.text.length && performance.now() - started < 1500 && !abort.signal.aborted) {
      // A hidden window may stop producing frames, so never wait on one alone.
      await new Promise((r) => { requestAnimationFrame(r); setTimeout(r, 60); });
    }
    paint();
  };

  let thoughtPart = null;
  let thoughtNode = null;
  const finishThought = (ms) => {
    if (!thoughtNode) return;
    thoughtPart.ms = ms;
    thoughtNode.classList.remove('live');
    thoughtNode.querySelector('.thought-label').textContent = thoughtLabel(thoughtPart);
    if (!state.settings.thinkingOpen && !thoughtNode.dataset.touched) thoughtNode.open = false;
    thoughtNode = null;
  };

  const handle = (event) => {
    if (event.type === 'thinking') {
      paint();
      thinking.remove();
      if (!thoughtNode) {
        thoughtPart = { t: 'thinking', text: '' };
        parts.push(thoughtPart);
        thoughtNode = thoughtCard(thoughtPart, true);
        box.append(thoughtNode);
      }
      thoughtPart.text += event.text;
      const stick = nearBottom();
      thoughtNode.querySelector('.thought-body').innerHTML = markdown(thoughtPart.text);
      if (stick) toBottom();
    } else if (event.type === 'thinking_done') {
      finishThought(event.ms);
    } else if (event.type === 'start') {
      chat.title = event.title;
      const entry = state.chats.find((c) => c.id === chat.id);
      if (entry) { entry.title = event.title; entry.busy = true; }
      refreshChatList();
      turnId = event.turnId;
      if (userMessage && event.userId) {
        userMessage.id = event.userId;
        userNode.dataset.mid = event.userId;
      }
      renderHeader();
      renderSidebar();
    } else if (event.type === 'text') {
      thinking.remove();
      if (parts.at(-1)?.t !== 'text') {
        paint(); // Finish the previous text block before starting a new one.
        textPart = { t: 'text', text: '' };
        shown = 0;
        parts.push(textPart);
        textNode = el('div', { className: 'text' });
        box.append(textNode);
      }
      textPart.text += event.text;
      if (state.settings.typing === false) paint();
      else if (!typing) { typing = true; requestAnimationFrame(type); }
    } else if (event.type === 'theme') {
      paint();
      thinking.remove();
      parts.push({ t: 'theme', id: event.id });
      chat.theme = event.id;
      chat.frost = true;
      const card = themeCard(event.id);
      box.append(card);
      refreshThemeCards();
      toBottom();
      revealTheme(event.id, true, centerOf(card));
      hopPip();
    } else if (event.type === 'picker') {
      paint();
      thinking.remove();
      parts.push({ t: 'picker' });
      openPicker();
    } else if (event.type === 'tool_start') {
      paint();
      thinking.remove();
      const part = { t: 'tool', id: event.id, name: event.name, args: event.args, summary: event.summary, status: 'running', result: '' };
      parts.push(part);
      const card = toolCard(part);
      box.append(card);
      if (event.approval) askApproval(card, event);
      refreshPanel();
      toBottom();
    } else if (event.type === 'tool_running') {
      const card = box.querySelector(`.tool[data-id="${event.id}"]`);
      if (card) { setToolState(card, 'running'); card.open = false; }
    } else if (event.type === 'tool_result') {
      const part = parts.find((p) => p.id === event.id);
      if (part) Object.assign(part, { status: event.status, result: event.result, ...(event.change ? { change: event.change } : {}) });
      if (part?.name === 'job') refreshJob();
      const card = box.querySelector(`.tool[data-id="${event.id}"]`);
      if (card && event.change) card.querySelector('.detail').append(changeLink(event.change));
      refreshPanel();
      if (card) {
        card.querySelector('.ask')?.remove();
        setToolState(card, event.status);
        card.querySelector('.detail').append(...labelled('Result', event.result));
        if (event.status === 'error') card.open = true;
      }
    } else if (event.type === 'step') {
      box.append(thinking); // The model is working on the next step.
      toBottom();
    } else if (event.type === 'artifact') {
      paint();
      thinking.remove();
      const part = { t: 'artifact', id: event.id, title: event.title, kind: event.kind };
      parts.push(part);
      box.append(artifactCard(part));
      toBottom();
    } else if (event.type === 'progress') {
      paint();
      const { type, ...fields } = event;
      const part = { t: 'progress', ...fields };
      parts.push(part);
      box.append(progressNote(part));
      api('state').then((fresh) => { state.learner = fresh.learner; }).catch((err) => console.warn('Could not refresh learner state:', err?.message ?? err));
    } else if (event.type === 'team') {
      // Team mode: the whole team part again, on every change. The card redraws from it.
      paint();
      thinking.remove();
      const at = parts.findIndex((p) => p.t === 'team');
      if (at < 0) {
        parts.push(event.part);
        box.append(teamCard(event.part));
        toBottom();
      } else {
        parts[at] = event.part;
        teamCard(event.part, box.querySelector('.team-card'));
      }
    } else if (event.type === 'notice') {
      notice = event.text;
      refreshJob(); // A big request may have just started a job.
    } else if (event.type === 'retext') {
      // The server turned a tool call written as text into a real call; drop it from view.
      if (textPart) { textPart.text = event.text; shown = Math.min(shown, event.text.length); paint(); }
    } else if (event.type === 'wire') {
      wire = event.model;
    } else if (event.type === 'route') {
      routed = event;
    } else if (event.type === 'mode') {
      // "Allow edits for this chat" on an approval card switches the chat to Accept edits.
      chat.mode = event.value;
      delete chat.autoEdits;
      renderMode();
    } else if (event.type === 'error') {
      throw new Error(event.message);
    }
  };

  let failure = null;
  try {
    const res = await fetch(`/api/chats/${chat.id}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, display, skill, retry, provider, model, attachments: files.map((f) => f.id), ...(approvePlan ? { approvePlan } : {}) }),
      signal: abort.signal,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Request failed (${res.status})`);

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (line.startsWith('data: ')) handle(JSON.parse(line.slice(6)));
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') failure = err.message;
  }

  // The page moved to another chat. The reply goes on in the server; paint nothing here.
  if (stream.detached) { refreshChatList(); return; }
  await finishTyping();
  if (stream.detached) { refreshChatList(); return; }
  state.streaming = null;
  setStreaming(currentBusy());
  thinking.remove();
  finishThought(undefined); // Stopped mid-thought, so no end time arrived.
  // After Stop the stream is gone, so no result will arrive for an unfinished call.
  for (const part of parts) {
    if (part.t !== 'tool' || part.status !== 'running') continue;
    part.status = 'cancelled';
    part.result = 'Cancelled: the user stopped this turn.';
    const card = box.querySelector(`.tool[data-id="${part.id}"]`);
    if (card) {
      card.querySelector('.ask')?.remove();
      setToolState(card, 'cancelled');
    }
  }
  if (parts.length) {
    const message = { id: turnId, at: Date.now(), role: 'assistant', parts, provider: routed?.provider ?? provider, model: routed?.model ?? model, effort: routed?.effort ?? turnEffort, ...(notice ? { notice } : {}), ...(wire ? { wire } : {}), ...(routed ? { route: { step: routed.step, cls: routed.cls, effort: routed.effort, why: routed.why, by: routed.by } } : {}) };
    chat.messages.push(message);
    state.liveParts = null;
    refreshPanel();
    if (turnId) box.dataset.mid = turnId;
    box.append(modelTag(message), messageActions(message));
    if (!failure && state.chat === chat && chatMode() === 'plan' && parts.some((p) => p.t === 'text')) planActions(box);
  } else {
    box.remove();
    state.liveParts = null;
  }
  if (failure) showError(failure);
  else if (!parts.length) showError('Stopped before the reply started.');
  if (nearBottom()) toBottom();
  chat.updated = Date.now();
  const entry = state.chats.find((c) => c.id === chat.id);
  if (entry) { entry.updated = chat.updated; entry.busy = false; }
  renderSidebar();
  refreshChatList();
  refreshJob(); // The job's state may have changed during the reply.
  loadUsage().catch((err) => console.warn('Could not refresh usage:', err?.message ?? err)); // The reply may have reported new limits.
  $('input').focus();
}

// ---------------------------------------------------------------- chats

function renderHeader() {
  $('chat-title').value = state.chat?.title ?? 'New chat';
  document.title = state.chat ? `${state.chat.title} · Canto` : 'Canto';
  renderWorkspace();
  renderStudy();
}

// ---------------------------------------------------------------- study mode

function renderStudy() {
  const project = state.projects.find((p) => p.id === state.chat?.projectId);
  $('project-chip').hidden = !project;
  $('project-chip').textContent = project?.name ?? '';
  const on = !!state.chat?.study;
  $('study-chip').hidden = !on;
  $('input').placeholder = on ? 'What do you want to learn?' : 'Type / for commands';
}

async function setStudy(on) {
  if (!state.chat) return;
  state.chat.study = on;
  renderStudy();
  await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { study: on } }).catch(showFatal);
}

$('study-chip').onclick = () => setStudy(false);

// ---------------------------------------------------------------- workspace

function renderWorkspace() {
  const chip = $('workspace-chip');
  const workspace = state.chat?.workspace;
  const name = workspace?.split(/[\\/]/).filter(Boolean).at(-1);
  const shared = state.folders ?? [];
  chip.classList.toggle('on', !!workspace || shared.length > 0);
  chip.classList.toggle('mine', !!workspace);
  chip.setAttribute('aria-label', workspace ? `Folder: ${name}` : 'Folder');
  chip.title = [
    workspace ? `Folder: ${workspace}` : 'Connect a folder',
    shared.length ? `Also allowed in every chat:\n${shared.join('\n')}` : null,
  ].filter(Boolean).join('\n\n');
  $('workspace-disconnect').hidden = !workspace;
  renderMode();
}

function openWorkspacePanel() {
  closePicker(true);
  closeSlash();
  $('workspace-panel').hidden = false;
  $('workspace-error').hidden = true;
  $('workspace-input').value = state.chat?.workspace ?? '';
  $('workspace-input').focus();
}
// Inside Canto.exe the folder button opens the Windows "Select folder" window, and the window
// answers "folder:<path>" (or "folder:" when cancelled). In a browser tab there is no such
// window, so the path box opens instead.
function chooseFolder() {
  if (!window.chrome?.webview) return openWorkspacePanel();
  window.chrome.webview.postMessage('pick:folder');
}
function closeWorkspacePanel(refocus = true) {
  $('workspace-panel').hidden = true;
  if (refocus) $('input').focus();
}

async function setWorkspace(value) {
  try {
    const updated = await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { workspace: value } });
    state.chat.workspace = updated.workspace;
    const entry = state.chats.find((c) => c.id === state.chat.id);
    if (entry) entry.workspace = updated.workspace;
    renderWorkspace();
    renderSidebar(); // The chat moves to its new folder's group.
    if (!state.chat.messages.length) renderThread();
    closeWorkspacePanel();
  } catch (err) {
    // A folder picked in the Windows window has no path box open yet, so show the error there.
    if ($('workspace-panel').hidden) openWorkspacePanel();
    $('workspace-error').textContent = err.message;
    $('workspace-error').hidden = false;
  }
}

$('workspace-chip').onclick = () => ($('workspace-panel').hidden ? chooseFolder() : closeWorkspacePanel());
$('workspace-form').addEventListener('submit', (e) => {
  e.preventDefault();
  // Windows "Copy as path" wraps the path in quotes.
  const value = $('workspace-input').value.trim().replace(/^"(.*)"$/, '$1');
  if (value) setWorkspace(value);
});
$('workspace-disconnect').onclick = () => setWorkspace(null);
$('workspace-panel').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeWorkspacePanel(); } });
// ---------------------------------------------------------------- permission modes

const MODE_INFO = {
  ask: { label: 'Ask permissions', short: 'Ask', desc: 'Reads and searches run. Edits and commands ask.' },
  acceptEdits: { label: 'Accept edits', short: 'Accept edits', desc: 'Edits run too. Commands still ask.' },
  plan: { label: 'Plan mode', short: 'Plan', desc: 'Read only. The model writes a plan for you to approve.' },
  bypass: { label: 'Bypass permissions', short: 'Bypass', desc: 'Bypass runs everything without asking.' },
};
const MODE_CYCLE = ['ask', 'acceptEdits', 'plan']; // Shift+Tab, as in Claude Code. Bypass is picked on purpose.
const chatMode = () => {
  const mode = state.chat?.mode;
  // Same rule as the server's modeOf(), for chats saved before modes existed.
  return MODE_INFO[mode] ? mode : state.chat?.autoEdits ? 'acceptEdits' : 'ask';
};

const CONTEXT_INFO = {
  dev: { label: 'Dev', desc: 'Build & test code' },
  review: { label: 'Review', desc: 'Find bugs & risks' },
  research: { label: 'Research', desc: 'Explore & compare' },
};
const CONTEXT_CYCLE = [null, 'dev', 'review', 'research'];
const chatContextPreset = () => (CONTEXT_INFO[state.chat?.context] ? state.chat.context : null);

function renderMode() {
  const button = $('mode-button');
  const mode = chatMode();
  const ctx = chatContextPreset();
  button.dataset.mode = mode;
  button.textContent = ctx ? `${MODE_INFO[mode].short} · ${CONTEXT_INFO[ctx].label}` : MODE_INFO[mode].short;
  button.title = `${MODE_INFO[mode].label}: ${MODE_INFO[mode].desc}${ctx ? ` | Context: ${CONTEXT_INFO[ctx].label} (${CONTEXT_INFO[ctx].desc})` : ''}`;
  if (!$('mode-menu').hidden) renderModeMenu();
}

async function setMode(mode) {
  if (!MODE_INFO[mode] || !state.chat || mode === chatMode()) return renderMode();
  if (mode === 'bypass' && !confirm('Turn approvals off for this chat?\n\nThe model will edit files and run commands in your allowed folders without asking, including with any provider. Only do this for work you would let it do unsupervised.')) return;
  const previous = state.chat.mode;
  state.chat.mode = mode;
  delete state.chat.autoEdits;
  renderMode();
  try {
    await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { mode } });
  } catch (err) {
    state.chat.mode = previous;
    renderMode();
    showFatal(err);
  }
}

function renderModeMenu() {
  const menu = $('mode-menu');
  const current = chatMode();
  menu.replaceChildren(...Object.entries(MODE_INFO).map(([mode, info]) => {
    const row = el('button', { type: 'button', className: 'menu-row mode-row' },
      el('span', { className: 'mode-dot', title: '' }),
      el('span', { className: 'mode-text' }, el('span', { className: 'menu-label', textContent: info.label }), el('span', { className: 'mode-desc', textContent: info.desc })),
      el('span', { className: 'menu-check', textContent: mode === current ? '✓' : '' }));
    row.dataset.mode = mode;
    row.setAttribute('role', 'menuitemradio');
    row.setAttribute('aria-checked', mode === current);
    row.onclick = () => { closeModeMenu(); setMode(mode); };
    return row;
  }), contextRow(), teamRow(), el('p', { className: 'menu-note', textContent: 'Shift+Tab switches modes.' }));
}

async function setContext(value) {
  if (!state.chat || value === chatContextPreset()) return;
  const previous = state.chat.context ?? null;
  if (value) state.chat.context = value;
  else delete state.chat.context;
  renderMode();
  try {
    await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { context: value } });
  } catch (err) {
    if (previous) state.chat.context = previous;
    else delete state.chat.context;
    renderMode();
    showFatal(err);
  }
}
function contextRow() {
  const cur = chatContextPreset();
  const next = CONTEXT_CYCLE[(CONTEXT_CYCLE.indexOf(cur) + 1) % CONTEXT_CYCLE.length];
  const label = cur ? `Context: ${CONTEXT_INFO[cur].label}` : 'Context: Off';
  const desc = next ? `Click for ${CONTEXT_INFO[next].label}` : 'Click to clear';
  const row = el('button', { type: 'button', className: 'menu-row team-row', title: 'Focus preset added to the system prompt: Dev, Review, Research, or Off.' },
    el('span', { className: 'menu-label', textContent: label }),
    el('span', { className: 'mode-desc', textContent: desc }));
  row.onclick = () => setContext(next);
  return row;
}

// Team mode, per chat: Auto lets several free models share the parts of a big request. Off keeps one model.
const chatTeam = () => (state.chat?.team === 'off' ? 'off' : 'auto');
async function setTeam(value) {
  if (!state.chat || value === chatTeam()) return;
  const previous = state.chat.team;
  state.chat.team = value;
  renderModeMenu();
  try {
    await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { team: value } });
  } catch (err) {
    state.chat.team = previous;
    renderModeMenu();
    showFatal(err);
  }
}
function teamRow() {
  const row = el('button', { type: 'button', className: 'menu-row team-row', title: 'Auto: when a request has separate parts, several free models work on them at once. Off: one model answers.' },
    el('span', { className: 'menu-label', textContent: `Team: ${chatTeam() === 'off' ? 'Off' : 'Auto'}` }),
    el('span', { className: 'mode-desc', textContent: chatTeam() === 'off' ? 'Click for Auto' : 'Click for Off' }));
  row.onclick = () => setTeam(chatTeam() === 'off' ? 'auto' : 'off');
  return row;
}

function openModeMenu() {
  renderModeMenu();
  $('mode-menu').hidden = false;
  $('mode-button').setAttribute('aria-expanded', 'true');
  $('mode-menu').querySelector('[aria-checked="true"]')?.focus();
}
function closeModeMenu() {
  $('mode-menu').hidden = true;
  $('mode-button').setAttribute('aria-expanded', 'false');
}
startTeamClock();
$('mode-button').onclick = () => ($('mode-menu').hidden ? openModeMenu() : closeModeMenu());
$('mode-menu').addEventListener('keydown', (e) => {
  const rows = [...$('mode-menu').querySelectorAll('.mode-row')];
  const at = rows.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.preventDefault(); closeModeMenu(); $('mode-button').focus(); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); rows[(at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus(); }
});
document.addEventListener('pointerdown', (e) => {
  if (!$('mode-menu').hidden && !$('mode-menu').contains(e.target) && !$('mode-button').contains(e.target)) closeModeMenu();
}, true);

function cycleMode() {
  const at = MODE_CYCLE.indexOf(chatMode());
  setMode(MODE_CYCLE[(at + 1) % MODE_CYCLE.length]);
}

// After a reply in Plan mode: approve the plan to start building, or keep planning.
function planActions(box) {
  const go = (mode) => async () => {
    bar.remove();
    await setMode(mode);
    send({ text: 'The plan is approved. Go ahead and build it.' });
  };
  const delegateIt = async () => {
    bar.remove();
    await setMode('acceptEdits');
    send({ text: 'The plan is approved. A subagent is carrying it out now, word for word. When its report arrives, check its work against the plan step by step, and tell me what was done and anything that was not.', approvePlan: true });
  };
  const bar = el('div', { className: 'plan-actions' },
    el('span', { textContent: 'Approve this plan?' }),
    el('button', { type: 'button', className: 'btn solid', textContent: 'Yes, a subagent builds it', title: 'fast-worker builds it, then the main model checks it', onclick: delegateIt }),
    el('button', { type: 'button', className: 'btn', textContent: 'Yes, accept edits', onclick: go('acceptEdits') }),
    el('button', { type: 'button', className: 'btn', textContent: 'Yes, ask each time', onclick: go('ask') }),
    el('button', { type: 'button', className: 'btn', textContent: 'Keep planning', onclick: () => { bar.remove(); input.focus(); } }));
  box.append(bar);
}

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
  const row = el('div', { className: `chat-row${state.chat?.id === chat.id ? ' active' : ''}` }, open, el('div', { className: 'acts' }, pin, remove));
  return row;
}

// Runs of scheduled tasks live under Scheduled, not in the main list.
const newest = () => state.chats.filter((c) => !c.scheduled).sort((a, b) => b.updated - a.updated);

const folderName = (folder) => folder?.split(/[\\/]/).filter(Boolean).at(-1) ?? 'No folder';

// Folders used most recently first, then the ones allowed in every chat.
function recentFolders() {
  return [...new Set([...newest().map((c) => c.workspace), ...(state.folders ?? [])].filter(Boolean))];
}

// As in Claude Code, chats are grouped by the folder they work in, most recent folder first.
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

// Lets go of the reply on screen without stopping it. The server keeps working on it.
function detachStream() {
  stopPoll();
  if (!state.streaming) return;
  state.streaming.detached = true;
  state.streaming.controller.abort();
  state.streaming = null;
}

// What changes while a reply grows: enough to tell that the thread needs drawing again.
const chatSignature = (chat) => {
  const last = chat.messages.at(-1);
  return `${chat.messages.length}:${last ? JSON.stringify(last).length : 0}:${chat.title}:${chat.busy ? 1 : 0}`;
};

function stopPoll() {
  if (!state.polling) return;
  clearTimeout(state.polling.timer);
  state.polling = null;
}

// Replaces the chat list with the server's, so other chats' working dots are current.
// While any chat shows as working, the list checks again every few seconds, so a chat that
// finished in the background (or a moment after its last event) loses its dot.
let listTimer = null;

async function refreshChatList() {
  clearTimeout(listTimer);
  const count = state.chats.length;
  try {
    const fresh = await api('chats');
    if (state.chats.length === count) { // Else a chat came or went meanwhile; the next refresh catches up.
      state.chats = fresh;
      renderSidebar();
    }
  } catch { /* The list is only a convenience. */ }
  if (state.chats.some((c) => c.busy)) listTimer = setTimeout(refreshChatList, 3000);
}

// Follows a reply this page did not start, or no longer holds the stream of.
function startPoll(chat) {
  stopPoll();
  const poll = { chatId: chat.id, sig: chatSignature(chat), timer: null };
  state.polling = poll;
  const tick = async () => {
    let fresh = null;
    try { fresh = await api(`chats/${poll.chatId}`); } catch { /* Try again on the next tick. */ }
    if (state.polling !== poll) return; // The page moved on.
    refreshChatList();
    if (fresh) {
      const sig = chatSignature(fresh);
      if (!fresh.busy) { state.polling = null; setStreaming(false); } // Before drawing, so a cut-off turn shows its Retry.
      if (sig !== poll.sig) {
        poll.sig = sig;
        const stick = nearBottom();
        const top = scroller.scrollTop;
        Object.assign(state.chat, fresh);
        renderHeader();
        renderThread();
        if (!stick) scroller.scrollTop = top;
        refreshPanel();
      }
      if (!fresh.busy) {
        refreshChatList();
        refreshJob(); // A job's next round may start by itself.
        return;
      }
    }
    poll.timer = setTimeout(tick, 1500);
  };
  poll.timer = setTimeout(tick, 1500);
}

// Stop for the chat on screen: tell the server, and let go of the stream if this page holds it.
function stopCurrentChat() {
  const id = state.chat?.id;
  if (!id) return;
  api(`chats/${id}/stop`, { method: 'POST' }).catch((err) => console.warn('Stop chat notice:', err?.message ?? err)); // Already finished is fine.
  if (state.streaming?.chatId === id) state.streaming.controller.abort();
}

async function openChat(id) {
  detachStream();
  closePicker(false);
  const chat = await api(`chats/${id}`);
  const summaryEntry = state.chats.find((c) => c.id === id);
  if (summaryEntry) Object.assign(summaryEntry, { title: chat.title, theme: chat.theme, busy: !!chat.busy });
  detachStream(); // A second click may have started a send while the chat loaded.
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

// A closed sidebar is only clipped, so "inert" keeps the Tab key out of it too.
function setSidebarClosed(closed) {
  document.body.classList.toggle('side-closed', closed);
  document.body.classList.remove('side-peek');
  clearTimeout(sideTimer);
  $('sidebar').inert = closed;
}

// While the sidebar is closed, hovering its button slides it out over the chat. It goes away
// about 300 ms after the mouse leaves both the button and the sidebar. A click still pins it.
let sideTimer = null;
function setPeek(on) {
  clearTimeout(sideTimer);
  const closed = document.body.classList.contains('side-closed');
  document.body.classList.toggle('side-peek', on && closed);
  $('sidebar').inert = closed && !on;
  // The sliding sidebar covers the open button, so its own button is the one under the mouse:
  // while it slides out, that button pins it open instead of closing it.
  const button = $('close-sidebar');
  button.title = on && closed ? 'Keep sidebar open' : 'Close sidebar';
  button.setAttribute('aria-label', button.title);
}
const hoverOut = (e) => { if (e.pointerType !== 'touch') { clearTimeout(sideTimer); sideTimer = setTimeout(() => setPeek(false), 300); } };
$('open-sidebar').addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') setPeek(true); });
$('open-sidebar').addEventListener('pointerleave', hoverOut);
$('sidebar').addEventListener('pointerenter', () => { if (document.body.classList.contains('side-peek')) clearTimeout(sideTimer); });
$('sidebar').addEventListener('pointerleave', hoverOut);
// The open button sits under the sliding sidebar, so a click where it is (the mouse is still
// there) reaches the sidebar instead. That click pins the sidebar open, as the button would.
$('sidebar').addEventListener('click', (e) => {
  if (!document.body.classList.contains('side-peek') || e.target.closest('button, a, input')) return;
  const r = $('open-sidebar').getBoundingClientRect();
  const pad = 6;
  if (e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad) {
    setSidebarClosed(false);
    setPeek(false);
  }
});

// A new chat starts in the folder of the chat you are in, or the last folder you used,
// unless a folder is given (null for none).
async function newChat(projectId = null, folder) {
  detachStream();
  // A new chat starts on the team's main model, like a new Claude Code session.
  const { provider, model } = teamMain() ?? selectedModel();
  if (teamMain()) state.selection = { provider, model };
  const preferred = state.settings.defaultTheme;
  const theme = preferred && preferred !== 'same' ? preferred : (shownTheme ?? 'ember');
  const workspace = folder !== undefined ? folder : (state.chat ? state.chat.workspace : newest().find((c) => c.workspace)?.workspace) ?? null;
  const chat = await api('chats', { method: 'POST', body: { theme, provider, model, ...(workspace ? { workspace } : {}), ...(typeof projectId === 'string' ? { projectId } : {}) } }).catch(async (err) => {
    // The folder may have gone. Start without one rather than not at all.
    if (!workspace) throw err;
    return api('chats', { method: 'POST', body: { theme, provider, model, ...(typeof projectId === 'string' ? { projectId } : {}) } });
  });
  const { messages, ...entry } = chat;
  state.chats.push(entry);
  await openChat(chat.id);
  $('input').focus();
}

// ---------------------------------------------------------------- picker

const pickerGrid = $('picker-grid');
const swatches = themes.map((theme, index) => {
  const canvas = el('canvas');
  const button = el('button', { type: 'button', className: 'swatch', title: theme.name }, canvas, el('span', { textContent: theme.short ?? theme.name }));
  button.setAttribute('role', 'option');
  if (theme.group && themes[index - 1]?.group !== theme.group) {
    pickerGrid.append(el('div', { className: 'picker-group' }, el('strong', { textContent: theme.group }), 'Four official flavours'));
  }
  button.onclick = () => {
    choose(index);
    $('input').focus(); // Keeps the arrow keys, Enter and Esc working after a click.
  };
  pickerGrid.append(button);
  return { button, canvas, theme, wall: null };
});

const pickerIsOpen = () => $('picker-wrap').classList.contains('open');

function markSwatches() {
  swatches.forEach((s, i) => s.button.setAttribute('aria-selected', i === state.pickerIndex));
}

function choose(index) {
  state.pickerIndex = index;
  markSwatches();
  applyTheme(themes[index].id, { point: centerOf(swatches[index].canvas) });
}

function openPicker() {
  const wrap = $('picker-wrap');
  if (pickerIsOpen()) return;
  wrap.classList.add('open');
  wrap.inert = false;
  $('theme-button').setAttribute('aria-expanded', 'true');
  closeSlash();
  closeWorkspacePanel(false);
  state.pickerRevert = { theme: shownTheme, frost: !!state.chat?.frost };
  state.pickerIndex = Math.max(0, themes.findIndex((t) => t.id === shownTheme));
  markSwatches();
  // Thumbnails start after the panel has a size, and sleep while it is closed.
  for (const s of swatches) {
    s.wall ??= new Wallpaper(s.canvas, { cell: 4, fps: 14, sceneId: s.theme.id });
    s.wall.paused = false;
  }
}

// keep=false restores the wallpaper that was showing before the picker opened.
function closePicker(keep = true) {
  const wrap = $('picker-wrap');
  if (!pickerIsOpen()) return;
  const before = state.pickerRevert;
  const origin = centerOf(swatches[state.pickerIndex].canvas);
  wrap.classList.remove('open');
  wrap.inert = true;
  $('theme-button').setAttribute('aria-expanded', 'false');
  for (const s of swatches) if (s.wall) s.wall.paused = true;
  if (!keep && before && (before.theme !== shownTheme || before.frost !== !!state.chat?.frost)) {
    applyTheme(before.theme, { hop: false, frost: before.frost, point: origin });
  }
  state.pickerRevert = null;
}

// ---------------------------------------------------------------- slash commands

const COMMANDS = [
  { name: '/theme', help: 'Change the wallpaper', run: () => openPicker() },
  { name: '/workspace', help: 'Connect a folder for the model to work in', run: () => openWorkspacePanel() },
  { name: '/model', help: 'Choose a model and effort', run: () => modelMenu.open() },
  { name: '/learn', help: 'Turn on Study mode, with an optional topic', run: () => { setInput('/learn '); input.focus(); } },
  { name: '/learn-skill', help: 'Draft a reusable skill from this chat (saves only after approval)', run: () => { setInput('Draft a reusable skill from what we solved in this chat (name, description, and steps) and ask my approval before saving it.'); input.focus(); } },
  { name: '/settings', help: 'Open settings', run: () => settingsWindow.open() },
  { name: '/new', help: 'Start a new chat', run: () => newChat() },
  { name: '/memory', help: 'See and edit the CLAUDE.md files this chat reads', run: () => openPanel('memory') },
  { name: '/context', help: 'See where this chat\'s tokens go', run: () => openPanel('memory') },
  { name: '/init', help: 'Have the model write a CLAUDE.md for this folder', run: () => runInit() },
];

function closeSlash() { $('slash-menu').hidden = true; }

const pluginCommands = () => [
  ...state.plugins.filter((p) => p.enabled).map((p) => ({ name: `/${p.name}`, help: p.description || 'Plugin' })),
  ...(state.skills?.commands ?? []).map((s) => ({ name: `/${s.command}`, help: s.description || `Skill from ${s.group}`, group: s.group })),
].map((c) => ({ ...c, run: () => { setInput(`${c.name} `); input.focus(); } }));

function slashMatches() {
  const value = $('input').value;
  if (!value.startsWith('/') || value.includes(' ') || value.includes('\n')) return [];
  return [...COMMANDS, ...pluginCommands()].filter((c) => c.name.startsWith(value.toLowerCase()));
}

// "/name text" for a Claude Code skill. The server reads the skill and fills it in.
function matchSkill(value) {
  const match = value.match(/^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/);
  const skill = match && state.skills?.commands.find((s) => s.command === match[1]);
  return skill ? { command: skill.command, input: (match[2] ?? '').trim() } : null;
}

// "/name text" fills in that plugin's saved prompt. Returns null if it isn't a plugin.
function expandPlugin(value) {
  const match = value.match(/^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/);
  const plugin = match && state.plugins.find((p) => p.enabled && p.name === match[1]);
  if (!plugin) return null;
  const typed = (match[2] ?? '').trim();
  if (plugin.prompt.includes('{{input}}')) return plugin.prompt.replaceAll('{{input}}', typed);
  return typed ? `${plugin.prompt}\n\n${typed}` : plugin.prompt;
}

function renderSlash() {
  const menu = $('slash-menu');
  const matches = slashMatches();
  if (!matches.length) return closeSlash();
  state.slashIndex = Math.min(state.slashIndex, matches.length - 1);
  menu.replaceChildren(...matches.map((c, i) => {
    const item = el('li', { title: c.group ? `From Claude Code: ${c.group}` : '' }, el('code', { textContent: c.name }), el('span', { textContent: c.help }));
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', i === state.slashIndex);
    item.onpointerdown = (e) => { e.preventDefault(); runCommand(c); };
    return item;
  }));
  menu.hidden = false;
  // The list scrolls, so keep the highlighted command in view as the arrow keys move it.
  menu.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}

function runCommand(command) {
  setInput('');
  closeSlash();
  command.run();
}

// "/theme koi" applies a wallpaper directly by name.
function themeFromArgument(value) {
  const match = value.match(/^\/theme\s+(.+)$/i);
  if (!match) return null;
  const query = match[1].trim().toLowerCase();
  return themes.find((t) => t.id === query || t.name.toLowerCase().includes(query) || t.aliases.includes(query)) ?? null;
}

// ---------------------------------------------------------------- composer

const input = $('input');

function setInput(value) {
  input.value = value;
  autosize();
}
function autosize() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
}

input.addEventListener('input', () => {
  autosize();
  state.slashIndex = 0;
  renderSlash();
  if (input.value.trim().toLowerCase() === '/theme') { setInput(''); openPicker(); }
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); cycleMode(); return; }
  if (pickerIsOpen()) {
    const typing = input.value.length > 0;
    if (e.key === 'Escape') { e.preventDefault(); closePicker(false); return; }
    if (e.key === 'Enter' && !typing) { e.preventDefault(); closePicker(true); return; }
    if (!typing && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      choose((state.pickerIndex + (e.key === 'ArrowRight' ? 1 : -1) + themes.length) % themes.length);
      return;
    }
  }

  const matches = $('slash-menu').hidden ? [] : slashMatches();
  if (matches.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      state.slashIndex = (state.slashIndex + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      renderSlash();
      return;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); runCommand(matches[state.slashIndex]); return; }
    if (e.key === 'Escape') { e.preventDefault(); closeSlash(); return; }
  }

  if (e.key === 'Enter') {
    const sends = state.settings.sendKey === 'ctrl' ? e.ctrlKey || e.metaKey : !e.shiftKey;
    if (sends) {
      e.preventDefault();
      $('composer').requestSubmit();
    }
  }
});

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (currentBusy()) { stopCurrentChat(); return; }
  const typed = input.value.trim();
  if (state.pending.some((p) => p.uploading)) return; // Finish uploading first.
  const files = state.pending.filter((p) => p.id);
  if (!typed && !files.length) return;
  const directTheme = themeFromArgument(typed);
  if (directTheme) { setInput(''); applyTheme(directTheme.id, { point: centerOf($('composer')) }); return; }

  // "/learn" turns Study mode on; "/learn topic" also starts on that topic.
  const learn = typed.match(/^\/learn(?:\s+([\s\S]+))?$/i);
  if (learn) setStudy(true);
  if (learn && !learn[1]) { setInput(''); closeSlash(); return; }
  const skill = learn ? null : matchSkill(typed);
  let expanded = learn || skill ? null : expandPlugin(typed);
  if (skill) {
    // Read now, so the model gets the skill as it is on disk today.
    try {
      expanded = (await api('skills/expand', { method: 'POST', body: skill })).text;
    } catch (err) {
      return showFatal(err);
    }
  }
  const text = learn ? `Teach me ${learn[1].trim()}.` : (expanded ?? typed);

  closePicker(true);
  setInput('');
  closeSlash();
  state.pending = [];
  renderAttachments();
  send({ text, display: expanded ? typed : null, skill: skill?.command ?? null, files });
});

// A click on the picker closes nothing, and Esc works wherever focus is.
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pickerIsOpen() && document.activeElement !== input) {
    closePicker(false);
    input.focus();
  }
  if (e.key === 'Enter' && pickerIsOpen() && document.activeElement?.classList.contains('swatch')) {
    e.preventDefault();
    closePicker(true);
    input.focus();
  }
});

$('theme-button').onclick = () => {
  if (pickerIsOpen()) closePicker(true);
  else openPicker();
  if (innerWidth <= 800) setSidebarClosed(true); // It covers the picker on a small window.
  input.focus(); // So the arrow keys, Enter and Esc work straight away.
};
// ---------------------------------------------------------------- window buttons

// Inside Canto.exe the page draws the window's title bar, so it shows the window buttons.
// In a browser tab there is no such window, and they stay hidden.
const host = window.chrome?.webview;
if (host) {
  document.body.classList.add('own-frame');
  $('titlebar').querySelector('.win-controls').hidden = false;
  for (const button of document.querySelectorAll('[data-window]')) button.onclick = () => host.postMessage(`window:${button.dataset.window}`);
  host.addEventListener('message', (e) => {
    if (typeof e.data === 'string' && e.data.startsWith('folder:')) {
      const folder = e.data.slice(7);
      if (folder && state.chat) setWorkspace(folder);
      return;
    }
    if (e.data === 'window:maximized' || e.data === 'window:normal') {
      const max = e.data === 'window:maximized';
      document.body.classList.toggle('maximized', max);
      const button = document.querySelector('[data-window="maximize"]');
      button.title = max ? 'Restore' : 'Maximize';
      button.setAttribute('aria-label', button.title);
    }
  });
  host.postMessage('window:state');
}
$('new-chat').onclick = () => newChat();
$('close-sidebar').onclick = () => {
  if (document.body.classList.contains('side-peek')) { setSidebarClosed(false); setPeek(false); return; } // Pin it.
  setSidebarClosed(true);
  $('open-sidebar').focus();
};
$('open-sidebar').onclick = () => { setSidebarClosed(false); $('close-sidebar').focus(); };

$('chat-title').addEventListener('change', async (e) => {
  if (!state.chat || !e.target.value.trim()) return renderHeader();
  state.chat.title = e.target.value.trim();
  const entry = state.chats.find((c) => c.id === state.chat.id);
  if (entry) entry.title = state.chat.title;
  renderHeader();
  renderSidebar();
  await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { title: state.chat.title } }).catch(showFatal);
});
$('chat-title').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

// ---------------------------------------------------------------- resizable panels

// The sidebar and the right panel can be dragged wider or narrower. Sizes are remembered, and a
// double-click on the handle goes back to the default.
const SIDE_RANGE = [180, 480];
const PANEL_RANGE = [280, 900];
const clampTo = ([min, max], value) => Math.min(max, Math.max(min, Math.round(value)));
const remembered = (key) => { try { return Number(localStorage.getItem(key)) || null; } catch { return null; } };
const remember = (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, String(value)); } catch { /* Convenience only. */ } };

function dragHandle(handle, { range, property, key, widthAt }) {
  const apply = (px) => { if (px === null) document.documentElement.style.removeProperty(property); else document.documentElement.style.setProperty(property, `${px}px`); };
  const saved = remembered(key);
  if (saved) apply(clampTo(range, saved));
  let width = null;
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    width = clampTo(range, widthAt(e));
    apply(width);
  });
  const stop = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    document.body.classList.remove('resizing');
    if (width !== null) remember(key, width);
  };
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
  handle.addEventListener('dblclick', () => { width = null; apply(null); remember(key, null); });
}
dragHandle($('side-resize'), { range: SIDE_RANGE, property: '--side-w', key: 'canto.sideWidth', widthAt: (e) => e.clientX - $('sidebar').getBoundingClientRect().left });
dragHandle($('panel-resize'), { range: PANEL_RANGE, property: '--panel-w', key: 'canto.panelWidth', widthAt: (e) => $('main').getBoundingClientRect().right - e.clientX });

// ---------------------------------------------------------------- auto-hide top bar

// With the setting on, the title bar slides away and comes back while the mouse is at the very
// top of the window, over the bar, or while the usage panel or the title box is in use.
let topTimer = null;
const topBarHeld = () => $('titlebar').matches(':hover') || $('titlebar').contains(document.activeElement) || !$('usage-panel').hidden;
function showTopBar(on) {
  if (!state.settings.autoHideTopBar) return;
  clearTimeout(topTimer);
  if (on) document.body.classList.add('top-show');
  else topTimer = setTimeout(() => { if (!topBarHeld()) document.body.classList.remove('top-show'); }, 350);
}
addEventListener('pointermove', (e) => showTopBar(e.clientY <= 12 || !!e.target.closest?.('#titlebar')));
document.documentElement.addEventListener('pointerleave', () => showTopBar(false));
$('titlebar').addEventListener('focusin', () => showTopBar(true));
$('titlebar').addEventListener('focusout', () => showTopBar(false));

// ---------------------------------------------------------------- settings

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

// The samples the server keeps of the Claude windows, for the usage chart.
async function loadUsageHistory() {
  state.usageHistory = (await api('usage/history')).samples;
}

// How full this chat's context is. Claude reports what each call read, so that is used when
// there is one. Otherwise it is an estimate from the text length. The window size is assumed:
// Canto does not know each model's real one.
const CONTEXT_WINDOW = 200_000;
async function chatContext() {
  if (!state.chat) return null;
  const c = await api(`chats/${state.chat.id}/context`);
  const fill = contextFill(c.lastTurn, CONTEXT_WINDOW);
  if (fill) return { ...fill, size: CONTEXT_WINDOW, basis: `From what the last reply read, per model call, against an assumed ${CONTEXT_WINDOW / 1000}k window.` };
  const tokens = Math.round((c.system.total + c.history.sent) / 4);
  return { tokens, percent: Math.min(100, Math.round((100 * tokens) / CONTEXT_WINDOW)), size: CONTEXT_WINDOW, basis: `Estimated from the text length, as this model reports no usage, against an assumed ${CONTEXT_WINDOW / 1000}k window. It is what the next message would send.` };
}

// The bubble on the title bar: two rings, and a panel when the mouse rests on it.
const bubble = $('usage-bubble');
const bubblePanel = $('usage-panel');
let bubbleTimer = null;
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
  state.contextInfo = undefined; // Measuring again, so another chat's figure is not shown.
  drawUsagePanel();
  // Fresh samples and context, drawn again when they arrive.
  Promise.all([loadUsageHistory(), chatContext().then((info) => { state.contextInfo = info; })])
    .then(() => { if (!bubblePanel.hidden) drawUsagePanel(); }).catch((err) => console.warn('Could not update usage panel:', err?.message ?? err));
}
const closeBubbleLater = () => { clearTimeout(bubbleTimer); bubbleTimer = setTimeout(() => setBubblePanel(false), 300); };
const bubbleWrap = bubble.parentElement;
bubbleWrap.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') setBubblePanel(true); });
bubbleWrap.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') closeBubbleLater(); });
// Keyboard focus opens it too, but not the focus that comes back when Settings closes.
bubbleWrap.addEventListener('focusin', () => { if (bubblePanel.hidden && bubble.matches(':focus-visible')) setBubblePanel(true); });
bubbleWrap.addEventListener('focusout', (e) => { if (!bubbleWrap.contains(e.relatedTarget)) closeBubbleLater(); });
bubbleWrap.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !bubblePanel.hidden) { setBubblePanel(false); bubble.focus(); } });
bubble.onclick = () => { setBubblePanel(false); settingsWindow.open('Usage'); };

const USAGE_SHORT = { five_hour: 'Session', seven_day: 'Week' };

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

// Scheduled runs happen on the server, so check now and then for new ones.
setInterval(async () => {
  const fresh = await api('state').catch(() => null);
  if (!fresh) return;
  state.tasks = fresh.tasks;
  state.usage = fresh.usage;
  renderUsageBubble();
  state.providers = fresh.providers; // The cautions on models can change while Canto is open.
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
  e.target.value = ''; // Lets the same file be picked again.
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

// The model list after a provider changes, for the menu and the settings page.
async function refreshProviders() {
  state.providers = (await api('state')).providers;
  state.providerList = await api('providers').catch(() => state.providerList);
  modelMenu.refresh();
}

// The team's main model, when it can run: where new chats start.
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

const initial = await api('state');
state.providers = initial.providers;
state.apiProviders = await api('api-providers').catch(() => ({ providers: [], presets: [] }));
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
// A tiling window manager such as komorebi resizes the window after it opens, so the sidebar
// also closes whenever the window becomes narrow, where it would cover the chat.
matchMedia('(max-width: 800px)').addEventListener('change', (e) => { if (e.matches) setSidebarClosed(true); });
input.focus();

// For automated checks only: lets a test read and set the current wallpaper.
window.__canto = {
  get theme() { return shownTheme; },
  showTheme,
  themes,
  setReadability(value) { state.settings.readability = value; applyReadingBackdrop(); },
};
