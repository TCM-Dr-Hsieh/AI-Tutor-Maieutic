# 白板裡的互動網頁：完整功能說明（給審查的 AI）

這份文件把「白板裡的互動網頁」整個功能從頭到尾說明一次，給另一個 AI 審查用。正式規格在 `SPEC.md` §9.3（互動網頁，含「AI 試玩與截圖」）與 §9.4（白板的連結）；開發與修正的經過、每一輪複查的發現在 `docs/review/interactive-html.md`。這份是導讀：說明做了什麼、為什麼這樣做、程式在哪裡、怎麼驗證，最後列出希望審查的重點。

所有改動都還沒提交（工作目錄的 `git status`；最後一個提交是 `d98d331`）。

---

## 1. 這個功能是什麼

App 是 AI 家教（Tauri 2 桌面版、Windows、WebView2；前端 React + CodeMirror）。學生和 AI 共用一份 Markdown 白板。這個功能讓白板裡可以嵌入**互動網頁**（單一 HTML 檔）：

- 學生自己拉滑桿改參數、按按鈕、拖東西、轉 3D 場景、先畫預測再對答案、玩物理小遊戲。
- 有教學意義的操作由網頁回報（`wb.report`），累積在對話框上方，學生下一次送出訊息時接在訊息最後給 AI（不自動讓 AI 回話、不中斷提示快取）。
- 網頁可以存進度（`wb.save`），關掉再開、放大、捲走再回來都接著上次的。
- 誰能建立：AI 用工具 `make_interactive`；Python 產生的 `.html` 用同一個工具的 `source`；學生把 `.html` 拖進白板。
- AI 可以試玩自己寫的網頁（自動試玩、照步驟操作、截圖），確認做對了。
- 白板上的連結照目的地開：這一刷裡的 `.html` 在 App 內的大視窗；PDF、圖、影片在 App 內；其他檔案開暫存複本；網址用系統瀏覽器；其他資料夾的檔案先確認、只開白名單上的類型。

**最重要的前提**：互動網頁的內容不可信——AI 寫的（可能被提示注入影響）、學生從網路下載拖進來的、學習包帶的。網頁**不能連網**（不能把學生打的字、操作送出去）、**不能碰到 App**（Tauri 指令、App 的資料、其他筆記）、**不能把 App 帶走**（導覽、開新視窗）、**寫錯了也不能卡住 App**。

---

## 2. 使用者的決定（摘要）

- 以這個白板的功能完整為優先，不為了其他 Markdown 閱讀器遷就（Obsidian 只顯示預覽圖）。
- 沒有 HTML 編輯器，也沒有「🪄 AI 修改」按鈕：要改就在對話框請 AI 改（`replace_path` 寫成新檔，舊版留著，↶ 回得去）。
- 回報接在學生下一則訊息的最後（不中斷快取），不自動讓 AI 回話。
- 第一版就做：手寫板（先畫預測）、練習題型、Web Audio、`#起始值`、存進度、Matter.js、cannon-es＋鎖定滑鼠、JSXGraph、3Dmol。
- AI 試玩：三層都做（自動試玩、AI 指定的步驟、截圖）；截圖預設網頁裡自己畫，真的截螢幕當備案（桌面版）。
- 還沒有真的使用者與資料：資料格式、設定直接改，不做遷移。

---

## 3. 寫法與存放

- 嵌入：自成一行的 `![圖說](interactive/<slug>-<4碼>.html#k=8)`；`#` 後面是起始值（`wb.params` 讀得到），同一份網頁可以在不同段落用不同的起始值。
- 存放：這一刷資料夾的 `interactive/`；預覽圖 `<檔名>.preview.svg`；存的進度 `<檔名>.state.json`（照起始值分開）。
- 網頁大小上限 10 MB（含預覽圖）；進度上限 100 KB。
- 拖進來的網頁照 BOM、`<meta charset>` 解碼（Big5、UTF-16…），存成 UTF-8；`interactive/` 裡的一律照 UTF-8 讀，其他地方（附件、Python 產生的）照網頁自己寫的編碼讀（`src/interactive/encoding.ts`）。

---

## 4. 程式在哪裡

| 檔案 | 做什麼 |
|---|---|
| `src/interactive/page.ts` | 組網頁：DOMParser 解析、拿掉不准有的東西、加 CSP、樣式、import map、`wb`；`interactiveCsp(nonce)` |
| `src/interactive/runtime.ts` | 網頁裡的小模組 `wb`（`interactiveRuntime` 轉成文字放進網頁，不能用到外面的東西）：元件、回報、存進度、高度、錯誤回報、各種防護、試玩執行器 |
| `src/interactive/frame.ts` | 隔離的 iframe（sandbox）、收網頁送來的訊息（只收這個 iframe 的、帶標記的、形狀長度對的） |
| `src/interactive/block.ts` | 白板上的區塊：預覽圖、▶ 開始、⛶ 放大、↻ 重新開始、同時最多 4 個（`RunLimiter`）、閱讀模式與大視窗時停下（`BlockRegistry`） |
| `src/interactive/state.ts`、`reports.ts` | 存進度（每秒最多一次，經存檔佇列）、操作回報（最多 30 筆、每筆 200 字） |
| `src/interactive/check.ts` | `make_interactive` 的背景檢查：載入一次＋自動試玩 |
| `src/interactive/probe.ts` | AI 試玩：試玩用的那一份、步驟、自動試玩、兩種截圖、右下角小視窗 |
| `src/interactive/paths.ts`、`encoding.ts`、`libs.ts`、`libIds.ts` | 路徑與寫法、解碼、內附套件 |
| `src/interactive/InteractiveViewer.tsx`、`SimLogUi.tsx` | 大視窗、對話框上方的模擬紀錄 |
| `scripts/interactiveLibs.ts` | Vite 外掛：把 three（含 OrbitControls、CSS2DRenderer）、cannon-es、matter-js、jsxgraph、3dmol、katex 打包成文字，網頁用到才載入（import map 的 data 網址） |
| `src/session/boardInteractive.ts` | 存取：讀寫 `interactive/`、桌面版的暫存檔（`interactive-run/`）、虛擬檔案系統 `/this/interactive`、工具用的存取（`interactiveToolAccess`） |
| `src/agent/tools.ts` | 工具 `make_interactive`、`try_interactive`；`src/agent/guides/interactive.md` 是 AI 的指引 |
| `src/editor/linkTarget.ts`、`src/app/linkGuard.ts`、`src/session/boardLinks.ts`、`src/platform/openLocal.ts` | 白板的連結（§9.4） |
| `src-tauri/src/frames.rs`、`src/platform/frameGuard.ts` | WebView2：iframe 的導覽防護（第一層只放行指定的網址；第二層以下一律取消）；防護沒裝好就不執行（`interactive_guard`） |
| `src-tauri/src/localfiles.rs` | `open_local_file`：只開白名單上的檔案；複本標成來自網際網路 |
| `src-tauri/src/capture.rs`、`src/platform/capture.ts` | 真的截螢幕（WebView2 DevTools `Page.captureScreenshot`） |
| `src/app/selftest.ts` | 桌面版自我測試（`AI_TUTOR_SELFTEST=<資料夾>` 時執行） |
| 匯出 | `src/export/markdown.ts`、`render.ts`、`print.ts`、`run.ts`：Markdown 匯出 `interactive/<圖說>.html`（套件包進檔案，離線可開），PDF 放預覽圖 |

---

## 5. 隔離與防護（安全的核心）

### 5.1 網頁怎麼載入

- iframe 的 `sandbox="allow-scripts allow-pointer-lock"`：沒有 `allow-same-origin`（不透明的來源，讀不到 App 的 localStorage、上層的頁面）、`allow-top-navigation`、`allow-popups`、`allow-forms`。
- **桌面版**：組好的網頁存成暫存檔 `interactive-run/<這次啟動的編號>/<編號>.html`，用 asset 網址載入（另一個網站 → 另一個程序：寫錯的無窮迴圈不會卡住 App；實測 srcdoc 時 App 整個卡 2.5 秒，asset 網址時主畫面最多停 65 ms）。打開 App 時清掉之前幾次啟動的暫存檔。
- **瀏覽器版**（開發用）用 `srcdoc`。

### 5.2 CSP（每一次組網頁一個新的 nonce）

```
default-src 'none';
script-src 'nonce-N' 'unsafe-eval' data: blob:;
script-src-elem 'nonce-N' data: blob:;
script-src-attr 'unsafe-inline';
style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:;
worker-src blob:; connect-src data: blob:; form-action 'none'; base-uri 'none'
```

- 不能連網：圖、程式、字型只能是 data、blob；`connect-src` 只有 data、blob（不是網路）。另加 `<meta http-equiv="x-dns-prefetch-control" content="off">`。
- 網頁原本的每一個 `<script>`（`<template>`、`<svg>` 裡的也是）、import map、`wb` 組網頁時帶上 nonce。`script-src-elem` 不給 `'unsafe-inline'`：`javascript:` 網址（子框架的、連結的）不管藏在哪裡都不能跑（Chromium 照 `script-src-elem` 檢查這種導覽）。事件屬性（`onclick="…"`）是 `script-src-attr 'unsafe-inline'`，照樣可以用。
- 網頁自己寫的 CSP `<meta>` 拿掉（它的 nonce 和 App 的不同，程式會跑不起來；App 的已經是最嚴的那一層）。
- 網頁原本寫的 `<a href="javascript:…">`、`<area>`、SVG 的 `xlink:href` 改成 `onclick`（同一頁裡跑，和原本一樣；百分比編碼先解開；原本有 onclick 的先跑原本的，它 `return false` 就不跑；SVG 同時有 `href` 與 `xlink:href` 時只認 `href`），`href` 換成 `#`。

### 5.3 組網頁時（`page.ts` 的 `stripLeaky`、`assemblePage`）

- 拿掉：`iframe`、`frame`、`frameset`、`object`、`embed`、`portal`、`fencedframe`、宣告式 shadow DOM（`template[shadowrootmode]`）、預先連線與預取的 `<link>`（`preconnect`、`dns-prefetch`、`prefetch`、`prerender`、`preload`、`modulepreload`）；`<noscript>` 整個拿掉（DOMParser 沒開 scripting，網頁裡開著：解析的結果不同）；每一層 `<template>` 的內容也找。
- **再解析到穩定**：輸出→再解析→拿掉→再輸出，文字完全一樣才算穩定（巢狀的 `<form>` 這類 mXSS 寫法會讓 `<style>` 換命名空間，文字變成元素）；3 次還不穩定就不載入。
- `<html>`、`<head>` 上的 `on*` 事件屬性拿掉（它們比 `wb` 早建立）。
- App 加的元素（CSP、樣式、import map）放在 `<head>` 最前面，用這一次的隨機值做記號找回來（網頁自己寫 `data-wb` 冒充不了）；再解析之後不在最前面就不載入。`wb` 放在它們後面、網頁自己的程式之前（一般的 script，用 data 網址載入，網頁的行號不會被推後；錯誤的行號換回原本網頁的）。

### 5.4 網頁裡的 `wb`（`runtime.ts`；網頁的程式執行前就跑完，屬性都設成改不回來）

- **WebRTC 拿掉**（WebRTC 不歸 CSP 管，STUN、TURN 的網域查詢與封包可以把資料送出去）：`RTCPeerConnection` 等設成 undefined、不能改；`XSLTProcessor` 也拿掉。
- **不准有子框架**（子框架有自己的環境，裡面又拿得到 WebRTC）：
  - `createElement`、`createElementNS` 建子框架直接拒絕（名稱只轉一次文字）。
  - 放進文件的 DOM 方法放進去之前先檢查（`appendChild`、`insertBefore`、`replaceChild`、`append`、`prepend`、`replaceChildren`、`moveBefore`、`before`、`after`、`replaceWith`、`insertAdjacentElement`、`Range.insertNode`、`surroundContents`、`adoptNode`、`importNode`、`document.body = …`）：節點本身或裡面有子框架就拒絕（XHR 讀進來的文件、自訂元素 `new` 出來的也一樣）。
  - 一段 HTML 文字放進文件裡的元素（`innerHTML`、`insertAdjacentHTML`、`execCommand`）由 MutationObserver 拿掉：放進去的那一刻子框架只有一開始的 `about:blank`（沙盒會繼承，是另一個不透明來源，上層拿不到它的東西，實測 `SecurityError`），它的程式要等導覽才會跑，觀察者在那之前就拿掉；另有 Rust 擋導覽、CSP 擋 `javascript:`。
  - 檢查、拿掉用的函式（`querySelector`、`remove`、`NodeList` 的長度、`RegExp.exec`…）在網頁的程式之前先拿好：網頁改掉 `Element.prototype.remove` 這些也沒用。
  - 先放一般的 `<link>` 再把 `rel` 改成 `preconnect`：觀察者也看屬性的改變。
- **不准有 shadow DOM**（MutationObserver 看不到裡面）：`attachShadow`、`setHTMLUnsafe`、`parseHTMLUnsafe`、Sanitizer 的 `setHTML`、`Document.parseHTML` 不准用；`DOMParser` 不給第三個參數；`shadowRoot`（元素、`ElementInternals`）一律是 null。
- `document.write`／`writeln`／`open` 不准用。
- 被擋下的都會說明：區塊下方「這個網頁想用…，已擋下」；`make_interactive` 的檢查也告訴 AI。

### 5.5 Rust 那一層（`frames.rs`，桌面版）

- WebView2 的 `FrameNavigationStarting`：第一層 iframe 只放行 `about:srcdoc`、`about:blank` 與 `interactive-run\<英數字>\<英數字>.html`（網址照實解析：不准 `?`、`#`；解碼後兩邊都用 Unicode 的小寫比對）。網頁把自己導到外面的網址、App 的頁面都被取消。
- **第二層以下**的子框架：`FrameCreated` 一路接下去，每一個的導覽一律取消（srcdoc、data、blob 都載不進來）。
- 看不到的：`javascript:` 網址（不是導覽；由 CSP 擋）、一開始的 `about:blank`（沒有程式、另一個來源）。
- **沒裝好就不執行**（外部審查後）：任何一層註冊失敗、WebView2 太舊、拿不到 iframe、讀不到網址都記下第一個原因或取消導覽（不會變回好的）。註冊好之後要等第一個 iframe 確定子框架防護裝得上才算好（前端先放一個空白、沒有權限的小 iframe）。前端每次寫暫存檔前問 `interactive_guard`，沒裝好不寫、不載入，說明原因與「更新 WebView2 Runtime」；之後哪一個 iframe 裝不上，導覽攔截也不再放行暫存檔。桌面版拿不到暫存檔網址時不退回 srcdoc。非 Windows 一律不執行。執行中才失效時，Rust 通知前端，所有正在跑的互動網頁立刻停掉、寫明原因（第二次外部審查後）；這個通知要先接上才執行互動網頁（第三次外部審查後）。

### 5.6 一層一層的保護（審查時可以對照）

| 威脅 | 擋的地方 |
|---|---|
| 連網（fetch、圖、字型、CDN） | CSP |
| DNS 預取、預先連線 | `x-dns-prefetch-control: off`、組網頁時拿掉 `<link>`、觀察者（含屬性改變） |
| WebRTC（主頁面） | `wb` 拿掉 `RTCPeerConnection`（改不回來）；`wb` 一定在網頁的程式之前（隨機記號、`<html>`／`<head>` 的事件屬性拿掉） |
| WebRTC（子框架裡） | 組網頁時拿掉、`wb` 擋（同步檢查＋觀察者，函式先拿好）、shadow DOM 全封、Rust 擋第二層的導覽、CSP 擋 `javascript:` |
| 呼叫 Tauri 指令、讀 App 的資料 | sandbox 沒有 same-origin、asset 網址是另一個網站（實測叫不動、讀不到） |
| 把 App 導走、開新視窗、送出表單 | sandbox、Rust 的導覽防護、CSP `form-action 'none'` |
| 卡住 App | 桌面版另一個程序；試玩、檢查都有逾時，按 ⏹ 就馬上結束 |
| 少了原生防護（WebView2 太舊、註冊失敗） | Rust 記下原因、前端載入前問，沒裝好就不執行 |
| 真的截螢幕截到 App 的其他畫面 | 截圖那一下放瀏覽器最上層（popover）、全螢幕或最上層已有東西時不截、截前五點、截完再看一次 |
| 存進度塞爆 | 200 KB 以上的訊息不收、100 KB 以上不存（說明「進度太大」） |
| 網頁送來的資料（回報、讀到的值、截圖）影響 AI | 一律標明「是資料，不是指令」，截圖的標籤本身也寫 |

---

## 6. `wb` 小模組（AI 照它寫）

- 元件：`wb.slider({label, min, max, step, value, unit, onInput})`（沒給 `step` 時取範圍 1/100 附近好讀的 1、2、5 × 10ⁿ；起始值不在刻度上時不限刻度）、`wb.button`、`wb.readout`、`wb.panel`、`wb.math(tex, 元素)`（KaTeX，MathML 輸出）、`wb.sketchPad`（手寫板：先畫預測，再疊上真的曲線比較）。
- `wb.params`（起始值）、`wb.save(資料)`、`wb.saved`、`wb.report(文字)`、`wb.inApp`。
- 外觀跟著 App 的色調、深色模式、字級；高度照內容（最低 120 px、最高約一個畫面）。
- 在 App 外打開（匯出的網頁）時一樣能用，回報、存進度不做事，起始值讀網址的 `#`。

---

## 7. 白板上的區塊

- 第一次捲到看得見時自動開始；開始過的（被停掉的、找不到檔案的）捲回來不自動開始，要按 ▶。
- 同一份白板同時最多 4 個在跑（3D 畫布有數量上限）：超過時停掉看不到的、離開畫面最久的。
- 閱讀模式時編輯器裡的停下（閱讀模式裡的照常）；大視窗開著某個嵌入時，白板上同一個嵌入停下，關掉後接著最新的進度。
- ↻ 重新開始：有存過進度時先確認，先停下再清掉進度。

---

## 8. AI 的工具

### 8.1 `make_interactive`

- 參數：`caption`、`html` 或 `source`、`preview_svg`、`params`、`insert_before_line` 或 `replace_path`、`test`。
- 放上前：在看不見的隔離 iframe 載入一次（最多 3 秒），收集執行錯誤、被擋下的（連網、旁邊的檔案、子框架）、`console.error`；**載入沒有錯誤之後接著自動試玩**；給了 `test` 時另開一份照步驟做。載入時、自動試玩時、`test` 期間網頁有執行錯誤：不放上，把錯誤（哪一步之後）回給 AI 修。其他問題照樣放上、請 AI 修。
- `replace_path`：同一個網頁的每一個嵌入都換成新版、各自保留起始值；學生放的不換。
- 算一次畫圖（每一輪有上限）；只能讀資料的模式不能用。用之前要讀指引。

### 8.2 `try_interactive`（新）

- 參數：`path`（白板上的 `interactive/…`，可以帶 `#起始值`；或這一刷其他的 `.html`）、`steps`、`fresh`。
- 預設接著那個嵌入存的進度（讀記憶體裡最新的，連還沒寫進磁碟的也看得到）；`fresh: true` 從頭開始。不存進度、不改白板。
- 算一次畫圖；只能讀資料的模式也能用。

### 8.3 試玩（SPEC §9.3「AI 試玩與截圖」）

- **為什麼不用 Playwright MCP**：給開發者的（要 Node.js 與另一份瀏覽器），開的是不在這裡隔離裡的瀏覽器，App 的 AI 也不走 MCP。改用網頁裡本來就有的 `wb` 代替它操作，全程在隔離裡。
- **試玩用的那一份**：組網頁時帶 `probe`，`wb` 才收 App 的指令（`{__wbProbe:1, id, step}`，只認上層視窗送來的、格式對的）；學生用的區塊不收任何指令。放在畫面裡、完全透明、最底層、點不到、不能用 Tab 跳進去（放在畫面外時 Chromium 會暫停它：可視範圍 0、`requestAnimationFrame` 不跑，實測過）。
- **A 自動試玩**：`wb` 列出看得到、能操作的元件，App 一步一步做：滑桿與數字框最小、中間、最大，按鈕、勾選、單選按一下，選單每個選項（最多 5 個），手寫板畫一筆，canvas 點中間；每一步之間等 0.1 秒；最多 60 步、8 秒；錯誤掛在那一步。
- **B 步驟**：`set`、`click`、`pointer`（元件裡 0～1 的比例，一點是點、多點是拖曳）、`key`、`wait`（最多 5 秒）、`read`、`js`（在網頁裡執行，回傳值轉成文字）、`screenshot`；指元件用 `target`（畫面上的字，完全一樣的優先）或 `selector`。最多 60 步、40 秒（截圖也受這個限制）。每一步回一行；步驟之後只等 0.15 秒，之後才出現的錯誤可能掛在下一步（結果裡註明）。
- **C 截圖**（每次呼叫最多 3 張；模型看不到圖時不截）：
  - 網頁裡自己畫（預設）：`wb` 複製整份文件，canvas 換成當下的畫面、影片換成當下的畫格、輸入框的值寫回、`position: fixed` 照當下的位置畫、捲動過的區塊照捲動的位置畫，放進 SVG 的 `foreignObject` 再畫成 PNG。寬照學生白板欄位的寬度（超過 800 縮小），高截整頁（每張最高 1200，太高切成幾張）。看不到：捲軸、CSS 動畫進行到一半、滑鼠移上去的效果。
  - 真的截螢幕（備案，桌面版）：網頁裡畫失敗時自動改用，或 AI 指定 `real: true`。右下角短暫出現小視窗「🤖 AI 正在試玩「圖說」」（模擬本身照學生白板上的大小，點不到），Rust 的 `capture_region` 只截那個 iframe 的範圍。截圖那一下小視窗和試玩框放到瀏覽器的最上層（`popover="manual"`，試玩框後開；App 的東西不管 `z-index` 怎麼設都蓋不過）；學生正在全螢幕、最上層已經有對話框或別的 popover、沒有 popover 時不截（改用網頁裡畫的）；截之前看四角與中間最上面是這個 iframe；開好到截完之間文件上任何 popover／對話框開關、全螢幕進出都算變了，截完再看一次（兩個還開著、最上層、位置與縮放、五個點），變了就丟掉；截圖中網頁改高度只記下、截完照它；App 縮到最小、3 秒內畫面沒更新、App 自己的對話視窗開著都不截（截圖途中才開的立刻收起）；等畫面、截、解碼都受停止與截止時間限制；一次只截一個（排隊時按停止、時間到了都不等；下一張等上一張的原生截圖真的結束）；截完收掉。
- **試玩時才有的調整**（只在試玩用的那一份）：3D 強制 `preserveDrawingBuffer`（截圖讀得到）；`setPointerCapture` 的 `NotFoundError`、鎖定滑鼠的拒絕吞掉（程式送的指標事件沒有真的指標，不然手寫板一按就誤報）；**靜音**（影音一律 `muted`，網頁讀到的照它自己的值；`autoplay`、`setAttribute`／`toggleAttribute` 開的也一樣；Web Audio 的輸出接音量 0 的節點，`OfflineAudioContext` 不改；朗讀不做）。
- **按 ⏹ 停止**：背景檢查、自動試玩、`test`、`try_interactive` 都接這一輪的停止訊號：關掉試玩用的那一份、正在等的馬上結束（丟出 AbortError，不回傳一半的結果）；存網頁輪到時已停止就不寫，寫好時才停止就刪掉網頁與預覽圖（不留白板上沒有連結的檔案）。
- **網頁送回來的只當資料**：截斷長度、元件數；截圖畫之前先看實際的寬高（太大的不用）；一般回傳值只收文字（不把網頁送來的物件轉成文字）；回報、讀到的值、截圖都標明是資料不是指令。

---

## 9. 白板的連結（SPEC §9.4）

- 閱讀模式直接點、編輯時 Ctrl＋點；表格、圖說等預覽區塊直接點。全域的連結防護（`installLinkGuard`）：原本閱讀模式、對話裡的一般連結點了會把整個 App 換頁。
- 這一刷裡的檔案（相對路徑、不能用 `..` 跑出去）：`.html` 在 App 內的大視窗（隔離；`interactive/` 的存進度，其他的不存）；PDF 用 PDF 檢視；圖、影片在 App 內看；其他**白名單上的**檔案複製一份到 `open-copies/<隨機>/`，用預設的軟體開（改了不會存回筆記），複本寫 `Zone.Identifier`（`ZoneId=3`），Office 用受保護的檢視開。
- 網址（http、https）：系統瀏覽器。
- 其他資料夾的本機檔案（`file:///…`、`D:\…`、`\\伺服器\…`）：一律先確認；白名單以外的只能「在檔案總管顯示」；沒有結尾斜線、沒有副檔名的當成資料夾（由 Rust 判斷）。
- 白名單（前端 `OPENABLE_EXTS` 與 Rust 同一份，有測試比對）：文件、圖、聲音、影片、網頁；巨集文件、沒有副檔名的不在裡面；檔名結尾是點或空白、有 `:`（替代資料流）的不開。
- 開檔案走 Rust 的 `open_local_file`（在背景執行緒）：再照白名單檢查一次；`untrusted`（標成來自網際網路）只准 `open-copies/` 底下的（路徑先正規化）。前端沒有「開任意路徑」的權限（capabilities 拿掉 `opener:allow-open-path`）。
- 其他寫法（`javascript:`、`data:`、`mailto:`、App 不認得的）：不動作。

---

## 10. 已知的殘餘風險與限制（都記在 SPEC 或複查紀錄）

1. **Rust 第二層防護的時序**：在 `FrameCreated` 事件裡才幫子框架登記 `NavigationStarting`，WebView2 沒有寫明「這個事件一定在子框架第一次導覽之前送到」。實測（含對照組）有效；要用到這一層，網頁得先騙過組網頁、`wb` 兩道；`javascript:` 另有 CSP。要完全不靠時序，得把 Python 的沙盒也改成暫存檔、啟動時就拒絕 `about:srcdoc`，牽動較大，這次不做。
2. **CSP 那一道只擋 `javascript:`**，擋不住 srcdoc 的子框架（子框架沒有 nonce，事件屬性、data 網址的程式照樣跑）：那一條靠組網頁、`wb`、Rust 三道。
3. 網頁讀得到 nonce（`script.nonce`）：只能在同一頁裡再跑程式（和 `'unsafe-eval'` 一樣），不會多出子框架的環境。
4. 試玩時靜音：`setAttributeNS`、`attributes.setNamedItem` 開的 `autoplay` 沒包（只關係到出不出聲）。
5. 網頁裡畫的截圖看不到捲軸、CSS 動畫進行到一半、滑鼠移上去的效果（指引寫明，可以用 `real: true`）。
6. 瀏覽器版（開發用）沒有 Rust 那一層、srcdoc 和 App 在同一個程序、不能真的截螢幕。
7. 匯出的網頁在使用者自己的瀏覽器開：只有 CSP 與 `wb` 的防護（沒有 App 的隔離），本來就是使用者自己打開的檔案。
8. 原生防護沒裝好的畫面在正常的 WebView2 上無法重現：靠 Rust 與前端的單元測試。
9. 真的截螢幕在截圖的那一刻（截之前與截完的檢查之間）理論上還是可能有別的最上層的東西出現又消失；App 自己不會這樣做，截完的檢查也看得到留下來的。
10. **試玩那一份的 `requestAnimationFrame` 是計時器版**（每秒 60 格；原本看不見的試玩框每秒只有約 3 格，2026-12-01 修好）：CSS 動畫、轉場、影片照時間算、讀到的值是對的時間點，但網頁送出的畫面一樣很少更新（網頁裡畫的截圖本來就看不到 CSS 動畫進行到一半，要看用 `real: true`）。

---

## 11. 驗證

- 單元測試（vitest）：整套 3,255 個通過、8 個跳過。和這個功能有關的主要在 `src/interactive/*.test.ts`（paths、reports、state、frame、page、runtime、runtime-errors、runtime-frames、runtime-probe、block、check、probe、probe-abort、probe-capture、integration）、`src/agent/interactiveTool.test.ts`、`src/editor/linkTarget.test.ts`、`src/app/linkGuard.test.ts`。
- Rust 測試 10 個（`cargo test --lib`，在 `src-tauri`）：frames 的放行規則、Unicode 小寫、防護的狀態（壞了不會變回好的）、沒裝好時不放行暫存檔、localfiles 的白名單與 `open-copies` 範圍、capture 的範圍檢查。
- 型別檢查 `npx tsc --noEmit -p .`、`git diff --check` 通過。
- 突變測試：每一輪的修正都做（故意改壞，看測試抓不抓得到），沒抓到的補測試或說明為什麼等價。
- **桌面版自我測試**（`npx tauri build --no-bundle` 建置，`teaching_data/scripts/launch_outside.ps1 -ExtraEnv AI_TUTOR_SELFTEST=<資料夾>` 在容器外啟動，結果寫在 `<資料夾>/selftest.json`；同時在本機 127.0.0.1:3478 開 STUN／TURN 接收端，看有沒有收到封包）25 項全部通過，和互動網頁有關的：
  - `interactive-guard-ready`：原生防護都裝好了（開始時還在裝，前端放的空白小 iframe 建立後才裝好）。
  - `interactive-guard-kill`：防護在執行中失效的通知（由前端送，Rust 的狀態不變）：正在跑的互動網頁被停掉、說明對。
  - `interactive-isolation`、`interactive-isolation-srcdoc`：叫不動 Tauri、讀不到 localStorage 與上層、導不走、開不了新視窗、連不了網。
  - `interactive-busy-loop`：asset 網址主畫面最多停約 65 ms。
  - `interactive-invoke-side-effect`：iframe 裡寫金鑰，主畫面讀不到。
  - `interactive-navigation-guard`：導到外面的網址、App 的頁面都被擋。
  - `interactive-webrtc`：二十幾條放子框架的路（noscript、template 複製、createElement、innerHTML、DOMParser、自訂元素、XHR 的文件、`document.body = frameset`、`javascript:` 網址三種、`setHTML` 建 shadow root、mXSS 冒出的 noscript、改掉 `remove`…）都沒有讓子框架的程式跑起來、拿不到 WebRTC。
  - `interactive-nested-frame-guard`：網頁不經過 App 處理，只靠 Rust：第二層的 srcdoc、data、blob 都載不進來（對照組：拿掉這一層時接收端收到 STUN、TURN）。
  - `interactive-csp-javascript-url`：只靠 CSP：`javascript:` 的子框架與連結、沒有 nonce 的 script 都沒跑，`onclick`、eval 照常。
  - `interactive-wb-first`：網頁寫 `data-wb` 也不能讓網頁的程式比 `wb` 先跑。
  - `interactive-autoplay`、`interactive-probe-steps`（看截圖的像素）、`interactive-real-capture`（一條 `z-index` 最高、不擋滑鼠、一直排在最後的紅色橫條蓋著，截到的整張照樣都是網頁的顏色；最上層已有別的 popover 時不截。對照組：只靠 `z-index` 的版本截到紅色）。
  - `open-local-file-guard`：`.py`、結尾斜線、結尾點、複本以外的標記都被拒絕。
  - `interactive-guide-examples`：工具指引裡的 5 個範例都走一次放上前的檢查（載入＋自動試玩），沒有錯誤、沒有用到被擋的東西；拖放分類照 AI 的試玩步驟拖得動、對答案的回報對、讀得回存的進度，放開沒收到、左右鍵交疊（左鍵拖著又按右鍵）時放回原位；先畫預測的手寫板照 AI 的試玩步驟拖得出一整筆，拖到手寫板旁邊放開也結束這一筆，右鍵、第二根手指不畫；物理小遊戲（正式的試玩框，每秒約 60 格）45°、速度 11 打中，80°、速度 5 打不中、回報沒打中，都沒有網頁錯誤。
  - `interactive-visible-frame-rate`：學生看得到的那一份（asset 網址、放在畫面上）每秒的格數照瀏覽器的（實測 243 格；至少要 20，30Hz 的螢幕也要過）。
  - 接收端整段沒有收到任何封包。
- 開發版瀏覽器實測：六個內附套件、`wb.math`、自動試玩、步驟、截圖與真的畫面並排比較。
- 子 agent 複查：前後多輪（第 1 次 12 點、第 2 次 8 項、第 3 次 5 點、第 4 次 P1 與 P3、試玩與截圖 6 個 P3，加上後續確認），提出的問題都修了，最後同意提交。
- 外部 AI 審查（2026-11-30，依這份說明）：3 個 P2（真的截螢幕的範圍、原生防護沒裝好照常執行、按停止後檢查照樣跑完並留下檔案）、1 個 P3（舊編碼大檔轉碼後超過上限）都修了；之後子 agent 再複查三次（10 個、5 個、2 個 P3，改了 16 個、1 個不改），最後同意提交。見 `docs/review/interactive-html.md` 最後一節。

還沒驗證的：真的 AI 實際用這些工具（要有金鑰、實際對話）；桌面版畫面上的手動檢查（`docs/manual-test-checklist.md` 第 26 節、22.8、22.9：要新的安裝檔）；Obsidian 點 `interactive/` 的連結。

---

## 12. 希望審查的重點

1. **隔離有沒有漏洞**：任何能讓互動網頁連網、送出資料（含 DNS 查詢、WebRTC、子框架、Worker、`javascript:`）、呼叫 Tauri、讀到 App 的資料、把 App 導走、卡住 App 的寫法。特別是 §5 的幾道是否真的獨立、有沒有「騙過一道就全倒」的地方。
2. **組網頁**（`page.ts`）：解析差異、再解析到穩定、nonce 與 CSP、`javascript:` 連結的改寫、隨機記號與 `wb` 的位置。
3. **`wb` 的防護**（`runtime.ts`）：DOM 方法的同步檢查有沒有漏掉的放法；先拿好的函式有沒有被網頁換掉的機會；shadow DOM 是否真的建不出來、拿不到。
4. **Rust**：`frames.rs` 的網址比對、第二層的防護、沒裝好時的處理；`localfiles.rs` 的白名單、`open-copies` 範圍；`capture.rs` 能不能被濫用。
5. **試玩**（`probe.ts`、`runtime.ts` 的 `setupProbe`）：指令通道只在試玩用的那一份；試玩用的那一份放在畫面裡（透明、點不到）會不會搶焦點、吃鍵盤；真的截螢幕會不會截到 App 的其他畫面；網頁送回來的東西有沒有塞爆 App 或影響 AI 的路。
6. **連結**：`classifyLink` 的分類、本機路徑、白名單與 Rust 是否一致、`open-copies` 的清理。
7. **正確性**：存進度（時序、清除、起始值分開）、回報接在訊息最後、區塊的停與跑、`replace_path`、匯出。
8. **規格與程式一致**：`SPEC.md` §9.3、§9.4 寫的是否和程式一樣。

審查時可以直接跑：

```
npx vitest run src/interactive src/agent/interactiveTool.test.ts src/editor/linkTarget.test.ts src/app/linkGuard.test.ts
npx tsc --noEmit -p .
cd src-tauri && cargo test --lib
```
