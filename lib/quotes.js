// Quote-checked citations and the outline, checked by code. Pure: text in, verdicts out.
//
// A quoted citation carries a few words copied from the source:  [L3 s5: "a merge keeps only matching keys"]
// Code looks each quote up in the text the job actually read. Model judges catch few bad citations; a quote
// that is not in any source is certain evidence, and costs nothing to find.

// "Mức độ   Hài-lòng!" -> "muc do hai long": no accents, no case, no punctuation, single spaces.
export const normalize = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// [L3 s5: "quote"] or [L3 s5 · "quote"] -> {source: "L3", cite: "L3 s5", quote}. A quote is 3 to 300 characters.
const QUOTED = /\[([A-Za-z][A-Za-z0-9]*)([^\]"\n]{0,40}?)\s*[:·]\s*"([^"\n]{3,300})"\s*\]/g;
export function extractQuotes(text) {
  const out = [];
  for (const m of String(text ?? '').replace(/```[\s\S]*?```/g, '').matchAll(QUOTED)) out.push({ source: m[1], cite: `${m[1]}${m[2]}`.trim(), quote: m[3] });
  return out;
}

// Is the quote in the corpus (already normalized)? Exact after normalizing; else, for 4 words or more, at least
// 70% of its three-word runs appear (OCR misreads a letter here and there; a made-up quote shares almost none).
export function quoteFound(quote, corpus) {
  const q = normalize(quote);
  if (!q) return false;
  if (corpus.includes(q)) return true;
  const words = q.split(' ');
  if (words.length < 4) return false;
  let hits = 0;
  for (let i = 0; i + 3 <= words.length; i++) if (corpus.includes(words.slice(i, i + 3).join(' '))) hits++;
  return hits / (words.length - 2) >= 0.7;
}

export const MIN_QUOTES_PER_LESSON = 2;
export const MAX_UNFOUND_SHARE = 0.1;

// One module's quotes against the sources. corpus: normalized text of every source the job read ('' = none).
// Returns {ok, blocked, quotes, unfound: [{cite, quote}], lessons, gap?}.
export function checkModuleQuotes(text, corpus) {
  const quotes = extractQuotes(text);
  const lessons = Math.max(1, (String(text).match(/^## Lesson /gm) ?? []).length);
  if (quotes.length < MIN_QUOTES_PER_LESSON * lessons) {
    return { ok: false, blocked: false, quotes: quotes.length, unfound: [], lessons, gap: `${quotes.length} quoted citations for ${lessons} lesson${lessons === 1 ? '' : 's'}; at least ${MIN_QUOTES_PER_LESSON * lessons} are needed` };
  }
  if (!corpus) return { ok: false, blocked: true, quotes: quotes.length, unfound: [], lessons, gap: 'no source text was read in this job, so the quotes cannot be checked' };
  const unfound = quotes.filter((q) => !quoteFound(q.quote, corpus));
  const ok = unfound.length <= Math.floor(quotes.length * MAX_UNFOUND_SHARE);
  return { ok, blocked: false, quotes: quotes.length, unfound, lessons, gap: ok ? '' : `${unfound.length} of ${quotes.length} quotes are not in any source the job read` };
}

// ---------------------------------------------------------------- the outline

export const UNITS_HEAD = /^##+ Units\s*$/m;

// The course map's "## Units" table -> [{unit, module, note}]. One row per source unit: which module covers it
// ("M03"), or "-" and a note saying why none does (merged, not readable, not part of the course).
export function parseUnits(mapText) {
  const text = String(mapText ?? '');
  const at = text.search(UNITS_HEAD);
  if (at < 0) return null;
  const rest = text.slice(at).split('\n').slice(1);
  const rows = [];
  for (const line of rest) {
    if (/^##/.test(line)) break;
    if (!line.trim().startsWith('|')) { if (rows.length && line.trim()) break; continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) continue; // the |---| line
    if (/^unit$/i.test(cells[0])) continue; // the header
    rows.push({ unit: cells[0] ?? '', module: (cells[1] ?? '').replace(/\[\[|\]\]/g, ''), note: cells.slice(2).join(' ').trim() });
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
