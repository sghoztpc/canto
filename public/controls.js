// The model menu beside the composer, and the settings window.
// Everything here is built with textContent, so nothing a model returns can inject markup.

import { contextCard, limitCard, providersCard } from './usage-view.js';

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

// Gemini means "the twins", so its models are named after stars in that constellation:
// Pollux, its brightest star, for Pro; its twin Castor for Flash; Alhena for Flash Lite;
// and Wasat for the experimental Argon line. Only the display name changes. Requests use
// the real model id, which shows when you hover over a name.
const GEMINI_STARS = [[/flash-lite/, 'Alhena'], [/flash/, 'Castor'], [/pro/, 'Pollux'], [/argon/, 'Wasat']];

export function prettyModel(id) {
  id = String(id);
  if (CLAUDE_NAMES[id]) return CLAUDE_NAMES[id];
  if (id === 'auto') return 'Auto';
  const codex = /^gpt-(\d+(?:\.\d+)*)-(astra|sol|terra|luna)$/.exec(id); // A Codex model: gpt-6.2-astra reads "Astra 6.2".
  if (codex) return `${codex[2][0].toUpperCase()}${codex[2].slice(1)} ${codex[1]}`;
  if (id.includes('/')) return id.split('/').at(-1).replace(/:free$/, ''); // An OmniRoute model.
  const star = id.startsWith('gemini-') && GEMINI_STARS.find(([pattern]) => pattern.test(id))?.[1];
  if (star) {
    const version = id.match(/^gemini-(\d+(?:\.\d+)?)-/)?.[1];
    return [star, version, id.endsWith('-preview') ? 'Preview' : null].filter(Boolean).join(' ');
  }
  return id.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

const STAR_KINDS = { Alhena: 'Flash Lite', Castor: 'Flash', Pollux: 'Pro', Wasat: 'Argon' };

// One group per star, with its versions newest first. "Latest" is whichever version Google
// currently points that name at, and a preview sorts just after its stable release.
export function geminiGroups(models) {
  const groups = new Map();
  for (const id of models) {
    const name = GEMINI_STARS.find(([pattern]) => pattern.test(id))?.[1] ?? prettyModel(id);
    const version = id.match(/^gemini-(\d+(?:\.\d+)?)-/)?.[1];
    const preview = id.endsWith('-preview');
    const label = [version ?? (id.endsWith('-latest') ? 'Latest' : null), preview ? 'Preview' : null].filter(Boolean).join(' ') || prettyModel(id);
    if (!groups.has(name)) groups.set(name, { name, kind: STAR_KINDS[name] ?? null, versions: [] });
    groups.get(name).versions.push({ id, label, rank: id.endsWith('-latest') ? Infinity : Number(version ?? 0), preview });
  }
  const order = Object.keys(STAR_KINDS);
  const place = (name) => (order.includes(name) ? order.indexOf(name) : order.length);
  for (const group of groups.values()) group.versions.sort((a, b) => b.rank - a.rank || a.preview - b.preview);
  return [...groups.values()].sort((a, b) => place(a.name) - place(b.name));
}

// What to warn about, from how the model behaved the last time it was tried.
export function modelCaution(health) {
  switch (health?.status) {
    case 'slow': return { chip: '⚠ Slow', title: `Took ${(health.ms / 1000).toFixed(1)} s to start the last time it was tried.` };
    case 'busy': return { chip: '⚠ Busy', title: 'Google said this model was overloaded the last time it was tried. It may fail or take several tries.' };
    case 'silent': return { chip: '⚠ May stall', title: 'This model did not answer in time the last time it was tried.' };
    case 'limited': return { chip: '⚠ Rate limited', title: 'You hit a limit on this model the last time it was tried. Wait a little, or choose another.' };
    default: return null;
  }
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

function formatAgo(at, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} hr ago` : `${Math.floor(hours / 24)} d ago`;
}

const formatTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n));

const EFFORTS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium', chip: 'Recommended' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra' },
  { id: 'max', label: 'Max', chip: '⚠ Uses limits much faster', warn: true },
];
// The families of the Codex provider as the server listed them: [{ name, models: newest first }].
export const codexFamilies = (p) => p?.families ?? [];
export const effortLabel = (id) => EFFORTS.find((e) => e.id === id)?.label ?? id;

// Gemini tops out at its "high" thinking level.
export function effectiveEffort(provider, effort) {
  if (provider === 'auto') return null; // Auto picks the effort per message.
  if (provider === 'omniroute' || provider?.startsWith?.('api-')) return effort === 'xhigh' || effort === 'max' ? 'high' : effort;
  return provider === 'gemini' && (effort === 'xhigh' || effort === 'max') ? 'high' : effort;
}

// ---------------------------------------------------------------- model menu

export function createModelMenu({ button, menu, getProviders, getSelection, select, getSettings, updateSettings, openSettings, getUsage, loadUsage, onClose }) {
  let flyout = null; // 'effort', 'group:<star name>' or null.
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

  const provider =(id) => getProviders().find((p) => p.id === id);

  const groups = () => {
    const gemini = provider('gemini');
    return gemini?.available ? geminiGroups(gemini.models) : [];
  };

  // The models that get their own row and number key. A star with several versions gets a
  // row that opens them instead.
  function quickModels() {
    const list = provider('auto') ? [{ provider: 'auto', model: 'auto' }] : [];
    const claude = provider('claude');
    for (const model of QUICK_CLAUDE) {
      if (claude?.models.includes(model)) list.push({ provider: 'claude', model });
    }
    for (const group of groups()) {
      if (group.versions.length === 1) list.push({ provider: 'gemini', model: group.versions[0].id });
    }
    return list;
  }

  function usageHint() {
    const usage = getUsage();
    if (getSelection().provider === 'gemini') return `${usage?.gemini?.requests ?? 0} today`;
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
    const sel = getSelection();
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
    if (sel.provider === 'gemini') {
      panel.append(el('p', { className: 'menu-note', textContent: 'On Gemini, Extra and Max work like High.' }));
    }
    return panel;
  }

  function versionsPanel(group) {
    const panel = el('div', { className: 'menu-panel flyout scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', `${group.name} versions`);
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: group.kind ? `${group.name}: Gemini ${group.kind}` : group.name }));
    const health = provider('gemini')?.modelHealth ?? {};
    let warned = false;
    for (const version of group.versions) {
      const item = { provider: 'gemini', model: version.id };
      const caution = modelCaution(health[version.id]);
      warned ||= !!caution;
      panel.append(row({
        label: version.label, title: caution ? `${version.id}. ${caution.title}` : version.id,
        chip: caution?.chip, warn: !!caution, role: 'menuitemradio', checked: isCurrent(item),
        after: isCurrent(item) ? checkMark() : null, onClick: () => pickModel(item),
      }));
    }
    panel.append(el('p', { className: 'menu-note', textContent: `${warned ? '⚠ shows how a version behaved last time. ' : ''}Only versions your key can use.` }));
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
    const gemini = provider('gemini');
    if (gemini && !gemini.available) main.append(el('p', { className: 'menu-note', textContent: `Gemini: ${gemini.reason}` }));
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
    for (const group of groups()) {
      if (group.versions.length === 1) continue;
      const name = `group:${group.name}`;
      const current = sel.provider === 'gemini' ? group.versions.find((v) => v.id === sel.model) : null;
      main.append(row({
        label: group.name, title: group.kind ? `Gemini ${group.kind}` : null, after: arrow(), popup: name,
        hint: current ? `${current.label} ✓` : null,
        onClick: () => openFlyout(name), onHover: () => hoverFlyout(name),
      }));
    }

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
      const group = flyout === 'effort' ? null : groups().find((g) => `group:${g.name}` === flyout);
      const panel = group ? versionsPanel(group) : flyout === 'effort' ? effortPanel() : flyout === 'omniroute' ? omniPanel() : flyout === 'codex' ? codexPanel() : flyout.startsWith('prov:') ? apiPanel(flyout.slice(5)) : null;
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
    }).catch(() => {});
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

// ---------------------------------------------------------------- settings window

export function createSettings({ dialog, getProviders, getSettings, updateSettings, getThemes, getDataFolder, exportChats, extras }) {
  const SECTIONS = ['General', 'Appearance', 'Models', 'Usage', 'Tools', 'About'];
  // Older names for sections that moved, for the places that still open them by name.
  const MOVED = { Customize: 'General', Folders: 'General', Plugins: 'Tools', Learning: 'Tools', Data: 'About', 'Agents & skills': 'Tools', Connectors: 'Tools' };
  let current = 'General';
  let editing = null; // The model list whose chips are open for editing.
  let advancedOpen = false;
  const keyOpen = new Set(); // API providers whose key box is open (Change key).

  function meter(label, percent, detail) {
    const bar = el('div', { className: `usage-fill${percent >= 80 ? ' high' : ''}` });
    bar.style.width = `${Math.min(100, percent)}%`;
    const track = el('div', { className: 'usage-track' }, bar);
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', label);
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.setAttribute('aria-valuenow', String(percent));
    return el('div', { className: 'usage-meter' },
      el('div', { className: 'usage-line' }, el('span', { className: 'set-label', textContent: label }), el('span', { className: 'usage-value', textContent: `${percent}% used` })),
      track,
      el('div', { className: 'set-desc', textContent: detail }));
  }

  function usagePane() {
    const usage = extras.getUsage();
    const status = el('span', { className: 'set-status' });
    const refresh = el('button', {
      type: 'button', className: 'btn', textContent: 'Refresh',
      onclick: async () => {
        refresh.disabled = true;
        refresh.textContent = 'Checking…';
        status.textContent = '';
        try {
          await extras.refreshUsage();
          render();
        } catch (err) {
          refresh.disabled = false;
          refresh.textContent = 'Refresh';
          status.textContent = err.message;
        }
      },
    });
    const windows = usage?.claude?.windows ?? [];
    // The same parts as the title bar's usage panel: bars with a pace tick, a forecast, a chart.
    const samples = extras.getUsageHistory();
    const context = el('div', {}, contextCard(undefined));
    extras.getContext().then((info) => context.replaceChildren(contextCard(info))).catch(() => context.replaceChildren(contextCard(null)));
    return [
      heading('Claude plan limits'),
      el('p', { className: 'set-desc set-intro', textContent: 'Your whole Claude account, including Claude Desktop and Claude Code.' }),
      card(
        ...(windows.length
          ? windows.map((w) => limitCard(w, { samples }))
          : [el('p', { className: 'set-desc', textContent: 'No figures yet. Send a message or press Refresh.' })]),
        field(
          usage?.claude ? `Last updated ${formatAgo(usage.claude.updated)}` : 'Not checked yet',
          'Refresh sends one tiny Haiku message.',
          controlsRow(status, refresh),
        )),
      heading('This chat'),
      card(context),
      // The other models: OmniRoute's quota per account, Groq's limits, DeepSeek's balance, and the
      // no-key free ones. (Gemini only grades now, so it is not measured here.)
      ...((() => { const other = providersCard(usage?.providers ?? []); return other ? [heading('Other models'), card(other)] : []; })()),
    ];
  }

  // Skills and commands installed for Claude Code, read from where Claude Code keeps them.
  function claudeSkillRows() {
    const skills = extras.getSkills();
    const status = el('span', { className: 'set-desc' });
    const rescan = el('button', {
      type: 'button', className: 'btn', textContent: 'Import again',
      onclick: async () => {
        rescan.disabled = true;
        status.textContent = 'Looking…';
        try { await extras.rescanSkills(); render(); } catch (err) { status.textContent = err.message; rescan.disabled = false; }
      },
    });
    const total = skills?.groups.reduce((n, g) => n + g.count, 0) ?? 0;
    return [
      el('h3', { className: 'usage-heading', textContent: 'From Claude Code' }),
      el('p', { className: 'set-desc set-intro', textContent: `${total} skills and commands from Claude Code, each a slash command here. Some may not fully work in Canto.` }),
      ...(skills?.groups ?? []).map((g) => field(g.name, `${g.count} ${g.count === 1 ? 'command' : 'commands'}`, switchFor(`Use ${g.name}`, g.enabled, (on) => extras.toggleSkillGroup(g.name, on)))),
      field(skills?.scanned ? `Last looked ${new Date(skills.scanned).toLocaleString()}` : 'Not looked yet', 'Checked at startup.', controlsRow(status, rescan)),
    ];
  }

  const showSection = (name) => {
    current = name;
    render();
    if (name === 'Usage') Promise.all([extras.loadUsage(), extras.loadUsageHistory()]).then(() => { if (dialog.open && current === 'Usage') render(); }).catch(() => {});
    if (name === 'Models') extras.loadProviderList().then(() => { if (dialog.open && current === 'Models') render(); }).catch(() => {});
  };

  // A small add form. onSubmit returns nothing on success, or throws with a message.
  function addForm(title, inputs, buttonLabel, onSubmit) {
    const error = el('p', { className: 'panel-error', hidden: true });
    const fields = inputs.map(({ name, label, placeholder, multiline }) => {
      const control = el(multiline ? 'textarea' : 'input', { name, placeholder, className: 'set-input', spellcheck: false, autocomplete: 'off', ...(multiline ? { rows: 3 } : {}) });
      return el('label', { className: 'set-field' }, el('span', { textContent: label }), control);
    });
    const form = el('form', { className: 'set-form' }, el('div', { className: 'set-label', textContent: title }), ...fields, error, el('button', { type: 'submit', className: 'btn solid', textContent: buttonLabel }));
    form.onsubmit = async (e) => {
      e.preventDefault();
      error.hidden = true;
      try {
        await onSubmit(Object.fromEntries(new FormData(form)));
        render();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    };
    return form;
  }

  const removeButton = (label, onClick) => {
    const button = el('button', { type: 'button', className: 'btn', textContent: 'Remove' });
    button.setAttribute('aria-label', `Remove ${label}`);
    button.onclick = async () => { await onClick(); render(); };
    return button;
  };

  const switchFor = (label, checked, onChange) => {
    const input = el('input', { type: 'checkbox', className: 'set-switch', checked });
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', label);
    input.onchange = async () => { await onChange(input.checked); render(); };
    return input;
  };

  const controlsRow = (...children) => el('div', { className: 'set-controls' }, ...children);

  function field(label, description, control) {
    const text = el('div', { className: 'set-text' }, el('div', { className: 'set-label', textContent: label }));
    if (description) text.append(el('div', { className: 'set-desc', textContent: description }));
    return el('div', { className: 'set-row' }, text, control);
  }

  // The key is typed here and sent to Canto's own server, which keeps it and never sends it back.
  function omniKeyField() {
    const input = el('input', { type: 'password', className: 'set-input', autocomplete: 'off', spellcheck: false, placeholder: 'Paste the key from OmniRoute, API Keys' });
    input.setAttribute('aria-label', 'OmniRoute API key');
    const status = el('span', { className: 'set-desc' });
    const save = el('button', { type: 'button', className: 'btn', textContent: 'Save' });
    const clear = el('button', { type: 'button', className: 'btn', textContent: 'Remove', hidden: true });
    const show = (hasKey) => { clear.hidden = !hasKey; input.placeholder = hasKey ? 'A key is saved. Paste a new one to replace it.' : 'Paste the key from OmniRoute, API Keys'; };
    extras.getOmniRouteKey().then((r) => show(r.hasKey)).catch(() => {});
    const store = async (value) => {
      save.disabled = clear.disabled = true;
      status.textContent = 'Checking…';
      try {
        const r = await extras.saveOmniRouteKey(value);
        input.value = '';
        show(r.hasKey);
        render();
      } catch (err) {
        status.textContent = err.message;
      } finally {
        save.disabled = clear.disabled = false;
      }
    };
    save.onclick = () => input.value.trim() && store(input.value.trim());
    clear.onclick = () => store('');
    return field('OmniRoute API key', 'Make one in the OmniRoute dashboard, under API Keys.',
      el('div', { className: 'set-inline' }, input, save, clear, status));
  }

  // ---- Team

  const team = () => getSettings().team;
  const saveTeam = (changes) => updateSettings({ team: { ...team(), ...changes } });
  const providerName = (id) => getProviders().find((p) => p.id === id)?.name ?? id.replace(/^api-/, '');

  // Every "provider:model" there is, for the pickers. "auto" picks a provider's best model at
  // the time, which suits lists that change. A provider not set up yet can still be chosen,
  // so the team can be planned before a key is added.
  function modelOptions({ auto = true, current = [] } = {}) {
    const options = [];
    for (const p of getProviders()) {
      if (p.id === 'auto') continue;
      const ready = p.available ? '' : ' (not set up)';
      if (auto && p.id !== 'claude') options.push([`${p.id}:auto`, `${p.name}: best available${ready}`]);
      for (const m of p.models ?? []) options.push([`${p.id}:${m}`, `${p.name}: ${prettyModel(m)}${ready}`]);
    }
    for (const entry of current) {
      if (!options.some(([v]) => v === entry)) options.push([entry, `${providerName(entry.split(':')[0])}: ${entry.slice(entry.indexOf(':') + 1)} (not offered now)`]);
    }
    return options;
  }

  const picker = (value, options, label, onChange) => {
    const select = el('select', { className: 'set-select' });
    select.setAttribute('aria-label', label);
    for (const [v, text] of options) select.append(el('option', { value: v, textContent: text }));
    select.value = value;
    select.onchange = () => onChange(select.value);
    return select;
  };

  function mainPicker() {
    const value = team().main;
    return field('Main agent', 'New chats start here. Auto picks a model by difficulty.',
      picker(value, [['auto:auto', 'Auto: pick by difficulty'], ...modelOptions({ auto: false, current: value === 'auto:auto' ? [] : [value] })], 'Main agent', (main) => saveTeam({ main })));
  }

  // The editor under a list's chips: one picker per model, with move and remove buttons.
  function chainList(role, label) {
    const list = team()[role];
    const set = (next) => saveTeam({ [role]: next });
    const options = modelOptions({ current: list });
    const rows = list.map((entry, i) => {
      const small = (text, title, disabled, onclick) => {
        const b = el('button', { type: 'button', className: 'btn chain-btn', textContent: text, title, disabled, onclick });
        b.setAttribute('aria-label', title);
        return b;
      };
      return el('div', { className: 'chain-row' },
        el('span', { className: 'chain-num', textContent: String(i + 1) }),
        picker(entry, options, `${label} ${i + 1}`, (value) => set(list.map((e, j) => (j === i ? value : e)))),
        small('↑', 'Try earlier', i === 0, () => set(list.map((e, j) => (j === i - 1 ? list[i] : j === i ? list[i - 1] : e)))),
        small('↓', 'Try later', i === list.length - 1, () => set(list.map((e, j) => (j === i + 1 ? list[i] : j === i ? list[i + 1] : e)))),
        small('×', 'Remove', list.length === 1, () => set(list.filter((_, j) => j !== i))));
    });
    const add = el('button', {
      type: 'button', className: 'btn', textContent: 'Add a model', disabled: list.length >= 12,
      onclick: () => { const next = options.find(([v]) => !list.includes(v)); if (next) set([...list, next[0]]); },
    });
    return el('div', { className: 'chain-list' }, ...rows, add);
  }

  // A short name for a chip: "Sonnet 5.5" for Claude, the provider's name for the rest. The
  // full "provider: model" shows when you hover.
  const chipName = (entry) => {
    const at = entry.indexOf(':');
    const provider = entry.slice(0, at);
    const model = entry.slice(at + 1);
    return provider === 'claude' && model !== 'auto' ? prettyModel(model) : providerName(provider);
  };
  const chipTitle = (entry) => {
    const at = entry.indexOf(':');
    return `${providerName(entry.slice(0, at))}: ${prettyModel(entry.slice(at + 1))}`;
  };

  // A list of models as small chips, tried from the left: Sonnet → DeepSeek → Gemini. Clicking
  // a chip opens the editor for that list underneath.
  function chainRow(role, label, description) {
    const open = editing === role;
    const chips = el('div', { className: 'chips' });
    team()[role].forEach((entry, i) => {
      if (i) chips.append(el('span', { className: 'chip-arrow', textContent: '→' }));
      const chip = el('button', {
        type: 'button', className: `chip${open ? ' on' : ''}`, textContent: chipName(entry), title: `${chipTitle(entry)}. Click to edit this list.`,
        onclick: () => { editing = open ? null : role; render(); },
      });
      chip.setAttribute('aria-expanded', String(open));
      chips.append(chip);
    });
    const row = el('div', { className: 'set-row chip-row' },
      el('div', { className: 'set-text' }, el('div', { className: 'set-label', textContent: label }), el('div', { className: 'set-desc', textContent: `${description} Tried from the left.` })),
      chips);
    return open ? [row, el('div', { className: 'set-edit' }, chainList(role, label))] : [row];
  }

  // ---- Crews: the workers team mode picks from, one list per kind of job

  const CREW_ROWS = [
    ['research', 'Research', 'Searching the web and comparing what it finds.'],
    ['reading', 'Reading', 'Reading pages, files and videos.'],
    ['code', 'Code', 'Looking into and writing code.'],
    ['writing', 'Writing', 'Drafting and rewriting text.'],
  ];
  let addingCrew = null; // The crew whose "+" picker is open.
  const crewList = (job) => getSettings().crews?.[job] ?? [];
  const saveCrew = (job, list) => updateSettings({ crews: { ...getSettings().crews, [job]: list } });
  const crewChipName = (entry) => {
    const at = entry.indexOf(':');
    const model = entry.slice(at + 1);
    const provider = providerName(entry.slice(0, at)).replace(/\s*\(.*\)$/, '');
    // "DeepSeek" + "deepseek-flash" is "DeepSeek Flash", not "DeepSeek Deepseek Flash".
    const name = prettyModel(model).replace(new RegExp(`^${provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'i'), '');
    return `${provider}${model === 'auto' || !name ? '' : ` ${name}`}`;
  };

  function crewRow(job, label, description) {
    const list = crewList(job);
    const chips = el('div', { className: 'chips crew-chips' });
    const move = (from, to) => {
      if (!Number.isInteger(from) || from === to || to < 0 || to >= list.length || from < 0 || from >= list.length) return;
      const next = [...list];
      next.splice(to, 0, next.splice(from, 1)[0]);
      saveCrew(job, next);
    };
    const small = (text, title, disabled, onclick) => {
      const b = el('button', { type: 'button', className: 'crew-btn', textContent: text, title, disabled, onclick });
      b.setAttribute('aria-label', `${title}: ${label}`);
      return b;
    };
    list.forEach((entry, i) => {
      const chip = el('span', { className: 'chip crew-chip', draggable: true, title: `${chipTitle(entry)}. Drag to reorder.` },
        small('←', 'Move earlier', i === 0, () => move(i, i - 1)),
        el('span', { className: 'crew-name', textContent: crewChipName(entry) }),
        small('→', 'Move later', i === list.length - 1, () => move(i, i + 1)),
        small('×', 'Remove', false, () => saveCrew(job, list.filter((_, j) => j !== i))));
      chip.ondragstart = (e) => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; chip.classList.add('drag'); };
      chip.ondragend = () => chip.classList.remove('drag');
      chip.ondragover = (e) => e.preventDefault();
      chip.ondrop = (e) => { e.preventDefault(); move(Number(e.dataTransfer.getData('text/plain')), i); };
      chips.append(chip);
    });
    if (addingCrew === job) {
      // Never Claude (the lead) or Gemini (weak with tools).
      const options = modelOptions().filter(([v]) => !/^(claude|gemini|auto):/.test(v) && !list.includes(v));
      const select = el('select', { className: 'set-select crew-add' }, el('option', { value: '', textContent: 'Choose a model…' }));
      select.setAttribute('aria-label', `Add a model to ${label}`);
      for (const [v, text] of options) select.append(el('option', { value: v, textContent: text }));
      select.onchange = () => { addingCrew = null; if (select.value) saveCrew(job, [...list, select.value]); else render(); };
      chips.append(select);
    } else {
      chips.append(small('+', 'Add a model', list.length >= 12, () => { addingCrew = job; render(); }));
    }
    return el('div', { className: 'set-row chip-row' },
      el('div', { className: 'set-text' }, el('div', { className: 'set-label', textContent: label }), el('div', { className: 'set-desc', textContent: `${description} Tried from the left.` })),
      chips);
  }

  // The 7 steps Auto chooses from, as one strip: each class with the efforts it runs at.
  const LADDER_STEPS = [
    ['light', 'low', 'small talk, a yes/no, one fact'],
    ['light', 'medium', 'a short question, a definition'],
    ['standard', 'low', 'a small, clear task'],
    ['standard', 'medium', 'everyday coding, writing, explaining'],
    ['standard', 'high', 'a detailed task across a few files'],
    ['heavy', 'medium', 'design, or a hard bug with a clear scope'],
    ['heavy', 'high', 'planning and long reasoning. The top step: Auto never goes past Opus High.'],
  ];
  function ladderStrip() {
    const classes = ['light', 'standard', 'heavy'].map((cls) => el('div', { className: 'strip-class' },
      el('span', { className: 'strip-name', textContent: `${cls[0].toUpperCase()}${cls.slice(1)}` }),
      el('span', { className: 'strip-steps' }, ...LADDER_STEPS.flatMap(([c, effort, use], i) => (c === cls
        ? [el('span', { className: 'strip-step', textContent: effortLabel(effort), title: `Step ${i + 1}: ${use}` })]
        : [])))));
    // Label and one line on top, the strip under them, so the text never squeezes into a column.
    return el('div', { className: 'set-block strip-row' },
      el('div', { className: 'set-label', textContent: 'Auto-switch' }),
      el('div', { className: 'set-desc', textContent: 'Each message gets one of 7 steps. Hover a step to see its use. Plan mode is always the top step.',
        title: 'Clear cases are settled by the words. Unclear ones are graded by the Grader model in Advanced.' }),
      el('div', { className: 'strip' }, ...classes));
  }

  // ---- API providers

  // The small "⋯" menu on a row. Closed by a click elsewhere or Esc (see below).
  const closeMenus = () => dialog.querySelectorAll('.set-menu').forEach((m) => m.remove());
  function kebab(label, items) {
    const wrap = el('span', { className: 'set-menu-wrap' });
    const button = el('button', { type: 'button', className: 'icon set-kebab', textContent: '⋯', title: 'More' });
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-label', `${label}: more`);
    button.onclick = () => {
      const wasOpen = !!wrap.querySelector('.set-menu');
      closeMenus();
      if (wasOpen) return;
      const menu = el('div', { className: 'set-menu' }, ...items.map(([text, run, danger]) => el('button', {
        type: 'button', className: `set-menu-item${danger ? ' danger' : ''}`, textContent: text,
        onclick: async () => { closeMenus(); await run(); },
      })));
      menu.setAttribute('role', 'menu');
      for (const item of menu.children) item.setAttribute('role', 'menuitem');
      wrap.append(menu);
      menu.firstElementChild?.focus();
    };
    wrap.append(button);
    return wrap;
  }

  // ---- Providers: one compact row each, under a small heading. The server builds the list
  // (GET /api/providers); the long description is only the row's tooltip.

  const PROVIDER_GROUPS = [['claude', 'Claude'], ['free', 'Free'], ['paid', 'Paid'], ['grading', 'Grading']];

  function providerKeyBox(p) {
    const id = p.id.replace(/^api-/, '');
    const status = el('span', { className: 'set-desc' });
    const input = el('input', { type: 'password', className: 'set-input', autocomplete: 'off', spellcheck: false, placeholder: p.hasKey ? 'A key is saved. Paste a new one to replace it.' : `Paste your ${p.name} API key` });
    input.setAttribute('aria-label', `${p.name} API key`);
    const busy = async (work) => {
      status.textContent = 'Saving…';
      try { await work(); keyOpen.delete(p.id); render(); } catch (err) { status.textContent = err.message; }
    };
    const save = el('button', { type: 'button', className: 'btn', textContent: 'Save', onclick: () => input.value.trim() && busy(() => extras.updateApiProvider(id, { apiKey: input.value.trim() })) });
    const clear = el('button', { type: 'button', className: 'btn', textContent: 'Remove key', hidden: !p.hasKey, onclick: () => busy(() => extras.updateApiProvider(id, { apiKey: '' })) });
    const cancel = el('button', { type: 'button', className: 'btn', textContent: 'Cancel', onclick: () => { keyOpen.delete(p.id); render(); } });
    const link = p.keyUrl ? el('a', { href: p.keyUrl, target: '_blank', rel: 'noreferrer', textContent: 'Get a key' }) : null;
    return el('div', { className: 'prov-key' }, el('div', { className: 'set-inline' }, input, save, clear, cancel, ...(link ? [link] : []), status));
  }

  function providerRow(p) {
    const items = [];
    if (p.canChangeKey) items.push([p.hasKey ? 'Change key' : 'Add key', () => { keyOpen.add(p.id); render(); }]);
    if (p.canRemove) {
      items.push(['Remove', async () => {
        if (!confirm(`Remove ${p.name}${p.canChangeKey ? ', and its key,' : ''} from Canto?`)) return;
        try { await extras.removeApiProvider(p.id.replace(/^api-/, '')); } catch (err) { alert(err.message); }
        render();
      }, true]);
    }
    const dot = el('span', { className: `prov-dot${p.connected ? ' on' : ''}`, title: p.connected ? 'Connected' : 'Not connected' });
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', p.connected ? 'Connected' : 'Not connected');
    const row = el('div', { className: 'list-row prov-row', title: p.detail || p.name },
      el('span', { className: 'list-name', textContent: p.name }),
      el('span', { className: 'list-fact', textContent: p.fact }),
      dot,
      items.length ? kebab(p.name, items) : el('span', { className: 'set-kebab-gap' }));
    return keyOpen.has(p.id) ? [row, providerKeyBox(p)] : [row];
  }

  function providersList() {
    const list = extras.getProviderList();
    if (!list) return card(el('p', { className: 'set-desc', textContent: 'Loading…' }));
    const groups = PROVIDER_GROUPS.flatMap(([group, label]) => {
      const rows = list.filter((p) => p.group === group);
      return rows.length ? [el('div', { className: 'list-group', textContent: label }), ...rows.flatMap(providerRow)] : [];
    });
    return card(...groups, addApiProvider());
  }

  function addApiProvider() {
    const info = extras.getApiProviders() ?? { providers: [], presets: [] };
    const added = new Set((extras.getProviderList() ?? []).map((p) => p.id.replace(/^api-/, '')));
    const missing = info.presets.filter((pr) => !added.has(pr.id));
    const status = el('span', { className: 'set-desc' });
    const go = async (values) => {
      status.textContent = 'Adding…';
      try { await extras.addApiProvider(values); render(); } catch (err) { status.textContent = err.message; }
    };
    // One dropdown of ready-made providers (no-key ones first), not a row of buttons.
    const pick = el('select', { className: 'set-select' },
      el('option', { value: '', textContent: missing.length ? 'Add a ready-made provider…' : 'All ready-made providers are added' }),
      ...[...missing].sort((x, y) => Number(!!y.keyless) - Number(!!x.keyless)).map((pr) => el('option', { value: pr.id, textContent: `${pr.name}${pr.keyless && !pr.keyOptional ? ' · no key needed' : ''}`, title: pr.note ?? '' })));
    pick.setAttribute('aria-label', 'Add a ready-made provider');
    pick.disabled = !missing.length;
    // A preset that needs more than a key (an account id) asks for it first, in boxes beside the dropdown.
    const extra = el('span', { className: 'set-inline' });
    extra.style.display = 'none'; // Shown only when the chosen preset asks for something.
    pick.onchange = () => {
      const pr = missing.find((x) => x.id === pick.value);
      extra.replaceChildren();
      extra.style.display = 'none';
      if (!pr) return;
      if (!pr.fields?.length) { go({ preset: pr.id }); return; }
      const boxes = pr.fields.map((f) => {
        const input = el('input', { className: 'set-input', placeholder: f.placeholder ?? f.label, spellcheck: false, autocomplete: 'off' });
        input.setAttribute('aria-label', f.label);
        return [f, input];
      });
      extra.style.display = '';
      extra.append(...boxes.map(([, input]) => input), el('button', { type: 'button', className: 'btn', textContent: 'Add', onclick: () => go({ preset: pr.id, fields: Object.fromEntries(boxes.map(([f, input]) => [f.name, input.value])) }) }));
      boxes[0][1].focus();
    };
    const presetButtons = [pick, extra];
    const id = el('input', { className: 'set-input', placeholder: 'id, such as groq', spellcheck: false });
    const name = el('input', { className: 'set-input', placeholder: 'Name, such as Groq', spellcheck: false });
    const base = el('input', { className: 'set-input', placeholder: 'https://api.example.com/v1', spellcheck: false });
    for (const [box, label] of [[id, 'Provider id'], [name, 'Provider name'], [base, 'API address']]) box.setAttribute('aria-label', label);
    const add = el('button', { type: 'button', className: 'btn', textContent: 'Add', onclick: () => go({ id: id.value, name: name.value, baseUrl: base.value }) });
    return field('Add an API provider', 'Any OpenAI-style API, such as DeepSeek, Groq or a server on this PC.',
      el('div', { className: 'set-inline add-api' }, ...presetButtons, id, name, base, add, status));
  }

  function toggle(label, description, key) {
    const input = el('input', { type: 'checkbox', className: 'set-switch', checked: !!getSettings()[key] });
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', label);
    input.onchange = () => updateSettings({ [key]: input.checked });
    return field(label, description, input);
  }

  function choice(label, description, key, options) {
    const select = el('select', { className: 'set-select' });
    select.setAttribute('aria-label', label);
    for (const [value, text] of options) select.append(el('option', { value, textContent: text }));
    select.value = getSettings()[key];
    select.onchange = () => updateSettings({ [key]: select.value });
    return field(label, description, select);
  }

  const heading = (text) => el('h3', { className: 'set-section', textContent: text });
  // Rows grouped in a card. A row can be a list of rows.
  const card = (...rows) => el('div', { className: 'set-card' }, ...rows.flat());

  // The Models section: the main model and the ladder, each class's chain as chips, and the
  // rarely changed things folded away under Advanced.
  function modelsPane() {
    const details = el('details', { className: 'set-advanced', open: advancedOpen });
    details.addEventListener('toggle', () => { advancedOpen = details.open; });
    details.append(
      el('summary', { textContent: 'Advanced' }),
      heading('Grader'),
      card(chainRow('router', 'Grader', 'Grades unclear messages so Auto can pick a class. Fast free models do it.')),
      heading('Providers'),
      providersList(),
      heading('Defaults'),
      card(
        choice('Effort', 'More thorough, but slower and uses limits faster. Above High, only Claude goes further. Auto picks its own.', 'effort', EFFORTS.map((e) => [e.id, e.label])),
        toggle('Fast mode', 'Opus 5.5 only. Otherwise replies run at standard speed.', 'fast')));
    return [
      heading('Main model'),
      card(mainPicker(), ladderStrip()),
      heading('Classes'),
      el('p', { className: 'set-desc set-intro', textContent: 'Each step belongs to a class. A class runs its models from the left; if one fails, the next takes over.' }),
      card(
        chainRow('light', 'Light · steps 1-2', 'Chat and quick questions. Also runs the searcher.'),
        chainRow('standard', 'Standard · steps 3-5', 'Everyday work with tools and files. Also runs fast-worker and qa-reviewer.'),
        chainRow('heavy', 'Heavy · steps 6-7', 'Planning, hard reasoning and Plan mode. Claude plans and checks; fast-worker builds on Standard. Also runs architect and deep-reasoner.')),
      heading('Crews'),
      el('p', { className: 'set-desc set-intro', textContent: 'Team mode picks workers from these lists, one per provider.' }),
      card(...CREW_ROWS.map(([job, label, description]) => crewRow(job, label, description))),
      details,
    ];
  }

  function generalPane() {
    const box = el('textarea', { className: 'set-input', rows: 7, maxLength: 4000, spellcheck: false, value: getSettings().customInstructions ?? '', placeholder: 'Call me Bro. Explain things step by step with examples. I am learning data science.' });
    box.setAttribute('aria-label', 'Personal instructions');
    const saved = el('span', { className: 'set-desc set-saved', textContent: '' });
    const save = el('button', {
      type: 'button', className: 'btn solid', textContent: 'Save',
      onclick: async () => {
        const value = box.value;
        await updateSettings({ customInstructions: value });
        // The window redraws after a save, so confirm on the new copy.
        const fresh = dialog.querySelector('.set-saved');
        if (fresh) fresh.textContent = 'Saved. New replies will follow this.';
      },
    });
    const folders = extras.getFolders();
    const status = el('span', { className: 'set-desc' });
    const copy = el('button', {
      type: 'button', className: 'btn', textContent: 'Copy from Claude Code',
      onclick: async () => {
        copy.disabled = true;
        try { await extras.copyClaudeFolders(); render(); } catch (err) { status.textContent = err.message; copy.disabled = false; }
      },
    });
    return [
      heading('Personal instructions'),
      card(el('div', { className: 'set-block' },
        el('p', { className: 'set-desc set-intro', textContent: 'What the model should know about you. Sent in every chat.' }),
        box,
        el('div', { className: 'set-controls view-actions set-gap' }, save, saved))),
      heading('Chats'),
      card(
        choice('Permission mode for new chats', 'Each chat can switch with the button by the message box, or Shift+Tab.', 'defaultMode', [['ask', 'Ask permissions'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan mode'], ['bypass', 'Bypass permissions']]),
        choice('Send messages with', 'The other combination adds a new line.', 'sendKey', [['enter', 'Enter'], ['ctrl', 'Ctrl + Enter']]),
        toggle('Show Pip', 'The octopus above the message box.', 'mascot'),
        toggle('Type replies out', 'Reveal replies a few characters at a time.', 'typing'),
        choice('Ponytail coding rules', 'Write the least code that works, then explain it.', 'ponytail', [['folder', 'In folders with code'], ['always', 'In every chat'], ['off', 'Off']]),
        toggle('Save tokens', 'Short working rules, and old tool results sent in short form. Turn off if the model forgets file contents.', 'saveTokens'),
        toggle('Read CLAUDE.md files', 'Follow your CLAUDE.md files, as Claude Code does. /memory shows which.', 'claudeMd'),
        toggle('Keep thinking open', 'Leave thinking showing after the answer starts.', 'thinkingOpen')),
      heading('Folders'),
      el('p', { className: 'set-desc set-intro', textContent: 'The model works in these folders in every chat. It reads without asking; edits, commands and secret-looking files ask.' }),
      card(
        ...(folders.length
          ? folders.map((f) => field(f, null, removeButton(f, () => extras.removeFolder(f))))
          : [el('p', { className: 'set-desc', textContent: 'None yet. A chat can connect its own with /workspace.' })]),
        field('Claude Code\'s folders', 'Every folder Claude Code trusts, except its session folders.', controlsRow(status, copy))),
      addForm('Add a folder', [{ name: 'path', label: 'Full path', placeholder: 'C:\\Users\\you\\Projects' }], 'Add folder', (values) => extras.addFolder(values)),
    ];
  }

  // One row a connector: name, "N tools", the switch and a "⋯" menu. The command is never in the
  // row; "Show command" fetches it and shows it in a small box under the row.
  const commandOpen = new Set();
  const commandText = new Map();
  function connectorRow(c) {
    const shown = commandOpen.has(c.id);
    const tools = c.status === 'error' ? 'Error' : c.status === 'starting' ? 'Starting…' : c.toolCount ? `${c.toolCount} tool${c.toolCount === 1 ? '' : 's'}` : (c.enabled ? '0 tools' : 'Off');
    const row = el('div', { className: 'list-row conn-row', title: c.status === 'error' && c.error ? c.error : c.name },
      el('span', { className: 'list-name', textContent: c.name }),
      el('span', { className: `list-fact${c.status === 'error' ? ' bad' : ''}`, textContent: tools }),
      switchFor(`Enable ${c.name}`, c.enabled, (on) => extras.toggleConnector(c.id, on)),
      kebab(c.name, [
        [shown ? 'Hide command' : 'Show command', () => { if (shown) commandOpen.delete(c.id); else commandOpen.add(c.id); render(); }],
        ['Remove', async () => {
          if (!confirm(`Remove the ${c.name} connector?`)) return;
          commandOpen.delete(c.id);
          commandText.delete(c.id);
          await extras.removeConnector(c.id);
          render();
        }, true],
      ]));
    if (!shown) return [row];
    const box = el('pre', { className: 'conn-cmd', textContent: commandText.get(c.id) ?? 'Loading…' });
    if (!commandText.has(c.id)) {
      extras.getConnectorCommand(c.id).then((text) => { commandText.set(c.id, text); box.textContent = text; }).catch((err) => { box.textContent = err.message; });
    }
    return [row, box];
  }

  function connectorsList() {
    const list = extras.getConnectors();
    return card(...(list.length ? list.flatMap(connectorRow) : [el('p', { className: 'set-desc', textContent: 'No connectors yet.' })]));
  }

  // Connectors, plugins, skills, agents and the tutor's memory, all in one place.
  function toolsPane() {
    const topics = extras.getLearner();
    return [
      heading('Connectors'),
      el('p', { className: 'set-desc set-intro', textContent: 'Only add MCP servers you trust. Searching and reading run without asking; clicking and typing ask.' }),
      connectorsList(),
      addForm('Add a connector', [
        { name: 'name', label: 'Name', placeholder: 'filesystem' },
        { name: 'command', label: 'Command', placeholder: 'npx -y @modelcontextprotocol/server-filesystem C:\\path' },
        { name: 'env', label: 'Environment, one NAME=value per line (optional)', placeholder: 'API_TOKEN=abc123', multiline: true },
      ], 'Add connector', (values) => extras.addConnector(values)),
      heading('Skills and agents'),
      card(
        toggle('Skills on their own', 'The model finds a fitting skill by itself. Off: only slash commands start skills.', 'autoSkills'),
        toggle('Subagents', 'The Smart Orchestrator agents and the searcher. Need a connected folder. Write @agent-architect to run one.', 'orchestrator')),
      ...claudeSkillRows(),
      heading('Plugins'),
      el('p', { className: 'set-desc set-intro', textContent: 'A saved prompt that becomes a slash command. What you type after it replaces {{input}}.' }),
      card(...extras.getPlugins().map((p) => field(
        `/${p.name}`,
        p.description || p.prompt.slice(0, 90),
        controlsRow(switchFor(`Enable /${p.name}`, p.enabled, (on) => extras.togglePlugin(p.id, on)), removeButton(`/${p.name}`, () => extras.removePlugin(p.id))),
      ))),
      addForm('Add a plugin', [
        { name: 'name', label: 'Command name', placeholder: 'translate' },
        { name: 'description', label: 'Description (optional)', placeholder: 'Translate into Vietnamese' },
        { name: 'prompt', label: 'Prompt', placeholder: 'Translate this into Vietnamese:\n\n{{input}}', multiline: true },
      ], 'Add plugin', (values) => extras.addPlugin(values)),
      heading('Study'),
      card(
        el('p', { className: 'set-desc set-intro', textContent: 'What the tutor remembers. Kept on this computer, and sent to the model only in Study mode.' }),
        ...(topics.length ? topics.map((t) => field(
          t.name,
          `${t.concepts} concept${t.concepts === 1 ? '' : 's'} · ${t.mastered} solid · ${t.due} due for review`,
          controlsRow(el('progress', { className: 'set-progress', max: 5, value: t.mastery, title: `Average mastery ${t.mastery.toFixed(1)} of 5` }), removeButton(t.name, () => extras.deleteTopic(t.name))),
        )) : [el('p', { className: 'set-desc', textContent: 'Nothing yet. Turn on Study mode from the + menu.' })]),
        ...(topics.length ? [field('Forget everything', 'Remove all topics. This cannot be undone.', el('button', {
          type: 'button', className: 'btn', textContent: 'Forget all',
          onclick: async () => { if (confirm('Forget everything the tutor remembers? This cannot be undone.')) { await extras.resetLearner(); render(); } },
        }))] : [])),
    ];
  }

  const panes = {
    General: generalPane,
    Appearance: () => [card(
      choice('Wallpaper for new chats', 'Each chat keeps its own after that.', 'defaultTheme', [['same', 'Same as the current chat'], ...getThemes().map((t) => [t.id, t.name])]),
      choice('Behind the text', 'Clear is easiest to read. See-through shows more wallpaper.', 'readability', [['clear', 'Clear'], ['balanced', 'Balanced'], ['seethrough', 'See-through']]),
      choice('Text size', null, 'textSize', [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']]),
      toggle('Theme switch animation', 'The circle that spreads when the wallpaper changes.', 'reveal'),
      toggle('Wallpaper motion', 'Off gives a still wallpaper.', 'motion'),
      toggle('Auto-hide top bar', 'Touch the top edge of the window to bring it back.', 'autoHideTopBar')),
    ],
    Models: modelsPane,
    Usage: usagePane,
    Tools: toolsPane,
    About: () => [card(
      field('Your chats', 'Stored on this computer.', el('code', { className: 'set-path', textContent: getDataFolder() })),
      field('Export chats', 'Save every chat as a JSON file.', el('button', { type: 'button', className: 'btn', textContent: 'Export', onclick: exportChats }))),
    ],
  };

  function render() {
    const nav = el('nav', { className: 'set-nav' });
    nav.setAttribute('aria-label', 'Settings sections');
    for (const name of SECTIONS) {
      const button = el('button', { type: 'button', className: `set-tab${name === current ? ' active' : ''}`, textContent: name });
      button.onclick = () => showSection(name);
      if (name === current) button.setAttribute('aria-current', 'page');
      nav.append(button);
    }
    const close = el('button', { type: 'button', className: 'icon set-close', title: 'Close', textContent: '×', onclick: () => dialog.close() });
    close.setAttribute('aria-label', 'Close settings');
    // One dialog: a header with the single ×, then the tabs beside (or above) the page.
    dialog.replaceChildren(el('div', { className: 'set-shell' },
      el('header', { className: 'set-top' }, el('h2', { textContent: 'Settings' }), close),
      el('div', { className: 'set-main' }, nav, el('div', { className: 'set-body' }, ...panes[current]()))));
  }

  // A click on the dimmed area outside the window closes it.
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  // An open "⋯" menu closes on a click elsewhere, and Esc closes it before the window.
  dialog.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.set-menu-wrap')) closeMenus(); });
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog.querySelector('.set-menu')) { e.preventDefault(); closeMenus(); }
  });

  return {
    open(section) {
      const name = MOVED[section] ?? section;
      if (name && SECTIONS.includes(name)) current = name;
      const wasOpen = dialog.open;
      render();
      if (!wasOpen) dialog.showModal();
      if (current === 'Usage' || current === 'Models') showSection(current);
    },
    refresh() { if (dialog.open) render(); },
  };
}
