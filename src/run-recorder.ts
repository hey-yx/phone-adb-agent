import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { AgentEvent } from "./agent";
import type { ScrcpyStreamManager, TouchInjectEvent, VideoPacketEvent } from "./scrcpy-stream";

export interface TouchTracePoint {
  t_ms: number;
  action: "down" | "move" | "up";
  nx: number;
  ny: number;
}

export interface GestureSegment {
  id: number;
  t_start_ms: number;
  t_end_ms: number;
  round: number;
  step: number;
  action: string;
  source: "scrcpy" | "adb_fallback";
  points: TouchTracePoint[];
}

export interface StepTimelineMarker {
  t_ms: number;
  round: number;
  step: number;
  type: string;
  action: string;
  vlm_ms?: number;
  action_ms?: number;
  message?: string;
}

export interface RunTraceFile {
  version: 1;
  run_id: number;
  serial: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  video_available: boolean;
  video_offset_ms: number;
  width: number;
  height: number;
  gestures: GestureSegment[];
  steps: StepTimelineMarker[];
}

export interface RunRecordingResult {
  videoAvailable: boolean;
  traceAvailable: boolean;
  durationMs: number;
  gestureCount: number;
}

const MAX_TRACE_POINTS = 50_000;
const MAX_STEP_MARKERS = 5_000;
const FFMPEG_FINISH_TIMEOUT_MS = 4_000;

export function resolveRecordingsDir(dbPath: string): string | null {
  if (!dbPath || dbPath === ":memory:") return null;
  return join(dirname(dbPath), "recordings");
}

export function getRunVideoPath(recordingsDir: string, runId: number): string {
  return join(recordingsDir, `run_${runId}.mp4`);
}

export function getRunTracePath(recordingsDir: string, runId: number): string {
  return join(recordingsDir, `run_${runId}.trace.json`);
}

export function deleteRunRecordingFiles(recordingsDir: string | null, runId: number): void {
  if (!recordingsDir) return;
  for (const path of [getRunVideoPath(recordingsDir, runId), getRunTracePath(recordingsDir, runId)]) {
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch {
      // ignore cleanup errors
    }
  }
}

/** Keeps only the newest `maxKeepVideos` MP4 files (preserving lightweight `.trace.json`) and returns pruned run IDs. */
export function pruneOldRecordingVideos(recordingsDir: string | null, maxKeepVideos = 20): number[] {
  if (!recordingsDir || !existsSync(recordingsDir) || maxKeepVideos < 0) return [];
  const videoEntries: Array<{ runId: number; path: string }> = [];
  try {
    for (const name of readdirSync(recordingsDir)) {
      const m = /^run_(\d+)\.mp4$/.exec(name);
      if (!m) continue;
      videoEntries.push({ runId: Number(m[1]), path: join(recordingsDir, name) });
    }
  } catch {
    return [];
  }
  if (videoEntries.length <= maxKeepVideos) return [];
  videoEntries.sort((a, b) => b.runId - a.runId);
  const pruned: number[] = [];
  for (const item of videoEntries.slice(maxKeepVideos)) {
    try {
      unlinkSync(item.path);
      pruned.push(item.runId);
    } catch {
      // ignore cleanup errors
    }
  }
  return pruned;
}

function roundCoord(val: number): number {
  return Math.round(Math.min(1, Math.max(0, val)) * 10_000) / 10_000;
}

/** Captures live H.264/H.265 scrcpy video + high-resolution touch trajectories for a task run. */
export class RunRecorder {
  private readonly runId: number;
  private readonly serial: string;
  private readonly scrcpy: ScrcpyStreamManager;
  private readonly recordingsDir: string | null;
  private readonly enableVideo: boolean;

  private startedAtMs = Date.now();
  private startedAtIso = new Date().toISOString();
  private stopped = false;
  private unsubTouch: (() => void) | null = null;
  private unsubVideo: (() => void) | null = null;

  private ffmpegProc: Bun.Subprocess | null = null;
  private ffmpegStarting = false;
  private ffmpegFailed = false;
  private lastConfigPacket: Uint8Array | null = null;
  private isHevc = false;
  private videoSeeded = false;
  private awaitingReconnectKeyframe = false;
  private muxerWidth = 0;
  private muxerHeight = 0;
  private muxerIsHevc = false;
  private videoOffsetMs = 0;
  private width = 0;
  private height = 0;
  private pendingPackets: VideoPacketEvent[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private capturingStart = false;

  private currentRound = 1;
  private currentStep = 0;
  private currentAction = "";

  private totalPoints = 0;
  private nextGestureId = 1;
  private activeGesture: GestureSegment | null = null;
  private readonly gestures: GestureSegment[] = [];
  private readonly steps: StepTimelineMarker[] = [];

  constructor(opts: {
    runId: number;
    serial: string;
    scrcpy: ScrcpyStreamManager;
    recordingsDir: string | null;
    enableVideo?: boolean;
  }) {
    this.runId = opts.runId;
    this.serial = opts.serial;
    this.scrcpy = opts.scrcpy;
    this.recordingsDir = opts.recordingsDir;
    this.enableVideo = opts.enableVideo ?? true;
  }

  start(): void {
    this.startedAtMs = Date.now();
    this.startedAtIso = new Date(this.startedAtMs).toISOString();

    this.unsubTouch = this.scrcpy.subscribeTouchEvents(this.serial, (ev) => {
      this.onTouchEvent(ev, "scrcpy");
    });

    if (this.enableVideo && this.recordingsDir) {
      mkdirSync(this.recordingsDir, { recursive: true });
      void this.startVideoCapture();
    }
  }

  private async startVideoCapture(): Promise<void> {
    if (this.stopped || this.ffmpegFailed || !this.recordingsDir || this.capturingStart) return;
    this.capturingStart = true;
    try {
      const env = await this.scrcpy.detectEnv();
      if (this.stopped || this.ffmpegFailed || !env.available || !env.ffmpegPath) return;

      const unsub = await this.scrcpy.subscribeVideoPackets(
        this.serial,
        (ev) => this.onVideoPacket(ev, env.ffmpegPath),
        () => {
          // Stream closed mid-run (e.g. client reconnect or USB glitch); re-subscribe to keep recording.
          this.unsubVideo = null;
          if (this.stopped || this.ffmpegFailed) return;
          if (this.videoSeeded) {
            this.awaitingReconnectKeyframe = true;
            this.lastConfigPacket = null;
          }
          this.scheduleVideoReconnect();
        },
        { reuseExisting: true },
      );

      if (this.stopped || this.ffmpegFailed) {
        unsub?.();
        return;
      }
      if (!unsub) {
        this.scheduleVideoReconnect(1000);
        return;
      }
      this.unsubVideo = unsub;
    } catch {
      // Video capture is best-effort; touch trace continues regardless.
      if (!this.stopped && !this.ffmpegFailed) {
        this.scheduleVideoReconnect(1000);
      }
    } finally {
      this.capturingStart = false;
    }
  }

  private scheduleVideoReconnect(delayMs = 350): void {
    if (this.stopped || this.ffmpegFailed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.startVideoCapture();
    }, delayMs);
  }

  private onVideoPacket(ev: VideoPacketEvent, ffmpegPath: string): void {
    if (this.stopped || this.ffmpegFailed || !this.recordingsDir) return;

    if (ev.width > 0 && ev.height > 0) {
      this.width = ev.width;
      this.height = ev.height;
    }
    this.isHevc = ev.isHevc;

    if (ev.packet.isConfig) {
      this.lastConfigPacket = ev.packet.payload;
      return;
    }

    if (!this.videoSeeded) {
      if (!this.lastConfigPacket || !ev.packet.isKey) {
        return;
      }
      this.videoOffsetMs = Math.max(0, Date.now() - this.startedAtMs);
      this.videoSeeded = true;
      this.muxerWidth = ev.width;
      this.muxerHeight = ev.height;
      this.muxerIsHevc = ev.isHevc;
      this.pendingPackets.push(ev);
      if (!this.ffmpegProc && !this.ffmpegStarting) {
        void this.spawnFfmpegMuxer(ffmpegPath);
      }
      return;
    }

    if (this.awaitingReconnectKeyframe) {
      if (!this.lastConfigPacket || !ev.packet.isKey) {
        return;
      }
      const dimsChanged =
        this.muxerWidth > 0 &&
        ev.width > 0 &&
        (ev.width !== this.muxerWidth || ev.height !== this.muxerHeight);
      if (ev.isHevc !== this.muxerIsHevc || dimsChanged) {
        // Resolution or codec changed mid-run; stop muxing rather than corrupting the MP4 stream.
        this.ffmpegFailed = true;
        try {
          this.unsubVideo?.();
        } catch {
          // ignore
        }
        this.unsubVideo = null;
        return;
      }
      this.awaitingReconnectKeyframe = false;
      if (this.ffmpegStarting) {
        this.pendingPackets.push(ev);
        return;
      }
      this.writeFfmpegPayload(this.lastConfigPacket);
      this.writeFfmpegPayload(ev.packet.payload);
      return;
    }

    if (this.ffmpegStarting) {
      this.pendingPackets.push(ev);
      return;
    }

    this.writeFfmpegPayload(ev.packet.payload);
  }

  private async spawnFfmpegMuxer(ffmpegPath: string): Promise<void> {
    if (this.stopped || !this.recordingsDir || this.ffmpegProc || this.ffmpegStarting) return;
    this.ffmpegStarting = true;
    const mp4Path = getRunVideoPath(this.recordingsDir, this.runId);
    const codec = this.isHevc ? "hevc" : "h264";

    try {
      const proc = Bun.spawn(
        [
          ffmpegPath,
          "-y",
          "-loglevel",
          "error",
          "-use_wallclock_as_timestamps",
          "1",
          "-f",
          codec,
          "-i",
          "pipe:0",
          "-c:v",
          "copy",
          "-movflags",
          "+faststart",
          mp4Path,
        ],
        {
          stdin: "pipe",
          stdout: "ignore",
          stderr: "ignore",
        },
      );
      this.ffmpegProc = proc;
      this.ffmpegStarting = false;
      void proc.exited
        .then(() => {
          if (!this.stopped && this.ffmpegProc === proc) {
            this.ffmpegFailed = true;
          }
        })
        .catch(() => {});

      if (this.lastConfigPacket) {
        this.writeFfmpegPayload(this.lastConfigPacket);
      }
      const queued = this.pendingPackets.splice(0, this.pendingPackets.length);
      for (const pkt of queued) {
        this.writeFfmpegPayload(pkt.packet.payload);
      }
    } catch {
      this.ffmpegStarting = false;
      this.ffmpegFailed = true;
      this.pendingPackets = [];
    }
  }

  private writeFfmpegPayload(payload: Uint8Array): void {
    const proc = this.ffmpegProc;
    if (!proc || this.stopped || this.ffmpegFailed) return;
    try {
      const sink = proc.stdin as Bun.FileSink | undefined;
      if (!sink) return;
      sink.write(payload);
    } catch {
      this.ffmpegFailed = true;
    }
  }

  private onTouchEvent(ev: TouchInjectEvent, source: "scrcpy" | "adb_fallback"): void {
    if (this.stopped || this.totalPoints >= MAX_TRACE_POINTS) return;
    if (ev.w > 0 && ev.h > 0 && (this.width === 0 || this.height === 0)) {
      this.width = ev.w;
      this.height = ev.h;
    }
    const tMs = Math.max(0, ev.atMs - this.startedAtMs);
    const pt: TouchTracePoint = {
      t_ms: tMs,
      action: ev.action,
      nx: roundCoord(ev.nx),
      ny: roundCoord(ev.ny),
    };
    this.totalPoints += 1;

    if (ev.action === "down" || !this.activeGesture) {
      if (this.activeGesture) {
        this.gestures.push(this.activeGesture);
      }
      this.activeGesture = {
        id: this.nextGestureId++,
        t_start_ms: tMs,
        t_end_ms: tMs,
        round: this.currentRound,
        step: this.currentStep,
        action: this.currentAction || "tap",
        source,
        points: [pt],
      };
    } else {
      this.activeGesture.points.push(pt);
      this.activeGesture.t_end_ms = tMs;
      if (ev.action === "up") {
        this.gestures.push(this.activeGesture);
        this.activeGesture = null;
      }
    }
  }

  /** Records agent step/action events and updates active gesture context. */
  recordAgentEvent(ev: AgentEvent): void {
    if (this.stopped) return;
    const round = ev.round ?? this.currentRound;
    const step = ev.step ?? this.currentStep;
    this.currentRound = round;
    this.currentStep = step;
    if (ev.action) {
      this.currentAction = ev.action;
    }

    if (this.steps.length < MAX_STEP_MARKERS && (ev.type === "step" || ev.type === "finished" || ev.type === "error" || ev.type === "interrupted")) {
      this.steps.push({
        t_ms: Math.max(0, Date.now() - this.startedAtMs),
        round,
        step,
        type: ev.type,
        action: ev.action || "",
        vlm_ms: typeof ev.metrics?.vlm_ms === "number" ? ev.metrics.vlm_ms : undefined,
        action_ms: typeof ev.metrics?.action_ms === "number" ? ev.metrics.action_ms : undefined,
        message: ev.message ? ev.message.slice(0, 200) : undefined,
      });
    }
  }

  async stop(): Promise<RunRecordingResult> {
    if (this.stopped) {
      return {
        videoAvailable: false,
        traceAvailable: false,
        durationMs: Math.max(0, Date.now() - this.startedAtMs),
        gestureCount: this.gestures.length,
      };
    }
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const endedAtMs = Date.now();
    const durationMs = Math.max(0, endedAtMs - this.startedAtMs);

    if (this.activeGesture) {
      this.gestures.push(this.activeGesture);
      this.activeGesture = null;
    }

    try {
      this.unsubTouch?.();
    } catch {
      // ignore
    }
    this.unsubTouch = null;

    try {
      this.unsubVideo?.();
    } catch {
      // ignore
    }
    this.unsubVideo = null;

    let videoAvailable = false;
    if (this.ffmpegProc && this.recordingsDir) {
      const proc = this.ffmpegProc;
      this.ffmpegProc = null;
      try {
        const sink = proc.stdin as Bun.FileSink | undefined;
        await sink?.end();
      } catch {
        // ignore
      }
      let finishTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          proc.exited.catch(() => -1),
          new Promise<void>((resolve) => {
            finishTimer = setTimeout(() => {
              try {
                proc.kill("SIGKILL");
              } catch {
                // ignore
              }
              resolve();
            }, FFMPEG_FINISH_TIMEOUT_MS);
          }),
        ]);
      } finally {
        if (finishTimer !== undefined) clearTimeout(finishTimer);
      }
      const mp4Path = getRunVideoPath(this.recordingsDir, this.runId);
      try {
        videoAvailable = existsSync(mp4Path) && statSync(mp4Path).size > 0;
        if (!videoAvailable && existsSync(mp4Path)) {
          unlinkSync(mp4Path);
        }
      } catch {
        videoAvailable = false;
      }
    }

    let traceAvailable = false;
    if (this.recordingsDir) {
      mkdirSync(this.recordingsDir, { recursive: true });
      const trace: RunTraceFile = {
        version: 1,
        run_id: this.runId,
        serial: this.serial,
        started_at: this.startedAtIso,
        ended_at: new Date(endedAtMs).toISOString(),
        duration_ms: durationMs,
        video_available: videoAvailable,
        video_offset_ms: this.videoOffsetMs,
        width: this.width,
        height: this.height,
        gestures: this.gestures,
        steps: this.steps,
      };
      try {
        writeFileSync(getRunTracePath(this.recordingsDir, this.runId), JSON.stringify(trace), "utf-8");
        traceAvailable = true;
      } catch {
        traceAvailable = false;
      }
    }

    return {
      videoAvailable,
      traceAvailable,
      durationMs,
      gestureCount: this.gestures.length,
    };
  }
}
