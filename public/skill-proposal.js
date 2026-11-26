// One skill suggestion from the background review (lib/skillproposals.js), with Save / Edit / Reject.
// It shows the whole SKILL.md for a new skill, or a before/after diff for a change to a learned one.
// Used under a reply (learned-note.js) and in "What Canto learned" (journey-view.js).
// All text goes in as textContent or input values, never as HTML.
const when = (at) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

// p: one item of GET /api/learning's "skills". onDone(): after Save or Reject (the caller reloads).
export function skillProposalCard({ el, api, p, onDone = () => {}, open = false }) {
  const card = el('div', { className: 'journey-row pending skill-proposal' });
  const button = (label, onclick, className = 'btn') => el('button', { type: 'button', className, textContent: label, onclick });
  const note = (text, className) => el('p', { className, textContent: text });
  const isPatch = p.action === 'patch';

  function showError(message) {
    card.querySelector('.journey-error')?.remove();
    card.append(note(message, 'panel-error journey-error'));
  }

  async function send(path, options) {
    for (const b of card.querySelectorAll('button')) b.disabled = true;
    try {
      await api(path, options);
      onDone();
    } catch (err) {
      for (const b of card.querySelectorAll('button')) b.disabled = false;
      showError(err.message);
    }
  }

  // The whole file, or the diff for a change. Long files scroll inside the box.
  function preview() {
    if (isPatch && Array.isArray(p.diff)) {
      return el('div', { className: 'skill-diff' }, ...p.diff.map((d) => el('div', { className: `journey-line ${d.t === '+' ? 'add' : d.t === '-' ? 'del' : 'same'}` },
        el('span', { className: 'diff-sign', textContent: d.t === ' ' ? ' ' : d.t === '+' ? '+' : '−' }),
        el('span', { textContent: d.text || ' ' }))));
    }
    if (isPatch && p.before) {
      return el('div', {}, note('Before:', 'journey-meta'), el('pre', { className: 'skill-md', textContent: p.before }),
        note('After:', 'journey-meta'), el('pre', { className: 'skill-md', textContent: p.skillMd }));
    }
    return el('pre', { className: 'skill-md', textContent: p.skillMd });
  }

  const details = el('details', { className: 'skill-details' },
    el('summary', { textContent: isPatch ? 'Show the change (before → after)' : 'Show the whole SKILL.md' }), preview());
  if (open) details.open = true;

  // Edit: the fields in place, then Save sends them. The server checks them again.
  let form = null;
  function toggleEdit() {
    if (form) { form.remove(); form = null; return; }
    const name = el('input', { className: 'skill-edit-name', value: p.name, maxLength: 40, disabled: isPatch, title: isPatch ? 'A change keeps the skill\'s name' : '' });
    const description = el('input', { className: 'skill-edit-desc', value: p.description, maxLength: 500 });
    const body = el('textarea', { className: 'skill-edit-body', value: p.body, rows: 12, maxLength: 30000 });
    form = el('div', { className: 'skill-edit' },
      el('label', { textContent: 'Name' }), name,
      el('label', { textContent: 'When to use it (description)' }), description,
      el('label', { textContent: 'Steps (Markdown)' }), body,
      el('div', { className: 'skill-edit-actions' },
        button('Save my version', () => send(`learning/skills/${p.id}/save`, { method: 'POST', body: { ...(isPatch ? {} : { name: name.value }), description: description.value, body: body.value } }), 'btn solid'),
        button('Cancel', toggleEdit)));
    card.append(form);
  }

  card.append(
    el('div', { className: 'journey-head' },
      el('span', { className: 'file-diff-tag', textContent: isPatch ? 'Skill change' : 'New skill' }),
      el('span', { className: 'journey-store', textContent: p.name }),
      el('span', { className: 'journey-time', textContent: when(p.at) }),
      // The skill is saved only after its whole text was shown: the first Save opens it if it is folded.
      button('Save', () => {
        if (!details.open) {
          details.open = true;
          showError('Read the whole skill above first, then press Save again.');
          return;
        }
        send(`learning/skills/${p.id}/save`, { method: 'POST', body: {} });
      }, 'btn solid'),
      button('Edit', toggleEdit),
      button('Reject', () => send(`learning/skills/${p.id}`, { method: 'DELETE' }))),
    note(p.description, 'skill-desc'),
    note(['Why: ' + p.why, p.model ? `model: ${p.model}` : ''].filter(Boolean).join(' · '), 'journey-meta'),
    details);
  return card;
}
