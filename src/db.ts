import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { CollectedPostPayload } from "./agent";

export interface DeviceHistoryRecord {
  id: number;
  serial: string;
  address: string;
  pair_address: string;
  model: string;
  connection_type: "usb" | "wireless";
  paired: number;
  last_status: string;
  last_error: string;
  last_seen_at: string;
}

export interface IpLogRecord {
  id: number;
  serial: string;
  ip: string;
  action: string;
  detail: string;
  created_at: string;
}

export interface SavedTaskRecord {
  id: number;
  name: string;
  task: string;
  loop_mode: "once" | "count" | "infinite";
  target_rounds: number;
  round_delay_sec: number;
  rotate_ip_every: number;
  max_steps: number | null;
  max_duration_sec: number | null;
  use_scrcpy: number | null;
  use_ui_tree: number | null;
  created_at: string;
  updated_at: string;
}

export interface TaskRunRecord {
  id: number;
  serial: string;
  task: string;
  model: string;
  base_url: string;
  loop_mode: "once" | "count" | "infinite";
  target_rounds: number;
  completed_rounds: number;
  total_steps: number;
  status: string;
  summary: string;
  started_at: string;
  ended_at: string | null;
}

export interface TaskEventRecord {
  id: number;
  run_id: number;
  round: number;
  step: number;
  type: string;
  action: string;
  coords_json: string;
  metrics_json: string;
  thought: string;
  message: string;
  elapsed_sec: number;
  created_at: string;
}

export interface StreamTelemetryRecord {
  id: number;
  serial: string;
  tunnel_mode: string;
  mode: string;
  resolution: string;
  sock_fps: number;
  sock_kbps: number;
  sock_avg_gap_ms: number;
  sock_max_gap_ms: number;
  ws_fps: number;
  ws_kbps: number;
  ws_dropped: number;
  ws_buffered_kb: number;
  render_fps: number;
  decode_queue: number;
  decode_drops: number;
  codec: string;
  ffmpeg_active: number;
  created_at: string;
}

export interface StreamTelemetrySummary {
  samples: number;
  avg_sock_fps: number;
  avg_ws_fps: number;
  avg_render_fps: number;
  avg_sock_kbps: number;
  avg_gap_ms: number;
  max_gap_ms: number;
  total_ws_dropped: number;
  total_decode_drops: number;
  avg_decode_queue: number;
  fallback_samples: number;
}

export interface RunPerfSummary {
  step_count: number;
  avg_capture_ms: number;
  avg_ui_tree_ms: number;
  avg_vlm_ms: number;
  avg_action_ms: number;
  scrcpy_steps: number;
  screencap_steps: number;
}

export interface CollectedPostRecord {
  id: number;
  run_id: number | null;
  serial: string;
  app_package: string;
  keyword: string;
  note_type: string;
  title: string;
  author: string;
  content: string;
  tags_json: string;
  likes: string;
  collects: string;
  comments_count: string;
  publish_info: string;
  comments_json: string;
  raw_json: string;
  created_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class AppDatabase {
  readonly db: Database;

  constructor(dbPath = "data/phone-agent.db") {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
    // Clean up any historical orphaned events created before foreign_keys was enabled
    this.db.exec("DELETE FROM task_events WHERE run_id NOT IN (SELECT id FROM task_runs);");
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS device_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        serial TEXT NOT NULL UNIQUE,
        address TEXT NOT NULL DEFAULT '',
        pair_address TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        connection_type TEXT NOT NULL DEFAULT 'wireless',
        paired INTEGER NOT NULL DEFAULT 0,
        last_status TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ip_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        serial TEXT NOT NULL,
        ip TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS saved_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        task TEXT NOT NULL,
        loop_mode TEXT NOT NULL DEFAULT 'once',
        target_rounds INTEGER NOT NULL DEFAULT 1,
        round_delay_sec REAL NOT NULL DEFAULT 2.0,
        rotate_ip_every INTEGER NOT NULL DEFAULT 0,
        max_steps INTEGER DEFAULT NULL,
        max_duration_sec INTEGER DEFAULT NULL,
        use_scrcpy INTEGER DEFAULT NULL,
        use_ui_tree INTEGER DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        serial TEXT NOT NULL,
        task TEXT NOT NULL,
        model TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '',
        loop_mode TEXT NOT NULL DEFAULT 'once',
        target_rounds INTEGER NOT NULL DEFAULT 1,
        completed_rounds INTEGER NOT NULL DEFAULT 0,
        total_steps INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'running',
        summary TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL,
        ended_at TEXT
      );

      CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        round INTEGER NOT NULL DEFAULT 1,
        step INTEGER NOT NULL DEFAULT 0,
        type TEXT NOT NULL,
        action TEXT NOT NULL DEFAULT '',
        coords_json TEXT NOT NULL DEFAULT '',
        metrics_json TEXT NOT NULL DEFAULT '',
        thought TEXT NOT NULL DEFAULT '',
        message TEXT NOT NULL DEFAULT '',
        elapsed_sec REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES task_runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS stream_telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        serial TEXT NOT NULL,
        tunnel_mode TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT '',
        resolution TEXT NOT NULL DEFAULT '',
        sock_fps REAL NOT NULL DEFAULT 0,
        sock_kbps INTEGER NOT NULL DEFAULT 0,
        sock_avg_gap_ms INTEGER NOT NULL DEFAULT 0,
        sock_max_gap_ms INTEGER NOT NULL DEFAULT 0,
        ws_fps REAL NOT NULL DEFAULT 0,
        ws_kbps INTEGER NOT NULL DEFAULT 0,
        ws_dropped INTEGER NOT NULL DEFAULT 0,
        ws_buffered_kb INTEGER NOT NULL DEFAULT 0,
        render_fps REAL NOT NULL DEFAULT 0,
        decode_queue INTEGER NOT NULL DEFAULT 0,
        decode_drops INTEGER NOT NULL DEFAULT 0,
        codec TEXT NOT NULL DEFAULT '',
        ffmpeg_active INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_task_events_run_id ON task_events(run_id);
      CREATE INDEX IF NOT EXISTS idx_ip_logs_created_at ON ip_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stream_telemetry_id ON stream_telemetry(id DESC);
      CREATE INDEX IF NOT EXISTS idx_stream_telemetry_serial ON stream_telemetry(serial, id DESC);

      CREATE TABLE IF NOT EXISTS collected_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER,
        serial TEXT NOT NULL,
        app_package TEXT NOT NULL DEFAULT '',
        keyword TEXT NOT NULL DEFAULT '',
        note_type TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        author TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        likes TEXT NOT NULL DEFAULT '',
        collects TEXT NOT NULL DEFAULT '',
        comments_count TEXT NOT NULL DEFAULT '',
        publish_info TEXT NOT NULL DEFAULT '',
        comments_json TEXT NOT NULL DEFAULT '[]',
        raw_json TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES task_runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_collected_posts_run_id ON collected_posts(run_id);
      CREATE INDEX IF NOT EXISTS idx_collected_posts_created_at ON collected_posts(id DESC);
    `);

    const savedCols = this.db.query("PRAGMA table_info(saved_tasks)").all() as Array<{ name: string }>;
    const savedColNames = new Set(savedCols.map((c) => c.name));
    if (!savedColNames.has("max_steps")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN max_steps INTEGER DEFAULT NULL;");
    }
    if (!savedColNames.has("max_duration_sec")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN max_duration_sec INTEGER DEFAULT NULL;");
    }
    if (!savedColNames.has("use_scrcpy")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN use_scrcpy INTEGER DEFAULT NULL;");
    }
    if (!savedColNames.has("use_ui_tree")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN use_ui_tree INTEGER DEFAULT NULL;");
    }

    const eventCols = this.db.query("PRAGMA table_info(task_events)").all() as Array<{ name: string }>;
    const eventColNames = new Set(eventCols.map((c) => c.name));
    if (!eventColNames.has("metrics_json")) {
      this.db.exec("ALTER TABLE task_events ADD COLUMN metrics_json TEXT NOT NULL DEFAULT '';");
    }
  }

  upsertDevice(input: {
    serial: string;
    address?: string;
    pair_address?: string;
    model?: string;
    connection_type?: "usb" | "wireless";
    paired?: boolean;
    last_status: string;
    last_error?: string;
  }): void {
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO device_history
          (serial, address, pair_address, model, connection_type, paired, last_status, last_error, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(serial) DO UPDATE SET
           address = CASE WHEN excluded.address != '' THEN excluded.address ELSE device_history.address END,
           pair_address = CASE WHEN excluded.pair_address != '' THEN excluded.pair_address ELSE device_history.pair_address END,
           model = CASE WHEN excluded.model != '' THEN excluded.model ELSE device_history.model END,
           connection_type = COALESCE(?, device_history.connection_type),
           paired = COALESCE(?, device_history.paired),
           last_status = excluded.last_status,
           last_error = excluded.last_error,
           last_seen_at = excluded.last_seen_at`,
      )
      .run(
        input.serial,
        input.address ?? "",
        input.pair_address ?? "",
        input.model ?? "",
        input.connection_type ?? (input.serial.includes(":") ? "wireless" : "usb"),
        input.paired ? 1 : 0,
        input.last_status,
        input.last_error ?? "",
        now,
        input.connection_type ?? null,
        input.paired !== undefined ? (input.paired ? 1 : 0) : null,
      );
  }

  listDeviceHistory(limit = 30): DeviceHistoryRecord[] {
    return this.db
      .query("SELECT * FROM device_history ORDER BY last_seen_at DESC LIMIT ?")
      .all(limit) as DeviceHistoryRecord[];
  }

  deleteDeviceHistory(id: number): void {
    this.db.query("DELETE FROM device_history WHERE id = ?").run(id);
  }

  addIpLog(serial: string, ip: string, action: string, detail = ""): void {
    this.db
      .query("INSERT INTO ip_logs (serial, ip, action, detail, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(serial, ip, action, detail, nowIso());
  }

  listIpLogs(limit = 50): IpLogRecord[] {
    return this.db.query("SELECT * FROM ip_logs ORDER BY id DESC LIMIT ?").all(limit) as IpLogRecord[];
  }

  getLatestIpLog(serials: string[]): IpLogRecord | null {
    const unique = [...new Set(serials.map((s) => s.trim()).filter(Boolean))];
    if (unique.length === 0) return null;
    const placeholders = unique.map(() => "?").join(", ");
    return (
      (this.db
        .query(
          `SELECT * FROM ip_logs
           WHERE serial IN (${placeholders})
             AND ip != ''
             AND ip NOT LIKE '未知%'
           ORDER BY id DESC
           LIMIT 1`,
        )
        .get(...unique) as IpLogRecord | null) ?? null
    );
  }

  clearIpLogs(): void {
    this.db.query("DELETE FROM ip_logs").run();
  }

  saveTaskTemplate(input: {
    name: string;
    task: string;
    loop_mode: "once" | "count" | "infinite";
    target_rounds: number;
    round_delay_sec: number;
    rotate_ip_every: number;
    max_steps?: number | null;
    max_duration_sec?: number | null;
    use_scrcpy?: boolean | null;
    use_ui_tree?: boolean | null;
  }): SavedTaskRecord {
    const now = nowIso();
    const res = this.db
      .query(
        `INSERT INTO saved_tasks (name, task, loop_mode, target_rounds, round_delay_sec, rotate_ip_every, max_steps, max_duration_sec, use_scrcpy, use_ui_tree, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.name,
        input.task,
        input.loop_mode,
        input.target_rounds,
        input.round_delay_sec,
        input.rotate_ip_every,
        input.max_steps ?? null,
        input.max_duration_sec ?? null,
        input.use_scrcpy === undefined || input.use_scrcpy === null ? null : input.use_scrcpy ? 1 : 0,
        input.use_ui_tree === undefined || input.use_ui_tree === null ? null : input.use_ui_tree ? 1 : 0,
        now,
        now,
      );
    return this.db
      .query("SELECT * FROM saved_tasks WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as SavedTaskRecord;
  }

  listSavedTasks(limit = 50): SavedTaskRecord[] {
    return this.db
      .query("SELECT * FROM saved_tasks ORDER BY updated_at DESC, id DESC LIMIT ?")
      .all(limit) as SavedTaskRecord[];
  }

  updateSavedTask(
    id: number,
    input: {
      name: string;
      task: string;
      loop_mode: "once" | "count" | "infinite";
      target_rounds: number;
      round_delay_sec: number;
      rotate_ip_every: number;
      max_steps?: number | null;
      max_duration_sec?: number | null;
      use_scrcpy?: boolean | null;
      use_ui_tree?: boolean | null;
    },
  ): SavedTaskRecord | null {
    const res = this.db
      .query(
        `UPDATE saved_tasks
         SET name = ?, task = ?, loop_mode = ?, target_rounds = ?, round_delay_sec = ?, rotate_ip_every = ?, max_steps = ?, max_duration_sec = ?, use_scrcpy = ?, use_ui_tree = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name,
        input.task,
        input.loop_mode,
        input.target_rounds,
        input.round_delay_sec,
        input.rotate_ip_every,
        input.max_steps ?? null,
        input.max_duration_sec ?? null,
        input.use_scrcpy === undefined || input.use_scrcpy === null ? null : input.use_scrcpy ? 1 : 0,
        input.use_ui_tree === undefined || input.use_ui_tree === null ? null : input.use_ui_tree ? 1 : 0,
        nowIso(),
        id,
      );
    if (res.changes === 0) return null;
    return (
      (this.db.query("SELECT * FROM saved_tasks WHERE id = ?").get(id) as SavedTaskRecord | null) ?? null
    );
  }

  deleteSavedTask(id: number): void {
    this.db.query("DELETE FROM saved_tasks WHERE id = ?").run(id);
  }

  createTaskRun(input: {
    serial: string;
    task: string;
    model: string;
    base_url: string;
    loop_mode: "once" | "count" | "infinite";
    target_rounds: number;
  }): number {
    const res = this.db
      .query(
        `INSERT INTO task_runs (serial, task, model, base_url, loop_mode, target_rounds, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.serial,
        input.task,
        input.model,
        input.base_url,
        input.loop_mode,
        input.target_rounds,
        nowIso(),
      );
    return Number(res.lastInsertRowid);
  }

  updateTaskRunProgress(input: {
    runId: number;
    completedRounds?: number;
    totalSteps?: number;
    status?: string;
    summary?: string;
    ended?: boolean;
  }): void {
    this.db
      .query(
        `UPDATE task_runs
         SET completed_rounds = COALESCE(?, completed_rounds),
             total_steps = COALESCE(?, total_steps),
             status = COALESCE(?, status),
             summary = COALESCE(?, summary),
             ended_at = COALESCE(?, ended_at)
         WHERE id = ?`,
      )
      .run(
        input.completedRounds ?? null,
        input.totalSteps ?? null,
        input.status ?? null,
        input.summary ?? null,
        input.ended ? nowIso() : null,
        input.runId,
      );
  }

  appendTaskEvent(input: {
    runId: number;
    round: number;
    step: number;
    type: string;
    action?: string;
    coords?: Record<string, number>;
    metrics?: Record<string, number | string>;
    thought?: string;
    message: string;
    elapsed_sec?: number;
  }): void {
    this.db
      .query(
        `INSERT INTO task_events
          (run_id, round, step, type, action, coords_json, metrics_json, thought, message, elapsed_sec, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.runId,
        input.round,
        input.step,
        input.type,
        input.action ?? "",
        input.coords ? JSON.stringify(input.coords) : "",
        input.metrics ? JSON.stringify(input.metrics) : "",
        input.thought ?? "",
        input.message,
        input.elapsed_sec ?? 0,
        nowIso(),
      );
  }

  recordStreamTelemetry(input: {
    serial: string;
    tunnel_mode: string;
    mode: string;
    resolution: string;
    sock_fps: number;
    sock_kbps: number;
    sock_avg_gap_ms: number;
    sock_max_gap_ms: number;
    ws_fps: number;
    ws_kbps: number;
    ws_dropped: number;
    ws_buffered_kb: number;
    render_fps: number;
    decode_queue: number;
    decode_drops: number;
    codec: string;
    ffmpeg_active: boolean;
  }): void {
    this.db
      .query(
        `INSERT INTO stream_telemetry
          (serial, tunnel_mode, mode, resolution, sock_fps, sock_kbps, sock_avg_gap_ms, sock_max_gap_ms,
           ws_fps, ws_kbps, ws_dropped, ws_buffered_kb, render_fps, decode_queue, decode_drops, codec, ffmpeg_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.serial,
        input.tunnel_mode,
        input.mode,
        input.resolution,
        input.sock_fps,
        input.sock_kbps,
        input.sock_avg_gap_ms,
        input.sock_max_gap_ms,
        input.ws_fps,
        input.ws_kbps,
        input.ws_dropped,
        input.ws_buffered_kb,
        input.render_fps,
        input.decode_queue,
        input.decode_drops,
        input.codec,
        input.ffmpeg_active ? 1 : 0,
        nowIso(),
      );
    // Keep at most 2000 recent samples so the SQLite table remains bounded
    this.db.exec(
      "DELETE FROM stream_telemetry WHERE id <= (SELECT COALESCE(MAX(id), 0) - 2000 FROM stream_telemetry);",
    );
  }

  listStreamTelemetry(serial?: string, limit = 120): StreamTelemetryRecord[] {
    const cleanSerial = serial?.trim();
    if (cleanSerial) {
      return this.db
        .query("SELECT * FROM stream_telemetry WHERE serial = ? ORDER BY id DESC LIMIT ?")
        .all(cleanSerial, limit) as StreamTelemetryRecord[];
    }
    return this.db.query("SELECT * FROM stream_telemetry ORDER BY id DESC LIMIT ?").all(limit) as StreamTelemetryRecord[];
  }

  getStreamTelemetrySummary(serial?: string): StreamTelemetrySummary {
    const cleanSerial = serial?.trim();
    const whereClause = cleanSerial ? "WHERE serial = ?" : "";
    const row = (cleanSerial
      ? this.db
          .query(
            `SELECT
              COUNT(*) AS samples,
              COALESCE(AVG(sock_fps), 0) AS avg_sock_fps,
              COALESCE(AVG(ws_fps), 0) AS avg_ws_fps,
              COALESCE(AVG(render_fps), 0) AS avg_render_fps,
              COALESCE(AVG(sock_kbps), 0) AS avg_sock_kbps,
              COALESCE(AVG(sock_avg_gap_ms), 0) AS avg_gap_ms,
              COALESCE(MAX(sock_max_gap_ms), 0) AS max_gap_ms,
              COALESCE(SUM(ws_dropped), 0) AS total_ws_dropped,
              COALESCE(SUM(decode_drops), 0) AS total_decode_drops,
              COALESCE(AVG(decode_queue), 0) AS avg_decode_queue,
              COALESCE(SUM(CASE WHEN mode IN ('raw', 'screencap') THEN 1 ELSE 0 END), 0) AS fallback_samples
            FROM (SELECT * FROM stream_telemetry ${whereClause} ORDER BY id DESC LIMIT 300)`,
          )
          .get(cleanSerial)
      : this.db
          .query(
            `SELECT
              COUNT(*) AS samples,
              COALESCE(AVG(sock_fps), 0) AS avg_sock_fps,
              COALESCE(AVG(ws_fps), 0) AS avg_ws_fps,
              COALESCE(AVG(render_fps), 0) AS avg_render_fps,
              COALESCE(AVG(sock_kbps), 0) AS avg_sock_kbps,
              COALESCE(AVG(sock_avg_gap_ms), 0) AS avg_gap_ms,
              COALESCE(MAX(sock_max_gap_ms), 0) AS max_gap_ms,
              COALESCE(SUM(ws_dropped), 0) AS total_ws_dropped,
              COALESCE(SUM(decode_drops), 0) AS total_decode_drops,
              COALESCE(AVG(decode_queue), 0) AS avg_decode_queue,
              COALESCE(SUM(CASE WHEN mode IN ('raw', 'screencap') THEN 1 ELSE 0 END), 0) AS fallback_samples
            FROM (SELECT * FROM stream_telemetry ORDER BY id DESC LIMIT 300)`,
          )
          .get()) as Record<string, number> | null;

    return {
      samples: Math.round(row?.samples ?? 0),
      avg_sock_fps: Math.round((row?.avg_sock_fps ?? 0) * 10) / 10,
      avg_ws_fps: Math.round((row?.avg_ws_fps ?? 0) * 10) / 10,
      avg_render_fps: Math.round((row?.avg_render_fps ?? 0) * 10) / 10,
      avg_sock_kbps: Math.round(row?.avg_sock_kbps ?? 0),
      avg_gap_ms: Math.round(row?.avg_gap_ms ?? 0),
      max_gap_ms: Math.round(row?.max_gap_ms ?? 0),
      total_ws_dropped: Math.round(row?.total_ws_dropped ?? 0),
      total_decode_drops: Math.round(row?.total_decode_drops ?? 0),
      avg_decode_queue: Math.round((row?.avg_decode_queue ?? 0) * 10) / 10,
      fallback_samples: Math.round(row?.fallback_samples ?? 0),
    };
  }

  clearStreamTelemetry(): void {
    this.db.query("DELETE FROM stream_telemetry").run();
  }

  getRunPerfSummary(runId: number): RunPerfSummary {
    const rows = this.db
      .query("SELECT metrics_json FROM task_events WHERE run_id = ? AND type = 'step' AND metrics_json != ''")
      .all(runId) as Array<{ metrics_json: string }>;
    let capSum = 0;
    let uiSum = 0;
    let vlmSum = 0;
    let actSum = 0;
    let scrcpySteps = 0;
    let screencapSteps = 0;
    let count = 0;
    for (const r of rows) {
      try {
        const m = JSON.parse(r.metrics_json) as Record<string, unknown>;
        capSum += Number(m.capture_ms ?? 0);
        uiSum += Number(m.ui_tree_ms ?? 0);
        vlmSum += Number(m.vlm_ms ?? 0);
        actSum += Number(m.action_ms ?? 0);
        if (m.capture_source === "scrcpy") scrcpySteps++;
        else if (m.capture_source === "screencap") screencapSteps++;
        count++;
      } catch {
        // ignore malformed row
      }
    }
    return {
      step_count: count,
      avg_capture_ms: count > 0 ? Math.round(capSum / count) : 0,
      avg_ui_tree_ms: count > 0 ? Math.round(uiSum / count) : 0,
      avg_vlm_ms: count > 0 ? Math.round(vlmSum / count) : 0,
      avg_action_ms: count > 0 ? Math.round(actSum / count) : 0,
      scrcpy_steps: scrcpySteps,
      screencap_steps: screencapSteps,
    };
  }

  listTaskRuns(limit = 40): TaskRunRecord[] {
    return this.db.query("SELECT * FROM task_runs ORDER BY id DESC LIMIT ?").all(limit) as TaskRunRecord[];
  }

  getTaskRun(runId: number): TaskRunRecord | null {
    return this.db.query("SELECT * FROM task_runs WHERE id = ?").get(runId) as TaskRunRecord | null;
  }

  countTaskEvents(runId: number): number {
    const row = this.db.query("SELECT COUNT(*) AS cnt FROM task_events WHERE run_id = ?").get(runId) as { cnt: number } | null;
    return row?.cnt ?? 0;
  }

  listTaskEvents(runId: number, limit = 2000): TaskEventRecord[] {
    return this.db
      .query("SELECT * FROM task_events WHERE run_id = ? ORDER BY id ASC LIMIT ?")
      .all(runId, limit) as TaskEventRecord[];
  }

  deleteTaskRun(runId: number): "deleted" | "not_found" | "running" {
    const existing = this.getTaskRun(runId);
    if (!existing) return "not_found";
    if (existing.status === "running") return "running";
    this.db.query("DELETE FROM task_runs WHERE id = ? AND status != 'running'").run(runId);
    return "deleted";
  }

  clearTaskRuns(): void {
    this.db.query("DELETE FROM task_runs WHERE status != 'running'").run();
  }

  /** Marks any stale 'running' rows from a previous crash/restart as interrupted. */
  closeStaleRuns(): void {
    this.db
      .query(
        `UPDATE task_runs
         SET status = 'interrupted',
             summary = CASE WHEN summary = '' THEN '服务重启，任务中断' ELSE summary END,
             ended_at = COALESCE(ended_at, ?)
         WHERE status = 'running'`,
      )
      .run(nowIso());
  }

  saveCollectedPost(input: {
    run_id?: number | null;
    serial: string;
    payload: CollectedPostPayload;
  }): CollectedPostRecord {
    const p = input.payload;
    const now = nowIso();
    const res = this.db
      .query(
        `INSERT INTO collected_posts
          (run_id, serial, app_package, keyword, note_type, title, author, content, tags_json, likes, collects, comments_count, publish_info, comments_json, raw_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.run_id ?? null,
        input.serial,
        p.app_package ?? "",
        p.keyword ?? "",
        p.note_type ?? "",
        p.title ?? "",
        p.author ?? "",
        p.content ?? "",
        JSON.stringify(p.tags ?? []),
        p.likes ?? "",
        p.collects ?? "",
        p.comments_count ?? "",
        p.publish_info ?? "",
        JSON.stringify(p.comments ?? []),
        JSON.stringify(p),
        now,
      );
    return this.db
      .query("SELECT * FROM collected_posts WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as CollectedPostRecord;
  }

  listCollectedPosts(options?: { runId?: number; limit?: number }): CollectedPostRecord[] {
    const limit = Math.min(2000, Math.max(1, Math.round(options?.limit ?? 200)));
    if (options?.runId !== undefined) {
      return this.db
        .query("SELECT * FROM collected_posts WHERE run_id = ? ORDER BY id DESC LIMIT ?")
        .all(options.runId, limit) as CollectedPostRecord[];
    }
    return this.db
      .query("SELECT * FROM collected_posts ORDER BY id DESC LIMIT ?")
      .all(limit) as CollectedPostRecord[];
  }

  countCollectedPosts(runId?: number): number {
    const row = (
      runId !== undefined
        ? this.db.query("SELECT COUNT(*) AS cnt FROM collected_posts WHERE run_id = ?").get(runId)
        : this.db.query("SELECT COUNT(*) AS cnt FROM collected_posts").get()
    ) as { cnt: number } | null;
    return row?.cnt ?? 0;
  }

  deleteCollectedPost(id: number): void {
    this.db.query("DELETE FROM collected_posts WHERE id = ?").run(id);
  }

  clearCollectedPosts(runId?: number): void {
    if (runId !== undefined) {
      this.db.query("DELETE FROM collected_posts WHERE run_id = ?").run(runId);
      return;
    }
    this.db.query("DELETE FROM collected_posts").run();
  }
}
