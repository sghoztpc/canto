// The + menu beside the message box. It uses the same menu styles as the model menu.

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const ICONS = {
  file: '<path d="m13 7.5-5.2 5.2a3 3 0 0 1-4.3-4.2l5.6-5.6a2 2 0 0 1 2.8 2.8l-5.5 5.5a1 1 0 0 1-1.4-1.4l5-5"/>',
  folder: '<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.5 1.7h4.9A1.5 1.5 0 0 1 14 6.2v5.3a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/>',
  connectors: '<rect x="2.5" y="2.5" width="4" height="4" rx="1"/><rect x="2.5" y="9.5" width="4" height="4" rx="1"/><rect x="9.5" y="9.5" width="4" height="4" rx="1"/><path d="M11.5 2.5v4M9.5 4.5h4"/>',
  plugins: '<path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3"/>',
  study: '<path d="M1.5 6 8 3l6.5 3L8 9zM4.5 7.5v3c1 1 2.2 1.5 3.5 1.5s2.5-.5 3.5-1.5v-3"/>',
};

const icon = (name) => {
  const span = el('span', { className: 'plus-icon' });
  span.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
};

export function createPlusMenu({ button, menu, actions, getConnectors, getPlugins, isStudying, onClose }) {
  let flyout = null;

  function row({ label, iconName, shortcut, after, popup, role = 'menuitem', checked, onClick, onHover, hint }) {
    const item = el('button', { type: 'button', className: 'menu-row' });
    item.setAttribute('role', role);
    if (role !== 'menuitem') item.setAttribute('aria-checked', !!checked);
    if (popup) item.setAttribute('aria-haspopup', 'menu');
    if (iconName) item.append(icon(iconName));
    item.append(el('span', { className: 'menu-label', textContent: label }), el('span', { className: 'menu-gap' }));
    if (hint) item.append(el('span', { className: 'menu-hint', textContent: hint }));
    if (shortcut) item.append(el('span', { className: 'menu-digit wide', textContent: shortcut }));
    if (after) item.append(after);
    item.onclick = onClick;
    if (onHover) item.onpointerenter = onHover;
    return item;
  }

  const arrow = () => el('span', { className: 'menu-arrow', textContent: '›' });
  const knob = (on) => el('span', { className: `switch${on ? ' on' : ''}` });

  function connectorsPanel() {
    const panel = el('div', { className: 'menu-panel flyout right scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Connectors');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => show(null) }));
    const list = getConnectors();
    if (!list.length) panel.append(el('p', { className: 'menu-note', textContent: 'No connectors yet.' }));
    for (const c of list) {
      const hint = c.status === 'error' ? 'Error' : c.status === 'connected' ? `${c.toolCount} tools` : c.status === 'starting' ? 'Starting…' : null;
      panel.append(row({
        label: c.name, role: 'menuitemcheckbox', checked: c.enabled, hint, after: knob(c.enabled),
        onClick: async () => { await actions.toggleConnector(c.id, !c.enabled); render(); },
      }));
    }
    panel.append(el('div', { className: 'menu-sep' }));
    panel.append(row({ label: 'Manage connectors…', onClick: () => { close(); actions.openSettings('Tools'); } }));
    return panel;
  }

  function pluginsPanel() {
    const panel = el('div', { className: 'menu-panel flyout right scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Plugins');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => show(null) }));
    panel.append(el('p', { className: 'menu-note', textContent: 'A saved prompt you run as a slash command.' }));
    for (const p of getPlugins()) {
      panel.append(row({
        label: `/${p.name}`, role: 'menuitemcheckbox', checked: p.enabled, after: knob(p.enabled),
        onClick: async () => { await actions.togglePlugin(p.id, !p.enabled); render(); },
      }));
    }
    panel.append(el('div', { className: 'menu-sep' }));
    panel.append(row({ label: 'Manage plugins…', onClick: () => { close(); actions.openSettings('Tools'); } }));
    return panel;
  }

  function render() {
    const main = el('div', { className: 'menu-panel main' });
    main.setAttribute('role', 'menu');
    main.setAttribute('aria-label', 'Add');
    const clearFlyout = () => { if (flyout) showQuiet(null); };
    main.append(
      row({ label: 'Add files', iconName: 'file', shortcut: 'Ctrl+U', onClick: () => { close(); actions.addFiles(); }, onHover: clearFlyout }),
      row({ label: 'Add folder', iconName: 'folder', onClick: () => { close(); actions.addFolder(); }, onHover: clearFlyout }),
      row({ label: 'Connectors', iconName: 'connectors', after: arrow(), popup: true, onClick: () => show('connectors'), onHover: () => showQuiet('connectors') }),
      row({ label: 'Plugins', iconName: 'plugins', after: arrow(), popup: true, onClick: () => show('plugins'), onHover: () => showQuiet('plugins') }),
      el('div', { className: 'menu-sep' }),
      row({
        label: 'Study mode', iconName: 'study', role: 'menuitemcheckbox', checked: isStudying(), after: knob(isStudying()), onHover: clearFlyout,
        onClick: async () => { await actions.toggleStudy(); close(); },
      }),
    );
    menu.replaceChildren(main);
    if (flyout) menu.append(flyout === 'connectors' ? connectorsPanel() : pluginsPanel());
  }

  const panelEl = () => menu.querySelector('.flyout') ?? menu.querySelector('.menu-panel.main');
  const focusable = (panel) => [...panel.querySelectorAll('button:not([disabled])')].filter((b) => b.offsetParent !== null);

  function show(name) {
    flyout = name;
    render();
    focusable(panelEl())[0]?.focus();
  }
  function showQuiet(name) {
    if (flyout === name) return;
    flyout = name;
    render();
  }

  const isOpen = () => !menu.hidden;
  function open() {
    flyout = null;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    render();
    focusable(panelEl())[0]?.focus();
  }
  function close() {
    if (!isOpen()) return;
    menu.hidden = true;
    flyout = null;
    button.setAttribute('aria-expanded', 'false');
    onClose?.();
  }

  button.onclick = () => (isOpen() ? close() : open());
  document.addEventListener('pointerdown', (e) => {
    if (isOpen() && !menu.contains(e.target) && !button.contains(e.target)) close();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (flyout) show(null);
      else close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = focusable(panelEl());
      const at = items.indexOf(document.activeElement);
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowRight' && !flyout) {
      const label = document.activeElement?.querySelector?.('.menu-label')?.textContent;
      if (label === 'Connectors') { e.preventDefault(); show('connectors'); }
      if (label === 'Plugins') { e.preventDefault(); show('plugins'); }
    } else if (e.key === 'ArrowLeft' && flyout) {
      e.preventDefault();
      show(null);
    }
  });

  return { open, close, isOpen, refresh: () => { if (isOpen()) render(); } };
}
