export type TabId = "console" | "devices" | "settings" | "history" | "collected";
export type LoopMode = "once" | "count" | "infinite";
export type TraceFilter = "all" | "step" | "alert";
export type HistorySubTab = "runs" | "templates" | "devices" | "telemetry";
export type HistoryRunFilter = "all" | "finished" | "interrupted";
export type ReasoningEffortLevel = "" | "none" | "low" | "medium" | "high";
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

export interface ProviderPreset {
  id: string;
  label: string;
  base_url: string;
  default_model: string;
  notes: string;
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
  started_at: string;
  ended_at: string | null;
  round_delay_sec?: number;
  rotate_ip_every?: number;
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
  reasoningEffort: ReasoningEffortLevel;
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
