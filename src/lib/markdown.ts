/**
 * Markdown → HTML（題目顯示、白板預覽、對話框）。
 * - $...$、$$...$$：KaTeX（含 mhchem 的 \ce{}）
 * - ```mermaid：先輸出佔位，再由 hydrate() 非同步畫出
 * - ```smiles：先輸出佔位，再由 hydrate() 用 SmilesDrawer 畫出 2D 結構式
 * - 圖片路徑經由 resolveAsset 轉成可顯示的 URL（白板圖檔、題目圖片）
 */
import MarkdownIt from "markdown-it";
import cjkFriendly from "markdown-it-cjk-friendly";
import type { MarkdownIt as MarkdownItT, StateBlock, StateInline, Token } from "markdown-it";
import katex from "katex";
import "katex/contrib/mhchem";

export type AssetResolver = (path: string) => string | undefined;

export function renderTex(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", output: "html" });
  } catch (e) {
    return `<span class="tex-error" title="${escapeHtml((e as Error).message)}">${escapeHtml(tex)}</span>`;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ---- markdown-it 數學外掛 ----
function mathPlugin(md: MarkdownItT): void {
  md.inline.ruler.after("escape", "math_inline", (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src[start] !== "$" || src[start + 1] === "$") return false;
    if (start > 0 && src[start - 1] === "\\") return false;
    let end = start + 1;
    while (end < state.posMax) {
      if (src[end] === "$" && src[end - 1] !== "\\") break;
      if (src[end] === "\n") return false;
      end++;
    }
    if (end >= state.posMax || end === start + 1) return false;
    if (!silent) {
      const token = state.push("math_inline", "math", 0);
      token.content = src.slice(start + 1, end);
    }
    state.pos = end + 1;
    return true;
  });
  // 行內出現的 $$...$$（同一行）
  md.inline.ruler.before("math_inline", "math_inline_display", (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src.slice(start, start + 2) !== "$$") return false;
    const end = src.indexOf("$$", start + 2);
    if (end < 0 || src.slice(start, end).includes("\n")) return false;
    if (!silent) {
      const token = state.push("math_display_inline", "math", 0);
      token.content = src.slice(start + 2, end);
    }
    state.pos = end + 2;
    return true;
  });
  // alt：$$ 區塊可以直接接在段落、清單後面（不用先空一行），和白板編輯器的預覽規則一致
  md.block.ruler.after("blockquote", "math_block", (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
    const pos = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    const first = state.src.slice(pos, max).trim();
    if (!first.startsWith("$$")) return false;
    // 單行 $$ ... $$
    if (first.length > 4 && first.endsWith("$$")) {
      if (silent) return true;
      const token = state.push("math_block", "math", 0);
      token.content = first.slice(2, -2);
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }
    if (first !== "$$" && !first.startsWith("$$")) return false;
    let next = startLine;
    const lines: string[] = [];
    if (first !== "$$") lines.push(first.slice(2));
    let found = false;
    while (++next < endLine) {
      const p = state.bMarks[next] + state.tShift[next];
      const line = state.src.slice(p, state.eMarks[next]);
      if (line.trim().endsWith("$$")) {
        const t = line.trim();
        if (t !== "$$") lines.push(t.slice(0, -2));
        found = true;
        break;
      }
      lines.push(line);
    }
    if (!found) return false;
    if (silent) return true;
    const token = state.push("math_block", "math", 0);
    token.content = lines.join("\n");
    token.map = [startLine, next + 1];
    state.line = next + 1;
    return true;
  }, { alt: ["paragraph", "reference", "blockquote", "list"] });
  md.renderer.rules.math_inline = (tokens: Token[], idx: number) => renderTex(tokens[idx].content, false);
  md.renderer.rules.math_display_inline = (tokens: Token[], idx: number) => renderTex(tokens[idx].content, true);
  md.renderer.rules.math_block = (tokens: Token[], idx: number) => `<div class="math-block">${renderTex(tokens[idx].content, true)}</div>\n`;
}

function createMarkdownIt(): MarkdownItT {
  const m = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });
  m.use(mathPlugin);
  // 中文：讓 **粗體**緊接全形標點或中文字時也能正確結束（CommonMark 的 CJK 問題）
  m.use(cjkFriendly);
  return m;
}

const md = createMarkdownIt();
/**
 * 檢查器用的解析器：規則和顯示時完全一樣，只是不把跳脫字元合併回一般文字——
 * `\$\$` 顯示成字面上的 $$，檢查時才分得出它不是公式符號。
 */
const scanMd = createMarkdownIt();
scanMd.core.ruler.disable("text_join");

const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const lang = token.info.trim().split(/\s+/)[0].toLowerCase();
  if (lang === "mermaid") {
    return `<div class="mermaid-block" data-code="${escapeHtml(token.content)}"><div class="placeholder">流程圖載入中…</div></div>\n`;
  }
  if (lang === "smiles") {
    return `<div class="smiles-block" data-smiles="${escapeHtml(token.content.trim())}"><div class="placeholder">結構式載入中…</div></div>\n`;
  }
  if (lang === "reaction") {
    return `<div class="reaction-block" data-code="${escapeHtml(token.content)}"><div class="placeholder">反應式載入中…</div></div>\n`;
  }
  return defaultFence(tokens, idx, options, env, self);
};

const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  // markdown-it 會把路徑編碼（空格 → %20），對照表裡存的是原本的路徑，所以兩種都查
  const src = String(token.attrGet("src") ?? "");
  const raw = safeDecodeUri(src);
  const resolver = (env as { resolveAsset?: AssetResolver }).resolveAsset;
  const url = resolver?.(src) ?? (raw !== src ? resolver?.(raw) : undefined);
  if (url) token.attrSet("src", url);
  token.attrSet("data-path", raw);
  token.attrSet("loading", "lazy");
  return defaultImage(tokens, idx, options, env, self);
};

/**
 * 只解析、不輸出 HTML：學習包檢查器與圖片收集用，判斷「哪些行是程式碼、引用了哪些圖」和顯示時完全一致
 * （引文、巢狀、縮排、列表裡的程式碼、參照式圖片都照 markdown-it 的規則）。
 */
export function parseMarkdown(text: string, references?: MarkdownReferences): Token[] {
  return scanMd.parse(text, references ? { references: { ...references } } : {});
}

/** 參照式連結的定義（[名稱]: 路徑），markdown-it 存放的格式 */
export type MarkdownReferences = Record<string, { href: string; title: string }>;

/**
 * 收集一份文件裡所有的參照式定義。投影片逐頁顯示時，定義對整份投影片有效（和 Marp 一樣）：
 * 先從整份投影片收集，每一頁顯示、載入圖片時都帶著這份定義。
 */
export function collectReferences(text: string): MarkdownReferences {
  const env: { references?: MarkdownReferences } = {};
  md.parse(text, env);
  return env.references ?? {};
}

/** 連結網址轉回原本的寫法（markdown-it 會把空白、中文編碼成 %XX） */
export function linkTextOf(url: string): string {
  return scanMd.normalizeLinkText(url);
}

export function renderMarkdown(text: string, resolveAsset?: AssetResolver, references?: MarkdownReferences): string {
  // markdown-it 解析時會把這一份文件的定義加進 references（同名的以先出現的為準），所以每次給一份複本
  return md.render(text, references ? { resolveAsset, references: { ...references } } : { resolveAsset });
}

/** 單行內容（圖說等）：支援 $數學$、粗體，不產生段落。 */
export function renderInlineMarkdown(text: string): string {
  return md.renderInline(text);
}

// ---- 非同步元件：mermaid、smiles ----
let mermaidReady: Promise<typeof import("mermaid").default> | null = null;
function loadMermaid() {
  if (!mermaidReady) {
    mermaidReady = import("mermaid").then((m) => {
      m.default.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "neutral",
        fontFamily: "inherit",
        // neutral 主題的 xychart 線條是淺灰色，幾乎看不到：改用清楚的顏色（學習總導師的分數趨勢圖）
        themeVariables: { xyChart: { plotColorPalette: "#2f5bd3, #f59e0b, #047857, #c2410c, #8b5cf6, #0891b2" } },
      });
      return m.default;
    });
  }
  return mermaidReady;
}

/** 心智圖節點的形狀語法：((圓))、(圓角)、[方]、{{六角}}、))爆炸((、)雲(，前面可以有 id */
const MINDMAP_SHAPE = /^[^\s()[\]{}"]*(\(\(.*\)\)|\(.*\)|\[.*\]|\{\{.*\}\}|\)\).*\(\(|\).*\()$/;

/**
 * 算繪前的修正（SPEC §11.1）：Mermaid 心智圖把半形括號當成節點形狀，「(n-2)×180°」這種文字會整張畫不出來。
 * 心智圖裡含括號、但不是形狀語法的節點，自動加上引號：["(n-2)×180°"]。行數不變，錯誤訊息的行號照樣對得上。
 */
export function fixMermaid(code: string): string {
  const lines = code.split("\n");
  const head = lines.findIndex((l) => l.trim() && !l.trim().startsWith("%%"));
  if (head < 0 || !/^mindmap\b/.test(lines[head].trim())) return code;
  return lines
    .map((line, i) => {
      if (i <= head) return line;
      const m = /^(\s*)(.*?)\s*$/.exec(line)!;
      const text = m[2];
      if (!text || text.startsWith("::") || text.startsWith("%%") || !/[()[\]{}]/.test(text) || MINDMAP_SHAPE.test(text)) return line;
      return `${m[1]}["${text.replace(/"/g, "＂")}"]`;
    })
    .join("\n");
}

let mermaidSeq = 0;
export async function renderMermaid(code: string): Promise<string> {
  const mermaid = await loadMermaid();
  const id = `mmd-${Date.now().toString(36)}-${mermaidSeq++}`;
  try {
    const { svg } = await mermaid.render(id, fixMermaid(code));
    return svg;
  } catch (e) {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    throw e;
  }
}

export async function renderSmiles(smiles: string, width = 280, height = 200): Promise<SVGSVGElement> {
  const mod = await import("smiles-drawer");
  const SmilesDrawer = (mod as unknown as { default: typeof import("smiles-drawer").default }).default ?? mod;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const drawer = new SmilesDrawer.SvgDrawer({ width, height, compactDrawing: false, terminalCarbons: true, explicitHydrogens: false });
  await new Promise<void>((resolve, reject) => {
    SmilesDrawer.parse(
      smiles,
      (tree) => {
        try {
          drawer.draw(tree, svg, "light");
          resolve();
        } catch (e) {
          reject(e);
        }
      },
      (err) => reject(err),
    );
  });
  return svg;
}

/** 把容器內的 mermaid / smiles 佔位畫出來。 */
export async function hydrate(root: HTMLElement): Promise<void> {
  const jobs: Promise<void>[] = [];
  root.querySelectorAll<HTMLElement>(".mermaid-block:not([data-done])").forEach((el) => {
    el.dataset.done = "1";
    const code = el.dataset.code ?? "";
    jobs.push(
      renderMermaid(code)
        .then((svg) => {
          el.innerHTML = svg;
        })
        .catch((e) => {
          // 語法有誤：說明第幾行，並顯示原始碼（不要整塊空白）
          const line = /line (\d+)/i.exec(String((e as Error).message ?? e))?.[1];
          el.innerHTML = `<div class="render-error"><b>工具圖語法有誤${line ? `：第 ${line} 行` : ""}</b><pre>${escapeHtml(code)}</pre></div>`;
        }),
    );
  });
  root.querySelectorAll<HTMLElement>(".smiles-block:not([data-done])").forEach((el) => {
    el.dataset.done = "1";
    const smiles = el.dataset.smiles ?? "";
    jobs.push(
      renderSmiles(smiles)
        .then((svg) => {
          el.innerHTML = "";
          el.appendChild(svg);
          const cap = document.createElement("div");
          cap.className = "smiles-caption";
          cap.textContent = smiles;
          el.appendChild(cap);
        })
        .catch(() => {
          el.innerHTML = `<pre class="render-error">無法解析的 SMILES：${escapeHtml(smiles)}</pre>`;
        }),
    );
  });
  root.querySelectorAll<HTMLElement>(".reaction-block:not([data-done])").forEach((el) => {
    el.dataset.done = "1";
    jobs.push(
      renderReactionBlock(el.dataset.code ?? "")
        .then((html) => {
          el.innerHTML = html;
        })
        .catch((e: unknown) => {
          el.innerHTML = `<pre class="render-error">反應式畫不出來：${escapeHtml(String((e as Error).message ?? e)).slice(0, 300)}</pre>`;
        }),
    );
  });
  await Promise.all(jobs);
}

/** ```reaction 區塊 → 反應式 SVG；語法錯誤與畫不出來的 SMILES 列在下方。化學模組只在第一次用到時載入。 */
export async function renderReactionBlock(code: string): Promise<string> {
  const [{ parseReaction, reactionToSpec }, { renderChem }] = await Promise.all([import("../chem/reaction"), import("../chem/render")]);
  const parsed = parseReaction(code);
  const problems = parsed.errors.map((e) => `第 ${e.line} 行：${e.message}`);
  let svg = "";
  if (parsed.rows.length) {
    const r = await renderChem(reactionToSpec(parsed));
    svg = r.svg;
    problems.push(...r.warnings);
  }
  const list = problems.length ? `<ul class="render-error reaction-errors">${problems.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` : "";
  return `<div class="reaction-svg">${svg}</div>${list}`;
}

function safeDecodeUri(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}
