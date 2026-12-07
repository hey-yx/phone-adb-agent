import sharp from "sharp";

/**
 * 在手机相册截图里按「参考图」定位目标缩略图（纯算法，不调用模型）。
 * 缩略图一般是居中裁成方形，所以把参考图也居中裁方，缩放到候选格宽后做零均值归一化互相关。
 */
export interface LocatedImage {
  /** 命中格子在原始截图坐标系下的矩形 */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
}

const WORK_W = 200;

interface Gray {
  data: Uint8Array;
  w: number;
  h: number;
}

async function toGray(input: Buffer, width: number, square = false): Promise<Gray> {
  let img = sharp(input).removeAlpha();
  if (square) img = img.resize(width, width, { fit: "cover", position: "centre" });
  else img = img.resize({ width });
  const { data, info } = await img.greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), w: info.width, h: info.height };
}

function zncc(hay: Gray, tpl: Gray, ox: number, oy: number, tplMean: number, tplNorm: number): number {
  const n = tpl.w * tpl.h;
  let sum = 0;
  for (let y = 0; y < tpl.h; y++) {
    const row = (oy + y) * hay.w + ox;
    for (let x = 0; x < tpl.w; x++) sum += hay.data[row + x]!;
  }
  const mean = sum / n;
  let num = 0;
  let den = 0;
  for (let y = 0; y < tpl.h; y++) {
    const row = (oy + y) * hay.w + ox;
    const trow = y * tpl.w;
    for (let x = 0; x < tpl.w; x++) {
      const a = hay.data[row + x]! - mean;
      const b = tpl.data[trow + x]! - tplMean;
      num += a * b;
      den += a * a;
    }
  }
  const d = Math.sqrt(den) * tplNorm;
  return d > 1e-6 ? num / d : 0;
}

/**
 * @param columns 相册网格可能的列数（用来推测格子大小），默认尝试 3 和 4 列
 */
export async function locateTemplate(
  screenshot: Buffer,
  reference: Buffer,
  columns: number[] = [3, 4],
  minScore = 0.55,
): Promise<LocatedImage | null> {
  const hay = await toGray(screenshot, WORK_W);
  const meta = await sharp(screenshot).metadata();
  const fullW = meta.width ?? WORK_W;
  const scale = fullW / WORK_W;
  let best: LocatedImage | null = null;

  for (const cols of columns) {
    const cell = Math.round(WORK_W / cols) - 1;
    if (cell < 16 || cell > hay.h) continue;
    const tpl = await toGray(reference, cell, true);
    const n = tpl.w * tpl.h;
    let tsum = 0;
    for (let i = 0; i < n; i++) tsum += tpl.data[i]!;
    const tplMean = tsum / n;
    let tv = 0;
    for (let i = 0; i < n; i++) tv += (tpl.data[i]! - tplMean) ** 2;
    const tplNorm = Math.sqrt(tv);
    if (tplNorm < 1e-6) continue;

    for (let oy = 0; oy + cell <= hay.h; oy += 2) {
      for (let ox = 0; ox + cell <= hay.w; ox += 2) {
        const s = zncc(hay, tpl, ox, oy, tplMean, tplNorm);
        if (!best || s > best.score) {
          best = {
            x1: Math.round(ox * scale),
            y1: Math.round(oy * scale),
            x2: Math.round((ox + cell) * scale),
            y2: Math.round((oy + cell) * scale),
            score: s,
          };
        }
      }
    }
  }
  return best && best.score >= minScore ? best : null;
}
