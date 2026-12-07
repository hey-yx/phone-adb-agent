import { useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { api } from "../api/client";
import type { DeviceInfo, DeviceRunSummary, TabId } from "../types";

interface MultiDeviceWallProps {
  visible: boolean;
  devices: DeviceInfo[];
  selectedSerial: string;
  runsBySerial?: Record<string, DeviceRunSummary>;
  onSelectDevice: (serial: string) => void;
  onSwitchTab: (tab: TabId) => void;
  onStopDevice: (serial: string) => Promise<void>;
  onConfirmDevice: (serial: string, approved: boolean) => Promise<void>;
  onNotify?: (message: string, type?: "info" | "success" | "error") => void;
}

interface WallGesture {
  serial: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startBoxX: number;
  startBoxY: number;
  curBoxX: number;
  curBoxY: number;
  nx1: number;
  ny1: number;
  startTime: number;
  moved: boolean;
}

interface WallPing {
  id: number;
  serial: string;
  nx: number;
  ny: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Compute normalized [0, 1] coordinates within the actual rendered image rect
 * inside an `object-fit: contain` `<img>` element.
 */
function getContainedImageCoords(
  clientX: number,
  clientY: number,
  screenEl: HTMLElement,
  imgEl: HTMLImageElement | null,
): { nx: number; ny: number; boxX: number; boxY: number } | null {
  const screenRect = screenEl.getBoundingClientRect();
  if (!screenRect.width || !screenRect.height) return null;

  let contentLeft = screenRect.left;
  let contentTop = screenRect.top;
  let contentWidth = screenRect.width;
  let contentHeight = screenRect.height;

  if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    const imgRect = imgEl.getBoundingClientRect();
    const boxRatio = imgRect.width / imgRect.height;
    const natRatio = imgEl.naturalWidth / imgEl.naturalHeight;
    if (natRatio > boxRatio) {
      contentWidth = imgRect.width;
      contentHeight = imgRect.width / natRatio;
      contentLeft = imgRect.left;
      contentTop = imgRect.top + (imgRect.height - contentHeight) / 2;
    } else {
      contentHeight = imgRect.height;
      contentWidth = imgRect.height * natRatio;
      contentTop = imgRect.top;
      contentLeft = imgRect.left + (imgRect.width - contentWidth) / 2;
    }
  }

  const nx = clamp01((clientX - contentLeft) / Math.max(1, contentWidth));
  const ny = clamp01((clientY - contentTop) / Math.max(1, contentHeight));
  const boxX = Math.max(0, Math.min(screenRect.width, clientX - screenRect.left));
  const boxY = Math.max(0, Math.min(screenRect.height, clientY - screenRect.top));
  return { nx, ny, boxX, boxY };
}

export function MultiDeviceWall({
  visible,
  devices,
  selectedSerial,
  runsBySerial,
  onSelectDevice,
  onSwitchTab,
  onStopDevice,
  onConfirmDevice,
  onNotify,
}: MultiDeviceWallProps) {
  const [syncControl, setSyncControl] = useState(false);
  const [excludedSyncSerials, setExcludedSyncSerials] = useState<Record<string, boolean>>({});
  const [activeGesture, setActiveGesture] = useState<WallGesture | null>(null);
  const [pings, setPings] = useState<WallPing[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const gestureRef = useRef<WallGesture | null>(null);
  const imgRefs = useRef<Record<string, HTMLImageElement | null>>({});
  const screenRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastWheelAtRef = useRef<Record<string, number>>({});
  const pingIdRef = useRef(0);

  if (!visible) return null;

  const onlineDevices = devices.filter((d) => d.state === "device");
  const syncedSerials = onlineDevices
    .filter((d) => !excludedSyncSerials[d.serial])
    .map((d) => d.serial);

  const resolveTargetSerials = (sourceSerial: string): string[] => {
    if (!syncControl) return [sourceSerial];
    return Array.from(new Set([sourceSerial, ...syncedSerials]));
  };

  const spawnPings = (targets: string[], nx: number, ny: number) => {
    const created: WallPing[] = targets.map((serial) => {
      pingIdRef.current += 1;
      return { id: pingIdRef.current, serial, nx, ny };
    });
    const ids = new Set(created.map((p) => p.id));
    setPings((prev) => [...prev, ...created]);
    setTimeout(() => {
      setPings((prev) => prev.filter((p) => !ids.has(p.id)));
    }, 260);
  };

  const dispatchToTargets = async (
    targets: string[],
    actionLabel: string,
    fn: (serial: string) => Promise<unknown>,
  ) => {
    const results = await Promise.allSettled(targets.map((s) => fn(s)));
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed.length > 0 && onNotify) {
      const msg = failed[0]?.reason instanceof Error ? failed[0].reason.message : "未知错误";
      onNotify(`${actionLabel}失败 (${failed.length}/${targets.length}): ${msg}`, "error");
    }
  };

  const handleScreenPointerDown = (serial: string, e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || gestureRef.current) return;
    const screenEl = screenRefs.current[serial];
    if (!screenEl) return;
    const coords = getContainedImageCoords(e.clientX, e.clientY, screenEl, imgRefs.current[serial] ?? null);
    if (!coords) return;

    try {
      screenEl.setPointerCapture(e.pointerId);
    } catch {
      // ignore pointer capture failures
    }

    const g: WallGesture = {
      serial,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBoxX: coords.boxX,
      startBoxY: coords.boxY,
      curBoxX: coords.boxX,
      curBoxY: coords.boxY,
      nx1: coords.nx,
      ny1: coords.ny,
      startTime: performance.now(),
      moved: false,
    };
    gestureRef.current = g;
    setActiveGesture(g);
  };

  const handleScreenPointerMove = (serial: string, e: PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g || g.serial !== serial || g.pointerId !== e.pointerId) return;
    const screenEl = screenRefs.current[serial];
    if (!screenEl) return;
    const coords = getContainedImageCoords(e.clientX, e.clientY, screenEl, imgRefs.current[serial] ?? null);
    if (!coords) return;

    const dist = Math.hypot(e.clientX - g.startClientX, e.clientY - g.startClientY);
    const updated: WallGesture = {
      ...g,
      curBoxX: coords.boxX,
      curBoxY: coords.boxY,
      moved: g.moved || dist >= 6,
    };
    gestureRef.current = updated;
    if (updated.moved) {
      setActiveGesture(updated);
    }
  };

  const finishScreenGesture = (serial: string, e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gestureRef.current;
    if (!g || g.serial !== serial || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;
    setActiveGesture(null);

    const screenEl = screenRefs.current[serial];
    if (screenEl?.hasPointerCapture(e.pointerId)) {
      try {
        screenEl.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (cancelled || !screenEl) return;

    const coords = getContainedImageCoords(e.clientX, e.clientY, screenEl, imgRefs.current[serial] ?? null);
    const nx2 = coords?.nx ?? g.nx1;
    const ny2 = coords?.ny ?? g.ny1;
    const dist = Math.hypot(e.clientX - g.startClientX, e.clientY - g.startClientY);
    const elapsed = performance.now() - g.startTime;
    const targets = resolveTargetSerials(serial);

    if (dist >= 6) {
      const durationMs = Math.max(120, Math.min(800, Math.round(elapsed)));
      void dispatchToTargets(targets, "同屏滑动", (target) =>
        api(`/api/devices/${encodeURIComponent(target)}/swipe`, {
          method: "POST",
          body: JSON.stringify({
            nx1: g.nx1,
            ny1: g.ny1,
            nx2,
            ny2,
            duration_ms: durationMs,
          }),
        }),
      );
      return;
    }

    spawnPings(targets, g.nx1, g.ny1);
    if (elapsed >= 550) {
      const durationMs = Math.max(550, Math.min(2000, Math.round(elapsed)));
      void dispatchToTargets(targets, "同屏长按", (target) =>
        api(`/api/devices/${encodeURIComponent(target)}/long-press`, {
          method: "POST",
          body: JSON.stringify({ nx: g.nx1, ny: g.ny1, duration_ms: durationMs }),
        }),
      );
      return;
    }

    void dispatchToTargets(targets, "同屏点击", (target) =>
      api(`/api/devices/${encodeURIComponent(target)}/tap`, {
        method: "POST",
        body: JSON.stringify({ nx: g.nx1, ny: g.ny1 }),
      }),
    );
  };

  const handleScreenWheel = (serial: string, e: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) < 4) return;
    e.preventDefault();
    const now = performance.now();
    if (now - (lastWheelAtRef.current[serial] ?? 0) < 160) return;
    lastWheelAtRef.current[serial] = now;

    const screenEl = screenRefs.current[serial];
    if (!screenEl) return;
    const coords = getContainedImageCoords(e.clientX, e.clientY, screenEl, imgRefs.current[serial] ?? null);
    const nx = coords?.nx ?? 0.5;
    const ny = coords?.ny ?? 0.5;
    const dy = e.deltaY > 0 ? -0.18 : 0.18;
    const ny2 = clamp01(ny + dy);
    if (Math.abs(ny2 - ny) < 0.02) return;

    const targets = resolveTargetSerials(serial);
    void dispatchToTargets(targets, "同屏滚轮", (target) =>
      api(`/api/devices/${encodeURIComponent(target)}/swipe`, {
        method: "POST",
        body: JSON.stringify({ nx1: nx, ny1: ny, nx2: nx, ny2, duration_ms: 220 }),
      }),
    );
  };

  const sendCardKey = async (serial: string, key: string) => {
    const targets = resolveTargetSerials(serial);
    const id = `${serial}:${key}`;
    setBusyKey(id);
    try {
      await dispatchToTargets(targets, "按键控制", (target) =>
        api(`/api/devices/${encodeURIComponent(target)}/keyevent`, {
          method: "POST",
          body: JSON.stringify({ key }),
        }),
      );
    } finally {
      setBusyKey((cur) => (cur === id ? null : cur));
    }
  };

  const toggleAllSync = (checked: boolean) => {
    if (checked) {
      setExcludedSyncSerials({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const d of onlineDevices) {
      next[d.serial] = true;
    }
    setExcludedSyncSerials(next);
  };

  return (
    <div className="device-wall-section" id="multiDeviceWall">
      <div className="section-band-head">
        <div className="device-wall-header-left">
          <h2 className="section-band-title">{`多机实时同屏直控 (${onlineDevices.length} 台在线)`}</h2>
          <span className="field-hint">
            支持在每张手机画面上直接点击、拖拽滑动、长按与滚轮操作；副屏采用 540p/15fps 低带宽流
          </span>
        </div>

        {onlineDevices.length > 0 && (
          <div className="device-wall-toolbar">
            <label className="device-wall-sync-toggle">
              <input
                type="checkbox"
                checked={syncControl}
                onChange={(e) => setSyncControl(e.target.checked)}
              />
              <span>同步群控</span>
              {syncControl && (
                <span className="ev-tag step">{`${syncedSerials.length}/${onlineDevices.length} 台`}</span>
              )}
            </label>
            {syncControl && onlineDevices.length > 1 && (
              <div className="btn-group">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => toggleAllSync(true)}>
                  全选
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => toggleAllSync(false)}>
                  全不选
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {onlineDevices.length === 1 && (
        <div className="field-hint">
          当前仅连接 1 台手机，你可以直接点击下方画面测试点滑与按键控制；接入更多 USB / Type-C 手机后即可同页群控。
        </div>
      )}

      {!onlineDevices.length ? (
        <div className="notice-box">暂无在线设备可同屏控制，请先通过 USB / Type-C 或无线调试连接至少一台 Android 手机。</div>
      ) : (
        <div className="device-wall-grid">
          {onlineDevices.map((d) => {
            const run = runsBySerial?.[d.serial];
            const isSelected = d.serial === selectedSerial;
            const isSyncTarget = syncControl && !excludedSyncSerials[d.serial];
            const streamSrc = `/api/devices/${encodeURIComponent(d.serial)}/stream?stream=1&max_size=540&fps=15&reuse=1`;
            const cardGesture = activeGesture && activeGesture.serial === d.serial && activeGesture.moved ? activeGesture : null;
            const cardPings = pings.filter((p) => p.serial === d.serial);

            return (
              <div
                key={d.serial}
                className={`device-wall-card${isSelected ? " is-selected" : ""}${isSyncTarget ? " is-sync-target" : ""}`}
              >
                <div className="device-wall-head">
                  <div className="device-wall-title">
                    <span className="mono cell-ellipsis" title={d.serial}>
                      {d.serial}
                    </span>
                    <span className="device-wall-model">{d.model || "Android"}</span>
                  </div>
                  <div className="device-wall-head-right">
                    {syncControl && (
                      <label className="device-wall-sync-check" title="勾选后将接收同步群控操作">
                        <input
                          type="checkbox"
                          checked={!excludedSyncSerials[d.serial]}
                          onChange={(e) =>
                            setExcludedSyncSerials((prev) => ({
                              ...prev,
                              [d.serial]: !e.target.checked,
                            }))
                          }
                        />
                        <span>群控</span>
                      </label>
                    )}
                    {run?.waiting_confirm ? (
                      <span className="ev-tag confirm_required">待确认</span>
                    ) : run?.running ? (
                      <span className="ev-tag step">{`#${run.total_steps} 步`}</span>
                    ) : (
                      <span className="ev-tag finished">在线</span>
                    )}
                  </div>
                </div>

                <div
                  ref={(el) => {
                    screenRefs.current[d.serial] = el;
                  }}
                  className="device-wall-screen is-interactive"
                  title="点击 / 拖拽滑动 / 长按 / 滚轮直接控制手机"
                  onPointerDown={(e) => handleScreenPointerDown(d.serial, e)}
                  onPointerMove={(e) => handleScreenPointerMove(d.serial, e)}
                  onPointerUp={(e) => finishScreenGesture(d.serial, e, false)}
                  onPointerCancel={(e) => finishScreenGesture(d.serial, e, true)}
                  onWheel={(e) => handleScreenWheel(d.serial, e)}
                >
                  <img
                    ref={(el) => {
                      imgRefs.current[d.serial] = el;
                    }}
                    src={streamSrc}
                    alt={`设备 ${d.serial} 实时画面`}
                    loading="lazy"
                    draggable={false}
                  />
                  {cardGesture && (
                    <svg className="device-wall-drag-svg" aria-hidden="true">
                      <line
                        x1={cardGesture.startBoxX}
                        y1={cardGesture.startBoxY}
                        x2={cardGesture.curBoxX}
                        y2={cardGesture.curBoxY}
                      />
                      <circle cx={cardGesture.startBoxX} cy={cardGesture.startBoxY} r={4} />
                      <circle cx={cardGesture.curBoxX} cy={cardGesture.curBoxY} r={4} />
                    </svg>
                  )}
                  {cardPings.map((p) => (
                    <div
                      key={p.id}
                      className="tap-ping"
                      aria-hidden="true"
                      style={{ left: `${p.nx * 100}%`, top: `${p.ny * 100}%` }}
                    />
                  ))}
                </div>

                <div className="device-wall-keys" role="group" aria-label={`设备 ${d.serial} 快捷按键`}>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    disabled={busyKey === `${d.serial}:KEYCODE_BACK`}
                    onClick={() => void sendCardKey(d.serial, "KEYCODE_BACK")}
                    title="返回"
                  >
                    返回
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    disabled={busyKey === `${d.serial}:KEYCODE_HOME`}
                    onClick={() => void sendCardKey(d.serial, "KEYCODE_HOME")}
                    title="回到桌面"
                  >
                    桌面
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    disabled={busyKey === `${d.serial}:KEYCODE_APP_SWITCH`}
                    onClick={() => void sendCardKey(d.serial, "KEYCODE_APP_SWITCH")}
                    title="多任务"
                  >
                    多任务
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    disabled={busyKey === `${d.serial}:KEYCODE_WAKEUP`}
                    onClick={() => void sendCardKey(d.serial, "KEYCODE_WAKEUP")}
                    title="唤醒屏幕"
                  >
                    亮屏
                  </button>
                </div>

                <div className="device-wall-actions">
                  <button
                    type="button"
                    className={`btn btn-sm ${isSelected ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => {
                      onSelectDevice(d.serial);
                      onSwitchTab("console");
                    }}
                  >
                    {isSelected ? "主控中" : "设为主控"}
                  </button>
                  {run?.waiting_confirm ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-attention"
                        onClick={() => void onConfirmDevice(d.serial, true)}
                      >
                        允许
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-outline"
                        onClick={() => void onConfirmDevice(d.serial, false)}
                      >
                        中断
                      </button>
                    </>
                  ) : run?.running ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-outline"
                      onClick={() => void onStopDevice(d.serial)}
                    >
                      停止
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
