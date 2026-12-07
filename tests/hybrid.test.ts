import { describe, expect, test } from "bun:test";
import { extractTaskKeywords, hasSearchQuery, isScrollableListPage, mostlyUnlabeled, pickKeywordCard, shouldAttachScreenshot } from "../src/hybrid";
import type { UiNode } from "../src/ui-tree";

function n(id: number, text: string, y1: number, o: Partial<UiNode> = {}): UiNode {
  return {
    id, text, contentDesc: "", resourceId: "", className: "android.widget.TextView",
    clickable: true, longClickable: false, scrollable: false, focusable: false, checked: false,
    bounds: { x1: 50, y1, x2: 500, y2: y1 + 100 }, center: { x: 275, y: y1 + 50 },
    normCenter: { nx: 0, ny: 0 }, ...o,
  };
}
const W = 1000, H = 2000;

describe("hybrid rules", () => {
  test("从任务文本提取关键词列表", () => {
    const kws = extractTaskKeywords("搜索精确关键词：实习盖章 / 实习证明 / 三方协议 / 自主实习（若无新帖）");
    expect(kws).toEqual(["实习盖章", "实习证明", "三方协议", "自主实习"]);
  });

  test("预筛：命中、非广告、未处理、跳过搜索框与顶部区域", () => {
    const kws = ["实习盖章", "三方协议"];
    const nodes = [
      n(1, "实习盖章", 120, { className: "android.widget.EditText" }),
      n(2, "实习盖章", 300),
      n(3, "实习盖章怎么办？公司不给盖章太难了", 500),
      n(4, "三方协议没签就实习了广告 立即咨询", 700),
      n(5, "三方协议到底要不要签，求助各位学长", 900),
    ];
    expect(pickKeywordCard(nodes, kws, W, H, [])?.id).toBe(3);
    expect(pickKeywordCard(nodes, kws, W, H, ["实习盖章怎么办？公司不给盖章太难了"])?.id).toBe(5);
    expect(pickKeywordCard(nodes.slice(0, 2), kws, W, H, [])).toBeNull();
  });

  test("搜索栏含关键词才算搜索结果页", () => {
    const bar = n(1, "实习盖章", 100, { className: "android.widget.EditText" });
    expect(hasSearchQuery([bar, n(2, "别的", 400)], ["实习盖章"], H)).toBe(true);
    expect(hasSearchQuery([n(2, "实习盖章怎么办", 600)], ["实习盖章"], H)).toBe(false);
  });

  test("列表页识别与截图判定", () => {
    const many = Array.from({ length: 9 }, (_, i) => n(i + 1, "x", 100 + i * 50));
    many.push(n(99, "", 200, { scrollable: true, bounds: { x1: 0, y1: 200, x2: 1000, y2: 1800 } }));
    expect(isScrollableListPage(many, W, H)).toBe(true);
    expect(isScrollableListPage(many.slice(0, 3), W, H)).toBe(false);
    const base = { hybrid: true, nodeCount: 20, lastTapFailed: false, lastStepFailed: false, stepsSinceImage: 1, isFirstStepOfRound: false };
    expect(shouldAttachScreenshot(base)).toBe(false);
    expect(shouldAttachScreenshot({ ...base, lastTapFailed: true })).toBe(true);
    expect(shouldAttachScreenshot({ ...base, stepsSinceImage: 5 })).toBe(true);
    expect(shouldAttachScreenshot({ ...base, hybrid: false })).toBe(true);
    expect(shouldAttachScreenshot({ ...base, needVision: true })).toBe(true);
    expect(mostlyUnlabeled([n(1, "", 100), n(2, "", 200), n(3, "", 300), n(4, "发送", 400)])).toBe(true);
    expect(mostlyUnlabeled([n(1, "A", 100), n(2, "B", 200), n(3, "C", 300), n(4, "", 400)])).toBe(false);
  });
});
