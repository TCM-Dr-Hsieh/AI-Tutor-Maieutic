# SVG 動畫（agent 的動畫演示）：修改說明（給檢查者）

> 2026-11-21 整理。這份文件說明 `main` 上**還沒 commit** 的修改，給另一個 AI 檢查。
> 規格以 `SPEC.md` §11.3 為準；這份文件說明**實作**怎麼做、在哪裡、哪些地方值得特別檢查。

---

## 0. 給檢查者

### 0.1 狀態

- 基準 commit：`0b790a3`（桌面版實測回饋：手寫、左欄、對話框、Obsidian 匯出、復原紀錄存檔）。
- 修改都還在工作目錄：
  - 新檔案：`src/figure/animate.ts`（動畫引擎）、`src/figure/animPlayer.ts`（白板內嵌播放）、`src/figure/animate.test.ts`（測試），還有這份文件。
  - 修改：`src/figure/dsl.ts`、`src/agent/tools.ts`、`src/agent/prompt.ts`、`src/agent/sessionPrompt.ts`、`src/mentor/prompt.ts`、`src/editor/livePreview.ts`、`src/components/Whiteboard.tsx`、`src/export/markdown.ts`、`src/export/print.ts`、`src/app/SessionView.tsx`、`src/mentor/MentorView.tsx`、`src/styles.css`、`SPEC.md`、`docs/user-guide.md`。
- 還沒有 commit，也還沒有推送。

### 0.2 怎麼跑檢查

```powershell
npx tsc --noEmit -p tsconfig.json
npx vitest run
npm run build
```

目前結果：
- tsc 無錯誤。
- 85 個測試檔、895 個測試全部通過，其中新增 34 個在 `src/figure/animate.test.ts`。
- build 成功（`INEFFECTIVE_DYNAMIC_IMPORT` 與 3Dmol 的 `eval` 警告是基準 commit 就有的）。

### 0.3 注意事項

- **不要對這個 repo 跑 Prettier 或其他自動排版**：專案沒有 Prettier 設定，排版工具會改寫整個檔案。
- 瀏覽器開發版的資料在 OPFS，內建瀏覽器有時會清空。要重新匯入測試包，先執行
  `window.__aiTutorDev.importZipFromUrl('/playground/test-pack/dist/tcm-clinical-topics-7c41e9-1.0.0.zip')`，再按「匯入」。
- **新的開發入口**：打開一刷的白板之後，`await window.__aiTutorDev.boardTool("draw_figure", { spec, caption, insert_before_line: 1 })` 直接執行白板工具（不呼叫模型），用來在瀏覽器裡放一張動畫（只有開發模式有，`SessionView.tsx`）。

---

## 1. 使用者的決定（2026-11-21）

| # | 問題 | 決定 |
|---|---|---|
| Q1 | 做法 | A：擴充 `draw_figure`。AI 描述物件與「隨時間變化的式子」，程式算出 SMIL 動畫（AI 不直接寫 SVG） |
| Q2 | 這次的範圍 | ① 位置、長度、角度是 t 的函數（簡諧運動、拋體、圓周運動、波動）② 依序出現 ③ 閃爍強調。不做：形狀變形、學生互動 |
| Q3 | 白板上的播放 | A：自動重複播放，有「⏸ 暫停」「⟲ 重播」→ 要改成內嵌 SVG（`<img>` 不能暫停） |
| Q4 | 匯出 | Markdown／Obsidian 保留會動的 SVG；PDF 四格並排＋「動畫請在 App 或 Obsidian 觀看」；不做 MP4 |
| Q5 | 何時用 | 學生明確要求「動畫／動態演示」時才做（每輪跑太久）；一直教不會時才主動用。每輪最多 1～2 次，沒有快速按鈕 |
| Q6 | 其他 | 這次只做 SVG 動畫；HTML 互動元件、教學重播之後另外討論 |

---

## 2. 繪圖 DSL 的擴充（`src/figure/dsl.ts`）

- 型別：
  - `FigureSpec.animation?: AnimationOpt`（`duration`、`loop?`、`params?`、`fps?`）。
  - 每個元素多了 `ElementTiming`（`show?`、`flash?`），`FigureElement` 改成「原本的 union & ElementTiming」。
  - `RenderResult.view`：實際用的範圍（自動範圍時是算出來的）。
- `renderFigure(spec, opts?)` 的新選項（**沒給時輸出和以前逐字相同**，有測試）：
  - `groupElements`：每個元素的圖形包 `<g data-el="i">`、標籤包 `<g data-el-label="i">`。沒畫出東西的元素也留一組空的，每一格的結構才對得上。
    - 實作：原本 `spec.elements.forEach((el, idx) => {…})` 的內容改成 `const drawElement = (el, idx) => {…}`（內容沒動），外面的 `forEach` 記下 `body`／`labels` 的長度，畫完再前後插入 `<g>`。
  - `scope`：函數、x = g(y)、方程式、不等式、參數式、曲面、空間曲線的式子求值時，多帶這些變數（動畫的 `t`、`time` 與 `params`）。元素自己的變數優先：`{ ...ex, x }`、參數式 `{ ...ex, t }`（曲線參數 t 蓋過動畫時間，所以參數式裡的動畫時間要寫 `time`）。`autoView` 也帶同樣的 scope。
  - `viewOnly`：算完範圍就回傳（`svg: ""`），動畫算固定範圍用。
- `FIGURE_FONT`：匯出字型字串給四格並排用。
- `FIGURE_DSL_GUIDE` 加了動畫的說明與 Q5 的規則（這份說明只用在 `draw_figure` 的工具描述）。

## 3. 動畫引擎（`src/figure/animate.ts`，純函式，Node 與瀏覽器都能跑）

### 3.1 設定（`animationSettings`）

- `duration` 1～30 秒（不合理時改成 4 秒或夾到範圍內並警告）；`fps` 4～60（預設 24）；`loop` 預設 true。
- `params`：名稱要是識別字，不能用 `t`、`time`、`x`、`y`、`z`、`pi`、`e`、`i` 等；值要是有限數字。不合格的略過並警告。

### 3.2 某一個時間的 spec（`specAt`）

- 座標欄位（`at`、`from`、`to`、`center`、`vertex`、`points` 的每個點、`line.through` 的兩個點、`ray.through`）：**陣列**裡的字串是式子；**整個座標是字串**時是點的名稱，不動。
- 數字欄位：`radius`、`start`、`end`、`size`、`opacity`、`style.width`、`style.opacity`。
- 範圍：`function`／`xfunction` 的 `domain`、`parametric`／`curve3d` 的 `t`、`surface` 的 `x`／`y`。算出來 `b ≤ a` 時（例如 `[0, "t"]` 在 t = 0）改成極小的範圍 `[a, a + 1e-6]`：原本 `range2` 遇到不合法的範圍會退回預設 `[0, 2π]`，會在第一格畫出整條曲線。
- 函數、方程式等的式子**不改字串**，畫的時候用 `renderFigure` 的 `scope` 帶入。
- 會動的曲線（`function`、`parametric`、`curve3d`，有用到 t／time）沒給 `samples` 時預設 120 點（每一格都要存一份路徑，原本 240／400 點會讓檔案大很多；瀏覽器會在兩格之間補間）。判斷「有沒有用到時間」用 regex 掃字串，多估沒關係。
- 式子求值：mathjs `compile` 快取；錯誤（解析不了、不是有限數字）同一個元素的同一個式子只警告一次，該值變成 NaN（那個元素那一格畫不出來）。

### 3.3 固定範圍（`fixedView`）

- spec 有 `view` 就用；沒有時，對「預設格數」的每一格用 `viewOnly` 算自動範圍，取聯集。
- 動畫與四格並排都用「預設格數」（`nominalFrames`）的格子算範圍，所以兩者的範圍一樣（有測試）；預算不足而少取格數、或檔案太大重來時，範圍也不變。

### 3.4 逐格 → SMIL（`renderAnimatedFigure`、`combine`）

1. 格數 `N = clamp(round(duration × fps), 8, 240)`，時間 `t_k = D·k/N`（k = 0…N，含最後一格）。
2. 先畫第 0 格並計時：`耗時 × (N+1) > 2500 ms` 時把 N 降到 `floor(2500 / 耗時) − 1`（至少 8）。
3. 每一格 `renderFigure({...specAt(t), view: 固定範圍}, { groupElements: true, scope })`。
4. 把每一格切成 token（標籤、文字），再切成「底圖」（元素以外：根節點、defs、背景、坐標軸）與每個元素的一組。
5. 每一段在所有格子裡：
   - **結構一樣**（同樣的標籤、同樣的屬性名稱與順序；`id`、`href`、`clip-path`、`data-el` 的值也要一樣）：值會變的屬性換成 `<animate attributeName=… values=…>`。
     - 每一格的數字骨架（數字換成 `#`）都一樣：線性補間（`calcMode` 預設 linear）。連續相同的值只留頭尾（加 `keyTimes`）。
     - 骨架不一樣（例如方程式的曲線段數會變、`text-anchor` 改變）：`calcMode="discrete"`，`keyTimes` 是每一格的時間。
     - 自己結束的標籤（`<circle …/>`）改成「開始標籤＋動畫＋結束標籤」。
     - 值裡有分號（不能放進 `values`）時當作結構不一樣。
   - **元素那一組結構不一樣**：只有那個元素改成逐格播放（最多 48 格，連續相同的格子合併，空的格子不輸出），每一格一個 `<g visibility>`＋離散的 `visibility` 動畫；回傳 `flipbook` 並在警告裡告訴 agent「可能不夠流暢」。
   - **底圖結構不一樣**（很少見）：整張逐格播放，每格的 `plot-clip` id 改成不同的名稱。
6. `show`、`flash`：元素那兩組（圖形、標籤）的 `opacity` 動畫，起始值是 t = 0 的狀態（還沒出現時是 `opacity="0"`）。出現、消失用相差 `D × 1e-4` 的兩個關鍵格做成近乎瞬間的切換；閃爍是 0.8 秒內 1 → 0.15 → 1 → 0.15 → 1。空的那一組（例如只有標籤的元素，圖形那一組沒東西）不加動畫。
7. 根節點加上 `data-wb-anim="一輪秒數"`。
8. `loop` 時 `repeatCount="indefinite"`，否則 `fill="freeze"`。
9. SVG 超過 2.5 MB 時格數減半重來（最多兩次）。

### 3.5 四格並排（`frameStrip`、`stillFigureSvg`）

- 預設 t = 0、D/4、D/2、3D/4；每一格和動畫同一個固定範圍，`show`／`flash` 的狀態直接寫成 `opacity`；上面標「t = … s」，每格的 `plot-clip` id 改成 `plot-clip-0…3`（巢狀 SVG 的 id 在同一份文件裡會衝突）。
- `stillFigureSvg(svg, {note})`：圖檔是動畫（metadata 的 spec 有 animation）時換成四格（可加「動畫（N 秒）：請在 App 或 Obsidian 觀看」），其他圖只拿掉 metadata（和原本的 `stripFigureMeta` 一樣）。
- `isAnimatedFigure`：看根節點的 `data-wb-anim`，或 metadata（`origin: "dsl"` 且 spec 有 animation）。

## 4. agent（`src/agent/tools.ts`、prompt）

- `draw_figure`：
  - schema 的 `spec.properties` 加 `animation`。
  - 有 `animation` 時用 `renderAnimatedFigure`；metadata 照舊存整個 spec（含 animation，`view_figure` 讀得回來）。
  - 「沒畫出任何東西」的判斷：先拿掉空的元素組再數行數（`animationDrawn`），和靜態圖「超過 6 行」同樣的意思。
  - 給 agent 的圖片是四格並排（轉成點陣圖時抓到動畫的哪一格說不準），訊息說明一輪幾秒、要逐格檢查、重畫也算一次動畫。
- 每輪上限：`TurnState.animCalls`，`MAX_ANIM_CALLS = 2`（含重畫）；在 `executeTool` 裡、畫圖上限（4 次）之後檢查，所以動畫也照樣算進畫圖的 4 次。`spec` 可能是 JSON 字串（`specArg` 兩邊共用）。
- `view_figure`：動畫附四格並排，說明「這是動畫（一輪 N 秒）」。
- 主機的 `svgToPng`（`SessionView`、`MentorView`；含虛擬檔案系統看圖）與嚴格模式審查的圖改用 `stillFigureSvg`：動畫一律給四格。
- Q5 的規則：`prompt.ts`（經典題目）、`sessionPrompt.ts`（教學筆記）的「畫圖」各加一條；總導師的 `mentor/prompt.ts` 加一句；`FIGURE_DSL_GUIDE` 裡也有。

## 5. 白板（`src/figure/animPlayer.ts`、`src/editor/livePreview.ts`、`src/components/Whiteboard.tsx`）

- `PreviewHandlers.animatedFigure?(path)`：是動畫就回傳可以內嵌的 `<svg>`，否則 null（照舊用 `<img>`）。`Whiteboard` 用 `isAnimatedFigure` 判斷、`inlineAnimation` 產生。
- `inlineAnimation`：
  - `DOMParser` 解析（先拿掉 metadata）；不是 SVG、有 parsererror 時回傳 null。
  - 清理：拿掉 `script`、`foreignObject`、`iframe`、`object`、`embed`、`a`、`style`、`metadata`、`use` 等元素與非 SVG 命名空間的元素；拿掉 `on*` 屬性；`href`／`xlink:href` 只留 `#id` 與 `data:image/(png|jpeg|gif|webp)`；屬性值裡有 `url(` 指到外面或 `javascript:` 的拿掉；動畫元素的 `attributeName` 是 href、on…、style 的整個拿掉。
  - id 加上每張圖不同的前綴（`wbanim<序號>-`），`href="#…"` 與 `url(#…)` 跟著改。
  - 大小和 `<img>` 一樣：寬度 `min(100%, min(原寬, 640, 460×寬/高))`，`aspect-ratio` 依原比例。（2026-11-23 起拿掉 640、460 的上限：寬度 `min(100%, 原寬)`，見 SPEC §11.2「畫布大小」）
- `animationControls`：「⏸ 暫停／▶ 播放」（`pauseAnimations`／`unpauseAnimations`）、「⟲ 重播」（`setCurrentTime(0)`＋`unpauseAnimations`）。按鈕的 `mousedown` 取消預設、`click` 不往上傳（不會把游標移進原始碼）。
- 閱讀模式照舊用 `<img>`（SMIL 在 `<img>` 裡會自己播，已在瀏覽器確認）。
- `openEditor`：動畫圖按「✎ 編輯圖」改成開「🎞 動畫」說明視窗（「這是 AI 做的動畫（一輪 N 秒），不能用圖案視窗編輯」「想改的話可以請 AI 修改」），不開圖案視窗（圖案視窗會把它變成靜態圖）。

## 6. 匯出

- Markdown（`transformNote` 的 `exportFigure`）：動畫保留 `images/x.svg`（拿掉 metadata），不呼叫 `svgToPng`；原始檔照樣放在 `images/_source/`。給 Obsidian 用時路徑以 `./` 開頭（和其他圖一樣經過 `here()`）。
- PDF（`buildPrintRoot` 的 `resolve`）：動畫換成四格並排＋說明。

## 7. 測試與驗證

### 7.1 自動測試（`src/figure/animate.test.ts`，34 個）

- `specAt`：座標式子與點的名稱、`line`／`ray`／`polygon` 的點、數字欄位、`[0, "t"]` 在 t = 0、參數式不改字串與預設取樣、式子錯誤只警告一次。
- `renderFigure`：沒給選項時輸出不變、分組、`scope`（參數式的 t 優先、`time`）、`viewOnly`。
- 動畫：簡諧運動的線性補間（第 0 格在右端、半輪在左端、96 格）、連續相同的值只留頭尾、不動的元素沒有動畫、`fill="freeze"`、固定範圍涵蓋整段、`show`／`flash` 的關鍵格、`opacityAt`、逐格播放的元素（其他元素照樣補間）、`calcMode="discrete"`、格數上下限與預算、設定的檢查、輸出是合法的 XML。
- 四格並排：時間、id、還沒出現的元素、說明、和動畫的範圍一樣；`isAnimatedFigure`、`figureAnimationSeconds`、`stillFigureSvg`。
- 白板內嵌：清理（script、事件、外部連結、foreignObject、`a`、`animate` 改 href、外部 `url()`）、id 前綴與 `url(#…)`、兩張圖 id 不同、大小；不是 SVG 回傳 null、metadata 不留在白板；按鈕的狀態與呼叫順序、不往上傳。
- agent：存檔與 metadata、四格的圖、每輪 2 次（第 3 次拒絕，`spec` 是 JSON 字串也算）、靜態圖不受影響、沒畫出東西時失敗、`view_figure`。
- 匯出：Markdown 保留 SVG、不轉 PNG、Obsidian 的 `./`；PDF 的四格與說明（一般的圖原樣）。

### 7.2 瀏覽器實測（內建瀏覽器，開發版）

- 用開發入口放上簡諧運動（含 `show`、`flash`）、斜拋（`t: [0, "min(t, 1.6)"]` 的軌跡）、行進波：三張都在白板上自動播放（`getCurrentTime()` 增加、圓點的 `cx` 動畫值改變）。
- ⏸ 暫停：時間與位置停住，按鈕變成「▶ 播放」；⟲ 重播：時間回到 0，文字在 1 秒後才出現；按按鈕不會把游標移進原始碼。
- ✎ 編輯圖：顯示「🎞 動畫」說明視窗，不開圖案視窗。
- `view_figure` 回傳的四格並排圖（2244×468 PNG）內容正確。
- 重新整理後動畫還在、照樣自動播放。
- 用 `<img>` 載入同一張 SVG，間隔 0.9 秒畫到 canvas，兩次內容不同（`<img>` 裡會自己播放；閱讀模式、Obsidian 相同機制）。
- 順帶發現（**不是這次造成的，沒有修改**）：開發版的 React StrictMode 會讓 `SessionView` 的清理函式先跑一次，1 秒後收回打開時建立的圖檔網址，所以開發版的閱讀模式裡，打開白板時就有的圖（靜態圖也一樣）會顯示不出來。正式版效果只跑一次、`flush`／`discard`／`stopAi` 都是穩定的 callback，不會發生。

### 7.3 Mutation 檢查

逐一把關鍵的程式改壞（37 處），跑 `src/figure/animate.test.ts`，**37 處全部有測試失敗**。第一次跑漏掉 4 處，補強測試後重跑都抓到：

| 漏掉的改壞方式 | 補強 |
|---|---|
| `show` 的出現改成只有一個關鍵格（會從 0 秒慢慢淡入） | 檢查出現前一個關鍵格在 0.249 之後 |
| 線性壓縮只留連續相同值的第一個（不動的那段會被補間成慢慢移動） | 新測試：前半段不動、後半段才動，`keyTimes` 第二個是 0.5、值和第一個相同 |
| 逐格播放不限 48 格 | 測試改成 4 秒（96 格），檢查 20～49 組 |
| 不拿掉改 `href`、事件的 `<animate>`／`<set>` | 清理測試加上 `<animate attributeName="href" values="https://…">` 與 `<set attributeName="onclick">` |

改壞的地方包括：`specAt` 的 `line.through`、範圍 `b ≤ a`、預設取樣；`opacityAt` 的消失時間；線性／離散的判斷；空的元素組不加動畫；`loop`；固定範圍的聯集；四格並排的 id、透明度、說明；`params` 的保留字；同一個錯只警告一次；時間預算；`isAnimatedFigure` 的 metadata 判斷；逐格播放；`animPlayer` 的連結、事件、`url(#…)` 前綴、元素黑名單、重播、按鈕不往上傳；`draw_figure` 的每輪上限、四格圖、「沒畫出東西」、`view_figure`；Markdown 與 PDF 的匯出；`dsl.ts` 的標籤分組、`scope`（函數、參數式的 t 優先）、`viewOnly`、分組開關。

## 8. 值得特別檢查的地方

1. **`renderFigure` 不加選項時輸出逐字不變**：既有的圖、圖案視窗的科學繪圖、題目附圖都靠它。`drawElement` 只是把原本的 `forEach` 內容改成具名函式。
2. **`specAt` 的「陣列是座標、字串是名稱」**：`line.through` 是兩個點、`ray.through` 是一個點，分開處理；有沒有漏掉會被誤判的欄位？
3. **參數式的 `t`**：參數式、空間曲線的 x、y、z 裡 `t` 是曲線參數，動畫時間要寫 `time`；範圍 `t: [0, "t"]` 裡的 `t` 是動畫時間。說明（`FIGURE_DSL_GUIDE`）有沒有寫清楚？
4. **SMIL 的合併**：`sameShape` 的條件、`keepLinear` 的壓縮（只留連續相同值的頭尾，線性補間的結果不變）、離散時 `keyTimes` 的最後一格是 1。
5. **逐格播放的時間區間**：最後一格（t = D）只在一輪結束的瞬間顯示；`loop: false` 時停在最後一格。
6. **`inlineAnimation` 的清理是否足夠**：圖檔來自 agent 的 DSL，但存在使用者的資料夾裡，可能被改過。
7. **效能**：每一格都重畫整張圖；靠「先量第 0 格的耗時、超過 2.5 秒就少取幾格」控制。會動的方程式、不等式區域會比較慢；不動的元素每一格也會重畫（輸出時沒有動畫）。
8. **檔案大小**：會動的曲線每一格一份路徑（120 點約 1.5 KB），4 秒 96 格約 150 KB；簡諧運動的例子約 15 KB。

## 9. 第 2 輪審查（和混合圖形一起檢查）

和動畫有關的兩項：

| 項目 | 原因 | 修改 |
|---|---|---|
| [P2] `show` 沒有在指定時間完整出現（3 秒動畫、`show:[1, 2]`：從第 1 秒才慢慢淡入） | `opacityAnimation` 先把時間換成比例並四捨五入到小數第 6 位，再乘回秒數算透明度：1 秒變成 0.999999 秒（還沒出現） | 透明度用原本的秒數算，`keyTimes` 才格式化 |
| [P2] 四格預覽、整張逐格播放會套到別格的漸層 | 漸層 id 依畫的順序編號，某一格沒畫出某個元素時其他元素的編號會換；幾格放在同一張 SVG 裡時 id 重複，只有 `plot-clip` 改名 | 漸層 id 改成依元素序號、畫之前全部定義（每一格的 `<defs>` 一樣）；新增 `suffixIds`，四格預覽、整張逐格播放的每一格把**所有** id 與 `url(#…)`、`href="#…"` 加上格的序號 |

詳細說明、測試與突變測試見 `docs/review/mixed-shapes.md` §11。

第 3 輪（複查）只動到混合圖形的部分，和動畫有關的是：`style.opacity` 改成整個元素一組 `<g opacity>`，動畫時是那一組的 opacity 在補間（`docs/review/mixed-shapes.md` §12）。

第 4 輪：`renderAnimatedFigure` 多一個 `drawn`（至少一格畫出東西）。`draw_figure` 不再數 SVG 的行數，改用它判斷；拿掉 `animationDrawn`。這樣重畫失敗時不會把原圖換成空白（`docs/review/mixed-shapes.md` §13）。

第 5 輪：動畫的 `drawn` 改成依播放期間每一格看得到的內容判斷（`show`、閃爍、透明度；重複播放時不算一輪結束的瞬間）。`show` 的出現時間不在一輪之內時會警告 AI（`docs/review/mixed-shapes.md` §14）。

第 6 輪：看不看得到改成依實際輸出判斷（`docs/review/mixed-shapes.md` §15）。
- 每個元素的填色、筆畫、透明度由 `visible.ts` 照 SVG 的規則算。
- 逐格播放取捨格子時，一定保留看得到的部分有變化的那一格（短暫出現不會被丟掉）。
- `playbackVisible` 在合併、取捨之後，用保留下來的格子和 `show` 的實際秒數判斷，取代第 5 輪的逐格判斷。

第 7、8 輪：
- 畫布範圍、色碼的透明度都算進「看不看得到」。
- 兩格之間照實際的補間判斷（`chunkAt`），逐格播放以外的部分在和 `show` 重疊的那一段取樣。
- 第 8 輪的「卡住」是我在背景跑突變測試時留下的改壞檔案，已經還原。
- 詳見 `docs/review/mixed-shapes.md` §16、§17。

第 9 輪：判斷看不看得到的效能。
- 補間規則在合併各格時算一次（`planChunk`）。
- 兩格都看不到、中間也不可能看得到的段落不取樣。
- 最後 1 秒淡入的行進正弦波，10 秒動畫從 3.5 秒降到約 30 ms（`docs/review/mixed-shapes.md` §18）。

第 10 輪：
- 略過不取樣的條件改成「填色、筆畫本身看不到」，不再用「有沒有畫出東西」：空的形狀在兩格之間會長出來。
- 新增「所有圖形都在畫布同一邊外面」也略過。
- `pathBox` 改成線性時間（`docs/review/mixed-shapes.md` §19）。

第 11 輪：看不看得到的範圍只加「看得到的框線」的一半、要和畫布真的重疊；文字照 `text-anchor` 往一邊長。修正第 10 輪合併範圍時造成的錯誤（`docs/review/mixed-shapes.md` §20）。

第 12 輪：文字的範圍改成在 App 裡用瀏覽器量墨水範圍，跨在畫布邊上時實際畫一次；沒有瀏覽器時照字元估，並把 `&amp;` 等字元參照換回原字（`docs/review/mixed-shapes.md` §21）。

第 13 輪：文字先照 App 的引擎處理空白（`svgTextContent`）才量、才畫；字級 0、量到的墨水沒有寬或高的文字算看不到（`docs/review/mixed-shapes.md` §22）。

第 14 輪：公式（巢狀 `<svg>`）先用公式框判斷在不在畫布裡，不再因為裡面的 transform 當作看得到；混合公式標籤先照瀏覽器處理空白再量寬（`mixedSegments`），尾端空白不再拉偏位置（`docs/review/mixed-shapes.md` §23）。

第 15 輪：公式裡的東西照 transform、viewBox 換成畫布座標，線寬照公式的單位；路徑、圓弧算到實際的範圍；跨在畫布邊上時 App 裡實際畫一次（所有圖形）；混合標籤的字寬照字型量（`docs/review/mixed-shapes.md` §24）。

第 16 輪：跨在畫布邊上、App 裡實際畫一次時照輸出的 SVG 畫（虛線、線頭、轉角、透明度、漸層）；圖的漸層和包住圖形的線頭設定用 `PaintContext` 帶進來，動畫每一格各自解析（`docs/review/mixed-shapes.md` §25）。

第 17 輪：整個在畫布裡的圖形也實際畫一次，只有能證明一定有像素的（`surelyVisible`）才不用畫；漸層的定義每個只解析一次（`docs/review/mixed-shapes.md` §26）。

第 18 輪：動畫裡看得到的取樣格子本身要在 show 之內才直接算看得到，其他情況照補間在顯示的那一段取樣（`docs/review/mixed-shapes.md` §27）。

第 19 輪：show 結束、重複播放時一輪的終點那一刻已經隱藏，取樣的格子和補間取樣都不算那一刻；播完停住的最後一格照舊另外判斷（`docs/review/mixed-shapes.md` §28）。

第 20 輪：坐標軸照畫布判斷；輸出和判斷用同一份時間表（keyTimes 6 位小數、格數取 1,000,000 的因數、一輪秒數 3 位小數），show 改用 display 逐格切換；判斷時乘上輸出的透明度（flash）（`docs/review/mixed-shapes.md` §29）。

第 21 輪：四格並排照實際播放的動畫取樣（snapshotAt：補間、保留的格子、show／flash；格數照圖檔的 data-wb-frames）；逐格播放判斷透明度最高的時候看每一小段的開頭和結尾之前（`docs/review/mixed-shapes.md` §30）。

第 22 輪：四格並排直接照存下來的動畫 SVG 取樣（svgAt：照檔案裡的 SMIL 算那個時間的值），不從 spec 重新畫；拿掉 snapshotAt 和 data-wb-frames；重複播放時一輪之內的時間照原本的，切換點上算已經切換（`docs/review/mixed-shapes.md` §31）。

第 23 輪：svgAt 移到 `src/figure/svgAt.ts`，拿掉那時候畫不出來的分支（留下被引用的定義），四格不再帶著整輪的隱藏影格；四格每一格照存檔的根節點（viewBox 等）；依賴格數的測試固定計時（`docs/review/mixed-shapes.md` §32）。

第 24 輪：四格的每一格外面是固定大小、會裁切的框，裡面是存檔的根節點（和內容一起改 id、命名空間留著）；被引用的元素整個留著，`<use>` 照複製出來的樣子判斷；外框效果也看 style 屬性（`docs/review/mixed-shapes.md` §33）。

第 25 輪：四格的每一格改成那個時間取樣出來的獨立 SVG 文件（`<image>` 裡的 base64），樣式表、id、根節點都只在那一格裡；外框效果照 CSS 生效的值判斷（`styleDecls`）；`url(#id)` 的寫法找引用和改名共用（`docs/review/mixed-shapes.md` §34）。

第 26 輪：display、visibility 也照 styleDecls 生效的值（不分大小寫），空的 CSS 宣告不算；圖檔的大小共用 `src/figure/svgSize.ts`（in、cm 等單位，四格、PNG、圖片尺寸、白板播放、匯出都用）；`tokenize` 認得單引號、等號旁的空白、引號裡的 >；`URL(#id)` 不分大小寫（`docs/review/mixed-shapes.md` §35）。

第 27 輪：拆標籤改成自己掃描（DOCTYPE 的內部宣告整段算文字），`rootTag` 找真正的根節點（判斷動畫、四格、讀大小、匯出都用），`startTag` 組開始標籤；PNG 畫布照比例縮到上限（`fitCanvas`）；白板播放器改名用 `renameUrlRefs`、安全過濾用 `hasNonLocalUrl`（`docs/review/mixed-shapes.md` §36）。

第 28 輪：SMIL 的取樣移到 `src/figure/smil.ts`，照瀏覽器的規則（fill、from/to、時間單位、begin、repeatCount、<set>、不合法的 keyTimes；不支援的停在原本的樣子，動畫元素都拿掉）；屬性值解開 XML 字元參照；照命名空間認元素（<v:svg>、<v:animate>）；只有 metadata 的動畫也有四格；匯出只拿掉 max-width（`docs/review/mixed-shapes.md` §37）。

第 29 輪：手寫 SMIL 先收集所有動畫和目標（href 照命名空間），同一個目標晚開始的優先；屬性名稱要合法；值寫到生效的地方（被 style 蓋掉時寫進 style）、只有 to 的動畫從 style、繼承、初始值開始；時間的邊界容許浮點誤差；顏色先看；清單中間有空的不合法（`docs/review/mixed-shapes.md` §38）。

第 30 輪：屬性照命名空間比（xlink:title 和 xl:title 是同一個）；用在這個元素上的幾何屬性也是 CSS 屬性，有樣式表時寫進 style；有樣式表時只有 to 的 CSS 屬性動畫不知道原本的值（只修好一部分）；初始值照元素；時間照整數微秒；網址片段先解開 %XX；白板播放器的安全過濾照本名檢查 href（`docs/review/mixed-shapes.md` §39）。

第 31 輪：路徑的 d 不算 CSS 屬性（Chrome 的 d 動畫改的是屬性），動畫的值一律也寫成屬性；href 和 xlink:href 是同一個連結（改的是沒有前綴的 href），attributeName 的前綴照動畫元素讀，其他有前綴的屬性沒有作用；網址照 URL 的規則整理，空的 href 是所在的元素；白板的 begin、end 跟著改名，前綴改成 wbanim1_（`docs/review/mixed-shapes.md` §40）。

第 32 輪：動畫的值只寫生效的地方（寫得進 style 的屬性不動：選擇器看的是原本的屬性）；屬性照型別補間（字串型別的逐格切換、整數四捨五入、圓弧的旗標不補間：pathData.ts），transform、direction 這類動畫改不了；白板清理連結不改變生效的連結，暫停、重播也控制裡面的 <svg>（`docs/review/mixed-shapes.md` §41）。

第 33 輪：動畫的值照屬性的型別解析，有一個不合法整個動畫沒有作用（smilValue.ts：型別表和補間的型別合成一張）；from、to 和 values 的時間算法不同（fromToAt）；attributeType="CSS" 只改 CSS 屬性；style 裡的簡寫（font、marker、all）也算宣告；<use> 的 width、height 不是 CSS 屬性（`docs/review/mixed-shapes.md` §42）。

第 34 輪：巢狀 <svg> 的 x、y、width、height 寫成屬性（Chrome 照屬性裁切）；有對應 CSS 屬性的才認 inherit；style 裡的簡寫和完整的名稱照順序比，是簡寫時拆出原本的值；路徑、顏色的文法照 Chromium、CSS Color 4；一個長度可以是 calc() 這類數學函式（cssCalc.ts，照長度的次方算）；stop 的 offset 只認數字（`docs/review/mixed-shapes.md` §43）。

第 35 輪：白板預覽的區塊只在內容改了才重建，按鈕、點擊用現在的位置（在圖上方打字，暫停的動畫、影片不再重來；`docs/review/mixed-shapes.md` §44）。

第 36 輪：改到的範圍碰到預覽的區塊時（AI 在圖那一行的開頭插入段落），畫好的內容搬到新的區塊沿用，播放器、影片不重來；一樣的區塊照順序編號（`docs/review/mixed-shapes.md` §45）。

第 37 輪：預覽區塊的編號跟著區塊自己的文字走（CodeMirror 的 RangeSet 照修改對應位置，範圍、內容一樣才沿用），一樣的圖、影片不再拿走另一個的播放器（`docs/review/mixed-shapes.md` §46）。

第 38 輪：白板的 replaceAll（AI 的修改）照行比對，只換真正不同的那幾行（lineChanges），AI 改了播放器前後的文字、復原、重做時，中間的播放器都留著（`docs/review/mixed-shapes.md` §47）。

第 39 輪：AI 照行號改的修改自己記下留下了哪幾行（applyLineOps 的 kept → LineEditPlan），白板照這個換、不用比對，一樣的兩張圖刪了哪一張照修改本身；嚴格模式的好幾次修改合成一個（`docs/review/mixed-shapes.md` §48）。

第 40 輪：逐行作者照白板實際的修改對（每個 diff 點記下每一行是上一個點的第幾行：kept，重開時照這個重播），一樣的兩行刪了哪一個不用猜；嚴格模式保護學生內容也跟著對（`docs/review/mixed-shapes.md` §49）。

第 41 輪：復原時照出現過同一份全文的版本找作者，從最近的往前找和實際的修改（kept）對得上的那一個；kept 有一筆格式不對就整個不用（`docs/review/mixed-shapes.md` §50）。

第 42 輪：復原、重做放回的行照編輯器的復原紀錄找作者（拿掉的行一行一行記給之後的復原、重做，最近的先；diff 點記下是復原還是重做），重開後接著用存下的復原紀錄也對（`docs/review/mixed-shapes.md` §51）。

第 43 輪：白板每一筆修改都照實際的修改記逐行作者，編輯器的復原紀錄每一步拿掉的行和位置一起記（存進 undo.json），復原、重做照原本的位置放回作者；diff 點記下新的行的作者（authors），重開時照這個重播（`docs/review/mixed-shapes.md` §52）。

第 44 輪：沒有每一步拿掉的行（舊格式）、對不上的復原紀錄整個不用，不猜；沒記到放回的行寧可當成學生的；復原只改回作者時存一個只改作者的版本點（`docs/review/mixed-shapes.md` §53）。

第 45 輪：放回的行先照位置全部配好，對不上的才用猜的（不拿別的行的紀錄，寧可多保護學生）；沒有改到字的復原、重做也存只改作者的點（`docs/review/mixed-shapes.md` §54）。

第 46 輪：沒有改到字、作者也沒變的復原、重做也通知畫面存檔（不存版本點），`undo.json` 跟著更新，重開後步數一樣（`docs/review/mixed-shapes.md` §55）。

第 47 輪：桌面版關閉視窗前先存好目前的畫面、等存檔寫完才關；照比對猜作者時（存檔中斷後重開等），一樣的幾行猜留下的是學生的（`docs/review/mixed-shapes.md` §56）。

第 48 輪：關窗時等的時候又有新的修改就再存，存到沒有新的才關；每一次存不成功都用系統對話框問；照比對猜作者時，一樣的行只留下幾行、學生寫過時，留下的都當成學生的（`docs/review/mixed-shapes.md` §57）。

第 49 輪：關窗時存到畫面沒有還沒存的修改、離開的白板沒存成功的內容照匯出前的做法重存；確認視窗改成 App 內的（Enter 不會按到，Esc、✕ 是等一下）；照比對猜作者時，一樣的文字學生寫過就都當成學生的（`docs/review/mixed-shapes.md` §58）。

第 50 輪：關窗時重存離開的內容之後再看目前的畫面；照比對猜作者時，這一次新的一樣的行也算學生寫過；對話視窗疊在一起時只有最上面的處理 Esc、Tab（`docs/review/mixed-shapes.md` §59）。

第 51 輪：存檔改成版本紀錄先寫、白板最後寫，存檔中斷後白板是某一個點的全文，照那個點的作者（不用猜）；關窗時重存之後再等一次排隊中的存檔（`docs/review/mixed-shapes.md` §60）。

第 52 輪：存檔改成「全部或全不」（先寫整份的交易紀錄 saving.json，打開時沒做完就照它）；關窗時每一輪最後也看有沒有新的沒存成功的內容（`docs/review/mixed-shapes.md` §61）。

第 53 輪：讀取也排進這一刷的存檔佇列（不和存檔交錯）；先讀交易紀錄、用得到時不讀舊檔；重存待存稿前確認那一份還在（`docs/review/mixed-shapes.md` §62）。

第 54 輪：交易紀錄寫好就算存好（版本檢查也算它，比版本檔新或版本檔壞掉時照它）；重存不存已經被畫面接手的草稿（`docs/review/mixed-shapes.md` §63）。

第 55 輪：畫面打開時讀磁碟和接手待存稿在同一步（背景的重存插不進來）；交易紀錄寫好之後的檔案寫不進去不算存檔失敗（`docs/review/mixed-shapes.md` §64）。

第 56 輪：白板一讀到就準備好存檔（不等講義）；接手的待存稿記下是哪一次打開接手的，只有那一次能還給背景（`docs/review/mixed-shapes.md` §65）。

第 57 輪：匯出前和關窗前用同一套「全部存好」（saveEverything），畫面在存的時候才接手的那一份也再存一輪（`docs/review/mixed-shapes.md` §66）。

第 58 輪：刪除途中關窗不再卡住（正在刪除的待存稿不重存、等刪除做完、兩輪之間先停一下），逾時後舊流程停下來不再重存（`docs/review/mixed-shapes.md` §67）。

第 59 輪：刪除失敗時同一個畫面恢復存檔、再存一次（不重新載入），從確認刪除就算正在刪除（`docs/review/mixed-shapes.md` §68）。

第 60 輪：刪除資料夾失敗時拿掉清單上的刪除標記（恢復存檔時圖檔也重寫），存目前的畫面失敗時先等完已經確認的刪除再判斷（`docs/review/mixed-shapes.md` §69）。

第 61 輪：刪除資料夾刪到一半就算刪除（一個都沒刪才放回清單），復原紀錄寫不進去時交易紀錄留著，存目前的畫面每一次失敗都先等已經確認的刪除（`docs/review/mixed-shapes.md` §70）。

第 62 輪：刪除先把整個資料夾搬進垃圾桶（一刷、對話、專案都不會刪到一半；清不掉的提示並自動再清），桌面版的檔案錯誤一律轉成 Error，補存失敗也先等已經確認的刪除（`docs/review/mixed-shapes.md` §71）。

第 63 輪：刪除前寫下未完成的刪除，中斷時下次開啟 App 接著辦（再搬一次或放回清單），重存只回報還在等著存的，刪除的提示蓋掉前一次刪除的提示（`docs/review/mixed-shapes.md` §72）。

第 64 輪：清單上的刪除標記才是刪除算數的那一刻，沒有標記的紀錄接著辦時只刪掉紀錄；標記拿不掉時刪除照樣算數、畫面不恢復存檔；刪除的提示自己一條（`docs/review/mixed-shapes.md` §73）。

第 65 輪：讀清單前先等開啟 App 時接著辦的刪除；清單上的刪除標記記下是哪一次刪除寫的，接著辦時只認自己的標記（`docs/review/mixed-shapes.md` §74）。
