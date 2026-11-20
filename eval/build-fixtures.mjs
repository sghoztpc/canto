// Copies the test set's "good" modules out of the vault, once. Read-only on the vault: it only reads.
// Usage: node eval/build-fixtures.mjs "<vault folder>"
// Each fixture is the module's opening (title, callouts) plus the two lessons named in subjects.json.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickLessons } from './flaws.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const vault = process.argv[2];
if (!vault) { console.error('Usage: node eval/build-fixtures.mjs "<vault folder>"'); process.exit(1); }
const { subjects } = JSON.parse(await readFile(path.join(here, 'subjects.json'), 'utf8'));
for (const s of subjects) {
  const text = (await readFile(path.join(vault, s.from), 'utf8')).replace(/^﻿/, '');
  const out = pickLessons(text, s.lessons);
  const dir = path.join(here, 'fixtures', s.id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'good.md'), out);
  console.log(`${s.id}: ${out.length} characters, lessons ${s.lessons.join(', ')}`);
}
