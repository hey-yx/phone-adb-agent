export async function api<T = unknown>(url: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...opts.headers },
    ...opts,
  });
  const data = (await res.json().catch(() => ({}))) as { detail?: string };
  if (!res.ok) {
    throw new Error(data.detail || `HTTP ${res.status}`);
  }
  return data as T;
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return iso;
  }
}

export function fmtLoopMode(mode: string, rounds: number): string {
  if (mode === "infinite") return "无限循环";
  if (mode === "count") return `循环 ${rounds} 轮`;
  return "单次";
}

export function isWirelessDeviceSerial(serial: string): boolean {
  return Boolean(
    serial && (serial.includes(":") || serial.includes("_adb-tls-connect") || serial.includes("_adb._tcp")),
  );
}

export function isMdnsAutoSerial(serial: string): boolean {
  return Boolean(
    serial && !serial.includes(":") && (serial.includes("_adb-tls-connect") || serial.includes("_adb._tcp")),
  );
}

export function isLoopbackBaseUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host === "0.0.0.0";
  } catch {
    return false;
  }
}

export const EVENT_LABELS: Record<string, string> = {
  status: "状态",
  step: "动作",
  confirm_required: "需确认",
  finished: "已完成",
  interrupted: "已中断",
  error: "异常",
};

export const RUN_STATUS_LABELS: Record<string, string> = {
  finished: "已完成",
  interrupted: "已中断",
  running: "运行中",
};

export const IP_ACTION_LABELS: Record<string, string> = {
  check: "查询 IP",
  rotate_ok: "换 IP 成功",
  rotate_fail: "换 IP 失败",
};

export const COMMENT_MODE_LABELS: Record<string, string> = {
  hybrid: "1:1 交替（内容库 + AI）",
  ai_only: "纯 AI 自由发挥（不用库）",
  library_only: "严格使用内容库",
};

export function fmtCommentMode(mode: string | null | undefined): string {
  if (!mode) return "未指定";
  return COMMENT_MODE_LABELS[mode] || mode;
}
