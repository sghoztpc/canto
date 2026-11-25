// The settings window dialog extracted from public/controls.js.
// Everything here is built with textContent, so nothing a model returns can inject markup.

import { EFFORTS, effortLabel, formatAgo, prettyModel } from './controls.js';
import { contextCard, limitCard, providersCard } from './usage-view.js';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

export function createSettings({ dialog, getProviders, getSettings, updateSettings, getThemes, getDataFolder, exportChats, extras }) {
  const SECTIONS = ['General', 'Appearance', 'Models', 'Usage', 'Tools', 'About'];
  // Older names for sections that moved, for the places that still open them by name.
  const MOVED = { Customize: 'General', Folders: 'General', Plugins: 'Tools', Learning: 'Tools', Data: 'About', 'Agents & skills': 'Tools', Connectors: 'Tools' };
  let current = 'General';
  let editing = null; // The model list whose chips are open for editing.
  let advancedOpen = false;
  const keyOpen = new Set(); // API providers whose key box is open (Change key).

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
    if (name === 'Usage') Promise.all([extras.loadUsage(), extras.loadUsageHistory()]).then(() => { if (dialog.open && current === 'Usage') render(); }).catch((err) => console.warn('Could not load usage tab:', err?.message ?? err));
    if (name === 'Models') extras.loadProviderList().then(() => { if (dialog.open && current === 'Models') render(); }).catch((err) => console.warn('Could not load models tab:', err?.message ?? err));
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

  // ---- Team

  const team = () => getSettings().team;
  const saveTeam = (changes) => updateSettings({ team: { ...team(), ...changes } });
  const providerName = (id) => getProviders().find((p) => p.id === id)?.name ?? id.replace(/^api-/, '');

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

  const chipName = (entry) => {
    const at = entry.indexOf(':');
    const provider = entry.slice(0, at);
    const model = entry.slice(at + 1);
    if (model === 'auto') return `${providerName(provider).replace(/\s*\(.*\)$/, '')} Auto`;
    if (provider === 'claude' || provider === 'antigravity' || provider === 'codex') return prettyModel(model);
    return crewChipName(entry);
  };
  const chipTitle = (entry) => {
    const at = entry.indexOf(':');
    return `${providerName(entry.slice(0, at))}: ${prettyModel(entry.slice(at + 1))}`;
  };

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
  let addingCrew = null;
  const crewList = (job) => getSettings().crews?.[job] ?? [];
  const saveCrew = (job, list) => updateSettings({ crews: { ...getSettings().crews, [job]: list } });
  const crewChipName = (entry) => {
    const at = entry.indexOf(':');
    const model = entry.slice(at + 1);
    const provider = providerName(entry.slice(0, at)).replace(/\s*\(.*\)$/, '');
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
      const options = modelOptions().filter(([v]) => !/^(claude|auto):/.test(v) && !list.includes(v));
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
    return el('div', { className: 'set-block strip-row' },
      el('div', { className: 'set-label', textContent: 'Auto-switch' }),
      el('div', { className: 'set-desc', textContent: 'Each message gets one of 7 steps. Hover a step to see its use. Plan mode is always the top step.',
        title: 'Clear cases are settled by the words. Unclear ones are graded by the Grader model in Advanced.' }),
      el('div', { className: 'strip' }, ...classes));
  }

  // ---- API providers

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

  const PROVIDER_GROUPS = [['claude', 'Claude'], ['antigravity', 'Antigravity'], ['codex', 'Codex'], ['free', 'Free'], ['paid', 'Paid'], ['grading', 'Grading']];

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
    const pick = el('select', { className: 'set-select' },
      el('option', { value: '', textContent: missing.length ? 'Add a ready-made provider…' : 'All ready-made providers are added' }),
      ...[...missing].sort((x, y) => Number(!!y.keyless) - Number(!!x.keyless)).map((pr) => el('option', { value: pr.id, textContent: `${pr.name}${pr.keyless && !pr.keyOptional ? ' · no key needed' : ''}`, title: pr.note ?? '' })));
    pick.setAttribute('aria-label', 'Add a ready-made provider');
    pick.disabled = !missing.length;
    const extra = el('span', { className: 'set-inline' });
    extra.style.display = 'none';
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
  const card = (...rows) => el('div', { className: 'set-card' }, ...rows.flat());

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
        toggle('Learning', 'Canto saves small facts about you and your setup with its memory tool, and new chats start with them. Off: nothing is saved or loaded.', 'learning'),
        toggle('Ask me before saving memories too', 'Memory changes wait in the Memory tab, under What Canto learned, until you approve them. Off: they save at once and you can undo them there.', 'askBeforeMemory'),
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
    dialog.replaceChildren(el('div', { className: 'set-shell' },
      el('header', { className: 'set-top' }, el('h2', { textContent: 'Settings' }), close),
      el('div', { className: 'set-main' }, nav, el('div', { className: 'set-body' }, ...panes[current]()))));
  }

  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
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
