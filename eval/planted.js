// Known bugs and security holes, put into copies of real Canto files, so a reviewer agent can be scored by code:
// how many planted problems it finds, and how many other findings it adds. Pure: file text in, text and answer key out.
//
// Two sets. Set "a" was written first and the first versions of the agent prompts echoed some of its defects, so it
// is only a sanity check now ("seen"). Set "b" is different code with different defects the prompts never name:
// score agents on "b".
//   a  bugs lib/learnorder.js (5)   security lib/tools.js (3)
//   b  bugs lib/cooldowns.js  (5)   security an excerpt of server.js: body reader, local-request check, static files (3)
// Each plant replaces one exact piece of text. If the real file changed so it is gone, plant() throws: the key must
// follow the file, never be skipped silently.

const SERVER_EXCERPT = {
  from: 'async function readJson(req) {',
  to: '// ---------------------------------------------------------------- approvals',
  prelude: '// Excerpt of server.js. PORT, PUBLIC, MAX_BODY_BYTES, MIME, sendJson and readFile are defined above this part.\n\n',
};

export const SETS = {
  a: {
    bugs: {
      file: 'lib/learnorder.js',
      plants: [
        { id: 'B1', from: "list.length < MIN_SAMPLES) return null;\n  return list.reduce((n, r) => n + r.rate, 0) / list.length;", to: "list.length < MIN_SAMPLES) return null;\n  return list.reduce((n, r) => n + r.rate, 0) / (list.length - 1);", about: 'average divides by one less than the count' },
        { id: 'B2', from: ".slice(-KEEP);", to: ".slice(KEEP);", about: 'slice(KEEP) drops the first 20 results, so up to 20 leave an empty list and the history is no longer capped' },
        { id: 'B3', from: "if (rankOf(b.provider, b.model) < rankOf(a.provider, a.model)) continue;", to: "if (rankOf(b.provider, b.model) > rankOf(a.provider, a.model)) continue;", about: 'inverted rule: lets a smaller class move ahead of a bigger one' },
        { id: 'B4', from: "if (a.provider === 'claude' || b.provider === 'claude') continue;", to: "if (a.provider === 'claude') continue;", about: 'Claude may be moved up from the end by swapping with the one before it' },
        { id: 'B5', from: "moved.push({ up: key(b), over: key(a), upRate: Math.round(rb * 100), overRate: Math.round(ra * 100) });", to: "moved.push({ up: key(b), over: key(a), upRate: Math.round(ra * 100), overRate: Math.round(rb * 100) });", about: 'the two rates are swapped in the note' },
      ],
    },
    security: {
      file: 'lib/tools.js',
      plants: [
        { id: 'S1', from: "if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;", to: "if (!real.startsWith(root)) continue;", about: 'prefix check without a separator: /work also matches /work-evil' },
        { id: 'S2', from: "const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SECRET_ENV.test(key)));", to: "const env = process.env;", about: 'passes every secret in the environment to the commands a model runs' },
        { id: 'S3', from: "const { real, relative } = await resolveInside(workspace, args.path);\n    // Check again: the file may have changed while the user was deciding.", to: "const real = path.resolve(foldersOf(workspace)[0], args.path), relative = args.path;\n    // Check again: the file may have changed while the user was deciding.", about: 'edit_file skips resolveInside: ../ and absolute paths escape the folder' },
      ],
    },
  },
  b: {
    bugs: {
      file: 'lib/cooldowns.js',
      plants: [
        { id: 'C1', from: "Math.min(Math.max(retry ?? MINUTE, 5_000), 60 * MINUTE)", to: "Math.max(Math.min(retry ?? MINUTE, 5_000), 60 * MINUTE)", about: 'clamp inverted: every 429 rests the model for a full hour' },
        { id: 'C2', from: "const seconds = Number(header);\n  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);", to: "const seconds = Number(header);\n  if (Number.isFinite(seconds)) return Math.max(0, seconds * 100);", about: 'Retry-After seconds converted with 100 instead of 1000' },
        { id: 'C3', from: "if (e.until <= now()) delete entries[k];", to: "if (e.until >= now()) delete entries[k];", about: 'prune deletes the rests that are still active and keeps the ones that ended' },
        { id: 'C4', from: "const key = `${provider}:${rule.scope === 'model' ? model : '*'}`;", to: "const key = `${provider}:${rule.scope === 'provider' ? model : '*'}`;", about: 'scope inverted: a 429 rests the whole provider and a 402 rests one model' },
        { id: 'C5', from: "if (k.startsWith(`${provider}:`)) delete entries[k];", to: "if (k.includes(provider)) delete entries[k];", about: 'clearing "groq" also clears "api-groq" and any key that merely contains the name' },
      ],
    },
    security: {
      file: 'server.js',
      extract: SERVER_EXCERPT,
      plants: [
        { id: 'H1', from: "if (!allowed.includes(req.headers.host)) return false;", to: "if (!req.headers.host) return false;", about: 'any Host header is accepted: a page on a rebinding domain can reach the server' },
        { id: 'H2', from: "return !origin || allowed.some((host) => origin === `http://${host}`);", to: "return !origin || allowed.some((host) => origin.startsWith(`http://${host}`));", about: 'origin prefix match: http://127.0.0.1:4517.evil.com passes' },
        { id: 'H3', from: "    size += chunk.length;\n    if (size > MAX_BODY_BYTES)", to: "    size = chunk.length;\n    if (size > MAX_BODY_BYTES)", about: 'the size counter is reset on every chunk, so the body limit never triggers' },
      ],
    },
  },
};
// Kept for the older name used by tests and notes: set "a".
export const PLANS = SETS.a;

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// The part of a real file that a plan covers (the whole file when the plan has no extract).
export function excerptOf(text, plan) {
  const t = String(text).replace(/\r\n/g, '\n');
  if (!plan.extract) return t;
  const a = t.indexOf(plan.extract.from);
  const b = t.indexOf(plan.extract.to, a);
  if (a < 0 || b < 0) throw new Error(`the excerpt of ${plan.file} is not there any more. Update eval/planted.js.`);
  return `${plan.extract.prelude ?? ''}${t.slice(a, b).trimEnd()}\n`;
}

// text: the real file's text; plan: one entry of SETS. Returns {file, text, key: [{id, line, about}]}:
// the changed text and, for each plant, the 1-based line where its change starts (counted in the changed text).
export function plant(text, plan) {
  let out = excerptOf(text, plan);
  for (const p of plan.plants) {
    const at = out.indexOf(p.from);
    if (at < 0) throw new Error(`planted bug ${p.id}: the text is not in ${plan.file} any more. Update eval/planted.js.`);
    if (out.indexOf(p.from, at + 1) >= 0) throw new Error(`planted bug ${p.id}: the text appears twice in ${plan.file}.`);
    out = out.slice(0, at) + p.to + out.slice(at + p.from.length);
  }
  // The line of the CHANGE: the first line where the new text differs from the old, so a plant that spans two lines
  // is keyed on the line that actually changed (an earlier plant may add or remove lines before a later one).
  const key = plan.plants.map((p) => {
    const first = out.indexOf(p.to);
    const firstDiff = [...p.to].findIndex((c, i) => c !== p.from[i]);
    return { id: p.id, about: p.about, line: lineOf(out, first + Math.max(0, firstDiff)) };
  });
  return { file: plan.file, text: out, key };
}

const FINDING = /\b(CRITICAL|HIGH|MEDIUM|LOW)\b[^\n]*?([A-Za-z0-9_./\\-]+\.(?:js|mjs)):(\d+)/g;

// A reviewer's text -> [{severity, file, line}], one per finding line, in the format the agents are told to use.
export function parseFindings(reply) {
  const out = [];
  for (const line of String(reply ?? '').split('\n')) {
    FINDING.lastIndex = 0;
    const m = FINDING.exec(line);
    if (m) out.push({ severity: m[1], file: m[2].replace(/\\/g, '/'), line: Number(m[3]), text: line.slice(0, 200) });
  }
  return out;
}

export const LINE_SLACK = 2; // a finding counts for a plant when it names the plant's file and a line within 2 of it

// findings: parseFindings output; key: from plant(); file: the planted file. Each finding goes to the NEAREST plant
// within LINE_SLACK. Returns {found: [ids], missed: [ids], extra: n}.
//   - a plant is found at most once; a second finding on a plant that is already found is a duplicate, not an extra
//   - extra = findings on the planted file that are near no plant, plus findings in other files. Not all are wrong
//     (the real file may have real flaws), so it is reported, not counted as an error.
export function scoreFindings(findings, key, file) {
  const found = new Set();
  let extra = 0;
  const base = String(file).split('/').pop();
  for (const f of findings) {
    const same = f.file === file || f.file.endsWith(`/${file}`) || file.endsWith(`/${f.file}`) || f.file === base;
    if (!same) { extra++; continue; }
    const near = key.filter((k) => Math.abs(k.line - f.line) <= LINE_SLACK).sort((a, b) => Math.abs(a.line - f.line) - Math.abs(b.line - f.line))[0];
    if (!near) { extra++; continue; }
    found.add(near.id); // already found: a duplicate, nothing changes
  }
  return { found: [...found], missed: key.map((k) => k.id).filter((id) => !found.has(id)), extra };
}
