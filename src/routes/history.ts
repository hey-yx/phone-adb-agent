import { Elysia, t } from "elysia";

import type { AppDatabase } from "../db";
import { parsePositiveIntId } from "../utils";

const savedTaskBodySchema = t.Object({
  name: t.String(),
  task: t.String(),
  loop_mode: t.Optional(t.Union([t.Literal("once"), t.Literal("count"), t.Literal("infinite")])),
  target_rounds: t.Optional(t.Number({ minimum: 0, maximum: 100000 })),
  round_delay_sec: t.Optional(t.Number({ minimum: 0, maximum: 3600 })),
  rotate_ip_every: t.Optional(t.Number({ minimum: 0, maximum: 10000 })),
  max_steps: t.Optional(t.Union([t.Number({ minimum: 1, maximum: 1000 }), t.Null()])),
  max_duration_sec: t.Optional(t.Union([t.Number({ minimum: 0, maximum: 86400 }), t.Null()])),
  use_scrcpy: t.Optional(t.Union([t.Boolean(), t.Null()])),
  use_ui_tree: t.Optional(t.Union([t.Boolean(), t.Null()])),
});

function normalizeSavedTaskInput(body: {
  name: string;
  task: string;
  loop_mode?: "once" | "count" | "infinite";
  target_rounds?: number;
  round_delay_sec?: number;
  rotate_ip_every?: number;
  max_steps?: number | null;
  max_duration_sec?: number | null;
  use_scrcpy?: boolean | null;
  use_ui_tree?: boolean | null;
}) {
  const task = body.task.trim();
  const loopMode = body.loop_mode ?? "once";
  const targetRounds =
    loopMode === "count"
      ? Math.min(100000, Math.max(1, Math.round(body.target_rounds ?? 10)))
      : loopMode === "infinite"
        ? 0
        : 1;
  const maxSteps =
    body.max_steps === undefined || body.max_steps === null
      ? null
      : Math.min(1000, Math.max(1, Math.round(body.max_steps)));
  const maxDurationSec =
    body.max_duration_sec === undefined || body.max_duration_sec === null
      ? null
      : Math.min(86400, Math.max(0, Math.round(body.max_duration_sec)));
  return {
    name: body.name.trim() || task.replace(/\s+/g, " ").slice(0, 24),
    task,
    loop_mode: loopMode,
    target_rounds: targetRounds,
    round_delay_sec: Math.min(3600, Math.max(0, body.round_delay_sec ?? 2.0)),
    rotate_ip_every: Math.min(10000, Math.max(0, Math.round(body.rotate_ip_every ?? 0))),
    max_steps: maxSteps,
    max_duration_sec: maxDurationSec,
    use_scrcpy: body.use_scrcpy ?? null,
    use_ui_tree: body.use_ui_tree ?? null,
  };
}

function csvCell(val: string): string {
  const safe = /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  return `"${safe.replace(/"/g, '""')}"`;
}

const BASE_COLLECTED_KEYS = new Set([
  "title",
  "author",
  "content",
  "tags",
  "likes",
  "collects",
  "comments_count",
  "publish_info",
  "keyword",
  "note_type",
  "comments",
  "app_package",
]);

function parseRawCollectedExtras(rawJson: string): Record<string, string> {
  if (!rawJson) return {};
  try {
    const obj = JSON.parse(rawJson) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (BASE_COLLECTED_KEYS.has(k)) continue;
      const val = Array.isArray(v) ? v.map(String).join(" ") : String(v ?? "").trim();
      if (val) out[k] = val;
    }
    return out;
  } catch {
    return {};
  }
}

function formatCollectedPostsCsv(posts: ReturnType<AppDatabase["listCollectedPosts"]>): string {
  const stdColumns: Array<{ header: string; get: (p: ReturnType<AppDatabase["listCollectedPosts"]>[number]) => string }> = [
    { header: "关键词", get: (p) => p.keyword },
    { header: "类型", get: (p) => p.note_type },
    { header: "标题", get: (p) => p.title },
    { header: "作者", get: (p) => p.author },
    { header: "正文内容", get: (p) => p.content },
    {
      header: "标签",
      get: (p) => {
        try {
          const arr = JSON.parse(p.tags_json || "[]") as unknown[];
          return Array.isArray(arr) ? arr.map(String).join(" ") : p.tags_json;
        } catch {
          return p.tags_json;
        }
      },
    },
    { header: "点赞", get: (p) => p.likes },
    { header: "收藏", get: (p) => p.collects },
    { header: "评论数", get: (p) => p.comments_count },
    { header: "补充信息", get: (p) => p.publish_info },
    {
      header: "精选评论",
      get: (p) => {
        try {
          const arr = JSON.parse(p.comments_json || "[]") as unknown[];
          return Array.isArray(arr) ? arr.map(String).join(" | ") : p.comments_json;
        } catch {
          return p.comments_json;
        }
      },
    },
  ];

  const activeStdCols = stdColumns.filter((col) => posts.some((p) => col.get(p).trim() !== ""));
  const extrasPerPost = posts.map((p) => parseRawCollectedExtras(p.raw_json));
  const extraKeys: string[] = [];
  const seenExtra = new Set<string>();
  for (const ex of extrasPerPost) {
    for (const k of Object.keys(ex)) {
      if (!seenExtra.has(k)) {
        seenExtra.add(k);
        extraKeys.push(k);
      }
    }
  }

  const header = ["ID", "任务ID", "设备", "应用", ...activeStdCols.map((c) => c.header), ...extraKeys, "采集时间"];
  const rows = posts.map((p, idx) => {
    const ex = extrasPerPost[idx] ?? {};
    return [
      String(p.id),
      p.run_id ? String(p.run_id) : "",
      p.serial,
      p.app_package,
      ...activeStdCols.map((c) => c.get(p)),
      ...extraKeys.map((k) => ex[k] ?? ""),
      p.created_at,
    ]
      .map(csvCell)
      .join(",");
  });
  return `\uFEFF${[header.map(csvCell).join(","), ...rows].join("\r\n")}`;
}

export function createHistoryRoutes(db: AppDatabase) {
  return new Elysia()
    .get("/api/history/devices", () => ({
      devices: db.listDeviceHistory(),
    }))
    .delete("/api/history/devices/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的设备记录 ID" };
      }
      db.deleteDeviceHistory(id);
      return { status: "deleted" };
    })
    .get("/api/history/ips", () => ({
      logs: db.listIpLogs(),
    }))
    .delete("/api/history/ips", () => {
      db.clearIpLogs();
      return { status: "cleared" };
    })
    .get("/api/history/telemetry", ({ query }) => {
      const serial = typeof query.serial === "string" && query.serial.trim() ? query.serial.trim() : undefined;
      const rawLimit = Number(query.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.round(rawLimit)) : 120;
      return {
        summary: db.getStreamTelemetrySummary(serial),
        samples: db.listStreamTelemetry(serial, limit),
      };
    })
    .delete("/api/history/telemetry", () => {
      db.clearStreamTelemetry();
      return { status: "cleared" };
    })
    .get("/api/history/runs", () => ({
      runs: db.listTaskRuns(),
    }))
    .get("/api/history/runs/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的任务记录 ID" };
      }
      const run = db.getTaskRun(id);
      if (!run) {
        set.status = 404;
        return { detail: "未找到该次任务记录" };
      }
      const events = db.listTaskEvents(id, 2000);
      const events_total = db.countTaskEvents(id);
      const perf_summary = db.getRunPerfSummary(id);
      const collected_posts = db.listCollectedPosts({ runId: id, limit: 500 });
      return {
        run,
        events,
        events_total,
        events_truncated: events_total > events.length,
        perf_summary,
        collected_posts,
      };
    })
    .delete("/api/history/runs/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的任务记录 ID" };
      }
      const outcome = db.deleteTaskRun(id);
      if (outcome === "not_found") {
        set.status = 404;
        return { detail: "未找到该次任务记录" };
      }
      if (outcome === "running") {
        set.status = 409;
        return { detail: "运行中的任务不可删除，请先停止任务" };
      }
      return { status: "deleted" };
    })
    .delete("/api/history/runs", () => {
      db.clearTaskRuns();
      return { status: "cleared" };
    })
    .get("/api/tasks/saved", () => ({
      tasks: db.listSavedTasks(),
    }))
    .post(
      "/api/tasks/saved",
      ({ body, set }) => {
        if (!body.task.trim()) {
          set.status = 400;
          return { detail: "任务描述不能为空" };
        }
        const saved = db.saveTaskTemplate(normalizeSavedTaskInput(body));
        return { task: saved };
      },
      { body: savedTaskBodySchema },
    )
    .put(
      "/api/tasks/saved/:id",
      ({ params, body, set }) => {
        const id = parsePositiveIntId(params.id);
        if (id === null) {
          set.status = 400;
          return { detail: "无效的模板 ID" };
        }
        if (!body.task.trim()) {
          set.status = 400;
          return { detail: "任务描述不能为空" };
        }
        const updated = db.updateSavedTask(id, normalizeSavedTaskInput(body));
        if (!updated) {
          set.status = 404;
          return { detail: "未找到该模板" };
        }
        return { task: updated };
      },
      { body: savedTaskBodySchema },
    )
    .delete("/api/tasks/saved/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的模板 ID" };
      }
      db.deleteSavedTask(id);
      return { status: "deleted" };
    })
    .get("/api/collected", ({ query, set }) => {
      const runIdRaw = typeof query.run_id === "string" ? query.run_id.trim() : "";
      let runId: number | undefined;
      if (runIdRaw) {
        const parsed = parsePositiveIntId(runIdRaw);
        if (parsed === null) {
          set.status = 400;
          return { detail: "无效的 run_id" };
        }
        runId = parsed;
      }
      const rawLimit = Number(query.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(2000, Math.round(rawLimit)) : 200;
      const posts = db.listCollectedPosts({ runId, limit });
      return { posts, total: db.countCollectedPosts(runId) };
    })
    .get("/api/collected/export", ({ query, set }) => {
      const runIdRaw = typeof query.run_id === "string" ? query.run_id.trim() : "";
      let runId: number | undefined;
      if (runIdRaw) {
        const parsed = parsePositiveIntId(runIdRaw);
        if (parsed === null) {
          set.status = 400;
          return { detail: "无效的 run_id" };
        }
        runId = parsed;
      }
      const format = String(query.format ?? "csv").toLowerCase();
      const posts = db.listCollectedPosts({ runId, limit: 2000 });
      const suffix = runId !== undefined ? `-run-${runId}` : "";
      if (format === "json") {
        return new Response(JSON.stringify({ posts }, null, 2), {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="collected-posts${suffix}.json"`,
          },
        });
      }
      return new Response(formatCollectedPostsCsv(posts), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="collected-posts${suffix}.csv"`,
        },
      });
    })
    .delete("/api/collected/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的采集记录 ID" };
      }
      db.deleteCollectedPost(id);
      return { status: "deleted" };
    })
    .delete("/api/collected", ({ query, set }) => {
      const runIdRaw = typeof query.run_id === "string" ? query.run_id.trim() : "";
      let runId: number | undefined;
      if (runIdRaw) {
        const parsed = parsePositiveIntId(runIdRaw);
        if (parsed === null) {
          set.status = 400;
          return { detail: "无效的 run_id" };
        }
        runId = parsed;
      }
      db.clearCollectedPosts(runId);
      return { status: "cleared" };
    });
}
