import { useEffect, useState, type KeyboardEvent } from "react";
import { api, fmtLoopMode, fmtTime } from "../api/client";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator";
import type {
  AvatarProviderMeta,
  CollectFieldSpec,
  CollectedPostRecord,
  CollectionTemplateRecord,
  NicknameStyleMeta,
  PersonaRecord,
  SavedTaskRecord,
  TabId,
  TemplatesSubTab,
} from "../types";
import {
  formatAppPackageName,
  formatCollectedAsText,
  formatCollectedFieldValue,
  parseCollectedPost,
} from "../utils/collected";
import { BaseModal, useModalPresence } from "./BaseModal";
import { CollectFieldsEditor } from "./CollectFieldsEditor";
import { ProfileAssetsPanel } from "./ProfileAssetsPanel";

interface TemplatesPanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  subTab: TemplatesSubTab;
  onChangeSubTab: (tab: TemplatesSubTab) => void;
  savedTasks: SavedTaskRecord[];
  collectTemplates: CollectionTemplateRecord[];
  collectedPosts: CollectedPostRecord[];
  fieldLabelMap?: Record<string, string>;
  avatarProviders: AvatarProviderMeta[];
  nicknameStyles: NicknameStyleMeta[];
  personas: PersonaRecord[];
  apiKey: string;
  baseUrl: string;
  model: string;
  onRefresh: () => Promise<void>;
  onSwitchTab: (tab: TabId) => void;
  onCreateTaskTemplate: () => void;
  onApplyTemplate: (tpl: SavedTaskRecord) => void;
  onOpenTemplateDetail: (tpl: SavedTaskRecord) => void;
  onEditTemplate: (tpl: SavedTaskRecord) => void;
  onDeleteSavedTask: (id: number) => Promise<void>;
  onOpenCollectedDetail: (post: CollectedPostRecord) => void;
  onDeleteCollectedPost: (id: number) => Promise<void>;
  onClearCollectedPosts: () => Promise<void>;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

const SUB_TAB_ORDER: TemplatesSubTab[] = ["tasks", "collect", "collected", "profile"];

interface CollectTemplateFormState {
  mode: "closed" | "create" | "edit";
  id: number | null;
  name: string;
  description: string;
  fields: CollectFieldSpec[];
}

const CLOSED_COLLECT_FORM: CollectTemplateFormState = {
  mode: "closed",
  id: null,
  name: "",
  description: "",
  fields: [],
};

export function TemplatesPanel({
  visible,
  enterDir,
  subTab,
  onChangeSubTab,
  savedTasks,
  collectTemplates,
  collectedPosts,
  fieldLabelMap,
  avatarProviders,
  nicknameStyles,
  personas,
  apiKey,
  baseUrl,
  model,
  onRefresh,
  onSwitchTab,
  onCreateTaskTemplate,
  onApplyTemplate,
  onOpenTemplateDetail,
  onEditTemplate,
  onDeleteSavedTask,
  onOpenCollectedDetail,
  onDeleteCollectedPost,
  onClearCollectedPosts,
  onNotify,
}: TemplatesPanelProps) {
  const [subTabEnterDir, setSubTabEnterDir] = useState<"next" | "prev" | undefined>(undefined);
  const [taskQuery, setTaskQuery] = useState("");
  const [collectedQuery, setCollectedQuery] = useState("");
  const [copiedPostId, setCopiedPostId] = useState<number | null>(null);
  const [collectForm, setCollectForm] = useState<CollectTemplateFormState>(CLOSED_COLLECT_FORM);
  const { rendered: renderedCollectForm, phase: collectModalPhase } = useModalPresence(
    collectForm.mode === "closed" ? null : collectForm,
  );
  const [savingCollect, setSavingCollect] = useState(false);
  const [seedingCollect, setSeedingCollect] = useState(false);
  const [seedingTasks, setSeedingTasks] = useState(false);

  const { listRef, indicatorRef, itemRefs } = useSlidingIndicator<TemplatesSubTab>(subTab, visible, [
    savedTasks.length,
    collectTemplates.length,
    collectedPosts.length,
  ]);

  useEffect(() => {
    if (!visible) return;
    // keep form state intact across quick switches unless deleted
  }, [visible]);

  const switchSubTab = (next: TemplatesSubTab) => {
    if (next === subTab) return;
    const prevIdx = SUB_TAB_ORDER.indexOf(subTab);
    const nextIdx = SUB_TAB_ORDER.indexOf(next);
    setSubTabEnterDir(nextIdx >= prevIdx ? "next" : "prev");
    onChangeSubTab(next);
  };

  const handleSubTabsKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = SUB_TAB_ORDER.indexOf(subTab);
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % SUB_TAB_ORDER.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + SUB_TAB_ORDER.length) % SUB_TAB_ORDER.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SUB_TAB_ORDER.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const next = SUB_TAB_ORDER[nextIdx]!;
    switchSubTab(next);
    itemRefs.current[next]?.focus();
  };

  const q = taskQuery.trim().toLowerCase();
  const filteredTasks = savedTasks.filter((t) => {
    if (!q) return true;
    const hay = `${t.name} ${t.task}`.toLowerCase();
    return hay.includes(q);
  });

  const cq = collectedQuery.trim().toLowerCase();
  const filteredCollected = collectedPosts.filter((p) => {
    if (!cq) return true;
    const hay = `${p.title} ${p.author} ${p.content} ${p.keyword} ${p.app_package} ${p.raw_json}`.toLowerCase();
    return hay.includes(cq);
  });

  const openCreateCollectTemplate = () => {
    setCollectForm({
      mode: "create",
      id: null,
      name: "",
      description: "",
      fields: [],
    });
  };

  const openEditCollectTemplate = (tpl: CollectionTemplateRecord) => {
    setCollectForm({
      mode: "edit",
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      fields: tpl.fields.map((f) => ({ ...f })),
    });
  };

  const handleSaveCollectTemplate = async () => {
    const name = collectForm.name.trim();
    if (!name) {
      onNotify("请填写采集限制名称", "error");
      return;
    }
    if (collectForm.fields.length === 0) {
      onNotify("请至少添加一个采集字段（英文属性名 + 中文显示名）", "error");
      return;
    }
    setSavingCollect(true);
    try {
      const body = {
        name,
        description: collectForm.description.trim(),
        fields: collectForm.fields,
      };
      if (collectForm.mode === "edit" && collectForm.id !== null) {
        await api(`/api/collect-templates/${collectForm.id}`, {
          method: "PUT",
          body: JSON.stringify(body),
        });
        onNotify(`已更新采集限制「${name}」`, "success");
      } else {
        await api("/api/collect-templates", {
          method: "POST",
          body: JSON.stringify(body),
        });
        onNotify(`已创建采集限制「${name}」`, "success");
      }
      setCollectForm(CLOSED_COLLECT_FORM);
      await onRefresh();
    } catch (err) {
      onNotify(`保存采集限制失败: ${(err as Error).message}`, "error");
    } finally {
      setSavingCollect(false);
    }
  };

  const handleDeleteCollectTemplate = async (tpl: CollectionTemplateRecord) => {
    try {
      await api(`/api/collect-templates/${tpl.id}`, { method: "DELETE" });
      if (collectForm.id === tpl.id) setCollectForm(CLOSED_COLLECT_FORM);
      onNotify(`已删除采集限制「${tpl.name}」`, "info");
      await onRefresh();
    } catch (err) {
      onNotify(`删除失败: ${(err as Error).message}`, "error");
    }
  };

  const handleSeedCollectTemplates = async () => {
    setSeedingCollect(true);
    try {
      const res = await api<{ added: number }>("/api/collect-templates/seed-defaults", {
        method: "POST",
      });
      await onRefresh();
      onNotify(
        res.added > 0 ? `已补充 ${res.added} 个默认采集限制` : "默认采集限制已完整存在",
        res.added > 0 ? "success" : "info",
      );
    } catch (err) {
      onNotify(`补充默认限制失败: ${(err as Error).message}`, "error");
    } finally {
      setSeedingCollect(false);
    }
  };

  const handleSeedDefaultTasks = async () => {
    setSeedingTasks(true);
    try {
      const res = await api<{ added: number }>("/api/tasks/saved/seed-defaults", {
        method: "POST",
      });
      await onRefresh();
      onNotify(
        res.added > 0 ? `已补充 ${res.added} 个通用示例模板` : "通用示例模板已完整存在",
        res.added > 0 ? "success" : "info",
      );
    } catch (err) {
      onNotify(`补充示例模板失败: ${(err as Error).message}`, "error");
    } finally {
      setSeedingTasks(false);
    }
  };

  return (
    <section
      className="tab-panel"
      id="panelTemplates"
      role="tabpanel"
      aria-labelledby="tabTemplates"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      <div className="view-header">
        <div>
          <h1 className="view-title">任务模板与采集限制</h1>
          <p className="view-desc">
            管理常用任务模板，并配置采集限制字段，让 AI 每次都按固定格式整理表格。
          </p>
        </div>
        <div className="btn-group">
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => void onRefresh()}>
            刷新
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onSwitchTab("console")}>
            返回控制台
          </button>
        </div>
      </div>

      <div
        ref={(el) => {
          listRef.current = el;
        }}
        className="sub-tabs"
        role="tablist"
        aria-label="模板管理分类切换"
        onKeyDown={handleSubTabsKeyDown}
      >
        <span ref={indicatorRef} className="sub-tab-indicator" aria-hidden="true" />
        <button
          ref={(el) => {
            itemRefs.current.tasks = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="tplTabTasks"
          tabIndex={subTab === "tasks" ? 0 : -1}
          aria-selected={subTab === "tasks"}
          onClick={() => switchSubTab("tasks")}
        >
          <span>任务模板</span>
          <span className="sub-tab-count tabular" id="tplCountTasks">
            {savedTasks.length}
          </span>
        </button>
        <button
          ref={(el) => {
            itemRefs.current.collect = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="tplTabCollect"
          tabIndex={subTab === "collect" ? 0 : -1}
          aria-selected={subTab === "collect"}
          onClick={() => switchSubTab("collect")}
        >
          <span>采集限制</span>
          <span className="sub-tab-count tabular" id="tplCountCollect">
            {collectTemplates.length}
          </span>
        </button>
        <button
          ref={(el) => {
            itemRefs.current.collected = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="tplTabCollected"
          tabIndex={subTab === "collected" ? 0 : -1}
          aria-selected={subTab === "collected"}
          onClick={() => switchSubTab("collected")}
        >
          <span>采集数据</span>
          <span className="sub-tab-count tabular" id="tplCountCollected">
            {collectedPosts.length}
          </span>
        </button>
        <button
          ref={(el) => {
            itemRefs.current.profile = el;
          }}
          type="button"
          className="sub-tab"
          role="tab"
          id="tplTabProfile"
          tabIndex={subTab === "profile" ? 0 : -1}
          aria-selected={subTab === "profile"}
          onClick={() => switchSubTab("profile")}
        >
          <span>资料素材库</span>
        </button>
      </div>

      {/* Sub-view 1: Task Templates */}
      <div
        className="sub-view"
        id="tplViewTasks"
        hidden={subTab !== "tasks"}
        data-enter={subTab === "tasks" ? subTabEnterDir : undefined}
      >
        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-control field-control-search">
              <input
                className="search-input"
                type="search"
                placeholder="搜索任务模板名称或内容…"
                value={taskQuery}
                onChange={(e) => setTaskQuery(e.target.value)}
              />
            </span>
          </div>
          <div className="toolbar-right">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={seedingTasks}
              onClick={() => void handleSeedDefaultTasks()}
            >
              {seedingTasks ? "补充中…" : "补充示例模板"}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={onCreateTaskTemplate}>
              + 新建任务模板
            </button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="任务模板列表">
            <thead>
              <tr>
                <th scope="col">名称</th>
                <th scope="col">策略</th>
                <th scope="col">采集限制</th>
                <th scope="col">任务内容</th>
                <th scope="col" className="col-actions">
                  操作
                </th>
              </tr>
            </thead>
            <tbody id="savedTasksBody">
              {!filteredTasks.length ? (
                <tr className="row-empty">
                  <td colSpan={5} className="table-empty-cell">
                    {savedTasks.length ? "当前筛选条件下无匹配模板" : "暂无任务模板，点击右上角「+ 新建任务模板」创建"}
                  </td>
                </tr>
              ) : (
                filteredTasks.map((t) => {
                  const loopText = fmtLoopMode(t.loop_mode, t.target_rounds);
                  const ipHint = t.rotate_ip_every > 0 ? ` / 每 ${t.rotate_ip_every} 轮换 IP` : "";
                  const profileInjectActive = Boolean(
                    t.profile_update?.enabled &&
                      (t.profile_update.update_avatar || t.profile_update.update_nickname),
                  );
                  const profileHint = profileInjectActive ? " / 资料注入" : "";
                  const strategySummary = `${loopText}${ipHint}${profileHint}`;
                  const budgetParts: string[] = [];
                  if (t.max_steps) budgetParts.push(`上限 ${t.max_steps} 步`);
                  if (t.max_duration_sec !== null && t.max_duration_sec !== undefined) {
                    budgetParts.push(t.max_duration_sec === 0 ? "不限时" : `${t.max_duration_sec} 秒`);
                  }
                  const budgetHint = budgetParts.length ? ` / ${budgetParts.join("，")}` : "";
                  const strategyTooltip = `${loopText}，轮间延迟 ${t.round_delay_sec} 秒${ipHint}${budgetHint}`;

                  const boundCollectTpl = t.collect_template_id
                    ? collectTemplates.find((ct) => ct.id === t.collect_template_id)
                    : undefined;
                  const effectiveFields =
                    t.collect_fields && t.collect_fields.length > 0
                      ? t.collect_fields
                      : (boundCollectTpl?.fields ?? []);
                  const needsCollectHint = /(采集|\bcollect\b)/i.test(t.task) && effectiveFields.length === 0;
                  const collectSummary =
                    boundCollectTpl && !(t.collect_fields && t.collect_fields.length > 0)
                      ? `${boundCollectTpl.name} (${boundCollectTpl.fields.length} 项)`
                      : effectiveFields.length > 0
                        ? effectiveFields.map((f) => f.label || f.key).join(" · ")
                        : needsCollectHint
                          ? "未绑定采集限制"
                          : "不限制";
                  const collectTooltip = effectiveFields.length
                    ? effectiveFields.map((f) => `${f.label} (${f.key})`).join("、")
                    : needsCollectHint
                      ? "任务文本包含采集指令，建议编辑并绑定采集限制以统一格式"
                      : "不限制（由模型自由定义）";

                  return (
                    <tr
                      key={t.id}
                      className="is-clickable-row"
                      onClick={() => {
                        if (window.getSelection()?.toString()) return;
                        onOpenTemplateDetail(t);
                      }}
                    >
                      <td>
                        <button
                          type="button"
                          className="table-link-btn cell-ellipsis cell-ellipsis-name"
                          title={t.name}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenTemplateDetail(t);
                          }}
                        >
                          {t.name}
                        </button>
                      </td>
                      <td>
                        <div className="cell-ellipsis cell-ellipsis-strategy tabular" title={strategyTooltip}>
                          {strategySummary}
                        </div>
                      </td>
                      <td>
                        <div className="cell-ellipsis" title={collectTooltip}>
                          {needsCollectHint ? (
                            <span className="ev-tag interrupted">{collectSummary}</span>
                          ) : (
                            collectSummary
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="cell-ellipsis cell-ellipsis-task" title={t.task}>
                          {t.task}
                        </div>
                      </td>
                      <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                        <div className="btn-group-nowrap">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => onEditTemplate(t)}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost-muted"
                            onClick={() => void onDeleteSavedTask(t.id)}
                          >
                            删除
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => onApplyTemplate(t)}
                          >
                            加载
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sub-view 2: Collection Field Templates */}
      <div
        className="sub-view"
        id="tplViewCollect"
        hidden={subTab !== "collect"}
        data-enter={subTab === "collect" ? subTabEnterDir : undefined}
      >
        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-hint">
              绑定采集限制后，AI 采集数据时会严格按照这里定义的字段整理并导出，无需在任务描述里逐一罗列字段。
            </span>
          </div>
          <div className="toolbar-right">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={seedingCollect}
              onClick={() => void handleSeedCollectTemplates()}
            >
              {seedingCollect ? "补充中…" : "补充默认限制"}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={openCreateCollectTemplate}>
              + 新建采集限制
            </button>
          </div>
        </div>

        {renderedCollectForm && (
          <BaseModal
            open={collectForm.mode !== "closed"}
            phase={collectModalPhase}
            onClose={() => setCollectForm(CLOSED_COLLECT_FORM)}
            title={renderedCollectForm.mode === "edit" ? "编辑采集限制" : "新建采集限制"}
            subtitle="定义采集字段的英文 key 与中文显示名，绑定后 AI 将按固定格式整理数据"
            className="modal-md"
            titleId="collectTplModalTitle"
            autoFocusInput
            footer={
              <>
                <button
                  type="button"
                  className="bx-modal-footer-btn is-secondary"
                  disabled={savingCollect}
                  onClick={() => setCollectForm(CLOSED_COLLECT_FORM)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="bx-modal-footer-btn is-primary"
                  disabled={savingCollect}
                  onClick={() => void handleSaveCollectTemplate()}
                >
                  {savingCollect ? "保存中…" : "保存采集限制"}
                </button>
              </>
            }
          >
            <div className="modal-form">
              <div className="field-grid-2">
                <label className="field">
                  <span className="field-label">采集限制名称</span>
                  <span className="field-control">
                    <input
                      type="text"
                      className="input"
                      value={renderedCollectForm.name}
                      placeholder="例如：小红书笔记采集 / 闲鱼商品比价"
                      onChange={(e) => setCollectForm((prev) => ({ ...prev, name: e.target.value }))}
                    />
                  </span>
                </label>
                <label className="field">
                  <span className="field-label">适用说明（可选）</span>
                  <span className="field-control">
                    <input
                      type="text"
                      className="input"
                      value={renderedCollectForm.description}
                      placeholder="说明适用 App 或采集目标"
                      onChange={(e) => setCollectForm((prev) => ({ ...prev, description: e.target.value }))}
                    />
                  </span>
                </label>
              </div>
              <div className="field">
                <span className="field-label">字段定义（左侧填内部英文 key，右侧填中文显示名）</span>
                <CollectFieldsEditor
                  fields={renderedCollectForm.fields}
                  onChange={(fields) => setCollectForm((prev) => ({ ...prev, fields }))}
                />
              </div>
            </div>
          </BaseModal>
        )}

        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="采集限制列表">
            <thead>
              <tr>
                <th scope="col">限制名称</th>
                <th scope="col">限制字段（中文显示名 · 英文 key）</th>
                <th scope="col">说明</th>
                <th scope="col" className="col-actions">
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {!collectTemplates.length ? (
                <tr className="row-empty">
                  <td colSpan={4} className="table-empty-cell">
                    暂无采集限制，点击「+ 新建采集限制」或「补充默认限制」创建
                  </td>
                </tr>
              ) : (
                collectTemplates.map((tpl) => (
                  <tr key={tpl.id}>
                    <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>
                      {tpl.name}
                      {tpl.is_builtin ? (
                        <span className="ev-tag" style={{ marginLeft: 6 }}>
                          默认
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <div className="collect-fields-chips">
                        {tpl.fields.map((f) => (
                          <span key={f.key} className="collect-field-chip">
                            <span>{f.label}</span>
                            {f.label !== f.key && <span className="collect-field-chip-key mono">{f.key}</span>}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="cell-ellipsis" title={tpl.description}>
                        {tpl.description || "—"}
                      </div>
                    </td>
                    <td className="col-actions">
                      <div className="btn-group-nowrap">
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => openEditCollectTemplate(tpl)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost-muted"
                          onClick={() => void handleDeleteCollectTemplate(tpl)}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sub-view 3: Collected Data */}
      <div
        className="sub-view"
        id="tplViewCollected"
        hidden={subTab !== "collected"}
        data-enter={subTab === "collected" ? subTabEnterDir : undefined}
      >
        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-control field-control-search">
              <input
                id="collectedSearchInput"
                className="search-input"
                type="search"
                placeholder="搜索标题、正文、字段名、内容或应用…"
                value={collectedQuery}
                onChange={(e) => setCollectedQuery(e.target.value)}
              />
            </span>
          </div>
          <div className="toolbar-right">
            <a
              className="btn btn-sm btn-secondary"
              href="/api/collected/export?format=csv"
              download="collected-data.csv"
            >
              导出 CSV
            </a>
            <a
              className="btn btn-sm btn-ghost"
              href="/api/collected/export?format=json"
              download="collected-data.json"
            >
              导出 JSON
            </a>
            <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void onClearCollectedPosts()}>
              清空数据
            </button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="bx-table bx-table-compact" aria-label="已采集的数据列表">
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">来源 / 分类</th>
                <th scope="col">核心内容摘要</th>
                <th scope="col">补充字段</th>
                <th scope="col">采集时间</th>
                <th scope="col" className="col-actions">
                  操作
                </th>
              </tr>
            </thead>
            <tbody id="collectedPostsBody">
              {!filteredCollected.length ? (
                <tr className="row-empty">
                  <td colSpan={6} className="table-empty-cell">
                    {collectedPosts.length
                      ? "当前筛选条件下无匹配数据"
                      : "暂无采集数据（在任意任务中要求采集内容，结果会自动写入此处）"}
                  </td>
                </tr>
              ) : (
                filteredCollected.map((p) => {
                  const parsed = parseCollectedPost(p, fieldLabelMap);
                  const appLabel = formatAppPackageName(parsed.appPackage);
                  const sourceText =
                    [parsed.keyword, parsed.noteType, appLabel].filter(Boolean).join(" · ") || p.serial || "—";
                  return (
                    <tr
                      key={p.id}
                      className="is-clickable-row"
                      onClick={() => {
                        if (window.getSelection()?.toString()) return;
                        onOpenCollectedDetail(p);
                      }}
                    >
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {`#${p.id}${p.run_id ? ` · R${p.run_id}` : ""}`}
                      </td>
                      <td>
                        <div className="cell-ellipsis" title={sourceText}>
                          {sourceText}
                        </div>
                      </td>
                      <td>
                        <div
                          className="cell-ellipsis cell-ellipsis-task"
                          title={formatCollectedFieldValue(parsed.mainSummary)}
                        >
                          {parsed.mainSummary}
                        </div>
                      </td>
                      <td>
                        <div className="cell-ellipsis" title={parsed.extraSummary || ""}>
                          {parsed.extraSummary || "—"}
                        </div>
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {fmtTime(p.created_at)}
                      </td>
                      <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                        <div className="btn-group-nowrap">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => onOpenCollectedDetail(p)}
                          >
                            详情
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => {
                              const text = formatCollectedAsText(p, fieldLabelMap);
                              void navigator.clipboard?.writeText(text).catch(() => {});
                              setCopiedPostId(p.id);
                              setTimeout(() => setCopiedPostId((cur) => (cur === p.id ? null : cur)), 1400);
                            }}
                          >
                            {copiedPostId === p.id ? "已复制" : "复制"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost-muted"
                            onClick={() => void onDeleteCollectedPost(p.id)}
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sub-view 4: Profile Assets Pool (Avatars & Douyin/XHS Nicknames) */}
      <div
        className="sub-view"
        id="tplViewProfile"
        hidden={subTab !== "profile"}
        data-enter={subTab === "profile" ? subTabEnterDir : undefined}
      >
        <ProfileAssetsPanel
          visible={visible && subTab === "profile"}
          avatarProviders={avatarProviders}
          nicknameStyles={nicknameStyles}
          personas={personas}
          apiKey={apiKey}
          baseUrl={baseUrl}
          model={model}
          onNotify={onNotify}
        />
      </div>
    </section>
  );
}
