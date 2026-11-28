/** 白板裡的影片（SPEC §9.2）：語法、白板預覽、閱讀模式佔位、影片附件、插入來源、匯出 */
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { clock, isVideoFile, parseClock, parseTimeRange, parseVideoLine, rangeText, videoLine, videoRefOf } from "./video";
import { renderMarkdown } from "../lib/markdown";
import { scanBlocks } from "../editor/livePreview";
import { attachmentLabel, classifyFile, maxBytesOf } from "../attach/types";
import { checkFile, saveAttachment, saveVideoAttachment } from "../attach/store";
import { boardVideo, mediaFileName, copiedMediaPath, packVideoChoices, safeMediaPath } from "../session/boardVideo";
import { copyFile, writeBlob } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { transformNote, type ExportMedia, type ExportRenderer } from "../export/markdown";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import type { PackJson } from "../pack/types";
import type { Attempt, AttemptMeta } from "../session/types";
import { executeTool, timedLines, toolsForMode } from "../agent/tools";
import { frameTimes, segmentOf, type VideoViewRequest, type VideoViewResult } from "../session/videoView";
import { Vfs } from "../agent/vfs";
import { courseMount, thisMount } from "../session/vfsMounts";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | string | Blob | undefined) => (typeof b === "string" ? b : b instanceof Uint8Array ? new TextDecoder().decode(b) : String(b));

describe("影片的寫法", () => {
  it("本機影片：#t=開始,結束；線上影片：起訖寫在標題", () => {
    expect(parseVideoLine("![心音](media/a.mp4#t=30,45)")).toEqual({ caption: "心音", src: "media/a.mp4", online: false, start: 30, end: 45 });
    expect(parseVideoLine("![](attachments/x.webm)")).toEqual({ caption: "", src: "attachments/x.webm", online: false });
    expect(parseVideoLine('![講解](https://www.youtube.com/watch?v=dQw4w9WgXcQ "t=90,120")')).toEqual({
      caption: "講解",
      src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      online: true,
      start: 90,
      end: 120,
    });
    // 圖片、不是影片網站的網址、跳出資料夾的路徑、本機影片帶標題：都不是影片
    expect(parseVideoLine("![圖](figures/a.svg)")).toBeNull();
    expect(parseVideoLine("![x](https://example.com/page)")).toBeNull();
    expect(parseVideoLine("![x](../other/a.mp4)")).toBeNull();
    expect(parseVideoLine("![x](/abs/a.mp4)")).toBeNull();
    expect(parseVideoLine('![x](media/a.mp4 "t=1,2")')).toBeNull();
    expect(parseVideoLine("文字 ![x](media/a.mp4)")).toBeNull();
    // 直接的影音檔網址也算線上影片
    expect(videoRefOf("https://cdn.example.com/v.mp4", null, "")?.online).toBe(true);
  });

  it("範圍：只寫開始、只寫結束、結束不在開始之後就不算", () => {
    expect(parseTimeRange("t=30")).toEqual({ start: 30 });
    expect(parseTimeRange("t=,45")).toEqual({ end: 45 });
    expect(parseTimeRange("t=50,40")).toEqual({ start: 50 });
    expect(parseTimeRange("t=abc")).toEqual({});
    expect(rangeText(30, 45)).toBe("0:30–0:45");
    expect(rangeText(90)).toBe("從 1:30 開始");
    expect(rangeText(undefined, 3725)).toBe("看到 1:02:05 為止");
  });

  it("寫回白板：說明裡的方括號與換行換成空白，秒數到 0.1", () => {
    expect(videoLine({ caption: "a[1]\nb", src: "media/a.mp4", online: false, start: 12.345, end: 20 })).toBe("![a 1  b](media/a.mp4#t=12.3,20)");
    expect(videoLine({ caption: "c", src: "media/a.mp4", online: false, end: 9 })).toBe("![c](media/a.mp4#t=,9)");
    const online = { caption: "v", src: "https://vimeo.com/1", online: true, start: 5 };
    expect(videoLine(online)).toBe('![v](https://vimeo.com/1 "t=5")');
    expect(parseVideoLine(videoLine(online))).toEqual(online);
  });

  it("時間：分:秒、秒數、時:分:秒", () => {
    expect(parseClock("1:30")).toBe(90);
    expect(parseClock("75.5")).toBe(75.5);
    expect(parseClock("1:02:03")).toBe(3723);
    expect(parseClock("")).toBeUndefined();
    expect(parseClock("1分")).toBeNull();
    expect(clock(3723)).toBe("1:02:03");
  });
});

describe("白板的預覽與閱讀模式", () => {
  it("影片那一行是影片區塊，不是圖檔", () => {
    const state = EditorState.create({ doc: "前言\n![心音](media/a.mp4#t=30,45)\n![圖](figures/b.svg)", extensions: [markdown()] });
    const kinds = scanBlocks(state).map((b) => [b.kind, b.content]);
    expect(kinds).toEqual([
      ["video", "心音"],
      ["figure", "圖"],
    ]);
  });

  it("markdown：影片換成佔位（閱讀模式再換成播放器），圖片照常", () => {
    const html = renderMarkdown("![心音 a](media/a%20b.mp4#t=30,45)\n\n![圖](figures/x.svg)");
    expect(html).toContain('class="wb-video-slot"');
    expect(html).toContain("🎬 影片：心音 a（0:30–0:45）");
    const data = /data-video="([^"]*)"/.exec(html)![1].replace(/&quot;/g, '"');
    expect(JSON.parse(data)).toEqual({ caption: "心音 a", src: "media/a b.mp4", online: false, start: 30, end: 45 });
    expect(html).toContain('<img src="figures/x.svg"');
  });
});

describe("影片附件", () => {
  it("認得 mp4、webm、m4v；大小上限 500 MB；其他影片格式請轉檔", () => {
    expect(classifyFile("a.MP4")).toBe("video");
    expect(classifyFile("clip", "video/webm")).toBe("video");
    expect(maxBytesOf("video")).toBe(500 * 1024 * 1024);
    expect(checkFile("a.mp4", "video/mp4", 400 * 1024 * 1024)).toBeNull();
    expect(checkFile("a.mp4", "video/mp4", 501 * 1024 * 1024)).toMatch(/超過 500 MB/);
    expect(checkFile("a.pdf", "application/pdf", 31 * 1024 * 1024)).toMatch(/超過 30 MB/);
    expect(checkFile("a.mov", "video/quicktime", 10)).toMatch(/轉成 MP4/);
  });

  it("存檔：不轉文字、記下長度；一般附件的存法不收影片", async () => {
    const store = new MemoryStore();
    const a = await saveVideoAttachment(store, "s", { name: "實驗.mp4", type: "video/mp4", blob: new Blob([bytes("VID")]), duration: 83.27 });
    expect(a).toMatchObject({ name: "實驗.mp4", kind: "video", mime: "video/mp4", size: 3, duration: 83.3 });
    expect(a.path).toMatch(/^attachments\/.+\.mp4$/);
    expect(text(await store.readBytes(`s/${a.path}`))).toBe("VID");
    expect(attachmentLabel(a)).toBe("實驗.mp4（影片，1:23，0.0 MB）");
    await expect(saveAttachment(store, "s", { name: "b.mp4", type: "video/mp4", bytes: bytes("x") })).rejects.toThrow(/saveVideoAttachment/);
  });

  it("大檔的寫入與複製：沒有串流寫入時改用一般寫入", async () => {
    const store = new MemoryStore();
    await writeBlob(store, "a/v.mp4", new Blob([bytes("ABC")]));
    await copyFile(store, "a/v.mp4", "b/v.mp4");
    expect(text(await store.readBytes("b/v.mp4"))).toBe("ABC");
  });
});

describe("插入影片的來源", () => {
  const pack = {
    title: "t",
    overview: { title: "總覽" },
    chapters: [{ id: "ch01", title: "第 1 章", sections: [{ id: "s01", title: "一", problems: [] }, { id: "s02", title: "二", problems: [] }] }],
  } as unknown as PackJson;

  it("路徑只能是這個資料夾裡的影片", () => {
    expect(safeMediaPath("media/a.mp4")).toBe("media/a.mp4");
    expect(safeMediaPath("./attachments/b.webm")).toBe("attachments/b.webm");
    expect(safeMediaPath("../x/a.mp4")).toBeNull();
    expect(safeMediaPath("/a.mp4")).toBeNull();
    expect(safeMediaPath("C:/a.mp4")).toBeNull();
    expect(safeMediaPath("media//a.mp4")).toBeNull();
    expect(safeMediaPath("media/a.png")).toBeNull();
  });

  it("電腦的影片檔存進 media/；學習包的影片同一支只複製一次；附件的影片直接引用", async () => {
    const store = new MemoryStore();
    await store.writeBytes("projects/p/pack/ch01/s02/video/video.json", bytes(JSON.stringify({ items: [{ kind: "file", path: "clip.mp4" }, { kind: "online", url: "https://youtu.be/dQw4w9WgXcQ", title: "線上", start: 5 }, { kind: "slides" }] })));
    await store.writeBytes("projects/p/pack/ch01/s02/video/clip.mp4", bytes("PACK"));
    const chat = [{ attachments: [{ id: "x", name: "手機.mp4", kind: "video" as const, mime: "video/mp4", size: 1, path: "attachments/x.mp4" }] }];
    const v = boardVideo({ store, dir: "att", chat: () => chat, pack: { projectId: "p", json: pack, node: "ch01/s02" } });

    const rel = await v.importFile(new File([bytes("MINE")], "我的.mp4", { type: "video/mp4" }));
    expect(rel).toMatch(/^media\/[a-z0-9]+-我的\.mp4$/);
    expect(parseVideoLine(videoLine({ caption: "x", src: rel, online: false }))?.src).toBe(rel);
    expect(mediaFileName("id1", "My clip (1) #2.MP4")).toBe("id1-My-clip-1-2.mp4");
    expect(mediaFileName("id1", "!!!.webm")).toBe("id1.webm");
    expect(mediaFileName("id1", "a\\b.mp4")).toBe("id1-a-b.mp4");
    expect(text(await store.readBytes(`att/${rel}`))).toBe("MINE");
    await expect(v.importFile(new File([bytes("x")], "a.mov"))).rejects.toThrow(/MP4/);

    const choices = await v.packVideos!();
    expect(choices).toEqual([
      { label: "二｜第 1 支：clip.mp4", path: "ch01/s02/video/clip.mp4" },
      { label: "二｜第 2 支：線上", url: "https://youtu.be/dQw4w9WgXcQ", start: 5, end: undefined },
    ]);
    const c1 = await v.importPack!("ch01/s02/video/clip.mp4");
    expect(c1).toBe(copiedMediaPath("projects/p/pack/ch01/s02/video/clip.mp4", 4));
    expect(c1).toMatch(/^media\/c[a-z0-9]+-clip\.mp4$/);
    // 已經在這個資料夾裡的（對話附件）直接引用；跳出資料夾的路徑不算
    expect(await v.localVideo("att/attachments/x.mp4")).toBe("attachments/x.mp4");
    await store.writeBytes("other/attachments/y.mp4", bytes("Y"));
    const y = await v.localVideo("other/attachments/y.mp4");
    expect(y).toMatch(/^media\/c[a-z0-9]+-y\.mp4$/);
    expect(text(await store.readBytes(`att/${y}`))).toBe("Y");
    await expect(v.localVideo("att/notes.txt")).rejects.toThrow(/MP4/);
    // 同一支再插一次：不再複製
    expect(await v.importPack!("ch01/s02/video/clip.mp4")).toBe(c1);
    // 學習包更新、同一個路徑換成新版（Q61）：另存一份新的，原本那份（白板上已經插入的）不動
    await store.writeBytes("projects/p/pack/ch01/s02/video/clip.mp4", bytes("CHANGED"));
    const c2 = await v.importPack!("ch01/s02/video/clip.mp4");
    expect(c2).not.toBe(c1);
    expect(c2).toMatch(/^media\/c[a-z0-9]+-clip\.mp4$/);
    expect(text(await store.readBytes(`att/${c2}`))).toBe("CHANGED");
    expect(text(await store.readBytes(`att/${c1}`))).toBe("PACK");

    expect(v.attachmentVideos!()).toEqual([{ path: "attachments/x.mp4", name: "手機.mp4" }]);
    expect(await v.media("media/none.mp4")).toBeNull();
    expect(await v.media("../att/x.mp4")).toBeNull();
    const m = await v.media(rel);
    expect(m?.url).toMatch(/^blob:/);
    m?.release();
  });

  it("學習包的影片：目前這一講在最前面", async () => {
    const store = new MemoryStore();
    for (const s of ["s01", "s02"]) await store.writeBytes(`projects/p/pack/ch01/${s}/video/video.json`, bytes(JSON.stringify({ items: [{ kind: "file", path: `${s}.mp4` }] })));
    const list = await packVideoChoices(store, "p", pack, "ch01/s02");
    expect(list.map((c) => c.path)).toEqual(["ch01/s02/video/s02.mp4", "ch01/s01/video/s01.mp4"]);
  });

  it("檔名有 # 的影片（「課程 #1.mp4」）：本機檔案、學習包的檔案看完整檔名，不把 # 後面當成網址片段", async () => {
    expect(isVideoFile("課程 #1.mp4")).toBe(true);
    expect(isVideoFile("D:/影片/第#2講.WEBM")).toBe(true);
    expect(isVideoFile("a#b.m4v")).toBe(true);
    expect(isVideoFile("課程 #1.mov")).toBe(false);
    expect(isVideoFile("a.mp4#t=10")).toBe(false);
    expect(isVideoFile("a.mp4.txt")).toBe(false);
    const store = new MemoryStore();
    // video.json 的路徑和 Markdown 連結同一個規則（resolveInside）：檔名裡的 # 寫成 %23
    await store.writeBytes("projects/p/pack/ch01/s02/video/video.json", bytes(JSON.stringify({ items: [{ kind: "file", path: "第 %231 講.mp4" }] })));
    await store.writeBytes("projects/p/pack/ch01/s02/video/第 #1 講.mp4", bytes("PACK"));
    const v = boardVideo({ store, dir: "att", chat: () => [], pack: { projectId: "p", json: pack, node: "ch01/s02" } });
    // 電腦的影片檔（手動選檔、拖放）：存進 media/ 的檔名去掉 #，白板語法認得
    const rel = await v.importFile(new File([bytes("MINE")], "課程 #1.mp4", { type: "video/mp4" }));
    expect(rel).toMatch(/^media\/[a-z0-9]+-課程-1\.mp4$/);
    expect(safeMediaPath(rel)).toBe(rel);
    // 學習包裡的影片：列得出來，也插得進白板（複製進 media/ 的檔名去掉 #）
    const choices = await v.packVideos!();
    expect(choices.map((c) => c.path)).toEqual(["ch01/s02/video/第 #1 講.mp4"]);
    const c = await v.importPack!("ch01/s02/video/第 #1 講.mp4");
    expect(c).toMatch(/^media\/c[a-z0-9]+-第-1-講\.mp4$/);
    expect(text(await store.readBytes(`att/${c}`))).toBe("PACK");
    // 白板語法的路徑照舊：# 後面是時間
    expect(parseVideoLine("![x](media/a.mp4#t=10)")).toMatchObject({ src: "media/a.mp4", start: 10 });
  });
});

describe("匯出白板上的影片", () => {
  const renderer: ExportRenderer = {
    svgToPng: async () => null,
    blockSvg: async () => null,
    videoFrame: async (url, start) => (url.includes("noshot") ? null : bytes(`PNG@${start ?? ""}`)),
  };
  const media = (have: string[]): ExportMedia => ({
    exists: async (rel) => have.includes(rel),
    url: async (rel) => ({ url: `mem:${rel}`, release: () => undefined }),
  });

  it("本機影片：截圖連到 media/ 的影片（帶範圍）；同一支只複製一次；截不到圖用文字；不見了照實說；線上影片換成連結", async () => {
    const md = [
      "![心音 *重點*](media/a.mp4#t=30,45)",
      "![再看一次](media/a.mp4)",
      "![手機](attachments/noshot.mp4#t=,9)",
      "![不見](media/gone.mp4)",
      '![講解](https://www.youtube.com/watch?v=dQw4w9WgXcQ "t=90")',
    ].join("\n");
    const r = await transformNote(md, {}, renderer, media(["media/a.mp4", "attachments/noshot.mp4"]));
    expect(r.text.split("\n")).toEqual([
      "[![🎬 心音 \\*重點\\*（0:30–0:45）](images/video-1.png)](media/a.mp4#t=30,45)",
      "[![🎬 再看一次](images/video-2.png)](media/a.mp4)",
      "[🎬 手機（看到 0:09 為止）](media/noshot.mp4#t=0,9)",
      "🎬 不見（影片檔不見了：media/gone.mp4）",
      "[🎬 講解（從 1:30 開始）](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s)",
    ]);
    // 每支影片記下用到它的行與截圖（複製失敗時改寫成文字）
    expect(r.videos).toEqual([
      {
        from: "media/a.mp4",
        to: "media/a.mp4",
        uses: [
          { line: 0, col: 0, text: "[![🎬 心音 \\*重點\\*（0:30–0:45）](images/video-1.png)](media/a.mp4#t=30,45)", label: "心音 \\*重點\\*（0:30–0:45）", shot: "images/video-1.png" },
          { line: 1, col: 0, text: "[![🎬 再看一次](images/video-2.png)](media/a.mp4)", label: "再看一次", shot: "images/video-2.png" },
        ],
      },
      { from: "attachments/noshot.mp4", to: "media/noshot.mp4", uses: [{ line: 2, col: 0, text: "[🎬 手機（看到 0:09 為止）](media/noshot.mp4#t=0,9)", label: "手機（看到 0:09 為止）", shot: undefined }] },
    ]);
    expect(r.files.map((f) => [f.path, text(f.data)])).toEqual([
      ["images/video-1.png", "PNG@30"],
      ["images/video-2.png", "PNG@"],
    ]);
  });

  it("精簡版也有影片；完整版的影片附件：白板上用到的連到 media/，其他的放 appendix/", async () => {
    const store = new MemoryStore();
    await store.writeBytes("d/media/a.mp4", bytes("A"));
    await store.writeBytes("d/attachments/x.mp4", bytes("X"));
    await store.writeBytes("d/attachments/y.mp4", bytes("Y"));
    const vid = (id: string, name: string) => ({ id, name, kind: "video" as const, mime: "video/mp4", size: 1, path: `attachments/${id}.mp4` });
    const attempt = {
      markdown: "![a](media/a.mp4)\n![x](attachments/x.mp4)",
      figures: {},
      chat: [{ id: "m", role: "user", text: "看", time: "2026-11-19T00:00:00Z", attachments: [vid("x", "實驗.mp4"), vid("y", "另一支.mp4")] }],
      checkpoints: [],
    } as unknown as Attempt;
    const { attemptMedia } = await import("../export/media");
    const item: CollectedAttempt = {
      unit: { session: { kind: "notes", node: "n" }, dirs: ["n"], crumbs: ["n"] },
      meta: { id: "1", name: "第 1 刷", createdAt: "2026-11-19T00:00:00Z" } as AttemptMeta,
      attempt,
      records: [],
      readFile: (rel) => store.readBytes(`d/${rel}`),
      media: attemptMedia(store, "d"),
    };
    const run = async (full: boolean) => {
      const files = new Map<string, string | Uint8Array | Blob>();
      await exportMarkdown({
        pack: { title: "t" },
        items: [item],
        full,
        renderer: { svgToPng: async () => null, blockSvg: async () => null },
        sink: { begin: async (n) => n, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
      });
      return files;
    };
    const lean = await run(false);
    expect([...lean.keys()].sort()).toEqual(["n/第 1 刷/media/a.mp4", "n/第 1 刷/media/x.mp4", "n/第 1 刷/note.md"]);
    expect(await (lean.get("n/第 1 刷/media/x.mp4") as Blob).text()).toBe("X");
    const full = await run(true);
    expect([...full.keys()].filter((k) => k.endsWith(".mp4")).sort()).toEqual(["n/第 1 刷/appendix/另一支.mp4", "n/第 1 刷/media/a.mp4", "n/第 1 刷/media/x.mp4"]);
    const chat = String(full.get("n/第 1 刷/chat.md"));
    expect(chat).toContain("📎 [實驗.mp4](media/x.mp4)");
    expect(chat).toContain("📎 [另一支.mp4](appendix/%E5%8F%A6%E4%B8%80%E6%94%AF.mp4)");
  });
});

describe("AI 插入影片（insert_video）", () => {
  const pack = {
    title: "t",
    overview: { title: "總覽" },
    chapters: [{ id: "ch01", title: "第 1 章", sections: [{ id: "s01", title: "細胞", problems: [] }] }],
  } as unknown as PackJson;

  async function setup(board = "第一段\n第二段") {
    const store = new MemoryStore();
    const v = "projects/p/pack/ch01/s01/video";
    await store.writeBytes(`${v}/video.json`, bytes(JSON.stringify({ items: [{ kind: "file", path: "lecture.mp4", subtitles: "lecture.vtt" }, { kind: "online", url: "https://youtu.be/dQw4w9WgXcQ", title: "導覽", start: 30, end: 60 }, { kind: "slides" }] })));
    await store.writeBytes(`${v}/lecture.vtt`, bytes("WEBVTT\n\n00:01:30.000 --> 00:01:33.000\n粒線體產生能量"));
    await store.writeBytes(`${v}/slides.md`, bytes("# 一\n<!-- 旁白 -->"));
    for (const d of ["overview", "ch01/s01"]) await store.writeBytes(`projects/p/pack/${d}/lecture.md`, bytes("---\ntitle: x\n---\n\n內容"));
    const att = { id: "x", name: "實驗.mp4", kind: "video" as const, mime: "video/mp4", size: 3, path: "attachments/x.mp4", duration: 100 };
    const vfs = new Vfs([courseMount(store, "p", pack, "/course"), thisMount({ store, dir: "s", chat: () => [], assistant: "家教", attachments: () => [att] })], 8000);
    const calls: string[] = [];
    const host = {
      board,
      edits: [] as string[],
      getMarkdown: () => host.board,
      applyAgentEdit(md: string, note: string) {
        host.board = md;
        host.edits.push(note);
      },
      saveFigure: () => undefined,
      getFigure: () => undefined,
      svgToPng: async () => null,
      generateImage: async () => ({ dataUrl: "", width: 1, height: 1 }),
      vfs,
      videoFile: async (storePath: string) => {
        calls.push(storePath);
        return storePath.startsWith("s/") ? storePath.slice(2) : "media/c1-lecture.mp4";
      },
    };
    return { host, calls, vfs };
  }
  const turn = () => ({ mode: "chat" as const, boardEdits: 0, video: true, vfs: true });

  it("學習包的影片檔：複製進 media/，插在指定的行之前（前後留空行）", async () => {
    const { host, calls } = await setup();
    const r = await executeTool("insert_video", { source: "/course/ch01/s01/videos/1.txt", start: "1:30", end: 120, caption: "粒線體", insert_before_line: 2 }, host, turn());
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["projects/p/pack/ch01/s01/video/lecture.mp4"]);
    expect(host.board).toBe("第一段\n\n![粒線體](media/c1-lecture.mp4#t=90,120)\n\n第二段");
    expect(r.summary).toBe("插入影片：粒線體（1:30–2:00）");
    expect(r.content).toContain("最後面");
  });

  it("學習包的線上影片：沒給起訖時沿用學習包的；對話附件的影片直接引用", async () => {
    const { host } = await setup("");
    expect((await executeTool("insert_video", { source: "/course/ch01/s01/videos/2.txt", caption: "導覽", insert_before_line: 1 }, host, turn())).ok).toBe(true);
    expect(host.board).toBe('![導覽](https://youtu.be/dQw4w9WgXcQ "t=30,60")');
    const r = await executeTool("insert_video", { source: "/this/attachments/實驗.mp4", start: 5, caption: "學生的實驗", insert_before_line: 2 }, host, turn());
    expect(r.ok).toBe(true);
    expect(host.board.split("\n").pop()).toBe("![學生的實驗](attachments/x.mp4#t=5)");
  });

  it("線上影片網址；錯誤：不是影片、旁白投影片、時間寫錯、結束在開始之前、超過影片長度", async () => {
    const { host } = await setup("");
    expect((await executeTool("insert_video", { source: "https://vimeo.com/123", start: 10, end: 20, caption: "v", insert_before_line: 1 }, host, turn())).ok).toBe(true);
    const err = async (args: Record<string, unknown>) => (await executeTool("insert_video", { caption: "c", insert_before_line: 1, ...args }, host, turn())).content;
    expect(await err({ source: "https://example.com/page" })).toMatch(/不是影片網址/);
    expect(await err({ source: "/course/ch01/s01/lecture.md" })).toMatch(/不是影片/);
    expect(await err({ source: "/course/ch01/s01/videos/3.txt" })).toMatch(/旁白投影片/);
    expect(await err({ source: "/course/x/videos/9.txt" })).toMatch(/找不到/);
    expect(await err({ source: "/course/ch01/s01/videos/1.txt", start: "一分半" })).toMatch(/秒數/);
    expect(await err({ source: "/course/ch01/s01/videos/1.txt", start: 50, end: 40 })).toMatch(/結束時間要在開始時間之後/);
    expect(await err({ source: "/this/attachments/實驗.mp4", start: 200 })).toMatch(/超過影片長度（1:40）/);
    expect(host.board).toBe('![v](https://vimeo.com/123 "t=10,20")');
  });

  it("只在可以改白板、而且能插入影片時提供；列檔時註明是影片", async () => {
    const { host, vfs } = await setup("a");
    const r = await executeTool("insert_video", { source: "https://vimeo.com/1", caption: "v", insert_before_line: 1 }, host, { mode: "hint", boardEdits: 0, video: true });
    expect(r.ok).toBe(false);
    expect(toolsForMode("chat", { video: false }).map((t) => t.function.name)).not.toContain("insert_video");
    expect(toolsForMode("feynman", { video: true }).map((t) => t.function.name)).not.toContain("insert_video");
    expect(toolsForMode("chat", { video: true }).map((t) => t.function.name)).toContain("insert_video");
    const list = (await vfs.list({ path: "/", pattern: "*" })).content;
    expect(list).toContain("/this/attachments/實驗.mp4　實驗.mp4（影片，1:40，0.0 MB）（影片，可以用 view_video 看、insert_video 插入白板）");
    expect(list).toMatch(/videos\/1\.txt　lecture\.mp4 的字幕[^\n]*影片，可以用 view_video 看、insert_video 插入白板/);
    expect(list).toMatch(/videos\/2\.txt[^\n]*線上影片，可以用 insert_video 插入白板/);
    expect(list).not.toMatch(/videos\/3\.txt[^\n]*insert_video/);
    expect((await vfs.read({ path: "/this/attachments/實驗.mp4" })).content).toMatch(/是影片.*insert_video/);
  });
});

describe("AI 看影片（view_video）", () => {
  it("看哪一段、截哪幾張：沒給結束看 60 秒、不超過影片長度；每張至少隔 1 秒、最多 12 張", () => {
    expect(segmentOf(30, undefined, 200)).toEqual({ start: 30, end: 90 });
    expect(segmentOf(170, undefined, 200)).toEqual({ start: 170, end: 200 });
    expect(segmentOf(250, 260, 200)).toEqual({ start: 199.9, end: 200 });
    expect(frameTimes(0, 60, 6)).toEqual([5, 15, 25, 35, 45, 55]);
    expect(frameTimes(10, 13, 8)).toEqual([10.5, 11.5, 12.5]);
    expect(frameTimes(0, 600, 50)).toHaveLength(12);
  });

  it("字幕裡這一段的行（含開始前幾秒的那一句）；沒有時間標記回傳 null", () => {
    const t = "標題\n[0:58] 前一句\n[1:05] 第一句\n[1:40] 第二句\n[第 3 頁 2:10] 投影片\n[3:00] 之後";
    expect(timedLines(t, 60, 130)).toEqual(["[0:58] 前一句", "[1:05] 第一句", "[1:40] 第二句", "[第 3 頁 2:10] 投影片"]);
    expect(timedLines("沒有時間", 0, 10)).toBeNull();
    expect(timedLines(t, 500, 600)).toEqual([]);
  });

  async function setup(result: Partial<VideoViewResult> = {}) {
    const store = new MemoryStore();
    const v = "projects/p/pack/ch01/s01/video";
    await store.writeBytes(`${v}/video.json`, bytes(JSON.stringify({ items: [{ kind: "file", path: "lecture.mp4", subtitles: "lecture.vtt" }, { kind: "online", url: "https://youtu.be/dQw4w9WgXcQ", title: "導覽" }, { kind: "slides" }] })));
    await store.writeBytes(`${v}/lecture.vtt`, bytes("WEBVTT\n\n00:01:30.000 --> 00:01:33.000\n粒線體產生能量\n\n00:05:00.000 --> 00:05:03.000\n後面的話"));
    await store.writeBytes(`${v}/slides.md`, bytes("# 一\n<!-- 旁白 -->"));
    const pack = { title: "t", overview: { title: "總覽" }, chapters: [{ id: "ch01", title: "第 1 章", sections: [{ id: "s01", title: "細胞", problems: [] }] }] } as unknown as PackJson;
    const att = { id: "x", name: "實驗.mp4", kind: "video" as const, mime: "video/mp4", size: 3, path: "attachments/x.mp4", duration: 100 };
    const vfs = new Vfs([courseMount(store, "p", pack, "/course"), thisMount({ store, dir: "s", chat: () => [], assistant: "家教", attachments: () => [att] })], 8000);
    const reqs: VideoViewRequest[] = [];
    const host = {
      getMarkdown: () => "",
      applyAgentEdit: () => undefined,
      saveFigure: () => undefined,
      getFigure: () => undefined,
      svgToPng: async () => null,
      generateImage: async () => ({ dataUrl: "", width: 1, height: 1 }),
      vfs,
      boardVideoPath: (rel: string) => (rel.startsWith("media/") ? `s/${rel}` : null),
      viewVideo: async (req: VideoViewRequest): Promise<VideoViewResult> => {
        reqs.push(req);
        if (req.store.includes("broken")) throw new Error("格式不支援");
        const end = req.end ?? req.start + 60;
        return { duration: 400, start: req.start, end, frames: [{ time: req.start + 1, dataUrl: "data:image/jpeg;base64,AA" }, { time: req.start + 2, dataUrl: "data:image/jpeg;base64,BB" }], notes: [], ...result };
      },
    };
    return { host, reqs };
  }
  const turn = (mode: "chat" | "hint" = "chat") => ({ mode, boardEdits: 0, viewVideo: true, vfs: true, modelVideo: true });

  it("學習包的影片：附上畫面與這一段的字幕（不用語音辨識）", async () => {
    const { host, reqs } = await setup();
    const r = await executeTool("view_video", { source: "/course/ch01/s01/videos/1.txt", start: "1:25", end: "2:00", frames: 4 }, host, turn("hint"));
    expect(r.ok).toBe(true);
    expect(reqs[0]).toMatchObject({ store: "projects/p/pack/ch01/s01/video/lecture.mp4", start: 85, end: 120, frames: 4, modelVideo: true });
    // 看的是「這一段」有沒有字幕：1:30 有，5:00 之後的 6:00–7:00 沒有（那一段要轉語音）
    expect(reqs[0].hasText?.(85, 120)).toBe(true);
    expect(reqs[0].hasText?.(360, 420)).toBe(false);
    expect(r.content).toContain("看 1:25–2:00（全長 6:40）");
    expect(r.content).toContain("附上 2 張畫面（1:26、1:27）");
    expect(r.content).toContain("【這一段的字幕】\n[1:30] 粒線體產生能量");
    expect(r.content).not.toContain("後面的話");
    expect(r.images?.map((i) => i.label)).toEqual(["/course/ch01/s01/videos/1.txt 1:26", "/course/ch01/s01/videos/1.txt 1:27"]);
    expect(r.summary).toBe("看影片 /course/ch01/s01/videos/1.txt（1:25–2:00，2 張畫面）");
  });

  it("附件、白板上的影片：沒有字幕就附上語音辨識；直接看影片時附上整支影片", async () => {
    const { host, reqs } = await setup({ transcript: "我在做實驗", notes: ["語音辨識只轉了前 5 分鐘"] });
    const a = await executeTool("view_video", { source: "/this/attachments/實驗.mp4" }, host, turn());
    expect(reqs[0]).toMatchObject({ store: "s/attachments/x.mp4", start: 0 });
    expect(reqs[0].hasText).toBeUndefined();
    expect(a.content).toContain("【這一段的語音辨識（AI 轉的，可能有錯字）】\n我在做實驗");
    expect(a.content).toContain("（語音辨識只轉了前 5 分鐘）");
    const b = await executeTool("view_video", { source: "media/m.mp4", start: 10 }, host, turn());
    expect(reqs[1]).toMatchObject({ store: "s/media/m.mp4", start: 10, end: undefined });
    expect(b.ok).toBe(true);
    const { host: h2 } = await setup({ frames: [], video: "data:video/mp4;base64,AAAA" });
    const c = await executeTool("view_video", { source: "media/m.mp4", start: 10, end: 20 }, h2, turn());
    expect(c.videos).toEqual([{ label: "media/m.mp4（請看 0:10–0:20）", dataUrl: "data:video/mp4;base64,AAAA" }]);
    expect(c.images).toBeUndefined();
    expect(c.content).toContain("整支影片附在後面");
  });

  it("線上影片只有文字；旁白投影片、不是影片、讀不到、時間錯：照實說", async () => {
    const { host } = await setup();
    const online = await executeTool("view_video", { source: "/course/ch01/s01/videos/2.txt" }, host, turn());
    expect(online.ok).toBe(true);
    expect(online.content).toMatch(/App 拿不到畫面[\s\S]*\[線上影片\] 導覽/);
    expect((await executeTool("view_video", { source: "https://youtu.be/dQw4w9WgXcQ" }, host, turn())).content).toContain("導覽");
    const err = async (args: Record<string, unknown>) => (await executeTool("view_video", args, host, turn())).content;
    expect(await err({ source: "/course/ch01/s01/videos/3.txt" })).toMatch(/旁白投影片.*read/);
    expect(await err({ source: "/course/ch01/s01/lecture.md" })).toMatch(/不是影片/);
    expect(await err({ source: "attachments/../x.mp4" })).toMatch(/不是白板上的影片路徑/);
    expect(await err({ source: "media/broken.mp4" })).toMatch(/沒辦法讀這支影片：格式不支援/);
    expect(await err({ source: "/this/attachments/實驗.mp4", start: 120 })).toMatch(/超過影片長度/);
    expect(await err({ source: "media/m.mp4", start: 30, end: 20 })).toMatch(/結束時間要在開始時間之後/);
  });

  it("唯讀模式也能看；沒有影片功能時不提供", () => {
    expect(toolsForMode("hint", { viewVideo: true }).map((t) => t.function.name)).toContain("view_video");
    expect(toolsForMode("feynman", { viewVideo: true }).map((t) => t.function.name)).toContain("view_video");
    expect(toolsForMode("chat", {}).map((t) => t.function.name)).not.toContain("view_video");
  });
});
