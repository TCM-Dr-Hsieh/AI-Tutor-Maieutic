# 桌面版實測回饋（第 1 批）：修改說明（給檢查者）

> 2026-11-21 整理。這份文件說明 `main` 上**還沒 commit** 的修改，給另一個 AI 檢查。
> 使用者裝了桌面版實測後提出 13 項問題；規格以 `SPEC.md` 為準（§7.1、§7.3、§11.2、§12.6、§16 的設定），這份文件說明**實作**怎麼做、在哪裡、哪些地方值得特別檢查。

---

## 0. 給檢查者

### 0.1 狀態

- 基準 commit：`408822d`（外觀設定：15 個色調與三種字體大小）。
- 修改都還在工作目錄：
  - 既有檔案的修改含第二～四輪審查的修正（見 §7～§9）。
  - 2 個新檔案：`src/figure/polyEdit.ts`、`src/app/desktop-feedback.test.ts`。
  - 還有這份文件。
- 還沒有 commit，也還沒有推送。使用者要等檢查通過才重新打包安裝程式。

### 0.2 怎麼跑檢查

```powershell
npx tsc --noEmit -p tsconfig.json
npx vitest run
npm run build
```

目前結果：
- tsc 無錯誤。
- 82 個測試檔、829 個測試全部通過，其中新增 30 個在 `src/app/desktop-feedback.test.ts`（第一輪 18 個，第二輪審查後 24 個，第三輪後 27 個，第四輪後 30 個）。
- build 成功。

build 的 `INEFFECTIVE_DYNAMIC_IMPORT` 與 3Dmol 的 `eval` 警告是基準 commit 就有的。

### 0.3 注意事項

- **不要對這個 repo 跑 Prettier 或其他自動排版**：專案沒有 Prettier 設定，排版工具會改寫整個檔案。
- 瀏覽器開發版的資料在 OPFS，內建瀏覽器有時會清空。要重新匯入測試包，先執行：

  ```js
  window.__aiTutorDev.importZipFromUrl('/playground/test-pack/dist/tcm-clinical-topics-7c41e9-1.0.0.zip')
  ```

  再按「取代並匯入」。
- 開發模式新增一個測試入口：`window.__aiTutorDev.sketchCanvas`，是手寫視窗的 Fabric 畫布，和圖案視窗原本的 `figureCanvas` 一樣，只在開發模式。
- 桌面版的自我測試（`AI_TUTOR_SELFTEST`）不要從 Claude 桌面 App 裡面啟動：Claude 是 Windows 的封裝 App，從它裡面開的程式寫進 `AppData\Roaming` 的新檔案，會被轉到 Claude 自己的資料夾，fs 外掛的路徑檢查就會拒絕寫入。使用者正常開啟安裝版時，存檔正常。

---

## 1. 使用者的回饋與決定

### 1.1 確定是 bug，直接修

| # | 回饋 | 原因 |
|---|---|---|
| B1 | 收起左欄後，畫面整個是白的 | 收起時 `grid-template-columns: 0 minmax(0, 1fr)`，左欄是 `display: none`（不佔格子），主畫面就排進寬 0 的第一欄。實測主畫面寬 0px |
| B2 | 滑鼠不能用手寫視窗的筆和橡皮擦 | 選筆時只把 Fabric 的 `.canvas-container` 設成 `pointer-events: none`，外面那層 `.sketch-vector`（absolute、蓋滿畫布）還是會接收。實測 `elementFromPoint` 打到 `DIV.sketch-vector`。觸控筆、手指也一樣 |
| B3 | 點開對話裡的影片，畫面會閃跳 | 視窗先是「載入中」（約 220px），影片載入後撐到 610px；視窗是垂直置中的，所以上下跳。實測 `<video>` 只建立一次、網址不變，問題只在大小 |

### 1.2 其實已經有

- **刪除學習包**：專案封面的「刪除專案」。使用者另外要在左欄也能刪（Q8）。
- **undo／redo 支援 AI 的修改**：AI 每次改白板（`replaceAll(…, "agent")`，`isolateHistory: "full"`）就是一個復原步驟。我寫了一個暫時的測試確認：白板鎖定時 AI 改了，解鎖後 undo、redo 都正確。使用者重新測試後也可以用了，這項不改（Q5）。

### 1.3 設計題的定案（使用者全部照建議，Q5、Q9 例外）

| 題目 | 定案 |
|---|---|
| Q1 手寫的圖形編輯 | 和圖案視窗一樣：按兩下加點／刪點、選取工具列、矩形的斜度把手；維持「點到別處就畫進點陣圖」 |
| Q2 橡皮擦大小 | 選橡皮擦時粗細按鈕改成小／中／大（12／28／56），游標是實際大小的圓圈 |
| Q3 對話框的分界線 | 對話內容與「快捷按鈕＋輸入框」之間加橫向分界線；最多佔 60%；按兩下還原；記在這台裝置；家教與總導師都有 |
| Q4 每輪步驟上限 | 3～50，預設維持 10 |
| Q5 AI 一輪算一個復原步驟 | **不改**（目前可以用） |
| Q6 圖案視窗的方格 | 「▦ 方格」切換關／疏／中／密；只在編輯畫面；記住選擇；不做吸附 |
| Q7 專案縮成一行 | A＋B：標題一行（版本與適用對象拿掉）＋ ▾ 收起章節樹 |
| Q8 左欄也能刪除學習包 | 滑鼠移到專案上出現 🗑；確認視窗說明總導師的資料保留 |
| Q9 重新打包安裝程式 | **等檢查通過再打包** |

另外：📎 的說明加上影片（MP4、WebM、M4V，500 MB 以內），這項直接做。

---

## 2. 實作

### 2.1 B1 收起左欄（`src/app/app.css`）

- `.app.app-shell.side-collapsed` 改成 `grid-template-columns: minmax(0, 1fr)`，只剩一欄。
- 分界線（`.pane-divider`）是 `position: absolute`，不是格子裡的項目，不受影響。
- 實測（1300×800）：收起後主畫面寬 1300px；展開回到 272px＋1028px。

### 2.2 B2 手寫視窗的指標（`src/components/SketchPad.tsx`、`app.css`）

- 拿掉原本改 `canvas-container` 樣式的那段 effect（effect 只留「換到筆、橡皮擦時把形狀畫進點陣圖」）。
- `.sketch-vector` 加上 class `passive`（工具不是形狀時），CSS 是 `.sketch-vector.passive, .sketch-vector.passive * { pointer-events: none; }`，外框和裡面的兩層畫布都不接收。
- 實測：
  - 選筆時，`elementFromPoint` 打到 `CANVAS.sketch-raster`，畫出 1216 個墨水像素。
  - 橡皮擦擦掉一段（1216 → 987）。

### 2.3 Q1 手寫的圖形編輯（新檔 `src/figure/polyEdit.ts`）

**共用的程式。** 把圖案視窗（`FigureEditor.tsx`）裡的三段程式搬到 `polyEdit.ts`，兩個視窗一起用：
- `polyInfo(o)`：選取工具列要的圖形資訊。
- `editPointAt(o, scenePoint)`：按兩下加點／刪點（三角形、旋轉縮放模式回傳 false）。
- `makePolyActions(edit)`：工具列的增減點、箭頭、畫法、旋轉縮放。

圖案視窗改成呼叫這三個函式，行為不變；原本 `figure` 的 67 個測試照樣通過。

**選取工具列（`SelectionBar.tsx`）。**
- 複製、剪下、貼上、再製、上下層改成選用的 props，不給就不顯示。
- `canPaste` 也改成選用。
- 圖案視窗照舊全部都給。

**手寫視窗（`SketchPad.tsx`）。**
- `mouse:dblclick` 呼叫 `editPointAt`。
- 矩形畫完呼叫 `addSlantControl`。
- 選取工具列放在畫布上方，**一直放著**（沒選取時是空的一條），換工具時畫布不會上下跳。只給 🗑 和線、多邊形的動作：一次只有一個可以編輯的形狀，所以不需要複製、貼上。
- `selection:created`、`selection:updated`、`object:modified` 時更新工具列；`commit()`（畫進點陣圖）與 `selection:cleared` 時清空。
- `deleteSelected()`：先把 `committing` 設成 true 再移除，避免 `discardActiveObject` 觸發的 `selection:cleared` 把它畫進點陣圖。這時畫布已經沒有形狀，`commit()` 本來也會直接返回，這裡是保險。鍵盤的 Delete 也改用它。

**實測：**
- 真的滑鼠拖曳畫一條線，工具列出現（🗑、＋點、－點、◀ ▶、直線／曲線／圓弧、⤢）。
- 在線的中間按兩下，多一個點（三個把手）。
- 用 Fabric 聽的 mouse 事件畫矩形，`controls` 有 `slant`；拖斜度把手後 `skewX` 是 −50°。

### 2.4 Q2 橡皮擦大小（`SketchPad.tsx`）

- `ERASER_SIZES = [12, 28, 56]`（直徑，畫布像素），獨立的 state，不改筆的粗細。
- 原本橡皮擦是筆粗的 5 倍（10／20／40），使用者看不出來可以調。
- 選橡皮擦時，粗細按鈕改成小／中／大。
- 游標是 `eraserCursor(eraser * scale)`：SVG 的圓圈（白、深兩圈），直徑是螢幕像素。`scale` 是畫布顯示寬度 ÷ 1000，在 `fit()` 裡更新；瀏覽器的游標最大 128px，所以限制在 6～120。

### 2.5 B3 對話附件的影片（`src/app/ChatAttachments.tsx`、`app.css`）

- `<video>` 和「載入中」都放在 `.attach-video-frame` 裡。框的大小：`width: 100%; aspect-ratio: 16 / 9; max-height: 70vh`，黑底。
- 影片是 `object-fit: contain`，直式影片在框裡上下留黑。
- 實測：點下去之後，視窗高度一直是 609px、位置一直是 top 96px，到影片載入完成都不變。

### 2.6 Q3 對話框的分界線（`src/app/PaneDivider.tsx`、`ChatPanel.tsx`、`styles.css`、`app.css`）

- 新的 `ComposerDivider`，放在 `ChatPanel` 的對話內容（`.chat-list`）與快捷按鈕（`.quick`）之間。家教與學習總導師的對話框都用 `ChatPanel`，所以兩邊都有。
- **按下時**：記下對話框高度 `chat`、輸入框高度 `h0`，以及 `others = chat − 對話內容高度 − h0`（標題、快捷按鈕、輸入框周圍）。
- **拖曳時**：`clampComposer(h0 + (y0 − y), chat, others)`：
  - 最矮 44px；
  - 最高取「`chat × 0.6`」與「`chat − others − 120`」中較小的一個，也就是對話內容至少留 120px。
  - 結果寫進 `<html>` 的 `--composer-h`。
- **放開時**：存到 `wb.layout.v1` 的 `composer`。
- **按兩下**：刪掉 `composer`，`applyLayout` 移除變數。
- CSS：
  - `.composer textarea { height: var(--composer-h, auto); max-height: max(140px, min(var(--composer-h, 0px), 55vh)); }`。
  - 沒拖過：維持兩行，最高 140px，和原本一樣。
  - 拖過：高度照拖的；視窗變矮時最多 55vh。
- 拖曳時 body 加 `resizing-v`（`row-resize` 游標、不選取文字、iframe 與畫布不接收）。
- 實測：
  - 往上拖 150px：輸入框 65 → 215px，存了 215。
  - 往上拖很遠：對話內容剛好 120px，輸入框 386px。
  - 按兩下：回到 65px，存的值清掉。

### 2.7 Q4 每輪步驟上限（`src/lib/settings.ts`、`SettingsDialog.tsx`、`SessionView.tsx`、`MentorView.tsx`）

- `MAX_STEPS_RANGE = { min: 3, max: 50 }`、`maxSteps(s)`：超出範圍的調回範圍內，不是數字的用預設 10。
- 設定視窗：
  - 標籤寫範圍「每輪最多步驟（3～50）」；滑鼠提示說明步驟越多，一輪越久、費用越高。
  - 輸入時不夾範圍，離開欄位（blur）時才夾，和休息提醒的欄位一樣；按「儲存」時也夾一次。
- 家教（`SessionView`）用 `maxSteps(conn.settings)`。
- 總導師（`MentorView`）原本是 `Math.max(conn.settings.maxSteps, MENTOR_STEPS)`，改成 `Math.max(maxSteps(conn.settings), MENTOR_STEPS)`。`MENTOR_STEPS` 是 20，總導師最少 20 步。
- 實測：50 可以；80 變 50；1 變 3。

### 2.8 Q6 圖案視窗的方格（`src/figure/FigureEditor.tsx`、`styles.css`）

- `GRID_STEP = { sparse: 80, medium: 40, dense: 20 }`（畫布寬 860，高 560）。
- 工具列的「▦ 方格：關／疏／中／密」按一下切換到下一個，選擇存在 `wb.figureGrid.v1`；不認得的值當作關。
- **方格層**：畫布建立時，在 Fabric 的外框（`canvas.wrapperEl`）裡、`upperCanvasEl` 之前插入一個 `div.fe-grid`。
  - 所以疊放順序是：下層畫布（圖形）→ 方格 → 上層畫布（選取框、把手）。
  - `pointer-events: none`。
  - `background-size` 用百分比（`80/860`、`80/560`），跟著畫布縮放。
- 匯出（存回白板、裁空白邊）都只用下層畫布（`toSVG`、`toCanvasElement`），不會有方格。
- `paintGrid` 在畫布建立時套用一次（記住的選擇），之後由 `[grid]` 的 effect 更新：effect 寫在初始化之前，第一次執行時方格層還沒建立。
- 實測：
  - 四段切換的 `display` 與 `background-size` 正確。
  - 外框的子元素順序是 `lower-canvas`、`fe-grid`、`upper-canvas`。
  - 「密」的時候，匯出圖在方格線的位置（x=20）是純白。

### 2.9 Q7 專案一行、收起章節（`src/app/AppSidebar.tsx`、`app.css`）

- **一列的結構**：每個專案是 `.project-row`：
  - 左邊：`▾`／`▸`（`button.project-fold`，只有目前的專案有；其他專案放一個同寬的空 `span` 對齊）；
  - 中間：專案按鈕；
  - 右邊：🗑（Q8）。
- **標題**：`.project-title` 改成一行，`nowrap` 加上 `ellipsis`。版本與適用對象那一行拿掉，放到按鈕的 `title`；學習包有問題時才顯示「⚠ …」那一行。
- **收起**：收起的專案 id 存在 `wb.sideFolded.v1`（字串陣列）。收起時，章節樹與「已移除的節點」區塊都不顯示。
- 實測：專案一列高 33px；收起後章節列從 8 個變成 0 個、存了專案 id；再按一次展開，存的清掉。

### 2.10 Q8 左欄的刪除（`AppSidebar.tsx`、`App.tsx`、`src/i18n/zh-TW.ts`、`app.css`）

- **按鈕**：`.project-actions` 平常透明。滑鼠移到這一列、目前的專案、鍵盤焦點在裡面、或觸控螢幕（`hover: none`）時顯示。
- **鎖定**：AI 工作中（`locked`）按鈕停用。
- **App**：新的 prop `onDeleteProject(p)`，在 AI 不忙的時候開同一個「刪除專案」確認視窗。
  - 刪除成功後，**只有刪的是目前開著的專案**才回首頁（`setCurrentId(null)`、`setTarget(HOME)`）。
  - 原本從封面刪，刪的一定是目前的專案，所以封面的行為不變。
- **確認文字**（`cover.deleteBody`）：「學習包與這個專案的所有學習紀錄（每一刷的白板、對話、評分）都會刪除，無法復原；之後重新匯入就是全新的開始。學習總導師的對話與學習者畫像會保留。」
- **實測**：按 🗑 出現新的確認文字；按取消，專案還在。實際刪除沒有在這輪執行；刪除本身沿用原本的 `deleteProject`，沒有改。

### 2.11 📎 的說明（`src/app/ChatPanel.tsx`）

- 滑鼠提示改成：「附上圖片、文件（PDF、Word、Excel、txt、md）或影片（MP4、WebM、M4V，500 MB 以內）；也可以直接貼上或拖曳進來」。
- 500 MB 對應 `MAX_VIDEO_BYTES`。

---

## 3. 檔案對照表

| 檔案 | 內容 |
|---|---|
| `src/figure/polyEdit.ts`（新） | 按兩下加點／刪點、選取工具列的動作、圖形資訊（圖案視窗與手寫共用） |
| `src/app/desktop-feedback.test.ts`（新） | 18 個測試（§4） |
| `src/components/SketchPad.tsx` | B2 指標、Q1 圖形編輯、Q2 橡皮擦、開發模式的 `sketchCanvas` |
| `src/figure/FigureEditor.tsx` | 改用 `polyEdit.ts`；Q6 方格 |
| `src/figure/SelectionBar.tsx` | 複製、貼上等改成選用 |
| `src/app/ChatAttachments.tsx` | B3 影片的固定框 |
| `src/app/PaneDivider.tsx` | `ComposerDivider`、`clampComposer`、`--composer-h` |
| `src/app/ChatPanel.tsx` | 放入分界線；📎 的說明 |
| `src/app/AppSidebar.tsx` | Q7 一行、收起章節；Q8 🗑 |
| `src/app/App.tsx` | `onDeleteProject`；刪別的專案時留在原畫面 |
| `src/lib/settings.ts` | `MAX_STEPS_RANGE`、`maxSteps()` |
| `src/components/SettingsDialog.tsx` | 步驟上限 3～50 |
| `src/app/SessionView.tsx`、`src/mentor/MentorView.tsx` | 用 `maxSteps()` |
| `src/i18n/zh-TW.ts` | 刪除確認的文字 |
| `src/styles.css` | 輸入框高度、方格層 |
| `src/app/app.css` | B1、B2、B3、分界線、專案一列 |
| `SPEC.md`、`docs/user-guide.md` | §7.1、§7.3、§11.2、§12.6、設定 |

---

## 4. 已經做過的驗證

### 4.1 自動測試（`src/app/desktop-feedback.test.ts`，18 個）

- **左欄**：
  - 收起時只有一欄。
  - 專案標題一行、只有問題說明那一行、滑鼠提示有版本與適用對象（jsdom 實際 render `AppSidebar`）。
  - 收起章節：樹消失、重新渲染後還是收起、再按展開。
  - 🗑：兩個專案各一個、按了傳出正確的專案、鎖定時停用。
  - 確認文字、App 只在刪目前專案時回首頁。
- **手寫**：
  - `passive` class 與 CSS；舊的寫法已拿掉。
  - 手寫與圖案視窗都用 `polyEdit.ts`。
  - `editPointAt`：加點、刪中間的點、三個點的線兩端不刪、三角形與旋轉縮放模式不處理。
  - `makePolyActions`。
  - 橡皮擦的大小與游標（超過 128px 縮到 120）。
- **對話框**：
  - 影片的框在載入前就存在、載入後是同一個框（jsdom 實際 render `MessageAttachments`）。
  - `clampComposer` 的三個限制。
  - `--composer-h` 的存取與 CSS。
  - 分界線的位置。
  - 📎 的說明。
- **步驟上限**：`maxSteps()` 的範圍與壞值。
- **方格**：間距、百分比、記住選擇、不認得的值、方格層插在上層畫布之前、`pointer-events: none`。

**突變測試**：故意改壞 12 處，測試都抓得到：
1. 收起時改回 `0 minmax(0, 1fr)`。
2. 拿掉 `passive` class。
3. CSS 只設外框、不含子元素。
4. 影片不放在框裡。
5. 對話內容只留 60px。
6. 拿掉分界線。
7. 步驟上限改回 20。
8. 端點也能刪。
9. 收起章節沒有作用。
10. 鎖定時 🗑 還能按。
11. 刪別的專案也回首頁。
12. 方格層加在上層畫布之後。

第 8 項一開始沒抓到：兩個點的線本來就不能刪點，所以測不出端點保護。已經改成用三個點的線測試。

### 4.2 實際操作（內建瀏覽器，1300×800，瀏覽器開發版）

每一項的結果寫在 §2 各節的「實測」。手寫的筆、橡皮擦用的是送到 `elementFromPoint` 那個元素上的指標事件，就是瀏覽器實際會打到的元素。線是用真的滑鼠拖曳畫的，按兩下加點也是真的滑鼠。矩形的斜度把手是送 Fabric 聽的 mouse 事件測的。

---

## 5. 沒有驗證到的地方

- **桌面版（Tauri）沒有實際跑**，使用者要等檢查通過才重新打包。
- **觸控筆、手指**沒有實測。B2 的原因對所有指標都一樣，修正後理論上都可以，但沒有實際的觸控裝置。
- 刪除學習包沒有實際按「刪除」（只確認了視窗與取消）。
- 學習總導師的對話框分界線沒有實際拖過；它和家教用同一個 `ChatPanel`，有 CSS 與程式的測試。
- 窄螢幕（抽屜模式）的對話框分界線沒有實測。
- 手寫視窗在小螢幕（畫布縮小）時的橡皮擦游標大小沒有實測。
- 方格在圖案視窗縮小顯示時的對齊沒有實測；百分比的寫法理論上會跟著縮放。

---

## 6. 建議檢查的重點

### 6.1 手寫視窗

- `selection:cleared` 一律觸發 `commit()`（把形狀畫進點陣圖）。工具列的按鈕用 `onMouseDown` 的 `preventDefault`，不會讓畫布失去選取；請確認按工具列不會意外定下形狀。
- `deleteSelected` 與鍵盤 Delete 的順序：先移除再取消選取。
- 一直放著的空工具列（36px）讓畫布往下移，手寫視窗變高了一點；在小螢幕上是否需要捲動。
- 只有向量的形狀可以編輯，畫進點陣圖後就不行（和原本一樣）；使用者已經同意。

### 6.2 對話框的分界線

- `others` 在按下時算一次；拖曳中視窗大小改變不會重算。
- 存的高度在不同大小的視窗之間共用；CSS 的 `55vh` 是小視窗的保險。請確認視窗很矮時，對話內容不會被擠到看不見。
- 抽屜模式（窄螢幕）也有分界線，觸控拖曳用 `touch-action: none`。

### 6.3 左欄

- `wb.sideFolded.v1` 會留著已刪除專案的 id。不影響功能：只用來判斷目前專案是否收起，重新匯入同一個學習包（同一個 id）時會沿用收起的狀態。
- 收起時「已移除的節點」也一起收起來。
- 從左欄刪除目前開著的專案，而這個專案的某一刷正在編輯時：刪除沿用原本的 `deleteProject`（封鎖寫入、等存檔完成、刪除）。這和從封面刪的差別只在：使用者可以不先離開白板就按刪除。AI 工作中按鈕是停用的。

### 6.4 其他

- `FigureEditor.tsx` 改用 `polyEdit.ts` 是重構，行為應該完全一樣（原本的條件是 `opt.target instanceof WbPoly && !boxMode && shapeKind !== "triangle"`，現在由 `editPointAt` 回傳 false 表示不處理）。
- `SelectionBar` 的 props 改成選用，圖案視窗照舊全部傳。
- 方格層是加在 Fabric 自己的 DOM 裡；Fabric 釋放（`dispose`）時整個外框一起移除。

---

## 7. 第二輪審查（2026-11-21）的修正

檢查者找到 3 個問題，三個都同意、照建議修。

### 7.1 [P2] 刪除正在編輯的學習包後，舊白板可能被寫回

- **重現**：寫幾個字 → 從左欄刪除目前的專案 → 重新匯入同一包 → 匯出。匯出前的重存把舊的 `note.md` 寫回了專案資料夾。
- **原因**：
  - `deleteProject` 先封鎖寫入、刪除、丟掉待存稿；
  - 接著 App 回首頁，白板卸載時又存一次。這一筆被封鎖擋下（`WritesBlockedError`），`saveAttemptAt` 把它留成待存稿；
  - 重新匯入解除封鎖後，匯出前的 `saveLeftUnsaved` 把它寫回去。
  - 從封面刪除時沒有開著的白板，所以以前沒有這個問題。
- **修正**（`App.tsx` 的刪除確認）：刪的是目前的專案、而且某一刷開著時（`inSession`），比照刪除正在看的那一刷（`confirmDeleteAttempt`）：
  - 先 `flush()`（存好最新的內容，連打字中、還沒自動存檔的也存）；
  - 再 `discard()`（`discarded` 設成 true，之後卸載時的存檔、排隊中的存檔都略過，`skip()` 讓擋下的那一筆不留成待存稿）；
  - 才刪除；
  - 刪除失敗：`setSessionNonce` 重新載入這一刷，恢復存檔；內容在刪除前已經存好。
- **實測**（瀏覽器，記憶體中的實際模組）：
  - 在白板打字，不等自動存檔就從左欄刪除目前的專案；
  - 刪除後待存稿是 0 筆；
  - 重新匯入後執行匯出前的 `saveLeftUnsaved`，專案裡沒有任何 `note.md`。
- **測試**：
  - 刪除流程的順序：先 `flush`、再 `discard`、才 `deleteProject`；失敗時重新載入。
  - 機制：寫入被擋下時，沒有停止的畫面會留下待存稿；`skip()` 為 true 時不留。

### 7.2 [P2] 刪除別的專案，會清掉目前的對話草稿和白板的復原紀錄

- **原因**：刪除後 `refresh()` 重讀整份專案清單，目前專案的物件換了一個。讀取索引的 effect 依賴 `pack`（物件本身），所以重新載入索引，白板與對話框被重建。
- **修正**：刪的不是目前的專案時，只用 `setProjects((ps) => ps?.filter((p) => p.id !== id) ?? ps)` 拿掉那一筆，不呼叫 `refresh()`。刪的是目前的專案時照舊 `refresh()`（反正要回首頁）。
- **實測**（瀏覽器，兩個專案：把專案資料夾複製成第二個）：
  - 在 A 的白板打字、在對話框打一段沒送出的訊息，從左欄刪除 B；
  - B 的資料夾刪除了、A 還在；
  - 白板與對話框是同一個 DOM 元素（沒有重建）；
  - 對話草稿還在；
  - 按 ↶ 能復原剛打的字。
- **測試**：刪除別的專案時只過濾清單、沒有 `refresh()`。

### 7.3 [P3] 大視窗記住的輸入框高度，縮小後會擠壓對話內容

- **原因**：「對話內容至少留 120px」只在拖曳時算，記住的高度直接寫在 `<html>` 上，只靠 CSS 的 `55vh` 上限，這個上限沒有算到快捷按鈕、附件清單佔的空間。
- **修正**（`PaneDivider.tsx`）：
  - **分開記住的高度與實際高度**：記住的是想要的高度（`wb.layout.v1` 的 `composer`）；實際高度由 `fitComposer(chat)` 依那個對話框目前的大小用 `clampComposer` 限制後，寫在對話框（`.chat`）上的 `--composer-h`，不再寫在 `<html>` 上，`applyLayout` 不處理它。
  - **重新計算的時機**：`ComposerDivider` 掛上時（`useLayoutEffect`，第一次畫面前）算一次。之後對話框或對話內容的大小改變（`ResizeObserver`，例如視窗縮放），或對話框的子元素增減（`MutationObserver`，例如附件清單、提醒出現）都重算。拖曳中不重算。
  - **「其他部分」的算法**：改成逐一加總標題、分界線、快捷按鈕、附件清單等的高度與上下邊距（分界線有 −5px 的下邊距），再加上輸入列的上下內距（`composerOthers`）。
    - 不用「對話框 − 對話內容 − 輸入框」：輸入框太高時對話內容被擠成 0，算出來會偏小。
    - 輸入列是橫的一排（📎✏️🎤 那一欄｜輸入框｜送出），高度是三者最高的加內距，所以只算內距。我第一版用「輸入列 − 輸入框」，輸入框比按鈕欄矮時會多算，瀏覽器實測時發現後改掉。
  - **CSS**：`max-height: max(140px, var(--composer-h, 0px))`，拿掉 `55vh`，限制都在 `fitComposer` 裡。
  - **卸載時清理**：拖曳中被卸載也會清掉 body 的 `resizing-v`。左右分界線（`PaneDivider`）的 `resizing` 也一樣補上。
- **實測**（瀏覽器）：
  - 800px 高的視窗拖到最高：輸入框 353px，記住 353；
  - 用 500px 高的視窗打開：輸入框限制成 86px，記住的值還是 353。這時對話內容 112px，這是標題 68＋快捷按鈕 159＋輸入列 114（📎✏️🎤 那一欄本身的高度）之後剩下的，不是被記住的高度擠掉的。
- **沒有實測到**：視窗放大後恢復記住的高度。內建瀏覽器的面板隱藏時不跑畫面更新（`requestAnimationFrame`、`ResizeObserver` 都不觸發），所以改用測試驗證。
- **測試**：
  - `fitComposer`：大視窗照記住的、縮小時限制（對話內容被擠成 0 也算對）、按鈕欄比輸入框高、附件清單出現、沒有記住就拿掉、不寫在 `<html>`。
  - 掛上時就套用。
  - 假的 `ResizeObserver`：縮小變 58px、放大恢復 345px、記住的值不變。
  - 兩種分界線拖曳中卸載都會清掉 body 的 class。

### 7.4 驗證

- tsc 無錯誤；Vitest 82 個檔案、823 個測試全部通過（`desktop-feedback.test.ts` 從 18 個變成 24 個）；build 成功；`git diff --check` 通過。
- **突變測試**：這輪的修正故意改壞 12 處，測試都抓得到：
  1. 不 `discard`。
  2. 不 `flush`。
  3. 失敗時不重新載入。
  4. 刪別的專案時改回 `refresh()`。
  5. 「其他部分」改回減法。
  6. 卸載時不清理。
  7. 左右分界線卸載時不清 `resizing`。
  8. 掛上時不算。
  9. 不觀察對話框。
  10. `ResizeObserver` 不重算。
  11. 輸入列改回「輸入列 − 輸入框」。
  12. 不算邊距。

---

## 8. 第三輪審查（2026-11-21）的修正

檢查者確認第二輪的三項都修好了，另外找到 3 個問題，三個都同意、照建議修。

### 8.1 [P2] 刪除學習包會停掉學習總導師的自動存檔

- **重現**：先開 A 的白板，再切到學習總導師，從左欄刪除 A。之後在總導師寫的內容沒有存下來。
- **原因**：
  - 第二輪的修正用導覽位置（`target` 是某一刷）判斷「白板開著」。
  - 總導師開著時，導覽位置還是上次的白板，但 `sessionHandle.current` 是總導師登記的（家教的白板與總導師共用這個 ref），所以停掉的是總導師。
  - **同一類的問題**：刪除一刷也是用導覽位置判斷。總導師開著時，從左欄刪除導覽位置的那一刷，會停掉總導師的存檔，接著 `navigate` 關掉總導師，總導師的內容就沒了。這項檢查者沒有提，我一起修。
- **修正**：
  - 存檔 handle 加上 `owner`（`HandleOwner`）：
    - 家教的白板（`SessionView`）登記 `{ kind: "attempt", projectId, session, attemptId }`；
    - 總導師（`MentorView`）登記 `{ kind: "conversation", id }`。
  - App 的 `handleFor(match)`：目前的 handle 屬於 `match` 才回傳，否則是 null。三種刪除都改用它：
    - **刪除專案**：`handleFor((o) => o.kind === "attempt" && o.projectId === id)`。
    - **刪除一刷**：要專案、session、刷都相同。導覽位置指著被刪的那一刷、但白板沒開著（總導師開著）時，只用 `setTarget` 改導覽位置，不用 `navigate`（不關掉總導師）。
    - **刪除總導師對話**：`handleFor((o) => o.kind === "conversation" && o.id === id)`。原本用 `mentor` 狀態判斷，結果一樣，改成同一種寫法。
  - App 裡不再有 `sessionHandle.current?.discard()`。
- **實測**（瀏覽器）：
  - 開 A 的白板 → 切到總導師、寫「總導師的筆記」→ 從左欄刪除 A → 在總導師接著寫「，刪除後再寫」；
  - 總導師對話的 `note.md` 是「總導師的筆記，刪除後再寫」。

### 8.2 [P2] 刪除在等存檔時關掉確認視窗，可能弄丟另一個專案的新修改

- **重現**：A 存檔比較慢。確認刪除 A 後按 Esc 關掉確認視窗，切到 B 寫幾個字。等 A 存完，程式接著刪除 A，卻對 B 的白板呼叫停止存檔。
- **修正**：
  - **handle 只取一次**：確認刪除時就用 `handleFor` 取一次，之後的 `flush`、`discard`、失敗時重新載入都用同一份（8.1）。等存檔時畫面換了，也不會停到別的畫面。
  - **處理中不能關**：`Modal` 加上 `locked`，鎖住時 Esc、右上角的關閉（停用）、點背景都沒有作用。`ConfirmDialog` 傳 `locked={busy}`，所以所有確認視窗在處理中都不能關。
- **實測**：按下「刪除」後立刻按 Esc，確認視窗還在；刪除完成後才關掉。
- **測試**：處理中的 `ConfirmDialog`：Esc、關閉按鈕（停用）、點背景都不會呼叫取消；不在處理中時 Esc 照常關閉。

### 8.3 [P3] 小視窗裡只點一下分界線，就會覆蓋原先記住的高度

- **原因**：放開時一律把目前的高度存成偏好。小視窗裡顯示的是限制過的高度（例如 58px），原地按一下就把 58 存起來，放大後也是 58。
- **修正**：放開時，只有高度和按下時不同（`h !== Math.round(h0)`）才存。原地按一下，或拖到限制後高度沒變，都保留原本記住的值。
- **測試**（記住 345、小視窗顯示 58）：
  - 原地按一下：還是 345；
  - 往上拖但已經是上限：還是 345；
  - 往下拖到 50：存成 50。

### 8.4 驗證

- tsc 無錯誤；Vitest 82 個檔案、826 個測試全部通過（`desktop-feedback.test.ts` 共 27 個）；build 成功；`git diff --check` 通過。
- **突變測試**：這輪的修正故意改壞 8 處，測試都抓得到：
  1. 刪除專案改回直接用目前的 handle。
  2. 刪除一刷時一律 `navigate`。
  3. 刪除對話改回用 `mentor` 狀態取目前的 handle。
  4. `Modal` 的 Esc 不看 `locked`。
  5. 關閉按鈕不停用。
  6. 點背景不看 `locked`。
  7. `ConfirmDialog` 不傳 `locked`。
  8. 放開時一律存。
- **沒有實測到**：A 存檔很慢、刪除中途切到 B 的情境（瀏覽器裡不容易讓存檔變慢）。這個情境的兩道防線（handle 只取一次、處理中不能關）分別有測試；不能關的部分也在瀏覽器實測過。

---

## 9. 第四輪審查（2026-11-21）的修正

檢查者找到 2 項 P2、1 項 P3，三個都同意、照建議修。

### 9.1 [P2] 總導師開著時，刪除最後一刷仍會關掉總導師

- **重現**：開某一講唯一的一刷 → 切到總導師、輸入一段未送出的訊息 → 從左欄刪除那一刷。App 自動建立新的一刷並切過去，總導師被關掉，草稿不見。
- **原因**：
  - 第三輪讓刪除流程在總導師開著時只改 `target`（不 `navigate`）。
  - 但 `target` 變成「這個 session、沒有指定哪一刷」後，讀各刷的 effect 自動建立「第 1 刷」，最後呼叫 `navigate(...)`，而 `navigate` 會 `setMentor(null)`。
  - 不只刪除最後一刷：只要這個 effect 走到最後一行（開上次那一刷），都會關掉總導師。
- **修正**（`App.tsx`）：把「更新課程的導覽位置」和「換前景的畫面」分開。
  - `retarget(next)`：只做 `setTarget`、展開所在路徑、記住位置。
  - `navigate(next)`：使用者點左欄或連結時用，做 `setMentor(null)`、`setOrphanOpen(null)`、`retarget(next)`、關抽屜。
  - 讀各刷的 effect 結尾、刪除一刷時白板沒開著的情況，都改用 `retarget`。其他 `navigate`（開始學習、「＋ 新的一刷」、連結）都是使用者的動作，照舊。
- **實測**（瀏覽器）：
  - 那一講只有「第 1 刷」→ 開總導師、輸入「總導師的草稿，還沒送出」→ 從左欄刪除「第 1 刷」；
  - 總導師還開著（同一個對話框元素），草稿還在；
  - 左欄自動建立了新的一刷（照原本的命名規則是「第 2 刷」）。
- **測試**：`retarget` 不碰總導師與已移除的節點；`navigate` 先關掉它們再 `retarget`；讀各刷的 effect 裡沒有 `navigate(`。

### 9.2 [P2] 刪除確認視窗處理中，Tab 仍能到背景操作

- **原因**：
  - 處理中按鈕都停用，`Modal` 的焦點攔截在「沒有可以按的元素」時直接返回，沒有攔下 Tab。
  - 剛按的「刪除」被停用後，焦點也會掉到 `body`。
- **修正**（`Modal.tsx`）：
  - 沒有可以按的元素時，Tab、Shift+Tab 都 `preventDefault`，焦點留在視窗本身（`.modal` 原本就有 `tabIndex={-1}`）。
  - 變成處理中（`locked`）時，焦點不在視窗裡、或在剛停用的按鈕上，就拉回視窗。
  - 背景本來就被遮罩擋住滑鼠，現在鍵盤也到不了背景。
- **測試**：
  - 背景放一個按鈕，確認視窗從一般變成處理中，焦點在視窗本身；
  - Tab、Shift+Tab 都被攔下、焦點不動；
  - 焦點被移到背景時，下一個 Tab 拉回視窗。

### 9.3 [P3] 沒有高度偏好時，點一下分界線仍會寫入高度

- **原因**：從沒調整過時，輸入框是預設的兩行（約 65px），小視窗可拖曳的上限是 58px。原地按一下放開：限制過的 58 和按下時的 65 不同，就存成偏好。
- **修正**（`PaneDivider.tsx`）：
  - 指標要真的移動（2px 以上）才算拖曳（`moved`）；沒有移動時 `pointermove` 不改高度。
  - 放開時要 `moved`、而且高度和按下時不同才存。
- **測試**（沒有偏好、預設 65px、上限 58px）：
  - 原地按一下：不存、畫面高度不變；
  - 手抖 1px：一樣不存；
  - 往下拖 15px：存成 50。

### 9.4 驗證

- tsc 無錯誤；Vitest 82 個檔案、829 個測試全部通過（`desktop-feedback.test.ts` 共 30 個）；build 成功；`git diff --check` 通過。
- **突變測試**：這輪的修正故意改壞 7 處，測試都抓得到：
  1. 讀各刷的 effect 改回 `navigate`。
  2. `retarget` 也關掉總導師。
  3. 刪除一刷時改回 `navigate`。
  4. `Modal` 沒有可以按的元素時不攔 Tab。
  5. 處理中不把焦點拉回視窗。
  6. 一開始就當成移動過。
  7. 放開時不看有沒有移動。

---

## 10. 實測回饋：匯出的影片在 Obsidian 不能看（2026-11-21）

第四輪審查通過後，使用者用 Obsidian 開匯出的筆記，白板上的 mp4 不能看。使用者自己把連結改成 `![[media/原檔名.mp4]]` 就可以播放。

### 10.1 原因

- 匯出寫的是標準 Markdown 的「截圖連到影片」（`[![🎬 說明](images/video-N.png)](media/<編碼過的檔名>.mp4#t=開始,結束)`）。
- Obsidian 不會把連結嵌入成播放器，所以不能在筆記裡播放。
- ~~編碼過的中文檔名（`%E6%9C%89…`）它認不得~~：審查（§11）實測更正，Obsidian 點得開編碼過的中文檔名連結；問題只在不是嵌入的播放器。
- `![[…]]` 是 Obsidian 專用的寫法，VS Code、Typora、GitHub 看不懂，所以不能直接改掉標準寫法。

### 10.2 使用者的決定

- Q1：匯出視窗加「給 Obsidian 用」勾選框（記在這台裝置）；不勾維持標準寫法。
- Q2：使用者在 Obsidian 試過，`![[…#t=30,45]]` 不支援起訖時間 → 在後面寫「（只播 0:30–0:45）」。
- Q3：完整版 `chat.md` 的附件也改用 Obsidian 的連結。

### 10.3 實作（`src/export/markdown.ts`、`src/export/run.ts`、`src/app/ExportDialog.tsx`）

- **勾選框**：`ExportDialog` 加「給 Obsidian 用（影片直接播放）」，只有選 Markdown 時顯示，存在 `wb.exportObsidian.v1`。勾選時 `exportMarkdown({ …, obsidian })` 往下傳給 `transformNote(…, { obsidian })` 與 `chatMarkdown(…, { obsidian })`。
- **白板上的本機影片**（`videoOut`）：寫成 `![[media/原檔名.mp4]]`，不截圖。
  - 有說明時加「 🎬 說明」，只放一段時加「（只播 0:30–0:45）」。
  - 仍記下用到的地方：影片複製失敗時，`replaceFailedUses` 照樣換成「🎬 說明（影片沒有匯出：原因）」。
- **白板上連到影片的連結**：只換網址那一段，寫成 `](<media/原檔名.mp4>)`。路徑不編碼，用 CommonMark 的 `<…>` 包起來；不帶 `#t=`（Obsidian 會當成標題）。連結文字、寫在連結文字裡的影片照原本的處理。
- **完整版 `chat.md` 的附件**：
  - 圖片寫成 `![[appendix/原檔名.png]]`；
  - 其他附件寫成 `📎 [[appendix/原檔名|名稱]]`，名稱裡的 `|`、`[`、`]` 換成空白；
  - 檔案不見了時照舊寫「（檔案不見了）」。
- **檔名**：Obsidian 的 `[[…]]` 不能有 `[ ] # ^ |`。勾選時，匯出的影片檔名（`exportVideoName`）與附件檔名（`appendixNames`）也把這幾個字元換成空白（`wikiSafe`）。不勾時檔名照舊。
- **不變的**：線上影片、圖檔（檔名都是英文的 `fig-…`、`block-N`）照標準寫法；PDF 不受影響。

### 10.4 驗證

- **新測試** `src/export/obsidian.test.ts`（11 個）：
  - 本機影片的嵌入、檔名去掉 `[ ]`、不截圖、只播一段的說明；
  - 沒有說明與起訖時只有嵌入；
  - 不勾時照原本的寫法；
  - 連到影片的連結、寫在連結文字裡的影片、表格裡的影片；
  - `chat.md` 的圖片與附件（勾與不勾）、附件檔名；
  - `exportMarkdown` 實際寫出的 `note.md` 與影片檔名一致；
  - 影片複製失敗時換成文字說明；
  - 匯出視窗：只有 Markdown 有勾選框、勾了會記住、會傳給匯出。
- **突變測試**：故意改壞 9 處，測試都抓得到：
  1. 不用嵌入。
  2. 檔名不去 `[ ]`。
  3. 不寫只播一段。
  4. 連結不用 `<…>`。
  5. `chat.md` 不用 Obsidian 寫法。
  6. 附件檔名不去掉。
  7. `run.ts` 不傳 `obsidian`。
  8. 匯出視窗不傳。
  9. 不記住。
- tsc 無錯誤；Vitest 83 個檔案、840 個測試全部通過；build 成功；`git diff --check` 通過。
- 瀏覽器：匯出視窗在「格式」裡顯示「給 Obsidian 用（影片直接播放）」。
- **沒有驗證到**：在 Obsidian 裡實際打開匯出的筆記。這要使用者在桌面版匯出後確認；瀏覽器開發版匯出是 .zip 下載，這輪沒有下載。
- **建議檢查**：`[連結文字](<路徑>)` 這種寫法在 Obsidian 能不能點開影片。這是 CommonMark 的寫法，Obsidian 一般支援，但沒有實際確認。

---

## 11. Obsidian 匯出的審查（2026-11-21）的修正

檢查者在 Obsidian 1.15.1 實測：中文檔名的 MP4 可以直接播放、片段起訖留成文字、不勾時照舊輸出縮圖連結與 `#t=`。另外找到 1 項 P2、1 項 P3，兩個都同意、照建議修。

### 11.1 [P2] 匯出的影片與附件連結可能指向 Vault 根目錄的同名檔

- **重現**：匯出的筆記旁放紅色影片，Vault 根目錄的 `media/` 放同名的綠色影片。筆記裡的播放器和連結都開到綠色影片；圖片附件也一樣。
- **原因**：`![[media/x.mp4]]` 這類路徑，Obsidian 依整個 Vault 找檔案，不一定是筆記旁的資料夾。
- **修正**：新增 `obsidianPath(rel)`，Obsidian 格式的本機路徑一律加上 `./`。檢查者實測過，加了就會指向筆記旁的資料夾。
  - 影片嵌入：`![[./media/原檔名.mp4]]`
  - 連到影片的連結：`](<./media/原檔名.mp4>)`
  - `chat.md` 的圖片：`![[./appendix/原檔名.png]]`
  - `chat.md` 的其他附件：`[[./appendix/原檔名|名稱]]`
  - 要複製的檔案路徑（`videos[].to`）照舊是相對於這一刷資料夾的 `media/…`，不含 `./`。
- **測試**：
  - `obsidianPath` 會加上 `./`、已經有的不重複加；
  - 一行裡的嵌入與連結路徑都以 `./` 開頭；
  - 原有的期望值全部改成 `./`。
  - 突變測試：四個地方各拿掉 `./`，測試都抓得到。

### 11.2 [P3] 文件對中文檔名編碼的說明需更正

- 我之前寫「Obsidian 認不得編碼過的中文檔名」是錯的。檢查者實測，Obsidian 點得開編碼過的中文檔名連結，問題只在標準寫法是連結、不是嵌入的播放器。
- 更正的地方：
  - `SPEC.md` §14.2；
  - 本文件 §10.1（保留刪除線說明）；
  - `src/export/markdown.ts` 的註解（連結用 `<…>` 是為了好讀，不是因為 Obsidian 讀不了）；
  - `src/export/obsidian.test.ts` 的說明。
- 匯出視窗的滑鼠提示也改成 `![[./media/檔名.mp4]]`。

### 11.3 驗證

- tsc 無錯誤；Vitest 83 個檔案、841 個測試全部通過（`obsidian.test.ts` 共 12 個）；build 成功；`git diff --check` 通過。
- 沒有在 Obsidian 實測（這裡沒有 Obsidian）；`./` 的寫法是檢查者在 Obsidian 1.15.1 實測過的。

---

## 12. Obsidian 匯出的第二輪審查（2026-11-21）的修正

檢查者在 Obsidian 1.15.1 確認上一輪的兩項都修好了：影片嵌入、影片的文字連結、`chat.md` 的圖片與 PDF 都開到筆記旁的正確檔案。另外找到 1 項 P2，同意、照建議修。

### 12.1 [P2] 白板圖片、工具圖、原始 SVG 仍可能開到 Vault 根目錄的同名檔

- **重現**：筆記旁放紅色測試圖，Vault 根目錄放同名的綠色圖。Obsidian 顯示了綠色的白板圖片與工具圖，「開啟原始 SVG」也打開了根目錄的綠色檔案。
- **修正**（`src/export/markdown.ts`）：`transformNote` 裡加 `here(rel)`：給 Obsidian 用時套用 `obsidianPath()`，不勾時原樣。用在三處：
  - 白板圖檔：`![說明](./images/x.png)`；
  - 連到白板圖檔的連結（原始 SVG）：`](./images/_source/x.svg)`；
  - 工具圖（Mermaid、SMILES、反應式）：`![工具圖](./images/block-N.png)`。
  - 照標準 Markdown 的圖片與連結寫法，只是路徑加 `./`；實際寫出的檔案位置（`files[].path`）不變。
  - 工具圖下面的 HTML 註解（「原始碼：images/_source/block-N.mermaid」）是給人看的文字，不改。
- **測試**（`obsidian.test.ts` 共 14 個）：
  - 勾選時三處都以 `./` 開頭、寫出的檔案位置不變；
  - 不勾時照原本。
  - 突變測試：三處各拿掉 `./`、以及不勾時也加 `./`，都抓得到。
- **驗證**：tsc 無錯誤；Vitest 83 個檔案、843 個測試全部通過；build 成功；`git diff --check` 通過。這裡沒有 Obsidian，`./` 的效果依檢查者的實測。

---

## 13. 實測回饋：關掉程式再打開就不能復原（2026-11-21）

使用者找到之前「AI 的修改不能復原」的原因：新增的一刷當下可以復原、重做，人類與 AI 的修改都可以；關掉整個程式再打開後，那一刷所有的修改都不能復原了。

### 13.1 原因

白板的復原紀錄（CodeMirror 的 `history()`）只放在記憶體裡。重新打開時，白板內容是從 `note.md` 讀回來的，但復原紀錄是新的、空的。

### 13.2 使用者的決定

- Q1：A，把復原紀錄跟著白板存檔，重新打開後接著用。另一個選項是用 diff 點時間軸當復原。
- Q2：步數放寬到 500 步（原本 100）。
- Q3：學習總導師的白板一起改。
- Q4：和這一批一起做完、一起檢查，之後再 commit、打包。

### 13.3 實作

- **白板**（`src/editor/board.ts`）：
  - `history({ newGroupDelay: 800, minDepth: UNDO_DEPTH })`，`UNDO_DEPTH = 500`。
  - `undoSnapshot()`：`{ version: 1, docLength, docHash, history }`。`history` 是 `state.toJSON({ history: historyField }).history`；`docHash` 是白板內容的 FNV-1a 雜湊（UTF-8，`hashText`）。
  - 建立時 `initialState(doc, extensions, initialUndo)`：`undoFits` 確認版本、長度、雜湊都和 `initialText` 一樣，才用 `EditorState.fromJSON({ doc, selection: 游標在開頭, history }, { extensions }, { history: historyField })` 接著用。對不上、或 `fromJSON` 丟出錯誤（紀錄讀不懂），就照以前 `EditorState.create`（空的紀錄）。
- **存檔、讀檔**（`src/session/attempts.ts`、`src/session/types.ts`）：
  - `Attempt.undo?: UndoSnapshot`。
  - `writeAttempt` 有 `undo` 就寫 `undo.json`，在 `meta.json`（版本號）之前寫。
  - `loadAttemptAt` 用 `readUndo` 讀：讀不到、壞掉、格式不對都回傳 undefined，不經過 `part()`，所以不備份、不在 `loadNotices` 提醒，也不擋住打開。
- **畫面**：
  - `SessionView`（家教）與 `MentorView`（學習總導師）存檔時，`snap.undo = boardRef.current?.undoSnapshot() ?? a.undo`。只在存檔時才轉成 JSON，不是每打一個字就轉；白板已經關掉時用上次記下的。
  - 打開時把 `initial.undo` 傳給 `Whiteboard` → `BoardController`。
  - 待存稿（上次離開時沒存成功）也帶著當時的 `undo`，恢復後一樣能復原。
- **不變的**：匯出只寫 `note.md`、圖檔、`chat.md` 等，不包含 `undo.json`；刪除一刷時整個資料夾一起刪除。

### 13.4 驗證

- **新測試** `src/editor/undo-persist.test.ts`（9 個）：
  - 學生打字與 AI 的修改，存下後在新的白板上都能復原、重做；
  - 沒有紀錄時從空的開始；
  - 內容對不上時不套用；
  - 紀錄讀不懂時照樣打開；
  - `undoFits` 的各個條件；
  - 改 600 次後重新打開，可以連續復原 500 步以上；
  - `undo.json` 的存檔與讀回；壞掉、格式不對時當作沒有（不備份、不提醒）；
  - 家教與總導師都帶上紀錄。
- **突變測試**：故意改壞 9 處，測試都抓得到：
  1. 步數改回預設。
  2. 不套用存下的紀錄。
  3. 不比對雜湊。
  4. `fromJSON` 不接住錯誤。
  5. 不寫 `undo.json`。
  6. 不讀。
  7. 讀的時候不接住錯誤。
  8. 家教存檔不帶紀錄。
  9. 總導師不傳給白板。
- **實測**（瀏覽器）：
  - 在白板打「第一段筆記」，停一下再打「，第二段」；`undo.json` 存了 2 步、長度 9。
  - 重新整理頁面（模擬關掉再打開）、回到同一刷。
  - 按 ↶ 兩次：「第一段筆記」→ 空白；按 ↷ 兩次回到「第一段筆記，第二段」。
- tsc 無錯誤；Vitest 84 個檔案、852 個測試全部通過；build 成功；`git diff --check` 通過。
- **沒有驗證到**：
  - 桌面版的「關掉程式再打開」（瀏覽器是重新整理頁面）。
  - AI 修改在實際重新打開後的復原。測試裡有 AI 修改的情況（`replaceAll(…, "agent")`），瀏覽器實測只有打字。

### 13.5 建議檢查

- 復原紀錄存在 `undo.json`，裡面也有被刪掉的文字（復原需要），和 `note.md` 放在同一個資料夾。
- 500 步的紀錄大小：每一步只存改動的部分。AI 一次改很多時那一步比較大。每次自動存檔都會重寫 `undo.json`。
- 白板內容在別處改過（例如另一個分頁、別的程式）時，雜湊對不上就不套用。

---

## 14. 復原紀錄存檔的審查（2026-11-21）的修正

檢查者確認核心流程通過：重新打開家教與總導師的白板後，學生與模擬 AI 的修改都能復原；離開前按過復原的，重新打開後也能接著重做。另外找到 1 項 P2、2 項 P3，三個都同意、照建議修。

### 14.1 [P2] 只有 undo.json 寫入失敗，也會擋住匯出

- **原因**：`undo.json` 和白板在同一次存檔裡寫。它寫不進去時，整次存檔算失敗：這一刷被標成還沒存，匯出前的重存也失敗。但 `note.md` 其實已經寫好了。
- **修正**（`attempts.ts` 的 `writeAttempt`）：寫 `undo.json` 用 `try/catch` 包起來，失敗時略過，這次存檔照常完成（寫 `meta.json`、回傳新的版本號）。留下的舊 `undo.json` 和新的白板內容雜湊對不上，打開時不會套用。
- **測試**：store 只有寫 `undo.json` 時丟出錯誤：
  - 存檔回傳版本號 1；
  - `note.md` 寫好了；
  - 沒有 `undo.json`；
  - 沒有留下待存稿。

### 14.2 [P3] 實際可以復原超過 500 步

- **原因**：`minDepth: 500` 是 CodeMirror 的最低保留深度。`updateBranch` 累積到 `minDepth + 20` 步時，才一次丟掉最舊的 20 步，所以實際是 500～520 步。
- **處理**：使用者要的是「放寬到 500 步」，保留至少 500 步的行為不變，更正說明與測試：
  - `SPEC.md`、使用說明、`board.ts` 的註解都改成「至少 500 步（累積到 520 步時才一次丟掉最舊的 20 步）」；
  - 測試改成：改 600 次後重新打開，可以連續復原 500～520 步（同時檢查下限與上限）。

### 14.3 [P3] 有些損壞的復原紀錄，按 ↶ 時才報錯

- **原因**：打開時只檢查白板內容的長度與雜湊。紀錄裡某一步的長度和白板對不上時，`fromJSON` 照樣成功，按 ↶ 才丟出錯誤。
- **修正**（`board.ts`）：
  - `historyReplays(restored)`：在拋棄式的狀態上先「全部重做、再全部復原」走一遍（最多 `(500+20)×2+10` 次）。
  - 先重做，檢查離開前按過復原、可以重做的那幾步；再全部復原，檢查所有可以復原的步驟。
  - 任何一步丟出錯誤（長度對不上、選取超出白板），就不套用，從空的紀錄開始。
- **測試**：
  - 最後一步的改動長度改壞（格式合法、雜湊對）：不套用，按 ↶ 不報錯、內容不變；
  - 選取範圍改成超出白板：不套用；
  - 可以重做的那一步改壞：不套用，按 ↷ 不報錯；
  - 正常的紀錄（含離開前按過復原）：試走之後照樣能重做、復原。

### 14.4 驗證

- `undo-persist.test.ts` 共 14 個測試。
- **突變測試**：故意改壞 5 處，測試都抓得到：
  1. 寫 `undo.json` 不接住錯誤。
  2. 不試走。
  3. 試走時不重做。
  4. 試走時不復原。
  5. `minDepth` 改成 600（超過上限）。
- tsc 無錯誤；Vitest 84 個檔案、857 個測試全部通過；build 成功；`git diff --check` 通過。
- 沒有實測桌面版的關閉重開（瀏覽器與 jsdom 驗證）。

---

## 15. 復原紀錄存檔的第二輪審查（2026-11-21）的修正

檢查者確認存檔與匯出不再被擋住，重新打開後能復原、也能接著重做離開前已復原的修改，可用步數符合 500～520 步。另外找到 3 項 P3，三個都同意、照建議修。

### 15.1 [P3] 白板文字相同時，寫入失敗仍會套用舊紀錄

- **重現**：先存一份可以重做「舊草稿」的紀錄，再存一份可以重做「新修正」的紀錄，兩次白板文字相同，第二次只有 `undo.json` 沒寫成功。重新打開按 ↷，叫回了舊草稿。
- **原因**：只用白板內容的長度與雜湊判斷，文字一樣時，舊的 `undo.json` 也對得上。
- **修正**：
  - `UndoSnapshot.rev`：`writeAttempt` 寫 `undo.json` 時，記下這次存檔的版本號（`a.rev + 1`，和同一次寫進 `meta.json` 的一樣）。
  - `loadAttemptAt` 的 `readUndo(store, dir, meta.rev)`：版本號要一樣才用。版本檔壞掉（`revUnknown`）時不用；舊版沒有版本號的 `undo.json` 也不用。
  - 畫面上的快照（`undoSnapshot()`、待存稿）沒有 `rev`，白板只看長度與雜湊，不受影響。
- **測試**：
  - 第二次寫不進去：重新打開時不套用；之後寫成功又照常套用。
  - 版本檔壞掉時，就算 `undo.json` 的版本號剛好是 0 也不套用。
  - 沒有版本號的 `undo.json` 不套用。

### 15.2 [P3] 有些損壞的紀錄，「先復原、再重做」時才報錯

- **原因**：CodeMirror 復原時，會把那一步「之後的選取」帶給新產生的重做步驟，重做時才用到。我的試走是「全部重做 → 全部復原」，沒有再重做復原時新產生的步驟。
- **修正**：試走改成兩輪「全部重做 → 全部復原」：
  - 第二輪的重做，檢查復原時新產生的重做步驟；
  - 第二輪的復原，檢查重做時新產生的步驟。
- **測試**：只把「之後的選取」的游標位置改成超出白板（JSON 格式合法、「第幾個選取」不變）：不套用，按 ↶ 之後按 ↷ 不會報錯。

### 15.3 [P3] 重新打開時，試走會一起跑 Markdown 解析

- **原因**：試走用的是正式白板的狀態，帶著 Markdown 解析、即時預覽、逐行來源等擴充，每一步都會跑。
- **修正**：
  - `historyReplays(doc, historyJson)` 自己建一份只有歷史模組（`historyExtension()`，和白板同一份設定）的精簡狀態來試走；
  - 試走通過，才用完整的擴充建立正式的白板。
- **實測**（jsdom，約 2.7 萬字、500 步、修改分散在不同段落）：重新打開約 11 ms；沒有復原紀錄時約 3 ms。檢查者量到修改前約 270～290 ms。
- **測試**：試走只用歷史模組、走兩輪、通過才建立白板。

### 15.4 驗證

- `undo-persist.test.ts` 共 18 個測試。
- **突變測試**：故意改壞 5 處，測試都抓得到：
  1. 不寫版本號。
  2. 不比對版本號。
  3. 版本不明時照樣套用。
  4. 只走一輪。
  5. 試走帶上 Markdown 解析。
- tsc 無錯誤；Vitest 84 個檔案、861 個測試全部通過；build 成功；`git diff --check` 通過。
- 沒有實測桌面版的關閉重開（jsdom 與瀏覽器驗證）。
