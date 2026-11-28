import type { KeyboardEvent } from "react";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator";
import type { DeviceInfo, DeviceRunSummary, ResolvedTheme, TabId, ThemeMode } from "../types";

interface ShellHeaderProps {
  activeTab: TabId;
  onSwitchTab: (tab: TabId) => void;
  devices: DeviceInfo[];
  selectedSerial: string;
  onSelectDevice: (serial: string) => void;
  onRefreshDevices: () => void;
  refreshingDevices: boolean;
  runsBySerial?: Record<string, DeviceRunSummary>;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onChangeThemeMode: (mode: ThemeMode) => void;
}

const TABS: Array<{ id: TabId; domId: string; panelId: string; label: string }> = [
  { id: "console", domId: "tabConsole", panelId: "panelConsole", label: "控制台" },
  { id: "devices", domId: "tabDevices", panelId: "panelDevices", label: "设备管理" },
  { id: "settings", domId: "tabSettings", panelId: "panelSettings", label: "模型设置" },
  { id: "templates", domId: "tabTemplates", panelId: "panelTemplates", label: "任务模板" },
  { id: "personas", domId: "tabPersonas", panelId: "panelPersonas", label: "人设评论" },
  { id: "history", domId: "tabHistory", panelId: "panelHistory", label: "历史记录" },
];

const THEME_CYCLE: ThemeMode[] = ["system", "light", "dark"];

export function ShellHeader({
  activeTab,
  onSwitchTab,
  devices,
  selectedSerial,
  onSelectDevice,
  onRefreshDevices,
  refreshingDevices,
  runsBySerial,
  themeMode,
  resolvedTheme,
  onChangeThemeMode,
}: ShellHeaderProps) {
  const { listRef, indicatorRef, itemRefs } = useSlidingIndicator<TabId>(activeTab, true, [
    devices.length,
  ]);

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

  const nextThemeMode = THEME_CYCLE[(THEME_CYCLE.indexOf(themeMode) + 1) % THEME_CYCLE.length]!;
  const themeTooltip =
    themeMode === "system"
      ? `主题：跟随系统（当前为${resolvedTheme === "dark" ? "暗色" : "亮色"}），点击切换`
      : themeMode === "light"
        ? "主题：亮色，点击切换"
        : "主题：暗色，点击切换";

  return (
    <header className="bx-shell">
      <div className="bx-shell-inner">
        <div className="bx-shell-left">
          <div className="bx-brand">
            <span className="bx-brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 64 64" fill="none">
                <defs>
                  <linearGradient id="shellBrandGrad" x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#0b63f6" />
                    <stop offset="100%" stopColor="#003cab" />
                  </linearGradient>
                </defs>
                <rect x="2" y="2" width="60" height="60" rx="12" fill="url(#shellBrandGrad)" />
                <rect x="17" y="10" width="30" height="44" rx="4.5" fill="#ffffff" />
                <rect x="20.5" y="14.5" width="23" height="33" rx="2" fill="#0f172a" />
                <g stroke="#78a9ff" strokeWidth="2.5" strokeLinecap="square">
                  <path d="M24 23 V18.5 H28.5" />
                  <path d="M35.5 18.5 H40 V23" />
                  <path d="M24 39 V43.5 H28.5" />
                  <path d="M35.5 43.5 H40 V39" />
                </g>
                <circle cx="32" cy="31" r="6" stroke="#4589ff" strokeWidth="2" />
                <circle cx="32" cy="31" r="3" fill="#ffffff" />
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
              </button>
            ))}
          </nav>
        </div>

        <div className="bx-shell-right" role="region" aria-label="设备选择与快捷操作">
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
          <a
            href="/docs/"
            target="_blank"
            rel="noopener noreferrer"
            className="shell-btn shell-docs-link"
            id="docsLinkBtn"
            title="打开图文使用教程"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
              <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
              <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
            </svg>
            <span>使用教程</span>
          </a>
          <button
            type="button"
            id="themeCycleBtn"
            className="shell-btn shell-theme-cycle-btn"
            aria-label={themeTooltip}
            title={themeTooltip}
            onClick={() => onChangeThemeMode(nextThemeMode)}
          >
            {themeMode === "system" ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
                <rect x="2" y="3" width="20" height="14" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            ) : themeMode === "light" ? (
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
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
