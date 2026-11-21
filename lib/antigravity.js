// Antigravity: the user's Google account signed in inside OmniRoute (its "antigravity" connection), as a provider of
// its own (id "antigravity"), for the Gemini models. OmniRoute lists them as antigravity/<model>; Canto's model ids are
// the bare names ("gemini-3.8-flash-high"). The effort variants (-low, -medium, -high) are separate models, so there
// is no effort mapping here: the list names the one to use. The call itself is OmniRoute's chat call (lib/omniroute.js).
//
// Only Gemini chat models are listed. The connection also offers Claude and GPT-OSS models, and image models; those
// are left out on purpose (the user asked for Gemini, and Claude has its own provider and its own limit rules).
import { listing, chatStream, isBroken, OmniRouteError } from './omniroute.js';

const PREFIX = 'antigravity/';
const NOT_CHAT = /(^|[/-])(image|imagen|veo|tts|whisper|embed)/i;

// OmniRoute's model ids -> the Gemini chat models of the Antigravity connection, bare and sorted.
export function pickGemini(ids) {
  return (ids ?? [])
    .filter((id) => typeof id === 'string' && id.startsWith(PREFIX))
    .map((id) => id.slice(PREFIX.length))
    // Google's own models only (the Claude and GPT-OSS models of the connection go away at the end of the month, and are
    // not wanted), and not one that OmniRoute lists as disabled ("gemini-4-carbon-disabled").
    .filter((m) => /^gemini-/.test(m) && !NOT_CHAT.test(m) && !/-disabled$/.test(m))
    .sort();
}

export const antigravityWire = (model) => `${PREFIX}${model}`;

// The Gemini models that are not hidden. OmniRoute lists every model of the connection, including ones this account
// cannot use (they answer "not in the live catalog" or 404); a model that failed that way is hidden for a day.
export const visibleGemini = (ids, now = Date.now()) => pickGemini(ids).filter((m) => !isBroken(antigravityWire(m), now));

// Gemini sometimes answers a safe coding or security request with a notice that it was blocked by its filters, as if that
// were the reply. That is not an answer: it becomes an error, so the review chain or the writer list moves on to the next
// model (a Gemini Flash "high" refused every security-review prompt in the 2026-11-22 test). Chunks are held back only
// until the start of the reply shows what it is.
const BLOCKED = /^s*This request was blocked by Gemini'?s filters/i;
export async function* refuseBlocked(source) {
  let held = '';
  let decided = false;
  for await (const chunk of source) {
    if (decided || typeof chunk !== 'string') { yield chunk; continue; }
    held += chunk;
    if (held.length < 60) continue; // not enough yet to tell
    if (BLOCKED.test(held)) throw new OmniRouteError('Gemini blocked the request with its safety filters, so there is no answer. Another model should take it.');
    decided = true;
    yield held;
  }
  if (!decided && held) {
    if (BLOCKED.test(held)) throw new OmniRouteError('Gemini blocked the request with its safety filters, so there is no answer. Another model should take it.');
    yield held;
  }
}

export const antigravity = {
  id: 'antigravity',
  name: 'Antigravity (Gemini)',

  async available() {
    const listed = await listing();
    if (!listed.ids) return listed;
    const models = visibleGemini(listed.ids);
    if (!models.length) return { available: false, reason: 'OmniRoute lists no Antigravity Gemini models. Connect Antigravity in the OmniRoute dashboard (Providers).', models: [] };
    // The newest flash at high effort is a good all-round default.
    const defaultModel = models.find((m) => /flash-high$/.test(m)) ?? models[0];
    return { available: true, models, defaultModel };
  },

  async *stream({ system, messages, model, signal, onUsage }) {
    // hide: true. A model this account cannot use is hidden for a day after it fails that way; a rate limit or "cooling down" is not.
    yield* refuseBlocked(chatStream({ system, messages, model: antigravityWire(model), signal, name: 'Antigravity', hide: true, onUsage }));
  },
};
