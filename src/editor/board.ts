// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板控制器：包住 CodeMirror，負責
 * - undo / redo（CodeMirror 歷史；工具視窗與 agent 的修改各自是一個獨立的 undo 步驟）。至少 500 步
 *   （CodeMirror 累積到 520 步時才一次丟掉最舊的 20 步）；復原紀錄隨白板一起存檔（undoSnapshot → undo.json），
 *   重新打開時接著用（2026-11-21）
 * - diff 點：停止打字 3 秒、貼上、語音、工具視窗「完成並存檔」、agent 修改、復原/重做 → 存一個 checkpoint
 * - 逐行來源標示（gutter）：AI 寫的、貼上的、語音輸入的行會在左側標色
 */
import { Annotation, Compartment, EditorSelection, EditorState, MapMode, StateEffect, StateField, Transaction, type ChangeDesc, type Extension, type Text } from "@codemirror/state";
import { EditorView, GutterMarker, gutter, keymap, lineNumbers, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyField, historyKeymap, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { advanceBlame, blameCheckpoints, createOrigins, decodeLineFrames, encodeKept, makeCheckpoint, type AuthorRuns, type Checkpoint, type EditSource, type LineBlame, type LineOrigins, type RemovedLine, type UndoStep } from "../lib/history";
import { keptLines } from "./lineMap";
import { lineChanges, plannedChanges, type LineEditPlan } from "../lib/lineOps";
import { livePreview, previewEnabled, scanBlocks, type PreviewHandlers } from "./livePreview";
import { parseVideoLine } from "../figure/video";
import { findMark, flashRedPen, redPen, setRedPenMarks, setRedPenVisible, type RedPenHandlers } from "./redPen";
import { remeasureOnResize } from "./remeasure";
import { findReplace, openFindReplace, refreshSearchPanel } from "./findReplace";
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
    let s = historyOnly(doc, historyJson);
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

/** 只有歷史模組的拋棄式狀態（試走、數步數用） */
function historyOnly(doc: string, historyJson: unknown): EditorState {
  return EditorState.fromJSON({ doc, selection: EditorSelection.single(0).toJSON(), history: historyJson }, { extensions: [historyExtension()] }, { history: historyField });
}

/** 存下的復原紀錄每一步拿掉的行：格式對、步數和復原紀錄一樣才用 */
interface SavedFrames {
  undo: RemovedLine[][];
  redo: RemovedLine[][];
}

function savedFrames(doc: string, undo: UndoSnapshot): SavedFrames | null {
  const done = decodeLineFrames(undo.lines?.undo);
  const undone = decodeLineFrames(undo.lines?.redo);
  if (!done || !undone) return null;
  try {
    const s = historyOnly(doc, undo.history);
    return done.length === undoDepth(s) && undone.length === redoDepth(s) ? { undo: done, redo: undone } : null;
  } catch {
    return null;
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

/**
 * 圖檔那一行（BoardController.trackFigure）。range：那一行的圖（不含前後的空白）現在的範圍，跟著白板的修改移動；
 * 第一個字或最後一個字被刪掉、改寫了就是 null。alone：記下時白板上只有這一處用這張圖
 */
export interface FigureAnchor {
  readonly path: string;
  readonly range: { readonly from: number; readonly to: number } | null;
  readonly alone: boolean;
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

/** 離 near 最近的一個（at 取出比較的位置）；沒有時 null */
function nearest<T>(items: T[], at: (item: T) => number, near: number): T | null {
  let best: T | null = null;
  for (const item of items) if (!best || Math.abs(at(item) - near) < Math.abs(at(best) - near)) best = item;
  return best;
}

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
  /**
   * 目前每一行的作者：每一筆修改都照實際的修改更新（留下的行還是同一個紀錄，新的行是新的紀錄；還沒存成 diff 點的 seq 是 -1）。
   * 存 diff 點時照這個記下每一行是上一個點的哪一行、新的行是誰寫的（第 40、43 輪審查：不用比對文字、不用照版本猜）
   */
  private live: LineBlame[];
  /**
   * 編輯器的復原紀錄每一步拿掉的行（作者紀錄和原本的位置，一步一個，和復原、重做的步數對齊）：復原、重做放回的行照那一步記的
   * 找回原作者，一樣的行照原本的位置放回（第 43 輪審查）。隨復原紀錄一起存檔
   */
  private lineUndo: RemovedLine[][] = [];
  private lineRedo: RemovedLine[][] = [];
  /** 最上面那一步（連續打字還會合進來）自己新寫的行：合進來的修改拿掉它們時不記（復原那一步不會放回它們） */
  private stepLines = new Set<LineBlame>();
  /** 最上面那一步到現在的修改（合在一起）：合進來的修改拿掉的行，照這個換算回那一步開始時的位置（復原那一步放回的位置） */
  private stepChanges: ChangeDesc | null = null;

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
      // 白板和最後一個點不一樣：存檔中斷（版本紀錄先寫，白板停在之前存好的那一份）、或檔案在別處改過
      this.typingPending = true;
    }
    this.live = this.typingPending ? this.loadedBlame(opts.initialText) : this.baseBlame;
    const extensions: Extension[] = [
          lineNumbers(),
          sourceGutter,
          historyExtension(),
          drawSelection(),
          highlightActiveLine(),
          EditorView.lineWrapping,
          markdown(),
          syntaxHighlighting(mdHighlight),
          findReplace(),
          this.mixedAuthorFilter(),
          keymap.of([...historyKeymap, ...defaultKeymap]),
          blameField,
          this.preview.of(previewEnabled.of(true)),
          this.lock.of([]),
          livePreview(opts.handlers),
          redPen(opts.redPen ?? { dismiss: () => {} }),
          // 改字級等讓內容區變大變小時請 CodeMirror 重新量（不然點擊、來源標記對不準）
          remeasureOnResize,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) this.mapTracked(u.changes);
            if (u.transactions.length) this.handleTransactions(u.transactions);
            if (u.selectionSet) opts.onSelection?.();
          }),
          EditorView.contentAttributes.of({ spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
    ];
    const init = BoardController.initialState(opts.initialText, extensions, opts.initialUndo);
    this.view = new EditorView({ parent: opts.parent, state: init.state });
    if (init.frames) {
      this.lineUndo = init.frames.undo;
      this.lineRedo = init.frames.redo;
    }
    this.fitFrames(this.view.state);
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
   * 打開時白板和最後一個點不一樣時的逐行作者：
   * - 和某一個點的全文一樣（存檔中斷：版本紀錄先寫，白板停在之前存好的那一份）：照那個點的作者，不用猜；
   *   好幾個點全文一樣、作者不同時，每一行有一個點是學生的就當成學生的（寧可多保護學生）
   * - 都不一樣（檔案在別處改過、舊的資料）：照比對猜（advanceBlame 的猜法，寧可多保護學生）
   * （第 51 輪審查：學生用一樣的圖覆蓋 AI 的圖，比對看不出來）
   */
  private loadedBlame(text: string): LineBlame[] {
    const versions = this.checkpoints.filter((c) => c.text === text).map((c) => this.origins.snapshots.get(c.seq));
    const same = versions.filter((v): v is LineBlame[] => !!v).reverse();
    if (!same.length) return advanceBlame(this.baseBlame, text, "typing", -1);
    return same[0].map((l, j) => (l.source === "agent" ? (same.find((v) => v[j].source !== "agent")?.[j] ?? l) : l));
  }

  /**
   * 建立白板的初始狀態：存下的復原紀錄和這份內容對得上，就接著用（重新打開後還能復原、重做），每一步拿掉的行也接著用；
   * 對不上（檔案被別的程式改過）、紀錄讀不懂、沒有每一步拿掉的行（第 43 輪以前的格式）或步數對不上，就從空的紀錄開始：
   * 不知道放回的行是誰的，不猜（第 44 輪審查：照文字猜，學生的圖被標成 AI，「看完整詳解」放行刪除）
   */
  private static initialState(doc: string, extensions: Extension[], undo: UndoSnapshot | null | undefined): { state: EditorState; frames?: SavedFrames } {
    // 先在精簡的狀態上試走：走得通才建立正式的白板（走不通的紀錄按 ↶ ↷ 時才會報錯）
    if (undoFits(undo, doc) && historyReplays(doc, undo.history)) {
      const frames = savedFrames(doc, undo);
      if (frames)
        try {
          return { state: EditorState.fromJSON({ doc, selection: EditorSelection.single(0).toJSON(), history: undo.history }, { extensions }, { history: historyField }), frames };
        } catch {
          /* 紀錄讀不懂：從空的開始 */
        }
    }
    return { state: EditorState.create({ doc, extensions }) };
  }

  /** 目前的復原紀錄（存檔用）：連同它所屬的白板內容的長度與雜湊、每一步拿掉的行 */
  undoSnapshot(): UndoSnapshot {
    const text = this.getText();
    const frames = (list: RemovedLine[][]) => list.map((f) => f.map((r): [string, EditSource, number, number] => [r.line.text, r.line.source, r.line.seq, r.at]));
    return {
      version: 1,
      docLength: text.length,
      docHash: hashText(text),
      history: this.view.state.toJSON({ history: historyField }).history,
      lines: { undo: frames(this.lineUndo), redo: frames(this.lineRedo) },
    };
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

  /**
   * 跨行取代會合併不同作者來源的行時，拒絕並提示原因。單一作者欄位沒辦法同時表示混合來源：
   * - 學生＋AI：標成 agent，「看完整詳解」可以刪掉整行（連學生的原文）；標成 typing，AI 的內容被計入學生字數。
   * - 貼上＋AI、匯入＋學生 等其他組合也一樣：「詳解」模式只保護非 agent 的行，混合後會錯。
   * 只擋 replace（尋找、取代面板）的，手打和程式化修改不擋
   */
  private mixedAuthorFilter(): Extension {
    return EditorState.transactionFilter.of((tr) => {
      const ue = tr.annotation(Transaction.userEvent) ?? "";
      if (!ue.startsWith("input.replace") || !tr.docChanged) return tr;
      const before = this.live;
      if (!before.length) return tr;
      const doc = tr.startState.doc;
      const inv = tr.changes.invertedDesc;
      // 看新文件的每一行：這一行是從舊文件的哪幾行來的，來源有沒有不同
      let mixed = false;
      const newDoc = tr.state.doc;
      for (let n = 1; n <= newDoc.lines && !mixed; n++) {
        const line = newDoc.line(n);
        const oldFrom = inv.mapPos(line.from, -1);
        const oldTo = inv.mapPos(line.to, 1);
        const startLine = doc.lineAt(oldFrom).number;
        const endLine = doc.lineAt(Math.min(oldTo, doc.length)).number;
        if (endLine <= startLine) continue;
        // 跨了好幾行：看來源有沒有不同（不只是 agent vs 學生，任何不同的來源都擋）
        let first: EditSource | null = null;
        for (let k = startLine; k <= endLine; k++) {
          const b = before[k - 1];
          if (!b) continue;
          if (first === null) first = b.source;
          else if (b.source !== first) { mixed = true; break; }
        }
      }
      if (!mixed) return tr;
      window.alert?.("這次取代會把不同作者的行合成同一行，沒辦法正確記下作者，所以沒有執行。\n\n如果要把兩行合成一行，請手動編輯（例如在行尾按 Delete）。");
      return [];
    });
  }

  private handleTransactions(trs: readonly Transaction[]): void {
    let changed = false;
    let added = false;
    for (const tr of trs) {
      const ue = tr.annotation(Transaction.userEvent) ?? "";
      const step: UndoStep | undefined = ue === "undo" || ue === "redo" ? ue : undefined;
      // 沒有改到字的復原、重做也是一步：作者可能改回來（只改作者的點照常存；第 45 輪審查），
      // 作者也沒變時復原紀錄還是少了一步，一樣通知（存檔時 undo.json 跟著更新：第 46 輪審查）
      if (!tr.docChanged && !step) continue;
      changed = true;
      const ann = tr.annotation(sourceAnn);
      const paste = ue.startsWith("input.paste") || ue.startsWith("input.drop");
      // 尋找、取代（findReplace.ts）：自己一個點，不併進手打
      const replace = ue.startsWith("input.replace");
      if (ann || paste || step || replace) {
        const source: EditSource = ann?.source ?? (paste ? "paste" : replace ? "replace" : "undo");
        // 這一筆之前的手打先存成一個點，再照這一筆的修改存一個
        added = this.flushTypingWith(tr.startState.doc) || added;
        this.followChange(tr, source, step);
        const note = ann ? ann.note : step === "undo" ? "復原" : step === "redo" ? "重做" : replace ? `取代 ${replaceCount(tr)} 處` : undefined;
        added = this.commit(tr.state.doc, source, { note, restoredFrom: ann?.restoredFrom }) || added;
      } else {
        this.followChange(tr, "typing");
        this.typingPending = true;
        if (this.typingTimer) clearTimeout(this.typingTimer);
        this.typingTimer = setTimeout(() => this.flushTyping(), TYPING_IDLE_MS);
      }
    }
    if (!changed) return;
    this.edited = true;
    this.emit(added);
  }

  /**
   * 照這一筆實際的修改更新每一行的作者：留下的行照原本的；新的行是這一筆的來源，復原、重做放回的行照那一步記的拿掉的行
   * （照原本的位置：一樣的行不會對調）。再照編輯器的復原紀錄記下這一筆拿掉的行和位置（第 43 輪審查）
   */
  private followChange(tr: Transaction, source: EditSource, step?: UndoStep): void {
    const before = this.live;
    const doc = tr.state.doc;
    // 逐行作者和 splitLines 一樣：空白板沒有行（原本是空白板時 keptLines 也不會有留下的行：只能在 0 插入）
    const kept = !tr.docChanged ? before.map((_, i) => i) : doc.length === 0 ? [] : keptLines(tr.startState.doc, tr.changes, doc);
    const frame = step === "undo" ? this.lineUndo.pop() : step === "redo" ? this.lineRedo.pop() : undefined;
    // 復原、重做放回的是那一步開始時的白板：同一個位置、同一段文字的就是記下的那一行（先全部配好，猜的時候不會拿走別的行的）
    const used = new Set<RemovedLine>();
    const byAt = new Map<number, RemovedLine[]>();
    for (const r of frame ?? []) byAt.set(r.at, [...(byAt.get(r.at) ?? []), r]);
    const exact = kept.map((_, j) => {
      if (!frame) return undefined;
      const { text, from } = doc.line(j + 1);
      const r = byAt.get(from)?.find((e) => !used.has(e) && e.line.text === text);
      if (r) used.add(r);
      return r?.line;
    });
    const created: LineBlame[] = [];
    /** 留下的行被記下的那一行換掉時（那一步中間改過、又改回一樣的字），原本的紀錄算拿掉的 */
    const replaced = new Set<number>();
    this.live = kept.map((k, j) => {
      const back = exact[j];
      if (back) {
        if (k !== null) replaced.add(k);
        return back;
      }
      if (k !== null) return before[k];
      const { text, from } = doc.line(j + 1);
      // 尋找、取代改到的行：保留原本的作者（取代只是換字，不算自己寫的；否則把 AI 寫的全部取代一個字就變成學生的）。
      // 跨行取代（例如把換行換成空格）：合併後的那一行可能同時包含學生和 AI 的文字，取所有來源裡最嚴格的：
      // 有 agent 就標 agent（防止學生用全部取代把 AI 的行偷渡成自己的），其次是 paste，其次是原來的
      const origin = source === "replace" ? strictestOrigin(before, tr, from) : undefined;
      const line = step
        ? this.guessAuthor(text, (frame ?? []).filter((r) => !used.has(r) && r.line.text === text).map((r) => r.line))
        : origin
          ? { text, source: origin.source, seq: origin.seq }
          : { text, source, seq: -1 };
      created.push(line);
      return line;
    });
    const stayed = new Set(kept.filter((k) => k !== null && !replaced.has(k)));
    /** 這一筆拿掉的行，位置照 back 換算（合進上一步時換算回那一步開始時的位置） */
    const removed = (back?: ChangeDesc): RemovedLine[] =>
      before.flatMap((line, i) => {
        if (stayed.has(i)) return [];
        const from = tr.startState.doc.line(i + 1).from;
        return [{ line, at: back ? back.mapPos(from, 1) : from }];
      });
    const done = undoDepth(tr.state);
    if (step) {
      // 這一步變成另一邊的一步（沒有改到字時編輯器不加）
      const other = step === "undo" ? this.lineRedo : this.lineUndo;
      if ((step === "undo" ? redoDepth(tr.state) : done) !== other.length) other.push(removed());
      this.stepLines = new Set();
      this.stepChanges = null;
    } else if (tr.annotation(Transaction.addToHistory) !== false) {
      const top = this.lineUndo[this.lineUndo.length - 1];
      if (top && done === this.lineUndo.length) {
        // 和上一步合成一步（連續打字）：那一步自己新寫的行被拿掉時不記
        for (const r of removed(this.stepChanges?.invertedDesc)) if (!this.stepLines.has(r.line)) top.push(r);
        for (const l of created) this.stepLines.add(l);
        this.stepChanges = this.stepChanges?.composeDesc(tr.changes.desc) ?? null;
      } else {
        this.lineUndo.push(removed());
        this.stepLines = new Set(created);
        this.stepChanges = tr.changes.desc;
      }
    }
    this.fitFrames(tr.state);
  }

  /** 每一步拿掉的行和復原、重做的步數對齊：超過 520 步時編輯器丟掉最舊的，這裡也丟（打開時已經對齊；保險起見沒有記到的步驟是空的） */
  private fitFrames(state: EditorState): void {
    const fit = (frames: RemovedLine[][], n: number) => {
      if (frames.length > n) frames.splice(0, frames.length - n);
      while (frames.length < n) frames.unshift([]);
    };
    fit(this.lineUndo, undoDepth(state));
    fit(this.lineRedo, redoDepth(state));
  }

  /**
   * 復原、重做放回的行在那一步記的位置對不上（存檔被改過等，不應該發生）只能猜：寧可多保護學生——那一步沒配到的同一段文字、
   * 以前寫過這段文字的作者裡有學生，就當成學生最近的那一次（不照順序分：一樣的幾行都是），全部是 AI 才是 AI，都沒有時是復原
   * （第 44、45 輪審查：照最近的作者、照順序拿別的行的紀錄，學生的圖被標成 AI）
   */
  private guessAuthor(text: string, unmatched: LineBlame[]): LineBlame {
    const list = [...(this.origins.byText.get(text) ?? []), ...unmatched];
    const o = [...list].reverse().find((l) => l.source !== "agent") ?? list[list.length - 1];
    return { text, source: o?.source ?? "undo", seq: o?.seq ?? -1 };
  }

  private commit(doc: Text, source: EditSource, opts: { note?: string; restoredFrom?: number } = {}): boolean {
    const { note, restoredFrom } = opts;
    const text = doc.toString();
    const prev = this.checkpoints[this.checkpoints.length - 1];
    if (prev && prev.text === text && (source === "typing" || this.live.every((l, i) => l.source === this.baseBlame[i]?.source))) {
      // 和最後一個點一樣：打了又刪掉（照那個點的作者），或作者也都一樣
      this.live = this.baseBlame;
      return false;
    }
    // 文字一樣、作者不一樣（復原、重做放回原作者）也存一個點：只改作者（第 44 輪審查：原本捨棄，重開後也照舊的作者）
    const cp: Checkpoint = { seq: (prev?.seq ?? 0) + 1, time: new Date().toISOString(), source, note, text };
    this.checkpoints.push(cp);
    if (restoredFrom != null) cp.restoredFrom = restoredFrom;
    // 每一行是上一個點的哪一行（還是同一個作者紀錄的就是留下的）、新的行是誰寫的：存在點裡，重新打開時照這個重播
    const index = new Map(this.baseBlame.map((l, i) => [l, i] as const));
    let last = -1;
    const kept = this.live.map((l) => {
      const k = index.get(l);
      if (k === undefined || k <= last) return null;
      last = k;
      return k;
    });
    const authors: AuthorRuns = [];
    this.live.forEach((l, j) => {
      const seq = l.seq < 0 ? cp.seq : l.seq;
      if (kept[j] === null && (l.source !== cp.source || seq !== cp.seq)) authors.push([j, l.source, seq]);
    });
    cp.kept = encodeKept(kept);
    cp.authors = authors;
    const old = this.live;
    this.baseBlame = advanceBlame(this.baseBlame, cp.text, cp.source, cp.seq, this.origins, {
      restoredFrom,
      kept,
      authors: new Map(authors.map(([j, s, q]) => [j, { source: s, seq: q }])),
    });
    this.live = this.baseBlame;
    if (this.stepLines.size) this.stepLines = new Set(this.live.filter((_, j) => this.stepLines.has(old[j])));
    return true;
  }

  private flushTypingWith(docBefore: Text): boolean {
    if (!this.typingPending) return false;
    this.typingPending = false;
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.typingTimer = null;
    return this.commit(docBefore, "typing");
  }

  /** 把尚未存成 diff 點的手打內容存起來（agent 開始工作前、切換題目前呼叫）。 */
  flushTyping(): void {
    const added = this.flushTypingWith(this.view.state.doc);
    if (added) this.emit(true);
  }

  private emit(checkpointAdded: boolean): void {
    this.refreshBlame(checkpointAdded);
    this.onChange({ markdown: this.getText(), checkpoints: this.checkpoints, checkpointAdded, blame: this.currentBlame() });
  }

  currentBlame(): LineBlame[] {
    return this.live;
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

  /**
   * 整份換成新內容：只替換真正不同的那幾行（lineChanges），沒動到的行不碰：白板上的動畫、影片播放器留著，
   * 游標比較不會亂跳。復原、重做也只動這幾行。
   * opts.plan：照行號改的修改（AI）自己記的留下了哪幾行；白板就是改之前的那一份時照這個換（plannedChanges），
   * 一樣的兩行刪了哪一個不用猜（第 39 輪審查）
   */
  replaceAll(text: string, source: EditSource, note?: string, opts: { restoredFrom?: number; plan?: LineEditPlan } = {}): void {
    const cur = this.getText();
    if (cur === text) {
      if (opts.restoredFrom != null) this.restoreAuthorsOnly(text, source, note, opts.restoredFrom);
      return;
    }
    this.view.dispatch({
      changes: (opts.plan && opts.plan.base === cur ? plannedChanges(cur, text, opts.plan.kept) : null) ?? lineChanges(cur, text),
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
    const added = this.flushTypingWith(this.view.state.doc);
    const now = this.currentBlame();
    if (now.length === target.length && now.every((l, i) => l.source === target[i].source)) {
      if (added) this.emit(true);
      return;
    }
    const last = this.checkpoints[this.checkpoints.length - 1];
    const cp: Checkpoint = { seq: (last?.seq ?? 0) + 1, time: new Date().toISOString(), source, note, text, restoredFrom };
    this.checkpoints.push(cp);
    this.baseBlame = advanceBlame(this.baseBlame, text, source, cp.seq, this.origins, { restoredFrom });
    this.live = this.baseBlame;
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

  /**
   * 影片截圖放在那支影片下面（SPEC §11.5）：照影片那一行「現在」的位置找（截圖之後白板可能改過，
   * 2026-11-24 複查：原本用截圖時記下的位置，AI 在上面加了字就落在錯的行）。
   * 和預覽一樣只認獨立一行、不在程式碼區塊裡的影片（第二輪複查：原本的影片刪掉時，截圖插進程式碼區塊裡的範例、畫面上看不到）。
   * 同一支影片有好幾行時用離 near（截圖時的位置）最近的；找不到（那一行刪掉了）時照游標放
   */
  insertBlockAfterVideo(src: string, near: number, text: string, source: EditSource, note?: string): void {
    const videos = scanBlocks(this.view.state).filter((b) => b.kind === "video" && parseVideoLine(b.extra ?? "")?.src === src);
    const best = nearest(videos, (b) => b.to, near);
    if (!best) return this.insertBlock(text, source, note);
    this.replaceRange(best.to, best.to, `\n\n${text}\n`, source, note, { focus: false });
  }

  /**
   * 圖檔那一行現在的範圍（SPEC §11）：視窗開著時白板可能改過（2026-11-24 第二輪複查：裁切時上面多了字，
   * 照開視窗時的位置「套用」就蓋掉新加的字、原圖還在）。照路徑找獨立一行的圖（和預覽一樣跳過程式碼區塊）。
   * anchor 是開視窗時記下的那一行（trackFigure），跟著修改移動（第三輪複查：原本用離原本位置最近的，
   * 同一張圖出現兩次、前面加了字時找到另一處）：用頭尾都在裡面的那一行。
   * 頭或尾的字被刪掉或改寫了（range 是 null），或那一行已經不是獨立一行的圖：開視窗時白板上就只有這一處
   * 用這張圖、現在也只剩一處才用它（例如剪下貼到別的地方）；開視窗時就有好幾處就不猜（第四輪複查：
   * 原本整行刪掉時位置落到下一行的開頭，換到下一行；只剩一處就用它，有兩處、刪掉一處時換到另一處）。
   * 找不到回傳 null
   */
  figureRange(anchor: FigureAnchor): { from: number; to: number } | null {
    const figs = this.figureBlocks(anchor.path);
    const r = anchor.range;
    const hit = (r ? figs.find((b) => b.from <= r.from && r.to <= b.to) : undefined) ?? (anchor.alone && figs.length === 1 ? figs[0] : undefined);
    return hit ? { from: hit.from, to: hit.to } : null;
  }

  /** 獨立一行、用這個圖檔的圖（和白板預覽一樣跳過程式碼區塊） */
  private figureBlocks(path: string) {
    return scanBlocks(this.view.state).filter((b) => b.kind === "figure" && b.extra === path);
  }

  /** 跟著修改移動的範圍：WeakRef 記著，呼叫端不用了就自動丟掉 */
  private tracked = new Set<WeakRef<{ range: { from: number; to: number } | null }>>();

  /**
   * 記下圖檔那一行（line 是那一行的範圍），之後白板的每一次修改都照著移過去（前面加了字就往後移）。
   * 視窗開著時白板可能改過：寫回去時用它找原本那一行（figureRange）。alone：這時白板上只有這一處用這張圖。
   * 記的是去掉前後空白的範圍：頭尾兩個字都還在、在同一行，才是原本那一行（第五輪複查：原本只記那一行的開頭，
   * 有縮排時記到空白上，刪掉「![」到行尾時空白留著、接上下一行，換到下一行）。
   * 呼叫端拿著回傳的物件；不用了丟掉就好，不用另外釋放
   */
  trackFigure(path: string, line: { from: number; to: number }): FigureAnchor {
    const text = this.view.state.doc.sliceString(line.from, line.to);
    const from = line.from + (text.length - text.trimStart().length);
    const to = line.to - (text.length - text.trimEnd().length);
    const t = { path, range: from < to ? { from, to } : null, alone: this.figureBlocks(path).length === 1 };
    this.tracked.add(new WeakRef(t));
    return t;
  }

  private mapTracked(changes: ChangeDesc): void {
    for (const ref of this.tracked) {
      const t = ref.deref();
      if (!t) this.tracked.delete(ref);
      else if (t.range) {
        // 剛好插在開頭（例如在那一行前面加一段）：開頭跟到插入的內容後面；剛好插在結尾：結尾留在前面。
        // 第一個字或最後一個字被刪掉、改寫（TrackAfter、TrackBefore 回傳 null）：記成找不到，之後不再移動
        const from = changes.mapPos(t.range.from, 1, MapMode.TrackAfter);
        const to = changes.mapPos(t.range.to, -1, MapMode.TrackBefore);
        t.range = from === null || to === null ? null : { from, to };
      }
    }
  }

  undo(): void {
    undo(this.view);
    this.view.focus();
  }

  /** 白板工具列的「🔍 尋找」：打開尋找面板（鎖住時也可以，只是不能取代） */
  openSearch(replace = false): void {
    openFindReplace(this.view, replace);
  }

  redo(): void {
    redo(this.view);
    this.view.focus();
  }

  /** agent 工作時鎖住白板（避免學生同時打字造成行號位移）。程式化修改不受影響。 */
  setLocked(locked: boolean): void {
    this.view.dispatch({ effects: this.lock.reconfigure(locked ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []) });
    // 尋找面板開著：鎖住時藏掉取代，解鎖時顯示取代（2026-11-23 複查：面板不知道唯讀變了）
    refreshSearchPanel(this.view);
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

/**
 * 取代了幾處：搜尋套件在 announce effect 裡已經用正確的命中數寫好了（replaceAll 寫 "replaced N matches"，
 * replaceNext 寫 "replaced match on line N"）；解析那個數字。fallback 用 iterChangedRanges
 * （2026-11-23 複查：aaaa 全部取代成 bbbb，ChangeSet 把相鄰的四次合成一次，只算到 1）
 */
function replaceCount(tr: Transaction): number {
  for (const e of tr.effects) {
    if (e.is(EditorView.announce)) {
      const s = String(e.value);
      const m = /取代了 (\d+) 處|取代了第 \d+ 行的一處/.exec(s);
      if (m) return m[1] ? Number(m[1]) : 1;
    }
  }
  let n = 0;
  tr.changes.iterChangedRanges(() => n++);
  return n;
}

/** NON_STUDENT_SOURCES 裡優先度最高的 */
const SOURCE_PRIORITY: EditSource[] = ["agent", "import", "paste"];

/**
 * 取代改到的行：這一行是從原本白板的哪些行來的，取所有來源裡最嚴格的。
 * 跨行取代（例如把換行換成空格）把兩行合成一行時，前後兩行的作者可能不同；
 * 只用第一行的作者，AI 寫的內容就會被標成學生的（2026-11-23 複查）
 */
function strictestOrigin(before: LineBlame[], tr: Transaction, newFrom: number): LineBlame | undefined {
  // 新文件的這一行，在舊文件的哪一段（inverted：新→舊）
  const inv = tr.changes.invertedDesc;
  const oldFrom = inv.mapPos(newFrom, -1);
  const newLine = tr.state.doc.lineAt(newFrom);
  const oldTo = inv.mapPos(newLine.to, 1);
  const startLine = tr.startState.doc.lineAt(oldFrom).number;
  const endLine = tr.startState.doc.lineAt(Math.min(oldTo, tr.startState.doc.length)).number;
  let best: LineBlame | undefined;
  for (let n = startLine; n <= endLine; n++) {
    const b = before[n - 1];
    if (!b) continue;
    if (!best) { best = b; continue; }
    const bp = SOURCE_PRIORITY.indexOf(best.source);
    const cp = SOURCE_PRIORITY.indexOf(b.source);
    if (cp >= 0 && (bp < 0 || cp < bp)) best = b;
  }
  return best;
}
