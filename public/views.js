// The sidebar's views: Search, Projects, Artifacts and Scheduled, and the artifact viewer.
// Everything here is built with textContent, so nothing a model wrote can inject markup.

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

export function timeAgo(at, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return days === 1 ? 'yesterday' : `${days} days ago`;
  return new Date(at).toLocaleDateString();
}

// Some embedded browsers refuse the clipboard API, so this falls back to the older way.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = el('textarea', { value: text, readOnly: true });
    box.style.cssText = 'position:fixed;opacity:0';
    (document.querySelector('dialog[open]') ?? document.body).append(box);
    box.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Reported below. */ }
    box.remove();
    return copied;
  }
}

// A page a model wrote can run its own scripts, but nothing else. The sandbox gives it no
// access to this app, and this policy stops it loading or sending anything over the network.
const ARTIFACT_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";
export const artifactDocument = (html) => `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_POLICY}">${html}`;

export function createViews({ dialog, viewer, api, state, openChat, newChatIn, startArtifact, prettyModel, markdown, onTasksChanged }) {
  let closeHook = null;

  function show(title, ...body) {
    const close = el('button', { type: 'button', className: 'icon set-close', title: 'Close', textContent: '×', onclick: () => dialog.close() });
    close.setAttribute('aria-label', `Close ${title}`);
    dialog.replaceChildren(el('div', { className: 'view-shell' },
      el('div', { className: 'set-head' }, el('h2', { textContent: title }), close),
      el('div', { className: 'view-body' }, ...body)));
    if (!dialog.open) dialog.showModal();
  }

  dialog.addEventListener('close', () => { closeHook?.(); closeHook = null; });
  for (const d of [dialog, viewer]) d.addEventListener('click', (e) => { if (e.target === d) d.close(); });

  const openFromView = async (id, messageId) => {
    dialog.close();
    await openChat(id);
    if (!messageId) return;
    const target = document.querySelector(`[data-mid="${CSS.escape(messageId)}"]`);
    target?.scrollIntoView({ block: 'center' });
    target?.classList.add('flash');
    setTimeout(() => target?.classList.remove('flash'), 1600);
  };

  // ------------------------------------------------ search

  function openSearch() {
    const input = el('input', { className: 'set-input view-search', placeholder: 'Search your chats', spellcheck: false, autocomplete: 'off' });
    input.setAttribute('aria-label', 'Search your chats');
    const list = el('div', { className: 'view-list', role: 'list' });
    let token = 0;

    async function run() {
      const query = input.value.trim();
      const mine = ++token;
      if (!query) return list.replaceChildren(el('p', { className: 'set-desc', textContent: 'Search titles and messages in every chat.' }));
      const results = await api(`search?q=${encodeURIComponent(query)}`).catch(() => []);
      if (mine !== token) return; // A newer search has started.
      if (!results.length) return list.replaceChildren(el('p', { className: 'set-desc', textContent: `Nothing found for "${query}".` }));
      list.replaceChildren(...results.map((r) => el('button', {
        type: 'button', className: 'view-row', onclick: () => openFromView(r.chatId, r.messageId),
      }, el('span', { className: 'view-title', textContent: r.title }),
      ...(r.snippet ? [el('span', { className: 'set-desc', textContent: r.snippet })] : []),
      el('span', { className: 'view-time', textContent: timeAgo(r.updated) }))));
    }

    let debounce = 0;
    input.oninput = () => { clearTimeout(debounce); debounce = setTimeout(run, 150); };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); list.querySelector('.view-row')?.click(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('.view-row')?.focus(); }
    };
    list.onkeydown = (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const rows = [...list.querySelectorAll('.view-row')];
      const at = rows.indexOf(document.activeElement);
      if (e.key === 'ArrowUp' && at <= 0) return input.focus();
      rows[Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))]?.focus();
    };
    show('Search', input, list);
    run();
    input.focus();
  }

  // ------------------------------------------------ small form helper

  function form(fields, submitLabel, onSubmit) {
    const error = el('p', { className: 'panel-error', hidden: true, role: 'alert' });
    const node = el('form', { className: 'set-form' });
    for (const f of fields) {
      if (f.custom) { node.append(f.custom); continue; }
      node.append(el('label', { className: 'set-field' }, el('span', { textContent: f.label }),
        el(f.multiline ? 'textarea' : 'input', { name: f.name, value: f.value ?? '', placeholder: f.placeholder ?? '', className: 'set-input', spellcheck: false, autocomplete: 'off', ...(f.multiline ? { rows: f.rows ?? 4 } : {}) })));
    }
    node.append(error, el('button', { type: 'submit', className: 'btn solid', textContent: submitLabel }));
    node.onsubmit = async (e) => {
      e.preventDefault();
      error.hidden = true;
      try {
        await onSubmit(Object.fromEntries(new FormData(node)));
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    };
    return node;
  }

  // ------------------------------------------------ projects

  function openProjects() {
    const rows = state.projects.map((p) => {
      const count = state.chats.filter((c) => c.projectId === p.id).length;
      return el('button', { type: 'button', className: 'view-row', onclick: () => openProject(p.id) },
        el('span', { className: 'view-title', textContent: p.name }),
        el('span', { className: 'set-desc', textContent: `${count} chat${count === 1 ? '' : 's'}${p.workspace ? ` · ${p.workspace}` : ''}` }));
    });
    show('Projects',
      el('p', { className: 'set-desc set-intro', textContent: 'A project groups chats with shared instructions and an optional folder.' }),
      el('div', { className: 'view-list' }, ...rows),
      form([
        { name: 'name', label: 'Name', placeholder: 'Final-year thesis' },
        { name: 'instructions', label: 'Instructions for every chat in this project (optional)', placeholder: 'Cite sources. Answer in Vietnamese.', multiline: true, rows: 3 },
        { name: 'workspace', label: 'Folder for new chats, full path (optional)', placeholder: 'C:\\path\\to\\project' },
      ], 'Create project', async (values) => {
        state.projects = await api('projects', { method: 'POST', body: values });
        openProject(state.projects.at(-1).id);
      }));
  }

  function openProject(id) {
    const project = state.projects.find((p) => p.id === id);
    if (!project) return openProjects();
    const inProject = state.chats.filter((c) => c.projectId === id).sort((a, b) => b.updated - a.updated);
    const others = state.chats.filter((c) => c.projectId !== id && !c.scheduled);

    const addSelect = el('select', { className: 'set-select' }, el('option', { value: '', textContent: 'Add an existing chat…' }),
      ...others.map((c) => el('option', { value: c.id, textContent: c.title })));
    addSelect.setAttribute('aria-label', 'Add an existing chat');
    addSelect.onchange = async () => {
      if (!addSelect.value) return;
      await api(`chats/${addSelect.value}`, { method: 'PATCH', body: { projectId: id } });
      state.chats.find((c) => c.id === addSelect.value).projectId = id;
      if (state.chat?.id === addSelect.value) state.chat.projectId = id;
      openProject(id);
    };

    show(project.name,
      el('div', { className: 'set-controls view-actions' },
        el('button', { type: 'button', className: 'btn', textContent: '‹ All projects', onclick: openProjects }),
        el('button', { type: 'button', className: 'btn solid', textContent: 'New chat here', onclick: async () => { dialog.close(); await newChatIn(id); } }),
        ...(others.length ? [addSelect] : [])),
      el('div', { className: 'view-list' }, ...(inProject.length ? inProject.map((c) => {
        const remove = el('button', { type: 'button', className: 'btn', textContent: 'Remove' });
        remove.setAttribute('aria-label', `Remove ${c.title} from this project`);
        remove.onclick = async () => {
          await api(`chats/${c.id}`, { method: 'PATCH', body: { projectId: null } });
          delete c.projectId;
          if (state.chat?.id === c.id) delete state.chat.projectId;
          openProject(id);
        };
        return el('div', { className: 'view-row split' },
          el('button', { type: 'button', className: 'view-open', onclick: () => openFromView(c.id) },
            el('span', { className: 'view-title', textContent: c.title }), el('span', { className: 'view-time', textContent: timeAgo(c.updated) })),
          remove);
      }) : [el('p', { className: 'set-desc', textContent: 'No chats here yet.' })])),
      form([
        { name: 'name', label: 'Name', value: project.name },
        { name: 'instructions', label: 'Instructions for every chat in this project', value: project.instructions, multiline: true, rows: 4 },
        { name: 'workspace', label: 'Folder for new chats, full path', value: project.workspace ?? '' },
      ], 'Save changes', async (values) => {
        state.projects = await api(`projects/${id}`, { method: 'PATCH', body: values });
        openProject(id);
      }),
      el('button', {
        type: 'button', className: 'btn view-danger', textContent: 'Delete project',
        onclick: async () => {
          if (!confirm(`Delete the project "${project.name}"? Its chats stay, and just leave the project.`)) return;
          state.projects = await api(`projects/${id}`, { method: 'DELETE' });
          for (const c of state.chats) if (c.projectId === id) delete c.projectId;
          if (state.chat?.projectId === id) delete state.chat.projectId;
          openProjects();
        },
      }));
  }

  // ------------------------------------------------ artifacts

  async function openArtifacts() {
    const list = await api('artifacts');
    show('Artifacts',
      el('div', { className: 'set-controls view-actions' }, el('button', {
        type: 'button', className: 'btn solid', textContent: 'New artifact', onclick: () => { dialog.close(); startArtifact(); },
      })),
      el('div', { className: 'view-list' }, ...(list.length ? list.map((a) => el('button', {
        type: 'button', className: 'view-row', onclick: () => { dialog.close(); openArtifact(a.id); },
      }, el('span', { className: 'view-title', textContent: a.title }),
      el('span', { className: 'set-desc', textContent: `${a.kind === 'html' ? 'Page' : 'Document'} · ${timeAgo(a.created)}` }))) : [
        el('p', { className: 'set-desc', textContent: 'Nothing yet. Ask a model for a page, an app or a long document.' }),
      ])));
  }

  async function openArtifact(id) {
    let artifact;
    try {
      artifact = await api(`artifacts/${id}`);
    } catch (err) {
      alert(err.message);
      return;
    }
    const isPage = artifact.kind === 'html';
    let view;
    if (isPage) {
      view = el('iframe', { className: 'artifact-frame', title: artifact.title, srcdoc: artifactDocument(artifact.content) });
      view.setAttribute('sandbox', 'allow-scripts');
    } else {
      view = el('div', { className: 'artifact-doc text' });
      view.innerHTML = markdown(artifact.content);
    }

    const download = el('button', {
      type: 'button', className: 'btn', textContent: 'Download',
      onclick: () => {
        const link = el('a', {
          href: URL.createObjectURL(new Blob([artifact.content], { type: isPage ? 'text/html' : 'text/markdown' })),
          download: `${artifact.title.replace(/[^\w -]+/g, '').trim() || 'artifact'}.${isPage ? 'html' : 'md'}`,
        });
        link.click();
        URL.revokeObjectURL(link.href);
      },
    });
    const copy = el('button', {
      type: 'button', className: 'btn', textContent: 'Copy',
      onclick: async () => {
        copy.textContent = (await copyText(artifact.content)) ? 'Copied' : 'Could not copy';
        setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
      },
    });
    const remove = el('button', {
      type: 'button', className: 'btn', textContent: 'Delete',
      onclick: async () => {
        if (!confirm(`Delete "${artifact.title}"? This cannot be undone.`)) return;
        await api(`artifacts/${id}`, { method: 'DELETE' });
        viewer.close();
      },
    });
    const close = el('button', { type: 'button', className: 'icon set-close', title: 'Close', textContent: '×', onclick: () => viewer.close() });
    close.setAttribute('aria-label', 'Close artifact');
    viewer.replaceChildren(el('div', { className: 'viewer-shell' },
      el('div', { className: 'viewer-head' }, el('h2', { textContent: artifact.title }), el('span', { className: 'menu-gap' }), copy, download, remove, close),
      view));
    if (!viewer.open) viewer.showModal();
  }

  // ------------------------------------------------ scheduled

  async function openScheduled() {
    state.tasks = await api('scheduled/seen', { method: 'POST' });
    onTasksChanged();
    renderScheduled();
    // Runs happen in the background, so keep this view current while it is open.
    const refresh = setInterval(async () => {
      if (!dialog.open) return;
      const fresh = await api('state').catch(() => null);
      if (!fresh || JSON.stringify(fresh.tasks) === JSON.stringify(state.tasks)) return;
      state.tasks = fresh.tasks;
      state.chats = fresh.chats;
      if (!dialog.querySelector('.set-form :focus')) renderScheduled();
    }, 3000);
    closeHook = () => {
      clearInterval(refresh);
      api('scheduled/seen', { method: 'POST' }).then((t) => { state.tasks = t; onTasksChanged(); }).catch((err) => console.warn('Could not mark scheduled tasks seen:', err?.message ?? err));
    };
  }

  function renderScheduled() {
    const modelSelect = el('select', { name: 'model', className: 'set-select' });
    modelSelect.setAttribute('aria-label', 'Model');
    for (const p of state.providers) {
      if (!p.available) continue;
      const group = el('optgroup', { label: p.name });
      for (const model of p.models) group.append(el('option', { value: `${p.id}|${model}`, textContent: prettyModel(model) }));
      modelSelect.append(group);
    }
    modelSelect.value = `${state.selection.provider}|${state.selection.model}`;

    const often = el('select', { name: 'often', className: 'set-select' },
      el('option', { value: 'daily', textContent: 'Every day at' }),
      el('option', { value: 'hourly', textContent: 'Every few hours' }));
    often.setAttribute('aria-label', 'How often');
    const time = el('input', { type: 'time', name: 'time', value: '09:00', className: 'set-input set-short' });
    time.setAttribute('aria-label', 'Time of day');
    const hours = el('input', { type: 'number', name: 'hours', min: 1, max: 168, value: 6, className: 'set-input set-short', hidden: true });
    hours.setAttribute('aria-label', 'Number of hours');
    often.onchange = () => { time.hidden = often.value !== 'daily'; hours.hidden = often.value !== 'hourly'; };

    const rows = state.tasks.map((task) => {
      const toggle = el('input', { type: 'checkbox', className: 'set-switch', checked: task.enabled });
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-label', `Enable ${task.name}`);
      toggle.onchange = async () => {
        state.tasks = await api(`scheduled/${task.id}`, { method: 'PATCH', body: { enabled: toggle.checked } });
        renderScheduled();
      };
      const status = [
        `${task.when} · ${prettyModel(task.model)}`,
        task.running ? 'Running now…' : task.enabled ? `Next ${new Date(task.next).toLocaleString()}` : 'Paused',
      ].join(' · ');
      const runs = (task.runs ?? []).map((id) => state.chats.find((c) => c.id === id)).filter(Boolean);
      return el('div', { className: 'view-task' },
        el('div', { className: 'set-row' },
          el('div', { className: 'set-text' },
            el('div', { className: 'set-label', textContent: task.name }),
            el('div', { className: 'set-desc', textContent: status }),
            ...(task.lastError ? [el('div', { className: 'panel-error', textContent: `Last run failed: ${task.lastError}` })] : [])),
          el('div', { className: 'set-controls' },
            toggle,
            el('button', {
              type: 'button', className: 'btn', textContent: 'Run now', disabled: !!task.running,
              onclick: async () => {
                task.running = true;
                renderScheduled();
                state.tasks = await api(`scheduled/${task.id}/run`, { method: 'POST' });
              },
            }),
            el('button', {
              type: 'button', className: 'btn', textContent: 'Delete',
              onclick: async () => {
                if (!confirm(`Delete the task "${task.name}"? The chats it already made stay.`)) return;
                state.tasks = await api(`scheduled/${task.id}`, { method: 'DELETE' });
                const fresh = await api('state');
                state.chats = fresh.chats;
                onTasksChanged();
                renderScheduled();
              },
            }))),
        ...(runs.length ? [el('div', { className: 'view-runs' }, ...runs.map((c) => el('button', {
          type: 'button', className: 'btn', textContent: timeAgo(c.updated), title: c.title, onclick: () => openFromView(c.id),
        })))] : []));
    });

    show('Scheduled',
      el('p', { className: 'set-desc set-intro', textContent: 'Sends a prompt to a model on a schedule, and each run makes a chat. Runs only while Canto is open, with no tools or folder access.' }),
      el('div', { className: 'view-list' }, ...rows),
      form([
        { name: 'name', label: 'Name', placeholder: 'Morning study plan' },
        { name: 'prompt', label: 'What should the model do?', placeholder: 'Give me one data science concept to learn today, with a small exercise.', multiline: true, rows: 3 },
        { custom: el('div', { className: 'set-controls view-schedule' }, often, time, hours, modelSelect) },
      ], 'Create task', async (values) => {
        const [provider, ...model] = String(values.model).split('|');
        state.tasks = await api('scheduled', {
          method: 'POST',
          body: {
            name: values.name, prompt: values.prompt, provider, model: model.join('|'),
            schedule: values.often === 'daily' ? { type: 'daily', time: values.time } : { type: 'hourly', hours: Number(values.hours) },
          },
        });
        renderScheduled();
      }));
  }

  return { openSearch, openProjects, openProject, openArtifacts, openArtifact, openScheduled };
}
