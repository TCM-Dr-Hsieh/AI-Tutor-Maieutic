/**
 * 白板控制器：包住 CodeMirror，負責
 * - undo / redo（CodeMirror 歷史；工具視窗與 agent 的修改各自是一個獨立的 undo 步驟）。至少 500 步
 *   （CodeMirror 累積到 520 步時才一次丟掉最舊的 20 步）；復原紀錄隨白板一起存檔（undoSnapshot → undo.json），
 *   重新打開時接著用（2026-11-21）
 * - diff 點：停止打字 3 秒、貼上、語音、工具視窗「完成並存檔」、agent 修改、復原/重做 → 存一個 checkpoint
 * - 逐行來源標示（gutter）：AI 寫的、貼上的、語音輸入的行會在左側標色
 */
import { Annotation, Compartment, EditorSelection, EditorState, StateEffect, StateField, Transaction, type Extension } from "@codemirror/state";
import { EditorView, GutterMarker, gutter, keymap, lineNumbers, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyField, historyKeymap, isolateHistory, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { advanceBlame, blameCheckpoints, createOrigins, makeCheckpoint, type Checkpoint, type EditSource, type LineBlame, type LineOrigins } from "../lib/history";
import { livePreview, previewEnabled, type PreviewHandlers } from "./livePreview";
import { findMark, flashRedPen, redPen, setRedPenMarks, setRedPenVisible, type RedPenHandlers } from "./redPen";
import type { RedPenMark } from "../session/annotations";
import type { UndoSnapshot } from "../session/types";

/**
 * 復原紀錄至少保留幾步（CodeMirror 的 minDepth，預設 100；2026-11-21 使用者要求放寬到 500）。
 * 這是下限：CodeMirror 累積到 UNDO_DEPTH + 20 步時才一次丟掉最舊的 20 步，所以實際可以復原 500～520 步（審查第 1 輪）
 */
export const UNDO_DEPTH = 500;

/** 白板的復原設定（白板與試走用的同一份） */
const historyExtension = (): Extension => history({ newGroupDelay: 800, minDepth: UNDO_DEPTH });

/**
 * 存下的復原紀錄能不能真的用：在一份只有歷史模組的拋棄式狀態上（不跑 Markdown 解析、預覽等，審查第 2 輪），
 * 「全部重做 → 全部復原」走兩輪，任何一步丟出錯誤（某一步的長度和白板對不上、選取超出白板）就不能用。
 * - 第一輪的重做：離開前按過復原、原本就可以重做的那幾步
 * - 第一輪的復原：所有可以復原的步驟
 * - 第二輪的重做：復原時新產生的重做步驟（CodeMirror 復原時把那一步的「之後的選取」帶給新的重做步驟，重做時才用到；審查第 2 輪）
 * - 第二輪的復原：重做時新產生的步驟
 * （審查第 1 輪：格式合法、雜湊也對，按 ↶ 才報錯）
 */
function historyReplays(doc: string, historyJson: unknown): boolean {
  try {
    let s = EditorState.fromJSON({ doc, selection: EditorSelection.single(0).toJSON(), history: historyJson }, { extensions: [historyExtension()] }, { history: historyField });
    const run = (cmd: typeof undo) => cmd({ state: s, dispatch: (tr) => void (s = tr.state) });
    const limit = (UNDO_DEPTH + 20) * 2 + 10;
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < limit && run(redo); i++);
      for (let i = 0; i < limit && run(undo); i++);
    }
    return true;
  } catch {
    return false;
  }
}

/** 白板內容的雜湊（FNV-1a，UTF-8）：檢查存下的復原紀錄是不是這份內容的 */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(text)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/** 存下的復原紀錄能不能用在這份白板內容上（版本、長度、雜湊都要對） */
export function undoFits(undo: UndoSnapshot | null | undefined, text: string): undo is UndoSnapshot {
  return !!undo && undo.version === 1 && undo.docLength === text.length && undo.docHash === hashText(text) && undo.history != null;
}

const sourceAnn = Annotation.define<{ source: EditSource; note?: string; restoredFrom?: number }>();
const setBlame = StateEffect.define<(EditSource | null)[]>();

const blameField = StateField.define<(EditSource | null)[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBlame)) return e.value;
    return value;
  },
});

const MARK_INFO: Partial<Record<EditSource, { cls: string; title: string }>> = {
  agent: { cls: "src-agent", title: "AI agent 寫的" },
  paste: { cls: "src-paste", title: "貼上的" },
  import: { cls: "src-import", title: "匯入的" },
  voice: { cls: "src-voice", title: "語音輸入" },
};

class SourceMarker extends GutterMarker {
  constructor(readonly source: EditSource) {
    super();
  }
  eq(other: SourceMarker): boolean {
    return other.source === this.source;
  }
  toDOM(): Node {
    const el = document.createElement("div");
    const info = MARK_INFO[this.source]!;
    el.className = `src-mark ${info.cls}`;
    el.title = info.title;
    return el;
  }
}
const markers: Partial<Record<EditSource, SourceMarker>> = {};
function markerFor(s: EditSource): SourceMarker | null {
  if (!MARK_INFO[s]) return null;
  return (markers[s] ??= new SourceMarker(s));
}

const sourceGutter = gutter({
  class: "cm-source-gutter",
  lineMarker(view, line) {
    const n = view.state.doc.lineAt(line.from).number;
    const src = view.state.field(blameField)[n - 1];
    return src ? markerFor(src) : null;
  },
  lineMarkerChange: (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(setBlame))),
  initialSpacer: () => new SourceMarker("agent"),
});

/** 白板 Markdown 連結語法的顏色（固定，不跟著色調） */
export const BOARD_LINK = "#2f5bd3";

const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.45em", fontWeight: "700" },
  { tag: t.heading2, fontSize: "1.25em", fontWeight: "700" },
  { tag: t.heading3, fontSize: "1.1em", fontWeight: "700" },
  { tag: t.heading, fontWeight: "700" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.quote, color: "var(--muted)" },
  { tag: t.monospace, fontFamily: "var(--mono)", color: "var(--code)" },
  { tag: [t.processingInstruction, t.meta], color: "var(--faint)" },
  // 白板內文字的顏色不跟著色調變（SPEC §7.5）：連結固定用原本的藍色，不用 var(--accent)
  { tag: t.link, color: BOARD_LINK },
  { tag: t.url, color: "var(--faint)" },
]);

export interface BoardChange {
  markdown: string;
  checkpoints: Checkpoint[];
  checkpointAdded: boolean;
  blame: LineBlame[];
}

export interface BoardOptions {
  parent: HTMLElement;
  initialText: string;
  checkpoints: Checkpoint[];
  /** 上次存下的復原紀錄（undo.json）：和 initialText 對得上才套用 */
  initialUndo?: UndoSnapshot | null;
  handlers: PreviewHandlers;
  /** 紅筆標記上的按鈕（略過） */
  redPen?: RedPenHandlers;
  onChange: (c: BoardChange) => void;
  onSelection?: () => void;
}

const TYPING_IDLE_MS = 3000;

export class BoardController {
  readonly view: EditorView;
  checkpoints: Checkpoint[];
  private baseBlame: LineBlame[];
  /** 每一行文字的作者紀錄與各版本的逐行來源（復原／還原時找回原作者用） */
  private origins: LineOrigins = createOrigins();
  private typingPending = false;
  private edited = false;
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private blameTimer: ReturnType<typeof setTimeout> | null = null;
  private preview = new Compartment();
  private lock = new Compartment();
  private readonly onChange: BoardOptions["onChange"];
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: BoardOptions) {
    this.onChange = opts.onChange;
    this.checkpoints = [...opts.checkpoints];
    if (this.checkpoints.length === 0 && opts.initialText) {
      const cp = makeCheckpoint([], opts.initialText, "import", "載入既有內容");
      if (cp) this.checkpoints.push(cp);
    }
    this.baseBlame = blameCheckpoints(this.checkpoints, this.origins);
    const lastText = this.checkpoints[this.checkpoints.length - 1]?.text ?? "";
    if (lastText !== opts.initialText) {
      // 上次關閉前還沒存成 diff 點的手打內容
      this.typingPending = true;
    }
    const extensions: Extension[] = [
          lineNumbers(),
          sourceGutter,
          historyExtension(),
          drawSelection(),
          highlightActiveLine(),
          EditorView.lineWrapping,
          markdown(),
          syntaxHighlighting(mdHighlight),
          keymap.of([...historyKeymap, ...defaultKeymap]),
          blameField,
          this.preview.of(previewEnabled.of(true)),
          this.lock.of([]),
          livePreview(opts.handlers),
          redPen(opts.redPen ?? { dismiss: () => {} }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) this.handleDocChange(u.transactions);
            if (u.selectionSet) opts.onSelection?.();
          }),
          EditorView.contentAttributes.of({ spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
    ];
    this.view = new EditorView({ parent: opts.parent, state: BoardController.initialState(opts.initialText, extensions, opts.initialUndo) });
    // 點白板最後一行下面的空白：游標移到文末並開始輸入（CodeMirror 只在文字區內處理點擊）
    this.view.dom.addEventListener("mousedown", (e) => {
      const view = this.view;
      if (e.button !== 0 || view.contentDOM.contains(e.target as Node)) return;
      if (e.clientY <= view.contentDOM.getBoundingClientRect().bottom) return;
      e.preventDefault();
      const end = view.state.doc.length;
      view.dispatch({ selection: { anchor: end }, scrollIntoView: true });
      view.focus();
    });
    this.refreshBlame(true);
  }

  /**
   * 建立白板的初始狀態：存下的復原紀錄和這份內容對得上，就接著用（重新打開後還能復原、重做）；
   * 對不上（檔案被別的程式改過）、或紀錄讀不懂，就從空的紀錄開始（和以前一樣）。
   */
  private static initialState(doc: string, extensions: Extension[], undo: UndoSnapshot | null | undefined): EditorState {
    // 先在精簡的狀態上試走：走得通才建立正式的白板（走不通的紀錄按 ↶ ↷ 時才會報錯）
    if (undoFits(undo, doc) && historyReplays(doc, undo.history)) {
      try {
        return EditorState.fromJSON({ doc, selection: EditorSelection.single(0).toJSON(), history: undo.history }, { extensions }, { history: historyField });
      } catch {
        /* 紀錄讀不懂：從空的開始 */
      }
    }
    return EditorState.create({ doc, extensions });
  }

  /** 目前的復原紀錄（存檔用）：連同它所屬的白板內容的長度與雜湊 */
  undoSnapshot(): UndoSnapshot {
    const text = this.getText();
    return { version: 1, docLength: text.length, docHash: hashText(text), history: this.view.state.toJSON({ history: historyField }).history };
  }

  getText(): string {
    return this.view.state.doc.toString();
  }

  // ---------------------------------------------------------------------------
  // diff 點
  // ---------------------------------------------------------------------------

  /**
   * 載入後是否有任何修改（打字、視窗、agent…）。只看不改的分頁離開時不必儲存：
   * 載入時補上的 diff 點（例如上次還沒存成 diff 點的手打內容）留到真的有修改時才一起存。
   */
  get editedSinceLoad(): boolean {
    return this.edited;
  }

  private handleDocChange(trs: readonly Transaction[]): void {
    this.edited = true;
    let added = false;
    for (const tr of trs) {
      if (!tr.docChanged) continue;
      const ann = tr.annotation(sourceAnn);
      const ue = tr.annotation(Transaction.userEvent) ?? "";
      if (ann) {
        added = this.flushTypingWith(tr.startState.doc.toString()) || added;
        added = this.commit(tr.state.doc.toString(), ann.source, ann.note, ann.restoredFrom) || added;
      } else if (ue.startsWith("input.paste") || ue.startsWith("input.drop")) {
        added = this.flushTypingWith(tr.startState.doc.toString()) || added;
        added = this.commit(tr.state.doc.toString(), "paste") || added;
      } else if (ue === "undo" || ue === "redo") {
        added = this.flushTypingWith(tr.startState.doc.toString()) || added;
        added = this.commit(tr.state.doc.toString(), "undo", ue === "undo" ? "復原" : "重做") || added;
      } else {
        this.typingPending = true;
        if (this.typingTimer) clearTimeout(this.typingTimer);
        this.typingTimer = setTimeout(() => this.flushTyping(), TYPING_IDLE_MS);
      }
    }
    this.emit(added);
  }

  private commit(text: string, source: EditSource, note?: string, restoredFrom?: number): boolean {
    const cp = makeCheckpoint(this.checkpoints, text, source, note);
    if (!cp) return false;
    this.checkpoints.push(cp);
    if (restoredFrom != null) cp.restoredFrom = restoredFrom;
    this.baseBlame = advanceBlame(this.baseBlame, cp.text, cp.source, cp.seq, this.origins, cp.restoredFrom);
    return true;
  }

  private flushTypingWith(textBefore: string): boolean {
    if (!this.typingPending) return false;
    this.typingPending = false;
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.typingTimer = null;
    return this.commit(textBefore, "typing");
  }

  /** 把尚未存成 diff 點的手打內容存起來（agent 開始工作前、切換題目前呼叫）。 */
  flushTyping(): void {
    const added = this.flushTypingWith(this.getText());
    if (added) this.emit(true);
  }

  private emit(checkpointAdded: boolean): void {
    this.refreshBlame(checkpointAdded);
    this.onChange({ markdown: this.getText(), checkpoints: this.checkpoints, checkpointAdded, blame: this.currentBlame() });
  }

  currentBlame(): LineBlame[] {
    const text = this.getText();
    const last = this.checkpoints[this.checkpoints.length - 1];
    if (last && last.text === text) return this.baseBlame;
    return advanceBlame(this.baseBlame, text, "typing", -1);
  }

  private refreshBlame(now: boolean): void {
    const run = () => {
      const sources = this.currentBlame().map((b) => (MARK_INFO[b.source] ? b.source : null));
      this.view.dispatch({ effects: setBlame.of(sources) });
    };
    if (this.blameTimer) clearTimeout(this.blameTimer);
    if (now) run();
    else this.blameTimer = setTimeout(run, 250);
  }

  // ---------------------------------------------------------------------------
  // 程式化修改（工具視窗、agent、語音）
  // ---------------------------------------------------------------------------

  /** 整份換成新內容（只替換真正不同的那一段，游標比較不會亂跳）。 */
  replaceAll(text: string, source: EditSource, note?: string, opts: { restoredFrom?: number } = {}): void {
    const cur = this.getText();
    if (cur === text) {
      if (opts.restoredFrom != null) this.restoreAuthorsOnly(text, source, note, opts.restoredFrom);
      return;
    }
    let start = 0;
    const max = Math.min(cur.length, text.length);
    while (start < max && cur[start] === text[start]) start++;
    let endCur = cur.length;
    let endNew = text.length;
    while (endCur > start && endNew > start && cur[endCur - 1] === text[endNew - 1]) {
      endCur--;
      endNew--;
    }
    this.view.dispatch({
      changes: { from: start, to: endCur, insert: text.slice(start, endNew) },
      annotations: [sourceAnn.of({ source, note, restoredFrom: opts.restoredFrom }), isolateHistory.of("full"), Transaction.userEvent.of(`input.${source}`)],
      scrollIntoView: source !== "agent",
    });
  }

  /**
   * 還原到「全文和現在一樣、但逐行作者不同」的版本：文字不必改，只新增一個「還原」diff 點，
   * 逐行作者照所選的版本對回去。作者也都一樣時什麼都不做。
   */
  private restoreAuthorsOnly(text: string, source: EditSource, note: string | undefined, restoredFrom: number): void {
    const target = this.origins.snapshots.get(restoredFrom);
    if (!target) return;
    const added = this.flushTypingWith(text);
    const now = this.currentBlame();
    if (now.length === target.length && now.every((l, i) => l.source === target[i].source)) {
      if (added) this.emit(true);
      return;
    }
    const last = this.checkpoints[this.checkpoints.length - 1];
    const cp: Checkpoint = { seq: (last?.seq ?? 0) + 1, time: new Date().toISOString(), source, note, text, restoredFrom };
    this.checkpoints.push(cp);
    this.baseBlame = advanceBlame(this.baseBlame, text, source, cp.seq, this.origins, restoredFrom);
    this.edited = true;
    this.emit(true);
  }

  replaceRange(from: number, to: number, text: string, source: EditSource, note?: string, opts: { focus?: boolean } = {}): void {
    this.view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      annotations: [sourceAnn.of({ source, note }), isolateHistory.of("full")],
      scrollIntoView: true,
    });
    if (opts.focus !== false) this.view.focus();
  }

  /** 在游標處插入行內內容（例如 $x^2$）。 */
  insertInline(text: string, source: EditSource, note?: string): void {
    const sel = this.view.state.selection.main;
    this.replaceRange(sel.from, sel.to, text, source, note);
  }

  /** 在游標所在行之後，另起一段插入區塊內容（圖、表格、$$、```）。 */
  insertBlock(text: string, source: EditSource, note?: string): void {
    const state = this.view.state;
    const line = state.doc.lineAt(state.selection.main.head);
    const empty = line.text.trim() === "";
    if (empty) {
      const insert = text + (line.number === state.doc.lines ? "\n" : "");
      this.replaceRange(line.from, line.to, insert, source, note);
      return;
    }
    const insert = `\n\n${text}\n`;
    this.replaceRange(line.to, line.to, insert, source, note);
  }

  undo(): void {
    undo(this.view);
    this.view.focus();
  }

  redo(): void {
    redo(this.view);
    this.view.focus();
  }

  /** agent 工作時鎖住白板（避免學生同時打字造成行號位移）。程式化修改不受影響。 */
  setLocked(locked: boolean): void {
    this.view.dispatch({ effects: this.lock.reconfigure(locked ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []) });
  }

  // ---------------------------------------------------------------------------
  // 紅筆（不改白板內容）
  // ---------------------------------------------------------------------------

  setRedPen(marks: RedPenMark[]): void {
    this.view.dispatch({ effects: setRedPenMarks.of(marks) });
  }

  setRedPenVisible(visible: boolean): void {
    this.view.dispatch({ effects: setRedPenVisible.of(visible) });
  }

  /** 捲到某個紅筆標記並短暫標亮；標記已經不在白板上時回傳 false。 */
  revealMark(id: string): boolean {
    const hit = findMark(this.view.state, id);
    if (!hit) return false;
    this.view.dispatch({ effects: [flashRedPen.of(id), EditorView.scrollIntoView(hit.from, { y: "center" })] });
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => this.view.dispatch({ effects: flashRedPen.of(null) }), 1600);
    return true;
  }

  /** 捲到某一行並把游標放在行首（涵蓋度的證據行號）；行號超過範圍時捲到最後一行 */
  revealLine(n: number): void {
    const doc = this.view.state.doc;
    const line = doc.line(Math.max(1, Math.min(doc.lines, Math.floor(n))));
    this.view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    this.view.focus();
  }

  setPreview(enabled: boolean): void {
    this.view.dispatch({ effects: this.preview.reconfigure(previewEnabled.of(enabled)) });
  }

  focus(): void {
    this.view.focus();
  }

  destroy(): void {
    if (this.typingTimer) clearTimeout(this.typingTimer);
    if (this.blameTimer) clearTimeout(this.blameTimer);
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.view.destroy();
  }
}
