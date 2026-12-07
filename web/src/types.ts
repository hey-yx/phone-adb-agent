export type TabId = "console" | "devices" | "templates" | "history" | "settings";
export type LoopMode = "once" | "count" | "infinite";
export type CommentMode = "ai_only" | "library_only" | "hybrid";
export type TraceFilter = "all" | "step" | "alert";
export type HistorySubTab = "stats" | "collected" | "runs" | "devices" | "memories" | "telemetry";

export interface AgentMemoryRecord {
  id: number;
  serial: string;
  account_id: string;
  app_package: string;
  entity_key: string;
  title: string;
  author: string;
  action_kind: string;
  content: string;
  created_at: string;
}
export type TemplatesSubTab = "tasks" | "collect" | "personas" | "profile";
export type HistoryRunFilter = "all" | "finished" | "interrupted";
export type ReasoningEffortLevel = "" | "none" | "low" | "medium" | "high";

export type AvatarProviderId =
  | "dicebear_lorelei"
  | "picsum"
  | "robohash_cats"
  | "custom_api";

export type NicknameStyleId =
  | "mixed"
  | "xhs_daily"
  | "xhs_sweet"
  | "xhs_blogger"
  | "xhs_en_cn"
  | "douyin_funny"
  | "douyin_real"
  | "douyin_city";

export interface ProfileUpdateConfig {
  enabled: boolean;
  update_avatar: boolean;
  update_nickname: boolean;
  avatar_mode: "pool" | "api";
  avatar_provider: AvatarProviderId;
  avatar_custom_url?: string;
  avatar_custom_json_path?: string;
  avatar_group?: string;
  nickname_mode: "pool" | "generate" | "custom_api";
  nickname_style: NicknameStyleId;
  nickname_custom_url?: string;
  nickname_custom_json_path?: string;
  cleanup_avatar?: boolean;
}

export interface AvatarProviderMeta {
  id: AvatarProviderId;
  label: string;
  description: string;
  requires_network?: boolean;
  is_umami_style?: boolean;
}

export interface ProxyNetworkStatus {
  detected: boolean;
  proxy_url: string;
  source: "env" | "macos_system" | "none";
}

export interface NicknameStyleMeta {
  id: NicknameStyleId;
  label: string;
  platform: string;
  description: string;
  examples: string[];
}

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

export interface CollectFieldSpec {
  key: string;
  label: string;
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
export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface AndroidUserInfo {
  id: number;
  name: string;
  running: boolean;
  isMultiApp: boolean;
  apps?: string[];
}

export interface CollectedPostPayload {
  title?: string;
  author?: string;
  content?: string;
  tags?: string[];
  likes?: string;
  collects?: string;
  comments_count?: string;
  publish_info?: string;
  keyword?: string;
  note_type?: string;
  comments?: string[];
  app_package?: string;
  [key: string]: unknown;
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

export interface DiscoveredModelOption {
  id: string;
  label: string;
  vision_confidence: "verified" | "inferred" | "unknown";
  reasoning?: boolean;
  free?: boolean;
  price_label?: string;
  owned_by?: string;
}

export interface ProviderPreset {
  id: string;
  label: string;
  base_url: string;
  default_model: string;
  notes: string;
  source?: "local_service" | "env" | "builtin";
  requires_api_key?: boolean;
  detected_kind?: string;
  models?: DiscoveredModelOption[];
}

export interface DeviceInfo {
  serial: string;
  state: string;
  model: string;
  product: string;
  transport_id: string;
  alternate_serials?: string[];
}

export interface MdnsServiceInfo {
  name: string;
  service: string;
  address: string;
  kind: "connect" | "pairing" | "other";
}

export interface SystemCapabilities {
  available: boolean;
  scrcpyPath: string;
  scrcpyVersion: string;
  ffmpegPath: string;
  serverPath: string;
  reason?: string;
  has_env_api_key: boolean;
}

export interface StepMetrics {
  capture_ms: number;
  ui_tree_ms: number;
  vlm_ms: number;
  action_ms: number;
  capture_source: "scrcpy" | "screencap";
}

export interface AgentEvent {
  _seq?: number;
  type: "status" | "step" | "confirm_required" | "finished" | "interrupted" | "error";
  step: number;
  round?: number;
  total_rounds?: number;
  round_step?: number;
  message: string;
  thought?: string;
  action?: string;
  coords?: Record<string, number>;
  collected?: CollectedPostPayload;
  metrics?: StepMetrics;
  elapsed_sec?: number;
}

export interface DeviceRunSummary {
  serial: string;
  running: boolean;
  waiting_confirm: boolean;
  run_id: number | null;
  loop_mode: LoopMode;
  current_round: number;
  target_rounds: number;
  completed_rounds: number;
  total_steps: number;
  collected_count?: number;
}

export interface AgentStateResponse {
  serial: string;
  running: boolean;
  waiting_confirm: boolean;
  confirm_message: string;
  run_id: number | null;
  loop_mode: LoopMode;
  current_round: number;
  target_rounds: number;
  completed_rounds: number;
  total_steps: number;
  collected_count?: number;
  events_offset: number;
  total_events: number;
  events: AgentEvent[];
  runs_by_serial?: Record<string, DeviceRunSummary>;
}

export interface SavedTaskRecord {
  id: number;
  name: string;
  task: string;
  loop_mode: LoopMode;
  target_rounds: number;
  round_delay_sec: number;
  rotate_ip_every: number;
  max_steps?: number | null;
  max_duration_sec?: number | null;
  use_scrcpy?: number | null;
  use_ui_tree?: number | null;
  persona_id?: number | null;
  library_id?: number | null;
  comment_mode?: CommentMode | null;
  promo_intent?: string;
  collect_template_id?: number | null;
  collect_fields?: CollectFieldSpec[];
  profile_update?: ProfileUpdateConfig | null;
  created_at: string;
  updated_at: string;
}

export interface TaskRunRecord {
  id: number;
  serial: string;
  task: string;
  model: string;
  base_url: string;
  loop_mode: LoopMode;
  target_rounds: number;
  completed_rounds: number;
  total_steps: number;
  status: string;
  summary: string;
  persona_id?: number | null;
  persona_name?: string;
  library_id?: number | null;
  comment_mode?: string;
  promo_intent?: string;
  collect_template_id?: number | null;
  collect_template_name?: string;
  collect_fields?: CollectFieldSpec[];
  recording_available?: boolean;
  trace_available?: boolean;
  started_at: string;
  ended_at: string | null;
  round_delay_sec?: number;
  rotate_ip_every?: number;
}

export interface TouchTracePoint {
  t_ms: number;
  action: "down" | "move" | "up";
  nx: number;
  ny: number;
}

export interface GestureSegment {
  id: number;
  t_start_ms: number;
  t_end_ms: number;
  round: number;
  step: number;
  action: string;
  source: "scrcpy" | "adb_fallback";
  points: TouchTracePoint[];
}

export interface StepTimelineMarker {
  t_ms: number;
  round: number;
  step: number;
  type: string;
  action: string;
  vlm_ms?: number;
  action_ms?: number;
  message?: string;
}

export interface RunTraceFile {
  version: number;
  run_id: number;
  serial: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  video_available: boolean;
  video_offset_ms: number;
  width: number;
  height: number;
  gestures: GestureSegment[];
  steps: StepTimelineMarker[];
}

export interface PersonaRecord {
  id: number;
  name: string;
  role_tag: string;
  description: string;
  tone_style: string;
  comment_rules: string;
  default_intent: string;
  default_comment_mode: CommentMode;
  default_library_id: number | null;
  is_builtin: number;
  created_at: string;
  updated_at: string;
}

export interface CommentLibraryRecord {
  id: number;
  name: string;
  description: string;
  persona_id: number | null;
  item_count: number;
  enabled_count: number;
  created_at: string;
  updated_at: string;
}

export interface CommentItemRecord {
  id: number;
  library_id: number;
  content: string;
  scene_tag: string;
  weight: number;
  enabled: number;
  use_count: number;
  last_used_at: string | null;
  created_at: string;
}

export interface TaskEventRecord {
  id: number;
  run_id: number;
  round: number;
  step: number;
  type: AgentEvent["type"];
  action: string;
  coords_json: string;
  metrics_json?: string;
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

export interface DevicePreflightReport {
  serial: string;
  profile: {
    manufacturer: string;
    brand: string;
    model: string;
    androidRelease: string;
    romOs: string;
  };
  screen_size: { width: number; height: number } | null;
  screen_awake: boolean;
  screen_unlocked: boolean;
  input_inject_ok: boolean;
  input_inject_error: string;
  adb_keyboard: { installed: boolean; enabled: boolean; active: boolean };
}

export interface PreferencesState {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  apiKeysByProvider: Record<string, string>;
  maxSteps: string;
  maxDuration: string;
  maxSameScreen: string;
  stepDelay: string;
  confirmSensitive: boolean;
  taskInput: string;
  loopMode: LoopMode;
  targetRounds: string;
  roundDelay: string;
  rotateIpEvery: string;
  useScrcpy: boolean;
  useUiTree: boolean;
  vlmMaxSide: string;
  appUserId: string;
  memoryEnabled: boolean;
  hybridMode: boolean;
  autoPushCommentImage: boolean;
  accountId: string;
  reasoningEffort: ReasoningEffortLevel;
  personaId: string;
  libraryId: string;
  commentMode: CommentMode;
  promoIntent: string;
  collectTemplateId: string;
  collectFields: CollectFieldSpec[];
  profileUpdate: ProfileUpdateConfig;
  previewMaxSize: string;
  previewMaxFps: string;
  previewBitrate: string;
  showTelemetry: boolean;
  inputFocusDir: "center" | "left";
  themeMode: ThemeMode;
}

export interface ToastItem {
  id: number;
  message: string;
  type: "info" | "success" | "error";
  closing?: boolean;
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

export interface UsageStats {
  daily: UsageRow[];
  by_device: UsageRow[];
  total: UsageRow;
  runs: RunStats;
}

export interface RunStatRow {
  key: string;
  runs: number;
  finished: number;
  interrupted: number;
  running: number;
  steps: number;
  duration_sec: number;
  timed_runs: number;
}

export interface RunStats {
  daily: RunStatRow[];
  by_device: RunStatRow[];
  top_tasks: RunStatRow[];
  total: RunStatRow;
}
