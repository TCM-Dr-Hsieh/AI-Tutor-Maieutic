// @vitest-environment jsdom
/**
 * SVG 動畫（SPEC §11.3；2026-11-21 決定）：agent 在 draw_figure 的 spec 加上 animation，
 * 座標、長度、角度寫成時間 t 的式子，程式算出每一格、換成 SMIL。白板內嵌播放（⏸、⟲），
 * Markdown／Obsidian 保留 SVG，PDF 與 AI 看的是四格並排。
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderFigure, type FigureSpec } from "./dsl";
import {
  ANIM_LIMITS,
  animationSettings,
  figureAnimationSeconds,
  frameStrip,
  isAnimatedFigure,
  opacityAt,
  renderAnimatedFigure,
  specAt,
  stillFigureSvg,
} from "./animate";
import { animationControls, inlineAnimation } from "./animPlayer";
import { readFigureMeta, stripFigureMeta, wrapFigure } from "./svgFile";
import { stripFrames } from "./testing";
import { executeTool, MAX_ANIM_CALLS, type TurnState, type WhiteboardHost } from "../agent/tools";
import { transformNote, type ExportRenderer } from "../export/markdown";
import { buildPrintRoot } from "../export/print";
import type { CollectedAttempt } from "../export/run";
import { emptyAttempt } from "../session/attempts";

/** 測試用的 spec：數字欄位可以是式子字串（型別上 FigureSpec 只收數字） */
const spec = (s: unknown) => s as FigureSpec;

const SHM = spec({
  animation: { duration: 4, params: { A: 2, w: 1.5708 } },
  view: { xMin: -3, xMax: 3, yMin: -1.5, yMax: 1.5 },
  elements: [
    { type: "point", at: ["A*cos(w*t)", 0], name: "P", label: "$m$" },
    { type: "segment", from: [-3, 0], to: "P", style: { dashed: true } },
    { type: "text", at: [0, 1.1], text: "簡諧運動", show: [1], flash: [2] },
  ],
});

const settings = (s: FigureSpec) => animationSettings(s, []);
const wellFormed = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml").getElementsByTagName("parsererror").length === 0;
const valuesOf = (svg: string, attr: string) => [...svg.matchAll(new RegExp(`<animate attributeName="${attr}" values="([^"]*)"`, "g"))].map((m) => m[1].split(";"));

describe("specAt：某一個時間的 spec", () => {
  it("座標陣列裡的字串是式子（可以用 t 與 params）；整個座標是字串時是點的名稱", () => {
    const s = settings(SHM);
    const at1 = specAt(SHM, 1, s);
    const p = at1.elements[0] as { at: number[] };
    expect(p.at[0]).toBeCloseTo(2 * Math.cos(1.5708), 6);
    expect(p.at[1]).toBe(0);
    expect((at1.elements[1] as { to: unknown }).to).toBe("P");
    // 原本的 spec 不變
    expect((SHM.elements[0] as unknown as { at: unknown[] }).at[0]).toBe("A*cos(w*t)");
  });

  it("直線的 through 是兩個點（名稱不變）；射線的 through 是一個點；多邊形的每個點", () => {
    const sp = spec({
      animation: { duration: 2 },
      elements: [
        { type: "point", at: [0, 0], name: "A" },
        { type: "line", through: ["A", ["t", 1]] },
        { type: "ray", from: "A", through: ["2*t", "t"] },
        { type: "polygon", points: ["A", [1, "t"], [2, 0]] },
      ],
    });
    const e = specAt(sp, 1.5, settings(sp)).elements as unknown as Array<Record<string, unknown>>;
    expect(e[1].through).toEqual(["A", [1.5, 1]]);
    expect(e[2].through).toEqual([3, 1.5]);
    expect(e[3].points).toEqual(["A", [1, 1.5], [2, 0]]);
  });

  it("半徑、arc 的 start/end、文字大小、style 的寬度與透明度可以寫式子", () => {
    const sp = spec({
      animation: { duration: 2 },
      elements: [
        { type: "circle", center: [0, 0], radius: "1+t", style: { width: "1+t", opacity: "t/2" } },
        { type: "arc", center: [0, 0], radius: 1, start: 0, end: "90*t" },
        { type: "text", at: [0, 0], text: "A", size: "10+t" },
      ],
    });
    const e = specAt(sp, 1, settings(sp)).elements as unknown as Array<Record<string, unknown>>;
    expect(e[0].radius).toBe(2);
    expect(e[0].style).toEqual({ width: 2, opacity: 0.5 });
    expect(e[1].end).toBe(90);
    expect(e[2].size).toBe(11);
  });

  it("範圍 [0, \"t\"] 在 t = 0 時不會退回預設範圍（畫出整條曲線）：改成很小的範圍", () => {
    const sp = spec({ animation: { duration: 2 }, elements: [{ type: "parametric", x: "t", y: "t^2", t: [0, "t"] }] });
    const r0 = (specAt(sp, 0, settings(sp)).elements[0] as unknown as { t: number[] }).t;
    expect(r0[0]).toBe(0);
    expect(r0[1]).toBeGreaterThan(0);
    expect(r0[1]).toBeLessThan(1e-3);
    expect((specAt(sp, 1.5, settings(sp)).elements[0] as unknown as { t: number[] }).t).toEqual([0, 1.5]);
  });

  it("參數式的 x、y 不改（t 是曲線自己的參數）；會動的曲線預設取樣 120 點，不動的不改", () => {
    const sp = spec({
      animation: { duration: 2 },
      elements: [
        { type: "parametric", x: "cos(t)", y: "sin(t)", t: [0, "t"] },
        { type: "parametric", x: "cos(t)", y: "sin(t)", t: [0, 6] },
        { type: "function", expr: "sin(x - t)" },
        { type: "function", expr: "x^2" },
      ],
    });
    const e = specAt(sp, 1, settings(sp)).elements as unknown as Array<Record<string, unknown>>;
    expect(e[0].x).toBe("cos(t)");
    expect(e[0].samples).toBe(120);
    expect(e[1].samples).toBeUndefined();
    expect(e[2].samples).toBe(120);
    expect(e[3].samples).toBeUndefined();
  });

  it("式子錯了：警告一次（同一個式子每一格都錯也只說一次），那個元素畫不出來", () => {
    const sp = spec({ animation: { duration: 1 }, view: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 }, elements: [{ type: "point", at: ["foo(t", 0] }] });
    const r = renderAnimatedFigure(sp);
    const parse = r.warnings.filter((w) => w.includes("foo(t"));
    expect(parse).toHaveLength(1);
    expect(parse[0]).toContain("無法解析");
  });
});

describe("renderFigure 的新選項不影響原本的圖", () => {
  const plain: FigureSpec = {
    axes: { x: true, y: true },
    elements: [
      { type: "point", at: [1, 2], name: "A", label: "A" },
      { type: "function", expr: "x^2", label: "$y=x^2$" },
    ],
  };

  it("沒給選項時輸出完全一樣、沒有分組；scope 是空的也一樣", () => {
    const a = renderFigure(plain);
    expect(renderFigure(plain, {}).svg).toBe(a.svg);
    expect(renderFigure(plain, { scope: {} }).svg).toBe(a.svg);
    expect(a.svg).not.toContain("data-el");
  });

  it("groupElements：每個元素一組圖形、一組標籤（沒畫出東西也留一組）", () => {
    const r = renderFigure({ ...plain, elements: [...plain.elements, { type: "point", at: "不存在" }] }, { groupElements: true });
    expect(r.svg.match(/<g data-el="\d+">/g)).toHaveLength(3);
    expect(r.svg.match(/<g data-el-label="\d+">/g)).toHaveLength(3);
    expect(wellFormed(r.svg)).toBe(true);
  });

  it("scope：函數、方程式裡可以用額外的變數；參數式自己的 t 優先，動畫時間在那裡叫 time", () => {
    const fn = (t: number) => renderFigure({ view: { xMin: 0, xMax: 4, yMin: -2, yMax: 2 }, elements: [{ type: "function", expr: "sin(x - t)" }] }, { scope: { t, time: t } }).svg;
    expect(fn(0)).not.toBe(fn(1));
    const par = (scope: Record<string, number>) =>
      renderFigure({ view: { xMin: -3, xMax: 3, yMin: -3, yMax: 3 }, elements: [{ type: "parametric", x: "cos(t) + time", y: "sin(t)", t: [0, 6] }] }, { scope }).svg;
    // t 被曲線參數蓋過去，只有 time 會影響
    expect(par({ t: 0, time: 0 })).toBe(par({ t: 5, time: 0 }));
    expect(par({ t: 0, time: 0 })).not.toBe(par({ t: 0, time: 1 }));
  });

  it("viewOnly：只算範圍，回傳實際用的 view", () => {
    const r = renderFigure({ elements: [{ type: "point", at: [10, 0] }] }, { viewOnly: true });
    expect(r.svg).toBe("");
    expect(r.view.xMax).toBeGreaterThan(10);
    expect(renderFigure(plain).view).toBeTruthy();
  });
});

describe("renderAnimatedFigure", () => {
  it("簡諧運動：點的 cx 線性補間（不是逐格），一輪 4 秒、重複播放，根節點標記 data-wb-anim", () => {
    const r = renderAnimatedFigure(SHM, { budgetMs: Infinity }); // 格數照預設的算（不照實際花的時間減格：第 23 輪審查）
    expect(r.flipbook).toEqual([]);
    expect(r.wholeFlipbook).toBe(false);
    expect(r.svg).toMatch(/^<svg data-wb-anim="4"/);
    const cx = valuesOf(r.svg, "cx");
    expect(cx.length).toBeGreaterThan(0);
    expect(r.svg).toMatch(/<animate attributeName="cx" values="[^"]+" dur="4s" repeatCount="indefinite"\/>/);
    // 第一格在右端（A cos 0 = 2）、半輪在左端
    const xs = cx[0].map(Number);
    expect(xs[0]).toBeGreaterThan(xs[Math.floor(xs.length / 2)]);
    expect(r.frames).toBe(100); // 4 秒 × 24 格 = 96，取最接近的 1,000,000 的因數（第 20 輪起）
    expect(wellFormed(r.svg)).toBe(true);
  });

  it("線性補間時連續相同的值只留頭尾：前半段不動、後半段才動，前半段一直停在原位", () => {
    const sp = spec({ animation: { duration: 2 }, view: { xMin: -1, xMax: 2, yMin: -1, yMax: 1 }, elements: [{ type: "point", at: ["max(0, t - 1)", 0] }] });
    const r = renderAnimatedFigure(sp);
    const m = /<animate attributeName="cx" values="([^"]*)" keyTimes="([^"]*)"/.exec(r.svg)!;
    const values = m[1].split(";");
    const keys = m[2].split(";").map(Number);
    expect(keys[0]).toBe(0);
    expect(keys[1]).toBe(0.5);
    expect(values[1]).toBe(values[0]);
    expect(values[2]).not.toBe(values[0]);
    expect(keys[keys.length - 1]).toBe(1);
  });

  it("不動的元素不加動畫；loop: false 停在最後（fill=freeze）", () => {
    const sp = spec({ animation: { duration: 2, loop: false }, view: { xMin: -1, xMax: 3, yMin: -1, yMax: 1 }, elements: [{ type: "point", at: ["t", 0] }, { type: "segment", from: [0, 0], to: [1, 0] }] });
    const r = renderAnimatedFigure(sp);
    expect(r.svg).toContain('fill="freeze"');
    expect(r.svg).not.toContain("repeatCount");
    const seg = /<g data-el="1">([\s\S]*?)<\/g>/.exec(r.svg)![1];
    expect(seg).not.toContain("<animate");
  });

  it("沒給 view：每一格用同一個範圍，涵蓋整段動畫（點從 x = 0 走到 x = 10）", () => {
    const sp = spec({ animation: { duration: 2 }, elements: [{ type: "point", at: ["5*t", 0] }] });
    const r = renderAnimatedFigure(sp);
    expect(r.view.xMin).toBeLessThan(0);
    expect(r.view.xMax).toBeGreaterThan(10);
    // 範圍固定：坐標軸等底圖沒有動畫，只有點在動
    const cx = valuesOf(r.svg, "cx")[0].map(Number);
    expect(cx[cx.length - 1]).toBeGreaterThan(cx[0]);
  });

  // 第 20 輪起：show 用 display 在那一刻切換，flash 用透明度
  it("show、flash：那一組的 display 動畫（還沒出現時藏起來，第 1 秒剛好出現）和 opacity 動畫（出現後閃兩下）", () => {
    const r = renderAnimatedFigure(SHM);
    const g = /<g data-el-label="2" display="none"><animate attributeName="display" values="([^"]*)" keyTimes="([^"]*)" calcMode="discrete"[^>]*\/><animate attributeName="opacity" values="([^"]*)" keyTimes="([^"]*)"/.exec(r.svg);
    expect(g).not.toBeNull();
    // 第 1 秒（4 秒的 0.25）剛好出現（逐格切換，不是淡入）
    expect(g![1]).toBe("none;inline");
    expect(g![2]).toBe("0;0.25");
    // 第 2 秒閃兩下，最暗 0.15
    const values = g![3].split(";").map(Number);
    const keys = g![4].split(";").map(Number);
    expect(values).toContain(0.15);
    expect(keys[values.indexOf(0.15)]).toBeCloseTo(2.2 / 4);
    // 只有標籤的元素：圖形那一組是空的，不必加動畫
    expect(r.svg).toContain('<g data-el="2">\n</g>');
  });

  it("opacityAt：出現前、消失後是 0；閃爍在 0.2 秒時最暗", () => {
    const tm = { show: [1, 3] as [number, number], flash: [2] };
    expect(opacityAt(tm, 0.5)).toBe(0);
    expect(opacityAt(tm, 1)).toBe(1);
    expect(opacityAt(tm, 2.2)).toBeCloseTo(0.15);
    expect(opacityAt(tm, 2.9)).toBe(1);
    expect(opacityAt(tm, 3)).toBe(0);
    expect(opacityAt(null, 9)).toBe(1);
  });

  it("結構會變的元素（有時畫不出來）改成逐格播放，其他元素照常補間", () => {
    const sp = spec({
      animation: { duration: 4 },
      view: { xMin: -3, xMax: 3, yMin: -3, yMax: 3 },
      elements: [
        { type: "circle", center: [0, 0], radius: "t - 1" },
        { type: "point", at: ["t", 0] },
      ],
    });
    const r = renderAnimatedFigure(sp);
    expect(r.flipbook).toEqual([0]);
    expect(r.warnings.join()).toContain("elements[0]");
    const circle = /<g data-el="0">([\s\S]*?)<g data-el-label="0">/.exec(r.svg)![1];
    expect(circle).toContain('attributeName="visibility"');
    // 4 秒 96 格，逐格播放最多 48 格（每一格的半徑都不同，不會合併）
    const flips = (circle.match(/<g visibility=/g) ?? []).length;
    expect(flips).toBeLessThanOrEqual(ANIM_LIMITS.maxFlipFrames + 1);
    expect(flips).toBeGreaterThan(20);
    // 點仍然是補間
    expect(/<g data-el="1">[\s\S]*?attributeName="cx" values=/.test(r.svg)).toBe(true);
    expect(wellFormed(r.svg)).toBe(true);
  });

  it("數字的骨架不一樣（方程式的曲線段數會變）：逐格切換 calcMode=discrete", () => {
    const sp = spec({ animation: { duration: 2, fps: 6 }, view: { xMin: -4, xMax: 4, yMin: -4, yMax: 4 }, elements: [{ type: "implicit", expr: "x^2 + y^2 = (1 + t)^2" }] });
    const r = renderAnimatedFigure(sp);
    expect(r.svg).toMatch(/<animate attributeName="d" values="[^"]+" keyTimes="[^"]+" calcMode="discrete"/);
    expect(wellFormed(r.svg)).toBe(true);
  });

  it("格數：一輪秒數 × fps，最少 8 格、最多 240 格；每一格太花時間時少取幾格", () => {
    const one = spec({ animation: { duration: 1, fps: 4 }, view: { xMin: 0, xMax: 1, yMin: 0, yMax: 1 }, elements: [{ type: "point", at: ["t", 0] }] });
    expect(renderAnimatedFigure(one).frames).toBe(ANIM_LIMITS.minFrames);
    const long = spec({ ...one, animation: { duration: 30, fps: 60 } });
    expect(renderAnimatedFigure(long, { budgetMs: 1e9 }).frames).toBe(ANIM_LIMITS.maxFrames);
    expect(renderAnimatedFigure(long, { budgetMs: 1e-6 }).frames).toBe(ANIM_LIMITS.minFrames);
  });

  it("動畫設定：秒數、fps 超出範圍改成預設並警告；params 不能用 t、x、pi 等名稱", () => {
    const w: string[] = [];
    const s = animationSettings(spec({ animation: { duration: 99, fps: 1000, params: { t: 1, x: 2, pi: 3, k: 4, bad: "2" } }, elements: [] }), w);
    expect(s.duration).toBe(ANIM_LIMITS.maxDuration);
    expect(s.fps).toBe(ANIM_LIMITS.defaultFps);
    expect(s.params).toEqual({ k: 4 });
    expect(w.length).toBe(6);
    expect(animationSettings(spec({ animation: { duration: -1 }, elements: [] }), []).duration).toBe(4);
  });
});

describe("frameStrip：四格並排（AI 檢查、PDF）", () => {
  it("t = 0、D/4、D/2、3D/4；每一格是獨立的 SVG 文件（id 不用改名）；還沒出現的元素不畫；可以加說明", () => {
    const st = frameStrip(SHM, { note: "動畫（4 秒）：請在 App 或 Obsidian 觀看" });
    expect(st.times).toEqual([0, 1, 2, 3]);
    for (const t of ["t = 0 s", "t = 1 s", "t = 2 s", "t = 3 s"]) expect(st.svg).toContain(t);
    const frames = stripFrames(st.svg);
    expect(frames.length).toBe(4);
    for (const f of frames) {
      expect(f).toContain('id="plot-clip"');
      expect(f).not.toContain("<animate");
      expect(f).not.toContain("data-wb-anim");
      expect(wellFormed(f)).toBe(true);
    }
    // 第一格：文字還沒出現（第 23 輪起看不到的那一組整個拿掉）
    expect(frames[0]).not.toContain('<g data-el-label="2"');
    expect(frames[1]).toContain('<g data-el-label="2"');
    expect(st.svg).toContain("請在 App 或 Obsidian 觀看");
    expect(wellFormed(st.svg)).toBe(true);
  });

  it("和動畫用同一個固定範圍（第 22 輪起照存下來的檔案取樣：第 0 秒點的位置、坐標軸和第 0 格一樣）", () => {
    const sp = spec({ animation: { duration: 2 }, elements: [{ type: "point", at: ["5*t", 0] }] });
    const anim = renderAnimatedFigure(sp);
    const fromStrip = renderFigure({ ...specAt(sp, 0, settings(sp)), view: anim.view }, { groupElements: true, scope: { t: 0, time: 0 } }).svg;
    const first = stripFrames(frameStrip(sp).svg)[0];
    const cx = (s: string) => Number(/<circle cx="([-\d.]+)"/.exec(s)![1]);
    expect(cx(first)).toBeCloseTo(cx(fromStrip), 6);
    const axes = fromStrip.slice(fromStrip.indexOf("<g stroke-linecap"), fromStrip.indexOf('<g data-el="0">'));
    expect(first).toContain(axes);
  });
});

describe("圖檔層級", () => {
  const animatedFile = () => {
    const r = renderAnimatedFigure(SHM);
    return wrapFigure(r.svg, { format: "wb-figure", version: 1, origin: "dsl", caption: "簡諧運動", spec: SHM, createdBy: "agent", createdAt: "x" });
  };

  it("isAnimatedFigure、figureAnimationSeconds：看根節點的 data-wb-anim 或 metadata", () => {
    const file = animatedFile();
    expect(isAnimatedFigure(file)).toBe(true);
    expect(figureAnimationSeconds(file)).toBe(4);
    const metaOnly = wrapFigure(renderFigure({ elements: [{ type: "point", at: [0, 0] }] }).svg, { format: "wb-figure", version: 1, origin: "dsl", spec: SHM, createdBy: "agent", createdAt: "x" });
    expect(isAnimatedFigure(metaOnly)).toBe(true);
    const plain = wrapFigure(renderFigure({ elements: [{ type: "point", at: [0, 0] }] }).svg, { format: "wb-figure", version: 1, origin: "dsl", spec: { elements: [] }, createdBy: "agent", createdAt: "x" });
    expect(isAnimatedFigure(plain)).toBe(false);
    expect(figureAnimationSeconds(plain)).toBeNull();
    expect(isAnimatedFigure(undefined)).toBe(false);
  });

  it("stillFigureSvg：動畫換成四格並排（可加說明），其他圖只拿掉 metadata", () => {
    const file = animatedFile();
    const still = stillFigureSvg(file, { note: true });
    expect(still).toContain("t = 2 s");
    expect(still).toContain("動畫（4 秒）：請在 App 或 Obsidian 觀看");
    expect(stripFrames(still).length).toBe(4);
    for (const f of stripFrames(still)) expect(f).not.toContain("<animate");
    const plain = wrapFigure(renderFigure({ elements: [{ type: "point", at: [0, 0] }] }).svg, { format: "wb-figure", version: 1, origin: "dsl", spec: { elements: [] }, createdBy: "agent", createdAt: "x" });
    expect(stillFigureSvg(plain)).toBe(stripFigureMeta(plain));
  });
});

describe("白板內嵌播放（animPlayer）", () => {
  it("內嵌之前清掉 script、事件屬性、外部連結、foreignObject；id 加前綴、url(#…) 跟著改", () => {
    const bad = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100" data-wb-anim="2" onload="alert(1)">
<defs><clipPath id="plot-clip"><rect width="10" height="10"/></clipPath></defs>
<script>alert(1)</script>
<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>
<a href="https://evil.example"><circle r="3"/></a>
<image href="https://evil.example/x.png"/>
<image href="data:image/png;base64,AAAA"/>
<path d="M0,0 L1,1" clip-path="url(#plot-clip)" onclick="alert(1)"><animate attributeName="href" values="javascript:alert(1)"/></path>
<rect fill="url(https://evil.example/p)"/>
<image href="#a"><animate attributeName="href" values="https://evil.example/y.png"/><set attributeName="onclick" to="x"/></image>
</svg>`;
    const svg = inlineAnimation(bad)!;
    const html = svg.outerHTML;
    expect(html).not.toMatch(/script|foreignObject|onload|onclick|evil\.example|javascript/i);
    expect(svg.querySelectorAll("image")).toHaveLength(3);
    expect(svg.querySelectorAll("image")[1].getAttribute("href")).toMatch(/^data:image\/png/);
    expect(svg.querySelectorAll("animate, set")).toHaveLength(0);
    const id = svg.querySelector("clipPath")!.id;
    expect(id).toMatch(/^wbanim\d+_plot-clip$/);
    expect(svg.querySelector("path")!.getAttribute("clip-path")).toBe(`url(#${id})`);
    // 兩張圖的 id 不會重複
    expect(inlineAnimation(bad)!.querySelector("clipPath")!.id).not.toBe(id);
    // 大小：不超過原本的寬度，依比例
    expect(svg.style.width).toBe("min(100%, 200px)");
    expect(svg.style.aspectRatio).toBe("200 / 100");
  });

  it("大的動畫照原本的大小，只限制不超過欄寬（2026-11-23 拿掉最寬 640、最高 460 的上限）", () => {
    const big = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900"><circle cx="600" cy="450" r="100"><animate attributeName="r" from="100" to="200" dur="2s" repeatCount="indefinite"/></circle></svg>`;
    const svg = inlineAnimation(big)!;
    expect(svg.style.width).toBe("min(100%, 1200px)");
    expect(svg.style.aspectRatio).toBe("1200 / 900");
  });

  it("不是 SVG 回傳 null；metadata 不會留在白板上", () => {
    expect(inlineAnimation("<html><body>x</body></html>")).toBeNull();
    expect(inlineAnimation("<svg")).toBeNull();
    const file = wrapFigure(renderAnimatedFigure(SHM).svg, { format: "wb-figure", version: 1, origin: "dsl", spec: SHM, createdBy: "agent", createdAt: "x" });
    const svg = inlineAnimation(file)!;
    expect(svg.querySelector("metadata")).toBeNull();
    expect(svg.querySelectorAll("animate").length).toBeGreaterThan(0);
  });

  it("⏸ 暫停／▶ 播放、⟲ 從頭播放", () => {
    const svg = inlineAnimation(renderAnimatedFigure(SHM).svg)!;
    const calls: string[] = [];
    // 裡面的 <svg>（公式）也一起控制（第 32 輪）：這裡只記最外層的
    const clocks = [svg, ...Array.from(svg.querySelectorAll("svg"))];
    clocks.forEach((s, k) =>
      Object.assign(s, {
        pauseAnimations: () => k === 0 && calls.push("pause"),
        unpauseAnimations: () => k === 0 && calls.push("unpause"),
        setCurrentTime: (t: number) => k === 0 && calls.push(`seek ${t}`),
      }),
    );
    const bar = animationControls(svg);
    const [toggle, replay] = Array.from(bar.querySelectorAll("button"));
    expect(toggle.textContent).toBe("⏸ 暫停");
    toggle.click();
    expect(toggle.textContent).toBe("▶ 播放");
    toggle.click();
    expect(toggle.textContent).toBe("⏸ 暫停");
    toggle.click();
    replay.click();
    expect(calls).toEqual(["pause", "unpause", "pause", "seek 0", "unpause"]);
    expect(toggle.textContent).toBe("⏸ 暫停");
    // 按鈕不會讓白板的游標移進原始碼
    const outer = vi.fn();
    const wrap = document.createElement("div");
    wrap.addEventListener("click", outer);
    wrap.appendChild(bar);
    replay.click();
    expect(outer).not.toHaveBeenCalled();
  });
});

function memoryHost(): WhiteboardHost & { board: string; figures: Map<string, string>; pngs: string[] } {
  const h = {
    board: "第一行",
    figures: new Map<string, string>(),
    pngs: [] as string[],
    getMarkdown: () => h.board,
    applyAgentEdit(md: string) {
      h.board = md;
    },
    saveFigure(path: string, svg: string) {
      h.figures.set(path, svg);
    },
    getFigure: (path: string) => h.figures.get(path),
    svgToPng: async (svg: string) => {
      h.pngs.push(svg);
      return "data:image/png;base64,AAAA";
    },
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AAAA", width: 100, height: 80 }),
  };
  return h;
}

describe("draw_figure 的動畫", () => {
  it("存成動畫圖檔（metadata 留著 spec 與 animation），回傳四格並排給 AI 檢查", async () => {
    const host = memoryHost();
    const turn: TurnState = { mode: "teach", boardEdits: 0 };
    const r = await executeTool("draw_figure", { spec: SHM, caption: "簡諧運動", insert_before_line: 2 }, host, turn);
    expect(r.ok).toBe(true);
    const [path, svg] = [...host.figures.entries()][0];
    expect(isAnimatedFigure(svg)).toBe(true);
    expect(readFigureMeta(svg)?.spec?.animation?.duration).toBe(4);
    expect(host.board).toContain(path);
    expect(host.pngs).toHaveLength(1);
    expect(host.pngs[0]).toContain("t = 3 s");
    for (const f of stripFrames(host.pngs[0])) expect(f).not.toContain("<animate");
    expect(r.images?.[0].label).toContain("四個時間點");
    expect(r.content).toContain("一輪 4 秒");
    expect(r.summary).toBe("動畫：簡諧運動");
  });

  it(`每一輪最多 ${MAX_ANIM_CALLS} 次動畫（含重畫）；不算進每輪 4 次的畫圖，靜態圖照樣能畫 4 次`, async () => {
    // 2026-11-26 使用者：2 次太少，跑一下就卡住 → 10 次；原本動畫也算進 4 次的畫圖，只改動畫的上限會在第 5 次被畫圖的上限擋下
    expect(MAX_ANIM_CALLS).toBe(10);
    const host = memoryHost();
    const turn: TurnState = { mode: "teach", boardEdits: 0 };
    for (let i = 0; i < MAX_ANIM_CALLS; i++) expect((await executeTool("draw_figure", { spec: SHM, caption: "動畫" }, host, turn)).ok, `第 ${i + 1} 次動畫`).toBe(true);
    const over = await executeTool("draw_figure", { spec: JSON.stringify(SHM), caption: "動畫" }, host, turn);
    expect(over.ok).toBe(false);
    expect(over.content).toContain(`已經做了 ${MAX_ANIM_CALLS} 次動畫`);
    expect(turn.drawCalls).toBeUndefined();
    const still = () => executeTool("draw_figure", { spec: { elements: [{ type: "point", at: [0, 0] }] }, caption: "靜態" }, host, turn);
    for (let i = 0; i < 4; i++) expect((await still()).ok, `第 ${i + 1} 張靜態圖`).toBe(true);
    const fifth = await still();
    expect(fifth.ok).toBe(false);
    expect(fifth.content).toContain("已經畫了 4 次");
  });

  it(`寫給 AI 的說明（家教與總導師的系統提示、draw_figure 的工具說明、動畫指引）與 SPEC、使用說明都寫每一輪最多 ${MAX_ANIM_CALLS} 次動畫`, () => {
    // 第一次檢查：draw_figure 的工具說明（FIGURE_DSL_GUIDE）、總導師的系統提示原本漏改，還寫 2 次
    for (const file of ["src/agent/prompt.ts", "src/agent/sessionPrompt.ts", "src/agent/guides/animation.md", "src/figure/dsl.ts", "src/mentor/prompt.ts", "SPEC.md", "docs/user-guide.md"]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).toMatch(new RegExp(`最多(做)? ${MAX_ANIM_CALLS} 次`));
      expect(text, file).not.toMatch(/最多(做)? 2 次（含重畫）|最多 2 次動畫|一輪最多做 2 次|動畫[^。\n]*每一輪最多 2 次/);
    }
  });

  it("沒畫出任何東西（只有空的元素組）時回報失敗", async () => {
    const host = memoryHost();
    const r = await executeTool("draw_figure", { spec: { animation: { duration: 2 }, elements: [{ type: "point", at: "不存在" }] }, caption: "x" }, host, { mode: "teach", boardEdits: 0 });
    expect(r.ok).toBe(false);
    expect(r.content).toContain("沒有畫出任何東西");
  });

  it("view_figure：動畫附四格並排，並說明是動畫", async () => {
    const host = memoryHost();
    const turn: TurnState = { mode: "teach", boardEdits: 0 };
    await executeTool("draw_figure", { spec: SHM, caption: "簡諧運動" }, host, turn);
    const path = [...host.figures.keys()][0];
    host.pngs.length = 0;
    const v = await executeTool("view_figure", { path }, host, turn);
    expect(v.content).toContain("這是動畫（一輪 4 秒）");
    expect(host.pngs[0]).toContain("t = 2 s");
  });
});

describe("匯出", () => {
  const renderer: ExportRenderer = { svgToPng: vi.fn(async () => new Uint8Array([1])), blockSvg: async () => null, videoFrame: async () => null };
  const file = wrapFigure(renderAnimatedFigure(SHM).svg, { format: "wb-figure", version: 1, origin: "dsl", caption: "簡諧運動", spec: SHM, createdBy: "agent", createdAt: "x" });

  it("Markdown：動畫保留 SVG（不轉 PNG），會自己播放；原始檔照樣放在 _source", async () => {
    const r = await transformNote("![簡諧運動](figures/fig-anim.svg)", { "figures/fig-anim.svg": file }, renderer);
    expect(r.text).toBe("![簡諧運動](images/fig-anim.svg)");
    const shown = r.files.find((f) => f.path === "images/fig-anim.svg")!;
    expect(String(shown.data)).toContain("<animate");
    expect(String(shown.data)).not.toContain("wb-figure");
    expect(r.files.some((f) => f.path === "images/_source/fig-anim.svg")).toBe(true);
    expect(r.files.some((f) => f.path.endsWith(".png"))).toBe(false);
    expect(renderer.svgToPng).not.toHaveBeenCalled();
  });

  it("給 Obsidian 用：路徑以 ./ 開頭", async () => {
    const r = await transformNote("![簡諧運動](figures/fig-anim.svg)", { "figures/fig-anim.svg": file }, renderer, undefined, { obsidian: true });
    expect(r.text).toBe("![簡諧運動](./images/fig-anim.svg)");
  });
});

describe("PDF：動畫換成四格並排，下面註明「請在 App 或 Obsidian 觀看」", () => {
  it("動畫圖檔換成四格；一般的圖原樣", async () => {
    const blobs: Blob[] = [];
    const created = vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      blobs.push(b as Blob);
      return `blob:test-${blobs.length}`;
    });
    URL.revokeObjectURL ??= () => undefined;
    const decode = (HTMLImageElement.prototype as { decode?: () => Promise<void> }).decode;
    HTMLImageElement.prototype.decode = async () => undefined;
    try {
      const anim = wrapFigure(renderAnimatedFigure(SHM).svg, { format: "wb-figure", version: 1, origin: "dsl", caption: "簡諧運動", spec: SHM, createdBy: "agent", createdAt: "x" });
      const plain = renderFigure({ elements: [{ type: "point", at: [0, 0], label: "O" }] }).svg;
      const item = {
        unit: { dirs: ["00 課程總覽/教學筆記"], crumbs: ["課程總覽"] },
        meta: { id: "a1", name: "第 1 刷", createdAt: "2026-11-21T00:00:00Z" },
        attempt: { ...emptyAttempt("a1"), markdown: ["![簡諧運動](figures/fig-anim.svg)", "", "![點](figures/fig-plain.svg)"].join(String.fromCharCode(10)), figures: { "figures/fig-anim.svg": anim, "figures/fig-plain.svg": plain } },
        records: [],
      } as unknown as CollectedAttempt;
      const { dispose } = await buildPrintRoot({ pack: { title: "測試" }, items: [item], full: false, scope: "全部" });
      const texts = await Promise.all(blobs.map((b) => b.text()));
      const strip = texts.find((x) => x.includes("t = 0 s"));
      expect(strip).toBeDefined();
      expect(strip).toContain("動畫（4 秒）：請在 App 或 Obsidian 觀看");
      expect(strip).not.toContain("<animate");
      expect(texts).toContain(plain);
      dispose();
    } finally {
      created.mockRestore();
      HTMLImageElement.prototype.decode = decode as () => Promise<void>;
    }
  });
});
