// Komari 1.6.2 returns today's unfinished daily bucket with both totals at 0.
// That trailing row is missing data, never a counter reset. A reinstalled agent
// (counters restart, possibly with a real 0/0 record) must still count from 0.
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

const day = (date, down, up, rates = 1000) =>
  ({ time: `${date}T00:00:00Z`, net_in: rates, net_out: rates, net_total_down: down * GB, net_total_up: up * GB });
const near = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected * GB) < 1e6, `${label} = ${actual / GB} GB, expected ${expected} GB`);

for (const page of ['public.html', 'admin.html']) {
  const source = fs.readFileSync(path.join(root, 'pages', page), 'utf8');
  const context = {};
  vm.runInNewContext([
    extract(source, 'function calcCounterDelta('),
    extract(source, 'function trailingEmptyCounterRecords('),
    extract(source, 'function aggregateDailyFromRecords('),
    'this.aggregate = aggregateDailyFromRecords;',
  ].join('\n'), context);
  // UTC+0 keeps every bucket on its own date.
  const aggregate = (rows, liveDown, liveUp) => context.aggregate(rows, liveUp * GB, liveDown * GB, now, 0);
  const byDate = rows => Object.fromEntries(rows.map(row => [row.date, row]));

  test(`${page}: today's 0/0 bucket does not count the lifetime counter`, () => {
    const today = aggregate(records, 952.99, 930.45).find(row => row.is_today);
    assert.equal(today.date, '2026-12-14');
    near(today.in_bytes, 0.49, 'today in');
    near(today.out_bytes, 0.49, 'today out');
  });

  test(`${page}: next Komari release fills today's bucket with the latest counter`, () => {
    // Komari snapshot 2612140838: the newest daily bucket carries the last counter so far.
    const days = byDate(aggregate([day('2026-12-12', 886.57, 866.38), day('2026-12-13', 952.5, 929.96), day('2026-12-14', 952.8, 930.2)], 952.99, 930.45));
    near(days['2026-12-13'].in_bytes, 65.93, 'yesterday in');
    near(days['2026-12-14'].in_bytes, 0.49, 'today in');
    near(days['2026-12-14'].out_bytes, 0.49, 'today out');
  });

  test(`${page}: reinstall whose first record is a real 0/0 counts from 0`, () => {
    // Old counter was small, so the new counter passes it: only a reset keeps the 3 GB.
    const days = byDate(aggregate([
      day('2026-12-11', 1, 1), day('2026-12-12', 0, 0), day('2026-12-13', 3, 3), day('2026-12-14', 0, 0),
    ], 3.5, 3.5));
    near(days['2026-12-13'].in_bytes, 3, 'day after reinstall in');
    near(days['2026-12-13'].out_bytes, 3, 'day after reinstall out');
    near(days['2026-12-14'].in_bytes, 0.5, 'today in');
  });

  test(`${page}: reinstall in the middle of today counts the new counter from 0`, () => {
    // Today's bucket is Komari's 0/0; the live counter restarted at 2 GB.
    const today = aggregate([day('2026-12-12', 886.57, 866.38), day('2026-12-13', 952.5, 929.96), day('2026-12-14', 0, 0)], 2, 2)
      .find(row => row.is_today);
    near(today.in_bytes, 2, 'today in');
    near(today.out_bytes, 2, 'today out');
  });

  test(`${page}: reinstall between two past buckets counts from 0`, () => {
    const days = byDate(aggregate([day('2026-12-12', 900, 900), day('2026-12-13', 4, 5), day('2026-12-14', 0, 0)], 4.5, 5.5));
    near(days['2026-12-13'].in_bytes, 4, 'reinstall day in');
    near(days['2026-12-13'].out_bytes, 5, 'reinstall day out');
  });
}

test('server counter points drop only the trailing 0/0 bucket', () => {
  const context = { require: () => ({}), module: { exports: {} } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'script.js'), 'utf8'), context);
  const points = context.readCounterPoints(records);
  assert.equal(points.length, 3);
  assert.ok(points.every(point => point.down > 0 && point.up > 0));
  // A 0/0 point followed by real counters is a reinstall and must stay.
  const reinstall = context.readCounterPoints([day('2026-12-11', 1, 1), day('2026-12-12', 0, 0), day('2026-12-13', 3, 3)]);
  assert.equal(JSON.stringify(reinstall.map(point => point.down / GB)), "[1,0,3]");
});
