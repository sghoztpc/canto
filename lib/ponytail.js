// Ponytail (https://github.com/DietrichGebert/ponytail, MIT): rules that make a coding agent
// write the least code that fully works. Its Claude Code version runs through hooks, which
// Canto doesn't have, so Canto adds its core rules to the system prompt instead, and indexes its
// skills (/ponytail-review, /ponytail-audit and the rest) like a Claude Code plugin.
// The installer keeps a git checkout in addons\ponytail, and "git pull" there updates it.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export const ponytailDir = (root) => path.join(root, 'addons', 'ponytail');

// Fitted to this user: someone learning Python on Windows, who wants things explained.
const WORKFLOW = `How Ponytail applies in Canto:
- Ponytail limits the code, not the teaching. The user is learning to code, so after the code, explain briefly and in plain English what it does, step by step.
- Prefer Python's standard library and what is already installed. Commands must work in Windows PowerShell 5.1.
- Leave out the closing "skipped / risk" lines when the reply has no code or changes.`;

export async function ponytailPrompt(root) {
  try {
    const rules = await readFile(path.join(ponytailDir(root), '.agents', 'rules', 'ponytail.md'), 'utf8');
    return `\n\nFor code, follow these rules from Ponytail:\n\n${rules.trim()}\n\n${WORKFLOW}`;
  } catch {
    return ''; // Not installed.
  }
}

// Whether the top of a folder looks like a code project. Notes and documents don't need
// coding rules, and the rules cost about 770 tokens on every message.
const CODE = /\.(py|ipynb|js|mjs|cjs|ts|tsx|jsx|cs|java|kt|go|rs|c|cpp|h|rb|php|sql|r|sh|ps1|html|css)$|^(package\.json|pyproject\.toml|requirements\.txt|Cargo\.toml|go\.mod|Makefile|\.git)$/i;
export async function looksLikeCode(folder) {
  try { return (await readdir(folder)).some((name) => CODE.test(name)); } catch { return false; }
}

// Whether a chat gets the rules: 'folder' (chats whose folder holds code), 'always' or 'off'.
export async function ponytailApplies(setting, chat) {
  if (setting === 'always') return true;
  return setting === 'folder' && !!chat.workspace && looksLikeCode(chat.workspace);
}

export const ponytailSkills = (root) => [{ name: 'Ponytail', root: ponytailDir(root) }];
