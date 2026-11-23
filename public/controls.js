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
  let flyout = null; // 'effort', 'ranked', 'claude', 'codex', 'antigravity', 'free' or null.
  let codexMoreOpen = null;
  let freeExpanded = null; // null = auto (active provider), '' = all collapsed, or provider id.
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

  // Top quick-pick row (Auto); every provider gets its own compact flyout row below.
  function quickModels() {
    return provider('auto') ? [{ provider: 'auto', model: 'auto' }] : [];
  }

  function usageHint() {
    const usage = getUsage();
    const windows = usage?.claude?.windows;
    return windows?.length ? windows.slice(0, 2).map((w) => `${w.percent}%`).join(' · ') : 'See details';
  }

  const stripEffort = (id) => String(id ?? '').replace(/-(low|medium|high|xhigh|max)$/, '');
  const isCurrent = (item) => {
    const sel = getSelection();
    if (sel.provider !== item.provider) return false;
    if (item.provider === 'codex' || item.provider === 'antigravity') {
      return stripEffort(sel.model) === stripEffort(item.model);
    }
    return sel.model === item.model;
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
    const panel = el('div', { className: 'menu-panel flyout compact' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Effort');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'Effort' }));
    for (const effort of EFFORTS) {
      panel.append(row({
        label: effort.label, chip: effort.chip, warn: effort.warn, role: 'menuitemradio', checked: settings.effort === effort.id,
        after: settings.effort === effort.id ? checkMark() : null,
        onClick: async () => { await updateSettings({ effort: effort.id }); render(); focusIn(flyoutEl()); },
      }));
    }
    panel.append(el('p', { className: 'menu-note', textContent: 'Higher effort is more thorough, slower, and uses more limits.' }));
    return panel;
  }

  // "openrouter/meta-llama/llama-3.3-70b-instruct:free" reads as "llama-3.3-70b-instruct".
  const shortOmni = (id) => id.split('/').at(-1).replace(/:free$/, '');
  const shortProv = (id) => {
    if (id === 'claude') return 'Claude';
    if (id === 'codex') return 'Codex';
    if (id === 'antigravity') return 'AGY';
    if (id === 'omniroute') return 'Omni';
    return (provider(id)?.name ?? id).replace(/\s*\(free\)\s*$/i, '');
  };
  const displayModel = (providerId, model) => (providerId === 'omniroute' ? shortOmni(model) : prettyModel(model));
  const parseEntry = (entry) => {
    const s = String(entry ?? '');
    const i = s.indexOf(':');
    return i > 0 && i < s.length - 1 ? { provider: s.slice(0, i), model: s.slice(i + 1) } : null;
  };
  const rankTag = (providerId, model, team) => {
    const key = `${providerId}:${model}`;
    if (team?.heavy?.includes(key)) return 'Heavy';
    if (team?.standard?.includes(key)) return 'Std';
    if (team?.light?.includes(key)) return 'Light';
    return null;
  };
  const freeProviders = () => getProviders().filter((p) => (p.id === 'omniroute' || p.id.startsWith('api-')) && p.available && p.models?.length);

  // Ranked models from Settings -> Models (Heavy / Standard / Light).
  function rankedPanel() {
    const team = getSettings()?.team ?? {};
    const panel = el('div', { className: 'menu-panel flyout compact scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Ranked models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    const tiers = [['heavy', 'Heavy'], ['standard', 'Standard'], ['light', 'Light']];
    let total = 0;
    for (const [key, title] of tiers) {
      const seen = new Set();
      const entries = (team[key] ?? [])
        .map(parseEntry)
        .filter((it) => {
          if (!it || seen.has(`${it.provider}:${it.model}`)) return false;
          const p = provider(it.provider);
          if (!p?.available) return false;
          seen.add(`${it.provider}:${it.model}`);
          return true;
        });
      if (!entries.length) continue;
      panel.append(el('p', { className: 'menu-heading', textContent: title }));
      for (const item of entries) {
        total += 1;
        const active = isCurrent(item);
        panel.append(row({
          label: displayModel(item.provider, item.model),
          title: `${item.provider}:${item.model}`,
          hint: active ? null : shortProv(item.provider),
          role: 'menuitemradio',
          checked: active,
          after: active ? checkMark() : null,
          onClick: () => pickModel(item),
        }));
      }
    }
    if (!total) panel.append(el('p', { className: 'menu-note', textContent: 'No ranked models available yet.' }));
    else panel.append(el('p', { className: 'menu-note', textContent: 'Matches your Heavy / Standard / Light order in Settings.' }));
    return panel;
  }

  // Free & API providers grouped in one compact accordion flyout, ranked models sorted first.
  function freePanel() {
    const list = freeProviders();
    if (!list.length) return null;
    const sel = getSelection();
    const team = getSettings()?.team ?? {};
    const activeProv = list.some((p) => p.id === sel.provider) ? sel.provider : null;
    const openId = freeExpanded ?? activeProv ?? list[0].id;
    const rankOrder = { Heavy: 0, Std: 1, Light: 2 };

    const panel = el('div', { className: 'menu-panel flyout compact scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Free and API models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'Free & API' }));

    for (const p of list) {
      const isOpenProv = openId === p.id;
      const isActiveProv = sel.provider === p.id;
      const toggle = el('button', {
        type: 'button',
        className: 'menu-toggle free-group',
        onclick: () => {
          freeExpanded = isOpenProv ? '' : p.id;
          render();
          const btn = flyoutEl()?.querySelector(`[data-free-toggle="${CSS.escape(p.id)}"]`);
          if (btn) btn.focus(); else focusIn(flyoutEl());
        },
      });
      toggle.dataset.freeToggle = p.id;
      toggle.setAttribute('role', 'menuitem');
      toggle.setAttribute('aria-expanded', String(isOpenProv));
      toggle.append(
        el('span', { className: 'menu-label', textContent: shortProv(p.id) }),
        el('span', { className: 'menu-gap' }),
        el('span', { className: 'menu-hint', textContent: isActiveProv ? '✓' : String(p.models.length) }),
        el('span', { className: 'menu-arrow', textContent: isOpenProv ? '▾' : '▸' }),
      );
      panel.append(toggle);
      if (isOpenProv) {
        const sorted = [...p.models].sort((a, b) => {
          const ra = rankOrder[rankTag(p.id, a, team)] ?? 9;
          const rb = rankOrder[rankTag(p.id, b, team)] ?? 9;
          return ra - rb;
        });
        for (const model of sorted) {
          const item = { provider: p.id, model };
          const active = isCurrent(item);
          const tag = rankTag(p.id, model, team) ?? (p.id === 'omniroute' && !model.includes('/') ? 'Combo' : null);
          panel.append(row({
            label: displayModel(p.id, model),
            title: model,
            chip: tag,
            role: 'menuitemradio',
            checked: active,
            after: active ? checkMark() : null,
            onClick: () => pickModel(item),
          }));
        }
      }
    }
    panel.append(el('p', { className: 'menu-note', textContent: 'Ranked models appear first inside each provider.' }));
    return panel;
  }

  // Claude: compact list matching Codex and Antigravity.
  function claudePanel() {
    const p = provider('claude');
    if (!p?.available || !p.models?.length) return null;
    const team = getSettings()?.team ?? {};
    const panel = el('div', { className: 'menu-panel flyout compact scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Claude models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'Claude' }));
    for (const model of p.models) {
      const item = { provider: 'claude', model };
      const active = isCurrent(item);
      panel.append(row({
        label: prettyModel(model),
        title: model,
        hint: active ? null : rankTag('claude', model, team),
        role: 'menuitemradio',
        checked: active,
        after: active ? checkMark() : null,
        onClick: () => pickModel(item),
      }));
    }
    panel.append(el('p', { className: 'menu-note', textContent: 'Direct via claude CLI · Effort sets thinking.' }));
    return panel;
  }

  // Codex: compact family list matching Antigravity (newest per family; older versions collapsed behind a toggle).
  function codexPanel() {
    const p = provider('codex');
    if (!p?.models?.length) return null;
    const panel = el('div', { className: 'menu-panel flyout compact scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Codex models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'Codex' }));
    const codexVer = (id) => /^gpt-(\d+(?:\.\d+)*)-/.exec(id)?.[1] ?? null;
    const add = (model, label, hint = null) => {
      const item = { provider: 'codex', model };
      const active = isCurrent(item);
      panel.append(row({
        label, title: model, hint: active ? null : hint, role: 'menuitemradio', checked: active,
        after: active ? checkMark() : null, onClick: () => pickModel(item),
      }));
    };
    const families = codexFamilies(p);
    if (families.length) {
      for (const f of families) add(f.models[0], f.name, codexVer(f.models[0]));
      const older = families.flatMap((f) => f.models.slice(1));
      if (older.length) {
        const showOlder = codexMoreOpen ?? older.some((m) => isCurrent({ provider: 'codex', model: m }));
        const toggle = el('button', {
          type: 'button',
          className: 'menu-toggle',
          textContent: `Older (${older.length}) ${showOlder ? '▾' : '▸'}`,
          onclick: () => {
            codexMoreOpen = !showOlder;
            render();
            const btn = flyoutEl()?.querySelector('.menu-toggle');
            if (btn) btn.focus(); else focusIn(flyoutEl());
          },
        });
        toggle.setAttribute('role', 'menuitem');
        toggle.setAttribute('aria-expanded', String(showOlder));
        panel.append(toggle);
        if (showOlder) {
          for (const m of older) add(m, prettyModel(m));
        }
      }
    } else {
      for (const model of p.models) add(model, prettyModel(model));
    }
    panel.append(el('p', { className: 'menu-note', textContent: 'Direct via codex CLI · Effort sets reasoning.' }));
    return panel;
  }

  // Antigravity: compact family list (newest version per family, name only), matching Codex.
  function antigravityPanel() {
    const p = provider('antigravity');
    if (!p?.models?.length) return null;
    const panel = el('div', { className: 'menu-panel flyout compact scrolling' });
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Antigravity models');
    panel.append(el('button', { type: 'button', className: 'menu-back', textContent: '‹ Back', onclick: () => openFlyout(null) }));
    panel.append(el('p', { className: 'menu-heading', textContent: 'Antigravity' }));
    const add = (model, label) => {
      const item = { provider: 'antigravity', model };
      const active = isCurrent(item);
      panel.append(row({
        label, title: model, role: 'menuitemradio', checked: active,
        after: active ? checkMark() : null, onClick: () => pickModel(item),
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
    panel.append(el('p', { className: 'menu-note', textContent: 'Direct via agy CLI · Effort sets variant.' }));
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
    const main = el('div', { className: 'menu-panel main compact' });
    main.setAttribute('role', 'menu');
    main.setAttribute('aria-label', 'Model');

    const claude = provider('claude');
    if (claude && !claude.available) main.append(el('p', { className: 'menu-note', textContent: `Claude: ${claude.reason}` }));
    quickModels().forEach((item, index) => {
      main.append(row({
        label: prettyModel(item.model), role: 'menuitemradio', checked: isCurrent(item),
        chip: item.provider === 'auto' ? 'By rank' : null,
        title: item.provider === 'auto' ? 'Each message goes to the model that fits it. Set the lists in Settings, Models.' : item.model,
        disabled: !provider(item.provider).available,
        after: isCurrent(item) ? checkMark() : el('span', { className: 'menu-digit', textContent: String(index + 1) }),
        onClick: () => pickModel(item), onHover: () => hoverFlyout(null),
      }));
    });

    main.append(el('div', { className: 'menu-sep' }));
    const team = settings.team ?? {};
    const rankedCount = ['heavy', 'standard', 'light'].reduce((n, k) => n + (team[k]?.length ?? 0), 0);
    if (rankedCount) {
      main.append(row({
        label: 'By rank', title: 'Heavy, Standard, and Light lists from Settings → Models', after: arrow(), popup: 'ranked',
        hint: 'Heavy · Std · Light',
        onClick: () => openFlyout('ranked'), onHover: () => hoverFlyout('ranked'),
      }));
    }

    // Claude, directly through claude CLI.
    if (claude?.available && claude.models?.length) {
      const current = sel.provider === 'claude' ? sel.model : null;
      main.append(row({
        label: 'Claude', chip: 'CLI', title: 'Your Claude plan, directly through claude CLI', after: arrow(), popup: 'claude',
        hint: current ? `${prettyModel(current)} ✓` : `${claude.models.length} model${claude.models.length === 1 ? '' : 's'}`,
        onClick: () => openFlyout('claude'), onHover: () => hoverFlyout('claude'),
      }));
    }

    // Codex, directly through codex CLI.
    const cx = provider('codex');
    if (cx?.available && cx.models?.length) {
      const current = sel.provider === 'codex' ? sel.model : null;
      const cxCount = codexFamilies(cx).length || cx.models.length;
      main.append(row({
        label: 'Codex', chip: 'CLI', title: 'Your Codex plan, directly through codex CLI', after: arrow(), popup: 'codex',
        hint: current ? `${prettyModel(current)} ✓` : `${cxCount} model${cxCount === 1 ? '' : 's'}`,
        onClick: () => openFlyout('codex'), onHover: () => hoverFlyout('codex'),
      }));
    }

    // Antigravity (Gemini), directly through agy CLI.
    const ag = provider('antigravity');
    if (ag?.available && ag.models?.length) {
      const current = sel.provider === 'antigravity' ? sel.model : null;
      main.append(row({
        label: 'Antigravity', chip: 'CLI', title: 'Your Google Antigravity account, directly through agy CLI', after: arrow(), popup: 'antigravity',
        hint: current ? `${prettyModel(current)} ✓` : `${ag.models.length} model${ag.models.length === 1 ? '' : 's'}`,
        onClick: () => openFlyout('antigravity'), onHover: () => hoverFlyout('antigravity'),
      }));
    }

    // Free & API providers grouped into a single compact flyout.
    const freeList = freeProviders();
    if (freeList.length) {
      const activeFree = freeList.find((p) => p.id === sel.provider);
      main.append(row({
        label: 'Free & API', title: freeList.map((p) => shortProv(p.id)).join(', '), after: arrow(), popup: 'free',
        hint: activeFree ? `${displayModel(activeFree.id, sel.model)} ✓` : `${freeList.length} provider${freeList.length === 1 ? '' : 's'}`,
        onClick: () => openFlyout('free'), onHover: () => hoverFlyout('free'),
      }));
    }

    main.append(el('div', { className: 'menu-sep' }));
    main.append(row({
      label: 'Effort', hint: effortLabel(effectiveEffort(sel.provider, settings.effort)), after: arrow(), popup: 'effort',
      onClick: () => openFlyout('effort'), onHover: () => hoverFlyout('effort'),
    }));
    if (sel.model === FAST_MODEL) {
      const knob = el('span', { className: `switch${settings.fast ? ' on' : ''}` });
      main.append(row({
        label: 'Fast mode', role: 'menuitemcheckbox', checked: !!settings.fast,
        after: knob,
        onClick: async () => {
          await updateSettings({ fast: !settings.fast });
          render();
          const cb = menu.querySelector('[role="menuitemcheckbox"]');
          if (cb) cb.focus(); else focusIn(menu.querySelector('.menu-panel.main'));
        },
        onHover: () => hoverFlyout(null),
      }));
    }

    main.append(el('div', { className: 'menu-sep' }));
    const footer = el('div', { className: 'menu-footer' });
    const usageBtn = el('button', {
      type: 'button', className: 'menu-foot-btn',
      onclick: () => { close(); openSettings('Usage'); },
      onpointerenter: () => hoverFlyout(null),
    });
    usageBtn.setAttribute('role', 'menuitem');
    usageBtn.dataset.usage = '';
    usageBtn.append(
      el('span', { textContent: 'Usage' }),
      el('span', { className: 'menu-hint', textContent: usageHint() }),
    );
    const settingsBtn = el('button', {
      type: 'button', className: 'menu-foot-btn',
      textContent: 'Settings…',
      onclick: () => { close(); openSettings(); },
      onpointerenter: () => hoverFlyout(null),
    });
    settingsBtn.setAttribute('role', 'menuitem');
    footer.append(usageBtn, settingsBtn);
    main.append(footer);

    menu.replaceChildren(main);
    if (flyout) {
      const panel = flyout === 'effort' ? effortPanel()
        : flyout === 'ranked' ? rankedPanel()
        : flyout === 'claude' ? claudePanel()
        : flyout === 'codex' ? codexPanel()
        : flyout === 'antigravity' ? antigravityPanel()
        : flyout === 'free' ? freePanel()
        : null;
      if (panel) {
        panel.onpointerenter = () => clearTimeout(hoverTimer);
        menu.append(panel);
      } else {
        flyout = null;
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
    codexMoreOpen = null;
    freeExpanded = null;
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
