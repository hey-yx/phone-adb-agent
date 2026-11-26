import type { KeyboardEvent } from "react";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator";
import type { DeviceInfo, DeviceRunSummary, LoopMode, ResolvedTheme, TabId, ThemeMode } from "../types";

interface ShellHeaderProps {
  activeTab: TabId;
  onSwitchTab: (tab: TabId) => void;
  devices: DeviceInfo[];
  collectedTotal: number;
  selectedSerial: string;
  onSelectDevice: (serial: string) => void;
  onRefreshDevices: () => void;
  refreshingDevices: boolean;
  running: boolean;
  waitingConfirm: boolean;
  loopMode: LoopMode;
  currentRound: number;
  targetRounds: number;
  currentStep: number;
  runsBySerial?: Record<string, DeviceRunSummary>;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onChangeThemeMode: (mode: ThemeMode) => void;
}

const TABS: Array<{ id: TabId; domId: string; panelId: string; label: string }> = [
  { id: "console", domId: "tabConsole", panelId: "panelConsole", label: "控制台" },
  { id: "devices", domId: "tabDevices", panelId: "panelDevices", label: "设备管理" },
  { id: "settings", domId: "tabSettings", panelId: "panelSettings", label: "模型安全" },
  { id: "history", domId: "tabHistory", panelId: "panelHistory", label: "历史模板" },
  { id: "collected", domId: "tabCollected", panelId: "panelCollected", label: "采集数据" },
];

export function ShellHeader({
  activeTab,
  onSwitchTab,
  devices,
  collectedTotal,
  selectedSerial,
  onSelectDevice,
  onRefreshDevices,
  refreshingDevices,
  running,
  waitingConfirm,
  loopMode,
  currentRound,
  targetRounds,
  currentStep,
  runsBySerial,
  themeMode,
  resolvedTheme,
  onChangeThemeMode,
}: ShellHeaderProps) {
  const { listRef, indicatorRef, itemRefs } = useSlidingIndicator<TabId>(activeTab, true, [
    devices.length,
    collectedTotal,
  ]);
  const allRunValues = runsBySerial ? Object.values(runsBySerial) : [];
  const activeRunCount = runsBySerial ? allRunValues.filter((r) => r.running).length : running ? 1 : 0;
  const bgWaitingCount = runsBySerial
    ? allRunValues.filter((r) => r.waiting_confirm && r.serial !== selectedSerial).length
    : 0;

  const handleTabsKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const next = TABS[nextIdx]!;
    onSwitchTab(next.id);
    itemRefs.current[next.id]?.focus();
  };

  let statusClass = "shell-status tabular";
  let statusText = "空闲";
  if (waitingConfirm) {
    statusClass += " confirm";
    statusText = "需人工确认";
  } else if (bgWaitingCount > 0) {
    statusClass += " confirm";
    statusText = `后台待确认 (${bgWaitingCount} 台)`;
  } else if (running) {
    statusClass += " running";
    const rLabel =
      loopMode !== "once"
        ? targetRounds === 0
          ? `第 ${currentRound} 轮 / `
          : `第 ${currentRound}/${targetRounds} 轮 / `
        : "";
    statusText = activeRunCount > 1 ? `运行中 (${activeRunCount} 台)：${rLabel}${currentStep} 步` : `运行中：${rLabel}${currentStep} 步`;
  } else if (activeRunCount > 0) {
    statusClass += " running";
    statusText = `后台运行中 (${activeRunCount} 台)`;
  }

  return (
    <header className="bx-shell">
      <div className="bx-shell-inner">
        <div className="bx-shell-left">
          <div className="bx-brand">
            <span className="bx-brand-mark" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="square">
                <rect x="6" y="2" width="12" height="20" />
                <line x1="12" y1="18" x2="12.01" y2="18" />
              </svg>
            </span>
            <span>Phone ADB Agent</span>
          </div>

          <nav ref={listRef} className="bx-shell-tabs" role="tablist" aria-label="工作台视图切换" onKeyDown={handleTabsKeyDown}>
            <span ref={indicatorRef} className="bx-tab-indicator" aria-hidden="true" />
            {TABS.map((t) => (
              <button
                key={t.id}
                ref={(el) => {
                  itemRefs.current[t.id] = el;
                }}
                type="button"
                className="bx-shell-tab"
                role="tab"
                id={t.domId}
                tabIndex={activeTab === t.id ? 0 : -1}
                aria-selected={activeTab === t.id}
                aria-controls={t.panelId}
                onClick={() => onSwitchTab(t.id)}
              >
                <span>{t.label}</span>
                {t.id === "devices" && (
                  <span className="shell-tab-count tabular" id="deviceCountBadge">
                    {devices.filter((d) => d.state === "device").length}
                  </span>
                )}
                {t.id === "collected" && collectedTotal > 0 && (
                  <span className="shell-tab-count tabular" id="collectedCountBadge">
                    {collectedTotal}
                  </span>
                )}
              </button>
            ))}
          </nav>
        </div>

        <div className="bx-shell-right" role="region" aria-label="设备选择与运行态">
          <select
            id="deviceSelect"
            className="shell-select"
            aria-label="选择目标手机设备"
            value={selectedSerial}
            onChange={(e) => onSelectDevice(e.target.value)}
          >
            {!devices.length ? (
              <option value="">未检测到设备</option>
            ) : (
              <>
                {!selectedSerial && <option value="">未连接在线设备</option>}
                {devices.map((d) => {
                  const run = runsBySerial?.[d.serial];
                  const prefix = run?.waiting_confirm ? "[待确认] " : run?.running ? "[运行中] " : "";
                  const stateLabel = d.state === "disconnected" ? "已断开" : d.state;
                  return (
                    <option key={d.serial} value={d.serial}>
                      {`${prefix}${d.serial} (${stateLabel}${d.model ? ` - ${d.model}` : ""})`}
                    </option>
                  );
                })}
              </>
            )}
          </select>
          <button
            type="button"
            className="shell-btn"
            id="refreshDevicesBtn"
            disabled={refreshingDevices}
            aria-busy={refreshingDevices ? "true" : undefined}
            onClick={onRefreshDevices}
          >
            <svg
              className={refreshingDevices ? "is-spinning" : undefined}
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="square"
              aria-hidden="true"
            >
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
            </svg>
            <span>刷新</span>
          </button>
          <div className="shell-theme-switcher" role="group" aria-label="界面主题模式">
            <button
              type="button"
              id="themeModeSystemBtn"
              className="shell-theme-btn"
              aria-pressed={themeMode === "system"}
              aria-label="跟随系统主题"
              title={`跟随系统（当前：${resolvedTheme === "dark" ? "暗色" : "亮色"}）`}
              onClick={() => onChangeThemeMode("system")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
                <rect x="2" y="3" width="20" height="14" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            </button>
            <button
              type="button"
              id="themeModeLightBtn"
              className="shell-theme-btn"
              aria-pressed={themeMode === "light"}
              aria-label="亮色模式"
              title="亮色模式"
              onClick={() => onChangeThemeMode("light")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <line x1="12" y1="2" x2="12" y2="5" />
                <line x1="12" y1="19" x2="12" y2="22" />
                <line x1="4.93" y1="4.93" x2="7.05" y2="7.05" />
                <line x1="16.95" y1="16.95" x2="19.07" y2="19.07" />
                <line x1="2" y1="12" x2="5" y2="12" />
                <line x1="19" y1="12" x2="22" y2="12" />
                <line x1="4.93" y1="19.07" x2="7.05" y2="16.95" />
                <line x1="16.95" y1="7.05" x2="19.07" y2="4.93" />
              </svg>
            </button>
            <button
              type="button"
              id="themeModeDarkBtn"
              className="shell-theme-btn"
              aria-pressed={themeMode === "dark"}
              aria-label="暗色模式"
              title="暗色模式"
              onClick={() => onChangeThemeMode("dark")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            </button>
          </div>
          <span id="runStatus" className={statusClass}>
            {(running || waitingConfirm || bgWaitingCount > 0) && (
              <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <circle cx="8" cy="8" r="5" />
              </svg>
            )}
            <span>{statusText}</span>
          </span>
        </div>
      </div>
    </header>
  );
}
