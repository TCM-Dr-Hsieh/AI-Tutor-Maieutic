# 微調插入的圖片：修改說明（給檢查者）

> 2026-11-23 整理。這份文件說明 `main` 上**還沒 commit** 的修改。規格以 `SPEC.md` §11.4 為準。

## 做了什麼

插入的圖片、講義的圖（上傳、貼上、拖曳的照片、截圖、課本圖）也可以請產圖模型微調；原本只有 AI 產的圖可以。

| 地方 | 原本 | 現在 |
|---|---|---|
| 白板的圖片按鈕（`src/components/ImageFlows.tsx` 的 `figureActionsFor`） | 🪄 AI 微調只給 AI 產圖 | AI 產圖、插入的圖片、講義的圖（有產圖模型時）；🏷 重新標註照舊只給帶標籤的 AI 產圖 |
| 圖案視窗（`src/figure/FigureEditor.tsx`） | 選到 AI 產的圖才有「🪄 微調這張圖」 | 選到任何一張圖片（插入的、AI 產的；公式、坐標軸、科學繪圖不算）都有 |
| 家教 AI 的 `edit_image`（`src/agent/tools.ts`） | 只能用在 AI 產圖 | 也能用在插入的圖片、講義的圖；工具說明寫明學生的圖只有學生要求才改 |

## 怎麼做

- **沒有原始 prompt**（`src/figure/refine.ts`）：
  - `refinePromptFromImage`：家教的模型看原圖、描述內容再加上要改的地方，寫成完整的英文產圖 prompt；回覆後面一定接上文字規則（模型漏寫時補上）。
  - `directEditPrompt`：家教的模型看不到圖時，直接把「要改的地方」連同原圖交給產圖模型。
  - `SessionView` 的 `refineFromImage`：`modelCapabilities` 說不收圖就用 `directEditPrompt`；看圖失敗（不是取消）也退回 `directEditPrompt`。
- **參考圖用看得到的範圍**：
  - 白板：把圖檔 SVG（含裁切的 viewBox）轉成 PNG（`svgToPngDataUrl(r.svg, 1)`）。
  - 圖案視窗：`visibleImagePng` 只畫 `cropX／cropY／width／height` 那一塊（裁切在圖案視窗裡是不破壞原圖的）。
  - `edit_image`：`host.svgToPng(stripFigureMeta(svg))`。
  - AI 產圖照舊用不含中文標籤的底圖。
- **圖上的文字**（`textRule`）：預設保留（Keep all existing text, labels and numbers exactly as they are…）；對話框勾「去掉圖上的文字」才照 AI 產圖的規則拿掉。完成後提醒檢查字有沒有被改錯。
- **結果的 metadata**（`src/figure/imageFigure.ts` 的 `refinedPhotoMeta`）：變成 `origin: "ai-image"`，記下這次的 prompt（之後再微調走 AI 產圖的路）、`parent`；拿掉原本的 `crop`、`source`；沒有標籤。圖案視窗裡換上的新圖 `wbData` 是 `{ kind: "ai", prompt }`。
- **作者**：和學生按 ✨ AI 產圖、🪄 AI 美化、🪄 AI 微調一樣，白板那一行照「圖案」記（算學生的），圖檔標成 AI 產圖。

## 值得特別檢查

1. 裁切過的插入圖片、講義的 SVG 圖（裁切只改 viewBox）：送出的參考圖是不是白板／圖案視窗上看得到的那一塊。
2. 圖案視窗：微調後的新圖位置、大小、圖層順序不變，其他畫的東西保留；↶ 可以拿回原圖；再選新圖時走 AI 產圖的微調（用這次的 prompt）。
3. 家教模型不收圖、看圖那一步失敗、使用者中途取消：前兩種退回直接交給產圖模型，取消時不送出產圖。
4. 免費模式（沒有產圖模型）：白板不顯示 🪄 AI 微調；圖案視窗的按鈕停用並說明原因。
5. 「去掉圖上的文字」只出現在插入的圖片（AI 產圖本來就沒有字）。

## 測試

- 新檔 `src/figure/refineInserted.test.ts`（10 個）：文字規則、看圖寫 prompt（模擬模型呼叫：圖跟著送出、回覆後面接上規則、沒回覆時退回）、直接交給產圖模型的寫法、哪些圖可以微調、微調後的 metadata；白板、圖案視窗、`SessionView` 的接法。
- `src/figure/images.test.ts`：圖片按鈕的規則更新（插入、講義的圖有 🪄 AI 微調；免費模式沒有；帶標籤的 AI 產圖照樣能重新標註）；`edit_image` 用在裁切過的講義圖：參考圖是看得到的範圍、結果是 AI 產圖、不留裁切與講義路徑、提醒檢查字。
- 154 個測試檔、1,635 個測試全過；型別檢查、建置、`git diff --check` 通過。
- 沒有用真的產圖模型實測（需要 API 金鑰）；請在桌面版用真的模型試：照片改背景、課本圖改顏色（保留文字）、勾「去掉圖上的文字」。

## 第 1 次複查的修正（P2×3、P3×2）

1. **[P2] 圖案視窗微調後圖片尺寸改變**（120 × 60 收到正方形結果變 120 × 120）
   - 原因：照原圖寬度算出一個倍率，寬高都用它。
   - `src/figure/imageFigure.ts` 新增 `coverFit`：長寬比不一樣時從中間裁成原本的比例（用圖片物件自己的 `cropX／cropY／width／height`，和圖案視窗的裁切同一種，之後還能調整），再縮放到原本的顯示寬高，不變形。
   - `src/figure/FigureEditor.tsx`：換圖時用它；位置、旋轉、圖層順序不變，換圖照舊算一個復原步驟。AI 產的圖微調也一起修好（同一段程式）。
   - 這裡沒有完全照檢查者的字面做：維持原本的寬高、又收到不同比例的結果，不是拉伸就是裁掉一部分；選了裁切，不變形，新圖整張還在，再裁切就能看到。
2. **[P2] 第二次微調要求移除原圖上的字**
   - 原因：第一次微調的結果存成 AI 產圖，第二次就走 AI 產圖的路：改寫 prompt 要求不要字，「去掉圖上的文字」的選項也不見；改寫模型回空白時，退回的 prompt 同時有保留和移除文字的指令。
   - 「圖檔由 AI 產生」和「微調時怎麼處理圖上的字」分開記：
     - 白板的圖檔 metadata 加 `refineAs: "photo"`（`src/figure/svgFile.ts`；`refinedPhotoMeta` 寫上）。
     - 圖案視窗的圖片加 `wbData.photo`。
     - `refinesAsPhoto`（`src/figure/imageFigure.ts`）：插入的、講義的圖，以及從它們微調來的版本。
   - 白板（`ImageFlows.tsx`）、圖案視窗（`refinesAsPhotoObject`）、家教 AI 的 `edit_image` 都照它決定：先看圖寫 prompt、預設保留圖上的字、可以選去掉。純 AI 產的圖照舊。
3. **[P2] 停用產圖後，白板仍會送出圖片**
   - 原因：圖片的按鈕是畫好預覽時排的（預覽只在內容改了才重畫），按下去、開始時都沒有再看。
   - 三層都補上：
     - `src/editor/livePreview.ts`：滑鼠指到圖上（`pointerenter`）時照當下的設定重排按鈕；只換按鈕，圖本身不重畫（動畫、影片的播放狀態留著）。
     - `ImageFlows.tsx`：按「🪄 AI 微調」時、按「開始微調」時再看 `canGenerate`；不能產圖就說明原因，不開對話框或不開始。
     - `src/app/figureAi.ts`（從 `SessionView` 搬出來的 `makeFigureAi`，內容沒有改）：改寫 prompt、看圖、產圖、AI 產圖送出前，照當下的設定再看一次有沒有產圖模型，沒有就丟出錯誤，一個請求都不送。重新標註不受影響，它用的是家教的模型。
4. **[P3] 沒有金鑰時，圖案視窗的「開始微調」沒反應**：`runRefine` 和 ✨ AI 產圖一樣提示先在「設定」輸入 API 金鑰；沒有產圖模型也說明原因。
5. **[P3] 內容審查摘要漏掉圖案視窗裡的 AI 圖片**
   - `src/figure/imageFigure.ts` 新增 `aiImagesInDrawing`：讀 `meta.fabric` 裡每一張圖片的 `wbData`，群組裡的也算。
   - `figureKind`、`describeFigure` 從 `SessionView` 搬到 `src/figure/figureSummary.ts`：寫出有幾張 AI 產的圖片、各自的產圖 prompt、哪幾張是插入的圖片經過 AI 微調。整張圖照舊是圖案視窗的圖，可以再編輯。白板上從插入的圖片微調來的，標成「AI 微調過的插入圖片」。
   - 學生自己按微調時，白板那一行照舊記為學生的。

### 修正的測試

新檔 `src/figure/refineInserted-review.test.ts`（19 個，jsdom），照檢查者的操作做：

- **不同長寬比**：
  - `coverFit` 的 120 × 60 收到 512 × 512，以及直的、橫的、一樣比例。
  - 套在真的 Fabric 圖片上，顯示的寬高、位置不變。
- **同一張圖連續微調**：真的畫出白板的 `ImageFlows`，有字的講義圖連續微調三次。
  - 第二次照樣看圖寫 prompt、選項還在、預設保留字，產圖 prompt 只有保留字的規則。
  - 第三次勾選去掉字，就照去掉處理。
  - 純 AI 產圖照舊。
- **白板開著時停用產圖**：
  - 對話框開著時拿掉產圖模型，按「開始微調」：看圖、產圖都沒送出，畫面說明原因。
  - 預覽畫好之後才停用，按 🪄 不開對話框。
  - `livePreview` 指到圖上時按鈕照當下的設定重排、圖本身不重畫。
  - `makeFigureAi` 建好之後拿掉產圖模型：微調、產圖、AI 產圖都在送出前擋下，模型呼叫都沒發生。
  - 看不到圖、看圖失敗、看圖回空白的退回。
- **內容審查**：真的 Fabric 圖片（含群組）存成 JSON，摘要寫出 2 張 AI 圖片、哪張是插入的圖片微調來的。
- **沒有金鑰**：圖案視窗要真的畫布，jsdom 沒有，所以用結構檢查。

`src/figure/refineInserted.test.ts` 的三個結構檢查跟著新寫法更新。結果：155 個測試檔、1,654 個測試全過；型別檢查、建置、`git diff --check` 通過。真實模型的出圖品質還沒測。

## 第 2 次複查的修正（P2×2）

1. **[P2] 家教等待回覆時停用產圖，仍會送圖並取代白板原圖**
   - 原因：家教這一輪開始時 `makeHost(conn.llm, conn.settings.imageModel)` 就記下產圖模型，`host.generateImage` 送圖時沒有再看設定。
   - `src/app/figureAi.ts` 新增 `agentImageGenerator(llm, currentImageModel)`：送圖之前照當下的設定讀產圖模型；已經停用就丟出錯誤，`executeTool` 把它變成工具失敗（`edit_image`、`generate_image` 都在改白板之前呼叫它，所以白板原圖不變）。換成別的產圖模型時用當下的那個。
   - `src/app/SessionView.tsx`：`makeHost(llm)` 不再收產圖模型，`generateImage: agentImageGenerator(llm, () => propsRef.current.ai.settings.imageModel)`（`propsRef` 跟著 App 的設定更新）。
   - 白板按鈕的相關情境（`refineFromImage`）：查模型能力要等網路，原本只在等之前看一次設定。現在等完再呼叫一次 `genConn` 才送看圖請求。
2. **[P2] 畫圖區微調途中刪除原圖，AI 回覆後仍會把圖加回來**
   - 原因：找不到原物件時 `indexOf` 是 -1，`Math.max(0, idx)` 把它當成 0，結果插到最底層。
   - 新檔 `src/figure/swapImage.ts`：
     - `stillOnCanvas`：原圖還在不在這張畫布上。
     - `swapInPlace`：原圖還在才換，圖層位置不變，換圖算一個復原步驟；不在就回傳 false，畫布不動。
   - `src/figure/FigureEditor.tsx`：
     - 寫完描述、送出產圖請求之前，先看原圖還在不在；不在就不送。
     - 結果回來、換上去之前也看（用 `swapInPlace`）；不在就說明「原本的圖在等 AI 的時候刪掉了，微調的結果沒有放上去」，不放。
     - 畫布換了（視窗關掉重開）也不放。

### 第 2 次修正的測試

`src/figure/refineInserted-review.test.ts`（26 個）新增 7 個：

- **家教等回覆時停用產圖**：照檢查者的例子做。用 `executeTool("edit_image")` 和真的 `agentImageGenerator`，這一輪開始時有產圖模型，送出前清空；結果工具回報失敗、沒有產圖請求、白板文字和圖檔都沒變。
- **等回覆時換成別的產圖模型**：用當下的那個。
- **SessionView 的接法**：結構檢查。
- **白板的 `refineFromImage`**：查模型能力的時候清空產圖模型，查完不送看圖請求。
- **刪圖後才收到回覆**：用真的 Fabric 物件做三種情況。
  - 刪掉原圖後回覆才來：結果不放、畫布不變、沒有多一個復原步驟。
  - 原圖還在：換在原本的圖層位置、算一個復原步驟。
  - `runRefine` 送出產圖前、換上去前都有檢查（結構檢查；圖案視窗要真的畫布，jsdom 沒有）。

`src/figure/refineInserted.test.ts` 的 `refineFromImage` 結構檢查跟著新寫法更新（查完模型能力再看一次設定）。結果：155 個測試檔、1,661 個測試全過；型別檢查、建置、`git diff --check` 通過。這兩項都是「等 AI 回覆時」的時序，只用測試重現；開發版瀏覽器有開發用金鑰，實際操作會送到 openrouter，所以沒有在瀏覽器實測。

## 第 3 次複查的修正（P2×1、P3×1）

1. **[P2] 產圖服務暫時失敗後，停用產圖仍會重送圖片**
   - 原因：
     - 只在進入產圖函式時檢查設定。
     - `openrouter.ts` 的 `postJson` 在 429、5xx 時自動重試，重送同一筆請求（舊的模型）。
     - 每一次送出前會呼叫 `cfg.guard`，但它只管同意、網址、金鑰，不管產圖模型。
   - `src/app/figureAi.ts` 新增 `whileImagesAllowed(llm, currentImageModel)`：
     - 包一層連線：`guard` 先做原本的檢查，再看當下的設定還有沒有產圖模型，停用了就丟出錯誤。
     - `postJson` 每一次送出（包括自動重試）都會呼叫 `guard`，所以重試前就被擋下。
     - 結果回來、要用之前的 `ensureActive` 也是同一個 `guard`。
   - 套用的地方：
     - `agentImageGenerator`：家教的 `generate_image`、`edit_image`。
     - `makeFigureAi` 的 `genConn`：白板、圖案視窗的改寫 prompt、看圖、產圖、AI 產圖。
     - `makeFigureAi` 多一個參數 `currentImageModel`，`SessionView` 給的是 `() => propsRef.current.ai.settings.imageModel`，跟著設定更新。
   - 看圖請求的重試被擋下時，`refineFromImage` 不再退回「直接交給產圖模型」，就停在這裡回報原因（原本也不會送出產圖，下一步同樣會被擋）。
   - 停用後要重試的情況，工具回報失敗，白板保留原圖。
2. **[P3] 畫圖區按取消後，載入較晚的結果仍會換掉原圖**
   - 原因：只在載入結果圖之前看取消，`FabricImage.fromURL` 等完沒有再看。
   - `src/figure/swapImage.ts` 新增 `placeRefinedImage`：載入結果圖之後，先看 `stillValid()`（沒按取消、畫布還是原本那張）；還算數才套上位置大小（`prepare`），原圖也還在才換（`swapInPlace`）。
   - `src/figure/FigureEditor.tsx` 的 `runRefine` 改用它：按了取消（面板已經關了）就什麼都不做；原圖刪掉了就說明原因。
   - 同一個問題也在 ✨ AI 產圖、🪄 AI 美化（`runAi` 的 `addImageUrl`）：`addImageUrl` 多一個 `signal`，載入完再看取消、畫布，回傳有沒有放上去；沒放上去，美化就不做「移到最底層」。檢查者沒有回報這一條，同一個檔案、同一種問題，一起修。

### 第 3 次修正的測試

- 新檔 `src/figure/refineInserted-retry.test.ts`（6 個）：
  - 用真的 `postJson`（含自動重試），只把 `fetch` 換成替身，重試前的等待用假的計時器。
  - 照檢查者的例子做：家教微調講義圖，第一筆送出後停用、服務回 503；結果只送了一筆、工具回報失敗、白板文字和圖檔都沒變。
  - 對照組：沒有停用時，503 之後真的會重試並取代白板的圖（證明測試抓得到原本的問題）。
  - 其他情況：結果回來後才停用，就不用這個結果；白板、圖案視窗的產圖，以及看圖請求的重試，都會被擋下。
  - 結構檢查：`SessionView` 的接法。
- `src/figure/refineInserted-review.test.ts`（30 個）：
  - 「按取消之後才載入完」照檢查者的例子做：暫停載入、按取消、放行，結果原圖還在、結果沒放、沒有多一個復原步驟。
  - 畫布換了一樣不放；沒有取消則照常換上去。
  - 圖案視窗、`addImageUrl` 的接法。
  - 前面三個結構檢查跟著新寫法更新。
- `src/figure/refineInserted.test.ts`：`SessionView` 的 `makeFigureAi` 呼叫、`refineFromImage` 的 catch 跟著更新。
- 結果：156 個測試檔、1,671 個測試全過；型別檢查、建置、`git diff --check` 通過。這兩項都是等待中的時序，只用測試重現，沒有在瀏覽器實測（開發版瀏覽器的金鑰會真的送到 openrouter）。

## 第 4 次複查的修正（P2×1、P3×1）

1. **[P2] 微調完成時，會丟掉後來輸入的公式草稿**
   - 原因：微調（和 ✨ AI 產圖、🪄 AI 美化）做完時呼叫 `closePanel()`。它不管目前開的是哪個面板都關掉，連 `editingRef`（公式、坐標軸面板正在改的物件）也清掉。等的時候開了 ∑ 公式，面板和草稿就一起不見。
   - `src/figure/FigureEditor.tsx` 新增 `closeAiPanel(kind)`：`setPanel((p) => (p === kind ? null : p))`，只關它自己的面板，不動 `editingRef`。
   - `runRefine`（做完、原圖刪掉了兩處）和 `runAi`（做完）都改用它；使用者自己按取消、其他面板照舊用 `closePanel`。
2. **[P3] 更換產圖模型後，自動重試仍用舊模型**
   - 原因：`whileImagesAllowed` 只看設定裡有沒有產圖模型。重試重送的是同一筆請求，用的還是原本的模型。
   - `src/app/figureAi.ts`：`whileImagesAllowed` 多一個 `requestModel`。產圖請求（`agentImageGenerator`、`makeFigureAi.generate`）帶上這次用的模型；每一次送出（含重試）前、結果要用之前，當下的產圖模型不是它，就丟出 `IMAGE_MODEL_CHANGED_MESSAGE`（「產圖模型在設定裡換了，這次沒有產圖（原本的圖不變），請再試一次。」）。工具回報失敗、白板保留原圖；下一次照當下的模型送。
   - 看圖、改寫描述的請求不帶 `requestModel`，只看產圖模型還在不在。這兩種請求跟用哪個產圖模型無關，下一步產圖會用當下的模型。

### 第 4 次修正的測試

- 新檔 `src/figure/figureEditorPanels.test.ts`（3 個）：真的畫出圖案視窗操作。
  - 測試環境的替身：
    - jsdom 沒有畫布，2D context 用不做事的替身。
    - 圖片載入用記憶體裡的畫布（jsdom 不載入圖片）。
    - `ResizeObserver` 也用替身。
  - 照檢查者的例子做：插入照片、開始微調、等的時候點「∑ 公式」打 `E = mc^2`、放行 AI；結果公式面板還開著、欄位還是 `E = mc^2`。
  - ✨ AI 產圖一樣。
  - 對照組：沒有開別的面板時，微調做完照常關掉微調面板。
  - 突變測試（先備份、跑完還原、比對一致）：把 `closeAiPanel` 改回「不管開的是哪個都關」，兩個情境測試都失敗，對照組通過。
- `src/figure/refineInserted-retry.test.ts`（11 個）新增 5 個，用真的 `postJson`（含自動重試）、`fetch` 替身：
  - 照檢查者的例子做：家教用模型 A 送出第一筆後改成 B、第一筆回 503；結果只送了一筆給 A、工具回報換了模型、白板不變。
  - 換好之後才開始的下一次，送給 B。
  - 結果回來之後、用之前換了模型，就不用這個結果。
  - `makeFigureAi.generate` 一樣。
  - 看圖請求換了模型照常重試，只看產圖模型還在不在。
- `src/figure/refineInserted-review.test.ts`：「原圖刪掉了」的結構檢查跟著改成 `closeAiPanel("refine")`。
- 結果：157 個測試檔、1,679 個測試全過；型別檢查、建置、`git diff --check` 通過。

## 第 5 次複查的修正（P2×2、P3×1）

1. **[P2] 等待微調時全選物件，結果會跑到畫布外**
   - 原因：全選時原圖在 `ActiveSelection` 裡，`left／top` 是相對於整組選取範圍的中心；換圖時直接當成畫布座標，結果從 (430, 280) 跑到 (-110.25, -50.25)。
   - `src/figure/swapImage.ts` 的 `placeRefinedImage`：
     - 先看原圖還在不在畫布上，不在就是 `gone`，不再先套位置。
     - 新增 `release()`，在套位置之前呼叫。
   - `src/figure/FigureEditor.tsx` 的 `release`：原圖在多選裡（`target.group instanceof ActiveSelection`）就 `canvas.discardActiveObject()`。Fabric 放開選取時把原圖的位置、大小、角度換回畫布座標，接著照它放結果。換好之後選取新圖。
2. **[P2] 重開同一種微調面板，舊結果仍會清掉新草稿**
   - 原因：第 4 次的 `closeAiPanel(kind)` 只比對面板種類。
   - `src/figure/FigureEditor.tsx`：`panelOpening`（ref）在面板每換一次（開、關、換成別的）時加一，放在 `useLayoutEffect`，和畫面更新同一步，之後回來的 AI 不會看到舊的號碼。
   - `runRefine`、`runAi` 開始時記下 `myPanel = panelOpening.current`；做完時 `closeAiPanel(myPanel)`，號碼還一樣（同一次開啟）才關。
3. **[P3] 產圖模型改回原值後，舊請求又會重試**
   - 原因：`whileImagesAllowed` 只比對當下的值；A → B → A、停用再開回 A，回到原值就看不出來。
   - `src/app/figureAi.ts`：
     - 新增 `ImageSetting { model, rev }`，產圖模型的設定和它改過幾次。
     - `agentImageGenerator`、`makeFigureAi` 改收 `() => ImageSetting`。
     - 產圖請求記下開始時的 `{ model, rev }`；每一次送出（含重試）前、結果要用之前，`rev` 不同或值不同都丟出 `IMAGE_MODEL_CHANGED_MESSAGE`（改成「產圖模型的設定在等待時改過了，這次沒有產圖（原本的圖不變），請再試一次。」）。
   - `src/app/SessionView.tsx`：`imageSetting`（ref）在 `useLayoutEffect` 裡，`imageModel` 每變一次 `rev` 就加一（換成別的、停用、改回原本的都算）；`currentImage` 交給 `makeFigureAi` 和家教的 host。

### 第 5 次修正的測試

- `src/figure/figureEditorPanels.test.ts`（5 個）：真的畫出圖案視窗操作。
  - 全選：畫布上兩張圖、開始微調、按「☐ 全選」、放行 AI；「完成並存檔」存下來的 AI 圖在 (430, 280)、origin center，也就是原圖的位置。
  - 重開同一種面板：開始微調 → 開 ∑ 公式再取消 → 重開「微調這張圖」寫「下一次：細胞核畫大一點」→ 放行舊的 AI；新面板還開著、草稿還在。
  - 突變測試（先備份、跑完還原、比對一致）：
    - 拿掉放開選取，全選的測試失敗。
    - `closeAiPanel` 改回只比種類，重開面板的測試失敗。
    - 其他測試都照樣通過。
- `src/figure/refineInserted-retry.test.ts`（15 個）新增 4 個，用真的 `postJson`（含重試）和 `fetch` 替身：
  - 照檢查者的例子做：A 送出後改成 B 再改回 A、503；結果只送一筆、工具回報設定改過、白板不變。
  - 停用再開回 A 一樣。
  - 對照組：等待時沒改產圖模型就照常重試。
  - `makeFigureAi.generate` 一樣。
  - 測試用的設定（`tracked`）和 SessionView 一樣記下改了幾次。
- 前幾輪的結構檢查跟著新寫法更新（`currentImage`、`closeAiPanel(myPanel)`、`refineFromImage` 的 catch）。
- 結果：157 個測試檔、1,685 個測試全過；型別檢查、建置、`git diff --check` 通過。

## 第 6 次複查的修正（P2×1）

1. **[P2] 第一張圖微調完成後，第二次微調會送錯圖片**
   - 原因：`runRefine` 開始時讀的是當下的 `selectedImage`。A 做完時把結果選起來，替 B 開好、寫好需求的面板按下開始，改的卻是 A 的結果；B 原封不動。舊工作做完時也一律選取結果，把使用者後來選的 B 搶走。
   - `src/figure/FigureEditor.tsx`：
     - 新增 `refineTarget`（state）：按「🪄 微調這張圖」時記下那張圖；`runRefine` 改用它。
     - 新增 `refineOpening`：每按一次加一，當 `AiPanel` 的 `key`（`refine-<n>`），也算進 `panelOpening`，所以替另一張圖重開時是新的面板、新的草稿。
     - 開始前看那張圖還在不在畫布上：不在就說明「要微調的那張圖已經不在畫布上了，請重新選一張圖再微調。」並關掉面板，不送任何請求。
     - 換好之後照 `selectionAfterSwap` 決定選取；開著的面板是替原圖開的，`refineTarget` 跟著換成新圖。
   - `src/figure/swapImage.ts`：新增 `selectionAfterSwap(selected, target, next)`。
     - 什麼都沒選、只選了原圖 → 選新圖。
     - 多選裡有原圖 → 照樣多選，原圖換成新圖。
     - 選的是別的 → 不動。
     - `release()` 先記下放開之前選了什麼，再放開多選。

### 第 6 次修正的測試

- `src/figure/figureEditorPanels.test.ts`（11 個，新增 6 個），真的畫出圖案視窗操作：
  - 檢查者的例子：微調 A，等的時候開關 ∑ 公式、插入 B、替 B 開面板寫需求；A 做完才按開始。產圖送了 2 次，存檔是 2 張 AI 圖、0 張沒動過的插入圖片（B 改到了，A 沒有被換兩次）。
  - A 做完時 B 還選著；之後從工具列再開「微調這張圖」，改的是 B。
  - 替 B 開面板之後按「☐ 全選」再開始：改的還是 B（1 張 AI 圖、1 張沒動過的）。
  - 開面板之後按 Delete 刪掉那張圖再按開始：不送請求，說明原因。
  - 等 A 的時候又替 A 開一次面板：A 換成結果之後面板跟著換，再按開始改的是結果，不會說圖不在了；存檔 1 張 AI 圖。
  - `selectionAfterSwap` 的四種情況。
- 突變測試（先備份、前景跑、跑完還原、比對一致）：
  - `runRefine` 改回讀 `selectedImage`：「全選後開始」「刪掉後開始」兩個測試失敗。
  - 拿掉開始前的檢查：「刪掉後開始」失敗。
  - 做完一律選取結果：「A 做完時 B 還選著」失敗。
  - 拿掉 `refineTarget` 跟著換：「又替 A 開一次面板」失敗。
- 前幾輪的結構檢查跟著新寫法更新：「去掉圖上的文字」看的是 `refineTarget`；`closePanel()` 只能出現在開始前（還沒等任何東西、開著的就是這個面板），等過 AI 之後只關自己那一次。

## 第 7 次複查的修正（P3×1）

1. **[P3] 微調先完成時，已開啟的裁切視窗會無聲丟掉調整**
   - 原因：裁切視窗開啟時記下那張圖片物件（`cropping.img`）。微調先完成時，那張圖被換下畫布，`applyCrop` 卻照樣改它：視窗關掉、沒有提示；還把已經不在畫布上的舊圖設成選取，多記一個沒作用的復原步驟。
   - `src/figure/FigureEditor.tsx` 的 `applyCrop`：套用前用 `stillOnCanvas` 看那張圖還在不在畫布上；不在就不套用，提示 `CROP_TARGET_GONE`（「這次的裁切沒有套用：要裁切的那張圖在裁切的時候已經換成 AI 微調的結果（或不在畫布上了）。請選新的圖，再按一次「⬚ 裁切」。」）。
   - 不把舊的裁切範圍套到新圖：範圍是照舊圖的原始尺寸算的，新圖的尺寸不一樣。

### 第 7 次修正的測試

- `src/figure/figureEditorPanels.test.ts`（14 個，新增 3 個），真的畫出圖案視窗操作：
  - 檢查者的例子：開始微調，等的時候開關 ∑ 公式、對同一張圖開「⬚ 裁切」；微調先完成再按「套用」。出現提示、裁切視窗關閉；存檔的 AI 圖維持換圖時的裁切（512 × 512 從中間裁成 512 × 256）。
  - 同樣的步驟，套用之後按 Delete：刪掉的是畫布上的新圖（存檔時提示畫布是空的），代表選取沒有變成換下來的舊圖。
  - 對照組：沒有微調時照常裁切，不出現提示。
  - jsdom 不能載入圖片，「↶ 復原」要重新載入畫布，沒辦法在這裡測；改用上面的 Delete 確認選取。
- 突變測試（先備份、前景跑、跑完還原、比對一致）：拿掉套用前的檢查，前兩個測試失敗，對照組照樣通過。

### 第 7 次修正的複查

- 2026-11-23 在隔離的 Windows WebView2 重跑原步驟通過：微調先完成後按「套用」會提示重新裁切，AI 結果保留原本的裁切範圍；按一次「↶ 復原」就回到微調前的原圖和裁切範圍（沒有多記一步）。Delete 刪的是畫布上的新圖；對新圖重新裁切、一般裁切都正常。第 6 次的回歸案例（A 先完成，B 面板仍送出 B 的圖）也通過。
