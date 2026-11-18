// Crews: for team mode, an ordered list of free models for each kind of job. When a request splits
// into independent parts, pickCrew chooses the workers, at most one per provider so that one
// provider's rate limit cannot stop the whole team. It never calls a model.
// Each entry is "PROVIDER:MODEL", as in the team lists (lib/team.js). Claude and Gemini are never
// in a crew: Claude is the lead, and Gemini is weak with tools.

export const CREW_JOBS = ['research', 'reading', 'code', 'writing'];
export const MAX_WORKERS = 4;

export const DEFAULT_CREWS = {
  // Research and reading want fast models with good tool use.
  research: ['api-groq:openai/gpt-oss-120b', 'api-kilo:kilo-auto/free', 'omniroute:auto', 'api-deepseek:deepseek-flash', 'api-llm7:gpt-oss:20b', 'api-ovh:gpt-oss-120b'],
  reading: ['api-groq:openai/gpt-oss-120b', 'api-kilo:kilo-auto/free', 'omniroute:auto', 'api-deepseek:deepseek-flash', 'api-llm7:gpt-oss:20b', 'api-ovh:gpt-oss-120b'],
  code: ['api-deepseek:deepseek-flash', 'api-kilo:kilo-auto/free', 'omniroute:auto', 'api-groq:openai/gpt-oss-120b'],
  writing: ['api-deepseek:deepseek-flash', 'omniroute:auto', 'api-kilo:kilo-auto/free', 'api-groq:openai/gpt-oss-120b'],
};

// "api-kilo:kilo-auto/free" -> "api-kilo". The provider is the id before the first colon.
export const providerOf = (entry) => {
  const text = String(entry ?? '');
  const at = text.indexOf(':');
  return at > 0 ? text.slice(0, at) : '';
};
const modelOf = (entry) => String(entry ?? '').slice(providerOf(entry).length + 1);

const NEVER = new Set(['claude', 'gemini', 'auto']);
export const validCrewEntry = (e) => typeof e === 'string' && e.length <= 200 && /^[a-z][a-z0-9-]*:[^\s]+$/.test(e) && !NEVER.has(providerOf(e));

// Crews as saved: only the four jobs, each a list of valid, different entries (an unknown id, Claude
// or Gemini is dropped; at most 8 a job). A job that is missing or not a list gets its default.
// known(provider) may also say which providers exist, so one that was removed is dropped too.
export function cleanCrews(crews, known = null) {
  const out = {};
  for (const job of CREW_JOBS) {
    const list = Array.isArray(crews?.[job]) ? crews[job] : DEFAULT_CREWS[job];
    out[job] = [...new Set(list.filter((e) => validCrewEntry(e) && (!known || known(providerOf(e)))))].slice(0, 12);
  }
  return out;
}

export const validCrews = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// The workers for a job: up to min(parts, max) entries of crews[job], in order, skipping any that
// is resting and taking at most one per provider. resting(provider, model) is truthy for a model
// that must not be used now. Returns [{entry, provider, model}].
export function pickCrew({ job, parts = 1, crews = {}, resting = () => null, max = MAX_WORKERS } = {}) {
  const list = Array.isArray(crews?.[job]) ? crews[job] : [];
  const want = Math.max(0, Math.min(Math.floor(Number(parts)) || 0, max));
  const picked = [];
  const used = new Set();
  for (const entry of list) {
    if (picked.length >= want) break;
    if (!validCrewEntry(entry)) continue;
    const provider = providerOf(entry);
    if (used.has(provider) || resting(provider, modelOf(entry))) continue;
    used.add(provider);
    picked.push({ entry, provider, model: modelOf(entry) });
  }
  return picked;
}

// Where a part goes when its worker fails: the next model of the job's crew that is not resting,
// not busy with another part, and not one this part already tried. Returns the entry or null.
export function nextWorker({ job, crews = {}, resting = () => null, busy = new Set(), tried = [] } = {}) {
  for (const entry of crews?.[job] ?? []) {
    if (!validCrewEntry(entry) || busy.has(entry) || tried.includes(entry)) continue;
    if (resting(providerOf(entry), modelOf(entry))) continue;
    return { entry, provider: providerOf(entry), model: modelOf(entry) };
  }
  return null;
}
