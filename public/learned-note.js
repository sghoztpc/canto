// The small note under a reply after a background memory review saved something:
// "Canto learned 2 things from this chat · Undo", or "1 memory change waits for your OK · Review"
// (changes to existing entries, or everything with "Ask me before saving memories too"). The button opens the journey list in the chat, where each
// change has its own Undo. All text goes in as textContent.
const things = (n) => `${n} ${n === 1 ? 'thing' : 'things'}`;

export function learnedNote(el, learned) {
  const saved = Number(learned?.saved) || 0;
  const pending = Number(learned?.pending) || 0;
  if (!saved && !pending) return null;
  const waiting = `${pending} memory ${pending === 1 ? 'change waits' : 'changes wait'} for your OK`;
  const text = [saved ? `Canto learned ${things(saved)} from this chat` : '', pending ? waiting : ''].filter(Boolean).join(' · ');
  const open = el('button', { type: 'button', className: 'learned-open', textContent: saved ? 'Undo' : 'Review' });
  open.addEventListener('click', () => dispatchEvent(new CustomEvent('canto:journey')));
  return el('div', { className: 'learned-note', title: learned?.model ? `Found by ${learned.model}` : '' },
    el('span', { textContent: `${text} · ` }), open);
}

// After a turn that started a review: asks the server a few times (the review runs on a free model
// in the background, usually well under a minute) and shows the note when it is done.
export function watchLearning({ el, api, chatId, turnId, box, message }) {
  let tries = 0;
  const check = async () => {
    tries++;
    const res = await api(`learning/review?chat=${encodeURIComponent(chatId)}`).catch(() => null);
    const r = res?.review;
    if (r && r.turnId === turnId && r.state === 'done') {
      if (message) message.learned = { saved: r.saved, pending: r.pending, model: r.model };
      const note = learnedNote(el, r);
      if (note && box.isConnected && !box.querySelector('.learned-note')) box.append(note);
      return;
    }
    // The server gives a review at most about 3.5 minutes (two models). Stop when the chat is closed.
    if (tries < 45 && box.isConnected) setTimeout(check, 5000);
  };
  setTimeout(check, 4000);
}
