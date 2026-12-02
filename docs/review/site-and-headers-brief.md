# 官網（GitHub Pages）與自架服務連不上（v1.0.1）（給審查的 AI）

這份給另一個 AI 審查用。兩批改動都還沒提交，最後一個提交是 `d5933de`。

- 看改動：`git diff` 加上新檔。
- 新檔：
  - 官網：`site/`、`.github/workflows/pages.yml`、`src/app/site.test.ts`、`docs/review/website.md`
  - 自架服務：`src/agent/requestHeaders.test.ts`、`docs/review/self-hosted-cors.md`
  - 本文件
- 過程紀錄（含兩輪子 agent 複查與處理）：官網看 `docs/review/website.md`，自架服務看 `docs/review/self-hosted-cors.md`。

**請唯讀**：

- 不要改檔、不要 commit。
- 不要執行 Prettier（repo 沒有 Prettier 設定，會改寫整個檔案）。
- 不要啟動 App。
- 要看官網可以用 `python -m http.server 4400 --bind 127.0.0.1 --directory site`，用完關掉。

回報請寫：

- 嚴重度（P1～P3）
- 檔案與行號
- 怎麼重現
- 建議的改法

最後寫「同意」或「不同意」可以提交。

**不用回報**（使用者已定案，或專案約定不修）：

- Markdown 的網路圖片照常載入（App 不擋，隱私權政策寫明）。
- 語音的預設用微軟的線上服務（信任微軟，隱私權政策寫明怎麼避開）。
- 16k、32k 小模型的上下文問題、免費模型每分鐘 20 次的 429。

---

## 1. 背景

App 是 AI 家教（Tauri 2 桌面版、Windows、WebView2，介面繁體中文）。v1.0.0 已在 2026-12-02 發布到 GitHub Release（標籤 `v1.0.0` → `b5e6d14`）。之後同一天做了兩件事：

1. **官網**：使用者要一個簡單的官網，放這些內容：
   - 下載、安裝說明、教學影片；
   - 商店與 Google OAuth 審核要填的隱私權政策網址（SPEC §17）。
2. **自架服務當家教連不上**：使用者把家教的 API 網址換成自架的服務（Tailscale 上的 ninfer，模型 `qwen3.8-27b`，金鑰隨便填），出現「連線失敗：Failed to fetch」。同一台服務當 LLM Rerank 卻可以用。

---

## 2. 官網（SPEC §17.1，第 2603 行起）

### 使用者的決定

| 題目 | 決定 |
|---|---|
| 放哪裡 | 這個 repo 的 `site/`，網址 `https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/`。不用 `docs/`：裡面有內部文件 |
| 語言 | 先只做繁體中文 |
| 頁面 | 一頁式首頁＋隱私權政策（`privacy/`） |
| 下載按鈕 | 連 `/releases/latest`，出新版不用改網站；網站上不寫版本號 |
| 截圖、影片 | 使用者提供：5 張 App 截圖、2 張 SmartScreen 截圖、logo、頻道橫幅、2 支 YouTube 影片 |
| 風格 | 照使用者的 logo 與橫幅（宣紙暖白、墨、青、杏紅、金），深色模式照系統 |
| 隱私權政策 | 照 SPEC §16.4；聯絡只用 GitHub Issues，不放 email |
| 自訂網域 | 先不用 |

### 檔案

| 檔案 | 內容 |
|---|---|
| `site/index.html` | 首頁，依序：介紹與 Maieutic 的意思、怎麼學、主要功能、畫面、教學影片、下載與安裝（含 SmartScreen 的兩張截圖、比對 SHA-256）、開始使用前、常見問題、授權與原始碼 |
| `site/privacy/index.html` | 隱私權政策 |
| `site/assets/site.css` | 樣式；淺色、深色；手機上隱私權政策的表格變成一張一張的小卡 |
| `site/assets/site.js` | 只做一件事：YouTube 影片按了才換成 `youtube-nocookie.com` 的 iframe；沒有 JS 時是連到 YouTube 的一般連結 |
| `site/assets/img/` | 都是 WebP（約 0.7 MB）。App 截圖有 1600、960 兩種寬度；SmartScreen 只裁對話框（原圖左欄有使用者的資料夾名稱）；下載卡片放 App 的圖示，頁首、頁尾放頻道 logo |
| `.github/workflows/pages.yml` | 推送到 main、改到 `site/**` 或這個檔案時發布；也可以手動執行。用的 actions 是 2026-12-02 從 GitHub API 查到的最新版：`checkout@v7`、`configure-pages@v6`、`upload-pages-artifact@v5`、`deploy-pages@v5` |
| `.claude/launch.json` | 加 `site`：給內建瀏覽器預覽 |

### 網站本身的隱私

- **不連第三方**：載入時只連自己。沒有分析、追蹤、cookie、外部字型（用系統字型）。
- **CSP**：每一頁在所有 `link`、`script` 前面放 CSP 的 meta，內容是 `default-src 'self'`。
  - 首頁的 `frame-src` 只准 `https://www.youtube-nocookie.com`，隱私權政策頁 `frame-src 'none'`。
  - 沒有內嵌的 script、style。
- **實測**：用內建瀏覽器載入、捲到底，`performance.getEntriesByType('resource')` 只有本機；按影片 ▶ 後照常播放，主控台沒有錯誤。

### 隱私權政策（請對照程式確認）

「什麼時候會把資料送出去」那張表（`site/privacy/index.html`），每一列都要和程式一致：

| 送到哪裡 | 要對照的程式 |
|---|---|
| 使用者設定的 AI 服務（含總導師讀所有專案、AI 看影片的截圖或整段影片、語音辨識沒另外設時的錄音與影片的聲音） | `src/agent/openrouter.ts`、`src/agent/loop.ts`、`src/lib/settings.ts` 的 `asrUrl`、`videoAsr` |
| 另外設定的服務：語音辨識、校稿、朗讀、對齊、產圖、向量、Rerank | `src/agent/voiceServices.ts`、`src/lib/tts.ts`、`src/narration/words.ts`、`src/agent/semantic.ts`、`src/agent/rerank.ts`、`src/app/figureAi.ts` |
| 微軟的線上語音辨識（語音輸入「瀏覽器內建」，預設） | `src/lib/speech.ts`（`SpeechRecognition`） |
| 微軟的線上語音（系統語音「自動」優先挑 Online、Natural；旁白投影片不照設定，照學習包的語言挑第一個） | `src/lib/tts.ts` 的 `pickSystemVoice`、`src/app/SlidesPlayer.tsx` 第 257 行 |
| 圖片所在的網站（App 顯示的 Markdown 裡的網路圖片） | `src/lib/markdown.ts` 第 175～180 行；`src-tauri/tauri.conf.json` 的 `csp: null` |
| PubChem（只送化合物英文名稱，可以關） | `src/chem/` |
| jsDelivr、PyPI（下載 Python 與套件） | `src/python/` |
| 讀模型清單、測試、🆓 使用免費模型（有同意時對推薦的模型各送一次「hi」） | `src/agent/openrouter.ts`、`src/lib/freeModels.ts`、`src/components/SettingsDialog.tsx` |
| OpenRouter 的授權頁 | `src/lib/openrouterConnect.ts` |

另外幾段也要對照：

- **資料夾**：`%APPDATA%`、`%LOCALAPPDATA%` 底下的 `io.github.tcmdrhsieh.aitutormaieutic`（`src-tauri/src/lib.rs` 的 `app_data_dir`）。
- **金鑰**：存在認證管理員，名稱含識別碼（`src-tauri/src/secrets.rs` 的 `SERVICE`）。
- **其他**：怎麼刪除資料、WebView2、Google 雲端硬碟同步（還沒有）、13 歲以上、網站本身（GitHub Pages、YouTube 按了才載入）。

### 測試（`src/app/site.test.ts`，12 個）

- 有首頁與隱私權政策頁，每一頁都有：
  - 語言、viewport、標題、說明、favicon；
  - CSP，每個來源只准 `'self'`、`'none'`（首頁的 frame-src 只准 youtube-nocookie），而且放在第一個 link、script、style、img 前面。
- 站內的連結與圖片（含 `srcset`、`og:image`）都找得到檔案；頁內、跨頁的錨點都有對應的 id。
- 下載按鈕連 `/releases/latest`，沒有直接連 `.exe`。
- 載入時不連第三方：
  - 除了 `<a>` 與 canonical，每個標籤的網址屬性都在站內（雙引號、單引號、沒引號都認）；
  - 沒有 iframe、embed、object、style 標籤或 style 屬性；
  - CSS 沒有 http；
  - JS 裡的網址只有 youtube-nocookie。
- YouTube 影片連結的格式。
- 圖片都有 alt、寬、高。
- 網站的檔案裡沒有 email；隱私權政策連到 GitHub Issues。
- 隱私權政策寫到 §16.4、§17.1 列的項目（關鍵字）。
- 授權註記（SPDX 兩行）。
- 發布設定：main、`site/**`、`workflow_dispatch`、權限、`environment: github-pages`、`path: site`。

突變 14 個都抓到（`docs/review/website.md` 有列）。

---

## 3. 自架服務連不上（v1.0.1，SPEC 第 89 行、§16.1 第 2509 行「請求的標頭」、§16.4 第 2573 行）

### 原因

- 共用的 `postJson`（`src/agent/openrouter.ts`）原本一律帶 `X-Title: Study TD Whiteboard`。這是給 OpenRouter 看的標頭，名稱還是參考專案的舊名。
- 使用者的服務的 CORS 預檢回 `Access-Control-Allow-Headers: Authorization, Content-Type, X-API-Key, anthropic-version, anthropic-beta, anthropic-user-profile-id`，不准 `X-Title`。瀏覽器預檢不通過，請求根本沒送出，畫面只看到 Failed to fetch。
- Rerank、向量、語音辨識、朗讀都只帶 `Authorization`、`Content-Type`，所以連得上。
- 另外填網址的產圖服務之前就為了同一個原因加了 `bareHeaders`，主要的 AI 服務沒有一起改。
- 怎麼確認的：
  - 用 Node 直接送：模型清單、對話、工具呼叫（含串流）、看圖都正常。Node 不做 CORS，所以測不出問題。
  - 在內建瀏覽器（Chromium）的 App 開發頁面送：帶 `X-Title` → Failed to fetch；不帶 → HTTP 200。

### 修法（使用者定案）

| 項目 | 位置 | 改了什麼 |
|---|---|---|
| 判斷是不是 OpenRouter | `openrouter.ts` 第 84 行 `isOpenRouterUrl` | `new URL(baseUrl).hostname` 是 `openrouter.ai` 或 `*.openrouter.ai`；解析不了回 false |
| 標頭 | 第 93 行 `headers` | 只帶 `Authorization`（有金鑰時）、`Content-Type`。是 OpenRouter、而且沒有 `bareHeaders` 時才多帶 `X-Title: AI-Tutor-Maieutic` |
| 連不上的說明 | 第 104 行 `REDIRECT_HINT`（轉址，照舊）、第 109 行 `SELF_HOSTED_HINT`（新）、第 142 行 | 網址不是 OpenRouter 時才附 `SELF_HOSTED_HINT`：自架的服務也可能是沒有開、連不到，或 CORS 擋下；CORS 要允許 App 的來源（桌面版 `http://tauri.localhost`），以及 `Authorization`、`Content-Type` |
| 版本 | 5 個檔案共 6 處 | 1.0.0 → 1.0.1：`package.json`、`package-lock.json`（開頭兩處）、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json` |
| 測試資料 | 3 個語音的舊測試 | 原本有使用者真實的 Tailscale IP，換成 `100.64.0.10` |

### 測試

`src/agent/requestHeaders.test.ts`（6 個，先寫、確認失敗再改）：

- OpenRouter：含大小寫、結尾斜線、子網域。
- 其他服務：自架、相容服務、長得像 OpenRouter 的網址都只帶兩個標頭。
- 沒有金鑰的服務；`bareHeaders`；網址寫壞了。
- 錯誤說明：自架的有兩句，OpenRouter 只有轉址那句。
- 版本號 6 處都和 `package.json` 一樣。

另外：

- `src/app/imageService.test.ts` 第 267 行：檢查 OpenRouter 的 `X-Title` 值。
- 突變 8 個都抓到（`docs/review/self-hosted-cors.md` 有列）。
- 子 agent 用 Node 的 URL 解析實測過下面這些網址，`isOpenRouterUrl` 的判斷都正確：
  - 帶 port、帶帳密的網址；
  - `openrouter.ai@evil.example` 這類仿冒寫法；
  - IDN 仿冒、全形字、結尾點、前後空白。

---

## 4. 全套結果

- `npm test`：3,284 通過、8 略過。
- `npm run build`（含 typecheck）：通過。
- `git diff --check`：乾淨。
- 跑單一部分：`npx vitest run src/app/site.test.ts src/agent/requestHeaders.test.ts src/app/imageService.test.ts`。

## 5. 請特別看

1. 隱私權政策的每一句是否和程式一致。特別是：
   - 有沒有漏掉會把資料送出去的地方（請 grep `fetch(`、`https://`）；
   - 有沒有說得太滿或太少的句子。
2. 官網載入時是否真的不連第三方；CSP 會不會擋到網站本身或 YouTube 播放。
3. 官網的事實和 SPEC、`docs/release-notes-v1.0.0.md` 一致：
   - 功能；
   - 免費模型的次數；
   - 授權頁預填 5 美元；
   - 安裝在目前使用者；
   - WebView2；
   - 沒有自動更新；
   - 嚴格模式不審互動模擬。
4. GitHub Actions 的寫法。第一次要由使用者到 Settings → Pages 把 Source 設成「GitHub Actions」：如果先推送才設，要手動執行一次。
5. 還有沒有請求會帶多餘的標頭；`isOpenRouterUrl` 有沒有誤判；OpenRouter 還收得到 `X-Title`。
6. 錯誤說明的用詞是否清楚；文件（SPEC、架構導覽第 6 節、使用說明的常見問題、手動檢查清單 2.3e、2.8、27 節）是否一致。
7. 公開的 repo 裡不要出現使用者的私人網址（真實的 Tailscale IP）或 email。
8. 測試有沒有漏洞（會讓真的問題通過的寫法）。

## 6. 還沒做（不是這次審查的範圍）

- 提交、推送、到 Settings → Pages 開啟、看上線的網站（手動檢查清單 27 節）。
- 打包 1.0.1 安裝檔、手動檢查 2.3e、發布 v1.0.1 的 Release（手動檢查清單開頭的安裝檔資訊、27.2 的「現在是 v1.0.0」到時一起改）。
- 已發布的 v1.0.0 Release 說明有兩處要改：
  - 隱私寫「只會送到你自己選的 AI 服務」，說得太滿；
  - 寫「按『連結 OpenRouter』」，App 是「🔗 一鍵連結 OpenRouter」。
  - 下一版的 Release 說明再改。
