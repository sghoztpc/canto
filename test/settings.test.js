import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, mergeSettings } from '../lib/settings.js';
import { claudeCommand, claudeSupportsFast, geminiModelUsable, geminiThinkingLevel, refusedThinkingOption } from '../lib/providers.js';

const themes = new Set(['ember', 'catppuccin-mocha']);

test('settings start from the defaults', () => {
  assert.deepEqual(mergeSettings({}, {}, themes), DEFAULT_SETTINGS);
});

test('valid changes apply and invalid ones are dropped', () => {
  const next = mergeSettings({}, { effort: 'high', fast: true, textSize: 'huge', sendKey: 'ctrl', defaultTheme: 'catppuccin-mocha', evil: '$(rm -rf)' }, themes);
  assert.equal(next.effort, 'high');
  assert.equal(next.fast, true);
  assert.equal(next.textSize, 'medium');
  assert.equal(next.sendKey, 'ctrl');
  assert.equal(next.defaultTheme, 'catppuccin-mocha');
  assert.equal('evil' in next, false);
});

test('"Behind the text" starts on Clear and only takes known choices', () => {
  assert.equal(mergeSettings({}, {}, themes).readability, 'clear');
  assert.equal(mergeSettings({}, { readability: 'seethrough' }, themes).readability, 'seethrough');
  assert.equal(mergeSettings({ readability: 'balanced' }, { readability: 'nonsense' }, themes).readability, 'balanced');
  assert.equal(mergeSettings({ readability: 'nonsense' }, {}, themes).readability, 'clear');
});

test('a hand-edited settings file cannot inject a value', () => {
  const next = mergeSettings({ effort: 'low" & calc & "', defaultTheme: 'gone', extra: 1 }, {}, themes);
  assert.equal(next.effort, 'medium');
  assert.equal(next.defaultTheme, 'same');
  assert.equal('extra' in next, false);
});

test('Claude thinking is asked for, and dropped only if the CLI refuses the option', () => {
  const base = { model: 'claude-haiku-5-5', effort: 'low', promptFile: 'p.txt' };
  assert.match(claudeCommand({ ...base, showThinking: true }), /--thinking-display summarized/);
  assert.doesNotMatch(claudeCommand(base), /thinking-display/);
  assert.equal(refusedThinkingOption("error: unknown option '--thinking-display'"), true);
  assert.equal(refusedThinkingOption("error: unknown option '--effort'"), false);
  assert.equal(refusedThinkingOption('Credit balance is too low'), false);
});

test('thinking never goes back to the model as part of the conversation', async () => {
  const { toModelMessages } = await import('../lib/markers.js');
  const out = toModelMessages([
    { role: 'user', parts: [{ t: 'text', text: 'hi' }] },
    { role: 'assistant', parts: [{ t: 'thinking', text: 'SECRET PLAN', ms: 900 }, { t: 'text', text: 'hello' }] },
    { role: 'user', parts: [{ t: 'text', text: 'next' }] },
  ]);
  assert.equal(out[1].text, 'hello');
  assert.doesNotMatch(JSON.stringify(out), /SECRET PLAN/);
});

test('a Gemini model is only hidden when the API clearly refuses it', () => {
  assert.equal(geminiModelUsable(200), true);
  assert.equal(geminiModelUsable(503, 'high demand'), true);
  assert.equal(geminiModelUsable(429, 'Please retry in 20s. limit: 15'), true);
  assert.equal(geminiModelUsable(429), true);
  assert.equal(geminiModelUsable(429, 'Quota exceeded, limit: 0, model: gemini-pro'), false);
  assert.equal(geminiModelUsable(404, 'no longer available to new users'), false);
  assert.equal(geminiModelUsable(403), false);
});

test('the Claude command only carries known effort levels', () => {
  const base = { model: 'claude-opus-5-5', promptFile: 'p.txt' };
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
    assert.match(claudeCommand({ ...base, effort }), new RegExp(`--effort ${effort} `));
  }
  assert.match(claudeCommand({ ...base, effort: 'x" & calc & "' }), /--effort medium /);
  assert.doesNotMatch(claudeCommand({ ...base, effort: 'x" & calc & "' }), /calc/);
});

test('fast mode adds settings only when asked, and only Opus 5.5 supports it', () => {
  const base = { model: 'claude-opus-5-5', effort: 'low', promptFile: 'p.txt' };
  assert.doesNotMatch(claudeCommand(base), /--settings/);
  assert.match(claudeCommand({ ...base, settingsFile: 's.json' }), /--settings "s\.json"/);
  assert.equal(claudeSupportsFast('claude-opus-5-5'), true);
  assert.equal(claudeSupportsFast('claude-haiku-5-5'), false);
});

test('Gemini effort maps to its thinking levels, capped at high', () => {
  assert.equal(geminiThinkingLevel('gemini-3.5-flash-lite', 'low'), 'low');
  assert.equal(geminiThinkingLevel('gemini-flash-lite-latest', 'medium'), 'medium');
  assert.equal(geminiThinkingLevel('gemini-3.5-flash', 'xhigh'), 'high');
  assert.equal(geminiThinkingLevel('gemini-4-argon', 'max'), 'high');
  assert.equal(geminiThinkingLevel('gemini-2.5-flash', 'high'), null);
});

test('"Auto-hide top bar" starts off and only takes true or false', () => {
  assert.equal(mergeSettings({}, {}, themes).autoHideTopBar, false);
  assert.equal(mergeSettings({}, { autoHideTopBar: true }, themes).autoHideTopBar, true);
  assert.equal(mergeSettings({}, { autoHideTopBar: 'yes' }, themes).autoHideTopBar, false);
});
