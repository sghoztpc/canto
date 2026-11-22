// The model menu beside the composer, and model/time display helpers.
// The settings window lives in ./settings-view.js and is re-exported here.
// Everything here is built with textContent, so nothing a model returns can inject markup.

export { createSettings } from './settings-view.js';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const CLAUDE_NAMES = {
  'claude-opus-5-5': 'Opus 5.5',
  'claude-sonnet-5-5': 'Sonnet 5.5',
  'claude-fable-5-1': 'Fable 5.1',
  'claude-haiku-5-5': 'Haiku 5.5',
};
const QUICK_CLAUDE = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const FAST_MODEL = 'claude-opus-5-5';

export function prettyModel(id) {
  id = String(id);
  if (CLAUDE_NAMES[id]) return CLAUDE_NAMES[id];
  if (id === 'auto') return 'Auto';
  const codex = /^gpt-(\d+(?:\.\d+)*)-(astra|sol|terra|luna)$/.exec(id); // A Codex model: gpt-6.2-astra reads "Astra 6.2".
  if (codex) return `${codex[2][0].toUpperCase()}${codex[2].slice(1)} ${codex[1]}`;
  // Antigravity Gemini models: codenames show by name only ("Hydrogen"), others title-cased; trailing effort suffix formats as "(High)" / "(Extra)".
  const agEffort = /^gemini-.+?-(low|medium|high|xhigh|max)$/.exec(id);
  const agBase = agEffort ? id.slice(0, -(agEffort[1].length + 1)) : id;
  const agSuffix = agEffort ? ` (${agEffort[1] === 'xhigh' ? 'Extra' : agEffort[1][0].toUpperCase() + agEffort[1].slice(1)})` : '';
  const agCodename = /^gemini-\d+(?:\.\d+)*-([a-z]+)$/.exec(agBase);
  if (agCodename && !/^(flash|pro|lite|ultra|nano)$/.test(agCodename[1])) {
    return `${agCodename[1][0].toUpperCase()}${agCodename[1].slice(1)}${agSuffix}`;
  }
  if (agEffort) {
    const baseLabel = agBase.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
    return `${baseLabel}${agSuffix}`;
  }
  if (id.includes('/')) return id.split('/').at(-1).replace(/:free$/, ''); // An OmniRoute model.
  return id.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

export function formatReset(at, now = Date.now()) {
  if (!at) return 'Has reset';
  const minutes = Math.max(1, Math.ceil((at - now) / 60000));
  if (minutes >= 1440) {
    return `Resets ${new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
  }
  const hours = Math.floor(minutes / 60);
  return `Resets in ${[hours ? `${hours} hr` : null, minutes % 60 ? `${minutes % 60} min` : null].filter(Boolean).join(' ')}`;
}

export function formatAgo(at, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} hr ago` : `${Math.floor(hours / 24)} d ago`;
}

export const EFFORTS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium', chip: 'Recommended' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra' },
  { id: 'max', label: 'Max', chip: '⚠ Uses limits much faster', warn: true },
];
// The families of the Codex provider as the server listed them: [{ name, models: newest first }].
export const codexFamilies = (p) => p?.families ?? [];
export const effortLabel = (id) => EFFORTS.find((e) => e.id === id)?.label ?? id;

export function effectiveEffort(provider, effort) {
  if (provider === 'auto') return null; // Auto picks the effort per message.
  if (provider === 'omniroute' || provider?.startsWith?.('api-')) return effort === 'xhigh' || effort === 'max' ? 'high' : effort;
  return effort;
}

// ---------------------------------------------------------------- model menu

export function createModelMenu({ button, menu, getProviders, getSelection, select, getSettings, updateSettings, openSettings, getUsage, loadUsage, onClose }) {
  let flyout = null; // 'effort', 'omniroute', 'codex', 'antigravity', 'prov:<id>' or null.
  let hoverTimer = null;
  // Closing a panel redraws the rows, and a resting mouse then counts as hovering the new
  // one. So after Esc, hover waits until the mouse really moves.
  let ignoreHover = false;
  menu.addEventListener('pointermove', (e) => {
    if (!ignoreHover || !(e.movementX || e.movementY)) return;
    ignoreHover = false;
    const row = e.target.closest?.('.menu-panel.main .menu-row');
    if (row) hoverFlyout(row.dataset.flyout ?? null);
  });

  const provider = (id) => getProviders().find((p) => p.id === id);

  // The models that get their own row and number key. A star with several versions gets a
  // row that opens them instead.
  function quickModels() {
    const list = provider('auto') ? [{ provider: 'auto', model: 'auto' }] : [];
    const claude = provider('claude');
    for (const model of QUICK_CLAUDE) {
      if (claude?.models.includes(model)) list.push({ provider: 'claude', model });
    }
    return list; // Every other provider has a row of its own.
  }

  function usageHint() {
    const usage = getUsage();
    const windows = usage?.claude?.windows;
    return windows?.length ? windows.slice(0, 2).map((w) => `${w.percent}%`).join(' · ') : 'See details';
  }

  const isCurrent = (item) => {
    const sel = getSelection();
    return sel.provider === item.provider && sel.model === item.model;
  };

  function row({ label, chip, warn, hint, checked, role = 'menuitem', disabled, onClick, onHover, after, popup, title }) {
    const item = el('button', { type: 'button', className: 'menu-row', disabled: !!disabled });
    item.setAttribute('role', role);
    if (role !== 'menuitem') item.setAttribute('aria-checked', !!checked);
    if (popup) {
      item.setAttribute('aria-haspopup', 'menu');
      item.dataset.flyout = popup;
    }
    if (title) item.title = title;
    item.append(el('span', { className: 'menu-label', textContent: label }));
    if (chip) item.append(el('span', { className: `menu-chip${warn ? ' warn' : ''}`, textContent: chip }));
    item.append(el('span', { className: 'menu-gap' }));
    if (hint) item.append(el('span', { className: 'menu-hint', textContent: hint }));
    if (after) item.append(after);
    item.onclick = onClick;
    if (onHover) item.onpointerenter = onHover;
    return item;
  }

  const checkMark = () => el('span', { className: 'menu-check', textContent: '✓' });
  const arrow = () => el('span', { className: 'menu-arrow', textContent: '›' });

  function pickModel(item) {
    select(item.provider, item.model);
    close();
  }

  function effortPanel() {
    const settings = getSettings();
    const panel = el('div', { className: 'menu-panel flyout' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Effort');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-note', textContent: 'More effort is more thorough, but slower and uses limits faster.' }));
    for (const effort of EFFORTS) {
      panel.append(row({
        label: effort.label, chip: effort.chip, warn: effort.warn, role: 'menuitemradio', checked: settings.effort === effort.id,
        after: settings.effort === effort.id ? checkMark() : null,
        onClick: async () => { await updateSettings({ effort: effort.id }); render(); focusIn(flyoutEl()); },
      }));
    }
    return panel;
  }

  // "openrouter/meta-llama/llama-3.3-70b-instruct:free" reads as "llama-3.3-70b-instruct".
  const shortOmni = (id) => id.split('/').at(-1).replace(/:free$/, '');

  function omniPanel() {
    const panel = el('div', { className: 'menu-panel flyout scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'OmniRoute models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'OmniRoute' }));
    for (const model of provider('omniroute').models) {
      const item = { provider: 'omniroute', model };
      panel.append(row({
        label: shortOmni(model), title: model, chip: model.includes('/') ? null : 'Combo', role: 'menuitemradio', checked: isCurrent(item),
        after: isCurrent(item) ? checkMark() : null, onClick: () => pickModel(item),
      }));
    }
    panel.append(el('p', { className: 'menu-note', textContent: 'Free models and your combos only. A combo falls back by itself.' }));
    return panel;
  }

  // Codex: one row per family (its newest version), older versions under More.
  function codexPanel() {
    const p = provider('codex');
    const panel = el('div', { className: 'menu-panel flyout scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Codex models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'Codex' }));
    const add = (model, label) => {
      const item = { provider: 'codex', model };
      panel.append(row({ label, title: model, role: 'menuitemradio', checked: isCurrent(item), after: isCurrent(item) ? checkMark() : null, onClick: () => pickModel(item) }));
    };
    const families = codexFamilies(p);
    for (const f of families) add(f.models[0], f.name);
    const older = families.flatMap((f) => f.models.slice(1).map((m) => ({ f, m })));
    if (older.length) {
      panel.append(el('p', { className: 'menu-heading', textContent: 'More' }));
      for (const { m } of older) add(m, prettyModel(m));
    }
    panel.append(el('p', { className: 'menu-note', textContent: 'Your Codex plan, through OmniRoute. The Effort setting picks the variant (for example gpt-6.2-astra-max).' }));
    return panel;
  }

  // Antigravity: one row per family (its newest version, name only), older versions under More — same pattern as Codex.
  function antigravityPanel() {
    const p = provider('antigravity');
    if (!p?.models?.length) return null;
    const panel = el('div', { className: 'menu-panel flyout scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Antigravity models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'Antigravity' }));
    const sel = getSelection();
    const isAgCurrent = (model) => {
      if (sel.provider !== 'antigravity') return false;
      const curBase = String(sel.model ?? '').replace(/-(low|medium|high|xhigh|max)$/, '');
      return curBase === model;
    };
    const add = (model, label) => {
      const item = { provider: 'antigravity', model };
      panel.append(row({
        label, title: model, role: 'menuitemradio', checked: isAgCurrent(model),
        after: isAgCurrent(model) ? checkMark() : null, onClick: () => pickModel(item),
      }));
    };
    const families = p.families ?? [];
    if (families.length) {
      for (const f of families) add(f.models[0], f.name);
      const older = families.flatMap((f) => f.models.slice(1));
      if (older.length) {
        panel.append(el('p', { className: 'menu-heading', textContent: 'More' }));
        for (const m of older) add(m, prettyModel(m));
      }
    } else {
      for (const model of p.models) add(model, prettyModel(model));
    }
    panel.append(el('p', { className: 'menu-note', textContent: 'Your Google Antigravity account, directly through agy CLI. The Effort setting picks the variant (for example gemini-4-hydrogen-high).' }));
    return panel;
  }

  function apiPanel(id) {
    const p = provider(id);
    if (!p) return null;
    const panel = el('div', { className: 'menu-panel flyout scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', `${p.name} models`);
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: p.name }));
    for (const model of p.models) {
      const item = { provider: id, model };
      panel.append(row({
        label: prettyModel(model), title: model, role: 'menuitemradio', checked: isCurrent(item),
        after: isCurrent(item) ? checkMark() : null, onClick: () => pickModel(item),
      }));
    }
    panel.append(el('p', { className: 'menu-note', textContent: `Billed to your ${p.name} account.${p.reason ? ` ${p.reason}` : ''}` }));
    return panel;
  }

  const flyoutEl = () => menu.querySelector('.flyout');

  // Hovering past a row on the way to an open panel shouldn't switch it, so wait a moment.
  function hoverFlyout(name) {
    clearTimeout(hoverTimer);
    if (ignoreHover || flyout === name) return;
    if (!flyout) return openFlyoutQuiet(name);
    hoverTimer = setTimeout(() => { if (isOpen()) openFlyoutQuiet(name); }, 120);
  }

  function openFlyout(name) {
    flyout = name;
    render();
    focusIn(name ? flyoutEl() : menu.querySelector('.menu-panel.main'));
  }

  function focusIn(panel) {
    const items = focusable(panel);
    (items.find((i) => i.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
  }

  const focusable = (panel) => (panel ? [...panel.querySelectorAll('button:not([disabled])')].filter((b) => b.offsetParent !== null) : []);

  function render() {
    const settings = getSettings();
    const sel = getSelection();
    const main = el('div', { className: 'menu-panel main' });
    main.setAttribute('role', 'menu');
    main.setAttribute('aria-label', 'Model');

    const claude = provider('claude');
    if (claude && !claude.available) main.append(el('p', { className: 'menu-note', textContent: `Claude: ${claude.reason}` }));
    quickModels().forEach((item, index) => {
      main.append(row({
        label: prettyModel(item.model), role: 'menuitemradio', checked: isCurrent(item),
        chip: item.provider === 'auto' ? 'By difficulty' : null,
        title: item.provider === 'auto' ? 'Each message goes to the model that fits it. Set the lists in Settings, Models.' : item.model,
        disabled: !provider(item.provider).available,
        after: isCurrent(item) ? checkMark() : el('span', { className: 'menu-digit', textContent: String(index + 1) }),
        onClick: () => pickModel(item), onHover: () => hoverFlyout(null),
      }));
    });
    main.append(el('div', { className: 'menu-sep' }));
    // OmniRoute's free models and combos, in a panel of their own, once its key works.
    const omni = provider('omniroute');
    if (omni?.available && omni.models.length) {
      const current = sel.provider === 'omniroute' ? sel.model : null;
      main.append(row({
        label: 'OmniRoute', title: 'Free models and combos', after: arrow(), popup: 'omniroute',
        hint: current ? `${shortOmni(current)} ✓` : `${omni.models.length} free`,
        onClick: () => openFlyout('omniroute'), onHover: () => hoverFlyout('omniroute'),
      }));
    }

    // Codex, as its own row.
    const cx = provider('codex');
    if (cx?.available && cx.models?.length) {
      const current = sel.provider === 'codex' ? sel.model : null;
      main.append(row({
        label: 'Codex', title: 'Your Codex plan, through OmniRoute', after: arrow(), popup: 'codex',
        hint: current ? `${prettyModel(current)} ✓` : `${codexFamilies(cx).length} models`,
        onClick: () => openFlyout('codex'), onHover: () => hoverFlyout('codex'),
      }));
    }

    // Antigravity (Gemini), directly through the signed-in agy CLI.
    const ag = provider('antigravity');
    if (ag?.available && ag.models?.length) {
      const current = sel.provider === 'antigravity' ? sel.model : null;
      main.append(row({
        label: 'Antigravity', title: 'Your Google Antigravity account, directly through agy CLI', after: arrow(), popup: 'antigravity',
        hint: current ? `${prettyModel(current)} ✓` : `${ag.models.length} model${ag.models.length === 1 ? '' : 's'}`,
        onClick: () => openFlyout('antigravity'), onHover: () => hoverFlyout('antigravity'),
      }));
    }

    for (const p of getProviders().filter((p) => p.id.startsWith('api-') && p.available && p.models.length)) {
      const current = sel.provider === p.id ? sel.model : null;
      main.append(row({
        label: p.name, title: `${p.name} models`, after: arrow(), popup: `prov:${p.id}`,
        hint: current ? `${prettyModel(current)} ✓` : `${p.models.length} model${p.models.length === 1 ? '' : 's'}`,
        onClick: () => openFlyout(`prov:${p.id}`), onHover: () => hoverFlyout(`prov:${p.id}`),
      }));
    }

    main.append(el('div', { className: 'menu-sep' }));
    main.append(row({
      label: 'Effort', hint: effortLabel(effectiveEffort(sel.provider, settings.effort)), after: arrow(), popup: 'effort',
      onClick: () => openFlyout('effort'), onHover: () => hoverFlyout('effort'),
    }));

    main.append(el('div', { className: 'menu-sep' }));
    main.append(el('p', { className: 'menu-heading', textContent: 'Fast mode' }));
    const fastAllowed = sel.model === FAST_MODEL;
    const knob = el('span', { className: `switch${settings.fast && fastAllowed ? ' on' : ''}` });
    main.append(row({
      label: 'Enable fast mode', role: 'menuitemcheckbox', checked: settings.fast && fastAllowed, disabled: !fastAllowed,
      hint: fastAllowed ? null : 'Opus 5.5 only', after: knob,
      onClick: async (e) => {
        const target = e.currentTarget;
        await updateSettings({ fast: !settings.fast });
        render();
        menu.querySelector('[role="menuitemcheckbox"]')?.focus() ?? target.focus();
      },
      onHover: () => hoverFlyout(null),
    }));

    main.append(el('div', { className: 'menu-sep' }));
    const usageRow = row({
      label: 'Usage', hint: usageHint(),
      onClick: () => { close(); openSettings('Usage'); }, onHover: () => hoverFlyout(null),
    });
    usageRow.dataset.usage = '';
    main.append(usageRow);
    main.append(row({ label: 'Settings…', onClick: () => { close(); openSettings(); }, onHover: () => hoverFlyout(null) }));

    menu.replaceChildren(main);
    if (flyout) {
      const panel = flyout === 'effort' ? effortPanel() : flyout === 'omniroute' ? omniPanel() : flyout === 'codex' ? codexPanel() : flyout === 'antigravity' ? antigravityPanel() : flyout.startsWith('prov:') ? apiPanel(flyout.slice(5)) : null;
      if (panel) {
        panel.onpointerenter = () => clearTimeout(hoverTimer);
        menu.append(panel);
      }
    }
    refreshButton();
  }

  // Hover opens a panel without moving keyboard focus.
  function openFlyoutQuiet(name) {
    if (flyout === name) return;
    flyout = name;
    const focusedLabel = document.activeElement?.closest?.('.menu-panel.main') ? document.activeElement.querySelector('.menu-label')?.textContent : null;
    render();
    if (focusedLabel) {
      [...menu.querySelectorAll('.menu-panel.main .menu-row')].find((r) => r.querySelector('.menu-label')?.textContent === focusedLabel)?.focus();
    }
  }

  function refreshButton() {
    const settings = getSettings();
    const sel = getSelection();
    button.replaceChildren(
      el('span', { className: 'model-name', textContent: sel.model ? prettyModel(sel.model) : 'No model' }),
      el('span', { className: 'model-effort', textContent: effortLabel(effectiveEffort(sel.provider, settings.effort)) }),
      ...(settings.fast && sel.model === FAST_MODEL ? [el('span', { className: 'model-fast', textContent: '⚡', title: 'Fast mode on' })] : []),
    );
  }

  const isOpen = () => !menu.hidden;

  function open() {
    flyout = null;
    ignoreHover = false;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    render();
    focusIn(menu.querySelector('.menu-panel.main'));
    // Update the figure in place, as redrawing the menu would lose the keyboard focus.
    loadUsage?.().then(() => {
      const hint = menu.querySelector('[data-usage] .menu-hint');
      if (hint) hint.textContent = usageHint();
    }).catch((err) => console.warn('Could not refresh menu usage:', err?.message ?? err));
  }

  function close() {
    if (!isOpen()) return;
    clearTimeout(hoverTimer);
    menu.hidden = true;
    flyout = null;
    button.setAttribute('aria-expanded', 'false');
    onClose?.();
  }

  button.onclick = () => (isOpen() ? close() : open());

  document.addEventListener('pointerdown', (e) => {
    if (isOpen() && !menu.contains(e.target) && !button.contains(e.target)) close();
  }, true);

  // On the document, because redrawing the menu on hover can drop focus to the page.
  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    const inFlyout = !!document.activeElement?.closest?.('.flyout');
    const panel = inFlyout ? flyoutEl() : menu.querySelector('.menu-panel.main');
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      ignoreHover = true;
      clearTimeout(hoverTimer);
      if (flyout) openFlyout(null);
      else close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = focusable(panel);
      const at = items.indexOf(document.activeElement);
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowLeft' && !inFlyout) {
      // The sub-menus open to the left.
      const name = document.activeElement?.dataset?.flyout;
      if (name) { e.preventDefault(); openFlyout(name); }
    } else if (e.key === 'ArrowRight' && inFlyout) {
      e.preventDefault();
      openFlyout(null);
    } else if (/^[1-9]$/.test(e.key) && !inFlyout) {
      const item = quickModels()[Number(e.key) - 1];
      if (item && provider(item.provider).available) {
        e.preventDefault();
        pickModel(item);
      }
    }
  });

  return { open, close, isOpen, refresh: () => (isOpen() ? render() : refreshButton()) };
}
