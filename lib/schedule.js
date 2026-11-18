// Scheduled tasks: when each one runs next. Tasks only run while Canto is open. A task
// that came due while it was closed runs once on the next start, not once per missed run.

import { randomUUID } from 'node:crypto';

const HOUR = 60 * 60 * 1000;

export class ScheduleError extends Error {}

export function nextRun(schedule, from = Date.now()) {
  if (schedule.type === 'hourly') return from + schedule.hours * HOUR;
  const [hour, minute] = schedule.time.split(':').map(Number);
  const next = new Date(from);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= from) next.setDate(next.getDate() + 1);
  return next.getTime();
}

export const isDue = (task, now = Date.now()) => task.enabled && !task.running && task.next <= now;

export function validateSchedule(input) {
  if (input?.type === 'daily') {
    const time = String(input.time ?? '');
    const match = time.match(/^(\d{2}):(\d{2})$/);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new ScheduleError('Choose a time of day.');
    return { type: 'daily', time };
  }
  if (input?.type === 'hourly') {
    const hours = Number(input.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new ScheduleError('Choose between 1 and 168 hours.');
    return { type: 'hourly', hours };
  }
  throw new ScheduleError('Choose how often this should run.');
}

export function createTask(input, now = Date.now()) {
  const name = String(input?.name ?? '').trim().slice(0, 60);
  const prompt = String(input?.prompt ?? '').trim().slice(0, 20_000);
  if (!name) throw new ScheduleError('Give this task a name.');
  if (!prompt) throw new ScheduleError('Write what the model should do.');
  if (typeof input?.provider !== 'string' || typeof input?.model !== 'string' || !input.model) throw new ScheduleError('Choose a model.');
  const schedule = validateSchedule(input.schedule);
  return {
    id: randomUUID(), name, prompt, provider: input.provider, model: input.model, schedule, enabled: true,
    next: nextRun(schedule, now), lastRun: null, lastError: null, runs: [], unseen: 0,
  };
}

export function describeSchedule(schedule) {
  if (schedule.type === 'hourly') return schedule.hours === 1 ? 'Every hour' : `Every ${schedule.hours} hours`;
  return `Every day at ${schedule.time}`;
}
