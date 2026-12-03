import { useCallback, useEffect, useRef, useState } from "react";
import { api, fmtCommentMode } from "../api/client";
import { BaseModal, useModalPresence } from "./BaseModal";
import type {
  CommentItemRecord,
  CommentLibraryRecord,
  CommentMode,
  PersonaRecord,
  TabId,
} from "../types";

interface PersonasPanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  embedded?: boolean;
  personas: PersonaRecord[];
  libraries: CommentLibraryRecord[];
  activePersonaId: string;
  activeLibraryId: string;
  onRefresh: () => Promise<void>;
  onApplyPersona: (persona: PersonaRecord) => void;
  onApplyLibrary: (library: CommentLibraryRecord) => void;
  onSwitchTab: (tab: TabId) => void;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

interface PersonaFormState {
  mode: "closed" | "create" | "edit";
  id: number | null;
  name: string;
  role_tag: string;
  description: string;
  tone_style: string;
  comment_rules: string;
  default_intent: string;
  default_comment_mode: CommentMode;
  default_library_id: string;
}

const CLOSED_PERSONA_FORM: PersonaFormState = {
  mode: "closed",
  id: null,
  name: "",
  role_tag: "",
  description: "",
  tone_style: "",
  comment_rules: "",
  default_intent: "",
  default_comment_mode: "hybrid",
  default_library_id: "",
};

interface LibraryFormState {
  mode: "closed" | "create" | "edit";
  id: number | null;
  name: string;
  description: string;
  persona_id: string;
}

const CLOSED_LIBRARY_FORM: LibraryFormState = {
  mode: "closed",
  id: null,
  name: "",
  description: "",
  persona_id: "",
};

export function PersonasPanel({
  visible,
  enterDir,
  embedded = false,
  personas,
  libraries,
  activePersonaId,
  activeLibraryId,
  onRefresh,
  onApplyPersona,
  onApplyLibrary,
  onSwitchTab,
  onNotify,
}: PersonasPanelProps) {
  // Master selection: either a persona ID or "shared" for standalone library management
  const [selectedMaster, setSelectedMaster] = useState<number | "shared" | null>(null);
  const [personaForm, setPersonaForm] = useState<PersonaFormState>(CLOSED_PERSONA_FORM);
  const { rendered: renderedPersonaForm, phase: personaModalPhase } = useModalPresence(
    personaForm.mode === "closed" ? null : personaForm,
  );
  const [savingPersona, setSavingPersona] = useState(false);
  const [seedingDefaults, setSeedingDefaults] = useState(false);

  const [selectedLibId, setSelectedLibId] = useState<number | null>(null);
  const [showOptionalLib, setShowOptionalLib] = useState(false);
  const [libForm, setLibForm] = useState<LibraryFormState>(CLOSED_LIBRARY_FORM);
  const { rendered: renderedLibForm, phase: libModalPhase } = useModalPresence(
    libForm.mode === "closed" ? null : libForm,
  );
  const [savingLib, setSavingLib] = useState(false);

  const [items, setItems] = useState<CommentItemRecord[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [itemSearch, setItemSearch] = useState("");

  const [newContent, setNewContent] = useState("");
  const [newSceneTag, setNewSceneTag] = useState("");
  const [newWeight, setNewWeight] = useState("2");
  const [addingItem, setAddingItem] = useState(false);

  const [bulkOpen, setBulkOpen] = useState(false);
  const { rendered: renderedBulkOpen, phase: bulkModalPhase } = useModalPresence(bulkOpen ? true : null);
  const [bulkText, setBulkText] = useState("");
  const [bulkDefaultScene, setBulkDefaultScene] = useState("");
  const [importingBulk, setImportingBulk] = useState(false);

  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [editItemContent, setEditItemContent] = useState("");
  const [editItemScene, setEditItemScene] = useState("");
  const [editItemWeight, setEditItemWeight] = useState("1");

  const resolveBoundLibrary = useCallback(
    (persona: PersonaRecord | null): CommentLibraryRecord | null => {
      if (!persona) return null;
      if (persona.default_library_id) {
        const direct = libraries.find((l) => l.id === persona.default_library_id);
        if (direct) return direct;
      }
      return libraries.find((l) => l.persona_id === persona.id) ?? null;
    },
    [libraries],
  );

  useEffect(() => {
    setSelectedMaster((prev) => {
      if (prev === "shared") return "shared";
      if (typeof prev === "number" && personas.some((p) => p.id === prev)) return prev;
      const activeNum = Number(activePersonaId);
      if (activeNum && personas.some((p) => p.id === activeNum)) return activeNum;
      if (personas.length > 0) return personas[0]!.id;
      return "shared";
    });
  }, [personas, activePersonaId]);

  const currentPersona =
    typeof selectedMaster === "number" ? (personas.find((p) => p.id === selectedMaster) ?? null) : null;

  const prevMasterRef = useRef<number | "shared" | null>(null);
  useEffect(() => {
    const masterChanged = prevMasterRef.current !== selectedMaster;
    prevMasterRef.current = selectedMaster;
    if (masterChanged) {
      setShowOptionalLib(false);
    }
    if (selectedMaster === "shared") {
      setSelectedLibId((prev) => {
        if (prev && libraries.some((l) => l.id === prev)) return prev;
        const activeNum = Number(activeLibraryId);
        if (activeNum && libraries.some((l) => l.id === activeNum)) return activeNum;
        return libraries[0]?.id ?? null;
      });
      return;
    }
    if (currentPersona) {
      const bound = resolveBoundLibrary(currentPersona);
      setSelectedLibId((prev) => {
        if (bound) return bound.id;
        if (!masterChanged && prev && libraries.some((l) => l.id === prev)) return prev;
        return null;
      });
    } else {
      setSelectedLibId(null);
    }
  }, [selectedMaster, currentPersona, libraries, activeLibraryId, resolveBoundLibrary]);

  const loadItems = useCallback(
    async (libId: number | null) => {
      if (!libId) {
        setItems([]);
        return;
      }
      setLoadingItems(true);
      try {
        const res = await api<{ items?: CommentItemRecord[] }>(`/api/comment-libraries/${libId}/items`);
        setItems(res.items || []);
      } catch (err) {
        onNotify(`加载内容库条目失败: ${(err as Error).message}`, "error");
      } finally {
        setLoadingItems(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    void loadItems(selectedLibId);
  }, [selectedLibId, loadItems]);

  const selectedLib = libraries.find((l) => l.id === selectedLibId) ?? null;

  const openCreatePersona = () => {
    setPersonaForm({
      ...CLOSED_PERSONA_FORM,
      mode: "create",
    });
  };

  const openEditPersona = (p: PersonaRecord) => {
    setPersonaForm({
      mode: "edit",
      id: p.id,
      name: p.name,
      role_tag: p.role_tag,
      description: p.description,
      tone_style: p.tone_style,
      comment_rules: p.comment_rules,
      default_intent: p.default_intent,
      default_comment_mode: p.default_comment_mode,
      default_library_id: p.default_library_id ? String(p.default_library_id) : "",
    });
  };

  const handleSavePersona = async () => {
    const name = personaForm.name.trim();
    if (!name) {
      onNotify("请填写人物风格名称", "error");
      return;
    }
    setSavingPersona(true);
    try {
      const body = {
        name,
        role_tag: personaForm.role_tag.trim(),
        description: personaForm.description.trim(),
        tone_style: personaForm.tone_style.trim(),
        comment_rules: personaForm.comment_rules.trim(),
        default_intent: personaForm.default_intent.trim(),
        default_comment_mode: personaForm.default_comment_mode,
        default_library_id: personaForm.default_library_id ? Number(personaForm.default_library_id) : null,
      };
      if (personaForm.mode === "edit" && personaForm.id !== null) {
        await api(`/api/personas/${personaForm.id}`, {
          method: "PUT",
          body: JSON.stringify(body),
        });
        setSelectedMaster(personaForm.id);
        onNotify(`已更新人物风格「${name}」`, "success");
      } else {
        const res = await api<{ persona: PersonaRecord }>("/api/personas", {
          method: "POST",
          body: JSON.stringify(body),
        });
        setSelectedMaster(res.persona.id);
        onNotify(`已创建人物风格「${name}」`, "success");
      }
      setPersonaForm(CLOSED_PERSONA_FORM);
      await onRefresh();
    } catch (err) {
      onNotify(`保存人物风格失败: ${(err as Error).message}`, "error");
    } finally {
      setSavingPersona(false);
    }
  };

  const handleDeletePersona = async (p: PersonaRecord) => {
    try {
      await api(`/api/personas/${p.id}`, { method: "DELETE" });
      if (personaForm.id === p.id) {
        setPersonaForm(CLOSED_PERSONA_FORM);
      }
      onNotify(`已删除人物风格「${p.name}」`, "info");
      await onRefresh();
    } catch (err) {
      onNotify(`删除失败: ${(err as Error).message}`, "error");
    }
  };

  const handleBindLibraryToPersona = async (persona: PersonaRecord, libIdStr: string) => {
    const nextLibId = libIdStr ? Number(libIdStr) : null;
    try {
      await api(`/api/personas/${persona.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: persona.name,
          role_tag: persona.role_tag,
          description: persona.description,
          tone_style: persona.tone_style,
          comment_rules: persona.comment_rules,
          default_intent: persona.default_intent,
          default_comment_mode: persona.default_comment_mode,
          default_library_id: nextLibId,
        }),
      });
      setSelectedLibId(nextLibId);
      await onRefresh();
      const libName = nextLibId ? libraries.find((l) => l.id === nextLibId)?.name : "";
      onNotify(
        nextLibId
          ? `已为「${persona.name}」绑定${libName ? `「${libName}」` : "该内容库"}`
          : `已取消「${persona.name}」的内容库绑定`,
        "success",
      );
    } catch (err) {
      onNotify(`绑定内容库失败: ${(err as Error).message}`, "error");
    }
  };

  const handleChangePersonaMode = async (persona: PersonaRecord, nextMode: CommentMode) => {
    try {
      await api(`/api/personas/${persona.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: persona.name,
          role_tag: persona.role_tag,
          description: persona.description,
          tone_style: persona.tone_style,
          comment_rules: persona.comment_rules,
          default_intent: persona.default_intent,
          default_comment_mode: nextMode,
          default_library_id: persona.default_library_id,
        }),
      });
      if (nextMode !== "ai_only") {
        setShowOptionalLib(true);
      }
      await onRefresh();
      onNotify(`已切换「${persona.name}」策略为：${fmtCommentMode(nextMode)}`, "success");
    } catch (err) {
      onNotify(`切换策略失败: ${(err as Error).message}`, "error");
    }
  };

  const handleSeedDefaults = async () => {
    setSeedingDefaults(true);
    try {
      const res = await api<{ added_personas: number; added_libraries: number }>("/api/personas/seed-defaults", {
        method: "POST",
      });
      await onRefresh();
      if (res.added_personas === 0 && res.added_libraries === 0) {
        onNotify("预设人设与配套内容库已完整存在", "info");
      } else {
        onNotify(`已补充 ${res.added_personas} 个预设人设与 ${res.added_libraries} 个配套内容库`, "success");
      }
    } catch (err) {
      onNotify(`补充预设失败: ${(err as Error).message}`, "error");
    } finally {
      setSeedingDefaults(false);
    }
  };

  const handleSaveLibrary = async () => {
    const name = libForm.name.trim();
    if (!name) {
      onNotify("请填写内容库名称", "error");
      return;
    }
    setSavingLib(true);
    try {
      const personaIdNum = libForm.persona_id ? Number(libForm.persona_id) : null;
      const body = {
        name,
        description: libForm.description.trim(),
        persona_id: personaIdNum,
      };
      if (libForm.mode === "edit" && libForm.id !== null) {
        await api(`/api/comment-libraries/${libForm.id}`, {
          method: "PUT",
          body: JSON.stringify(body),
        });
        onNotify(`已更新内容库「${name}」`, "success");
      } else {
        const res = await api<{ library: CommentLibraryRecord }>("/api/comment-libraries", {
          method: "POST",
          body: JSON.stringify(body),
        });
        if (currentPersona && personaIdNum === currentPersona.id) {
          await api(`/api/personas/${currentPersona.id}`, {
            method: "PUT",
            body: JSON.stringify({
              name: currentPersona.name,
              role_tag: currentPersona.role_tag,
              description: currentPersona.description,
              tone_style: currentPersona.tone_style,
              comment_rules: currentPersona.comment_rules,
              default_intent: currentPersona.default_intent,
              default_comment_mode: currentPersona.default_comment_mode,
              default_library_id: res.library.id,
            }),
          });
        }
        setSelectedLibId(res.library.id);
        onNotify(`已创建并绑定内容库「${name}」`, "success");
      }
      setLibForm(CLOSED_LIBRARY_FORM);
      await onRefresh();
    } catch (err) {
      onNotify(`保存内容库失败: ${(err as Error).message}`, "error");
    } finally {
      setSavingLib(false);
    }
  };

  const handleDeleteLibrary = async (lib: CommentLibraryRecord) => {
    try {
      await api(`/api/comment-libraries/${lib.id}`, { method: "DELETE" });
      onNotify(`已删除内容库「${lib.name}」`, "info");
      setLibForm(CLOSED_LIBRARY_FORM);
      setSelectedLibId(null);
      await onRefresh();
    } catch (err) {
      onNotify(`删除内容库失败: ${(err as Error).message}`, "error");
    }
  };

  const handleAddItem = async () => {
    if (!selectedLibId) return;
    const content = newContent.trim();
    if (!content) {
      onNotify("请输入评论内容", "error");
      return;
    }
    setAddingItem(true);
    try {
      await api(`/api/comment-libraries/${selectedLibId}/items`, {
        method: "POST",
        body: JSON.stringify({
          content,
          scene_tag: newSceneTag.trim(),
          weight: Math.min(10, Math.max(1, Math.round(Number(newWeight) || 1))),
          enabled: true,
        }),
      });
      setNewContent("");
      await Promise.all([loadItems(selectedLibId), onRefresh()]);
      onNotify("已添加到评论内容库", "success");
    } catch (err) {
      onNotify(`添加失败: ${(err as Error).message}`, "error");
    } finally {
      setAddingItem(false);
    }
  };

  const handleBulkImport = async () => {
    if (!selectedLibId) return;
    if (!bulkText.trim()) {
      onNotify("请先粘贴要批量导入的评论内容（每行一条）", "error");
      return;
    }
    setImportingBulk(true);
    try {
      const res = await api<{ created_count: number }>(`/api/comment-libraries/${selectedLibId}/items`, {
        method: "POST",
        body: JSON.stringify({
          bulk_text: bulkText,
          scene_tag: bulkDefaultScene.trim(),
        }),
      });
      setBulkText("");
      setBulkOpen(false);
      await Promise.all([loadItems(selectedLibId), onRefresh()]);
      onNotify(`已成功批量导入 ${res.created_count} 条评论素材`, "success");
    } catch (err) {
      onNotify(`批量导入失败: ${(err as Error).message}`, "error");
    } finally {
      setImportingBulk(false);
    }
  };

  const handleToggleItem = async (item: CommentItemRecord) => {
    try {
      await api(`/api/comment-items/${item.id}`, {
        method: "PUT",
        body: JSON.stringify({ enabled: item.enabled === 0 }),
      });
      await Promise.all([loadItems(selectedLibId), onRefresh()]);
    } catch (err) {
      onNotify(`切换状态失败: ${(err as Error).message}`, "error");
    }
  };

  const handleSaveEditItem = async (id: number) => {
    const content = editItemContent.trim();
    if (!content) {
      onNotify("评论内容不能为空", "error");
      return;
    }
    try {
      await api(`/api/comment-items/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          content,
          scene_tag: editItemScene.trim(),
          weight: Math.min(10, Math.max(1, Math.round(Number(editItemWeight) || 1))),
        }),
      });
      setEditingItemId(null);
      await Promise.all([loadItems(selectedLibId), onRefresh()]);
      onNotify("已更新评论条目", "success");
    } catch (err) {
      onNotify(`更新失败: ${(err as Error).message}`, "error");
    }
  };

  const handleDeleteItem = async (id: number) => {
    try {
      await api(`/api/comment-items/${id}`, { method: "DELETE" });
      await Promise.all([loadItems(selectedLibId), onRefresh()]);
    } catch (err) {
      onNotify(`删除失败: ${(err as Error).message}`, "error");
    }
  };

  const handleResetUsage = async () => {
    if (!selectedLibId) return;
    try {
      await api(`/api/comment-libraries/${selectedLibId}/items/reset-usage`, { method: "POST" });
      await loadItems(selectedLibId);
      onNotify("已重置该内容库的选用次数统计", "success");
    } catch (err) {
      onNotify(`重置失败: ${(err as Error).message}`, "error");
    }
  };

  const q = itemSearch.trim().toLowerCase();
  const filteredItems = items.filter((it) => {
    if (!q) return true;
    return `${it.content} ${it.scene_tag}`.toLowerCase().includes(q);
  });

  const content = (
    <>
      {embedded ? (
        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-hint">
              每个人设可绑定专属评论内容库与默认评论策略；选中人设后，控制台会自动联动人设口吻、专属素材库与核心宣传目标。
            </span>
          </div>
          <div className="toolbar-right">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={seedingDefaults}
              onClick={() => void handleSeedDefaults()}
            >
              {seedingDefaults ? "补充中…" : "补充预设人设"}
            </button>
          </div>
        </div>
      ) : (
        <div className="view-header">
          <div>
            <h1 className="view-title">人物风格与评论内容库</h1>
            <p className="view-desc">
              每个人设可绑定专属评论内容库与默认评论策略；选中人设后，控制台会自动联动人设口吻、专属素材库与核心宣传目标。
            </p>
          </div>
          <div className="btn-group">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={seedingDefaults}
              onClick={() => void handleSeedDefaults()}
            >
              {seedingDefaults ? "补充中…" : "补充预设人设"}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onSwitchTab("console")}>
              返回控制台
            </button>
          </div>
        </div>
      )}

      <div className="persona-workspace">
        {/* Left Master Sidebar: Personas + Shared Libraries Entry */}
        <aside className="persona-master-col" aria-label="人物风格列表">
          <div className="persona-master-head">
            <span>{`人物风格（${personas.length}）`}</span>
            <button type="button" className="btn btn-sm btn-primary" id="newPersonaBtn" onClick={openCreatePersona}>
              + 新建
            </button>
          </div>

          <div className="persona-master-list">
            {!personas.length ? (
              <div className="persona-empty-box" style={{ padding: "var(--space-4)" }}>
                <strong>暂无人设</strong>
                <span className="field-hint">点击「+ 新建」或「补充预设人设」。</span>
              </div>
            ) : (
              personas.map((p) => {
                const isViewing = selectedMaster === p.id;
                const isConsoleActive = activePersonaId === String(p.id);
                const boundLib = resolveBoundLibrary(p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`persona-master-item${isViewing ? " is-selected" : ""}`}
                    onClick={() => {
                      setPersonaForm(CLOSED_PERSONA_FORM);
                      setLibForm(CLOSED_LIBRARY_FORM);
                      setSelectedMaster(p.id);
                    }}
                  >
                    <div className="persona-master-item-top">
                      <strong className="persona-card-name">{p.name}</strong>
                      {isConsoleActive && <span className="persona-badge">控制台启用中</span>}
                    </div>
                    {p.role_tag && <div className="persona-master-role">{p.role_tag}</div>}
                    <div className="persona-master-meta">
                      <span className="persona-badge is-mode">
                        {p.default_comment_mode === "ai_only"
                          ? "纯AI自由"
                          : p.default_comment_mode === "library_only"
                            ? "严格用库"
                            : "智能融合"}
                      </span>
                      <span className="persona-badge is-muted">
                        {boundLib
                          ? `${boundLib.name} · ${boundLib.enabled_count}条`
                          : p.default_comment_mode === "ai_only"
                            ? "AI 实时创作"
                            : "未绑内容库"}
                      </span>
                    </div>
                  </button>
                );
              })
            )}

            <button
              type="button"
              className={`persona-master-item persona-master-shared${selectedMaster === "shared" ? " is-selected" : ""}`}
              onClick={() => {
                setPersonaForm(CLOSED_PERSONA_FORM);
                setLibForm(CLOSED_LIBRARY_FORM);
                setSelectedMaster("shared");
              }}
            >
              <div className="persona-master-item-top">
                <strong className="persona-card-name">全部 / 通用内容库</strong>
                <span className="persona-badge is-muted tabular">{libraries.length}</span>
              </div>
              <div className="persona-master-role">独立管理所有评论库与共享素材</div>
            </button>
          </div>
        </aside>

        {/* Right Detail Workspace */}
        <div className="persona-detail-col">
            <>
              {/* Persona Overview when a Persona is selected */}
              {selectedMaster !== "shared" && currentPersona && (
                <div className="persona-detail-header">
                  <div className="persona-card-head">
                    <div className="persona-card-title-row">
                      <h2 className="persona-detail-title">{currentPersona.name}</h2>
                      {currentPersona.role_tag && <span className="persona-badge">{currentPersona.role_tag}</span>}
                      <span className="persona-badge is-mode">
                        {fmtCommentMode(currentPersona.default_comment_mode)}
                      </span>
                    </div>
                    <div className="btn-group">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          onApplyPersona(currentPersona);
                          onSwitchTab("console");
                        }}
                      >
                        {activePersonaId === String(currentPersona.id) ? "已启用 · 去控制台" : "在控制台选用"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => openEditPersona(currentPersona)}
                      >
                        编辑人设
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost-muted"
                        onClick={() => void handleDeletePersona(currentPersona)}
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  <div className="persona-detail-specs">
                    {currentPersona.description && (
                      <p className="persona-card-meta">
                        <strong>背景：</strong>
                        {currentPersona.description}
                      </p>
                    )}
                    {currentPersona.tone_style && (
                      <p className="persona-card-meta">
                        <strong>口吻：</strong>
                        {currentPersona.tone_style}
                      </p>
                    )}
                    {currentPersona.comment_rules && (
                      <p className="persona-card-meta">
                        <strong>准则：</strong>
                        {currentPersona.comment_rules}
                      </p>
                    )}
                    {currentPersona.default_intent && (
                      <p className="persona-card-meta">
                        <strong>默认意图：</strong>
                        {currentPersona.default_intent}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Integrated Comment Library Section */}
              <div className="persona-library-section">
                <div className="section-head">
                  <span>
                    {currentPersona
                      ? `${currentPersona.name} · 评论策略与配套内容库`
                      : "全部评论内容库"}
                  </span>
                  <div className="btn-group">
                    {currentPersona && (
                      <span className="field-control field-control-select" style={{ width: "auto" }}>
                        <select
                          className="select"
                          aria-label="默认评论策略"
                          value={currentPersona.default_comment_mode}
                          onChange={(e) =>
                            void handleChangePersonaMode(currentPersona, e.target.value as CommentMode)
                          }
                        >
                          <option value="ai_only">纯 AI 实时创作（无固定话术）</option>
                          <option value="hybrid">智能融合（人设 + 内容库）</option>
                          <option value="library_only">严格使用内容库</option>
                        </select>
                      </span>
                    )}
                    {(!currentPersona ||
                      currentPersona.default_comment_mode !== "ai_only" ||
                      selectedLib ||
                      showOptionalLib ||
                      libForm.mode !== "closed") && (
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        id="newLibraryBtn"
                        onClick={() =>
                          setLibForm({
                            mode: "create",
                            id: null,
                            name: currentPersona ? `${currentPersona.name} · 专属话术库` : "",
                            description: "",
                            persona_id: currentPersona ? String(currentPersona.id) : "",
                          })
                        }
                      >
                        {currentPersona ? "+ 新建专属库" : "+ 新建内容库"}
                      </button>
                    )}
                  </div>
                </div>

                {currentPersona &&
                currentPersona.default_comment_mode === "ai_only" &&
                !selectedLib &&
                !showOptionalLib &&
                libForm.mode === "closed" ? (
                  <div className="persona-empty-box">
                    <strong>当前采用纯 AI 实时创作（未绑定固定评论库）</strong>
                    <span className="field-hint">
                      执行评论时将完全按当前人设口吻、画面正文与评论区高赞热评现场生成，不依赖固定话术模板。
                    </span>
                    <div className="btn-group" style={{ marginTop: "var(--space-2)" }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => setShowOptionalLib(true)}
                      >
                        按需绑定或添加备选话术库
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                {currentPersona?.default_comment_mode === "ai_only" && (
                  <div className="persona-mode-note">
                    当前人设默认策略为「纯 AI 实时创作」（不套用固定话术）；下方内容库仅作备选，切换为「智能融合」或「严格使用内容库」即可启用。
                  </div>
                )}

                <div className="library-select-bar">
                  <span className="field-control field-control-select" style={{ flex: 1 }}>
                    <select
                      id="librarySelector"
                      className="select"
                      aria-label="选择评论内容库"
                      value={selectedLibId ?? ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (currentPersona) {
                          void handleBindLibraryToPersona(currentPersona, val);
                        } else {
                          setSelectedLibId(val ? Number(val) : null);
                        }
                      }}
                    >
                      {currentPersona && <option value="">暂不绑定内容库</option>}
                      {!libraries.length && !currentPersona && <option value="">暂无内容库（点击右上角新建）</option>}
                      {libraries.map((lib) => (
                        <option key={lib.id} value={String(lib.id)}>
                          {`${lib.name}（${lib.enabled_count}/${lib.item_count} 条启用）`}
                        </option>
                      ))}
                    </select>
                  </span>
                  {selectedLib && (
                    <div className="btn-group">
                      {!currentPersona && (
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          onClick={() => {
                            onApplyLibrary(selectedLib);
                            onSwitchTab("console");
                          }}
                        >
                          控制台选用
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() =>
                          setLibForm({
                            mode: "edit",
                            id: selectedLib.id,
                            name: selectedLib.name,
                            description: selectedLib.description,
                            persona_id: selectedLib.persona_id ? String(selectedLib.persona_id) : "",
                          })
                        }
                      >
                        编辑库
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost-muted"
                        onClick={() => void handleDeleteLibrary(selectedLib)}
                      >
                        删除库
                      </button>
                    </div>
                  )}
                </div>

                {!selectedLib ? (
                  <div className="persona-empty-box">
                    <strong>该人设尚未绑定评论内容库</strong>
                    <span className="field-hint">
                      可在上方下拉选择已有内容库，或点击右上角「+ 新建专属库」直接创建并绑定。
                    </span>
                  </div>
                ) : (
                  <>
                    {selectedLib.description && (
                      <div className="library-meta-strip">
                        <span>{selectedLib.description}</span>
                      </div>
                    )}

                    <div className="library-add-box">
                      <div className="library-add-row">
                        <span className="field-control" style={{ flex: "0 0 130px" }}>
                          <input
                            className="input"
                            type="text"
                            placeholder="场景标签（可选）"
                            value={newSceneTag}
                            onChange={(e) => setNewSceneTag(e.target.value)}
                          />
                        </span>
                        <span className="field-control" style={{ flex: 1 }}>
                          <input
                            id="newCommentItemInput"
                            className="input"
                            type="text"
                            placeholder="输入一条评论内容 / 话术素材，按回车或点击添加…"
                            value={newContent}
                            onChange={(e) => setNewContent(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleAddItem();
                              }
                            }}
                          />
                        </span>
                        <span className="field-control" style={{ flex: "0 0 68px" }} title="优先级权重 1-10">
                          <input
                            className="input tabular"
                            type="number"
                            min={1}
                            max={10}
                            value={newWeight}
                            onChange={(e) => setNewWeight(e.target.value)}
                          />
                        </span>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={addingItem}
                          onClick={() => void handleAddItem()}
                        >
                          添加
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          onClick={() => setBulkOpen(true)}
                        >
                          批量导入
                        </button>
                      </div>
                    </div>

                    <div className="library-filter-row">
                      <span className="field-control field-control-search" style={{ flex: 1 }}>
                        <input
                          className="search-input"
                          type="search"
                          placeholder="搜索库内文案或场景标签…"
                          value={itemSearch}
                          onChange={(e) => setItemSearch(e.target.value)}
                        />
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost-muted"
                        onClick={() => void handleResetUsage()}
                        title="将库内所有条目的已用次数清零"
                      >
                        重置选用计数
                      </button>
                    </div>

                    <div className="comment-items-list">
                      {loadingItems ? (
                        <div className="persona-empty-box">正在加载内容库条目…</div>
                      ) : !filteredItems.length ? (
                        <div className="persona-empty-box">
                          <strong>{items.length ? "无匹配条目" : "该内容库暂无文案"}</strong>
                          <span className="field-hint">请在上方添加单条或批量导入评论素材。</span>
                        </div>
                      ) : (
                        filteredItems.map((item) => {
                          const isEditing = editingItemId === item.id;
                          return (
                            <div key={item.id} className={`comment-item-row${item.enabled === 0 ? " is-disabled" : ""}`}>
                              {isEditing ? (
                                <div className="comment-item-edit">
                                  <div className="library-add-row">
                                    <span className="field-control" style={{ flex: "0 0 120px" }}>
                                      <input
                                        className="input"
                                        type="text"
                                        placeholder="场景标签"
                                        value={editItemScene}
                                        onChange={(e) => setEditItemScene(e.target.value)}
                                      />
                                    </span>
                                    <span className="field-control" style={{ flex: 1 }}>
                                      <input
                                        className="input"
                                        type="text"
                                        value={editItemContent}
                                        onChange={(e) => setEditItemContent(e.target.value)}
                                      />
                                    </span>
                                    <span className="field-control" style={{ flex: "0 0 64px" }}>
                                      <input
                                        className="input tabular"
                                        type="number"
                                        min={1}
                                        max={10}
                                        value={editItemWeight}
                                        onChange={(e) => setEditItemWeight(e.target.value)}
                                      />
                                    </span>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      onClick={() => void handleSaveEditItem(item.id)}
                                    >
                                      保存
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-ghost-muted"
                                      onClick={() => setEditingItemId(null)}
                                    >
                                      取消
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  <div className="comment-item-main">
                                    <div className="comment-item-badges">
                                      <span className="mono tabular comment-item-id">{`#${item.id}`}</span>
                                      {item.scene_tag && <span className="persona-badge">{item.scene_tag}</span>}
                                      <span className="persona-badge is-muted tabular">{`权重 ${item.weight}`}</span>
                                      <span className="persona-badge is-muted tabular">{`已用 ${item.use_count} 次`}</span>
                                    </div>
                                    <div className="comment-item-text">{item.content}</div>
                                  </div>
                                  <div className="btn-group-nowrap">
                                    <button
                                      type="button"
                                      className={`btn btn-sm ${item.enabled ? "btn-secondary" : "btn-ghost"}`}
                                      onClick={() => void handleToggleItem(item)}
                                    >
                                      {item.enabled ? "已启用" : "已停用"}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-ghost"
                                      onClick={() => {
                                        setEditingItemId(item.id);
                                        setEditItemContent(item.content);
                                        setEditItemScene(item.scene_tag);
                                        setEditItemWeight(String(item.weight));
                                      }}
                                    >
                                      编辑
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-ghost-muted"
                                      onClick={() => void handleDeleteItem(item.id)}
                                    >
                                      删除
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                )}
                  </>
                )}
              </div>
            </>
        </div>
      </div>

      {renderedPersonaForm && (
        <BaseModal
          open={personaForm.mode !== "closed"}
          phase={personaModalPhase}
          onClose={() => setPersonaForm(CLOSED_PERSONA_FORM)}
          title={renderedPersonaForm.mode === "edit" ? `编辑人物风格：${renderedPersonaForm.name}` : "新建人物风格"}
          subtitle="配置人设口吻、默认评论策略与绑定话术库"
          titleId="personaModalTitle"
          autoFocusInput
          footer={
            <>
              <button
                type="button"
                className="bx-modal-footer-btn is-secondary"
                disabled={savingPersona}
                onClick={() => setPersonaForm(CLOSED_PERSONA_FORM)}
              >
                取消
              </button>
              <button
                type="button"
                className="bx-modal-footer-btn is-primary"
                disabled={savingPersona}
                onClick={() => void handleSavePersona()}
              >
                {savingPersona ? "保存中…" : renderedPersonaForm.mode === "edit" ? "保存修改" : "创建人设"}
              </button>
            </>
          }
        >
          <div className="modal-form">
            <div className="field-grid-2">
              <label className="field">
                <span className="field-label">人物名称 *</span>
                <span className="field-control">
                  <input
                    className="input"
                    type="text"
                    placeholder="如：真实体验分享者 / 轻松接梗气氛组"
                    value={renderedPersonaForm.name}
                    onChange={(e) => setPersonaForm((prev) => ({ ...prev, name: e.target.value }))}
                  />
                </span>
              </label>
              <label className="field">
                <span className="field-label">风格标签</span>
                <span className="field-control">
                  <input
                    className="input"
                    type="text"
                    placeholder="如：普通用户视角 / 图文社区主力"
                    value={renderedPersonaForm.role_tag}
                    onChange={(e) => setPersonaForm((prev) => ({ ...prev, role_tag: e.target.value }))}
                  />
                </span>
              </label>
            </div>
            <div className="field-grid-2">
              <label className="field">
                <span className="field-label">默认评论策略</span>
                <span className="field-control field-control-select">
                  <select
                    className="select"
                    value={renderedPersonaForm.default_comment_mode}
                    onChange={(e) =>
                      setPersonaForm((prev) => ({ ...prev, default_comment_mode: e.target.value as CommentMode }))
                    }
                  >
                    <option value="hybrid">智能融合（风格 + 内容库改写，无合适则自由发挥）</option>
                    <option value="ai_only">纯 AI 自由发挥（不用内容库，结合评论区现场创作）</option>
                    <option value="library_only">严格使用内容库（从内容库挑选最贴合的一条）</option>
                  </select>
                </span>
              </label>
              <label className="field">
                <span className="field-label">默认绑定评论内容库</span>
                <span className="field-control field-control-select">
                  <select
                    className="select"
                    value={renderedPersonaForm.default_library_id}
                    onChange={(e) => setPersonaForm((prev) => ({ ...prev, default_library_id: e.target.value }))}
                  >
                    <option value="">暂不绑定（也可保存后在下方一键创建）</option>
                    {libraries.map((lib) => (
                      <option key={lib.id} value={String(lib.id)}>
                        {`${lib.name}（${lib.enabled_count} 条）`}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
            </div>
            <label className="field">
              <span className="field-label">人物设定与角色背景</span>
              <span className="field-control">
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="描述这个人设的身份、视角与受众信任感"
                  value={renderedPersonaForm.description}
                  onChange={(e) => setPersonaForm((prev) => ({ ...prev, description: e.target.value }))}
                />
              </span>
            </label>
            <label className="field">
              <span className="field-label">语言风格与口吻习惯</span>
              <span className="field-control">
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="如：口语真诚、15~45字、常用「太懂了」「说句实在的」，不端着"
                  value={renderedPersonaForm.tone_style}
                  onChange={(e) => setPersonaForm((prev) => ({ ...prev, tone_style: e.target.value }))}
                />
              </span>
            </label>
            <label className="field">
              <span className="field-label">评论互动准则（如何结合正文与评论区氛围）</span>
              <span className="field-control">
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="如：先看笔记正文和评论区热评在聊什么，再结合痛点自然接话，禁止硬广感"
                  value={renderedPersonaForm.comment_rules}
                  onChange={(e) => setPersonaForm((prev) => ({ ...prev, comment_rules: e.target.value }))}
                />
              </span>
            </label>
            <label className="field">
              <span className="field-label">默认宣传 / 引导意图（可在控制台单次覆盖）</span>
              <span className="field-control">
                <input
                  className="input"
                  type="text"
                  placeholder="如：自然提到某类实用方法或产品体验（可留空）"
                  value={renderedPersonaForm.default_intent}
                  onChange={(e) => setPersonaForm((prev) => ({ ...prev, default_intent: e.target.value }))}
                />
              </span>
            </label>
          </div>
        </BaseModal>
      )}

      {renderedLibForm && (
        <BaseModal
          open={libForm.mode !== "closed"}
          phase={libModalPhase}
          onClose={() => setLibForm(CLOSED_LIBRARY_FORM)}
          title={renderedLibForm.mode === "edit" ? `编辑内容库：${renderedLibForm.name}` : "新建评论内容库"}
          subtitle="管理评论话术库名称、关联人设与适用场景说明"
          className="modal-md"
          titleId="libraryModalTitle"
          autoFocusInput
          footer={
            <>
              <button
                type="button"
                className="bx-modal-footer-btn is-secondary"
                disabled={savingLib}
                onClick={() => setLibForm(CLOSED_LIBRARY_FORM)}
              >
                取消
              </button>
              <button
                type="button"
                className="bx-modal-footer-btn is-primary"
                disabled={savingLib}
                onClick={() => void handleSaveLibrary()}
              >
                {savingLib ? "保存中…" : renderedLibForm.mode === "edit" ? "保存修改" : "创建并绑定"}
              </button>
            </>
          }
        >
          <div className="modal-form">
            <div className="field-grid-2">
              <label className="field">
                <span className="field-label">内容库名称 *</span>
                <span className="field-control">
                  <input
                    className="input"
                    type="text"
                    placeholder="如：通用互动共鸣库"
                    value={renderedLibForm.name}
                    onChange={(e) => setLibForm((prev) => ({ ...prev, name: e.target.value }))}
                  />
                </span>
              </label>
              <label className="field">
                <span className="field-label">关联人物风格（可选）</span>
                <span className="field-control field-control-select">
                  <select
                    className="select"
                    value={renderedLibForm.persona_id}
                    onChange={(e) => setLibForm((prev) => ({ ...prev, persona_id: e.target.value }))}
                  >
                    <option value="">通用内容库（所有人设可用）</option>
                    {personas.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
            </div>
            <label className="field">
              <span className="field-label">适用场景说明</span>
              <span className="field-control">
                <input
                  className="input"
                  type="text"
                  placeholder="说明这批文案适合什么平台、关键词或引导场景"
                  value={renderedLibForm.description}
                  onChange={(e) => setLibForm((prev) => ({ ...prev, description: e.target.value }))}
                />
              </span>
            </label>
          </div>
        </BaseModal>
      )}

      {renderedBulkOpen && (
        <BaseModal
          open={bulkOpen}
          phase={bulkModalPhase}
          onClose={() => setBulkOpen(false)}
          title="批量导入评论素材"
          subtitle={selectedLib ? `目标内容库：${selectedLib.name}` : undefined}
          className="modal-md"
          titleId="bulkImportModalTitle"
          autoFocusInput
          footer={
            <>
              <button
                type="button"
                className="bx-modal-footer-btn is-secondary"
                disabled={importingBulk}
                onClick={() => setBulkOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="bx-modal-footer-btn is-primary"
                disabled={importingBulk}
                onClick={() => void handleBulkImport()}
              >
                {importingBulk ? "导入中…" : "确认批量导入"}
              </button>
            </>
          }
        >
          <div className="modal-form">
            <div className="field-grid-2">
              <label className="field">
                <span className="field-label">默认场景标签（可选）</span>
                <span className="field-control">
                  <input
                    className="input"
                    type="text"
                    placeholder="如：体验共鸣"
                    value={bulkDefaultScene}
                    onChange={(e) => setBulkDefaultScene(e.target.value)}
                  />
                </span>
              </label>
              <div className="field" style={{ justifyContent: "flex-end" }}>
                <span className="field-hint">
                  每行一条评论；支持「场景 | 文案」或「[场景] 文案」格式自动识别场景标签。
                </span>
              </div>
            </div>
            <label className="field">
              <span className="field-label">评论素材列表（每行一条）</span>
              <span className="field-control">
                <textarea
                  className="textarea"
                  rows={6}
                  placeholder={
                    "痛点共鸣 | 这段说得太真实了，之前我也在这个地方反复踩过坑👍\n[避坑提醒] 选型前建议先拿真实场景试跑一轮，自己核对完再决定"
                  }
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                />
              </span>
            </label>
          </div>
        </BaseModal>
      )}
    </>
  );

  if (embedded) {
    return (
      <div
        className="sub-view"
        id="tplViewPersonas"
        hidden={!visible}
        data-enter={visible ? enterDir : undefined}
      >
        {content}
      </div>
    );
  }

  return (
    <section
      className="tab-panel"
      id="panelPersonas"
      role="tabpanel"
      aria-labelledby="tabPersonas"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      {content}
    </section>
  );
}
