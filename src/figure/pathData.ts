// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SVG 路徑（d）的數字：照路徑的文法切（smil.ts 補間路徑用；docs/review/mixed-shapes.md §41）。純函式。
 *
 * 和一般的數字（NUM_RE）不同的地方：圓弧（A、a）的第 4、5 個參數是旗標，只有一個字元 0 或 1，
 * 後面可以直接接下一個數字（A20 20 0 0150 50 是 0、1、50）。旗標不能補成小數（第 32 輪審查：
 * 補成 A 20 20 0 0.5 0.5 …，整條路徑畫不出來）
 */

/** 每個指令幾個參數 */
const ARGS: Record<string, number> = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7, z: 0 };
/** 數字：小數點後面一定要有數字（10. 不合法，Chromium 也是；第 34 輪審查） */
const NUMBER = /[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?/y;
const WSP = /[ \t\n\r\f]/;

/** 路徑裡的一個數字（位置是在 d 裡的開頭、結尾） */
export interface PathNumber {
  start: number;
  end: number;
  /** 圓弧的旗標（0、1） */
  flag: boolean;
}

/**
 * 路徑裡所有的數字，照順序；寫錯的（開頭不是 M、參數不夠、旗標不是 0 或 1、看不懂的字）回傳 null。
 * 同一個指令可以重複（M0 0 10 10：後面的照 L），參數之間可以有逗號
 */
export function pathNumbers(d: string): PathNumber[] | null {
  const out: PathNumber[] = [];
  let i = 0;
  const wsp = () => {
    while (i < d.length && WSP.test(d[i])) i++;
  };
  const comma = () => {
    wsp();
    if (d[i] !== ",") return false;
    i++;
    wsp();
    return true;
  };
  wsp();
  if (i < d.length && d[i] !== "M" && d[i] !== "m") return null;
  let cmd = "";
  for (;;) {
    wsp();
    if (i >= d.length) return out;
    if (/[a-z]/i.test(d[i])) {
      cmd = d[i++].toLowerCase();
      if (!(cmd in ARGS)) return null;
      if (cmd === "z") continue;
    } else if (!cmd || cmd === "z") return null;
    for (let j = 0; j < ARGS[cmd]; j++) {
      if (j > 0) comma();
      else wsp();
      const start = i;
      const flag = cmd === "a" && (j === 3 || j === 4);
      if (flag) {
        if (d[i] !== "0" && d[i] !== "1") return null;
        i++;
      } else {
        NUMBER.lastIndex = i;
        const m = NUMBER.exec(d);
        if (!m) return null;
        i += m[0].length;
      }
      out.push({ start, end: i, flag });
    }
    // 下一組參數（同一個指令重複）前面可以有逗號，逗號後面一定要是數字
    if (comma() && (i >= d.length || /[a-z]/i.test(d[i]))) return null;
  }
}
