/**
 * 附件的目錄受預算限制（SPEC §12.6、§12.8；2026-11-25 複查 P2：讀取上限照模型收小之後，兩份 290 頁的掃描 PDF
 * 都改成附逐頁的目錄，第一個請求約 21,900 token，16k 的模型放不下）
 */
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../storage/memory";
import { textLines } from "../agent/paging";
import { writeText } from "../storage/fs";
import { attachmentFiles, docText, outline, OUTLINE_CHARS, OUTLINE_MIN_CHARS, turnAttachments } from "./agent";
import { pageRanges, type Attachment, type DocText } from "./types";
import { planResources, QUICK_OUTLINES_CHARS, resourceDocs, type ResourceDoc } from "../quick/material";
import { chapterDir } from "../quick/paths";

/** 存好一份 PDF 的轉好的文字（blank：沒有文字的頁；dir：這一刷或這一章的資料夾） */
async function pdf(store: MemoryStore, id: string, pages: number, text: (n: number) => string, blank: (n: number) => boolean = () => false, dir = "s"): Promise<{ a: Attachment; doc: DocText }> {
  const doc: DocText = {
    format: "pdf",
    parts: Array.from({ length: pages }, (_, i) => ({ title: `第 ${i + 1} 頁`, text: blank(i + 1) ? "" : text(i + 1) })),
    images: [],
    blankPages: Array.from({ length: pages }, (_, i) => i + 1).filter(blank),
  };
  await writeText(store, `${dir}/attachments/${id}.json`, JSON.stringify(doc));
  const a: Attachment = { id, name: `${id}.pdf`, kind: "pdf", mime: "application/pdf", size: 1, path: `attachments/${id}.pdf`, textPath: `attachments/${id}.json`, parts: pages, chars: 0, blankPages: doc.blankPages };
  return { a, doc };
}

describe("附件的目錄受預算限制", () => {
  it("兩份 290 頁的掃描 PDF、讀取上限 2,560（16k 的模型）：附上的文件合計不超過預算太多", async () => {
    const store = new MemoryStore();
    const one = await pdf(store, "scan1", 290, () => "", () => true);
    const two = await pdf(store, "scan2", 290, () => "", () => true);
    const turn = await turnAttachments(store, "s", [one.a, two.a], [one.a, two.a], 2560);
    expect(turn.text.length).toBeLessThan(2560 + OUTLINE_MIN_CHARS + 400);
    expect(turn.text).toContain("1–290. 沒有文字，可能是掃描頁");
  });

  it("連續沒有文字的頁併成一行；有文字的頁照列", () => {
    const store = new MemoryStore();
    void store;
    const doc: DocText = { format: "pdf", parts: [{ title: "第 1 頁", text: "封面" }, { title: "第 2 頁", text: "" }, { title: "第 3 頁", text: "" }, { title: "第 4 頁", text: "目錄" }, { title: "第 5 頁", text: "" }], images: [], blankPages: [2, 3, 5] };
    const a = { id: "x", name: "x.pdf", kind: "pdf", mime: "application/pdf", size: 1, path: "attachments/x.pdf" } as Attachment;
    const o = outline(a, doc, "/this/attachments/x.pdf");
    expect(o).toContain("1. 第 1 頁（2 字，start_line=1）：封面");
    expect(o).toMatch(/\n2–3\. 沒有文字，可能是掃描頁（第 2 頁 start_line=\d+）；用 view 看這幾頁的圖片/);
    expect(o).toContain("4. 第 4 頁");
    expect(o).toMatch(/\n5\. 第 5 頁（start_line=\d+）：沒有文字，可能是掃描頁；用 view 看這一頁的圖片/);
  });

  it("很長的目錄（500 頁有文字）：列到上限為止，註明還有幾頁、從哪裡接著讀", async () => {
    const store = new MemoryStore();
    const big = await pdf(store, "book", 500, (n) => `第 ${n} 頁的內容`.repeat(20));
    const o = outline(big.a, big.doc, "/this/attachments/book.pdf");
    expect(o.length).toBeLessThanOrEqual(OUTLINE_CHARS);
    expect(o).toContain('book.pdf 的目錄（共 500 頁；用 read path="/this/attachments/book.pdf" 加上 start_line 讀）：');
    expect(o).toMatch(/…還有 \d+ 頁的目錄沒有列出（從第 \d+ 頁開始，start_line=\d+）；用 read（同一個 path）加上 start_line 接著讀，或用 search 找/);
    // 這一輪附上時照預算
    const turn = await turnAttachments(store, "s", [big.a], [big.a], 2560);
    expect(turn.text.length).toBeLessThan(2560 + 400);
  });

  it("預算用完之後的文件：目錄至少留一點（看得到有這份文件、怎麼讀）", async () => {
    const store = new MemoryStore();
    const first = await pdf(store, "a1", 400, (n) => `第 ${n} 頁`.repeat(30));
    const second = await pdf(store, "a2", 400, (n) => `第 ${n} 頁`.repeat(30));
    const turn = await turnAttachments(store, "s", [first.a, second.a], [first.a, second.a], 2560);
    expect(turn.text).toContain("a2.pdf 的目錄（共 400 頁");
    expect(turn.text.slice(turn.text.indexOf("a2.pdf 的目錄"))).toContain("\n1. 第 1 頁（");
    expect(turn.text.length).toBeLessThan(2560 + OUTLINE_MIN_CHARS + 600);
  });

  it("大模型（預算 12,000）：100 頁講義的目錄全部看得到（對話附件的目錄照這一輪的預算，不限 4,000 字）", async () => {
    const store = new MemoryStore();
    const handout = await pdf(store, "handout", 100, (n) => `第 ${n} 頁的內容`.repeat(20));
    const turn = await turnAttachments(store, "s", [handout.a], [handout.a], 12000);
    expect(turn.text).toContain("\n100. 第 100 頁（");
    expect(turn.text).not.toContain("目錄沒有列出");
    expect(turn.text.length).toBeGreaterThan(OUTLINE_CHARS);
    expect(turn.text.length).toBeLessThan(12000 + 400);
  });

  it("快速學習：好幾本很長的教材，所有目錄合計有上限，每份至少留一點", async () => {
    const store = new MemoryStore();
    const docs: ResourceDoc[] = [];
    for (let k = 1; k <= 5; k++) {
      const big = await pdf(store, `book${k}`, 500, (n) => `第 ${n} 頁的內容`.repeat(20));
      const path = `/chapter/resources/book${k}.pdf`;
      docs.push(resource(big, path));
    }
    const plan = planResources("簡介", docs);
    const sizes = plan.prompt.outlines.map((o) => o.outline.length);
    expect(sizes).toHaveLength(5);
    expect(sizes.every((n) => n <= OUTLINE_CHARS && n >= 300)).toBe(true);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(QUICK_OUTLINES_CHARS + 2 * OUTLINE_MIN_CHARS);
    expect(plan.prompt.outlines[4].outline).toContain('用 read path="/chapter/resources/book5.pdf" 加上 start_line 讀');
    expect(plan.prompt.outlines[4].outline).toMatch(/…還有 \d+ 頁的目錄沒有列出（從第 \d+ 頁開始，start_line=\d+）；用 read（同一個 path）加上 start_line 接著讀/);
  });

  it("快速學習的共用資源：放不下的只附目錄，目錄也有上限", async () => {
    const store = new MemoryStore();
    const big = await pdf(store, "textbook", 500, (n) => `第 ${n} 頁的內容`.repeat(20));
    const docs: ResourceDoc[] = [resource(big, "/chapter/resources/textbook.pdf")];
    const plan = planResources("簡介", docs);
    expect(plan.prompt.outlines).toHaveLength(1);
    expect(plan.prompt.outlines[0].outline.length).toBeLessThanOrEqual(OUTLINE_CHARS);
  });
});

/** 快速學習的一份資源（放不下整份、只附目錄） */
function resource(big: { a: Attachment; doc: DocText }, path: string): ResourceDoc {
  return { a: big.a, path, label: big.a.name, text: "x".repeat(40000), outline: (max) => outline(big.a, big.doc, path, max) };
}

describe("第三次複查：歷史附件的頁碼、快速學習目錄的續讀行號", () => {
  it("頁碼寫成範圍；太長時只寫前面幾段與共幾頁", () => {
    expect(pageRanges([8, 1, 2, 3, 5, 7, 2])).toBe("1–3、5、7–8");
    expect(pageRanges([4])).toBe("4");
    expect(pageRanges(Array.from({ length: 1500 }, (_, i) => i + 1))).toBe("1–1500");
    const odd = pageRanges(Array.from({ length: 750 }, (_, i) => 2 * i + 1));
    expect(odd).toMatch(/^1、3、5、7、.*\d 頁等共 750$/);
    expect(odd.length).toBeLessThanOrEqual(80);
  });

  it("6 份各 1,500 頁的掃描 PDF：下一輪列成「之前的附件」時不逐頁列出", async () => {
    const store = new MemoryStore();
    const scans: Attachment[] = [];
    for (let k = 1; k <= 6; k++) scans.push((await pdf(store, `scan${k}`, 1500, () => "", () => true)).a);
    const next = await turnAttachments(store, "s", scans, [], 2560);
    expect(next.text).toContain("/this/attachments/scan6.pdf");
    expect(next.text).toContain("；第 1–1500 頁沒有文字");
    expect(next.text.length).toBeLessThan(1500);
  });

  it("沒有文字的頁很零散（每隔一頁）：每一份只寫前面幾段與共幾頁", async () => {
    const store = new MemoryStore();
    const odd = await pdf(store, "odd", 1500, (n) => `第 ${n} 頁`, (n) => n % 2 === 1);
    const next = await turnAttachments(store, "s", [odd.a], [], 2560);
    expect(next.text).toMatch(/；第 1、3、5、.* 頁等共 750 頁沒有文字/);
    expect(next.text.length).toBeLessThan(300);
  });

  it("搜尋結果註明搜不到的頁、短文件整份附上時的說明：頁碼也寫成範圍", async () => {
    const store = new MemoryStore();
    const scan = await pdf(store, "scan", 1500, () => "", () => true);
    const [file] = attachmentFiles(store, "s", [scan.a], "/this/attachments");
    expect(file.unsearchable).toBe("/this/attachments/scan.pdf 第 1–1500 頁");
    const short = await pdf(store, "short", 6, (n) => `第 ${n} 頁的內容`, (n) => n >= 2 && n <= 4);
    const turn = await turnAttachments(store, "s", [short.a], [short.a], 12000);
    expect(turn.text).toContain("（第 2–4 頁沒有文字，可能是掃描頁；需要時用 view 看圖片）");
  });

  it("快速學習的目錄截短時，照樣註明從第幾頁、哪一行接著讀", async () => {
    const store = new MemoryStore();
    const docs: ResourceDoc[] = [];
    const lines: string[][] = [];
    for (let k = 1; k <= 4; k++) {
      const big = await pdf(store, `book${k}`, 500, (n) => `第 ${n} 頁的內容`.repeat(20));
      docs.push(resource(big, `/chapter/resources/book${k}.pdf`));
      lines.push(docText(big.doc).split("\n"));
    }
    const plan = planResources("簡介", docs);
    expect(plan.prompt.outlines).toHaveLength(4);
    plan.prompt.outlines.forEach((o, k) => {
      expect(o.outline).toContain(`用 read path="/chapter/resources/book${k + 1}.pdf" 加上 start_line 讀`);
      const m = /…還有 \d+ 頁的目錄沒有列出（從第 (\d+) 頁開始，start_line=(\d+)）；用 read（同一個 path）加上 start_line 接著讀/.exec(o.outline);
      expect(m, `第 ${k + 1} 本`).not.toBeNull();
      // 給的行號就是那一頁的標題行，也就是目錄最後列到的那一頁的下一頁
      expect(lines[k][Number(m![2]) - 1]).toBe(`### 第 ${m![1]} 頁`);
      const listed = [...o.outline.matchAll(/^(\d+)\. 第 \d+ 頁（/gm)].map((x) => Number(x[1]));
      expect(Number(m![1])).toBe(Math.max(...listed) + 1);
    });
  });

  it("從這一章的資料夾讀資源（resourceDocs）：目錄照分配到的字數產生", async () => {
    const store = new MemoryStore();
    const resources: Attachment[] = [];
    for (let k = 1; k <= 4; k++) resources.push((await pdf(store, `book${k}`, 500, (n) => `第 ${n} 頁的內容`.repeat(20), () => false, chapterDir("c1"))).a);
    const plan = planResources("簡介", await resourceDocs(store, "c1", resources));
    const last = plan.prompt.outlines[3].outline;
    expect(last.length).toBeLessThanOrEqual(OUTLINE_MIN_CHARS);
    expect(last).toContain('用 read path="/chapter/resources/book4.pdf" 加上 start_line 讀');
    expect(last).toMatch(/從第 \d+ 頁開始，start_line=\d+）；用 read（同一個 path）加上 start_line 接著讀/);
  });
});

describe("第四次複查：工作表名稱含換行、很長的檔名", () => {
  it("工作表名稱含換行：目錄的 start_line 照樣指到那個工作表的標題行，標題寫成一行", () => {
    const doc: DocText = {
      format: "sheet",
      parts: [
        { title: "第一季\n營收", text: "| a | b |\n|---|---|\n| 1 | 2 |" },
        { title: "第二季\r\n成本", text: "| c |\n|---|\n| 3 |" },
        { title: "第三季\r利潤", text: "| e |\n|---|\n| 5 |" },
        { title: "備註", text: "| d |\n|---|\n| 4 |" },
      ],
      images: [],
    };
    const a = { id: "x", name: "x.xlsx", kind: "sheet", mime: "", size: 1, path: "attachments/x.xlsx" } as Attachment;
    // read 的行號照 textLines（\r\n、單獨的 \r 都算換行）
    const lines = textLines(docText(doc));
    const rows = [...outline(a, doc, "/this/attachments/x.xlsx").matchAll(/^\d+\. (.+?)（\d+ 字，start_line=(\d+)）/gm)];
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(lines[Number(r[2]) - 1]).toBe(`### ${r[1]}`);
    expect(rows.map((r) => r[1])).toEqual(["第一季 營收", "第二季 成本", "第三季 利潤", "備註"]);
  });

  it("很長的檔名（200 字、250 字）：目錄不超過分到的字數，照樣有完整的路徑、註明從哪一行接著讀", async () => {
    const store = new MemoryStore();
    const big = await pdf(store, "book", 500, (n) => `第 ${n} 頁的內容`.repeat(20));
    for (const name of [`${"很長的檔名".repeat(39)}x.pdf`, `${"很長的檔名".repeat(49)}x.pdf`]) {
      const a = { ...big.a, name };
      const path = `/chapter/resources/${name}`;
      for (const max of [OUTLINE_MIN_CHARS, 1000, OUTLINE_CHARS]) {
        const o = outline(a, big.doc, path, max);
        expect(o.length, `檔名 ${name.length} 字、上限 ${max}`).toBeLessThanOrEqual(max);
        expect(o).toContain(`path="${path}"`);
        expect(o).toMatch(/從第 \d+ 頁開始，start_line=\d+）/);
      }
    }
  });
});
