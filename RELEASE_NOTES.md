# v26.1214.1 — 今日流量修正与 14 日均速预测 / Today-traffic fix and 14-day average forecast

> 本版本修复 Komari 1.6.2 下「今日流量」被计为节点整个生命周期计数的问题，并新增 14 日均速预测。升级后请打开一次管理看板，以覆盖服务器上已保存的错误当日记录。
>
> This release fixes "today" traffic being counted as the node's whole lifetime counter on Komari 1.6.2, and adds a 14-day average forecast. After upgrading, open the admin dashboard once so the bad row already saved on the server is overwritten.

## 🇨🇳 中文更新日志 (Changelog - zh_CN)

### 🚀 新增功能 (Features)
- 新增 14 日均速预测：图表中新增一条粉色虚线（与 7 日推算线同图显示），图例与提示框同时展示两种均速及对应周期累计。
- 新增「14日均速消耗」卡片（位于 7 日均速卡片旁），显示日均计费消耗与按此均速的周期预测。历史不足 14 天时按实际天数计算并标注「仅 N 天数据」；完全无历史时按本周期累计推算并标注。

### 🐛 问题修复 (Bug Fixes)
- Komari 1.6.2 返回的当日未完成记录 `net_total_up/down` 为 0，之前被当成计数器重置，导致把整个生命周期计数计入今日。现在只忽略末尾的 0/0 记录；Agent 重装后的计数重置逻辑保持不变。
- 后台定时采样此前读取了不存在的 `network.totalUp` 字段，一直拿不到计数器。现改为读取 `net_total_up/down`，并跳过处于非 agent 账期模式（返回周期累计而非原始计数）的节点。

### ⚡ 优化与改进 (Improvements)
- 7 日均速改为普通算术平均（不再按日期加权），与 14 日均速口径一致。告警状态、耗尽日期与浮出层仍以 7 日均速为准。注意：升级后 7 日均速与预测值会与旧版略有不同，且对近期突增的反应略慢。
- 两种均速均基于今日之前、有流量的完整日，跨账期重置计算（取速率）。

### 验证边界
- `npm test` 53 项全部通过（新增 0/0 记录、Agent 重装、14 日均速等用例）；两个看板以模拟数据在浏览器中渲染检查。未在真实 Komari 实例上端到端验证。

---

## 🇬🇧 English Changelog (en)

### 🚀 Features
- Added a 14-day average forecast: a second pink dashed line on the same chart as the 7-day forecast, with a legend entry and tooltip rows for both rates and both projected cycle totals.
- Added a "14-day average" card next to the 7-day card, showing the daily billable rate and the cycle projection at that rate. With fewer than 14 days of history it averages the available days and shows "only N days of data"; with no history it falls back to cycle usage and says so.

### 🐛 Bug Fixes
- Komari 1.6.2 returns today's unfinished record with `net_total_up/down` = 0. This was treated as a counter reset, adding the node's lifetime counter to today. Only trailing 0/0 records are now ignored; the agent-reinstall reset logic is unchanged.
- Background sampling read a `network.totalUp` field that does not exist, so it never got counters. It now reads `net_total_up/down` and skips nodes in a non-agent cycle mode, whose fields hold cycle totals instead of raw counters.

### ⚡ Improvements
- The 7-day average is now a plain mean (no recency weighting), matching the 14-day average. Status, exhaustion date and the floating widget still use the 7-day average. Expect slightly different 7-day rates and projections after upgrading, and a slower reaction to recent spikes.
- Both averages use past complete days with traffic and span billing resets, since the rate is what matters.

### Verification limits
- `npm test`: 53/53 pass (new cases for 0/0 records, agent reinstalls, and the 14-day average). Both dashboards were rendered with mock data in a browser. Not verified end to end on a live Komari instance.
