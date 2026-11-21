// The working-mode standard: every model, from any provider, is a class, and every reply runs
// at an effort. Claude Code made this a grid of three models and four efforts; Canto applies the
// same grid to DeepSeek and OmniRoute's models too.
//
//   class      Claude    Google (Gemini)   DeepSeek          OmniRoute (by size in the name)
//   light      Haiku     Flash Lite        -                 small (under ~15B), nano, mini, lite
//   standard   Sonnet    Flash             deepseek-flash    mid-size
//   heavy      Opus      Pro               deepseek-v4-pro   large (over ~120B), ultra, pro
//
// Effort reaches each model in its own way:
//   Claude      the CLI's --effort.
//   API         reasoning_effort, when the service accepts it (Extra works as High).
//   all others  also get written working rules for the effort, since their native setting is
//               missing or coarser than Claude's.

export const CLASSES = ['light', 'standard', 'heavy'];
export const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

// Auto's ladder, cheapest first. It never goes past heavy at high effort (Opus High).
export const LADDER = [
  { cls: 'light', effort: 'low', use: 'small talk, a yes/no, one fact' },
  { cls: 'light', effort: 'medium', use: 'a short question, a definition' },
  { cls: 'standard', effort: 'low', use: 'a small, clear task: a quick fix or a short piece of writing' },
  { cls: 'standard', effort: 'medium', use: 'everyday coding, writing and explaining' },
  { cls: 'standard', effort: 'high', use: 'a detailed task across a few files, or careful analysis' },
  { cls: 'heavy', effort: 'medium', use: 'design or a hard bug with a clear scope' },
  { cls: 'heavy', effort: 'high', use: 'planning, architecture, long multi-step reasoning' },
];
export const AUTO_CAP = { cls: 'heavy', effort: 'high' };

// The class of a model. Unknown models count as standard.
export function classOf(provider, model) {
  const m = String(model ?? '').toLowerCase();
  if (provider === 'claude') return /haiku/.test(m) ? 'light' : /opus|fable/.test(m) ? 'heavy' : 'standard';
  // Codex families: Astra heavy, Sol and Terra standard, Luna light (the ranking of 2026-11-20).
  if (provider === 'codex') return /astra/.test(m) ? 'heavy' : /luna/.test(m) ? 'light' : 'standard';
  // Gemini through Antigravity: flash-lite light, pro heavy, the flash models and the rest standard.
  if (provider === 'antigravity') return /lite/.test(m) ? 'light' : /pro/.test(m) ? 'heavy' : 'standard';
  if (/\b(nano|mini|lite|small|tiny)\b|[-_/](nano|mini|lite|small|tiny)\b/.test(m)) return 'light';
  if (/\b(ultra|pro|large|max|opus)\b|[-_/](ultra|pro|large|max)\b|reasoner/.test(m)) return 'heavy';
  // A size in the name, such as 31b or a55b, decides the rest. The largest number wins.
  const sizes = [...m.matchAll(/(\d+(?:\.\d+)?)b\b/g)].map((x) => Number(x[1]));
  if (sizes.length) {
    const size = Math.max(...sizes);
    return size < 15 ? 'light' : size > 120 ? 'heavy' : 'standard';
  }
  return 'standard';
}

// Effort, capped: Auto and subagents never go past high.
export function capEffort(effort, cap = 'high') {
  const i = EFFORT_ORDER.indexOf(effort);
  const c = EFFORT_ORDER.indexOf(cap);
  return i < 0 ? 'medium' : EFFORT_ORDER[Math.min(i, c)];
}

// reasoning_effort for OpenAI-style APIs, which go up to high.
export const apiReasoningEffort = (effort) => ({ low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' })[effort] ?? null;

// Written working rules for each effort, for models whose own effort setting is missing or
// coarser than Claude's. Claude gets none: its --effort already does this.
const EFFORT_RULES = {
  low: 'Answer directly and briefly. Use a tool only when the answer depends on it, and do not explore beyond the question.',
  medium: 'Be thorough enough to be right: look at what you need, then answer. Stay focused on the question.',
  high: 'Work carefully. Read what matters, think through edge cases, and check your result against the request before you say it is done.',
  xhigh: 'Be exhaustive. Investigate fully, compare the options, and verify each step and claim before you answer.',
  max: 'Be exhaustive. Investigate fully, compare the options, and verify each step and claim before you answer.',
};
// Heavy work in Auto: Claude guides and the cheap models work, so Claude's limit goes on the
// thinking, not on dozens of tool steps that each resend the whole chat.
export const GUIDE_PROMPT = `

Guide mode (this is heavy work, and you are the guide). Your limit is precious; the worker agents are cheap. So:
1. Read only what you need to plan. Then write a short numbered plan.
2. Hand the work out with delegate: each step goes to fast-worker (it edits, writes, runs commands) or searcher (it finds, reads, searches the web), with a precise task: inputs, files, what done looks like. Give independent steps their own delegate calls. Do not do long tool work yourself.
3. Check each report against the plan. Fix small things yourself; send bigger misses back to a worker with exact instructions.
4. Finish with what was done, what was checked, and anything still open.
Doing a step yourself is fine when it is quicker than explaining it (a one-line edit, one file read).`;

export function effortPrompt(provider, effort) {
  if (provider === 'claude' || !EFFORT_RULES[effort]) return '';
  const label = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra', max: 'max' }[effort];
  return `\n\nEffort for this reply: ${label}. ${EFFORT_RULES[effort]}`;
}

export const ladderLabel = (step) => `${step.cls[0].toUpperCase()}${step.cls.slice(1)} · ${{ low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' }[step.effort]}`;
