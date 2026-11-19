// The access layer: what state is a source in (can Canto read it?), and how a blocked one gets unlocked.
//   classify          a fetched page -> open | needs-login | no-permission | bot-wall | unreadable | gone,
//                     from generic signals only (status codes, login redirects, sign-in and captcha words)
//   PUBLIC_ROUTES     the few public routes known to work, in one table
//   resolveOrder      the order to try for a blocked source: public route -> saved browser profile -> drop folder
//   registry          data/access.json: domain -> what worked last time
//   useProfile        the browser connector's command with a saved profile instead of --isolated
// Canto never fills in or reads a password: sign-in is done by the user in a visible browser window.

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

export const STATES = ['open', 'needs-login', 'no-permission', 'bot-wall', 'unreadable', 'gone'];

// ---------------------------------------------------------------- classify

// Sites whose job is to sign people in. Only these hosts are named; every other signal is generic.
export const LOGIN_HOSTS = ['login.microsoftonline.com', 'login.live.com', 'accounts.google.com'];
const LOGIN_PATH = /\/(login|signin|sign-in|sso|oauth)(\/|\?|#|$)/i;
const GITHUB_LOGIN = /^https?:\/\/(www\.)?github\.com\/(login|session)(\/|\?|#|$)/i;

const SIGNIN_WORDS = /(sign in|signin|log in|login|đăng nhập|vui lòng đăng nhập|yêu cầu đăng nhập)/i;
const ACCESS_WORDS = /(request access|you need permission|you need access|you do not have permission|you don't have permission|access denied|yêu cầu quyền truy cập|bạn cần quyền|không có quyền truy cập|bạn không có quyền)/i;
const CAPTCHA_WORDS = /(captcha|verify you are human|are you a robot|just a moment|checking your browser|attention required|unusual traffic|xác minh bạn là người|bạn không phải là robot|kiểm tra trình duyệt)/i;
const NOT_FOUND = /(^|\W)(404|410)(\W|$)|page not found|not found|không tìm thấy|trang không tồn tại/i;
const NO_HOST = /(ERR_NAME_NOT_RESOLVED|ENOTFOUND|getaddrinfo)/i;

const SHORT_PAGE = 1200; // Sign-in and permission words only count on a short page: a long article may have a "Log in" link.
const EMPTY_PAGE = 80; // Characters of text below which a page that loaded has nothing to read.

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

const isLoginUrl = (url) => {
  const u = String(url ?? '');
  return LOGIN_HOSTS.includes(hostOf(u)) || GITHUB_LOGIN.test(u) || LOGIN_PATH.test(u.replace(/^https?:\/\/[^/]+/i, ''));
};

// url: what was asked for; status: the HTTP status (0 when unknown); finalUrl: where it ended up after
// redirects ('' when unknown); text: what came back (a page's text, or a tool's error message).
export function classify(url, status = 0, finalUrl = '', text = '') {
  const body = String(text ?? '').trim();
  const code = Number(status) || 0;
  const landed = finalUrl || url;
  if (code === 404 || code === 410) return 'gone';
  if (code === 401) return 'needs-login';
  if (code === 429) return 'bot-wall';
  if (isLoginUrl(landed) && !isLoginUrl(url)) return 'needs-login'; // Redirected to a sign-in page.
  if (isLoginUrl(landed) && body.length < SHORT_PAGE) return 'needs-login';
  if (CAPTCHA_WORDS.test(body) && body.length < 6000) return 'bot-wall';
  if (code === 403) return 'no-permission';
  if (code >= 500) return 'unreadable';
  if (body.length < SHORT_PAGE) {
    if (ACCESS_WORDS.test(body)) return 'no-permission';
    if (SIGNIN_WORDS.test(body)) return 'needs-login';
    if (NO_HOST.test(body)) return 'gone';
    if (body.length < 600 && NOT_FOUND.test(body)) return 'gone';
  }
  if (body.length < EMPTY_PAGE) return 'unreadable'; // Loaded, but almost nothing in it (a script-built or image-only page).
  return 'open';
}

// Every web address in a request, in order, once each (trailing punctuation is not part of an address).
export function urlsIn(text, max = 50) {
  const found = String(text ?? '').match(/https?:\/\/[^\s<>"'\u0060]+/gi) ?? [];
  const out = [];
  for (const raw of found) {
    const url = raw.replace(/[.,;:!?)\]}>]+$/, '').slice(0, 500);
    if (/^https?:\/\/[^/]/i.test(url) && !out.includes(url)) out.push(url);
    if (out.length >= max) break;
  }
  return out;
}

// The final address in a browser tool's result, when it prints one ("Page URL: ...").
export function finalUrlOf(text) {
  return /(?:Page URL|Final URL|Current URL):\s*(https?:\/\/\S+)/i.exec(String(text ?? ''))?.[1] ?? '';
}

// ---------------------------------------------------------------- public routes (the only ones)

// A blocked source may have a public route that Canto already knows works. This table is all of them.
//   match   the address of the original source
//   routes  the addresses to try instead
//   original  the reverse: from a route's address back to the original, so a source is recorded under one name
export const PUBLIC_ROUTES = [
  {
    name: 'google-drive-folder',
    match: /^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)/i,
    routes: (m) => [{ name: 'embeddedfolderview', url: `https://drive.google.com/embeddedfolderview?id=${m[1]}#list` }],
    original: /^https:\/\/drive\.google\.com\/embeddedfolderview\?id=([\w-]+)/i,
    originalUrl: (m) => `https://drive.google.com/drive/folders/${m[1]}`,
  },
  {
    name: 'github-repo',
    match: /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(tree|blob)\/([^/?#]+)(?:\/([^?#]*))?)?\/?(?:[?#].*)?$/i,
    routes: (m) => {
      const [, owner, repo, kind, branch, rest = ''] = m;
      const clean = rest.replace(/\/+$/, '');
      if (kind === 'blob' && branch && clean) return [{ name: 'raw', url: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${clean}` }];
      return [{ name: 'api', url: `https://api.github.com/repos/${owner}/${repo}/contents${clean ? `/${clean}` : ''}${branch ? `?ref=${branch}` : ''}` }];
    },
    original: /^https:\/\/(?:raw\.githubusercontent\.com|api\.github\.com\/repos)\/([\w.-]+)\/([\w.-]+)/i,
    originalUrl: (m) => `https://github.com/${m[1]}/${m[2]}`,
  },
];

// The public routes for a source address: [{name, url}], or [].
export function publicRoutesFor(url) {
  for (const entry of PUBLIC_ROUTES) {
    const m = entry.match.exec(String(url ?? ''));
    if (m) return entry.routes(m);
  }
  return [];
}

// If `url` is one of the routes above, the original source it stands for; else null.
export function originalOf(url) {
  for (const entry of PUBLIC_ROUTES) {
    const m = entry.original.exec(String(url ?? ''));
    if (m) return entry.originalUrl(m);
  }
  return null;
}

// ---------------------------------------------------------------- the order of unlocking

export const ROUTES = ['public', 'profile', 'drop'];

// What to try for a blocked source, in order. A route that worked on this domain last time goes first.
//   needs-login   public route -> saved browser profile -> drop folder
//   bot-wall, no-permission   the drop folder only (a browser would hit the same wall)
//   unreadable    OCR (Phase 8)
//   open, gone    nothing to do
export function resolveOrder(state, known = null) {
  if (state === 'open' || state === 'gone') return [];
  if (state === 'unreadable') return ['ocr'];
  if (state === 'bot-wall' || state === 'no-permission') return ['drop'];
  const order = [...ROUTES];
  return known && order.includes(known) ? [known, ...order.filter((r) => r !== known)] : order;
}

const WHY = {
  'needs-login': 'it needs a sign-in',
  'no-permission': 'the account has no permission for it',
  'bot-wall': 'a bot check blocks it',
  unreadable: 'it loaded but has nothing readable in it',
  gone: 'it no longer exists',
};

// The note added to a blocked tool result, so the model knows what to do next and does not loop.
export function blockedNote({ url, state, order, dropDir, signinOk = true }) {
  const steps = order.map((route) => {
    if (route === 'public') {
      const pub = publicRoutesFor(url);
      return pub.length ? `try the public route ${pub.map((p) => p.url).join(' or ')}` : null;
    }
    if (route === 'profile') return signinOk ? 'use the browser with the saved profile (the user signs in once in a window Canto opens; do not ask for or type a password)' : null;
    if (route === 'drop') return `ask the user to put the files in ${dropDir}, then read them with read_file`;
    if (route === 'ocr') return 'use the image reader: save it as a file (ask the user to put it in the drop folder if you cannot), then call read_images on that file. Do not download anything automatically';
    return null;
  }).filter(Boolean);
  return `[Canto: ${url} is ${state}: ${WHY[state] ?? state}.${steps.length ? ` Next, in this order: ${steps.map((s, i) => `${i + 1}. ${s}`).join('; ')}.` : ''} Do not try the same address again. If nothing works, leave it for the blocker card and go on with the other sources.]`;
}

// ---------------------------------------------------------------- which tool results are sources

// Tools that read a page from an address. The address is args.url.
const URL_TOOL = /^mcp__(web-search__fetch_content|browser__browser_(navigate|markdown|snapshot|extract)|browser-full__browser_(navigate|snapshot|[a-z_]*markdown[a-z_]*|[a-z_]*extract[a-z_]*)|youtube__[a-z_]*(transcript|info)[a-z_]*)$/;

// The address a read tool call was for, or null.
export function sourceUrl(call) {
  if (!URL_TOOL.test(String(call?.name ?? ''))) return null;
  const url = call.args?.url ?? call.args?.link;
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim().slice(0, 500) : null;
}

// ---------------------------------------------------------------- the registry: data/access.json

// {domain: {route, at}}: the route that last worked for each domain (public, profile, drop or direct).
export async function readRegistry(file) {
  const text = await readFile(file, 'utf8').catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
  if (text === null) return {};
  try {
    const value = JSON.parse(text.replace(/^﻿/, ''));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; } // A damaged file is not allowed to stop a job; it is rewritten on the next success.
}

// Written with node: UTF-8, no BOM, through a temp file.
export async function noteWorked(file, domain, route, now = Date.now()) {
  if (!domain || ![...ROUTES, 'direct'].includes(route)) return null;
  const registry = await readRegistry(file);
  registry[domain] = { route, at: now };
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  await writeFile(temp, JSON.stringify(registry, null, 1), 'utf8');
  await rename(temp, file);
  return registry[domain];
}

export const knownRoute = (registry, domain) => {
  const route = registry?.[domain]?.route;
  return ROUTES.includes(route) ? route : null; // "direct" means nothing was blocked.
};

// ---------------------------------------------------------------- the saved browser profile

// The browser connector's command with a saved profile: --isolated (a clean profile every time) is replaced by
// --user-data-dir <profile>, so a sign-in the user did once is still there. --headless stays. Safe to run twice.
export function useProfile(command, profileDir) {
  const text = String(command ?? '');
  if (/--user-data-dir\b/.test(text)) return text;
  const flag = `--user-data-dir "${profileDir}"`;
  if (/--isolated(\s+(true|false))?/.test(text)) return text.replace(/--isolated(\s+(true|false))?/, flag);
  return `${text} ${flag}`;
}

// Where the playwright package of an @playwright/mcp command is, for the sign-in window.
export function playwrightPathFromCommand(command) {
  const m = /"?([^"\s][^"]*?[\\/]@playwright[\\/]mcp)[\\/]cli\.js"?/i.exec(String(command ?? ''));
  return m ? path.join(m[1], 'node_modules', 'playwright') : null;
}
