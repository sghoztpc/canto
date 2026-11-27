// Tool execution, OCR/vision, subagents, role/team routing, and dead-model checks extracted from server.js (Tier 3 Slice 5).
// Exports planTask and createToolsAndAgents(ctx).
import { randomUUID } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { agentReport, agentRole, agentSystem, loadAgents } from '../lib/agents.js';
import { dsmlToolCall } from '../lib/apiproviders.js';
import { loadHooks, runHooks } from '../lib/hooks.js';
import { readImages, ImageError } from '../lib/images.js';
import { classRankOf, roundOutcome } from '../lib/jobguards.js';
import { LOCK_REFUSAL, isLocked } from '../lib/jobloop.js';
import { runJobTool, readJob, readCostLines } from '../lib/jobs.js';
import { PLAN_REFUSAL, refusedWhilePlanning } from '../lib/jobstate.js';
import { recordOutcome, learnedOrder } from '../lib/learnorder.js';
import { MemoryError, runMemoryTool } from '../lib/learnstore.js';
import { capEffort, effortPrompt, LADDER } from '../lib/levels.js';
import { MarkerStream, parseToolCall, toModelMessages, invokeToolCall, jsonToolCall, CONTINUE } from '../lib/markers.js';
import { decide, isReadOnlyConnectorTool, modeOf } from '../lib/modes.js';
import { ProviderError } from '../lib/providers.js';
import { OUTLINE_REFUSAL } from '../lib/quotes.js';
import { RepeatGuard, repeatNote } from '../lib/repeatguard.js';
import { listsFromSettings } from '../lib/reviewers.js';
import { roleReady } from '../lib/roles.js';
import { ROUTER_SYSTEM, answersQuestion, heuristic, manySources, parseRoute, routerMessage } from '../lib/router.js';
import { readSkillFile, skillForModel } from '../lib/skills.js';
import { readsSpill, spillDirOf, spillResult } from '../lib/spill.js';
import { chainLabel, claudeLoad, deadEntries, resolveChain } from '../lib/team.js';
import { READ_FILE_TOOLS, findingsDirOf } from '../lib/teamrun.js';
import { execute, prepareCall, resolveInside, snapshot, ToolError, shellName } from '../lib/tools.js';
import { VISION_PROMPT, describeWith, imageMime } from '../lib/vision.js';

const textToolCall = (text) => invokeToolCall(text) ?? dsmlToolCall(text) ?? jsonToolCall(text);
const AGENT_MAX_STEPS = 20;
const PLAN_BUILD_STEPS = 40;

export const planTask = (plan, folder) => `You are carrying out a plan that the user has read and approved. Follow it exactly.
- Do the numbered steps in order. Change only what the plan names, and add nothing it does not ask for.
- If a step cannot be done as written, stop at that step and report which one and why. Do not improvise a different approach.
- When you finish, list every step with "done" or "not done", and for each one the file you changed and what you changed.

Working folder: ${folder}

The approved plan:
<plan>
${plan}
</plan>`;

export function createToolsAndAgents(ctx) {
  const {
    ROOT, dataPath, getSettings, pendingApprovals,
    save, providers, providerNames, connectors, cooldowns, resting, usage,
    findSkill, findSkillsText, chatSkills, skillUsage = null,
    dropDirOf, noteSource, outlineMissing,
  } = ctx;

  const repeatGuards = new WeakMap();
  let deadModels = { at: null, entries: [] };

  function repeatGuardFor(turn) {
    if (!repeatGuards.has(turn)) repeatGuards.set(turn, new RepeatGuard());
    return repeatGuards.get(turn);
  }

  function waitForApproval(id, chatId, signal) {
    return new Promise((resolve) => {
      const done = (decision) => {
        pendingApprovals.delete(id);
        signal.removeEventListener('abort', onAbort);
        resolve(decision);
      };
      const onAbort = () => done('cancel');
      pendingApprovals.set(id, { chatId, resolve: done });
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function runTool(chat, workspace, raw, turn, emit, signal, options = {}) {
    const call = parseToolCall(raw);
    const part = {
      t: 'tool', id: randomUUID(), name: call.name ?? 'unknown', args: call.args ?? {},
      summary: call.name ?? 'Invalid tool call', status: 'running', result: '',
      ...(options.sub ? { agent: options.sub.agent.name } : {}),
      ...(options.batchId ? { batchId: options.batchId } : {}),
    };
    turn.parts.push(part);
    const guard = options.sub ? null : repeatGuardFor(turn);
    const repeat = guard && !call.error ? guard.check(call.name, call.args) : null;
    if (repeat) {
      part.summary = `Repeat of step ${repeat.step}: ${String(call.name).slice(0, 60)}`;
      part.status = 'ok';
      part.result = repeatNote(repeat.step);
      emit({ type: 'tool_start', id: part.id, name: part.name, args: part.args, summary: part.summary, kind: 'read', approval: false, ...(options.batchId ? { parallel: true } : {}) });
      emit({ type: 'tool_result', id: part.id, status: part.status, result: part.result });
      return part;
    }
    await runCall(call, part, chat, workspace, turn, emit, signal, options);
    // A long result is saved whole, so a later cut can point the model to it (lib/spill.js).
    if (!options.sub && workspace?.length) {
      const spillDir = spillDirOf(dataPath('jobs'), chat.id);
      if (!readsSpill(spillDir, call.args)) await spillResult(spillDir, part);
    }
    if (!options.sub && !call.error) await noteSource(chat, call, part, workspace).catch((err) => console.error('Could not record the source:', err.message));
    if (guard && !call.error) guard.after(call.name, call.args, turn.parts.filter((p) => p.t === 'tool' && !p.agent).length, part.status === 'ok');
    return part;
  }

  async function runCall(call, part, chat, workspace, turn, emit, signal, { sub = null, onUsage = null }) {
    const settings = getSettings();
    const finish = (status, result) => {
      part.status = status;
      part.result = result;
      emit({ type: 'tool_result', id: part.id, status, result, ...(part.change ? { change: part.change } : {}) });
    };

    const isConnector = call.name?.startsWith('mcp__');
    const isSkillFile = call.name === 'read_skill_file';
    const isLookup = call.name === 'connector_tools';
    const isFindSkill = call.name === 'find_skill';
    const isUseSkill = call.name === 'use_skill';
    const isDelegate = call.name === 'delegate';
    const isJob = call.name === 'job';
    const isMemory = call.name === 'memory';
    const extraRoots = !sub && workspace && (READ_FILE_TOOLS.includes(call.name) || call.name === 'read_images') ? [findingsDirOf(dataPath('jobs'), chat.id), dropDirOf(chat.id), spillDirOf(dataPath('jobs'), chat.id)].filter(Boolean) : [];
    const readRoots = extraRoots.length ? [...workspace, ...extraRoots] : workspace;
    let prepared;
    let skill = null;
    let agent = null;
    try {
      if (call.error) throw new ToolError(call.error);
      if (!sub && refusedWhilePlanning(call.name) && (await readJob(dataPath('jobs'), chat.id).catch(() => null))?.state === 'planning') throw new ToolError(PLAN_REFUSAL);
      if ((call.name === 'write_file' || call.name === 'edit_file') && workspace?.length && typeof call.args?.path === 'string') {
        const locked = (await readJob(dataPath('jobs'), chat.id).catch(() => null))?.locked;
        if (isLocked(locked, workspace[0], call.args.path)) throw new ToolError(LOCK_REFUSAL);
        if (call.name === 'write_file' && await outlineMissing(chat, workspace[0], call.args.path)) throw new ToolError(OUTLINE_REFUSAL);
      }
      if (sub && !sub.agent.tools.includes(call.name)) {
        throw new ToolError(isDelegate
          ? 'Subagents cannot delegate. Do the work yourself, or report what is missing.'
          : `The ${sub.agent.name} agent has no tool called ${String(call.name).slice(0, 60)}. Its tools are: ${sub.agent.tools.join(', ')}.`);
      }
      if (isDelegate) {
        if (!settings.orchestrator) throw new ToolError('Subagents are switched off in Settings, General.');
        const known = await chatAgents(workspace?.[0]);
        if (!known.length) throw new ToolError('No subagents can run here. They need a connected folder, the Claude CLI, and the agent files in ~/.claude/agents.');
        agent = known.find((a) => a.name === call.args?.agent);
        if (!agent) throw new ToolError(`No agent called "${String(call.args?.agent ?? '').slice(0, 60)}". The agents are: ${known.map((a) => a.name).join(', ')}.`);
        if (typeof call.args?.task !== 'string' || !call.args.task.trim()) throw new ToolError('"task" must say what the agent should do.');
        prepared = { kind: 'read', summary: `Delegate to ${agent.name} (${agent.role === 'searchers' ? 'searcher' : 'subagent'})`, approval: false };
      } else if (isJob) {
        prepared = { kind: 'read', summary: `Job checklist: ${String(call.args?.action ?? '').slice(0, 20)}`, approval: false };
      } else if (isMemory) {
        if (!settings.learning) throw new ToolError('Learning is switched off in Settings, General, so nothing is saved.');
        if (modeOf(chat) === 'plan') throw new ToolError('Plan mode changes nothing, so memory is not saved now. Save it after the user approves the plan.');
        // The summary shows what is being saved, so the user sees every memory write in the chat.
        const ops = Array.isArray(call.args?.ops) ? call.args.ops : [];
        const first = ops.map((o) => (typeof o?.text === 'string' ? o.text : typeof o?.old === 'string' ? `remove "${o.old}"` : '')).find(Boolean) ?? '';
        const more = ops.length > 1 ? ` (+${ops.length - 1} more)` : '';
        prepared = { kind: 'read', summary: `${settings.askBeforeMemory ? 'Suggest for memory' : 'Save to memory'}: ${first.replace(/\s+/g, ' ').slice(0, 80)}${more}`, approval: false };
      } else if (isLookup) {
        prepared = { kind: 'read', summary: `Look up the ${String(call.args?.connector ?? '').slice(0, 30)} connector's tools`, approval: false };
      } else if (isFindSkill || isUseSkill) {
        if (!settings.autoSkills) throw new ToolError('Skills are switched off in Settings, General.');
        if (isUseSkill) {
          skill = findSkill(String(call.args?.skill ?? '').replace(/^\//, ''));
          if (!skill) throw new ToolError(`No skill called "${String(call.args?.skill ?? '').slice(0, 60)}". Use find_skill to see the names.`);
        }
        prepared = { kind: 'read', summary: isUseSkill ? `Use the ${skill.name} skill` : `Look for a skill: ${String(call.args?.query ?? '').slice(0, 60)}`, approval: false };
      } else if (isSkillFile) {
        const command = String(call.args?.skill ?? '');
        skill = chatSkills(chat).find((s) => s.command === command);
        if (!skill) throw new ToolError(`No skill called "${command}" was started in this chat.`);
        prepared = { kind: 'read', summary: `Read ${String(call.args?.path ?? '').slice(0, 60)} from the ${skill.name} skill`, approval: false };
      } else if (isConnector) {
        if (!connectors.has(call.name)) throw new ToolError(`That connector tool is not available: ${call.name}`);
        const readOnly = isReadOnlyConnectorTool(call.name);
        prepared = { kind: 'connector', summary: call.name.replace(/^mcp__/, '').replace('__', ' · '), approval: !readOnly, alwaysAsk: !readOnly };
      } else {
        prepared = await prepareCall(readRoots, call.name, call.args);
      }
      part.summary = sub ? `${sub.agent.name} · ${prepared.summary}` : prepared.summary;
      // A call that always asks (a secret-looking file, a connector that changes things) is never
      // saved to the spill folder: a copy there could be read later with no prompt.
      // A subagent's report may quote a file it was allowed to read, so it is not saved either.
      if (prepared.alwaysAsk || isDelegate) part.noSpill = true;
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      emit({ type: 'tool_start', id: part.id, name: part.name, args: part.args, summary: part.summary, kind: 'read', approval: false });
      finish('error', err.message);
      return;
    }

    const mode = sub?.agent.permissionMode === 'plan' ? 'plan' : modeOf(chat);
    const verdict = decide(mode, prepared);
    if (verdict.refuse) {
      emit({ type: 'tool_start', id: part.id, name: part.name, args: part.args, summary: part.summary, kind: prepared.kind, approval: false });
      return finish('denied', verdict.refuse);
    }
    const approval = verdict.ask;
    emit({ type: 'tool_start', id: part.id, name: part.name, args: part.args, summary: part.summary, kind: prepared.kind, approval, canAutoEdit: prepared.kind === 'edit' && !prepared.alwaysAsk && mode === 'ask', ...(part.batchId ? { parallel: true } : {}) });

    if (approval) {
      part.status = 'waiting';
      const decision = await waitForApproval(part.id, chat.id, signal);
      part.status = 'running';
      if (decision === 'cancel') return finish('cancelled', 'Cancelled: the user stopped this turn.');
      if (decision === 'deny') return finish('denied', 'The user denied this call. Do not try the same thing another way. Say what you wanted to do and ask.');
      if (decision === 'allow_edits') {
        chat.mode = 'acceptEdits';
        delete chat.autoEdits;
        emit({ type: 'mode', value: chat.mode });
      }
      emit({ type: 'tool_running', id: part.id });
    }

    const hooksConfig = await loadHooks({ home: os.homedir(), hooksFile: dataPath('hooks.json') }).catch(() => null);
    if (hooksConfig) {
      const pre = await runHooks({
        event: 'PreToolUse', hooksConfig, chatId: chat.id, workspace: workspace?.[0] ?? null,
        toolName: call.name, toolArgs: call.args,
      }).catch((err) => ({ blocked: false, reason: '', warnings: [err.message] }));
      for (const w of pre.warnings ?? []) console.warn(w);
      if (pre.blocked) return finish('denied', `Blocked by PreToolUse hook: ${pre.reason}`);
    }

    try {
      const tracked = prepared.kind === 'edit' && !isConnector;
      const before = tracked ? await snapshot(workspace, call.args.path).catch(() => null) : null;
      const beforeRoot = tracked ? (await resolveInside(workspace, call.args.path).catch(() => null))?.root ?? null : null;
      const result = isDelegate
        ? await delegate(chat, workspace, call.args.plan_build === true ? { ...agent, maxSteps: PLAN_BUILD_STEPS } : agent, call.args.task, part, turn, emit, signal, onUsage)
        : isJob
        ? await runJobTool(dataPath('jobs'), chat.id, call.args).catch((err) => { throw err instanceof ToolError ? err : new ToolError(`The job file could not be used: ${err.code ?? err.message}`); })
        : isMemory
        ? await runMemoryTool(dataPath('learning'), call.args, turn, { why: 'memory tool', chatId: chat.id, model: turn.model ?? null, ask: !!settings.askBeforeMemory })
          .catch((err) => { throw err instanceof MemoryError ? new ToolError(err.message) : err; })
        : isLookup
        ? connectors.describe(String(call.args?.connector ?? ''), call.args?.tools)
        : isFindSkill
        ? findSkillsText(call.args?.query)
        : isUseSkill
        ? await skillForModel(skill).then((text) => { if (skill.learned) skillUsage?.note(skill.learned, 'use'); return text; }, (err) => { throw new ToolError(err.message); })
        : isSkillFile
        ? await readSkillFile(skill, call.args?.path).catch((err) => { throw new ToolError(err.message); })
        : isConnector
          ? await connectors.call(call.name, call.args, signal)
          : call.name === 'read_images'
          ? await runReadImages(readRoots, call.args, signal)
          : await execute(readRoots, call.name, call.args, signal);
      if (hooksConfig && !signal.aborted) {
        await runHooks({
          event: 'PostToolUse', hooksConfig, chatId: chat.id, workspace: workspace?.[0] ?? null,
          toolName: call.name, toolArgs: call.args, toolResult: result,
        }).then((post) => { for (const w of post.warnings ?? []) console.warn(w); })
          .catch((err) => console.warn('PostToolUse hook failed:', err.message));
      }
      if (before) {
        const after = await snapshot(workspace, call.args.path).catch(() => null);
        part.change = { path: before.path, ...(beforeRoot ? { root: beforeRoot } : {}), before: before.text, after: after?.text ?? null, ...(before.skipped || after?.skipped ? { skipped: before.skipped ?? after.skipped } : {}) };
      }
      finish('ok', signal.aborted ? `Cancelled while running.\n${result}` : result);
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      finish('error', err.message);
    }
  }

  async function runReadImages(roots, args, signal) {
    const { real } = await resolveInside(roots, args?.path);
    try {
      return await readImages(real, { installDir: ROOT, dataDir: dataPath(''), signal, describe: describeImage });
    } catch (err) {
      if (err instanceof ImageError) throw new ToolError(err.message);
      throw err;
    }
  }

  async function describeImage({ file, signal }) {
    const mime = imageMime(file);
    if (!mime) throw new Error('the vision step reads PNG, JPEG, GIF, WebP and BMP only');
    const { ready } = await roleCandidates('writer');
    const base64 = (await readFile(file)).toString('base64');
    return describeWith({
      ready, signal,
      stream: (c) => providers[c.provider].stream({ system: 'You read images for a study-notes tool.', messages: [{ role: 'user', text: VISION_PROMPT, attachments: [{ mime, base64, name: path.basename(file) }] }], model: c.model, effort: 'medium', signal }),
      onError: (c, err) => console.error(`Vision with ${c.provider}:${c.model} failed:`, err.message),
    });
  }

  async function chatAgents(folder) {
    if (!getSettings().orchestrator || !folder) return [];
    return loadAgents({ home: os.homedir(), folder }).catch(() => []);
  }

  function logAgentRun(chat, route) {
    const line = JSON.stringify({ at: new Date().toISOString(), chat: chat.id, ...route, passed: route.passed?.map((p) => p.entry) });
    appendFile(dataPath('agent-runs.jsonl'), `${line}\n`).catch((err) => console.error('Could not log the agent run:', err.message));
  }

  function teamChains() {
    const settings = getSettings();
    const names = providerNames();
    return { light: chainLabel(settings.team.light, names), standard: chainLabel(settings.team.standard, names), heavy: chainLabel(settings.team.heavy, names) };
  }

  const classRank = (provider, model) => classRankOf(getSettings().team, provider, model);
  const scoresFile = () => dataPath('model-scores.json');
  const modelScores = async () => JSON.parse(await readFile(scoresFile(), 'utf8').catch(() => '{}') || '{}');

  async function roleCandidates(role) {
    const settings = getSettings();
    const entries = settings.roles[role] ?? [];
    const status = {};
    for (const id of new Set(entries.map((e) => e.split(':')[0]))) {
      if (providers[id]) status[id] = await providers[id].available().catch((err) => ({ available: false, reason: err.message }));
    }
    const result = roleReady(settings.roles, role, status, { resting, load: claudeLoad(usage.summary()) });
    if (role === 'writer' && settings.learnOrder !== false) {
      const { order, moved } = learnedOrder(result.ready, await modelScores(), classRank);
      return { ...result, ready: order, moved };
    }
    return result;
  }

  async function learnFromRound(chatId, card) {
    const outcome = roundOutcome(card, await readCostLines(dataPath('jobs'), chatId));
    if (!outcome) return;
    await writeFile(scoresFile(), JSON.stringify(recordOutcome(await modelScores(), outcome.writers, outcome.rate), null, 2));
  }

  const chatHasJob = async (chat) => !!(await readJob(dataPath('jobs'), chat.id).catch(() => null));

  async function checkDeadModels() {
    const lists = listsFromSettings(getSettings());
    const ids = new Set(Object.values(lists).flat().map((e) => String(e).split(':')[0]));
    const status = {};
    for (const id of ids) if (providers[id]) status[id] = await providers[id].available().catch(() => ({ available: false }));
    deadModels = { at: new Date().toISOString(), entries: deadEntries(lists, status) };
    await writeFile(dataPath('dead-models.json'), JSON.stringify(deadModels, null, 2)).catch((err) => console.error('Could not save dead-models.json:', err.message));
    if (deadModels.entries.length) console.warn(`These list entries name a model their provider no longer offers (remove or replace them in Settings): ${deadModels.entries.map((e) => `${e.list}: ${e.entry}`).join(', ')}`);
    return deadModels;
  }

  async function teamCandidates(role, { guard = 100 } = {}) {
    const entries = getSettings().team[role] ?? [];
    const status = {};
    for (const id of new Set(entries.map((e) => e.split(':')[0]))) {
      if (providers[id]) status[id] = await providers[id].available().catch((err) => ({ available: false, reason: err.message }));
    }
    return resolveChain(entries, status, { load: claudeLoad(usage.summary()), guard, resting });
  }

  async function routeTurn(chat, { approvePlan = false, folder = null } = {}) {
    const asked = chat.messages.findLast((m) => m.role === 'user');
    const text = asked?.parts.filter((p) => p.t === 'text').map((p) => p.text).join('\n') ?? '';
    const attachmentsCount = asked?.parts.filter((p) => p.t === 'file').length ?? 0;
    let decision = { ...heuristic({ text, mode: modeOf(chat), approvePlan, attachments: attachmentsCount }), by: 'the words' };
    const before = chat.messages.slice(0, -1).findLast((m) => m.role === 'assistant' && m.route);
    const textOf = (m) => m?.parts.filter((p) => p.t === 'text').map((p) => p.text).join('\n') ?? '';
    let gradeText = text;
    let answers = false;
    if (before && before.route.step > decision.step) {
      const kept = { ...LADDER[before.route.step - 1], step: before.route.step, by: 'the turn before', sure: true, job: before.route.job ?? decision.job, parts: 1 };
      if (CONTINUE.test(text.trim())) {
        decision = { ...kept, why: `continues the turn before (step ${before.route.step})` };
      } else if (answersQuestion(textOf(before), text)) {
        answers = true;
        decision = { ...kept, why: `answers the questions of the turn before (step ${before.route.step})` };
        const request = chat.messages.slice(0, chat.messages.indexOf(before)).findLast((m) => m.role === 'user');
        if (textOf(request)) gradeText = `${textOf(request)}\n\nThe user's answers to the assistant's questions about it:\n${text}`;
      }
    }
    const partsOnly = decision.sure && decision.step >= 5 && (decision.by === 'the words' || answers)
      && modeOf(chat) !== 'plan' && !approvePlan && chat.team !== 'off';
    if (!decision.sure || partsOnly) {
      const { ready } = await teamCandidates('router', { guard: 100 });
      for (const candidate of ready.slice(0, 2)) {
        let reply = '';
        try {
          const signal = AbortSignal.timeout(12_000);
          for await (const chunk of providers[candidate.provider].stream({
            system: ROUTER_SYSTEM, messages: [{ role: 'user', text: routerMessage(gradeText, { folder: !!folder, attachments: attachmentsCount }) }],
            model: candidate.model, effort: 'low', signal,
          })) {
            if (typeof chunk === 'string') reply += chunk;
            if (reply.length > 400) break;
          }
        } catch (err) { cooldowns.note(candidate.provider, candidate.model, err); continue; }
        const parsed = parseRoute(reply);
        if (parsed && partsOnly) {
          decision = { ...decision, job: parsed.job ?? decision.job, parts: parsed.job ? parsed.parts : 1, why: `${decision.why}; ${parsed.parts} part(s), per ${candidate.provider}:${candidate.model}` };
          break;
        }
        if (parsed) { decision = { ...parsed, job: parsed.job ?? decision.job, by: `${candidate.provider}:${candidate.model}` }; break; }
      }
    }
    const sources = manySources(gradeText);
    if (sources >= 2 && decision.step >= 5 && (decision.parts ?? 1) < 2 && !CONTINUE.test(text.trim())
      && modeOf(chat) !== 'plan' && !approvePlan && chat.team !== 'off') {
      decision = { ...decision, job: 'reading', parts: sources, why: `${decision.why}; ${sources} sources to read, so a team reads them` };
    }
    const guardFor = () => 100;
    let { ready, skipped } = await teamCandidates(decision.cls, { guard: guardFor(decision.cls) });
    const order = { light: ['standard', 'heavy'], standard: ['light', 'heavy'], heavy: ['standard', 'light'] }[decision.cls];
    for (const other of order) {
      if (ready.length) break;
      ({ ready } = await teamCandidates(other, { guard: guardFor(other) }));
      if (ready.length) decision.why += `; no ${decision.cls} model could run, so ${other} was used`;
    }
    if (!ready.length) throw new ProviderError('Auto could not find a model that can run. Check Settings, Models, Team.');
    const fallbacks = [...ready.slice(1)];
    for (const other of order) {
      for (const c of (await teamCandidates(other, { guard: guardFor(other) })).ready) {
        if (![ready[0], ...fallbacks].some((f) => f.provider === c.provider && f.model === c.model)) fallbacks.push(c);
      }
    }
    const effort = capEffort(decision.effort);
    const rests = skipped.filter((p) => /resting until/.test(p.why));
    if (rests.length) decision.why += `; passed over ${rests.map((p) => `${p.entry} (${p.why})`).join(', ')}`;
    return { ...ready[0], step: decision.step, cls: decision.cls, effort, why: decision.why, by: decision.by, job: decision.job ?? 'chat', parts: decision.parts ?? 1, passed: skipped.map((p) => p.entry), fallbacks };
  }

  async function delegate(chat, workspace, agent, task, part, turn, emit, signal, onUsage) {
    const started = Date.now();
    const role = agentRole(agent);
    const system = agentSystem(agent, { folders: workspace, shell: shellName(), connectorTools: connectors.tools() });
    const { ready, skipped } = await teamCandidates(role);
    const passed = [...skipped];
    const effort = capEffort(agent.effort);
    const route = { agent: agent.name, role, model: null, effort, observed: null, steps: 0, calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, passed };
    part.route = route;
    if (!ready.length) {
      route.error = 'no model could run';
      logAgentRun(chat, route);
      throw new ToolError(`No model on the ${role} class list can run now: ${skipped.map((p) => `${p.entry} (${p.why})`).join('; ') || 'the list is empty'}. Change it in Settings, Models, or do the work yourself.`);
    }
    const track = (u) => {
      for (const key of ['calls', 'input', 'cacheRead', 'cacheWrite', 'output']) route[key] += u[key] ?? 0;
      onUsage?.(u);
    };

    for (const candidate of ready) {
      const reply = { role: 'assistant', parts: [] };
      const history = [{ role: 'user', parts: [{ t: 'text', text: task }] }, reply];
      route.model = `${candidate.provider}:${candidate.model}`;
      route.observed = null;
      let text = '';
      let finished = false;
      let began = false;
      try {
        for (let step = 0; step <= (agent.maxSteps ?? AGENT_MAX_STEPS) && !signal.aborted; step++) {
          const markers = new MarkerStream();
          const stop = new AbortController();
          text = '';
          let raw = null;
          const take = (events) => {
            for (const event of events) {
              if (event.type === 'tool_call') return event.raw;
              if (event.type === 'text') text += event.text;
            }
            return null;
          };
          const stream = providers[candidate.provider].stream({
            system: system + effortPrompt(candidate.provider, effort), messages: toModelMessages(history), model: candidate.model, effort,
            signal: AbortSignal.any([signal, stop.signal]), onUsage: track, onModel: (model) => { route.observed = model; },
          });
          for await (const chunk of stream) {
            if (typeof chunk !== 'string') continue;
            began = true;
            raw = take(markers.feed(chunk));
            if (raw !== null) { stop.abort(); break; }
          }
          raw ??= take(markers.flush());
          if (raw === null) {
            const call = textToolCall(text);
            if (call) { text = call.before; raw = call.raw; }
          }
          if (text) reply.parts.push({ t: 'text', text });
          if (raw === null) { finished = true; break; }
          if (step === (agent.maxSteps ?? AGENT_MAX_STEPS)) break;
          const done = await runTool(chat, workspace, raw, turn, emit, signal, { sub: { agent }, onUsage });
          reply.parts.push({ t: 'tool', name: done.name, args: done.args, status: done.status, result: done.result });
          route.steps++;
          await save();
        }
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        cooldowns.note(candidate.provider, candidate.model, err);
        if (!began && route.steps === 0 && !signal.aborted) {
          passed.push({ entry: route.model, why: err.message.slice(0, 160) });
          continue;
        }
        route.ms = Date.now() - started;
        route.error = err.message.slice(0, 300);
        logAgentRun(chat, route);
        throw new ToolError(`The ${agent.name} agent stopped part-way on ${route.model}: ${err.message}`);
      }
      route.ms = Date.now() - started;
      route.finished = finished;
      logAgentRun(chat, route);
      const files = reply.parts.filter((p) => p.t === 'tool' && typeof p.args?.path === 'string').map((p) => p.args.path);
      return agentReport({ agent, observed: route.observed, steps: route.steps, text: text.trim(), finished, ran: candidate, passed, files });
    }
    route.ms = Date.now() - started;
    route.error = 'every model failed';
    logAgentRun(chat, route);
    throw new ToolError(`Every model on the ${role} class list failed: ${passed.map((p) => `${p.entry} (${p.why})`).join('; ')}.`);
  }

  return {
    runTool, chatAgents, teamChains, roleCandidates, learnFromRound,
    chatHasJob, teamCandidates, routeTurn, checkDeadModels,
    getDeadModels: () => deadModels,
  };
}
