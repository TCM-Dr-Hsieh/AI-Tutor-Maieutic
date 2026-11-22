// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 24 輪審查（docs/review/mixed-shapes.md §33）。手寫或編輯過的動畫 SVG：
 * 1. 根節點的 fill="url(#…)" 沒有跟著每一格改 id → 第 25 輪起每一格是獨立的 SVG 文件，id 不用改名
 * 2. <use> 複製出來的內容照 <use> 的位置繼承，照原位置刪會少畫 → 被引用的元素整個留著；<use> 照引用的內容判斷
 * 3. style 屬性裡的 clip-path 沒有當作跟著外框 → 屬性、style 都看
 * 另外：根節點的命名空間宣告原本拿掉了（裡面用到前綴時整張圖讀不出來）；根節點的 overflow="visible" 原本會畫到別格
 */
import { describe, expect, it } from "vitest";
import { animationStrip } from "./animate";
import { svgAt } from "./svgAt";
import { stripFrames } from "./testing";

const head = (extra = "") => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100" data-wb-anim="2"${extra}>`;
const dot = `<circle r="3"><animate attributeName="cx" values="0;200" dur="2s" repeatCount="indefinite"/></circle>`;

describe("1. 根節點（第 25 輪起每一格是獨立的 SVG 文件）", () => {
  it("檢查者的例子：根節點 fill=\"url(#red)\"：每一格自己的文件裡引用自己的漸層", () => {
    const svg = `${head(' fill="url(#red)"')}<defs><linearGradient id="red"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect width="40" height="40"/>${dot}</svg>`;
    const frames = stripFrames(animationStrip(svg, { times: [0, 1] })!.svg);
    expect(frames.length).toBe(2);
    for (const f of frames) {
      expect(f).toMatch(/^<svg [^>]*fill="url\(#red\)"/);
      expect(f).toContain(`<linearGradient id="red">`);
    }
  });

  it("根節點的 id 留著，裡面引用它的照舊", () => {
    const svg = `${head(' id="root"')}<a href="#root"><rect width="5" height="5"/></a>${dot}</svg>`;
    const [f] = stripFrames(animationStrip(svg, { times: [0] })!.svg);
    expect(f).toMatch(/^<svg [^>]*id="root"/);
    expect(f).toContain(`href="#root"`);
  });

  it("命名空間的宣告留著：每一格、整張四格都是合法的 XML", () => {
    const svg = `${head(' xmlns:ink="http://example.com/ink"')}<rect ink:label="a" width="5" height="5"/>${dot}</svg>`;
    const strip = animationStrip(svg)!.svg;
    const parses = (s: string) => new DOMParser().parseFromString(s, "image/svg+xml").getElementsByTagName("parsererror").length === 0;
    expect(parses(strip)).toBe(true);
    for (const f of stripFrames(strip)) {
      expect(f).toContain(`xmlns:ink="http://example.com/ink"`);
      expect(parses(f)).toBe(true);
    }
  });

  it("每一格是固定大小的 <image>（裁切在那一格裡）：根節點的 overflow=\"visible\" 只在那一格的文件裡", () => {
    const strip = animationStrip(`${head(' overflow="visible"')}${dot}</svg>`)!.svg;
    expect(strip).toMatch(/<image x="[^"]*" y="[^"]*" width="200" height="100" href="data:image\/svg\+xml;base64,/);
    expect(strip).not.toContain("overflow");
    expect(stripFrames(strip)[0]).toMatch(/^<svg [^>]*overflow="visible"/);
  });
});

describe("2. <use> 照複製出來的樣子判斷", () => {
  it("檢查者的例子：被引用的組原位置只看得到藍色，複製後紅藍都看得到：整組留著", () => {
    const svg = `<svg><g visibility="hidden"><g id="G"><rect id="red"/><rect id="blue" visibility="visible"/></g><rect id="other"/></g><use href="#G"/></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><g visibility="hidden"><g id="G"><rect id="red"/><rect id="blue" visibility="visible"/></g></g><use href="#G"/></svg>`);
  });

  it("檢查者的例子：繼承 hidden 的 <use> 引用自己設成 visible 的圖形：留著（也追到 <use> 引用 <use> 的）", () => {
    const svg = `<svg><g visibility="hidden"><use href="#S"/><use href="#U"/></g><defs><rect id="S" visibility="visible"/></defs><g display="none"><use id="U" href="#S2"/><rect id="S2" visibility="visible"/></g></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><g visibility="hidden"><use href="#S"/><use href="#U"/></g><defs><rect id="S" visibility="visible"/></defs><g display="none"><use id="U" href="#S2"/><rect id="S2" visibility="visible"/></g></svg>`);
  });

  it("繼承 hidden、引用的內容也沒有自己設 visibility：複製出來也看不到，照樣拿掉", () => {
    const svg = `<svg><g visibility="hidden"><use href="#P"/></g><defs><rect id="P"/></defs></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><defs><rect id="P"/></defs></svg>`);
  });
});

describe("3. 效果範圍跟著外框的：屬性、style 都看", () => {
  const inner = `<rect width="1"/><rect visibility="hidden" width="9"/><rect display="none"/>`;
  const svg = (attr: string) =>
    `<svg><defs><clipPath id="box" clipPathUnits="objectBoundingBox"><rect width="1" height="1"/></clipPath><clipPath id="user"><rect width="5" height="5"/></clipPath></defs><g ${attr}>${inner}</g></svg>`;
  const kept = `<rect width="1"/><rect visibility="hidden" width="9"/></g>`;
  const pruned = `<rect width="1"/></g>`;

  it("檢查者的例子：style=\"clip-path: url(#box)\"（照外框算）：裡面 visibility hidden 的留著", () => {
    expect(svgAt(svg(`style="clip-path: url(#box)"`), 0)).toContain(kept);
  });

  it("style 裡的 filter、mask、transform-box；clip-path 的基本形狀、找不到的：留著", () => {
    for (const attr of [`style="filter: blur(2px)"`, `style="opacity: 1; mask: url(#m)"`, `style="transform-box: fill-box"`, `clip-path="inset(0 50% 0 0)"`, `style="clip-path:circle(40%)"`, `clip-path="url(#missing)"`])
      expect(svgAt(svg(attr), 0)).toContain(kept);
  });

  it("使用者座標的 clipPath（屬性、style）、filter=\"none\"：裡面看不到的照樣拿掉", () => {
    for (const attr of [`clip-path="url(#user)"`, `style="clip-path: url('#user')"`, `clip-path="none"`, `filter="none"`, `style="filter: none; mask: none"`]) expect(svgAt(svg(attr), 0)).toContain(pruned);
  });
});
