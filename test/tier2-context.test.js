import test from 'node:test';
import assert from 'node:assert/strict';
import { FIT_RATIO, JOB_FIT_RATIO, fitRatioFor, fitMessages } from '../lib/contextsize.js';
import { CONTEXT_PRESETS, contextOf, contextPrompt } from '../lib/modes.js';

test('Tier 2 #9: fitRatioFor reserves 20% headroom (0.80) for job and multi-file chats, 0.85 otherwise', () => {
  assert.equal(FIT_RATIO, 0.85);
  assert.equal(JOB_FIT_RATIO, 0.80);
  assert.equal(fitRatioFor(), 0.85);
  assert.equal(fitRatioFor({ hasJob: false, multiFile: false }), 0.85);
  assert.equal(fitRatioFor({ hasJob: true }), 0.80);
  assert.equal(fitRatioFor({ multiFile: true }), 0.80);
  assert.equal(fitRatioFor({ hasJob: true, multiFile: true }), 0.80);

  // Verify fitMessages trims at 0.80 (2,800 chars) while still fitting at 0.85 (2,975 chars).
  const msgs = [
    { role: 'user', text: 'a'.repeat(1450) },
    { role: 'assistant', text: 'b'.repeat(1450) },
    { role: 'user', text: 'latest question' },
  ];
  const at85 = fitMessages({ system: '', messages: msgs, size: 1000, ratio: FIT_RATIO });
  const at80 = fitMessages({ system: '', messages: msgs, size: 1000, ratio: JOB_FIT_RATIO });
  assert.equal(at85.fits, true);
  assert.equal(at80.fits, true);
  assert.equal(at85.dropped, 0);
  assert.ok(at80.dropped > 0);
});

test('Tier 2 #10: context presets validate cleanly and generate distinct system prompts', () => {
  assert.deepEqual(CONTEXT_PRESETS, ['dev', 'review', 'research']);
  assert.equal(contextOf(null), null);
  assert.equal(contextOf({}), null);
  assert.equal(contextOf({ context: 'unknown' }), null);
  assert.equal(contextOf({ context: 'dev' }), 'dev');
  assert.equal(contextOf({ context: 'review' }), 'review');
  assert.equal(contextOf({ context: 'research' }), 'research');

  assert.equal(contextPrompt(null), '');
  assert.equal(contextPrompt('unknown'), '');
  assert.match(contextPrompt('dev'), /Dev/i);
  assert.match(contextPrompt('review'), /Review/i);
  assert.match(contextPrompt('research'), /Research/i);
});
