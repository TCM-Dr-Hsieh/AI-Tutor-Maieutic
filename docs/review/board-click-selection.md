# 白板：圖片下面的字點不準、來源標記歪掉；選取看不清楚（2026-11-26）

## 基本資訊

- 基準：`33794bc`（桌面版手動檢查清單）。這裡說明的修改**都還沒有提交**：`src/editor/livePreview.ts`、`src/editor/redPen.ts`、`src/styles.css`、`SPEC.md`，測試 `src/editor/previewLayout.test.ts`（新）、`src/lib/theme.test.ts`；第一次複查加了 `src/editor/remeasure.ts`（新）與 `src/editor/board.ts`。
- 來源：使用者安裝 v0.1.0 之後手動測試回報兩個問題。
  1. 白板上有圖片的筆記，圖片下面的幾行字用滑鼠點不準：要點在文字上方一點，甚至點到上一行才選得到；左邊綠色的「語音輸入」來源標記也稍微歪掉，沒有對準那幾行。
  2. 選取白板上的一段文字時，底色變暗的程度很不明顯，看不清楚選了哪些字。
- 使用者定案：兩個問題都照建議修；第 1 項用「外層用內距保留間距＋尺寸監聽」（不是直接拿掉間距）。
- 由同一個 subagent 檢查過兩輪：第一輪找到紅筆旁註也有同樣的問題（已修），第二輪同意結案。

---

## 1. 點不準、來源標記歪掉

### 原因

- 白板的預覽區塊（圖、公式、表格、影片、工具圖）外框 `.cm-preview-block` 有 `margin: 4px 0`；紅筆旁註 `.cm-rp-notes` 有 `margin: 2px 0 8px 4px`。這兩種都是 CodeMirror 的區塊小工具（block widget）。
- CodeMirror 量區塊的高度時用它的 DOM 外框，**不含 margin**。所以每經過一個預覽區塊，下面的字就比 CodeMirror 記的位置多往下 8px；每一組紅筆旁註多往下 10px。區塊越多偏得越多。
- 點擊時 CodeMirror 照它記的位置判斷點到哪一行，所以會點到下面的行。左邊的來源標記（語音、AI、貼上）是側欄的標記，位置也照同一份記錄排，所以一起歪。
- 另外：區塊畫好之後才變高（例如大圖慢慢載入、字型晚一點載入）時，DOM 沒有變動，CodeMirror 的 DOM 監聽看不到，要等下一次捲動或編輯才會重新量。

### 重現（開發版，瀏覽器）

快速學習的筆記放 6 個公式區塊，中間夾幾行字。每一行量「畫面上的位置 − CodeMirror 記的位置」，並在那一行文字的正中間呼叫 `posAtCoords`：

| 行 | 上面有幾個區塊 | 修正前的偏移 | 修正前點到 | 修正後的偏移 | 修正後點到 |
|---|---|---|---|---|---|
| 7 | 1 | 8px | 7 | 0 | 7 |
| 13 | 2 | 16px | **14** | 0 | 13 |
| 19 | 3 | 24px | **20** | 0 | 19 |
| 31 | 5 | 40px | **33** | 0 | 31 |
| 37 | 6 | 48px | **39** | 0 | 37 |

修正前只把 `.cm-preview-block` 的 margin 改成 0（注入樣式），偏移就全部變成 0。

### 修法

- `src/editor/livePreview.ts`：加 `outerBlock(view, inner)`。預覽區塊的 DOM 外面包一層 `div.cm-preview-outer`，上下間距由外層的內距提供（`padding: 4px 0`），不用 margin。
  - 外層掛 `ResizeObserver`，量的是裡面的區塊，大小變了就呼叫 `view.requestMeasure()`。沒有 `ResizeObserver` 的環境照樣畫得出來。
  - 外層的 `_destroy`：關掉監聽，再做裡面原本的清理（`keepRendered` 的釋放、影片的清理）。
  - 圖、公式、表格、工具圖：`BlockWidget.toDOM` 回傳 `outerBlock(view, wrap)`。影片：`outerBlock(view, videoDOM(...))`。
  - 裡面的類名（`.cm-preview-block`、`.cm-preview-figure`、`.cm-preview-video`）不變，現有的程式、測試照樣找得到。
- `src/editor/redPen.ts`：`NotesWidget.toDOM` 外面包一層 `div.cm-rp-notes-outer`（`padding: 2px 0 8px`）。左邊 4px 的 margin、紅線、內距留在內層，外觀不變。原本掛在內層、阻止點擊移動游標的 `mousedown`，改掛在外層，內距那一圈也一樣。旁註只有文字，不加尺寸監聽。
- `src/styles.css`：`.cm-preview-outer { padding: 4px 0 }`、`.cm-preview-block` 拿掉 margin；`.cm-rp-notes-outer { padding: 2px 0 8px }`、`.cm-rp-notes` 只留 `margin-left: 4px`。

### 驗證

- 上面的表格：修正後每一行的偏移都是 0，點哪一行就是哪一行。
- 尺寸監聽：只在 `<head>` 加樣式把所有預覽區塊撐高（白板裡的元素沒有任何變動，CodeMirror 的 DOM 監聽看不到），區塊從 56px 變成 145px；有呼叫 `requestMeasure`，偏移仍然是 0。
- 紅筆旁註沒有在瀏覽器實測（要 AI 批改或內部的 effect 才放得上去），靠結構測試、樣式測試，以及和預覽區塊同一個原因、同一個做法。

---

## 2. 選取看不清楚

### 原因

1. **游標所在那一行的底色蓋住選取**：白板開了「目前這一行」的底色（`.cm-activeLine`，`var(--accent-wash)`，不透明）。CodeMirror 把選取的底色畫在文字後面的一層（`.cm-selectionLayer`，z-index −2），行的底色在它上面，所以游標所在那一行的選取被整個蓋住。選同一行裡的字時，選取**完全看不到**；選好幾行時，最後一行（游標停的那一行）看不到。
2. **選取的顏色本來就淡**：白板沒有自訂選取的顏色，用 CodeMirror 預設的淡紫灰（`#d7d4f0`），白底上不明顯，也不跟著色調。

### 重現（開發版）

- 選第 13 行裡的「3 段文字」：截圖完全沒有底色；注入樣式把 `.cm-activeLine` 的底色改成透明之後，出現淡紫色的底。
- 選第 1～7 行：第 1～6 行有淡紫色的底，第 7 行（游標所在）沒有。

### 修法（`src/styles.css`）

- 游標所在那一行：`color-mix(in srgb, var(--accent) 4%, transparent)`（半透明，看起來和原本的 `--accent-wash` 一樣），選取透得出來。
- 選取的底色跟著色調的主色：
  - 有焦點：`.board-host > .cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground` → 主色 28%。
  - 沒有焦點：`.board-host > .cm-editor .cm-scroller > .cm-selectionLayer .cm-selectionBackground` → 主色 16%。
  - 選擇器比 CodeMirror 內建的（`.ͼ2.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground`，5 個 class；沒有焦點的 `.ͼ2 .cm-selectionBackground`）更具體。
- 每一條前面都有一行固定的 rgba（預設色調）當不支援 `color-mix` 時的備援；桌面版的 WebView2（Chromium 111 以上）支援。
- 只套用在白板（`.board-host > .cm-editor`）。

### 驗證

- 截圖：同一行裡選「1 段文字」，有明顯的藍色底（那一行就是游標所在的行）；選第 1～7 行，每一行都看得到，第 7 行選到的「第 2 」也有底色。
- 計算後的顏色：選取 `color(srgb 0.17 0.40 0.80 / 0.28)`、游標所在那一行 `… / 0.04`（預設色調「晴空」）。

---

## 第一次複查的修正（2026-11-26；1 個 P2，修了）

複查確認固定字級時，公式、圖片、紅筆旁註下方的點擊位置與來源標記都對得上，15 個色調的選取底色都跟著主色變。另外重現 1 個 P2；查證屬實，修了。

| # | 問題 | 原因 | 修法 |
|---|---|---|---|
| P2 | 切換字級後，紅筆旁註下方仍可能點錯行：字級從「中」改成「大」，旁註變高，CodeMirror 沒有更新行座標，第一組旁註下方偏了約 113px，點第 3 行落到第 4 行（手動請 CodeMirror 重新量後恢復） | 字級是 `--font-scale`（設定的「外觀」），白板的字、紅筆旁註都用它算大小。改字級時白板裡的元素沒有變動（CodeMirror 的 DOM 監聽看不到）；捲動框的大小也可能不變（CodeMirror 自己只監聽捲動框）。預覽區塊這次有自己的尺寸監聽，紅筆旁註與一般的文字行沒有 | 加 `src/editor/remeasure.ts` 的 `remeasureOnResize`（ViewPlugin）：白板的內容區（`view.contentDOM`）掛一個 `ResizeObserver`，大小變了就 `requestMeasure()`；白板關掉時關掉監聽。`BoardController` 的擴充加上它。字級、紅筆旁註、文字行、區塊的大小變化都涵蓋（預覽區塊原本的監聽留著：一個變高、另一個變矮、內容區總高度不變的情況靠它） |

- 重現（開發版，只有 30 行文字、沒有區塊，免得區塊的監聽幫忙重新量）：
  - 修正前：「中 → 大」沒有偏（內容變高，捲動框跟著變高，觸發 CodeMirror 自己的監聽）；「大 → 中」第 5、15、25 行偏 −18、−63、−107px，點到第 4、13、21 行。
  - 修正後：「中 → 大 → 中 → 小」每一次每一行的偏移都是 0，點哪一行就是哪一行。
- 測試：`src/editor/previewLayout.test.ts` 加 1 個（用 `BoardController` 建真的白板：內容區有尺寸監聽、觸發時呼叫 `requestMeasure`、白板關掉時關掉監聽），修正前失敗。
- **突變測試 4 個，都抓到**：白板沒掛內容區的監聽、不看內容區、內容區變了不重新量、白板關掉時不關監聽。
- SPEC §9 補上。
- 全部 2,508 個通過、8 個跳過；tsc、build、`git diff --check` 通過。

## 測試

- `src/editor/previewLayout.test.ts`（新，6 個；jsdom 量不到版面，只測結構、監聽與樣式表）：
  - 圖、公式、影片區塊都包在外層裡，外層直接放在內容區底下，裡面是原本的區塊（類名不變）；沒有區塊直接放在內容區底下。
  - 每個區塊一個尺寸監聽，量的是裡面的區塊；監聽觸發時呼叫 `requestMeasure`（CodeMirror 自己也有一個看捲動框的監聽，不算）。
  - 區塊拿掉時關掉它的監聽。
  - 沒有 `ResizeObserver` 的環境照樣畫得出來。
  - 樣式表：`.cm-preview-outer` 有 `padding: 4px 0`、沒有 margin；`.cm-preview-block` 沒有 margin；`.cm-rp-notes-outer` 有 `padding: 2px 0 8px`、沒有 margin；`.cm-rp-notes` 沒有上下 margin。
  - 紅筆旁註：兩行有紅筆時，內容區底下有兩個外層，各包一個 `.cm-rp-notes`。
- `src/lib/theme.test.ts`：游標所在那一行的檢查改成新的半透明寫法（仍然跟著主色、蓋得過 CodeMirror 內建的）；加一個選取底色的檢查（有焦點 28%、沒有焦點 16%、選擇器）。
- **突變測試 13 個，都抓到**（前景跑、改完逐位元組比對還原）：
  - 預覽區塊（6）：圖與公式區塊不包外層、影片區塊不包外層、不掛尺寸監聽、尺寸變了不重新量、拿掉時不關監聽、拿掉時不做裡面的清理（現有的區塊重用測試抓到）。
  - 樣式（4）：游標所在那一行照舊不透明、選取照舊用預設的淡色、外層用 margin、區塊照舊有 margin（後兩個第一次沒抓到：jsdom 不載入樣式表，補了讀樣式檔的檢查）。
  - 紅筆旁註（3）：不包外層、照舊有上下 margin、外層沒有內距。
- 全部 **2,507 個通過**、8 個跳過；`npx vitest run` 的 exit code 是 0。tsc、build、`git diff --check` 通過。
- SPEC §9（白板，即時預覽那一條後面）加兩條：白板上的區塊不用 margin 的原因與做法；選取的底色與游標所在那一行的底色。

## 怎麼自己驗證

- `npx vitest run src/editor/previewLayout.test.ts src/lib/theme.test.ts`；全部：`npx vitest run`、`npx tsc --noEmit -p .`、`npm run build`。
- 開發版（`npm run dev`，或預覽伺服器 `app-dev`，port 5183）：開一份筆記，白板放幾個 `$$ … $$` 公式或圖片，下面寫幾行字。在瀏覽器主控台：
  - 取得 view：`const c = document.querySelector(".board-host .cm-content"); const view = c.cmView?.view ?? c.cmTile?.view;`
  - 每一行：`el.getBoundingClientRect().top − (view.lineBlockAt(view.posAtDOM(el)).top + view.documentTop)` 應該是 0；`view.posAtCoords({ x, y: 那一行的中間 })` 應該落在那一行。
- 實際用滑鼠點圖片下面的字、看左邊的語音標記；選同一行裡的字、選好幾行，看底色。
- 桌面版：重新打包安裝後照 `docs/manual-test-checklist.md` 第 5 節再點一次。

## 沒有驗證到

- 紅筆旁註的偏移沒有在瀏覽器實測（見上）。
- 15 個色調只在預設的「晴空」截圖確認；其他色調照同一個公式（主色的 28%／16%／4%）。
- 桌面版（WebView2）還沒有重新打包實測。

## 已知的取捨（不用回報）

- 外層的 4px（紅筆旁註是上 2px、下 8px）內距屬於區塊小工具：點在那一圈不會移動游標（原本點在 margin 的空隙會把游標移到旁邊的行）。點旁邊的行照常。
- 紅筆旁註不加尺寸監聽：只有文字，字型晚一點載入或視窗寬度改變而換行時，CodeMirror 自己會重新量。
- 閃一下標記（`.cm-rp-flash`）有暫時的底色，閃的那一下會蓋住那幾個字的選取，是暫時的。

## 請特別看的地方

1. 白板內容區裡還有沒有其他上下有 margin 的區塊小工具或行（`Decoration.widget({ block: true })`、`Decoration.replace({ block: true })`）。
2. `ResizeObserver` 會不會造成量測的迴圈、很多張圖時的效能、區塊重用（`takeRendered`）時有沒有洩漏。
3. 多了一層外層之後，`currentBlock`（`posAtDOM`）、`ignoreEvent`、滑鼠移上去的樣式、按鈕、拖曳插入有沒有受影響。
4. 選取的選擇器在各種情況下（有焦點、沒有焦點、多個選取範圍）是不是都蓋得過 CodeMirror 內建的；其他編輯器（不在 `.board-host` 底下的）不受影響。
