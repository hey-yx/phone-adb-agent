import { Fragment, useEffect, useState } from "react";
import { fmtCommentMode, fmtLoopMode, fmtTime, IP_ACTION_LABELS, RUN_STATUS_LABELS } from "../api/client";
import type {
  AvatarProviderId,
  AvatarProviderMeta,
  CollectedPostRecord,
  CollectFieldSpec,
  CollectionTemplateRecord,
  CommentLibraryRecord,
  CommentMode,
  DeviceHistoryRecord,
  IpLogRecord,
  LoopMode,
  NicknameStyleId,
  NicknameStyleMeta,
  PersonaRecord,
  ProfileUpdateConfig,
  RunPerfSummary,
  SavedTaskRecord,
  StepMetrics,
  TaskEventRecord,
  TaskRunRecord,
} from "../types";
import { buildCollectedDetailPairs, buildDynamicCollectedTable, formatAppPackageName, formatCollectedAsText, formatCollectedFieldValue, parseCollectedPost } from "../utils/collected";
import { BaseModal, useModalPresence } from "./BaseModal";
import { RunReplayPlayer } from "./RunReplayPlayer";
import { CollectFieldsEditor } from "./CollectFieldsEditor";
import { TraceRow } from "./TraceRow";

export interface SavedTaskDraft {
  name: string;
  task: string;
  loop_mode: LoopMode;
  target_rounds: number;
  round_delay_sec: number;
  rotate_ip_every: number;
  max_steps: number | null;
  max_duration_sec: number | null;
  use_scrcpy?: boolean | null;
  use_ui_tree?: boolean | null;
  persona_id?: number | null;
  library_id?: number | null;
  comment_mode?: CommentMode | null;
  promo_intent?: string;
  collect_template_id?: number | null;
  collect_fields?: CollectFieldSpec[];
  profile_update?: ProfileUpdateConfig | null;
}

export type ModalState =
  | null
  | { kind: "create-template"; draft: SavedTaskDraft }
  | { kind: "template"; template: SavedTaskRecord; editing?: boolean }
  | { kind: "device"; device: DeviceHistoryRecord }
  | { kind: "ip"; log: IpLogRecord }
  | { kind: "collected"; post: CollectedPostRecord }
  | {
      kind: "run";
      run: TaskRunRecord;
      events: TaskEventRecord[];
      eventsTotal?: number;
      eventsTruncated?: boolean;
      perfSummary?: RunPerfSummary;
      collectedPosts?: CollectedPostRecord[];
    };

interface DetailModalProps {
  modal: ModalState;
  personas: PersonaRecord[];
  libraries: CommentLibraryRecord[];
  collectTemplates: CollectionTemplateRecord[];
  avatarProviders: AvatarProviderMeta[];
  nicknameStyles: NicknameStyleMeta[];
  fieldLabelMap?: Record<string, string>;
  onClose: () => void;
  onApplyTemplate: (tpl: SavedTaskRecord) => void;
  onCreateSavedTask: (input: SavedTaskDraft) => Promise<SavedTaskRecord | null>;
  onUpdateSavedTask: (id: number, input: SavedTaskDraft) => Promise<SavedTaskRecord | null>;
  onFillWirelessFromDevice: (d: DeviceHistoryRecord) => void;
}

const DEFAULT_TEMPLATE_PROFILE_UPDATE: ProfileUpdateConfig = {
  enabled: false,
  update_avatar: true,
  update_nickname: true,
  avatar_mode: "pool",
  avatar_provider: "dicebear_lorelei",
  avatar_custom_url: "",
  avatar_custom_json_path: "",
  nickname_mode: "pool",
  nickname_style: "mixed",
  nickname_custom_url: "",
  nickname_custom_json_path: "",
  cleanup_avatar: true,
};

function normalizeTemplateProfileDraft(cfg?: ProfileUpdateConfig | null): ProfileUpdateConfig {
  if (!cfg) return { ...DEFAULT_TEMPLATE_PROFILE_UPDATE };
  return {
    ...DEFAULT_TEMPLATE_PROFILE_UPDATE,
    ...cfg,
    enabled: Boolean(cfg.enabled && (cfg.update_avatar !== false || cfg.update_nickname !== false)),
    update_avatar: cfg.update_avatar !== false,
    update_nickname: cfg.update_nickname !== false,
    cleanup_avatar: cfg.cleanup_avatar !== false,
  };
}

function KvGrid({ pairs }: { pairs: Array<[string, string, boolean]> }) {
  return (
    <>
      {pairs.map(([label, value, isMono], idx) => (
        <div key={`${label}-${idx}`} className="kv-grid">
          <div className="kv-label">{label}</div>
          <div className={isMono ? "kv-val mono" : "kv-val"}>{value || "—"}</div>
        </div>
      ))}
    </>
  );
}

function TemplateFormEditor({
  initialDraft,
  collectTemplates,
  avatarProviders,
  nicknameStyles,
  submitLabel,
  savingLabel,
  onSubmit,
  onCancel,
}: {
  initialDraft: SavedTaskDraft;
  collectTemplates: CollectionTemplateRecord[];
  avatarProviders: AvatarProviderMeta[];
  nicknameStyles: NicknameStyleMeta[];
  submitLabel: string;
  savingLabel: string;
  onSubmit: (draft: SavedTaskDraft) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialDraft.name);
  const [task, setTask] = useState(initialDraft.task);
  const [loopMode, setLoopMode] = useState<LoopMode>(initialDraft.loop_mode || "once");
  const [targetRounds, setTargetRounds] = useState(String(initialDraft.target_rounds || 10));
  const [roundDelaySec, setRoundDelaySec] = useState(String(initialDraft.round_delay_sec ?? 2));
  const [maxSteps, setMaxSteps] = useState(
    initialDraft.max_steps !== null && initialDraft.max_steps !== undefined ? String(initialDraft.max_steps) : "",
  );
  const [maxDurationSec, setMaxDurationSec] = useState(
    initialDraft.max_duration_sec !== null && initialDraft.max_duration_sec !== undefined
      ? String(initialDraft.max_duration_sec)
      : "",
  );
  const [collectTemplateId, setCollectTemplateId] = useState<string>(
    initialDraft.collect_template_id ? String(initialDraft.collect_template_id) : "",
  );
  const [collectFields, setCollectFields] = useState<CollectFieldSpec[]>(initialDraft.collect_fields ?? []);
  const [customCollectOpen, setCustomCollectOpen] = useState<boolean>(
    Boolean(initialDraft.collect_fields && initialDraft.collect_fields.length > 0),
  );
  const [advancedLimitsOpen, setAdvancedLimitsOpen] = useState<boolean>(
    Boolean(
      (initialDraft.max_steps !== null && initialDraft.max_steps !== undefined) ||
        (initialDraft.max_duration_sec !== null && initialDraft.max_duration_sec !== undefined),
    ),
  );
  const [profileUpdate, setProfileUpdate] = useState<ProfileUpdateConfig>(() =>
    normalizeTemplateProfileDraft(initialDraft.profile_update),
  );
  const [errorMsg, setErrorMsg] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(initialDraft.name);
    setTask(initialDraft.task);
    setLoopMode(initialDraft.loop_mode || "once");
    setTargetRounds(String(initialDraft.target_rounds || 10));
    setRoundDelaySec(String(initialDraft.round_delay_sec ?? 2));
    setMaxSteps(
      initialDraft.max_steps !== null && initialDraft.max_steps !== undefined ? String(initialDraft.max_steps) : "",
    );
    setMaxDurationSec(
      initialDraft.max_duration_sec !== null && initialDraft.max_duration_sec !== undefined
        ? String(initialDraft.max_duration_sec)
        : "",
    );
    setCollectTemplateId(initialDraft.collect_template_id ? String(initialDraft.collect_template_id) : "");
    setCollectFields(initialDraft.collect_fields ?? []);
    setCustomCollectOpen(Boolean(initialDraft.collect_fields && initialDraft.collect_fields.length > 0));
    setAdvancedLimitsOpen(
      Boolean(
        (initialDraft.max_steps !== null && initialDraft.max_steps !== undefined) ||
          (initialDraft.max_duration_sec !== null && initialDraft.max_duration_sec !== undefined),
      ),
    );
    setProfileUpdate(normalizeTemplateProfileDraft(initialDraft.profile_update));
    setErrorMsg("");
    setSaving(false);
  }, [initialDraft]);

  const handleSave = async () => {
    const trimmedTask = task.trim();
    if (!trimmedTask) {
      setErrorMsg("任务内容不能为空");
      return;
    }
    setSaving(true);
    setErrorMsg("");
    const parsedRounds = Math.min(100000, Math.max(1, Math.round(Number(targetRounds) || 10)));
    const parsedDelay = Math.min(3600, Math.max(0, Number(roundDelaySec) || 0));
    const parsedMaxSteps =
      maxSteps.trim() === "" ? null : Math.min(1000, Math.max(1, Math.round(Number(maxSteps) || 300)));
    const parsedMaxDuration =
      maxDurationSec.trim() === "" ? null : Math.min(86400, Math.max(0, Math.round(Number(maxDurationSec) || 0)));
    const parsedCollectTplId = collectTemplateId ? Number(collectTemplateId) : null;
    await onSubmit({
      name: name.trim() || trimmedTask.replace(/\s+/g, " ").slice(0, 24),
      task: trimmedTask,
      loop_mode: loopMode,
      target_rounds: loopMode === "count" ? parsedRounds : loopMode === "infinite" ? 0 : 1,
      round_delay_sec: parsedDelay,
      rotate_ip_every: initialDraft.rotate_ip_every ?? 0,
      max_steps: parsedMaxSteps,
      max_duration_sec: parsedMaxDuration,
      use_scrcpy: initialDraft.use_scrcpy ?? null,
      use_ui_tree: initialDraft.use_ui_tree ?? null,
      persona_id: initialDraft.persona_id ?? null,
      library_id: initialDraft.library_id ?? null,
      comment_mode: initialDraft.comment_mode ?? null,
      promo_intent: initialDraft.promo_intent ?? "",
      collect_template_id: parsedCollectTplId,
      collect_fields: customCollectOpen ? collectFields : [],
      profile_update:
        profileUpdate.enabled && (profileUpdate.update_avatar || profileUpdate.update_nickname) ? profileUpdate : null,
    });
    setSaving(false);
  };

  return (
    <>
      <div className="bx-modal-body">
        <div className="modal-form">
          <label className="field">
            <span className="field-label">模板名称</span>
            <span className="field-control">
              <input
                type="text"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="为该模板起个易辨识的名称"
              />
            </span>
          </label>

          <div className="field-grid-2">
            <label className="field">
              <span className="field-label">循环模式</span>
              <span className="field-control field-control-select">
                <select
                  className="select"
                  value={loopMode}
                  onChange={(e) => setLoopMode(e.target.value as LoopMode)}
                >
                  <option value="once">单次执行</option>
                  <option value="count">指定轮数</option>
                  <option value="infinite">无限循环（直到手动停止）</option>
                </select>
              </span>
            </label>
            <label className="field">
              <span className="field-label">目标轮数</span>
              <span className="field-control">
                <input
                  type="number"
                  className="input tabular"
                  min={1}
                  max={100000}
                  disabled={loopMode !== "count"}
                  value={targetRounds}
                  onChange={(e) => setTargetRounds(e.target.value)}
                />
              </span>
            </label>
          </div>

          <label className="field">
            <span className="field-label">轮间延迟（秒）</span>
            <span className="field-control">
              <input
                type="number"
                className="input tabular"
                min={0}
                max={3600}
                step="0.5"
                value={roundDelaySec}
                onChange={(e) => setRoundDelaySec(e.target.value)}
              />
            </span>
          </label>

          <div className="advanced-details" data-open={advancedLimitsOpen ? "true" : "false"}>
            <button
              type="button"
              className="advanced-details-head"
              aria-expanded={advancedLimitsOpen}
              onClick={() => setAdvancedLimitsOpen((v) => !v)}
            >
              <span>高级限制（可选，默认跟随全局设置）</span>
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
            <div className="advanced-details-panel" aria-hidden={!advancedLimitsOpen}>
              <div className="advanced-details-inner">
                <div className="advanced-details-body">
                  <div className="field-grid-2">
                    <label className="field">
                      <span className="field-label">单轮步数上限（留空跟随全局）</span>
                      <span className="field-control">
                        <input
                          type="number"
                          className="input tabular"
                          min={1}
                          max={1000}
                          placeholder="跟随全局"
                          value={maxSteps}
                          onChange={(e) => setMaxSteps(e.target.value)}
                        />
                      </span>
                    </label>
                    <label className="field">
                      <span className="field-label">耗时上限秒数（0=不限时，留空跟随全局）</span>
                      <span className="field-control">
                        <input
                          type="number"
                          className="input tabular"
                          min={0}
                          max={86400}
                          placeholder="跟随全局"
                          value={maxDurationSec}
                          onChange={(e) => setMaxDurationSec(e.target.value)}
                        />
                      </span>
                    </label>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <label className="field">
            <span className="field-label">任务内容</span>
            <span className="field-control">
              <textarea
                className={`textarea${errorMsg ? " is-error" : ""}`}
                rows={5}
                value={task}
                onChange={(e) => {
                  setErrorMsg("");
                  setTask(e.target.value);
                }}
                placeholder="例如：打开抖音刷推荐流 5 分钟后返回桌面"
              />
            </span>
            {errorMsg && (
              <span className="field-error" role="alert">
                {errorMsg}
              </span>
            )}
          </label>

          <div className="field">
            <span className="field-label">采集限制（可选，限制任务采集的属性名）</span>
            <span className="field-control field-control-select">
              <select
                className="select"
                disabled={saving}
                value={customCollectOpen ? "custom" : collectTemplateId}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "custom") {
                    setCustomCollectOpen(true);
                    if (collectFields.length === 0 && collectTemplateId) {
                      const found = collectTemplates.find((t) => String(t.id) === collectTemplateId);
                      if (found) setCollectFields(found.fields.map((f) => ({ ...f })));
                    }
                    return;
                  }
                  setCustomCollectOpen(false);
                  setCollectTemplateId(val);
                  setCollectFields([]);
                }}
              >
                <option value="">不限制（由模型自由定义）</option>
                {collectTemplates.map((tpl) => (
                  <option key={tpl.id} value={String(tpl.id)}>
                    {`${tpl.name}（${tpl.fields.map((f) => f.label).join(" / ")}）`}
                  </option>
                ))}
                <option value="custom">自定义字段配置…</option>
              </select>
            </span>
            {!customCollectOpen &&
              collectTemplateId &&
              (() => {
                const selectedTpl = collectTemplates.find((t) => String(t.id) === collectTemplateId);
                if (!selectedTpl?.fields.length) return null;
                return (
                  <>
                    <div className="collect-fields-chips" style={{ marginTop: 6 }}>
                      {selectedTpl.fields.map((f) => (
                        <span key={f.key} className="collect-field-chip">
                          <span>{f.label}</span>
                          {f.label !== f.key && <span className="collect-field-chip-key mono">{f.key}</span>}
                        </span>
                      ))}
                    </div>
                    <span className="field-hint">
                      绑定后，AI 执行采集时会自动按上述字段输出，无需在任务内容里重复罗列字段名。
                    </span>
                  </>
                );
              })()}
          </div>

          {customCollectOpen && (
            <div className="field">
              <span className="field-label">自定义采集字段（英文 key + 中文显示名）</span>
              <CollectFieldsEditor
                id="templateCollectFieldsInput"
                disabled={saving}
                fields={collectFields}
                onChange={setCollectFields}
              />
            </div>
          )}

          <div className="field">
            <span className="field-label">头像与昵称注入（绑定资料素材库）</span>
            <span className="field-control field-control-select">
              <select
                className="select"
                disabled={saving}
                value={profileUpdate.enabled ? "on" : "off"}
                onChange={(e) => {
                  const enabled = e.target.value === "on";
                  setProfileUpdate((prev) => ({
                    ...prev,
                    enabled,
                    update_avatar: enabled ? prev.update_avatar || !prev.update_nickname : prev.update_avatar,
                  }));
                }}
              >
                <option value="off">不启用（普通任务）</option>
                <option value="on">启用（自动推头像 / 注昵称，默认关联资料素材库）</option>
              </select>
            </span>
          </div>

          {profileUpdate.enabled && (
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
              <div className="profile-drawer-toggles">
                <label className="check-light">
                  <input
                    type="checkbox"
                    disabled={saving}
                    checked={profileUpdate.update_avatar}
                    onChange={(e) => {
                      const nextAvatar = e.target.checked;
                      setProfileUpdate((prev) => ({
                        ...prev,
                        enabled: nextAvatar || prev.update_nickname,
                        update_avatar: nextAvatar,
                      }));
                    }}
                  />
                  <span>推送头像到相册首位</span>
                </label>
                <label className="check-light">
                  <input
                    type="checkbox"
                    disabled={saving}
                    checked={profileUpdate.update_nickname}
                    onChange={(e) => {
                      const nextNick = e.target.checked;
                      setProfileUpdate((prev) => ({
                        ...prev,
                        enabled: prev.update_avatar || nextNick,
                        update_nickname: nextNick,
                      }));
                    }}
                  />
                  <span>注入目标昵称</span>
                </label>
                <label className="check-light">
                  <input
                    type="checkbox"
                    disabled={saving || !profileUpdate.update_avatar}
                    checked={profileUpdate.cleanup_avatar !== false}
                    onChange={(e) =>
                      setProfileUpdate((prev) => ({ ...prev, cleanup_avatar: e.target.checked }))
                    }
                  />
                  <span>完成后清理手机临时图</span>
                </label>
              </div>

              <div className="field-grid-2">
                <label className="field">
                  <span className="field-label">头像来源</span>
                  <span className="field-control field-control-select">
                    <select
                      className="select"
                      disabled={saving || !profileUpdate.update_avatar}
                      value={profileUpdate.avatar_mode}
                      onChange={(e) =>
                        setProfileUpdate((prev) => ({
                          ...prev,
                          avatar_mode: e.target.value as "pool" | "api",
                        }))
                      }
                    >
                      <option value="pool">优先从本地头像池选（不足时自动拉取）</option>
                      <option value="api">每次从默认头像 API 实时拉取</option>
                    </select>
                  </span>
                </label>

                <label className="field">
                  <span className="field-label">默认头像源</span>
                  <span className="field-control field-control-select">
                    <select
                      className="select"
                      disabled={saving || !profileUpdate.update_avatar}
                      value={profileUpdate.avatar_provider}
                      onChange={(e) =>
                        setProfileUpdate((prev) => ({
                          ...prev,
                          avatar_provider: e.target.value as AvatarProviderId,
                        }))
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

              <div className="field-grid-2">
                <label className="field">
                  <span className="field-label">昵称来源</span>
                  <span className="field-control field-control-select">
                    <select
                      className="select"
                      disabled={saving || !profileUpdate.update_nickname}
                      value={profileUpdate.nickname_mode}
                      onChange={(e) =>
                        setProfileUpdate((prev) => ({
                          ...prev,
                          nickname_mode: e.target.value as "pool" | "generate" | "custom_api",
                        }))
                      }
                    >
                      <option value="pool">优先从昵称池挑选（不足时自动生成）</option>
                      <option value="generate">每次按风格实时生成新昵称</option>
                      <option value="custom_api">从自定义名称 API 获取</option>
                    </select>
                  </span>
                </label>

                <label className="field">
                  <span className="field-label">起名风格</span>
                  <span className="field-control field-control-select">
                    <select
                      className="select"
                      disabled={saving || !profileUpdate.update_nickname}
                      value={profileUpdate.nickname_style}
                      onChange={(e) =>
                        setProfileUpdate((prev) => ({
                          ...prev,
                          nickname_style: e.target.value as NicknameStyleId,
                        }))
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
            </div>
          )}
        </div>
      </div>

      <div className="bx-modal-footer">
        <button type="button" className="bx-modal-footer-btn is-secondary" disabled={saving} onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="bx-modal-footer-btn is-primary"
          disabled={saving}
          aria-busy={saving ? "true" : undefined}
          onClick={() => void handleSave()}
        >
          {saving && <span className="inline-spinner" aria-hidden="true" />}
          <span>{saving ? savingLabel : submitLabel}</span>
        </button>
      </div>
    </>
  );
}

function TemplateModalContent({
  template,
  personas,
  libraries,
  collectTemplates,
  avatarProviders,
  nicknameStyles,
  initialEditing,
  onClose,
  onApplyTemplate,
  onUpdateSavedTask,
}: {
  template: SavedTaskRecord;
  personas: PersonaRecord[];
  libraries: CommentLibraryRecord[];
  collectTemplates: CollectionTemplateRecord[];
  avatarProviders: AvatarProviderMeta[];
  nicknameStyles: NicknameStyleMeta[];
  initialEditing: boolean;
  onClose: () => void;
  onApplyTemplate: (tpl: SavedTaskRecord) => void;
  onUpdateSavedTask: (id: number, input: SavedTaskDraft) => Promise<SavedTaskRecord | null>;
}) {
  const [isEditing, setIsEditing] = useState(initialEditing);

  useEffect(() => {
    setIsEditing(initialEditing);
  }, [template.id, initialEditing]);

  if (!isEditing) {
    const maxStepsLabel = template.max_steps ? `${template.max_steps} 步/轮` : "跟随全局设置";
    const maxDurationLabel =
      template.max_duration_sec === null || template.max_duration_sec === undefined
        ? "跟随全局设置"
        : template.max_duration_sec === 0
          ? "不限时"
          : `${template.max_duration_sec} 秒`;
    const personaName = template.persona_id
      ? (personas.find((p) => p.id === template.persona_id)?.name ?? `#${template.persona_id}`)
      : "未启用";
    const libraryName = template.library_id
      ? (libraries.find((l) => l.id === template.library_id)?.name ?? `#${template.library_id}`)
      : "不指定";
    const boundCollectTpl = template.collect_template_id
      ? collectTemplates.find((ct) => ct.id === template.collect_template_id)
      : undefined;
    const effectiveCollectFields =
      template.collect_fields && template.collect_fields.length > 0
        ? template.collect_fields
        : (boundCollectTpl?.fields ?? []);
    const collectFieldLabel = effectiveCollectFields.length
      ? effectiveCollectFields.map((f) => (f.label !== f.key ? `${f.label} (${f.key})` : f.key)).join(" · ")
      : "不限制（由模型自由定义）";
    const pairs: Array<[string, string, boolean]> = [
      ["模板名称", template.name, false],
      ["循环模式", fmtLoopMode(template.loop_mode, template.target_rounds), false],
      ["轮间延迟", `${template.round_delay_sec} 秒`, false],
      [
        "换 IP 策略",
        template.rotate_ip_every > 0 ? `每 ${template.rotate_ip_every} 轮` : "不自动换 IP",
        false,
      ],
      ["单轮步数上限", maxStepsLabel, false],
      ["全局耗时上限", maxDurationLabel, false],
      ["人物风格", personaName, false],
      ["评论策略", template.comment_mode ? fmtCommentMode(template.comment_mode) : "未启用", false],
      ["评论内容库", libraryName, false],
      ...(template.promo_intent ? ([["核心宣传目标", template.promo_intent, false]] as Array<[string, string, boolean]>) : []),
      ["采集限制", boundCollectTpl ? boundCollectTpl.name : "未绑定（按自定义或自由采集）", false],
      ["限制采集字段", collectFieldLabel, false],
      [
        "头像/昵称注入",
        template.profile_update?.enabled &&
        (template.profile_update.update_avatar || template.profile_update.update_nickname)
          ? `已启用（${template.profile_update.update_avatar ? `头像: ${template.profile_update.avatar_mode === "api" ? template.profile_update.avatar_provider : "素材池"}` : "不改头像"} / ${template.profile_update.update_nickname ? `昵称: ${template.profile_update.nickname_style}` : "不改昵称"}）`
          : "未启用",
        false,
      ],
      ["创建时间", fmtTime(template.created_at), true],
      ["更新时间", fmtTime(template.updated_at), true],
      ["任务内容", template.task, false],
    ];
    return (
      <>
        <div className="bx-modal-body">
          <KvGrid pairs={pairs} />
        </div>
        <div className="bx-modal-footer">
          <button type="button" className="bx-modal-footer-btn is-secondary" onClick={() => setIsEditing(true)}>
            编辑模板
          </button>
          <button
            type="button"
            className="bx-modal-footer-btn is-primary"
            onClick={() => {
              onApplyTemplate(template);
              onClose();
            }}
          >
            载入到控制台
          </button>
        </div>
      </>
    );
  }

  return (
    <TemplateFormEditor
      collectTemplates={collectTemplates}
      avatarProviders={avatarProviders}
      nicknameStyles={nicknameStyles}
      initialDraft={{
        name: template.name,
        task: template.task,
        loop_mode: template.loop_mode || "once",
        target_rounds: template.target_rounds || 10,
        round_delay_sec: template.round_delay_sec ?? 2,
        rotate_ip_every: template.rotate_ip_every ?? 0,
        max_steps: template.max_steps ?? null,
        max_duration_sec: template.max_duration_sec ?? null,
        use_scrcpy:
          template.use_scrcpy === null || template.use_scrcpy === undefined ? null : Boolean(template.use_scrcpy),
        use_ui_tree:
          template.use_ui_tree === null || template.use_ui_tree === undefined ? null : Boolean(template.use_ui_tree),
        persona_id: template.persona_id ?? null,
        library_id: template.library_id ?? null,
        comment_mode: template.comment_mode ?? null,
        promo_intent: template.promo_intent ?? "",
        collect_template_id: template.collect_template_id ?? null,
        collect_fields: template.collect_fields ?? [],
        profile_update: template.profile_update ?? null,
      }}
      submitLabel="保存修改"
      savingLabel="保存中…"
      onSubmit={async (draft) => {
        const updated = await onUpdateSavedTask(template.id, draft);
        if (updated) {
          setIsEditing(false);
          return true;
        }
        return false;
      }}
      onCancel={() => {
        if (initialEditing) {
          onClose();
        } else {
          setIsEditing(false);
        }
      }}
    />
  );
}

export function DetailModal({
  modal,
  personas,
  libraries,
  collectTemplates,
  avatarProviders,
  nicknameStyles,
  fieldLabelMap,
  onClose,
  onApplyTemplate,
  onCreateSavedTask,
  onUpdateSavedTask,
  onFillWirelessFromDevice,
}: DetailModalProps) {
  const { rendered: renderedModal, phase } = useModalPresence(modal);
  const [expandedCollectedId, setExpandedCollectedId] = useState<number | null>(null);
  const [copiedCollected, setCopiedCollected] = useState(false);

  useEffect(() => {
    setExpandedCollectedId(null);
  }, [modal]);

  if (!renderedModal) return null;

  let title = "详情";
  let subtitle = "";
  if (renderedModal.kind === "create-template") {
    title = "保存为常用任务模板";
    subtitle = "保存后可在控制台快捷载入，并同步步数与耗时上限";
  } else if (renderedModal.kind === "template") {
    title = "常用模板详情";
    subtitle = `#${renderedModal.template.id} · ${renderedModal.template.name}`;
  } else if (renderedModal.kind === "device") {
    title = "设备连接详情";
    subtitle = renderedModal.device.serial;
  } else if (renderedModal.kind === "ip") {
    title = "出口 IP 记录详情";
    subtitle = `${renderedModal.log.serial} · ${renderedModal.log.ip || "—"}`;
  } else if (renderedModal.kind === "collected") {
    const parsed = parseCollectedPost(renderedModal.post, fieldLabelMap);
    title = parsed.displayTitle;
    subtitle = parsed.displaySubtitle;
  } else {
    title = `任务 #${renderedModal.run.id} 轨迹回看`;
    subtitle = `${renderedModal.run.serial} · ${fmtTime(renderedModal.run.started_at)}`;
  }

  const isForm =
    renderedModal.kind === "create-template" ||
    (renderedModal.kind === "template" && Boolean(renderedModal.editing));

  return (
    <BaseModal
      open={Boolean(modal)}
      phase={phase}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      subtitleClassName="mono"
      backdropId="detailModalBackdrop"
      titleId="detailModalTitle"
      subtitleId="detailModalSub"
      autoFocusInput={isForm}
      customLayout
    >

        {renderedModal.kind === "create-template" && (
          <TemplateFormEditor
            collectTemplates={collectTemplates}
            avatarProviders={avatarProviders}
            nicknameStyles={nicknameStyles}
            initialDraft={renderedModal.draft}
            submitLabel="保存为模板"
            savingLabel="保存中…"
            onSubmit={async (draft) => {
              const created = await onCreateSavedTask(draft);
              return Boolean(created);
            }}
            onCancel={onClose}
          />
        )}

        {renderedModal.kind === "template" && (
          <TemplateModalContent
            template={renderedModal.template}
            personas={personas}
            libraries={libraries}
            collectTemplates={collectTemplates}
            avatarProviders={avatarProviders}
            nicknameStyles={nicknameStyles}
            initialEditing={Boolean(renderedModal.editing)}
            onClose={onClose}
            onApplyTemplate={onApplyTemplate}
            onUpdateSavedTask={onUpdateSavedTask}
          />
        )}

        {renderedModal.kind === "device" && (
          <>
            <div className="bx-modal-body" id="detailModalBody">
              <KvGrid
                pairs={[
                  ["设备序列号", renderedModal.device.serial, true],
                  ["设备型号", renderedModal.device.model || "未上报", false],
                  ["连接类型", renderedModal.device.connection_type === "wireless" ? "无线 ADB" : "USB", false],
                  ["连接地址", renderedModal.device.address || "—", true],
                  ["配对地址", renderedModal.device.pair_address || "—", true],
                  ["配对状态", renderedModal.device.paired ? "已配对" : "未配对", false],
                  ["最近状态", renderedModal.device.last_status || "—", true],
                  ["最近活跃", fmtTime(renderedModal.device.last_seen_at), true],
                  ["错误详情", renderedModal.device.last_error || "无", false],
                ]}
              />
            </div>
            {(renderedModal.device.address || renderedModal.device.pair_address) && (
              <div className="bx-modal-footer is-single">
                <button
                  type="button"
                  className="bx-modal-footer-btn is-primary"
                  onClick={() => {
                    onFillWirelessFromDevice(renderedModal.device);
                    onClose();
                  }}
                >
                  填入无线连接页面
                </button>
              </div>
            )}
          </>
        )}

        {renderedModal.kind === "ip" && (
          <div className="bx-modal-body" id="detailModalBody">
            <KvGrid
              pairs={[
                ["设备序列号", renderedModal.log.serial, true],
                ["出口 IP", renderedModal.log.ip || "—", true],
                ["动作类型", IP_ACTION_LABELS[renderedModal.log.action] || renderedModal.log.action, false],
                ["记录时间", fmtTime(renderedModal.log.created_at), true],
                ["完整详情", renderedModal.log.detail || "无附加详情", false],
              ]}
            />
          </div>
        )}

        {renderedModal.kind === "collected" &&
          (() => {
            const post = renderedModal.post;
            const parsed = parseCollectedPost(post, fieldLabelMap);
            const appLabel = formatAppPackageName(parsed.appPackage);
            const rawPairs = buildCollectedDetailPairs(post, fieldLabelMap);
            const formattedPairs: Array<[string, string, boolean]> = rawPairs.map(([label, value, isMono]) => {
              if (label === "来源设备 / 应用" && parsed.appPackage) {
                const appText =
                  appLabel && appLabel !== parsed.appPackage
                    ? `${appLabel} (${parsed.appPackage})`
                    : parsed.appPackage;
                return [label, `${post.serial} · ${appText}`, isMono];
              }
              return [label, isMono ? value : formatCollectedFieldValue(value), isMono];
            });

            return (
              <>
                <div className="bx-modal-body" id="detailModalBody">
                  <KvGrid pairs={formattedPairs} />
                </div>
                <div className="bx-modal-footer">
                  <button
                    type="button"
                    className="bx-modal-footer-btn is-secondary"
                    onClick={() => {
                      const text = formatCollectedAsText(post, fieldLabelMap);
                      void navigator.clipboard?.writeText(text).catch(() => {});
                      setCopiedCollected(true);
                      setTimeout(() => setCopiedCollected(false), 1500);
                    }}
                  >
                    {copiedCollected ? "✓ 已复制格式化文本" : "复制格式化内容"}
                  </button>
                  <button type="button" className="bx-modal-footer-btn is-primary" onClick={onClose}>
                    关闭
                  </button>
                </div>
              </>
            );
          })()}

        {renderedModal.kind === "run" && (
          <div className="bx-modal-body" id="detailModalBody">
            <div className="modal-meta-strip">
              <span>{`任务目标：${renderedModal.run.task}`}</span>
              <span>{`模型：${renderedModal.run.model || "—"}`}</span>
              {(renderedModal.run.persona_name || renderedModal.run.comment_mode || renderedModal.run.promo_intent) && (
                <span>
                  {[
                    renderedModal.run.persona_name ? `人设：${renderedModal.run.persona_name}` : "",
                    renderedModal.run.comment_mode ? `策略：${fmtCommentMode(renderedModal.run.comment_mode)}` : "",
                    renderedModal.run.promo_intent ? `目标：${renderedModal.run.promo_intent}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              <span>
                {`轮数：${
                  renderedModal.run.loop_mode === "once"
                    ? "单次"
                    : renderedModal.run.loop_mode === "infinite"
                      ? `已完成 ${renderedModal.run.completed_rounds} 轮 (∞)`
                      : `${renderedModal.run.completed_rounds}/${renderedModal.run.target_rounds} 轮`
                }`}
              </span>
              <span>{`状态：${RUN_STATUS_LABELS[renderedModal.run.status] || renderedModal.run.status}`}</span>
              <span>{`累计步数：${renderedModal.run.total_steps}`}</span>
              {renderedModal.run.collect_template_name && (
                <span>{`采集限制：${renderedModal.run.collect_template_name}`}</span>
              )}
              {renderedModal.run.collect_fields && renderedModal.run.collect_fields.length > 0 && (
                <span>
                  {`字段限制：${renderedModal.run.collect_fields.map((f) => (f.label !== f.key ? `${f.label}(${f.key})` : f.key)).join("、")}`}
                </span>
              )}
              {renderedModal.collectedPosts && renderedModal.collectedPosts.length > 0 && (
                <span>
                  {`已采集内容：${renderedModal.collectedPosts.length} 条 `}
                  <a
                    href={`/api/collected/export?format=csv&run_id=${renderedModal.run.id}`}
                    download={`collected-posts-run-${renderedModal.run.id}.csv`}
                  >
                    [导出 CSV]
                  </a>{" "}
                  <a
                    href={`/api/collected/export?format=json&run_id=${renderedModal.run.id}`}
                    download={`collected-posts-run-${renderedModal.run.id}.json`}
                  >
                    [导出 JSON]
                  </a>
                </span>
              )}
              {renderedModal.perfSummary && renderedModal.perfSummary.step_count > 0 && (
                <span className="mono tabular">
                  {`平均耗时：取帧 ${renderedModal.perfSummary.avg_capture_ms}ms · 控件树 ${renderedModal.perfSummary.avg_ui_tree_ms}ms · 模型 ${renderedModal.perfSummary.avg_vlm_ms}ms · 动作 ${renderedModal.perfSummary.avg_action_ms}ms`}
                </span>
              )}
              {renderedModal.run.summary && <span>{`摘要：${renderedModal.run.summary}`}</span>}
              {renderedModal.eventsTruncated && (
                <span>{`提示：仅展示前 ${renderedModal.events.length} 条事件明细（总计 ${renderedModal.eventsTotal ?? renderedModal.events.length} 条）`}</span>
              )}
            </div>
            {(renderedModal.run.recording_available || renderedModal.run.trace_available) && (
              <RunReplayPlayer
                runId={renderedModal.run.id}
                recordingAvailable={renderedModal.run.recording_available}
                traceAvailable={renderedModal.run.trace_available}
              />
            )}
            {renderedModal.collectedPosts &&
              renderedModal.collectedPosts.length > 0 &&
              (() => {
                const { columns, rows } = buildDynamicCollectedTable(
                  renderedModal.collectedPosts,
                  renderedModal.run.collect_fields,
                  fieldLabelMap,
                );
                return (
                  <div className="table-scroll" style={{ marginBottom: 14 }}>
                    <table className="bx-table bx-table-compact" aria-label="本次采集内容列表">
                      <thead>
                        <tr>
                          {columns.map((col) => (
                            <th key={col.key} scope="col">
                              {col.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(({ post: p, cells, detailPairs }) => {
                          const isExpanded = expandedCollectedId === p.id;
                          return (
                            <Fragment key={p.id}>
                              <tr
                                className="is-clickable-row"
                                onClick={() => {
                                  if (window.getSelection()?.toString()) return;
                                  setExpandedCollectedId((prev) => (prev === p.id ? null : p.id));
                                }}
                              >
                                {columns.map((col) => {
                                  const val = cells[col.key] || "";
                                  if (!val) {
                                    return (
                                      <td key={col.key} style={{ whiteSpace: "nowrap" }}>
                                        —
                                      </td>
                                    );
                                  }
                                  return col.wide ? (
                                    <td key={col.key}>
                                      <div className="cell-ellipsis" title={val}>
                                        {val}
                                      </div>
                                    </td>
                                  ) : (
                                    <td key={col.key} style={{ whiteSpace: "nowrap" }}>
                                      {val}
                                    </td>
                                  );
                                })}
                              </tr>
                              {isExpanded && (
                                <tr>
                                  <td colSpan={columns.length} style={{ padding: 0 }}>
                                    <KvGrid pairs={detailPairs} />
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            <div className="table-scroll">
              <table className="bx-table bx-table-compact">
                <thead>
                  <tr>
                    <th scope="col">轮 / 步</th>
                    <th scope="col">类型</th>
                    <th scope="col">动作</th>
                    <th scope="col">耗时 / 坐标</th>
                    <th scope="col">执行结果与推理</th>
                  </tr>
                </thead>
                <tbody>
                  {!renderedModal.events.length ? (
                    <tr className="row-empty">
                      <td colSpan={5} className="table-empty-cell">
                        该任务无事件明细
                      </td>
                    </tr>
                  ) : (
                    renderedModal.events.map((ev) => {
                      let coordsObj: Record<string, number> | undefined;
                      if (ev.coords_json) {
                        try {
                          coordsObj = JSON.parse(ev.coords_json) as Record<string, number>;
                        } catch {
                          coordsObj = undefined;
                        }
                      }
                      let metricsObj: StepMetrics | undefined;
                      if (ev.metrics_json) {
                        try {
                          metricsObj = JSON.parse(ev.metrics_json) as StepMetrics;
                        } catch {
                          metricsObj = undefined;
                        }
                      }
                      return (
                        <TraceRow
                          key={ev.id}
                          ev={{
                            ...ev,
                            total_rounds: renderedModal.run.loop_mode === "once" ? 1 : renderedModal.run.target_rounds,
                            coords: coordsObj,
                            metrics: metricsObj,
                          }}
                        />
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
    </BaseModal>
  );
}
