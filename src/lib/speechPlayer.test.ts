/** 朗讀的播放器（SPEC §12.6，2026-11-25）：PCM 收到一塊排一塊、段落接起來沒有空隙、接不上時從現在接著播、停止。 */
import { describe, expect, it } from "vitest";
import { SpeechPlayer } from "./speechPlayer";

/** 假的 AudioContext：時間由測試控制 */
function fakeContext() {
  const started: Array<{ at: number; duration: number; samples: number[] }> = [];
  const ctx = {
    currentTime: 0,
    state: "running",
    destination: {},
    close: async () => {
      ctx.state = "closed";
    },
    createBuffer(channels: number, frames: number, rate: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(frames));
      return { duration: frames / rate, getChannelData: (c: number) => data[c] };
    },
    decodeAudioData: async () => ({ duration: 2, getChannelData: () => new Float32Array(0) }),
    createBufferSource() {
      return {
        buffer: null as { duration: number; getChannelData(c: number): Float32Array } | null,
        connect() {},
        start(at: number) {
          started.push({ at, duration: this.buffer!.duration, samples: [...this.buffer!.getChannelData(0).slice(0, 4)] });
        },
      };
    },
  };
  return { ctx, started, player: new SpeechPlayer(ctx as unknown as AudioContext) };
}

/** n 秒的 PCM（rate Hz 單聲道；第一個取樣是 16384 = 0.5） */
function pcm(seconds: number, rate = 24000) {
  const bytes = new Uint8Array(Math.round(seconds * rate) * 2);
  new DataView(bytes.buffer).setInt16(0, 16384, true);
  return bytes;
}
const F = { rate: 24000, channels: 1 };

describe("播放器", () => {
  it("PCM 累積到 0.25 秒才排一塊；一段收完時剩下的也排進去；16 位元轉成 -1～1", () => {
    const { started, player } = fakeContext();
    let starts = 0;
    player.onStart = () => starts++;
    player.pushPcm(pcm(0.1), F);
    expect(started).toHaveLength(0);
    player.pushPcm(pcm(0.2), F);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ at: 0.05, duration: expect.closeTo(0.3) });
    expect(started[0].samples[0]).toBe(0.5);
    player.pushPcm(pcm(0.05), F);
    player.flush();
    expect(started).toHaveLength(2);
    expect(started[1].at).toBeCloseTo(0.35);
    expect(starts).toBe(1);
  });

  it("段落一段接一段沒有空隙；這一段的開始時間是它第一塊的時間；接不上時從現在稍後一點接著播", () => {
    const { ctx, started, player } = fakeContext();
    player.beginSegment();
    player.pushPcm(pcm(0.3), F);
    player.pushPcm(pcm(0.3), F);
    expect(player.segmentStart).toBeCloseTo(0.05);
    player.beginSegment();
    expect(player.segmentStart).toBeNull();
    player.pushPcm(pcm(0.3), F);
    player.pushPcm(pcm(0.3), F);
    expect(player.segmentStart).toBeCloseTo(0.65);
    expect(started.map((s) => +s.at.toFixed(2))).toEqual([0.05, 0.35, 0.65, 0.95]);
    ctx.currentTime = 5; // 聲音來得太慢，前面的都播完了
    player.pushPcm(pcm(0.3), F);
    expect(started[4].at).toBeCloseTo(5.05);
  });

  it("取樣率變了：先把之前的排進去，再用新的取樣率", () => {
    const { started, player } = fakeContext();
    player.pushPcm(pcm(0.1), F);
    player.pushPcm(pcm(0.1, 16000), { rate: 16000, channels: 1 });
    expect(started).toHaveLength(1);
    player.flush();
    expect(started.map((s) => +s.duration.toFixed(2))).toEqual([0.1, 0.1]);
  });

  it("有格式的檔案解碼後排進去；記在記憶體裡的整段聲音直接排", async () => {
    const { started, player } = fakeContext();
    await player.push({ kind: "encoded", data: new Uint8Array([73, 68, 51]), type: "audio/mpeg" });
    await player.push({ kind: "pcm", data: pcm(0.1), ...F });
    expect(started.map((s) => +s.at.toFixed(2))).toEqual([0.05, 2.05]);
  });

  it("reach、drain：等到時間軸到了才結束；停止（abort）或關掉時馬上結束；關掉後不再排", async () => {
    const { ctx, started, player } = fakeContext();
    player.pushPcm(pcm(0.3), F);
    let done = false;
    const p = player.drain().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toBe(false);
    ctx.currentTime = 0.36;
    await p;
    const ac = new AbortController();
    const q = player.reach(10, ac.signal);
    ac.abort();
    await q;
    const r = player.reach(10);
    player.close();
    await r;
    expect(ctx.state).toBe("closed");
    player.pushPcm(pcm(0.3), F);
    expect(started).toHaveLength(1);
  });
});
