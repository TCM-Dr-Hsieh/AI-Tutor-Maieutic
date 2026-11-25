// @vitest-environment jsdom
/**
 * 外觀（SPEC §7.5）：15 個淺色色調、三種字體大小、設定視窗的預覽與還原。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsDialog from "../components/SettingsDialog";
import { DEFAULT_SETTINGS, loadSettings, type Settings } from "./settings";
import { applyAppearance, contrast, DEFAULT_DANGER, FONT_SCALE, TEXT_CONTRAST, THEMES, themeOf, themeVars } from "./theme";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync("src/styles.css", "utf8");
const appCss = readFileSync("src/app/app.css", "utf8");
const root = () => document.documentElement;
const cssVar = (k: string) => root().style.getPropertyValue(`--${k}`);

beforeEach(() => {
  root().removeAttribute("style");
  delete root().dataset.theme;
  localStorage.clear();
});

describe("色調", () => {
  it("15 個色調，依使用者選的順序，名稱與 id 都不重複", () => {
    expect(THEMES.map((t) => t.name)).toEqual(["雲朵白", "棉麻白", "月光白", "晴空", "湖水", "抹茶", "薰衣草", "杏桃", "櫻花", "珊瑚", "檸檬薄荷", "海鹽藍", "奶茶", "紫藤", "石墨莓果"]);
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(15);
    expect(DEFAULT_SETTINGS.theme).toBe("sky");
    expect(DEFAULT_SETTINGS.fontSize).toBe("m");
  });

  it.each(THEMES.map((t) => [t.name, t] as const))("%s：文字都看得清楚（對比 4.5 以上）", (_name, t) => {
    const v = themeVars(t);
    const pairs: [string, string, string][] = [
      ["主色上的白字（主要按鈕）", "#ffffff", v.accent],
      ["淺主色底上的主色字", v.accent, v["accent-soft"]],
      ["快捷按鈕的字", v["accent-ink"], v["accent-soft"]],
      ["快捷按鈕滑過", v["accent-ink"], v["accent-soft-2"]],
      ["右欄文字", "#1f2937", v["chat-bg"]],
    ];
    // 左欄的每一種字，在左欄的每一種底色上（一般、滑過、目前的刷、選中的專案或節點、按鈕）都要看得清楚（第二輪審查 1）
    for (const fg of ["side-ink", "side-strong", "side-muted", "side-danger", "side-link"]) {
      for (const bg of ["side-bg", "side-hover", "side-active", "side-select", "side-fill"]) pairs.push([`左欄 ${fg} 在 ${bg} 上`, v[fg], v[bg]]);
    }
    for (const [what, fg, bg] of pairs) expect(contrast(fg, bg), what).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  });

  it("版面：左欄淺、中欄白、右欄極淺（右欄比左欄更接近白色）", () => {
    for (const t of THEMES) {
      const v = themeVars(t);
      expect(contrast(v["side-bg"], "#ffffff"), t.name).toBeLessThan(1.2);
      expect(contrast(v["chat-bg"], "#ffffff"), t.name).toBeLessThan(contrast(v["side-bg"], "#ffffff"));
    }
    expect(css).toMatch(/--bg: #ffffff;/);
  });

  it("主色接近橘紅的色調，錯誤色改用深紅；其他色調用預設的錯誤色", () => {
    for (const t of THEMES) {
      const v = themeVars(t);
      if (["apricot", "coral", "milktea"].includes(t.id)) expect(v.danger, t.name).not.toBe(DEFAULT_DANGER);
      else expect(v.danger, t.name).toBe(DEFAULT_DANGER);
    }
  });

  it("styles.css 的預設值就是「晴空」：第一次畫面前就是預設色調", () => {
    const block = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
    for (const [k, v] of Object.entries(themeVars(themeOf("sky")))) expect(block, k).toContain(`--${k}: ${v};`);
  });

  it("左欄不再有寫死的深色（都改用色調的變數）", () => {
    for (const old of ["#1f2a44", "#dfe5f2", "#9fb0d0", "#8fa0c4", "#1c2540", "rgba(255, 255, 255, 0.12)", "rgba(99, 140, 255"]) {
      expect(css + appCss, old).not.toContain(old);
    }
    expect(css).toMatch(/\.sidebar \{\n {2}background: var\(--side-bg\);/);
    expect(css).toMatch(/\.chat \{\n {2}background: var\(--chat-bg\);/);
    // 左欄裡用主色寫的字改用 --side-link（主色只對白色檢查過）
    expect(appCss).toMatch(/\.tree-new \{\n {2}color: var\(--side-link\);/);
  });

  it("白板：Markdown 的語法顏色不跟著色調；游標所在行的底色跟著主色，而且蓋得過 CodeMirror 內建的淺藍", () => {
    const board = readFileSync("src/editor/board.ts", "utf8");
    const at = board.indexOf("HighlightStyle.define([");
    const highlight = board.slice(at, board.indexOf("]);", at));
    expect(highlight).not.toMatch(/color: "var\(--accent/);
    expect(highlight).toContain("{ tag: t.link, color: BOARD_LINK }");
    // 半透明（2026-11-26：不透明時蓋住選取，選同一行裡的字時看不到）；最後一個 background 是跟著主色的
    expect(css).toMatch(/\.board-host > \.cm-editor \.cm-line\.cm-activeLine \{[^}]*background: color-mix\(in srgb, var\(--accent\) 4%, transparent\);\n\}/);
  });

  it("白板：選取的底色跟著主色（有焦點時比較深），選擇器比 CodeMirror 內建的更具體", () => {
    expect(css).toMatch(
      /\.board-host > \.cm-editor \.cm-scroller > \.cm-selectionLayer \.cm-selectionBackground \{[^}]*background: color-mix\(in srgb, var\(--accent\) 16%, transparent\);\n\}/,
    );
    expect(css).toMatch(
      /\.board-host > \.cm-editor\.cm-focused > \.cm-scroller > \.cm-selectionLayer \.cm-selectionBackground \{[^}]*background: color-mix\(in srgb, var\(--accent\) 28%, transparent\);\n\}/,
    );
  });
});

describe("字體大小", () => {
  it("小／中／大 = 87%／100%／120%", () => {
    expect(FONT_SCALE).toEqual({ s: 0.87, m: 1, l: 1.2 });
  });

  it("每一個以 px 寫的字體大小都乘上比例（不用整頁縮放，手寫板、裁切的座標不受影響）", () => {
    for (const text of [css, appCss]) {
      expect(text).not.toMatch(/font-size:\s*\d+(\.\d+)?px\s*;/);
      expect(text).not.toMatch(/\bfont:\s*\d+(\.\d+)?px/);
    }
    expect(css).toMatch(/body \{[^}]*font-size: calc\(15px \* var\(--font-scale\)\);/);
  });

  it("匯出的 PDF 不跟著字體大小與色調：#print-root 改回預設值", () => {
    const block = appCss.slice(appCss.indexOf("#print-root {"), appCss.indexOf("}", appCss.indexOf("#print-root {")));
    expect(block).toContain("--font-scale: 1;");
    expect(block).toContain("--accent: #2f5bd3;");
    expect(block).toContain("--danger: #c2410c;");
  });
});

describe("applyAppearance", () => {
  it("把色調的顏色與字體比例寫到 <html>", () => {
    applyAppearance({ theme: "lake", fontSize: "l" });
    expect(root().dataset.theme).toBe("lake");
    expect(cssVar("side-bg")).toBe(themeVars(themeOf("lake"))["side-bg"]);
    expect(cssVar("font-scale")).toBe("1.2");
    applyAppearance({ theme: "coral", fontSize: "s" });
    expect(cssVar("danger")).toBe(themeVars(themeOf("coral")).danger);
    expect(cssVar("font-scale")).toBe("0.87");
    // 換到錯誤色是預設值的色調，錯誤色也要改回來
    applyAppearance({ theme: "sky", fontSize: "m" });
    expect(cssVar("danger")).toBe(DEFAULT_DANGER);
  });

  it("不認得的色調、字體大小（舊版或改壞的設定）用預設值", () => {
    applyAppearance({ theme: "dark-navy", fontSize: "xl" });
    expect(root().dataset.theme).toBe("sky");
    expect(cssVar("font-scale")).toBe("1");
  });

  it("舊版的設定沒有外觀欄位：讀出來是預設值", () => {
    localStorage.setItem("wb.settings.v1", JSON.stringify({ agentModel: "x/y" }));
    const s = loadSettings();
    expect(s.theme).toBe("sky");
    expect(s.fontSize).toBe("m");
  });
});

describe("設定視窗的「外觀」", () => {
  let r: Root | null = null;
  let host: HTMLDivElement;
  const saved: Settings = { ...DEFAULT_SETTINGS, theme: "berry", fontSize: "m" };

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    r = createRoot(host);
    applyAppearance(saved);
  });
  afterEach(async () => {
    if (r) await act(async () => r!.unmount());
    r = null;
    document.body.innerHTML = "";
  });

  const open = async (onSave = vi.fn(), onClose = vi.fn()) => {
    await act(async () => r!.render(createElement(SettingsDialog, { settings: saved, onSave, onClose })));
    // 外觀在「🎨 外觀與休息」標籤（設定分標籤，SPEC §16.1）
    const look = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.includes("外觀與休息"))!;
    await act(async () => look.click());
    return { onSave, onClose };
  };
  const tile = (name: string) => [...document.querySelectorAll<HTMLLabelElement>(".theme-tile")].find((b) => b.textContent === name)!;
  const radio = (name: string) => tile(name).querySelector<HTMLInputElement>("input")!;
  const sizeRadio = (i: number) => document.querySelectorAll<HTMLInputElement>(".font-size-row input")[i];
  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;

  it("點了色調、字體大小就立刻套用；目前的色調標成選取", async () => {
    await open();
    expect(document.querySelectorAll(".theme-tile")).toHaveLength(15);
    expect(radio("石墨莓果").checked).toBe(true);
    await act(async () => tile("湖水").click());
    await act(async () => sizeRadio(2).click());
    expect(root().dataset.theme).toBe("lake");
    expect(cssVar("font-scale")).toBe("1.2");
    expect(radio("湖水").checked).toBe(true);
    expect(radio("石墨莓果").checked).toBe(false);
  });

  it("色調是同一組原生單選按鈕（第二輪審查 2）：Tab 只停在目前的色調，方向鍵切換", async () => {
    await open();
    const radios = [...document.querySelectorAll<HTMLInputElement>(".theme-tile input")];
    expect(radios).toHaveLength(15);
    expect(radios.every((x) => x.type === "radio" && x.name === radios[0].name)).toBe(true);
    expect(radios.filter((x) => x.checked).map((x) => x.value)).toEqual(["berry"]);
    // 字體大小是另一組
    expect(sizeRadio(0).name).not.toBe(radios[0].name);
    // 用鍵盤選到別的色調（方向鍵會觸發 change）：一樣立刻預覽
    await act(async () => radio("海鹽藍").click());
    expect(root().dataset.theme).toBe("seasalt");
  });

  it("藏起來的單選按鈕蓋滿整張縮圖、再往外到焦點框（第三輪審查）：方向鍵移過去時整張縮圖捲進畫面，名稱不會被切掉", () => {
    const rule = appCss.slice(appCss.indexOf(".theme-radio {"), appCss.indexOf("}", appCss.indexOf(".theme-radio {")));
    expect(rule).toContain("position: absolute;");
    expect(rule).toContain("inset: -6px;");
    expect(rule).not.toMatch(/width: 1px|height: 1px/);
    // 外面要有焦點框（2px，往外 2px）可以容納、縮圖本身是定位的基準
    expect(appCss).toMatch(/\.theme-grid \.theme-tile:has\(\.theme-radio:focus-visible\) \{\n {2}outline: 2px solid var\(--accent\);\n {2}outline-offset: 2px;/);
    expect(appCss).toMatch(/\.theme-grid \.theme-tile \{\n {2}position: relative;/);
  });

  it("按「儲存」：新的外觀一起存", async () => {
    const { onSave } = await open();
    await act(async () => tile("抹茶").click());
    await act(async () => sizeRadio(0).click());
    await act(async () => button("儲存").click());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "matcha", fontSize: "s" }));
  });

  it("沒有儲存就關閉視窗：改回原本的外觀", async () => {
    await open();
    await act(async () => tile("湖水").click());
    await act(async () => sizeRadio(2).click());
    await act(async () => r!.render(createElement("div")));
    expect(root().dataset.theme).toBe("berry");
    expect(cssVar("font-scale")).toBe("1");
  });

  it("「還原預設模型」不會改掉選好的外觀", async () => {
    const { onSave } = await open();
    await act(async () => tile("杏桃").click());
    await act(async () => button("還原預設模型").click());
    expect(root().dataset.theme).toBe("apricot");
    await act(async () => button("儲存").click());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "apricot" }));
  });
});
