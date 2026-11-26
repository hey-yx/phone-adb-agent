import { memo } from "react";

export interface StreamTelemetryState {
  tunnelMode: string;
  mode: string;
  sockFps: number;
  sockKbps: number;
  sockAvgGapMs: number;
  sockMaxGapMs: number;
  sockPackets: number;
  wsFps: number;
  wsKbps: number;
  wsDropped: number;
  wsBufferedKb: number;
  renderFps: number;
  decodeQueue: number;
  decodeDrops: number;
  codec: string;
  ffmpegActive: boolean;
}

export const EMPTY_TELEMETRY: StreamTelemetryState = {
  tunnelMode: "-",
  mode: "-",
  sockFps: 0,
  sockKbps: 0,
  sockAvgGapMs: 0,
  sockMaxGapMs: 0,
  sockPackets: 0,
  wsFps: 0,
  wsKbps: 0,
  wsDropped: 0,
  wsBufferedKb: 0,
  renderFps: 0,
  decodeQueue: 0,
  decodeDrops: 0,
  codec: "-",
  ffmpegActive: false,
};

interface StreamTelemetryBarProps {
  visible: boolean;
  showTelemetry: boolean;
  telemetry: StreamTelemetryState;
}

export const StreamTelemetryBar = memo(function StreamTelemetryBar({
  visible,
  showTelemetry,
  telemetry,
}: StreamTelemetryBarProps) {
  if (!visible) return null;
  return (
    <div
      className={`bay-telemetry-wrap${showTelemetry ? " is-open" : ""}`}
      id="streamTelemetry"
      aria-hidden={!showTelemetry}
      aria-label="Socket 与传输监控指标"
    >
      <div className="bay-telemetry-inner">
        <div className="bay-telemetry mono">
          <div className={`bay-telemetry-row${telemetry.sockMaxGapMs >= 180 ? " is-warn" : ""}`}>
            <span>
              TCP <strong>{telemetry.tunnelMode}/{telemetry.mode}</strong> ·{" "}
              <strong>{telemetry.sockFps}</strong> p/s · <strong>{telemetry.sockKbps}</strong> KB/s
            </span>
            <span>
              gap <strong>{telemetry.sockAvgGapMs}/{telemetry.sockMaxGapMs}ms</strong>
            </span>
          </div>
          <div
            className={`bay-telemetry-row${telemetry.wsDropped > 0 || telemetry.decodeQueue > 2 ? " is-warn" : ""}`}
          >
            <span>
              WS <strong>{telemetry.wsFps}</strong> f/s · drop <strong>{telemetry.wsDropped}</strong> · buf{" "}
              <strong>{telemetry.wsBufferedKb}KB</strong>
            </span>
            <span>
              <strong>{telemetry.codec}</strong> · <strong>{telemetry.renderFps}</strong> fps · q
              <strong>{telemetry.decodeQueue}</strong>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
});
