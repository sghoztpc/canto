import { DEFAULT_TEAM, cleanTeam, validTeam } from './team.js';
import { DEFAULT_CREWS, cleanCrews, validCrews } from './crew.js';
import { DEFAULT_ROLES, cleanRoles, validRoles } from './roles.js';
// App settings. Unknown keys and invalid values are dropped, so a stale or hand-edited
// file can never reach the command line or the UI.

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export const DEFAULT_SETTINGS = {
  effort: 'medium',
  fast: false,
  sendKey: 'enter',    // 'enter' or 'ctrl'
  mascot: true,
  typing: true,
  reveal: true,
  motion: true,
  textSize: 'medium',  // 'small', 'medium' or 'large'
  defaultTheme: 'same',
  customInstructions: '',
  readability: 'clear', // 'clear', 'balanced' or 'seethrough'
  thinkingOpen: false,
  defaultMode: 'ask', // The permission mode a new chat starts in: see lib/modes.js.
  defaultContext: null, // Default context preset for new chats: null, 'dev', 'review', or 'research'.
  defaultTeam: 'auto', // Default team mode for new chats: 'auto' or 'off'.
  defaultVerifyCmd: '', // Default /verify command for new chats (empty = off).
  claudeMd: true, // Read CLAUDE.md files, as Claude Code does: see lib/memory.js.
  autoSkills: true, // The model may find and load Claude Code skills by itself.
  saveTokens: true, // Lean working rules, and long results from earlier turns sent in short form.
  team: DEFAULT_TEAM, // Which model does which job: see lib/team.js.
  crews: DEFAULT_CREWS, // Team mode's workers for each kind of job: see lib/crew.js.
  roles: DEFAULT_ROLES, // Writer, reviewer and extractor models for a chat with a job: see lib/roles.js.
  orchestrator: true, // Subagents from the Smart Orchestrator Kit: see lib/agents.js.
  learnOrder: true, // The writer list is reordered by review results, within the user's rules: see lib/learnorder.js.
  ponytail: 'folder', // Ponytail's coding rules: 'folder', 'always' or 'off'. See lib/ponytail.js.
  autoHideTopBar: false, // The top bar slides away and comes back at the window's top edge.
  learning: true, // Canto keeps small notes about the user and their setup: see lib/learnstore.js.
  askBeforeMemory: false, // Memory-tool writes wait in data/learning/pending until the user approves them.
};

const CHECKS = {
  effort: (v) => EFFORTS.includes(v),
  fast: (v) => typeof v === 'boolean',
  sendKey: (v) => ['enter', 'ctrl'].includes(v),
  mascot: (v) => typeof v === 'boolean',
  typing: (v) => typeof v === 'boolean',
  reveal: (v) => typeof v === 'boolean',
  motion: (v) => typeof v === 'boolean',
  textSize: (v) => ['small', 'medium', 'large'].includes(v),
  defaultTheme: (v, themeIds) => v === 'same' || themeIds.has(v),
  customInstructions: (v) => typeof v === 'string' && v.length <= 4000,
  readability: (v) => ['clear', 'balanced', 'seethrough'].includes(v),
  thinkingOpen: (v) => typeof v === 'boolean',
  defaultMode: (v) => ['ask', 'acceptEdits', 'plan', 'bypass'].includes(v),
  defaultContext: (v) => v === null || ['dev', 'review', 'research'].includes(v),
  defaultTeam: (v) => ['auto', 'off'].includes(v),
  defaultVerifyCmd: (v) => typeof v === 'string' && v.length <= 300,
  claudeMd: (v) => typeof v === 'boolean',
  autoSkills: (v) => typeof v === 'boolean',
  saveTokens: (v) => typeof v === 'boolean',
  team: (v) => validTeam(v),
  crews: (v) => validCrews(v),
  roles: (v) => validRoles(v),
  orchestrator: (v) => typeof v === 'boolean',
  learnOrder: (v) => typeof v === 'boolean',
  ponytail: (v) => ['folder', 'always', 'off'].includes(v),
  autoHideTopBar: (v) => typeof v === 'boolean',
  learning: (v) => typeof v === 'boolean',
  askBeforeMemory: (v) => typeof v === 'boolean',
};

export function mergeSettings(current, changes, themeIds) {
  const next = { ...DEFAULT_SETTINGS, ...current };
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (CHECKS[key]?.(value, themeIds)) next[key] = value;
  }
  // Values already in "current" are checked too, in case the file was edited by hand.
  for (const key of Object.keys(next)) {
    if (!CHECKS[key]) delete next[key];
    else if (!CHECKS[key](next[key], themeIds)) next[key] = DEFAULT_SETTINGS[key];
  }
  next.team = cleanTeam(next.team); // Drops lists an older version saved.
  next.crews = cleanCrews(next.crews); // Unknown ids and Claude are dropped.
  next.roles = cleanRoles(next.roles); // Only writer, reviewer and extractor, each a list of valid entries.
  if (typeof next.defaultVerifyCmd === 'string') next.defaultVerifyCmd = next.defaultVerifyCmd.trim();
  return next;
}
