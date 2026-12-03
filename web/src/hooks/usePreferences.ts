import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type {
  CollectFieldSpec,
  PreferencesState,
  ProfileUpdateConfig,
  ProviderPreset,
  ResolvedTheme,
  ThemeMode,
} from "../types";

export const DEFAULT_PROFILE_UPDATE_PREF: ProfileUpdateConfig = {
  enabled: false,
  update_avatar: true,
  update_nickname: true,
  avatar_mode: "pool",
  avatar_provider: "dicebear_lorelei",
  avatar_custom_url: "",
  avatar_custom_json_path: "",
  avatar_group: "",
  nickname_mode: "pool",
  nickname_style: "mixed",
  nickname_custom_url: "",
  nickname_custom_json_path: "",
  cleanup_avatar: true,
};

export const PREF_KEY = "phone-adb-agent.carbon.prefs.v1";

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function hasSavedPrefsInStorage(): boolean {
  try {
    return Boolean(localStorage.getItem(PREF_KEY));
  } catch {
    return false;
  }
}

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
  model: "qwen3.8-flash",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  apiKey: "",
  maxSteps: "150",
  maxDuration: "3600",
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
  personaId: "",
  libraryId: "",
  commentMode: "hybrid",
  promoIntent: "",
  collectTemplateId: "",
  collectFields: [],
  profileUpdate: DEFAULT_PROFILE_UPDATE_PREF,
  previewMaxSize: "900",
  previewMaxFps: "60",
  previewBitrate: "",
  showTelemetry: false,
  inputFocusDir: "left",
  themeMode: "system",
};

function normalizePrefs(raw: unknown): PreferencesState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return DEFAULT_PREFS;
  }
  const parsed = raw as Partial<PreferencesState>;
  return {
    ...DEFAULT_PREFS,
    ...parsed,
    provider: typeof parsed.provider === "string" && parsed.provider ? parsed.provider : DEFAULT_PREFS.provider,
    model: typeof parsed.model === "string" ? parsed.model : DEFAULT_PREFS.model,
    baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : DEFAULT_PREFS.baseUrl,
    apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : DEFAULT_PREFS.apiKey,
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
    personaId: parsed.personaId !== undefined ? String(parsed.personaId) : DEFAULT_PREFS.personaId,
    libraryId: parsed.libraryId !== undefined ? String(parsed.libraryId) : DEFAULT_PREFS.libraryId,
    commentMode:
      parsed.commentMode === "ai_only" ||
      parsed.commentMode === "library_only" ||
      parsed.commentMode === "hybrid"
        ? parsed.commentMode
        : DEFAULT_PREFS.commentMode,
    promoIntent: parsed.promoIntent !== undefined ? String(parsed.promoIntent) : DEFAULT_PREFS.promoIntent,
    collectTemplateId:
      parsed.collectTemplateId !== undefined ? String(parsed.collectTemplateId) : DEFAULT_PREFS.collectTemplateId,
    collectFields: Array.isArray(parsed.collectFields)
      ? (parsed.collectFields as unknown[])
          .map((item): CollectFieldSpec | null => {
            if (typeof item === "string") {
              const s = item.trim();
              return s ? { key: s, label: s } : null;
            }
            if (item && typeof item === "object") {
              const obj = item as Partial<CollectFieldSpec>;
              const key = String(obj.key ?? "").trim();
              const label = String(obj.label ?? "").trim() || key;
              return key ? { key, label } : null;
            }
            return null;
          })
          .filter((x): x is CollectFieldSpec => x !== null)
      : DEFAULT_PREFS.collectFields,
    profileUpdate:
      parsed.profileUpdate && typeof parsed.profileUpdate === "object"
        ? {
            ...DEFAULT_PROFILE_UPDATE_PREF,
            ...parsed.profileUpdate,
            enabled: false, // 仅由任务模板启用，不从缓存恢复
            update_avatar:
              parsed.profileUpdate.update_avatar === undefined ? true : Boolean(parsed.profileUpdate.update_avatar),
            update_nickname:
              parsed.profileUpdate.update_nickname === undefined
                ? true
                : Boolean(parsed.profileUpdate.update_nickname),
            avatar_mode: parsed.profileUpdate.avatar_mode === "api" ? "api" : "pool",
            nickname_mode:
              parsed.profileUpdate.nickname_mode === "generate" ||
              parsed.profileUpdate.nickname_mode === "custom_api"
                ? parsed.profileUpdate.nickname_mode
                : "pool",
            cleanup_avatar:
              parsed.profileUpdate.cleanup_avatar === undefined
                ? true
                : Boolean(parsed.profileUpdate.cleanup_avatar),
          }
        : DEFAULT_PROFILE_UPDATE_PREF,
    previewMaxSize: parsed.previewMaxSize ? String(parsed.previewMaxSize) : DEFAULT_PREFS.previewMaxSize,
    previewMaxFps: parsed.previewMaxFps ? String(parsed.previewMaxFps) : DEFAULT_PREFS.previewMaxFps,
    previewBitrate: parsed.previewBitrate !== undefined ? String(parsed.previewBitrate) : DEFAULT_PREFS.previewBitrate,
    showTelemetry: typeof parsed.showTelemetry === "boolean" ? parsed.showTelemetry : DEFAULT_PREFS.showTelemetry,
    inputFocusDir: DEFAULT_PREFS.inputFocusDir,
    themeMode:
      parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system"
        ? parsed.themeMode
        : DEFAULT_PREFS.themeMode,
  };
}

function loadInitialPrefs(): PreferencesState {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return DEFAULT_PREFS;
    return normalizePrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_PREFS;
  }
}

export function usePreferences(presets: ProviderPreset[]) {
  const [prefs, setPrefs] = useState<PreferencesState>(loadInitialPrefs);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(getSystemTheme);
  const [serverSyncReady, setServerSyncReady] = useState(false);
  const resolvedTheme = resolveTheme(prefs.themeMode, systemTheme);
  const hadStoredPrefsRef = useRef<boolean>(hasSavedPrefsInStorage());
  const serverHasPrefsRef = useRef<boolean>(false);
  const userTouchedModelRef = useRef<boolean>(false);
  const autoSelectedLocalRef = useRef<boolean>(false);
  const dirtyFieldsRef = useRef<Set<keyof PreferencesState>>(new Set());
  const skipNextPutRef = useRef<boolean>(false);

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
    let cancelled = false;
    (async () => {
      try {
        const res = await api<{ preferences: Record<string, unknown> | null }>("/api/preferences");
        if (cancelled) return;
        if (res.preferences && typeof res.preferences === "object") {
          const serverPrefs = normalizePrefs(res.preferences);
          serverHasPrefsRef.current = true;
          hadStoredPrefsRef.current = true;
          if (dirtyFieldsRef.current.size === 0) {
            skipNextPutRef.current = true;
          }
          setPrefs((prev) => {
            if (dirtyFieldsRef.current.size === 0) return serverPrefs;
            const merged = { ...serverPrefs };
            for (const key of dirtyFieldsRef.current) {
              (merged as Record<string, unknown>)[key] = prev[key];
            }
            return merged;
          });
        } else if (!hadStoredPrefsRef.current && dirtyFieldsRef.current.size === 0) {
          // 全新环境（服务端与本地均无历史配置），等待预设发现后再按需落库
          skipNextPutRef.current = true;
        }
      } catch {
        // 服务端不可用时退回 localStorage
      } finally {
        if (!cancelled) {
          setServerSyncReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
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
    if (!serverSyncReady) return;
    if (skipNextPutRef.current) {
      skipNextPutRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      void api("/api/preferences", {
        method: "PUT",
        body: JSON.stringify({ preferences: prefs }),
      }).catch(() => {
        // ignore transient sync error
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [prefs, resolvedTheme, serverSyncReady]);

  useEffect(() => {
    if (!presets.length || !serverSyncReady) return;
    setPrefs((prev) => {
      // On a fresh session (no stored prefs in DB or localStorage), prefer an auto-discovered local/env VLM preset.
      if (
        !hadStoredPrefsRef.current &&
        !serverHasPrefsRef.current &&
        !userTouchedModelRef.current &&
        !autoSelectedLocalRef.current
      ) {
        const discovered = presets.find((p) => p.source === "local_service" || p.source === "env");
        if (discovered) {
          autoSelectedLocalRef.current = true;
          return {
            ...prev,
            provider: discovered.id,
            baseUrl: discovered.base_url,
            model: discovered.default_model,
          };
        }
      }

      if (presets.some((p) => p.id === prev.provider)) return prev;

      const byUrl = prev.baseUrl
        ? presets.find((p) => normalizeUrl(p.base_url) === normalizeUrl(prev.baseUrl))
        : undefined;
      if (byUrl) {
        return { ...prev, provider: byUrl.id };
      }

      if (prev.baseUrl.trim() && prev.model.trim()) {
        return prev.provider === "custom" ? prev : { ...prev, provider: "custom" };
      }

      const first = presets[0]!;
      return {
        ...prev,
        provider: first.id,
        baseUrl: prev.baseUrl || first.base_url,
        model: prev.model || first.default_model,
      };
    });
  }, [presets, serverSyncReady]);

  const updatePref = useCallback(<K extends keyof PreferencesState>(key: K, value: PreferencesState[K]) => {
    dirtyFieldsRef.current.add(key);
    if (key === "provider" || key === "model" || key === "baseUrl" || key === "apiKey") {
      userTouchedModelRef.current = true;
    }
    setPrefs((prev) => ({ ...prev, [key]: value }));
  }, []);

  const selectProvider = useCallback(
    (providerId: string) => {
      userTouchedModelRef.current = true;
      dirtyFieldsRef.current.add("provider");
      if (providerId === "custom") {
        setPrefs((prev) => ({ ...prev, provider: "custom" }));
        return;
      }
      dirtyFieldsRef.current.add("baseUrl");
      dirtyFieldsRef.current.add("model");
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
    dirtyFieldsRef.current.add("maxSteps");
    dirtyFieldsRef.current.add("maxDuration");
    dirtyFieldsRef.current.add("maxSameScreen");
    dirtyFieldsRef.current.add("stepDelay");
    dirtyFieldsRef.current.add("confirmSensitive");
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
