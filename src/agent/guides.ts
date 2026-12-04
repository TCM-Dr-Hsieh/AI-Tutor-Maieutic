// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 工具指引（SPEC §12.10，2026-11-25 定案）：複雜工具的使用細節、實用作法、進階技巧寫成「指引」，這一輪用到那個工具時才讀。
 *
 * - 指引是 repo 裡的 Markdown（guides/*.md，開頭一行是版本標記）。
 * - 呼叫有指引的工具時，即將送出的上下文裡沒有對應的指引就擋下、改回傳**所有缺的**指引（不算次數）；
 *   用有指引的工具時，上下文裡一定有對應的指引，而且只出現一次。
 * - read_tool_guide(names)：一次可以讀好幾篇；工具清單只在這一輪有用得到指引的工具時才有它。
 * - 基本、常用、簡單的工具不給指引。繪圖分兩層：一般的圖不用讀，用到進階功能（3D、混合曲線、漸層、SVG 片段）才要讀。
 */
import animation from "./guides/animation.md?raw";
import chem from "./guides/chem.md?raw";
import figure from "./guides/figure.md?raw";
import python from "./guides/python.md?raw";
import interactive from "./guides/interactive.md?raw";
import { isAnimatedSpec } from "../figure/animate";
import { advancedFeatures } from "../figure/advanced";

export interface Guide {
  title: string;
  /** 什麼時候要讀（工具說明、read_tool_guide 的說明用） */
  when: string;
  /** 哪些工具用的（這一輪有其中一個時 read_tool_guide 就列出它） */
  tools: string[];
  text: string;
  /** 全文開頭的版本標記：在上下文裡找得到就是已經載入（被修剪掉的工具結果找不到） */
  marker: string;
}

const guide = (text: string, title: string, tools: string[], when: string): Guide => ({ title, tools, when, text, marker: text.trimStart().split("\n")[0].trim() });

/** 順序就是回傳、列出的順序（進階繪圖在動畫前面：先會畫，再讓它動） */
export const GUIDES: Record<string, Guide> = {
  figure: guide(figure, "進階繪圖指引", ["draw_figure"], "用到 3D、混合曲線、漸層、SVG 片段之前；也有力圖、電路、光路、數線、尺規作圖、統計圖、生物輪廓的畫法"),
  animation: guide(animation, "動畫製作技巧指引", ["draw_figure"], "做動畫（含旁白與對話）之前"),
  chem: guide(chem, "化學機構圖指引", ["draw_chem"], "每次用 draw_chem 之前"),
  python: guide(python, "Python 資料分析指引", ["run_python"], "每次用 run_python 之前"),
  interactive: guide(interactive, "互動網頁指引", ["make_interactive", "try_interactive"], "每次用 make_interactive、try_interactive 之前"),
};

/** 這一輪有的工具用得到哪些指引 */
export function guidesForTools(tools: string[]): string[] {
  return Object.keys(GUIDES).filter((n) => GUIDES[n].tools.some((t) => tools.includes(t)));
}

/**
 * 這次呼叫要先讀哪些指引（spec：draw_figure 的 spec，已經解析過）。draw_figure 看用到的功能；其他的照 GUIDES 的 tools
 * （和 read_tool_guide 列出的是同一份：子 agent 複查 P3，原本是兩份清單，只改一份就會列不出、或不擋）
 */
export function requiredGuides(tool: string, spec?: unknown): string[] {
  if (tool === "draw_figure") return [...(advancedFeatures(spec).length ? ["figure"] : []), ...(isAnimatedSpec(spec) ? ["animation"] : [])];
  return Object.keys(GUIDES).filter((n) => GUIDES[n].tools.includes(tool));
}

/** 指引全文（附上即時狀態） */
export function guideText(name: string, status?: string): string {
  const g = GUIDES[name];
  if (!g) return "";
  return `${g.text.trim()}${status ? `\n\n## 目前的狀態\n${status.trim()}` : ""}`;
}

/**
 * 這篇指引在這一輪的上下文裡嗎：這一輪工具真的送過（delivered），而且全文還在即將送出的訊息裡（被修剪掉的找不到）。
 * 只看版本標記會被使用者訊息裡的一行標記騙過（第一次複查 P3）。has 沒有提供時當成在（開發入口、測試直接呼叫工具）
 */
export function guideLoaded(name: string, has: ((text: string) => boolean) | undefined, delivered?: ReadonlySet<string>): boolean {
  const g = GUIDES[name];
  return !g || !has || (!!delivered?.has(name) && has(g.text.trim()));
}
