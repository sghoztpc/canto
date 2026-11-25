// Right-hand side panel (Changes diff view, CLAUDE.md Memory & Context, Side Chat, and xterm.js Terminal)
// extracted from public/app.js (Tier 3).
import { prettyModel } from './controls.js';
import { countChanges, diffLines, fileChanges, hunks } from './diff.js';
import { journeyBox } from './journey-view.js';

const INIT_PROMPT = `Please look through this folder and create a CLAUDE.md file in it for future sessions. Include:
1. The commands for building, running, linting and testing, including how to run a single test.
2. The big-picture structure that needs several files to understand.
3. Anything non-obvious a newcomer would get wrong.

Keep it short and specific to this folder. Don't list every file or repeat generic advice. If a CLAUDE.md already exists, suggest improvements to it instead. Start the file with:

# CLAUDE.md

This file guides Claude Code and Canto when working in this folder.`;

const TERM_THEME = {
  background: '#0c0c0c', foreground: '#d8d2ce', cursor: '#e8876a', cursorAccent: '#0c0c0c', selectionBackground: 'rgba(232, 135, 106, .35)',
  black: '#1c1c1c', red: '#e05a5a', green: '#6cc070', yellow: '#e0b84e', blue: '#5a9be0', magenta: '#c47ad9', cyan: '#4cc2c2', white: '#d8d2ce',
  brightBlack: '#7a7571', brightRed: '#ff7b7b', brightGreen: '#8ee68f', brightYellow: '#ffd76e', brightBlue: '#7db6ff', brightMagenta: '#e09bf2', brightCyan: '#74e0e0', brightWhite: '#ffffff',
};

const MEMORY_SCOPES = { user: 'You', project: 'Project', local: 'Local' };

export function createSidePanel({ $, el, state, api, showFatal, folderName, send, undoEdits }) {
  state.panel = null; // 'changes', 'memory', 'side', 'terminal' or null.
  state.sideDraft = '';
  state.sideBusy = null;
  state.terms = []; // {id, title, term, fit, holder, ws, state: 'connecting'|'open'|'ended'|'failed'}
  state.termActive = null;

  let termSeq = 0;
  const termHost = el('div', { className: 'term-host' });
  let xtermReady = null;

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
    for (const [id, tab] of [['changes-button', 'changes'], ['memory-button', 'memory'], ['side-button', 'side'], ['terminal-button', 'terminal']]) {
      $(id).setAttribute('aria-pressed', String(state.panel === tab));
    }
    $('changes-button').title = files ? `Changes: ${files} file${files === 1 ? '' : 's'}` : 'Changes';
    for (const button of $('side-panel').querySelectorAll('[data-tab]')) {
      button.setAttribute('aria-selected', String(button.dataset.tab === state.panel));
      if (button.dataset.tab === 'changes') button.textContent = files ? `Changes (${files})` : 'Changes';
    }
  }

  function refreshPanel() {
    renderPanelButtons();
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
    const sendBtn = el('button', { type: 'submit', className: 'btn solid', textContent: 'Send', disabled: state.sideBusy === chat.id });
    const form = el('form', { className: 'side-form' }, input, sendBtn);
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
    chat.side = [...(chat.side ?? []), { role: 'user', text, at: Date.now() }];
    state.sideDraft = '';
    state.sideFocus = true;
    if (state.panel === 'side') renderPanel();
    try {
      const reply = await api(`chats/${chat.id}/side`, { method: 'POST', body: { text } });
      chat.side = reply.side;
    } catch (err) {
      chat.side = (chat.side ?? []).slice(0, -1);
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

  function openTerminal() {
    if (state.panel === 'terminal') return closePanel();
    openPanel('terminal');
    if (!state.terms.length) newTerm();
  }

  // ---------------------------------------------------------------- Changes view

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
    const canUndo = (state.chat?.messages ?? []).some((m) => m.role === 'assistant' && !m.undone && m.parts.some((p) => p.t === 'tool' && p.change && !p.change.skipped));
    const undoBtn = canUndo && undoEdits
      ? [el('button', { type: 'button', className: 'btn', textContent: 'Undo last turn', style: 'margin-left:auto;padding:2px 8px;font-size:11px', onclick: () => undoEdits() })]
      : [];
    return [el('p', { className: 'panel-summary', style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' }, `${files.length} file${files.length === 1 ? '' : 's'} changed `, el('span', { className: 'diff-plus', textContent: `+${sum.added}` }), ' ', el('span', { className: 'diff-minus', textContent: `−${sum.removed}` }), ...undoBtn), ...views];
  }

  // ---------------------------------------------------------------- Memory & Context view

  function memoryView() {
    const box = el('div', { className: 'memory' }, el('p', { className: 'panel-empty', textContent: 'Looking for CLAUDE.md files…' }));
    if (state.chat) fillMemory(box, state.chat.id);
    else box.replaceChildren(el('p', { className: 'panel-empty', textContent: 'Start a chat to see the CLAUDE.md files it reads.' }));
    return [box, journeyBox({ el, api })];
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
        el('span', { className: 'file-diff-tag', textContent: f.importedBy ? 'Imported' : f.rule ? `${MEMORY_SCOPES[f.scope]} rule` : MEMORY_SCOPES[f.scope] }),
        ...(f.skippedByPath ? [el('span', { className: 'file-diff-tag', textContent: 'skipped (path)', title: `Applies only to: ${(f.paths ?? []).join(', ')}` })] : []),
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

  function contextBox(chatId) {
    const box = el('div', { className: 'context-box' }, el('h3', { textContent: 'Context' }), el('p', { className: 'panel-empty', textContent: 'Measuring…' }));
    api(`chats/${chatId}/context`).then((c) => {
      const tokens = (chars) => `~${Math.round(chars / 4).toLocaleString()}`;
      const line = (label, value, note) => el('div', { className: 'context-row' }, el('span', { textContent: label }), el('span', { className: 'context-num', textContent: value }), el('span', { className: 'context-note', textContent: note ?? '' }));
      const rows = [
        line('Instructions and tools', tokens(c.system.core), 'tokens'),
        ...(c.system.connectors ? [line('Connectors', tokens(c.system.connectors), 'tokens')] : []),
        ...(c.system.memory ? [line('CLAUDE.md files', tokens(c.system.memory), 'tokens')] : []),
        ...(c.system.repoMap ? [line('Repo map', tokens(c.system.repoMap), 'tokens')] : []),
        ...(c.system.ponytail ? [line('Ponytail rules', tokens(c.system.ponytail), 'tokens')] : []),
        ...(c.system.agents ? [line('Subagent list', tokens(c.system.agents), 'tokens')] : []),
        line('This chat so far', tokens(c.history.sent), c.history.sent < c.history.whole ? `tokens, cut from ${tokens(c.history.whole)}` : 'tokens'),
        line('Sent with the next message', tokens(c.system.total + c.history.sent), 'tokens'),
      ];
      const mapPreview = c.repoMapText
        ? [el('details', { className: 'file-diff' },
          el('summary', {}, el('span', { className: 'file-diff-path', textContent: 'Workspace map preview' })),
          el('pre', { className: 'panel-note', style: 'white-space:pre-wrap;font-size:11px;padding:6px 8px;margin:0;max-height:220px;overflow:auto', textContent: c.repoMapText }))]
        : [];
      const used = (u, label) => {
        const fresh = u.input + u.cacheWrite;
        const all = fresh + u.cacheRead;
        return el('p', { className: 'panel-note', textContent: `${label}: ${u.calls} model call${u.calls === 1 ? '' : 's'}, ${all.toLocaleString()} tokens in (${all ? Math.round((u.cacheRead / all) * 100) : 0}% read from the cache), ${u.output.toLocaleString()} out.` });
      };
      box.replaceChildren(
        el('h3', { textContent: 'Context' }),
        ...rows,
        ...mapPreview,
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
      if (button.dataset.tab === 'terminal') { openPanel('terminal'); if (!state.terms.length) newTerm(); }
      else if (button.dataset.tab === 'side') openSideChat();
      else openPanel(button.dataset.tab);
    };
  }
  addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === '`') { e.preventDefault(); openTerminal(); }
    if (e.ctrlKey && e.key === ';') { e.preventDefault(); openSideChat(); }
  });

  return { openPanel, closePanel, togglePanel, refreshPanel, renderPanel, runInit, openSideChat, openTerminal };
}
