// Long tool results get cut before the model sees them (trimPage, trimOldResult, shortenResult).
// Without a copy, the model lost the rest and had to run the tool again. Now the whole result is
// saved to a file in the chat's data folder, and every cut tells the model where it is, so it can
// read_file or search_files just the part it needs (an idea from DeepSeek Harness's spill policy).
// The folder is jobs/<chat id>/spill, so deleting the chat (removeJob) deletes it too.

import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const SPILL_MIN = 2_000; // Anything longer may be cut (OLD_RESULT_LIMIT), so it gets a copy.
export const SPILL_MAX = 5_000_000; // A bigger result is saved up to here.
export const SPILL_KEEP = 200; // Files kept per chat; the oldest go first.
const SPILL_FRESH_MS = 10_000; // Never prune a file this new: a parallel call may have just written it.

const CHAT_ID = /^[0-9a-f-]{36}$/;
const PART_ID = /^[A-Za-z0-9_-]{1,80}$/;

export const spillDirOf = (jobsDir, chatId) => (typeof chatId === 'string' && CHAT_ID.test(chatId) ? path.join(jobsDir, chatId, 'spill') : null);

// Saves part.result when it is long and sets part.spill to the file's full path. Never throws:
// a failed save only means the model gets the old "run the tool again" note.
export async function spillResult(dir, part) {
  const text = typeof part?.result === 'string' ? part.result : '';
  if (!dir || part.noSpill || text.length <= SPILL_MIN || !PART_ID.test(String(part.id ?? ''))) return null;
  const file = path.join(dir, `${part.id}.txt`);
  try {
    await mkdir(dir, { recursive: true });
    const body = text.length > SPILL_MAX ? `${text.slice(0, SPILL_MAX)}\n[Canto: saved only the first ${SPILL_MAX} of ${text.length} characters.]` : text;
    await writeFile(file, body, 'utf8');
    part.spill = file;
    await pruneSpill(dir);
    return file;
  } catch (err) {
    console.error('Could not save the full tool result:', err.message);
    return null;
  }
}

// Keeps the newest SPILL_KEEP files in the folder.
export async function pruneSpill(dir, keep = SPILL_KEEP) {
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.txt'));
  if (names.length <= keep) return 0;
  const files = await Promise.all(names.map(async (n) => ({ n, t: (await stat(path.join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
  const now = Date.now();
  const old = files.sort((a, b) => b.t - a.t).slice(keep).filter((f) => now - f.t > SPILL_FRESH_MS);
  await Promise.all(old.map((f) => rm(path.join(dir, f.n), { force: true })));
  return old.length;
}

// The line added to a cut result. JSON quotes the path, so a backslash or space in it stays exact.
export const spillNote = (file) => `[Canto: the full output is saved at ${JSON.stringify(file)}. Read the part you need with read_file (offset and limit) or search_files, instead of running the tool again. If that file is gone, run the tool again.]`;

// Deletes the saved copies of tool parts in removed messages (rewind, revert), so text the user took
// out of the chat cannot be read back. Only files inside dir are touched.
export async function removeSpills(dir, messages) {
  if (!dir) return 0;
  let n = 0;
  for (const m of messages ?? []) {
    for (const p of m?.parts ?? []) {
      if (p?.t !== 'tool' || typeof p.spill !== 'string') continue;
      const rel = path.relative(dir, p.spill);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) continue;
      await rm(p.spill, { force: true }).catch(() => {});
      n++;
    }
  }
  return n;
}

// A fork has its own spill folder, so the parent's paths are dropped from its copy.
export function dropSpills(messages) {
  for (const m of messages ?? []) for (const p of m?.parts ?? []) if (p?.t === 'tool') delete p.spill;
  return messages;
}

// True when a read call opens a saved copy, so its result is not saved a second time.
export function readsSpill(dir, args) {
  const p = args?.path ?? args?.file_path;
  if (!dir || typeof p !== 'string' || !path.isAbsolute(p)) return false;
  const rel = path.relative(dir, path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
