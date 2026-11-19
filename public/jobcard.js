// The job strip: one compact line above the thread while the chat has a job checklist.
// It shows the job's title, done/total and the next 3 open items; after a review, "Round N · X/Y checks
// passed"; while the plan waits, an "Approve plan" button. The server sends the numbers
// (GET /api/chats/:id/job); this only draws them. Text goes in with textContent, never as HTML.

export function jobLine(job) {
  if (!job) return '';
  const next = (job.next ?? []).slice(0, 3);
  const review = job.review ? ` · Round ${job.review.round} · ${job.review.passed}/${job.review.total} checks passed` : '';
  const state = job.state === 'planning' ? ' · plan waiting for approval' : job.state === 'approved' ? ' · Plan approved — send any message to start' : '';
  const wait = job.wait?.text ? ` · ${job.wait.text}` : ''; // A job waiting for a writer or reviewer says when it tries again.
  return `${job.title}${state}${wait}${review} · ${job.done}/${job.total} done${next.length ? ` · next: ${next.join(' · ')}` : job.total ? ' · all done' : ''}`;
}

// onApprove: called when the Approve plan button is pressed (only shown while the job is in planning).
export function renderJob(strip, job, { onApprove = null } = {}) {
  const text = jobLine(job);
  strip.hidden = !text;
  strip.replaceChildren();
  if (!text) return;
  const line = document.createElement('span');
  line.className = 'job-line';
  line.textContent = text;
  strip.title = text;
  strip.append(line);
  if (job.state === 'planning' && onApprove) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'job-approve';
    button.textContent = 'Approve plan';
    button.addEventListener('click', () => { button.disabled = true; onApprove(); });
    strip.append(button);
  }
}
