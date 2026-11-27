// /api/chats* HTTP routes extracted from server.js (Tier 3 Slice 2).
// Exports createChatRoutes(ctx) -> async handleChatRoute(req, res, segments).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findUndoTarget, restoreCheckpoint } from '../lib/checkpoints.js';
import { readJob, removeJob, progressOf, scoreOf, setJobState, readCost } from '../lib/jobs.js';
import { waitView } from '../lib/jobwait.js';
import { toModelMessages } from '../lib/markers.js';
import { memorySummary } from '../lib/memory.js';
import { MODES, CONTEXT_PRESETS } from '../lib/modes.js';
import { SideError, runSide } from '../lib/sidechat.js';
import { dropSpills, removeSpills, spillDirOf } from '../lib/spill.js';
import { validateWorkspace, resolveInside, ToolError } from '../lib/tools.js';

export function createChatRoutes(ctx) {
  const {
    sendJson, readJson, dataPath, themeIds,
    getChats, setChats, getSettings, getProjects, getAllowedFolders,
    pendingApprovals, runningTurns, autoJobs,
    save, findChat, summary, removeOrphanedFiles, providers, cooldowns,
    runTurn, autoState, scheduleAuto, forgetAuto, applyBlockerAnswer,
    teamCandidates, composeSystem, enabledSkills, chatAgents, chatMemory,
  } = ctx;

  const sideBusy = new Set();

  return async function handleChatRoute(req, res, segments) {
    if (segments[0] !== 'chats') return sendJson(res, 404, { error: 'Not found' });

    if (segments.length === 1 && req.method === 'GET') return sendJson(res, 200, getChats().map(summary));

    if (segments.length === 1 && req.method === 'POST') {
      const body = await readJson(req);
      const settings = getSettings();
      const chat = {
        id: randomUUID(), title: 'New chat', pinned: false, updated: Date.now(), messages: [],
        theme: themeIds.has(body.theme) ? body.theme : 'ember',
        provider: typeof body.provider === 'string' ? body.provider : null,
        model: typeof body.model === 'string' ? body.model : null,
        workspace: null, mode: settings.defaultMode,
        ...(settings.defaultContext ? { context: settings.defaultContext } : {}),
        ...(settings.defaultTeam === 'off' ? { team: 'off' } : {}),
        ...(settings.defaultVerifyCmd?.trim() ? { verifyCmd: settings.defaultVerifyCmd.trim() } : {}),
      };
      if (typeof body.workspace === 'string' && body.workspace) {
        try {
          chat.workspace = await validateWorkspace(body.workspace);
        } catch (err) {
          if (!(err instanceof ToolError)) throw err;
          return sendJson(res, 400, { error: err.message });
        }
      }
      const project = getProjects().find((p) => p.id === body.projectId);
      if (project) {
        chat.projectId = project.id;
        chat.workspace = project.workspace;
      }
      getChats().push(chat);
      await save();
      return sendJson(res, 201, chat);
    }

    const chat = findChat(segments[1]);
    if (!chat) return sendJson(res, 404, { error: 'Chat not found.' });

    if (segments[2] === 'send' && req.method === 'POST') return runTurn(req, res, chat, await readJson(req));

    // ------------------------------------------------ job endpoints
    if (segments[2] === 'job' && segments[3] === 'approve' && req.method === 'POST') {
      const job = await readJob(dataPath('jobs'), chat.id).catch(() => null);
      if (!job) return sendJson(res, 404, { error: 'This chat has no job.' });
      if (job.state !== 'planning') return sendJson(res, 409, { error: `The plan is not waiting for approval (the job is ${job.state}).` });
      await setJobState(dataPath('jobs'), chat.id, 'approved');
      Object.assign(autoState(chat.id), { count: 0, errorsInRow: 0, idleTurns: 0, stopped: false });
      scheduleAuto(chat);
      return sendJson(res, 200, { ok: true, state: 'approved' });
    }
    if (segments[2] === 'job' && segments[3] === 'blocker' && req.method === 'POST') {
      const body = await readJson(req);
      if (typeof body.url !== 'string' || !(await readJob(dataPath('jobs'), chat.id).catch(() => null))) return sendJson(res, 404, { error: 'That source is not in this chat\'s job.' });
      try {
        await applyBlockerAnswer(chat, body.url, body.answer);
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        return sendJson(res, 400, { error: err.message });
      }
      return sendJson(res, 200, { ok: true });
    }
    if (segments[2] === 'job' && req.method === 'GET') {
      const job = await readJob(dataPath('jobs'), chat.id).catch(() => null);
      if (!job) return sendJson(res, 200, { job: null });
      return sendJson(res, 200, { job: { title: job.title, state: job.state, ...progressOf(job), busy: !!chat.busy, messages: chat.messages.length, auto: !!autoJobs.get(chat.id)?.timer, ...(autoJobs.get(chat.id)?.wait ? { wait: waitView(autoJobs.get(chat.id).wait) } : {}), ...(scoreOf(job) ? { review: scoreOf(job) } : {}), tokens: (await readCost(dataPath('jobs'), chat.id).catch(() => null))?.total ?? 0, next: job.items.filter((i) => !i.done).slice(0, 3).map((i) => i.text) } });
    }

    // ------------------------------------------------ side chat
    if (segments[2] === 'side') {
      if (req.method === 'GET') return sendJson(res, 200, { side: chat.side ?? [] });
      if (req.method === 'DELETE') {
        chat.side = [];
        await save();
        return sendJson(res, 200, { side: [] });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      if (sideBusy.has(chat.id)) return sendJson(res, 409, { error: 'The side chat is still answering.' });
      sideBusy.add(chat.id);
      try {
        const { text } = await readJson(req);
        let { ready } = await teamCandidates('light');
        if (!ready.length) ({ ready } = await teamCandidates('standard'));
        const message = await runSide({
          chat, text, candidates: ready, providers,
          note: (candidate, err) => cooldowns.note(candidate.provider, candidate.model, err),
        });
        await save();
        return sendJson(res, 200, { message, side: chat.side });
      } catch (err) {
        if (!(err instanceof SideError)) throw err;
        return sendJson(res, err.status, { error: err.message });
      } finally {
        sideBusy.delete(chat.id);
      }
    }

    // ------------------------------------------------ rewind, revert, fork
    if (segments[2] === 'rewind' && req.method === 'POST') {
      if (chat.busy) return sendJson(res, 409, { error: 'Wait for the current reply to finish.' });
      const { messageId } = await readJson(req);
      let at = chat.messages.findIndex((m) => m.id === messageId);
      if (at === -1 || chat.messages[at].role !== 'assistant') return sendJson(res, 400, { error: 'That reply cannot be retried.' });
      while (at > 0 && chat.messages[at - 1].role === 'assistant') at--;
      const removed = chat.messages.splice(at);
      chat.updated = Date.now();
      await save();
      await removeOrphanedFiles(removed);
      await removeSpills(spillDirOf(dataPath('jobs'), chat.id), removed);
      return sendJson(res, 200, chat);
    }

    if (segments[2] === 'revert' && req.method === 'POST') {
      if (chat.busy) return sendJson(res, 409, { error: 'Wait for the current reply to finish.' });
      const { messageId } = await readJson(req);
      const at = chat.messages.findIndex((m) => m.id === messageId);
      if (at === -1 || chat.messages[at].role !== 'user') return sendJson(res, 400, { error: 'That message cannot be reverted.' });
      const removed = chat.messages.splice(at);
      chat.updated = Date.now();
      await save();
      await removeOrphanedFiles(removed);
      await removeSpills(spillDirOf(dataPath('jobs'), chat.id), removed);
      return sendJson(res, 200, chat);
    }

    if (segments[2] === 'fork' && req.method === 'POST') {
      const { messageId } = await readJson(req);
      const at = chat.messages.findIndex((m) => m.id === messageId);
      if (at === -1) return sendJson(res, 400, { error: 'That message cannot be branched from.' });
      const branch = structuredClone({ ...chat, messages: chat.messages.slice(0, at + 1) });
      Object.assign(branch, {
        id: randomUUID(), title: `${chat.title} (branch)`.slice(0, 80), updated: Date.now(), busy: false, pinned: false,
        mode: getSettings().defaultMode,
      });
      dropSpills(branch.messages);
      delete branch.autoEdits;
      delete branch.verifyCmd;
      delete branch.side;
      delete branch.scheduled;
      delete branch.taskId;
      getChats().push(branch);
      await save();
      return sendJson(res, 201, branch);
    }

    if (segments[2] === 'undo' && req.method === 'POST') {
      if (chat.busy) return sendJson(res, 409, { error: 'Wait for the current reply to finish.' });
      const body = await readJson(req).catch(() => ({}));
      const target = findUndoTarget(chat.messages, typeof body.messageId === 'string' ? body.messageId : null);
      if (!target) return sendJson(res, 400, { error: 'Nothing to undo in this chat.' });
      const roots = [...new Set([chat.workspace, ...getAllowedFolders()].filter(Boolean))];
      if (!roots.length) return sendJson(res, 400, { error: 'No folder is connected.' });
      try {
        const result = await restoreCheckpoint(roots, target.files, { resolveInside });
        target.message.undone = true;
        chat.updated = Date.now();
        await save();
        return sendJson(res, 200, { ok: true, messageId: target.message.id, ...result });
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        return sendJson(res, 400, { error: err.message });
      }
    }

    // ------------------------------------------------ terminal, context, memory
    if (segments[2] === 'terminal' && req.method === 'POST') {
      const folder = await stat(chat.workspace ?? '').then((s) => (s.isDirectory() ? chat.workspace : null), () => null) ?? os.homedir();
      const launch = (command, args) => new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd: folder, detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
      try {
        await launch('wt.exe', ['-d', folder]);
        return sendJson(res, 200, { opened: 'Windows Terminal', folder });
      } catch { /* Windows Terminal is not installed. Try plain PowerShell. */ }
      try {
        await launch('cmd.exe', ['/c', 'start', 'powershell']);
        return sendJson(res, 200, { opened: 'PowerShell', folder, note: 'Windows Terminal was not found, so PowerShell opened instead.' });
      } catch (err) {
        return sendJson(res, 500, { error: `Could not open a terminal: ${err.message}` });
      }
    }

    if (segments[2] === 'context' && req.method === 'GET') {
      const settings = getSettings();
      const system = await composeSystem(chat);
      const size = (list) => list.reduce((n, m) => n + (m.text?.length ?? 0), 0);
      const whole = size(toModelMessages(chat.messages));
      const sent = size(toModelMessages(chat.messages, new Map(), { trimOld: !!settings.saveTokens }));
      const turns = chat.messages.filter((m) => m.role === 'assistant' && m.usage);
      const total = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
      for (const m of turns) for (const key of Object.keys(total)) total[key] += m.usage[key] ?? 0;
      return sendJson(res, 200, {
        system: { ...system.parts, total: system.text.length },
        repoMapText: system.repoMapText || '',
        history: { sent, whole, messages: chat.messages.length },
        lastTurn: turns.at(-1)?.usage ?? null,
        total: turns.length ? total : null,
        saveTokens: !!settings.saveTokens,
        autoSkills: settings.autoSkills ? enabledSkills().length : 0,
        agents: (await chatAgents([chat.workspace, ...getAllowedFolders()].find(Boolean))).map((a) => a.name),
      });
    }

    if (segments[2] === 'memory' && segments.length === 3 && req.method === 'GET') {
      const folder = [chat.workspace, ...getAllowedFolders()].find(Boolean) ?? null;
      const files = memorySummary(await chatMemory(folder, chat));
      return sendJson(res, 200, {
        enabled: getSettings().claudeMd,
        folder,
        files,
        user: path.join(os.homedir(), '.claude', 'CLAUDE.md'),
        project: chat.workspace ? path.join(chat.workspace, 'CLAUDE.md') : null,
      });
    }

    if (segments[2] === 'memory' && segments[3] === 'open' && req.method === 'POST') {
      const { file } = await readJson(req);
      const folder = [chat.workspace, ...getAllowedFolders()].find(Boolean) ?? null;
      const known = memorySummary(await chatMemory(folder)).map((f) => f.path);
      const creatable = [path.join(os.homedir(), '.claude', 'CLAUDE.md'), chat.workspace && path.join(chat.workspace, 'CLAUDE.md')].filter(Boolean);
      const same = (a, b) => typeof a === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
      const target = known.find((k) => same(file, k)) ?? creatable.find((c) => same(file, c));
      if (!target) return sendJson(res, 400, { error: 'That is not one of the CLAUDE.md files for this chat.' });
      if (!known.some((k) => same(target, k))) {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, '# CLAUDE.md\n\n', { flag: 'wx' }).catch((err) => { if (err.code !== 'EEXIST') throw err; });
      }
      const editor = process.platform === 'win32' ? 'notepad.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      const child = spawn(editor, process.platform === 'darwin' ? ['-t', target] : [target], { detached: true, stdio: 'ignore' });
      child.on('error', (err) => console.error('Could not open the editor:', err.message));
      child.unref();
      return sendJson(res, 200, { opened: target });
    }

    // ------------------------------------------------ approve, stop, CRUD
    if (segments[2] === 'approve' && req.method === 'POST') {
      const { id, decision } = await readJson(req);
      const pending = pendingApprovals.get(id);
      if (!pending || pending.chatId !== chat.id) return sendJson(res, 404, { error: 'That request is no longer waiting.' });
      if (!['allow', 'deny', 'allow_edits'].includes(decision)) return sendJson(res, 400, { error: 'Invalid decision.' });
      pending.resolve(decision);
      return sendJson(res, 200, { ok: true });
    }

    if (segments[2] === 'stop' && req.method === 'POST') {
      const rounds = autoState(chat.id);
      rounds.stopped = true;
      clearTimeout(rounds.timer);
      rounds.timer = null;
      const running = runningTurns.get(chat.id);
      if (!running) return sendJson(res, 404, { error: 'This chat is not working.' });
      running.abort();
      return sendJson(res, 200, { ok: true });
    }

    if (segments.length !== 2) return sendJson(res, 404, { error: 'Not found' });
    if (req.method === 'GET') return sendJson(res, 200, chat);

    if (req.method === 'PATCH') {
      const body = await readJson(req);
      if (body.workspace !== undefined) {
        if (chat.busy) return sendJson(res, 409, { error: 'Wait for the current reply to finish.' });
        try {
          const nextWorkspace = body.workspace === null ? null : await validateWorkspace(body.workspace);
          if (chat.workspace && nextWorkspace !== chat.workspace && chat.verifyCmd !== 'auto') delete chat.verifyCmd;
          chat.workspace = nextWorkspace;
        } catch (err) {
          if (!(err instanceof ToolError)) throw err;
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (MODES.includes(body.mode)) {
        chat.mode = body.mode;
        delete chat.autoEdits;
      }
      if (typeof body.title === 'string' && body.title.trim()) chat.title = body.title.trim().slice(0, 80);
      if (typeof body.pinned === 'boolean') chat.pinned = body.pinned;
      if (typeof body.study === 'boolean') chat.study = body.study;
      if (body.context === null || body.context === '') delete chat.context;
      else if (CONTEXT_PRESETS.includes(body.context)) chat.context = body.context;
      if (body.team === 'auto' || body.team === 'off') chat.team = body.team;
      if (body.verifyCmd === null || body.verifyCmd === '') delete chat.verifyCmd;
      else if (typeof body.verifyCmd === 'string' && body.verifyCmd.trim()) {
        const trimmed = body.verifyCmd.trim().slice(0, 300);
        chat.verifyCmd = /^auto$/i.test(trimmed) ? 'auto' : trimmed;
      }
      if (body.projectId === null) delete chat.projectId;
      else if (getProjects().some((p) => p.id === body.projectId)) chat.projectId = body.projectId;
      if (body.scheduled === false) { delete chat.scheduled; delete chat.taskId; }
      if (themeIds.has(body.theme)) { chat.theme = body.theme; chat.frost = body.frost === true; }
      if (providers[body.provider] && typeof body.model === 'string') { chat.provider = body.provider; chat.model = body.model; }
      await save();
      return sendJson(res, 200, { ...summary(chat), verifyCmd: chat.verifyCmd ?? null });
    }

    if (req.method === 'DELETE') {
      if (chat.busy) return sendJson(res, 409, { error: 'Wait for the current reply to finish.' });
      setChats(getChats().filter((c) => c !== chat));
      await save();
      await removeOrphanedFiles(chat.messages);
      forgetAuto(chat.id);
      await removeJob(dataPath('jobs'), chat.id).catch((err) => console.error('Could not delete the job:', err.message));
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  };
}
