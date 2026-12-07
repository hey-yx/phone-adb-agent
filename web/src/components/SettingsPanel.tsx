import { useEffect, useRef, useState, type ChangeEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { api, isLoopbackBaseUrl } from "../api/client";
import type {
  DiscoveredModelOption,
  PreferencesState,
  ProviderPreset,
  ReasoningEffortLevel,
  ResolvedTheme,
  SystemCapabilities,
  TabId,
} from "../types";

interface SettingsPanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  presets: ProviderPreset[];
  refreshingPresets: boolean;
  onRefreshPresets: () => void;
  prefs: PreferencesState;
  resolvedTheme: ResolvedTheme;
  updatePref: <K extends keyof PreferencesState>(key: K, value: PreferencesState[K]) => void;
  onSelectProvider: (providerId: string) => void;
  onResetSafetyDefaults: () => void;
  capabilities: SystemCapabilities | null;
  apiKeyInputRef: RefObject<HTMLInputElement | null>;
  onSwitchTab: (tab: TabId) => void;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

type SpeedPresetId = "balanced" | "fast" | "accurate";

const SPEED_PRESETS: Array<{
  id: SpeedPresetId;
  title: string;
  desc: string;
  useUiTree: boolean;
  vlmMaxSide: string;
  reasoningEffort: ReasoningEffortLevel;
}> = [
  {
    id: "balanced",
    title: "均衡推荐",
    desc: "识别准、速度稳，适合绝大多数 App",
    useUiTree: true,
    vlmMaxSide: "896",
    reasoningEffort: "low",
  },
  {
    id: "fast",
    title: "极速模式",
    desc: "开启控件树 + 720px 低画质 + 零思考，兼顾速度与点击准确度",
    useUiTree: true,
    vlmMaxSide: "720",
    reasoningEffort: "none",
  },
  {
    id: "accurate",
    title: "高精模式",
    desc: "高清识图 + 深入推理，适合复杂文字页",
    useUiTree: true,
    vlmMaxSide: "1080",
    reasoningEffort: "medium",
  },
];

export function SettingsPanel({
  visible,
  enterDir,
  presets,
  refreshingPresets,
  onRefreshPresets,
  prefs,
  updatePref,
  onSelectProvider,
  onResetSafetyDefaults,
  capabilities,
  apiKeyInputRef,
  onSwitchTab,
  onNotify,
}: SettingsPanelProps) {
  const [showKey, setShowKey] = useState(false);
  const [testingModel, setTestingModel] = useState(false);
  const [probingUrl, setProbingUrl] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const [modelLatencies, setModelLatencies] = useState<Record<string, number>>({});
  const [probedModelsByUrl, setProbedModelsByUrl] = useState<Record<string, DiscoveredModelOption[]>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [modeBeam, setModeBeam] = useState<{ mode: SpeedPresetId; seq: number } | null>(null);
  const [commentImg, setCommentImg] = useState<{ exists: boolean; url?: string; size?: number } | null>(null);
  const [uploadingCommentImg, setUploadingCommentImg] = useState(false);
  const commentImgInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void api<{ exists: boolean; url?: string; size?: number }>("/api/comment-image")
      .then((res) => {
        if (active) setCommentImg(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [visible]);

  const handleUploadCommentImg = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadingCommentImg(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
      });
      const res = await api<{ exists: boolean; url?: string; size?: number }>("/api/comment-image", {
        method: "POST",
        body: JSON.stringify({ data_url: dataUrl }),
      });
      setCommentImg(res);
      onNotify("已更新评论固定配图", "success");
    } catch (err) {
      onNotify(`上传评论配图失败: ${(err as Error).message}`, "error");
    } finally {
      setUploadingCommentImg(false);
    }
  };

  const handleClearCommentImg = async () => {
    try {
      await api("/api/comment-image", { method: "DELETE" });
      setCommentImg({ exists: false });
      onNotify("已清除评论固定配图", "info");
    } catch (err) {
      onNotify(`清除失败: ${(err as Error).message}`, "error");
    }
  };

  const normalizedBaseUrl = prefs.baseUrl.trim().replace(/\/+$/, "");
  const activePreset =
    presets.find((p) => p.id === prefs.provider) ??
    presets.find((p) => p.base_url.trim().replace(/\/+$/, "") === normalizedBaseUrl);
  const localPresets = presets.filter((p) => p.source === "local_service");
  const envPresets = presets.filter((p) => p.source === "env");
  const builtinPresets = presets.filter((p) => !p.source || p.source === "builtin");
  const hasMatchingPresetId = presets.some((p) => p.id === prefs.provider);
  const modelChoices = probedModelsByUrl[normalizedBaseUrl] ?? activePreset?.models ?? [];
  const isLocalEndpoint =
    activePreset?.requires_api_key === false ||
    (activePreset?.requires_api_key !== true && isLoopbackBaseUrl(prefs.baseUrl));
  const hasSavedKeyForPreset = (presetId: string) =>
    Boolean((prefs.apiKeysByProvider[presetId] ?? (prefs.provider === presetId ? prefs.apiKey : "")).trim());
  const formatPresetOptionLabel = (preset: ProviderPreset) =>
    hasSavedKeyForPreset(preset.id) ? `${preset.label} · 已配 Key` : preset.label;
  const trimmedModel = prefs.model.trim();
  const matchedChoice = modelChoices.find((m) => m.id === trimmedModel);
  const looksTextOnlyModel =
    Boolean(trimmedModel) &&
    !matchedChoice &&
    /(^|[/:_-])(qwen-?(?:max|plus|turbo)|deepseek-(?:chat|reasoner)|glm-4-(?:air|flash|plus|long)|text-embedding|bge-|rerank)/i.test(
      trimmedModel,
    ) &&
    !/(vl|vision|4v|omni)/i.test(trimmedModel);
  const visibleModelChoices = showAllModels ? modelChoices : modelChoices.slice(0, 8);
  const hiddenModelCount = Math.max(0, modelChoices.length - visibleModelChoices.length);
  const noStuckGuard = Number(prefs.maxDuration || 0) === 0 && Number(prefs.maxSameScreen || 0) === 0;

  const matchedSpeedPreset = SPEED_PRESETS.find(
    (p) =>
      p.useUiTree === prefs.useUiTree &&
      p.vlmMaxSide === prefs.vlmMaxSide &&
      (p.reasoningEffort === prefs.reasoningEffort || (p.id === "balanced" && prefs.reasoningEffort === "")),
  );

  const applySpeedPreset = (preset: (typeof SPEED_PRESETS)[number]) => {
    updatePref("useUiTree", preset.useUiTree);
    updatePref("vlmMaxSide", preset.vlmMaxSide);
    updatePref("reasoningEffort", preset.reasoningEffort);
    setModeBeam((prev) => ({ mode: preset.id, seq: (prev?.seq ?? 0) + 1 }));
  };

  const probeCustomEndpoint = async () => {
    const baseUrl = prefs.baseUrl.trim();
    if (!baseUrl) {
      onNotify("请先填写接口地址", "error");
      return;
    }
    setProbingUrl(true);
    try {
      const res = await api<{
        base_url: string;
        detected_kind: string;
        models: DiscoveredModelOption[];
        total_models: number;
      }>("/api/presets/probe", {
        method: "POST",
        body: JSON.stringify({
          base_url: baseUrl,
          api_key: prefs.apiKey.trim(),
        }),
      });
      const norm = res.base_url.trim().replace(/\/+$/, "");
      updatePref("baseUrl", res.base_url);
      setProbedModelsByUrl((prev) => ({ ...prev, [norm]: res.models }));
      if (res.models.length > 0) {
        if (!prefs.model.trim() || !res.models.some((m) => m.id === prefs.model.trim())) {
          updatePref("model", res.models[0]!.id);
        }
        onNotify(`已从接口发现 ${res.models.length} 个视觉候选模型（共 ${res.total_models} 个模型）`, "success");
      } else {
        onNotify(`接口连通成功（共 ${res.total_models} 个模型），但未识别到支持视觉的模型`, "info");
      }
    } catch (err) {
      onNotify((err as Error).message, "error");
    } finally {
      setProbingUrl(false);
    }
  };

  const testModelConnection = async () => {
    setTestingModel(true);
    try {
      const res = await api<{ model: string; latency_ms: number; vision_ok?: boolean }>("/api/agent/test-model", {
        method: "POST",
        body: JSON.stringify({
          api_key: prefs.apiKey.trim(),
          base_url: prefs.baseUrl.trim(),
          model: prefs.model.trim(),
        }),
      });
      const msg = `${res.model} ${res.vision_ok ? "视觉连通正常" : "连通正常"}（${res.latency_ms}ms）`;
      setModelLatencies((prev) => ({ ...prev, [res.model]: res.latency_ms }));
      onNotify(msg, "success");
    } catch (err) {
      const msg = (err as Error).message;
      onNotify(msg, "error");
    } finally {
      setTestingModel(false);
    }
  };

  const envNotice = isLocalEndpoint
    ? "本地免密服务无需填写 API Key；每个预设独立保存各自的 Key，互不共享。"
    : capabilities
      ? capabilities.has_env_api_key
        ? "每个预设独立保存各自的 API Key（互不共享）；已检测到服务端环境变量 Key，匹配时留空亦可。"
        : "每个预设独立保存各自的 API Key（互不共享），切换服务商时会自动隔离并保留各自配置。"
      : "正在检查服务端环境变量状态…";

  const capNotice = capabilities
    ? capabilities.available
      ? `视频流引擎已就绪：scrcpy ${capabilities.scrcpyVersion} + ffmpeg`
      : `视频流引擎未就绪（${capabilities.reason || "缺少 scrcpy/ffmpeg"}），将自动使用截图模式。`
    : "正在检测本机视频流支持…";

  return (
    <section
      className="tab-panel settings-tab-panel"
      id="panelSettings"
      role="tabpanel"
      aria-labelledby="tabSettings"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      {modeBeam &&
        createPortal(
          <div
            key={modeBeam.seq}
            className="mode-border-beam"
            data-mode={modeBeam.mode}
            aria-hidden="true"
            onAnimationEnd={() =>
              setModeBeam((cur) => (cur && cur.seq === modeBeam.seq ? null : cur))
            }
          />,
          document.body,
        )}
      <div className="view-header">
        <div>
          <h1 className="view-title">模型与运行设置</h1>
          <p className="view-desc">配置能看懂手机屏幕的 AI 视觉模型，并按需调整运行速度与安全保护。</p>
        </div>
        <div className="btn-group">
          <a
            href="/docs/guide/model-setup"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-ghost"
          >
            模型配置教程 ↗
          </a>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onSwitchTab("console")}>
            返回控制台
          </button>
        </div>
      </div>

      <div className="split-grid-2">
        <div className="grid-pane">
          <h2 className="section-head">
            <span>1. AI 视觉模型</span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              id="refreshPresetsBtn"
              disabled={refreshingPresets}
              aria-busy={refreshingPresets ? "true" : undefined}
              onClick={onRefreshPresets}
            >
              {refreshingPresets && <span className="inline-spinner" aria-hidden="true" />}
              <span>{refreshingPresets ? "探测中…" : "刷新本地探测"}</span>
            </button>
          </h2>

          <label className="field">
            <span className="field-label">模型服务商</span>
            <span className="field-control field-control-select">
              <select
                id="providerSelect"
                className="select"
                value={hasMatchingPresetId ? prefs.provider : "custom"}
                onChange={(e) => {
                  onSelectProvider(e.target.value);
                }}
              >
                {localPresets.length > 0 && (
                  <optgroup label="自动发现的本地服务">
                    {localPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {formatPresetOptionLabel(p)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {envPresets.length > 0 && (
                  <optgroup label="环境变量配置">
                    {envPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {formatPresetOptionLabel(p)}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="云端与标准预设">
                  {builtinPresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {formatPresetOptionLabel(p)}
                    </option>
                  ))}
                </optgroup>
                {!hasMatchingPresetId && <option value="custom">自定义配置（保留当前地址与模型）</option>}
              </select>
            </span>
            <span className="field-hint">
              {localPresets.length > 0
                ? `已自动发现 ${localPresets.length} 个本地视觉模型服务。`
                : "支持阿里云百炼、智谱 AI、Ollama / LM Studio 等，选好服务商后填入 Key 即可。"}
            </span>
          </label>

          <label className="field">
            <span className="field-label">视觉模型</span>
            <span className="field-control">
              <input
                id="modelInput"
                className="input"
                type="text"
                value={prefs.model}
                onChange={(e) => updatePref("model", e.target.value)}
              />
            </span>
            {modelChoices.length > 0 && (
              <div className="model-chip-list" aria-label="可选视觉模型候选">
                {visibleModelChoices.map((m) => {
                  const active = trimmedModel === m.id;
                  const shortTitle = m.label.includes(" (") ? m.label.split(" (")[0]! : m.id;
                  const tag =
                    m.vision_confidence === "verified"
                      ? m.reasoning === false
                        ? "视觉·快"
                        : "视觉"
                      : m.vision_confidence === "inferred"
                        ? "推断视觉"
                        : "待确认";
                  const priceOrTag = m.price_label ?? (m.free ? "免费" : tag);
                  const latency = modelLatencies[m.id];
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={`model-chip${active ? " is-active" : ""}`}
                      title={`${m.id}${m.price_label ? ` · ${m.price_label}` : ""}${m.owned_by ? ` · ${m.owned_by}` : ""}`}
                      onClick={() => {
                        updatePref("model", m.id);
                      }}
                    >
                      <span className="model-chip-name">{shortTitle}</span>
                      <span className="model-chip-tag">
                        {priceOrTag}
                        {typeof latency === "number" ? ` · ${latency}ms` : ""}
                      </span>
                    </button>
                  );
                })}
                {modelChoices.length > 8 && (
                  <button
                    type="button"
                    className="model-chip model-chip-more"
                    onClick={() => setShowAllModels((v) => !v)}
                  >
                    {showAllModels ? "收起" : `+${hiddenModelCount} 更多`}
                  </button>
                )}
              </div>
            )}
            {looksTextOnlyModel && (
              <span className="field-error">
                提示：「{trimmedModel}」通常是纯文本模型，无法看懂手机截图；请改选带 VL/Vision 的视觉模型。
              </span>
            )}
          </label>

          <label className="field">
            <span className="field-label">{isLocalEndpoint ? "API Key（本地接口可留空）" : "API Key"}</span>
            <div className="input-row">
              <span className="field-control">
                <input
                  ref={apiKeyInputRef}
                  id="apiKeyInput"
                  className="input mono"
                  type={showKey ? "text" : "password"}
                  placeholder={isLocalEndpoint ? "本地接口可留空" : "sk-..."}
                  value={prefs.apiKey}
                  onChange={(e) => {
                    updatePref("apiKey", e.target.value);
                  }}
                />
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                id="toggleKeyBtn"
                onClick={() => setShowKey((s) => !s)}
              >
                {showKey ? "隐藏" : "显示"}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                id="testModelBtn"
                disabled={testingModel}
                aria-busy={testingModel ? "true" : undefined}
                onClick={() => void testModelConnection()}
              >
                {testingModel && <span className="inline-spinner" aria-hidden="true" />}
                <span>{testingModel ? "测试中…" : "测试连接"}</span>
              </button>
            </div>
            <span className="field-hint" id="envKeyNotice">
              {envNotice}
            </span>
          </label>

          <label className="field">
            <span className="field-label">接口地址 (Base URL)</span>
            <div className="input-row">
              <span className="field-control">
                <input
                  id="baseUrlInput"
                  className="input mono"
                  type="text"
                  value={prefs.baseUrl}
                  onChange={(e) => {
                    updatePref("baseUrl", e.target.value);
                  }}
                />
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                id="probeEndpointBtn"
                disabled={probingUrl}
                aria-busy={probingUrl ? "true" : undefined}
                onClick={() => void probeCustomEndpoint()}
              >
                {probingUrl && <span className="inline-spinner" aria-hidden="true" />}
                <span>{probingUrl ? "探测中…" : "探测模型"}</span>
              </button>
            </div>
          </label>

          {activePreset ? (
            activePreset.notes ? (
              <div className="notice-box" id="providerNote">
                {activePreset.notes}
              </div>
            ) : null
          ) : (
            <div className="notice-box" id="providerNote">
              提示：手机自动化需要支持看图的视觉模型，例如 qwen3.8-flash、qwen3.7-flash 或 qwen3.7-plus。
            </div>
          )}
        </div>

        <div className="grid-pane">
          <h2 className="section-head">
            <span>2. 速度与安全保护</span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                onResetSafetyDefaults();
                onNotify("已恢复默认安全设置", "info");
              }}
            >
              恢复默认
            </button>
          </h2>

          <div className="field">
            <span className="field-label">运行模式</span>
            <div className="mode-preset-grid" role="group" aria-label="运行速度与精度预设">
              {SPEED_PRESETS.map((preset) => {
                const isActive = matchedSpeedPreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-mode={preset.id}
                    className={`mode-preset-card${isActive ? " is-active" : ""}`}
                    aria-pressed={isActive}
                    onClick={() => applySpeedPreset(preset)}
                  >
                    <div className="mode-preset-head">
                      <strong className="mode-preset-title">{preset.title}</strong>
                      <span className="mode-preset-dot" aria-hidden="true" />
                    </div>
                    <span className="mode-preset-desc">{preset.desc}</span>
                  </button>
                );
              })}
            </div>
            <div
              key={matchedSpeedPreset?.id ?? "custom"}
              className="mode-preset-status"
              data-mode={matchedSpeedPreset?.id ?? "custom"}
              role="status"
              aria-live="polite"
            >
              <span className="mode-preset-status-pulse" aria-hidden="true" />
              <span className="mode-preset-status-text">
                {matchedSpeedPreset
                  ? `已启用「${matchedSpeedPreset.title}」：${
                      matchedSpeedPreset.useUiTree ? "控件树 + 截图" : "纯视觉（跳过控件树）"
                    } · ${matchedSpeedPreset.vlmMaxSide}px · 思考=${
                      matchedSpeedPreset.reasoningEffort === "none"
                        ? "关闭"
                        : matchedSpeedPreset.reasoningEffort === "low"
                          ? "低"
                          : "中"
                    }`
                  : "当前使用自定义高级参数（点击上方卡片可一键切换预设）。"}
              </span>
            </div>
          </div>

          <div className="field">
            <label className="check-light">
              <input
                type="checkbox"
                id="confirmSensitive"
                checked={prefs.confirmSensitive}
                onChange={(e) => updatePref("confirmSensitive", e.target.checked)}
              />
              <span>高风险操作前暂停确认</span>
            </label>
            <span className="field-hint" style={{ paddingLeft: 24 }}>
              支付、转账、删除、卸载、输入密码或验证码前自动暂停，等待你人工确认后才继续。
            </span>
          </div>

          <div className="field">
            <label className="check-light">
              <input
                type="checkbox"
                id="hybridMode"
                checked={prefs.hybridMode}
                onChange={(e) => updatePref("hybridMode", e.target.checked)}
              />
              <span>混合模式（规则 + AI，省模型费用）</span>
            </label>
            <span className="field-hint" style={{ paddingLeft: 24 }}>
              列表页按任务里的关键词直接筛帖、自动下滑，控件树可用时省略截图；规则拿不准时自动交还模型。
            </span>
          </div>

          <div className="field">
            <span className="field-label">评论固定配图（自动选图 &amp; 推图）</span>
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 4 }}>
              {commentImg?.exists && commentImg.url ? (
                <img
                  src={commentImg.url}
                  alt="评论固定配图"
                  style={{
                    width: 56,
                    height: 56,
                    objectFit: "cover",
                    borderRadius: 8,
                    border: "1px solid var(--border, rgba(128,128,128,0.28))",
                  }}
                />
              ) : (
                <div
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: 8,
                    border: "1px dashed var(--border, rgba(128,128,128,0.35))",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 11,
                    opacity: 0.65,
                  }}
                >
                  未配置
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minWidth: 200 }}>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <input
                    ref={commentImgInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    style={{ display: "none" }}
                    onChange={(e) => void handleUploadCommentImg(e)}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={uploadingCommentImg}
                    onClick={() => commentImgInputRef.current?.click()}
                  >
                    {uploadingCommentImg ? "上传中…" : commentImg?.exists ? "更换图片" : "上传图片"}
                  </button>
                  {commentImg?.exists && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleClearCommentImg()}>
                      清除
                    </button>
                  )}
                </div>
                <label className="check-light">
                  <input
                    type="checkbox"
                    id="autoPushCommentImage"
                    checked={prefs.autoPushCommentImage}
                    onChange={(e) => updatePref("autoPushCommentImage", e.target.checked)}
                  />
                  <span>启动评论任务时自动推送此图到手机相册首位（结束时自动清理）</span>
                </label>
              </div>
            </div>
            <span className="field-hint">
              开启并上传图片后，跑含「评论 + 图片/相册」的任务时会自动把该图推到当前分身相册第一张，选图由本地模板匹配直接完成，不调用模型。
            </span>
          </div>

          <div className="field-grid-2">
            <label className="field">
              <span className="field-label">单轮最大步数</span>
              <span className="field-control">
                <input
                  id="maxSteps"
                  className="input tabular"
                  type="number"
                  min="1"
                  max="1000"
                  value={prefs.maxSteps}
                  onChange={(e) => updatePref("maxSteps", e.target.value)}
                />
              </span>
            </label>
            <label className="field">
              <span className="field-label">最长运行时间 (秒，0=不限时)</span>
              <span className="field-control">
                <input
                  id="maxDuration"
                  className="input tabular"
                  type="number"
                  min="0"
                  max="86400"
                  value={prefs.maxDuration}
                  onChange={(e) => updatePref("maxDuration", e.target.value)}
                />
              </span>
            </label>
          </div>

          {(noStuckGuard || !prefs.confirmSensitive) && (
            <div className="notice-box notice-box-warn">
              {noStuckGuard && <div>提醒：已关闭超时限制与同屏卡死检测，任务将运行至步数上限或手动停止。</div>}
              {!prefs.confirmSensitive && <div>提醒：高风险操作人工确认已关闭，敏感动作将直接执行。</div>}
            </div>
          )}

          <div className="advanced-details" data-open={advancedOpen ? "true" : "false"}>
            <button
              type="button"
              className="advanced-details-head"
              aria-expanded={advancedOpen}
              aria-controls="advancedDetailsBody"
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <span>高级参数（一般无需修改）</span>
              <span className="acc-chevron" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M4 6.5L8 10.5L12 6.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="square"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              </span>
            </button>
            <div className="advanced-details-panel" id="advancedDetailsBody" aria-hidden={!advancedOpen}>
              <div className="advanced-details-inner">
                <div className="advanced-details-body">
                  <div className="field-grid-2">
                    <label className="field">
                      <span className="field-label">连续同屏卡死阈值 (0=关闭)</span>
                      <span className="field-control">
                        <input
                          id="maxSameScreen"
                          className="input tabular"
                          type="number"
                          min="0"
                          max="50"
                          value={prefs.maxSameScreen}
                          onChange={(e) => updatePref("maxSameScreen", e.target.value)}
                        />
                      </span>
                    </label>
                    <label className="field">
                      <span className="field-label">步间等待 (秒)</span>
                      <span className="field-control">
                        <input
                          id="stepDelay"
                          className="input tabular"
                          type="number"
                          min="0.2"
                          max="10"
                          step="0.2"
                          value={prefs.stepDelay}
                          onChange={(e) => updatePref("stepDelay", e.target.value)}
                        />
                      </span>
                    </label>
                  </div>

                  <label className="check-light">
                    <input
                      type="checkbox"
                      id="useScrcpyToggle"
                      checked={prefs.useScrcpy}
                      onChange={(e) => updatePref("useScrcpy", e.target.checked)}
                    />
                    <span>优先使用 scrcpy 实时视频流取帧（失败自动回退截图）</span>
                  </label>

                  <label className="check-light">
                    <input
                      type="checkbox"
                      id="useUiTreeToggle"
                      checked={prefs.useUiTree}
                      onChange={(e) => updatePref("useUiTree", e.target.checked)}
                    />
                    <span>同时提取控件树给模型（点击更稳且支持长文本读取）</span>
                  </label>

                  <div className="field-grid-2">
                    <label className="field">
                      <span className="field-label">送图清晰度上限</span>
                      <span className="field-control field-control-select">
                        <select
                          id="vlmMaxSideSelect"
                          className="select"
                          value={prefs.vlmMaxSide}
                          onChange={(e) => updatePref("vlmMaxSide", e.target.value)}
                        >
                          <option value="720">720px（最快 / 省 Token）</option>
                          <option value="896">896px（均衡推荐）</option>
                          <option value="1080">1080px（高细节）</option>
                        </select>
                      </span>
                    </label>

                    <label className="field">
                      <span className="field-label">推理思考深度</span>
                      <span className="field-control field-control-select">
                        <select
                          id="reasoningEffortSelect"
                          className="select"
                          value={prefs.reasoningEffort}
                          onChange={(e) => updatePref("reasoningEffort", e.target.value as ReasoningEffortLevel)}
                        >
                          <option value="">默认（跟随模型）</option>
                          <option value="low">low（低思考 · 提速推荐）</option>
                          <option value="none">none（关闭思考 · 最快）</option>
                          <option value="medium">medium（适中）</option>
                          <option value="high">high（深度思考）</option>
                        </select>
                      </span>
                    </label>
                  </div>

                  <div className="notice-box" id="capabilityNote">
                    {capNotice}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
