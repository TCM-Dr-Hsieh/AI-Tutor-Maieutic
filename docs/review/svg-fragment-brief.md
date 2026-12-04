# SVG 片段，以及白板播放器的安全過濾（給審查的 AI）

這份給另一個 AI 審查用。所有改動都還沒提交，最後一個提交是 `b130141`（v1.0.3 已發布，標籤 `v1.0.3` → `211dd6e`）。

- **看改動**：`git diff`（16 個檔案），加上三個新檔：
  - `src/figure/svgFragment.ts`
  - `src/figure/svgFragment.test.ts`
  - `docs/review/svg-fragment.md`
- **正式規格**：`SPEC.md`
  - §11.7 第 1730 行起：SVG 片段的全部規則（寫法、動畫、檢查、id 前綴、看不看得到、四格取樣的 `<animateTransform>`、白板上播放）；
  - §11.3 第 1567 行：白板內嵌播放的清理（加了一句指到 §11.7）；
  - §12.10 第 2332 行：「進階繪圖指引」的用途多了 SVG 片段。
- **過程紀錄**：`docs/review/svg-fragment.md`。內容有：
  - 使用者的決定、做法、檢查；
  - 子 agent 七輪複查的每一個問題與處理；
  - 已知限制。

**請唯讀**：

- 不要改檔、不要 commit。
- 不要執行 Prettier（repo 沒有 Prettier 設定，會改寫整個檔案）。
- 不要啟動 App。
- 可以在系統暫存資料夾寫小測試驗證，或用 `npx vitest run <檔案>` 跑測試；做完刪掉，repo 不要留下東西。

回報請寫：

- 嚴重度（P1～P3）
- 檔案與行號
- 怎麼重現（具體的輸入、看到的結果、應該的結果）
- 建議的改法

最後寫「同意」或「不同意」可以提交。

**不用回報**：

- 使用者已定案的（第 3 節）。
- 第 7 節「已知限制」裡的項目。如果你認為比文件寫的更嚴重，請寫出重現方式。
- 只在 16k／32k 的小模型才會發生的問題；128k 模型配上極端內容（例如 5 萬字的白板）；免費模型每分鐘 20 次的上限（429）。使用者的模型大多是 256k。

---

## 1. 背景

App 是 AI 家教（Tauri 2 桌面版、Windows、WebView2，介面繁體中文）。家教 AI 用 `draw_figure` 畫圖：AI 寫 JSON 的繪圖 spec（DSL），App 畫成 SVG。spec 加上 `animation` 時，App 把每一格算出來，合併成 SMIL 動畫（`src/figure/animate.ts`）。白板上的動畫圖會內嵌進頁面播放（`src/figure/animPlayer.ts`，才能暫停、重播）。AI 和 PDF 匯出看的是四個時間點並排的靜態圖，照檔案裡的 SMIL 取樣（`src/figure/svgAt.ts`、`src/figure/smil.ts`）。

原本 AI 只能用 DSL 內建的元素畫圖，沒辦法直接寫 SVG 原始碼。

## 2. 這次做了什麼

1. **SVG 片段（新功能）**：DSL 多一種元素 `{type: "svg", content, at?, rotate?, scale?, opacity?}`。
   - 精準的部分照舊用 DSL（座標、函數圖、會動的點）；DSL 畫不出來的效果（發光、陰影、花紋、遮罩、圖示）用一段 SVG 原始碼補上，疊在同一張圖裡。
   - `at`、`rotate`、`scale`、`opacity` 可以寫成 t 的式子，片段跟著動畫移動、旋轉、縮放、淡入淡出。
2. **四格取樣支援 `<animateTransform>`**：旋轉、縮放一定要用 `<animateTransform>`（`<animate>` 改不了 `transform`），四格取樣原本只算 `<animate>`、`<set>`。
3. **白板播放器的安全過濾（使用者決定一起修）**：子 agent 複查時發現的同類問題。其中幾個在這次改動之前就有：
   - 指到這張圖以外的 id 的引用（`feImage`、`textPath`、`url(#…)`、動畫的目標與 `begin`），內嵌在頁面裡時會照 App 頁面找；
   - `image-set('網址' 1x)` 這類寫法不經過 `url()`，會向外連網。

## 3. 使用者的決定（兩輪，都照建議）

第一輪：

1. 做在這個 App（不是使用者另外在做的通用版）。
2. 片段本身是靜態的；動畫靠 DSL 的式子。片段裡的 SMIL 之後真的需要再開放。
3. 定位：錨點＋片段自己的像素座標；沒有 `at` 時用整張畫布的像素座標。
4. 一個片段最多 50 KB（50,000 字），一張圖最多 10 個；整張 2.5 MB 的上限照舊。
5. 靜態圖、動畫都可以用。

第二輪（細部）：

1. 整段包著 `<svg>` 時回錯誤，不猜 viewBox。
2. 元素用白名單；違反時回錯誤、寫明哪裡不行，不偷偷刪掉。
3. id 自動加 `svg<序號>_`，引用跟著改；不能引用片段外的 id。
4. `rotate` 度、逆時針（和 `ellipse`、`regular` 一樣）；`scale` 一個數字；都以錨點為中心。
5. 沒有 `at` 時不能用 `rotate`、`scale`；`opacity` 可以。
6. 和其他圖形同一層，照 elements 的順序；標籤照舊在最上面。
7. 判斷看不看得到的程式不認得的寫法，當作看得到。
8. 四格取樣補上 `<animateTransform>` 的常見寫法；其他照舊停在原本的樣子。
9. 算進階功能，要先讀「進階繪圖指引」。
10. 50 KB 照字元數；`view_figure` 照舊回傳完整的 spec；片段裡的 `$…$` 不轉成公式。

之後：子 agent 第四輪提到 `<feImage>`、`<textPath>` 指到圖外 id 的舊問題，使用者決定「一起修」。

## 4. 改了什麼

### A. 片段的檢查（新檔 `src/figure/svgFragment.ts`）

| 位置 | 內容 |
|---|---|
| 第 14 行 `FRAGMENT_LIMITS` | 50,000 字、10 個 |
| 第 22 行 `ALLOWED` | 元素白名單：形狀、文字（含 `tspan`、`textPath`）、`g`、`defs`、漸層、`pattern`、`mask`、`clipPath`、`marker`、`filter` 與 `fe…`（不含 `feImage`）、`use`、`title`、`desc` |
| 第 78 行 `OPAQUE_TAGS`，與 `OPAQUE_ATTRS` | 判斷看不看得到的程式（`visible.ts`）不認得的寫法：`use`、`textPath`、`pattern`、`tspan` 元素，`filter`、`mask`、`clip-path`、`marker-*` 屬性，任何 `style` 屬性 |
| 第 94 行 `checkRefs` | 文字與屬性值裡的 `&`：只能是 XML 的五個實體或合法的數字字元參照 |
| 第 112 行 `parse` | 照 XML 的規則嚴格拆開：標籤成對、名稱合法、屬性不重複、值有引號、不能有 `<`；不能有 `<!DOCTYPE>`、`<?…?>`、CDATA、`]]>`；註解拿掉（不合法的註解回錯誤） |
| 第 171 行 `checkFragment` | 元素與屬性的規則：不能有 `on…`、`xmlns`、有前綴的屬性（只有 `xlink:href`、`xml:space`、`xml:lang`）；`href` 只能是 `#id`；`url()` 只能是 `url(#id)`；不能有反斜線；不能有 `imageFunction` 認得的函式；id 的寫法、不能重複；引用的 id 要在片段裡 |
| 第 223 行 | id 加前綴，`href`、`url(#…)`（含 `style` 裡的）跟著改：先解開字元參照再改，寫回時再跳脫；`url()` 一律寫成沒有引號的 `url(#id)` |
| 第 247 行 `fragmentRuleErrors` | `at`、`rotate`、`scale`、`opacity`、`style` 的規則。`mode: "spec"`（畫之前；動畫時可以是式子，寫成數字的 `scale` 要大於 0）與 `mode: "frame"`（畫每一格；負的 `scale` 當成 0） |
| 第 265 行 `fragmentSpecErrors` | 畫之前檢查整份 spec（含最多 10 個）；判斷是不是動畫和 `isAnimatedSpec` 一樣（陣列不算） |

### B. 畫出來（`src/figure/dsl.ts`）

| 位置 | 內容 |
|---|---|
| 第 110 行 | 型別 `{type: "svg", …}` |
| 第 375 行、第 688 行起 `case "svg"` | 第 11 個以後不畫。和畫之前同一套檢查，不合格的不畫、記警告。有 `at` 時輸出 `<g transform="translate(x y)">`，有寫才各多包一層 `rotate(-角度)`、`scale(倍數)`（4 位小數，負的當成 0）；沒有 `at` 時包一層 `<g>` |
| 第 754 行 `bodyShows` | 片段用到「不認得的寫法」、整個元素透明度不是 0、`scale` 不是 0 時算看得到；其他照 `svgPaints` |
| 第 1133 行 `elementOpacity` | 片段的透明度是最上層的 `opacity`（其他元素是 `style.opacity`） |
| 第 847 行 `autoView` | 沒給 view 時，自動範圍包含片段的錨點 |
| `FIGURE_DSL_GUIDE` | 工具說明的進階功能多了 SVG 片段 |

### C. 動畫合併（`src/figure/animate.ts`）

| 位置 | 內容 |
|---|---|
| 第 214 行 `NUMBER_KEYS` | 多了 `scale`（可以寫成 t 的式子）；`usesTime` 跳過 `content` |
| 第 459 行 | 會變的屬性是 `transform` 時改用 `transformAnimation`；回傳 null 時這個元素改成逐格播放 |
| 第 496 行 `transformAnimation` | 每一格都是同一種、只有一個變換時，輸出 `<animateTransform type="…">`（數字個數一樣時線性補間，否則逐格切換）。原本會輸出 `<animate attributeName="transform">`，瀏覽器不播；DSL 原本輸出的 transform 不會隨時間變，所以沒出過問題 |
| 第 525 行 `flipbook` | 逐格播放保留下來的每一段用 `suffixIds` 加上這一段的序號（第一次外審 P3：片段的 id 原本每一段都一樣） |
| `renderFrames`、`seenAt`、`frameSeen` | 收集 `renderFigure` 回傳的 `opaqueBodies` 與 `fragmentState`；判斷整輪看不看得到時，透明度比 1 低也照「當作看得到」的規則；兩格之間照兩端的透明度與縮放判斷（第一、二次外審、第八輪複查） |
| `suffixIds` | 用 `tokenize` 逐個標籤改，只改屬性（第二次外審 P2） |

### D. 四格取樣（`src/figure/smil.ts`、`src/figure/svgAt.ts`）

| 位置 | 內容 |
|---|---|
| smil.ts 第 164 行 `TRANSFORM_TYPES` | 每種型別的數字個數，補成完整的數字（translate 的 ty 是 0、scale 的 sy 等於 sx、rotate 的中心是 0 0） |
| smil.ts 第 192 行 `readNumbers` | 照 SVG 的文法讀數字：數字之間可以沒有空白（`10-5`、`1.5.5`）；`5.`、`1e` 不行；逗號後面一定要接數字；空白只認 XML 的 |
| smil.ts 第 212 行 `transformArgs` | `<animateTransform>` 的一個值 |
| smil.ts 第 223 行 `transformListValid` | `transform` 屬性的文法（變換之間沒有分隔，或空白與最多一個逗號；開頭、結尾不能有逗號；`matrix` 要 6 個數字） |
| smil.ts 第 245 行 `transformAt`、第 254 行 `valueAt` | `<animateTransform>` 在時間 t 的值；時間、keyTimes、補間和 `<animate>` 共用 `valueAt`。支援 `values` 或 `from`＋`to`、`linear`、`discrete`、`additive` 的 `replace` 與 `sum` |
| svgAt.ts 第 141 行起 | 收集 `attributeName="transform"`、`attributeType` 不是 `"CSS"`（照原樣比，不 trim）的 `<animateTransform>` |
| svgAt.ts 第 177 行起 | 照開始時間排優先（一樣時文件裡後面的優先）；`replace` 取代，`sum` 接在後面；原本的 `transform` 寫錯時當成沒有 |

### E. 白板播放器（`src/figure/animPlayer.ts`、`src/figure/svgTokens.ts`）

| 位置 | 內容 |
|---|---|
| animPlayer.ts 第 16 行 `DROP` | 不再整個拿掉 `<use>` |
| animPlayer.ts 第 84 行 | 拿掉屬性的條件多了：`hasLooseUrl`（拿掉完整的 `url(#id)` 之後還有 `url(`）、`imageFunction`、任何反斜線（原本只擋「反斜線後面還有 `(`」） |
| animPlayer.ts 第 91 行起 | 拿掉不能內嵌的元素之後，重複過濾 `<use>`：連結要指到這張圖裡還在的 id，否則拿掉，直到沒有再拿掉為止 |
| animPlayer.ts 第 121 行起 `prefixIds` | 指到這張圖以外的 id 的 `href`、`url(#…)`、動畫 `begin`／`end` 裡的 id，改成一定不存在的 id `wbanim<序號>_missing`（和改名後的 id 撞到時加 `_`）；圖裡沒有 id 時也照做（原本直接結束） |
| svgTokens.ts 第 212 行 `hasLooseUrl`、第 222 行 `imageFunction` | `imageFunction` 認得 `image-set(`、`image(`、`cross-fade(`、`element(`、`src(`（不看前面的字，所以 `-webkit-` 這類前綴也算）。片段的檢查和白板播放器共用 |

### F. 接上 AI

- `src/agent/tools.ts` 第 997 行：`draw_figure` 畫之前檢查片段，寫錯時回錯誤、這次不畫、不算次數（和旁白格式錯一樣）。
- `src/figure/advanced.ts` 第 27 行：用到片段算進階功能，要先讀「進階繪圖指引」。
- `src/agent/guides/figure.md` 第 21 行：新的 §4 SVG 片段（寫法、能用與不能用的、兩個範例）；原本的 §4、§5 改成 §5、§6。
- `src/agent/guides.ts`、`src/agent/sessionPrompt.ts`、`src/mentor/prompt.ts`：「用到 3D、混合曲線、漸層、SVG 片段前先讀」。

### G. 文件

- `docs/user-guide.md`：動畫那一段多一句。
- `docs/manual-test-checklist.md`：14.6（發光的球、沿著曲線走）、14.7（有陰影的卡片），「這一版要先測的」多一行。
- `docs/architecture.md`：3.5 圖與動畫。

## 5. 測試與驗證

**新的 `src/figure/svgFragment.test.ts`（59 個）**：

- **片段的檢查**：每一條規則（白名單、事件、`xmlns`、前綴、連結、`url()`、反斜線、image 函式、id、XML 的寫法、長度、個數、`at`／`rotate`／`scale`／`style`）；id 前綴與引用改名。
- **畫出來**：錨點與像素座標、旋轉方向、縮放、透明度、圖層順序、不合格的不畫、看不看得到、自動範圍、最多 10 個。
- **動畫**：輸出 `<animateTransform>`、片段內容只出現一次；四格和那個時間的靜態圖一致；`scale` 從 0 放大、有 `show` 時是負數。
- **`<animateTransform>` 的取樣**：各型別、補成完整的數字、`discrete`、`keyTimes`、`from`／`to`、`begin`、`fill`、重複、優先順序、`sum`；數字與 transform 清單的文法；不支援、不合法的寫法。
- **白板播放器**：`<use>` 的過濾（含幾種繞過）；指到圖外 id 的引用；`url()` 的特殊寫法、反斜線、image 函式。
- **`draw_figure`**：寫錯時不畫、不算次數；沒讀指引時先回傳指引；指引裡的範例都畫得出來。

**全套**：

- `npx vitest run`：3,386 通過、8 略過。
- `npx tsc --noEmit -p tsconfig.json`：沒有錯誤。
- `git diff --check`：乾淨。

**突變**：共 113 個，全部抓到。其中有 3 段程式因為突變沒抓到，證明是多餘的而拿掉。原因分別是：

- 「scale 是 0 算看不到」：現有的判斷本來就算成看不到；
- `<use>` 過濾的 `isConnected`：拿掉已經不在圖裡的 `<use>` 沒有影響；
- `imageFunction` 的前綴群組：不看前面的字本來就對得到。

**開發版的瀏覽器（Chromium）實測**：

- **`<animateTransform>` 的取樣**和 Chrome 實際播放比對（`setCurrentTime`＋`getCTM`）：共 62 個情況，位置都一樣。
- **transform 的文法**：`transformListValid` 和 Chrome 讀靜態 `transform` 的結果，18 種寫法都一致。
- **片段的畫面**：
  - 圖檔在 `<img>` 裡讀得到，光暈、陰影、`<use>` 都畫出來了；
  - 指引的兩個範例和「沿著曲線走」的動畫版正確，四格並排也正確。
- **白板內嵌播放**：和四格取樣在 5 個時間點的位置、旋轉方向、縮放、透明度一致。
- **白板播放器的安全過濾**：
  - 頁面上同名元素沒被圖裡的動畫改到；
  - 五種特殊的 `url()` 寫法都不再用到頁面上的漸層；
  - `image-set` 的對照組（沒清理）發出 3 個請求，清理後一個都沒有。

**子 agent 複查**：七輪，最後一輪同意，沒有要修的。每一輪的問題與處理見 `docs/review/svg-fragment.md`。

**另一個 AI 第一次外審**：暫不同意，2 個 P2、2 個 P3，都修了（見 `docs/review/svg-fragment.md`「另一個 AI 第一次外審」）：

- 註解拿掉後接成 `]]>`：輸出時文字裡的 `>` 寫成 `&gt;`（`svgFragment.ts` 的輸出）。
- 只有 `<tspan>` 的片段配上 `show`、`flash` 被判成整輪看不到：`renderFigure` 回傳 `opaqueBodies`，`animate.ts` 的 `playbackVisible`（`frameSeen`）照「當作看得到」的規則。
- 逐格播放時 id 重複：`animate.ts` 的 `flipbook` 每一段用 `suffixIds` 改名。
- 靜態的 `opacity` 寫成字串：`fragmentRuleErrors` 要求數字。

子 agent 第八輪看這些修正，又找到一個這次造成的回歸（單引號屬性裡的 `url("#g")` 逐格播放後對不到）和一個邊緣情況（出現時間比一格還短），都修了：片段的 `url()` 一律寫成沒有引號的 `url(#id)`；兩格之間取樣也照「當作看得到」的規則。

**另一個 AI 第二次外審**：上一次的四項都通過重驗；暫不同意，1 個 P2、1 個 P3，都修了（見 `docs/review/svg-fragment.md`「另一個 AI 第二次外審」）：

- `suffixIds` 對整段字串比對，片段文字裡的 `id="` 把下一個標籤寫壞：改成用 `tokenize` 逐個標籤改，只改屬性。
- 兩格之間淡入、同時縮小被判成看不到：`renderFigure` 回傳 `fragmentState`（每個片段的透明度與縮放），兩格之間照兩端判斷。

**另一個 AI 第三次外審**：同意提交；1 個 P3 修了：`elementOpacity` 取到小數第 2 位，寫進 SVG 和判斷看不看得到用同一個值（0.004 寫成 `0`，原本照 0.004 算看得到）。

**另一個 AI 第四次外審**：同意提交。

## 6. 請特別看

1. **片段的安全性**：通過 `checkFragment` 的片段能不能：
   - 讓整張圖的 SVG 讀不出來；
   - 執行程式；
   - 載入外面的東西；
   - 用到片段外的 id。

   這些情況都要分三種顯示方式看：`<img>`、白板內嵌（`DOMParser`＋`importNode`）、匯出。
2. **id 前綴與改名**：
   - 會不會改壞合法的引用；
   - 會不會產生不合法或重複的 id（片段之間、片段和 DSL 的 `wb-grad-*`、`plot-clip`）。
3. **動畫**：
   - `transformAnimation` 與逐格播放的分界；
   - 片段的 `show`、`flash`；
   - 有旁白時「播一次、停在最後一格」；
   - 檔案大小（片段 50 KB、整張 2.5 MB 減格）。
4. **`<animateTransform>` 的取樣**：還有沒有 App 會輸出、或常見手寫的寫法，四格和 Chrome 不一致。
5. **白板播放器的過濾**：
   - 還有沒有能用到 App 頁面上元素、或向外連網的寫法；
   - 會不會誤擋 App 自己畫的動畫圖（LaTeX 標籤、漸層、虛線、PNG data URL、片段）。
6. **畫之前的檢查和畫的時候一致**：有沒有通過檢查卻什麼都沒畫、或反過來的情況；看不看得到的判斷會不會讓畫圖誤判成失敗。
7. **給 AI 的說明**：
   - 指引 §4、工具說明和實際的規則是否一致；
   - 錯誤訊息是否夠 AI 自己改好。
8. **文件是否一致**：
   - SPEC §11.7、§11.3；
   - `docs/user-guide.md`；
   - `docs/manual-test-checklist.md` 14.6、14.7；
   - `docs/architecture.md`。

## 7. 已知限制（不用回報）

- 片段裡不能有動畫元素（第一階段）。
- 四格取樣不支援的 `<animateTransform>` 寫法，照舊停在原本的樣子：`by`、只有 `to`、`accumulate`、`paced`、`spline`、`gradientTransform`、`patternTransform`。App 自己輸出的都是支援的寫法。
- 手寫動畫：兩個 `replace` 都 `fill="freeze"`、開始晚的那個值不合法時，播完後 Chrome 沒有任何變換，四格留著前面那個的值。
- `translate(1e39)` 這類超過 Chrome float 範圍的值：Chrome 判成不合法，這裡算合法。
- 看不看得到的判斷對片段比較寬：用到濾鏡、`style` 這類寫法時一律當作看得到，真的看不到的片段不會被擋下（畫出一張看起來空白的圖；AI 畫完會看渲染圖）。
- 10 個 50 KB 的片段時，`view_figure` 回傳的 spec 很長；照設計不截短（AI 重畫時要用到原文）。
- 白板播放器拿掉有問題的屬性後，照預設的樣子畫（例如填色變成黑色），和單獨打開圖檔時（寫錯的值當成不填色）不完全一樣。只會出現在被改過或匯入的圖檔。

## 8. 還沒做（不是這次審查的範圍）

- 提交、推送。
- 在完整的 App 裡讓真的 AI 用一次：手動檢查清單 14.6、14.7。
- 決定下一版的版本號。
