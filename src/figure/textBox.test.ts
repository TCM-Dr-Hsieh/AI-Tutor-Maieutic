// @vitest-environment jsdom
/**
 * 圖案視窗的文字（SPEC §11，2026-11-25）：方框（框線用文字的顏色、可以加底色）存進 SVG 與 Fabric 的資料、再打開照樣有；
 * 拖拉縮放換算回字級；舊圖的文字換成 WbText；AI 的 draw_figure 也能加方框。
 */
import { describe, expect, it } from "vitest";
import { ActiveSelection, Canvas, IText } from "fabric";
import { bakeTextScale, bakeTextScaleOnResize, clampTextSize, setTextSize, sharedTextBox, sharedTextSize, upgradeTextObjects, WbText } from "./textBox";
import { renderFigure } from "./dsl";

function canvas() {
  return new Canvas(document.createElement("canvas"), { width: 400, height: 300 });
}

describe("文字的方框", () => {
  it("存成的 SVG 有方框：框線用文字的顏色、底色、內距跟著字級", () => {
    const t = new WbText("光合作用", { left: 100, top: 100, fontSize: 30, fill: "#dc2626", box: true, boxFill: "#fef3c7" });
    const svg = t.toSVG();
    const rect = /<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="#fef3c7" stroke="#dc2626" stroke-width="(\d+)" \/>/.exec(svg);
    expect(rect).not.toBeNull();
    const pad = Math.round(30 * 0.3);
    expect(Number(rect![3])).toBeCloseTo(t.width + pad * 2, 1);
    expect(Number(rect![4])).toBeCloseTo(t.height + pad * 2, 1);
    expect(rect![5]).toBe("3"); // 30 / 12 四捨五入
    // 方框在文字前面（畫在底下）
    expect(svg.indexOf("<rect")).toBeLessThan(svg.indexOf("<text"));
  });

  it("只有底色沒有框線、或都沒有時：SVG 照樣（沒有方框就沒有 rect）", () => {
    expect(new WbText("A", { boxFill: "#dbeafe" }).toSVG()).toMatch(/<rect [^>]*fill="#dbeafe" stroke="none"/);
    expect(new WbText("A", {}).toSVG()).not.toContain("<rect");
  });

  it("方框存進 Fabric 的資料，再打開照樣有（WbText）", async () => {
    const c = canvas();
    c.add(new WbText("標註", { left: 10, top: 10, fontSize: 20, box: true, boxFill: "#dcfce7" }));
    const json = c.toObject(["wbData"]);
    const c2 = canvas();
    await c2.loadFromJSON(json);
    const t = c2.getObjects()[0] as WbText;
    expect(t).toBeInstanceOf(WbText);
    expect([t.box, t.boxFill, t.fontSize]).toEqual([true, "#dcfce7", 20]);
  });

  it("選取框包含方框（框線的地方點得到）", () => {
    const plain = new WbText("文字", { fontSize: 24 });
    const boxed = new WbText("文字", { fontSize: 24, box: true });
    expect(boxed.getBoundingRect().width).toBeGreaterThan(plain.getBoundingRect().width + 10);
  });

  it("只留四個角的把手（等比例縮放，字不會被拉扁）", () => {
    const t = new WbText("文字", {});
    expect([t.isControlVisible("ml"), t.isControlVisible("mr"), t.isControlVisible("mt"), t.isControlVisible("mb")]).toEqual([false, false, false, false]);
    expect(t.isControlVisible("br")).toBe(true);
  });
});

describe("字級", () => {
  it("拖拉縮放放開後：縮放換算回字級，縮放回到 1，中心不動", () => {
    const t = new WbText("文字", { left: 100, top: 100, fontSize: 24, scaleX: 1.5, scaleY: 1.5 });
    const center = t.getCenterPoint();
    expect(bakeTextScale(t)).toBe(true);
    expect([t.fontSize, t.scaleX, t.scaleY]).toEqual([36, 1, 1]);
    expect(t.getCenterPoint().x).toBeCloseTo(center.x, 0);
    expect(t.getCenterPoint().y).toBeCloseTo(center.y, 0);
    expect(bakeTextScale(t)).toBe(false); // 沒有縮放就不動
  });

  it("多選後改字級：每段文字的中心不動（複查：用畫布座標的中心會讓文字在多選裡跑掉，取消選取、重做後也偏）", () => {
    const c = canvas();
    const a = new WbText("甲乙丙", { left: 100, top: 100, fontSize: 24 });
    const b = new WbText("丁戊己", { left: 300, top: 250, fontSize: 24 });
    c.add(a, b);
    const sel = new ActiveSelection([a, b], { canvas: c });
    c.setActiveObject(sel);
    const centers = () => [a, b].map((t) => t.getCenterPoint()).map((p) => [Math.round(p.x), Math.round(p.y)]);
    const before = centers();
    for (const t of [a, b]) setTextSize(t, 32);
    sel.triggerLayout();
    expect(centers()).toEqual(before);
    expect([a.fontSize, b.fontSize]).toEqual([32, 32]);
    c.discardActiveObject();
    expect(centers()).toEqual(before);
    // 多選一起縮放：取消選取時換算回字級，中心也不動
    const sel2 = new ActiveSelection([a, b], { canvas: c });
    c.setActiveObject(sel2);
    sel2.set({ scaleX: 1.5, scaleY: 1.5 });
    const scaled = centers();
    c.discardActiveObject();
    for (const t of [a, b]) bakeTextScale(t);
    expect(centers()).toEqual(scaled);
    expect([a.fontSize, b.fontSize]).toEqual([48, 48]);
  });

  it("多選一起縮放後（還選著）改字級：看到的就是選的字級，取消選取後也是（第二輪複查：群組的倍率又套在新字級上）", () => {
    const c = canvas();
    const a = new WbText("甲乙丙", { left: 100, top: 100, fontSize: 24 });
    const b = new WbText("丁戊己", { left: 300, top: 250, fontSize: 24 });
    c.add(a, b);
    const sel = new ActiveSelection([a, b], { canvas: c });
    c.setActiveObject(sel);
    sel.set({ scaleX: 1.5, scaleY: 1.5 });
    sel.setCoords();
    expect(sharedTextSize([a, b])).toBe(36); // 看到的字級：24 × 1.5
    const centers = () => [a, b].map((t) => t.getCenterPoint()).map((p) => [Math.round(p.x), Math.round(p.y)]);
    const before = centers();
    for (const t of [a, b]) setTextSize(t, 32);
    sel.triggerLayout();
    expect(sharedTextSize([a, b])).toBe(32);
    expect(centers()).toEqual(before);
    c.discardActiveObject();
    for (const t of [a, b]) bakeTextScale(t);
    expect([a.fontSize, b.fontSize]).toEqual([32, 32]);
    expect(sharedTextSize([a, b])).toBe(32);
    expect(centers()).toEqual(before);
  });

  it("旋轉過的文字和別的一起橫向拉寬後改字級：每段看到的都是選的字級（第三輪複查：轉 90° 的那段變成 64）", () => {
    const c = canvas();
    const a = new WbText("甲乙丙", { left: 100, top: 100, fontSize: 24, angle: 90 });
    const b = new WbText("丁戊己", { left: 300, top: 250, fontSize: 24 });
    c.add(a, b);
    const sel = new ActiveSelection([a, b], { canvas: c });
    c.setActiveObject(sel);
    sel.set({ scaleX: 2, scaleY: 1 }); // 拉右側的把手
    sel.setCoords();
    // 轉 90° 的那段被拉高（看到的 48），另一段被拉寬（高度不變，看到的 24）：不一樣
    expect(sharedTextSize([a])).toBe(48);
    expect(sharedTextSize([b])).toBe(24);
    expect(sharedTextSize([a, b])).toBeNull();
    const centers = () => [a, b].map((t) => t.getCenterPoint()).map((p) => [Math.round(p.x), Math.round(p.y)]);
    const before = centers();
    for (const t of [a, b]) setTextSize(t, 32);
    sel.triggerLayout();
    expect(sharedTextSize([a, b])).toBe(32);
    expect(centers()).toEqual(before);
    c.discardActiveObject();
    expect(bakeTextScale(a) || bakeTextScale(b)).toBe(false); // 取消選取後縮放已經是 1，不用再換算
    expect([a.fontSize, b.fontSize]).toEqual([32, 32]);
    expect([a.scaleX, a.scaleY, b.scaleX, b.scaleY].map((v) => Math.round(v * 1000) / 1000)).toEqual([1, 1, 1, 1]);
    expect(Math.round(a.angle)).toBe(90);
    expect(centers()).toEqual(before);
  });

  it("舊圖垂直斜切過的文字：看到的字級是自己的，不用換算（第四輪複查：只選取再取消，32 變成 29、外框變窄）", () => {
    const t = new WbText("舊的斜字", { left: 100, top: 100, fontSize: 32, skewY: 25 });
    expect(sharedTextSize([t])).toBe(32);
    expect(bakeTextScale(t)).toBe(false);
    expect([t.fontSize, t.scaleX, t.scaleY, t.skewY]).toEqual([32, 1, 1, 25]);
  });

  it("字級限制在 8～200；選到的文字字級都一樣才顯示", () => {
    expect([clampTextSize(3), clampTextSize(500), clampTextSize(17.4), clampTextSize(Number.NaN)]).toEqual([8, 200, 17, 24]);
    const a = new WbText("a", { fontSize: 24 });
    const b = new WbText("b", { fontSize: 24 });
    const c = new WbText("c", { fontSize: 32, box: true, boxFill: "#ffffff" });
    expect(sharedTextSize([a, b])).toBe(24);
    expect(sharedTextSize([a, c])).toBeNull();
    expect(sharedTextBox([c, a])).toEqual({ box: true, fill: "#ffffff" });
  });
});

describe("什麼時候把縮放換算回字級（只有縮放才換算；第四輪複查）", () => {
  function setup() {
    const c = canvas();
    let changed = 0;
    bakeTextScaleOnResize(c, () => changed++);
    return { c, changed: () => changed };
  }
  /** 看到的樣子：字級與整個變換（四捨五入；-0 當成 0） */
  const look = (objs: WbText[]) => objs.map((o) => [o.fontSize, ...o.calcTransformMatrix().map((v) => Math.round(v * 100) / 100 + 0)]);

  it("只選取再取消、多選再取消（沒有縮放）：舊圖斜切、拉扁過的文字都不動（原本 32 變成 29、外框變窄，又沒有復原步驟）", () => {
    const { c, changed } = setup();
    const skewed = new WbText("舊的斜字", { left: 100, top: 100, fontSize: 32, skewY: 25 });
    const squashed = new WbText("舊的扁字", { left: 250, top: 200, fontSize: 32, scaleX: 2, scaleY: 1 });
    c.add(skewed, squashed);
    const before = look([skewed, squashed]);
    for (const o of [skewed, squashed]) {
      c.setActiveObject(o);
      c.discardActiveObject();
    }
    expect(look([skewed, squashed])).toEqual(before);
    c.setActiveObject(new ActiveSelection([skewed, squashed], { canvas: c }));
    expect(sharedTextSize([skewed])).toBe(32); // 多選時顯示的字級也是自己的（不是 29）
    c.discardActiveObject();
    expect(look([skewed, squashed])).toEqual(before);
    expect(changed()).toBe(0);
  });

  it("移動、旋轉、打字完不換算；拖拉縮放放開才換算", () => {
    const { c, changed } = setup();
    const t = new WbText("文字", { left: 100, top: 100, fontSize: 24, scaleX: 1.5, scaleY: 1.5 });
    c.add(t);
    for (const action of ["drag", "rotate", undefined]) c.fire("object:modified", { target: t, action } as never);
    expect([t.fontSize, t.scaleX, changed()]).toEqual([24, 1.5, 0]);
    c.fire("object:modified", { target: t, action: "scale" } as never);
    expect([t.fontSize, t.scaleX, t.scaleY, changed()]).toEqual([36, 1, 1, 1]);
  });

  it("多選一起縮放過：取消選取時換算", () => {
    const { c, changed } = setup();
    const a = new WbText("甲", { left: 100, top: 100, fontSize: 24 });
    const b = new WbText("乙", { left: 300, top: 250, fontSize: 24 });
    c.add(a, b);
    const sel = new ActiveSelection([a, b], { canvas: c });
    c.setActiveObject(sel);
    sel.set({ scaleX: 1.5, scaleY: 1.5 });
    c.discardActiveObject();
    expect([a.fontSize, b.fontSize, a.scaleX, b.scaleY, changed()]).toEqual([36, 36, 1, 1, 1]);
    // 換算過一次就清掉：之後只選取再取消不再換算
    c.setActiveObject(a);
    c.discardActiveObject();
    expect(changed()).toBe(1);
  });
});

describe("舊圖的文字", () => {
  it("打開時 IText 換成 WbText（群組裡的也換），才能加方框", async () => {
    const c = canvas();
    c.add(new IText("舊的字", { left: 5, top: 5, fontSize: 18 }));
    const json = upgradeTextObjects(c.toObject(["wbData"]));
    const c2 = canvas();
    await c2.loadFromJSON(json);
    const t = c2.getObjects()[0];
    expect(t).toBeInstanceOf(WbText);
    expect((t as WbText).text).toBe("舊的字");
    expect(upgradeTextObjects({ objects: [{ type: "Group", objects: [{ type: "IText" }] }] })).toEqual({ objects: [{ type: "Group", objects: [{ type: "WbText" }] }] });
  });
});

describe("AI 的 draw_figure 也能加方框（和人用的工具對等）", () => {
  it("text 的 box、boxFill：方框畫在文字底下，框線用文字的顏色", () => {
    const r = renderFigure({
      width: 300,
      height: 160,
      elements: [
        { type: "text", at: [150, 40], text: "光合作用", size: 24, box: true, boxFill: "#fef3c7", style: { color: "#dc2626" } },
        { type: "text", at: [150, 100], text: "面積 $\\frac{a}{b}$", size: 18, box: true },
        { type: "text", at: [150, 140], text: "沒有方框", size: 18 },
      ],
    } as never) as { svg: string; warnings?: string[] };
    expect(r.warnings ?? []).toEqual([]);
    const boxes = r.svg.match(/<rect [^>]*stroke-width="\d+" \/>/g) ?? [];
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toMatch(/fill="#fef3c7" stroke="#dc2626" stroke-width="2"/);
    expect(boxes[1]).toMatch(/fill="none" stroke="#1f2937"/);
    expect(r.svg.indexOf(boxes[0]!)).toBeLessThan(r.svg.indexOf("光合作用"));
  });
});
