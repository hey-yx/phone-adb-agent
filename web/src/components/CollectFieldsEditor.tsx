import { useState, type KeyboardEvent } from "react";
import type { CollectFieldSpec } from "../types";

interface CollectFieldsEditorProps {
  fields: CollectFieldSpec[];
  onChange: (next: CollectFieldSpec[]) => void;
  disabled?: boolean;
  id?: string;
}

const CN_TO_DEFAULT_KEY: Record<string, string> = {
  关键词: "keyword",
  搜索词: "keyword",
  标题: "title",
  作者: "author",
  作者昵称: "author",
  正文: "content",
  正文内容: "content",
  标签: "tags",
  话题标签: "tags",
  点赞: "likes",
  点赞数: "likes",
  收藏: "collects",
  收藏数: "collects",
  评论数: "comments_count",
  发布时间: "publish_info",
  精选评论: "comments",
  商品名称: "product_name",
  商品名: "product_name",
  价格: "price",
  店铺: "shop_name",
  店铺名称: "shop_name",
  销量: "sales",
  成色: "condition",
  评分: "rating",
  地区: "region",
  地址: "address",
  型号: "model",
};

export function CollectFieldsEditor({ fields, onChange, disabled = false, id }: CollectFieldsEditorProps) {
  const [draftKey, setDraftKey] = useState("");
  const [draftLabel, setDraftLabel] = useState("");
  const [errMsg, setErrMsg] = useState("");

  const addSpec = (overrideKey?: string, overrideLabel?: string) => {
    const rawKey = (overrideKey ?? draftKey).trim();
    const rawLabel = (overrideLabel ?? draftLabel).trim();
    if (!rawKey && !rawLabel) return;

    let key = rawKey.replace(/\s+/g, "_");
    let label = rawLabel;

    // Support quick entry like "price:价格" or "price=价格" inside key input
    if (!label && /[:=：]/.test(key)) {
      const idx = key.search(/[:=：]/);
      const left = key.slice(0, idx).trim();
      const right = key.slice(idx + 1).trim();
      if (left && right) {
        key = left.replace(/\s+/g, "_");
        label = right;
      }
    }

    // If user only typed Chinese in label, try known English key mapping
    if (!key && label) {
      key = CN_TO_DEFAULT_KEY[label] ?? "";
      if (!key) {
        setErrMsg("请填写英文属性名（例如 price、shop_name）");
        return;
      }
    }

    // If user typed Chinese directly into key field, convert known keys or move to label
    if (key && /[^\x00-\x7F]/.test(key)) {
      const mapped = CN_TO_DEFAULT_KEY[key];
      if (mapped) {
        if (!label) label = key;
        key = mapped;
      } else {
        setErrMsg("内部属性名请使用英文/数字/下划线（如 product_name），中文填在右侧显示名");
        return;
      }
    }

    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) {
      setErrMsg("英文属性名需以字母或下划线开头，仅含字母、数字、_、- 或 .");
      return;
    }

    const finalLabel = label || key;
    if (fields.some((f) => f.key.toLowerCase() === key.toLowerCase())) {
      setErrMsg(`属性名「${key}」已存在`);
      return;
    }

    setErrMsg("");
    onChange([...fields, { key, label: finalLabel }]);
    setDraftKey("");
    setDraftLabel("");
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addSpec();
    }
  };

  return (
    <div className="collect-fields-editor">
      {fields.length > 0 && (
        <div className="collect-fields-chips" aria-label="已配置的采集字段">
          {fields.map((field) => (
            <span key={field.key} className="collect-field-chip" title={`${field.label} (${field.key})`}>
              <span>{field.label}</span>
              {field.label !== field.key && <span className="collect-field-chip-key mono">{field.key}</span>}
              {!disabled && (
                <button
                  type="button"
                  className="collect-field-chip-remove"
                  aria-label={`移除字段 ${field.label} (${field.key})`}
                  onClick={() => onChange(fields.filter((f) => f.key !== field.key))}
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {!disabled && fields.length > 1 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost-muted collect-fields-clear"
              onClick={() => onChange([])}
            >
              清空
            </button>
          )}
        </div>
      )}
      {!disabled && (
        <div className="collect-fields-pair-row">
          <span className="field-control" style={{ flex: "1 1 160px" }}>
            <input
              id={id}
              type="text"
              className={`input mono${errMsg ? " is-error" : ""}`}
              value={draftKey}
              placeholder="英文属性名 (如 price / title)"
              onChange={(e) => {
                setErrMsg("");
                setDraftKey(e.target.value);
              }}
              onKeyDown={handleKeyDown}
            />
          </span>
          <span className="field-control" style={{ flex: "1 1 160px" }}>
            <input
              type="text"
              className="input"
              value={draftLabel}
              placeholder="中文显示名 (如 价格 / 标题)"
              onChange={(e) => {
                setErrMsg("");
                const nextLabel = e.target.value;
                setDraftLabel(nextLabel);
                if (!draftKey.trim() && CN_TO_DEFAULT_KEY[nextLabel.trim()]) {
                  setDraftKey(CN_TO_DEFAULT_KEY[nextLabel.trim()]!);
                }
              }}
              onKeyDown={handleKeyDown}
            />
          </span>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={!draftKey.trim() && !draftLabel.trim()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => addSpec()}
          >
            添加字段
          </button>
        </div>
      )}
      {errMsg && (
        <span className="field-error" role="alert">
          {errMsg}
        </span>
      )}
    </div>
  );
}
