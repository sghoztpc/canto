// Non-chat /api/* HTTP routes extracted from server.js (Tier 3 Slice 1).
// Exports createAdminRoutes(ctx) -> async handleAdminRoute(req, res, pathname, segments) -> boolean.
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PRESETS, API_PREFIX, dropModelCache, publicView } from '../lib/apiproviders.js';
import { AttachmentError, MAX_UPLOAD_BYTES } from '../lib/attachments.js';
import { validateConnector, connectorCommand } from '../lib/connectors.js';
import { estimateTokens } from '../lib/contextsize.js';
import { cleanCrews } from '../lib/crew.js';
import { emptyProfile, learnerSummary } from '../lib/learner.js';
import { MemoryError, approvePending, journeyList, listPending, rejectPending } from '../lib/learnstore.js';
import { listSkillProposals, rejectProposal, saveProposal, undoAny } from '../lib/skillproposals.js';
import { listLearnedUsage, pinSkill, readCuratorState, recordCreated, restoreSkill } from '../lib/curator.js';
import { saveLearnedSkill } from '../lib/learnskill.js';
import { hasOmniRouteKey, saveOmniRouteKey } from '../lib/omniroute.js';
import { buildProviderList } from '../lib/providerlist.js';
import { judgedReview, MODULE_FILE_CAP } from '../lib/review.js';
import { parseRoleEntry } from '../lib/roles.js';
import { ScheduleError, createTask, nextRun } from '../lib/schedule.js';
import { mergeSettings } from '../lib/settings.js';
import { skillPrompt } from '../lib/skills.js';
import { loadStandard } from '../lib/standards.js';
import { validateWorkspace, ToolError } from '../lib/tools.js';

export function createAdminRoutes(ctx) {
  const {
    sendJson, readJson, readBytes, dataPath, DATA_FILE, themeIds, RESERVED_COMMANDS,
    getChats, getSettings, setSettings, getProjects, setProjects, getTasks, setTasks,
    getPlugins, setPlugins, getAllowedFolders, setAllowedFolders, getConnectorConfigs, setConnectorConfigs,
    getLearner, setLearner, getSkills, getSkillGroups, getDeadModels,
    save, saveSettings, saveJson, providers, apiStore, listsFull, registerApiProviders, forgetProvider,
    cooldowns, usage, usageView, attachments, artifacts, connectors, connectorSummary, summary,
    skillSummary, findSkill, scanSkills, claudeCodeFolders, chatAgents, taskSummary, runTask,
    checkDeadModels, modelContext, judgeWithReviewers, startSignin, learnReview, curator = null, skillUsage = null,
  } = ctx;

  return async function handleAdminRoute(req, res, pathname, segments) {
    if (req.method === 'GET' && pathname === '/api/state') {
      const list = await Promise.all(Object.values(providers).map(async (p) => ({ id: p.id, name: p.name, ...(await p.available()) })));
      sendJson(res, 200, {
        providers: list, chats: getChats().map(summary), settings: getSettings(), dataFolder: path.dirname(DATA_FILE),
        connectors: connectorSummary(), plugins: getPlugins(), skills: skillSummary(), folders: getAllowedFolders(), learner: learnerSummary(getLearner()),
        projects: getProjects(), tasks: taskSummary(), usage: usageView(),
        agents: (await chatAgents(os.homedir())).map(({ name, model, effort, permissionMode, tools }) => ({ name, model, effort, permissionMode, tools })),
      });
      return true;
    }

    // ------------------------------------------------ usage & providers
    if (pathname === '/api/api-providers') {
      if (req.method === 'GET') {
        sendJson(res, 200, { providers: (await apiStore.load()).map(publicView), presets: Object.entries(PRESETS).map(([id, p]) => ({ id, name: p.name, keyUrl: p.keyUrl, keyless: !!p.keyless, keyOptional: !!p.keyOptional, note: p.note ?? null, ...(p.fields ? { fields: p.fields.map(({ name, label, placeholder }) => ({ name, label, placeholder })) } : {}) })) });
        return true;
      }
      if (req.method === 'POST') {
        try { await apiStore.add(await readJson(req)); } catch (err) { sendJson(res, 400, { error: err.message }); return true; }
        await registerApiProviders();
        sendJson(res, 200, { providers: (await apiStore.load()).map(publicView) });
        return true;
      }
    }
    if (pathname.startsWith('/api/api-providers/')) {
      const id = decodeURIComponent(pathname.slice('/api/api-providers/'.length));
      try {
        if (req.method === 'PATCH') {
          const body = await readJson(req);
          await apiStore.update(id, body);
          if (typeof body.apiKey === 'string') dropModelCache(`${API_PREFIX}${id}`);
          if (body.apiKey) cooldowns.clear(`${API_PREFIX}${id}`);
        } else if (req.method === 'DELETE') {
          await apiStore.remove(id);
          dropModelCache(`${API_PREFIX}${id}`);
          await forgetProvider(id);
        } else {
          sendJson(res, 405, { error: 'Not allowed' });
          return true;
        }
      } catch (err) { sendJson(res, 400, { error: err.message }); return true; }
      await registerApiProviders();
      sendJson(res, 200, { providers: (await apiStore.load()).map(publicView) });
      return true;
    }

    if (pathname === '/api/providers' && req.method === 'GET') {
      const list = Object.values(providers).filter((p) => p.id !== 'auto');
      const status = Object.fromEntries(await Promise.all(list.map(async (p) => [p.id, await p.available().catch((err) => ({ available: false, reason: err.message, models: [] }))])));
      sendJson(res, 200, buildProviderList({ providers: list, status, apiConfigs: await apiStore.load(), listsFull }));
      return true;
    }

    if (pathname === '/api/omniroute/key') {
      if (req.method === 'GET') { sendJson(res, 200, { hasKey: await hasOmniRouteKey() }); return true; }
      if (req.method === 'POST') {
        const { apiKey } = await readJson(req);
        try { await saveOmniRouteKey(apiKey ?? ''); } catch (err) { sendJson(res, 400, { error: err.message }); return true; }
        cooldowns.clear('omniroute');
        cooldowns.clear('codex');
        sendJson(res, 200, { hasKey: await hasOmniRouteKey() });
        return true;
      }
    }

    if (pathname === '/api/usage' && req.method === 'GET') { sendJson(res, 200, usageView()); return true; }
    if (pathname === '/api/usage/history' && req.method === 'GET') { sendJson(res, 200, { samples: usage.history() }); return true; }

    if (pathname === '/api/usage/refresh' && req.method === 'POST') {
      try {
        const reply = providers.claude.stream({
          system: 'Reply with one word.', messages: [{ role: 'user', text: 'ok' }],
          model: 'claude-haiku-5-5', effort: 'low', signal: AbortSignal.timeout(60_000),
        });
        for await (const _ of reply) { /* Only the limits it reports are wanted. */ }
        sendJson(res, 200, usageView());
      } catch (err) {
        sendJson(res, 502, { error: err.message });
      }
      return true;
    }

    // ------------------------------------------------ search
    if (pathname === '/api/search' && req.method === 'GET') {
      const query = (new URL(req.url, 'http://localhost').searchParams.get('q') ?? '').trim().toLowerCase();
      if (!query) { sendJson(res, 200, []); return true; }
      const results = [];
      for (const chat of [...getChats()].sort((a, b) => b.updated - a.updated)) {
        if (results.length >= 40) break;
        if (chat.title.toLowerCase().includes(query)) results.push({ chatId: chat.id, title: chat.title, snippet: null, updated: chat.updated });
        for (const message of chat.messages) {
          if (results.length >= 40) break;
          const text = message.parts.filter((p) => p.t === 'text').map((p) => p.text).join(' ');
          const at = text.toLowerCase().indexOf(query);
          if (at === -1) continue;
          const start = Math.max(0, at - 40);
          results.push({
            chatId: chat.id, messageId: message.id, title: chat.title, updated: message.at ?? chat.updated,
            snippet: `${start ? '…' : ''}${text.slice(start, at + query.length + 80).replace(/\s+/g, ' ')}`,
          });
        }
      }
      sendJson(res, 200, results);
      return true;
    }

    // ------------------------------------------------ artifacts
    if (segments[0] === 'artifacts') {
      if (segments.length === 1 && req.method === 'GET') { sendJson(res, 200, artifacts.list()); return true; }
      if (req.method === 'GET') {
        const saved = await artifacts.read(segments[1]);
        sendJson(res, saved ? 200 : 404, saved ?? { error: 'That artifact no longer exists.' });
        return true;
      }
      if (req.method === 'DELETE') {
        await artifacts.remove(segments[1]);
        sendJson(res, 200, artifacts.list());
        return true;
      }
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }

    // ------------------------------------------------ projects
    if (segments[0] === 'projects') {
      const cleaned = async (body, current = {}) => {
        const name = body.name === undefined ? current.name : String(body.name).trim().slice(0, 60);
        if (!name) throw new ToolError('Give the project a name.');
        const instructions = body.instructions === undefined ? (current.instructions ?? '') : String(body.instructions).slice(0, 8000);
        const folder = body.workspace === undefined ? (current.workspace ?? null) : (String(body.workspace ?? '').trim().replace(/^"(.*)"$/, '$1') || null);
        return { name, instructions, workspace: folder ? await validateWorkspace(folder) : null };
      };
      try {
        if (segments.length === 1 && req.method === 'POST') {
          const item = { id: randomUUID(), ...(await cleaned(await readJson(req))) };
          getProjects().push(item);
          await saveJson('projects.json', getProjects());
          sendJson(res, 201, getProjects());
          return true;
        }
        const project = getProjects().find((p) => p.id === segments[1]);
        if (!project) { sendJson(res, 404, { error: 'Project not found.' }); return true; }
        if (req.method === 'PATCH') {
          Object.assign(project, await cleaned(await readJson(req), project));
        } else if (req.method === 'DELETE') {
          setProjects(getProjects().filter((p) => p !== project));
          for (const chat of getChats()) if (chat.projectId === project.id) delete chat.projectId;
          await save();
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
          return true;
        }
        await saveJson('projects.json', getProjects());
        sendJson(res, 200, getProjects());
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        sendJson(res, 400, { error: err.message });
      }
      return true;
    }

    // ------------------------------------------------ scheduled tasks
    if (segments[0] === 'scheduled') {
      if (pathname === '/api/scheduled/seen' && req.method === 'POST') {
        for (const task of getTasks()) task.unseen = 0;
        await saveJson('scheduled.json', getTasks());
        sendJson(res, 200, taskSummary());
        return true;
      }
      if (segments.length === 1 && req.method === 'POST') {
        try {
          const task = createTask(await readJson(req));
          if (!providers[task.provider]) throw new ScheduleError('Choose a model.');
          getTasks().push(task);
        } catch (err) {
          if (!(err instanceof ScheduleError)) throw err;
          sendJson(res, 400, { error: err.message });
          return true;
        }
        await saveJson('scheduled.json', getTasks());
        sendJson(res, 201, taskSummary());
        return true;
      }
      const task = getTasks().find((t) => t.id === segments[1]);
      if (!task) { sendJson(res, 404, { error: 'Task not found.' }); return true; }
      if (segments[2] === 'run' && req.method === 'POST') {
        runTask(task).catch((err) => console.error(`Scheduled task ${task.name} failed:`, err.message));
        sendJson(res, 202, taskSummary());
        return true;
      }
      if (req.method === 'PATCH') {
        const { enabled } = await readJson(req);
        if (typeof enabled === 'boolean') {
          task.enabled = enabled;
          if (enabled) task.next = nextRun(task.schedule);
        }
      } else if (req.method === 'DELETE') {
        setTasks(getTasks().filter((t) => t !== task));
        for (const chat of getChats()) if (chat.taskId === task.id) { delete chat.scheduled; delete chat.taskId; }
        await save();
      } else {
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
      }
      await saveJson('scheduled.json', getTasks());
      sendJson(res, 200, taskSummary());
      return true;
    }

    // ------------------------------------------------ attachments
    if (segments[0] === 'uploads') {
      if (req.method === 'POST' && segments.length === 1) {
        const name = new URL(req.url, 'http://localhost').searchParams.get('name') ?? 'file';
        try {
          sendJson(res, 201, await attachments.save(name, await readBytes(req, MAX_UPLOAD_BYTES)));
        } catch (err) {
          if (!(err instanceof AttachmentError)) throw err;
          sendJson(res, 400, { error: err.message });
        }
        return true;
      }
      const meta = await attachments.meta(segments[1]);
      if (!meta) { sendJson(res, 404, { error: 'File not found.' }); return true; }
      if (req.method === 'DELETE') {
        await attachments.remove(meta.id);
        sendJson(res, 200, { ok: true });
        return true;
      }
      if (req.method === 'GET' && meta.kind === 'image') {
        res.writeHead(200, { 'content-type': meta.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
        res.end(await attachments.read(meta.id));
        return true;
      }
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }

    // ------------------------------------------------ dead models & eval
    if (segments[0] === 'models' && segments[1] === 'dead' && req.method === 'GET') {
      if (new URL(req.url, 'http://localhost').searchParams.get('check') === '1') await checkDeadModels();
      sendJson(res, 200, getDeadModels());
      return true;
    }

    if (segments[0] === 'eval' && segments[1] === 'review' && req.method === 'POST') {
      const body = await readJson(req);
      const files = (Array.isArray(body.files) ? body.files : []).filter((f) => typeof f?.path === 'string' && typeof f?.text === 'string');
      if (!files.length) { sendJson(res, 400, { error: 'Send files: [{path, text}].' }); return true; }
      const standard = await loadStandard(typeof body.standard === 'string' ? body.standard : 'course', { dataDir: dataPath('') });
      const ids = new Set(Array.isArray(body.checks) ? body.checks : []);
      const checks = standard.checks.filter((c) => (ids.size ? ids.has(c.id) : c.kind === 'judged'));
      const signal = AbortSignal.timeout(20 * 60_000);
      const inventory = typeof body.inventory === 'string' ? body.inventory : '(a test-set module; no source inventory)';
      if (typeof body.reviewer === 'string' && body.reviewer) {
        const { base, effort } = parseRoleEntry(body.reviewer);
        const at = base.indexOf(':');
        const pid = at > 0 ? base.slice(0, at) : '';
        const model = base.slice(at + 1);
        if (!Object.hasOwn(providers, pid) || !model) { sendJson(res, 400, { error: `Unknown reviewer "${body.reviewer}".` }); return true; }
        const status = await providers[pid].available().catch((err) => ({ available: false, reason: err.message }));
        if (!status.available) { sendJson(res, 503, { ok: false, unavailable: true, error: status.reason || 'not available' }); return true; }
        if (Array.isArray(status.models) && !status.models.includes(model)) { sendJson(res, 503, { ok: false, unavailable: true, error: 'that model is not offered now' }); return true; }
        const size = await modelContext(pid, model);
        const need = estimateTokens(files.reduce((n, f) => n + f.text.length, 0) + 8_000);
        if (need > size * 0.8) { sendJson(res, 200, { ok: false, tooSmall: true, error: `needs about ${need} tokens; ${pid}:${model} takes ${size}` }); return true; }
        const r = await judgedReview({ provider: providers[pid], model, effort: effort ?? 'high', standard, checks, inventory, files, sources: Array.isArray(body.sources) ? body.sources : [], signal, fileCap: MODULE_FILE_CAP });
        sendJson(res, r.ok ? 200 : 503, { ...r, reviewer: { provider: pid, model, effort } });
        return true;
      }
      const result = await judgeWithReviewers({ signal: AbortSignal.timeout(20 * 60_000), fileCap: MODULE_FILE_CAP, standard, checks, files, sources: Array.isArray(body.sources) ? body.sources : [], inventory });
      sendJson(res, result.ok ? 200 : 503, result);
      return true;
    }

    if (segments[0] === 'eval' && segments[1] === 'ask' && req.method === 'POST') {
      const body = await readJson(req);
      if (typeof body.model !== 'string' || typeof body.text !== 'string' || !body.text) { sendJson(res, 400, { error: 'Send model and text.' }); return true; }
      const { base, effort } = parseRoleEntry(body.model);
      const at = base.indexOf(':');
      const pid = at > 0 ? base.slice(0, at) : '';
      const model = base.slice(at + 1);
      if (!Object.hasOwn(providers, pid) || !model) { sendJson(res, 400, { error: `Unknown model "${body.model}".` }); return true; }
      const status = await providers[pid].available().catch((err) => ({ available: false, reason: err.message }));
      if (!status.available) { sendJson(res, 503, { ok: false, unavailable: true, error: status.reason || 'not available' }); return true; }
      if (Array.isArray(status.models) && !status.models.includes(model)) { sendJson(res, 503, { ok: false, unavailable: true, error: 'that model is not offered now' }); return true; }
      const system = typeof body.system === 'string' ? body.system : '';
      const size = await modelContext(pid, model);
      const need = estimateTokens(body.text.length + system.length + 2_000);
      if (need > size * 0.8) { sendJson(res, 200, { ok: false, tooSmall: true, error: `needs about ${need} tokens; ${pid}:${model} takes ${size}` }); return true; }
      const usageCounts = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
      let reply = '';
      try {
        for await (const chunk of providers[pid].stream({ system, messages: [{ role: 'user', text: body.text }], model, effort: effort ?? 'high', signal: AbortSignal.timeout(10 * 60_000), onUsage: (u) => { for (const k of Object.keys(usageCounts)) usageCounts[k] += Number(u?.[k]) || 0; } })) {
          if (typeof chunk === 'string') reply += chunk;
        }
      } catch (err) { sendJson(res, 502, { ok: false, error: String(err.message ?? err).slice(0, 200) }); return true; }
      sendJson(res, 200, { ok: true, text: reply, usage: usageCounts });
      return true;
    }

    // ------------------------------------------------ learn-skill
    if (segments[0] === 'learn-skill' && segments.length === 1 && req.method === 'POST') {
      const body = await readJson(req);
      const agySkills = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'migrated-settings', 'skills');
      const agyTarget = await stat(agySkills).then((s) => (s.isDirectory() ? agySkills : null), () => null);
      try {
        const saved = await saveLearnedSkill({
          name: body.name,
          description: body.description,
          body: body.body,
          claudeHome: path.join(os.homedir(), '.claude'),
          agyPluginSkillsDir: agyTarget,
        });
        // Made by /learn-skill, so the weekly tidy-up may look after it (lib/curator.js).
        await recordCreated(dataPath('learning'), saved.slug, 'learn-skill').catch((err) => console.error('Skill usage not saved:', err.message));
        await scanSkills().catch((err) => console.error('Could not refresh skills index:', err.message));
        sendJson(res, 200, { ok: true, ...saved });
      } catch (err) {
        const msg = String(err.message ?? err);
        const isClientErr = /must be strings|required|exceeds|Invalid|already exists|Refusing/i.test(msg);
        sendJson(res, isClientErr ? 400 : 500, { error: msg });
      }
      return true;
    }

    // ------------------------------------------------ access & connectors
    if (segments[0] === 'access' && segments[1] === 'signin' && req.method === 'POST') {
      const body = await readJson(req);
      const result = await startSignin(body.url, typeof body.chatId === 'string' ? body.chatId : null);
      sendJson(res, result.status, result.error ? { error: result.error } : { ok: true });
      return true;
    }

    if (segments[0] === 'connectors') {
      if (req.method === 'POST' && segments.length === 1) {
        let config;
        try { config = validateConnector(await readJson(req)); } catch (err) {
          if (!(err instanceof ToolError)) throw err;
          sendJson(res, 400, { error: err.message });
          return true;
        }
        if (getConnectorConfigs().some((c) => c.name === config.name)) { sendJson(res, 400, { error: 'A connector with that name already exists.' }); return true; }
        getConnectorConfigs().push(config);
        await saveJson('connectors.json', getConnectorConfigs());
        await connectors.start(config);
        sendJson(res, 201, connectorSummary());
        return true;
      }
      const config = getConnectorConfigs().find((c) => c.id === segments[1]);
      if (!config) { sendJson(res, 404, { error: 'Connector not found.' }); return true; }
      if (segments[2] === 'command' && req.method === 'GET') { sendJson(res, 200, { command: connectorCommand(config) }); return true; }
      if (req.method === 'PATCH') {
        const { enabled } = await readJson(req);
        if (typeof enabled === 'boolean') {
          config.enabled = enabled;
          await saveJson('connectors.json', getConnectorConfigs());
          if (enabled) await connectors.start(config);
          else connectors.stop(config.id);
        }
        sendJson(res, 200, connectorSummary());
        return true;
      }
      if (req.method === 'DELETE') {
        connectors.stop(config.id);
        setConnectorConfigs(getConnectorConfigs().filter((c) => c !== config));
        await saveJson('connectors.json', getConnectorConfigs());
        sendJson(res, 200, connectorSummary());
        return true;
      }
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }

    // ------------------------------------------------ folders
    if (segments[0] === 'folders') {
      if (segments[1] === 'claude-code' && req.method === 'POST') {
        const found = await claudeCodeFolders();
        setAllowedFolders([...new Set([...getAllowedFolders(), ...found])]);
      } else if (segments.length === 1 && (req.method === 'POST' || req.method === 'DELETE')) {
        const { path: folder } = await readJson(req);
        if (req.method === 'DELETE') {
          setAllowedFolders(getAllowedFolders().filter((f) => f !== folder));
        } else {
          try {
            const real = await validateWorkspace(String(folder ?? '').trim().replace(/^"(.*)"$/, '$1'));
            if (!getAllowedFolders().includes(real)) getAllowedFolders().push(real);
          } catch (err) {
            if (!(err instanceof ToolError)) throw err;
            sendJson(res, 400, { error: err.message });
            return true;
          }
        }
      } else {
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
      }
      await saveJson('folders.json', getAllowedFolders());
      sendJson(res, 200, getAllowedFolders());
      return true;
    }

    // ------------------------------------------------ skills
    if (segments[0] === 'skills') {
      if (segments[1] === 'scan' && req.method === 'POST') {
        await scanSkills();
        sendJson(res, 200, skillSummary());
        return true;
      }
      if (segments[1] === 'groups' && req.method === 'PATCH') {
        const { group, enabled } = await readJson(req);
        if (typeof group !== 'string' || typeof enabled !== 'boolean' || !getSkills().items.some((s) => s.group === group)) { sendJson(res, 400, { error: 'Unknown group.' }); return true; }
        const skillGroups = getSkillGroups();
        if (enabled) delete skillGroups[group];
        else skillGroups[group] = false;
        await saveJson('skill-groups.json', skillGroups);
        sendJson(res, 200, skillSummary());
        return true;
      }
      if (segments[1] === 'expand' && req.method === 'POST') {
        const { command, input } = await readJson(req);
        const skill = findSkill(String(command ?? ''));
        if (!skill) { sendJson(res, 404, { error: `/${command} is not an enabled skill.` }); return true; }
        try {
          sendJson(res, 200, { text: await skillPrompt(skill, String(input ?? '').slice(0, 20_000)) });
        } catch (err) {
          sendJson(res, 410, { error: err.message });
        }
        return true;
      }
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }

    // ------------------------------------------------ plugins
    if (segments[0] === 'plugins') {
      if (req.method === 'POST' && segments.length === 1) {
        const body = await readJson(req);
        const name = String(body.name ?? '').trim().toLowerCase();
        const prompt = String(body.prompt ?? '').trim();
        if (!/^[a-z0-9-]{1,30}$/.test(name)) { sendJson(res, 400, { error: 'The name can use lowercase letters, numbers and hyphens, up to 30 characters.' }); return true; }
        if (RESERVED_COMMANDS.has(name) || getPlugins().some((p) => p.name === name) || getSkills().items.some((s) => s.command === name)) { sendJson(res, 400, { error: `/${name} is already in use.` }); return true; }
        if (!prompt) { sendJson(res, 400, { error: 'Write the prompt this command should send.' }); return true; }
        getPlugins().push({ id: randomUUID(), name, description: String(body.description ?? '').trim().slice(0, 80), prompt: prompt.slice(0, 20_000), enabled: true });
        await saveJson('plugins.json', getPlugins());
        sendJson(res, 201, getPlugins());
        return true;
      }
      const plugin = getPlugins().find((p) => p.id === segments[1]);
      if (!plugin) { sendJson(res, 404, { error: 'Plugin not found.' }); return true; }
      if (req.method === 'PATCH') {
        const { enabled } = await readJson(req);
        if (typeof enabled === 'boolean') plugin.enabled = enabled;
      } else if (req.method === 'DELETE') {
        setPlugins(getPlugins().filter((p) => p !== plugin));
      } else {
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
      }
      await saveJson('plugins.json', getPlugins());
      sendJson(res, 200, getPlugins());
      return true;
    }

    // ------------------------------------------------ learner, settings, export
    if (segments[0] === 'learner' && req.method === 'DELETE') {
      let learner = getLearner();
      if (segments[1]) delete learner.topics[decodeURIComponent(segments[1])];
      else { learner = emptyProfile(); setLearner(learner); }
      await saveJson('learner.json', learner);
      sendJson(res, 200, learnerSummary(learner));
      return true;
    }

    // ------------------------------------------------ learned memory: journey, undo, pending
    // GET  /api/learning                      -> { entries (newest first), pending }
    // POST /api/learning/journey/:id/undo     -> puts that store back as it was before the change
    // POST /api/learning/pending/:id/approve  -> saves a waiting memory change
    // DELETE /api/learning/pending/:id        -> drops it
    // POST /api/learning/skills/:id/save      -> saves a skill suggestion ({ name?, description?, body? } from Edit)
    // DELETE /api/learning/skills/:id         -> rejects it (the same idea is not suggested again)
    // POST /api/learning/learned/:name/pin    -> { pinned: true | false }; a pinned skill is never tidied
    // POST /api/learning/learned/:name/restore -> an archived or stale learned skill is active again
    // POST /api/learning/curator/run          -> runs the skill tidy-up now
    if (segments[0] === 'learning') {
      const dir = dataPath('learning');
      const claudeHome = path.join(os.homedir(), '.claude');
      const refreshSkills = async () => {
        await scanSkills().catch((err) => console.error('Could not refresh skills index:', err.message));
        await skillUsage?.refresh().catch((err) => console.error('Could not read skill usage:', err.message));
      };
      const fail = (err) => {
        if (!(err instanceof MemoryError)) throw err;
        sendJson(res, err.conflict ? 409 : 400, { error: err.message });
      };
      try {
        if (segments.length === 1 && req.method === 'GET') {
          sendJson(res, 200, {
            entries: await journeyList(dir, { limit: 100 }), pending: await listPending(dir), skills: await listSkillProposals(dir),
            // The learned-skills list must never stop the rest of the page from loading.
            learned: await listLearnedUsage(dir, { claudeHome }).catch((err) => { console.error('Learned skills not listed:', err.code ?? err.message); return []; }),
            curator: await readCuratorState(dir).catch(() => null),
          });
        } else if (segments.length === 2 && segments[1] === 'review' && req.method === 'GET') {
          // GET /api/learning/review?chat=ID -> the newest background memory review of that chat, or null
          const chatId = new URL(req.url, 'http://localhost').searchParams.get('chat') ?? '';
          sendJson(res, 200, { review: learnReview?.status(chatId.slice(0, 100)) ?? null });
        } else if (segments.length === 4 && segments[1] === 'journey' && segments[3] === 'undo' && req.method === 'POST') {
          const out = await undoAny(dir, segments[2], { claudeHome });
          if (out.undone) await refreshSkills();
          sendJson(res, 200, out);
        } else if (segments.length === 4 && segments[1] === 'pending' && segments[3] === 'approve' && req.method === 'POST') {
          sendJson(res, 200, await approvePending(dir, segments[2]));
        } else if (segments.length === 3 && segments[1] === 'pending' && req.method === 'DELETE') {
          sendJson(res, 200, await rejectPending(dir, segments[2]));
        } else if (segments.length === 4 && segments[1] === 'skills' && segments[3] === 'save' && req.method === 'POST') {
          const body = await readJson(req);
          const edits = {};
          for (const k of ['name', 'description', 'body']) if (typeof body?.[k] === 'string') edits[k] = body[k];
          const saved = await saveProposal(dir, segments[2], { claudeHome, edits });
          await refreshSkills();
          sendJson(res, 200, { ok: true, slug: saved.slug, journeyId: saved.journeyId });
        } else if (segments.length === 3 && segments[1] === 'skills' && req.method === 'DELETE') {
          sendJson(res, 200, await rejectProposal(dir, segments[2]));
        } else if (segments.length === 4 && segments[1] === 'learned' && segments[3] === 'pin' && req.method === 'POST') {
          const body = await readJson(req);
          sendJson(res, 200, await pinSkill(dir, segments[2], body?.pinned === true, { claudeHome }));
        } else if (segments.length === 4 && segments[1] === 'learned' && segments[3] === 'restore' && req.method === 'POST') {
          const out = await restoreSkill(dir, segments[2], { claudeHome });
          await refreshSkills();
          sendJson(res, 200, out);
        } else if (segments.length === 3 && segments[1] === 'curator' && segments[2] === 'run' && req.method === 'POST') {
          if (!curator) throw new MemoryError('The skill tidy-up is not running.');
          const out = await curator.run({ force: true });
          sendJson(res, 200, { staled: out?.staled ?? [], archived: out?.archived ?? [], skipped: (out?.skipped ?? []).length });
        } else {
          sendJson(res, 404, { error: 'Not found' });
        }
      } catch (err) {
        fail(err);
      }
      return true;
    }

    if (segments[0] === 'settings' && req.method === 'PATCH') {
      const next = mergeSettings(getSettings(), await readJson(req), themeIds);
      next.crews = cleanCrews(next.crews, (id) => !!providers[id]);
      setSettings(next);
      await saveSettings();
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === '/api/export' && req.method === 'GET') { sendJson(res, 200, getChats()); return true; }

    return false;
  };
}
