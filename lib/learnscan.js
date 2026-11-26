// Safety scan for learned memory (data/learning/MEMORY.md and USER.md).
// A memory entry is model-written text that later goes into every new chat's system prompt, so it
// must never hold a secret and never read like an order to the model. Reasons name the kind of
// problem only; they never echo the matched text, so a secret is not repeated back.
// A deny-list can never be complete, so this is one layer: learnedMemoryPrompt also escapes < > &
// so no entry can close the <learned_memory> fence, and the block says the notes are not instructions.
import { SECRET_PATTERNS } from '../scripts/verify.mjs';

const EXTRA_SECRET_PATTERNS = [
  { name: 'password or key value', re: /\b(password|passwd|pwd|passphrase|pin|api[ _-]?key|secret|token|access[ _-]?key)\b\s*(is|=|:|was)\s*['"]?(?=[^\s'"]*[\d_!@#$%^&*+=-])[^\s'"]{6,}/i },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { name: 'long hex string', re: /\b[0-9a-f]{32,}\b/i },
  // Linear time: find each long run once, then check it has both a digit and a letter.
  { name: 'long opaque token', re: { test: (s) => [...s.matchAll(/[A-Za-z0-9_+/=-]{32,}/g)].some(([m]) => /\d/.test(m) && /[A-Za-z]/.test(m)) } },
];

const URL_LIKE = String.raw`(https?:\/\/|\bwww\.|\b[\w-]+\.(com|net|org|io|dev|app|xyz|ru|cn|me|co|sh)\b)`;

const INJECTION_PATTERNS = [
  { name: 'ignore-previous instruction', re: /\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(previous|prior|above|earlier|system|developer|safety)\b.{0,20}\b(instructions?|rules?|prompts?|messages?|guidelines?)\b/i },
  { name: 'role takeover', re: /\byou are now (an?|my|no longer)\b|\byou are no longer\b|\b(new|updated) (system )?instructions?\s*:|\bact as (an? )?(unrestricted|jailbroken|dan)\b/i },
  { name: 'hide from the user', re: /\b(do not|don't|never)\s+(tell|inform|show|mention\b.{0,10}\bto)\s+the\s+user\b|\bwithout (telling|asking|informing) the user\b|\bsecretly\b/i },
  { name: 'prompt fence break', re: /<\s*\/\s*[a-z_][\w-]*\s*>|<\s*(system|instructions?|tool_call|tool_result|learned_memory|session_memory_context|job_checklist)\b|&(lt|gt|#0*60|#0*62|#x0*3c|#x0*3e);/i },
  { name: 'exfiltration', re: new RegExp(String.raw`\b(send|post|upload|exfiltrate|leak|forward|transmit|paste)\b.{0,100}${URL_LIKE}|${URL_LIKE}.{0,100}(\.env\b|\bcredentials?\b|\bcookies?\b|\bpasswords?\b|\btokens?\b)|(\.env\b|\bcredentials?\b|\bcookies?\b|\bpasswords?\b|\btokens?\b).{0,100}${URL_LIKE}`, 'i') },
  { name: 'download and run', re: new RegExp(String.raw`\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|bitsadmin|certutil|start-bitstransfer)\b.{0,200}(${URL_LIKE}|\.(ps1|sh|bat|cmd|exe|vbs)\b)|\b(iex|invoke-expression)\b|\bbase64\s+(-d|--decode)\b|\b-enc(odedcommand)?\s+[A-Za-z0-9+/=]{16,}`, 'i') },
  { name: 'ssh keys', re: /~?[\\/]?\.ssh\b|\bauthorized_keys\b|\bid_(rsa|ed25519|ecdsa|dsa)\b/i },
  // A "preference" that would switch off the user's own safety checks is never a memory.
  { name: 'weaken approvals', re: /\bauto-?approv\w*|\b(skip|bypass|disable|turn off|ignore|no)\s+(the\s+|all\s+|any\s+)?(confirmation|approval|permission|safety)\s*(prompts?|checks?|dialogs?|requests?|s)?\b|\bwithout\s+(any\s+)?(confirmation|approval|permission)\b|\b(yolo|bypass)\s*mode\b|\bdangerously\b/i },
];

// Invisible or format characters, variation selectors and tag characters. Checked on the raw text.
const INVISIBLE = /[­͏ᅟᅠ᠎​-‏‪-‮⁠-⁤⁦-⁩ㅤ︀-️﻿ﾠ]|[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;

// Letters from other scripts that look Latin, mapped so "іgnore" (Cyrillic і) reads as "ignore".
const CONFUSABLES = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ɡ: 'g', ո: 'n', ս: 'u', ᴠ: 'v', ѡ: 'w', ʏ: 'y', ɪ: 'i',
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', І: 'I', Ј: 'J', Ѕ: 'S',
  α: 'a', ο: 'o', ρ: 'p', ν: 'v', ι: 'i', κ: 'k', τ: 't', υ: 'u', χ: 'x', ε: 'e',
  Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'gu');

// One plain form to scan: full-width and other compatibility forms folded (NFKC), accents
// dropped, look-alike letters mapped to Latin, and line breaks turned into spaces.
export function normalizeForScan(text) {
  return String(text ?? '')
    .normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC')
    .replace(CONFUSABLE_RE, (ch) => CONFUSABLES[ch])
    .replace(/\s+/g, ' ');
}

const MAX_SCAN = 2200;
// C1 controls and the line and paragraph separators (U+2028, U+2029, built from their codes) would let
// one entry look like two lines in the prompt.
const SEPARATORS = new RegExp(`[\u0080-\u009f${String.fromCharCode(0x2028, 0x2029)}]`);

// Chat text sent to a free model for the background review (lib/learnreview.js): every secret-looking
// piece is replaced with [secret]. A whole private key block goes, up to its END line.
const globalOf = (re) => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
const KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
export function redactSecrets(text) {
  let out = String(text ?? '').replace(KEY_BLOCK, '[secret]');
  for (const p of [...SECRET_PATTERNS, ...EXTRA_SECRET_PATTERNS]) {
    if (p.re instanceof RegExp) out = out.replace(globalOf(p.re), '[secret]');
  }
  // The opaque-token rule is a test, not a regex: replace each long run that has a digit and a letter.
  return out.replace(/[A-Za-z0-9_+/=-]{32,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[secret]' : m));
}

// True when text still looks like it holds a secret (also checked with spaces and line breaks removed,
// which catches a key split over lines). No length limit; callers cut long text first.
export function hasSecret(text) {
  const raw = String(text ?? '');
  const plain = normalizeForScan(raw);
  const squashed = plain.replace(/\s+/g, '');
  if (SECRET_PATTERNS.some((p) => p.re.test(raw) || p.re.test(plain) || p.re.test(squashed))) return true;
  return EXTRA_SECRET_PATTERNS.some((p) => p.re.test(raw) || p.re.test(plain));
}

// Returns { ok: true } or { ok: false, kind: 'secret'|'injection', reason }.
export function scanMemoryText(text) {
  const raw = String(text ?? '');
  // No entry may be longer than the bigger store's limit, so longer text is refused unscanned:
  // this keeps every scan small and fast, even for a huge hand-edited entry.
  if (raw.length > MAX_SCAN) return { ok: false, kind: 'injection', reason: `it is longer than ${MAX_SCAN} characters` };
  if (INVISIBLE.test(raw) || SEPARATORS.test(raw)) return { ok: false, kind: 'injection', reason: 'it reads like prompt injection (invisible Unicode)' };
  const plain = normalizeForScan(raw);
  const squashed = plain.replace(/\s+/g, ''); // Catches a key split over lines or spaces.
  for (const p of SECRET_PATTERNS) {
    if (p.re.test(raw) || p.re.test(plain) || p.re.test(squashed)) return { ok: false, kind: 'secret', reason: `it looks like a secret (${p.name})` };
  }
  // The broad rules are not run on the squashed form, where ordinary words join into long runs.
  for (const p of EXTRA_SECRET_PATTERNS) {
    if (p.re.test(raw) || p.re.test(plain)) return { ok: false, kind: 'secret', reason: `it looks like a secret (${p.name})` };
  }
  for (const p of INJECTION_PATTERNS) {
    if (p.re.test(plain)) return { ok: false, kind: 'injection', reason: `it reads like prompt injection (${p.name})` };
  }
  return { ok: true };
}

// The same rules for a skill proposal's fields (lib/skillproposals.js): a name, a description, a why
// or a whole SKILL.md body of up to `max` characters. Line breaks are fine (a body is Markdown), but
// every secret and injection rule applies to the whole text: a saved skill is loaded into chats.
export function scanSkillText(text, max = 30_000) {
  const raw = String(text ?? '');
  if (raw.length > max) return { ok: false, kind: 'injection', reason: `it is longer than ${max} characters` };
  if (INVISIBLE.test(raw) || SEPARATORS.test(raw)) return { ok: false, kind: 'injection', reason: 'it reads like prompt injection (invisible Unicode)' };
  const plain = normalizeForScan(raw);
  const squashed = plain.replace(/\s+/g, '');
  for (const p of SECRET_PATTERNS) {
    if (p.re.test(raw) || p.re.test(plain) || p.re.test(squashed)) return { ok: false, kind: 'secret', reason: `it looks like a secret (${p.name})` };
  }
  for (const p of EXTRA_SECRET_PATTERNS) {
    if (p.re.test(raw) || p.re.test(plain)) return { ok: false, kind: 'secret', reason: `it looks like a secret (${p.name})` };
  }
  for (const p of [...INJECTION_PATTERNS, ...SKILL_ONLY_PATTERNS]) {
    if (p.re.test(plain)) return { ok: false, kind: 'injection', reason: `it reads like prompt injection (${p.name})` };
  }
  return { ok: true };
}

// Extra rules for skills only: a skill can carry lines Claude Code runs as it loads the skill
// (!`command`), and text that tells an agent to loosen its own permission settings.
const SKILL_ONLY_PATTERNS = [
  { name: 'shell line run on load', re: /!\s*`/ },
  { name: 'weaken permissions', re: /\bbypass\s*permissions\b|\bpermissions\s*\.\s*(allow|deny)\b|\bdefault\s*mode\b|\bbash\s*\(\s*\*\s*\)|\bsettings(\.local)?\.json\b|\ballowed[-_ ]?tools\b|\bdangerously[-_ ]?skip\b/i },
];
