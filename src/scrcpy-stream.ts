import { statSync } from "node:fs";
import net from "node:net";
import { type ADBController, isDeviceDisconnectedError, isWirelessSerial } from "./adb";
import type { CapturedFrame } from "./agent";
import { resolveAdbPath, resolveFfmpegPath, resolveScrcpyBinaries } from "./preflight";
import {
  ANDROID_KEYCODE_MAP,
  encodeInjectKeycode,
  encodeInjectTouchEvent,
  extractH264SpsDimensions,
  SCRCPY_CODEC_H264,
  SCRCPY_CODEC_H265,
  SC_KEY_ACTION_DOWN,
  SC_KEY_ACTION_UP,
  SC_TOUCH_ACTION_DOWN,
  SC_TOUCH_ACTION_MOVE,
  SC_TOUCH_ACTION_UP,
  type ScrcpyCodecMeta,
  type ScrcpyVideoPacket,
  ScrcpyVideoParser,
} from "./scrcpy-protocol";

export interface ScrcpyEnvInfo {
  available: boolean;
  scrcpyPath: string;
  scrcpyVersion: string;
  ffmpegPath: string;
  serverPath: string;
  reason?: string;
}

export interface StreamOptions {
  maxSize?: number;
  maxFps?: number;
  bitRate?: number;
  reuseExisting?: boolean;
}

export interface VideoPacketEvent {
  packet: ScrcpyVideoPacket;
  width: number;
  height: number;
  isHevc: boolean;
  isReplay?: boolean;
}

export interface TouchInjectEvent {
  serial: string;
  action: "down" | "move" | "up";
  nx: number;
  ny: number;
  w: number;
  h: number;
  atMs: number;
}

export interface StreamStatsSnapshot {
  tunnel_mode: "reverse" | "forward";
  mode: "framed" | "raw";
  control_ready: boolean;
  width: number;
  height: number;
  sock_fps: number;
  sock_kbps: number;
  sock_avg_gap_ms: number;
  sock_max_gap_ms: number;
  sock_packets: number;
  total_sock_bytes: number;
  last_sock_gap_ms: number;
  last_out_gap_ms: number;
  ffmpeg_active: boolean;
}

export const DEFAULT_STREAM_MAX_SIZE = 900;
export const DEFAULT_STREAM_MAX_FPS = 30;
const MAX_GOP_PACKETS = 90;
const FFMPEG_WARM_WINDOW_MS = 8_000;

export function normalizeStreamOptions(opts?: StreamOptions): { maxSize: number; maxFps: number; bitRate?: number } {
  const rawSize = Number(opts?.maxSize);
  const rawFps = Number(opts?.maxFps);
  const rawBitRate = Number(opts?.bitRate);
  const maxSize = Number.isFinite(rawSize)
    ? Math.min(1920, Math.max(360, Math.round(rawSize)))
    : DEFAULT_STREAM_MAX_SIZE;
  const maxFps = Number.isFinite(rawFps)
    ? Math.min(60, Math.max(5, Math.round(rawFps)))
    : DEFAULT_STREAM_MAX_FPS;
  const bitRate =
    Number.isFinite(rawBitRate) && rawBitRate > 0
      ? Math.min(12_000_000, Math.max(500_000, Math.round(rawBitRate)))
      : undefined;
  return bitRate !== undefined ? { maxSize, maxFps, bitRate } : { maxSize, maxFps };
}

export function extractJpegFrames(buffer: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const soi = buffer.indexOf(Buffer.from([0xff, 0xd8]), offset);
    if (soi === -1) {
      return { frames, rest: Buffer.alloc(0) };
    }
    const eoi = buffer.indexOf(Buffer.from([0xff, 0xd9]), soi + 2);
    if (eoi === -1) {
      const tail = buffer.subarray(soi);
      return {
        frames,
        rest: tail.length > 8 * 1024 * 1024 ? Buffer.alloc(0) : Buffer.from(tail),
      };
    }
    frames.push(Buffer.from(buffer.subarray(soi, eoi + 2)));
    offset = eoi + 2;
  }

  return { frames, rest: Buffer.alloc(0) };
}

function forceKillProc(proc: Bun.Subprocess): void {
  try {
    if (process.platform === "win32") {
      proc.kill();
    } else {
      proc.kill("SIGKILL");
    }
  } catch {
    // ignore
  }
}

async function getFreeTcpPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

interface StreamSession {
  serial: string;
  maxSize: number;
  maxFps: number;
  bitRate?: number;
  rawFallback: boolean;
  controlEnabled: boolean;
  tunnelMode: "reverse" | "forward";
  tunnelArg: string;
  reverseServer: net.Server | null;
  serverProc: Bun.Subprocess;
  ffmpegProc: Bun.Subprocess | null;
  ffmpegStarting: Promise<Bun.Subprocess | null> | null;
  ffmpegSeeded: boolean;
  ffmpegWarmUntil: number;
  socket: net.Socket | null;
  controlSocket: net.Socket | null;
  parser: ScrcpyVideoParser | null;
  codecId: number;
  width: number;
  height: number;
  configPacket: ScrcpyVideoPacket | null;
  gopPackets: ScrcpyVideoPacket[];
  gopComplete: boolean;
  latestFrame: Buffer | null;
  latestFrameAt: number;
  frameSeq: number;
  sockPackets: number;
  totalSockBytes: number;
  winStartAt: number;
  winPackets: number;
  winBytes: number;
  winGapSumMs: number;
  winGapCount: number;
  winMaxGapMs: number;
  sockFps: number;
  sockKbps: number;
  sockAvgGapMs: number;
  sockMaxGapMs: number;
  lastSockAt: number;
  lastMediaSockAt: number;
  lastSockGapMs: number;
  lastOutGapMs: number;
  lastControlAt: number;
  listeners: Set<(frame: Buffer) => void>;
  videoListeners: Set<(ev: VideoPacketEvent) => void>;
  controlListeners: Set<(ready: boolean) => void>;
  closeListeners: Set<() => void>;
  abortStart: (() => void) | null;
  lastUsedAt: number;
  lastError: string;
  closed: boolean;
}

export class ScrcpyStreamManager {
  private readonly sessions = new Map<string, StreamSession>();
  private readonly pendingSessions = new Map<string, StreamSession>();
  private readonly starting = new Map<string, Promise<StreamSession | null>>();
  private readonly abortedStarts = new Set<string>();
  private readonly pushedServerKeys = new Set<string>();
  private readonly controlBlacklist = new Set<string>();
  private readonly controlBlacklistUntil = new Map<string, number>();
  private readonly codecOptsBlacklist = new Set<string>();
  private readonly codecOptsBlacklistUntil = new Map<string, number>();
  private readonly rawFallbackSerials = new Set<string>();
  private readonly touchListeners = new Map<string, Set<(ev: TouchInjectEvent) => void>>();
  private cachedEnv: ScrcpyEnvInfo | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  private static readonly FALLBACK_BLACKLIST_TTL_MS = 120_000;

  clearDeviceFallbacks(serial: string): void {
    this.controlBlacklist.delete(serial);
    this.controlBlacklistUntil.delete(serial);
    this.codecOptsBlacklist.delete(serial);
    this.codecOptsBlacklistUntil.delete(serial);
    this.rawFallbackSerials.delete(serial);
  }

  private pruneExpiredFallbacks(serial: string): void {
    const now = Date.now();
    const ctrlUntil = this.controlBlacklistUntil.get(serial);
    if (ctrlUntil !== undefined && now >= ctrlUntil) {
      this.controlBlacklist.delete(serial);
      this.controlBlacklistUntil.delete(serial);
    }
    const codecUntil = this.codecOptsBlacklistUntil.get(serial);
    if (codecUntil !== undefined && now >= codecUntil) {
      this.codecOptsBlacklist.delete(serial);
      this.codecOptsBlacklistUntil.delete(serial);
    }
  }

  constructor(
    private readonly adb: ADBController,
    private readonly adbPath = resolveAdbPath(),
  ) {
    this.idleTimer = setInterval(() => {
      const now = Date.now();
      for (const [serial, session] of this.sessions.entries()) {
        if (!session?.listeners || !session?.videoListeners) continue;
        if (session.listeners.size > 0 || session.videoListeners.size > 0) {
          session.lastUsedAt = now;
          continue;
        }
        if (now - session.lastUsedAt > 90_000) {
          void this.stopStream(serial);
        }
      }
    }, 15_000);
    if (typeof (this.idleTimer as unknown as { unref?: () => void }).unref === "function") {
      (this.idleTimer as unknown as { unref: () => void }).unref();
    }
  }

  async dispose(): Promise<void> {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    await Promise.all([...this.sessions.keys()].map((serial) => this.stopStream(serial)));
  }

  async detectEnv(forceRefresh = false): Promise<ScrcpyEnvInfo> {
    if (this.cachedEnv && !forceRefresh) return this.cachedEnv;

    const { scrcpyPath, serverPath } = resolveScrcpyBinaries();
    const ffmpegPath = resolveFfmpegPath();

    let scrcpyVersion = "";
    if (scrcpyPath) {
      try {
        const proc = Bun.spawn([scrcpyPath, "--version"], { stdout: "pipe", stderr: "pipe" });
        const out = await new Response(proc.stdout as ReadableStream).text();
        await proc.exited;
        const m = /scrcpy\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i.exec(out);
        if (m?.[1]) scrcpyVersion = m[1];
      } catch {
        // ignore
      }
    }

    const available = Boolean(scrcpyPath && ffmpegPath && serverPath && scrcpyVersion);
    let reason = "";
    if (!scrcpyPath || !serverPath) reason = "未检测到 scrcpy 或 scrcpy-server";
    else if (!ffmpegPath) reason = "未检测到 ffmpeg";
    else if (!scrcpyVersion) reason = "无法解析 scrcpy 版本";

    this.cachedEnv = {
      available,
      scrcpyPath,
      scrcpyVersion,
      ffmpegPath,
      serverPath,
      reason: reason || undefined,
    };
    return this.cachedEnv;
  }

  private rollStatsWindow(s: StreamSession, now = Date.now(), minElapsedMs = 1000): void {
    const elapsed = now - s.winStartAt;
    if (elapsed >= minElapsedMs) {
      if (elapsed > 2200 && s.winPackets === 0) {
        s.sockFps = 0;
        s.sockKbps = 0;
        s.sockAvgGapMs = 0;
        s.sockMaxGapMs = 0;
      } else {
        const sec = elapsed / 1000;
        s.sockFps = Math.round((s.winPackets / sec) * 10) / 10;
        s.sockKbps = Math.round(s.winBytes / 1024 / sec);
        s.sockAvgGapMs = s.winGapCount > 0 ? Math.round(s.winGapSumMs / s.winGapCount) : 0;
        s.sockMaxGapMs = s.winMaxGapMs;
      }
      s.winStartAt = now;
      s.winPackets = 0;
      s.winBytes = 0;
      s.winGapSumMs = 0;
      s.winGapCount = 0;
      s.winMaxGapMs = 0;
    }
  }

  private recordSockPacketStats(s: StreamSession, payloadBytes: number, now: number): void {
    if (s.lastSockAt > 0) {
      const gap = now - s.lastSockAt;
      s.lastSockGapMs = gap;
      s.winGapSumMs += gap;
      s.winGapCount++;
      if (gap > s.winMaxGapMs) s.winMaxGapMs = gap;
    }
    s.lastSockAt = now;
    s.sockPackets++;
    s.totalSockBytes += payloadBytes;
    s.winPackets++;
    s.winBytes += payloadBytes;
    this.rollStatsWindow(s, now);
  }

  getStreamStats(serial: string): StreamStatsSnapshot | null {
    const s = this.sessions.get(serial);
    if (!s || s.closed) return null;
    this.rollStatsWindow(s, Date.now(), 900);
    return {
      tunnel_mode: s.tunnelMode,
      mode: s.rawFallback ? "raw" : "framed",
      control_ready: Boolean(s.controlSocket && !s.controlSocket.destroyed && s.width > 0 && s.height > 0),
      width: s.width,
      height: s.height,
      sock_fps: s.sockFps,
      sock_kbps: s.sockKbps,
      sock_avg_gap_ms: s.sockAvgGapMs,
      sock_max_gap_ms: s.sockMaxGapMs,
      sock_packets: s.sockPackets,
      total_sock_bytes: s.totalSockBytes,
      last_sock_gap_ms: s.lastSockGapMs,
      last_out_gap_ms: s.lastOutGapMs,
      ffmpeg_active: Boolean(s.ffmpegProc),
    };
  }

  async getStatus(): Promise<
    ScrcpyEnvInfo & {
      active_streams: Array<
        StreamStatsSnapshot & {
          serial: string;
          max_size: number;
          max_fps: number;
          has_frame: boolean;
          age_ms: number | null;
          frame_seq: number;
          last_error: string;
        }
      >;
    }
  > {
    const env = await this.detectEnv();
    const now = Date.now();
    const active_streams = [...this.sessions.values()].map((s) => {
      this.rollStatsWindow(s, now);
      return {
        serial: s.serial,
        max_size: s.maxSize,
        max_fps: s.maxFps,
        tunnel_mode: s.tunnelMode,
        mode: s.rawFallback ? ("raw" as const) : ("framed" as const),
        control_ready: Boolean(s.controlSocket && !s.controlSocket.destroyed && s.width > 0 && s.height > 0),
        width: s.width,
        height: s.height,
        has_frame: Boolean(s.latestFrame || s.configPacket),
        age_ms: s.lastSockAt > 0 ? now - s.lastSockAt : s.latestFrame ? now - s.latestFrameAt : null,
        frame_seq: s.frameSeq,
        sock_fps: s.sockFps,
        sock_kbps: s.sockKbps,
        sock_avg_gap_ms: s.sockAvgGapMs,
        sock_max_gap_ms: s.sockMaxGapMs,
        sock_packets: s.sockPackets,
        total_sock_bytes: s.totalSockBytes,
        last_sock_gap_ms: s.lastSockGapMs,
        last_out_gap_ms: s.lastOutGapMs,
        ffmpeg_active: Boolean(s.ffmpegProc),
        last_error: s.lastError,
      };
    });
    return { ...env, active_streams };
  }

  private async runAdbSubprocess(args: string[], timeoutMs: number): Promise<number> {
    let proc: Bun.Subprocess;
    try {
      proc = Bun.spawn([this.adbPath, ...args], { stdout: "ignore", stderr: "ignore" });
    } catch {
      return -1;
    }
    const timer = setTimeout(() => {
      forceKillProc(proc);
    }, timeoutMs);
    try {
      return await proc.exited;
    } catch {
      return -1;
    } finally {
      clearTimeout(timer);
    }
  }

  private async drainServerPipe(
    stream: ReadableStream<Uint8Array> | null | undefined,
    session: StreamSession,
  ): Promise<void> {
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      while (!session.closed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        const text = decoder.decode(value, { stream: true }).trim();
        if (text && !session.closed) {
          session.lastError = text.slice(-300);
        }
      }
    } catch {
      // ignore
    } finally {
      reader.releaseLock();
    }
  }

  private async cleanupSession(serial: string): Promise<void> {
    const session = this.sessions.get(serial) ?? this.pendingSessions.get(serial);
    if (!session) return;
    this.sessions.delete(serial);
    this.pendingSessions.delete(serial);
    session.closed = true;
    session.abortStart?.();
    session.abortStart = null;
    session.listeners.clear();
    session.videoListeners.clear();
    session.controlListeners.clear();
    for (const onClose of session.closeListeners) {
      try {
        onClose();
      } catch {
        // ignore
      }
    }
    session.closeListeners.clear();
    try {
      session.controlSocket?.destroy();
    } catch {
      // ignore
    }
    try {
      session.socket?.destroy();
    } catch {
      // ignore
    }
    try {
      session.reverseServer?.close();
    } catch {
      // ignore
    }
    this.stopFfmpeg(session);
    forceKillProc(session.serverProc);
    await this.runAdbSubprocess(["-s", serial, session.tunnelMode, "--remove", session.tunnelArg], 3000);
  }

  async stopStream(serial: string): Promise<void> {
    if (this.starting.has(serial)) {
      this.abortedStarts.add(serial);
    }
    await this.cleanupSession(serial);
  }

  private stopFfmpeg(session: StreamSession): void {
    const ffmpegProc = session.ffmpegProc;
    if (!ffmpegProc) return;
    session.ffmpegProc = null;
    session.ffmpegSeeded = false;
    try {
      const sink = ffmpegProc.stdin as Bun.FileSink | undefined;
      sink?.end();
    } catch {
      // ignore
    }
    forceKillProc(ffmpegProc);
  }

  private async ensureFfmpeg(session: StreamSession): Promise<Bun.Subprocess | null> {
    if (session.closed) return null;
    if (session.ffmpegProc) return session.ffmpegProc;
    if (session.ffmpegStarting) return session.ffmpegStarting;

    const startTask = (async () => {
      const env = await this.detectEnv();
      if (!env.available || session.closed) return null;
      if (session.ffmpegProc) return session.ffmpegProc;

      const codecName = session.codecId === SCRCPY_CODEC_H265 ? "hevc" : "h264";
      const ffmpegProc = Bun.spawn(
        [
          env.ffmpegPath,
          "-loglevel",
          "error",
          "-flags",
          "low_delay",
          "-fpsprobesize",
          "0",
          "-analyzeduration",
          "0",
          "-probesize",
          "4096",
          "-f",
          codecName,
          "-i",
          "pipe:0",
          "-threads",
          "2",
          "-strict",
          "unofficial",
          "-fps_mode",
          "passthrough",
          "-f",
          "image2pipe",
          "-vcodec",
          "mjpeg",
          "-q:v",
          "7",
          "-flush_packets",
          "1",
          "pipe:1",
        ],
        { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
      );

      session.ffmpegProc = ffmpegProc;
      session.ffmpegSeeded = false;
      void this.consumeFfmpegStderr(session, ffmpegProc);
      void this.consumeFfmpegStdout(session, ffmpegProc);

      // Seed SPS/PPS + latest GOP so FFmpeg decodes the current frame immediately.
      if (!session.rawFallback && session.configPacket) {
        this.writeFfmpegStdin(session, session.configPacket.payload);
        if (session.gopComplete) {
          for (const pkt of session.gopPackets) {
            this.writeFfmpegStdin(session, pkt.payload);
          }
        }
        session.ffmpegSeeded = true;
      }

      return ffmpegProc;
    })().finally(() => {
      if (session.ffmpegStarting === startTask) {
        session.ffmpegStarting = null;
      }
    });

    session.ffmpegStarting = startTask;
    return startTask;
  }

  private writeFfmpegStdin(session: StreamSession, bytes: Buffer): void {
    const proc = session.ffmpegProc;
    if (!proc || session.closed) return;
    try {
      const sink = proc.stdin as Bun.FileSink;
      sink.write(bytes);
      sink.flush();
    } catch {
      this.stopFfmpeg(session);
    }
  }

  private async ensureStream(serial: string, options?: StreamOptions): Promise<StreamSession | null> {
    const reuseExisting = Boolean(options?.reuseExisting);
    const hasExplicitOpts =
      !reuseExisting &&
      (options?.maxSize !== undefined || options?.maxFps !== undefined || options?.bitRate !== undefined);
    const normalized = normalizeStreamOptions(options);
    const matchesOpts = (s: StreamSession) =>
      s.maxSize === normalized.maxSize &&
      s.maxFps === normalized.maxFps &&
      s.bitRate === normalized.bitRate;

    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = this.sessions.get(serial);
      if (existing && !existing.closed) {
        if (hasExplicitOpts && !matchesOpts(existing)) {
          await this.stopStream(serial);
        } else {
          existing.lastUsedAt = Date.now();
          return existing;
        }
      }

      const inflight = this.starting.get(serial);
      if (inflight) {
        const started = await inflight;
        if (!started || started.closed) {
          // If an earlier start was aborted for a fresh restart, loop once to start cleanly.
          continue;
        }
        if (hasExplicitOpts && !matchesOpts(started)) {
          await this.stopStream(serial);
          continue;
        }
        started.lastUsedAt = Date.now();
        return started;
      }

      this.abortedStarts.delete(serial);
      let resolveTask!: (s: StreamSession | null) => void;
      const task = new Promise<StreamSession | null>((resolve) => {
        resolveTask = resolve;
      });
      this.starting.set(serial, task);
      void this.startStreamWithFallbacks(serial, normalized)
        .then(resolveTask)
        .catch(() => resolveTask(null))
        .finally(() => {
          if (this.starting.get(serial) === task) {
            this.starting.delete(serial);
            this.abortedStarts.delete(serial);
          }
        });
      return task;
    }

    return null;
  }

  private async isDeviceOnline(serial: string): Promise<boolean> {
    if (typeof this.adb.isDeviceConnected !== "function") return true;
    return this.adb.isDeviceConnected(serial);
  }

  private async startStreamWithFallbacks(
    serial: string,
    opts: { maxSize: number; maxFps: number; bitRate?: number },
  ): Promise<StreamSession | null> {
    this.pruneExpiredFallbacks(serial);
    const first = await this.startStreamInternal(serial, opts);
    if (first || this.abortedStarts.has(serial)) return first;
    if (!(await this.isDeviceOnline(serial))) return null;

    // Brief settle pause in case a previous scrcpy-server instance on Android is still tearing down
    await Bun.sleep(300);
    const retryClean = await this.startStreamInternal(serial, opts);
    if (retryClean || this.abortedStarts.has(serial)) return retryClean;

    // Fallback tier 1: disable video_codec_options if OEM MediaCodec rejected i-frame-interval
    if (!this.codecOptsBlacklist.has(serial)) {
      this.codecOptsBlacklist.add(serial);
      this.codecOptsBlacklistUntil.set(serial, Date.now() + ScrcpyStreamManager.FALLBACK_BLACKLIST_TTL_MS);
      const noCodecOpts = await this.startStreamInternal(serial, opts);
      if (noCodecOpts || this.abortedStarts.has(serial)) return noCodecOpts;
      this.codecOptsBlacklist.delete(serial);
      this.codecOptsBlacklistUntil.delete(serial);
    }

    // Fallback tier 2: disable scrcpy control socket if OEM ROM denies InputManager init
    if (!this.controlBlacklist.has(serial)) {
      this.controlBlacklist.add(serial);
      this.controlBlacklistUntil.set(serial, Date.now() + ScrcpyStreamManager.FALLBACK_BLACKLIST_TTL_MS);
      const noControl = await this.startStreamInternal(serial, opts);
      if (noControl || this.abortedStarts.has(serial)) return noControl;
      this.controlBlacklist.delete(serial);
      this.controlBlacklistUntil.delete(serial);
    }

    // Fallback tier 3: legacy raw Annex-B stream (one-shot fallback; don't permanently pin on transient hiccups)
    this.rawFallbackSerials.add(serial);
    try {
      return await this.startStreamInternal(serial, opts);
    } finally {
      this.rawFallbackSerials.delete(serial);
    }
  }

  private async startStreamInternal(
    serial: string,
    opts: { maxSize: number; maxFps: number; bitRate?: number },
  ): Promise<StreamSession | null> {
    const env = await this.detectEnv();
    if (!env.available) return null;

    const useRaw = this.rawFallbackSerials.has(serial);
    const useControl = !useRaw && !this.controlBlacklist.has(serial);
    const useCodecOpts = !useRaw && !this.codecOptsBlacklist.has(serial);

    let tunnelMode: "reverse" | "forward" = "reverse";
    let tunnelArg = "";
    let reverseServer: net.Server | null = null;
    let session: StreamSession | null = null;
    try {
      const scid = Math.floor(Math.random() * 0x7fffffff)
        .toString(16)
        .padStart(8, "0");
      const remoteSocket = `localabstract:scrcpy_${scid}`;

      const serverSize = (() => {
        try {
          return statSync(env.serverPath).size;
        } catch {
          return 0;
        }
      })();
      const pushCacheKey = `${serial}:${env.serverPath}:${serverSize}`;
      if (!this.pushedServerKeys.has(pushCacheKey)) {
        const pushExit = await this.runAdbSubprocess(
          ["-s", serial, "push", env.serverPath, "/data/local/tmp/scrcpy-server.jar"],
          8000,
        );
        if (pushExit !== 0) return null;
        this.pushedServerKeys.add(pushCacheKey);
      }
      if (this.abortedStarts.has(serial)) return null;

      let port = 0;
      const incomingSockets: net.Socket[] = [];
      let socketWaiters: Array<(s: net.Socket | null) => void> = [];
      const abortPendingSockets = () => {
        const waiters = socketWaiters.splice(0, socketWaiters.length);
        for (const w of waiters) w(null);
        while (incomingSockets.length > 0) {
          try {
            incomingSockets.shift()?.destroy();
          } catch {
            // ignore
          }
        }
      };
      const nextReverseSocket = (timeoutMs: number): Promise<net.Socket | null> => {
        if (this.abortedStarts.has(serial) || session?.closed) return Promise.resolve(null);
        const queued = incomingSockets.shift();
        if (queued) return Promise.resolve(queued);
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            socketWaiters = socketWaiters.filter((w) => w !== onSock);
            resolve(null);
          }, timeoutMs);
          const onSock = (s: net.Socket | null) => {
            clearTimeout(timer);
            resolve(s);
          };
          socketWaiters.push(onSock);
        });
      };

      reverseServer = net.createServer((s) => {
        if (session?.closed || this.abortedStarts.has(serial)) {
          try {
            s.destroy();
          } catch {
            // ignore
          }
          return;
        }
        const waiter = socketWaiters.shift();
        if (waiter) waiter(s);
        else incomingSockets.push(s);
      });
      await new Promise<void>((resolve, reject) => {
        reverseServer!.once("error", reject);
        reverseServer!.listen(0, "127.0.0.1", () => {
          const addr = reverseServer!.address();
          port = typeof addr === "object" && addr ? addr.port : 0;
          resolve();
        });
      });
      reverseServer.on("error", () => {});

      const revExit = await this.runAdbSubprocess(
        ["-s", serial, "reverse", remoteSocket, `tcp:${port}`],
        4000,
      );
      if (this.abortedStarts.has(serial)) {
        try {
          reverseServer.close();
        } catch {
          // ignore
        }
        if (revExit === 0) {
          await this.runAdbSubprocess(["-s", serial, "reverse", "--remove", remoteSocket], 3000);
        }
        return null;
      }

      if (revExit === 0 && port > 0) {
        tunnelMode = "reverse";
        tunnelArg = remoteSocket;
      } else {
        try {
          reverseServer.close();
        } catch {
          // ignore
        }
        reverseServer = null;
        port = await getFreeTcpPort();
        const fwdExit = await this.runAdbSubprocess(
          ["-s", serial, "forward", `tcp:${port}`, remoteSocket],
          4000,
        );
        if (fwdExit !== 0 || this.abortedStarts.has(serial)) {
          if (fwdExit === 0) {
            await this.runAdbSubprocess(["-s", serial, "forward", "--remove", `tcp:${port}`], 3000);
          }
          return null;
        }
        tunnelMode = "forward";
        tunnelArg = `tcp:${port}`;
      }

      const forwardFlag = tunnelMode === "forward" ? " tunnel_forward=true" : "";
      const wireless = isWirelessSerial(serial);
      const highProfile = opts.maxSize >= 1080 || opts.maxFps >= 45;
      // Wireless ADB is sensitive to Wi-Fi queue buildup and IDR keyframe spikes; use a leaner bitrate and 2s GOP.
      const autoBitRate = wireless ? (highProfile ? 2_200_000 : 1_400_000) : highProfile ? 6_000_000 : 4_000_000;
      const videoBitRate = opts.bitRate ?? autoBitRate;
      const rawFlag = useRaw ? " raw_stream=true" : "";
      const codecOptsFlag = useCodecOpts ? ` video_codec_options=i-frame-interval=${wireless ? 2 : 1}` : "";
      const serverProc = Bun.spawn(
        [
          this.adbPath,
          "-s",
          serial,
          "shell",
          `CLASSPATH=/data/local/tmp/scrcpy-server.jar app_process / com.genymobile.scrcpy.Server ${env.scrcpyVersion} scid=${scid} log_level=error cleanup=false${forwardFlag} video=true audio=false control=${useControl} max_size=${opts.maxSize} max_fps=${opts.maxFps} video_bit_rate=${videoBitRate}${codecOptsFlag}${rawFlag}`,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );

      session = {
        serial,
        maxSize: opts.maxSize,
        maxFps: opts.maxFps,
        bitRate: opts.bitRate,
        rawFallback: useRaw,
        controlEnabled: useControl,
        tunnelMode,
        tunnelArg,
        reverseServer,
        serverProc,
        ffmpegProc: null,
        ffmpegStarting: null,
        ffmpegSeeded: false,
        ffmpegWarmUntil: useRaw ? Date.now() + FFMPEG_WARM_WINDOW_MS : 0,
        socket: null,
        controlSocket: null,
        parser: null,
        codecId: SCRCPY_CODEC_H264,
        width: 0,
        height: 0,
        configPacket: null,
        gopPackets: [],
        gopComplete: true,
        latestFrame: null,
        latestFrameAt: 0,
        frameSeq: 0,
        sockPackets: 0,
        totalSockBytes: 0,
        winStartAt: Date.now(),
        winPackets: 0,
        winBytes: 0,
        winGapSumMs: 0,
        winGapCount: 0,
        winMaxGapMs: 0,
        sockFps: 0,
        sockKbps: 0,
        sockAvgGapMs: 0,
        sockMaxGapMs: 0,
        lastSockAt: 0,
        lastMediaSockAt: 0,
        lastSockGapMs: 0,
        lastOutGapMs: 0,
        lastControlAt: 0,
        listeners: new Set(),
        videoListeners: new Set(),
        controlListeners: new Set(),
        closeListeners: new Set(),
        abortStart: abortPendingSockets,
        lastUsedAt: Date.now(),
        lastError: "",
        closed: false,
      };
      this.pendingSessions.set(serial, session);
      void this.drainServerPipe(serverProc.stdout as ReadableStream<Uint8Array>, session);
      void this.drainServerPipe(serverProc.stderr as ReadableStream<Uint8Array>, session);

      const sock =
        tunnelMode === "reverse"
          ? await nextReverseSocket(4000)
          : await this.connectWithRetry(port, session);
      if (!sock || session.closed || this.abortedStarts.has(serial)) {
        this.pushedServerKeys.delete(pushCacheKey);
        await this.cleanupSession(serial);
        return null;
      }
      sock.setNoDelay(true);
      session.socket = sock;

      let codecMetaPromise: Promise<ScrcpyCodecMeta | null> = Promise.resolve(null);
      if (useRaw) {
        await this.ensureFfmpeg(session);
        sock.on("data", (chunk: Buffer) => {
          if (session!.closed) return;
          const now = Date.now();
          this.recordSockPacketStats(session!, chunk.length, now);
          session!.lastMediaSockAt = now;
          this.writeFfmpegStdin(session!, chunk);
        });
      } else {
        let resolveMeta!: (meta: ScrcpyCodecMeta | null) => void;
        codecMetaPromise = new Promise<ScrcpyCodecMeta | null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 4500);
          const prevAbort = session!.abortStart;
          session!.abortStart = () => {
            clearTimeout(timer);
            prevAbort?.();
            resolve(null);
          };
          resolveMeta = (meta) => {
            clearTimeout(timer);
            resolve(meta);
          };
        });

        session.parser = new ScrcpyVideoParser(
          tunnelMode === "forward",
          (meta) => {
            if (session!.closed) return;
            const sizeChanged = session!.width !== meta.width || session!.height !== meta.height;
            session!.codecId = meta.codecId;
            session!.width = meta.width;
            session!.height = meta.height;
            if (sizeChanged) {
              session!.gopPackets = [];
              session!.gopComplete = true;
            }
            resolveMeta(meta);
          },
          (pkt) => {
            if (session!.closed) return;
            const now = Date.now();
            this.recordSockPacketStats(session!, pkt.payload.length, now);

            if (pkt.isConfig) {
              session!.configPacket = pkt;
              session!.gopPackets = [];
              session!.gopComplete = true;
              if (session!.codecId === SCRCPY_CODEC_H264) {
                const dims = extractH264SpsDimensions(pkt.payload);
                if (dims) {
                  session!.width = dims.width;
                  session!.height = dims.height;
                }
              }
            } else {
              session!.lastMediaSockAt = now;
              if (pkt.isKey) {
                session!.gopPackets = [pkt];
                session!.gopComplete = true;
              } else if (session!.gopComplete) {
                if (session!.gopPackets.length < MAX_GOP_PACKETS) {
                  session!.gopPackets.push(pkt);
                } else {
                  session!.gopComplete = false;
                }
              }
            }

            const isHevc = session!.codecId === SCRCPY_CODEC_H265;
            if (session!.videoListeners.size > 0) {
              const ev: VideoPacketEvent = {
                packet: pkt,
                width: session!.width,
                height: session!.height,
                isHevc,
              };
              for (const listener of session!.videoListeners) {
                try {
                  listener(ev);
                } catch {
                  // ignore slow/closed listener
                }
              }
            }

            const wantsMjpeg = session!.listeners.size > 0 || now < session!.ffmpegWarmUntil;
            if (wantsMjpeg) {
              if (!session!.ffmpegProc) {
                void this.ensureFfmpeg(session!);
              } else {
                if (!session!.ffmpegSeeded && session!.configPacket && !pkt.isConfig) {
                  this.writeFfmpegStdin(session!, session!.configPacket.payload);
                  session!.ffmpegSeeded = true;
                }
                if (pkt.isConfig) session!.ffmpegSeeded = true;
                this.writeFfmpegStdin(session!, pkt.payload);
              }
            } else if (session!.ffmpegProc) {
              this.stopFfmpeg(session!);
            }
          },
        );

        sock.on("data", (chunk: Buffer) => {
          if (session!.closed) return;
          try {
            session!.parser!.push(chunk);
          } catch (err) {
            session!.lastError = String(err);
            void this.cleanupSession(serial);
          }
        });
      }

      const setupControlPromise = useControl
        ? (tunnelMode === "reverse"
            ? nextReverseSocket(2500)
            : this.connectControlSocket(port, session)
          ).then((ctrlSock) => {
            if (ctrlSock && session && !session.closed) {
              ctrlSock.setNoDelay(true);
              ctrlSock.on("data", () => {});
              ctrlSock.on("error", () => {
                if (session && !session.closed && session.controlSocket === ctrlSock) {
                  session.controlSocket = null;
                  for (const cb of session.controlListeners) cb(false);
                }
              });
              ctrlSock.on("close", () => {
                if (session && session.controlSocket === ctrlSock) {
                  session.controlSocket = null;
                  if (!session.closed) {
                    for (const cb of session.controlListeners) cb(false);
                  }
                }
              });
              session.controlSocket = ctrlSock;
              if (session.width > 0 && session.height > 0) {
                for (const cb of session.controlListeners) cb(true);
              }
            } else if (ctrlSock) {
              try {
                ctrlSock.destroy();
              } catch {
                // ignore
              }
            }
          })
        : Promise.resolve();

      void setupControlPromise.finally(() => {
        if (reverseServer) {
          try {
            reverseServer.close();
          } catch {
            // ignore
          }
          reverseServer = null;
          if (session) session.reverseServer = null;
        }
      });

      sock.on("close", () => {
        void this.cleanupSession(serial);
      });
      sock.on("error", (err) => {
        session!.lastError = String(err);
        void this.cleanupSession(serial);
      });

      void serverProc.exited.then((code) => {
        if (code !== 0) {
          this.pushedServerKeys.delete(pushCacheKey);
          if (
            !session!.closed &&
            session!.controlEnabled &&
            session!.lastControlAt > 0 &&
            Date.now() - session!.lastControlAt < 1500
          ) {
            this.controlBlacklist.add(serial);
            this.controlBlacklistUntil.set(serial, Date.now() + ScrcpyStreamManager.FALLBACK_BLACKLIST_TTL_MS);
          }
        }
        if (!session!.closed) void this.cleanupSession(serial);
      });

      if (!useRaw) {
        const meta = await codecMetaPromise;
        if (!meta || session.closed || this.abortedStarts.has(serial)) {
          await this.cleanupSession(serial);
          return null;
        }
        if (session.controlSocket && !session.controlSocket.destroyed) {
          for (const cb of session.controlListeners) cb(true);
        }
      }

      session.abortStart = null;
      this.pendingSessions.delete(serial);
      this.sessions.set(serial, session);
      return session;
    } catch {
      if (session) {
        await this.cleanupSession(serial);
        return null;
      }
      try {
        reverseServer?.close();
      } catch {
        // ignore
      }
      if (tunnelArg) {
        await this.runAdbSubprocess(["-s", serial, tunnelMode, "--remove", tunnelArg], 3000);
      }
      return null;
    }
  }

  private async connectControlSocket(port: number, session: StreamSession): Promise<net.Socket | null> {
    if (session.closed) return null;
    return new Promise<net.Socket | null>((resolve) => {
      const s = net.createConnection({ host: "127.0.0.1", port }, () => {
        s.removeAllListeners("error");
        resolve(s);
      });
      s.on("error", () => {
        s.destroy();
        resolve(null);
      });
      setTimeout(() => {
        if (!s.connecting) return;
        s.destroy();
        resolve(null);
      }, 1500);
    });
  }

  private async connectWithRetry(port: number, session: StreamSession): Promise<net.Socket | null> {
    for (let i = 0; i < 20; i++) {
      if (session.closed) return null;
      const connected = await new Promise<net.Socket | null>((resolve) => {
        const s = net.createConnection({ host: "127.0.0.1", port }, () => {
          s.removeAllListeners("error");
          resolve(s);
        });
        s.on("error", () => {
          s.destroy();
          resolve(null);
        });
      });
      if (connected) {
        // Verify scrcpy actually stays open >250ms over Wi-Fi ADB (avoid accepting pre-bind EOF)
        const alive = await new Promise<boolean>((resolve) => {
          let closedEarly = false;
          const onClose = () => {
            closedEarly = true;
            resolve(false);
          };
          connected.once("close", onClose);
          setTimeout(() => {
            connected.removeListener("close", onClose);
            resolve(!closedEarly);
          }, 250);
        });
        if (alive) return connected;
        connected.destroy();
      }
      await Bun.sleep(150);
    }
    return null;
  }

  private async consumeFfmpegStderr(session: StreamSession, ffmpegProc: Bun.Subprocess): Promise<void> {
    try {
      const text = await new Response(ffmpegProc.stderr as ReadableStream).text();
      if (text.trim() && !session.closed) {
        session.lastError = text.trim().slice(0, 300);
      }
    } catch {
      // ignore
    }
  }

  private async consumeFfmpegStdout(session: StreamSession, ffmpegProc: Bun.Subprocess): Promise<void> {
    const reader = (ffmpegProc.stdout as ReadableStream<Uint8Array>).getReader();
    let carry = Buffer.alloc(0);
    try {
      while (!session.closed && session.ffmpegProc === ffmpegProc) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        carry = Buffer.concat([carry, Buffer.from(value)]);
        const { frames, rest } = extractJpegFrames(carry);
        carry = Buffer.from(rest);
        if (frames.length) {
          const latest = frames[frames.length - 1]!;
          const now = Date.now();
          if (session.latestFrameAt > 0) session.lastOutGapMs = now - session.latestFrameAt;
          session.latestFrame = latest;
          session.latestFrameAt = now;
          session.frameSeq++;
          for (const listener of session.listeners) {
            try {
              listener(latest);
            } catch {
              // ignore slow/closed listener
            }
          }
        }
      }
    } catch (err) {
      session.lastError = String(err);
    } finally {
      reader.releaseLock();
      if (session.ffmpegProc === ffmpegProc) {
        session.ffmpegProc = null;
      }
    }
  }

  hasControl(serial: string): boolean {
    const s = this.sessions.get(serial);
    return Boolean(s && !s.closed && s.controlSocket && !s.controlSocket.destroyed && s.width > 0 && s.height > 0);
  }

  subscribeTouchEvents(serial: string, listener: (ev: TouchInjectEvent) => void): () => void {
    let set = this.touchListeners.get(serial);
    if (!set) {
      set = new Set();
      this.touchListeners.set(serial, set);
    }
    set.add(listener);
    return () => {
      const cur = this.touchListeners.get(serial);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) {
        this.touchListeners.delete(serial);
      }
    };
  }

  injectTouch(
    serial: string,
    input: { action: "down" | "move" | "up"; nx: number; ny: number; w?: number; h?: number },
  ): boolean {
    const s = this.sessions.get(serial);
    if (!s || s.closed || !s.controlSocket || s.controlSocket.destroyed || s.width <= 0 || s.height <= 0) {
      return false;
    }
    // Sync orientation if client canvas already reflects a rotated frame (e.g., HEVC rotation before SPS parse)
    if (
      input.w &&
      input.h &&
      input.w > 0 &&
      input.h > 0 &&
      s.width !== s.height &&
      (input.w > input.h) !== (s.width > s.height)
    ) {
      s.width = Math.round(input.w);
      s.height = Math.round(input.h);
    }
    const targetW = s.width;
    const targetH = s.height;
    const actionCode =
      input.action === "down"
        ? SC_TOUCH_ACTION_DOWN
        : input.action === "move"
          ? SC_TOUCH_ACTION_MOVE
          : SC_TOUCH_ACTION_UP;
    const x = Math.min(targetW - 1, Math.max(0, Math.round(input.nx * targetW)));
    const y = Math.min(targetH - 1, Math.max(0, Math.round(input.ny * targetH)));
    const packet = encodeInjectTouchEvent({
      action: actionCode,
      pointerId: 0n,
      x,
      y,
      width: targetW,
      height: targetH,
    });
    try {
      s.lastControlAt = Date.now();
      s.controlSocket.write(packet);
      const listeners = this.touchListeners.get(serial);
      if (listeners && listeners.size > 0) {
        const ev: TouchInjectEvent = {
          serial,
          action: input.action,
          nx: input.nx,
          ny: input.ny,
          w: targetW,
          h: targetH,
          atMs: s.lastControlAt,
        };
        for (const listener of listeners) {
          try {
            listener(ev);
          } catch {
            // ignore listener error
          }
        }
      }
      return true;
    } catch {
      try {
        s.controlSocket.destroy();
      } catch {
        // ignore
      }
      s.controlSocket = null;
      return false;
    }
  }

  async injectSwipe(
    serial: string,
    input: { nx1: number; ny1: number; nx2: number; ny2: number; durationMs?: number; w?: number; h?: number },
  ): Promise<boolean> {
    if (!this.injectTouch(serial, { action: "down", nx: input.nx1, ny: input.ny1, w: input.w, h: input.h })) {
      return false;
    }
    const duration = Math.min(2500, Math.max(60, Math.round(input.durationMs ?? 550)));
    const dwellMs = duration >= 250 ? 90 : 0;
    const moveDuration = Math.max(40, duration - dwellMs);
    const steps = Math.max(6, Math.min(28, Math.round(moveDuration / 22)));
    const stepDelay = Math.max(10, Math.round(moveDuration / steps));
    const dx = input.nx2 - input.nx1;
    const dy = input.ny2 - input.ny1;
    const dist = Math.hypot(dx, dy) || 1;
    const arcAmp = duration >= 150 ? 0.005 * (Math.random() > 0.5 ? 1 : -1) : 0;
    const perpX = (-dy / dist) * arcAmp;
    const perpY = (dx / dist) * arcAmp;

    for (let i = 1; i <= steps; i++) {
      await Bun.sleep(stepDelay);
      const linear = i / steps;
      const ease = linear * linear * (3 - 2 * linear);
      const arc = Math.sin(Math.PI * linear);
      const nx = Math.min(1, Math.max(0, input.nx1 + dx * ease + perpX * arc));
      const ny = Math.min(1, Math.max(0, input.ny1 + dy * ease + perpY * arc));
      if (!this.injectTouch(serial, { action: "move", nx, ny, w: input.w, h: input.h })) {
        return false;
      }
    }
    if (dwellMs > 0) {
      await Bun.sleep(dwellMs);
    }
    this.injectTouch(serial, { action: "up", nx: input.nx2, ny: input.ny2, w: input.w, h: input.h });
    return true;
  }

  injectKeycode(serial: string, keyName: string): boolean {
    const keycode = ANDROID_KEYCODE_MAP[keyName];
    if (keycode === undefined) return false;
    const s = this.sessions.get(serial);
    if (!s || s.closed || !s.controlSocket || s.controlSocket.destroyed) {
      return false;
    }
    try {
      s.lastControlAt = Date.now();
      const down = encodeInjectKeycode({ action: SC_KEY_ACTION_DOWN, keycode });
      const up = encodeInjectKeycode({ action: SC_KEY_ACTION_UP, keycode });
      s.controlSocket.write(Buffer.concat([down, up]));
      return true;
    } catch {
      try {
        s.controlSocket.destroy();
      } catch {
        // ignore
      }
      s.controlSocket = null;
      return false;
    }
  }

  private async decodeLatestGopFrame(session: StreamSession): Promise<Buffer | null> {
    if (session.closed || session.rawFallback || !session.configPacket || !session.gopComplete || !session.gopPackets.length) {
      return null;
    }
    const env = await this.detectEnv();
    if (!env.available || session.closed) return null;

    const codecName = session.codecId === SCRCPY_CODEC_H265 ? "hevc" : "h264";
    const bitstream = Buffer.concat([
      session.configPacket.payload,
      ...session.gopPackets.map((pkt) => pkt.payload),
    ]);
    let proc: Bun.Subprocess;
    try {
      proc = Bun.spawn(
        [
          env.ffmpegPath,
          "-loglevel",
          "error",
          "-flags",
          "low_delay",
          "-fpsprobesize",
          "0",
          "-analyzeduration",
          "0",
          "-probesize",
          "4096",
          "-f",
          codecName,
          "-i",
          "pipe:0",
          "-threads",
          "2",
          "-strict",
          "unofficial",
          "-fps_mode",
          "passthrough",
          "-f",
          "image2pipe",
          "-vcodec",
          "mjpeg",
          "-q:v",
          "6",
          "pipe:1",
        ],
        { stdin: "pipe", stdout: "pipe", stderr: "ignore" },
      );
    } catch {
      return null;
    }

    const timer = setTimeout(() => {
      forceKillProc(proc);
    }, 2500);

    try {
      const sink = proc.stdin as Bun.FileSink;
      sink.write(bitstream);
      sink.end();
      const rawOut = Buffer.from(await new Response(proc.stdout as ReadableStream).arrayBuffer());
      await proc.exited;
      const { frames } = extractJpegFrames(rawOut);
      if (!frames.length) return null;
      const latest = frames[frames.length - 1]!;
      session.latestFrame = latest;
      session.latestFrameAt = Date.now();
      return latest;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Captures the freshest frame from scrcpy (using on-demand GOP decode when no MJPEG stream is active),
   * falling back seamlessly to `adb screencap` if scrcpy/ffmpeg is unavailable or slow to start.
   */
  async captureFrame(serial: string, useScrcpy = true, options?: StreamOptions): Promise<CapturedFrame> {
    if (useScrcpy) {
      const session = await this.ensureStream(serial, options);
      if (session) {
        session.lastUsedAt = Date.now();

        // Fast path when no continuous MJPEG subscriber is active: decode only the cached GOP once.
        if (session.listeners.size === 0 && !session.ffmpegProc && !session.rawFallback) {
          const deadline = Date.now() + 2500;
          while (
            !session.closed &&
            (!session.configPacket || !session.gopComplete || session.gopPackets.length === 0) &&
            Date.now() < deadline
          ) {
            await Bun.sleep(25);
          }
          const gopFrame = await this.decodeLatestGopFrame(session);
          if (gopFrame) {
            return { bytes: gopFrame, source: "scrcpy" };
          }
        }

        session.ffmpegWarmUntil = Date.now() + FFMPEG_WARM_WINDOW_MS;
        if (!session.ffmpegProc) {
          await this.ensureFfmpeg(session);
        }

        const needFresh =
          !session.latestFrame ||
          (session.lastMediaSockAt > 0 && session.latestFrameAt < session.lastMediaSockAt);
        if (needFresh) {
          const deadline = Date.now() + (session.latestFrame ? 450 : 2500);
          while (
            !session.closed &&
            (!session.latestFrame || (session.lastMediaSockAt > 0 && session.latestFrameAt < session.lastMediaSockAt)) &&
            Date.now() < deadline
          ) {
            await Bun.sleep(25);
          }
        }
        if (!session.closed && session.latestFrame) {
          return { bytes: session.latestFrame, source: "scrcpy" };
        }
      }
    }
    const bytes = await this.adb.screenshotBytes(serial);
    return { bytes, source: "screencap" };
  }

  /** Subscribes to live H.264/H.265 video packets for WebCodecs clients; falls back to null if rawFallback. */
  async subscribeVideoPackets(
    serial: string,
    onPacket: (ev: VideoPacketEvent) => void,
    onClose?: () => void,
    options?: StreamOptions,
    onControlChange?: (ready: boolean) => void,
  ): Promise<(() => void) | null> {
    const session = await this.ensureStream(serial, options);
    if (!session || session.closed || session.rawFallback) {
      return null;
    }

    session.lastUsedAt = Date.now();
    const listener = (ev: VideoPacketEvent) => {
      session.lastUsedAt = Date.now();
      onPacket(ev);
    };
    const closeHandler = () => {
      onClose?.();
    };
    session.videoListeners.add(listener);
    session.closeListeners.add(closeHandler);
    if (onControlChange) {
      session.controlListeners.add(onControlChange);
    }

    const isHevc = session.codecId === SCRCPY_CODEC_H265;
    if (session.configPacket) {
      onPacket({
        packet: session.configPacket,
        width: session.width,
        height: session.height,
        isHevc,
        isReplay: true,
      });
    }
    if (session.gopComplete) {
      for (const pkt of session.gopPackets) {
        onPacket({
          packet: pkt,
          width: session.width,
          height: session.height,
          isHevc,
          isReplay: true,
        });
      }
    }

    return () => {
      session.videoListeners.delete(listener);
      session.closeListeners.delete(closeHandler);
      if (onControlChange) session.controlListeners.delete(onControlChange);
    };
  }

  /** Subscribes to live JPEG frames for MJPEG streaming; returns an unsubscribe callback. */
  async subscribeFrames(
    serial: string,
    onFrame: (bytes: Buffer, source: "scrcpy" | "screencap") => void,
    onClose?: () => void,
    useScrcpy = true,
    options?: StreamOptions,
  ): Promise<() => void> {
    if (useScrcpy) {
      const session = await this.ensureStream(serial, options);
      if (session && !session.closed) {
        session.lastUsedAt = Date.now();
        session.ffmpegWarmUntil = Date.now() + FFMPEG_WARM_WINDOW_MS;
        await this.ensureFfmpeg(session);

        const listener = (frame: Buffer) => {
          session.lastUsedAt = Date.now();
          onFrame(frame, "scrcpy");
        };
        const closeHandler = () => {
          onClose?.();
        };
        session.listeners.add(listener);
        session.closeListeners.add(closeHandler);

        if (session.latestFrame) {
          onFrame(session.latestFrame, "scrcpy");
        } else {
          const deadline = Date.now() + 2000;
          while (!session.closed && !session.latestFrame && Date.now() < deadline) {
            await Bun.sleep(40);
          }
          if (session.latestFrame) {
            onFrame(session.latestFrame, "scrcpy");
          } else if (!session.closed) {
            const bytes = await this.adb.screenshotBytes(serial).catch(() => null);
            if (bytes) onFrame(bytes, "screencap");
          }
        }
        return () => {
          session.listeners.delete(listener);
          session.closeListeners.delete(closeHandler);
        };
      }
    }

    if (!(await this.isDeviceOnline(serial))) {
      onClose?.();
      return () => {};
    }

    // Fallback periodic screencap if scrcpy is disabled or unavailable
    let stopped = false;
    const canRecoverScrcpy = useScrcpy && (await this.detectEnv()).available;
    const loop = async () => {
      let ticks = 0;
      while (!stopped) {
        try {
          const bytes = await this.adb.screenshotBytes(serial);
          if (!stopped) onFrame(bytes, "screencap");
        } catch (err) {
          if (isDeviceDisconnectedError(err) || !(await this.isDeviceOnline(serial))) {
            if (!stopped) onClose?.();
            return;
          }
          // ignore transient capture error
        }
        ticks++;
        if (canRecoverScrcpy && ticks >= 16) {
          if (!stopped) onClose?.();
          return;
        }
        await Bun.sleep(900);
      }
    };
    void loop();
    return () => {
      stopped = true;
    };
  }
}
