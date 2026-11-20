/**
 * 桌面版加強第 1～3 階段的第六輪審查（2026-11-20）：每一條對應回歸測試（Q71～Q76）。
 */
import { describe, expect, it } from "vitest";
import { transformNote } from "../export/markdown";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import type { AttemptMedia } from "../export/media";
import { onlineOpen } from "../figure/video";
import { onlineStartStyle, splitOwnRange, urlWithRange } from "../pack/onlineVideo";
import type { Attempt, AttemptMeta } from "../session/types";

const media = { exists: async (p: string) => p === "media/real.mp4", url: async () => ({ url: "", release: () => undefined }) };
const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };
const FIG = { "figures/a.svg": "<svg/>" };

/** 匯出一刷：白板內容 markdown，影片複製一律失敗（磁碟空間不足） */
async function exportFailing(markdown: string) {
  const failing: AttemptMedia = {
    exists: async () => true,
    url: async () => ({ url: "", release: () => undefined }),
    blob: async () => {
      throw new Error("磁碟空間不足");
    },
  };
  const item: CollectedAttempt = {
    unit: { session: { kind: "notes", node: "n" }, dirs: ["n"], crumbs: ["n"] },
    meta: { id: "1", name: "第 1 刷", createdAt: "2026-11-20T00:00:00Z" } as AttemptMeta,
    attempt: { markdown, figures: {}, chat: [], checkpoints: [] } as unknown as Attempt,
    records: [],
    media: failing,
  };
  const files = new Map<string, unknown>();
  const r = await exportMarkdown({
    pack: { title: "t" },
    items: [item],
    full: false,
    sink: { begin: async (n) => n, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
    renderer: { svgToPng: async () => null, blockSvg: async () => null },
  });
  return { note: String(files.get("n/第 1 刷/note.md")), warnings: r.warnings };
}

// ---------------------------------------------------------------------------
// #1（Q71）表格裡的影片與圖檔
// ---------------------------------------------------------------------------

describe("#1 表格", () => {
  it("同一列的影片與圖檔都轉換；表頭的也是", async () => {
    const md = ["| ![表頭圖](figures/a.svg) | 說明 |", "|---|---|", "| ![v](media/real.mp4) | ![圖](figures/a.svg) |"].join("\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")).toEqual(["| ![表頭圖](images/a.png) | 說明 |", "|---|---|", "| [🎬 v](media/real.mp4) | ![圖](images/a.png) |"]);
    expect(r.videos.map((v) => v.from)).toEqual(["media/real.mp4"]);
    expect(r.videos[0].uses.map((u) => [u.line, u.col])).toEqual([[2, 2]]);
    expect(r.unconverted).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #2（Q72）參照式寫法
// ---------------------------------------------------------------------------

describe("#2 參照式", () => {
  it("![說明][名稱]、![說明][]、![名稱]：對回定義，原地換掉；定義那一行留著", async () => {
    const md = ["看 ![影片][片段] 和 ![圖][示意圖]", "再一次 ![片段][] 與 ![片段]", "", "[片段]: media/real.mp4", "[示意圖]: figures/a.svg"].join("\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")).toEqual([
      "看 [🎬 影片](media/real.mp4) 和 ![圖](images/a.png)",
      "再一次 [🎬 片段](media/real.mp4) 與 [🎬 片段](media/real.mp4)",
      "",
      "[片段]: media/real.mp4",
      "[示意圖]: figures/a.svg",
    ]);
    expect(r.videos[0].uses).toHaveLength(3);
    expect(r.unconverted).toEqual([]);
  });

  it("定義的網址寫在下一行、帶標題（線上影片的起訖）也找得到", async () => {
    const md = ["![講解][yt]", "", "[yt]:", '  https://vimeo.com/5 "t=10,20"'].join("\n");
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text.split("\n")[0]).toBe("[🎬 講解（0:10–0:20）](https://vimeo.com/5#t=0m10s&end=0m20s)");
  });

  it("沒有定義的名稱不是圖片，原樣保留", async () => {
    const md = "![沒有][不存在] 和 ![也沒有]";
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text).toBe(md);
  });
});

// ---------------------------------------------------------------------------
// #3（Q73）跨行的行內程式碼裡的範例：路徑和起訖都和真正的影片相同
// ---------------------------------------------------------------------------

describe("#3 跨行的程式碼範例", () => {
  it("範例原樣保留，後面真正的影片換成播放連結", async () => {
    const md = ["`範例開頭", "![範例](media/real.mp4#t=5)", "結尾` 然後 ![真的](media/real.mp4#t=5)"].join("\n");
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text.split("\n")).toEqual(["`範例開頭", "![範例](media/real.mp4#t=5)", "結尾` 然後 [🎬 真的（從 0:05 開始）](media/real.mp4#t=5)"]);
    expect(r.videos[0].uses.map((u) => [u.line, u.col])).toEqual([[2, "結尾` 然後 ".length]]);
  });
});

// ---------------------------------------------------------------------------
// #4（Q74）複製失敗時換的是記下的那個位置
// ---------------------------------------------------------------------------

describe("#4 複製失敗時的位置", () => {
  it("同一行前面有內容相同的連結範例：換的是真正的影片", async () => {
    // 範例放在行內程式碼裡：和換上去的文字一模一樣，但不是連結（真正的連結第八輪起也會換，見第七輪 #2）
    const r = await exportFailing("> 先看 `[🎬 心音](media/a.mp4)` 的寫法，再看 ![心音](media/a.mp4)");
    expect(r.note).toBe("> 先看 `[🎬 心音](media/a.mp4)` 的寫法，再看 🎬 心音（影片沒有匯出：磁碟空間不足）");
  });

  it("同一行有好幾支都失敗：每一處都換對", async () => {
    // 第一支的路徑比較長：換成說明後長度不同，後面的位置會跑掉（要從右往左換）
    const r = await exportFailing("![甲](media/long-video-name.mp4) 和 ![乙](media/b.mp4) 和 ![甲](media/long-video-name.mp4)");
    expect(r.note).toBe("🎬 甲（影片沒有匯出：磁碟空間不足） 和 🎬 乙（影片沒有匯出：磁碟空間不足） 和 🎬 甲（影片沒有匯出：磁碟空間不足）");
  });
});

// ---------------------------------------------------------------------------
// #5（Q75）Vimeo 網域上的 MP4 直連：當成直接的影音檔（App 與 skill 同一套規則）
// ---------------------------------------------------------------------------

describe("#5 網站上的影音檔直連", () => {
  const MP4 = "https://player.vimeo.com/external/123.hd.mp4";

  it("起訖用媒體片段 #t=開始,結束", () => {
    expect(onlineStartStyle(MP4)).toBe("media");
    expect(splitOwnRange(`${MP4}#t=10,20`)).toEqual({ url: MP4, start: 10, end: 20 });
    expect(onlineOpen({ caption: "", src: MP4, online: true, start: 10, end: 20 }).url).toBe(`${MP4}#t=10,20`);
    expect(urlWithRange(MP4, 10, 20)).toBe(`${MP4}#t=10,20`);
  });

  it("和 skill 的 _common.py online_start_style 結果相同（同一組網址）", () => {
    // 期望值是 _common.py 對同一組網址的輸出（2026-11-20 執行）
    const cases: Array<[string, string | null]> = [
      [`${MP4}?s=abc`, "media"],
      [`${MP4}#t=10,20`, null],
      ["https://vimeo.com/123", "vimeo"],
      ["https://www.bilibili.com/video/BV1", "bilibili"],
      ["https://cdn.example.com/a.mp4", "media"],
      ["https://cdn.example.com/a.mp4#intro", null],
      ["https://youtu.be/abc12345678", "youtube"],
      ["https://example.com/page", null],
    ];
    for (const [url, style] of cases) expect([url, onlineStartStyle(url)]).toEqual([url, style]);
  });
});

// ---------------------------------------------------------------------------
// #6（Q76）認不出來的寫法：完成時列出來
// ---------------------------------------------------------------------------

describe("#6 認不出來的寫法", () => {
  it("圖片語法本身跨行：沒有轉換，列在 unconverted（說明裡有中括號的，第七輪起可以轉換）", async () => {
    const md = ["![說明 [註] 文字](media/real.mp4)", "", "![說明", "第二行](figures/a.svg)"].join("\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")).toEqual(["[🎬 說明 \\[註\\] 文字](media/real.mp4)", "", "![說明", "第二行](figures/a.svg)"]);
    expect(r.unconverted).toEqual(["第 3 行附近的圖檔 a.svg 沒有轉換（白板上的寫法匯出認不出來）"]);
  });

  it("匯出完成的警告裡也有", async () => {
    const r = await exportFailing("![說明\n第二行](media/a.mp4)");
    expect(r.warnings).toContain("n/第 1 刷：第 1 行附近的影片 a.mp4 沒有轉換（白板上的寫法匯出認不出來）");
  });
});
