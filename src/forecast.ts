import { BillingCycle, NodeCoreConfig, NodeForecastData, ThresholdMode, TrafficRecord, UsageCalibration } from "./types";

export function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/**
 * 从 Komari 节点的 expired_at 字段中提取每月的账单重置日 (Day of Month: 1 - 31)
 */
export function formatDateToYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * 从 Komari 节点的 expired_at 字段中提取每月的账单重置日 (Day of Month: 1 - 31)
 */
export function extractResetDayFromExpiredAt(
  expiredAt?: string | number | null,
  fallbackResetDay: number = 1,
  tzOffsetHours: number = 8
): {
  resetDay: number;
  hasExpiredAt: boolean;
  expiredAtStr?: string;
  desc: string;
} {
  if (!expiredAt) {
    return {
      resetDay: Math.max(1, Math.min(31, fallbackResetDay || 1)),
      hasExpiredAt: false,
      desc: `每月 ${Math.max(1, Math.min(31, fallbackResetDay || 1))} 号 (无有效到期日，使用重置日配置)`,
    };
  }

  try {
    let day = 0;
    let dateStr = "";

    // 优先从日期字符串中直接正则匹配 (YYYY-MM-DD 或 YYYY/MM/DD)，防止时区转换引起的日期 -1 偏移
    if (typeof expiredAt === "string") {
      const match = expiredAt.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
      if (match) {
        const y = match[1];
        const m = match[2].padStart(2, "0");
        const d = match[3].padStart(2, "0");
        day = parseInt(d, 10);
        dateStr = `${y}-${m}-${d}`;
      }
    }

    if (!day) {
      let dateObj: Date;
      if (typeof expiredAt === "number") {
        dateObj = expiredAt > 10000000000 ? new Date(expiredAt) : new Date(expiredAt * 1000);
      } else {
        dateObj = new Date(String(expiredAt));
      }

      if (isNaN(dateObj.getTime())) {
        return {
          resetDay: fallbackResetDay || 1,
          hasExpiredAt: false,
          desc: `每月 ${Math.max(1, Math.min(31, fallbackResetDay || 1))} 号 (无有效到期日，使用重置日配置)`,
        };
      }

      // 叠加配置时区偏移得到准确的到期日
      const tzDate = new Date(dateObj.getTime() + Number(tzOffsetHours) * 3600 * 1000);
      day = tzDate.getUTCDate();
      dateStr = tzDate.toISOString().split("T")[0];
    }

    if (day >= 1 && day <= 31) {
      return {
        resetDay: day,
        hasExpiredAt: true,
        expiredAtStr: dateStr,
        desc: `每月 ${day} 号 (同步自节点到期日: ${dateStr})`,
      };
    }

    return {
      resetDay: fallbackResetDay || 1,
      hasExpiredAt: false,
      desc: `每月 ${Math.max(1, Math.min(31, fallbackResetDay || 1))} 号 (无有效到期日，使用重置日配置)`,
    };
  } catch (e) {
    return {
      resetDay: fallbackResetDay || 1,
      hasExpiredAt: false,
      desc: `每月 ${Math.max(1, Math.min(31, fallbackResetDay || 1))} 号 (无有效到期日，使用重置日配置)`,
    };
  }
}

/**
 * 根据计费模式计算计费流量数值
 */
export function computeBillableAmount(inBytes: number, outBytes: number, mode: string = "sum"): number {
  const m = (mode || "sum").toLowerCase();
  switch (m) {
    case "upload":
    case "up":
      return outBytes;
    case "download":
    case "down":
      return inBytes;
    case "max":
      return Math.max(inBytes, outBytes);
    case "min":
      return Math.min(inBytes, outBytes);
    case "sum":
    default:
      return inBytes + outBytes;
  }
}

/**
 * 计算账单周期范围
 * @param resetDay 每月重置日 (1-31)
 * @param now 当前时间
 */
export function getTzDateParts(now: Date = new Date(), tzOffsetHours: number = 8) {
  const tzOffsetMs = Number(tzOffsetHours) * 3600 * 1000;
  const d = new Date(now.getTime() + tzOffsetMs);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    date: d.getUTCDate(),
    hours: d.getUTCHours(),
    minutes: d.getUTCMinutes(),
    seconds: d.getUTCSeconds(),
    dateStr: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
  };
}

/**
 * 计算账单周期范围 (支持用户自定义时区偏移，彻底规避宿主机/容器时区干扰)
 */
export function calculateBillingCycle(resetDay: number = 1, now: Date = new Date(), tzOffsetHours: number = 8): BillingCycle {
  const tzParts = getTzDateParts(now, tzOffsetHours);
  const currentYear = tzParts.year;
  const currentMonth = tzParts.month;
  const currentDate = tzParts.date;

  const safeResetDay = Math.max(1, Math.min(31, Math.floor(resetDay || 1)));
  const maxDayThisMonth = getDaysInMonth(currentYear, currentMonth);
  const actualResetDayThisMonth = Math.min(safeResetDay, maxDayThisMonth);

  let cycleStartYear: number, cycleStartMonth: number, cycleStartDay: number;
  let cycleEndYear: number, cycleEndMonth: number, cycleEndDay: number;

  if (currentDate >= actualResetDayThisMonth) {
    cycleStartYear = currentYear;
    cycleStartMonth = currentMonth;
    cycleStartDay = actualResetDayThisMonth;

    const nextMonthYear = currentMonth === 11 ? currentYear + 1 : currentYear;
    const nextMonth = currentMonth === 11 ? 0 : currentMonth + 1;
    const maxDayNextMonth = getDaysInMonth(nextMonthYear, nextMonth);
    cycleEndYear = nextMonthYear;
    cycleEndMonth = nextMonth;
    cycleEndDay = Math.min(safeResetDay, maxDayNextMonth);
  } else {
    const prevMonthYear = currentMonth === 0 ? currentYear - 1 : currentYear;
    const prevMonth = currentMonth === 0 ? 11 : currentMonth - 1;
    const maxDayPrevMonth = getDaysInMonth(prevMonthYear, prevMonth);
    cycleStartYear = prevMonthYear;
    cycleStartMonth = prevMonth;
    cycleStartDay = Math.min(safeResetDay, maxDayPrevMonth);

    cycleEndYear = currentYear;
    cycleEndMonth = currentMonth;
    cycleEndDay = actualResetDayThisMonth;
  }

  const tzMs = Number(tzOffsetHours) * 3600 * 1000;
  const cycleStartUtcMs = Date.UTC(cycleStartYear, cycleStartMonth, cycleStartDay, 0, 0, 0, 0) - tzMs;
  const cycleEndUtcMs = Date.UTC(cycleEndYear, cycleEndMonth, cycleEndDay, 0, 0, 0, 0) - tzMs;

  const cycleStartDate = new Date(cycleStartUtcMs);
  const cycleEndDate = new Date(cycleEndUtcMs);

  const oneDayMs = 24 * 60 * 60 * 1000;
  const daysTotal = Math.max(1, Math.round((cycleEndUtcMs - cycleStartUtcMs) / oneDayMs));
  const daysElapsed = Math.max(1, Math.min(daysTotal, Math.ceil((now.getTime() - cycleStartUtcMs) / oneDayMs)));
  const daysRemaining = Math.max(0, daysTotal - daysElapsed);

  const pad2 = (n: number) => String(n).padStart(2, "0");
  const cycleStartStr = `${cycleStartYear}-${pad2(cycleStartMonth + 1)}-${pad2(cycleStartDay)}`;
  const cycleEndStr = `${cycleEndYear}-${pad2(cycleEndMonth + 1)}-${pad2(cycleEndDay)}`;

  return {
    cycleStart: cycleStartStr,
    cycleEnd: cycleEndStr,
    cycleStartDate,
    cycleEndDate,
    daysTotal,
    daysElapsed,
    daysRemaining,
  };
}

/**
 * 格式化字节大小为可读字符串
 */
export function formatBytes(bytes: number, decimals: number = 2): string {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.floor(Math.log(Math.abs(bytes)) / Math.log(k));
  const idx = Math.min(i, sizes.length - 1);
  return parseFloat((bytes / Math.pow(k, idx)).toFixed(dm)) + " " + sizes[idx];
}

/**
 * 计费模式简要名称映射
 */
export function getThresholdModeLabel(mode: string = "sum"): string {
  const m = (mode || "sum").toLowerCase();
  switch (m) {
    case "upload":
    case "up":
      return "仅出站 (Upload)";
    case "download":
    case "down":
      return "仅入站 (Download)";
    case "max":
      return "双向取大 (MAX)";
    case "min":
      return "双向取小 (MIN)";
    case "sum":
    default:
      return "双向求和 (SUM)";
  }
}

function indexDailyHistory(history: TrafficRecord[], startDate: string, endDate: string) {
  const byDate = new Map<string, TrafficRecord>();
  for (const record of history || []) {
    if (record && record.date && record.date >= startDate && record.date <= endDate) {
      byDate.set(record.date, record);
    }
  }
  return byDate;
}

function activeUsageCalibration(calibration: UsageCalibration | undefined, cycle: BillingCycle, mode: ThresholdMode, now: Date, tzOffsetHours: number) {
  if (!calibration || calibration.cycle_start !== cycle.cycleStart || calibration.cycle_end !== cycle.cycleEnd ||
      calibration.mode !== mode || calibration.timezone_offset !== tzOffsetHours) return undefined;

  const { applied_at, used_bytes, day_in_bytes, day_out_bytes, baseline_in_bytes, baseline_out_bytes } = calibration;
  if (![applied_at, used_bytes, day_in_bytes, day_out_bytes, baseline_in_bytes, baseline_out_bytes].every(value => Number.isSafeInteger(value) && value >= 0) ||
      applied_at < cycle.cycleStartDate.getTime() || applied_at >= cycle.cycleEndDate.getTime() || applied_at > now.getTime() ||
      calibration.date !== getTzDateParts(new Date(applied_at), tzOffsetHours).dateStr) return undefined;
  return calibration;
}

function createCalibrationMeter(calibration?: UsageCalibration) {
  if (!calibration) return undefined;

  const { date, mode, used_bytes, baseline_in_bytes, baseline_out_bytes, day_in_bytes, day_out_bytes } = calibration;
  const modeledBaseline = computeBillableAmount(baseline_in_bytes, baseline_out_bytes, mode);
  let subsequentIn = 0;
  let subsequentOut = 0;
  return {
    add(day: string, inBytes: number, outBytes: number) {
      if (day < date) return;
      subsequentIn += Math.max(0, inBytes - (day === date ? day_in_bytes : 0));
      subsequentOut += Math.max(0, outBytes - (day === date ? day_out_bytes : 0));
    },
    billable(extraIn = 0, extraOut = 0) {
      const modeled = computeBillableAmount(baseline_in_bytes + subsequentIn + extraIn, baseline_out_bytes + subsequentOut + extraOut, mode);
      return used_bytes + (modeled - modeledBaseline);
    },
  };
}

// 服务端输出校验（纵深防御）：数值字段强制为有限数字，日期与枚举字段白名单校验，
// 文本字段移除控制字符与尖括号并限长。前端仍需对所有字段做 HTML 转义。
const FORECAST_STATUSES = ["SAFE", "WARNING", "CRITICAL", "NO_QUOTA"];
const FORECAST_LIMIT_TYPES = ["sum", "max", "min", "up", "down", "upload", "download"];
export function sanitizeForecastOutput<T>(input: T): T {
  const o: any = input;
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
  const date = (v: unknown): string => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const text = (v: unknown, max = 200): any => (v === null || v === undefined ? v : String(v).replace(/[\u0000-\u001f\u007f<>]/g, "").slice(0, max));
  const group = (g: any) => {
    if (!g || typeof g !== "object") return g;
    const out: Record<string, unknown> = {};
    Object.keys(g).forEach((k) => { out[k] = k.endsWith("_formatted") ? text(g[k], 40) : num(g[k]); });
    return out;
  };
  o.node_id = text(o.node_id, 128);
  o.node_name = text(o.node_name);
  o.tags = Array.isArray(o.tags) ? o.tags.map((t: unknown) => text(t)) : text(o.tags, 500);
  o.group = text(o.group);
  o.expired_at_raw = text(o.expired_at_raw, 64);
  o.expired_at_str = text(o.expired_at_str, 64);
  o.reset_day_desc = text(o.reset_day_desc);
  o.warning_message = text(o.warning_message, 300);
  o.fetch_error = text(o.fetch_error);
  o.traffic_limit_formatted = text(o.traffic_limit_formatted, 40);
  o.traffic_limit_bytes = num(o.traffic_limit_bytes);
  o.traffic_reset_day = num(o.traffic_reset_day);
  o.usage_ratio = num(o.usage_ratio);
  o.days_until_exhaustion = numOrNull(o.days_until_exhaustion);
  o.exhaustion_date = o.exhaustion_date === null || o.exhaustion_date === undefined ? o.exhaustion_date : date(o.exhaustion_date);
  o.status = FORECAST_STATUSES.indexOf(o.status) !== -1 ? o.status : "NO_QUOTA";
  o.traffic_limit_type = FORECAST_LIMIT_TYPES.indexOf(String(o.traffic_limit_type).toLowerCase()) !== -1 ? String(o.traffic_limit_type).toLowerCase() : "sum";
  o.has_quota = Boolean(o.has_quota);
  o.has_expired_at = Boolean(o.has_expired_at);
  o.fetch_failed = Boolean(o.fetch_failed);
  o.cumulative = group(o.cumulative);
  o.daily_avg = group(o.daily_avg);
  o.projected = group(o.projected);
  if (o.daily_avg_14) o.daily_avg_14 = group(o.daily_avg_14);
  if (o.projected_14) o.projected_14 = group(o.projected_14);
  if (o.calibration) {
    o.calibration = {
      used_bytes: num(o.calibration.used_bytes),
      applied_at: num(o.calibration.applied_at),
      cycle_start: date(o.calibration.cycle_start),
      cycle_end: date(o.calibration.cycle_end),
    };
  }
  if (o.cycle) {
    o.cycle.cycleStart = date(o.cycle.cycleStart);
    o.cycle.cycleEnd = date(o.cycle.cycleEnd);
    o.cycle.daysTotal = num(o.cycle.daysTotal);
    o.cycle.daysElapsed = num(o.cycle.daysElapsed);
    o.cycle.daysRemaining = num(o.cycle.daysRemaining);
  }
  o.chart_series = (Array.isArray(o.chart_series) ? o.chart_series : []).map((p: any) => ({
    date: date(p.date),
    timestamp: num(p.timestamp),
    has_data: Boolean(p.has_data),
    in_bytes: num(p.in_bytes),
    out_bytes: num(p.out_bytes),
    total_bytes: num(p.total_bytes),
    cumulative_bytes: num(p.cumulative_bytes),
    cumulative_billable: numOrNull(p.cumulative_billable),
    cumulative_billable_14: numOrNull(p.cumulative_billable_14),
    is_today: Boolean(p.is_today),
    is_forecast: Boolean(p.is_forecast),
  }));
  return o;
}

/**
 * 过去完整天（不含今日、跳过无流量的缺失日）的日均入/出站量。
 * weighted=true 时越近的日子权重越高（7 日均速沿用的算法）；false 为普通算术平均。
 * 历史不足 windowDays 时只用已有天数，并通过 days 告知实际样本数，绝不按 windowDays 硬除。
 */
export function averageDailyUsage(records: TrafficRecord[], today: string, windowDays: number, weighted: boolean): { in: number; out: number; days: number } {
  const days = records
    .filter(r => r.date < today && (r.in_bytes || 0) + (r.out_bytes || 0) > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-windowDays);
  if (days.length === 0) return { in: 0, out: 0, days: 0 };
  let weightSum = 0;
  let inSum = 0;
  let outSum = 0;
  days.forEach((record, index) => {
    const weight = weighted ? 1 + (index / days.length) * 1.2 : 1;
    inSum += (record.in_bytes || 0) * weight;
    outSum += (record.out_bytes || 0) * weight;
    weightSum += weight;
  });
  return { in: Math.round(inSum / weightSum), out: Math.round(outSum / weightSum), days: days.length };
}

/**
 * 计算单个节点的流量预测与预警信息（严格采用真实数据）
 */
export function calculateNodeForecast(
  history: TrafficRecord[],
  node: NodeCoreConfig,
  warningThresholdPercent: number = 90,
  now: Date = new Date(),
  tzOffsetHours: number = 8,
  defaultResetDay: number = 1,
  calibration?: UsageCalibration
): NodeForecastData {
  // 从核心节点的 expired_at 提取账单重置日（若未设置则按自然月 1 号）
  const extracted = extractResetDayFromExpiredAt(node.expired_at, Number(node.traffic_reset_day) || defaultResetDay, tzOffsetHours);
  const resetDay = extracted.resetDay;
  const cycle = calculateBillingCycle(resetDay, now, tzOffsetHours);
  const today = getTzDateParts(now, tzOffsetHours).dateStr;
  const dailyHistory = indexDailyHistory(history, "", today);

  const mode = (node.traffic_limit_type || "sum") as ThresholdMode;
  const activeCalibration = activeUsageCalibration(calibration, cycle, mode, now, tzOffsetHours);
  const meter = createCalibrationMeter(activeCalibration);

  // 1. 每日记录已按统计时区切日，并包含可用的实时采样增量。
  let cumulativeIn = 0;
  let cumulativeOut = 0;
  for (const record of dailyHistory.values()) {
    if (record.date >= cycle.cycleStart) {
      const inBytes = record.in_bytes || 0;
      const outBytes = record.out_bytes || 0;
      cumulativeIn += inBytes;
      cumulativeOut += outBytes;
      if (meter) meter.add(record.date, inBytes, outBytes);
    }
  }

  const cumulativePhysicalTotal = cumulativeIn + cumulativeOut;
  const cumulativeBillable = meter ? meter.billable() : computeBillableAmount(cumulativeIn, cumulativeOut, mode);

  // 2. 日均增量：只使用今日之前、有真实流量的完整天（不受账期重置影响，取的是速率）。
  // 若无过去历史打点（如插件安装首日），按本周期真实已用流量和已过天数推算均速。
  const pastDays = Array.from(dailyHistory.values());
  const avg7 = averageDailyUsage(pastDays, today, 7, true);
  const avg14 = averageDailyUsage(pastDays, today, 14, false);
  const cycleFallback = (avg: { in: number; out: number; days: number }) => (avg.days === 0 && cycle.daysElapsed > 0 && cumulativePhysicalTotal > 0
    ? { in: Math.round(cumulativeIn / cycle.daysElapsed), out: Math.round(cumulativeOut / cycle.daysElapsed), days: 0 }
    : avg);
  const daily7 = cycleFallback(avg7);
  const daily14 = cycleFallback(avg14);
  const dailyAvgIn = daily7.in;
  const dailyAvgOut = daily7.out;
  const dailyAvg14In = daily14.in;
  const dailyAvg14Out = daily14.out;

  const dailyAvgTotal = dailyAvgIn + dailyAvgOut;
  const dailyAvgBillable = meter ? meter.billable(dailyAvgIn, dailyAvgOut) - cumulativeBillable : computeBillableAmount(dailyAvgIn, dailyAvgOut, mode);

  // 3. 周期末预测到达量
  const projectedIn = cumulativeIn + dailyAvgIn * cycle.daysRemaining;
  const projectedOut = cumulativeOut + dailyAvgOut * cycle.daysRemaining;
  const projectedPhysicalTotal = cumulativePhysicalTotal + dailyAvgTotal * cycle.daysRemaining;
  const projectedBillable = meter ? meter.billable(dailyAvgIn * cycle.daysRemaining, dailyAvgOut * cycle.daysRemaining) : computeBillableAmount(projectedIn, projectedOut, mode);

  // 14 日均速预测：仅用于展示对比，状态与告警仍以 7 日均速为准。
  const dailyAvg14Total = dailyAvg14In + dailyAvg14Out;
  const dailyAvg14Billable = meter ? meter.billable(dailyAvg14In, dailyAvg14Out) - cumulativeBillable : computeBillableAmount(dailyAvg14In, dailyAvg14Out, mode);
  const projected14In = cumulativeIn + dailyAvg14In * cycle.daysRemaining;
  const projected14Out = cumulativeOut + dailyAvg14Out * cycle.daysRemaining;
  const projected14PhysicalTotal = cumulativePhysicalTotal + dailyAvg14Total * cycle.daysRemaining;
  const projected14Billable = meter ? meter.billable(dailyAvg14In * cycle.daysRemaining, dailyAvg14Out * cycle.daysRemaining) : computeBillableAmount(projected14In, projected14Out, mode);

  // 4. 配额与状态评估
  const rawQuota = Number(node.traffic_limit) || 0;
  const hasQuota = rawQuota > 0;

  let status: "SAFE" | "WARNING" | "CRITICAL" | "NO_QUOTA" = "NO_QUOTA";
  let usageRatio = 0;
  let daysUntilExhaustion: number | undefined;
  let exhaustionDate: string | undefined;
  let warningMessage: string | undefined;

  if (!hasQuota) {
    status = "NO_QUOTA";
  } else {
    usageRatio = projectedBillable / rawQuota;
    const modeBadge = getThresholdModeLabel(mode);

    if (cumulativeBillable >= rawQuota) {
      status = "CRITICAL";
      daysUntilExhaustion = 0;
      exhaustionDate = today;
      warningMessage = `已超出流量限额 (${formatBytes(cumulativeBillable)} / ${formatBytes(rawQuota)})，超额 ${formatBytes(cumulativeBillable - rawQuota)}！`;
    } else if (projectedBillable >= rawQuota) {
      status = "CRITICAL";
      const remainingQuota = rawQuota - cumulativeBillable;
      if (meter) {
        daysUntilExhaustion = 1;
        while (daysUntilExhaustion < cycle.daysRemaining && meter.billable(dailyAvgIn * daysUntilExhaustion, dailyAvgOut * daysUntilExhaustion) < rawQuota) {
          daysUntilExhaustion++;
        }
      } else {
        daysUntilExhaustion = dailyAvgBillable > 0 ? Math.max(1, Math.floor(remainingQuota / dailyAvgBillable)) : 999;
      }
      const exDateObj = new Date(now.getTime() + daysUntilExhaustion * 24 * 60 * 60 * 1000);
      exhaustionDate = getTzDateParts(exDateObj, tzOffsetHours).dateStr;
      const overage = projectedBillable - rawQuota;
      warningMessage = `预计将在 ${daysUntilExhaustion} 天后（${exhaustionDate}）耗尽限额（按 ${modeBadge} 计费），重置日前预计超标 ${formatBytes(overage)}！`;
    } else if (usageRatio >= warningThresholdPercent / 100) {
      status = "WARNING";
      warningMessage = `预计在重置日将消耗 ${(usageRatio * 100).toFixed(1)}% 的计费流量，接近告警阈值 (${warningThresholdPercent}%)。`;
    } else {
      status = "SAFE";
      warningMessage = `流量在安全预算内，预计重置日使用率为 ${(usageRatio * 100).toFixed(1)}%，剩余可用计费流量约 ${formatBytes(rawQuota - projectedBillable)}。`;
    }
  }

  // 5. 构建账单周期时间序列与预测序列 (以 [cycleStart, cycleEnd] 为严格左右边界)
  const chartSeries = buildCycleSeries(history, mode, cycle, dailyAvgIn, dailyAvgOut, cumulativeBillable, cumulativeIn, cumulativeOut, now, tzOffsetHours, activeCalibration, dailyAvg14In, dailyAvg14Out);

  return sanitizeForecastOutput({
    node_id: node.uuid,
    node_name: node.name || node.uuid,
    tags: node.tags,
    group: node.group,
    has_quota: hasQuota,
    traffic_limit_bytes: rawQuota,
    traffic_limit_formatted: hasQuota ? formatBytes(rawQuota) : "未设置限额",
    traffic_limit_type: mode,
    has_expired_at: extracted.hasExpiredAt,
    expired_at_raw: node.expired_at,
    expired_at_str: extracted.expiredAtStr,
    traffic_reset_day: resetDay,
    reset_day_desc: extracted.desc,
    cycle,
    ...(activeCalibration && {
      calibration: {
        used_bytes: activeCalibration.used_bytes,
        applied_at: activeCalibration.applied_at,
        cycle_start: activeCalibration.cycle_start,
        cycle_end: activeCalibration.cycle_end,
      },
    }),
    cumulative: {
      in_bytes: cumulativeIn,
      out_bytes: cumulativeOut,
      physical_total: cumulativePhysicalTotal,
      billable_bytes: cumulativeBillable,
      in_formatted: formatBytes(cumulativeIn),
      out_formatted: formatBytes(cumulativeOut),
      physical_formatted: formatBytes(cumulativePhysicalTotal),
      billable_formatted: formatBytes(cumulativeBillable),
    },
    daily_avg: {
      in_bytes: dailyAvgIn,
      out_bytes: dailyAvgOut,
      total_bytes: dailyAvgTotal,
      billable_bytes: dailyAvgBillable,
      days: daily7.days,
      total_formatted: formatBytes(dailyAvgTotal),
      billable_formatted: formatBytes(dailyAvgBillable),
    },
    daily_avg_14: {
      in_bytes: dailyAvg14In,
      out_bytes: dailyAvg14Out,
      total_bytes: dailyAvg14Total,
      billable_bytes: dailyAvg14Billable,
      days: daily14.days,
      total_formatted: formatBytes(dailyAvg14Total),
      billable_formatted: formatBytes(dailyAvg14Billable),
    },
    projected: {
      in_bytes: projectedIn,
      out_bytes: projectedOut,
      physical_total: projectedPhysicalTotal,
      billable_bytes: projectedBillable,
      physical_formatted: formatBytes(projectedPhysicalTotal),
      billable_formatted: formatBytes(projectedBillable),
    },
    projected_14: {
      in_bytes: projected14In,
      out_bytes: projected14Out,
      physical_total: projected14PhysicalTotal,
      billable_bytes: projected14Billable,
      physical_formatted: formatBytes(projected14PhysicalTotal),
      billable_formatted: formatBytes(projected14Billable),
    },
    usage_ratio: usageRatio,
    status,
    days_until_exhaustion: daysUntilExhaustion,
    exhaustion_date: exhaustionDate,
    warning_message: warningMessage,
    chart_series: chartSeries,
    fetch_failed: Boolean(node.fetch_failed),
    fetch_error: node.fetch_error || null,
  });
}

/**
 * 构建以当前账单周期为时间域的时间序列 (X 轴以 [cycleStart, cycleEnd] 为严格左右边界)
 * - X 轴左侧：上个重置日 (cycleStart)，理论累计从 0 开始
 * - X 轴右侧：下个重置日 (cycleEnd)，预测折线平滑延伸至此
 * - 过去无数据天：cumulative_billable 为 null，不画 0 贴地折线
 * - 未来推算天：in_bytes / out_bytes 严格为 0，坚决不画任何柱体！
 */
export function buildCycleSeries(
  history: TrafficRecord[],
  mode: ThresholdMode,
  cycle: BillingCycle,
  dailyAvgIn: number,
  dailyAvgOut: number,
  currentCycleBillable: number,
  cumulativeIn: number = 0,
  cumulativeOut: number = 0,
  now: Date = new Date(),
  tzOffsetHours: number = 8,
  calibration?: UsageCalibration,
  dailyAvg14In?: number,
  dailyAvg14Out?: number
): TrafficRecord[] {
  const todayStr = getTzDateParts(now, tzOffsetHours).dateStr;
  const cycleStartStr = getTzDateParts(cycle.cycleStartDate, tzOffsetHours).dateStr;
  const historyMap = indexDailyHistory(history, cycleStartStr, todayStr);
  const activeCalibration = activeUsageCalibration(calibration, cycle, mode, now, tzOffsetHours);
  const meter = createCalibrationMeter(activeCalibration);
  let totalHistIn = 0;
  let totalHistOut = 0;

  for (const item of historyMap.values()) {
    totalHistIn += item.in_bytes || 0;
    totalHistOut += item.out_bytes || 0;
  }

  const totalHistBillable = computeBillableAmount(totalHistIn, totalHistOut, mode);
  // 若调用者另有已确认的账期累计，将其与可见日期记录的差额作为折线底数。
  const startOffset = !meter && currentCycleBillable > totalHistBillable ? currentCycleBillable - totalHistBillable : 0;

  const points: TrafficRecord[] = [];
  const has14 = Number.isFinite(dailyAvg14In) && Number.isFinite(dailyAvg14Out);
  const cycleStartMs = cycle.cycleStartDate.getTime();
  const daysTotal = cycle.daysTotal;
  const nowMs = now.getTime();

  let runningIn = 0;
  let runningOut = 0;
  let todayIndex = -1;
  let lastValidCumBillable = startOffset;

  for (let i = 0; i <= daysTotal; i++) {
    const pointUtcMs = cycleStartMs + i * 24 * 3600 * 1000;
    const pointTzParts = getTzDateParts(new Date(pointUtcMs), tzOffsetHours);
    const dateStr = pointTzParts.dateStr;
    const isToday = (dateStr === todayStr);
    const isPast = (pointUtcMs < nowMs) && !isToday;

    if (isToday) {
      todayIndex = i;
    }

    const rec = historyMap.get(dateStr);

    if (isPast || isToday) {
      const inB = rec ? (rec.in_bytes || 0) : 0;
      const outB = rec ? (rec.out_bytes || 0) : 0;
      const hasData = isToday || inB + outB > 0;
      if (hasData) {
        runningIn += inB;
        runningOut += outB;
        if (meter) meter.add(dateStr, inB, outB);
      }

      let pointBillable: number | null = null;
      if (activeCalibration && meter) {
        if (dateStr >= activeCalibration.date && (hasData || dateStr === activeCalibration.date)) pointBillable = meter.billable();
      } else if (hasData) {
        pointBillable = startOffset + computeBillableAmount(runningIn, runningOut, mode);
        if (isToday && currentCycleBillable > 0 && currentCycleBillable >= lastValidCumBillable) {
          pointBillable = Math.max(currentCycleBillable, pointBillable);
        }
      }
      if (pointBillable !== null) lastValidCumBillable = pointBillable;

      points.push({
        date: dateStr,
        timestamp: pointUtcMs,
        has_data: hasData,
        in_bytes: hasData ? inB : 0,
        out_bytes: hasData ? outB : 0,
        total_bytes: hasData ? inB + outB : 0,
        cumulative_bytes: hasData ? startOffset + runningIn + runningOut : 0,
        cumulative_billable: pointBillable,
        is_today: isToday,
        is_forecast: false,
      });
    } else {
      // 未来推算点：严格不画柱体 (in_bytes=0, out_bytes=0)，虚线平滑延伸至周期结束日
      const dailyForecastBillable = computeBillableAmount(dailyAvgIn, dailyAvgOut, mode);
      // 周期终点是下一周期零点，不额外计入一个消耗日。
      const futureStep = Math.max(0, Math.min(cycle.daysRemaining, i - (todayIndex >= 0 ? todayIndex : cycle.daysElapsed)));
      const fCumBillable = meter ? meter.billable(dailyAvgIn * futureStep, dailyAvgOut * futureStep) : lastValidCumBillable + dailyForecastBillable * futureStep;

      points.push({
        date: dateStr,
        timestamp: pointUtcMs,
        has_data: false,
        in_bytes: 0,
        out_bytes: 0,
        total_bytes: 0,
        cumulative_bytes: fCumBillable,
        cumulative_billable: fCumBillable,
        ...(has14 && { cumulative_billable_14: meter ? meter.billable(dailyAvg14In! * futureStep, dailyAvg14Out! * futureStep) : lastValidCumBillable + computeBillableAmount(dailyAvg14In!, dailyAvg14Out!, mode) * futureStep }),
        is_today: false,
        is_forecast: true,
      });
    }
  }

  return points;
}

// 保持向下兼容导出
export const build30DaySeries = buildCycleSeries;
