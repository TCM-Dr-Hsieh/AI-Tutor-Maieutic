// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 線型那一組按鈕（SPEC §11.2.4）：圖案視窗與手寫草稿共用。實線、短虛線、長虛線。
 * 有選到可以改線型的圖形時顯示它的線型、按了改它；沒有選到時設定之後畫的圖形。
 */
import { DASH_OPTIONS, type DashKind } from "./dash";

export default function LineStyleControls(p: { dash: DashKind; onDash(kind: DashKind): void; className?: string }) {
  return (
    <div className={`fe-dash ${p.className ?? ""}`} role="group" aria-label="線型">
      {DASH_OPTIONS.map((o) => (
        <button
          key={o.kind}
          type="button"
          className={`fe-tool ${p.dash === o.kind ? "on" : ""}`}
          aria-pressed={p.dash === o.kind}
          title={o.title}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => p.onDash(o.kind)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
