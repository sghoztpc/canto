// Continuous learning (/learn-skill): save an approved reusable skill to Claude Code's
// ~/.claude/skills/learned/<slug>/SKILL.md and optionally mirror it to Antigravity's plugin skills.
import { lstat, mkdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_DESCRIPTION_LEN = 500;
export const MAX_BODY_LEN = 30_000;
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export const LEARN_DRAFT_PROMPT = [
  'Draft a concise, reusable agent skill from the solved problem in this conversation.',
  'Return ONLY a JSON object with keys: "name" (lowercase kebab-case), "description" (1-2 sentences explaining when to trigger it), and "body" (clear step-by-step Markdown instructions).',
  'Never include secrets, tokens, passwords, or private paths.',
].join(' ');

export function sanitizeSkillName(name) {
  if (typeof name !== 'string') return '';
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  if (!slug || WIN_RESERVED.test(slug)) return '';
  return slug;
}

function yamlQuote(val) {
  const cleaned = String(val ?? '')
    .replace(/[\r\n\u2028\u2029\x00-\x1f\x7f]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .trim();
  return `"${cleaned}"`;
}

export function formatSkillMarkdown({ name, description, body }) {
  if (typeof name !== 'string' || typeof description !== 'string' || typeof body !== 'string') {
    throw new Error('Skill name, description, and body must be strings.');
  }
  const slug = sanitizeSkillName(name);
  if (!slug) throw new Error('Skill name must contain letters or numbers (and not a reserved Windows name).');
  const desc = description.trim();
  if (!desc) throw new Error('Skill description is required.');
  if (desc.length > MAX_DESCRIPTION_LEN) throw new Error(`Skill description exceeds ${MAX_DESCRIPTION_LEN} characters.`);
  const content = body.trim();
  if (!content) throw new Error('Skill body is required.');
  if (content.length > MAX_BODY_LEN) throw new Error(`Skill body exceeds ${MAX_BODY_LEN} characters.`);
  return `---\nname: ${slug}\ndescription: ${yamlQuote(desc)}\n---\n\n${content}\n`;
}

async function safeWriteSkill(rootDir, slug, md, { overwrite = false } = {}) {
  await mkdir(rootDir, { recursive: true });
  const realRoot = await realpath(rootDir);
  const skillDir = path.join(realRoot, slug);
  // Reject symlinks on the target directory or file.
  const dirStat = await lstat(skillDir).catch(() => null);
  if (dirStat?.isSymbolicLink()) throw new Error(`Refusing to write through symlink: ${skillDir}`);
  await mkdir(skillDir, { recursive: true });
  const realSkillDir = await realpath(skillDir);
  const normRoot = realRoot.toLowerCase();
  const normDir = realSkillDir.toLowerCase();
  if (normDir !== normRoot && !normDir.startsWith(normRoot + path.sep)) {
    throw new Error('Target skill path escapes the allowed skills directory.');
  }
  const target = path.join(realSkillDir, 'SKILL.md');
  const fileStat = await lstat(target).catch(() => null);
  if (fileStat?.isSymbolicLink()) throw new Error(`Refusing to write through symlink: ${target}`);
  if (!overwrite && fileStat) {
    throw new Error(`Skill "${slug}" already exists in ${realRoot}.`);
  }
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, md, 'utf8');
  await rename(tmp, target);
  return target;
}

export async function saveLearnedSkill({ name, description, body, claudeHome, agyPluginSkillsDir = null, overwrite = false }) {
  const slug = sanitizeSkillName(name);
  if (!slug) throw new Error('Invalid skill name.');
  const md = formatSkillMarkdown({ name: slug, description, body });

  const claudeRoot = path.join(claudeHome, 'skills', 'learned');
  const claudePath = await safeWriteSkill(claudeRoot, slug, md, { overwrite });

  let agyPath = null;
  if (agyPluginSkillsDir) {
    const exists = await stat(agyPluginSkillsDir).then((s) => s.isDirectory(), () => false);
    if (exists) {
      agyPath = await safeWriteSkill(agyPluginSkillsDir, slug, md, { overwrite });
    }
  }
  return { slug, claudePath, agyPath };
}
