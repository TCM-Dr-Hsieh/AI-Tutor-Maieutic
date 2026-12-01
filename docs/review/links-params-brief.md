# 互動網頁裡的連結、白板上的附件連結、滑桿的起始值（給審查的 AI）

這份給另一個 AI 審查用。所有改動都還沒提交（最後一個提交是 `9b7364a`）：`git diff` 加上新檔 `src/interactive/runtime-links.test.ts`。

- 正式規格：`SPEC.md` §9.3（第 969～970 行「起始值」、第 1023～1029 行「網頁裡的連結點了不會開」、第 1057 行附近 `wb.slider` 的 `param`）、§9.4（第 1230～1232 行「開到哪裡」的第一點）、§12.10 表格的互動網頁指引那一列。
- 過程紀錄：`docs/review/interactive-html.md` 最後兩節（第 562 行「互動網頁裡的連結」、第 590 行「白板上的附件連結、滑桿的起始值」）。
- 互動網頁整個功能的背景：`docs/review/interactive-html-brief.md`；上一批（指引補範例、試玩框改用計時器、試玩的指標事件）：`docs/review/interactive-guide-raf-brief.md`。

**請唯讀**：不要改檔、不要 commit、不要執行 Prettier（repo 沒有 Prettier 設定，會改寫整個檔案）。

**範圍**：上一批第八～十三次審查都集中在「試玩模擬的指標事件」（擷取、放開、click 的對象、手勢途中搬動 DOM），已經收斂：SPEC §9.3 記成「一般的情況照 Chromium，更少見的組合可能不同，不再追」。這一類請只回報這次改動帶進來的問題（回歸），不用再找新的邊角。

---

## 1. 背景

App 是 AI 家教（Tauri 2 桌面版、Windows、WebView2）。白板是 Markdown；AI 用 `make_interactive` 在白板放互動網頁（單一 HTML，在隔離的 iframe 裡跑，App 的小模組 `wb`，`src/interactive/runtime.ts`，在網頁的程式之前執行），白板上也可以寫一般的連結（SPEC §9.4：閱讀模式直接點、編輯時 Ctrl＋點）。

使用者用安裝版（`9b7364a`）實測，發現三件事，都查了原因、使用者定案：

1. **互動網頁裡的連結點了沒反應、也沒說明**：AI 做了一個「四個超連結測試」的互動網頁（本機的 PDF、網址、`.exe`、資料夾）。都不會開（設計如此：§9.3 互動網頁導不走 App 的視窗、開不了新視窗、連不了網），但：
   - 本機路徑：iframe 想導到那裡，被 Rust 的導覽防護（`src-tauri/src/frames.rs`）取消，不通知畫面，所以什麼說明都沒有。
   - `target="_blank"` 的網址：`tauri-plugin-opener` 的 `init-iife.js`（Tauri 注入每一個 frame，包括互動網頁的 iframe）在 window 上聽 click，接住後用 App 的通道（`plugin:opener|open_url`）開，被互動網頁的 CSP 擋下，`wb` 回報成誤導的「這個網頁想連網（ipc.localhost），已擋下」。擋下是對的（網頁叫不動 App），說明不對。
2. **AI 寫的附件連結打不開**：AI 在白板寫 `[上傳的 Excel](/this/attachments/謝泓文(生理紀錄)%202022.xlsx)`，點了說「只能開這個對話裡的檔案（不能用 .. 跑到別的資料夾）：/this/attachments/%E8%AC…」。原因：提示詞、工具說明裡附件一律寫成 `/this/attachments/…`（讀檔、Python、插入影片都收這種路徑），白板連結卻只認相對於這一刷資料夾的路徑（`attachments/…`），也沒有規則教 AI 改寫；開頭是 `/` 的一律擋下，說明卻說成 `..`，路徑也沒解碼。
3. **連結帶 `#k=0.2`，打開後滑桿沒變**：起始值有正確傳進網頁，但那個網頁沒有讀 `wb.params`（AI 做網頁時沒用）。

---

## 2. 改了什麼

### A. 互動網頁裡的連結：只說明、不開（使用者定案）

考慮過的選項：

| | 做法 | 結論 |
|---|---|---|
| **1** | **只說明、不開** | **採用**：最單純；白板連結已經能開講義、網址 |
| 2 | 本機的檔案、資料夾轉給白板的連結去開（同一套白名單、其他資料夾先確認），網址照樣不開 | 不採用：在隔離上開一個口，連結文字可以偽裝成別的 |

做法（`src/interactive/runtime.ts` 第 284～324 行）：

- `wb` 在 **document** 上聽 `click`（冒泡），另外聽 `auxclick`（只處理中鍵）。document 上的冒泡一定比 window 上的 opener 早；`wb` 在網頁的程式之前跑，也比網頁之後在 document 上登記的早。
- 從 `composedPath()` 找第一個有網址的 `<a>`、`<area>`：`linkUrl` 先看 `href`，沒有時看 SVG 的 `xlink:href`；照瀏覽器去掉 tab、換行、頭尾的空白與控制字元。
- 網頁自己已經 `preventDefault` 的不管。
- `javascript:` 開頭的不管：交給 CSP 擋、照原本的說明（「想用 javascript: 網址或執行時才建的 <script>，已擋下」）。網頁原本就寫好的 `javascript:` 連結，組網頁時已經被 `page.ts` 的 `rewriteJsLink` 改成 `href="#"` 加 onclick，照樣能用。
- `#` 開頭（同一頁的錨點）照常跳；但開新視窗（中鍵、Ctrl、Shift、`target`／`base[target]` 是 `_blank`）時 opener 會接走（asset 網址是 http），一樣 `preventDefault`、不說明。
- 其他：`preventDefault`（不導覽；opener 看到已經取消就不動作），送 `{ type: "blocked", kind: "link", uri: 原本寫的 href }`。
- App 端：`src/interactive/frame.ts` 收 `link` 這一種；`src/interactive/block.ts` 第 218 行，區塊底下說明「互動網頁裡的連結不會開（…）；要開檔案、網址，請用白板上的連結」。
- 給 AI：
  - `src/interactive/probe.ts` 第 906 行：試玩（`try_interactive`、`make_interactive` 的 `test`）那一步點了連結，說明不會開。
  - `src/interactive/check.ts` 第 33 行 `pageLinks(html)`：放上前的檢查用 regex 找網頁裡寫的連結（`<a|area … href=`、`xlink:href=`；先拿掉 `<!-- -->`；`#`、`javascript:` 不算），加上試玩時點了的，列進 `links`。
  - `src/agent/tools.ts` 第 1802 行：有連結時算成要修的（照樣放上，請 AI 改成白板上的連結、用 `replace_path` 換掉）。
  - 指引 `src/agent/guides/interactive.md` 第 2 節補一條，附白板連結的寫法（`[講義](D:/資料/講義.pdf)`）。

### B. 白板上的附件連結（使用者定案：讓白板連結認得 `/this/`，不另外教 AI 第二套路徑）

- `src/editor/linkTarget.ts` 第 111 行起的 `classifyLink`：`/this/` 開頭的去掉，當成這個對話裡的檔案；之後的 `#`、`parsePdfHref`、`parseInteractiveRef`、起始值都用去掉後的字。
- 說明分兩種：
  - 開頭是 `/` 的其他路徑（`/chapter/…`、`/etc/…`、只有 `/this/`）：「只能開這個對話裡的檔案（寫成 attachments/講義.pdf 這樣的相對路徑）」。
  - `..`、`.`、空段、反斜線：照舊「不能用 .. 跑到別的資料夾」。
- `linkNoticeText(reason, href)`（第 77 行）：說明裡的連結用 `decodeURI` 解碼。寫錯的 `%`、解出控制字元或雙向控制字元（U+200E/F、U+202A～202E、U+2066～2069）時照原本的寫法。`src/components/Whiteboard.tsx` 第 202 行改用它。
- `src/session/boardInteractive.ts` 第 145 行（AI 的 `try_interactive` 開網頁）也呼叫 `classifyLink`，所以 `/this/interactive/x.html#k=…` 現在也開得了。

### C. 滑桿的起始值（使用者定案）

- `wb.slider({ …, param: "k" })`（`src/interactive/runtime.ts` 第 398～405 行）：
  - 起始值的取法：嵌入那一行、連結帶了 `k`（`params` 自己的鍵、不是空字串、轉成數字有限）就從它開始，超出範圍夾在最小、最大值之間；沒帶用 `value`。
  - 存的進度由網頁在建好之後自己設（`slider.value = wb.saved.k`），所以順序是存的進度 > 起始值 > 預設值。存的進度本來就依起始值分開存（`paramsKey`），不同的 `#k=` 各有自己的進度。
- `.value` 的 setter（第 425 行起）：設成不是數字的值不做事。原因：存的進度少了這個鍵時 `amp.value = wb.saved.A` 是 undefined，瀏覽器會把 range 跳到範圍的中點。數字字串照樣可以。
- 指引：
  - 第 4 節：`wb.slider` 加 `param` 的說明；`wb.params` 那一條補「網頁沒讀的話，`#k=…` 不會有作用」。
  - 第 7 節範例改用 `param: "A"`，再 `if (wb.saved?.A != null) amp.value = wb.saved.A`。
- `make_interactive`（`src/agent/tools.ts` 第 1759 行）：給了起始值（`params`，或 `replace_path` 沿用白板那一行的），網頁的文字卻沒有 `wb.params`、`wb["params"]`、滑桿的 `param:`（也認 JSON 寫法的 `"param":`），就加一行說明、算成要修的。只看網頁的文字；AI 之後才在白板上寫帶起始值的連結時不檢查。

---

## 3. 改了哪些檔案

| 檔案 | 改了什麼 |
|---|---|
| `src/interactive/runtime.ts` | 連結的點擊（A）；`wb.slider` 的 `param`、`.value` 不收不是數字的（C） |
| `src/interactive/frame.ts`、`block.ts` | `link` 這一種、區塊底下的說明（A） |
| `src/interactive/check.ts`、`probe.ts` | `pageLinks`、`links`、試玩那一步的說明（A） |
| `src/agent/tools.ts` | 有連結、給了起始值沒讀，算成要修的（A、C） |
| `src/agent/guides/interactive.md` | 第 2 節連結（A）；第 4 節、第 7 節範例 `param`（C） |
| `src/editor/linkTarget.ts`、`src/components/Whiteboard.tsx` | `/this/`、說明的寫法與解碼（B） |
| `src/app/selftest.ts` | `interactive-guide-examples` 加兩段：滑桿的 `param`（第 504 行起）、互動網頁裡的連結（第 619 行起，含執行時才建的 `javascript:` 連結）；`run` 多一個 params 參數 |
| 測試 | `src/interactive/runtime-links.test.ts`（新）、`runtime.test.ts`、`frame.test.ts`、`block.test.ts`、`check.test.ts`、`probe.test.ts`、`src/editor/linkTarget.test.ts`、`src/agent/interactiveTool.test.ts` |
| 文件 | `SPEC.md`；`docs/user-guide.md` 第 54 行（模擬裡的連結不會開，要用白板上的連結）；`docs/manual-test-checklist.md` 頁首、26.31～26.33；`docs/review/interactive-html.md` 最後兩節 |

---

## 4. 已經做的驗證

- 單元測試：整套 3,266 個通過、8 個跳過（第一次外部審查之後；見最後一節）；`npx tsc --noEmit -p .`、`git diff --check` 通過。
- **先寫會失敗的測試**（每一個都先確認失敗過，再改程式）：
  - A：`runtime-links.test.ts`。這個檔案在 jsdom 裡只跑一次 `wb`，並在 `wb` 之前登記一個模擬 opener 的 window 監聽，確認它看到「已經取消」。驗的情況：
    - 本機路徑、網址、`<area>`、點到連結裡的字都會取消並回報。
    - `#` 錨點、網頁自己取消的不管。
    - 執行時才建的 `javascript:` 連結不算連結。
    - `#` 錨點加 `target="_blank"`、Ctrl 時取消、不說明。
    - 中鍵算，右鍵（auxclick 的 button 2）不算。
    - SVG 的 `xlink:href` 算。
  - A 的其他：`frame.test.ts`、`block.test.ts`、`check.test.ts`（註解、`javascript:`、`data-href`、`xlink:href`）、`probe.test.ts`、`interactiveTool.test.ts`。
  - B：`linkTarget.test.ts`。驗的情況：
    - `/this/` 底下的附件、PDF、互動網頁都開得了。
    - `/chapter/…`、`/etc/…`、只有 `/this/` 時說明要寫相對路徑；`/this/../` 照舊。
    - 說明會解碼；寫錯的 `%`、由右至左覆寫、換行、U+2066 照原樣。
  - C：
    - `runtime.test.ts`：從起始值開始、夾在兩端、不是數字或沒帶用 `value`、刻度、`.value` 設成 undefined、NaN、`"x"` 不做事。
    - `interactiveTool.test.ts`：沒讀算要修的；`wb.params`、`param:`、`"param":`、`wb['params']` 都算有讀。
- **桌面版自我測試**（`npx tauri build --no-bundle`，`teaching_data/scripts/launch_outside.ps1` 帶 `AI_TUTOR_SELFTEST=<資料夾>` 在容器外啟動；同時在本機 127.0.0.1:3478 開 STUN／TURN 接收端）：25 項全部通過，接收端沒有收到任何封包。新加的兩段，都在真的 WebView2 裡跑（有真的 opener 注入）：
  - 連結：
    - 本機路徑、`target="_blank"` 的網址都只有「連結」的回報，沒有 ipc.localhost。
    - 之後的步驟照常，網址沒變（沒有導走）。
    - `#` 錨點照常跳（網址多了 `#end`）。
    - 執行時才建的 `javascript:` 連結是原本的說明、不算連結。
  - 對照：把 `wb` 的連結處理關掉建一份，新的檢查抓到（沒有「連結」的回報）。
  - 滑桿：指引第 7 節的範例帶 `#A=1.5` 讀到 1.5 m；有存的進度 0.4 時讀到 0.4 m。這一段沒有做關掉修法的對照，只靠單元測試先失敗。
- 子 agent 複查：A 兩輪（第一輪提出 P2：`javascript:` 連結被當成一般連結，會讓手動檢查 26.20 對不上，已修），B、C 一輪，最後都同意提交；提出的 P3 都改了或記在 SPEC。

---

## 5. 已知、接受的限制

1. 網頁自己在 document 上統一處理連結點擊（又不是 `#` 連結）時，`wb` 比它早，會先取消、多一條說明；網頁的監聽如果看 `defaultPrevented` 會以為有人處理了。指引教 AI 不要在互動網頁裡用連結，不另外處理（SPEC 記了）。
2. 網頁在半路 `stopPropagation` 時 `wb` 收不到：照樣被導覽防護、沙盒（沒有 `allow-popups`）擋下，只是沒有說明。
3. 真正讓連結打不開的是 Rust 的導覽防護、沙盒、CSP 擋 App 的通道，不是 `wb`：網頁改掉 `composedPath`、`getAttribute` 等，最壞只是回到改動前（沒有說明，或又出現 ipc.localhost 那句），不會變成能開。
4. `pageLinks`、`make_interactive` 的「有沒有讀起始值」都只看網頁的文字（regex），只是提示 AI：`<script>` 字串裡出現 `<!--`、屬性值裡剛好有「 href=」可能誤判；誤判的代價是多一個 ⚠（AI 可能多重做一次，每一輪有次數上限）或少一句提示。
5. 完整網址剛好指向本頁再加 `#`：當成連結取消（AI 不知道 asset 網址，很少見）。
6. `wb.slider` 的最小值大於最大值時，瀏覽器的 range 實際停在最小值（原本就這樣）。
7. 這三項的手動檢查（26.31～26.33）要等下一份安裝檔。

---

## 6. 希望審查的重點

1. **連結的攔截**：時間點（document 冒泡 vs. window 上的 opener、網頁自己的監聽）、`#`、`javascript:`、中鍵、SVG、`<area>` 的判斷對不對；會不會讓本來能用的東西壞掉（網頁裡的按鈕、`href="#"` 加 onclick、改寫過的 `javascript:` 連結、內附套件，例如 JSXGraph、Three.js 的 OrbitControls 在畫布上的點擊）；有沒有哪一種連結又變成沒說明、或又出現 ipc.localhost。
2. **安全**：這次的改動有沒有可能讓互動網頁裡的連結真的打開，或讓網頁更容易叫動 App。
3. **`/this/`**：去掉之後的路徑檢查有沒有漏洞（多個斜線、百分比編碼的 `.`、`/`、反斜線、大小寫、`/this/C:/…`）；`boardInteractive.ts` 的 `try_interactive` 開網頁時有沒有副作用；`linkNoticeText` 會不會讓說明誤導。
4. **滑桿的 `param`**：起始值、存的進度、預設值的順序對不對，`paramsKey` 分開存的進度和 `param` 一起用時，學生、老師看到的是不是預期的；`.value` 的 setter 改成不收不是數字的，會不會影響 `wb` 內部或網頁原本的用法。
5. **給 AI 的提示**：`make_interactive` 把「網頁裡有連結」「給了起始值沒讀」算成要修的合不合理；說明的文字 AI 看得懂、照著改得對嗎；指引第 2、4、7 節的寫法 AI 照抄會不會出錯。
6. **自我測試**：新加的兩段會不會該失敗時通過、或在別的電腦上不穩。
7. **規格與文件**：`SPEC.md`、指引、`docs/` 的敘述和程式是否一致。

---

## 7. 第一次外部審查之後改的（2026-12-02）

外部 AI 唯讀複查：滑桿的起始值、存的進度優先、不是數字的值都通過重驗；iframe 送來的「連結」只用在顯示與試玩回報，照舊靠導覽防護。兩個 P2、兩個 P3，對照程式碼都成立，都改了（先寫會失敗的測試，都先失敗過）：

- **[P2] 編輯時 Ctrl＋點，帶括號的檔名打不開**：`linkAtCol`（`src/editor/linkTarget.ts`）的網址停在第一個右括號，`附件(紀錄)%202022.xlsx` 的副檔名被截掉，說成這種檔案不能開（閱讀模式由 markdown-it 解析，本來就對）。修法：網址裡成對的括號照收（一層，和 Markdown 一樣）。
- **[P2] `/this/` 的連結匯出 Markdown 後失效**：匯出（`src/export/markdown.ts` 的 `replacementOf`）只認相對路徑，`/this/` 的 PDF、互動網頁連結照留原路徑、檔案沒帶出、也沒有警告。修法：抽出 `boardLinkPath`（`linkTarget.ts`），點連結和匯出的連結都用它（圖片不變：白板上的圖片本來就不認 `/this/`）。測試：同一份白板寫成 `/this/…` 和相對路徑，匯出結果要一模一樣。
- **[P3] AI 的修正提示漏報**：`replace_path` 換掉好幾個嵌入時只看第一個的起始值（第一個沒帶、第二個有帶就漏掉「網頁沒讀」）→ 每一個的都算；`test` 點到的連結只在那一步說明、摘要照樣說載入正常 → 也算要修的（用一份複本，不改檢查結果本身）。
- **[P3] 匯出的 `.html` 用瀏覽器開時，連結被取消又沒有說明**：`wb` 只在 App 裡（`inApp`）攔連結；App 外連結照常。測試：新檔 `src/interactive/runtime-standalone.test.ts`。

文件：SPEC §9.3（連結只在 App 裡、`test` 點到的連結、換掉好幾個嵌入的起始值）、§9.4（編輯時的括號、`boardLinkPath` 與匯出）；手動檢查清單 26.31、26.32 補上對應的操作。

子 agent 複查：同意提交，兩個 P2、兩個 P3 都修對了，沒有回歸（新的 regex 實測各種括號寫法都對、沒有災難性回溯；匯出只有要改寫的連結才用到 `boardLinkPath`，網址、`file:`、`#` 錨點、線上影片不受影響；`inApp` 是 false 的只有匯出的網頁，App 裡的區塊、大視窗、試玩框都是 true）。兩個原本就有的 P3：跳脫的標點（`[a](b\)c)` 原本取到 `b\)c`、被當成不能開）→ 好修，改了（還原「反斜線＋ASCII 標點」，尖括號的寫法也認跳脫，先寫會失敗的測試）；匯出時一般檔案的連結（例如 `attachments/x.xlsx`）不論寫成 `/this/` 或相對路徑都不改寫、不帶出檔案 → 要動匯出的設計，不改，記在這裡。整套 3,266 個通過、8 個跳過；型別檢查、空白檢查通過；桌面版自我測試 25 項全部通過（跳脫的修正之前建置；它只動編輯時 Ctrl＋點的解析，自我測試不涵蓋），接收端沒有收到東西。

第二次外部審查（2026-12-02）：上一輪四項修正都重驗通過，沒有新的 P1、P2。一個原本就有的 P3：編輯時 Ctrl＋點沒有解碼字元參照（`A&amp;B.xlsx`：閱讀模式找 `A&B.xlsx`，編輯模式找字面上的 `A&amp;B.xlsx`），雙層括號的差異也重現了（SPEC 原本記成限制）。好修，改了：`linkAtCol` 的 Markdown 連結改用閱讀模式同一個解析（markdown-it 實例上的 `helpers.parseLinkDestination`、`parseLinkTitle`；markdown-it 15 沒有另外匯出這些函式，用到才建一個實例），成對的括號（含巢狀）、跳脫的標點、字元參照、單引號或括號的標題都和閱讀模式一樣，SPEC 的限制拿掉。先寫會失敗的測試（`&amp;`、`&#40;`、雙層括號、`'標題'`、`(標題)`、空的網址）。整套 3,266 個通過、8 個跳過；型別檢查、空白檢查通過。

子 agent 確認：同意提交；和閱讀模式逐一比對（字元參照、巢狀括號、跳脫、各種標題、標題後多的字、標題裡又寫連結），網址和標題的解析都一致，沒有回歸，效能比原本的 regex 好（大量 `[` 從 375 毫秒變成 0）。還不一樣的都是原本就有的（文字裡有方括號、參照式連結、跨行、程式碼裡的連結寫法），記在 SPEC，請改用閱讀模式點。
