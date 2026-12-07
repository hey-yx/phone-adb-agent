import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { Elysia, t } from "elysia";

import { type CollectFieldSpec, normalizeCollectFieldSpecs } from "../agent";
import type { AppDatabase } from "../db";
import { normalizeProfileUpdateConfig, type ProfileUpdateConfig } from "../profile-assets";
import { deleteRunRecordingFiles, getRunTracePath, getRunVideoPath, resolveRecordingsDir } from "../run-recorder";
import { loadSeedConfig } from "../seed";
import { parsePositiveIntId } from "../utils";

const profileUpdateSchema = t.Optional(
  t.Union([
    t.Null(),
    t.Object({
      enabled: t.Boolean(),
      update_avatar: t.Optional(t.Boolean()),
      update_nickname: t.Optional(t.Boolean()),
      avatar_mode: t.Optional(t.Union([t.Literal("pool"), t.Literal("api")])),
      avatar_provider: t.Optional(t.String()),
      avatar_custom_url: t.Optional(t.String()),
      avatar_custom_json_path: t.Optional(t.String()),
      avatar_group: t.Optional(t.String()),
      nickname_mode: t.Optional(t.Union([t.Literal("pool"), t.Literal("generate"), t.Literal("custom_api")])),
      nickname_style: t.Optional(t.String()),
      nickname_custom_url: t.Optional(t.String()),
      nickname_custom_json_path: t.Optional(t.String()),
      cleanup_avatar: t.Optional(t.Boolean()),
    }),
  ]),
);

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
  persona_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
  library_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
  comment_mode: t.Optional(
    t.Union([t.Literal("ai_only"), t.Literal("library_only"), t.Literal("hybrid"), t.Null()]),
  ),
  promo_intent: t.Optional(t.String()),
  collect_template_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
  collect_fields: t.Optional(
    t.Array(t.Union([t.String(), t.Object({ key: t.String(), label: t.String() })])),
  ),
  profile_update: profileUpdateSchema,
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
  persona_id?: number | null;
  library_id?: number | null;
  comment_mode?: "ai_only" | "library_only" | "hybrid" | null;
  promo_intent?: string;
  collect_template_id?: number | null;
  collect_fields?: Array<CollectFieldSpec | string>;
  profile_update?: unknown;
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
    persona_id: body.persona_id ?? null,
    library_id: body.library_id ?? null,
    comment_mode: body.comment_mode ?? null,
    promo_intent: (body.promo_intent ?? "").trim(),
    collect_template_id: body.collect_template_id ?? null,
    collect_fields: normalizeCollectFieldSpecs(body.collect_fields),
    profile_update: normalizeProfileUpdateConfig(body.profile_update) as ProfileUpdateConfig | null,
  };
}

function csvCell(val: string): string {
  const safe = /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  return `"${safe.replace(/"/g, '""')}"`;
}

const BASE_COLLECTED_ALIASES = {
  keyword: ["keyword", "search_keyword", "query", "channel", "关键词", "搜索关键词", "当前搜索关键词"],
  note_type: ["note_type", "type", "笔记类型", "内容类型"],
  title: ["title", "headline", "标题", "笔记标题", "文章标题"],
  author: ["author", "nickname", "user", "作者", "作者昵称", "发布者", "博主"],
  content: ["content", "body", "desc", "text", "正文", "正文内容", "发帖正文", "发帖正文内容", "帖子正文", "内容"],
  tags: ["tags", "topics", "topic_tags", "hashtags", "话题标签", "标签", "话题"],
  likes: ["likes", "like_count", "likes_count", "点赞数", "点赞"],
  collects: ["collects", "collect_count", "collects_count", "favorites", "收藏数", "收藏"],
  comments_count: ["comments_count", "comment_count", "comments_num", "评论数", "评论数量"],
  publish_info: ["publish_info", "publish_time", "post_time", "time", "location", "发布时间", "发布信息"],
  comments: ["comments", "精选评论", "评论列表", "热评", "评论"],
  app_package: ["app_package"],
} as const;

const BASE_COLLECTED_KEYS = new Set<string>(Object.values(BASE_COLLECTED_ALIASES).flat());

function formatRawValue(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map((item) => formatRawValue(item)).filter(Boolean).join(" ");
  if (typeof v === "object") {
    const serialized = JSON.stringify(v);
    return serialized && serialized !== "{}" ? serialized : "";
  }
  return String(v).trim();
}

function parseRawObject(rawJson: string): Record<string, unknown> {
  if (!rawJson) return {};
  try {
    const obj = JSON.parse(rawJson) as unknown;
    return obj && typeof obj === "object" && !Array.isArray(obj) ? (obj as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function pickRawAlias(rawObj: Record<string, unknown>, keys: readonly string[]): string {
  for (const k of keys) {
    if (k in rawObj) {
      const val = formatRawValue(rawObj[k]);
      if (val) return val;
    }
  }
  return "";
}

function parseRawCollectedExtras(rawJson: string): Record<string, string> {
  const obj = parseRawObject(rawJson);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (BASE_COLLECTED_KEYS.has(k)) continue;
    const val = formatRawValue(v);
    if (val) out[k] = val;
  }
  return out;
}

function formatCollectedPostsCsv(
  posts: ReturnType<AppDatabase["listCollectedPosts"]>,
  fieldLabels: Map<string, string> = new Map(),
): string {
  const rawPerPost = posts.map((p) => parseRawObject(p.raw_json));
  const stdColumns: Array<{
    key: string;
    header: string;
    get: (p: ReturnType<AppDatabase["listCollectedPosts"]>[number], rawObj: Record<string, unknown>) => string;
  }> = [
    { key: "keyword", header: fieldLabels.get("keyword") || "关键词", get: (p, raw) => p.keyword || pickRawAlias(raw, BASE_COLLECTED_ALIASES.keyword) },
    { key: "note_type", header: fieldLabels.get("note_type") || "类型", get: (p, raw) => p.note_type || pickRawAlias(raw, BASE_COLLECTED_ALIASES.note_type) },
    { key: "title", header: fieldLabels.get("title") || "标题", get: (p, raw) => p.title || pickRawAlias(raw, BASE_COLLECTED_ALIASES.title) },
    { key: "author", header: fieldLabels.get("author") || "作者", get: (p, raw) => p.author || pickRawAlias(raw, BASE_COLLECTED_ALIASES.author) },
    { key: "content", header: fieldLabels.get("content") || "正文内容", get: (p, raw) => p.content || pickRawAlias(raw, BASE_COLLECTED_ALIASES.content) },
    {
      key: "tags",
      header: fieldLabels.get("tags") || "标签",
      get: (p, raw) => {
        try {
          const arr = JSON.parse(p.tags_json || "[]") as unknown[];
          if (Array.isArray(arr) && arr.length) return arr.map(String).join(" ");
        } catch {
          if (p.tags_json && p.tags_json !== "[]") return p.tags_json;
        }
        return pickRawAlias(raw, BASE_COLLECTED_ALIASES.tags);
      },
    },
    { key: "likes", header: fieldLabels.get("likes") || "点赞", get: (p, raw) => p.likes || pickRawAlias(raw, BASE_COLLECTED_ALIASES.likes) },
    { key: "collects", header: fieldLabels.get("collects") || "收藏", get: (p, raw) => p.collects || pickRawAlias(raw, BASE_COLLECTED_ALIASES.collects) },
    { key: "comments_count", header: fieldLabels.get("comments_count") || "评论数", get: (p, raw) => p.comments_count || pickRawAlias(raw, BASE_COLLECTED_ALIASES.comments_count) },
    { key: "publish_info", header: fieldLabels.get("publish_info") || "补充信息", get: (p, raw) => p.publish_info || pickRawAlias(raw, BASE_COLLECTED_ALIASES.publish_info) },
    {
      key: "comments",
      header: fieldLabels.get("comments") || "精选评论",
      get: (p, raw) => {
        try {
          const arr = JSON.parse(p.comments_json || "[]") as unknown[];
          if (Array.isArray(arr) && arr.length) return arr.map(String).join(" | ");
        } catch {
          if (p.comments_json && p.comments_json !== "[]") return p.comments_json;
        }
        return pickRawAlias(raw, BASE_COLLECTED_ALIASES.comments);
      },
    },
  ];

  const activeStdCols = stdColumns.filter((col) => posts.some((p, idx) => col.get(p, rawPerPost[idx] ?? {}).trim() !== ""));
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

  const header = [
    "ID",
    "任务ID",
    "设备",
    "应用",
    ...activeStdCols.map((c) => c.header),
    ...extraKeys.map((k) => fieldLabels.get(k) || k),
    "采集时间",
  ];
  const rows = posts.map((p, idx) => {
    const rawObj = rawPerPost[idx] ?? {};
    const ex = extrasPerPost[idx] ?? {};
    return [
      String(p.id),
      p.run_id ? String(p.run_id) : "",
      p.serial,
      p.app_package || pickRawAlias(rawObj, BASE_COLLECTED_ALIASES.app_package),
      ...activeStdCols.map((c) => c.get(p, rawObj)),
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
    .get("/api/stats/usage", ({ query }) => {
      const days = Number(query.days) || 30;
      return { ...db.getUsageStats(days), runs: db.getRunStats(days) };
    })
    .delete("/api/stats/usage", () => {
      db.clearUsageStats();
      return { status: "cleared" };
    })
    .get("/api/memories", ({ query }) => {
      const serial = typeof query.serial === "string" && query.serial.trim() ? query.serial.trim() : undefined;
      const accountId =
        typeof query.account_id === "string"
          ? query.account_id === "__empty__"
            ? ""
            : query.account_id.trim() || undefined
          : undefined;
      const rawDays = Number(query.days);
      const sinceDays = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(365, Math.round(rawDays)) : undefined;
      const rawLimit = Number(query.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.round(rawLimit)) : 100;
      return { memories: db.listAgentMemories({ serial, accountId, sinceDays, limit }) };
    })
    .delete("/api/memories", ({ query }) => {
      const serial = typeof query.serial === "string" && query.serial.trim() ? query.serial.trim() : undefined;
      const accountId =
        typeof query.account_id === "string"
          ? query.account_id === "__empty__"
            ? ""
            : query.account_id.trim() || undefined
          : undefined;
      const rawId = Number(query.id);
      const id = Number.isInteger(rawId) && rawId > 0 ? rawId : undefined;
      const deleted = db.clearAgentMemories({ serial, accountId, id });
      return { status: "cleared", deleted };
    })
    .post(
      "/api/memories/bind",
      ({ body, set }) => {
        const accountId = body.account_id.trim();
        if (!accountId) {
          set.status = 400;
          return { detail: "请填写目标账号 ID" };
        }
        const serial = typeof body.serial === "string" && body.serial.trim() ? body.serial.trim() : undefined;
        const updated = db.bindUnassignedAgentMemories({ accountId, serial });
        return { status: "bound", account_id: accountId, updated };
      },
      {
        body: t.Object({
          account_id: t.String({ minLength: 1, maxLength: 64 }),
          serial: t.Optional(t.String()),
        }),
      },
    )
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
      deleteRunRecordingFiles(resolveRecordingsDir(db.dbPath), id);
      return { status: "deleted" };
    })
    .delete("/api/history/runs", () => {
      db.clearTaskRuns();
      const recordingsDir = resolveRecordingsDir(db.dbPath);
      if (recordingsDir && existsSync(recordingsDir)) {
        const activeIds = new Set(db.listTaskRuns(1000).map((r) => r.id));
        for (const name of readdirSync(recordingsDir)) {
          const m = /^run_(\d+)\.(?:mp4|trace\.json)$/.exec(name);
          if (m && !activeIds.has(Number(m[1]))) {
            try {
              unlinkSync(join(recordingsDir, name));
            } catch {
              // ignore
            }
          }
        }
      }
      return { status: "cleared" };
    })
    .get("/api/history/runs/:id/trace", ({ params, set }) => {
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
      const recordingsDir = resolveRecordingsDir(db.dbPath);
      if (!recordingsDir) {
        return { available: false, trace: null };
      }
      const tracePath = getRunTracePath(recordingsDir, id);
      if (!existsSync(tracePath)) {
        return { available: false, trace: null };
      }
      try {
        const trace = JSON.parse(readFileSync(tracePath, "utf-8"));
        return { available: true, trace };
      } catch {
        return { available: false, trace: null };
      }
    })
    .get("/api/history/runs/:id/video", ({ params, request, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的任务记录 ID" };
      }
      const recordingsDir = resolveRecordingsDir(db.dbPath);
      if (!recordingsDir) {
        set.status = 404;
        return { detail: "当前环境未启用录像存储" };
      }
      const videoPath = getRunVideoPath(recordingsDir, id);
      if (!existsSync(videoPath)) {
        set.status = 404;
        return { detail: "未找到该次任务的屏幕录像" };
      }
      const fileSize = statSync(videoPath).size;
      const file = Bun.file(videoPath);
      const rangeHeader = request.headers.get("range");
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (match && (match[1] || match[2])) {
          let start: number;
          let end: number;
          if (!match[1] && match[2]) {
            const suffixLen = Number(match[2]);
            start = suffixLen > 0 ? Math.max(0, fileSize - suffixLen) : fileSize;
            end = fileSize - 1;
          } else {
            start = Number(match[1]);
            end = match[2] ? Math.min(fileSize - 1, Number(match[2])) : fileSize - 1;
          }
          if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < fileSize) {
            return new Response(file.slice(start, end + 1), {
              status: 206,
              headers: {
                "Content-Type": "video/mp4",
                "Content-Length": String(end - start + 1),
                "Content-Range": `bytes ${start}-${end}/${fileSize}`,
                "Accept-Ranges": "bytes",
                "Cache-Control": "no-cache",
              },
            });
          }
        }
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${fileSize}` },
        });
      }
      return new Response(file, {
        status: 200,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(fileSize),
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-cache",
        },
      });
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
    .post("/api/tasks/saved/seed-defaults", () => {
      const res = db.seedDefaultSavedTasks();
      return {
        ...res,
        tasks: db.listSavedTasks(),
      };
    })
    .post("/api/tasks/saved/seed-test", ({ set }) => {
      const seedPath = resolve("test-tasks.seed.json");
      if (!existsSync(seedPath)) {
        set.status = 404;
        return { detail: "未找到测试种子文件 test-tasks.seed.json" };
      }
      const res = db.applySeedConfig(seedPath);
      return {
        ...res,
        tasks: db.listSavedTasks(),
      };
    })
    .post("/api/tasks/saved/clear-test", ({ set }) => {
      const seedPath = resolve("test-tasks.seed.json");
      if (!existsSync(seedPath)) {
        set.status = 404;
        return { detail: "未找到测试种子文件 test-tasks.seed.json" };
      }
      const loaded = loadSeedConfig(seedPath, db.dbPath);
      const testTaskNames = new Set((loaded.config?.saved_tasks ?? []).map((t) => t.name));
      const testCollectNames = new Set((loaded.config?.collection_templates ?? []).map((t) => t.name));

      let removedSavedTasks = 0;
      for (const task of db.listSavedTasks()) {
        if (testTaskNames.has(task.name)) {
          db.deleteSavedTask(task.id);
          removedSavedTasks++;
        }
      }

      let removedCollectTemplates = 0;
      for (const tpl of db.listCollectionTemplates()) {
        if (testCollectNames.has(tpl.name)) {
          db.deleteCollectionTemplate(tpl.id);
          removedCollectTemplates++;
        }
      }

      return {
        removed_saved_tasks: removedSavedTasks,
        removed_collect_templates: removedCollectTemplates,
        tasks: db.listSavedTasks(),
      };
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
      return new Response(
        formatCollectedPostsCsv(
          posts,
          (() => {
            const labels = new Map<string, string>();
            if (runId !== undefined) {
              const run = db.getTaskRun(runId);
              if (run) {
                for (const f of run.collect_fields) {
                  if (f.label) labels.set(f.key, f.label);
                }
              }
              return labels;
            }
            for (const tpl of db.listCollectionTemplates()) {
              for (const f of tpl.fields) {
                if (f.label && !labels.has(f.key)) labels.set(f.key, f.label);
              }
            }
            for (const run of db.listTaskRuns(200)) {
              for (const f of run.collect_fields) {
                if (f.label) labels.set(f.key, f.label);
              }
            }
            return labels;
          })(),
        ),
        {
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
