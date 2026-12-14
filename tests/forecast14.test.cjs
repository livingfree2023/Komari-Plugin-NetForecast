// 14-day average forecast: window, short-history labelling, cycle independence and chart line.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const context = { require: () => ({}), module: { exports: {} } };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../script.js'), 'utf8'), context);

const now = new Date('2026-11-20T04:00:00Z'); // today = 2026-11-20 (UTC+8)
const node = { uuid: 'n', expired_at: '2026-12-15', traffic_limit: 0 }; // cycle starts 11-15
const day = (d, n) => ({ date: `2026-11-${String(d).padStart(2, '0')}`, in_bytes: n, out_bytes: 0, total_bytes: n });

test('14-day average is a plain mean of the last 14 past days, ignoring the cycle start', () => {
  // 20 past days: days 1..19 carry 100, except 6..19 which carry 10*d. Today (20) is excluded.
  const history = [];
  for (let d = 1; d <= 19; d++) history.push(day(d, d >= 6 ? 10 * d : 100));
  history.push(day(20, 999999));
  const r = context.calculateNodeForecast(history, node, 90, now, 8);
  const expected = Math.round([...Array(14).keys()].map(i => 10 * (6 + i)).reduce((a, b) => a + b) / 14);
  assert.equal(r.cycle.cycleStart, '2026-11-15');
  assert.equal(r.daily_avg_14.in_bytes, expected);
  assert.equal(r.daily_avg_14.days, 14);
  assert.equal(r.daily_avg.days, 7);
  assert.equal(r.daily_avg.in_bytes, 160); // 7-day is a plain mean too: days 13..19 → 10*d
});

test('short history uses the available days and reports how many', () => {
  const history = [day(17, 300), day(18, 0), day(19, 600), day(20, 50)];
  const r = context.calculateNodeForecast(history, node, 90, now, 8);
  assert.equal(r.daily_avg_14.days, 2); // the empty day 18 is treated as missing, not as zero usage
  assert.equal(r.daily_avg_14.in_bytes, 450);
});

test('no past days falls back to cycle usage / elapsed days with days = 0', () => {
  const r = context.calculateNodeForecast([day(20, 500)], node, 90, now, 8);
  assert.equal(r.daily_avg_14.days, 0);
  assert.equal(r.daily_avg_14.in_bytes, r.daily_avg.in_bytes);
});

test('the 14-day line starts at today and ends at the 14-day projection; status still uses 7-day', () => {
  const history = [];
  for (let d = 1; d <= 19; d++) history.push(day(d, d >= 13 ? 1000 : 10));
  const limited = { ...node, traffic_limit: 1e9 };
  const r = context.calculateNodeForecast(history, limited, 90, now, 8);
  const series = r.chart_series;
  const todayIdx = series.findIndex(p => p.is_today);
  assert.equal(series[todayIdx].cumulative_billable_14, null);
  assert.ok(series.slice(todayIdx + 1).every(p => typeof p.cumulative_billable_14 === 'number'));
  assert.equal(series.at(-1).cumulative_billable_14, r.projected_14.billable_bytes);
  assert.equal(series.at(-1).cumulative_billable, r.projected.billable_bytes);
  assert.ok(r.projected_14.billable_bytes < r.projected.billable_bytes);
  assert.equal(r.usage_ratio, r.projected.billable_bytes / 1e9);
});

test('buildCycleSeries without 14-day args emits no 14-day line', () => {
  const cycle = context.calculateBillingCycle(15, now, 8);
  const s = context.buildCycleSeries([day(19, 5)], 'sum', cycle, 1, 1, 0, 0, 0, now, 8);
  assert.ok(s.every(p => p.cumulative_billable_14 === undefined));
});
