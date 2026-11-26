import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { fmtLoopMode } from "../api/client";
import type {
  AgentEvent,
  AndroidUserInfo,
  DeviceInfo,
  DeviceRunSummary,
  LoopMode,
  PreferencesState,
  SavedTaskRecord,
  TabId,
  TraceFilter,
} from "../types";
import { TraceRow } from "./TraceRow";

interface ConsolePanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  prefs: PreferencesState;
  updatePref: <K extends keyof PreferencesState>(key: K, value: PreferencesState[K]) => void;
  hasEnvApiKey: boolean;
  hasSelectedDevice: boolean;
  selectedSerial: string;
  devices: DeviceInfo[];
  deviceUsers: AndroidUserInfo[];
  runsBySerial: Record<string, DeviceRunSummary>;
  onSelectDevice: (serial: string) => void;
  savedTasks: SavedTaskRecord[];
  running: boolean;
  waitingConfirm: boolean;
  confirmMessage: string;
  currentStep: number;
  currentRound: number;
  currentLoopMode: LoopMode;
  currentTargetRounds: number;
  collectedCount: number;
  lastElapsedSec: number;
  events: AgentEvent[];
  onStartAgent: (clearError?: () => void) => Promise<void>;
  onStartAllAgents: () => Promise<void>;
  onStopAgent: () => Promise<void>;
  onStopAllAgents: () => Promise<void>;
  onConfirmAction: (approved: boolean) => Promise<void>;
  onSaveTemplate: (onEmptyError: (msg: string) => void) => void;
  onApplyTemplate: (tpl: SavedTaskRecord) => void;
  onManageTemplates: () => void;
  onOpenCollected: () => void;
  onClearLogs: () => void;
  onSwitchTab: (tab: TabId) => void;
  onFocusApiKey: () => void;
}

export function ConsolePanel({
  visible,
  enterDir,
  prefs,
  updatePref,
  hasEnvApiKey,
  hasSelectedDevice,
  selectedSerial,
  devices,
  deviceUsers,
  runsBySerial,
  onSelectDevice,
  savedTasks,
  running,
  waitingConfirm,
  confirmMessage,
  currentStep,
  currentRound,
  currentLoopMode,
  currentTargetRounds,
  collectedCount,
  lastElapsedSec,
  events,
  onStartAgent,
  onStartAllAgents,
  onStopAgent,
  onStopAllAgents,
  onConfirmAction,
  onSaveTemplate,
  onApplyTemplate,
  onManageTemplates,
  onOpenCollected,
  onClearLogs,
  onSwitchTab,
  onFocusApiKey,
}: ConsolePanelProps) {
  const [traceFilter, setTraceFilter] = useState<TraceFilter>("all");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [taskError, setTaskError] = useState("");
  const [shakeTask, setShakeTask] = useState(false);
  const [tipPhase, setTipPhase] = useState<"closed" | "open" | "closing">("closed");
  const [popoverShiftX, setPopoverShiftX] = useState(0);
  const multiAppAnchorRef = useRef<HTMLDivElement | null>(null);
  const multiAppPopoverRef = useRef<HTMLDivElement | null>(null);
  const tipCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const closeMultiAppTip = useCallback(() => {
    if (tipCloseTimerRef.current) {
      clearTimeout(tipCloseTimerRef.current);
      tipCloseTimerRef.current = null;
    }
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setTipPhase("closed");
      return;
    }
    setTipPhase((prev) => (prev === "closed" ? "closed" : "closing"));
    tipCloseTimerRef.current = setTimeout(() => {
      tipCloseTimerRef.current = null;
      setTipPhase("closed");
    }, 180);
  }, []);

  const openMultiAppTip = useCallback(() => {
    if (tipCloseTimerRef.current) {
      clearTimeout(tipCloseTimerRef.current);
      tipCloseTimerRef.current = null;
    }
    setPopoverShiftX(0);
    setTipPhase("open");
  }, []);

  const toggleMultiAppTip = () => {
    if (tipPhase === "open") closeMultiAppTip();
    else openMultiAppTip();
  };

  useEffect(() => {
    return () => {
      if (tipCloseTimerRef.current) clearTimeout(tipCloseTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (deviceUsers.length <= 1 && tipPhase !== "closed") {
      if (tipCloseTimerRef.current) {
        clearTimeout(tipCloseTimerRef.current);
        tipCloseTimerRef.current = null;
      }
      setTipPhase("closed");
    }
  }, [deviceUsers.length, tipPhase]);

  useEffect(() => {
    if (tipPhase !== "open") return;
    const onPointerDown = (e: PointerEvent) => {
      if (!multiAppAnchorRef.current?.contains(e.target as Node)) {
        closeMultiAppTip();
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeMultiAppTip();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [tipPhase, closeMultiAppTip]);

  useLayoutEffect(() => {
    if (tipPhase !== "open" || !multiAppPopoverRef.current) return;
    const rect = multiAppPopoverRef.current.getBoundingClientRect();
    let dx = 0;
    if (rect.left < 16) {
      dx = 16 - rect.left;
    } else if (rect.right > window.innerWidth - 16) {
      dx = window.innerWidth - 16 - rect.right;
    }
    if (dx !== 0) setPopoverShiftX(dx);
  }, [tipPhase]);

  const triggerTaskError = (msg: string) => {
    setTaskError(msg);
    setShakeTask(false);
    requestAnimationFrame(() => setShakeTask(true));
    setTimeout(() => setShakeTask(false), 280);
  };

  const maxStepsNum = Math.max(1, Number(prefs.maxSteps) || 150);
  const maxDurNum = Number(prefs.maxDuration ?? 600);
  const targetRoundsNum = Math.max(1, Number(prefs.targetRounds) || 10);

  let roundMetaText = "单次模式";
  if (running && currentRound > 0 && currentLoopMode !== "once") {
    roundMetaText =
      currentTargetRounds === 0 ? `第 ${currentRound} 轮 / ∞` : `第 ${currentRound}/${currentTargetRounds} 轮`;
  } else if (prefs.loopMode === "infinite") {
    roundMetaText = "无限循环";
  } else if (prefs.loopMode === "count") {
    roundMetaText = `循环 ${targetRoundsNum} 轮`;
  }

  const typedKey = Boolean(prefs.apiKey.trim());
  const keyBadgeText = typedKey ? "Key 已填写" : hasEnvApiKey ? "服务端 Key" : "未配置 Key";
  const keyBadgeClass = `status-pill-btn ${typedKey || hasEnvApiKey ? "is-ready" : "is-missing"}`;

  const filteredEvents = events.filter((ev) => {
    if (traceFilter === "all") return true;
    if (traceFilter === "step") return ev.type === "step";
    return ev.type === "confirm_required" || ev.type === "interrupted" || ev.type === "error";
  });

  const onlineDevices = devices.filter((d) => d.state === "device");
  const idleOnlineDevices = onlineDevices.filter((d) => !runsBySerial[d.serial]?.running);
  const activeRunCount = Object.values(runsBySerial).filter((r) => r.running).length;
  const bgWaitingDevices = Object.values(runsBySerial).filter(
    (r) => r.waiting_confirm && r.serial !== selectedSerial,
  );
  const showBgConfirmBanner = !waitingConfirm && bgWaitingDevices.length > 0;

  const handleTaskKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void handleStartClick();
    }
  };

  const handleStartClick = async () => {
    if (!prefs.taskInput.trim()) {
      triggerTaskError("请输入要执行的手机操作任务描述");
      return;
    }
    setTaskError("");
    await onStartAgent();
  };

  const handleStartAllClick = async () => {
    if (!prefs.taskInput.trim()) {
      triggerTaskError("请输入要执行的手机操作任务描述");
      return;
    }
    setTaskError("");
    await onStartAllAgents();
  };

  return (
    <section
      className="tab-panel"
      id="panelConsole"
      role="tabpanel"
      aria-labelledby="tabConsole"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      <div
        className={`confirm-strip-wrap${waitingConfirm || showBgConfirmBanner ? " is-open" : ""}`}
        id="confirmBanner"
        role="alert"
        aria-hidden={!waitingConfirm && !showBgConfirmBanner}
      >
        <div className="confirm-strip-inner">
          <div className="confirm-strip">
            <div className="confirm-msg">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <span id="confirmMsg">
                {waitingConfirm
                  ? confirmMessage
                  : `后台设备 ${bgWaitingDevices.map((d) => d.serial).join(", ")} 正在等待敏感操作确认`}
              </span>
            </div>
            <div className="btn-group">
              {waitingConfirm ? (
                <>
                  <button type="button" className="btn btn-sm btn-attention" onClick={() => void onConfirmAction(true)}>
                    允许继续
                  </button>
                  <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => void onConfirmAction(false)}>
                    取消并中断
                  </button>
                </>
              ) : (
                bgWaitingDevices[0] && (
                  <button
                    type="button"
                    className="btn btn-sm btn-attention"
                    onClick={() => onSelectDevice(bgWaitingDevices[0]!.serial)}
                  >
                    {`切换到 ${bgWaitingDevices[0]!.serial}`}
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="command-band">
        <div className="command-head">
          <h1 className="command-title">任务指令下发</h1>
          <div className="config-inline">
            <span>
              模型 <strong id="summaryModel">{prefs.model.trim() || "未指定"}</strong>
            </span>
            <span>
              上限{" "}
              <strong id="summaryLimits">
                {maxDurNum === 0 ? `${maxStepsNum} 步/轮（不限时）` : `${maxStepsNum} 步/轮 / ${maxDurNum} 秒`}
              </strong>
            </span>
            <span>
              敏感拦截 <strong id="summaryConfirm">{prefs.confirmSensitive ? "开启" : "关闭"}</strong>
            </span>
            <button
              type="button"
              className={`status-pill-btn ${prefs.useUiTree ? "" : "is-ready"}`}
              id="summaryUiTreeToggle"
              disabled={running}
              onClick={() => updatePref("useUiTree", !prefs.useUiTree)}
              title={
                prefs.useUiTree
                  ? "已开启控件树抓取，点击切换为纯截图模式"
                  : "当前为纯截图模式，点击恢复控件树"
              }
            >
              {prefs.useUiTree ? "控件树 · 开" : "纯截图 · 开"}
            </button>
            <button
              type="button"
              className={keyBadgeClass}
              id="summaryKeyStatus"
              onClick={onFocusApiKey}
              title="配置模型 API Key"
            >
              {keyBadgeText}
            </button>
            {!hasSelectedDevice && (
              <button
                type="button"
                className="status-pill-btn is-missing"
                id="summaryDeviceStatus"
                onClick={() => onSwitchTab("devices")}
                title="前往连接手机设备"
              >
                未连设备
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onSwitchTab("settings")}>
              设置
            </button>
          </div>
        </div>

        <div className="template-bar" aria-label="常用任务模板">
          <span className="field-control field-control-select">
            <select
              id="savedTaskSelect"
              className="select"
              aria-label="选择已保存的任务模板"
              value={selectedTemplateId}
              onChange={(e) => {
                const rawVal = e.target.value;
                const id = Number(rawVal || 0);
                if (!id) {
                  setSelectedTemplateId("");
                  return;
                }
                const tpl = savedTasks.find((t) => t.id === id);
                if (tpl) {
                  setSelectedTemplateId(rawVal);
                  setTaskError("");
                  onApplyTemplate(tpl);
                }
              }}
            >
              <option value="">
                {savedTasks.length ? "选择已保存任务模板…" : "暂无已保存模板（填写任务后点击右侧保存）"}
              </option>
              {savedTasks.map((t) => (
                <option key={t.id} value={String(t.id)}>
                  {`${t.name}（${fmtLoopMode(t.loop_mode, t.target_rounds)}）`}
                </option>
              ))}
            </select>
          </span>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => onSaveTemplate(triggerTaskError)}
          >
            保存为常用任务
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onManageTemplates}>
            管理模板
          </button>
          {deviceUsers.length > 1 && (
            <>
              <span className="field-control field-control-select" style={{ flex: "0 1 190px" }}>
                <select
                  id="appUserSelect"
                  className="select"
                  aria-label="应用启动空间（主应用或多开分身）"
                  disabled={running}
                  value={prefs.appUserId}
                  onChange={(e) => updatePref("appUserId", e.target.value)}
                >
                  <option value="">应用空间：主应用（默认）</option>
                  {deviceUsers.map((u) => (
                    <option key={u.id} value={String(u.id)}>
                      {u.id === 0
                        ? "仅主应用 (0)"
                        : `${u.isMultiApp ? "多开分身" : u.name} (${u.id})`}
                    </option>
                  ))}
                </select>
              </span>
              <div className="popover-anchor" ref={multiAppAnchorRef}>
                <button
                  type="button"
                  className={`btn btn-sm ${tipPhase === "open" ? "btn-secondary" : "btn-ghost"}`}
                  aria-expanded={tipPhase === "open"}
                  aria-haspopup="dialog"
                  aria-controls="multiAppPopover"
                  aria-label="查看多开分身使用说明"
                  title="如何区分打开主应用或多开分身？"
                  onClick={toggleMultiAppTip}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                </button>
                {tipPhase !== "closed" && (
                  <div
                    ref={multiAppPopoverRef}
                    id="multiAppPopover"
                    role="dialog"
                    aria-label="多开分身使用说明"
                    className={`multi-app-popover${tipPhase === "closing" ? " is-closing" : ""}`}
                    style={popoverShiftX ? { translate: `${popoverShiftX}px 0` } : undefined}
                  >
                    <div className="multi-app-popover-head">
                      <span className="multi-app-popover-title">
                        <svg className="multi-app-popover-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="16" x2="12" y2="12" />
                          <line x1="12" y1="8" x2="12.01" y2="8" />
                        </svg>
                        <span>多开分身使用说明</span>
                      </span>
                      <button
                        type="button"
                        className="toast-close"
                        aria-label="关闭多开说明"
                        onClick={closeMultiAppTip}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                          <line x1="18" y1="6" x2="6" y2="18" />
                          <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                      </button>
                    </div>
                    <div className="multi-app-popover-body">
                      <p>
                        <strong>系统会自动识别分身空间（User 999 为系统分身）：</strong>
                        {deviceUsers
                          .filter((u) => u.id !== 0)
                          .map(
                            (u) =>
                              `${u.isMultiApp ? "多开空间" : u.name} #${u.id}${u.apps?.length ? `（已分身：${u.apps.join("、")}）` : ""}`,
                          )
                          .join("；")}
                      </p>
                      <ul className="multi-app-popover-list">
                        <li>
                          直接在任务框写「<strong>打开多开小红书</strong> / <strong>小红书分身</strong> / <strong>小红书#999</strong>」即可自动启动分身；
                        </li>
                        <li>
                          或在左侧下拉框锁定空间，再套用任意通用模板（未分身的应用会自动回退主空间打开）。
                        </li>
                      </ul>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <label className="field">
          <span className="field-label">自然语言操作目标</span>
          <span className="field-control">
            <textarea
              id="taskInput"
              className={`textarea textarea-task${taskError ? " is-error" : ""}${shakeTask ? " is-shaking" : ""}`}
              placeholder="描述你想让视觉 Agent 在手机上执行的操作，例如：打开系统设置，查看本机网络与 IP 状态后返回桌面"
              value={prefs.taskInput}
              onChange={(e) => {
                setSelectedTemplateId("");
                setTaskError("");
                updatePref("taskInput", e.target.value);
              }}
              onKeyDown={handleTaskKeyDown}
            />
          </span>
          {taskError && (
            <span className="field-error" id="taskInputError" role="alert">
              {taskError}
            </span>
          )}
        </label>

        <div className="loop-config-row">
          <label className="field">
            <span className="field-label">执行模式</span>
            <span className="field-control field-control-select">
              <select
                id="loopModeSelect"
                className="select"
                value={prefs.loopMode}
                onChange={(e) => updatePref("loopMode", e.target.value as LoopMode)}
              >
                <option value="once">单次执行</option>
                <option value="count">指定轮数循环</option>
                <option value="infinite">无限连续循环（手动停）</option>
              </select>
            </span>
          </label>
          {prefs.loopMode === "once" ? null : (
            <div className="loop-fields-grid">
              <label className="field">
                <span className="field-label">循环轮数</span>
                <span className="field-control">
                  <input
                    id="targetRoundsInput"
                    className="input tabular"
                    type="number"
                    min="1"
                    max="100000"
                    value={prefs.targetRounds}
                    disabled={prefs.loopMode !== "count"}
                    onChange={(e) => updatePref("targetRounds", e.target.value)}
                  />
                </span>
              </label>
              <label className="field">
                <span className="field-label">轮间等待 (秒)</span>
                <span className="field-control">
                  <input
                    id="roundDelayInput"
                    className="input tabular"
                    type="number"
                    min="0"
                    max="3600"
                    step="0.5"
                    value={prefs.roundDelay}
                    onChange={(e) => updatePref("roundDelay", e.target.value)}
                  />
                </span>
              </label>
              <label className="field">
                <span className="field-label">每 N 轮换 IP (0=不换)</span>
                <span className="field-control">
                  <input
                    id="rotateIpEveryInput"
                    className="input tabular"
                    type="number"
                    min="0"
                    max="10000"
                    value={prefs.rotateIpEvery}
                    onChange={(e) => updatePref("rotateIpEvery", e.target.value)}
                  />
                </span>
              </label>
            </div>
          )}
        </div>

        <div className="command-actions">
          <span className="field-hint">Ctrl/⌘ + Enter 提交</span>
          <div className="btn-group">
            {prefs.taskInput.trim() && !running && (
              <button
                type="button"
                className="btn btn-sm btn-ghost-muted"
                onClick={() => {
                  setSelectedTemplateId("");
                  setTaskError("");
                  updatePref("taskInput", "");
                }}
              >
                清空内容
              </button>
            )}
            {onlineDevices.length > 1 && idleOnlineDevices.length > 0 && (idleOnlineDevices.length > 1 || running) && (
              <button
                type="button"
                className="btn btn-secondary"
                id="startAllBtn"
                onClick={() => void handleStartAllClick()}
                title="对当前所有空闲的在线设备同时启动该任务"
              >
                {`批量下发 (${idleOnlineDevices.length} 台)`}
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              id="startBtn"
              disabled={running}
              aria-busy={running ? "true" : undefined}
              onClick={() => void handleStartClick()}
            >
              <span>{running ? "运行中…" : "开始执行"}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <polygon points="6 3 20 12 6 21 6 3" />
              </svg>
            </button>
            <button
              type="button"
              className="btn btn-danger"
              id="stopBtn"
              disabled={!running}
              onClick={() => void onStopAgent()}
            >
              <span>紧急停止</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <rect x="5" y="5" width="14" height="14" />
              </svg>
            </button>
            {(activeRunCount > 1 || (activeRunCount >= 1 && !running)) && (
              <button
                type="button"
                className="btn btn-danger-outline"
                id="stopAllBtn"
                onClick={() => void onStopAllAgents()}
              >
                {`全部停止 (${activeRunCount})`}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="table-zone">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <h2 className="toolbar-title">执行轨迹</h2>
            <div className="trace-metrics">
              <span className="step-progress-meta tabular" id="metricRound">
                {roundMetaText}
              </span>
              <span className="step-progress-meta tabular" id="metricStep">
                {`累计 ${currentStep} 步`}
              </span>
              <span className="step-progress-meta tabular" id="metricElapsed">
                {`${lastElapsedSec.toFixed(1)}s`}
              </span>
              <span className="step-progress-meta tabular" id="logCount">
                {`${events.length} 条记录`}
              </span>
              {collectedCount > 0 && (
                <button
                  type="button"
                  className="status-pill-btn is-ready"
                  id="metricCollected"
                  onClick={onOpenCollected}
                  title="查看与导出已采集内容"
                >
                  {`已采集 ${collectedCount} 条`}
                </button>
              )}
            </div>
          </div>

          <div className="toolbar-right">
            <div className="switcher" role="group" aria-label="轨迹筛选">
              <button
                type="button"
                className="sw-btn"
                aria-pressed={traceFilter === "all"}
                onClick={() => setTraceFilter("all")}
              >
                全部
              </button>
              <button
                type="button"
                className="sw-btn"
                aria-pressed={traceFilter === "step"}
                onClick={() => setTraceFilter("step")}
              >
                仅动作
              </button>
              <button
                type="button"
                className="sw-btn"
                aria-pressed={traceFilter === "alert"}
                onClick={() => setTraceFilter("alert")}
              >
                告警与中断
              </button>
            </div>
            <button type="button" className="btn btn-sm btn-ghost-muted" onClick={onClearLogs}>
              清空记录
            </button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="bx-table" aria-label="Agent 视觉执行与中断保护轨迹">
            <thead>
              <tr>
                <th scope="col">步数</th>
                <th scope="col">类型</th>
                <th scope="col">动作</th>
                <th scope="col">耗时</th>
                <th scope="col">执行结果与视觉推理</th>
              </tr>
            </thead>
            <tbody id="logList">
              {!filteredEvents.length ? (
                <tr className="row-empty">
                  <td colSpan={5} className="table-empty-cell">
                    <div className="table-empty-box">
                      <strong>{events.length ? "当前筛选条件下无匹配轨迹" : "暂无执行轨迹"}</strong>
                      <span className="field-hint">
                        {events.length
                          ? "切换上方「全部」查看完整记录。"
                          : "填写操作目标并点击「开始执行」即可在此查看实时步骤。"}
                      </span>
                    </div>
                  </td>
                </tr>
              ) : (
                [...filteredEvents]
                  .reverse()
                  .map((ev, revIdx) => (
                    <TraceRow
                      key={ev._seq !== undefined ? ev._seq : `${filteredEvents.length - revIdx}-${ev.type}-${ev.step}`}
                      ev={ev}
                      animate={revIdx === 0}
                    />
                  ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
