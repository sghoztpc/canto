// Skills and slash commands installed for Claude Code, offered as Canto slash commands.
// They stay where Claude Code keeps them: Canto keeps only an index, and reads a skill from
// disk when it is used, so an updated skill is picked up without importing again.

import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const MAX_BODY = 120_000;
const MAX_FILE = 400_000;
const MAX_FILE_TEXT = 60_000;
const LISTED_FILES = 80;
const TEXT_FILE = /\.(md|mdx|txt|json|jsonc|ya?ml|toml|csv|tsv|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|sh|ps1|bat|sql|r|rb|go|rs|java|kt|c|h|cpp|cs|ini|cfg|env\.example)$/i;

export const OWN_SKILLS = 'Your skills';
export const OWN_COMMANDS = 'Your commands';
export const APP_SKILLS = 'Claude app';
export const LEARNED_SKILLS = 'Learned skills';
const LEARNED_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

// ---------------------------------------------------------------- reading one skill

// The YAML header of a skill: simple "key: value" lines, quoted values and folded blocks.
export function parseSkill(text) {
  const match = text.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { name: null, description: '', body: text.trim() };
  const fields = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!line) continue;
    let value = line[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || !lines[i + 1].trim())) block.push(lines[++i].trim());
      value = block.join(value.startsWith('|') ? '\n' : ' ').trim();
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1).replace(/\\"/g, '"');
    }
    fields[line[1].toLowerCase()] = value;
  }
  // disable-model-invocation: true (Claude Code's field) marks a skill the user starts by name only.
  const byNameOnly = String(fields['disable-model-invocation'] ?? '').toLowerCase() === 'true';
  return { name: fields.name || null, description: fields.description || '', ...(byNameOnly ? { byNameOnly } : {}), body: text.slice(match[0].length).trim() };
}

// A Canto command name: lowercase letters, numbers and hyphens, up to 30 characters.
export function slug(value, max = 30) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
}

// ---------------------------------------------------------------- finding them

async function list(dir) {
  try { return await readdir(dir, { withFileTypes: true }); } catch { return []; }
}

const isFile = (p) => stat(p).then((s) => s.isFile(), () => false);

async function skillsUnder(root, depth) {
  const found = [];
  const walk = async (dir, left) => {
    for (const entry of await list(dir)) {
      if (!entry.isDirectory() || /^(node_modules|\.git|venv|\.venv|__pycache__)$/.test(entry.name)) continue;
      const sub = path.join(dir, entry.name);
      if (await isFile(path.join(sub, 'SKILL.md'))) found.push(path.join(sub, 'SKILL.md'));
      else if (left > 0) await walk(sub, left - 1);
    }
  };
  await walk(root, depth);
  return found;
}

async function commandsIn(dir) {
  return (await list(dir)).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => path.join(dir, e.name));
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

// Plugins that Claude Code has turned on, and the ones the Claude app syncs for this account.
async function pluginRoots(home) {
  const roots = [];
  const plugins = path.join(home, '.claude', 'plugins');
  const installed = await readJson(path.join(plugins, 'installed_plugins.json'));
  const enabled = (await readJson(path.join(home, '.claude', 'settings.json')))?.enabledPlugins ?? {};
  for (const [id, value] of Object.entries(installed?.plugins ?? installed ?? {})) {
    if (enabled[id] === false) continue;
    const entry = Array.isArray(value) ? value[0] : value;
    if (entry?.installPath) roots.push(entry.installPath);
  }
  for (const account of await list(path.join(plugins, 'synced'))) {
    if (!account.isDirectory()) continue;
    for (const plugin of await list(path.join(plugins, 'synced', account.name))) {
      if (plugin.isDirectory() && !plugin.name.startsWith('.')) roots.push(path.join(plugins, 'synced', account.name, plugin.name));
    }
  }
  // The same plugin can be synced more than once. Keep the newest copy of each.
  const newest = new Map();
  for (const root of roots) {
    const manifest = path.join(root, '.claude-plugin', 'plugin.json');
    const meta = await readJson(manifest);
    if (!meta?.name) continue;
    const time = (await stat(manifest)).mtimeMs;
    const seen = newest.get(meta.name);
    if (!seen || time > seen.time) newest.set(meta.name, { root, time, name: meta.name });
  }
  return [...newest.values()];
}

// Every skill and command, in the order that decides who gets a plain command name.
// extra: more plugin folders, [{ name, root }], laid out like Claude Code plugins.
export async function findClaudeSkills({ home, localAppData, extra = [] }) {
  const items = [];
  const add = async (file, group, kind, more = {}) => {
    const parsed = parseSkill(await readFile(file, 'utf8').catch(() => ''));
    const fallback = kind === 'command' ? path.basename(file, '.md') : path.basename(path.dirname(file));
    items.push({ name: parsed.name || fallback, description: parsed.description.slice(0, 200), group, kind, file, byNameOnly: !!parsed.byNameOnly, ...more });
  };

  for (const dir of [path.join(home, '.claude', 'skills'), path.join(home, '.agents', 'skills')]) {
    for (const entry of await list(dir)) {
      const file = path.join(dir, entry.name, 'SKILL.md');
      if (entry.isDirectory() && entry.name !== 'synced' && await isFile(file)) await add(file, OWN_SKILLS, 'skill');
    }
  }
  for (const file of await commandsIn(path.join(home, '.claude', 'commands'))) await add(file, OWN_COMMANDS, 'command');

  const data = path.join(localAppData, 'Claude-Data');
  for (const profile of await list(data)) {
    const base = path.join(data, profile.name, 'local-agent-mode-sessions', 'skills-plugin');
    for (const a of await list(base)) for (const b of await list(path.join(base, a.name))) {
      for (const file of await skillsUnder(path.join(base, a.name, b.name, 'skills'), 0)) await add(file, APP_SKILLS, 'skill');
    }
  }

  for (const plugin of [...(await pluginRoots(home)).sort((a, b) => a.name.localeCompare(b.name)), ...extra]) {
    const files = await skillsUnder(path.join(plugin.root, 'skills'), 2);
    if (await isFile(path.join(plugin.root, 'SKILL.md'))) files.unshift(path.join(plugin.root, 'SKILL.md'));
    for (const file of files) await add(file, plugin.name, 'skill');
    for (const file of await commandsIn(path.join(plugin.root, 'commands'))) await add(file, plugin.name, 'command');
  }

  // Skills Canto learned (lib/skillproposals.js, /learn-skill): one level down, in skills/learned/<slug>/.
  // learned.slug is how usage is counted (lib/curator.js). The .archive folder is never listed.
  // They come last, so a learned skill never takes a command name from a hand-written or plugin skill
  // (assignCommands gives the plain name to whoever comes first; a learned one gets a prefix).
  for (const entry of await list(path.join(home, '.claude', 'skills', 'learned'))) {
    const file = path.join(home, '.claude', 'skills', 'learned', entry.name, 'SKILL.md');
    if (entry.isDirectory() && LEARNED_SLUG.test(entry.name) && await isFile(file)) await add(file, LEARNED_SKILLS, 'skill', { learned: entry.name });
  }

  // The same skill often appears in more than one place within a group.
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.group}\n${item.kind}\n${item.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Gives each item a free command name. The first to want a name gets it plainly; later ones
// are prefixed with their group, then numbered if that is taken too.
export function assignCommands(items, taken) {
  const used = new Set(taken);
  return items.map((item) => {
    const base = slug(item.name) || 'skill';
    let command = base;
    if (used.has(command)) command = slug(`${slug(item.group, 12)}-${base}`);
    for (let n = 2; used.has(command); n++) command = `${slug(`${slug(item.group, 12)}-${base}`, 27)}-${n}`;
    used.add(command);
    return { ...item, command };
  });
}

// ---------------------------------------------------------------- using one

async function filesBeside(item) {
  if (item.kind !== 'skill') return [];
  const dir = path.dirname(item.file);
  const found = [];
  const walk = async (sub, left) => {
    for (const entry of await list(path.join(dir, sub))) {
      if (found.length >= LISTED_FILES) return;
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (left > 0 && !/^(node_modules|\.git|__pycache__)$/.test(entry.name)) await walk(rel, left - 1); }
      else if (rel !== 'SKILL.md' && TEXT_FILE.test(entry.name)) found.push(rel);
    }
  };
  await walk('', 3);
  return found;
}

export async function skillPrompt(item, input) {
  let text;
  try { text = await readFile(item.file, 'utf8'); } catch {
    throw new Error(`/${item.command} is no longer where Claude Code kept it. Import again in Settings, Plugins.`);
  }
  let body = item.kind === 'command' ? parseSkill(text).body : parseSkill(text).body;
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}\n\n[The rest of this skill was cut, as it is very long.]`;
  const typed = input.trim();
  if (item.kind === 'command') {
    const filled = body.includes('$ARGUMENTS') ? body.replaceAll('$ARGUMENTS', typed) : (typed ? `${body}\n\n${typed}` : body);
    return `The user ran the "${item.name}" command from Claude Code:\n\n${filled}`;
  }
  const files = await filesBeside(item);
  return [
    `The user started the "${item.name}" skill from Claude Code${item.group === OWN_SKILLS || item.group === APP_SKILLS || item.group === LEARNED_SKILLS ? '' : ` (part of ${item.group})`}. Follow it to help with their request. It was written for Claude Code, so some steps may mention tools, commands or apps that Canto does not have. When one is not available, say so briefly and do the closest useful thing instead.`,
    files.length ? `This skill comes with these files. When its instructions point to one, open it with the read_skill_file tool, using "skill": "${item.command}":\n${files.map((f) => `- ${f}`).join('\n')}` : null,
    `<skill name="${item.name}">\n${body}\n</skill>`,
    `The request:\n\n${typed || '(Nothing more was typed. Ask what they want to do with this skill.)'}`,
  ].filter(Boolean).join('\n\n');
}

// One file from a skill's own folder, and nothing outside it.
export async function readSkillFile(item, relative) {
  if (item.kind !== 'skill') throw new Error('Only skills have files to read.');
  if (typeof relative !== 'string' || !relative.trim()) throw new Error('Say which file to read, such as references/guide.md.');
  const dir = await realpath(path.dirname(item.file));
  let real;
  try { real = await realpath(path.resolve(dir, relative)); } catch { throw new Error(`${relative} is not in this skill.`); }
  if (!real.startsWith(dir + path.sep)) throw new Error('That path is outside this skill\'s folder.');
  const info = await stat(real);
  if (!info.isFile()) throw new Error(`${relative} is not a file.`);
  if (info.size > MAX_FILE) throw new Error(`${relative} is too large to read here.`);
  const text = await readFile(real, 'utf8');
  if (text.includes('\u0000')) throw new Error(`${relative} is not a text file.`);
  return text.length > MAX_FILE_TEXT ? `${text.slice(0, MAX_FILE_TEXT)}\n[${text.length - MAX_FILE_TEXT} characters not shown.]` : text;
}

// The skills that best match a few keywords, for the model's find_skill tool. A word found in
// the name counts most, then the description, then the group.
// isStale(slug): a learned skill the tidy-up marked stale (lib/curator.js) ranks below the rest.
export function searchSkills(items, query, limit = 8, { isStale = () => false } = {}) {
  const words = String(query ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  if (!words.length) return [];
  const scored = [];
  for (const item of items) {
    if (item.byNameOnly) continue; // The user starts these with /name; the model never picks them by itself.
    const name = `${item.command} ${item.name}`.toLowerCase();
    const description = item.description.toLowerCase();
    const group = item.group.toLowerCase();
    let score = 0;
    for (const word of words) score += (name.includes(word) ? 3 : 0) + (description.includes(word) ? 1 : 0) + (group.includes(word) ? 0.5 : 0);
    if (item.learned && score > 0 && isStale(item.learned)) score /= 4;
    if (score > 0) scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.item.command.length - b.item.command.length).slice(0, limit).map((s) => s.item);
}

// What use_skill returns: the skill's instructions, and the files that come with it.
export async function skillForModel(item) {
  let text;
  try { text = await readFile(item.file, 'utf8'); } catch { throw new Error(`The ${item.command} skill is no longer where Claude Code kept it.`); }
  let body = parseSkill(text).body;
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}\n\n[The rest of this skill was cut, as it is very long.]`;
  const files = await filesBeside(item);
  return [
    files.length ? `This skill comes with these files. When its instructions point to one, open it with read_skill_file, using "skill": "${item.command}":\n${files.map((f) => `- ${f}`).join('\n')}` : null,
    `<skill name="${item.name}">\n${body}\n</skill>`,
  ].filter(Boolean).join('\n\n');
}
