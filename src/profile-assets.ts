import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { lorelei } from "@dicebear/collection";
import { createAvatar, type Style } from "@dicebear/core";
import OpenAI from "openai";
import sharp from "sharp";

import { extractOpenAiMessageText, isLoopbackUrl, resolveModelCredentials } from "./utils";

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
  requires_network: boolean;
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

export const AVATAR_PROVIDERS: AvatarProviderMeta[] = [
  {
    id: "dicebear_lorelei",
    label: "DiceBear · Umami 同款（本地离线）",
    description: "Umami 官网同款 Lorelei 人物插画 + 柔和粉彩底色，含眼镜/耳饰/发饰/微笑表情等丰富组合",
    requires_network: false,
    is_umami_style: true,
  },
  {
    id: "picsum",
    label: "Picsum Photos · 真实摄影（需联网/代理）",
    description: "真实风景与静物照片，最贴近普通素人日常头像（网络不可达时自动回退离线头像）",
    requires_network: true,
  },
  {
    id: "robohash_cats",
    label: "RoboHash · 卡通猫咪（需联网/代理）",
    description: "随机卡通猫咪头像，适合萌宠/休闲人设（网络不可达时自动回退离线头像）",
    requires_network: true,
  },
  {
    id: "custom_api",
    label: "自定义头像 API（需联网/代理）",
    description: "填写外部图库接口 URL，支持直接返回图片流或 JSON 图片链接",
    requires_network: true,
  },
];

export const NICKNAME_STYLES: NicknameStyleMeta[] = [
  {
    id: "mixed",
    label: "混合随机（抖音 + 小红书均衡）",
    platform: "通用",
    description: "均衡覆盖生活碎片、甜系叠词、轻分享、搞笑和真实路人感昵称",
    examples: ["今天也要早睡", "桃桃乌龙", "干饭第一名", "老陈爱喝茶"],
  },
  {
    id: "xhs_daily",
    label: "小红书 · 生活碎片感",
    platform: "小红书",
    description: "用日常时间、情绪、小名和生活片段组合，真实素人感极强",
    examples: ["不想上班的小林", "周三的冰美式", "刚下班的小周", "今天也要早睡"],
  },
  {
    id: "xhs_sweet",
    label: "小红书 · 甜系叠词/饮品",
    platform: "小红书",
    description: "水果、甜品、叠词加轻吐槽，常见于穿搭/美妆/探店日常号",
    examples: ["桃桃乌龙", "柚子茶三分糖", "酥酥不吃葱", "半糖加冰"],
  },
  {
    id: "xhs_blogger",
    label: "小红书 · 轻分享/选物志",
    platform: "小红书",
    description: "带「日记/分享/选物/生活录」尾缀，贴合种草体验号",
    examples: ["阿宁的居家日记", "小夏的选物志", "林林爱分享", "程程的生活录"],
  },
  {
    id: "xhs_en_cn",
    label: "小红书 · 英中混搭",
    platform: "小红书",
    description: "常见英文昵称 + 中文生活词，年轻都市感",
    examples: ["Momo的碎片", "Kiki在努力", "Luna慢生活", "Coco不熬夜"],
  },
  {
    id: "douyin_funny",
    label: "抖音 · 接地气热梗/搞笑",
    platform: "抖音",
    description: "带自嘲、反差、干饭打工人梗，评论区存在感高",
    examples: ["退堂鼓一级选手", "干饭第一名", "熬夜冠军小王", "主打一个随缘"],
  },
  {
    id: "douyin_real",
    label: "抖音 · 真实路人/日常",
    platform: "抖音",
    description: "朴实姓氏称呼或自然景物词，像真实刷视频的普通用户",
    examples: ["老陈爱喝茶", "阿伟不熬夜", "山野清风", "海边吹风"],
  },
  {
    id: "douyin_city",
    label: "抖音 · 城市/年代生活印记",
    platform: "抖音",
    description: "城市名、年代标签加日常爱好，同城和本地生活感强",
    examples: ["杭州小赵", "成都吃货阿凯", "98年打工人", "00后养猫人"],
  },
];

export const DEFAULT_PROFILE_UPDATE_CONFIG: ProfileUpdateConfig = {
  enabled: false,
  update_avatar: true,
  update_nickname: true,
  avatar_mode: "pool",
  avatar_provider: "dicebear_lorelei",
  avatar_custom_url: "",
  avatar_custom_json_path: "",
  avatar_group: "",
  nickname_mode: "pool",
  nickname_style: "mixed",
  nickname_custom_url: "",
  nickname_custom_json_path: "",
  cleanup_avatar: true,
};

const VALID_AVATAR_PROVIDERS = new Set<AvatarProviderId>(AVATAR_PROVIDERS.map((p) => p.id));
const VALID_NICKNAME_STYLES = new Set<NicknameStyleId>(NICKNAME_STYLES.map((s) => s.id));
const UMAMI_DICEBEAR_STYLE = lorelei as Style<Record<string, unknown>>;
const UMAMI_HAPPY_MOUTHS = [
  "happy01",
  "happy02",
  "happy03",
  "happy04",
  "happy05",
  "happy06",
  "happy07",
  "happy08",
  "happy09",
  "happy10",
  "happy11",
  "happy12",
  "happy13",
  "happy14",
  "happy15",
  "happy16",
  "happy17",
  "happy18",
];

function buildUmamiAvatarSvg(seed: string, size: number): string {
  return createAvatar(UMAMI_DICEBEAR_STYLE, {
    seed,
    size,
    scale: 95 + (hashString(`${seed}:scale`) % 11),
    backgroundColor: [computeUmamiPastelHex(seed)],
    glassesProbability: 25,
    earringsProbability: 25,
    hairAccessoriesProbability: 20,
    frecklesProbability: 15,
    mouth: UMAMI_HAPPY_MOUTHS,
  }).toString();
}

export function parseMacOsScutilProxy(output: string): string {
  const fields = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/.exec(line);
    if (m) {
      fields.set(m[1]!, m[2]!);
    }
  }
  const httpsEnabled = fields.get("HTTPSEnable") === "1";
  const httpsHost = fields.get("HTTPSProxy") ?? "";
  const httpsPort = fields.get("HTTPSPort") ?? "";
  if (httpsEnabled && httpsHost && httpsPort) {
    return `http://${httpsHost}:${httpsPort}`;
  }
  const httpEnabled = fields.get("HTTPEnable") === "1";
  const httpHost = fields.get("HTTPProxy") ?? "";
  const httpPort = fields.get("HTTPPort") ?? "";
  if (httpEnabled && httpHost && httpPort) {
    return `http://${httpHost}:${httpPort}`;
  }
  const socksEnabled = fields.get("SOCKSEnable") === "1";
  const socksHost = fields.get("SOCKSProxy") ?? "";
  const socksPort = fields.get("SOCKSPort") ?? "";
  if (socksEnabled && socksHost && socksPort) {
    return `socks5://${socksHost}:${socksPort}`;
  }
  return "";
}

let cachedProxyStatus: { expiresAt: number; value: ProxyNetworkStatus } | null = null;

export function detectSystemProxy(opts: { refresh?: boolean } = {}): ProxyNetworkStatus {
  const envProxy = (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    ""
  ).trim();
  if (envProxy) {
    return { detected: true, proxy_url: envProxy, source: "env" };
  }

  const now = Date.now();
  if (!opts.refresh && cachedProxyStatus && cachedProxyStatus.expiresAt > now) {
    return cachedProxyStatus.value;
  }

  if (process.platform === "darwin") {
    try {
      const res = Bun.spawnSync(["scutil", "--proxy"], { stdout: "pipe", stderr: "pipe" });
      if (res.exitCode === 0) {
        const parsed = parseMacOsScutilProxy(Buffer.from(res.stdout).toString("utf8"));
        const status: ProxyNetworkStatus = parsed
          ? { detected: true, proxy_url: parsed, source: "macos_system" }
          : { detected: false, proxy_url: "", source: "none" };
        cachedProxyStatus = { expiresAt: now + 15_000, value: status };
        return status;
      }
    } catch {
      // ignore scutil failures
    }
  }

  const none: ProxyNetworkStatus = { detected: false, proxy_url: "", source: "none" };
  cachedProxyStatus = { expiresAt: now + 15_000, value: none };
  return none;
}

type BunFetchInit = RequestInit & { proxy?: string };

function buildProxiedFetchInit(url: string, base: RequestInit, useCustomFetchImpl: boolean): BunFetchInit {
  if (useCustomFetchImpl || isLoopbackUrl(url)) return base;
  const proxyStatus = detectSystemProxy();
  if (proxyStatus.detected && proxyStatus.proxy_url) {
    return { ...base, proxy: proxyStatus.proxy_url };
  }
  return base;
}

export function normalizeAvatarProvider(raw: unknown, fallback: AvatarProviderId = "dicebear_lorelei"): AvatarProviderId {
  if (typeof raw === "string") {
    if (VALID_AVATAR_PROVIDERS.has(raw as AvatarProviderId)) {
      return raw as AvatarProviderId;
    }
    if (raw.startsWith("dicebear_")) {
      return "dicebear_lorelei";
    }
  }
  return fallback;
}

/** Computes Umami v3.5.0's deterministic pastel hex background (FNV-1a lower 24 bits + 4x white blend). */
export function computeUmamiPastelHex(seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const hex = ((h >>> 0) & 0xffffff).toString(16).padStart(6, "0");
  const r = Math.floor((parseInt(hex.substring(0, 2), 16) + 255 * 4) / 5);
  const g = Math.floor((parseInt(hex.substring(2, 4), 16) + 255 * 4) / 5);
  const b = Math.floor((parseInt(hex.substring(4, 6), 16) + 255 * 4) / 5);
  return [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
}

const providerPreviewCache = new Map<AvatarProviderId, string>();

/** Returns an instant deterministic SVG preview thumbnail for any avatar provider row. */
export function getAvatarProviderPreviewSvg(provider: AvatarProviderId): string {
  const cached = providerPreviewCache.get(provider);
  if (cached) return cached;

  let svg: string;
  if (provider === "dicebear_lorelei") {
    svg = buildUmamiAvatarSvg("umami-visitor-01", 96);
  } else if (provider === "picsum") {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#6EB5FF" />
      <stop offset="100%" stop-color="#D7ECFF" />
    </linearGradient>
  </defs>
  <rect width="96" height="96" fill="url(#sky)" />
  <circle cx="70" cy="24" r="10" fill="#FFE082" />
  <path d="M0 68 L28 40 L52 62 L68 46 L96 72 L96 96 L0 96 Z" fill="#4E8D7C" />
  <path d="M0 78 L36 54 L66 76 L96 62 L96 96 L0 96 Z" fill="#2D6A4F" />
</svg>`;
  } else if (provider === "robohash_cats") {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <rect width="96" height="96" fill="#FCE7C8" />
  <polygon points="22,40 28,16 42,32" fill="#E8985E" />
  <polygon points="74,40 68,16 54,32" fill="#E8985E" />
  <circle cx="48" cy="52" r="26" fill="#F2AE72" />
  <circle cx="38" cy="48" r="4" fill="#1F2937" />
  <circle cx="58" cy="48" r="4" fill="#1F2937" />
  <polygon points="48,55 44,59 52,59" fill="#E06D75" />
  <path d="M40 63 Q48 68 56 63" fill="none" stroke="#1F2937" stroke-width="2.5" stroke-linecap="round" />
  <line x1="18" y1="54" x2="30" y2="56" stroke="#78350F" stroke-width="2" />
  <line x1="78" y1="54" x2="66" y2="56" stroke="#78350F" stroke-width="2" />
</svg>`;
  } else {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <rect width="96" height="96" fill="#E5EDFF" />
  <rect x="20" y="24" width="56" height="48" rx="6" fill="#FFFFFF" stroke="#3B82F6" stroke-width="3" />
  <path d="M35 50 L43 42 L51 50 L61 38" fill="none" stroke="#3B82F6" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
  <circle cx="36" cy="36" r="4" fill="#60A5FA" />
</svg>`;
  }

  providerPreviewCache.set(provider, svg);
  return svg;
}

export function normalizeNicknameStyle(raw: unknown, fallback: NicknameStyleId = "mixed"): NicknameStyleId {
  if (typeof raw === "string" && VALID_NICKNAME_STYLES.has(raw as NicknameStyleId)) {
    return raw as NicknameStyleId;
  }
  return fallback;
}

export function normalizeProfileUpdateConfig(raw: unknown): ProfileUpdateConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const avatarMode = obj.avatar_mode === "api" ? "api" : "pool";
  const nicknameMode =
    obj.nickname_mode === "generate" || obj.nickname_mode === "custom_api" ? obj.nickname_mode : "pool";
  return {
    enabled: Boolean(obj.enabled),
    update_avatar: obj.update_avatar === undefined ? true : Boolean(obj.update_avatar),
    update_nickname: obj.update_nickname === undefined ? true : Boolean(obj.update_nickname),
    avatar_mode: avatarMode,
    avatar_provider: normalizeAvatarProvider(obj.avatar_provider),
    avatar_custom_url: typeof obj.avatar_custom_url === "string" ? obj.avatar_custom_url.trim() : "",
    avatar_custom_json_path:
      typeof obj.avatar_custom_json_path === "string" ? obj.avatar_custom_json_path.trim() : "",
    avatar_group: typeof obj.avatar_group === "string" ? obj.avatar_group.trim() : "",
    nickname_mode: nicknameMode,
    nickname_style: normalizeNicknameStyle(obj.nickname_style),
    nickname_custom_url: typeof obj.nickname_custom_url === "string" ? obj.nickname_custom_url.trim() : "",
    nickname_custom_json_path:
      typeof obj.nickname_custom_json_path === "string" ? obj.nickname_custom_json_path.trim() : "",
    cleanup_avatar: obj.cleanup_avatar === undefined ? true : Boolean(obj.cleanup_avatar),
  };
}

export const AVATARS_DIR = resolve(process.cwd(), "data/avatars");

export function ensureAvatarsDir(): string {
  if (!existsSync(AVATARS_DIR)) {
    mkdirSync(AVATARS_DIR, { recursive: true });
  }
  return AVATARS_DIR;
}

export function resolveAvatarFilePath(filename: string): string | null {
  const safeName = basename(filename.trim());
  if (!safeName || safeName === "." || safeName === "..") return null;
  const dir = ensureAvatarsDir();
  const full = resolve(dir, safeName);
  if (!full.startsWith(dir + sep)) return null;
  return full;
}

export function writeAvatarFile(filename: string, buffer: Buffer): string {
  const full = resolveAvatarFilePath(filename);
  if (!full) throw new Error(`无效的头像文件名: ${filename}`);
  writeFileSync(full, buffer);
  return full;
}

export function deleteAvatarFile(filename: string): void {
  const full = resolveAvatarFilePath(filename);
  if (!full) return;
  try {
    if (existsSync(full)) unlinkSync(full);
  } catch {
    // ignore cleanup failure
  }
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const PASTEL_PALETTES: Array<{ bg: string; accent: string; secondary: string; hair: string; skin: string }> = [
  { bg: "#CFE8F7", accent: "#2F6FED", secondary: "#7BB1FF", hair: "#1F2937", skin: "#F7D3BA" },
  { bg: "#F9D8DF", accent: "#E05A7A", secondary: "#F497AE", hair: "#3B261D", skin: "#FCE0CD" },
  { bg: "#D7F0E3", accent: "#228B5D", secondary: "#6CC59A", hair: "#27272A", skin: "#F5C9AB" },
  { bg: "#FCE4C4", accent: "#D97706", secondary: "#FBBF24", hair: "#4A2C2A", skin: "#F8D7BF" },
  { bg: "#E2DBF8", accent: "#6D4AFF", secondary: "#A78BFA", hair: "#1E1B4B", skin: "#FADAC6" },
  { bg: "#EAEAEA", accent: "#3F3F46", secondary: "#71717A", hair: "#18181B", skin: "#F6D1B8" },
];

/** Builds a clean Umami-inspired deterministic illustrated SVG avatar when offline or API fails. */
export function buildOfflineFallbackAvatarSvg(seed: string): string {
  const h = hashString(seed || "umami-default");
  const p = PASTEL_PALETTES[h % PASTEL_PALETTES.length]!;
  const smileMode = (h >>> 3) % 3;
  const hairMode = (h >>> 6) % 4;
  const glasses = ((h >>> 9) % 3) === 0;
  const cheek = ((h >>> 11) % 2) === 0;
  const shapeRot = ((h >>> 13) % 30) - 15;

  const mouthPath =
    smileMode === 0
      ? "M 224 292 Q 256 322 288 292"
      : smileMode === 1
        ? "M 232 296 Q 256 312 280 296"
        : "M 228 292 Q 256 328 284 292 Z";

  const hairBack =
    hairMode === 0
      ? `<ellipse cx="256" cy="224" rx="108" ry="118" fill="${p.hair}" />`
      : hairMode === 1
        ? `<path d="M148 232 C148 130 364 130 364 232 L368 310 C342 292 170 292 144 310 Z" fill="${p.hair}" />`
        : hairMode === 2
          ? `<circle cx="256" cy="206" r="106" fill="${p.hair}" />`
          : `<path d="M156 226 C156 128 356 128 356 226 C356 184 318 158 256 158 C194 158 156 184 156 226 Z" fill="${p.hair}" />`;

  const hairBang =
    hairMode === 0
      ? `<path d="M168 214 C186 152 326 152 344 214 C312 184 274 176 244 196 C214 176 188 188 168 214 Z" fill="${p.hair}" />`
      : hairMode === 1
        ? `<path d="M166 206 C192 150 320 150 346 206 C308 192 266 190 220 202 C196 208 178 210 166 206 Z" fill="${p.hair}" />`
        : hairMode === 2
          ? `<path d="M170 202 C202 148 310 148 342 202 C312 178 216 172 170 202 Z" fill="${p.hair}" />`
          : `<path d="M166 210 C196 144 322 144 346 210 C324 186 284 174 252 174 C216 174 186 188 166 210 Z" fill="${p.hair}" />`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="${p.bg}" />
  <circle cx="96" cy="96" r="64" fill="${p.secondary}" opacity="0.22" />
  <circle cx="430" cy="410" r="88" fill="${p.accent}" opacity="0.16" />
  <g transform="rotate(${shapeRot} 256 256)">
    <path d="M126 512 C130 402 192 362 256 362 C320 362 382 402 386 512 Z" fill="${p.accent}" />
    <path d="M212 368 Q256 410 300 368 L288 338 L224 338 Z" fill="${p.skin}" />
  </g>
  ${hairBack}
  <circle cx="164" cy="252" r="18" fill="${p.skin}" />
  <circle cx="348" cy="252" r="18" fill="${p.skin}" />
  <ellipse cx="256" cy="248" rx="92" ry="102" fill="${p.skin}" />
  ${hairBang}
  <circle cx="220" cy="246" r="9.5" fill="#18181B" />
  <circle cx="292" cy="246" r="9.5" fill="#18181B" />
  <circle cx="223" cy="243" r="2.6" fill="#FFFFFF" />
  <circle cx="295" cy="243" r="2.6" fill="#FFFFFF" />
  ${
    glasses
      ? `<g fill="none" stroke="#1F2937" stroke-width="6">
          <rect x="190" y="226" width="58" height="40" rx="10" />
          <rect x="264" y="226" width="58" height="40" rx="10" />
          <line x1="248" y1="244" x2="264" y2="244" />
        </g>`
      : ""
  }
  ${cheek ? `<ellipse cx="198" cy="272" rx="14" ry="8" fill="#F472B6" opacity="0.32" /><ellipse cx="314" cy="272" rx="14" ry="8" fill="#F472B6" opacity="0.32" />` : ""}
  <path d="M254 252 Q248 272 260 274" fill="none" stroke="#C28B6B" stroke-width="5" stroke-linecap="round" />
  <path d="${mouthPath}" fill="${smileMode === 2 ? "#FFFFFF" : "none"}" stroke="#1F2937" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
</svg>`;
}

function getByJsonPath(obj: unknown, pathStr: string): unknown {
  if (!pathStr.trim()) return undefined;
  let cur: unknown = obj;
  for (const seg of pathStr.split(".").map((s) => s.trim()).filter(Boolean)) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      cur = Number.isInteger(idx) ? cur[idx] : undefined;
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

function findFirstHttpUrl(obj: unknown, depth = 0): string | null {
  if (depth > 5 || obj === null || obj === undefined) return null;
  if (typeof obj === "string") {
    const trimmed = obj.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
    return null;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = findFirstHttpUrl(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof obj === "object") {
    const rec = obj as Record<string, unknown>;
    for (const key of ["url", "avatar", "avatar_url", "img", "image", "src", "data"]) {
      if (key in rec) {
        const hit = findFirstHttpUrl(rec[key], depth + 1);
        if (hit) return hit;
      }
    }
    for (const val of Object.values(rec)) {
      const hit = findFirstHttpUrl(val, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function findFirstStringField(obj: unknown, depth = 0): string | null {
  if (depth > 5 || obj === null || obj === undefined) return null;
  if (typeof obj === "string") {
    const trimmed = obj.trim();
    return trimmed && !/^https?:\/\//i.test(trimmed) ? trimmed : null;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = findFirstStringField(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof obj === "object") {
    const rec = obj as Record<string, unknown>;
    for (const key of ["nickname", "name", "nick", "title", "text", "data"]) {
      if (key in rec) {
        const hit = findFirstStringField(rec[key], depth + 1);
        if (hit) return hit;
      }
    }
    for (const val of Object.values(rec)) {
      const hit = findFirstStringField(val, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export async function fetchAvatarBuffer(
  provider: AvatarProviderId,
  opts: {
    seed?: string;
    customUrl?: string;
    customJsonPath?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{ buffer: Buffer; seed: string; usedFallback: boolean }> {
  const seed = (opts.seed || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).trim();
  const timeoutMs = opts.timeoutMs ?? 8000;
  const fetchFn = opts.fetchImpl ?? fetch;

  const tryFetchBytes = async (url: string): Promise<Buffer> => {
    const resp = await fetchFn(
      url,
      buildProxiedFetchInit(
        url,
        {
          redirect: "follow",
          signal: AbortSignal.timeout(timeoutMs),
          headers: { "User-Agent": "phone-adb-agent/0.1" },
        },
        Boolean(opts.fetchImpl),
      ),
    );
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const ab = await resp.arrayBuffer();
    if (ab.byteLength < 64) {
      throw new Error("Empty image response");
    }
    return Buffer.from(ab);
  };

  if (provider === "dicebear_lorelei" || provider.startsWith("dicebear_")) {
    const svg = buildUmamiAvatarSvg(seed, 512);
    return { buffer: Buffer.from(svg, "utf8"), seed, usedFallback: false };
  }

  if (provider === "custom_api") {
    const customUrl = (opts.customUrl ?? "").trim();
    if (!/^https?:\/\/\S+$/i.test(customUrl)) {
      throw new Error("自定义头像 API 地址无效，请填写 http/https 链接");
    }
    const resp = await fetchFn(
      customUrl,
      buildProxiedFetchInit(
        customUrl,
        {
          redirect: "follow",
          signal: AbortSignal.timeout(timeoutMs),
          headers: { "User-Agent": "phone-adb-agent/0.1" },
        },
        Boolean(opts.fetchImpl),
      ),
    );
    if (!resp.ok) {
      throw new Error(`自定义头像 API 请求失败: HTTP ${resp.status}`);
    }
    const ct = (resp.headers.get("content-type") ?? "").toLowerCase();
    if (ct.startsWith("image/") || ct.includes("octet-stream")) {
      const ab = await resp.arrayBuffer();
      if (ab.byteLength < 64) throw new Error("自定义头像 API 返回图片为空");
      return { buffer: Buffer.from(ab), seed, usedFallback: false };
    }
    const text = await resp.text();
    let imgUrl: string | null = null;
    try {
      const json = JSON.parse(text) as unknown;
      if (opts.customJsonPath?.trim()) {
        const val = getByJsonPath(json, opts.customJsonPath.trim());
        if (typeof val === "string" && /^https?:\/\/\S+$/i.test(val.trim())) {
          imgUrl = val.trim();
        }
      }
      if (!imgUrl) {
        imgUrl = findFirstHttpUrl(json);
      }
    } catch {
      const trimmed = text.trim();
      if (/^https?:\/\/\S+$/i.test(trimmed)) imgUrl = trimmed;
    }
    if (!imgUrl) {
      throw new Error("未能从自定义头像 API 响应中解析出图片 URL");
    }
    const buf = await tryFetchBytes(imgUrl);
    return { buffer: buf, seed, usedFallback: false };
  }

  const targetUrl =
    provider === "picsum"
      ? `https://picsum.photos/seed/${encodeURIComponent(seed)}/512/512`
      : `https://robohash.org/${encodeURIComponent(seed)}.png?set=set4&size=512x512`;

  try {
    const buffer = await tryFetchBytes(targetUrl);
    return { buffer, seed, usedFallback: false };
  } catch {
    const svg = buildOfflineFallbackAvatarSvg(seed);
    return { buffer: Buffer.from(svg, "utf8"), seed, usedFallback: true };
  }
}

/**
 * Normalizes any image/SVG buffer into a clean 512x512 stripped JPEG.
 * When `jitter` is true, applies subtle crop & quality variance so each pushed avatar has a fresh file hash.
 */
export async function normalizeAvatarJpeg(rawBuf: Buffer, opts: { jitter?: boolean } = {}): Promise<Buffer> {
  const base = await sharp(rawBuf, { density: 144 })
    .rotate()
    .resize(512, 512, { fit: "cover", position: "attention" })
    .flatten({ background: { r: 245, g: 247, b: 250 } })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { data, info } = base;
  let pipeline = sharp(data, {
    raw: { width: info.width, height: info.height, channels: info.channels },
  });

  let quality = 90;
  if (opts.jitter) {
    const cropSize = 500 + Math.floor(Math.random() * 9); // 500..508
    const maxOffset = Math.max(0, 512 - cropSize);
    const left = maxOffset > 0 ? Math.floor(Math.random() * (maxOffset + 1)) : 0;
    const top = maxOffset > 0 ? Math.floor(Math.random() * (maxOffset + 1)) : 0;
    pipeline = pipeline
      .extract({ left, top, width: cropSize, height: cropSize })
      .resize(512, 512, { fit: "fill" });
    quality = 86 + Math.floor(Math.random() * 7); // 86..92
  }

  return pipeline.jpeg({ quality, mozjpeg: false }).toBuffer();
}

// --- Douyin & Xiaohongshu Nickname Engine ---

const XHS_DAILY_CURATED = [
  "今天也要早睡",
  "不想上班的小林",
  "周三的冰美式",
  "刚下班的小周",
  "阿橘的日常碎片",
  "下班去散步",
  "周末睡到自然醒",
  "晚风吹过阳台上",
  "周六不设闹钟",
  "爱喝热美式的小陈",
  "早起失败选手",
  "今天天气挺好",
  "小沈在攒钱",
  "阿黎的慢生活",
  "加班后的晚风",
  "周二想放假",
];

const XHS_SWEET_CURATED = [
  "桃桃乌龙",
  "橘子汽水",
  "芋泥波波",
  "柚子茶三分糖",
  "糯米团子",
  "酥酥不吃葱",
  "半糖加冰",
  "芝士奶盖",
  "一颗青提",
  "草莓奶冻",
  "气泡小柠檬",
  "软软爱吃糖",
  "奶盐苏打",
  "白桃气泡水",
  "脆脆鲨鱼",
  "米米爱吃梨",
];

const XHS_BLOGGER_CURATED = [
  "林林爱分享",
  "阿宁的居家日记",
  "小夏的选物志",
  "周末去哪玩",
  "程程的生活录",
  "安安的好物清单",
  "温温做功课",
  "阿染的日常笔记",
  "小叶子的试吃间",
  "阿泽测评日记",
  "小禾居家日常",
  "晴晴爱折腾",
];

const XHS_EN_CN_CURATED = [
  "Momo的碎片",
  "Kiki在努力",
  "Luna慢生活",
  "Nora今天开心吗",
  "Yuki日常",
  "Coco不熬夜",
  "Vivi爱拍照",
  "Leo的周末",
  "Mia喝奶茶",
  "Evan在路上",
  "Sora的咖啡机",
  "Zoe不吃香菜",
];

const DOUYIN_FUNNY_CURATED = [
  "干饭第一名",
  "熬夜冠军小王",
  "退堂鼓一级选手",
  "精神状态良好",
  "主打一个随缘",
  "别催我在写了",
  "摸鱼达人阿强",
  "先睡为敬",
  "纯属路过看看",
  "卡里余额不足",
  "天天想退休",
  "喝水都长胖",
  "今天没带脑子",
  "专业凑热闹",
];

const DOUYIN_REAL_CURATED = [
  "老陈爱喝茶",
  "阿伟不熬夜",
  "大刘的日常",
  "海边吹风",
  "山野清风",
  "城南旧事",
  "微风拂面",
  "听雨轩主",
  "简单生活",
  "向阳而生",
  "随心而行",
  "静待花开",
  "老张逛菜场",
  "阿杰爱钓鱼",
];

const DOUYIN_CITY_CURATED = [
  "杭州小赵",
  "成都吃货阿凯",
  "98年打工人",
  "00后养猫人",
  "爱吃火锅的鱼",
  "苏州小陈",
  "上海租房日记",
  "广州早茶选手",
  "长沙爱吃辣",
  "95后老阿姨",
  "北京地铁常客",
  "南京梧桐树下",
];

const XHS_NAMES = ["小林", "小周", "阿橘", "阿宁", "小夏", "林林", "小沈", "阿黎", "小鱼", "阿禾", "安安", "知知", "然然", "小吴"];
const XHS_TIMES = ["今天", "周末", "周三", "周五", "傍晚", "清晨", "雨天", "下班后", "假期"];
const XHS_THINGS = ["冰美式", "晚风", "阳光", "小猫", "奶茶", "碎片", "散步", "热汤面", "便利店", "日记"];
const XHS_STATES = ["不想上班", "想早睡", "在发呆", "去吹风", "在攒钱", "吃饱了", "刚下班", "逛超市"];

const SWEET_FRUITS = ["桃桃", "橘子", "青提", "草莓", "柚子", "芒芒", "荔枝", "西柚", "葡萄", "蓝莓", "奶昔", "麻薯"];
const SWEET_DRINKS = ["乌龙", "汽水", "波波", "冰沙", "气泡水", "布丁", "奶盖", "苏打", "小丸子", "可颂", "三分糖", "加冰"];
const SWEET_QUIRKS = ["不吃葱", "不加糖", "爱吃辣", "要冰的", "不熬夜", "爱喝茶", "慢半拍"];

const BLOGGER_NAMES = ["阿宁", "小夏", "林林", "程程", "温温", "阿染", "小叶", "晴晴", "小陈", "阿言"];
const BLOGGER_SUFFIXES = ["的生活录", "的居家日记", "的选物志", "爱分享", "做功课", "爱探店", "好物记", "避坑记", "的碎碎念"];

const EN_NAMES = ["Momo", "Kiki", "Luna", "Nora", "Yuki", "Coco", "Vivi", "Mia", "Zoe", "Leo", "Evan", "Sora", "Tina", "Amy"];
const EN_SUFFIXES = ["的碎片", "在努力", "慢生活", "日常", "不熬夜", "爱拍照", "今天开心吗", "的周末", "喝奶茶", "在路上"];

const FUNNY_PREFIX = ["专业", "资深", "一级", "首席", "特级", "兼职", "全自动", "野生"];
const FUNNY_ROLES = ["退堂鼓选手", "干饭人", "摸鱼人", "熬夜冠军", "凑热闹选手", "吃瓜群众", "发呆专家", "摆烂大王"];
const FUNNY_SLOGANS = ["主打一个", "纯属", "先", "天天", "别催我"];
const FUNNY_ENDS = ["随缘", "路过看看", "睡为敬", "想退休", "在路上"];

const REAL_SURNAMES = ["老陈", "老张", "老李", "阿伟", "阿杰", "大刘", "老周", "阿明", "老赵", "大吴"];
const REAL_HABITS = ["爱喝茶", "爱钓鱼", "不熬夜", "的日常", "逛公园", "养花记", "在跑步", "爱做饭"];
const REAL_SCENES = ["海边", "山野", "城南", "巷口", "江边", "林间", "湖畔", "屋檐"];
const REAL_NOUNS = ["吹风", "清风", "旧事", "听雨", "落日", "晚霞", "星光", "行者"];

const CITIES = ["杭州", "成都", "苏州", "广州", "长沙", "南京", "武汉", "重庆", "深圳", "上海", "厦门", "西安"];
const CITY_ROLES = ["小赵", "小陈", "阿凯", "吃货", "打工人", "养猫人", "早茶选手", "散步选手", "干饭人"];
const AGES = ["95后", "98年", "00后", "99年", "02年"];
const AGE_LABELS = ["打工人", "养猫人", "爱吃火锅", "爱喝奶茶", "社畜日常", "新手司机"];

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

function generateSingleForConcreteStyle(style: Exclude<NicknameStyleId, "mixed">): string {
  switch (style) {
    case "xhs_daily": {
      const r = Math.random();
      if (r < 0.35) return pick(XHS_DAILY_CURATED);
      if (r < 0.7) return `${pick(XHS_STATES)}的${pick(XHS_NAMES)}`;
      return `${pick(XHS_TIMES)}的${pick(XHS_THINGS)}`;
    }
    case "xhs_sweet": {
      const r = Math.random();
      if (r < 0.35) return pick(XHS_SWEET_CURATED);
      if (r < 0.75) return `${pick(SWEET_FRUITS)}${pick(SWEET_DRINKS)}`;
      return `${pick(SWEET_FRUITS)}${pick(SWEET_QUIRKS)}`;
    }
    case "xhs_blogger": {
      if (Math.random() < 0.35) return pick(XHS_BLOGGER_CURATED);
      return `${pick(BLOGGER_NAMES)}${pick(BLOGGER_SUFFIXES)}`;
    }
    case "xhs_en_cn": {
      if (Math.random() < 0.35) return pick(XHS_EN_CN_CURATED);
      return `${pick(EN_NAMES)}${pick(EN_SUFFIXES)}`;
    }
    case "douyin_funny": {
      const r = Math.random();
      if (r < 0.4) return pick(DOUYIN_FUNNY_CURATED);
      if (r < 0.75) return `${pick(FUNNY_PREFIX)}${pick(FUNNY_ROLES)}`;
      return `${pick(FUNNY_SLOGANS)}${pick(FUNNY_ENDS)}`;
    }
    case "douyin_real": {
      const r = Math.random();
      if (r < 0.35) return pick(DOUYIN_REAL_CURATED);
      if (r < 0.7) return `${pick(REAL_SURNAMES)}${pick(REAL_HABITS)}`;
      return `${pick(REAL_SCENES)}${pick(REAL_NOUNS)}`;
    }
    case "douyin_city": {
      const r = Math.random();
      if (r < 0.35) return pick(DOUYIN_CITY_CURATED);
      if (r < 0.7) return `${pick(CITIES)}${pick(CITY_ROLES)}`;
      return `${pick(AGES)}${pick(AGE_LABELS)}`;
    }
  }
}

const CONCRETE_STYLES: Array<Exclude<NicknameStyleId, "mixed">> = [
  "xhs_daily",
  "xhs_sweet",
  "xhs_blogger",
  "xhs_en_cn",
  "douyin_funny",
  "douyin_real",
  "douyin_city",
];

export function generateNicknames(
  style: NicknameStyleId = "mixed",
  count = 10,
  excludeSet: ReadonlySet<string> = new Set(),
): Array<{ nickname: string; style: NicknameStyleId }> {
  const safeCount = Math.min(256, Math.max(1, Math.round(count)));
  const seen = new Set<string>(excludeSet);
  const out: Array<{ nickname: string; style: NicknameStyleId }> = [];
  let attempts = 0;
  const maxAttempts = safeCount * 30 + 60;

  while (out.length < safeCount && attempts < maxAttempts) {
    attempts++;
    const concreteStyle =
      style === "mixed" ? CONCRETE_STYLES[attempts % CONCRETE_STYLES.length]! : style;
    const candidate = generateSingleForConcreteStyle(concreteStyle).trim();
    if (!candidate || candidate.length < 2 || candidate.length > 16) continue;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    out.push({ nickname: candidate, style: concreteStyle });
  }
  return out;
}

export async function generateNicknamesWithAI(opts: {
  apiKey: string;
  baseUrl: string;
  model: string;
  style: NicknameStyleId;
  count: number;
  topic?: string;
  personaHint?: string;
  existing?: string[];
}): Promise<string[]> {
  const creds = resolveModelCredentials({
    api_key: opts.apiKey,
    base_url: opts.baseUrl,
    model: opts.model,
  });
  if (!creds.ok) {
    throw new Error(creds.detail);
  }
  const styleMeta = NICKNAME_STYLES.find((s) => s.id === opts.style) ?? NICKNAME_STYLES[0]!;
  const safeCount = Math.min(50, Math.max(1, Math.round(opts.count)));
  const existingPreview = (opts.existing ?? []).slice(0, 30).join("、");
  const topicHint = opts.topic?.trim();

  const client = new OpenAI({
    apiKey: creds.apiKey,
    baseURL: creds.baseUrl,
    timeout: 30_000,
    maxRetries: 1,
  });

  const resp = await client.chat.completions.create({
    model: creds.model,
    temperature: 0.9,
    max_tokens: 2000,
    messages: [
      {
        role: "system",
        content:
          "你是国内社交平台起名专家，熟悉抖音和小红书真实普通用户的命名习惯。只返回一个合法 JSON 字符串数组，不要输出任何额外说明或 Markdown 代码块。",
      },
      {
        role: "user",
        content: [
          `请生成 ${safeCount} 个真实自然的中文社交账号昵称。`,
          `目标风格：${styleMeta.label}（${styleMeta.description}）。`,
          `参考例子：${styleMeta.examples.join("、")}。`,
          topicHint ? `垂直主题/行业关键词：${topicHint}（请把该主题的自然生活词融进昵称里）。` : "",
          opts.personaHint ? `账号人设补充：${opts.personaHint}` : "",
          existingPreview ? `避开以下已有昵称：${existingPreview}` : "",
          "要求：1) 长度 3~11 个字；2) 像真实活人（避免营销词、微信/加V/咨询/客服、生硬数字编号、非主流火星文）；3) 互不重复，返回纯 JSON 数组如 [\"桃桃乌龙\", \"今天也要早睡\"]。",
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ],
  });

  const text = extractOpenAiMessageText(resp.choices[0]?.message?.content, "\n").trim();
  const match = text.match(/\[[\s\S]*\]/);
  let parsed: unknown = null;
  if (match) {
    try {
      parsed = JSON.parse(match[0]);
    } catch {
      parsed = null;
    }
  }
  const results: string[] = [];
  const seen = new Set<string>(opts.existing ?? []);
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const clean = item.trim().replace(/^["'「【]+|["'」】]+$/g, "");
      if (clean.length >= 2 && clean.length <= 16 && !seen.has(clean)) {
        seen.add(clean);
        results.push(clean);
      }
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const clean = line.replace(/^\s*(?:\d+[.、\s-]+|[-*•]\s*)/, "").trim();
      if (clean.length >= 2 && clean.length <= 16 && !seen.has(clean)) {
        seen.add(clean);
        results.push(clean);
      }
    }
  }
  return results.slice(0, safeCount);
}

export async function fetchNicknameFromCustomApi(
  url: string,
  jsonPath?: string,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const cleanUrl = url.trim();
  if (!/^https?:\/\/\S+$/i.test(cleanUrl)) {
    throw new Error("自定义名称 API 地址无效，请填写 http/https 链接");
  }
  const fetchFn = opts.fetchImpl ?? fetch;
  const resp = await fetchFn(
    cleanUrl,
    buildProxiedFetchInit(
      cleanUrl,
      {
        redirect: "follow",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
        headers: { "User-Agent": "phone-adb-agent/0.1" },
      },
      Boolean(opts.fetchImpl),
    ),
  );
  if (!resp.ok) {
    throw new Error(`自定义名称 API 请求失败: HTTP ${resp.status}`);
  }
  const rawText = (await resp.text()).trim();
  if (!rawText) {
    throw new Error("自定义名称 API 返回为空");
  }
  try {
    const json = JSON.parse(rawText) as unknown;
    if (jsonPath?.trim()) {
      const val = getByJsonPath(json, jsonPath.trim());
      if (typeof val === "string" && val.trim()) return val.trim();
    }
    const found = findFirstStringField(json);
    if (found) return found;
  } catch {
    const firstLine = rawText.split(/\r?\n/)[0]?.trim() ?? "";
    if (firstLine && firstLine.length <= 32) return firstLine;
  }
  throw new Error("未能从自定义名称 API 响应中解析出昵称文本");
}

export function buildProfileUpdatePromptSuffix(opts: {
  targetNickname?: string;
  avatarPushed?: boolean;
}): string {
  const lines: string[] = [];
  if (!opts.avatarPushed && !opts.targetNickname) return "";
  lines.push("【本轮账号资料更新注入参数】");
  if (opts.avatarPushed) {
    lines.push(
      "- 头像素材已准备就绪：系统已通过 ADB 将目标头像推送到手机系统相册的最新第 1 张。当在 App「编辑资料」中点击更换头像并进入「从相册选择」时，直接选择相册中最新/第 1 张头像图片并确认裁剪保存即可（无需打开浏览器或下载图片）。",
    );
  }
  if (opts.targetNickname) {
    lines.push(
      `- 目标新昵称：「${opts.targetNickname}」。请点击昵称输入框，先清空旧昵称，再使用 type 动作精确输入 "${opts.targetNickname}"（不要擅自改名或增删字符），最后点击保存。`,
    );
  }
  lines.push(
    "- 异常处理：若界面提示「昵称修改次数已达上限」「今日已达到修改次数限制」「账号资料审核中」或「包含违规词」导致无法完成修改，请不要反复硬点重试，直接执行 finish 并在 reason 中如实说明平台提示原因。",
  );
  return lines.join("\n");
}
