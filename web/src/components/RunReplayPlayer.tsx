import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GestureSegment, RunTraceFile } from "../types";

interface RunReplayPlayerProps {
  runId: number;
  recordingAvailable?: boolean;
  traceAvailable?: boolean;
}

const TRAIL_WINDOW_MS = 1200;

function interpolatePoint(g: GestureSegment, traceMs: number): { nx: number; ny: number } | null {
  const pts = g.points;
  if (pts.length === 0) return null;
  if (traceMs <= pts[0]!.t_ms) return { nx: pts[0]!.nx, ny: pts[0]!.ny };
  const last = pts[pts.length - 1]!;
  if (traceMs >= last.t_ms) return { nx: last.nx, ny: last.ny };

  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1]!;
    const curr = pts[i]!;
    if (traceMs <= curr.t_ms) {
      const span = Math.max(1, curr.t_ms - prev.t_ms);
      const ratio = (traceMs - prev.t_ms) / span;
      return {
        nx: prev.nx + (curr.nx - prev.nx) * ratio,
        ny: prev.ny + (curr.ny - prev.ny) * ratio,
      };
    }
  }
  return { nx: last.nx, ny: last.ny };
}

export function RunReplayPlayer({ runId, recordingAvailable, traceAvailable }: RunReplayPlayerProps) {
  const [trace, setTrace] = useState<RunTraceFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [showOverlay, setShowOverlay] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentMs, setCurrentMs] = useState(0);
  const [expanded, setExpanded] = useState(true);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setTrace(null);
    setCurrentMs(0);
    if (!recordingAvailable && !traceAvailable) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/history/runs/${runId}/trace`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { available?: boolean; trace?: RunTraceFile | null } | null) => {
        if (!cancelled) {
          setTrace(data?.available && data.trace ? data.trace : null);
        }
      })
      .catch(() => {
        if (!cancelled) setTrace(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runId, recordingAvailable, traceAvailable]);

  const videoUrl = recordingAvailable ? `/api/history/runs/${runId}/video` : "";

  const drawOverlay = useCallback(
    (traceTimeMs: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      if (!showOverlay || !trace) return;

      for (const g of trace.gestures) {
        if (traceTimeMs < g.t_start_ms || traceTimeMs > g.t_end_ms + TRAIL_WINDOW_MS) {
          continue;
        }
        const isActive = traceTimeMs <= g.t_end_ms;
        const fade = isActive
          ? 1
          : Math.max(0, 1 - (traceTimeMs - g.t_end_ms) / TRAIL_WINDOW_MS);

        const visiblePts = g.points.filter((p) => p.t_ms <= traceTimeMs);
        if (visiblePts.length >= 2) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(visiblePts[0]!.nx * rect.width, visiblePts[0]!.ny * rect.height);
          for (let i = 1; i < visiblePts.length; i++) {
            ctx.lineTo(visiblePts[i]!.nx * rect.width, visiblePts[i]!.ny * rect.height);
          }
          ctx.strokeStyle = `rgba(255, 86, 48, ${0.85 * fade})`;
          ctx.lineWidth = 3;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.stroke();
          ctx.restore();
        }

        const anchor = isActive
          ? interpolatePoint(g, traceTimeMs)
          : g.points.length > 0
            ? g.points[g.points.length - 1]!
            : null;
        if (anchor) {
          const cx = anchor.nx * rect.width;
          const cy = anchor.ny * rect.height;
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, isActive ? 14 : 10, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 86, 48, ${0.24 * fade})`;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = `rgba(255, 86, 48, ${0.95 * fade})`;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 255, 255, ${0.95 * fade})`;
          ctx.fill();
          ctx.restore();
        }
      }

      const activeStep = [...trace.steps].reverse().find((s) => s.t_ms <= traceTimeMs);
      if (activeStep) {
        const label = `R${activeStep.round} · S${activeStep.step}${activeStep.action ? ` · ${activeStep.action}` : ""}`;
        ctx.save();
        ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
        const textW = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
        ctx.beginPath();
        ctx.roundRect(8, 8, textW + 14, 22, 6);
        ctx.fill();
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(label, 15, 23);
        ctx.restore();
      }
    },
    [showOverlay, trace],
  );

  useEffect(() => {
    if (!expanded) return;
    const video = videoRef.current;
    if (!video) return;

    let rafId = 0;
    const syncFromVideo = () => {
      const offset = trace?.video_offset_ms ?? 0;
      const traceMs = video.currentTime * 1000 + offset;
      setCurrentMs(traceMs);
      drawOverlay(traceMs);
      if (!video.paused && !video.ended) {
        rafId = requestAnimationFrame(syncFromVideo);
      }
    };

    const onPlay = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncFromVideo);
    };
    const onSync = () => syncFromVideo();

    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onSync);
    video.addEventListener("seeked", onSync);
    video.addEventListener("timeupdate", onSync);
    video.addEventListener("loadedmetadata", onSync);

    syncFromVideo();
    return () => {
      cancelAnimationFrame(rafId);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onSync);
      video.removeEventListener("seeked", onSync);
      video.removeEventListener("timeupdate", onSync);
      video.removeEventListener("loadedmetadata", onSync);
    };
  }, [drawOverlay, trace, recordingAvailable, expanded]);

  useEffect(() => {
    if (!expanded || (recordingAvailable && videoRef.current)) return;
    drawOverlay(currentMs);
  }, [drawOverlay, currentMs, expanded, recordingAvailable]);

  useEffect(() => {
    if (expanded && videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, expanded]);

  const jumpToGesture = (g: GestureSegment) => {
    const offset = trace?.video_offset_ms ?? 0;
    const targetTraceMs = Math.max(0, g.t_start_ms - 250);
    if (videoRef.current && recordingAvailable) {
      videoRef.current.currentTime = Math.max(0, (targetTraceMs - offset) / 1000);
    } else {
      setCurrentMs(g.t_start_ms);
      drawOverlay(g.t_start_ms);
    }
  };

  const swipeSummary = useMemo(() => {
    if (!trace) return null;
    const swipes = trace.gestures.filter((g) => g.action === "swipe" || g.points.length > 2);
    const avgSwipeMs =
      swipes.length > 0
        ? Math.round(swipes.reduce((acc, g) => acc + Math.max(0, g.t_end_ms - g.t_start_ms), 0) / swipes.length)
        : 0;
    const totalPoints = trace.gestures.reduce((acc, g) => acc + g.points.length, 0);
    return { totalGestures: trace.gestures.length, swipesCount: swipes.length, avgSwipeMs, totalPoints };
  }, [trace]);

  if (!recordingAvailable && !traceAvailable) {
    return null;
  }

  return (
    <div className="run-replay-box">
      <div className={`run-replay-head${expanded ? " is-expanded" : ""}`}>
        <div className="run-replay-title-group">
          <strong className="run-replay-title">屏幕操作实时回放</strong>
          {swipeSummary && (
            <span className="mono tabular run-replay-meta">
              {`手势 ${swipeSummary.totalGestures} 次 · 采样点 ${swipeSummary.totalPoints}${
                swipeSummary.swipesCount > 0 ? ` · 均滑 ${swipeSummary.avgSwipeMs}ms` : ""
              }`}
            </span>
          )}
        </div>
        <div className="run-replay-controls">
          {expanded && (
            <>
              <label className="run-replay-toggle">
                <input
                  type="checkbox"
                  checked={showOverlay}
                  onChange={(e) => setShowOverlay(e.target.checked)}
                />
                叠加触控轨迹
              </label>
              {recordingAvailable && (
                <select
                  className="select run-replay-rate"
                  value={playbackRate}
                  onChange={(e) => setPlaybackRate(Number(e.target.value))}
                  aria-label="回放倍速"
                >
                  <option value={0.5}>0.5x</option>
                  <option value={1}>1.0x</option>
                  <option value={1.5}>1.5x</option>
                  <option value={2}>2.0x</option>
                </select>
              )}
            </>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "收起" : "展开回放"}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="run-replay-body">
          <div
            className="run-replay-stage"
            style={{
              aspectRatio: trace && trace.width > 0 && trace.height > 0 ? `${trace.width} / ${trace.height}` : "9 / 19",
            }}
          >
            {recordingAvailable ? (
              <video
                ref={videoRef}
                src={videoUrl}
                controls
                playsInline
                preload="metadata"
                style={{ width: "100%", height: "100%", display: "block", objectFit: "contain" }}
              />
            ) : (
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--fg-on-shell-muted)",
                  fontSize: 12,
                  padding: 12,
                  textAlign: "center",
                }}
              >
                {loading ? "正在加载轨迹..." : "无视频流，仅展示触控轨迹画布"}
              </div>
            )}
            <canvas
              ref={canvasRef}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                pointerEvents: "none",
              }}
            />
          </div>

          <div className="run-replay-timeline">
            {!recordingAvailable && trace && trace.duration_ms > 0 && (
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="mono tabular run-replay-meta">
                  {`${(currentMs / 1000).toFixed(1)}s / ${(trace.duration_ms / 1000).toFixed(1)}s`}
                </span>
                <input
                  type="range"
                  min={0}
                  max={trace.duration_ms}
                  value={Math.min(trace.duration_ms, Math.round(currentMs))}
                  onChange={(e) => {
                    const ms = Number(e.target.value);
                    setCurrentMs(ms);
                    drawOverlay(ms);
                  }}
                  style={{ flex: 1 }}
                />
              </div>
            )}

            <div className="run-replay-hint">
              点击下方手势节点可跳转对应时间点，配合 0.5x 慢放可检查滑动减速与抬手停顿：
            </div>

            <div className="run-replay-chips">
              {trace && trace.gestures.length > 0 ? (
                trace.gestures.map((g) => {
                  const dur = Math.max(0, g.t_end_ms - g.t_start_ms);
                  const isNow = currentMs >= g.t_start_ms && currentMs <= g.t_end_ms + 300;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      className={`btn btn-sm ${isNow ? "btn-primary" : "btn-ghost"}`}
                      onClick={() => jumpToGesture(g)}
                    >
                      {`#${g.id} ${g.action} · ${dur}ms (${g.points.length}点)`}
                    </button>
                  );
                })
              ) : (
                <span className="run-replay-hint">
                  {loading ? "正在加载手势轨迹..." : "本次任务暂无触控手势记录"}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
