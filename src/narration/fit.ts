// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 旁白對時間（SPEC §11.6）：每句的開始（at）與每個關鍵詞都是「同步點」，動畫到那一刻時聲音也要說到那裡。
 *
 * - 沒有關鍵詞的句子從 at 開始；有關鍵詞的整句挪動，讓第一個關鍵詞剛好在它的時間說出。句子不重疊，至少隔 0.15 秒。
 * - 兩個同步點之間說得太快：同一句裡在最長的停頓補空白，跨句時空白放在兩句中間；說得太慢：加快（音高不變，最多 1.3 倍）。
 * - 加快到 1.3 倍還趕不上：動畫在那個同步點停下來等（停在關鍵畫面），說到了再繼續。
 *
 * 時間有兩種：動畫時間（一輪裡的第幾秒）與實際時間（從按下播放算起）。動畫每等一次，之後的實際時間就多出那麼久。
 * 這裡只算時間（純函式，可以測試）；聲音的剪接、變速在 render.ts。
 */

export const FIT = { minGap: 0.15, maxRate: 1.3 } as const;
const EPS = 0.02;

export interface FitLine {
  at: number;
  /** 關鍵詞：動畫時間 time 時要說到整理後聲音的 offset 秒 */
  anchors: Array<{ time: number; offset: number }>;
  /** 整理後的長度（秒） */
  length: number;
  /** 句中的停頓（整理後的開始時間與長度） */
  gaps: Array<{ at: number; length: number }>;
}

/** 一段聲音：第 line 句整理後的 [from, to) 秒，用 rate 倍速，在實際時間 start 開始播 */
export interface Clip {
  line: number;
  from: number;
  to: number;
  rate: number;
  start: number;
}

export interface Plan {
  clips: Clip[];
  /** 動畫在動畫時間 at 停下來等幾秒（照時間排序） */
  waits: Array<{ at: number; seconds: number }>;
  /**
   * 每句：實際開始、結束的時間、最快幾倍、動畫在這句的同步點等了幾秒（waited）、這句太長害動畫等了幾秒（overflow：
   * 跨句時算在說得比較多的那一句；放不下要改、要重產的是它）
   */
  lines: Array<{ start: number; end: number; rate: number; waited: number; overflow: number }>;
  /** 最後一句說完的實際時間 */
  end: number;
}

interface SyncPoint {
  line: number;
  offset: number;
  time: number;
}

export function planNarration(lines: FitLine[]): Plan {
  const clips: Clip[] = [];
  const waits: Array<{ at: number; seconds: number }> = [];
  const waitedBy: number[] = lines.map(() => 0);
  const overflowBy: number[] = lines.map(() => 0);
  if (!lines.length) return { clips, waits, lines: [], end: 0 };
  // 同步點（時間不倒退）
  const sps: SyncPoint[] = [];
  let last = 0;
  lines.forEach((l, i) => {
    const pts = l.anchors.length ? l.anchors.map((a) => ({ offset: Math.min(Math.max(0, a.offset), l.length), time: a.time })) : [{ offset: 0, time: l.at }];
    for (const p of pts) {
      last = Math.max(last, p.time);
      sps.push({ line: i, offset: p.offset, time: last });
    }
  });
  let waited = 0;
  /** cause：太長的那一句 */
  const addWait = (sp: SyncPoint, seconds: number, cause: number) => {
    if (seconds <= EPS) return;
    waited += seconds;
    waitedBy[sp.line] += seconds;
    overflowBy[cause] += seconds;
    const prev = waits[waits.length - 1];
    if (prev && Math.abs(prev.at - sp.time) < 1e-9) prev.seconds += seconds;
    else waits.push({ at: sp.time, seconds });
  };
  const clip = (line: number, from: number, to: number, rate: number, start: number) => {
    if (to - from > 1e-6) clips.push({ line, from, to, rate, start });
  };

  // 第一個同步點之前的那一段（第一句有關鍵詞時，關鍵詞之前的字）
  const first = sps[0];
  if (first.offset > 0) {
    if (first.offset <= first.time) clip(first.line, 0, first.offset, 1, first.time - first.offset);
    else {
      const rate = first.time > 0 ? Math.min(FIT.maxRate, first.offset / first.time) : FIT.maxRate;
      clip(first.line, 0, first.offset, rate, 0);
      addWait(first, first.offset / rate - first.time, first.line);
    }
  }
  /** 說到同步點 p 的實際時間 */
  let rp = first.time + waited;

  for (let k = 1; k < sps.length; k++) {
    const p = sps[k - 1];
    const q = sps[k];
    const avail = Math.max(0, q.time - p.time);
    if (p.line === q.line) {
      const speech = q.offset - p.offset;
      if (speech <= avail) {
        // 補空白：同一句裡最長的停頓（停頓的中間）；沒有停頓時補在關鍵詞前面
        const inside = lines[p.line].gaps.filter((g) => g.at >= p.offset && g.at + g.length <= q.offset);
        const g = inside.sort((a, b) => b.length - a.length)[0];
        const split = g ? g.at + g.length / 2 : q.offset;
        clip(p.line, p.offset, split, 1, rp);
        clip(p.line, split, q.offset, 1, rp + (split - p.offset) + (avail - speech));
      } else {
        const rate = avail > EPS ? Math.min(FIT.maxRate, speech / avail) : FIT.maxRate;
        clip(p.line, p.offset, q.offset, rate, rp);
        addWait(q, speech / rate - avail, p.line);
      }
    } else {
      // 跨句：前一句剩下的、兩句之間至少 0.15 秒、下一句關鍵詞之前的
      const rest = lines[p.line].length - p.offset;
      const pre = q.offset;
      const speech = rest + pre;
      if (speech + FIT.minGap <= avail) {
        clip(p.line, p.offset, lines[p.line].length, 1, rp);
        clip(q.line, 0, pre, 1, rp + avail - pre);
      } else {
        const room = avail - FIT.minGap;
        const rate = room > EPS ? Math.min(FIT.maxRate, speech / room) : FIT.maxRate;
        clip(p.line, p.offset, lines[p.line].length, rate, rp);
        clip(q.line, 0, pre, rate, rp + rest / rate + FIT.minGap);
        addWait(q, speech / rate + FIT.minGap - avail, rest >= pre ? p.line : q.line);
      }
    }
    rp = q.time + waited;
  }
  // 最後一個同步點之後：最後一句剩下的
  const tail = sps[sps.length - 1];
  clip(tail.line, tail.offset, lines[tail.line].length, 1, rp);

  const end = clips.reduce((m, c) => Math.max(m, c.start + (c.to - c.from) / c.rate), 0);
  const perLine = lines.map((_, i) => {
    const own = clips.filter((c) => c.line === i);
    return own.length
      ? { start: Math.min(...own.map((c) => c.start)), end: Math.max(...own.map((c) => c.start + (c.to - c.from) / c.rate)), rate: Math.max(...own.map((c) => c.rate)), waited: waitedBy[i], overflow: overflowBy[i] }
      : { start: rp, end: rp, rate: 1, waited: waitedBy[i], overflow: overflowBy[i] };
  });
  return { clips, waits, lines: perLine, end };
}

/** 實際時間 → 動畫時間（動畫在同步點停下來等的時候，動畫時間不動） */
export function animationTime(plan: Pick<Plan, "waits">, real: number): number {
  let shift = 0;
  for (const w of plan.waits) {
    if (real <= w.at + shift) break;
    if (real <= w.at + shift + w.seconds) return w.at;
    shift += w.seconds;
  }
  return real - shift;
}
