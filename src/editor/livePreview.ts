/**
 * CodeMirror 6 的「即時預覽」（類似 Obsidian）：
 * Markdown 原始碼是唯一的資料來源（行號穩定，agent 的行式更新與 diff 才可靠），
 * 但游標不在的區塊會直接顯示渲染結果：$數學式$、$$公式$$、圖檔、```mermaid、```smiles、表格。
 * 游標移進去（或點一下渲染結果）就會顯示原始碼。
 */
import { Facet, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { hydrate, renderInlineMarkdown, renderMarkdown, renderTex } from "../lib/markdown";

/** 編輯器有沒有焦點：沒有焦點時（例如 agent 正在寫、或玩家在用對話框）全部顯示渲染結果。 */
const focusEffect = StateEffect.define<boolean>();
const focusField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(focusEffect)) return e.value;
    return v;
  },
});
const focusTracker = EditorView.focusChangeEffect.of((_state, focusing) => focusEffect.of(focusing));
import { FIGURE_LINE_RE } from "../figure/svgFile";
import { parseVideoLine, videoLine } from "../figure/video";
import { buildVideoBlock } from "./videoBlock";

export type BlockKind = "figure" | "video" | "mermaid" | "smiles" | "reaction" | "math" | "table" | "inline-math";

/** 圖片上的額外按鈕（SPEC §11）：✂ 裁切、🪄 AI 微調、🏷 請 AI 重新標註 */
export type FigureAction = "crop" | "refine" | "relabel";

const FIGURE_ACTION_LABEL: Record<FigureAction, { text: string; title: string }> = {
  crop: { text: "✂ 裁切", title: "裁切這張圖（產生新的圖檔，按 ↶ 可以復原）" },
  refine: { text: "🪄 AI 微調", title: "說出要改的地方，AI 以這張圖為參考重畫" },
  relabel: { text: "🏷 重新標註", title: "請 AI 把標籤重新放到正確的位置" },
};

export interface PreviewHandlers {
  resolveAsset(path: string): string | undefined;
  /** 點了區塊上的「編輯」按鈕 */
  edit(kind: BlockKind, from: number, to: number, content: string, extra?: string): void;
  /** 這張圖可以用哪些額外按鈕（依圖檔來源） */
  figureActions?(path: string): FigureAction[];
  figureAction?(action: FigureAction, from: number, to: number, path: string, caption: string): void;
  /** 白板裡的影片（SPEC §9.2）：本機影片的播放網址 */
  media?(path: string): Promise<{ url: string; release(): void } | null>;
}

export const previewHandlers = Facet.define<PreviewHandlers, PreviewHandlers | null>({
  combine: (v) => v[0] ?? null,
});

export const previewEnabled = Facet.define<boolean, boolean>({ combine: (v) => (v.length ? v[v.length - 1] : true) });

interface Block {
  kind: BlockKind;
  from: number;
  to: number;
  content: string; // 給 widget 的內容
  extra?: string; // 圖檔路徑、圖說等
}

const EDIT_LABEL: Record<BlockKind, string> = {
  figure: "✎ 編輯圖",
  video: "✎ 編輯影片",
  mermaid: "✎ 編輯工具圖",
  smiles: "✎ 編輯結構式",
  reaction: "",
  math: "✎ 編輯公式",
  table: "✎ 編輯表格",
  "inline-math": "",
};

class BlockWidget extends WidgetType {
  constructor(readonly block: Block) {
    super();
  }
  eq(other: BlockWidget): boolean {
    return other.block.kind === this.block.kind && other.block.content === this.block.content && other.block.extra === this.block.extra && other.block.from === this.block.from;
  }
  toDOM(view: EditorView): HTMLElement {
    const b = this.block;
    const handlers = view.state.facet(previewHandlers);
    if (b.kind === "video") return videoDOM(view, b, handlers);
    const wrap = document.createElement("div");
    wrap.className = `cm-preview-block cm-preview-${b.kind}`;
    const body = document.createElement("div");
    body.className = "cm-preview-body md";
    if (b.kind === "figure") {
      const img = document.createElement("img");
      const url = handlers?.resolveAsset(b.extra ?? "");
      if (url) img.src = url;
      else img.alt = `找不到圖檔：${b.extra}`;
      img.alt = b.content || "圖";
      img.draggable = false;
      body.appendChild(img);
      if (b.content) {
        const cap = document.createElement("div");
        cap.className = "cm-figure-caption";
        cap.innerHTML = renderInlineMarkdown(b.content);
        body.appendChild(cap);
      }
    } else if (b.kind === "math") {
      body.innerHTML = renderTex(b.content, true);
    } else if (b.kind === "table") {
      body.innerHTML = renderMarkdown(b.content, handlers?.resolveAsset);
    } else {
      const fence = b.kind;
      body.innerHTML = renderMarkdown("```" + fence + "\n" + b.content + "\n```", handlers?.resolveAsset);
      void hydrate(body);
    }
    wrap.appendChild(body);
    body.addEventListener("mousedown", (e) => e.preventDefault());
    if (b.kind === "math" && handlers) {
      // 點公式 → 直接開數學式視窗（平板上比改 LaTeX 原始碼方便；原始碼可用方向鍵移進來看）
      body.title = "點一下編輯公式";
      body.classList.add("clickable");
      body.addEventListener("click", (e) => {
        e.preventDefault();
        handlers.edit(b.kind, b.from, b.to, b.content, b.extra);
      });
    } else {
      // 其他區塊：點渲染結果 → 游標移到原始碼
      body.addEventListener("click", () => {
        view.dispatch({ selection: { anchor: Math.min(b.from, view.state.doc.length) } });
        view.focus();
      });
    }
    if (EDIT_LABEL[b.kind]) {
      const button = (text: string, title: string, run: () => void) => {
        const btn = document.createElement("button");
        btn.className = "cm-preview-edit";
        btn.type = "button";
        btn.textContent = text;
        btn.title = title;
        btn.addEventListener("mousedown", (e) => e.preventDefault());
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          run();
        });
        return btn;
      };
      const edit = button(EDIT_LABEL[b.kind], EDIT_LABEL[b.kind].replace("✎ ", ""), () => handlers?.edit(b.kind, b.from, b.to, b.content, b.extra));
      const extra = b.kind === "figure" && handlers?.figureActions ? handlers.figureActions(b.extra ?? "") : [];
      if (extra.length) {
        // 圖片：一排按鈕（不適用的不顯示）
        const bar = document.createElement("div");
        bar.className = "cm-preview-actions";
        bar.appendChild(edit);
        for (const a of extra)
          bar.appendChild(button(FIGURE_ACTION_LABEL[a].text, FIGURE_ACTION_LABEL[a].title, () => handlers?.figureAction?.(a, b.from, b.to, b.extra ?? "", b.content)));
        wrap.appendChild(bar);
      } else wrap.appendChild(edit);
    }
    return wrap;
  }
  ignoreEvent(): boolean {
    return true;
  }
  destroy(dom: HTMLElement): void {
    (dom as HTMLElement & { _destroy?: () => void })._destroy?.();
  }
  get estimatedHeight(): number {
    return this.block.kind === "figure" ? 320 : this.block.kind === "video" ? 300 : this.block.kind === "math" ? 60 : 160;
  }
}

/**
 * 影片區塊（SPEC §9.2）：本機影片的播放器（設為開始／結束直接改這一行）、線上影片的卡片。
 * 點播放器不會把游標移進原始碼（才能操作播放器）；要改說明或範圍用「✎ 編輯影片」。
 */
function videoDOM(view: EditorView, b: Block, handlers: PreviewHandlers | null): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "cm-preview-block cm-preview-video";
  const ref = parseVideoLine(b.extra ?? "");
  if (!ref) return wrap;
  const block = buildVideoBlock(ref, {
    media: handlers?.media,
    setRange: ref.online
      ? undefined
      : (start, end) => {
          // AI 正在使用白板（唯讀）時不改；這一行已經變了（例如別處剛改過）也不改
          if (view.state.readOnly) return;
          const line = view.state.doc.lineAt(Math.min(b.from, view.state.doc.length));
          if (line.text !== b.extra) return;
          view.dispatch({ changes: { from: line.from, to: line.to, insert: videoLine({ ...ref, start, end }) } });
        },
  });
  wrap.appendChild(block.el);
  if (handlers) {
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "cm-preview-edit";
    edit.textContent = EDIT_LABEL.video;
    edit.addEventListener("mousedown", (e) => e.preventDefault());
    edit.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handlers.edit("video", b.from, b.to, b.content, b.extra);
    });
    wrap.appendChild(edit);
  }
  (wrap as HTMLElement & { _destroy?: () => void })._destroy = block.destroy;
  return wrap;
}

class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly pos: number,
  ) {
    super();
  }
  eq(other: InlineMathWidget): boolean {
    return other.tex === this.tex && other.pos === this.pos;
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-inline-math";
    span.innerHTML = renderTex(this.tex, false);
    span.title = "點一下編輯公式";
    const handlers = view.state.facet(previewHandlers);
    span.addEventListener("mousedown", (e) => e.preventDefault());
    span.addEventListener("click", (e) => {
      e.preventDefault();
      if (handlers) {
        // 句中公式：開數學式視窗，存檔時只取代這一段 $...$
        handlers.edit("inline-math", this.pos, this.pos + this.tex.length + 2, this.tex);
      } else {
        view.dispatch({ selection: { anchor: this.pos + 1 } });
        view.focus();
      }
    });
    return span;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** 掃描文件，找出可以預覽的區塊。 */
export function scanBlocks(state: EditorState): Block[] {
  const doc = state.doc;
  const blocks: Block[] = [];
  let i = 1;
  while (i <= doc.lines) {
    const line = doc.line(i);
    const text = line.text;
    const trimmed = text.trim();
    // ``` 圍欄
    const fence = /^(`{3,}|~{3,})\s*([\w-]*)/.exec(trimmed);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2].toLowerCase();
      let j = i + 1;
      while (j <= doc.lines && !doc.line(j).text.trim().startsWith(marker)) j++;
      if (j > doc.lines) break; // 沒有結尾：不預覽
      if (lang === "mermaid" || lang === "smiles" || lang === "reaction") {
        const content = j > i + 1 ? doc.sliceString(doc.line(i + 1).from, doc.line(j - 1).to) : "";
        blocks.push({ kind: lang, from: line.from, to: doc.line(j).to, content });
      }
      i = j + 1;
      continue;
    }
    // $$ 區塊
    if (trimmed.startsWith("$$")) {
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        blocks.push({ kind: "math", from: line.from, to: line.to, content: trimmed.slice(2, -2).trim() });
        i++;
        continue;
      }
      if (trimmed === "$$") {
        let j = i + 1;
        while (j <= doc.lines && !doc.line(j).text.trim().endsWith("$$")) j++;
        if (j > doc.lines) break;
        const endText = doc.line(j).text.trim();
        const inner: string[] = [];
        for (let k = i + 1; k < j; k++) inner.push(doc.line(k).text);
        if (endText !== "$$") inner.push(endText.slice(0, -2));
        blocks.push({ kind: "math", from: line.from, to: doc.line(j).to, content: inner.join("\n").trim() });
        i = j + 1;
        continue;
      }
    }
    // 影片（獨立一行，SPEC §9.2）：要在圖檔之前判斷（media/x.mp4#t=… 也符合圖檔的寫法）
    const vid = parseVideoLine(text);
    if (vid) {
      blocks.push({ kind: "video", from: line.from, to: line.to, content: vid.caption, extra: text });
      i++;
      continue;
    }
    // 圖檔（獨立一行）
    const fig = FIGURE_LINE_RE.exec(text);
    if (fig) {
      blocks.push({ kind: "figure", from: line.from, to: line.to, content: fig[1], extra: fig[2] });
      i++;
      continue;
    }
    // 表格：| ... | 且下一行是分隔線
    if (trimmed.startsWith("|") && i < doc.lines && /^\|?\s*:?-{2,}/.test(doc.line(i + 1).text.trim())) {
      let j = i + 1;
      while (j + 1 <= doc.lines && doc.line(j + 1).text.trim().startsWith("|")) j++;
      blocks.push({ kind: "table", from: line.from, to: doc.line(j).to, content: doc.sliceString(line.from, doc.line(j).to) });
      i = j + 1;
      continue;
    }
    i++;
  }
  return blocks;
}

function inlineMath(text: string, offset: number): Array<{ from: number; to: number; tex: string }> {
  const out: Array<{ from: number; to: number; tex: string }> = [];
  const re = /(?<![\\$])\$(?!\$)([^$\n]+?)(?<!\\)\$(?!\$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ from: offset + m.index, to: offset + m.index + m[0].length, tex: m[1] });
  return out;
}

function buildDecorations(state: EditorState): DecorationSet {
  if (!state.facet(previewEnabled)) return Decoration.none;
  const sel = state.selection.main;
  const focused = state.field(focusField, false) ?? false;
  const touches = (from: number, to: number) => focused && sel.from <= to && sel.to >= from;
  const blocks = scanBlocks(state);
  const builder = new RangeSetBuilder<Decoration>();
  const covered: Array<[number, number]> = [];
  for (const b of blocks) covered.push([b.from, b.to]);
  const items: Array<{ from: number; to: number; deco: Decoration }> = [];
  for (const b of blocks) {
    if (touches(b.from, b.to)) continue;
    items.push({ from: b.from, to: b.to, deco: Decoration.replace({ widget: new BlockWidget(b), block: true }) });
  }
  // 行內數學（不在區塊內、游標不在上面）
  for (let i = 1; i <= state.doc.lines; i++) {
    const line = state.doc.line(i);
    if (covered.some(([f, t]) => line.from >= f && line.to <= t)) continue;
    if (/^\s*(`{3,}|~{3,})/.test(line.text)) continue;
    for (const m of inlineMath(line.text, line.from)) {
      // 句中公式：游標在公式「裡面」才顯示原始碼（剛打完結尾的 $、或從視窗改完時，游標停在公式後面，直接顯示渲染結果）
      if (focused && sel.from < m.to && sel.to > m.from) continue;
      items.push({ from: m.from, to: m.to, deco: Decoration.replace({ widget: new InlineMathWidget(m.tex, m.from) }) });
    }
  }
  // 圍欄內部不能有行內數學：上面已用 covered 排除區塊，但未預覽的 code fence 也要排除
  items.sort((a, b) => a.from - b.from || a.to - b.to);
  let lastTo = -1;
  for (const it of items) {
    if (it.from < lastTo) continue;
    builder.add(it.from, it.to, it.deco);
    lastTo = it.to;
  }
  return builder.finish();
}

const previewField = StateField.define<DecorationSet>({
  create: (state) => buildDecorations(state),
  update(deco, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.effects.some((e) => e.is(focusEffect)) ||
      tr.startState.facet(previewEnabled) !== tr.state.facet(previewEnabled)
    )
      return buildDecorations(tr.state);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function livePreview(handlers: PreviewHandlers): Extension {
  return [previewHandlers.of(handlers), focusField, focusTracker, previewField];
}

/** 找出包含 pos 的區塊（給工具列「編輯游標所在的區塊」用）。 */
export function blockAt(state: EditorState, pos: number): Block | undefined {
  return scanBlocks(state).find((b) => pos >= b.from && pos <= b.to);
}
