// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板上的紅筆（SPEC §10.3）：CodeMirror 裝飾，不改白板內容、不進 diff。
 *
 * - 原文片段：✗ 紅色波浪線、注意 紅色底線、刪除 紅色刪除線、旁註／補充 紅色點線；後面一個小編號（✓ 直接畫 ✓）
 * - 旁註：紅色楷體，顯示在那一行下方（那一行在公式、圖、程式區塊裡時，顯示在區塊下方），附「略過」按鈕
 * - 白板每次變動都重新用原文片段定位（和 annotations.ts 同一套規則）
 */
import { Facet, StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { MARK_ICON, MARK_LABEL, SEVERITY_LABEL, locateQuote, type RedPenMark } from "../session/annotations";
import { scanBlocks } from "./livePreview";

export interface RedPenHandlers {
  dismiss(id: string): void;
}

export const redPenHandlers = Facet.define<RedPenHandlers, RedPenHandlers | null>({ combine: (v) => v[0] ?? null });

export const setRedPenMarks = StateEffect.define<RedPenMark[]>();
export const setRedPenVisible = StateEffect.define<boolean>();
/** 短暫標亮某個標記（從清單或對話跳過來時） */
export const flashRedPen = StateEffect.define<string | null>();

interface RedPenState {
  marks: RedPenMark[];
  visible: boolean;
  flash: string | null;
  deco: DecorationSet;
}

interface NoteItem {
  id: string;
  n: number;
  mark: RedPenMark;
}

class BadgeWidget extends WidgetType {
  constructor(
    readonly n: number,
    readonly type: RedPenMark["type"],
    readonly title: string,
  ) {
    super();
  }
  eq(o: BadgeWidget): boolean {
    return o.n === this.n && o.type === this.type && o.title === this.title;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("sup");
    el.className = `cm-rp-badge cm-rp-badge-${this.type}`;
    el.textContent = this.type === "check" ? "✓" : String(this.n);
    el.title = this.title;
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

class NotesWidget extends WidgetType {
  constructor(readonly items: NoteItem[]) {
    super();
  }
  eq(o: NotesWidget): boolean {
    return (
      o.items.length === this.items.length &&
      o.items.every((x, i) => x.id === this.items[i].id && x.n === this.items[i].n && x.mark.comment === this.items[i].mark.comment && x.mark.suggestion === this.items[i].mark.suggestion)
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-rp-notes";
    for (const { id, n, mark } of this.items) {
      const row = document.createElement("div");
      row.className = `cm-rp-note cm-rp-note-${mark.type}`;
      row.dataset.rpId = id;
      const num = document.createElement("span");
      num.className = "cm-rp-num";
      num.textContent = mark.type === "check" ? "✓" : String(n);
      row.appendChild(num);
      const tag = document.createElement("span");
      tag.className = "cm-rp-tag";
      tag.textContent = `${MARK_ICON[mark.type]} ${MARK_LABEL[mark.type]}${mark.severity ? `（${SEVERITY_LABEL[mark.severity]}）` : ""}`;
      row.appendChild(tag);
      const txt = document.createElement("span");
      txt.className = "cm-rp-text";
      txt.textContent = mark.comment;
      row.appendChild(txt);
      if (mark.suggestion) {
        const sug = document.createElement("span");
        sug.className = "cm-rp-sug";
        sug.textContent = `可以補：${mark.suggestion}`;
        row.appendChild(sug);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cm-rp-dismiss";
      btn.textContent = "略過";
      btn.title = "這個標記不需要處理：不再顯示（在「🖍 紅筆」清單裡可以恢復）";
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        view.state.facet(redPenHandlers)?.dismiss(id);
      });
      row.appendChild(btn);
      wrap.appendChild(row);
    }
    // 上下的間距放在外層的內距，不用 margin：CodeMirror 量區塊的高度時不算 margin，每多一組旁註，下面的字就比它記的位置
    // 多往下 10px，點擊、左邊的來源標記都對不準（2026-11-26，和預覽區塊的 outerBlock 同一個問題）
    const outer = document.createElement("div");
    outer.className = "cm-rp-notes-outer";
    outer.appendChild(wrap);
    outer.addEventListener("mousedown", (e) => e.preventDefault());
    return outer;
  }
  ignoreEvent(): boolean {
    return true;
  }
  get estimatedHeight(): number {
    return this.items.length * 30;
  }
}

/** 標記在白板上的位置與編號（依位置排序，編號從 1 開始；✓ 不編號） */
export function placeMarks(state: EditorState, marks: RedPenMark[]): Array<{ mark: RedPenMark; from: number; to: number; n: number }> {
  const text = state.doc.toString();
  const placed: Array<{ mark: RedPenMark; from: number; to: number; n: number }> = [];
  for (const m of marks) {
    if (m.status !== "active") continue;
    const loc = locateQuote(text, m.quote, m.line);
    if (loc) placed.push({ mark: m, from: loc.from, to: loc.to, n: 0 });
  }
  placed.sort((a, b) => a.from - b.from || a.to - b.to);
  let n = 0;
  for (const p of placed) if (p.mark.type !== "check") p.n = ++n;
  return placed;
}

function build(state: EditorState, marks: RedPenMark[], visible: boolean, flash: string | null): DecorationSet {
  if (!visible || !marks.length) return Decoration.none;
  const placed = placeMarks(state, marks);
  if (!placed.length) return Decoration.none;
  const ranges: Range<Decoration>[] = [];
  const notes = new Map<number, NoteItem[]>();
  const blocks = scanBlocks(state);
  for (const p of placed) {
    const { mark } = p;
    const title = [mark.comment, mark.suggestion ? `可以補：${mark.suggestion}` : ""].filter(Boolean).join("\n");
    const cls = `cm-rp cm-rp-${mark.type}${flash === mark.id ? " cm-rp-flash" : ""}`;
    if (p.to > p.from) ranges.push(Decoration.mark({ class: cls, attributes: { title, "data-rp-id": mark.id } }).range(p.from, p.to));
    ranges.push(Decoration.widget({ widget: new BadgeWidget(p.n, mark.type, title), side: 1 }).range(p.to));
    if (!mark.comment && !mark.suggestion) continue;
    // 旁註放在那一行下方；那一行在預覽區塊（公式、圖、程式區塊、表格）裡時放在區塊下方
    const block = blocks.find((b) => p.from >= b.from && p.from <= b.to);
    const anchor = block ? block.to : state.doc.lineAt(p.from).to;
    const list = notes.get(anchor) ?? [];
    list.push({ id: mark.id, n: p.n, mark });
    notes.set(anchor, list);
  }
  for (const [anchor, items] of notes) ranges.push(Decoration.widget({ widget: new NotesWidget(items), block: true, side: 2 }).range(anchor));
  return Decoration.set(ranges, true);
}

const redPenField = StateField.define<RedPenState>({
  create: () => ({ marks: [], visible: true, flash: null, deco: Decoration.none }),
  update(v, tr) {
    let { marks, visible, flash } = v;
    let dirty = tr.docChanged;
    for (const e of tr.effects) {
      if (e.is(setRedPenMarks)) (marks = e.value), (dirty = true);
      else if (e.is(setRedPenVisible)) (visible = e.value), (dirty = true);
      else if (e.is(flashRedPen)) (flash = e.value), (dirty = true);
    }
    if (!dirty) return v;
    return { marks, visible, flash, deco: build(tr.state, marks, visible, flash) };
  },
  provide: (f) => EditorView.decorations.from(f, (s) => s.deco),
});

export function redPen(handlers: RedPenHandlers): Extension {
  return [redPenHandlers.of(handlers), redPenField];
}

/** 目前白板上找得到的標記位置（給「跳到標記」用） */
export function findMark(state: EditorState, id: string): { from: number; to: number } | null {
  const s = state.field(redPenField, false);
  if (!s) return null;
  const hit = placeMarks(state, s.marks).find((p) => p.mark.id === id);
  return hit ? { from: hit.from, to: hit.to } : null;
}
