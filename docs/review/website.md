# 官網（GitHub Pages）複查文件

2026-12-02。SPEC §17.1。給複查的 AI：請檢查下面列的地方，回報問題時寫嚴重度（P1～P3）、檔案與行號、怎麼重現。

## 做了什麼

使用者發布 v1.0.0 之後，要一個簡單的官網：放下載、安裝說明、教學影片，也是商店與 Google OAuth 審核要填的隱私權政策網址（SPEC §17）。

| 檔案 | 內容 |
|---|---|
| `site/index.html` | 一頁式首頁：介紹與 Maieutic 的意思、怎麼學、主要功能、畫面、教學影片、下載與安裝、開始使用前、常見問題、授權與原始碼 |
| `site/privacy/index.html` | 隱私權政策（照 SPEC §16.4） |
| `site/assets/site.css`、`site.js` | 樣式（淺色、深色）；JS 只做 YouTube 影片按了才載入 |
| `site/assets/img/` | 使用者給的 logo、頻道橫幅裁出的梅枝與幾何圖、5 張 App 截圖、2 張 SmartScreen 截圖（只裁對話框），都轉成 WebP（共約 0.7 MB） |
| `.github/workflows/pages.yml` | 推送到 main、改到 `site/` 時發布；也可以手動執行 |
| `src/app/site.test.ts` | 12 個測試（下面；第一輪複查後加了 CSP 那一個） |
| `.claude/launch.json` | 加 `site`：`python -m http.server 4400 --bind 127.0.0.1 --directory site`，給內建瀏覽器預覽 |

使用者的決定（2026-12-02）：

- 放在這個 repo 的 `site/`，不用 `docs/`（裡面有內部文件）。
- 先只做繁體中文。
- 頁面是一頁式首頁加隱私權政策。
- 下載按鈕連到 `/releases/latest`。
- 截圖與影片由使用者提供。
- 風格照使用者給的 logo 與橫幅。
- 隱私權政策照 SPEC §16.4，聯絡只用 GitHub Issues。
- 不用自訂網域。

## 設計重點（請檢查）

1. **網站本身不連第三方**：
   - 沒有分析、追蹤、cookie。
   - 字型用系統字型。
   - YouTube 按了才換成 `youtube-nocookie.com` 的 iframe。
   - 沒有 JavaScript 時，影片是連到 YouTube 的一般連結。
   - 用內建瀏覽器實測：載入、捲到底，所有請求都只到本機（`performance.getEntriesByType('resource')` 只有 localhost）。
2. **不寫版本號**：
   - 下載按鈕連最新版；安裝檔名只寫結尾 `_x64-setup.exe`。
   - SHA-256 的指令用萬用字元 `AI-Tutor-Maieutic_*_x64-setup.exe`。
   - 出新版不用改網站。
3. **隱私權政策的內容要和程式一致**：

   | 項目 | 內容 | 怎麼確認的 |
   |---|---|---|
   | 資料夾 | `%APPDATA%\io.github.tcmdrhsieh.aitutormaieutic`（`data/`） | `src-tauri/src/lib.rs` 的 `app_data_dir`，加上安裝版實際的資料夾 |
   | WebView2 的資料 | `%LOCALAPPDATA%\…\EBWebView` | 安裝版實際的資料夾 |
   | 金鑰 | 認證管理員的名稱是 `api-key.io.github.tcmdrhsieh.aitutormaieutic` 這種格式 | `secrets.rs` 的 `SERVICE`，加上 `cmdkey /list` |
   | PubChem | 只送化合物名稱 | §9.1 |
   | Python | 從 jsDelivr、PyPI 下載 | §12.9 |
   | AI 看影片 | 截圖，或整段影片 | §9.2 |

   - 寫隱私權政策時發現 SPEC §16.4 漏了一項，已補上 §16.4 與使用說明：語音輸入用「瀏覽器內建」（預設）時，錄音由 WebView2 送到微軟的線上語音辨識。
     - 原本寫「通常」，因為沒有實際攔到請求；第一輪複查後改成「會送到」（見下面的表）。
4. **刪除資料的說法**：刪除兩個資料夾、刪除認證管理員裡的項目。沒有寫解除安裝會不會刪資料，因為手動檢查 25.1 還沒確認 NSIS 的選項。
5. **logo**：
   - 網站頁首、頁尾、分頁小圖示用的 logo（墨、青、杏紅、金的雙螺旋）是作者頻道「謝醫師的 AI 實驗室」的。
   - App 的圖示照舊（橘色菱形）。
   - 下載卡片放的是 App 的圖示（`app-icon-192.webp`，從 `src-tauri/icons/icon.png` 轉的），裝完看到的就是它。原本放頻道 logo，自己檢查時改掉。
6. **深色模式**：
   - 裝飾圖的背景是宣紙色，不是透明的。
   - 淺色模式用 `mix-blend-mode: darken` 融進背景。
   - 深色模式用 `filter: invert(1)` 加 `screen`，把墨色變成淺色線條、紙色變成接近黑。
   - `.hero` 要有自己的底色和 `isolation: isolate`，不然混色對不到 body 的背景（傳到 canvas 的背景不參與混色），會出現暗色方塊。實測發現後已修。
7. **SmartScreen 截圖**：只裁對話框。原圖左欄有使用者的個人資料夾名稱，已經裁掉。
8. **App 截圖**：
   - 002 的金鑰欄是遮住的。
   - 003 顯示本機的向量服務網址 `127.0.0.1:1234`。
   - 004 的對話框下方有一行「校稿沒有完成（10 秒沒有回應），先用原本的辨識結果。」（使用者截圖時的狀態，沒有修改圖片）。

## 測試（`src/app/site.test.ts`）

- 有首頁與隱私權政策頁，首頁連得到隱私權政策。
- 每一頁都有語言（`zh-Hant-TW`）、viewport、標題、說明、favicon。
- 站內的連結、圖片（含 `srcset`、`og:image`）都找得到檔案；頁內的錨點有對應的 id。
- 下載按鈕連到 `/releases/latest`，沒有直接連安裝檔。
- 載入時不連第三方：
  - script、img、source 的網址都在站內；
  - 沒有 iframe、embed、object；
  - `<link>` 除了 canonical 都在站內；
  - CSS 沒有 `@import`、外部 `url()`；
  - 沒有 Google Fonts、分析的網址。
- YouTube：JS 用 `youtube-nocookie.com/embed/`；影片連結是 `youtube.com/watch?v=<11 碼>`。
- 圖片都有 alt（裝飾用的寫空字串）、寬、高。
- 網站的檔案裡沒有 email；隱私權政策連到 GitHub Issues。
- 隱私權政策寫到 §16.4、§17.1 列的項目（關鍵字）。
- CSS、JS、HTML 的授權註記。
- 發布設定：
  - main 分支，`paths` 有 `site/**`，有 `workflow_dispatch`；
  - 權限有 `pages: write`、`id-token: write`；
  - `upload-pages-artifact` 的 `path: site`，用 `deploy-pages`。

突變（先備份 `index.html`，每次改一處、跑測試、最後還原並比對內容一樣）：

| 改壞的地方 | 結果 |
|---|---|
| 圖片路徑打錯 | 抓到 |
| 加 Google Fonts 的 stylesheet | 抓到 |
| 頁尾加 email | 抓到 |
| 下載直接連 `.exe` | 抓到 |
| 選單錨點改成不存在的 id | 抓到 |

全套：

- `npm test`：3,277 通過、8 略過（第一輪複查後 3,278）。
- `npm run typecheck`：通過。

## 內建瀏覽器實測

在 1440×900 與手機（375×812）兩種寬度，淺色、深色都看過：

- 沒有水平捲動，主控台沒有錯誤。
- 按影片 ▶ 後在頁面裡播放。原本從使用者給的秒數開始（13 秒、26 秒）；上線後使用者說那是誤傳，改成兩支都從頭播（連結不帶 `t=`、沒有 `data-start`，`site.test.ts` 檢查）。
- 外部連結都打得開：GitHub 隱私聲明 200；兩支影片的 oEmbed 標題是「AI-Tutor-Maieutic 教學影片」「OpenRouter 帳號申請教學」，頻道是「謝醫師的 AI 實驗室」。
- 實測後修的：
  - 眉標與標題擠在同一行。
  - 「AI-Tutor-」與「Maieutic」中間多出空隙。
  - 深色模式的裝飾圖變成暗色方塊。
  - 手機上「64 位元」被拆行、印章被擠到下一行。
  - 隱私權政策的表格在手機上要橫向捲動，改成每列一張小卡。

## 第一輪子 agent 複查（2026-12-02）

結論原本是「不同意」：隱私權政策有兩個 P2 和程式不一致。都已處理。

| 嚴重度 | 問題 | 處理 |
|---|---|---|
| P2 | **網路圖片**：對話、白板閱讀模式、學習檔案裡的 `![](https://…)` 會直接載入。`renderMarkdown` 保留原本的網址，App 主頁面沒有 CSP。隱私權政策卻寫「只在用到下面這些功能時連線」 | 核對程式屬實。隱私權政策加「圖片所在的網站」一列，開頭改成「在下面這些情況會連線」；SPEC §16.4 記下來。**使用者定案：App 不改，網路圖片照常載入**（是功能，一直擋住用起來不順） |
| P2 | **系統語音**：「自動」（預設）會優先挑微軟的線上自然語音（`pickSystemVoice`），不是使用者自己選了才會；送出的是 WebView2，不是 Windows | 政策、SPEC §16.4、§17.1、使用說明照實改寫，也寫了旁白投影片、動畫旁白沒配音時也用系統語音，以及怎麼避開 |
| P3 | 語音輸入寫「通常」 | 改成「會送到」（Edge／WebView2 的 Web Speech 辨識是線上服務） |
| P3 | 「送出什麼」漏寫的項目 | 補上：AI 看影片沒有字幕那一段的聲音、對齊服務收到的旁白聲音與原稿、學習總導師讀所有專案的紀錄、Python 下載的其他時機 |
| P3 | 沒寫到的連線 | 補一列：讀模型清單、測試、🆓 使用免費模型。補一段 WebView2（安裝時下載、更新、SmartScreen，照微軟的隱私權聲明） |
| P3 | 摘要說得太滿（「只送到你自己選的 AI 服務」） | 政策的 description、首頁的隱私卡片與常見問題、SPEC §16.4、使用說明都改成「主要送到…，其他情況見隱私權政策」 |
| P3 | 首屏截圖寫「互動模擬（雙擺）」，其實是動畫（下面是動畫的暫停、重播）；那張右下角還有「校稿沒有完成」的錯誤訊息 | 首屏、og 圖、影片封面改用沒有錯誤訊息的截圖（化學、學習包）。雙擺那張放在「畫面」，說明改成「動畫與公式」 |
| P3 | 影片按鈕的焦點框被 `overflow: hidden` 裁掉；兩個連結的名稱一樣 | 焦點框畫在裡面（`outline-offset: -4px`）；加 `aria-label`，寫上影片標題 |
| P3 | 測試的漏洞：只認雙引號；沒檢查內嵌樣式、`poster`、SVG 的 `use`／`image`、JS 裡的網址；跨頁錨點；`environment` | 都補上。另外每一頁加 CSP 的 meta，也測它 |
| P3 | 文件小處 | 複查文件的指令補 `--bind`。PubChem 統一寫「美國國家醫學圖書館」。首頁「（或免費模型）」改成「免費模型一樣要先連結帳號」。手動檢查清單加「先推送才改 Source 要手動執行一次」 |
| 不改 | 已發布的 Release 說明寫「按『連結 OpenRouter』」，App 是「🔗 一鍵連結 OpenRouter」 | 下一版的 Release 說明再改 |
| 不改 | Google OAuth 審核要在 Search Console 驗證網域，子路徑的網站可能不夠 | SPEC §15.2 已經寫「M4 實作時確認」 |

新加的檢查做了 6 個突變，都抓到：單引號的外部圖片、JS 加一行 `fetch` 連外、內嵌樣式、SVG `<use href>` 連外、跨頁錨點打錯、CSP 加 `unsafe-inline`。

在內建瀏覽器確認加了 CSP 之後：樣式照常，影片照常載入、播放，主控台沒有違規。原本主控台有一則「allow 屬性優先於 allowfullscreen」的警告，拿掉多餘的 `allowFullscreen` 後就沒有了。

## 第二輪子 agent 複查（2026-12-02）

**結論：同意交給使用者。** 隱私權政策逐列對照程式都一致，CSP 不會擋到網站本身與 YouTube 播放。

剩下的 P3 處理如下：

| 問題 | 處理 |
|---|---|
| 旁白投影片沒有音檔時不照設定挑聲音（`SlidesPlayer.tsx` 直接用 `getVoices()` 的第一個），政策卻說「選沒有 Online、Natural 的聲音就能避開」 | 政策、SPEC §16.4、使用說明照實寫；之後出新版可以改用 `pickSystemVoice` |
| 網路圖片不只出現在對話、白板閱讀模式 | 政策與 SPEC 改成「App 顯示的 Markdown 內容」，列出對話、白板（含編輯時的表格）、學習檔案、快速學習的課程簡介、匯出的 PDF |
| 使用說明還寫「通常」 | 改成「會送到」 |
| CSP 測試只比對 `https?://`，`https:`、不寫協定的主機都會通過；沒有檢查 meta 的位置 | 每個指令拆開，每個來源只准 `'self'`、`'none'`（首頁的 frame-src 只准 youtube-nocookie），指令要剛好那 8 個；CSP 的 meta 要在第一個 link、script、style、img 前面 |
| 「使用免費模型」少寫會用金鑰對推薦的模型各送一次「hi」 | 補上 |
| 影片封面的焦點框太淡 | 改成 3px 淺色框，焦點時也套用 hover 的效果（圖片調暗、▶ 放大）。實測用 Tab 鍵移到影片時看得到 |
| 微軟隱私權聲明連到英文版 | 改成 `/zh-tw/`（確認 200） |
| 不改：找標籤的正規式遇到屬性值裡的「>」會截斷；JS 網址的正規式抓不到 IP、localhost；`hasAttr` 可能誤判文字裡的「 style 」 | 執行時有 CSP 擋著，現在的頁面也沒有這些寫法 |
| 不改：YouTube 官方的內嵌寫法是 `allowfullscreen` 屬性 | 現在用 `allow` 的 `fullscreen`，主控台沒有警告，實測可以全螢幕播放 |

CSP 的新檢查做了 3 個突變，都抓到：`img-src` 加 `https:`、加不寫協定的主機、CSP 的 meta 搬到 script 後面。

## 另一個 AI 第一次審查（2026-12-02，`docs/review/site-and-headers-brief.md`）

結論：自架服務的 1.0.1 修正可以提交；官網補完隱私權政策的 P2 再提交。其餘都核對通過：

- 官網的資源與 CSP 對得上。
- 兩支影片都在點擊後才建立 iframe。
- 下載連結指向已有 `.exe` 與 SHA-256 的 Release。

兩個問題我核對程式都屬實，處理如下：

| 嚴重度 | 問題 | 處理 |
|---|---|---|
| P2 | 語意搜尋只寫「要建索引或搜尋的講義與題目文字」。實際上向量服務會收到查詢句與要建索引的文字，Rerank 服務會收到查詢句與候選片段（`src/session/semanticIndex.ts` 第 164 行起）。依搜尋範圍，這些文字還可能包括對話紀錄、附件、白板（`index/` 是附件、對話、白板的向量快取） | 「另外設定的服務」那一列改寫：查詢句、要建索引的文字（講義、題目、影片字幕、對話紀錄、對話附件、白板）、開了 Rerank 時的查詢句與候選片段。SPEC §17.1 同步 |
| P3 | 寫「測試只送很短的文字」，但朗讀的「測試」會把合成的範例聲音送到設定並同意的對齊或語音辨識服務（`src/lib/ttsTest.ts` 第 194～205 行） | 改成「測試用 App 內建的範例。朗讀的『測試』還會把合成的範例聲音送到你設定並同意的對齊或語音辨識服務」。SPEC §17.1 同步 |

`site.test.ts` 的關鍵字檢查加上「查詢句」「候選的片段」「對話紀錄、對話附件、白板」「範例聲音」。手機寬度實測：沒有左右捲動，主控台沒有錯誤。

## 還沒做（要使用者）

- repo 的 Settings → Pages → Source 設成「GitHub Actions」：帳號設定，由使用者按。
- 推送之後到 Actions 頁確認「發布官網」跑完，再照手動檢查清單 27.1～27.6 看上線的網站。
- 用到的 actions 版本（`checkout@v7`、`configure-pages@v6`、`upload-pages-artifact@v5`、`deploy-pages@v5`）是 2026-12-02 從 GitHub API 查到的最新版。還沒在 GitHub 上實際跑過。
