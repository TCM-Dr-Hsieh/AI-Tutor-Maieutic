// @vitest-environment jsdom
/**
 * 白板的尋找、取代（2026-11-23 定案，SPEC §9）：真的打開白板上的尋找面板，打字、按「取代」「全部取代」，
 * 看白板的文字、diff 點、逐行作者（重新打開時照 diff 點重播也一樣）
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Transaction } from "@codemirror/state";
import { BoardController } from "./board";
import { blameCheckpoints, formatTimelineForAI } from "../lib/history";
import { linkSyntaxRanges } from "../lib/markdown";
import { VIDEO_LINE_RE } from "../figure/video";

// jsdom 沒有排版：捲到找到的地方時，CodeMirror 量文字的位置要用到
beforeAll(() => {
  const rects = Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = () => rects;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

let clock = Date.now();
function makeBoard(initialText = ""): BoardController {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new BoardController({ parent, initialText, checkpoints: [], handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
}
/** 學生在最後面打字，停下來（存成一個點） */
function typeAndPause(b: BoardController, text: string): void {
  const end = b.view.state.doc.length;
  b.view.dispatch({ changes: { from: end, insert: text }, annotations: [Transaction.userEvent.of("input.type"), Transaction.time.of((clock += 1000))] });
  b.flushTyping();
}

const panel = (b: BoardController) => b.view.dom.querySelector<HTMLElement>(".cm-search");
const field = (b: BoardController, name: string) => panel(b)?.querySelector<HTMLInputElement>(`input[name=${name}]`) ?? null;
const panelButton = (b: BoardController, name: string) => panel(b)!.querySelector<HTMLButtonElement>(`button[name=${name}]`)!;
/** 在面板的欄位裡打字（面板在 input、keyup 時讀欄位） */
function fill(b: BoardController, name: string, value: string): void {
  const el = field(b, name)!;
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
}
function replaceAllWith(b: BoardController, search: string, replace: string): void {
  b.openSearch(true);
  fill(b, "search", search);
  fill(b, "replace", replace);
  panelButton(b, "replaceAll").click();
}
const sources = (b: BoardController) => b.currentBlame().map((l) => l.source);

describe("白板的尋找、取代", () => {
  it("面板是中文；Ctrl+F 打開尋找，Ctrl+H 打開後游標在「取代為」", () => {
    const b = makeBoard("細胞膜\n");
    b.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(panel(b)).not.toBeNull();
    expect(field(b, "search")!.placeholder).toBe("尋找");
    expect(field(b, "replace")!.placeholder).toBe("取代為");
    expect(panelButton(b, "next").textContent).toBe("下一個");
    expect(panelButton(b, "replaceAll").textContent).toBe("全部取代");
    // 打開時游標在「尋找」：jsdom 的 select() 不移動焦點，這一項在瀏覽器實測
    b.view.contentDOM.focus();
    b.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "h", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(field(b, "replace"));
    // 游標在「尋找」欄時按 Ctrl+H：也跳到「取代為」（瀏覽器實測時發現：原本只在白板內容上有效，接著打的字進了尋找欄）
    field(b, "search")!.focus();
    const e = new KeyboardEvent("keydown", { key: "h", ctrlKey: true, bubbles: true, cancelable: true });
    field(b, "search")!.dispatchEvent(e);
    expect(document.activeElement).toBe(field(b, "replace"));
    expect(e.defaultPrevented).toBe(true);
    b.destroy();
  });

  it("全部取代：一個獨立的點「[尋找取代] 取代 2 處」；學生寫的行照舊是學生的，AI 寫的行照舊是 AI 的（重新打開照 diff 點重播也一樣）", () => {
    const b = makeBoard();
    typeAndPause(b, "學生：細胞膜是一層膜");
    b.replaceAll("學生：細胞膜是一層膜\nAI：細胞膜由磷脂質雙層組成", "agent", "AI");
    expect(sources(b)).toEqual(["typing", "agent"]);
    replaceAllWith(b, "細胞膜", "細胞質膜");
    expect(b.getText()).toBe("學生：細胞質膜是一層膜\nAI：細胞質膜由磷脂質雙層組成");
    const last = b.checkpoints.at(-1)!;
    expect([last.source, last.note]).toEqual(["replace", "取代 2 處"]);
    expect(formatTimelineForAI(b.checkpoints)).toContain("[尋找取代] 取代 2 處");
    expect(sources(b)).toEqual(["typing", "agent"]);
    expect(blameCheckpoints(b.checkpoints).map((l) => l.source)).toEqual(["typing", "agent"]);
    b.destroy();
  });

  it("取代一處（「取代」按鈕）：「取代 1 處」；之後學生自己改那一行，才變成學生寫的", () => {
    const b = makeBoard();
    b.replaceAll("AI：細胞膜由磷脂質雙層組成", "agent", "AI");
    b.openSearch(true);
    fill(b, "search", "磷脂質");
    fill(b, "replace", "磷脂");
    panelButton(b, "next").click(); // 先找到
    panelButton(b, "replace").click();
    expect(b.getText()).toBe("AI：細胞膜由磷脂雙層組成");
    expect(b.checkpoints.at(-1)!.note).toBe("取代 1 處");
    expect(sources(b)).toEqual(["agent"]);
    b.view.dispatch({ changes: { from: 0, to: 3, insert: "我想：" }, annotations: [Transaction.userEvent.of("input.type"), Transaction.time.of((clock += 1000))] });
    b.flushTyping();
    expect(sources(b)).toEqual(["typing"]);
    b.destroy();
  });

  it("圖片、影片、連結的路徑不找、不取代：說明文字照常取代，路徑和 ![ ]( ) 不動", () => {
    const text = ["細胞膜的構造如下", "![細胞膜的構造](figures/細胞膜.svg)", "參考：[細胞膜](https://example.com/細胞膜)", ""].join("\n");
    const b = makeBoard(text);
    replaceAllWith(b, "細胞膜", "細胞質膜");
    expect(b.getText()).toBe(["細胞質膜的構造如下", "![細胞質膜的構造](figures/細胞膜.svg)", "參考：[細胞質膜](https://example.com/細胞膜)", ""].join("\n"));
    expect(b.checkpoints.at(-1)!.note).toBe("取代 3 處");
    // 只出現在路徑、語法符號裡的：找不到，全部取代沒有動作
    const n = b.checkpoints.length;
    replaceAllWith(b, "figures", "img");
    replaceAllWith(b, "](", "]（");
    expect(b.checkpoints.length).toBe(n);
    expect(b.getText()).toContain("![細胞質膜的構造](figures/細胞膜.svg)");
    b.destroy();
  });

  it("正規表示式取代也跳過路徑", () => {
    const b = makeBoard("x 與 x\n![x 的圖](figures/x.svg)\n");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\bx\\b");
    fill(b, "replace", "t");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("t 與 t\n![t 的圖](figures/x.svg)\n");
    b.destroy();
  });

  it("全部取代算一個復原步驟：按一次復原就回到原本的文字和作者", () => {
    const b = makeBoard();
    typeAndPause(b, "學生：細胞膜");
    b.replaceAll("學生：細胞膜\nAI：細胞膜", "agent", "AI");
    replaceAllWith(b, "細胞膜", "膜");
    b.undo();
    expect(b.getText()).toBe("學生：細胞膜\nAI：細胞膜");
    expect(sources(b)).toEqual(["typing", "agent"]);
    b.destroy();
  });

  it("AI 工作中（白板鎖住）：可以尋找，不能取代（面板沒有「取代為」，按鍵也不動作）", () => {
    const b = makeBoard("細胞膜\n細胞膜\n");
    b.setLocked(true);
    b.openSearch(true);
    expect(panel(b)).not.toBeNull();
    expect(field(b, "replace")).toBeNull();
    fill(b, "search", "細胞膜");
    panelButton(b, "next").click();
    const sel = b.view.state.selection.main;
    expect(b.view.state.sliceDoc(sel.from, sel.to)).toBe("細胞膜");
    b.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "h", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(b.getText()).toBe("細胞膜\n細胞膜\n");
    b.destroy();
  });
});

describe("[P2] 跨行取代的作者保護（2026-11-23 複查）", () => {
  it("檢查者的例子：把學生和 AI 兩行之間的換行換成空格 → 拒絕，白板不變（否則合併後不管標誰都有資料遺失風險）", () => {
    const b = makeBoard();
    b.replaceAll("AI 寫的\n學生寫的", "agent", "AI");
    b.view.dispatch({ changes: { from: 0, to: "AI 寫的".length, insert: "學生打的" }, annotations: [Transaction.userEvent.of("input.type"), Transaction.time.of((clock += 1000))] });
    b.flushTyping();
    expect(sources(b)).toEqual(["typing", "agent"]);
    const n = b.checkpoints.length;
    // 用正規表示式把換行換成空格：會合併不同作者的行，拒絕
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n");
    fill(b, "replace", " ");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("學生打的\n學生寫的");
    expect(b.checkpoints.length).toBe(n);
    expect(sources(b)).toEqual(["typing", "agent"]);
    b.destroy();
  });

  it("學生在前、AI 在後也拒絕", () => {
    const b = makeBoard();
    typeAndPause(b, "學生的");
    b.replaceAll("學生的\nAI 補的", "agent", "AI");
    expect(sources(b)).toEqual(["typing", "agent"]);
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n");
    fill(b, "replace", " ");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("學生的\nAI 補的");
    expect(sources(b)).toEqual(["typing", "agent"]);
    b.destroy();
  });

  it("貼上＋AI 也拒絕（貼上、匯入在詳解模式也受保護）", () => {
    const b = makeBoard();
    b.replaceAll("貼上的\nAI 的", "agent", "AI");
    // 把第一行改成 paste 來源
    b.view.dispatch({ changes: { from: 0, to: "貼上的".length, insert: "貼上的內容" }, annotations: [Transaction.userEvent.of("input.paste"), Transaction.time.of((clock += 1000))] });
    b.flushTyping();
    expect(sources(b)).toEqual(["paste", "agent"]);
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n");
    fill(b, "replace", " ");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("貼上的內容\nAI 的");
    expect(sources(b)).toEqual(["paste", "agent"]);
    b.destroy();
  });

  it("對照組：都是同一個作者的行，跨行取代照常執行", () => {
    const b = makeBoard();
    typeAndPause(b, "第一行\n第二行");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n");
    fill(b, "replace", " ");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("第一行 第二行");
    b.destroy();
  });

  it("存檔重開後照 diff 點重播：同作者的跨行取代，作者不變", () => {
    const b = makeBoard();
    b.replaceAll("AI 第一行\nAI 第二行", "agent", "AI");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n");
    fill(b, "replace", " ");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("AI 第一行 AI 第二行");
    expect(sources(b)).toEqual(["agent"]);
    expect(blameCheckpoints(b.checkpoints).map((l) => l.source)).toEqual(["agent"]);
    b.destroy();
  });
});

describe("[P2] 路徑保護：巢狀括號和程式碼區塊（2026-11-23 複查）", () => {
  it("檢查者的例子：URL 有括號 Part_(a)/balanced-OLD：路徑不被改掉", () => {
    const text = "看 [連結](https://x.y/Part_(a)/balanced-OLD) 結束";
    const b = makeBoard(text);
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("看 [連結](https://x.y/Part_(a)/balanced-OLD) 結束");
    b.destroy();
  });

  it("程式碼區塊裡的 handlers[i](OLD) 不被當成連結：照常取代", () => {
    const lines = ["說明", "```", "handlers[i](OLD)", "```", ""];
    const b = makeBoard(lines.join("\n"));
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(["說明", "```", "handlers[i](NEW)", "```", ""].join("\n"));
    b.destroy();
  });

  it("行內程式碼裡的 `[a](b)` 不被當成連結：照常取代", () => {
    const b = makeBoard("見 `[OLD](path)` 說明\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("見 `[NEW](path)` 說明\n");
    b.destroy();
  });

  it("圖片連結 [![alt](img)](url/OLD)：外層路徑不被改掉", () => {
    const b = makeBoard("[![alt](img.svg)](https://example.com/OLD)\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("[![alt](img.svg)](https://example.com/OLD)\n");
    b.destroy();
  });

  it("圖片連結 [![alt](img)](url/OLD)：路徑不被改掉", () => {
    const b = makeBoard("[![alt](img.svg)](https://example.com/OLD)\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("[![alt](img.svg)](https://example.com/OLD)\n");
    b.destroy();
  });

  it("巢狀方括號的文字連結 [參考 [附註]](url/OLD)：路徑不被改掉", () => {
    const b = makeBoard("[參考 [附註]](https://example.com/nested-OLD)\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("[參考 [附註]](https://example.com/nested-OLD)\n");
    b.destroy();
  });

  it("零寬度插入也不能落在路徑裡：(?=figures/) 不改路徑", () => {
    const b = makeBoard("![圖說](figures/OLD.svg)\n");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "(?=figures/)");
    fill(b, "replace", "draft-");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("![圖說](figures/OLD.svg)\n");
    b.destroy();
  });

  it("影片時間 t=30,45 不被改掉：只想把圖說裡的 30 換成 50", () => {
    const b = makeBoard('![第 30 分鐘](media/video.mp4#t=30,45 "t=30,45")\n');
    replaceAllWith(b, "30", "50");
    // 圖說裡的「30」被改成「50」；路徑和標題裡的不改
    expect(b.getText()).toBe('![第 50 分鐘](media/video.mp4#t=30,45 "t=30,45")\n');
    b.destroy();
  });

  it("正規表示式橫跨整個連結（foo.*bar）：不改路徑", () => {
    const b = makeBoard("foo ![alt](figures/a.svg) bar\n");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "foo.*bar");
    fill(b, "replace", "replaced");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("foo ![alt](figures/a.svg) bar\n");
    b.destroy();
  });

  it("外層不是連結、內層是連結：[註：[連結](url/OLD)] 路徑照樣保護", () => {
    const b = makeBoard("[註：[連結](https://example.com/OLD)]\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("[註：[連結](https://example.com/OLD)]\n");
    b.destroy();
  });

  it("程式碼區塊：~~~ 開頭的也認得，裡面的 ~~~ 不會提早結束", () => {
    const lines = ["說明", "~~~~", "[OLD](path)", "~~~", "[OLD](path)", "~~~~", ""];
    const b = makeBoard(lines.join("\n"));
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(["說明", "~~~~", "[NEW](path)", "~~~", "[NEW](path)", "~~~~", ""].join("\n"));
    b.destroy();
  });

  it("跨行連結的括號內換行也受保護", () => {
    const b = makeBoard("![alt](\n  media/v.mp4\n)\n");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n");
    fill(b, "replace", " ");
    panelButton(b, "replaceAll").click();
    // 路徑裡的換行不被改；白板的第一行之前沒有換行
    expect(b.getText()).toContain("media/v.mp4");
    expect(b.getText()).toContain("](");
    b.destroy();
  });

  it("縮排程式碼（四格）不是圍欄開頭：後面的巢狀連結照樣保護", () => {
    const lines = ["正文", "    ```", "[參考 [附註]](url/OLD)", ""];
    const b = makeBoard(lines.join("\n"));
    replaceAllWith(b, "OLD", "NEW");
    // 四格縮排的三個反引號不是圍欄，第三行的連結路徑受保護
    expect(b.getText()).toContain("url/OLD");
    b.destroy();
  });

  it("跨行行內程式碼裡的 handlers[i](OLD) 照常取代", () => {
    const b = makeBoard("前文 `abc\n[x](OLD)` 後文\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("前文 `abc\n[x](NEW)` 後文\n");
    b.destroy();
  });

  it("金額 $5 不是公式：中間的圖片路徑照樣保護", () => {
    const b = makeBoard("預算 $5\n![圖](figures/OLD.svg)\n另一筆 $10\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toContain("figures/OLD.svg");
    b.destroy();
  });

  it("參考式圖片 ![圖][ref] + [ref]: figures/OLD.svg：定義裡的路徑不被改掉", () => {
    const b = makeBoard("![圖][ref]\n\n[ref]: figures/OLD.svg\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toContain("figures/OLD.svg");
    b.destroy();
  });

  it("參考式：引用鍵改了，閱讀模式就找不到定義（整個 [ref] 和定義都受保護）", () => {
    const b = makeBoard("![示意圖][ref]\n\n[ref]: figures/OLD.svg\n");
    replaceAllWith(b, "ref", "NEW");
    // 引用鍵和定義的 [ref] 都不會被改
    expect(b.getText()).toContain("[ref]");
    b.destroy();
  });

  it("參考式定義：網址前的換行和縮排也受保護", () => {
    const b = makeBoard("![圖][ref]\n\n[ref]:\n  figures/OLD.svg\n");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n  ");
    fill(b, "replace", "draft-");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toContain("figures/OLD.svg");
    expect(b.getText()).not.toContain("draft-");
    b.destroy();
  });

  it("省略引用鍵的參考式：![示意圖] 取代「示意圖」→「範例圖」時不改壞（和定義一起受保護）", () => {
    const b = makeBoard("![示意圖]\n\n[示意圖]: figures/OLD.svg\n");
    replaceAllWith(b, "示意圖", "範例圖");
    // 兩處都不被改：改了閱讀模式就找不到定義
    expect(b.getText()).toContain("![示意圖]");
    expect(b.getText()).toContain("[示意圖]:");
    b.destroy();
  });

  it("完整參考式 ![圖說][ref]：圖說可以取代，引用鍵 [ref] 不能", () => {
    const b = makeBoard("![OLD圖說][ref]\n\n[ref]: figures/OLD.svg\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toContain("![NEW圖說]");
    expect(b.getText()).toContain("[ref]:");
    expect(b.getText()).toContain("figures/OLD.svg");
    b.destroy();
  });

  it("行內程式碼裡的 $HOME 不被當成公式起點：中間的圖片路徑照樣保護", () => {
    const b = makeBoard("`$HOME` ![圖](figures/OLD.svg) `$USER`\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toContain("figures/OLD.svg");
    b.destroy();
  });

  it("縮排程式碼（四格空白、一個 Tab）裡的 $$ 不是公式開頭：後方圖片的路徑照樣保護", () => {
    for (const indent of ["    ", "\t"]) {
      const lines = ["正文", "", `${indent}$$`, "", "![圖](figures/OLD.svg)", "", "$$", "x^2", "$$", ""];
      const b = makeBoard(lines.join("\n"));
      replaceAllWith(b, "OLD", "NEW");
      expect(b.getText()).toContain("figures/OLD.svg");
      b.destroy();
    }
  });

  it("空引用鍵的參考式 ![示意圖][]、[示意圖][]：取代「示意圖」時引用和定義都不改", () => {
    for (const ref of ["![示意圖][]", "[示意圖][]"]) {
      const b = makeBoard(`${ref}\n\n[示意圖]: figures/OLD.svg\n`);
      replaceAllWith(b, "示意圖", "範例圖");
      expect(b.getText()).toBe(`${ref}\n\n[示意圖]: figures/OLD.svg\n`);
      b.destroy();
    }
  });

  it("參考鍵照閱讀模式的規則配對：![Σ] 對得到 [ς] 的定義，引用受保護", () => {
    const b = makeBoard("![Σ]\n\n[ς]: figures/OLD.svg\n");
    replaceAllWith(b, "Σ", "X");
    expect(b.getText()).toBe("![Σ]\n\n[ς]: figures/OLD.svg\n");
    b.destroy();
  });

  it("行內程式碼 `$HOME` 後面的公式照常找得到：$f[x](math-OLD)$ 的 OLD 換成 NEW", () => {
    const b = makeBoard("`$HOME` $f[x](math-OLD)$\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("`$HOME` $f[x](math-NEW)$\n");
    b.destroy();
  });

  it("程式碼裡的 $$ 不影響後方圖片的路徑保護", () => {
    const lines = ["```", "$$", "```", "![圖](figures/OLD.svg)", "$$", "x^2", "$$", ""];
    const b = makeBoard(lines.join("\n"));
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toContain("figures/OLD.svg");
    b.destroy();
  });

  it("自動連結 <https://example.com/OLD>：網址不被改掉", () => {
    const b = makeBoard("見 <https://example.com/OLD> 說明\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toContain("example.com/OLD");
    b.destroy();
  });

  it("區塊公式 $$ 裡的 f[x](formula-OLD) 照常取代（不被假連結保護擋掉）", () => {
    const b = makeBoard("$$\nf[x](formula-OLD)\n$$\n$x^2$\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toContain("formula-NEW");
    b.destroy();
  });

  it("公式 $f[x](math-OLD)$ 裡的文字照常找、照常取代", () => {
    const b = makeBoard("$f[x](math-OLD)$ 和 [連結](url/OLD)\n");
    replaceAllWith(b, "OLD", "NEW");
    // 公式裡的改了，連結路徑裡的沒改
    expect(b.getText()).toBe("$f[x](math-NEW)$ 和 [連結](url/OLD)\n");
    b.destroy();
  });
});

describe("[P2] 路徑保護照閱讀模式的解析器（2026-11-23 複查）", () => {
  it("表格：左右欄的 $5、$10 或各一個反引號不會跨儲存格配成公式、程式碼：圖說照常取代，路徑不改", () => {
    for (const [left, right] of [["$5", "$10"], ["`", "`"]]) {
      const text = ["| 左 | 圖 | 右 |", "| --- | --- | --- |", `| ${left} | ![插圖 OLD](figures/OLD.svg) | ${right} |`, ""].join("\n");
      const b = makeBoard(text);
      replaceAllWith(b, "OLD", "NEW");
      expect(b.getText()).toBe(text.replace("插圖 OLD", "插圖 NEW"));
      b.destroy();
    }
  });

  it("行中的 $$（`示例` $$）不是區塊公式的開頭：下方的圖片路徑照樣保護，後面真正的公式照常取代", () => {
    const lines = ["`示例` $$", "![圖 OLD](figures/OLD.svg)", "見 ![圖 OLD](figures/OLD2.svg) 說明", "$$", "f[x](formula-OLD)", "$$", ""];
    const b = makeBoard(lines.join("\n"));
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(["`示例` $$", "![圖 NEW](figures/OLD.svg)", "見 ![圖 NEW](figures/OLD2.svg) 說明", "$$", "f[x](formula-NEW)", "$$", ""].join("\n"));
    b.destroy();
  });

  it("引文裡跨行的參考鍵：![參考 文字] 對得到 `> [參考` `> 文字]:` 的定義，取代「參考」時引用和定義都不改", () => {
    const text = ["![參考 文字]", "", "> [參考", "> 文字]: figures/OLD.svg", ""].join("\n");
    const b = makeBoard(text);
    replaceAllWith(b, "參考", "引用");
    expect(b.getText()).toBe(text);
    b.destroy();
  });

  it("連結文字跨行、有巢狀方括號（以前的已知限制）：網址照樣保護", () => {
    const b = makeBoard("[參考 [附註]\n下行](https://example.com/OLD) 和 OLD\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("[參考 [附註]\n下行](https://example.com/OLD) 和 NEW\n");
    b.destroy();
  });

  // 2026-11-28 起 $$ 公式區塊的開頭三邊一致（lib/mathBlock.ts）：原本用「$$ 註」開頭做兩邊不一致的例子，改用縮排四格
  // （閱讀模式是程式碼，白板預覽去掉空白後照樣是圖片、表格）
  it("白板預覽顯示成圖片的整行：閱讀模式當成程式碼（縮排四格）時路徑也保護", () => {
    const text = ["    ![圖 OLD](figures/OLD.svg)", ""].join("\n");
    const b = makeBoard(text);
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(text.replace("圖 OLD", "圖 NEW"));
    b.destroy();
  });

  it("「$$ 註」開頭：白板預覽、閱讀模式都當成公式（兩邊都不顯示成圖片），公式裡像圖片的字照常取代", () => {
    const text = ["$$ 註", "![圖 OLD](figures/OLD.svg)", "$$", ""].join("\n");
    const b = makeBoard(text);
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(text.replace(/OLD/g, "NEW"));
    b.destroy();
  });
});

describe("[P2] 白板預覽的表格、自動轉成連結的網址（2026-11-23 複查）", () => {
  it("表格夾在 `$$ 說明` 和 `$$` 之間：2026-11-28 起白板預覽、閱讀模式都當成公式（表格不顯示），公式裡像圖片的字照常取代", () => {
    // 原本白板預覽只認整行剛好是 $$：這裡顯示成表格，閱讀模式卻是公式，靠白板預覽那一層保護路徑；開頭的規則改成三邊一致之後兩邊都是公式
    const text = ["$$ 說明", "| 圖 | 影片 |", "| --- | --- |", "| ![插圖 OLD](figures/OLD.svg) | ![片段 OLD](media/OLD.mp4) |", "$$", ""].join("\n");
    const b = makeBoard(text);
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(text.replace(/OLD/g, "NEW"));
    b.destroy();
  });

  it("直接貼上的網址、電子郵件（閱讀模式自動轉成連結）：不改；閱讀模式不轉的 www.、網域和程式碼裡的網址、信箱照常取代", () => {
    const text =
      "網址 https://example.invalid/OLD 信箱 OLD@example.com 協定相對 //h.example/OLD 網域 www.example.com/OLD 程式碼 `https://example.invalid/OLD` `OLD@example.com` 文字 OLD\n";
    const b = makeBoard(text);
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(
      "網址 https://example.invalid/OLD 信箱 OLD@example.com 協定相對 //h.example/OLD 網域 www.example.com/NEW 程式碼 `https://example.invalid/NEW` `NEW@example.com` 文字 NEW\n",
    );
    b.destroy();
  });

  it("表格儲存格、引文裡的網址也不改；公式裡的照常取代", () => {
    const text = ["| 來源 |", "| --- |", "| https://example.invalid/OLD |", "", "> 見 OLD@example.com", "", "$\\text{https://example.invalid/OLD}$", ""].join("\n");
    const b = makeBoard(text);
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(text.replace("$\\text{https://example.invalid/OLD}$", "$\\text{https://example.invalid/NEW}$"));
    b.destroy();
  });

  it("圖說在白板預覽照 Markdown 顯示：圖說裡的網址不改，其餘的字照常取代", () => {
    const b = makeBoard("![OLD 參考 https://example.invalid/OLD](figures/a.svg)\n");
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe("![NEW 參考 https://example.invalid/OLD](figures/a.svg)\n");
    b.destroy();
  });
});

describe("[P2] 取代完檢查連結、圖片的目的地（2026-11-23 複查）", () => {
  /** 取代一次，回傳有沒有跳出「沒有執行」的提示 */
  function replaceExpectingRefusal(b: BoardController, search: string, replace: string): string[] {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    try {
      replaceAllWith(b, search, replace);
      return alert.mock.calls.map((c) => String(c[0]));
    } finally {
      alert.mockRestore();
    }
  }

  it("網址緊接著粗體：`*` 換成 `_` 會讓 `__粗體__` 併進網址 → 整次不執行，白板不變、有提示", () => {
    const text = "//example.com/a**粗體** 和 **另一段**\n";
    const b = makeBoard(text);
    const n = b.checkpoints.length;
    const alerts = replaceExpectingRefusal(b, "*", "_");
    expect(b.getText()).toBe(text);
    expect(b.checkpoints.length).toBe(n);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("網址");
    b.destroy();
  });

  it("粗體裡的網址、信箱：`**` 換成 `__` 後閱讀模式不再轉成連結（連結消失） → 不執行", () => {
    const text = "**//example.com/x** 和 **a@b.com**\n";
    const b = makeBoard(text);
    const alerts = replaceExpectingRefusal(b, "*", "_");
    expect(b.getText()).toBe(text);
    expect(alerts).toHaveLength(1);
    b.destroy();
  });

  it("~~old~~~@example.com（閱讀模式的信箱是 ~@example.com，搜尋沒保護到）：把 example 換成 sample → 不執行", () => {
    const text = "~~old~~~@example.com 和 example\n";
    const b = makeBoard(text);
    const alerts = replaceExpectingRefusal(b, "example", "sample");
    expect(b.getText()).toBe(text);
    expect(alerts).toHaveLength(1);
    b.destroy();
  });

  it("圖說換成含 `](` 的文字會改到圖片路徑（閱讀模式、白板預覽都會） → 不執行", () => {
    for (const text of ["![a](figures/x.svg)\n", "    ![a](figures/x.svg)\n"]) {
      const b = makeBoard(text);
      const alerts = replaceExpectingRefusal(b, "a", "a](y.svg");
      expect(b.getText()).toBe(text);
      expect(alerts).toHaveLength(1);
      b.destroy();
    }
  });

  it("刪掉 `Here! [教材](…)` 的空格：連結變成圖片（網址一樣） → 不執行", () => {
    const text = "Here! [教材](https://example.invalid/page.html)\n";
    const b = makeBoard(text);
    const alerts = replaceExpectingRefusal(b, " ", "");
    expect(b.getText()).toBe(text);
    expect(alerts).toHaveLength(1);
    b.destroy();
  });

  it("白板預覽的圖消失、閱讀模式剛好多出同一張圖：照樣算消失 → 不執行", () => {
    // 縮排四格的一張圖：白板預覽是圖片、閱讀模式是程式碼。開頭的空白換成「見 」：白板預覽不再是獨立一行的圖（圖不見），
    // 閱讀模式變成段落裡的圖（多出同一張圖）
    const text = ["    ![插圖](figures/OLD.svg)", ""].join("\n");
    const b = makeBoard(text);
    const alerts = replaceExpectingRefusal(b, "    ", "見 ");
    expect(b.getText()).toBe(text);
    expect(alerts).toHaveLength(1);
    b.destroy();
  });

  it("對照組：目的地不變的取代照常執行，沒有提示", () => {
    const b = makeBoard("見 https://example.invalid/x 和 **OLD**\n");
    const alerts = replaceExpectingRefusal(b, "OLD", "NEW");
    expect(b.getText()).toBe("見 https://example.invalid/x 和 **NEW**\n");
    expect(alerts).toEqual([]);
    b.destroy();
  });
});

describe("[P3] 自動轉成連結的範圍照閱讀模式的文字段落（2026-11-23 複查）", () => {
  it("粗體、刪除線緊接著信箱：粗體裡的字照常取代，信箱不改（含圖說）", () => {
    for (const [before, after] of [
      ["**OLD**support@example.com，另有 OLD\n", "**NEW**support@example.com，另有 NEW\n"],
      ["~~OLD~~support@example.com，另有 OLD\n", "~~NEW~~support@example.com，另有 NEW\n"],
      ["![**OLD**support@example.com 說明](figures/a.svg)\n", "![**NEW**support@example.com 說明](figures/a.svg)\n"],
    ]) {
      const b = makeBoard(before);
      replaceAllWith(b, "OLD", "NEW");
      expect(b.getText()).toBe(after);
      b.destroy();
    }
  });

  it("網址緊接著的粗體記號不在網址的範圍裡（和閱讀模式一樣，網址到 a 為止）", () => {
    const text = "//example.com/a**粗體** 和 **a@b.com**\n";
    expect(linkSyntaxRanges(text).map(([x, y]) => text.slice(x, y))).toEqual(["//example.com/a", "a@b.com"]);
  });

  it("緊接在跳脫字元、實體後面的 //example.com/OLD：閱讀模式是一般文字，照常取代", () => {
    for (const lead of ["\\*", "&amp;"]) {
      const b = makeBoard(`${lead}//example.com/OLD\n`);
      replaceAllWith(b, "OLD", "NEW");
      expect(b.getText()).toBe(`${lead}//example.com/NEW\n`);
      b.destroy();
    }
  });

  it("粗體後面緊接的信箱（中文之間不空格）：閱讀模式轉成連結，信箱不改", () => {
    const text = "見 https://a.example 聯絡**王老師**wang@example.com\n";
    const b = makeBoard(text);
    replaceAllWith(b, "wang", "li");
    expect(b.getText()).toBe(text);
    replaceAllWith(b, "王老師", "李老師");
    expect(b.getText()).toBe("見 https://a.example 聯絡**李老師**wang@example.com\n");
    b.destroy();
  });
});

describe("[P3] 閱讀模式的公式都找得到（2026-11-23 複查）", () => {
  it("引文、清單裡的 $$ 區塊和段落中的 $$…$$：裡面的 f[x](formula-OLD) 照常找、照常取代", () => {
    const cases = [
      ["> $$", "> f[x](formula-OLD)", "> $$"],
      ["- $$", "  f[x](formula-OLD)", "  $$"],
      ["段落 $$f[x](formula-OLD)$$ 繼續"],
    ];
    for (const lines of cases) {
      const text = lines.join("\n") + "\n";
      const b = makeBoard(text);
      replaceAllWith(b, "OLD", "NEW");
      expect(b.getText()).toBe(text.replace("OLD", "NEW"));
      b.destroy();
    }
  });

  it("沒有結尾的 $$ 不算公式：下方的圖片路徑照樣保護，句中公式照常取代", () => {
    const text = ["$$", "見 ![圖](figures/OLD.svg)", "$f[x](math-OLD)$", ""].join("\n");
    const b = makeBoard(text);
    replaceAllWith(b, "OLD", "NEW");
    expect(b.getText()).toBe(["$$", "見 ![圖](figures/OLD.svg)", "$f[x](math-NEW)$", ""].join("\n"));
    b.destroy();
  });
});

describe("[P2] 一般文字模式的反斜線（2026-11-23 複查）", () => {
  it("搜尋 \\theta 就是找 \\theta，不是找 Tab + heta", () => {
    const b = makeBoard("角度 $\\theta$ 很重要\n");
    b.openSearch(true);
    fill(b, "search", "\\theta");
    panelButton(b, "next").click();
    const sel = b.view.state.selection.main;
    expect(b.view.state.sliceDoc(sel.from, sel.to)).toBe("\\theta");
    b.destroy();
  });

  it("把 x 取代成 \\theta：寫進白板的就是 \\theta，不是 Tab + heta", () => {
    const b = makeBoard("$x$ 是角度\n");
    replaceAllWith(b, "x", "\\theta");
    expect(b.getText()).toBe("$\\theta$ 是角度\n");
    b.destroy();
  });

  it("正規表示式模式照舊處理跳脫字元：\\n 是換行", () => {
    const b = makeBoard("第一行\n第二行\n");
    b.openSearch(true);
    panel(b)!.querySelector<HTMLInputElement>("input[name=re]")!.click();
    fill(b, "search", "\\n");
    fill(b, "replace", " ");
    panelButton(b, "replaceAll").click();
    expect(b.getText()).toBe("第一行 第二行 ");
    b.destroy();
  });
});

describe("[P2] Ctrl+D、Ctrl+Shift+L 停用（繞過路徑保護；2026-11-23 複查）", () => {
  it("Ctrl+D 不選下一個出現的位置（它不走 test，會改到路徑裡的）", () => {
    const b = makeBoard("OLD 和 [OLD](figures/OLD.svg)\n");
    b.view.dispatch({ selection: { anchor: 0, head: 3 } }); // 選取 OLD
    b.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(b.view.state.selection.ranges).toHaveLength(1);
    b.destroy();
  });

  it("Ctrl+Shift+L 也不選所有出現的位置（同樣繞過路徑保護）", () => {
    const b = makeBoard("OLD 和 [OLD](figures/OLD.svg)\n");
    b.view.dispatch({ selection: { anchor: 0, head: 3 } }); // 選取 OLD
    b.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "l", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    expect(b.view.state.selection.ranges).toHaveLength(1);
    b.destroy();
  });
});

describe("[P3] 鎖定時面板跟著更新（2026-11-23 複查）", () => {
  it("面板開著時鎖住：取代欄消失；解鎖後取代欄回來，尋找的內容還在", () => {
    const b = makeBoard("細胞膜\n");
    b.openSearch(true);
    fill(b, "search", "細胞膜");
    expect(field(b, "replace")).not.toBeNull();
    b.setLocked(true);
    expect(field(b, "replace")).toBeNull();
    expect(field(b, "search")!.value).toBe("細胞膜");
    b.setLocked(false);
    expect(field(b, "replace")).not.toBeNull();
    expect(field(b, "search")!.value).toBe("細胞膜");
    b.destroy();
  });

  it("鎖定不搶焦點：焦點原本在對話輸入框，鎖定和解鎖都不拉回尋找面板", () => {
    const b = makeBoard("細胞膜\n");
    b.openSearch(true);
    fill(b, "search", "膜");
    // 模擬焦點在對話輸入框
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    b.setLocked(true);
    expect(document.activeElement).toBe(input);
    b.setLocked(false);
    expect(document.activeElement).toBe(input);
    input.remove();
    b.destroy();
  });

  it("搜尋條件（含取代草稿）在鎖定、解鎖後保留", () => {
    const b = makeBoard("細胞膜\n");
    b.openSearch(true);
    fill(b, "search", "膜");
    fill(b, "replace", "質膜");
    b.setLocked(true);
    b.setLocked(false);
    expect(field(b, "search")!.value).toBe("膜");
    expect(field(b, "replace")!.value).toBe("質膜");
    b.destroy();
  });
});

describe("[P3]「全選」選到所有符合的（2026-11-23 複查）", () => {
  it("白板有三處 A：按「全選」後有三個選取範圍", () => {
    const b = makeBoard("A B A C A\n");
    b.openSearch(true);
    fill(b, "search", "A");
    panelButton(b, "select").click();
    expect(b.view.state.selection.ranges).toHaveLength(3);
    b.destroy();
  });
});

describe("[P3] 相鄰命中的取代次數（2026-11-23 複查）", () => {
  it("aaaa 全部取代成 bbbb：版本紀錄顯示 4 處，不是 1 處", () => {
    const b = makeBoard("aaaa\n");
    replaceAllWith(b, "a", "b");
    expect(b.getText()).toBe("bbbb\n");
    expect(b.checkpoints.at(-1)!.note).toBe("取代 4 處");
    b.destroy();
  });
});

describe("linkSyntaxRanges（閱讀模式的解析器認得的圖片、連結語法）", () => {
  const partsOf = (text: string) => linkSyntaxRanges(text).map(([a, b]) => text.slice(a, b));

  it("表格的儲存格各自解析：位置對回原文那一列", () => {
    const text = "| 左 | 圖 | 右 |\n| --- | --- | --- |\n| $5 | ![插圖](figures/a.svg) | $10 |\n";
    expect(partsOf(text)).toEqual(["![", "](figures/a.svg)"]);
  });

  it("跨行的語法：位置對回原文（中間的引文符號一起算進去）", () => {
    const quoted = "> 見 [參考\n> 附註](https://x.y/OLD)\n";
    expect(partsOf(quoted)).toEqual(["[", "](https://x.y/OLD)"]);
    const tail = "![alt](\n  media/v.mp4\n)\n";
    expect(partsOf(tail)).toEqual(["![", "](\n  media/v.mp4\n)"]);
  });

  it("自動轉成連結的網址、電子郵件整段；程式碼、公式、連結裡的不算", () => {
    const text = "看 https://x.y/a?b=1 或 me@example.com，`https://x.y/code` $https://x.y/math$ [連結](https://x.y/z)\n";
    expect(partsOf(text)).toEqual(["[", "](https://x.y/z)", "https://x.y/a?b=1", "me@example.com"]);
  });

  it("省略鍵的參照式整段；引文裡跨行的定義整段", () => {
    const text = "![參考 文字] 和 [參考 文字][]\n\n> [參考\n> 文字]: figures/OLD.svg\n";
    expect(partsOf(text)).toEqual(["> [參考\n> 文字]: figures/OLD.svg", "![參考 文字]", "[參考 文字][]"]);
  });

  it("圖片、連結的 ![ 或 [ 和 ](…) 整段", () => {
    const line = "看 ![圖說](a/b.svg) 和 [連結](https://x.y/z) 結束";
    const parts = linkSyntaxRanges(line).map(([a, b]) => line.slice(a, b));
    expect(parts).toEqual(["![", "](a/b.svg)", "[", "](https://x.y/z)"]);
  });

  it("URL 有成對括號 Part_(a)", () => {
    const line = "[連結](https://x.y/Part_(a)/end)";
    const parts = linkSyntaxRanges(line).map(([a, b]) => line.slice(a, b));
    expect(parts).toEqual(["[", "](https://x.y/Part_(a)/end)"]);
  });

  it("巢狀方括號：[參考 [附註]](url)", () => {
    const line = "[參考 [附註]](https://example.com/OLD)";
    const parts = linkSyntaxRanges(line).map(([a, b]) => line.slice(a, b));
    expect(parts).toEqual(["[", "](https://example.com/OLD)"]);
  });

  it("圖片連結 [![alt](img)](url)：外層和內層的路徑都跳過", () => {
    const line = "[![alt](img.svg)](https://example.com/OLD)";
    const parts = linkSyntaxRanges(line).map(([a, b]) => line.slice(a, b));
    expect(parts).toEqual(["[", "](https://example.com/OLD)", "![", "](img.svg)"]);
  });

  it("行內程式碼裡的方括號不算連結", () => {
    expect(linkSyntaxRanges("見 `[a](b)` 說明")).toEqual([]);
  });

  it("外層不是連結、內層是連結：[註：[連結](url)] 認得內層", () => {
    const line = "[註：[連結](https://example.com/OLD)]";
    const parts = linkSyntaxRanges(line).map(([a, b]) => line.slice(a, b));
    expect(parts).toEqual(["[", "](https://example.com/OLD)"]);
  });
});

describe("效能：5,000 行白板的全部取代不逾時", () => {
  it("5,000 行、每行一個命中，全部取代在 2 秒以內（jsdom）", () => {
    const lines: string[] = [];
    for (let i = 0; i < 5000; i++) lines.push(`第 ${i} 行的 OLD 內容 [連結](url/OLD-${i})`);
    const b = makeBoard(lines.join("\n") + "\n");
    const start = performance.now();
    replaceAllWith(b, "OLD", "NEW");
    const ms = performance.now() - start;
    // 路徑裡的 OLD 不被改（5000 處都在連結文字裡）
    expect(b.getText()).toContain("第 0 行的 NEW 內容 [連結](url/OLD-0)");
    expect(b.getText()).toContain("第 4999 行的 NEW 內容 [連結](url/OLD-4999)");
    // jsdom 比真的瀏覽器慢；真實環境 5000 行通常在 100ms 以內
    expect(ms).toBeLessThan(2000);
    b.destroy();
  });
});

describe("影片圖說支援方括號", () => {
  it("圖說裡有方括號時，白板的影片行解析照樣認得（一層和兩層）", () => {
    expect(VIDEO_LINE_RE.test("![第1段](media/v.mp4)")).toBe(true);
    expect(VIDEO_LINE_RE.test("![[第一段]](media/v.mp4)")).toBe(true);
    expect(VIDEO_LINE_RE.test('![[第一段]](media/v.mp4 "t=30,45")')).toBe(true);
    // 兩層方括號
    expect(VIDEO_LINE_RE.test("![[[第一段]]](media/v.mp4)")).toBe(true);
    expect(VIDEO_LINE_RE.test("![[第一段[補]]](media/v.mp4)")).toBe(true);
  });
});
