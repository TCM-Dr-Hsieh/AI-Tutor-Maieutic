// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 的錯誤訊息整理（SPEC §12.9）：給 AI 看的只留它的程式那幾層與錯誤本身。
 */
/** Python 的錯誤：去掉 Pyodide 內部的呼叫紀錄，只留 AI 的程式那幾層 */
export function cleanTraceback(msg: string, maxLines = 40): string {
  const lines = msg.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const file = /^\s*File "([^"]+)"/.exec(line);
    if (file) skipping = /\/(_pyodide|pyodide)\//.test(file[1]);
    else if (!/^\s/.test(line)) skipping = false; // 沒有縮排：「Traceback」那一行或錯誤本身
    // Pyodide 內部那一層：File 那一行和它底下所有縮排的行（程式碼、Python 3.14 的「...<10 lines>...」、^^^）
    if (skipping) continue;
    kept.push(line);
  }
  if (kept.length <= maxLines) return kept.join("\n");
  // 太長（套件內部好幾層）：留開頭（AI 的程式那一層）和最後幾行（真正出錯的地方與錯誤訊息）
  const head = kept.slice(0, 6);
  const tail = kept.slice(-(maxLines - head.length - 1));
  return [...head, `    ...（省略 ${kept.length - head.length - tail.length} 行套件內部的呼叫紀錄）...`, ...tail].join("\n");
}
