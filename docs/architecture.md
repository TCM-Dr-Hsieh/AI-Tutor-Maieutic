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
   Rust（src-tauri/）：檔案、Windows 認證管理員（金鑰）、OAuth 回呼、PDF、自我測試
```

- **沒有自己的伺服器**：所有 AI 請求從使用者的裝置直接送到 OpenRouter（或使用者填的服務），資料存在本機。
- **瀏覽器開發模式**（`npm run dev`）與桌面版共用同一套程式，差別只在儲存（OPFS 或實際檔案）與金鑰（localStorage 或認證管理員）。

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
| `src-tauri/src/` | Rust：金鑰、OAuth、PDF、自我測試 | `lib.rs`（指令註冊）、`secrets.rs` |
| `skills/ai-tutor-skill/` | 產生學習包的 skill（Python，MIT） | `SKILL.md` |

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

- **打開**：`session/attempts.ts` 的 `openAttempt` 讀 `note.md`、`chat.json`、`history.json` 等；壞掉的檔案先備份再救（`writeBackup`）。
- **白板**：`editor/board.ts` 的 `BoardController` 包 CodeMirror。每一行記是誰寫的；每次 AI 的修改是一個 diff 點，可以復原。
- **存檔**：`saveAttempt`，排進 `storage/saveQueue.ts` 的 `enqueueSave`，同一個資料夾的寫入依序進行。關窗前 `app/saveEverything.ts` 等所有存檔完成。
- **送出訊息** → `agent/loop.ts` 的 `runAgentTurn(opts)`：
  - 系統提示：`agent/sessionPrompt.ts` 的 `buildSystemPrompt`（教學筆記、經典題目、快速學習各有模組），送出前用 `systemFor` 把佔位符（例如每輪上限）換成設定的數字。
  - 工具清單：`agent/tools.ts` 的 `toolsForMode(mode, opts)`。
  - 每一步：模型回工具呼叫 → `executeTool(name, args, host, turn)` → 結果放回對話。`host` 是 `SessionView` 裡的 `makeHost`（`WhiteboardHost`），工具透過它改白板、存圖、產圖、看影片、跑 Python。
  - 上下文太大時：`agent/context.ts` 修剪舊的工具結果，`agent/summarize.ts` 把舊對話摘要。
  - 模型支援原生工具呼叫時用原生的，不支援時用 JSON 協定（`runNative`／`runJson`）。

### 3.3 AI 請求：`src/agent/openrouter.ts`

- `postJson`：所有 POST 都經過它。不跟隨重新導向；429、5xx 自動重試；送出前呼叫 `guard()`（撤回同意、換了設定就不送）。
- `chatCompletion`（對話）、`generateImage`（產圖；OpenRouter 或 OpenAI 格式）、`transcribeAudio`（語音辨識）。
- 「設定改了就停」的保護在幾個地方：
  - 主要的 AI 服務：`App.tsx` 的 `connect` 給的 `guard`；
  - 語音辨識、校稿、朗讀、對齊：`attach/voiceGuard.ts`；
  - 向量服務、Rerank：`session/indexJobs.ts`；
  - 產圖：`app/figureAi.ts` 的 `whileImagesAllowed`（看 `imageTarget` 的 rev）。

### 3.4 AI 讀資料：虛擬檔案系統

- `agent/vfs.ts`：AI 用 `list`、`read`、`search` 讀東西，路徑像 `/course/...`、`/this/attachments/...`。
- `session/vfsMounts.ts`：決定掛哪些東西（學習包、這一刷的附件、別刷的內容……）和權限（參考答案不給看）。
- 語意搜尋：`agent/semantic.ts`（切段、雜湊、向量）、`session/semanticIndex.ts`（索引與查詢）、`agent/rerank.ts`（LLM Rerank）。

### 3.5 圖與動畫

- **AI 畫精確的圖**：`figure/dsl.ts`（JSON spec → SVG）。`FIGURE_DSL_GUIDE` 是給 AI 的寫法說明，放在 `draw_figure` 的工具說明裡。
- **圖檔**：SVG，裡面藏 metadata（spec、來源、prompt 歷史），格式在 `figure/svgFile.ts`。
- **動畫**：`figure/animate.ts`；旁白與對話在 `narration/`（合成、對齊、播放）。
- **AI 產圖、美化、微調**：`app/figureAi.ts`。寫 prompt 用上面的 AI 服務；產圖走設定的產圖服務。
- **人用的圖案視窗**：`figure/FigureEditor.tsx`（Fabric.js）。

### 3.6 設定與金鑰

- `lib/settings.ts`：
  - `Settings` 型別、`DEFAULT_SETTINGS`；
  - 各種取值函式（例如 `maxSteps`、`roundLimits`、`imageService`），**數值一律經過它們收進範圍，不直接讀**。
- `components/SettingsDialog.tsx`：設定視窗，有 7 個標籤，各區在 `ImageSettings`、`VoiceSettings`、`SemanticSettings` 等元件裡。
- **金鑰**（`lib/secrets.ts`）：
  - 桌面版存在 Windows 認證管理員，連它屬於的網址一起存（`KEY_PAIRS`），讀回來網址對不上就不用。
  - 認證管理員允許的名稱清單在 `src-tauri/src/secrets.rs` 的 `ALLOWED`。
- **金鑰跟著網址**：換了服務網址就清掉那個服務的金鑰。
  - 各服務的網址欄：`changeServiceUrl`。
  - 上面的 AI 服務的網址：`withBaseUrl`（手動改、一鍵連結、還原預設模型都用它）。

## 4. 常見的修改怎麼做

| 要做的事 | 改哪裡 |
|---|---|
| **加一個設定** | `lib/settings.ts`：`Settings` 加欄位、`DEFAULT_SETTINGS` 給預設，需要的話加一個取值函式收進範圍。<br>設定頁：對應的元件。<br>SPEC §16.1 的設定頁說明。<br>是**金鑰**的話另外：`secrets.ts` 的 `KEY_PAIRS`、`secrets.rs` 的 `ALLOWED`，以及 `saveSettings` 不寫進設定的那一行。 |
| **加一個 AI 工具** | `agent/tools.ts`：`TOOL_DEFS` 加定義；`toolsForMode` 決定哪些模式提供；`runTool` 裡的 `case` 實作。<br>要改白板或存檔的，透過 `WhiteboardHost` 加方法，再在 `SessionView` 的 `makeHost` 實作。<br>要寫進白板的工具，記得加到嚴格模式的審查清單 `REVIEW_TOOLS`。 |
| **加一篇工具指引** | `agent/guides/xxx.md` 加內容，`agent/guides.ts` 的 `GUIDES` 登記，`requiredGuides` 決定哪個工具要先讀。<br>指引原文不要寫會變的數字：有沒有載入是拿原文比對的。即時的狀態寫在 `tools.ts` 的 `guideStatus`。 |
| **改系統提示** | 家教：`agent/sessionPrompt.ts`（教學筆記、經典題目、快速學習）。<br>題目模式的舊 prompt：`agent/prompt.ts`。<br>總導師：`mentor/prompt.ts`。<br>要用設定的數字時寫佔位符（`{{畫圖上限}}` 等，`agent/roundLimits.ts`）。 |
| **改學習包格式** | SPEC §5 → `pack/types.ts`、`pack/validate.ts` → `skills/ai-tutor-skill/`（`scripts/validate_pack.py` 要同步）→ `tests/skill/`（pytest）。 |
| **加一種匯出** | `export/run.ts`（收集）、`export/markdown.ts`、`export/print.ts`（PDF）。 |
| **介面文字** | 大部分直接寫在元件裡（繁體中文）；共用的在 `i18n/zh-TW.ts`。 |

## 5. 品質流程（每次修改照這個順序）

1. **先寫會失敗的測試**，確認它真的失敗，再改程式。
2. **全套檢查**：`npm test`、`npm run typecheck`、`npm run build`、`git diff --check`。
3. **突變測試**：把剛改的關鍵那一行改壞，確認測試抓得到；抓不到的要補測試，或在文件說明為什麼是等價的。前景執行、先備份，逾時要殺掉整個程序樹。
4. **更新文件**：SPEC 對應的段落、`docs/user-guide.md`（使用說明；學習總導師回答「怎麼用」時讀它）、`docs/manual-test-checklist.md`（手動檢查清單）。
5. **審查文件**：`docs/review/xxx.md`，寫問題、原因、修法、測試、突變；之後每一輪複查加一節。
6. **subagent 檢查，再交給另一個 AI 複查**；使用者說要提交才提交，說要推送才推送。
7. **打包**：`npm run tauri:build`（幾分鐘；輸出 `src-tauri/target/release/bundle/nsis/`）。

收尾原則：常見的問題要修，罕見但嚴重的要修；罕見的小問題好修就修，不好修就記下來，以免越修衍生越多問題。

## 6. 容易踩的坑

- **不要跑 Prettier**：專案沒有 Prettier 設定，格式化工具會改寫整個檔案。
- **用 Python 改檔會變 CRLF**：Windows 上 `open(..., "w")` 會把換行轉成 CRLF，要加 `newline=""`。在 bash 的 heredoc 裡寫 `\n`，到檔案裡常會變成真的換行；有反斜線的內容用 Edit 工具或另寫腳本檔。
- **瀏覽器開發模式的資料會不見**：內建瀏覽器的 OPFS 會被清空。用主控台的 `__aiTutorDev.importZipFromUrl(url)` 重新匯入 `playground/` 的測試學習包。
- **CodeMirror 量不到 margin**：白板上的區塊（圖、公式、紅筆旁註）間距要用外層的 padding，不能用 margin，不然下面的字會點不準（`editor/livePreview.ts` 的 `outerBlock`、`editor/remeasure.ts`）。
- **金鑰、同意都綁網址**：任何會改網址的地方，都要想到金鑰（`changeServiceUrl`／`withBaseUrl`）和同意（`aiConsent`＋`consentBaseUrl`）。
- **設定改了要能停**：新增一個會送資料出去的服務，要比照第 3.3 節，給它一個「設定版本」：撤回同意或換了服務時，送到一半的請求要停，晚回來的結果不用。
- **還沒有真的使用者**：資料格式、設定預設值可以直接改，不做遷移（真的有使用者之後就要改成要做）。

## 7. 開發環境

| 指令 | 說明 |
|---|---|
| `npm run dev` | 瀏覽器開發模式（http://localhost:5183；`.claude/launch.json` 的 `app-dev`） |
| `npm run tauri:dev` | 桌面版開發模式 |
| `npm test` | 全部單元測試（約 2,600 個） |
| `npm run typecheck` | 型別檢查 |
| `npm run tauri:build` | 打包 Windows 安裝檔 |
| `npm run agent:smoke` 等 | 用真的模型跑一次 Agent（`scripts/`，會花錢） |

- 開發用的 OpenRouter 金鑰寫在 `.env.local`（格式見 `.env.example`），只在開發模式、預設網址時使用。
- 桌面版自我測試：設環境變數 `AI_TUTOR_SELFTEST=<資料夾>` 後啟動，結果寫到 `selftest.json`。
