import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import OpenAI from "openai";
import sharp, { type Metadata, type Sharp } from "sharp";

import { ADBController, extractAppPackage, isDeviceDisconnectedError } from "./adb";
import {
  type AgentPersonaRuntimeConfig,
  buildPersonaPromptSection,
  isCommentTypingAction,
} from "./personas";
import {
  computeScreenSignatureFromSharp,
  detectSensitiveReason,
  type SafetyConfig,
  SafetyMonitor,
} from "./safety";
import { buildUiTreeDigest, formatUiTreeForPrompt, parseUiHierarchyXml, type UiNode } from "./ui-tree";
import {
  type AgentMemoryRecord,
  buildMemoryPromptSection,
  extractAccountIdFromUi,
  extractPostFingerprint,
  findMatchingMemory,
  isLikelyCommentInputOverlay,
  isLikelyPostDetailPage,
  normalizeAccountId,
  type PostFingerprint,
} from "./memory";
import { extractOpenAiMessageText } from "./utils";
import {
  extractTaskKeywords,
  hasSearchQuery,
  isScrollableListPage,
  mostlyUnlabeled,
  normalizeTitle,
  pickKeywordCard,
  shouldAttachScreenshot,
} from "./hybrid";
import { locateTemplate } from "./image-locate";
import { describeMacroStep, findMacroNode, isCommentInputNode, type MacroStep } from "./comment-macro";

/** Determines whether the task is a data-collection task that should expose the `collect` action. */
export function isCollectionTask(
  task: string,
  collectFieldSpecs?: CollectFieldSpec[],
  collectFields?: string[],
): boolean {
  if ((collectFieldSpecs && collectFieldSpecs.length > 0) || (collectFields && collectFields.length > 0)) {
    return true;
  }
  return /采集|收集|提取|抓取|爬取|汇总|导出|整理成|写入表格|记录下来|\b(?:collect|scrape|extract|crawl)\b/i.test(
    task,
  );
}

function buildSharedActionRules(isLoop: boolean, allowCollect = true): string {
  const actionList = isLoop
    ? allowCollect
      ? "tap | long_press | swipe | type | launch_app | collect | back | home | wait | finish | abort_loop | take_over"
      : "tap | long_press | swipe | type | launch_app | back | home | wait | finish | abort_loop | take_over"
    : allowCollect
      ? "tap | long_press | swipe | type | launch_app | collect | back | home | wait | finish | take_over"
      : "tap | long_press | swipe | type | launch_app | back | home | wait | finish | take_over";
  const reasonDesc = isLoop
    ? "当 action 为 finish、abort_loop 或 take_over 时说明结果或需要人工介入的原因"
    : "当 action 为 finish 或 take_over 时说明结果或需要人工介入的原因";
  const finishRule = isLoop
    ? "- finish: 当前这一轮已完成，系统会自动进入下一轮（若任务要求本轮结束前退出 App 或返回桌面，请先执行 home 确认回到桌面，再在下一步输出 finish）\n- abort_loop: 仅在发现整体循环任务已彻底无法继续（例如列表已完全刷完/账号异常）时终止全部后续轮次"
    : "- finish: 单次任务已完成（若任务要求退出 App、返回桌面或回到主页后再停止，必须先执行 home 确认回到桌面，再在下一步输出 finish；严禁仍在 App 内就直接 finish）";
  const collectFieldJson = allowCollect
    ? `  "collected": {\n    "说明": "仅 action=collect 时使用；字段名按任务目标自由定义（或传对象数组），同一次任务内请保持字段名一致"\n  },\n`
    : "";
  const collectRuleLine = allowCollect
    ? `- collect: 通用数据采集动作（不限 App、不写死字段）。【控件树直采优先】只要当前已开启控件树且目标文本完整出现在控件树节点中，在列表页采集多条独立卡片时优先传 "element_ids": [编号1, 编号2, ...]（禁止手写大段 collected 正文 JSON），系统将直接从控件树原文无损提取文本、换行与 #标签；但在帖子详情页补充评论/子评论时，请传 "collected": {"comments": [...]} 以便合并到当前帖子（若仍传 element_ids 也会自动归并进当前帖子评论）。仅在未开启控件树（纯图模式）或控件树缺少目标文本时，手写 collected 对象或对象数组 [{...}, {...}]。要求：①同一次任务内保持字段名一致，勿随意改名；②数组字段（如 tags、comments、sub_comments）传 JSON 数组，计数与文本列表分开（勿把评论数放进 comments）；③各字段保持独立，勿把标签/关键词/赞藏评统计拼进正文；④同一条记录跨多屏时支持分屏多次 collect，系统会自动合并去重、不重复计条；不同记录或已完成的条目勿重复采集；⑤严格按原文排版保留换行：原文哪里换行就在 JSON 字符串里写 \\n，原文有空行段落就写 \\n\\n\n`
    : `- 注：当前是非数据采集任务，严禁输出 action="collect"；已评论或已处理的文章会由系统 Memory 自动记录并提示防重，无需通过 collect 记录。\n`;

  return `你只能返回一个合法的 JSON 对象（不要包含多余解释），格式如下：
{
  "thought": "简短说明当前界面状态与下一步意图",
  "action": "${actionList}",
  "element_id": 3,
  "x": 500,
  "y": 500,
  "x2": 500,
  "y2": 200,
  "text": "要输入的文本（仅 action=type 时使用）",
  "post_title": "可选，发表评论时填当前所在文章/视频标题（用于 Memory 防重）",
  "author": "可选，发表评论时填当前文章作者名",
  "account_id": "可选，在「我」/个人主页或账号切换页看到当前登录账号的唯一ID（如小红书号、抖音号、快手号、UID）时填写，用于按账号隔离 Memory",
  "app": "要打开的应用名称或包名（仅 action=launch_app 时使用，如 微信 / 小红书 / 小红书(多开) / com.xingin.xhs#999）",
  "user_id": 0,
${collectFieldJson}  "duration_ms": 400,
  "memory": "可选，简短维护当前跨步任务进度（如：已完成关键词A，当前正在搜关键词B，已评论3篇）",
  "sensitive": false,
  "sensitive_reason": "仅当本步确实触发真实资金交易、不可逆删除数据/账号或密码安全操作时设为 sensitive=true 并填写原因",
  "reason": "${reasonDesc}"
}

动作说明：
- sensitive / sensitive_reason: 语义安全判定。仅当本步将真实执行【支付/付款/转账/下单购买/删除笔记或文件/注销账号/卸载应用/输入密码或验证码/授予高危权限】时设 "sensitive": true 并说明原因；若是搜索关键词、点击搜索框清空按钮(Delete all/清空)、浏览/点赞/收藏标题含敏感词的帖子、滑动或返回，必须保持 "sensitive": false。
- tap: 点击目标（填 element_id 或 x, y；选择控件时请核对 center 与 box 位置及 inner 内部文本，避免误点顶部导航标签栏）
- long_press: 长按目标（填 element_id 或 x, y），duration_ms 默认 800
- swipe: 从 (x, y) 滑动到 (x2, y2)，常用于上滑翻页或返回顶部（刷信息流/短视频上滑时，优先在屏幕偏左下或偏右下安全空白区滑动，如 (200,820)->(220,380) 或 (760,820)->(740,380)；列表逐屏采集翻页时，建议滑动跨度控制在屏高 45%~55%，如 (500,780)->(500,280)，保留少量重叠避免边缘条目漏采，且不要传过小的 duration_ms，留空即可由系统按划屏距离自动放慢并停顿以抑制惯性飞页。起止坐标请避开屏幕边缘手势区，y 尽量在 80~900、x 在 60~940 之间，且滑动距离应达到屏幕高度 25% 以上）
- type: 在当前已聚焦的输入框输入 text（若屏幕底部已弹出输入法/ADB Keyboard，说明输入框已聚焦，请直接执行 type，不要反复 tap 输入框；若还未聚焦，也可直接在 type 中附带 element_id 或 x, y 一步点击聚焦并输入；但对于抖音/小红书等评论区点击后会弹出新输入面板的占位框，建议先 tap 展开输入面板，确认真实输入框弹出后再 type；若评论输入框中已存在挂载的商品标签（如「#...」）、@提及或话题标签，严禁传 "clear": true，也不要再 tap 该输入框，直接传 "clear": false 追加输入评论内容即可，否则会清空已挂载的商品；仅当搜索框或普通输入框有需要替换的旧文本时，才传 "clear": true；若输入搜索词后需立即回车提交搜索，可传 "submit": true 一步完成；若未传 submit 或未触发回车发送，输入后必须再点击「发送」按钮，严禁仅凭“输入框显示/恢复默认占位符（如‘爱评论的人，运气不会差’‘说点什么’）”就误判评论已发送而直接关闭评论区）
- launch_app: 直接按应用名称或包名拉起 App（如 "微信"、"抖音"、"小红书"、"com.android.settings"），比回桌面翻页找图标更快；若任务需要打开「多开/分身/第二个」应用，可传 app="小红书(多开)" 或 "小红书#999" 或配合 "user_id": 999；若提示未找到或未打开预期分身，再改用回桌面点击带分身角标的图标
${collectRuleLine}- back: 按系统返回键
- home: 回到手机桌面
- wait: 等待页面加载或停留观看当前内容（默认 2000ms，可通过 duration_ms 指定 300~60000ms）
${finishRule}
- take_over: 遇到验证码、人脸识别、登录密码、支付确认等需要人工接管的情况

通用自检与纠错原则（适用于任何 App 与任务）：
1. 动手前先确认「我在哪」：每步先根据截图/控件树判断当前所处的页面与范围（如首页、个人主页、设置页、弹窗、抽屉、某个详情页），再判断它是否符合任务目标所需的页面。同名控件在不同页面作用域可能完全不同（例如「个人主页」里的搜索框通常只搜自己的内容，其占位符常含「我的/my」字样；全局搜索应从首页/发现页进入），不要看到同类控件就直接使用。
2. 动作没有产生预期变化就要怀疑前提：若同一目标连续 2 次尝试（即使换了输入或点击方式）仍无进展（页面无变化、结果区空白、无响应），不要继续在同一页面换花样重试，应立即停下来反思：是不是页面/入口选错了、被弹窗或浮层遮挡、焦点不对、控件范围不对？然后退回上一级或回到应用主入口（back、点底部导航「首页」等）重新选择正确入口再做。
3. 误入非目标页面（侧边抽屉、个人页、设置页、广告页等）时，先回到目标起点页，再继续任务；不要在错误页面上硬做。
4. 严禁无限重复：同一类失败动作累计 3 次后必须换一种本质不同的路径（不同入口、不同控件、不同流程）；换路径仍失败且无法自行判断，再用 take_over 并在 reason 中说明已尝试的路径与卡点。
5. 外部干扰（来电、通知浮窗、系统弹窗）：先判断能否在不涉及用户隐私决策的前提下安全处理（如收起通知）；来电接听/挂断等个人决策不要代操作，使用 take_over。
6. 时长与步数收尾：若任务指定了运行时长、执行步数或「退出 App / 返回桌面后停止」，请对照提示词中的「已运行时间」与「当前步数」，临近或达到目标时先执行 home 返回桌面，再在下一步输出 finish。
7. 多阶段顺序任务勿抢跑：若任务要求「先打开 A 查看完整内容，再去 B 操作」，必须先点进目标会话/页面并滑动确认已读到完整信息后，才允许 launch_app 切换到 B；刚提交搜索且结果列表尚未加载时，应先 wait 等待加载，严禁跳过未读内容直接切走。
8. 调研/比价/筛选类任务重在进详情核实（即使用户未写明步骤）：当任务包含「对比、筛选、选质量好/性价比高/有优势/最合适」等目标时，严禁仅凭搜索列表卡片的标题、外显标价或销量角标就草率 finish。应点进有代表性的候选详情页核实真实规格/SKU价格/参数与评论反馈，若任务要求多形式搜索还应实际切换关键词、排序或筛选条件后再汇总。
`;
}

/** Builds the system prompt tailored to UI-tree mode, loop mode, and collection capability. */
export function buildSystemPrompt(useUiTree: boolean, isLoop: boolean, allowCollect = true): string {
  const rules = buildSharedActionRules(isLoop, allowCollect);
  if (useUiTree) {
    return `你是一个专业的 Android 手机自动化助手。你会同时收到：
1. 手机当前屏幕画面；
2. 当前界面的 Android 控件树列表（由 UIAutomator 提取，带编号 [1]、[2]... 与归一化中心坐标）。

坐标与定位规范：
- 优先查看「控件树」中是否存在目标按钮/输入框：如果存在，可在 tap / long_press 中直接返回 "element_id": 编号（会精确点击控件中心像素，最稳定）；
- 如果界面是游戏、自绘 Canvas、部分 WebView 或控件树为空（0 节点）/未列出目标元素，请结合截图使用 **0 到 1000 的归一化整数坐标** (x, y)，其中 (0, 0) 为左上角，(1000, 1000) 为右下角，并避开屏幕最边缘无效区域。

${rules}`;
  }
  return `你是一个专业的 Android 手机自动化助手。你会收到手机当前屏幕画面。

坐标与定位规范：
- 当前为纯视觉极速模式（未提取控件树），请直接根据截图使用 **0 到 1000 的归一化整数坐标** (x, y) 精准定位按钮、输入框与卡片，其中 (0, 0) 为左上角，(1000, 1000) 为右下角，并避开屏幕最边缘无效区域；不要填写 element_id。

${rules}`;
}

/** Detects whether a base URL targets Alibaba Cloud DashScope's OpenAI-compatible endpoint. */
export function isDashScopeEndpoint(baseUrl: string): boolean {
  const raw = baseUrl.trim();
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "dashscope.aliyuncs.com" || host === "dashscope-intl.aliyuncs.com" || host.endsWith(".dashscope.aliyuncs.com");
  } catch {
    return /dashscope(?:-intl)?\.aliyuncs\.com/i.test(raw);
  }
}

const DASHSCOPE_THINKING_BUDGETS: Record<Exclude<ReasoningEffortLevel, "" | "none">, number> = {
  low: 512,
  medium: 2048,
  high: 4096,
};

/** Maps unified reasoningEffort to provider-specific request parameters (e.g. DashScope enable_thinking). */
export function buildReasoningRequestParams(
  baseUrl: string,
  reasoningEffort?: ReasoningEffortLevel,
): Record<string, unknown> {
  if (!reasoningEffort) return {};
  if (isDashScopeEndpoint(baseUrl)) {
    if (reasoningEffort === "none") {
      return { enable_thinking: false };
    }
    return {
      enable_thinking: true,
      thinking_budget: DASHSCOPE_THINKING_BUDGETS[reasoningEffort],
    };
  }
  return { reasoning_effort: reasoningEffort };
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

export interface ActionPayload {
  thought?: string;
  action: string;
  element_id?: number;
  element_ids?: number[];
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  text?: string;
  clear?: boolean;
  submit?: boolean;
  memory?: string;
  account_id?: string;
  post_title?: string;
  author?: string;
  app?: string;
  app_name?: string;
  package?: string;
  package_name?: string;
  user_id?: number;
  collected?: CollectedPostPayload;
  comment_used?: boolean;
  library_item_id?: number;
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

export interface CollectFieldSpec {
  key: string;
  label: string;
}

export interface AgentRunnerExtras {
  controlBridge?: AgentControlBridge;
  vlmMaxSide?: number;
  /** 混合模式：规则预筛卡片/自动下滑 + 控件树健康时省略截图。默认开启。 */
  hybridMode?: boolean;
  /** 启动评论任务时自动把固定配图推送到手机相册首位。 */
  autoPushCommentImage?: boolean;
  preferredAppUser?: number | null;
  memoryEnabled?: boolean;
  accountId?: string;
  loadMemoriesForAccount?: (accountId: string) => AgentMemoryRecord[];
  reasoningEffort?: ReasoningEffortLevel;
  personaConfig?: AgentPersonaRuntimeConfig;
  collectFields?: string[];
  collectFieldSpecs?: CollectFieldSpec[];
  onCollect?: (
    payload: CollectedPostPayload,
    meta: { round: number; step: number; previousPayload?: CollectedPostPayload; recordId?: number },
  ) => number | { id?: number } | void;
  initialMemories?: AgentMemoryRecord[];
  onRecordMemory?: (record: Omit<AgentMemoryRecord, "id" | "created_at">) => void;
  scheduleVlmCall?: <T>(fn: () => Promise<T>, signal: AbortSignal) => Promise<T>;
  onLlmUsage?: (u: {
    ok: boolean;
    req_bytes: number;
    resp_bytes: number;
    prompt_tokens: number;
    completion_tokens: number;
  }) => void;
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

function isPlaceholderFieldText(text: string): boolean {
  return /^(?:无|暂无|没有|未显示|未展示|none|null|n\/a|-+|—+|无#?话题标签)$/i.test(text.trim());
}

/** Losslessly preserves original line breaks and paragraph spacing without rewriting content. */
export function formatCollectedTextForStorage(raw: string): string {
  if (!raw) return "";
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\n{4,}/g, "\n\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
  return normalized;
}

function cleanNonPlaceholderText(val: unknown): string {
  const text = cleanFieldText(val);
  return isPlaceholderFieldText(text) ? "" : text;
}

function formatStructuredArrayItem(item: unknown): string {
  if (item && typeof item === "object" && !Array.isArray(item)) {
    const obj = item as Record<string, unknown>;
    const author = cleanFieldText(obj.author ?? obj.user ?? obj.nickname ?? obj["作者"] ?? obj["用户"]);
    const body = cleanFieldText(obj.content ?? obj.text ?? obj.comment ?? obj.message ?? obj["内容"] ?? obj["评论"]);
    const likes = cleanFieldText(obj.likes ?? obj["赞"] ?? obj["点赞"]);
    if (body || author) {
      const prefix = author ? `${author}：` : "";
      const suffix = likes && likes !== "0" ? `（赞${likes}）` : "";
      return `${prefix}${body}${suffix}`.trim();
    }
    try {
      return JSON.stringify(obj);
    } catch {
      return "";
    }
  }
  return cleanFieldText(item);
}

function cleanStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((item) => formatStructuredArrayItem(item)).filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function splitTagToken(raw: string): string[] {
  const trimmed = cleanFieldText(raw);
  if (!trimmed || isPlaceholderFieldText(trimmed)) return [];
  const parts = trimmed
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    if (isPlaceholderFieldText(part)) continue;
    // Split multi-hashtag chunks such as "#实习备案 #虚假实习 #专升本" or "#实习#大学生".
    const hashMatches = part.match(/#[^\s#]+/g);
    if (hashMatches && hashMatches.length > 1) {
      for (const tag of hashMatches) {
        if (!isPlaceholderFieldText(tag)) out.push(tag);
      }
      continue;
    }
    out.push(part);
  }
  return out;
}

function cleanTagArray(val: unknown): string[] {
  const rawList = Array.isArray(val) ? val : typeof val === "string" ? [val] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    for (const tag of splitTagToken(String(item ?? ""))) {
      if (!seen.has(tag)) {
        seen.add(tag);
        out.push(tag);
      }
    }
  }
  return out;
}

function extractTrailingCommentCount(commentText: string): string {
  const trimmed = commentText.trim();
  const match = trimmed.match(/^(?:评论[:：\s]*)?(\d+(?:\.\d+)?[wWkK万千+]?)(?:\s*条?评论)?$/);
  return match?.[1] ?? "";
}

function extractInlineHashtags(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const tag = `#${m[1]}`;
    if (!seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

const COLLECT_STANDARD_KEYS = new Set([
  "title",
  "headline",
  "标题",
  "笔记标题",
  "文章标题",
  "author",
  "nickname",
  "user",
  "作者",
  "作者昵称",
  "发布者",
  "博主",
  "content",
  "body",
  "desc",
  "text",
  "正文",
  "正文内容",
  "发帖正文",
  "发帖正文内容",
  "帖子正文",
  "内容",
  "tags",
  "topics",
  "topic_tags",
  "hashtags",
  "话题标签",
  "标签",
  "话题",
  "likes",
  "like_count",
  "likes_count",
  "点赞数",
  "点赞",
  "collects",
  "collect_count",
  "collects_count",
  "favorites",
  "收藏数",
  "收藏",
  "comments_count",
  "comment_count",
  "comments_num",
  "评论数",
  "评论数量",
  "publish_info",
  "publish_time",
  "post_time",
  "time",
  "location",
  "发布时间",
  "发布信息",
  "keyword",
  "search_keyword",
  "query",
  "channel",
  "关键词",
  "搜索关键词",
  "当前搜索关键词",
  "note_type",
  "type",
  "笔记类型",
  "内容类型",
  "comments",
  "精选评论",
  "评论列表",
  "热评",
  "评论",
  "app_package",
]);

const CANONICAL_COLLECT_KEYS = new Set([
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
export function normalizeCollectedPayload(
  raw: unknown,
  currentApp?: string,
  allowedSpecs?: CollectFieldSpec[],
): CollectedPostPayload | null {
  let rawObj: Record<string, unknown> | null =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (rawObj && typeof rawObj.collected === "string" && rawObj.collected.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(rawObj.collected) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        rawObj = { ...rawObj, collected: parsed };
      }
    } catch {
      // ignore malformed stringified collected
    }
  }
  const hasCollectedObj =
    rawObj &&
    rawObj.collected &&
    typeof rawObj.collected === "object";
  const rawSrc = rawObj
    ? hasCollectedObj
      ? (rawObj.collected as Record<string, unknown>)
      : rawObj
    : null;
  if (!rawSrc) return null;

  let src = rawSrc;
  const specList = allowedSpecs && allowedSpecs.length > 0 ? allowedSpecs : null;
  if (specList) {
    const labelOrKeyToKey = new Map<string, string>();
    for (const spec of specList) {
      labelOrKeyToKey.set(spec.key.toLowerCase(), spec.key);
      if (spec.label) {
        labelOrKeyToKey.set(spec.label.trim().toLowerCase(), spec.key);
      }
    }
    const remapped: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawSrc)) {
      const mapped = labelOrKeyToKey.get(k.trim().toLowerCase());
      const targetKey = mapped ?? k;
      if (!(targetKey in remapped) || remapped[targetKey] === undefined || remapped[targetKey] === null || remapped[targetKey] === "") {
        remapped[targetKey] = v;
      }
    }
    src = remapped;
  }

  const title = cleanNonPlaceholderText(src.title ?? src.headline ?? src["标题"] ?? src["笔记标题"] ?? src["文章标题"]);
  const author = cleanNonPlaceholderText(
    src.author ?? src.nickname ?? src.user ?? src["作者"] ?? src["作者昵称"] ?? src["发布者"] ?? src["博主"],
  );
  let content = cleanNonPlaceholderText(
    src.content ??
      src.body ??
      src.desc ??
      src["正文"] ??
      src["正文内容"] ??
      src["发帖正文"] ??
      src["发帖正文内容"] ??
      src["帖子正文"] ??
      src["内容"] ??
      (hasCollectedObj ? src.text : undefined),
  );
  let tags = cleanTagArray(src.tags ?? src.topics ?? src.topic_tags ?? src.hashtags ?? src["话题标签"] ?? src["标签"] ?? src["话题"]);
  let likes = cleanNonPlaceholderText(src.likes ?? src.like_count ?? src.likes_count ?? src["点赞数"] ?? src["点赞"]);
  let collects = cleanNonPlaceholderText(
    src.collects ?? src.collect_count ?? src.collects_count ?? src.favorites ?? src["收藏数"] ?? src["收藏"],
  );
  let comments_count = cleanNonPlaceholderText(
    src.comments_count ?? src.comment_count ?? src.comments_num ?? src["评论数"] ?? src["评论数量"],
  );
  const publish_info = cleanNonPlaceholderText(
    src.publish_info ?? src.publish_time ?? src.post_time ?? src.time ?? src.location ?? src["发布时间"] ?? src["发布信息"],
  );
  let keyword = cleanNonPlaceholderText(
    src.keyword ?? src.search_keyword ?? src.query ?? src.channel ?? src["关键词"] ?? src["搜索关键词"] ?? src["当前搜索关键词"],
  );
  const note_type = cleanNonPlaceholderText(src.note_type ?? src.type ?? src["笔记类型"] ?? src["内容类型"]);
  let comments = cleanStringArray(src.comments ?? src["精选评论"] ?? src["评论列表"] ?? src["热评"] ?? src["评论"]).filter(
    (c) => !isPlaceholderFieldText(c),
  );
  const app_package = cleanNonPlaceholderText(src.app_package) || extractAppPackage(currentApp ?? "");

  // Rescue comment counts mistakenly placed in `comments` (e.g. `comments: ["218"]`).
  if (!comments_count && comments.length === 1) {
    const rescuedCount = extractTrailingCommentCount(comments[0]!);
    if (rescuedCount) {
      comments_count = rescuedCount;
      comments = [];
    }
  }

  // Strip accidentally appended structured summary trailer from `content` if present.
  const summaryIdx = content.search(/[；;]\s*(?:话题标签|当前搜索关键词)：/);
  if (summaryIdx > 0) {
    const trailer = content.slice(summaryIdx);
    if (!keyword) {
      const kwMatch = trailer.match(/当前搜索关键词[:：]\s*([^；;\n]+)/);
      if (kwMatch?.[1]) keyword = kwMatch[1].trim();
    }
    if (!likes) {
      const likeMatch = trailer.match(/点赞\s*(\d+(?:\.\d+)?[wWkK万千+]?)/);
      if (likeMatch?.[1]) likes = likeMatch[1];
    }
    if (!collects) {
      const favMatch = trailer.match(/收藏\s*(\d+(?:\.\d+)?[wWkK万千+]?)/);
      if (favMatch?.[1]) collects = favMatch[1];
    }
    if (!comments_count) {
      const cmtMatch = trailer.match(/评论\s*(\d+(?:\.\d+)?[wWkK万千+]?)/);
      if (cmtMatch?.[1]) comments_count = cmtMatch[1];
    }
    content = content.slice(0, summaryIdx).trim();
  }

  if (tags.length === 0 && content) {
    tags = extractInlineHashtags(content);
  }
  if (content) {
    content = formatCollectedTextForStorage(content);
  }
  comments = comments.map((c) => formatCollectedTextForStorage(c)).filter(Boolean);

  const explicitNonCanonicalKeys = new Set(
    (specList ?? []).map((s) => s.key).filter((k) => !CANONICAL_COLLECT_KEYS.has(k)),
  );
  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (
      (COLLECT_STANDARD_KEYS.has(k) && !explicitNonCanonicalKeys.has(k)) ||
      (!hasCollectedObj && ACTION_ENVELOPE_KEYS.has(k))
    ) {
      continue;
    }
    if (Array.isArray(v)) {
      const arr = cleanStringArray(v)
        .map((item) => formatCollectedTextForStorage(item))
        .filter(Boolean);
      if (arr.length) extras[k] = arr;
    } else if (v && typeof v === "object") {
      const serialized = JSON.stringify(v);
      if (serialized && serialized !== "{}") extras[k] = serialized;
    } else {
      const txt = formatCollectedTextForStorage(cleanFieldText(v));
      if (txt && !isPlaceholderFieldText(txt)) extras[k] = txt;
    }
  }

  if (!title && !content && !author && comments.length === 0 && Object.keys(extras).length === 0) {
    return null;
  }

  const normalized: CollectedPostPayload = {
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

  if (!specList) {
    return normalized;
  }

  const allowedKeySet = new Set(specList.map((s) => s.key));
  const restricted: CollectedPostPayload = {};
  for (const [k, v] of Object.entries(normalized)) {
    if (k === "app_package" || allowedKeySet.has(k)) {
      restricted[k] = v;
    }
  }
  const hasBusinessValue = Object.keys(restricted).some((k) => k !== "app_package");
  return hasBusinessValue ? restricted : null;
}

const DEDUP_META_KEYS = new Set([
  "app_package",
  "keyword",
  "note_type",
  "publish_info",
  "likes",
  "collects",
  "comments_count",
]);
const CUSTOM_ANCHOR_KEY_RE =
  /(?:^|_)(title|name|subject|heading|headline|question|topic|summary|body|desc|description|text|sku|id|code)$/i;

/** Computes a stable per-run deduplication key for a normalized collected record. */
export function getCollectedDedupKey(item: CollectedPostPayload): string {
  const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const app = norm(item.app_package);
  const title = norm(item.title);
  const author = norm(item.author);
  const content = norm(item.content);
  if (title && author) return `ta:${app}|${title}|${author}`;
  if (title && content) return `tc:${app}|${title}|${content.slice(0, 60)}`;
  if (content) return `c:${app}|${content.slice(0, 80)}`;
  const entity = norm(item.shop ?? item.name ?? item.device_model ?? item.item_name ?? item.song_name);
  if (entity) return `ent:${app}|${entity}`;

  // Custom-schema fallback: anchor on semantic identifier/title/body keys or descriptive text (>= 12 chars)
  // so enriching extra fields on a later swipe merges in place instead of creating duplicate rows.
  let bestAnchor: { key: string; val: string; priority: number } | null = null;
  for (const [k, rawVal] of Object.entries(item)) {
    if (DEDUP_META_KEYS.has(k) || typeof rawVal !== "string") continue;
    const val = norm(rawVal);
    if (!val) continue;
    const isSemanticKey = CUSTOM_ANCHOR_KEY_RE.test(k);
    if (!isSemanticKey && val.length < 12) continue;
    const priority = isSemanticKey ? 2 : 1;
    if (
      !bestAnchor ||
      priority > bestAnchor.priority ||
      (priority === bestAnchor.priority &&
        (val.length > bestAnchor.val.length || (val.length === bestAnchor.val.length && k < bestAnchor.key)))
    ) {
      bestAnchor = { key: k, val, priority };
    }
  }
  if (bestAnchor) {
    return `custom:${app}|${bestAnchor.key}=${bestAnchor.val.slice(0, 80)}`;
  }

  const sortedEntries = Object.entries(item)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => [k, Array.isArray(v) ? v : norm(v)]);
  return `raw:${JSON.stringify(sortedEntries)}`;
}

/** Merges newly collected fields (including arbitrary custom fields) into an existing record. */
export function mergeCollectedPayloads(
  existing: CollectedPostPayload,
  incoming: CollectedPostPayload,
): { merged: CollectedPostPayload; changed: boolean } {
  const merged: CollectedPostPayload = { ...existing };
  let changed = false;

  const preferRicherText = (key: "title" | "author" | "content" | "keyword" | "note_type" | "publish_info" | "app_package") => {
    const oldVal = cleanFieldText(existing[key]);
    const newVal = cleanFieldText(incoming[key]);
    if (!newVal) return;
    if (!oldVal || (key === "content" && newVal.length > oldVal.length + 5)) {
      if (newVal !== oldVal) {
        merged[key] = newVal;
        changed = true;
      }
    }
  };

  for (const k of ["title", "author", "content", "keyword"] as const) {
    preferRicherText(k);
  }
  for (const k of ["note_type", "publish_info", "app_package"] as const) {
    const oldVal = cleanFieldText(existing[k]);
    const newVal = cleanFieldText(incoming[k]);
    if (newVal && newVal !== oldVal) {
      merged[k] = newVal;
      changed = true;
    }
  }
  for (const k of ["likes", "collects", "comments_count"] as const) {
    const oldVal = cleanFieldText(existing[k]);
    const newVal = cleanFieldText(incoming[k]);
    if (newVal && newVal !== oldVal) {
      merged[k] = newVal;
      changed = true;
    }
  }
  for (const arrKey of ["tags", "comments", "sub_comments"] as const) {
    const oldArr = Array.isArray(existing[arrKey]) ? existing[arrKey] : [];
    const newArr = Array.isArray(incoming[arrKey]) ? incoming[arrKey] : [];
    if (newArr.length > 0) {
      const union = Array.from(new Set([...oldArr.map(String), ...newArr.map(String)]));
      if (union.length > oldArr.length) {
        merged[arrKey] = union;
        changed = true;
      }
    }
  }

  const handledKeys = new Set([
    "title",
    "author",
    "content",
    "keyword",
    "note_type",
    "publish_info",
    "app_package",
    "likes",
    "collects",
    "comments_count",
    "tags",
    "comments",
    "sub_comments",
  ]);
  for (const [k, v] of Object.entries(incoming)) {
    if (handledKeys.has(k) || v === undefined || v === null) continue;
    const oldV = existing[k];
    if (Array.isArray(v)) {
      const oldArr = Array.isArray(oldV) ? oldV.map(String) : [];
      const union = Array.from(new Set([...oldArr, ...v.map(String)]));
      if (union.length > oldArr.length) {
        merged[k] = union;
        changed = true;
      }
      continue;
    }
    const newText = cleanFieldText(v);
    if (!newText) continue;
    const oldText = cleanFieldText(oldV);
    if (!oldText || (newText !== oldText && (newText.length >= oldText.length || /analysis|summary|comment|reply/i.test(k)))) {
      merged[k] = newText;
      changed = true;
    }
  }
  return { merged, changed };
}

/** Normalizes single-object or array `collect` payloads into one or more structured items. */
export function normalizeCollectedPayloads(
  raw: unknown,
  currentApp?: string,
  allowedSpecs?: CollectFieldSpec[],
): CollectedPostPayload[] {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    let collectedVal: unknown = obj.collected;
    if (typeof collectedVal === "string" && (collectedVal.trim().startsWith("[") || collectedVal.trim().startsWith("{"))) {
      try {
        collectedVal = JSON.parse(collectedVal);
      } catch {
        // ignore
      }
    }
    const listCandidate = Array.isArray(collectedVal)
      ? collectedVal
      : Array.isArray(obj.items)
        ? obj.items
        : null;
    if (listCandidate) {
      return listCandidate
        .map((item) => normalizeCollectedPayload(item, currentApp, allowedSpecs))
        .filter((item): item is CollectedPostPayload => item !== null);
    }
  }
  const single = normalizeCollectedPayload(raw, currentApp, allowedSpecs);
  return single ? [single] : [];
}

const KNOWN_CN_TO_EN_KEY: Record<string, string> = {
  关键词: "keyword",
  搜索关键词: "keyword",
  当前搜索关键词: "keyword",
  类型: "note_type",
  笔记类型: "note_type",
  标题: "title",
  笔记标题: "title",
  文章标题: "title",
  作者: "author",
  作者昵称: "author",
  发布者: "author",
  博主: "author",
  正文: "content",
  正文内容: "content",
  发帖正文: "content",
  发帖正文内容: "content",
  内容: "content",
  话题标签: "tags",
  标签: "tags",
  点赞: "likes",
  点赞数: "likes",
  收藏: "collects",
  收藏数: "collects",
  评论数: "comments_count",
  评论数量: "comments_count",
  发布时间: "publish_info",
  补充信息: "publish_info",
  精选评论: "comments",
  评论列表: "comments",
  地区: "region",
  价格: "price",
  商品名称: "product_name",
  商品名: "product_name",
  店铺: "shop_name",
  店铺名称: "shop_name",
  销量: "sales",
  评分: "rating",
  成色: "condition",
};

export function normalizeCollectFieldSpecs(raw: unknown): CollectFieldSpec[] {
  const rawItems: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，、;\n]+/)
      : [];
  const seen = new Set<string>();
  const out: CollectFieldSpec[] = [];

  for (const entry of rawItems) {
    let rawKey = "";
    let rawLabel = "";
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const obj = entry as Record<string, unknown>;
      rawKey = String(obj.key ?? "").trim();
      rawLabel = String(obj.label ?? "").trim();
    } else if (typeof entry === "string") {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const sepMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*[:=：]\s*(.+)$/);
      if (sepMatch) {
        rawKey = sepMatch[1]!.trim();
        rawLabel = sepMatch[2]!.trim();
      } else {
        rawKey = trimmed;
        rawLabel = trimmed;
      }
    }
    let key = rawKey.replace(/\s+/g, "_");
    const label = rawLabel || key;
    if (!key && label) {
      key = KNOWN_CN_TO_EN_KEY[label] ?? label.replace(/\s+/g, "_");
    } else if (key === label && KNOWN_CN_TO_EN_KEY[key]) {
      key = KNOWN_CN_TO_EN_KEY[key]!;
    }
    if (!key) continue;
    const dedupKey = key.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({ key, label: label || key });
    if (out.length >= 30) break;
  }
  return out;
}

export function normalizeCollectFields(raw: unknown): string[] {
  const tokens = Array.isArray(raw)
    ? raw.flatMap((item) => String(item ?? "").split(/[,，、;\n]+/))
    : typeof raw === "string"
      ? raw.split(/[,，、;\n]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of tokens) {
    const clean = token.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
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

function parsePositiveCount(raw?: string): number {
  const text = String(raw ?? "").trim().replace(/[,，\s+]/g, "");
  if (!text) return 0;
  const match = text.match(/^(\d+(?:\.\d+)?)(万|w|k|千)?$/i);
  if (!match) return 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const unit = (match[2] ?? "").toLowerCase();
  if (unit === "万" || unit === "w") return Math.round(num * 10000);
  if (unit === "k" || unit === "千") return Math.round(num * 1000);
  return Math.round(num);
}

function shouldAttachToActiveCollected(
  active: CollectedPostPayload,
  incoming: CollectedPostPayload,
): boolean {
  const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const activeTitle = norm(active.title);
  const incomingTitle = norm(incoming.title);
  const activeAuthor = norm(active.author);
  const incomingAuthor = norm(incoming.author);

  if (activeTitle && incomingTitle && activeTitle !== incomingTitle) {
    const minLen = Math.min(activeTitle.length, incomingTitle.length);
    const overlaps = minLen >= 4 && (activeTitle.includes(incomingTitle) || incomingTitle.includes(activeTitle));
    if (!overlaps) return false;
  }
  if (activeAuthor && incomingAuthor && activeAuthor !== incomingAuthor) {
    return false;
  }
  const activeContent = norm(active.content);
  const incomingContent = norm(incoming.content);
  if (activeContent.length >= 10 && incomingContent.length >= 10) {
    const contentOverlaps =
      activeContent.includes(incomingContent) ||
      incomingContent.includes(activeContent) ||
      activeContent.slice(0, 20) === incomingContent.slice(0, 20);
    if (!contentOverlaps) {
      return false;
    }
  }

  if (incomingTitle && activeTitle) {
    const minLen = Math.min(activeTitle.length, incomingTitle.length);
    if (
      activeTitle === incomingTitle ||
      (minLen >= 4 && (activeTitle.includes(incomingTitle) || incomingTitle.includes(activeTitle)))
    ) {
      return true;
    }
  }
  if (incomingAuthor && activeAuthor && incomingAuthor === activeAuthor && !incomingTitle) {
    return true;
  }
  for (const entKey of ["shop", "name", "device_model", "item_name", "song_name"] as const) {
    const aEnt = norm(active[entKey]);
    const iEnt = norm(incoming[entKey]);
    if (aEnt && iEnt && aEnt === iEnt) {
      return true;
    }
  }

  const hasIncomingComments =
    (Array.isArray(incoming.comments) && incoming.comments.length > 0) ||
    (Array.isArray(incoming.sub_comments) && incoming.sub_comments.length > 0) ||
    Boolean(cleanFieldText(incoming.sub_comments));
  const fillsMissingField = Object.entries(incoming).some(([k, v]) => {
    if (k === "app_package" || k === "keyword" || v === undefined || v === null) return false;
    if (Array.isArray(v)) return v.length > 0 && (!Array.isArray(active[k]) || (active[k] as unknown[]).length === 0);
    return Boolean(cleanFieldText(v)) && !cleanFieldText(active[k]);
  });
  if ((hasIncomingComments || fillsMissingField) && (!incomingTitle || !incomingAuthor)) {
    return true;
  }

  // Also attach if incoming is a strict subset of already-collected scalar fields on the active record
  const scalarEntries = Object.entries(incoming).filter(
    ([k, v]) => k !== "app_package" && !Array.isArray(v) && Boolean(cleanFieldText(v)),
  );
  if (
    scalarEntries.length > 0 &&
    scalarEntries.every(([k, v]) => norm(active[k]) !== "" && norm(active[k]) === norm(v))
  ) {
    return true;
  }
  return false;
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

function buildTapMarkerSvg(
  width: number,
  height: number,
  nx: number,
  ny: number,
): Buffer {
  const cx = Math.min(width - 1, Math.max(0, Math.round((nx / 1000) * width)));
  const cy = Math.min(height - 1, Math.max(0, Math.round((ny / 1000) * height)));
  const r = Math.max(8, Math.round(Math.min(width, height) * 0.022));
  const arm = r + 5;
  const x1 = Math.max(0, cx - arm);
  const x2 = Math.min(width - 1, cx + arm);
  const y1 = Math.max(0, cy - arm);
  const y2 = Math.min(height - 1, cy + arm);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#ff2d55" stroke-width="2.5"/>` +
    `<circle cx="${cx}" cy="${cy}" r="3" fill="#ff2d55"/>` +
    `<line x1="${x1}" y1="${cy}" x2="${x2}" y2="${cy}" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.9"/>` +
    `<line x1="${cx}" y1="${y1}" x2="${cx}" y2="${y2}" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.9"/>` +
    `</svg>`;
  return Buffer.from(svg, "utf8");
}

async function encodeSharpForVlm(
  img: Sharp,
  meta: Metadata | null,
  maxSide = 1080,
  lastTapNorm: { nx: number; ny: number } | null = null,
): Promise<string> {
  const w = meta?.width ?? 1080;
  const h = meta?.height ?? 1920;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  let pipeline = scale < 1 ? img.resize(outW, outH) : img;
  if (lastTapNorm) {
    pipeline = pipeline.composite([
      { input: buildTapMarkerSvg(outW, outH, lastTapNorm.nx, lastTapNorm.ny), top: 0, left: 0 },
    ]);
  }
  const jpeg = await pipeline.jpeg({ quality: 82 }).toBuffer();
  return jpeg.toString("base64");
}

export async function encodeScreenshotForVlm(
  pngBytes: Buffer,
  maxSide = 1080,
  lastTapNorm: { nx: number; ny: number } | null = null,
): Promise<string> {
  const img = sharp(pngBytes);
  const meta = await img.metadata();
  return encodeSharpForVlm(img, meta, maxSide, lastTapNorm);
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

function pixelToNorm1000(px: number, dim: number): number {
  return Math.min(1000, Math.max(0, Math.round((px / Math.max(1, dim)) * 1000)));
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
  if (Math.hypot(dx, dy) < 260) {
    const minSpan = 380;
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
 * automatically cools down periodically to re-probe, and resets when switching apps.
 */
export class UiTreeCircuitBreaker {
  private missStreak = 0;
  private suspended = false;
  private skippedSinceSuspend = 0;
  private forceProbeNext = false;
  private lastAppPkg = "";

  constructor(
    private readonly missThreshold = 2,
    private readonly cooldownSteps = 8,
  ) {}

  reset(): void {
    this.missStreak = 0;
    this.suspended = false;
    this.skippedSinceSuspend = 0;
    this.forceProbeNext = false;
    this.lastAppPkg = "";
  }

  isSuspended(): boolean {
    return this.suspended;
  }

  requestProbeOnce(): void {
    if (this.suspended) {
      this.forceProbeNext = true;
    }
  }

  shouldFetch(currentApp: string): { fetch: boolean; appSwitched: boolean } {
    const pkg = extractAppPackage(currentApp);
    let appSwitched = false;
    if (pkg) {
      if (this.lastAppPkg && pkg !== this.lastAppPkg) {
        this.missStreak = 0;
        this.suspended = false;
        this.skippedSinceSuspend = 0;
        this.forceProbeNext = false;
        appSwitched = true;
      }
      this.lastAppPkg = pkg;
    }
    if (!this.suspended) {
      return { fetch: true, appSwitched };
    }
    if (this.forceProbeNext) {
      this.forceProbeNext = false;
      this.skippedSinceSuspend = 0;
      return { fetch: true, appSwitched };
    }
    if (this.cooldownSteps > 0) {
      this.skippedSinceSuspend += 1;
      if (this.skippedSinceSuspend > this.cooldownSteps) {
        this.skippedSinceSuspend = 0;
        return { fetch: true, appSwitched };
      }
    }
    return { fetch: false, appSwitched };
  }

  recordResult(nodeCount: number): { justSuspended: boolean } {
    if (nodeCount > 0) {
      this.missStreak = 0;
      this.suspended = false;
      this.skippedSinceSuspend = 0;
      return { justSuspended: false };
    }
    this.missStreak += 1;
    if (this.missStreak >= this.missThreshold) {
      const newlySuspended = !this.suspended;
      this.suspended = true;
      this.skippedSinceSuspend = 0;
      return { justSuspended: newlySuspended };
    }
    return { justSuspended: false };
  }
}

export interface TaskStopDirective {
  /** Parsed target runtime duration in seconds when explicitly stated as a stop/run duration. */
  targetDurationSec?: number;
  /** Parsed target step count when explicitly stated in the task prompt. */
  targetSteps?: number;
  /** Whether the task asks to exit the app / return to the home screen before stopping. */
  returnHomeOnFinish: boolean;
}

/** Formats a duration in seconds into a concise human-readable Chinese label. */
export function formatDurationLabel(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  if (sec < 60) return `${sec}秒`;
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}小时`);
  if (minutes > 0) parts.push(`${minutes}分`);
  if (remSec > 0 && hours === 0) parts.push(`${remSec}秒`);
  return parts.join("");
}

function durationUnitToSeconds(unit: string): number {
  const u = unit.toLowerCase();
  if (u.startsWith("小时") || u === "h" || u.startsWith("hr") || u.startsWith("hour")) return 3600;
  if (u.startsWith("分") || u === "m" || u.startsWith("min")) return 60;
  return 1;
}

/** Extracts natural-language stop duration, step limit, and return-home intent from a task prompt. */
export function parseTaskStopDirective(task: string): TaskStopDirective {
  const text = task.trim();
  let targetDurationSec: number | undefined;
  let targetSteps: number | undefined;

  const durationPatterns = [
    /(?:运行|执行|持续|挂机|刷|浏览|观看|停留|循环)\s*(?:大约|约)?\s*(\d+(?:\.\d+)?)\s*(小时|h|hr|hrs|hour|hours|分钟|分种|分|min|mins|minute|minutes|秒钟|秒|s|sec|secs|second|seconds)\s*(?:后|之后|以后)?\s*(?:自动)?\s*(?:停止|结束|退出|终止|关闭|返回|回桌面|回主页)/i,
    /(\d+(?:\.\d+)?)\s*(小时|h|hr|hrs|hour|hours|分钟|分种|分|min|mins|minute|minutes|秒钟|秒|s|sec|secs|second|seconds)\s*(?:后|之后|以后)\s*(?:自动)?\s*(?:停止|结束|退出|终止|关闭|返回(?:手机)?(?:桌面|主页)|回到(?:手机)?(?:桌面|主页)|回桌面|回主页)/i,
    /(?:运行|执行|持续|挂机|刷|浏览)\s*(?:大约|约)?\s*(\d+(?:\.\d+)?)\s*(小时|h|hr|hrs|hour|hours|分钟|分种|分|min|mins|minute|minutes|秒钟|秒|s|sec|secs|second|seconds)(?=$|[，,。；;！!\s]|后|之后|以后|自动|再|就)/i,
    /(?:run|browse|watch|for)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*(?:then|and\s+then|before)?\s*(?:stop|finish|exit|quit|home)/i,
  ];
  for (const re of durationPatterns) {
    const m = re.exec(text);
    if (!m?.[1] || !m[2]) continue;
    const prefix = text.slice(Math.max(0, m.index - 6), m.index);
    if (/(?:每条|每个|每次|每篇|单条|每页|等待|停留)\s*$/.test(prefix) && !/(?:停止|结束|退出|终止)/.test(m[0])) {
      continue;
    }
    const num = Number.parseFloat(m[1]);
    if (!Number.isFinite(num) || num <= 0) continue;
    const sec = Math.max(1, Math.round(num * durationUnitToSeconds(m[2])));
    targetDurationSec = sec;
    break;
  }

  const stepPatterns = [
    /(?:执行|运行|操作|进行|最多|共|大约|约)?\s*(\d+)\s*步\s*(?:后|之后|以后)?\s*(?:自动)?\s*(?:停止|结束|退出|终止|关闭|返回|回桌面|回主页)/i,
    /(?:最多|不超过|限制)\s*(\d+)\s*步/i,
    /(\d+)\s*steps?\s*(?:later|then|and)?\s*(?:stop|finish|exit|quit|home)/i,
  ];
  for (const re of stepPatterns) {
    const m = re.exec(text);
    if (!m?.[1]) continue;
    const steps = Number.parseInt(m[1], 10);
    if (Number.isFinite(steps) && steps > 0) {
      targetSteps = steps;
      break;
    }
  }

  const returnHomeOnFinish =
    /(?:退出\s*(?:app|应用|软件|程序|当前应用)|返回(?:手机)?(?:桌面|主屏幕)|回到(?:手机)?(?:桌面|主屏幕)|回(?:到)?桌面|(?:返回|回到)(?:手机)?主页(?:\s*(?:后|之后|再|并)?\s*(?:停止|结束|退出|完成))|home\s*键?(?:停止|结束)|return\s+(?:to\s+)?home\s*(?:screen)?\s*(?:and|then)?\s*(?:stop|finish|exit)|exit\s+(?:the\s+)?app)/i.test(
      text,
    );

  return { targetDurationSec, targetSteps, returnHomeOnFinish };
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
  /** 由评论宏回放生成（未调用模型）。 */
  synthetic?: boolean;
}

function clampDuration(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

/** Scales default swipe duration by normalized travel distance to suppress RecyclerView fling skips. */
export function computeSwipeDurationMs(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  width: number,
  height: number,
  explicitDurationMs?: unknown,
): number {
  const explicitNum = Number(explicitDurationMs);
  if (explicitDurationMs !== undefined && explicitDurationMs !== null && String(explicitDurationMs).trim() !== "" && Number.isFinite(explicitNum) && explicitNum > 0) {
    return clampDuration(explicitNum, 550, 50, 5000);
  }
  const distRatio = Math.hypot(
    (p2.x - p1.x) / Math.max(1, width),
    (p2.y - p1.y) / Math.max(1, height),
  );
  return Math.min(900, Math.max(520, Math.round(380 + distRatio * 520)));
}

/** Extracts lossless CollectedPostPayload items directly from UI tree nodes referenced by element_ids. */
export function extractCollectedFromUiNodes(
  elementIds: unknown,
  uiNodes: UiNode[],
  baseMeta?: Record<string, unknown>,
): Record<string, unknown>[] {
  if (!Array.isArray(elementIds) || !uiNodes.length) return [];
  const seen = new Set<number>();
  const items: Record<string, unknown>[] = [];
  const dateLineRe = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/;
  let pendingPublishInfo = "";

  for (const rawId of elementIds) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const node = uiNodes.find((n) => n.id === id);
    if (!node) continue;

    const rawText = [
      node.text.trim(),
      node.contentDesc.trim() && node.contentDesc.trim() !== node.text.trim() ? node.contentDesc.trim() : "",
      !node.text.trim() && !node.contentDesc.trim() ? (node.descendantText ?? "").trim() : "",
    ]
      .filter(Boolean)
      .join("\n")
      .trim();
    if (!rawText) continue;

    // Pair standalone timestamp nodes (e.g. flomo card header dates) with the next content node
    if (dateLineRe.test(rawText)) {
      pendingPublishInfo = rawText;
      continue;
    }

    const lines = rawText.split(/\r?\n/).map((l) => l.trimEnd());
    let publishInfo = pendingPublishInfo;
    pendingPublishInfo = "";
    if (!publishInfo && lines.length > 1 && dateLineRe.test(lines[0]!.trim())) {
      publishInfo = lines.shift()!.trim();
    } else if (!publishInfo && lines.length > 1 && dateLineRe.test(lines[lines.length - 1]!.trim())) {
      publishInfo = lines.pop()!.trim();
    }
    const content = lines.join("\n").trim() || rawText;
    const tags = extractInlineHashtags(content);
    const firstContentLine = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
    const title = firstContentLine ? firstContentLine.slice(0, 48) : publishInfo;

    const entry: Record<string, unknown> = {
      ...(baseMeta ?? {}),
      ...(title ? { title } : {}),
      content,
      ...(tags.length ? { tags } : {}),
      ...(publishInfo ? { publish_info: publishInfo } : {}),
    };
    items.push(entry);
  }
  return items;
}

/** Extracts UI node texts as an aggregated single-post comment/sub-comment payload when appending to an active post. */
export function extractCollectedCommentsFromUiNodes(
  elementIds: unknown,
  uiNodes: UiNode[],
  baseMeta?: Record<string, unknown>,
  targetField: "comments" | "sub_comments" = "comments",
): Record<string, unknown> | null {
  if (!Array.isArray(elementIds) || !uiNodes.length) return null;
  const seen = new Set<number>();
  const texts: string[] = [];
  for (const rawId of elementIds) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const node = uiNodes.find((n) => n.id === id);
    if (!node) continue;
    const rawText = [
      node.text.trim(),
      node.contentDesc.trim() && node.contentDesc.trim() !== node.text.trim() ? node.contentDesc.trim() : "",
      !node.text.trim() && !node.contentDesc.trim() ? (node.descendantText ?? "").trim() : "",
    ]
      .filter(Boolean)
      .join("\n")
      .trim();
    if (rawText) texts.push(rawText);
  }
  const existingArr = Array.isArray(baseMeta?.[targetField])
    ? (baseMeta?.[targetField] as unknown[]).map((v) => String(v ?? "").trim()).filter(Boolean)
    : [];
  const merged = Array.from(new Set([...existingArr, ...texts]));
  if (merged.length === 0) return null;
  return {
    ...(baseMeta ?? {}),
    [targetField]: merged,
  };
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: unknown }).status;
  if (status === 429) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|rate.?limit|too many requests|quota/i.test(msg);
}

function isVlmFormatRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.startsWith("模型未返回包含 action 字段的 JSON:");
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

// 单次模型请求超时：中位耗时约 6s，超过 15s 基本是代理/上游排队，直接重试比干等更快。
export const VLM_ATTEMPT_TIMEOUT_MS = 15_000;
const ACTION_MIN_SETTLE_MS: Record<string, number> = {
  launch_app: 1100,
  back: 550,
  home: 550,
  swipe: 450,
  type: 350,
};

const ACTION_ALIASES: Record<string, string> = {
  click: "tap",
  press: "tap",
  open_app: "launch_app",
  open: "launch_app",
  launch: "launch_app",
  start_app: "launch_app",
  scroll: "swipe",
  input: "type",
  input_text: "type",
  navigate_back: "back",
  navigate_home: "home",
  sleep: "wait",
  done: "finish",
  complete: "finish",
};

/** Maps common VLM action name variants to canonical runner action names. */
export function normalizeActionName(rawAction: string): string {
  const key = rawAction.toLowerCase().trim();
  return ACTION_ALIASES[key] ?? key;
}

/** Resolves target app name/package across common VLM parameter aliases. */
function resolveAppTarget(actionObj: ActionPayload): string {
  return String(
    actionObj.app ?? actionObj.app_name ?? actionObj.package ?? actionObj.package_name ?? actionObj.text ?? "",
  );
}

/** Builds a repeat-detection signature, quantizing blind tap coordinates into 60-unit buckets. */
export function buildActionRepeatSignature(action: string, actionObj: ActionPayload): string {
  const collectKey =
    action === "collect"
      ? (() => {
          const rawCollected: unknown = actionObj.collected;
          if (rawCollected && typeof rawCollected === "object") {
            return JSON.stringify(rawCollected).slice(0, 160);
          }
          return typeof rawCollected === "string" ? rawCollected.slice(0, 160) : "";
        })()
      : "";
  const hasElementId =
    actionObj.element_id !== undefined &&
    actionObj.element_id !== null &&
    String(actionObj.element_id).trim() !== "";
  let sigX: string | number = actionObj.x ?? "";
  let sigY: string | number = actionObj.y ?? "";
  if (action === "tap" && !hasElementId) {
    const nx = Number(actionObj.x);
    const ny = Number(actionObj.y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      const clampedX = Math.max(0, Math.min(1000, Math.round(nx)));
      const clampedY = Math.max(0, Math.min(1000, Math.round(ny)));
      sigX = `g${Math.round(clampedX / 60) * 60}`;
      sigY = `g${Math.round(clampedY / 60) * 60}`;
    }
  }
  const appTarget = resolveAppTarget(actionObj);
  return `${action}:${actionObj.element_id ?? ""}:${sigX}:${sigY}:${appTarget}:${action === "wait" ? (actionObj.duration_ms ?? "") : ""}:${collectKey}`;
}

let nextHybridRunnerSeed = 0;

/** 评论要发的固定图片（参考图）：data/comment-image.(png|jpg|jpeg) 或环境变量 COMMENT_IMAGE_PATH。 */
export function resolveCommentReferenceImage(): { path: string; buffer: Buffer } | null {
  const candidates = [
    process.env.COMMENT_IMAGE_PATH ?? "",
    ...["png", "jpg", "jpeg"].map((ext) => resolve(process.cwd(), `data/comment-image.${ext}`)),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (existsSync(p)) return { path: p, buffer: readFileSync(p) };
    } catch {
      // ignore
    }
  }
  return null;
}

export function loadCommentReferenceImage(): Buffer | null {
  return resolveCommentReferenceImage()?.buffer ?? null;
}

export class PhoneAgentRunner {
  private readonly client: OpenAI;
  private readonly safety: SafetyMonitor;
  private readonly loop: LoopConfig;
  private readonly history: string[] = [];
  private readonly collectedEntries: Array<{ key: string; payload: CollectedPostPayload; dbId?: number }> = [];
  private readonly previousRoundsCollectedSummaries: string[] = [];
  private activeCollectedIndex: number | null = null;
  private lastActiveCollectedIndex: number | null = null;
  private lastActionSummary = "";
  private workingMemory = "";
  private lastObservedApp = "";
  private pendingHistoryOutcomeIdx: number | null = null;
  private readonly usedLibraryItemIds = new Set<number>();
  private readonly postedComments: string[] = [];
  private totalPostedCommentsCount = 0;
  private readonly hybridSeed = nextHybridRunnerSeed++;
  private stopRequested = false;
  private confirmResolver: ((approved: boolean) => void) | null = null;
  private activeAbortController: AbortController | null = null;
  private readonly uiTreeBreaker = new UiTreeCircuitBreaker(3, 3);
  private totalSteps = 0;
  private lastStepErrored = false;
  private lastTapNorm: { nx: number; ny: number } | null = null;
  private consecutiveTapStreak = 0;
  private consecutiveSwipeStreak = 0;
  private readonly vlmMaxSide: number;
  private readonly baseUrl: string;
  private readonly stopDirective: TaskStopDirective;
  private readonly allowCollect: boolean;
  private readonly memoryEnabled: boolean;
  private readonly entityMemories: AgentMemoryRecord[] = [];
  private activeAccountId = "";
  private readonly accountIdLocked: boolean;
  private activePostContext: PostFingerprint | null = null;
  private stashedPostContext: PostFingerprint | null = null;
  private pendingCommentMemory: { fp: PostFingerprint; content: string } | null = null;
  private lastExecutedAction = "";
  private taskCompletedByDirective = false;
  private readonly macroEnabled: boolean;
  private readonly hybrid: boolean;
  private readonly taskKeywords: string[];
  private readonly autoSeenTitles = new Set<string>();
  private autoStreak = 0;
  private lastAutoWasSwipe = false;
  private stepsSinceImage = 0;
  private roundFirstStepDone = false;
  private macro: MacroStep[] | null = null;
  private macroRecording: MacroStep[] | null = null;
  private macroCursor: number | null = null;
  private macroWaitTries = 0;
  private macroFails = 0;
  private readonly commentRef: Buffer | null;
  private readonly commentRefPath: string | null;
  private readonly autoPushCommentImage: boolean;
  private pushedCommentImageRemotePath: string | null = null;
  private imgPickTries = 0;
  private imgScrollTries = 0;
  private imgAttachedAwaitSend = 0;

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
    this.baseUrl = baseUrl;
    this.client = new OpenAI({ apiKey, baseURL: baseUrl, timeout: VLM_ATTEMPT_TIMEOUT_MS, maxRetries: 0 });
    this.safety = new SafetyMonitor(safetyConfig);
    this.loop = loopConfig;
    this.stopDirective = parseTaskStopDirective(task);
    this.allowCollect = isCollectionTask(task, extras?.collectFieldSpecs, extras?.collectFields);
    this.memoryEnabled = extras?.memoryEnabled ?? true;
    this.hybrid = extras?.hybridMode !== false;
    const refInfo = resolveCommentReferenceImage();
    this.commentRef = refInfo?.buffer ?? null;
    this.commentRefPath = refInfo?.path ?? null;
    this.autoPushCommentImage = extras?.autoPushCommentImage !== false;
    this.taskKeywords = extractTaskKeywords(task);
    this.macroEnabled = /评论/.test(task) && /相册|图片/.test(task);
    this.activeAccountId = this.memoryEnabled ? normalizeAccountId(extras?.accountId) : "";
    this.accountIdLocked = Boolean(this.activeAccountId);
    if (this.memoryEnabled && extras?.initialMemories?.length) {
      this.entityMemories.push(...extras.initialMemories.slice(-120));
    }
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
    imgB64: string | null,
    currentApp: string,
    uiTreeText: string,
    width: number,
    height: number,
    uiNodes: UiNode[] = [],
  ): Promise<ActionPayload> {
    const recent = this.history.length ? this.history.slice(-16).join("\n") : "（本轮尚无历史操作）";
    const kwCountMap = new Map<string, number>();
    for (const entry of this.collectedEntries) {
      const kw = cleanFieldText(entry.payload.keyword);
      if (kw) kwCountMap.set(kw, (kwCountMap.get(kw) ?? 0) + 1);
    }
    const kwSummaryLine = kwCountMap.size
      ? `各关键词已采篇数：${Array.from(kwCountMap.entries()).map(([k, n]) => `${k} ${n}篇`).join(" | ")}\n`
      : "";
    const sliceStart = Math.max(0, this.collectedEntries.length - 30);
    const prevRoundsSection = this.previousRoundsCollectedSummaries.length
      ? `历史轮次已采集清单（共 ${this.previousRoundsCollectedSummaries.length} 条，本轮请勿重复点进）：\n` +
        this.previousRoundsCollectedSummaries
          .slice(-30)
          .map((s, idx) => `${idx + 1}. ${s}`)
          .join("\n") +
        "\n\n"
      : "";
    const collectedSection = this.collectedEntries.length
      ? prevRoundsSection +
        `本轮已采集清单（共 ${this.collectedEntries.length} 条，请勿重复点击已完成条目；若仍在当前详情页补充字段或列表项，可继续 collect 自动合并去重；请核对任务进度）：\n` +
        kwSummaryLine +
        this.collectedEntries
          .slice(-30)
          .map((entry, idx) => {
            const kw = entry.payload.keyword ? `[${entry.payload.keyword}] ` : "";
            const cLen = Array.isArray(entry.payload.comments) ? entry.payload.comments.length : 0;
            const cTotal = cleanFieldText(entry.payload.comments_count);
            const commentNote = cLen > 0 || cTotal ? `（评论 ${cLen}${cTotal ? `/${cTotal}` : ""}）` : "";
            return `${sliceStart + idx + 1}. ${kw}${summarizeCollectedPayload(entry.payload)}${commentNote}`;
          })
          .join("\n") +
        "\n\n"
      : prevRoundsSection;
    const isLoop = this.loop.loopMode !== "once";
    const loopHint = isLoop
      ? `\n当前为循环任务（${this.roundLabel(round)}）：完成本轮操作目标后，请返回 action="finish" 结束本轮，系统会自动开启下一轮。\n`
      : "";
    const uiTreeSection = this.useUiTree
      ? `界面控件树（可直接使用 element_id 点击）：\n${uiTreeText}\n\n`
      : "";
    const personaCfg = this.extras?.personaConfig;
    const personaSection = personaCfg
      ? buildPersonaPromptSection({
          persona: personaCfg.persona,
          commentMode: personaCfg.commentMode,
          libraryName: personaCfg.libraryName,
          promoIntent: personaCfg.promoIntent,
          libraryItems: personaCfg.commentMode === "ai_only" ? [] : personaCfg.getLibraryItems(),
          usedIdsInRun: this.usedLibraryItemIds,
          postedComments: this.postedComments,
          hybridTurnIndex: this.hybridSeed + this.totalPostedCommentsCount,
        })
      : "";
    const collectFieldSpecs: CollectFieldSpec[] =
      this.extras?.collectFieldSpecs?.length
        ? this.extras.collectFieldSpecs
        : normalizeCollectFieldSpecs(this.extras?.collectFields);
    const activeEntry =
      this.activeCollectedIndex !== null ? this.collectedEntries[this.activeCollectedIndex] : undefined;
    let activeCollectedSection = "";
    if (activeEntry) {
      const p = activeEntry.payload;
      const comments = Array.isArray(p.comments) ? p.comments : [];
      const presentKeys = Object.entries(p)
        .filter(([k, v]) => {
          if (k === "app_package") return false;
          if (Array.isArray(v)) return v.length > 0;
          return Boolean(cleanFieldText(v));
        })
        .map(([k]) => k);
      const missingTemplateKeys = collectFieldSpecs
        .map((f) => f.key)
        .filter((k) => {
          const v = p[k];
          if (Array.isArray(v)) return v.length === 0;
          return !cleanFieldText(v);
        });
      const arrayProgressLines: string[] = [];
      const hasCommentsSpec = collectFieldSpecs.some((f) => f.key === "comments");
      if (comments.length > 0 || hasCommentsSpec) {
        arrayProgressLines.push(
          `comments：已采 ${comments.length} 条${p.comments_count ? ` / 页面总数 ${p.comments_count}` : ""}`,
        );
        if (comments.length > 0) {
          const previews = comments.slice(-3).map((c) => {
            const flat = c.replace(/\s+/g, " ").trim();
            return flat.length > 45 ? `${flat.slice(0, 45)}…` : flat;
          });
          arrayProgressLines.push(`最近已采：${previews.map((c) => `「${c}」`).join("；")}`);
        }
      }
      for (const [k, v] of Object.entries(p)) {
        if (k === "comments" || k === "tags" || !Array.isArray(v) || v.length === 0) continue;
        arrayProgressLines.push(`${k}：已采 ${v.length} 条`);
      }
      activeCollectedSection =
        `【当前活跃采集记录（同页增量上下文）】\n` +
        `当前条目：${summarizeCollectedPayload(p)}${p.keyword ? ` | 关键词：${p.keyword}` : ""}\n` +
        `已采字段：${presentKeys.join(", ") || "无"}${missingTemplateKeys.length ? ` | 尚未采模板字段：${missingTemplateKeys.join(", ")}` : ""}\n` +
        (arrayProgressLines.length ? `${arrayProgressLines.join("\n")}\n` : "") +
        `提示：若仍在同一详情页，继续滚动并 collect 新出现的内容即可自动合并去重（不会重复计条）；若已点进另一篇新内容，首次 collect 请带上 title 或 author 以避免合并到上一条；确认采集完整后再离开当前页。\n\n`;
    }
    const needsCommentGuide =
      collectFieldSpecs.some((f) => f.key === "comments" || f.key === "sub_comments") ||
      /评论|回复|子评/.test(this.task);
    const commentGuideSection = needsCommentGuide
      ? `【评论与子评论采集规范】\n` +
        `1. 先采正文再采评论：点进帖子详情页后，必须先在顶部执行一次 collect 采集 title、author、content（纯文本/图片帖子也要把可见文字采入 content）及 keyword，然后再上滑采集评论，切勿跳过正文直接只采评论。\n` +
        `2. 展开折叠内容：在评论区看到「展开 X 条回复」「展开更多」「全文」等折叠按钮时，先 tap 展开，待子评论或完整文字显示后再执行 collect，切勿跳过折叠回复直接滑走。\n` +
        `3. 子评论收集：将主评论与展开的子评论/楼中楼回复一并采集（子评论可按「主评论作者/内容 -> 回复内容」格式写入 comments，若模板含 sub_comments 则写入 sub_comments）；同一条评论勿同时用整行文本和拆碎的子节点重复采集。\n` +
        `4. 一帖一篇防重：同一篇帖子只保留一条数据，评论区滑屏分批 collect 会自动合并去重；采集完整后执行 back 返回搜索结果页，对照「已采集清单」切勿重复点进同一篇文章。\n\n`
      : "";
    const collectSchemaSection =
      (collectFieldSpecs.length
        ? `【采集字段模板限制（严格遵循）】\n` +
          `允许采集的字段清单：\n` +
          collectFieldSpecs.map((f) => (f.label && f.label !== f.key ? `- ${f.key}（${f.label}）` : `- ${f.key}`)).join("\n") +
          `\n要求：①执行 action="collect" 时，collected 对象只能使用上述英文属性名（key），禁止使用中文键名，也不要擅自新增模板之外的多余字段；②页面确实不存在的字段可省略；③列表字段传 JSON 数组，页面可见对应内容时勿省略留空；④严格按照屏幕上原文的真实排版与换行采集：原文换行处写 \\n、空行段落写 \\n\\n，清单/分点逐行保留，禁止把多段文字压成一整行，也不要擅自改动原文排版。\n\n`
        : "") + commentGuideSection;
    const lastStepSection = this.lastActionSummary
      ? `【上一步结果】${this.lastActionSummary} → ${
          this.safety.didLastScreenChange()
            ? "画面已变化"
            : "画面几乎无变化（若为滑屏可能已到底部，若为点击可能未生效）"
        }\n\n`
      : "";
    const tapFeedbackHint =
      this.consecutiveTapStreak >= 2 && this.lastTapNorm
        ? `\n【连续点击纠偏警告】你已连续 ${this.consecutiveTapStreak} 步执行 tap（上一步截图中的红色准星即为实际落点，归一化坐标 (${this.lastTapNorm.nx}, ${this.lastTapNorm.ny})），均未切入预期界面！请立即对照红圈与目标图标中心：要么一次性修正偏移并瞄准图标中心（或改点底部评论输入框），要么直接执行 swipe 上滑跳过当前内容（或 back 返回），严禁原地连续盲点。\n`
        : this.consecutiveTapStreak === 1 && this.lastTapNorm
          ? this.safety.didLastScreenChange()
            ? `\n【点击位置回显】截图上的红色准星标记了上一步 tap 的实际落点（归一化坐标 (${this.lastTapNorm.nx}, ${this.lastTapNorm.ny})），且该点击已触发界面变化。当前为新界面，请重新观察新界面中目标图标的实际位置，切勿沿用上一步坐标或混淆像素坐标。\n`
            : `\n【点击位置回显】截图上的红色准星标记了上一步 tap 的实际落点（归一化坐标 (${this.lastTapNorm.nx}, ${this.lastTapNorm.ny})）。若目标未打开，请对比红圈与图标位置修正坐标后再试，勿重复原坐标或混淆像素坐标。\n`
          : "";
    const swipeFeedbackHint =
      this.consecutiveSwipeStreak >= 5
        ? `\n【连续滑动纠偏警告】你已连续 ${this.consecutiveSwipeStreak} 步执行 swipe 且未打开任何目标内容！严禁继续盲目下滑复读，也严禁未核实详情就直接 finish 敷衍收尾：若在首页或当前搜索结果页迟迟找不到新目标，请立即点击界面上已出现的候选条目进入详情页核查，或点击顶部搜索框切换关键词/排序；若在详情页滑到底部仍不符要求，请立即 back 返回跳过。\n`
        : "";
    if (!this.activePostContext) {
      if (this.stashedPostContext && isLikelyCommentInputOverlay(uiNodes)) {
        this.activePostContext = this.stashedPostContext;
        this.stashedPostContext = null;
      } else if (isLikelyPostDetailPage(currentApp, uiNodes)) {
        this.activePostContext = extractPostFingerprint({ currentApp, uiNodes });
        this.stashedPostContext = null;
      } else {
        this.stashedPostContext = null;
      }
    }
    if (this.memoryEnabled && !this.accountIdLocked && uiNodes.length > 0) {
      const detectedAccountId = extractAccountIdFromUi(currentApp, uiNodes);
      if (detectedAccountId) {
        this.syncAccountId(detectedAccountId, "ui");
      }
    }
    const currentPageFp = this.memoryEnabled ? (this.activePostContext ?? extractPostFingerprint({ currentApp, uiNodes })) : null;
    const currentPageMemoryMatch = this.memoryEnabled
      ? findMatchingMemory(this.entityMemories, currentPageFp, "commented")
      : null;
    const memorySection = buildMemoryPromptSection({
      workingMemory: this.workingMemory,
      entityMemories: this.memoryEnabled ? this.entityMemories : [],
      currentPageMatch: currentPageMemoryMatch,
      accountId: this.memoryEnabled ? this.activeAccountId : "",
      requireAccountBinding: this.memoryEnabled && !this.activeAccountId && !this.allowCollect,
    });
    const elapsedSec = Math.round(this.safety.elapsedSec());
    const effectiveMaxSteps = this.stopDirective.targetSteps
      ? Math.min(this.safety.config.maxSteps, this.stopDirective.targetSteps)
      : this.safety.config.maxSteps;
    const configMaxDur = this.safety.config.maxDurationSec > 0 ? this.safety.config.maxDurationSec : undefined;
    const effectiveDurationLimitSec =
      this.stopDirective.targetDurationSec !== undefined && configMaxDur !== undefined
        ? Math.min(this.stopDirective.targetDurationSec, configMaxDur)
        : (this.stopDirective.targetDurationSec ?? configMaxDur);
    const durationInfo =
      effectiveDurationLimitSec !== undefined
        ? `已运行：${formatDurationLabel(elapsedSec)} / 上限 ${formatDurationLabel(effectiveDurationLimitSec)}`
        : `已运行：${formatDurationLabel(elapsedSec)}`;
    const nearDurationLimit =
      this.stopDirective.targetDurationSec !== undefined &&
      elapsedSec >= Math.max(0, this.stopDirective.targetDurationSec - 15);
    const nearStepLimit =
      this.stopDirective.targetSteps !== undefined &&
      roundStep >= this.stopDirective.targetSteps;
    const stopReminderSection =
      nearDurationLimit || nearStepLimit
        ? `【收尾提醒】已接近或达到任务设定的停止条件（${durationInfo}，第 ${roundStep}/${effectiveMaxSteps} 步），请立即执行收尾动作${
            this.stopDirective.returnHomeOnFinish ? "（先执行 home 返回桌面，再在下一步 finish）" : "（执行 finish 结束）"
          }。\n\n`
        : "";
    const userText =
      `任务目标：${this.task}${loopHint}\n` +
      memorySection +
      stopReminderSection +
      personaSection +
      collectSchemaSection +
      `本轮第 ${roundStep}/${effectiveMaxSteps} 步（累计第 ${this.totalSteps + 1} 步），${durationInfo}，设备分辨率：${width}x${height}\n` +
      `当前窗口：${currentApp}\n` +
      uiTreeSection +
      collectedSection +
      activeCollectedSection +
      lastStepSection +
      `本轮最近操作记录：\n${recent}\n${tapFeedbackHint}${swipeFeedbackHint}\n` +
      (this.useUiTree
        ? "请结合截图与控件树给出下一步 JSON 动作。"
        : "请结合截图给出下一步 JSON 动作。") +
      (imgB64
        ? (this.hybrid && this.useUiTree
            ? "\n（本步已附带屏幕截图，请直接结合截图坐标或控件编号操作，不要以“无截图/信息不足”为由输出 wait。）"
            : "")
        : "\n（本步为省钱模式：未附截图，请仅依据控件树文字与编号，用 element_id 操作；若控件树信息不足以判断，请在 thought 说明并按最可能的控件操作，不要输出 wait；下一步系统会自动补发截图。）");

    const systemPrompt = buildSystemPrompt(this.useUiTree, isLoop, this.allowCollect);
    const ac = new AbortController();
    this.activeAbortController = ac;

    const invokeCompletion = async (
      includeReasoningEffort: boolean,
      includeResponseFormat: boolean,
      enforceJsonFormat = false,
    ) => {
      const messages: Array<Record<string, unknown>> = [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: [
            { type: "text", text: userText },
            ...(imgB64 ? [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${imgB64}` } }] : []),
          ],
        },
      ];
      if (enforceJsonFormat) {
        messages.push({
          role: "user",
          content: "上一次回复未包含合法的 JSON 动作。请严格只输出一个包含 action 字段的 JSON 对象，不要留空，也不要只输出纯文本。",
        });
      }
      const reqBody: Record<string, unknown> = {
        model: this.model,
        temperature: 0.1,
        messages,
      };
      if (includeResponseFormat) {
        reqBody.response_format = { type: "json_object" };
      }
      if (includeReasoningEffort && this.extras?.reasoningEffort) {
        Object.assign(reqBody, buildReasoningRequestParams(this.baseUrl, this.extras.reasoningEffort));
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
        let reqBytes = 0;
        try {
          reqBytes = Buffer.byteLength(JSON.stringify(reqBody));
        } catch {
          // ignore
        }
        try {
          const out = await this.client.chat.completions.create(
            reqBody as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
            { signal: attemptAc.signal },
          );
          try {
            this.extras?.onLlmUsage?.({
              ok: true,
              req_bytes: reqBytes,
              resp_bytes: Buffer.byteLength(JSON.stringify(out)),
              prompt_tokens: out.usage?.prompt_tokens ?? 0,
              completion_tokens: out.usage?.completion_tokens ?? 0,
            });
          } catch {
            // stats must never break a run
          }
          return out;
        } catch (err) {
          try {
            this.extras?.onLlmUsage?.({ ok: false, req_bytes: reqBytes, resp_bytes: 0, prompt_tokens: 0, completion_tokens: 0 });
          } catch {
            // ignore
          }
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
      let allowResponseFormat = true;
      let enforceJsonFormat = false;
      let paramFallbacks = 0;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resp = await invokeCompletion(allowReasoningEffort, allowResponseFormat, enforceJsonFormat);
          const msgObj = resp.choices[0]?.message as
            | { content?: unknown; reasoning_content?: unknown }
            | undefined;
          let rawText = extractOpenAiMessageText(msgObj?.content);
          if (!rawText.trim() && typeof msgObj?.reasoning_content === "string" && msgObj.reasoning_content.trim()) {
            rawText = msgObj.reasoning_content;
          }
          return parseActionJson(rawText);
        } catch (err) {
          lastErr = err;
          const errText = err instanceof Error ? err.message : String(err);
          const canParamFallback = !this.stopRequested && !ac.signal.aborted && paramFallbacks < 2;
          if (
            canParamFallback &&
            allowResponseFormat &&
            /response_format|json_object|json_schema/i.test(errText)
          ) {
            allowResponseFormat = false;
            paramFallbacks++;
            attempt--;
            continue;
          }
          if (
            canParamFallback &&
            allowReasoningEffort &&
            /reasoning_effort|enable_thinking|thinking_budget|unsupported|unknown.*field|invalid.*parameter/i.test(errText)
          ) {
            allowReasoningEffort = false;
            paramFallbacks++;
            attempt--;
            continue;
          }
          if (
            canParamFallback &&
            allowResponseFormat &&
            /unsupported|unknown.*field|invalid.*parameter/i.test(errText)
          ) {
            allowResponseFormat = false;
            paramFallbacks++;
            attempt--;
            continue;
          }
          if (
            !this.stopRequested &&
            !ac.signal.aborted &&
            attempt === 0 &&
            isVlmFormatRetryableError(err)
          ) {
            enforceJsonFormat = true;
            this.onEvent({
              type: "status",
              step: this.totalSteps,
              round,
              total_rounds: this.totalRoundsMeta(),
              round_step: roundStep,
              message: "模型返回为空或缺少动作 JSON，正在就地快速重试…",
              elapsed_sec: this.safety.elapsedSec(),
            });
            await this.interruptibleSleep(200);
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

    // Fetch foreground app + UI hierarchy first when UI tree is enabled, then capture screenshot
    // so the screenshot and UI tree reflect the same settled screen state.
    if (this.consecutiveTapStreak >= 1) {
      this.uiTreeBreaker.requestProbeOnce();
    }
    const canPreFetchUi =
      this.useUiTree && (!this.uiTreeBreaker.isSuspended() || this.consecutiveTapStreak >= 1);
    const uiPreT0 = Date.now();
    const currentAppPromise = this.adb.getCurrentApp(this.serial).catch(() => "unknown");
    const preXmlPromise = canPreFetchUi
      ? this.adb.dumpUiHierarchyXml(this.serial).catch(() => "")
      : Promise.resolve<string | null>(null);

    const [currentApp, preXml] = await Promise.all([currentAppPromise, preXmlPromise]);
    let xmlResult: string | null = preXml;
    let uiTreeMs = preXml !== null ? Date.now() - uiPreT0 : 0;
    let shouldFetchUi = false;
    if (this.useUiTree) {
      shouldFetchUi = this.uiTreeBreaker.shouldFetch(currentApp).fetch;
      if (shouldFetchUi && xmlResult === null) {
        const uiFallbackT0 = Date.now();
        xmlResult = await this.adb.dumpUiHierarchyXml(this.serial).catch(() => "");
        uiTreeMs = Date.now() - uiFallbackT0;
      }
    }

    const capT0 = Date.now();
    const frame = this.captureFrame
      ? await this.captureFrame(this.serial)
      : { bytes: await this.adb.screenshotBytes(this.serial), source: "screencap" as const };

    const frameImg = sharp(frame.bytes);
    const frameMeta = await frameImg.metadata().catch(() => null);
    const captureMs = Date.now() - capT0;

    const oriented = orientScreenSize(baseWidth, baseHeight, frameMeta?.width, frameMeta?.height);

    let uiNodes: UiNode[] = [];
    let uiTreeText = "（已关闭控件树抓取，请仅依据截图坐标操作）";
    let uiTreeNote = "";
    if (this.useUiTree) {
      if (shouldFetchUi) {
        const xml = xmlResult ?? "";
        uiNodes = xml ? parseUiHierarchyXml(xml, oriented.width, oriented.height) : [];
        const { justSuspended } = this.uiTreeBreaker.recordResult(uiNodes.length);
        uiTreeText = formatUiTreeForPrompt(uiNodes);
        if (uiTreeMs >= 1200 && uiNodes.length > 0) {
          uiTreeText = `（提示：控件树抓取耗时 ${(uiTreeMs / 1000).toFixed(1)}s，若页面刚跳转，请优先以最新截图为准核对位置）\n${uiTreeText}`;
        }
        uiTreeNote = justSuspended
          ? ` · 控件树${uiNodes.length}节点（当前应用已自动暂停抓取）`
          : ` · 控件树${uiNodes.length}节点`;
      } else {
        uiTreeText =
          "（当前应用连续 2 次未获取到控件树，已自动跳过抓取以提速；请仅依据截图坐标操作，切换应用后会自动恢复）";
        uiTreeNote = " · 已跳过控件树";
      }
    }

    const needScreenSig =
      this.safety.config.maxSameScreen > 0 || (this.safety.config.maxRepeatActions ?? 4) > 0;
    const screenSig = needScreenSig
      ? await computeScreenSignatureFromSharp(frameImg.clone())
      : null;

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

    const curPkg = extractAppPackage(currentApp) || currentApp;
    if (this.pendingHistoryOutcomeIdx !== null && this.history[this.pendingHistoryOutcomeIdx]) {
      const changedTag = this.safety.didLastScreenChange() ? "画面已变化" : "画面几乎无变化";
      const appTag = curPkg && this.lastObservedApp && curPkg !== this.lastObservedApp ? `，切至 ${curPkg}` : "";
      this.history[this.pendingHistoryOutcomeIdx] += ` [结果: ${changedTag}${appTag}]`;
      this.pendingHistoryOutcomeIdx = null;
    }
    this.lastObservedApp = curPkg;

    const tapMarker =
      this.consecutiveTapStreak >= 2 || (this.consecutiveTapStreak === 1 && !this.safety.didLastScreenChange())
        ? this.lastTapNorm
        : null;
    const replay = this.nextMacroAction(uiNodes, oriented.width, oriented.height, round, roundStep);
    if (replay) {
      this.safety.recordSuccess();
      return {
        kind: "ok",
        data: {
          actionObj: replay,
          uiNodes,
          currentApp,
          captureSource: frame.source,
          stepWidth: oriented.width,
          stepHeight: oriented.height,
          uiTreeNote,
          captureMs,
          uiTreeMs,
          vlmMs: 0,
          synthetic: true,
        },
      };
    }

    const imgAction = await this.nextCommentImageAction(
      uiNodes,
      currentApp,
      frame.bytes,
      frameMeta?.width ?? oriented.width,
      frameMeta?.height ?? oriented.height,
      round,
      roundStep,
    );
    if (imgAction) {
      this.safety.recordSuccess();
      return {
        kind: "ok",
        data: {
          actionObj: imgAction,
          uiNodes,
          currentApp,
          captureSource: frame.source,
          stepWidth: oriented.width,
          stepHeight: oriented.height,
          uiTreeNote,
          captureMs,
          uiTreeMs,
          vlmMs: 0,
          synthetic: true,
        },
      };
    }

    const hybridAuto = this.nextHybridAction(uiNodes, currentApp, oriented.width, oriented.height);
    if (hybridAuto) {
      this.safety.recordSuccess();
      return {
        kind: "ok",
        data: {
          actionObj: hybridAuto,
          uiNodes,
          currentApp,
          captureSource: frame.source,
          stepWidth: oriented.width,
          stepHeight: oriented.height,
          uiTreeNote,
          captureMs,
          uiTreeMs,
          vlmMs: 0,
          synthetic: true,
        },
      };
    }
    this.autoStreak = 0;

    const attachImage =
      this.allowCollect ||
      shouldAttachScreenshot({
        hybrid: this.hybrid,
        nodeCount: uiNodes.length,
        lastTapFailed: this.consecutiveTapStreak >= 1 && !this.safety.didLastScreenChange(),
        lastStepFailed: this.lastActionSummary.includes("[FAILED]"),
        stepsSinceImage: this.stepsSinceImage,
        isFirstStepOfRound: !this.roundFirstStepDone,
        needVision:
          this.lastExecutedAction === "wait" ||
          /Comment|Material|Album|Picker|Select|Photo/i.test(currentApp) ||
          mostlyUnlabeled(uiNodes) ||
          uiNodes.some((n) => (n.text?.length ?? 0) > 6000 || (n.contentDesc?.length ?? 0) > 600),
      });
    this.roundFirstStepDone = true;
    this.stepsSinceImage = attachImage ? 0 : this.stepsSinceImage + 1;
    const imgB64 = attachImage
      ? await encodeSharpForVlm(frameImg.clone(), frameMeta, this.vlmMaxSide, tapMarker)
      : null;

    const vlmT0 = Date.now();
    const actionObj = await this.askVlm(
      round,
      roundStep,
      imgB64,
      currentApp,
      uiTreeText,
      oriented.width,
      oriented.height,
      uiNodes,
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

  /**
   * 固定评论图片：相册页按参考图定位缩略图 → 点选择圈 → 点「完成(n)」→ 回到评论面板点「发送」。
   * 全程不调用模型；定位不到 / 页面不符时返回 null 交还模型。
   */
  private async nextCommentImageAction(
    uiNodes: UiNode[],
    currentApp: string,
    frameBytes: Buffer,
    frameW: number,
    frameH: number,
    round: number,
    roundStep: number,
  ): Promise<ActionPayload | null> {
    if (!this.macroEnabled || !this.commentRef) return null;
    const label = (n: UiNode) => `${n.text} ${n.contentDesc}`.trim();
    const inPicker = /MaterialSelect/i.test(currentApp);

    // 阶段 3：图片已挂载，回到评论面板后点发送
    if (this.imgAttachedAwaitSend > 0 && !inPicker) {
      const send = uiNodes.find((n) => /^发送$/.test(label(n)));
      if (send) {
        this.imgAttachedAwaitSend = 0;
        return { action: "tap", element_id: send.id, thought: "[固定图片] 图片已挂载，点击发送（未调用模型）" };
      }
      this.imgAttachedAwaitSend -= 1;
      return this.imgAttachedAwaitSend > 0
        ? { action: "wait", duration_ms: 600, thought: "[固定图片] 等待评论面板出现发送按钮" }
        : null;
    }
    if (!inPicker) {
      this.imgPickTries = 0;
      this.imgScrollTries = 0;
      return null;
    }

    // 阶段 2：已选中，点「完成(n)」
    const done = uiNodes.find((n) => /^完成\s*\(\d+\)$/.test(label(n)));
    if (done) {
      this.imgAttachedAwaitSend = 4;
      this.imgPickTries = 0;
      this.imgScrollTries = 0;
      return { action: "tap", element_id: done.id, thought: "[固定图片] 已选中目标图，点击完成（未调用模型）" };
    }

    // 阶段 1：在截图里定位目标缩略图
    if (this.imgPickTries >= 3) {
      this.onEvent({
        type: "status",
        step: this.totalSteps,
        round,
        round_step: roundStep,
        message: "固定图片：多次点击后仍未进入选中状态，已交还模型接管",
        elapsed_sec: this.safety.elapsedSec(),
      });
      this.imgPickTries = 0;
      return null;
    }
    const hit = await locateTemplate(frameBytes, this.commentRef).catch(() => null);
    if (!hit) {
      if (this.imgScrollTries < 3) {
        this.imgScrollTries += 1;
        return { action: "swipe", x: 500, y: 760, x2: 500, y2: 420, thought: "[固定图片] 当前屏未找到目标图，下滑相册继续找（未调用模型）" };
      }
      this.onEvent({
        type: "status",
        step: this.totalSteps,
        round,
        round_step: roundStep,
        message: "固定图片：相册里没有匹配到参考图，已交还模型接管（请确认 data/comment-image.* 与相册里的图一致）",
        elapsed_sec: this.safety.elapsedSec(),
      });
      return null;
    }
    this.imgPickTries += 1;
    const cw = hit.x2 - hit.x1;
    // 点右上角的选择圈（直接点缩略图会进入预览页而不是选中）；第 2 次起改点格子中心
    const px = this.imgPickTries === 1 ? hit.x2 - cw * 0.15 : (hit.x1 + hit.x2) / 2;
    const py = this.imgPickTries === 1 ? hit.y1 + cw * 0.15 : (hit.y1 + hit.y2) / 2;
    return {
      action: "tap",
      x: Math.round((px / frameW) * 1000),
      y: Math.round((py / frameH) * 1000),
      thought: `[固定图片] 按参考图定位到目标缩略图（匹配度 ${hit.score.toFixed(2)}），点击选中（未调用模型）`,
    };
  }

  /**
   * 混合模式规则层：列表页上，命中任务关键词的卡片直接点进，没有命中则直接下滑；
   * 连续自动动作超过 5 次、页面不像列表、或处于评论/详情页时交还模型。
   */
  private nextHybridAction(uiNodes: UiNode[], currentApp: string, w: number, h: number): ActionPayload | null {
    if (!this.hybrid || this.taskKeywords.length < 2 || this.macroCursor !== null) return null;
    if (this.memoryEnabled && !this.accountIdLocked) return null;
    if (uiNodes.length < 8 || this.autoStreak >= 5) return null;
    if (isLikelyCommentInputOverlay(uiNodes) || isLikelyPostDetailPage(currentApp, uiNodes)) return null;
    if (!isScrollableListPage(uiNodes, w, h)) return null;
    // 只在搜索结果页自动处理；首页推荐流交给模型（任务要求先去搜索）
    if (!hasSearchQuery(uiNodes, this.taskKeywords, h)) return null;
    const memTitles = this.memoryEnabled
      ? this.entityMemories.filter((m) => m.action_kind === "commented").map((m) => m.title)
      : [];
    const card = pickKeywordCard(uiNodes, this.taskKeywords, w, h, [...this.autoSeenTitles, ...memTitles]);
    this.autoStreak += 1;
    if (card) {
      this.lastAutoWasSwipe = false;
      const title = (card.text || card.contentDesc || card.descendantText || "").trim();
      this.autoSeenTitles.add(normalizeTitle(title));
      return { action: "tap", element_id: card.id, thought: `[规则预筛] 标题命中关键词，进入：${title.slice(0, 40)}（未调用模型）` };
    }
    // 上一次自动下滑后画面没变化（到底/卡住）：交还模型换关键词或排序，避免触发重复动作中止
    if (this.lastAutoWasSwipe && !this.safety.didLastScreenChange()) {
      this.lastAutoWasSwipe = false;
      this.autoStreak = 0;
      return null;
    }
    this.lastAutoWasSwipe = true;
    const jitter = Math.round(Math.random() * 40) - 20;
    return {
      action: "swipe",
      x: 500 + jitter,
      y: 780,
      x2: 500 - jitter,
      y2: 280,
      thought: "[规则预筛] 当前屏无命中关键词的新帖子，自动下滑（未调用模型）",
    };
  }

  /** 评论宏回放：返回合成动作（点击/等待），无法继续时返回 null 交还模型。 */
  private nextMacroAction(
    uiNodes: UiNode[],
    w: number,
    h: number,
    round: number,
    roundStep: number,
  ): ActionPayload | null {
    if (this.macroCursor === null || !this.macro) return null;
    const step = this.macro[this.macroCursor];
    const node = step ? findMacroNode(step, uiNodes, w, h) : null;
    if (node) {
      this.macroCursor += 1;
      this.macroWaitTries = 0;
      if (this.macroCursor >= this.macro.length) this.macroCursor = null;
      return {
        action: "tap",
        element_id: node.id,
        thought: `[评论宏回放] 点击 ${node.text || node.contentDesc || "控件"}（未调用模型）`,
      };
    }
    if (this.macroWaitTries < 3) {
      this.macroWaitTries += 1;
      return { action: "wait", duration_ms: 700, thought: "[评论宏回放] 等待页面加载" };
    }
    this.macroCursor = null;
    this.macroWaitTries = 0;
    this.macroFails += 1;
    if (this.macroFails >= 2) this.macro = null;
    this.onEvent({
      type: "status",
      step: this.totalSteps,
      round,
      round_step: roundStep,
      message: "评论宏回放未匹配到控件，已交还模型接管" + (this.macro ? "" : "（宏已作废，将重新学习）"),
      elapsed_sec: this.safety.elapsedSec(),
    });
    return null;
  }

  /** 观察模型完成的评论流程并学习成宏（回放产生的合成步骤不参与学习）。 */
  private trackCommentMacro(action: string, targetNode: UiNode | undefined, w: number, h: number): void {
    if (!this.macroEnabled) return;
    if (action === "wait") return;
    if (action === "tap" && targetNode) {
      if (isCommentInputNode(targetNode)) {
        if (this.macro) {
          this.macroCursor = 0;
          this.macroWaitTries = 0;
          this.macroRecording = null;
        } else {
          this.macroRecording = [];
        }
        return;
      }
      if (this.macroRecording) {
        this.macroRecording.push(describeMacroStep(targetNode, w, h));
        if (this.commentRef) {
          // 固定图片模式：选图/完成/发送由模板流程接管，宏只需记住「怎么打开相册」这一步
          this.macro = [this.macroRecording[0]!];
          this.macroFails = 0;
          this.macroRecording = null;
          this.onEvent({ type: "status", step: this.totalSteps, message: "已学会打开相册的入口，选图将按参考图自动定位" });
          return;
        }
        if (this.isCommentSendTap(targetNode)) {
          if (this.macroRecording.length >= 2 && this.macroRecording.length <= 8) {
            this.macro = this.macroRecording;
            this.macroFails = 0;
            this.onEvent({
              type: "status",
              step: this.totalSteps,
              message: `已学会评论流程（${this.macro.length} 步），后续评论将直接回放，不再逐步调用模型`,
            });
          }
          this.macroRecording = null;
        } else if (this.macroRecording.length > 8) {
          this.macroRecording = null;
        }
      }
      return;
    }
    this.macroRecording = null;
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
      let sent = false;
      if (bridge?.hasControl(this.serial)) {
        const nx = toNorm(pt.x, stepWidth);
        const ny = toNorm(pt.y, stepHeight);
        if (bridge.injectTouch(this.serial, { action: "down", nx, ny, w: stepWidth, h: stepHeight })) {
          await Bun.sleep(42 + Math.floor(Math.random() * 36));
          bridge.injectTouch(this.serial, { action: "up", nx, ny, w: stepWidth, h: stepHeight });
          sent = true;
        }
      }
      if (!sent) {
        await this.adb.tap(this.serial, pt.x, pt.y);
      }
      if (this.pendingCommentMemory && this.isCommentSendTap(targetNode, actionObj.thought ?? "")) {
        this.commitCommentMemory(this.pendingCommentMemory.fp, this.pendingCommentMemory.content);
        this.pendingCommentMemory = null;
        return { coordsInfo: pt, targetNode, extraNote: " [已确认发送并记入Memory]" };
      }
      if (!this.pendingCommentMemory && this.isCommentSendTap(targetNode, actionObj.thought ?? "")) {
        const directFp = this.activePostContext ?? this.stashedPostContext;
        if (directFp) {
          this.commitCommentMemory(directFp, "[商品评论]");
          return { coordsInfo: pt, targetNode, extraNote: " [已确认发送并记入Memory]" };
        }
      }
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
      const dur = computeSwipeDurationMs(p1, p2, stepWidth, stepHeight, actionObj.duration_ms);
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
      const typedText = String(actionObj.text ?? "");
      let focusCoords: Record<string, number> | undefined;
      const isCommentInput = isCommentTypingAction(actionObj.thought ?? "", typedText, actionObj);
      const resolveCommentPostFp = () => {
        const baseFp = this.activePostContext ?? this.stashedPostContext;
        if (actionObj.post_title?.trim() || actionObj.author?.trim()) {
          return extractPostFingerprint({
            currentApp: context?.currentApp ?? "",
            uiNodes,
            hintTitle: actionObj.post_title?.trim() || baseFp?.title,
            hintAuthor: actionObj.author?.trim() || baseFp?.author,
            thought: actionObj.thought,
          });
        }
        return (
          baseFp ??
          extractPostFingerprint({
            currentApp: context?.currentApp ?? "",
            uiNodes,
            thought: actionObj.thought,
          })
        );
      };
      if (this.memoryEnabled && isCommentInput) {
        const postFp = resolveCommentPostFp();
        const duplicateMem = findMatchingMemory(this.entityMemories, postFp, "commented");
        if (duplicateMem) {
          return {
            coordsInfo: focusCoords,
            targetNode,
            extraNote: ` [Memory防重拦截：文章「${duplicateMem.title}」已评论过，已跳过输入，请立即 back 返回]`,
          };
        }
      }
      const editNodes = uiNodes.filter((n) => /edittext/i.test(n.className || ""));
      const inspectNodes = targetNode && /edittext/i.test(targetNode.className || "") ? [targetNode] : editNodes;
      const hasAttachedTag = inspectNodes.some((n) => {
        const txt = `${n.text} ${n.descendantText}`.trim();
        if (!txt || /^(?:说点什么|留下你的想法|有话要说|写评论|添加评论|发表评论|输入评论)/.test(txt)) {
          return false;
        }
        return /#[^\s#]{2,}|^@[^\s]+/.test(txt);
      });
      const shouldClear = Boolean(actionObj.clear) && !hasAttachedTag;
      const skipTapForAttachedTag = Boolean(
        hasAttachedTag && isCommentInput && (!targetNode || /edittext/i.test(targetNode.className || "")),
      );
      if ((targetNode || hasFallbackCoords) && !skipTapForAttachedTag) {
        const pt = resolvePoint();
        focusCoords = pt;
        let injected = false;
        if (bridge?.hasControl(this.serial)) {
          const nx = toNorm(pt.x, stepWidth);
          const ny = toNorm(pt.y, stepHeight);
          if (bridge.injectTouch(this.serial, { action: "down", nx, ny, w: stepWidth, h: stepHeight })) {
            await Bun.sleep(45);
            bridge.injectTouch(this.serial, { action: "up", nx, ny, w: stepWidth, h: stepHeight });
            injected = true;
          }
        }
        if (!injected) {
          await this.adb.tap(this.serial, pt.x, pt.y);
        }
        await this.interruptibleSleep(200);
      }
      await this.adb.inputText(this.serial, typedText, { clear: shouldClear });
      let submitNote = "";
      if (actionObj.submit === true) {
        if (!bridge?.injectKeycode(this.serial, "KEYCODE_ENTER")) {
          await this.adb.keyevent(this.serial, "KEYCODE_ENTER");
        }
        submitNote = " [+回车提交]";
      }
      const personaCfg = this.extras?.personaConfig;
      let extraNote = "";
      if (isCommentInput) {
        const cleanComment = typedText.trim();
        if (cleanComment) {
          this.totalPostedCommentsCount += 1;
          this.postedComments.push(cleanComment);
          if (this.postedComments.length > 50) {
            this.postedComments.splice(0, this.postedComments.length - 50);
          }
        }
        const postFp = resolveCommentPostFp();
        if (postFp) {
          if (actionObj.submit === true) {
            this.commitCommentMemory(postFp, cleanComment);
            this.pendingCommentMemory = null;
          } else {
            this.pendingCommentMemory = { fp: postFp, content: cleanComment };
          }
        }
        if (personaCfg) {
          const rawLibId = Number(actionObj.library_item_id);
          let validLibId = Number.isInteger(rawLibId) && rawLibId > 0 ? rawLibId : null;
          if (validLibId === null && cleanComment && personaCfg.commentMode !== "ai_only") {
            const matched = personaCfg.getLibraryItems().find((it) => it.content.trim() === cleanComment);
            if (matched) validLibId = matched.id;
          }
          if (validLibId !== null) {
            this.usedLibraryItemIds.add(validLibId);
            personaCfg.onUseLibraryItem?.(validLibId);
            extraNote = ` [人设评论·内容库#${validLibId}]`;
          } else {
            extraNote = personaCfg.persona ? ` [人设评论·${personaCfg.persona.name}]` : " [评论输入]";
          }
        } else {
          extraNote = actionObj.submit === true ? " [评论发送·已记入Memory]" : " [评论已输入·待点击发送]";
        }
      }
      const normalizedTyped = typedText.replace(/\s+/g, " ").trim();
      const previewText = targetNode?.password
        ? "***"
        : normalizedTyped.length > 60
          ? `${normalizedTyped.slice(0, 60)}…`
          : normalizedTyped;
      const textNote = previewText ? ` [输入: "${previewText}"]` : "";
      return { coordsInfo: focusCoords, targetNode, extraNote: `${textNote}${extraNote}${submitNote}` };
    }
    if (action === "launch_app") {
      this.activePostContext = null;
      this.stashedPostContext = null;
      this.pendingCommentMemory = null;
      const rawUserId = actionObj.user_id;
      const explicitUserId =
        rawUserId !== undefined &&
        rawUserId !== null &&
        String(rawUserId).trim() !== "" &&
        Number.isInteger(Number(rawUserId))
          ? Number(rawUserId)
          : undefined;
      const rawApp = resolveAppTarget(actionObj);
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
      if (!this.allowCollect) {
        return {
          targetNode,
          extraNote: " [当前非采集任务，已忽略 collect，请继续正常操作或使用 Memory]",
        };
      }
      const allowedSpecs =
        this.extras?.collectFieldSpecs?.length
          ? this.extras.collectFieldSpecs
          : normalizeCollectFieldSpecs(this.extras?.collectFields);
      const baseMetaObj =
        actionObj.collected && !Array.isArray(actionObj.collected) && typeof actionObj.collected === "object"
          ? (actionObj.collected as Record<string, unknown>)
          : undefined;
      const activeEntryForRef =
        this.activeCollectedIndex !== null
          ? this.collectedEntries[this.activeCollectedIndex]
          : this.lastActiveCollectedIndex !== null
            ? this.collectedEntries[this.lastActiveCollectedIndex]
            : undefined;
      const isAppendingCommentsToActive =
        Boolean(activeEntryForRef) &&
        Array.isArray(actionObj.element_ids) &&
        actionObj.element_ids.length > 0 &&
        (!baseMetaObj ||
          (!cleanFieldText(baseMetaObj.title) && !cleanFieldText(baseMetaObj.author) && !cleanFieldText(baseMetaObj.content))) &&
        (allowedSpecs.some((f) => f.key === "comments" || f.key === "sub_comments") ||
          Boolean(activeEntryForRef?.payload.content) ||
          Array.isArray(activeEntryForRef?.payload.comments) ||
          /评论|回复/.test(this.task));
      const targetCommentField: "comments" | "sub_comments" =
        allowedSpecs.some((f) => f.key === "sub_comments") && !allowedSpecs.some((f) => f.key === "comments")
          ? "sub_comments"
          : "comments";
      const aggregatedCommentsItem = isAppendingCommentsToActive
        ? extractCollectedCommentsFromUiNodes(actionObj.element_ids, uiNodes, baseMetaObj, targetCommentField)
        : null;
      const rawRefItems =
        !aggregatedCommentsItem && Array.isArray(actionObj.element_ids) && actionObj.element_ids.length > 0
          ? extractCollectedFromUiNodes(actionObj.element_ids, uiNodes, baseMetaObj)
          : [];
      const effectiveActionObj: ActionPayload = aggregatedCommentsItem
        ? {
            ...actionObj,
            collected: aggregatedCommentsItem as unknown as CollectedPostPayload,
          }
        : rawRefItems.length > 0
          ? {
              ...actionObj,
              collected: (Array.isArray(actionObj.collected)
                ? [...rawRefItems, ...actionObj.collected]
                : rawRefItems) as unknown as CollectedPostPayload,
            }
          : actionObj;
      const items = normalizeCollectedPayloads(
        effectiveActionObj,
        context?.currentApp,
        allowedSpecs.length ? allowedSpecs : undefined,
      );
      if (!items.length) {
        throw new Error(
          allowedSpecs.length
            ? `collect 动作缺少符合模板要求的有效采集字段，请使用预设英文属性名：${allowedSpecs.map((f) => f.key).join(", ")}`
            : "collect 动作缺少有效的采集字段，请在 collected 中提供至少一个非空字段",
        );
      }
      const round = context?.round ?? 1;
      const step = this.totalSteps + 1;
      let insertedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      let primaryItem: CollectedPostPayload | undefined;
      let activeMatchedIndex: number | null = null;

      for (const item of items) {
        let candidate = item;
        let existingIdx = -1;
        const fallbackActiveIdx = this.activeCollectedIndex ?? this.lastActiveCollectedIndex;
        if (items.length === 1 && fallbackActiveIdx !== null) {
          const activeEntry = this.collectedEntries[fallbackActiveIdx];
          if (activeEntry && shouldAttachToActiveCollected(activeEntry.payload, item)) {
            candidate = {
              ...item,
              ...(!item.title && activeEntry.payload.title ? { title: activeEntry.payload.title } : {}),
              ...(!item.author && activeEntry.payload.author ? { author: activeEntry.payload.author } : {}),
              ...(!item.keyword && activeEntry.payload.keyword ? { keyword: activeEntry.payload.keyword } : {}),
              ...(!item.app_package && activeEntry.payload.app_package ? { app_package: activeEntry.payload.app_package } : {}),
            };
            existingIdx = fallbackActiveIdx;
          }
        }
        const key = getCollectedDedupKey(candidate);
        if (existingIdx < 0) {
          existingIdx = this.collectedEntries.findIndex((e) => e.key === key);
        }
        const existing = existingIdx >= 0 ? this.collectedEntries[existingIdx] : undefined;
        if (!existing) {
          const newIdx = this.collectedEntries.length;
          const entry: { key: string; payload: CollectedPostPayload; dbId?: number } = { key, payload: candidate };
          this.collectedEntries.push(entry);
          const collectRes = this.extras?.onCollect?.(candidate, { round, step });
          const returnedId =
            typeof collectRes === "number"
              ? collectRes
              : collectRes && typeof collectRes === "object" && typeof collectRes.id === "number"
                ? collectRes.id
                : undefined;
          if (returnedId !== undefined) entry.dbId = returnedId;
          insertedCount++;
          if (!primaryItem) primaryItem = candidate;
          activeMatchedIndex = newIdx;
        } else {
          const { merged, changed } = mergeCollectedPayloads(existing.payload, candidate);
          if (changed) {
            const previousPayload = existing.payload;
            existing.payload = merged;
            existing.key = getCollectedDedupKey(merged);
            const collectRes = this.extras?.onCollect?.(merged, {
              round,
              step,
              previousPayload,
              recordId: existing.dbId,
            });
            const returnedId =
              typeof collectRes === "number"
                ? collectRes
                : collectRes && typeof collectRes === "object" && typeof collectRes.id === "number"
                  ? collectRes.id
                  : undefined;
            if (returnedId !== undefined) existing.dbId = returnedId;
            updatedCount++;
            if (!primaryItem) primaryItem = merged;
          } else {
            skippedCount++;
          }
          activeMatchedIndex = existingIdx;
        }
      }

      this.activeCollectedIndex = items.length === 1 ? activeMatchedIndex : null;

      if (insertedCount === 0 && updatedCount === 0) {
        const dupLabel = summarizeCollectedPayload(items[0]!);
        return {
          targetNode,
          extraNote: ` [已跳过重复采集: ${dupLabel}（本轮已采集过，请勿重复计数，继续后续操作或返回）]`,
        };
      }

      const displayItem = primaryItem ?? items[0]!;
      const firstSummary = summarizeCollectedPayload(displayItem);
      const parts: string[] = [];
      if (insertedCount > 0) {
        const countNote = insertedCount > 1 ? ` 等 ${insertedCount} 条` : "";
        parts.push(`已采集: ${firstSummary}${countNote}`);
      }
      if (updatedCount > 0) {
        parts.push(`已补充更新 ${updatedCount} 条`);
      }
      if (skippedCount > 0) {
        parts.push(`跳过重复 ${skippedCount} 条`);
      }
      const allowedKeySet = allowedSpecs.length ? new Set(allowedSpecs.map((s) => s.key)) : null;
      const hints: string[] = [];
      const commentLen = Array.isArray(displayItem.comments) ? displayItem.comments.length : 0;
      const totalCommentCount = parsePositiveCount(displayItem.comments_count);
      if ((!allowedKeySet || allowedKeySet.has("comments")) && totalCommentCount > 0 && commentLen === 0) {
        hints.push(`评论区待补采（页面总评 ${displayItem.comments_count}，当前已采 0 条，请上滑进入评论区继续 collect）`);
      } else if (commentLen > 0) {
        hints.push(`已采评论 ${commentLen}${displayItem.comments_count ? `/${displayItem.comments_count}` : ""} 条`);
      }
      if (allowedKeySet?.has("author") && !displayItem.author) {
        hints.push("缺 author");
      }
      const hintSuffix = hints.length ? `；${hints.join("；")}` : "";
      return {
        targetNode,
        collected: displayItem,
        extraNote: ` [${parts.join("，")}${hintSuffix}]`,
      };
    }
    if (action === "back") {
      if (this.activePostContext) {
        this.stashedPostContext = this.activePostContext;
      }
      this.activePostContext = null;
      this.pendingCommentMemory = null;
      if (!bridge?.injectKeycode(this.serial, "KEYCODE_BACK")) {
        await this.adb.keyevent(this.serial, "KEYCODE_BACK");
      }
      return { targetNode };
    }
    if (action === "home") {
      this.activePostContext = null;
      this.stashedPostContext = null;
      this.pendingCommentMemory = null;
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

  private syncAccountId(rawAccountId: string, source: "ui" | "model"): void {
    if (!this.memoryEnabled) return;
    const nextId = normalizeAccountId(rawAccountId);
    if (!nextId || nextId === this.activeAccountId) return;
    if (source === "ui" && this.accountIdLocked) return;
    this.activeAccountId = nextId;
    this.pendingCommentMemory = null;
    if (this.extras?.loadMemoriesForAccount) {
      const loaded = this.extras.loadMemoriesForAccount(nextId).slice(-120);
      this.entityMemories.splice(0, this.entityMemories.length, ...loaded);
    }
    this.onEvent({
      type: "status",
      step: this.totalSteps,
      message: `已绑定账号 ID：${nextId}（帖子防重已隔离切换，当前共 ${this.entityMemories.length} 条记录）`,
    });
  }

  private commitCommentMemory(fp: PostFingerprint, content: string): void {
    if (!this.memoryEnabled) return;
    const already = findMatchingMemory(this.entityMemories, fp, "commented");
    if (already) return;
    const clean = content.trim().slice(0, 300);
    const memRecord: AgentMemoryRecord = {
      serial: this.serial,
      account_id: this.activeAccountId,
      app_package: fp.appPackage,
      entity_key: fp.entityKey,
      title: fp.title,
      author: fp.author,
      action_kind: "commented",
      content: clean,
      created_at: new Date().toISOString(),
    };
    this.entityMemories.push(memRecord);
    if (this.entityMemories.length > 200) {
      this.entityMemories.splice(0, this.entityMemories.length - 200);
    }
    this.extras?.onRecordMemory?.({
      serial: this.serial,
      account_id: this.activeAccountId,
      app_package: fp.appPackage,
      entity_key: fp.entityKey,
      title: fp.title,
      author: fp.author,
      action_kind: "commented",
      content: clean,
    });
  }

  private isCommentSendTap(targetNode?: UiNode, thought = ""): boolean {
    const label = `${targetNode?.text ?? ""} ${targetNode?.contentDesc ?? ""} ${targetNode?.descendantText ?? ""}`.trim();
    if (/^(?:发送|发表|发布|send|post)$/i.test(label)) return true;
    if (/发送|发表|发布|\bsend\b/i.test(label) && !/取消|关闭/.test(label)) return true;
    if (label) return false;
    const t = thought.trim();
    if (/不发送|未发送|无法发送|失败|(?:然后|再|之后|接着|以便|随后|准备|再去)(?:点击|按|点)/.test(t)) {
      return false;
    }
    return /(?:点击|按|点)(?:「|【|"|')?(?:发送|发表|发布)/i.test(t);
  }

  private async ensureReturnHomeIfNeeded(): Promise<boolean> {
    if (!this.stopDirective.returnHomeOnFinish || this.lastExecutedAction === "home") {
      return false;
    }
    const bridge = this.extras?.controlBridge;
    if (!bridge?.injectKeycode(this.serial, "KEYCODE_HOME")) {
      await this.adb.keyevent(this.serial, "KEYCODE_HOME");
    }
    this.lastExecutedAction = "home";
    return true;
  }

  private async runSingleRound(round: number, width: number, height: number): Promise<RoundOutcome> {
    const isLoop = this.loop.loopMode !== "once";
    const totalRounds = this.totalRoundsMeta();
    let roundStep = 1;
    this.lastTapNorm = null;
    this.consecutiveTapStreak = 0;
    this.consecutiveSwipeStreak = 0;
    this.activeCollectedIndex = null;
    this.lastActiveCollectedIndex = null;
    this.lastActionSummary = "";
    this.activePostContext = null;
    this.stashedPostContext = null;
    this.pendingCommentMemory = null;
    this.lastObservedApp = "";
    this.pendingHistoryOutcomeIdx = null;
    this.lastExecutedAction = "";
    this.macroRecording = null;
    this.macroCursor = null;
    this.macroWaitTries = 0;
    this.autoStreak = 0;
    this.roundFirstStepDone = false;

    while (true) {
      if (this.stopRequested) {
        this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
        return "stopped";
      }

      if (
        this.stopDirective.targetDurationSec !== undefined &&
        this.safety.elapsedSec() >= this.stopDirective.targetDurationSec
      ) {
        const wentHome = await this.ensureReturnHomeIfNeeded().catch(() => false);
        this.taskCompletedByDirective = true;
        this.onEvent({
          type: "finished",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: Math.max(0, roundStep - 1),
          message: `已达到任务设定运行时长 (${formatDurationLabel(this.stopDirective.targetDurationSec)})${wentHome ? "，已自动返回桌面" : ""}，任务完成`,
          action: "finish",
          elapsed_sec: this.safety.elapsedSec(),
        });
        return "round_finished";
      }

      if (this.stopDirective.targetSteps !== undefined && roundStep > this.stopDirective.targetSteps) {
        const wentHome = await this.ensureReturnHomeIfNeeded().catch(() => false);
        this.taskCompletedByDirective = true;
        this.onEvent({
          type: "finished",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: Math.max(0, roundStep - 1),
          message: `已达到任务设定步数 (${this.stopDirective.targetSteps} 步)${wentHome ? "，已自动返回桌面" : ""}，任务完成`,
          action: "finish",
          elapsed_sec: this.safety.elapsedSec(),
        });
        return "round_finished";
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
        const failSummary = `Step ${roundStep} [FAILED]: 观测/决策异常 -> ${msg.slice(0, 160)}`;
        this.lastActionSummary = failSummary;
        this.history.push(failSummary);
        this.pendingHistoryOutcomeIdx = null;
        await this.interruptibleSleep(1500);
        roundStep++;
        continue;
      }

      const { actionObj, uiNodes, currentApp, captureSource, stepWidth, stepHeight, captureMs, uiTreeMs, vlmMs } = obs;
      const action = normalizeActionName(actionObj.action);
      const thought = (actionObj.thought ?? "").trim();
      if (typeof actionObj.memory === "string" && actionObj.memory.trim()) {
        this.workingMemory = actionObj.memory.trim().slice(0, 400);
      }
      if (typeof actionObj.account_id === "string" && actionObj.account_id.trim()) {
        this.syncAccountId(actionObj.account_id, "model");
      }

      if (action === "finish") {
        const isFinalRound = !isLoop || (this.loop.loopMode === "count" && round >= totalRounds);
        const wentHome = isFinalRound ? await this.ensureReturnHomeIfNeeded().catch(() => false) : false;
        const baseReason = actionObj.reason || thought || (isLoop ? "本轮结束" : "任务已完成");
        this.onEvent({
          type: isLoop ? "status" : "finished",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          message: isLoop
            ? `${this.roundLabel(round)} 已完成：${baseReason}${wentHome ? "（已自动返回桌面）" : ""}`
            : `${baseReason}${wentHome ? "（已自动返回桌面）" : ""}`,
          thought,
          action: "finish",
          elapsed_sec: this.safety.elapsedSec(),
        });
        return "round_finished";
      }

      if (action === "abort_loop") {
        const wentHome = await this.ensureReturnHomeIfNeeded().catch(() => false);
        this.onEvent({
          type: "finished",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          message: `模型主动结束全部循环: ${actionObj.reason || thought || "循环目标已完成"}${wentHome ? "（已自动返回桌面）" : ""}`,
          thought,
          action: "abort_loop",
          elapsed_sec: this.safety.elapsedSec(),
        });
        return "aborted";
      }

      if (action === "take_over") {
        const reason = (actionObj.reason || thought || "需要人工处理（来电/验证码/登录/支付）").trim();
        this.onEvent({
          type: "confirm_required",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          message: `需要人工接管（${reason}）。请处理完成后点击「允许继续」恢复运行。`,
          thought,
          action: "take_over",
          elapsed_sec: this.safety.elapsedSec(),
        });
        const pauseT0 = Date.now();
        const approved = await this.waitForConfirmation();
        this.safety.addPausedMs(Date.now() - pauseT0);
        if (this.stopRequested || !approved) {
          this.emitInterrupted(round, roundStep, `人工接管暂停后任务已取消: ${reason}`, {
            thought,
            action: "take_over",
          });
          return "stopped";
        }
        this.safety.resetSameScreen();
        this.safety.resetActionStreak();
        const resumeSummary = `Step ${roundStep} [take_over]: 人工接管已完成（${reason.slice(0, 120)}），请重新观察当前屏幕继续原任务`;
        this.lastActionSummary = resumeSummary;
        this.history.push(resumeSummary);
        this.pendingHistoryOutcomeIdx = null;
        this.onEvent({
          type: "status",
          step: this.totalSteps,
          round,
          total_rounds: totalRounds,
          round_step: roundStep,
          action: "take_over",
          message: "人工接管已完成，正在重新观察屏幕并继续执行…",
          elapsed_sec: this.safety.elapsedSec(),
        });
        roundStep++;
        continue;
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
        const sig = buildActionRepeatSignature(action, actionObj);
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
        const failTarget = action === "launch_app" ? `(${resolveAppTarget(actionObj)})` : "";
        const failSummary = `Step ${roundStep} [FAILED]: ${action}${failTarget} -> ${msg.slice(0, 160)}`;
        this.lastActionSummary = failSummary;
        this.history.push(failSummary);
        this.pendingHistoryOutcomeIdx = null;
        await this.interruptibleSleep(1200);
        roundStep++;
        continue;
      }
      const actionMs = Date.now() - actionT0;

      if (action === "wait" && this.stopRequested) {
        this.emitInterrupted(round, roundStep, "用户手动触发了紧急停止。");
        return "stopped";
      }

      if (action === "wait" || (action === "collect" && collectedItem)) {
        this.safety.resetSameScreen();
      }
      if (action === "home" || action === "launch_app") {
        this.activeCollectedIndex = null;
        this.lastActiveCollectedIndex = null;
      } else if (action === "back") {
        if (this.activeCollectedIndex !== null) {
          this.lastActiveCollectedIndex = this.activeCollectedIndex;
        }
        this.activeCollectedIndex = null;
      } else if (action === "type") {
        if (this.activeCollectedIndex !== null) {
          this.lastActiveCollectedIndex = this.activeCollectedIndex;
        }
        this.activeCollectedIndex = null;
      } else if (action === "tap") {
        if (this.activeCollectedIndex === null) {
          this.lastActiveCollectedIndex = null;
        }
      } else if (action === "collect") {
        this.lastActiveCollectedIndex = null;
      }
      if (action === "tap" && coordsInfo && typeof coordsInfo.x === "number" && typeof coordsInfo.y === "number") {
        this.consecutiveTapStreak += 1;
        this.lastTapNorm = {
          nx: pixelToNorm1000(coordsInfo.x, stepWidth),
          ny: pixelToNorm1000(coordsInfo.y, stepHeight),
        };
      } else {
        this.consecutiveTapStreak = 0;
        this.lastTapNorm = null;
      }
      if (action === "swipe") {
        this.consecutiveSwipeStreak += 1;
      } else {
        this.consecutiveSwipeStreak = 0;
      }
      if (!obs.synthetic) this.trackCommentMacro(action, targetNode, stepWidth, stepHeight);
      this.totalSteps++;
      this.lastExecutedAction = action;
      const nodeNote = targetNode
        ? ` [控件#${targetNode.id}:${targetNode.text || targetNode.contentDesc || targetNode.descendantText || targetNode.resourceId || targetNode.className}]`
        : "";
      let historyCoordsNote = "";
      if (coordsInfo) {
        if ((action === "tap" || action === "long_press") && typeof coordsInfo.x === "number" && typeof coordsInfo.y === "number") {
          historyCoordsNote = ` norm=(${pixelToNorm1000(coordsInfo.x, stepWidth)},${pixelToNorm1000(coordsInfo.y, stepHeight)})`;
        } else if (
          action === "swipe" &&
          typeof coordsInfo.x === "number" &&
          typeof coordsInfo.y === "number" &&
          typeof coordsInfo.x2 === "number" &&
          typeof coordsInfo.y2 === "number"
        ) {
          historyCoordsNote = ` norm=(${pixelToNorm1000(coordsInfo.x, stepWidth)},${pixelToNorm1000(coordsInfo.y, stepHeight)})->(${pixelToNorm1000(coordsInfo.x2, stepWidth)},${pixelToNorm1000(coordsInfo.y2, stepHeight)})`;
        } else {
          historyCoordsNote = ` ${JSON.stringify(coordsInfo)}`;
        }
      }
      const stepEntry = `Step ${roundStep}: ${action}${nodeNote}${extraNote}${historyCoordsNote}`;
      this.lastActionSummary = stepEntry;
      this.history.push(`${stepEntry} - ${thought}`);
      this.pendingHistoryOutcomeIdx = this.history.length - 1;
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
            ? 650
            : 300
          : (ACTION_MIN_SETTLE_MS[action] ?? 0);
      const settleMs =
        action === "collect"
          ? 0
          : action === "wait"
            ? Math.min(250, baseDelayMs)
            : Math.max(baseDelayMs, minSettle);
      if (settleMs > 0) await this.interruptibleSleep(settleMs);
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
      if (this.macroEnabled && this.commentRefPath && this.autoPushCommentImage && this.adb.pushImageToGallery) {
        try {
          const pushed = await this.adb.pushImageToGallery(
            this.serial,
            this.commentRefPath,
            this.extras?.preferredAppUser ?? null,
            "comment_img",
          );
          this.pushedCommentImageRemotePath = pushed.remotePath;
          this.onEvent({
            type: "status",
            step: 0,
            round: 1,
            total_rounds: totalRounds,
            message: `已自动推送评论配图到手机相册首位（${pushed.remotePath}）`,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.onEvent({
            type: "status",
            step: 0,
            round: 1,
            total_rounds: totalRounds,
            message: `自动推送评论配图失败，将使用相册内已有图片匹配: ${msg}`,
          });
        }
      }
      try {
        const imeResult = await this.adb.switchToAdbKeyboard?.(this.serial);
        if (imeResult?.switched) {
          this.onEvent({
            type: "status",
            step: 0,
            round: 1,
            total_rounds: totalRounds,
            message: "已自动切换为 ADBKeyBoard 输入法（任务结束后自动恢复）。",
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.onEvent({
          type: "status",
          step: 0,
          round: 1,
          total_rounds: totalRounds,
          message: `自动切换 ADBKeyBoard 输入法失败，将继续执行: ${msg}`,
        });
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

        for (const entry of this.collectedEntries) {
          const kw = entry.payload.keyword ? `[${entry.payload.keyword}] ` : "";
          const label = `${kw}${summarizeCollectedPayload(entry.payload)}`;
          if (!this.previousRoundsCollectedSummaries.includes(label)) {
            this.previousRoundsCollectedSummaries.push(label);
          }
        }
        this.history.length = 0;
        this.collectedEntries.length = 0;
        this.safety.resetRound();

        const outcome = await this.runSingleRound(round, width, height);
        if (this.taskCompletedByDirective || outcome === "stopped" || outcome === "aborted") {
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
      if (this.pushedCommentImageRemotePath) {
        await this.adb.removeGalleryImage?.(
          this.serial,
          this.pushedCommentImageRemotePath,
          this.extras?.preferredAppUser ?? null,
        ).catch(() => {});
        this.pushedCommentImageRemotePath = null;
      }
      await this.adb.restorePreviousIme?.(this.serial).catch(() => {});
    }
  }
}
