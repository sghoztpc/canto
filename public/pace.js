// The maths behind the usage bubble and panel: pace, forecast, the chart's points and the
// colour of a ring. No page code here, so it can be tested on its own.

const HOUR = 3600 * 1000;
export const WINDOW_LENGTH = { five_hour: 5 * HOUR, seven_day: 7 * 24 * HOUR };

// How long a limit's window is. The per-model weekly limits are 7 days too.
export function windowLength(id) {
  return WINDOW_LENGTH[id] ?? (String(id).startsWith('seven_day') ? WINDOW_LENGTH.seven_day : null);
}

// The ring and bar turn yellow at 70% and red at 85%.
export const ringLevel = (percent) => (percent >= 85 ? 'high' : percent >= 70 ? 'warn' : 'ok');

// Where you "should" be by now: the share of the window that has passed, 0 to 1.
// The window started one length before it resets.
export function pace(resetsAt, length, now = Date.now()) {
  if (!resetsAt || !length) return null;
  return Math.min(1, Math.max(0, (now - (resetsAt - length)) / length));
}

// A straight line from the start of the window to now, carried forward. Either the 100% mark
// comes before the reset ({ out: true, at }), or it doesn't ({ out: false, percent }, the
// share expected to be used by the reset). Null when there is nothing to go on yet.
export function forecast(percent, resetsAt, length, now = Date.now()) {
  if (!resetsAt || !length || !Number.isFinite(percent)) return null;
  const start = resetsAt - length;
  const elapsed = now - start;
  if (elapsed <= 0 || percent <= 0) return null;
  if (percent >= 100) return { out: true, at: now };
  const at = start + (elapsed * 100) / percent;
  if (at < resetsAt) return { out: true, at };
  return { out: false, percent: Math.round((percent * length) / elapsed) };
}

// "2 h 10 min", "45 min" or "3 d 4 h": how long until a reset.
export function countdown(at, now = Date.now()) {
  const minutes = Math.max(1, Math.ceil((at - now) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days) return hours ? `${days} d ${hours} h` : `${days} d`;
  return [hours ? `${hours} h` : null, mins ? `${mins} min` : null].filter(Boolean).join(' ');
}

// "18:46" today, "Sun 18:46" on another day: a weekly limit can run out days from now.
const clock = (at) => {
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return when.toDateString() === new Date().toDateString() ? time : `${when.toLocaleDateString('en-GB', { weekday: 'short' })} ${time}`;
};

export function forecastText(f, format = clock) {
  if (!f) return '';
  return f.out ? `At this pace you run out around ${format(f.at)}.` : `About ${f.percent}% used by the reset.`;
}

// The chart of the current window: the samples inside it plus now, as points from 0 to 1 across
// (time) and up (percent), and the dashed pace line from 0% at the start to 100% at the reset.
export function chartPoints(samples, id, percent, resetsAt, length, now = Date.now()) {
  if (!resetsAt || !length) return null;
  const start = resetsAt - length;
  const x = (t) => Math.min(1, Math.max(0, (t - start) / length));
  const y = (p) => Math.min(1, Math.max(0, p / 100));
  const points = (samples ?? [])
    .filter((s) => s.t >= start && s.t <= now && Number.isFinite(s.w?.[id]))
    .map((s) => ({ x: x(s.t), y: y(s.w[id]) }));
  points.push({ x: x(now), y: y(percent) });
  return { points, pace: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };
}

// How full the context is: the share of the model's window the last call read. A reply with
// tool calls adds the calls together, so it is divided back to one call's average.
export function contextFill(lastTurn, windowSize) {
  if (!lastTurn?.calls || !windowSize) return null;
  const perCall = (lastTurn.input + lastTurn.cacheRead + lastTurn.cacheWrite) / lastTurn.calls;
  return { tokens: Math.round(perCall), percent: Math.min(100, Math.round((100 * perCall) / windowSize)) };
}
