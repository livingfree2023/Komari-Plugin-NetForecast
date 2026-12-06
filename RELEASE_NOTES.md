# v26.1206.2 — XSS 纵深防御加固 / Defense-in-depth XSS hardening

> 本版本在 v26.1206.1 安全修复的基础上进一步加固。v26.1206.1 已阻断匿名写入与诊断数据泄露；本版本确保即使未来出现新的写入路径，节点数据也无法在页面中执行脚本。若尚未升级到 v26.1206.1，请直接升级到本版本，并在 Komari 中重置节点 Agent token。
>
> This release builds on the v26.1206.1 security fix. v26.1206.1 blocked anonymous writes and the diagnostics leak; this release ensures node data cannot run script in the page even if a new write path appears in the future. If you have not yet upgraded to v26.1206.1, upgrade directly to this version and rotate node agent tokens in Komari.

## 🇨🇳 中文更新日志 (Changelog - zh_CN)

### 🚀 新增功能 (Features)
- 新增 `tests/xss.test.cjs` 并纳入 `npm test`：使用携带恶意标记的节点数据，分别验证服务端输出、管理看板、公开看板与前台浮出层均不会输出未转义的 HTML。

### 🐛 问题修复 (Bug Fixes)
- 管理看板与公开看板中剩余的节点字段（限额、已用/入站/出站/日均/预测流量、重置日、账期起止日期与天数、图表提示框日期）现已全部进行 HTML 转义。
- 修复 `escapeHtml(0)` 返回空字符串的问题，避免「剩余 0 天」等数值显示为空白。

### ⚡ 优化与改进 (Improvements)
- 新增服务端输出校验 `sanitizeForecastOutput`，作用于总览接口、RPC 与诊断导出的每个节点结果：
  - 数值字段强制为有限数字；
  - 日期字段必须符合 `YYYY-MM-DD`，状态与计费类型仅允许已知取值；
  - 文本字段移除尖括号与控制字符并限制长度（节点名称中的 `<`、`>` 将不再显示）。

---

## 🇬🇧 English Changelog (en)

### 🚀 Features
- Added `tests/xss.test.cjs` to `npm test`. It feeds node data containing hostile markup through the server output, the admin dashboard, the public dashboard, and the floating widget, and checks that none of them emit unescaped HTML.

### 🐛 Bug Fixes
- The remaining node fields in the admin and public dashboards are now HTML-escaped: the limit, used/inbound/outbound/daily-average/projected traffic, reset day, billing-cycle dates and day counts, and the chart tooltip date.
- Fixed `escapeHtml(0)` returning an empty string, so values such as "0 days remaining" no longer render blank.

### ⚡ Improvements
- Added server-side output validation, `sanitizeForecastOutput`, applied to every node result served by the overview endpoint, the RPC, and the diagnostics export:
  - Numeric fields are forced to finite numbers.
  - Dates must match `YYYY-MM-DD`; status and billing type must be known values.
  - Text fields have angle brackets and control characters removed and are length-capped (`<` and `>` no longer appear in node names).
