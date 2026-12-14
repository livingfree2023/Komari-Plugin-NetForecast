import * as fs from "fs";
import * as path from "path";
import { TrafficRecord, UsageCalibration } from "./types";
import { bridgeCounterInterval, CounterBreak, readCounterPoints } from "./counters";

declare const __storageDir__: string | undefined;

export class StorageManager {
  private baseDir: string;
  private trafficFile: string;

  private trafficCache: Record<string, TrafficRecord[]> = {};
  private lastKnownCounters: Record<string, { in: number; out: number; time: number; inRate?: number; outRate?: number }> = {};
  private counterBreaks: Record<string, CounterBreak[]> = {};
  private calibrations: Record<string, UsageCalibration> = {};

  constructor() {
    if (typeof __storageDir__ !== "undefined" && __storageDir__) {
      this.baseDir = __storageDir__;
    } else {
      this.baseDir = path.join(process.cwd(), "data", "net-forecast");
    }

    try {
      if (!fs.existsSync(this.baseDir)) {
        fs.mkdirSync(this.baseDir, { recursive: true });
      }
    } catch (e) {
      console.error("[NetForecast] Failed to create storage dir:", e);
    }

    this.trafficFile = path.join(this.baseDir, "traffic_records.json");
    this.load();
  }

  public load() {
    try {
      if (fs.existsSync(this.trafficFile)) {
        const raw = fs.readFileSync(this.trafficFile, "utf-8");
        const parsed = JSON.parse(raw);
        const records = parsed.records || {};
        
        // 过滤清理历史遗留的虚拟模拟种子数据（杜绝假数据污染）
        this.trafficCache = {};
        for (const nodeId of Object.keys(records)) {
          const list: TrafficRecord[] = records[nodeId] || [];
          // 如果列表是旧版种子生成的 31 条连续且每日都为 10-35G 的模拟数据，予以清理
          const isLegacySeed = list.length === 31 && list.every(r => r.total_bytes >= 10 * 1024 * 1024 * 1024 && r.total_bytes <= 35 * 1024 * 1024 * 1024);
          if (!isLegacySeed) {
            this.trafficCache[nodeId] = list;
          }
        }
        this.lastKnownCounters = parsed.last_counters || {};
        this.counterBreaks = parsed.counter_breaks || {};
        this.calibrations = parsed.usage_calibrations || {};
      }
    } catch (err) {
      console.warn("[NetForecast] Error reading traffic file:", err);
      this.trafficCache = {};
    }
  }

  public save() {
    try {
      if (!fs.existsSync(this.baseDir)) {
        fs.mkdirSync(this.baseDir, { recursive: true });
      }

      const temporary = this.trafficFile + ".tmp";
      fs.writeFileSync(
        temporary,
        JSON.stringify(
          {
            records: this.trafficCache,
            last_counters: this.lastKnownCounters,
            counter_breaks: this.counterBreaks,
            usage_calibrations: this.calibrations,
            updated_at: new Date().toISOString(),
          },
          null,
          2
        ),
        "utf-8"
      );
      fs.renameSync(temporary, this.trafficFile);
      return true;
    } catch (err) {
      console.error("[NetForecast] Failed to save storage:", err);
      return false;
    }
  }

  /**
   * 获取节点历史采样记录。如无采样记录，严格返回空数组，绝不生成假数据。
   */
  public getNodeHistory(nodeId: string): TrafficRecord[] {
    return this.trafficCache[nodeId] || [];
  }

  public getLastSample(nodeId: string) {
    const sample = this.lastKnownCounters[nodeId];
    return sample && readCounterPoints([{
      time: sample.time, net_total_down: sample.in, net_total_up: sample.out,
      net_in: sample.inRate, net_out: sample.outRate,
    }])[0];
  }

  public getCounterBreaks(nodeId: string): CounterBreak[] {
    return this.counterBreaks[nodeId] || [];
  }

  public setCounterBreaks(nodeId: string, changes: CounterBreak[], now: Date) {
    if (!changes.length) return;
    const earliest = now.getTime() - 90 * 86400_000;
    const byTime = new Map(this.getCounterBreaks(nodeId).filter(change => change.after.at >= earliest)
      .map(change => [change.after.at, change]));
    for (const change of changes) byTime.set(change.after.at, change);
    const previous = this.getCounterBreaks(nodeId);
    this.counterBreaks[nodeId] = Array.from(byTime.values()).sort((a, b) => a.after.at - b.after.at);
    if (!this.save()) {
      this.counterBreaks[nodeId] = previous;
      throw new Error("Could not persist counter break");
    }
  }

  public getCalibration(nodeId: string): UsageCalibration | undefined {
    return this.calibrations[nodeId];
  }

  public setCalibration(nodeId: string, calibration?: UsageCalibration) {
    const previous = this.calibrations[nodeId];
    if (calibration) this.calibrations[nodeId] = calibration;
    else delete this.calibrations[nodeId];
    if (!this.save()) {
      if (previous) this.calibrations[nodeId] = previous;
      else delete this.calibrations[nodeId];
      throw new Error("Could not persist usage calibration");
    }
  }

  /**
   * 合并按日同步的历史记录，以新记录覆盖相同日期。
   */
  public setNodeHistory(nodeId: string, history: TrafficRecord[]) {
    if (!nodeId) return;
    const byDate = new Map<string, TrafficRecord>();
    for (const record of this.trafficCache[nodeId] || []) {
      if (record && record.date) byDate.set(record.date, record);
    }
    for (const record of history) {
      if (!record || !record.date) continue;
      const previous = byDate.get(record.date);
      if (previous?.counter_breaks && !record.counter_breaks) continue;
      byDate.set(record.date, record);
    }
    this.trafficCache[nodeId] = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date)).slice(-90);
    this.save();
  }

  /**
   * 记录实时采样的流量计数器并换算为每日增量
   */
  public recordSample(nodeId: string, currentIn: unknown, currentOut: unknown, now: Date = new Date(), tzOffsetHours: number = 8, inRate?: number, outRate?: number) {
    if (!nodeId || typeof currentIn !== "number" || typeof currentOut !== "number") return;
    if (!Number.isFinite(currentIn) || !Number.isFinite(currentOut) || currentIn < 0 || currentOut < 0) return;
    // Both totals at 0 means the node has no counter yet, not that it reset.
    if (currentIn === 0 && currentOut === 0) return;
    const last = this.getLastSample(nodeId);
    this.lastKnownCounters[nodeId] = {
      in: currentIn,
      out: currentOut,
      time: now.getTime(),
      inRate,
      outRate,
    };

    if (!last) {
      // 第一次采样仅记录基线
      this.save();
      return;
    }

    const [current] = readCounterPoints([{ time: now.getTime(), net_total_down: currentIn, net_total_up: currentOut }]);
    const changes = this.getCounterBreaks(nodeId)
      .filter(change => change.after.at >= last.at - 300_000 && change.after.at <= current.at);
    const bridged = bridgeCounterInterval(last, current, changes);
    const deltaIn = bridged?.down ?? (currentIn >= last.down ? currentIn - last.down : currentIn);
    const deltaOut = bridged?.up ?? (currentOut >= last.up ? currentOut - last.up : currentOut);

    // 如果两者均为 0 则无需额外产生空写
    if (deltaIn === 0 && deltaOut === 0) {
      return;
    }

    const todayStr = new Date(now.getTime() + tzOffsetHours * 3600000).toISOString().split("T")[0];
    const history = this.trafficCache[nodeId] || [];
    let todayRecord = history.find((r) => r.date === todayStr);

    if (todayRecord) {
      todayRecord.in_bytes += deltaIn;
      todayRecord.out_bytes += deltaOut;
      todayRecord.total_bytes = todayRecord.in_bytes + todayRecord.out_bytes;
      todayRecord.timestamp = now.getTime();
    } else {
      todayRecord = {
        date: todayStr,
        timestamp: now.getTime(),
        in_bytes: deltaIn,
        out_bytes: deltaOut,
        total_bytes: deltaIn + deltaOut,
      };
      history.push(todayRecord);
    }

    // 保留最近 90 天的历史
    if (history.length > 90) {
      history.splice(0, history.length - 90);
    }

    this.trafficCache[nodeId] = history;
    this.save();
  }
}
