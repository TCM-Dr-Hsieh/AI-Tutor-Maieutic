// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板的尋找、取代（2026-11-23 定案，SPEC §9）：CodeMirror 官方的搜尋面板（@codemirror/search），介面翻成中文。
 *
 * - Ctrl+F 打開尋找；Ctrl+H 打開並跳到「取代」；白板工具列的「🔍 尋找」也可以。
 * - AI 工作中白板鎖住（唯讀）時只能尋找：面板不顯示取代，取代的指令也不動作（套件本身的行為）。
 *   鎖住、解鎖時面板會跟著更新（board.ts），保留搜尋條件和取代草稿、不搶焦點。
 * - 路徑保護（兩層取聯集，一次算完整份文件）：
 *   1. 閱讀模式（markdown-it）認得的圖片、連結語法（lib/markdown.ts 的 linkSyntaxRanges）：
 *      公式、程式碼、表格、引文、清單、參照式都和閱讀模式一致，公式和程式碼裡像連結的文字不保護。
 *      文字裡自動轉成連結的網址、電子郵件（linkify）也算。
 *   2. 白板預覽顯示的（livePreview.ts 的 scanBlocks）：獨立一行的圖片、影片，表格（照表格內容再解析一次），
 *      圖說裡的連結。兩邊的規則有細微差異時，看得到的圖、連結都保護。
 *   命中和任何受保護區間有重疊（含起點、終點和中段）就跳過；零寬度的命中落在受保護區間裡也跳過。
 *   取代完再檢查一次：連結、圖片的目的地有任何一個消失或改變（改了緊鄰的字讓網址範圍變了），整次取代不執行並提示。
 *   Ctrl+D 和 Ctrl+Shift+L 停用（它們不走 test，會繞過路徑保護）。
 * - 一般文字模式按字面處理反斜線：搜尋 `\theta` 就是找 `\theta`，不是找 Tab + heta。
 * - 取代算誰寫的在 board.ts：記成獨立的 diff 點；跨行取代合併不同作者來源的行時直接拒絕。
 */
import { EditorState, type Extension, type Text } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { closeSearchPanel, openSearchPanel, search, SearchQuery, searchKeymap, searchPanelOpen, setSearchQuery } from "@codemirror/search";
import { linkDestinations, linkSyntaxRanges } from "../lib/markdown";
import { scanBlocks } from "./livePreview";

// ---------------------------------------------------------------------------
// 路徑保護
// ---------------------------------------------------------------------------

/**
 * 建立整份文件的受保護範圍：同一份文件只算一次，所有命中共用。結果是排序、合併過的 [from, to) 區間陣列，查詢用二分搜尋。
 *
 * 以前用編輯器的語法樹加上自己照白板預覽寫的公式、程式碼規則判斷，和閱讀模式對不齊，每一處不同都可能讓圖片路徑被改掉
 * （2026-11-23 複查：表格儲存格各自解析、行中的 `$$`、引文續行的 `>`、引文和清單裡的公式），
 * 現在直接用閱讀模式的解析器：閱讀模式顯示成圖片、連結的，語法就保護；不是的（公式、程式碼裡的），照常找、照常取代。
 */
function protectedRanges(state: EditorState): Array<[number, number]> {
  const ranges = linkSyntaxRanges(state.doc.toString());
  for (const b of scanBlocks(state)) {
    if (b.kind === "table") {
      // 白板預覽把表格單獨交給閱讀模式的解析器顯示（livePreview.ts 的 renderBody）：照同一份內容再找一次。
      // 閱讀模式整份解析時不一定是表格（前後文不同），白板上照樣看得到表格裡的圖片、影片。2026-11-28 起 $$ 公式的開頭三邊一致
      // （lib/mathBlock.ts），原本的例子（夾在 `$$ 說明` 和 `$$` 之間）兩邊都是公式了；保留這一層以防其他不一致
      for (const [a, z] of linkSyntaxRanges(b.content)) ranges.push([b.from + a, b.from + z]);
      continue;
    }
    if (b.kind !== "figure" && b.kind !== "video") continue;
    // 白板預覽獨立一行的圖片、影片：`![` 和圖說之後的 `](…)` 整段（圖說照常可以改）
    const line = state.doc.lineAt(b.from);
    const open = line.from + line.text.indexOf("![");
    const captionEnd = open + 2 + b.content.length;
    ranges.push([open, open + 2], [captionEnd, line.from + line.text.trimEnd().length]);
    // 圖檔的圖說在白板預覽照單行 Markdown 顯示（renderInlineMarkdown）：裡面的連結、網址也保護
    if (b.kind === "figure") for (const [a, z] of linkSyntaxRanges(b.content, true)) ranges.push([open + 2 + a, open + 2 + z]);
  }
  // 合併重疊的區間、排序
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) {
      last[1] = Math.max(last[1], r[1]);
    } else {
      merged.push([r[0], r[1]]);
    }
  }
  return merged;
}

/**
 * #1 修正：二分搜尋找第一個 `ranges[idx][1] > from` 的區間。
 * - 零寬度（from === to）：from 在 [ranges[idx][0], ranges[idx][1]) 裡就擋。
 * - 有長度（from < to）：只要 ranges[idx][0] < to 就是有重疊（起點、終點或中段），擋。
 */
function overlapsProtected(ranges: Array<[number, number]>, from: number, to: number): boolean {
  // 二分搜尋：找第一個 ranges[mid][1] > from 的 idx
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid][1] <= from) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= ranges.length) return false;
  if (from === to) return ranges[lo][0] <= from; // 零寬度：from 在區間裡
  return ranges[lo][0] < to; // 有長度：區間起點 < to 就是有重疊
}

/**
 * 閱讀模式和白板預覽裡所有連結、圖片的目的地（取代完檢查用）：
 * 閱讀模式整份的、白板預覽的表格和圖說裡的（照同一個解析器），白板預覽獨立一行的圖片、影片的 `](…)`。
 */
function destinations(doc: Text): string[] {
  // 閱讀模式、白板預覽分開記：一邊多出來的圖不能抵掉另一邊消失的圖
  const out = linkDestinations(doc.toString()).map((d) => `閱讀 ${d}`);
  const preview = (list: string[]) => out.push(...list.map((d) => `預覽 ${d}`));
  for (const b of scanBlocks(EditorState.create({ doc }))) {
    if (b.kind === "table") preview(linkDestinations(b.content));
    if (b.kind !== "figure" && b.kind !== "video") continue;
    const line = doc.lineAt(b.from).text;
    preview([`${b.kind} ${line.slice(line.indexOf("![") + 2 + b.content.length).trimEnd()}`]);
    if (b.kind === "figure") preview(linkDestinations(b.content, true));
  }
  return out;
}

/**
 * after 包含 before 的每一個（可以多出來，例如拿掉反引號讓程式碼變成連結；不能少、不能變）。
 * 已知限制：只比對「有哪些」，不追蹤每一個的位置。同一次取代改掉一個網址、又在別處剛好生出一個一模一樣的，會被當成沒變
 * （`//example.com/a more` 和 `// example.com/a` 一起刪掉空格；2026-11-23 複查後決定不追蹤位置）
 */
function keepsAll(before: string[], after: string[]): boolean {
  const left = new Map<string, number>();
  for (const d of after) left.set(d, (left.get(d) ?? 0) + 1);
  for (const d of before) {
    const n = left.get(d) ?? 0;
    if (!n) return false;
    left.set(d, n - 1);
  }
  return true;
}

/**
 * 取代完的檢查：連結、圖片的目的地有任何一個消失或改變，整次取代不執行並提示。
 * 路徑本身不找、不取代，但改了緊鄰的字可能讓閱讀模式重新切分文字、改到網址的範圍
 * （2026-11-23 複查：`//example.com/a**粗體**` 的 `*` 換成 `_`，`__粗體__` 併進網址；`~~old~~~@example.com` 的信箱是 `~@example.com`）
 */
const keepDestinations = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input.replace")) return tr;
  if (keepsAll(destinations(tr.startState.doc), destinations(tr.newDoc))) return tr;
  window.alert?.("這次取代會改到連結或圖片的網址（例如緊接在網址旁邊的字併進網址），所以沒有執行。\n\n請改用範圍小一點的搜尋條件，或手動修改網址旁邊的字。");
  return [];
});

/** 快取：同一份文件版本只算一次 */
let cachedDoc: unknown = null;
let cachedRanges: Array<[number, number]> = [];

/** 搜尋條件的 test：命中有沒有碰到受保護的範圍 */
export function outsideProtectedRanges(_match: string, state: EditorState, from: number, to: number): boolean {
  if (cachedDoc !== state.doc) {
    cachedDoc = state.doc;
    cachedRanges = protectedRanges(state);
  }
  return !overlapsProtected(cachedRanges, from, to);
}

// ---------------------------------------------------------------------------
// 一般文字模式：反斜線按字面處理；路徑保護
// ---------------------------------------------------------------------------

const patchQuery = EditorState.transactionExtender.of((tr) => {
  const effects = tr.effects.flatMap((e) => {
    if (!e.is(setSearchQuery)) return [];
    const q = e.value;
    const needLiteral = !q.regexp && !q.literal;
    if (q.test === outsideProtectedRanges && !needLiteral) return [];
    return [
      setSearchQuery.of(
        new SearchQuery({
          search: q.search,
          caseSensitive: q.caseSensitive,
          literal: q.regexp ? q.literal : true,
          regexp: q.regexp,
          replace: q.replace,
          wholeWord: q.wholeWord,
          test: outsideProtectedRanges,
        }),
      ),
    ];
  });
  return effects.length ? { effects } : null;
});

// ---------------------------------------------------------------------------
// 面板的中文
// ---------------------------------------------------------------------------

const PHRASES: Record<string, string> = {
  Find: "尋找",
  Replace: "取代為",
  next: "下一個",
  previous: "上一個",
  all: "全選",
  "match case": "大小寫要相同",
  regexp: "正規表示式",
  "by word": "全字",
  replace: "取代",
  "replace all": "全部取代",
  close: "關閉",
  "current match": "目前找到的",
  "on line": "在第幾行：",
  "replaced $ matches": "取代了 $ 處",
  "replaced match on line $": "取代了第 $ 行的一處",
  "Go to line": "跳到第幾行",
  go: "跳過去",
};

// ---------------------------------------------------------------------------
// 公開 API
// ---------------------------------------------------------------------------

/** 打開尋找面板；replace：游標放在「取代為」（唯讀時沒有這一欄，停在尋找） */
export function openFindReplace(view: EditorView, replace = false): boolean {
  openSearchPanel(view);
  if (replace && !view.state.readOnly) view.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]")?.focus();
  return true;
}

/** 面板的取代草稿：唯讀模式時面板沒有取代欄，重建後才有，要另外存。用 WeakMap 避免不同白板互相干擾 */
const savedReplaceDraft = new WeakMap<EditorView, string>();

/**
 * 鎖住、解鎖白板時更新面板：保留搜尋條件（含正規表示式、取代草稿），不搶焦點。
 */
export function refreshSearchPanel(view: EditorView): void {
  if (!searchPanelOpen(view.state)) return;
  const searchValue = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=search]")?.value ?? "";
  const replaceEl = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]");
  const replaceValue = replaceEl?.value ?? savedReplaceDraft.get(view) ?? "";
  savedReplaceDraft.set(view, replaceValue);
  const caseSensitive = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=case]")?.checked ?? false;
  const regexp = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=re]")?.checked ?? false;
  const wholeWord = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=word]")?.checked ?? false;
  const panelDom = view.dom.querySelector(".cm-search");
  const focusedInPanel = panelDom?.contains(document.activeElement) ?? false;
  const prevFocus = focusedInPanel ? null : (document.activeElement as HTMLElement | null);
  closeSearchPanel(view);
  openSearchPanel(view);
  view.dispatch({
    effects: setSearchQuery.of(
      new SearchQuery({ search: searchValue, caseSensitive, regexp, replace: replaceValue, wholeWord }),
    ),
  });
  const newReplaceEl = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]");
  if (newReplaceEl && newReplaceEl.value !== replaceValue) {
    newReplaceEl.value = replaceValue;
    newReplaceEl.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (prevFocus) prevFocus.focus();
}

/** 過濾掉不走 test 的多重選取快捷鍵 */
const filteredSearchKeymap = searchKeymap.filter((k) => k.key !== "Mod-d" && k.key !== "Mod-Shift-l");

export function findReplace(): Extension {
  return [
    search({ top: true }),
    patchQuery,
    keepDestinations,
    EditorState.phrases.of(PHRASES),
    EditorState.allowMultipleSelections.of(true),
    keymap.of([{ key: "Mod-h", run: (view) => openFindReplace(view, true), preventDefault: true, scope: "editor search-panel" }, ...filteredSearchKeymap]),
  ];
}
