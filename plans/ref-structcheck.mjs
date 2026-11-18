import fs from 'node:fs'; import path from 'node:path';
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && !/Notebook|^Dataset/.test(f));
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const has = (f) => files.includes(f);
const mods = files.filter((f) => /^M\d\d - /.test(f));
const out = {};
const map = has('00 - Course Map.md') ? read('00 - Course Map.md') : '';
out.C01 = !!map && ['Course learning objectives', 'Prerequisites', 'Modules', 'Threshold concepts', 'Sources', 'Conventions', 'Known source problems'].every((h) => new RegExp(`^##+ ${h}`, 'm').test(map));
out.C02 = mods.some((f) => f.startsWith('M00 - '));
out.C04 = mods.length > 0 && mods.every((f) => { const t = read(f); const first = t.search(/^## Lesson \d+\.\d+:/m); return first > 0 && /^> \[!\w+\]/m.test(t.slice(0, first)); });
const parts = ['Learning objectives', 'Why this matters', 'Core explanation', 'Worked examples', 'Visual aid', 'Common misconceptions', 'Check your understanding', 'Key takeaways', 'Sources'];
const bad5 = [];
for (const f of mods) for (const les of read(f).split(/^## Lesson /m).slice(1)) {
  let at = -1;
  for (const [i, p] of parts.entries()) {
    const k = les.search(new RegExp(`^### ${i + 1}\\. ${p}`, 'm'));
    if (k < at || k < 0) { bad5.push(`${f.slice(0, 3)} ${p}`); break; }
    at = k;
  }
}
out.C05 = mods.length > 0 && bad5.length === 0;
out.C06 = has('Master Glossary.md') && /\| Term/.test(read('Master Glossary.md'));
out.C07 = has('Cheat Sheet.md');
out.C08 = has('Final Assessment.md') && /\[!success\]-/.test(read('Final Assessment.md'));
out.C09 = has('Course Wrap-up.md') && /Concept map/i.test(read('Course Wrap-up.md'));
const names = new Set(fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')));
const broken = [];
const anyFile = new Set(fs.readdirSync(dir, { recursive: true }).map((p) => path.basename(String(p))));
const noCode = (t) => t.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
for (const f of files) for (const m of noCode(read(f)).matchAll(/\[\[([^\]|#\\]+)/g)) {
  const target = m[1].trim();
  if (target.includes('/')) continue; // links to other folders are not checked here
  if (/^[\d\s,.-]+$/.test(target)) continue; // [[30, 20]] in maths is not a link
  if (!names.has(target) && !anyFile.has(target)) broken.push(target);
}
out.C10 = files.length > 1 && broken.length === 0;
out.C11 = mods.length > 0 && mods.every((f) => /### 9\. Sources\s*\n[^\n]*\[[A-Za-z][A-Za-z0-9]*[ \]§]/.test(read(f)));
out.C23 = /^---[\s\S]*?course:[\s\S]*?lecturer:[\s\S]*?status:[\s\S]*?---/.test(map);
const pass = Object.values(out).filter(Boolean).length;
console.log(`${path.basename(dir)}: ${pass}/${Object.keys(out).length} structure checks pass`);
console.log('  ', JSON.stringify(out));
if (bad5.length) console.log('   C05 problems:', [...new Set(bad5)].slice(0, 8).join('; '));
if (broken.length) console.log('   broken links:', [...new Set(broken)].slice(0, 8).join(', '));
