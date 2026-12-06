# v26.1206.1 — 安全修复：诊断接口鉴权与存储型 XSS / Security fix: authenticated diagnostics and stored XSS

> ⚠️ **强烈建议所有用户立即升级。** 旧版本的诊断接口会向匿名访问者暴露节点 Agent token。升级后请在 Komari 中**重置受影响节点的 Agent token**。
>
> ⚠️ **All users should upgrade immediately.** Earlier versions exposed node agent tokens to anonymous visitors through the diagnostics endpoint. After upgrading, **rotate the agent tokens** of affected nodes in Komari.

## 🇨🇳 中文更新日志 (Changelog - zh_CN)

### 🚀 新增功能 (Features)
- 新增安全回归测试，覆盖匿名投毒、诊断接口鉴权、token 脱敏与限额修改鉴权。

### 🐛 问题修复 (Bug Fixes)
- **[高危] 诊断接口未鉴权导致 token 泄露**：`/api/plugin/net-forecast/export.json`、`/debug.json`、`/debug` 现仅限已登录的 Komari 管理员访问，匿名请求返回 403。即使是管理员，输出中也会移除节点 Agent `token`。响应头改为 `Cache-Control: private, no-store`，防止被代理或 CDN 缓存。
- **[高危] 匿名修改节点限额**：`POST /api/plugin/net-forecast/update-quota` 现要求管理员登录与 `application/json` 请求（防 CSRF），并校验节点 UUID 是否存在、限额与计费类型是否合法。
- **[高危] 存储型 XSS**：此前匿名用户可向 `POST /api/plugin/net-forecast/overview` 提交伪造的节点列表（如包含恶意脚本的节点名称），写入全局快照与持久化存储。前台浮出层与看板未转义即渲染，可能在管理员浏览器中执行脚本。现已修复：
  - 仅管理员发起的 JSON 请求体才会被采纳，匿名请求一律按只读 GET 处理；
  - 前端上报数据只能为 Komari 核心已存在的节点补充经过校验的每日流量数值，节点名称、限额等字段一律以 Komari 核心为准；
  - 浮出层、管理看板与公开看板中所有节点字段均已进行 HTML 转义，内联事件中的节点 ID 仅保留安全字符。

### ⚡ 优化与改进 (Improvements)
- 「复制诊断 URL」获取的地址现需在已登录管理员的浏览器会话中访问；如需交给 AI 分析，请使用「导出诊断数据 (JSON)」下载文件。
- 公开看板不再向服务端写入数据，展示服务端定时采样与管理员同步后的结果。

---

## 🇬🇧 English Changelog (en)

### 🚀 Features
- Added a security regression test covering anonymous data poisoning, diagnostics authentication, token redaction, and quota-edit authorization.

### 🐛 Bug Fixes
- **[High] Unauthenticated diagnostics leaked tokens**: `/api/plugin/net-forecast/export.json`, `/debug.json`, and `/debug` now require a logged-in Komari administrator. Anonymous requests receive 403. Node agent `token` fields are removed from the output even for administrators. Responses are sent with `Cache-Control: private, no-store` so proxies and CDNs do not cache them.
- **[High] Anonymous quota changes**: `POST /api/plugin/net-forecast/update-quota` now requires an administrator session and an `application/json` request (CSRF protection). It also validates the node UUID, the limit value, and the billing type.
- **[High] Stored XSS**: Previously, anonymous users could post a forged node list to `POST /api/plugin/net-forecast/overview`, such as a node name containing a script. That list was written to the shared snapshot and to persistent storage. The floating widget and dashboards rendered it without escaping, which could run script in an administrator's browser. Fixed as follows:
  - Request bodies are accepted only from administrators sending JSON; anonymous requests are handled as read-only GETs.
  - Uploaded data can only add validated daily traffic numbers to nodes that already exist in Komari core. Node names, limits, and other identity fields always come from Komari core.
  - All node fields are HTML-escaped in the floating widget and in the admin and public dashboards. Node IDs used in inline handlers are restricted to safe characters.

### ⚡ Improvements
- The "Copy diagnostics URL" link now works only in a browser session with an administrator login. To hand diagnostics to an AI agent, use "Export diagnostics (JSON)" to download a file.
- The public dashboard no longer writes data to the server. It shows server-side scheduled samples and data synced by administrators.
