export type ThresholdMode = "sum" | "max" | "min" | "upload" | "download" | "up" | "down";

export interface TrafficRecord {
  date: string; // YYYY-MM-DD
  timestamp: number;
  in_bytes: number;
  out_bytes: number;
  total_bytes: number;
  cumulative_bytes?: number;
  cumulative_billable?: number | null;
  cumulative_billable_14?: number | null; // 14 日均速预测线（仅未来点）
  has_data?: boolean;
  is_forecast?: boolean;
  is_today?: boolean;
  counter_breaks?: number;
}

/**
 * 对应 Komari 核心数据库与实时接口中的 Client 字段定义
 */
export interface NodeCoreConfig {
  uuid: string;
  name: string;
  traffic_limit?: number; // 字节数，0 或 undefined 表示未配置限额
  traffic_limit_type?: ThresholdMode; // sum | max | min | upload (up) | download (down)
  expired_at?: string | number | null; // 节点到期时间，提取其日期作为账单重置日
  billing_cycle?: number;
  traffic_reset_day?: number;
  net_in?: number;
  net_out?: number;
  net_total_up?: number | null;
  net_total_down?: number | null;
  totalUp?: number;
  totalDown?: number;
  total_up?: number;
  total_down?: number;
  network?: {
    up?: number;
    down?: number;
    totalUp?: number;
    totalDown?: number;
  };
  daily_history?: TrafficRecord[]; // 从 Komari /api/records/load 聚合的真实每日时序
  tags?: string;
  group?: string;
  fetch_failed?: boolean;
  fetch_error?: string | null;
}

export interface BillingCycle {
  cycleStart: string;
  cycleEnd: string;
  cycleStartDate: Date;
  cycleEndDate: Date;
  daysTotal: number;
  daysElapsed: number;
  daysRemaining: number;
}

export interface UsageCalibration {
  cycle_start: string;
  cycle_end: string;
  timezone_offset: number;
  mode: ThresholdMode;
  date: string;
  applied_at: number;
  used_bytes: number;
  day_in_bytes: number;
  day_out_bytes: number;
  baseline_in_bytes: number;
  baseline_out_bytes: number;
}

export interface NodeForecastData {
  node_id: string;
  node_name: string;
  tags?: string;
  group?: string;
  has_quota: boolean;
  traffic_limit_bytes: number;
  traffic_limit_formatted: string;
  traffic_limit_type: ThresholdMode;
  has_expired_at: boolean;
  expired_at_raw?: string | number | null;
  expired_at_str?: string;
  traffic_reset_day: number; // 1-31 (从 expired_at 提取的月份日期，默认1)
  reset_day_desc: string;
  cycle: BillingCycle;
  calibration?: Pick<UsageCalibration, "used_bytes" | "applied_at" | "cycle_start" | "cycle_end">;
  cumulative: {
    in_bytes: number;
    out_bytes: number;
    physical_total: number;
    billable_bytes: number;
    in_formatted: string;
    out_formatted: string;
    physical_formatted: string;
    billable_formatted: string;
  };
  daily_avg: {
    in_bytes: number;
    out_bytes: number;
    total_bytes: number;
    billable_bytes: number;
    days: number; // 实际参与平均的天数（0 表示按本周期累计推算）
    total_formatted: string;
    billable_formatted: string;
  };
  daily_avg_14?: {
    in_bytes: number;
    out_bytes: number;
    total_bytes: number;
    billable_bytes: number;
    days: number; // 不足 14 天时为实际天数
    total_formatted: string;
    billable_formatted: string;
  };
  projected: {
    in_bytes: number;
    out_bytes: number;
    physical_total: number;
    billable_bytes: number;
    physical_formatted: string;
    billable_formatted: string;
  };
  projected_14?: {
    in_bytes: number;
    out_bytes: number;
    physical_total: number;
    billable_bytes: number;
    physical_formatted: string;
    billable_formatted: string;
  };
  usage_ratio: number; // 0.0 ~ 1.0+
  status: "SAFE" | "WARNING" | "CRITICAL" | "NO_QUOTA";
  days_until_exhaustion?: number;
  exhaustion_date?: string;
  warning_message?: string;
  chart_series: TrafficRecord[]; // 30天实际 + 预测点
  fetch_failed?: boolean;
  fetch_error?: string | null;
}

export interface PluginConfig {
  timezone_offset: number;
  default_reset_day: number;
  warning_threshold: number;
  auto_collect_cron: string;
  enable_floating_widget?: boolean;
}
