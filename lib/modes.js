// Permission modes, as in Claude Code: how much the model may do before it has to ask.
//   ask          reads are free; edits, commands and other connector calls ask
//   acceptEdits  edits go ahead too; commands and other connector calls still ask
//   plan         read only: edits and commands are refused until the user approves a plan
//   bypass       nothing asks
// Files that look secret ask in every mode except bypass.
// Connector tools that only read (search, read a page, YouTube, look at the browser) never ask.

export const MODES = ['ask', 'acceptEdits', 'plan', 'bypass'];
export const CONTEXT_PRESETS = ['dev', 'review', 'research'];

// Connector tools that only look and never change anything, so they run without asking in every
// mode, Plan mode too. Everything else a connector offers (click, fill, type, evaluate...) still
// asks, because it can submit a form. Whole connectors first, then single browser tools.
const READ_ONLY_CONNECTORS = ['web-search', 'youtube', 'youtube-playlist'];
const READ_ONLY_BROWSER_TOOLS = {
  browser: [ // Obscura
    'browser_navigate', 'browser_markdown', 'browser_snapshot', 'browser_links', 'browser_extract', 'browser_screenshot',
    'browser_search', 'browser_wait_for', 'browser_wait_for_text', 'browser_back', 'browser_forward', 'browser_reload', 'browser_tab_list',
  ],
  'browser-full': [ // Playwright
    'browser_navigate', 'browser_snapshot', 'browser_take_screenshot', 'browser_navigate_back', 'browser_wait_for',
  ],
};
export const READ_ONLY_CONNECTOR_TOOLS = new Set(
  Object.entries(READ_ONLY_BROWSER_TOOLS).flatMap(([connector, tools]) => tools.map((tool) => `mcp__${connector}__${tool}`)),
);

// Connector tool names look like mcp__<connector>__<tool>.
export function isReadOnlyConnectorTool(name) {
  const [, connector] = String(name).match(/^mcp__(.+?)__.+$/) ?? [];
  return READ_ONLY_CONNECTORS.includes(connector) || READ_ONLY_CONNECTOR_TOOLS.has(name);
}

// Chats from before modes kept a yes/no "edits allowed" flag instead.
export const modeOf = (chat) => (MODES.includes(chat?.mode) ? chat.mode : chat?.autoEdits ? 'acceptEdits' : 'ask');

// What to do with one prepared tool call: refuse it, run it, or ask first.
export function decide(mode, prepared) {
  if (mode === 'plan' && (prepared.kind === 'edit' || prepared.kind === 'command')) {
    return { refuse: 'Plan mode is on, so nothing can be changed or run yet. Keep researching with read-only tools if you need to, then finish with a clear step-by-step plan for the user to approve.' };
  }
  if (!prepared.approval) return { ask: false };
  if (mode === 'bypass') return { ask: false };
  if (mode === 'acceptEdits' && prepared.kind === 'edit' && !prepared.alwaysAsk) return { ask: false };
  return { ask: true };
}

// What the model is told about the mode it is in.
export function modePrompt(mode) {
  if (mode === 'plan') {
    return '\n\nPlan mode is on. Explore and read as much as you need, but do not edit files or run commands: those tools are refused. Finish your reply with a clear, numbered plan of what you would change, and ask the user to approve it. They will switch modes to let you build it.';
  }
  if (mode === 'bypass') {
    return '\n\nThe user has turned approvals off, so your edits and commands run straight away without asking. Be careful: before anything destructive or hard to undo, stop and ask in your reply instead.';
  }
  if (mode === 'acceptEdits') return '\n\nThe user lets your file edits go ahead without asking. Commands and connector calls that change things still ask.';
  return '';
}

export const contextOf = (chat) => (CONTEXT_PRESETS.includes(chat?.context) ? chat.context : null);

export function contextPrompt(preset) {
  if (preset === 'dev') {
    return '\n\nContext preset: Dev. Focus on writing clean, minimal, tested code. Read existing files before editing, keep changes small and reversible, and run tests to verify.';
  }
  if (preset === 'review') {
    return '\n\nContext preset: Review. Focus on finding real bugs, edge cases, regressions, and security or data-loss risks. Cite file paths and line numbers; separate confirmed issues from assumptions; do not make unrequested edits.';
  }
  if (preset === 'research') {
    return '\n\nContext preset: Research. Focus on gathering evidence before concluding. Read primary files or sources, compare options with concrete trade-offs, cite paths or URLs, and flag what is still unverified.';
  }
  return '';
}
