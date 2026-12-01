// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * CodeMirror 6 的「即時預覽」（類似 Obsidian）：
 * Markdown 原始碼是唯一的資料來源（行號穩定，agent 的行式更新與 diff 才可靠），
 * 但游標不在的區塊會直接顯示渲染結果：$數學式$、$$公式$$、圖檔、```mermaid、```smiles、表格。
 * 游標移進去（或點一下渲染結果）就會顯示原始碼。
 */
import { Facet, RangeSet, RangeSetBuilder, RangeValue, StateEffect, StateField, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { hasBlockMarkers, hydrate, parseBlocks, renderInlineMarkdown, renderMarkdown, renderTex } from "../lib/markdown";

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
import { animationControls, type NarrationControl } from "../figure/animPlayer";
import { parseInteractiveLine } from "../interactive/paths";

export type BlockKind = "figure" | "video" | "interactive" | "mermaid" | "smiles" | "reaction" | "math" | "table" | "inline-math";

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
  /** 動畫圖（SPEC §11.3）：可以內嵌的 <svg>（才能暫停、重播）；不是動畫回傳 null，照常用 <img> */
  animatedFigure?(path: string): SVGSVGElement | null;
  /** 有旁白的動畫（SPEC §11.6）：控制列的「🔊 有旁白播放」、字幕、「🔄 配音」；沒有旁白回傳 null */
  narration?(path: string): NarrationControl | null;
  /** 📷 截圖到白板（SPEC §11.5）：本機影片 src 在 time 秒的畫面，放在 after（影片那一行）之後 */
  videoSnapshot?(src: string, time: number, after: number): void;
  /**
   * 互動網頁（SPEC §9.3）：把隔離的區塊放進 el（target 是括號裡的寫法，含 #起始值）；回傳拿掉時要做的事。
   * 沒有時只顯示圖說
   */
  interactive?(el: HTMLElement, target: string, caption: string): (() => void) | null;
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
  // 互動網頁沒有編輯按鈕：人不編輯 HTML，要改請 AI 改（SPEC §9.3）
  interactive: "",
  mermaid: "✎ 編輯工具圖",
  smiles: "✎ 編輯結構式",
  reaction: "",
  math: "✎ 編輯公式",
  table: "✎ 編輯表格",
  "inline-math": "",
};

/**
 * 畫面上這個區塊現在在文件裡的位置（posAtDOM）：上面打字後位置會變，但畫面不重建（eq 不比位置），
 * 所以按鈕、點擊要在那時候才找位置；dom 是區塊裡的任何元素（畫好的內容可能搬到新的區塊：見 rendered）。
 * 找不到、內容已經不一樣時 null（不動作）。
 * 第 35 輪審查：原本 eq 也比位置，在圖上方打一個字就重建，暫停的動畫從頭播放（影片也是）
 */
function currentBlock(view: EditorView, dom: Element, b: Block): Block | null {
  let pos: number;
  try {
    pos = view.posAtDOM(dom);
  } catch {
    return null;
  }
  const cur = blockAt(view.state, pos);
  return cur && cur.kind === b.kind && cur.content === b.content && cur.extra === b.extra ? cur : null;
}

/**
 * 每個編輯器裡畫好的區塊內容（區塊的編號 → 內容；編號見 blocksField）：CodeMirror 重建同一個區塊時（例如 AI 在圖
 * 那一行的開頭插入段落：改到的範圍碰到區塊，它就重新畫），新的區塊把畫好的內容搬過去沿用，動畫、影片的播放狀態留著
 * （Chrome 實測：搬移的 <svg> 時間、暫停都留著；重建時新的區塊先畫好，舊的才拿掉）。第 36 輪審查
 */
const rendered = new WeakMap<EditorView, Map<string, HTMLElement>>();

/** 還在畫面上的、同一個區塊畫好的內容（拿來搬到新的區塊） */
function takeRendered(view: EditorView, key: string): HTMLElement | null {
  const el = rendered.get(view)?.get(key);
  return el?.isConnected ? el : null;
}

/** 記下畫好的內容；回傳區塊拿掉時要做的事（內容已經搬到新的區塊時不做；release 是影片之類的清理） */
function keepRendered(view: EditorView, key: string, wrap: HTMLElement, el: HTMLElement, release?: () => void): () => void {
  let map = rendered.get(view);
  if (!map) rendered.set(view, (map = new Map()));
  map.set(key, el);
  const owned = map;
  return () => {
    if (!wrap.contains(el)) return;
    if (owned.get(key) === el) owned.delete(key);
    release?.();
  };
}

type WithDestroy = HTMLElement & { _destroy?: () => void };

/**
 * 區塊的外層：上下用內距留出和區塊之間的間距，不用 margin（CodeMirror 量區塊的高度時不算 margin，每多一個區塊，下面的字就比
 * 它記的位置多往下 8px，點擊點到下一行、左邊的來源標記也跟著歪；2026-11-26 使用者回報）。
 * 區塊畫好之後才變高（大圖慢慢載入、字型晚一點載入）時請 CodeMirror 重新量（它只看得到 DOM 的變動，看不到圖片載入）
 */
function outerBlock(view: EditorView, inner: WithDestroy): HTMLElement {
  const outer: WithDestroy = document.createElement("div");
  outer.className = "cm-preview-outer";
  outer.appendChild(inner);
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => view.requestMeasure()) : null;
  resize?.observe(inner);
  outer._destroy = () => {
    resize?.disconnect();
    inner._destroy?.();
  };
  return outer;
}

class BlockWidget extends WidgetType {
  /** key：區塊的編號（blocksField：跟著這個區塊的文字走，內容改了才換；見 rendered） */
  constructor(
    readonly block: Block,
    readonly key: string,
  ) {
    super();
  }
  /** 位置不比（見 currentBlock）：內容一樣就沿用畫面，動畫、影片的播放狀態留著 */
  eq(other: BlockWidget): boolean {
    return other.key === this.key;
  }
  toDOM(view: EditorView): HTMLElement {
    const b = this.block;
    const handlers = view.state.facet(previewHandlers);
    if (b.kind === "video") return outerBlock(view, videoDOM(view, b, handlers, this.key));
    if (b.kind === "interactive") return outerBlock(view, interactiveDOM(b, handlers));
    const wrap: WithDestroy = document.createElement("div");
    wrap.className = `cm-preview-block cm-preview-${b.kind}`;
    const body = takeRendered(view, this.key) ?? renderBody(view, b, handlers);
    wrap.appendChild(body);
    wrap._destroy = keepRendered(view, this.key, wrap, body);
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
      const withBlock = (run: (cur: Block) => void) => () => {
        const cur = currentBlock(view, wrap, b);
        if (cur) run(cur);
      };
      const actionsNow = () => (b.kind === "figure" && handlers?.figureActions ? handlers.figureActions(b.extra ?? "") : []);
      const controls = (extra: FigureAction[]): HTMLElement => {
        const edit = button(
          EDIT_LABEL[b.kind],
          EDIT_LABEL[b.kind].replace("✎ ", ""),
          withBlock((cur) => handlers?.edit(cur.kind, cur.from, cur.to, cur.content, cur.extra)),
        );
        if (!extra.length) return edit;
        // 圖片：一排按鈕（不適用的不顯示）
        const bar = document.createElement("div");
        bar.className = "cm-preview-actions";
        bar.appendChild(edit);
        for (const a of extra)
          bar.appendChild(
            button(
              FIGURE_ACTION_LABEL[a].text,
              FIGURE_ACTION_LABEL[a].title,
              withBlock((cur) => handlers?.figureAction?.(a, cur.from, cur.to, cur.extra ?? "", cur.content)),
            ),
          );
        return bar;
      };
      let shownActions = actionsNow();
      let el = controls(shownActions);
      wrap.appendChild(el);
      if (b.kind === "figure") {
        // 圖片的按鈕照「當下」能用的重排：畫好預覽之後在設定拿掉產圖模型，指到圖上時 🪄 AI 微調就不見（第 66 輪後的審查）。
        // 只換按鈕，圖本身（動畫、影片的播放狀態）不動
        wrap.addEventListener("pointerenter", () => {
          const next = actionsNow();
          if (next.join() === shownActions.join()) return;
          shownActions = next;
          const fresh = controls(next);
          el.replaceWith(fresh);
          el = fresh;
        });
      }
    }
    return outerBlock(view, wrap);
  }
  ignoreEvent(): boolean {
    return true;
  }
  destroy(dom: HTMLElement): void {
    (dom as WithDestroy)._destroy?.();
  }
  get estimatedHeight(): number {
    return this.block.kind === "figure" ? 320 : this.block.kind === "video" ? 300 : this.block.kind === "interactive" ? 410 : this.block.kind === "math" ? 60 : 160;
  }
}

/** 區塊畫出來的內容（圖、動畫、公式、表格、工具圖……）；點擊用現在的位置（內容可能搬到新的區塊） */
function renderBody(view: EditorView, b: Block, handlers: PreviewHandlers | null): HTMLElement {
  const body = document.createElement("div");
  body.className = "cm-preview-body md";
  /** 現在的位置（上面打字後會變） */
  const here = () => currentBlock(view, body, b);
  if (b.kind === "figure") {
    const anim = handlers?.animatedFigure?.(b.extra ?? "") ?? null;
    if (anim) {
      // 動畫：內嵌 SVG，下面一排 ⏸ 暫停、⟲ 重播
      anim.setAttribute("aria-label", b.content || "動畫");
      body.appendChild(anim);
      body.appendChild(animationControls(anim, handlers?.narration?.(b.extra ?? "")));
    } else {
      const img = document.createElement("img");
      const url = handlers?.resolveAsset(b.extra ?? "");
      if (url) img.src = url;
      else img.alt = `找不到圖檔：${b.extra}`;
      img.alt = b.content || "圖";
      img.draggable = false;
      body.appendChild(img);
    }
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
  body.addEventListener("mousedown", (e) => e.preventDefault());
  if (b.kind === "math" && handlers) {
    // 點公式 → 直接開數學式視窗（平板上比改 LaTeX 原始碼方便；原始碼可用方向鍵移進來看）
    body.title = "點一下編輯公式";
    body.classList.add("clickable");
    body.addEventListener("click", (e) => {
      e.preventDefault();
      const cur = here();
      if (cur) handlers.edit(cur.kind, cur.from, cur.to, cur.content, cur.extra);
    });
  } else {
    // 其他區塊：點渲染結果 → 游標移到原始碼
    body.addEventListener("click", () => {
      const cur = here();
      if (!cur) return;
      view.dispatch({ selection: { anchor: cur.from } });
      view.focus();
    });
  }
  return body;
}

/**
 * 互動網頁的區塊（SPEC §9.3）：隔離的 iframe 由白板提供（handlers.interactive）。不搬到重建的區塊：
 * 搬動 iframe 會重新載入，重建時重新開始（接著存的進度）。點區塊不會把游標移進原始碼（才能操作網頁）
 */
function interactiveDOM(b: Block, handlers: PreviewHandlers | null): HTMLElement {
  const wrap: WithDestroy = document.createElement("div");
  wrap.className = "cm-preview-block cm-preview-interactive";
  const release = handlers?.interactive?.(wrap, b.extra ?? "", b.content) ?? null;
  if (!release) wrap.textContent = `🧪 ${b.content || "互動模擬"}`;
  wrap._destroy = () => release?.();
  return wrap;
}

/**
 * 影片區塊（SPEC §9.2）：本機影片的播放器（設為開始／結束直接改這一行）、線上影片的卡片。
 * 點播放器不會把游標移進原始碼（才能操作播放器）；要改說明或範圍用「✎ 編輯影片」。
 * 播放器和圖一樣：同一個區塊重建時搬過去沿用（rendered）
 */
function videoDOM(view: EditorView, b: Block, handlers: PreviewHandlers | null, key: string): HTMLElement {
  const wrap: WithDestroy = document.createElement("div");
  wrap.className = "cm-preview-block cm-preview-video";
  const ref = parseVideoLine(b.extra ?? "");
  if (!ref) return wrap;
  let player = takeRendered(view, key) as (HTMLElement & { _release?: () => void }) | null;
  if (!player) {
    const block = buildVideoBlock(ref, {
      media: handlers?.media,
      setRange: ref.online
        ? undefined
        : (start, end) => {
            // AI 正在使用白板（唯讀）時不改；這一行已經變了（例如別處剛改過、找不到現在的位置）也不改
            const cur = currentBlock(view, block.el, b);
            if (view.state.readOnly || !cur) return;
            view.dispatch({ changes: { from: cur.from, to: cur.to, insert: videoLine({ ...ref, start, end }) } });
          },
      snapshot:
        ref.online || !handlers?.videoSnapshot
          ? undefined
          : (time) => {
              // AI 正在使用白板（唯讀）時不截；放在這支影片現在的位置之後
              const cur = currentBlock(view, block.el, b);
              if (view.state.readOnly || !cur) return;
              handlers.videoSnapshot!(ref.src, time, cur.to);
            },
    });
    player = Object.assign(block.el, { _release: block.destroy });
  }
  wrap.appendChild(player);
  wrap._destroy = keepRendered(view, key, wrap, player, player._release);
  if (handlers) {
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "cm-preview-edit";
    edit.textContent = EDIT_LABEL.video;
    edit.addEventListener("mousedown", (e) => e.preventDefault());
    edit.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cur = currentBlock(view, wrap, b);
      if (cur) handlers.edit("video", cur.from, cur.to, cur.content, cur.extra);
    });
    wrap.appendChild(edit);
  }
  return wrap;
}

class InlineMathWidget extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }
  /** 位置不比（和 BlockWidget 一樣）：前面打字時不重新排版公式 */
  eq(other: InlineMathWidget): boolean {
    return other.tex === this.tex;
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
      // 現在的位置（前面打字後會變）；那裡已經不是這個公式時不動作
      let pos: number;
      try {
        pos = view.posAtDOM(span);
      } catch {
        return;
      }
      if (view.state.sliceDoc(pos, pos + this.tex.length + 2) !== `$${this.tex}$`) return;
      if (handlers) {
        // 句中公式：開數學式視窗，存檔時只取代這一段 $...$
        handlers.edit("inline-math", pos, pos + this.tex.length + 2, this.tex);
      } else {
        view.dispatch({ selection: { anchor: pos + 1 } });
        view.focus();
      }
    });
    return span;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** 閱讀模式的程式碼區塊、$$ 公式區塊：從第幾行開始（1 起算）→ 到第幾行、內容 */
interface Region {
  /** code：縮排四格的程式碼（只用來跳過行內公式；預覽照舊） */
  kind: "fence" | "math" | "code";
  /** 最後一行（1 起算，含） */
  end: number;
  /** 程式碼區塊的語言（```mermaid 的 mermaid） */
  info: string;
  /** 程式碼區塊有結尾（沒有的到清單、引文、文件結束為止） */
  closed: boolean;
  /** 公式的內容 */
  content: string;
}

/** 同一份文件只解析一次（CodeMirror 的 Text 內容不會變，改了就是新的物件） */
const regionCache = new WeakMap<Text, Map<number, Region>>();

/**
 * 程式碼區塊、$$ 公式區塊的範圍照閱讀模式的解析器（lib/markdown.ts：markdown-it，和匯出、AI 改白板時的結構檢查、
 * PDF 每頁的收尾同一套；2026-11-28 子 agent 複查 P2）。原本照行判斷，不懂清單、引文、縮排四格的規則：
 * 清單項目同一行開頭的 - ```python 認不出來，把它的結尾當成新的開頭；縮排四格的 ``` 當成結尾；
 * 清單裡沒收尾的程式碼區塊不知道清單結束時就結束，底下的預覽整片失效
 */
function blockRegions(doc: Text): Map<number, Region> {
  const cached = regionCache.get(doc);
  if (cached) return cached;
  const regions = new Map<number, Region>();
  const text = doc.toString();
  // 沒有 ```、~~~、$$、連續四個空格或 Tab 就沒有這些區塊：不用解析
  // （縮排程式碼要有連續四個空格或 Tab，不一定在行首：引文、清單項目同一行的 >     code、-     code；
  // 另一個 AI 第 3 次複查 P3。原本只看行首，跳過了解析）
  for (const t of hasBlockMarkers(text) || / {4}|\t/.test(text) ? parseBlocks(text) : []) {
    if (!t.map || (t.type !== "fence" && t.type !== "math_block" && t.type !== "code_block")) continue;
    const start = t.map[0] + 1;
    const end = Math.max(start, Math.min(t.map[1], doc.lines));
    if (t.type === "code_block") {
      regions.set(start, { kind: "code", end, info: "", closed: true, content: "" });
      continue;
    }
    if (t.type === "math_block") {
      regions.set(start, { kind: "math", end, info: "", closed: true, content: t.content });
      continue;
    }
    // 有結尾：內容剛好是開頭、結尾之間的行（沒收尾的，內容會多包含最後一行；只看最後一行像不像結尾，
    // 縮排四格的 ``` 停在文件最後時會判斷錯；子 agent 第七次複查 P3）
    // （文件最後一行沒有換行時，內容的最後也沒有 \n）
    const contentLines = t.content ? t.content.split("\n").length - (t.content.endsWith("\n") ? 1 : 0) : 0;
    const closed = end > start && contentLines === end - start - 1;
    regions.set(start, { kind: "fence", end, info: t.info, closed, content: t.content });
  }
  regionCache.set(doc, regions);
  return regions;
}

/** 掃描文件，找出可以預覽的區塊。 */
export function scanBlocks(state: EditorState): Block[] {
  const doc = state.doc;
  const blocks: Block[] = [];
  const regions = blockRegions(doc);
  let i = 1;
  while (i <= doc.lines) {
    const line = doc.line(i);
    const text = line.text;
    const trimmed = text.trim();
    // 程式碼區塊、$$ 公式區塊：範圍照閱讀模式。只預覽獨立一行開頭的（清單、引文裡的照原樣顯示，和原本一樣）；
    // 裡面的行不再找圖、表格（閱讀模式也是程式碼、公式）
    // 縮排四格的程式碼照舊（裡面像圖的行照樣預覽；只有行內公式跳過）
    const region = regions.get(i);
    if (region && region.kind !== "code") {
      if (region.kind === "fence") {
        const lang = region.info.trim().split(/\s+/)[0].toLowerCase();
        if (region.closed && /^(`{3,}|~{3,})/.test(trimmed) && (lang === "mermaid" || lang === "smiles" || lang === "reaction")) {
          const content = region.end > i + 1 ? doc.sliceString(doc.line(i + 1).from, doc.line(region.end - 1).to) : "";
          blocks.push({ kind: lang, from: line.from, to: doc.line(region.end).to, content });
        }
      } else if (trimmed.startsWith("$$")) {
        blocks.push({ kind: "math", from: line.from, to: doc.line(region.end).to, content: region.content.trim() });
      }
      i = region.end + 1;
      continue;
    }
    // 互動網頁（獨立一行，SPEC §9.3）：也符合圖檔的寫法，要在圖檔之前判斷
    const inter = parseInteractiveLine(text);
    if (inter) {
      blocks.push({ kind: "interactive", from: line.from, to: line.to, content: inter.caption, extra: inter.target });
      i++;
      continue;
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

/**
 * 區塊的編號：記在 RangeSet 裡，跟著文件的修改移動（CodeMirror 照修改對應位置）。範圍剛好對上、內容一樣的沿用，
 * 其他的（新的、內容改了的）給新的編號。所以別的區塊改了、刪了，這個區塊的編號都不變。
 * 第 37 輪審查：第 36 輪照「第幾個一樣的區塊」編號，改了或刪了第一張一樣的圖，第二張就變成第一個，拿走第一張的播放器
 */
class BlockMark extends RangeValue {
  // 和不包含頭尾的標記一樣：插在開頭、結尾的字不算進範圍（在那一行的開頭插入段落時，範圍跟著區塊往後移）
  startSide = 1;
  endSide = -1;
  constructor(
    readonly id: number,
    readonly sig: string,
  ) {
    super();
  }
  eq(other: BlockMark): boolean {
    return other.id === this.id;
  }
}

let blockSeq = 0;
const blockSig = (b: Block) => `${b.kind}\n${b.extra ?? ""}\n${b.content}`;

/** 文件裡的區塊和編號；marks 是上一次的編號（已經照這次的修改對應過位置） */
function identifyBlocks(state: EditorState, marks: RangeSet<BlockMark>): { blocks: Array<Block & { id: number }>; marks: RangeSet<BlockMark> } {
  const blocks = scanBlocks(state).map((b) => {
    const sig = blockSig(b);
    let id: number | undefined;
    marks.between(b.from, b.to, (from, to, m) => {
      if (from !== b.from || to !== b.to || m.sig !== sig) return;
      id = m.id;
      return false;
    });
    return { ...b, id: id ?? ++blockSeq };
  });
  const builder = new RangeSetBuilder<BlockMark>();
  for (const b of blocks) builder.add(b.from, b.to, new BlockMark(b.id, blockSig(b)));
  return { blocks, marks: builder.finish() };
}

const blocksField = StateField.define<{ blocks: Array<Block & { id: number }>; marks: RangeSet<BlockMark> }>({
  create: (state) => identifyBlocks(state, RangeSet.empty),
  update: (v, tr) => (tr.docChanged ? identifyBlocks(tr.state, v.marks.map(tr.changes)) : v),
});

/**
 * 要畫成公式的行內 $…$：不在區塊（有預覽的）裡，也不在程式碼區塊、公式區塊裡（範圍照閱讀模式；原本只跳過程式碼區塊開頭結尾那兩行，
 * 一般程式碼區塊裡 echo $HOME $PATH 的中間被畫成公式，閱讀模式照原樣顯示；子 agent 複查順帶提到的既有問題）
 */
export function inlineMathSpans(state: EditorState, blocks: ReadonlyArray<{ from: number; to: number }> = scanBlocks(state)): Array<{ from: number; to: number; tex: string }> {
  const doc = state.doc;
  // 先標好哪些行在區塊裡，再逐行查（區塊都是整行；原本每一行都和所有區塊比一次，行數 × 區塊數，
  // 上百頁的白板移動游標會變慢；子 agent 第八次複查 P3）
  const inBlock = new Uint8Array(doc.lines + 1);
  const mark = (first: number, last: number) => inBlock.fill(1, first, last + 1);
  for (const b of blocks) mark(doc.lineAt(b.from).number, doc.lineAt(b.to).number);
  for (const [start, r] of blockRegions(doc)) mark(start, r.end);
  const out: Array<{ from: number; to: number; tex: string }> = [];
  for (let i = 1; i <= doc.lines; i++) {
    if (inBlock[i]) continue;
    const line = doc.line(i);
    if (/^\s*(`{3,}|~{3,})/.test(line.text)) continue;
    out.push(...inlineMath(line.text, line.from));
  }
  return out;
}

function buildDecorations(state: EditorState): DecorationSet {
  if (!state.facet(previewEnabled)) return Decoration.none;
  const sel = state.selection.main;
  const focused = state.field(focusField, false) ?? false;
  const touches = (from: number, to: number) => focused && sel.from <= to && sel.to >= from;
  const { blocks } = state.field(blocksField);
  const builder = new RangeSetBuilder<Decoration>();
  const items: Array<{ from: number; to: number; deco: Decoration }> = [];
  for (const b of blocks) {
    if (touches(b.from, b.to)) continue;
    items.push({ from: b.from, to: b.to, deco: Decoration.replace({ widget: new BlockWidget(b, String(b.id)), block: true }) });
  }
  // 行內數學（不在區塊內、游標不在上面）
  for (const m of inlineMathSpans(state, blocks)) {
    // 句中公式：游標在公式「裡面」才顯示原始碼（剛打完結尾的 $、或從視窗改完時，游標停在公式後面，直接顯示渲染結果）
    if (focused && sel.from < m.to && sel.to > m.from) continue;
    items.push({ from: m.from, to: m.to, deco: Decoration.replace({ widget: new InlineMathWidget(m.tex) }) });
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
  // blocksField 要在 previewField 前面（previewField 讀這次的編號）
  return [previewHandlers.of(handlers), focusField, focusTracker, blocksField, previewField];
}

/** 找出包含 pos 的區塊（給工具列「編輯游標所在的區塊」用）。 */
export function blockAt(state: EditorState, pos: number): Block | undefined {
  return scanBlocks(state).find((b) => pos >= b.from && pos <= b.to);
}
