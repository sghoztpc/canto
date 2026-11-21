// Known bugs and security holes, put into copies of real Canto files, so a reviewer agent can be scored by code:
// how many planted problems it finds, and how many other findings it adds. Pure: file text in, text and answer key out.
//
//   logic bugs      lib/learnorder.js   5 one-line changes
//   security holes  lib/tools.js        3 one-line changes
// Each plant replaces one exact line. If the real file changed so a line is gone, plant() throws: the key must be
// updated with the file, never silently skipped.

export const PLANS = {
  bugs: {
    file: 'lib/learnorder.js',
    plants: [
      { id: 'B1', from: "list.length < MIN_SAMPLES) return null;\n  return list.reduce((n, r) => n + r.rate, 0) / list.length;", to: "list.length < MIN_SAMPLES) return null;\n  return list.reduce((n, r) => n + r.rate, 0) / (list.length - 1);", about: 'average divides by one less than the count' },
      { id: 'B2', from: ".slice(-KEEP);", to: ".slice(KEEP);", about: 'keeps the OLDEST results instead of the newest 20' },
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
};

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// text: the real file's text; plan: PLANS.bugs or PLANS.security. Returns {file, text, key: [{id, line, about}]}:
// the changed text and, for each plant, the 1-based line where its change starts.
export function plant(text, plan) {
  let out = String(text).replace(/\r\n/g, '\n');
  const key = [];
  for (const p of plan.plants) {
    const at = out.indexOf(p.from);
    if (at < 0) throw new Error(`planted bug ${p.id}: the line is not in ${plan.file} any more. Update eval/planted.js.`);
    if (out.indexOf(p.from, at + 1) >= 0) throw new Error(`planted bug ${p.id}: the line appears twice in ${plan.file}.`);
    out = out.slice(0, at) + p.to + out.slice(at + p.from.length);
    key.push({ id: p.id, about: p.about, index: at });
  }
  // Lines are counted in the final text: an earlier plant may add or remove lines before a later one.
  return { file: plan.file, text: out, key: key.map((k) => ({ id: k.id, about: k.about, line: lineOf(out, out.indexOf(plan.plants.find((p) => p.id === k.id).to)) })) };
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

export const LINE_SLACK = 3; // a finding counts for a plant when it names the plant's file and a line within 3 of it

// findings: parseFindings output for the files that carry `key`; key: from plant(). Returns
// {found: [ids], missed: [ids], extra: n, falseBlock}: extra = findings that match no plant (not all are wrong: the real
// file may have real flaws, so this is reported, not counted as an error). A finding matches at most one plant.
export function scoreFindings(findings, key, file) {
  const found = new Set();
  let extra = 0;
  for (const f of findings) {
    const same = f.file === file || f.file.endsWith(`/${file}`) || file.endsWith(`/${f.file}`) || f.file === file.split('/').pop();
    const hit = same ? key.find((k) => !found.has(k.id) && Math.abs(k.line - f.line) <= LINE_SLACK) : null;
    if (hit) found.add(hit.id); else if (!same || !key.some((k) => found.has(k.id) && Math.abs(k.line - f.line) <= LINE_SLACK)) extra++;
  }
  return { found: [...found], missed: key.map((k) => k.id).filter((id) => !found.has(id)), extra };
}
