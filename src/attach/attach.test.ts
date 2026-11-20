import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { executeTool, toolsForMode, type WhiteboardHost } from "../agent/tools";
import { appendixNames } from "../export/run";
import { chatMarkdown } from "../export/markdown";
import { encodeWav } from "../lib/speech";
import { clampWidth } from "../app/PaneDivider";
import { MemoryStore } from "../storage/memory";
import { attachmentAccess, attachmentFiles, outline, parseRange, turnAttachments, withAttachmentNames } from "./agent";
import { decodeText, extractDocx, extractPdf, extractSheet, fixCjkLookalikes, htmlToMarkdown, markdownTable, splitSections } from "./extract";
import { checkFile, readDocText, saveAttachment } from "./store";
import { attachmentLabel, classifyFile, type Attachment } from "./types";

const enc = (s: string) => new TextEncoder().encode(s);

/** 最小的 docx：兩段文字、一個表格 */
async function makeDocx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  const p = (t: string, bold = false) => `<w:p><w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t>${t}</w:t></w:r></w:p>`;
  const cell = (t: string) => `<w:tc>${p(t)}</w:tc>`;
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p("再生不良性貧血", true)}${p("三系血球都減少。")}<w:tbl><w:tr>${cell("指標")}${cell("門檻")}</w:tr><w:tr>${cell("血小板")}${cell("&lt; 20000")}</w:tr></w:tbl></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

/** 最小的 PDF：兩頁，第 1 頁有文字、第 2 頁空白 */
function makePdf(): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >>",
    null, // 4：內容串流
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << >> >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = "BT /F1 18 Tf 20 120 Td (Hello PDF page one) Tj ET";
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    const body = o ?? `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc(out);
}

describe("文件轉成文字", () => {
  it("Word：段落、粗體、表格", async () => {
    const { text, images } = await extractDocx(await makeDocx());
    expect(text).toContain("**再生不良性貧血**");
    expect(text).toContain("三系血球都減少。");
    expect(text).toContain("| 指標 | 門檻 |");
    expect(text).toContain("| 血小板 | < 20000 |");
    expect(images).toEqual([]);
  });

  it("HTML → Markdown：標題、清單、圖片標記", () => {
    const md = htmlToMarkdown('<h1>第一章</h1><p>說明 <em>重點</em></p><ul><li>甲</li><li>乙</li></ul><ol><li>一</li><li>二</li></ol><p><img src="#img-1" alt="圖 1" /></p>');
    expect(md).toContain("# 第一章");
    expect(md).toContain("說明 *重點*");
    expect(md).toContain("- 甲\n- 乙");
    expect(md).toContain("1. 一\n2. 二");
    expect(md).toContain("![圖 1](#img-1)");
  });

  it("試算表：每個工作表一張表格，去掉右邊的空欄", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["姓名", "分數", ""], ["小明", 8, ""], ["小華", 7, ""]]), "成績");
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["a|b"]]), "其他");
    const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const parts = await extractSheet(bytes);
    expect(parts.map((p) => p.title)).toEqual(["成績", "其他"]);
    expect(parts[0].text).toBe("| 姓名 | 分數 |\n| --- | --- |\n| 小明 | 8 |\n| 小華 | 7 |");
    expect(parts[1].text).toContain("a\\|b");
    expect(markdownTable([])).toBe("");
  });

  it("文字檔：UTF-8 與 Big5；長文依標題分段", () => {
    expect(decodeText(enc("﻿中文"))).toBe("中文");
    // 「中文」的 Big5 編碼
    expect(decodeText(new Uint8Array([0xa4, 0xa4, 0xa4, 0xe5]))).toBe("中文");
    const long = `# 甲\n${"一".repeat(2000)}\n\n# 乙\n${"二".repeat(2000)}`;
    const parts = splitSections(long);
    expect(parts.map((p) => p.title)).toEqual(["甲", "乙"]);
    expect(splitSections("短短的")).toEqual([{ title: "全文", text: "短短的" }]);
  });

  it("PDF 的康熙部首（長得一樣的字）轉成一般的字，全形標點不動", () => {
    expect(fixCjkLookalikes("再⽣不良性貧⾎（紅⾎球、⽩⾎球）")).toBe("再生不良性貧血（紅血球、白血球）");
  });

  it("PDF：逐頁的文字，沒有文字的頁標示出來", async () => {
    const { parts, blankPages } = await extractPdf(makePdf());
    expect(parts).toHaveLength(2);
    expect(parts[0].text).toContain("Hello PDF page one");
    expect(blankPages).toEqual([2]);
  });
});

describe("附件的存取", () => {
  it("判斷格式與大小", () => {
    expect(classifyFile("a.PDF")).toBe("pdf");
    expect(classifyFile("x", "image/webp")).toBe("image");
    expect(classifyFile("a.doc")).toBeNull();
    expect(checkFile("a.doc", "", 10)).toContain("另存成 .docx");
    expect(checkFile("a.pptx", "", 10)).toContain("PowerPoint");
    expect(checkFile("a.pdf", "application/pdf", 40 * 1024 * 1024)).toContain("30 MB");
    expect(checkFile("a.md", "", 10)).toBeNull();
  });

  it("存文件：原檔＋轉好的文字；讀取、目錄、範圍", async () => {
    const store = new MemoryStore();
    const long = Array.from({ length: 4 }, (_, i) => `# 第 ${i + 1} 節\n${"內容".repeat(1000)}`).join("\n\n");
    const a = await saveAttachment(store, "s", { name: "筆記.md", type: "text/markdown", bytes: enc(long) });
    expect(a).toMatchObject({ kind: "text", parts: 4, name: "筆記.md" });
    expect(await store.exists(`s/${a.path}`)).toBe(true);
    expect((await readDocText(store, "s", a))?.parts[1].title).toBe("第 2 節");
    expect(attachmentLabel(a)).toContain("4 段");
    // 虛擬檔案系統的檔案：全文每一段以「### 標題」開頭；目錄的 start_line 指到那一段
    const [file] = attachmentFiles(store, "s", [a], "/this/attachments");
    expect(file.path).toBe("/this/attachments/筆記.md");
    const text = await file.text!();
    const turn = await turnAttachments(store, "s", [a], [a], 8000);
    expect(turn.text).toContain("太長只附目錄");
    const start = Number(/2\. 第 2 節（\d+ 字，start_line=(\d+)）/.exec(turn.text)![1]);
    expect(text.split("\n")[start - 1]).toBe("### 第 2 節");
    expect(turn.text).toContain('用 read path="/this/attachments/筆記.md" 加上 start_line 讀');
    expect(parseRange("1-3, 5", 6)).toEqual([1, 2, 3, 5]);
    expect(parseRange("", 2)).toEqual([1, 2]);
    expect(parseRange("9", 2)).toEqual([]);
  });

  it("短文件整份附上；圖片附在訊息裡；之前的附件列成清單", async () => {
    const store = new MemoryStore();
    const doc = await saveAttachment(store, "s", { name: "考試範圍.txt", type: "text/plain", bytes: enc("第 1～3 章") });
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const img = await saveAttachment(store, "s", { name: "草稿.png", type: "image/png", bytes: png }, { sketch: true });
    expect(img).toMatchObject({ kind: "image", sketch: true });
    const turn = await turnAttachments(store, "s", [doc, img], [img], 8000);
    expect(turn.images).toHaveLength(1);
    expect(turn.images[0].label).toContain("手寫草稿");
    expect(turn.images[0].dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(turn.text).toContain("之前的附件");
    expect(turn.text).toContain("考試範圍.txt");
    const first = await turnAttachments(store, "s", [doc], [doc], 8000);
    expect(first.text).toContain("第 1～3 章");
    expect(withAttachmentNames({ text: "幫我看", attachments: [img] })).toBe("幫我看\n（附上：草稿.png）");
    const acc = attachmentAccess(store, "s", [doc, img]);
    expect((await acc.view("草稿.png")).image?.dataUrl).toContain("base64");
    expect((await acc.view("考試範圍.txt", 1)).ok).toBe(false);
    expect((await acc.view("不存在.pdf")).text).toContain("沒有叫");
  });

  it("PDF 的目錄標示沒有文字的頁", async () => {
    const store = new MemoryStore();
    const a = await saveAttachment(store, "s", { name: "講義.pdf", type: "application/pdf", bytes: makePdf() });
    expect(a).toMatchObject({ kind: "pdf", parts: 2, blankPages: [2] });
    const doc = await readDocText(store, "s", a);
    expect(outline(a, doc!)).toMatch(/2\. 第 2 頁（start_line=\d+）：沒有文字，可能是掃描頁/);
  });

  it("讀不出內容時不留下檔案", async () => {
    const store = new MemoryStore();
    await expect(saveAttachment(store, "s", { name: "壞掉.docx", type: "", bytes: enc("not a zip") })).rejects.toThrow(/讀不出/);
    expect(await store.list("s/attachments")).toEqual([]);
  });
});

describe("agent 的附件工具", () => {
  it("唯讀模式只能讀、看，不能放上白板", async () => {
    const write = toolsForMode("chat", { attachments: true, vfs: true }).map((t) => t.function.name);
    expect(write).toEqual(expect.arrayContaining(["read", "view", "insert_chat_image"]));
    expect(write[write.length - 1]).toBe("reply");
    const hint = toolsForMode("hint", { attachments: true, vfs: true }).map((t) => t.function.name);
    expect(hint).toContain("view");
    expect(hint).not.toContain("insert_chat_image");
    const r = await executeTool("insert_chat_image", { name: "a.png", insert_before_line: 1 }, {} as WhiteboardHost, { mode: "hint", boardEdits: 0, attachments: true });
    expect(r.ok).toBe(false);
    expect(r.content).toContain("不能修改白板");
  });

  it("把對話裡的圖片放上白板", async () => {
    const store = new MemoryStore();
    const img = await saveAttachment(store, "s", { name: "草稿.png", type: "image/png", bytes: new Uint8Array([1, 2, 3]) }, { sketch: true });
    let md = "第一行";
    const figs: Record<string, string> = {};
    const host = {
      getMarkdown: () => md,
      applyAgentEdit: (m: string) => void (md = m),
      saveFigure: (p: string, svg: string) => void (figs[p] = svg),
      getFigure: (p: string) => figs[p],
      attachments: attachmentAccess(store, "s", [img]),
    } as unknown as WhiteboardHost;
    const r = await executeTool("insert_chat_image", { name: "草稿.png", insert_before_line: 2 }, host, { mode: "chat", boardEdits: 0, attachments: true });
    expect(r.ok).toBe(true);
    expect(md).toMatch(/!\[手寫草稿\]\(figures\/img-[^)]+\.svg\)/);
    expect(Object.values(figs)[0]).toContain('"origin":"import"');
  });
});

describe("匯出 appendix、語音、版面", () => {
  it("appendix 的檔名：副檔名用實際存的格式，同名加編號", () => {
    const a = (id: string, name: string, path: string): Attachment => ({ id, name, path, kind: "image", mime: "image/jpeg", size: 1 });
    const names = appendixNames([{ attachments: [a("1", "照片.png", "attachments/1.jpg"), a("2", "照片.png", "attachments/2.jpg")] }, { attachments: [a("3", "講義.pdf", "attachments/3.pdf")] }]);
    expect(names.map((x) => x.file)).toEqual(["照片.jpg", "照片（2）.jpg", "講義.pdf"]);
    const md = chatMarkdown("第 1 刷", [{ id: "m", role: "user", text: "看這張", time: "2026-11-18T10:00:00Z", attachments: [a("1", "照片.png", "attachments/1.jpg"), { ...a("3", "講義.pdf", "attachments/3.pdf"), kind: "pdf" }] }], new Map([["1", "appendix/照片.jpg"], ["3", "appendix/講義.pdf"]]));
    expect(md).toContain(`![照片.png](${encodeURI("appendix/照片.jpg")})`);
    expect(md).toContain(`📎 [講義.pdf](${encodeURI("appendix/講義.pdf")})`);
  });

  it("WAV 編碼：16 kHz 單聲道 16-bit", () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 0.5]), 16000);
    const v = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF");
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getInt16(46, true)).toBe(0x7fff);
    expect(v.getInt16(48, true)).toBe(-0x8000);
    expect(wav.length).toBe(44 + 8);
  });

  it("分界線的寬度限制：不超過上下限，也要留給白板至少 360px", () => {
    expect(clampWidth("side", 100, 1600)).toBe(180);
    expect(clampWidth("side", 900, 1600)).toBe(480);
    expect(clampWidth("chat", 500, 1600)).toBe(500);
    expect(clampWidth("chat", 700, 900)).toBe(540);
  });
});
