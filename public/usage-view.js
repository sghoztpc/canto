// The parts of the usage display, shared by the title bar bubble, its hover panel and the Usage
// page in Settings: two rings, a limit with its bar and pace tick, a chart, and the context line.
// Built with textContent only. The maths is in pace.js.

import { chartPoints, countdown, forecast, forecastText, pace, ringLevel, windowLength } from './pace.js';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}

// A ring that fills clockwise from the top. Without a figure it is only the empty track.
function ring(radius, percent) {
  const c = 2 * Math.PI * radius;
  const shown = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return [
    svg('circle', { class: 'ring-track', cx: 14, cy: 14, r: radius }),
    svg('circle', {
      class: `ring-arc ${ringLevel(percent)}`, cx: 14, cy: 14, r: radius,
      'stroke-dasharray': `${((c * shown) / 100).toFixed(2)} ${c.toFixed(2)}`, transform: 'rotate(-90 14 14)',
    }),
  ];
}

// The bubble: the 5-hour limit on the outside, the weekly limit inside. Each ring turns yellow at
// 70% and red at 85%. A limit that has reset since is empty.
export function usageBubble(windows) {
  const percentOf = (id) => {
    const w = windows.find((x) => x.id === id);
    return w && !w.expired ? w.percent : w ? 0 : NaN;
  };
  const node = svg('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true', class: 'usage-rings' }, ...ring(11, percentOf('five_hour')), ...ring(6, percentOf('seven_day')));
  return node;
}

// A bar with a tick where you "should" be by now.
function limitBar(label, percent, paced) {
  const fill = el('div', { className: `lim-fill ${ringLevel(percent)}` });
  fill.style.width = `${Math.min(100, percent)}%`;
  const track = el('div', { className: 'lim-track' }, fill);
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', label);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(percent));
  if (paced !== null && paced !== undefined) {
    const tick = el('span', { className: 'lim-tick', title: `Pace: ${Math.round(paced * 100)}% of this window has passed` });
    tick.style.left = `${paced * 100}%`;
    track.append(tick);
  }
  return track;
}

// Usage so far in the current window, against a dashed line for an even pace.
function chart(w, samples, now, length) {
  const data = chartPoints(samples, w.id, w.percent, w.resetsAt, length, now);
  const W = 240;
  const H = 56;
  const at = (p) => `${(p.x * W).toFixed(1)},${((1 - p.y) * H).toFixed(1)}`;
  const node = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lim-chart', role: 'img', preserveAspectRatio: 'none' },
    svg('rect', { class: 'chart-frame', x: 0.5, y: 0.5, width: W - 1, height: H - 1 }),
    svg('polyline', { class: 'chart-pace', points: data.pace.map(at).join(' ') }),
    svg('polyline', { class: `chart-line ${ringLevel(w.percent)}`, points: data.points.map(at).join(' ') }));
  node.setAttribute('aria-label', `${w.label}: ${w.percent}% used so far in this window, with a dashed line for an even pace.`);
  return node;
}

// One limit: its name and figure, the bar with the pace tick, the reset countdown, the forecast
// and the chart.
export function limitCard(w, { samples = [], now = Date.now() } = {}) {
  const length = windowLength(w.id);
  const live = !w.expired && !!w.resetsAt;
  const paced = live ? pace(w.resetsAt, length, now) : null;
  const card = el('div', { className: 'lim' },
    el('div', { className: 'lim-head' }, el('span', { className: 'set-label', textContent: w.label }), el('span', { className: `lim-num ${ringLevel(w.percent)}`, textContent: `${w.percent}%` })),
    limitBar(w.label, w.percent, paced),
    el('div', { className: 'set-desc', textContent: w.expired ? 'Has reset since this was last checked.' : w.resetsAt ? `Resets in ${countdown(w.resetsAt, now)}` : '' }));
  if (live && length) {
    const text = forecastText(forecast(w.percent, w.resetsAt, length, now));
    if (text) card.append(el('div', { className: 'set-desc lim-forecast', textContent: text }));
    card.append(chart(w, samples, now, length));
  }
  return card;
}

// How full the current chat's context is. `info` is { percent, tokens, size, basis }, null with no
// chat, or undefined while it is being measured.
export function contextCard(info) {
  const head = el('div', { className: 'lim-head' }, el('span', { className: 'set-label', textContent: 'This chat\'s context' }));
  if (info === undefined) return el('div', { className: 'lim' }, head, el('div', { className: 'set-desc', textContent: 'Measuring…' }));
  if (!info) return el('div', { className: 'lim' }, head, el('div', { className: 'set-desc', textContent: 'Open a chat to see how full its context is.' }));
  head.append(el('span', { className: `lim-num ${ringLevel(info.percent)}`, textContent: `${info.percent}%` }));
  return el('div', { className: 'lim' }, head, limitBar('Context', info.percent, null),
    el('div', { className: 'set-desc', textContent: `About ${info.tokens.toLocaleString()} of ${info.size.toLocaleString()} tokens. ${info.basis}` }));
}

// Models resting after a rate limit or an empty balance (server: lib/cooldowns.js). Shown only
// when there are some. "api-deepseek:*" means the whole provider.
export function restingCard(resting = [], now = Date.now()) {
  const live = resting.filter((r) => r.until > now);
  if (!live.length) return null;
  const name = (key) => {
    const [provider, ...rest] = key.split(':');
    const model = rest.join(':');
    const who = provider.replace(/^api-/, '').replace(/^\w/, (c) => c.toUpperCase());
    return model === '*' ? `${who} (all models)` : `${who} · ${model}`;
  };
  const left = (until) => { const m = Math.ceil((until - now) / 60_000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  return el('div', { className: 'lim' },
    el('div', { className: 'lim-head' }, el('span', { className: 'set-label', textContent: 'Resting models' })),
    ...live.map((r) => el('div', { className: 'set-desc', textContent: `${name(r.key)}: ${r.why}, back in ${left(r.until)}` })),
    el('div', { className: 'set-desc', textContent: 'Auto and the agents use the next model on their list meanwhile.' }));
}

const shortNum = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}k` : String(n));

// Compact glanceable tile for one Claude window in the hover panel (ADHD-friendly: big %, 1 short sub-line).
function compactLimitTile(w, now) {
  const length = windowLength(w.id);
  const live = !w.expired && !!w.resetsAt;
  const paced = live ? pace(w.resetsAt, length, now) : null;
  const shortLabel = w.id === 'five_hour' ? '5h session' : w.id === 'seven_day' ? 'Weekly' : w.label;
  const pct = w.expired ? 0 : w.percent;
  const level = ringLevel(pct);
  const fText = live && length ? forecastText(forecast(w.percent, w.resetsAt, length, now)) : '';
  const sub = w.expired ? 'Reset · ready' : w.resetsAt ? `${countdown(w.resetsAt, now)} left` : 'Ready';
  const tile = el('div', { className: `lim-tile ${level}`, title: [w.label, sub, fText].filter(Boolean).join('\n') },
    el('div', { className: 'lim-head' },
      el('span', { className: 'lim-tile-name', textContent: shortLabel }),
      el('span', { className: `lim-num ${level}`, textContent: `${pct}%` })),
    limitBar(w.label, pct, paced),
    el('div', { className: 'lim-sub', textContent: sub }));
  if (fText && /run out/i.test(fText)) {
    const outTime = fText.match(/around\s+([^.]+)/i)?.[1]?.trim();
    if (outTime) tile.append(el('div', { className: 'lim-sub warn', textContent: `Out ~${outTime}` }));
  }
  return tile;
}

// Compact 1-line context bar for the hover panel; full explanation stays in the tooltip.
function compactContextCard(info) {
  if (info === undefined) {
    return el('div', { className: 'lim lim-compact' },
      el('div', { className: 'lim-head' }, el('span', { className: 'set-label', textContent: 'Context' }), el('span', { className: 'lim-sub', textContent: 'Measuring…' })));
  }
  if (!info) {
    return el('div', { className: 'lim lim-compact' },
      el('div', { className: 'lim-head' }, el('span', { className: 'set-label', textContent: 'Context' }), el('span', { className: 'lim-sub', textContent: 'No chat open' })));
  }
  const level = ringLevel(info.percent);
  const tip = `About ${info.tokens.toLocaleString()} of ${info.size.toLocaleString()} tokens. ${info.basis}`;
  return el('div', { className: 'lim lim-compact', title: tip },
    el('div', { className: 'lim-head' },
      el('span', { className: 'set-label', textContent: 'Context' }),
      el('span', { className: `lim-num ${level}`, textContent: `${info.percent}% · ${shortNum(info.tokens)} / ${shortNum(info.size)}` })),
    limitBar('Context', info.percent, null));
}

// The models other than Claude (server: lib/providerusage.js): OmniRoute's own quota per
// account, direct Antigravity, DeepSeek's balance, and the rate limits providers report.
export function providersCard(list = [], now = Date.now()) {
  if (!list?.length) return null;
  const until = (at) => {
    if (!at || at <= now) return '';
    const m = Math.ceil((at - now) / 60_000);
    return m >= 60 ? `, resets in ${Math.floor(m / 60)} h ${m % 60} min` : `, resets in ${m} min`;
  };
  const pctLeft = (l) => (l.total ? 100 - (l.used / l.total) * 100 : 100);
  const rows = list.map((p) => {
    const limited = (p.lines ?? []).filter((l) => l.total).sort((a, b) => (a.left ?? pctLeft(a)) - (b.left ?? pctLeft(b)));
    const tight = limited[0];
    const usedPct = tight ? Math.min(100, Math.max(0, Math.round(100 - (tight.left ?? pctLeft(tight))))) : null;
    let status;
    if (p.exhausted) status = 'used up';
    else if (usedPct !== null) status = `${usedPct}%`;
    else if (p.balance) status = p.balance;
    else if (p.requests !== undefined) status = `${p.requests} today`;
    else status = p.status ?? '';
    const level = p.exhausted ? 'high' : usedPct !== null ? ringLevel(usedPct) : '';
    const tip = [...limited.map((l) => `${l.label}: ${l.total - l.used} of ${l.total} left (${Math.round(100 - (l.left ?? pctLeft(l)))}% used)${until(l.resetAt)}`), p.note].filter(Boolean).join('\n');
    const row = el('div', { className: 'prov-row', title: tip },
      el('div', { className: 'prov-top' },
        el('span', { className: 'prov-name', textContent: p.name }),
        ...(p.tag ? [el('span', { className: 'prov-tag', textContent: p.tag })] : []),
        el('span', { className: `prov-left ${level}${p.exhausted ? ' red' : ''}`, textContent: status })));
    if (tight) row.append(limitBar(tight.label, usedPct, null));
    return row;
  });
  return el('div', { className: 'lim lim-compact' }, el('div', { className: 'lim-head' }, el('span', { className: 'set-label', textContent: 'Models' })), ...rows);
}

// The hover panel: compact 2-column Claude summary, optional collapsible pace chart, resting models,
// other providers (including Antigravity), and a 1-line context bar.
export function usagePanel({ usage, samples, context, now = Date.now() }) {
  const windows = (usage?.claude?.windows ?? []).filter((w) => w.id === 'five_hour' || w.id === 'seven_day');
  const weekly = windows.find((w) => w.id === 'seven_day' && !w.expired && w.resetsAt);
  const top = windows.length
    ? el('div', { className: 'lim lim-compact' },
      el('div', { className: 'lim-grid' }, ...windows.map((w) => compactLimitTile(w, now))),
      ...(weekly ? [el('details', { className: 'lim-more' },
        el('summary', { textContent: 'Pace chart' }),
        chart(weekly, samples, now, windowLength(weekly.id)))] : []))
    : el('p', { className: 'set-desc', textContent: 'No Claude figures yet — send a message to check.' });

  return el('div', { className: 'usage-panel-body' },
    top,
    ...[restingCard(usage?.resting, now), providersCard(usage?.providers, now)].filter(Boolean),
    compactContextCard(context));
}
