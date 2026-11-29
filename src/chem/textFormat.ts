// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學文字的排版（docs/chem.md §1）：數字接在元素符號或「)」後面變下標，結尾的電荷變上標，「;」分行。
 * 用在箭頭條件、投影式的取代基、文字項目。ai-tutor-skill 的 render_chem.py 用同樣的規則。
 */

export interface TextRun {
  text: string;
  kind: "normal" | "sub" | "sup";
}

/** 一行文字 → 一般、下標、上標的片段。 */
export function chemRuns(line: string): TextRun[] {
  const runs: TextRun[] = [];
  const push = (text: string, kind: TextRun["kind"]) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.text += text;
    else runs.push({ text, kind });
  };
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const prev = i > 0 ? line[i - 1] : "";
    const afterSymbol = /[A-Za-z)\]]/.test(prev);
    // 電荷：元素或括號後面的「數字＋正負號」或單獨的正負號，後面接分隔字元或結尾
    const charge = /^(\d*)([+-])(?=$|[\s,;)/])/.exec(rest);
    if (afterSymbol && charge) {
      push(charge[1] + (charge[2] === "-" ? "−" : "+"), "sup");
      i += charge[0].length;
      continue;
    }
    const digits = /^\d+/.exec(rest);
    if (afterSymbol && digits) {
      push(digits[0], "sub");
      i += digits[0].length;
      continue;
    }
    push(line[i], "normal");
    i++;
  }
  return runs;
}

/** 多行（以「;」分隔）。 */
export function chemLines(text: string): TextRun[][] {
  return text
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(chemRuns);
}

/** 估計文字寬度（px）：中日韓字一個字寬，其他半個字寬。畫圖時沒有字型量測，用估計值排版。 */
export function textWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += /[⺀-鿿豈-﫿＀-￯]/.test(ch) ? fontSize : /[A-Z@%#&WM]/.test(ch) ? fontSize * 0.68 : fontSize * 0.55;
  return w;
}

export function runsWidth(runs: TextRun[], fontSize: number): number {
  return runs.reduce((s, r) => s + textWidth(r.text, r.kind === "normal" ? fontSize : fontSize * 0.72), 0);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 片段 → SVG <tspan>（放在 <text> 裡）。 */
export function runsToTspans(runs: TextRun[], fontSize: number): string {
  const small = Math.round(fontSize * 0.72 * 10) / 10;
  return runs
    .map((r) => {
      if (r.kind === "normal") return `<tspan font-size="${fontSize}" dy="0">${esc(r.text)}</tspan>`;
      const dy = r.kind === "sub" ? fontSize * 0.28 : -fontSize * 0.38;
      // 下一段要回到基線：在下一個一般片段前補回位移
      return `<tspan font-size="${small}" dy="${dy.toFixed(1)}">${esc(r.text)}</tspan><tspan font-size="${fontSize}" dy="${(-dy).toFixed(1)}">​</tspan>`;
    })
    .join("");
}
