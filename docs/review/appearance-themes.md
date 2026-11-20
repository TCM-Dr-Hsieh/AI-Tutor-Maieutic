# 外觀：色調與字體大小（修改說明，給檢查者）

> 2026-11-20 整理。這份文件說明 `main` 上**還沒 commit** 的修改，給另一個 AI 檢查。
> 規格以 `SPEC.md` §7.5 為準；這份文件說明**實作**怎麼做、在哪裡、哪些地方值得特別檢查。

---

## 0. 給檢查者

### 0.1 狀態

- 基準 commit：`82f12ba`（休息提醒與家教的結束提示）。
- 修改都還在工作目錄：
  - 9 個既有檔案修改（+399／−238 行，大部分是兩個 CSS 檔的機械式替換）。
  - 3 個新檔案：`src/lib/theme.ts`、`src/lib/theme.test.ts`、`src/components/AppearanceSettings.tsx`。
  - 還有這份文件。
- 還沒有 commit，也還沒有推送。

### 0.2 怎麼跑檢查

```powershell
npx tsc --noEmit -p tsconfig.json
npx vitest run
npm run build
```

目前結果：
- tsc 無錯誤。
- 81 個測試檔、799 個測試全部通過，其中新增 33 個在 `src/lib/theme.test.ts`。
- build 成功。

build 的 `INEFFECTIVE_DYNAMIC_IMPORT`（`src/chem/render.ts`）與 3Dmol 的 `eval` 警告是基準 commit 就有的。

### 0.3 注意事項

- **不要對這個 repo 跑 Prettier 或其他自動排版**：專案沒有 Prettier 設定，排版工具會改寫整個檔案。
- 瀏覽器開發版的資料在 OPFS，內建瀏覽器有時會清空。要重新匯入測試包，先執行：

  ```js
  window.__aiTutorDev.importZipFromUrl('/playground/test-pack/dist/tcm-clinical-topics-7c41e9-1.0.0.zip')
  ```

  再按「取代並匯入」。

---

## 1. 使用者的要求與定案

### 1.1 原始要求

> 加強 UI 的視覺效果，要有一個設定頁面可以設定 5～7 個色調風格……平穩但帶一點輕快的氛圍，字體有三種選擇：大中小。

### 1.2 討論過程

1. 一開始的方向是「左欄深、右欄淺、中欄白」。我提了 6 個色調，又擴充到 12 個，使用者從中選了 6 個深色色調。
2. 之後使用者改要「**左欄淺、中欄白、右欄極淺**」的配置，要我給 15 個選項。
3. 使用者把 15 個全選，並說「**之前的深色色調移除**」。

所以最後是 **15 個淺色色調**，比原本說的 5～7 個多，這是使用者自己選的。

### 1.3 設計題的定案

| 題目 | 定案 |
|---|---|
| 1. 放在哪 | 現有「⚙ 設定」視窗最上面加一區「🎨 外觀」。點了就預覽，按「儲存」才保留，關閉視窗就還原 |
| 2. 色調 | 15 個淺色色調（依序）：雲朵白、棉麻白、月光白、晴空、湖水、抹茶、薰衣草、杏桃、櫻花、珊瑚、檸檬薄荷、海鹽藍、奶茶、紫藤、石墨莓果。預設「晴空」，最接近原本的藍色 |
| 3. 跟著變的 | 左欄、右欄、工具列與外框底色、主色（主要按鈕、連結、選取、焦點、休息提醒橫條、設定視窗、窄螢幕抽屜） |
| 4. 不變的 | 白板純白，白板內文字顏色不變。有意義的顏色不變：紅筆、錯誤、成功、AI 紫色、時間軸的貼上／語音／匯入 |
| 5. 字體大小 | 小／中／大 = 87%／100%／120%（內文約 13／15／18 px），整個介面一起變，預設「中」 |
| 6. 字體的做法 | 不用整頁縮放（zoom，會讓手寫板、裁切、拖曳的座標跑掉），改成每一個 px 字體大小乘上比例 |
| 7. 存在哪 | 和其他設定一樣只存在這台裝置（localStorage `wb.settings.v1`），不放進學習包 |
| 8. 匯出 | 匯出的 PDF 不跟著色調與字體大小 |

另外，我自己決定（使用者沒有特別指定）的幾點：
- **「還原預設模型」不改外觀。** 這個按鈕原本會把整份設定換成預設值。
- **錯誤色改深紅。** 杏桃、珊瑚、奶茶的主色接近原本的錯誤色（橘紅 `#c2410c`），所以這三個色調的錯誤色改用深紅 `#a61b1b`。
- **休息提醒的兩種橫條。** 「提醒」狀態改用主色的淺色系，以前是琥珀色；「休息中」維持綠色。

---

## 2. 實作

### 2.1 色調的計算（`src/lib/theme.ts`）

每個色調只定兩個顏色：`side`（左欄底色）和 `accent`（主色）。少數色調另外定 `danger`。其他變數都由 `themeVars(t)` 算出來，所以 15 個色調的搭配方式一致。

| CSS 變數 | 算法 | 用在哪 |
|---|---|---|
| `--side-bg` | `side` | 左欄底色 |
| `--side-ink` | `mix("#2b2f36", accent, 0.12)`，調深到對 `--side-select` 有 4.5:1 | 左欄一般文字 |
| `--side-strong` | `mix(accent, 黑, 0.38)`，再調深到對 `--side-select` 有 4.5:1 | 品牌名稱、選中節點的文字、滑過圖示 |
| `--side-muted` | `mix("#8a919c", accent, 0.18)`，調深到對 `--side-select` 有 4.5:1 | 小標題、日期、說明文字、圖示 |
| `--side-hover` | `mix(side, accent, 0.07)` | 左欄滑過 |
| `--side-active` | `mix(side, accent, 0.11)` | 目前的刷、目前的專案、徽章、統計條底 |
| `--side-select` | `mix(side, accent, 0.16)` | 選中的節點、選中的專案、總導師按鈕 |
| `--side-fill` | `mix(side, 白, 0.6)` | 左欄的按鈕底（匯出、設定） |
| `--side-line` | `mix(side, "#8f98a6", 0.35)` | 左欄右邊的分隔線、虛線框 |
| `--side-danger` | `danger`，調深到對 `--side-select` 有 4.5:1 | 左欄的刪除類按鈕 |
| `--side-link` | `--accent` 調深到對 `--side-select` 有 4.5:1 | 左欄裡用主色寫的字（`.tree-new`「＋ 新的一刷」） |
| `--chat-bg` | `mix(side, 白, 0.72)` | 右欄（對話）底色 |
| `--accent` | `accent` 先調深到白字有 4.5:1，再調深到對 `--accent-soft` 有 4.5:1 | 主要按鈕、連結、選取 |
| `--accent-hover` | `mix(accent, 黑, 0.15)` | 主要按鈕滑過 |
| `--accent-soft` | `mix(白, 原始 accent, 0.12)` | 淺主色底（快捷按鈕、使用者在框裡選取） |
| `--accent-soft-2` | `mix(白, accent, 0.18)` | 淺主色底的滑過、學習目標框的邊 |
| `--accent-line` | `mix(白, accent, 0.30)` | 主色系的邊框 |
| `--accent-mid` | `mix(白, accent, 0.45)` | 投影片進度條已看完的段 |
| `--accent-ink` | `mix(accent, 黑, 0.45)`，調深到對 `--accent-soft` 有 4.5:1 | 快捷按鈕的字、提醒橫條的字 |
| `--accent-wash` | `mix(白, accent, 0.04)` | 白板目前行、預覽區塊滑過、學習目標框底 |
| `--danger` | `danger ?? "#c2410c"` | 錯誤色（每次套用都會寫，換回沒有 `danger` 的色調時也會改回來） |

說明：
- `darkenTo(color, bg, ratio)` 每次和黑色混 4%，直到對比達到 `ratio`，最多 50 次。
- `contrast()` 用 WCAG 的相對亮度公式計算。

`applyAppearance(s, root = document.documentElement)` 做三件事：
- 把以上變數寫到 `<html>` 的 inline style。
- 設定 `--font-scale`（0.87／1／1.2）。
- 設定 `data-theme`。

不認得的色調 id 或字體大小（舊版、或改壞的設定）用預設值，由 `themeOf`、`fontSizeOf` 處理。

### 2.2 預設值與第一次畫面

- `styles.css` 的 `:root` 是預設色調「晴空」算出來的值，和 `theme.ts` 重複。有測試檢查兩邊一致（§4）。
- `--bg`（`body` 的底色，也就是中欄外框）從 `#eef1f6` 改成 `#ffffff`，因為使用者要求「中欄白」。`--accent` 從 `#2f5bd3` 改成晴空算出來的 `#2b67cc`。
- `src/main.tsx` 在 `createRoot` 之前呼叫 `applyAppearance(loadSettings())`，第一次畫面就是使用者的色調，不會先閃一下預設色調。

### 2.3 把寫死的顏色換成變數

修改前，左欄是寫死的深藍（`#1f2a44`），文字是淺色或 `rgba(255,255,255,…)`。右欄用 `var(--panel)`（白色）。

這次把左欄、右欄、主色系的寫死顏色換成上面的變數。替換腳本逐行比對原始字串，一個字串都沒有對不上。

**`src/styles.css`**

| 選擇器 | 原本 | 改成 |
|---|---|---|
| `.sidebar` | `#1f2a44`／`#dfe5f2` | `--side-bg`／`--side-ink`，另加 `border-right: 1px solid var(--side-line)` |
| `.brand-title` | `#fff` | `--side-strong` |
| `.brand-sub`、`.drawer-close`、`.sidebar section h4`、`.problem-group-title`、`.problem-meta`、`.session-date`、`.session-dot` 的框、`.session-list .icon-btn`、`.session-new` 的字、`.legend`、`.stats .muted`、`.sidebar .muted` | 各種淺藍灰 | `--side-muted` |
| `.problem-btn:hover`、`.session-name:hover`、`.session-list .icon-btn:hover`、`.session-new:hover`、`.side-btn:hover` | `rgba(255,255,255,.07～.12)` | `--side-hover` |
| `.problem-group > ul > li.on` | `rgba(99,140,255,.22)` | `--side-select` |
| `.session-list li.on`、`.badge`、`.stat-bar` | `rgba(255,255,255,.1～.14)` | `--side-active` |
| `.session-name`、`.problem-title`、`.side-btn` 的字 | 淺色 | `--side-ink` |
| `.session-list li.on .session-label`、`.session-list .icon-btn:hover` 的字 | `#fff` | `--side-strong` |
| `.side-btn` 的底 | `rgba(255,255,255,.06)` | `--side-fill` |
| `.session-new` 的虛線框 | `rgba(255,255,255,.25)` | `--side-line` |
| `.side-btn.danger` | `#fdba8c` | `--side-danger` |
| `.session-input` 的框 | `#6b85c9` | `--accent` |
| `.btn.primary:hover` | `#284fbb` | `--accent-hover` |
| `.chip:hover`、`.restart-btn`、`.cm-preview-block:hover`、`.quick button`、`.fe-sel:hover` 的框 | `#c9d6fb`、`#d6def3`、`#c7d7fe` | `--accent-line` |
| `.restart-btn:hover`、`.quick button:hover` | `#dbe5ff` | `--accent-soft-2` |
| `.quick button` 的字 | `#1e3a8a` | `--accent-ink` |
| `.cm-activeLine`、`.cm-preview-block:hover` 的底 | `#f6f8ff`、`#fafbff` | `--accent-wash` |
| `.chat` | `var(--panel)` | `var(--chat-bg)` |
| `.chat-list` | `#fbfcfe` | `var(--chat-bg)` |
| `.break-bar`（提醒） | `#fff7e0`／`#5b4300`／`#f1d58a` | `--accent-soft`／`--accent-ink`／`--accent-line` |

**`src/app/app.css`**

| 選擇器 | 原本 | 改成 |
|---|---|---|
| `.side-empty`、`.project-meta`、`.tree-toggle-space`、`.tree-icon`、`.tree-dot`、`.tree-actions .icon-btn.small`、`.side-collapse`、`.orphan-toggle`、`.orphan-session .tree-text` | 各種淺藍灰 | `--side-muted` |
| `.project-list li.on` | `rgba(255,255,255,.12)` | `--side-active` |
| `.project-btn.selected`、`.tree-row.on`、`.mentor-btn.on` | `rgba(…,.14～.32)` | `--side-select` |
| `.project-btn:hover`、`.tree-row:hover` | `rgba(255,255,255,.06～.08)` | `--side-hover` |
| `.project-btn`、`.tree-label` | 淺色 | `--side-ink` |
| `.tree-row.on .tree-label`、`.tree-actions .icon-btn.small:hover` | `#fff` | `--side-strong` |
| `.tree-row.on .tree-dot`、`.tree-new` | `#9fc0ff` | `--accent` |
| `.tree-rename` | 深底白字 | 白底、`--ink` 字、`--accent` 框 |
| `.objectives`（學習目標框） | `#f4f7ff`／`#dbe4ff` | `--accent-wash`／`--accent-soft-2` |
| `.slides-progress .seg.done`／`.on` | `#9db3f0`／`#c9d6fb` | `--accent-mid`／`--accent-line` |
| `.assess-card` 的框 | `#c7d7fe` | `--accent-line` |

**刻意沒有改的寫死顏色：**
- 狀態類：storage／quiz／examiner／stopped 的提示框、`src-pill`、diff、`tree-badge`、`profile-chip`。
- 紅筆（`#d22`、`cm-rp-*`）、`lock-banner`（紫）、`.fe-tool.ai`（紫）、`.stat-student`／`.stat-agent`／`.stat-paste`。
- `.brand-mark` 的漸層 logo，和 `.session-list li.on .session-dot` 的琥珀色點。
- 使用者訊息泡泡（主色底）裡的 `rgba(255,255,255,…)`：`.msg-thumb`、`.msg-doc`。
- 白板內容的 `.md blockquote`：白板內文字不變。
- 化學鍵選取的 `rgba(37,99,235,…)`。
- 列印（`#print-root`、`.pr-*`）。

### 2.4 字體大小（`--font-scale`）

- 兩個 CSS 檔裡每一個 `font-size: Npx` 都改成 `font-size: calc(Npx * var(--font-scale))`（`styles.css` 75 處、`app.css` 75 處）。
- `font: 14px/1.7 …` 這類簡寫改成 `font: calc(14px * var(--font-scale))/1.7 …`（`app.css` 2 處）。
- `body` 的 15px 也在裡面。
- 以 `em` 寫的字體大小跟著父元素一起變，例如 CodeMirror 的標題（`src/editor/board.ts`）和 KaTeX。

**沒有跟著變的：**
- 投影片用 `cqw`，跟投影片大小走。
- 圖形、化學結構 SVG 裡的 `font-size` 是圖的內容。
- Fabric 畫布、Ketcher 這類第三方元件。
- 列印的 `11pt`。

固定 `px` 的高度、寬度、`line-height` 沒有改。例如 `.tree-badge` 的 `line-height: 18px`，各種 `min-height`，`.icon-btn` 的尺寸。

### 2.5 匯出的 PDF 不受影響

`app.css` 的 `#print-root` 把 `--font-scale` 設回 `1`，並把 `--accent`、`--accent-soft`、`--accent-soft-2`、`--accent-line`、`--accent-mid`、`--accent-ink`、`--accent-wash`、`--danger` 設回原本的預設值。CSS 自訂屬性會繼承，所以 `#print-root` 底下全部用預設值。

Markdown 匯出不含 CSS，不受影響。

### 2.6 設定與設定視窗

- **`src/lib/settings.ts`**：`Settings` 加 `theme: ThemeId` 和 `fontSize: FontSize`，`DEFAULT_SETTINGS` 是 `"sky"`／`"m"`。舊的設定沒有這兩個欄位，`loadSettings` 會用預設值補上。
- **`src/components/AppearanceSettings.tsx`（新）**：
  - fieldset「🎨 外觀」。
  - 15 張色調縮圖：每張是一個 `label`，裡面藏一個原生的 `input type="radio"`（同一個 `name`），外層 `role="radiogroup"`。用鍵盤移到縮圖時，用 `:has(.theme-radio:focus-visible)` 畫焦點框。縮圖用 `themeVars` 算出的左欄、選取、右欄、主色畫成三欄，白板一律白色。
  - 字體大小用三個 `input type="radio"`。
  - 樣式在 `app.css` 的 `.theme-grid`、`.theme-tile`、`.theme-mini`、`.font-size-row`。
  - `.form .font-size-row label` 蓋掉 `.form label` 的直向排列。
- **`src/components/SettingsDialog.tsx`**：
  - 放在 `.form` 最上面。
  - **預覽**：`useEffect(() => applyAppearance(s), [s.theme, s.fontSize])`，選了就套用。
  - **還原**：`useEffect(() => () => applyAppearance(saved.current), [])`，視窗卸載時套回 `props.settings`（用 ref 記最新的 props）。
  - **「還原預設模型」**：保留目前的 `theme`／`fontSize`。
- **`src/app/App.tsx`**：`useEffect(() => applyAppearance(settings), [settings.theme, settings.fontSize])`。

**按「儲存」時的順序：**
1. App 的 `onSave` 同一批 `setSettings(s)` 與 `setDialog(null)`。
2. 設定視窗卸載，它的 cleanup 先套回舊設定。
3. 同一次 commit 裡，App 的 effect 因為 `theme`／`fontSize` 變了，再套用新設定。

React 在同一次 commit 裡，先跑所有 passive effect 的 cleanup，再跑新的 effect，所以最後是新設定。

---

## 3. 檔案對照表

| 檔案 | 內容 |
|---|---|
| `src/lib/theme.ts`（新） | 15 個色調、顏色計算、對比、`applyAppearance` |
| `src/lib/theme.test.ts`（新） | 33 個測試（§4） |
| `src/components/AppearanceSettings.tsx`（新） | 設定裡的「🎨 外觀」 |
| `src/components/SettingsDialog.tsx` | 放入外觀區塊、預覽與還原、「還原預設模型」保留外觀 |
| `src/lib/settings.ts` | `theme`、`fontSize` 欄位與預設值 |
| `src/editor/board.ts` | 白板 Markdown 連結語法的顏色固定為 `BOARD_LINK`（第二輪） |
| `src/main.tsx` | 第一次畫面前套用外觀 |
| `src/app/App.tsx` | 設定改變時套用外觀 |
| `src/styles.css` | `:root` 變數、左欄／右欄／主色系換成變數、字體比例 |
| `src/app/app.css` | 同上；外觀區塊的樣式；`#print-root` 改回預設值 |
| `SPEC.md` | §7.5 外觀 |
| `docs/user-guide.md` | 設定的「🎨 外觀」；「還原預設模型」不改外觀 |

---

## 4. 已經做過的驗證

### 4.1 自動測試（`src/lib/theme.test.ts`，第一輪 30 個，第二輪後 32 個，第三輪後 33 個）

- 15 個色調的名稱與順序；預設是 `sky`、`m`。
- **每個色調**（15 個各一個測試）：下列 11 組文字與底色的對比都在 4.5:1 以上：
  - 主色上的白字；淡主色底上的主色字；
  - 快捷按鈕的字（含滑過）；
  - 左欄文字（一般、滑過、目前的刷）；選中的節點；
  - 左欄的說明文字；左欄的刪除；
  - 右欄文字。
- 版面：
  - 左欄淺（對白色的對比小於 1.2）；
  - 右欄比左欄更接近白色；
  - `--bg` 是白色。
- 只有杏桃、珊瑚、奶茶改了錯誤色。
- `styles.css` 的 `:root` 和 `themeVars(晴空)` 完全一致。
- 左欄舊的寫死顏色都不在了；`.sidebar` 用 `--side-bg`，`.chat` 用 `--chat-bg`。
- 字體大小：
  - 比例是 0.87／1／1.2；
  - 兩個 CSS 檔裡沒有沒乘比例的 `px` 字體大小；
  - `body` 是 `calc(15px * var(--font-scale))`。
- `#print-root` 把 `--font-scale` 與主色、錯誤色設回預設。
- `applyAppearance`：
  - 寫入變數與比例；
  - 換回沒有 `danger` 的色調時錯誤色也改回來；
  - 不認得的值用預設；舊設定讀出預設值。
- 設定視窗（jsdom 實際 render `SettingsDialog`）：
  - 點了立刻套用、`aria-checked` 正確；
  - 「儲存」把外觀傳給 `onSave`；
  - 沒儲存就卸載會還原；
  - 「還原預設模型」保留外觀。

**突變測試**：故意改壞 8 處，測試都抓得到：
1. 拿掉視窗卸載的還原。
2. 「還原預設模型」不保留外觀。
3. 不寫 `--danger`。
4. 主色不調深。
5. 說明文字不調深。
6. `#print-root` 不重設字體比例。
7. `.chat` 改回 `--panel`。
8. 預設設定拿掉 `theme`。

### 4.2 實際操作（內建瀏覽器，瀏覽器開發版）

- 晴空＋中：左欄 `#eaf1fb`、中欄白、右欄 `#f9fbfe`，教學筆記的三欄畫面正常。
- 杏桃＋大：字體放大、按鈕主色、錯誤色，畫面正常。
- 設定視窗：
  - 15 張縮圖正常；
  - 點「湖水」「大」立刻套用；
  - 按「取消」回到原本的色調與比例，localStorage 不變；
  - 按「儲存」後 localStorage 存了新的色調，重新整理後仍是新的色調。
- 窄螢幕（700×520）：左欄抽屜是淺色，字看得清楚。

---

## 5. 沒有驗證到的地方

- **桌面版（Tauri）沒有實際跑**。WebView2（Chromium）支援 `calc()` 裡用 `var()` 當 `font-size`，理論上沒問題。
- 15 個色調**沒有每一個都在實際 App 裡看過**，只看了晴空、杏桃、湖水、石墨莓果。其他色調是用同一套算法，對比有測試。
- 「小」字體沒有在實際 App 裡看過。
- 沒有逐頁看過的畫面：
  - 專案封面、影片頁、投影片播放器；
  - 學習總導師；
  - 圖形編輯器、化學編輯器（Ketcher）；
  - 匯出視窗、口試、評分卡；
  - 窄螢幕的對話抽屜。
- 沒有實際匯出 PDF 確認顏色與字體（只有 CSS 的測試）。
- Windows 高對比模式。

---

## 6. 建議檢查的重點

### 6.1 有沒有漏掉的寫死顏色

- 左欄原本是深底淺字。如果還有元件在左欄裡用 `#fff`、淺色字或 `rgba(255,255,255,…)`，在淺色左欄上會看不到。我是用「CSS 檔裡的色碼 + 所在選擇器」逐一判斷的。
- 請特別看三種來源：
  - 左欄裡用了**別的檔案或共用 class** 的元件，例如 `.icon-btn`、`.chip` 在左欄裡的樣子；
  - TSX 的 inline style；
  - 學習總導師的左欄列表（`.mentor-*`）。
- 主色系是否還有舊的藍色（`#2f5bd3` 系列：`#c9d6fb`、`#dbe5ff`、`#e6edff`……）留在 UI 上，套用其他色調時變成「藍色混在別的色調裡」。

### 6.2 中欄改成白色以後

- `--bg` 原本是淺灰藍，白色的卡片（題目卡、白板、封面頁的區塊）靠底色和淡陰影分開。現在底色是白色，卡片的邊界只剩 `--shadow`（透明度 0.06）。
- 請看有沒有地方變得分不出區塊，或原本依賴 `body` 底色的元件看起來怪怪的。

### 6.3 字體放大（120%）時

- 固定 `px` 高度、寬度、`line-height` 的元件，字放大後會不會被裁掉或擠出來，例如：
  - `.tree-badge` 的 `line-height: 18px`；
  - `.icon-btn`、工具列按鈕、`.session-list .icon-btn.small`；
  - 設定視窗的縮圖、對話的快捷按鈕、休息提醒橫條；
  - 左欄（寬度固定，可拖曳）的長標題。
- 87% 時有沒有字小於 11px 而難以閱讀：原本 12px 的字變成約 10.4px，原本 10.5px 的 `.session-date` 變成約 9.1px。

### 6.4 預覽與還原

- §2.6 的 cleanup 與 effect 順序是否在所有情況下都正確。例如：
  - 開著設定視窗時 App 卸載；
  - 按「儲存」但 AI 正在工作，先跳出確認（`confirmStop`），使用者再取消；
  - StrictMode 開發模式的 effect 重跑。
- `saved.current` 用 render 時的 `props.settings`；視窗開著時設定被別的地方改掉，關閉時會還原成新的設定。這是否合理。

### 6.5 色彩與無障礙

- 對比只檢查了**文字**（4.5:1）。非文字的元件，例如左欄分隔線 `--side-line` 對 `--side-bg`、縮圖的框、選取底色，沒有檢查 WCAG 1.4.11 的 3:1。
- 薰衣草（`#6656cd`）、月光白（`#5a54d6`）、紫藤（`#8f49b1`）的主色和 AI 的紫色（`#8b5cf6`，時間軸、統計條、鎖定提示）接近。使用者是看過預覽選的，我沒有調整色相。
- 櫻花、石墨莓果的主色（粉紅、莓果紅）和紅筆（`#d22`）是否容易混淆。
- ~~色調縮圖沒有實作方向鍵切換~~：第二輪已改成原生單選按鈕（§7）。

### 6.6 其他

- `styles.css` 的 `:root` 和 `theme.ts` 重複了晴空的值，改算法時兩邊都要改；有測試會擋。
- `--accent` 的預設值從 `#2f5bd3` 變成 `#2b67cc`，所有用 `var(--accent)` 的地方顏色略有不同。
- 「還原預設模型」原本會把**整份設定**（包括休息提醒、語音、影片、語意搜尋）換成預設值，這次只讓外觀保留。其他欄位的行為沒有改（基準 commit 就是這樣）。

---

## 7. 第二輪審查（2026-11-20）的修正

檢查者在 Edge 操作正式版，找到 3 個問題（都是 P3），三個都照建議修。

### 7.1 選取專案後，左欄小字的對比不到 4.5:1

- **原因**：`--side-muted` 只對左欄的底色（`--side-bg`）調深。選取的專案、節點用的是更深的底色，例如專案的版本與適用對象（`.project-meta`），實測只有 3.66～3.90:1。
- **修正**（`theme.ts`）：
  - 左欄所有的字（`--side-ink`、`--side-strong`、`--side-muted`、`--side-danger`）都改成對左欄**最深的底色** `--side-select` 調深。這樣在一般、滑過、目前的刷、選中的項目上都夠。
  - 同一類的問題還有一個：「＋ 新的一刷」（`.tree-new`）直接用 `--accent` 當字色，在選中的專案底色上只有 3.7～4.0:1。新增 `--side-link`（主色對 `--side-select` 調深），`.tree-new` 改用它。
  - `styles.css` 的 `:root` 預設值重新產生。
- **測試**：每個色調都檢查左欄的 5 種字 × 左欄的 5 種底色（一般、滑過、目前的刷、選中、按鈕），對比都要在 4.5:1 以上。
- **實測**：晴空、石墨莓果、湖水的專案版本文字，在選中的專案上是 4.87～4.99:1。

### 7.2 用鍵盤選色調要逐張按 Tab

- **修正**（`AppearanceSettings.tsx`、`app.css`）：
  - 縮圖改成 `label` 包一個藏起來的原生單選按鈕（`name="appearance-theme"`；字體大小是另一組 `appearance-font-size`）。
  - 縮圖的樣式改用 `.theme-grid .theme-tile`，蓋過設定視窗的 `.form label`。
  - 用鍵盤移到縮圖時畫焦點框。
- **實測**：
  - 從關閉按鈕按一次 Tab，直接到目前的色調（晴空），有焦點框。
  - 按右方向鍵，選到湖水並立刻預覽。
  - 再按 Tab，直接到字體大小，不會經過其他 14 張縮圖。
- **測試**：15 個色調是同一組原生單選按鈕、只有目前的色調被選取、字體大小是另一組、選了就預覽。

### 7.3 白板連結語法會變色；游標所在行一直是 CodeMirror 的淺藍

- **連結**：`board.ts` 的 Markdown 語法上色，連結原本用 `var(--accent)`，會跟著色調變。改成固定的 `BOARD_LINK = "#2f5bd3"`（原本的主色），符合「白板內文字的顏色不變」。
- **游標所在行**：
  - 原因：我寫的 `.cm-activeLine { background: var(--accent-wash) }` 一直沒有生效。CodeMirror 內建的 `.ͼ2 .cm-activeLine`（`#cceeff44`）優先權比較高，而且比 `styles.css` 晚加進頁面。
  - 修正：改成 `.board-host > .cm-editor .cm-line.cm-activeLine`。
  - 實測：晴空、石墨莓果、湖水分別是 `#f7f9fd`、`#fcf7f9`、`#f5f9f9`（各自的 `--accent-wash`）。
- **測試**：語法上色裡沒有用 `var(--accent…)` 當顏色；游標所在行的選擇器存在。

### 7.4 驗證

- tsc 無錯誤；Vitest 81 個檔案、798 個測試全部通過；build 成功。
- **突變測試**：這輪的修正故意改壞 6 處，測試都抓得到：
  1. 說明文字改回對 `--side-bg` 調深。
  2. `--side-link` 不調深。
  3. `.tree-new` 改回 `--accent`。
  4. 連結改回 `var(--accent)`。
  5. 游標所在行改回原本的選擇器。
  6. 每張縮圖用不同的 `name`。

---

## 8. 第三輪審查（2026-11-20）的修正

檢查者複測第二輪的三項修正都通過，另外找到 1 個窄視窗的鍵盤操作問題（P3），照建議修。

### 8.1 方向鍵切換色調時，選中的縮圖名稱可能被裁掉

- **重現**：
  - 360×540 視窗、「大」字體，從「抹茶」按右方向鍵到「薰衣草」。
  - 縮圖下緣在 472px，設定視窗可見範圍的下緣在 459px，名稱被切掉（390×600 切到「櫻花」也會）。
- **原因**：
  - 藏起來的單選按鈕只有 1×1px，位在縮圖的左上角。
  - 方向鍵移動焦點時，瀏覽器只把這個 1px 的按鈕捲進畫面，縮圖下面的名稱可能還在外面。
- **修正**（`app.css` 的 `.theme-radio`）：
  - 單選按鈕改成蓋滿整張縮圖，再往外 6px 包住焦點框：`position: absolute; inset: -6px`。仍然 `opacity: 0`、`pointer-events: none`。
  - 這樣瀏覽器把有焦點的按鈕捲進畫面時，整張縮圖（含名稱與焦點框）會一起捲進來。不用另外寫 JavaScript。
  - 檢查者建議的是 focus 時呼叫 `scrollIntoView`。改 CSS 的效果一樣，而且滑鼠點縮圖時不會多捲一次。
- **實測**（360×540、大字體）：
  - 從抹茶按右方向鍵一路到石墨莓果，共 9 次。每一張縮圖連同焦點框都完整在可見範圍內，下緣留 2px。
  - 再按左方向鍵 14 次回到雲朵白，上緣留 2px。
  - 預覽一樣跟著切換。
  - 滑鼠點縮圖的中央（點到的是縮圖的內容，不是藏起來的按鈕）仍然能選取。
- **測試**：`.theme-radio` 是 `inset: -6px`（不是 1px），焦點框是 2px 往外 2px，縮圖是定位的基準。
  - 把 CSS 改回 1px，測試會失敗。
  - jsdom 不會捲動，所以捲動本身只有實測。

### 8.2 驗證

- tsc 無錯誤；Vitest 81 個檔案、799 個測試全部通過；build 成功。
