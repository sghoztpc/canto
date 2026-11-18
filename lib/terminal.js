// The terminal in the side panel: a real PowerShell on a pseudo-terminal, shown with xterm.js.
// node-pty is loaded only when a terminal is opened, and only if it is installed, so the server
// starts without it and the Terminal button falls back to Windows Terminal.

let pty; // undefined: not tried yet. null: not available.
let problem = null;

export async function loadPty() {
  if (pty !== undefined) return pty;
  pty = null;
  for (const name of ['@homebridge/node-pty-prebuilt-multiarch', 'node-pty']) {
    try {
      const module = await import(name);
      pty = module.default ?? module;
      problem = null;
      break;
    } catch (err) {
      problem = `${name}: ${err.message}`.slice(0, 200);
    }
  }
  return pty;
}

export const ptyProblem = () => problem;

const clamp = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
export const clampSize = (cols, rows) => ({ cols: clamp(cols, 10, 500, 80), rows: clamp(rows, 3, 200, 24) });

// The shell's environment. NO_COLOR is dropped: Canto itself may be started with it set, and
// tools such as fastfetch and PowerShell profiles then switch their colors off, although this
// terminal can show them. (Windows names are not case sensitive, so any spelling goes.)
export function shellEnv(env = process.env) {
  const out = {};
  for (const [name, value] of Object.entries(env)) if (name.toUpperCase() !== 'NO_COLOR') out[name] = value;
  return { ...out, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
}

// Starts the user's PowerShell with their own profile, so their prompt and theme show.
export function startShell(ptyModule, { cwd, cols, rows, env = process.env }) {
  const win = process.platform === 'win32';
  const size = clampSize(cols, rows);
  return ptyModule.spawn(win ? 'powershell.exe' : (env.SHELL || 'sh'), win ? ['-NoLogo'] : [], {
    name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd, env: shellEnv(env),
  });
}

// A message from the page: {type:'resize',cols,rows}, {type:'input',data}, or plain text typed.
export function parseTerminalMessage(text) {
  if (text.startsWith('{')) {
    try {
      const value = JSON.parse(text);
      if (value?.type === 'resize') return { type: 'resize', ...clampSize(value.cols, value.rows) };
      if (value?.type === 'input' && typeof value.data === 'string') return { type: 'input', data: value.data };
    } catch { /* Not JSON: it is just text that begins with a brace. */ }
  }
  return { type: 'input', data: text };
}
