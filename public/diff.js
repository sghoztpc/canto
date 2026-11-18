// Line diffs for the Changes panel. No markup here: the caller builds the view.

const MAX_CELLS = 4_000_000; // Past this, a full comparison would freeze the page.

const lines = (text) => (text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : []);

// Each line of the result is {type: 'same'|'add'|'del', text, a, b}, where a and b are its
// line numbers before and after (null where it does not exist).
export function diffLines(before, after) {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ type: 'same', text: a[i], a: i + 1, b: i + 1 });

  if (midA.length * midB.length > MAX_CELLS) {
    // Too different to line up exactly: show the old lines removed and the new ones added.
    midA.forEach((text, i) => ops.push({ type: 'del', text, a: start + i + 1, b: null }));
    midB.forEach((text, i) => ops.push({ type: 'add', text, a: null, b: start + i + 1 }));
  } else {
    // Longest common subsequence, filled from the end so it can be read forwards.
    const n = midA.length, m = midB.length;
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) { ops.push({ type: 'same', text: midA[i], a: start + i + 1, b: start + j + 1 }); i++; j++; }
      // On a tie the removed line goes first, as diff tools show a changed line.
      else if (i < n && (j === m || table[i + 1][j] >= table[i][j + 1])) { ops.push({ type: 'del', text: midA[i], a: start + i + 1, b: null }); i++; }
      else { ops.push({ type: 'add', text: midB[j], a: null, b: start + j + 1 }); j++; }
    }
  }
  const tailA = endA, tailB = endB;
  for (let k = 0; k < a.length - endA; k++) ops.push({ type: 'same', text: a[tailA + k], a: tailA + k + 1, b: tailB + k + 1 });
  return ops;
}

export const countChanges = (ops) => ({
  added: ops.filter((o) => o.type === 'add').length,
  removed: ops.filter((o) => o.type === 'del').length,
});

// Groups the changed lines with a few unchanged lines around them, as a diff tool shows them.
export function hunks(ops, context = 3) {
  const keep = new Set();
  ops.forEach((op, i) => {
    if (op.type === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep.add(k);
  });
  const out = [];
  let current = null;
  ops.forEach((op, i) => {
    if (!keep.has(i)) { current = null; return; }
    if (!current) { current = []; out.push(current); }
    current.push(op);
  });
  return out;
}

// One entry per file, from every edit in a chat: the file as it first was, and as it is now.
export function fileChanges(parts) {
  const files = new Map();
  for (const part of parts) {
    const change = part.t === 'tool' && part.status === 'ok' ? part.change : null;
    if (!change) continue;
    const seen = files.get(change.path);
    if (seen) {
      seen.after = change.after;
      seen.edits++;
      seen.skipped ||= change.skipped;
    } else {
      files.set(change.path, { path: change.path, before: change.before, after: change.after, edits: 1, skipped: change.skipped ?? null });
    }
  }
  return [...files.values()];
}
