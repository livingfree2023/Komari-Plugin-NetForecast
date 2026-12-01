# v26.1130.1 — 计数断层与厂商用量校准 / Counter continuity and provider usage calibration

## 中文更新日志

### 新增功能
- 在管理看板的节点设置中新增「校准本期用量」。管理员可按 GB 或 GiB 输入厂商面板的账期已用量。此后继续累计新流量，校准可撤销并在账期重置时自动结束。
- 看板、累计走势与耗尽预警共用校准后的账期用量。公开看板可查看校准状态，每日进出站柱体继续来自实际采样。

### 问题修复
- 修复 Agent 重装或切换统计口径后，插件把开机累计的跳增或高位回落计入日用量的问题。细粒度计数和速率确认断层后，从切换后的首条计数续算。
- 先读取历史，再获取实时计数，减少旧实时读数被误当成计数清零的情况。

### 优化与改进
- 已确认的切换边界保存在本地，后续只取得日级汇总时仍可复算。自动修复依赖有足够覆盖的细粒度记录，较早的账期误差可以用厂商用量校准。
- 管理员校准使用该节点刚同步的采样锚点，并拒绝过期采样。真实数据回放修正了六处断层并保留两个正常流量高峰。

## English Changelog

### Features
- Added a billing-cycle calibration action to the admin dashboard. An administrator can enter provider-reported usage in GB or GiB. Further traffic accrues from that value. The calibration can be revoked and expires at the billing reset.
- The dashboard, cumulative line, and quota warnings use the calibrated balance. The public dashboard displays its status, while daily bars continue to show measured directional traffic.

### Bug Fixes
- Fixed false daily traffic after an agent reinstall or a counter source change, including upward jumps and drops to another high baseline. When fine-grained counters and rates confirm a discontinuity, accounting resumes from the new baseline.
- Dashboard sync now loads historical samples before the live counter, reducing false resets caused by an older live reading.

### Improvements
- Confirmed discontinuities are persisted so daily rollups can still be corrected after fine records age out. Automatic repair requires sufficient fine-grained evidence, and provider calibration can correct older cycle balances.
- Calibration requires administrator access and a fresh node sample. Replay of real monitoring data corrected six discontinuities while preserving two legitimate traffic peaks.
