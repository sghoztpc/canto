// The Google provider: Gemini through the gemini-web2api proxy that lives on this PC, in
// <install>/tools/gemini-web2api/ (not part of the repo). It speaks the OpenAI chat API on
// 127.0.0.1:8081 and needs no key. This file starts it, hidden, when it is installed and not answering,
// like lib/omniroute.js does for OmniRoute.
import { spawn } from 'node:child_process';
import { access, open } from 'node:fs/promises';
import path from 'node:path';

export const GEMINIWEB_BASE = 'http://127.0.0.1:8081/v1';
export const NOT_INSTALLED = 'gemini-web2api is not installed';
const START_WAIT_MS = 15_000;

let root = null;
let starting = null;

// The folder server.js runs from (the same ROOT that tools/ocr and tools/access hang under).
export function setGeminiWebRoot(dir) { root = dir; }

export const geminiWebPaths = (installDir = root) => {
  const dir = installDir ? path.join(installDir, 'tools', 'gemini-web2api') : null;
  return {
    dir,
    script: dir && path.join(dir, 'gemini_web2api.py'),
    python: dir && path.join(dir, 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python'),
  };
};

const exists = (file) => (file ? access(file).then(() => true, () => false) : Promise.resolve(false));

export async function geminiWebInstalled(installDir = root) {
  const p = geminiWebPaths(installDir);
  return (await exists(p.script)) && (await exists(p.python));
}

async function answering() {
  try { return (await fetch(`${GEMINIWEB_BASE}/models`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; }
}

async function start() {
  if (await answering()) return true;
  const p = geminiWebPaths();
  if (!(await geminiWebInstalled())) return false;
  try {
    const out = await open(path.join(p.dir, 'serve-out.log'), 'a');
    const err = await open(path.join(p.dir, 'serve-err.log'), 'a');
    const child = spawn(p.python, ['gemini_web2api.py', '--config', 'config.json'], {
      cwd: p.dir, detached: true, windowsHide: true, stdio: ['ignore', out.fd, err.fd],
    });
    child.on('error', () => {});
    child.unref();
    await out.close();
    await err.close();
  } catch { return false; }
  for (let waited = 0; waited < START_WAIT_MS; waited += 500) {
    await new Promise((r) => setTimeout(r, 500));
    if (await answering()) return true;
  }
  return false;
}

// null when the proxy answers (started if needed); otherwise the reason it is unavailable.
export async function ensureGeminiWeb() {
  if (await answering()) return null;
  if (!(await geminiWebInstalled())) return NOT_INSTALLED;
  starting ??= start().finally(() => { starting = null; });
  return (await starting) ? null : 'gemini-web2api did not start. See serve-err.log in tools/gemini-web2api.';
}
