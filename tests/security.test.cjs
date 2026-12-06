'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../script.js'), 'utf8');

const CLIENT_UUID = '11111111-1111-4111-8111-111111111111';
const OVERVIEW = '/api/plugin/net-forecast/overview';
const EXPORT = '/api/plugin/net-forecast/export.json';
const UPDATE_QUOTA = '/api/plugin/net-forecast/update-quota';
const admin = { role: 'admin', principal: { type: 'user', user_uuid: 'admin-test' } };
const anonymous = {};

async function boot(config = { timezone_offset: 8 }) {
  const routes = new Map();
  const calls = [];
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-security-'));

  const server = {
    getConfig: async () => config,
    route: (method, routePath, handler) => routes.set(`${method} ${routePath}`, handler),
    cron() {},
    injectHTML() {},
    registerRPC() {},
    call: async (method, params) => {
      calls.push({ method, params });
      if (method === 'admin:listClients') {
        return [{ uuid: CLIENT_UUID, name: 'node-a', token: 'secret-token', traffic_limit: 0, traffic_limit_type: 'sum' }];
      }
      if (method === 'common:getNodesLatestStatus') return {};
      if (method === 'public:getRecordsByUUID') return { records: [] };
      if (method === 'admin:editClient') return null;
      return null;
    },
  };

  const sandbox = {
    require(name) {
      if (name === 'server') return server;
      if (name === 'fs') return fs;
      if (name === 'path') return path;
      throw new Error('unavailable in test: ' + name);
    },
    module: { exports: {} },
    console,
    Date,
    __storageDir__: storageDir,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'script.js' });
  await sandbox.module.exports.load();
  return { routes, calls, storageDir };
}

async function call(routes, method, routePath, body, context) {
  const handler = routes.get(`${method} ${routePath}`);
  assert.ok(handler, `missing route: ${method} ${routePath}`);
  let raw = '';
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { raw = value; },
  };
  await handler({
    context,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, res);
  return { status: res.statusCode, headers: res.headers, raw, json: raw ? JSON.parse(raw) : null };
}

test('anonymous overview body cannot poison the snapshot served to other visitors', async () => {
  const app = await boot();

  // 1) 正常访客先建立快照（来自核心数据库）
  const seeded = await call(app.routes, 'GET', OVERVIEW, undefined, anonymous);
  assert.equal(seeded.json.nodes[0].node_name, 'node-a');

  // 2) 匿名 POST 伪造节点名（原漏洞的投毒路径）
  const poison = {
    clients: [{ uuid: 'evil-node', name: '<img src=x onerror=alert(1)>', traffic_limit: 0, traffic_limit_type: 'sum' }],
    raw_records_map: { 'evil-node': { records: [] } },
  };
  const injected = await call(app.routes, 'POST', OVERVIEW, poison, anonymous);
  assert.equal(injected.status, 200);

  // 3) 其他访客再次读取，必须仍是核心数据
  const served = await call(app.routes, 'GET', OVERVIEW, undefined, anonymous);
  assert.equal(served.json.nodes.length, 1);
  assert.equal(served.json.nodes[0].node_name, 'node-a');
  assert.ok(!served.raw.includes('<img'), 'snapshot must not contain injected markup');
});

test('anonymous overview body is not persisted as traffic history', async () => {
  const app = await boot();
  const today = new Date().toISOString().slice(0, 10);

  await call(app.routes, 'POST', OVERVIEW, {
    clients: [{
      uuid: CLIENT_UUID,
      daily_history: [{ date: today, in_bytes: 999, out_bytes: 999, total_bytes: 1998 }],
    }],
  }, anonymous);

  const served = await call(app.routes, 'GET', OVERVIEW, undefined, anonymous);
  assert.equal(served.json.nodes[0].cumulative.billable_bytes, 0);
});

test('anonymous callers cannot update node quota', async () => {
  const app = await boot();

  const denied = await call(app.routes, 'POST', UPDATE_QUOTA, { uuid: CLIENT_UUID, traffic_limit: 0 }, anonymous);
  assert.equal(denied.status, 403);
  assert.equal(app.calls.filter(item => item.method === 'admin:editClient').length, 0);

  const allowed = await call(app.routes, 'POST', UPDATE_QUOTA,
    { uuid: CLIENT_UUID, traffic_limit: 1024, traffic_limit_type: 'sum' }, admin);
  assert.equal(allowed.status, 200);
  assert.equal(app.calls.filter(item => item.method === 'admin:editClient').length, 1);
});

test('export.json does not disclose client tokens to anonymous callers', async () => {
  const app = await boot();

  const anonymousExport = await call(app.routes, 'GET', EXPORT, undefined, anonymous);
  assert.equal(anonymousExport.status, 200);
  assert.ok(!anonymousExport.raw.includes('secret-token'), 'anonymous export must not contain tokens');
  assert.equal(anonymousExport.headers['Cache-Control'], 'no-store');

  const adminExport = await call(app.routes, 'GET', EXPORT, undefined, admin);
  assert.equal(adminExport.status, 200);
  assert.ok(adminExport.raw.includes('secret-token'), 'administrator export keeps full diagnostics');
  assert.equal(adminExport.headers['Cache-Control'], 'private, max-age=60');
});

test('widget escapes node-supplied strings before building markup', () => {
  const render = source.slice(source.indexOf('const WIDGET_BODY_HTML'), source.indexOf('\nasync function load()'));
  assert.match(render, /function esc\(/);
  assert.match(render, /class="nf-node-name">' \+ esc\(/);
  assert.match(render, /data-node-id="' \+ esc\(/);
});
