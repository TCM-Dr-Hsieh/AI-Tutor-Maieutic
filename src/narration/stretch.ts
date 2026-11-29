// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 變速、音高不變（SPEC §11.6：旁白放不下時加快，最多 1.3 倍）：WSOLA（波形相似的重疊相加）。
 * 每一格 30 毫秒、一半重疊（Hann 窗）；照加快的倍數往後跳，在 ±10 毫秒內找和上一格接得最順的位置再疊上去。
 * 在 App 裡做（不用伺服器的 speed）：同一句每次重新產生的長度差很多，要處理的是同一段聲音（2026-11-25 實測）。
 */

const WINDOW = 0.03;
const SEEK = 0.01;

/** rate > 1 變快（長度變成 1/rate），音高不變。rate 很接近 1 時直接複製 */
export function timeStretch(input: Float32Array, rate: number, sampleRate: number): Float32Array {
  if (!(rate > 0) || Math.abs(rate - 1) < 1e-3 || input.length === 0) return input.slice();
  const win = Math.max(8, Math.round(WINDOW * sampleRate) & ~1);
  const hs = win / 2; // 輸出每格往後 hs
  const ha = hs * rate; // 輸入理想上往後 ha
  const seek = Math.round(SEEK * sampleRate);
  const outLen = Math.max(1, Math.round(input.length / rate));
  const out = new Float32Array(outLen + win);
  const norm = new Float32Array(outLen + win);
  const hann = Float32Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win));
  const at = (i: number) => (i >= 0 && i < input.length ? input[i] : 0);
  /** 上一格的輸入位置往後 hs：自然接下去的那一段（找最像它的位置） */
  let prev = 0;
  for (let k = 0, o = 0; o < outLen; k++, o += hs) {
    const ideal = Math.round(k * ha);
    let best = ideal;
    if (k > 0) {
      const natural = prev + hs;
      let bestScore = -Infinity;
      // 粗找（每 2 個取樣），比對前半格（每 2 個取樣），夠快也夠準
      for (let d = -seek; d <= seek; d += 2) {
        const cand = ideal + d;
        if (cand < 0) continue;
        let score = 0;
        for (let j = 0; j < hs; j += 2) score += at(cand + j) * at(natural + j);
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
    for (let j = 0; j < win; j++) {
      out[o + j] += at(best + j) * hann[j];
      norm[o + j] += hann[j];
    }
    prev = best;
  }
  const res = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) res[i] = norm[i] > 1e-3 ? out[i] / norm[i] : out[i];
  return res;
}
