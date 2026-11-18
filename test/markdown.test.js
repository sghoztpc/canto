import test from 'node:test';
import assert from 'node:assert/strict';
import { markdown } from '../public/markdown.js';

test('blank lines between items keep one numbered list', () => {
  assert.equal(markdown('1. one\n\n2. two\n\n3. three'), '<ol><li>one</li><li>two</li><li>three</li></ol>');
});

test('indented bullets become a sub-list, not more numbers', () => {
  assert.equal(
    markdown('1. first\n\n2. **Convert back:**\n   - p = 5\n   - p = 11\n\n3. third'),
    '<ol><li>first</li><li><strong>Convert back:</strong><ul><li>p = 5</li><li>p = 11</li></ul></li><li>third</li></ol>',
  );
});

test('a numbered sub-list keeps its own numbers', () => {
  assert.equal(markdown('1. a\n   1. x\n   2. y\n2. b'), '<ol><li>a<ol><li>x</li><li>y</li></ol></li><li>b</li></ol>');
});

test('a list broken by a paragraph carries on from its number', () => {
  assert.equal(markdown('1. one\n\nA note.\n\n2. two'), '<ol><li>one</li></ol><p>A note.</p><ol start="2"><li>two</li></ol>');
});

test('an indented line continues its item', () => {
  assert.equal(markdown('1. **Title**\n   more detail\n2. next'), '<ol><li><strong>Title</strong><br>more detail</li><li>next</li></ol>');
});

test('text after a list ends it, and a different kind of list starts fresh', () => {
  assert.equal(markdown('- a\n- b\n\nDone.'), '<ul><li>a</li><li>b</li></ul><p>Done.</p>');
  assert.equal(markdown('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>');
});

test('nesting returns to the right level', () => {
  assert.equal(markdown('- a\n  - b\n    - c\n  - d\n- e'), '<ul><li>a<ul><li>b<ul><li>c</li></ul></li><li>d</li></ul></li><li>e</li></ul>');
});

test('the rest of the markdown still works', () => {
  assert.equal(markdown('# Head\n\nline one\nline two\n\n```\n1. not a list\n```'), '<h3>Head</h3><p>line one<br>line two</p><pre><code>1. not a list</code></pre>');
  assert.equal(markdown('**bold** at the start'), '<p><strong>bold</strong> at the start</p>');
  assert.equal(markdown('*em* at the start'), '<p><em>em</em> at the start</p>');
});

test('list text and numbers cannot inject markup', () => {
  assert.equal(markdown('1. <img src=x onerror=alert(1)>'), '<ol><li>&lt;img src=x onerror=alert(1)&gt;</li></ol>');
  assert.doesNotMatch(markdown('- a\n  <script>alert(1)</script>'), /<script>/);
  assert.equal(markdown('5. five'), '<ol start="5"><li>five</li></ol>');
});

test('half-written text while streaming does not break', () => {
  assert.equal(markdown('1. '), '<ol><li></li></ol>');
  assert.equal(markdown('1. one\n\n'), '<ol><li>one</li></ol>');
  assert.equal(markdown('1. one\n\n2'), '<ol><li>one</li></ol><p>2</p>');
  assert.equal(markdown(''), '');
});
