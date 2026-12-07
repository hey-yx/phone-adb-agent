import { describe, expect, test } from "bun:test";
import { describeMacroStep, findMacroNode } from "../src/comment-macro";
import type { UiNode } from "../src/ui-tree";

const W = 1000;
const H = 2000;
function node(id: number, x1: number, y1: number, x2: number, y2: number, o: Partial<UiNode> = {}): UiNode {
  return {
    id, text: "", contentDesc: "", resourceId: "r/x", className: "android.widget.ImageView",
    clickable: true, longClickable: false, scrollable: false, focusable: true, checked: false,
    bounds: { x1, y1, x2, y2 },
    center: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
    normCenter: { nx: 0, ny: 0 },
    ...o,
  };
}

describe("comment macro", () => {
  test("相册网格始终选第一张（左上）", () => {
    const grid: UiNode[] = [];
    for (let i = 0; i < 12; i++) grid.push(node(i + 1, (i % 3) * 300, 400 + Math.floor(i / 3) * 300, (i % 3) * 300 + 290, 400 + Math.floor(i / 3) * 300 + 290));
    const step = describeMacroStep(grid[4]!, W, H); // 录制时点的是别的格子
    expect(findMacroNode(step, grid, W, H)?.id).toBe(1);
  });

  test("带文字按钮按数字归一化匹配", () => {
    const rec = node(1, 800, 1800, 950, 1900, { text: "完成(1)", resourceId: "r/done", className: "android.widget.TextView" });
    const cur = node(9, 800, 1800, 950, 1900, { text: "完成(2)", resourceId: "r/done", className: "android.widget.TextView" });
    expect(findMacroNode(describeMacroStep(rec, W, H), [cur], W, H)?.id).toBe(9);
  });

  test("无匹配返回 null；无文字工具栏图标距离过远不点", () => {
    const rec = node(1, 100, 1500, 200, 1600);
    const far = node(2, 800, 100, 900, 200);
    expect(findMacroNode(describeMacroStep(rec, W, H), [far], W, H)).toBeNull();
    expect(findMacroNode(describeMacroStep(rec, W, H), [], W, H)).toBeNull();
  });
});
