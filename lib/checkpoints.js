// Pre-turn file checkpoint extraction and safe rollback (/undo).
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SENSITIVE, ToolError } from './tools.js';

const samePath = (a, b) => {
  if (!a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
};

/**
 * Walks every unresolved path component from `root` to `rawTarget` with `lstat`
 * so a symlink pointing inside an allowed root is detected before `realpath` follows it.
 */
async function hasSymlinkComponent(root, rawTarget) {
  const rel = path.relative(root, rawTarget);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return true;
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = root;
  for (const seg of parts) {
    cur = path.join(cur, seg);
    const st = await lstat(cur).catch(() => null);
    if (st?.isSymbolicLink()) return true;
  }
  return false;
}

/**
 * Extracts the earliest pre-turn snapshot for each file modified in an assistant message.
 * Keeps the FIRST `change.before` per path so multiple edits to one file roll back cleanly.
 */
export function extractTurnCheckpoint(message) {
  if (!message || message.role !== 'assistant' || !Array.isArray(message.parts)) return [];
  const seen = new Map();
  for (const part of message.parts) {
    if (part?.t !== 'tool' || !part.change) continue;
    const filePath = part.change.path;
    if (typeof filePath !== 'string' || !filePath) continue;
    const root = typeof part.change.root === 'string' && part.change.root ? part.change.root : null;
    const key = `${root ? (process.platform === 'win32' ? root.toLowerCase() : root) : ''}|${process.platform === 'win32' ? filePath.toLowerCase() : filePath}`;
    if (seen.has(key)) continue;
    if (part.change.skipped) {
      seen.set(key, null);
      continue;
    }
    seen.set(key, {
      path: filePath,
      ...(root ? { root } : {}),
      before: typeof part.change.before === 'string' ? part.change.before : null,
    });
  }
  return [...seen.values()].filter(Boolean);
}

/**
 * Finds the assistant message to undo: either a specific messageId or the latest non-undone edit turn.
 */
export function findUndoTarget(messages, messageId = null) {
  if (!Array.isArray(messages)) return null;
  if (messageId) {
    const msg = messages.find((m) => m.id === messageId && m.role === 'assistant');
    if (!msg || msg.undone) return null;
    const files = extractTurnCheckpoint(msg);
    return files.length ? { message: msg, files } : null;
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role !== 'assistant' || msg.undone) continue;
    const files = extractTurnCheckpoint(msg);
    if (files.length) return { message: msg, files };
  }
  return null;
}

/**
 * Restores a checkpoint safely inside allowed workspace roots.
 * Validates all paths upfront, verifies recorded workspace roots, blocks symlinks/sensitive files,
 * and re-validates immediately before each write/delete to prevent TOCTOU swaps.
 */
export async function restoreCheckpoint(roots, files, { resolveInside, sensitivePattern = SENSITIVE }) {
  if (!Array.isArray(files) || !files.length) return { restored: [], deleted: [], skipped: [] };
  const canonicalRoots = [];
  for (const r of roots) {
    const cr = await realpath(r).catch(() => null);
    if (cr) canonicalRoots.push(cr);
  }
  if (!canonicalRoots.length) throw new ToolError('No folder is allowed.');

  const resolveForEntry = async (entry) => {
    let entryRoots = canonicalRoots;
    if (entry.root) {
      const entryCanonical = await realpath(entry.root).catch(() => null);
      if (!entryCanonical || !canonicalRoots.some((r) => samePath(r, entryCanonical))) {
        throw new ToolError(`Cannot undo ${entry.path}: it was edited in another folder (${entry.root}) that is not connected.`);
      }
      entryRoots = [entryCanonical];
    }
    const rawTarget = path.resolve(entryRoots[0], entry.path);
    const info = await resolveInside(entryRoots, entry.path);
    return { info, rawTarget, entryRoots };
  };

  // Pre-flight validation before touching disk.
  const plan = [];
  for (const entry of files) {
    const { info, rawTarget, entryRoots } = await resolveForEntry(entry);
    plan.push({ entry, info, rawTarget, entryRoots });
  }

  const restored = [];
  const deleted = [];
  const skipped = [];

  for (const { entry } of plan) {
    // Re-validate immediately before mutating disk (mitigates TOCTOU).
    const { info, rawTarget } = await resolveForEntry(entry);
    if (await hasSymlinkComponent(info.root, rawTarget)) {
      skipped.push({ path: info.relative, reason: 'Refused to overwrite or delete through a symbolic link.' });
      continue;
    }
    if (sensitivePattern && (sensitivePattern.test(info.relative) || sensitivePattern.test(info.real))) {
      skipped.push({ path: info.relative, reason: 'Refused to modify a sensitive file automatically.' });
      continue;
    }
    if (entry.before === null) {
      await unlink(info.real).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      });
      deleted.push(info.relative);
    } else {
      await mkdir(path.dirname(info.real), { recursive: true });
      if (await hasSymlinkComponent(info.root, rawTarget)) {
        skipped.push({ path: info.relative, reason: 'Refused to overwrite through a symbolic link.' });
        continue;
      }
      const temp = `${info.real}.canto-undo-${randomUUID().slice(0, 8)}.tmp`;
      try {
        await writeFile(temp, entry.before, 'utf8');
        await rename(temp, info.real);
      } catch (err) {
        await unlink(temp).catch(() => {});
        throw err;
      }
      restored.push(info.relative);
    }
  }

  return { restored, deleted, skipped };
}
