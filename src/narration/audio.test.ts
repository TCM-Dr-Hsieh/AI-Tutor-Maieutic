/**
 * 旁白的聲音處理（SPEC §11.6）：PCM、WAV 讀寫、照音量找說話的範圍
 */
import { describe, expect, it } from "vitest";
import { pcm16ToFloat, pcmToWavFile, speechToPcm, voicedSpans, wavToPcm, slicePcm, concatPcm, silence, type Pcm } from "./audio";
import { pcmToWav } from "../lib/tts";

/** 一段正弦波（秒、音量） */
function tone(seconds: number, amp = 0.3, rate = 24000): Float32Array {
  return Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / rate));
}

describe("PCM 與 WAV", () => {
  it("16 位元 PCM → 浮點數；兩個聲道取平均", () => {
    const b = new Uint8Array(8);
    const v = new DataView(b.buffer);
    v.setInt16(0, 16384, true);
    v.setInt16(2, -16384, true);
    v.setInt16(4, 32767, true);
    v.setInt16(6, 32767, true);
    expect(Array.from(pcm16ToFloat(b, 1)).map((x) => +x.toFixed(3))).toEqual([0.5, -0.5, 1, 1]);
    expect(Array.from(pcm16ToFloat(b, 2)).map((x) => +x.toFixed(3))).toEqual([0, 1]);
  });

  it("寫成 WAV 再讀回來一樣（容許 16 位元的誤差）；中間有別的 chunk 也讀得到；不是 16 位元 PCM 回傳 null", () => {
    const p: Pcm = { rate: 24000, data: tone(0.1) };
    const back = wavToPcm(pcmToWavFile(p))!;
    expect(back.rate).toBe(24000);
    expect(back.data.length).toBe(p.data.length);
    expect(Math.max(...back.data.map((x, i) => Math.abs(x - p.data[i])))).toBeLessThan(1e-4);
    // 在 fmt 與 data 之間插一個 LIST chunk
    const wav = pcmToWavFile(p);
    const list = new Uint8Array([0x4c, 0x49, 0x53, 0x54, 4, 0, 0, 0, 1, 2, 3, 4]);
    const withList = new Uint8Array(wav.length + list.length);
    withList.set(wav.subarray(0, 36));
    withList.set(list, 36);
    withList.set(wav.subarray(36), 36 + list.length);
    expect(wavToPcm(withList)!.data.length).toBe(p.data.length);
    const float32 = pcmToWavFile(p);
    new DataView(float32.buffer).setUint16(20, 3, true); // IEEE float
    expect(wavToPcm(float32)).toBeNull();
    expect(wavToPcm(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("服務回傳的聲音 → 取樣：PCM 直接轉；16 位元 WAV 自己讀；其他格式交給解碼", async () => {
    const raw = new Uint8Array(4);
    new DataView(raw.buffer).setInt16(0, 16384, true);
    expect((await speechToPcm({ kind: "pcm", data: raw, rate: 24000, channels: 1 })).data.length).toBe(2);
    const wav = pcmToWav(raw, 16000, 1);
    expect((await speechToPcm({ kind: "encoded", data: wav, type: "audio/wav" })).rate).toBe(16000);
    let asked = "";
    const decoded = await speechToPcm({ kind: "encoded", data: new Uint8Array([0xff, 0xfb]), type: "audio/mpeg" }, async (_b, type) => {
      asked = type;
      return { rate: 24000, data: new Float32Array(10) };
    });
    expect([asked, decoded.data.length]).toEqual(["audio/mpeg", 10]);
  });
});

describe("照音量找說話的範圍", () => {
  it("安靜的頭尾不算；中間短的安靜算同一段，長的分開", () => {
    const rate = 24000;
    const p = concatPcm(
      [silence(0.3, rate), { rate, data: tone(0.5) }, silence(0.1, rate), { rate, data: tone(0.4) }, silence(0.6, rate), { rate, data: tone(0.3) }, silence(0.2, rate)],
      rate,
    );
    const spans = voicedSpans(p);
    expect(spans.length).toBe(2);
    expect(spans[0][0]).toBeCloseTo(0.3, 1);
    expect(spans[0][1]).toBeCloseTo(1.3, 1);
    expect(spans[1][0]).toBeCloseTo(1.9, 1);
    expect(spans[1][1]).toBeCloseTo(2.2, 1);
    expect(voicedSpans(silence(1, rate))).toEqual([]);
  });

  it("取一段、接起來", () => {
    const rate = 1000;
    const p: Pcm = { rate, data: Float32Array.from({ length: 1000 }, (_, i) => i) };
    expect(Array.from(slicePcm(p, 0.1, 0.103).data)).toEqual([100, 101, 102]);
    expect(slicePcm(p, 0.9, 5).data.length).toBe(100);
    expect(slicePcm(p, 2, 1).data.length).toBe(0);
    expect(concatPcm([slicePcm(p, 0, 0.002), silence(0.002, rate)], rate).data.length).toBe(4);
  });
});
