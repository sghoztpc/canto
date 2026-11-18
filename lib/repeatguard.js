// A model sometimes runs the exact same read call again and again. This keeps, for one turn, the calls
// already made (name + arguments), so an exact repeat can be answered without running it.
// The memory is cleared when something may have changed the files: a write, an edit, a command that
// ran, or an MCP tool that is not a plain read. Pure: nothing here runs a tool.

const READ_TOOLS = new Set(['list_dir', 'read_file', 'search_files', 'run_command']);
const MCP_READ = /(fetch|read|get|list|search|markdown|snapshot)/i;

// MCP tools whose name says they only read.
export const isMcpReadTool = (name) => /^mcp__/.test(String(name)) && MCP_READ.test(String(name));

// Tools whose repeat is answered from memory.
export const isGuarded = (name) => READ_TOOLS.has(name) || isMcpReadTool(name);

// Tools that may change things, so what was remembered can no longer be trusted.
// run_command is both: it is remembered, and it clears what came before it.
export const clearsGuard = (name) => name === 'write_file' || name === 'edit_file' || name === 'run_command'
  || (/^mcp__/.test(String(name)) && !isMcpReadTool(name));

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export const guardKey = (name, args) => `${name} ${stable(args ?? {})}`;

export const repeatNote = (step) => `[Canto: you already ran this exact call at step ${step} in this turn. Its result is above. Use it instead of running it again.]`;

export class RepeatGuard {
  #seen = new Map();

  // The step where this exact call already ran, or null.
  check(name, args) {
    if (!isGuarded(name)) return null;
    const step = this.#seen.get(guardKey(name, args));
    return step === undefined ? null : { step };
  }

  // Call after a tool ran (not after a repeat). step: its number in the turn; ok: it succeeded.
  after(name, args, step, ok = true) {
    if (clearsGuard(name)) this.#seen.clear();
    if (ok && isGuarded(name)) this.#seen.set(guardKey(name, args), step);
  }

  get size() { return this.#seen.size; }
}
