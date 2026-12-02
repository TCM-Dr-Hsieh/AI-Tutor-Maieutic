// @vitest-environment jsdom
/**
 * 桌面版加強第 1～3 階段的審查（2026-11-20）：每一條對應回歸測試。
 * 語意搜尋（撤回同意、更新學習包、換服務）在 agent/semantic.test.ts；分批摘要、壞掉的 summary.json 在 agent/memory.test.ts；
 * 同一輪修剪保留同一步的圖片在 agent/context.test.ts。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoDialog, { type PackVideoChoice, type WhiteboardVideo } from "../components/VideoDialog";
import { isOnlineVideoUrl, parseClock, parseVideoLine, rangeText, timeText, type VideoRef } from "../figure/video";
import { captureFrames } from "../figure/videoFrames";
import { attachmentFileNames } from "../attach/agent";
import type { Attachment } from "../attach/types";
import { executeTool } from "../agent/tools";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import { attemptMedia } from "../export/media";
import type { ExportSink } from "../export/sinks";
import { MemoryStore } from "../storage/memory";
import type { Attempt, AttemptMeta } from "../session/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
});

async function click(el: Element) {
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

/** React 的受控輸入：用原生 setter 改值再送 input 事件 */
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const fields = () => [...document.querySelectorAll<HTMLInputElement>(".video-fields input")];
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(label))!;

function source(over: Partial<WhiteboardVideo> = {}): WhiteboardVideo {
  return { media: async () => null, importFile: async () => "media/x.mp4", ...over };
}

// ---------------------------------------------------------------------------
// #7 影片視窗：時間到 0.1 秒、切換學習包影片時換掉自動帶入的值
// ---------------------------------------------------------------------------

describe("#7 影片視窗", () => {
  it("只改說明再存檔：12.6–20.4 秒不會變成 12–20 秒", async () => {
    const saved: VideoRef[] = [];
    const initial: VideoRef = { caption: "心音", src: "media/a.mp4", online: false, start: 12.6, end: 20.4 };
    await act(async () => root!.render(createElement(VideoDialog, { source: source(), initial, onSave: (r) => void saved.push(r), onClose: () => undefined })));
    expect(fields().map((f) => f.value)).toEqual(["心音", "0:12.6", "0:20.4"]);
    await type(fields()[0], "心音（改）");
    await click(button("完成並存檔"));
    expect(saved).toEqual([{ caption: "心音（改）", src: "media/a.mp4", online: false, start: 12.6, end: 20.4 }]);
  });

  it("學習包的影片：先選 A 再選 B，B 換掉 A 自動帶入的說明與起訖；自己改過的不動", async () => {
    const choices: PackVideoChoice[] = [
      { label: "A 講解", url: "https://vimeo.com/1", start: 5, end: 10 },
      { label: "B 示範", url: "https://vimeo.com/2" },
    ];
    await act(async () => root!.render(createElement(VideoDialog, { source: source({ packVideos: async () => choices }), onSave: () => undefined, onClose: () => undefined })));
    await click(button("這一講的影片"));
    const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[name="pack-video"]')];
    await click(radios()[0]);
    expect(fields().map((f) => f.value)).toEqual(["A 講解", "0:05", "0:10"]);
    await click(radios()[1]);
    expect(fields().map((f) => f.value)).toEqual(["B 示範", "", ""]);
    await type(fields()[0], "我自己寫的說明");
    await click(radios()[0]);
    expect(fields().map((f) => f.value)).toEqual(["我自己寫的說明", "0:05", "0:10"]);
  });

  it("選電腦裡的影片檔：檔名有 #（「課程 #1.mp4」）照樣收（2026-11-29 複查：# 後面不能當成網址片段切掉）", async () => {
    const created = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    await act(async () => root!.render(createElement(VideoDialog, { source: source(), onSave: () => undefined, onClose: () => undefined })));
    const pick = async (name: string) => {
      const input = document.querySelector<HTMLInputElement>('.video-pick input[type="file"]')!;
      Object.defineProperty(input, "files", { value: [new File(["x"], name, { type: "video/mp4" })], configurable: true });
      await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    };
    await pick("課程 #1.mp4");
    expect(document.querySelector(".warn")).toBeNull();
    expect(document.querySelector(".video-pick")?.textContent).toContain("課程 #1.mp4（");
    expect(created).toHaveBeenCalled();
    await pick("課程 #1.mov");
    expect(document.querySelector(".warn")?.textContent).toContain("不是 App 能播放的影片");
  });

  it("時間的寫法：整秒 1:30，有小數 1:30.5；讀得回來", () => {
    expect([timeText(90), timeText(90.5), timeText(12.64), timeText(3723.1)]).toEqual(["1:30", "1:30.5", "0:12.6", "1:02:03.1"]);
    expect([parseClock("1:30.5"), parseClock("0:12.6"), parseClock("1:02:03.1")]).toEqual([90.5, 12.6, 3723.1]);
    expect(rangeText(12.6, 20.4)).toBe("0:12.6–0:20.4");
  });
});

// ---------------------------------------------------------------------------
// #8 帶 #t= 的直接影音網址
// ---------------------------------------------------------------------------

describe("#8 直接的影音檔網址", () => {
  it("網址已經帶了 #t= 也是影音檔，可以插入白板", () => {
    expect(isOnlineVideoUrl("https://cdn.example.com/lecture.mp4#t=15")).toBe(true);
    expect(isOnlineVideoUrl("https://cdn.example.com/lecture.mp4")).toBe(true);
    expect(isOnlineVideoUrl("https://example.com/page#t=15")).toBe(false);
    expect(parseVideoLine('![講解](https://cdn.example.com/lecture.mp4#t=15 "t=20,30")')?.online).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #10 截圖時按了停止
// ---------------------------------------------------------------------------

describe("#10 截圖等影片載入時按了停止", () => {
  it("立刻停下（不等 15 秒逾時）", async () => {
    const stop = new AbortController();
    const t0 = Date.now();
    const job = captureFrames("blob:never-loads", [1], { signal: stop.signal, timeoutMs: 15_000 });
    setTimeout(() => stop.abort(), 20);
    await expect(job).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(2000);
    // 已經停止的不開始
    await expect(captureFrames("blob:x", [1], { signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});

// ---------------------------------------------------------------------------
// P3 view_video 的起點寫錯
// ---------------------------------------------------------------------------

describe("P3 view_video 的起點寫錯時照實說", () => {
  it("1:30.5 可以用；寫錯的不會當成 0 秒", async () => {
    const reqs: Array<{ start: number }> = [];
    const h = {
      getMarkdown: () => "",
      applyAgentEdit: () => undefined,
      saveFigure: () => undefined,
      getFigure: () => undefined,
      svgToPng: async () => null,
      generateImage: async () => ({ dataUrl: "", width: 1, height: 1 }),
      boardVideoPath: (rel: string) => `s/${rel}`,
      viewVideo: async (req: { start: number; end?: number }) => (reqs.push(req), { duration: 300, start: req.start, end: req.start + 10, frames: [], notes: [] }),
    };
    const turn = { mode: "chat" as const, boardEdits: 0, viewVideo: true };
    expect((await executeTool("view_video", { source: "media/a.mp4", start: "1:30.5" }, h, turn)).ok).toBe(true);
    expect(reqs[0].start).toBe(90.5);
    const bad = await executeTool("view_video", { source: "media/a.mp4", start: "一分半" }, h, turn);
    expect(bad.ok).toBe(false);
    expect(bad.content).toMatch(/秒數/);
    expect(reqs).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// #11 影片複製失敗時，匯出照實說
// ---------------------------------------------------------------------------

describe("#11 影片複製失敗", () => {
  it("筆記那一行改成文字說明、不放截圖；完成時列出來", async () => {
    const store = new MemoryStore();
    await store.writeBytes("d/media/a.mp4", new TextEncoder().encode("A"));
    await store.writeBytes("d/media/b.mp4", new TextEncoder().encode("B"));
    const item: CollectedAttempt = {
      unit: { session: { kind: "notes", node: "n" }, dirs: ["n"], crumbs: ["n"] },
      meta: { id: "1", name: "第 1 刷", createdAt: "2026-11-20T00:00:00Z" } as AttemptMeta,
      attempt: { markdown: "![心音](media/a.mp4#t=1,2)\n![正常](media/b.mp4)", figures: {}, chat: [], checkpoints: [] } as unknown as Attempt,
      records: [],
      media: attemptMedia(store, "d"),
    };
    const files = new Map<string, unknown>();
    const sink: ExportSink = {
      begin: async (n) => n,
      write: async (p, d) => {
        if (p.endsWith(".assets/a.mp4")) throw new Error("磁碟空間不足");
        files.set(p, d);
      },
      finish: async () => ({ location: "mem" }),
    };
    const r = await exportMarkdown({
      pack: { title: "t" },
      items: [item],
      full: false,
      sink,
      renderer: { svgToPng: async () => null, blockSvg: async () => null, videoFrame: async () => new Uint8Array([1]) },
    });
    const note = String(files.get("n/第 1 刷.md")).split("\n");
    expect(note[0]).toBe("🎬 心音（0:01–0:02）（影片沒有匯出：磁碟空間不足）");
    expect(note[1]).toBe("[![🎬 正常](第%201%20刷.assets/video-2.png)](第%201%20刷.assets/b.mp4)");
    expect([...files.keys()].sort()).toEqual(["n/第 1 刷.assets/b.mp4", "n/第 1 刷.assets/video-2.png", "n/第 1 刷.md"]);
    expect(r.warnings).toEqual(["n/第 1 刷：影片 a.mp4 沒有匯出（磁碟空間不足；筆記裡改成文字說明）"]);
  });
});

// ---------------------------------------------------------------------------
// P3 桌面版寫入或複製失敗時刪掉暫存檔
// ---------------------------------------------------------------------------

describe("P3 桌面版的暫存檔", () => {
  it("寫入、串流寫入、複製失敗時刪掉 .tmp-*；成功時改名", async () => {
    const removed: string[] = [];
    const renamed: string[] = [];
    let fail = true;
    vi.doMock("@tauri-apps/plugin-fs", () => ({
      BaseDirectory: { AppData: 1 },
      exists: async () => true,
      mkdir: async () => undefined,
      readDir: async () => [],
      readFile: async () => new Uint8Array(),
      stat: async () => ({ size: 0 }),
      remove: async (p: string) => void removed.push(p),
      rename: async (from: string) => void renamed.push(from),
      writeFile: async () => {
        if (fail) throw new Error("磁碟空間不足");
      },
      copyFile: async () => {
        if (fail) throw new Error("磁碟空間不足");
      },
    }));
    vi.resetModules();
    const { TauriStore } = await import("../storage/tauri");
    const s = new TauriStore();
    await expect(s.writeBytes("a/x.json", new Uint8Array([1]))).rejects.toThrow("磁碟空間不足");
    // jsdom 的 Blob 沒有 stream()；寫入是假的，給一個有 stream 的物件就好
    await expect(s.writeBlob("a/v.mp4", { stream: () => null } as unknown as Blob)).rejects.toThrow("磁碟空間不足");
    await expect(s.copy("a/v.mp4", "b/v.mp4")).rejects.toThrow("磁碟空間不足");
    expect(removed).toHaveLength(3);
    expect(removed.every((p) => /\.tmp-[a-z0-9]+$/.test(p))).toBe(true);
    expect(renamed).toEqual([]);
    fail = false;
    await s.writeBytes("a/x.json", new Uint8Array([1]));
    expect(renamed).toHaveLength(1);
    expect(removed).toHaveLength(3);
    vi.doUnmock("@tauri-apps/plugin-fs");
  });
});

// ---------------------------------------------------------------------------
// P3 附件自動改名不會和別的附件撞名
// ---------------------------------------------------------------------------

describe("P3 附件的虛擬檔名", () => {
  it("已經有 lecture（2）.mp4 時，第二個 lecture.mp4 變成 lecture（3）.mp4；不分大小寫", () => {
    const a = (id: string, name: string) => ({ id, name }) as Attachment;
    const names = attachmentFileNames([a("1", "lecture（2）.mp4"), a("2", "lecture.mp4"), a("3", "lecture.mp4"), a("4", "Lecture.MP4")]);
    expect([...names.values()]).toEqual(["lecture（2）.mp4", "lecture.mp4", "lecture（3）.mp4", "Lecture（4）.MP4"]);
    expect(new Set(names.values()).size).toBe(4);
  });
});
