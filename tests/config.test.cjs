const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '../script.js'), 'utf8');

const admin = { role: 'admin', principal: { type: 'user', user_uuid: 'admin-test' } };

async function boot(config, options = {}) {
  const routes = new Map();
  const crons = [];
  const injections = [];
  const server = {
    getConfig: async () => { await new Promise(resolve => setImmediate(resolve)); if (config instanceof Error) throw config; return config; },
    route: (method, path, handler) => routes.set(`${method} ${path}`, handler),
    cron: (expr, handler) => crons.push({ expr, handler }),
    injectHTML: (...args) => injections.push(args),
    registerRPC() {},
    call: options.call,
  };
  const context = {
    require: name => {
      if (name === 'server') return server;
      if (name === 'fs' && options.disk) return options.disk;
      throw Error('Unavailable in test: ' + name);
    },
    Date: options.Date || Date,
    console,
    module: { exports: {} },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  await context.module.exports.load();
  return { context, routes, crons, injections };
}

test('delayed host config controls cron, widget and overview reset day including UTC zero', async () => {
  const config = { default_reset_day: 22, warning_threshold: 75, timezone_offset: 0, enable_floating_widget: false, auto_collect_cron: '*/7 * * * *' };
  const app = await boot(config, { call: async method => method === 'admin:listClients' ? [{ uuid: 'test', name: 'test', traffic_limit: 1000 }] : {} });
  let settings;
  await app.routes.get('GET /api/plugin/net-forecast/config')({}, { setHeader() {}, end: body => { settings = JSON.parse(body); } });
  assert.deepEqual(settings.config, config);
  assert.equal(app.crons[0].expr, '*/7 * * * *');
  assert.equal(app.injections.length, 0);
  let result;
  await app.routes.get('POST /api/plugin/net-forecast/overview')({ context: admin, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clients: [{ uuid: 'test', name: 'test', traffic_limit: 1000 }] }) }, {
    setHeader() {}, end: body => { result = JSON.parse(body); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.summary.timezone_offset, 0);
  assert.equal(result.nodes[0].traffic_reset_day, 22);
  assert.match(result.nodes[0].reset_day_desc, /22/);
  const forecast = app.context.calculateNodeForecast;
  assert.equal(forecast([], { uuid: 'test', traffic_reset_day: 12 }, 75, new Date(), 0, 22).traffic_reset_day, 12);
  assert.equal(forecast([], { uuid: 'test', traffic_reset_day: 12, expired_at: '2027-10-18' }, 75, new Date(), 0, 22).traffic_reset_day, 18);
});

function memoryDisk() {
  const files = new Map();
  return {
    existsSync: key => files.has(key), mkdirSync() {},
    readFileSync: key => files.get(key), writeFileSync: (key, value) => files.set(key, value),
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  };
}

function fixedClock(value) {
  const time = () => Date.parse(typeof value === 'function' ? value() : value);
  return class extends Date {
    constructor(...args) { super(...(args.length ? args : [time()])); }
    static now() { return time(); }
  };
}

async function route(app, name, body, context = admin, headers = { 'content-type': 'application/json' }) {
  let result;
  const response = { setHeader() {}, end(value) { result = JSON.parse(value); } };
  await app.routes.get(name)({ context, headers, body: body === undefined ? undefined : JSON.stringify(body) }, response);
  return [response.statusCode || 200, result];
}

test('trusted refinement repairs old break once and persists across a restart and expired fine history', async () => {
  const uuid = 'rebase-node';
  const disk = memoryDisk();
  const config = { timezone_offset: 8, default_reset_day: 22 };
  const date = '2026-11-30';
  const start = '2026-11-30T00:';
  const record = (time, down, up, net_in = 2, net_out = 2) => ({time, net_total_down: down, net_total_up: up, net_in, net_out});
  const fine = [
    record(start + '35:00Z', 10000, 10000),
    record(start + '40:00Z', 10600, 10600),
    record(start + '45:00Z', 9000000000, 8000000000),
    record(start + '50:00Z', 9000000600, 8000000600),
  ];
  const coarse = [record('2026-11-29T00:00:00Z', 9900, 9800), record(start + '00:00Z', 9000002000, 8000003000)];
  const down = coarse[1].net_total_down - coarse[0].net_total_down;
  const up = coarse[1].net_total_up - coarse[0].net_total_up;
  const body = { clients: [{ uuid, daily_history: [{ date, in_bytes: down, out_bytes: up, total_bytes: down + up }] }],
    raw_records_map: { [uuid]: { records: coarse } } };
  let probes = 0;
  const call = async method => {
    if (method === 'public:getRecordsByUUID') { probes++; return { records: fine }; }
    if (method === 'admin:listClients') return [{ uuid }];
    return {};
  };
  const runtime = await boot(config, { disk, call, Date: fixedClock('2026-12-01T06:40:00Z') });
  const overview = 'POST /api/plugin/net-forecast/overview';
  const [, raw] = await route(runtime, overview, body, {});
  assert.equal(raw.nodes[0].cumulative.billable_bytes, 0, 'anonymous history must be ignored');
  assert.equal(probes, 0);
  const [, corrected] = await route(runtime, overview, body);
  assert.equal(corrected.nodes[0].cumulative.billable_bytes, 6500);
  assert.equal(probes, 1);
  const restarted = await boot(config, { disk, call, Date: fixedClock('2026-12-06T06:40:00Z') });
  const [, replay] = await route(restarted, overview, body);
  assert.equal(replay.nodes[0].cumulative.billable_bytes, 6500);
  assert.equal(probes, 1);
});

test('background sampling waits for fine evidence and skips an agent counter break', async () => {
  const uuid = 'cron-node';
  let time = '2026-11-30T00:44:00Z';
  let current = [10600, 10600];
  let complete = false;
  const fine = [
    ['35', 10000, 10000], ['40', 10600, 10600],
    ['45', 9000000000, 8000000000], ['50', 9000000600, 8000000600],
  ].map(([minute, net_total_down, net_total_up]) => ({
    time: '2026-11-30T00:' + minute + ':00Z', net_total_down, net_total_up, net_in: 2, net_out: 2,
  }));
  const call = async method => {
    if (method === 'admin:listClients') return [{ uuid }];
    if (method === 'common:getNodesLatestStatus') return {
      [uuid]: { client: uuid, net_total_down: current[0], net_total_up: current[1], net_in: 2, net_out: 2 },
    };
    if (method === 'public:getRecordsByUUID') return { records: complete ? fine : fine.slice(0, -1) };
    return {};
  };
  const runtime = await boot({ timezone_offset: 8 }, { disk: memoryDisk(), call, Date: fixedClock(() => time) });
  await runtime.crons[0].handler();
  time = '2026-11-30T00:47:00Z';
  current = [9000000200, 8000000200];
  await runtime.crons[0].handler();
  const [, pending] = await route(runtime, 'GET /api/plugin/net-forecast/export.json', undefined);
  assert.equal(pending.nodes[0].cumulative.billable_bytes, 0);
  time = '2026-11-30T00:53:00Z';
  complete = true;
  current = [9000000600, 8000000600];
  await runtime.crons[0].handler();
  const [, repaired] = await route(runtime, 'GET /api/plugin/net-forecast/export.json', undefined);
  assert.equal(repaired.nodes[0].cumulative.billable_bytes, 1200);
});

test('background sampling ignores ledger cycle totals from a non-agent Komari node', async () => {
  // Next Komari release: the status API reports cycle totals for non-agent nodes, while
  // the admin page syncs raw NIC counters. Mixing them would read as a counter reset.
  const uuid = 'ledger-node';
  const raw = 952e9;
  let time = '2026-12-14T00:40:00Z';
  const call = async method => {
    if (method === 'admin:listClients') return [{ uuid }];
    if (method === 'common:getNodesLatestStatus') return {
      [uuid]: { client: uuid, net_total_down: 100e9, net_total_up: 100e9, net_in: 2, net_out: 2, traffic_cycle_mode: 'monthly' },
    };
    return {};
  };
  const runtime = await boot({ timezone_offset: 8 }, { disk: memoryDisk(), call, Date: fixedClock(() => time) });
  const sync = { clients: [{ uuid, net_total_down: raw, net_total_up: raw, daily_history: [] }] };
  await route(runtime, 'POST /api/plugin/net-forecast/overview', sync);
  await runtime.crons[0].handler();
  // A fresh admin sync recomputes from stored history instead of the cached snapshot.
  const [, overview] = await route(runtime, 'POST /api/plugin/net-forecast/overview', sync);
  assert.equal(overview.nodes[0].cumulative.physical_total, 0);
});

test('only admins can persist or revoke a calibration anchored to their fresh node sync', async () => {
  const uuid = 'manual-node';
  const disk = memoryDisk();
  const now = fixedClock('2026-12-01T06:40:00Z');
  const config = { timezone_offset: 8, default_reset_day: 22 };
  const client = { uuid, traffic_limit: 100000, net_total_down: 1000, net_total_up: 2000 };
  const call = async method => method === 'admin:listClients' ? [client] : {};
  const body = (incoming, outgoing, sampleTime = now.now()) => ({
    clients: [{ ...client, daily_history: [{ date: '2026-12-01', in_bytes: incoming, out_bytes: outgoing, total_bytes: incoming + outgoing }] }],
    raw_records_map: { [uuid]: { records: [{ time: '2026-12-01T00:00:00Z', net_total_down: 1000, net_total_up: 2000 }],
      net_total_down: 1000, net_total_up: 2000, live_sample_at: sampleTime } },
  });
  const runtime = await boot(config, { disk, call, Date: now });
  const calibration = 'POST /api/plugin/net-forecast/calibration';
  const overview = 'POST /api/plugin/net-forecast/overview';
  const update = { uuid, used_bytes: 600 };
  assert.equal((await route(runtime, calibration, update, {}))[0], 403);
  assert.equal((await route(runtime, calibration, update, admin, {}))[0], 415);
  await route(runtime, overview, body(90, 80, now.now() - 600000));
  assert.equal((await route(runtime, calibration, update))[0], 409);
  await route(runtime, overview, body(90, 80));
  await route(runtime, overview, body(100, 100), {});
  assert.equal((await route(runtime, calibration, update))[0], 200);
  const restarted = await boot(config, { disk, call, Date: now });
  const [, calibrated] = await route(restarted, overview, body(100, 100));
  assert.equal(calibrated.nodes[0].cumulative.billable_bytes, 630);
  assert.equal(calibrated.nodes[0].calibration.used_bytes, 600);
  const clear = { uuid, operation: 'clear' };
  assert.equal((await route(restarted, calibration, clear, {}))[0], 403);
  assert.equal((await route(restarted, calibration, clear))[0], 200);
  const [, uncalibrated] = await route(restarted, overview, body(100, 100));
  assert.equal(uncalibrated.nodes[0].cumulative.billable_bytes, 200);
  assert.equal(uncalibrated.nodes[0].calibration, undefined);
});

test('empty host config retains documented defaults', async () => {
  const app = await boot({});
  assert.equal(app.crons[0].expr, '*/10 * * * *');
  assert.equal(app.injections.length, 1);
});


test('host config rejection fails initialization instead of silently using defaults', async () => {
  await assert.rejects(boot(new Error('configuration unavailable')), /configuration unavailable/);
});

test('overview preserves synced usage without adding the same live increment twice', async () => {
  const client = { uuid: 'synced', traffic_limit: 10000 };
  const { routes } = await boot({ timezone_offset: 0 }, { call: async method => method === 'admin:listClients' ? [{ ...client }] : {} });
  const handler = routes.get('POST /api/plugin/net-forecast/overview');
  const today = new Date().toISOString().slice(0, 10);

  async function sync(update) {
    let response;
    await handler({ context: admin, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clients: [{ ...client, ...update }] }) }, {
      setHeader() {}, end: body => { response = JSON.parse(body); },
    });
    assert.equal(response.ok, true);
    return response.nodes[0].cumulative.billable_bytes;
  }

  assert.equal(await sync({ net_total_down: 1000, net_total_up: 2000 }), 0);
  const daily = { date: today, timestamp: Date.now(), in_bytes: 20, out_bytes: 30 };
  assert.equal(await sync({ net_total_down: 1020, net_total_up: 2030, daily_history: [daily] }), 50);
  assert.equal(await sync({ net_in: 400, net_out: 500, fetch_failed: true, daily_history: [] }), 50);
  assert.equal(await sync({ net_total_down: 1022, net_total_up: 2033 }), 55);
});

test('anonymous callers cannot poison overview, read diagnostics or edit quotas', async () => {
  const core = { uuid: 'real-node', name: 'Real Node', token: 'SECRET_TOKEN_123', ipv4: '203.0.113.9', traffic_limit: 1000 };
  const edits = [];
  const call = async (method, payload) => {
    if (method === 'admin:listClients') return [{ ...core }];
    if (method === 'admin:editClient') { edits.push(payload); return {}; }
    return {};
  };
  const runtime = await boot({ timezone_offset: 8 }, { call });
  const overview = 'POST /api/plugin/net-forecast/overview';
  const evil = '<img src=x onerror=alert(1)>';
  const poison = { clients: [{ uuid: 'real-node', name: evil, traffic_limit: 1 }, { uuid: 'fake', name: evil }] };
  // 匿名 JSON / 匿名 text/plain 投毒均被忽略
  const [, anon] = await route(runtime, overview, poison, {});
  const [, plain] = await route(runtime, overview, poison, admin, { 'content-type': 'text/plain' });
  for (const res of [anon, plain]) {
    assert.equal(res.nodes.length, 1);
    assert.equal(res.nodes[0].node_name, 'Real Node');
    assert.equal(res.nodes[0].traffic_limit_bytes, 1000);
  }
  // 管理员上报也不能改写节点身份字段或注入未知节点
  const [, adm] = await route(runtime, overview, poison);
  assert.equal(adm.nodes.length, 1);
  assert.equal(adm.nodes[0].node_name, 'Real Node');
  const [, cached] = await route(runtime, 'GET /api/plugin/net-forecast/overview', undefined, {});
  assert.ok(!JSON.stringify(cached).includes('onerror'));

  for (const path of ['export.json', 'debug.json', 'debug']) {
    const [status, body] = await route(runtime, 'GET /api/plugin/net-forecast/' + path, undefined, {});
    assert.equal(status, 403);
    assert.ok(!JSON.stringify(body).includes('SECRET_TOKEN_123'));
  }
  const [okStatus, dump] = await route(runtime, 'GET /api/plugin/net-forecast/debug.json');
  assert.equal(okStatus, 200);
  assert.ok(!JSON.stringify(dump).includes('SECRET_TOKEN_123'), 'admin diagnostics must not include agent tokens');

  const quota = 'POST /api/plugin/net-forecast/update-quota';
  const update = { uuid: 'real-node', traffic_limit: 5, traffic_limit_type: 'sum' };
  assert.equal((await route(runtime, quota, update, {}))[0], 403);
  assert.equal((await route(runtime, quota, update, admin, { 'content-type': 'text/plain' }))[0], 415);
  assert.equal((await route(runtime, quota, { ...update, uuid: 'fake' }))[0], 404);
  assert.equal(edits.length, 0);
  assert.equal((await route(runtime, quota, update))[0], 200);
  assert.equal(edits.length, 1);
});
