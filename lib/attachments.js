// Files and photos attached to a message. The type comes from the file's name and is
// confirmed against its bytes, so a renamed file cannot pose as an image.

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class AttachmentError extends Error {}

const MB = 1024 * 1024;
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const TEXT_TYPES = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.jsonl', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.ipynb', '.r', '.sql', '.html', '.css', '.xml', '.yml', '.yaml', '.toml', '.ini', '.log', '.java', '.c', '.h', '.cpp', '.cs', '.go', '.rs', '.rb', '.php', '.sh', '.ps1', '.bat', '.tex']);
export const MAX_IMAGE_BYTES = 10 * MB;
export const MAX_PDF_BYTES = 20 * MB;
export const MAX_TEXT_BYTES = 1 * MB;
export const MAX_UPLOAD_BYTES = MAX_PDF_BYTES;

const ID = /^[0-9a-f-]{36}$/;
const startsWith = (buffer, ...bytes) => bytes.every((b, i) => buffer[i] === b);

function imageMatches(mime, buffer) {
  if (mime === 'image/png') return startsWith(buffer, 0x89, 0x50, 0x4e, 0x47);
  if (mime === 'image/jpeg') return startsWith(buffer, 0xff, 0xd8, 0xff);
  if (mime === 'image/gif') return buffer.subarray(0, 3).toString('latin1') === 'GIF';
  if (mime === 'image/webp') return buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP';
  return false;
}

// Returns {kind: 'image'|'pdf'|'text', mime}, or throws with a message for the user.
export function classify(name, buffer) {
  const ext = path.extname(name).toLowerCase();
  if (!buffer.length) throw new AttachmentError(`${name} is empty.`);
  if (IMAGE_TYPES[ext]) {
    if (buffer.length > MAX_IMAGE_BYTES) throw new AttachmentError(`${name} is over the 10 MB limit for images.`);
    if (!imageMatches(IMAGE_TYPES[ext], buffer)) throw new AttachmentError(`${name} is not a valid image.`);
    return { kind: 'image', mime: IMAGE_TYPES[ext] };
  }
  if (ext === '.pdf') {
    if (buffer.length > MAX_PDF_BYTES) throw new AttachmentError(`${name} is over the 20 MB limit for PDFs.`);
    if (buffer.subarray(0, 4).toString('latin1') !== '%PDF') throw new AttachmentError(`${name} is not a valid PDF.`);
    return { kind: 'pdf', mime: 'application/pdf' };
  }
  if (TEXT_TYPES.has(ext)) {
    if (buffer.length > MAX_TEXT_BYTES) throw new AttachmentError(`${name} is over the 1 MB limit for text files.`);
    if (buffer.subarray(0, 8000).includes(0)) throw new AttachmentError(`${name} looks like a binary file.`);
    return { kind: 'text', mime: 'text/plain' };
  }
  throw new AttachmentError(`${name}: this file type is not supported. Use an image, a PDF, or a text or code file.`);
}

export function createAttachmentStore(folder) {
  const dataPath = (id) => path.join(folder, `${id}.bin`);
  const metaPath = (id) => path.join(folder, `${id}.json`);

  return {
    async save(rawName, buffer) {
      const name = path.basename(String(rawName)).replace(/[\u0000-\u001f"<>]/g, '').slice(0, 120) || 'file';
      const { kind, mime } = classify(name, buffer);
      const id = randomUUID();
      await mkdir(folder, { recursive: true });
      await writeFile(dataPath(id), buffer);
      const meta = { id, name, kind, mime, size: buffer.length };
      await writeFile(metaPath(id), JSON.stringify(meta));
      return meta;
    },
    async meta(id) {
      if (!ID.test(String(id))) return null;
      return readFile(metaPath(id), 'utf8').then(JSON.parse).catch(() => null);
    },
    async read(id) {
      if (!ID.test(String(id))) return null;
      return readFile(dataPath(id)).catch(() => null);
    },
    async remove(id) {
      if (!ID.test(String(id))) return;
      await rm(dataPath(id), { force: true });
      await rm(metaPath(id), { force: true });
    },
    // Loads every file a chat refers to, for one model call.
    async hydrate(messages) {
      const files = new Map();
      for (const message of messages) {
        for (const part of message.parts) {
          if (part.t !== 'file' || files.has(part.id)) continue;
          const buffer = await this.read(part.id);
          if (buffer) files.set(part.id, part.kind === 'text' ? { text: buffer.toString('utf8') } : { base64: buffer.toString('base64') });
        }
      }
      return files;
    },
  };
}
