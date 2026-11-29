// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * CSS 的數學函式（calc()、min()、max()、clamp()）的型別（smilValue.ts 檢查長度用；docs/review/mixed-shapes.md §43）。純函式。
 *
 * 照 CSS Values 4 的文法（Chrome 實測）：
 * - + 和 - 的前後都要有空白（calc(30px+10px)、calc(10px -5px) 不合法）；* 和 / 不用
 * - 型別照長度的次方算（百分比算長度）：乘是相加、除是相減，加減、min、max、clamp 的每一項要一樣；
 *   最後要是純數字或長度（calc(10px * 2px / 1px) 可以，calc(1px * 1px)、calc(2 / 1px) 不行）
 * - 括號可以巢狀；裡面可以再用 calc、min、max、clamp；函式名稱不分大小寫；-(5px) 不合法
 */

/** 長度的次方：0 是純數字，1 是長度 */
type Power = number;
type Tok = { k: "num"; power: Power } | { k: "fn"; name: string } | { k: "ws" | "+" | "-" | "*" | "/" | "(" | ")" | "," };

const NUMBER = /[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?/y;
const UNIT = /^(?:px|em|ex|ch|rem|lh|rlh|vw|vh|vi|vb|vmin|vmax|cm|mm|q|in|pt|pc|%)$/i;
const FUNCTION = /(calc|min|max|clamp)\(/iy;

/** 切成記號；有不認得的字、單位時 null */
function tokenize(s: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      while (i < s.length && /\s/.test(s[i])) i++;
      out.push({ k: "ws" });
      continue;
    }
    // 數字（正負號後面接數字、小數點才算數字的一部分），後面可以接單位
    NUMBER.lastIndex = i;
    const num = /[\d.]/.test(c) || (/[-+]/.test(c) && /[\d.]/.test(s[i + 1] ?? "")) ? NUMBER.exec(s) : null;
    if (num) {
      i += num[0].length;
      const unit = /^(?:%|[a-z]+)/i.exec(s.slice(i))?.[0] ?? "";
      if (unit && !UNIT.test(unit)) return null;
      i += unit.length;
      out.push({ k: "num", power: unit ? 1 : 0 });
      continue;
    }
    FUNCTION.lastIndex = i;
    const fn = FUNCTION.exec(s);
    if (fn) {
      out.push({ k: "fn", name: fn[1].toLowerCase() });
      i += fn[0].length;
      continue;
    }
    if (!"+-*/(),".includes(c)) return null;
    out.push({ k: c } as Tok);
    i++;
  }
  return out;
}

/** 整個值是一個數學函式時，結果的型別（純數字或長度）；不是、不合法時 null */
export function mathType(value: string): "number" | "length" | null {
  const toks = tokenize(value.trim());
  if (!toks || toks[0]?.k !== "fn") return null;
  let p = 1;
  const ws = () => toks[p]?.k === "ws" && ++p > 0;

  const term = (): Power | null => {
    const t = toks[p++];
    if (t?.k === "num") return t.power;
    if (t?.k === "fn") return call(t.name);
    if (t?.k !== "(") return null;
    ws();
    const inner = sum();
    ws();
    return toks[p++]?.k === ")" ? inner : null;
  };
  const product = (): Power | null => {
    let left = term();
    while (left !== null) {
      const save = p;
      ws();
      const op = toks[p]?.k;
      if (op !== "*" && op !== "/") {
        p = save;
        return left;
      }
      p++;
      ws();
      const right = term();
      if (right === null) return null;
      left = op === "*" ? left + right : left - right;
    }
    return null;
  };
  const sum = (): Power | null => {
    const left = product();
    while (left !== null) {
      const save = p;
      if (!ws()) return left;
      const op = toks[p]?.k;
      if (op !== "+" && op !== "-") {
        p = save;
        return left;
      }
      p++;
      if (!ws() || product() !== left) return null;
    }
    return null;
  };
  const call = (name: string): Power | null => {
    const args: Power[] = [];
    ws();
    for (;;) {
      const arg = sum();
      if (arg === null) return null;
      args.push(arg);
      ws();
      const t = toks[p++]?.k;
      if (t === ")") break;
      if (t !== "," || name === "calc") return null;
      ws();
    }
    if (name === "clamp" && args.length !== 3) return null;
    return args.every((a) => a === args[0]) ? args[0] : null;
  };

  const result = call((toks[0] as { name: string }).name);
  if (p !== toks.length) return null;
  return result === 0 ? "number" : result === 1 ? "length" : null;
}
