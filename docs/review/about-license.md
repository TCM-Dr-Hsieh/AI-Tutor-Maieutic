# 設定的「ℹ 關於」與 1.0.0 版（2026-11-29）

給下一位複查的人：這次改了什麼、為什麼、怎麼驗證的。

## 背景

使用者想在設定頁加一個標籤，放版權、授權這類資訊。查過之後，這不只是好看，也是授權上的要求：

- App 是 GPL-3.0。GPL-3.0 第 5 條 (d)：有互動介面的程式要顯示 Appropriate Legal Notices（版權、不提供保證、可以照這份授權轉送、怎麼看授權全文）。
- 打包進去的 npm、Rust 套件（MIT、BSD、Apache-2.0、ISC 等）要求散佈時附上原作者的版權與授權文字。發安裝檔就是散佈。
- 原本 App 和安裝檔裡都沒有這些資訊，也沒有地方顯示版本。

使用者同意的 6 點（都照建議）：

1. 標籤叫「ℹ 關於」，放在最後。
2. 第三方清單打包時自動產生（不手寫、不裝新工具）。
3. 只列打包進安裝檔的；使用時才下載的（Pyodide、Python 套件）另外一句說明。
4. 授權全文內建在 App 裡（不連網也看得到）。
5. 版本加上提交編號。使用者補充：**不放打包時間**，只放 GitHub 的提交編號。
6. 放 AI 產生內容的兩句說明。

使用者另外交代：

- 授權的版權寫上「© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)」（原本 `LICENSE` 是 GPL 原文，沒有版權行）。
- 版本改成 1.0.0：程式和相關檔案改好、推送之後，使用者要 release v1.0.0。

## 改了什麼

### 設定頁

- `src/components/SettingsDialog.tsx`：第 8 個標籤 `about`（「ℹ 關於」）。切到這個標籤才掛上 `AboutSettings`：沒看就不讀清單（其他標籤照舊一直掛著，因為它們有要保留的狀態）。
- `src/components/AboutSettings.tsx`（新）：
  - 版本 `__APP_VERSION__`（package.json）、提交 `__APP_COMMIT__`（git 短編號，點了用系統瀏覽器開 GitHub 的那個提交；不在 git 裡就不顯示）。
  - 版權 `COPYRIGHT`、原始碼與回報問題（`openExternal`，開不了時在下面顯示錯誤）。
  - 📜 授權：GPL-3.0 的白話說明（轉送時不論有沒有修改都要讓對方取得原始碼）、在法律允許的範圍內不提供任何保證、作者也不負損害賠償責任（第 15、16 條）、「看完整授權條款（英文）」展開才 `import("../../LICENSE?raw")`（讀不到時說明，不會一直「載入中」）、名稱與圖示不在授權內、學習包格式與 skill 是 MIT。
  - 測試用的 props：`version`、`commit`、`loadLicense`（預設是 define 的常數與內建的 LICENSE）。
  - 🤖 AI 產生的內容：兩句（和第一次使用的同意視窗一致）。
  - 📦 第三方開源套件：讀 `${BASE_URL}third-party-licenses.json`；分網頁介面（JavaScript）、桌面程式（Rust）（空的那一組不顯示），每個套件 `<details>` 展開才畫全文（幾百個套件）；沒有版本的（Rust 標準函式庫）名稱後面直接接授權；搜尋名稱或授權。
  - 連結按鈕：`title="用瀏覽器開啟"`，後面加「↗」（CSS）；開不了時的錯誤 `role="alert"`。讀不到時：開發模式說「開發模式沒有這份清單（打包時才產生）」（開發伺服器找不到檔案時回傳首頁 HTML，`json()` 失敗），打包後說「讀不到第三方套件清單」。
- `src/app/app.css`：`.about`、`.link-btn`（看起來像連結的按鈕）、`.about-license-text`（全文的捲動框，等寬字、長字串斷行）等。套件清單本身不另外設捲動框（只有設定頁與全文兩層捲動）。

### 打包時產生清單

- `scripts/thirdPartyLicenses.ts`（新），格式在 `src/lib/thirdPartyLicenses.ts`（新）：
  - `packageDirOf`：模組編號 → 最內層 node_modules 的套件資料夾（scoped 兩層；去掉 `\0` 與查詢字串）。最內層沒有 package.json（套件自己打包進去的副本，例如 `ketcher-core/dist/node_modules/…`）就往外層找所屬的套件。
  - `collectNpm`：讀 package.json 的名稱、版本、授權（`license` 字串、舊的 `{ type }`、`licenses` 陣列），與 LICENSE、LICENCE、COPYING、COPYRIGHT、NOTICE、UNLICENSE 開頭的檔案（程式檔除外，例如 cytoscape 的 `license-update.mjs`）；`\0vite/…` 的虛擬模組算 vite；`always`（rolldown：它的執行時期輔助程式碼會放進輸出，但不在模組編號裡）；`extraDirs`（pdf.js 的 cmaps、standard_fonts、wasm 有自己的授權檔，這些檔案會被 `pdfjsAssets` 複製進 dist）。
  - `collectCargo`：`cargo metadata` 的相依圖，從主程式沿著一般相依（kind 是 null）走；build、dev 相依不走；proc-macro 和它用到的套件不列（只在編譯時執行）。再用 `cargo tree -e normal,no-proc-macro --target <平台>` 的結果篩一次（`parseCargoTree`）：metadata 的相依圖把 build 用到的 feature 合併進來，會多出 html5ever、selectors 這類只在編譯時用的。`license_file` 有寫、但檔名不是常見名稱的也讀進來。
  - `applyManual`：套件沒有附授權檔時，從 `scripts/licenses`（`manifest.json` 對照，npm、Rust 分兩組，`Object.hasOwn` 查表；可以改寫顯示的授權名稱）補上；另外補 Microsoft WebView2 SDK（`webview2-com-sys` 有列入時）與 Rust 標準函式庫（有 Rust 套件時）。manifest 寫的檔案不存在就讓打包失敗；補完還是沒有全文的套件、manifest 裡這次沒用到的項目（沒有 Rust 套件時不檢查 Rust 那組）列在打包的警告裡。
  - `buildLicenseList`：相同的全文只存一份（texts 陣列，套件記索引）。
  - `thirdPartyLicenses()`：`main` 掛在 plugins（`apply: "build"`，在 `generateBundle` 輸出），`worker()` 掛在 `worker.plugins`（worker 另外打包、先於主程式的 `generateBundle`，用到的模組記下來一起算）。只有打包桌面版（`TAURI_ENV_PLATFORM` 有值）才跑 cargo、列 Rust 套件，讀不到就讓打包失敗；只打包網頁版不跑 cargo（網頁版沒有 Rust 程式）。cargo 的參數在 `cargoMetadataArgs`、`cargoTreeArgs`（`--locked`、平台）。`main.api.options` 給測試檢查 vite.config.ts 傳的設定。
- `scripts/licenses/`（新）：`manifest.json`、各套件補的版權聲明（每個檔案開頭寫出處）、`README.md`。來源：
  - 套件自己的檔案：seedrandom 的 README、javascript-natural-sort 與 intersection-observer 與 ketcher 原始碼開頭的註解、alloc-stdlib 同一個 repository 的 alloc-no-stdlib 附的 LICENSE。
  - Rust 工具鏈：`rust-std.txt`（COPYRIGHT-library.html 開頭的說明與「In-tree files」；外部 crate 的聲明約 1.5 MB，沒有收錄，檔案裡寫明在哪裡）、`Apache-2.0.txt`、`MIT-terms.txt`、`ISC-terms.txt`（MIT、ISC 的條文，範本的版權行拿掉）。
  - 上游網頁（2026-11-29 讀）：Microsoft WebView2 SDK（NuGet Microsoft.Web.WebView2 1.0.4370.26 的授權頁）、webview2-rs、RDKit 的 license.txt、W3C Software and Document License 2015、ketcher 的 NOTICE。
  - element-closest-polyfill：套件與上游都沒有授權全文、也沒有版權聲明，照實寫明，附 ISC 條文（package.json 標 ISC）。javascript-natural-sort：只有原始碼開頭一句「Released under MIT license」，附 MIT 條文。intersection-observer：顯示的授權改寫成「W3C-20150513（package.json 寫 Apache-2.0）」。
- `vite.config.ts`：掛上外掛（`manifestPath`、`targetTriple`＝`TAURI_ENV_TARGET_TRIPLE`、`desktop`＝有 `TAURI_ENV_PLATFORM`、`manualDir`＝`scripts/licenses`；import 寫 `.ts` 副檔名，Vite 之後的設定載入方式需要）；`define` 的 `__APP_VERSION__`、`__APP_COMMIT__`（`git rev-parse --short=7 HEAD`）。`src/vite-env.d.ts` 宣告這兩個常數。

### 版權與版本

- `LICENSE`：最上面加「Copyright (C) 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)」一行，下面的 GPL 原文不動（GPL 原文不能改；GitHub 的授權偵測會略過開頭的版權行）。
- `skills/ai-tutor-skill/LICENSE`（MIT）：版權行加上全名。
- `README.md` 的授權段、`package.json` 的 author、`src-tauri/Cargo.toml` 的 authors、`tauri.conf.json` 的 copyright：都寫成「TCM-Dr-Hsieh (Hong-Wen Hsieh)」。
- 版本 0.1.0 → 1.0.0：`package.json`、`package-lock.json`（兩處）、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`。安裝檔名會變成 `AI-Tutor-Maieutic_1.0.0_x64-setup.exe`。學習包 skill 的 `generator.version`（0.1.0）是 skill 自己的版本，沒改。

### 文件

SPEC §16.1（「ℹ 關於」的內容、清單怎麼產生、版本號在哪 5 個地方）、`docs/user-guide.md` 的設定、`docs/architecture.md`（`scripts/`、8 個標籤、加套件與改版本號怎麼做、打包會跑 cargo metadata）、手動檢查清單（2.1 標籤、2.8 新增、開頭的版本與安裝檔）。

## 驗證

- 先寫測試、確認失敗再改：
  - `src/lib/thirdPartyLicenses.test.ts`（19 個）：模組編號對應、npm 的讀法與排序（程式檔不當授權）、授權欄位的舊寫法、pdf.js 的子資料夾、vite 與 rolldown、外層套件、這個專案實際的 KaTeX；Rust 的相依圖（build、dev、proc-macro、`license_file`）與 cargo tree 篩選、cargo 的參數；手動補的授權（只補沒有的、npm 與 Rust 分開、改寫授權名稱、constructor 這種名字、when、網頁版不加 Rust 的、沒用到的項目、檔案不存在就失敗、repo 裡的 manifest 檔案都在而且沒有範本的佔位字）；全文去重；搜尋；Vite 外掛（主程式加 worker、只在打包時、網頁版不跑 cargo、桌面版讀不到就失敗、沒有全文與沒用到的項目的警告）；`vite.config.ts` 真的掛上外掛與 define、環境變數接到外掛。
  - `src/components/aboutSettings.test.ts`（12 個）：版本、提交與連結（`title`）、版權全名、沒有打包時間；沒有提交編號；預設用 define 的提交編號（沒有 git 時跳過）；開不了瀏覽器的 `role="alert"`；授權說明（第 6、15、16 條）與全文（第一行是版權）；全文讀不到；AI 的兩句；清單的分組、數量、展開才畫全文、沒附全文的說明、搜尋；網頁版不顯示空的 Rust 組、沒有版本的名稱；Pyodide 的說明；打包後讀不到或格式不對；開發模式（404 與首頁 HTML）。
  - `src/components/settingsTabs.test.ts`：8 個標籤、End 鍵到「關於」、8 個 tabpanel。
- 全套：2,831 個通過、8 個跳過；型別檢查、`git diff --check` 通過。
- 突變測試：第一輪 34 個全部抓到（第一次漏了「不去掉查詢字串」，補了查詢字串裡含路徑的案例）；第 1 輪複查後的修改再 24 個、第 2 輪複查後的修改再 5 個，全部抓到。
- 實際打包（設 `TAURI_ENV_PLATFORM`、`TAURI_ENV_TARGET_TRIPLE` 模擬桌面版）：
  - npm 255 個、Rust 146 個（144 個 crate，加上 Microsoft WebView2 SDK、Rust 標準函式庫；沒有 syn 這類 proc-macro、html5ever 這類只在編譯時用的、gtk 這類別的平台的）；全文去重後 270 份；JSON 約 820 KB（安裝檔裡壓縮）。
  - 沒有附授權全文的套件：0 個；manifest 沒有沒用到的項目（打包沒有警告）。範本的佔位字只剩 pdf.js 附的 Liberation 字型授權（GPL 附錄的原文）。Vite 設定載入的警告（import 沒寫副檔名）也沒有了。
  - 授權都和 GPL-3.0 相容：MIT、Apache-2.0、BSD、ISC、MPL-2.0、Unicode-3.0、Zlib 等；elkjs 是「EPL-2.0 OR GPL-3.0-or-later」（可以選 GPL），jszip 是「MIT OR GPL-3.0-or-later」。
- 瀏覽器（`vite preview` 打包結果）：版本 1.0.0、提交、版權、連結；展開完整授權條款；清單 255、146 個；搜尋 tauri、webview2；展開 tauri 的 Apache 全文；375 寬也放得下；沒有主控台錯誤。

## 沒做的、要注意的

- 提交編號是打包當下的 HEAD：要先提交再打包，安裝檔顯示的才是 release 的那個提交。有沒提交的修改時不加標記（使用者要求只放提交編號；打包前都會先提交）。
- GitHub repository 要公開：「原始碼」「回報問題」、提交編號的連結，以及 GPL 要讓對方取得原始碼，都靠它。使用者確認已經公開（2026-11-29）。
- 安裝程式本身（NSIS、Tauri 的安裝輔助 DLL）只在安裝時執行，不列。

## 複查紀錄

### 子 agent 第 1 輪

沒有 P1。另外實際打包比對過：`getModuleIds`、實際輸出的模組與 dist 的資源檔都有算到；版本號 5 個地方都改了。

| # | 問題 | 處理 |
|---|---|---|
| P2-1 | 12 個套件沒有附授權檔，只列名稱與授權（MIT、BSD、ISC 要附版權聲明） | 修：`scripts/licenses` 補上（來源見上），補完還沒有的打包時警告 |
| P2-2 | `webview2-com-sys` 靜態連結 Microsoft WebView2 SDK 的 WebView2LoaderStatic，沒有列 | 修：extra 加一項（NuGet 授權頁的原文） |
| P3-1 | Rust 多列 43 個只在編譯時用的（metadata 合併 feature） | 修：再用 cargo tree 篩 |
| P3-2 | npm 多列 17 個整個被 tree-shake 掉的 | 多列不影響；SPEC 改寫成「打包工具讀到的模組」 |
| P3-3 | `license-update.mjs` 被當成授權 | 修：程式、資料檔的副檔名不算 |
| P3-4 | 最內層資料夾沒有 package.json 時漏掉 | 修：往外層找所屬的套件 |
| P3-5 | Rust 標準函式庫、安裝程式元件沒有列 | 修：加 Rust 標準函式庫；安裝程式只在安裝時執行，不列（寫在 SPEC） |
| P3-6 | 「轉送修改過的版本時才要提供原始碼」會誤導；第 16 條是責任限制 | 修：照建議改寫 |
| P3-7 | 只打包網頁版時列出所有平台的 crate | 修：網頁版不跑 cargo |
| P3-8 | 有沒提交的修改時，提交編號會誤導；`--short=7` 可能更長 | 不修標記（使用者要求只放提交編號，打包前先提交）；測試改成 7 碼以上 |
| P3-9 | 測試依賴 git、沒測到的地方（沒有提交編號、cargo 參數、環境變數、打包後的「讀不到」、格式錯的 JSON） | 修：都補上測試 |
| P3-10 | vite.config.ts 的 import 沒寫副檔名，Vite 會警告 | 修：寫 `.ts` |
| P3-11 | 授權全文讀不到時一直「載入中」 | 修：顯示讀不到與替代的地方 |
| P3-12 | 錯誤沒有 `role="alert"`、連結沒提示開瀏覽器、三層捲動 | 修：都改 |
| P3-13 | 發布前 GitHub repository 要公開 | 告訴使用者；使用者確認已經公開，SPEC §2、§17 跟著改 |

### 子 agent 第 2 輪

第 1 輪的問題都修好了；沒有 P1、P2，**同意提交**。另外對照過 scripts/licenses 每個檔案的出處（本機檔案逐字相同、上游網頁相符），144 個 crate 和 cargo tree 完全一致。剩下的 P3 也順手修了：

| # | 問題 | 處理 |
|---|---|---|
| P3-1 | `rust-std.txt` 最後一句指到沒收錄的內容 | 加上「In-tree files」一段；開頭寫明外部 crate 的聲明約 1.5 MB 沒收錄、在哪裡 |
| P3-2 | `MIT.txt` 有範本的佔位字 | 改成 `MIT-terms.txt`（拿掉範本的版權行）；測試檢查 scripts/licenses 沒有佔位字 |
| P3-3 | javascript-natural-sort、element-closest-polyfill 沒有附授權條文本身 | 各附 MIT、ISC 條文 |
| P3-4 | ketcher 上游的 NOTICE 沒附 | 加進 ketcher.txt（上游網頁的原文） |
| P3-5 | intersection-observer 顯示 Apache-2.0，全文是 W3C | manifest 可以改寫顯示的授權名稱 |
| P3-6 | npm、Rust 共用一張表；查表會碰到原型；沒用到的項目不提醒 | 分兩組、`Object.hasOwn`、沒用到的項目打包時提醒 |
| P3-7 | 箭頭和連結黏在一起；seedrandom.txt 沒寫出處；文件幾處沒跟上 | 箭頭用 margin 隔開；補出處；更新數字、cargo tree、README 的警告說明 |

## SPEC 與使用說明的檢查（2026-11-29，使用者要求）

對照程式檢查這幾輪（11-27 的 token 上限之後：模型清單、語速、家教放 PDF、拖放、附件視窗、形狀預覽、「ℹ 關於」）改過的 SPEC 段落，以及總導師回答「怎麼使用」時讀的 `docs/user-guide.md`（打包進 App，`src/mentor/guideText.ts`，依「## 」分章）。

- SPEC：這幾輪的段落和程式一致。補了兩處：§4.2 的程式碼分層加上 `scripts/`；§2 決策表的授權列寫上版權人，並指到「ℹ 關於」。§2、§17 原本寫「GitHub 開發期間私人」：使用者確認 repo 已經公開，改成公開；§17 的第三方套件改成指到「ℹ 關於」的清單。
- 使用說明：數字都和程式一致（快速學習的課程簡介 30,000 字、PDF 100 MB、附件 30 MB、影片 500 MB 與 MP4／WebM／M4V、AI 看影片 20 MB、復原 500 步、一次放 PDF 20 頁的提醒、休息提醒 15～120 分鐘、語速 0.75～2×、免費模式的次數、嚴格模式最多重寫 2 次、評分配分、橡皮擦小中大）。修正與補充：
  - 紅筆：原本寫「改過之後記號會標成『已修改』」，實際是白板上的記號不再顯示、移到白板工具列「🖍 紅筆」清單的「已修改」；略過的在「已略過」，可以恢復。
  - 新增兩章：「對話框：附件、語音與朗讀」（📎 附件的種類與上限、HEIC、點開附件、🎤 語音輸入、📋 複製與 🔊 朗讀、口試中的限制）、「Python 資料分析」。原本總導師被問到這些功能時，說明裡找不到。
  - 白板：加「📄 插入 PDF」的四種方式；設定：加 8 個標籤的列表。

## 另一個 AI 複查（2026-11-29）

結論：可以提交。逐項確認過：

- 第三方授權：模擬 Windows 打包，npm 255 項、Rust 146 項，每項都有授權文字；相關的 51 個測試與 `git diff --check` 通過。
- SPEC、複查文件、git 的 `origin`、App「關於」都指向同一個 repository；公開狀態照使用者的確認。
- 教學影片：兩支都有 SRT，字幕時間都在片長內；`teaching_data/` 被 `.gitignore` 排除，索引與歷史都沒有追蹤。

發布前要使用者自己做的（不是程式的問題）：

- 隱私權政策頁（SPEC §17 的 GitHub Pages 網址）：repo 裡還沒有這個頁面的原始檔，App 裡也沒有連到它；上架 Microsoft Store、Google Play 時才需要，發布 GitHub 的 v1.0.0 不受影響。要用時在 GitHub Pages 設定發布來源、確認打得開。
- 發布安裝檔時附上對應版本的原始碼（GPL-3.0 §6(d)）：在 GitHub 用 `v1.0.0` 標籤建立 Release、上傳安裝檔，GitHub 會自動附上那個標籤的原始碼壓縮檔（只有標籤的快照，第三方套件見下一節）。

## 另一個 AI 第 2 次複查（2026-11-29）

結論：可以提交；兩點都同意並處理：

| # | 問題 | 處理 |
|---|---|---|
| P2 | GitHub 自動附的原始碼壓縮檔只有標籤的快照。打包結果有 elkjs 0.12.1 的轉譯程式（EPL-2.0 OR GPL-3.0-or-later；`elk-worker.js` 是用 GWT 從 ELK 的 Java 程式產生的），快照裡沒有 ELK 的原始碼與轉譯腳本 | 確認：elkjs 的 README 寫明 `elk-worker.js` 由 ELK 的 Java 程式經 GWT 產生、建置要 ELK 的 repository。另外清單裡的 option-ext 0.2.0（Rust）是 MPL-2.0，MPL §3.2 也要求告訴對方怎麼取得原始碼。「ℹ 關於」的清單下面、README 的授權段加上：npm、crates.io 照 lock 檔的版本取得；elkjs 連到 kieler/elkjs、eclipse/elk。下面準備了 Release 的說明 |
| P3 | Google Play 的隱私權政策要在 App 內讀得到；Microsoft Store 在 Partner Center 填網址 | 寫進 SPEC §17（上架 Android 前再做；這次發布 GitHub 的 v1.0.0 不受影響） |

其他：dompurify（MPL-2.0 OR Apache-2.0）、jszip（MIT OR GPL-3.0-or-later）照授權選寬鬆的那個。（第 3 次複查訂正：原本這裡寫「不用另外提供原始碼」不對。本程式是 GPL-3.0，散佈安裝檔時對應原始碼涵蓋打包進去的所有程式庫，不管它們自己的授權；見下一節。）

（這一版的 Release 說明被第 3 次複查取代，見下一節。）

## 另一個 AI 第 3 次複查（2026-11-29）

結論：程式可以提交；上一輪的 P2 還沒結案，同意並處理：

| # | 問題 | 處理 |
|---|---|---|
| P2 | Release 說明漏列預先編譯元件的原始碼：安裝檔裡有 ELK 的轉譯程式、RDKit 與 Indigo 的 wasm，照 lock 檔從 npm 拿到的是編譯產物。GPL 的對應原始碼涵蓋組合作品用到的程式庫與建置腳本，打包進去的 MIT、Apache 元件也要檢查 | 同意。另外找到 openchemlib（GWT 從 Java 的 OpenChemLib 轉譯）與 pdf.js 的 4 個 wasm（JBIG2、OpenJPEG、QCMS、QuickJS，各自在 mozilla 的 pdf.js.* repository 建置）也是同一類。改成每個套件都附原始碼連結（npm：repository＋npm 上這一版；Rust：docs.rs 上這一版＋repository）；5 組預先編譯的元件照 manifest 的 `sources`（「名稱@版本」）連到對應版本的上游；README 新增「隨附元件的原始碼」表，測試檢查和 manifest 一樣；Rust 標準函式庫連到對應工具鏈版本的 `library/`。上游的發布頁（elkjs 0.12.1、ELK v0.12.1、RDKit Release_2026_09_1、Indigo indigo-1.46.0、openchemlib-js v9.25.2、pdf.js v6.5.438 與 `external/` 的 README）2026-11-29 讀過，都存在 |
| 文件第 159 行 | 「選寬鬆的授權就不用另外提供原始碼」不對 | 訂正 |

驗證：相關測試 41 個、全套通過；新的突變 17 個全部抓到；模擬桌面版打包沒有警告，每個套件都有原始碼連結（只有 Microsoft WebView2 SDK 沒有，它只有二進位檔），連結都是 http(s) 網址。

沒有做的：Microsoft WebView2 SDK 的 WebView2LoaderStatic 只有二進位檔（Microsoft 的 BSD 式授權允許散佈），沒有原始碼可以給。它是讓程式在 Windows 的 WebView2 上執行的載入器；是不是算 GPL 的「系統程式庫」由使用者判斷，這裡只照實列出。

### 發布 v1.0.0 時的 Release 說明（被第 4 次複查取代，見下一節）

> （舊版）**原始碼**：本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.0 的原始碼**（不含第三方套件），建置方式見 README。安裝檔裡轉譯或預先編譯的元件（elkjs、openchemlib、RDKit、Indigo、pdf.js 的 wasm），對應版本的上游原始碼與建置方式列在 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.0/README.md#隨附元件的原始碼 。其他第三方套件照原始碼裡的 `package-lock.json`、`src-tauri/Cargo.lock` 的版本，每個套件的原始碼連結與授權全文在 App 的「設定 → ℹ 關於」，展開那個套件就看得到。

## 另一個 AI 第 4 次複查（2026-11-29）

| # | 問題 | 處理 |
|---|---|---|
| P2 | 部分原始碼連結沒有鎖到實際建置的版本：pdf.js 附的 4 個 wasm 連到建置 repository 的首頁（上游的建置說明只寫 `git clone`）；Ketcher 連到首頁，其實有 `v3.18.0` 標籤 | 同意。Ketcher 改成 v3.18.0 的發布頁。查了 pdf.js 的提交紀錄（2026-11-29）：JBIG2 的 wasm 是 pdfium bb1f9f71 的建置（pdf.js c3a2798 ↔ pdf.js.jbig2 15f6f93），10-13 改用 wasm2js 產生 fallback（d11108f），連到 d11108f；OpenJPEG 2026-10-01 的 13eaf13 是 OpenJPEG 8314119b，但 10 月 13～15 日又重新建置，pdf.js 沒寫用哪個 commit；QCMS 的提交都沒寫上游 commit。這兩個連到建置 repository 的提交紀錄，README 照實寫明。QuickJS（PDF 內嵌腳本的沙盒）App 沒用到：不再複製進安裝檔，授權檔也不列 |
| P2 | 完整的原始碼指引要放在安裝檔的下載頁，不能讓人先安裝才在「ℹ 關於」找 | 同意。打包時另外產生 `dist/third-party-sources.md`（每個套件一列：名稱、版本、授權、原始碼連結），和 `third-party-licenses.json`、安裝檔一起放在 Release；Release 說明改寫（下面） |
| WebView2 載入器 | Windows 的 MSVC 建置把 WebView2 SDK 的載入器靜態連進 App；Runtime 是 Windows 附的、SDK 授權允許散佈，還不足以確認符合 GPL-3.0 §1 的「系統程式庫」；建議先不要依賴這個例外發布 | 同意這個判斷。要使用者決定怎麼處理（見下面「待使用者決定」） |

驗證：相關測試 43 個、全套通過；新的突變 8 個全部抓到；模擬桌面版打包：`pdfjs/wasm/` 沒有 QuickJS，`third-party-sources.md` 約 54 KB，沒有警告。

### WebView2 載入器（與 pdf.js 對不到 commit 的 wasm）：使用者決定用 §7 額外許可（2026-11-29）

WebView2LoaderStatic 只有二進位檔，pdf.js 的 OpenJPEG、QCMS 也對不到確切的建置 commit，這幾個元件的「對應原始碼」沒辦法完整提供。可行的做法：

1. 在 LICENSE 加上 GPL-3.0 §7 的「額外許可」（建議）：版權人（使用者）允許本程式和這幾個元件結合後散佈，不必提供它們的原始碼。本程式的 GPL 程式碼目前只有使用者寫的（elkjs 可以選 EPL-2.0、jszip 選 MIT），所以可以這樣做；之後收外部貢獻時，CLA 要涵蓋這個許可。
2. 換掉 Microsoft 的載入器、移除這幾個 wasm：要改 Tauri／wry 的底層，PDF 裡的 JPEG 2000、JBIG2 圖片會看不到，發布要延後。
3. 照現在這樣發布、依賴「系統程式庫」的例外：不建議（另一個 AI 也不建議）。

### 發布 v1.0.0 時的 Release 說明（被額外許可那一節取代，見最後）

從 `v1.0.0` 標籤那個提交打包安裝檔。Release 上傳三個檔案：安裝檔、打包後 `dist/` 裡的 `third-party-sources.md` 與 `third-party-licenses.json`。說明加上：

> **原始碼**：本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.0 的原始碼**（不含第三方套件），建置方式見 README。安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**（授權全文在 **third-party-licenses.json**）。轉譯或預先編譯的元件（elkjs、openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.0/README.md#隨附元件的原始碼 。

## GPL-3.0 第 7 條的額外許可（2026-11-29，使用者選了第 1 個做法）

- `LICENSE-EXCEPTION.md`（新）：照自由軟體基金會的「額外許可」範本寫（英文為準，附中文說明）。允許本程式（或修改過的版本）和這幾個元件結合後散佈，不必提供它們的原始碼：
  1. Microsoft WebView2 SDK 的載入器（WebView2LoaderStatic.lib 或 WebView2Loader.dll）。
  2. pdf.js 附的預先編譯圖片解碼器：JBIG2、OpenJPEG、qcms（jbig2.wasm、openjpeg.wasm、qcms_bg.wasm 與兩個 `*_nowasm_fallback.js`）。
  - 這幾個元件自己的授權照樣要遵守；作品其他部分的原始碼照 GPL 提供；只適用於版權人擁有著作權的部分，不改變第三方程式碼的授權；轉送時可以拿掉（§7 允許）。
- `LICENSE`：版權那一行下面加一行指到 `LICENSE-EXCEPTION.md`，GPL 原文不動（GitHub 的授權偵測只看原文）。
- 「ℹ 關於」：授權那一區一句白話說明，「看額外許可全文」展開才載入（內建在 App 裡）。Release 的 `third-party-sources.md` 開頭也寫。
- README、SPEC §2／§16.1／§17（CLA 要涵蓋這個許可）、使用說明、手動檢查清單 2.8、`scripts/licenses/README.md` 都更新。
- 測試：`LICENSE` 開頭指到它、GPL 原文不動、它寫了這幾個元件；「ℹ 關於」顯示說明、展開看得到全文；`third-party-sources.md` 提到它。

### 發布 v1.0.0 時的 Release 說明（被第 5 次複查取代，見最後）

從 `v1.0.0` 標籤那個提交打包安裝檔。Release 上傳三個檔案：安裝檔、打包後 `dist/` 裡的 `third-party-sources.md` 與 `third-party-licenses.json`。說明加上：

> **原始碼**：本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.0 的原始碼**（不含第三方套件），建置方式見 README。安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**（授權全文在 **third-party-licenses.json**）。轉譯或預先編譯的元件（elkjs、openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.0/README.md#隨附元件的原始碼 。Microsoft WebView2 SDK 的載入器與 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

## 另一個 AI 第 5 次複查（2026-11-29）

上一輪的修正都驗證到了（Ketcher v3.18.0、QuickJS 不在打包產物裡、`third-party-sources.md` 與 App 內的額外許可全文）。兩個 P2，使用者決定怎麼處理：

| # | 問題 | 處理 |
|---|---|---|
| P2 | 「elkjs 改選 EPL-2.0 就可以」不成立：elkjs 和 Mermaid 的 ELK 排版程式在同一個 JavaScript bundle；EPL-2.0 和 GPL 相容要靠 GPL 次級授權，選 GPL 的話本專案的 §7 許可也只涵蓋版權人自己的部分。要保留 ELK 得先確認整個組合的散佈依據，或先不打包 ELK | 使用者選「不打包 ELK」。查證：Mermaid 只在圖表指定 ELK 排版時才動態載入 elkjs（`layout: elk`、`flowchart-elk` 等），App 平常的圖用預設排版。`vite.config.ts` 把 elkjs 換成空殼（`src/lib/elkStub.ts`）；`fixMermaid` 先把 ELK 排版改成預設的 dagre，圖照樣畫得出來（順便修了 frontmatter 開頭的心智圖不會修括號）。manifest、README、「ℹ 關於」、Release 說明拿掉 elkjs；架構導覽寫明不要加第三方的 GPL 程式碼 |
| P2 | 適用的原始檔沒有額外許可的註記（GPL-3.0 §7：加了額外條款，要在相關的原始檔寫明或註明到哪裡找） | 使用者選「所有程式原始檔」：src、scripts 的程式（不含測試）、`src-tauri/src` 的 Rust、`vite.config.ts` 共 307 個檔案，開頭兩行 `// SPDX-License-Identifier: GPL-3.0-only`、`// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md`。`src/app/licenseHeaders.test.ts` 檢查（新加的檔案沒寫就失敗）；架構導覽的「加一個原始檔」寫明 |

驗證：全套測試、型別檢查、`cargo check`（Rust 檔開頭加註解後照樣編譯）都通過；突變測試與模擬打包見下面。

### 發布 v1.0.0 時的 Release 說明（使用者貼到 GitHub Release）

從 `v1.0.0` 標籤那個提交打包安裝檔。Release 上傳三個檔案：安裝檔、打包後 `dist/` 裡的 `third-party-sources.md` 與 `third-party-licenses.json`。說明加上：

> **原始碼**：本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.0 的原始碼**（不含第三方套件），建置方式見 README。安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**（授權全文在 **third-party-licenses.json**）。轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.0/README.md#隨附元件的原始碼 。Microsoft WebView2 SDK 的載入器與 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 訂正：Mermaid 12 的預設排版就是 ELK（瀏覽器實測）

上面寫「Mermaid 只在圖表指定 ELK 排版時才動態載入 elkjs，App 平常的圖用預設排版」是錯的。在開發模式實際畫圖：把 elkjs 換成空殼後，連一般的 `flowchart TD` 也畫不出來。查 Mermaid 12.3.0 的預設設定，最上層與狀態圖都是 `layout: "elk"`，也就是 App 原本所有的流程圖、狀態圖都是 ELK 排的。

處理：`lib/markdown.ts` 初始化 Mermaid 時改成傳統的 dagre（`layout: "dagre"`、`state: { layout: "dagre" }`）。實測一般流程圖、`flowchart-elk`、frontmatter 指定 ELK、狀態圖、心智圖都畫得出來。代價是流程圖、狀態圖的排版和之前不同（dagre 是 Mermaid 過去多年的預設）。測試：`src/lib/mermaidInit.test.ts`（初始化帶 dagre；Mermaid 的預設設定裡 `layout: "elk"` 只有這兩處，改版時提醒再確認）。使用者當初的決定是照錯的前提做的，已告知、請使用者確認。

## 另一個 AI 第 6 次複查（2026-11-29）

結論：Dagre 適合 v1.0.0（用實際的 Mermaid 算繪程式確認一般流程圖、`flowchart-elk`、一般 YAML 設定的流程圖、狀態圖都畫得出來；Windows 目標的前端建置排除了 elkjs，npm 254 個）。使用者確認 v1.0.0 用 Dagre。3 個 P3 與 1 個既有的問題，都同意並修了：

| # | 問題 | 處理 |
|---|---|---|
| P3 | ELK 設定的轉換會漏改（YAML 行尾的註解、`config: { layout: elk }`、跨行的 init 指令），也會改到圖裡的文字（心智圖裡叫 `layout: elk` 的節點變成 `layout: dagre`） | 只改設定區：frontmatter 的 YAML、`%%{ }%%` 指令（可以跨行）裡的 `layout`／`defaultRenderer`，原本的引號保留；`flowchart-elk` 只改圖表第一行（跳過 frontmatter、指令、註解）。測試加上這幾種寫法與「圖裡的文字不動」 |
| P3 | 心智圖也換了預設排版：原本載入 CoSE Bilkent，現在是 Dagre（全域的 layout 蓋過了心智圖自己的預設） | 查 Mermaid：心智圖只在使用者沒指定排版時用 CoSE Bilkent，而 `initialize` 的設定算「使用者指定」。改成在 `initialize` 之後用 `mermaidAPI.updateSiteConfig` 改站台的預設值。瀏覽器實測心智圖照舊是放射狀，流程圖、狀態圖用 Dagre |
| P3 | 授權註記的掃描少了 4 個檔案：`src-tauri/build.rs`、`index.html`、兩份 CSS | 補上（CSS 用 `/* */`，`index.html` 寫在 `<!doctype html>` 後面），測試一起掃 |
| 既有 | Markdown 匯出在 YAML 設定前插入一行 Mermaid 指令，原本能預覽的圖解析失敗，匯出時只剩原始碼 | 新的 `mermaidWithDirective`：有 frontmatter 時把指令加在它後面；`src/export/render.ts` 改用它 |

驗證：全套 2,850 個以上的測試、型別檢查、`cargo check` 通過；突變測試 12 個全部抓到（第一次漏了「`{` 後面沒空格」，補了案例）；瀏覽器實測心智圖、一般流程圖、三種 ELK 寫法、狀態圖、有 frontmatter 的匯出都畫得出來。

## 另一個 AI 第 7 次複查（2026-11-29）

上一輪的四項修正都重驗通過（流程圖、狀態圖用 Dagre，心智圖載入 CoSE Bilkent，帶 YAML 設定的圖能匯出；311 個原始檔都有註記；前端產物排除了 elkjs）。兩個 P3，都在 YAML 設定，同意並修了：

| # | 問題 | 處理 |
|---|---|---|
| P3 | 標題裡的文字（`title: "Compare layout: elk, and Dagre"`）在預覽、匯出時被改成 dagre；真正的 `layout` 設定把 `elk` 寫在下一行時反而漏改、報錯 | 不再用正規表示式比對整段 YAML：用 `yaml` 套件解析 frontmatter，只看 `config` 本身與各圖表的設定裡的 `layout`／`defaultRenderer`，值是 elk（或 elk.xxx）才改，用解析器給的位置只改那幾個字（引號、註解、縮排、行數不變；YAML 寫錯就不動；值只是含有 elk 的不動） |
| P3 | 多行標題（`title: |`）裡有縮排的 `---` 被當成設定的結尾：預覽正常、匯出只剩原始碼 | frontmatter 的頭尾改成照 Mermaid 的 matchFrontMatter：結尾要和開頭同樣的縮排、後面只能有空白而且要換行、最早在開頭後面第二行；開頭後面有空白行時照 Mermaid 選開頭的位置。ELK 的轉換、心智圖的括號修正、匯出加的指令都用這個判斷 |

驗證：新測試先確認失敗再改；突變測試 10 個全部抓到（第一次漏了 2 個邊界情況：`---` 緊接 `---`、開頭後面有空白行的選法，以及值只是含有 elk，補了案例）；全套測試、型別檢查通過；瀏覽器實測標題含「layout: elk」的圖（預覽與匯出，標題照原樣）、`elk` 寫在下一行、多行標題裡有縮排 `---` 的圖（預覽與匯出）都畫得出來。

## 另一個 AI 第 8 次複查（2026-11-29）

上一輪的兩個 P3 都重驗通過。這輪 3 個低頻的 P3，都同意並修了（好修）：

| # | 問題 | 處理 |
|---|---|---|
| P3 | YAML 標題裡的指令範例（`%%{init: {"layout": "elk"}}%%`）在預覽、匯出時被改成 dagre：指令的取代掃過整張圖 | 指令只看 frontmatter 結束之後（和 Mermaid 一樣：先拿掉 frontmatter 再找指令）；找圖表第一行時也一樣 |
| P3 | `layout: |- # formerly elk` 下一行寫 `elk`：改到註解、值還是 elk，圖畫不出來（解析器給的範圍包含這一行的註解） | 多行的值（`|`、`>`）從範圍裡的第一個換行之後才找值 |
| P3 | 全形空格縮排的設定：預覽正常、匯出失敗（結尾判定只認半形空格與 Tab，指令又插到設定前面） | 縮排改成「換行以外的任何空白」（和 Mermaid 的 `/\s/` 一樣） |

驗證：新測試先確認失敗再改（全形空格那個測試原本寫錯：YAML 內層的縮排要用半形空格，改正）；突變測試 3 個全部抓到；全套測試、型別檢查通過；瀏覽器實測這 3 種圖的預覽與匯出都畫得出來，標題裡的指令範例照原樣。

另外：跑突變測試時 Windows 兩次在寫檔時回報「Invalid argument」（檔案暫時被鎖住），一次讓 `src/lib/markdown.ts` 停在突變的狀態；已經從備份還原並比對確認，之後的還原改成失敗時重試。

## 另一個 AI 第 9 次複查（2026-11-29）：通過

上一輪的三項修正都通過，可以收尾。用實際的 Mermaid 算繪與 Markdown 匯出入口重驗：

- 同一張圖裡，標題中的指令範例保留 elk，真正的排版指令改成 Dagre。
- `|-` 與 `>-` 兩種多行設定都只改值，`# formerly elk` 註解照原樣。
- 全形空格縮排、不換行空格縮排的圖，預覽都成功，Markdown 匯出也確實產生 SVG。
- 2,856 個測試通過、8 個跳過；型別檢查、`cargo check`、`git diff --check` 通過；`markdown.ts` 檢查前後的 SHA-256 一致；Windows 目標的前端建置確認排除 elkjs。

還沒驗證的：成品安裝檔（打包後在桌面版實測「ℹ 關於」、流程圖與心智圖、匯出）。
