// Thread message rendering, tool cards, and approval prompts extracted from public/app.js (Tier 3).
import { blockersCard } from './blockerscard.js';
import { prettyModel, effortLabel, effectiveEffort } from './controls.js';
import { markdown } from './markdown.js';
import { teamCard } from './teamcard.js';
import { copyText, timeAgo } from './views.js';
import { Wallpaper } from './wallpapers.js';

const STATE_TEXT = { waiting: 'Needs your approval', running: 'Running…', ok: '', error: 'Failed', denied: 'Denied', cancelled: 'Cancelled' };
const STATE_MARK = { waiting: '?', running: '✻', ok: '✓', error: '!', denied: '×', cancelled: '×' };

const ACTION_ICONS = {
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1"/>',
  done: '<path d="m3.5 8.5 3 3 6-7"/>',
  retry: '<path d="M3 8a5 5 0 1 0 1.6-3.6M3 2.8v2.6h2.6"/>',
  revert: '<path d="M6 3 2.5 6.5 6 10"/><path d="M2.5 6.5H10a3.5 3.5 0 0 1 0 7H7"/>',
  branch: '<circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="6" r="1.5"/><path d="M4 5v6M12 7.5c0 2.5-3 2.5-8 3.5"/>',
};
const actionIcon = (name) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ACTION_ICONS[name]}</svg>`;
const artifactIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>';

export function createThreadView({
  $, el, state, api, themeById, centerOf,
  applyTheme, revealTheme, currentBusy, showFatal,
  openPanel, openArtifact, setInput, send, openChat, undoEdits,
  recentFolders, folderName, setWorkspace, chooseFolder,
}) {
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
    if (message.wire) details[0] = message.wire;
    if (message.route) details.unshift(message.route.step ? `Auto ${message.route.step}/7` : `Auto: ${message.route.level}`);
    if (message.effort) details.push(effortLabel(effectiveEffort(message.provider, message.effort)));
    if (message.notice) details.push(message.notice);
    const tag = el('div', { className: 'who', textContent: details.join(' · ') });
    if (message.route) tag.title = `Step ${message.route.step ?? '?'} of 7 (${message.route.cls ?? message.route.level}, ${message.route.effort ?? message.effort} effort), graded by ${message.route.by}: ${message.route.why}`;
    return tag;
  }

  // ---------------------------------------------------------------- tool cards

  const labelled = (label, text, className = '') => [
    el('p', { className: 'detail-label', textContent: label }),
    el('pre', { className, textContent: text }),
  ];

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

  const changeLink = (change) => el('button', { type: 'button', className: 'btn change-link', textContent: 'Show in Changes', onclick: () => openPanel('changes', change.path) });

  function toolCard(part) {
    const card = el('details', { className: 'tool' });
    card.dataset.id = part.id;
    card.append(el('summary', {},
      el('span', { className: 'mark' }),
      el('span', { className: 'label', textContent: part.summary, title: part.summary }),
      ...(part.parallel || part.batchId ? [el('span', { className: 'file-diff-tag', textContent: 'parallel' })] : []),
      el('span', { className: 'state' })));
    const detail = el('div', { className: 'detail' }, ...toolArgsView(part.name, part.args));
    card.append(detail);
    if (part.status !== 'running' && part.status !== 'waiting' && part.result) detail.append(...labelled('Result', part.result));
    if (part.change) detail.append(changeLink(part.change));
    setToolState(card, part.status);
    return card;
  }

  function askApproval(card, event) {
    setToolState(card, 'waiting');
    card.open = true;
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

  function actionButton(label, icon, onClick) {
    const button = el('button', { type: 'button', title: label });
    button.setAttribute('aria-label', label);
    button.innerHTML = actionIcon(icon);
    button.onclick = () => onClick(button);
    return button;
  }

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
    $('input').focus();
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
      const hasEdits = message.parts.some((p) => p.t === 'tool' && p.change && !p.change.skipped);
      if (hasEdits) {
        if (message.undone) {
          row.append(el('span', { className: 'file-diff-tag', textContent: 'undone', title: 'File edits from this turn were undone' }));
        } else if (undoEdits) {
          const btn = el('button', { type: 'button', className: 'btn', textContent: 'Undo edits', title: 'Restore files changed in this turn', style: 'padding:2px 8px;font-size:11px;margin-left:4px' });
          btn.onclick = () => undoEdits(message.id);
          row.append(btn);
        }
      }
    }
    return row;
  }

  setInterval(() => {
    for (const time of thread.querySelectorAll('.msg-time[data-at]')) time.textContent = timeAgo(Number(time.dataset.at));
  }, 30_000);

  function artifactCard(part) {
    const card = el('button', { type: 'button', className: 'artifact-card', onclick: () => openArtifact(part.id) });
    const icon = el('span');
    icon.innerHTML = artifactIcon;
    card.append(icon, el('span', {}, el('span', { className: 'name', textContent: part.title }), el('span', { className: 'desc', textContent: `${part.kind === 'html' ? 'Page' : 'Document'} · Click to open` })));
    return card;
  }

  const thoughtLabel = (part) => (part.ms ? `Thought for ${Math.max(1, Math.round(part.ms / 1000))} s` : 'Thought');

  function thoughtCard(part, live = false) {
    const card = el('details', { className: `thought${live ? ' live' : ''}`, open: live || !!state.settings.thinkingOpen });
    const summary = el('summary', {}, el('i', { className: 'thought-mark', textContent: '✻' }), el('span', { className: 'thought-label', textContent: live ? 'Thinking…' : thoughtLabel(part) }));
    summary.addEventListener('click', () => { card.dataset.touched = 'true'; });
    const body = el('div', { className: 'thought-body' });
    body.innerHTML = markdown(part.text);
    card.append(summary, body);
    return card;
  }

  function progressNote(part) {
    return el('div', { className: 'progress-note', title: `Mastery ${part.mastery} of 5` },
      el('span', { className: 'dots', textContent: '●'.repeat(part.mastery) + '○'.repeat(5 - part.mastery) }),
      el('span', { textContent: `${part.topic} · ${part.concept}` }));
  }

  const fileChip = (part) => el('span', { className: 'file-chip', title: part.name }, el('span', { textContent: part.kind === 'pdf' ? '📄' : '📝' }), el('span', { className: 'name', textContent: part.name }));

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

  function showError(message) {
    thread.querySelector('.error')?.remove();
    const retry = el('button', { type: 'button', className: 'btn', textContent: 'Retry' });
    retry.onclick = () => send({ retry: true });
    thread.append(el('div', { className: 'error', role: 'alert' }, el('span', { textContent: message }), retry));
    toBottom();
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
    const lastPart = last.parts.at(-1);
    const unfinished = last.role === 'user' || (lastPart?.t === 'tool' && !(lastPart.name === 'verify' && (lastPart.status === 'ok' || lastPart.status === 'denied')));
    if (unfinished && !currentBusy()) showError('This turn stopped before the model finished.');
    toBottom();
  }

  return {
    thread, scroller, nearBottom, toBottom,
    themeCard, refreshThemeCards, modelTag,
    labelled, setToolState, toolCard, changeLink, askApproval,
    messageActions, artifactCard, thoughtLabel, thoughtCard, progressNote,
    renderUser, renderAssistant, renderThread, showError,
  };
}
