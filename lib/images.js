// Reading images (Phase 8). read_images {path} runs tools/ocr/ocr.py (PaddleOCR, EasyOCR as backup) in the
// OCR Python environment that lives only under the install (tools/ocr/venv), caches the Markdown by the file's
// hash in data/ocr-cache/, then sends the slides and pages the OCR could not read ("needs-vision") to Gemini
// Vision for a description, marked "described by a vision model".

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { killTree } from './providers.js';

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tif', '.tiff', '.webp', '.pdf', '.pptx', '.ppt'];
export const VISION_MARK = 'described by a vision model';
export const OCR_TIMEOUT_MS = 10 * 60 * 1000;
export const MAX_VISION_SLIDES = 12;
const MAX_RESULT_CHARS = 20_000;
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const VISION_MODEL = 'gemini-flash-lite-latest';
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.bmp': 'image/bmp', '.gif': 'image/gif', '.webp': 'image/webp', '.tif': 'image/tiff', '.tiff': 'image/tiff' };

export class ImageError extends Error {}

// Where the OCR environment is, relative to the folder the app is installed in (the folder with server.js).
export const ocrPaths = (installDir) => ({
  python: path.join(installDir, 'tools', 'ocr', 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python'),
  script: path.join(installDir, 'tools', 'ocr', 'ocr.py'),
});

export const hashFile = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');

// The Markdown has one "## Slide N" (or Page, Image) section per slide, with " [needs-vision]" on weak ones.
export function parseSections(markdown) {
  const sections = [];
  let current = null;
  for (const line of String(markdown).split(/\r?\n/)) {
    const head = /^## (Slide|Page|Image) (\d+)( \[needs-vision\])?\s*$/.exec(line);
    if (head) {
      current = { label: head[1], n: Number(head[2]), weak: !!head[3], lines: [] };
      sections.push(current);
    } else if (current) current.lines.push(line);
  }
  for (const s of sections) { s.text = s.lines.join('\n').trim(); delete s.lines; }
  return sections;
}

export const renderSections = (sections) => sections.map((s) => {
  const mark = s.described ? ` (${VISION_MARK})` : s.weak ? ' [needs-vision]' : '';
  return `## ${s.label} ${s.n}${mark}\n\n${s.text}\n`;
}).join('\n');

// Runs the script. Resolves to the Markdown; rejects with an ImageError that says what went wrong.
export function runOcrScript({ python, script, file, keepDir, timeoutMs = OCR_TIMEOUT_MS, signal }) {
  return new Promise((resolve, reject) => {
    const args = [script, file, ...(keepDir ? ['--keep', keepDir] : [])];
    const child = spawn(python, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let out = '';
    let err = '';
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); } };
    const timer = setTimeout(() => { killTree(child); done(reject, new ImageError('The image reader took too long and was stopped.')); }, timeoutMs);
    const onAbort = () => { killTree(child); done(reject, new ImageError('Cancelled.')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err = (err + d.toString('utf8')).slice(-2000); });
    child.on('error', (e) => done(reject, new ImageError(e.code === 'ENOENT'
      ? 'The image reader is not installed here (tools/ocr/venv is missing). Tell the user; do not install it yourself.'
      : `The image reader could not start: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return done(resolve, out);
      const lastLine = err.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
      done(reject, new ImageError(`The image reader failed (exit ${code}): ${lastLine.slice(0, 300)}`));
    });
  });
}

const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] ?? 'image/png';

// One Gemini Vision call: the image as inline data. The key comes from GEMINI_API_KEY and is never printed.
export async function describeWithGemini({ file, key = process.env.GEMINI_API_KEY, model = VISION_MODEL, fetchFn = fetch, signal }) {
  if (!key) throw new ImageError('GEMINI_API_KEY is not set, so the vision model cannot be used.');
  if (!/^[\w.-]+$/.test(model)) throw new ImageError('Invalid vision model name.');
  const data = (await readFile(file)).toString('base64');
  const res = await fetchFn(`${GEMINI_BASE}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [
        { inlineData: { mimeType: mimeOf(file), data } },
        { text: 'Describe this slide or page for someone who cannot see it. Give every piece of readable text exactly as written (keep Vietnamese diacritics), then describe diagrams, charts, tables and pictures: what they show and how the parts relate. Plain text, no preamble.' },
      ] }],
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new ImageError(`The vision model answered ${res.status}.`);
  const json = await res.json();
  const text = (json.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim();
  if (!text) throw new ImageError('The vision model returned nothing.');
  return text;
}

// The whole read. options: {installDir, dataDir, vision (default true), describe (injectable), python, script}.
// Returns the text for the model.
export async function readImages(file, options) {
  const { installDir, dataDir, vision = true, describe = describeWithGemini, signal } = options;
  const paths = { ...ocrPaths(installDir), ...(options.python ? { python: options.python } : {}), ...(options.script ? { script: options.script } : {}) };
  const ext = path.extname(file).toLowerCase();
  if (!IMAGE_EXTENSIONS.includes(ext)) throw new ImageError(`read_images reads ${IMAGE_EXTENSIONS.join(', ')} files, not ${ext || 'this file'}. Use read_file for text.`);
  const hash = await hashFile(file).catch((err) => { throw new ImageError(`Cannot read the file: ${err.code ?? err.message}`); });
  const cache = path.join(dataDir, 'ocr-cache');
  const mdFile = path.join(cache, `${hash}.md`);
  const keepDir = path.join(cache, hash);
  await mkdir(cache, { recursive: true });

  let markdown = await readFile(mdFile, 'utf8').catch(() => null);
  let cached = markdown !== null;
  if (markdown === null) {
    const partial = path.join(cache, `${hash}.tmp`);
    await rm(keepDir, { recursive: true, force: true });
    markdown = await runOcrScript({ ...paths, file, keepDir, signal });
    await writeFile(partial, markdown, 'utf8');
    await rename(partial, mdFile);
  }

  const sections = parseSections(markdown);
  if (!sections.length) return `${file}: no text was found.`;
  const notes = [];
  const weak = sections.filter((s) => s.weak);
  if (vision && weak.length) {
    const images = await readdir(keepDir).catch(() => []);
    let tried = 0;
    for (const s of weak) {
      const image = images.find((name) => path.parse(name).name === String(s.n));
      if (!image) continue;
      const descFile = path.join(keepDir, `${s.n}.vision.txt`);
      let text = await readFile(descFile, 'utf8').catch(() => null);
      if (text === null) {
        if (tried >= MAX_VISION_SLIDES) { notes.push(`slide ${s.n} not described (limit of ${MAX_VISION_SLIDES} per call; call read_images again for the rest)`); continue; }
        tried += 1;
        try {
          text = await describe({ file: path.join(keepDir, image), signal });
          await writeFile(descFile, text, 'utf8');
        } catch (err) {
          notes.push(`${s.label} ${s.n}: ${err.message}`);
          continue;
        }
      }
      s.text = [s.text, text].filter(Boolean).join('\n\n');
      s.described = true;
    }
  }
  const body = renderSections(sections);
  const head = `[read_images ${path.basename(file)}: ${sections.length} ${sections[0].label.toLowerCase()}${sections.length === 1 ? '' : 's'}${cached ? ', from the cache' : ''}${sections.some((s) => s.weak && !s.described) ? '; sections marked [needs-vision] had too little text and could not be described' : ''}]`;
  const tail = notes.length ? `\n[Vision step: ${notes.join('; ')}]` : '';
  const all = `${head}\n\n${body}${tail}`;
  return all.length > MAX_RESULT_CHARS ? `${all.slice(0, MAX_RESULT_CHARS)}\n[Cut at ${MAX_RESULT_CHARS} characters. The full text is cached; read a smaller file or part.]` : all;
}
