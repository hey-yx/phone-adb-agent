import type { MarkdownRenderer } from "vitepress";

export interface TableLayoutResult {
  widthsPct: number[];
  minWidthPx: number | null;
}

const CJK_OR_FULLWIDTH_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
const NARROW_PUNCT_RE = /[\s/·.,\-:|()[\]]/;

/**
 * Estimate visual width of a table cell string in `em` units, including horizontal cell padding.
 */
export function visualEm(text: string): number {
  let em = 0;
  for (const ch of text.trim()) {
    if (CJK_OR_FULLWIDTH_RE.test(ch)) {
      em += 1.05;
    } else if (NARROW_PUNCT_RE.test(ch)) {
      em += 0.45;
    } else {
      em += 0.62;
    }
  }
  return em + 2.0;
}

/**
 * Compute balanced percentage column widths and an optional table min-width for wide multi-column tables.
 */
export function computeTableLayout(headers: string[], rows: string[][]): TableLayoutResult {
  const colCount = headers.length;
  if (colCount === 0) {
    return { widthsPct: [], minWidthPx: null };
  }

  const weightEm: number[] = [];
  const minColPx: number[] = [];

  for (let j = 0; j < colCount; j++) {
    const headerEm = visualEm(headers[j] ?? "");
    const cellEms = rows.map((row) => visualEm(row[j] ?? ""));
    const allEms = [headerEm, ...cellEms];
    const maxCellEm = Math.max(...allEms);

    const sortedCells = [...cellEms].sort((a, b) => a - b);
    const p85Idx = sortedCells.length > 0 ? Math.min(sortedCells.length - 1, Math.floor((sortedCells.length - 1) * 0.85)) : 0;
    const p85Em = sortedCells.length > 0 ? Math.max(headerEm, sortedCells[p85Idx] ?? headerEm) : headerEm;

    if (maxCellEm <= 14.5) {
      weightEm.push(maxCellEm);
      minColPx.push(Math.ceil(Math.min(maxCellEm, 13.5) * 13.5));
    } else {
      const scaled = Math.max(headerEm, 12 + Math.sqrt(Math.max(0, p85Em - 12)) * 3.8);
      weightEm.push(scaled);
      minColPx.push(Math.max(Math.ceil(Math.min(headerEm, 12) * 13.5), 130));
    }
  }

  const totalWeight = weightEm.reduce((acc, v) => acc + v, 0) || 1;
  const widthsPct = weightEm.map((w) => Math.round((w / totalWeight) * 1000) / 10);

  // Absorb rounding drift into the widest column so percentages sum cleanly to 100%
  const sumPct = widthsPct.reduce((acc, v) => acc + v, 0);
  const diff = Math.round((100 - sumPct) * 10) / 10;
  if (diff !== 0) {
    let widestIdx = 0;
    for (let j = 1; j < widthsPct.length; j++) {
      if ((widthsPct[j] ?? 0) > (widthsPct[widestIdx] ?? 0)) {
        widestIdx = j;
      }
    }
    widthsPct[widestIdx] = Math.round(((widthsPct[widestIdx] ?? 0) + diff) * 10) / 10;
  }

  const minSum = minColPx.reduce((acc, v) => acc + v, 0);
  const minWidthPx = minSum > 720 ? Math.min(minSum, 920) : null;

  return { widthsPct, minWidthPx };
}

type MdToken = {
  type: string;
  tag: string;
  nesting: number;
  content: string;
  children?: MdToken[] | null;
  attrGet?: (name: string) => string | null;
  attrSet?: (name: string, value: string) => void;
};

function extractInlineText(token: MdToken | undefined): string {
  if (!token) return "";
  if (!token.children || token.children.length === 0) {
    return token.content ?? "";
  }
  let out = "";
  for (const child of token.children) {
    if (child.type === "text" || child.type === "code_inline") {
      out += child.content;
    } else if (child.type === "softbreak" || child.type === "hardbreak") {
      out += " ";
    }
  }
  return out.trim();
}

/**
 * Markdown-it plugin that wraps every table in `.vp-table-wrap` and injects `<colgroup>` widths.
 */
export function applyTableLayoutPlugin(md: MarkdownRenderer): void {
  md.core.ruler.after("inline", "vp-table-layout", (state) => {
    const tokens = state.tokens as unknown as MdToken[];
    const TokenCtor = state.Token as unknown as new (type: string, tag: string, nesting: number) => MdToken;
    const out: MdToken[] = [];

    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i]!;
      if (tok.type !== "table_open") {
        out.push(tok);
        i++;
        continue;
      }

      // Collect the complete table token slice handling nested tables safely
      let depth = 0;
      let endIdx = i;
      while (endIdx < tokens.length) {
        const cur = tokens[endIdx]!;
        if (cur.type === "table_open") depth++;
        if (cur.type === "table_close") {
          depth--;
          if (depth === 0) break;
        }
        endIdx++;
      }

      const tableSlice = tokens.slice(i, endIdx + 1);
      const headers: string[] = [];
      const rows: string[][] = [];

      let inThead = false;
      let inTbody = false;
      let currentRow: string[] = [];

      for (let k = 0; k < tableSlice.length; k++) {
        const t = tableSlice[k]!;
        if (t.type === "thead_open") {
          inThead = true;
        } else if (t.type === "thead_close") {
          inThead = false;
        } else if (t.type === "tbody_open") {
          inTbody = true;
        } else if (t.type === "tbody_close") {
          inTbody = false;
        } else if (t.type === "tr_open") {
          currentRow = [];
        } else if (t.type === "tr_close") {
          if (inThead && headers.length === 0) {
            headers.push(...currentRow);
          } else if (inTbody) {
            rows.push(currentRow);
          }
          currentRow = [];
        } else if ((t.type === "th_open" || t.type === "td_open") && k + 1 < tableSlice.length) {
          const next = tableSlice[k + 1];
          const text = next && next.type === "inline" ? extractInlineText(next) : "";
          currentRow.push(text);
        }
      }

      const { widthsPct, minWidthPx } = computeTableLayout(headers, rows);

      const wrapOpen = new TokenCtor("vp_table_wrap_open", "div", 1);
      wrapOpen.attrSet?.("class", "vp-table-wrap");

      const wrapClose = new TokenCtor("vp_table_wrap_close", "div", -1);

      if (minWidthPx !== null) {
        const existingStyle = tok.attrGet?.("style") ?? "";
        const stylePrefix = existingStyle ? `${existingStyle.replace(/;\s*$/, "")}; ` : "";
        tok.attrSet?.("style", `${stylePrefix}min-width: ${minWidthPx}px;`);
      }

      out.push(wrapOpen);
      out.push(tok);

      if (widthsPct.length > 0) {
        const colgroupOpen = new TokenCtor("colgroup_open", "colgroup", 1);
        out.push(colgroupOpen);
        for (const pct of widthsPct) {
          const col = new TokenCtor("col_self", "col", 0);
          col.attrSet?.("style", `width: ${pct}%;`);
          out.push(col);
        }
        const colgroupClose = new TokenCtor("colgroup_close", "colgroup", -1);
        out.push(colgroupClose);
      }

      for (let k = 1; k < tableSlice.length; k++) {
        out.push(tableSlice[k]!);
      }
      out.push(wrapClose);

      i = endIdx + 1;
    }

    state.tokens = out as unknown as typeof state.tokens;
  });
}
