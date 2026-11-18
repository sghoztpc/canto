// Artifacts: standalone pages and documents a model creates. Content is only ever handed
// to the page as data, and shown in a locked-down frame. It is never served from this
// app's own address, so a model's HTML can never run with the app's access.

import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_CONTENT_CHARS = 1_000_000;
const KINDS = new Set(['html', 'markdown']);
const ID = /^[0-9a-f-]{36}$/;

// A model writes these values, so they are checked before being kept.
export function parseArtifact(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { return { error: 'not valid JSON' }; }
  const title = String(value?.title ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100);
  if (!title) return { error: 'it has no title' };
  if (!KINDS.has(value?.kind)) return { error: 'its kind must be html or markdown' };
  if (typeof value?.content !== 'string' || !value.content.trim()) return { error: 'it has no content' };
  if (value.content.length > MAX_CONTENT_CHARS) return { error: 'it is over the 1 MB limit' };
  return { title, kind: value.kind, content: value.content };
}

export async function createArtifactStore(folder) {
  const file = (id) => path.join(folder, `${id}.json`);
  const metas = new Map();
  await mkdir(folder, { recursive: true });
  for (const name of await readdir(folder)) {
    if (!name.endsWith('.json')) continue;
    const saved = await readFile(path.join(folder, name), 'utf8').then(JSON.parse).catch(() => null);
    if (saved && ID.test(saved.id)) {
      const { content, ...meta } = saved;
      metas.set(saved.id, meta);
    }
  }
  return {
    list: () => [...metas.values()].sort((a, b) => b.created - a.created),
    async save({ title, kind, content }, chatId) {
      const meta = { id: randomUUID(), title, kind, chatId, created: Date.now(), size: content.length };
      await writeFile(file(meta.id), JSON.stringify({ ...meta, content }));
      metas.set(meta.id, meta);
      return meta;
    },
    async read(id) {
      if (!metas.has(id)) return null;
      return readFile(file(id), 'utf8').then(JSON.parse).catch(() => null);
    },
    async remove(id) {
      if (!metas.delete(id)) return false;
      await rm(file(id), { force: true });
      return true;
    },
  };
}
