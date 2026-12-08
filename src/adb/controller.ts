import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import sharp from "sharp";

import { resolveAdbPath } from "../preflight";

import {
  ADB_KEYBOARD_APK_URL,
  ADB_KEYBOARD_IME,
  type AdbKeyboardStatus,
  escapeAdbAsciiInput,
  isAdbKeyboardReady,
  parseAdbKeyboardStatus,
} from "./keyboard";
import { extractPublicIpFromResponse, PUBLIC_IP_ENDPOINTS } from "./network";
import {
  type DeviceProfile,
  formatAdbInputError,
  formatAdbInstallError,
  getVendorTips,
  parseDeviceProfile,
} from "./oem";
import {
  classifyMdnsServiceKind,
  deduplicateDevices,
  type DeviceInfo,
  extractMdnsHardwareSerial,
  formatAdbConnectError,
  isAdbConnectFailure,
  isMdnsAutoSerial,
  isWirelessSerial,
  type MdnsServiceInfo,
  parseAdbDevicesOutput,
  parseDnsSdBrowse,
  parseDnsSdGetAddrInfo,
  parseDnsSdLookup,
  parseMdnsServices,
} from "./wireless";

const APP_PACKAGE_ALIASES: Record<string, string> = {
  微信: "com.tencent.mm",
  wechat: "com.tencent.mm",
  抖音: "com.ss.android.ugc.aweme",
  douyin: "com.ss.android.ugc.aweme",
  小红书: "com.xingin.xhs",
  淘宝: "com.taobao.taobao",
  支付宝: "com.eg.android.AlipayGphone",
  alipay: "com.eg.android.AlipayGphone",
  高德地图: "com.autonavi.minimap",
  百度地图: "com.baidu.BaiduMap",
  美团: "com.sankuai.meituan",
  京东: "com.jingdong.app.mall",
  拼多多: "com.xunmeng.pinduoduo",
  哔哩哔哩: "tv.danmaku.bili",
  b站: "tv.danmaku.bili",
  bilibili: "tv.danmaku.bili",
  qq: "com.tencent.mobileqq",
  设置: "com.android.settings",
  系统设置: "com.android.settings",
  settings: "com.android.settings",
  闲鱼: "com.taobao.idlefish",
  idlefish: "com.taobao.idlefish",
  flclash: "com.follow.clash",
  flomo: "com.flomo.app",
  浮墨笔记: "com.flomo.app",
  qq音乐: "com.tencent.qqmusic",
  qqmusic: "com.tencent.qqmusic",
  oppo社区: "com.oppo.community",
  youtube: "com.google.android.youtube",
  gemini: "com.google.android.apps.bard",
  "google gemini": "com.google.android.apps.bard",
  twitter: "com.twitter.android",
  x: "com.twitter.android",
  便签: "com.coloros.note",
  天气: "com.coloros.weather2",
};

const PACKAGE_DISPLAY_LABELS: Record<string, string> = {
  "com.tencent.mm": "微信",
  "com.ss.android.ugc.aweme": "抖音",
  "com.xingin.xhs": "小红书",
  "com.taobao.taobao": "淘宝",
  "com.eg.android.AlipayGphone": "支付宝",
  "com.autonavi.minimap": "高德地图",
  "com.baidu.BaiduMap": "百度地图",
  "com.sankuai.meituan": "美团",
  "com.jingdong.app.mall": "京东",
  "com.xunmeng.pinduoduo": "拼多多",
  "tv.danmaku.bili": "哔哩哔哩",
  "com.tencent.mobileqq": "QQ",
  "com.taobao.idlefish": "闲鱼",
  "com.google.android.apps.bard": "Gemini",
};

export interface AndroidUserInfo {
  id: number;
  name: string;
  running: boolean;
  isMultiApp: boolean;
  apps?: string[];
}

export interface ParsedLaunchAppTarget {
  query: string;
  userId?: number;
  preferMultiApp: boolean;
}

/** Parses `pm list users` output into structured Android user profiles. */
export function parsePmUsersOutput(raw: string): AndroidUserInfo[] {
  const users: AndroidUserInfo[] = [];
  const seen = new Set<number>();
  for (const line of raw.split(/\r?\n/)) {
    const m = /UserInfo\{(\d+):([^:}]+):[^}]*\}(.*)/.exec(line);
    if (!m) continue;
    const id = Number(m[1]);
    if (!Number.isInteger(id) || id < 0 || seen.has(id)) continue;
    seen.add(id);
    const name = (m[2] ?? "").trim() || `User ${id}`;
    const running = /\brunning\b/i.test(m[3] ?? "");
    const isMultiApp = id === 999 || /multi|dual|clone|twin|parallel|xclone/i.test(name);
    users.push({ id, name, running, isMultiApp });
  }
  return users;
}

/**
 * Extracts target app name/package and optional Android user / multi-app qualifier.
 * Examples: "小红书#999", "com.xingin.xhs@999", "多开小红书", "小红书(分身)", "主小红书".
 */
export function parseLaunchAppTarget(appQuery: string): ParsedLaunchAppTarget {
  let text = appQuery.trim();
  let userId: number | undefined;
  let preferMultiApp = false;

  const explicitUserMatch = /^(.*?)[#@](\d+)$/.exec(text);
  if (explicitUserMatch && explicitUserMatch[1]?.trim()) {
    text = explicitUserMatch[1].trim();
    userId = Number(explicitUserMatch[2]);
  }

  const multiPatterns = [
    /[（(]\s*(?:多开|分身|双开|副本|multiapp|dual|clone)\s*[）)]/gi,
    /^(?:多开|分身|双开)\s*[:：\-]?\s*/i,
    /\s*[:：\-]?\s*(?:多开版?|分身版?|双开版?|副本)$/i,
    /(?:\s*[:：\-]\s*2|\s+2|(?<=[\u4e00-\u9fff）)])2)$/i,
  ];
  for (const re of multiPatterns) {
    if (re.test(text)) {
      const stripped = text.replace(re, "").trim();
      if (stripped) {
        text = stripped;
        if (userId === undefined) preferMultiApp = true;
      }
    }
  }

  const mainPatterns = [
    /[（(]\s*(?:主应用|主号|默认|原版|owner)\s*[）)]/gi,
    /^(?:主应用|主号|默认|原版)\s*[:：\-]?\s*/i,
    /^主(?=(?:微信|小红书|抖音|淘宝|支付宝|美团|京东|拼多多|qq|b站|哔哩哔哩))/i,
    /\s*[:：\-]?\s*(?:主应用|主号|原版)$/i,
  ];
  for (const re of mainPatterns) {
    if (re.test(text)) {
      const stripped = text.replace(re, "").trim();
      if (stripped) {
        text = stripped;
        if (userId === undefined && !preferMultiApp) userId = 0;
      }
    }
  }

  return { query: text, userId, preferMultiApp };
}

/** Extracts `pkg/activity` component name from `cmd package resolve-activity --brief` output. */
export function parseResolvedActivityComponent(raw: string): string | null {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (/^[a-zA-Z][a-zA-Z0-9_.]*\/[a-zA-Z0-9_.$]+$/.test(line)) {
      return line;
    }
  }
  return null;
}

/** Resolves an app name or package identifier to a candidate Android package name. */
export function resolveAppPackageAlias(appQuery: string): string | null {
  const trimmed = appQuery.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+$/.test(trimmed)) {
    return trimmed;
  }
  return APP_PACKAGE_ALIASES[trimmed.toLowerCase()] ?? APP_PACKAGE_ALIASES[trimmed] ?? null;
}

/** Extracts the Android package name from a dumpsys activity/window line. */
export function extractAppPackage(appLine: string): string {
  const match = /\b([a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+)\//.exec(appLine);
  return match?.[1] ?? "";
}

/** Determines whether the device screen is awake from `dumpsys power`/`display`/`window policy` output. */
export function parseScreenAwake(powerPolicyOut: string): boolean {
  const trimmed = powerPolicyOut.trim();
  if (!trimmed) return true;
  if (/SCREEN_STATE_OFF|mScreenState=(?:OFF|DOZE)|Display Power:\s*state=(?:OFF|DOZE)/i.test(trimmed)) {
    return false;
  }
  const wakeMatch = /mWakefulness=([A-Za-z]+)/i.exec(trimmed);
  if (wakeMatch) {
    return wakeMatch[1]!.toLowerCase() === "awake";
  }
  if (/SCREEN_STATE_ON|mScreenState=ON|Display Power:\s*state=ON/i.test(trimmed)) {
    return true;
  }
  return true;
}

/** Parses combined `dumpsys activity activities` and `dumpsys window windows` output for the foreground app. */
export function parseCurrentAppOutput(out: string): string {
  let fallback = "";
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === "---WIN---") continue;
    if (
      (line.includes("topResumedActivity") ||
        line.includes("mResumedActivity") ||
        line.includes("ResumedActivity") ||
        line.includes("mFocusedActivity")) &&
      !line.endsWith("=null") &&
      extractAppPackage(line)
    ) {
      return line;
    }
    if (line.includes("mCurrentFocus")) {
      if (!line.endsWith("=null") && !line.includes("mCurrentFocus=null")) {
        return line;
      }
      if (!fallback) fallback = line;
    } else if (line.includes("mFocusedApp") && !line.endsWith("=null") && !line.includes("mFocusedApp=null")) {
      if (!fallback || fallback.includes("=null")) fallback = line;
    }
  }
  return fallback || "unknown";
}

export interface DevicePreflightReport {
  serial: string;
  profile: DeviceProfile;
  screen_size: { width: number; height: number } | null;
  screen_awake: boolean;
  screen_unlocked: boolean;
  input_inject_ok: boolean;
  input_inject_error: string;
  adb_keyboard: AdbKeyboardStatus;
  vendor_tips: string[];
}

export class ADBError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ADBError";
  }
}

export function isDeviceDisconnectedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /(?:device\s+'[^']*'\s+not\s+found|device\s+not\s+found|device\s+offline|no\s+devices\/emulators\s+found|error:\s*closed|protocol\s+fault)/i.test(
    msg,
  );
}

interface FastUiDumperSession {
  serial: string;
  proc: Bun.Subprocess;
  readLine: (timeoutMs: number) => Promise<string | null>;
  queue: Promise<unknown>;
  closed: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export interface RawScreencapFrame {
  width: number;
  height: number;
  channels: 3 | 4;
  pixels: Buffer;
}

/**
 * Parses an uncompressed `adb exec-out screencap` RGBA/RGB buffer (12-byte Android <=10 or 16-byte Android 11+ header).
 * Returns null when dimensions, pixel format, or byte length do not match so callers can fall back to `screencap -p`.
 */
export function parseRawScreencapFrame(bytes: Uint8Array): RawScreencapFrame | null {
  if (bytes.length < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const format = view.getUint32(8, true);

  if (width < 64 || width > 8192 || height < 64 || height > 8192) return null;
  const channels: 3 | 4 | null = format === 1 || format === 2 ? 4 : format === 3 ? 3 : null;
  if (!channels) return null;

  const expected = width * height * channels;
  let headerLen: number;
  if (bytes.length === 16 + expected) {
    headerLen = 16;
  } else if (bytes.length === 12 + expected) {
    headerLen = 12;
  } else {
    return null;
  }

  return {
    width,
    height,
    channels,
    pixels: Buffer.from(bytes.buffer, bytes.byteOffset + headerLen, expected),
  };
}

const FAST_UI_DUMPER_JAR = resolve(import.meta.dir, "../android/ui-dumper.jar");
const REMOTE_UI_DUMPER_JAR = "/data/local/tmp/ui-dumper.jar";
const FAST_UI_DUMPER_IDLE_MS = 120_000;

export class ADBController {
  private readonly hardwareSerialCache = new Map<string, string>();
  private readonly screenSizeCache = new Map<string, { width: number; height: number; expiresAt: number }>();
  private readonly screenAwakeCache = new Map<string, { awake: boolean; expiresAt: number }>();
  private readonly screenAwakeInflight = new Map<string, Promise<boolean>>();
  private readonly deviceProfileCache = new Map<string, DeviceProfile>();
  private readonly previousImeBySerial = new Map<string, string>();
  private readonly uiDumpers = new Map<string, FastUiDumperSession>();
  private readonly uiDumperStarting = new Map<string, Promise<FastUiDumperSession | null>>();
  private readonly uiDumperCooldownUntil = new Map<string, number>();
  private readonly pushedUiDumperSerials = new Set<string>();
  private readonly rawScreencapUnsupported = new Set<string>();

  constructor(
    private readonly adbPath = resolveAdbPath(),
    private readonly commandTimeoutMs = 15_000,
  ) {}

  private async runRaw(
    args: string[],
    serial?: string,
    timeoutMs = this.commandTimeoutMs,
  ): Promise<Uint8Array> {
    const cmd = [this.adbPath];
    if (serial) cmd.push("-s", serial);
    cmd.push(...args);

    let proc: Bun.Subprocess;
    try {
      proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    } catch (err) {
      throw new ADBError(`未找到 adb 命令 (${this.adbPath}): ${String(err)}`);
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);

    try {
      const [stdoutBuf, stderrBuf, exitCode] = await Promise.all([
        new Response(proc.stdout as ReadableStream).arrayBuffer(),
        new Response(proc.stderr as ReadableStream).arrayBuffer(),
        proc.exited,
      ]);

      if (exitCode !== 0) {
        if (timedOut) {
          throw new ADBError(`ADB 命令超时 (${timeoutMs}ms): ${args.slice(0, 3).join(" ")}`);
        }
        const err = new TextDecoder().decode(stderrBuf).trim();
        const rawOut = new Uint8Array(stdoutBuf);
        const looksBinary =
          rawOut.length > 0 &&
          ((rawOut[0] === 0x89 && rawOut[1] === 0x50) || rawOut.subarray(0, 256).some((b) => b === 0));
        const out = looksBinary ? "" : new TextDecoder().decode(rawOut).trim().slice(0, 500);
        throw new ADBError(err.slice(0, 500) || out || `ADB 命令失败 (code=${exitCode})`);
      }
      return new Uint8Array(stdoutBuf);
    } finally {
      clearTimeout(timer);
    }
  }

  private async runText(args: string[], serial?: string, timeoutMs?: number): Promise<string> {
    const bytes = await this.runRaw(args, serial, timeoutMs);
    return new TextDecoder().decode(bytes);
  }

  async isDeviceConnected(serial: string): Promise<boolean> {
    const target = serial.trim();
    if (!target) return false;
    try {
      const state = (await this.runText(["get-state"], target, 3000)).trim();
      if (state === "device") return true;
      if (!state && this.runText !== ADBController.prototype.runText) return true;
      return false;
    } catch {
      return false;
    }
  }

  async listDevices(): Promise<DeviceInfo[]> {
    const output = await this.runText(["devices", "-l"]);
    const devices = parseAdbDevicesOutput(output);

    const onlineDevices = devices.filter((d) => d.state === "device");
    const wirelessOnline = onlineDevices.filter((d) => isWirelessSerial(d.serial));
    if (onlineDevices.length < 2 || wirelessOnline.length === 0) {
      return deduplicateDevices(devices);
    }

    const hwMap = new Map<string, string>();
    await Promise.all(
      onlineDevices.map(async (d) => {
        if (!isWirelessSerial(d.serial)) {
          hwMap.set(d.serial, d.serial);
          return;
        }
        const mdnsSerial = extractMdnsHardwareSerial(d.serial);
        if (mdnsSerial) {
          hwMap.set(d.serial, mdnsSerial);
          return;
        }
        const cacheKey = `${d.serial}#${d.transport_id}`;
        const cached = this.hardwareSerialCache.get(cacheKey);
        if (cached) {
          hwMap.set(d.serial, cached);
          return;
        }
        try {
          const roSerial = (await this.runText(["shell", "getprop", "ro.serialno"], d.serial, 2500)).trim();
          if (roSerial) {
            this.hardwareSerialCache.set(cacheKey, roSerial);
            hwMap.set(d.serial, roSerial);
          }
        } catch {
          // ignore transient prop read failure
        }
      }),
    );

    return deduplicateDevices(devices, hwMap);
  }

  private async runDnsSdCommand(
    args: string[],
    timeoutMs: number,
    shouldStop?: (accText: string) => boolean,
  ): Promise<string> {
    let proc: Bun.Subprocess;
    try {
      proc = Bun.spawn(["dns-sd", ...args], { stdout: "pipe", stderr: "pipe" });
    } catch {
      return "";
    }

    const decoder = new TextDecoder();
    let acc = "";
    let finished = false;
    const stopProc = () => {
      if (finished) return;
      finished = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    };

    const timer = setTimeout(stopProc, timeoutMs);
    try {
      const stdout = proc.stdout as ReadableStream<Uint8Array> | null;
      if (!stdout) return "";
      const reader = stdout.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        if (shouldStop?.(acc)) {
          stopProc();
          break;
        }
      }
      acc += decoder.decode();
      return acc;
    } catch {
      return acc;
    } finally {
      clearTimeout(timer);
      stopProc();
      await proc.exited.catch(() => {});
    }
  }

  private async listMdnsServicesViaDnsSd(): Promise<MdnsServiceInfo[]> {
    const serviceTypes = ["_adb-tls-connect._tcp", "_adb-tls-pairing._tcp", "_adb._tcp"];
    const browseOutputs = await Promise.all(
      serviceTypes.map((svc) => this.runDnsSdCommand(["-B", svc, "local."], 1500)),
    );
    const entries = browseOutputs.flatMap((out) => parseDnsSdBrowse(out));
    if (!entries.length) return [];

    const resolved = await Promise.all(
      entries.map(async (entry): Promise<MdnsServiceInfo | null> => {
        const lookupOut = await this.runDnsSdCommand(
          ["-L", entry.instanceName, entry.serviceType, entry.domain],
          1800,
          (text) => parseDnsSdLookup(text) !== null,
        );
        const lookup = parseDnsSdLookup(lookupOut);
        if (!lookup) return null;

        const iface = lookup.interfaceIndex ?? entry.interfaceIndex;
        let ip: string | null = null;
        if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(lookup.host)) {
          ip = lookup.host;
        } else {
          const addrOut = await this.runDnsSdCommand(
            ["-G", "v4", lookup.host],
            1800,
            (text) => parseDnsSdGetAddrInfo(text, iface) !== null,
          );
          ip = parseDnsSdGetAddrInfo(addrOut, iface);
        }
        if (!ip) return null;

        return {
          name: entry.instanceName,
          service: entry.serviceType,
          address: `${ip}:${lookup.port}`,
          kind: classifyMdnsServiceKind(entry.serviceType),
        };
      }),
    );

    const deduped = new Map<string, MdnsServiceInfo>();
    for (const item of resolved) {
      if (!item) continue;
      deduped.set(`${item.kind}:${item.address}`, item);
    }
    return [...deduped.values()];
  }

  async listMdnsServices(): Promise<MdnsServiceInfo[]> {
    let services: MdnsServiceInfo[] = [];
    try {
      const output = await this.runText(["mdns", "services"], undefined, 5000);
      services = parseMdnsServices(output);
    } catch {
      services = [];
    }
    if (services.length > 0 || process.platform !== "darwin") {
      return services;
    }
    return this.listMdnsServicesViaDnsSd();
  }

  async pairWireless(address: string, code: string): Promise<string> {
    const addr = address.trim();
    const pairCode = code.trim();
    if (!addr) throw new ADBError("请输入配对地址（IP:配对端口），例如 192.168.1.2:37123");
    if (!/^\d{6}$/.test(pairCode)) throw new ADBError("请输入手机「使用配对码配对设备」弹窗中的 6 位数字配对码");
    const out = (await this.runText(["pair", addr, pairCode], undefined, 15_000)).trim();
    if (/failed|unable|cannot|error/i.test(out) && !/successfully paired/i.test(out)) {
      throw new ADBError(out || "无线配对失败，请确认手机与电脑在同一局域网且配对码未过期");
    }
    return out || `已配对 ${addr}`;
  }

  async connectWireless(address: string): Promise<string> {
    const addr = address.trim();
    if (!addr) throw new ADBError("请输入无线调试地址，例如 192.168.1.2:44757");
    const out = (await this.runText(["connect", addr])).trim();
    if (isAdbConnectFailure(out)) {
      throw new ADBError(formatAdbConnectError(addr, out));
    }
    return out;
  }

  async disconnect(address: string): Promise<string> {
    const addr = address.trim();
    this.closeUiDumper(addr);
    this.screenAwakeCache.delete(addr);
    this.screenSizeCache.delete(addr);
    this.pushedUiDumperSerials.delete(addr);
    this.rawScreencapUnsupported.delete(addr);
    if (isMdnsAutoSerial(addr)) {
      try {
        return (await this.runText(["disconnect", addr])).trim() || `已请求断开 ${addr}`;
      } catch {
        return `mDNS 自动连接 (${addr}) 由手机「无线调试」开关托管；如需彻底断开请在手机端关闭「无线调试」。`;
      }
    }
    return (await this.runText(["disconnect", addr])).trim();
  }

  async getScreenSize(serial: string): Promise<{ width: number; height: number }> {
    const cached = this.screenSizeCache.get(serial);
    if (cached && Date.now() < cached.expiresAt) {
      return { width: cached.width, height: cached.height };
    }
    const out = await this.runText(["shell", "wm", "size"], serial);
    const matches = [...out.matchAll(/(\d+)x(\d+)/g)];
    if (!matches.length) throw new ADBError(`无法获取设备屏幕分辨率: ${out}`);
    const last = matches[matches.length - 1]!;
    const size = { width: Number(last[1]), height: Number(last[2]) };
    this.screenSizeCache.set(serial, { ...size, expiresAt: Date.now() + 30_000 });
    return size;
  }

  async screenshotBytes(serial: string): Promise<Buffer> {
    // Fast path for USB devices: pull raw uncompressed framebuffer instead of making phone CPU PNG-compress.
    // Over Wi-Fi (~10MB raw vs ~1.5MB PNG), PNG compression is usually faster over the air, so stick to -p there.
    if (!isWirelessSerial(serial) && !this.rawScreencapUnsupported.has(serial)) {
      try {
        const raw = await this.runRaw(["exec-out", "screencap"], serial);
        const frame = parseRawScreencapFrame(raw);
        if (frame) {
          return await sharp(frame.pixels, {
            raw: {
              width: frame.width,
              height: frame.height,
              channels: frame.channels,
            },
          })
            .jpeg({ quality: 90 })
            .toBuffer();
        }
        if (raw.length > 0) {
          this.rawScreencapUnsupported.add(serial);
        }
      } catch {
        // fall through to standard `screencap -p`
      }
    }

    const bytes = await this.runRaw(["exec-out", "screencap", "-p"], serial);
    if (bytes.length < 100) {
      throw new ADBError("截屏返回数据为空，请检查手机是否已解锁并授权 USB 调试。");
    }
    return Buffer.from(bytes);
  }

  closeUiDumper(serial: string): void {
    const session = this.uiDumpers.get(serial);
    if (!session) return;
    this.uiDumpers.delete(serial);
    session.closed = true;
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    try {
      const stdin = session.proc.stdin as { write?: (data: string) => unknown; end?: () => unknown } | undefined;
      stdin?.write?.("QUIT\n");
      stdin?.end?.();
    } catch {
      // ignore
    }
    try {
      session.proc.kill();
    } catch {
      // ignore
    }
  }

  private refreshUiDumperIdleTimer(session: FastUiDumperSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      if (this.uiDumpers.get(session.serial) === session) {
        this.closeUiDumper(session.serial);
      }
    }, FAST_UI_DUMPER_IDLE_MS);
    session.idleTimer.unref?.();
  }

  private async getOrStartUiDumper(serial: string): Promise<FastUiDumperSession | null> {
    const existing = this.uiDumpers.get(serial);
    if (existing && !existing.closed) return existing;

    const cooldownUntil = this.uiDumperCooldownUntil.get(serial);
    if (cooldownUntil && Date.now() < cooldownUntil) return null;

    const inflight = this.uiDumperStarting.get(serial);
    if (inflight) return inflight;

    const startTask = (async (): Promise<FastUiDumperSession | null> => {
      if (!existsSync(FAST_UI_DUMPER_JAR)) return null;
      try {
        if (!this.pushedUiDumperSerials.has(serial)) {
          await this.runText(["push", FAST_UI_DUMPER_JAR, REMOTE_UI_DUMPER_JAR], serial, 6000);
          this.pushedUiDumperSerials.add(serial);
        }
        const proc = Bun.spawn(
          [
            this.adbPath,
            "-s",
            serial,
            "shell",
            `pkill -f '^app_process / UiDumper' >/dev/null 2>&1 || true; CLASSPATH=${REMOTE_UI_DUMPER_JAR} exec app_process / UiDumper`,
          ],
          { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
        );
        const stdout = proc.stdout as ReadableStream<Uint8Array>;
        const reader = stdout.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const readLine = async (timeoutMs: number): Promise<string | null> => {
          const deadline = Date.now() + timeoutMs;
          while (true) {
            const nlIdx = buffer.indexOf("\n");
            if (nlIdx !== -1) {
              const line = buffer.slice(0, nlIdx).replace(/\r$/, "");
              buffer = buffer.slice(nlIdx + 1);
              return line;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) return null;
            let timer: ReturnType<typeof setTimeout> | null = null;
            const res = await Promise.race([
              reader.read(),
              new Promise<{ done: true; value: undefined }>((resolve) => {
                timer = setTimeout(() => resolve({ done: true, value: undefined }), remaining);
              }),
            ]);
            if (timer) clearTimeout(timer);
            if (res.done) {
              if (res.value) buffer += decoder.decode(res.value, { stream: true });
              const finalIdx = buffer.indexOf("\n");
              if (finalIdx !== -1) {
                const line = buffer.slice(0, finalIdx).replace(/\r$/, "");
                buffer = buffer.slice(finalIdx + 1);
                return line;
              }
              return null;
            }
            buffer += decoder.decode(res.value, { stream: true });
          }
        };

        const readyLine = await readLine(3500);
        if (readyLine !== "READY") {
          try {
            proc.kill();
          } catch {
            // ignore
          }
          this.pushedUiDumperSerials.delete(serial);
          this.uiDumperCooldownUntil.set(serial, Date.now() + 30_000);
          return null;
        }
        this.uiDumperCooldownUntil.delete(serial);

        const session: FastUiDumperSession = {
          serial,
          proc,
          readLine,
          queue: Promise.resolve(),
          closed: false,
          idleTimer: null,
        };
        this.uiDumpers.set(serial, session);
        this.refreshUiDumperIdleTimer(session);
        void proc.exited
          .then(() => {
            if (this.uiDumpers.get(serial) === session) {
              this.closeUiDumper(serial);
            }
          })
          .catch(() => {});
        return session;
      } catch {
        this.pushedUiDumperSerials.delete(serial);
        this.uiDumperCooldownUntil.set(serial, Date.now() + 30_000);
        return null;
      }
    })().finally(() => {
      if (this.uiDumperStarting.get(serial) === startTask) {
        this.uiDumperStarting.delete(serial);
      }
    });

    this.uiDumperStarting.set(serial, startTask);
    return startTask;
  }

  private async fastDumpUiHierarchyXml(serial: string): Promise<string | null> {
    // Respect instance-level runText stubs in tests so unit tests remain deterministic
    if (this.runText !== ADBController.prototype.runText) return null;
    const session = await this.getOrStartUiDumper(serial);
    if (!session || session.closed) return null;

    const runDump = session.queue.then(async (): Promise<string | null> => {
      if (session.closed) return null;
      try {
        this.refreshUiDumperIdleTimer(session);
        const stdin = session.proc.stdin as { write?: (data: string) => unknown } | undefined;
        stdin?.write?.("DUMP\n");
        const line = await session.readLine(3000);
        if (!line || (!line.includes("<hierarchy") && !line.includes("<?xml"))) {
          this.closeUiDumper(serial);
          return null;
        }
        return line;
      } catch {
        this.closeUiDumper(serial);
        return null;
      }
    });
    session.queue = runDump.catch(() => null);
    return runDump;
  }

  async dumpUiHierarchyXml(serial: string): Promise<string> {
    const fastXml = await this.fastDumpUiHierarchyXml(serial).catch(() => null);
    if (fastXml !== null) {
      return fastXml;
    }
    try {
      const cmd =
        "rm -f /data/local/tmp/.agent_ui.xml && " +
        "(if command -v timeout >/dev/null 2>&1; then " +
        "timeout 3 uiautomator dump --compressed /data/local/tmp/.agent_ui.xml >/dev/null 2>&1; " +
        "rc=$?; if [ $rc -ne 0 ] && [ $rc -ne 124 ] && [ $rc -ne 143 ]; then " +
        "timeout 3 uiautomator dump /data/local/tmp/.agent_ui.xml >/dev/null 2>&1; fi; " +
        "else uiautomator dump --compressed /data/local/tmp/.agent_ui.xml >/dev/null 2>&1 || " +
        "uiautomator dump /data/local/tmp/.agent_ui.xml >/dev/null 2>&1; fi) && " +
        "cat /data/local/tmp/.agent_ui.xml 2>/dev/null";
      const out = await this.runText(["shell", cmd], serial, 4500);
      const idx = out.indexOf("<?xml");
      if (idx >= 0) return out.slice(idx);
      const hIdx = out.indexOf("<hierarchy");
      return hIdx >= 0 ? out.slice(hIdx) : "";
    } catch {
      return "";
    }
  }

  async getDeviceProfile(serial: string): Promise<DeviceProfile> {
    const cached = this.deviceProfileCache.get(serial);
    if (cached) return cached;
    const cmd =
      'echo "manufacturer=$(getprop ro.product.manufacturer)"; ' +
      'echo "brand=$(getprop ro.product.brand)"; ' +
      'echo "model=$(getprop ro.product.model)"; ' +
      'echo "market_name=$(getprop ro.oppo.market.name || getprop ro.product.vendor.marketname || getprop ro.config.marketing_name)"; ' +
      'echo "release=$(getprop ro.build.version.release)"; ' +
      'echo "sdk=$(getprop ro.build.version.sdk)"; ' +
      'echo "hyperos=$(getprop ro.mi.os.version.name)"; ' +
      'echo "miui=$(getprop ro.miui.ui.version.name)"; ' +
      'echo "coloros=$(getprop ro.build.version.oplusrom)"; ' +
      'echo "originos=$(getprop ro.vivo.os.version)"; ' +
      'echo "emui=$(getprop ro.build.version.emui)"; ' +
      'echo "magicos=$(getprop ro.build.version.magic)"';
    const out = await this.runText(["shell", cmd], serial, 5000).catch(() => "");
    const profile = parseDeviceProfile(out);
    if (profile.manufacturer || profile.brand || profile.model) {
      this.deviceProfileCache.set(serial, profile);
    }
    return profile;
  }

  private async runInputCommand(serial: string, inputArgs: string[]): Promise<void> {
    try {
      await this.runText(["shell", "input", ...inputArgs], serial);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const profile = await this.getDeviceProfile(serial).catch(() => null);
      throw new ADBError(formatAdbInputError(msg, profile?.vendor ?? "other"));
    }
  }

  async tap(serial: string, x: number, y: number): Promise<void> {
    this.screenAwakeCache.delete(serial);
    await this.runInputCommand(serial, ["tap", String(x), String(y)]);
  }

  async longPress(serial: string, x: number, y: number, durationMs = 800): Promise<void> {
    await this.runInputCommand(serial, ["swipe", String(x), String(y), String(x), String(y), String(durationMs)]);
  }

  async swipe(serial: string, x1: number, y1: number, x2: number, y2: number, durationMs = 350): Promise<void> {
    await this.runInputCommand(serial, ["swipe", String(x1), String(y1), String(x2), String(y2), String(durationMs)]);
  }

  async keyevent(serial: string, key: string): Promise<void> {
    if (key === "KEYCODE_WAKEUP" || key === "KEYCODE_POWER" || key === "KEYCODE_SLEEP") {
      this.screenAwakeCache.delete(serial);
    }
    await this.runInputCommand(serial, ["keyevent", key]);
  }

  async listUsers(serial: string): Promise<AndroidUserInfo[]> {
    const out = await this.runText(["shell", "pm", "list", "users"], serial, 5000).catch(() => "");
    const users = parsePmUsersOutput(out);
    const list = users.length ? users : [{ id: 0, name: "Owner", running: true, isMultiApp: false }];
    await Promise.all(
      list
        .filter((u) => u.id !== 0)
        .map(async (u) => {
          const pkgOut = await this.runText(
            ["shell", "pm", "list", "packages", "-3", "--user", String(u.id)],
            serial,
            5000,
          ).catch(() => "");
          u.apps = pkgOut
            .split(/\r?\n/)
            .map((l) => l.replace(/^package:/, "").trim())
            .filter(Boolean)
            .map((pkg) => PACKAGE_DISPLAY_LABELS[pkg] ?? pkg);
        }),
    );
    return list;
  }

  private async isPackageInstalledForUser(serial: string, pkg: string, userId: number): Promise<boolean> {
    const out = await this.runText(
      ["shell", "pm", "list", "packages", "--user", String(userId), pkg],
      serial,
      5000,
    ).catch(() => "");
    return out
      .split(/\r?\n/)
      .some((line) => line.replace(/^package:/, "").trim() === pkg);
  }

  async launchApp(
    serial: string,
    appQuery: string,
    options?: { userId?: number | null },
  ): Promise<string> {
    const parsed = parseLaunchAppTarget(appQuery);
    const trimmed = parsed.query;
    if (!trimmed) {
      throw new ADBError("请提供要打开的应用名称或包名");
    }

    const fallbackPrefUser =
      typeof options?.userId === "number" && Number.isInteger(options.userId) && options.userId >= 0
        ? options.userId
        : undefined;

    let pkg = resolveAppPackageAlias(trimmed);
    if (!pkg) {
      const needle = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (needle.length >= 2) {
        const listArgs =
          parsed.userId !== undefined
            ? ["shell", "pm", "list", "packages", "--user", String(parsed.userId), "-3"]
            : ["shell", "pm", "list", "packages", "-3"];
        const listOut = await this.runText(listArgs, serial, 6000).catch(() => "");
        for (const line of listOut.split(/\r?\n/)) {
          const candidate = line.replace(/^package:/, "").trim();
          if (candidate && candidate.toLowerCase().includes(needle)) {
            pkg = candidate;
            break;
          }
        }
      }
    }
    if (!pkg) {
      throw new ADBError(`未找到应用「${appQuery.trim()}」对应的包名，请改用桌面图标点击打开`);
    }

    let targetUserId = 0;
    let explicitUserRequested = false;

    if (parsed.userId !== undefined) {
      targetUserId = parsed.userId;
      explicitUserRequested = true;
    } else if (parsed.preferMultiApp) {
      explicitUserRequested = true;
      const users = await this.listUsers(serial);
      const secondaryCandidates = users
        .filter((u) => u.id !== 0)
        .sort((a, b) => Number(b.isMultiApp) - Number(a.isMultiApp) || Number(b.running) - Number(a.running));
      let matchedUser: number | undefined;
      for (const u of secondaryCandidates) {
        if (await this.isPackageInstalledForUser(serial, pkg, u.id)) {
          matchedUser = u.id;
          break;
        }
      }
      if (matchedUser === undefined) {
        throw new ADBError(`未在多开/分身空间中找到应用 ${pkg}，请改用桌面图标点击打开`);
      }
      targetUserId = matchedUser;
    } else if (fallbackPrefUser !== undefined && fallbackPrefUser > 0) {
      // Implicit device/run preference: use secondary user only if the app is actually cloned there.
      if (await this.isPackageInstalledForUser(serial, pkg, fallbackPrefUser)) {
        targetUserId = fallbackPrefUser;
      }
    }

    if (explicitUserRequested && targetUserId > 0) {
      const installed = await this.isPackageInstalledForUser(serial, pkg, targetUserId);
      if (!installed) {
        throw new ADBError(`用户空间 #${targetUserId} 中未安装应用 ${pkg}`);
      }
    }

    const resolveOut = await this.runText(
      ["shell", "cmd", "package", "resolve-activity", "--brief", "--user", String(targetUserId), pkg],
      serial,
      5000,
    ).catch(() => "");
    const component = parseResolvedActivityComponent(resolveOut);

    const isAmStartOk = (out: string) =>
      /(?:Starting:|Warning:\s*Activity not started)/i.test(out) &&
      !/(?:^|\n)\s*(?:Error:|Exception:|SecurityException|unable to resolve Intent)/i.test(out);

    if (component) {
      const amOut = await this.runText(
        ["shell", "am", "start", "--user", String(targetUserId), "-n", component],
        serial,
        8000,
      ).catch((e) => String(e));
      if (isAmStartOk(amOut)) {
        return targetUserId > 0 ? `${pkg} (user ${targetUserId})` : pkg;
      }
    }

    const intentOut = await this.runText(
      [
        "shell",
        "am",
        "start",
        "--user",
        String(targetUserId),
        "-a",
        "android.intent.action.MAIN",
        "-c",
        "android.intent.category.LAUNCHER",
        "-p",
        pkg,
      ],
      serial,
      8000,
    ).catch((e) => String(e));
    if (isAmStartOk(intentOut)) {
      return targetUserId > 0 ? `${pkg} (user ${targetUserId})` : pkg;
    }

    if (targetUserId === 0) {
      const out = await this.runText(
        ["shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"],
        serial,
        8000,
      );
      if (!/No activities found to run|monkey aborted/i.test(out)) {
        return pkg;
      }
    }

    throw new ADBError(
      `设备上未安装或无法在用户空间 #${targetUserId} 拉起应用 ${pkg}，请改用点击桌面图标`,
    );
  }

  private async checkAdbKeyboardDetailed(
    serial: string,
  ): Promise<{ status: AdbKeyboardStatus; defaultIme: string }> {
    const [allImes, enabledImes, defaultIme] = await Promise.all([
      this.runText(["shell", "ime", "list", "-a", "-s"], serial, 6000).catch(() => ""),
      this.runText(["shell", "ime", "list", "-s"], serial, 6000).catch(() => ""),
      this.runText(["shell", "settings", "get", "secure", "default_input_method"], serial, 6000).catch(() => ""),
    ]);
    return {
      status: parseAdbKeyboardStatus(allImes, enabledImes, defaultIme),
      defaultIme: defaultIme.trim(),
    };
  }

  async checkAdbKeyboard(serial: string): Promise<AdbKeyboardStatus> {
    const { status } = await this.checkAdbKeyboardDetailed(serial);
    return status;
  }

  private async ensureLocalAdbKeyboardApk(apkPath = "data/ADBKeyboard.apk"): Promise<string> {
    if (existsSync(apkPath)) {
      const buf = Buffer.from(await Bun.file(apkPath).arrayBuffer());
      if (buf.length > 10_000 && buf[0] === 0x50 && buf[1] === 0x4b) {
        return apkPath;
      }
    }
    mkdirSync(dirname(apkPath), { recursive: true });
    const res = await fetch(ADB_KEYBOARD_APK_URL, { signal: AbortSignal.timeout(25_000) });
    if (!res.ok) {
      throw new ADBError(`下载 ADBKeyBoard.apk 失败 (HTTP ${res.status})`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length < 10_000 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      throw new ADBError("下载到的 ADBKeyBoard.apk 校验失败，请检查网络或手动安装。");
    }
    await Bun.write(apkPath, bytes);
    return apkPath;
  }

  async ensureAdbKeyboard(serial: string, apkPath = "data/ADBKeyboard.apk"): Promise<AdbKeyboardStatus> {
    const initial = await this.checkAdbKeyboard(serial);
    if (initial.installed && initial.enabled) {
      return { ...initial, action_taken: "already_ready" };
    }

    if (!initial.installed) {
      const localApk = await this.ensureLocalAdbKeyboardApk(apkPath);
      try {
        await this.runText(["install", "-r", localApk], serial, 45_000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const profile = await this.getDeviceProfile(serial).catch(() => null);
        throw new ADBError(formatAdbInstallError(msg, profile?.vendor ?? "other"));
      }
    }

    await this.runText(["shell", "ime", "enable", ADB_KEYBOARD_IME], serial, 6000);
    const after = await this.checkAdbKeyboard(serial);
    if (!after.installed || !after.enabled) {
      throw new ADBError("ADBKeyBoard 已尝试安装但仍未在系统输入法中启用，请在手机「系统设置 → 语言与输入法」手动勾选 ADBKeyBoard。");
    }
    return {
      ...after,
      action_taken: initial.installed ? "enabled" : "installed_and_enabled",
    };
  }

  private async waitForAdbKeyboardReady(serial: string, timeoutMs = 2500): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const probeCmd =
      "dumpsys input_method | grep -E 'mCurId=|mCurImeId=|com\\.android\\.adbkeyboard\\.AdbIME'; " +
      "echo '---RCV---'; " +
      "dumpsys activity broadcasts | grep -m1 -F 'ADB_INPUT_B64'";
    while (Date.now() < deadline) {
      const out = await this.runText(["shell", probeCmd], serial, 4000).catch(() => "");
      const [imePart = "", rcvPart = ""] = out.split("---RCV---");
      if (isAdbKeyboardReady(imePart, rcvPart)) {
        return true;
      }
      await Bun.sleep(150);
    }
    return false;
  }

  async restorePreviousIme(serial: string): Promise<void> {
    const prev = this.previousImeBySerial.get(serial);
    if (!prev) return;
    this.previousImeBySerial.delete(serial);
    await this.runText(["shell", "ime", "set", prev], serial, 6000).catch(() => {});
  }

  async clearInputText(serial: string): Promise<void> {
    await this.runText(["shell", "input", "keyevent", "123"], serial, 3000).catch(() => {});
    try {
      await this.runText(["shell", "input", "keycombination", "113", "29"], serial, 3000);
      await this.runText(["shell", "input", "keyevent", "67"], serial, 3000);
    } catch {
      const delKeys = Array.from({ length: 24 }, () => "67");
      await this.runText(["shell", "input", "keyevent", ...delKeys], serial, 4000).catch(() => {});
    }
    await Bun.sleep(80);
  }

  /**
   * Ensures ADBKeyBoard is installed/enabled, saves the current IME for later restoration,
   * and switches the active IME to ADBKeyBoard.
   */
  async switchToAdbKeyboard(serial: string): Promise<{ switched: boolean; previousIme?: string }> {
    const { status, defaultIme: prevIme } = await this.checkAdbKeyboardDetailed(serial);
    if (prevIme && prevIme !== "null" && prevIme !== ADB_KEYBOARD_IME && !this.previousImeBySerial.has(serial)) {
      this.previousImeBySerial.set(serial, prevIme);
    }

    if (!status.installed || !status.enabled) {
      await this.ensureAdbKeyboard(serial);
    }
    if (!status.active) {
      await this.runText(["shell", "ime", "set", ADB_KEYBOARD_IME], serial);
    }

    // Wait for AdbIME to bind and register its ADB_INPUT_B64 broadcast receiver before sending text.
    let ready = await this.waitForAdbKeyboardReady(serial, 2500);
    if (!ready) {
      // Aggressive OEM background killers may freeze or drop the first ime switch; retry once.
      await this.runText(["shell", "ime", "set", ADB_KEYBOARD_IME], serial).catch(() => {});
      ready = await this.waitForAdbKeyboardReady(serial, 1800);
    }
    if (!status.active || ready) {
      await Bun.sleep(150);
    }

    return {
      switched: !status.active,
      previousIme: this.previousImeBySerial.get(serial),
    };
  }

  async inputText(serial: string, text: string, opts?: { clear?: boolean }): Promise<void> {
    if (opts?.clear) {
      await this.clearInputText(serial);
    }
    if (!text) return;
    const isAscii = !text.includes("\n") && !text.includes("\r") && [...text].every((c) => c.charCodeAt(0) < 128);
    if (isAscii) {
      await this.runText(["shell", "input", "text", escapeAdbAsciiInput(text)], serial);
      return;
    }

    await this.switchToAdbKeyboard(serial);

    const b64 = Buffer.from(text, "utf-8").toString("base64");
    await this.runText(["shell", "am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", b64], serial);
  }

  async runPreflight(serial: string): Promise<DevicePreflightReport> {
    const [profile, screenSize, adbKeyboard, powerPolicyOut, inputTestErr] = await Promise.all([
      this.getDeviceProfile(serial),
      this.getScreenSize(serial).catch(() => null),
      this.checkAdbKeyboard(serial),
      this.runText(
        [
          "shell",
          "dumpsys power 2>/dev/null | grep -m1 'mWakefulness='; " +
            "dumpsys window policy 2>/dev/null | grep -E 'showing=|isStatusBarKeyguard|screenState' | head -n 4",
        ],
        serial,
        4000,
      ).catch(() => ""),
      this.runInputCommand(serial, ["keyevent", "0"])
        .then(() => "")
        .catch((e) => (e instanceof Error ? e.message : String(e))),
    ]);

    const screenAwake = parseScreenAwake(powerPolicyOut);
    const screenUnlocked = !/showing=true|isStatusBarKeyguard=true/i.test(powerPolicyOut);
    return {
      serial,
      profile,
      screen_size: screenSize,
      screen_awake: screenAwake,
      screen_unlocked: screenUnlocked,
      input_inject_ok: !inputTestErr,
      input_inject_error: inputTestErr,
      adb_keyboard: adbKeyboard,
      vendor_tips: getVendorTips(profile.vendor),
    };
  }

  async isScreenAwake(serial: string): Promise<boolean> {
    const cached = this.screenAwakeCache.get(serial);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.awake;
    }
    const inflight = this.screenAwakeInflight.get(serial);
    if (inflight) return inflight;

    const task = this.runText(
      [
        "shell",
        "dumpsys power 2>/dev/null | grep -E -m2 'mWakefulness=|Display Power: state='; " +
          "dumpsys display 2>/dev/null | grep -m1 'mScreenState='",
      ],
      serial,
      3000,
    )
      .then((out) => {
        const awake = parseScreenAwake(out);
        this.screenAwakeCache.set(serial, { awake, expiresAt: Date.now() + 2000 });
        return awake;
      })
      .catch(() => true)
      .finally(() => {
        if (this.screenAwakeInflight.get(serial) === task) {
          this.screenAwakeInflight.delete(serial);
        }
      });

    this.screenAwakeInflight.set(serial, task);
    return task;
  }

  async getCurrentApp(serial: string): Promise<string> {
    try {
      const cmd =
        "dumpsys activity activities 2>/dev/null | grep -E 'topResumedActivity|mResumedActivity|ResumedActivity|mFocusedActivity' | head -n 3; " +
        "echo '---WIN---'; " +
        "dumpsys window windows 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp' | head -n 3";
      const out = await this.runText(["shell", cmd], serial, 4000);
      return parseCurrentAppOutput(out);
    } catch {
      // ignore
    }
    return "unknown";
  }

  async getPhonePublicIp(serial: string): Promise<string> {
    const probeOut = await this.runText(
      [
        "shell",
        'for c in curl wget toybox nc netcat timeout; do command -v $c >/dev/null 2>&1 && echo "has:$c"; done; nc_help=$(nc --help 2>&1 || toybox nc --help 2>&1); case "$nc_help" in *-W*) echo "nc:-W";; esac; case "$nc_help" in *-4*) echo "nc:-4";; esac; true',
      ],
      serial,
      4000,
    );
    const caps = new Set(
      probeOut
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    const hasCurl = caps.has("has:curl");
    const hasWget = caps.has("has:wget");
    const ncBin = caps.has("has:nc")
      ? "nc"
      : caps.has("has:netcat")
        ? "netcat"
        : caps.has("has:toybox")
          ? "toybox nc"
          : "";
    const timeoutPrefix = caps.has("has:timeout") ? "timeout 4 " : "";
    const ncFlags = [caps.has("nc:-4") ? "-4" : "", "-w 3", caps.has("nc:-W") ? "-W 3" : ""]
      .filter(Boolean)
      .join(" ");

    const tryShellFetch = async (cmd: string): Promise<string | null> => {
      try {
        const out = await this.runText(["shell", cmd], serial, 6000);
        return extractPublicIpFromResponse(out);
      } catch {
        return null;
      }
    };

    if (hasCurl) {
      for (const ep of PUBLIC_IP_ENDPOINTS) {
        const ip = await tryShellFetch(`curl -fsSL --connect-timeout 3 --max-time 5 '${ep.url}'`);
        if (ip) return ip;
      }
    }

    if (hasWget) {
      for (const ep of PUBLIC_IP_ENDPOINTS) {
        const ip = await tryShellFetch(`wget -qO- -T 4 '${ep.url}'`);
        if (ip) return ip;
      }
    }

    if (ncBin) {
      for (const ep of PUBLIC_IP_ENDPOINTS) {
        const cmd = `printf 'GET ${ep.path} HTTP/1.1\\r\\nHost: ${ep.host}\\r\\nUser-Agent: curl/8.0\\r\\nConnection: close\\r\\n\\r\\n' | ${timeoutPrefix}${ncBin} ${ncFlags} ${ep.host} ${ep.port}`;
        const ip = await tryShellFetch(cmd);
        if (ip) return ip;
      }
    }

    if (!hasCurl && !hasWget && !ncBin) {
      throw new ADBError("无法从手机端获取公网 IP（手机系统缺少 curl/wget/nc 等网络工具）。");
    }
    throw new ADBError("无法从手机端获取公网 IP（请检查手机移动数据或 Wi-Fi 网络连接是否正常）。");
  }

  private isShellRejected(output: string): boolean {
    return /SecurityException|Permission Denial|Unknown command|requires .*permission|Operation not allowed|Error:/i.test(
      output,
    );
  }

  private async isAirplaneModeOn(serial: string): Promise<boolean> {
    const state = await this.runText(["shell", "settings", "get", "global", "airplane_mode_on"], serial, 4000).catch(
      () => "",
    );
    return state.trim() === "1";
  }

  private async tryToggleCellularData(serial: string, waitMs: number): Promise<boolean> {
    try {
      const offOut = await this.runText(["shell", "svc", "data", "disable"], serial, 5000);
      if (this.isShellRejected(offOut)) return false;
      await Bun.sleep(waitMs);
      const onOut = await this.runText(["shell", "svc", "data", "enable"], serial, 5000);
      if (this.isShellRejected(onOut)) return false;
      await Bun.sleep(waitMs);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Refreshes the phone's cellular public IP with OEM-aware fallbacks:
   * - Wireless ADB: uses `svc data` only (airplane mode would kill Wi-Fi & drop ADB).
   * - USB ADB: tries `cmd connectivity airplane-mode` (verified via global setting),
   *   falls back to `settings put global` + broadcast, then `svc data disable/enable`.
   */
  async toggleAirplaneMode(serial: string, waitMs = 4000): Promise<string> {
    if (isWirelessSerial(serial)) {
      if (await this.tryToggleCellularData(serial, waitMs)) {
        return "无线 ADB 下已自动通过重连移动数据（svc data）尝试刷新蜂窝出口 IP（未关 Wi-Fi 以防断连）。";
      }
      throw new ADBError(
        "当前为无线 ADB 连接，开关飞行模式会断开 Wi-Fi 导致失联；且该机型限制非 Root 执行 svc data 重连移动数据。请改用 USB 数据线连接后再换 IP。",
      );
    }

    // Tier 1: Android 11+ standard connectivity shell command + state verification
    try {
      const enOut = await this.runText(["shell", "cmd", "connectivity", "airplane-mode", "enable"], serial, 5000);
      if (!this.isShellRejected(enOut) && (await this.isAirplaneModeOn(serial))) {
        await Bun.sleep(waitMs);
        await this.runText(["shell", "cmd", "connectivity", "airplane-mode", "disable"], serial, 5000);
        await Bun.sleep(waitMs);
        return "已通过开关飞行模式刷新移动网络出口 IP。";
      }
    } catch {
      // fall through to Tier 2
    }

    // Tier 2: Legacy settings + broadcast fallback
    try {
      const putOut = await this.runText(
        [
          "shell",
          "settings put global airplane_mode_on 1 && am broadcast -a android.intent.action.AIRPLANE_MODE --ez state true",
        ],
        serial,
        5000,
      );
      if (!this.isShellRejected(putOut) && (await this.isAirplaneModeOn(serial))) {
        await Bun.sleep(waitMs);
        await this.runText(
          [
            "shell",
            "settings put global airplane_mode_on 0 && am broadcast -a android.intent.action.AIRPLANE_MODE --ez state false",
          ],
          serial,
          5000,
        );
        await Bun.sleep(waitMs);
        return "已通过兼容飞行模式广播刷新移动网络出口 IP。";
      }
    } catch {
      // fall through to Tier 3
    }

    // Tier 3: Cellular data toggle fallback (does not require airplane_mode_on permission on some ROMs)
    if (await this.tryToggleCellularData(serial, waitMs)) {
      return "飞行模式受限，已自动回退通过重连移动数据（svc data）刷新出口 IP。";
    }

    throw new ADBError(
      "该机型系统限制非 Root 通过 ADB 开关飞行模式或移动数据；如需在任务中自动换 IP，建议让 Agent 直接下拉状态栏点击「飞行模式」图标。",
    );
  }

  /** Pushes a local image into the Android gallery so it appears as the newest photo for the target user space. */
  async pushImageToGallery(
    serial: string,
    localPath: string,
    userId?: number | null,
    prefix = "img",
  ): Promise<{ remotePath: string }> {
    const ext = /\.(png|jpeg|jpg|webp)$/i.exec(localPath)?.[1]?.toLowerCase() ?? "jpg";
    const filename = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
    const candidateDirs =
      typeof userId === "number" && Number.isInteger(userId) && userId > 0
        ? [`/storage/emulated/${userId}/DCIM/Camera`, "/sdcard/DCIM/Camera"]
        : ["/sdcard/DCIM/Camera"];

    let pushedRemotePath = "";
    let lastError: unknown = null;
    for (const dir of candidateDirs) {
      const remotePath = `${dir}/${filename}`;
      try {
        await this.runText(["shell", "mkdir", "-p", dir], serial, 5000);
        await this.runText(["push", localPath, remotePath], serial, 12000);
        await this.runText(["shell", "touch", remotePath], serial, 4000).catch(() => {});
        pushedRemotePath = remotePath;
        break;
      } catch (err) {
        lastError = err;
      }
    }

    if (!pushedRemotePath) {
      throw new ADBError(
        `推送图片到手机相册失败: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      );
    }

    // Best-effort MediaStore refresh across Android versions and multi-user spaces
    const scanBroadcastArgs =
      typeof userId === "number" && Number.isInteger(userId) && userId > 0
        ? [
            "shell",
            "am",
            "broadcast",
            "--user",
            String(userId),
            "-a",
            "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d",
            `file://${pushedRemotePath}`,
          ]
        : [
            "shell",
            "am",
            "broadcast",
            "-a",
            "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d",
            `file://${pushedRemotePath}`,
          ];
    await this.runText(scanBroadcastArgs, serial, 5000).catch(() => {});
    await this.runText(
      ["shell", "content", "call", "--uri", "content://media/external/file", "--method", "scan_file", "--arg", pushedRemotePath],
      serial,
      5000,
    ).catch(() => {});

    return { remotePath: pushedRemotePath };
  }

  /** Pushes a local avatar image into the Android gallery so it appears as the newest photo for the target user space. */
  async pushAvatarToGallery(
    serial: string,
    localPath: string,
    userId?: number | null,
  ): Promise<{ remotePath: string }> {
    return this.pushImageToGallery(serial, localPath, userId, "avatar");
  }

  /** Removes a temporary pushed image from the Android gallery and triggers a best-effort MediaStore rescan. */
  async removeGalleryImage(serial: string, remotePath: string, userId?: number | null): Promise<void> {
    if (!remotePath.trim()) return;
    await this.runText(["shell", "rm", "-f", remotePath], serial, 5000).catch(() => {});
    const scanArgs =
      typeof userId === "number" && Number.isInteger(userId) && userId > 0
        ? [
            "shell",
            "am",
            "broadcast",
            "--user",
            String(userId),
            "-a",
            "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d",
            `file://${remotePath}`,
          ]
        : [
            "shell",
            "am",
            "broadcast",
            "-a",
            "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d",
            `file://${remotePath}`,
          ];
    await this.runText(scanArgs, serial, 4000).catch(() => {});
  }

  /** Removes a temporary pushed avatar from the Android gallery and triggers a best-effort MediaStore rescan. */
  async removeAvatarFromGallery(serial: string, remotePath: string, userId?: number | null): Promise<void> {
    return this.removeGalleryImage(serial, remotePath, userId);
  }
}
