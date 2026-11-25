/**
 * 旁白對時間（SPEC §11.6）：同步點、補空白、加快（最多 1.3 倍）、動畫停下來等；變速；整理
 */
import { describe, expect, it } from "vitest";
import { animationTime, FIT, planNarration, type FitLine } from "./fit";
import { timeStretch } from "./stretch";
import { anchorOffset, cleanLine } from "./clean";
import { concatPcm, silence, type Pcm } from "./audio";

const line = (o: Partial<FitLine> & { length: number }): FitLine => ({ at: 0, anchors: [], gaps: [], ...o });
const r2 = (x: number) => Math.round(x * 100) / 100;

describe("對時間", () => {
  it("沒有關鍵詞：從 at 開始；放得下時不加快、不等", () => {
    const p = planNarration([line({ at: 0.5, length: 2 }), line({ at: 3, length: 1.5 })]);
    expect(p.clips.map((c) => [c.line, r2(c.from), r2(c.to), c.rate, r2(c.start)])).toEqual([
      [0, 0, 2, 1, 0.5],
      [1, 0, 1.5, 1, 3],
    ]);
    expect(p.waits).toEqual([]);
    expect(r2(p.end)).toBe(4.5);
  });

  it("前一句太長：先加快（最多 1.3 倍），還是趕不上時動畫在下一句的 at 停下來等", () => {
    // 第一句 3 秒，到第二句只有 2.5 秒：加快 3/(2.5-0.15)≈1.277 倍就放得下
    const a = planNarration([line({ at: 0, length: 3 }), line({ at: 2.5, length: 1 })]);
    expect(a.clips[0].rate).toBeCloseTo(3 / 2.35, 3);
    expect(a.waits).toEqual([]);
    expect(r2(a.clips[1].start)).toBe(2.5);
    // 第一句 5 秒：1.3 倍要 3.85 秒，加上 0.15 秒，到第二句的 2.5 秒還差 1.5 秒：動畫在 2.5 秒等 1.5 秒
    const b = planNarration([line({ at: 0, length: 5 }), line({ at: 2.5, length: 1 })]);
    expect(b.clips[0].rate).toBe(FIT.maxRate);
    expect(b.waits.map((w) => [w.at, r2(w.seconds)])).toEqual([[2.5, 1.5]]);
    expect(r2(b.clips[1].start)).toBe(4);
    expect(b.lines[1].waited).toBeCloseTo(5 / 1.3 + 0.15 - 2.5, 5);
    // 實際時間 → 動畫時間：等的時候停在 2.5
    expect([animationTime(b, 1), animationTime(b, 3), animationTime(b, 4.5)].map(r2)).toEqual([1, 2.5, 3]);
  });

  it("有關鍵詞：整句挪動，讓關鍵詞剛好在它的時間說出（可以比 at 早）", () => {
    // 關鍵詞在整理後的第 1.2 秒，要在動畫第 2 秒說出：從 0.8 秒開始
    const p = planNarration([line({ at: 1.5, length: 3, anchors: [{ time: 2, offset: 1.2 }] })]);
    expect(p.clips.map((c) => [r2(c.from), r2(c.to), c.rate, r2(c.start)])).toEqual([
      [0, 1.2, 1, 0.8],
      [1.2, 3, 1, 2],
    ]);
  });

  it("同一句兩個關鍵詞之間說得太快：在中間最長的停頓補空白；太慢：加快，再不夠就等", () => {
    const fast = planNarration([
      line({
        length: 4,
        anchors: [
          { time: 1, offset: 0.5 },
          { time: 3, offset: 1.5 },
        ],
        gaps: [
          { at: 0.8, length: 0.1 },
          { at: 1.0, length: 0.3 },
        ],
      }),
    ]);
    // 1 秒的話要撐 2 秒：補 1 秒空白在最長的停頓中間（1.15）
    expect(fast.clips.map((c) => [r2(c.from), r2(c.to), r2(c.start)])).toEqual([
      [0, 0.5, 0.5],
      [0.5, 1.15, 1],
      [1.15, 1.5, 2.65],
      [1.5, 4, 3],
    ]);
    const slow = planNarration([
      line({
        length: 5,
        anchors: [
          { time: 1, offset: 0.5 },
          { time: 2, offset: 3 },
        ],
      }),
    ]);
    // 2.5 秒的話只有 1 秒：1.3 倍要 1.92 秒，等 0.92 秒
    expect(slow.clips[1].rate).toBe(FIT.maxRate);
    expect(slow.waits.map((w) => [w.at, r2(w.seconds)])).toEqual([[2, 0.92]]);
  });

  it("第一個關鍵詞之前的字比關鍵詞的時間還長：從 0 秒開始加快，不夠就在關鍵詞那一刻等", () => {
    const p = planNarration([line({ length: 3, anchors: [{ time: 1, offset: 2 }] })]);
    expect(p.clips[0]).toMatchObject({ from: 0, to: 2, rate: FIT.maxRate, start: 0 });
    expect(r2(p.waits[0].seconds)).toBe(r2(2 / 1.3 - 1));
    expect(r2(p.clips[1].start)).toBe(r2(2 / 1.3));
  });

  it("後面一句的 at 比前一句的關鍵詞早：時間不倒退（當成同時，前一句說完就接）", () => {
    const p = planNarration([line({ length: 1, anchors: [{ time: 3, offset: 0.5 }] }), line({ at: 2, length: 1 })]);
    expect(p.clips.at(-1)!.start).toBeGreaterThanOrEqual(p.clips[1].start + (p.clips[1].to - p.clips[1].from) / p.clips[1].rate + FIT.minGap - 1e-9);
  });
});

describe("變速（音高不變）", () => {
  const rate = 24000;
  const sine = (hz: number, seconds: number) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
  const zeroCrossings = (x: Float32Array) => x.reduce((n, v, i) => n + (i > 0 && x[i - 1] < 0 && v >= 0 ? 1 : 0), 0);

  it("1.3 倍：長度變成 1/1.3，頻率不變（每秒過零的次數一樣），音量差不多", () => {
    const x = sine(220, 1);
    const y = timeStretch(x, 1.3, rate);
    expect(y.length).toBe(Math.round(x.length / 1.3));
    const hzIn = zeroCrossings(x) / (x.length / rate);
    const hzOut = zeroCrossings(y) / (y.length / rate);
    expect(Math.abs(hzOut - hzIn)).toBeLessThan(5);
    const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    expect(rms(y.subarray(1000, -1000))).toBeCloseTo(rms(x), 1);
  });

  it("接近 1 倍時直接複製；空的照樣空", () => {
    const x = sine(220, 0.1);
    expect(timeStretch(x, 1.0005, rate)).toEqual(x);
    expect(timeStretch(new Float32Array(0), 1.2, rate).length).toBe(0);
  });
});

describe("整理一句", () => {
  const rate = 1000;
  const tone = (s: number): Pcm => ({ rate, data: Float32Array.from({ length: Math.round(s * rate) }, (_, i) => (i % 2 ? 0.5 : -0.5)) });

  it("照逐字時間切掉頭尾（留 0.05 秒），超過 0.35 秒的停頓縮成 0.35 秒；字的時間換算過去", () => {
    // 0.5 秒靜音、「甲乙」0.4 秒、1 秒停頓、「丙」0.2 秒、0.5 秒靜音
    const raw = concatPcm([silence(0.5, rate), tone(0.4), silence(1, rate), tone(0.2), silence(0.5, rate)], rate);
    const chars = [
      { index: 0, start: 0.5, end: 0.7 },
      { index: 1, start: 0.7, end: 0.9 },
      { index: 3, start: 1.9, end: 2.1 },
    ];
    const c = cleanLine(raw, chars);
    expect(r2(c.length)).toBe(r2(0.05 + 0.4 + 0.35 + 0.2 + 0.05));
    expect(r2(c.charStart.get(0)!)).toBe(0.05);
    expect(r2(c.charStart.get(3)!)).toBe(r2(0.05 + 0.4 + 0.35));
    expect(c.gaps.map((g) => [r2(g.at), r2(g.length)])).toEqual([[0.45, 0.35]]);
    expect(r2(anchorOffset(c, "甲乙，丙", 3))).toBe(0.8);
    expect(r2(anchorOffset(c, "甲乙，丙", 2))).toBe(0.8); // 標點：下一個有時間的字
  });

  it("沒有逐字時間：照音量；關鍵詞照字數比例估", () => {
    const raw = concatPcm([silence(0.3, rate), tone(1), silence(0.3, rate)], rate);
    const c = cleanLine(raw, []);
    expect(c.timed).toBe(false);
    expect(r2(c.length)).toBe(1.1);
    expect(r2(anchorOffset(c, "一二三四", 2))).toBe(r2(0.5 * 1.1));
  });
});
