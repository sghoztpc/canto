// Theme picker, slash command menu, and composer input handling extracted from public/app.js (Tier 3).
import { journeyBox } from './journey-view.js';
import { Wallpaper } from './wallpapers.js';

export function createComposer({
  $, el, state, api, themes, centerOf,
  getShownTheme, applyTheme, closeWorkspacePanel, openWorkspacePanel,
  openModelMenu, openSettings, newChat, openPanel, runInit, undoEdits, setVerifyCmd,
  cycleMode, currentBusy, stopCurrentChat, setStudy,
  renderAttachments, send, showFatal, setSidebarClosed,
}) {
  const input = $('input');

  function setInput(value) {
    input.value = value;
    autosize();
  }
  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }

  // ---------------------------------------------------------------- picker

  const pickerGrid = $('picker-grid');
  const swatches = themes.map((theme, index) => {
    const canvas = el('canvas');
    const button = el('button', { type: 'button', className: 'swatch', title: theme.name }, canvas, el('span', { textContent: theme.short ?? theme.name }));
    button.setAttribute('role', 'option');
    if (theme.group && themes[index - 1]?.group !== theme.group) {
      pickerGrid.append(el('div', { className: 'picker-group' }, el('strong', { textContent: theme.group }), 'Four official flavours'));
    }
    button.onclick = () => {
      choose(index);
      input.focus();
    };
    pickerGrid.append(button);
    return { button, canvas, theme, wall: null };
  });

  const pickerIsOpen = () => $('picker-wrap').classList.contains('open');

  function markSwatches() {
    swatches.forEach((s, i) => s.button.setAttribute('aria-selected', i === state.pickerIndex));
  }

  function choose(index) {
    state.pickerIndex = index;
    markSwatches();
    applyTheme(themes[index].id, { point: centerOf(swatches[index].canvas) });
  }

  function openPicker() {
    const wrap = $('picker-wrap');
    if (pickerIsOpen()) return;
    wrap.classList.add('open');
    wrap.inert = false;
    $('theme-button').setAttribute('aria-expanded', 'true');
    closeSlash();
    closeWorkspacePanel(false);
    const shownTheme = getShownTheme();
    state.pickerRevert = { theme: shownTheme, frost: !!state.chat?.frost };
    state.pickerIndex = Math.max(0, themes.findIndex((t) => t.id === shownTheme));
    markSwatches();
    for (const s of swatches) {
      s.wall ??= new Wallpaper(s.canvas, { cell: 4, fps: 14, sceneId: s.theme.id });
      s.wall.paused = false;
    }
  }

  function closePicker(keep = true) {
    const wrap = $('picker-wrap');
    if (!pickerIsOpen()) return;
    const before = state.pickerRevert;
    const origin = centerOf(swatches[state.pickerIndex].canvas);
    wrap.classList.remove('open');
    wrap.inert = true;
    $('theme-button').setAttribute('aria-expanded', 'false');
    for (const s of swatches) if (s.wall) s.wall.paused = true;
    const shownTheme = getShownTheme();
    if (!keep && before && (before.theme !== shownTheme || before.frost !== !!state.chat?.frost)) {
      applyTheme(before.theme, { hop: false, frost: before.frost, point: origin });
    }
    state.pickerRevert = null;
  }

  // ---------------------------------------------------------------- slash commands

  const COMMANDS = [
    { name: '/theme', help: 'Change the wallpaper', run: () => openPicker() },
    { name: '/workspace', help: 'Connect a folder for the model to work in', run: () => openWorkspacePanel() },
    { name: '/model', help: 'Choose a model and effort', run: () => openModelMenu() },
    { name: '/learn', help: 'Turn on Study mode, with an optional topic', run: () => { setInput('/learn '); input.focus(); } },
    { name: '/learn-skill', help: 'Draft a reusable skill from this chat (saves only after approval)', run: () => { setInput('Draft a reusable skill from what we solved in this chat (name, description, and steps) and ask my approval before saving it.'); input.focus(); } },
    { name: '/settings', help: 'Open settings', run: () => openSettings() },
    { name: '/new', help: 'Start a new chat', run: () => newChat() },
    { name: '/memory', help: 'See and edit the CLAUDE.md files this chat reads', run: () => openPanel('memory') },
    { name: '/journey', help: 'See what Canto learned about you, with Undo', run: () => showJourney() },
    { name: '/context', help: 'See where this chat\'s tokens go', run: () => openPanel('memory') },
    { name: '/init', help: 'Have the model write a CLAUDE.md for this folder', run: () => runInit() },
    { name: '/undo', help: 'Restore files from the last edit turn', run: () => undoEdits() },
    { name: '/reload', help: 'Reload the Canto window', run: () => location.reload() },
    { name: '/verify', help: 'Auto-run a test/check command after edits (or /verify off)', run: () => { setInput('/verify '); input.focus(); } },
  ];

  // The last 20 learned-memory changes, shown in the thread (not sent to the model).
  function showJourney() {
    $('thread').append(el('div', { className: 'journey-chat' }, journeyBox({ el, api, limit: 20, compact: true })));
    $('scroller').scrollTop = $('scroller').scrollHeight;
  }
  // The "Canto learned 2 things · Undo" note under a reply opens the same list (public/learned-note.js).
  addEventListener('canto:journey', () => showJourney());

  function closeSlash() { $('slash-menu').hidden = true; }

  const pluginCommands = () => [
    ...state.plugins.filter((p) => p.enabled).map((p) => ({ name: `/${p.name}`, help: p.description || 'Plugin' })),
    ...(state.skills?.commands ?? []).map((s) => ({ name: `/${s.command}`, help: s.description || `Skill from ${s.group}`, group: s.group })),
  ].map((c) => ({ ...c, run: () => { setInput(`${c.name} `); input.focus(); } }));

  function slashMatches() {
    const value = input.value;
    if (!value.startsWith('/') || value.includes(' ') || value.includes('\n')) return [];
    return [...COMMANDS, ...pluginCommands()].filter((c) => c.name.startsWith(value.toLowerCase()));
  }

  function matchSkill(value) {
    const match = value.match(/^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/);
    const skill = match && state.skills?.commands.find((s) => s.command === match[1]);
    return skill ? { command: skill.command, input: (match[2] ?? '').trim() } : null;
  }

  function expandPlugin(value) {
    const match = value.match(/^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/);
    const plugin = match && state.plugins.find((p) => p.enabled && p.name === match[1]);
    if (!plugin) return null;
    const typed = (match[2] ?? '').trim();
    if (plugin.prompt.includes('{{input}}')) return plugin.prompt.replaceAll('{{input}}', typed);
    return typed ? `${plugin.prompt}\n\n${typed}` : plugin.prompt;
  }

  function renderSlash() {
    const menu = $('slash-menu');
    const matches = slashMatches();
    if (!matches.length) return closeSlash();
    state.slashIndex = Math.min(state.slashIndex, matches.length - 1);
    menu.replaceChildren(...matches.map((c, i) => {
      const item = el('li', { title: c.group ? `From Claude Code: ${c.group}` : '' }, el('code', { textContent: c.name }), el('span', { textContent: c.help }));
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', i === state.slashIndex);
      item.onpointerdown = (e) => { e.preventDefault(); runCommand(c); };
      return item;
    }));
    menu.hidden = false;
    menu.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function runCommand(command) {
    setInput('');
    closeSlash();
    command.run();
  }

  function themeFromArgument(value) {
    const match = value.match(/^\/theme\s+(.+)$/i);
    if (!match) return null;
    const query = match[1].trim().toLowerCase();
    return themes.find((t) => t.id === query || t.name.toLowerCase().includes(query) || t.aliases.includes(query)) ?? null;
  }

  // ---------------------------------------------------------------- composer events

  input.addEventListener('input', () => {
    autosize();
    state.slashIndex = 0;
    renderSlash();
    if (input.value.trim().toLowerCase() === '/theme') { setInput(''); openPicker(); }
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); cycleMode(); return; }
    if (pickerIsOpen()) {
      const typing = input.value.length > 0;
      if (e.key === 'Escape') { e.preventDefault(); closePicker(false); return; }
      if (e.key === 'Enter' && !typing) { e.preventDefault(); closePicker(true); return; }
      if (!typing && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        choose((state.pickerIndex + (e.key === 'ArrowRight' ? 1 : -1) + themes.length) % themes.length);
        return;
      }
    }

    const matches = $('slash-menu').hidden ? [] : slashMatches();
    if (matches.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        state.slashIndex = (state.slashIndex + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
        renderSlash();
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); runCommand(matches[state.slashIndex]); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeSlash(); return; }
    }

    if (e.key === 'Enter') {
      const sends = state.settings.sendKey === 'ctrl' ? e.ctrlKey || e.metaKey : !e.shiftKey;
      if (sends) {
        e.preventDefault();
        $('composer').requestSubmit();
      }
    }
  });

  $('composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (currentBusy()) { stopCurrentChat(); return; }
    const typed = input.value.trim();
    if (state.pending.some((p) => p.uploading)) return;
    const files = state.pending.filter((p) => p.id);
    if (!typed && !files.length) return;
    const directTheme = themeFromArgument(typed);
    if (directTheme) { setInput(''); applyTheme(directTheme.id, { point: centerOf($('composer')) }); return; }

    if (/^\/undo$/i.test(typed)) { setInput(''); closeSlash(); undoEdits?.(); return; }
    if (/^\/journey$/i.test(typed)) { setInput(''); closeSlash(); showJourney(); return; }
    const verifyMatch = typed.match(/^\/verify(?:\s+([\s\S]+))?$/i);
    if (verifyMatch) {
      setInput('');
      closeSlash();
      const arg = (verifyMatch[1] ?? '').trim();
      if (!arg || /^(on|auto)$/i.test(arg)) { setVerifyCmd?.('auto'); return; }
      setVerifyCmd?.(/^(off|none|clear)$/i.test(arg) ? null : arg);
      return;
    }

    const learn = typed.match(/^\/learn(?:\s+([\s\S]+))?$/i);
    if (learn) setStudy(true);
    if (learn && !learn[1]) { setInput(''); closeSlash(); return; }
    const skill = learn ? null : matchSkill(typed);
    let expanded = learn || skill ? null : expandPlugin(typed);
    if (skill) {
      try {
        expanded = (await api('skills/expand', { method: 'POST', body: skill })).text;
      } catch (err) {
        return showFatal(err);
      }
    }
    const text = learn ? `Teach me ${learn[1].trim()}.` : (expanded ?? typed);

    closePicker(true);
    setInput('');
    closeSlash();
    state.pending = [];
    renderAttachments();
    send({ text, display: expanded ? typed : null, skill: skill?.command ?? null, files });
  });

  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pickerIsOpen() && document.activeElement !== input) {
      closePicker(false);
      input.focus();
    }
    if (e.key === 'Enter' && pickerIsOpen() && document.activeElement?.classList.contains('swatch')) {
      e.preventDefault();
      closePicker(true);
      input.focus();
    }
  });

  $('theme-button').onclick = () => {
    if (pickerIsOpen()) closePicker(true);
    else openPicker();
    if (innerWidth <= 800) setSidebarClosed(true);
    input.focus();
  };

  return { input, setInput, autosize, openPicker, closePicker, closeSlash };
}
