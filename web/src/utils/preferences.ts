import type {
  CollectFieldSpec,
  PreferencesState,
  ProfileUpdateConfig,
  ProviderPreset,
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

export const DEFAULT_PREFS: PreferencesState = {
  provider: "qwen",
  model: "qwen3.8-flash",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  apiKey: "",
  apiKeysByProvider: {},
  maxSteps: "300",
  maxDuration: "3600",
  maxSameScreen: "4",
  stepDelay: "0.4",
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
  memoryEnabled: false,
  hybridMode: true,
  autoPushCommentImage: true,
  accountId: "",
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

function sanitizeApiKeysMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key === "string" && key && typeof val === "string") {
      out[key] = val;
    }
  }
  return out;
}

export function applyApiKeyUpdate(prev: PreferencesState, value: string): PreferencesState {
  return {
    ...prev,
    apiKey: value,
    apiKeysByProvider: {
      ...prev.apiKeysByProvider,
      [prev.provider]: value,
    },
  };
}

export function applyProviderSelection(
  prev: PreferencesState,
  providerId: string,
  presets: ProviderPreset[],
): PreferencesState {
  const nextKeys: Record<string, string> = {
    ...prev.apiKeysByProvider,
    [prev.provider]: prev.apiKey,
  };
  if (providerId === "custom") {
    return {
      ...prev,
      provider: "custom",
      apiKey: nextKeys.custom ?? "",
      apiKeysByProvider: nextKeys,
    };
  }
  const preset = presets.find((p) => p.id === providerId);
  return {
    ...prev,
    provider: providerId,
    baseUrl: preset ? preset.base_url : prev.baseUrl,
    model: preset ? preset.default_model : prev.model,
    apiKey: nextKeys[providerId] ?? "",
    apiKeysByProvider: nextKeys,
  };
}

export function normalizePrefs(raw: unknown): PreferencesState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return DEFAULT_PREFS;
  }
  const parsed = raw as Partial<PreferencesState>;
  const provider =
    typeof parsed.provider === "string" && parsed.provider ? parsed.provider : DEFAULT_PREFS.provider;
  const legacyApiKey = typeof parsed.apiKey === "string" ? parsed.apiKey : DEFAULT_PREFS.apiKey;
  const apiKeysByProvider = sanitizeApiKeysMap(parsed.apiKeysByProvider);
  const hasProviderEntry = Object.prototype.hasOwnProperty.call(apiKeysByProvider, provider);
  if (!hasProviderEntry && legacyApiKey) {
    apiKeysByProvider[provider] = legacyApiKey;
  }
  const activeApiKey = hasProviderEntry ? apiKeysByProvider[provider]! : legacyApiKey;
  return {
    ...DEFAULT_PREFS,
    ...parsed,
    provider,
    model: typeof parsed.model === "string" ? parsed.model : DEFAULT_PREFS.model,
    baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : DEFAULT_PREFS.baseUrl,
    apiKey: activeApiKey,
    apiKeysByProvider,
    maxSteps: parsed.maxSteps ? String(parsed.maxSteps) : DEFAULT_PREFS.maxSteps,
    maxDuration: parsed.maxDuration !== undefined ? String(parsed.maxDuration) : DEFAULT_PREFS.maxDuration,
    maxSameScreen: parsed.maxSameScreen !== undefined ? String(parsed.maxSameScreen) : DEFAULT_PREFS.maxSameScreen,
    stepDelay: parsed.stepDelay ? String(parsed.stepDelay) : DEFAULT_PREFS.stepDelay,
    targetRounds: parsed.targetRounds ? String(parsed.targetRounds) : DEFAULT_PREFS.targetRounds,
    roundDelay: parsed.roundDelay !== undefined ? String(parsed.roundDelay) : DEFAULT_PREFS.roundDelay,
    rotateIpEvery: parsed.rotateIpEvery !== undefined ? String(parsed.rotateIpEvery) : DEFAULT_PREFS.rotateIpEvery,
    vlmMaxSide: parsed.vlmMaxSide ? String(parsed.vlmMaxSide) : DEFAULT_PREFS.vlmMaxSide,
    appUserId: parsed.appUserId !== undefined ? String(parsed.appUserId) : DEFAULT_PREFS.appUserId,
    hybridMode: parsed.hybridMode !== undefined ? Boolean(parsed.hybridMode) : DEFAULT_PREFS.hybridMode,
    autoPushCommentImage:
      parsed.autoPushCommentImage !== undefined
        ? Boolean(parsed.autoPushCommentImage)
        : DEFAULT_PREFS.autoPushCommentImage,
    memoryEnabled: parsed.memoryEnabled !== undefined ? Boolean(parsed.memoryEnabled) : DEFAULT_PREFS.memoryEnabled,
    accountId: parsed.accountId !== undefined ? String(parsed.accountId) : DEFAULT_PREFS.accountId,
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
