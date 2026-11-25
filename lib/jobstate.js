// The states of a job, and the rules that depend on them. Pure: nothing here reads or writes a file.
//
//   planning -> approved -> working -> reviewing -> working | asking | done | stopped
//
// planning   the model asks its questions and shows a plan and a checklist; work tools are refused
// approved   the user approved the plan; the next turn starts the work
// working    the model does the checklist
// reviewing  every item is ticked and the review runs (Phase 5)
// asking     the job waits for the user: a blocked source (Phase 7)
// done       every check passed        stopped   no progress for three rounds, or the user stopped it

import { isMcpReadTool } from './repeatguard.js';

export const JOB_STATES = ['planning', 'approved', 'working', 'reviewing', 'asking', 'done', 'stopped'];
export const DEFAULT_STATE = 'working'; // A job file with no State line (made before states) is a job in progress.

const NEXT = {
  planning: ['approved', 'stopped'],
  approved: ['working', 'planning', 'stopped'],
  working: ['reviewing', 'stopped'],
  reviewing: ['working', 'asking', 'done', 'stopped'],
  asking: ['working', 'done', 'stopped'], // done: the user skipped what was blocked
  done: ['working'], // The user asks for more.
  stopped: ['working'], // The user says "continue".
};

export const canMove = (from, to) => from === to || (NEXT[from] ?? []).includes(to);

// ---------------------------------------------------------------- planning

export const PLAN_REFUSAL = 'The plan is not approved yet. Ask your questions and show the plan; the user approves it with the Approve plan button or by replying yes.';

// Tools that do work: refused while the job is in `planning`. Reading tools (list_dir, read_file,
// search_files, MCP tools that only read) stay allowed so the plan can be made from the sources.
// delegate is refused too: a subagent could write. So is memory: it writes Canto's learned notes.
export const refusedWhilePlanning = (name) => ['write_file', 'edit_file', 'run_command', 'delegate', 'memory'].includes(name)
  || (/^mcp__/.test(String(name)) && !isMcpReadTool(name));

// "yes", "all yes, but only the slides", "đồng ý" ... start the work. The match is at the start of the
// message. (\b is not used: it fails after a letter like the y in "ý".)
export const APPROVE = /^\s*(yes|all yes|ok|approve|approved|go|start|yes,? start|đồng ý|ok luôn)(?![\p{L}\p{N}])/iu;
export const isApproval = (text) => APPROVE.test(String(text ?? ''));

// What the model is told on every step while the job is in `planning`.
export const PLANNING_PROMPT = `The job is in the planning state: the user has not approved a plan yet.
- First turn: ask one round of numbered questions about anything unclear, each with your recommended answer. Then show a short plan and a proposed checklist (put the checklist in with the job tool, action add), and stop. Wait for the user.
- Declare each folder the result will be written into with the job tool (action output, path relative to the connected folder, standard "course" for a study course). Declare ONE OUTPUT PER SUBJECT: one folder each, so every subject is reviewed on its own. The finished work is reviewed against the standard, folder by folder.
- For a study course, outline first: the plan lists every unit in the sources (each lecture, deck or chapter) and the module that will cover it. After approval, write that list as the "## Units" table of "00 - Course Map.md" before any module: Canto refuses module files until it exists.
- Every web address in the request is listed under Sources as unvisited. The work is not finished while one is, so plan to open each (Canto opens them once before the first round; a source it could not read is marked).
- You may read the sources to plan (list, read, search, fetch). You must not write, edit or run anything yet: those tools are refused until the user approves with the Approve plan button or by replying yes.`;

// ---------------------------------------------------------------- when a request starts a job

// A request starts a job (and so its planning) when the grader put it at step 7, or it covers many
// sources (manySources >= 3). Not for "continue", and only where the job tool exists (a folder).
export function startsJob({ step = 0, sources = 1, isContinue = false, hasFolder = false, text = '' } = {}) {
  return hasFolder && !isContinue && (step >= 7 || sources >= 3 || asksForCourse(text));
}

// "Build a study course / study guide / textbook ... from these sources": always a job, however many links it has.
export const asksForCourse = (text) => {
  const t = String(text ?? '');
  return /\b(build|create|make|write|generate)\b[^.\n]{0,40}\b(course|study guide|textbook|curriculum|lecture notes)\b/i.test(t) && /https?:\/\/|\bsources?\b|\bfiles?\b|\bfolder\b/i.test(t);
};
