# v1.0.1：自架服務當家教連不上（Failed to fetch）複查文件

2026-12-02。SPEC §16.1「請求的標頭」、§16.4、v1.0.1。給複查的 AI：請檢查下面列的地方，回報問題時寫嚴重度（P1～P3）、檔案與行號、怎麼重現。

## 問題

- **現象**：使用者把家教的 API 網址換成自己架的服務（Tailscale 上的 ninfer，模型 `qwen3.8-27b`，金鑰隨便填），對話裡出現「發生錯誤：連線失敗：Failed to fetch。如果這個 API 網址會轉到別的網址……」。同一台服務當 LLM Rerank 可以用。
- **查證**：
  - 用 Node 直接送：`/models`、一般對話、工具呼叫（含串流）、看圖都正常，上下文 135,000。所以服務本身沒問題。
  - 模擬瀏覽器的 CORS 預檢（`Origin: http://tauri.localhost`）：服務回的 `Access-Control-Allow-Headers` 只有 `Authorization, Content-Type, X-API-Key, anthropic-version, anthropic-beta, anthropic-user-profile-id`，沒有 `X-Title`。
  - 在內建瀏覽器（Chromium）的 App 開發頁面裡實際送：帶 `X-Title` 的 → `Failed to fetch`；不帶的 → HTTP 200。
- **原因**：共用的 `postJson`（`src/agent/openrouter.ts` 的 `headers`）一律帶 `X-Title: Study TD Whiteboard`。這是給 OpenRouter 看的標頭，名稱還是參考專案的舊名。服務的 CORS 不准它，瀏覽器預檢不通過，請求根本沒送出。
  - Rerank、向量、語音辨識、朗讀都只帶 `Authorization`、`Content-Type`，所以連得上。
  - 另外填網址的產圖服務之前就為了同一個原因加了 `bareHeaders`（`docs/review/image-animation-settings.md` 第一次複查 P2），但主要的 AI 服務沒有一起改。
  - 錯誤說明只講「網址會轉到別的網址」，自架的使用者看不出是 CORS。

## 修法（使用者定案）

| 項目 | 改了什麼 |
|---|---|
| `X-Title` | 只在網址的主機是 OpenRouter（`openrouter.ai` 或它的子網域，`isOpenRouterUrl`，用 `new URL().hostname` 判斷）時才帶。網址寫壞了（解析不了）就不帶，照常送、讓 fetch 回報。`bareHeaders` 照舊：連 OpenRouter 也不帶 |
| 名稱 | `Study TD Whiteboard` → `AI-Tutor-Maieutic`（OpenRouter 的活動紀錄顯示這個名字） |
| 連不上的說明（`REDIRECT_HINT`） | 加一句：「自架的服務也可能是 CORS 設定擋下：請讓服務允許 App 的來源，以及 Authorization、Content-Type 標頭。」 |
| 版本 | 1.0.0 → 1.0.1，5 個地方一起改：`package.json`、`package-lock.json`（兩處）、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json` |

文件：

- SPEC：v1.0.1 的一段、§16.1「請求的標頭」、§16.1 版本號、§16.4 連不上的說明、§11（產圖服務那一句接到 §16.1）。
- 架構導覽：第 6 節「送到服務的請求不要多帶標頭」。
- 使用說明的常見問題：用自己架的服務出現 Failed to fetch。
- 手動檢查清單：2.3e，以及開頭「這一版要先測的」。

## 測試

新的 `src/agent/requestHeaders.test.ts`，6 個測試，先寫、確認 6 個都失敗再改程式：

- OpenRouter（含大小寫、結尾斜線、子網域 `eu.openrouter.ai`）：剛好是 `Authorization`、`Content-Type`、`X-Title: AI-Tutor-Maieutic`。
- 其他服務：剛好是 `Authorization`、`Content-Type`。測的網址：
  - 自架：Tailscale 位址、`127.0.0.1`；
  - 相容服務：`api.example.com`；
  - 長得像但不是 OpenRouter 的：`openrouter.ai.evil.example`、`notopenrouter.ai`、路徑裡有 `openrouter.ai` 的。
- 沒有金鑰的服務只帶 `Content-Type`；`bareHeaders` 連 OpenRouter 也不帶 `X-Title`。
- 網址寫壞了（沒有 `https://`）不帶 `X-Title`。
- Failed to fetch 的錯誤說明含轉址與 CORS 兩句。
- 版本號 6 處都是 1.0.1。

`src/app/imageService.test.ts`：主要的服務（OpenRouter）的 `X-Title` 從「有就好」改成檢查值是 `AI-Tutor-Maieutic`。

突變（先備份 `openrouter.ts`，每次改一處，最後還原並比對內容一樣），都抓到：

| 改壞的地方 | 抓到的測試數 |
|---|---|
| 一律帶 `X-Title` | 3 |
| 子網域判斷少了點（`endsWith("openrouter.ai")`） | 1 |
| 改成整串網址找子字串 | 2 |
| 不看 `bareHeaders` | 1 |
| 拿掉 CORS 那句 | 1 |
| 名稱改回舊名 | 2 |

全套與建置：

- `npm test`：3,284 通過、8 略過。
- `npm run build`（含 typecheck）：通過。
- `git diff --check`：乾淨。
- 內建瀏覽器（Chromium，`http://localhost:5183`）用 App 修好的 `chatCompletion` 實際送到使用者的服務，回覆「OK.」。

## 子 agent 複查（2026-12-02）

**結論：同意**，沒有 P1、P2。

確認過的部分：

- 其他送到服務的請求（Rerank、向量、語音辨識、朗讀、對齊、模型清單、免費模型、OAuth、Python 下載）都只帶 `Authorization`、`Content-Type`，或什麼都不帶。
- 沒有程式依賴 `X-Title` 一定存在。
- `isOpenRouterUrl` 用 Node 的 URL 解析實測過這些網址，判斷都正確：
  - 帶 port、帶帳密的網址；
  - `openrouter.ai@evil.example`、`#@openrouter.ai` 這類仿冒寫法；
  - IDN 仿冒、全形字、結尾點、前後空白。

P3 的處理：

| 問題 | 處理 |
|---|---|
| 手動檢查清單要測版本時寫「2.1」，「ℹ 關於」其實是 2.8，2.8 也還寫 1.0.0 | 改成 2.3e、2.8（1.0.1）、1.4（覆蓋安裝已發布的 1.0.0）；2.8 的兩處版本改成 1.0.1。清單開頭的安裝檔與提交等打包後再改 |
| 版本測試寫死 1.0.1，下次改版會變成第 6 個要改的地方 | 改成「其他 5 處都等於 `package.json` 的版本」；SPEC、架構導覽註明有這個測試 |
| 說明只說「App 的來源」，沒寫是什麼；也沒提服務沒開、連不到 | 拆成兩個常數：`REDIRECT_HINT`（轉址）與 `SELF_HOSTED_HINT`。`SELF_HOSTED_HINT` 說服務沒開、連不到或 CORS，並寫出 `http://tauri.localhost`，只在網址不是 OpenRouter 時附上。使用說明也寫出來源。測試改成：自架的服務兩句都有，OpenRouter 只有轉址那句；突變「一律附上」「都不附」都抓到 |
| 真實的 Tailscale IP 已經在公開的 repo（`voiceServices.test.ts`、`voiceInput.test.ts`、`voiceSettings.test.ts`，既有問題） | 換成 `100.64.0.10`（git 歷史裡還在；那個位址只有 tailnet 裡連得到，風險低） |
| README「v1.0.0 用的版本」 | 改成「v1.0.0 起用的版本」 |
| 不改：`tts.ts` 的 `isOpenRouter` 等用子字串判斷是不是 OpenRouter，和 `isOpenRouterUrl` 名字很像 | 那些只決定讀哪個路徑、介面怎麼顯示，不影響 CORS；之後要動再統一 |

## 還沒做

- 打包 1.0.1 安裝檔、手動檢查 2.3e、發布 Release：等使用者說。
- 桌面版自我測試沒有跑。這次只改請求的標頭與說明文字，桌面版的 WebView2 和 Chromium 做的是同一套 CORS 檢查。
