import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { locateTemplate } from "../src/image-locate";

describe("image locate", () => {
  test("在多格模拟相册截图里准确定位目标缩略图", async () => {
    const W = 490;
    const H = 1080;
    const cell = 160;
    // 生成一个有明显特征图案的参考图（左上黑、右下白 + 斜条）
    const refBuf = await sharp({
      create: {
        width: 120,
        height: 120,
        channels: 3,
        background: { r: 240, g: 240, b: 240 },
      },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 60, height: 60, channels: 3, background: { r: 20, g: 20, b: 20 } },
          })
            .png()
            .toBuffer(),
          top: 0,
          left: 0,
        },
        {
          input: await sharp({
            create: { width: 50, height: 30, channels: 3, background: { r: 40, g: 180, b: 90 } },
          })
            .png()
            .toBuffer(),
          top: 75,
          left: 60,
        },
      ])
      .png()
      .toBuffer();

    const resizedRef = await sharp(refBuf).resize(cell, cell).png().toBuffer();
    const distractor = await sharp({
      create: { width: cell, height: cell, channels: 3, background: { r: 120, g: 130, b: 140 } },
    })
      .png()
      .toBuffer();

    // 放到第 2 行第 2 列 (x=165, y=420)
    const screenBuf = await sharp({
      create: { width: W, height: H, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .composite([
        { input: distractor, left: 2, top: 250 },
        { input: distractor, left: 165, top: 250 },
        { input: distractor, left: 328, top: 250 },
        { input: distractor, left: 2, top: 420 },
        { input: resizedRef, left: 165, top: 420 },
        { input: distractor, left: 328, top: 420 },
      ])
      .png()
      .toBuffer();

    const hit = await locateTemplate(screenBuf, refBuf, [3]);
    expect(hit).not.toBeNull();
    expect(hit!.score).toBeGreaterThan(0.8);
    // 命中矩形中心应落在 (165, 420) ~ (325, 580) 格内
    const cx = (hit!.x1 + hit!.x2) / 2;
    const cy = (hit!.y1 + hit!.y2) / 2;
    expect(cx).toBeGreaterThan(160);
    expect(cx).toBeLessThan(330);
    expect(cy).toBeGreaterThan(415);
    expect(cy).toBeLessThan(585);
  });

  test("空白或完全不匹配的截图返回 null", async () => {
    const refBuf = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 30, g: 30, b: 30 } },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 50, height: 50, channels: 3, background: { r: 230, g: 230, b: 230 } },
          })
            .png()
            .toBuffer(),
          top: 0,
          left: 0,
        },
      ])
      .png()
      .toBuffer();

    const plainBuf = await sharp({
      create: { width: 490, height: 1080, channels: 3, background: { r: 200, g: 200, b: 200 } },
    })
      .png()
      .toBuffer();

    const hit = await locateTemplate(plainBuf, refBuf, [3, 4]);
    expect(hit).toBeNull();
  });
});
