// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 設定裡的「🎨 外觀」（SPEC §7.5）：15 個色調與三種字體大小。
 * 每個色調用一張小縮圖表示（左欄、白板、對話欄與主色）；點了就先套用看看，按「儲存」才保留（SettingsDialog）。
 * 色調用原生的單選按鈕（藏起來，外面包縮圖）：Tab 只進到目前的色調，方向鍵切換並預覽。
 */
import { FONT_SCALE, fontSizeOf, THEMES, themeOf, themeVars, type FontSize, type ThemeId } from "../lib/theme";

const FONT_LABEL: Record<FontSize, string> = { s: "小", m: "中", l: "大" };

export default function AppearanceSettings(props: { theme: ThemeId; fontSize: FontSize; onTheme(v: ThemeId): void; onFontSize(v: FontSize): void }) {
  const current = themeOf(props.theme).id;
  const size = fontSizeOf(props.fontSize);
  return (
    <fieldset className="speech-group appearance">
      <legend>🎨 外觀</legend>
      <div className="theme-grid" role="radiogroup" aria-label="色調">
        {THEMES.map((t) => {
          const v = themeVars(t);
          const on = t.id === current;
          return (
            <label key={t.id} className={on ? "theme-tile on" : "theme-tile"}>
              <input type="radio" name="appearance-theme" className="theme-radio" value={t.id} checked={on} onChange={() => props.onTheme(t.id)} />
              <span className="theme-mini" aria-hidden="true">
                <span style={{ background: v["side-bg"] }}>
                  <i style={{ background: v["side-select"] }} />
                </span>
                <span className="theme-mini-board" />
                <span style={{ background: v["chat-bg"] }}>
                  <i style={{ background: v.accent }} />
                </span>
              </span>
              <span className="theme-name">{t.name}</span>
            </label>
          );
        })}
      </div>
      <div className="font-size-row" role="radiogroup" aria-label="字體大小">
        <span>字體大小</span>
        {(Object.keys(FONT_SCALE) as FontSize[]).map((k) => (
          <label key={k} className="inline-check">
            <input type="radio" name="appearance-font-size" value={k} checked={size === k} onChange={() => props.onFontSize(k)} /> {FONT_LABEL[k]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
