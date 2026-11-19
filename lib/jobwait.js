// A job that cannot move because no model of the role can run (every writer or reviewer is resting, used up or
// not set up) waits and tries again by itself, instead of stopping. This holds the rules; the timers are in
// server.js. The chat gets ONE message when the wait starts; after that the wait shows only on the job strip
// ("Waiting for a writer, next try 02:15"), and a retry that works posts nothing extra.

export const WAIT_MS = 15 * 60_000;

const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

// The text of the strip while waiting. kind: 'writer' or 'review'.
export const waitText = (kind, next) => (kind === 'review' ? `Review waiting for a model, next try ${clock(next)}` : `Waiting for a writer, next try ${clock(next)}`);

// What the page is told: null when nothing waits.
export const waitView = (wait) => (wait ? { kind: wait.kind, next: wait.next, text: waitText(wait.kind, wait.next) } : null);

// The one message posted when a wait starts. noticed: which waits already said so. Returns the text to post, or null.
export function waitNotice(noticed, kind, text) {
  return noticed?.[kind] ? null : text;
}

// The message of the review wait.
export const REVIEW_WAIT_NOTICE = 'No reviewer model can run now, so the review waits. Canto tries again every 15 minutes, and whenever you send a message. The job strip shows the next try.';
