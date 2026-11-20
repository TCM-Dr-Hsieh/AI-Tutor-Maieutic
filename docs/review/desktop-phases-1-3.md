# 桌面版加強 第 1～3 階段：修改說明（給檢查者）

> 2026-11-20 整理。這份文件說明 `main` 上**還沒 commit** 的修改，給另一個 AI 做統一檢查用。
> 規格以 `SPEC.md` 為準（§3 的階段表、§9.2、§12.6、§12.8、§14、§15、§16）；這份文件說明**實作**怎麼做、在哪裡、哪些地方值得特別檢查。

---

## 0. 給檢查者

### 0.1 狀態

- 基準 commit：`8ca9b88`（日常操作審查修正：投影片播放器、線上影片起訖時間、字幕斷句）。
- 修改都還在工作目錄：47 個既有檔案修改（+2360／−394 行），30 個新檔案（見 §5）。
- 使用者的要求：三個階段都改完 → 統一檢查 → 檢查完才 commit。**還沒有推送**。

### 0.2 怎麼跑檢查

```powershell
npx tsc --noEmit -p .
npx vitest run
npm run build
cd src-tauri; cargo check
```

目前結果：tsc 無錯誤；65 個測試檔、594 個測試全部通過；build 成功；`cargo check` 成功。

build 會有一個 `INEFFECTIVE_DYNAMIC_IMPORT` 警告（`src/chem/render.ts`）。基準 commit 就有，不是這次造成的。

### 0.3 注意事項

- **不要對這個 repo 跑 Prettier 或其他自動排版**：專案沒有 Prettier 設定，行寬常到 150～200 字，排版工具會改寫整個檔案。
- 有版權的學習包內容只在 `playground/`（gitignore）。
- 瀏覽器開發版的資料在 OPFS，內建瀏覽器有時會清空。重新匯入測試包：

  ```js
  window.__aiTutorDev.importZipFromUrl('/playground/test-pack/dist/tcm-clinical-topics-7c41e9-1.0.0.zip')
  ```

  然後按「取代並匯入」。
- 金鑰只來自環境變數或系統安全儲存，不寫進檔案、紀錄或對話。

---

## 1. 目標與範圍

使用者的目標：「讓 AI agent 可以流暢且順利地搜尋、閱覽他有獲取權限的所有資料」，再加上白板裡的影片。

| 階段 | 內容 | SPEC |
|---|---|---|
| 1. AI 工具 | 虛擬檔案系統（`list`、`read`、`search`、`view`）、分段閱讀、搜尋、語意搜尋、AI 塗鴉牆、很長的講義改目錄、附件清單上限、同一輪的上下文管理（依大小修剪、順序與快取、改白板只回傳 diff、對話歷史分批移除） | §12.8 |
| 2. 長上下文壓縮 | 依預算放對話歷史，放不下的舊對話滾動摘要（`summary.json`） | §12.8 |
| 3. 白板裡的影片 | ① 學生自己插入（含影片附件、匯出）② AI 插入（`insert_video`）③ AI 看影片（`view_video`） | §9.2 |

適用對象：家教（教學筆記、經典題目）與學習總導師。一次性的 subagent（口試官、評分員、紅筆、涵蓋度、內容審查員）不受影響。

---

## 2. 第 1 階段：AI 工具

### 2.1 虛擬檔案系統（取代各自的讀取工具）

**設計**：App 為每個 AI 組一棵唯讀、整理過的檔案樹，所有平台一樣（一律走 App 的 `FileStore`）。**不接真的終端機**。權限就是「掛了哪些資料夾」。

- `src/agent/vfs.ts`
  - `Vfs`：由多個 `MountLoader` 組成。
    - 第一次用時才載入；同一輪內每個檔案的文字只讀一次。
    - 換行一律統一成 `\n`。
  - `VFile`：
    - `path`、`title`
    - `text()`：`read`、`search`、語意搜尋用同一份，所以行號一致。
    - `view()`：圖片、PDF 的頁、Word 內嵌圖。
    - `unsearchable`：搜不到的部分（例如掃描頁），搜尋結果最後註明。
    - `index`：語意搜尋的向量快取放在哪裡。
    - `video`：第 3 階段加的，見 §4.2。
  - 工具：
    - `list(path, recursive, pattern)`：最多 300 筆。`pattern` 是 glob（`*` 不跨資料夾、`**` 跨資料夾），由 `globMatcher` 處理。
    - `read(path, start_line)`
    - `search(...)`，見 §2.3。
    - `view(path, page, image)`
  - `normalizeVPath` 處理反斜線、`./`、`../`。
- `src/session/vfsMounts.ts`
  - `courseMount`（`/course` 或總導師的 `/projects/<id>/course`）：
    - 講義 `lecture.md`（學習目標＋講義）
    - 題目 `problems/<pid>/question.md`（**不含 answer.md**）
    - 影片字幕與旁白 `videos/<n>.txt`
    - 講義與題目引用的圖（路徑和學習包裡一樣）
  - `thisMount`（`/this`）：`chat.md`（`chatTranscript`）、`attachments/<檔名>`（`attachmentFiles`）。
  - `projectsMount`（總導師）：`/projects/<id>/attempts/<節點>/notes/<刷名>/` 或 `…/problems/<pid>/<刷名>/`，底下有：
    - `attempt.md`：`attemptText`，題目不含答案、白板標〔AI〕〔貼上〕、紅筆、涵蓋度、口試、評分、附件清單
    - `chat.md`、`attachments/`、`figures/`
    - 同名刷加「（2）」。
- 不掛（看不到）：
  - 參考答案與詳解
  - 別刷（或家教）的塗鴉牆
  - 學習者畫像（總導師用 `update_profile` 管理，不在檔案樹裡）
- 移除的舊工具：
  - 家教：`read_lecture`、`read_problem`、`read_transcript`、`read_chat`、`read_attachment`、`view_attachment`、`view_lecture_image`
  - 總導師：`read_attempt`、`read_lecture`、`read_transcript`、`view_attempt_figure`
  - 總導師保留：統計工具（`list_projects`、`get_progress`、`get_scores`）、`read_guide`、`update_profile`（`src/mentor/tools.ts`）。
- 輔助：
  - `src/session/lectureDoc.ts`：講義、題目的文字；講義超過 30,000 字時給目錄（`lectureOutline`）。
  - `src/session/videoText.ts`：VTT 解析、字幕與旁白文字、各講影片數。
  - `src/session/chatText.ts`：對話紀錄文字。
  - `src/mentor/data.ts`：`attemptText(store, data, code, which, full, withChat, base)`；舊的 `lectureText` 已移除。

### 2.2 分段閱讀（`src/agent/paging.ts`）

- `pageLines(text, start, limit)`：
  - 超過「讀取字數上限」（設定，預設 8000）時截在整行。
  - 標頭寫「（第 a–b 行，共 N 行）」；結尾提示「接著讀用 start_line=b+1」。
  - 單一行就超過上限時，截斷並註明。
- `read` 的動作摘要寫出讀了哪幾行：「讀 path 第 a–b 行」或「（全文 N 行）」。下一輪 AI 只看得到這個摘要，需要時再讀一次。

### 2.3 關鍵字搜尋（`src/agent/search.ts`、`src/agent/searchWorker.ts`）

- 參數：`keywords`（陣列）、`match`（`any`／`all`，`all` 是全部出現在同一行）、`regex`、`path`、`page`。
- NFKC 正規化＋不分大小寫。
- `regex` 在 Web Worker 執行：
  - 超過 2 秒終止（`SearchTimeoutError`）。
  - 式子超過 200 字或不合法時回報錯誤。
- 排序：
  - 依符合的關鍵字數。
  - 分數相同時輪流取每個檔案（`rankHits`），前 30 處會分散到不同檔案。
  - 顯示時同一檔案照行號排列。
- 每批 30 處，最多記 600 處；`page` 看下一批。
- 結果附各檔案處數、`read` 用的 `start_line`；最後列出搜不到的部分（例如 PDF 掃描頁）。

### 2.4 語意搜尋（預設關閉）

- `src/agent/semantic.ts`
  - `chunkText`：每段長度是上限，盡量整行；長行切在句尾；重疊盡量整行；每段記檔案路徑與行範圍。
  - `httpEmbed`：OpenAI 相容 `/embeddings`，一次 16 段，向量正規化。
  - `listEmbeddingModels`、`isLocalUrl`（`127.0.0.1`、`localhost`、`::1`）。
  - `chunkKey`：cyrb53 雜湊。
  - `cacheSignature`：模型｜每段長度｜重疊。
  - `defaultQueryPrefix`：qwen3-embedding 的查詢指令。
- `src/session/semanticIndex.ts`
  - 向量存在 `index/meta.json`＋`vectors.bin`（Float32）；簽章不同時全部作廢。
  - `semanticSearch`：
    - 學習包缺的段落在 200 段以內時當下補算；更多時丟 `NeedsRebuildError`，請使用者重建、這次改用 `search`。
    - 附件、對話、白板查詢時只算改過的段落。
  - `buildPackIndex`：只保留目前的 key。
  - 其他：`packIndexStatus`（none／ready／stale／outdated）、`packIndexReady`、`warmVectors`（附件存檔後在背景算）。
- `src/session/indexJobs.ts`：學習包索引的背景工作清單（`useSyncExternalStore`），可以取消；更新或刪除學習包時停止。
- UI：
  - `src/app/IndexPanel.tsx`：專案封面頁的「重建索引」與狀態。
  - `src/components/SemanticSettings.tsx`：設定頁的「語意搜尋」區塊，有測試連線、模型清單、每段長度、重疊、top-k、查詢前綴、外部服務同意。
- 工具 `semantic_search(query, path)`：
  - 只在開啟、而且索引已建立時提供；總導師是至少一個專案已建立，`readyPacks` 過濾沒建立的專案。
  - 不受讀取字數上限限制。
- 設定與金鑰：
  - `src/lib/settings.ts`：`semanticEnabled`、`semanticUrl`、`semanticModel`、`semanticKey`、`semanticChunk`、`semanticOverlap`、`semanticTopK`、`semanticPrefix`、`semanticConsentUrl`、`semanticConfig()`。
  - `src/lib/secrets.ts`：`storeEmbeddingKey`。
  - `src-tauri/src/secrets.rs`：`ALLOWED` 加入 `embedding-key`。
- 學習包匯入或更新後，開啟語意搜尋時自動建索引（`src/app/App.tsx`）。

### 2.5 AI 塗鴉牆（`src/session/scratchpad.ts`）

- 存在這一刷（或總導師對話）的 `scratchpad.md`。只給 AI 看：
  - 畫面不顯示、不匯出。
  - 總導師不讀家教的塗鴉牆，因為經典題目的牆上可能有參考答案。
- 工具 `update_scratchpad(mode, text)`：
  - `mode` 是 `append` 或 `rewrite`。
  - 超過 4000 字提醒整理；追加後會超過 8000 字就拒絕。
  - 所有模式都能用（包括唯讀模式）；不算改白板，嚴格模式不審查。
- 寫入排進這一刷的存檔佇列；`guard` 在停止或關閉後拒絕寫入。
- 步驟紀錄不記參數內容（`argsDetail`）。

### 2.6 上下文管理（`src/agent/context.ts`、`src/agent/loop.ts`）

- **讀到的資料只活在這一輪**：對話歷史只留學生訊息、回覆與動作摘要。
- **送出的順序**（快取友善）：
  1. 系統提示
  2. 講義或題目
  3. 確認回覆
  4. （第 2 階段）摘要＋確認
  5. 對話歷史
  6. 這一輪的訊息：附件 → 紅筆、涵蓋度、口試 → diff 時間軸 → 這一輪開始時的白板（附行號，供比對）→ 模式與學生訊息
  7. 這一輪的工具呼叫與結果（只往後加）
  8. **trailer**：塗鴉牆最新內容＋目前的白板，每一步重新附在最後，**不存進訊息**
- `trailerText`：白板這一輪沒改過時，只寫一行「和上面【這一輪開始時的白板】相同」；改過才附整份最新白板，並標明以這裡的行號為準。
- **改白板的工具只回傳 diff**（`editDiff`），結尾加 `LATEST_BOARD_NOTE`：「最新的白板附在所有訊息的最後面」。不再附整份白板。
- `TurnWindow`：
  - `prepare(trailer)`：估計這次請求的大小，超過有效門檻 70% 時呼叫 `trimToolResults`，從最舊的工具結果換成一行說明，降到 50% 以下。最近 2 個一定保留。
  - 估計用上一次服務回報的 `usage.prompt_tokens`＋之後新增的訊息；沒有回報時用字數估算。
  - 需要時加快取標記：`withCacheMarkers`，標在 0、1、對話歷史結尾、最後一則（trailer 之前）。
  - `received`：步驟紀錄顯示「（上下文 N tokens，快取命中 M）」。
- 有效門檻：`effectiveLimit` = min(設定 `contextLimit`（預設 128k，範圍 16k～2M）, 模型上下文長度 × 80%)。
  - 模型上下文長度由 `modelCapabilities` 從 OpenRouter 模型清單讀（`ModelCaps.contextLength`）。
- 快取標記：`needsCacheMarkers`（`anthropic/`、`google/`、含 `claude` 的模型）→ OpenRouter `cache_control`。
- 沒有第 2 階段的記憶時，對話歷史分批移除：`historyKeep` 保留 8～15 輪，到 16 輪時一次移掉 8 輪。
- 更早的對話：`olderNoteOf` 告訴 AI 用 `search` 或 `read` 讀 `/this/chat.md`。
- 總導師的第一則上下文只留固定內容（使用教學的目錄，`mentorContext`）；日期、畫像、專案概況移到每一輪的訊息（`mentorTurnContext`）。

### 2.7 附件清單上限、很長的講義

- `src/attach/agent.ts`：
  - 每一輪的「之前的附件」清單只列最近 30 個（`attachmentList`），其餘提示用 `list` 或 `search`。
  - 長文件只附目錄，目錄裡附 `start_line`。
- 講義超過 30,000 字：家教上下文改成學習目標全文＋目錄（`lectureOutline`）。

---

## 3. 第 2 階段：長上下文壓縮

- `src/agent/loop.ts` 的 `planHistory`（有 `opts.memory` 時）：
  - 預算 = max(4000, ⌊有效門檻 / 2⌋ − 固定部分 − 6000)。另一半留給這一輪的工具結果。
  - 對話歷史超過預算時，把最舊的幾輪併進摘要，直到剩下的 ≤ 預算 × 60%；最近 `MIN_KEPT_TURNS` = 4 輪一定保留原文。
  - 摘要失敗時，只帶放得下的最近幾輪，步驟紀錄註明。按了停止就丟出 `AbortError`，不寫入。
  - 摘要指向的那一輪不在了（`upToId` 找不到）時，不用那份摘要。
- `src/agent/summarize.ts`：
  - `makeSummarizer(llm, model)(previous, turns, firstTurn)` 做滾動摘要：舊摘要＋這一批 → 新摘要。
  - 只看學生訊息、回覆、動作摘要。
- `src/session/summary.ts`：
  - `summary.json` 存摘要到哪一則（`upToId`）、輪數、內容、時間、模型。
  - `readSummary` 讀之前先等存檔佇列；讀不出來就丟錯誤，呼叫端這一輪不摘要。
  - `writeSummary` 排進存檔佇列，寫入前再檢查 `guard`。
- 摘要放在固定部分之後、對話歷史之前（一則摘要＋確認），只在併進新的一批時改變。
- UI：`src/app/ChatPanel.tsx` 在被摘要的最後一則之後顯示分隔線「較早的 N 輪對話已摘要…」，可以展開看內容（CSS `.chat-summary`）。
- 接線：
  - `SessionView.tsx`、`MentorView.tsx` 讀 `summary.json`，組 `MemoryOptions`（`summarize`、`save`）。
  - 家教用家教模型，總導師用總導師模型。

---

## 4. 第 3 階段：白板裡的影片

### 4.1 ① 學生自己插入

**語法**（`src/figure/video.ts`）：

| 種類 | 寫法 | 說明 |
|---|---|---|
| 本機影片 | `![說明](media/x.mp4#t=30,45)` | `#t=開始,結束`（秒，可以只寫開始或結束）。路徑也可以是 `attachments/<id>.mp4` |
| 線上影片 | `![說明](網址 "t=90,120")` | 起訖寫在標題；YouTube、Vimeo、Bilibili，或直接的 `.mp4`、`.webm` 網址 |

- 主要函式：
  - `videoRefOf(target, title, caption)`：判斷是不是影片。本機路徑不接受：絕對路徑、`..`、帶協定的（`C:`、`file:` 等）、帶標題的。
  - `parseVideoLine` 和 `videoLine` 可以互相轉換（說明裡的方括號、換行換成空白；秒數到 0.1）。
  - 時間：`parseClock`、`clock`、`rangeText`、`parseTimeRange`（結束不在開始之後就忽略結束）。
  - `onlineOpen`：沿用 §5.5 的規則帶入起點。
- 其他：`MAX_VIDEO_BYTES` = 500 MB；`MEDIA_DIR` = `media`；只支援 `.mp4`、`.webm`、`.m4v`。

**白板預覽**（`src/editor/livePreview.ts`、`src/editor/videoBlock.ts`）：

- 新的 `BlockKind` `"video"`。掃描時**先判斷影片再判斷圖檔**，因為 `FIGURE_LINE_RE` 也會吃到 `media/x.mp4#t=…`。
- `buildVideoBlock`：
  - 本機影片是 `<video>`：
    - 從開始時間起播，到結束時間暫停；在範圍外按播放就從開始時間重播。
    - 檔案不見時顯示「找不到影片檔」；播不出來時顯示「請轉成 H.264 MP4」。
  - 線上影片是卡片，按 ↗ 用系統瀏覽器打開，沿用影片頁的 `t("video.*")` 說明。
- 播放器下方的「⏮ 設為開始」「⏭ 設為結束」「清除範圍」直接改寫那一行（`videoDOM` 的 `setRange`）：
  - 白板唯讀（AI 使用中）時不動作。
  - 那一行的文字已經變了時不動作。
- 「✎ 編輯影片」開視窗。
- `BlockWidget.destroy` 呼叫 `_destroy` 釋放播放網址；`estimatedHeight` 300。
- `PreviewHandlers.media(path)` 由 `Whiteboard` 提供。

**閱讀模式與其他 Markdown 顯示**（`src/lib/markdown.ts`）：

- 圖片 renderer 遇到影片時輸出 `<span class="wb-video-slot" data-video="JSON">🎬 影片：說明（範圍）</span>`。
- 白板閱讀模式用 `hydrateVideos` 換成播放器；離開閱讀模式或內容改變時釋放。
- 其他地方（對話、講義）只顯示文字。

**「🎬 影片」視窗**（`src/components/VideoDialog.tsx`）：

- 分頁：目前的影片（修改時）、💻 電腦、📘 這一講的影片、📎 對話附件（有影片附件時）、🔗 線上網址。
- 本機影片有預覽，可以「設為開始」「設為結束」；時間欄位接受「分:秒」或秒數。
- 把影片檔拖到或貼到白板上，會開這個視窗並帶入檔案（`Whiteboard.tsx` 的 `onDrop`、`onPaste`）。
- 按「完成並存檔」時 AI 剛好開始使用白板：`onSave` 丟出錯誤、視窗留著。已經複製好的檔案記在 `imported` 裡，再按一次不會重複複製。
- 插入時的 diff 點來源是新的 `EditSource` `"video"`（`src/lib/history.ts`，標籤「影片」）。

**存取與存放**（`src/session/boardVideo.ts`）：

- `boardVideo({ store, dir, chat, pack? })` 回傳 `BoardVideoAccess`：
  - `media(path)`：`safeMediaPath` 檢查路徑 → 檔案存在 → `mediaUrl`。桌面版是 asset 協定串流；瀏覽器版是 OPFS 的 lazy `File` → Blob 網址。
  - `importFile(file)`：存成 `media/<uid>-<原檔名>.<副檔名>`（`mediaFileName` 去掉空白、括號、`#` 等，最多 40 字），用 `writeBlob` 寫。
  - `localVideo(storePath)`：已經在這個資料夾裡的直接引用；別處的複製成 `media/c<chunkKey(來源路徑)>-<原檔名>`（`copiedMediaPath`），同一個來源只複製一次。
  - `importPack(path)` = `localVideo(packPath(...))`。
  - `packVideos()`：各講 `video.json` 的影片檔與線上影片，目前這一講在最前面；旁白投影片不列。
  - `attachmentVideos()`、`boardVideoPath(rel)`。
- 寫入排在 `<dir>/media` 自己的佇列（`enqueueSave`）。大檔不會擋住白板存檔；刪除專案或這一刷時，`waitForSavesUnder`、`blockWritesUnder` 依前綴比對，一樣涵蓋。
- 總導師沒有學習包（沒有「這一講的影片」分頁）。

**大檔的儲存層**（`src/storage/*`）：

- `FileStore` 新增三個可選方法：
  - `writeBlob(path, blob)`：串流寫入。
  - `copy(from, to)`：原生複製。
  - `size(path)`：不讀內容。
- 對應的輔助函式：`writeBlob`、`copyFile`、`fileSize`（沒有實作時退回 `writeBytes`／`readBlob`）。
- Tauri（`src/storage/tauri.ts`）：
  - `writeBlob`：`writeFile(tmp, blob.stream())` 再改名。
  - `copy`：plugin-fs `copyFile` 到暫存檔再改名。
  - `size`：`stat`。
  - `diskPath`：磁碟完整路徑，`fileUrl` 也改用它。
- OPFS（`src/storage/opfs.ts`）：
  - `writeBlob` 用 `createWritable().write(blob)`，失敗時 `abort`。
  - `copy` = `writeBlob(to, readBlob(from))`；`size` 讀 lazy `File`。
- 權限：`src-tauri/capabilities/default.json` 加 `fs:allow-copy-file`、`fs:allow-stat`。

**影片附件**（`src/attach/*`、`src/app/ChatAttachments.tsx`、`src/app/ChatPanel.tsx`）：

- `AttachKind` 新增 `"video"`（mp4、m4v、webm，或 MIME `video/mp4`、`video/webm`）；`Attachment.duration`。
- 大小上限：`maxBytesOf(kind)`，影片 500 MB、其他 30 MB。`.mov`、`.avi`、`.mkv` 等給「請轉成 MP4」的說明。
- 存檔：
  - `saveVideoAttachment` 用 `writeBlob`，不轉文字；失敗時刪檔並記入待刪清單。
  - 一般的 `saveAttachment` 拒收影片。
- `savePending` 先用 `videoDuration`（`<video>` 讀 metadata，8 秒逾時）讀長度。
- `attachmentUi.url`：影片用 `mediaUrl` 串流，不讀進記憶體；快取存 `{url, release}`；讀不到的不留在快取。
- 對話裡顯示「🎬 檔名（影片，長度，大小）」，點一下用 `<video>` 播放。
- `ChatPanel` 的 `ACCEPT` 加影片。

**匯出**（`src/export/*`）：

- `transformNote(markdown, figures, renderer, media?)` 對每一行影片：
  - 本機影片存在時：
    - 加入 `videos`（`{from, to}`）。同一個來源只放一次，檔名用 `exportVideoName`（原檔名，同名加編號）。
    - 截圖成功：`[![🎬 說明（範圍）](images/video-N.png)](media/x.mp4#t=a,b)`。
    - 截圖失敗：`[🎬 說明（範圍）](media/…)`。
  - 檔案不見：寫「🎬 說明（影片檔不見了：路徑）」。
  - 線上影片：`[🎬 說明（範圍）](帶起點的網址)`。
- `src/export/media.ts`：`attemptMedia(store, dir)` 提供 `exists`、`url`、`blob`、`diskPath`。
  - 獨立成小模組，`mentor/export.ts` 靜態引用它時，`run.ts` 才能維持動態載入。
- `src/export/run.ts` 的 `exportMarkdown`：
  - 複製 `videos`：桌面版用 `sink.copyIn(path, diskPath)` 原生複製；其他用 `sink.write(path, Blob)`。
  - 完整版的影片附件：白板上也用到的，`chat.md` 連到 `media/` 那一份（不複製兩次）；其他放 `appendix/`。
- `src/export/sinks.ts`：
  - `write` 接受 `Blob`：Zip 用 `STORE` 不壓縮；資料夾用 `writeFile(stream)`。
  - `FolderSink.copyIn`：plugin-fs `copyFile`。
- `src/export/render.ts` 的 `browserRenderer.videoFrame` 用 `posterFrame`：截開始時間那一格，沒有開始時間截第 1 秒，PNG，長邊 960。
- PDF（`src/export/print.ts` 的 `printVideos`）：把 `.wb-video-slot` 換成「截圖＋🎬 說明（範圍）＋檔名或網址」；檔案不見時照實寫。
- 總導師的匯出（`src/mentor/export.ts`）一樣帶 `media`。

**截圖**（`src/figure/videoFrames.ts`）：

- `captureFrames(url, times | (duration) => times, opts)`。
- 非 `blob:`／`data:` 網址時設 `crossOrigin = "anonymous"`。桌面版的 asset 協定是另一個來源，否則 canvas 會被鎖住（**桌面版未實測**，見 §7）。
- 每一步有逾時；沒有畫面的影片丟出錯誤。

**CSS**：`src/styles.css`（`.wb-video*`、`.wb-video-slot`）、`src/app/app.css`（`VideoDialog` 的 `.video-*`、PDF 的 `.pr-video*`）。

### 4.2 ② AI 插入影片（`insert_video`）

- 定義與執行：`src/agent/tools.ts` 的 `TOOL_DEFS.insert_video`、`insertVideo()`。
- 參數：`source`（必填）、`start`、`end`（秒數或分:秒）、`caption`（必填）、`insert_before_line`（必填）。
- `source` 有三種：
  - 學習包影片：`…/videos/<n>.txt`
  - 對話附件：`/this/attachments/<檔名>`；總導師也可以用各刷的 `attachments/`
  - 線上網址
- 影片資料掛在 VFS 上（`VFileVideo`，`src/agent/vfs.ts`）：
  - `{ kind: "file", store, duration? }`：學習包影片檔、影片附件
  - `{ kind: "online", url, start?, end? }`
  - `{ kind: "slides" }`：旁白投影片，不能插入
  - 設定的地方：
    - `vfsMounts.ts` 的 `addVideos`：讀 `video.json`，`resolveInside` 解析路徑。
    - `attach/agent.ts` 的 `attachmentFiles`：影片附件。
- 本機影片經 `host.videoFile(storePath)`（= `boardVideo.localVideo`）取得白板路徑：這一刷的附件直接引用，別處的複製進 `media/`。
- 學習包的線上影片沒給起訖時，沿用 `video.json` 的起訖。
- 錯誤照實說：不是影片網址、不是影片、旁白投影片、找不到、時間格式、結束不在開始之後、開始超過影片長度。
- 規則：
  - 唯讀模式不提供（`toolsForMode` 的 `attach` 清單，`opts.video && !readOnly`），拒絕訊息請 AI 在 reply 說明位置。
  - 算一次白板修改：`modifies`、`countEdit`，「教我下一段」「一步一步」的次數限制照算。
  - 嚴格模式不審查：不在 `REVIEW_TOOLS` 裡，是原始教材。
- `insertBlockLine`：從 `placeFigure` 抽出來的「獨立一行插入」，前後自動補空行。
- VFS 的 `list` 註明「影片，可以用 view_video 看、insert_video 插入白板」「線上影片，可以用 insert_video 插入白板」「旁白投影片」。`read` 影片附件時說明它是影片。
- 提示詞：
  - `src/agent/sessionPrompt.ts` 新增「═══ 影片 ═══」段：先 `search` 字幕找時間，`end` 抓到那段話講完；只是問問題時在 reply 說明位置就好。
  - `src/mentor/prompt.ts` 的工具清單。
- 接線：
  - `SessionView.tsx`、`MentorView.tsx` 的 `makeHost` 提供 `videoFile`：先 `guard()`，複製完再 `ensureActive(llm)`。
  - `loop.ts` 的 `toolOptions` 設 `video: !!host.videoFile`。

### 4.3 ③ AI 看影片（`view_video`）

- 定義與執行：`src/agent/tools.ts` 的 `TOOL_DEFS.view_video`、`viewVideo()`、`timedLines()`、`onlineVideoInfo()`。
- 參數：
  - `source`（必填）：VFS 路徑、白板上的路徑（`media/…`、`attachments/…`，經 `host.boardVideoPath` 轉成這一刷資料夾裡的路徑），或網址。
  - `start`（預設 0）
  - `end`（預設開始後 60 秒，不超過長度）
  - `frames`（1～12，預設 8）
- 讀資料的工具：所有模式都能用（`info` 清單），總導師也有。
- 字幕：學習包影片的 `videos/<n>.txt` 裡有時間標記的行（`[m:ss]`、`[第 n 頁 m:ss]`），取這一段的，包含開始前 5 秒內的那一句；最多 3000 字。
- 線上影片：只回傳學習包裡的標題與字幕（`ok: true`），提醒可以 `insert_video`。旁白投影片請 AI 改用 `read`。
- 實際讀影片在瀏覽器：`src/session/videoView.ts` 的 `videoViewer({ store, native, transcribe, signal })`。
  - **截圖（預設）**：
    - `frameTimes`：平均分布，每張至少隔 1 秒，最多 12 張。
    - `segmentOf`：決定範圍。
    - `captureFrames`：JPEG、長邊 768。
  - **語音辨識**（工具沒有字幕時，`hasText: false`）：
    - `src/figure/videoAudio.ts` 的 `segmentWav`：`decodeAudioData` 解整支影片的聲音 → 切出這一段 → `OfflineAudioContext` 轉 16 kHz 單聲道 → `encodeWav`（沿用 `src/lib/speech.ts`）。
    - 限制：檔案 ≤ 150 MB、一次最多 5 分鐘。整段靜音或沒有聲軌回傳 null。
    - 轉成文字：`src/attach/browser.ts` 的 `videoAsr(ai)`。
      - 設定 `videoAsr`（預設開）、有金鑰、不是免費模式時才有。
      - 和語音輸入共用 `asrTranscriber`（從 `voiceAccess` 抽出來，逾時說明加了 `hint` 參數）。
    - 辨識失敗：寫進 `notes`，畫面照樣回傳；`AbortError` 往外丟。
  - **直接看影片**：
    - 條件：設定 `videoInput: "native"`＋這一輪模型支援影片（`ModelCaps.video`，由 `input_modalities` 讀；`loop.ts` 把它放進 `TurnState.modelVideo`）＋檔案 ≤ 20 MB（`fileSize` 先查大小，不讀內容）。
    - 整支影片轉成 base64 data URL，放在 `ToolOutcome.videos`。
    - 不符合時改用截圖，並在 `notes` 說明原因。
- 工具結果：
  - 文字：範圍、全長、畫面時間、字幕／語音辨識、`notes`。
  - `images`：每張的說明是「路徑 m:ss」。
  - `videos`：直接看影片時。
  - 摘要：「看影片 路徑（a–b，N 張畫面）」。
- `src/agent/loop.ts`：
  - 原生工具協定：影片和圖片一起放進「【工具產生的圖片與影片】」那則訊息（`videoParts` → `video_url`）。
  - JSON 協定：放在觀察結果裡。
- `src/agent/openrouter.ts`：`ContentPart` 加 `video_url`；`ModelCaps.video`。
- `src/agent/context.ts`：估計大小時，一個 `video_url` 算 20,000 token。
- 設定（`src/lib/settings.ts`、`src/components/SettingsDialog.tsx`）：
  - `videoInput: "frames" | "native"`（預設 frames）、`videoAsr: boolean`（預設 true）。
  - 新的「🎬 AI 看影片」區塊；`videoAsr` 開著、語音輸入不是 ASR 時，在這裡也顯示「語音辨識模型」欄位。
- 接線：`SessionView.tsx`、`MentorView.tsx` 的 `makeHost` 提供 `viewVideo`（先 `guard()`，結束後 `ensureActive`）與 `boardVideoPath`。

---

## 5. 檔案對照表

### 5.1 新檔案（30 個）

| 檔案 | 階段 | 內容 |
|---|---|---|
| `src/agent/vfs.ts` | 1 | 虛擬檔案系統：list、read、search、view；`VFileVideo` |
| `src/agent/paging.ts` | 1 | 分段閱讀 |
| `src/agent/search.ts` | 1 | 關鍵字與正規表示式搜尋、排序、分頁、格式化 |
| `src/agent/searchWorker.ts` | 1 | 正規表示式的 Web Worker |
| `src/agent/semantic.ts` | 1 | 切段、向量服務、雜湊 |
| `src/agent/context.ts` | 1 | token 估計、有效門檻、修剪、快取標記、歷史分批 |
| `src/agent/summarize.ts` | 2 | 滾動摘要 |
| `src/session/vfsMounts.ts` | 1 | `/course`、`/this`、`/projects` 掛載 |
| `src/session/lectureDoc.ts` | 1 | 講義、題目文字、講義目錄 |
| `src/session/videoText.ts` | 1 | VTT 解析、影片字幕與旁白文字 |
| `src/session/chatText.ts` | 1 | 對話紀錄文字 |
| `src/session/scratchpad.ts` | 1 | 塗鴉牆 |
| `src/session/semanticIndex.ts` | 1 | 向量儲存、語意搜尋、學習包索引 |
| `src/session/indexJobs.ts` | 1 | 索引的背景工作 |
| `src/session/summary.ts` | 2 | `summary.json` |
| `src/app/IndexPanel.tsx` | 1 | 重建索引 UI |
| `src/components/SemanticSettings.tsx` | 1 | 語意搜尋設定 UI |
| `src/figure/video.ts` | 3 | 影片語法、時間 |
| `src/figure/videoFrames.ts` | 3 | 截圖 |
| `src/figure/videoAudio.ts` | 3 | 一段聲音 → WAV |
| `src/editor/videoBlock.ts` | 3 | 白板的播放器與線上卡片、閱讀模式 hydrate |
| `src/components/VideoDialog.tsx` | 3 | 「🎬 影片」視窗、`WhiteboardVideo` 介面 |
| `src/session/boardVideo.ts` | 3 | 白板影片的存取、複製、路徑檢查 |
| `src/session/videoView.ts` | 3 | `view_video` 的瀏覽器實作 |
| `src/export/media.ts` | 3 | 匯出時讀一刷的影片 |
| `src/agent/vfs.test.ts`、`context.test.ts`、`semantic.test.ts`、`memory.test.ts` | 1、2 | 測試 |
| `src/figure/video.test.ts` | 3 | 測試（24 個） |

### 5.2 修改的檔案（47 個）

| 檔案 | 改了什麼 |
|---|---|
| `src/agent/tools.ts` | 新工具定義與執行（VFS、語意搜尋、塗鴉牆、insert_video、view_video）；`editDiff`、`LATEST_BOARD_NOTE`；`insertBlockLine`；`WhiteboardHost` 新欄位（`vfs`、`semanticSearch`、`scratchpad`、`videoFile`、`viewVideo`、`boardVideoPath`）；`ToolOutcome.videos`；`TurnState.modelVideo` |
| `src/agent/loop.ts` | `TurnWindow`、trailer、`planHistory`、`MemoryOptions`、`HistorySummary`、`olderNoteOf`、`fixedTokens`、影片內容 |
| `src/agent/openrouter.ts` | `ModelCaps.contextLength`、`video`；`cache_control`；`prompt_tokens_details`；`video_url` |
| `src/agent/prompt.ts`、`sessionPrompt.ts` | 新工具說明、上下文順序、塗鴉牆、影片 |
| `src/agent/chemTools.ts` | `draw_chem` 插入後不再附整份白板（`boardView`），改附 `LATEST_BOARD_NOTE` |
| `src/mentor/data.ts`、`tools.ts`、`prompt.ts`、`MentorView.tsx`、`export.ts` | 總導師改用 VFS、只留統計工具、固定上下文、記憶、影片 |
| `src/app/SessionView.tsx` | 組 VFS、語意搜尋、塗鴉牆、記憶、影片的 host |
| `src/app/App.tsx`、`ProjectCover.tsx`、`ProjectView.tsx` | 匯入或更新學習包後自動建索引；封面頁的 `IndexPanel`（`ProjectView` 把語意搜尋設定傳給封面頁） |
| `src/app/ChatPanel.tsx`、`ChatAttachments.tsx` | 摘要分隔線、影片附件 |
| `src/attach/agent.ts`、`store.ts`、`types.ts`、`browser.ts` | VFS 附件、清單上限、影片附件、`videoAsr` |
| `src/components/Whiteboard.tsx` | `video` prop、🎬 按鈕、拖放與貼上影片、閱讀模式 hydrate |
| `src/components/SettingsDialog.tsx` | 上下文門檻、語意搜尋、AI 看影片 |
| `src/editor/livePreview.ts` | `"video"` 區塊 |
| `src/lib/markdown.ts` | 影片佔位 |
| `src/lib/history.ts` | `EditSource` `"video"` |
| `src/lib/settings.ts`、`secrets.ts`、`src-tauri/src/secrets.rs` | 新設定、向量服務金鑰 |
| `src/export/markdown.ts`、`run.ts`、`sinks.ts`、`render.ts`、`print.ts` | 影片匯出 |
| `src/storage/fs.ts`、`opfs.ts`、`tauri.ts`、`src-tauri/capabilities/default.json` | 大檔寫入、複製、大小、磁碟路徑 |
| `src/styles.css`、`src/app/app.css` | 影片與摘要的樣式 |
| `scripts/mentor-smoke.ts` | 總導師的冒煙測試腳本改用 VFS（`projectsMount`）與 `mentorTurnContext` |
| `src/agent/tools.test.ts`、`src/attach/attach.test.ts`、`src/mentor/mentor.test.ts`、`src/app/review-round6.test.ts` | 配合新行為修改的測試 |
| `SPEC.md`、`docs/user-guide.md` | 規格與使用教學 |

---

## 6. 已經做過的驗證

### 6.1 自動測試

- 594 個測試全部通過。第 3 階段的 `src/figure/video.test.ts` 涵蓋：
  - 語法互轉、拒絕不安全的路徑
  - 白板預覽的區塊判斷、Markdown 佔位
  - 影片附件的分類、大小、存檔
  - 大檔寫入與複製的退回路徑
  - 插入來源：`media/` 檔名、學習包同一支只複製一次、附件直接引用、路徑檢查
  - 匯出：截圖連結、去重、不見的檔案、線上連結、精簡版與完整版、附件連到 `media/`
  - `insert_video`、`view_video` 的各種來源與錯誤、唯讀模式
- 做過「故意改壞程式」的檢查，確認測試會失敗：
  - 白板預覽把影片判斷拿掉
  - 匯出時附件不連到 `media/`
  - 第 1、2 階段的 `readyPacks` 過濾、「trailer 不存進對話歷史」
  - 改完都已還原。

### 6.2 實際操作（內建瀏覽器，瀏覽器開發版，OPFS）

**第 1 階段**：
- 家教用 VFS 讀講義、搜尋、讀題目（沒有答案）、讀字幕。
- 總導師搜尋。
- 正規表示式在 2001 毫秒時停下。
- 語意搜尋：
  - 測試連線 2560 維；匯入後自動建索引 144 段。
  - 查「病人為什麼會一直流血…」命中 p05（0.76）與講義表格（0.72）。
- 連續改白板三次，快取命中 97～98%；開始時與最新白板的比對正常。

**第 2 階段**：
- 把門檻調低後，「較早的 15 輪對話已併進摘要」。
- 分隔線出現，`summary.json` 寫入；測完已把門檻改回 128000。

**第 3 階段**：
- 拖放 MP4 開出視窗並帶入檔案，預覽 3:01。
- 「設為開始」「設為結束」填入 0:12、20.4；存檔後播放器從 0:12 開始，播到 20.4 秒自動暫停。
- 「設為結束」改寫那一行；「編輯影片」帶入原值、改說明。
- 線上影片卡片正確；閱讀模式換成播放器與卡片。
- 匯出：
  - 真的截到 PNG（45 KB），影片以 Blob 複製，`note.md` 連結正確。
  - PDF 版面有截圖、範圍、檔名。
- 影片附件：長度 181.7 秒正確、存檔、串流播放；對話框接受影片。
- `insert_video`（真實模型 deepseek-v4.1-flash）：`list /this/attachments` → `insert_video`，白板寫入 `![中西匯通](attachments/<id>.mp4#t=10,20)`，播放器從 0:10 開始。
- `view_video`（真實模型＋真實語音辨識）：
  - 8 張截圖。
  - AI 正確讀出投影片標題「2-2 中西匯通」、副標，以及第二頁的表格與延伸問題。
  - 用了語音辨識轉出的旁白。
- `videoViewer` 直接測：4 張畫面＋10 秒 WAV，約 1 秒完成。

---

## 7. 沒有驗證到的地方

1. **桌面版（Tauri）完全沒有實際執行**，以下只做了 `cargo check`：
   - asset 協定的影片用 `crossOrigin="anonymous"` 畫到 canvas 會不會被鎖住。假設 Tauri 的 asset 協定會送 `Access-Control-Allow-Origin`；被鎖住的話截圖會失敗，匯出退回文字連結，`view_video` 會回報錯誤。
   - plugin-fs `writeFile` 接受 `ReadableStream`：串流寫入白板影片、影片附件、匯出到資料夾。
   - plugin-fs `copyFile` 從 AppData 複製到使用者選的匯出資料夾的權限範圍。
   - `stat`（`fs:allow-stat`）。
   - 向量服務金鑰存進系統安全儲存（`embedding-key`）。
2. **「直接看影片」模式沒有實測**：手邊的模型不支援影片輸入。OpenRouter `video_url` 的格式照文件寫，未經實際請求確認。
3. **學習包裡的影片檔（`kind: "file"`）只有單元測試**：測試包的影片都是旁白投影片。
4. 語音辨識：
   - 長段落（接近 5 分鐘）沒有實測；逾時是 20 秒＋40 秒，可能不夠。
   - 只測了約 20 秒的段落。
5. 快取命中率曾經有一次偏低，可能是 OpenRouter 換了供應商，沒有追到底。

---

## 8. 建議檢查的重點

### 8.1 權限邊界（AI 看得到什麼）

- `courseMount`、`loadProblemDoc`、`attemptText` 是否真的不會帶出參考答案與詳解（`answer.md`、題目 front matter 裡的答案欄位）。
- 語意搜尋的索引範圍是否和掛載一致（不會把答案或塗鴉牆算進向量）。
- 塗鴉牆：不匯出、總導師不讀、步驟紀錄不顯示內容。
- `view_video` 的白板路徑（`boardVideoPath` → `safeMediaPath`）、`videoRefOf`、`normalizeVPath`、`resolveInside`：有沒有辦法讀到這一刷資料夾以外的檔案。
- 學習包、附件的內容是資料，不是指令：提示詞有沒有讓 AI 照著檔案裡的文字做事的風險。

### 8.2 資料安全

- 存檔佇列：
  - `media/` 用自己的佇列（`<dir>/media`）；刪除專案或這一刷時，依前綴比對是否一定涵蓋。
  - 塗鴉牆、`summary.json` 的寫入在停止或關閉後被擋掉。
- Tauri 的 `writeBlob`、`copy` 先寫暫存檔再改名；失敗時暫存檔會不會殘留。OPFS 的 `createWritable` 失敗時有沒有 `abort`。
- `localVideo` 的去重：檢查存在與複製在同一個佇列工作裡。同時插入同一支影片兩次會不會出錯。
- 白板上刪掉影片那一行時，`media/` 的檔案**刻意不刪**（↶ 復原還要用），刪除這一刷時才一起刪。孤兒檔會累積，這是已知的取捨。
- 學習包更新後，已經複製進 `media/` 的那一份不會跟著更新（依來源路徑去重）。

### 8.3 記憶體與大檔

會把整支影片讀進記憶體的地方，應該只有：
- 直接看影片（≤ 20 MB）
- 語音辨識（≤ 150 MB；`decodeAudioData` 需要整個檔案）
- 匯出成 .zip（瀏覽器版／Android 的 `ZipSink`）

請確認：
- 其他路徑（播放、插入、匯出到資料夾、附件存檔）是否都走串流或原生複製。
- `fileSize` 是否在讀內容之前先擋掉太大的檔案。
- 截圖用的 `<video>`、Blob 網址是否都有釋放：
  - `captureFrames` 的 `finally`
  - `videoBlock` 的 `destroy`
  - `VideoDialog` 預覽的 `release`
  - `hydrateVideos` 回傳的清理函式
  - `attachmentUi.dispose`

### 8.4 停止與 AI 鎖定

- `view_video`、`insert_video`、`semantic_search`、摘要：長時間的 await（複製、截圖、語音辨識、向量）之後有沒有 `ensureActive`；`AbortError` 有沒有被吞掉。
- 學生在 AI 使用白板時：
  - 「設為開始／結束」不改（`view.state.readOnly`）。
  - 「🎬 影片」視窗按存檔時丟出錯誤、視窗留著。

### 8.5 上下文與快取

- 同一輪的訊息只往後加；trailer 不存進 `messages`。
- `trimToolResults` 只改舊的工具結果，最近 2 個保留。
- 工具產生的圖片與影片訊息（`win.record`）也會被修剪成一行。
- 改白板的工具全部只回傳 diff（包括化學工具、插入圖、`insert_video`），最後面一定附上最新白板。
- `planHistory` 的預算：固定部分很大時，`MIN_HISTORY_BUDGET` 是否合理；摘要寫入失敗（`save` 丟錯）時的行為。
- 影片的 token 估計是固定 20k，可能偏差很大。

### 8.6 UI 細節（已知、可討論）

- `BlockWidget.eq` 比較 `from`：在影片上面打字時，播放器會重建、重新載入影片。行為正確，但每打一個字就重新建立一次播放網址。
- 模型不能讀圖（`supportsImages` 為 false）時，`view_video` 的截圖會被 loop 丟掉，但工具文字仍寫「見後面的圖片」。
- AI 用 `insert_video` 插在文末時，可能留下兩個空行（`insertBlockLine` 依前後行補空行）。
- `view_video` 對旁白投影片只能請 AI `read` 旁白，看不到投影片的圖。

### 8.7 其他

- `ASR` 的逾時說明加了 `hint` 參數：語音輸入時保留「或到「設定」改用瀏覽器內建」，看影片時不加。
- `src/export/media.ts` 獨立出來是為了不破壞 `run.ts` 的動態載入（build 警告已消失）。
- SPEC §9.2 裡「第 1、2、3 段的實作」三節是這次的實作備註；§12.8 是第 1、2 階段的規格與實作調整（例如對話歷史的預算改成有效門檻的一半）。

---

## 9. 第二輪審查（2026-11-20）的修正

決定：Q52 目前的白板不進語意搜尋（改 SPEC）；Q53 匯出失敗改寫那一行＋完成時列出；Q54 摘要每批最多約 3.2 萬 token；Q55 時間到 0.1 秒（`1:30.5`）；Q56 Tauri 的 `writeBytes` 一起修；Q57 壞掉的 `summary.json` 備份後重新開始。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1 [P1] | `setCurrentSemantic`：設定改變時停止用舊設定的索引工作；`guardedEmbed` 每一批送出前再確認 | `session/indexJobs.ts`、`agent/semantic.ts`、`app/App.tsx`、`SessionView`、`MentorView` | `agent/semantic.test.ts` |
| 2 | `restartPackIndex`：更新學習包時停止舊工作、等它結束、用新版重建 | `session/indexJobs.ts`、`app/App.tsx` | 同上 |
| 3 | 簽章加服務網址；向量長度不同時當成缺少；重建時先探測 | `agent/semantic.ts`、`session/semanticIndex.ts` | 同上 |
| 4 | SPEC 改寫（Q52） | `SPEC.md` §12.8 | — |
| 5 | 分批摘要（`SUMMARY_BATCH_TOKENS`），每批成功就存檔 | `agent/loop.ts` | `agent/memory.test.ts` |
| 6 | 修剪時保留最近 2 個工具結果那一步的圖片與影片（`StepRecord.step`、`media`） | `agent/context.ts`、`agent/loop.ts` | `agent/context.test.ts` |
| 7 | `timeText`、`parseClock` 接受小數；自動帶入的欄位換影片時跟著換 | `figure/video.ts`、`components/VideoDialog.tsx` | `app/review-desktop-phases.test.ts` |
| 8 | `isMediaFileUrl`：看副檔名，不管有沒有 `#t=` | `pack/onlineVideo.ts`、`figure/video.ts` | 同上 |
| 9 | `hasText(start, end)`：看這一段有沒有字幕 | `agent/tools.ts`、`session/videoView.ts` | `figure/video.test.ts` |
| 10 | `captureFrames` 接收停止訊號；轉語音前後檢查 | `figure/videoFrames.ts`、`session/videoView.ts` | `app/review-desktop-phases.test.ts` |
| 11 | 先複製影片再寫 `note.md`；失敗的行改成文字、不放截圖；`ExportResult.warnings`，匯出視窗列出 | `export/markdown.ts`、`export/run.ts`、`app/ExportDialog.tsx`、`i18n/zh-TW.ts` | 同上 |
| P3 暫存檔 | `TauriStore.viaTemp`：寫入、串流寫入、複製失敗時刪暫存檔 | `storage/tauri.ts` | 同上 |
| P3 附件同名 | 加編號直到不重複（不分大小寫） | `attach/agent.ts` | 同上 |
| P3 起點 | `view_video` 時間寫錯回報錯誤，不當成 0 | `agent/tools.ts` | 同上 |
| P3 本機網址 | 只認 `localhost`、`::1`、`127.x.x.x` | `agent/semantic.ts` | `agent/semantic.test.ts` |
| Q57 | 壞掉的 `summary.json` 備份成 `.corrupt-<雜湊>`，當成沒有摘要 | `session/summary.ts`、`session/attempts.ts`（`contentHash` 改成 export） | `agent/memory.test.ts` |

驗證：tsc 無錯誤；66 個測試檔、610 個測試全部通過；build 成功；`cargo check` 成功。做了 7 個「故意改壞」檢查（影片視窗、分段字幕、匯出失敗、修剪、撤回同意、分批摘要、壞掉的摘要檔），測試都抓得到，改完已還原。桌面版仍未實際執行（§7 不變）。

---

## 10. 第三輪審查（2026-11-20）的修正

決定：Q58 單一輪超過摘要上限時只留開頭和結尾；Q59 程式碼區塊裡的圖檔也不轉換（舊行為一起修）；Q60 影片視窗「動過的欄位是使用者的」＋換分頁不帶上一支的值。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1 | 設定「版本」：每次對象改變（包括撤回）換版本並中止舊版本送到一半的請求；`guardedEmbed` 記住建立時的版本，每一批都檢查。中止時丟「設定已變更」，自己按的停止仍是 AbortError | `session/indexJobs.ts` | `app/review-desktop-phases-3.test.ts` |
| 2 | 「直接看影片」讀長度時接收停止訊號；讀檔、編碼前後檢查 | `session/videoView.ts` | 同上 |
| 3 | `owned`（使用者動過的欄位）、`applyAuto`、`switchTab` | `components/VideoDialog.tsx` | 同上 |
| 4 | `findAttachment` 先用虛擬檔名（和 `view`、`list` 一致），也接受 `/this/attachments/…` | `attach/agent.ts` | 同上 |
| 5 | 匯出時程式碼區塊原樣保留（影片與圖檔都不轉換）；沒有結尾的區塊之後全部算程式碼 | `export/markdown.ts` | 同上 |
| 6 | `transformNote` 回傳 `missing`，匯出完成時列出 | `export/markdown.ts`、`export/run.ts` | 同上 |
| 7 | `fitTurnForSummary`：單一輪超過上限時，學生訊息與回覆只留開頭和結尾 | `agent/loop.ts` | 同上、`agent/memory.test.ts` |

驗證：tsc 無錯誤；67 個測試檔、621 個測試全部通過；build 成功；`cargo check` 成功。8 個「故意改壞」檢查都抓得到：第 1 項的「每一批檢查版本」一開始沒抓到，補了「第一批已經回來才撤回又再同意」的測試後抓到。改完都已還原。桌面版仍未實際執行。

## 11. 第四輪審查（2026-11-20）的修正

決定：Q61～Q65 都照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q61） | 學習包影片的副本檔名加上來源檔大小（`copiedMediaPath(path, size)`）：學習包更新、同一個路徑換成新版時另存一份，白板上原本那行仍指向插入當時的版本。路徑、大小都相同但內容不同時仍會沿用（影片檔幾乎不會） | `session/boardVideo.ts` | `app/review-desktop-phases-4.test.ts`、`figure/video.test.ts` |
| 2（Q62） | 匯出改用白板顯示時同一個 markdown-it 判斷哪幾行是程式碼（`pack/markdown.ts` 新增 `codeBlocks`，和學習包檢查器共用 `codeRegions`）：``` 後面帶屬性、縮排程式碼、引文與列表裡的程式碼都原樣保留。工具圖等看 ``` 後的第一個字（和白板一樣）；在引文、列表裡的圖片保留前面的 `> `、縮排 | `export/markdown.ts`、`pack/markdown.ts` | 同上 |
| 3（Q63） | 白板的線上影片網址不帶時間：`splitOwnRange`（拿掉網址自己的時間）、`explicitRange`（和給的起訖合併，規則同 §5.5）。影片視窗存檔時拿掉、貼上網址或選學習包影片時把網址的時間帶進欄位；`insert_video` 一樣；`videoRefOf` 讀到帶時間的網址時併進起訖；`onlineOpen` 再保險一次 | `pack/onlineVideo.ts`、`figure/video.ts`、`components/VideoDialog.tsx`、`agent/tools.ts` | 同上 |
| 4（Q64） | 附件名稱只看比它早附的附件（拿掉「避開後面附件原名」的規則），之後再附檔案不會改變舊附件的名稱；後附的撞名時自己加編號。「之前的附件」清單用全部附件算的名稱；對話紀錄的「（附上：…）」也用這個名稱 | `attach/agent.ts`、`app/SessionView.tsx`、`mentor/MentorView.tsx` | 同上 |
| 5（Q65） | `charsWithinTokens`：和 `estimateTokens` 同一套算法逐字累計（不切開表情符號）；`clipMiddle` 依 token 取開頭與結尾，不依字元比例；工具動作的清單最多佔一成 | `agent/context.ts`、`agent/loop.ts` | 同上 |

附帶的行為變化：
- 對話紀錄的「（附上：…）」改用工具認得的名稱；因為名稱固定，之前輪次的文字不會因為新附件而改變（提示快取不受影響）。
- 白板上已經有、網址帶時間的線上影片（例如直接打字寫的），重新存檔時網址會變成不帶時間、起訖寫進標題。

驗證：tsc 無錯誤；68 個測試檔、634 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。15 個「故意改壞」檢查都抓得到：「之前的附件清單用自己算的名稱」一開始沒抓到，因為名稱固定之後，只有這一則不是最後附的（例如重新產生較早的回覆）才會不同；補了這種情況的測試後抓到。改完都已還原。桌面版仍未實際執行。

## 12. 第五輪審查（2026-11-20）的修正

決定：Q66、Q67、Q69 照建議修正，Q67 連圖檔一起改；Q68、Q70 不處理。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q66） | AI 看得到的附件名稱一律是虛擬檔名（`withFileName`）：`/this/chat.md` 的「（附上：…）」、`view` 的回覆與圖片標籤、附件的檔案標題、這一輪的附件說明與文件目錄、`insert_chat_image` 的訊息（`image()` 多回傳 `file`；白板上預設的說明仍用原本的檔名） | `session/chatText.ts`、`attach/agent.ts`、`agent/tools.ts` | `app/review-desktop-phases-5.test.ts` |
| 2（Q67） | 匯出的影片與圖檔不限整行：每一行用 `IMAGE_RE` 找圖片語法（行內程式碼先遮掉、跳脫的略過），再和 markdown-it 解析出的圖片依序比對（`imageRuns`、`isBoardImage`），確認白板真的當成圖片才原地換掉。`ExportVideo.uses` 多記 `text`（換成的那一段）；複製失敗時 `run.ts` 只換掉那一段 | `export/markdown.ts`、`export/run.ts` | 同上、`figure/video.test.ts` |
| 3（Q69） | `splitOwnRange`：直接的影音檔網址 `#` 後面整段拿掉（有 `t` 時讀出起訖），打開時起訖一定加得上去 | `pack/onlineVideo.ts` | 同上 |

不處理：
- Q68（舊規則記下的附件名稱）：已 commit 的版本（`8ca9b88`）沒有附件編號，AI 只看過原始檔名；「上一版」的編號規則只存在這次還沒 commit 的開發版，沒有使用者資料。
- Q70（舊命名的副本再複製一次）：`session/boardVideo.ts` 從沒 commit 過，舊命名的副本只存在開發時的測試資料。

驗證：tsc 無錯誤；69 個測試檔、644 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。12 個「故意改壞」檢查都抓得到：「不和 markdown-it 交叉比對」一開始沒抓到，因為測試的那一段沒有真正的圖片、整段直接略過；改成同一段裡也有真正的影片後抓到。改完都已還原。桌面版仍未實際執行。

## 13. 第六輪審查（2026-11-20）的修正

決定：Q71～Q76 都照建議；Q75 App 與 skill 的 Python 一起改。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q71） | 表格的儲存格 markdown-it 不記行號：`imageRuns` 用所在那一列（前一個有行號的 token）的行號，同一列的儲存格併成一段 | `export/markdown.ts` | `app/review-desktop-phases-6.test.ts` |
| 2（Q72） | `IMAGE_RE` 也認參照式 `![說明][名稱]`、`![說明][]`、`![名稱]`；名稱用 `referenceKey`（markdown-it 的 `normalizeReference`）對回 `parseMarkdownWithReferences` 解析出的定義（網址寫在下一行也可以）。定義那一行留著 | `export/markdown.ts`、`lib/markdown.ts` | 同上 |
| 3（Q73） | 改成整段（`convertRun`）一起處理：行內程式碼整段一起遮（跨行的也遮到），再依序對 markdown-it 的圖片 | `export/markdown.ts` | 同上 |
| 4（Q74） | `VideoUse` 記下確切位置（`line`、`col`）；複製失敗時 `run.ts` 只換那個位置（先確認那裡的文字相同），同一行從右往左換 | `export/markdown.ts`、`export/run.ts` | 同上 |
| 5（Q75） | 路徑結尾是影音檔副檔名的直連，不管在哪個網站都先判斷成直接的影音檔：`onlineStartStyle`、`splitOwnRange`，以及 skill 的 `_common.py` `online_start_style`（同一組網址兩邊結果相同，測試裡列出） | `pack/onlineVideo.ts`、`skills/ai-tutor-skill/scripts/_common.py` | 同上 |
| 6（Q76） | 段裡沒對到的影片與圖檔列進 `unconverted`，匯出完成時列在警告 | `export/markdown.ts`、`export/run.ts` | 同上 |

還認不出來的寫法（會列在完成的警告）：說明裡有中括號（`![說明 [註] 文字](…)`）、圖片語法本身跨行、目標用 `<>` 包起來又含空白。

驗證：tsc 無錯誤；70 個測試檔、655 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功；`_common.py` 對同一組網址的結果和 App 相同。12 個「故意改壞」檢查都抓得到（App 11 個、`_common.py` 改回舊順序 1 個）：「同一行從右往左換」一開始沒抓到，因為測試裡換掉前後的文字剛好一樣長、位置沒有跑掉；把第一支影片的路徑改長之後抓到。改完都已還原。桌面版仍未實際執行。

## 14. 第七輪審查（2026-11-20）的修正

決定：Q77～Q81 都照建議；Q79、Q80 用同一個根本解法。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q79、Q80，根本解法） | `lib/markdown.ts` 新增 `markdownSpans`：另一個和顯示時同設定的 markdown-it，包住 `image`、`link`、`autolink` 三個行內規則，記下每個 token 在 inline content 的 `[開始, 結束)`（連結另記標籤結尾 `labelEnd`），再對回原文的行與字（段落：每一行內容是原文那一行的結尾；表格：依序在那一列裡找儲存格內容），並確認原文那裡真的是這一段。匯出不再自己用規則找圖片語法：拿掉 `IMAGE_RE`、`maskInlineCode`、`imageRuns` 與依序比對 | `lib/markdown.ts`、`export/markdown.ts` | `app/review-desktop-phases-7.test.ts` |
| 2（Q78） | 連結（一般與參照式）連到這一刷圖檔、本機影片時，只換網址那一段（`labelEnd` 到結尾）：圖檔 → `images/_source/x.svg`，影片 → `media/…`；只被連結的檔案也匯出；連結標題照留 | `export/markdown.ts` | 同上 |
| 3（Q77） | 紅筆：markdown-it 的確切位置（圖片整段、連結網址、`<網址>`）加上備用規則（圖片語法、`](…)`、`][…]`、網址）都不包；參照式定義的那一行整行不包。輸出 PDF 用同一段程式 | `export/redPen.ts` | 同上 |
| 4（Q81） | 完成畫面標題改成「匯出完成，有 N 項要注意：」（`export.warnings`）；「筆記裡改成文字說明」移到影片複製失敗那一條 | `i18n/zh-TW.ts`、`app/ExportDialog.tsx`、`export/run.ts` | 同上、`app/review-desktop-phases.test.ts`、`app/review-desktop-phases-5.test.ts` |

附帶的行為變化：說明裡有中括號的圖片（`![說明 [註] 文字](…)`，上一輪列為認不出來）現在照常轉換；還對不回位置的只剩圖片語法本身跨行（會列在完成的警告）。

開發時遇到的問題：markdown-it 遇到圖片前面有文字時，會先把累積的文字寫成一個 text token，所以位置一開始記到了文字 token 上（只有段落開頭的圖片換得到）；改成從新增的 token 裡找圖片或 `link_open`。

驗證：tsc 無錯誤；71 個測試檔、668 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。15 個「故意改壞」檢查抓到 14 個：
- 紅筆的兩層保護（確切位置、備用規則）一開始只拿掉其中一層都測不出來（彼此重疊）。補了「網址裡有成對的括號」（只有確切位置擋得住）與「圖片語法本身跨行」（只有備用規則擋得住）兩個案例後，兩種都抓得到。
- 沒抓到的是 `markdownSpans` 最後「確認原文那裡真的是這一段」的防呆檢查：找不到會讓位置算錯的寫法，留著當保險。

改完都已還原。桌面版仍未實際執行。

## 15. 第八輪審查（2026-11-20）的修正

決定：Q82～Q85 都照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q82） | 解析器另外包住 block 的 `reference` 規則，記下每個參照式定義涵蓋的行（`markdownLayout().definitions`）。紅筆標記落在定義的任何一行，都不包起來，註腳放在整個定義的下一行 | `lib/markdown.ts`、`export/redPen.ts` | `app/review-desktop-phases-8.test.ts` |
| 2（Q83） | 包住 block 的 `table` 規則，記下每一列內容在原文從哪裡開始（`bMarks + tShift`）；`tableCells` 照 markdown-it 的 `escapedSplit` 切欄並記下每個字的位置，儲存格依序對到那一格（不再在整列裡搜尋）。`MarkdownSpan.inTable`：換上去的文字用 `escapePipes` 把「|」寫成 `\|`；複製失敗的說明也一樣（`VideoUse.pipes`） | `lib/markdown.ts`、`export/markdown.ts`、`export/run.ts` | 同上 |
| 3（Q84） | 連到影片的連結也記下用到的地方（`VideoUse.kind = "link"`：整個連結與連結文字，位置算上同一行前面換過的長度；連結文字跨行時是 `linkTail`）。複製失敗時換成「連結文字（影片沒有匯出：原因）」 | `export/markdown.ts`、`export/run.ts`、`lib/markdown.ts`（`linkStart`） | 同上 |
| 4（Q85） | 圖檔路徑比對前去掉開頭與中間的 `./`（`tidyPath`）；`videoRefOf` 的本機影片路徑也一樣 | `export/markdown.ts`、`figure/video.ts` | 同上 |

附帶的行為變化：`\![說明](media/a.mp4)`（跳脫了「!」）在白板上是一個連到影片的連結，第八輪起也照 Q78、Q84 處理；第五、六、七輪的測試照這個行為更新（第六輪「內容相同的範例」改放進行內程式碼，維持原本要測的「位置不會換錯」）。

驗證：tsc 無錯誤；72 個測試檔、680 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。13 個「故意改壞」檢查抓到 12 個；沒抓到的是「切出來的儲存格內容和 markdown-it 一致」的防呆檢查（切欄的方法照抄 markdown-it，找不到會不一致的寫法，後面還有一層原文比對），留著當保險。改完都已還原。桌面版仍未實際執行。

## 16. 第九輪審查（2026-11-20）的修正

決定：Q86～Q89 都照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q86） | 紅筆另起一行的註腳：加上區塊第一行的引文符號與縮排（`contPrefix`，清單符號換成空白）；程式碼、公式、參照式定義之後、下一行不是空行時再空一行。另外修正原本就有的問題：紅筆認程式碼區塊只看行首的 ```，引文裡的程式碼區塊沒認出來、紅色標記插進程式碼裡；改用 markdown-it 的 `fence`、`code_block`、`math_block` | `export/redPen.ts` | `app/review-desktop-phases-9.test.ts`、`export/redPen.test.ts` |
| 2（Q87） | `normalizeNewlines`（CRLF、CR → LF）：`markdownLayout`、`transformNote`、`applyRedPen` 一開始都先統一 | `lib/markdown.ts`、`export/markdown.ts`、`export/redPen.ts` | 同上 |
| 3（Q88） | `MarkdownSpan.parentLink`：圖片在連結文字裡時記下外層的 `link_open`。連結文字裡的影片匯出成「🎬 說明」（`VideoUse.kind = "inner"`；外層連到同一支時 `outerSame`）。複製失敗改由 `replaceFailedUses` 處理：同一行從右往左、外層連結裡已經換過的長度跟著算，`outerSame` 的裡層不動（原因只寫一次） | `lib/markdown.ts`、`export/markdown.ts`、`export/run.ts` | 同上 |
| 4（Q89） | `markdownLayout().tables`：紅筆用它判斷表格的列（引文裡的、沒有外框 `|` 的都算），編號放進最後一格；分隔列的標記不包、編號放到表頭那一列 | `lib/markdown.ts`、`export/redPen.ts` | 同上 |

附帶的行為變化：程式碼、公式區塊之後的紅筆註腳行，下一行不是空行時會多一個空行（`export/redPen.test.ts` 的預期跟著更新）。

驗證：tsc 無錯誤；73 個測試檔、692 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。12 個「故意改壞」檢查都抓得到：「紅筆一開始先統一換行」一開始沒抓到（後面的匯出也會統一一次），補上「紅筆輸出不含 CR」的檢查後抓到。改完都已還原。桌面版仍未實際執行。

## 17. 第十輪審查（2026-11-20）的修正

決定：Q90～Q93 都照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q90） | `linkUrl`：寫進 Markdown 連結的網址把 `(`、`)`、空白、`<`、`>` 編碼回去（線上影片連結、連到圖檔與影片的連結）。匯出前網址會解碼（`%29` → `)`），瀏覽器的網址格式也不會把括號編碼回去 | `export/markdown.ts` | `app/review-desktop-phases-10.test.ts` |
| 2（Q91） | `blockEnds` 另外回傳縮排程式碼的外層前綴：原文 = 外層的 `> ` 與縮排 + 程式碼的四格 + 內容（用 markdown-it 的內容長度算），插入的註腳行只沿用外層的部分 | `export/redPen.ts` | 同上 |
| 3（Q92） | 連到同一支本機影片、自己沒寫起訖的外層連結，用連結文字裡那支影片的起訖（`innerOf`）；外層有寫的照外層的 | `export/markdown.ts` | 同上 |
| 4（Q93） | `markdownLayout().tableInsert`：表頭與資料列最後一個會顯示的格子（表頭的欄數）內容結尾的位置（`tableCells` 另記每一格的開頭，空格子用）。紅筆的表格編號和紅色標記放在同一批、從右往左套 | `lib/markdown.ts`、`export/redPen.ts` | 同上 |

驗證：tsc 無錯誤；74 個測試檔、703 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。9 個「故意改壞」檢查都抓得到：「表格編號和紅色標記的套用順序」一開始沒抓到（測試裡的紅色標記剛好在編號左邊，順序不影響結果），補了紅色標記在編號右邊（多寫的那一欄）的案例後抓到。改完都已還原。桌面版仍未實際執行。

## 18. 第十一輪審查（2026-11-20）的修正

決定：Q94～Q97 都照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q94） | `linkSafeUrl`（從匯出的 `linkUrl` 搬到 `figure/video.ts` 共用）：`videoLine` 寫線上影片時先編碼網址的括號、空白、`<`、`>`。影片視窗、`insert_video` 都經過 `videoLine` | `figure/video.ts`、`export/markdown.ts` | `app/review-desktop-phases-11.test.ts` |
| 2（Q95） | `blockEnds` 另外回傳 `openFence`：最後一個程式碼區塊沒有結尾圍欄、後面只剩空行時，結尾圍欄（第一行的 `> `、縮排 + 原本的圍欄符號）。紅筆在最後一行之後要加註腳行或註腳內容時，先補上（`$$` 沒有結尾時本來就不算公式，不用處理） | `export/redPen.ts` | 同上 |
| 3（Q96） | 本機：外層連結有沒有寫時間改看網址有沒有 `#t=`（`#t=0` 也算有寫）。線上：外層連到同一支（拿掉時間後同一個網址）而且自己沒有時間時，連結改成帶上裡面那支起訖的網址 | `export/markdown.ts` | 同上 |
| 4（Q97） | `markdownLayout().tableHidden`：資料列多寫的欄從哪裡開始。紅筆標記碰到那裡就不包起來，編號放進最後一個會顯示的格子 | `lib/markdown.ts`、`export/redPen.ts` | 同上、`app/review-desktop-phases-10.test.ts` |

附帶的行為變化：第十輪 #4 的「紅色標記在多寫的那一欄」測試原本預期照樣包起來，改成新的行為（編號放進第二欄）。因為多寫的欄不再包紅色標記，表格列上不會再有「紅色標記在編號右邊」的情況，第十輪「套用順序」那個改壞檢查的情境已經不存在（程式仍是從右往左套）。

驗證：tsc 無錯誤；75 個測試檔、714 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。10 個「故意改壞」檢查都抓得到，改完都已還原。桌面版仍未實際執行。

## 19. 第十二輪審查（2026-11-20）的修正

決定：Q98、Q99 都照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q98） | `blockEnds` 改成回傳每一個沒有結尾圍欄的程式碼區塊（`openFences`：區塊最後一行 → 結尾圍欄、是不是延伸到文件結尾）。紅筆要緊接在區塊後面加註腳行時，在區塊最後一行後面、「🖍」之前補上結尾圍欄；延伸到文件結尾的，文件結尾要加註腳內容時也補。不再只看文件最後一行（文末多一個換行時區塊在前一行就結束；引文裡的區塊在引文結束的地方結束） | `export/redPen.ts` | `app/review-desktop-phases-12.test.ts` |
| 2（Q99） | `sameUrl`：比對裡外是不是同一支線上影片時，兩邊先整理成瀏覽器的標準寫法（`new URL().href`） | `export/markdown.ts` | 同上 |

驗證：tsc 無錯誤；76 個測試檔、720 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。5 個「故意改壞」檢查抓到 4 個；沒抓到的是「外層有沒有自己的時間」也改用 `sameUrl`：網址沒有時間時拿掉時間的函式會原樣回傳，直接比對本來就對，兩種寫法沒有差別，所以改回直接比對並加上說明。改完都已還原。桌面版仍未實際執行。

## 20. 第十三輪審查（2026-11-20）的修正

決定：Q100、Q101 都照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q100） | `contPrefix` 的規則改成清單符號與引文符號任意順序、任意層數交錯（原本只認「引文在外、清單在內」，`- > ` 算成兩個空白、漏了 `>`） | `export/redPen.ts` | `app/review-desktop-phases-13.test.ts` |
| 2（Q101） | `hasOwnTime`：和 `splitOwnRange` 共用 `scanOwnRange`，直接看網址裡有沒有時間參數（就算是 0）。外層線上影片連結改用它判斷有沒有自己的時間；上一輪「網址沒有時間就原樣回傳」的推論不成立（影音檔網址的 `#` 後面整段拿掉，`#intro` 也會改到網址） | `pack/onlineVideo.ts`、`export/markdown.ts` | 同上 |

驗證：tsc 無錯誤；77 個測試檔、725 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。4 個「故意改壞」檢查都抓得到，改完都已還原。桌面版仍未實際執行。

## 21. 第十四輪審查（2026-11-20）的修正

決定：Q102 照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q102） | 「網址有沒有自己的時間」改成讀得出秒數才算（0 也算）：`scanOwnRange` 依解析出的起點、結束判斷，不再看參數名稱；本機影片的外層連結改用 `hasLocalTime`（`#t=` 後面的開始或結束是數字才算）。空白的 `#t=`、`?t=` 或讀不出秒數的，帶上裡面那支的起訖 | `pack/onlineVideo.ts`、`export/markdown.ts` | `app/review-desktop-phases-14.test.ts` |

驗證：tsc 無錯誤；78 個測試檔、728 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。3 個「故意改壞」檢查都抓得到，改完都已還原。桌面版仍未實際執行。

## 22. 第十五輪審查（2026-11-20）的修正

決定：Q103 照建議。

| # | 修正 | 檔案 | 測試 |
|---|---|---|---|
| 1（Q103） | `hasTimeRange`：和 `parseTimeRange` 共用同一個規則（`TIME_RANGE_RE`），整段寫法有效、至少有開始或結束才算寫了時間。本機影片外層連結的 `hasLocalTime` 改用它（上一輪另寫的判斷只要一端是數字就算，和白板讀時間的規則不一致）。線上影片的 `hasOwnTime` 本來就和讀取共用 `scanOwnRange` | `figure/video.ts`、`export/markdown.ts` | `app/review-desktop-phases-15.test.ts` |

驗證：tsc 無錯誤；79 個測試檔、731 個測試全部通過；build 成功（只有原本就有的 `chem/render.ts` 警告）；`cargo check` 成功。2 個「故意改壞」檢查都抓得到，改完都已還原。桌面版仍未實際執行。
