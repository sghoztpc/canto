import test from 'node:test';
import assert from 'node:assert/strict';
import { RepeatGuard, guardKey, isGuarded, isMcpReadTool, repeatNote } from '../lib/repeatguard.js';

test('the key does not depend on argument order', () => {
  assert.equal(guardKey('read_file', { a: 1, b: 2 }), guardKey('read_file', { b: 2, a: 1 }));
  assert.notEqual(guardKey('read_file', { path: 'a' }), guardKey('read_file', { path: 'b' }));
  assert.notEqual(guardKey('read_file', { path: 'a' }), guardKey('list_dir', { path: 'a' }));
});

test('which tools are guarded', () => {
  for (const n of ['list_dir', 'read_file', 'search_files', 'run_command', 'mcp__web__fetch_content', 'mcp__browser__browser_snapshot']) assert.ok(isGuarded(n), n);
  for (const n of ['write_file', 'edit_file', 'mcp__browser__browser_click', 'delegate']) assert.ok(!isGuarded(n), n);
  assert.ok(isMcpReadTool('mcp__x__Get_Thing'));
  assert.ok(!isMcpReadTool('read_file'));
});

test('an exact repeat is found, a different call is not', () => {
  const g = new RepeatGuard();
  assert.equal(g.check('read_file', { path: 'a.md' }), null);
  g.after('read_file', { path: 'a.md' }, 1);
  assert.deepEqual(g.check('read_file', { path: 'a.md' }), { step: 1 });
  assert.equal(g.check('read_file', { path: 'b.md' }), null);
});

test('an error is not remembered, so it can be retried', () => {
  const g = new RepeatGuard();
  g.after('read_file', { path: 'a.md' }, 1, false);
  assert.equal(g.check('read_file', { path: 'a.md' }), null);
});

test('a write or edit clears the memory', () => {
  for (const name of ['write_file', 'edit_file']) {
    const g = new RepeatGuard();
    g.after('read_file', { path: 'a.md' }, 1);
    g.after(name, { path: 'a.md' }, 2);
    assert.equal(g.size, 0);
    assert.equal(g.check('read_file', { path: 'a.md' }), null);
  }
});

test('a command that runs clears the memory, then is remembered itself', () => {
  const g = new RepeatGuard();
  g.after('read_file', { path: 'a.md' }, 1);
  g.after('run_command', { command: 'dir' }, 2);
  assert.equal(g.check('read_file', { path: 'a.md' }), null);
  assert.deepEqual(g.check('run_command', { command: 'dir' }), { step: 2 });
});

test('an MCP tool that is not a read clears the memory', () => {
  const g = new RepeatGuard();
  g.after('read_file', { path: 'a.md' }, 1);
  g.after('mcp__browser__browser_click', { ref: 3 }, 2);
  assert.equal(g.size, 0);
});

test('the note names the step', () => {
  assert.match(repeatNote(4), /at step 4 in this turn/);
});
