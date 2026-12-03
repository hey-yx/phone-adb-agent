import { useEffect, useRef, useState } from "react";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { AriaComponent, GridComponent, LegendComponent, TitleComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsCoreOption } from "echarts/core";

echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, TitleComponent, AriaComponent, CanvasRenderer]);

/** Chart palette (see docs: Carbon dataviz = sequential categorical order, alert colors only for status). */
export const CHART_COLORS = {
  stream: "#0052d9", // TDesign brand Blue7 — 投屏
  model: "#8e56dd", // TDesign Purple6 — 模型
  cyan: "#029cd4", // TDesign Cyan5
  success: "#2ba471", // TDesign Green5
  warning: "#e37318", // TDesign Orange5
  danger: "#d54941", // TDesign Red6
} as const;

export interface ChartTheme {
  fg: string;
  fgMuted: string;
  grid: string;
  surface: string;
  font: string;
}

function readTheme(): ChartTheme {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    fg: v("--fg-primary", "#161616"),
    fgMuted: v("--fg-secondary", "#525866"),
    grid: v("--border-default", "#dddddd"),
    surface: v("--bg-canvas", "#fafbfd"),
    font: v("--font-sans", "sans-serif"),
  };
}

/** Re-reads CSS tokens whenever the app theme attribute flips (light/dark). */
export function useChartTheme(): ChartTheme {
  const [theme, setTheme] = useState<ChartTheme>(readTheme);
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(readTheme()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

interface EChartProps {
  option: EChartsCoreOption;
  height?: number;
  /** Accessible label; ECharts aria generates the detailed description. */
  label: string;
}

export function EChart({ option, height = 240, label }: EChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0) chart.resize();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  return <div ref={ref} role="img" aria-label={label} style={{ width: "100%", height }} />;
}
