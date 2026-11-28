import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { api } from "../api/client";
import { BaseModal, useModalPresence } from "./BaseModal";
import type {
  AvatarProviderId,
  AvatarProviderMeta,
  NicknameStyleId,
  NicknameStyleMeta,
  PersonaRecord,
  ProfileAvatarRecord,
  ProfileNicknameRecord,
} from "../types";

interface ProfileAssetsPanelProps {
  visible: boolean;
  avatarProviders: AvatarProviderMeta[];
  nicknameStyles: NicknameStyleMeta[];
  personas: PersonaRecord[];
  apiKey: string;
  baseUrl: string;
  model: string;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

type NicknameSourceMode = "offline" | "ai" | "custom_api";

interface SavedProfileSources {
  avatarProvider: AvatarProviderId;
  avatarCount: string;
  avatarCustomUrl: string;
  avatarCustomJsonPath: string;
  nicknameStyle: NicknameStyleId;
  nicknameCount: string;
  nicknameSourceMode: NicknameSourceMode;
  nicknameTopic: string;
  nickApiUrl: string;
  nickApiJsonPath: string;
}

const SOURCE_PREF_KEY = "phone-adb-agent.profile-sources.v3";
const MAX_BATCH_COUNT = 256;
const DEFAULT_AVATAR_COUNT = 32;
const DEFAULT_NICKNAME_COUNT = 64;

const DEFAULT_SOURCES: SavedProfileSources = {
  avatarProvider: "dicebear_lorelei",
  avatarCount: String(DEFAULT_AVATAR_COUNT),
  avatarCustomUrl: "",
  avatarCustomJsonPath: "",
  nicknameStyle: "mixed",
  nicknameCount: String(DEFAULT_NICKNAME_COUNT),
  nicknameSourceMode: "offline",
  nicknameTopic: "",
  nickApiUrl: "",
  nickApiJsonPath: "",
};

function clampBatchCount(raw: string | number | undefined, fallback: number, max = MAX_BATCH_COUNT): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(max, Math.max(1, Math.round(num)));
}

function loadSavedSources(): SavedProfileSources {
  try {
    const raw = localStorage.getItem(SOURCE_PREF_KEY);
    if (!raw) return DEFAULT_SOURCES;
    const parsed = JSON.parse(raw) as Partial<SavedProfileSources>;
    const rawProvider = typeof parsed.avatarProvider === "string" ? parsed.avatarProvider : "";
    const normalizedProvider: AvatarProviderId = rawProvider.startsWith("dicebear_")
      ? "dicebear_lorelei"
      : rawProvider === "picsum" || rawProvider === "robohash_cats" || rawProvider === "custom_api"
        ? rawProvider
        : DEFAULT_SOURCES.avatarProvider;
    return {
      ...DEFAULT_SOURCES,
      ...parsed,
      avatarProvider: normalizedProvider,
      avatarCount: String(clampBatchCount(parsed.avatarCount, DEFAULT_AVATAR_COUNT)),
      nicknameCount: String(clampBatchCount(parsed.nicknameCount, DEFAULT_NICKNAME_COUNT)),
      nicknameSourceMode:
        parsed.nicknameSourceMode === "ai" || parsed.nicknameSourceMode === "custom_api"
          ? parsed.nicknameSourceMode
          : "offline",
    };
  } catch {
    return DEFAULT_SOURCES;
  }
}

const SOURCE_LABELS: Record<string, string> = {
  upload: "本地上传",
  builtin_seed: "内置精选",
  generator: "风格生成",
  ai: "AI 起名",
  manual: "批量导入",
  custom_api: "自定义 API",
  auto: "自动补充",
  picsum: "Picsum 实拍",
  robohash_cats: "RoboHash 猫猫",
  dicebear_lorelei: "DiceBear·Umami",
};

function formatSourceLabel(src: string): string {
  const base = src.replace(/:fallback$/, "");
  const label = base.startsWith("dicebear_") ? "DiceBear·Umami" : (SOURCE_LABELS[base] ?? base);
  return src.endsWith(":fallback") ? `${label} (离线兜底)` : label;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function ProfileAssetsPanel({
  visible,
  avatarProviders,
  nicknameStyles,
  apiKey,
  baseUrl,
  model,
  onNotify,
}: ProfileAssetsPanelProps) {
  const [avatars, setAvatars] = useState<ProfileAvatarRecord[]>([]);
  const [nicknames, setNicknames] = useState<ProfileNicknameRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const [sources, setSources] = useState<SavedProfileSources>(loadSavedSources);
  const updateSource = <K extends keyof SavedProfileSources>(key: K, value: SavedProfileSources[K]) => {
    setSources((prev) => ({ ...prev, [key]: value }));
  };

  useEffect(() => {
    try {
      localStorage.setItem(SOURCE_PREF_KEY, JSON.stringify(sources));
    } catch {
      // ignore storage errors
    }
  }, [sources]);

  const [activeConfigModal, setActiveConfigModal] = useState<"avatar" | "nickname" | null>(null);
  const { rendered: renderedConfigModal, phase: configModalPhase } = useModalPresence(activeConfigModal);

  // Action states
  const [refreshingAvatars, setRefreshingAvatars] = useState(false);
  const [uploadingAvatars, setUploadingAvatars] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [nicknameFilter, setNicknameFilter] = useState<string>("all");
  const [refreshingNicknames, setRefreshingNicknames] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [importingBulk, setImportingBulk] = useState(false);

  const styleLabelMap = new Map(nicknameStyles.map((s) => [s.id, s.label]));
  const selectedProviderMeta = avatarProviders.find((p) => p.id === sources.avatarProvider);
  const selectedStyleMeta = nicknameStyles.find((s) => s.id === sources.nicknameStyle);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    try {
      const [avRes, nickRes] = await Promise.all([
        api<{ avatars?: ProfileAvatarRecord[] }>("/api/profile-assets/avatars"),
        api<{ nicknames?: ProfileNicknameRecord[] }>("/api/profile-assets/nicknames"),
      ]);
      setAvatars(avRes.avatars ?? []);
      setNicknames(nickRes.nicknames ?? []);
    } catch (err) {
      onNotify(`加载资料素材库失败: ${(err as Error).message}`, "error");
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (visible) {
      void loadAssets();
    }
  }, [visible, loadAssets]);

  const maxAvatarCount = selectedProviderMeta?.requires_network ? 24 : MAX_BATCH_COUNT;
  const maxNickCount =
    sources.nicknameSourceMode === "offline"
      ? MAX_BATCH_COUNT
      : sources.nicknameSourceMode === "ai"
        ? 50
        : 24;
  const parsedAvatarCount = clampBatchCount(sources.avatarCount, Math.min(DEFAULT_AVATAR_COUNT, maxAvatarCount), maxAvatarCount);
  const parsedNickCount = clampBatchCount(sources.nicknameCount, Math.min(DEFAULT_NICKNAME_COUNT, maxNickCount), maxNickCount);

  const handleRefreshAvatars = async () => {
    if (sources.avatarProvider === "custom_api" && !/^https?:\/\/\S+$/i.test(sources.avatarCustomUrl.trim())) {
      setActiveConfigModal("avatar");
      onNotify("请先在「配置源」中填写有效的自定义头像 API 地址", "error");
      return;
    }
    setRefreshingAvatars(true);
    try {
      const res = await api<{ added: number; fallback_count?: number }>("/api/profile-assets/avatars/fetch", {
        method: "POST",
        body: JSON.stringify({
          provider: sources.avatarProvider,
          count: parsedAvatarCount,
          custom_url: sources.avatarCustomUrl.trim(),
          custom_json_path: sources.avatarCustomJsonPath.trim(),
        }),
      });
      await loadAssets();
      if (res.fallback_count && res.fallback_count > 0) {
        onNotify(
          `外部头像接口网络不可达（${res.fallback_count} 张请求失败，已自动使用离线插画兜底），请检查网络或代理设置`,
          "error",
        );
      } else {
        onNotify(`已刷新 ${res.added} 张头像`, "success");
      }
    } catch (err) {
      onNotify(`头像接口请求失败，请检查网络或代理：${(err as Error).message}`, "error");
    } finally {
      setRefreshingAvatars(false);
    }
  };

  const handleUploadFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setUploadingAvatars(true);
    try {
      const items = await Promise.all(
        files.slice(0, 30).map(async (file) => ({
          data_url: await readFileAsDataUrl(file),
          label: file.name.replace(/\.[^.]+$/, ""),
        })),
      );
      const res = await api<{ added: number }>("/api/profile-assets/avatars/upload", {
        method: "POST",
        body: JSON.stringify({ items }),
      });
      await loadAssets();
      onNotify(`已上传 ${res.added} 张头像`, "success");
    } catch (err) {
      onNotify(`上传头像失败: ${(err as Error).message}`, "error");
    } finally {
      setUploadingAvatars(false);
    }
  };

  const handleDeleteAvatar = async (id: number) => {
    try {
      await api(`/api/profile-assets/avatars/${id}`, { method: "DELETE" });
      setAvatars((prev) => prev.filter((a) => a.id !== id));
    } catch (err) {
      onNotify(`删除头像失败: ${(err as Error).message}`, "error");
    }
  };

  const handleResetAvatarUsage = async () => {
    try {
      await api("/api/profile-assets/avatars/reset-usage", { method: "POST" });
      await loadAssets();
      onNotify("已重置头像使用计数", "info");
    } catch (err) {
      onNotify(`重置失败: ${(err as Error).message}`, "error");
    }
  };

  const handleClearAvatars = async () => {
    try {
      const res = await api<{ deleted: number }>("/api/profile-assets/avatars", { method: "DELETE" });
      setAvatars([]);
      onNotify(`已清空 ${res.deleted} 张头像`, "info");
    } catch (err) {
      onNotify(`清空头像失败: ${(err as Error).message}`, "error");
    }
  };

  const handleRefreshNicknames = async () => {
    const count = parsedNickCount;

    if (sources.nicknameSourceMode === "ai") {
      if (!model.trim() || !/^https?:\/\/\S+$/i.test(baseUrl.trim())) {
        onNotify("AI 起名需要先在「模型设置」中配置有效的模型与 Base URL", "error");
        return;
      }
      setRefreshingNicknames(true);
      try {
        const res = await api<{ added: number }>("/api/profile-assets/nicknames/generate-ai", {
          method: "POST",
          body: JSON.stringify({
            api_key: apiKey.trim(),
            base_url: baseUrl.trim(),
            model: model.trim(),
            style: sources.nicknameStyle,
            count,
            topic: sources.nicknameTopic.trim(),
          }),
        });
        await loadAssets();
        onNotify(`AI 已刷新 ${res.added} 个昵称`, "success");
      } catch (err) {
        onNotify(`AI 起名请求失败，请检查模型配置或网络：${(err as Error).message}`, "error");
      } finally {
        setRefreshingNicknames(false);
      }
      return;
    }

    if (sources.nicknameSourceMode === "custom_api") {
      if (!/^https?:\/\/\S+$/i.test(sources.nickApiUrl.trim())) {
        setActiveConfigModal("nickname");
        onNotify("请先在「配置源」中填写有效的外部名称 API 地址", "error");
        return;
      }
      setRefreshingNicknames(true);
      try {
        const res = await api<{ added: number }>("/api/profile-assets/nicknames/fetch-api", {
          method: "POST",
          body: JSON.stringify({
            url: sources.nickApiUrl.trim(),
            json_path: sources.nickApiJsonPath.trim(),
            style: sources.nicknameStyle,
            count,
          }),
        });
        await loadAssets();
        onNotify(`已从 API 刷新 ${res.added} 个昵称`, "success");
      } catch (err) {
        onNotify(`名称 API 请求失败，请检查网络或代理：${(err as Error).message}`, "error");
      } finally {
        setRefreshingNicknames(false);
      }
      return;
    }

    setRefreshingNicknames(true);
    try {
      const res = await api<{ added: number }>("/api/profile-assets/nicknames/generate", {
        method: "POST",
        body: JSON.stringify({
          style: sources.nicknameStyle,
          count,
        }),
      });
      await loadAssets();
      onNotify(
        res.added > 0 ? `已刷新 ${res.added} 个昵称` : "该风格暂无更多不重复组合，可切换风格或用 AI 起名",
        res.added > 0 ? "success" : "info",
      );
    } catch (err) {
      onNotify(`生成昵称失败: ${(err as Error).message}`, "error");
    } finally {
      setRefreshingNicknames(false);
    }
  };

  const handleBulkImportNicknames = async () => {
    if (!bulkText.trim()) {
      onNotify("请输入要导入的昵称，每行一个", "error");
      return;
    }
    setImportingBulk(true);
    try {
      const res = await api<{ added: number }>("/api/profile-assets/nicknames/bulk", {
        method: "POST",
        body: JSON.stringify({
          text: bulkText,
          style: sources.nicknameStyle,
        }),
      });
      setBulkText("");
      await loadAssets();
      onNotify(`已导入 ${res.added} 个新昵称`, "success");
    } catch (err) {
      onNotify(`导入失败: ${(err as Error).message}`, "error");
    } finally {
      setImportingBulk(false);
    }
  };

  const handleDeleteNickname = async (id: number) => {
    try {
      await api(`/api/profile-assets/nicknames/${id}`, { method: "DELETE" });
      setNicknames((prev) => prev.filter((n) => n.id !== id));
    } catch (err) {
      onNotify(`删除昵称失败: ${(err as Error).message}`, "error");
    }
  };

  const handleResetNicknameUsage = async () => {
    try {
      await api("/api/profile-assets/nicknames/reset-usage", { method: "POST" });
      await loadAssets();
      onNotify("已重置昵称使用计数", "info");
    } catch (err) {
      onNotify(`重置失败: ${(err as Error).message}`, "error");
    }
  };

  const handleClearNicknames = async () => {
    try {
      const qs = nicknameFilter !== "all" ? `?style=${encodeURIComponent(nicknameFilter)}` : "";
      const res = await api<{ deleted: number }>(`/api/profile-assets/nicknames${qs}`, {
        method: "DELETE",
      });
      await loadAssets();
      onNotify(`已清空 ${res.deleted} 个昵称`, "info");
    } catch (err) {
      onNotify(`清空昵称失败: ${(err as Error).message}`, "error");
    }
  };

  const visibleNicknames =
    nicknameFilter === "all" ? nicknames : nicknames.filter((n) => n.style === nicknameFilter);

  const shortProviderLabel =
    selectedProviderMeta?.label.replace(/（.*?）/g, "").trim() || sources.avatarProvider;
  const shortStyleLabel =
    selectedStyleMeta?.label.replace(/（.*?）/g, "").trim() || sources.nicknameStyle;
  const nickModeShort =
    sources.nicknameSourceMode === "ai"
      ? "AI"
      : sources.nicknameSourceMode === "custom_api"
        ? "外部 API"
        : "离线";

  const configModalNode = renderedConfigModal ? (
    <BaseModal
      open={activeConfigModal !== null}
      phase={configModalPhase}
      onClose={() => setActiveConfigModal(null)}
      title={renderedConfigModal === "avatar" ? "配置头像源" : "配置昵称源"}
      subtitle={
        renderedConfigModal === "avatar"
          ? "选择头像风格与单次刷新数量，保存后直接点「刷新」即可生成"
          : "选择生成方式、抖音/小红书风格与单次数量，保存后直接点「刷新」"
      }
      className="profile-config-modal"
      titleId="profileConfigModalTitle"
      footer={
        <>
          <button
            type="button"
            className="bx-modal-footer-btn is-secondary"
            onClick={() => setActiveConfigModal(null)}
          >
            关闭
          </button>
          <button
            type="button"
            className="bx-modal-footer-btn is-primary"
            disabled={renderedConfigModal === "avatar" ? refreshingAvatars : refreshingNicknames}
            onClick={() => {
              const target = renderedConfigModal;
              setActiveConfigModal(null);
              if (target === "avatar") {
                void handleRefreshAvatars();
              } else {
                void handleRefreshNicknames();
              }
            }}
          >
            {renderedConfigModal === "avatar"
              ? `保存并刷新 (${parsedAvatarCount})`
              : `保存并刷新 (${parsedNickCount})`}
          </button>
        </>
      }
    >
      {renderedConfigModal === "avatar" ? (
                  <div className="modal-form">
                    <div className="profile-fetch-row">
                      <label className="field" style={{ width: 170 }}>
                        <span className="field-label">{`每次刷新数量 (1~${maxAvatarCount})`}</span>
                        <span className="field-control">
                          <input
                            type="number"
                            className="input tabular"
                            min={1}
                            max={maxAvatarCount}
                            value={sources.avatarCount}
                            onChange={(e) => updateSource("avatarCount", e.target.value)}
                            onBlur={() => updateSource("avatarCount", String(parsedAvatarCount))}
                          />
                        </span>
                      </label>
                    </div>

                    <div className="field">
                      <span className="field-label">头像风格与来源</span>
                      <div className="profile-option-grid">
                        {avatarProviders.map((p) => {
                          const selected = p.id === sources.avatarProvider;
                          const cleanTitle = p.label.replace(/（.*?）/g, "").trim();
                          return (
                            <button
                              key={p.id}
                              type="button"
                              className={`profile-source-card${selected ? " is-selected" : ""}`}
                              onClick={() => {
                                const nextMax = p.requires_network ? 24 : MAX_BATCH_COUNT;
                                setSources((prev) => ({
                                  ...prev,
                                  avatarProvider: p.id,
                                  avatarCount: String(clampBatchCount(prev.avatarCount, Math.min(DEFAULT_AVATAR_COUNT, nextMax), nextMax)),
                                }));
                              }}
                            >
                              <img
                                src={`/api/profile-assets/providers/${p.id}/preview`}
                                alt={cleanTitle}
                                className="profile-option-thumb is-round"
                              />
                              <div className="profile-option-main">
                                <div className="profile-option-head-line">
                                  <span className="profile-option-title">{cleanTitle}</span>
                                  <span className={`profile-option-badge${p.requires_network ? " is-net" : ""}`}>
                                    {p.requires_network ? "需联网/代理" : "本地离线"}
                                  </span>
                                </div>
                                <div className="profile-option-desc">{p.description}</div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {sources.avatarProvider === "custom_api" && (
                      <div className="field-grid-2">
                        <label className="field">
                          <span className="field-label">自定义头像 API 地址</span>
                          <span className="field-control">
                            <input
                              type="url"
                              className="input"
                              placeholder="https://example.com/api/avatar"
                              value={sources.avatarCustomUrl}
                              onChange={(e) => updateSource("avatarCustomUrl", e.target.value)}
                            />
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">JSON 图片路径（直接返回图片流可留空）</span>
                          <span className="field-control">
                            <input
                              type="text"
                              className="input mono"
                              placeholder="如 data.url"
                              value={sources.avatarCustomJsonPath}
                              onChange={(e) => updateSource("avatarCustomJsonPath", e.target.value)}
                            />
                          </span>
                        </label>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="modal-form">
                    <div className="field-grid-2">
                      <label className="field">
                        <span className="field-label">生成方式</span>
                        <span className="field-control field-control-select">
                          <select
                            className="select"
                            value={sources.nicknameSourceMode}
                            onChange={(e) => {
                              const mode = e.target.value as NicknameSourceMode;
                              const nextMax = mode === "offline" ? MAX_BATCH_COUNT : mode === "ai" ? 50 : 24;
                              setSources((prev) => ({
                                ...prev,
                                nicknameSourceMode: mode,
                                nicknameCount: String(
                                  clampBatchCount(prev.nicknameCount, Math.min(DEFAULT_NICKNAME_COUNT, nextMax), nextMax),
                                ),
                              }));
                            }}
                          >
                            <option value="offline">离线生成（推荐·免网即用）</option>
                            <option value="ai">AI 按主题起名（垂直领域）</option>
                            <option value="custom_api">自定义名称 API（需联网/代理）</option>
                          </select>
                        </span>
                      </label>

                      <label className="field">
                        <span className="field-label">{`每次刷新数量 (1~${maxNickCount})`}</span>
                        <span className="field-control">
                          <input
                            type="number"
                            className="input tabular"
                            min={1}
                            max={maxNickCount}
                            value={sources.nicknameCount}
                            onChange={(e) => updateSource("nicknameCount", e.target.value)}
                            onBlur={() => updateSource("nicknameCount", String(parsedNickCount))}
                          />
                        </span>
                      </label>
                    </div>

                    {sources.nicknameSourceMode === "ai" && (
                      <label className="field">
                        <span className="field-label">行业 / 主题关键词（可选，让 AI 起名带行业特征）</span>
                        <span className="field-control">
                          <input
                            type="text"
                            className="input"
                            placeholder="例如：露营装备、咖啡探店、数码测评、居家好物"
                            value={sources.nicknameTopic}
                            onChange={(e) => updateSource("nicknameTopic", e.target.value)}
                          />
                        </span>
                      </label>
                    )}

                    {sources.nicknameSourceMode === "custom_api" && (
                      <div className="field-grid-2">
                        <label className="field">
                          <span className="field-label">外部名称 API URL</span>
                          <span className="field-control">
                            <input
                              type="url"
                              className="input"
                              placeholder="https://example.com/api/nickname"
                              value={sources.nickApiUrl}
                              onChange={(e) => updateSource("nickApiUrl", e.target.value)}
                            />
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">JSON 字段路径（可选）</span>
                          <span className="field-control">
                            <input
                              type="text"
                              className="input mono"
                              placeholder="data.name"
                              value={sources.nickApiJsonPath}
                              onChange={(e) => updateSource("nickApiJsonPath", e.target.value)}
                            />
                          </span>
                        </label>
                      </div>
                    )}

                    <div className="field">
                      <span className="field-label">起名风格（点击切换，每项附真实案例预览）</span>
                      <div className="profile-option-grid">
                        {nicknameStyles.map((s) => {
                          const selected = s.id === sources.nicknameStyle;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              className={`profile-style-card${selected ? " is-selected" : ""}`}
                              onClick={() => updateSource("nicknameStyle", s.id)}
                            >
                              <div className="profile-option-head-line">
                                <span className="profile-option-title">{s.label}</span>
                                <span className="profile-option-badge">{s.platform}</span>
                              </div>
                              <div className="profile-example-chips">
                                {s.examples.map((ex) => (
                                  <span key={ex} className="profile-example-chip">
                                    {ex}
                                  </span>
                                ))}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="profile-drawer-divider">
                      <div className="profile-fetch-row">
                        <label className="field" style={{ flex: "1 1 280px" }}>
                          <span className="field-label">手动批量粘贴导入（每行一个，归入当前风格）</span>
                          <span className="field-control">
                            <textarea
                              className="textarea"
                              rows={2}
                              placeholder={"今天也要早睡\n桃桃乌龙"}
                              value={bulkText}
                              onChange={(e) => setBulkText(e.target.value)}
                            />
                          </span>
                        </label>
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          style={{ alignSelf: "flex-end" }}
                          disabled={importingBulk || !bulkText.trim()}
                          onClick={() => void handleBulkImportNicknames()}
                        >
                          {importingBulk ? "导入中…" : "导入"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
    </BaseModal>
  ) : null;

  return (
    <div className="profile-assets-stack">
      {/* Section 1: Avatars */}
      <div className="profile-section">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <strong>{`头像池（${avatars.length} 张）`}</strong>
            <span className="profile-source-tag" title={selectedProviderMeta?.label}>
              {`${shortProviderLabel} · ${selectedProviderMeta?.requires_network ? "需联网/代理" : "本地离线"}`}
            </span>
          </div>
          <div className="toolbar-right">
            {avatars.length > 0 && (
              <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void handleClearAvatars()}>
                清空头像
              </button>
            )}
            {avatars.some((a) => a.use_count > 0) && (
              <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void handleResetAvatarUsage()}>
                重置计数
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={uploadingAvatars}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploadingAvatars ? "上传中…" : "上传图片"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => setActiveConfigModal("avatar")}
            >
              配置源
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={refreshingAvatars}
              title={`按当前源（${shortProviderLabel}）刷新为 ${parsedAvatarCount} 张头像（保留本地上传）`}
              onClick={() => void handleRefreshAvatars()}
            >
              {refreshingAvatars ? "刷新中…" : `刷新 (${parsedAvatarCount})`}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => void handleUploadFiles(e)}
            />
          </div>
        </div>

        {avatars.length === 0 ? (
          <div className="profile-empty-box">
            <span>{loading ? "加载头像池中…" : "暂无头像素材，点击右上角「刷新」即可按当前源立即生成。"}</span>
            {!loading && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={refreshingAvatars}
                onClick={() => void handleRefreshAvatars()}
              >
                {refreshingAvatars ? "生成中…" : `立即生成 ${parsedAvatarCount} 张`}
              </button>
            )}
          </div>
        ) : (
          <div className="avatar-pool-grid">
            {avatars.map((av) => (
              <div key={av.id} className="avatar-pool-card">
                <div className="avatar-pool-thumb-wrap">
                  <img
                    src={`/api/profile-assets/avatars/${av.id}/file`}
                    alt={av.label || av.filename}
                    loading="lazy"
                    className="avatar-pool-thumb"
                  />
                  <button
                    type="button"
                    className="avatar-pool-del"
                    title="删除该头像"
                    aria-label={`删除头像 ${av.label || av.id}`}
                    onClick={() => void handleDeleteAvatar(av.id)}
                  >
                    ×
                  </button>
                </div>
                <div className="avatar-pool-meta">
                  <span className="avatar-pool-source" title={av.source}>
                    {formatSourceLabel(av.source)}
                  </span>
                  <span className="avatar-pool-count tabular">{`用 ${av.use_count}`}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Section 2: Nicknames (Douyin / Xiaohongshu Styles) */}
      <div className="profile-section">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <strong>{`昵称池（${nicknames.length} 个）`}</strong>
            <select
              className="select"
              aria-label="按风格筛选昵称"
              style={{ width: 190, height: "var(--control-sm)", fontSize: "var(--text-xs)" }}
              value={nicknameFilter}
              onChange={(e) => setNicknameFilter(e.target.value)}
            >
              <option value="all">{`全部风格 (${nicknames.length})`}</option>
              {nicknameStyles
                .filter((s) => s.id !== "mixed")
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
            </select>
            <span className="profile-source-tag">{`${shortStyleLabel} · ${nickModeShort}`}</span>
          </div>
          <div className="toolbar-right">
            {visibleNicknames.length > 0 && (
              <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void handleClearNicknames()}>
                {nicknameFilter === "all" ? "清空昵称" : "清空当前风格"}
              </button>
            )}
            {nicknames.some((n) => n.use_count > 0) && (
              <button
                type="button"
                className="btn btn-sm btn-ghost-muted"
                onClick={() => void handleResetNicknameUsage()}
              >
                重置计数
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => setActiveConfigModal("nickname")}
            >
              配置源
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={refreshingNicknames}
              title={`按当前源（${shortStyleLabel} · ${nickModeShort}）刷新为 ${parsedNickCount} 个昵称（保留手动导入）`}
              onClick={() => void handleRefreshNicknames()}
            >
              {refreshingNicknames ? "刷新中…" : `刷新 (${parsedNickCount})`}
            </button>
          </div>
        </div>

        {visibleNicknames.length === 0 ? (
          <div className="profile-empty-box">
            <span>当前筛选条件下暂无昵称，点击右上角「刷新」按当前源生成。</span>
          </div>
        ) : (
          <div className="nickname-chip-pool">
            {visibleNicknames.map((item) => (
              <div key={item.id} className={`nickname-pool-chip${item.use_count > 0 ? " is-used" : ""}`}>
                <span className="nickname-pool-text">{item.nickname}</span>
                <span className="nickname-pool-tag">
                  {styleLabelMap.get(item.style)?.replace(/^[^·]+·\s*/, "") ?? item.style}
                </span>
                {item.use_count > 0 && <span className="nickname-pool-used tabular">{`×${item.use_count}`}</span>}
                <button
                  type="button"
                  className="nickname-pool-del"
                  title="删除"
                  aria-label={`删除昵称 ${item.nickname}`}
                  onClick={() => void handleDeleteNickname(item.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {configModalNode}
    </div>
  );
}
