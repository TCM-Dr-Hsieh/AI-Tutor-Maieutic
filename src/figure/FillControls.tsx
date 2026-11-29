// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 填色那一組按鈕（SPEC §11.2、§12.6）：圖案視窗與手寫草稿共用。
 * 「無」＋顏色（和線的顏色一樣）、濃淡（淡／中／深／實）、無框線。
 * 有選到可以填色的圖形時顯示它的狀態、按了改它；沒有選到時設定之後畫的封閉圖形。
 */
import { FILL_LEVELS, nearestLevel, type FillChoice } from "./fill";

export interface FillControlsProps {
  colors: string[];
  /** 顏色的名稱（說明文字用）；沒給就用色碼 */
  names?: string[];
  fill: FillChoice | null;
  /** 濃淡：沒有填色時顯示「下次填色用的濃淡」 */
  alpha: number;
  outline: boolean;
  onFill(color: string | null): void;
  onAlpha(alpha: number): void;
  onOutline(on: boolean): void;
  className?: string;
}

export default function FillControls(p: FillControlsProps) {
  const current = p.fill?.color.toLowerCase();
  const level = nearestLevel(p.fill?.alpha ?? p.alpha);
  return (
    <div className={`fe-fill ${p.className ?? ""}`} role="group" aria-label="填色">
      <span className="fe-fill-label" aria-hidden>
        填色
      </span>
      <button type="button" className={`fe-swatch none ${p.fill ? "" : "on"}`} onClick={() => p.onFill(null)} title="不填色" aria-label="不填色" />
      {p.colors.map((c, i) => {
        const name = p.names?.[i] ?? c;
        return (
          <button
            key={c}
            type="button"
            className={`fe-swatch ${current === c.toLowerCase() ? "on" : ""}`}
            style={{ background: c }}
            onClick={() => p.onFill(c)}
            title={`填色：${name}`}
            aria-label={`填色 ${name}`}
          />
        );
      })}
      <select value={level} onChange={(e) => p.onAlpha(Number(e.target.value))} aria-label="填色的濃淡" title="填色的濃淡">
        {FILL_LEVELS.map((l) => (
          <option key={l.alpha} value={l.alpha}>
            {l.label} {Math.round(l.alpha * 100)}%
          </option>
        ))}
      </select>
      <button
        type="button"
        className={`fe-tool ${p.outline ? "" : "on"}`}
        disabled={!p.fill}
        onClick={() => p.onOutline(!p.outline)}
        title={p.fill ? "無框線：只留填色，不畫外框（再按一次框線回來）" : "先選一個填色才能拿掉框線（不然圖形會看不見）"}
        aria-pressed={!p.outline}
      >
        ▢ 無框線
      </button>
    </div>
  );
}
