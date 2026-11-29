// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 外觀（SPEC §7.5）：15 個淺色色調與三種字體大小。
 *
 * 版面一律是「左欄淺色、中欄白、右欄極淺」。每個色調只定兩個顏色：左欄的底色與主色；
 * 左欄的文字、選取、右欄的底色、主色的深淺都由這兩個顏色算出來，所以每個色調的搭配方式一致。
 * 算出來的顏色都檢查過對比（文字 4.5:1 以上），太淺的就調深一點。
 * 中欄白板一律純白；紅筆、AI 的紫色、成功的綠色等有意義的顏色不跟著色調變。
 * 匯出的 PDF 不跟著色調與字體大小（styles 裡 #print-root 會改回預設值）。
 */

export type ThemeId =
  | "cloud"
  | "linen"
  | "moon"
  | "sky"
  | "lake"
  | "matcha"
  | "lavender"
  | "apricot"
  | "sakura"
  | "coral"
  | "lemon"
  | "seasalt"
  | "milktea"
  | "wisteria"
  | "berry";

export interface ThemeDef {
  id: ThemeId;
  /** 顯示在設定裡的名稱 */
  name: string;
  /** 左欄的底色 */
  side: string;
  /** 主色（主要按鈕、連結、選取）；太淺時自動調深到白字看得清楚 */
  accent: string;
  /** 主色和預設的錯誤色（橘紅）太像時，錯誤色改用這個（只在這個色調裡） */
  danger?: string;
}

/** 主色接近橘紅的色調，錯誤色改用深紅，分得出來 */
const DEEP_RED = "#a61b1b";

export const THEMES: readonly ThemeDef[] = [
  { id: "cloud", name: "雲朵白", side: "#f2f4f7", accent: "#2f6fde" },
  { id: "linen", name: "棉麻白", side: "#f4f2ee", accent: "#2e8466" },
  { id: "moon", name: "月光白", side: "#eff1f6", accent: "#5a54d6" },
  { id: "sky", name: "晴空", side: "#eaf1fb", accent: "#2f6fde" },
  { id: "lake", name: "湖水", side: "#e7f4f2", accent: "#11897a" },
  { id: "matcha", name: "抹茶", side: "#edf4e6", accent: "#4a8a3d" },
  { id: "lavender", name: "薰衣草", side: "#f0eefb", accent: "#6a5ad6" },
  { id: "apricot", name: "杏桃", side: "#fbf0e8", accent: "#c95a22", danger: DEEP_RED },
  { id: "sakura", name: "櫻花", side: "#fbeef3", accent: "#c74f7e" },
  { id: "coral", name: "珊瑚", side: "#fcefec", accent: "#d4543d", danger: DEEP_RED },
  { id: "lemon", name: "檸檬薄荷", side: "#f9f8e4", accent: "#1f9077" },
  { id: "seasalt", name: "海鹽藍", side: "#e8f6f8", accent: "#1a86b8" },
  { id: "milktea", name: "奶茶", side: "#f5eee4", accent: "#a5672a", danger: DEEP_RED },
  { id: "wisteria", name: "紫藤", side: "#f5eef8", accent: "#9b4fc0" },
  { id: "berry", name: "石墨莓果", side: "#f3f1f3", accent: "#b8457a" },
];

export const DEFAULT_THEME: ThemeId = "sky";

/** 預設的錯誤色（styles.css 的 --danger） */
export const DEFAULT_DANGER = "#c2410c";

export type FontSize = "s" | "m" | "l";
/** 字體大小：小／中／大 = 現在大小的 87%／100%／120%（內文約 13／15／18 px） */
export const FONT_SCALE: Record<FontSize, number> = { s: 0.87, m: 1, l: 1.2 };
export const DEFAULT_FONT_SIZE: FontSize = "m";

export function themeOf(id: unknown): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME)!;
}

export function fontSizeOf(v: unknown): FontSize {
  return v === "s" || v === "m" || v === "l" ? v : DEFAULT_FONT_SIZE;
}

// ---------- 顏色計算 ----------

type Rgb = [number, number, number];

function parse(hex: string): Rgb {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

function toHex(c: Rgb): string {
  return "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
}

/** a 和 b 混合：p = 0 是 a，p = 1 是 b */
export function mix(a: string, b: string, p: number): string {
  const A = parse(a);
  const B = parse(b);
  return toHex([0, 1, 2].map((i) => A[i] * (1 - p) + B[i] * p) as Rgb);
}

function luminance(hex: string): number {
  const [r, g, b] = parse(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 兩個顏色的對比（WCAG） */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 文字顏色太淺（和底色的對比不到 ratio）就一點一點調深 */
function darkenTo(color: string, bg: string, ratio: number): string {
  let c = color;
  for (let i = 0; i < 50 && contrast(c, bg) < ratio; i++) c = mix(c, "#000000", 0.04);
  return c;
}

/** 文字的對比下限 */
export const TEXT_CONTRAST = 4.5;

/** 一個色調的所有 CSS 變數（名稱不含 --） */
export function themeVars(t: ThemeDef): Record<string, string> {
  const side = t.side;
  const accentSoft = mix("#ffffff", t.accent, 0.12);
  // 主色上面放白字，主色也會當文字放在淺色的主色底上：兩種都要看得清楚
  const accent = darkenTo(darkenTo(t.accent, "#ffffff", TEXT_CONTRAST), accentSoft, TEXT_CONTRAST);
  // 左欄最深的底色是選中的項目（選取的專案、節點）；左欄的字都對它檢查對比，其他較淺的底色（滑過、目前的刷）自然也夠
  const select = mix(side, accent, 0.16);
  return {
    // 左欄
    "side-bg": side,
    "side-ink": darkenTo(mix("#2b2f36", accent, 0.12), select, TEXT_CONTRAST),
    "side-strong": darkenTo(mix(accent, "#000000", 0.38), select, TEXT_CONTRAST),
    "side-muted": darkenTo(mix("#8a919c", accent, 0.18), select, TEXT_CONTRAST),
    "side-hover": mix(side, accent, 0.07),
    "side-active": mix(side, accent, 0.11),
    "side-select": select,
    "side-fill": mix(side, "#ffffff", 0.6),
    "side-line": mix(side, "#8f98a6", 0.35),
    "side-danger": darkenTo(t.danger ?? DEFAULT_DANGER, select, TEXT_CONTRAST),
    // 左欄裡用主色寫的字（「＋ 新的一刷」）：主色本身只對白色檢查過，在左欄較深的底色上要再調深
    "side-link": darkenTo(accent, select, TEXT_CONTRAST),
    // 右欄
    "chat-bg": mix(side, "#ffffff", 0.72),
    // 主色與它的深淺
    accent,
    "accent-hover": mix(accent, "#000000", 0.15),
    "accent-soft": accentSoft,
    "accent-soft-2": mix("#ffffff", accent, 0.18),
    "accent-line": mix("#ffffff", accent, 0.3),
    "accent-mid": mix("#ffffff", accent, 0.45),
    "accent-ink": darkenTo(mix(accent, "#000000", 0.45), accentSoft, TEXT_CONTRAST),
    "accent-wash": mix("#ffffff", accent, 0.04),
    danger: t.danger ?? DEFAULT_DANGER,
  };
}

/** 套用外觀：把色調的顏色與字體比例寫到 <html> 上（設定視窗預覽、App 啟動、設定改變時呼叫） */
export function applyAppearance(s: { theme?: unknown; fontSize?: unknown }, root: HTMLElement = document.documentElement): void {
  const t = themeOf(s.theme);
  for (const [k, v] of Object.entries(themeVars(t))) root.style.setProperty(`--${k}`, v);
  root.style.setProperty("--font-scale", String(FONT_SCALE[fontSizeOf(s.fontSize)]));
  root.dataset.theme = t.id;
}
