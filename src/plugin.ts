import { definePlugin, jsonResponse, server } from "@komari-monitor/plugin-sdk";
import type { PluginRequest, RouteHandler } from "@komari-monitor/plugin-sdk";
import { bridgeCounterInterval, detectCounterBreaks, hasRecentCounterCandidate, needsCounterReview, readCounterPoints, repairCounterHistory } from "./counters";
import { StorageManager } from "./storage";
import { calculateNodeForecast, getTzDateParts } from "./forecast";
import type { NodeCoreConfig, PluginConfig, TrafficRecord } from "./types";

type NetworkRecords = Parameters<typeof readCounterPoints>[0];
type RawHistory = {
  records?: NetworkRecords;
  net_total_down?: number;
  net_total_up?: number;
  live_sample_at?: number | string | null;
  has_live_sample?: boolean;
};
type CoreNodeStatus = {
  net_total_up?: number; net_total_down?: number; net_in?: number; net_out?: number;
  traffic_cycle_mode?: string;
  network?: { totalUp?: number; totalDown?: number; total_up?: number; total_down?: number; up?: number; down?: number };
};
type CoreStatusByNode = Record<string, CoreNodeStatus>;

const syncFreshnessMs = 5 * 60_000;

function adminUser(req: PluginRequest): string | undefined {
  const principal = req.context?.principal;
  return req.context?.role === "admin" && principal?.type === "user" ? principal.user_uuid || undefined : undefined;
}

function isJsonRequest(req: PluginRequest): boolean {
  const contentType = Object.entries(req.headers || {}).find(([name]) => name.toLowerCase() === "content-type")?.[1];
  const mediaType = Array.isArray(contentType) ? contentType[0] : contentType;
  return mediaType?.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

const SAFE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 前端上报的节点只可补充时序历史；节点身份、名称、限额等字段一律以 Komari 核心为准（防存储型 XSS / 数据投毒） */
function mergeSuppliedClients(core: NodeCoreConfig[], supplied: unknown): NodeCoreConfig[] {
  const byId = new Map<string, any>();
  (Array.isArray(supplied) ? supplied : []).forEach((c: any) => {
    if (c && typeof c === "object" && typeof c.uuid === "string") byId.set(c.uuid, c);
  });
  const ids = byId.size ? new Set(byId.keys()) : null;
  return core.filter(c => !ids || ids.has(c.uuid)).map(c => {
    const s = byId.get(c.uuid);
    if (!s) return c;
    const merged: any = { ...c };
    if (Array.isArray(s.daily_history)) {
      merged.daily_history = s.daily_history
        .filter((row: any) => row && typeof row.date === "string" && SAFE_DATE_RE.test(row.date))
        .map((row: any) => {
          const out: any = { date: row.date };
          for (const [k, v] of Object.entries(row)) {
            if (k !== "date" && ((typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean")) out[k] = v;
          }
          return out;
        });
    }
    if (s.fetch_failed === true) merged.fetch_failed = true;
    if (typeof s.fetch_error === "string") merged.fetch_error = s.fetch_error.slice(0, 200);
    for (const k of ["net_total_up", "net_total_down"]) {
      if (typeof s[k] === "number" && Number.isFinite(s[k]) && s[k] >= 0) merged[k] = s[k];
    }
    return merged;
  });
}

function hasFreshLiveCounters(raw: RawHistory, now: number): boolean {
  if (raw.has_live_sample === false || typeof raw.net_total_down !== "number" || !Number.isFinite(raw.net_total_down) || raw.net_total_down < 0
      || typeof raw.net_total_up !== "number" || !Number.isFinite(raw.net_total_up) || raw.net_total_up < 0) return false;
  if (raw.live_sample_at == null) return true;
  const at = typeof raw.live_sample_at === "string" ? Date.parse(raw.live_sample_at) : raw.live_sample_at;
  return Number.isFinite(at) && at <= now + 30_000 && now - at <= syncFreshnessMs;
}

export default definePlugin({
  async load() {
    console.log("[NetForecast] Plugin loaded. Direct database sync mode active (no local settings caching).");

    const storage = new StorageManager();

    // 获取插件托管配置
    const getPluginConfig = async (): Promise<PluginConfig> => {
      const raw = server.getConfig ? (await server.getConfig()) || {} : {};
      return {
        default_reset_day: Number(raw.default_reset_day) || 1,
        warning_threshold: Number(raw.warning_threshold) || 90,
        timezone_offset: raw.timezone_offset !== undefined && Number.isFinite(Number(raw.timezone_offset)) ? Number(raw.timezone_offset) : 8,
        auto_collect_cron: String(raw.auto_collect_cron || "*/10 * * * *"),
        enable_floating_widget: raw.enable_floating_widget !== undefined ? Boolean(raw.enable_floating_widget) : true,
      };
    };

    // 只读配置：前端按日聚合前先获取统计时区。
    server.route("GET", "/api/plugin/net-forecast/config", async (req, res) => {
      try {
        const config = await getPluginConfig();
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ ok: true, config }));
      } catch (error) {
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: String(error) }));
      }
    });

    /** 辅助解析请求体 JSON */
    const parseBody = (body: string) => {
      try {
        const data = JSON.parse(body || "{}");
        return data && typeof data === "object" && !Array.isArray(data) ? data : {};
      } catch (e) {
        return {};
      }
    };

    /**
     * 从 Komari 核心服务直接获取实时 Client 列表（永远以核心数据库为准）
     */
    const fetchCoreClients = async (fallbackClients?: NodeCoreConfig[]): Promise<NodeCoreConfig[]> => {
      let clients = Array.isArray(fallbackClients) ? fallbackClients : [];
      if (!clients.length && server.call) {
        try {
          const res = await server.call("admin:listClients").catch(() => null);
          if (Array.isArray(res) && res.length > 0) {
            clients = res;
          } else {
            const altRes = await server.call("common:getNodes").catch(() => null);
            if (Array.isArray(altRes)) clients = altRes;
          }
        } catch (e) {
          console.warn("[NetForecast] RPC call to core clients notice:", e);
        }
      }

      if (clients.length && server.call) {
        try {
          const response = await server.call<CoreStatusByNode | { data: CoreStatusByNode }>("common:getNodesLatestStatus").catch(() => null);
          const statuses = (response as { data?: CoreStatusByNode } | null)?.data || (response as CoreStatusByNode | null);
          for (const client of clients) {
            const status = statuses?.[client.uuid];
            if (!status) continue;
            const network = status.network || {};
            const rateOut = status.net_out ?? network.up;
            const rateIn = status.net_in ?? network.down;
            if (typeof rateOut === "number") client.net_out = rateOut;
            if (typeof rateIn === "number") client.net_in = rateIn;
            // Komari's status API flattens counters to net_total_*. From the traffic-ledger
            // release on, a node in a non-agent cycle mode reports cycle totals there, not
            // raw NIC counters; mixing those with raw history would corrupt the deltas.
            if (status.traffic_cycle_mode && status.traffic_cycle_mode !== "agent") continue;
            client.net_total_up ??= status.net_total_up ?? network.totalUp ?? network.total_up;
            client.net_total_down ??= status.net_total_down ?? network.totalDown ?? network.total_down;
          }
        } catch (e) {
          console.warn("[NetForecast] getNodesLatestStatus RPC notice:", e);
        }
      }
      return clients;
    };

    const adminSyncReceipts = new Map<string, { editor: string; at: number; tzOffset: number; history: TrafficRecord[] }>();
    const refining = new Map<string, Promise<void>>();
    const lastRefinement = new Map<string, number>();

    async function refineCounterBreaks(uuid: string, now: Date) {
      if (!server.call) return;
      const inFlight = refining.get(uuid);
      if (inFlight) return inFlight;
      const previous = lastRefinement.get(uuid);
      if (previous !== undefined && now.getTime() - previous < syncFreshnessMs) return;
      lastRefinement.set(uuid, now.getTime());

      const pending = (async () => {
        try {
          const result = await server.call<{ records?: NetworkRecords }>("public:getRecordsByUUID", { uuid, load_type: "network", hours: "48" });
          const confirmed = detectCounterBreaks(Array.isArray(result?.records) ? result.records : []);
          const known = new Set(storage.getCounterBreaks(uuid).map(change => change.after.at));
          const discovered = confirmed.filter(change => !known.has(change.after.at));
          if (discovered.length) {
            storage.setCounterBreaks(uuid, discovered, now);
            console.log(JSON.stringify({ plugin: "net-forecast", event: "counter_break_confirmed",
              node_id: uuid, timestamps: discovered.map(change => new Date(change.after.at).toISOString()) }));
          }
        } catch (e) {
          console.warn("[NetForecast] Counter history refinement unavailable:", String(e));
        }
      })();
      refining.set(uuid, pending);
      try {
        await pending;
      } finally {
        refining.delete(uuid);
      }
    }

    function takeClientSample(client: NodeCoreConfig, now: Date, tzOffset: number) {
      storage.recordSample(client.uuid, client.net_total_down, client.net_total_up, now, tzOffset, client.net_in, client.net_out);
    }

    async function pollClientSample(client: NodeCoreConfig, now: Date, tzOffset: number) {
      const before = storage.getLastSample(client.uuid);
      const [after] = readCounterPoints([{
        time: now.getTime(), net_total_down: client.net_total_down, net_total_up: client.net_total_up,
        net_in: client.net_in, net_out: client.net_out,
      }]);
      if (before && after && needsCounterReview(before, after)) {
        await refineCounterBreaks(client.uuid, now);
        const latest = storage.getLastSample(client.uuid);
        if (!latest || latest.at !== before.at || latest.down !== before.down || latest.up !== before.up) return;
        const changes = storage.getCounterBreaks(client.uuid)
          .filter(change => change.after.at >= before.at - 300_000 && change.after.at <= after.at);
        // Allow the next fine bucket to complete before charging a suspect interval.
        if (!bridgeCounterInterval(before, after, changes) && after.at - before.at < 25 * 60_000) return;
      }
      takeClientSample(client, now, tzOffset);
    }

    // 1. 获取所有节点 30 天流量堆叠与未来预测总览接口 (支持 GET 或 POST 附带最新核心客户端)
    const handleOverview: RouteHandler = async (req, res) => {
      try {
        const config = await getPluginConfig();
        // 安全：匿名/非 JSON 请求的 body 一律丢弃（等同 GET）
        const editor = adminUser(req);
        const body = editor && req.body && isJsonRequest(req) ? parseBody(req.body) : {};
        let clients = await fetchCoreClients();
        if (Array.isArray(body.clients) && body.clients.length) clients = mergeSuppliedClients(clients, body.clients);
        const now = new Date();
        const tzOffset = config.timezone_offset;
        const rawByNode: Record<string, RawHistory | undefined> = body.raw_records_map || {};
        if (editor) {
          const candidates = clients.filter(client => {
            const raw = rawByNode[client.uuid];
            return raw && Array.isArray(raw.records) && hasRecentCounterCandidate(raw.records, now.getTime());
          });
          for (let index = 0; index < candidates.length; index += 4) {
            await Promise.all(candidates.slice(index, index + 4).map(client => refineCounterBreaks(client.uuid, now)));
          }
        }

        const today = getTzDateParts(now, tzOffset).dateStr;
        const nodesOverview = clients.map(client => {
          const uuid = client.uuid;
          takeClientSample(client, now, tzOffset);
          const raw = rawByNode[uuid];
          const supplied = Array.isArray(client.daily_history)
            ? client.daily_history.filter(row => row && typeof row.date === "string").map(row => ({ ...row, counter_breaks: undefined }))
            : [];
          const daily = raw && Array.isArray(raw.records)
            ? repairCounterHistory(supplied, raw.records, storage.getCounterBreaks(uuid), tzOffset) : supplied;
          if (Array.isArray(daily) && daily.length) storage.setNodeHistory(uuid, daily);
          const history = storage.getNodeHistory(uuid);
          if (editor && raw && Array.isArray(raw.records) && raw.records.length && !client.fetch_failed
              && hasFreshLiveCounters(raw, now.getTime()) && Array.isArray(daily) && daily.some(row => row.date === today)) {
            adminSyncReceipts.set(uuid, { editor, at: now.getTime(), tzOffset, history: history.map(row => ({ ...row })) });
          } else if (editor && raw) {
            adminSyncReceipts.delete(uuid);
          }
          return calculateNodeForecast(history, client, config.warning_threshold, now, tzOffset, config.default_reset_day, storage.getCalibration(uuid));
        });

        // 状态统计
        const criticalCount = nodesOverview.filter((n) => n.status === "CRITICAL").length;
        const warningCount = nodesOverview.filter((n) => n.status === "WARNING").length;
        const safeCount = nodesOverview.filter((n) => n.status === "SAFE").length;
        const noQuotaCount = nodesOverview.filter((n) => n.status === "NO_QUOTA").length;

        jsonResponse(res, {
          ok: true,
          config,
          summary: {
            total_nodes: nodesOverview.length,
            critical_count: criticalCount,
            warning_count: warningCount,
            safe_count: safeCount,
            no_quota_count: noQuotaCount,
            timezone_offset: tzOffset,
          },
          nodes: nodesOverview,
        });
      } catch (error) {
        jsonResponse(res, { ok: false, error: String(error) }, 500);
      }
    };

    server.route("GET", "/api/plugin/net-forecast/overview", handleOverview);
    server.route("POST", "/api/plugin/net-forecast/overview", handleOverview);

    server.route("POST", "/api/plugin/net-forecast/calibration", async (req, res) => {
      const editor = adminUser(req);
      if (!editor) {
        jsonResponse(res, { ok: false, error: "需要 Komari 管理员登录" }, 403);
        return;
      }
      const contentType = Object.entries(req.headers || {}).find(([name]) => name.toLowerCase() === "content-type")?.[1];
      const mediaType = Array.isArray(contentType) ? contentType[0] : contentType;
      if (mediaType?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
        jsonResponse(res, { ok: false, error: "需要 application/json 请求格式" }, 415);
        return;
      }

      try {
        const { uuid, operation, used_bytes: usedBytes } = parseBody(req.body);
        const clear = operation === "clear";
        if (typeof uuid !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(uuid)
            || (!clear && (operation !== undefined || !Number.isSafeInteger(usedBytes) || usedBytes < 0))) {
          jsonResponse(res, { ok: false, error: "节点或厂商用量无效" }, 400);
          return;
        }

        const client = (await fetchCoreClients()).find(item => item.uuid === uuid);
        if (!client) {
          jsonResponse(res, { ok: false, error: "找不到该节点" }, 404);
          return;
        }

        if (clear) {
          storage.setCalibration(uuid);
        } else {
          const config = await getPluginConfig();
          const now = new Date();
          const date = getTzDateParts(now, config.timezone_offset).dateStr;
          const receipt = adminSyncReceipts.get(uuid);
          const day = receipt?.history.find(row => row.date === date);
          if (!receipt || receipt.editor !== editor || now.getTime() - receipt.at > syncFreshnessMs || receipt.tzOffset !== config.timezone_offset
              || !day || getTzDateParts(new Date(receipt.at), config.timezone_offset).dateStr !== date) {
            jsonResponse(res, { ok: false, error: "暂未取得本节点的最新用量，请刷新后重试" }, 409);
            return;
          }

          const forecast = calculateNodeForecast(receipt.history, client, config.warning_threshold, now,
            config.timezone_offset, config.default_reset_day);
          storage.setCalibration(uuid, {
            cycle_start: forecast.cycle.cycleStart,
            cycle_end: forecast.cycle.cycleEnd,
            timezone_offset: config.timezone_offset,
            mode: forecast.traffic_limit_type,
            date,
            applied_at: receipt.at,
            used_bytes: usedBytes,
            day_in_bytes: day.in_bytes,
            day_out_bytes: day.out_bytes,
            baseline_in_bytes: forecast.cumulative.in_bytes,
            baseline_out_bytes: forecast.cumulative.out_bytes,
          });
        }

        res.setHeader("Cache-Control", "no-store");
        jsonResponse(res, { ok: true });
      } catch (error) {
        jsonResponse(res, { ok: false, error: "无法保存厂商用量校准" }, 500);
        console.warn("[NetForecast] Calibration save failed:", String(error));
      }
    });

    // 2. 节点限额与计费类型修改：直接回写至 Komari 核心数据库，插件自身不落盘缓存
    server.route("POST", "/api/plugin/net-forecast/update-quota", async (req, res) => {
      // 安全：仅限已登录 Komari 管理员，且仅接受 JSON（防 CSRF）
      if (!adminUser(req)) {
        jsonResponse(res, { ok: false, error: "需要 Komari 管理员登录" }, 403);
        return;
      }
      if (!isJsonRequest(req)) {
        jsonResponse(res, { ok: false, error: "需要 application/json 请求格式" }, 415);
        return;
      }
      try {
        const data = parseBody(req.body);
        const uuid = data.uuid || data.node_id;
        if (typeof uuid !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(uuid)) {
          jsonResponse(res, { ok: false, error: "Missing uuid" }, 400);
          return;
        }
        const limit = Math.round(Number(data.traffic_limit));
        const type = String(data.traffic_limit_type || "sum").toLowerCase();
        if (!Number.isSafeInteger(limit) || limit < 0 || !["sum", "max", "min", "up", "down", "upload", "download"].includes(type)) {
          jsonResponse(res, { ok: false, error: "限额参数无效" }, 400);
          return;
        }
        const known = await fetchCoreClients();
        if (!known.some(c => c.uuid === uuid)) {
          jsonResponse(res, { ok: false, error: "找不到该节点" }, 404);
          return;
        }

        const editPayload = {
          uuid: uuid,
          traffic_limit: limit,
          traffic_limit_type: type,
        };

        // 直接调用 Komari 核心 RPC 写入数据库
        let rpcSuccess = false;
        if (server.call) {
          try {
            await server.call("admin:editClient", editPayload);
            rpcSuccess = true;
          } catch (rpcErr) {
            console.warn("[NetForecast] admin:editClient RPC failed:", rpcErr);
          }
        }

        jsonResponse(res, {
          ok: true,
          rpc_success: rpcSuccess,
          message: "Core database update requested",
          payload: editPayload,
        });
      } catch (err: any) {
        res.statusCode = 500;
        jsonResponse(res, { ok: false, error: err.message || String(err) });
      }
    });

    // 3. 定时轮询上报：定期从核心数据库拉取各节点最新流量计数并记录时间序列
    const config = await getPluginConfig();
    try {
      server.cron(config.auto_collect_cron, async () => {
        try {
          const clients = await fetchCoreClients();
          const now = new Date();
          for (let index = 0; index < clients.length; index += 4) {
            await Promise.all(clients.slice(index, index + 4).map(client => pollClientSample(client, now, config.timezone_offset)));
          }
        } catch (e) {
          // ignore background poll error
        }
      });
    } catch (e) {
      console.warn("[NetForecast] Cron registration notice:", e);
    }

    // 4. 注册 RPC 方法
    server.registerRPC("netForecast:getOverview", async () => {
      const config = await getPluginConfig();
      const clients = await fetchCoreClients();
      return {
        ok: true,
        count: clients.length,
        nodes: clients.map((c) => {
          const history = storage.getNodeHistory(c.uuid);
          return calculateNodeForecast(history, c, config.warning_threshold, new Date(), config.timezone_offset, config.default_reset_day, storage.getCalibration(c.uuid));
        }),
      };
    });
  },

  async unload() {
    console.log("[NetForecast] Plugin unloaded.");
  },
});
