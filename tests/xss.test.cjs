// Hostile-field rendering tests: every string a node can carry must reach HTML escaped.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { body } = require('./widget-source.cjs');

const root = path.join(__dirname, '..');
const EVIL = '"><img src=x onerror=alert(1)><script>alert(2)</script>';

// Extract a top-level declaration (function or const object) by balanced braces.
function extract(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'missing ' + marker);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1) + (marker.startsWith('const') ? ';' : '');
  }
  throw new Error('unbalanced ' + marker);
}

function hostileNode() {
  return {
    node_id: "a');alert(1);//" + EVIL,
    node_name: EVIL,
    status: 'CRITICAL',
    has_quota: true,
    has_expired_at: true,
    traffic_limit_bytes: 100,
    traffic_limit_formatted: EVIL,
    traffic_limit_type: EVIL,
    traffic_reset_day: EVIL,
    usage_ratio: EVIL,
    warning_message: EVIL,
    fetch_failed: true,
    fetch_error: EVIL,
    calibration: null,
    cycle: { cycleStart: EVIL, cycleEnd: EVIL, daysRemaining: EVIL, daysElapsed: EVIL, daysTotal: EVIL },
    cumulative: { billable_bytes: EVIL, billable_formatted: EVIL, in_formatted: EVIL, out_formatted: EVIL },
    daily_avg: { billable_formatted: EVIL, in_bytes: EVIL, out_bytes: EVIL },
    projected: { billable_formatted: EVIL },
  };
}

function assertNoMarkup(html, where) {
  assert.ok(!/<img|<script/i.test(html), where + ' rendered raw markup');
  for (const [, id] of html.matchAll(/onclick="[A-Za-z]+\('([^']*)'\)"/g)) {
    assert.match(id, /^[A-Za-z0-9_.-]*$/, where + ' onclick id not restricted');
  }
}

test('server output sanitizer strips markup and coerces every field', () => {
  const ctx = { console, Date, module: { exports: {} }, require: name => { if (name === 'server') return {}; throw Error('unavailable'); } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'script.js'), 'utf8'), ctx);
  const out = ctx.calculateNodeForecast([], {
    uuid: EVIL, name: EVIL, tags: [EVIL, EVIL], group: EVIL, traffic_limit: EVIL, traffic_limit_type: EVIL,
    expired_at: EVIL, traffic_reset_day: EVIL, fetch_failed: true, fetch_error: EVIL,
  }, 90, new Date('2026-12-06T00:00:00Z'), 8, 1);
  const json = JSON.stringify(out);
  assert.ok(!/[<>]/.test(json), 'server output contains < or >: ' + json.slice(0, 200));
  assert.equal(out.traffic_limit_type, 'sum');
  assert.ok(['SAFE', 'WARNING', 'CRITICAL', 'NO_QUOTA'].includes(out.status));
  for (const v of [out.traffic_limit_bytes, out.traffic_reset_day, out.usage_ratio, out.cycle.daysRemaining]) {
    assert.equal(typeof v, 'number'); assert.ok(Number.isFinite(v));
  }
  assert.match(out.cycle.cycleStart, /^\d{4}-\d{2}-\d{2}$/);
  for (const p of out.chart_series) assert.match(p.date, /^(\d{4}-\d{2}-\d{2})?$/);
  // Display text is kept (minus angle brackets) so legitimate names still show.
  assert.ok(out.node_name.includes('img src=x onerror=alert(1)'));
});

for (const page of ['admin.html', 'public.html']) {
  test(`${page} escapes every hostile node field in the node cards`, () => {
    const html = fs.readFileSync(path.join(root, 'pages', page), 'utf8');
    const code = [
      extract(html, 'const THRESHOLD_MODES = {'),
      extract(html, 'function formatBytes('),
      extract(html, 'function escapeHtml('),
      extract(html, 'function safeId('),
      extract(html, 'function renderNodeCards('),
      'renderNodeCards();',
    ].join('\n');
    const cards = [];
    const container = { innerHTML: '', appendChild: c => cards.push(c) };
    const ctx = {
      state: { rawNodes: [hostileNode(), { ...hostileNode(), status: 'WARNING' }] },
      document: {
        getElementById: () => container,
        createElement: () => ({ setAttribute() {}, innerHTML: '' }),
      },
      setTimeout() {},
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    assert.equal(cards.length, 2);
    for (const card of cards) assertNoMarkup(card.innerHTML, page);
  });
}

test('floating widget escapes hostile node fields', () => {
  const script = body.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(extract(script, 'function nfEsc(') + extract(script, 'function nfNum('), ctx);
  const escaped = ctx.nfEsc(EVIL + "'`");
  assert.ok(!/[<>"'`]/.test(escaped));
  assert.equal(ctx.nfEsc(0), '0');
  assert.equal(ctx.nfNum(EVIL), 0);
  // Every node-derived value interpolated into the card markup goes through nfEsc / nfNum.
  const render = extract(script, 'function renderList(');
  const html = render.slice(render.indexOf('filtered.forEach'));
  for (const field of ['n.node_name', 'n.node_id', 'n.traffic_limit_type', 'billable_formatted']) {
    for (const [line] of html.matchAll(new RegExp('.*' + field.replace('.', '\\.') + '.*', 'g'))) {
      assert.ok(/nfEsc\(|nfNum\(/.test(line), 'unescaped widget field: ' + line.trim());
    }
  }
});
