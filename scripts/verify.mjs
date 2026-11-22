// Code-only verification gate. Run: npm run verify [-- --ui]
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname, dirname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const SECRET_PATTERNS = [
  { name: 'sk- key', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'GitHub fine-grained token', re: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { name: 'GitHub gho_ token', re: /\bgho_[A-Za-z0-9]{30,}/ },
  { name: 'NVIDIA nvapi- key', re: /\bnvapi-[A-Za-z0-9_-]{20,}/ },
  { name: 'xAI key', re: /\bxai-[A-Za-z0-9]{20,}/ },
  { name: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._~+\/-]{24,}/ },
  { name: 'secret assignment', re: /\b(api[_-]?key|secret|token|password)\b\s*[:=]\s*['"][^'"\s]{12,}['"]/i },
  { name: 'gsk_ key', re: /gsk_[A-Za-z0-9]{20,}/ },
  { name: 'csk- key', re: /csk-[A-Za-z0-9]{20,}/ },
  { name: 'Google AIza key', re: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: 'GitHub ghp_ token', re: /ghp_[A-Za-z0-9]{30,}/ },
  { name: 'JSON secret field', re: /"(apiKey|api_key|token|secret)"\s*:\s*"[^"]{12,}"/i },
];

// Returns [{ line, pattern }]. Never includes matched text.
export function scanSecrets(text) {
  const hits = [];
  const lines = String(text).split(/\r?\n/);
  lines.forEach((l, i) => {
    for (const p of SECRET_PATTERNS) {
      if (p.re.test(l)) hits.push({ line: i + 1, pattern: p.name });
    }
  });
  return hits;
}

// Returns [{ line }] for lines containing console.log(
export function scanConsoleLogs(text) {
  const hits = [];
  String(text).split(/\r?\n/).forEach((l, i) => {
    if (l.includes('console.log(')) hits.push({ line: i + 1 });
  });
  return hits;
}

// Parse Node's coverage table. Returns { files: {path: {line,branch,funcs}}, all: {...}|null }
export function parseCoverage(text) {
  const result = { files: {}, all: null };
  const stack = []; // [{indent, name}] directory rows
  let inTable = false;
  for (const raw of String(text).split(/\r?\n/)) {
    // strip reporter prefix such as "ℹ " or "# "
    const l = raw.replace(/^(ℹ|#)\s?/, '');
    if (/file\s*\|\s*line %\s*\|\s*branch %\s*\|\s*funcs %/i.test(l)) { inTable = true; continue; }
    if (!inTable) continue;
    if (/^\s*-+\s*$/.test(l) || /end of coverage report/i.test(l)) continue;
    const cols = l.split('|');
    if (cols.length < 4) continue;
    const nums = cols.slice(1, 4).map((c) => Number(c.trim()));
    if (nums.some((n) => !Number.isFinite(n))) continue;
    const nameRaw = cols[0];
    const name = nameRaw.trim();
    const entry = { line: nums[0], branch: nums[1], funcs: nums[2] };
    if (name.toLowerCase() === 'all files') { result.all = entry; continue; }
    const indent = nameRaw.length - nameRaw.trimStart().length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const isDir = cols.slice(4).join('|').trim() === '' && !/\.[a-z]+$/i.test(name);
    if (isDir) { stack.push({ indent, name }); continue; }
    const full = [...stack.map((s) => s.name), name].join('/');
    result.files[full] = entry;
  }
  return result;
}

function walk(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === 'vendor') continue;
      walk(p, out);
    } else if (['.js', '.mjs'].includes(extname(e.name))) out.push(p);
  }
}

function rel(p) { return relative(ROOT, p).split(sep).join('/'); }

function run(cmd, args) {
  return spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', shell: false, maxBuffer: 256 * 1024 * 1024 });
}

function checkSyntax() {
  const files = [];
  for (const d of ['lib', 'server', 'public', 'scripts', 'eval', 'test']) walk(join(ROOT, d), files);
  files.push(join(ROOT, 'server.js'));
  const failed = [];
  for (const f of files) {
    const r = run(process.execPath, ['--check', f]);
    if (r.status !== 0) failed.push(rel(f));
  }
  return { count: files.length, failed };
}

function runTests() {
  const r = run(process.execPath, [
    '--test', '--experimental-test-coverage', '--test-reporter=spec',
    '--test-reporter-destination=stdout', 'test/*.test.js',
  ]);
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  const num = (k) => {
    const m = out.match(new RegExp(`^\\S*\\s*${k}\\s+(\\d+)\\s*$`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const tests = num('tests');
  const pass = num('pass');
  const fail = num('fail');
  let cov = null;
  try { cov = parseCoverage(out); } catch { cov = null; }
  return { tests, pass, fail, cov, status: r.status };
}

function libCoverage(cov) {
  if (!cov) return null;
  const vals = Object.entries(cov.files).filter(([k]) => k.startsWith('lib/')).map(([, v]) => v.line);
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function checkSecrets() {
  // Tracked and new (untracked, not ignored) files: a key in a file nobody has added yet is still a key.
  const r = run('git', ['ls-files', '--cached', '--others', '--exclude-standard']);
  if (r.status !== 0) return { error: 'git ls-files failed', hits: [] };
  const hits = [];
  for (const f of r.stdout.split(/\r?\n/).filter(Boolean)) {
    if (f.startsWith('test/') || f.startsWith('eval/fixtures/')) continue;
    const p = join(ROOT, f);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
    const buf = readFileSync(p);
    if (isBinary(buf)) continue;
    for (const h of scanSecrets(buf.toString('utf8'))) hits.push(`${f}:${h.line} ${h.pattern}`);
  }
  return { hits };
}

function checkLogs() {
  const files = [];
  const walk = (dir) => {
    let ents = [];
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { /* none */ }
    for (const e of ents) {
      if (e.name === 'vendor' || e.name === 'node_modules') continue;
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith('.js')) files.push(join(dir, e.name));
    }
  };
  for (const d of ['lib', 'public']) walk(join(ROOT, d));
  const hits = [];
  for (const f of files) {
    for (const h of scanConsoleLogs(readFileSync(f, 'utf8'))) hits.push(`${rel(f)}:${h.line}`);
  }
  return hits;
}

function main() {
  const wantUi = process.argv.includes('--ui');
  const reasons = [];

  const syn = checkSyntax();
  const synLine = syn.failed.length ? `FAIL (${syn.failed.join(', ')})` : `OK (${syn.count} files)`;
  if (syn.failed.length) reasons.push('syntax errors');

  const t = runTests();
  let testsLine;
  if (t.pass === null || t.fail === null) {
    testsLine = 'unknown (could not parse totals)';
    if (t.status !== 0) reasons.push('tests failed');
  } else {
    testsLine = `${t.pass}/${t.tests ?? t.pass + t.fail} passed`;
    if (t.fail > 0) reasons.push(`${t.fail} failed tests`);
    else if (t.status !== 0) { reasons.push('the test run exited with an error (cancelled or timed-out tests?)'); testsLine += ' (exit code ' + t.status + ')'; }
  }

  let covLine;
  const lib = libCoverage(t.cov);
  if (!t.cov || (!t.cov.all && lib === null)) covLine = 'unknown';
  else {
    const libS = lib === null ? 'unknown' : `${lib.toFixed(2)}% (mean of files)`;
    const allS = t.cov.all ? `${t.cov.all.line.toFixed(2)}%` : 'unknown';
    covLine = `lib/ ${libS} (all files ${allS})`;
    if (lib !== null && lib < 80) covLine += '  [WARN below 80%]';
  }

  const sec = checkSecrets();
  let secLine;
  if (sec.error) { secLine = `FAIL (${sec.error})`; reasons.push(sec.error); }
  else if (sec.hits.length) { secLine = `FAIL (${sec.hits.join(', ')})`; reasons.push('possible secrets'); }
  else secLine = 'OK';

  const logs = checkLogs();
  const logsLine = logs.length ? `${logs.length} console.log (${logs.slice(0, 5).join(', ')})` : 'OK';

  const g = run('git', ['status', '--porcelain']);
  const gitLine = g.status === 0
    ? `${g.stdout.split(/\r?\n/).filter(Boolean).length} changed files`
    : 'unknown';

  let uiLine = 'skipped (use --ui)';
  if (wantUi) {
    const u = run(process.execPath, ['scripts/ui-check.mjs']);
    if (u.status === 0) uiLine = 'OK';
    else { uiLine = 'FAIL'; reasons.push('ui-check failed'); }
  }

  const ready = reasons.length === 0;
  console.log([
    'VERIFY',
    `Syntax:   ${synLine}`,
    `Tests:    ${testsLine}`,
    `Coverage: ${covLine}`,
    `Secrets:  ${secLine}`,
    `Logs:     ${logsLine}`,
    `Git:      ${gitLine}`,
    `UI:       ${uiLine}`,
    `Verdict:  ${ready ? 'READY' : `NOT READY (${reasons.join(', ')})`}`,
  ].join('\n'));
  process.exit(ready ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
