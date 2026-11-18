// Charts a model writes as a ```chart block of JSON, drawn as SVG with no library:
//   { "type": "bar", "title": "Sales", "labels": ["Q1", "Q2"],
//     "series": [{ "name": "2025", "data": [3, 5] }], "unit": "k" }
// type is bar, hbar (horizontal bars), line or pie. Every text is escaped, so a chart can't
// inject markup. Returns the SVG's HTML, or null when the JSON can't be drawn.

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Distinct on both dark and light wallpapers; series keep their colour in every chart.
export const PALETTE = ['#6ea8fe', '#f2b45a', '#7bd88f', '#f27a8a', '#b89cf7', '#4fd1c5', '#e88c4f', '#a3b1c2'];
const TYPES = new Set(['bar', 'hbar', 'line', 'pie']);

const fmt = (n, unit = '') => {
  const abs = Math.abs(n);
  const text = abs >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : abs >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : abs >= 1e4 ? `${+(n / 1e3).toFixed(1)}k` : `${+n.toFixed(2)}`;
  return `${text}${unit}`;
};

// About 5 round ticks from min to max (min is 0 unless the data goes below it).
export function niceTicks(min, max, count = 5) {
  if (min === max) max = min + 1;
  const raw = (max - min) / count;
  const step10 = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * step10).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return ticks;
}

// The chart's JSON checked and tidied, or null.
export function readChart(text) {
  let spec;
  try { spec = JSON.parse(text); } catch { return null; }
  if (!spec || typeof spec !== 'object') return null;
  const type = TYPES.has(spec.type) ? spec.type : 'bar';
  let labels = Array.isArray(spec.labels) ? spec.labels.map(String) : null;
  let series = Array.isArray(spec.series) ? spec.series : Array.isArray(spec.data) ? [{ name: spec.title ?? '', data: spec.data }] : null;
  if (!series?.length) return null;
  series = series.slice(0, PALETTE.length).map((s, i) => ({
    name: String(s?.name ?? `Series ${i + 1}`),
    data: (Array.isArray(s?.data) ? s.data : []).map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0)),
  }));
  const length = Math.max(...series.map((s) => s.data.length));
  if (!length) return null;
  labels = Array.from({ length }, (_, i) => labels?.[i] ?? `${i + 1}`);
  return { type, title: spec.title ? String(spec.title) : '', unit: spec.unit ? String(spec.unit) : '', labels, series };
}

function legend(series, y) {
  if (series.length < 2) return '';
  let x = 0;
  return series.map((s, i) => {
    const item = `<g transform="translate(${x},${y})"><rect width="10" height="10" rx="2" fill="${PALETTE[i]}"/><text x="15" y="9" class="ch-label">${escapeHtml(s.name)}</text></g>`;
    x += 28 + s.name.length * 6.5;
    return item;
  }).join('');
}

function pie(c) {
  const values = c.series[0].data.map((v) => Math.max(0, v));
  const total = values.reduce((a, b) => a + b, 0) || 1;
  const cx = 110, cy = 110, r = 90;
  let angle = -Math.PI / 2;
  const slices = values.map((v, i) => {
    const sweep = (v / total) * Math.PI * 2;
    const a2 = angle + sweep;
    const big = sweep > Math.PI ? 1 : 0;
    const p = (a) => `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
    const shape = values.filter((x) => x > 0).length === 1 && v > 0
      ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${PALETTE[i % PALETTE.length]}"/>`
      : `<path d="M${cx},${cy} L${p(angle)} A${r},${r} 0 ${big} 1 ${p(a2)} Z" fill="${PALETTE[i % PALETTE.length]}" stroke="var(--chart-bg, #0000)" stroke-width="1.5"/>`;
    angle = a2;
    return `<g>${shape}<title>${escapeHtml(c.labels[i])}: ${fmt(v, c.unit)} (${Math.round((v / total) * 100)}%)</title></g>`;
  }).join('');
  const keys = c.labels.map((label, i) => `<g transform="translate(240,${20 + i * 20})"><rect width="10" height="10" rx="2" fill="${PALETTE[i % PALETTE.length]}"/><text x="16" y="9" class="ch-label">${escapeHtml(label)} · ${Math.round((values[i] / total) * 100)}%</text></g>`).join('');
  const height = Math.max(220, 30 + c.labels.length * 20);
  return { body: slices + keys, width: 440, height };
}

function axes(c) {
  const all = c.series.flatMap((s) => s.data);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
  return { ticks, lo: ticks[0], hi: ticks.at(-1) };
}

function columns(c, horizontal) {
  const { ticks, lo, hi } = axes(c);
  const tu = c.unit.trim().length <= 3 ? c.unit : ''; // Short units on the ticks; long ones in the caption.
  const n = c.labels.length, k = c.series.length;
  if (horizontal) {
    const labelW = Math.min(160, 12 + Math.max(...c.labels.map((l) => l.length)) * 6.5);
    const band = 26 + (k - 1) * 12, plotW = 380, width = labelW + plotW + 20, height = n * band + 30;
    const x = (v) => labelW + ((v - lo) / (hi - lo)) * plotW;
    const grid = ticks.map((t) => `<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="${n * band}" class="ch-grid"/><text x="${x(t)}" y="${n * band + 16}" text-anchor="middle" class="ch-tick">${fmt(t, tu)}</text>`).join('');
    const bars = c.labels.map((label, i) => {
      const barH = (band - 8) / k;
      const rows = c.series.map((s, j) => {
        const v = s.data[i] ?? 0, x0 = x(Math.min(0, v)), w = Math.abs(x(v) - x(0));
        return `<rect x="${x0}" y="${i * band + 4 + j * barH}" width="${Math.max(w, 0.5)}" height="${Math.max(barH - 2, 2)}" rx="2" fill="${PALETTE[j]}"><title>${escapeHtml(label)}${k > 1 ? ` · ${escapeHtml(s.name)}` : ''}: ${fmt(v, c.unit)}</title></rect>`;
      }).join('');
      return `<text x="${labelW - 8}" y="${i * band + band / 2 + 4}" text-anchor="end" class="ch-label">${escapeHtml(label)}</text>${rows}`;
    }).join('');
    return { body: grid + bars + legend(c.series, height + 4), width, height: height + (k > 1 ? 22 : 0) };
  }
  const left = 14 + Math.max(...ticks.map((t) => fmt(t, tu).length)) * 6.6, plotW = Math.max(300, Math.min(560, n * (14 + k * 14))), plotH = 200, width = left + plotW + 12;
  const y = (v) => plotH - ((v - lo) / (hi - lo)) * plotH;
  const step = plotW / n;
  const grid = ticks.map((t) => `<line x1="${left}" x2="${left + plotW}" y1="${y(t)}" y2="${y(t)}" class="ch-grid"/><text x="${left - 6}" y="${y(t) + 4}" text-anchor="end" class="ch-tick">${fmt(t, tu)}</text>`).join('');
  const every = Math.ceil(n / Math.floor(plotW / 48)); // Leave labels out rather than overlap them.
  const xLabels = c.labels.map((l, i) => (i % every ? '' : `<text x="${left + step * i + step / 2}" y="${plotH + 16}" text-anchor="middle" class="ch-tick">${escapeHtml(l.length > 12 ? `${l.slice(0, 11)}…` : l)}</text>`)).join('');
  let marks;
  if (c.type === 'line') {
    marks = c.series.map((s, j) => {
      const pts = s.data.map((v, i) => [left + step * i + step / 2, y(v)]);
      const dots = pts.map(([px, py], i) => `<circle cx="${px}" cy="${py}" r="3" fill="${PALETTE[j]}"><title>${escapeHtml(c.labels[i])}${k > 1 ? ` · ${escapeHtml(s.name)}` : ''}: ${fmt(s.data[i], c.unit)}</title></circle>`).join('');
      return `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${PALETTE[j]}" stroke-width="2" stroke-linejoin="round"/>${dots}`;
    }).join('');
  } else {
    const barW = (step * 0.75) / k;
    marks = c.labels.map((label, i) => c.series.map((s, j) => {
      const v = s.data[i] ?? 0, top = y(Math.max(0, v)), h = Math.abs(y(v) - y(0));
      return `<rect x="${left + step * i + step * 0.125 + j * barW}" y="${top}" width="${Math.max(barW - 2, 2)}" height="${Math.max(h, 0.5)}" rx="2" fill="${PALETTE[j]}"><title>${escapeHtml(label)}${k > 1 ? ` · ${escapeHtml(s.name)}` : ''}: ${fmt(v, c.unit)}</title></rect>`;
    }).join('')).join('');
  }
  const base = `<line x1="${left}" x2="${left + plotW}" y1="${y(0)}" y2="${y(0)}" class="ch-axis"/>`;
  return { body: grid + marks + base + xLabels + legend(c.series, plotH + 30), width, height: plotH + (k > 1 ? 48 : 24) };
}

export function chartSvg(text) {
  const c = readChart(text);
  if (!c) return null;
  const { body, width, height } = c.type === 'pie' ? pie(c) : columns(c, c.type === 'hbar');
  const label = c.title || `${c.type} chart`;
  const longUnit = c.type !== 'pie' && c.unit.trim().length > 3 ? ` <span class="ch-unit">(${escapeHtml(c.unit.trim())})</span>` : '';
  return `<figure class="md-chart">${c.title || longUnit ? `<figcaption>${escapeHtml(c.title)}${longUnit}</figcaption>` : ''}<svg viewBox="-4 -6 ${width + 8} ${height + 12}" width="${width + 8}" role="img" aria-label="${escapeHtml(label)}">${body}</svg></figure>`;
}
