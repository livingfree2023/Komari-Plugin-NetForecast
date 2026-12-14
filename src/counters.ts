import type { TrafficRecord } from "./types";

type NetworkRecord = {
  time?: unknown;
  net_total_down?: unknown;
  net_total_up?: unknown;
  net_in?: unknown;
  net_out?: unknown;
};

type CounterPoint = {
  at: number;
  down: number;
  up: number;
  inRate: number;
  outRate: number;
};

export type CounterBreak = {
  before: CounterPoint;
  after: CounterPoint;
};

function isCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function readCounterPoints(records: NetworkRecord[]): CounterPoint[] {
  const points = new Map<number, CounterPoint>();
  for (const row of records) {
    if (!row || !isCounter(row.net_total_down) || !isCounter(row.net_total_up)) continue;
    const at = typeof row.time === "string"
      ? Date.parse(row.time)
      : typeof row.time === "number" ? (row.time < 1e11 ? row.time * 1000 : row.time) : NaN;
    if (!Number.isFinite(at)) continue;
    points.set(at, {
      at,
      down: row.net_total_down,
      up: row.net_total_up,
      inRate: isCounter(row.net_in) ? row.net_in : -1,
      outRate: isCounter(row.net_out) ? row.net_out : -1,
    });
  }
  const sorted = Array.from(points.values()).sort((a, b) => a.at - b.at);
  // Komari 1.6.2 reports today's unfinished bucket (the newest) with both totals at 0.
  // That is missing data, not a reset: using it would count the lifetime counter again.
  // A 0/0 point followed by real counters is a reinstalled agent and stays.
  while (sorted.length && sorted[sorted.length - 1].down === 0 && sorted[sorted.length - 1].up === 0) sorted.pop();
  return sorted;
}

function counterIncrease(before: number, after: number): number {
  return after >= before ? after - before : after;
}

export function needsCounterReview(before: CounterPoint, after: CounterPoint): boolean {
  const seconds = (after.at - before.at) / 1000;
  if (seconds <= 0) return false;
  const inRate = Math.max(before.inRate, after.inRate);
  const outRate = Math.max(before.outRate, after.outRate);
  if (inRate < 0 || outRate < 0 || inRate + outRate === 0) return false;
  const bothRising = after.down > before.down && after.up > before.up;
  const bothStillHigh = after.down < before.down && after.up < before.up
    && after.down > before.down / 4 && after.up > before.up / 4;
  const observed = counterIncrease(before.down, after.down) + counterIncrease(before.up, after.up);
  return (bothRising || bothStillHigh) && observed > 3 * (inRate + outRate) * seconds;
}

export function hasRecentCounterCandidate(records: NetworkRecord[], now: number): boolean {
  const points = readCounterPoints(records);
  // The core keeps 5-minute rollups for 50 hours by default.
  const earliest = now - 50 * 3600_000;
  return points.some((after, i) => i > 0 && after.at >= earliest - (after.at - points[i - 1].at)
    && needsCounterReview(points[i - 1], after));
}

function contradictsRate(points: CounterPoint[], total: "down" | "up", rate: "inRate" | "outRate", seconds: number): boolean {
  const [earlier, before, after, later] = points;
  const speeds = points.map(point => point[rate]);
  if (speeds.some(speed => speed < 0) || Math.max(...speeds) === 0) return false;
  const preceding = before[total] - earlier[total];
  const following = later[total] - after[total];
  const observed = Math.abs(after[total] - before[total]);
  const supported = Math.max(...speeds) * seconds;
  return preceding >= 0 && following >= 0 && observed > 8 * Math.max(preceding, following, supported);
}

export function detectCounterBreaks(records: NetworkRecord[]): CounterBreak[] {
  const samples = readCounterPoints(records);
  const result: CounterBreak[] = [];
  for (let i = 2; i + 1 < samples.length; i++) {
    const [earlier, before, after, later] = samples.slice(i - 2, i + 2);
    const step = after.at - before.at;
    if (step > 300_000 || before.at - earlier.at !== step || later.at - after.at !== step) continue;
    if (!needsCounterReview(before, after)) continue;
    const evidence = [earlier, before, after, later];
    if (contradictsRate(evidence, "down", "inRate", step / 1000)
      && contradictsRate(evidence, "up", "outRate", step / 1000)) {
      result.push({ before, after });
    }
  }
  return result;
}

export function bridgeCounterInterval(before: CounterPoint, after: CounterPoint, breaks: CounterBreak[]): { down: number; up: number } | null {
  if (breaks.length === 0) return null;
  let down = 0;
  let up = 0;
  let baseline = before;
  for (const change of breaks) {
    if (change.before.down < baseline.down || change.before.up < baseline.up) return null;
    down += change.before.down - baseline.down;
    up += change.before.up - baseline.up;
    baseline = change.after;
  }
  if (after.down < baseline.down || after.up < baseline.up) return null;
  return { down: down + after.down - baseline.down, up: up + after.up - baseline.up };
}

export function repairCounterHistory(
  history: TrafficRecord[], records: NetworkRecord[], breaks: CounterBreak[], timezoneOffset: number
): TrafficRecord[] {
  if (!history.length || !breaks.length) return history;
  const points = readCounterPoints(records);
  if (points.length < 2) return history;
  const step = Math.min(...points.slice(1).map((point, i) => point.at - points[i].at));
  const byDate = new Map(history.map(row => [row.date, { ...row }]));
  for (let i = 1; i < points.length; i++) {
    const before = points[i - 1];
    const after = points[i];
    // Komari labels an aggregated record by the start of its bucket and takes
    // the last counter inside that bucket. A break belongs to the current bucket.
    const periodStart = before.at + step;
    const periodEnd = after.at + step;
    const changes = breaks.filter(change => change.after.at >= periodStart && change.after.at < periodEnd);
    const repaired = bridgeCounterInterval(before, after, changes);
    if (!repaired) continue;
    const date = new Date(after.at + timezoneOffset * 3600_000).toISOString().slice(0, 10);
    const row = byDate.get(date);
    const priorDown = counterIncrease(before.down, after.down);
    const priorUp = counterIncrease(before.up, after.up);
    if (!row || row.in_bytes < priorDown || row.out_bytes < priorUp) continue;
    row.in_bytes += repaired.down - priorDown;
    row.out_bytes += repaired.up - priorUp;
    row.total_bytes = row.in_bytes + row.out_bytes;
    row.counter_breaks = (row.counter_breaks || 0) + changes.length;
  }
  return Array.from(byDate.values());
}
