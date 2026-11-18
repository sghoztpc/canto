// The job strip: one compact line above the thread while the chat has a job checklist.
// It shows the job's title, done/total and the next 3 open items. The server sends the numbers
// (GET /api/chats/:id/job); this only draws them. Text goes in with textContent, never as HTML.

export function jobLine(job) {
  if (!job) return '';
  const next = (job.next ?? []).slice(0, 3);
  const review = job.review ? ` · Round ${job.review.round} · ${job.review.passed}/${job.review.total} checks passed` : '';
  return `${job.title}${review} · ${job.done}/${job.total} done${next.length ? ` · next: ${next.join(' · ')}` : job.total ? ' · all done' : ''}`;
}

export function renderJob(strip, job) {
  const text = jobLine(job);
  strip.hidden = !text;
  strip.textContent = text;
  strip.title = text;
}
