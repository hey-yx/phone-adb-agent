import type { UiNode } from "./ui-tree";

/**
 * 混合模式（非 AI + AI）：把「可由规则判定」的步骤从模型调用里拿掉。
 * - 列表页按任务关键词预筛卡片，命中直接点进；没有命中直接下滑；
 * - 控件树健康时省略截图（纯文字请求，视觉 token 大幅减少）。
 * 所有规则在不确定时都返回 null / true，让模型接管。
 */

const AD_RE = /广告|赞助|立即咨询|直播中/;
const UI_STOP_KEYWORDS = new Set([
  "图片",
  "相册",
  "下一步",
  "完成",
  "发送",
  "返回",
  "取消",
  "确定",
  "广告",
  "赞助",
  "立即咨询",
  "说点什么",
  "暂不支持发评",
  "最近使用",
  "收藏",
  "表情",
  "笑脸",
  "加号",
  "推荐",
  "最新",
  "综合",
  "图文",
  "视频",
  "全部",
  "更多",
  "关闭",
  "清空",
  "删除",
  "搜索",
  "打开",
  "点击",
]);

/** 从任务文本里提取「A / B / C」形式的关键词列表（至少 2 项），过滤常见 UI 控件词。 */
export function extractTaskKeywords(task: string): string[] {
  const out: string[] = [];
  const re = /([\u4e00-\u9fa5A-Za-z0-9]{2,12})(?:\s*[\/／、|]\s*([\u4e00-\u9fa5A-Za-z0-9]{2,12}))+/g;
  for (const m of task.matchAll(re)) {
    for (const tok of m[0].split(/\s*[\/／、|]\s*/)) {
      const t = tok.trim();
      if (t.length >= 2 && t.length <= 12 && !UI_STOP_KEYWORDS.has(t) && !out.includes(t)) {
        out.push(t);
      }
    }
  }
  return out.slice(0, 10);
}

function labelOf(n: UiNode): string {
  return (n.text || n.contentDesc || n.descendantText || "").trim();
}

export function normalizeTitle(s: string): string {
  return s.replace(/[\s…\.\u3000#]/g, "").slice(0, 12);
}

function titleSeen(title: string, seen: Iterable<string>): boolean {
  const key = normalizeTitle(title);
  if (key.length < 4) return false;
  for (const s of seen) {
    const k = normalizeTitle(s);
    if (k.length < 4) continue;
    if (k.startsWith(key.slice(0, 8)) || key.startsWith(k.slice(0, 8))) return true;
  }
  return false;
}

/** 是否是可上下滑动的内容列表页（有大面积可滚动容器）。 */
export function isScrollableListPage(nodes: UiNode[], screenW: number, screenH: number): boolean {
  if (nodes.length < 8) return false;
  return nodes.some(
    (n) =>
      n.scrollable &&
      n.bounds.y2 - n.bounds.y1 >= screenH * 0.45 &&
      n.bounds.x2 - n.bounds.x1 >= screenW * 0.6,
  );
}

/** 顶部搜索栏里是否已有任务关键词（即当前是搜索结果页，而不是首页推荐流或无关搜索结果）。 */
export function hasSearchQuery(nodes: UiNode[], keywords: string[], screenH: number): boolean {
  return nodes.some((n) => {
    if (n.center.y / Math.max(1, screenH) >= 0.14) return false;
    const isSearchBox =
      /edittext/i.test(n.className || "") || /search|query|keyword/i.test(n.resourceId || "");
    if (!isSearchBox) return false;
    const label = labelOf(n);
    return label.length > 0 && keywords.some((k) => label.includes(k));
  });
}

/** 在列表页里挑出第一张「命中关键词、非广告、未处理过」的卡片。 */
export function pickKeywordCard(
  nodes: UiNode[],
  keywords: string[],
  screenW: number,
  screenH: number,
  seenTitles: Iterable<string>,
): UiNode | null {
  const seen = [...seenTitles];
  const cands: UiNode[] = [];
  for (const n of nodes) {
    if (/edittext/i.test(n.className || "")) continue;
    const label = labelOf(n);
    if (label.length < 6 || label.length > 120) continue;
    const kw = keywords.find((k) => label.includes(k));
    if (!kw) continue;
    // 搜索框 / 联想词 / 标签页本身几乎只含关键词，卡片标题一定更长
    if (label.length < kw.length + 4) continue;
    if (AD_RE.test(label)) continue;
    const cy = n.center.y / Math.max(1, screenH);
    if (cy < 0.14 || cy > 0.92) continue;
    if (n.bounds.x2 <= 0 || n.bounds.x1 >= screenW) continue;
    if (titleSeen(label, seen)) continue;
    cands.push(n);
  }
  cands.sort((a, b) => a.bounds.y1 - b.bounds.y1 || a.bounds.x1 - b.bounds.x1);
  return cands[0] ?? null;
}

export interface ImageNeedInput {
  hybrid: boolean;
  nodeCount: number;
  lastTapFailed: boolean;
  lastStepFailed: boolean;
  stepsSinceImage: number;
  isFirstStepOfRound: boolean;
  /** 页面类型需要视觉（相册/评论面板/大量无文字控件）或上一步是等待截图。 */
  needVision?: boolean;
}

/** 无文字/描述的可点击控件占比过高时（图标、缩略图为主的页面），控件树不足以决策。 */
export function mostlyUnlabeled(nodes: UiNode[]): boolean {
  const clickable = nodes.filter((n) => n.clickable);
  if (clickable.length < 4) return false;
  const bare = clickable.filter((n) => !labelOf(n)).length;
  return bare / clickable.length > 0.5;
}

/** 本步是否需要附带截图（不确定时一律附带）。 */
export function shouldAttachScreenshot(i: ImageNeedInput): boolean {
  if (!i.hybrid) return true;
  if (i.nodeCount < 8) return true;
  if (i.lastTapFailed || i.lastStepFailed) return true;
  if (i.isFirstStepOfRound || i.needVision) return true;
  return i.stepsSinceImage >= 5;
}
