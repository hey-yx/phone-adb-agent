import { useCallback, useEffect, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { api, fmtTime, isWirelessDeviceSerial } from "../api/client";
import type { DeviceInfo, TabId } from "../types";
import { ScrcpyWebCodecsDecoder, supportsWebCodecs } from "../utils/scrcpyDecoder";
import { EMPTY_TELEMETRY, StreamTelemetryBar, type StreamTelemetryState } from "./StreamTelemetryBar";

const PHONE_IP_CACHE_KEY = "phone-adb-agent.phoneIpBySerial.v1";

interface CachedPhoneIpEntry {
  ip: string;
  updatedAt: string | null;
}

function readPhoneIpCache(): Record<string, CachedPhoneIpEntry> {
  try {
    const raw = localStorage.getItem(PHONE_IP_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, CachedPhoneIpEntry>) : {};
  } catch {
    return {};
  }
}

function loadCachedPhoneIp(serial: string): CachedPhoneIpEntry | null {
  if (!serial) return null;
  const entry = readPhoneIpCache()[serial];
  return entry && typeof entry.ip === "string" && entry.ip ? entry : null;
}

function saveCachedPhoneIp(serial: string, ip: string, updatedAt: string | null): void {
  if (!serial || !ip || ip.startsWith("未知")) return;
  try {
    const cache = readPhoneIpCache();
    cache[serial] = { ip, updatedAt };
    localStorage.setItem(PHONE_IP_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
}

function clearCachedPhoneIp(serial: string): void {
  if (!serial) return;
  try {
    const cache = readPhoneIpCache();
    if (!(serial in cache)) return;
    delete cache[serial];
    localStorage.setItem(PHONE_IP_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
}

interface HardwareBayProps {
  selectedSerial: string;
  devices: DeviceInfo[];
  useScrcpy: boolean;
  scrcpyAvailable: boolean;
  previewMaxSize: string;
  previewMaxFps: string;
  previewBitrate: string;
  showTelemetry: boolean;
  onChangePreviewMaxSize: (value: string) => void;
  onChangePreviewMaxFps: (value: string) => void;
  onChangePreviewBitrate: (value: string) => void;
  onToggleTelemetry: () => void;
  running: boolean;
  ipSyncVersion?: number;
  onSwitchTab: (tab: TabId) => void;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
  onDeviceDisconnected?: (serial: string) => void;
}

interface TapPing {
  id: number;
  x: number;
  y: number;
}

interface GestureState {
  pointerId: number;
  serial: string;
  startClientX: number;
  startClientY: number;
  startWrapX: number;
  startWrapY: number;
  canvasRect: DOMRect;
  wrapRect: DOMRect;
  nx1: number;
  ny1: number;
  startTime: number;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function formatStreamHint(opts: {
  useH264: boolean;
  mode: string;
  controlReady: boolean;
  screenAwake: boolean;
}): string {
  if (!opts.screenAwake) return "已息屏（点击画面亮屏）";
  if (opts.mode === "connecting") {
    return "正在连接画面…";
  }
  if (opts.mode === "screencap" || opts.mode === "raw") {
    return "截图模式（点击/拖拽控制）";
  }
  return opts.controlReady ? "实时画面（可直接点击与滑动）" : "实时画面（点击或拖拽）";
}

export function HardwareBay({
  selectedSerial,
  devices,
  useScrcpy,
  scrcpyAvailable,
  previewMaxSize,
  previewMaxFps,
  previewBitrate,
  showTelemetry,
  onChangePreviewMaxSize,
  onChangePreviewMaxFps,
  onChangePreviewBitrate,
  onToggleTelemetry,
  running,
  ipSyncVersion = 0,
  onSwitchTab,
  onNotify,
  onDeviceDisconnected,
}: HardwareBayProps) {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [displaySettingsOpen, setDisplaySettingsOpen] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const hasFrameRef = useRef(false);
  const markHasFrame = useCallback((next: boolean) => {
    if (hasFrameRef.current === next) return;
    hasFrameRef.current = next;
    setHasFrame(next);
  }, []);
  const [screenAwake, setScreenAwake] = useState(true);
  const [wakingScreen, setWakingScreen] = useState(false);
  const [tapHint, setTapHint] = useState("支持点击、拖拽、长按与滚轮");
  const [phoneIp, setPhoneIp] = useState(() => {
    const cached = loadCachedPhoneIp(selectedSerial);
    return cached?.ip || "未查询";
  });
  const [phoneIpUpdatedAt, setPhoneIpUpdatedAt] = useState<string | null>(
    () => loadCachedPhoneIp(selectedSerial)?.updatedAt ?? null,
  );
  const [ipBusy, setIpBusy] = useState<"check" | "rotate" | null>(null);
  const ipBusyRef = useRef<"check" | "rotate" | null>(null);
  ipBusyRef.current = ipBusy;
  const [triggeredKey, setTriggeredKey] = useState<string | null>(null);
  const [pings, setPings] = useState<TapPing[]>([]);
  const [forceMjpegKey, setForceMjpegKey] = useState("");
  const [telemetry, setTelemetry] = useState<StreamTelemetryState>(EMPTY_TELEMETRY);
  const [wirelessJitterTip, setWirelessJitterTip] = useState(false);
  const [dismissedUsbTipSerials, setDismissedUsbTipSerials] = useState<Record<string, boolean>>({});
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === "undefined" ? true : !document.hidden,
  );
  const renderCountRef = useRef(0);
  const renderFpsRef = useRef(0);
  const screenAwakeRef = useRef(true);
  const streamModeRef = useRef("connecting");
  const wirelessJitterStreakRef = useRef(0);

  useEffect(() => {
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dragSvgRef = useRef<SVGSVGElement | null>(null);
  const dragLineElRef = useRef<SVGLineElement | null>(null);
  const dragStartCircleRef = useRef<SVGCircleElement | null>(null);
  const dragEndCircleRef = useRef<SVGCircleElement | null>(null);
  const streamSocketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingBlobRef = useRef<Blob | null>(null);
  const pendingVideoFramesRef = useRef<VideoFrame[]>([]);
  const videoRafRef = useRef<number | null>(null);
  const decoderRef = useRef<ScrcpyWebCodecsDecoder | null>(null);
  const decodingRef = useRef(false);
  const activeStreamKeyRef = useRef("");
  const selectedSerialRef = useRef(selectedSerial);
  selectedSerialRef.current = selectedSerial;
  const onDeviceDisconnectedRef = useRef(onDeviceDisconnected);
  onDeviceDisconnectedRef.current = onDeviceDisconnected;
  const disconnectedSerialRef = useRef("");
  const showTelemetryRef = useRef(showTelemetry);
  showTelemetryRef.current = showTelemetry;
  const scrcpyControlReadyRef = useRef(false);
  const wsTouchActiveRef = useRef(false);
  const wsTouchLastSentRef = useRef<{ nx: number; ny: number } | null>(null);
  const wsControlLostRef = useRef(false);
  const lastMoveSentAtRef = useRef(0);
  const failCountRef = useRef(0);
  const pingIdRef = useRef(1);
  const gestureRef = useRef<GestureState | null>(null);
  const wheelStateRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    dx: number;
    dy: number;
    anchorNx: number;
    anchorNy: number;
    busy: boolean;
  }>({ timer: null, dx: 0, dy: 0, anchorNx: 0.5, anchorNy: 0.5, busy: false });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const preventScroll = (ev: globalThis.WheelEvent) => {
      ev.preventDefault();
    };
    canvas.addEventListener("wheel", preventScroll, { passive: false });
    return () => canvas.removeEventListener("wheel", preventScroll);
  }, []);

  const drawBlobToCanvas = useCallback(async (blob: Blob, expectedStreamKey?: string, expectedSerial?: string) => {
    const bmp = await createImageBitmap(blob);
    if (
      (expectedStreamKey !== undefined && activeStreamKeyRef.current !== expectedStreamKey) ||
      (expectedSerial !== undefined && selectedSerialRef.current !== expectedSerial)
    ) {
      bmp.close();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      bmp.close();
      return;
    }
    if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.style.aspectRatio = `${bmp.width} / ${bmp.height}`;
    }
    const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (ctx) ctx.drawImage(bmp, 0, 0);
    bmp.close();
    renderCountRef.current++;
    markHasFrame(true);
  }, [markHasFrame]);

  const refreshScreenOnce = useCallback(async () => {
    const targetSerial = selectedSerial;
    if (!targetSerial) {
      markHasFrame(false);
      return;
    }
    try {
      const bitrateParam = previewBitrate ? `&bitrate=${encodeURIComponent(previewBitrate)}` : "";
      const res = await fetch(
        `/api/devices/${encodeURIComponent(targetSerial)}/screenshot?stream=${useScrcpy ? "1" : "0"}&max_size=${encodeURIComponent(previewMaxSize)}&fps=${encodeURIComponent(previewMaxFps)}${bitrateParam}&t=${Date.now()}`,
      );
      if (!res.ok) throw new Error("截屏失败");
      if (selectedSerialRef.current !== targetSerial) return;
      const src = res.headers.get("X-Capture-Source");
      if (src && !activeStreamKeyRef.current) {
        setTapHint(src === "scrcpy" ? "scrcpy 视频流" : "screencap 截图");
      }
      const blob = await res.blob();
      if (blob.size < 100 || selectedSerialRef.current !== targetSerial) return;
      await drawBlobToCanvas(blob, undefined, targetSerial);
    } catch {
      // keep last frame silently
    }
  }, [selectedSerial, useScrcpy, previewMaxSize, previewMaxFps, previewBitrate, drawBlobToCanvas, markHasFrame]);

  const scheduleVideoFramePaint = useCallback((frame: VideoFrame) => {
    const queue = pendingVideoFramesRef.current;
    // Keep up to 3 frames (~50ms at 60Hz) to absorb Wi-Fi TCP packet bunching smoothly without discarding bursts.
    while (queue.length >= 3) {
      const dropped = queue.shift();
      if (dropped) {
        try {
          dropped.close();
        } catch {
          // ignore
        }
      }
    }
    queue.push(frame);
    if (videoRafRef.current !== null) return;

    const paintNext = () => {
      videoRafRef.current = null;
      const vf = pendingVideoFramesRef.current.shift();
      if (!vf) return;
      try {
        const canvas = canvasRef.current;
        if (canvas) {
          const vw = vf.displayWidth || vf.codedWidth;
          const vh = vf.displayHeight || vf.codedHeight;
          if (vw > 0 && vh > 0 && (canvas.width !== vw || canvas.height !== vh)) {
            canvas.width = vw;
            canvas.height = vh;
            canvas.style.aspectRatio = `${vw} / ${vh}`;
          }
          const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
          if (ctx) ctx.drawImage(vf, 0, 0);
          renderCountRef.current++;
          markHasFrame(true);
        }
      } finally {
        try {
          vf.close();
        } catch {
          // ignore
        }
      }
      if (pendingVideoFramesRef.current.length > 0) {
        videoRafRef.current = requestAnimationFrame(paintNext);
      }
    };

    videoRafRef.current = requestAnimationFrame(paintNext);
  }, [markHasFrame]);

  const stopScreenStream = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    if (videoRafRef.current !== null) {
      cancelAnimationFrame(videoRafRef.current);
      videoRafRef.current = null;
    }
    while (pendingVideoFramesRef.current.length > 0) {
      const vf = pendingVideoFramesRef.current.shift();
      if (vf) {
        try {
          vf.close();
        } catch {
          // ignore
        }
      }
    }
    if (decoderRef.current) {
      decoderRef.current.close();
      decoderRef.current = null;
    }
    if (streamSocketRef.current) {
      try {
        if (wsTouchActiveRef.current && streamSocketRef.current.readyState === WebSocket.OPEN) {
          const lastPt = wsTouchLastSentRef.current;
          const canvas = canvasRef.current;
          streamSocketRef.current.send(
            JSON.stringify({
              type: "touch",
              action: "up",
              nx: lastPt?.nx ?? 0.5,
              ny: lastPt?.ny ?? 0.5,
              w: canvas?.width || undefined,
              h: canvas?.height || undefined,
            }),
          );
        }
        streamSocketRef.current.onopen = null;
        streamSocketRef.current.onmessage = null;
        streamSocketRef.current.onerror = null;
        streamSocketRef.current.onclose = null;
        streamSocketRef.current.close();
      } catch {
        // ignore
      }
      streamSocketRef.current = null;
    }
    pendingBlobRef.current = null;
    activeStreamKeyRef.current = "";
    scrcpyControlReadyRef.current = false;
    wsTouchActiveRef.current = false;
    wsTouchLastSentRef.current = null;
    wsControlLostRef.current = false;
    gestureRef.current = null;
    if (dragSvgRef.current) dragSvgRef.current.style.display = "none";
    streamModeRef.current = "connecting";
    wirelessJitterStreakRef.current = 0;
    renderCountRef.current = 0;
    renderFpsRef.current = 0;
    setTelemetry(EMPTY_TELEMETRY);
    setWirelessJitterTip(false);
  }, []);

  const drainCanvasFrames = useCallback(
    async (streamKey: string) => {
      if (decodingRef.current) return;
      decodingRef.current = true;
      try {
        while (pendingBlobRef.current && activeStreamKeyRef.current === streamKey) {
          const blob = pendingBlobRef.current;
          pendingBlobRef.current = null;
          try {
            await drawBlobToCanvas(blob, streamKey);
          } catch {
            // ignore invalid frame
          }
        }
      } finally {
        decodingRef.current = false;
      }
    },
    [drawBlobToCanvas],
  );

  const selectedDev = devices.find((d) => d.serial === selectedSerial);
  const hasSelectedDev = Boolean(selectedDev);
  const selectedState = selectedDev?.state ?? "";
  const deviceBlocked = hasSelectedDev && selectedState !== "device";
  const blockedState = deviceBlocked ? selectedState : "";
  const isDeviceOnline = Boolean(selectedSerial) && !deviceBlocked;

  const syncScreenState = useCallback(async (serial: string): Promise<boolean | null> => {
    try {
      const res = await api<{ screen_awake: boolean }>(
        `/api/devices/${encodeURIComponent(serial)}/screen-state`,
      );
      if (selectedSerialRef.current !== serial) return null;
      const awake = Boolean(res.screen_awake);
      screenAwakeRef.current = awake;
      setScreenAwake(awake);
      return awake;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    setPhoneIp("未查询");
    setIpBusy(null);
    setWirelessJitterTip(false);
  }, [selectedSerial]);

  useEffect(() => {
    if (!selectedSerial || !isDeviceOnline) {
      screenAwakeRef.current = true;
      setScreenAwake(true);
      setWakingScreen(false);
      return;
    }
    let cancelled = false;
    const pollStaticScreenState = () => {
      if (cancelled || activeStreamKeyRef.current) return;
      void syncScreenState(selectedSerial);
    };
    pollStaticScreenState();
    if (autoRefresh || !pageVisible) {
      return () => {
        cancelled = true;
      };
    }
    const timer = setInterval(pollStaticScreenState, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selectedSerial, isDeviceOnline, autoRefresh, pageVisible, syncScreenState]);

  useEffect(() => {
    disconnectedSerialRef.current = "";
    if (!selectedSerial) {
      failCountRef.current = 0;
      stopScreenStream();
      markHasFrame(false);
      screenAwakeRef.current = true;
      setScreenAwake(true);
      setTapHint("支持点击、拖拽、长按与滚轮");
      return;
    }

    if (deviceBlocked) {
      failCountRef.current = 0;
      stopScreenStream();
      markHasFrame(false);
      setTapHint(`设备状态: ${blockedState}（暂不可用）`);
      return;
    }

    if (!autoRefresh || !pageVisible) {
      failCountRef.current = 0;
      stopScreenStream();
      if (!autoRefresh) {
        void refreshScreenOnce();
      }
      return;
    }

    let disposed = false;
    const baseStreamKey = `${selectedSerial}:${useScrcpy ? "1" : "0"}:${previewMaxSize}:${previewMaxFps}:${previewBitrate}`;
    const forceMjpeg = forceMjpegKey === baseStreamKey;
    const useH264 = useScrcpy && scrcpyAvailable && !forceMjpeg && supportsWebCodecs();
    const streamKey = `${baseStreamKey}:${useH264 ? "h264" : "mjpeg"}`;

    const connectStream = () => {
      if (disposed) return;
      stopScreenStream();
      activeStreamKeyRef.current = streamKey;
      setTapHint(
        useScrcpy && scrcpyAvailable
          ? useH264
            ? "WebCodecs 直通（连接中）"
            : "scrcpy 实时流（点击或拖拽）"
          : "screencap（点击或拖拽）",
      );

      if (useH264) {
        decoderRef.current = new ScrcpyWebCodecsDecoder(
          (frame) => {
            if (activeStreamKeyRef.current !== streamKey) {
              frame.close();
              return;
            }
            scheduleVideoFramePaint(frame);
          },
          () => {
            if (!disposed) {
              setForceMjpegKey(baseStreamKey);
            }
          },
        );
      }

      let receivedAnyFrame = false;
      fallbackTimerRef.current = setTimeout(() => {
        if (!receivedAnyFrame && activeStreamKeyRef.current === streamKey) {
          void refreshScreenOnce();
        }
      }, useScrcpy && scrcpyAvailable ? 8000 : 3000);

      const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
      const codecParam = useH264 ? "&codec=h264" : "";
      const bitrateParam = previewBitrate ? `&bitrate=${encodeURIComponent(previewBitrate)}` : "";
      const wsUrl = `${wsProto}//${location.host}/ws/devices/${encodeURIComponent(selectedSerial)}/screen?stream=${useScrcpy ? "1" : "0"}${codecParam}&max_size=${encodeURIComponent(previewMaxSize)}&fps=${encodeURIComponent(previewMaxFps)}${bitrateParam}`;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = "arraybuffer";
      streamSocketRef.current = ws;

      ws.onmessage = (ev) => {
        if (activeStreamKeyRef.current !== streamKey) return;
        if (typeof ev.data === "string") {
          try {
            const msg = JSON.parse(ev.data) as {
              type?: string;
              ready?: boolean;
              awake?: boolean;
              screen_awake?: boolean;
              control_ready?: boolean;
              tunnel_mode?: string;
              mode?: string;
              sock_fps?: number;
              sock_kbps?: number;
              sock_avg_gap_ms?: number;
              sock_max_gap_ms?: number;
              sock_packets?: number;
              ws_fps?: number;
              ws_kbps?: number;
              ws_dropped?: number;
              ws_buffered_kb?: number;
              ffmpeg_active?: boolean;
            };
            if (msg.type === "device_disconnected") {
              disconnectedSerialRef.current = selectedSerial;
              stopScreenStream();
              markHasFrame(false);
              screenAwakeRef.current = true;
              setScreenAwake(true);
              setTapHint("设备已断开连接");
              onDeviceDisconnectedRef.current?.(selectedSerial);
              return;
            }
            if (msg.type === "screen_state" && typeof msg.awake === "boolean") {
              screenAwakeRef.current = msg.awake;
              setScreenAwake(msg.awake);
              setTapHint(
                formatStreamHint({
                  useH264,
                  mode: streamModeRef.current,
                  controlReady: scrcpyControlReadyRef.current,
                  screenAwake: msg.awake,
                }),
              );
            } else if (msg.type === "control_status") {
              const ready = Boolean(msg.ready);
              scrcpyControlReadyRef.current = ready;
              if (!ready && wsTouchActiveRef.current) {
                wsControlLostRef.current = true;
              }
              setTapHint(
                formatStreamHint({
                  useH264,
                  mode: streamModeRef.current,
                  controlReady: ready,
                  screenAwake: screenAwakeRef.current,
                }),
              );
            } else if (msg.type === "stats") {
              const nextAwake =
                typeof msg.screen_awake === "boolean" ? msg.screen_awake : screenAwakeRef.current;
              if (typeof msg.screen_awake === "boolean") {
                screenAwakeRef.current = msg.screen_awake;
                setScreenAwake(msg.screen_awake);
              }
              const rFps = renderCountRef.current;
              renderCountRef.current = 0;
              renderFpsRef.current = rFps;
              const decStats = decoderRef.current?.getStats();
              const mode = msg.mode ?? "framed";
              streamModeRef.current = mode;
              const nextControlReady =
                typeof msg.control_ready === "boolean" ? msg.control_ready : scrcpyControlReadyRef.current;
              if (typeof msg.control_ready === "boolean") {
                scrcpyControlReadyRef.current = msg.control_ready;
              }
              setTapHint(
                formatStreamHint({
                  useH264,
                  mode,
                  controlReady: nextControlReady,
                  screenAwake: nextAwake,
                }),
              );
              const isFramedVideo = useH264 && mode === "framed";
              const decodeDrops = isFramedVideo ? (decStats?.droppedFrames ?? 0) : 0;
              const decodeQueue = isFramedVideo ? (decStats?.queueSize ?? 0) : 0;
              const codecLabel = isFramedVideo ? (decStats?.codec ?? "h264") : "mjpeg";
              const maxGap = msg.sock_max_gap_ms ?? 0;
              const sockFps = msg.sock_fps ?? 0;
              // Only count high packet gap as jitter when frames are actively flowing (exclude idle static-screen pauses)
              if (isWirelessDeviceSerial(selectedSerial)) {
                const degraded =
                  (sockFps >= 8 && maxGap >= 250) ||
                  (msg.ws_dropped ?? 0) > 0 ||
                  mode === "raw" ||
                  mode === "screencap";
                if (degraded) {
                  wirelessJitterStreakRef.current += 1;
                  if (wirelessJitterStreakRef.current >= 3) {
                    setWirelessJitterTip(true);
                  }
                } else if (wirelessJitterStreakRef.current > 0) {
                  wirelessJitterStreakRef.current -= 1;
                }
              }
              if (ws.readyState === WebSocket.OPEN) {
                try {
                  ws.send(
                    JSON.stringify({
                      type: "client_telemetry",
                      render_fps: rFps,
                      decode_queue: decodeQueue,
                      decode_drops: decodeDrops,
                      codec: codecLabel,
                    }),
                  );
                } catch {
                  // ignore
                }
              }
              if (showTelemetryRef.current) {
                setTelemetry({
                  tunnelMode: msg.tunnel_mode ?? "-",
                  mode,
                  sockFps,
                  sockKbps: msg.sock_kbps ?? 0,
                  sockAvgGapMs: msg.sock_avg_gap_ms ?? 0,
                  sockMaxGapMs: maxGap,
                  sockPackets: msg.sock_packets ?? 0,
                  wsFps: msg.ws_fps ?? 0,
                  wsKbps: msg.ws_kbps ?? 0,
                  wsDropped: msg.ws_dropped ?? 0,
                  wsBufferedKb: msg.ws_buffered_kb ?? 0,
                  renderFps: rFps,
                  decodeQueue,
                  decodeDrops,
                  codec: codecLabel,
                  ffmpegActive: Boolean(msg.ffmpeg_active),
                });
              }
            }
          } catch {
            // ignore
          }
          return;
        }
        if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength < 16) return;
        const view = new Uint8Array(ev.data);
        receivedAnyFrame = true;
        failCountRef.current = 0;
        if (fallbackTimerRef.current) {
          clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }

        if (useH264 && view[0] === 0x01) {
          decoderRef.current?.handlePacket(view);
          return;
        }

        const jpegBytes = useH264 && view[0] === 0x00 ? view.subarray(1) : view;
        if (jpegBytes.byteLength < 100) return;
        pendingBlobRef.current = new Blob([new Uint8Array(jpegBytes)], { type: "image/jpeg" });
        void drainCanvasFrames(streamKey);
      };

      const scheduleReconnect = () => {
        if (fallbackTimerRef.current) {
          clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }
        if (activeStreamKeyRef.current !== streamKey || disposed || disconnectedSerialRef.current === selectedSerial) {
          return;
        }
        activeStreamKeyRef.current = "";
        const sock = streamSocketRef.current;
        streamSocketRef.current = null;
        if (sock && (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING)) {
          try {
            sock.onopen = null;
            sock.onmessage = null;
            sock.onerror = null;
            sock.onclose = null;
            sock.close();
          } catch {
            // ignore
          }
        }
        scrcpyControlReadyRef.current = false;
        if (wsTouchActiveRef.current) {
          wsControlLostRef.current = true;
        }
        wsTouchActiveRef.current = false;
        if (!receivedAnyFrame) {
          failCountRef.current = Math.min(failCountRef.current + 1, 6);
        }
        const delayMs = receivedAnyFrame
          ? 600
          : Math.min(6000, Math.round(700 * Math.pow(1.6, failCountRef.current)));
        reconnectTimerRef.current = setTimeout(connectStream, delayMs);
      };

      ws.onerror = scheduleReconnect;
      ws.onclose = scheduleReconnect;
    };

    failCountRef.current = 0;
    const connectTimer = setTimeout(connectStream, 80);

    return () => {
      disposed = true;
      clearTimeout(connectTimer);
      stopScreenStream();
    };
  }, [
    selectedSerial,
    deviceBlocked,
    blockedState,
    autoRefresh,
    pageVisible,
    useScrcpy,
    scrcpyAvailable,
    forceMjpegKey,
    previewMaxSize,
    previewMaxFps,
    previewBitrate,
    stopScreenStream,
    refreshScreenOnce,
    drainCanvasFrames,
    scheduleVideoFramePaint,
    markHasFrame,
  ]);

  const showTapPing = (x: number, y: number) => {
    const id = pingIdRef.current++;
    setPings((prev) => [...prev, { id, x, y }]);
    setTimeout(() => {
      setPings((prev) => prev.filter((p) => p.id !== id));
    }, 220);
  };

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !selectedSerial) return;
    if (gestureRef.current) {
      // Ignore secondary pointer touches if a single-pointer gesture is already active
      return;
    }
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const wrapRect = wrap.getBoundingClientRect();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const nx1 = clamp01((e.clientX - rect.left) / rect.width);
    const ny1 = clamp01((e.clientY - rect.top) / rect.height);
    gestureRef.current = {
      pointerId: e.pointerId,
      serial: selectedSerial,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startWrapX: e.clientX - wrapRect.left,
      startWrapY: e.clientY - wrapRect.top,
      canvasRect: rect,
      wrapRect,
      nx1,
      ny1,
      startTime: performance.now(),
    };
    const ws = streamSocketRef.current;
    if (scrcpyControlReadyRef.current && ws && ws.readyState === WebSocket.OPEN) {
      wsTouchActiveRef.current = true;
      wsControlLostRef.current = false;
      wsTouchLastSentRef.current = { nx: nx1, ny: ny1 };
      lastMoveSentAtRef.current = performance.now();
      ws.send(
        JSON.stringify({
          type: "touch",
          action: "down",
          nx: nx1,
          ny: ny1,
          w: canvas.width,
          h: canvas.height,
        }),
      );
    } else {
      wsTouchActiveRef.current = false;
      wsControlLostRef.current = false;
      wsTouchLastSentRef.current = null;
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const g = gestureRef.current;
    if (!g || e.pointerId !== g.pointerId) return;
    const dist = Math.hypot(e.clientX - g.startClientX, e.clientY - g.startClientY);
    if (dist >= 6 && dragSvgRef.current) {
      const x2 = e.clientX - g.wrapRect.left;
      const y2 = e.clientY - g.wrapRect.top;
      dragSvgRef.current.style.display = "block";
      dragLineElRef.current?.setAttribute("x1", String(g.startWrapX));
      dragLineElRef.current?.setAttribute("y1", String(g.startWrapY));
      dragLineElRef.current?.setAttribute("x2", String(x2));
      dragLineElRef.current?.setAttribute("y2", String(y2));
      dragStartCircleRef.current?.setAttribute("cx", String(g.startWrapX));
      dragStartCircleRef.current?.setAttribute("cy", String(g.startWrapY));
      dragEndCircleRef.current?.setAttribute("cx", String(x2));
      dragEndCircleRef.current?.setAttribute("cy", String(y2));
    }
    const ws = streamSocketRef.current;
    const canvas = canvasRef.current;
    if (wsTouchActiveRef.current && !wsControlLostRef.current && ws && ws.readyState === WebSocket.OPEN && canvas) {
      const now = performance.now();
      if (now - lastMoveSentAtRef.current >= 12) {
        const rect = g.canvasRect;
        if (rect.width > 0 && rect.height > 0) {
          lastMoveSentAtRef.current = now;
          const nx = clamp01((e.clientX - rect.left) / rect.width);
          const ny = clamp01((e.clientY - rect.top) / rect.height);
          wsTouchLastSentRef.current = { nx, ny };
          ws.send(
            JSON.stringify({
              type: "touch",
              action: "move",
              nx,
              ny,
              w: canvas.width,
              h: canvas.height,
            }),
          );
        }
      }
    }
  };

  const finishGesture = async (e: PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const g = gestureRef.current;
    if (!g || e.pointerId !== g.pointerId) return;
    gestureRef.current = null;
    if (dragSvgRef.current) dragSvgRef.current.style.display = "none";
    const wasWsTouch = wsTouchActiveRef.current;
    const lostControl = wsControlLostRef.current;
    const lastSent = wsTouchLastSentRef.current;
    wsTouchActiveRef.current = false;
    wsControlLostRef.current = false;
    wsTouchLastSentRef.current = null;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    try {
      if (canvas?.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    const rect = canvas?.getBoundingClientRect();
    const hasRect = Boolean(canvas && wrap && rect && rect.width > 0 && rect.height > 0);
    const nx2 = hasRect && rect ? clamp01((e.clientX - rect.left) / rect.width) : (lastSent?.nx ?? g.nx1);
    const ny2 = hasRect && rect ? clamp01((e.clientY - rect.top) / rect.height) : (lastSent?.ny ?? g.ny1);

    if (wasWsTouch && !lostControl) {
      const ws = streamSocketRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const dist = Math.hypot(e.clientX - g.startClientX, e.clientY - g.startClientY);
        if (!cancelled && dist >= 6 && lastSent && (Math.abs(nx2 - lastSent.nx) > 1e-4 || Math.abs(ny2 - lastSent.ny) > 1e-4)) {
          ws.send(
            JSON.stringify({
              type: "touch",
              action: "move",
              nx: nx2,
              ny: ny2,
              w: canvas?.width || undefined,
              h: canvas?.height || undefined,
            }),
          );
        }
        ws.send(
          JSON.stringify({
            type: "touch",
            action: "up",
            nx: nx2,
            ny: ny2,
            w: canvas?.width || undefined,
            h: canvas?.height || undefined,
          }),
        );
        if (!cancelled && wrap) {
          const wrapRect = wrap.getBoundingClientRect();
          showTapPing(g.startWrapX, g.startWrapY);
          if (dist >= 8) {
            showTapPing(e.clientX - wrapRect.left, e.clientY - wrapRect.top);
            setTapHint("原生触控滑动");
          } else {
            setTapHint("原生触控点击");
          }
        }
        return;
      }
    }
    if (cancelled || !hasRect || !wrap || !rect) return;

    const wrapRect = wrap.getBoundingClientRect();
    const endWrapX = e.clientX - wrapRect.left;
    const endWrapY = e.clientY - wrapRect.top;
    const dist = Math.hypot(e.clientX - g.startClientX, e.clientY - g.startClientY);
    const elapsed = performance.now() - g.startTime;

    if (dist >= 8) {
      const durationMs = Math.min(1200, Math.max(160, Math.round(elapsed)));
      showTapPing(g.startWrapX, g.startWrapY);
      showTapPing(endWrapX, endWrapY);
      try {
        const res = await api<{ x1: number; y1: number; x2: number; y2: number }>(
          `/api/devices/${encodeURIComponent(g.serial)}/swipe`,
          {
            method: "POST",
            body: JSON.stringify({ nx1: g.nx1, ny1: g.ny1, nx2, ny2, duration_ms: durationMs }),
          },
        );
        setTapHint(`滑动 (${res.x1},${res.y1})→(${res.x2},${res.y2})`);
        if (!activeStreamKeyRef.current) setTimeout(() => void refreshScreenOnce(), 400);
      } catch (err) {
        onNotify(`滑动失败: ${(err as Error).message}`, "error");
      }
      return;
    }

    showTapPing(g.startWrapX, g.startWrapY);
    if (elapsed >= 450) {
      const durationMs = Math.min(2000, Math.max(450, Math.round(elapsed)));
      try {
        const res = await api<{ x: number; y: number }>(
          `/api/devices/${encodeURIComponent(g.serial)}/long-press`,
          {
            method: "POST",
            body: JSON.stringify({ nx: g.nx1, ny: g.ny1, duration_ms: durationMs }),
          },
        );
        setTapHint(`长按 (${res.x}, ${res.y})`);
        if (!activeStreamKeyRef.current) setTimeout(() => void refreshScreenOnce(), 400);
      } catch (err) {
        onNotify(`长按失败: ${(err as Error).message}`, "error");
      }
      return;
    }

    try {
      const res = await api<{ x: number; y: number; woke?: boolean }>(
        `/api/devices/${encodeURIComponent(g.serial)}/tap`,
        {
          method: "POST",
          body: JSON.stringify({ nx: g.nx1, ny: g.ny1 }),
        },
      );
      if (res.woke) {
        setScreenAwake(true);
        setTapHint("检测到息屏，已唤醒亮屏");
      } else {
        setTapHint(`点击 (${res.x}, ${res.y})`);
      }
      if (!activeStreamKeyRef.current) setTimeout(() => void refreshScreenOnce(), 400);
    } catch (err) {
      onNotify(`点击失败: ${(err as Error).message}`, "error");
    }
  };

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    if (!selectedSerial) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ws = wheelStateRef.current;
    const targetSerial = selectedSerial;
    ws.anchorNx = clamp01((e.clientX - rect.left) / rect.width);
    ws.anchorNy = clamp01((e.clientY - rect.top) / rect.height);
    ws.dx += e.deltaX;
    ws.dy += e.deltaY;

    const flushWheel = async () => {
      if (ws.busy) return;
      ws.busy = true;
      try {
        while (Math.abs(ws.dx) >= 4 || Math.abs(ws.dy) >= 4) {
          if (selectedSerialRef.current !== targetSerial) break;
          const dx = ws.dx;
          const dy = ws.dy;
          ws.dx = 0;
          ws.dy = 0;
          const scaleY = Math.min(0.35, Math.max(0.08, Math.abs(dy) / 800));
          const scaleX = Math.min(0.35, Math.max(0.08, Math.abs(dx) / 800));
          const stepY = Math.abs(dy) >= Math.abs(dx) ? Math.sign(dy) * scaleY : 0;
          const stepX = Math.abs(dx) > Math.abs(dy) ? Math.sign(dx) * scaleX : 0;
          const nx1 = clamp01(ws.anchorNx + stepX * 0.5);
          const ny1 = clamp01(ws.anchorNy + stepY * 0.5);
          const nx2 = clamp01(ws.anchorNx - stepX * 0.5);
          const ny2 = clamp01(ws.anchorNy - stepY * 0.5);

          const sock = streamSocketRef.current;
          if (scrcpyControlReadyRef.current && sock && sock.readyState === WebSocket.OPEN) {
            sock.send(
              JSON.stringify({
                type: "swipe",
                nx1,
                ny1,
                nx2,
                ny2,
                duration_ms: 180,
                w: canvasRef.current?.width || undefined,
                h: canvasRef.current?.height || undefined,
              }),
            );
            setTapHint("原生滚轮滑动");
            await new Promise((r) => setTimeout(r, 180));
            continue;
          }

          const res = await api<{ x1: number; y1: number; x2: number; y2: number }>(
            `/api/devices/${encodeURIComponent(targetSerial)}/swipe`,
            {
              method: "POST",
              body: JSON.stringify({ nx1, ny1, nx2, ny2, duration_ms: 220 }),
            },
          );
          setTapHint(`滚轮滑动 (${res.x1},${res.y1})→(${res.x2},${res.y2})`);
          if (!activeStreamKeyRef.current) setTimeout(() => void refreshScreenOnce(), 400);
        }
      } catch {
        // ignore transient scroll error
      } finally {
        ws.busy = false;
      }
    };

    if (ws.timer) clearTimeout(ws.timer);
    ws.timer = setTimeout(() => {
      ws.timer = null;
      void flushWheel();
    }, 80);
  };

  const sendKey = async (key: string) => {
    if (!selectedSerial) {
      onNotify("请先连接并选择一台手机设备", "error");
      return;
    }
    const ws = streamSocketRef.current;
    if (scrcpyControlReadyRef.current && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "key", key }));
      setTriggeredKey(key);
      setTimeout(() => setTriggeredKey((cur) => (cur === key ? null : cur)), 200);
      return;
    }
    try {
      await api(`/api/devices/${encodeURIComponent(selectedSerial)}/keyevent`, {
        method: "POST",
        body: JSON.stringify({ key }),
      });
      setTriggeredKey(key);
      setTimeout(() => setTriggeredKey((cur) => (cur === key ? null : cur)), 200);
      if (!activeStreamKeyRef.current) setTimeout(() => void refreshScreenOnce(), 400);
    } catch (err) {
      onNotify(`按键发送失败: ${(err as Error).message}`, "error");
    }
  };

  const wakeDevice = async (wrapX?: number, wrapY?: number) => {
    const targetSerial = selectedSerial;
    if (!targetSerial || wakingScreen) return;
    if (wrapX !== undefined && wrapY !== undefined) {
      showTapPing(wrapX, wrapY);
    }
    setWakingScreen(true);
    setTapHint("正在唤醒亮屏…");
    try {
      const res = await api<{ status: string; screen_awake: boolean }>(
        `/api/devices/${encodeURIComponent(targetSerial)}/wake`,
        { method: "POST" },
      );
      if (selectedSerialRef.current !== targetSerial) return;
      const awake = Boolean(res.screen_awake);
      screenAwakeRef.current = awake;
      setScreenAwake(awake);
      if (res.screen_awake) {
        setTapHint("已唤醒亮屏");
      } else {
        setTapHint("已发送唤醒指令（如未亮屏可再点一次）");
      }
      if (!activeStreamKeyRef.current || !hasFrame) {
        setTimeout(() => void refreshScreenOnce(), 300);
      }
    } catch (err) {
      if (selectedSerialRef.current === targetSerial) {
        onNotify(`唤醒失败: ${(err as Error).message}`, "error");
      }
    } finally {
      if (selectedSerialRef.current === targetSerial) {
        setWakingScreen(false);
      }
    }
  };

  const selectedAlternatesKey =
    devices.find((d) => d.serial === selectedSerial)?.alternate_serials?.join(",") ?? "";

  useEffect(() => {
    if (!selectedSerial) {
      setPhoneIp("未查询");
      setPhoneIpUpdatedAt(null);
      return;
    }
    if (!ipBusyRef.current) {
      const cached = loadCachedPhoneIp(selectedSerial);
      setPhoneIp(cached?.ip || "未查询");
      setPhoneIpUpdatedAt(cached?.updatedAt ?? null);
    }
    let cancelled = false;
    const altQuery = selectedAlternatesKey
      ? `?alternates=${encodeURIComponent(selectedAlternatesKey)}`
      : "";
    void api<{ ip?: string; updated_at?: string | null }>(
      `/api/devices/${encodeURIComponent(selectedSerial)}/ip/latest${altQuery}`,
    )
      .then((res) => {
        if (cancelled || ipBusyRef.current || selectedSerialRef.current !== selectedSerial) return;
        const nextIp = (res.ip || "").trim();
        if (nextIp) {
          setPhoneIp(nextIp);
          setPhoneIpUpdatedAt(res.updated_at ?? null);
          saveCachedPhoneIp(selectedSerial, nextIp, res.updated_at ?? null);
        } else {
          setPhoneIp("未查询");
          setPhoneIpUpdatedAt(null);
          clearCachedPhoneIp(selectedSerial);
        }
      })
      .catch(() => {
        // keep cached IP if latest lookup transiently fails
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSerial, selectedAlternatesKey, ipSyncVersion, running]);

  const checkPhoneIp = async () => {
    const targetSerial = selectedSerial;
    if (!targetSerial) {
      onNotify("请先连接并选择设备", "error");
      return;
    }
    setIpBusy("check");
    setPhoneIp("查询中…");
    try {
      const res = await api<{ ip: string }>(`/api/devices/${encodeURIComponent(targetSerial)}/ip`);
      if (selectedSerialRef.current !== targetSerial) return;
      const now = new Date().toISOString();
      setPhoneIp(res.ip);
      setPhoneIpUpdatedAt(now);
      saveCachedPhoneIp(targetSerial, res.ip, now);
    } catch (err) {
      if (selectedSerialRef.current !== targetSerial) return;
      setPhoneIp("查询失败");
      onNotify(`IP 查询失败: ${(err as Error).message}`, "error");
    } finally {
      if (selectedSerialRef.current === targetSerial) {
        setIpBusy(null);
      }
    }
  };

  const rotatePhoneIp = async () => {
    const targetSerial = selectedSerial;
    if (!targetSerial) {
      onNotify("请先连接并选择设备", "error");
      return;
    }
    setIpBusy("rotate");
    setPhoneIp("切换中…");
    try {
      const res = await api<{ message: string; ip: string }>(
        `/api/devices/${encodeURIComponent(targetSerial)}/rotate-ip`,
        { method: "POST" },
      );
      if (selectedSerialRef.current !== targetSerial) return;
      const now = new Date().toISOString();
      setPhoneIp(res.ip);
      setPhoneIpUpdatedAt(now);
      saveCachedPhoneIp(targetSerial, res.ip, now);
      onNotify(`${res.message}（当前 IP: ${res.ip}）`, "success");
    } catch (err) {
      if (selectedSerialRef.current !== targetSerial) return;
      setPhoneIp("切换失败");
      onNotify(`切换失败（部分国产 ROM 限制非 Root 执行飞行模式命令）: ${(err as Error).message}`, "error");
    } finally {
      if (selectedSerialRef.current === targetSerial) {
        setIpBusy(null);
      }
    }
  };

  const isPresetSmooth = previewMaxSize === "720" && previewMaxFps === "30" && previewBitrate === "1500000";
  const isPresetBalanced = previewMaxSize === "900" && previewMaxFps === "60" && previewBitrate === "";
  const isPresetHd = previewMaxSize === "1080" && previewMaxFps === "60" && previewBitrate === "6000000";

  return (
    <aside className="hardware-bay" aria-label="实时手机镜像与硬件控制">
      <div className="bay-bar">
        <div className="bay-title-group">
          <span
            className={`bay-status-dot${running ? " is-running" : isDeviceOnline && autoRefresh && hasFrame ? " is-live" : ""}`}
            aria-hidden="true"
          />
          <h2 className="bay-title">手机画面</h2>
          {running && <span className="bay-running-pill">AI 接管中</span>}
        </div>
        <div className="bay-controls">
          <label className="check-dark">
            <input
              type="checkbox"
              id="autoRefresh"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            <span>实时画面</span>
          </label>
          <button
            type="button"
            id="toggleDisplaySettingsBtn"
            className={`bay-toggle-btn${displaySettingsOpen ? " is-active" : ""}`}
            aria-expanded={displaySettingsOpen}
            aria-controls="bayDisplaySettings"
            title={displaySettingsOpen ? "收起画质与诊断设置" : "展开画质与传输诊断设置"}
            onClick={() => setDisplaySettingsOpen((v) => !v)}
          >
            <span>画质</span>
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path
                d="M3 4.5L6 7.5L9 4.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="square"
              />
            </svg>
          </button>
        </div>
      </div>

      {displaySettingsOpen && (
        <div className="bay-settings-drawer" id="bayDisplaySettings">
          <div className="bay-preset-row" role="group" aria-label="画面预设">
            <span className="bay-settings-label">清晰度预设</span>
            <div className="bay-preset-group">
              <button
                type="button"
                className={`bay-preset-btn${isPresetSmooth ? " is-active" : ""}`}
                onClick={() => {
                  onChangePreviewMaxSize("720");
                  onChangePreviewMaxFps("30");
                  onChangePreviewBitrate("1500000");
                }}
              >
                流畅
              </button>
              <button
                type="button"
                className={`bay-preset-btn${isPresetBalanced ? " is-active" : ""}`}
                onClick={() => {
                  onChangePreviewMaxSize("900");
                  onChangePreviewMaxFps("60");
                  onChangePreviewBitrate("");
                }}
              >
                均衡
              </button>
              <button
                type="button"
                className={`bay-preset-btn${isPresetHd ? " is-active" : ""}`}
                onClick={() => {
                  onChangePreviewMaxSize("1080");
                  onChangePreviewMaxFps("60");
                  onChangePreviewBitrate("6000000");
                }}
              >
                高清
              </button>
            </div>
          </div>

          <div className="bay-custom-row">
            <select
              id="previewMaxSize"
              className="bay-select mono"
              aria-label="实时画面分辨率"
              title="实时画面分辨率 (scrcpy max_size)"
              value={previewMaxSize}
              onChange={(e) => onChangePreviewMaxSize(e.target.value)}
            >
              <option value="540">540p</option>
              <option value="720">720p</option>
              <option value="900">900p</option>
              <option value="1080">1080p</option>
              <option value="1440">1440p</option>
            </select>
            <select
              id="previewMaxFps"
              className="bay-select mono"
              aria-label="实时画面帧率"
              title="实时画面帧率 (max_fps)"
              value={previewMaxFps}
              onChange={(e) => onChangePreviewMaxFps(e.target.value)}
            >
              <option value="15">15fps</option>
              <option value="24">24fps</option>
              <option value="30">30fps</option>
              <option value="45">45fps</option>
              <option value="60">60fps</option>
            </select>
            <select
              id="previewBitrate"
              className="bay-select mono"
              aria-label="实时画面码率"
              title="视频编码码率 (video_bit_rate)"
              value={previewBitrate}
              onChange={(e) => onChangePreviewBitrate(e.target.value)}
            >
              <option value="">自动码率</option>
              <option value="1500000">1.5M</option>
              <option value="3000000">3M</option>
              <option value="6000000">6M</option>
            </select>
            <label className="check-dark" style={{ marginLeft: "auto" }}>
              <input
                type="checkbox"
                id="toggleTelemetryBtn"
                checked={showTelemetry}
                onChange={onToggleTelemetry}
              />
              <span>显示传输诊断</span>
            </label>
          </div>
        </div>
      )}

      <div className="bay-meta mono">
        <span id="stageDeviceBadge" className="bay-device-badge">
          {selectedSerial && (
            <span className={`bay-transport-tag${isWirelessDeviceSerial(selectedSerial) ? " is-wifi" : ""}`}>
              {isWirelessDeviceSerial(selectedSerial) ? "WIFI" : "USB"}
            </span>
          )}
          <span className="bay-device-serial">{selectedSerial ? selectedSerial : "等待设备接入"}</span>
        </span>
        <span id="tapCoordHint">{tapHint}</span>
      </div>

      <StreamTelemetryBar
        visible={Boolean(autoRefresh && isDeviceOnline)}
        showTelemetry={showTelemetry}
        telemetry={telemetry}
      />

      {autoRefresh &&
        selectedSerial &&
        isWirelessDeviceSerial(selectedSerial) &&
        wirelessJitterTip &&
        !dismissedUsbTipSerials[selectedSerial] && (
          <div className="bay-usb-tip" role="status">
            <span className="bay-usb-tip-text">无线 ADB 抖动较明显，建议插 USB 数据线或降低清晰度/码率</span>
            <div className="bay-usb-tip-actions">
              {(Number(previewMaxSize) > 720 || Number(previewMaxFps) > 30) && (
                <button
                  type="button"
                  className="bay-usb-tip-btn"
                  onClick={() => {
                    onChangePreviewMaxSize("720");
                    onChangePreviewMaxFps("30");
                  }}
                >
                  降为 720p/30fps
                </button>
              )}
              {previewBitrate !== "1500000" && (
                <button
                  type="button"
                  className="bay-usb-tip-btn"
                  onClick={() => onChangePreviewBitrate("1500000")}
                >
                  降为 1.5M
                </button>
              )}
              <button
                type="button"
                className="bay-usb-tip-close"
                aria-label="关闭无线卡顿提示"
                title="暂时关闭提示"
                onClick={() => setDismissedUsbTipSerials((prev) => ({ ...prev, [selectedSerial]: true }))}
              >
                ×
              </button>
            </div>
          </div>
        )}

      <div ref={wrapRef} className={`screen-viewport${running ? " is-running" : ""}`} id="screenWrap">
        <canvas
          ref={canvasRef}
          id="phoneScreen"
          role="img"
          aria-label="手机实时屏幕画面"
          style={{ display: hasFrame ? "block" : "none" }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => void finishGesture(e, false)}
          onPointerCancel={(e) => void finishGesture(e, true)}
          onWheel={handleWheel}
        />

        {isDeviceOnline && !screenAwake && (
          <button
            type="button"
            className="screen-sleep-overlay"
            id="screenWakeOverlay"
            aria-label="设备处于息屏状态，点击唤醒亮屏"
            aria-busy={wakingScreen ? "true" : undefined}
            onClick={(e) => {
              const wrap = wrapRef.current;
              if (wrap && (e.clientX > 0 || e.clientY > 0)) {
                const wrapRect = wrap.getBoundingClientRect();
                void wakeDevice(e.clientX - wrapRect.left, e.clientY - wrapRect.top);
              } else {
                void wakeDevice();
              }
            }}
          >
            <span className="screen-sleep-title screen-sleep-title-row">
              {wakingScreen && <span className="inline-spinner" aria-hidden="true" />}
              <span>{wakingScreen ? "正在唤醒亮屏…" : "设备处于息屏状态"}</span>
            </span>
            <span className="screen-sleep-sub">点击画面区域直接唤醒亮屏</span>
          </button>
        )}

        {!hasFrame && !(isDeviceOnline && !screenAwake) && (
          <div className="screen-empty" id="screenPlaceholder">
            {isDeviceOnline ? (
              <span className="inline-spinner inline-spinner-lg" aria-hidden="true" />
            ) : (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" aria-hidden="true">
                <rect x="6" y="2" width="12" height="20" />
                <line x1="12" y1="18" x2="12.01" y2="18" />
              </svg>
            )}
            <span>{isDeviceOnline ? "正在接收设备画面…" : "未检测到在线设备"}</span>
            <span className="screen-empty-sub">
              {isDeviceOnline
                ? "请稍候，正在建立屏幕画面传输通道。"
                : "优先建议插 USB 数据线并开启「USB 调试 (adb)」，或前往无线配对页面接入同局域网手机。"}
            </span>
            {!isDeviceOnline && (
              <div className="btn-group" style={{ justifyContent: "center" }}>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => onSwitchTab("devices")}>
                  配置无线 ADB
                </button>
                <a
                  href="/docs/guide/connect-device"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm bay-empty-doc-link"
                >
                  查看连接教程 ↗
                </a>
              </div>
            )}
          </div>
        )}

        <svg ref={dragSvgRef} className="drag-overlay" aria-hidden="true" style={{ display: "none" }}>
          <line
            ref={dragLineElRef}
            x1={0}
            y1={0}
            x2={0}
            y2={0}
            stroke="#78a9ff"
            strokeWidth="2.5"
            strokeDasharray="4 3"
            strokeLinecap="round"
          />
          <circle ref={dragStartCircleRef} cx={0} cy={0} r="4" fill="#78a9ff" />
          <circle ref={dragEndCircleRef} cx={0} cy={0} r="5" fill="#0052d9" stroke="#f4f4f4" strokeWidth="1.5" />
        </svg>

        {ipBusy !== null && (
          <div className="screen-ip-loading" role="status" aria-live="polite">
            <span className="inline-spinner" aria-hidden="true" />
            <span>{ipBusy === "rotate" ? "正在换 IP…" : "正在查 IP…"}</span>
          </div>
        )}

        {pings.map((p) => (
          <div key={p.id} className="tap-ping" aria-hidden="true" style={{ left: `${p.x}px`, top: `${p.y}px` }} />
        ))}
      </div>

      <div className="bay-keys" role="group" aria-label="Android 系统导航键">
        <button
          type="button"
          className={`bay-key-btn${triggeredKey === "KEYCODE_BACK" ? " is-triggered" : ""}`}
          onClick={() => void sendKey("KEYCODE_BACK")}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
          <span>返回</span>
        </button>
        <button
          type="button"
          className={`bay-key-btn${triggeredKey === "KEYCODE_HOME" ? " is-triggered" : ""}`}
          onClick={() => void sendKey("KEYCODE_HOME")}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="12" cy="12" r="8" />
          </svg>
          <span>主页</span>
        </button>
        <button
          type="button"
          className={`bay-key-btn${triggeredKey === "KEYCODE_APP_SWITCH" ? " is-triggered" : ""}`}
          onClick={() => void sendKey("KEYCODE_APP_SWITCH")}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <rect x="4" y="4" width="16" height="16" />
          </svg>
          <span>多任务</span>
        </button>
      </div>

      <div className="bay-ip-dock">
        <div className="bay-ip-readout">
          <span className="bay-ip-label">手机出口 IP</span>
          <span
            className="bay-ip-val mono"
            id="phoneIp"
            title={phoneIpUpdatedAt ? `上次查询/切换：${fmtTime(phoneIpUpdatedAt)}` : undefined}
          >
            {phoneIp}
          </span>
        </div>
        <div className="btn-group">
          <button
            type="button"
            className="shell-btn"
            id="checkIpBtn"
            disabled={ipBusy !== null}
            aria-busy={ipBusy === "check" ? "true" : undefined}
            onClick={() => void checkPhoneIp()}
          >
            {ipBusy === "check" && <span className="inline-spinner" aria-hidden="true" />}
            <span>查 IP</span>
          </button>
          <button
            type="button"
            className="shell-btn"
            id="rotateIpBtn"
            disabled={ipBusy !== null}
            aria-busy={ipBusy === "rotate" ? "true" : undefined}
            onClick={() => void rotatePhoneIp()}
            title="通过开关飞行模式尝试重连基站换 IP"
          >
            {ipBusy === "rotate" && <span className="inline-spinner" aria-hidden="true" />}
            <span>换 IP</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
