export interface UiNode {
  id: number;
  text: string;
  contentDesc: string;
  descendantText?: string;
  resourceId: string;
  className: string;
  clickable: boolean;
  longClickable: boolean;
  scrollable: boolean;
  focusable: boolean;
  checked: boolean;
  password?: boolean;
  bounds: { x1: number; y1: number; x2: number; y2: number };
  center: { x: number; y: number };
  normCenter: { nx: number; ny: number };
  normBounds?: { nx1: number; ny1: number; nx2: number; ny2: number };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, code) => {
      const cp = Number(code);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    });
}

function parseAttributes(tagAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tagAttrs)) !== null) {
    const key = m[1]!;
    const val = decodeXmlEntities(m[2] ?? "");
    attrs[key] = val;
  }
  return attrs;
}

export function parseUiBounds(
  boundsStr: string,
): { x1: number; y1: number; x2: number; y2: number } | null {
  const m = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(boundsStr.trim());
  if (!m) return null;
  const x1 = Number(m[1]);
  const y1 = Number(m[2]);
  const x2 = Number(m[3]);
  const y2 = Number(m[4]);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x1, y1, x2, y2 };
}

/**
 * Extracts interactive or text-bearing nodes from Android UIAutomator XML output.
 */
export function parseUiHierarchyXml(
  xml: string,
  screenWidth: number,
  screenHeight: number,
  maxNodes = 120,
): UiNode[] {
  const rawNodes: Array<{
    node: UiNode;
    ownLabel: string;
    childLabels: string[];
  }> = [];
  const stack: number[] = [];
  const tagRe = /<(\/?)node\b([^>]*?)(\/?)>/g;
  const w = Math.max(1, screenWidth);
  const h = Math.max(1, screenHeight);

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml)) !== null) {
    if (m[1] === "/") {
      stack.pop();
      continue;
    }

    const attrs = parseAttributes(m[2] ?? "");
    const isSelfClosing = m[3] === "/";
    let currentIdx = -1;

    if (attrs.enabled !== "false") {
      const bounds = parseUiBounds(attrs.bounds ?? "");
      if (bounds && bounds.x2 > 0 && bounds.y2 > 0 && bounds.x1 < w && bounds.y1 < h) {
        const text = (attrs.text ?? "").trim();
        const contentDesc = (attrs["content-desc"] ?? "").trim();
        const resourceId = (attrs["resource-id"] ?? "").split("/").pop() ?? "";
        const className = (attrs.class ?? "").split(".").pop() ?? "";
        const clickable = attrs.clickable === "true";
        const longClickable = attrs["long-clickable"] === "true";
        const scrollable = attrs.scrollable === "true";
        const focusable = attrs.focusable === "true";
        const checked = attrs.checked === "true";
        const password = attrs.password === "true";

        const ownLabel = text || contentDesc;
        const hasLabel = Boolean(ownLabel);
        const isInteractive = clickable || longClickable || scrollable || focusable;
        const coversWholeScreen =
          bounds.x1 <= 2 && bounds.y1 <= 2 && bounds.x2 >= w - 2 && bounds.y2 >= h - 2;

        if (ownLabel) {
          for (let i = stack.length - 1; i >= 0; i--) {
            const ancIdx = stack[i]!;
            if (ancIdx >= 0) {
              const anc = rawNodes[ancIdx]!;
              if (
                (anc.node.clickable || anc.node.longClickable) &&
                !anc.ownLabel &&
                anc.childLabels.length < 3 &&
                !anc.childLabels.includes(ownLabel)
              ) {
                anc.childLabels.push(ownLabel);
              }
            }
          }
        }

        if ((hasLabel || isInteractive) && !(coversWholeScreen && !hasLabel && !scrollable)) {
          const cx = Math.round((bounds.x1 + bounds.x2) / 2);
          const cy = Math.round((bounds.y1 + bounds.y2) / 2);
          const clampNorm = (px: number, dim: number) => Math.min(1000, Math.max(0, Math.round((px / dim) * 1000)));
          const nx = clampNorm(cx, w);
          const ny = clampNorm(cy, h);

          currentIdx = rawNodes.length;
          rawNodes.push({
            node: {
              id: 0,
              text,
              contentDesc,
              resourceId,
              className,
              clickable,
              longClickable,
              scrollable,
              focusable,
              checked,
              ...(password ? { password: true } : {}),
              bounds,
              center: { x: cx, y: cy },
              normCenter: { nx, ny },
              normBounds: {
                nx1: clampNorm(bounds.x1, w),
                ny1: clampNorm(bounds.y1, h),
                nx2: clampNorm(bounds.x2, w),
                ny2: clampNorm(bounds.y2, h),
              },
            },
            ownLabel,
            childLabels: [],
          });
        }
      }
    }

    if (!isSelfClosing) {
      stack.push(currentIdx);
    }
  }

  const nodes: UiNode[] = [];
  for (const entry of rawNodes) {
    if (entry.childLabels.length > 0 && !entry.ownLabel) {
      entry.node.descendantText = entry.childLabels.map((s) => s.slice(0, 28)).join(" | ");
    }
    entry.node.id = nodes.length + 1;
    nodes.push(entry.node);
    if (nodes.length >= maxNodes) break;
  }

  return nodes;
}

export function formatUiTreeForPrompt(nodes: UiNode[], maxTotalChars = 16000): string {
  if (!nodes.length) {
    return "（未获取到有效控件节点，可能为游戏/Canvas/安全界面，请结合截图坐标操作）";
  }
  const lines: string[] = [];
  let totalChars = 0;
  for (const n of nodes) {
    const flags: string[] = [];
    if (n.clickable) flags.push("可点击");
    if (n.longClickable) flags.push("可长按");
    if (n.scrollable) flags.push("可滑动");
    if (n.focusable) flags.push("可输入/聚焦");
    if (n.checked) flags.push("已选中");
    const flattenPreserveNewlines = (s: string) =>
      s
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t]+/g, " ")
        .replace(/ *\n */g, "\\n")
        .replace(/(?:\\n){3,}/g, "\\n\\n")
        .trim();
    const cleanText = flattenPreserveNewlines(n.text);
    const cleanDesc = flattenPreserveNewlines(n.contentDesc);
    const cleanInner = n.descendantText?.replace(/\s+/g, " ").trim() ?? "";
    const boundsNote = n.normBounds
      ? `box=[${n.normBounds.nx1},${n.normBounds.ny1},${n.normBounds.nx2},${n.normBounds.ny2}]`
      : "";
    const parts = [
      `[${n.id}]`,
      n.className || "View",
      flags.length ? `(${flags.join(",")})` : "",
      cleanText ? `text="${cleanText.slice(0, 6000)}"` : "",
      cleanDesc && cleanDesc !== cleanText ? `desc="${cleanDesc.slice(0, 600)}"` : "",
      cleanInner ? `inner="${cleanInner.slice(0, 90)}"` : "",
      n.resourceId && n.resourceId !== "0_resource_name_obfuscated" ? `id="${n.resourceId}"` : "",
      `center=(${n.normCenter.nx},${n.normCenter.ny})`,
      boundsNote,
    ].filter(Boolean);
    const line = parts.join(" ");
    if (totalChars + line.length + 1 > maxTotalChars && lines.length > 0) {
      lines.push(`…（已截断后续 ${nodes.length - lines.length} 个节点）`);
      break;
    }
    lines.push(line);
    totalChars += line.length + 1;
  }
  return lines.join("\n");
}

export function buildUiTreeDigest(nodes: UiNode[]): string {
  if (!nodes.length) return "";
  const head = nodes
    .slice(0, 24)
    .map(
      (n) =>
        `${n.className}:${n.text || n.contentDesc || n.descendantText || ""}:${n.normCenter.nx},${n.normCenter.ny}`,
    )
    .join("|");
  return `${nodes.length}#${head}`;
}
