// Komari 1.6.2 returns today's unfinished daily bucket with both totals at 0.
// That row must be treated as missing data, never as a counter reset.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const GB = 1e9;

function extract(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'missing ' + marker);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unbalanced ' + marker);
}

const records = [
  { time: '2026-12-11T00:00:00Z', net_in: 446177, net_out: 430707, net_total_down: 862.86 * GB, net_total_up: 843.36 * GB },
  { time: '2026-12-12T00:00:00Z', net_in: 275320, net_out: 267128, net_total_down: 886.57 * GB, net_total_up: 866.38 * GB },
  { time: '2026-12-13T00:00:00Z', net_in: 766694, net_out: 739081, net_total_down: 952.50 * GB, net_total_up: 929.96 * GB },
  { time: '2026-12-14T00:00:00Z', net_in: 75586, net_out: 75478, net_total_down: 0, net_total_up: 0 },
];
const now = new Date('2026-12-14T01:09:21Z');

for (const page of ['public.html', 'admin.html']) {
  test(`${page}: a 0/0 bucket does not count the lifetime counter as today's traffic`, () => {
    const source = fs.readFileSync(path.join(root, 'pages', page), 'utf8');
    const context = {};
    vm.runInNewContext([
      extract(source, 'function calcCounterDelta('),
      extract(source, 'function hasCounterTotals('),
      extract(source, 'function aggregateDailyFromRecords('),
      'this.aggregate = aggregateDailyFromRecords;',
    ].join('\n'), context);
    // UTC+0 keeps every bucket on its own date, matching the export.
    const days = context.aggregate(records, 930.45 * GB, 952.99 * GB, now, 0);
    const today = days.find(row => row.is_today);
    assert.equal(today.date, '2026-12-14');
    assert.ok(Math.abs(today.in_bytes - 0.49 * GB) < 1e6, `today in = ${today.in_bytes / GB} GB`);
    assert.ok(Math.abs(today.out_bytes - 0.49 * GB) < 1e6, `today out = ${today.out_bytes / GB} GB`);
  });
}

test('server counter points skip a 0/0 bucket', () => {
  const context = { require: () => ({}), module: { exports: {} } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'script.js'), 'utf8'), context);
  const points = context.readCounterPoints(records);
  assert.equal(points.length, 3);
  assert.ok(points.every(point => point.down > 0 && point.up > 0));
});
