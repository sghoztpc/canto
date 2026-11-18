import test from 'node:test';
import assert from 'node:assert/strict';
import { chartPoints, contextFill, countdown, forecast, forecastText, pace, ringLevel, windowLength } from '../public/pace.js';

const H = 3600 * 1000;
const NOW = Date.UTC(2026, 10, 14, 12);

test('window lengths', () => {
  assert.equal(windowLength('five_hour'), 5 * H);
  assert.equal(windowLength('seven_day'), 7 * 24 * H);
  assert.equal(windowLength('seven_day_opus'), 7 * 24 * H);
  assert.equal(windowLength('something_else'), null);
});

test('rings turn yellow at 70 and red at 85', () => {
  assert.equal(ringLevel(69), 'ok');
  assert.equal(ringLevel(70), 'warn');
  assert.equal(ringLevel(84), 'warn');
  assert.equal(ringLevel(85), 'high');
});

test('pace is the share of the window that has passed', () => {
  // Resets in 2 hours, so 3 of the 5 hours have passed.
  assert.equal(pace(NOW + 2 * H, 5 * H, NOW), 0.6);
  assert.equal(pace(NOW - H, 5 * H, NOW), 1); // Already past the reset.
  assert.equal(pace(null, 5 * H, NOW), null);
});

test('forecast: running out before the reset', () => {
  // 3 hours in and 60% used: 100% comes 2 hours from now, which is the reset. 70% comes sooner.
  const f = forecast(75, NOW + 2 * H, 5 * H, NOW);
  assert.equal(f.out, true);
  assert.equal(f.at, NOW + 3 * H * (100 / 75) - 3 * H);
  assert.match(forecastText(f, () => '23:40'), /run out around 23:40/);
});

test('forecast: not running out', () => {
  const f = forecast(30, NOW + 2 * H, 5 * H, NOW); // 3 h in, 30% used: 50% by the reset.
  assert.deepEqual(f, { out: false, percent: 50 });
  assert.equal(forecastText(f), 'About 50% used by the reset.');
});

test('forecast: nothing to go on, or already full', () => {
  assert.equal(forecast(0, NOW + 2 * H, 5 * H, NOW), null);
  assert.equal(forecast(40, null, 5 * H, NOW), null);
  assert.equal(forecast(40, NOW + 6 * H, 5 * H, NOW), null); // The window has not started.
  assert.deepEqual(forecast(100, NOW + H, 5 * H, NOW), { out: true, at: NOW });
});

test('countdown', () => {
  assert.equal(countdown(NOW + 2 * H + 10 * 60000, NOW), '2 h 10 min');
  assert.equal(countdown(NOW + 45 * 60000, NOW), '45 min');
  assert.equal(countdown(NOW + 3 * 24 * H + 4 * H, NOW), '3 d 4 h');
  assert.equal(countdown(NOW + 2 * H, NOW), '2 h');
});

test('chart: samples in the window, then now, against the pace line', () => {
  const start = NOW + 2 * H - 5 * H;
  const samples = [
    { t: start - H, w: { five_hour: 90 } }, // Before this window.
    { t: start + H, w: { five_hour: 10 } },
    { t: start + 2 * H, w: { seven_day: 50 } }, // No figure for this window.
  ];
  const chart = chartPoints(samples, 'five_hour', 25, NOW + 2 * H, 5 * H, NOW);
  assert.deepEqual(chart.points, [{ x: 0.2, y: 0.1 }, { x: 0.6, y: 0.25 }]);
  assert.deepEqual(chart.pace, [{ x: 0, y: 0 }, { x: 1, y: 1 }]);
  assert.equal(chartPoints([], 'five_hour', 5, null, 5 * H, NOW), null);
});

test('context fill averages a reply\'s calls back to one call', () => {
  const turn = { calls: 4, input: 1000, cacheRead: 79000, cacheWrite: 0, output: 500 };
  assert.deepEqual(contextFill(turn, 200000), { tokens: 20000, percent: 10 });
  assert.equal(contextFill(null, 200000), null);
});
