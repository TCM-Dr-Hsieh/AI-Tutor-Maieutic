// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 27 輪審查（docs/review/mixed-shapes.md §36）。手寫 SVG：
 * 1. 只有大 viewBox 的 SVG 轉 PNG 時要求過大的畫布 → fitCanvas：照比例縮到邊長、總像素數的上限以內
 * 2. 尺寸的等號旁有空白時，匯出寫出重複的屬性 → withPixelSize 從根節點的屬性重組開始標籤
 * 3. 有 <?xml?> 時找不到動畫、根節點的屬性值裡有 > 時大小讀錯 → rootTag：真正的根節點
 * 4. 白板播放器改名時漏掉 URL(#g) → 和四格共用 renameUrlRefs
 * 5. 註解、其他屬性值裡的尺寸文字被讀成尺寸 → svgTextSize 從 rootTag 讀
 * 6. <!DOCTYPE> 的內部宣告在第一個 > 就結束 → 內部宣告整段算文字
 * 另外：白板播放器的安全過濾把 url('#g')、url( #g ) 也當成外部連結拿掉 → hasNonLocalUrl
 */
import { describe, expect, it } from "vitest";
import { withPixelSize } from "../export/render";
import { animationStrip, figureAnimationSeconds, isAnimatedFigure } from "./animate";
import { inlineAnimation } from "./animPlayer";
import { svgAt } from "./svgAt";
import { CANVAS_LIMITS, fitCanvas, svgTextSize } from "./svgSize";
import { hasNonLocalUrl, rootTag, startTag, tokenize } from "./svgTokens";
import { stripFrames } from "./testing";

const parses = (s: string) => new DOMParser().parseFromString(s, "image/svg+xml").getElementsByTagName("parsererror").length === 0;
const anim = (extra = "", before = "") =>
  `${before}<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="1in" viewBox="0 0 100 100" data-wb-anim="2"${extra}><circle r="3"><animate attributeName="cx" values="0;100" dur="2s" repeatCount="indefinite"/></circle></svg>`;
const frameSize = (strip: string) => /<image x="[^"]*" y="[^"]*" width="([^"]*)" height="([^"]*)"/.exec(strip)!.slice(1).join("x");

describe("1. PNG 的畫布有上限", () => {
  it("檢查者的例子：viewBox 0 0 20000 10000（1.5 倍是 30000 × 15000）：照比例縮到上限以內", () => {
    const { width, height } = svgTextSize(`<svg viewBox="0 0 20000 10000"/>`, { width: 480, height: 360 });
    expect([width, height]).toEqual([20000, 10000]);
    const c = fitCanvas(width * 1.5, height * 1.5);
    expect(c.width * c.height).toBeLessThanOrEqual(CANVAS_LIMITS.maxPixels);
    expect(Math.max(c.width, c.height)).toBeLessThanOrEqual(CANVAS_LIMITS.maxEdge);
    expect(c.width / c.height).toBeCloseTo(2, 2);
  });

  it("一般大小不變；很細長的照邊長縮（至少 1 像素）；不合理的大小是 1 × 1", () => {
    expect(fitCanvas(2244, 468)).toEqual({ width: 2244, height: 468 });
    expect(fitCanvas(100000, 10)).toEqual({ width: 8192, height: 1 });
    for (const [w, h] of [[NaN, 5], [0, 5], [Infinity, 5], [-3, 5]]) expect(fitCanvas(w, h)).toEqual({ width: 1, height: 1 });
  });
});

describe("2. 匯出時寫成像素：從根節點的屬性重組開始標籤", () => {
  it("檢查者的例子：width = '3in' height = '1in'：只剩一組 width、height，是合法的 XML", () => {
    const out = withPixelSize(`<svg xmlns="http://www.w3.org/2000/svg" width = '3in' height = '1in' viewBox="0 0 100 100"><rect width="5" height="5"/></svg>`);
    expect(out).toBe(`<svg width="288" height="96" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="5" height="5"/></svg>`);
    expect(parses(out)).toBe(true);
  });

  it("前面有 <?xml?>、根節點的屬性值裡有 >：照樣改對", () => {
    const out = withPixelSize(`<?xml version="1.0"?><svg aria-label="a > b" width="100%" viewBox="0 0 812 300" style="max-width: 812px;"><g/></svg>`);
    expect(out).toBe(`<?xml version="1.0"?><svg width="812" height="300" xmlns="http://www.w3.org/2000/svg" aria-label="a > b" viewBox="0 0 812 300"><g/></svg>`);
    expect(parses(out)).toBe(true);
  });
});

describe("3. 從真正的根節點讀動畫標記和大小", () => {
  it("檢查者的例子：加上 <?xml?>：還是動畫，四格照樣產生（每一格的文件也有 <?xml?>、沒有 data-wb-anim）", () => {
    const svg = anim("", `<?xml version="1.0"?>\n<!-- 說明 <svg data-wb-anim="9"> -->`);
    expect(isAnimatedFigure(svg)).toBe(true);
    expect(figureAnimationSeconds(svg)).toBe(2);
    const strip = animationStrip(svg)!;
    expect(strip.times).toEqual([0, 0.5, 1, 1.5]);
    for (const f of stripFrames(strip.svg)) {
      expect(f.startsWith(`<?xml version="1.0"?>`)).toBe(true);
      expect(f).not.toContain("data-wb-anim=\"2\"");
      expect(parses(f)).toBe(true);
    }
  });

  it("檢查者的例子：根節點有 aria-label=\"a > b\"：每一格還是 288 × 96", () => {
    expect(frameSize(animationStrip(anim(` aria-label="a > b"`))!.svg)).toBe("288x96");
  });

  it("data-wb-anim 不是正數、單引號、不在根節點上：照規則判斷", () => {
    expect(figureAnimationSeconds(anim().replace(`data-wb-anim="2"`, `data-wb-anim='1.5'`))).toBe(1.5);
    for (const v of ["0", "-1", "abc", ""]) expect(isAnimatedFigure(anim().replace(`data-wb-anim="2"`, `data-wb-anim="${v}"`))).toBe(false);
    expect(isAnimatedFigure(`<svg><g data-wb-anim="2"/></svg>`)).toBe(false);
  });
});

describe("4. 白板播放器的 url()", () => {
  const player = (fill: string) =>
    inlineAnimation(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" data-wb-anim="2"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect width="40" height="40" fill="${fill}"/></svg>`)!;

  it("檢查者的例子：URL(#g) 跟著漸層一起改名；url('#g')、url( #g ) 也是（原本被安全過濾拿掉）", () => {
    for (const fill of [`URL(#g)`, `url('#g')`, `url( #g )`, `url( &quot;#g&quot; )`]) {
      const el = player(fill);
      const id = el.querySelector("linearGradient")!.id;
      expect(id).toMatch(/^wbanim\d+_g$/);
      expect(el.querySelector("rect")!.getAttribute("fill")).toContain(`#${id}`);
    }
  });

  it("本機以外的 url()、javascript:、有跳脫字元的函式：照樣拿掉", () => {
    for (const fill of [`url(http://x/a.svg#g)`, `url('data:image/png;base64,AA')`, `URL( &quot;https://x&quot; )`, `javascript:alert(1)`, `u\\72 l(http://x)`]) expect(player(fill).querySelector("rect")!.hasAttribute("fill")).toBe(false);
  });

  it("hasNonLocalUrl", () => {
    expect([`url(#a)`, `url( '#a' )`, `URL("#a")`, `red`, `url(#a) url( #b )`].map(hasNonLocalUrl)).toEqual([false, false, false, false, false]);
    expect([`url(a.svg#x)`, `url(#a) url(b)`, `url( 'http://x' )`, `URL(data:,x)`].map(hasNonLocalUrl)).toEqual([true, true, true, true]);
  });
});

describe("5. 大小只讀根節點自己的屬性", () => {
  it("檢查者的例子：前面的註解、根節點其他屬性值裡的尺寸文字不算", () => {
    const fb = { width: 0, height: 0 };
    expect(svgTextSize(`<!-- <svg width="12" height="20"> --><svg width="3in" height="1in"></svg>`, fb)).toEqual({ width: 288, height: 96 });
    expect(svgTextSize(`<svg aria-label=" width='12' height='20'" width="3in" height="1in"></svg>`, fb)).toEqual({ width: 288, height: 96 });
    expect(svgTextSize(`<html width="5" height="5"><svg width="3in" height="1in"/></html>`, fb)).toEqual(fb); // 根節點不是 <svg>
  });
});

describe("6. <!DOCTYPE> 的內部宣告整段照原樣", () => {
  it("檢查者的例子：實體裡有好幾個標籤：取樣後和原檔一樣，是合法的 XML", () => {
    const svg = `<?xml version="1.0"?><!DOCTYPE svg [ <!ENTITY shape "<g><rect width='5' height='5'/></g>"> ]><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="1" height="1"/></svg>`;
    expect(parses(svg)).toBe(true);
    expect(svgAt(svg, 0)).toBe(svg);
  });

  it("內部宣告裡引號中的 ]、>，註解、<? ?> 裡的 ]、>：都不算結尾", () => {
    const doctype = `<!DOCTYPE svg [ <!ENTITY a "x]>y"> <!-- ] > --> <?pi ] > ?> <!ENTITY b '<c>'> ]>`;
    const toks = tokenize(`${doctype}<svg><rect/></svg>`);
    expect(toks[0]).toEqual({ kind: "text", raw: doctype });
    expect(toks[1]).toMatchObject({ kind: "open", name: "svg" });
  });
});

describe("rootTag、startTag", () => {
  it("rootTag：第一個元素的開始標籤和位置；前面先出現結束標籤、沒有元素時是 null", () => {
    const svg = `<?xml version="1.0"?>\n<!-- c --><svg a='1' b = "x > y"/>`;
    const r = rootTag(svg)!;
    expect(r).toMatchObject({ name: "svg", attrs: [["a", "1"], ["b", "x > y"]], self: true });
    expect(svg.slice(r.start, r.end)).toBe(`<svg a='1' b = "x > y"/>`);
    expect(rootTag(`</g><svg/>`)).toBeNull();
    expect(rootTag(`<!-- only -->`)).toBeNull();
  });

  it("startTag：值裡的 \" 換成 &quot;；自己結束的寫成 />", () => {
    expect(startTag("rect", [["a", `say "hi"`], ["b", "1"]], true)).toBe(`<rect a="say &quot;hi&quot;" b="1"/>`);
    expect(startTag("g", [])).toBe(`<g>`);
  });
});
