// @vitest-environment jsdom
/**
 * 錄下影片的一段（figure/videoClip.ts，SPEC §9.2）：用假的 <video>、canvas、MediaRecorder、Web Audio 測流程：
 * 錄好回傳 WebM、資源都釋放；Web Audio 接不上時靜音；停止時立刻停下（包括等聲音開始的時候）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIP_FPS, CLIP_LATE_MS, CLIP_MAX_SIDE, recordClip } from "./videoClip";

type FakeTrack = { kind: string; stopped: boolean; stop(): void };
const track = (kind: string): FakeTrack => ({ kind, stopped: false, stop() { this.stopped = true; } });

let recorders: FakeRecorder[] = [];
let contexts: FakeAudio[] = [];
let videos: HTMLVideoElement[] = [];
let canvasTracks: FakeTrack[] = [];
let audioMode: "ok" | "throws" | "hang" = "ok";
/** 播放會不會前進（false：卡在開頭）；playHangs：play() 一直不回來 */
let playAdvances = true;
let playHangs = false;
/** 照真的時間播放（假時鐘）：play() 晚 playDelayMs 才回來；播了 stall.at 毫秒之後卡住 stall.for 毫秒 */
let realtime = false;
let playDelayMs = 0;
let stall = { at: Infinity, for: 0 };
/** 播放時每 250 毫秒發一次 timeupdate（媒體事件，不受背景計時器節流） */
let timeupdates = false;
/** 能不能錄 WebM；stopHangs：stop() 之後 onstop 一直不來 */
let webm = true;
let stopHangs = false;
let captureFps: number | undefined;
let canvasSize: number[] = [];

class FakeRecorder {
  static isTypeSupported = (t: string) => webm && t === "video/webm;codecs=vp8,opus";
  state = "inactive";
  startedAt = -1;
  stoppedAt = -1;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    readonly stream: { tracks: FakeTrack[] },
    readonly opts: Record<string, unknown>,
  ) {
    recorders.push(this);
  }
  start() {
    this.state = "recording";
    this.startedAt = Date.now();
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.stoppedAt = Date.now();
    if (stopHangs) return;
    this.ondataavailable?.({ data: new Blob([new Uint8Array(100)], { type: "video/webm" }) });
    this.onstop?.();
  }
}

class FakeAudio {
  closed = false;
  connected = false;
  constructor() {
    if (audioMode === "throws") throw new Error("沒有 Web Audio");
    contexts.push(this);
  }
  createMediaStreamDestination() {
    return { stream: { getAudioTracks: () => [track("audio")] } };
  }
  createMediaElementSource() {
    return { connect: () => void (this.connected = true) };
  }
  resume() {
    return audioMode === "hang" ? new Promise<void>(() => undefined) : Promise.resolve();
  }
  close() {
    this.closed = true;
    return Promise.resolve();
  }
}

beforeEach(() => {
  recorders = [];
  contexts = [];
  videos = [];
  canvasTracks = [];
  audioMode = "ok";
  playAdvances = true;
  playHangs = false;
  realtime = false;
  playDelayMs = 0;
  stall = { at: Infinity, for: 0 };
  timeupdates = false;
  webm = true;
  stopHangs = false;
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("AudioContext", FakeAudio);
  vi.stubGlobal(
    "MediaStream",
    class {
      constructor(readonly tracks: FakeTrack[]) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({ drawImage: () => undefined })) as never);
  (HTMLCanvasElement.prototype as unknown as { captureStream: (this: HTMLCanvasElement, fps: number) => unknown }).captureStream = function (this: HTMLCanvasElement, fps: number) {
    captureFps = fps;
    canvasSize = [this.width, this.height];
    const t = track("video");
    canvasTracks.push(t);
    return { getVideoTracks: () => [t], getTracks: () => [t] };
  };
  const make = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    const el = make(tag);
    if (tag !== "video") return el;
    const v = el as HTMLVideoElement;
    let time = 0;
    let playingFrom = -1;
    Object.defineProperty(v, "videoWidth", { get: () => 1920 });
    Object.defineProperty(v, "videoHeight", { get: () => 1080 });
    Object.defineProperty(v, "currentTime", {
      get: () => {
        if (playingFrom < 0) return time;
        const t = Date.now() - playingFrom;
        return time + (t < stall.at ? t : Math.max(stall.at, t - stall.for)) / 1000;
      },
      set: (t: number) => {
        time = t;
        setTimeout(() => v.dispatchEvent(new Event("seeked")), 0);
      },
    });
    Object.defineProperty(v, "src", { set: () => setTimeout(() => v.dispatchEvent(new Event("loadeddata")), 0), get: () => "" });
    // 播放：下一個時間點就播到很後面（playUntil 每 100 毫秒看一次）
    v.play = () => {
      if (playHangs) return new Promise<void>(() => undefined);
      if (realtime)
        return new Promise<void>((resolve) =>
          setTimeout(() => {
            playingFrom = Date.now();
            if (timeupdates) setInterval(() => v.dispatchEvent(new Event("timeupdate")), 250);
            resolve();
          }, playDelayMs),
        );
      if (playAdvances) setTimeout(() => (time = 9999), 20);
      return Promise.resolve();
    };
    v.pause = () => undefined;
    v.load = () => undefined;
    videos.push(v);
    return v;
  }) as typeof document.createElement);
});
afterEach(() => {
  // 先還原 spy 再恢復真的計時器（反過來的話，假時鐘測試裡 spy 的 setInterval 會把假的裝回去）
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("recordClip", () => {
  it("錄好：回傳 WebM；畫面縮到長邊 640、每秒 2 格；聲音接到錄音（不接喇叭）；資源都釋放", async () => {
    const { blob, audio } = await recordClip("blob:video", 30, 40);
    expect(blob.type).toBe("video/webm");
    expect(blob.size).toBe(100);
    expect(audio).toBe(true);
    expect([CLIP_MAX_SIDE, CLIP_FPS, captureFps]).toEqual([640, 2, 2]);
    // 假的影片是 1920×1080：縮到 640×360
    expect(canvasSize).toEqual([640, 360]);
    const rec = recorders[0];
    expect(rec.opts.mimeType).toBe("video/webm;codecs=vp8,opus");
    expect(rec.stream.tracks.map((t) => t.kind)).toEqual(["video", "audio"]);
    expect(contexts[0].connected).toBe(true);
    expect(contexts[0].closed).toBe(true);
    expect(canvasTracks.every((t) => t.stopped)).toBe(true);
    expect(rec.state).toBe("inactive");
    expect(videos[0].muted).toBe(false);
  });

  it("Web Audio 接不上：只錄畫面，影片靜音（不從喇叭播出來）", async () => {
    audioMode = "throws";
    // 只錄到畫面：回報沒有錄聲音（工具才不會說「原片有聲音就有錄」；第二次外部複查 P3）
    expect((await recordClip("blob:video", 0, 10)).audio).toBe(false);
    expect(recorders[0].stream.tracks.map((t) => t.kind)).toEqual(["video"]);
    expect(videos[0].muted).toBe(true);
  });

  it("聲音一直沒辦法開始（逾時）：只錄畫面、影片靜音，照樣錄好（子 agent 第二輪複查 P3）", async () => {
    audioMode = "hang";
    const { blob, audio } = await recordClip("blob:video", 0, 10, undefined, { waitMs: 30 });
    expect(blob.size).toBe(100);
    expect(audio).toBe(false);
    expect(recorders[0].stream.tracks.map((t) => t.kind)).toEqual(["video"]);
    expect(videos[0].muted).toBe(true);
  });

  it("等聲音開始的時候按停止：立刻丟出 AbortError，資源都釋放", async () => {
    audioMode = "hang";
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    const t0 = Date.now();
    await expect(recordClip("blob:video", 0, 10, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(contexts[0].closed).toBe(true);
    expect(canvasTracks.every((t) => t.stopped)).toBe(true);
  });

  it("錄的時候按停止：錄影停下、丟出 AbortError", async () => {
    // 播放卡在開頭（不前進），錄影中按停止
    playAdvances = false;
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 80);
    await expect(recordClip("blob:video", 0, 10, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(recorders).toHaveLength(1);
    expect(recorders[0].state).toBe("inactive");
    expect(contexts[0].closed).toBe(true);
  });

  it("play() 一直不回來（沒有播放許可）時按停止：立刻停下", async () => {
    playHangs = true;
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 40);
    const t0 = Date.now();
    await expect(recordClip("blob:video", 0, 10, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(recorders[0].state).toBe("inactive");
  });

  it("play() 晚 8 秒才回來：開始播放之後才錄，錄影時間和那一段一樣長（外部複查 P2：原本錄了 68 秒）", async () => {
    vi.useFakeTimers();
    realtime = true;
    playDelayMs = 8000;
    const clip = recordClip("blob:video", 0, 60);
    await vi.advanceTimersByTimeAsync(90_000);
    expect((await clip).blob.size).toBe(100);
    const rec = recorders[0];
    expect(rec.startedAt).toBeGreaterThanOrEqual(8000);
    expect(rec.stoppedAt - rec.startedAt).toBeGreaterThanOrEqual(60_000);
    expect(rec.stoppedAt - rec.startedAt).toBeLessThanOrEqual(60_200);
  });

  it("播放卡住：比那一段多 2 秒還沒播完就停下、丟出錯誤（呼叫端改用截圖），錄影不超過那一段＋2 秒（外部複查 P2：原本錄 75 秒還當成錄好）", async () => {
    vi.useFakeTimers();
    realtime = true;
    stall = { at: 5000, for: Infinity };
    const clip = recordClip("blob:video", 0, 60).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(90_000);
    const err = await clip;
    expect((err as Error).message).toContain("卡住");
    const rec = recorders[0];
    expect(rec.state).toBe("inactive");
    expect(rec.stoppedAt - rec.startedAt).toBeLessThanOrEqual(60_000 + CLIP_LATE_MS);
    expect(contexts[0].closed).toBe(true);
    expect(canvasTracks.every((t) => t.stopped)).toBe(true);
  });

  it("中途卡一下（1.5 秒）：照樣錄好（多錄的不超過 2 秒）", async () => {
    vi.useFakeTimers();
    realtime = true;
    stall = { at: 5000, for: 1500 };
    const clip = recordClip("blob:video", 0, 10);
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await clip).blob.size).toBe(100);
    const rec = recorders[0];
    expect(rec.stoppedAt - rec.startedAt).toBeGreaterThanOrEqual(11_500);
    expect(rec.stoppedAt - rec.startedAt).toBeLessThanOrEqual(10_000 + CLIP_LATE_MS);
  });

  /** 背景節流：每 100 毫秒看一次播到哪裡的計時器不跑 */
  function throttlePoll() {
    const real = globalThis.setInterval;
    return vi.spyOn(globalThis, "setInterval").mockImplementation(((f: () => void, ms?: number) => (ms === 100 ? 0 : real(f, ms))) as typeof setInterval);
  }

  it("背景節流（計時器不跑）：靠 timeupdate 照樣在播完時停下（子 agent 第三輪複查 P3）", async () => {
    vi.useFakeTimers();
    const spy = throttlePoll();
    try {
      realtime = true;
      timeupdates = true;
      const clip = recordClip("blob:video", 0, 10);
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await clip).blob.size).toBe(100);
      const rec = recorders[0];
      expect(rec.stoppedAt - rec.startedAt).toBeLessThanOrEqual(10_300);
    } finally {
      spy.mockRestore();
    }
  });

  it("時間到的時候其實已經播完（播到哪裡都沒檢查到）：算錄好，不是卡住（子 agent 第三輪複查 P3）", async () => {
    vi.useFakeTimers();
    const spy = throttlePoll();
    try {
      realtime = true;
      const clip = recordClip("blob:video", 0, 10);
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await clip).blob.size).toBe(100);
    } finally {
      spy.mockRestore();
    }
  });

  it("等錄影封裝好（onstop）時按停止：立刻停下、資源都釋放；一直不來時逾時（外部複查 P3）", async () => {
    stopHangs = true;
    const stop = new AbortController();
    let abortAt = 0;
    setTimeout(() => {
      abortAt = Date.now();
      stop.abort();
    }, 300);
    const t0 = Date.now();
    await expect(recordClip("blob:video", 0, 10, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(2000);
    // 按停止的時候已經在等封裝（錄影器停了、onstop 還沒來）
    expect(recorders[0].stoppedAt).toBeGreaterThanOrEqual(0);
    expect(recorders[0].stoppedAt).toBeLessThanOrEqual(abortAt);
    expect(contexts[0].closed).toBe(true);
    expect(canvasTracks.every((t) => t.stopped)).toBe(true);
    await expect(recordClip("blob:video", 0, 10, undefined, { waitMs: 50 })).rejects.toThrow("錄影沒辦法結束");
    expect(contexts[1].closed).toBe(true);
  });

  it("不能錄 WebM：丟出錯誤（呼叫端改用截圖），不把別的格式標成 WebM（外部複查 P3）", async () => {
    webm = false;
    await expect(recordClip("blob:video", 0, 10)).rejects.toThrow("不能錄 WebM");
    expect(recorders).toHaveLength(0);
  });

  it("沒有 MediaRecorder：說明這個環境不能錄影", async () => {
    vi.stubGlobal("MediaRecorder", undefined);
    await expect(recordClip("blob:video", 0, 10)).rejects.toThrow("這個環境不能錄影");
  });
});
