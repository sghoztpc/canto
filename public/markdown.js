// A safe subset of markdown for what models write. Everything is escaped first, so nothing a
// model returns can inject markup.
import { chartSvg } from './charts.js';

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const inline = (s) => escapeHtml(s)
  .replace(/`([^`\n]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');

const ITEM = /^\s*([-*]|\d+\.)\s+(.*)$/;
const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;
const isOrdered = (marker) => /\d/.test(marker);

// Reads one list starting at lines[start], and returns its HTML and the line after it.
// Models often put blank lines between items, and those don't end the list. Deeper lines
// belong to the item above: a marked one starts a sub-list, and any other continues the item.
function parseList(lines, start) {
  const indent = indentOf(lines[start]);
  const [, firstMarker] = lines[start].match(ITEM);
  const ordered = isOrdered(firstMarker);
  const items = [];
  let i = start;
  for (;;) {
    let next = i;
    while (next < lines.length && !lines[next].trim()) next++;
    if (next >= lines.length) break;
    const line = lines[next];
    const width = indentOf(line);
    const match = line.match(ITEM);
    if (match && width > indent && items.length) {
      const nested = parseList(lines, next);
      items[items.length - 1] += nested.html;
      i = nested.end;
    } else if (match && width === indent && isOrdered(match[1]) === ordered) {
      items.push(inline(match[2]));
      i = next + 1;
    } else if (!match && width > indent && items.length && !line.trimStart().startsWith('```')) {
      items[items.length - 1] += `<br>${inline(line.trim())}`;
      i = next + 1;
    } else {
      break;
    }
  }
  const tag = ordered ? 'ol' : 'ul';
  // A list broken up by other text carries on from its own number.
  const first = ordered ? parseInt(firstMarker, 10) : 1;
  const opening = first === 1 ? `<${tag}>` : `<${tag} start="${first}">`;
  return { html: `${opening}${items.map((item) => `<li>${item}</li>`).join('')}</${tag}>`, end: i };
}

// Tables as models write them (GitHub style):
//   | Name | Score |
//   |:-----|------:|
//   | An   | 9     |
// The second line sets each column's alignment. Pipes at the ends are optional.
const cells = (line) => {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
};
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const isTableStart = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && DIVIDER.test(lines[i + 1]) && lines[i + 1].includes('-');

function parseTable(lines, start) {
  const head = cells(lines[start]);
  const align = cells(lines[start + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
  const style = (j) => (align[j] ? ` style="text-align:${align[j]}"` : '');
  const rows = [];
  let i = start + 2;
  for (; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
  const cols = head.length;
  const th = head.map((c, j) => `<th${style(j)}>${inline(c)}</th>`).join('');
  const tb = rows.map((r) => `<tr>${Array.from({ length: cols }, (_, j) => `<td${style(j)}>${inline(r[j] ?? '')}</td>`).join('')}</tr>`).join('');
  // The wrapper scrolls sideways, so a wide table never pushes the chat wider.
  return { html: `<div class="md-table"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`, end: i };
}

export function markdown(source) {
  const out = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim().toLowerCase();
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      // A chart block is drawn; one that can't be read (or is still arriving) shows as code.
      const chart = lang === 'chart' && i < lines.length ? chartSvg(code.join('\n')) : null;
      const pre = `<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`;
      // A finished mermaid block: shown as code until public/diagrams.js draws it.
      if (lang === 'mermaid' && i < lines.length) out.push(`<div class="md-mermaid" data-src="${escapeHtml(code.join('\n'))}">${pre}</div>`);
      else out.push(chart ?? pre);
    } else if (isTableStart(lines, i)) {
      const table = parseTable(lines, i);
      out.push(table.html);
      i = table.end - 1;
    } else if (/^#{1,4}\s/.test(line)) {
      out.push(`<h3>${inline(line.replace(/^#+\s/, ''))}</h3>`);
    } else if (ITEM.test(line)) {
      const list = parseList(lines, i);
      out.push(list.html);
      i = list.end - 1;
    } else if (line.trim()) {
      const para = [line];
      while (i + 1 < lines.length && lines[i + 1].trim() && !isTableStart(lines, i + 1) && !/^(```|#{1,4}\s|\s*([-*]|\d+\.)\s)/.test(lines[i + 1])) para.push(lines[++i]);
      out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    }
  }
  return out.join('');
}
