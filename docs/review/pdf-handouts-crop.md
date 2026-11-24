# PDF 講義與裁切：修改說明（給檢查者）

> 2026-11-24 整理。這份文件說明 `main` 上**還沒 commit** 的修改（上一個 commit 是 `db91f73`，App 內建 Python）。
> 規格以 `SPEC.md` §11.5 為準；另外改了 §12.3（工具表）、§12.6（HEIC 附件）、§12.8（虛擬檔案系統）、§12.9（Python 套件）、§14.2（匯出）。
> 功能很大（新檔 14 個、約 2,200 行，含測試；改動 35 個檔案、+1,311／-106 行），下面先講整體，再逐項講做法、信任邊界、值得特別檢查的地方。
> **另一個 AI 複查了七次（2026-11-24）**：第一次找到 4 個 P2、3 個 P3，第二次找到 2 個 P2、4 個 P3，第三次、第四次各找到 2 個低頻的 P3，第五次找到 1 個 P2（橡皮擦擦不掉預設粗細的筆跡）、1 個 P3，第六次、第七次各找到 1 個低頻的 P3，都修了，另外順便修了 2 個同類的問題。最大的改變是 **App 自己用的 Python 和 AI 的分開**（第一次）、**寫進白板的那一刻再看一次鎖定並照路徑重新找原圖**（第二次）。程式和 SPEC 的註記裡「2026-11-24 複查」是第一次、「第二輪複查」是第二次、「第三輪複查」是第三次、「第四輪複查」是第四次、「第五輪複查」是第五次、「第六輪複查」是第六次、「第七輪複查」是第七次。修了什麼、怎麼測的見文末七節，下面各節已經照修改後的樣子更新。

## 做了什麼

老師給的 PDF 講義可以放進白板、在頁面上手寫、轉成可以編輯的文字；使用者和家教 AI 都能從檔案（PDF 的頁、圖片、Word 的內嵌圖、影片的畫面、白板上的圖）裁出一塊放上白板。兩件事一起設計：PDF 的一塊、影片的一格都是「有來源的裁切」，之後 ✂ 可以從來源重新裁。

| 功能 | 入口 | 主要程式 |
|---|---|---|
| 插入 PDF（四種方式） | 白板工具列「📄 插入 PDF」；貼上、拖曳 PDF；對話附件的 PDF | `src/pdf/PdfFlows.tsx`、`boardPdf.ts`、`documents.ts`、`pdfDoc.ts` |
| 在頁面上手寫 | 頁面圖上的「✎ 編輯圖」→ 圖案視窗（頁面鎖成底） | `src/figure/FigureEditor.tsx`、`pressureBrush.ts`、`strokeOutline.ts`、`src/pdf/pageFigure.ts` |
| 轉成文字（OCR） | 插入 PDF 時選「頁面＋轉成文字」「只轉成文字」 | `src/pdf/transcribe.ts`、`src/app/figureAi.ts` 的 `transcribe` |
| 使用者裁切 | 選頁視窗、檢視視窗的「✂ 框選一塊」；影片的「📷 截圖到白板」；有來源的圖再按 ✂ | `src/components/ImageFlows.tsx`、`src/pdf/sourceImage.ts`、`src/editor/videoBlock.ts` |
| 打開 PDF | 白板上的 PDF 連結：閱讀模式點一下、編輯模式 Ctrl＋點 | `src/components/Whiteboard.tsx`、`PdfFlows.tsx` 的 viewer |
| AI 裁切 | 新工具 `insert_image_region`；`view`、`view_figure`、`view_video` 加 `grid` | `src/agent/tools.ts`、`src/pdf/imageRegion.ts` |
| AI 讀 PDF | 虛擬檔案系統 `/this/documents/` | `documents.ts` 的 `documentsMount` |
| Python 的幫助 | pdfplumber 表格、圖片位置；整理掃描頁；HEIC 轉 JPEG；`run_python` 吃 PDF 的頁；`wb.image` | `src/python/appTasks.ts`、`wbModule.ts`（`WB_APP_MODULE`）、`access.ts`、`manifest.ts` |
| HEIC 照片 | 對話附件、白板插入圖片 | `src/attach/browser.ts`、`types.ts`、`ImageFlows.tsx` |
| 匯出 | Markdown／Obsidian：PDF 複製到 `pdf/`、頁面圖下面加原頁連結 | `src/export/markdown.ts`、`run.ts` |

## 使用者定案的設計（2026-11-24，18 題都「同意建議」＋兩個補充）

1. PDF 從白板「📄 插入 PDF」和對話附件都能進來；原檔存在這一刷的 `documents/`。
2. 四種方式：頁面圖片（預設）／頁面＋文字／只轉文字／只放連結。
3. 縮圖勾選頁面；超過 20 頁提醒（不擋）。頁面是長邊 2000 px 的 JPEG。
4. 手寫在圖案視窗，頁面是鎖住的底；筆跟觸控筆壓力變粗細。
5. 轉文字：預設 AI 轉寫；沒有 AI 時數位頁用文字層，掃描頁不能轉。頁裡的圖自動裁下來放在對應位置；文字放在頁面圖下面；每頁文字前面加「📄 講義.pdf 第 3 頁」連結。
6. **補充（使用者）**：PDF 有可信的文字層時，轉寫時給 AI 參考；沒有就不給。
7. AI 工具 `insert_image_region`：0～1 的相對範圍；裁好的圖回給 AI 檢查；同一張每輪最多重裁 2 次；看圖工具加格線。
8. 裁切記下來源，之後 ✂ 可以從來源重新裁（放大範圍、恢復整張）。
9. 學生自己附上的檔案只有學生要求時 AI 才裁；唯讀模式（提示、費曼）不提供；嚴格模式送內容審查。
10. 使用者的影片「📷 截圖到白板」、PDF 的框選。
11. 來源記在 metadata；圖說不自動加「出自…」。
12. 匯出：PDF 複製到 `pdf/`；Obsidian 用連結、不嵌入（Obsidian 的 PDF 檢視器不能手寫）。
13. **補充（使用者）**：「Python 預設可以常規使用」，四個提案都同意：pdfplumber 表格與圖片位置（pdfplumber 改成基本包）、整理掃描頁、AI 用 Python 處理 PDF 的頁（`run_python` 的 PDF 頁輸入＋`wb.image`）、HEIC 用 pillow-heif 轉。

## 資料格式

### 圖檔 metadata（`src/figure/svgFile.ts`）

- 新的 `origin: "page"`：PDF 的一頁。
  - SVG 本體：外層 `<svg>`（`viewBox` 是顯示範圍，可以是裁切後的）＋整頁的 `<image>`＋一層巢狀 `<svg>`（Fabric 的 `toSVG` 筆跡，寬高、`viewBox` 換成頁面的大小，`src/pdf/pageFigure.ts` 的 `annotationLayer`）。
  - `meta.image`：頁面像素大小；`meta.fabric`：筆跡的 Fabric 場景（可以再編輯）；`meta.crop`：顯示範圍（頁面像素）；`meta.from`：來源。
- 新欄位 `from: FigureFrom`（所有 origin 都可以有）：
  ```ts
  { kind: "pdf" | "video" | "image" | "docx" | "figure"; path: string; name?: string;
    page?: number; time?: number /* 秒 */; image?: number /* Word 第幾張 */;
    box?: [x, y, w, h] /* 0～1，相對於來源整張；沒有就是整張 */ }
  ```
  `path` 是這一刷資料夾裡的路徑（`documents/x.pdf`、`attachments/x.mp4`、`media/x.mp4`、`figures/x.svg`），AI 從學習包裁的是虛擬檔案系統的路徑（`/course/…`）。
- 裁切、截圖的結果是一般的 `origin: "import"` 圖（`photoFigure`），點陣圖只有裁好的那一塊，`from.box` 記範圍。
- 依照記憶「圖形格式先不管相容」（2026-11-21 還沒有舊圖），沒有做舊格式的轉換。

### `documents/`（`src/pdf/documents.ts`）

- `documents/<id>.pdf` 原檔、`documents/<id>.json` 逐頁文字（`DocText`，和附件同一種格式）、`documents/index.json` 清單（`Attachment` 紀錄＋`sha256`）。
- 同樣內容（SHA-256）只存一份；寫入排進 `documents/` 的佇列（`enqueueSave`）；失敗時刪掉這次寫下的檔案。100 MB 上限；檔頭要是 `%PDF-`；有密碼的 PDF 說明原因。
- `listDocuments` 讀不到或內容壞掉時**丟出錯誤**（不當成空的，否則下一次插入會把清單蓋掉）；只有列清單給使用者看、掛虛擬檔案系統時 `catch` 成空的。

### 白板上的寫法

- 頁面圖：`![講義 第 3 頁](figures/img-xxxx.svg)`（一般的圖檔語法）。
- 連到 PDF：`[📄 講義.pdf 第 3 頁](documents/<id>.pdf#page=3)`；只認 `documents/`、`attachments/` 底下一層的 `.pdf`（`safePdfPath`：不能有 `..`、不能是絕對路徑、不能有網址的 scheme）。

## 各部分的做法

### 1. 插入 PDF（`PdfFlows.tsx`）

- 狀態：picker（清單）→ pages（縮圖、勾選、方式、整理掃描頁）→ 或 viewer（檢視、翻頁）。`docRef` 記目前開著的 PDF（縮圖是一張一張畫的，視窗關了、換了一份就停；React state 要等重新渲染，不能用）。pdf.js 的文件每份只開一次（`openPdfDoc`），關視窗時 `close()`。
- `run()`：每一頁畫成圖（`PAGE_MAX_SIDE = 2000`，JPEG 0.85）→（勾了且是沒有文字層的頁）Python 整理掃描頁 → 頁面圖（`pageFigure`）→（要文字時）先用 Python 讀這頁的表格與圖片位置，再轉寫。**全部做完才一次放上白板**（`insertBlock(..., "import")`，一個復原步驟），中途失敗、停止白板不變。
- 白板鎖住（AI 工作中）不能開始；做完時 AI 剛好開始用白板：結果留著（`readyRef`，key 是來源、方式、頁、整理掃描頁），同樣的選擇再按「插入」直接放，不重新轉寫（這是這次複查修的，見文末）。
- 「✂ 框選一塊」：整頁畫成 2000 px，交給圖片的裁切視窗（`ImageFlows.openSource`），記下 `from: { kind: "pdf", path, page, name }`，範圍存進 `from.box`。

### 2. 在頁面上手寫（`FigureEditor.tsx`）

- `page = baseImageOf(initialSvg)`（只在 `origin === "page"` 時）。頁面是 Fabric **下層畫布元素的 CSS 背景**（`lowerCanvasEl.style.backgroundImage`，100% 100%），Fabric 本身的背景透明：所以頁面跟著縮放、不能被選、不會被擦掉、不進復原紀錄，`toSVG`／`toObject` 也不會包含它。
- 畫布大小就是頁面大小（`canvasSizeOf`；不套 200 的下限，見文末）。頁面模式不顯示 📐 畫布大小、🪄 AI 美化、「保留整張」，方格預設關。
- 存檔：`pageFigure(page, { annotations: canvas.toSVG(...), fabric: canvas.toObject(["wbData"]), crop: 原本的, from: 原本的 })`；筆跡全部擦光也可以存（就是原頁）。
- **壓力筆**（`pressureBrush.ts`）：`PressureBrush extends PencilBrush`。Fabric 用滑鼠事件（拿不到壓力），所以畫布的 `upperCanvasEl` 另外聽 `pointerdown`／`pointermove`（capture）記下 `{ pen, pressure }`（`penRef`），筆刷每加一點讀一次。滑鼠、手指固定 0.5。每一筆存成**填色的外框路徑**（`strokeOutline.ts`：每點的寬度 × `pressureFactor(p) = 0.4 + clamp(p) × 1.2`，兩端用圓弧封口），不是有寬度的線。
- **🧽 擦掉**：`perPixelTargetFind`（照實際畫到的像素判斷，長筆跡的外框不會隔空被擦）＋`setTargetFindTolerance(6)`（第五次複查：原本直接設 `targetFindTolerance`，Fabric 取樣用的小畫布沒跟著調整；縮放後高解析度的倍數變了也重新調整）。碰到哪一個由 `eraserHit` 自己找（第五次複查之後）：外框加上容差先篩（只是省時間），再用 Fabric 的 `isTargetTransparent` 照像素看，從最上面找起；拖動時從上一個位置到這裡每隔 4 個螢幕像素看一次（`ERASER_STEP`，比容差的兩倍小），每一點擦最上面碰到的一個；上一個位置連同那時的畫面（Fabric 的轉換、畫布元素在螢幕上的位置和大小：Fabric 照這些把螢幕位置換成畫布座標）一起記，畫面變了就從這一點重新看（第六、七次複查）。自己找不到時才用 Fabric 給的 `opt.target`（照像素找不了的環境，例如 jsdom）；按下、拖過碰到的物件刪掉，放開時若有刪掉就 `fire("object:modified")` 記一個復原步驟（刪除時 `restoring` 擋住逐個記錄）。

### 3. 轉成文字（`transcribe.ts`、`figureAi.ts`）

- `figureAi.transcribe(pageImage, ctx)`：照「微調插入的圖片」的做法，查模型能力（不收圖丟 `NoVisionError`）後**再連一次**（中間撤回 AI 同意、換了設定就不送）。
- `usableTextLayer`：少於 20 個字、或 5% 以上是私用區（U+E000–F8FF）／替代字元（U+FFFD）就不給 AI（亂碼會帶偏）。
- `transcribeMessages`：system 規則＋頁面圖；有文字層、表格、圖片位置時各自加一段說明（`TEXT_LAYER_NOTE`、`TABLES_NOTE`、`IMAGES_NOTE`），沒有就不加。
- AI 用 `[[圖 x= y= w= h= | 說明]]` 標頁裡的圖（`parseTranscript` 的 `FIGURE_RE`），`clampBox` 限制在 0～1、寬高至少 0.02；`snapToImage`：和 PDF 記錄的圖片範圍重疊比例 ≥ 0.3、或中心落在裡面，就換成確切的範圍（外加 0.004 的邊）。
- 沒有 AI、模型不收圖、AI 失敗：用文字層，pdfplumber 的表格接在後面，並列出提示；掃描頁就寫「（第 n 頁沒有轉成文字：原因）」。

### 4. 使用者的裁切（`ImageFlows.tsx`、`sourceImage.ts`）

- `openSource(img, from, caption, at?)`：從來源的整張開裁切視窗；`at` 是影片截圖時影片那一行的位置。按「插入」時 `board.insertBlockAfterVideo(src, at, …)` 照影片那一行**現在**的位置找（同一支影片有好幾行時用離 `at` 最近的，找不到就照游標放）。
- 按「插入」「套用」時先看一次白板是不是鎖住（`locked()`）：鎖住就不放、視窗留著、顯示「等 AI 用完再按」。
- **寫進白板的那一刻再看一次**（第二次複查）：`confirmInsert` 處理完圖片（`prepareRaster`）之後、`replaceFigure`（裁切、AI 微調、重新標註共用）寫之前都再看一次；鎖住就丟出 `FlowNotice`，照原樣顯示（不加「插入失敗：」這類前綴）。
- **換掉原圖前照路徑重新找**：`board.figureRange(anchor)` 用 `scanBlocks`（白板預覽找區塊的同一個函式，跳過程式碼區塊）找獨立一行、路徑相同的圖。`anchor` 是開視窗時用 `board.trackFigure(path, line)` 記下的（`FigureAnchor`：`range` 是那一行去掉前後空白的範圍，從「![」到「)」；`alone` 是那時白板上只有這一處用這張圖），之後白板的每一次修改都照著移過去（開頭 `mapPos(from, 1, TrackAfter)`、結尾 `mapPos(to, -1, TrackBefore)`；第三次複查）：用頭尾都在裡面的那一行。第一個字或最後一個字被刪掉、改寫時回傳 null，記成找不到、不再移動（第四、五次複查：第四次只記開頭，有縮排時記到空白上）。找不到或那一行已經不是獨立一行的圖：`alone`、現在也只剩一處才用它，否則不猜。找不到就說明「這張圖已經不在白板上了」、不寫。記下的位置用 `WeakRef` 記著，視窗的狀態丟掉後自動清掉。
- **AI 微調做完時白板被鎖住**：結果不留、白板不變，視窗回到輸入，說明等 AI 用完再按「開始微調」（使用者選的做法；會再花一次產圖的費用）。按下時就鎖住的話什麼都不送。
- ✂ 裁切有 `from` 的 `import` 圖：先 `loadSourceImage(from, deps, signal)` 重新讀來源整張（PDF 的頁用 pdf.js、影片用 `captureFrames` 截那一格，長邊 1920），裁切視窗的初始範圍是 `from.box`；可以放大範圍、恢復整張（存檔時沒有 `box` 就刪掉）。讀不到（來源不見、`kind` 是 image／docx／figure、學習包的路徑）就照舊在現有的圖上裁，**`from` 照樣留著**（點陣圖：`nestedFrom` 把在現有的圖上選的範圍換算成相對於來源整張的；SVG 圖：存的是來源整張，範圍就是 `relativeBox`）。
- 整理過的 PDF 頁（`from.clean.angle`）：`loadSourceImage` 畫出那一頁後，用 App 的 Python 照同一個角度再整理一次（`clean_scan(src, 88, angle)`，不再估角度），看到的和第一次一樣；`cleanAngle` 只收 -5～5 的數字；角度不合理、當下不能用 Python 就回傳 null（在現有的圖上裁，不拿沒整理的原頁代替）。
- 讀來源的等待視窗關掉：換號（`waitRef`）並停止（`waitAbort`，要用 Python 重新整理的也停）。
- 頁面圖的 ✂：`recropPage` 只換外層 `<svg>` 的 `width`、`height`、`viewBox`，頁面與筆跡不動，可以恢復整頁。
- 「📷 截圖到白板」（`videoBlock.ts`）：只有本機影片（線上影片瀏覽器不讓讀畫面）。

### 5. AI 的工具（`tools.ts`）

- `insert_image_region`：見 SPEC §11.5。來源解析順序：以 `/` 開頭 → 虛擬檔案系統（`vfs.file`：影片要 `time`、PDF 要 `page`、其他用 `view`，Word 圖用 `image`）；`figures/…` → 白板圖（先 `stillFigureSvg` 再轉 PNG）；其他 → 白板上的影片（`boardVideoPath`，`safeMediaPath` 檢查）。
- `from.path` 用 `VFile.local`（這個對話自己的檔案在資料夾裡的路徑：`attachments/x`、`documents/x`），使用者之後 ✂ 才讀得回整張；學習包、別刷的檔案沒有 `local`。
- 重裁：`turn.regionCrops[path] = 第幾次`；`replace_path` 是這一輪 `insert_image_region` 放上的圖才算重裁，第 3 次重裁拒絕並請 AI 說明。只有真的寫進白板（`modified`）才記。
- 結果的 `images` 附上裁好的圖；嚴格模式下 `insert_image_region` 在 `REVIEW_TOOLS` 裡（寫白板前審查）。
- 只在寫入模式提供（`toolsForMode`：`imageRegion && !readOnly`）；`loop.ts` 要同時有 `host.imageRegion` 和 `host.vfs`。
- `withGrid`：`view`、`view_figure`、`view_video` 加 `grid: true` 時，附上的圖畫上 0.1 一格、標數字的格線（`imageRegion.ts` 的 `gridImage`），標籤加「（有格線）」。
- prompt（`sessionPrompt.ts`、`mentor/prompt.ts`）：新的「白板上的 PDF 與裁切」一段、`/this/documents` 的說明、PDF 表格用 pdfplumber 不要看圖抄。

### 6. Python 的幫助

- **App 自己用的 Python**（`appTasks.ts` 的 `AppPython`＋`wbModule.ts` 的 `WB_APP_MODULE`）：**和 AI 的 `PythonEngine` 分開**（第一次複查後改的）。`SessionView`、`MentorView` 各有 `appPythonRef`，`boardPdf({ python: () => appPythonRef.current ??= new AppPython() })`；換刷、換對話、關掉時 `close()`。
  - `AppPython.run` 第一次用時才開一個 `PythonEngine`；執行中的個數歸零後計時 2 分鐘（`APP_PYTHON_IDLE_MS`），到了就關掉那個 `PythonEngine`（下次用時再開，檔案從 Cache Storage 讀，不用重新下載）；`close()` 之後不再開（丟出「Python 已停止」）。
  - **`PythonEngine.close()`**（第二次複查加的）：`dispose` 只結束沙盒，準備中（下載、讀檔、啟動）、排隊中的執行之後還會再開一個沙盒；`close` 另外停止它們（每個執行的停止訊號和 `closing` 合成一個，`eitherSignal`），之後的執行直接丟出錯誤，`start` 也不再建立沙盒。App 的 Python 閒置、換對話時用它；AI 的 Python 換刷、換對話、關掉時也改用它（逾時、按了停止照舊用 `dispose`，之後重新開始）。
  - 下載的檔案（快取）和 AI 的共用；沙盒、記憶體、變數都分開。
  - 呼叫的程式（`appTaskCode`）：
    ```python
    def _wb_app_task():
        import pdfplumber          # 寫出來，App 才會自動載入（find_imports 看得到函式裡的 import）
        import wb_app
        wb_app.run(wb_app.pdf_page, "/data/app/<uid>.pdf", 3)
    try:
        _wb_app_task()
    finally:
        del _wb_app_task           # AI 的全域變數裡不多出任何名稱（出錯也一樣）
    ```
  - `wb_app.run` 印出 JSON、**刪掉傳進來的檔案**；結果不寫進 `/outputs`（AI 看不到 App 的暫存檔）。
  - **排隊**（`runtime.ts` 的 `PythonEngine.run`）：同一個 Python 同時有好幾個執行時一次只跑一個（`tail` promise 串起來），時間上限從輪到它才開始算；排隊時按停止直接回來，不影響正在跑的、也不讓後面的插隊。分開之後 AI 和 App 不再互相排隊；App 自己同時有兩件事（例如整理掃描頁時又轉 HEIC）時仍然用得到。
  - `pdf_page`：pdfplumber 的 `find_tables`（範圍、格子文字；康熙部首等相似字 NFKC 正規化）、`page.images`（0～1 的範圍）。
  - `clean_scan(src, quality=88, angle=None)`：只用 numpy＋PIL。給了 `angle` 就照它拉直（限制在 -5～5，重新裁切時用）。拉直（投影法找 -5～5 度最整齊的角度，空角用紙的顏色補）、背景變白（除以縮小、MaxFilter、模糊後的背景）、每個通道各自拉白（第 75 百分位）、最暗 1% 拉黑；背景中位數 < 150 的深色頁只拉直（`whitened: false`）。`_otsu` 對整頁同一色（0/0）用 `nan_to_num` 處理。
  - `heic_to_jpeg`：pillow-heif（有解碼器 libde265、沒有編碼器）＋`ImageOps.exif_transpose`，長邊 1600。
- **AI 的 `run_python`**（`access.ts`）：`files` 可以寫 `/this/documents/講義.pdf#page=3`，App 先用 pdf.js 畫成 PNG（長邊 2000），Python 裡是 `/data/this/documents/講義.pdf-page-3.png`。`wb.image(圖, 標題)` 把 PIL Image／numpy 陣列／圖檔存成結果（SVG 包 PNG，`kind: "figure"`），`packages.ts` 看到 `wb.image` 自動載入 pillow。
- **套件**（`manifest.ts`）：pdfplumber `base: true`（連同 pdfminer.six、cryptography 等，基本包 37 → 46 MB，設定頁文字跟著改）；允許清單加 pillow-heif、opencv-python、scikit-image（按需下載），完整清單約 125 MB（照清單與 lock 檔實際算的）。

### 7. HEIC（`attach/browser.ts`、`ImageFlows.tsx`）

- `isHeic`：副檔名 `.heic`、`.heif` 或 MIME `image/heic|heif`。
- 對話附件：`savePending(..., { heicToJpeg })` 轉成 JPEG、檔名改 `.jpg` 再存；沒有轉換器就丟出說明（請先轉成 JPG），不存原檔。
- 白板插入圖片：轉換中顯示等待視窗；`accept` 加 `.heic,.heif`，貼上、拖曳也認。關掉等待視窗就停止轉檔（`heicToJpeg(bytes, signal)`）；讀檔時就關掉的不送去轉檔。
- 用的是 App 自己的 Python：照片不會進到 AI 的 Python。
- 對話附件：`savePending(..., { heicToJpeg, signal })` 把這一輪的停止訊號交給轉檔（第二次複查）；轉檔中按 ⏹ 就停，不顯示錯誤，草稿與附件留在輸入框（家教、總導師都一樣）。

### 8. 匯出（`export/markdown.ts`、`run.ts`）

- `pdfNamesOf`：讀 `documents/index.json` 與對話附件，得到「路徑 → 原檔名」。
- 連到 PDF 的連結（`parsePdfHref`）改成 `pdf/<檔名>#page=n`；Obsidian 用 `](<./pdf/講義.pdf#page=3>)`（不編碼）。檔名去掉 Windows 不能用的字元與 `#`、`%`，同名加「（2）」；Obsidian 再去掉 `[ ] # ^ |`。
- 頁面圖**自成一行**（不在表格、清單、引文裡）時，下面空一行加「[📄 講義.pdf 第 3 頁](pdf/…#page=3)」。加行之後，後面影片的行號照實際的算（測試有）。
- PDF 用 `copyVideo` 那一套複製；不見或複製失敗時連結照原本的寫法，完成時列出警告。

## 信任邊界與安全

1. **路徑**：白板上的 PDF 連結只認 `safePdfPath`（`documents/` 或 `attachments/` 底下一層、`.pdf` 結尾、沒有 scheme、不以 `/` 開頭）。`boardPdf.bytes` 也先過它。影片走原本的 `safeMediaPath`。
2. **Python 的回傳照樣當成不可信的資料**：第一次複查後 App 的 Python 和 AI 的分開了，AI 的程式碰不到 `wb_app`、App 傳進去的檔案；驗證照樣留著（結果是從印出來的文字解析的，圖片的 data URL 會放進 SVG 的屬性）。
   - `parsePdfPageInfo` 丟掉形狀不對的表格與範圍；範圍之後一律過 `clampBox`。
   - 表格放上白板用 `markdownTable`（每一格當純文字、跳脫所有 Markdown 語法，§12.9）。
   - 圖片（整理掃描頁、HEIC）：只收純 base64、正整數且 ≤ 20000 的寬高（`jpegOf`）：data URL 會放進圖檔 SVG 的屬性（這次複查加的）。
   - 拉直的角度：Python 傳回的、圖檔 metadata 記的（圖檔可能是 AI 寫的）都只收 -5～5 的數字，傳給 Python 時是數字字面值。
   - 傳進 Python 的檔案（使用者的 PDF、照片）由 `wb_app.run` 刪掉。原本共用直譯器時 AI 的程式改得到 `wb_app`、可能在刪掉前讀到（照片是學生還沒決定插入就送進去的），第一次複查後分開了。
3. **AI 使用同意**：轉寫和其他 AI 呼叫一樣走 `conn()`，查完模型能力後再確認一次。
4. **PDF 內容進到 AI 的 prompt**：文字層、表格是參考資料，和附件的文字一樣有 prompt injection 的可能，沒有額外處理（和現有附件一致）。
5. **AI 對學生檔案的行為**：工具說明與 prompt 寫明學生自己附的檔案只有學生要求時才放上白板；這是指示，不是程式強制（和 `insert_chat_image` 一樣）。

## 值得特別檢查

1. **頁面模式的圖案視窗**：頁面是 CSS 背景、不是 Fabric 物件。請檢查縮放、平移、匯出 SVG 時位置都對齊；存檔後再開，筆跡疊在原位；擦光再存；裁切過的頁（`meta.crop`）再編輯，存檔後裁切範圍還在。
2. **壓力筆**：`pointer` 事件先於 Fabric 的 `mouse` 事件到（capture），每一筆的第一點有正確的壓力；筆和滑鼠交替使用時不會沿用上一次的壓力；`needsFullRender`、`_render` 的覆寫在長筆跡時不會太慢。
3. **🧽 擦掉**：一次拖過擦掉多個只算一個復原步驟；擦到群組、文字、形狀（不只筆跡）也會整個刪掉（說明是這樣寫的）；在選取工具和擦掉之間切換時 `evented`、`perPixelTargetFind` 正確還原。
4. **`recropPage`**：只換外層 `<svg>` 的屬性，不能動到巢狀筆跡 `<svg>` 的屬性（regex 只換第一個 `<svg>` 開頭標籤）；`stripFigureMeta` 之後第一個 `<svg>` 一定是外層嗎？
5. **有來源的重裁**（`ImageFlows.confirmCrop` 的 `fromSource` 分支）：範圍不變、圖說不變時不產生新圖檔（`before` 用 `pixelBox(from.box)`）；恢復整張時 `from.box` 要刪掉；`parent` 記下原圖。
6. **`insert_image_region`**：
   - 重裁計數：`replace_path` 指的不是這一輪放上的圖時算第一次（`count = 0`）；連續重裁的新圖路徑接著計數。
   - `insert_before_line` 和 `replace_path` 都沒給時拒絕；兩個都給時以 `replace_path` 為準（`placeFigure`）。
   - 影片時間 `timeArg` 的格式、超過影片長度時 `captureFrames` 的行為。
   - `from.path` 用 `f.local ?? f.path`：學習包的來源記的是虛擬檔案系統路徑，使用者 ✂ 時讀不到（會退回在現有的圖上裁），這是預期的。
7. **轉寫的 prompt**（`transcribe.ts` 的 `transcribeMessages`）：文字層、表格、圖片位置三段說明只在有資料時加入；AI 回覆的清理（`cleanTranscript`：拿掉 ```` ```markdown ```` 外框等）是否太寬或太窄。
8. **`snapToImage`** 的門檻（0.3 或中心在裡面）：AI 框的是整張圖裡的一小塊時，是否會被錯誤地放大成 PDF 記錄的整張圖。
9. **插入 PDF 的取消**：轉寫中按「停止」→ `abort`，已經做好的頁不放上白板；關掉視窗也一樣；`readyRef` 在關窗時清掉。
10. **匯出**：頁面圖下面的原頁連結只在「整行只有這張圖」時加；在清單、引文、表格裡的不加。Obsidian 的連結格式 `](<./pdf/…#page=3>)` 在 Obsidian 裡點得開、跳到那一頁（我們沒有在 Obsidian 實測這個格式；影片的同類格式 2026-11-21 實測過）。
11. **HEIC**：沒有 Python（例如環境不支援）時的提示；轉換失敗時附件草稿留在輸入框（`savePending` 原本的回滾）。
12. **Python 的排隊**（`PythonEngine.run` 的 `tail`）：這是 AI 的 Python 和 App 的 Python 都用的核心，請特別看停止的語意——排隊中停止、執行中停止、下載中停止（變數留著）、逾時（沙盒結束）都和原本一樣；排隊中的那一個被停止時，後面的仍然要等前面正在跑的。`runtime.test.ts` 有兩個新測試，原本 13 個測試沒改。
13. **`documents/index.json` 的併發**：兩個分頁同時插入同一份 PDF（`enqueueSave` 只在同一個分頁裡排隊）。
14. **記憶體**：一次選很多頁時，所有頁面圖（每頁約 0.3～0.6 MB 的 data URL）都留在記憶體裡直到最後一起放上白板。
15. **`AppPython` 的生命週期**（第一次複查）：執行中不會被閒置計時關掉；執行完才開始計時；`close()` 會讓執行中的失敗（「Python 已停止」）；React 開發模式的 StrictMode 會先跑一次 effect 的清除（`appPythonRef` 清成 null，下次用時再開）。
16. **擦掉被系統取消**（第一次複查）：`pointercancel`、`touchcancel` 掛在 host 的 capture；擦掉的照 `canvas.insertAt(原本的位置)` 倒著放回去；兩指縮放時同時被取消，`revertGesture` 看到沒有手指的變更（放回去時 `restoring` 是 true，不算手指新增的）。
17. **影片截圖的位置**（第一次複查）：`insertBlockAfterVideo` 用 `parseVideoLine(line).src` 比對影片；`#t=` 不同的同一支影片也算同一支。第二次複查後改用 `scanBlocks`：跳過程式碼區塊；沒有結尾的程式碼圍欄之後整段都不認（和預覽一樣）。
18. **替 Fabric 收尾用了它的內部方法**（第二次複查）：觸控取消時呼叫 `canvas._onTouchEnd(e)`（滑鼠、筆的取消呼叫 `_onMouseUp`），畫到一半的筆跡把 `_isCurrentlyDrawing` 設成 false、清掉上層畫布。Fabric 沒有公開的取消方法；升級 Fabric 時要重測（`eraserCancel.test.ts` 會抓到）。Fabric 在手指放開後等 400 毫秒才加回滑鼠的監聽（平常放開也一樣），所以取消後馬上用滑鼠點也要等這一下。
19. **`close` 和 `dispose` 的分工**（第二次複查）：`close` 會讓正在跑的、排隊中的丟出 AbortError（呼叫端看到的是「已停止」），之後的執行丟出「Python 已停止」。請看停止的監聽有沒有拿掉（`eitherSignal` 的 `release`）、`close` 之後 `start` 不會再建沙盒。
20. **找原圖的歧義**（第二到第五次複查）：同一張圖在白板上出現好幾行（學生複製了那一行）時，照跟著修改移動的位置找那一行。那一行的開頭被刪掉或改寫（整行刪掉、剪下、整份換掉）時記成找不到：開視窗時只有這一處、現在也只剩一處才用它，開視窗時就有好幾處一律不猜、說明找不到。AI 改白板用的是逐行的最小修改（`lineChanges`），沒動的行位置照樣跟得上；AI 改了那一行本身（例如換圖說），那一行開頭被改寫，就照上面的規則（只有一處時照樣換、圖說用視窗裡的）。在那一行開頭前插入、刪掉前一行（連換行）、改圖說（頭尾的字都在）都不算改到那一行；縮排、行尾的空白不算在那一行的頭尾裡。
21. **擦到一半時記的復原步驟**（第三次複查）：`snapshot` 在 `erasing` 時只記下 `deferred`（兩指縮放中、不是手指造成的也照樣算進 `otherChanges`）；放開時有擦掉或有 `deferred` 就記一步，取消時把擦掉的放回去之後才記。
22. **兩指縮放撤回手指擦掉的**（第四次複查）：`eraseAt` 在手指事件裡擦掉的，另外記進 `gesture.fingerErased`（物件與原本的順序）。縮放結束、縮放時別的地方也放了東西時，照相反的順序 `insertAt` 放回去；已經在畫布上的不放（縮放中被系統取消時 `onCancel` 已經放回去了，不然會放兩次）。只有手指改了東西時照舊整個畫布換回去。

## 已知限制（刻意不做或之後再說）

- ✂ 從來源重新讀只支援 PDF 的頁（這一刷的）、白板或附件的本機影片；圖片、Word 的內嵌圖、白板上的圖、學習包的檔案只記來源，裁切照舊在現有的圖裡做。
- 線上影片不能截圖。
- 轉寫一頁一頁做（沒有平行），每頁約 10～30 秒。
- 不做 PDF 的標註匯回 PDF（手寫只在 App 的頁面圖上，匯出時畫進 PNG）。
- 擦掉是整筆刪除，沒有部分擦除。

## 測試

| 檔案 | 個數 | 內容 |
|---|---|---|
| `src/pdf/pdf.test.ts`（新） | 28 | documents 的存放、去重、清單壞掉時丟錯（不是陣列、某一筆格式不對）；路徑與連結（`safePdfPath`、`parsePdfHref`、`linkAt`）；文字層可不可用、prompt 的三段參考資料、轉寫結果解析、`clampBox`、`snapToImage`；`pageFigure`、`recropPage`；`strokeOutline`、`pressureFactor`；`appTasks`（回傳解析、呼叫的程式、錯誤、圖片驗證、給角度的整理）；`AppPython`（閒置關掉、執行中不關、close 後不再開、家教與總導師用的是它、AI 的 Python 也用 close）；`nestedFrom`、`cleanAngle`；聊天附件的 HEIC 轉檔收到停止訊號 |
| `src/pdf/regionExport.test.ts`（新） | 9 | `insert_image_region` 的各種來源（PDF、學習包圖片、附件影片、白板圖、白板影片）、錯誤、重裁上限與下一輪重設、模式與工具可用性、`view`／`view_figure` 的格線；匯出的 PDF 連結、頁面圖下的原頁連結、Obsidian 格式、找不到的 PDF、加行後影片的行號 |
| `src/pdf/pdfUi.test.ts`（新，jsdom） | 40 | 真的畫出元件操作：等待視窗關掉就取消、也停止（HEIC、讀來源）；畫布大小；插入 PDF 時 AI 剛開始用白板，結果留著、同樣選擇不重做；按「插入」「套用」時白板鎖住；影片截圖照影片那一行現在的位置放（真的 `BoardController`）；只改圖說時來源留著；整理過的頁記下角度、重讀時用同一個角度；PDF 讀取中、存檔中、點連結讀取中關掉；第二次複查：處理圖片時白板被鎖住、裁切視窗開著時上面多了字、原圖被刪掉、找原圖跳過程式碼區塊、AI 微調做完時（和按下時）白板被鎖住、影片截圖不插進程式碼區塊、框選一塊時關掉視窗；第三次複查：同一張圖出現兩次時換對那一行、那一行刪掉時不猜、位置跟著修改移動；第四次複查：連續三行同一張圖、刪掉要換的那一行（連換行）時不換到下一行；開視窗時有兩處、刪掉一處時不猜（對照：開視窗時只有一處就用剩下的）；刪掉前一行、在開頭前插入時照樣找得到；第五次複查：有縮排的圖刪掉「![乙]」到行尾、留下空白時不換到接上來的丙；改圖說時照樣找得到、刪掉最後一個字就找不到；拆成兩行、前一行的開頭接上這一行的結尾都不算 |
| `src/figure/eraserCancel.test.ts`（新，jsdom） | 22 | 真的畫出圖案視窗：擦到一半 `pointercancel`、`touchcancel` 時放回去（順序一樣、復原步驟對）；一筆擦掉好幾個再取消；正常放開的對照組；拉形狀時取消；第二次複查：取消後滑鼠照樣點得到畫布、畫到一半的筆跡丟掉；第三次複查：擦到一半時有圖片放上畫布（取消後復原、重做；正常放開；沒擦到東西）；第四次複查：擦到一半變成兩指縮放、縮放時圖片放上畫布（放回去、復原重做之後都在；一筆擦掉兩個時順序一樣；最後被系統取消時只放回一次；沒有別的變更的對照組）；第五次複查：切到擦掉時取樣用的小畫布 13×13、切回筆時 1×1；高解析度螢幕乘上倍數、放得很大不用高解析度時改回來；拖過細線：一次移動跨過兩條細橫線都擦掉、點在線旁邊 6 像素內擦掉再遠不擦、每一點只擦最上面的（jsdom 沒有像素，照像素看改成看外框）；第六次複查：按著的時候放大（100% → 200%）再移動一個像素，遠處的方塊留著、之後照樣沿路擦、整筆一個復原步驟；第七次複查：按著的時候畫布在螢幕上移了位置、縮放不變（捲動：往上移 100；視窗重新排版：往左移 100），從新的位置重新看 |
| `src/figure/refineInserted-review.test.ts` | 改 | 假的白板補上 `figureRange`、`trackFigure`（ImageFlows 寫之前照路徑重新找） |
| `src/python/python.test.ts` | ＋ | PDF 頁輸入（`#page=n` → `-page-n.png`）；`wb.image`、`from wb import *` 自動載入 pillow |
| `src/python/runtime.test.ts` | ＋5 | 排隊：後面的等前面跑完才送進沙盒、時間從輪到它才算；排隊中停止馬上回來、不影響正在跑的；`close`：讀核心檔案時、執行中 close，準備中、排隊中的都停止、不再開沙盒，之後的執行丟出錯誤；`dispose` 的對照組 |
| `src/python/wb.integration.test.ts` | ＋4 | 真的 Pyodide：`wb.image`；`clean_scan`（歪 3 度的灰底頁拉直、背景變白；深色頁不刷白；傳進去的檔案刪掉）；給了角度的 `clean_scan`（和第一次自己估的結果一模一樣、角度限制在 -5～5）；`appTaskCode`（`find_imports` 看得到函式裡的 import、跑完和出錯後全域都沒有多出名稱） |

- 最後一次執行（2026-11-24，第七次複查修完）：171 個測試檔（1 個跳過）、1,999 個測試通過、8 個跳過（整合測試沒有 `PYODIDE_DIR` 時跳過；有的時候 8 個全過）；型別檢查、建置、`git diff --check` 通過；改過的檔案都是 LF。
- **突變測試**：對新程式做了 22＋10 個突變（轉寫的判斷、去重、路徑檢查、重裁計數、匯出的連結與行號、格線、工具可用性、Python 的套件推斷、整理掃描頁的深色判斷與 NaN 處理、等待視窗的取消、轉寫結果的保留、圖片驗證、Python 的排隊兩種錯法、呼叫程式改回直接 import），全部抓到（第一輪有 2 個沒抓到，處理方式見文末 8）。
- **瀏覽器實測**（內建瀏覽器，開發版）：插入頁面圖、頁面上手寫（壓力用模擬的 pointer 事件）、擦掉、復原、存檔；頁面裁切；文字層退回＋原頁連結；閱讀模式點連結、Ctrl＋點打開檢視視窗；框選一塊；有來源的重裁恢復整頁；影片截圖插在影片下面；Python：pdfplumber 表格、整理掃描頁、`wb.image`。
- **改完排隊與呼叫程式後再測一次真的 Python**（開發版頁面裡直接用 `PythonEngine`）：`playground/attach-samples/sample.pdf` 第 1 頁讀到 1 個表格；同時送出一個只給 1 秒的 AI 執行，排在後面照常完成、變數還在；之後 AI 的全域只有 `wb` 和 AI 自己的變數。
- 這次複查改的介面（等待視窗、插入 PDF 的結果保留）用 jsdom 真的畫出元件測（`pdfUi.test.ts`），沒有在瀏覽器裡再點一次。
- **第一次複查修正的突變測試**：32 個突變（App 的 Python 閒置關掉、close、家教改回 AI 的 Python；HEIC 與讀來源的停止；插入、套用的鎖定檢查；截圖的位置三種錯法；記角度、帶角度、重新整理、拿原頁代替、角度範圍三處；擦掉的兩種取消、放回的順序、形狀預覽；PDF 打開的四個號碼檢查；清單不是陣列、存檔丟掉格式不對的；改圖說丟掉來源、範圍換算），全部抓到；Python 不理給的角度那一個用真的 Pyodide 測。
- **第一次複查修正的瀏覽器實測**（開發版頁面裡直接用 `PythonEngine`、`AppPython`）：AI 的 Python 先設好變數；App 的開起來後沙盒從 1 個變 2 個，`close()` 後回到 1 個；歪 3 度的假掃描頁估出 3 度，照 3 度再整理一次的圖一模一樣；之後 AI 的全域還是 `['wb', 'x_ai']`。啟動加兩次整理約 2 秒。WebAssembly 記憶體：剛啟動約 30 MB，載入 numpy、PIL、pdfplumber 約 62 MB，整理一頁 1414×2000 的掃描頁後約 300 MB（不會縮回去，關掉 Python 才釋放）。

### 沒有實測

- **AI 轉寫**：需要 AI 金鑰與使用者同意（開發時沒有按同意）；只有單元測試（模擬模型回覆）。
- **真的 iPhone HEIC 照片**：測試環境做不出 HEIC（pillow-heif 只有解碼器）。複查者在隔離的 WebView2 用 libheif 的公開樣本轉成功過（分開 Python 之前）。
- **真的觸控取消**：擦掉被取消、替 Fabric 收尾只在 jsdom 用合成事件測，沒有在觸控螢幕上試（第二次複查時複查者在 WebView2 用模擬事件重現過）。
- **桌面版（Tauri／WebView2）**：觸控筆的真實壓力、PDF 拖曳、匯出到資料夾。

### 怎麼跑

```
npx tsc --noEmit -p .
npx vitest run
npm run build
```

整合測試要 Pyodide 314.0.8 的檔案（`pyodide.mjs`、`pyodide.asm.mjs`、`pyodide.asm.wasm`、`python_stdlib.zip`、`pyodide-lock.json`，加上 numpy、pandas、matplotlib、pillow 及其相依套件的 wheel，從 `https://cdn.jsdelivr.net/pyodide/v314.0.8/full/` 下載）：

```
PYODIDE_DIR=<放這些檔案的資料夾> npx vitest run src/python/wb.integration.test.ts
```

## 整理這份文件時自己複查修正的（都有測試，拿掉修正時測試會失敗）

1. **`view_figure` 的 `grid` 沒有作用**：工具說明有 `grid` 參數，但 `runTool` 沒有套 `withGrid`（`view`、`view_video` 有）。原本的測試標題寫了 `view_figure` 卻只測 `view`。已修正並補測。
2. **等待視窗關掉之後，視窗還是跳出來**：HEIC 轉檔中、✂ 讀來源整張時關掉等待視窗，結果到了照樣開插入／裁切視窗。改成每次等待一個號碼（`waitRef`），關掉就換號，晚到的結果丟掉。
3. **很扁的 PDF 頁筆跡會錯位**：圖案視窗的畫布大小套用了 200 px 的下限，2000×150 的頁變成 2000×200，筆跡座標和頁面不一致。頁面模式改成照頁面大小（只限制上限 2000）。
4. **「已經做好的不會重做」不是真的**：插入 PDF 做完時 AI 剛好開始用白板，畫面說再按一次不會重做，其實整個重做（再花一次 AI 轉寫的費用）。改成留下結果，同樣的選擇再按直接放上白板，改了選擇才重做。
5. **Python 回傳的圖片沒有驗證**：`jpegOf` 直接把字串接成 data URL。改成只收純 base64 與合理的寬高（見「信任邊界」2）。
6. **App 的 Python 工作在 AI 的全域留下名稱**：原本的呼叫程式直接 `import pdfplumber`、`import wb_app`，AI 的變數裡多出這些名稱（文件原本寫「不動 AI 的變數」不準確）。改成包在用完就刪的函式裡。
7. **App 的工作和 AI 的執行沒有排隊**：兩個都直接送進沙盒，逾時的計時從送出就開始，排在後面的把等待時間也算進去；逾時會結束沙盒，連 AI 的變數一起清掉。改成在 `PythonEngine.run` 排隊。
8. 突變測試找到的：`safePdfPath` 少了 `documents/x.pdf/../../a.pdf` 的測試（已補）；`_otsu` 裡多餘的分支拿掉（`nan_to_num` 已經處理同一色的頁）。
9. SPEC 的一句不準確：原本寫「✂ 重新讀來源（…、原本的圖）」，實際只有 PDF 的頁和影片，已改正並寫明其他來源退回在現有的圖裡裁。

## 另一個 AI 的第一次複查修正（2026-11-24；都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **HEIC 原檔進了 AI 共用的 Python**：選檔後、確認插入前就送去轉檔；讀檔時關掉視窗，位元組照樣交給轉檔。另外（這次補查的）：AI 的程式改得到 `wb_app`，也能換掉 App 拿回來的結果；App 停止、逾時會結束整個 Python，AI 的變數一起清空 | App 自己開一個 Python（`AppPython`，閒置 2 分鐘關掉）；關掉等待視窗就停止轉檔，讀檔時關掉的不送去 |
| P2 | **影片截圖在 AI 鎖住白板時寫進去、落在錯的行**：按 📷 到視窗出現之間（讀畫面）送出訊息，AI 開始用白板；按「插入」時不檢查鎖定，位置用截圖時記下的 | 按「插入」時檢查鎖定（視窗留著）；照影片那一行現在的位置放（`insertBlockAfterVideo`） |
| P2 | **拉直後重裁範圍不一樣**：裁下的圖的範圍是相對於整理過的頁，重裁卻讀沒拉直的原頁 | `from.clean = { angle }`；重裁時用同一個角度再整理一次；不能時在現有的圖上裁 |
| P2 | **擦掉被觸控取消**：Fabric 不處理取消，擦掉的刪了卻沒記復原，按 ↶ 退到更早的一步 | `pointercancel`、`touchcancel` 時照原本的順序放回去（當成沒擦） |
| P3 | PDF 讀取中關掉視窗，讀完後選頁視窗又跳出 | 打開的號碼（`openSeq`）：關掉、重新打開都換號；號碼不對就不開視窗、關掉剛讀的 PDF（選頁、檢視、從電腦選的三條路） |
| P3 | 暫時讀不到裁切來源時，只改圖說也會丟掉 `from` | 在現有的圖上裁時 `from` 留著，範圍換算成相對於來源整張的（`nestedFrom`） |
| P3 | `documents/index.json` 是合法 JSON 但不是陣列：下次插入蓋掉 | 不是陣列就說「清單壞掉了」、不存；格式不對的那幾筆存檔時照原樣寫回去 |
| 補 | 拉形狀時被取消，預覽的框留在畫面上（這次修改之前就有） | 和擦掉一起處理：拿掉預覽 |
| 補 | 插入、裁切視窗的「套用」也沒有檢查鎖定 | 和截圖一起：「插入」「套用」都檢查 |

- 只用 App 的 Python 之後，共用時加的防護（呼叫程式包在函式裡、圖片驗證、排隊）都留著：成本很低，App 自己同時有兩件事時排隊仍然用得到。
- 記憶體量出來的結果（見「測試」的瀏覽器實測）反而支持分開：整理掃描頁會讓 Python 的記憶體漲到約 300 MB 而且不會縮回去，原本留在 AI 的 Python 裡直到對話關掉，現在閒置 2 分鐘就釋放。

## 另一個 AI 的第二次複查修正（2026-11-24；都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **關掉 App 的 Python 後，排著的工作還會重開沙盒**：`dispose` 只結束沙盒；準備中（讀套件）、排隊中的執行之後照樣跑，發現沒有沙盒就開一個新的 | `PythonEngine.close()`：準備中、排隊中的一起停止，之後不收、不開沙盒；App 的 Python 閒置、換對話時用它，AI 的 Python 換刷、關掉時也用它 |
| P2 | **插入、裁切寫到錯的位置**：只在按下按鈕時看鎖定，之後處理圖片的時候白板被鎖住照樣寫；裁切視窗開著時原圖上面多了字，「套用」照開視窗時的位置寫，蓋掉新加的字、原圖還在 | 寫進白板的那一刻再看一次鎖定；換掉原圖前照路徑重新找（`figureRange`），找不到就說明、不寫。AI 微調、重新標註共用同一段，一起修好；AI 微調做完時被鎖住，結果不留（使用者選的做法） |
| P3 | 觸控取消後，Fabric 一直沒把滑鼠的監聽加回來，下一次滑鼠點擊送不到畫布 | 取消時替 Fabric 收尾（`_onTouchEnd`、`_onMouseUp`），畫到一半的筆跡丟掉 |
| P3 | 聊天附件的 HEIC 轉檔沒有接上停止訊號 | `savePending` 收 `signal`；轉檔中按 ⏹ 就停、不顯示錯誤 |
| P3 | 按「✂ 框選一塊」後關掉視窗，頁面畫到一半失敗，跳出「畫不出來」 | 記下打開的號碼；畫完或失敗時號碼不一樣就不理 |
| P3 | 原本的影片刪掉時，截圖插進程式碼區塊裡同一支影片的範例，畫面上看不到 | 找影片那一行用 `scanBlocks`，跳過程式碼區塊 |

- **突變測試**：20 個突變（`close` 的三處、App 的 Python 和 AI 的 Python 改回 `dispose`；寫之前看鎖定、重新找原圖、插入處理完再看、說明的前綴兩處、AI 微調開始時看鎖定；找原圖、找影片不跳過程式碼區塊；替 Fabric 收尾、筆跡還算在畫；聊天的 HEIC 停止訊號四處；框選時關掉），全部抓到。第一次跑時「替 Fabric 收尾」沒抓到：前一筆觸控放開時 Fabric 排的「400 毫秒後加回滑鼠監聽」剛好蓋掉了問題，測試改成先等它做完，再跑就抓到了。
- **瀏覽器實測**（開發版頁面，真的 Python）：AI 的 Python 先設好變數；App 的 Python 送出兩筆（一筆準備中、一筆排隊）後馬上關掉：兩筆都「已停止」，4 秒後沙盒還是只有 AI 的那 1 個，之後再送直接「Python 已停止」，AI 的變數還在；AI 的 Python close 後沙盒變 0 個。
- 介面的部分（寫之前看鎖定、重新找原圖、AI 微調被鎖住、框選時關掉）用 jsdom 真的畫出元件與真的 `BoardController` 測，沒有在瀏覽器裡再點一次。
- 還沒處理、同一類的問題（這次修改之前就有，不在這次的範圍；`Whiteboard.tsx` 的 `put`）：白板其他區塊的編輯視窗（✎ 編輯圖、公式、表格、Mermaid、化學式、影片）存檔時用的是開視窗時記下的位置。✎ 編輯圖的「完成並存檔」有看鎖定，其他的存檔沒有看；視窗開著時 AI 用了白板、上面多了字的話，可能寫到錯的位置。

## 另一個 AI 的第三次複查修正（2026-11-24；複查者說兩項都低頻、可以先提交，都好修就一起修了；都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P3 | **擦到一半時有圖片載入，取消後復原、重做，放回去的筆跡又不見**：圖片放上畫布時記下的復原步驟裡，少了還沒確認的擦除（A 已經暫時拿掉） | 擦到一半時先不記（`deferred`）；放開時和擦掉的一起記成一步，被取消時把擦掉的放回去之後才記 |
| P3 | **同一張圖出現兩次時，裁切可能換錯行**：選第二處裁切，等的時候兩處前面都加了字，照「離原本位置最近」找到第一處 | 開視窗時記下那一行的位置（`trackPosition`），之後白板的每一次修改都照著移過去；寫回去時用含著它的那一行，那一行不見了又有好幾處就不猜 |

- **突變測試**：10 個突變（擦到一半照樣記、取消後沒補記、放開時沒補記；位置沒跟著移動、插在那個位置時留在前面、不看含著位置的那一行、好幾處時照樣猜、寫回去用舊的位置、套用時沒帶位置、開視窗時沒記位置），全部抓到。
- 只用 jsdom（真的 `FigureEditor`、真的 `BoardController`）測，沒有在瀏覽器裡再點一次。

## 另一個 AI 的第四次複查修正（2026-11-24；第三次的兩項修正都通過複查，另外重現了 2 個 P3，都修了；都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P3 | **刪掉原圖那一行後，「套用」改到下一行**：連續三行用同一張圖（甲、乙、丙），裁切乙時乙整行連換行被刪掉，記下的位置落到丙的開頭，丙被換成乙的裁切結果 | 位置照 `MapMode.TrackAfter` 移動：那一行的第一個字被刪掉或改寫就記成找不到。找不到時，開視窗時白板上只有這一處、現在也只剩一處才用它（剪下貼到別處），開視窗時就有好幾處一律不猜（使用者定案）。只有兩處、刪掉一處時也不會換到另一處 |
| P3 | **擦到一半變成兩指縮放，縮放時圖片載入，擦掉的沒有放回**：縮放時別的地方也放了東西時，只撤回手指新增、移動的，沒撤回手指擦掉的（第三次修正之前就有） | 手指擦掉的物件和原本的順序另外記下，撤回時照相反的順序放回去；已經在畫布上的不再放 |

- **突變測試**：9 個突變（刪掉時照樣移動、找不到時拿第一處、不看開視窗時有幾處、開視窗時一律當成好幾處、寫回去時不用記下的位置；手指擦掉的沒記、縮放結束時沒放回、已經放回的又放一次、放回時順序反了），全部抓到（順序反了那一個第一次沒抓到，補了一筆擦掉兩個的測試）。
- **瀏覽器實測**（內建瀏覽器，開發版，真的白板和圖案視窗）：白板上三行用同一張圖（甲、乙、丙），裁切乙、視窗開著時刪掉乙整行連換行、改圖說後按「套用」：白板不變，視窗顯示「這張圖已經不在白板上了」；對照：裁切丙、視窗開著時前面加一段字，套用後換的是丙、新加的字留著。圖案視窗用 Chromium 的 `TouchEvent`：第一根手指擦掉 A、第二根手指放上去縮放、縮放時插入一張真的 PNG、手指都放開：畫布是 A、B 和圖片；復原回到縮放之前，重做之後 A 還在。內建瀏覽器裡橡皮擦照像素找（`perPixelTargetFind`）找不到筆跡，實測時暫時關掉照外框找（和 jsdom 的測試一樣）；當時以為是面板沒顯示造成的，沒有再查，其實就是第五次複查找到的 P2。

## 另一個 AI 的第五次複查修正（2026-11-24；第四次的兩項修正都通過複查，另外重現了 1 個 P2、1 個 P3，都修了；都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **橡皮擦擦不掉預設粗細的筆跡**：直接設 `targetFindTolerance = 6`，Fabric 照像素找時用的小取樣畫布停在 1×1（高解析度時 2×2），只看得到點下去左上方 6 像素那一點；點在筆跡中段擦不掉，一般畫布、PDF 頁面都一樣。上一輪在瀏覽器實測時已經看到這個現象，誤以為是面板沒顯示造成的 | 改用 `setTargetFindTolerance`（照容差和高解析度的倍數調整小畫布）；縮放後高解析度的倍數會變（放得很大時不用高解析度），也重新調整 |
| P3 | **有縮排的圖被刪除後，裁切仍可能套用到下一張**：乙前面有兩格空白，開裁切後從「![乙]」刪到行尾的換行、留下空白，記下的位置在空白上，空白接上丙，丙被換成乙的裁切結果 | 記的是去掉前後空白的那一段（從「![」到「)」），開頭照 `TrackAfter`、結尾照 `TrackBefore` 移動，任何一端的字被刪掉或改寫就記成找不到；找的時候頭尾要在同一行 |

- **突變測試**：9 個突變（容差直接改屬性、倍數變了沒重新調整；開頭不去掉空白、結尾不去掉空白、結尾刪掉時照樣移動、開頭刪掉時照樣移動、只看開頭在不在那一行、結尾接上字時跟到後面、開視窗時只記開頭），全部抓到（開頭刪掉時照樣移動那一個第一次沒抓到，補了「前一行的開頭接上這一行的結尾」的測試）。
- **瀏覽器實測**（內建瀏覽器，開發版，照像素找沒有關掉）：用滑鼠畫一筆預設粗細（3）的水平線，切到橡皮擦點中段：擦掉了（取樣畫布 13×13）；離線 15 像素點：沒擦到。白板上甲、`  乙`（兩格縮排）、丙三行用同一張圖，裁切乙、從「![乙]」刪到行尾的換行、按「套用」：白板不變，視窗顯示「這張圖已經不在白板上了」；對照：裁切有縮排的丙、前面加一段字，套用後換的是丙。
- **實測時另外發現、使用者同意接著修**：Fabric 先看物件的外框、外框裡面才照像素看，所以容差只在外框裡面有用。水平、垂直的細線外框只有線那麼粗（預設粗細在 57% 時不到 2 個螢幕像素），點的時候差 2 像素就擦不到；用滑鼠拖過去時，只有剛好有一次移動事件落在線上才擦得到（實測每次移動 1、2、5 像素擦得到，3、8 像素擦不到）。
  - **修法**：碰到哪一個改成自己找（`eraserHit`）：外框加上容差先篩，再照像素看，從最上面找起；拖動時從上一個位置到這裡每隔 4 個螢幕像素看一次，每一點擦最上面碰到的一個。
  - **突變測試**：9 個突變（不沿路看、沒記上一個位置、間隔太大、外框不加容差、從最下面找起、不用自己找到的、沒找到時不用 Fabric 的、容差直接改屬性、外框篩選少了上下），8 個抓到；外框篩選少了上下那一個結果一樣（外框只是先篩掉離很遠的、省時間，碰到沒有由像素決定），不算漏測。
  - **瀏覽器實測**（照像素找沒有關掉，真的像素）：預設粗細的橫線，拖過時每次移動 1、2、3、5、8、20、40 像素都擦掉；直線每次移動 3、8、40 像素都擦掉；點在離線 3、5 像素擦掉，9、15 像素不擦；筆跡畫在圖片上，點筆跡只擦掉筆跡、圖片留著，再點圖片才擦掉圖片。

## 另一個 AI 的第六次複查修正（2026-11-24；第五次的修正和橡皮擦沿路看都通過複查，另外重現了 1 個低頻的 P3，複查者說可以先記成已知限制；修法小、只動橡皮擦，就修了；有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P3 | **按住橡皮擦時縮放，可能誤擦遠處的物件**：在空白處按住橡皮擦，Ctrl＋滾輪從 100% 放大到 200%，再移動 1 個螢幕像素，畫布另一處的矩形被擦掉。上一個位置記的是畫布元素上的座標，縮放、捲動後同一個座標對到圖上的另一個地方，接成的一段穿過畫布 | 上一個位置連同那時的畫面（Fabric 的轉換、捲動位置）一起記；畫面變了就從這一點重新看，不接成一段。已經擦掉的照樣算在這一筆，放開時一個復原步驟 |

- **突變測試**：4 個突變（畫面變了照樣接成一段、畫面只看縮放、畫面只看捲動、沒記上一個位置），全部抓到；上一輪橡皮擦沿路看的 7 個突變（程式改過的那一行換成新的）再跑一次，全部抓到。
- **瀏覽器實測**（真的像素、真的 Ctrl＋滾輪）：在 57% 時畫一筆直線，按住橡皮擦在空白處、Ctrl＋滾輪放大到 114%（畫面跟著捲動）、移動 1 個像素、放開：筆跡還在。用同一組位置算過，舊的做法接成的那一段會在 5 個取樣點碰到這筆。對照：按住橡皮擦、縮小回 57%、再拖過筆跡：擦掉了，按一次復原就回來。

## 另一個 AI 的第七次複查修正（2026-11-24；第六次的修正通過複查，另外重現了 1 個低頻、可以復原的 P3，複查者說可以先記下來再提交；修法小、只動橡皮擦，就修了；有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P3 | **按住橡皮擦時，視窗重新排版仍可能誤擦遠處物件**：在空白處按住橡皮擦，把視窗從 1350×950 縮到 920×600（縮放保持 100%），再移動 1 個像素，畫布另一處的矩形被擦掉；字體設成「大」時捲動圖案視窗外層也會。第六次的修正只看 Fabric 的轉換和畫布裡面的捲動，這兩種情況畫布移了位置，這兩個值卻沒變 | 改成看畫布元素在螢幕上的實際位置和大小（`getBoundingClientRect`，Fabric 把螢幕位置換成畫布座標時用的就是這個）加上 Fabric 的轉換；不再看捲動的值。畫布裡面捲動、外層捲動、視窗重新排版、縮放都會改變其中一項 |

- **突變測試**：6 個突變（畫面變了照樣接成一段、不看畫布位置、不看縮放、只看畫布大小、不看上下、不看左右），全部抓到。原本「按著的時候捲動」的測試只改了捲動的值（jsdom 沒有版面），改成直接指定畫布在螢幕上的位置：往上移 100（捲動）、往左移 100（視窗重新排版）。
- **瀏覽器實測**（真的版面）：圖案視窗縮放固定 100%，畫一筆直線；在旁邊 23 像素的空白處按住橡皮擦，把視窗縮到 920×600（畫布往左移 46 像素，縮放、畫布裡面的捲動都沒變），移動 1 個像素、放開：筆跡還在。用同一組位置算過，舊的做法接成的那一段會在 4 個取樣點碰到這筆。對照：同樣的大小下拖過筆跡，擦掉了，按一次復原就回來。視窗大小測完已經恢復。
