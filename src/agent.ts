import OpenAI from "openai";
import sharp, { type Metadata, type Sharp } from "sharp";

import { ADBController, extractAppPackage, isDeviceDisconnectedError } from "./adb";
import {
  computeScreenSignatureFromSharp,
  detectSensitiveReason,
  type SafetyConfig,
  SafetyMonitor,
} from "./safety";
import { buildUiTreeDigest, formatUiTreeForPrompt, parseUiHierarchyXml, type UiNode } from "./ui-tree";
import { extractOpenAiMessageText } from "./utils";

const SHARED_ACTION_RULES = `你只能返回一个合法的 JSON 对象（不要包含多余解释），格式如下：
{
  "thought": "简短说明当前界面状态与下一步意图",
  "action": "tap | long_press | swipe | type | launch_app | collect | back | home | wait | finish | abort_loop | take_over",
  "element_id": 3,
  "x": 500,
  "y": 500,
  "x2": 500,
  "y2": 200,
  "text": "要输入的文本（仅 action=type 时使用）",
  "app": "要打开的应用名称或包名（仅 action=launch_app 时使用，如 微信 / 小红书 / 小红书(多开) / com.xingin.xhs#999）",
  "user_id": 0,
  "collected": {
    "title": "标题或名称（可选，如适用）",
    "author": "作者/发布者（可选，如适用）",
    "content": "正文或详情内容（可选，如适用）"
  },
  "duration_ms": 400,
  "sensitive": false,
  "sensitive_reason": "仅当本步确实触发真实资金交易、不可逆删除数据/账号或密码安全操作时设为 sensitive=true 并填写原因",
  "reason": "当 action 为 finish、abort_loop 或 take_over 时说明结果或需要人工介入的原因"
}

动作说明：
- sensitive / sensitive_reason: 语义安全判定。仅当本步将真实执行【支付/付款/转账/下单购买/删除笔记或文件/注销账号/卸载应用/输入密码或验证码/授予高危权限】时设 "sensitive": true 并说明原因；若是搜索关键词、点击搜索框清空按钮(Delete all/清空)、浏览/点赞/收藏标题含敏感词的帖子、滑动或返回，必须保持 "sensitive": false。
- tap: 点击目标（填 element_id 或 x, y；选择控件时请核对 center 与 box 位置及 inner 内部文本，避免误点顶部导航标签栏）
- long_press: 长按目标（填 element_id 或 x, y），duration_ms 默认 800
- swipe: 从 (x, y) 滑动到 (x2, y2)，常用于上滑翻页 (500,800)->(500,250) 或返回顶部（起止坐标请避开屏幕边缘手势区，y 尽量在 80~900、x 在 60~940 之间，且滑动距离应达到屏幕高度 25% 以上，避免极短无效滑动）
- type: 在当前已聚焦的输入框输入 text（若屏幕底部已弹出输入法/ADB Keyboard，说明输入框已聚焦，请直接执行 type，不要反复 tap 输入框；若还未弹出输入法，请先 tap 输入框；若需清空搜索框旧词，可直接点击清空/Delete all 按钮）
- launch_app: 直接按应用名称或包名拉起 App（如 "微信"、"抖音"、"小红书"、"com.android.settings"），比回桌面翻页找图标更快；若任务需要打开「多开/分身/第二个」应用，可传 app="小红书(多开)" 或 "小红书#999" 或配合 "user_id": 999；若提示未找到或未打开预期分身，再改用回桌面点击带分身角标的图标
- collect: 通用数据采集动作（不限 App 与字段结构）。按任务要求提取屏幕上任意信息放入 collected 对象（支持任意自定义字段名，如 price、ip、device_model、shop、phone、time、comments 等；若一次采集列表中的多条记录，也可传对象数组 [{...}, {...}]）。若长内容被截断，可先上滑看全后再 collect。同一内容不要重复 collect，采集后继续按任务要求操作或返回
- back: 按系统返回键
- home: 回到手机桌面
- wait: 等待页面加载或停留观看当前内容（默认 2000ms，可通过 duration_ms 指定 300~60000ms）
- finish: 单次任务已完成；若处于【循环模式】，表示**当前这一轮**已完成，系统会自动进入下一轮
- abort_loop: 仅在【循环模式】下发现整体任务已彻底无法继续（例如列表已完全刷完/账号异常）时终止全部后续轮次
- take_over: 遇到验证码、人脸识别、登录密码、支付确认等需要人工接管的情况
`;

const SYSTEM_PROMPT = `你是一个专业的 Android 手机自动化助手。你会同时收到：
1. 手机当前屏幕画面；
2. 当前界面的 Android 控件树列表（由 UIAutomator 提取，带编号 [1]、[2]... 与归一化中心坐标）。

坐标与定位规范：
- 优先查看「控件树」中是否存在目标按钮/输入框：如果存在，可在 tap / long_press 中直接返回 "element_id": 编号（会精确点击控件中心像素，最稳定）；
- 如果界面是游戏、自绘 Canvas、部分 WebView 或控件树为空（0 节点）/未列出目标元素，请结合截图使用 **0 到 1000 的归一化整数坐标** (x, y)，其中 (0, 0) 为左上角，(1000, 1000) 为右下角，并避开屏幕最边缘无效区域。

${SHARED_ACTION_RULES}`;

const PURE_VISION_SYSTEM_PROMPT = `你是一个专业的 Android 手机自动化助手。你会收到手机当前屏幕画面。

坐标与定位规范：
- 当前为纯视觉极速模式（未提取控件树），请直接根据截图使用 **0 到 1000 的归一化整数坐标** (x, y) 精准定位按钮、输入框与卡片，其中 (0, 0) 为左上角，(1000, 1000) 为右下角，并避开屏幕最边缘无效区域；不要填写 element_id。

${SHARED_ACTION_RULES}`;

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

export interface ActionPayload {
  thought?: string;
  action: string;
  element_id?: number;
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  text?: string;
  app?: string;
  user_id?: number;
  collected?: CollectedPostPayload;
  duration_ms?: number;
  sensitive?: boolean;
  sensitive_reason?: string;
  reason?: string;
}

export interface AgentControlBridge {
  hasControl(serial: string): boolean;
  injectTouch(
    serial: string,
    input: { action: "down" | "move" | "up"; nx: number; ny: number; w?: number; h?: number },
  ): boolean;
  injectSwipe(
    serial: string,
    input: { nx1: number; ny1: number; nx2: number; ny2: number; durationMs?: number; w?: number; h?: number },
  ): Promise<boolean>;
  injectKeycode(serial: string, keyName: string): boolean;
}

export type ReasoningEffortLevel = "" | "none" | "low" | "medium" | "high";

export interface AgentRunnerExtras {
  controlBridge?: AgentControlBridge;
  vlmMaxSide?: number;
  preferredAppUser?: number | null;
  reasoningEffort?: ReasoningEffortLevel;
  onCollect?: (payload: CollectedPostPayload, meta: { round: number; step: number }) => void;
  scheduleVlmCall?: <T>(fn: () => Promise<T>, signal: AbortSignal) => Promise<T>;
}

export interface LoopConfig {
  loopMode: "once" | "count" | "infinite";
  targetRounds: number;
  roundDelaySec: number;
  rotateIpEvery: number;
}

export const DEFAULT_LOOP_CONFIG: LoopConfig = {
  loopMode: "once",
  targetRounds: 1,
  roundDelaySec: 2.0,
  rotateIpEvery: 0,
};

export interface StepMetrics {
  capture_ms: number;
  ui_tree_ms: number;
  vlm_ms: number;
  action_ms: number;
  capture_source: "scrcpy" | "screencap";
}

export interface AgentEvent {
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

function cleanFieldText(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "number" || typeof val === "boolean") return String(val).trim();
  if (typeof val === "string") return val.trim();
  return "";
}

function cleanStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((item) => cleanFieldText(item)).filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

const COLLECT_STANDARD_KEYS = new Set([
  "title",
  "headline",
  "author",
  "nickname",
  "user",
  "content",
  "body",
  "desc",
  "text",
  "tags",
  "topics",
  "likes",
  "like_count",
  "collects",
  "collect_count",
  "favorites",
  "comments_count",
  "comment_count",
  "publish_info",
  "publish_time",
  "time",
  "location",
  "keyword",
  "channel",
  "note_type",
  "type",
  "comments",
  "app_package",
]);

const ACTION_ENVELOPE_KEYS = new Set([
  "action",
  "thought",
  "element_id",
  "x",
  "y",
  "x2",
  "y2",
  "app",
  "user_id",
  "duration_ms",
  "reason",
  "collected",
]);

/** Normalizes a VLM `collect` payload into structured data (including custom fields), or returns null if empty. */
export function normalizeCollectedPayload(raw: unknown, currentApp?: string): CollectedPostPayload | null {
  const hasCollectedObj =
    raw &&
    typeof raw === "object" &&
    (raw as Record<string, unknown>).collected &&
    typeof (raw as Record<string, unknown>).collected === "object";
  const src =
    raw && typeof raw === "object"
      ? hasCollectedObj
        ? ((raw as Record<string, unknown>).collected as Record<string, unknown>)
        : (raw as Record<string, unknown>)
      : null;
  if (!src) return null;

  const title = cleanFieldText(src.title ?? src.headline);
  const author = cleanFieldText(src.author ?? src.nickname ?? src.user);
  const content = cleanFieldText(src.content ?? src.body ?? src.desc ?? (hasCollectedObj ? src.text : undefined));
  const tags = cleanStringArray(src.tags ?? src.topics);
  const likes = cleanFieldText(src.likes ?? src.like_count);
  const collects = cleanFieldText(src.collects ?? src.collect_count ?? src.favorites);
  const comments_count = cleanFieldText(src.comments_count ?? src.comment_count);
  const publish_info = cleanFieldText(src.publish_info ?? src.publish_time ?? src.time ?? src.location);
  const keyword = cleanFieldText(src.keyword ?? src.channel);
  const note_type = cleanFieldText(src.note_type ?? src.type);
  const comments = cleanStringArray(src.comments);
  const app_package = cleanFieldText(src.app_package) || extractAppPackage(currentApp ?? "");

  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (COLLECT_STANDARD_KEYS.has(k) || (!hasCollectedObj && ACTION_ENVELOPE_KEYS.has(k))) continue;
    if (Array.isArray(v)) {
      const arr = cleanStringArray(v);
      if (arr.length) extras[k] = arr;
    } else if (v && typeof v === "object") {
      const serialized = JSON.stringify(v);
      if (serialized && serialized !== "{}") extras[k] = serialized;
    } else {
      const txt = cleanFieldText(v);
      if (txt) extras[k] = txt;
    }
  }

  if (!title && !content && !author && comments.length === 0 && Object.keys(extras).length === 0) {
    return null;
  }

  return {
    ...extras,
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(content ? { content } : {}),
    ...(tags.length ? { tags } : {}),
    ...(likes ? { likes } : {}),
    ...(collects ? { collects } : {}),
    ...(comments_count ? { comments_count } : {}),
    ...(publish_info ? { publish_info } : {}),
    ...(keyword ? { keyword } : {}),
    ...(note_type ? { note_type } : {}),
    ...(comments.length ? { comments } : {}),
    ...(app_package ? { app_package } : {}),
  };
}

/** Normalizes single-object or array `collect` payloads into one or more structured items. */
export function normalizeCollectedPayloads(raw: unknown, currentApp?: string): CollectedPostPayload[] {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const listCandidate = Array.isArray(obj.collected)
      ? obj.collected
      : Array.isArray(obj.items)
        ? obj.items
        : null;
    if (listCandidate) {
      return listCandidate
        .map((item) => normalizeCollectedPayload(item, currentApp))
        .filter((item): item is CollectedPostPayload => item !== null);
    }
  }
  const single = normalizeCollectedPayload(raw, currentApp);
  return single ? [single] : [];
}

/** Formats a short human-readable label for a collected record regardless of which fields it contains. */
export function summarizeCollectedPayload(item: CollectedPostPayload): string {
  if (item.title) return `《${item.title}》${item.author ? ` · ${item.author}` : ""}`;
  if (item.content) return item.content.slice(0, 32);
  const skip = new Set(["app_package", "tags", "comments"]);
  const kv = Object.entries(item)
    .filter(([k, v]) => !skip.has(k) && v !== undefined && v !== null && String(v).trim() !== "")
    .slice(0, 2)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(",") : String(v).slice(0, 24)}`);
  return kv.join(" · ") || "已记录";
}

/**
 * If the user task explicitly asks to open a cloned/multi-app instance (e.g. "打开多开小红书")
 * and the VLM omitted the qualifier in `launch_app`, infer "(多开)" automatically.
 */
export function inferLaunchAppQuery(task: string, appQuery: string): string {
  const trimmedApp = appQuery.trim();
  if (!trimmedApp) return trimmedApp;
  if (/[#@]\d+$|(?:多开|分身|双开|副本|主应用|主号|默认|原版)/i.test(trimmedApp)) {
    return trimmedApp;
  }
  const normalizedTask = task.trim();
  if (!normalizedTask) return trimmedApp;
  const escaped = trimmedApp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const multiNearApp = new RegExp(
    `(?:多开|分身|双开|第二个?)[^\\n。；;]{0,6}${escaped}|${escaped}[^\\n。；;]{0,6}(?:多开|分身|双开|2号)`,
    "i",
  );
  return multiNearApp.test(normalizedTask) ? `${trimmedApp}(多开)` : trimmedApp;
}

async function encodeSharpForVlm(
  img: Sharp,
  meta: Metadata | null,
  maxSide = 1080,
): Promise<string> {
  const w = meta?.width ?? 1080;
  const h = meta?.height ?? 1920;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const pipeline = scale < 1 ? img.resize(Math.round(w * scale), Math.round(h * scale)) : img;
  const jpeg = await pipeline.jpeg({ quality: 82 }).toBuffer();
  return jpeg.toString("base64");
}

export async function encodeScreenshotForVlm(pngBytes: Buffer, maxSide = 1080): Promise<string> {
  const img = sharp(pngBytes);
  const meta = await img.metadata();
  return encodeSharpForVlm(img, meta, maxSide);
}

function extractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let inString = false;
  let escapeNext = false;
  let depth = 0;
  let start = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (inString) {
      if (ch === "\\") escapeNext = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" && depth > 0) {
      depth--;
      if (depth === 0 && start !== -1) {
        results.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return results;
}

export function parseActionJson(raw: string): ActionPayload {
  const withoutThink = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();

  const candidates: string[] = [];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRe.exec(withoutThink)) !== null) {
    if (fenceMatch[1]) {
      candidates.push(...extractBalancedJsonObjects(fenceMatch[1].trim()));
    }
  }
  if (!candidates.length) {
    candidates.push(...extractBalancedJsonObjects(withoutThink));
  }
  if (!candidates.length) {
    candidates.push(withoutThink);
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Partial<ActionPayload>;
      if (parsed && typeof parsed === "object" && typeof parsed.action === "string" && parsed.action.trim()) {
        return parsed as ActionPayload;
      }
    } catch {
      // try next candidate
    }
  }
  throw new Error(`模型未返回包含 action 字段的 JSON: ${raw.slice(0, 200)}`);
}

export function normToPixel(
  nx: number | undefined,
  ny: number | undefined,
  width: number,
  height: number,
): { x: number; y: number } {
  const rawX = Number(nx ?? 500);
  const rawY = Number(ny ?? 500);
  const xVal = Math.max(0, Math.min(1000, Math.round(Number.isFinite(rawX) ? rawX : 500)));
  const yVal = Math.max(0, Math.min(1000, Math.round(Number.isFinite(rawY) ? rawY : 500)));
  return {
    x: Math.min(width - 1, Math.max(0, Math.round((xVal / 1000) * width))),
    y: Math.min(height - 1, Math.max(0, Math.round((yVal / 1000) * height))),
  };
}

/** Clamps normalized swipe endpoints away from system gesture bars and enforces meaningful drag travel. */
export function normSwipeToPixels(
  nx1: number | undefined,
  ny1: number | undefined,
  nx2: number | undefined,
  ny2: number | undefined,
  width: number,
  height: number,
): { p1: { x: number; y: number }; p2: { x: number; y: number } } {
  const clampNorm = (val: unknown, fallback: number, min: number, max: number) => {
    const n = Number(val ?? fallback);
    const finite = Number.isFinite(n) ? Math.round(n) : fallback;
    return Math.min(max, Math.max(min, finite));
  };
  let sx1 = clampNorm(nx1, 500, 40, 960);
  let sy1 = clampNorm(ny1, 750, 50, 920);
  let sx2 = clampNorm(nx2, 500, 40, 960);
  let sy2 = clampNorm(ny2, 250, 50, 920);

  const dx = sx2 - sx1;
  const dy = sy2 - sy1;
  if (Math.hypot(dx, dy) < 180) {
    const minSpan = 260;
    if (Math.abs(dy) >= Math.abs(dx)) {
      const dir = dy <= 0 ? -1 : 1;
      const midY = Math.round((sy1 + sy2) / 2);
      sy1 = Math.min(920, Math.max(50, midY - dir * Math.round(minSpan / 2)));
      sy2 = Math.min(920, Math.max(50, sy1 + dir * minSpan));
      if (Math.abs(sy2 - sy1) < minSpan) {
        sy1 = Math.min(920, Math.max(50, sy2 - dir * minSpan));
      }
    } else {
      const dir = dx <= 0 ? -1 : 1;
      const midX = Math.round((sx1 + sx2) / 2);
      sx1 = Math.min(960, Math.max(40, midX - dir * Math.round(minSpan / 2)));
      sx2 = Math.min(960, Math.max(40, sx1 + dir * minSpan));
      if (Math.abs(sx2 - sx1) < minSpan) {
        sx1 = Math.min(960, Math.max(40, sx2 - dir * minSpan));
      }
    }
  }

  return {
    p1: normToPixel(sx1, sy1, width, height),
    p2: normToPixel(sx2, sy2, width, height),
  };
}

export function orientScreenSize(
  baseWidth: number,
  baseHeight: number,
  frameWidth?: number,
  frameHeight?: number,
): { width: number; height: number } {
  if (!frameWidth || !frameHeight || frameWidth === frameHeight || baseWidth === baseHeight) {
    return { width: baseWidth, height: baseHeight };
  }
  const frameLandscape = frameWidth > frameHeight;
  const minSide = Math.min(baseWidth, baseHeight);
  const maxSide = Math.max(baseWidth, baseHeight);
  return frameLandscape ? { width: maxSide, height: minSide } : { width: minSide, height: maxSide };
}

export interface CapturedFrame {
  bytes: Buffer;
  source: "scrcpy" | "screencap";
}

/**
 * Skips UI tree dumps after repeated empty results in the same app,
 * and automatically re-enables when switching to a different app package.
 */
export class UiTreeCircuitBreaker {
  private missStreak = 0;
  private suspended = false;
  private lastAppPkg = "";

  constructor(private readonly missThreshold = 2) {}

  reset(): void {
    this.missStreak = 0;
    this.suspended = false;
    this.lastAppPkg = "";
  }

  isSuspended(): boolean {
    return this.suspended;
  }

  shouldFetch(currentApp: string): { fetch: boolean; appSwitched: boolean } {
    const pkg = extractAppPackage(currentApp);
    let appSwitched = false;
    if (pkg) {
      if (this.lastAppPkg && pkg !== this.lastAppPkg) {
        this.missStreak = 0;
        this.suspended = false;
        appSwitched = true;
      }
      this.lastAppPkg = pkg;
    }
    return { fetch: !this.suspended, appSwitched };
  }

  recordResult(nodeCount: number): { justSuspended: boolean } {
    if (nodeCount > 0) {
      this.missStreak = 0;
      return { justSuspended: false };
    }
    this.missStreak += 1;
    if (this.missStreak >= this.missThreshold) {
      const newlySuspended = !this.suspended;
      this.suspended = true;
      return { justSuspended: newlySuspended };
    }
    return { justSuspended: false };
  }
}

type RoundOutcome = "round_finished" | "max_steps_rollover" | "stopped" | "aborted";

interface StepObservation {
  actionObj: ActionPayload;
  uiNodes: UiNode[];
  currentApp: string;
  captureSource: "scrcpy" | "screencap";
  stepWidth: number;
  stepHeight: number;
  uiTreeNote: string;
  captureMs: number;
  uiTreeMs: number;
  vlmMs: number;
}

function clampDuration(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: unknown }).status;
  if (status === 429) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|rate.?limit|too many requests|quota/i.test(msg);
}

function isTransientVlmError(err: unknown): boolean {
  if (isRateLimitError(err)) return true;
  if (!err || typeof err !== "object") return false;
  const status = Number((err as { status?: unknown }).status);
  if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /timed?\s*out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|fetch failed|network|\b50[0234]\b/i.test(
    msg,
  );
}

const VLM_ATTEMPT_TIMEOUT_MS = 20_000;
const ACTION_MIN_SETTLE_MS: Record<string, number> = {
  launch_app: 1100,
  back: 550,
  home: 550,
  swipe: 450,
  type: 350,
};

export class PhoneAgentRunner {
  private readonly client: OpenAI;
  private readonly safety: SafetyMonitor;
  private readonly loop: LoopConfig;
  private readonly history: string[] = [];
  private stopRequested = false;
  private confirmResolver: ((approved: boolean) => void) | null = null;
  private activeAbortController: AbortController | null = null;
  private readonly uiTreeBreaker = new UiTreeCircuitBreaker(2);
  private totalSteps = 0;
  private lastStepErrored = false;
  private readonly vlmMaxSide: number;

  constructor(
    private readonly adb: ADBController,
    private readonly serial: string,
    private readonly task: string,
    apiKey: string,
    baseUrl: string,
    private readonly model: string,
    safetyConfig: SafetyConfig,
    private readonly onEvent: (ev: AgentEvent) => void,
    loopConfig: LoopConfig = DEFAULT_LOOP_CONFIG,
    private readonly onIpRotate?: (serial: string, ip: string, ok: boolean, detail: string) => void,
    private readonly captureFrame?: (serial: string) => Promise<CapturedFrame>,
    private readonly useUiTree = true,
    private readonly extras?: AgentRunnerExtras,
  ) {
    this.client = new OpenAI({ apiKey, baseURL: baseUrl, timeout: VLM_ATTEMPT_TIMEOUT_MS, maxRetries: 0 });
    this.safety = new SafetyMonitor(safetyConfig);
    this.loop = loopConfig;
    const rawSide = Number(extras?.vlmMaxSide);
    this.vlmMaxSide = Number.isFinite(rawSide) ? Math.min(1920, Math.max(480, Math.round(rawSide))) : 896;
  }

  requestStop(): void {
    this.stopRequested = true;
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {
        // ignore
      }
      this.activeAbortController = null;
    }
    if (this.confirmResolver) {
      this.confirmResolver(false);
      this.confirmResolver = null;
    }
  }

  resolveConfirmation(approved: boolean): void {
    if (this.confirmResolver) {
      this.confirmResolver(approved);
      this.confirmResolver = null;
    }
  }

  private waitForConfirmation(): Promise<boolean> {
    return new Promise((resolve) => {
      this.confirmResolver = resolve;
    });
  }

  private async interruptibleSleep(ms: number): Promise<void> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (this.stopRequested) return;
      await Bun.sleep(Math.min(200, Math.max(20, deadline - Date.now())));
    }
  }

  private totalRoundsMeta(): number {
    if (this.loop.loopMode === "once") return 1;
    if (this.loop.loopMode === "count") return Math.max(1, this.loop.targetRounds);
    return 0; // 0 = infinite
  }

  private roundLabel(round: number): string {
    const total = this.totalRoundsMeta();
    if (this.loop.loopMode === "once") return "单次";
    if (total === 0) return `第 ${round} 轮（无限循环）`;
    return `第 ${round}/${total} 轮`;
  }

  private emitInterrupted(
    round: number,
    roundStep: number,
    message: string,
    extra?: { thought?: string; action?: string },
  ): void {
    this.onEvent({
      type: "interrupted",
      step: this.totalSteps,
      round,
      total_rounds: this.totalRoundsMeta(),
      round_step: roundStep,
      message,
      thought: extra?.thought,
      action: extra?.action,
      elapsed_sec: this.safety.elapsedSec(),
    });
  }

  private async pauseIfScreenAsleep(round: number, roundStep: number): Promise<"awake" | "stopped"> {
    if (typeof this.adb.isScreenAwake !== "function") return "awake";
    let pausedOnce = false;
    while (!this.stopRequested) {
      const awake = await this.adb.isScreenAwake(this.serial).catch(() => true);
      if (awake) {
        if (pausedOnce) this.safety.resetSameScreen();
        return "awake";
      }
      pausedOnce = true;
      this.onEvent({
        type: "confirm_required",
        step: this.totalSteps,
        round,
        total_rounds: this.totalRoundsMeta(),
        round_step: roundStep,
        message: "检测到设备屏幕已息屏，任务已暂停，请手动亮屏解锁后点击「允许继续」恢复运行。",
        elapsed_sec: this.safety.elapsedSec(),
      });
      const pauseT0 = Date.now();
      const approved = await this.waitForConfirmation();
      this.safety.addPausedMs(Date.now() - pauseT0);
      if (this.stopRequested || !approved) {
        this.emitInterrupted(round, roundStep, "设备息屏暂停后任务已取消。");
        return "stopped";
      }
    }
    this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
    return "stopped";
  }

  private async askVlm(
    round: number,
    roundStep: number,
    imgB64: string,
    currentApp: string,
    uiTreeText: string,
    width: number,
    height: number,
  ): Promise<ActionPayload> {
    const recent = this.history.length ? this.history.slice(-8).join("\n") : "（本轮尚无历史操作）";
    const isLoop = this.loop.loopMode !== "once";
    const loopHint = isLoop
      ? `\n当前为循环任务（${this.roundLabel(round)}）：完成本轮操作目标后，请返回 action="finish" 结束本轮，系统会自动开启下一轮。\n`
      : "";
    const uiTreeSection = this.useUiTree
      ? `界面控件树（可直接使用 element_id 点击）：\n${uiTreeText}\n\n`
      : "";
    const userText =
      `任务目标：${this.task}${loopHint}\n` +
      `本轮第 ${roundStep}/${this.safety.config.maxSteps} 步（累计第 ${this.totalSteps + 1} 步），设备分辨率：${width}x${height}\n` +
      `当前窗口：${currentApp}\n` +
      uiTreeSection +
      `本轮最近操作记录：\n${recent}\n\n` +
      (this.useUiTree
        ? "请结合截图与控件树给出下一步 JSON 动作。"
        : "请结合截图给出下一步 JSON 动作。");

    const systemPrompt = this.useUiTree ? SYSTEM_PROMPT : PURE_VISION_SYSTEM_PROMPT;
    const ac = new AbortController();
    this.activeAbortController = ac;

    const invokeCompletion = async (includeReasoningEffort: boolean) => {
      const reqBody: Record<string, unknown> = {
        model: this.model,
        temperature: 0.1,
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: userText },
              { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imgB64}` } },
            ],
          },
        ],
      };
      if (includeReasoningEffort && this.extras?.reasoningEffort) {
        reqBody.reasoning_effort = this.extras.reasoningEffort;
      }
      const exec = async () => {
        const attemptAc = new AbortController();
        const onParentAbort = () => attemptAc.abort(ac.signal.reason);
        if (ac.signal.aborted) {
          attemptAc.abort(ac.signal.reason);
        } else {
          ac.signal.addEventListener("abort", onParentAbort, { once: true });
        }
        const attemptTimer = setTimeout(() => {
          attemptAc.abort(new Error("Request timed out."));
        }, VLM_ATTEMPT_TIMEOUT_MS);
        try {
          return await this.client.chat.completions.create(
            reqBody as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
            { signal: attemptAc.signal },
          );
        } catch (err) {
          if (attemptAc.signal.aborted && !ac.signal.aborted) {
            throw new Error("Request timed out.");
          }
          throw err;
        } finally {
          clearTimeout(attemptTimer);
          ac.signal.removeEventListener("abort", onParentAbort);
        }
      };
      return this.extras?.scheduleVlmCall ? this.extras.scheduleVlmCall(exec, ac.signal) : exec();
    };

    try {
      let lastErr: unknown;
      let allowReasoningEffort = Boolean(this.extras?.reasoningEffort);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resp = await invokeCompletion(allowReasoningEffort);
          return parseActionJson(extractOpenAiMessageText(resp.choices[0]?.message?.content));
        } catch (err) {
          lastErr = err;
          const errText = err instanceof Error ? err.message : String(err);
          if (
            allowReasoningEffort &&
            !this.stopRequested &&
            !ac.signal.aborted &&
            /reasoning_effort|unsupported|unknown.*field|invalid.*parameter/i.test(errText)
          ) {
            allowReasoningEffort = false;
            continue;
          }
          if (this.stopRequested || ac.signal.aborted || attempt >= 1 || !isTransientVlmError(err)) {
            throw err;
          }
          const is429 = isRateLimitError(err);
          const backoffMs = is429 ? 1500 : 800;
          this.onEvent({
            type: "status",
            step: this.totalSteps,
            round,
            total_rounds: this.totalRoundsMeta(),
            round_step: roundStep,
            message: is429
              ? `模型接口触发限流 (429)，${(backoffMs / 1000).toFixed(1)}s 后重试…`
              : `模型请求超时或网络波动，${(backoffMs / 1000).toFixed(1)}s 后快速重试…`,
            elapsed_sec: this.safety.elapsedSec(),
          });
          await this.interruptibleSleep(backoffMs);
        }
      }
      throw lastErr;
    } finally {
      if (this.activeAbortController === ac) {
        this.activeAbortController = null;
      }
    }
  }

  private async observeAndDecide(
    round: number,
    roundStep: number,
    baseWidth: number,
    baseHeight: number,
  ): Promise<{ kind: "ok"; data: StepObservation } | { kind: "stop" | "abort" }> {
    const awakeState = await this.pauseIfScreenAsleep(round, roundStep);
    if (awakeState === "stopped") {
      return { kind: "stop" };
    }

    // Overlap screenshot capture, foreground app check, and UI tree dump immediately once awake
    const canPreFetchUi = this.useUiTree && !this.uiTreeBreaker.isSuspended();
    const uiPreT0 = Date.now();
    const currentAppPromise = this.adb.getCurrentApp(this.serial).catch(() => "unknown");
    const preXmlPromise = canPreFetchUi
      ? this.adb.dumpUiHierarchyXml(this.serial).catch(() => "")
      : Promise.resolve<string | null>(null);

    const capT0 = Date.now();
    const frame = this.captureFrame
      ? await this.captureFrame(this.serial)
      : { bytes: await this.adb.screenshotBytes(this.serial), source: "screencap" as const };

    const frameImg = sharp(frame.bytes);
    const frameMeta = await frameImg.metadata().catch(() => null);
    const captureMs = Date.now() - capT0;

    const needScreenSig =
      this.safety.config.maxSameScreen > 0 || (this.safety.config.maxRepeatActions ?? 4) > 0;
    const [screenSig, imgB64, currentApp, preXml] = await Promise.all([
      needScreenSig ? computeScreenSignatureFromSharp(frameImg.clone()) : Promise.resolve(null),
      encodeSharpForVlm(frameImg.clone(), frameMeta, this.vlmMaxSide),
      currentAppPromise,
      preXmlPromise,
    ]);
    const oriented = orientScreenSize(baseWidth, baseHeight, frameMeta?.width, frameMeta?.height);

    let uiNodes: UiNode[] = [];
    let uiTreeText = "（已关闭控件树抓取，请仅依据截图坐标操作）";
    let uiTreeNote = "";
    let uiTreeMs = 0;
    if (this.useUiTree) {
      const { fetch: shouldFetchUi } = this.uiTreeBreaker.shouldFetch(currentApp);
      if (shouldFetchUi) {
        const xml = preXml !== null ? preXml : await this.adb.dumpUiHierarchyXml(this.serial);
        uiTreeMs = Date.now() - uiPreT0;
        uiNodes = xml ? parseUiHierarchyXml(xml, oriented.width, oriented.height) : [];
        const { justSuspended } = this.uiTreeBreaker.recordResult(uiNodes.length);
        uiTreeText = formatUiTreeForPrompt(uiNodes);
        uiTreeNote = justSuspended
          ? ` · 控件树${uiNodes.length}节点（当前应用已自动暂停抓取）`
          : ` · 控件树${uiNodes.length}节点`;
      } else {
        uiTreeText =
          "（当前应用连续 2 次未获取到控件树，已自动跳过抓取以提速；请仅依据截图坐标操作，切换应用后会自动恢复）";
        uiTreeNote = " · 已跳过控件树";
      }
    }

    if (screenSig) {
      const uiDigest = this.useUiTree ? buildUiTreeDigest(uiNodes) : "";
      const skipStrike = this.lastStepErrored;
      this.lastStepErrored = false;
      const screenMsg = this.safety.recordObservation(screenSig, uiDigest, skipStrike);
      if (screenMsg) {
        this.emitInterrupted(round, roundStep, screenMsg);
        return { kind: "abort" };
      }
    } else {
      this.lastStepErrored = false;
    }

    const vlmT0 = Date.now();
    const actionObj = await this.askVlm(
      round,
      roundStep,
      imgB64,
      currentApp,
      uiTreeText,
      oriented.width,
      oriented.height,
    );
    const vlmMs = Date.now() - vlmT0;
    if (this.stopRequested) {
      this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
      return { kind: "stop" };
    }
    this.safety.recordSuccess();

    return {
      kind: "ok",
      data: {
        actionObj,
        uiNodes,
        currentApp,
        captureSource: frame.source,
        stepWidth: oriented.width,
        stepHeight: oriented.height,
        uiTreeNote,
        captureMs,
        uiTreeMs,
        vlmMs,
      },
    };
  }

  private async dispatchStepAction(
    action: string,
    actionObj: ActionPayload,
    uiNodes: UiNode[],
    stepWidth: number,
    stepHeight: number,
    context?: { currentApp?: string; round?: number },
  ): Promise<{
    coordsInfo?: Record<string, number>;
    targetNode?: UiNode;
    collected?: CollectedPostPayload;
    extraNote?: string;
  }> {
    const parsedElemId =
      actionObj.element_id !== undefined &&
      actionObj.element_id !== null &&
      String(actionObj.element_id).trim() !== ""
        ? Number(actionObj.element_id)
        : NaN;
    const hasElemId = Number.isInteger(parsedElemId) && parsedElemId > 0;
    const targetNode = hasElemId ? uiNodes.find((n) => n.id === parsedElemId) : undefined;
    const hasFallbackCoords = Number.isFinite(Number(actionObj.x)) && Number.isFinite(Number(actionObj.y));

    const resolvePoint = () => {
      if (targetNode) return targetNode.center;
      if (hasElemId && !hasFallbackCoords) {
        throw new Error(`控件树中不存在编号 #${parsedElemId}，且未提供备用坐标 (x, y)`);
      }
      return normToPixel(actionObj.x, actionObj.y, stepWidth, stepHeight);
    };

    const bridge = this.extras?.controlBridge;
    const toNorm = (px: number, dim: number) => Math.min(1, Math.max(0, px / Math.max(1, dim)));

    if (action === "tap") {
      const pt = resolvePoint();
      if (bridge?.hasControl(this.serial)) {
        const nx = toNorm(pt.x, stepWidth);
        const ny = toNorm(pt.y, stepHeight);
        if (bridge.injectTouch(this.serial, { action: "down", nx, ny, w: stepWidth, h: stepHeight })) {
          await Bun.sleep(45);
          bridge.injectTouch(this.serial, { action: "up", nx, ny, w: stepWidth, h: stepHeight });
          return { coordsInfo: pt, targetNode };
        }
      }
      await this.adb.tap(this.serial, pt.x, pt.y);
      return { coordsInfo: pt, targetNode };
    }
    if (action === "long_press") {
      const pt = resolvePoint();
      const dur = clampDuration(actionObj.duration_ms, 800, 200, 5000);
      if (bridge?.hasControl(this.serial)) {
        const nx = toNorm(pt.x, stepWidth);
        const ny = toNorm(pt.y, stepHeight);
        if (bridge.injectTouch(this.serial, { action: "down", nx, ny, w: stepWidth, h: stepHeight })) {
          await this.interruptibleSleep(dur);
          bridge.injectTouch(this.serial, { action: "up", nx, ny, w: stepWidth, h: stepHeight });
          return { coordsInfo: pt, targetNode };
        }
      }
      await this.adb.longPress(this.serial, pt.x, pt.y, dur);
      return { coordsInfo: pt, targetNode };
    }
    if (action === "swipe") {
      const { p1, p2 } = normSwipeToPixels(
        actionObj.x,
        actionObj.y,
        actionObj.x2,
        actionObj.y2,
        stepWidth,
        stepHeight,
      );
      const dur = clampDuration(actionObj.duration_ms, 350, 50, 5000);
      if (bridge?.hasControl(this.serial)) {
        const ok = await bridge.injectSwipe(this.serial, {
          nx1: toNorm(p1.x, stepWidth),
          ny1: toNorm(p1.y, stepHeight),
          nx2: toNorm(p2.x, stepWidth),
          ny2: toNorm(p2.y, stepHeight),
          durationMs: dur,
          w: stepWidth,
          h: stepHeight,
        });
        if (ok) {
          return { coordsInfo: { x: p1.x, y: p1.y, x2: p2.x, y2: p2.y }, targetNode };
        }
      }
      await this.adb.swipe(this.serial, p1.x, p1.y, p2.x, p2.y, dur);
      return { coordsInfo: { x: p1.x, y: p1.y, x2: p2.x, y2: p2.y }, targetNode };
    }
    if (action === "type") {
      await this.adb.inputText(this.serial, String(actionObj.text ?? ""));
      return { targetNode };
    }
    if (action === "launch_app") {
      const rawUserId = actionObj.user_id;
      const explicitUserId =
        rawUserId !== undefined &&
        rawUserId !== null &&
        String(rawUserId).trim() !== "" &&
        Number.isInteger(Number(rawUserId))
          ? Number(rawUserId)
          : undefined;
      const rawApp = String(actionObj.app ?? actionObj.text ?? "");
      const effectiveApp =
        explicitUserId === undefined && (this.extras?.preferredAppUser ?? null) === null
          ? inferLaunchAppQuery(this.task, rawApp)
          : rawApp;
      const launched = await this.adb.launchApp(this.serial, effectiveApp, {
        userId: explicitUserId ?? this.extras?.preferredAppUser ?? null,
      });
      return { targetNode, extraNote: launched ? ` [${launched}]` : "" };
    }
    if (action === "collect") {
      const items = normalizeCollectedPayloads(actionObj, context?.currentApp);
      if (!items.length) {
        throw new Error("collect 动作缺少有效的采集字段，请在 collected 中提供至少一个非空字段");
      }
      for (const item of items) {
        this.extras?.onCollect?.(item, {
          round: context?.round ?? 1,
          step: this.totalSteps + 1,
        });
      }
      const firstSummary = summarizeCollectedPayload(items[0]!);
      const countNote = items.length > 1 ? ` 等 ${items.length} 条` : "";
      return {
        targetNode,
        collected: items[0],
        extraNote: ` [已采集: ${firstSummary}${countNote}]`,
      };
    }
    if (action === "back") {
      if (!bridge?.injectKeycode(this.serial, "KEYCODE_BACK")) {
        await this.adb.keyevent(this.serial, "KEYCODE_BACK");
      }
      return { targetNode };
    }
    if (action === "home") {
      if (!bridge?.injectKeycode(this.serial, "KEYCODE_HOME")) {
        await this.adb.keyevent(this.serial, "KEYCODE_HOME");
      }
      return { targetNode };
    }
    if (action === "wait") {
      const waitMs = clampDuration(actionObj.duration_ms, 2000, 300, 60_000);
      await this.interruptibleSleep(waitMs);
      return { coordsInfo: { duration_ms: waitMs }, targetNode };
    }
    throw new Error(`未知动作类型: ${action}`);
  }

  private async runSingleRound(round: number, width: number, height: number): Promise<RoundOutcome> {
    const isLoop = this.loop.loopMode !== "once";
    const totalRounds = this.totalRoundsMeta();
    let roundStep = 1;

    while (true) {
      if (this.stopRequested) {
        this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
        return "stopped";
      }

      if (roundStep > this.safety.config.maxSteps) {
        if (isLoop) {
          this.onEvent({
            type: "status",
            step: this.totalSteps,
            round,
            total_rounds: totalRounds,
            round_step: roundStep - 1,
            message: `${this.roundLabel(round)} 达到单轮步数上限 (${this.safety.config.maxSteps} 步)，清空本轮上下文并进入下一轮。`,
            elapsed_sec: this.safety.elapsedSec(),
          });
          return "max_steps_rollover";
        }
        this.emitInterrupted(
          round,
          roundStep,
          `已达到最大步数限制 (${this.safety.config.maxSteps} 步)，自动中断以防止无限循环。`,
        );
        return "aborted";
      }

      const preCheck = this.safety.checkBeforeStep(roundStep, this.stopRequested);
      if (preCheck) {
        this.emitInterrupted(round, roundStep, preCheck);
        return "aborted";
      }

      let obs: StepObservation;
      try {
        const res = await this.observeAndDecide(round, roundStep, width, height);
        if (res.kind !== "ok") return res.kind === "stop" ? "stopped" : "aborted";
        obs = res.data;
      } catch (err) {
        if (this.stopRequested) {
          this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
          return "stopped";
        }
        this.lastStepErrored = true;
        const msg = err instanceof Error ? err.message : String(err);
        if (isDeviceDisconnectedError(err)) {
          this.emitInterrupted(round, roundStep, `设备 ${this.serial} 已断开连接，任务已中止：${msg}`);
          return "aborted";
        }
        const errAbort = this.safety.recordError(msg);
        this.onEvent({
          type: "error",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          message: `${this.roundLabel(round)} 第 ${roundStep} 步异常: ${msg}`,
          elapsed_sec: this.safety.elapsedSec(),
        });
        if (errAbort) {
          this.emitInterrupted(round, roundStep, errAbort);
          return "aborted";
        }
        await this.interruptibleSleep(1500);
        roundStep++;
        continue;
      }

      const { actionObj, uiNodes, currentApp, captureSource, stepWidth, stepHeight, uiTreeNote, captureMs, uiTreeMs, vlmMs } = obs;
      const action = actionObj.action.toLowerCase().trim();
      const thought = (actionObj.thought ?? "").trim();

      if (action === "finish") {
        this.onEvent({
          type: isLoop ? "status" : "finished",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          message: isLoop
            ? `${this.roundLabel(round)} 已完成：${actionObj.reason || thought || "本轮结束"}`
            : actionObj.reason || thought || "任务已完成",
          thought,
          action: "finish",
          elapsed_sec: this.safety.elapsedSec(),
        });
        return "round_finished";
      }

      if (action === "abort_loop") {
        this.onEvent({
          type: "finished",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          message: `模型主动结束全部循环: ${actionObj.reason || thought || "循环目标已完成"}`,
          thought,
          action: "abort_loop",
          elapsed_sec: this.safety.elapsedSec(),
        });
        return "aborted";
      }

      if (action === "take_over") {
        this.emitInterrupted(
          round,
          roundStep,
          `模型请求人工接管: ${actionObj.reason || thought || "需要人工处理（验证码/登录/支付）"}`,
          { thought, action: "take_over" },
        );
        return "aborted";
      }

      if (this.safety.config.confirmSensitiveActions) {
        const parsedElemId =
          actionObj.element_id !== undefined &&
          actionObj.element_id !== null &&
          String(actionObj.element_id).trim() !== ""
            ? Number(actionObj.element_id)
            : NaN;
        const previewNode =
          Number.isInteger(parsedElemId) && parsedElemId > 0
            ? uiNodes.find((n) => n.id === parsedElemId)
            : undefined;
        const targetOwnLabel = previewNode
          ? [previewNode.text, previewNode.contentDesc].filter(Boolean).join(" ")
          : "";
        const hasPasswordFocus =
          action === "type" && (Boolean(previewNode?.password) || uiNodes.some((n) => n.password && n.focusable));

        const confirmReason = detectSensitiveReason({
          action,
          thought,
          actionText: actionObj.text ?? "",
          targetOwnLabel,
          targetInnerLabel: previewNode?.descendantText ?? "",
          targetResourceId: previewNode?.resourceId,
          targetPassword: hasPasswordFocus,
          vlmSensitive: typeof actionObj.sensitive === "boolean" ? actionObj.sensitive : undefined,
          vlmSensitiveReason: actionObj.sensitive_reason,
        });

        if (confirmReason) {
          this.onEvent({
            type: "confirm_required",
            step: this.totalSteps,
            round,
            total_rounds: totalRounds,
            round_step: roundStep,
            message: `检测到敏感操作（${confirmReason}），请确认是否允许继续执行？`,
            thought,
            action,
            elapsed_sec: this.safety.elapsedSec(),
          });
          const pauseT0 = Date.now();
          const approved = await this.waitForConfirmation();
          this.safety.addPausedMs(Date.now() - pauseT0);
          if (this.stopRequested || !approved) {
            this.emitInterrupted(round, roundStep, "用户取消了敏感操作，任务已中断。");
            return "stopped";
          }
        }
      }

      // In feed-browsing tasks, consecutive swipes that advance to new content are valid progress, not a dead loop.
      if (action === "swipe" && this.safety.didLastScreenChange()) {
        this.safety.resetActionStreak();
      } else {
        const collectKey =
          action === "collect"
            ? `${actionObj.collected?.title ?? ""}:${actionObj.collected?.author ?? ""}:${(actionObj.collected?.content ?? "").slice(0, 32)}`
            : "";
        const sig = `${action}:${actionObj.element_id ?? ""}:${actionObj.x ?? ""}:${actionObj.y ?? ""}:${actionObj.app ?? actionObj.text ?? ""}:${action === "wait" ? (actionObj.duration_ms ?? "") : ""}:${collectKey}`;
        const loopMsg = this.safety.recordAction(sig);
        if (loopMsg) {
          this.emitInterrupted(round, roundStep, loopMsg, { thought, action });
          return "aborted";
        }
      }

      let coordsInfo: Record<string, number> | undefined;
      let targetNode: UiNode | undefined;
      let collectedItem: CollectedPostPayload | undefined;
      let extraNote = "";
      const actionT0 = Date.now();
      try {
        const dispatched = await this.dispatchStepAction(
          action,
          actionObj,
          uiNodes,
          stepWidth,
          stepHeight,
          { currentApp, round },
        );
        coordsInfo = dispatched.coordsInfo;
        targetNode = dispatched.targetNode;
        collectedItem = dispatched.collected;
        extraNote = dispatched.extraNote ?? "";
      } catch (err) {
        if (this.stopRequested) {
          this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
          return "stopped";
        }
        this.lastStepErrored = true;
        const msg = err instanceof Error ? err.message : String(err);
        if (isDeviceDisconnectedError(err)) {
          this.emitInterrupted(round, roundStep, `设备 ${this.serial} 已断开连接，任务已中止：${msg}`);
          return "aborted";
        }
        const errAbort = this.safety.recordError(msg);
        this.onEvent({
          type: "error",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          message: `${this.roundLabel(round)} 第 ${roundStep} 步异常: 动作 ${action} 失败: ${msg}`,
          elapsed_sec: this.safety.elapsedSec(),
        });
        if (errAbort) {
          this.emitInterrupted(round, roundStep, errAbort);
          return "aborted";
        }
        await this.interruptibleSleep(1200);
        roundStep++;
        continue;
      }
      const actionMs = Date.now() - actionT0;

      if (action === "wait" && this.stopRequested) {
        this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
        return "stopped";
      }

      if (action === "wait" || action === "collect") {
        this.safety.resetSameScreen();
      }
      this.totalSteps++;
      const nodeNote = targetNode
        ? ` [控件#${targetNode.id}:${targetNode.text || targetNode.contentDesc || targetNode.descendantText || targetNode.resourceId || targetNode.className}]`
        : "";
      this.history.push(
        `Step ${roundStep}: ${action}${nodeNote}${extraNote} ${coordsInfo ? JSON.stringify(coordsInfo) : ""} - ${thought}`,
      );
      this.onEvent({
        type: "step",
        step: this.totalSteps,
        round,
        total_rounds: totalRounds,
        round_step: roundStep,
        message: `已执行 ${action}${nodeNote}${extraNote}`,
        thought,
        action,
        coords: coordsInfo,
        collected: collectedItem,
        metrics: {
          capture_ms: captureMs,
          ui_tree_ms: uiTreeMs,
          vlm_ms: vlmMs,
          action_ms: actionMs,
          capture_source: captureSource,
        },
        elapsed_sec: this.safety.elapsedSec(),
      });
      roundStep++;
      const baseDelayMs = Math.max(200, this.safety.config.stepDelaySec * 1000);
      const minSettle =
        action === "tap" || action === "long_press"
          ? actionMs < 150
            ? 500
            : 250
          : (ACTION_MIN_SETTLE_MS[action] ?? 0);
      const settleMs =
        action === "wait" || action === "collect" ? Math.min(250, baseDelayMs) : Math.max(baseDelayMs, minSettle);
      await this.interruptibleSleep(settleMs);
    }
  }

  async run(): Promise<void> {
    let width: number;
    let height: number;
    try {
      const size = await this.adb.getScreenSize(this.serial);
      width = size.width;
      height = size.height;
    } catch (err) {
      this.onEvent({ type: "interrupted", step: 0, round: 1, message: `连接设备失败: ${String(err)}` });
      return;
    }

    const totalRounds = this.totalRoundsMeta();
    const modeDesc =
      this.loop.loopMode === "once"
        ? "单次执行"
        : this.loop.loopMode === "infinite"
          ? "无限连续循环（手动停止）"
          : `循环 ${totalRounds} 轮`;

    this.onEvent({
      type: "status",
      step: 0,
      round: 1,
      total_rounds: totalRounds,
      message: `已连接设备 ${this.serial} (${width}x${height})，模型: ${this.model}，模式: ${modeDesc}，开始执行。`,
    });

    this.uiTreeBreaker.reset();
    let round = 1;
    try {
      const initialScreen = await this.pauseIfScreenAsleep(1, 0);
      if (initialScreen === "stopped") {
        return;
      }
      while (!this.stopRequested) {
        if (this.loop.loopMode === "count" && round > totalRounds) {
          this.onEvent({
            type: "finished",
            step: this.totalSteps,
            round: totalRounds,
            total_rounds: totalRounds,
            message: `已完成全部 ${totalRounds} 轮循环任务（累计 ${this.totalSteps} 步）`,
            elapsed_sec: this.safety.elapsedSec(),
          });
          return;
        }

        if (this.loop.loopMode !== "once" && round > 1) {
          this.onEvent({
            type: "status",
            step: this.totalSteps,
            round,
            total_rounds: totalRounds,
            message: `开始 ${this.roundLabel(round)}`,
            elapsed_sec: this.safety.elapsedSec(),
          });
        }

        this.history.length = 0;
        this.safety.resetRound();

        const outcome = await this.runSingleRound(round, width, height);
        if (outcome === "stopped" || outcome === "aborted") {
          return;
        }
        if (this.loop.loopMode === "once") {
          return;
        }
        if (this.loop.loopMode === "count" && round >= totalRounds) {
          this.onEvent({
            type: "finished",
            step: this.totalSteps,
            round,
            total_rounds: totalRounds,
            message: `已完成全部 ${totalRounds} 轮循环任务（累计 ${this.totalSteps} 步）`,
            elapsed_sec: this.safety.elapsedSec(),
          });
          return;
        }

        if (this.loop.rotateIpEvery > 0 && round % this.loop.rotateIpEvery === 0) {
          try {
            const rotateMsg = await this.adb.toggleAirplaneMode(this.serial);
            let ip = "未知";
            try {
              ip = await this.adb.getPhonePublicIp(this.serial);
            } catch {
              // ignore
            }
            this.onIpRotate?.(this.serial, ip, true, `第 ${round} 轮后自动换 IP: ${rotateMsg}`);
            this.onEvent({
              type: "status",
              step: this.totalSteps,
              round,
              total_rounds: totalRounds,
              message: `第 ${round} 轮结束，已自动尝试切换出口 IP（当前: ${ip}）`,
              elapsed_sec: this.safety.elapsedSec(),
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.onIpRotate?.(this.serial, "", false, `第 ${round} 轮后自动换 IP 失败: ${msg}`);
            this.onEvent({
              type: "error",
              step: this.totalSteps,
              round,
              total_rounds: totalRounds,
              message: `自动换 IP 失败（将继续下一轮）: ${msg}`,
              elapsed_sec: this.safety.elapsedSec(),
            });
          }
        }

        if (this.loop.roundDelaySec > 0) {
          await this.interruptibleSleep(this.loop.roundDelaySec * 1000);
        }
        round++;
      }

      this.emitInterrupted(round, 0, "用户手动触发了紧急停止。");
    } finally {
      await this.adb.restorePreviousIme?.(this.serial).catch(() => {});
    }
  }
}
