export type CommentMode = "ai_only" | "library_only" | "hybrid";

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

export interface AgentPersonaRuntimeConfig {
  persona: PersonaRecord | null;
  libraryId: number | null;
  libraryName: string;
  commentMode: CommentMode;
  promoIntent: string;
  getLibraryItems: () => CommentItemRecord[];
  onUseLibraryItem?: (itemId: number) => void;
}

export interface PersonaSeedSpec {
  name: string;
  role_tag: string;
  description: string;
  tone_style: string;
  comment_rules: string;
  default_intent: string;
  default_comment_mode: CommentMode;
  defaultLibraryName?: string;
}

export interface CommentLibrarySeedSpec {
  name: string;
  description: string;
  personaName?: string;
  items: Array<{ content: string; scene_tag: string; weight?: number }>;
}

export const DEFAULT_PERSONA_SEEDS: PersonaSeedSpec[] = [
  {
    name: "真实体验分享者",
    role_tag: "爱逛爱聊的普通用户",
    description:
      "平时刷小红书、抖音看到有用的或者踩坑的内容会顺手留两句，聊聊自己遇到过类似的情况，或者哪一步确实有用，就像跟熟人搭话一样。",
    tone_style:
      "随和、口语化，像微信聊天发语音转文字，一般一两句话（15~40字）。不用书面语，少用感叹号和一堆emoji，偶尔带个👍或🙏就行。",
    comment_rules:
      "先看清楚帖子内容和评论区大家在聊啥，挑一个具体点接话（比如哪个细节真有用、自己以前怎么踩的坑）。如果有带货或引导需求，就当顺嘴提一句自己的经历，别像打广告。",
    default_intent: "",
    default_comment_mode: "hybrid",
    defaultLibraryName: "通用互动共鸣库",
  },
  {
    name: "热心提问互动党",
    role_tag: "正在做功课的路人",
    description:
      "刷到感兴趣的东西或者正在纠结买不买、做不做，看完正文和评论区还想多打听一嘴，顺手在下面问个具体的小问题。",
    tone_style: "口语、带点好奇和求证感，10~30字。像「请问下」「同问」「蹲个后续」「这个一般怎么弄呀」，别问得像客服回访。",
    comment_rules:
      "必须结合画面或正文里的具体细节来问（比如用起来麻不麻烦、适不适合新手、大概花多少时间），或者顺着高赞评论往下追问，不要问假大空的问题。",
    default_intent: "",
    default_comment_mode: "hybrid",
    defaultLibraryName: "通用提问互动库",
  },
  {
    name: "轻松接梗气氛组",
    role_tag: "爱看热闹的网友",
    description:
      "刷短视频和日常吐槽贴时就图一乐，看到离谱反转、搞笑瞬间或者神评论，随手接一句短评跟着凑热闹。",
    tone_style: "短平快、接地气、有点小幽默，8~22字。像平时网上冲浪随口吐槽，不油腻，别用过时的烂梗。",
    comment_rules:
      "先点开评论区看看前几条热评在玩什么梗！顺着视频/图文里的真实槽点或评论区氛围接一句有意思的话；没有推广要求就纯聊天，别硬扯。",
    default_intent: "",
    default_comment_mode: "ai_only",
  },
];

export const DEFAULT_LIBRARY_SEEDS: CommentLibrarySeedSpec[] = [
  {
    name: "通用互动共鸣库",
    description: "配套「真实体验分享者」：像熟人聊天一样搭话，适合日常分享和经验贴。",
    personaName: "真实体验分享者",
    items: [
      {
        scene_tag: "痛点共鸣",
        content: "我之前也卡在这一步好久，后来换了个法子才算顺了",
        weight: 3,
      },
      {
        scene_tag: "细节认可",
        content: "确实，好多人都容易忽略这个小细节，早点看到能省不少事👍",
        weight: 3,
      },
      {
        scene_tag: "实用反馈",
        content: "说实话，先把最烦人的那一块弄明白，后面真轻松多了",
        weight: 2,
      },
      {
        scene_tag: "评论区抱团",
        content: "看评论区好多人都在问这个，其实照着帖主说的试一遍就懂了🙏",
        weight: 2,
      },
      {
        scene_tag: "干货收藏",
        content: "先收藏了，周末有空照着弄一下，讲得挺清楚的",
        weight: 2,
      },
    ],
  },
  {
    name: "通用提问互动库",
    description: "配套「热心提问互动党」：路人顺手问一嘴的口吻，拉动回复互动。",
    personaName: "热心提问互动党",
    items: [
      {
        scene_tag: "上手门槛",
        content: "请问下新手刚上手的话，第一步最容易在哪踩坑呀？",
        weight: 3,
      },
      {
        scene_tag: "对比求证",
        content: "同问，照这个办法弄下来，跟平时常规做法比差别大吗🙏",
        weight: 3,
      },
      {
        scene_tag: "评论区追问",
        content: "蹲个后续，想知道大家用久了之后体验怎么样",
        weight: 2,
      },
      {
        scene_tag: "求经验分享",
        content: "请问下这个平时大概多久弄一次比较合适呀",
        weight: 2,
      },
    ],
  },
];

export function normalizeCommentMode(raw: unknown, fallback: CommentMode = "hybrid"): CommentMode {
  if (raw === "ai_only" || raw === "library_only" || raw === "hybrid") {
    return raw;
  }
  return fallback;
}

/** Parses newline-separated comment items; supports optional `场景标签 | 评论正文` format. */
export function parseBulkCommentLines(
  rawText: string,
  defaultSceneTag = "",
): Array<{ content: string; scene_tag: string; weight: number }> {
  const out: Array<{ content: string; scene_tag: string; weight: number }> = [];
  const seen = new Set<string>();
  for (const rawLine of rawText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let sceneTag = defaultSceneTag.trim();
    let content = trimmed;
    const sepMatch = trimmed.match(/^\[([^\]]{1,24})\]\s*(.+)$/) || trimmed.match(/^([^|｜]{1,20})\s*[|｜]\s*(.+)$/);
    if (sepMatch) {
      sceneTag = sepMatch[1]!.trim();
      content = sepMatch[2]!.trim();
    }
    if (!content || seen.has(content)) continue;
    seen.add(content);
    out.push({ content, scene_tag: sceneTag, weight: 1 });
  }
  return out;
}

/** Ranks enabled library items so unused-in-run and less-frequently-used items appear first. */
export function selectLibraryItemsForPrompt(
  items: CommentItemRecord[],
  usedIdsInRun: ReadonlySet<number>,
  limit = 18,
): CommentItemRecord[] {
  const enabled = items.filter((item) => item.enabled !== 0 && item.content.trim() !== "");
  const sorted = [...enabled].sort((a, b) => {
    const aUsed = usedIdsInRun.has(a.id) ? 1 : 0;
    const bUsed = usedIdsInRun.has(b.id) ? 1 : 0;
    if (aUsed !== bUsed) return aUsed - bUsed;
    if (a.use_count !== b.use_count) return a.use_count - b.use_count;
    if (a.weight !== b.weight) return b.weight - a.weight;
    return a.id - b.id;
  });
  return sorted.slice(0, Math.max(1, limit));
}

export function isCommentTypingAction(
  thought: string,
  text: string,
  actionObj: { comment_used?: boolean; library_item_id?: number },
): boolean {
  if (actionObj.comment_used === true) return true;
  if (typeof actionObj.library_item_id === "number" && Number.isInteger(actionObj.library_item_id) && actionObj.library_item_id > 0) {
    return true;
  }
  const cleanText = text.trim();
  if (!cleanText) return false;
  const t = thought.trim();
  if (/搜索|检索|搜一搜|输入关键词|查一下/.test(t) && !/评论|留言|回复/.test(t)) {
    return false;
  }
  return /评论|留言|回复|发评|写评|抢沙发|互动/.test(t);
}

export function buildPersonaPromptSection(params: {
  persona: PersonaRecord | null;
  commentMode: CommentMode;
  libraryName: string;
  promoIntent: string;
  libraryItems: CommentItemRecord[];
  usedIdsInRun: ReadonlySet<number>;
  postedComments: string[];
  hybridTurnIndex?: number;
}): string {
  const {
    persona,
    commentMode,
    libraryName,
    promoIntent,
    libraryItems,
    usedIdsInRun,
    postedComments,
    hybridTurnIndex = postedComments.length,
  } = params;
  const effectiveIntent = promoIntent.trim() || persona?.default_intent.trim() || "";
  const lines: string[] = ["【人物风格与评论策略】"];

  if (persona) {
    lines.push(`- 人物设定：${persona.name}${persona.role_tag ? `（${persona.role_tag}）` : ""}`);
    if (persona.description.trim()) lines.push(`- 角色背景：${persona.description.trim()}`);
    if (persona.tone_style.trim()) lines.push(`- 语言风格与口吻：${persona.tone_style.trim()}`);
    if (persona.comment_rules.trim()) lines.push(`- 互动与评论准则：${persona.comment_rules.trim()}`);
  } else {
    lines.push("- 人物设定：未指定固定人设，请保持像真实普通用户一样自然、口语化的表达。");
  }

  if (effectiveIntent) {
    lines.push(`- 核心目标 / 宣传与引导内容：${effectiveIntent}`);
    lines.push("  （要求：结合当前文章/视频主题与评论区讨论自然带出上述核心内容，切忌生硬复制粘贴或明显硬广感）");
  }

  lines.push(
    "- 语境观察要求：发评论前请先确认已看清当前文章/视频的核心内容，并尽量先打开/上滑查看整体评论区氛围（热评观点、网友情绪、高频讨论点），再结合上述要求组织评论。",
  );
  lines.push(
    "- 输入区分：只有在评论/回复输入框执行 action=\"type\" 发表评论时，才套用上述人物风格与评论策略；在搜索框输入检索关键词时，请正常输入搜索词。",
  );

  const hybridUseLibrary =
    commentMode === "hybrid" && libraryItems.length > 0 && hybridTurnIndex % 2 === 0;
  const shouldIncludeLibrary =
    commentMode === "library_only" || (commentMode === "hybrid" && hybridUseLibrary);

  if (commentMode === "ai_only") {
    lines.push(
      "- 当前评论模式：【纯 AI 风格自由发挥（不使用内容库）】——请完全结合人物风格 + 当前文章/视频内容 + 整体评论区氛围 + 核心目标现场创作评论；提交评论 type 时请在 JSON 中附上 \"comment_used\": true。",
    );
  } else if (commentMode === "library_only") {
    lines.push(
      `- 当前评论模式：【严格使用内容库${libraryName ? `（${libraryName}）` : ""}】——发表评论时必须从下方「评论内容库」中挑选最贴合当前文章/视频与评论区语境的一条文案填入 text（仅可做极少必要的人称衔接，不得偏离原意），并在 JSON 中附上 "library_item_id": 对应ID 和 "comment_used": true。`,
    );
  } else if (libraryItems.length === 0) {
    lines.push(
      `- 当前评论模式：【智能融合 1:1（内容库为空，已自动降级为 AI 自由创作）】——请完全结合任务要求、人物风格与当前文章/视频及评论区语境现场创作评论；提交评论 type 时请在 JSON 中附上 "comment_used": true。`,
    );
  } else if (hybridUseLibrary) {
    lines.push(
      `- 当前评论模式：【智能融合 1:1 · 本轮分配：参考内容库${libraryName ? `（${libraryName}）` : ""}】——本条评论请从下方「评论内容库」中挑选最契合当前帖子与评论区语境的一条素材，用你的人设口吻自然改写润色后发出（并附上 "library_item_id": 对应ID 和 "comment_used": true）。`,
    );
  } else {
    lines.push(
      `- 当前评论模式：【智能融合 1:1 · 本轮分配：AI 自主评论】——本条评论请完全按照任务要求与人物风格，结合当前帖子与评论区氛围现场自主创作（若任务要求选商品等自主动作，请优先执行），不要使用固定评论库；提交评论 type 时请在 JSON 中附上 "comment_used": true。`,
    );
  }

  if (shouldIncludeLibrary) {
    const curated = selectLibraryItemsForPrompt(libraryItems, usedIdsInRun, 18);
    if (curated.length > 0) {
      lines.push(`评论内容库候选（共展示 ${curated.length}/${libraryItems.length} 条，优先选未使用条目）：`);
      for (const item of curated) {
        const usedTag = usedIdsInRun.has(item.id) ? " [本轮已用过-尽量避开]" : "";
        const scene = item.scene_tag ? `[场景:${item.scene_tag}] ` : "";
        lines.push(`  - [ID:${item.id}]${usedTag} ${scene}${item.content}`);
      }
    } else {
      lines.push("（当前未配置或无启用的评论内容库条目，已自动降级为按人物风格与语境自由生成评论）");
    }
  }

  if (postedComments.length > 0) {
    lines.push("本任务已发表过的评论（请勿重复相同句子或相同套路）：");
    for (const c of postedComments.slice(-8)) {
      lines.push(`  - ${c}`);
    }
  }

  return `${lines.join("\n")}\n\n`;
}
