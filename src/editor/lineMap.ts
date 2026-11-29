// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板實際的修改 → 留下了哪幾行（KeptLines：修改後的每一行是修改前的第幾行，新的行 null；
 * docs/review/mixed-shapes.md §49）。逐行作者（history.ts 的 advanceBlame）照這個對，不用比對文字：
 * 一樣的兩行刪了哪一個照實際的修改（第 40 輪審查：AI 刪了自己那張圖，留下的學生那張被標成 AI；
 * 「看完整詳解」的保護學生內容也因此放行刪除學生的圖）
 */
import { MapMode, type ChangeSet, type Text } from "@codemirror/state";
import type { KeptLines } from "../lib/lineOps";

/**
 * 修改前的每一行，照修改對應到修改後的位置（被刪的沒有位置）；剛好是修改後完整的一行、文字一字不差的才算留下。
 * 開頭、結尾接了字（同一行多了字）、和前後行併成一行的都算改過。CodeMirror 實測：整行插在前面、後面時原本的行跟著移動
 */
export function keptLines(before: Text, changes: ChangeSet, after: Text): KeptLines {
  const kept: KeptLines = new Array(after.lines).fill(null);
  for (let i = 1; i <= before.lines; i++) {
    const line = before.line(i);
    const from = changes.mapPos(line.from, 1, MapMode.TrackDel);
    const to = changes.mapPos(line.to, -1, MapMode.TrackDel);
    if (from === null || to === null || to - from !== line.length) continue;
    const now = after.lineAt(from);
    if (now.from !== from || now.to !== to || now.text !== line.text) continue;
    // 空的行可能對到同一行（刪了兩個空行中的一個）：先到的算
    if (kept[now.number - 1] === null) kept[now.number - 1] = i - 1;
  }
  return kept;
}
