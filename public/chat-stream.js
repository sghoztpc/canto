// Attachments upload, SSE send/streaming loop, background chat polling, and Plan mode actions
// extracted from public/app.js (Tier 3).
import { watchLearning } from './learned-note.js';
import { markdown } from './markdown.js';
import { teamCard } from './teamcard.js';

export function createChatStream({
  $, el, state, api, centerOf,
  selectedModel, newChat, showFatal, showError,
  threadView, refreshPanel, refreshJob,
  renderHeader, renderSidebar, renderMode, chatMode, setMode,
  openPicker, revealTheme, hopPip, loadUsage,
}) {
  const {
    thread, scroller, nearBottom, toBottom,
    themeCard, refreshThemeCards, modelTag,
    labelled, setToolState, toolCard, changeLink, askApproval,
    messageActions, artifactCard, thoughtLabel, thoughtCard, progressNote,
    cleanAssistantText, createLiveProcess,
    renderUser, renderThread,
  } = threadView;

  function currentBusy() {
    const id = state.chat?.id;
    return !!id && (state.streaming?.chatId === id || state.polling?.chatId === id);
  }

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
        $('input').focus();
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

  // ---------------------------------------------------------------- plan actions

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
      el('button', { type: 'button', className: 'btn', textContent: 'Keep planning', onclick: () => { bar.remove(); $('input').focus(); } }));
    box.append(bar);
  }

  // ---------------------------------------------------------------- stream & polling

  function detachStream() {
    stopPoll();
    if (!state.streaming) return;
    state.streaming.detached = true;
    state.streaming.controller.abort();
    state.streaming = null;
  }

  const chatSignature = (chat) => {
    const last = chat.messages.at(-1);
    return `${chat.messages.length}:${last ? JSON.stringify(last).length : 0}:${chat.title}:${chat.busy ? 1 : 0}`;
  };

  function stopPoll() {
    if (!state.polling) return;
    clearTimeout(state.polling.timer);
    state.polling = null;
  }

  let listTimer = null;

  async function refreshChatList() {
    clearTimeout(listTimer);
    const count = state.chats.length;
    try {
      const fresh = await api('chats');
      if (state.chats.length === count) {
        state.chats = fresh;
        renderSidebar();
      }
    } catch { /* The list is only a convenience. */ }
    if (state.chats.some((c) => c.busy)) listTimer = setTimeout(refreshChatList, 3000);
  }

  function startPoll(chat) {
    stopPoll();
    const poll = { chatId: chat.id, sig: chatSignature(chat), timer: null };
    state.polling = poll;
    const tick = async () => {
      let fresh = null;
      try { fresh = await api(`chats/${poll.chatId}`); } catch { /* Try again on the next tick. */ }
      if (state.polling !== poll) return;
      refreshChatList();
      if (fresh) {
        const sig = chatSignature(fresh);
        if (!fresh.busy) { state.polling = null; setStreaming(false); }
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
          refreshJob();
          return;
        }
      }
      poll.timer = setTimeout(tick, 1500);
    };
    poll.timer = setTimeout(tick, 1500);
  }

  function stopCurrentChat() {
    const id = state.chat?.id;
    if (!id) return;
    api(`chats/${id}/stop`, { method: 'POST' }).catch((err) => console.warn('Stop chat notice:', err?.message ?? err));
    if (state.streaming?.chatId === id) state.streaming.controller.abort();
  }

  // ---------------------------------------------------------------- send

  async function send({ text, display = null, skill = null, retry = false, files = [], approvePlan = false }) {
    if (currentBusy()) return;
    const { provider, model } = selectedModel();
    if (!provider || !model) return showFatal(new Error('No model is available. Open the model menu beside the message box to see why.'));
    const turnEffort = state.settings.effort;
    let notice = null;
    let wire = null;
    let routed = null;
    let learning = false; // A background memory review started after this turn (lib/learnreview.js).
    if (!state.chat) await newChat();
    const chat = state.chat;

    thread.querySelector('.empty')?.remove();
    for (const bar of thread.querySelectorAll('.plan-actions')) bar.remove();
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
    state.liveParts = parts;
    let liveProc = null;
    const ensureProcess = () => {
      if (!liveProc) {
        liveProc = createLiveProcess();
        box.append(liveProc.node);
      }
      return liveProc;
    };
    const closeProcess = () => {
      if (!liveProc) return;
      liveProc.finish();
      liveProc = null;
    };

    let textNode = null;
    let textPart = null;
    let shown = 0;
    let typing = false;
    const render = (final = false) => {
      if (!textPart) return;
      const full = cleanAssistantText(textPart.text, { streaming: !final });
      const visible = (final ? full : full.slice(0, shown)).trim();
      if (!visible) {
        textNode?.remove();
        textNode = null;
        return;
      }
      if (!textNode) {
        closeProcess();
        textNode = el('div', { className: 'text' });
        box.append(textNode);
      }
      const stick = nearBottom();
      textNode.innerHTML = markdown(visible);
      if (stick) toBottom();
    };
    const type = () => {
      typing = false;
      if (!textPart) return;
      const len = cleanAssistantText(textPart.text, { streaming: true }).length;
      if (shown >= len) return;
      shown = Math.min(len, shown + Math.max(1, Math.ceil((len - shown) / 40)));
      render(false);
      typing = true;
      requestAnimationFrame(type);
    };
    const paint = (final = true) => {
      if (!textPart) return;
      shown = cleanAssistantText(textPart.text, { streaming: !final }).length;
      render(final);
    };
    const finishTyping = async () => {
      const started = performance.now();
      while (textPart && shown < cleanAssistantText(textPart.text, { streaming: false }).length && performance.now() - started < 1500 && !abort.signal.aborted) {
        await new Promise((r) => { requestAnimationFrame(r); setTimeout(r, 60); });
      }
      paint(true);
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
          ensureProcess().add(thoughtPart, thoughtNode);
        }
        thoughtPart.text += event.text;
        const stick = nearBottom();
        thoughtNode.querySelector('.thought-body').innerHTML = markdown(thoughtPart.text);
        if (stick) toBottom();
      } else if (event.type === 'thinking_done') {
        finishThought(event.ms);
        liveProc?.update();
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
          paint();
          textPart = { t: 'text', text: '' };
          textNode = null;
          shown = 0;
          parts.push(textPart);
        }
        textPart.text += event.text;
        if (state.settings.typing === false) paint(false);
        else if (!typing) { typing = true; requestAnimationFrame(type); }
      } else if (event.type === 'theme') {
        paint();
        thinking.remove();
        closeProcess();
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
        closeProcess();
        parts.push({ t: 'picker' });
        openPicker();
      } else if (event.type === 'tool_start') {
        paint();
        thinking.remove();
        const part = { t: 'tool', id: event.id, name: event.name, args: event.args, summary: event.summary, status: event.approval ? 'waiting' : 'running', result: '', ...(event.parallel ? { parallel: true } : {}) };
        parts.push(part);
        const card = toolCard(part);
        ensureProcess().add(part, card);
        if (event.approval) {
          askApproval(card, event, (decision) => {
            part.status = decision === 'deny' ? 'denied' : 'running';
            liveProc?.update();
          });
          liveProc?.update();
        }
        refreshPanel();
        toBottom();
      } else if (event.type === 'tool_running') {
        const part = parts.find((p) => p.id === event.id);
        if (part) part.status = 'running';
        const card = box.querySelector(`.tool[data-id="${event.id}"]`);
        if (card) { setToolState(card, 'running'); card.open = false; }
        liveProc?.update();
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
        liveProc?.update();
      } else if (event.type === 'step') {
        if (!liveProc) box.append(thinking);
        else liveProc.update();
        toBottom();
      } else if (event.type === 'artifact') {
        paint();
        thinking.remove();
        closeProcess();
        const part = { t: 'artifact', id: event.id, title: event.title, kind: event.kind };
        parts.push(part);
        box.append(artifactCard(part));
        toBottom();
      } else if (event.type === 'progress') {
        paint();
        closeProcess();
        const { type, ...fields } = event;
        const part = { t: 'progress', ...fields };
        parts.push(part);
        box.append(progressNote(part));
        api('state').then((fresh) => { state.learner = fresh.learner; }).catch((err) => console.warn('Could not refresh learner state:', err?.message ?? err));
      } else if (event.type === 'team') {
        paint();
        thinking.remove();
        closeProcess();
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
        refreshJob();
      } else if (event.type === 'learning') {
        learning = true;
      } else if (event.type === 'retext') {
        if (textPart) { textPart.text = event.text; shown = Math.min(shown, event.text.length); paint(); }
      } else if (event.type === 'wire') {
        wire = event.model;
      } else if (event.type === 'route') {
        routed = event;
      } else if (event.type === 'mode') {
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

    if (stream.detached) { refreshChatList(); return; }
    await finishTyping();
    if (stream.detached) { refreshChatList(); return; }
    state.streaming = null;
    setStreaming(currentBusy());
    thinking.remove();
    finishThought(undefined);
    for (const part of parts) {
      if (part.t !== 'tool' || (part.status !== 'running' && part.status !== 'waiting')) continue;
      part.status = 'cancelled';
      part.result = 'Cancelled: the user stopped this turn.';
      const card = box.querySelector(`.tool[data-id="${part.id}"]`);
      if (card) {
        card.querySelector('.ask')?.remove();
        setToolState(card, 'cancelled');
      }
    }
    closeProcess();
    if (parts.length) {
      const message = { id: turnId, at: Date.now(), role: 'assistant', parts, provider: routed?.provider ?? provider, model: routed?.model ?? model, effort: routed?.effort ?? turnEffort, ...(notice ? { notice } : {}), ...(wire ? { wire } : {}), ...(routed ? { route: { step: routed.step, cls: routed.cls, effort: routed.effort, why: routed.why, by: routed.by } } : {}) };
      chat.messages.push(message);
      state.liveParts = null;
      refreshPanel();
      if (turnId) box.dataset.mid = turnId;
      box.append(modelTag(message), messageActions(message));
      if (learning && turnId) watchLearning({ el, api, chatId: chat.id, turnId, box, message });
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
    refreshJob();
    loadUsage().catch((err) => console.warn('Could not refresh usage:', err?.message ?? err));
    $('input').focus();
  }

  return {
    currentBusy, setStreaming,
    renderAttachments, addFiles,
    detachStream, stopPoll, refreshChatList, startPoll, stopCurrentChat,
    send,
  };
}
