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
}: MultiDeviceWallProps) {
  if (!visible) return null;
  const onlineDevices = devices.filter((d) => d.state === "device");

  return (
    <div className="device-wall-section" id="multiDeviceWall">
      <div className="section-band-head">
        <h2 className="section-band-title">{`多机实时同屏监控 (${onlineDevices.length} 台在线)`}</h2>
        <span className="field-hint">
          副屏采用低带宽 MJPEG 缩略流（540p/15fps），主控设备复用当前高清流；点击「设为主控」可切回控制台精调
        </span>
      </div>
      {!onlineDevices.length ? (
        <div className="notice-box">暂无在线设备可同屏预览，请先连接至少一台 Android 手机。</div>
      ) : (
        <div className="device-wall-grid">
          {onlineDevices.map((d) => {
            const run = runsBySerial?.[d.serial];
            const isSelected = d.serial === selectedSerial;
            const streamSrc = `/api/devices/${encodeURIComponent(d.serial)}/stream?stream=1&max_size=540&fps=15&reuse=1`;
            return (
              <div key={d.serial} className={`device-wall-card${isSelected ? " is-selected" : ""}`}>
                <div className="device-wall-head">
                  <div className="device-wall-title">
                    <span className="mono cell-ellipsis" title={d.serial}>
                      {d.serial}
                    </span>
                    <span className="device-wall-model">{d.model || "Android"}</span>
                  </div>
                  {run?.waiting_confirm ? (
                    <span className="ev-tag confirm_required">待确认</span>
                  ) : run?.running ? (
                    <span className="ev-tag step">{`#${run.total_steps} 步`}</span>
                  ) : (
                    <span className="ev-tag finished">在线</span>
                  )}
                </div>

                <div className="device-wall-screen">
                  <img src={streamSrc} alt={`设备 ${d.serial} 实时画面`} loading="lazy" />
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
