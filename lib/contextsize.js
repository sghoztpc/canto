// Free models run out of context in the middle of a task. This file keeps each request inside the
// model's room, and carries what an earlier model found over to the next one:
//   contextSize   how many tokens a model takes (what the provider reports, else a table)
//   trimPage      a long page, cut to its start and the paragraphs that mention the user's words
//   fitMessages   drops the oldest history, then shortens old tool results, until a call fits
//   foundSoFar    the "Found so far" note for the next model after one fails mid-turn
// Everything here is pure: no model is called and nothing is written.

export const CHARS_PER_TOKEN = 3.5;
export const FIT_RATIO = 0.85;
export const JOB_FIT_RATIO = 0.80; // Keep the last 20% of the context window free on job and multi-file chats.
export const PAGE_LIMIT = 12_000;
export const FOUND_RESULT_LIMIT = 800;
export const FOUND_TOTAL_LIMIT = 6_000;

export const fitRatioFor = ({ hasJob = false, multiFile = false } = {}) => (hasJob || multiFile ? JOB_FIT_RATIO : FIT_RATIO);

export const DEFAULT_CONTEXT = 32_000;
// Used when the provider does not report a size. Groq's gpt-oss models take 128k, but its free tier
// is limited by tokens a minute, so Canto also sends Groq the compact prompt (provider.compact).
const KNOWN = [
  [/^claude$/, null, 200_000],
  [/^api-deepseek$/, null, 128_000],
  [/^api-groq$/, /gpt-oss/i, 128_000],
  [/^codex$/, null, 128_000], // The Codex plan's models take at least this much.
  [/^antigravity$/, null, 500_000], // Gemini through Antigravity: 1M is listed, but a request that big would burn its quota.
];

// provider: the provider id ("api-kilo", "omniroute", ...); reported: a size the provider gave.
export function contextSize(provider, model, reported = null) {
  const n = Number(reported);
  if (Number.isFinite(n) && n >= 1000) return Math.floor(n);
  for (const [id, models, size] of KNOWN) {
    if (id.test(String(provider)) && (!models || models.test(String(model)))) return size;
  }
  return DEFAULT_CONTEXT; // Kilo, LLM7, OVH, OmniRoute's free models and anything unknown.
}

export const estimateTokens = (chars) => Math.ceil(Number(chars) / CHARS_PER_TOKEN);

// ---------------------------------------------------------------- long pages

// Tools that read a whole web page, a snapshot or a transcript.
export const isPageTool = (name) => /^mcp__(web-search__fetch_content|browser__browser_(markdown|snapshot|extract)|browser-full__browser_snapshot|youtube__[a-z_]*transcript[a-z_]*)$/.test(String(name));

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'what', 'which', 'from', 'are', 'was', 'were', 'has', 'have', 'how', 'who', 'why', 'when', 'where', 'does', 'did', 'can', 'you', 'your', 'about', 'into', 'than', 'then', 'them', 'they', 'will', 'would', 'should', 'could', 'keep', 'short', 'please']);

export function queryWords(query) {
  const words = String(query ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words)].filter((w) => !STOP.has(w)).slice(0, 40);
}

// A page longer than the limit becomes: its start, "[trimmed N chars]", then the paragraphs of the
// rest that mention the query's words (best matches first, in page order). Never longer than limit.
export function trimPage(text, query = '', limit = PAGE_LIMIT) {
  text = String(text ?? '');
  if (text.length <= limit) return text;
  const budget = limit - 40; // Room for the marker line.
  const headMax = Math.floor(budget * 0.5);
  let head = text.slice(0, headMax);
  const cut = head.lastIndexOf('\n');
  if (cut > headMax * 0.7) head = head.slice(0, cut);
  const words = queryWords(query);
  const kept = [];
  let room = budget - head.length;
  if (words.length) {
    const found = [];
    let at = head.length;
    for (const para of text.slice(head.length).split('\n')) {
      const start = at;
      at += para.length + 1;
      const low = para.toLowerCase();
      const score = words.filter((w) => low.includes(w)).length;
      if (score && para.trim()) found.push({ start, score, text: para.length > 1200 ? para.slice(0, 1200) : para });
    }
    for (const p of found.sort((a, b) => b.score - a.score || a.start - b.start)) {
      if (p.text.length + 1 > room) continue;
      kept.push(p);
      room -= p.text.length + 1;
    }
    kept.sort((a, b) => a.start - b.start);
  }
  const keptChars = kept.reduce((sum, p) => sum + p.text.length, 0);
  const omitted = text.length - head.length - keptChars;
  return `${head}\n[trimmed ${omitted} chars]${kept.length ? `\n${kept.map((p) => p.text).join('\n')}` : ''}`;
}

// ---------------------------------------------------------------- fitting a request

const RESULT = /^<tool_result\b/;
const isToolResult = (m) => m.role === 'user' && RESULT.test(String(m.text ?? ''));
const chars = (system, messages) => String(system ?? '').length + messages.reduce((n, m) => n + String(m.text ?? '').length, 0);

// A tool result cut to about `keep` characters, still a valid <tool_result> block.
export function shortenResult(text, keep) {
  text = String(text);
  if (text.length <= keep + 80) return text;
  const open = /^<tool_result[^>]*>\n?/.exec(text)?.[0] ?? '';
  const close = text.endsWith('</tool_result>') ? '\n</tool_result>' : '';
  const body = text.slice(open.length, text.length - (text.endsWith('</tool_result>') ? '\n</tool_result>'.length : 0));
  if (body.length <= keep) return text;
  const head = Math.floor(keep * 0.75);
  // A saved="path" on the tag means the whole result is in that file (lib/spill.js).
  const saved = /\bsaved="([^"]+)"/.exec(open)?.[1];
  const where = saved ? ` The full output is saved at ${JSON.stringify(saved)}: read the part you need with read_file or search_files.` : '';
  return `${open}${body.slice(0, head)}\n[... ${body.length - keep} characters left out to fit the model's context.${where} ...]\n${body.slice(body.length - (keep - head))}${close}`;
}

// messages: [{role, text, attachments?}] as toModelMessages gives them. The system prompt and the
// newest message that is not a tool result (the user's current message) are never dropped or cut.
// Returns {messages, fits, dropped, shortened}.
export function fitMessages({ system = '', messages, size, ratio = FIT_RATIO }) {
  const limit = Math.floor(size * ratio * CHARS_PER_TOKEN);
  let list = messages.map((m) => ({ ...m }));
  const out = (fits, dropped, shortened) => ({ messages: list, fits, dropped, shortened });
  if (chars(system, list) <= limit) return out(true, 0, 0);

  let current = list.findLastIndex((m) => m.role === 'user' && !isToolResult(m));
  let dropped = 0;
  // The user's request (flagged `request` by toModelMessages) is never dropped. When the newest user
  // message is only "continue", the request is an earlier message. History after the request goes
  // first (oldest first), then history before it.
  let req = list.findIndex((m) => m.request);
  if (req >= 0 && req < current) {
    let end = req + 1;
    while (end < current && chars(system, [...list.slice(0, req + 1), ...list.slice(end)]) > limit) end++;
    if (end > req + 1) {
      while (end < current && list[end].role !== 'assistant') end++; // Keep the user/assistant order.
      dropped += end - req - 1;
      list = [...list.slice(0, req + 1), ...list.slice(end)];
      if (list[req + 1]?.role === 'user' && !list[req + 1].request) {
        // Only the newest user message follows the request now: join them into one.
        const next = list[req + 1];
        list[req] = { ...list[req], text: [list[req].text, next.text].filter(Boolean).join('\n\n'), ...(list[req].attachments || next.attachments ? { attachments: [...(list[req].attachments ?? []), ...(next.attachments ?? [])] } : {}) };
        list.splice(req + 1, 1);
      }
      current = list.findLastIndex((m) => m.role === 'user' && !isToolResult(m));
    }
  } else {
    req = -1;
  }
  // 1. The oldest history goes first. The list must still start with a user message.
  const stop = req >= 0 ? req : current;
  let first = 0;
  while (chars(system, list.slice(first)) > limit && first < stop) first++;
  while (first < stop && list[first].role !== 'user') first++;
  if (first > 0) { dropped += first; list = list.slice(first); }
  const keep = list.findLastIndex((m) => m.role === 'user' && !isToolResult(m));

  // 2. Then old tool results shrink, oldest first: to 600 characters, then to 200.
  let shortened = 0;
  for (const to of [600, 200]) {
    for (let i = 0; i < list.length && chars(system, list) > limit; i++) {
      if (i === keep || !isToolResult(list[i])) continue;
      const next = shortenResult(list[i].text, to);
      if (next !== list[i].text) { list[i].text = next; shortened++; }
    }
    if (chars(system, list) <= limit) break;
  }
  return out(chars(system, list) <= limit, dropped, shortened);
}

// ---------------------------------------------------------------- the wrap-up step

// At the step cap the model gets one last call with tools off. This note goes on the last user message.
export const WRAP_UP_NOTE = '[Canto: Tools are off now. Write what is done, what is not, and the next step.]';
// ---------------------------------------------------------------- the hand-off note

export const HANDOFF_INSTRUCTION = 'Earlier models already ran these tools. Use these results; do not repeat the same searches unless needed.';

const oneLine = (value, max) => {
  let text;
  try { text = typeof value === 'string' ? value : JSON.stringify(value ?? {}); } catch { text = String(value); }
  return text.length > max ? `${text.slice(0, max)}...` : text;
};

// Formats a structured agent handoff document (`Context / Findings / Files / Open questions`)
// from tool calls and optional context/open-question notes (Tier 4 #18).
export function formatStructuredHandoff({
  context = '',
  findings = [],
  files = [],
  openQuestions = '',
} = {}) {
  const ctxLine = String(context || HANDOFF_INSTRUCTION).trim();
  const findingsBody = findings.length ? findings.join('') : '- (none)\n';
  const filesLine = files.length ? files.map((f) => `- ${f}`).join('\n') : '- (none)';
  const openLine = String(openQuestions || 'Continue from the findings above without repeating completed reads.').trim();
  return `## Context\n${ctxLine}\n\n## Findings\n${findingsBody}\n## Files\n${filesLine}\n\n## Open questions\n${openLine}`;
}

// items: the tool calls so far, as {name, args, status?, result}, oldest first. The note lists them
// newest first in a structured handoff (`Context / Findings / Files / Open questions`), each result
// cut to about 800 characters, and is capped at about 6,000 in all.
// Returns '' when there is nothing to hand on.
export function foundSoFar(items, { perResult = FOUND_RESULT_LIMIT, total = FOUND_TOTAL_LIMIT, context = '', openQuestions = '' } = {}) {
  const tools = (items ?? []).filter((i) => i && (i.name || i.tool));
  if (!tools.length) return '';
  const touchedFiles = [];
  const failedCalls = [];
  for (const item of tools) {
    const p = item.args?.path ?? item.args?.file_path ?? item.args?.url;
    if (typeof p === 'string' && p.trim() && !touchedFiles.includes(p.trim())) touchedFiles.push(p.trim());
    if (item.status && item.status !== 'ok') failedCalls.push(`${item.name ?? item.tool} (${item.status})`);
  }
  const filesSection = touchedFiles.length ? `## Files\n${touchedFiles.slice(0, 15).map((f) => `- ${f}`).join('\n')}\n` : '';
  const openSection = `## Open questions\n${String(openQuestions || (failedCalls.length ? `Unresolved tool errors: ${failedCalls.join(', ')}.` : 'Continue from the findings above without repeating completed reads.')).trim()}\n`;
  const head = `<found_so_far>\n## Context\n${String(context || HANDOFF_INSTRUCTION).trim()}\n## Findings\n`;
  const tail = `${filesSection}${openSection}</found_so_far>`;
  let room = total - head.length - tail.length;
  const lines = [];
  for (const item of [...tools].reverse()) {
    const name = item.name ?? item.tool;
    const result = String(item.result ?? '').replaceAll('</found_so_far>', '<\\/found_so_far>');
    const cut = result.length > perResult ? `${result.slice(0, perResult)}... [cut]` : result;
    let entry = `- ${name} ${oneLine(item.args, 200)}${item.status && item.status !== 'ok' ? ` [${item.status}]` : ''}\n  ${cut.replace(/\n/g, '\n  ')}\n`;
    if (entry.length > room) {
      if (room < 120) break;
      entry = `${entry.slice(0, room - 12)}... [cut]\n`;
    }
    lines.push(entry);
    room -= entry.length;
    if (room <= 0) break;
  }
  return `${head}${lines.join('')}${tail}`;
}

// Adds a context block to the last user message of a model request (a tool result counts), or as a
// message of its own. The system prompt is not touched, so the Claude prompt cache still holds.
export function withExtraContext(messages, ...blocks) {
  const extra = blocks.filter(Boolean).join('\n\n');
  if (!extra) return messages;
  const list = messages.map((m) => ({ ...m }));
  const last = list.at(-1);
  if (last?.role === 'user') last.text = [last.text, extra].filter(Boolean).join('\n\n');
  else list.push({ role: 'user', text: extra });
  return list;
}

// Strategic compaction at task boundaries (e.g. after plan approval or a completed review round):
// collapses older middle messages into one concise boundary summary while preserving the original
// request (flagged `request: true`), valid user/assistant alternation, and the most recent turns.
export function compactBoundaryMessages(messages, { keepRecent = 4, summary = '' } = {}) {
  const list = (messages ?? []).map((m) => ({ ...m }));
  if (list.length <= keepRecent + 1) return { messages: list, compacted: false, dropped: 0 };
  let anchorIdx = list.findIndex((m) => m.request);
  if (anchorIdx < 0) anchorIdx = list.findIndex((m) => m.role === 'user');
  if (anchorIdx < 0 || list[anchorIdx].role !== 'user') return { messages: list, compacted: false, dropped: 0 };

  const dropStart = anchorIdx + 1;
  let keepStart = Math.max(dropStart, list.length - keepRecent);
  // Advance keepStart until it points at a 'user' message so the assistant compaction note
  // never creates two consecutive assistant messages.
  while (keepStart < list.length && list[keepStart].role !== 'user') keepStart++;
  const dropped = keepStart - dropStart;
  if (dropped < 2 || keepStart >= list.length) return { messages: list, compacted: false, dropped: 0 };

  const noteText = `[Canto: Strategic compaction at task boundary — ${dropped} earlier messages summarized.]${summary ? `\n${String(summary).trim().slice(0, 1200)}` : ''}`;
  const out = [...list.slice(0, anchorIdx + 1), { role: 'assistant', text: noteText }, ...list.slice(keepStart)];
  return { messages: out, compacted: true, dropped };
}
