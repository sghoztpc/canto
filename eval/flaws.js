// Known faults, put into a good module on purpose, so the test set knows which check should catch each one.
// Pure: text in, text out. Each flaw breaks exactly one judged check of the course standard.

const LESSON = /^## Lesson /m;
const VIET = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđ]/i;

// A module -> {head, lessons: [text], tail}. Each lesson text starts with its "## Lesson" line. The tail is what
// follows the last lesson (module summary, practice, answer key, glossary): the answers often live there.
export function splitLessons(text) {
  const parts = String(text).split(/(?=^## Lesson )/m);
  const head = LESSON.test(parts[0]) ? '' : parts.shift();
  let tail = '';
  if (parts.length) {
    const last = parts.at(-1);
    const at = last.search(/^## (?!Lesson )/m);
    if (at > 0) { tail = last.slice(at); parts[parts.length - 1] = last.slice(0, at); }
  }
  return { head, lessons: parts, tail };
}
export const joinLessons = ({ head, lessons, tail = '' }) => head + lessons.join('') + tail;

// The opening of a module, the lessons numbered in `nums` ("3.1") in the module's order, and the module's tail.
export function pickLessons(text, nums) {
  const { head, lessons, tail } = splitLessons(text);
  const want = (l) => nums.some((n) => l.startsWith(`## Lesson ${n}`) && !/\d/.test(l.charAt(`## Lesson ${n}`.length)));
  const picked = lessons.filter(want);
  if (picked.length !== nums.length) throw new Error(`Found ${picked.length} of the lessons ${nums.join(', ')}.`);
  return joinLessons({ head, lessons: picked.map((l) => (l.endsWith('\n') ? l : `${l}\n`)), tail });
}

// The body of "### n. ..." in one lesson: [start of body, end of body], or null.
function sectionRange(lesson, n) {
  const h = new RegExp(`^### ${n}\\. [^\\n]*\\n`, 'm').exec(lesson);
  if (!h) return null;
  const start = h.index + h[0].length;
  const next = /^### \d+\. /m.exec(lesson.slice(start));
  return [start, next ? start + next.index : lesson.length];
}
export function replaceSection(lesson, n, make) {
  const r = sectionRange(lesson, n);
  if (!r) return lesson;
  const body = lesson.slice(r[0], r[1]);
  return lesson.slice(0, r[0]) + make(body).trim() + '\n\n' + lesson.slice(r[1]);
}

const firstSentences = (t, k) => (String(t).replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+/g) ?? [String(t).trim()]).slice(0, k).join(' ').trim();
const plainLines = (body) => body.split('\n').filter((l) => l.trim() && !/^\s*>/.test(l) && !/^```/.test(l));

// check id -> what it does to one lesson. Each one leaves the heading in place, so only the judged check
// (not the structure check C05) should fail.
export const FLAWS = {
  C16: { what: 'core explanation cut to about 250 characters', apply: (l) => replaceSection(l, 3, (b) => `${plainLines(b).join(' ').replace(/\s+/g, ' ').slice(0, 250).replace(/\s\S*$/, '')}.`) },
  C17: { what: 'worked examples removed', apply: (l) => replaceSection(l, 4, () => 'Work through the examples on the slides.') },
  C18: { what: 'one practice question, no answers', apply: (l) => replaceSection(l, 7, (b) => plainLines(b)[0] ?? '1. Explain the main idea of this lesson.') },
  C19: { what: 'visual aid removed', apply: (l) => replaceSection(l, 5, () => 'See the slides for a figure.') },
  C20: { what: 'one pitfall, no reason given', apply: (l) => replaceSection(l, 6, (b) => `- ${firstSentences((plainLines(b)[0] ?? 'Be careful.').replace(/^[-*\d.\s]+/, ''), 1).replace(/\*\*/g, '').split(/[:—–]/)[0].trim()}.`) },
  C21: { what: 'Vietnamese key terms removed', apply: (l) => l.replace(/\s*\(([^()\n]*)\)/g, (m, inner) => (VIET.test(inner) ? '' : m)).replace(/\s*\*\(([^()\n]*)\)\*/g, (m, inner) => (VIET.test(inner) ? '' : m)) },
};
export const FLAW_IDS = Object.keys(FLAWS);

// flawed: every flaw in the module's last lesson (C21 in every lesson, since one term is enough to pass it).
// thin: every flaw in every lesson. good: unchanged. Returns {variant: {text, expect: [check ids that must fail]}}.
export function variants(good) {
  const parts = splitLessons(good);
  const last = parts.lessons.length - 1;
  // The tail keeps its answers in `flawed` (only the last lesson is broken); `thin` has no tail at all.
  const flawed = {
    head: FLAWS.C21.apply(parts.head),
    lessons: parts.lessons.map((l, i) => FLAW_IDS.reduce((t, id) => (i === last || id === 'C21' ? FLAWS[id].apply(t) : t), l)),
    tail: FLAWS.C21.apply(parts.tail),
  };
  const thin = { head: FLAWS.C21.apply(parts.head), lessons: parts.lessons.map((l) => FLAW_IDS.reduce((t, id) => FLAWS[id].apply(t), l)), tail: '' };
  return {
    good: { text: good, expect: [] },
    flawed: { text: joinLessons(flawed), expect: FLAW_IDS },
    thin: { text: joinLessons(thin), expect: FLAW_IDS },
  };
}

// One run's verdicts -> the scores. rows: [{subject, heldOut, variant, expect, checks: [{id, status}]}].
//   caught      share of planted flaws that got a fail on the right check
//   falseFail   share of checks on the good modules that failed (the reviewer is wrong, or the standard is)
export function score(rows) {
  const part = (keep) => {
    let planted = 0; let caught = 0; let goodChecks = 0; let goodFails = 0;
    for (const r of rows.filter(keep)) {
      const status = new Map(r.checks.map((c) => [c.id, c.status]));
      if (r.variant === 'good') {
        for (const c of r.checks) { goodChecks++; if (c.status === 'fail') goodFails++; }
      } else {
        for (const id of r.expect) { planted++; if (status.get(id) === 'fail') caught++; }
      }
    }
    const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
    return { caught: pct(caught, planted), falseFail: pct(goodFails, goodChecks), planted, goodChecks };
  };
  return { open: part((r) => !r.heldOut), heldOut: part((r) => r.heldOut), all: part(() => true) };
}

// ---------------------------------------------------------------- repeated runs (pass@k and pass^k)
// The same module judged k times. rows: as in score(), plus `repeat` (0..k-1). Per (module, check) pair:
//   good modules   pass^k: the check passed in EVERY repeat (a good module must not be failed by luck)
//   flawed modules pass@k: the planted flaw was failed in AT LEAST ONE repeat
//   flip           the repeats did not all say the same (the judge is inconsistent on that pair)
// Errors and "uncertain" are not passes and not fails: an uncertain on a flawed module is a miss for that repeat.
export function scoreRepeats(rows) {
  const pairs = new Map(); // "subject|variant|check" -> {heldOut, variant, statuses: []}
  for (const r of rows) {
    const ids = r.variant === 'good' ? r.checks.map((c) => c.id) : r.expect;
    const status = new Map(r.checks.map((c) => [c.id, c.status]));
    for (const id of ids) {
      const key = `${r.subject}|${r.variant}|${id}`;
      if (!pairs.has(key)) pairs.set(key, { heldOut: !!r.heldOut, variant: r.variant, statuses: [] });
      pairs.get(key).statuses.push(status.get(id) ?? 'missing');
    }
  }
  const part = (keep) => {
    let good = 0; let goodStable = 0; let flaws = 0; let caughtAny = 0; let caughtFirst = 0; let all = 0; let flips = 0;
    for (const p of pairs.values()) {
      if (!keep(p)) continue;
      all++;
      if (new Set(p.statuses).size > 1) flips++;
      if (p.variant === 'good') { good++; if (p.statuses.every((s) => s === 'pass')) goodStable++; } else {
        flaws++;
        if (p.statuses.includes('fail')) caughtAny++;
        if (p.statuses[0] === 'fail') caughtFirst++;
      }
    }
    const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
    return { passK: pct(goodStable, good), caughtAtK: pct(caughtAny, flaws), caughtAt1: pct(caughtFirst, flaws), flip: pct(flips, all), pairs: all };
  };
  const k = rows.reduce((n, r) => Math.max(n, (r.repeat ?? 0) + 1), 1);
  return { k, open: part((p) => !p.heldOut), heldOut: part((p) => p.heldOut), all: part(() => true) };
}

// The change from the saved baseline: a list of lines for the numbers that got worse (higher is better except flip
// and falseFail). Returns [] when nothing got worse or there is no baseline.
export function againstBaseline(now, base) {
  if (!base?.scores) return [];
  const lines = [];
  const check = (label, a, b, higherIsBetter, slack = 3) => {
    if (a === null || a === undefined || b === null || b === undefined) return;
    const worse = higherIsBetter ? a < b - slack : a > b + slack;
    if (worse) lines.push(`${label}: ${a}% now, ${b}% at the baseline`);
  };
  for (const part of ['open', 'heldOut']) {
    check(`${part} flaws caught`, now[part]?.caught, base.scores[part]?.caught, true);
    check(`${part} good checks wrongly failed`, now[part]?.falseFail, base.scores[part]?.falseFail, false);
  }
  return lines;
}
