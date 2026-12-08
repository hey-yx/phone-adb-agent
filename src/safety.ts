import sharp, { type Sharp } from "sharp";

export interface SafetyConfig {
  maxSteps: number;
  /** 0 means unlimited duration (recommended for long loop tasks). */
  maxDurationSec: number;
  /** 0 disables same-screen stuck protection. */
  maxSameScreen: number;
  maxConsecutiveErrors: number;
  /** Consecutive identical action threshold; 0 disables repeat-action fuse. */
  maxRepeatActions?: number;
  stepDelaySec: number;
  confirmSensitiveActions: boolean;
}

export const DEFAULT_SAFETY_CONFIG: SafetyConfig = {
  maxSteps: 300,
  maxDurationSec: 3600,
  maxSameScreen: 4,
  maxConsecutiveErrors: 3,
  maxRepeatActions: 4,
  stepDelaySec: 1.0,
  confirmSensitiveActions: true,
};

const CJK_SENSITIVE_KEYWORDS = [
  "支付",
  "付款",
  "转账",
  "确认订单",
  "立即购买",
  "删除",
  "卸载",
  "注销",
  "密码",
  "验证码",
];

const ASCII_SENSITIVE_RE = /\b(pay|payment|checkout|transfer|delete|uninstall|password)\b/i;

const CLEAR_INPUT_CONTEXT_RE =
  /搜索框|输入框|搜索词|旧搜索词|旧词|关键词|输入内容|文本|文字|输入法|退格|叉号|清除|清空|重输|重新搜索|backspace|clear\s*(?:input|text|search|query)|search\s*(?:box|bar|input)|(?:search|clear|delete)_(?:btn|icon|all)|(?:iv|btn)_clear/i;
const DESTRUCTIVE_TARGET_RE =
  /笔记|帖子|作品|评论|动态|视频|照片|图片|文件|账号|账户|好友|联系人|聊天|对话|记录|订单|商品|购物车|应用|软件|\b(?:app|account|post|note|comment|file|message|chat|order|cart)\b/i;
const NEGATED_THOUGHT_RE =
  /(?:无需|不需要|不用|不必|跳过|非|不涉及)(?:输入|填写|进行)?(?:支付|付款|转账|删除|卸载|注销|密码|验证码)/g;

export interface SensitiveCheckContext {
  action?: string;
  targetLabel?: string;
}

export function isSensitiveAction(
  thought: string,
  actionText = "",
  context?: SensitiveCheckContext,
): string | null {
  const action = context?.action?.toLowerCase().trim();
  if (action && !["tap", "long_press", "type"].includes(action)) {
    return null;
  }

  const sanitizedThought = thought.replace(NEGATED_THOUGHT_RE, " ");
  const targetLabel = context?.targetLabel ?? "";
  const combined = `${sanitizedThought} ${actionText} ${targetLabel}`;

  const isInputClearOnly =
    action !== "type" &&
    (/\bdelete\s+all\b/i.test(combined) || CLEAR_INPUT_CONTEXT_RE.test(combined)) &&
    !DESTRUCTIVE_TARGET_RE.test(`${actionText} ${targetLabel}`) &&
    !/删除(?:该|这条|此|当前|全部|所有)?\s*(?:笔记|帖子|作品|评论|动态|视频|照片|图片|文件|账号|账户|好友|联系人|聊天|对话|记录|订单|商品|购物车|应用|软件)/.test(
      sanitizedThought,
    );

  for (const kw of CJK_SENSITIVE_KEYWORDS) {
    if (kw === "删除" && isInputClearOnly) continue;
    if (combined.includes(kw)) return kw;
  }

  let normalizedAscii = combined.replace(/\bfile\s+transfer\b/gi, " ");
  if (isInputClearOnly) {
    normalizedAscii = normalizedAscii.replace(/\bdelete(?:\s+all)?\b/gi, " ");
  }
  const m = ASCII_SENSITIVE_RE.exec(normalizedAscii);
  if (m?.[1]) return m[1].toLowerCase();
  return null;
}

export interface SensitiveAssessmentInput {
  action: string;
  thought: string;
  actionText?: string;
  targetOwnLabel?: string;
  targetInnerLabel?: string;
  targetResourceId?: string;
  targetPassword?: boolean;
  vlmSensitive?: boolean;
  vlmSensitiveReason?: string;
}

const STRONG_BUTTON_LABEL_RE =
  /确认支付|立即支付|立即付款|去支付|去付款|确认转账|立即购买|确认购买|提交订单|确认订单|确认删除|永久删除|注销账号|确定卸载|确认卸载|\b(?:pay\s*now|confirm\s*pay|checkout|delete\s*account|uninstall)\b/i;
const PASSWORD_FIELD_RE = /password|passwd|pwd|otp|pin|cvv|密码|验证码|口令/i;
const BROWSING_POST_CONTEXT_RE = /笔记|帖子|图文|视频|文章|攻略|分享|干货|标题|评论|广告|结果页/;
const QUOTED_TITLE_RE = /[「『《“"][^」』》”"\n]{1,60}[」』》”"]/g;

/** Returns a short user-facing reason if the action is genuinely sensitive, or null otherwise. */
export function detectSensitiveReason(input: SensitiveAssessmentInput): string | null {
  const action = input.action.toLowerCase().trim();
  if (!["tap", "long_press", "type"].includes(action)) {
    return null;
  }

  if (input.vlmSensitive === true) {
    return input.vlmSensitiveReason?.trim() || "模型判断当前操作涉及资金、不可逆删除或账号安全";
  }

  const thought = input.thought.trim();
  const actionText = (input.actionText ?? "").trim();
  const targetOwnLabel = (input.targetOwnLabel ?? "").trim();
  const targetResourceId = (input.targetResourceId ?? "").trim();

  if (action === "type") {
    if (input.targetPassword || PASSWORD_FIELD_RE.test(`${targetOwnLabel} ${targetResourceId}`)) {
      return "正在向密码或验证码输入框输入内容";
    }
    if (/(?:输入|填写|填入)(?:登录|支付|交易|确认)?(?:密码|验证码|口令)/.test(thought.replace(NEGATED_THOUGHT_RE, " "))) {
      return "正在输入密码或验证码";
    }
    return null;
  }

  const ownBtnLabel =
    targetOwnLabel || (input.targetInnerLabel && input.targetInnerLabel.length <= 14 ? input.targetInnerLabel : "");
  const thoughtToCheck = BROWSING_POST_CONTEXT_RE.test(thought.replace(NEGATED_THOUGHT_RE, " "))
    ? thought.replace(NEGATED_THOUGHT_RE, " ").replace(QUOTED_TITLE_RE, " ")
    : thought.replace(NEGATED_THOUGHT_RE, " ");

  if (ownBtnLabel) {
    if (STRONG_BUTTON_LABEL_RE.test(ownBtnLabel)) {
      return `即将点击高风险按钮「${ownBtnLabel.slice(0, 24)}」`;
    }
    const isClearButtonWithSearchContext =
      /^(?:delete|delete\s+all|clear|clear\s+all|全部删除|全部清空|全部清除|清空|清除|删除)$/i.test(ownBtnLabel.trim()) &&
      CLEAR_INPUT_CONTEXT_RE.test(`${thoughtToCheck} ${actionText} ${targetResourceId}`) &&
      !DESTRUCTIVE_TARGET_RE.test(`${thoughtToCheck} ${actionText} ${ownBtnLabel}`);
    if (!isClearButtonWithSearchContext) {
      const btnKw = isSensitiveAction("", ownBtnLabel, {
        action,
        targetLabel: `${ownBtnLabel} ${targetResourceId}`.trim(),
      });
      if (btnKw) {
        return `目标控件「${ownBtnLabel.slice(0, 24)}」涉及「${btnKw}」`;
      }
    }
  }

  // When VLM assessed the screen and explicitly set sensitive=false, trust it unless a button/password guardrail hit above.
  if (input.vlmSensitive === false) {
    return null;
  }

  const thoughtKw = isSensitiveAction(thoughtToCheck, actionText, {
    action,
    targetLabel: `${ownBtnLabel} ${targetResourceId}`.trim(),
  });
  return thoughtKw ? `操作涉及「${thoughtKw}」` : null;
}

const FINGERPRINT_GRID = 24;
const SAME_SCREEN_BIT_THRESHOLD = 10;
const LUMA_GRID_W = 32;
const LUMA_GRID_H = 48;
const LUMA_CELL_DIFF_THRESHOLD = 14;
const LUMA_CHANGED_CELLS_MIN = 6;

export interface ScreenSignature {
  bits: string;
  luma: Uint8Array;
}

export async function computeFingerprintFromSharp(img: Sharp): Promise<string> {
  const { data } = await img
    .grayscale()
    .resize(FINGERPRINT_GRID, FINGERPRINT_GRID, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let sum = 0;
  for (const px of data) sum += px;
  const avg = sum / data.length;

  let bits = "";
  for (const px of data) bits += px >= avg ? "1" : "0";
  return bits;
}

export async function computeScreenSignatureFromSharp(img: Sharp): Promise<ScreenSignature> {
  const [bits, lumaBuf] = await Promise.all([
    computeFingerprintFromSharp(img.clone()),
    img
      .clone()
      .grayscale()
      .resize(LUMA_GRID_W, LUMA_GRID_H, { fit: "fill" })
      .raw()
      .toBuffer(),
  ]);
  return { bits, luma: new Uint8Array(lumaBuf) };
}

export function isLumaGridChanged(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return true;
  let changedCells = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]! - b[i]!) > LUMA_CELL_DIFF_THRESHOLD) {
      changedCells++;
      if (changedCells >= LUMA_CHANGED_CELLS_MIN) return true;
    }
  }
  return false;
}

export async function computeScreenFingerprint(pngBytes: Buffer): Promise<string> {
  return computeFingerprintFromSharp(sharp(pngBytes));
}

export function hammingDistanceBits(b1: string, b2: string): number {
  if (!b1 || !b2 || b1.length !== b2.length) return 999;
  let diff = 0;
  for (let i = 0; i < b1.length; i++) {
    if (b1[i] !== b2[i]) diff++;
  }
  return diff;
}

export class SafetyMonitor {
  readonly startTime = Date.now();
  private pausedMs = 0;
  private lastFingerprint = "";
  private lastLuma: Uint8Array | null = null;
  private lastUiDigest = "";
  private sameScreenStreak = 0;
  private lastScreenChanged = true;
  private consecutiveErrors = 0;
  private recentActions: string[] = [];

  constructor(readonly config: SafetyConfig) {}

  addPausedMs(ms: number): void {
    if (ms > 0) this.pausedMs += ms;
  }

  elapsedSec(): number {
    return Math.round((Math.max(0, Date.now() - this.startTime - this.pausedMs) / 1000) * 10) / 10;
  }

  didLastScreenChange(): boolean {
    return this.lastScreenChanged;
  }

  resetSameScreen(): void {
    this.lastFingerprint = "";
    this.lastLuma = null;
    this.lastUiDigest = "";
    this.sameScreenStreak = 0;
  }

  resetActionStreak(): void {
    this.recentActions = [];
  }

  resetRound(): void {
    this.lastFingerprint = "";
    this.lastLuma = null;
    this.lastUiDigest = "";
    this.sameScreenStreak = 0;
    this.lastScreenChanged = true;
    this.consecutiveErrors = 0;
    this.recentActions = [];
  }

  checkBeforeStep(step: number, stopRequested: boolean): string | null {
    if (stopRequested) return "用户手动触发了紧急停止。";
    if (step > this.config.maxSteps) {
      return `已达到最大步数限制 (${this.config.maxSteps} 步)，自动中断以防止无限循环。`;
    }
    if (
      this.config.maxDurationSec > 0 &&
      (Date.now() - this.startTime - this.pausedMs) / 1000 > this.config.maxDurationSec
    ) {
      return `已达到最长运行时间限制 (${Math.round(this.config.maxDurationSec)} 秒)，自动超时中断。`;
    }
    return null;
  }

  recordFingerprint(fp: string): string | null {
    return this.recordObservation({ bits: fp, luma: new Uint8Array(0) });
  }

  recordObservation(
    sig: ScreenSignature,
    uiDigest = "",
    skipStrikeIfUnchanged = false,
  ): string | null {
    const bitsChanged =
      !this.lastFingerprint || hammingDistanceBits(this.lastFingerprint, sig.bits) > SAME_SCREEN_BIT_THRESHOLD;
    const lumaChanged = sig.luma.length > 0 && isLumaGridChanged(this.lastLuma, sig.luma);
    const uiChanged = Boolean(uiDigest && this.lastUiDigest && uiDigest !== this.lastUiDigest);
    const changed = bitsChanged || lumaChanged || uiChanged;

    this.lastFingerprint = sig.bits;
    if (sig.luma.length > 0) this.lastLuma = sig.luma;
    if (uiDigest) this.lastUiDigest = uiDigest;

    if (this.config.maxSameScreen <= 0) {
      this.lastScreenChanged = changed;
      return null;
    }

    if (changed) {
      this.sameScreenStreak = 1;
      this.lastScreenChanged = true;
      return null;
    }

    this.lastScreenChanged = false;
    if (skipStrikeIfUnchanged) {
      return null;
    }

    this.sameScreenStreak += 1;
    if (this.sameScreenStreak >= this.config.maxSameScreen) {
      return `连续 ${this.sameScreenStreak} 步画面几乎无变化（疑似卡死或操作无效），已触发自动中断保护。`;
    }
    return null;
  }

  async recordScreen(pngBytes: Buffer): Promise<string | null> {
    if (this.config.maxSameScreen <= 0) return null;
    const fp = await computeScreenFingerprint(pngBytes);
    return this.recordFingerprint(fp);
  }

  recordAction(signature: string): string | null {
    const threshold = this.config.maxRepeatActions ?? 4;
    if (threshold <= 0) return null;
    const windowSize = Math.max(threshold, 6);
    this.recentActions.push(signature);
    if (this.recentActions.length > windowSize) {
      this.recentActions = this.recentActions.slice(-windowSize);
    }
    if (this.recentActions.length >= threshold && new Set(this.recentActions.slice(-threshold)).size === 1) {
      return `检测到连续 ${threshold} 次重复执行相同动作 (${signature})，已触发防死循环中断。`;
    }
    if (this.recentActions.length >= 6) {
      const r = this.recentActions.slice(-6);
      const is2Cycle = r[0] === r[2] && r[2] === r[4] && r[1] === r[3] && r[3] === r[5] && r[0] !== r[1];
      const is3Cycle = r[0] === r[3] && r[1] === r[4] && r[2] === r[5] && new Set(r.slice(0, 3)).size > 1;
      if (is2Cycle || is3Cycle) {
        return `检测到连续往返死循环 (${r.slice(0, is2Cycle ? 2 : 3).join(" ↔ ")})，已触发防死循环中断。`;
      }
    }
    return null;
  }

  recordSuccess(): void {
    this.consecutiveErrors = 0;
  }

  recordError(errMsg: string): string | null {
    this.consecutiveErrors += 1;
    if (this.consecutiveErrors >= this.config.maxConsecutiveErrors) {
      return `连续失败 ${this.consecutiveErrors} 次，已自动中断。最后错误: ${errMsg}`;
    }
    return null;
  }
}
