import sharp from "sharp";

export function safeDecodeSerial(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function isValidHttpUrl(url: string): boolean {
  return /^https?:\/\/\S+$/i.test(url.trim());
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host === "0.0.0.0";
  } catch {
    return false;
  }
}

export function parsePositiveIntId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function normCoordToPx(nx: number, ny: number, width: number, height: number): { x: number; y: number } {
  return {
    x: Math.min(width - 1, Math.max(0, Math.round(nx * width))),
    y: Math.min(height - 1, Math.max(0, Math.round(ny * height))),
  };
}

export function extractOpenAiMessageText(rawContent: unknown, joiner = "\n"): string {
  if (!Array.isArray(rawContent)) {
    return String(rawContent ?? "");
  }
  return rawContent
    .map((part) =>
      part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : "",
    )
    .join(joiner);
}

export async function transcodePreviewJpeg(bytes: Buffer, maxSize = 900): Promise<Buffer> {
  const clamped = Math.min(1920, Math.max(360, Math.round(maxSize) || 900));
  return sharp(bytes)
    .resize({ width: clamped, height: clamped, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 78 })
    .toBuffer();
}

export function resolveModelCredentials(input: {
  api_key: string;
  base_url: string;
  model: string;
}): { ok: true; apiKey: string; baseUrl: string; model: string } | { ok: false; detail: string } {
  const model = input.model.trim();
  if (!model) {
    return { ok: false, detail: "请填写视觉模型名称。" };
  }
  const baseUrl = input.base_url.trim();
  if (!isValidHttpUrl(baseUrl)) {
    return { ok: false, detail: "请填写合法的模型 Base URL（需以 http:// 或 https:// 开头）。" };
  }

  const lowerUrl = baseUrl.toLowerCase();
  const isLoopback = isLoopbackUrl(baseUrl);
  const envFallback = isLoopback
    ? process.env.VLM_API_KEY || ""
    : lowerUrl.includes("bigmodel.cn")
      ? process.env.ZHIPU_API_KEY || process.env.BIGMODEL_API_KEY || process.env.ZHIPUAI_API_KEY || ""
      : lowerUrl.includes("dashscope") || lowerUrl.includes("aliyuncs.com")
        ? process.env.DASHSCOPE_API_KEY || process.env.VLM_API_KEY || ""
        : lowerUrl.includes("volces.com")
          ? process.env.ARK_API_KEY || process.env.VOLCENGINE_API_KEY || process.env.VLM_API_KEY || ""
          : process.env.VLM_API_KEY || process.env.OPENAI_API_KEY || "";

  const apiKey = input.api_key.trim() || envFallback || (isLoopback ? "local" : "");
  if (!apiKey) {
    return { ok: false, detail: "请填写模型 API Key（或设置环境变量 DASHSCOPE_API_KEY / OPENAI_API_KEY）。" };
  }
  return { ok: true, apiKey, baseUrl, model };
}
