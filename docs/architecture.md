# 架構導覽（維護用）

給之後維護這個專案的人（包括換一個 AI 協作）的快速地圖：每個資料夾在做什麼、核心流程從哪裡開始讀、常見的修改怎麼做、容易踩的坑。

- 詳細的規格與每個決定的來由在 [SPEC.md](../SPEC.md)：§4 技術架構、§12 Agent、§15 儲存、§16 AI 服務與隱私。
- 每次修改的原因與複查紀錄在 [docs/review/](review/)。
- 這份只講「怎麼找到東西」，不重複規格。

## 1. 一張圖看懂

```
┌──────────────────────── Tauri 2 視窗（Windows：WebView2）────────────────────────┐
│ React 19 + TypeScript（src/）                                                      │
│                                                                                    │
│  左欄（專案樹）──► 主畫面：封面／講義／影片／一刷（白板＋AI 對話）／總導師／快速學習       │
│                                  │                                                 │
│                    白板 editor/ ◄┼► AI 家教 agent/（迴圈、工具、prompt）               │
│                                  │        │                                        │
│                    資料 session/ ◄┘        └► AI 服務（openrouter.ts，直接從裝置呼叫）  │
│                        │                                                           │
│                    儲存 storage/（存檔佇列、垃圾桶）                                    │
└────────────────────────┼───────────────────────────────────────────────────────────┘
                         ▼
   Rust（src-tauri/）：檔案、Windows 認證管理員（金鑰）、OAuth 回呼、PDF、互動網頁的導覽防護與截螢幕、開本機檔案、自我測試
```

- **沒有自己的伺服器**：所有 AI 請求從使用者的裝置直接送到 OpenRouter（或使用者填的服務），資料存在本機。
- **瀏覽器開發模式**（`npm run dev`）與桌面版共用同一套前端程式，但下面幾件事走不同的路。實機驗收時要用桌面版測：

| 項目 | 桌面版 | 瀏覽器開發模式 |
|---|---|---|
| 儲存 | 實際檔案（`storage/tauri.ts`） | OPFS（`storage/opfs.ts`），目錄結構相同 |
| 金鑰 | Windows 認證管理員（`lib/secrets.ts` → Rust `secrets.rs`） | 跟著設定存在 localStorage |
| 一鍵連結 OpenRouter | 本機回呼網址 `http://localhost:<隨機埠>/callback`，由 Rust 的 `oauth_*` 指令接住（`lib/openrouterConnect.ts` 的 `connectDesktop`） | 授權頁導回這一頁，`App.tsx` 啟動時呼叫 `finishBrowserConnect` 完成 |
| PDF 匯出 | WebView2 PrintToPdf 直接存檔（Rust 的 `print_to_pdf`），失敗時改開系統列印視窗（`export/print.ts`） | 系統列印視窗（`window.print()`） |
| 關窗存檔 | 攔住關窗，等補存完成才關（`app/closeGuard.ts` 的 `guardClose`）；存檔失敗或逾時，問使用者要不要直接關閉 | 頁面隱藏或離開時存（`visibilitychange`、`pagehide`；`SessionView`、`MentorView`、`ChapterHome` 各自掛） |
| 自我測試 | 環境變數 `AI_TUTOR_SELFTEST`（§7） | 沒有 |
| 拖放檔案 | 網頁的拖放事件（`tauri.conf.json` 的視窗要設 `"dragDropEnabled": false`，Tauri 預設會在 Windows 上接走拖放，網頁收不到） | 網頁的拖放事件 |

## 2. 資料夾

資料夾的完整對照見 SPEC §4.2。最常碰到的幾個：

| 資料夾 | 做什麼 | 先看哪個檔 |
|---|---|---|
| `src/app/` | 版面、各畫面、存檔與刪除的流程 | `App.tsx`（最上層狀態、設定、對話框）、`SessionView.tsx`（一刷） |
| `src/agent/` | AI 呼叫、Agent 迴圈、工具、prompt | `loop.ts`、`tools.ts`、`openrouter.ts` |
| `src/editor/` | 白板（CodeMirror 6） | `board.ts`（`BoardController`）、`livePreview.ts` |
| `src/session/` | 一刷的資料：筆記、對話、紅筆、口試、評分、語意搜尋索引 | `attempts.ts`、`vfsMounts.ts` |
| `src/storage/` | 檔案介面與存檔佇列 | `fs.ts`（`FileStore`）、`saveQueue.ts` |
| `src/lib/` | 設定、金鑰、朗讀、外觀等共用 | `settings.ts`、`secrets.ts` |
| `src/components/` | 設定頁與各種視窗 | `SettingsDialog.tsx`、`Whiteboard.tsx` |
| `src/figure/` | 繪圖 DSL、圖檔格式、圖案視窗、動畫 | `dsl.ts`、`svgFile.ts`、`FigureEditor.tsx` |
| `src/interactive/` | 白板裡的互動網頁（第 3.7 節） | `page.ts`、`runtime.ts`、`block.ts`、`probe.ts` |
| `src-tauri/src/` | Rust：金鑰、OAuth、PDF、互動網頁的導覽防護（`frames.rs`）與截螢幕（`capture.rs`）、開本機檔案（`localfiles.rs`）、自我測試 | `lib.rs`（指令註冊）、`secrets.rs` |
| `skills/ai-tutor-skill/` | 產生學習包的 skill（Python，MIT） | `SKILL.md` |
| `scripts/` | 用真的模型跑的 smoke 測試；打包時產生第三方授權清單 | `thirdPartyLicenses.ts` |
| `site/` | 官網（GitHub Pages，SPEC §17.1）：首頁、隱私權政策；推送到 main 時由 `.github/workflows/pages.yml` 發布 | `index.html`、`privacy/index.html`、`assets/site.css` |

測試和程式放在一起（`xxx.test.ts`），用 vitest；要畫面或 DOM 的測試在檔案第一行寫 `// @vitest-environment jsdom`。

## 3. 核心流程：從哪裡開始讀

### 3.1 App 啟動

1. `src/main.tsx`：先套用外觀（避免閃一下），再掛上 `App`（外面包 `AppErrorBoundary`）。
2. `src/app/App.tsx`：
   - 讀設定：`loadSettingsWithKey()`（`lib/secrets.ts`；桌面版從認證管理員讀金鑰）。
   - 讀專案清單，畫左欄（`AppSidebar`、`ProjectTree`）。
   - 照選到的節點畫主畫面：`ProjectView`、`SessionView`、`MentorView`、`QuickView`。
   - 建立 `ai: AiAccess`：每次要呼叫 AI 前用 `connect()` 確認同意、拿到當下的設定與連線。

### 3.2 一刷（白板＋AI 家教）：`src/app/SessionView.tsx`

- **打開**：`session/attempts.ts` 的 `openAttemptAt`（照這一刷的資料夾路徑；學習包的一刷、快速學習的筆記、總導師都用）讀 `note.md`、`chat.json`、`history.json` 等；壞掉的檔案先備份再救（`writeBackup`）。
- **白板**：`editor/board.ts` 的 `BoardController` 包 CodeMirror。每一行記是誰寫的；每次 AI 的修改是一個 diff 點，可以復原。
- **存檔**：`saveAttemptAt`，排進 `storage/saveQueue.ts` 的 `enqueueSave`，同一個資料夾的寫入依序進行。關窗前 `app/saveEverything.ts` 等所有存檔完成。
- **送出訊息** → `agent/loop.ts` 的 `runAgentTurn(opts)`：
  - 系統提示：`agent/sessionPrompt.ts` 的 `buildSystemPrompt`（教學筆記、經典題目、快速學習各有模組），送出前用 `systemFor` 把佔位符（例如每輪上限）換成設定的數字。
  - 工具清單：`agent/tools.ts` 的 `toolsForMode(mode, opts)`。
  - 每一步：模型回工具呼叫 → `executeTool(name, args, host, turn)` → 結果放回對話。`host` 是 `SessionView` 裡的 `makeHost`（`WhiteboardHost`），工具透過它改白板、存圖、產圖、看影片、跑 Python。
  - 上下文太大時：`agent/context.ts` 修剪舊的工具結果，`agent/summarize.ts` 把舊對話摘要。
  - 圖、影片被拒時（SPEC §12.6）：`agent/openrouter.ts` 的 `chatCompletion` 拿掉、換成一句說明重送；錯誤訊息明確說不支援（`cannotSee`）、而且回覆正常才記住這個網址＋模型（`rejectedMedia`；太大、太多只拿掉這一次），回傳 `mediaDropped`、`mediaRefused`；`runAgentTurn` 的 `noteDropped` 讓這一輪之後不再附工具的圖、不再直接送影片。沒有圖就沒意義的請求（PDF 轉寫、重新標註、看圖寫 prompt）用 `{ media: "required" }`，被拒時丟出 `MediaRejectedError`。
  - 直接看影片：`session/videoView.ts` 一次最多 60 秒；比較長的用 `figure/videoClip.ts` 的 `recordClip`（MediaRecorder）錄下那一段：開始播放之後才錄，播放卡住（比那一段慢 2 秒以上）時丟出錯誤、改用截圖。
  - 學生剛放上白板的圖：`agent/boardImages.ts`（`lastTurnTime` 找上一輪的時間、`newBoardImages` 挑圖、`renderBoardImages` 轉成圖片），`SessionView`、`MentorView` 交給 `runAgentTurn` 的 `boardImages`，附在這一輪的訊息。
  - 模型支援原生工具呼叫時用原生的，不支援時用 JSON 協定（`runNative`／`runJson`）。

### 3.3 AI 請求：各服務的送出入口與取消方式

各服務有各自的送出入口，不是全部經過同一個函式。共同的規則：
- 送出內容的請求一律不跟隨重新導向（`redirect: "error"`）。
- 正式送出學習資料、對話、錄音的請求：外部服務要先同意。
  - 例外：設定頁的「測試連線」「測試校稿」「測試 Rerank」只送內建的範例句（不是學習資料），直接呼叫同一個送出函式，不檢查同意。
- 撤回同意或換了服務：之後的請求不送，送到一半的不採用（能中止的就中止）。

| 服務 | 送出入口 | 取消、停止的方式 |
|---|---|---|
| 主要的 AI 服務：家教、各角色、總導師、走主服務的語音辨識、走主服務的產圖 | `agent/openrouter.ts` 的 `postJson`：`chatCompletion`、`generateImage`、`transcribeAudio`。429、5xx 自動重試 | `LlmConfig.signal`：按停止時中止。`guard`：送出前（每次重試也是）、結果要用之前（`ensureActive`）檢查；撤回同意、換網址或金鑰就丟出錯誤。由 `App.tsx` 的 `connect` 給。<br>**走主服務的語音辨識**另外接 `voiceGuard` 的語音辨識版本與中止訊號：撤回同意時，送到一半的請求立刻中止（`attach/browser.ts` 的 `transcribeWav`） |
| 產圖（主服務或另外填網址的服務都一樣） | 走 `postJson`；另外的服務把連線換成它的網址與金鑰（`app/figureAi.ts` 的 `imageConnection`） | 主連線的 `guard`，**一律**再加 `whileImagesAllowed`：產圖設定（`imageTarget`：網址、金鑰、格式、模型、同意）改過就不送、不用 |
| 自訂語音辨識、LLM 校稿 | `agent/voiceServices.ts` 的 `httpTranscribe`、`httpProofread` | `attach/voiceGuard.ts`：每種服務一個「設定版本」，給 `allowed()`（送出前檢查）與 `signal`（設定改了立刻中止送到一半的請求） |
| 朗讀 | `lib/tts.ts` 的 `fetchSpeech` | 同上（`voiceGuard` 的朗讀版本） |
| 動畫旁白的逐字時間（對齊、語音辨識） | `narration/words.ts` 的 `requestAlignment`、`requestAsrWords` | 同上（對齊、語音辨識版本） |
| 向量服務 | `agent/semantic.ts` 的 `httpEmbed` | `session/indexJobs.ts`：設定版本，`allowed()` 加上 `AbortSignal.any` 合併的中止訊號 |
| LLM Rerank | `agent/rerank.ts` 的 `httpRerankScore` | 同上（Rerank 另外一個版本） |
| 讀模型清單、聲音清單（不帶內容的 GET） | 各模組的 `listXxx`（例如 `listChatModels`（家教與各角色）、`listImageModels`、`listSpeechModels`、`listRerankModels`） | 不用同意；換了網址或金鑰，畫面上的清單就不顯示（`useModelList` 的 source） |

新增一個會送資料出去的服務：比照這張表，選一種「設定版本」機制接上（語音類放 `voiceGuard`，其他可以參考 `indexJobs`），並寫測試確認撤回同意時送到一半的請求會停。

**回應長度**：`chatCompletion` 不要自己寫 `max_tokens`。沒寫的話，它照連線設定裡的「每次回應最多幾個 token」送（`LlmConfig.maxTokens`，由 `connect` 給；照模型清單的上下文長度與輸出上限收小，見 `context.ts` 的 `outputTokens`；沒查過的模型先查一次 `GET /models`，同時送出的等同一次查詢，連不上時下一次再查），回應被截斷時丟出說明。只有設定頁的「測試連線」指定 1。送出前也照這次請求的大小收小（`roomForOutput`）。另外填網址的 LLM 校稿（`httpProofread`）、LLM Rerank 不送 `max_tokens`（用服務的預設；校稿送大的上限，vLLM 遇到上下文小的模型會拒絕）；校稿被截斷時不採用。測試的假 API 要回應 `GET /models`（回空的清單就好），不然它會用掉排好的第一個回應。

### 3.4 AI 讀資料：虛擬檔案系統

- `agent/vfs.ts`：AI 用 `list`、`read`、`search` 讀東西，路徑像 `/course/...`、`/this/attachments/...`。
- `session/vfsMounts.ts`：決定掛哪些東西（學習包、這一刷的附件、別刷的內容……）和權限（參考答案不給看）。
- 語意搜尋：`agent/semantic.ts`（切段、雜湊、向量）、`session/semanticIndex.ts`（索引與查詢；重建索引共用 `buildIndex`、`indexStatusOf`）、`quick/searchIndex.ts`（快速學習整章的段落：家教的 `/chapter` 與總導師的 `/quick/<章節名>` 兩種看法）、`session/indexJobs.ts`（背景工作，key 是專案 id 或 `quickIndexKey`）、`app/IndexPanel.tsx`（專案封面頁、章節主頁共用的區塊）、`agent/rerank.ts`（LLM Rerank）。

### 3.5 圖與動畫

- **AI 畫精確的圖**：`figure/dsl.ts`（JSON spec → SVG）。`FIGURE_DSL_GUIDE` 是給 AI 的寫法說明，放在 `draw_figure` 的工具說明裡。
- **圖檔**：SVG，裡面藏 metadata（spec、來源、prompt 歷史），格式在 `figure/svgFile.ts`。
- **SVG 片段**：`figure/svgFragment.ts`（繪圖 DSL 的 `type: "svg"`：檢查、id 前綴；SPEC §11.7）。
- **動畫**：`figure/animate.ts`；某個時間的靜態樣子照輸出的 SMIL 取樣（`figure/svgAt.ts`、`figure/smil.ts`，含 `<animateTransform>`）；白板上內嵌播放在 `figure/animPlayer.ts`；旁白與對話在 `narration/`（合成、對齊、播放）。
- **AI 產圖、美化、微調**：`app/figureAi.ts`。寫 prompt 用上面的 AI 服務；產圖走設定的產圖服務。
- **人用的圖案視窗**：`figure/FigureEditor.tsx`（Fabric.js）。

### 3.6 設定與金鑰

- `lib/settings.ts`：
  - `Settings` 型別、`DEFAULT_SETTINGS`；
  - 各種取值函式（例如 `maxSteps`、`roundLimits`、`imageService`），**數值一律經過它們收進範圍，不直接讀**。
- `components/SettingsDialog.tsx`：設定視窗，有 8 個標籤，各區在 `ImageSettings`、`VoiceSettings`、`SemanticSettings` 等元件裡；最後一個「ℹ 關於」是 `AboutSettings`（版本、版權、授權、第三方套件清單）。
- **金鑰**（`lib/secrets.ts`）：
  - 桌面版存在 Windows 認證管理員，連它屬於的網址一起存（`KEY_PAIRS`），讀回來網址對不上就不用。
  - 認證管理員允許的名稱清單在 `src-tauri/src/secrets.rs` 的 `ALLOWED`。
- **金鑰跟著網址**：換了服務網址就清掉那個服務的金鑰。
  - 各服務的網址欄：`changeServiceUrl`。
  - 上面的 AI 服務的網址：`withBaseUrl`（手動改、一鍵連結、還原預設模型都用它）。

### 3.7 白板裡的互動網頁、白板的連結

互動網頁（SPEC §9.3）是 AI 或學生放上白板的單一 HTML，在隔離的 iframe 裡跑：

- **組網頁**：`interactive/page.ts` 的 `assemblePage`：加 CSP（不能連網、只認這一次的 nonce）、內附套件的 import map（套件的文字由 `libs.ts` 用到才載入；打包時由 `scripts/interactiveLibs.ts` 包成文字）、拿掉子框架（`stripLeaky`）、改寫 `javascript:` 連結（`rewriteJsLink`），最前面放 `wb` 小模組。
- **`wb` 小模組**：`interactive/runtime.ts` 的 `interactiveRuntime`，在網頁裡、網頁的程式之前執行：滑桿、按鈕、手寫板、回報、存進度、起始值、防護（擋子框架、shadow DOM）、連結點了不開只說明；試玩那一份（`boot.probe`）另外有試玩執行器（`setupProbe`：模擬指標事件、讀值、截圖、計時器版的 `requestAnimationFrame`）。
- **iframe 與訊息**：`interactive/frame.ts`（`mountFrame`、`dispatchFrameMessage`：網頁送來的一律當成不可信的資料）。桌面版用 asset 網址載入（另一個程序）；Rust 的 `frames.rs` 擋下 iframe 自己導到別的地方、子框架，防護裝不上就不執行（`interactive_guard`；前端在 `platform/frameGuard.ts` 問）。真的截螢幕：Rust 的 `capture.rs`，前端 `platform/capture.ts`。
- **白板的區塊**：`interactive/block.ts` 的 `buildInteractiveBlock`（載入、同時最多 4 個、大視窗、底下的說明、存進度 `state.ts`）。
- **AI**：`agent/tools.ts` 的 `make_interactive`、`try_interactive`；放上前的檢查 `interactive/check.ts`，試玩 `interactive/probe.ts`（`runAutoplay`、`runProbeSteps`）；給 AI 的指引 `agent/guides/interactive.md`。
- **白板的連結**（SPEC §9.4）：`editor/linkTarget.ts`（`classifyLink` 決定開到哪裡；`linkAtCol` 是編輯時 Ctrl＋點；`boardLinkPath` 把 AI 讀檔用的 `/this/…` 當成這一刷的檔案，點連結和匯出共用），開檔案走 Rust 的 `open_local_file`（前端 `platform/openLocal.ts`）；整個 App 的連結防護在 `app/linkGuard.ts`。

## 4. 常見的修改怎麼做

| 要做的事 | 改哪裡 |
|---|---|
| **加一個設定** | `lib/settings.ts`：`Settings` 加欄位、`DEFAULT_SETTINGS` 給預設，需要的話加一個取值函式收進範圍。<br>設定頁：對應的元件。<br>SPEC §16.1 的設定頁說明。<br>是**金鑰**的話另外：`secrets.ts` 的 `KEY_PAIRS`、`secrets.rs` 的 `ALLOWED`，以及 `saveSettings` 不寫進設定的那一行。 |
| **加一個 AI 工具** | `agent/tools.ts`：`TOOL_DEFS` 加定義；`toolsForMode` 決定哪些模式提供；`runTool` 裡的 `case` 實作。<br>要改白板或存檔的，透過 `WhiteboardHost` 加方法，再在 `SessionView` 的 `makeHost` 實作。<br>**會改白板的工具要做兩個判斷**：<br>**一、要不要計次**（會改白板就要）：兩端都要接，漏掉一端，「一步一步」「教我下一段」每輪最多改白板 2 次（`MAX_STEP_EDITS`）的限制就會失效：<br>　① `executeTool` 裡的 `modifies`：事前檢查；<br>　② `runTool` 裡用 `countEdit(...)` 包住結果：成功、而且真的改了白板（`modified`）才計數。<br>　同一個 `modifies` 也決定「同一步前面已經改過白板，這個呼叫不執行」（行號是舊的；`TurnState.boardChangedInStep`，v1.0.2）。回傳的 `modified` 要照實寫，loop 靠它知道這一步改過白板。<br>　**例外：同一輪重裁剛放上的那張圖**（`insert_image_region` 帶 `replace_path`，`recropThisTurn`）兩端都不算：用滿兩次之後還能重裁，另有自己的上限（同一張最多 2 次，`MAX_RECROPS`；SPEC §11.5）。不要把這個例外拿掉。<br>**二、內容要不要審查**（嚴格模式，`REVIEW_TOOLS`）：AI 產生的內容要審（寫字、畫圖、產圖、標註、Python 結果、裁切）。原始教材或學生自己的東西不審（從講義插入的原圖、對話附件的圖、影片、學生要求放上白板的 PDF 頁 `insert_pdf_pages`），但照樣計次（SPEC §12.4）。例外：AI 做的互動網頁（`make_interactive`）也不審，審查員還不能審網頁（使用者定案，設定頁、使用說明有寫）；新的工具不要比照這個例外。<br>會畫圖、產圖的工具，另外決定要算進哪一個每輪上限（`DRAW_TOOLS`、`IMAGE_TOOLS`，或是動畫）。要先讀指引的，在 `agent/guides.ts` 那篇指引的 `tools` 登記。 |
| **加一篇工具指引** | `agent/guides/xxx.md` 加內容，`agent/guides.ts` 的 `GUIDES` 登記（`tools` 列出用得到它的工具：這一輪有其中一個，`read_tool_guide` 就列出它，呼叫那些工具前也要先讀）；只有用到某些功能才要讀的（draw_figure 的進階繪圖、動畫），在 `requiredGuides` 寫判斷。<br>指引原文不要寫會變的數字：有沒有載入是拿原文比對的。即時的狀態寫在 `tools.ts` 的 `guideStatus`。<br>指引全文只從 `guidesFirst`、`readToolGuide` 送出，回傳時標 `guideAttached`：附了全文的結果送給模型一次之前不修剪（`StepRecord.holdUntilSent`；同一步只附一次全文，全文可能不在最近兩筆裡；v1.0.2）。另外寫地方送全文的話也要標。 |
| **改系統提示** | 家教：`agent/sessionPrompt.ts`（教學筆記、經典題目、快速學習）。<br>題目模式的舊 prompt：`agent/prompt.ts`。<br>總導師：`mentor/prompt.ts`。<br>要用設定的數字時寫佔位符（`{{畫圖上限}}` 等，`agent/roundLimits.ts`）。 |
| **改學習包格式** | SPEC §5 → `pack/types.ts`、`pack/validate.ts` → `skills/ai-tutor-skill/`（`scripts/validate_pack.py` 要同步）→ `tests/skill/`（pytest）。 |
| **加一種匯出** | `export/run.ts`（收集、寫出）、`export/markdown.ts`、`export/print.ts`（PDF）。<br>Markdown 的結構（SPEC §14.2）：一刷一個 md，有檔案要附時配一個同名的 assets（`第 1 刷.md`、`第 1 刷.assets/`；只有文字的刷只有 md），assets 裡面平放。要匯出新的檔案：在 `transformNote` 用 `generated`（App 定的檔名）或照原本名稱、用 `taken` 避開撞名，路徑用 `put` 放進 assets；連結的網址用 `linkPath`（標準寫法）或 `<./…>`（給 Obsidian 用）。<br>最外層的資料夾是選取的節點（`paths.ts` 的 `exportRootName`；`exportUnits` 的 `dirs` 從它底下算起）。 |
| **介面文字** | 大部分直接寫在元件裡（繁體中文）；共用的在 `i18n/zh-TW.ts`。 |
| **加一個原始檔** | 開頭兩行照抄別的檔案：`// SPDX-License-Identifier: GPL-3.0-only` 與 `// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md`（GPL-3.0 §7 的額外許可要在原始檔註明；測試檔不用）。CSS 用 `/* … */`，HTML 用 `<!-- … -->`（寫在 `<!doctype html>` 後面）。沒寫 `src/app/licenseHeaders.test.ts` 會失敗。 |
| **加一個套件（npm 或 Rust）** | 「ℹ 關於」的第三方授權清單在打包時自動產生，不用手寫。<br>套件沒有附授權檔時，打包會警告「這些套件沒有附授權全文」：在 `scripts/licenses` 補上（說明在那個資料夾的 README.md）。<br>套件另外把授權檔放在子資料夾、而且那些檔案會複製進 dist（像 pdf.js 的字型、wasm）：在 `vite.config.ts` 的 `extraDirs` 登記。<br>新的套件授權要和 GPL-3.0 相容（MIT、BSD、Apache-2.0、ISC、MPL-2.0 等可以；只有 GPL 不相容的授權，例如 EPL-2.0 單獨一個、SSPL，不能用）。也不要加第三方的 GPL 程式碼：本程式的額外許可（`LICENSE-EXCEPTION.md`）只涵蓋版權人自己的程式碼（所以 Mermaid 的 ELK 排版 elkjs 不打包，`src/lib/elkStub.ts`）。 |
| **改官網** | `site/` 是純靜態的 HTML、CSS，加一個小 JS（YouTube 影片按了才載入），不用建置。<br>預覽：`.claude/launch.json` 的 `site`（`python -m http.server`，http://localhost:4400）。<br>載入時不能連第三方（外部的字型、script、圖片、iframe 都不行），下載按鈕連 `/releases/latest`、不寫版本號；`src/app/site.test.ts` 會檢查這些、站內連結與圖片、授權註記。<br>圖片用 ffmpeg 轉成 WebP 放在 `site/assets/img/`，`<img>` 要寫替代文字與寬高。<br>**送出資料的地方改了**（新的服務、預設值），`site/privacy/index.html` 的隱私權政策要一起改、更新「最後更新」日期（SPEC §16.4）。<br>推送後幾分鐘生效（repo 的 Actions 頁看得到「發布官網」）。 |
| **改版本號** | 5 個地方一起改：`package.json`、`package-lock.json`（最上面兩處）、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`（`ai-tutor-maieutic` 那一段）、`src-tauri/tauri.conf.json`。「ℹ 關於」顯示 `package.json` 的版本。`src/agent/requestHeaders.test.ts` 檢查其他幾處都和 `package.json` 一樣，漏改會失敗。 |

## 5. 品質流程（每次修改照這個順序）

1. **先寫會失敗的測試**，確認它真的失敗，再改程式。
2. **全套檢查**：`npm test`、`npm run typecheck`、`npm run build`、`git diff --check`。
3. **突變測試**：把剛改的關鍵那一行改壞，確認測試抓得到；抓不到的要補測試，或在文件說明為什麼是等價的。前景執行、先備份，逾時要殺掉整個程序樹。
4. **更新文件**：SPEC 對應的段落、`docs/user-guide.md`（使用說明；學習總導師回答「怎麼用」時讀它）、`docs/manual-test-checklist.md`（手動檢查清單）。
5. **審查文件**：`docs/review/xxx.md`，寫問題、原因、修法、測試、突變；之後每一輪複查加一節。
6. **subagent 檢查，再交給另一個 AI 複查**；使用者說要提交才提交，說要推送才推送。
7. **打包**：`npm run tauri:build`（幾分鐘；輸出 `src-tauri/target/release/bundle/nsis/`）。打包後把 `dist/third-party-sources.md`、`dist/third-party-licenses.json` 複製到同一個資料夾（Release 要和安裝檔一起上傳，標題寫的提交要和安裝檔同一個），手動檢查清單開頭的安裝檔時間與提交跟著改。發布時從 Release 標籤的那個提交打包（「ℹ 關於」的提交編號才對得上；SPEC §17）。官網的下載按鈕連到最新版，發新版不用改網站；Release 說明要寫安裝檔的 SHA-256（官網教人比對）。

收尾原則：常見的問題要修，罕見但嚴重的要修；罕見的小問題好修就修，不好修就記下來，以免越修衍生越多問題。

## 6. 容易踩的坑

- **不要跑 Prettier**：專案沒有 Prettier 設定，格式化工具會改寫整個檔案。
- **用 Python 改檔會變 CRLF**：Windows 上 `open(..., "w")` 會把換行轉成 CRLF，要加 `newline=""`。在 bash 的 heredoc 裡寫 `\n`，到檔案裡常會變成真的換行；有反斜線的內容用 Edit 工具或另寫腳本檔。
- **瀏覽器開發模式的資料會不見**：內建瀏覽器的 OPFS 會被清空。用主控台的 `__aiTutorDev.importZipFromUrl(url)` 重新匯入測試學習包。
  - `playground/` 不進版本控制，剛複製下來的專案沒有測試包：先準備一份學習包 ZIP（用 `skills/ai-tutor-skill/` 做一份，或從別的電腦複製），放在 `playground/` 底下。
  - 開發伺服器會直接提供專案資料夾裡的檔案，例如 `__aiTutorDev.importZipFromUrl("/playground/test-pack/dist/xxx.zip")`。
  - 執行後會開匯入視窗、先檢查格式，還要按確認才會寫入（和手動選檔匯入一樣）。
- **CodeMirror 量不到 margin**：白板上的區塊（圖、公式、紅筆旁註）間距要用外層的 padding，不能用 margin，不然下面的字會點不準（`editor/livePreview.ts` 的 `outerBlock`、`editor/remeasure.ts`）。
- **送到服務的請求不要多帶標頭**：自架服務的 CORS 常只准 `Authorization`、`Content-Type`。多帶一個（例如給 OpenRouter 看的 `X-Title`），瀏覽器的預檢就不通過，請求根本沒送出，畫面只看到「Failed to fetch」。Node 或 curl 測不出來，因為它們不做 CORS。`X-Title` 只在網址是 OpenRouter 時帶（`openrouter.ts` 的 `isOpenRouterUrl`）。新加的服務也只帶這兩個；要驗證，在瀏覽器頁面裡用 fetch 實際送一次（SPEC §16.1，v1.0.1）。
- **選用參數各家支援不一**：`parallel_tool_calls`、`tool_choice` 指定函式、`response_format` 這類參數，OpenRouter 收，NInfer、LM Studio 會回 400。`chatCompletion` 在錯誤指名參數時拿掉重送，並照「網址＋模型」記住（`openrouter.ts` 的 `withoutRejected`、`rejectedParam`，SPEC §16.1）。對話請求要加新的選用參數，就把它加進這個機制，並用 LM Studio 這類本機服務實際送一次（v1.0.2）。
- **金鑰、同意都綁網址**：任何會改網址的地方，都要想到金鑰（`changeServiceUrl`／`withBaseUrl`）和同意（`aiConsent`＋`consentBaseUrl`）。
- **設定改了要能停**：新增一個會送資料出去的服務，要比照第 3.3 節，給它一個「設定版本」：撤回同意或換了服務時，送到一半的請求要停，晚回來的結果不用。
- **還沒有真的使用者**：資料格式、設定預設值可以直接改，不做遷移（真的有使用者之後就要改成要做）。
- **桌面版拖不進檔案**：Tauri 2 的視窗預設開啟原生的拖放（`dragDropEnabled`），Windows 上網頁就收不到檔案的拖放事件，白板、對話框、共用資源都拖不進去（只能 Ctrl+V）；瀏覽器開發模式沒有 Tauri，看不出來。`src-tauri/tauri.conf.json` 的視窗要設 `"dragDropEnabled": false`（`src/app/desktopConfig.test.ts` 會檢查）；新增視窗時也要設。拖放交給網頁之後，檔案拖到沒有處理拖放的地方會被打開、從瀏覽器拖來的連結放在不能輸入的地方會導向那個網址，都會換掉整個 App：`src/main.tsx` 掛了全域的防護（`app/dropGuard.ts`；連結放在文字輸入框、contenteditable（白板文字）照常插入網址；數字欄、唯讀或停用的欄位擋下）。新增會接檔案（或連結）拖放的區塊時，`dragover` 要 `preventDefault()`，不然會被防護擋下（不准放下）。白板的 drop 在捕獲階段把所有檔案攔下（`components/boardDrop.ts`），不收的類型不能往下傳給 CodeMirror：它會把整份檔案讀成文字插進白板。
- **互動網頁的 iframe 裡看得到 Tauri 注入的程式**：Tauri、WebView2 注入到每一個 frame（`__TAURI_INTERNALS__`、opener 外掛接住 `target="_blank"` 連結的點擊）。呼叫不到 App（CSP 擋下 App 的通道、指令沒有回應），但會出現奇怪的副作用，例如原本點連結出現「想連網（ipc.localhost）」。改互動網頁的防護時，用桌面版自我測試（`interactive-isolation` 等）在真的 WebView2 裡驗證，jsdom 看不出來。
- **AI 的試玩框看不見**：桌面版的試玩框在另一個程序、透明，實測它的 `requestAnimationFrame` 每秒只有約 3 格（推測是沒畫到畫面上，沒有證實），所以試玩那一份改用計時器（`runtime.ts` 的 `setupProbe`）。試玩送的指標事件是程式模擬的，盡量照 Chromium，網頁在手勢途中搬動 DOM 的少見組合可能不同（SPEC §9.3 記了，不再追）。
- **安裝版開著時，桌面版自我測試跑不起來**：App 只允許開一個（`tauri-plugin-single-instance`），自我測試那一份啟動後就結束、沒有報告。先關掉安裝版。
- **對話視窗會繼承外層的樣式**：`components/Modal.tsx` 不是 portal，視窗的 DOM 在打開它的元件裡面（例如訊息附件的檢視視窗在學生訊息的藍色泡泡裡）。會往下繼承的樣式（文字顏色、`white-space`、`overflow-wrap`）`.modal` 自己設定了（`src/components/modalStyle.test.ts` 檢查）。視窗的背景是 grid 置中，`.modal` 要有 `min-width: 0`，不然一長串沒有空格的字會把整欄撐寬、視窗推出畫面；`position: fixed` 的背景照常蓋滿畫面，但外層有 `opacity`、`transform`、`filter` 時視窗也會跟著變淡或被裁切；外層自成一層（`position: fixed` 加 `z-index`，例如窄畫面時抽屜狀態的對話框）時，視窗的 `z-index` 也只在那一層裡比（休息提醒橫條會疊在視窗背景上面）。這種地方要把視窗放到外面。

## 7. 開發環境

| 指令 | 說明 |
|---|---|
| `npm run dev` | 瀏覽器開發模式（http://localhost:5183；`.claude/launch.json` 的 `app-dev`） |
| `npm run tauri:dev` | 桌面版開發模式 |
| `npm test` | 全部單元測試（約 3,300 個） |
| 官網預覽 | `.claude/launch.json` 的 `site`（http://localhost:4400，直接提供 `site/` 的檔案） |
| `npm run typecheck` | 型別檢查 |
| `npm run tauri:build` | 打包 Windows 安裝檔（會執行 `cargo metadata`、`cargo tree` 產生第三方授權清單；新電腦第一次可能要連網下載 crate） |
| `npm run agent:smoke` 等 | 用真的模型跑一次 Agent（`scripts/`，會花錢） |

- 開發用的 OpenRouter 金鑰寫在 `.env.local`（格式見 `.env.example`），只在開發模式、預設網址時使用。
- 桌面版自我測試：設環境變數 `AI_TUTOR_SELFTEST=<資料夾>` 後啟動，結果寫到 `selftest.json`。
