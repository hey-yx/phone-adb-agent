import { useEffect, useState, type KeyboardEvent } from "react";
import { fmtTime, IP_ACTION_LABELS, RUN_STATUS_LABELS } from "../api/client";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator";
import type {
  CollectedPostRecord,
  DeviceHistoryRecord,
  HistoryRunFilter,
  HistorySubTab,
  IpLogRecord,
  StreamTelemetryRecord,
  StreamTelemetrySummary,
  TabId,
  TaskRunRecord,
} from "../types";
import {
  formatAppPackageName,
  formatCollectedAsText,
  formatCollectedFieldValue,
  parseCollectedPost,
} from "../utils/collected";
import { StatsPanel } from "./StatsPanel";

interface HistoryPanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  subTab: HistorySubTab;
  onChangeSubTab: (tab: HistorySubTab) => void;
  runs: TaskRunRecord[];
  collectedPosts: CollectedPostRecord[];
  fieldLabelMap?: Record<string, string>;
  deviceHistory: DeviceHistoryRecord[];
  ipLogs: IpLogRecord[];
  telemetrySummary: StreamTelemetrySummary | null;
  telemetrySamples: StreamTelemetryRecord[];
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  telemetrySerialFilter: string;
  onChangeTelemetrySerialFilter: (serial: string) => void;
  onRefreshHistory: () => Promise<void>;
  onRefreshCollected: () => Promise<void>;
  onSwitchTab: (tab: TabId) => void;
  onReuseRun: (run: TaskRunRecord) => void;
  onDeleteTaskRun: (id: number) => Promise<void>;
  onClearHistoryRuns: () => Promise<void>;
  onOpenCollectedDetail: (post: CollectedPostRecord) => void;
  onDeleteCollectedPost: (id: number) => Promise<void>;
  onClearCollectedPosts: () => Promise<void>;
  onDeleteDeviceHistory: (id: number) => Promise<void>;
  onClearIpLogs: () => Promise<void>;
  onClearTelemetry: () => Promise<void>;
  onViewRunDetail: (runId: number) => Promise<void>;
  onOpenDeviceDetail: (d: DeviceHistoryRecord) => void;
  onOpenIpDetail: (l: IpLogRecord) => void;
  onFillWirelessFromDevice: (d: DeviceHistoryRecord) => void;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

const SUB_TAB_ORDER: HistorySubTab[] = ["stats", "collected", "runs", "devices", "telemetry"];

export function HistoryPanel({
  visible,
  enterDir,
  subTab,
  onChangeSubTab,
  runs,
  collectedPosts,
  fieldLabelMap,
  deviceHistory,
  ipLogs,
  telemetrySummary,
  telemetrySamples,
  autoRefresh,
  onToggleAutoRefresh,
  telemetrySerialFilter,
  onChangeTelemetrySerialFilter,
  onRefreshHistory,
  onRefreshCollected,
  onSwitchTab,
  onReuseRun,
  onDeleteTaskRun,
  onClearHistoryRuns,
  onOpenCollectedDetail,
  onDeleteCollectedPost,
  onClearCollectedPosts,
  onDeleteDeviceHistory,
  onClearIpLogs,
  onClearTelemetry,
  onViewRunDetail,
  onOpenDeviceDetail,
  onOpenIpDetail,
  onFillWirelessFromDevice,
  onNotify,
}: HistoryPanelProps) {
  const [subTabEnterDir, setSubTabEnterDir] = useState<"next" | "prev" | undefined>(undefined);
  const [runFilter, setRunFilter] = useState<HistoryRunFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [collectedQuery, setCollectedQuery] = useState("");
  const [copiedPostId, setCopiedPostId] = useState<number | null>(null);
  const [knownTelemetrySerials, setKnownTelemetrySerials] = useState<string[]>([]);

  useEffect(() => {
    const incoming = Array.from(new Set(telemetrySamples.map((s) => s.serial)));
    if (!telemetrySerialFilter && incoming.length === 0) {
      setKnownTelemetrySerials([]);
      return;
    }
    if (!incoming.length) return;
    setKnownTelemetrySerials((prev) => Array.from(new Set([...prev, ...incoming])));
  }, [telemetrySamples, telemetrySerialFilter]);
  const { listRef, indicatorRef, itemRefs } = useSlidingIndicator<HistorySubTab>(subTab, visible, [
    runs.length,
    collectedPosts.length,
    deviceHistory.length,
    ipLogs.length,
    telemetrySamples.length,
  ]);

  const switchSubTab = (next: HistorySubTab) => {
    if (next === subTab) return;
    const prevIdx = SUB_TAB_ORDER.indexOf(subTab);
    const nextIdx = SUB_TAB_ORDER.indexOf(next);
    setSubTabEnterDir(nextIdx >= prevIdx ? "next" : "prev");
    onChangeSubTab(next);
  };

  const handleSubTabsKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = SUB_TAB_ORDER.indexOf(subTab);
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % SUB_TAB_ORDER.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + SUB_TAB_ORDER.length) % SUB_TAB_ORDER.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SUB_TAB_ORDER.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const next = SUB_TAB_ORDER[nextIdx]!;
    switchSubTab(next);
    itemRefs.current[next]?.focus();
  };

  const q = searchQuery.trim().toLowerCase();
  const filteredRuns = runs.filter((r) => {
    if (runFilter !== "all" && r.status !== runFilter) return false;
    if (q) {
      const hay = `${r.task} ${r.serial} ${r.model} ${r.summary}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const cq = collectedQuery.trim().toLowerCase();
  const filteredCollected = collectedPosts.filter((p) => {
    if (!cq) return true;
    const hay = `${p.title} ${p.author} ${p.content} ${p.keyword} ${p.app_package} ${p.raw_json}`.toLowerCase();
    return hay.includes(cq);
  });

  return (
    <section
      className="tab-panel"
      id="panelHistory"
      role="tabpanel"
      aria-labelledby="tabHistory"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      <div className="view-header">
        <div>
          <h1 className="view-title">数据中心</h1>
          <p className="view-desc">查看任务数据统计、结构化采集结果、历史执行轨迹、设备 IP 与画面诊断。</p>
        </div>
        <div className="btn-group">
          <label className="check-light" title="停留在数据中心页面时每 4 秒自动刷新">
            <input
              type="checkbox"
              id="historyAutoRefresh"
              checked={autoRefresh}
              onChange={onToggleAutoRefresh}
            />
            <span>自动刷新 (4s)</span>
          </label>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => void (subTab === "collected" ? onRefreshCollected() : onRefreshHistory())}
          >
            刷新
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onSwitchTab("console")}>
            返回控制台
          </button>
        </div>
      </div>

      <div
        ref={(el) => { listRef.current = el; }}
        className="sub-tabs"
        role="tablist"
        aria-label="数据中心分类切换"
        onKeyDown={handleSubTabsKeyDown}
      >
        <span ref={indicatorRef} className="sub-tab-indicator" aria-hidden="true" />
        <button
          ref={(el) => {
            itemRefs.current.stats = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="histTabStats"
          tabIndex={subTab === "stats" ? 0 : -1}
          aria-selected={subTab === "stats"}
          onClick={() => switchSubTab("stats")}
        >
          <span>数据统计</span>
        </button>
        <button
          ref={(el) => {
            itemRefs.current.collected = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="histTabCollected"
          tabIndex={subTab === "collected" ? 0 : -1}
          aria-selected={subTab === "collected"}
          onClick={() => switchSubTab("collected")}
        >
          <span>采集数据</span>
          <span className="sub-tab-count tabular" id="histCountCollected">
            {collectedPosts.length}
          </span>
        </button>
        <button
          ref={(el) => {
            itemRefs.current.runs = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="histTabRuns"
          tabIndex={subTab === "runs" ? 0 : -1}
          aria-selected={subTab === "runs"}
          onClick={() => switchSubTab("runs")}
        >
          <span>执行记录</span>
          <span className="sub-tab-count tabular" id="histCountRuns">
            {runs.length}
          </span>
        </button>
        <button
          ref={(el) => {
            itemRefs.current.devices = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="histTabDevices"
          tabIndex={subTab === "devices" ? 0 : -1}
          aria-selected={subTab === "devices"}
          onClick={() => switchSubTab("devices")}
        >
          <span>设备与 IP</span>
          <span className="sub-tab-count tabular" id="histCountDevices">
            {deviceHistory.length + ipLogs.length}
          </span>
        </button>
        <button
          ref={(el) => {
            itemRefs.current.telemetry = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="histTabTelemetry"
          tabIndex={subTab === "telemetry" ? 0 : -1}
          aria-selected={subTab === "telemetry"}
          onClick={() => switchSubTab("telemetry")}
        >
          <span>画面诊断</span>
          <span className="sub-tab-count tabular" id="histCountTelemetry">
            {telemetrySummary?.samples ?? telemetrySamples.length}
          </span>
        </button>
      </div>

      {/* Sub-view 1: Stats Dashboard */}
      <StatsPanel
        embedded
        visible={visible && subTab === "stats"}
        enterDir={subTab === "stats" ? subTabEnterDir : undefined}
        onNotify={onNotify}
      />

      {/* Sub-view 2: Collected Data */}
      <div
        className="sub-view"
        id="histViewCollected"
        hidden={subTab !== "collected"}
        data-enter={subTab === "collected" ? subTabEnterDir : undefined}
      >
        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-control field-control-search">
              <input
                id="collectedSearchInput"
                className="search-input"
                type="search"
                placeholder="搜索标题、正文、字段名、内容或应用…"
                value={collectedQuery}
                onChange={(e) => setCollectedQuery(e.target.value)}
              />
            </span>
          </div>
          <div className="toolbar-right">
            <a
              className="btn btn-sm btn-secondary"
              href="/api/collected/export?format=csv"
              download="collected-data.csv"
            >
              导出 CSV
            </a>
            <a
              className="btn btn-sm btn-ghost"
              href="/api/collected/export?format=json"
              download="collected-data.json"
            >
              导出 JSON
            </a>
            <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void onClearCollectedPosts()}>
              清空数据
            </button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="已采集的数据列表">
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">来源 / 分类</th>
                <th scope="col">核心内容摘要</th>
                <th scope="col">补充字段</th>
                <th scope="col">采集时间</th>
                <th scope="col" className="col-actions">
                  操作
                </th>
              </tr>
            </thead>
            <tbody id="collectedPostsBody">
              {!filteredCollected.length ? (
                <tr className="row-empty">
                  <td colSpan={6} className="table-empty-cell">
                    {collectedPosts.length
                      ? "当前筛选条件下无匹配数据"
                      : "暂无采集数据（在任意任务中要求采集内容，结果会自动写入此处）"}
                  </td>
                </tr>
              ) : (
                filteredCollected.map((p) => {
                  const parsed = parseCollectedPost(p, fieldLabelMap);
                  const appLabel = formatAppPackageName(parsed.appPackage);
                  const sourceText =
                    [parsed.keyword, parsed.noteType, appLabel].filter(Boolean).join(" · ") || p.serial || "—";
                  return (
                    <tr
                      key={p.id}
                      className="is-clickable-row"
                      onClick={() => {
                        if (window.getSelection()?.toString()) return;
                        onOpenCollectedDetail(p);
                      }}
                    >
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {`#${p.id}${p.run_id ? ` · R${p.run_id}` : ""}`}
                      </td>
                      <td>
                        <div className="cell-ellipsis" title={sourceText}>
                          {sourceText}
                        </div>
                      </td>
                      <td>
                        <div
                          className="cell-ellipsis cell-ellipsis-task"
                          title={formatCollectedFieldValue(parsed.mainSummary)}
                        >
                          {parsed.mainSummary}
                        </div>
                      </td>
                      <td>
                        <div className="cell-ellipsis" title={parsed.extraSummary || ""}>
                          {parsed.extraSummary || "—"}
                        </div>
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {fmtTime(p.created_at)}
                      </td>
                      <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                        <div className="btn-group-nowrap">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => onOpenCollectedDetail(p)}
                          >
                            详情
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => {
                              const text = formatCollectedAsText(p, fieldLabelMap);
                              void navigator.clipboard?.writeText(text).catch(() => {});
                              setCopiedPostId(p.id);
                              setTimeout(() => setCopiedPostId((cur) => (cur === p.id ? null : cur)), 1400);
                            }}
                          >
                            {copiedPostId === p.id ? "已复制" : "复制"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost-muted"
                            onClick={() => void onDeleteCollectedPost(p.id)}
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sub-view 3: Task Runs */}
      <div
        className="sub-view"
        id="histViewRuns"
        hidden={subTab !== "runs"}
        data-enter={subTab === "runs" ? subTabEnterDir : undefined}
      >
        <div className="table-toolbar">
          <div className="toolbar-left">
            <div className="switcher" role="group" aria-label="执行状态筛选">
              <button
                type="button"
                className="sw-btn hist-filter-btn"
                aria-pressed={runFilter === "all"}
                onClick={() => setRunFilter("all")}
              >
                全部
              </button>
              <button
                type="button"
                className="sw-btn hist-filter-btn"
                aria-pressed={runFilter === "finished"}
                onClick={() => setRunFilter("finished")}
              >
                已完成
              </button>
              <button
                type="button"
                className="sw-btn hist-filter-btn"
                aria-pressed={runFilter === "interrupted"}
                onClick={() => setRunFilter("interrupted")}
              >
                已中断
              </button>
            </div>
            <span className="field-control field-control-search">
              <input
                id="historySearchInput"
                className="search-input"
                type="search"
                placeholder="搜索任务目标或设备序列号…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </span>
          </div>
          <div className="toolbar-right">
            <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void onClearHistoryRuns()}>
              清空已结束记录
            </button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="历史任务执行记录">
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">状态</th>
                <th scope="col">任务目标</th>
                <th scope="col">设备</th>
                <th scope="col">轮数 / 步数</th>
                <th scope="col">开始时间</th>
                <th scope="col" className="col-actions">
                  操作
                </th>
              </tr>
            </thead>
            <tbody id="taskRunsBody">
              {!filteredRuns.length ? (
                <tr className="row-empty">
                  <td colSpan={7} className="table-empty-cell">
                    {runs.length ? "当前筛选条件下无匹配执行记录" : "暂无执行记录"}
                  </td>
                </tr>
              ) : (
                filteredRuns.map((r) => {
                  const roundText =
                    r.loop_mode === "once"
                      ? "单次"
                      : r.loop_mode === "infinite"
                        ? `${r.completed_rounds} 轮 (∞)`
                        : `${r.completed_rounds}/${r.target_rounds} 轮`;
                  const taskTooltip = r.summary ? `${r.task}\n摘要：${r.summary}` : r.task;
                  const deviceTooltip = r.model ? `${r.serial} · ${r.model}` : r.serial;
                  return (
                    <tr
                      key={r.id}
                      className="is-clickable-row"
                      onClick={() => {
                        if (window.getSelection()?.toString()) return;
                        void onViewRunDetail(r.id);
                      }}
                    >
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>{`#${r.id}`}</td>
                      <td>
                        <span
                          className={`ev-tag ${r.status === "finished" ? "finished" : r.status === "running" ? "step" : "interrupted"}`}
                        >
                          {RUN_STATUS_LABELS[r.status] || r.status}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="table-link-btn cell-ellipsis cell-ellipsis-task"
                          title={taskTooltip}
                          onClick={(e) => {
                            e.stopPropagation();
                            void onViewRunDetail(r.id);
                          }}
                        >
                          {r.task}
                        </button>
                      </td>
                      <td>
                        <div className="mono cell-ellipsis cell-ellipsis-device" title={deviceTooltip}>
                          {r.serial}
                        </div>
                      </td>
                      <td className="tabular" style={{ whiteSpace: "nowrap" }}>
                        {`${roundText} / ${r.total_steps} 步`}
                        {(r.recording_available || r.trace_available) && (
                          <span
                            className="badge"
                            style={{ marginLeft: 6, fontSize: 10, padding: "1px 5px" }}
                            title={r.recording_available ? "含屏幕录像与触控轨迹" : "含触控轨迹记录"}
                          >
                            {r.recording_available ? "录屏" : "轨迹"}
                          </span>
                        )}
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {fmtTime(r.started_at)}
                      </td>
                      <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                        <div className="btn-group-nowrap">
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => onReuseRun(r)}>
                            复用
                          </button>
                          {r.status !== "running" && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost-muted"
                              onClick={() => void onDeleteTaskRun(r.id)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sub-view 2: Devices & IP Logs */}
      <div
        className="sub-view"
        id="histViewDevices"
        hidden={subTab !== "devices"}
        data-enter={subTab === "devices" ? subTabEnterDir : undefined}
      >
        <div className="section-band-head">
          <h2 className="section-band-title">设备配对与连接历史</h2>
          <span className="field-hint">点击行或设备序列号查看完整配对/连接地址与错误原文</span>
        </div>
        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="设备连接历史">
            <thead>
              <tr>
                <th scope="col">设备序列号</th>
                <th scope="col">型号 / 类型</th>
                <th scope="col">最近状态</th>
                <th scope="col">最近活跃</th>
                <th scope="col" className="col-actions">
                  操作
                </th>
              </tr>
            </thead>
            <tbody id="deviceHistoryBody">
              {!deviceHistory.length ? (
                <tr className="row-empty">
                  <td colSpan={5} className="table-empty-cell">
                    暂无设备连接记录
                  </td>
                </tr>
              ) : (
                deviceHistory.map((d) => (
                  <tr
                    key={d.id}
                    className="is-clickable-row"
                    onClick={() => {
                      if (window.getSelection()?.toString()) return;
                      onOpenDeviceDetail(d);
                    }}
                  >
                    <td>
                      <button
                        type="button"
                        className="table-link-btn mono cell-ellipsis"
                        title={d.serial}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDeviceDetail(d);
                        }}
                      >
                        {d.serial}
                      </button>
                    </td>
                    <td className="cell-ellipsis">{d.model ? `${d.model} (${d.connection_type})` : d.connection_type}</td>
                    <td>
                      <span
                        className={`ev-tag ${d.last_status === "device" || d.last_status === "connected" ? "finished" : d.last_error ? "error" : ""}`}
                      >
                        {`${d.last_status}${d.paired ? " (已配对)" : ""}`}
                      </span>
                    </td>
                    <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                      {fmtTime(d.last_seen_at)}
                    </td>
                    <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                      <div className="btn-group-nowrap">
                        {(d.address || d.pair_address) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => onFillWirelessFromDevice(d)}
                          >
                            填入
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost-muted"
                          onClick={() => void onDeleteDeviceHistory(d.id)}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="section-band-head">
          <h2 className="section-band-title">手机出口 IP 记录</h2>
          <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void onClearIpLogs()}>
            清空 IP 日志
          </button>
        </div>
        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="手机出口 IP 历史">
            <thead>
              <tr>
                <th scope="col">设备</th>
                <th scope="col">出口 IP</th>
                <th scope="col">动作</th>
                <th scope="col">记录时间</th>
              </tr>
            </thead>
            <tbody id="ipHistoryBody">
              {!ipLogs.length ? (
                <tr className="row-empty">
                  <td colSpan={4} className="table-empty-cell">
                    暂无 IP 查询记录
                  </td>
                </tr>
              ) : (
                ipLogs.map((l) => (
                  <tr
                    key={l.id}
                    className="is-clickable-row"
                    onClick={() => {
                      if (window.getSelection()?.toString()) return;
                      onOpenIpDetail(l);
                    }}
                  >
                    <td>
                      <button
                        type="button"
                        className="table-link-btn mono cell-ellipsis"
                        title={l.serial}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenIpDetail(l);
                        }}
                      >
                        {l.serial}
                      </button>
                    </td>
                    <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                      {l.ip || "—"}
                    </td>
                    <td>
                      <span
                        className={`ev-tag ${l.action === "rotate_ok" ? "finished" : l.action === "rotate_fail" ? "error" : ""}`}
                      >
                        {IP_ACTION_LABELS[l.action] || l.action}
                      </span>
                    </td>
                    <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                      {fmtTime(l.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sub-view 4: Stream Telemetry */}
      <div
        className="sub-view"
        id="histViewTelemetry"
        hidden={subTab !== "telemetry"}
        data-enter={subTab === "telemetry" ? subTabEnterDir : undefined}
      >
        <div className="history-kpi-bar" aria-label="传输监控聚合统计">
          <div className="history-kpi">
            <span className="history-kpi-label">平均渲染 / 收包帧率</span>
            <span className="history-kpi-val tabular">
              {`${telemetrySummary?.avg_render_fps ?? 0} / ${telemetrySummary?.avg_sock_fps ?? 0} fps`}
            </span>
            <span className="history-kpi-sub tabular">
              {`平均码率 ${telemetrySummary?.avg_sock_kbps ?? 0} KB/s`}
            </span>
          </div>
          <div className="history-kpi">
            <span className="history-kpi-label">包间隔均值 / 峰值</span>
            <span className="history-kpi-val tabular">
              {`${telemetrySummary?.avg_gap_ms ?? 0} / ${telemetrySummary?.max_gap_ms ?? 0} ms`}
            </span>
            <span className="history-kpi-sub tabular">
              {`采样 ${telemetrySummary?.samples ?? 0} 条`}
            </span>
          </div>
          <div className="history-kpi">
            <span className="history-kpi-label">累计丢帧 (WS / 解码)</span>
            <span className="history-kpi-val tabular">
              {`${telemetrySummary?.total_ws_dropped ?? 0} / ${telemetrySummary?.total_decode_drops ?? 0}`}
            </span>
            <span className="history-kpi-sub tabular">
              {`平均解码队列 ${telemetrySummary?.avg_decode_queue ?? 0}`}
            </span>
          </div>
          <div className="history-kpi">
            <span className="history-kpi-label">回退降级次数</span>
            <span className="history-kpi-val tabular">{telemetrySummary?.fallback_samples ?? 0}</span>
            <span className="history-kpi-sub">raw / screencap 采样</span>
          </div>
        </div>

        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-control field-control-select">
              <select
                className="select"
                aria-label="按设备筛选监控采样"
                value={telemetrySerialFilter}
                onChange={(e) => onChangeTelemetrySerialFilter(e.target.value)}
              >
                <option value="">全部设备</option>
                {Array.from(
                  new Set([
                    ...knownTelemetrySerials,
                    ...telemetrySamples.map((s) => s.serial),
                    ...(telemetrySerialFilter ? [telemetrySerialFilter] : []),
                  ]),
                ).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </span>
          </div>
          <div className="toolbar-right">
            <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void onClearTelemetry()}>
              清空监控日志
            </button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="实时推流与解码监控采样">
            <thead>
              <tr>
                <th scope="col">采样时间</th>
                <th scope="col">设备</th>
                <th scope="col">链路 / 分辨率</th>
                <th scope="col">收包 / WS / 渲染</th>
                <th scope="col">码率</th>
                <th scope="col">间隔 avg/max</th>
                <th scope="col">丢帧 / 队列</th>
              </tr>
            </thead>
            <tbody>
              {!telemetrySamples.filter((s) => !telemetrySerialFilter || s.serial === telemetrySerialFilter).length ? (
                <tr className="row-empty">
                  <td colSpan={7} className="table-empty-cell">
                    暂无传输监控采样（连接设备实时投屏后每 5 秒自动记录）
                  </td>
                </tr>
              ) : (
                telemetrySamples
                  .filter((s) => !telemetrySerialFilter || s.serial === telemetrySerialFilter)
                  .map((s) => (
                    <tr key={s.id}>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {fmtTime(s.created_at)}
                      </td>
                      <td className="mono cell-ellipsis">{s.serial}</td>
                      <td className="mono" style={{ whiteSpace: "nowrap" }}>
                        {`${s.tunnel_mode}/${s.mode} · ${s.resolution || "-"} · ${s.codec || "-"}`}
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {`${s.sock_fps} / ${s.ws_fps} / ${s.render_fps} fps`}
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {`${s.sock_kbps} KB/s`}
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {`${s.sock_avg_gap_ms} / ${s.sock_max_gap_ms} ms`}
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {`ws:${s.ws_dropped} dec:${s.decode_drops} q:${s.decode_queue}`}
                      </td>
                    </tr>
                  ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
