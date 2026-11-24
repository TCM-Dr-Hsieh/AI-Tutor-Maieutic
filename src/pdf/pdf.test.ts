/**
 * 白板上的 PDF（SPEC §11.5）：存放與清單、連結的路徑、轉寫（文字層、表格與圖的參考、貼齊確切範圍）、
 * PDF 頁面的圖檔（頁面＋筆跡、裁切只換顯示範圍）、觸控筆的筆跡外框、Python 的回傳。
 * 畫頁面、截圖要瀏覽器，在瀏覽器實測；這裡測純計算與存放。
 */
import { describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../storage/memory";
import { cleanAngle, readFigureMeta } from "../figure/svgFile";
import { nestedFrom, pixelBox, relativeBox } from "../figure/imageFigure";
import { decimateWidthPoints, pressureFactor, strokeOutline } from "../figure/strokeOutline";
import { documentsMount, linkAt, listDocuments, looksLikePdf, pageText, parsePdfHref, pdfHref, pdfSources, safePdfPath, saveDocument } from "./documents";
import { pageCaption, pageFigure, pageFigureSvg, recropPage } from "./pageFigure";
import { clampBox, cleanTranscript, overlapRatio, parseTranscript, snapToImage, transcribeMessages, usableTextLayer } from "./transcribe";
import { AppPython, parsePdfPageInfo, pythonTasks } from "../python/appTasks";
import { Vfs } from "../agent/vfs";
import type { PythonEngine, PythonRunReport } from "../python/runtime";

const enc = (s: string) => new TextEncoder().encode(s);
const DIR = "projects/p/attempts/a1";

/** 最小的 PDF：兩頁，第 1 頁有文字、第 2 頁空白（沒有文字層） */
function makePdf(text = "Hello PDF page one with enough words"): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >>",
    null,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << >> >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 12 Tf 20 120 Td (${text}) Tj ET`;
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

describe("PDF 的存放（documents/）", () => {
  it("存一份：原檔、每一頁的文字、清單；同一份（內容一樣）只存一次", async () => {
    const store = new MemoryStore();
    const a = await saveDocument(store, DIR, { name: "講義.pdf", bytes: makePdf() });
    expect(a.path).toMatch(/^documents\/[\w-]+\.pdf$/);
    expect(a.parts).toBe(2);
    expect(a.blankPages).toEqual([2]);
    expect(await store.exists(`${DIR}/${a.path}`)).toBe(true);
    const again = await saveDocument(store, DIR, { name: "改名了.pdf", bytes: makePdf() });
    expect(again.id).toBe(a.id);
    expect(await listDocuments(store, DIR)).toHaveLength(1);
    expect(await pageText(store, DIR, a, 1)).toContain("Hello PDF page one");
    expect(await pageText(store, DIR, a, 2)).toBeNull();
  });

  it("不是 PDF、太大：不存", async () => {
    const store = new MemoryStore();
    await expect(saveDocument(store, DIR, { name: "x.pdf", bytes: enc("not a pdf") })).rejects.toThrow(/不是 PDF/);
    expect(looksLikePdf(makePdf())).toBe(true);
    expect(await store.list(`${DIR}/documents`)).toEqual([]);
  });

  it("清單讀不到：丟出錯誤（不當成空的，存新的時才不會蓋掉）；壞掉：說壞掉", async () => {
    const store = new MemoryStore();
    await saveDocument(store, DIR, { name: "a.pdf", bytes: makePdf() });
    const read = store.readBytes.bind(store);
    const spy = vi.spyOn(store, "readBytes").mockImplementation(async (p) => {
      if (p.endsWith("index.json")) throw new Error("檔案被占用");
      return read(p);
    });
    await expect(saveDocument(store, DIR, { name: "b.pdf", bytes: makePdf("Another document text here") })).rejects.toThrow(/檔案被占用/);
    spy.mockRestore();
    expect(await listDocuments(store, DIR)).toHaveLength(1);
    await store.writeBytes(`${DIR}/documents/index.json`, enc("{壞掉"));
    await expect(listDocuments(store, DIR)).rejects.toThrow(/清單壞掉了/);
  });

  it("清單是合法的 JSON 但不是陣列：說壞掉，插入新的也不蓋掉（2026-11-24 複查）", async () => {
    const store = new MemoryStore();
    const broken = JSON.stringify({ records: [{ id: "x", name: "舊的.pdf", kind: "pdf", path: "documents/x.pdf" }] });
    await store.writeBytes(`${DIR}/documents/index.json`, enc(broken));
    await expect(listDocuments(store, DIR)).rejects.toThrow(/清單壞掉了/);
    await expect(saveDocument(store, DIR, { name: "新的.pdf", bytes: makePdf() })).rejects.toThrow(/清單壞掉了/);
    expect(new TextDecoder().decode(await store.readBytes(`${DIR}/documents/index.json`))).toBe(broken);
    // 沒有留下新的原檔
    expect((await store.list(`${DIR}/documents`)).map((e) => e.name).filter((n) => n.endsWith(".pdf"))).toEqual([]);
  });

  it("清單裡格式不對的那幾筆：顯示時略過，插入新的時照原樣留著（2026-11-24 複查：原本存檔時被丟掉）", async () => {
    const store = new MemoryStore();
    const odd = { id: "old", name: "舊的.pdf", kind: "pdf", path: "../outside.pdf", note: "以後的版本" };
    await store.writeBytes(`${DIR}/documents/index.json`, enc(JSON.stringify([odd])));
    expect(await listDocuments(store, DIR)).toEqual([]);
    const a = await saveDocument(store, DIR, { name: "新的.pdf", bytes: makePdf() });
    const saved = JSON.parse(new TextDecoder().decode(await store.readBytes(`${DIR}/documents/index.json`))) as Array<{ id: string }>;
    expect(saved[0]).toEqual(odd);
    expect(saved.map((r) => r.id)).toEqual(["old", a.id]);
    expect((await listDocuments(store, DIR)).map((r) => r.id)).toEqual([a.id]);
  });

  it("可以插入的 PDF：插入過的在前，再來是對話附件裡的；虛擬檔案系統的 /this/documents 記下資料夾裡的路徑", async () => {
    const store = new MemoryStore();
    const a = await saveDocument(store, DIR, { name: "講義.pdf", bytes: makePdf() });
    const att = { id: "x", name: "考卷.pdf", kind: "pdf" as const, mime: "application/pdf", size: 1, path: "attachments/x.pdf", parts: 3 };
    expect(pdfSources([a], [att, { ...att, id: "img", kind: "image" as const, path: "attachments/img.png" }]).map((s) => [s.name, s.from, s.pages, s.blankPages])).toEqual([
      ["講義.pdf", "document", 2, [2]],
      ["考卷.pdf", "attachment", 3, undefined],
    ]);
    const vfs = new Vfs([documentsMount(store, DIR)], 8000);
    const f = await vfs.file("/this/documents/講義.pdf");
    expect(f?.local).toBe(a.path);
    expect(await vfs.text(f!)).toContain("Hello PDF page one");
  });
});

describe("連到 PDF 的路徑", () => {
  it("只認這個資料夾裡 documents/、attachments/ 的 .pdf；頁碼照 #page=", () => {
    expect(safePdfPath("documents/a.pdf")).toBe("documents/a.pdf");
    expect(safePdfPath("./attachments/b.PDF#page=2")).toBe("attachments/b.PDF");
    for (const bad of ["../documents/a.pdf", "/documents/a.pdf", "media/a.pdf", "documents/sub/a.pdf", "documents/x.pdf/../../a.pdf", "https://x/a.pdf", "documents/a.png"]) expect(safePdfPath(bad)).toBeNull();
    expect(parsePdfHref(pdfHref("documents/a.pdf", 3))).toEqual({ path: "documents/a.pdf", page: 3 });
    expect(parsePdfHref("documents/a.pdf")).toEqual({ path: "documents/a.pdf" });
    expect(parsePdfHref("documents/%E8%AC%9B.pdf#page=1")).toEqual({ path: "documents/講.pdf", page: 1 });
    expect(parsePdfHref("figures/x.svg")).toBeNull();
  });

  it("編輯時 Ctrl＋點：這個位置落在哪一個連結上", () => {
    const line = "看 [📄 講義.pdf 第 3 頁](documents/a.pdf#page=3) 和 [網站](https://x.y)";
    expect(linkAt(line, line.indexOf("講義"))).toBe("documents/a.pdf#page=3");
    expect(linkAt(line, line.indexOf("網站"))).toBe("https://x.y");
    expect(linkAt(line, 0)).toBeNull();
    expect(linkAt("[a](<documents/b.pdf>)", 2)).toBe("documents/b.pdf");
  });
});

describe("轉寫：文字層、表格與圖的參考", () => {
  it("文字層：字太少、亂碼（私用區、替代字元）時不給 AI", () => {
    expect(usableTextLayer("短")).toBeNull();
    expect(usableTextLayer("".repeat(20))).toBeNull();
    expect(usableTextLayer("這是一段正常的講義文字，字數足夠讓模型參考。")).toContain("講義文字");
  });

  it("給 AI 的內容：有可以用的文字層、表格、圖的位置才放；頁面圖片一定附上", () => {
    const text = (m: ReturnType<typeof transcribeMessages>) => (m[1].content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")!.text!;
    const bare = transcribeMessages("data:image/jpeg;base64,AAA", { name: "講義.pdf", page: 2, textLayer: "短" });
    expect(text(bare)).toBe("這是「講義.pdf」第 2 頁。");
    expect((bare[1].content as Array<{ type: string }>).some((c) => c.type === "image_url")).toBe(true);
    const full = text(
      transcribeMessages("data:,", { name: "a.pdf", page: 1, textLayer: "這是一段正常的講義文字，字數足夠讓模型參考。", tables: ["| a | b |\n| --- | --- |\n| 1 | 2 |"], images: [[0.1, 0.2, 0.3, 0.4]] }),
    );
    expect(full).toContain("【文字層】");
    expect(full).toContain("【表格 1】\n| a | b |");
    expect(full).toContain("[0.1, 0.2, 0.3, 0.4]");
  });

  it("模型的輸出：拿掉外層的 ```；圖的標記拆出來（範圍限制在頁面內、太小的丟掉）", () => {
    expect(cleanTranscript("```markdown\n# 標題\n```")).toBe("# 標題");
    const parts = parseTranscript("# 標題\n文字\n[[圖 x=0.1 y=0.2 w=0.5 h=0.3 | 圖 1 心臟]]\n後面的字\n[[圖 x=0.9 y=0.9 w=0.5 h=0.5]]\n[[圖 x=0.1 y=0.1 w=0.001 h=0.5]]");
    expect(parts).toEqual([
      { type: "text", text: "# 標題\n文字" },
      { type: "figure", box: [0.1, 0.2, 0.5, 0.3], caption: "圖 1 心臟" },
      { type: "text", text: "後面的字" },
      { type: "figure", box: [0.9, 0.9, 0.1, 0.1], caption: "圖" },
    ]);
    expect(clampBox([0.5, 0.5, NaN, 1])).toBeNull();
  });

  it("AI 標的圖和 PDF 記錄的圖片重疊（或中心落在裡面）：用確切的範圍；都不像時照 AI 標的", () => {
    const pdfImage: [number, number, number, number] = [0.2, 0.3, 0.4, 0.2];
    expect(overlapRatio(pdfImage, pdfImage)).toBeCloseTo(1);
    const snapped = snapToImage([0.18, 0.28, 0.45, 0.25], [pdfImage]);
    expect(snapped[0]).toBeCloseTo(0.196);
    expect(snapped[2]).toBeCloseTo(0.408);
    // 中心落在裡面（重疊比例不高也算）
    expect(snapToImage([0.35, 0.35, 0.05, 0.05], [pdfImage])[0]).toBeCloseTo(0.196);
    const far: [number, number, number, number] = [0.7, 0.7, 0.2, 0.2];
    expect(snapToImage(far, [pdfImage])).toEqual(far);
    expect(snapToImage(far)).toEqual(far);
  });
});

describe("PDF 頁面的圖檔", () => {
  const page = { href: "data:image/jpeg;base64,PAGE", width: 1000, height: 1400 };
  const from = { kind: "pdf" as const, path: "documents/a.pdf", page: 3, name: "講義.pdf" };
  const ink = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400" viewBox="0 0 1000 1400"><path d="M 1 1 L 9 9" fill="#111"/></svg>';

  it("頁面＋筆跡：整頁的圖、筆跡疊在同樣的座標；記下來源與可以重新編輯的筆跡", () => {
    const svg = pageFigure(page, { caption: pageCaption("講義.pdf", 3), from, annotations: ink, fabric: { objects: [{ type: "path" }] }, createdBy: "student" });
    const meta = readFigureMeta(svg)!;
    expect(meta.origin).toBe("page");
    expect(meta.from).toEqual(from);
    expect(meta.image).toEqual({ width: 1000, height: 1400 });
    expect(meta.caption).toBe("講義 第 3 頁");
    expect(svg).toContain('<image href="data:image/jpeg;base64,PAGE" x="0" y="0" width="1000" height="1400"');
    expect(svg).toMatch(/<svg x="0" y="0" width="1000" height="1400" viewBox="0 0 1000 1400"[^>]*>\s*<path/);
    expect(svg).not.toContain("<?xml");
  });

  it("✂ 裁切：只換外層的顯示範圍，頁面與筆跡都留著；恢復整頁", () => {
    const svg = pageFigure(page, { caption: "p3", from, annotations: ink, createdBy: "student" });
    const crop = { x: 100, y: 200, width: 500, height: 400 };
    const cut = recropPage(svg, readFigureMeta(svg)!, crop, "figures/old.svg", "p3 上半");
    const meta = readFigureMeta(cut)!;
    expect(meta.crop).toEqual(crop);
    expect(meta.parent).toBe("figures/old.svg");
    expect(meta.caption).toBe("p3 上半");
    expect(/<svg[^>]*>/.exec(cut)![0]).toContain('viewBox="100 200 500 400"');
    expect(cut).toContain("<path");
    expect(cut).toContain("data:image/jpeg;base64,PAGE");
    const back = recropPage(cut, meta, undefined, "figures/cut.svg", "p3");
    expect(readFigureMeta(back)!.crop).toBeUndefined();
    expect(/<svg[^>]*>/.exec(back)![0]).toContain('viewBox="0 0 1000 1400"');
    // 顯示大小：長邊最多 1200
    expect(/<svg[^>]*>/.exec(pageFigureSvg(page))![0]).toContain('height="1200"');
  });

  it("裁切範圍：像素 ↔ 0～1（記在 from.box，來源換了解析度也對得上）", () => {
    const size = { width: 2000, height: 1000 };
    const box = relativeBox({ x: 500, y: 250, width: 1000, height: 500 }, size)!;
    expect(box).toEqual([0.25, 0.25, 0.5, 0.5]);
    expect(pixelBox(box, { width: 1000, height: 500 })).toEqual({ x: 250, y: 125, width: 500, height: 250 });
    expect(relativeBox(undefined, size)).toBeUndefined();
  });
});

describe("觸控筆的筆跡", () => {
  const width = (d: string, x: number) => {
    // 外框在 x 附近的上下兩邊的距離（筆跡沿著 x 軸水平畫）
    const ys = [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]).filter(([px]) => Math.abs(px - x) < 6).map(([, py]) => py);
    return Math.max(...ys) - Math.min(...ys);
  };

  it("壓力大筆跡粗、壓力小筆跡細（0.4～1.6 倍）", () => {
    expect(pressureFactor(0)).toBeCloseTo(0.4);
    expect(pressureFactor(1)).toBeCloseTo(1.6);
    expect(pressureFactor(9)).toBeCloseTo(1.6);
    const pts = Array.from({ length: 21 }, (_, i) => ({ x: i * 10, y: 100, w: 4 * pressureFactor(i / 20) }));
    const d = strokeOutline(pts);
    expect(d.startsWith("M ")).toBe(true);
    expect(d.trim().endsWith("Z")).toBe(true);
    expect(width(d, 180)).toBeGreaterThan(width(d, 20) * 2);
  });

  it("只有一點：畫成圓點；重複的點不影響；太密的點去掉一些（頭尾一定留）", () => {
    expect(strokeOutline([{ x: 5, y: 5, w: 4 }])).toMatch(/^M 3 5 A 2 2 0 1 0 7 5/);
    expect(strokeOutline([])).toBe("");
    expect(strokeOutline([{ x: 5, y: 5, w: 4 }, { x: 5, y: 5, w: 4 }])).toMatch(/^M 3 5 A/);
    const dense = Array.from({ length: 50 }, (_, i) => ({ x: i * 0.5, y: 0, w: 2 }));
    const kept = decimateWidthPoints(dense, 1.5);
    expect(kept.length).toBeLessThan(25);
    expect(kept[0]).toBe(dense[0]);
    expect(kept[kept.length - 1]).toBe(dense[49]);
  });
});

describe("Python 的輔助（pdfplumber、整理掃描頁、HEIC）", () => {
  it("pdfplumber 的回傳：形狀不對的表格、範圍丟掉；格子轉成文字", () => {
    expect(
      parsePdfPageInfo({
        tables: [{ box: [0, 0, 1, 0.5], rows: [["a", null, 3]] }, { box: [0, 0, 1], rows: [] }, { rows: [["x"]] }],
        images: [[0.1, 0.1, 0.2, 0.2], [0.1, "x", 0.2, 0.2], [1, 2]],
      }),
    ).toEqual({ tables: [{ box: [0, 0, 1, 0.5], rows: [["a", "", "3"]] }], images: [[0.1, 0.1, 0.2, 0.2]] });
    expect(parsePdfPageInfo(null)).toEqual({ tables: [], images: [] });
  });

  it("呼叫時寫出要載入的套件、檔案用完就刪；Python 出錯時丟出錯誤（呼叫端改用沒有 Python 的做法）", async () => {
    const reports: Array<Partial<PythonRunReport>> = [{ stdout: 'log\n{"tables": [], "images": [[0.1, 0.1, 0.5, 0.5]]}\n' }, { stdout: "", error: "Traceback\nValueError: 壞掉的 PDF" }];
    const run = vi.fn(async () => ({ stdout: "", results: [], outputs: [], seconds: 0, installed: [], rejected: [], freshState: false, ...reports.shift() }) as PythonRunReport);
    const tasks = pythonTasks(() => ({ run }) as unknown as PythonEngine);
    const info = await tasks.pdfPage(enc("%PDF-"), 3);
    expect(info.images).toEqual([[0.1, 0.1, 0.5, 0.5]]);
    const req = (run.mock.calls as unknown as Array<[{ code: string; files: Array<{ path: string }> }]>)[0][0];
    expect(req.code).toMatch(/^def _wb_app_task\(\):\n {4}import pdfplumber\n {4}import wb_app\n {4}wb_app\.run\(wb_app\.pdf_page, "\/data\/app\/[\w-]+\.pdf", 3\)\ntry:\n {4}_wb_app_task\(\)\nfinally:\n {4}del _wb_app_task$/);
    expect(req.files[0].path).toMatch(/^\/app\/[\w-]+\.pdf$/);
    await expect(tasks.pdfPage(enc("%PDF-"), 1)).rejects.toThrow("Python：ValueError: 壞掉的 PDF");
  });

  it("傳回的圖片當成不可信的資料（從 Python 印出來的文字解析）：只收純 base64、合理的寬高", async () => {
    const replies = [
      { data: "/9j/4AAQ+x==", width: 30, height: 20, angle: 1.5 },
      { data: '/9j/" onload="alert(1)', width: 30, height: 20 },
      { data: "/9j/4AAQ", width: 0, height: 20 },
      { data: "/9j/4AAQ", width: 30.5, height: 20 },
      { data: "", width: 30, height: 20 },
    ];
    const run = vi.fn(async () => ({ stdout: JSON.stringify(replies.shift()), results: [], outputs: [], seconds: 0, installed: [], rejected: [], freshState: false }) as PythonRunReport);
    const tasks = pythonTasks(() => ({ run }) as unknown as PythonEngine);
    expect(await tasks.cleanScan(enc("x"))).toEqual({ dataUrl: "data:image/jpeg;base64,/9j/4AAQ+x==", width: 30, height: 20, angle: 1.5 });
    await expect(tasks.heicToJpeg(enc("x"))).rejects.toThrow("格式不對");
    await expect(tasks.heicToJpeg(enc("x"))).rejects.toThrow("沒有傳回圖片");
    await expect(tasks.heicToJpeg(enc("x"))).rejects.toThrow("沒有傳回圖片");
    await expect(tasks.heicToJpeg(enc("x"))).rejects.toThrow("格式不對");
  });

  it("整理掃描頁：給了角度就照這個角度拉直（重新裁切時重做同一個版本）；傳回的角度限制在 -5～5", async () => {
    const replies = [
      { data: "/9j/", width: 30, height: 20, angle: 1.25 },
      { data: "/9j/", width: 30, height: 20, angle: 1.25 },
      { data: "/9j/", width: 30, height: 20, angle: 90 },
    ];
    const run = vi.fn(async () => ({ stdout: JSON.stringify(replies.shift()), results: [], outputs: [], seconds: 0, installed: [], rejected: [], freshState: false }) as PythonRunReport);
    const tasks = pythonTasks(() => ({ run }) as unknown as PythonEngine);
    const code = (i: number) => (run.mock.calls as unknown as Array<[{ code: string }]>)[i][0].code;
    expect((await tasks.cleanScan(enc("x"))).angle).toBe(1.25);
    expect(code(0)).toMatch(/wb_app\.run\(wb_app\.clean_scan, "\/data\/app\/[\w-]+\.jpg"\)/);
    await tasks.cleanScan(enc("x"), undefined, 1.25);
    expect(code(1)).toMatch(/wb_app\.run\(wb_app\.clean_scan, "\/data\/app\/[\w-]+\.jpg", 88, 1\.25\)/);
    expect((await tasks.cleanScan(enc("x"), undefined, -40)).angle).toBe(5);
    expect(code(2)).toMatch(/, 88, -5\)/);
  });
});

describe("App 自己的 Python（和 AI 的分開；2026-11-24 複查）", () => {
  const report = { stdout: "", results: [], outputs: [], seconds: 0, installed: [], rejected: [], freshState: false } as PythonRunReport;
  const fakeEngine = () => ({ run: vi.fn(async () => report), close: vi.fn() });
  const req = { code: "print(1)", files: [], timeoutSec: 5 };

  it("第一次用時才開；閒置 2 分鐘關掉，下次用時再開一個新的", async () => {
    vi.useFakeTimers();
    try {
      const engines: Array<ReturnType<typeof fakeEngine>> = [];
      const app = new AppPython(() => {
        const e = fakeEngine();
        engines.push(e);
        return e as unknown as PythonEngine;
      });
      expect(engines).toHaveLength(0);
      await app.run(req);
      await app.run(req);
      expect(engines).toHaveLength(1);
      expect(engines[0].run).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(119_000);
      expect(engines[0].close).not.toHaveBeenCalled();
      await app.run(req); // 又用了：重新計時
      await vi.advanceTimersByTimeAsync(119_000);
      expect(engines[0].close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      // close（不只是 dispose）：之後不會因為還沒跑完的工作又開沙盒（第二輪複查）
      expect(engines[0].close).toHaveBeenCalledTimes(1);
      await app.run(req);
      expect(engines).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("執行中不會被閒置關掉；關掉對話（close）之後不再開", async () => {
    vi.useFakeTimers();
    try {
      let release!: () => void;
      const e = fakeEngine();
      e.run.mockImplementationOnce(() => new Promise<PythonRunReport>((r) => (release = () => r(report))));
      const app = new AppPython(() => e as unknown as PythonEngine);
      const p = app.run(req);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(e.close).not.toHaveBeenCalled();
      release();
      await p;
      app.close();
      expect(e.close).toHaveBeenCalledTimes(1);
      await expect(app.run(req)).rejects.toThrow("Python 已停止");
      await vi.advanceTimersByTimeAsync(300_000);
      expect(e.close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("家教、總導師的白板用 App 自己的 Python，不是 AI 的那個", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src).toMatch(/boardPdf\(\{[^}]*python: \(\) => \(pythonAvailable\(\) \? \(appPythonRef\.current \?\?= new AppPython\(\)\) : null\)/);
      expect(src).toContain("appPythonRef.current?.close();");
      // AI 的 Python 換刷、關掉時也是 close（準備中、排隊中的一起停）
      expect(src).toContain("pythonRef.current?.close();");
      expect(src).not.toContain("pythonRef.current?.dispose();");
    }
  });
});

describe("聊天附件的 HEIC：按了 ⏹ 就停止轉檔（2026-11-24 第二輪複查）", () => {
  it("轉檔收到停止訊號；停止時丟出 AbortError、不存", async () => {
    const { savePending } = await import("../attach/browser");
    const store = new MemoryStore();
    const ac = new AbortController();
    let got: AbortSignal | undefined;
    const heicToJpeg = vi.fn(
      (_b: Uint8Array, signal?: AbortSignal) =>
        new Promise<Uint8Array>((_, reject) => {
          got = signal;
          signal?.addEventListener("abort", () => reject(new DOMException("已停止", "AbortError")));
        }),
    );
    const p = savePending(store, DIR, [{ id: "1", name: "IMG_1.HEIC", type: "image/heic", blob: new Blob([new Uint8Array([1, 2, 3])]) }], { heicToJpeg, signal: ac.signal });
    await vi.waitFor(() => expect(heicToJpeg).toHaveBeenCalled());
    expect(got).toBe(ac.signal);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(await store.exists(`${DIR}/attachments`)).toBe(false);
  });

  it("家教、總導師送出時把這一輪的停止訊號交給轉檔；轉檔時按了停止不顯示錯誤", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/app/SessionView.tsx", "utf8")).toContain("heicToJpeg: heicConverter(boardPdfAccess), signal: started.controller.signal");
    expect(readFileSync("src/app/SessionView.tsx", "utf8")).toContain("if (!started.controller.signal.aborted) setBanner((e as Error).message);");
    const mentor = readFileSync("src/mentor/MentorView.tsx", "utf8");
    expect(mentor).toContain("heicToJpeg: heicConverter(boardPdfAccess), signal: controller.signal");
    expect(mentor).toContain("if (controller.signal.aborted) return;");
  });
});

describe("記下的來源（裁切、整理過的頁；2026-11-24 複查）", () => {
  it("在現有的圖上裁：範圍換算成相對於來源整張的；沒有選範圍時不變", () => {
    const from = { kind: "pdf" as const, path: "documents/a.pdf", page: 2, box: [0.2, 0.1, 0.5, 0.4] as [number, number, number, number] };
    expect(nestedFrom(from, { x: 50, y: 0, width: 50, height: 25 }, { width: 100, height: 50 }).box).toEqual([0.45, 0.1, 0.25, 0.2]);
    expect(nestedFrom(from, undefined, { width: 100, height: 50 })).toBe(from);
    const whole = { kind: "video" as const, path: "media/v.mp4", time: 3 };
    expect(nestedFrom(whole, { x: 10, y: 10, width: 40, height: 20 }, { width: 100, height: 50 }).box).toEqual([0.1, 0.2, 0.4, 0.4]);
  });

  it("拉直的角度：只收 -5～5 的數字（圖檔的 metadata 可能是 AI 寫的）", () => {
    const f = (angle: unknown) => ({ kind: "pdf" as const, path: "documents/a.pdf", page: 1, clean: { angle } as { angle: number } });
    expect(cleanAngle(f(1.25))).toBe(1.25);
    expect(cleanAngle(f(-5))).toBe(-5);
    expect(cleanAngle(f(6))).toBeNull();
    expect(cleanAngle(f("1); import os"))).toBeNull();
    expect(cleanAngle(f(Number.NaN))).toBeNull();
    expect(cleanAngle({ kind: "pdf", path: "documents/a.pdf" })).toBeNull();
  });
});
