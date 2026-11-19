import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ROLES, ROLE_NAMES, cleanRoles, roleReady, planWriter, nextInRole, noModelNotice } from '../lib/roles.js';
import { DEFAULT_TEAM } from '../lib/team.js';
import { DEFAULT_CREWS } from '../lib/crew.js';
import { DEFAULT_SETTINGS, mergeSettings } from '../lib/settings.js';

const themeIds = new Set(['ember']);
const up = (...models) => ({ available: true, models, defaultModel: models[0] });
const status = {
  codex: up('gpt-6.2-sol', 'gpt-6.2-astra'),
  claude: up('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'),
  'api-groq': up('openai/gpt-oss-120b'),
};

test('the defaults use ids the team lists already use, and the free reading crew for extractors', () => {
  assert.deepEqual(DEFAULT_ROLES.writer, ['codex:gpt-6.2-sol@high', 'codex:gpt-6.2-astra@high', 'claude:claude-opus-5-5']);
  assert.deepEqual(DEFAULT_ROLES.reviewer, ['codex:gpt-6.2-astra@xhigh', 'claude:claude-opus-5-5']);
  assert.deepEqual(DEFAULT_ROLES.extractor, DEFAULT_CREWS.reading);
  for (const id of ['codex:gpt-6.2-astra', 'claude:claude-opus-5-5']) assert.ok(DEFAULT_TEAM.heavy.includes(id), `${id} is on the heavy list`);
  assert.deepEqual(ROLE_NAMES, ['writer', 'reviewer', 'extractor']);
});

test('settings carry roles with the defaults, and PATCH-style changes are cleaned', () => {
  assert.deepEqual(DEFAULT_SETTINGS.roles, DEFAULT_ROLES);
  const base = mergeSettings({}, {}, themeIds);
  assert.deepEqual(base.roles, DEFAULT_ROLES);
  const changed = mergeSettings(base, { roles: { writer: ['claude:claude-opus-5-5', 'bad entry', 'codex:gpt-6.2-sol@high', 'claude:claude-opus-5-5'], extra: ['x:y'], reviewer: 'nope', extractor: [] } }, themeIds);
  assert.deepEqual(changed.roles.writer, ['codex:gpt-6.2-sol@high', 'claude:claude-opus-5-5']); // Junk and repeats dropped; Claude moved last.
  assert.deepEqual(changed.roles.reviewer, DEFAULT_ROLES.reviewer); // Not a list: the default.
  assert.deepEqual(changed.roles.extractor, DEFAULT_ROLES.extractor); // Empty: the default, so a job can always find a model.
  assert.ok(!('extra' in changed.roles));
  assert.deepEqual(mergeSettings(base, { roles: 'oops' }, themeIds).roles, DEFAULT_ROLES); // Not an object: refused.
});

test('cleanRoles caps a list at 12 and refuses "auto:" entries', () => {
  const many = Array.from({ length: 30 }, (_, i) => `api-x:m${i}`);
  assert.equal(cleanRoles({ writer: many }).writer.length, 12);
  assert.deepEqual(cleanRoles({ writer: ['auto:auto', 'claude:claude-opus-5-5'] }).writer, ['claude:claude-opus-5-5']);
});

test('the writer list is tried in its own order, and only its own models', () => {
  const { ready } = roleReady(DEFAULT_ROLES, 'writer', status);
  assert.deepEqual(ready.map((r) => r.entry), ['codex:gpt-6.2-sol@high', 'codex:gpt-6.2-astra@high', 'claude:claude-opus-5-5']);
  const plan = planWriter(ready);
  assert.equal(plan.first.model, 'gpt-6.2-sol');
  assert.deepEqual(plan.fallbacks.map((f) => f.model), ['gpt-6.2-astra', 'claude-opus-5-5']);
});

test('no downgrade: a used-up writer list gives nothing, though smaller models could run', () => {
  const resting = (provider, model) => (model === 'gpt-6.2-sol' || model === 'gpt-6.2-astra' || model === 'claude-opus-5-5' ? { why: 'rate limit' } : null);
  const out = roleReady(DEFAULT_ROLES, 'writer', status, { resting });
  assert.deepEqual(out.ready, []); // Not even the "everything is resting, try them anyway" fallback of resolveChain.
  assert.equal(planWriter(out.ready), null);
  // Claude Sonnet and Haiku are available, and are not on the list: they are never used.
  assert.ok(!out.ready.some((r) => /sonnet|haiku|flash/.test(r.model)));
  assert.match(noModelNotice('writer', out.skipped), /^No writer model can run now/);
  assert.match(noModelNotice('writer'), /waits and Canto tries again by itself every 15 minutes\. It will not use a smaller model/);
});

test('unavailable providers and models that are not offered are skipped', () => {
  const s = { ...status, codex: { available: false, reason: 'no key' }, claude: up('claude-sonnet-5-5') };
  const out = roleReady(DEFAULT_ROLES, 'writer', s);
  assert.deepEqual(out.ready, []);
  assert.deepEqual(out.skipped.map((x) => x.why), ['no key', 'no key', 'that model is not offered now']);
});

test('the reviewer is the first model of its list that is not resting, Claude always last (what pickRole returns)', () => {
  const roles = { ...DEFAULT_ROLES, reviewer: ['claude:claude-opus-5-5', 'codex:gpt-6.2-astra@xhigh'] };
  assert.equal(roleReady(roles, 'reviewer', status).ready[0].model, 'gpt-6.2-astra'); // Claude is listed first but runs last.
  const resting = (provider) => (provider === 'codex' ? { why: 'rate limit' } : null);
  assert.equal(roleReady(roles, 'reviewer', status, { resting }).ready[0].model, 'claude-opus-5-5');
  const allResting = () => ({ why: 'rate limit' });
  assert.deepEqual(roleReady(DEFAULT_ROLES, 'reviewer', status, { resting: allResting }).ready, []); // Everything rests: null for the caller.
});

test('extractors come from the extractor list only', () => {
  const out = roleReady(DEFAULT_ROLES, 'extractor', status);
  assert.deepEqual(out.ready.map((r) => r.entry), ['api-groq:openai/gpt-oss-120b']); // The reading crew only (Groq is the one set up here); no Claude.
});

test('a mid-turn fallback moves along the list, skips the current and resting models, and ends at null', () => {
  const list = roleReady(DEFAULT_ROLES, 'writer', status).ready;
  const { fallbacks } = planWriter(list);
  const now = { provider: 'codex', model: 'gpt-6.2-sol' };
  assert.equal(nextInRole(fallbacks, now).model, 'gpt-6.2-astra');
  assert.equal(nextInRole(fallbacks, { provider: 'codex', model: 'gpt-6.2-astra' }).model, 'claude-opus-5-5');
  assert.equal(nextInRole(fallbacks.slice(-1), { provider: 'claude', model: 'claude-opus-5-5' }), null); // Opus is last and is the current one.
  assert.equal(nextInRole(fallbacks, now, () => ({ why: 'rest' })), null);
  assert.equal(nextInRole([], now), null);
});
