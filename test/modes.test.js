import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, decide, isReadOnlyConnectorTool, modeOf, modePrompt } from '../lib/modes.js';
import { DEFAULT_SETTINGS, mergeSettings } from '../lib/settings.js';

const read = { kind: 'read', approval: false };
const secretRead = { kind: 'read', approval: true, alwaysAsk: true };
const edit = { kind: 'edit', approval: true, alwaysAsk: false };
const secretEdit = { kind: 'edit', approval: true, alwaysAsk: true };
const command = { kind: 'command', approval: true, alwaysAsk: true };
const connector = { kind: 'connector', approval: true, alwaysAsk: true };
const outcome = (mode, call) => { const d = decide(mode, call); return d.refuse ? 'refuse' : d.ask ? 'ask' : 'run'; };

test('each mode decides like Claude Code', () => {
  const table = {
    ask: ['run', 'ask', 'ask', 'ask', 'ask', 'ask'],
    acceptEdits: ['run', 'ask', 'run', 'ask', 'ask', 'ask'],
    plan: ['run', 'ask', 'refuse', 'refuse', 'refuse', 'ask'],
    bypass: ['run', 'run', 'run', 'run', 'run', 'run'],
  };
  for (const mode of MODES) {
    assert.deepEqual([read, secretRead, edit, secretEdit, command, connector].map((c) => outcome(mode, c)), table[mode], mode);
  }
});

test('chats from before modes keep what they had', () => {
  assert.equal(modeOf({}), 'ask');
  assert.equal(modeOf({ autoEdits: true }), 'acceptEdits');
  assert.equal(modeOf({ autoEdits: true, mode: 'plan' }), 'plan');
  assert.equal(modeOf({ mode: 'nonsense' }), 'ask');
});

test('the model is told about plan and bypass modes', () => {
  assert.match(modePrompt('plan'), /numbered plan/);
  assert.match(modePrompt('bypass'), /destructive/);
  assert.equal(modePrompt('ask'), '');
});

test('the default mode for new chats is a checked setting', () => {
  const themes = new Set(['ember']);
  assert.equal(DEFAULT_SETTINGS.defaultMode, 'ask');
  assert.equal(mergeSettings({}, { defaultMode: 'plan' }, themes).defaultMode, 'plan');
  assert.equal(mergeSettings({}, { defaultMode: 'root' }, themes).defaultMode, 'ask');
});

test('connector tools that only read run without asking, and the rest still ask', () => {
  for (const name of ['mcp__web-search__search', 'mcp__web-search__fetch_content', 'mcp__youtube__get_transcript', 'mcp__youtube-playlist__youtube_playlist',
    'mcp__browser__browser_navigate', 'mcp__browser__browser_markdown', 'mcp__browser__browser_screenshot', 'mcp__browser-full__browser_take_screenshot', 'mcp__browser-full__browser_navigate_back']) {
    assert.equal(isReadOnlyConnectorTool(name), true, name);
  }
  for (const name of ['mcp__browser__browser_click', 'mcp__browser__browser_fill', 'mcp__browser__browser_type', 'mcp__browser__browser_evaluate', 'mcp__browser-full__browser_press_key', 'mcp__filesystem__read_file', 'mcp__browser__browser_take_screenshot']) {
    assert.equal(isReadOnlyConnectorTool(name), false, name);
  }
  // The server marks them as needing no approval, so every mode runs them, Plan mode too.
  const free = { kind: 'connector', approval: false, alwaysAsk: false };
  for (const mode of MODES) assert.equal(outcome(mode, free), 'run', mode);
});
