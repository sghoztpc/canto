// Workspace folder chip/panel, permission modes, context presets, and window/sidebar layout controls
// extracted from public/app.js (Tier 3).
import { startTeamClock } from './teamcard.js';

const MODE_INFO = {
  ask: { label: 'Ask permissions', short: 'Ask', desc: 'Reads and searches run. Edits and commands ask.' },
  acceptEdits: { label: 'Accept edits', short: 'Accept edits', desc: 'Edits run too. Commands still ask.' },
  plan: { label: 'Plan mode', short: 'Plan', desc: 'Read only. The model writes a plan for you to approve.' },
  bypass: { label: 'Bypass permissions', short: 'Bypass', desc: 'Bypass runs everything without asking.' },
};
const MODE_CYCLE = ['ask', 'acceptEdits', 'plan'];

const CONTEXT_INFO = {
  dev: { label: 'Dev', desc: 'Build & test code' },
  review: { label: 'Review', desc: 'Find bugs & risks' },
  research: { label: 'Research', desc: 'Explore & compare' },
};

const SIDE_RANGE = [180, 480];
const PANEL_RANGE = [280, 900];
const clampTo = ([min, max], value) => Math.min(max, Math.max(min, Math.round(value)));
const remembered = (key) => { try { return Number(localStorage.getItem(key)) || null; } catch { return null; } };
const remember = (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, String(value)); } catch { /* Convenience only. */ } };

export function createShellControls({
  $, el, state, api, showFatal,
  closePicker, closeSlash, getInput,
  renderSidebar, renderThread, renderHeader, newChat,
}) {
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

  function chooseFolder() {
    if (!window.chrome?.webview) return openWorkspacePanel();
    window.chrome.webview.postMessage('pick:folder');
  }

  function closeWorkspacePanel(refocus = true) {
    $('workspace-panel').hidden = true;
    if (refocus) getInput().focus();
  }

  async function setWorkspace(value) {
    try {
      const updated = await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { workspace: value } });
      state.chat.workspace = updated.workspace;
      if (updated.verifyCmd) state.chat.verifyCmd = updated.verifyCmd;
      else delete state.chat.verifyCmd;
      const entry = state.chats.find((c) => c.id === state.chat.id);
      if (entry) entry.workspace = updated.workspace;
      renderWorkspace();
      renderSidebar();
      if (!state.chat.messages.length) renderThread();
      closeWorkspacePanel();
    } catch (err) {
      if ($('workspace-panel').hidden) openWorkspacePanel();
      $('workspace-error').textContent = err.message;
      $('workspace-error').hidden = false;
    }
  }

  $('workspace-chip').onclick = () => ($('workspace-panel').hidden ? chooseFolder() : closeWorkspacePanel());
  const reloadBtn = $('reload-button');
  if (reloadBtn) reloadBtn.onclick = () => location.reload();
  $('workspace-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const value = $('workspace-input').value.trim().replace(/^"(.*)"$/, '$1');
    if (value) setWorkspace(value);
  });
  $('workspace-disconnect').onclick = () => setWorkspace(null);
  $('workspace-panel').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeWorkspacePanel(); } });

  // ---------------------------------------------------------------- permission modes

  const chatMode = () => {
    const mode = state.chat?.mode;
    return MODE_INFO[mode] ? mode : state.chat?.autoEdits ? 'acceptEdits' : 'ask';
  };
  const chatContextPreset = () => (CONTEXT_INFO[state.chat?.context] ? state.chat.context : null);
  const chatVerifyCmd = () => (typeof state.chat?.verifyCmd === 'string' && state.chat.verifyCmd.trim() ? state.chat.verifyCmd.trim() : null);

  function renderMode() {
    const button = $('mode-button');
    const mode = chatMode();
    const ctx = chatContextPreset();
    const verify = chatVerifyCmd();
    button.dataset.mode = mode;
    button.textContent = [MODE_INFO[mode].short, ctx ? CONTEXT_INFO[ctx].label : null, verify ? 'Verify' : null].filter(Boolean).join(' · ');
    button.title = `${MODE_INFO[mode].label}: ${MODE_INFO[mode].desc}${ctx ? ` | Context: ${CONTEXT_INFO[ctx].label} (${CONTEXT_INFO[ctx].desc})` : ''}${verify ? ` | Verify: ${verify}` : ''}`;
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

  let saveDefTimer = null;

  function renderModeMenu() {
    clearTimeout(saveDefTimer);
    saveDefTimer = null;
    const menu = $('mode-menu');
    const focusKey = menu.contains(document.activeElement) ? document.activeElement?.dataset?.focusKey ?? null : null;
    const current = chatMode();
    const defMode = state.settings?.defaultMode ?? 'ask';
    menu.replaceChildren(...Object.entries(MODE_INFO).map(([mode, info]) => {
      const row = el('button', { type: 'button', className: 'menu-row mode-row', title: info.desc },
        el('span', { className: 'mode-dot', title: '' }),
        el('span', { className: 'menu-label', textContent: info.label }),
        ...(mode === defMode ? [el('span', { className: 'mode-def', textContent: 'def', title: 'Default for new chats' })] : []),
        el('span', { className: 'menu-check', textContent: mode === current ? '✓' : '' }));
      row.dataset.mode = mode;
      row.dataset.focusKey = `mode:${mode}`;
      row.setAttribute('role', 'menuitemradio');
      row.setAttribute('aria-checked', mode === current);
      row.onclick = () => { closeModeMenu(); setMode(mode); };
      return row;
    }), compactControls(), defaultFooter());
    if (focusKey) {
      const target = menu.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`) ?? menu.querySelector('[aria-checked="true"]');
      target?.focus();
    }
  }

  function verifyPillsRow(curVerify) {
    const isAuto = curVerify === 'auto';
    const isCustom = !!curVerify && !isAuto;
    const shortCustom = isCustom && curVerify.length > 12 ? `${curVerify.slice(0, 11)}…` : curVerify;
    const autoBtn = el('button', {
      type: 'button',
      className: `mode-pill${isAuto ? ' on' : ''}`,
      textContent: 'Auto',
      title: 'Auto-detect test/verify command (npm run verify, npm test, pytest, cargo test, go test)',
      onclick: () => setVerifyCmd('auto'),
    });
    autoBtn.dataset.focusKey = 'verify:auto';
    autoBtn.setAttribute('aria-pressed', String(isAuto));
    const offBtn = el('button', {
      type: 'button',
      className: `mode-pill${!curVerify ? ' on' : ''}`,
      textContent: 'Off',
      title: 'Do not auto-run verify after edits',
      onclick: () => setVerifyCmd(null),
    });
    offBtn.dataset.focusKey = 'verify:off';
    offBtn.setAttribute('aria-pressed', String(!curVerify));
    const customBtn = el('button', {
      type: 'button',
      className: `mode-pill${isCustom ? ' on' : ''}`,
      textContent: isCustom ? shortCustom : '✎',
      title: isCustom ? `Custom verify: "${curVerify}". Click to edit.` : 'Set a custom verify command',
      onclick: () => { closeModeMenu(); setVerifyCmd(undefined); },
    });
    customBtn.dataset.focusKey = 'verify:custom';
    customBtn.setAttribute('aria-label', isCustom ? `Edit custom verify command: ${curVerify}` : 'Set a custom verify command');
    customBtn.setAttribute('aria-pressed', String(isCustom));
    return el('div', { className: 'mode-compact-row' },
      el('span', { className: 'mode-compact-label', textContent: 'Verify' }),
      el('span', { className: 'mode-pills' }, autoBtn, offBtn, customBtn));
  }

  function compactControls() {
    const curCtx = chatContextPreset();
    const curTeam = chatTeam();
    const pills = (group, items, active, onPick) => el('span', { className: 'mode-pills' }, ...items.map(([val, label, title]) => {
      const b = el('button', { type: 'button', className: `mode-pill${active === val ? ' on' : ''}`, textContent: label, title: title ?? label });
      b.dataset.focusKey = `${group}:${val ?? 'off'}`;
      b.setAttribute('aria-pressed', String(active === val));
      b.onclick = () => onPick(val);
      return b;
    }));
    const ctxRow = el('div', { className: 'mode-compact-row' },
      el('span', { className: 'mode-compact-label', textContent: 'Context' }),
      pills('ctx', [[null, 'Off', 'No focus preset'], ['dev', 'Dev', 'Build & test code'], ['review', 'Review', 'Find bugs & risks'], ['research', 'Research', 'Explore & compare']], curCtx, setContext));
    const teamRow = el('div', { className: 'mode-compact-row' },
      el('span', { className: 'mode-compact-label', textContent: 'Team' }),
      pills('team', [['auto', 'Auto', 'Multiple free models split work'], ['off', 'Off', 'Single model answers']], curTeam, setTeam));
    return el('div', { className: 'mode-compact-group' }, ctxRow, teamRow, verifyPillsRow(chatVerifyCmd()));
  }

  function defaultsMatch() {
    const s = state.settings ?? {};
    return (s.defaultMode ?? 'ask') === chatMode()
      && (s.defaultContext ?? null) === chatContextPreset()
      && (s.defaultTeam ?? 'auto') === chatTeam()
      && (s.defaultVerifyCmd?.trim() || null) === chatVerifyCmd();
  }

  async function saveAsDefaults(btn) {
    const nextMode = chatMode();
    if (nextMode === 'bypass' && (state.settings?.defaultMode ?? 'ask') !== 'bypass') {
      if (!confirm('Save Bypass permissions as the default for all new chats?\n\nEvery new chat will run edits and commands without asking.')) return;
    }
    btn.disabled = true;
    const patch = {
      defaultMode: nextMode,
      defaultContext: chatContextPreset(),
      defaultTeam: chatTeam(),
      defaultVerifyCmd: chatVerifyCmd() ?? '',
    };
    try {
      const updated = await api('settings', { method: 'PATCH', body: patch });
      Object.assign(state.settings, updated);
      btn.textContent = 'Saved ✓';
      clearTimeout(saveDefTimer);
      saveDefTimer = setTimeout(() => { saveDefTimer = null; if (!$('mode-menu').hidden) renderModeMenu(); }, 900);
    } catch (err) {
      btn.disabled = false;
      showFatal(err);
    }
  }

  function defaultFooter() {
    const matched = defaultsMatch();
    const saveBtn = el('button', {
      type: 'button',
      className: `mode-save-def${matched ? ' matched' : ''}`,
      textContent: matched ? 'Default ✓' : 'Save as default',
      title: 'Use current Mode, Context, Team, and Verify as defaults for new chats',
      disabled: matched,
    });
    saveBtn.dataset.focusKey = 'def:save';
    saveBtn.onclick = () => saveAsDefaults(saveBtn);
    return el('div', { className: 'mode-footer' },
      el('span', { className: 'mode-hint', textContent: 'Shift+Tab cycles' }),
      saveBtn);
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

  async function setVerifyCmd(value) {
    if (!state.chat) return;
    let next = value;
    if (next === undefined) {
      const current = chatVerifyCmd();
      const entered = prompt('Custom command to auto-run after file edits (leave empty to turn off, or type "auto"):', current && current !== 'auto' ? current : '');
      if (entered === null) return;
      next = entered.trim().slice(0, 300) || null;
    } else if (typeof next === 'string') {
      next = next.trim().slice(0, 300) || null;
    }
    if (next && /^auto$/i.test(next)) next = 'auto';
    const previous = state.chat.verifyCmd ?? null;
    if (next === previous) return;
    if (next) state.chat.verifyCmd = next;
    else delete state.chat.verifyCmd;
    renderMode();
    try {
      await api(`chats/${state.chat.id}`, { method: 'PATCH', body: { verifyCmd: next } });
    } catch (err) {
      if (previous) state.chat.verifyCmd = previous;
      else delete state.chat.verifyCmd;
      renderMode();
      showFatal(err);
    }
  }

  function openModeMenu() {
    renderModeMenu();
    $('mode-menu').hidden = false;
    $('mode-button').setAttribute('aria-expanded', 'true');
    $('mode-menu').querySelector('[aria-checked="true"]')?.focus();
  }
  function closeModeMenu() {
    clearTimeout(saveDefTimer);
    saveDefTimer = null;
    $('mode-menu').hidden = true;
    $('mode-button').setAttribute('aria-expanded', 'false');
  }
  startTeamClock();
  $('mode-button').onclick = () => ($('mode-menu').hidden ? openModeMenu() : closeModeMenu());
  $('mode-menu').addEventListener('keydown', (e) => {
    const rows = [...$('mode-menu').querySelectorAll('.mode-row')];
    const at = rows.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeModeMenu(); $('mode-button').focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      const next = at === -1 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1) : (at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      rows[next]?.focus();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!$('mode-menu').hidden && !$('mode-menu').contains(e.target) && !$('mode-button').contains(e.target)) closeModeMenu();
  }, true);

  function cycleMode() {
    const at = MODE_CYCLE.indexOf(chatMode());
    setMode(MODE_CYCLE[(at + 1) % MODE_CYCLE.length]);
  }

  // ---------------------------------------------------------------- sidebar, window frame, and resize handles

  let sideTimer = null;
  function setSidebarClosed(closed) {
    document.body.classList.toggle('side-closed', closed);
    document.body.classList.remove('side-peek');
    clearTimeout(sideTimer);
    $('sidebar').inert = closed;
  }

  function setPeek(on) {
    clearTimeout(sideTimer);
    const closed = document.body.classList.contains('side-closed');
    document.body.classList.toggle('side-peek', on && closed);
    $('sidebar').inert = closed && !on;
    const button = $('close-sidebar');
    button.title = on && closed ? 'Keep sidebar open' : 'Close sidebar';
    button.setAttribute('aria-label', button.title);
  }
  const hoverOut = (e) => { if (e.pointerType !== 'touch') { clearTimeout(sideTimer); sideTimer = setTimeout(() => setPeek(false), 300); } };
  $('open-sidebar').addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') setPeek(true); });
  $('open-sidebar').addEventListener('pointerleave', hoverOut);
  $('sidebar').addEventListener('pointerenter', () => { if (document.body.classList.contains('side-peek')) clearTimeout(sideTimer); });
  $('sidebar').addEventListener('pointerleave', hoverOut);
  $('sidebar').addEventListener('click', (e) => {
    if (!document.body.classList.contains('side-peek') || e.target.closest('button, a, input')) return;
    const r = $('open-sidebar').getBoundingClientRect();
    const pad = 6;
    if (e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad) {
      setSidebarClosed(false);
      setPeek(false);
    }
  });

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
    if (document.body.classList.contains('side-peek')) { setSidebarClosed(false); setPeek(false); return; }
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

  return {
    renderWorkspace, openWorkspacePanel, chooseFolder, closeWorkspacePanel, setWorkspace,
    chatMode, renderMode, setMode, cycleMode, setVerifyCmd,
    setSidebarClosed, showTopBar,
  };
}
