import { Elysia, t } from "elysia";

import { type ADBController, isMdnsAutoSerial, isWirelessSerial } from "../adb";
import type { AgentManager } from "../agent-manager";
import type { AppDatabase } from "../db";
import { encodeWsJpegPacket, encodeWsVideoPacket } from "../scrcpy-protocol";
import type { ScrcpyStreamManager, StreamOptions } from "../scrcpy-stream";
import { parseUiHierarchyXml } from "../ui-tree";
import { normCoordToPx, safeDecodeSerial, transcodePreviewJpeg } from "../utils";

const WS_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

function parseStreamOptions(query: Record<string, string | undefined> | undefined): StreamOptions | undefined {
  if (!query) return undefined;
  const maxSizeRaw = query.max_size !== undefined ? Number(query.max_size) : undefined;
  const fpsRaw = query.fps !== undefined ? Number(query.fps) : undefined;
  const bitRateRaw = query.bitrate !== undefined ? Number(query.bitrate) : undefined;
  const reuseExisting = query.reuse === "1";
  const hasSize = maxSizeRaw !== undefined && Number.isFinite(maxSizeRaw);
  const hasFps = fpsRaw !== undefined && Number.isFinite(fpsRaw);
  const hasBitRate = bitRateRaw !== undefined && Number.isFinite(bitRateRaw) && bitRateRaw > 0;
  if (!hasSize && !hasFps && !hasBitRate && !reuseExisting) return undefined;
  return {
    maxSize: hasSize ? maxSizeRaw : undefined,
    maxFps: hasFps ? fpsRaw : undefined,
    bitRate: hasBitRate ? bitRateRaw : undefined,
    reuseExisting: reuseExisting || undefined,
  };
}

export function createDeviceRoutes(
  adb: ADBController,
  db: AppDatabase,
  scrcpy: ScrcpyStreamManager,
  agentManager?: AgentManager,
) {
  type WsSubState = {
    serial: string;
    closed: boolean;
    streamReady: boolean;
    fallbackScreencap: boolean;
    waitingForKey: boolean;
    unsub: (() => void) | null;
    statsTimer: ReturnType<typeof setInterval> | null;
    wakeCheckTimer: ReturnType<typeof setTimeout> | null;
    wsWinFrames: number;
    wsWinBytes: number;
    wsDropped: number;
    checkingScreenState: boolean;
    lastScreenStateAt: number;
    lastScreenAwake: boolean | null;
    pushScreenState: ((force?: boolean) => Promise<void>) | null;
    onDispose?: () => void;
    telemetrySampleTick: number;
    lastClientTelemetry: {
      render_fps: number;
      decode_queue: number;
      decode_drops: number;
      codec: string;
      updated_at: number;
    } | null;
  };
  const wsSubs = new WeakMap<object, WsSubState>();
  const manuallyDisconnected = new Set<string>();
  const activeWsDisconnectors = new Map<string, Set<() => void>>();

  const isDeviceSessionOnline = async (serial: string): Promise<boolean> => {
    if (manuallyDisconnected.has(serial)) return false;
    if (typeof adb.isDeviceConnected === "function") {
      return adb.isDeviceConnected(serial);
    }
    return true;
  };

  const clearDisconnectedGroup = async (addr: string) => {
    manuallyDisconnected.delete(addr);
    if (typeof adb.listDevices === "function") {
      try {
        const list = await adb.listDevices();
        for (const d of list) {
          if (d.serial === addr || d.alternate_serials?.includes(addr)) {
            manuallyDisconnected.delete(d.serial);
            for (const alt of d.alternate_serials ?? []) {
              manuallyDisconnected.delete(alt);
            }
          }
        }
      } catch {
        // ignore lookup error
      }
    }
  };

  const getWsKey = (ws: { raw?: unknown }): object =>
    ws.raw && typeof ws.raw === "object" ? (ws.raw as object) : (ws as object);
  const disposeWsSub = (wsKey: object) => {
    const subState = wsSubs.get(wsKey);
    if (!subState) return;
    subState.closed = true;
    if (subState.statsTimer) {
      clearInterval(subState.statsTimer);
      subState.statsTimer = null;
    }
    if (subState.wakeCheckTimer) {
      clearTimeout(subState.wakeCheckTimer);
      subState.wakeCheckTimer = null;
    }
    subState.unsub?.();
    subState.unsub = null;
    subState.onDispose?.();
    subState.onDispose = undefined;
    wsSubs.delete(wsKey);
  };

  return new Elysia()
    .get("/api/devices", async () => {
      const rawDevices = await adb.listDevices();
      const presentSerials = new Set<string>();
      for (const d of rawDevices) {
        presentSerials.add(d.serial);
        for (const alt of d.alternate_serials ?? []) {
          presentSerials.add(alt);
        }
      }
      for (const s of [...manuallyDisconnected]) {
        if (!presentSerials.has(s)) {
          manuallyDisconnected.delete(s);
        }
      }
      const devices = rawDevices.map((d) => {
        const blocked =
          manuallyDisconnected.has(d.serial) ||
          (d.alternate_serials?.some((alt) => manuallyDisconnected.has(alt)) ?? false);
        return blocked ? { ...d, state: "disconnected" } : d;
      });
      for (const d of devices) {
        db.upsertDevice({
          serial: d.serial,
          address: isWirelessSerial(d.serial) ? d.serial : undefined,
          model: d.model,
          connection_type: isWirelessSerial(d.serial) ? "wireless" : "usb",
          last_status: d.state,
        });
      }
      return { devices };
    })
    .get("/api/devices/mdns", async () => {
      const services = await adb.listMdnsServices();
      return { services };
    })
    .post(
      "/api/devices/pair",
      async ({ body }) => {
        try {
          const message = await adb.pairWireless(body.address, body.code);
          db.upsertDevice({
            serial: body.address.trim(),
            pair_address: body.address.trim(),
            connection_type: "wireless",
            paired: true,
            last_status: "paired",
          });
          return { message };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          db.upsertDevice({
            serial: body.address.trim(),
            pair_address: body.address.trim(),
            connection_type: "wireless",
            last_status: "pair_failed",
            last_error: msg,
          });
          throw err;
        }
      },
      { body: t.Object({ address: t.String(), code: t.String() }) },
    )
    .post(
      "/api/devices/connect",
      async ({ body }) => {
        const addr = body.address.trim();
        try {
          const message = await adb.connectWireless(addr);
          await clearDisconnectedGroup(addr);
          db.upsertDevice({
            serial: addr,
            address: addr,
            connection_type: "wireless",
            paired: true,
            last_status: "connected",
          });
          return { message };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          db.upsertDevice({
            serial: addr,
            address: addr,
            connection_type: "wireless",
            last_status: "connect_failed",
            last_error: msg,
          });
          throw err;
        }
      },
      { body: t.Object({ address: t.String() }) },
    )
    .post(
      "/api/devices/reconnect",
      async ({ body }) => {
        const addr = body.address.trim();
        await clearDisconnectedGroup(addr);
        if (!isMdnsAutoSerial(addr) && isWirelessSerial(addr)) {
          const alreadyOnline =
            typeof adb.isDeviceConnected === "function" ? await adb.isDeviceConnected(addr) : false;
          if (!alreadyOnline) {
            const msg = await adb.connectWireless(addr);
            db.upsertDevice({
              serial: addr,
              address: addr,
              connection_type: "wireless",
              paired: true,
              last_status: "connected",
            });
            return { message: msg };
          }
        }
        db.upsertDevice({
          serial: addr,
          address: isWirelessSerial(addr) ? addr : undefined,
          connection_type: isWirelessSerial(addr) ? "wireless" : "usb",
          last_status: "connected",
        });
        return { message: `已重新接入 ${addr}` };
      },
      { body: t.Object({ address: t.String() }) },
    )
    .post(
      "/api/devices/disconnect",
      async ({ body }) => {
        const addr = body.address.trim();
        const extraWirelessTargets: string[] = [];
        if (typeof adb.listDevices === "function") {
          try {
            const currentDevices = await adb.listDevices();
            const match = currentDevices.find(
              (d) => d.serial === addr || d.alternate_serials?.includes(addr),
            );
            if (match) {
              for (const candidate of [match.serial, ...(match.alternate_serials ?? [])]) {
                if (candidate !== addr && isWirelessSerial(candidate)) {
                  extraWirelessTargets.push(candidate);
                }
              }
            }
          } catch {
            // ignore device lookup errors before disconnect
          }
        }
        const targets = [addr, ...extraWirelessTargets];
        for (const target of targets) {
          manuallyDisconnected.add(target);
          const wsClosers = activeWsDisconnectors.get(target);
          if (wsClosers) {
            for (const closeFn of [...wsClosers]) {
              closeFn();
            }
          }
          agentManager?.stop(target);
          await scrcpy.stopStream(target);
          scrcpy.clearDeviceFallbacks?.(target);
        }
        let message = await adb.disconnect(addr);
        for (const extra of extraWirelessTargets) {
          if (!isMdnsAutoSerial(extra)) {
            await adb.disconnect(extra).catch(() => {});
          }
        }
        const hasMdnsTransport =
          isMdnsAutoSerial(addr) || extraWirelessTargets.some((extra) => isMdnsAutoSerial(extra));
        if (hasMdnsTransport) {
          message = `已在工作台断开并停止监控 ${addr}（底层 ADB mDNS 由手机「无线调试」托管，可点击「重新接入」恢复）`;
        }
        db.upsertDevice({
          serial: addr,
          address: addr,
          connection_type: isWirelessSerial(addr) ? "wireless" : "usb",
          last_status: "disconnected",
        });
        return { message, still_connected: hasMdnsTransport };
      },
      { body: t.Object({ address: t.String() }) },
    )
    .get("/api/devices/:serial/stream", async ({ params, query }) => {
      const serial = safeDecodeSerial(params.serial);
      const useScrcpy = query.stream !== "0";
      const streamOpts = parseStreamOptions(query);
      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let closed = false;

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const pushJpeg = (jpeg: Buffer) => {
            if (closed) return;
            try {
              const header = encoder.encode(
                `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
              );
              const tail = encoder.encode("\r\n");
              const packet = new Uint8Array(header.length + jpeg.length + tail.length);
              packet.set(header, 0);
              packet.set(jpeg, header.length);
              packet.set(tail, header.length + jpeg.length);
              controller.enqueue(packet);
            } catch {
              closed = true;
              unsubscribe?.();
            }
          };

          try {
            if (!(await isDeviceSessionOnline(serial))) {
              closed = true;
              try {
                controller.close();
              } catch {
                // ignore
              }
              return;
            }
            const unsub = await scrcpy.subscribeFrames(
              serial,
              (bytes, source) => {
                if (closed) return;
                if (source === "scrcpy") {
                  pushJpeg(bytes);
                  return;
                }
                void transcodePreviewJpeg(bytes, streamOpts?.maxSize).then(pushJpeg).catch(() => {});
              },
              () => {
                if (!closed) {
                  closed = true;
                  try {
                    controller.close();
                  } catch {
                    // ignore
                  }
                }
              },
              useScrcpy,
              streamOpts,
            );
            if (closed) {
              unsub();
            } else {
              unsubscribe = unsub;
            }
          } catch {
            closed = true;
            try {
              controller.close();
            } catch {
              // ignore
            }
          }
        },
        cancel() {
          closed = true;
          unsubscribe?.();
          unsubscribe = null;
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "multipart/x-mixed-replace; boundary=frame",
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Connection: "keep-alive",
        },
      });
    })
    .ws("/ws/devices/:serial/screen", {
      async open(ws) {
        const serial = safeDecodeSerial(ws.data.params.serial);
        const useScrcpy = ws.data.query?.stream !== "0";
        const wantVideoPacket = useScrcpy && ws.data.query?.codec === "h264";
        const streamOpts = parseStreamOptions(ws.data.query);
        const subState: WsSubState = {
          serial,
          closed: false,
          streamReady: false,
          fallbackScreencap: false,
          waitingForKey: false,
          unsub: null as (() => void) | null,
          statsTimer: null as ReturnType<typeof setInterval> | null,
          wakeCheckTimer: null as ReturnType<typeof setTimeout> | null,
          wsWinFrames: 0,
          wsWinBytes: 0,
          wsDropped: 0,
          checkingScreenState: false,
          lastScreenStateAt: 0,
          lastScreenAwake: null as boolean | null,
          pushScreenState: null as ((force?: boolean) => Promise<void>) | null,
          telemetrySampleTick: 0,
          lastClientTelemetry: null,
        };
        const screenProbeIntervalMs = isWirelessSerial(serial) ? 5000 : 2500;
        const wsKey = getWsKey(ws);
        wsSubs.set(wsKey, subState);

        const pushScreenState = async (force = false) => {
          if (subState.closed || subState.checkingScreenState) return;
          subState.checkingScreenState = true;
          try {
            const awake = await adb.isScreenAwake(serial);
            if (subState.closed) return;
            subState.lastScreenStateAt = Date.now();
            const changed = subState.lastScreenAwake !== awake;
            subState.lastScreenAwake = awake;
            if (force || changed) {
              try {
                ws.send(JSON.stringify({ type: "screen_state", awake }));
              } catch {
                // ignore
              }
            }
          } catch {
            // ignore transient adb probe failure
          } finally {
            subState.checkingScreenState = false;
          }
        };
        subState.pushScreenState = pushScreenState;

        const getBufferedAmount = () => {
          const raw = ws.raw as unknown as { getBufferedAmount?: () => number };
          return raw.getBufferedAmount?.() ?? 0;
        };

        const sendBinary = (buf: Buffer, critical = false, maxBuffered = WS_MAX_BUFFERED_BYTES): boolean => {
          if (subState.closed) return false;
          if (!critical && getBufferedAmount() > maxBuffered) {
            subState.wsDropped++;
            return false;
          }
          try {
            ws.raw.sendBinary(buf);
            subState.wsWinFrames++;
            subState.wsWinBytes += buf.length;
            return true;
          } catch {
            disposeWsSub(wsKey);
            return false;
          }
        };

        const sendControlStatus = (ready = scrcpy.hasControl(serial)) => {
          if (subState.closed) return;
          try {
            ws.send(JSON.stringify({ type: "control_status", ready }));
          } catch {
            // ignore
          }
        };

        const closeAsDisconnected = () => {
          if (subState.closed) return;
          try {
            ws.send(JSON.stringify({ type: "device_disconnected", serial }));
          } catch {
            // ignore
          }
          disposeWsSub(wsKey);
          void scrcpy.stopStream(serial);
          try {
            ws.close();
          } catch {
            // ignore
          }
        };

        let closers = activeWsDisconnectors.get(serial);
        if (!closers) {
          closers = new Set();
          activeWsDisconnectors.set(serial, closers);
        }
        closers.add(closeAsDisconnected);
        const origUnsubCleanup = () => {
          const set = activeWsDisconnectors.get(serial);
          set?.delete(closeAsDisconnected);
          if (set && set.size === 0) activeWsDisconnectors.delete(serial);
        };
        subState.onDispose = origUnsubCleanup;

        if (!(await isDeviceSessionOnline(serial))) {
          origUnsubCleanup();
          closeAsDisconnected();
          return;
        }
        if (subState.closed) {
          origUnsubCleanup();
          return;
        }

        subState.statsTimer = setInterval(() => {
          if (subState.closed) return;
          const sockStats = scrcpy.getStreamStats(serial);
          const now = Date.now();
          const probeInterval =
            sockStats && sockStats.sock_fps > 0 && subState.lastScreenAwake === true ? 8000 : screenProbeIntervalMs;
          const checkDisconnectInterval = sockStats ? probeInterval : 2000;
          if (!subState.checkingScreenState && now - subState.lastScreenStateAt >= checkDisconnectInterval) {
            subState.checkingScreenState = true;
            void isDeviceSessionOnline(serial)
              .then((online) => {
                if (subState.closed) return;
                if (!online) {
                  origUnsubCleanup();
                  closeAsDisconnected();
                  return;
                }
                subState.checkingScreenState = false;
                if (now - subState.lastScreenStateAt >= probeInterval) {
                  void pushScreenState(false);
                }
              })
              .catch(() => {
                subState.checkingScreenState = false;
              });
          } else if (now - subState.lastScreenStateAt >= probeInterval) {
            void pushScreenState(false);
          }
          if (subState.wsWinBytes > 0) {
            try {
              db.addUsage(serial, { ws_bytes: subState.wsWinBytes, stream_secs: 1 });
            } catch {
              // ignore transient db write error
            }
          }
          const wsFps = subState.wsWinFrames;
          const wsKbps = Math.round(subState.wsWinBytes / 1024);
          const wsBufferedKb = Math.round(getBufferedAmount() / 1024);
          subState.wsWinFrames = 0;
          subState.wsWinBytes = 0;
          subState.telemetrySampleTick++;
          if (sockStats && sockStats.sock_packets > 0 && subState.telemetrySampleTick % 5 === 0) {
            const clientTel =
              subState.lastClientTelemetry && now - subState.lastClientTelemetry.updated_at < 10_000
                ? subState.lastClientTelemetry
                : null;
            try {
              db.recordStreamTelemetry({
                serial,
                tunnel_mode: sockStats.tunnel_mode,
                mode: sockStats.mode,
                resolution: sockStats.width > 0 && sockStats.height > 0 ? `${sockStats.width}x${sockStats.height}` : "",
                sock_fps: sockStats.sock_fps,
                sock_kbps: sockStats.sock_kbps,
                sock_avg_gap_ms: sockStats.sock_avg_gap_ms,
                sock_max_gap_ms: sockStats.sock_max_gap_ms,
                ws_fps: wsFps,
                ws_kbps: wsKbps,
                ws_dropped: subState.wsDropped,
                ws_buffered_kb: wsBufferedKb,
                render_fps: clientTel?.render_fps ?? wsFps,
                decode_queue: clientTel?.decode_queue ?? 0,
                decode_drops: clientTel?.decode_drops ?? 0,
                codec: clientTel?.codec || (sockStats.mode === "framed" ? "h264" : "mjpeg"),
                ffmpeg_active: sockStats.ffmpeg_active,
              });
            } catch {
              // ignore transient db write error
            }
          }
          const fallbackMode = !subState.streamReady && !subState.fallbackScreencap ? "connecting" : "screencap";
          try {
            ws.send(
              JSON.stringify({
                type: "stats",
                ws_fps: wsFps,
                ws_kbps: wsKbps,
                ws_dropped: subState.wsDropped,
                ws_buffered_kb: wsBufferedKb,
                ...(subState.lastScreenAwake !== null ? { screen_awake: subState.lastScreenAwake } : {}),
                ...(sockStats ?? {
                  tunnel_mode: "none",
                  mode: fallbackMode,
                  control_ready: false,
                  width: 0,
                  height: 0,
                  sock_fps: 0,
                  sock_kbps: 0,
                  sock_avg_gap_ms: 0,
                  sock_max_gap_ms: 0,
                  sock_packets: 0,
                  total_sock_bytes: 0,
                  last_sock_gap_ms: 0,
                  last_out_gap_ms: 0,
                  ffmpeg_active: false,
                }),
              }),
            );
          } catch {
            // ignore
          }
        }, 1000);
        void pushScreenState(true);

        const handleStreamClosed = () => {
          if (subState.closed) return;
          void (async () => {
            const online = await isDeviceSessionOnline(serial);
            if (subState.closed) return;
            if (!online) {
              origUnsubCleanup();
              closeAsDisconnected();
              return;
            }
            origUnsubCleanup();
            disposeWsSub(wsKey);
            try {
              ws.close();
            } catch {
              // ignore
            }
          })();
        };

        try {
          let unsub: (() => void) | null = null;
          if (wantVideoPacket) {
            unsub = await scrcpy.subscribeVideoPackets(
              serial,
              (ev) => {
                const { isConfig, isKey } = ev.packet;
                if (isConfig) {
                  sendBinary(encodeWsVideoPacket(ev.packet, ev.width, ev.height, ev.isHevc), true);
                  return;
                }
                if (subState.waitingForKey && !isKey) {
                  subState.wsDropped++;
                  return;
                }
                const maxBuf = ev.isReplay
                  ? WS_MAX_BUFFERED_BYTES * 2
                  : isKey
                    ? WS_MAX_BUFFERED_BYTES * 2
                    : WS_MAX_BUFFERED_BYTES;
                const sent = sendBinary(
                  encodeWsVideoPacket(ev.packet, ev.width, ev.height, ev.isHevc),
                  false,
                  maxBuf,
                );
                subState.waitingForKey = !sent;
              },
              handleStreamClosed,
              streamOpts,
              (ready) => sendControlStatus(ready),
            );
          }

          if (!unsub) {
            unsub = await scrcpy.subscribeFrames(
              serial,
              (bytes, source) => {
                if (subState.closed) return;
                if (source === "scrcpy") {
                  subState.fallbackScreencap = false;
                  sendBinary(wantVideoPacket ? encodeWsJpegPacket(bytes) : bytes);
                  return;
                }
                subState.fallbackScreencap = true;
                void transcodePreviewJpeg(bytes, streamOpts?.maxSize)
                  .then((jpeg) => sendBinary(wantVideoPacket ? encodeWsJpegPacket(jpeg) : jpeg))
                  .catch(() => {});
              },
              handleStreamClosed,
              useScrcpy,
              streamOpts,
            );
          }

          if (subState.closed) {
            unsub();
          } else {
            subState.streamReady = true;
            subState.unsub = unsub;
            sendControlStatus();
          }
        } catch {
          disposeWsSub(wsKey);
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      },
      message(ws, rawMsg) {
        const subState = wsSubs.get(getWsKey(ws));
        if (!subState || subState.closed || !subState.serial) return;
        type WsControlMsg = {
          type?: string;
          action?: string;
          nx?: number;
          ny?: number;
          nx1?: number;
          ny1?: number;
          nx2?: number;
          ny2?: number;
          duration_ms?: number;
          w?: number;
          h?: number;
          key?: string;
          render_fps?: number;
          decode_queue?: number;
          decode_drops?: number;
          codec?: string;
        };
        let payload: WsControlMsg | null = null;
        if (typeof rawMsg === "string") {
          try {
            payload = JSON.parse(rawMsg) as WsControlMsg;
          } catch {
            return;
          }
        } else if (rawMsg && typeof rawMsg === "object") {
          payload = rawMsg as WsControlMsg;
        }
        if (!payload) return;

        const scheduleWakeCheck = () => {
          if (subState.wakeCheckTimer) clearTimeout(subState.wakeCheckTimer);
          subState.wakeCheckTimer = setTimeout(() => {
            subState.wakeCheckTimer = null;
            void subState.pushScreenState?.(true);
          }, 350);
        };

        if (payload.type === "touch") {
          const action = payload.action;
          const nx = Number(payload.nx);
          const ny = Number(payload.ny);
          const w = Number(payload.w);
          const h = Number(payload.h);
          if (
            (action === "down" || action === "move" || action === "up") &&
            Number.isFinite(nx) &&
            Number.isFinite(ny)
          ) {
            if (action === "down" && subState.lastScreenAwake === false) {
              void adb.keyevent(subState.serial, "KEYCODE_WAKEUP").catch(() => {});
              scheduleWakeCheck();
              return;
            }
            const ok = scrcpy.injectTouch(subState.serial, {
              action,
              nx: Math.min(1, Math.max(0, nx)),
              ny: Math.min(1, Math.max(0, ny)),
              w: Number.isFinite(w) && w > 0 ? w : undefined,
              h: Number.isFinite(h) && h > 0 ? h : undefined,
            });
            if (!ok) {
              try {
                ws.send(JSON.stringify({ type: "control_status", ready: false }));
              } catch {
                // ignore
              }
            }
          }
        } else if (payload.type === "swipe") {
          const nx1 = Number(payload.nx1);
          const ny1 = Number(payload.ny1);
          const nx2 = Number(payload.nx2);
          const ny2 = Number(payload.ny2);
          const durationMs = Number(payload.duration_ms);
          const w = Number(payload.w);
          const h = Number(payload.h);
          if (
            Number.isFinite(nx1) &&
            Number.isFinite(ny1) &&
            Number.isFinite(nx2) &&
            Number.isFinite(ny2)
          ) {
            const cNx1 = Math.min(1, Math.max(0, nx1));
            const cNy1 = Math.min(1, Math.max(0, ny1));
            const cNx2 = Math.min(1, Math.max(0, nx2));
            const cNy2 = Math.min(1, Math.max(0, ny2));
            const dur = Number.isFinite(durationMs) ? Math.min(3000, Math.max(50, Math.round(durationMs))) : 200;
            void scrcpy
              .injectSwipe(subState.serial, {
                nx1: cNx1,
                ny1: cNy1,
                nx2: cNx2,
                ny2: cNy2,
                durationMs: dur,
                w: Number.isFinite(w) && w > 0 ? w : undefined,
                h: Number.isFinite(h) && h > 0 ? h : undefined,
              })
              .then(async (ok) => {
                if (ok || subState.closed) return;
                try {
                  ws.send(JSON.stringify({ type: "control_status", ready: false }));
                } catch {
                  // ignore
                }
                const { width, height } = await adb.getScreenSize(subState.serial);
                const p1 = normCoordToPx(cNx1, cNy1, width, height);
                const p2 = normCoordToPx(cNx2, cNy2, width, height);
                await adb.swipe(subState.serial, p1.x, p1.y, p2.x, p2.y, dur);
              })
              .catch(() => {});
          }
        } else if (payload.type === "key" && typeof payload.key === "string") {
          const ok = payload.key === "KEYCODE_WAKEUP" ? false : scrcpy.injectKeycode(subState.serial, payload.key);
          if (!ok) {
            if (payload.key !== "KEYCODE_WAKEUP") {
              try {
                ws.send(JSON.stringify({ type: "control_status", ready: false }));
              } catch {
                // ignore
              }
            }
            void adb.keyevent(subState.serial, payload.key).catch(() => {});
          }
          if (payload.key === "KEYCODE_WAKEUP") {
            scheduleWakeCheck();
          }
        } else if (payload.type === "client_telemetry") {
          const rf = Number(payload.render_fps);
          const dq = Number(payload.decode_queue);
          const dd = Number(payload.decode_drops);
          subState.lastClientTelemetry = {
            render_fps: Number.isFinite(rf) && rf >= 0 ? Math.round(rf * 10) / 10 : 0,
            decode_queue: Number.isFinite(dq) && dq >= 0 ? Math.round(dq) : 0,
            decode_drops: Number.isFinite(dd) && dd >= 0 ? Math.round(dd) : 0,
            codec: typeof payload.codec === "string" ? payload.codec.slice(0, 32) : "",
            updated_at: Date.now(),
          };
        }
      },
      close(ws) {
        disposeWsSub(getWsKey(ws));
      },
    })
    .get("/api/devices/:serial/screenshot", async ({ params, query }) => {
      const serial = safeDecodeSerial(params.serial);
      const useScrcpy = query.stream !== "0";
      const streamOpts = parseStreamOptions(query);
      const frame = await scrcpy.captureFrame(serial, useScrcpy, streamOpts);
      let jpeg: Buffer;
      if (frame.source === "scrcpy") {
        jpeg = frame.bytes;
      } else {
        try {
          jpeg = await transcodePreviewJpeg(frame.bytes, streamOpts?.maxSize);
        } catch {
          const retryBytes = await adb.screenshotBytes(serial);
          jpeg = await transcodePreviewJpeg(retryBytes, streamOpts?.maxSize);
        }
      }
      return new Response(new Uint8Array(jpeg), {
        headers: {
          "Content-Type": "image/jpeg",
          "X-Capture-Source": frame.source,
          "Cache-Control": "no-store",
        },
      });
    })
    .get("/api/devices/:serial/ui-tree", async ({ params }) => {
      const serial = safeDecodeSerial(params.serial);
      const [{ width, height }, xml] = await Promise.all([
        adb.getScreenSize(serial),
        adb.dumpUiHierarchyXml(serial),
      ]);
      const nodes = xml ? parseUiHierarchyXml(xml, width, height) : [];
      return { width, height, count: nodes.length, nodes };
    })
    .get("/api/devices/:serial/adb-keyboard", async ({ params }) => {
      return adb.checkAdbKeyboard(safeDecodeSerial(params.serial));
    })
    .get("/api/devices/:serial/preflight", async ({ params }) => {
      return adb.runPreflight(safeDecodeSerial(params.serial));
    })
    .get("/api/devices/:serial/screen-state", async ({ params }) => {
      const serial = safeDecodeSerial(params.serial);
      const screenAwake = await adb.isScreenAwake(serial);
      return { screen_awake: screenAwake };
    })
    .post("/api/devices/:serial/wake", async ({ params }) => {
      const serial = safeDecodeSerial(params.serial);
      await adb.keyevent(serial, "KEYCODE_WAKEUP");
      let screenAwake = false;
      for (let i = 0; i < 4; i++) {
        await Bun.sleep(160);
        screenAwake = await adb.isScreenAwake(serial);
        if (screenAwake) break;
      }
      return { status: "ok", screen_awake: screenAwake };
    })
    .post("/api/devices/:serial/adb-keyboard/ensure", async ({ params }) => {
      return adb.ensureAdbKeyboard(safeDecodeSerial(params.serial));
    })
    .post(
      "/api/devices/:serial/tap",
      async ({ params, body }) => {
        const serial = safeDecodeSerial(params.serial);
        const [{ width, height }, screenAwake] = await Promise.all([
          adb.getScreenSize(serial),
          adb.isScreenAwake(serial),
        ]);
        const pt = normCoordToPx(body.nx, body.ny, width, height);
        if (!screenAwake) {
          await adb.keyevent(serial, "KEYCODE_WAKEUP");
          return { ...pt, woke: true };
        }
        if (scrcpy.injectTouch(serial, { action: "down", nx: body.nx, ny: body.ny })) {
          await Bun.sleep(25);
          scrcpy.injectTouch(serial, { action: "up", nx: body.nx, ny: body.ny });
          return pt;
        }
        await adb.tap(serial, pt.x, pt.y);
        return pt;
      },
      {
        body: t.Object({
          nx: t.Number({ minimum: 0, maximum: 1 }),
          ny: t.Number({ minimum: 0, maximum: 1 }),
        }),
      },
    )
    .post(
      "/api/devices/:serial/long-press",
      async ({ params, body }) => {
        const serial = safeDecodeSerial(params.serial);
        const { width, height } = await adb.getScreenSize(serial);
        const pt = normCoordToPx(body.nx, body.ny, width, height);
        const durationMs = Math.round(body.duration_ms ?? 700);
        await adb.longPress(serial, pt.x, pt.y, durationMs);
        return { ...pt, duration_ms: durationMs };
      },
      {
        body: t.Object({
          nx: t.Number({ minimum: 0, maximum: 1 }),
          ny: t.Number({ minimum: 0, maximum: 1 }),
          duration_ms: t.Optional(t.Number({ minimum: 200, maximum: 3000 })),
        }),
      },
    )
    .post(
      "/api/devices/:serial/swipe",
      async ({ params, body }) => {
        const serial = safeDecodeSerial(params.serial);
        const { width, height } = await adb.getScreenSize(serial);
        const p1 = normCoordToPx(body.nx1, body.ny1, width, height);
        const p2 = normCoordToPx(body.nx2, body.ny2, width, height);
        const durationMs = Math.round(body.duration_ms ?? 300);
        await adb.swipe(serial, p1.x, p1.y, p2.x, p2.y, durationMs);
        return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, duration_ms: durationMs };
      },
      {
        body: t.Object({
          nx1: t.Number({ minimum: 0, maximum: 1 }),
          ny1: t.Number({ minimum: 0, maximum: 1 }),
          nx2: t.Number({ minimum: 0, maximum: 1 }),
          ny2: t.Number({ minimum: 0, maximum: 1 }),
          duration_ms: t.Optional(t.Number({ minimum: 50, maximum: 3000 })),
        }),
      },
    )
    .post(
      "/api/devices/:serial/keyevent",
      async ({ params, body, set }) => {
        const allowed = new Set(["KEYCODE_HOME", "KEYCODE_BACK", "KEYCODE_APP_SWITCH", "KEYCODE_WAKEUP"]);
        if (!allowed.has(body.key)) {
          set.status = 400;
          return { detail: `不支持的按键: ${body.key}` };
        }
        const serial = safeDecodeSerial(params.serial);
        if (body.key === "KEYCODE_WAKEUP" || !scrcpy.injectKeycode(serial, body.key)) {
          await adb.keyevent(serial, body.key);
        }
        return { status: "ok" };
      },
      { body: t.Object({ key: t.String() }) },
    )
    .get("/api/devices/:serial/users", async ({ params }) => {
      const serial = safeDecodeSerial(params.serial);
      const users = await adb.listUsers(serial);
      return { users };
    })
    .get("/api/devices/:serial/ip/latest", ({ params, query }) => {
      const serial = safeDecodeSerial(params.serial);
      const rawAlts = typeof query.alternates === "string" ? query.alternates : "";
      const alternates = rawAlts
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const latest = db.getLatestIpLog([serial, ...alternates]);
      return {
        ip: latest?.ip ?? "",
        updated_at: latest?.created_at ?? null,
        action: latest?.action ?? null,
      };
    })
    .get("/api/devices/:serial/ip", async ({ params }) => {
      const serial = safeDecodeSerial(params.serial);
      const ip = await adb.getPhonePublicIp(serial);
      db.addIpLog(serial, ip, "check");
      return { ip };
    })
    .post("/api/devices/:serial/rotate-ip", async ({ params }) => {
      const serial = safeDecodeSerial(params.serial);
      try {
        const message = await adb.toggleAirplaneMode(serial);
        let ip = "未知（请稍后点“查当前IP”确认）";
        try {
          ip = await adb.getPhonePublicIp(serial);
        } catch {
          // ignore
        }
        db.addIpLog(serial, ip, "rotate_ok", message);
        return { message, ip };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        db.addIpLog(serial, "", "rotate_fail", msg);
        throw err;
      }
    });
}
