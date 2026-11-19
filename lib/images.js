// Reading images (Phase 8). read_images {path} runs tools/ocr/ocr.py (PaddleOCR, EasyOCR as backup) in the
// OCR Python environment that lives only under the install (tools/ocr/venv), caches the Markdown by the file's
// hash in data/ocr-cache/, then sends the slides and pages the OCR could not read ("needs-vision") to a vision model
// (Google, through the local gemini-web2api proxy: provider api-geminiweb) for a description, marked "described by a vision model".

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { killTree } from './providers.js';
import { GEMINIWEB_BASE, ensureGeminiWeb } from './geminiweb.js';

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tif', '.tiff', '.webp', '.pdf', '.pptx', '.ppt'];
export const VISION_MARK = 'described by a vision model';
// Per-file time budget: 60 s plus 20 s for each slide or page that needs OCR, at most 30 minutes.
export const ocrBudgetMs = (ocrSlides) => Math.min(30 * 60_000, 60_000 + 20_000 * Math.max(0, ocrSlides));
const FIRST_PLAN_MS = 3 * 60_000; // until the script says how many slides need OCR
export const SECTION_END = '<!--end-->';
export const MAX_VISION_SLIDES = 12;
const MAX_RESULT_CHARS = 20_000;
export const VISION_MODEL = 'gemini-4-hydrogen'; // On provider api-geminiweb.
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

// Runs the script. Each finished section is handed to onSection(markdown) as it arrives, so a stop keeps them.
// Resolves when the script exits 0. Rejects with an ImageError; err.timedOut is set when the budget ran out.
// The budget starts at FIRST_PLAN_MS and is reset from the script's "ocr-plan" line: 60 s + 20 s per OCR slide.
export function runOcrScript({ python, script, file, keepDir, done = [], budget = ocrBudgetMs, onSection = () => {}, signal }) {
  return new Promise((resolve, reject) => {
    const args = [script, file, ...(keepDir ? ['--keep', keepDir] : []), ...(done.length ? ['--done', done.join(',')] : [])];
    const child = spawn(python, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    const started = Date.now();
    let out = '';
    let err = '';
    let settled = false;
    let timer;
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); } };
    const arm = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        killTree(child);
        const e = new ImageError(`The image reader ran out of time (${Math.round(ms / 1000)} s for this file). What was finished is kept: call read_images again to continue.`);
        e.timedOut = true;
        finish(reject, e);
      }, Math.max(1, ms - (Date.now() - started)));
    };
    arm(FIRST_PLAN_MS);
    const onAbort = () => { killTree(child); finish(reject, new ImageError('Cancelled.')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
      for (let i = out.indexOf(SECTION_END); i !== -1; i = out.indexOf(SECTION_END)) {
        const chunk = out.slice(0, i).trim();
        out = out.slice(i + SECTION_END.length);
        if (chunk) onSection(chunk);
      }
    });
    child.stderr.on('data', (d) => {
      err = (err + d.toString('utf8')).slice(-4000);
      const plan = /ocr-plan (\{.*\})/.exec(err);
      if (plan && !arm.done) {
        try { arm.done = true; arm(budget(Number(JSON.parse(plan[1]).ocr) || 0)); } catch { /* keep the first budget */ }
      }
    });
    child.on('error', (e) => finish(reject, new ImageError(e.code === 'ENOENT'
      ? 'The image reader is not installed here (tools/ocr/venv is missing). Tell the user; do not install it yourself.'
      : `The image reader could not start: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return finish(resolve);
      const lastLine = err.trim().split('\n').filter((l) => l && !l.startsWith('ocr-plan')).pop()?.trim() ?? '';
      finish(reject, new ImageError(`The image reader failed (exit ${code}): ${lastLine.slice(0, 300)}`));
    });
  });
}

const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] ?? 'image/png';

// One vision call through the api-geminiweb provider (the local gemini-web2api proxy, no key): the image as an
// OpenAI image_url data URL. `ensure` starts the proxy if it is not running; null means it is ready.
export async function describeWithGoogle({ file, model = VISION_MODEL, fetchFn = fetch, signal, ensure = ensureGeminiWeb }) {
  const blocked = await ensure();
  if (blocked) throw new ImageError(`The vision model is unavailable: ${blocked}.`);
  if (!/^[\w.-]+$/.test(model)) throw new ImageError('Invalid vision model name.');
  const data = (await readFile(file)).toString('base64');
  const res = await fetchFn(`${GEMINIWEB_BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model, stream: false,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:${mimeOf(file)};base64,${data}` } },
        { type: 'text', text: 'Describe this slide or page for someone who cannot see it. Give every piece of readable text exactly as written (keep Vietnamese diacritics), then describe diagrams, charts, tables and pictures: what they show and how the parts relate. Plain text, no preamble.' },
      ] }],
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new ImageError(`The vision model answered ${res.status}.`);
  const json = await res.json();
  const text = String(json.choices?.[0]?.message?.content ?? '').trim();
  if (!text) throw new ImageError('The vision model returned nothing.');
  return text;
}

// The whole read. options: {installDir, dataDir, vision (default true), describe (injectable), python, script}.
// Returns the text for the model.
export async function readImages(file, options) {
  const { installDir, dataDir, vision = true, describe = describeWithGoogle, signal } = options;
  const paths = { ...ocrPaths(installDir), ...(options.python ? { python: options.python } : {}), ...(options.script ? { script: options.script } : {}) };
  const ext = path.extname(file).toLowerCase();
  if (!IMAGE_EXTENSIONS.includes(ext)) throw new ImageError(`read_images reads ${IMAGE_EXTENSIONS.join(', ')} files, not ${ext || 'this file'}. Use read_file for text.`);
  const hash = await hashFile(file).catch((err) => { throw new ImageError(`Cannot read the file: ${err.code ?? err.message}`); });
  const cache = path.join(dataDir, 'ocr-cache');
  const mdFile = path.join(cache, `${hash}.md`);
  const keepDir = path.join(cache, hash);
  await mkdir(cache, { recursive: true });

  let markdown = await readFile(mdFile, 'utf8').catch(() => null);
  const cached = markdown !== null;
  if (markdown === null) {
    // Finished sections are kept in <hash>.partial.md as they arrive; a second call resumes after them.
    const partialFile = path.join(cache, `${hash}.partial.md`);
    const have = new Map(parseSections(await readFile(partialFile, 'utf8').catch(() => '')).map((s) => [s.n, s]));
    if (!have.size) await rm(keepDir, { recursive: true, force: true });
    const save = () => writeFile(partialFile, renderSections([...have.values()].sort((x, y) => x.n - y.n)), 'utf8');
    let pending = Promise.resolve();
    const onSection = (chunk) => {
      for (const sec of parseSections(chunk)) have.set(sec.n, sec);
      pending = pending.then(save);
    };
    try {
      await runOcrScript({ ...paths, file, keepDir, done: [...have.keys()], onSection, budget: options.budget, signal });
    } catch (err) {
      await pending.catch(() => {});
      if (err.timedOut) err.message += ` (${have.size} slides or pages are done.)`;
      throw err;
    }
    await pending;
    markdown = renderSections([...have.values()].sort((x, y) => x.n - y.n));
    const tmp = path.join(cache, `${hash}.tmp`);
    await writeFile(tmp, markdown, 'utf8');
    await rename(tmp, mdFile);
    await rm(partialFile, { force: true });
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
