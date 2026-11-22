// CLAUDE.md and modular rules/*.md memory files, found and read the way Claude Code does:
// - user:    ~/.claude/CLAUDE.md and ~/.claude/rules/*.md, for every chat
// - project: CLAUDE.md, .claude/CLAUDE.md, and .claude/rules/*.md in the chat's folder and every folder above it
// - local:   CLAUDE.local.md in those same folders (personal, usually not committed)
// Files further up come first, so the ones nearest the chat's folder are read last and win.
// "@path" in a file pulls in another file, relative to the file that names it, up to 5 deep.
// Files are read fresh for every turn, so an edit applies to the next message.
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { SENSITIVE } from './tools.js';

export const FILE_LIMIT = 25_000; // Characters kept from any one file.
export const TOTAL_LIMIT = 60_000; // Characters across all of them.
const MAX_DEPTH = 5;
const MAX_READ_BYTES = 512 * 1024;
const MAX_PATTERNS = 32;
const MAX_PATTERN_LEN = 256;

async function isFile(file) {
  try { return (await stat(file)).isFile(); } catch { return false; }
}

async function listRuleMarkdownFiles(rulesDir, depth = 0) {
  if (depth >= MAX_DEPTH) return [];
  let entries;
  try {
    entries = await readdir(rulesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(rulesDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await listRuleMarkdownFiles(full, depth + 1);
      files.push(...nested);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Parses optional YAML frontmatter on a rules/*.md file (e.g. `paths:` or `globs:`).
// Returns `{ paths: string[], body: string }`.
export function parseRuleFrontmatter(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return { paths: [], body: raw };
  const yaml = match[1];
  const body = match[2];
  const paths = [];
  let inList = false;
  for (const line of yaml.split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && inList) {
      const val = item[1].trim().replace(/^(["'])(.*)\1$/, '$2').trim();
      if (val) paths.push(val);
      continue;
    }
    const keyMatch = /^(paths|globs):\s*(.*)$/i.exec(line.trim());
    if (keyMatch) {
      const inline = keyMatch[2].trim();
      if (!inline) {
        inList = true;
      } else if (inline.startsWith('[') && inline.endsWith(']')) {
        inList = false;
        for (const part of inline.slice(1, -1).split(',')) {
          const val = part.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
          if (val) paths.push(val);
        }
      } else {
        inList = false;
        const val = inline.replace(/^(["'])(.*)\1$/, '$2').trim();
        if (val) paths.push(val);
      }
    } else if (/^[A-Za-z][\w-]*:/.test(line.trim())) {
      inList = false;
    }
  }
  return { paths, body };
}

// The candidate files for a folder, in reading order. Only files that exist are returned.
export async function findMemoryFiles({ home, folder }) {
  const found = [];
  const add = async (file, scope, kind = 'memory') => {
    if (found.some((f) => same(f.path, file))) return;
    if (await isFile(file)) found.push({ path: path.resolve(file), scope, ...(kind === 'rule' ? { rule: true } : {}) });
  };
  const addRulesDir = async (dir, scope) => {
    for (const file of await listRuleMarkdownFiles(dir)) {
      await add(file, scope, 'rule');
    }
  };
  if (home) {
    await add(path.join(home, '.claude', 'CLAUDE.md'), 'user');
    await addRulesDir(path.join(home, '.claude', 'rules'), 'user');
  }
  if (folder) {
    const chain = [];
    for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
      chain.unshift(dir);
      if (path.dirname(dir) === dir) break;
    }
    for (const dir of chain) {
      await add(path.join(dir, 'CLAUDE.md'), 'project');
      await add(path.join(dir, '.claude', 'CLAUDE.md'), 'project');
      await addRulesDir(path.join(dir, '.claude', 'rules'), 'project');
      await add(path.join(dir, 'CLAUDE.local.md'), 'local');
    }
  }
  return found;
}

// "@path" outside code. Emails (a@b.c) don't count, since the @ must start a word.
export function findImports(text) {
  const withoutCode = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const imports = [];
  for (const match of withoutCode.matchAll(/(?:^|[\s(])@((?:~[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/]|[\\/])?[\w.\-\\/~]+)/g)) {
    const target = match[1].replace(/[.,;:)]+$/, '');
    if (target && !imports.includes(target)) imports.push(target);
  }
  return imports;
}

function resolveImport(target, fromFile, home) {
  if (/^~[\\/]/.test(target)) return path.join(home ?? '', target.slice(2));
  return path.resolve(path.dirname(fromFile), target);
}

const normRel = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');

// O(N*M) iterative glob matcher supporting `*`, `**`, and `?` with zero regex backtracking (ReDoS-proof).
function globMatch(pattern, text) {
  const p = process.platform === 'win32' ? pattern.toLowerCase() : pattern;
  const s = process.platform === 'win32' ? text.toLowerCase() : text;
  const m = p.length;
  const n = s.length;
  // prev[j] = whether p[0..i-1] matches s[0..j-1]
  let prev = new Uint8Array(n + 1);
  prev[0] = 1;
  let i = 0;
  while (i < m) {
    const next = new Uint8Array(n + 1);
    if (p[i] === '*' && p[i + 1] === '*') {
      const skipSlash = p[i + 2] === '/';
      i += skipSlash ? 3 : 2;
      if (skipSlash) {
        // `**/` matches zero or more path segments (empty or ending with `/`).
        let seen = 0;
        for (let j = 0; j <= n; j++) {
          if (prev[j]) seen = 1;
          if (prev[j] || (seen && j > 0 && s[j - 1] === '/')) next[j] = 1;
        }
      } else {
        // `**` matches any characters including `/`.
        let seen = 0;
        for (let j = 0; j <= n; j++) {
          if (prev[j]) seen = 1;
          next[j] = seen;
        }
      }
    } else if (p[i] === '*') {
      i += 1;
      // `*` matches zero or more non-`/` characters.
      let active = 0;
      for (let j = 0; j <= n; j++) {
        if (j > 0 && s[j - 1] === '/') active = 0;
        if (prev[j]) active = 1;
        next[j] = active;
      }
    } else if (p[i] === '?') {
      i += 1;
      for (let j = 1; j <= n; j++) {
        if (prev[j - 1] && s[j - 1] !== '/') next[j] = 1;
      }
    } else {
      const ch = p[i++];
      for (let j = 1; j <= n; j++) {
        if (prev[j - 1] && s[j - 1] === ch) next[j] = 1;
      }
    }
    prev = next;
  }
  return prev[n] === 1;
}

// Returns true if a rule with `patterns` applies to any path in `candidates`.
export function matchesRulePaths(patterns, candidates) {
  if (!Array.isArray(patterns) || !patterns.length) return true;
  if (!candidates) return true;
  const list = [...candidates].map(normRel).filter(Boolean);
  if (!list.length) return false;
  for (const rawPat of patterns.slice(0, MAX_PATTERNS)) {
    const pat = normRel(String(rawPat ?? '').trim());
    if (!pat || pat.length > MAX_PATTERN_LEN) continue;
    const hasSlash = pat.includes('/');
    for (const cand of list) {
      if (globMatch(pat, cand)) return true;
      if (!hasSlash && globMatch(pat, path.posix.basename(cand))) return true;
    }
  }
  return false;
}

// Reads the files and the files they import. Returns them in order, each with its text, and
// stops adding text once the total limit is reached.
export async function loadMemory({ home, folder, activePaths = null }) {
  const files = await findMemoryFiles({ home, folder });
  const loaded = [];
  let total = 0;
  const seen = new Set();

  const projectRoot = folder ? await realpath(folder).catch(() => path.resolve(folder)) : null;

  async function read(entry, depth, importedBy) {
    const key = path.resolve(entry.path).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    let text;
    try {
      const st = await stat(entry.path);
      if (!st.isFile() || st.size > MAX_READ_BYTES) return;
      text = await readFile(entry.path, 'utf8');
    } catch { return; }
    text = text.replace(/^\uFEFF/, '');
    const size = text.length;
    let paths = [];
    if (entry.rule) {
      const parsed = parseRuleFrontmatter(text);
      paths = parsed.paths;
      text = parsed.body;
      if (activePaths !== null && paths.length && !matchesRulePaths(paths, activePaths)) {
        loaded.push({
          path: entry.path,
          scope: entry.scope,
          importedBy,
          size,
          truncated: false,
          text: '',
          rule: true,
          paths,
          skippedByPath: true,
        });
        return;
      }
    }
    let truncated = false;
    if (text.length > FILE_LIMIT) { text = text.slice(0, FILE_LIMIT); truncated = true; }
    if (total + text.length > TOTAL_LIMIT) { text = text.slice(0, Math.max(0, TOTAL_LIMIT - total)); truncated = true; }
    total += text.length;
    loaded.push({
      path: entry.path,
      scope: entry.scope,
      importedBy,
      size,
      truncated,
      text,
      ...(entry.rule ? { rule: true } : {}),
      ...(paths.length ? { paths } : {}),
    });
    if (depth >= MAX_DEPTH) return;
    for (const target of findImports(text)) {
      if (entry.scope === 'project' && (/^~[\\/]/.test(target) || path.isAbsolute(target))) continue;
      const file = resolveImport(target, entry.path, home);
      const real = await realpath(file).catch(() => null);
      if (!real || SENSITIVE.test(real)) continue;
      if (entry.scope === 'project' && projectRoot) {
        const rel = path.relative(projectRoot, real);
        if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
      }
      if (await isFile(real)) await read({ path: real, scope: entry.scope }, depth + 1, entry.path);
    }
  }

  for (const file of files) await read(file, 0, null);
  return loaded;
}

const SCOPE_NAMES = {
  user: "the user's own instructions for every folder",
  project: 'project instructions',
  local: "the user's private project instructions",
};

// The part of the system prompt that carries the files.
export function memoryPrompt(loaded) {
  const withText = loaded.filter((f) => f.text.trim());
  if (!withText.length) return '';
  const blocks = withText.map((f) => {
    const scopeNote = f.importedBy
      ? `imported by ${f.importedBy}`
      : `${SCOPE_NAMES[f.scope]}${f.paths?.length ? `, applies to: ${f.paths.join(', ')}` : ''}`;
    return `Contents of ${f.path} (${scopeNote}):\n\n${f.text.trim()}${f.truncated ? '\n\n[The rest of this file was cut off because it is too long.]' : ''}`;
  });
  return `\n\nThe user keeps instructions in CLAUDE.md and rules/*.md files, as in Claude Code. Follow them: they override your default behaviour, but not the safety rules above or what the user says in this chat. Later files are closer to the folder you are working in and win where they disagree.

${blocks.join('\n\n---\n\n')}`;
}

// The list the app shows, without the text.
export const memorySummary = (loaded) => loaded.map(({ text, ...rest }) => rest);
