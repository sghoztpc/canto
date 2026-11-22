import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEnv, parseAgyModels, antigravityCatalog, antigravityWireModel, formatAgyPrompt, parseAgyEvent, refuseBlocked, antigravity } from '../lib/antigravity.js';
import { prettyModel } from '../public/controls.js';
import { ProviderError } from '../lib/providers.js';

test('cleanEnv strips secret-like keys and keeps safe keys', () => {
  const filtered = cleanEnv({
    PATH: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local',
    OMNIROUTE_API_KEY: 'secret1',
    GEMINI_API_KEY: 'secret2',
    AUTH_TOKEN: 'secret3',
  });
  assert.equal(filtered.PATH, 'C:\\Windows');
  assert.equal(filtered.LOCALAPPDATA, 'C:\\Users\\Test\\AppData\\Local');
  assert.equal('OMNIROUTE_API_KEY' in filtered, false);
  assert.equal('GEMINI_API_KEY' in filtered, false);
  assert.equal('AUTH_TOKEN' in filtered, false);
});

test('parseAgyModels keeps sorted Gemini chat models and skips non-Gemini/media/disabled', () => {
  const sample = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
    'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
    'gemini-4-carbon-disabled\tDisabled',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'gemini-imagen-3\tImagen',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)',
  ].join('\n');
  assert.deepEqual(parseAgyModels(sample), ['gemini-3.8-flash-high', 'gemini-4-neon-high']);
});

test('formatAgyPrompt formats single turn and multi-turn transcripts with optional system', () => {
  assert.equal(formatAgyPrompt({ system: '', messages: [{ role: 'user', text: 'hello' }] }), 'hello');
  const multi = formatAgyPrompt({
    system: 'Be brief.',
    messages: [
      { role: 'user', text: 'Hi' },
      { role: 'assistant', text: 'Hello' },
      { role: 'user', text: '2+2?' },
    ],
  });
  assert.match(multi, /^System instructions:\nBe brief\./);
  assert.match(multi, /User: Hi/);
  assert.match(multi, /Assistant: Hello/);
  assert.match(multi, /User: 2\+2\?/);
});

test('parseAgyEvent extracts deltas, usage, and errors', () => {
  const delta = parseAgyEvent(JSON.stringify({
    event: 'step_update',
    step_update: { step_type: 'agent_response', text_delta: 'PONG' },
  }));
  assert.deepEqual(delta, { kind: 'delta', text: 'PONG' });

  const ok = parseAgyEvent(JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', response: 'PONG', usage: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 3 } },
  }));
  assert.deepEqual(ok, {
    kind: 'result',
    usage: { calls: 1, input: 10, output: 2, cacheRead: 3 },
    error: null,
    ok: true,
    response: 'PONG',
  });

  const timedOut = parseAgyEvent(JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', finished_reason: 'print_timeout', response: '' },
  }));
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.error, /timed out/i);
});

test('refuseBlocked handles short, long multi-chunk, and whitespace-padded blocked notices', async () => {
  async function* longOk() {
    yield 'A'.repeat(40);
    yield 'B'.repeat(40);
  }
  let out = '';
  for await (const c of refuseBlocked(longOk())) out += c;
  assert.equal(out, 'A'.repeat(40) + 'B'.repeat(40));

  async function* paddedBlocked() {
    yield ' '.repeat(30);
    yield "This request was blocked by Gemini's filters because of policy.";
  }
  await assert.rejects(async () => {
    for await (const _ of refuseBlocked(paddedBlocked())) { /* drain */ }
  }, ProviderError);
});

test('antigravity.stream rejects invalid/non-string model ids and inline attachments', async () => {
  for (const badModel of ['--bad flag', ['gemini-3.8-flash-high'], null]) {
    await assert.rejects(async () => {
      for await (const _ of antigravity.stream({ system: '', messages: [{ role: 'user', text: 'hi' }], model: badModel })) { /* drain */ }
    }, ProviderError);
  }

    await assert.rejects(async () => {
    for await (const _ of antigravity.stream({
      system: '',
      messages: [{ role: 'user', text: 'look', attachments: [{ kind: 'image', name: 'a.png', mime: 'image/png', base64: '' }] }],
      model: 'gemini-3.8-flash-high',
    })) { /* drain */ }
  }, ProviderError);
});

test('antigravityCatalog collapses effort-suffixed slugs into base models, families, and variants', () => {
  const { models, families, variants } = antigravityCatalog([
    'gemini-4-hydrogen-low',
    'gemini-4-hydrogen-medium',
    'gemini-4-hydrogen-high',
    'gemini-4-hydrogen-xhigh',
    'gemini-4-argon-low',
    'gemini-4-argon-medium',
    'gemini-4-argon-high',
    'gemini-3.8-flash-low',
    'gemini-3.8-flash-medium',
    'gemini-3.8-flash-high',
  ]);
  assert.deepEqual(models, ['gemini-4-hydrogen', 'gemini-4-argon', 'gemini-3.8-flash']);
  assert.deepEqual(families, [
    { name: 'Hydrogen', models: ['gemini-4-hydrogen'] },
    { name: 'Argon', models: ['gemini-4-argon'] },
    { name: 'Flash', models: ['gemini-3.8-flash'] },
  ]);
  assert.deepEqual(variants['gemini-4-hydrogen'], ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(variants['gemini-4-argon'], ['low', 'medium', 'high']);
  assert.deepEqual(variants['gemini-3.8-flash'], ['low', 'medium', 'high']);
});

test('antigravityWireModel resolves base models by effort with fallback and passes through explicit slugs', () => {
  const variants = {
    'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
    'gemini-4-argon': ['low', 'medium', 'high'],
  };
  assert.equal(antigravityWireModel('gemini-4-hydrogen', 'low', variants), 'gemini-4-hydrogen-low');
  assert.equal(antigravityWireModel('gemini-4-hydrogen', 'medium', variants), 'gemini-4-hydrogen-medium');
  assert.equal(antigravityWireModel('gemini-4-hydrogen', 'high', variants), 'gemini-4-hydrogen-high');
  assert.equal(antigravityWireModel('gemini-4-hydrogen', 'xhigh', variants), 'gemini-4-hydrogen-xhigh');
  assert.equal(antigravityWireModel('gemini-4-hydrogen', 'max', variants), 'gemini-4-hydrogen-xhigh');
  // Argon has no xhigh/max -> falls back to high
  assert.equal(antigravityWireModel('gemini-4-argon', 'xhigh', variants), 'gemini-4-argon-high');
  assert.equal(antigravityWireModel('gemini-4-argon', 'max', variants), 'gemini-4-argon-high');
  // Default effort when omitted or unknown -> medium
  assert.equal(antigravityWireModel('gemini-4-argon', undefined, variants), 'gemini-4-argon-medium');
  assert.equal(antigravityWireModel('gemini-4-argon', 'toString', variants), 'gemini-4-argon-medium');
  // Bare/unknown model without variants passes through
  assert.equal(antigravityWireModel('gemini-4-carbon', 'high', variants), 'gemini-4-carbon');
  // Explicit suffixed slug passes through untouched (e.g. eval scripts)
  assert.equal(antigravityWireModel('gemini-4-argon-high', 'low', variants), 'gemini-4-argon-high');
});

test('prettyModel shows Antigravity codenames by name only', () => {
  assert.equal(prettyModel('gemini-4-hydrogen'), 'Hydrogen');
  assert.equal(prettyModel('gemini-4-neon'), 'Neon');
  assert.equal(prettyModel('gemini-4-argon'), 'Argon');
  assert.equal(prettyModel('gemini-4-carbon'), 'Carbon');
  assert.equal(prettyModel('gemini-4-hydrogen-xhigh'), 'Hydrogen (Extra)');
  assert.equal(prettyModel('gemini-3.8-flash'), 'Gemini 3.8 Flash');
  assert.equal(prettyModel('gemini-3.8-flash-xhigh'), 'Gemini 3.8 Flash (Extra)');
  assert.equal(prettyModel('gemini-3.5-flash-lite-high'), 'Gemini 3.5 Flash Lite (High)');
});
