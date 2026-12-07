import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import {
  type CollectedPostPayload,
  type CollectFieldSpec,
  normalizeCollectFieldSpecs,
} from "./agent";
import {
  type CommentItemRecord,
  type CommentLibraryRecord,
  type CommentMode,
  DEFAULT_LIBRARY_SEEDS,
  DEFAULT_PERSONA_SEEDS,
  normalizeCommentMode,
  type PersonaRecord,
} from "./personas";
import {
  deleteAvatarFile,
  type NicknameStyleId,
  normalizeNicknameStyle,
  normalizeProfileUpdateConfig,
  type ProfileUpdateConfig,
} from "./profile-assets";
import { type LoadedSeedResult, loadSeedConfig, type SavedTaskSeedSpec } from "./seed";
import { type AgentMemoryRecord, type MemoryActionKind, normalizeAccountId } from "./memory";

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

export interface CollectionTemplateRecord {
  id: number;
  name: string;
  description: string;
  fields: CollectFieldSpec[];
  is_builtin: number;
  created_at: string;
  updated_at: string;
}

export const DEFAULT_COLLECTION_TEMPLATE_SEEDS: Array<{
  name: string;
  description: string;
  fields: CollectFieldSpec[];
}> = [
  {
    name: "图文笔记采集",
    description: "适用于图文/社区类笔记采集（如小红书等），内部统一英文键名、前端展示中文标签。",
    fields: [
      { key: "keyword", label: "关键词" },
      { key: "title", label: "标题" },
      { key: "author", label: "作者昵称" },
      { key: "content", label: "正文内容" },
      { key: "tags", label: "话题标签" },
      { key: "likes", label: "点赞数" },
      { key: "collects", label: "收藏数" },
      { key: "comments_count", label: "评论数" },
      { key: "publish_info", label: "发布时间" },
      { key: "region", label: "地区" },
    ],
  },
  {
    name: "电商商品比价",
    description: "适用于闲鱼、淘宝、拼多多等电商或二手商品信息采集。",
    fields: [
      { key: "keyword", label: "搜索词" },
      { key: "product_name", label: "商品名称" },
      { key: "price", label: "价格" },
      { key: "shop_name", label: "店铺/卖家" },
      { key: "sales", label: "销量/想要" },
      { key: "condition", label: "成色/规格" },
      { key: "region", label: "发货地" },
    ],
  },
];

export const DEFAULT_SAVED_TASK_SEEDS: SavedTaskSeedSpec[] = [
  {
    name: "示例：自动更新小红书昵称与头像",
    task: "打开小红书，点击底部导航栏右下角「我」进入个人主页，点击「编辑资料」：1) 点击头像栏选择「从相册选择」，直接选中相册中最新第 1 张照片并确认裁剪保存；2) 点击「名字」栏，清空旧昵称后填入本轮注入的目标新昵称并保存；完成后返回个人主页确认生效。",
    loop_mode: "once",
    target_rounds: 1,
    round_delay_sec: 2,
    rotate_ip_every: 0,
    profile_update: {
      enabled: true,
      update_avatar: true,
      update_nickname: true,
      avatar_mode: "pool",
      avatar_provider: "dicebear_lorelei",
      nickname_mode: "pool",
      nickname_style: "xhs_daily",
      cleanup_avatar: true,
    },
  },
  {
    name: "示例：自动更新抖音昵称与头像",
    task: "打开抖音，点击底部导航栏右下角「我」进入个人主页，点击「编辑资料」：1) 点击「更换头像」并选择「从相册选择」，直接选中相册中最新第 1 张照片并确认裁剪保存；2) 点击「名字」栏，清空旧昵称后填入本轮注入的目标新昵称并保存；完成后返回个人主页确认生效。",
    loop_mode: "once",
    target_rounds: 1,
    round_delay_sec: 2,
    rotate_ip_every: 0,
    profile_update: {
      enabled: true,
      update_avatar: true,
      update_nickname: true,
      avatar_mode: "pool",
      avatar_provider: "picsum",
      nickname_mode: "pool",
      nickname_style: "douyin_real",
      cleanup_avatar: true,
    },
  },
  {
    name: "抖音漫游养号",
    task:
      "打开抖音，在首页开始漫游刷视频，偏好健身、美食、唱歌、跳舞、日常趣味类内容。\n" +
      "遇到广告或直播直接上滑跳过；感兴趣的视频停留观看几秒，遇到喜欢的或图文类视频可适度点赞或自然评论（评论前先看几条热评保持语气一致）。\n" +
      "结束限制：运行超过 10 分钟就停止，退出 App 返回手机主页。",
    loop_mode: "once",
    target_rounds: 1,
    round_delay_sec: 2,
    rotate_ip_every: 0,
  },
  {
    name: "小红书漫游养号",
    task:
      "打开小红书，在首页推荐流开始漫游浏览养号，偏好健身、美食、旅行、穿搭、日常趣味、数码好物这几类笔记。\n" +
      "遇到广告、赞助或直播/带货贴直接跳过；符合上述偏好的笔记点进去停留阅读几秒，可滑看多图并查看评论区（刷到不是这几类的就少点或不点，继续上滑）。\n" +
      "遇到喜欢的笔记可适度点赞或收藏；觉得有共鸣的可以发一句简短自然的真实评论（评论前先看几条热评保持语气一致）。\n" +
      "结束限制：运行超过 10 分钟就停止，退出 App 返回手机主页。",
    loop_mode: "once",
    target_rounds: 1,
    round_delay_sec: 2,
    rotate_ip_every: 0,
  },
];

export interface ProfileAvatarRecord {
  id: number;
  filename: string;
  source: string;
  group_name: string;
  label: string;
  use_count: number;
  last_used_at: string | null;
  last_used_serial: string;
  enabled: number;
  created_at: string;
}

export interface ProfileNicknameRecord {
  id: number;
  nickname: string;
  style: NicknameStyleId;
  source: string;
  use_count: number;
  last_used_at: string | null;
  last_used_serial: string;
  enabled: number;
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
  persona_id: number | null;
  library_id: number | null;
  comment_mode: CommentMode | null;
  promo_intent: string;
  collect_template_id: number | null;
  collect_fields: CollectFieldSpec[];
  profile_update: ProfileUpdateConfig | null;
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
  persona_id: number | null;
  persona_name: string;
  library_id: number | null;
  comment_mode: string;
  promo_intent: string;
  collect_template_id: number | null;
  collect_template_name: string;
  collect_fields: CollectFieldSpec[];
  recording_available: boolean;
  trace_available: boolean;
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

export interface RunStatRow {
  key: string;
  runs: number;
  finished: number;
  interrupted: number;
  running: number;
  steps: number;
  /** Sum of durations of runs that have ended (seconds). */
  duration_sec: number;
  /** Number of runs contributing to duration_sec. */
  timed_runs: number;
}

export interface RunStats {
  daily: RunStatRow[];
  by_device: RunStatRow[];
  top_tasks: RunStatRow[];
  total: RunStatRow;
}

export interface UsageRow {
  key: string;
  ws_bytes: number;
  stream_secs: number;
  llm_calls: number;
  llm_errors: number;
  llm_req_bytes: number;
  llm_resp_bytes: number;
  prompt_tokens: number;
  completion_tokens: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseCollectFieldsJson(raw: unknown): CollectFieldSpec[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    return normalizeCollectFieldSpecs(JSON.parse(raw));
  } catch {
    return [];
  }
}

function hydrateCollectionTemplate(row: Record<string, unknown>): CollectionTemplateRecord {
  const { fields_json, ...rest } = row;
  return {
    ...(rest as unknown as Omit<CollectionTemplateRecord, "fields">),
    fields: parseCollectFieldsJson(fields_json),
  };
}

function parseProfileUpdateJson(raw: unknown): ProfileUpdateConfig | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return normalizeProfileUpdateConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

function hydrateSavedTask(row: Record<string, unknown>): SavedTaskRecord {
  const { collect_fields_json, profile_update_json, ...rest } = row;
  return {
    ...(rest as unknown as Omit<SavedTaskRecord, "collect_fields" | "profile_update">),
    collect_fields: parseCollectFieldsJson(collect_fields_json),
    profile_update: parseProfileUpdateJson(profile_update_json),
  };
}

function hydrateTaskRun(row: Record<string, unknown>): TaskRunRecord {
  const { collect_fields_json, recording_available, trace_available, ...rest } = row;
  return {
    ...(rest as unknown as Omit<TaskRunRecord, "collect_fields" | "recording_available" | "trace_available">),
    collect_fields: parseCollectFieldsJson(collect_fields_json),
    recording_available: Boolean(recording_available),
    trace_available: Boolean(trace_available),
  };
}

export class AppDatabase {
  readonly db: Database;
  readonly dbPath: string;
  private readonly seedPathOption?: string | null;

  constructor(dbPath = "data/phone-agent.db", options: { seedPath?: string | null } = {}) {
    this.dbPath = dbPath;
    this.seedPathOption = options.seedPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
    // Clean up any historical orphaned events or dangling references created before constraints/cleanup existed
    this.db.exec(`
      DELETE FROM task_events WHERE run_id NOT IN (SELECT id FROM task_runs);
      UPDATE saved_tasks SET persona_id = NULL WHERE persona_id IS NOT NULL AND persona_id NOT IN (SELECT id FROM personas);
      UPDATE saved_tasks SET library_id = NULL WHERE library_id IS NOT NULL AND library_id NOT IN (SELECT id FROM comment_libraries);
      UPDATE saved_tasks SET collect_template_id = NULL WHERE collect_template_id IS NOT NULL AND collect_template_id NOT IN (SELECT id FROM collection_templates);
      UPDATE comment_libraries SET persona_id = NULL WHERE persona_id IS NOT NULL AND persona_id NOT IN (SELECT id FROM personas);
      UPDATE personas SET default_library_id = NULL WHERE default_library_id IS NOT NULL AND default_library_id NOT IN (SELECT id FROM comment_libraries);
    `);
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

      CREATE TABLE IF NOT EXISTS usage_daily (
        day TEXT NOT NULL,
        serial TEXT NOT NULL,
        ws_bytes INTEGER NOT NULL DEFAULT 0,
        stream_secs INTEGER NOT NULL DEFAULT 0,
        llm_calls INTEGER NOT NULL DEFAULT 0,
        llm_errors INTEGER NOT NULL DEFAULT 0,
        llm_req_bytes INTEGER NOT NULL DEFAULT 0,
        llm_resp_bytes INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, serial)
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

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS personas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        role_tag TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        tone_style TEXT NOT NULL DEFAULT '',
        comment_rules TEXT NOT NULL DEFAULT '',
        default_intent TEXT NOT NULL DEFAULT '',
        default_comment_mode TEXT NOT NULL DEFAULT 'hybrid',
        default_library_id INTEGER DEFAULT NULL,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS comment_libraries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        persona_id INTEGER DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS comment_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        library_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        scene_tag TEXT NOT NULL DEFAULT '',
        weight INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        use_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (library_id) REFERENCES comment_libraries(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_comment_items_library_id ON comment_items(library_id);

      CREATE TABLE IF NOT EXISTS collection_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        fields_json TEXT NOT NULL DEFAULT '[]',
        is_builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS profile_avatars (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'upload',
        group_name TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT '',
        use_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT DEFAULT NULL,
        last_used_serial TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS profile_nicknames (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nickname TEXT NOT NULL UNIQUE,
        style TEXT NOT NULL DEFAULT 'mixed',
        source TEXT NOT NULL DEFAULT 'seed',
        use_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT DEFAULT NULL,
        last_used_serial TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        serial TEXT NOT NULL,
        account_id TEXT NOT NULL DEFAULT '',
        app_package TEXT NOT NULL DEFAULT '',
        entity_key TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        author TEXT NOT NULL DEFAULT '',
        action_kind TEXT NOT NULL DEFAULT 'commented',
        content TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);

    const memCols = this.db.query("PRAGMA table_info(agent_memories)").all() as Array<{ name: string }>;
    const memColNames = new Set(memCols.map((c) => c.name));
    if (!memColNames.has("account_id")) {
      this.db.exec("ALTER TABLE agent_memories ADD COLUMN account_id TEXT NOT NULL DEFAULT '';");
    }
    const memUniqueIdxCols = this.db
      .query("PRAGMA index_info(idx_agent_memories_unique_entity)")
      .all() as Array<{ name: string }>;
    if (memUniqueIdxCols.length > 0 && !memUniqueIdxCols.some((c) => c.name === "account_id")) {
      this.db.exec("DROP INDEX IF EXISTS idx_agent_memories_unique_entity;");
      this.db.exec("DROP INDEX IF EXISTS idx_agent_memories_lookup;");
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_agent_memories_lookup
        ON agent_memories(serial, account_id, action_kind, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_memories_unique_entity
        ON agent_memories(serial, account_id, entity_key, action_kind);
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
    if (!savedColNames.has("persona_id")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN persona_id INTEGER DEFAULT NULL;");
    }
    if (!savedColNames.has("library_id")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN library_id INTEGER DEFAULT NULL;");
    }
    if (!savedColNames.has("comment_mode")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN comment_mode TEXT DEFAULT NULL;");
    }
    if (!savedColNames.has("promo_intent")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN promo_intent TEXT NOT NULL DEFAULT '';");
    }
    if (!savedColNames.has("collect_fields_json")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN collect_fields_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!savedColNames.has("collect_template_id")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN collect_template_id INTEGER DEFAULT NULL;");
    }
    if (!savedColNames.has("profile_update_json")) {
      this.db.exec("ALTER TABLE saved_tasks ADD COLUMN profile_update_json TEXT NOT NULL DEFAULT '';");
    }

    const runCols = this.db.query("PRAGMA table_info(task_runs)").all() as Array<{ name: string }>;
    const runColNames = new Set(runCols.map((c) => c.name));
    if (!runColNames.has("persona_id")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN persona_id INTEGER DEFAULT NULL;");
    }
    if (!runColNames.has("persona_name")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN persona_name TEXT NOT NULL DEFAULT '';");
    }
    if (!runColNames.has("library_id")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN library_id INTEGER DEFAULT NULL;");
    }
    if (!runColNames.has("comment_mode")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN comment_mode TEXT NOT NULL DEFAULT '';");
    }
    if (!runColNames.has("promo_intent")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN promo_intent TEXT NOT NULL DEFAULT '';");
    }
    if (!runColNames.has("collect_fields_json")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN collect_fields_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!runColNames.has("collect_template_id")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN collect_template_id INTEGER DEFAULT NULL;");
    }
    if (!runColNames.has("collect_template_name")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN collect_template_name TEXT NOT NULL DEFAULT '';");
    }
    if (!runColNames.has("recording_available")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN recording_available INTEGER NOT NULL DEFAULT 0;");
    }
    if (!runColNames.has("trace_available")) {
      this.db.exec("ALTER TABLE task_runs ADD COLUMN trace_available INTEGER NOT NULL DEFAULT 0;");
    }

    const eventCols = this.db.query("PRAGMA table_info(task_events)").all() as Array<{ name: string }>;
    const eventColNames = new Set(eventCols.map((c) => c.name));
    if (!eventColNames.has("metrics_json")) {
      this.db.exec("ALTER TABLE task_events ADD COLUMN metrics_json TEXT NOT NULL DEFAULT '';");
    }

    const personaCols = this.db.query("PRAGMA table_info(personas)").all() as Array<{ name: string }>;
    const personaColNames = new Set(personaCols.map((c) => c.name));
    if (!personaColNames.has("default_library_id")) {
      this.db.exec("ALTER TABLE personas ADD COLUMN default_library_id INTEGER DEFAULT NULL;");
    }

    this.seedDefaultsIfNeeded();
  }

  private seedDefaultsIfNeeded(): void {
    const loaded = loadSeedConfig(this.seedPathOption, this.dbPath);
    let injectedPersonas = 0;
    let injectedLibraries = 0;
    let injectedCollect = 0;
    let injectedTasks = 0;

    const meta = this.db
      .query("SELECT value FROM app_meta WHERE key = 'seeded_personas_v1'")
      .get() as { value: string } | null;
    if (!meta) {
      const existingCount =
        (this.db.query("SELECT COUNT(*) AS cnt FROM personas").get() as { cnt: number } | null)?.cnt ?? 0;
      if (existingCount === 0) {
        const res = this.seedDefaultPersonas(loaded);
        injectedPersonas = res.added_personas;
        injectedLibraries = res.added_libraries;
      }
      this.db.query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded_personas_v1', '1')").run();
    }

    const collectMeta = this.db
      .query("SELECT value FROM app_meta WHERE key = 'seeded_collect_templates_v1'")
      .get() as { value: string } | null;
    if (!collectMeta) {
      const existingCollectCount =
        (this.db.query("SELECT COUNT(*) AS cnt FROM collection_templates").get() as { cnt: number } | null)?.cnt ?? 0;
      if (existingCollectCount === 0) {
        const res = this.seedDefaultCollectionTemplates(loaded);
        injectedCollect = res.added;
      }
      this.db.query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded_collect_templates_v1', '1')").run();
    }

    const savedTaskMeta = this.db
      .query("SELECT value FROM app_meta WHERE key = 'seeded_saved_tasks_v1'")
      .get() as { value: string } | null;
    if (!savedTaskMeta) {
      const existingTasksCount =
        (this.db.query("SELECT COUNT(*) AS cnt FROM saved_tasks").get() as { cnt: number } | null)?.cnt ?? 0;
      if (existingTasksCount === 0) {
        const res = this.seedDefaultSavedTasks(loaded);
        injectedTasks = res.added;
      }
      this.db.query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded_saved_tasks_v1', '1')").run();
      this.db.query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded_profile_tasks_v1', '1')").run();
    } else if (!loaded.config?.saved_tasks?.length) {
      const profileTasksMeta = this.db
        .query("SELECT value FROM app_meta WHERE key = 'seeded_profile_tasks_v1'")
        .get() as { value: string } | null;
      if (!profileTasksMeta) {
        const existingNames = new Set(this.listSavedTasks(500).map((t) => t.name));
        for (const seed of DEFAULT_SAVED_TASK_SEEDS) {
          if (!seed.profile_update?.enabled || existingNames.has(seed.name)) continue;
          this.saveTaskTemplate({
            name: seed.name,
            task: seed.task,
            loop_mode: seed.loop_mode ?? "once",
            target_rounds: seed.target_rounds ?? 1,
            round_delay_sec: seed.round_delay_sec ?? 2,
            rotate_ip_every: seed.rotate_ip_every ?? 0,
            profile_update: seed.profile_update,
          });
          injectedTasks++;
        }
        this.db.query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded_profile_tasks_v1', '1')").run();
      }
    }

    if (!loaded.config?.saved_tasks?.length) {
      const profileBackfillMeta = this.db
        .query("SELECT value FROM app_meta WHERE key = 'seeded_profile_tasks_v2'")
        .get() as { value: string } | null;
      if (!profileBackfillMeta) {
        const now = nowIso();
        for (const seed of DEFAULT_SAVED_TASK_SEEDS) {
          if (!seed.profile_update?.enabled) continue;
          const normalized = normalizeProfileUpdateConfig(seed.profile_update);
          if (!normalized) continue;
          this.db
            .query(
              "UPDATE saved_tasks SET profile_update_json = ?, updated_at = ? WHERE name = ? AND (profile_update_json IS NULL OR trim(profile_update_json) = '')",
            )
            .run(JSON.stringify(normalized), now, seed.name);
        }
        this.db.query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded_profile_tasks_v2', '1')").run();
      }
    }

    const totalInjected = injectedPersonas + injectedLibraries + injectedCollect + injectedTasks;
    if (totalInjected > 0 && (this.dbPath !== ":memory:" || loaded.source)) {
      const sourceLabel = loaded.source ?? "builtin defaults";
      console.log(
        `[seed] Initialized from ${sourceLabel}: personas=${injectedPersonas}, libraries=${injectedLibraries}, collect_templates=${injectedCollect}, saved_tasks=${injectedTasks}`,
      );
    }
  }

  seedDefaultPersonas(loaded?: LoadedSeedResult): { added_personas: number; added_libraries: number } {
    const effectiveLoaded = loaded ?? loadSeedConfig(this.seedPathOption, this.dbPath);
    const personaSeeds = effectiveLoaded.config?.personas?.length
      ? effectiveLoaded.config.personas
      : DEFAULT_PERSONA_SEEDS;
    const librarySeeds = effectiveLoaded.config?.comment_libraries?.length
      ? effectiveLoaded.config.comment_libraries
      : DEFAULT_LIBRARY_SEEDS;

    const existingPersonas = this.listPersonas();
    const personaIdByName = new Map<string, number>();
    for (const p of existingPersonas) {
      personaIdByName.set(p.name, p.id);
    }
    let addedPersonas = 0;
    for (const seed of personaSeeds) {
      if (personaIdByName.has(seed.name)) continue;
      const created = this.createPersona({ ...seed, is_builtin: !effectiveLoaded.source });
      personaIdByName.set(created.name, created.id);
      addedPersonas++;
    }

    const existingLibraries = this.listCommentLibraries();
    const libIdByName = new Map<string, number>();
    for (const l of existingLibraries) {
      libIdByName.set(l.name, l.id);
    }
    let addedLibraries = 0;
    for (const libSeed of librarySeeds) {
      if (libIdByName.has(libSeed.name)) continue;
      const personaId = libSeed.personaName ? (personaIdByName.get(libSeed.personaName) ?? null) : null;
      const createdLib = this.createCommentLibrary({
        name: libSeed.name,
        description: libSeed.description,
        persona_id: personaId,
      });
      this.createCommentItemsBulk(
        createdLib.id,
        libSeed.items.map((item) => ({
          content: item.content,
          scene_tag: item.scene_tag,
          weight: item.weight ?? 1,
          enabled: true,
        })),
      );
      libIdByName.set(createdLib.name, createdLib.id);
      addedLibraries++;
    }

    for (const seed of personaSeeds) {
      if (!seed.defaultLibraryName) continue;
      const pid = personaIdByName.get(seed.name);
      const lid = libIdByName.get(seed.defaultLibraryName);
      if (pid && lid) {
        const personaRow = this.getPersona(pid);
        if (personaRow && personaRow.default_library_id === null) {
          this.db.query("UPDATE personas SET default_library_id = ? WHERE id = ?").run(lid, pid);
        }
      }
    }
    return { added_personas: addedPersonas, added_libraries: addedLibraries };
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
    persona_id?: number | null;
    library_id?: number | null;
    comment_mode?: CommentMode | null;
    promo_intent?: string;
    collect_template_id?: number | null;
    collect_fields?: Array<CollectFieldSpec | string>;
    profile_update?: ProfileUpdateConfig | null;
  }): SavedTaskRecord {
    const now = nowIso();
    const collectFieldsJson = JSON.stringify(normalizeCollectFieldSpecs(input.collect_fields));
    const normalizedProfileUpdate = normalizeProfileUpdateConfig(input.profile_update);
    const profileUpdateJson = normalizedProfileUpdate ? JSON.stringify(normalizedProfileUpdate) : "";
    const res = this.db
      .query(
        `INSERT INTO saved_tasks (name, task, loop_mode, target_rounds, round_delay_sec, rotate_ip_every, max_steps, max_duration_sec, use_scrcpy, use_ui_tree, persona_id, library_id, comment_mode, promo_intent, collect_template_id, collect_fields_json, profile_update_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        input.persona_id ?? null,
        input.library_id ?? null,
        input.comment_mode ?? null,
        input.promo_intent ?? "",
        input.collect_template_id ?? null,
        collectFieldsJson,
        profileUpdateJson,
        now,
        now,
      );
    const row = this.db
      .query("SELECT * FROM saved_tasks WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
    return hydrateSavedTask(row);
  }

  listSavedTasks(limit = 50): SavedTaskRecord[] {
    const rows = this.db
      .query("SELECT * FROM saved_tasks ORDER BY updated_at DESC, id DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(hydrateSavedTask);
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
      persona_id?: number | null;
      library_id?: number | null;
      comment_mode?: CommentMode | null;
      promo_intent?: string;
      collect_template_id?: number | null;
      collect_fields?: Array<CollectFieldSpec | string>;
      profile_update?: ProfileUpdateConfig | null;
    },
  ): SavedTaskRecord | null {
    const collectFieldsJson = JSON.stringify(normalizeCollectFieldSpecs(input.collect_fields));
    const normalizedProfileUpdate = normalizeProfileUpdateConfig(input.profile_update);
    const profileUpdateJson = normalizedProfileUpdate ? JSON.stringify(normalizedProfileUpdate) : "";
    const res = this.db
      .query(
        `UPDATE saved_tasks
         SET name = ?, task = ?, loop_mode = ?, target_rounds = ?, round_delay_sec = ?, rotate_ip_every = ?, max_steps = ?, max_duration_sec = ?, use_scrcpy = ?, use_ui_tree = ?, persona_id = ?, library_id = ?, comment_mode = ?, promo_intent = ?, collect_template_id = ?, collect_fields_json = ?, profile_update_json = ?, updated_at = ?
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
        input.persona_id ?? null,
        input.library_id ?? null,
        input.comment_mode ?? null,
        input.promo_intent ?? "",
        input.collect_template_id ?? null,
        collectFieldsJson,
        profileUpdateJson,
        nowIso(),
        id,
      );
    if (res.changes === 0) return null;
    const row = this.db.query("SELECT * FROM saved_tasks WHERE id = ?").get(id) as Record<string, unknown> | null;
    return row ? hydrateSavedTask(row) : null;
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
    persona_id?: number | null;
    persona_name?: string;
    library_id?: number | null;
    comment_mode?: string;
    promo_intent?: string;
    collect_template_id?: number | null;
    collect_template_name?: string;
    collect_fields?: Array<CollectFieldSpec | string>;
  }): number {
    const collectFieldsJson = JSON.stringify(normalizeCollectFieldSpecs(input.collect_fields));
    const res = this.db
      .query(
        `INSERT INTO task_runs (serial, task, model, base_url, loop_mode, target_rounds, persona_id, persona_name, library_id, comment_mode, promo_intent, collect_template_id, collect_template_name, collect_fields_json, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.serial,
        input.task,
        input.model,
        input.base_url,
        input.loop_mode,
        input.target_rounds,
        input.persona_id ?? null,
        input.persona_name ?? "",
        input.library_id ?? null,
        input.comment_mode ?? "",
        input.promo_intent ?? "",
        input.collect_template_id ?? null,
        input.collect_template_name ?? "",
        collectFieldsJson,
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

  addUsage(
    serial: string,
    d: {
      ws_bytes?: number;
      stream_secs?: number;
      llm_calls?: number;
      ok?: boolean;
      req_bytes?: number;
      resp_bytes?: number;
      prompt_tokens?: number;
      completion_tokens?: number;
    },
  ): void {
    const t = new Date();
    const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    this.db
      .query(
        `INSERT INTO usage_daily (day, serial, ws_bytes, stream_secs, llm_calls, llm_errors, llm_req_bytes, llm_resp_bytes, prompt_tokens, completion_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, serial) DO UPDATE SET
           ws_bytes = ws_bytes + excluded.ws_bytes,
           stream_secs = stream_secs + excluded.stream_secs,
           llm_calls = llm_calls + excluded.llm_calls,
           llm_errors = llm_errors + excluded.llm_errors,
           llm_req_bytes = llm_req_bytes + excluded.llm_req_bytes,
           llm_resp_bytes = llm_resp_bytes + excluded.llm_resp_bytes,
           prompt_tokens = prompt_tokens + excluded.prompt_tokens,
           completion_tokens = completion_tokens + excluded.completion_tokens`,
      )
      .run(
        day,
        serial,
        Math.round(d.ws_bytes ?? 0),
        d.stream_secs ?? 0,
        d.llm_calls ?? 0,
        d.llm_calls && d.ok === false ? 1 : 0,
        Math.round(d.req_bytes ?? 0),
        Math.round(d.resp_bytes ?? 0),
        Math.round(d.prompt_tokens ?? 0),
        Math.round(d.completion_tokens ?? 0),
      );
  }

  getUsageStats(days = 30): { daily: UsageRow[]; by_device: UsageRow[]; total: UsageRow } {
    const n = Math.max(1, Math.min(365, Math.round(days)));
    const since = new Date(Date.now() - (n - 1) * 86400_000);
    const sinceDay = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-${String(since.getDate()).padStart(2, "0")}`;
    const cols = `COALESCE(SUM(ws_bytes),0) AS ws_bytes, COALESCE(SUM(stream_secs),0) AS stream_secs,
      COALESCE(SUM(llm_calls),0) AS llm_calls, COALESCE(SUM(llm_errors),0) AS llm_errors,
      COALESCE(SUM(llm_req_bytes),0) AS llm_req_bytes, COALESCE(SUM(llm_resp_bytes),0) AS llm_resp_bytes,
      COALESCE(SUM(prompt_tokens),0) AS prompt_tokens, COALESCE(SUM(completion_tokens),0) AS completion_tokens`;
    const daily = this.db
      .query(`SELECT day AS key, ${cols} FROM usage_daily WHERE day >= ? GROUP BY day ORDER BY day`)
      .all(sinceDay) as UsageRow[];
    const by_device = this.db
      .query(`SELECT serial AS key, ${cols} FROM usage_daily WHERE day >= ? GROUP BY serial ORDER BY SUM(ws_bytes + llm_req_bytes + llm_resp_bytes) DESC`)
      .all(sinceDay) as UsageRow[];
    const total = this.db.query(`SELECT 'total' AS key, ${cols} FROM usage_daily WHERE day >= ?`).get(sinceDay) as UsageRow;
    return { daily, by_device, total };
  }

  getRunStats(days = 30): RunStats {
    const n = Math.max(1, Math.min(365, Math.round(days)));
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (n - 1));
    const rows = this.db
      .query("SELECT serial, task, status, total_steps, started_at, ended_at FROM task_runs WHERE started_at >= ?")
      .all(start.toISOString()) as Array<{
      serial: string;
      task: string;
      status: string;
      total_steps: number;
      started_at: string;
      ended_at: string | null;
    }>;
    const dayKey = (iso: string) => {
      const t = new Date(iso);
      return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    };
    const blank = (key: string): RunStatRow => ({
      key,
      runs: 0,
      finished: 0,
      interrupted: 0,
      running: 0,
      steps: 0,
      duration_sec: 0,
      timed_runs: 0,
    });
    const add = (m: Map<string, RunStatRow>, key: string, r: (typeof rows)[number]) => {
      const row = m.get(key) ?? blank(key);
      row.runs++;
      if (r.status === "finished") row.finished++;
      else if (r.status === "interrupted") row.interrupted++;
      else row.running++;
      row.steps += r.total_steps || 0;
      if (r.ended_at) {
        const sec = (Date.parse(r.ended_at) - Date.parse(r.started_at)) / 1000;
        if (Number.isFinite(sec) && sec >= 0) {
          row.duration_sec += sec;
          row.timed_runs++;
        }
      }
      m.set(key, row);
    };
    const daily = new Map<string, RunStatRow>();
    const byDevice = new Map<string, RunStatRow>();
    const byTask = new Map<string, RunStatRow>();
    const total = new Map<string, RunStatRow>();
    for (const r of rows) {
      add(daily, dayKey(r.started_at), r);
      add(byDevice, r.serial, r);
      add(byTask, r.task.trim().slice(0, 60), r);
      add(total, "total", r);
    }
    const sortKey = (a: RunStatRow, b: RunStatRow) => (a.key < b.key ? -1 : 1);
    return {
      daily: [...daily.values()].sort(sortKey),
      by_device: [...byDevice.values()].sort((a, b) => b.runs - a.runs),
      top_tasks: [...byTask.values()].sort((a, b) => b.runs - a.runs).slice(0, 8),
      total: total.get("total") ?? blank("total"),
    };
  }

  clearUsageStats(): void {
    this.db.query("DELETE FROM usage_daily").run();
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
    const rows = this.db.query("SELECT * FROM task_runs ORDER BY id DESC LIMIT ?").all(limit) as Array<
      Record<string, unknown>
    >;
    return rows.map(hydrateTaskRun);
  }

  getTaskRun(runId: number): TaskRunRecord | null {
    const row = this.db.query("SELECT * FROM task_runs WHERE id = ?").get(runId) as Record<string, unknown> | null;
    return row ? hydrateTaskRun(row) : null;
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

  setTaskRunRecording(runId: number, videoAvailable: boolean, traceAvailable: boolean): void {
    this.db
      .query("UPDATE task_runs SET recording_available = ?, trace_available = ? WHERE id = ?")
      .run(videoAvailable ? 1 : 0, traceAvailable ? 1 : 0, runId);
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

  /** Inserts a collected post or merges richer fields into an existing row from the same run. */
  upsertCollectedPost(input: {
    run_id: number;
    serial: string;
    payload: CollectedPostPayload;
    previousPayload?: CollectedPostPayload;
    recordId?: number;
  }): { record: CollectedPostRecord; inserted: boolean } {
    const p = input.payload;
    if (input.recordId !== undefined) {
      const byId = this.db
        .query("SELECT * FROM collected_posts WHERE id = ? AND run_id = ?")
        .get(input.recordId, input.run_id) as CollectedPostRecord | null;
      if (byId) {
        return this.mergeIntoExistingCollectedPost(byId, p);
      }
    }
    const findExistingRow = (candidate: CollectedPostPayload): CollectedPostRecord | null => {
      const title = (candidate.title ?? "").trim();
      const author = (candidate.author ?? "").trim();
      const content = (candidate.content ?? "").trim();
      const appPkg = (candidate.app_package ?? "").trim();
      if (title && author) {
        return this.db
          .query(
            `SELECT * FROM collected_posts
             WHERE run_id = ? AND LOWER(TRIM(app_package)) = LOWER(?)
               AND LOWER(TRIM(title)) = LOWER(?) AND LOWER(TRIM(author)) = LOWER(?)
             ORDER BY id DESC LIMIT 1`,
          )
          .get(input.run_id, appPkg, title, author) as CollectedPostRecord | null;
      }
      if (title && content) {
        return this.db
          .query(
            `SELECT * FROM collected_posts
             WHERE run_id = ? AND LOWER(TRIM(app_package)) = LOWER(?)
               AND LOWER(TRIM(title)) = LOWER(?) AND LOWER(TRIM(content)) = LOWER(?)
             ORDER BY id DESC LIMIT 1`,
          )
          .get(input.run_id, appPkg, title, content) as CollectedPostRecord | null;
      }
      if (content) {
        return this.db
          .query(
            `SELECT * FROM collected_posts
             WHERE run_id = ? AND LOWER(TRIM(app_package)) = LOWER(?)
               AND LOWER(TRIM(content)) = LOWER(?)
             ORDER BY id DESC LIMIT 1`,
          )
          .get(input.run_id, appPkg, content) as CollectedPostRecord | null;
      }
      for (const entKey of ["shop", "name", "device_model", "item_name", "song_name"] as const) {
        const entVal = String(candidate[entKey] ?? "").trim();
        if (entVal) {
          const hit = this.db
            .query(
              `SELECT * FROM collected_posts
               WHERE run_id = ? AND LOWER(TRIM(app_package)) = LOWER(?)
                 AND LOWER(TRIM(COALESCE(json_extract(raw_json, '$.${entKey}'), ''))) = LOWER(?)
               ORDER BY id DESC LIMIT 1`,
            )
            .get(input.run_id, appPkg, entVal) as CollectedPostRecord | null;
          if (hit) return hit;
        }
      }
      const byRaw = this.db
        .query(
          `SELECT * FROM collected_posts
           WHERE run_id = ? AND raw_json = ?
           ORDER BY id DESC LIMIT 1`,
        )
        .get(input.run_id, JSON.stringify(candidate)) as CollectedPostRecord | null;
      if (byRaw) return byRaw;
      const firstComment = Array.isArray(candidate.comments) ? String(candidate.comments[0] ?? "").trim() : "";
      if (firstComment) {
        const recentRows = this.db
          .query(
            `SELECT * FROM collected_posts
             WHERE run_id = ? AND LOWER(TRIM(app_package)) = LOWER(?)
             ORDER BY id DESC LIMIT 20`,
          )
          .all(input.run_id, appPkg) as CollectedPostRecord[];
        for (const row of recentRows) {
          try {
            const arr = JSON.parse(row.comments_json || "[]");
            if (Array.isArray(arr) && arr.length > 0 && String(arr[0] ?? "").trim() === firstComment) {
              return row;
            }
          } catch {
            // ignore
          }
        }
      }
      return null;
    };

    let existing = findExistingRow(p);
    if (!existing && input.previousPayload) {
      existing = findExistingRow(input.previousPayload);
    }
    if (!existing) {
      return { record: this.saveCollectedPost(input), inserted: true };
    }
    return this.mergeIntoExistingCollectedPost(existing, p);
  }

  private mergeIntoExistingCollectedPost(
    existing: CollectedPostRecord,
    p: CollectedPostPayload,
  ): { record: CollectedPostRecord; inserted: boolean } {

    const pickText = (oldVal: string, newVal: string | undefined, preferLonger = false, allowOverwrite = false): string => {
      const nv = (newVal ?? "").trim();
      if (!nv) return oldVal;
      if (!oldVal) return nv;
      if (allowOverwrite) return nv;
      if (preferLonger && nv.length > oldVal.length + 5) return nv;
      return oldVal;
    };
    const mergeJsonArr = (oldJson: string, incoming: string[] | undefined): string => {
      let oldArr: string[] = [];
      try {
        const parsed = JSON.parse(oldJson || "[]");
        if (Array.isArray(parsed)) oldArr = parsed.map(String);
      } catch {
        // ignore malformed json
      }
      const merged = Array.from(new Set([...oldArr, ...(incoming ?? [])]));
      return JSON.stringify(merged);
    };

    const nextTitle = pickText(existing.title, p.title, true);
    const nextAuthor = pickText(existing.author, p.author);
    const nextKeyword = pickText(existing.keyword, p.keyword);
    const nextNoteType = pickText(existing.note_type, p.note_type, false, true);
    const nextContent = pickText(existing.content, p.content, true);
    const nextTagsJson = mergeJsonArr(existing.tags_json, p.tags);
    const nextLikes = pickText(existing.likes, p.likes, false, true);
    const nextCollects = pickText(existing.collects, p.collects, false, true);
    const nextCommentsCount = pickText(existing.comments_count, p.comments_count, false, true);
    const nextPublishInfo = pickText(existing.publish_info, p.publish_info, false, true);
    const nextCommentsJson = mergeJsonArr(existing.comments_json, p.comments);

    let mergedRaw: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(existing.raw_json || "{}") as Record<string, unknown>;
      if (parsed && typeof parsed === "object") mergedRaw = { ...parsed };
    } catch {
      // ignore malformed json
    }
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined || v === null) continue;
      const oldRaw = mergedRaw[k];
      if (Array.isArray(v)) {
        const oldArr = Array.isArray(oldRaw) ? oldRaw.map(String) : [];
        mergedRaw[k] = Array.from(new Set([...oldArr, ...v.map(String)]));
      } else if (!(k in mergedRaw) || !oldRaw) {
        mergedRaw[k] = v;
      } else if (
        typeof v === "string" &&
        typeof oldRaw === "string" &&
        (v.trim().length >= oldRaw.trim().length || /analysis|summary|comment|reply/i.test(k))
      ) {
        mergedRaw[k] = v;
      }
    }
    if (nextTitle) mergedRaw.title = nextTitle;
    if (nextAuthor) mergedRaw.author = nextAuthor;
    if (nextKeyword) mergedRaw.keyword = nextKeyword;
    if (nextNoteType) mergedRaw.note_type = nextNoteType;
    if (nextContent) mergedRaw.content = nextContent;
    if (nextLikes) mergedRaw.likes = nextLikes;
    if (nextCollects) mergedRaw.collects = nextCollects;
    if (nextCommentsCount) mergedRaw.comments_count = nextCommentsCount;
    if (nextPublishInfo) mergedRaw.publish_info = nextPublishInfo;
    mergedRaw.tags = JSON.parse(nextTagsJson);
    mergedRaw.comments = JSON.parse(nextCommentsJson);

    this.db
      .query(
        `UPDATE collected_posts
         SET title = ?, author = ?, keyword = ?, note_type = ?, content = ?, tags_json = ?, likes = ?, collects = ?,
             comments_count = ?, publish_info = ?, comments_json = ?, raw_json = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextAuthor,
        nextKeyword,
        nextNoteType,
        nextContent,
        nextTagsJson,
        nextLikes,
        nextCollects,
        nextCommentsCount,
        nextPublishInfo,
        nextCommentsJson,
        JSON.stringify(mergedRaw),
        existing.id,
      );

    const updated = this.db
      .query("SELECT * FROM collected_posts WHERE id = ?")
      .get(existing.id) as CollectedPostRecord;
    return { record: updated, inserted: false };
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

  // --- Personas & Comment Libraries ---

  listPersonas(): PersonaRecord[] {
    return this.db
      .query("SELECT * FROM personas ORDER BY is_builtin DESC, updated_at DESC, id DESC")
      .all() as PersonaRecord[];
  }

  getPersona(id: number): PersonaRecord | null {
    return (this.db.query("SELECT * FROM personas WHERE id = ?").get(id) as PersonaRecord | null) ?? null;
  }

  createPersona(input: {
    name: string;
    role_tag?: string;
    description?: string;
    tone_style?: string;
    comment_rules?: string;
    default_intent?: string;
    default_comment_mode?: CommentMode;
    default_library_id?: number | null;
    is_builtin?: boolean;
  }): PersonaRecord {
    const now = nowIso();
    const res = this.db
      .query(
        `INSERT INTO personas (name, role_tag, description, tone_style, comment_rules, default_intent, default_comment_mode, default_library_id, is_builtin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.name.trim(),
        (input.role_tag ?? "").trim(),
        (input.description ?? "").trim(),
        (input.tone_style ?? "").trim(),
        (input.comment_rules ?? "").trim(),
        (input.default_intent ?? "").trim(),
        normalizeCommentMode(input.default_comment_mode, "hybrid"),
        input.default_library_id ?? null,
        input.is_builtin ? 1 : 0,
        now,
        now,
      );
    return this.getPersona(Number(res.lastInsertRowid))!;
  }

  updatePersona(
    id: number,
    input: {
      name: string;
      role_tag?: string;
      description?: string;
      tone_style?: string;
      comment_rules?: string;
      default_intent?: string;
      default_comment_mode?: CommentMode;
      default_library_id?: number | null;
    },
  ): PersonaRecord | null {
    const existing = this.getPersona(id);
    if (!existing) return null;
    const nextDefaultLib =
      input.default_library_id !== undefined ? input.default_library_id : existing.default_library_id;
    const res = this.db
      .query(
        `UPDATE personas
         SET name = ?, role_tag = ?, description = ?, tone_style = ?, comment_rules = ?, default_intent = ?, default_comment_mode = ?, default_library_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name.trim(),
        (input.role_tag ?? "").trim(),
        (input.description ?? "").trim(),
        (input.tone_style ?? "").trim(),
        (input.comment_rules ?? "").trim(),
        (input.default_intent ?? "").trim(),
        normalizeCommentMode(input.default_comment_mode, "hybrid"),
        nextDefaultLib ?? null,
        nowIso(),
        id,
      );
    if (res.changes === 0) return null;
    return this.getPersona(id);
  }

  deletePersona(id: number): boolean {
    this.db.query("UPDATE saved_tasks SET persona_id = NULL WHERE persona_id = ?").run(id);
    this.db.query("UPDATE comment_libraries SET persona_id = NULL WHERE persona_id = ?").run(id);
    const res = this.db.query("DELETE FROM personas WHERE id = ?").run(id);
    return res.changes > 0;
  }

  listCommentLibraries(): CommentLibraryRecord[] {
    return this.db
      .query(
        `SELECT l.*,
                COUNT(i.id) AS item_count,
                COALESCE(SUM(CASE WHEN i.enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled_count
         FROM comment_libraries l
         LEFT JOIN comment_items i ON i.library_id = l.id
         GROUP BY l.id
         ORDER BY l.updated_at DESC, l.id DESC`,
      )
      .all() as CommentLibraryRecord[];
  }

  getCommentLibrary(id: number): CommentLibraryRecord | null {
    return (
      (this.db
        .query(
          `SELECT l.*,
                  COUNT(i.id) AS item_count,
                  COALESCE(SUM(CASE WHEN i.enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled_count
           FROM comment_libraries l
           LEFT JOIN comment_items i ON i.library_id = l.id
           WHERE l.id = ?
           GROUP BY l.id`,
        )
        .get(id) as CommentLibraryRecord | null) ?? null
    );
  }

  createCommentLibrary(input: {
    name: string;
    description?: string;
    persona_id?: number | null;
  }): CommentLibraryRecord {
    const now = nowIso();
    const res = this.db
      .query(
        `INSERT INTO comment_libraries (name, description, persona_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.name.trim(), (input.description ?? "").trim(), input.persona_id ?? null, now, now);
    const createdId = Number(res.lastInsertRowid);
    if (input.persona_id) {
      const p = this.getPersona(input.persona_id);
      if (p && p.default_library_id === null) {
        this.db.query("UPDATE personas SET default_library_id = ? WHERE id = ?").run(createdId, p.id);
      }
    }
    return this.getCommentLibrary(createdId)!;
  }

  updateCommentLibrary(
    id: number,
    input: {
      name: string;
      description?: string;
      persona_id?: number | null;
    },
  ): CommentLibraryRecord | null {
    const res = this.db
      .query(
        `UPDATE comment_libraries
         SET name = ?, description = ?, persona_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(input.name.trim(), (input.description ?? "").trim(), input.persona_id ?? null, nowIso(), id);
    if (res.changes === 0) return null;
    return this.getCommentLibrary(id);
  }

  deleteCommentLibrary(id: number): boolean {
    this.db.query("UPDATE personas SET default_library_id = NULL WHERE default_library_id = ?").run(id);
    this.db.query("UPDATE saved_tasks SET library_id = NULL WHERE library_id = ?").run(id);
    const res = this.db.query("DELETE FROM comment_libraries WHERE id = ?").run(id);
    return res.changes > 0;
  }

  listCommentItems(libraryId: number, enabledOnly = false): CommentItemRecord[] {
    if (enabledOnly) {
      return this.db
        .query("SELECT * FROM comment_items WHERE library_id = ? AND enabled = 1 ORDER BY use_count ASC, weight DESC, id ASC")
        .all(libraryId) as CommentItemRecord[];
    }
    return this.db
      .query("SELECT * FROM comment_items WHERE library_id = ? ORDER BY enabled DESC, weight DESC, id DESC")
      .all(libraryId) as CommentItemRecord[];
  }

  getCommentItem(id: number): CommentItemRecord | null {
    return (this.db.query("SELECT * FROM comment_items WHERE id = ?").get(id) as CommentItemRecord | null) ?? null;
  }

  createCommentItem(input: {
    library_id: number;
    content: string;
    scene_tag?: string;
    weight?: number;
    enabled?: boolean;
  }): CommentItemRecord {
    const now = nowIso();
    const weight = Math.min(10, Math.max(1, Math.round(input.weight ?? 1)));
    const enabled = input.enabled === false ? 0 : 1;
    const res = this.db
      .query(
        `INSERT INTO comment_items (library_id, content, scene_tag, weight, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.library_id, input.content.trim(), (input.scene_tag ?? "").trim(), weight, enabled, now);
    this.db.query("UPDATE comment_libraries SET updated_at = ? WHERE id = ?").run(now, input.library_id);
    return this.getCommentItem(Number(res.lastInsertRowid))!;
  }

  createCommentItemsBulk(
    libraryId: number,
    items: Array<{ content: string; scene_tag?: string; weight?: number; enabled?: boolean }>,
  ): CommentItemRecord[] {
    const now = nowIso();
    const insertStmt = this.db.query(
      `INSERT INTO comment_items (library_id, content, scene_tag, weight, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const created: CommentItemRecord[] = [];
    const tx = this.db.transaction(() => {
      for (const item of items) {
        const content = item.content.trim();
        if (!content) continue;
        const weight = Math.min(10, Math.max(1, Math.round(item.weight ?? 1)));
        const enabled = item.enabled === false ? 0 : 1;
        const res = insertStmt.run(libraryId, content, (item.scene_tag ?? "").trim(), weight, enabled, now);
        const row = this.getCommentItem(Number(res.lastInsertRowid));
        if (row) created.push(row);
      }
      if (created.length > 0) {
        this.db.query("UPDATE comment_libraries SET updated_at = ? WHERE id = ?").run(now, libraryId);
      }
    });
    tx();
    return created;
  }

  updateCommentItem(
    id: number,
    input: {
      content?: string;
      scene_tag?: string;
      weight?: number;
      enabled?: boolean;
    },
  ): CommentItemRecord | null {
    const existing = this.getCommentItem(id);
    if (!existing) return null;
    const content = input.content !== undefined ? input.content.trim() : existing.content;
    if (!content) return null;
    const sceneTag = input.scene_tag !== undefined ? input.scene_tag.trim() : existing.scene_tag;
    const weight =
      input.weight !== undefined ? Math.min(10, Math.max(1, Math.round(input.weight))) : existing.weight;
    const enabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled;
    this.db
      .query("UPDATE comment_items SET content = ?, scene_tag = ?, weight = ?, enabled = ? WHERE id = ?")
      .run(content, sceneTag, weight, enabled, id);
    this.db.query("UPDATE comment_libraries SET updated_at = ? WHERE id = ?").run(nowIso(), existing.library_id);
    return this.getCommentItem(id);
  }

  deleteCommentItem(id: number): boolean {
    const existing = this.getCommentItem(id);
    if (!existing) return false;
    const res = this.db.query("DELETE FROM comment_items WHERE id = ?").run(id);
    if (res.changes > 0) {
      this.db.query("UPDATE comment_libraries SET updated_at = ? WHERE id = ?").run(nowIso(), existing.library_id);
      return true;
    }
    return false;
  }

  markCommentItemUsed(id: number): void {
    this.db
      .query("UPDATE comment_items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?")
      .run(nowIso(), id);
  }

  resetLibraryUsage(libraryId: number): void {
    this.db.query("UPDATE comment_items SET use_count = 0, last_used_at = NULL WHERE library_id = ?").run(libraryId);
  }

  // --- Collection Field Templates ---

  listCollectionTemplates(): CollectionTemplateRecord[] {
    const rows = this.db
      .query("SELECT * FROM collection_templates ORDER BY is_builtin DESC, updated_at DESC, id DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(hydrateCollectionTemplate);
  }

  getCollectionTemplate(id: number): CollectionTemplateRecord | null {
    const row = this.db
      .query("SELECT * FROM collection_templates WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? hydrateCollectionTemplate(row) : null;
  }

  createCollectionTemplate(input: {
    name: string;
    description?: string;
    fields: Array<CollectFieldSpec | string>;
    is_builtin?: boolean;
  }): CollectionTemplateRecord {
    const now = nowIso();
    const fieldsJson = JSON.stringify(normalizeCollectFieldSpecs(input.fields));
    const res = this.db
      .query(
        `INSERT INTO collection_templates (name, description, fields_json, is_builtin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.name.trim(),
        (input.description ?? "").trim(),
        fieldsJson,
        input.is_builtin ? 1 : 0,
        now,
        now,
      );
    return this.getCollectionTemplate(Number(res.lastInsertRowid))!;
  }

  updateCollectionTemplate(
    id: number,
    input: {
      name: string;
      description?: string;
      fields: Array<CollectFieldSpec | string>;
    },
  ): CollectionTemplateRecord | null {
    const fieldsJson = JSON.stringify(normalizeCollectFieldSpecs(input.fields));
    const res = this.db
      .query(
        `UPDATE collection_templates
         SET name = ?, description = ?, fields_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(input.name.trim(), (input.description ?? "").trim(), fieldsJson, nowIso(), id);
    if (res.changes === 0) return null;
    return this.getCollectionTemplate(id);
  }

  deleteCollectionTemplate(id: number): boolean {
    this.db.query("UPDATE saved_tasks SET collect_template_id = NULL WHERE collect_template_id = ?").run(id);
    const res = this.db.query("DELETE FROM collection_templates WHERE id = ?").run(id);
    return res.changes > 0;
  }

  seedDefaultCollectionTemplates(loaded?: LoadedSeedResult): { added: number } {
    const effectiveLoaded = loaded ?? loadSeedConfig(this.seedPathOption, this.dbPath);
    const templateSeeds = effectiveLoaded.config?.collection_templates?.length
      ? effectiveLoaded.config.collection_templates
      : DEFAULT_COLLECTION_TEMPLATE_SEEDS;

    const existing = this.listCollectionTemplates();
    const names = new Set(existing.map((t) => t.name));
    let added = 0;
    for (const seed of templateSeeds) {
      if (names.has(seed.name)) continue;
      this.createCollectionTemplate({ ...seed, is_builtin: !effectiveLoaded.source });
      names.add(seed.name);
      added++;
    }
    return { added };
  }

  seedDefaultSavedTasks(loaded?: LoadedSeedResult): { added: number } {
    const effectiveLoaded = loaded ?? loadSeedConfig(this.seedPathOption, this.dbPath);
    const taskSeeds = effectiveLoaded.config?.saved_tasks?.length
      ? effectiveLoaded.config.saved_tasks
      : DEFAULT_SAVED_TASK_SEEDS;

    const existingNames = new Set(this.listSavedTasks(500).map((t) => t.name));
    const personaIdByName = new Map(this.listPersonas().map((p) => [p.name, p.id]));
    const libraryIdByName = new Map(this.listCommentLibraries().map((l) => [l.name, l.id]));
    const collectTplByName = new Map(this.listCollectionTemplates().map((c) => [c.name, c]));

    let added = 0;
    for (const seed of taskSeeds) {
      if (existingNames.has(seed.name)) continue;
      const personaId = seed.persona_name ? (personaIdByName.get(seed.persona_name) ?? null) : null;
      const libraryId = seed.library_name ? (libraryIdByName.get(seed.library_name) ?? null) : null;
      const collectTpl = seed.collect_template_name ? (collectTplByName.get(seed.collect_template_name) ?? null) : null;
      const collectFields =
        seed.collect_fields && seed.collect_fields.length > 0
          ? seed.collect_fields
          : collectTpl
            ? collectTpl.fields
            : [];

      this.saveTaskTemplate({
        name: seed.name,
        task: seed.task,
        loop_mode: seed.loop_mode ?? "once",
        target_rounds: seed.target_rounds ?? 1,
        round_delay_sec: seed.round_delay_sec ?? 2,
        rotate_ip_every: seed.rotate_ip_every ?? 0,
        max_steps: seed.max_steps ?? null,
        max_duration_sec: seed.max_duration_sec ?? null,
        use_scrcpy: seed.use_scrcpy ?? null,
        use_ui_tree: seed.use_ui_tree ?? null,
        persona_id: personaId,
        library_id: libraryId,
        comment_mode: seed.comment_mode ?? null,
        promo_intent: seed.promo_intent ?? "",
        collect_template_id: collectTpl ? collectTpl.id : null,
        collect_fields: collectFields,
        profile_update: seed.profile_update ?? null,
      });
      existingNames.add(seed.name);
      added++;
    }
    return { added };
  }

  // --- Profile Avatars & Nicknames Pool ---

  listProfileAvatars(groupName?: string): ProfileAvatarRecord[] {
    const cleanGroup = groupName?.trim();
    if (cleanGroup) {
      return this.db
        .query("SELECT * FROM profile_avatars WHERE group_name = ? ORDER BY id DESC")
        .all(cleanGroup) as ProfileAvatarRecord[];
    }
    return this.db.query("SELECT * FROM profile_avatars ORDER BY id DESC").all() as ProfileAvatarRecord[];
  }

  getProfileAvatar(id: number): ProfileAvatarRecord | null {
    return (this.db.query("SELECT * FROM profile_avatars WHERE id = ?").get(id) as ProfileAvatarRecord | null) ?? null;
  }

  createProfileAvatar(input: {
    filename: string;
    source?: string;
    group_name?: string;
    label?: string;
    enabled?: boolean;
  }): ProfileAvatarRecord {
    const now = nowIso();
    const res = this.db
      .query(
        `INSERT INTO profile_avatars (filename, source, group_name, label, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.filename.trim(),
        (input.source ?? "upload").trim(),
        (input.group_name ?? "").trim(),
        (input.label ?? "").trim(),
        input.enabled === false ? 0 : 1,
        now,
      );
    return this.getProfileAvatar(Number(res.lastInsertRowid))!;
  }

  deleteProfileAvatar(id: number): boolean {
    const existing = this.getProfileAvatar(id);
    if (!existing) return false;
    const res = this.db.query("DELETE FROM profile_avatars WHERE id = ?").run(id);
    if (res.changes > 0) {
      deleteAvatarFile(existing.filename);
      return true;
    }
    return false;
  }

  pickNextProfileAvatar(groupName?: string): ProfileAvatarRecord | null {
    const cleanGroup = groupName?.trim();
    if (cleanGroup) {
      const grouped = this.db
        .query(
          "SELECT * FROM profile_avatars WHERE enabled = 1 AND group_name = ? ORDER BY use_count ASC, RANDOM() LIMIT 1",
        )
        .get(cleanGroup) as ProfileAvatarRecord | null;
      if (grouped) return grouped;
    }
    return (
      (this.db
        .query("SELECT * FROM profile_avatars WHERE enabled = 1 ORDER BY use_count ASC, RANDOM() LIMIT 1")
        .get() as ProfileAvatarRecord | null) ?? null
    );
  }

  markProfileAvatarUsed(id: number, serial = ""): void {
    this.db
      .query("UPDATE profile_avatars SET use_count = use_count + 1, last_used_at = ?, last_used_serial = ? WHERE id = ?")
      .run(nowIso(), serial.trim(), id);
  }

  resetProfileAvatarUsage(): void {
    this.db.query("UPDATE profile_avatars SET use_count = 0, last_used_at = NULL, last_used_serial = ''").run();
  }

  clearProfileAvatars(usedOnly = false): number {
    const rows = (
      usedOnly
        ? this.db.query("SELECT id, filename FROM profile_avatars WHERE use_count > 0").all()
        : this.db.query("SELECT id, filename FROM profile_avatars").all()
    ) as Array<{ id: number; filename: string }>;
    for (const row of rows) {
      deleteAvatarFile(row.filename);
    }
    const res = usedOnly
      ? this.db.query("DELETE FROM profile_avatars WHERE use_count > 0").run()
      : this.db.query("DELETE FROM profile_avatars").run();
    return res.changes;
  }

  clearGeneratedProfileAvatars(excludeIds: number[] = []): number {
    const cleanIds = excludeIds.filter((id) => Number.isInteger(id) && id > 0);
    const placeholders = cleanIds.map(() => "?").join(", ");
    const whereClause =
      cleanIds.length > 0 ? `source != 'upload' AND id NOT IN (${placeholders})` : "source != 'upload'";
    const rows = this.db
      .query(`SELECT id, filename FROM profile_avatars WHERE ${whereClause}`)
      .all(...cleanIds) as Array<{ id: number; filename: string }>;
    for (const row of rows) {
      deleteAvatarFile(row.filename);
    }
    const res = this.db.query(`DELETE FROM profile_avatars WHERE ${whereClause}`).run(...cleanIds);
    return res.changes;
  }

  listProfileNicknames(style?: string): ProfileNicknameRecord[] {
    const cleanStyle = style?.trim();
    if (cleanStyle && cleanStyle !== "all" && cleanStyle !== "mixed") {
      return this.db
        .query("SELECT * FROM profile_nicknames WHERE style = ? ORDER BY use_count ASC, id DESC")
        .all(cleanStyle) as ProfileNicknameRecord[];
    }
    return this.db
      .query("SELECT * FROM profile_nicknames ORDER BY use_count ASC, id DESC")
      .all() as ProfileNicknameRecord[];
  }

  getProfileNickname(id: number): ProfileNicknameRecord | null {
    return (this.db.query("SELECT * FROM profile_nicknames WHERE id = ?").get(id) as ProfileNicknameRecord | null) ?? null;
  }

  createProfileNicknamesBulk(
    items: Array<{ nickname: string; style?: NicknameStyleId | string; source?: string; enabled?: boolean }>,
  ): { added: number; items: ProfileNicknameRecord[] } {
    const now = nowIso();
    const insertStmt = this.db.query(
      `INSERT OR IGNORE INTO profile_nicknames (nickname, style, source, enabled, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const created: ProfileNicknameRecord[] = [];
    const tx = this.db.transaction(() => {
      for (const item of items) {
        const nickname = item.nickname.trim();
        if (!nickname) continue;
        const style = normalizeNicknameStyle(item.style, "mixed");
        const source = (item.source ?? "manual").trim();
        const enabled = item.enabled === false ? 0 : 1;
        const res = insertStmt.run(nickname, style, source, enabled, now);
        if (res.changes > 0) {
          const row = this.getProfileNickname(Number(res.lastInsertRowid));
          if (row) created.push(row);
        }
      }
    });
    tx();
    return { added: created.length, items: created };
  }

  deleteProfileNickname(id: number): boolean {
    const res = this.db.query("DELETE FROM profile_nicknames WHERE id = ?").run(id);
    return res.changes > 0;
  }

  pickNextProfileNickname(style?: NicknameStyleId | string): ProfileNicknameRecord | null {
    const cleanStyle = style?.trim();
    if (cleanStyle && cleanStyle !== "mixed" && cleanStyle !== "all") {
      const styled = this.db
        .query(
          "SELECT * FROM profile_nicknames WHERE enabled = 1 AND style = ? ORDER BY use_count ASC, RANDOM() LIMIT 1",
        )
        .get(cleanStyle) as ProfileNicknameRecord | null;
      if (styled) return styled;
    }
    return (
      (this.db
        .query("SELECT * FROM profile_nicknames WHERE enabled = 1 ORDER BY use_count ASC, RANDOM() LIMIT 1")
        .get() as ProfileNicknameRecord | null) ?? null
    );
  }

  markProfileNicknameUsed(id: number, serial = ""): void {
    this.db
      .query("UPDATE profile_nicknames SET use_count = use_count + 1, last_used_at = ?, last_used_serial = ? WHERE id = ?")
      .run(nowIso(), serial.trim(), id);
  }

  resetProfileNicknameUsage(): void {
    this.db.query("UPDATE profile_nicknames SET use_count = 0, last_used_at = NULL, last_used_serial = ''").run();
  }

  clearProfileNicknames(opts: { style?: string; usedOnly?: boolean } = {}): number {
    const conditions: string[] = [];
    const params: Array<string> = [];
    const cleanStyle = opts.style?.trim();
    if (cleanStyle && cleanStyle !== "all" && cleanStyle !== "mixed") {
      conditions.push("style = ?");
      params.push(cleanStyle);
    }
    if (opts.usedOnly) {
      conditions.push("use_count > 0");
    }
    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const res = this.db.query(`DELETE FROM profile_nicknames${whereClause}`).run(...params);
    return res.changes;
  }

  replaceGeneratedProfileNicknames(
    items: Array<{ nickname: string; style?: NicknameStyleId | string; source?: string; enabled?: boolean }>,
  ): { added: number; items: ProfileNicknameRecord[] } {
    const tx = this.db.transaction(() => {
      this.db.query("DELETE FROM profile_nicknames WHERE source != 'manual'").run();
      return this.createProfileNicknamesBulk(items);
    });
    return tx();
  }

  applySeedConfig(seedPath?: string | null): {
    source: string;
    added_personas: number;
    added_libraries: number;
    added_collect_templates: number;
    added_saved_tasks: number;
  } {
    const effectivePath = seedPath !== undefined ? seedPath : this.seedPathOption;
    const loaded = loadSeedConfig(effectivePath, this.dbPath);
    const personaRes = this.seedDefaultPersonas(loaded);
    const collectRes = this.seedDefaultCollectionTemplates(loaded);
    const taskRes = this.seedDefaultSavedTasks(loaded);
    return {
      source: loaded.source ?? "builtin defaults",
      added_personas: personaRes.added_personas,
      added_libraries: personaRes.added_libraries,
      added_collect_templates: collectRes.added,
      added_saved_tasks: taskRes.added,
    };
  }

  getUiPreferences(): Record<string, unknown> | null {
    const row = this.db
      .query("SELECT value FROM app_meta WHERE key = 'ui_preferences_v1'")
      .get() as { value: string } | null;
    if (!row?.value) return null;
    try {
      const parsed = JSON.parse(row.value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  }

  saveUiPreferences(prefs: Record<string, unknown>): Record<string, unknown> {
    const normalized = prefs && typeof prefs === "object" && !Array.isArray(prefs) ? prefs : {};
    this.db
      .query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('ui_preferences_v1', ?)")
      .run(JSON.stringify(normalized));
    return normalized;
  }

  addAgentMemory(input: {
    serial: string;
    account_id?: string;
    app_package: string;
    entity_key: string;
    title: string;
    author?: string;
    action_kind?: MemoryActionKind;
    content?: string;
  }): AgentMemoryRecord | null {
    const serial = input.serial.trim();
    const accountId = normalizeAccountId(input.account_id);
    const entityKey = input.entity_key.trim();
    if (!serial || !entityKey) return null;
    const now = new Date().toISOString();
    const actionKind: MemoryActionKind = input.action_kind ?? "commented";
    const appPackage = (input.app_package || "").trim();
    const title = (input.title || "").trim().slice(0, 120);
    const author = (input.author || "").trim().slice(0, 60);
    const content = (input.content || "").trim().slice(0, 300);

    this.db
      .query(
        `INSERT INTO agent_memories (serial, account_id, app_package, entity_key, title, author, action_kind, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(serial, account_id, entity_key, action_kind)
         DO UPDATE SET title = excluded.title, author = excluded.author, content = excluded.content, created_at = excluded.created_at`,
      )
      .run(serial, accountId, appPackage, entityKey, title, author, actionKind, content, now);

    return this.db
      .query("SELECT * FROM agent_memories WHERE serial = ? AND account_id = ? AND entity_key = ? AND action_kind = ?")
      .get(serial, accountId, entityKey, actionKind) as AgentMemoryRecord | null;
  }

  listAgentMemories(opts?: {
    serial?: string;
    accountId?: string;
    appPackage?: string;
    actionKind?: MemoryActionKind;
    sinceDays?: number;
    limit?: number;
  }): AgentMemoryRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.serial?.trim()) {
      clauses.push("serial = ?");
      params.push(opts.serial.trim());
    }
    if (opts?.accountId !== undefined) {
      clauses.push("account_id = ?");
      params.push(normalizeAccountId(opts.accountId));
    }
    if (opts?.appPackage?.trim()) {
      clauses.push("app_package = ?");
      params.push(opts.appPackage.trim());
    }
    if (opts?.actionKind) {
      clauses.push("action_kind = ?");
      params.push(opts.actionKind);
    }
    if (opts?.sinceDays && opts.sinceDays > 0) {
      const cutoff = new Date(Date.now() - opts.sinceDays * 86_400_000).toISOString();
      clauses.push("created_at >= ?");
      params.push(cutoff);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 80));
    const rows = this.db
      .query(`SELECT * FROM agent_memories ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...params, limit) as AgentMemoryRecord[];
    return rows.reverse();
  }

  clearAgentMemories(opts?: { serial?: string; accountId?: string; id?: number }): number {
    if (typeof opts?.id === "number") {
      const res = this.db.query("DELETE FROM agent_memories WHERE id = ?").run(opts.id);
      return Number(res.changes ?? 0);
    }
    const clauses: string[] = [];
    const params: string[] = [];
    if (opts?.serial?.trim()) {
      clauses.push("serial = ?");
      params.push(opts.serial.trim());
    }
    if (opts?.accountId !== undefined) {
      clauses.push("account_id = ?");
      params.push(normalizeAccountId(opts.accountId));
    }
    if (clauses.length > 0) {
      const res = this.db.query(`DELETE FROM agent_memories WHERE ${clauses.join(" AND ")}`).run(...params);
      return Number(res.changes ?? 0);
    }
    const res = this.db.query("DELETE FROM agent_memories").run();
    return Number(res.changes ?? 0);
  }

  bindUnassignedAgentMemories(opts: { accountId: string; serial?: string }): number {
    const targetAccountId = normalizeAccountId(opts.accountId);
    if (!targetAccountId) return 0;
    const serial = opts.serial?.trim();

    return this.db.transaction(() => {
      if (serial) {
        this.db
          .query(
            `DELETE FROM agent_memories
             WHERE account_id = '' AND serial = ?
               AND EXISTS (
                 SELECT 1 FROM agent_memories m2
                 WHERE m2.serial = agent_memories.serial
                   AND m2.account_id = ?
                   AND m2.entity_key = agent_memories.entity_key
                   AND m2.action_kind = agent_memories.action_kind
               )`,
          )
          .run(serial, targetAccountId);
        const res = this.db
          .query("UPDATE agent_memories SET account_id = ? WHERE account_id = '' AND serial = ?")
          .run(targetAccountId, serial);
        return Number(res.changes ?? 0);
      }

      this.db
        .query(
          `DELETE FROM agent_memories
           WHERE account_id = ''
             AND EXISTS (
               SELECT 1 FROM agent_memories m2
               WHERE m2.serial = agent_memories.serial
                 AND m2.account_id = ?
                 AND m2.entity_key = agent_memories.entity_key
                 AND m2.action_kind = agent_memories.action_kind
             )`,
        )
        .run(targetAccountId);
      const res = this.db
        .query("UPDATE agent_memories SET account_id = ? WHERE account_id = ''")
        .run(targetAccountId);
      return Number(res.changes ?? 0);
    })();
  }
}
