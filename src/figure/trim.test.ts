import { describe, expect, it } from "vitest";
import { contentBox } from "./trim";

/** w×h 的白色畫布，在指定的像素塗上深色 */
function canvas(w: number, h: number, ink: Array<[number, number]>, rgba: [number, number, number, number] = [30, 30, 30, 255]) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (const [x, y] of ink) data.set(rgba, (y * w + x) * 4);
  return data;
}

describe("存檔時裁掉空白邊", () => {
  it("找出內容範圍，加上留白", () => {
    const d = canvas(200, 100, [
      [50, 20],
      [120, 60],
    ]);
    expect(contentBox(d, 200, 100, { margin: 10 })).toEqual({ x: 40, y: 10, width: 91, height: 61 });
  });

  it("留白不超出畫布", () => {
    const d = canvas(100, 80, [
      [2, 3],
      [97, 78],
    ]);
    expect(contentBox(d, 100, 80, { margin: 12 })).toEqual({ x: 0, y: 0, width: 100, height: 80 });
  });

  it("高解析度：像素換算回畫布單位", () => {
    // 畫布 100×50，畫成 200×100 像素；內容在像素 (40,20)～(119,59) = 畫布 (20,10)～(60,30)
    const ink: Array<[number, number]> = [];
    for (let x = 40; x < 120; x++) ink.push([x, 20], [x, 59]);
    expect(contentBox(canvas(200, 100, ink), 200, 100, { scale: 2, margin: 5 })).toEqual({ x: 15, y: 5, width: 50, height: 30 });
  });

  it("全白或全透明就是沒有內容；淺色填色也算內容", () => {
    expect(contentBox(canvas(50, 50, []), 50, 50)).toBeNull();
    const clear = new Uint8ClampedArray(50 * 50 * 4); // 全透明
    expect(contentBox(clear, 50, 50)).toBeNull();
    const light = canvas(50, 50, [[25, 25]], [254, 243, 199, 255]); // #fef3c7
    expect(contentBox(light, 50, 50, { margin: 0, minSize: 1 })).toEqual({ x: 25, y: 25, width: 1, height: 1 });
  });

  it("太小的內容至少留最小範圍，置中", () => {
    expect(contentBox(canvas(200, 200, [[100, 100]]), 200, 200, { margin: 0, minSize: 24 })).toEqual({ x: 89, y: 89, width: 24, height: 24 });
  });
});
