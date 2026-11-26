import { useCallback, useEffect, useState } from "react";
import type { PreferencesState, ProviderPreset, ResolvedTheme, ThemeMode } from "../types";

export const PREF_KEY = "phone-adb-agent.carbon.prefs.v1";

function getSystemTheme(): ResolvedTheme {
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

function resolveTheme(mode: ThemeMode, systemTheme: ResolvedTheme): ResolvedTheme {
  return mode === "system" ? systemTheme : mode;
}

export const DEFAULT_PREFS: PreferencesState = {
  provider: "qwen",
  model: "qwen-vl-max",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  apiKey: "",
  maxSteps: "150",
  maxDuration: "600",
  maxSameScreen: "4",
  stepDelay: "1.0",
  confirmSensitive: true,
  taskInput: "",
  loopMode: "once",
  targetRounds: "10",
  roundDelay: "2",
  rotateIpEvery: "0",
  useScrcpy: true,
  useUiTree: true,
  vlmMaxSide: "896",
  appUserId: "",
  reasoningEffort: "",
  previewMaxSize: "900",
  previewMaxFps: "60",
  previewBitrate: "",
  showTelemetry: true,
  inputFocusDir: "center",
  themeMode: "system",
};

function loadInitialPrefs(): PreferencesState {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<PreferencesState>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      maxSteps: parsed.maxSteps ? String(parsed.maxSteps) : DEFAULT_PREFS.maxSteps,
      maxDuration: parsed.maxDuration !== undefined ? String(parsed.maxDuration) : DEFAULT_PREFS.maxDuration,
      maxSameScreen: parsed.maxSameScreen !== undefined ? String(parsed.maxSameScreen) : DEFAULT_PREFS.maxSameScreen,
      stepDelay: parsed.stepDelay ? String(parsed.stepDelay) : DEFAULT_PREFS.stepDelay,
      targetRounds: parsed.targetRounds ? String(parsed.targetRounds) : DEFAULT_PREFS.targetRounds,
      roundDelay: parsed.roundDelay !== undefined ? String(parsed.roundDelay) : DEFAULT_PREFS.roundDelay,
      rotateIpEvery: parsed.rotateIpEvery !== undefined ? String(parsed.rotateIpEvery) : DEFAULT_PREFS.rotateIpEvery,
      vlmMaxSide: parsed.vlmMaxSide ? String(parsed.vlmMaxSide) : DEFAULT_PREFS.vlmMaxSide,
      appUserId: parsed.appUserId !== undefined ? String(parsed.appUserId) : DEFAULT_PREFS.appUserId,
      reasoningEffort:
        parsed.reasoningEffort === "none" ||
        parsed.reasoningEffort === "low" ||
        parsed.reasoningEffort === "medium" ||
        parsed.reasoningEffort === "high"
          ? parsed.reasoningEffort
          : DEFAULT_PREFS.reasoningEffort,
      previewMaxSize: parsed.previewMaxSize ? String(parsed.previewMaxSize) : DEFAULT_PREFS.previewMaxSize,
      previewMaxFps: parsed.previewMaxFps ? String(parsed.previewMaxFps) : DEFAULT_PREFS.previewMaxFps,
      previewBitrate: parsed.previewBitrate !== undefined ? String(parsed.previewBitrate) : DEFAULT_PREFS.previewBitrate,
      showTelemetry: typeof parsed.showTelemetry === "boolean" ? parsed.showTelemetry : DEFAULT_PREFS.showTelemetry,
      inputFocusDir: parsed.inputFocusDir === "left" ? "left" : "center",
      themeMode:
        parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system"
          ? parsed.themeMode
          : DEFAULT_PREFS.themeMode,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function usePreferences(presets: ProviderPreset[]) {
  const [prefs, setPrefs] = useState<PreferencesState>(loadInitialPrefs);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(getSystemTheme);
  const resolvedTheme = resolveTheme(prefs.themeMode, systemTheme);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemTheme(mq.matches ? "dark" : "light");
    sync();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.inputFocusDir = prefs.inputFocusDir;
      document.documentElement.dataset.themeMode = prefs.themeMode;
      document.documentElement.dataset.theme = resolvedTheme;
    }
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
  }, [prefs, resolvedTheme]);

  useEffect(() => {
    if (!presets.length) return;
    setPrefs((prev) => {
      if (presets.some((p) => p.id === prev.provider)) return prev;
      const first = presets[0]!;
      return {
        ...prev,
        provider: first.id,
        baseUrl: prev.baseUrl || first.base_url,
        model: prev.model || first.default_model,
      };
    });
  }, [presets]);

  const updatePref = useCallback(<K extends keyof PreferencesState>(key: K, value: PreferencesState[K]) => {
    setPrefs((prev) => ({ ...prev, [key]: value }));
  }, []);

  const selectProvider = useCallback(
    (providerId: string) => {
      const preset = presets.find((p) => p.id === providerId);
      setPrefs((prev) => ({
        ...prev,
        provider: providerId,
        baseUrl: preset ? preset.base_url : prev.baseUrl,
        model: preset ? preset.default_model : prev.model,
      }));
    },
    [presets],
  );

  const resetSafetyDefaults = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      maxSteps: DEFAULT_PREFS.maxSteps,
      maxDuration: DEFAULT_PREFS.maxDuration,
      maxSameScreen: DEFAULT_PREFS.maxSameScreen,
      stepDelay: DEFAULT_PREFS.stepDelay,
      confirmSensitive: DEFAULT_PREFS.confirmSensitive,
    }));
  }, []);

  return { prefs, setPrefs, updatePref, selectProvider, resetSafetyDefaults, resolvedTheme };
}
