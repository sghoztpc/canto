// Parallel team-worker execution extracted from server.js (Tier 3 Slice 3).
// Exports createTeamRunner(ctx) -> { modelContext, pickWorkers, runTeam }.
import { rm } from 'node:fs/promises';
import { API_PREFIX, dsmlToolCall } from '../lib/apiproviders.js';
import { contextSize, fitMessages, JOB_FIT_RATIO, foundSoFar } from '../lib/contextsize.js';
import { nextWorker, pickCrew, providerOf } from '../lib/crew.js';
import { effortPrompt } from '../lib/levels.js';
import { MarkerStream, parseToolCall, toModelMessages, invokeToolCall, jsonToolCall } from '../lib/markers.js';
import { isReadOnlyConnectorTool } from '../lib/modes.js';
import { ProviderError } from '../lib/providers.js';
import { stripToolMarkers } from '../lib/sidechat.js';
import { entryLabel, resolveChain } from '../lib/team.js';
import {
  MAX_HANDONS, PART_TIME_MS, WORKER_REFUSAL, WORKER_TOOL_LIMIT,
  createGate, mergeBlock, newTeamPart, parseSplit, splitPrompt,
  workerSystem, workerTask, workerToolAllowed, READ_FILE_TOOLS, READ_FIRST,
  FINDINGS_REFUSAL, findingsDirOf, findingsFiles, writeFinding,
} from '../lib/teamrun.js';
import { execute, prepareCall, ToolError, TOOL_DOCS } from '../lib/tools.js';

const textToolCall = (text) => invokeToolCall(text) ?? dsmlToolCall(text) ?? jsonToolCall(text);
const workerGate = createGate(); // At most 8 workers at once across all chats.
const WORKER_DOC_TOOLS = /^mcp__(web-search__|youtube__(get_transcript|get_video_info)$|browser__browser_(navigate|markdown|snapshot|extract)$)/;
const TRANSCRIPT_RESULT = 1200;

export function createTeamRunner(ctx) {
  const {
    dataPath, getSettings, providers, providerNames, connectors,
    cooldowns, resting, save, dropDirOf, noteSource,
  } = ctx;

  async function modelContext(providerId, model) {
    let reported = null;
    if (providerId.startsWith(API_PREFIX) || providerId === 'omniroute') {
      reported = (await providers[providerId]?.available().catch(() => null))?.contexts?.[model] ?? null;
    }
    return contextSize(providerId, model, reported);
  }

  async function pickWorkers(job, parts, { jobChat = false } = {}) {
    const settings = getSettings();
    const entries = (jobChat ? settings.roles?.extractor : settings.crews?.[job]) ?? [];
    const status = {};
    for (const id of new Set(entries.map(providerOf))) {
      if (providers[id]) status[id] = await providers[id].available().catch((err) => ({ available: false, reason: err.message }));
    }
    const { ready } = resolveChain(entries, status, { resting: () => null });
    const crews = { [job]: ready.map((r) => `${r.provider}:${r.model}`) };
    return { crews, picked: pickCrew({ job, parts, crews, resting }) };
  }

  const workerDocs = (access, file = '') => {
    const own = access.length ? TOOL_DOCS.split('\n').filter((line) => READ_FILE_TOOLS.some((tool) => line.startsWith(`- ${tool} `))) : [];
    if (file) own.push(`- write_file {"path": "findings/${file}", "content": "..."}: save your findings. It can only write this one kind of file, needs no approval, and counts as a tool call.`);
    const web = connectors.tools().filter((t) => isReadOnlyConnectorTool(t.name) && WORKER_DOC_TOOLS.test(t.name))
      .map((t) => `- ${t.name} ${JSON.stringify(t.schema)}: ${String(t.description).slice(0, 200)}`);
    return [...own, ...web].join('\n');
  };

  async function runWorkerTool(raw, access, signal, findingsDir = null) {
    const call = parseToolCall(raw);
    const out = (status, result) => ({ name: call.name ?? 'unknown', args: call.args ?? {}, status, result: String(result) });
    if (call.error) return out('error', call.error);
    if (call.name === 'write_file') {
      if (!findingsDir || !workerToolAllowed(call.name, call.args)) return out('denied', FINDINGS_REFUSAL);
      try {
        const saved = await writeFinding(findingsDir, call.args.path, call.args.content);
        return out('ok', `Saved findings/${saved.name} (${saved.size} characters).`);
      } catch (err) {
        if (!(err instanceof ToolError)) console.error('Worker save failed:', err.message);
        return out('error', err instanceof ToolError ? err.message : 'The file could not be saved.');
      }
    }
    if (!workerToolAllowed(call.name, call.args)) return out('denied', WORKER_REFUSAL);
    try {
      if (call.name.startsWith('mcp__')) {
        if (!connectors.has(call.name)) return out('error', `That connector tool is not available: ${call.name}`);
        return out('ok', await connectors.call(call.name, call.args, signal));
      }
      const workspace = access.length ? access : null;
      const prepared = await prepareCall(workspace, call.name, call.args);
      if (prepared.kind !== 'read' || prepared.approval) return out('denied', WORKER_REFUSAL);
      return out('ok', await execute(workspace, call.name, call.args, signal));
    } catch (err) {
      if (!(err instanceof ToolError)) console.error('Worker tool failed:', err.message);
      return out('error', err instanceof ToolError ? err.message : 'The tool failed.');
    }
  }

  async function workerAttempt({ candidate, part, request, note, signal, access, touch, onUsage, findingsDir = null, file = '', onSource = null }) {
    const provider = providers[candidate.provider];
    const history = [{ role: 'user', parts: [{ t: 'text', text: workerTask({ request, part, note }) }] }];
    let reply = { role: 'assistant', parts: [] };
    history.push(reply);
    let nudged = false;
    const saves = findingsDir ? file : '';
    const system = workerSystem({ folders: access, docs: workerDocs(access, saves), file: saves }) + effortPrompt(provider.id, 'low');
    const size = await modelContext(candidate.provider, candidate.model);
    const query = `${request} ${part.title} ${part.task}`;
    let calls = 0;
    let reads = 0;
    let text = '';
    for (let step = 0; step < WORKER_TOOL_LIMIT + 3 && !signal.aborted; step++) {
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
      const { messages } = fitMessages({ system, messages: toModelMessages(history, new Map(), { pageQuery: query }), size, ratio: JOB_FIT_RATIO });
      for await (const chunk of provider.stream({ system, messages, model: candidate.model, effort: 'low', signal: AbortSignal.any([signal, stop.signal]), onUsage })) {
        if (typeof chunk !== 'string') continue;
        raw = take(markers.feed(chunk));
        if (raw !== null) { stop.abort(); break; }
      }
      raw ??= take(markers.flush());
      if (raw === null) {
        const call = textToolCall(text);
        if (call) { text = call.before; raw = call.raw; }
      }
      if (raw === null && reads === 0 && !note) {
        if (nudged) throw new ProviderError(`${provider.name} wrote a report without reading anything.`);
        nudged = true;
        history.push({ role: 'user', parts: [{ t: 'text', text: READ_FIRST }] });
        reply = { role: 'assistant', parts: [] };
        history.push(reply);
        part.transcript.push({ role: 'note', text: 'It wrote a report without reading anything, so it was asked to read first.' });
        touch();
        continue;
      }
      if (text) reply.parts.push({ t: 'text', text });
      if (raw === null) break;
      const done = calls >= WORKER_TOOL_LIMIT
        ? { name: parseToolCall(raw).name ?? 'unknown', args: parseToolCall(raw).args ?? {}, status: 'denied', result: `You have used all ${WORKER_TOOL_LIMIT} tool calls. Write your report now, from what you have.` }
        : await runWorkerTool(raw, access, signal, findingsDir);
      if (onSource && done.status !== 'denied') await onSource({ name: done.name, args: done.args }, done).catch((err) => console.error('Source inventory hook failed:', err.message));
      if (calls < WORKER_TOOL_LIMIT) calls++;
      if (done.name !== 'write_file') reads++;
      reply.parts.push({ t: 'tool', ...done });
      part.transcript.push({ role: 'tool', tool: done.name, args: done.args, status: done.status, result: done.result.slice(0, TRANSCRIPT_RESULT) });
      touch();
      text = '';
    }
    if (signal.aborted) throw new ProviderError('stopped');
    const report = stripToolMarkers(text);
    if (text.trim() && !report) throw new ProviderError(`${provider.name} wrote a tool call that could not be read.`);
    if (!report && !calls) throw new ProviderError(`${provider.name} returned an empty reply.`);
    return report || '(The worker used its tool calls without writing a report.)';
  }

  async function runTeamPart({ ctx: runCtx, part, first, index = 0 }) {
    const release = await workerGate.acquire(runCtx.signal);
    const fail = (why) => { part.status = 'failed'; part.endedAt = Date.now(); part.transcript.push({ role: 'note', text: why }); runCtx.touch(true); };
    if (!release) return fail('Stopped before it began.');
    part.startedAt = Date.now();
    const signal = AbortSignal.any([runCtx.signal, AbortSignal.timeout(PART_TIME_MS)]);
    const tried = [];
    let candidate = first;
    try {
      for (;;) {
        tried.push(candidate.entry);
        runCtx.busy.add(candidate.entry);
        part.model = candidate.entry;
        part.status = tried.length > 1 ? 'handed-on' : 'working';
        runCtx.touch(true);
        try {
          const note = foundSoFar(part.transcript.filter((t) => t.role === 'tool').map((t) => ({ name: t.tool, args: t.args, status: t.status, result: t.result })));
          part.report = (await workerAttempt({ candidate, part, request: runCtx.request, note, signal, access: runCtx.access, touch: runCtx.touch, onUsage: runCtx.onUsage, findingsDir: runCtx.findingsDir, onSource: runCtx.onSource, file: `part-${index + 1}.md` })).slice(0, 3500);
          part.transcript.push({ role: 'assistant', text: part.report });
          part.status = 'done';
          part.endedAt = Date.now();
          runCtx.touch(true);
          return;
        } catch (err) {
          if (signal.aborted) return fail(runCtx.signal.aborted ? 'Stopped.' : 'It took longer than 3 minutes, so the lead goes on without it.');
          const known = err instanceof ProviderError;
          if (known) cooldowns.note(candidate.provider, candidate.model, err); else console.error('Worker failed:', err.message);
          const why = known ? err.message.slice(0, 160) : 'it failed';
          runCtx.busy.delete(candidate.entry);
          const next = part.handoffs.length < MAX_HANDONS
            ? nextWorker({ job: runCtx.job, crews: runCtx.crews, resting, busy: runCtx.busy, tried })
            : null;
          if (!next) return fail(`${candidate.entry} stopped: ${why}`);
          part.handoffs.push(next.entry);
          part.status = 'handed-on';
          part.transcript.push({ role: 'note', text: `${candidate.entry} stopped (${why}). Handed on to ${next.entry}.` });
          runCtx.touch(true);
          candidate = next;
        }
      }
    } finally {
      runCtx.busy.delete(candidate.entry);
      release();
    }
  }

  async function runTeam({ chat, turn, provider, model, effort, access, jobChat, abort, systemText, onNotice, onUsage, setTeamPart, pushTeam, job, n, picked, crews }) {
    const request = chat.messages.findLast((m) => m.role === 'user')?.parts.filter((p) => p.t === 'text').map((p) => p.text).join('\n') ?? '';
    const names = providerNames();
    const system = await systemText();
    let split = null;
    let said = '';
    for (let attempt = 0; attempt < 2 && !split && !abort.signal.aborted; attempt++) {
      let reply = '';
      const stop = new AbortController();
      try {
        const stream = provider.stream({
          system, messages: [{ role: 'user', text: splitPrompt({ request, workers: picked.map((p) => entryLabel(p.entry, names)), n }) }],
          model, effort, signal: AbortSignal.any([abort.signal, stop.signal]), onUsage,
        });
        for await (const chunk of stream) {
          if (typeof chunk !== 'string') continue;
          reply += chunk;
          if ((reply.includes(']') && parseSplit(reply, n)) || reply.length > 6000) { stop.abort(); break; }
        }
      } catch (err) {
        if (!(err instanceof ProviderError) || abort.signal.aborted) throw err;
        cooldowns.note(turn.provider, turn.model, err);
        return null;
      }
      said = reply;
      split = parseSplit(reply, n);
    }
    if (!split) {
      onNotice(`Team mode was chosen, but the lead's split could not be read, so one model does the work. It wrote: "${said.replace(/\s+/g, ' ').trim().slice(0, 160)}"`);
      return null;
    }
    const workers = picked.slice(0, split.length);
    const teamPart = newTeamPart({ lead: `${turn.provider}:${turn.model}`, job, parts: split.map((p, i) => ({ ...p, model: workers[i].entry })) });
    setTeamPart(teamPart);
    turn.parts.push(teamPart);
    pushTeam(true);
    const findingsDir = access.length ? findingsDirOf(dataPath('jobs'), chat.id) : null;
    if (findingsDir) await rm(findingsDir, { recursive: true, force: true }).catch((err) => console.error('Could not clean old team findings:', err.message));
    const drop = jobChat ? dropDirOf(chat.id) : null;
    const runCtx = { request, access: drop ? [...access, drop] : access, onSource: jobChat ? (call, out) => noteSource(chat, call, out, access) : null, findingsDir, job, crews, signal: abort.signal, busy: new Set(workers.map((w) => w.entry)), onUsage, touch: pushTeam };
    await Promise.allSettled(teamPart.parts.map((part, i) => runTeamPart({ ctx: runCtx, part, first: workers[i], index: i })));
    for (const part of teamPart.parts) if (part.status === 'working' || part.status === 'handed-on') { part.status = 'failed'; part.endedAt ??= Date.now(); }
    pushTeam(true);
    await save();
    return abort.signal.aborted ? null : mergeBlock(teamPart.parts, await findingsFiles(findingsDir), findingsDir ?? '');
  }

  return { modelContext, pickWorkers, runTeam };
}
