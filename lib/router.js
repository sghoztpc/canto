// Auto: before a message runs, its difficulty picks both the class of model and the effort, from
// the ladder in lib/levels.js. Easy things don't spend Opus, and nothing goes past Opus High.
//   1 light · low        small talk, a yes/no, one fact
//   2 light · medium     a short question, a definition
//   3 standard · low     a small, clear task
//   4 standard · medium  everyday coding, writing, explaining
//   5 standard · high    a detailed task across a few files
//   6 heavy · medium     design or a hard bug with a clear scope
//   7 heavy · high       planning, architecture, long multi-step reasoning
// A free check on the words settles the clear cases at once. The unclear ones go to a small,
// free model (the team's "router" list) that answers with a step number. If that fails, the free
// check's guess stands. Plan mode is always step 7: the main agent writes the plans.
import { LADDER } from './levels.js';

const HARD = /\b(plan|planning|design|architect\w*|refactor\w*|debug\w*|root cause|optimi[sz]\w*|prove|proof|derive|strategy|roadmap|trade-?offs?|migrat\w*|security|algorithm\w*|in depth|thorough\w*|blueprint|game ?plan|from scratch|whole (app|project|codebase)|end-?term)\b/i;
// Asking for work to be done. Topic words (Python, SQL, regex) don't count: "what does len()
// do in Python?" is one fact, not a coding task.
const MEDIUM = /\b(write|rewrite|fix|summari[sz]e|compare|translate|convert|implement|test|analy[sz]e|review|edit|create|build|make|generate|draft|chart|plot|clean|essay|email|report)\b/i;
const QUESTION = /^(what|who|when|where|which|why|how|is|are|does|do|can|could|should|explain|define)\b/i;
const CHAT = /^(hi|hello|hey|yo|thanks?|thank you|cảm ơn|chào|ok(ay)?|cool|nice|yes|no|good (morning|night|evening)|how are you|what'?s up)\b/i;

const step = (n, why, sure) => ({ step: n, ...LADDER[n - 1], why, sure });

// The free check. "sure" means the words settle it; otherwise the router model is asked.
function grade({ text = '', mode = 'ask', approvePlan = false, attachments = 0 }) {
  if (mode === 'plan') {
    // Plan mode is the top step when there is work to plan. A plain question (steps 1-2, such
    // as a quick lookup) needs no plan, so it gets the cheap model it would get anyway.
    const plain = grade({ text, attachments });
    return plain.step <= 2 ? { ...plain, why: `${plain.why}; plan mode, but nothing to plan` } : step(7, 'plan mode: the main agent writes the plan', true);
  }
  if (approvePlan) return step(4, 'checking the subagent\'s work against the approved plan', true);
  const t = String(text).trim();
  const words = t.split(/\s+/).filter(Boolean).length;
  const hard = HARD.test(t);
  const medium = MEDIUM.test(t);
  const code = (t.match(/```/g) ?? []).length >= 2;
  // "a 10,000-word essay", "3000 words": a long piece of writing is heavy work, whatever words
  // it is asked in. (It once went to a free model as a small "write" task.)
  const asked = /(\d{1,3}(?:[,.\s]\d{3})+|\d+)\s*k?\s*-?\s*words?\b/i.exec(t);
  const askedWords = asked ? Number(asked[1].replace(/[,.\s]/g, '')) * (/\dk/i.test(asked[0]) ? 1000 : 1) : 0;
  const longWrite = askedWords >= 1500;
  const plain = !hard && !medium && !code && !attachments && !longWrite;
  if (plain && words <= 12 && CHAT.test(t)) return step(1, 'small talk', true);
  if (plain && words <= 15) return step(2, 'a short, simple question', true);
  if (plain && words <= 30 && QUESTION.test(t)) return step(2, 'a short question about one thing', true);

  let score = 0;
  const why = [];
  if (hard) { score += 2; why.push('asks for planning, design or deep work'); }
  if (medium) { score += 1; why.push('a normal task such as code or writing'); }
  if (longWrite) { score += 3; why.push(`a long piece of writing (about ${askedWords.toLocaleString('en-US')} words)`); }
  if (code) { score += 1; why.push('includes code'); }
  if (attachments) { score += 1; why.push('has files attached'); }
  if (words > 250) { score += 2; why.push('a long request'); } else if (words > 80) { score += 1; why.push('a detailed request'); }
  const reason = why.join(', ') || 'a simple request';
  if (score >= 4) return step(7, reason, true);
  if (score === 0) return step(2, reason, true);
  if (score === 1 && !hard) return step(words <= 25 ? 3 : 4, reason, true);
  // In between: the router model decides. If it can't, this guess stands.
  return step(hard ? 6 : 5, reason, false);
}

// What kind of job a request is, for team mode's crews (lib/crew.js). The grader answers this too;
// these words are the fallback when it does not.
const JOB_CODE = /```|\b(code|coding|function|bug|debug\w*|refactor\w*|implement\w*|script|compile|unit tests?|python|javascript|typescript|sql|regex|api endpoint)\b|\.(py|js|ts|tsx|jsx|java|cpp|go|rs|html|css|sql)\b/i;
const JOB_READING = /https?:\/\/|\b(transcript|youtube|article|webpage|web page|pdf|summari[sz]e (this|the)|read (this|the))\b/i;
const JOB_RESEARCH = /\b(research|compare|comparison|look ?up|search|find out|latest|current|price|prices|news|reviews?|versus|vs\.?)\b/i;
const JOB_WRITING = /\b(write|rewrite|essay|email|draft|story|blog|post|translate|proofread|report)\b/i;
export const JOBS = ['research', 'reading', 'code', 'writing', 'chat'];
export const jobOf = (text) => {
  const t = String(text ?? '');
  return JOB_CODE.test(t) ? 'code' : JOB_READING.test(t) ? 'reading' : JOB_RESEARCH.test(t) ? 'research' : JOB_WRITING.test(t) ? 'writing' : 'chat';
};
// "(1) ... (2) ...", "1) ... 2) ...", or lines starting 1. 2.: a request with several separate items.
export const enumerated = (text) => new Set([...String(text ?? '').matchAll(/(?:^|[\s(])\(?(\d)[.)](?=\s)/gm)].map((m) => m[1])).size >= 2;

// The grade of a request: its step, and the job and number of independent parts team mode needs.
// The words alone say parts = 1. A request with a numbered list is left to the router model, which
// is the one that can say how many parts there really are.
export function heuristic(input) {
  const d = grade(input);
  const job = d.step <= 2 ? 'chat' : jobOf(input.text);
  const listed = d.sure && d.step >= 3 && input.mode !== 'plan' && !input.approvePlan && enumerated(input.text);
  return { ...d, ...(listed ? { sure: false, why: `${d.why}; has several separate items` } : {}), job, parts: 1 };
}

// A reply to the assistant's own questions: the turn before asked the user something, and this
// message is short. It is the go-ahead for that turn's work, so it keeps that turn's grade. (The
// answers "1. Own study 2. neutral summary..." to a 10,000-word essay's questions were once graded
// a short question, and a light model started the essay.)
export function answersQuestion(askedText, text) {
  const asked = String(askedText ?? '');
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean).length;
  return words > 0 && words <= 150 && (asked.match(/\?/g) ?? []).length >= 1;
}

// How many readers a request's sources need, by the words alone: a playlist or channel is 3,
// several links are one each (at most 4), and "all the files/lectures/videos" is 3. 1 otherwise.
// The router model judged a 10,000-word essay over a 26-lecture playlist "1 part" twice, so a big
// job with many sources starts a team by this rule instead.
export function manySources(text) {
  const t = String(text ?? '');
  const links = new Set(t.match(/https?:\/\/\S+/g) ?? []).size;
  if (/youtube\.com\/(playlist|@|c\/|channel\/)|[?&]list=/i.test(t)) return 3;
  if (links >= 2) return Math.min(4, links);
  if (/\b(all|every|each)( of)?( the| my| these| those)? (files|documents|docs|pdfs|lectures|transcripts|videos|chapters|papers|articles|pages|sources)\b/i.test(t)) return 3;
  return 1;
}

export const ROUTER_SYSTEM =`You sort requests for an AI assistant by how hard they are, so the right model and effort answer. Pick the lowest step that will still do the request well:
${LADDER.map((s, i) => `${i + 1}. ${s.use}`).join('\n')}
Several separate lookups or items to compare are a standard task (step 3 or more), not a short question.
Also say what kind of job it is, and how many independent parts it has (parts that can be done at the same time by different workers, without needing each other's results). Most requests have 1 part. Use 2-4 when the request clearly lists separate items, or when it needs a lot of reading or research that splits cleanly by source or topic (a playlist or several videos, many files or pages, several topics to look up before writing).
  job: research (look things up on the web), reading (read pages, files or videos), code, writing, or chat (small talk or a short answer)
Reply with JSON only, nothing else: {"step": 1-7, "job": "research|reading|code|writing|chat", "parts": 1-4, "why": "at most 12 words"}`;

// The router model's answer, or null when it is not usable.
export function parseRoute(text) {
  const match = /\{[\s\S]*\}/.exec(String(text ?? ''));
  if (!match) return null;
  try {
    const value = JSON.parse(match[0]);
    const n = Number(value.step);
    if (!Number.isInteger(n) || n < 1 || n > LADDER.length) return null;
    const job = JOBS.includes(value.job) ? value.job : null;
    const parts = Math.min(4, Math.max(1, Math.floor(Number(value.parts)) || 1));
    return { ...step(n, String(value.why ?? '').slice(0, 120), true), job, parts: job ? parts : 1 };
  } catch { return null; }
}

// What the router model is shown: only the newest request, cut short. Never the whole chat.
export const routerMessage = (text, { folder = false, attachments = 0 } = {}) =>
  `${folder ? '[The assistant is working in a folder of files.] ' : ''}${attachments ? `[${attachments} file(s) attached.] ` : ''}Request:\n${String(text).slice(0, 2000)}`;
