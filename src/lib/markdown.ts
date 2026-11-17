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

const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });
md.use(mathPlugin);
// 中文：讓 **粗體**緊接全形標點或中文字時也能正確結束（CommonMark 的 CJK 問題）
md.use(cjkFriendly);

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

export function renderMarkdown(text: string, resolveAsset?: AssetResolver): string {
  return md.render(text, { resolveAsset });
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
      m.default.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", fontFamily: "inherit" });
      return m.default;
    });
  }
  return mermaidReady;
}

let mermaidSeq = 0;
export async function renderMermaid(code: string): Promise<string> {
  const mermaid = await loadMermaid();
  const id = `mmd-${Date.now().toString(36)}-${mermaidSeq++}`;
  try {
    const { svg } = await mermaid.render(id, code);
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
          el.innerHTML = `<pre class="render-error">流程圖語法錯誤：${escapeHtml(String((e as Error).message ?? e)).slice(0, 300)}</pre>`;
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
