# LLM Rerank 與設定頁分標籤：修改說明（給檢查者）

> 2026-11-24 整理。這份文件說明 `main` 上**還沒 commit** 的修改（上一個 commit 是 `3dd12f6`，快速學習）。
> 規格以 `SPEC.md` §12.8（語意搜尋：設定頁、新的「LLM Rerank」一段、沒有內容的檔案）與 §16.1（設定頁分標籤）為準。
> 規模：新檔 4 個（`src/agent/rerank.ts`、`rerank.test.ts`、`src/components/settingsTabs.test.ts`、這份文件）；改動 22 個檔案（含測試約 540 行）。`SettingsDialog.tsx` 的差異看起來很大，大部分是原本的內容搬進各個標籤、縮排變了。
> **另一個 AI 複查了兩次（2026-11-24）**：第一次找到 3 個 P2（Rerank 會跟著重新導向送到沒同意的網址；一行全形括號的教材從語意搜尋消失；切設定標籤中止 Python 預載）、2 個 P3（讀最後一段回應時撤回同意仍採用前面的分數；負分被讀成正分）；第二次確認這五項都修好了，另外找到 1 個 P2（家教與總導師的主要 AI 請求仍會跟隨轉址），也修了。程式和 SPEC 的註記裡「第一輪複查」「第二輪複查」就是這兩次。修了什麼、怎麼測的見文末兩節，下面各節已經照修改後的樣子更新。

## 做了什麼

兩件事：

1. **語意搜尋加上 LLM Rerank**（預設關閉）：先照向量相似度取「Rerank 數量」段，每段請 LLM 打 0～1 分，取分數最高的「匯入片段數量」段給 AI。
2. **設定頁分成 6 個標籤**；勾選框原本被樣式蓋成「勾選框在說明上方、置中」，改回在說明左邊、同一行開始。

| 功能 | 主要程式 |
|---|---|
| 打分、並行、失敗與停止 | `src/agent/rerank.ts`（新） |
| 語意搜尋接上 Rerank | `src/session/semanticIndex.ts` 的 `semanticSearch`（多一個參數 `rerank?: ScoreFn`） |
| 設定變更時停止送出 | `src/session/indexJobs.ts` 的 `guardedRerank`、`setCurrentSemantic` |
| 設定資料 | `src/lib/settings.ts`（欄位、`rerankConfig`、`rerankCount`、`rerankConcurrency`、`semanticTopK`）、`src/agent/semantic.ts`（`SemanticConfig.rerank`） |
| 金鑰 | `src/lib/secrets.ts`（`storeRerankKey`）、`src-tauri/src/secrets.rs`（允許 `rerank-key`）、`src/app/App.tsx`（儲存時寫入） |
| 家教、總導師接上 | `src/app/SessionView.tsx`、`src/mentor/MentorView.tsx`（傳 `guardedRerank(sem)`） |
| 工具說明 | `src/agent/tools.ts` 的 `semantic_search` |
| 設定頁 | `src/components/SettingsDialog.tsx`（標籤）、`SemanticSettings.tsx`（重寫：三區＋Rerank）、`Modal.tsx`（`className`）、`src/app/app.css` |

## 使用者定案的設計（2026-11-24）

使用者的需求：語意搜尋加 LLM Rerank 選項，預設關閉；可以設「匯入片段數量」與「Rerank 數量」（Rerank 數量 > 匯入片段數量）；關閉時照向量相似度取匯入片段數量段，開啟時先取 Rerank 數量段打分、取分數最高的匯入片段數量段。本機的 reranker：`qwen_qwen3-4b-instruct-2507`、`http://127.0.0.1:1234/v1`、不需要金鑰。設定頁太亂，要分標籤，相關的放同一頁；開關放在說明文字的前面而不是上方。LLM Rerank 參考 TCM-Meridian 的並行模式，預設 1。

討論後 9 題＋1 題全部照建議，只有第 5 題補一句「不設溫度，用 API 的預設值」：

1. 6 個標籤（🤖 AI 服務、🧠 AI 行為、🔎 語意搜尋、🎤 語音與影片、🐍 Python、🎨 外觀與休息），標籤列在左邊、窄螢幕改成上方一排；底下的「還原預設模型、取消、儲存」不分標籤；記住上次的標籤。
2. 每個功能的開關放在那一區的第一行，勾選框在左、說明在右；關閉時細項收起來。
3. 語意搜尋標籤由上到下：開關、向量模型、切段、匯入片段數量（取代 top-k）、LLM Rerank。
4. Rerank 預設值：網址 `http://127.0.0.1:1234/v1`、模型空白（提示文字寫那個模型名稱）、Rerank 數量 30（範圍「匯入片段數量 + 1」～100，儲存時不夠就調成匯入片段數量 + 1 並提醒）、並行數 1（1～20）、金鑰選填。
5. 打分照 TCM-Meridian：一段送一次 `/chat/completions`、**不設溫度**、取回覆裡第一個數字、量表是學習用的通用版、同分照向量相似度、不設最低門檻。
   - 使用者問：Rerank 是不是用「擴展查詢片段」？回答：這個程式沒有獨立的查詢擴展步驟；`semantic_search` 的 `query` 是家教照對話與白板自己寫的那一句，就是擴展過的查詢。Rerank 用這一句，不加向量模型的查詢前綴。
   - 5-2：工具說明加一句「query 要自己看得懂，不要用『它』『這個』」（Rerank 模型只看得到這一句和那一段）。
6. 某一段失敗算 0 分；全部失敗（例如服務沒開）改照向量相似度，結果開頭註明，這次搜尋照樣成功。
7. 給 AI 的結果每段附 Rerank 分數與向量相似度；步驟紀錄寫「Rerank 30 段，3.2 秒（並行 1，失敗 0 段）」。
8. 停止與隱私：⏹ 時還沒送的不送、送到一半的中止；本機不用同意，外部服務另外勾同意，換網址要重新同意。
9. 「測試 Rerank」用內建範例（一段答得到、一段有關、一段無關），不用學習資料。

## 定案前的實測（決定「一段送一次」的依據）

`qwen_qwen3-4b-instruct-2507`（LM Studio），假資料：12 段醫學短文補到每段約 500 字、共 30 段。

| 做法 | 30 段 | 分數 |
|---|---|---|
| 一段一段送（並行 1） | 約 3.2 秒 | 合理（有關的 0.5～1、無關的 0） |
| 30 段同時送 | 約 1.1 秒 | 和上面差不多 |
| 30 段放在一個請求裡一次打分 | 約 3.7 秒 | 幾乎全給 1，分不出好壞 |

## 資料與設定

### 設定欄位（`src/lib/settings.ts`）

| 欄位 | 預設 | 說明 |
|---|---|---|
| `rerankEnabled` | `false` | |
| `rerankUrl` | `http://127.0.0.1:1234/v1` | OpenAI 相容的 `/chat/completions` |
| `rerankModel` | `""` | |
| `rerankKey` | `""` | 桌面版存在 Windows 認證管理員（`rerank-key`），`saveSettings` 不寫進 localStorage |
| `rerankCount` | 30 | `rerankCount(s)`：至少 `semanticTopK(s) + 1`、最多 100、壞值用 30 |
| `rerankConcurrency` | 1 | `rerankConcurrency(s)`：1～20 |
| `rerankConsentUrl` | — | 同意送資料的外部網址（本機不用） |

- `semanticTopK` 欄位名稱不變（舊設定照樣讀得到），畫面上改叫「匯入片段數量」。新的 `semanticTopK(s)` 把它限制在 1～50（原本在 `semanticConfig` 裡用一個區域函式算，結果一樣）。
- `rerankConfig(s)`：沒開、沒網址或模型、外部網址沒同意時 `null`；否則 `{ baseUrl, model, apiKey?, count, concurrency }`。
- `semanticConfig(s)` 有 Rerank 時多一個 `rerank`；語意搜尋本身關閉時整個是 `null`（Rerank 也沒有）。
- 設定視窗按「儲存」時，`semanticTopK`、`rerankCount`、`rerankConcurrency` 都先調回範圍內（和原本的 `readLimit`、`maxSteps` 等一樣）。

### 送出的請求（`src/agent/rerank.ts`）

```json
POST {rerankUrl}/chat/completions
{ "model": "...", "messages": [
  { "role": "system", "content": "<RERANK_SYSTEM：評分量表，只輸出一個 0 到 1 的數字>" },
  { "role": "user", "content": "問題：<query>\n\n資料：<那一段>\n\n分數（0～1）：" } ] }
```

- 沒有 `temperature`、沒有 `max_tokens`（使用者要求用服務的預設值）。有金鑰才帶 `Authorization`。`redirect: "error"`：不跟隨重新導向（第一輪複查）。

## 各部分的做法

### 1. 打分（`rerank.ts`）

- `parseScore(text)`：先拿掉 `<think>…</think>`（含沒寫完的 `<think>…`），取第一個帶符號的數字（`/[-−]?\d*\.?\d+/`；第一輪複查：原本不讀負號，-0.65 變成 0.65），限制在 0～1（例如回「85」算 1、「-0.65」算 0）；沒有數字是 `null`。
- `httpRerankScore(cfg, allowed?)` 回傳 `ScoreFn`：
  - 送出前 `allowed()` 是 false：丟出 `RerankUnavailable(RERANK_REVOKED)`，不送。
  - `fetch` 本身失敗（連不上，或服務要重新導向：`redirect: "error"` 時 `fetch` 丟出 `TypeError`）：`RerankUnavailable("Rerank 服務連不上（網址；LM Studio 有開嗎？網址會轉到別的地方時也不送）")`。`AbortError` 照原樣往外丟。
  - 讀回應內容（`res.json()`）時被中止：`AbortError` 照樣往外丟（第一輪複查：原本被 `.catch(() => ({}))` 吞掉，變成「這一段沒有分數」，撤回同意後還採用前面幾段的分數）；其他讀取錯誤（不是 JSON）照舊當成沒有內容。向量服務的 `httpEmbed` 同樣改了。
  - HTTP 400／401／403／404：`RerankUnavailable`（設定錯誤，後面的不用再試）。
  - 其他錯誤（429、5xx）：這一段回 `null`（算失敗）。
- `rerankPassages(query, passages, score, { concurrency, signal })`：
  - 開 `min(並行數, 段數)` 個 worker，從同一個索引拿下一段；結果照原本的順序放。
  - 每拿一段前看 `signal`：已經停止就不再送，最後丟出 `AbortError`。
  - 某一段丟出 `RerankUnavailable`（或 `AbortError`）：記下來，其他 worker 拿下一段前看到就停；全部停完後丟出那個錯誤。已經送出的那幾段照樣等它回來（`fetch` 會被 `signal` 中止）。
  - 其他錯誤、`null`：`failed + 1`，分數留 `null`。
  - 回傳 `{ scores, failed, concurrency, ms }`。

### 2. 語意搜尋（`semanticIndex.ts` 的 `semanticSearch`）

- 新參數 `rerank?: ScoreFn`。**只有** `rerank` 有給、而且 `cfg.rerank` 存在時才做（`useRerank`）。
- 候選：照向量相似度排序、去掉重複位置後，取 `max(cfg.rerank.count, cfg.topK)` 段（沒開時取 `topK` 段，和原本一樣）。
- 打分：`rerankPassages(query, 候選的文字, rerank, { concurrency, signal })`。`query` 是 AI 給的原文（**不加** `cfg.queryPrefix`；向量那邊照舊加）。
  - 全部失敗（`failed === 候選數`）：照向量相似度取 `topK` 段，開頭註明「（Rerank 全部 N 段都沒有拿到分數，這次照向量相似度）」。
  - 其他：`rerank = 分數 ?? 0`，排序 `b.rerank - a.rerank || b.score - a.score`，取 `topK` 段。
  - `summary`（步驟紀錄的標題）：「語意搜尋「…」：Rerank N 段，x.x 秒（並行 n，失敗 m 段）」。
  - 丟出 `AbortError`：往外丟（整輪停下來）。丟出其他錯誤（`RerankUnavailable`）：照向量相似度，開頭註明「（<原因>，這次照向量相似度）」，`summary` 寫「Rerank 沒有做（原因）」。
- 輸出每段：`[i] 路徑 第 a–b 行（Rerank 0.80，相似度 0.53）`（有分數時）或原本的 `（相似度 0.53）`。
- **沒有內容的檔案不進語意搜尋**（實測時發現的既有問題）：`VFile` 多一個 `emptyNote`（沒有內容時 `text()` 回的那一行說明），`chunksOf` 跳過讀到的內容（`trim()` 後）正好等於 `emptyNote` 的檔案。標了 `emptyNote` 的：`/this/chat.md`「（這個對話還沒有訊息）」、總導師看的各刷 `chat.md`「（這一刷沒有 AI 對話）」、快速學習的筆記 `chat.md`「（這個筆記沒有 AI 對話）」與 `intro.md`「（沒有寫課程簡介）」。原本只靠向量時分數很低看不出來；實測時 4B 的 reranker 偶爾把「（這個對話還沒有訊息）」打成 1.00，占掉一個名額。這個規則對所有語意搜尋都有效（不只開 Rerank 時）。第一輪複查：原本用「整份只有一行全形括號」（`EMPTY_FILE_NOTE` 正規表示式）判斷，使用者寫的「（繳交期限是 9 月 12 日）」也被擋掉，改成由掛載標記。

### 3. 設定變更時停止（`indexJobs.ts`）

- 和向量服務的守門分開記：`rerankTargetOf(cfg)` = 網址（去掉結尾 `/`）＋模型＋金鑰；沒有 Rerank 時 `null`。只改 Rerank 數量、並行數不算變更。
- `setCurrentSemantic(cfg)`：Rerank 的對象變了（含關閉、撤回同意、語意搜尋整個關閉）就 `rerankVersion + 1`、`rerankStop.abort()`。改 Rerank 不會停掉建索引的工作（向量那邊的對象沒變）。
- `guardedRerank(cfg)`：沒有 `cfg.rerank` 回 `undefined`。否則包 `httpRerankScore`：每段送出前確認版本沒變、對象還是同一個；送到一半版本變了，`fetch` 被 `rerankStop` 中止，轉成 `RerankUnavailable(RERANK_REVOKED)`（不是 `AbortError`，所以語意搜尋改照向量相似度，整輪不會停）。外面自己按的 ⏹ 照樣是 `AbortError`。
- 撤回後用同樣的設定再同意，是新的版本：之前建立的打分函式照樣不送（和 `guardedEmbed` 一樣）。

### 4. 家教、總導師（`SessionView.tsx`、`MentorView.tsx`）

- `semanticSearch(store, vfs, args, sem, guardedEmbed(sem), conn.llm.signal, <readyPacks>, guardedRerank(sem))`。家教、快速學習的筆記、總導師都走這裡。
- 工具說明（`tools.ts`）：query「要自己看得懂：把對話裡指的東西寫出來，不要用『它』『這個』（例如寫『為什麼骨髓抑制會讓白血球下降』，不要寫『它為什麼會這樣』）」；回傳的說明多「開了 LLM Rerank 時另有 Rerank 分數」。

### 5. 設定頁（`SettingsDialog.tsx`、`SemanticSettings.tsx`、`Modal.tsx`、`app.css`）

- `SETTINGS_TABS`（6 個）、`loadSettingsTab()`（localStorage `wb.settingsTab.v1`，不認得的值回 `service`，讀寫都包 try/catch）。
- 標籤列 `role="tablist"`、每個標籤 `role="tab"`、`aria-selected`、`aria-controls`；只有目前的標籤 `tabIndex=0`。方向鍵（上下左右）、Home、End 切換並移動焦點。內容 `role="tabpanel"`，**6 個都掛著，沒選到的加 `hidden`**（第一輪複查：原本只畫目前的標籤，切走時 `PythonSettings` 卸載，卸載時的清理中止了「預先下載完整套件」）。`.form` 的 `display: flex` 會蓋過 `hidden`，所以另外加 `.settings-panel > [role="tabpanel"][hidden] { display: none }`。
- 各標籤的內容（只搬位置，文字和行為不變；用一個腳本照原文整段搬，搬完檢查沒有剩下的）：
  - AI 服務：API 金鑰（含一鍵連結）、API 網址、**同意送出**（原本在下面一排數字設定後面，搬上來和網址放在一起）、家教模型、產圖模型、🆓 免費模型、各角色模型。
  - AI 行為：🛡 嚴格模式（原本在最下面，搬到第一行）、工具呼叫協定／每輪最多步驟／讀取字數上限／上下文壓縮門檻、PubChem。
  - 語意搜尋：`SemanticSettings`。
  - 語音與影片：語音輸入、AI 看影片。
  - Python：`PythonSettings`。
  - 外觀與休息：`AppearanceSettings`、休息提醒。
- `Modal` 多一個 `className`；設定視窗 `settings-modal`（寬 820px）。
- `SemanticSettings` 重寫：
  - 第一行：開關（`feature-switch`，勾選框＋粗體標題＋說明）。
  - 「向量模型」區：網址、模型＋讀取模型清單、金鑰、查詢前綴、外部服務的同意、測試連線。
  - 「切段與匯入」區：每段長度、重疊、匯入片段數量（離開輸入框時調回 1～50）；每次搜尋大約送給 AI 多少字。
  - 「LLM Rerank」區（`RerankSettings`）：第一行開關；開了之後網址、模型＋讀取模型清單、金鑰、Rerank 數量（`min` 跟著匯入片段數量、離開輸入框時調整）、並行數、不夠大時的提醒、每次多送幾個請求、外部服務的同意、「測試 Rerank」。
  - 「測試 Rerank」：用 `RERANK_SAMPLE`（光合作用的問題＋三段）照順序各打一次分，顯示分數與毫秒；`RerankUnavailable` 顯示原因。這裡**沒有**經過 `guardedRerank`（使用者自己按的、只送範例文字）。
- CSS：
  - `.form label.inline-check { flex-direction: row; align-items: flex-start; gap: 8px; flex: 0 0 auto }`：原本 `.form label`（直排、優先權比 `.inline-check` 高）把勾選框排到說明上方。**這個修正對設定頁所有的勾選框、單選鈕都生效**（語音輸入、AI 看影片、休息提醒、同意…）。
  - `.settings-layout`（左 168px 標籤列＋右內容）、`.settings-tabs`（`position: sticky`）；`max-width: 700px` 時改成上方一排、`overflow-x: auto`。

### 6. 金鑰

- `secrets.ts`：`storeRerankKey`；`loadSettingsWithKey` 把 localStorage 裡殘留的 `rerankKey` 搬進認證管理員、再讀回來。`saveSettings` 在桌面版把 `rerankKey` 清成空字串再存。
- `secrets.rs`：`ALLOWED` 加 `rerank-key`（`cargo check` 通過；桌面版沒有實際跑）。
- `App.tsx`：儲存設定時 `rerankKey` 變了就 `storeRerankKey`（和向量服務的金鑰同一套）。

## 值得特別檢查的地方

1. **並行與停止**（`rerankPassages`）：多個 worker 共用索引、`stop` 變數、`signal`；`RerankUnavailable` 時還在路上的請求怎麼收尾；結果的順序。
2. **設定變更時的守門**（`guardedRerank`）：撤回、換模型、關閉語意搜尋時，送到一半的請求是不是一定中止、之後不再送；只改數量／並行數不會誤停；和向量那邊的 `version` 互不影響。
3. **語意搜尋的退回**：全部失敗、`RerankUnavailable`、`AbortError` 三種情況的行為；`summary` 與結果開頭的說明。
4. **`emptyNote`**：還有沒有其他掛載在沒有內容時回一行說明、卻沒有標記的（目前標了 4 個）；使用者寫的內容如果剛好和說明一字不差（例如課程簡介就寫「（沒有寫課程簡介）」）會被當成空白。
5. **設定頁搬位置**：有沒有漏掉、重複的項目；`還原預設模型`、AI 工作中改金鑰的確認視窗照舊；6 個標籤的內容現在都一直掛著（第一輪複查），各元件的副作用（例如 `PythonSettings` 打開時讀下載狀態）在設定視窗打開時就會跑。
6. **勾選框樣式**：改的是 `.form` 底下所有的 `inline-check`。查過只有設定視窗用 `class="form"`（其他視窗的 `inline-check` 不在 `.form` 裡，本來就是橫排），所以只影響設定頁，包括裡面的 `AppearanceSettings`、`PythonSettings`。
7. **外部 Rerank 服務的同意**：`rerankConsentUrl` 只在網址相同時有效；「測試 Rerank」不需要同意（只送範例文字）——要確認這樣可以接受。

## 沒有做、沒有驗證的

- **家教實際呼叫 `semantic_search` 並跑 Rerank 的一輪沒有實測**：要按「使用 AI 之前」的同意（照使用者的規則不能替他按）。語意搜尋＋Rerank 本身用本機 LM Studio 直接呼叫 `semanticSearch` 實測過（見下面）。
- 桌面版沒有建置、沒有實測（認證管理員的 `rerank-key` 只過了 `cargo check`）。
- 外部的 Rerank 服務（例如 OpenRouter）沒有試過。
- 沒有做 thinking 模型的 `max_tokens` 保護：不設 `max_tokens`（使用者要求用服務的預設值），thinking 模型可能每段想很久；設定頁寫了「建議用 instruct 的模型」。

## 測試

最後一次執行（2026-11-24，第二輪複查修完）：179 個測試檔（1 個跳過）、2,079 個測試通過、8 個跳過（Pyodide 整合測試）；型別檢查、建置、`git diff --check`、`cargo check` 通過；改過、新增的檔案都是 LF。

| 測試檔 | 數量 | 內容 |
|---|---|---|
| `src/agent/rerank.test.ts`（新） | 17 | `parseScore`（`<think>`、限制範圍、沒有數字）；送出的內容與量表；HTTP（不設溫度、`max_tokens`，金鑰，連不上／400～404 停下、429／5xx 算失敗、設定變更不送）；並行（順序、同時送出不超過並行數、失敗計數、`RerankUnavailable` 後不再送、⏹ 後不再送）；語意搜尋（沒開照舊、開了先取 Rerank 數量段且問題不加前綴、同分照相似度、附兩個分數、全部失敗／連不上退回並註明、部分失敗算 0、⏹ 整輪停、沒有內容的檔案不進來、沒有 Rerank 設定時不打分）；設定（預設值、同意、範圍）；工具說明；守門（換模型後不送、只改數量不算、換回原設定也不送、送到一半撤回立刻中止） |
| `src/components/settingsTabs.test.ts`（新，jsdom） | 6 | 6 個標籤與各自的內容；記住標籤、方向鍵／Home／End；每一項原本的設定都還在；勾選框橫排的 CSS；Rerank 數量的提醒與儲存時調整、並行數調回 20；Rerank 關閉時細項收起、外部服務的同意 |
| `src/lib/theme.test.ts` | — | 外觀搬到「🎨 外觀與休息」標籤：打開設定視窗後先點那個標籤 |

**突變測試**（前景執行、逾時殺整個程序樹、改完逐位元比對還原）：17 個抓到 16 個——不拿掉 `<think>`、分數不限制 0～1、設定錯誤不停下、設定變更後照樣送、服務連不上時後面照樣送、按了停止照樣送、不管並行數全部同時送、只拿匯入片段數量段去 Rerank、全部失敗時不註明、空白說明進語意搜尋、不檢查設定版本、Rerank 數量可以不大於匯入片段數量、外部服務不用同意、儲存時不調整 Rerank 數量、不記住標籤、勾選框又跑到說明上方。
沒抓到的「同分不照相似度」是等價突變：候選本來就照相似度排好，`Array.prototype.sort` 是穩定排序，同分時原本的順序保留，拿掉 `|| b.score - a.score` 結果一樣（程式裡留著當明確的寫法）。

**本機 LM Studio 實測**（`text-embedding-qwen3-embedding-4b@q4_k_m`＋`qwen_qwen3-4b-instruct-2507`；我寫的 12 段生物、歷史、物理範例文字，不是學習資料；直接呼叫 `semanticSearch`，問題「植物行光合作用需要哪些原料，會產生什麼？」，匯入 3 段、Rerank 10 段）：

| | 前三名 |
|---|---|
| 沒有 Rerank | 光合作用的定義（0.77）、光反應（0.62）、細胞呼吸（0.62） |
| Rerank，並行 1（0.6 秒，失敗 0） | 光合作用的定義（Rerank 1.00）、光反應（0.80）、卡爾文循環（0.60） |
| Rerank 服務連不上（假網址） | 照向量相似度，開頭註明「Rerank 服務連不上…，這次照向量相似度」 |

並行 4（0.4 秒）那一次，空的 `/this/chat.md`（只有「（這個對話還沒有訊息）」）被打成 1.00 擠進第二名，因此加了 `EMPTY_FILE_NOTE` 的修正。

**瀏覽器實測**（開發版）：
- 設定頁：6 個標籤、左邊標籤列；勾選框在說明左邊。
- 語意搜尋標籤填入本機的模型，按「測試 Rerank」：答得到 1.00、有關 0.40、無關 0.00。
- Rerank 數量填 5（匯入片段數量 10）：出現提醒；離開輸入框變 11；填 3 按儲存，存成 11；記住的標籤是 `semantic`。
- 窄螢幕（375×812）：標籤改成上方一排、可以左右滑（寬 595px／可見 311px），頁面沒有橫向捲動。

## 怎麼自己試

1. LM Studio 開著，載入一個向量模型與 `qwen_qwen3-4b-instruct-2507`。
2. ⚙ 設定 → 🔎 語意搜尋：開啟語意搜尋、填向量模型；往下開啟 LLM Rerank、填模型，按「測試 Rerank」。
3. 打開有建好索引的學習包（或快速學習的章節），問家教一個需要查資料的問題，看步驟紀錄裡的「Rerank N 段，x 秒（並行 n，失敗 m 段）」與結果裡的兩個分數。
4. 把並行數調高、或關掉 LM Studio，看步驟紀錄與退回的說明。

## 改動的檔案

- 新：`src/agent/rerank.ts`、`src/agent/rerank.test.ts`、`src/components/settingsTabs.test.ts`、這份文件。
- 改：`SPEC.md`（§12.8、§16.1）；`src-tauri/src/secrets.rs`；`src/agent/semantic.ts`、`tools.ts`；`src/app/App.tsx`、`SessionView.tsx`、`app.css`；`src/components/Modal.tsx`、`SemanticSettings.tsx`、`SettingsDialog.tsx`；`src/lib/secrets.ts`、`settings.ts`、`theme.test.ts`；`src/mentor/MentorView.tsx`；`src/session/indexJobs.ts`、`semanticIndex.ts`。

## 另一個 AI 的第一次複查修正（2026-11-24；找到 3 個 P2、2 個 P3，都修了；每一項都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **Rerank 的外部同意只核對起始網址**：`fetch` 預設跟隨重新導向；重新導向保留 POST 內容（307／308）時，問題和教材片段會送到沒有同意的網址 | `httpRerankScore` 加 `redirect: "error"`：要重新導向就當成連不上（`RerankUnavailable`，改照向量相似度，說明多一句「網址會轉到別的地方時也不送」）。向量服務的 `httpEmbed` 用的是同一套「同意這個網址」，一起改；兩個「讀取模型清單」也加了 |
| P2 | **一行全形括號會讓有效教材從語意搜尋消失**：課程簡介寫成「（繳交期限是 9 月 12 日）」，一般讀取看得到，語意搜尋說沒有可搜尋的文字 | 拿掉「一行全形括號」的判斷（`EMPTY_FILE_NOTE`）；`VFile` 多一個 `emptyNote`，由掛載標記自己的空白說明（4 個：`/this/chat.md`、總導師看的各刷 `chat.md`、快速學習的筆記 `chat.md` 與 `intro.md`），讀到的正好是它才不搜 |
| P2 | **切換設定標籤會中止 Python 預載**：下載中切到「外觀與休息」，請求立刻中止 | 6 個標籤的內容都掛著，沒選到的加 `hidden`（加一條 CSS 讓 `hidden` 蓋過 `.form` 的 `display: flex`）。切標籤不卸載，`PythonSettings` 只在關掉設定視窗時才中止下載（原本的設計） |
| P3 | **剛開始讀最後一段回應時撤回同意，仍會採用先前的 Rerank 分數**：讀 JSON 時 `.catch(() => ({}))` 吞掉了取消，這一段變成「沒有分數」 | 讀回應內容時的 `AbortError` 往外丟；`guardedRerank` 把它轉成「設定已經變更」，語意搜尋整個改照向量相似度。`httpEmbed` 一起改 |
| P3 | **負分被讀成正分**：-0.65 解析成 0.65 | 讀帶符號的數字（含全形減號 −），再限制在 0～1 |

- **測試**（`src/agent/rerank.test.ts` 加 4 個、`settingsTabs.test.ts` 加 1 個並改 2 個查詢）：
  - 重新導向：Rerank 與向量服務的請求都帶 `redirect: "error"`，`fetch` 丟出 `TypeError` 時是「連不上…網址會轉到別的地方時也不送」。
  - 讀回應內容時中止：Rerank、向量服務都丟出 `AbortError`；回應不是 JSON 時照舊算沒有分數。
  - 檢查者的例子（撤回）：前兩段拿到分數（最後一名給 1 分），第三段讀回應時撤回同意 → 結果開頭「Rerank 的設定已經變更…這次照向量相似度」、沒有採用 1 分、順序照向量相似度。
  - 檢查者的例子（括號）：課程簡介「（繳交期限是 9 月 12 日）」搜得到；沒寫課程簡介時讀得到說明、語意搜尋沒有可搜的文字。
  - 負分：「-0.65」「−0.3」都是 0。
  - 設定頁：6 個面板都在、只有一個沒藏；切到 Python 再切走，Python 面板還是同一個元素（沒有卸載），只是藏起來；CSS 有 `[hidden] { display: none }`。其他測試改成只看沒藏起來的面板。
- **突變測試**：11 個全部抓到——Rerank／向量服務跟隨重新導向、Rerank／向量服務讀回應時吞掉取消、負號不讀、又用一行括號判斷空白、空白說明進語意搜尋、課程簡介／對話紀錄沒有標空白說明、切標籤時重新掛載 Python 面板、藏起來的標籤照樣顯示。
- **瀏覽器實測**（開發版）：切 4 個標籤，每次都只顯示一個面板；「測試 Rerank」照樣 1.00、0.40、0.00（`redirect: "error"` 不影響本機的服務）。「預先下載完整套件」沒有實際按（會下載套件），由測試確認面板沒有卸載。
- **沒有改的同類地方**：家教、總導師的主要 AI 請求（`openrouter.ts` 的 `postJson`）也是照「同意這個 API 網址」，`fetch` 一樣會跟隨重新導向；這次沒有動。→ 第二次複查建議一起改，已經改了（見下一節）。

## 另一個 AI 的第二次複查修正（2026-11-24；第一次的五項都通過，另外找到 1 個 P2，修了；有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **家教與總導師的主要 AI 請求仍會自動跟隨轉址**：送出的請求轉址模式是 follow，同意只核對原始 API 網址；轉址保留 POST 本文時，白板與對話內容可能送到沒有同意的地方 | 共用的 `postJson`（`src/agent/openrouter.ts`；家教、總導師、紅筆、涵蓋度、口試、評分、內容審查、產圖、語音辨識都走它）加 `redirect: "error"`。要轉址時 `fetch` 丟出 `TypeError`，和連不上一樣（照原本的做法重試一次，兩次都不跟隨）；錯誤說明多一句 `REDIRECT_HINT`：「如果這個 API 網址會轉到別的網址，App 不會跟過去（你同意的是這個網址）：請在設定填轉過去之後的最終 API 網址，並重新同意」。瀏覽器分不出「連不上」和「要轉址」，所以兩種情況都附這句 |

- 沒有改的：不帶內容的 GET——`modelCapabilities` 讀模型清單、`generateImage` 下載產圖服務回傳的圖片網址（那是服務給的網址，常常是 CDN，會轉址）、`freeModels` 讀免費模型清單。
- **測試**：`src/agent/rerank.test.ts` 加 1 個：`chatCompletion` 送出的請求（含原本的重試）都帶 `redirect: "error"`，`fetch` 丟出 `TypeError` 時錯誤訊息含「最終 API 網址，並重新同意」。
- **突變測試**：2 個都抓到——主要 AI 請求跟隨重新導向、連不上時沒有說明要填最終網址。
- SPEC §16.4 加一條：送出內容的請求都不跟隨重新導向（列出走 `postJson` 的角色、向量服務、Rerank；不帶內容的讀取照舊）。
