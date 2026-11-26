// The small note under a reply after a background review found something:
// "Canto learned 2 things from this chat · Undo", or "1 memory change waits for your OK · Review"
// (changes to existing entries, or everything with "Ask me before saving memories too"). The button opens the journey list in the chat, where each
// change has its own Undo. A skill suggestion gets its own line, "Canto suggests a skill: <name> — why",
// whose Review button opens the suggestion right there (skill-proposal.js) with Save / Edit / Reject.
// All text goes in as textContent.
import { skillProposalCard } from './skill-proposal.js';

const things = (n) => `${n} ${n === 1 ? 'thing' : 'things'}`;

function skillLine(el, api, s) {
  const line = el('div', { className: 'learned-skill' });
  const open = el('button', { type: 'button', className: 'learned-open', textContent: 'Review' });
  open.addEventListener('click', async () => {
    open.disabled = true;
    line.querySelector('.skill-proposal, .learned-gone')?.remove();
    const data = await api('learning').catch((err) => ({ error: err.message }));
    const p = data.skills?.find((x) => x.id === s.id);
    open.disabled = false;
    if (!p) {
      line.append(el('p', { className: 'learned-gone journey-meta', textContent: data.error ?? 'Already saved or rejected. See What Canto learned.' }));
      return;
    }
    line.append(skillProposalCard({ el, api, p, open: true, onDone: () => {
      line.querySelector('.skill-proposal')?.remove();
      open.remove();
      line.append(el('p', { className: 'learned-gone journey-meta', textContent: 'Done. It is listed under What Canto learned, where you can undo it.' }));
    } }));
  });
  const kind = s.action === 'patch' ? 'a change to the skill' : 'a skill';
  line.append(el('span', { textContent: `Canto suggests ${kind}: ${s.name} — ${s.why} · ` }), open);
  return line;
}

// api is needed for the skill lines; without it they are left out.
export function learnedNote(el, learned, api = null) {
  const saved = Number(learned?.saved) || 0;
  const pending = Number(learned?.pending) || 0;
  const skills = api && Array.isArray(learned?.skills)
    ? learned.skills.filter((s) => s && typeof s.id === 'string' && typeof s.name === 'string').slice(0, 2)
    : [];
  if (!saved && !pending && !skills.length) return null;
  const note = el('div', { className: 'learned-note', title: learned?.model ? `Found by ${learned.model}` : '' });
  if (saved || pending) {
    const waiting = `${pending} memory ${pending === 1 ? 'change waits' : 'changes wait'} for your OK`;
    const text = [saved ? `Canto learned ${things(saved)} from this chat` : '', pending ? waiting : ''].filter(Boolean).join(' · ');
    const open = el('button', { type: 'button', className: 'learned-open', textContent: saved ? 'Undo' : 'Review' });
    open.addEventListener('click', () => dispatchEvent(new CustomEvent('canto:journey')));
    note.append(el('div', {}, el('span', { textContent: `${text} · ` }), open));
  }
  for (const s of skills) note.append(skillLine(el, api, { id: s.id, name: s.name, action: s.action, why: String(s.why ?? '').slice(0, 200) }));
  return note;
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
      if (message) message.learned = { saved: r.saved, pending: r.pending, model: r.model, ...(r.skills?.length ? { skills: r.skills } : {}) };
      const note = learnedNote(el, r, api);
      if (note && box.isConnected && !box.querySelector('.learned-note')) box.append(note);
      return;
    }
    // The server gives a review at most about 3.5 minutes (two models). Stop when the chat is closed.
    if (tries < 45 && box.isConnected) setTimeout(check, 5000);
  };
  setTimeout(check, 4000);
}
