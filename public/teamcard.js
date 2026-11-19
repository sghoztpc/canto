// The Team card: one card per team run in a reply, in the style of assistant-ui's multi-agent view.
// A header ("Team · research", "2/4 working"), one lane per part (title, model, status dot, time),
// and under a clicked lane a read-only thread: the worker's tool calls, one line each, and its report.
// It has no buttons for the worker, no inputs and no approvals: workers can only read.
// The server sends the whole team part again on every change, and the card redraws from it.

import { markdown } from './markdown.js';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const PROVIDER_NAMES = { 'api-groq': 'Groq', 'api-kilo': 'Kilo', 'api-llm7': 'LLM7', 'api-ovh': 'OVH', 'api-deepseek': 'DeepSeek', omniroute: 'OmniRoute', codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };

// "api-groq:openai/gpt-oss-120b" -> "Groq gpt-oss-120b"; "api-kilo:kilo-auto/free" -> "Kilo".
export function shortModel(entry) {
  const text = String(entry ?? '');
  const at = text.indexOf(':');
  if (at <= 0) return text || '?';
  const id = text.slice(0, at);
  const provider = PROVIDER_NAMES[id] ?? id.replace(/^api-/, '').replace(/^\w/, (c) => c.toUpperCase());
  let model = text.slice(at + 1).split('/').at(-1).replace(/:free$/, '');
  if (model === 'auto' || model === 'free' || model.toLowerCase().startsWith(provider.toLowerCase())) model = '';
  return model ? `${provider} ${model}` : provider;
}

export function elapsed(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

const STATUS_TEXT = { working: 'working', done: 'done', failed: 'failed', 'handed-on': 'handed on' };

export function teamSummary(part) {
  const total = part.parts.length;
  const done = part.parts.filter((p) => p.status === 'done').length;
  const failed = part.parts.filter((p) => p.status === 'failed').length;
  const working = total - done - failed;
  return working ? `${working}/${total} working` : `${done}/${total} done${failed ? ` · ${failed} failed` : ''}`;
}

const briefArgs = (args) => {
  const value = Object.values(args ?? {}).find((v) => typeof v === 'string') ?? '';
  return String(value).replace(/\s+/g, ' ').slice(0, 70);
};
const toolName = (name) => String(name ?? '').replace(/^mcp__/, '').replace('__', ' · ');

function callLine(entry) {
  const mark = { ok: '✓', error: '!', denied: '×' }[entry.status] ?? '✓';
  const details = el('details', { className: 'team-call' });
  details.dataset.status = entry.status ?? 'ok';
  details.append(el('summary', {},
    el('span', { className: 'mark', textContent: mark }),
    el('span', { className: 'label', textContent: `${toolName(entry.tool)} ${briefArgs(entry.args)}`.trim(), title: toolName(entry.tool) })));
  const body = el('div', { className: 'detail' });
  body.append(el('p', { className: 'detail-label', textContent: 'Arguments' }), el('pre', { textContent: JSON.stringify(entry.args ?? {}, null, 1) }));
  if (entry.result) body.append(el('p', { className: 'detail-label', textContent: 'Result' }), el('pre', { textContent: entry.result }));
  details.append(body);
  return details;
}

function thread(part, lane) {
  const box = el('div', { className: 'team-thread' });
  box.dataset.i = lane;
  box.append(el('div', { className: 'team-thread-head', textContent: `${part.title} · ${shortModel(part.model)}` }),
    el('p', { className: 'team-task', textContent: part.task }));
  for (const entry of part.transcript ?? []) {
    if (entry.role === 'tool') box.append(callLine(entry));
    else if (entry.role === 'note') box.append(el('p', { className: 'team-note', textContent: entry.text }));
  }
  if (part.status === 'working' || part.status === 'handed-on') box.append(el('p', { className: 'team-note', textContent: 'Working…' }));
  if (part.report) {
    const report = el('div', { className: 'team-report text' });
    report.innerHTML = markdown(part.report);
    box.append(report);
  }
  return box;
}

function lane(part, i, open, onToggle) {
  const button = el('button', { type: 'button', className: 'team-lane' });
  button.dataset.i = i;
  button.dataset.status = part.status;
  button.setAttribute('aria-expanded', String(open));
  const handed = part.handoffs?.length ? part.handoffs.at(-1) : null;
  const time = el('span', { className: 'team-time' });
  if (part.startedAt) { time.dataset.start = part.startedAt; if (part.endedAt) time.dataset.end = part.endedAt; time.textContent = elapsed((part.endedAt ?? Date.now()) - part.startedAt); }
  button.append(
    el('span', { className: 'team-dot', title: STATUS_TEXT[part.status] ?? part.status }),
    el('span', { className: 'team-lane-title', textContent: part.title, title: part.title }),
    el('span', { className: 'team-lane-meta' },
      el('span', { className: 'team-model', textContent: shortModel(part.model), title: part.model ?? '' }),
      ...(handed ? [el('span', { className: 'team-next', textContent: `→ ${shortModel(handed)}`, title: `Handed on to ${handed}` })] : []),
      time));
  button.onclick = onToggle;
  return button;
}

// Builds (or redraws) the card for a team part. Open lanes stay open across redraws.
export function teamCard(part, card = null) {
  const open = card ? card._open : new Set();
  card ??= el('div', { className: 'team-card' });
  card._open = open;
  card._part = part;
  const redraw = () => teamCard(card._part, card);
  card.dataset.job = part.job;
  const lanes = el('div', { className: 'team-lanes' });
  lanes.style.setProperty('--cols', String(Math.min(Math.max(part.parts.length, 1), 4)));
  part.parts.forEach((p, i) => lanes.append(lane(p, i, open.has(i), () => { if (open.has(i)) open.delete(i); else open.add(i); redraw(); })));
  const threads = [...open].filter((i) => part.parts[i]).sort((a, b) => a - b).map((i) => thread(part.parts[i], i));
  card.replaceChildren(
    el('div', { className: 'team-head' },
      el('span', { className: 'team-title', textContent: `Team · ${part.job}` }),
      el('span', { className: 'team-chip', textContent: teamSummary(part) })),
    lanes, ...threads);
  return card;
}

// Running lanes show their time ticking. One timer for the whole page.
let ticking = false;
export function startTeamClock() {
  if (ticking) return;
  ticking = true;
  setInterval(() => {
    for (const node of document.querySelectorAll('.team-time[data-start]:not([data-end])')) node.textContent = elapsed(Date.now() - Number(node.dataset.start));
  }, 1000);
}
