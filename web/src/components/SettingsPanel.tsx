import { useState, type RefObject } from "react";
import { api } from "../api/client";
import type {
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

export function SettingsPanel({
  visible,
  enterDir,
  presets,
  prefs,
  resolvedTheme,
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
  const [advancedOpen, setAdvancedOpen] = useState(true);

  const activePreset = presets.find((p) => p.id === prefs.provider);

  const testModelConnection = async () => {
    setTestingModel(true);
    try {
      const res = await api<{ model: string; latency_ms: number }>("/api/agent/test-model", {
        method: "POST",
        body: JSON.stringify({
          api_key: prefs.apiKey.trim(),
          base_url: prefs.baseUrl.trim(),
          model: prefs.model.trim(),
        }),
      });
      onNotify(`模型 ${res.model} 连通正常（${res.latency_ms}ms）`, "success");
    } catch (err) {
      onNotify((err as Error).message, "error");
    } finally {
      setTestingModel(false);
    }
  };

  const envNotice = capabilities
    ? capabilities.has_env_api_key
      ? "已检测到服务端环境变量 Key（留空即可直接使用）。"
      : "当前未检测到服务端环境变量 Key，请在此输入或在启动服务前导出 DASHSCOPE_API_KEY。"
    : "正在检查服务端环境变量 Key 状态…";

  const capNotice = capabilities
    ? capabilities.available
      ? `视频流引擎已就绪：scrcpy ${capabilities.scrcpyVersion} + ffmpeg（${capabilities.ffmpegPath}）`
      : `视频流引擎未就绪（${capabilities.reason || "缺少 scrcpy/ffmpeg"}），将自动回退 adb screencap。`
    : "正在检测本机 scrcpy + ffmpeg 视频流能力…";

  return (
    <section
      className="tab-panel"
      id="panelSettings"
      role="tabpanel"
      aria-labelledby="tabSettings"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      <div className="view-header">
        <div>
          <h1 className="view-title">视觉模型与防卡死策略</h1>
          <p className="view-desc">选择 OpenAI 兼容视觉推理模型，并设置步数上限、超时熔断、同屏卡死阈值与敏感操作人工接管规则。</p>
        </div>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => onSwitchTab("console")}>
          返回控制台
        </button>
      </div>

      <div className="split-grid-2">
        <div className="grid-pane">
          <h2 className="section-head">视觉大模型接入</h2>

          <label className="field">
            <span className="field-label">模型提供商预设</span>
            <span className="field-control field-control-select">
              <select
                id="providerSelect"
                className="select"
                value={prefs.provider}
                onChange={(e) => onSelectProvider(e.target.value)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </span>
          </label>

          <label className="field">
            <span className="field-label">模型名称</span>
            <span className="field-control">
              <input
                id="modelInput"
                className="input"
                type="text"
                value={prefs.model}
                onChange={(e) => updatePref("model", e.target.value)}
              />
            </span>
          </label>

          <label className="field">
            <span className="field-label">Base URL</span>
            <span className="field-control">
              <input
                id="baseUrlInput"
                className="input mono"
                type="text"
                value={prefs.baseUrl}
                onChange={(e) => updatePref("baseUrl", e.target.value)}
              />
            </span>
          </label>

          <label className="field">
            <span className="field-label">API Key（留空时自动尝试读取服务端环境变量 DASHSCOPE_API_KEY / OPENAI_API_KEY）</span>
            <div className="input-row">
              <span className="field-control">
                <input
                  ref={apiKeyInputRef}
                  id="apiKeyInput"
                  className="input mono"
                  type={showKey ? "text" : "password"}
                  placeholder="sk-..."
                  value={prefs.apiKey}
                  onChange={(e) => updatePref("apiKey", e.target.value)}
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
                <span>{testingModel ? "测试中…" : "测试连通"}</span>
              </button>
            </div>
            <span className="field-hint" id="envKeyNotice">
              {envNotice}
            </span>
          </label>

          <div className="notice-box" id="providerNote">
            {activePreset?.notes ??
              "提示：qwen-max 为纯文本模型无法看图；手机自动化建议用 qwen-vl-max / qwen3-vl-plus 或智谱 glm-4v-plus / autoglm-phone。"}
          </div>
        </div>

        <div className="grid-pane">
          <h2 className="section-head">
            <span>防卡死与安全中断阈值</span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                onResetSafetyDefaults();
              }}
            >
              恢复默认
            </button>
          </h2>

          <div className="field-grid-2">
            <label className="field">
              <span className="field-label">单轮最大步数上限</span>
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
              <span className="field-label">全局最长运行秒数 (0=不限时)</span>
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
              <span className="field-label">步间等待延迟 (秒)</span>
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
              id="confirmSensitive"
              checked={prefs.confirmSensitive}
              onChange={(e) => updatePref("confirmSensitive", e.target.checked)}
            />
            <span>智能识别真实敏感操作（支付 / 转账 / 删除数据 / 密码验证码等）前暂停确认，自动忽略搜索清空与普通浏览</span>
          </label>

          <div className="advanced-details" data-open={advancedOpen ? "true" : "false"}>
            <button
              type="button"
              className="advanced-details-head"
              aria-expanded={advancedOpen}
              aria-controls="advancedDetailsBody"
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <span>高级采集与界面选项</span>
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
                  <label className="check-light">
                    <input
                      type="checkbox"
                      id="useScrcpyToggle"
                      checked={prefs.useScrcpy}
                      onChange={(e) => updatePref("useScrcpy", e.target.checked)}
                    />
                    <span>优先使用 scrcpy 实时视频流取帧（失败自动回退 screencap）</span>
                  </label>

                  <label className="check-light">
                    <input
                      type="checkbox"
                      id="useUiTreeToggle"
                      checked={prefs.useUiTree}
                      onChange={(e) => updatePref("useUiTree", e.target.checked)}
                    />
                    <span>同时提取控件树给模型（优先按 element_id 点击并读取长文本）</span>
                  </label>

                  <label className="field">
                    <span className="field-label">视觉模型送图长边上限（越小越快，配合控件树推荐 896）</span>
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
                    <span className="field-label">推理思考深度（降低思考可大幅缩短每步等待；部分模型不支持时会自动回退）</span>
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

                  <div className="field">
                    <span className="field-label">界面外观主题</span>
                    <div className="switcher" role="group" aria-label="界面外观主题">
                      <button
                        type="button"
                        className="sw-btn"
                        aria-pressed={prefs.themeMode === "system"}
                        onClick={() => updatePref("themeMode", "system")}
                      >
                        跟随系统
                      </button>
                      <button
                        type="button"
                        className="sw-btn"
                        aria-pressed={prefs.themeMode === "light"}
                        onClick={() => updatePref("themeMode", "light")}
                      >
                        亮色
                      </button>
                      <button
                        type="button"
                        className="sw-btn"
                        aria-pressed={prefs.themeMode === "dark"}
                        onClick={() => updatePref("themeMode", "dark")}
                      >
                        暗色
                      </button>
                    </div>
                    <span className="field-hint">
                      {prefs.themeMode === "system"
                        ? `当前自动跟随系统模式（${resolvedTheme === "dark" ? "暗色" : "亮色"}）`
                        : prefs.themeMode === "dark"
                          ? "已手动锁定为暗色模式"
                          : "已手动锁定为亮色模式"}
                    </span>
                  </div>

                  <div className="field">
                    <span className="field-label">输入框焦点底线激活方向</span>
                    <div className="switcher" role="group" aria-label="输入框焦点底线激活方向">
                      <button
                        type="button"
                        className="sw-btn"
                        aria-pressed={prefs.inputFocusDir === "center"}
                        onClick={() => updatePref("inputFocusDir", "center")}
                      >
                        中间向两边
                      </button>
                      <button
                        type="button"
                        className="sw-btn"
                        aria-pressed={prefs.inputFocusDir === "left"}
                        onClick={() => updatePref("inputFocusDir", "left")}
                      >
                        从左到右
                      </button>
                    </div>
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
