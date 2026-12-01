import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { classifyLink, isBlockedFile, linkAtCol, OPENABLE_EXTS } from "./linkTarget";

describe("白板的連結開到哪裡（SPEC §9.4）", () => {
  it("這個對話裡的 .html：App 內的大視窗；interactive/ 的存進度、別處的不存；帶起始值", () => {
    expect(classifyLink("interactive/a.html#k=8")).toEqual({ kind: "html", path: "interactive/a.html", params: { k: "8" }, paramsKey: "k=8", interactive: true });
    expect(classifyLink("outputs/run-1-abc/圖表.html")).toEqual({ kind: "html", path: "outputs/run-1-abc/圖表.html", params: {}, paramsKey: "", interactive: false });
    expect(classifyLink("attachments/%E7%B6%B2%E9%A0%81.htm")).toMatchObject({ kind: "html", path: "attachments/網頁.htm", interactive: false });
  });

  it("PDF、圖、影片在 App 內；其他檔案開複本；執行檔類不開", () => {
    expect(classifyLink("documents/講義.pdf#page=3")).toEqual({ kind: "pdf", path: "documents/講義.pdf", page: 3 });
    expect(classifyLink("figures/a.svg")).toEqual({ kind: "image", path: "figures/a.svg" });
    expect(classifyLink("attachments/x.JPG")).toEqual({ kind: "image", path: "attachments/x.JPG" });
    expect(classifyLink("media/a.mp4#t=3")).toEqual({ kind: "video", path: "media/a.mp4" });
    expect(classifyLink("outputs/run-1/摘要.xlsx")).toEqual({ kind: "file", path: "outputs/run-1/摘要.xlsx" });
    expect(classifyLink("attachments/setup.exe")).toEqual({ kind: "blocked", path: "attachments/setup.exe" });
    expect(classifyLink("attachments/x.pdf.bat")).toEqual({ kind: "blocked", path: "attachments/x.pdf.bat" });
    expect(classifyLink("attachments/README")).toEqual({ kind: "blocked", path: "attachments/README" });
  });

  it("跑出這一刷的相對路徑、其他寫法：不動作", () => {
    for (const h of ["../other/a.html", "/etc/passwd", "a//b.html", "./../x.pdf"]) expect(classifyLink(h).kind).toBe("none");
    for (const h of ["javascript:alert(1)", "data:text/html,<b>x</b>", "mailto:a@b.c", "vbscript:x", "ms-settings:display"]) expect(classifyLink(h)).toEqual({ kind: "none", reason: "這個連結不能開" });
    expect(classifyLink("#標題")).toEqual({ kind: "none", reason: "頁內的連結" });
    expect(classifyLink("  ")).toEqual({ kind: "none", reason: "空的連結" });
  });

  it("網址交給系統瀏覽器", () => {
    expect(classifyLink("https://phet.colorado.edu/x.html")).toEqual({ kind: "web", url: "https://phet.colorado.edu/x.html" });
    expect(classifyLink("HTTP://example.com")).toEqual({ kind: "web", url: "HTTP://example.com" });
  });

  it("其他資料夾的本機檔案：先確認；執行檔類標出來；資料夾", () => {
    expect(classifyLink("file:///D:/資料/講義%201.pdf")).toEqual({ kind: "local", path: "D:/資料/講義 1.pdf", isDir: false, blocked: false });
    expect(classifyLink("file://server/share/x.docx")).toEqual({ kind: "local", path: "\\\\server\\share\\x.docx", isDir: false, blocked: false });
    expect(classifyLink("D:\\tools\\run.bat")).toEqual({ kind: "local", path: "D:\\tools\\run.bat", isDir: false, blocked: true });
    expect(classifyLink("C:/Users/me/Desktop/")).toEqual({ kind: "local", path: "C:/Users/me/Desktop/", isDir: true, blocked: false });
    // 沒有結尾斜線、沒有副檔名：當成資料夾，交給 Rust 判斷
    expect(classifyLink("D:\\課程\\第一章")).toEqual({ kind: "local", path: "D:\\課程\\第一章", isDir: true, blocked: false });
    expect(classifyLink("\\\\nas\\課程\\a.lnk")).toMatchObject({ kind: "local", blocked: true });
    expect(classifyLink("file:///C:/x/a.html")).toMatchObject({ kind: "local", path: "C:/x/a.html", blocked: false });
  });

  it("只開白名單上的文件類型（和 Rust 的 open_local_file 一樣）：預設動作是執行的 .py、.chm 等不開；結尾是點、空白，或有 : 的不開", () => {
    for (const ok of ["a.PDF", "a.exe.pdf", "成績.xlsx", "C:\\資料\\講義.docx", "D:/x/a.html", "a.mp3"]) expect(isBlockedFile(ok), ok).toBe(false);
    for (const bad of ["a.EXE", "a.ps1", "solve.py", "solve.pyw", "help.chm", "x.scf", "a.xlsm", "a.docm", "a.iso", "a.settingcontent-ms", "Makefile", ".bashrc", "x.py.", "x.py ", "C:\\a\\x.exe:s.txt", "\\\\?\\C:\\a\\x.pdf"]) {
      expect(isBlockedFile(bad), bad).toBe(true);
    }
  });

  it("白名單和 Rust 那一份一樣", () => {
    const rs = readFileSync(resolve(process.cwd(), "src-tauri/src/localfiles.rs"), "utf8");
    const block = /OPENABLE_EXTS: &\[&str\] = &\[([\s\S]*?)\];/.exec(rs)![1];
    expect([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(OPENABLE_EXTS);
  });

  it("這一刷裡不在白名單上的檔案：不開（不會走到「開複本」）", () => {
    expect(classifyLink("outputs/run-1-abcd/solve.py")).toEqual({ kind: "blocked", path: "outputs/run-1-abcd/solve.py" });
    expect(classifyLink("attachments/help.chm")).toEqual({ kind: "blocked", path: "attachments/help.chm" });
    // 結尾是斜線的當成資料夾（真的是不是資料夾、不是的話能不能開，由 Rust 的 open_local_file 決定）
    expect(classifyLink("file:///C:/Downloads/setup.exe/")).toMatchObject({ kind: "local", isDir: true });
  });

  it("編輯時 Ctrl＋點：Markdown 連結、<自動連結>、直接寫的網址（不含結尾的標點）", () => {
    const line = "看 [模擬](interactive/a.html#k=2) 或 <https://a.com/x> 和 https://b.com/y。";
    expect(linkAtCol(line, 4)).toBe("interactive/a.html#k=2");
    expect(linkAtCol(line, line.indexOf("a.com"))).toBe("https://a.com/x");
    expect(linkAtCol(line, line.indexOf("b.com"))).toBe("https://b.com/y");
    expect(linkAtCol(line, 0)).toBeNull();
    expect(linkAtCol("[空白](<attachments/a b.pdf>)", 2)).toBe("attachments/a b.pdf");
  });
});
