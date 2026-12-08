/**
 * 直接看影片（SPEC §9.2，2026-12-09 使用者定案）：選了就送；一次最多 60 秒；整支 60 秒、20 MB 以內送原檔，
 * 更長的錄下要看的那一段（長邊 640、每秒 2 格、保留聲音）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../figure/videoFrames", () => ({
  captureFrames: vi.fn(async (_url: string, times: number[] | ((d: number) => number[])) => {
    const duration = (globalThis as { __duration?: number }).__duration ?? 300;
    const list = typeof times === "function" ? times(duration) : times;
    return { duration, frames: list.map((t) => ({ time: t, dataUrl: "data:image/jpeg;base64,RlI=" })) };
  }),
}));

import { MemoryStore } from "../storage/memory";
import { NATIVE_CLIP_SECONDS, NATIVE_VIDEO_MAX_BYTES, videoViewer } from "./videoView";

async function setup(duration: number, size = 1000) {
  (globalThis as { __duration?: number }).__duration = duration;
  const store = new MemoryStore();
  await store.writeBytes("s/media/a.mp4", new Uint8Array([1, 2, 3]));
  Object.assign(store, { fileUrl: async () => "blob:video", size: async () => size });
  return store;
}

describe("直接看影片：一次最多 60 秒", () => {
  afterEach(() => vi.clearAllMocks());

  it("整支 60 秒、20 MB 以內：送原檔（不錄）", async () => {
    const store = await setup(50);
    const record = vi.fn();
    const r = await videoViewer({ store, native: true, record })({ store: "s/media/a.mp4", start: 10, end: 30, frames: 4, modelVideo: true });
    expect(record).not.toHaveBeenCalled();
    expect(r.video?.startsWith("data:video/mp4;base64,")).toBe(true);
    expect(r.videoKind).toBe("whole");
    expect([r.start, r.end]).toEqual([10, 30]);
  });

  it("比較長的影片：錄下要看的那一段；超過 60 秒只錄前 60 秒並註明；顯示進度", async () => {
    const store = await setup(300);
    const record = vi.fn(async () => ({ blob: new Blob([new Uint8Array(2000)], { type: "video/webm" }), audio: true }));
    const progress = vi.fn();
    const r = await videoViewer({ store, native: true, record, progress })({ store: "s/media/a.mp4", start: 90, end: 210, frames: 4, modelVideo: true });
    expect(NATIVE_CLIP_SECONDS).toBe(60);
    expect(record).toHaveBeenCalledWith("blob:video", 90, 150, undefined);
    expect(r.video?.startsWith("data:video/webm;base64,")).toBe(true);
    expect(r.videoKind).toBe("clip");
    expect([r.start, r.end]).toEqual([90, 150]);
    expect(r.notes.join("；")).toContain("一次最多 60 秒");
    expect(progress).toHaveBeenCalledWith("正在錄下影片 1:30–2:30（約 60 秒）");
    expect(progress).toHaveBeenLastCalledWith(null);
    expect(r.clipAudio).toBe(true);
    expect(r.transcript).toBeUndefined();
  });

  it("只錄到畫面（聲音沒錄到）：照實說；這一段沒有字幕時改用語音辨識，有字幕時不用（第二次外部複查 P3）", async () => {
    const store = await setup(300);
    const record = async () => ({ blob: new Blob([new Uint8Array(10)], { type: "video/webm" }), audio: false });
    const transcribe = vi.fn(async () => "這一段在講光合作用");
    // 語音辨識用到的音軌切段在 node 裡沒有 Web Audio：換成固定的結果
    const audioMod = await import("../figure/videoAudio");
    const seg = vi.spyOn(audioMod, "segmentWav").mockResolvedValue(new Uint8Array([1]));
    try {
      const noSubs = await videoViewer({ store, native: true, record, transcribe })({ store: "s/media/a.mp4", start: 90, end: 120, frames: 4, modelVideo: true });
      expect(noSubs.video).toBeDefined();
      expect(noSubs.clipAudio).toBe(false);
      expect(noSubs.notes.join("；")).toContain("這一段只錄到畫面，沒有錄到聲音");
      expect(noSubs.transcript).toBe("這一段在講光合作用");
      expect(transcribe).toHaveBeenCalledTimes(1);
      const subs = await videoViewer({ store, native: true, record, transcribe })({ store: "s/media/a.mp4", start: 90, end: 120, frames: 4, modelVideo: true, hasText: () => true });
      expect(subs.transcript).toBeUndefined();
      expect(transcribe).toHaveBeenCalledTimes(1);
    } finally {
      seg.mockRestore();
    }
  });

  it("只錄到畫面、補做語音辨識時取不出聲音：保留錄好的影片並說明；截圖也一樣；按了停止才停下（第三次外部複查 P3）", async () => {
    const store = await setup(300);
    const record = async () => ({ blob: new Blob([new Uint8Array(10)], { type: "video/webm" }), audio: false });
    const transcribe = vi.fn(async () => "不應該送出");
    const audioMod = await import("../figure/videoAudio");
    const seg = vi.spyOn(audioMod, "segmentWav").mockRejectedValue(new Error("沒有 Web Audio"));
    try {
      const clip = await videoViewer({ store, native: true, record, transcribe })({ store: "s/media/a.mp4", start: 90, end: 120, frames: 4, modelVideo: true });
      expect(clip.video).toBeDefined();
      expect(clip.notes.join("；")).toContain("取不出這一段的聲音，沒辦法轉語音（沒有 Web Audio）");
      expect(transcribe).not.toHaveBeenCalled();
      const shots = await videoViewer({ store, native: false, transcribe })({ store: "s/media/a.mp4", start: 90, end: 120, frames: 4, modelVideo: false });
      expect(shots.frames.length).toBeGreaterThan(0);
      expect(shots.notes.join("；")).toContain("取不出這一段的聲音");
      const stop = new AbortController();
      seg.mockImplementation(async () => {
        stop.abort();
        throw new DOMException("已停止", "AbortError");
      });
      await expect(videoViewer({ store, native: true, record, transcribe, signal: stop.signal })({ store: "s/media/a.mp4", start: 90, end: 120, frames: 4, modelVideo: true })).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      seg.mockRestore();
    }
  });

  it("補做語音辨識時查不到原檔大小：一樣保留錄好的影片、截圖並說明（第四次外部複查 P3）", async () => {
    const store = await setup(300);
    Object.assign(store, { size: async () => Promise.reject(new Error("讀不到檔案大小")) });
    const record = async () => ({ blob: new Blob([new Uint8Array(10)], { type: "video/webm" }), audio: false });
    const transcribe = vi.fn(async () => "不應該送出");
    const clip = await videoViewer({ store, native: true, record, transcribe })({ store: "s/media/a.mp4", start: 90, end: 120, frames: 4, modelVideo: true });
    expect(clip.video).toBeDefined();
    expect(clip.notes.join("；")).toContain("取不出這一段的聲音，沒辦法轉語音（讀不到檔案大小）");
    const shots = await videoViewer({ store, native: false, transcribe })({ store: "s/media/a.mp4", start: 90, end: 120, frames: 4, modelVideo: false });
    expect(shots.frames.length).toBeGreaterThan(0);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("短影片但檔案超過 20 MB：一樣錄下那一段（不送原檔）", async () => {
    const store = await setup(50, NATIVE_VIDEO_MAX_BYTES + 1);
    const record = vi.fn(async () => ({ blob: new Blob([new Uint8Array(10)], { type: "video/webm" }), audio: true }));
    const r = await videoViewer({ store, native: true, record })({ store: "s/media/a.mp4", start: 0, frames: 4, modelVideo: true });
    expect(record).toHaveBeenCalledWith("blob:video", 0, 50, undefined);
    expect(r.videoKind).toBe("clip");
  });

  it("錄不下來、錄好超過 20 MB：改用截圖並說明原因", async () => {
    const store = await setup(300);
    const broken = await videoViewer({ store, native: true, record: async () => Promise.reject(new Error("沒有 MediaRecorder")) })({ store: "s/media/a.mp4", start: 0, end: 30, frames: 4, modelVideo: true });
    expect(broken.video).toBeUndefined();
    expect(broken.frames.length).toBeGreaterThan(0);
    expect(broken.notes.join("；")).toContain("錄不下這一段（沒有 MediaRecorder）");
    const huge = await videoViewer({ store, native: true, record: async () => ({ blob: new Blob([new Uint8Array(NATIVE_VIDEO_MAX_BYTES + 1)]), audio: true }) })({ store: "s/media/a.mp4", start: 0, end: 30, frames: 4, modelVideo: true });
    expect(huge.video).toBeUndefined();
    expect(huge.notes.join("；")).toContain("超過 20 MB");
  });

  it("錄影時媒體自己丟出 AbortError（沒有按停止）：照錄不下來處理、改用截圖（子 agent 複查 P3）", async () => {
    const store = await setup(300);
    const r = await videoViewer({ store, native: true, record: async () => Promise.reject(new DOMException("播放被中斷", "AbortError")) })({ store: "s/media/a.mp4", start: 0, end: 30, frames: 4, modelVideo: true });
    expect(r.video).toBeUndefined();
    expect(r.frames.length).toBeGreaterThan(0);
    expect(r.notes.join("；")).toContain("錄不下這一段（播放被中斷）");
  });

  it("模型不能直接看影片（清單明確寫了、或被拒過）：截圖並說明", async () => {
    const store = await setup(300);
    const record = vi.fn();
    const r = await videoViewer({ store, native: true, record })({ store: "s/media/a.mp4", start: 0, end: 30, frames: 4, modelVideo: false });
    expect(record).not.toHaveBeenCalled();
    expect(r.notes.join("；")).toContain("這個模型不能直接看影片，改用截圖");
  });

  it("錄的時候按停止：丟出 AbortError，進度清掉", async () => {
    const store = await setup(300);
    const stop = new AbortController();
    const progress = vi.fn();
    const record = vi.fn(async () => {
      stop.abort();
      throw new DOMException("已停止", "AbortError");
    });
    await expect(videoViewer({ store, native: true, record, progress, signal: stop.signal })({ store: "s/media/a.mp4", start: 0, end: 30, frames: 4, modelVideo: true })).rejects.toMatchObject({ name: "AbortError" });
    expect(progress).toHaveBeenLastCalledWith(null);
  });
});

describe("工具結果與接線", () => {
  it("view_video：寫明附上的是整支影片還是錄下來的這一段", async () => {
    const { executeTool } = await import("../agent/tools");
    const host = (videoKind: "whole" | "clip", clipAudio?: boolean) =>
      ({
        getMarkdown: () => "",
        boardVideoPath: () => "s/media/a.mp4",
        viewVideo: async () => ({ duration: 300, start: 90, end: 150, frames: [], video: "data:video/webm;base64,QQ==", videoKind, ...(clipAudio === undefined ? {} : { clipAudio }), notes: [] }),
      }) as unknown as Parameters<typeof executeTool>[2];
    const turn = { mode: "chat" as const, boardEdits: 0, viewVideo: true, modelVideo: true };
    const clip = await executeTool("view_video", { source: "media/a.mp4", start: 90, end: 150 }, host("clip"), turn);
    expect(clip.content).toContain("錄下來的 1:30–2:30 這一段");
    expect(clip.content).toContain("影片裡的 0:00 是原片的 1:30");
    expect(clip.content).not.toContain("，有聲音");
    expect(clip.content).toContain("原片有聲音就有錄");
    // 只錄到畫面：工具照實說（第二次外部複查 P3）
    const silent = await executeTool("view_video", { source: "media/a.mp4", start: 90, end: 150 }, host("clip", false), turn);
    expect(silent.content).toContain("只錄到畫面、沒有錄到聲音");
    expect(silent.content).not.toContain("原片有聲音就有錄");
    expect(clip.videos?.[0].dataUrl).toBe("data:video/webm;base64,QQ==");
    expect(clip.summary).toContain("錄下的影片");
    const whole = await executeTool("view_video", { source: "media/a.mp4", start: 90, end: 150 }, host("whole"), turn);
    expect(whole.content).toContain("整支影片附在後面");
    expect(whole.summary).toContain("整支影片");
  });

  it("家教、總導師：錄影的進度顯示在步驟紀錄（setToolProgress）", async () => {
    const { readFileSync } = await import("node:fs");
    for (const p of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"])
      expect(readFileSync(p, "utf8")).toMatch(/videoViewer\(\{ store, native: a\.settings\.videoInput === "native", transcribe: videoAsr\(a\), signal: llm\.signal, progress: \(label\) => setToolProgress\(label\) \}\)/);
  });
});
