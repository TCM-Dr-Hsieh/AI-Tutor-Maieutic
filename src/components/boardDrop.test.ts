// @vitest-environment jsdom
/**
 * 拖檔案到白板（2026-11-28 手動測試 7.4、8.7 之後）：PDF、影片、圖片各開自己的視窗；
 * 其他類型（.csv、.docx…）白板不收：取消預設動作，不讓 CodeMirror 把整份檔案當成文字插進白板，提示拖到對話框。
 */
import { describe, expect, it, vi } from "vitest";
import { boardDropRejectText, onBoardDragOver, onBoardDrop, type BoardFile, type DroppedFile } from "./boardDrop";

const file = (name: string, type = "") => new File(["x"], name, { type });

function dropEvent(files: File[]) {
  const e = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { files, types: files.length ? ["Files"] : ["text/plain"] } });
  return e as DragEvent;
}

function actions() {
  return { open: vi.fn<(f: BoardFile) => void>(), reject: vi.fn<(files: DroppedFile[]) => void>() };
}

const ALL = { pdf: true, video: true, locked: false };
const named = (...names: string[]): DroppedFile[] => names.map((name) => ({ name, type: "" }));

describe("拖檔案到白板", () => {
  it("其他類型的檔案（.csv）：取消預設動作、不傳給白板文字（CodeMirror 不會把整份檔案插進來），提示拖到對話框", () => {
    const host = document.createElement("div");
    const text = document.createElement("div");
    host.appendChild(text);
    document.body.appendChild(host);
    const act = actions();
    host.addEventListener("drop", (e) => onBoardDrop(e as DragEvent, ALL, act), true);
    const editor = vi.fn();
    text.addEventListener("drop", editor);
    const e = dropEvent([file("資料.csv", "text/csv")]);
    text.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(editor).not.toHaveBeenCalled();
    expect(act.reject.mock.calls[0][0]).toEqual([{ name: "資料.csv", type: "text/csv" }]);
    expect(act.open).not.toHaveBeenCalled();
    host.remove();
  });

  it("PDF、影片、圖片各開自己的視窗（同時拖好幾個：PDF 優先，再來影片、圖片）", () => {
    const cases: [File[], string, string][] = [
      [[file("講義.pdf", "application/pdf")], "pdf", "講義.pdf"],
      [[file("上課.mp4", "video/mp4")], "video", "上課.mp4"],
      // 檔名有 #：不能當成網址片段切掉（切掉之後連 .mp4 一起不見）
      [[file("課程 #1.mp4", "video/mp4")], "video", "課程 #1.mp4"],
      [[file("圖.png", "image/png")], "image", "圖.png"],
      [[file("手機.HEIC")], "image", "手機.HEIC"],
      [[file("圖.png", "image/png"), file("上課.mp4", "video/mp4"), file("講義.pdf", "application/pdf")], "pdf", "講義.pdf"],
      [[file("資料.csv", "text/csv"), file("圖.png", "image/png")], "image", "圖.png"],
    ];
    for (const [files, kind, name] of cases) {
      const act = actions();
      const e = dropEvent(files);
      onBoardDrop(e, ALL, act);
      expect(e.defaultPrevented).toBe(true);
      expect(act.open).toHaveBeenCalledTimes(1);
      expect(act.open.mock.calls[0][0].kind, name).toBe(kind);
      expect(act.open.mock.calls[0][0].file.name).toBe(name);
      expect(act.reject).not.toHaveBeenCalled();
    }
  });

  it("沒有 PDF、影片功能時，PDF、影片也算白板不收的檔案", () => {
    const act = actions();
    const e = dropEvent([file("講義.pdf", "application/pdf"), file("上課.mp4", "video/mp4")]);
    onBoardDrop(e, { pdf: false, video: false, locked: false }, act);
    expect(e.defaultPrevented).toBe(true);
    expect(act.open).not.toHaveBeenCalled();
    expect(act.reject.mock.calls[0][0].map((f) => f.name)).toEqual(["講義.pdf", "上課.mp4"]);
  });

  it("AI 正在用白板：取消預設動作，但不開視窗、不提示", () => {
    for (const f of [file("圖.png", "image/png"), file("資料.csv", "text/csv")]) {
      const act = actions();
      const e = dropEvent([f]);
      onBoardDrop(e, { ...ALL, locked: true }, act);
      expect(e.defaultPrevented).toBe(true);
      expect(act.open).not.toHaveBeenCalled();
      expect(act.reject).not.toHaveBeenCalled();
    }
  });

  it("拖的不是檔案（白板裡拖文字）：不管，交給白板文字", () => {
    const act = actions();
    const e = dropEvent([]);
    onBoardDrop(e, ALL, act);
    expect(e.defaultPrevented).toBe(false);
    expect(act.open).not.toHaveBeenCalled();
    expect(act.reject).not.toHaveBeenCalled();
  });

  it("提示文字：照有的功能列出白板能放的類型；對話框收的檔案指向對話框，檔名太多只列前 3 個", () => {
    expect(boardDropRejectText(named("資料.csv"), { pdf: true, video: true })).toBe("白板只能放圖片、影片、PDF。「資料.csv」可以拖到對話框，附給 AI 看。");
    expect(boardDropRejectText(named("講義.pdf"), { pdf: false, video: false })).toBe("白板只能放圖片。「講義.pdf」可以拖到對話框，附給 AI 看。");
    expect(boardDropRejectText(named("a.txt", "b.md", "c.docx", "d.xlsx"), { pdf: true, video: false })).toBe(
      "白板只能放圖片、PDF。「a.txt」「b.md」「c.docx」等 4 個檔案可以拖到對話框，附給 AI 看。",
    );
  });

  it("對話框也不收的檔案（PowerPoint、舊版 Word、App 播不出來的影片、壓縮檔）：不指向對話框，提示轉檔後再拖進來", () => {
    expect(boardDropRejectText(named("簡報.pptx"), { pdf: true, video: true })).toBe(
      "白板只能放圖片、影片、PDF。「簡報.pptx」是 PowerPoint 檔，目前不支援，請另存成 PDF 再拖進來。",
    );
    expect(boardDropRejectText(named("資料.csv", "舊.doc"), { pdf: true, video: true })).toBe(
      // .docx 白板不收：分開說哪一種拖到哪裡
      "白板只能放圖片、影片、PDF。「資料.csv」可以拖到對話框，附給 AI 看。「舊.doc」是舊版 Word 檔，請另存成 PDF 後拖到白板，或另存成 .docx 後拖到對話框。",
    );
    // 檔名剛好有「再附上」：不能被改掉
    expect(boardDropRejectText(named("再附上.pptx", "請再附上.zip"), { pdf: true, video: true })).toBe(
      "白板只能放圖片、影片、PDF。「再附上.pptx」是 PowerPoint 檔，目前不支援，請另存成 PDF 再拖進來。「請再附上.zip」的格式白板和對話框都不收。",
    );
    expect(boardDropRejectText(named("上課.mov"), { pdf: true, video: true })).toBe(
      "白板只能放圖片、影片、PDF。「上課.mov」的影片格式 App 播不出來，請轉成 MP4（H.264）再拖進來。",
    );
    // 附件的一般說明會列「可以附上圖片、PDF、Word…」，接在「白板只能放…」後面讀起來像白板也收 Word：白板自己說
    expect(boardDropRejectText(named("a.zip"), { pdf: true, video: true })).toBe("白板只能放圖片、影片、PDF。「a.zip」的格式白板和對話框都不收。");
    const text = boardDropRejectText(named("a.zip", "b.pptx", "c.ppt", "d.rar", "e.7z"), { pdf: true, video: true });
    expect(text).not.toContain("拖到對話框");
    expect(text).not.toContain("可以附上");
    expect(text).toContain("「a.zip」的格式白板和對話框都不收");
    expect(text).toContain("「c.ppt」是 PowerPoint 檔");
    expect(text).not.toContain("「d.rar」");
    expect(text).toMatch(/還有 2 個檔案的格式也不支援。$/);
  });
});

describe("檔案拖過白板（dragover）", () => {
  function overEvent(types: string[]) {
    const e = new Event("dragover", { bubbles: true, cancelable: true });
    const dataTransfer = { types, dropEffect: "copy" };
    Object.defineProperty(e, "dataTransfer", { value: dataTransfer });
    return { e: e as DragEvent, dataTransfer };
  }

  it("平常：接手（取消預設動作），不改放下方式", () => {
    const { e, dataTransfer } = overEvent(["Files"]);
    onBoardDragOver(e, false);
    expect(e.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe("copy");
  });

  it("AI 正在用白板：游標顯示不能放（放了也不會處理）", () => {
    const { e, dataTransfer } = overEvent(["Files"]);
    onBoardDragOver(e, true);
    expect(e.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe("none");
  });

  it("拖的不是檔案：不管", () => {
    const { e, dataTransfer } = overEvent(["text/plain"]);
    onBoardDragOver(e, true);
    expect(e.defaultPrevented).toBe(false);
    expect(dataTransfer.dropEffect).toBe("copy");
  });
});
