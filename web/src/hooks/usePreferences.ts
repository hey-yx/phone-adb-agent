import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type {
  PreferencesState,
  ProviderPreset,
  ResolvedTheme,
  ThemeMode,
} from "../types";
import {
  applyApiKeyUpdate,
  applyProviderSelection,
  DEFAULT_PREFS,
  DEFAULT_PROFILE_UPDATE_PREF,
  normalizePrefs,
} from "../utils/preferences";

export { applyApiKeyUpdate, applyProviderSelection, DEFAULT_PREFS, DEFAULT_PROFILE_UPDATE_PREF, normalizePrefs };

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
              if (key === "apiKeysByProvider") {
                merged.apiKeysByProvider = {
                  ...serverPrefs.apiKeysByProvider,
                  ...prev.apiKeysByProvider,
                };
              } else {
                (merged as Record<string, unknown>)[key] = prev[key];
              }
            }
            if (
              dirtyFieldsRef.current.has("provider") &&
              !dirtyFieldsRef.current.has("apiKey")
            ) {
              merged.apiKey = merged.apiKeysByProvider[merged.provider] ?? "";
            } else if (dirtyFieldsRef.current.has("apiKey")) {
              merged.apiKeysByProvider = {
                ...merged.apiKeysByProvider,
                [merged.provider]: merged.apiKey,
              };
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
            apiKey: prev.apiKeysByProvider[discovered.id] ?? "",
          };
        }
      }

      if (presets.some((p) => p.id === prev.provider)) return prev;

      const byUrl = prev.baseUrl
        ? presets.find((p) => normalizeUrl(p.base_url) === normalizeUrl(prev.baseUrl))
        : undefined;
      if (byUrl) {
        const hasTargetKey = Object.prototype.hasOwnProperty.call(prev.apiKeysByProvider, byUrl.id);
        const effectiveKey = hasTargetKey ? prev.apiKeysByProvider[byUrl.id]! : prev.apiKey;
        const nextKeys =
          !hasTargetKey && effectiveKey
            ? { ...prev.apiKeysByProvider, [byUrl.id]: effectiveKey }
            : prev.apiKeysByProvider;
        return {
          ...prev,
          provider: byUrl.id,
          apiKey: effectiveKey,
          apiKeysByProvider: nextKeys,
        };
      }

      if (prev.baseUrl.trim() && prev.model.trim()) {
        if (prev.provider === "custom") return prev;
        const nextKeys = {
          ...prev.apiKeysByProvider,
          [prev.provider]: prev.apiKey,
        };
        return { ...prev, provider: "custom", apiKeysByProvider: nextKeys };
      }

      const first = presets[0]!;
      return {
        ...prev,
        provider: first.id,
        baseUrl: prev.baseUrl || first.base_url,
        model: prev.model || first.default_model,
        apiKey: prev.apiKeysByProvider[first.id] ?? "",
      };
    });
  }, [presets, serverSyncReady]);

  const updatePref = useCallback(<K extends keyof PreferencesState>(key: K, value: PreferencesState[K]) => {
    dirtyFieldsRef.current.add(key);
    if (key === "provider" || key === "model" || key === "baseUrl" || key === "apiKey") {
      userTouchedModelRef.current = true;
    }
    if (key === "apiKey") {
      dirtyFieldsRef.current.add("apiKeysByProvider");
      setPrefs((prev) => applyApiKeyUpdate(prev, value as string));
      return;
    }
    setPrefs((prev) => ({ ...prev, [key]: value }));
  }, []);

  const selectProvider = useCallback(
    (providerId: string) => {
      userTouchedModelRef.current = true;
      dirtyFieldsRef.current.add("provider");
      dirtyFieldsRef.current.add("apiKey");
      dirtyFieldsRef.current.add("apiKeysByProvider");
      if (providerId !== "custom") {
        dirtyFieldsRef.current.add("baseUrl");
        dirtyFieldsRef.current.add("model");
      }
      setPrefs((prev) => applyProviderSelection(prev, providerId, presets));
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
