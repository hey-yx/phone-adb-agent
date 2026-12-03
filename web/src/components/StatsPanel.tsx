import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { api } from "../api/client";
import type { RunStatRow, UsageRow, UsageStats } from "../types";
import { CHART_COLORS, EChart, useChartTheme, type ChartTheme } from "./EChart";

interface StatsPanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  embedded?: boolean;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

const RANGES = [7, 30, 90] as const;

export function fmtBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

const fmtNum = (n: number) => Math.round(n).toLocaleString("zh-CN");
const pct = (num: number, den: number) => (den > 0 ? (num / den) * 100 : null);
const fmtPct = (v: number | null) => (v === null ? "—" : `${v.toFixed(v === 100 || v === 0 ? 0 : 1)}%`);

function fmtDuration(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} 秒`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} 分 ${Math.round(sec % 60)} 秒`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

const llmBytes = (r: UsageRow) => r.llm_req_bytes + r.llm_resp_bytes;
const finishedRuns = (r: RunStatRow) => r.finished + r.interrupted; // runs with an outcome

/** Every local day in range — keeps tick increments constant and shows true zero days (Carbon: no axis compression). */
function dayRange(days: number): string[] {
  const out: string[] = [];
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  t.setDate(t.getDate() - (days - 1));
  for (let i = 0; i < days; i++) {
    out.push(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`);
    t.setDate(t.getDate() + 1);
  }
  return out;
}

function baseOption(th: ChartTheme, days: string[]): EChartsCoreOption {
  return {
    aria: { enabled: true, decal: { show: true } },
    textStyle: { fontFamily: th.font, color: th.fgMuted, fontSize: 12 },
    // Legend at bottom (Carbon default; dashboards are space-scarce)
    legend: { bottom: 0, itemWidth: 12, itemHeight: 12, textStyle: { color: th.fgMuted, fontSize: 12 } },
    grid: { top: 16, left: 8, right: 16, bottom: 36, containLabel: true },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: th.surface,
      borderColor: th.grid,
      textStyle: { color: th.fg, fontSize: 12 },
    },
    xAxis: {
      type: "category",
      data: days,
      axisLine: { lineStyle: { color: th.grid } },
      axisTick: { show: false },
      axisLabel: {
        color: th.fgMuted,
        hideOverlap: true,
        formatter: (v: string) => v.slice(5),
      },
    },
  };
}

function valueAxis(th: ChartTheme, extra: Record<string, unknown> = {}) {
  return {
    type: "value",
    min: 0, // bars/areas always start at zero
    splitLine: { lineStyle: { color: th.grid } },
    axisLabel: { color: th.fgMuted },
    ...extra,
  };
}

function Card({ title, insight, children }: { title: string; insight?: string; children: ReactNode }) {
  return (
    <section className="stats-card">
      <h2 className="stats-card-title">{title}</h2>
      {insight && <p className="stats-card-insight tabular">{insight}</p>}
      {children}
    </section>
  );
}

function Empty({ text = "所选范围内暂无数据" }: { text?: string }) {
  return <div className="stats-empty">{text}</div>;
}

export function StatsPanel({ visible, enterDir, embedded = false, onNotify }: StatsPanelProps) {
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<UsageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const loadSeqRef = useRef(0);
  const th = useChartTheme();

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const next = await api<UsageStats>(`/api/stats/usage?days=${days}`);
      if (seq !== loadSeqRef.current) return;
      setData(next);
      setLoadError(false);
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setLoadError(true);
      onNotify(e instanceof Error ? e.message : "加载统计失败", "error");
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [days, onNotify]);

  useEffect(() => {
    if (!visible) return;
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [visible, load]);

  const clearAll = async () => {
    if (!window.confirm("确定清空流量与用量统计？（任务记录请在「历史记录」中管理）")) return;
    try {
      await api("/api/stats/usage", { method: "DELETE" });
      await load();
      onNotify("统计已清空", "success");
    } catch (e) {
      onNotify(e instanceof Error ? e.message : "清空失败", "error");
    }
  };

  const dayKeys = useMemo(() => dayRange(days), [days]);
  const usage = data?.total;
  const runs = data?.runs.total;
  const decided = runs ? finishedRuns(runs) : 0;
  const successRate = runs ? pct(runs.finished, decided) : null;
  const hasUsage = Boolean(usage && (usage.ws_bytes || llmBytes(usage) || usage.llm_calls));
  const hasRuns = Boolean(runs && runs.runs > 0);

  const options = useMemo(() => {
    if (!data) return null;
    const usageByDay = new Map(data.daily.map((d) => [d.key, d]));
    const runsByDay = new Map(data.runs.daily.map((d) => [d.key, d]));
    const base = baseOption(th, dayKeys);

    const taskDaily: EChartsCoreOption = {
      ...base,
      yAxis: valueAxis(th, { minInterval: 1 }),
      series: [
        {
          name: "已完成",
          type: "bar",
          stack: "runs",
          color: CHART_COLORS.success,
          data: dayKeys.map((k) => runsByDay.get(k)?.finished ?? 0),
        },
        {
          name: "已中断",
          type: "bar",
          stack: "runs",
          color: CHART_COLORS.warning,
          data: dayKeys.map((k) => runsByDay.get(k)?.interrupted ?? 0),
        },
        {
          name: "运行中",
          type: "bar",
          stack: "runs",
          color: CHART_COLORS.cyan,
          data: dayKeys.map((k) => runsByDay.get(k)?.running ?? 0),
        },
      ],
    };

    const rateDaily: EChartsCoreOption = {
      ...base,
      tooltip: { ...(base.tooltip as object), axisPointer: { type: "line" } },
      legend: { show: false },
      grid: { top: 16, left: 8, right: 16, bottom: 8, containLabel: true },
      yAxis: valueAxis(th, { max: 100, interval: 25, axisLabel: { color: th.fgMuted, formatter: "{value}%" } }),
      series: [
        {
          name: "成功率",
          type: "line",
          color: CHART_COLORS.success,
          symbolSize: 6,
          connectNulls: false, // no interpolation across days without runs
          data: dayKeys.map((k) => {
            const r = runsByDay.get(k);
            const rate = r ? pct(r.finished, finishedRuns(r)) : null;
            return rate === null ? null : Math.round(rate * 10) / 10;
          }),
          tooltip: { valueFormatter: (v: number | null) => (v === null ? "无任务" : `${v}%`) },
        },
      ],
    };

    const bytesFmt = { valueFormatter: (v: number) => fmtBytes(v) };
    const traffic: EChartsCoreOption = {
      ...base,
      yAxis: valueAxis(th, { axisLabel: { color: th.fgMuted, formatter: (v: number) => fmtBytes(v) } }),
      series: [
        {
          name: "投屏",
          type: "bar",
          stack: "bytes",
          color: CHART_COLORS.stream,
          data: dayKeys.map((k) => usageByDay.get(k)?.ws_bytes ?? 0),
          tooltip: bytesFmt,
        },
        {
          name: "模型",
          type: "bar",
          stack: "bytes",
          color: CHART_COLORS.model,
          data: dayKeys.map((k) => (usageByDay.get(k) ? llmBytes(usageByDay.get(k)!) : 0)),
          tooltip: bytesFmt,
        },
      ],
    };

    const tokens: EChartsCoreOption = {
      ...base,
      yAxis: valueAxis(th, { axisLabel: { color: th.fgMuted, formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : v) } }),
      series: [
        {
          name: "输入",
          type: "bar",
          stack: "tokens",
          color: CHART_COLORS.cyan,
          data: dayKeys.map((k) => usageByDay.get(k)?.prompt_tokens ?? 0),
        },
        {
          name: "输出",
          type: "bar",
          stack: "tokens",
          color: CHART_COLORS.model,
          data: dayKeys.map((k) => usageByDay.get(k)?.completion_tokens ?? 0),
        },
      ],
    };

    // Device share donut: top 5 + 其他, categorical colors in fixed sequence.
    const sorted = [...data.by_device].sort((a, b) => b.ws_bytes + llmBytes(b) - (a.ws_bytes + llmBytes(a)));
    const top = sorted.slice(0, 5).map((d) => ({ name: d.key, value: d.ws_bytes + llmBytes(d) }));
    const rest = sorted.slice(5).reduce((s, d) => s + d.ws_bytes + llmBytes(d), 0);
    if (rest > 0) top.push({ name: "其他", value: rest });
    const totalBytes = top.reduce((s, d) => s + d.value, 0);
    const donut: EChartsCoreOption = {
      aria: { enabled: true, decal: { show: true } },
      textStyle: { fontFamily: th.font, color: th.fgMuted, fontSize: 12 },
      color: [CHART_COLORS.stream, CHART_COLORS.model, CHART_COLORS.cyan, CHART_COLORS.warning, CHART_COLORS.success, "#7a869a"],
      legend: { bottom: 0, itemWidth: 12, itemHeight: 12, textStyle: { color: th.fgMuted, fontSize: 12 } },
      tooltip: {
        trigger: "item",
        backgroundColor: th.surface,
        borderColor: th.grid,
        textStyle: { color: th.fg, fontSize: 12 },
        valueFormatter: (v: number) => fmtBytes(v),
      },
      title: {
        text: fmtBytes(totalBytes),
        subtext: "总流量",
        left: "center",
        top: "36%",
        textStyle: { color: th.fg, fontSize: 20, fontWeight: 600, fontFamily: th.font },
        subtextStyle: { color: th.fgMuted, fontSize: 12, fontFamily: th.font },
      },
      series: [
        {
          type: "pie",
          radius: ["52%", "72%"],
          center: ["50%", "44%"],
          label: { show: false },
          itemStyle: { borderColor: th.surface, borderWidth: 2 },
          data: top,
        },
      ],
    };

    return { taskDaily, rateDaily, traffic, tokens, donut, hasDevices: totalBytes > 0 };
  }, [data, dayKeys, th]);

  // Merge per-device usage and run stats for the detail table.
  const deviceRows = useMemo(() => {
    if (!data) return [];
    const m = new Map<string, { usage?: UsageRow; run?: RunStatRow }>();
    data.by_device.forEach((u) => m.set(u.key, { ...m.get(u.key), usage: u }));
    data.runs.by_device.forEach((r) => m.set(r.key, { ...m.get(r.key), run: r }));
    return [...m.entries()].sort(
      (a, b) => (b[1].run?.runs ?? 0) - (a[1].run?.runs ?? 0) || (b[1].usage?.ws_bytes ?? 0) - (a[1].usage?.ws_bytes ?? 0),
    );
  }, [data]);

  const avgDuration = runs && runs.timed_runs ? runs.duration_sec / runs.timed_runs : null;
  const avgSteps = runs && runs.runs ? runs.steps / runs.runs : null;
  const callOk = usage ? pct(usage.llm_calls - usage.llm_errors, usage.llm_calls) : null;

  const content = (
    <>
      {embedded ? (
        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-hint">
              任务成功率 = 已完成 ÷（已完成 + 已中断）；投屏流量为推流字节数，模型流量为 VLM 请求/响应约值。
            </span>
          </div>
          <div className="toolbar-right">
            <div className="switcher" role="group" aria-label="时间范围">
              {RANGES.map((r) => (
                <button key={r} type="button" className="sw-btn" aria-pressed={days === r} onClick={() => setDays(r)}>
                  近 {r} 天
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => void clearAll()}>
              清空流量统计
            </button>
          </div>
        </div>
      ) : (
        <div className="view-header">
          <div>
            <h1 className="view-title">统计数据</h1>
            <p className="view-desc">
              任务成功率 = 已完成 ÷（已完成 + 已中断），运行中不计入；「已中断」包含手动停止、熔断与设备断连。投屏流量为服务端推给浏览器的字节数，模型流量为 VLM 请求 / 响应体积（约值，不含协议头）。
            </p>
          </div>
          <div className="btn-group">
            <div className="switcher" role="group" aria-label="时间范围">
              {RANGES.map((r) => (
                <button key={r} type="button" className="sw-btn" aria-pressed={days === r} onClick={() => setDays(r)}>
                  近 {r} 天
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => void clearAll()}>
              清空流量统计
            </button>
          </div>
        </div>
      )}

      {/* Hierarchy: outcomes first (what the operator cares about), resources second. */}
      <div className="history-kpi-bar" aria-label="任务汇总">
        <div className="history-kpi">
          <span className="history-kpi-label">任务成功率</span>
          <span className="history-kpi-val tabular">{fmtPct(successRate)}</span>
          <span className="history-kpi-sub tabular">
            完成 {fmtNum(runs?.finished ?? 0)} · 中断 {fmtNum(runs?.interrupted ?? 0)}
          </span>
        </div>
        <div className="history-kpi">
          <span className="history-kpi-label">任务运行数</span>
          <span className="history-kpi-val tabular">{fmtNum(runs?.runs ?? 0)}</span>
          <span className="history-kpi-sub tabular">运行中 {fmtNum(runs?.running ?? 0)}</span>
        </div>
        <div className="history-kpi">
          <span className="history-kpi-label">平均耗时</span>
          <span className="history-kpi-val tabular">{avgDuration === null ? "—" : fmtDuration(avgDuration)}</span>
          <span className="history-kpi-sub">仅统计已结束任务</span>
        </div>
        <div className="history-kpi">
          <span className="history-kpi-label">平均步数</span>
          <span className="history-kpi-val tabular">{avgSteps === null ? "—" : avgSteps.toFixed(1)}</span>
          <span className="history-kpi-sub tabular">累计 {fmtNum(runs?.steps ?? 0)} 步</span>
        </div>
      </div>
      <div className="history-kpi-bar" aria-label="用量汇总">
        <div className="history-kpi">
          <span className="history-kpi-label">投屏流量</span>
          <span className="history-kpi-val tabular">{fmtBytes(usage?.ws_bytes ?? 0)}</span>
          <span className="history-kpi-sub tabular">时长 {fmtDuration(usage?.stream_secs ?? 0)}</span>
        </div>
        <div className="history-kpi">
          <span className="history-kpi-label">模型流量</span>
          <span className="history-kpi-val tabular">{fmtBytes(usage ? llmBytes(usage) : 0)}</span>
          <span className="history-kpi-sub tabular">
            ↑ {fmtBytes(usage?.llm_req_bytes ?? 0)} · ↓ {fmtBytes(usage?.llm_resp_bytes ?? 0)}
          </span>
        </div>
        <div className="history-kpi">
          <span className="history-kpi-label">模型调用成功率</span>
          <span className="history-kpi-val tabular">{fmtPct(callOk)}</span>
          <span className="history-kpi-sub tabular">
            共 {fmtNum(usage?.llm_calls ?? 0)} 次 · 失败 {fmtNum(usage?.llm_errors ?? 0)}
          </span>
        </div>
        <div className="history-kpi">
          <span className="history-kpi-label">Token</span>
          <span className="history-kpi-val tabular">
            {fmtNum((usage?.prompt_tokens ?? 0) + (usage?.completion_tokens ?? 0))}
          </span>
          <span className="history-kpi-sub tabular">
            入 {fmtNum(usage?.prompt_tokens ?? 0)} · 出 {fmtNum(usage?.completion_tokens ?? 0)}
          </span>
        </div>
      </div>

      <div className="stats-grid">
        <Card
          title="每日任务结果"
          insight={hasRuns ? `近 ${days} 天共 ${fmtNum(runs!.runs)} 次，完成 ${fmtNum(runs!.finished)} 次` : undefined}
        >
          {loading || !options ? <Empty text={loading ? "加载中…" : loadError ? "统计加载失败，稍后自动重试" : "暂无数据"} /> : hasRuns ? (
            <EChart option={options.taskDaily} label="每日任务结果堆叠柱状图" />
          ) : (
            <Empty text="还没有任务记录，运行一次任务后这里会出现数据" />
          )}
        </Card>
        <Card
          title="每日任务成功率"
          insight={hasRuns ? `整体 ${fmtPct(successRate)}；没有任务的日期显示为断点` : undefined}
        >
          {loading || !options ? <Empty text={loading ? "加载中…" : loadError ? "统计加载失败，稍后自动重试" : "暂无数据"} /> : hasRuns ? (
            <EChart option={options.rateDaily} label="每日任务成功率折线图" />
          ) : (
            <Empty text="还没有任务记录" />
          )}
        </Card>
        <Card
          title="每日流量：投屏与模型"
          insight={hasUsage ? `合计 ${fmtBytes((usage?.ws_bytes ?? 0) + (usage ? llmBytes(usage) : 0))}` : undefined}
        >
          {loading || !options ? <Empty text={loading ? "加载中…" : loadError ? "统计加载失败，稍后自动重试" : "暂无数据"} /> : hasUsage ? (
            <EChart option={options.traffic} label="每日流量堆叠柱状图" />
          ) : (
            <Empty text="打开投屏或运行任务后开始累计流量" />
          )}
        </Card>
        <Card title="设备流量占比" insight={hasUsage ? "投屏 + 模型流量，前 5 台设备" : undefined}>
          {loading || !options ? <Empty text={loading ? "加载中…" : loadError ? "统计加载失败，稍后自动重试" : "暂无数据"} /> : options.hasDevices ? (
            <EChart option={options.donut} label="设备流量占比环形图" />
          ) : (
            <Empty />
          )}
        </Card>
        <Card
          title="每日 Token 消耗"
          insight={usage?.prompt_tokens || usage?.completion_tokens ? "模型接口未返回 usage 时记为 0" : undefined}
        >
          {loading || !options ? <Empty text={loading ? "加载中…" : loadError ? "统计加载失败，稍后自动重试" : "暂无数据"} /> : usage?.prompt_tokens || usage?.completion_tokens ? (
            <EChart option={options.tokens} label="每日 Token 堆叠柱状图" />
          ) : (
            <Empty text="暂无 Token 数据（模型接口需返回 usage）" />
          )}
        </Card>
        <Card title="最常执行的任务" insight="按运行次数排序，显示成功率">
          <div className="table-scroll">
            <table className="bx-table bx-table-compact" aria-label="常用任务">
              <thead>
                <tr>
                  <th scope="col">任务</th>
                  <th scope="col">次数</th>
                  <th scope="col">成功率</th>
                </tr>
              </thead>
              <tbody>
                {!data?.runs.top_tasks.length ? (
                  <tr className="row-empty">
                    <td colSpan={3} className="table-empty-cell">
                      暂无数据
                    </td>
                  </tr>
                ) : (
                  data.runs.top_tasks.map((t) => (
                    <tr key={t.key}>
                      <td title={t.key} style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {t.key}
                      </td>
                      <td className="tabular">{fmtNum(t.runs)}</td>
                      <td className="tabular">{fmtPct(pct(t.finished, finishedRuns(t)))}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {/* Low-frequency detail goes behind progressive disclosure. */}
      <details className="stats-details">
        <summary>按设备明细</summary>
        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="按设备统计">
            <thead>
              <tr>
                <th scope="col">设备</th>
                <th scope="col">任务数</th>
                <th scope="col">成功率</th>
                <th scope="col">平均步数</th>
                <th scope="col">投屏流量</th>
                <th scope="col">投屏时长</th>
                <th scope="col">模型流量</th>
                <th scope="col">调用 / 失败</th>
                <th scope="col">Token</th>
              </tr>
            </thead>
            <tbody>
              {!deviceRows.length ? (
                <tr className="row-empty">
                  <td colSpan={9} className="table-empty-cell">
                    暂无数据
                  </td>
                </tr>
              ) : (
                deviceRows.map(([serial, { usage: u, run: r }]) => (
                  <tr key={serial}>
                    <td>{serial}</td>
                    <td className="tabular">{fmtNum(r?.runs ?? 0)}</td>
                    <td className="tabular">{r ? fmtPct(pct(r.finished, finishedRuns(r))) : "—"}</td>
                    <td className="tabular">{r && r.runs ? (r.steps / r.runs).toFixed(1) : "—"}</td>
                    <td className="tabular">{fmtBytes(u?.ws_bytes ?? 0)}</td>
                    <td className="tabular">{fmtDuration(u?.stream_secs ?? 0)}</td>
                    <td className="tabular">{fmtBytes(u ? llmBytes(u) : 0)}</td>
                    <td className="tabular">
                      {fmtNum(u?.llm_calls ?? 0)} / {fmtNum(u?.llm_errors ?? 0)}
                    </td>
                    <td className="tabular">{fmtNum((u?.prompt_tokens ?? 0) + (u?.completion_tokens ?? 0))}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );

  if (embedded) {
    return (
      <div
        className="sub-view"
        id="histViewStats"
        hidden={!visible}
        data-enter={visible ? enterDir : undefined}
      >
        {content}
      </div>
    );
  }

  return (
    <section
      className="tab-panel"
      id="panelStats"
      role="tabpanel"
      aria-labelledby="tabStats"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      {content}
    </section>
  );
}
