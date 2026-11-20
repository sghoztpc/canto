// Quote-checked citations and the outline, checked by code. Pure: text in, verdicts out.
//
// A quoted citation carries a few words copied from the source:  [L3 s5: "a merge keeps only matching keys"]
// Code looks each quote up in the text the job actually read. Model judges catch few bad citations; a quote
// that is not in any source is certain evidence, and costs nothing to find.

// "Mức độ   Hài-lòng!" -> "muc do hai long": no accents, no case, no punctuation, single spaces.
export const normalize = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// [L3 s5: "quote"], [L3 s5 · "quote"] or with curly quotes -> {source: "L3", cite: "L3 s5", quote}. Only quotes
// of at least MIN_QUOTE_WORDS words count: "join" or "eft" is not evidence of anything.
export const MIN_QUOTE_WORDS = 3;
const QUOTED = /\[([A-Za-z][A-Za-z0-9]*)([^\]"“”\n]{0,40}?)\s*[:·]\s*["“]([^"“”\n]{3,300})["”]\s*\]/g;
export function extractQuotes(text) {
  const out = [];
  for (const m of String(text ?? '').replace(/```[\s\S]*?```/g, '').matchAll(QUOTED)) {
    if (normalize(m[3]).split(' ').filter(Boolean).length < MIN_QUOTE_WORDS) continue;
    out.push({ source: m[1], cite: `${m[1]}${m[2]}`.trim(), quote: m[3] });
  }
  return out;
}

// Word-level edit distance (insert, delete, change a whole word).
function wordDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// How many words a quote of n words may differ by: OCR misreads a word here and there, but swapping two words
// ("left" and "right") in a 13-word quote is two changes, and that is a different claim.
export const tolerance = (n) => (n < 4 ? 0 : Math.max(1, Math.floor(n * 0.12)));

// A matcher over the text the job read: found(quote) is true when the quote appears word for word after
// normalizing, or as a run of corpus words within `tolerance` word changes, in the same order. Built once per
// review: the three-word runs of the quotes are indexed in one pass over the corpus.
export function makeMatcher(corpusText, quotes = []) {
  const corpus = normalize(corpusText);
  const padded = ` ${corpus} `;
  const words = corpus ? corpus.split(' ') : [];
  const wanted = new Set();
  for (const q of quotes) {
    const w = normalize(q.quote ?? q).split(' ');
    for (let i = 0; i + 3 <= w.length; i++) wanted.add(w.slice(i, i + 3).join(' '));
  }
  const at = new Map(); // three-word run -> word positions (only runs some quote has)
  for (let i = 0; i + 3 <= words.length; i++) {
    const key = `${words[i]} ${words[i + 1]} ${words[i + 2]}`;
    if (!wanted.has(key)) continue;
    const list = at.get(key) ?? [];
    if (list.length < 200) list.push(i);
    at.set(key, list);
  }
  return {
    empty: !corpus,
    found(quote) {
      const q = normalize(quote);
      if (!q) return false;
      if (padded.includes(` ${q} `)) return true;
      const Q = q.split(' ');
      const tol = tolerance(Q.length);
      if (!tol) return false;
      const starts = new Set();
      for (let k = 0; k + 3 <= Q.length; k++) for (const p of at.get(Q.slice(k, k + 3).join(' ')) ?? []) starts.add(p - k);
      for (const s of starts) {
        for (const len of [Q.length - 1, Q.length, Q.length + 1]) {
          for (const shift of [-1, 0, 1]) {
            const from = Math.max(0, s + shift);
            if (wordDistance(Q, words.slice(from, from + len)) <= tol) return true;
          }
        }
      }
      return false;
    },
  };
}
// One quote against an already built matcher, or against raw text (tests, one-off checks).
export const quoteFound = (quote, corpusOrMatcher) => (typeof corpusOrMatcher === 'string' ? makeMatcher(corpusOrMatcher, [quote]) : corpusOrMatcher).found(quote);

export const MIN_QUOTES_PER_LESSON = 2;
export const MAX_UNFOUND_SHARE = 0.1;

// One module's quotes against the sources. matcher: makeMatcher(text the job read, quotes), or a raw text.
// Returns {ok, blocked, quotes, unfound: [{cite, quote}], lessons, gap?}.
export function checkModuleQuotes(text, matcherOrCorpus) {
  const quotes = extractQuotes(text);
  const matcher = typeof matcherOrCorpus === 'string' ? makeMatcher(matcherOrCorpus, quotes) : matcherOrCorpus;
  const lessons = Math.max(1, (String(text).match(/^## Lesson /gm) ?? []).length);
  if (quotes.length < MIN_QUOTES_PER_LESSON * lessons) {
    return { ok: false, blocked: false, quotes: quotes.length, unfound: [], lessons, gap: `${quotes.length} quoted citations for ${lessons} lesson${lessons === 1 ? '' : 's'}; at least ${MIN_QUOTES_PER_LESSON * lessons} are needed` };
  }
  if (!matcher || matcher.empty) return { ok: false, blocked: true, quotes: quotes.length, unfound: [], lessons, gap: 'no source text was read in this job, so the quotes cannot be checked' };
  const unfound = quotes.filter((q) => !matcher.found(q.quote));
  const ok = unfound.length <= Math.floor(quotes.length * MAX_UNFOUND_SHARE);
  return { ok, blocked: false, quotes: quotes.length, unfound, lessons, gap: ok ? '' : `${unfound.length} of ${quotes.length} quotes are not in any source the job read` };
}

// ---------------------------------------------------------------- the outline

// "## Units", "## Units (map)", "### Units table"...
export const UNITS_HEAD = /^##+ Units\b.*$/m;

// The course map's "## Units" table -> [{unit, module, note}]. One row per source unit: which module covers it
// ("M03"), or "-" and a note saying why none does (merged, not readable, not part of the course).
export function parseUnits(mapText) {
  const text = String(mapText ?? '');
  const at = text.search(UNITS_HEAD);
  if (at < 0) return null;
  const rest = text.slice(at).split('\n').slice(1);
  // The first table row is the header, whatever it says. The module column is the one whose header says
  // "module" (else the second); the unit column is the first other one that is not a "#" counter; the rest is the note.
  const rows = [];
  let header = null;
  let cols = null;
  for (const line of rest) {
    if (/^##/.test(line)) break;
    if (!line.trim().startsWith('|')) { if ((rows.length || header) && line.trim()) break; continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) continue; // the |---| line
    if (!header) {
      header = cells;
      let mod = cells.findIndex((c) => /module/i.test(c));
      if (mod < 0) mod = Math.min(1, cells.length - 1);
      const unit = cells.findIndex((c, i) => i !== mod && !/^(#|no\.?|stt)$/i.test(c));
      cols = { mod, unit: unit < 0 ? 0 : unit };
      continue;
    }
    const note = cells.filter((_, i) => i !== cols.mod && i !== cols.unit && !/^(#|no\.?|stt)$/i.test(header[i] ?? '')).join(' ').trim();
    rows.push({ unit: cells[cols.unit] ?? '', module: (cells[cols.mod] ?? '').replace(/\[\[|\]\]/g, ''), note });
  }
  return rows;
}

// The units table against the module files. mods: file names "M03 - Title.md". Returns {ok, gap?}.
export function checkUnits(mapText, mods) {
  const rows = parseUnits(mapText);
  if (!rows) return { ok: false, gap: 'The course map has no "## Units" table (one row per source unit: the unit, its module, a note).' };
  if (!rows.length) return { ok: false, gap: 'The "## Units" table has no rows.' };
  const have = new Set(mods.map((f) => /^M\d\d/.exec(f)?.[0]).filter(Boolean));
  const problems = [];
  const covered = new Set();
  for (const r of rows) {
    const ids = [...r.module.matchAll(/M\d\d/g)].map((m) => m[0]);
    if (!ids.length) { if (!r.note) problems.push(`${r.unit} has no module and no reason`); continue; }
    for (const id of ids) { if (have.has(id)) covered.add(id); else problems.push(`${r.unit} -> ${id}, which does not exist`); }
  }
  const orphan = [...have].filter((id) => id !== 'M00' && !covered.has(id));
  if (orphan.length) problems.push(`no unit maps to ${orphan.join(', ')}`);
  return problems.length ? { ok: false, gap: `The Units table does not match the modules: ${problems.slice(0, 6).join('; ')}${problems.length > 6 ? `; and ${problems.length - 6} more` : ''}.` } : { ok: true };
}

// Outline first: a module file may be written only after the course map has a Units table with rows.
// file: the path being written, relative to its course folder's parent or absolute; mapText: the map, or null.
export const OUTLINE_REFUSAL = 'Outline first: before writing any module, write "00 - Course Map.md" with a "## Units" table (| Unit | Module | Note |): one row for every unit in the sources (each lecture, deck or chapter) and the module that will cover it, or "-" and why none does. Then write the modules.';
export function needsOutline(fileName, mapText) {
  if (!/^M\d\d - .+\.md$/i.test(String(fileName))) return false;
  const rows = parseUnits(mapText);
  return !rows || !rows.length;
}
