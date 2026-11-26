import { useEffect, useRef, useState } from "react";
import { fmtLoopMode, fmtTime, IP_ACTION_LABELS, RUN_STATUS_LABELS } from "../api/client";
import type {
  CollectedPostRecord,
  DeviceHistoryRecord,
  IpLogRecord,
  LoopMode,
  RunPerfSummary,
  SavedTaskRecord,
  StepMetrics,
  TaskEventRecord,
  TaskRunRecord,
} from "../types";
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
  onClose: () => void;
  onApplyTemplate: (tpl: SavedTaskRecord) => void;
  onCreateSavedTask: (input: SavedTaskDraft) => Promise<SavedTaskRecord | null>;
  onUpdateSavedTask: (id: number, input: SavedTaskDraft) => Promise<SavedTaskRecord | null>;
  onFillWirelessFromDevice: (d: DeviceHistoryRecord) => void;
}

const MODAL_CLOSE_MS = 150;

function KvGrid({ pairs }: { pairs: Array<[string, string, boolean]> }) {
  return (
    <>
      {pairs.map(([label, value, isMono]) => (
        <div key={label} className="kv-grid">
          <div className="kv-label">{label}</div>
          <div className={isMono ? "kv-val mono" : "kv-val"}>{value || "—"}</div>
        </div>
      ))}
    </>
  );
}

function TemplateFormEditor({
  initialDraft,
  submitLabel,
  savingLabel,
  onSubmit,
  onCancel,
}: {
  initialDraft: SavedTaskDraft;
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
  const [rotateIpEvery, setRotateIpEvery] = useState(String(initialDraft.rotate_ip_every ?? 0));
  const [maxSteps, setMaxSteps] = useState(
    initialDraft.max_steps !== null && initialDraft.max_steps !== undefined ? String(initialDraft.max_steps) : "",
  );
  const [maxDurationSec, setMaxDurationSec] = useState(
    initialDraft.max_duration_sec !== null && initialDraft.max_duration_sec !== undefined
      ? String(initialDraft.max_duration_sec)
      : "",
  );
  const [errorMsg, setErrorMsg] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(initialDraft.name);
    setTask(initialDraft.task);
    setLoopMode(initialDraft.loop_mode || "once");
    setTargetRounds(String(initialDraft.target_rounds || 10));
    setRoundDelaySec(String(initialDraft.round_delay_sec ?? 2));
    setRotateIpEvery(String(initialDraft.rotate_ip_every ?? 0));
    setMaxSteps(
      initialDraft.max_steps !== null && initialDraft.max_steps !== undefined ? String(initialDraft.max_steps) : "",
    );
    setMaxDurationSec(
      initialDraft.max_duration_sec !== null && initialDraft.max_duration_sec !== undefined
        ? String(initialDraft.max_duration_sec)
        : "",
    );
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
    const parsedRotate = Math.min(10000, Math.max(0, Math.round(Number(rotateIpEvery) || 0)));
    const parsedMaxSteps =
      maxSteps.trim() === "" ? null : Math.min(1000, Math.max(1, Math.round(Number(maxSteps) || 150)));
    const parsedMaxDuration =
      maxDurationSec.trim() === "" ? null : Math.min(86400, Math.max(0, Math.round(Number(maxDurationSec) || 0)));
    await onSubmit({
      name: name.trim() || trimmedTask.replace(/\s+/g, " ").slice(0, 24),
      task: trimmedTask,
      loop_mode: loopMode,
      target_rounds: loopMode === "count" ? parsedRounds : loopMode === "infinite" ? 0 : 1,
      round_delay_sec: parsedDelay,
      rotate_ip_every: parsedRotate,
      max_steps: parsedMaxSteps,
      max_duration_sec: parsedMaxDuration,
      use_scrcpy: initialDraft.use_scrcpy ?? null,
      use_ui_tree: initialDraft.use_ui_tree ?? null,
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

          <div className="field-grid-2">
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
            <label className="field">
              <span className="field-label">自动换 IP（每 N 轮，0 关闭）</span>
              <span className="field-control">
                <input
                  type="number"
                  className="input tabular"
                  min={0}
                  max={10000}
                  value={rotateIpEvery}
                  onChange={(e) => setRotateIpEvery(e.target.value)}
                />
              </span>
            </label>
          </div>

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
  initialEditing,
  onClose,
  onApplyTemplate,
  onUpdateSavedTask,
}: {
  template: SavedTaskRecord;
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
    return (
      <>
        <div className="bx-modal-body">
          <KvGrid
            pairs={[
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
              ["创建时间", fmtTime(template.created_at), true],
              ["更新时间", fmtTime(template.updated_at), true],
              ["任务内容", template.task, false],
            ]}
          />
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
  onClose,
  onApplyTemplate,
  onCreateSavedTask,
  onUpdateSavedTask,
  onFillWirelessFromDevice,
}: DetailModalProps) {
  const [renderedModal, setRenderedModal] = useState<ModalState>(modal);
  const [phase, setPhase] = useState<"closed" | "open" | "closing">(modal ? "open" : "closed");
  const modalRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerDownOnBackdropRef = useRef(false);

  const focusInitialTarget = (targetModal: ModalState) => {
    const isForm =
      targetModal?.kind === "create-template" || (targetModal?.kind === "template" && Boolean(targetModal.editing));
    if (isForm) {
      const firstInput = modalRef.current?.querySelector<HTMLElement>(
        "input:not([disabled]), textarea:not([disabled]), select:not([disabled])",
      );
      if (firstInput) {
        firstInput.focus();
        return;
      }
    }
    closeBtnRef.current?.focus();
  };

  useEffect(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (modal) {
      const wasClosed = !renderedModal;
      if (wasClosed && typeof document !== "undefined") {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      setRenderedModal(modal);
      if (!wasClosed && phase === "open") {
        return;
      }
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) {
        setPhase("open");
        requestAnimationFrame(() => focusInitialTarget(modal));
        return;
      }
      setPhase("closed");
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setPhase("open");
          focusInitialTarget(modal);
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }

    if (!renderedModal) {
      setPhase("closed");
      return;
    }

    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setRenderedModal(null);
      setPhase("closed");
      openerRef.current?.focus();
      openerRef.current = null;
      return;
    }

    setPhase("closing");
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setRenderedModal(null);
      setPhase("closed");
      openerRef.current?.focus();
      openerRef.current = null;
    }, MODAL_CLOSE_MS);

    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [modal, renderedModal]);

  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "Tab" && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !modalRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !modalRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [modal, onClose]);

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
    title = renderedModal.post.title ? `《${renderedModal.post.title}》` : `采集内容 #${renderedModal.post.id}`;
    subtitle = `${renderedModal.post.author || "未知来源"} · ${fmtTime(renderedModal.post.created_at)}`;
  } else {
    title = `任务 #${renderedModal.run.id} 轨迹回看`;
    subtitle = `${renderedModal.run.serial} · ${fmtTime(renderedModal.run.started_at)}`;
  }

  const stateClass = phase === "open" ? " is-open" : phase === "closing" ? " is-closing" : "";

  return (
    <div
      className={`bx-modal-backdrop${stateClass}`}
      id="detailModalBackdrop"
      onPointerDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = pointerDownOnBackdropRef.current;
        pointerDownOnBackdropRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget && phase === "open") onClose();
      }}
    >
      <div
        ref={modalRef}
        className={`bx-modal${stateClass}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="detailModalTitle"
      >
        <div className="bx-modal-head">
          <div className="bx-modal-head-text">
            <h2 className="bx-modal-title" id="detailModalTitle">
              {title}
            </h2>
            <div className="bx-modal-sub mono" id="detailModalSub">
              {subtitle}
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="bx-modal-close"
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {renderedModal.kind === "create-template" && (
          <TemplateFormEditor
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

        {renderedModal.kind === "collected" && (
          <div className="bx-modal-body" id="detailModalBody">
            {(() => {
              const p = renderedModal.post;
              let tags = "—";
              let comments = "—";
              try {
                const arr = JSON.parse(p.tags_json || "[]") as unknown[];
                if (Array.isArray(arr) && arr.length) tags = arr.map(String).join("  ");
              } catch {
                tags = p.tags_json || "—";
              }
              try {
                const arr = JSON.parse(p.comments_json || "[]") as unknown[];
                if (Array.isArray(arr) && arr.length) comments = arr.map((c, i) => `${i + 1}. ${String(c)}`).join("\n");
              } catch {
                comments = p.comments_json || "—";
              }
              const interact = [
                p.likes ? `点赞 ${p.likes}` : "",
                p.collects ? `收藏 ${p.collects}` : "",
                p.comments_count ? `评论 ${p.comments_count}` : "",
              ]
                .filter(Boolean)
                .join(" · ");
              const extraPairs: Array<[string, string, boolean]> = [];
              try {
                const raw = JSON.parse(p.raw_json || "{}") as Record<string, unknown>;
                const stdKeys = new Set([
                  "title",
                  "author",
                  "content",
                  "tags",
                  "likes",
                  "collects",
                  "comments_count",
                  "publish_info",
                  "keyword",
                  "note_type",
                  "comments",
                  "app_package",
                ]);
                for (const [k, v] of Object.entries(raw)) {
                  if (stdKeys.has(k)) continue;
                  const valStr = Array.isArray(v) ? v.map(String).join("  ") : String(v ?? "");
                  if (valStr.trim()) extraPairs.push([k, valStr, false]);
                }
              } catch {
                // ignore malformed raw_json
              }
              return (
                <KvGrid
                  pairs={[
                    ["标题 / 名称", p.title || "—", false],
                    ["作者 / 发布者", p.author || "—", false],
                    ["关键词 / 类型", `${p.keyword || "—"}${p.note_type ? ` · ${p.note_type}` : ""}`, false],
                    ["互动数据", interact || "—", false],
                    ["补充信息", p.publish_info || "—", false],
                    ["标签", tags, false],
                    ["正文 / 详情", p.content || "—", false],
                    ["精选评论", comments, false],
                    ...extraPairs,
                    ["来源设备 / 应用", `${p.serial}${p.app_package ? ` · ${p.app_package}` : ""}`, true],
                    ["采集时间", fmtTime(p.created_at), true],
                  ]}
                />
              );
            })()}
          </div>
        )}

        {renderedModal.kind === "run" && (
          <div className="bx-modal-body" id="detailModalBody">
            <div className="modal-meta-strip">
              <span>{`任务目标：${renderedModal.run.task}`}</span>
              <span>{`模型：${renderedModal.run.model || "—"}`}</span>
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
            {renderedModal.collectedPosts && renderedModal.collectedPosts.length > 0 && (
              <div className="table-scroll" style={{ marginBottom: 14 }}>
                <table className="bx-table bx-table-compact" aria-label="本次采集帖子列表">
                  <thead>
                    <tr>
                      <th scope="col">关键词</th>
                      <th scope="col">标题</th>
                      <th scope="col">作者</th>
                      <th scope="col">正文内容</th>
                    </tr>
                  </thead>
                  <tbody>
                    {renderedModal.collectedPosts.map((p) => (
                      <tr key={p.id}>
                        <td style={{ whiteSpace: "nowrap" }}>{p.keyword || p.note_type || "—"}</td>
                        <td>{p.title || "—"}</td>
                        <td style={{ whiteSpace: "nowrap" }}>{p.author || "—"}</td>
                        <td>{p.content || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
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
      </div>
    </div>
  );
}
