import { extractAppPackage } from "./adb";
import type { UiNode } from "./ui-tree";

export type MemoryActionKind = "commented" | "interacted";

export interface AgentMemoryRecord {
  id?: number;
  serial: string;
  account_id?: string;
  app_package: string;
  entity_key: string;
  title: string;
  author: string;
  action_kind: MemoryActionKind;
  content: string;
  created_at: string;
}

/** Normalizes an app account identifier for Memory isolation. */
export function normalizeAccountId(raw?: string | null): string {
  return (raw ?? "").trim().replace(/\s+/g, "").slice(0, 64);
}

export interface PostFingerprint {
  appPackage: string;
  entityKey: string;
  title: string;
  author: string;
}

const UI_NOISE_RE =
  /^(?:关注|已关注|互相关注|赞|点赞|收藏|分享|转发|评论|回复|发送|展开|收起|全部|更多|搜索|返回|关闭|跳过|首页|发现|消息|我|购物|推荐|关注的人|商品|本店商品|添加\(\d+\)|说点什么.*|留下你的想法.*|有话要说.*|爱评论的人.*|写评论.*|添加评论.*|发表评论.*|输入评论.*|发条友善的评论.*|善语结善缘.*|回复\s*@.*|\d+(?:\.\d+)?[万千百wWkKmM]?\+?)$/;

const AUTHOR_NOISE_RE = /^(?:作者|楼主|博主|小红书号|抖音号|IP属地|编辑于|发布于|昨天|今天|\d+天前|\d+小时前|\d+分钟前)/;

/** Normalizes entity text for stable deduplication keys. */
export function normalizeMemoryText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

/** Builds a deterministic deduplication key for an app post/article. */
export function buildMemoryEntityKey(appPackage: string, title: string, author = ""): string {
  const pkg = (appPackage || "unknown").trim().toLowerCase();
  const normTitle = normalizeMemoryText(title).slice(0, 80);
  const normAuthor = normalizeMemoryText(author).slice(0, 32);
  if (!normTitle && !normAuthor) return "";
  return `${pkg}::${normTitle || "_"}::${normAuthor}`;
}

/** Extracts a quoted title from model thought if UI tree is unavailable. */
function extractQuotedTitle(text: string): string {
  const m = /[「《“"]([^」》”"\n]{4,60})[」》”"]/.exec(text);
  return m?.[1]?.trim() ?? "";
}

/**
 * Extracts a best-effort post/article fingerprint (title + author) from UI nodes,
 * optional model-provided hints, and model thought.
 */
export function extractPostFingerprint(params: {
  currentApp: string;
  uiNodes?: UiNode[];
  hintTitle?: string;
  hintAuthor?: string;
  thought?: string;
}): PostFingerprint | null {
  const appPackage = extractAppPackage(params.currentApp) || params.currentApp.trim() || "unknown";
  let title = (params.hintTitle ?? "").trim();
  let author = (params.hintAuthor ?? "").trim();

  const nodes = params.uiNodes ?? [];
  if ((!title || !author) && nodes.length > 0) {
    const candidates: Array<{
      text: string;
      y: number;
      len: number;
      isAuthorByRes: boolean;
      isAtAuthor: boolean;
      isTitleByRes: boolean;
    }> = [];
    for (const n of nodes) {
      if (/edittext/i.test(n.className || "")) continue;
      const raw = (n.text || n.contentDesc || n.descendantText || "").replace(/\s+/g, " ").trim();
      if (!raw || raw.length < 2 || raw.length > 160) continue;
      if (UI_NOISE_RE.test(raw)) continue;
      if (/^[0-9\s:.,/%+-]+$/.test(raw)) continue;
      // Ignore bottom navigation/input bar (ny > 900 in normalized 0..1000 coords)
      const ny = n.normCenter?.ny ?? 0;
      if (ny > 900) continue;
      const resId = n.resourceId || "";
      const isAuthorByRes =
        !AUTHOR_NOISE_RE.test(raw) &&
        raw.length >= 2 &&
        raw.length <= 28 &&
        ny >= 40 &&
        ny <= 900 &&
        /author|name|nick|user|avatar/i.test(resId);
      const isAtAuthor =
        /^@[^\s@]{1,24}$/.test(raw) &&
        ny >= 40 &&
        ny <= 900;
      const isTitleByRes =
        raw.length >= 4 &&
        ny >= 60 &&
        ny <= 900 &&
        /title|note_content|desc|caption|content/i.test(resId) &&
        !/comment/i.test(resId);
      candidates.push({ text: raw, y: ny, len: raw.length, isAuthorByRes, isAtAuthor, isTitleByRes });
    }

    if (!author) {
      const byRes = candidates.find((c) => c.isAuthorByRes);
      const byAt = candidates.find((c) => c.isAtAuthor);
      if (byRes) {
        author = byRes.text.replace(/^@/, "");
      } else if (byAt) {
        author = byAt.text.replace(/^@/, "");
      } else {
        const topShort = candidates.find((c) => c.y >= 55 && c.y <= 220 && c.len >= 2 && c.len <= 20 && !AUTHOR_NOISE_RE.test(c.text));
        if (topShort) author = topShort.text;
      }
    }

    if (!title) {
      const titleCandidates = candidates
        .filter((c) => c.text.replace(/^@/, "") !== author && c.len >= 5 && c.y >= 70 && c.y <= 890)
        .sort((a, b) => {
          const aScore = (a.isTitleByRes ? 200 : 0) + (a.y < 520 ? 100 : 0) + Math.min(a.len, 60);
          const bScore = (b.isTitleByRes ? 200 : 0) + (b.y < 520 ? 100 : 0) + Math.min(b.len, 60);
          return bScore - aScore;
        });
      if (titleCandidates[0]) {
        title = titleCandidates[0].text.slice(0, 80);
      }
    }
  }

  if (!title && params.thought) {
    title = extractQuotedTitle(params.thought);
  }

  const entityKey = buildMemoryEntityKey(appPackage, title, author);
  if (!entityKey) return null;

  return {
    appPackage,
    entityKey,
    title: title || author,
    author,
  };
}

/** Checks whether the current UI is an active comment-input overlay inside a post. */
export function isLikelyCommentInputOverlay(uiNodes: UiNode[]): boolean {
  let hasCommentEditText = false;
  let hasSendButton = false;
  for (const n of uiNodes) {
    const label = `${n.text} ${n.contentDesc} ${n.descendantText}`.trim();
    const isEdit = /edittext/i.test(n.className || "");
    if (isEdit && /说点什么|留下你的想法|写评论|添加评论|发表评论|输入评论|发条友善|回复\s*@/.test(label)) {
      hasCommentEditText = true;
    }
    if (/^(?:发送|发表|发布)$/.test(label)) {
      hasSendButton = true;
    }
  }
  return hasCommentEditText || (hasSendButton && uiNodes.some((n) => /edittext/i.test(n.className || "")));
}

/** Checks whether the current UI looks like a post/video detail page rather than a feed list. */
export function isLikelyPostDetailPage(currentApp: string, uiNodes: UiNode[]): boolean {
  if (/detail|notedetail|video|player|feeddetail|comment/i.test(currentApp)) {
    return true;
  }
  let hasCommentInputOrTab = false;
  let hasFollowOrInteract = false;
  for (const n of uiNodes) {
    const label = `${n.text} ${n.contentDesc}`.trim();
    if (/说点什么|写评论|发条友善|爱评论的人|评论\s*\d*/.test(label)) {
      hasCommentInputOrTab = true;
    }
    if (/^(?:关注|已关注|收藏|点赞)$/.test(label) || /follow|like|collect|comment_et|comment_input/i.test(n.resourceId || "")) {
      hasFollowOrInteract = true;
    }
    if (hasCommentInputOrTab && hasFollowOrInteract) return true;
  }
  return false;
}

/** Finds a matching prior memory for the current post/article. */
export function findMatchingMemory(
  memories: readonly AgentMemoryRecord[],
  candidate: PostFingerprint | null,
  actionKind?: MemoryActionKind,
): AgentMemoryRecord | null {
  if (!candidate) return null;
  const candTitleNorm = normalizeMemoryText(candidate.title);
  const candAuthorNorm = normalizeMemoryText(candidate.author);

  for (const mem of memories) {
    if (actionKind && mem.action_kind !== actionKind) continue;
    if (mem.entity_key === candidate.entityKey) return mem;

    const sameApp =
      mem.app_package === candidate.appPackage ||
      mem.app_package === "unknown" ||
      candidate.appPackage === "unknown";
    if (!sameApp) continue;

    const memTitleNorm = normalizeMemoryText(mem.title);
    const memAuthorNorm = normalizeMemoryText(mem.author);
    if (candAuthorNorm && memAuthorNorm && candAuthorNorm !== memAuthorNorm) {
      continue;
    }

    if (candTitleNorm.length >= 6 && memTitleNorm.length >= 6) {
      if (candTitleNorm.includes(memTitleNorm) || memTitleNorm.includes(candTitleNorm)) {
        return mem;
      }
    }
  }
  return null;
}

const ACCOUNT_ID_PREFIX_RE =
  /(?:小红书号|抖音号|快手号|微信号|微博号|B站UID|账号\s*ID|用户\s*ID|UID|ID)\s*[：:]\s*([A-Za-z0-9_.-]{3,40})/i;

/**
 * Extracts the logged-in user's account ID from UI nodes when the device is on
 * a personal profile / account-settings / account-switcher screen.
 * Returns "" on third-party profiles or post pages to avoid binding someone else's ID.
 */
export function extractAccountIdFromUi(currentApp: string, uiNodes: UiNode[]): string {
  if (!uiNodes.length) return "";
  let hasUiSelfCue = false;
  let hasOtherProfileCue = false;

  const texts: string[] = [];
  for (const n of uiNodes) {
    const raw = (n.text || n.contentDesc || n.descendantText || "").replace(/\s+/g, " ").trim();
    if (!raw) continue;
    texts.push(raw);
    if (/^(?:编辑资料|编辑主页|个人资料|切换账号|账号与安全|创作中心|获赞与收藏)$/.test(raw) || /编辑资料|编辑主页|切换账号/.test(raw)) {
      hasUiSelfCue = true;
    }
    if (/^(?:关注|回关|已关注|互相关注|发私信|私信)$/.test(raw)) {
      hasOtherProfileCue = true;
    }
  }

  // Avoid misidentifying another creator's profile ID as our own account
  if (hasOtherProfileCue && !hasUiSelfCue) {
    return "";
  }
  const hasAppSelfCue = /(?:mine|my_?profile|self_?profile|switch_?account|account_?security)/i.test(currentApp);
  if (!hasUiSelfCue && !hasAppSelfCue) {
    return "";
  }

  for (const t of texts) {
    const m = ACCOUNT_ID_PREFIX_RE.exec(t);
    if (m?.[1]) {
      return normalizeAccountId(m[1]);
    }
  }
  return "";
}

/** Renders the prompt section for cross-step working memory and entity anti-repeat memories. */
export function buildMemoryPromptSection(params: {
  workingMemory: string;
  entityMemories: readonly AgentMemoryRecord[];
  currentPageMatch?: AgentMemoryRecord | null;
  accountId?: string;
  requireAccountBinding?: boolean;
}): string {
  const sections: string[] = [];
  const accountLabel = normalizeAccountId(params.accountId);
  const accountTag = accountLabel ? `（当前账号：${accountLabel}）` : "";
  if (params.requireAccountBinding && !accountLabel) {
    sections.push(
      `【强制动作：先绑定当前账号 ID】当前未指定账号 ID。打开目标 App 后、开始浏览或评论前，必须先点击进入「我 / 我的 / 个人主页」（或账号切换页），读取页面上的唯一账号 ID（如小红书号、抖音号、快手号、UID 等）并在 JSON 的 "account_id" 字段中返回，完成账号 Memory 绑定后再返回继续原任务。\n`,
    );
  }
  if (params.currentPageMatch) {
    const m = params.currentPageMatch;
    sections.push(
      `【Memory 防重警告】${accountTag}当前页面文章「${m.title}」${m.author ? `（作者：${m.author}）` : ""} 已于本记忆周期内评论过` +
        `${m.content ? `（当时评论：「${m.content.slice(0, 40)}」）` : ""}！严禁重复评论，请立即执行 back 返回列表并跳过此篇。\n`,
    );
  }
  if (params.workingMemory.trim()) {
    sections.push(`【任务进度备忘】${params.workingMemory.trim()}\n`);
  }
  if (params.entityMemories.length > 0) {
    const recent = params.entityMemories.slice(-25);
    const lines = recent.map((m, idx) => {
      const authorPart = m.author ? ` | 作者: ${m.author}` : "";
      const contentPart = m.content ? ` | 已评: "${m.content.slice(0, 30)}"` : "";
      return `${idx + 1}. [${m.action_kind === "commented" ? "已评论" : "已互动"}] ${m.title}${authorPart}${contentPart}`;
    });
    sections.push(
      `【Memory 已处理文章清单${accountTag}（共 ${params.entityMemories.length} 条，严禁重复评论或重复点进）】\n` +
        `${lines.join("\n")}\n`,
    );
  }
  return sections.length ? `${sections.join("\n")}\n` : "";
}
