import { EVENT_LABELS } from "../api/client";
import type { AgentEvent } from "../types";

interface TraceRowProps {
  ev: AgentEvent;
  animate?: boolean;
}

export function TraceRow({ ev, animate = false }: TraceRowProps) {
  const evType = ev.type || "status";
  let stepText = "0";
  if (ev.round && ev.total_rounds !== 1) {
    const rs = ev.round_step ? `/${ev.round_step}` : "";
    stepText = ev.step > 0 ? `R${ev.round}${rs} (#${ev.step})` : `R${ev.round}`;
  } else {
    stepText = ev.step > 0 ? `#${ev.step}` : "0";
  }

  return (
    <tr className={`row-${evType}${animate ? " is-entering" : ""}`}>
      <td className="tabular mono">{stepText}</td>
      <td>
        <span className={`ev-tag ${evType}`}>{EVENT_LABELS[evType] || evType}</span>
      </td>
      <td className="mono">{ev.action || "—"}</td>
      <td>
        <div className="trace-time mono tabular">
          {typeof ev.elapsed_sec === "number" ? `${ev.elapsed_sec}s` : "—"}
        </div>
        {ev.coords && (
          <div className="trace-coords mono tabular">
            {`(${ev.coords.x ?? ""}, ${ev.coords.y ?? ""})`}
          </div>
        )}
      </td>
      <td>
        <div>{ev.message || ""}</div>
        {ev.collected && (() => {
          const c = ev.collected as Record<string, unknown>;
          const skip = new Set(["app_package", "tags", "comments"]);
          const title = String(c.title ?? c["标题"] ?? "").trim();
          const author = String(c.author ?? c["作者"] ?? c["作者昵称"] ?? "").trim();
          const content = String(c.content ?? c["正文"] ?? c["正文内容"] ?? c["发帖正文"] ?? "").trim();
          const base = [title ? `《${title}》` : "", author ? `@${author}` : "", content ? content.slice(0, 80) : ""].filter(
            Boolean,
          );
          const summary =
            base.join(" ") ||
            Object.entries(c)
              .filter(([k, v]) => !skip.has(k) && v !== undefined && v !== null && String(v).trim() !== "")
              .slice(0, 3)
              .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(",") : typeof v === "object" ? JSON.stringify(v) : String(v)}`)
              .join(" · ");
          return summary ? <div className="trace-thought">{`采集：${summary}`}</div> : null;
        })()}
        {ev.thought && <div className="trace-thought">{`推理：${ev.thought}`}</div>}
        {ev.metrics && (
          <div className="trace-thought mono tabular">
            {`模型 ${(ev.metrics.vlm_ms / 1000).toFixed(2)}s · 取帧 ${ev.metrics.capture_ms}ms · 控件树 ${ev.metrics.ui_tree_ms}ms · 动作 ${ev.metrics.action_ms}ms`}
          </div>
        )}
      </td>
    </tr>
  );
}
