import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { fmtLoopMode, isLoopbackBaseUrl } from "../api/client";
import type {
  AgentEvent,
  AndroidUserInfo,
  AvatarProviderId,
  AvatarProviderMeta,
  CollectionTemplateRecord,
  CommentLibraryRecord,
  CommentMode,
  DeviceInfo,
  DeviceRunSummary,
  LoopMode,
  NicknameStyleId,
  NicknameStyleMeta,
  PersonaRecord,
  PreferencesState,
  SavedTaskRecord,
  TabId,
  TraceFilter,
} from "../types";
import { BaseModal, useModalPresence } from "./BaseModal";
import { CollectFieldsEditor } from "./CollectFieldsEditor";
import { TraceRow } from "./TraceRow";

interface ConsolePanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  prefs: PreferencesState;
  updatePref: <K extends keyof PreferencesState>(key: K, value: PreferencesState[K]) => void;
  hasEnvApiKey: boolean;
  hasSelectedDevice: boolean;
  selectedSerial: string;
  devices: DeviceInfo[];
  deviceUsers: AndroidUserInfo[];
  runsBySerial: Record<string, DeviceRunSummary>;
  onSelectDevice: (serial: string) => void;
  savedTasks: SavedTaskRecord[];
  collectTemplates: CollectionTemplateRecord[];
  avatarProviders: AvatarProviderMeta[];
  nicknameStyles: NicknameStyleMeta[];
  personas: PersonaRecord[];
  libraries: CommentLibraryRecord[];
  onSelectPersona: (personaId: string) => void;
  onManageCollectTemplates: () => void;
  onManageProfileAssets: () => void;
  running: boolean;
  waitingConfirm: boolean;
  confirmMessage: string;
  currentStep: number;
  currentRound: number;
  currentLoopMode: LoopMode;
  currentTargetRounds: number;
  collectedCount: number;
  lastElapsedSec: number;
  events: AgentEvent[];
  onStartAgent: (clearError?: () => void) => Promise<void>;
  onStartAllAgents: () => Promise<void>;
  onStopAgent: () => Promise<void>;
  onStopAllAgents: () => Promise<void>;
  onConfirmAction: (approved: boolean) => Promise<void>;
  onSaveTemplate: (onEmptyError: (msg: string) => void) => void;
  onApplyTemplate: (tpl: SavedTaskRecord) => void;
  onManageTemplates: () => void;
  onManagePersonas: () => void;
  onOpenCollected: () => void;
  onClearLogs: () => void;
  onSwitchTab: (tab: TabId) => void;
  onFocusApiKey: () => void;
  profilePulseSeq?: number;
  appliedTemplateId?: string;
}

type DrawerKey = "loop" | "persona" | "collect" | "profile" | "multiapp" | "account";

const STARTER_EXAMPLES: Array<{ label: string; task: string }> = [
  {
    label: "抖音漫游养号",
    task:
      "打开抖音，在首页开始漫游刷视频，偏好健身、美食、唱歌、跳舞、日常趣味类内容。\n" +
      "遇到广告或直播直接上滑跳过；感兴趣的视频停留观看几秒，遇到喜欢的或图文类视频可适度点赞或自然评论（评论前先看几条热评保持语气一致）。\n" +
      "结束限制：运行超过 10 分钟就停止，退出 App 返回手机主页。",
  },
  {
    label: "小红书养号",
    task:
      "打开小红书，在首页推荐流开始漫游浏览养号，偏好健身、美食、旅行、穿搭、日常趣味、数码好物这几类笔记。\n" +
      "遇到广告、赞助或直播/带货贴直接跳过；符合上述偏好的笔记点进去停留阅读几秒，可滑看多图并查看评论区（刷到不是这几类的就少点或不点，继续上滑）。\n" +
      "遇到喜欢的笔记可适度点赞或收藏；觉得有共鸣的可以发一句简短自然的真实评论（评论前先看几条热评保持语气一致）。\n" +
      "结束限制：运行超过 10 分钟就停止，退出 App 返回手机主页。",
  },
];

export function ConsolePanel({
  visible,
  enterDir,
  prefs,
  updatePref,
  hasEnvApiKey,
  hasSelectedDevice,
  selectedSerial,
  devices,
  deviceUsers,
  runsBySerial,
  onSelectDevice,
  savedTasks,
  collectTemplates,
  avatarProviders,
  nicknameStyles,
  personas,
  libraries,
  onSelectPersona,
  onManageCollectTemplates,
  onManageProfileAssets,
  running,
  waitingConfirm,
  confirmMessage,
  currentStep,
  currentRound,
  currentLoopMode,
  currentTargetRounds,
  collectedCount,
  lastElapsedSec,
  events,
  onStartAgent,
  onStartAllAgents,
  onStopAgent,
  onStopAllAgents,
  onConfirmAction,
  onSaveTemplate,
  onApplyTemplate,
  onManageTemplates,
  onManagePersonas,
  onOpenCollected,
  onClearLogs,
  onSwitchTab,
  onFocusApiKey,
  profilePulseSeq = 0,
  appliedTemplateId = "",
}: ConsolePanelProps) {
  const [traceFilter, setTraceFilter] = useState<TraceFilter>("all");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [taskError, setTaskError] = useState("");
  const [shakeTask, setShakeTask] = useState(false);
  const [showCustomCollectFields, setShowCustomCollectFields] = useState(false);
  const [openDrawer, setOpenDrawer] = useState<DrawerKey | null>(null);
  const [profileAttention, setProfileAttention] = useState(false);
  const [showFullTaskWhileRunning, setShowFullTaskWhileRunning] = useState(false);
  const [showPerfMetrics, setShowPerfMetrics] = useState(false);
  const { rendered: renderedDrawerModal, phase: drawerModalPhase } = useModalPresence(openDrawer);

  useEffect(() => {
    if (!running) {
      setShowFullTaskWhileRunning(false);
    }
  }, [running]);

  useEffect(() => {
    if (prefs.collectTemplateId && prefs.collectFields.length === 0) {
      setShowCustomCollectFields(false);
    }
  }, [prefs.collectTemplateId, prefs.collectFields.length]);

  useEffect(() => {
    if (!appliedTemplateId) return;
    const match = savedTasks.find((t) => String(t.id) === appliedTemplateId);
    if (match && match.task === prefs.taskInput) {
      setSelectedTemplateId(appliedTemplateId);
    }
  }, [appliedTemplateId, savedTasks, prefs.taskInput]);

  useEffect(() => {
    if (!selectedTemplateId) return;
    const match = savedTasks.find((t) => String(t.id) === selectedTemplateId);
    if (!match || match.task !== prefs.taskInput) {
      setSelectedTemplateId("");
    }
  }, [selectedTemplateId, savedTasks, prefs.taskInput]);

  const triggerTaskError = (msg: string) => {
    setTaskError(msg);
    setShakeTask(false);
    requestAnimationFrame(() => setShakeTask(true));
    setTimeout(() => setShakeTask(false), 280);
  };

  const targetRoundsNum = Math.max(1, Number(prefs.targetRounds) || 10);
  const rotateIpNum = Math.max(0, Number(prefs.rotateIpEvery) || 0);

  let roundMetaText = "单次模式";
  if (running && currentRound > 0 && currentLoopMode !== "once") {
    roundMetaText =
      currentTargetRounds === 0 ? `第 ${currentRound} 轮 / ∞` : `第 ${currentRound}/${currentTargetRounds} 轮`;
  } else if (prefs.loopMode === "infinite") {
    roundMetaText = "无限循环";
  } else if (prefs.loopMode === "count") {
    roundMetaText = `循环 ${targetRoundsNum} 轮`;
  }

  const typedKey = Boolean(prefs.apiKey.trim());
  const localLoopback = isLoopbackBaseUrl(prefs.baseUrl);
  const keyReady = typedKey || hasEnvApiKey || localLoopback;
  const modelName = prefs.model.trim() || "未选模型";
  const modelPillText = keyReady ? modelName : `${modelName} · 未配 Key`;
  const modelPillClass = `status-pill-btn ${keyReady ? "is-ready" : "is-missing"}`;

  const filteredEvents = events.filter((ev) => {
    if (traceFilter === "all") return true;
    if (traceFilter === "step") return ev.type === "step";
    return ev.type === "confirm_required" || ev.type === "interrupted" || ev.type === "error";
  });

  const onlineDevices = devices.filter((d) => d.state === "device");
  const selectedDevice = devices.find((d) => d.serial === selectedSerial) ?? null;
  const selectedDeviceLabel = selectedDevice?.model ? selectedDevice.model : selectedSerial;
  const idleOnlineDevices = onlineDevices.filter((d) => !runsBySerial[d.serial]?.running);
  const activeRunCount = Object.values(runsBySerial).filter((r) => r.running).length;
  const bgWaitingDevices = Object.values(runsBySerial).filter(
    (r) => r.waiting_confirm && r.serial !== selectedSerial,
  );
  const showBgConfirmBanner = !waitingConfirm && bgWaitingDevices.length > 0;

  const activePersona = personas.find((p) => String(p.id) === prefs.personaId) ?? null;
  const activeLibrary = libraries.find((l) => String(l.id) === prefs.libraryId) ?? null;
  const activeCollectTemplate =
    collectTemplates.find((t) => String(t.id) === prefs.collectTemplateId) ?? null;
  const hasCustomCollect = showCustomCollectFields || prefs.collectFields.length > 0;

  const loopConfigured = prefs.loopMode !== "once";
  const personaConfigured = Boolean(activePersona || activeLibrary || prefs.promoIntent.trim());
  const collectConfigured = Boolean(activeCollectTemplate || prefs.collectFields.length > 0);
  // 头像昵称注入仅由任务模板驱动：当前任务文本匹配到带注入的模板时才视为生效。
  const profileLockedByTemplate = savedTasks.some(
    (t) =>
      t.profile_update?.enabled &&
      (t.profile_update.update_avatar || t.profile_update.update_nickname) &&
      t.task === prefs.taskInput,
  );
  const profileConfigured = Boolean(
    profileLockedByTemplate &&
      prefs.profileUpdate.enabled && (prefs.profileUpdate.update_avatar || prefs.profileUpdate.update_nickname),
  );
  const multiAppConfigured = prefs.appUserId.trim() !== "";
  useEffect(() => {
    if (!profileLockedByTemplate && prefs.profileUpdate.enabled && !running) {
      updatePref("profileUpdate", { ...prefs.profileUpdate, enabled: false });
    }
  }, [profileLockedByTemplate, prefs.profileUpdate, running, updatePref]);
  const prevProfileConfiguredRef = useRef(profileConfigured);
  const prevProfilePulseSeqRef = useRef(profilePulseSeq);

  useEffect(() => {
    const becameConfigured = !prevProfileConfiguredRef.current && profileConfigured;
    const pulseRequested = profilePulseSeq > prevProfilePulseSeqRef.current && profileConfigured;
    prevProfileConfiguredRef.current = profileConfigured;
    prevProfilePulseSeqRef.current = profilePulseSeq;

    if (!becameConfigured && !pulseRequested) return;

    setProfileAttention(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raf = requestAnimationFrame(() => {
      setProfileAttention(true);
      timer = setTimeout(() => setProfileAttention(false), 1850);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
    };
  }, [profileConfigured, profilePulseSeq]);

  const loopChipText = !loopConfigured
    ? "单次执行"
    : prefs.loopMode === "infinite"
      ? `无限循环${rotateIpNum > 0 ? ` · 每${rotateIpNum}轮换IP` : ""}`
      : `循环 ${targetRoundsNum} 轮${rotateIpNum > 0 ? ` · 每${rotateIpNum}轮换IP` : ""}`;

  const personaChipText = !personaConfigured
    ? "评论人设"
    : `人设：${activePersona?.name || activeLibrary?.name || "已设引导目标"}`;

  const collectChipText = !collectConfigured
    ? "采集限制"
    : prefs.collectFields.length > 0
      ? `采集限制：${prefs.collectFields.length} 字段`
      : `采集限制：${activeCollectTemplate!.name} (${activeCollectTemplate!.fields.length}项)`;

  const profileChipText = !profileConfigured
    ? "头像昵称"
    : `注入：${[prefs.profileUpdate.update_avatar ? "头像" : "", prefs.profileUpdate.update_nickname ? "昵称" : ""].filter(Boolean).join("+")}`;

  const multiAppChipText = multiAppConfigured ? `分身 #${prefs.appUserId}` : "应用空间：主应用";
  const accountConfigured = prefs.memoryEnabled;
  const accountChipText = !prefs.memoryEnabled
    ? "帖子防重：关"
    : prefs.accountId.trim()
      ? `帖子防重：${prefs.accountId.trim()}`
      : "帖子防重：自动识别账号";

  const toggleDrawer = (key: DrawerKey) => {
    setOpenDrawer((prev) => (prev === key ? null : key));
  };

  const resetLoop = () => {
    updatePref("loopMode", "once");
    updatePref("rotateIpEvery", "0");
    if (openDrawer === "loop") setOpenDrawer(null);
  };

  const resetPersona = () => {
    updatePref("personaId", "");
    updatePref("libraryId", "");
    updatePref("promoIntent", "");
    if (openDrawer === "persona") setOpenDrawer(null);
  };

  const resetCollect = () => {
    setShowCustomCollectFields(false);
    updatePref("collectTemplateId", "");
    updatePref("collectFields", []);
    if (openDrawer === "collect") setOpenDrawer(null);
  };

  const resetProfile = () => {
    updatePref("profileUpdate", { ...prefs.profileUpdate, enabled: false });
    if (openDrawer === "profile") setOpenDrawer(null);
  };

  const handleTaskKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void handleStartClick();
    }
  };

  const handleStartClick = async () => {
    if (!prefs.taskInput.trim()) {
      triggerTaskError("请输入要执行的手机操作任务描述");
      return;
    }
    setTaskError("");
    await onStartAgent();
  };

  const handleStartAllClick = async () => {
    if (!prefs.taskInput.trim()) {
      triggerTaskError("请输入要执行的手机操作任务描述");
      return;
    }
    setTaskError("");
    await onStartAllAgents();
  };

  return (
    <section
      className="tab-panel"
      id="panelConsole"
      role="tabpanel"
      aria-labelledby="tabConsole"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      <div
        className={`confirm-strip-wrap${waitingConfirm || showBgConfirmBanner ? " is-open" : ""}`}
        id="confirmBanner"
        role="alert"
        aria-hidden={!waitingConfirm && !showBgConfirmBanner}
      >
        <div className="confirm-strip-inner">
          <div className="confirm-strip">
            <div className="confirm-msg">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <span id="confirmMsg">
                {waitingConfirm
                  ? confirmMessage
                  : `后台设备 ${bgWaitingDevices.map((d) => d.serial).join(", ")} 正在等待敏感操作确认`}
              </span>
            </div>
            <div className="btn-group">
              {waitingConfirm ? (
                <>
                  <button type="button" className="btn btn-sm btn-attention" onClick={() => void onConfirmAction(true)}>
                    允许继续
                  </button>
                  <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => void onConfirmAction(false)}>
                    取消并中断
                  </button>
                </>
              ) : (
                bgWaitingDevices[0] && (
                  <button
                    type="button"
                    className="btn btn-sm btn-attention"
                    onClick={() => onSelectDevice(bgWaitingDevices[0]!.serial)}
                  >
                    {`切换到 ${bgWaitingDevices[0]!.serial}`}
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="command-band">
        <div className="command-head">
          <h1 className="command-title">任务控制台</h1>
          <div className="config-inline">
            {hasSelectedDevice ? (
              <button
                type="button"
                className={`status-pill-btn ${waitingConfirm ? "is-missing" : running ? "is-running" : "is-ready"}`}
                id="summaryDeviceStatus"
                onClick={() => onSwitchTab("devices")}
                title={`当前目标设备：${selectedSerial}（点击前往设备管理）`}
              >
                <span className="status-pill-dot" aria-hidden="true" />
                <span>{running ? `${selectedDeviceLabel} · 运行中` : selectedDeviceLabel}</span>
              </button>
            ) : (
              <button
                type="button"
                className="status-pill-btn is-missing"
                id="summaryDeviceStatus"
                onClick={() => onSwitchTab("devices")}
                title="前往连接手机设备"
              >
                <span>未连设备</span>
              </button>
            )}
            <button
              type="button"
              className={modelPillClass}
              id="summaryKeyStatus"
              onClick={() => (keyReady ? onSwitchTab("settings") : onFocusApiKey())}
              title={keyReady ? "点击修改模型与运行设置" : "点击配置模型 API Key"}
            >
              <span>{modelPillText}</span>
            </button>
          </div>
        </div>

        {running && !showFullTaskWhileRunning ? (
          <div className="running-task-summary" aria-label="当前运行中的任务摘要">
            <div className="running-task-main">
              <span className="running-task-badge">{waitingConfirm ? "待确认" : "执行中"}</span>
              <span className="running-task-text" title={prefs.taskInput}>
                {prefs.taskInput}
              </span>
            </div>
            <div className="running-task-meta">
              {loopConfigured && <span className="running-task-tag">{loopChipText}</span>}
              {personaConfigured && <span className="running-task-tag">{personaChipText}</span>}
              {collectConfigured && <span className="running-task-tag">{collectChipText}</span>}
              {profileConfigured && <span className="running-task-tag">{profileChipText}</span>}
              {multiAppConfigured && <span className="running-task-tag">{multiAppChipText}</span>}
              {accountConfigured && <span className="running-task-tag">{accountChipText}</span>}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setShowFullTaskWhileRunning(true)}
              >
                展开指令
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="field">
          <div className="task-composer-head">
            <label htmlFor="taskInput" className="field-label">
              你想让手机做什么？
            </label>
            <div className="task-composer-tools">
              <span className="field-control field-control-select task-tpl-select-wrap">
                <select
                  id="savedTaskSelect"
                  className="select"
                  aria-label="套用已保存的任务模板"
                  value={selectedTemplateId}
                  onChange={(e) => {
                    const rawVal = e.target.value;
                    const id = Number(rawVal || 0);
                    if (!id) {
                      setSelectedTemplateId("");
                      return;
                    }
                    const tpl = savedTasks.find((t) => t.id === id);
                    if (tpl) {
                      setSelectedTemplateId(rawVal);
                      setTaskError("");
                      onApplyTemplate(tpl);
                    }
                  }}
                >
                  <option value="">{savedTasks.length ? "套用模板…" : "暂无模板"}</option>
                  {savedTasks.map((t) => (
                    <option key={t.id} value={String(t.id)}>
                      {`${t.name}（${fmtLoopMode(t.loop_mode, t.target_rounds)}）`}
                    </option>
                  ))}
                </select>
              </span>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={!prefs.taskInput.trim()}
                onClick={() => onSaveTemplate(triggerTaskError)}
              >
                存为模板
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onManageTemplates}>
                管理
              </button>
            </div>
          </div>

          <span className="field-control">
            <textarea
              id="taskInput"
              className={`textarea textarea-task${taskError ? " is-error" : ""}${shakeTask ? " is-shaking" : ""}`}
              placeholder="用自然语言描述目标，例如：打开小红书搜索「露营灯」，查看前 3 篇笔记并采集标题和点赞数"
              value={prefs.taskInput}
              onChange={(e) => {
                setSelectedTemplateId("");
                setTaskError("");
                updatePref("taskInput", e.target.value);
              }}
              onKeyDown={handleTaskKeyDown}
            />
          </span>
          {taskError && (
            <span className="field-error" id="taskInputError" role="alert">
              {taskError}
            </span>
          )}

          {!prefs.taskInput.trim() && !running && (
            <div className="task-examples-row" aria-label="快捷示例指令">
              <span className="task-examples-label">试试：</span>
              {STARTER_EXAMPLES.map((example) => (
                <button
                  key={example.label}
                  type="button"
                  className="task-example-chip"
                  onClick={() => {
                    setSelectedTemplateId("");
                    setTaskError("");
                    updatePref("taskInput", example.task);
                  }}
                >
                  {example.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="console-options-bar" aria-label="任务可选配置">
          <div className="console-opt-pill">
            <button
              type="button"
              id="toggleLoopOptBtn"
              className={`console-opt-chip${openDrawer === "loop" ? " is-open" : ""}${loopConfigured ? " is-configured" : ""}`}
              aria-expanded={openDrawer === "loop"}
              onClick={() => toggleDrawer("loop")}
            >
              <span>{loopChipText}</span>
            </button>
            {loopConfigured && !running && (
              <button
                type="button"
                className="console-opt-clear"
                aria-label="重置为单次执行"
                title="恢复单次执行"
                onClick={resetLoop}
              >
                ×
              </button>
            )}
          </div>

          <div className="console-opt-pill">
            <button
              type="button"
              id="togglePersonaOptBtn"
              className={`console-opt-chip${openDrawer === "persona" ? " is-open" : ""}${personaConfigured ? " is-configured" : ""}`}
              aria-expanded={openDrawer === "persona"}
              onClick={() => toggleDrawer("persona")}
            >
              <span>{personaChipText}</span>
            </button>
            {personaConfigured && !running && (
              <button
                type="button"
                className="console-opt-clear"
                aria-label="清除评论人设配置"
                title="清除评论人设"
                onClick={resetPersona}
              >
                ×
              </button>
            )}
          </div>

          <div className="console-opt-pill">
            <button
              type="button"
              id="toggleCollectOptBtn"
              className={`console-opt-chip${openDrawer === "collect" ? " is-open" : ""}${collectConfigured ? " is-configured" : ""}`}
              aria-expanded={openDrawer === "collect"}
              onClick={() => toggleDrawer("collect")}
            >
              <span>{collectChipText}</span>
            </button>
            {collectConfigured && !running && (
              <button
                type="button"
                className="console-opt-clear"
                aria-label="清除采集字段限制"
                title="清除采集限制"
                onClick={resetCollect}
              >
                ×
              </button>
            )}
          </div>

          {profileConfigured && (
          <div className={`console-opt-pill${profileAttention ? " is-attention" : ""}`}>
            <button
              type="button"
              id="toggleProfileOptBtn"
              className={`console-opt-chip${openDrawer === "profile" ? " is-open" : ""}${profileConfigured ? " is-configured" : ""}${profileAttention ? " is-attention" : ""}`}
              aria-expanded={openDrawer === "profile"}
              onClick={() => toggleDrawer("profile")}
            >
              {profileConfigured && <span className="console-opt-dot" aria-hidden="true" />}
              <span>{profileChipText}</span>
            </button>
            {profileConfigured && !running && !profileLockedByTemplate && (
              <button
                type="button"
                className="console-opt-clear"
                aria-label="关闭头像昵称注入"
                title="关闭头像昵称注入"
                onClick={resetProfile}
              >
                ×
              </button>
            )}
          </div>
          )}

          {deviceUsers.length > 1 && (
            <div className="console-opt-pill">
              <button
                type="button"
                id="toggleMultiAppOptBtn"
                className={`console-opt-chip${openDrawer === "multiapp" ? " is-open" : ""}${multiAppConfigured ? " is-configured" : ""}`}
                aria-expanded={openDrawer === "multiapp"}
                onClick={() => toggleDrawer("multiapp")}
              >
                <span>{multiAppChipText}</span>
              </button>
              {multiAppConfigured && !running && (
                <button
                  type="button"
                  className="console-opt-clear"
                  aria-label="切回主应用空间"
                  title="切回主应用"
                  onClick={() => {
                    updatePref("appUserId", "");
                    if (openDrawer === "multiapp") setOpenDrawer(null);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          )}

          <div className="console-opt-pill">
            <button
              type="button"
              id="toggleAccountOptBtn"
              className={`console-opt-chip${openDrawer === "account" ? " is-open" : ""}${accountConfigured ? " is-configured" : ""}`}
              aria-expanded={openDrawer === "account"}
              onClick={() => toggleDrawer("account")}
            >
              <span>{accountChipText}</span>
            </button>
            {accountConfigured && !running && (
              <button
                type="button"
                className="console-opt-clear"
                aria-label="关闭帖子防重"
                title="关闭帖子防重"
                onClick={() => {
                  updatePref("memoryEnabled", false);
                  if (openDrawer === "account") setOpenDrawer(null);
                }}
              >
                ×
              </button>
            )}
          </div>
        </div>
          </>
        )}

        {renderedDrawerModal && (() => {
          const modalMeta: Record<DrawerKey, { title: string; subtitle: string }> = {
            loop: {
              title: "循环执行与自动换 IP",
              subtitle: "设置执行轮数、轮间等待时长与自动换 IP 频率",
            },
            persona: {
              title: "评论人设与互动话术",
              subtitle: "选择人物风格、评论策略与专属话术库",
            },
            collect: {
              title: "采集限制（可选）",
              subtitle: "绑定或自定义采集字段，让 AI 按固定格式整理数据",
            },
            profile: {
              title: "头像与昵称注入",
              subtitle: "通过 adb 命令直接把头像推送到手机相册，并将目标昵称注入给 AI 填写",
            },
            multiapp: {
              title: "应用分身空间（多开）",
              subtitle: "选择任务启动的目标应用空间（主应用或多开分身）",
            },
            account: {
              title: "帖子防重",
              subtitle: "按需要开启，避免重复评论同一个帖子或视频（支持按账号隔离）",
            },
          };
          const meta = modalMeta[renderedDrawerModal];
          const secondaryAction =
            renderedDrawerModal === "persona"
              ? { label: "管理人设与话术库 →", onClick: () => { setOpenDrawer(null); onManagePersonas(); } }
              : renderedDrawerModal === "collect"
                ? { label: "管理采集限制 →", onClick: () => { setOpenDrawer(null); onManageCollectTemplates(); } }
                : renderedDrawerModal === "profile"
                  ? { label: "管理资料素材库 →", onClick: () => { setOpenDrawer(null); onManageProfileAssets(); } }
                  : null;

          return (
            <BaseModal
              open={openDrawer !== null}
              phase={drawerModalPhase}
              onClose={() => setOpenDrawer(null)}
              title={meta.title}
              subtitle={meta.subtitle}
              className="modal-md"
              titleId="consoleOptionModalTitle"
              footerSingle={!secondaryAction}
              footer={
                secondaryAction ? (
                  <>
                    <button
                      type="button"
                      className="bx-modal-footer-btn is-secondary"
                      onClick={secondaryAction.onClick}
                    >
                      {secondaryAction.label}
                    </button>
                    <button
                      type="button"
                      className="bx-modal-footer-btn is-primary"
                      onClick={() => setOpenDrawer(null)}
                    >
                      完成
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="bx-modal-footer-btn is-primary"
                    onClick={() => setOpenDrawer(null)}
                  >
                    完成
                  </button>
                )
              }
            >
              <div className="modal-form">
                {renderedDrawerModal === "loop" && (
                  <div className="loop-config-row" id="drawerLoop">
                    <label className="field">
                      <span className="field-label">执行方式</span>
                      <span className="field-control field-control-select">
                        <select
                          id="loopModeSelect"
                          className="select"
                          disabled={running}
                          value={prefs.loopMode}
                          onChange={(e) => updatePref("loopMode", e.target.value as LoopMode)}
                        >
                          <option value="once">单次执行</option>
                          <option value="count">指定轮数循环</option>
                          <option value="infinite">无限循环（手动停止）</option>
                        </select>
                      </span>
                    </label>
                    {prefs.loopMode === "once" ? (
                      <div className="loop-once-note">任务完成后即停止；如需重复执行，请切换为「指定轮数循环」或「无限循环」。</div>
                    ) : (
                      <div className="loop-fields-grid">
                        <label className="field">
                          <span className="field-label">总轮数</span>
                          <span className="field-control">
                            <input
                              id="targetRoundsInput"
                              className="input tabular"
                              type="number"
                              min="1"
                              max="100000"
                              value={prefs.targetRounds}
                              disabled={prefs.loopMode !== "count" || running}
                              onChange={(e) => updatePref("targetRounds", e.target.value)}
                            />
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">每轮间隔 (秒)</span>
                          <span className="field-control">
                            <input
                              id="roundDelayInput"
                              className="input tabular"
                              type="number"
                              min="0"
                              max="3600"
                              step="0.5"
                              disabled={running}
                              value={prefs.roundDelay}
                              onChange={(e) => updatePref("roundDelay", e.target.value)}
                            />
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">自动换 IP（每几轮，0=不换）</span>
                          <span className="field-control">
                            <input
                              id="rotateIpEveryInput"
                              className="input tabular"
                              type="number"
                              min="0"
                              max="10000"
                              disabled={running}
                              value={prefs.rotateIpEvery}
                              onChange={(e) => updatePref("rotateIpEvery", e.target.value)}
                            />
                          </span>
                        </label>
                      </div>
                    )}
                  </div>
                )}

                {renderedDrawerModal === "persona" && (
                  <div id="drawerPersona" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div className="persona-console-row">
                      <label className="field persona-console-field">
                        <span className="field-label">人物风格</span>
                        <span className="field-control field-control-select">
                          <select
                            id="consolePersonaSelect"
                            className="select"
                            disabled={running}
                            value={prefs.personaId}
                            onChange={(e) => onSelectPersona(e.target.value)}
                          >
                            <option value="">不启用（普通执行）</option>
                            {personas.map((p) => (
                              <option key={p.id} value={String(p.id)}>
                                {p.role_tag ? `${p.name}（${p.role_tag}）` : p.name}
                              </option>
                            ))}
                          </select>
                        </span>
                      </label>

                      <label className="field persona-console-field">
                        <span className="field-label">评论方式</span>
                        <span className="field-control field-control-select">
                          <select
                            id="consoleCommentModeSelect"
                            className="select"
                            disabled={running || !personaConfigured}
                            value={prefs.commentMode}
                            onChange={(e) => updatePref("commentMode", e.target.value as CommentMode)}
                          >
                            <option value="hybrid">1:1 交替（内容库 + AI）</option>
                            <option value="ai_only">纯 AI 现场写</option>
                            <option value="library_only">仅从话术库选</option>
                          </select>
                        </span>
                      </label>

                      {prefs.commentMode !== "ai_only" && (
                        <label className="field persona-console-field">
                          <span className="field-label">评论话术库</span>
                          <span className="field-control field-control-select">
                            <select
                              id="consoleLibrarySelect"
                              className="select"
                              disabled={running}
                              value={prefs.libraryId}
                              onChange={(e) => updatePref("libraryId", e.target.value)}
                            >
                              <option value="">不指定话术库</option>
                              {libraries.map((lib) => (
                                <option key={lib.id} value={String(lib.id)}>
                                  {`${lib.name}（${lib.enabled_count} 条）`}
                                </option>
                              ))}
                            </select>
                          </span>
                        </label>
                      )}
                    </div>

                    <label className="field">
                      <span className="field-label">想自然宣传或引导的方向（可选）</span>
                      <span className="field-control">
                        <input
                          id="consolePromoIntentInput"
                          className="input"
                          type="text"
                          disabled={running}
                          placeholder={
                            activePersona?.default_intent
                              ? `默认沿用人设意图：${activePersona.default_intent}`
                              : "例如：推荐轻量化露营灯，重点回应大家关心的续航和防水问题（可留空）"
                          }
                          value={prefs.promoIntent}
                          onChange={(e) => updatePref("promoIntent", e.target.value)}
                        />
                      </span>
                    </label>

                    {activePersona && (
                      <div className="persona-active-hint">
                        <span>{`已启用「${activePersona.name}」：${activePersona.tone_style || activePersona.description}`}</span>
                      </div>
                    )}
                  </div>
                )}

                {renderedDrawerModal === "collect" && (
                  <div id="drawerCollect" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div className="collect-console-bar">
                      <span className="field-control field-control-select" style={{ flex: "1 1 240px" }}>
                        <select
                          id="consoleCollectTemplateSelect"
                          className="select"
                          disabled={running}
                          value={hasCustomCollect ? "custom" : prefs.collectTemplateId}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSelectedTemplateId("");
                            if (val === "custom") {
                              setShowCustomCollectFields(true);
                              if (prefs.collectFields.length === 0 && activeCollectTemplate) {
                                updatePref("collectFields", activeCollectTemplate.fields.map((f) => ({ ...f })));
                              }
                              return;
                            }
                            setShowCustomCollectFields(false);
                            updatePref("collectTemplateId", val);
                            updatePref("collectFields", []);
                          }}
                        >
                          <option value="">不限制（由 AI 自动整理）</option>
                          {collectTemplates.map((tpl) => (
                            <option key={tpl.id} value={String(tpl.id)}>
                              {`限制：${tpl.name}（${tpl.fields.length} 项）`}
                            </option>
                          ))}
                          <option value="custom">自定义字段…</option>
                        </select>
                      </span>
                      {activeCollectTemplate && !hasCustomCollect && (
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          disabled={running}
                          onClick={() => {
                            setShowCustomCollectFields(true);
                            updatePref("collectFields", activeCollectTemplate.fields.map((f) => ({ ...f })));
                          }}
                        >
                          基于此限制微调
                        </button>
                      )}
                    </div>
                    {activeCollectTemplate && !hasCustomCollect && (
                      <div className="collect-fields-chips">
                        {activeCollectTemplate.fields.map((f) => (
                          <span key={f.key} className="collect-field-chip">
                            <span>{f.label}</span>
                            {f.label !== f.key && <span className="collect-field-chip-key mono">{f.key}</span>}
                          </span>
                        ))}
                      </div>
                    )}
                    {hasCustomCollect && (
                      <CollectFieldsEditor
                        id="consoleCollectFieldsInput"
                        disabled={running}
                        fields={prefs.collectFields}
                        onChange={(next) => {
                          setSelectedTemplateId("");
                          updatePref("collectFields", next);
                        }}
                      />
                    )}
                  </div>
                )}

                {renderedDrawerModal === "profile" && (
                  <div id="drawerProfile" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div className="profile-drawer-toggles">
                      <label
                        className="check-light"
                        title={profileLockedByTemplate ? "当前模板已绑定头像/昵称注入，不可在此关闭" : undefined}
                      >
                        <input
                          type="checkbox"
                          disabled={running || profileLockedByTemplate}
                          checked={prefs.profileUpdate.enabled}
                          onChange={(e) => {
                            if (profileLockedByTemplate) return;
                            updatePref("profileUpdate", { ...prefs.profileUpdate, enabled: e.target.checked });
                          }}
                        />
                        <span>
                          {profileLockedByTemplate
                            ? "启用本轮注入（当前模板已绑定，不可关闭）"
                            : "启用本轮注入（总开关：开启后本次运行才会推头像/注昵称）"}
                        </span>
                      </label>
                      <label className="check-light">
                        <input
                          type="checkbox"
                          disabled={running || !prefs.profileUpdate.enabled}
                          checked={prefs.profileUpdate.update_avatar}
                          onChange={(e) =>
                            updatePref("profileUpdate", { ...prefs.profileUpdate, update_avatar: e.target.checked })
                          }
                        />
                        <span>推送头像到相册首位</span>
                      </label>
                      <label className="check-light">
                        <input
                          type="checkbox"
                          disabled={running || !prefs.profileUpdate.enabled}
                          checked={prefs.profileUpdate.update_nickname}
                          onChange={(e) =>
                            updatePref("profileUpdate", { ...prefs.profileUpdate, update_nickname: e.target.checked })
                          }
                        />
                        <span>注入目标昵称</span>
                      </label>
                      <label className="check-light">
                        <input
                          type="checkbox"
                          disabled={running || !prefs.profileUpdate.enabled || !prefs.profileUpdate.update_avatar}
                          checked={prefs.profileUpdate.cleanup_avatar !== false}
                          onChange={(e) =>
                            updatePref("profileUpdate", { ...prefs.profileUpdate, cleanup_avatar: e.target.checked })
                          }
                        />
                        <span>完成后清理手机临时图</span>
                      </label>
                    </div>

                    {prefs.profileUpdate.enabled && (
                      <>
                        <div className="field-grid-2">
                          <label className="field">
                            <span className="field-label">头像来源</span>
                            <span className="field-control field-control-select">
                              <select
                                className="select"
                                disabled={running || !prefs.profileUpdate.update_avatar}
                                value={prefs.profileUpdate.avatar_mode}
                                onChange={(e) =>
                                  updatePref("profileUpdate", {
                                    ...prefs.profileUpdate,
                                    avatar_mode: e.target.value as "pool" | "api",
                                  })
                                }
                              >
                                <option value="pool">优先从本地头像池选（不足时自动拉取）</option>
                                <option value="api">每次从默认头像 API 实时拉取</option>
                              </select>
                            </span>
                          </label>

                          <label className="field">
                            <span className="field-label">默认头像源（DiceBear 本地 / 实拍）</span>
                            <span className="field-control field-control-select">
                              <select
                                className="select"
                                disabled={running || !prefs.profileUpdate.update_avatar}
                                value={prefs.profileUpdate.avatar_provider}
                                onChange={(e) =>
                                  updatePref("profileUpdate", {
                                    ...prefs.profileUpdate,
                                    avatar_provider: e.target.value as AvatarProviderId,
                                  })
                                }
                              >
                                {avatarProviders.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.label}
                                  </option>
                                ))}
                              </select>
                            </span>
                          </label>
                        </div>

                        {prefs.profileUpdate.avatar_provider === "custom_api" && (
                          <div className="field-grid-2">
                            <label className="field">
                              <span className="field-label">自定义头像 API 地址</span>
                              <span className="field-control">
                                <input
                                  type="url"
                                  className="input"
                                  disabled={running}
                                  placeholder="https://example.com/api/avatar"
                                  value={prefs.profileUpdate.avatar_custom_url ?? ""}
                                  onChange={(e) =>
                                    updatePref("profileUpdate", {
                                      ...prefs.profileUpdate,
                                      avatar_custom_url: e.target.value,
                                    })
                                  }
                                />
                              </span>
                            </label>
                            <label className="field">
                              <span className="field-label">JSON 图片路径（可选）</span>
                              <span className="field-control">
                                <input
                                  type="text"
                                  className="input mono"
                                  disabled={running}
                                  placeholder="如 data.url"
                                  value={prefs.profileUpdate.avatar_custom_json_path ?? ""}
                                  onChange={(e) =>
                                    updatePref("profileUpdate", {
                                      ...prefs.profileUpdate,
                                      avatar_custom_json_path: e.target.value,
                                    })
                                  }
                                />
                              </span>
                            </label>
                          </div>
                        )}

                        <div className="field-grid-2">
                          <label className="field">
                            <span className="field-label">昵称来源</span>
                            <span className="field-control field-control-select">
                              <select
                                className="select"
                                disabled={running || !prefs.profileUpdate.update_nickname}
                                value={prefs.profileUpdate.nickname_mode}
                                onChange={(e) =>
                                  updatePref("profileUpdate", {
                                    ...prefs.profileUpdate,
                                    nickname_mode: e.target.value as "pool" | "generate" | "custom_api",
                                  })
                                }
                              >
                                <option value="pool">优先从昵称池挑选（不足时自动生成）</option>
                                <option value="generate">每次按风格实时生成新昵称</option>
                                <option value="custom_api">从自定义名称 API 获取</option>
                              </select>
                            </span>
                          </label>

                          <label className="field">
                            <span className="field-label">起名风格（抖音 / 小红书）</span>
                            <span className="field-control field-control-select">
                              <select
                                className="select"
                                disabled={running || !prefs.profileUpdate.update_nickname}
                                value={prefs.profileUpdate.nickname_style}
                                onChange={(e) =>
                                  updatePref("profileUpdate", {
                                    ...prefs.profileUpdate,
                                    nickname_style: e.target.value as NicknameStyleId,
                                  })
                                }
                              >
                                {nicknameStyles.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.label}
                                  </option>
                                ))}
                              </select>
                            </span>
                          </label>
                        </div>

                        {prefs.profileUpdate.nickname_mode === "custom_api" && (
                          <div className="field-grid-2">
                            <label className="field">
                              <span className="field-label">自定义名称 API 地址</span>
                              <span className="field-control">
                                <input
                                  type="url"
                                  className="input"
                                  disabled={running}
                                  placeholder="https://example.com/api/nickname"
                                  value={prefs.profileUpdate.nickname_custom_url ?? ""}
                                  onChange={(e) =>
                                    updatePref("profileUpdate", {
                                      ...prefs.profileUpdate,
                                      nickname_custom_url: e.target.value,
                                    })
                                  }
                                />
                              </span>
                            </label>
                            <label className="field">
                              <span className="field-label">JSON 字段路径（可选）</span>
                              <span className="field-control">
                                <input
                                  type="text"
                                  className="input mono"
                                  disabled={running}
                                  placeholder="如 data.name"
                                  value={prefs.profileUpdate.nickname_custom_json_path ?? ""}
                                  onChange={(e) =>
                                    updatePref("profileUpdate", {
                                      ...prefs.profileUpdate,
                                      nickname_custom_json_path: e.target.value,
                                    })
                                  }
                                />
                              </span>
                            </label>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {renderedDrawerModal === "multiapp" && deviceUsers.length > 1 && (
                  <label className="field" id="drawerMultiApp">
                    <span className="field-label">目标应用空间</span>
                    <span className="field-control field-control-select">
                      <select
                        id="appUserSelect"
                        className="select"
                        aria-label="应用启动空间（主应用或多开分身）"
                        disabled={running}
                        value={prefs.appUserId}
                        onChange={(e) => updatePref("appUserId", e.target.value)}
                      >
                        <option value="">主应用（默认）</option>
                        {deviceUsers.map((u) => (
                          <option key={u.id} value={String(u.id)}>
                            {u.id === 0 ? "仅主应用 (0)" : `${u.isMultiApp ? "多开分身" : u.name} (${u.id})`}
                          </option>
                        ))}
                      </select>
                    </span>
                    <span className="field-hint">
                      已检测到分身空间：
                      {deviceUsers
                        .filter((u) => u.id !== 0)
                        .map(
                          (u) =>
                            `${u.isMultiApp ? "多开空间" : u.name} #${u.id}${u.apps?.length ? `（${u.apps.join("、")}）` : ""}`,
                        )
                        .join("；")}
                      。也可以直接在任务中写「打开多开小红书」自动识别。
                    </span>
                  </label>
                )}

                {renderedDrawerModal === "account" && (
                  <div className="stack-form" id="drawerAccountMemory">
                    <label className="check-light">
                      <input
                        id="memoryEnabledToggle"
                        type="checkbox"
                        disabled={running}
                        checked={prefs.memoryEnabled}
                        onChange={(e) => updatePref("memoryEnabled", e.target.checked)}
                      />
                      <span>启用帖子/视频防重（已评论自动跳过）</span>
                    </label>

                    {prefs.memoryEnabled && (
                      <label className="field">
                        <span className="field-label">绑定账号 ID（可选）</span>
                        <span className="field-control">
                          <input
                            id="accountMemoryIdInput"
                            type="text"
                            className="input mono"
                            placeholder="留空则先去个人页自动识别，或填小红书号 / 抖音号 / UID"
                            disabled={running}
                            maxLength={64}
                            value={prefs.accountId}
                            onChange={(e) => updatePref("accountId", e.target.value)}
                          />
                        </span>
                        <span className="field-hint">
                          不同账号的防重记录相互独立。留空时，Agent 打开 App 后会先去「我 / 个人主页」识别当前账号 ID；也可以直接填好以锁定账号。
                        </span>
                      </label>
                    )}
                  </div>
                )}
              </div>
            </BaseModal>
          );
        })()}

        <div className="command-actions">
          {!hasSelectedDevice && !running ? (
            <span className="field-hint is-warning-text">请先在顶部选择或连接一台手机设备</span>
          ) : (
            <span className="field-hint">Ctrl/⌘ + Enter 执行</span>
          )}
          <div className="btn-group">
            {running && showFullTaskWhileRunning && (
              <button
                type="button"
                className="btn btn-sm btn-ghost-muted"
                onClick={() => setShowFullTaskWhileRunning(false)}
              >
                收起指令
              </button>
            )}
            {prefs.taskInput.trim() && !running && (
              <button
                type="button"
                className="btn btn-sm btn-ghost-muted"
                onClick={() => {
                  setSelectedTemplateId("");
                  setTaskError("");
                  updatePref("taskInput", "");
                }}
              >
                清空
              </button>
            )}
            {onlineDevices.length > 1 && idleOnlineDevices.length > 0 && (idleOnlineDevices.length > 1 || running) && (
              <button
                type="button"
                className="btn btn-secondary"
                id="startAllBtn"
                onClick={() => void handleStartAllClick()}
                title="对当前所有空闲的在线设备同时启动该任务"
              >
                {`批量下发 (${idleOnlineDevices.length} 台)`}
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              id="startBtn"
              disabled={running || !hasSelectedDevice}
              aria-busy={running ? "true" : undefined}
              title={!hasSelectedDevice ? "请先连接并选择一台手机设备" : undefined}
              onClick={() => void handleStartClick()}
            >
              <span>{running ? "运行中…" : "开始执行"}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <polygon points="6 3 20 12 6 21 6 3" />
              </svg>
            </button>
            <button
              type="button"
              className="btn btn-danger"
              id="stopBtn"
              disabled={!running}
              onClick={() => void onStopAgent()}
            >
              <span>停止</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <rect x="5" y="5" width="14" height="14" />
              </svg>
            </button>
            {(activeRunCount > 1 || (activeRunCount >= 1 && !running)) && (
              <button
                type="button"
                className="btn btn-danger-outline"
                id="stopAllBtn"
                onClick={() => void onStopAllAgents()}
              >
                {`全部停止 (${activeRunCount})`}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="table-zone">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <h2 className="toolbar-title">执行轨迹</h2>
            <div className="trace-metrics">
              <span className="step-progress-meta tabular" id="metricRound">
                {roundMetaText}
              </span>
              <span className="step-progress-meta tabular" id="metricStep">
                {`累计 ${currentStep} 步`}
              </span>
              <span className="step-progress-meta tabular" id="metricElapsed">
                {`${lastElapsedSec.toFixed(1)}s`}
              </span>
              <span className="step-progress-meta tabular" id="logCount">
                {`${events.length} 条记录`}
              </span>
              {collectedCount > 0 && (
                <button
                  type="button"
                  className="status-pill-btn is-ready"
                  id="metricCollected"
                  onClick={onOpenCollected}
                  title="查看与导出已采集内容"
                >
                  {`已采集 ${collectedCount} 条`}
                </button>
              )}
            </div>
          </div>

          <div className="toolbar-right">
            <div className="switcher" role="group" aria-label="轨迹筛选">
              <button
                type="button"
                className="sw-btn"
                aria-pressed={traceFilter === "all"}
                onClick={() => setTraceFilter("all")}
              >
                全部
              </button>
              <button
                type="button"
                className="sw-btn"
                aria-pressed={traceFilter === "step"}
                onClick={() => setTraceFilter("step")}
              >
                仅动作
              </button>
              <button
                type="button"
                className="sw-btn"
                aria-pressed={traceFilter === "alert"}
                onClick={() => setTraceFilter("alert")}
              >
                异常与确认
              </button>
            </div>
            <button
              type="button"
              className={`btn btn-sm btn-ghost-muted${showPerfMetrics ? " is-active-toggle" : ""}`}
              aria-pressed={showPerfMetrics}
              onClick={() => setShowPerfMetrics((v) => !v)}
              title="显示或隐藏每步 VLM / 取帧 / 控件树耗时"
            >
              耗时明细
            </button>
            <button type="button" className="btn btn-sm btn-ghost-muted" onClick={onClearLogs}>
              清空记录
            </button>
          </div>
        </div>

        {running && (
          <div className="trace-live-strip" role="status" aria-live="polite">
            <div className="trace-live-left">
              <span className={`trace-live-dot${waitingConfirm ? " is-paused" : ""}`} aria-hidden="true" />
              <span>
                {waitingConfirm
                  ? "等待人工确认敏感操作，请在上方横幅处理…"
                  : currentStep === 0
                    ? "正在启动任务并采集设备首帧画面…"
                    : `正在执行第 ${currentStep} 步${currentLoopMode !== "once" && currentRound > 0 ? `（第 ${currentRound} 轮）` : ""} · 等待视觉决策或动作完成…`}
              </span>
            </div>
            <span className="trace-live-meta mono tabular">{roundMetaText}</span>
          </div>
        )}

        <div className="table-scroll">
          <table className="bx-table" aria-label="Agent 视觉执行与中断保护轨迹">
            <thead>
              <tr>
                <th scope="col">步数</th>
                <th scope="col">类型</th>
                <th scope="col">动作</th>
                <th scope="col">耗时</th>
                <th scope="col">执行结果与视觉推理</th>
              </tr>
            </thead>
            <tbody id="logList">
              {!filteredEvents.length ? (
                <tr className="row-empty">
                  <td colSpan={5} className="table-empty-cell">
                    <div className="table-empty-box">
                      <strong>{events.length ? "当前筛选条件下无匹配轨迹" : "暂无执行轨迹"}</strong>
                      <span className="field-hint">
                        {events.length
                          ? "切换上方「全部」查看完整记录。"
                          : "填写操作目标并点击「开始执行」即可在此查看实时步骤。"}
                      </span>
                    </div>
                  </td>
                </tr>
              ) : (
                [...filteredEvents]
                  .reverse()
                  .map((ev, revIdx) => (
                    <TraceRow
                      key={ev._seq !== undefined ? ev._seq : `${filteredEvents.length - revIdx}-${ev.type}-${ev.step}`}
                      ev={ev}
                      animate={revIdx === 0}
                      showPerf={showPerfMetrics}
                    />
                  ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
