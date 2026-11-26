import { useState } from "react";
import { fmtTime } from "../api/client";
import type { CollectedPostRecord, TabId } from "../types";

interface CollectedPanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  collectedPosts: CollectedPostRecord[];
  onRefresh: () => Promise<void>;
  onOpenDetail: (post: CollectedPostRecord) => void;
  onDeletePost: (id: number) => Promise<void>;
  onClearAll: () => Promise<void>;
  onSwitchTab: (tab: TabId) => void;
}

const STANDARD_KEYS = new Set([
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

function extractCustomPairs(rawJson: string): Array<[string, string]> {
  if (!rawJson) return [];
  try {
    const obj = JSON.parse(rawJson) as Record<string, unknown>;
    const pairs: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(obj)) {
      if (STANDARD_KEYS.has(k)) continue;
      const str = Array.isArray(v) ? v.map(String).join(" ") : String(v ?? "").trim();
      if (str) pairs.push([k, str]);
    }
    return pairs;
  } catch {
    return [];
  }
}

export function CollectedPanel({
  visible,
  enterDir,
  collectedPosts,
  onRefresh,
  onOpenDetail,
  onDeletePost,
  onClearAll,
  onSwitchTab,
}: CollectedPanelProps) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const filtered = collectedPosts.filter((p) => {
    if (!q) return true;
    const hay = `${p.title} ${p.author} ${p.content} ${p.keyword} ${p.app_package} ${p.raw_json}`.toLowerCase();
    return hay.includes(q);
  });

  return (
    <section
      className="tab-panel"
      id="panelCollected"
      role="tabpanel"
      aria-labelledby="tabCollected"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      <div className="view-header">
        <div>
          <h1 className="view-title">采集数据</h1>
          <p className="view-desc">支持任意 App 与自定义字段，点击行或摘要查看详情，可搜索或导出为 CSV / JSON。</p>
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

      <div className="sub-view" style={{ paddingTop: "var(--space-3)" }}>
        <div className="table-toolbar">
          <div className="toolbar-left">
            <span className="field-control field-control-search">
              <input
                id="collectedSearchInput"
                className="search-input"
                type="search"
                placeholder="搜索标题、正文、字段名、内容或应用…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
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
            <button type="button" className="btn btn-sm btn-ghost-muted" onClick={() => void onClearAll()}>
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
              {!filtered.length ? (
                <tr className="row-empty">
                  <td colSpan={6} className="table-empty-cell">
                    {collectedPosts.length
                      ? "当前筛选条件下无匹配数据"
                      : "暂无采集数据（在任意任务中要求采集内容，结果会自动写入此处）"}
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const customPairs = extractCustomPairs(p.raw_json);
                  const customText = customPairs.map(([k, v]) => `${k}: ${v}`).join(" · ");
                  const mainSummary =
                    [p.title ? `《${p.title}》` : "", p.content].filter(Boolean).join(" ") ||
                    customText ||
                    "—";
                  const subParts = [
                    p.author || "",
                    p.likes ? `赞 ${p.likes}` : "",
                    p.collects ? `藏 ${p.collects}` : "",
                    p.comments_count ? `评 ${p.comments_count}` : "",
                    p.title || p.content ? customText : "",
                  ].filter(Boolean);
                  const sourceText =
                    [p.keyword, p.note_type, p.app_package].filter(Boolean).join(" · ") || "—";

                  return (
                    <tr
                      key={p.id}
                      className="is-clickable-row"
                      onClick={() => {
                        if (window.getSelection()?.toString()) return;
                        onOpenDetail(p);
                      }}
                    >
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {`#${p.id}`}
                        {p.run_id ? ` (R${p.run_id})` : ""}
                      </td>
                      <td>
                        <div className="cell-ellipsis" title={sourceText}>
                          {sourceText}
                        </div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="table-link-btn cell-ellipsis cell-ellipsis-task"
                          title={mainSummary}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenDetail(p);
                          }}
                        >
                          {mainSummary}
                        </button>
                      </td>
                      <td>
                        <div className="cell-ellipsis" title={subParts.join(" · ")}>
                          {subParts.join(" · ") || "—"}
                        </div>
                      </td>
                      <td className="mono tabular" style={{ whiteSpace: "nowrap" }}>
                        {fmtTime(p.created_at)}
                      </td>
                      <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                        <div className="btn-group-nowrap">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost-muted"
                            onClick={() => void onDeletePost(p.id)}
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
    </section>
  );
}
