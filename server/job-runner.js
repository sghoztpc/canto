// Autonomous job review loop, source inventory, and sign-in window extracted from server.js (Tier 3 Slice 4).
// Exports createJobRunner(ctx) -> { autoJobs, autoState, forgetAuto, armWait, clearWait, postBlockerCard,
//   applyBlockerAnswer, jobFollowUp, scheduleAuto, dropDirOf, noteSource, probeJobSources, startSignin,
//   outlineMissing, judgeWithReviewers, runJobReview }.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  classify, finalUrlOf, hostOf, originalOf, sourceUrl, resolveOrder,
  blockedNote, readRegistry, noteWorked, knownRoute, playwrightPathFromCommand,
} from '../lib/access.js';
import {
  ANSWERS, afterAnswer, applySkips, blockerCard, blockerItems, cardText,
  checksAfterSkip, lastCardKey, retryItems, shouldPostCard, unansweredBlocked,
} from '../lib/blockers.js';
import { holdModule } from '../lib/jobguards.js';
import {
  AUTO_DELAY_MS, AUTO_TEXT, autoGuard, computeLocks, decideAfterReview,
  detectOutputs, failUnvisited, reviewOutputs, scorecardMessage, sourcesFromMessages,
} from '../lib/jobloop.js';
import {
  readJob, setJobState, recordReview, addItems, setLocked, upsertSource,
  sourcesInventory, setAnswer, updateScorecardChecks, appendCost, readCost, costLine, MAX_ITEMS,
} from '../lib/jobs.js';
import { WAIT_MS, REVIEW_WAIT_NOTICE, waitNotice } from '../lib/jobwait.js';
import { orderNote } from '../lib/learnorder.js';
import { probeSources, PROBE_FAILED, PROBE_TOOL } from '../lib/probe.js';
import { judgedReview } from '../lib/review.js';
import { judgeChain } from '../lib/reviewers.js';
import { noModelNotice } from '../lib/roles.js';
import { loadStandard } from '../lib/standards.js';
import { ToolError } from '../lib/tools.js';

const quietResponse = () => ({ writableEnded: false, headersSent: false, writeHead() {}, write() {}, end() { this.writableEnded = true; }, on() {} });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const insideDir = (file, dir) => {
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(fold(path.resolve(dir)), fold(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

export function createJobRunner(ctx) {
  const {
    ROOT, dataPath, MAX_RUNNING,
    getChats, getSettings, getAllowedFolders, getConnectorConfigs,
    pendingApprovals, runningTurns,
    save, providers, connectors, roleCandidates, learnFromRound, runTurn,
  } = ctx;

  const autoJobs = new Map();
  let signinChild = null;
  const accessFile = () => dataPath('access.json');
  const dropDirOf = (chatId) => (typeof chatId === 'string' && /^[0-9a-f-]{36}$/.test(chatId) ? path.join(dataPath('jobs'), chatId, 'drop') : null);

  function autoState(chatId) {
    if (!autoJobs.has(chatId)) autoJobs.set(chatId, { count: 0, errorsInRow: 0, idleTurns: 0, stopped: false, timer: null });
    return autoJobs.get(chatId);
  }
  const forgetAuto = (chatId) => { clearTimeout(autoJobs.get(chatId)?.timer); clearTimeout(autoJobs.get(chatId)?.wait?.timer); autoJobs.delete(chatId); };

  function armWait(chat, kind) {
    const st = autoState(chat.id);
    clearTimeout(st.wait?.timer);
    const timer = setTimeout(() => { retryWait(chat).catch((err) => console.error('Job retry failed:', err.message)); }, WAIT_MS);
    timer.unref?.();
    st.wait = { kind, next: Date.now() + WAIT_MS, timer };
  }
  function clearWait(chat, kind) {
    const st = autoState(chat.id);
    if (st.wait && (!kind || st.wait.kind === kind)) { clearTimeout(st.wait.timer); st.wait = null; }
    if (kind) (st.noticed ??= {})[kind] = false;
  }
  async function retryWait(chat) {
    const st = autoState(chat.id);
    const wait = st.wait;
    if (!wait || !getChats().includes(chat)) return;
    st.wait = null;
    if (st.stopped) return;
    if (chat.busy) { armWait(chat, wait.kind); return; }
    if (wait.kind === 'review') await runJobReview(chat);
    else { Object.assign(st, { errorsInRow: 0, idleTurns: 0 }); await startAuto(chat); }
  }

  function serverSays(chat, text, extra = {}) {
    chat.messages.push({ id: randomUUID(), at: Date.now(), role: 'assistant', parts: [{ t: 'text', text }], ...extra });
    chat.updated = Date.now();
  }

  async function postBlockerCard(chat, job) {
    const items = blockerItems(job.sources);
    if (!shouldPostCard(items, lastCardKey(chat.messages))) return false;
    const drop = dropDirOf(chat.id);
    if (drop) await mkdir(drop, { recursive: true }).catch((err) => console.error('Could not create drop folder:', err.message));
    const card = blockerCard(job.sources, drop);
    chat.messages.push({ id: randomUUID(), at: Date.now(), role: 'assistant', parts: [{ t: 'text', text: cardText(card) }, card], blockers: true });
    chat.updated = Date.now();
    await save();
    return true;
  }

  async function applyBlockerAnswer(chat, url, answer) {
    if (!ANSWERS.includes(answer)) throw new ToolError(`"answer" must be one of: ${ANSWERS.join(', ')}.`);
    const dir = dataPath('jobs');
    if (answer === 'dropped') {
      const drop = dropDirOf(chat.id);
      const files = drop ? await readdir(drop).catch(() => []) : [];
      if (!files.length) throw new ToolError(`The drop folder is empty. Put the files in ${drop} first, then press the button.`);
    }
    await setAnswer(dir, chat.id, url, answer);
    for (const m of chat.messages) for (const p of m.parts ?? []) if (p.t === 'blockers') for (const item of p.items) if (item.url === url) item.answer = answer;
    let job = await readJob(dir, chat.id);
    if (answer === 'skip' && job.scorecard) {
      await updateScorecardChecks(dir, chat.id, checksAfterSkip(job.scorecard.checks, job.sources, url));
    }
    if (answer !== 'skip') {
      const open = new Set(job.items.filter((i) => !i.done).map((i) => i.text));
      const retry = retryItems(job.sources.filter((x) => x.url === url)).filter((t) => !open.has(t));
      if (retry.length && job.items.length + retry.length <= MAX_ITEMS) await addItems(dir, chat.id, retry);
    }
    job = await readJob(dir, chat.id);
    const move = afterAnswer({ state: job.state, sources: job.sources, checks: job.scorecard?.checks ?? [] });
    if (move.next) {
      await setJobState(dir, chat.id, move.next);
      serverSays(chat, move.say);
    }
    chat.updated = Date.now();
    await save();
    Object.assign(autoState(chat.id), { count: 0, errorsInRow: 0, idleTurns: 0, stopped: false });
    scheduleAuto(chat);
  }

  async function jobFollowUp(chat, info) {
    const st = autoState(chat.id);
    if (info.aborted) { st.stopped = true; return; }
    st.errorsInRow = info.errored ? st.errorsInRow + 1 : 0;
    if (info.auto) st.idleTurns = info.toolCalls === 0 ? st.idleTurns + 1 : 0;
    const job = await readJob(dataPath('jobs'), chat.id).catch(() => null);
    if (!job) return;
    if (info.usage) await appendCost(dataPath('jobs'), chat.id, { role: 'writer', model: info.model, round: (job.scorecard?.round ?? 0) + 1, ...info.usage }).catch((err) => console.error('Could not record writer cost:', err.message));
    if (chat.busy) return;
    if (job.state === 'working') await postBlockerCard(chat, job);
    if (job.state === 'working' && !info.errored && job.items.length && job.items.every((i) => i.done)) {
      await runJobReview(chat);
      return;
    }
    scheduleAuto(chat);
  }

  function scheduleAuto(chat) {
    const st = autoState(chat.id);
    clearTimeout(st.timer);
    st.timer = setTimeout(() => { st.timer = null; startAuto(chat).catch((err) => console.error('Next round failed:', err.message)); }, AUTO_DELAY_MS);
    st.timer.unref?.();
  }

  async function startAuto(chat) {
    const st = autoState(chat.id);
    if (!getChats().includes(chat)) return;
    const job = await readJob(dataPath('jobs'), chat.id).catch(() => null);
    if (!job) return;
    const guard = autoGuard({
      state: job.state, itemsOpen: job.items.filter((i) => !i.done).length, itemsTotal: job.items.length,
      busy: !!chat.busy || runningTurns.size >= MAX_RUNNING, stopped: st.stopped,
      approvalPending: [...pendingApprovals.values()].some((p) => p.chatId === chat.id),
      blockerOpen: (chat.messages.flatMap((m) => (m.parts ?? []).filter((p) => p.t === 'blockers')).at(-1)?.items ?? []).some((i) => !i.answer),
      errorsInRow: st.errorsInRow, idleTurns: st.idleTurns, autoTurns: st.count,
    });
    if (guard.stop) {
      if (job.state === 'working' && !job.scorecard && job.items.some((i) => i.done) && !chat.busy) {
        serverSays(chat, `The writer is stuck (${guard.why}), so Canto reviews the work that is finished.`);
        await runJobReview(chat);
        return;
      }
      await setJobState(dataPath('jobs'), chat.id, 'stopped').catch((err) => console.error('Could not mark job stopped:', err.message));
      serverSays(chat, `The job stopped: ${guard.why}. Send a message to carry on.`);
      await save();
      return;
    }
    if (!guard.start) return;
    if (chat.provider === 'auto') {
      const { ready, skipped } = await roleCandidates('writer');
      if (!ready.length) {
        const say = waitNotice(st.noticed, 'writer', noModelNotice('writer', skipped));
        (st.noticed ??= {}).writer = true;
        if (say) { serverSays(chat, say); await save(); }
        armWait(chat, 'writer');
        return;
      }
      clearWait(chat, 'writer');
    }
    st.count++;
    await runTurn(null, quietResponse(), chat, { text: AUTO_TEXT, provider: chat.provider, model: chat.model, auto: true });
  }

  async function noteSource(chat, call, out, workspace) {
    const dir = dataPath('jobs');
    const job = await readJob(dir, chat.id).catch(() => null);
    if (!job || (out.status !== 'ok' && out.status !== 'error')) return;
    const drop = dropDirOf(chat.id);
    if ((call.name === 'read_file' || call.name === 'read_images') && drop && typeof call.args?.path === 'string') {
      const abs = path.resolve(workspace?.[0] ?? drop, call.args.path);
      if (insideDir(abs, drop)) {
        await upsertSource(dir, chat.id, { url: abs, state: out.status === 'ok' ? 'open' : 'unreadable', note: out.status === 'ok' ? 'read from the drop folder' : 'could not be read from the drop folder' });
      }
      return;
    }
    const url = sourceUrl(call);
    if (!url) return;
    const original = originalOf(url) ?? url;
    const state = out.status === 'ok' || out.status === 'error' ? classify(url, 0, finalUrlOf(out.result), out.result) : 'unreadable';
    const route = original !== url ? 'public' : String(call.name).startsWith('mcp__browser-full__') ? 'profile' : 'direct';
    const before = job.sources.find((x) => x.url === original);
    const domain = hostOf(original);
    if (state === 'open') {
      const unlocked = before && before.state !== 'open';
      await upsertSource(dir, chat.id, { url: original, state, note: unlocked ? `resolved: ${route === 'direct' ? 'read directly' : `read through the ${route} route`}` : route === 'direct' ? 'read' : `read through the ${route} route` });
      if (route !== 'direct' || unlocked) await noteWorked(accessFile(), domain, route === 'direct' ? 'public' : route).catch((err) => console.error('Could not record working route:', err.message));
      return;
    }
    const registry = await readRegistry(accessFile());
    const order = resolveOrder(state, knownRoute(registry, domain));
    await upsertSource(dir, chat.id, { url: original, state, note: order.length ? `blocked; next: ${order.join(' > ')}` : 'blocked' });
    if (order.includes('drop') && drop) await mkdir(drop, { recursive: true }).catch((err) => console.error('Could not create drop folder:', err.message));
    const hasBrowser = getConnectorConfigs().some((c) => c.name === 'browser-full' && c.enabled);
    const note = blockedNote({ url: original, state, order, dropDir: drop ?? '', signinOk: hasBrowser });
    if (!String(out.result).includes(`[Canto: ${original} is ${state}`)) out.result = `${out.result}\n\n${note}`;
  }

  async function probeJobSources(chat, access, signal) {
    const dir = dataPath('jobs');
    const job = await readJob(dir, chat.id).catch(() => null);
    if (!job) return 0;
    const visit = async (url) => {
      if (!connectors.has(PROBE_TOOL)) return { status: 'down', result: 'the browser-full connector is not running' };
      try { return { status: 'ok', result: await connectors.call(PROBE_TOOL, { url }, signal) }; } catch (err) { return { status: 'error', result: String(err.message ?? err) }; }
    };
    const record = async (url, seen) => {
      if (seen.status === 'down') {
        await upsertSource(dir, chat.id, { url, state: 'unvisited', note: `${PROBE_FAILED}: ${String(seen.result).slice(0, 80)}` });
        return;
      }
      await noteSource(chat, { name: PROBE_TOOL, args: { url } }, { status: seen.status, result: seen.result }, access);
    };
    const probed = await probeSources(job.sources, { visit, record });
    if (probed.length && (await readJob(dir, chat.id).catch(() => null))) await postBlockerCard(chat, await readJob(dir, chat.id));
    return probed.length;
  }

  async function startSignin(url, chatId = null) {
    if (signinChild) return { status: 409, error: 'A sign-in window is already open. Finish there, or close it, first.' };
    let target;
    try { target = new URL(String(url ?? '')); } catch { return { status: 400, error: 'Enter a full web address.' }; }
    if (!/^https?:$/.test(target.protocol)) return { status: 400, error: 'Only http and https addresses can be opened.' };
    const config = getConnectorConfigs().find((c) => c.name === 'browser-full');
    if (!config) return { status: 404, error: 'There is no browser-full connector.' };
    const playwright = playwrightPathFromCommand(config.command);
    if (!playwright) return { status: 500, error: 'Could not find the browser package of the browser-full connector.' };
    signinChild = {};
    try {
      connectors.stop(config.id);
      await sleep(1500);
      const profile = dataPath('browser-profile');
      await mkdir(profile, { recursive: true });
      const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'access', 'signin.mjs'), profile, target.href, playwright], { stdio: 'ignore', windowsHide: false });
      signinChild = child;
      const done = () => {
        if (signinChild !== child) return;
        signinChild = null;
        if (config.enabled) connectors.start(config);
        const chat = getChats().find((c) => c.id === chatId);
        if (chat) applyBlockerAnswer(chat, String(url), 'signed-in').catch(() => applyBlockerAnswer(chat, target.href, 'signed-in').catch((err) => console.error('Could not apply sign-in blocker answer:', err.message)));
      };
      child.on('exit', done);
      child.on('error', done);
      return { status: 200, ok: true };
    } catch (err) {
      signinChild = null;
      if (config.enabled) connectors.start(config);
      return { status: 500, error: `The sign-in window could not open: ${String(err.message).slice(0, 120)}` };
    }
  }

  async function outlineMissing(chat, root, file) {
    const job = await readJob(dataPath('jobs'), chat.id).catch(() => null);
    const abs = path.resolve(root, file);
    const name = path.basename(abs);
    if (!/^M\d\d - /i.test(name)) return false;
    const exists = await stat(abs).then(() => true, () => false);
    const mapText = await readFile(path.join(path.dirname(abs), '00 - Course Map.md'), 'utf8').catch(() => null);
    return holdModule({ job, name, exists, mapText });
  }

  async function judgeWithReviewers({ standard, checks, files, sources = [], inventory = '', signal, fileCap, avoid = null }) {
    const { ready, skipped } = await roleCandidates('reviewer');
    return judgeChain({
      ready, skipped, avoid, checks: checks ?? standard.checks,
      review: (c, todo) => judgedReview({ provider: providers[c.provider], model: c.model, effort: c.effort ?? 'high', standard, checks: todo, inventory, files, sources, signal, ...(fileCap ? { fileCap } : {}) }),
    });
  }

  async function runJobReview(chat) {
    if (chat.busy) return;
    const dir = dataPath('jobs');
    chat.busy = true;
    const abort = new AbortController();
    runningTurns.set(chat.id, abort);
    const st = autoState(chat.id);
    let carryOn = false;
    try {
      await setJobState(dir, chat.id, 'reviewing');
      const { ready: reviewers } = await roleCandidates('reviewer');
      if (!reviewers.length) {
        const say = waitNotice(st.noticed, 'review', REVIEW_WAIT_NOTICE);
        (st.noticed ??= {}).review = true;
        if (say) serverSays(chat, say);
        armWait(chat, 'review');
        return;
      }
      clearWait(chat, 'review');
      let reviewer = reviewers[0];
      const root = [chat.workspace, ...getAllowedFolders()].find(Boolean);
      const job = await readJob(dir, chat.id);
      const { outputs, detected, expanded = [] } = await detectOutputs(root, job.outputs);
      const within = (id) => outputs.some((o) => {
        const abs = path.resolve(root, id);
        return abs.endsWith('.md') && path.dirname(abs) === path.resolve(root, o.path);
      });
      const sources = sourcesFromMessages(chat.messages, { exclude: within });
      const quoteSources = sourcesFromMessages(chat.messages, { exclude: within, max: 5000, agents: true });
      const avoid = new Set();
      const reviewed = await reviewOutputs({
        root, outputs, sources, signal: abort.signal,
        inventory: sourcesInventory(job.sources) || undefined,
        loadStandard: (name) => loadStandard(name, { dataDir: dataPath('') }),
        quoteSources,
        judge: async (args) => { const r = await judgeWithReviewers({ ...args, avoid }); if (r.reviewer) reviewer = r.reviewer; return r; },
      });
      const { usage, filesByOutput, failures } = reviewed;
      const results = failUnvisited(reviewed.results, job.sources);
      if (failures.length) {
        serverSays(chat, `The review could not run: ${failures.map((f) => `${f.output || 'output'}: ${f.error}`).join('; ')}. Send a message to try again.`);
        return;
      }
      const note = detected ? `No output folder was declared, so these folders were reviewed: ${outputs.map((o) => o.path).join(', ')}.` : expanded.length ? `These subject folders were not declared but hold notes, so they were reviewed too: ${expanded.join(', ')}.` : '';
      const card = await recordReview(dir, chat.id, { results: applySkips(results, job.sources), usage, note });
      for (const [model, u] of Object.entries(usage.models ?? {})) await appendCost(dir, chat.id, { role: 'reviewer', model, round: card.round, ...u }).catch((err) => console.error('Could not record reviewer cost:', err.message));
      await learnFromRound(chat.id, card).catch((err) => console.error('Could not record the writer results:', err.message));
      const learned = getSettings().learnOrder !== false ? orderNote((await roleCandidates('writer').catch(() => ({}))).moved ?? []) : '';
      const after = await readJob(dir, chat.id);
      const decision = decideAfterReview({ card, existing: after.items.filter((i) => !i.done).map((i) => i.text), capacity: MAX_ITEMS - after.items.length });
      if (decision.fixes.length) await addItems(dir, chat.id, decision.fixes);
      await setLocked(dir, chat.id, computeLocks(card, filesByOutput));
      const asking = decision.state === 'asking';
      const toAsk = asking ? blockerItems(after.sources) : [];
      if (asking && !toAsk.length && !unansweredBlocked(after.sources).length) decision.state = 'stopped';
      await setJobState(dir, chat.id, decision.state);
      const spent = costLine(await readCost(dir, chat.id).catch(() => null));
      serverSays(chat, `${scorecardMessage(card, decision, { note })}${spent ? `\n${spent}` : ''}${learned ? `\n${learned}` : ''}`, { provider: reviewer.provider, model: reviewer.model, review: true });
      if (decision.state === 'asking') await postBlockerCard(chat, after);
      carryOn = decision.state === 'working';
      if (carryOn) Object.assign(st, { count: 0, idleTurns: 0 });
    } catch (err) {
      if (abort.signal.aborted) { st.stopped = true; serverSays(chat, 'The review was stopped.'); } else {
        console.error('Review failed:', err.message);
        serverSays(chat, `The review failed: ${String(err.message).slice(0, 160)}. Send a message to try again.`);
      }
    } finally {
      chat.busy = false;
      runningTurns.delete(chat.id);
      await save();
      if (carryOn && !st.stopped) scheduleAuto(chat);
    }
  }

  return {
    autoJobs, autoState, forgetAuto, armWait, clearWait,
    postBlockerCard, applyBlockerAnswer, jobFollowUp, scheduleAuto,
    dropDirOf, noteSource, probeJobSources, startSignin,
    outlineMissing, judgeWithReviewers, runJobReview,
  };
}
