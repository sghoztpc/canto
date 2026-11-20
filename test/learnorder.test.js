import test from 'node:test';
import assert from 'node:assert/strict';
import { recordOutcome, average, learnedOrder, orderNote, KEEP } from '../lib/learnorder.js';
import { deadEntries } from '../lib/team.js';

const r = (provider, model) => ({ provider, model, entry: `${provider}:${model}` });
const rank = (p, m) => ({ 'codex:astra': 3, 'codex:sol': 2, 'api-x:tiny': 1 })[`${p}:${m}`] ?? 2;
const scoresOf = (rates) => Object.fromEntries(Object.entries(rates).map(([m, list]) => [m, list.map((rate, i) => ({ at: i, rate }))]));

test('recordOutcome keeps the last results per model, once per model a round', () => {
  let s = {};
  for (let i = 0; i < KEEP + 5; i++) s = recordOutcome(s, ['codex:sol', 'codex:sol'], i / 100, i);
  assert.equal(s['codex:sol'].length, KEEP);
  assert.equal(s['codex:sol'][0].at, 5);
  assert.equal(average({ a: [{ rate: 1 }, { rate: 0 }] }, 'a'), null); // fewer than 3 results
});

test('a bigger or equal model with clearly better results moves up; a smaller one never does', () => {
  const ready = [r('codex', 'sol'), r('codex', 'astra'), r('claude', 'opus')];
  const up = learnedOrder(ready, scoresOf({ 'codex:sol': [0.5, 0.5, 0.5], 'codex:astra': [0.8, 0.8, 0.8] }), rank);
  assert.deepEqual(up.order.map((x) => x.model), ['astra', 'sol', 'opus']);
  assert.equal(up.moved[0].up, 'codex:astra');
  assert.match(orderNote(up.moved), /codex:astra \(80% of checks passed\) now goes before codex:sol \(50%\)/);
  // The smaller model does better, but it may not go ahead of a bigger one.
  const small = learnedOrder([r('codex', 'sol'), r('api-x', 'tiny')], scoresOf({ 'codex:sol': [0.2, 0.2, 0.2], 'api-x:tiny': [0.9, 0.9, 0.9] }), rank);
  assert.deepEqual(small.order.map((x) => x.model), ['sol', 'tiny']);
  assert.deepEqual(small.moved, []);
});

test('Claude stays last, small leads and unknown models keep the user order', () => {
  const ready = [r('codex', 'sol'), r('claude', 'opus')];
  assert.deepEqual(learnedOrder(ready, scoresOf({ 'codex:sol': [0, 0, 0], 'claude:opus': [1, 1, 1] }), rank).order.map((x) => x.provider), ['codex', 'claude']);
  const close = learnedOrder([r('codex', 'sol'), r('codex', 'astra')], scoresOf({ 'codex:sol': [0.5, 0.5, 0.5], 'codex:astra': [0.53, 0.53, 0.53] }), rank);
  assert.deepEqual(close.moved, []);
  const unknown = learnedOrder([r('codex', 'sol'), r('codex', 'astra')], scoresOf({ 'codex:astra': [1, 1, 1] }), rank);
  assert.deepEqual(unknown.moved, []);
  assert.equal(orderNote([]), '');
});

test('deadEntries: an entry whose model the provider no longer lists; providers that are down say nothing', () => {
  const lists = { 'team.light': ['api-llm7:gone-model', 'api-llm7:gpt-oss:20b', 'omniroute:auto'], 'roles.writer': ['codex:gpt-6.2-sol@high', 'codex:gpt-5-old@high'], 'team.heavy': ['api-ovh:x'] };
  const status = {
    'api-llm7': { available: true, models: ['gpt-oss:20b'] },
    codex: { available: true, models: ['gpt-6.2-sol'] },
    omniroute: { available: true, models: ['a'] },
    'api-ovh': { available: false },
  };
  assert.deepEqual(deadEntries(lists, status), [
    { list: 'team.light', entry: 'api-llm7:gone-model' },
    { list: 'roles.writer', entry: 'codex:gpt-5-old@high' },
  ]);
});
