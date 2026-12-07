import type { UiNode } from "./ui-tree";

/**
 * 「评论宏」：首次由模型完成「点输入框 → 选图 → 确认 → 发送」后，记录每一步点击的控件特征；
 * 之后同一流程直接按控件树回放，不再逐步调用模型（模型调用占总耗时 60%+）。
 * 回放时任何一步匹配失败都会回退到模型接管。
 */
export interface MacroStep {
  cls: string;
  rid: string;
  text: string;
  desc: string;
  nx: number;
  ny: number;
  w: number;
  h: number;
}

/** 数字归一化，使「完成(1)」「完成(2)」视作同一个按钮。 */
function normLabel(s: string): string {
  return (s ?? "").replace(/\d+/g, "#").trim();
}

export const COMMENT_INPUT_RE = /说点什么|留下你的想法|写评论|添加评论|发表评论|输入评论|发条友善/;

export function isCommentInputNode(node: UiNode | undefined): boolean {
  if (!node) return false;
  const label = `${node.text} ${node.contentDesc} ${node.descendantText ?? ""}`;
  return COMMENT_INPUT_RE.test(label);
}

export function describeMacroStep(node: UiNode, screenW: number, screenH: number): MacroStep {
  return {
    cls: node.className,
    rid: node.resourceId,
    text: normLabel(node.text),
    desc: normLabel(node.contentDesc),
    nx: node.center.x / Math.max(1, screenW),
    ny: node.center.y / Math.max(1, screenH),
    w: node.bounds.x2 - node.bounds.x1,
    h: node.bounds.y2 - node.bounds.y1,
  };
}

/** 判断是否为图片网格（>= 6 个同类同尺寸的无文字节点）时，返回应点击的「第一张」。 */
const GRID_MIN = 6;

export function findMacroNode(
  step: MacroStep,
  nodes: UiNode[],
  screenW: number,
  screenH: number,
): UiNode | null {
  const sameKind = nodes.filter(
    (n) =>
      n.className === step.cls &&
      n.resourceId === step.rid &&
      normLabel(n.text) === step.text &&
      normLabel(n.contentDesc) === step.desc,
  );
  if (!sameKind.length) return null;

  const dist = (n: UiNode) =>
    Math.hypot(n.center.x / Math.max(1, screenW) - step.nx, n.center.y / Math.max(1, screenH) - step.ny);

  const unlabeled = !step.text && !step.desc;
  if (unlabeled) {
    const sized = sameKind.filter(
      (n) =>
        Math.abs(n.bounds.x2 - n.bounds.x1 - step.w) <= step.w * 0.15 &&
        Math.abs(n.bounds.y2 - n.bounds.y1 - step.h) <= step.h * 0.15,
    );
    if (sized.length >= GRID_MIN) {
      const rowTol = Math.max(1, step.h / 2);
      return [...sized].sort((a, b) => {
        const ra = Math.round(a.bounds.y1 / rowTol);
        const rb = Math.round(b.bounds.y1 / rowTol);
        return ra !== rb ? ra - rb : a.bounds.x1 - b.bounds.x1;
      })[0]!;
    }
    const near = [...sized].sort((a, b) => dist(a) - dist(b))[0];
    return near && dist(near) <= 0.12 ? near : null;
  }
  return [...sameKind].sort((a, b) => dist(a) - dist(b))[0] ?? null;
}
