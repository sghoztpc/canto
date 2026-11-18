import test from 'node:test';
import assert from 'node:assert/strict';
import { markdown } from '../public/markdown.js';
import { chartSvg, niceTicks, readChart } from '../public/charts.js';

test('a markdown table is drawn as a table, with alignment and escaping', () => {
  const html = markdown('Scores:\n| Name | Score |\n|:-----|------:|\n| An | 9 |\n| <b>x</b> | 7 |\n\nAfter.');
  assert.match(html, /<p>Scores:<\/p><div class="md-table"><table>/);
  assert.match(html, /<th style="text-align:right">Score<\/th>/);
  assert.match(html, /<td>&lt;b&gt;x&lt;\/b&gt;<\/td>/);
  assert.match(html, /<\/table><\/div><p>After\.<\/p>/);
});

test('a line with a pipe but no divider stays text', () => {
  assert.equal(markdown('a | b'), '<p>a | b</p>');
});

test('a chart block is drawn as SVG; a broken one stays code', () => {
  const block = '```chart\n{"type":"bar","title":"T","labels":["A","B"],"series":[{"name":"S","data":[3,5]}]}\n```';
  const html = markdown(block);
  assert.match(html, /<figure class="md-chart"><figcaption>T<\/figcaption><svg/);
  assert.equal((html.match(/<rect /g) || []).length, 2);
  assert.match(markdown('```chart\n{oops\n```'), /<pre><code>\{oops<\/code><\/pre>/);
  // While it is still arriving (no closing fence), it shows as code.
  assert.match(markdown('```chart\n{"type":"bar"'), /<pre>/);
});

test('chart text is escaped and every type draws', () => {
  for (const type of ['bar', 'hbar', 'line', 'pie']) {
    const svg = chartSvg(JSON.stringify({ type, title: '<script>', labels: ['<i>', 'b', 'c'], series: [{ name: 'x', data: [1, 2, 3] }, { name: 'y', data: [2, -1, 4] }] }));
    assert.ok(svg, type);
    assert.ok(!svg.includes('<script>') && !svg.includes('<i>'), type);
  }
  assert.equal(readChart('{"series":[]}'), null);
});

test('ticks are round and cover the data', () => {
  assert.deepEqual(niceTicks(0, 87), [0, 20, 40, 60, 80, 100]);
  const t = niceTicks(-3, 12);
  assert.ok(t[0] <= -3 && t.at(-1) >= 12);
});
