// "What Canto learned": the history of learned-memory changes (data/learning/journey.jsonl), newest
// first, each with an Undo button, plus memory changes waiting for the user's OK (Approve / Reject)
// and skill suggestions (Save / Edit / Reject, see skill-proposal.js), and the learned skills with
// their use counts, Pin / Unpin and Restore, and the weekly tidy-up (lib/curator.js).
// Used by the Memory tab and by the /journey chat command. All text goes in as textContent.
import { skillProposalCard } from './skill-proposal.js';

const STORE = { user: 'About you', notes: 'Notes about your setup' };

const when = (at) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

function kindLabel(e) {
  if (e.kind === 'skill') return e.action === 'patch' ? 'Skill changed' : 'Skill saved';
  if (e.kind === 'skill-proposed') return 'Skill suggested';
  if (e.kind === 'skill-rejected') return 'Skill rejected';
  if (e.kind === 'curator') return e.action === 'archive' ? 'Skill archived' : 'Skill marked stale';
  if (e.kind === 'undo' && e.action === 'restore') return 'Skill restored';
  if (e.kind === 'undo') return 'Undone';
  if (e.added.length && e.removed.length) return 'Changed';
  if (e.added.length) return 'Learned';
  if (e.removed.length) return 'Forgot';
  return 'Saved';
}

const OP = { add: 'Add', patch: 'Change', remove: 'Remove' };
const WHY = { 'memory tool': 'The model saved it during a chat' };

// limit: how many history rows to show. compact: the chat version (no intro text).
export function journeyBox({ el, api, limit = 100, compact = false }) {
  const box = el('div', { className: 'journey' });
  const title = () => el('h3', { textContent: compact ? `What Canto learned (last ${limit})` : 'What Canto learned' });
  const note = (text, className = 'panel-empty') => el('p', { className, textContent: text });

  const button = (label, onclick, className = 'btn') => el('button', { type: 'button', className, textContent: label, onclick });

  async function act(row, path, method, confirmText, body) {
    if (confirmText && !confirm(confirmText)) return;
    for (const b of row.querySelectorAll('button')) b.disabled = true;
    try {
      await api(path, { method, ...(body ? { body } : {}) });
      await load();
    } catch (err) {
      for (const b of row.querySelectorAll('button')) b.disabled = false;
      row.querySelector('.journey-error')?.remove();
      row.append(note(err.message, 'panel-error journey-error'));
    }
  }

  const lines = (list, sign, className) => list.map((t) => el('div', { className: `journey-line ${className}` }, el('span', { className: 'diff-sign', textContent: sign }), el('span', { textContent: t })));

  function historyRow(e) {
    const row = el('div', { className: `journey-row${e.undone ? ' undone' : ''}` });
    const head = el('div', { className: 'journey-head' },
      el('span', { className: 'file-diff-tag', textContent: kindLabel(e) }),
      el('span', { className: 'journey-store', textContent: e.skill ? `Skill: ${e.skill}` : STORE[e.target] ?? 'Memory' }),
      el('span', { className: 'journey-time', textContent: when(e.at) }));
    const undoText = e.kind === 'curator'
      ? `Bring the skill "${e.skill}" back as active?`
      : e.skill
      ? (e.action === 'new' ? `Remove the skill "${e.skill}"?` : `Put the skill "${e.skill}" back as it was?`)
      : `Undo this change to "${STORE[e.target]}"?`;
    if (e.canUndo) head.append(button('Undo', () => act(row, `learning/journey/${e.id}/undo`, 'POST', undoText)));
    else if (e.undone) head.append(el('span', { className: 'journey-time', textContent: 'undone' }));
    row.append(head, ...lines(e.removed, '−', 'del'), ...lines(e.added, '+', 'add'));
    if (e.more) row.append(note(`…and ${e.more} more`, 'journey-meta'));
    const meta = [WHY[e.why] ?? e.why, e.model ? `model: ${e.model}` : ''].filter(Boolean).join(' · ');
    if (meta) row.append(note(meta, 'journey-meta'));
    return row;
  }

  function pendingRow(p) {
    const row = el('div', { className: 'journey-row pending' });
    row.append(
      el('div', { className: 'journey-head' },
        el('span', { className: 'file-diff-tag', textContent: 'Waiting for you' }),
        el('span', { className: 'journey-time', textContent: when(p.at) }),
        button('Approve', () => act(row, `learning/pending/${p.id}/approve`, 'POST'), 'btn solid'),
        button('Reject', () => act(row, `learning/pending/${p.id}`, 'DELETE'))),
      ...p.ops.map((o) => el('div', { className: 'journey-line' },
        el('span', { className: 'journey-op', textContent: `${OP[o.op] ?? o.op} · ${STORE[o.store] ?? ''}` }),
        el('span', { textContent: [o.old ? `"${o.old}"` : '', o.text ?? ''].filter(Boolean).join(' → ') }))));
    row.append(note(['The model suggested it during a chat', p.model ? `model: ${p.model}` : ''].filter(Boolean).join(' · '), 'journey-meta'));
    return row;
  }

  const STATE = { active: 'Active', stale: 'Stale (ranked lower)', archived: 'Archived' };
  const MADE = { 'canto-review': 'suggested by Canto', 'learn-skill': 'from /learn-skill', user: 'hand-written, never tidied' };

  function learnedRow(s) {
    const row = el('div', { className: `journey-row learned-skill${s.state === 'archived' ? ' undone' : ''}` });
    const head = el('div', { className: 'journey-head' },
      el('span', { className: 'file-diff-tag', textContent: STATE[s.state] ?? s.state }),
      el('span', { className: 'journey-store', textContent: s.name }),
      el('span', { className: 'journey-time', textContent: s.lastUsed ? `last used ${when(s.lastUsed)}` : 'never used' }));
    if (s.state === 'archived' || s.state === 'stale') head.append(button('Restore', () => act(row, `learning/learned/${s.name}/restore`, 'POST')));
    if (s.state !== 'archived') {
      head.append(button(s.pinned ? 'Unpin' : 'Pin', () => act(row, `learning/learned/${s.name}/pin`, 'POST', null, { pinned: !s.pinned })));
    }
    const facts = [`${s.uses} use${s.uses === 1 ? '' : 's'}`, `listed ${s.views}×`, s.pinned ? 'pinned, never tidied' : MADE[s.createdBy] ?? ''];
    row.append(head, note(facts.filter(Boolean).join(' · '), 'journey-meta'));
    return row;
  }

  function learnedSection(list, curator) {
    const bar = el('div', { className: 'journey-head learned-bar' });
    const last = curator?.lastRunAt ? `Last tidy-up: ${when(curator.lastRunAt)}` : 'No tidy-up yet';
    bar.append(el('span', { className: 'journey-time', textContent: last }),
      button('Run tidy-up now', () => act(bar, 'learning/curator/run', 'POST', 'Tidy up learned skills now? Unused ones are marked stale (14 days) or moved to the archive (30 days). Undo brings them back.')));
    return [
      el('h4', { textContent: 'Learned skills' }),
      note('Skills Canto learned. Once a week, when Canto is idle, ones you have not used for 14 days rank lower, and after 30 days they move to an archive folder (never deleted). Pinned and hand-written skills are left alone.', 'panel-note memory-intro'),
      bar,
      ...(list.length ? list.map(learnedRow) : [note('No learned skills yet.')]),
    ];
  }

  async function load() {
    let data;
    try {
      data = await api('learning');
    } catch (err) {
      box.replaceChildren(title(), note(err.message, 'panel-error'));
      return;
    }
    const entries = data.entries.slice(0, limit);
    box.replaceChildren(
      title(),
      ...(compact ? [] : [note('Small facts Canto saved about you and your setup. New chats start with them. Undo puts a list back the way it was before that change.', 'panel-note memory-intro')]),
      ...(data.skills?.length ? [el('h4', { textContent: 'Skills Canto suggests' }), ...data.skills.map((p) => skillProposalCard({ el, api, p, onDone: load }))] : []),
      ...(data.pending.length ? [el('h4', { textContent: 'Waiting for your OK' }), ...data.pending.map(pendingRow)] : []),
      ...(compact || !Array.isArray(data.learned) ? [] : learnedSection(data.learned, data.curator)),
      ...(compact ? [] : [el('h4', { textContent: 'History' })]),
      ...(entries.length ? entries.map(historyRow) : [note('Nothing learned yet.')]));
  }

  box.append(title(), note('Loading…'));
  load();
  return box;
}
