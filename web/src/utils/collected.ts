import { fmtTime } from "../api/client";
import type { CollectedPostRecord, CollectFieldSpec } from "../types";

const PLACEHOLDER_RE = /^(?:无|暂无|没有|未显示|未展示|none|null|n\/a|-+|—+|无#?话题标签)$/i;

const FIELD_ALIASES = {
  keyword: ["keyword", "search_keyword", "query", "channel", "关键词", "搜索关键词", "当前搜索关键词"],
  noteType: ["note_type", "type", "笔记类型", "内容类型"],
  title: ["title", "headline", "标题", "笔记标题", "文章标题"],
  author: ["author", "nickname", "user", "作者", "作者昵称", "发布者", "博主"],
  content: ["content", "body", "desc", "text", "正文", "正文内容", "发帖正文", "发帖正文内容", "帖子正文", "内容"],
  tags: ["tags", "topics", "topic_tags", "hashtags", "话题标签", "标签", "话题"],
  likes: ["likes", "like_count", "likes_count", "点赞数", "点赞"],
  collects: ["collects", "collect_count", "collects_count", "favorites", "收藏数", "收藏"],
  commentsCount: ["comments_count", "comment_count", "comments_num", "评论数", "评论数量"],
  publishInfo: ["publish_info", "publish_time", "post_time", "time", "location", "发布时间", "发布信息"],
  comments: ["comments", "精选评论", "评论列表", "热评", "评论"],
  appPackage: ["app_package"],
} as const;

const CONSUMED_RAW_KEYS = new Set<string>(Object.values(FIELD_ALIASES).flat());

function cleanScalar(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "number" || typeof val === "boolean") return String(val).trim();
  if (typeof val === "string") {
    const trimmed = val.trim();
    return PLACEHOLDER_RE.test(trimmed) ? "" : trimmed;
  }
  if (Array.isArray(val)) {
    const parts = val.map((item) => cleanScalar(item)).filter(Boolean);
    return parts.join("  ");
  }
  if (typeof val === "object") {
    const serialized = JSON.stringify(val);
    return serialized && serialized !== "{}" ? serialized : "";
  }
  return "";
}

function parseJsonStringArray(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.map((v) => cleanScalar(v)).filter(Boolean);
    }
  } catch {
    // fallback below
  }
  return [];
}

function normalizeStringList(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((v) => cleanScalar(v)).filter(Boolean);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return [];
    return trimmed
      .split(/[,，、;\n]+/)
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !PLACEHOLDER_RE.test(s));
  }
  return [];
}

function parseRawObject(rawJson: string): Record<string, unknown> {
  if (!rawJson) return {};
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function pickFromRaw(rawObj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    if (key in rawObj) {
      const text = cleanScalar(rawObj[key]);
      if (text) return text;
    }
  }
  return "";
}

function pickListFromRaw(rawObj: Record<string, unknown>, keys: readonly string[]): string[] {
  for (const key of keys) {
    if (key in rawObj) {
      const list = normalizeStringList(rawObj[key]);
      if (list.length) return list;
    }
  }
  return [];
}

export interface ParsedCollectedPost {
  keyword: string;
  noteType: string;
  title: string;
  author: string;
  content: string;
  tags: string[];
  likes: string;
  collects: string;
  commentsCount: string;
  publishInfo: string;
  comments: string[];
  appPackage: string;
  customFields: Array<{ key: string; value: string }>;
  displayTitle: string;
  displaySubtitle: string;
  sourceSummary: string;
  mainSummary: string;
  extraSummary: string;
}

export function parseCollectedPost(
  post: CollectedPostRecord,
  fieldLabelMap: Record<string, string> = {},
): ParsedCollectedPost {
  const rawObj = parseRawObject(post.raw_json);

  const keyword = cleanScalar(post.keyword) || pickFromRaw(rawObj, FIELD_ALIASES.keyword);
  const noteType = cleanScalar(post.note_type) || pickFromRaw(rawObj, FIELD_ALIASES.noteType);
  const title = cleanScalar(post.title) || pickFromRaw(rawObj, FIELD_ALIASES.title);
  const author = cleanScalar(post.author) || pickFromRaw(rawObj, FIELD_ALIASES.author);
  const content = cleanScalar(post.content) || pickFromRaw(rawObj, FIELD_ALIASES.content);

  const dbTags = parseJsonStringArray(post.tags_json);
  const tags = dbTags.length ? dbTags : pickListFromRaw(rawObj, FIELD_ALIASES.tags);

  const likes = cleanScalar(post.likes) || pickFromRaw(rawObj, FIELD_ALIASES.likes);
  const collects = cleanScalar(post.collects) || pickFromRaw(rawObj, FIELD_ALIASES.collects);
  let commentsCount = cleanScalar(post.comments_count) || pickFromRaw(rawObj, FIELD_ALIASES.commentsCount);
  const publishInfo = cleanScalar(post.publish_info) || pickFromRaw(rawObj, FIELD_ALIASES.publishInfo);

  const dbComments = parseJsonStringArray(post.comments_json);
  let comments = dbComments.length ? dbComments : pickListFromRaw(rawObj, FIELD_ALIASES.comments);
  if (!commentsCount && comments.length === 1 && /^\d+(?:\.\d+)?[wWkK万千+]?$/.test(comments[0]!)) {
    commentsCount = comments[0]!;
    comments = [];
  }

  const appPackage = cleanScalar(post.app_package) || pickFromRaw(rawObj, FIELD_ALIASES.appPackage);

  const customFields: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(rawObj)) {
    if (CONSUMED_RAW_KEYS.has(k)) continue;
    const value = cleanScalar(v);
    if (value) customFields.push({ key: k, value });
  }

  const displayLabelFor = (k: string) => fieldLabelMap[k] || k;

  const hasStandardMain = Boolean(title || content);
  const mainSummary = hasStandardMain
    ? [title ? `《${title}》` : "", content].filter(Boolean).join(" ")
    : customFields.length
      ? `${displayLabelFor(customFields[0]!.key)}: ${customFields[0]!.value}`
      : tags.length
        ? tags.join(" ")
        : comments.length
          ? comments.join(" | ")
          : "—";

  const remainingCustom = hasStandardMain ? customFields : customFields.slice(1);
  const customExtraText = remainingCustom.map((f) => `${displayLabelFor(f.key)}: ${f.value}`).join(" · ");

  const extraSummary = [
    author,
    likes ? `${fieldLabelMap.likes || "赞"} ${likes}` : "",
    collects ? `${fieldLabelMap.collects || "藏"} ${collects}` : "",
    commentsCount ? `${fieldLabelMap.comments_count || "评"} ${commentsCount}` : "",
    publishInfo,
    hasStandardMain || customFields.length ? (tags.length ? tags.slice(0, 3).join(" ") : "") : "",
    customExtraText,
  ]
    .filter(Boolean)
    .join(" · ");

  const sourceSummary = [keyword, noteType, appPackage].filter(Boolean).join(" · ") || post.serial || "—";

  const displayTitle = title
    ? `《${title}》`
    : content
      ? content.slice(0, 36)
      : customFields.length
        ? `${displayLabelFor(customFields[0]!.key)}: ${customFields[0]!.value.slice(0, 32)}`
        : `采集内容 #${post.id}`;

  const displaySubtitle = [author || appPackage || post.serial || "采集记录", fmtTime(post.created_at)]
    .filter(Boolean)
    .join(" · ");

  return {
    keyword,
    noteType,
    title,
    author,
    content,
    tags,
    likes,
    collects,
    commentsCount,
    publishInfo,
    comments,
    appPackage,
    customFields,
    displayTitle,
    displaySubtitle,
    sourceSummary,
    mainSummary,
    extraSummary,
  };
}

export function buildCollectedDetailPairs(
  post: CollectedPostRecord,
  fieldLabelMap: Record<string, string> = {},
): Array<[string, string, boolean]> {
  const parsed = parseCollectedPost(post, fieldLabelMap);
  const pairs: Array<[string, string, boolean]> = [];
  const labelFor = (key: string, fallback: string) => fieldLabelMap[key] || fallback;

  if (parsed.keyword || parsed.noteType) {
    const label =
      parsed.keyword && parsed.noteType
        ? `${labelFor("keyword", "关键词")} / ${labelFor("note_type", "类型")}`
        : parsed.keyword
          ? labelFor("keyword", "关键词")
          : labelFor("note_type", "类型");
    pairs.push([label, [parsed.keyword, parsed.noteType].filter(Boolean).join(" · "), false]);
  }
  if (parsed.title) pairs.push([labelFor("title", "标题 / 名称"), parsed.title, false]);
  if (parsed.author) pairs.push([labelFor("author", "作者 / 发布者"), parsed.author, false]);

  const interact = [
    parsed.likes ? `${labelFor("likes", "点赞")} ${parsed.likes}` : "",
    parsed.collects ? `${labelFor("collects", "收藏")} ${parsed.collects}` : "",
    parsed.commentsCount ? `${labelFor("comments_count", "评论")} ${parsed.commentsCount}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (interact) pairs.push(["互动数据", interact, false]);

  if (parsed.publishInfo) pairs.push([labelFor("publish_info", "补充信息"), parsed.publishInfo, false]);
  if (parsed.tags.length) pairs.push([labelFor("tags", "标签"), parsed.tags.join("  "), false]);
  if (parsed.content) pairs.push([labelFor("content", "正文 / 详情"), parsed.content, false]);
  if (parsed.comments.length) {
    pairs.push([
      labelFor("comments", "精选评论"),
      parsed.comments.map((c, i) => `${i + 1}. ${c}`).join("\n"),
      false,
    ]);
  }

  for (const field of parsed.customFields) {
    pairs.push([fieldLabelMap[field.key] || field.key, field.value, false]);
  }

  pairs.push(["来源设备 / 应用", `${post.serial}${parsed.appPackage ? ` · ${parsed.appPackage}` : ""}`, true]);
  pairs.push(["采集时间", fmtTime(post.created_at), true]);
  return pairs;
}

export interface DynamicCollectedColumn {
  key: string;
  label: string;
  wide: boolean;
}

export interface DynamicCollectedRow {
  post: CollectedPostRecord;
  cells: Record<string, string>;
  detailPairs: Array<[string, string, boolean]>;
}

const STANDARD_COLUMN_DEFS: Array<{
  key: string;
  rawKey: string;
  label: string;
  wide: boolean;
  get: (p: ParsedCollectedPost) => string;
}> = [
  { key: "keyword", rawKey: "keyword", label: "关键词", wide: false, get: (p) => p.keyword },
  { key: "noteType", rawKey: "note_type", label: "类型", wide: false, get: (p) => p.noteType },
  { key: "title", rawKey: "title", label: "标题", wide: true, get: (p) => p.title },
  { key: "author", rawKey: "author", label: "作者", wide: false, get: (p) => p.author },
  { key: "content", rawKey: "content", label: "正文内容", wide: true, get: (p) => p.content },
  { key: "tags", rawKey: "tags", label: "标签", wide: true, get: (p) => p.tags.join(" ") },
  { key: "likes", rawKey: "likes", label: "点赞", wide: false, get: (p) => p.likes },
  { key: "collects", rawKey: "collects", label: "收藏", wide: false, get: (p) => p.collects },
  { key: "commentsCount", rawKey: "comments_count", label: "评论数", wide: false, get: (p) => p.commentsCount },
  { key: "publishInfo", rawKey: "publish_info", label: "补充信息", wide: false, get: (p) => p.publishInfo },
  { key: "comments", rawKey: "comments", label: "精选评论", wide: true, get: (p) => p.comments.join(" | ") },
];

const PLANNED_KEY_TO_STD_KEY = new Map<string, string>();
for (const [stdKey, aliases] of Object.entries(FIELD_ALIASES)) {
  if (stdKey === "appPackage") continue;
  for (const alias of aliases) {
    PLANNED_KEY_TO_STD_KEY.set(alias, stdKey);
  }
}

export function buildDynamicCollectedTable(
  posts: CollectedPostRecord[],
  plannedFields: Array<CollectFieldSpec | string> = [],
  fieldLabelMap: Record<string, string> = {},
): {
  columns: DynamicCollectedColumn[];
  rows: DynamicCollectedRow[];
} {
  const mergedLabelMap: Record<string, string> = { ...fieldLabelMap };
  for (const item of plannedFields) {
    if (item && typeof item === "object") {
      if (item.key && item.label) mergedLabelMap[item.key] = item.label;
    }
  }

  const parsedList = posts.map((post) => ({
    post,
    parsed: parseCollectedPost(post, mergedLabelMap),
    detailPairs: buildCollectedDetailPairs(post, mergedLabelMap),
  }));

  const candidateCols: DynamicCollectedColumn[] = [];
  const seenKeys = new Set<string>();

  for (const def of STANDARD_COLUMN_DEFS) {
    if (parsedList.some((item) => def.get(item.parsed) !== "")) {
      candidateCols.push({ key: def.key, label: mergedLabelMap[def.rawKey] || def.label, wide: def.wide });
      seenKeys.add(def.key);
    }
  }

  for (const item of parsedList) {
    for (const field of item.parsed.customFields) {
      const colKey = `custom:${field.key}`;
      if (!seenKeys.has(colKey)) {
        seenKeys.add(colKey);
        const maxLen = parsedList.reduce((acc, entry) => {
          const found = entry.parsed.customFields.find((f) => f.key === field.key);
          return Math.max(acc, found ? found.value.length : 0);
        }, 0);
        candidateCols.push({ key: colKey, label: mergedLabelMap[field.key] || field.key, wide: maxLen > 24 });
      }
    }
  }

  // Respect planned field order first, then append any additional fields actually collected
  const columns: DynamicCollectedColumn[] = [];
  const pushed = new Set<string>();
  const colByKey = new Map(candidateCols.map((c) => [c.key, c]));

  for (const planned of plannedFields) {
    const rawKey = typeof planned === "string" ? planned.trim() : planned.key.trim();
    const rawLabel = typeof planned === "string" ? rawKey : (planned.label.trim() || rawKey);
    if (!rawKey) continue;
    const customCol = colByKey.get(`custom:${rawKey}`);
    if (customCol && !pushed.has(customCol.key)) {
      columns.push({ ...customCol, label: rawLabel });
      pushed.add(customCol.key);
      continue;
    }
    const stdKey = PLANNED_KEY_TO_STD_KEY.get(rawKey) ?? PLANNED_KEY_TO_STD_KEY.get(rawLabel);
    const stdCol = stdKey ? colByKey.get(stdKey) : undefined;
    if (stdCol && !pushed.has(stdCol.key)) {
      columns.push({ ...stdCol, label: rawLabel });
      pushed.add(stdCol.key);
    }
  }

  for (const col of candidateCols) {
    if (!pushed.has(col.key)) {
      columns.push(col);
      pushed.add(col.key);
    }
  }

  if (columns.length === 0 && parsedList.length > 0) {
    columns.push({ key: "appPackage", label: "应用", wide: false });
  }

  const rows: DynamicCollectedRow[] = parsedList.map(({ post, parsed, detailPairs }) => {
    const cells: Record<string, string> = {};
    for (const def of STANDARD_COLUMN_DEFS) {
      const val = def.get(parsed);
      if (val) cells[def.key] = val;
    }
    for (const field of parsed.customFields) {
      cells[`custom:${field.key}`] = field.value;
    }
    if (parsed.appPackage) {
      cells.appPackage = parsed.appPackage;
    }
    return { post, cells, detailPairs };
  });

  return { columns, rows };
}

const APP_PACKAGE_LABELS: Record<string, string> = {
  "com.xingin.xhs": "小红书",
  "com.ss.android.ugc.aweme": "抖音",
  "com.taobao.idlefish": "闲鱼",
  "com.taobao.taobao": "淘宝",
  "com.xunmeng.pinduoduo": "拼多多",
  "com.tencent.mm": "微信",
  "com.zhihu.android": "知乎",
  "tv.danmaku.bili": "哔哩哔哩",
  "com.sina.weibo": "微博",
  "com.smile.gifmaker": "快手",
  "com.dianping.v1": "大众点评",
  "com.sankuai.meituan": "美团",
  "com.jingdong.app.mall": "京东",
};

export function formatAppPackageName(pkg: string): string {
  const clean = pkg.trim();
  if (!clean) return "";
  return APP_PACKAGE_LABELS[clean] || clean;
}

export function formatCollectedFieldValue(raw: string): string {
  if (!raw) return "";
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .trim();
  if (!text) return "";

  if ((text.startsWith("{") && text.endsWith("}")) || (text.startsWith("[") && text.endsWith("]"))) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        const primitives = parsed.every(
          (v) => v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean",
        );
        if (primitives) {
          const items = parsed.map((v) => String(v ?? "").trim()).filter(Boolean);
          if (items.length > 1) {
            return items.map((item, idx) => `${idx + 1}. ${item}`).join("\n");
          }
          return items[0] ?? "";
        }
      }
      return JSON.stringify(parsed, null, 2);
    } catch {
      // not strict JSON, continue preserving original layout
    }
  }

  return text
    .replace(/\n{4,}/g, "\n\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
}

export function formatCollectedAsText(
  post: CollectedPostRecord,
  fieldLabelMap: Record<string, string> = {},
): string {
  const parsed = parseCollectedPost(post, fieldLabelMap);
  const labelFor = (key: string, fallback: string) => fieldLabelMap[key] || fallback;
  const lines: string[] = [];

  if (parsed.title) lines.push(`${labelFor("title", "标题")}：${parsed.title}`);
  if (parsed.author) lines.push(`${labelFor("author", "作者")}：${parsed.author}`);

  const metaParts = [
    parsed.appPackage ? `应用：${formatAppPackageName(parsed.appPackage)}` : "",
    parsed.keyword ? `${labelFor("keyword", "关键词")}：${parsed.keyword}` : "",
    parsed.noteType ? `${labelFor("note_type", "类型")}：${parsed.noteType}` : "",
    parsed.publishInfo ? `${labelFor("publish_info", "发布时间")}：${parsed.publishInfo}` : "",
  ].filter(Boolean);
  if (metaParts.length) lines.push(metaParts.join(" | "));

  const statsParts = [
    parsed.likes ? `${labelFor("likes", "点赞")} ${parsed.likes}` : "",
    parsed.collects ? `${labelFor("collects", "收藏")} ${parsed.collects}` : "",
    parsed.commentsCount ? `${labelFor("comments_count", "评论")} ${parsed.commentsCount}` : "",
  ].filter(Boolean);
  if (statsParts.length) lines.push(`互动：${statsParts.join(" · ")}`);

  if (parsed.tags.length) {
    lines.push(`${labelFor("tags", "标签")}：${parsed.tags.map((t) => (t.startsWith("#") ? t : `#${t}`)).join(" ")}`);
  }

  if (parsed.content) {
    lines.push("", `${labelFor("content", "正文内容")}：`, formatCollectedFieldValue(parsed.content));
  }

  if (parsed.customFields.length) {
    lines.push("");
    for (const f of parsed.customFields) {
      const formattedVal = formatCollectedFieldValue(f.value);
      if (formattedVal.includes("\n")) {
        lines.push(`${fieldLabelMap[f.key] || f.key}：\n${formattedVal}`);
      } else {
        lines.push(`${fieldLabelMap[f.key] || f.key}：${formattedVal}`);
      }
    }
  }

  if (parsed.comments.length) {
    lines.push("", `${labelFor("comments", "精选评论")}：`);
    parsed.comments.forEach((c, idx) => lines.push(`${idx + 1}. ${formatCollectedFieldValue(c)}`));
  }

  return lines.join("\n").trim();
}
