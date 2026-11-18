// The blocker card: one card in the chat that lists every blocked source, with buttons. Sign-in opens a
// window that is the user's own (Canto never sees the password); "Files are in the drop folder" and "Skip" are
// answers. The server sends the card as a message part {t: 'blockers', drop, items: [{url, state, reason,
// buttons, answer}]}; this only draws it and calls the two functions it is given. Text goes in with
// textContent, never as HTML.

const LABELS = { signin: 'Open sign-in window', dropped: 'Files are in the drop folder', skip: 'Skip this source' };
const ANSWERED = { 'signed-in': 'You signed in. Canto will try it again.', dropped: 'Files are in the drop folder. Canto will read them.', skip: 'Skipped. It will not be used.' };

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

// onSignin(item): opens the window. onAnswer(item, answer): 'dropped' or 'skip'. Both return a promise; an
// error message from them is shown on the card.
export function blockersCard(part, { onSignin, onAnswer }) {
  const card = el('div', { className: 'blockers-card' });
  card.append(el('div', { className: 'blockers-head', textContent: `Blocked sources · drop folder: ${part.drop}` }));
  for (const item of part.items ?? []) {
    const row = el('div', { className: 'blocker-item' });
    row.append(
      el('div', { className: 'blocker-url', textContent: item.url, title: item.url }),
      el('div', { className: 'blocker-why', textContent: `${item.state}: ${item.reason}` }),
    );
    const status = el('div', { className: 'blocker-status', hidden: true });
    const buttons = el('div', { className: 'blocker-buttons' });
    const show = (text, isError = false) => { status.hidden = !text; status.textContent = text; status.classList.toggle('error', isError); };
    if (item.answer) {
      show(ANSWERED[item.answer] ?? item.answer);
    } else {
      for (const name of item.buttons ?? []) {
        const button = el('button', { type: 'button', className: `blocker-button ${name}`, textContent: LABELS[name] ?? name });
        button.addEventListener('click', async () => {
          button.disabled = true;
          show('');
          try {
            if (name === 'signin') {
              await onSignin(item);
              show('The sign-in window is open. Sign in there, then close it. Canto tries the source again when it closes.');
              return;
            }
            await onAnswer(item, name);
            item.answer = name;
            buttons.remove();
            show(ANSWERED[name]);
          } catch (err) {
            button.disabled = false;
            show(err.message || 'That did not work.', true);
          }
        });
        buttons.append(button);
      }
      row.append(buttons);
    }
    row.append(status);
    card.append(row);
  }
  return card;
}
