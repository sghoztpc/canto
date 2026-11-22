// The agent's tools. Every path is confined to the folders the user allowed: the chat's
// connected folder first, where relative paths and commands start, then any others.
// "workspace" below is one folder or a list of them.
// prepareCall() validates a call and says whether it needs approval, and runs before
// the user is asked. execute() does the work.
//
// Confinement covers file tools only. run_command runs a real shell with the user's
// permissions, which is why every command needs approval. It is not a sandbox.

import { spawn } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { killTree } from './providers.js';
import { IMAGE_EXTENSIONS } from './images.js';

export class ToolError extends Error {}

const MAX_RESULT_CHARS = 20_000;
const MAX_READ_LINES = 2000;
const MAX_LIST_ENTRIES = 500;
const MAX_SEARCH_MATCHES = 100;
const MAX_SEARCH_FILES = 5000;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;
const DEFAULT_COMMAND_SECONDS = 120;
const MAX_COMMAND_SECONDS = 600;
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next']);

// Reading these sends secrets to the model provider. Changing .git can run code through
// hooks. Both always ask, even with "allow edits" on.
// With a whole user folder allowed, this also covers app files that hold tokens (Claude
// Code's settings, Canto's own connectors), browser passwords and cookies, and key stores.
export const SENSITIVE = /(^|[\\/])(\.env[^\\/]*|.*\.(pem|key|pfx|p12|kdbx|keystore)|id_(rsa|ed25519|ecdsa|dsa)|\.npmrc|\.netrc|\.pypirc|\.git-credentials|credentials[^\\/]*|secrets?\.[^\\/]*|\.claude\.json[^\\/]*|connectors\.json|Login Data[^\\/]*|Cookies[^\\/]*|Web Data|Local State|hosts\.yml)$|(^|[\\/])\.(git|ssh|aws|gnupg|azure|kube|docker)([\\/]|$)/i;
export const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;

export const TOOL_NAMES = ['list_dir', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_command', 'job', 'read_images'];

export const TOOL_DOCS = `- list_dir {"path": "."}: list a folder.
- read_file {"path": "a.txt", "offset": 1, "limit": 2000}: read lines; offset and limit are optional. Lines come back prefixed with their number and a tab, and that prefix is not part of the file.
- search_files {"query": "text", "path": "."}: case-insensitive plain-text search; path is optional.
- write_file {"path": "a.txt", "content": "..."}: create or overwrite a file. Asks the user.
- edit_file {"path": "a.txt", "old": "exact text", "new": "replacement"}: replace text that occurs exactly once. Asks the user.
- run_command {"command": "...", "timeout_seconds": 120}: run a shell command in the folder; timeout_seconds is optional, up to ${MAX_COMMAND_SECONDS}. No input can be typed into it. Asks the user. For a script longer than about 20 lines, write it to a file with write_file first, then run the file.
- read_images {"path": "slides.pptx"}: read the text in an image, a scanned PDF or a PowerPoint file (.png .jpg .pdf .pptx ...) with OCR, one section per slide or page. A section marked "described by a vision model" is a description, not exact text. Needs no approval. Use it when read_file cannot read a file or a source is unreadable.
- job {"action": "start", "title": "...", "items": ["..."]}: a checklist for this chat that Canto keeps between turns. Other actions: {"action": "add", "items": [...]}, {"action": "done", "item": "text or number"}, {"action": "note", "text": "..."}, {"action": "output", "path": "Marketing", "standard": "course"} (declares a folder, relative to the connected folder, that the job writes its result into; it is reviewed against that standard), {"action": "show"}. It needs no approval. For a job with more than about 5 files or sources, start a job checklist first, do a few items per turn, and tick each one when it is saved. After reading a file, write its key points with job note before moving on; old results are shortened after 8 steps.`;

export const shellName = () => (process.platform === 'win32' ? 'Windows PowerShell 5.1' : 'POSIX sh');

// ---------------------------------------------------------------- paths

export async function validateWorkspace(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new ToolError('Enter the full path of a folder.');
  const resolved = path.resolve(input);
  if (path.parse(resolved).root === resolved) throw new ToolError('Choose a project folder, not a whole drive.');
  let info;
  try { info = await stat(resolved); } catch { throw new ToolError('That folder does not exist.'); }
  if (!info.isDirectory()) throw new ToolError('That path is not a folder.');
  return realpath(resolved);
}

const foldersOf = (workspace) => (Array.isArray(workspace) ? workspace : [workspace]).filter(Boolean);

// Follows symlinks on the part of the path that exists, so a link cannot lead outside.
// A relative path starts at the first folder; a full path may be in any of them. Paths in
// the first folder are shown relative to it, and others in full.
export async function resolveInside(workspace, requested = '.') {
  if (typeof requested !== 'string' || !requested) throw new ToolError('A path is required.');
  const folders = foldersOf(workspace);
  if (!folders.length) throw new ToolError('No folder is allowed.');
  const roots = [];
  for (const folder of folders) roots.push(await realpath(folder).catch(() => null));
  if (!roots[0]) throw new ToolError(`The folder ${folders[0]} is no longer there.`);
  const target = path.resolve(roots[0], requested);

  let existing = target;
  const missing = [];
  for (;;) {
    try {
      existing = await realpath(existing);
      break;
    } catch (err) {
      if (err.code !== 'ENOENT') throw new ToolError(`Cannot access ${requested}: ${err.code}`);
      // A dangling symlink has no real path, but it still points somewhere.
      const link = await lstat(existing).catch(() => null);
      if (link?.isSymbolicLink()) throw new ToolError(`Path is outside the allowed folders: ${requested}`);
      missing.unshift(path.basename(existing));
      const parent = path.dirname(existing);
      if (parent === existing) throw new ToolError(`Path is outside the allowed folders: ${requested}`);
      existing = parent;
    }
  }

  const real = path.join(existing, ...missing);
  for (const [index, root] of roots.entries()) {
    if (!root) continue;
    const relative = path.relative(root, real);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    if (process.platform === 'win32' && relative.includes(':')) throw new ToolError(`Invalid path: ${requested}`);
    return { real, root, relative: index === 0 ? (relative || '.') : real };
  }
  throw new ToolError(`Path is outside the allowed folders: ${requested}`);
}

function requireString(args, key) {
  if (typeof args[key] !== 'string') {
    // An empty call is almost always JSON that could not be read (often a long script full of quotes
    // and backslashes), so say so: "must be a string" alone got the same broken call sent again.
    if (!args || !Object.keys(args).length) throw new ToolError(`The call arrived with no arguments: its JSON could not be read. Send it again with "${key}" as a JSON string. For a long script, write it to a file with write_file first, then run the file.`);
    throw new ToolError(`"${key}" must be a string.`);
  }
  return args[key];
}

// ---------------------------------------------------------------- prepare

// Returns {kind: 'read'|'edit'|'command', summary, approval, alwaysAsk}.
export async function prepareCall(workspace, name, args) {
  if (!foldersOf(workspace).length) throw new ToolError('No folder is connected. Ask the user to connect one with /workspace.');
  if (!TOOL_NAMES.includes(name)) throw new ToolError(`Unknown tool: ${name}`);

  if (name === 'run_command') {
    const command = requireString(args, 'command');
    if (!command.trim()) throw new ToolError('The command is empty.');
    return { kind: 'command', summary: `Run ${command.split('\n')[0].slice(0, 80)}`, approval: true, alwaysAsk: true };
  }

  const { relative, real } = await resolveInside(workspace, name === 'search_files' || name === 'list_dir' ? (args.path ?? '.') : args.path);
  const sensitive = SENSITIVE.test(relative) || SENSITIVE.test(real);

  if (name === 'list_dir') return { kind: 'read', summary: `List ${relative}`, approval: false };
  if (name === 'search_files') {
    if (!requireString(args, 'query')) throw new ToolError('The search text is empty.');
    return { kind: 'read', summary: `Search for "${args.query.slice(0, 50)}"`, approval: false };
  }
  if (name === 'read_images') {
    if (!IMAGE_EXTENSIONS.includes(path.extname(real).toLowerCase())) throw new ToolError(`read_images reads ${IMAGE_EXTENSIONS.join(', ')} files, not ${path.extname(real) || relative}. Use read_file for text.`);
    const info = await stat(real).catch(() => null);
    if (!info?.isFile()) throw new ToolError(`File not found: ${relative}`);
    return { kind: 'read', summary: `Read images in ${relative}`, approval: sensitive, alwaysAsk: sensitive };
  }
  if (name === 'read_file') return { kind: 'read', summary: `Read ${relative}`, approval: sensitive, alwaysAsk: sensitive };

  if (name === 'write_file') {
    requireString(args, 'content');
    const exists = await stat(real).then((s) => { if (s.isDirectory()) throw new ToolError(`${relative} is a folder.`); return true; }, (err) => { if (err instanceof ToolError) throw err; return false; });
    return { kind: 'edit', summary: `${exists ? 'Overwrite' : 'Create'} ${relative}`, approval: true, alwaysAsk: sensitive };
  }

  // edit_file: reject a doomed edit before asking the user to approve it.
  const old = requireString(args, 'old');
  requireString(args, 'new');
  if (!old) throw new ToolError('"old" must not be empty.');
  const content = await readText(real, relative);
  const count = content.split(old).length - 1;
  if (count === 0) throw new ToolError(`The text to replace was not found in ${relative}. Read the file and copy it exactly.`);
  if (count > 1) throw new ToolError(`The text to replace occurs ${count} times in ${relative}. Include more surrounding text so it is unique.`);
  return { kind: 'edit', summary: `Edit ${relative}`, approval: true, alwaysAsk: sensitive };
}

async function readText(real, relative) {
  let buffer;
  try { buffer = await readFile(real); } catch (err) {
    throw new ToolError(err.code === 'ENOENT' ? `File not found: ${relative}` : err.code === 'EISDIR' ? `${relative} is a folder.` : `Cannot read ${relative}: ${err.code}`);
  }
  if (buffer.subarray(0, 8000).includes(0)) throw new ToolError(`${relative} looks like a binary file.`);
  return buffer.toString('utf8');
}

// ---------------------------------------------------------------- change tracking

const MAX_SNAPSHOT_BYTES = 200_000;

// A file's text as it is now, for the Changes view: null if it does not exist, and
// skipped (with no text) when it is too big or not text, so huge files are not stored.
export async function snapshot(workspace, requested) {
  const { real, relative } = await resolveInside(workspace, requested);
  const info = await stat(real).catch(() => null);
  if (!info) return { path: relative, text: null };
  if (!info.isFile()) return { path: relative, text: null, skipped: 'not a file' };
  if (info.size > MAX_SNAPSHOT_BYTES) return { path: relative, text: null, skipped: 'too large to show' };
  const buffer = await readFile(real).catch(() => null);
  if (!buffer || buffer.subarray(0, 8000).includes(0)) return { path: relative, text: null, skipped: 'not a text file' };
  return { path: relative, text: buffer.toString('utf8') };
}

// ---------------------------------------------------------------- execute

const handlers = {
  // Runs in server.js (it needs the install and data folders); see readImages in lib/images.js.
  async read_images() { throw new ToolError('read_images runs in the Canto server.'); },

  async list_dir(workspace, args) {
    const { real, relative } = await resolveInside(workspace, args.path ?? '.');
    let entries;
    try { entries = await readdir(real, { withFileTypes: true }); } catch (err) {
      throw new ToolError(err.code === 'ENOENT' ? `Folder not found: ${relative}` : `Cannot list ${relative}: ${err.code}`);
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const lines = entries.slice(0, MAX_LIST_ENTRIES).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    if (entries.length > MAX_LIST_ENTRIES) lines.push(`[Showing ${MAX_LIST_ENTRIES} of ${entries.length} entries.]`);
    return lines.join('\n') || '(empty folder)';
  },

  async read_file(workspace, args) {
    const { real, relative } = await resolveInside(workspace, args.path);
    const lines = (await readText(real, relative)).split(/\r?\n/);
    const offset = Math.max(1, Number.isInteger(args.offset) ? args.offset : 1);
    const limit = Math.min(MAX_READ_LINES, Math.max(1, Number.isInteger(args.limit) ? args.limit : MAX_READ_LINES));
    if (offset > lines.length) return `[The file has ${lines.length} lines; offset ${offset} is past the end.]`;

    const out = [];
    let size = 0;
    let n = offset;
    for (; n <= lines.length && n < offset + limit; n++) {
      const line = `${n}\t${lines[n - 1]}`;
      if (size + line.length > MAX_RESULT_CHARS && out.length) break;
      out.push(line.length > MAX_RESULT_CHARS ? `${line.slice(0, MAX_RESULT_CHARS)} [line cut here]` : line);
      size += line.length + 1;
    }
    if (n <= lines.length) out.push(`[Showing lines ${offset}-${n - 1} of ${lines.length}. Continue with offset ${n}.]`);
    return out.join('\n');
  },

  async search_files(workspace, args) {
    const { real: start, relative, root } = await resolveInside(workspace, args.path ?? '.');
    // Results in the first folder are shown relative to it, and others in full.
    const primary = await realpath(foldersOf(workspace)[0]);
    const shown = (file) => (root === primary ? path.relative(root, file) : file);
    const needle = args.query.toLowerCase();
    const matches = [];
    let scanned = 0;
    const skipped = [];
    let capped = false;

    async function visit(file) {
      const rel = shown(file);
      if (SENSITIVE.test(path.relative(root, file)) || SENSITIVE.test(file)) { skipped.push(rel); return; }
      const info = await stat(file).catch(() => null);
      if (!info || info.size > MAX_SEARCH_FILE_BYTES) return;
      const buffer = await readFile(file).catch(() => null);
      if (!buffer || buffer.subarray(0, 8000).includes(0)) return;
      scanned++;
      const lines = buffer.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < MAX_SEARCH_MATCHES; i++) {
        if (lines[i].toLowerCase().includes(needle)) matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
      }
    }
    async function walk(dir) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (matches.length >= MAX_SEARCH_MATCHES || scanned >= MAX_SEARCH_FILES) { capped = true; return; }
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue; // Never follow a link out of the folder.
        if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(full); } else if (entry.isFile()) await visit(full);
      }
    }

    const info = await stat(start).catch(() => null);
    if (!info) throw new ToolError(`Path not found: ${relative}`);
    if (info.isDirectory()) await walk(start); else await visit(start);

    const out = matches.length ? [...matches] : [`No matches in ${scanned} files.`];
    if (capped) out.push(`[Search stopped early at ${MAX_SEARCH_MATCHES} matches or ${MAX_SEARCH_FILES} files, so there may be more.]`);
    if (skipped.length) out.push(`[Not searched because they may hold secrets: ${skipped.slice(0, 10).join(', ')}. read_file can open them with the user's approval.]`);
    return out.join('\n');
  },

  async write_file(workspace, args) {
    const { real, relative } = await resolveInside(workspace, args.path);
    await mkdir(path.dirname(real), { recursive: true });
    await writeFile(real, args.content);
    return `Wrote ${relative} (${Buffer.byteLength(args.content)} bytes).`;
  },

  async edit_file(workspace, args) {
    const { real, relative } = await resolveInside(workspace, args.path);
    // Check again: the file may have changed while the user was deciding.
    const content = await readText(real, relative);
    const parts = content.split(args.old);
    if (parts.length !== 2) throw new ToolError(`The text to replace now occurs ${parts.length - 1} times in ${relative}, so nothing was changed.`);
    await writeFile(real, parts.join(args.new));
    return `Edited ${relative}.`;
  },

  async run_command(workspace, args, signal) {
    const seconds = Math.min(MAX_COMMAND_SECONDS, Math.max(1, Number(args.timeout_seconds) || DEFAULT_COMMAND_SECONDS));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SECRET_ENV.test(key)));

    let file, argv;
    if (process.platform === 'win32') {
      // -EncodedCommand avoids every quoting problem between Node, Windows and PowerShell.
      // Without a console, PowerShell writes progress bars as "#< CLIXML" blocks into the
      // output, so they are switched off.
      const script = `$ProgressPreference='SilentlyContinue'\n$OutputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8\n${args.command}\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`;
      file = 'powershell.exe';
      argv = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    } else {
      file = '/bin/sh';
      argv = ['-c', args.command];
    }

    const child = spawn(file, argv, { cwd: await realpath(foldersOf(workspace)[0]), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    return new Promise((resolve, reject) => {
      let head = '', tail = '', total = 0, timedOut = false, settled = false, grace;
      const half = MAX_RESULT_CHARS / 2;
      const collect = (chunk) => {
        const text = chunk.toString('utf8');
        total += text.length;
        if (head.length < half) head += text; else tail = (tail + text).slice(-half);
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);

      const stop = () => {
        killTree(child);
        // A background process can hold the pipes open, so do not wait on them forever.
        grace ??= setTimeout(() => finish(null), 2000);
      };
      const timer = setTimeout(() => { timedOut = true; stop(); }, seconds * 1000);
      signal.addEventListener('abort', stop, { once: true });

      const finish = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); clearTimeout(grace);
        signal.removeEventListener('abort', stop);
        const output = total > head.length + tail.length
          ? `${head}\n[... ${total - head.length - tail.length} characters of output not shown ...]\n${tail}`
          : head + tail;
        const status = timedOut ? `Stopped after the ${seconds}s timeout.` : `Exit code ${code ?? 'unknown'}.`;
        resolve(`${status}\n${output.trim() || '(no output)'}`);
      };
      child.on('close', finish);
      child.on('error', (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(new ToolError(`Could not start the shell: ${err.message}`)); } });
    });
  },
};

export async function execute(workspace, name, args, signal) {
  try {
    return await handlers[name](workspace, args, signal);
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(`${name} failed: ${err.code ?? err.message}`);
  }
}
