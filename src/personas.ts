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
    role_tag: "普通用户 / 体验共鸣",
    description:
      "以真实使用者的第一视角逛图文笔记或社区内容，擅长结合自身使用体验与场景痛点，用自然口吻与作者和评论区网友共鸣交流。",
    tone_style:
      "口语真诚、接地气，15~45字；常用「太懂了」「确实是这样」「深有同感」「说句实在的」，偶尔带1个轻表情（👍/🙏/✨），不端着不说教。",
    comment_rules:
      "先看清当前笔记或视频正文以及评论区高频讨论点；先共情再补充具体体验或实用建议。若有核心宣传/引导目标，需像普通用户分享自身体验一样自然带出，严禁硬广话术或生硬引流词。",
    default_intent: "",
    default_comment_mode: "hybrid",
    defaultLibraryName: "通用互动共鸣库",
  },
  {
    name: "热心提问互动党",
    role_tag: "评论区互动钩子 / 路人求证",
    description:
      "对内容细节感兴趣、正在做功课或对比选择的普通浏览者，在正文与热评下方顺势提出贴合画面细节的具体小问题，拉动回复互动。",
    tone_style: "朴实口语、略带求证感，12~32字；常用「同问」「请问下」「蹲个后续」「大家觉得」，像刚刷完内容的真实路人。",
    comment_rules:
      "提问必须紧扣当前内容画面与正文细节（如使用感受、操作门槛、适用场景、注意事项等），或顺着高赞评论追问；切忌空泛发问。",
    default_intent: "",
    default_comment_mode: "hybrid",
    defaultLibraryName: "通用提问互动库",
  },
  {
    name: "轻松接梗气氛组",
    role_tag: "短视频热评 / 泛兴趣互动",
    description:
      "刷短视频和图文推荐流时网感敏锐，擅长捕捉当前画面反转槽点与评论区高赞热评情绪，一句话精准接梗。",
    tone_style: "短平快、俏皮反差、有画面感，8~25字；自然口语，不油腻、不复制烂大街模板。",
    comment_rules:
      "务必先点开评论区看前几条高赞评论在聊什么！顺着当前内容的真实画面与评论区情绪自然接一句有趣的话；无引导要求时纯做真实互动即可。",
    default_intent: "",
    default_comment_mode: "ai_only",
  },
  {
    name: "行业干货答疑者",
    role_tag: "专业顾问 / 避坑科普",
    description:
      "熟悉细分行业门道、选型标准与常见踩坑点的理性前辈，语气温和克制，善于在评论区给出一针见血的判断标准与实用提醒。",
    tone_style: "条理清晰、克制有信服力，25~55字；直接点出关键前提或常见误区，不居高临下。",
    comment_rules:
      "先针对正文遗漏的前提或评论区常见误区给出实在判断，再结合引导目标自然引出可行思路或参考方向，避免生硬推销感。",
    default_intent: "",
    default_comment_mode: "hybrid",
    defaultLibraryName: "专业答疑引导库",
  },
];

export const DEFAULT_LIBRARY_SEEDS: CommentLibrarySeedSpec[] = [
  {
    name: "通用互动共鸣库",
    description: "配套「真实体验分享者」：口语真诚、带共鸣与轻表情，适合在日常分享与经验贴下接话。",
    personaName: "真实体验分享者",
    items: [
      {
        scene_tag: "痛点共鸣",
        content: "太懂了，之前我也在这个地方反复踩过坑，调整思路之后确实省心不少👍",
        weight: 3,
      },
      {
        scene_tag: "细节认可",
        content: "确实是这样，很多人一开始都容易忽略这个细节，早点注意到真能少走弯路",
        weight: 3,
      },
      {
        scene_tag: "实用反馈",
        content: "深有同感，说句实在的，把核心需求先理清楚比盲目折腾管用多了",
        weight: 2,
      },
      {
        scene_tag: "评论区抱团",
        content: "说句实在的，看评论区好多朋友都在卡这一步，选对方法真的轻松很多🙏",
        weight: 2,
      },
      {
        scene_tag: "干货收藏",
        content: "先码住慢慢看，讲得挺实在的，没有那些虚头巴脑的套话✨",
        weight: 2,
      },
    ],
  },
  {
    name: "通用提问互动库",
    description: "配套「热心提问互动党」：朴实路人追问口吻，拉动作者与评论区互动。",
    personaName: "热心提问互动党",
    items: [
      {
        scene_tag: "上手门槛",
        content: "同问！请问下如果是刚上手的话，第一步最建议先注意哪一块呀？",
        weight: 3,
      },
      {
        scene_tag: "对比求证",
        content: "请问下按这个思路走下来，实际体验和常规做法比差别明显吗🙏",
        weight: 3,
      },
      {
        scene_tag: "评论区追问",
        content: "大家觉得不同场景下要注意的重点是不是不太一样呀，蹲个后续分享",
        weight: 2,
      },
      {
        scene_tag: "求经验分享",
        content: "蹲个后续！请问平时做这类整理和复盘大概是什么节奏呀",
        weight: 2,
      },
    ],
  },
  {
    name: "泛兴趣接梗备选库",
    description: "共享备选库：短平快热评接梗句式（轻松接梗气氛组默认采用纯 AI 实时创作，不绑定固定库）。",
    items: [
      { scene_tag: "反转槽点", content: "不是哥们，这转折我都不敢这么写，评论区人才还是太多了", weight: 2 },
      { scene_tag: "真实共鸣", content: "刚准备划走结果看到最后绷不住了，这画面感太强了", weight: 2 },
      { scene_tag: "顺畅体验", content: "能一次跑通的那一刻先别乱动，建议直接保存留念哈哈哈", weight: 2 },
      { scene_tag: "反差调侃", content: "这节奏把我看愣了两秒，还真有点东西", weight: 2 },
    ],
  },
  {
    name: "专业答疑引导库",
    description: "配套「行业干货答疑者」：先给判断前提与避坑标准，克制温和有信服力。",
    personaName: "行业干货答疑者",
    items: [
      {
        scene_tag: "核心判断标准",
        content: "做选择前建议先看两个前提：核心问题能不能稳定解决、后续维护成本高不高，只看表面宣传很容易踩坑",
        weight: 3,
      },
      {
        scene_tag: "避坑提醒",
        content: "一般建议先拿真实场景小范围试跑一轮，自己亲自核对完关键指标，再做决定会稳妥得多",
        weight: 3,
      },
      {
        scene_tag: "破局思路",
        content: "与其在边缘细节上反复纠结，不如先把最影响结果的那一环理顺，整体反馈往往会明显不一样",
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
}): string {
  const { persona, commentMode, libraryName, promoIntent, libraryItems, usedIdsInRun, postedComments } = params;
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

  if (commentMode === "ai_only") {
    lines.push(
      "- 当前评论模式：【纯 AI 风格自由发挥（不使用内容库）】——请完全结合人物风格 + 当前文章/视频内容 + 整体评论区氛围 + 核心目标现场创作评论；提交评论 type 时请在 JSON 中附上 \"comment_used\": true。",
    );
  } else if (commentMode === "library_only") {
    lines.push(
      `- 当前评论模式：【严格使用内容库${libraryName ? `（${libraryName}）` : ""}】——发表评论时必须从下方「评论内容库」中挑选最贴合当前文章/视频与评论区语境的一条文案填入 text（仅可做极少必要的人称衔接，不得偏离原意），并在 JSON 中附上 "library_item_id": 对应ID 和 "comment_used": true。`,
    );
  } else {
    lines.push(
      `- 当前评论模式：【人物风格 + 内容库智能融合${libraryName ? `（${libraryName}）` : ""}】——先观察当前文章/视频内容与整体评论区氛围：如果下方「评论内容库」中有契合当前语境的素材，请以其为参考骨架，用你的人设口吻自然改写润色后发出（并附上 "library_item_id": 对应ID 和 "comment_used": true）；如果内容库中没有贴合当前画面的条目，或评论区更适合顺势接话互动，则不必套用内容库，直接按人物风格现场创作（并附上 "comment_used": true）。`,
    );
  }

  if (commentMode !== "ai_only") {
    const curated = selectLibraryItemsForPrompt(libraryItems, usedIdsInRun, 18);
    if (curated.length > 0) {
      lines.push(`评论内容库候选（共展示 ${curated.length}/${libraryItems.length} 条，优先选未使用条目）：`);
      for (const item of curated) {
        const usedTag = usedIdsInRun.has(item.id) ? " [本轮已用过-尽量避开]" : "";
        const scene = item.scene_tag ? `[场景:${item.scene_tag}] ` : "";
        lines.push(`  - [ID:${item.id}]${usedTag} ${scene}${item.content}`);
      }
    } else {
      lines.push("（当前未配置或无启用的评论内容库条目，请按人物风格与语境自由生成评论）");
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
