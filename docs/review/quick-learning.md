# 快速學習：修改說明（給檢查者）

> 2026-11-24 整理。這份文件說明 `main` 上**還沒 commit** 的修改（上一個 commit 是 `664a241`，PDF 講義與裁切）。
> 規格以 `SPEC.md` §8.4（新的一節）為準；另外改了 §7.1（左欄圖）、§12.5（總導師第 5 項）、§14.1（匯出範圍表）、§15.1（儲存）。
> 規模：新檔 20 個（`src/quick/` 18 個、`src/session/place.ts`、這份文件），程式約 3,490 行（含測試 1,648 行）；改動 42 個檔案，+1,492／-221 行。
> 下面先講整體，再講資料格式、各部分的做法、值得特別檢查的地方、沒有做或沒有驗證的、測試。
> **另一個 AI 複查了兩次（2026-11-24）**：第一次找到 2 個 P2（離開章節後舊簡介的重試蓋掉新存檔；同一輪家教與紅筆用不同版本的教材）、3 個 P3（舊的清單讓已刪的章節回來；存了學習目標章節主頁沒更新；id 叫 quick 的學習包的連結被當成快速學習）；第二次確認第一次的五項都修好了，另外找到 1 個 P2（教材改了，提示與評分仍沿用舊的涵蓋度）、2 個 P3（晚到的連結切走後來打開的頁面；科目改了的第一輪工具清單還是舊的）；第三次確認第二次的三項都修好了，另外找到 1 個 P2（教材改了，評分仍引用舊的紅筆）、2 個 P3（接連點兩個連結，第二個失效；筆記開著時 🔍 用先前載入的教材）；第四次確認第三次的三項都修好了，另外找到 1 個 P2（舊口試替新的學習目標加分）、1 個 P3（作廢的連結讀取失敗時照樣報錯）；第五次確認第四次的兩項都修好了、可以提交，另外找到 1 個 P3（兩個學習目標文字完全一樣時合併計分）；第六次確認原案例修好、可以提交，另外找到 1 個 P3（同文的目標換了順序又合併計分），都修了。程式和 SPEC 的註記裡「第一輪複查」到「第六輪複查」就是這六次。修了什麼、怎麼測的見文末六節，下面各節已經照修改後的樣子更新。

## 做了什麼

沒有學習包也能學：使用者自己建「自訂章節」，匯入手上的文件（共用學習資源），寫一段課程簡介，再開「學習筆記」和 AI 家教一起學。沒有影片、經典題目；筆記沒有「刷」，一個筆記就是一塊白板。

| 功能 | 入口 | 主要程式 |
|---|---|---|
| 章節、筆記的存取 | — | `src/quick/store.ts`、`paths.ts` |
| 左欄 | 學習總導師下面的「⚡ 快速學習」 | `src/app/AppSidebar.tsx` 的 `QuickSection`、`EditableRow` |
| 首頁、章節主頁 | 點「⚡ 快速學習」、點章節名稱 | `src/quick/ChapterHome.tsx`（`ChapterHome`、`QuickHome`）、`QuickView.tsx` |
| 學習筆記 | 點筆記 | 和教學筆記同一個 `src/app/SessionView.tsx`；`src/session/place.ts` 說明白板屬於哪裡；標題區 `src/quick/QuickNotesHeader.tsx` |
| AI 的教材與預算 | 每一輪 AI 前 | `src/quick/material.ts` |
| prompt | — | `src/agent/sessionPrompt.ts`（`PromptQuick`、`QUICK_NOTES_MODULE`、`quickBoardModule`、`quickContext`） |
| AI 讀檔範圍 | `/chapter/`（家教）、`/quick/`（總導師） | `src/quick/vfs.ts` |
| 🪄 請 AI 擬學習目標 | 學習目標的編輯框 | `src/quick/objectives.ts` |
| 插入共用 PDF、共用資源的圖 | 「📄 插入 PDF」清單、「📘 插入共用資源的圖」 | `src/pdf/boardPdf.ts`（`shared`、`adopt`）、`PdfFlows.tsx`、`src/quick/images.ts` |
| 總導師 | 概況、`list_projects`、`get_progress`、`get_scores`、📋、連結 | `src/quick/mentorData.ts`、`src/mentor/tools.ts`、`prompt.ts`、`MentorView.tsx`、`data.ts`（`parseQuickLink`） |
| 匯出 | 章節主頁或筆記開著時的「⬇ 匯出」 | `src/quick/export.ts`、`src/export/run.ts`、`print.ts` |
| 評分紀錄 | 📝 評分 | `src/session/analytics.ts`（`source: "quick"`、`loadQuickRecords`） |
| 使用教學 | 總導師 📖 | `docs/user-guide.md` 新的「快速學習」一章 |

## 使用者定案的設計（2026-11-24）

使用者提的需求：沒有學習包的「快速學習」模式；左欄總導師下面；自訂章節（改名、新增、刪除）→ 學習筆記（改名、新增、刪除，沒有刷）；章節主頁可以匯入共用的學習資源、寫 30,000 字以內的課程簡介，課程簡介給這一章每個筆記的 AI；每個筆記的 AI 看得到自己的附件與章節的共用資源。

討論後 10 題＋3 題全部照建議定案，只有第 8 題改成「看得到」：

1. 左欄：點「⚡ 快速學習」展開章節清單；一次只展開一個章節；章節、筆記照建立的順序（舊的在上）；✎、🗑 和刷一樣；預設名稱「章節 N」「筆記 N」；沒有章節時首頁說明、不自動建立。
2. 課程簡介放在第一則上下文訊息（講義的位置），不放 system prompt（使用者寫的內容不能比 App 的規則地位高）；對教法的要求照樣配合，不另外設「使用者補充的教學方針」。
3. 預算：課程簡介和整份放進來的資源合計 30,000 字；簡介一律整份；放不下的資源只附目錄；圖片只列出來。
4. 共用資源的格式和對話附件一樣；PDF 100 MB、其他 30 MB；不收影片；「📄 插入 PDF」也列共用 PDF，插入時複製一份到這個筆記。
5. 筆記功能和教學筆記一樣，學習目標選填：沒有時 🎓 照教材的順序教，🔍、📝 不能用。
6. 學習目標每個筆記各自有；可以自己寫或「🪄 請 AI 擬」（3～7 個，學生改過、按儲存才存）。
7. 總導師看得到快速學習（唯讀），📊 📋 🗓 都包含。
8. **筆記看得到同一章的其他筆記**（使用者改的）：
   - 8-1 看得到全部（白板含圖、對話、附件、插入的 PDF），唯讀。
   - 8-2 上下文只放其他筆記的清單（名稱、學習目標、最後修改），不放內容；AI 用 `read`、`search` 讀。
   - 8-3 唯讀；要用其他筆記的圖時複製一份到這個筆記。
   - 🔍、📝 只看這個筆記的白板；嚴格模式的審查員看到的範圍和家教一樣。
9. 科目（6 種，預設一般）、程度（選填）。
10. 匯出：章節＝整章、筆記＝那一個筆記；Markdown 與 PDF。

「沒有異議就照這樣」的細節也照做：刪除章節一起刪所有東西（和刪專案同一套確認、垃圾桶）；刪除筆記和刪一刷一樣、評分紀錄保留；課程簡介自動存檔、貼上超過上限截掉並提醒；嚴格模式的審查員用同樣的教材；語意搜尋開啟時資源匯入後算向量。

**實作時和定案說法不完全一樣的地方**（都寫進 SPEC 了，已經告訴使用者，等確認）：

- 匯出的課程簡介是資料夾 `<章節>/00 課程簡介/note.md`（不是 `00 課程簡介.md`）：讓簡介和筆記走同一套匯出（Markdown、PDF）。完整版的共用資源原檔放在 `00 課程簡介/學習資源/`。
- 學習目標改了之後，舊的涵蓋度結果**作廢**（不是標示「可能過時」）：每一項是對照舊目標的，留著會對錯行；和學習包更新時一樣（`normalizeCoverage` 本來就這樣做）。
- 預算的分配：前面一份太長放不下時，後面比較短、還放得下的照樣整份放（不在第一份放不下的地方停）。

## 資料格式

### 儲存（SPEC §8.4.8）

```
quick/
  index.json                 { chapters: AttemptMeta[], lastId? }（名稱、建立時間、刪除標記）
  <章節 id>/
    chapter.json             { subjectProfile, audience }
    intro.md                 課程簡介
    resources.json           Attachment[]（和對話附件同一個格式；不收 video）
    attachments/             共用資源的原檔、轉好的文字（<id>.<副檔名>、<id>.json、Word 的 <id>-img-<n>）
    notes/index.json         { notes: QuickNoteMeta[], lastId? }；QuickNoteMeta = AttemptMeta + objectives?
    notes/<筆記 id>/         和一刷完全一樣（note.md、chat.json、attachments/、documents/、media/、undo.json、meta.json、saving.json…）
    analytics/<deviceId>.jsonl  評分紀錄
```

- id 用 `uid()`（時間＋亂數的 base36，沒有冒號）。
- 章節的名稱在 `quick/index.json`（和總導師的對話一樣，名稱在清單上）；科目、程度在 `chapter.json`。
- 學習目標存在筆記清單上（`objectives`，清光時拿掉這個欄位）。

### 評分紀錄（`src/session/analytics.ts`）

- `AssessmentRecord` 加 `source?: "quick"`。快速學習的紀錄：`projectId` 是章節 id、`nodePath`＝`attemptId`＝筆記 id、`sessionKind: "notes"`、`packVersion: ""`、`attemptName` 是筆記名稱。
- `appendRecord` 照 `source` 決定寫到 `quick/<章節>/analytics/` 還是 `projects/<專案>/analytics/`；`loadQuickRecords(store, chapterId)` 讀快速學習的（`loadRecords` 和 `loadQuickRecords` 共用 `loadRecordsIn`）。

### 白板頁的位置（`src/session/place.ts`）

```ts
type SessionPlace =
  | { kind: "pack"; projectId; pack; session; attempt }
  | { kind: "quick"; chapter: { id; name }; note: QuickNoteMeta };
type HandleOwner =
  | { kind: "attempt"; projectId; session; attemptId }
  | { kind: "conversation"; id }
  | { kind: "quickNote"; chapterId; noteId }      // 新
  | { kind: "quickChapter"; chapterId };          // 新：章節主頁的課程簡介自動存檔
```

`placeDir`（存在哪個資料夾）、`placeAttempt`（id、名稱）、`placeSession`（快速學習一律 `{ kind: "notes", node: 筆記 id }`）、`placeKey`（重新掛載的 key、白板的 workspaceKey）、`placeOwner`。`HandleOwner` 從 `SessionView.tsx` 搬到這裡（`SessionView` 照樣 `export type { HandleOwner }`）。

### 給 AI、總導師的路徑與 id

- 家教：`/chapter/intro.md`、`/chapter/resources/<檔名>`、`/chapter/notes/<筆記名>/`（`note.md`、`chat.md`、`attachments/`、`documents/`、`figures/`）；自己的筆記照舊在 `/this/`。
- 總導師：`/quick/<章節名>/` 底下同樣的結構（所有筆記）。
- 名稱裡的 `/`、`\` 換成「／」，同名的照建立的順序加「（2）」（`noteFolderNames`、`chapterFolderNames`，不分大小寫）。資源的檔名照 `attachmentFileNames`（和對話附件一樣）。
- 總導師工具的 id：`quick/<章節 id>`；`get_scores` 的 `node` 給筆記 id。
- 對話裡的連結：`#quick/<章節 id>`（章節主頁）、`#quick/<章節 id>/<筆記 id>`（筆記）。不放在學習包的 `#go/` 底下（第一輪複查）。

## 各部分的做法

### 1. 存取（`src/quick/store.ts`）

- 清單（章節、筆記、資源）都排進自己檔案的寫入佇列（`enqueueSave`），一次改一筆。
- 清單讀不到、內容壞掉時**丟出錯誤**，不當成空的（否則建立新的會蓋掉清單）。`listResources` 另外檢查是不是陣列。
- 刪除章節：`deleteFolderSafely(store, quick/<章節>, { path: quick/index.json, key: "chapters", id })`，排在章節清單的佇列裡。整個章節資料夾（簡介、資源、筆記、評分紀錄）一起搬進垃圾桶。
- 刪除筆記：`deleteFolderSafely(store, notes/<筆記>, { path: notes/index.json, key: "notes", id })`。評分紀錄在章節的 `analytics/`，不受影響。
- `deleteFolderSafely`、`finishPendingDeletes`（開啟 App 時接著辦）用的是清單路徑與 key，原本就是通用的；App 讀章節、筆記清單之前都 `await ready`（接著辦的刪除做完）。
- `updateNote`（改名、改學習目標）：筆記已經刪除就丟出錯誤。
- `appendResources`：寫不進清單時把剛存的附件檔刪掉，再丟出錯誤。`removeResource`：先從清單拿掉，再刪檔（刪不掉的照附件的做法記進待刪清單）。
- `cleanObjectives`：去掉開頭的「1.」「2、」「3)」「-」「*」「•」、空白行；最多 10 個、每個 200 字。
- `normalizeSettings`：科目只收 6 種，其他當「一般」；程度最多 60 字。
- `writeIntro`／`writeIntroIn`：超過 30,000 字截掉（畫面也會先截、提醒），排進 `intro.md` 的佇列。`readIntro` 也排進同一個佇列（`readInQueue`）：前面還在寫的存檔寫完才讀（第一輪複查）。
- `src/quick/introSave.ts`（第一輪複查）：課程簡介每一次修改拿一個號碼（`nextIntroSeq`），`saveIntro` 在佇列裡比這次執行期間已經寫進去的號碼舊就不寫；沒存成功的記成待存稿（`rememberIntro`，同一章只留號碼最大的，記著寫它的頁面離開了沒有）；`takeIntroDraft` 只交出已經離開的頁面的待存稿；`resaveLeftIntros`／`hasLeftIntros` 給關窗、匯出前的「全部存好」用（正在刪除的章節略過）。
- `nextName(prefix, all)`：N 取所有（含已刪除的）「章節 N」「筆記 N」裡最大的 +1。

### 2. 白板頁共用（`SessionView.tsx`）

`SessionView` 的 props 從 `projectId, pack, session, attempt` 改成 `place: SessionPlace`（`ProjectView` 與 6 個 jsdom 測試跟著改）。學習包的一刷**行為不變**，只是換了寫法：

- 讀寫：`openAttempt(store, projectId, session, id)` → `openAttemptAt(store, placeDir(place), id)`；`saveAttempt(...)` → `saveAttemptAt(store, placeDir(p.place), ...)`。資料夾和原本一樣。
- `owner: placeOwner(place)`：學習包是原本的 `{ kind: "attempt", projectId, session, attemptId }`。
- `info`（`PromptPack`：標題、語言、科目、程度）：學習包照 `pack.json`；快速學習是章節名稱、`zh-TW`、章節設定（讀到之前「一般」）。原本直接讀 `pack.language`、`pack.audience`、`pack.subjectProfile` 的地方（紅筆、涵蓋度、口試、嚴格模式的審查、化學工具、科目提示）都改讀 `info`。

快速學習的筆記不一樣的地方：

- **教材**：打開時 `loadQuickMaterial`，`quickSessionMaterial` 把它換成和教學筆記一樣的 `SessionMaterial`：講義的位置放「課程簡介＋整份放進來的資源」（`body`），學習目標是筆記的。沒有 `overrides.json` 的使用者教學方針。
- **每一輪重讀**（`freshMaterial`，只在快速學習）：每次 AI 回合開始前重讀章節的教材（在章節主頁改了簡介、資源，下一輪就用新的）；學習目標以畫面上的為準。這一輪裡家教呼叫的紅筆（`doReview(..., m)`）、💡 提示前的涵蓋度（`doCoverage(..., m)`）、家教排的口試（`startQuiz("agent", m)` → `examinerInput(blame, m)`）都用這一輪讀到的 `m`（第一輪複查：原本用畫面那一次的 `material`）。按鈕直接開始的紅筆、涵蓋度、口試、評分照舊用畫面上的（最近一輪讀到的）。
- **prompt**：`promptInput` 帶 `quick: q.prompt`；`lecture.node` 只有學習包才給（快速學習沒有 `/course/<節點>/lecture.md`）；`lectures`（各講清單）只有學習包。
- **讀檔範圍**：學習包掛 `courseMount`（`/course`），快速學習掛 `chapterMount`（`/chapter`，`skipNote` 是自己）；`/this`、`outputs`、`documents` 照舊。
- **語意搜尋**：學習包要先建好索引（`packIndexReady`）才提供；快速學習只要設定開啟就提供（沒有要先建的索引，和附件一樣查詢時補算向量）。
- **插入圖片**：「📘」的來源換成共用資源的圖（`quickLectureImages`，按鈕文字「📘 插入共用資源的圖」）；AI 的 `insert_lecture_image` 用 `quickResourceImage`（`/chapter/resources/<檔名>` 或檔名）。
- **白板影片**：`boardVideo` 不給 `pack`（沒有學習包的影片）。
- **PDF**：`boardPdf` 多給 `shared`（本章的資源），見第 6 節。
- **評分**：沒有學習目標時 📝 停用（`disabled`、說明），`assess()` 開頭也擋；紀錄見上面的資料格式。
- **每一個 AI 動作開始前都重讀教材**（第三輪複查補齊）：家教的一輪、📝 評分、🔍、🖍、🙋 按鈕、口試的每一次回答、提早結束時的摘要都先 `freshMaterial()`（學習包的一刷直接回傳畫面上的，不多讀）。
- **口試對應的學習目標**（第四輪複查）：`QuizQuestion` 多記 `objectiveText`（出題當時那個學習目標的文字；`newQuiz`、`applyAnswer` 收這一次給口試官的學習目標）。`currentObjective`／`correctObjectives(q, 現在的學習目標)`：在現在的學習目標裡找同一段文字的第幾個（出題時另外記 `objectiveNth`：當時是同文字的第幾個，第一個時不記；第五、六輪複查），找不到（改掉了、同文字的少了）不算（之前的紀錄沒有文字，照序號）；`quizForPrompt(q, 現在的學習目標)` 照現在的序號標，改掉的註明「當時的學習目標…現在已經改了」，沒給學習目標時（總導師讀紀錄）寫出目標的文字。
- **紅筆的過時**（第三輪複查）：批改紀錄（`ReviewRun`）也記 `materialHash`；`needsReview(annotations, 白板, 現在的教材指紋)` 白板或教材改過，📝 評分前就重新批改（之前存的紀錄沒有指紋，只看白板）。
- **涵蓋度的過時**（第二輪複查）：`CoverageResult` 多記教材的指紋 `materialHash`（`materialHash(學習目標, 講義或「簡介＋整份放進來的資源」)`，`session/coverage.ts`）；`isStale(c, 白板, 現在的教材指紋)` 白板或教材不一樣就算過時（之前存的結果沒有指紋，只看白板）。打開時、白板修改時、`freshMaterial` 重讀之後都照這個標示；💡 提示、📝 評分前遇到過時的就重新檢查。📝 評分開始前也 `freshMaterial`，批改、涵蓋度、評分員都用這一版。畫面上的說明改成「白板或教材改過了，結果可能過時」（學習包也一樣）。
- **工具清單的科目**（第二輪複查）：`runAgentTurn` 的 `chem` 用這一輪 `promptInput` 算出來的（和 system prompt 同一個科目），不是畫面那一次的。
- **學習目標**：`saveObjectives` 存到筆記清單，`setMaterial` 換掉目標，再呼叫 `onQuickNoteChanged`（`App` 重讀筆記清單，章節主頁、左欄跟著更新；第一輪複查）；舊的涵蓋度對不上新目標（`normalizeCoverage` 回傳 null）就清掉（只清畫面與記憶體；`coverage.json` 留在磁碟上，重新打開時照樣被 `normalizeCoverage` 作廢）。
- **🪄 請 AI 擬**：`draftObjectivesTurn` 用和其他 AI 動作一樣的 `begin`／`end`（鎖定、`busyLabel`「正在擬學習目標…」、⏹ 停止）；先 `freshMaterial`，再 `draftObjectives`；結果回到編輯框，不進對話紀錄、不寫檔。
- **標題區**：`QuickNotesHeader`（名稱、學習目標或「還沒有學習目標」的說明、✎ 寫／編輯學習目標、📖 課程簡介）；名稱用 `quickPlace.note.name`（清單上的，左欄改名後立刻更新）。
- 對話框開場白：「把這個主題教給…」（`quick.chatIntro`），不說「這一講」。

### 3. 教材與預算（`src/quick/material.ts`）

- `resourceDocs`：每份資源的路徑（`/chapter/resources/<檔名>`，檔名用 `attachmentFileNames`）、說明（`attachmentLabel`）、全文（`docText`，和 `read` 讀到的同一份，行號一致）、目錄（`outline`，附 `start_line`）。圖片、影片沒有全文。
- `planResources(intro, docs, limit = 30000)`：剩下的額度先扣掉簡介；照匯入的順序，放得下的整份放（扣額度），放不下的只附目錄；圖片只列出來；讀不到轉好文字的列為「（讀不到轉好的文字）」。`body` = 「【課程簡介】…」＋每份整份放進來的「【共用學習資源：路徑】…」。
- `loadQuickMaterial`：設定、簡介、資源、筆記一起讀；其他筆記只列 `{ path: /chapter/notes/<資料夾名>, name, objectives, updatedAt }`（`updatedAt` 讀 `meta.json`，沒有存過是 undefined）。

### 4. prompt（`src/agent/sessionPrompt.ts`）

- `SessionPromptInput` 加 `quick?: PromptQuick`（`intro`、`included`、`outlines`、`images`、`notes`）。
- `baseModule`：快速學習的「學習者」段落換成章節、程度（空白時「沒有指定；從學生的訊息判斷」）、繁體中文；教學原則 2 的依據換成【課程簡介】與【共用學習資源】。學習包的文字和原本一樣。
- `QUICK_NOTES_MODULE` = `NOTES_MODULE` 用 `swap` 換掉幾段（開頭說明、「沒有學習目標時照教材的順序」、教學示範結束的條件、「不看教材」「和教材說的不一樣」「以教材為準」），最後加「本章的其他筆記：唯讀、不能改」一段。
- `quickBoardModule()` = `BOARD_MODULE` 換掉：整段「查資料」換成 `/chapter` 的版本；影片段落拿掉 `/course` 字幕與旁白投影片；「講義的圖」換成「共用資源的圖用 `insert_lecture_image`，PDF 的頁、其他筆記的圖用 `insert_image_region`（整張給 box [0,0,1,1]），放上白板的是複製的一份」；「講義、學習包的內容可以主動裁」換成「共用學習資源可以主動裁」。
- `swap` 找不到要換的段落就**丟出錯誤**（上面的模組改了措辭時，第一次組快速學習的 prompt 就會失敗，測試抓得到，不會默默沒換）。`quickBoardModule` 第一次用時才組，之後快取。
- `buildContext`：有 `quick` 就用 `quickContext`：【快速學習】章節、【這個筆記】、【學習目標】（沒有時的說明）、【課程簡介】、【共用學習資源】（全文、只附目錄、圖片）、【本章的其他筆記】。
- 學習包的 system prompt、上下文都沒有改動（測試確認學習包的 prompt 裡沒有 `/chapter/`、「快速學習」，`/course` 照舊）。

### 5. 讀檔範圍（`src/quick/vfs.ts`）

- `chapterContent(o)`：`intro.md`（`text`）、資源（`attachmentFiles`，沒有 `local`：AI 裁的圖記不到這一刷資料夾裡的來源，和學習包的檔案一樣）、筆記（`skipNote` 以外）。
- 沒存過的筆記（沒有 `meta.json`）只列資料夾、不讀內容。
- 每個筆記：`note.md`＝`quickNoteText`：名稱、學習目標，加上 `attemptDetails`（**從 `mentor/data.ts` 的 `attemptText` 抽出來的共用部分**：白板〔AI〕〔貼上〕標記、紅筆、涵蓋度、口試、評分、附件清單、對話則數）＋插入白板的 PDF 清單；`chat.md`；`attachments/`、`documents/`（`attachmentFiles`）、`figures/`（`view` 轉 PNG）。
- 語意搜尋的向量快取：簡介、資源放章節資料夾的 `index/`，筆記的放筆記資料夾的 `index/`（`VFile.index`，沒有 `pack`，查詢時補算）。
- `chapterMount`：root `/chapter`。`quickMount`：`/quick/<章節名>/`，每個章節用 `chapterContent`，紀錄用總導師這一輪讀好的。

### 6. 插入本章的共用 PDF（`boardPdf.ts`、`PdfFlows.tsx`、`documents.ts`）

- `PdfSource.from` 加 `"shared"`；路徑是 `shared:<資源 id>`（不是資料夾裡的路徑，`bytes()`、`safePdfPath` 都不認，只能先 `adopt`）。
- `boardPdf({ ..., shared })`：`sources()` 在原本的（插入過的、對話附件的）後面加上本章的 PDF；`adopt(src)`：讀資源的原檔 → `saveDocument(store, 筆記資料夾, …)`（同一份 SHA-256 只存一次、重新轉文字）→ 回傳 `documents/<id>.pdf` 的來源。資源已經刪掉就說明。
- `PdfFlows` 的清單：`from === "shared"` 的按下去先 `adoptShared`（顯示讀取中 → 複製 → 打開選頁），之後和插入過的 PDF 完全一樣（手寫、裁切、匯出照 §11.5）。標籤「共用學習資源」。
- 已經複製過的那一份同時列為「插入過的」，原本的共用資源也還在清單上（兩個都能選，選共用的會沿用同一份）。

### 7. 章節主頁（`src/quick/ChapterHome.tsx`）

- **課程簡介**：讀到才能編輯；讀不到（暫時的錯誤）顯示原因、不能編輯（免得自動存檔蓋掉原本的）。打字後 1 秒存；切到背景、`pagehide`、離開時也存。每一次修改拿新的號碼（`seqRef`），用 `saveIntro` 存（第一輪複查）：
  - 存不成功：記成待存稿（`rememberIntro`，記著這個頁面離開了沒有）。還開著：5 秒後再試並提醒。已經離開（`closed`）：不再自己重試。
  - 打開時：同一章有離開的頁面留下的待存稿（`takeIntroDraft`），就用它、拿新的號碼、提醒「已經恢復，正在重新存檔」並存一次。
  - 正在刪除這一章（`WritesBlockedError`）：不記、不重試。刪除成功後 `App` 呼叫 `forgetIntroDraft`。
- **存檔 handle**：和白板一樣交出 `SessionHandle`（`owner: { kind: "quickChapter", chapterId }`，`pending` 是還沒存的簡介）：關窗、匯出前的「全部存好」等它（`saveEverything`）；刪除這一章時先 `flush` 再 `discard`。
- **科目**：改了立刻存。**程度**：離開輸入框（或 Enter）時存。
- **匯入**：檔案選擇（可以多選）、拖曳到這一區、貼上。一個一個處理（一個不行，其他照樣匯入，最後列出問題）：影片先擋下、`checkFile(..., { pdfMaxBytes: 100 MB })` 檢查格式與大小 → `savePending`（和對話附件同一套：圖片縮到長邊 1600、文件轉文字；HEIC 用 App 自己的 Python 轉 JPEG，關掉主頁時 `close()`）→ `appendResources`。
  - 為了 100 MB 的 PDF，`checkFile`、`saveAttachment`、`savePending` 多了選填的 `pdfMaxBytes`（不給時和原本一樣是 30 MB；對話附件沒有給）。
  - 語意搜尋開啟時：匯入後用 `chapterMount` 建一個虛擬檔案系統，在背景 `warmVectors("/chapter/resources")`（失敗不影響）。
- **資源清單**：點一下用對話附件的 `AttachmentViewer` 看 AI 讀到的內容（從 `ChatAttachments.tsx` 匯出）；🗑 要確認（說明已經插入筆記的 PDF 不受影響）。大小 1 MB 以下用 KB。
- **筆記清單**：名稱、已完成(n)、學習目標的數量；＋ 新筆記。最下面「🗑 刪除這個章節」。
- `QuickHome`：說明、四個步驟、章節清單、＋ 新章節。

### 8. 左欄與 App（`AppSidebar.tsx`、`App.tsx`、`src/quick/QuickView.tsx`）

- `quick: QuickTarget | null`（`home`／`chapter`／`note`）。開著時主畫面顯示 `QuickView`（排在總導師的對話之後、專案之前），左欄的專案樹不選任何節點。
- 換到專案（`navigate`、`selectProject`、連結）、總導師（`showConversation`、學習者畫像）、已移除的節點、首頁時 `setQuick(null)`；`openQuick` 關掉總導師與已移除的節點。都在 AI 工作中擋下（`aiBusyRef`）。
- `viewSeq` 的依賴加 `quickKey`：在快速學習裡換畫面也算「畫面換了」（`switchGuard` 用來判斷等存檔時的切換還算不算數）。
- 建立：`createChapter`／`createNote` → 重讀清單 → `switchGuard` 還算數才打開。`creatingQuick` 擋連按。
- 刪除：
  - 章節：`handleFor(o => (o.kind === "quickNote" || o.kind === "quickChapter") && o.chapterId === id)`，`deleteWithView(h, …, true)`（先存好再停止存檔，和刪除專案一樣）；刪的是目前的章節就回到快速學習首頁。
  - 筆記：`handleFor(o => o.kind === "quickNote" && o.noteId === id)`；刪的是開著的筆記就回到章節主頁。
  - 失敗都經過 `showDeleteNotice`、成功都經過 `noteLeftover`（刪除的種類從 3 種變 5 種）。
- 清單（第一輪複查改過）：`chapters` 用總導師對話清單的 `listApplier`（照開始讀的順序放上去，比較早開始讀的晚回來不蓋掉；`removingChapters` 裡的不放回去：確認刪除時加進去，刪除失敗才拿掉並重讀）；`quickNotes` 用同樣的規則（`readQuickNotes`：`notesRead` 記開始與放上去的號碼、`removingNotes`，另外只放到那一章還在畫面上時，`shownChapter`）；`quickRecords` → `quickScores`（筆記 id → 最近分數，左欄、主頁的「已完成(n)」）；評分完 `onAssessed` 直接加進去。
- 改名：左欄 `EditableRow`（就地編輯，和刷、總導師對話同一套行為）、章節主頁的 ✎；改完重讀清單。筆記畫面不重新掛載（`placeKey` 不變），名稱跟著清單更新。
- 筆記畫面：麵包屑「⚡ 快速學習 › 章節 › 筆記」＋`SessionView`（lazy 載入）。
- 匯出（`quickExport`）：章節主頁 → 整章；筆記 → 那個筆記，`wider` 是整章；首頁沒有匯出。
- 連結：`followLink` 一開始先記這是第幾次點連結（`linkSeq`；第三輪複查），先看 `parseQuickLink`，按下去時先記 `switchGuard()`，讀完清單時不是最後點的那一次也不切（讀取失敗時也一樣不報錯；第四輪複查），重讀清單（刪除中的筆記不算）之後畫面換了、開始了 AI 就不切、不報錯；章節、筆記不在才說明（第二輪複查）。
- 找不到：`QuickView` 在章節清單讀過（`chaptersReady`）、筆記清單讀到之後還找不到目標，就說明「找不到這個章節（筆記）」並可以回去，不一直顯示「載入中」（第二輪複查）。

### 9. 學習總導師

- `src/quick/mentorData.ts`：`loadAllQuick`（章節、設定、資源數、筆記含已刪除的、是否開始、最後修改、評分紀錄、`/quick/<資料夾名>`）；`quickOverview`、`quickProgressText`（筆記 id｜名稱（路徑）｜狀態｜學習目標，已刪除的列名稱，附連結格式）、`quickScoresText`（評分表、強弱項、同一個筆記的進步、學習習慣；`habits`、`maxScore`、`md` 用 `mentor/data.ts` 的）。
- `tools.ts`：`list_projects` 後面接快速學習的概況；`get_progress`、`get_scores` 的 `project_id` 以 `quick/` 開頭就走快速學習；不給 `project_id` 的 `get_scores` 也列有評分的章節。這一輪內的快速學習資料只讀一次。
- `prompt.ts`：新的「快速學習」一段（id、分析報告計畫要算進來）、連結的寫法、`/quick/<章節名>/` 的說明。
- `MentorView.tsx`：每一輪和專案一起讀 `loadAllQuick`；【專案概況】接上 `quickOverview`；掛 `quickMount`；有章節就提供 `semantic_search`（原本要有建好索引的學習包）。
- 📋：`App` 傳給總導師的清單加上章節（`id: quick/<章節 id>`、標題「⚡ 名稱」）；`mentorReport` 照章節名稱命名對話；`reportPrompt` 照舊（`get_progress` 認得這個 id）。只有一個選項時直接開新對話（原本的行為）。
- 連結（第一輪複查改過）：快速學習用 `#quick/<章節>/<筆記>`，和學習包的 `#go/` 完全分開；`parseGoLink` 不再特別排除，id 叫 `quick` 的學習包（`PACK_ID_RE` 允許）的 `#go/quick/project`、`#go/quick/notes:ch01`、`#go/quick/notes%3Ach01` 都照原本的解析。對話框（`ChatPanel`）攔下 `#go/` 與 `#quick/` 的連結交給 `onLink`；`App.followLink` 先看 `parseQuickLink`。

### 10. 匯出（`src/quick/export.ts`、`src/export/run.ts`、`print.ts`）

- `collectQuick(store, chapter, onlyNote?)`：整章時先放「00 課程簡介」（簡介或資源有一個不是空的才放）：`boardOnly: true`，白板是 `# 課程簡介\n\n<簡介>`，`files` 是每份資源的原檔（`學習資源/<名稱>.<副檔名>`）；再來每個筆記，名稱照建立的順序編號（「01 細胞膜」；空白的筆記略過，編號照清單上的位置，不重新編）。`unit.dirs` 是空的，所以資料夾是 `<章節>/<編號 名稱>/`。
- `CollectedAttempt` 加 `boardOnly?`（完整版也不寫 `chat.md`、`analysis.md`，PDF 不列評分與對話、頁首沒有評分）、`files?`（完整版才寫；同名加「（2）」；讀不到的列進完成時的注意事項）。

### 11. 其他

- `i18n/zh-TW.ts`：`quick.*` 59 條；總導師的報告選單、開場白提到快速學習。
- `app.css`：快速學習的一節（主頁、清單、拖曳時的框、學習目標的編輯框）。
- `docs/user-guide.md`：「這個 App 是什麼」加一句、新的「快速學習」一章。README 加一段與 `src/quick/` 的說明。
- `ImageFlows.tsx`、`Whiteboard.tsx`：`LectureImageSource` 加選填的 `label`、`tip`（按鈕、視窗標題、空清單的說明）；學習包照舊「📘 從講義插入」。

## 值得特別檢查的地方

1. **`SessionView` 改成吃 `place`**：學習包的一刷有沒有任何行為改變（讀寫的資料夾、存檔 handle 的所屬、prompt、讀檔範圍、評分紀錄的欄位）。`info` 取代 `pack.*` 的地方是否齊全。
2. **每一輪重讀教材**（`freshMaterial`）：會 `setMaterial`／`setQuick`；同一輪裡家教呼叫的紅筆、提示前的涵蓋度、家教排的口試已經改成用這一輪的 `m`（第一輪複查）。學習目標在 AI 工作中不能改（編輯框停用）。
3. **章節主頁的自動存檔**：和白板的存檔 handle 一起放在 `sessionHandle`（同一時間只有一個畫面）；關窗、匯出、刪除章節時的順序；讀不到簡介時不能編輯；`introSave.ts` 的號碼與待存稿（第一輪複查）：離開、回來、存不成功、刪除章節交錯時會不會丟掉或寫回舊的。
4. **刪除**：章節（整個資料夾，含其他筆記、評分紀錄）、筆記（評分保留）時，開著的畫面先停止存檔；刪除後不會被晚到的存檔寫回來（瀏覽器實測：簡介還沒存完就刪章節，資料夾沒有被寫回來）。
5. **預算**：`planResources` 的分配、`body` 給批改員等人（長度上限和講義一樣）；資源很多時 AI 一開始只看得到目錄。
6. **其他筆記唯讀**：`/chapter/notes/` 只有讀的工具；`insert_image_region` 從其他筆記的圖裁出來是新的一張（複製）。家教讀不到自己的筆記在 `/chapter/notes/`（在 `/this`）。
7. **插入共用 PDF**：`shared:<id>` 這個假路徑只在 `sources()`／`adopt()` 之間用，不會寫上白板。
8. **總導師的 `/quick` 掛載**：每一輪讀所有章節的所有筆記（和 `/projects` 的做法一樣），章節、筆記很多時的速度。
9. **連結**：`#quick/` 和 `#go/` 分開之後，總導師的 prompt、`get_progress` 給的連結、對話框的攔截是否一致。
10. **`pdfMaxBytes`**：只有章節的共用資源給 100 MB；對話附件照舊 30 MB。`savePending` 會把整份讀進記憶體（和插入白板的 PDF 一樣）。

## 沒有做、沒有驗證的

- **真的 AI 回合沒有實測**：沒有同意「使用 AI 之前」（照使用者的規則不能替他按），所以家教回答、🪄 請 AI 擬、紅筆、涵蓋度、口試、評分、總導師在快速學習上的實際表現都沒跑過；prompt、上下文、工具的內容由單元測試確認。
- 桌面版（Tauri）沒有建置、沒有實測；只跑了 `npm run build`（型別檢查＋vite）。
- 語意搜尋的背景算向量、HEIC 照片匯入成共用資源、PDF 匯出快速學習，都沒有在瀏覽器實測（Markdown 匯出有單元測試）。
- 中途中斷的刪除（例如刪章節時關窗）下次開啟 App 時接著辦：用的是原本通用的 `finishPendingDeletes`，沒有另外寫快速學習的測試。
- 程度欄位只在離開輸入框時存：打字中直接關窗會丟掉那幾個字。
- SPEC §8.4.9 的三項（附件一鍵加入共用資源、筆記搬章節、AI 擬課程簡介）這次不做。M4 同步還沒開始。

## 測試

最後一次執行（2026-11-24，第六輪複查修完）：177 個測試檔（1 個跳過）、2,050 個測試通過、8 個跳過；型別檢查、建置、`git diff --check` 通過；改過、新增的檔案都是 LF。

| 測試檔 | 數量 | 內容 |
|---|---|---|
| `src/quick/quick.test.ts`（新） | 16 | 存取（章節、筆記、設定、簡介、資源、刪除標記、評分紀錄的位置）、`place`、預算（`planResources`、其他筆記、資料夾名稱）、prompt（system、上下文、學習包不受影響）、擬學習目標的 prompt 與解析、讀檔範圍（`/chapter`、`/quick`）、總導師的統計與工具、連結、插入共用 PDF、匯出（收集＋Markdown 完整版／精簡版） |
| `src/quick/quickView.test.ts`（新，jsdom） | 2 | 白板頁：沒有學習目標時 📝 停用、寫了之後可以評分、📖 課程簡介；改了學習目標涵蓋度作廢、白板存在筆記的資料夾 |
| 6 個 jsdom 測試（`review-round56`～`61`） | — | 掛載 `SessionView` 改成傳 `place` |
| 比對原始碼的舊測試（`desktop-feedback`、`review-round55`、`62`～`64`、`66`） | — | 跟著新的寫法改：handle 的所屬改用 `placeOwner`、`openAttemptAt`、`navigate` 多了 `setQuick(null)`、刪除的種類 3 → 5、`viewSeq` 多了 `quickKey`；另外加上刪除章節、筆記用的 `handleFor` |

**突變測試**（前景執行、逾時殺整個程序樹、改完逐位元比對還原）：16 種，最後全部抓到——資源都不整份放、整份放進來的不扣預算、放不下一份之後就停、家教也列出自己的筆記、插入共用 PDF 不複製、改了學習目標不作廢涵蓋度、沒有學習目標也能評分、學習目標不清掉編號、快速學習用講義的上下文、快速學習用教學筆記的 system prompt、評分寫進專案的資料夾、課程簡介也寫 `chat.md`、`get_progress` 不認快速學習的 id、快速學習的連結被當成專案的、id 叫 quick 的學習包的連結被當成快速學習、刪除的筆記還能改。第一次跑時「快速學習的連結被當成專案的」沒抓到（測試用的 `#go/quick/c1/n2` 本來就解析不出導覽鍵）：補了 `#go/quick/project` 的例子，同時發現 id 叫 `quick` 的學習包的連結會被誤認，改成章節、筆記的 id 不能有冒號，再跑這兩種都抓到（第一輪複查又找到百分比編碼的冒號、`#go/quick/project`，最後改成 `#quick/`，見文末）。

**瀏覽器實測**（開發版，內建瀏覽器）：
- 快速學習首頁 → ＋ 新章節（打開主頁、左欄出現）→ 寫課程簡介（顯示字數、已存檔）→ 拖曳匯入 md 與影片（影片拒收並說明）→ 匯入兩頁的 PDF（第 2 頁標示沒有文字）。磁碟上的 `index.json`、`intro.md`、`resources.json`、`attachments/` 都對。
- ＋ 新筆記 → 白板頁：麵包屑、「還沒有學習目標」、📝 停用、沒有 🔍 → 寫學習目標（「1.」「-」去掉）→ 📝、🔍 出現 → 📖 課程簡介。
- 「📄 插入 PDF」清單有「共用學習資源」的 PDF → 選它：複製到筆記的 `documents/`、打開選頁 → 插入 2 頁。回章節主頁刪掉那份資源：章節的檔案刪了，筆記裡那一份還在。
- 左欄改筆記名稱：左欄、主頁都更新。刪除開著的筆記：回到章節主頁，資料夾沒了、清單有刪除標記。刪除章節（簡介還沒存完就刪）：回到首頁，資料夾沒有被寫回來。
- 匯出視窗的範圍「⚡ 快速學習：章節 1」。
- 總導師的 📋：只有一個選項（這個章節）時直接開了「章節 1 完整分析 11/24」的新對話，接著跳出「使用 AI 之前」，按 ✕ 拒絕（沒有送出）。

## 怎麼自己試

1. `npm run dev`（或桌面版），左欄「⚡ 快速學習」→「＋ 新章節」。
2. 章節主頁寫課程簡介、選科目、匯入幾份文件（PDF、Word、圖片）。
3. 「＋ 新筆記」，按 🎓 讓 AI 教；試「🪄 請 AI 擬」學習目標、「📄 插入 PDF」選共用的 PDF。
4. 開第二個筆記，問 AI「上一個筆記講到哪裡？」（應該去讀 `/chapter/notes/<名稱>/note.md`）。
5. 學習總導師按 📊 或 📋，看有沒有把快速學習算進來；點對話裡的 `#quick/…` 連結。

## 改動的檔案

- 新：`src/quick/`（`store.ts`、`paths.ts`、`introSave.ts`、`material.ts`、`vfs.ts`、`images.ts`、`objectives.ts`、`mentorData.ts`、`export.ts`、`ChapterHome.tsx`、`QuickView.tsx`、`QuickNotesHeader.tsx`、`quick.test.ts`、`quickView.test.ts`、`reviewRound1.test.ts`、`reviewRound2.test.ts`、`reviewRound3.test.ts`、`reviewRound4.test.ts`）、`src/session/place.ts`、這份文件。
- 改：`SPEC.md`、`README.md`、`docs/user-guide.md`；`src/agent/sessionPrompt.ts`；`src/app/App.tsx`、`AppSidebar.tsx`、`SessionView.tsx`、`ProjectView.tsx`、`ChatAttachments.tsx`（匯出 `AttachmentViewer`、`KIND_ICON`）、`ChatPanel.tsx`（攔 `#quick/`）、`app.css`；`src/attach/store.ts`、`browser.ts`（`pdfMaxBytes`）；`src/components/ImageFlows.tsx`、`Whiteboard.tsx`；`src/export/run.ts`、`print.ts`；`src/i18n/zh-TW.ts`；`src/mentor/MentorView.tsx`、`data.ts`（`attemptDetails`、`parseQuickLink`）、`prompt.ts`、`tools.ts`；`src/pdf/PdfFlows.tsx`、`boardPdf.ts`、`documents.ts`；`src/session/analytics.ts`、`coverage.ts`（`materialHash`）、`annotations.ts`（批改紀錄的 `materialHash`）、`quiz.ts`（每一題的 `objectiveText`）；舊的測試 13 個（見上表，加上 `closeGuard.test.ts`）。

## 另一個 AI 的第一次複查修正（2026-11-24；找到 2 個 P2、3 個 P3，都修了；每一項都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **離開章節後，舊簡介的重試覆蓋新存檔**：離開時存檔失敗一次，立刻回到同一章、輸入新簡介並顯示「已存檔」；5 秒後已經離開的頁面重試成功，磁碟被寫回舊草稿，畫面仍顯示新簡介。另外慢寫入時，編輯簡介後立刻開筆記，📖 課程簡介讀到上一版 | 新的 `src/quick/introSave.ts`：每一次修改有號碼，排到時比已經寫進去的舊就不寫；沒存成功的記成待存稿，已經離開的頁面不再自己重試，新打開的同一章主頁接手（用它、拿新的號碼再存、提醒已經恢復），關窗、匯出前也會重存（`App` 的 `saveAll` 加上 `resaveLeftIntros`、`hasLeftIntros`）；刪除章節後丟掉它的待存稿。`readIntro` 排進 `intro.md` 的佇列，前面的存檔寫完才讀 |
| P2 | **同一輪家教與紅筆批改使用不同版本的教材**：`freshMaterial` 讀到新版，家教呼叫的 `doReview` 仍用回合開始時畫面上的 `material` | `doReview`、`doCoverage`、`examinerInput` 多一個教材參數（預設畫面上的）；家教回合裡的紅筆、💡 提示前的涵蓋度、家教排的口試（`startQuiz("agent", m)`）都傳這一輪讀到的 `m` |
| P3 | **較早的清單讀取讓已刪章節重新出現** | 章節清單用總導師對話清單的 `listApplier`（照開始讀的順序、`removingChapters` 不放回）；筆記清單同樣的規則（`readQuickNotes`、`removingNotes`）。確認刪除時先記下，刪除失敗才拿掉並重讀 |
| P3 | **儲存學習目標後，章節主頁仍顯示舊的數量** | `SessionView` 存好學習目標後呼叫 `onQuickNoteChanged`，`App` 重讀筆記清單 |
| P3 | **id 為 quick 的既有學習包，封面連結被當成快速學習**（`#go/quick/project`、`#go/quick/notes%3Ach01`） | 快速學習的連結改成 `#quick/<章節>/<筆記>`，和 `#go/` 完全分開；`parseGoLink` 拿掉對快速學習的特別處理。`ChatPanel` 攔下 `#quick/`；總導師的 prompt、`get_progress` 給的連結、SPEC §8.4.5 跟著改（這個功能還沒提交，沒有舊的 `#go/quick/` 連結要相容） |

- **測試**：新的 `src/quick/reviewRound1.test.ts`（jsdom，9 個）：
  - 號碼與待存稿的規則（比較舊的不寫、還開著的頁面的待存稿不交出去、比較舊的不蓋掉比較新的、重存）。
  - 讀簡介排在還沒寫完的存檔後面（寫入停住時讀，拿到的是新版）。
  - 檢查者的例子：離開時存檔失敗 → 回到同一章接手那一份 → 輸入新的存好 → 等過 5.6 秒，磁碟和畫面都還是新的。
  - 離開之後一直存不成功：舊頁面不再寫（寫入次數不變），關窗前重存寫進去。
  - 同一輪的教材：本機的模型替身記下紅筆批改員、涵蓋度檢查員拿到的教材；筆記打開之後改了簡介，按 💡 提示，兩個都拿到新簡介。
  - 清單的讀取順序（比對 `App.tsx` 的寫法），以及 `listChapters` 在刪除前開始讀時回傳舊清單（所以畫面要自己擋）。
  - 存了學習目標會呼叫 `onQuickNoteChanged`。
  - 對話框攔下 `#quick/`、Markdown 保留這個網址。
  - `quick.test.ts` 的連結測試改成 `#quick/`，加上 id 叫 quick 的學習包的三種連結照舊是專案的；`closeGuard.test.ts` 跟著 `saveAll` 的新寫法改。
- **突變測試**：14 個修正的突變，第一次抓到 12 個；沒抓到的 2 個是測試寫得不夠（「比較舊的待存稿蓋掉比較新的」的例子剛好被「已經寫過更新的」擋住；比對原始碼的測試用 `indexOf` 比先後，那一行被刪掉時是 -1，照樣比較小）。補了測試（換一個還沒寫過的章節；先檢查那一行存在），再跑這 2 個加上「刪除的筆記沒有記成正在刪除」，3 個都抓到。原本那 15 個也重跑，都還抓到（「快速學習的連結被當成專案的」那一行已經拿掉，不適用）。
- **瀏覽器實測**（開發版）：章節主頁輸入簡介的第二版，不等自動存檔就從清單打開筆記，📖 課程簡介顯示第二版；在筆記存 3 個學習目標，從麵包屑回到章節主頁，清單顯示「3 個學習目標」。另外發現內建瀏覽器的 OPFS 檔案又被清掉了（110 個資料夾、0 個檔案，和之前記下的現象一樣，專案的 pack.json 也不見），重新建了測試資料。

## 另一個 AI 的第二次複查修正（2026-11-24；第一次的五項都通過，另外找到 1 個 P2、2 個 P3，都修了；每一項都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **教材更新後，提示與評分仍沿用舊涵蓋度**：先檢查涵蓋度並存檔，再改課程簡介、白板與學習目標不動，重開筆記；💡 和 📝 都拿到新簡介，卻沿用舊的涵蓋度，新的評分紀錄也算進了舊結果。快取只看白板有沒有改 | 涵蓋度的結果多記教材的指紋（`materialHash`：學習目標＋講義；快速學習是課程簡介與整份放進來的資源）；`isStale` 白板或教材不一樣都算過時（之前存的結果沒有指紋，只看白板）。打開時、白板修改時、每一輪重讀教材之後都照這個標示「白板或教材改過了，結果可能過時」；💡、📝 前遇到過時的就重新檢查。📝 評分開始前也重讀教材（筆記開著時教材改了也用新版） |
| P3 | **晚到的快速學習連結蓋過後來的操作**：點了 `#quick/` 連結、清單讀得慢，這時從左欄打開另一章，舊的讀取回來後畫面跳回連結的章節；等的時候刪掉連結的筆記，回來後停在「載入中…」 | 按下連結時記下 `switchGuard()`，讀完清單畫面換了、開始了 AI 就不切、不報錯；刪除中的筆記不算。另外 `QuickView` 在清單讀到之後還找不到章節、筆記就說明並可以回去（不只是連結，任何原因不在了都不會一直「載入中」） |
| P3 | **科目更新的第一輪，提示詞與工具清單不一致**：筆記開著時章節改成自然科學，這一輪的 system prompt 已經有化學模組，工具清單還照舊科目產生（沒有 draw_chem 等） | `runAgentTurn` 的 `chem` 改用這一輪 `promptInput` 算的（和 system prompt 同一個） |

- **測試**：新的 `src/quick/reviewRound2.test.ts`（jsdom，9 個）：
  - `isStale` 的規則（教材不一樣也過時；舊結果沒有指紋只看白板）。
  - 檢查者的例子：存了涵蓋度 → 改課程簡介 → 重開筆記：標示含「教材」的可能過時；💡 重新檢查，家教拿到新的結果；存下的新結果記著新教材的指紋、不再過時。
  - 📝 評分重新檢查，評分員拿到新的涵蓋度與新教材；筆記開著時才改簡介，📝 也用新版。
  - 🎓 這一輪重讀教材之後標示過時（沒有多花一次檢查）；教材沒改時沿用存下的結果。
  - 連結：比對 `App.tsx` 的寫法（`switchGuard` 在讀清單之前、`valid()` 在切過去與報錯之前、刪除中的筆記不算）。
  - `QuickView`：清單讀到前「載入中」、讀到後找不到章節、筆記的說明與回去的按鈕。
  - 科目：筆記開著時改成自然科學，這一輪的 system prompt 有化學模組、`chem` 是 true。
  - `reviewRound1.test.ts` 比對章節清單寫法的那一行跟著新的排版改（多了 `chaptersReady`）。
- **突變測試**：12 個全部抓到——涵蓋度只看白板、新的結果不記教材的指紋、提示前只看白板、評分前只看白板、評分前不重讀教材、打開時不照教材標示過時、重讀教材後不標示過時、工具清單用畫面那一次的科目、晚到的連結照樣切過去、連結認刪除中的筆記、找不到章節（筆記）一直顯示載入中。
- **瀏覽器實測**（開發版）：快速學習、章節主頁、筆記照常打開。內建瀏覽器的 OPFS 檔案又被清空一次；在瀏覽器裡建資料、重新整理之後檔案還在（3 個），所以不是 App 開啟時造成的，是在兩次對話之間被清掉（和之前記下的現象一樣）。

## 另一個 AI 的第三次複查修正（2026-11-24；第二次的三項都通過，另外找到 1 個 P2、2 個 P3，都修了；每一項都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **教材更新後，評分仍引用舊的紅筆批改**：先紅筆批改，再改課程簡介、白板不動，重開筆記後按 📝；評分員拿到新教材和重新檢查的涵蓋度，卻還是舊的重大錯誤標記，新的評分紀錄也算進了紅筆統計。紅筆的快取只看白板 | 比照涵蓋度：批改紀錄（`ReviewRun`）也記教材的指紋 `materialHash`；`needsReview` 白板或教材改過就要重新批改（之前存的紀錄沒有指紋，只看白板）。📝 評分前照這個判斷 |
| P3 | **接連點兩個快速學習連結，第二次點擊可能失效**：清單還在讀時先點甲再點乙，甲先讀完、畫面開了甲，乙讀完時被當成過時（畫面換過了） | `followLink` 一開始記下這是第幾次點連結（`linkSeq`）；讀完清單時不是最後點的那一次就不切。甲讀完時已經不是最後一次，不切；乙照常打開 |
| P3 | **筆記保持開啟時，手動檢查涵蓋度仍可能用舊教材**（符合當時文件寫的行為：只有家教的一輪和評分重讀） | 每一個 AI 動作開始前都重讀教材：🔍、🖍、🙋 按鈕，以及口試的每一次回答、提早結束時的摘要（家教的一輪、📝 本來就重讀）。這樣存下的涵蓋度、批改紀錄記的也是新教材的指紋 |

- **測試**：新的 `src/quick/reviewRound3.test.ts`（jsdom，9 個；本機的模型替身記下紅筆批改員、涵蓋度檢查員、口試官、評分員拿到的教材）：
  - `needsReview` 的規則（教材不一樣也要重新批改；舊紀錄沒有指紋只看白板；沒批改過要批改）。
  - 檢查者的例子：紅筆批改後改課程簡介、重開筆記，📝 評分前重新批改、用新教材；筆記開著時才改也一樣；教材、白板都沒改時沿用（不多批改一次）。
  - 筆記開著時改了課程簡介：🔍、🖍（存下的批改紀錄記著新教材的指紋）、🙋 都用新版；口試中又改：回答、提早結束的摘要都用最新的。
  - 連結：比對 `App.tsx` 的寫法（一開始記下第幾次、讀完清單時比對）。
  - `reviewRound2.test.ts` 比對連結的那兩行跟著新的寫法改。
- **突變測試**：9 個全部抓到——紅筆只看白板、批改紀錄不記教材的指紋、評分前的紅筆只看白板、🔍／🖍／🙋 不重讀教材、口試的回答／摘要不重讀教材、不是最後點的連結照樣切過去。
- **瀏覽器實測**（開發版）：快速學習的章節主頁、筆記照常打開（沒有學習目標時 📝 停用）。內建瀏覽器的 OPFS 檔案在跑測試的時候又被清掉一次；檢查腳本找「章節」按鈕時點到了「＋ 新章節」，多建了一個測試章節（只在瀏覽器的測試資料裡）。

## 另一個 AI 的第四次複查修正（2026-11-24；第三次的三項都通過，另外找到 1 個 P2、1 個 P3，都修了；每一項都有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P2 | **舊口試會替新學習目標加分**：答對「直線斜率」的口試題後，把唯一的學習目標改成「說明圓面積公式」，再按評分；涵蓋度檢查員判定「未涵蓋」，評分卻提高為「部分涵蓋」。評分只比對目標序號，舊口試答對的第 1 題算到新的第 1 個目標 | 口試的每一題多記出題當時那個學習目標的文字（`objectiveText`）。評分時照文字對到現在的學習目標：順序換了照樣對得上，改掉的不算；給評分員、家教的口試紀錄照現在的序號標，改掉的註明「當時的學習目標…現在已經改了」。之前的紀錄沒有文字，照序號（和原本一樣）。學習包的一刷也一樣（學習包更新時學習目標也可能改） |
| P3 | **已作廢的連結仍會跳出錯誤**：先點甲再點乙，乙已經打開後甲的讀取才失敗，畫面留在乙卻顯示甲的錯誤 | 讀取失敗的處理也比對是不是最後點的那一次、畫面有沒有換，不是就不報錯 |

- **測試**：新的 `src/quick/reviewRound4.test.ts`（jsdom，5 個；本機的模型替身當口試官、涵蓋度檢查員、評分員）：
  - 規則：新口試的每一題記下目標文字；目標沒改照算、順序換了照文字對、檢查者的例子（唯一的目標換掉）不算；口試文字的標示；之前的紀錄照序號；沒有對應目標的題目不算。
  - 檢查者的例子：答對「直線斜率」後把目標換成「說明圓面積公式」，📝 評分時評分員拿到的答對目標是空的、口試紀錄註明已經改了；目標沒改時照樣算 [1]。
  - 實際口試（兩題）：存下的每一題都記著目標的文字。
  - 連結：比對 `App.tsx` 讀取失敗的處理。
- **突變測試**：8 個全部抓到——照序號算不看文字、第一題／下一題不記目標的文字、開始口試／回答時沒給學習目標、評分照序號算口試、給評分員的口試文字照序號標、作廢的連結照樣報錯。

## 另一個 AI 的第五次複查修正（2026-11-24；第四次的兩項都通過、可以提交，另外找到 1 個 P3，修了；有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P3 | **相同文字的兩個目標會合併計分**：兩條文字完全一樣的學習目標，口試分別答對（兩題各自記著目標 1、2），評分照文字找第一個符合的，兩題都算到目標 1：涵蓋度 0／3，應該是 1／3 | `currentObjective` 先看原本的序號上是不是還是同一段文字，是就照原序號；不是（換了順序、改掉了）才照文字找 |

- **測試**：`src/quick/reviewRound4.test.ts` 加 1 個：三個目標裡前兩個文字一樣，口試分別答對 → 答對的目標是 [1, 2]、口試紀錄標「第 2 題（學習目標 2）」；原本的序號上換成別的文字時才照文字找。
- **突變測試**：拿掉「原序號上文字一樣就照原序號」那一行，測試抓到。

## 另一個 AI 的第六次複查修正（2026-11-24；第五次的原案例通過、可以提交，另外找到 1 個 P3，修了；有測試，拿掉修正時測試會失敗）

| | 問題 | 修法 |
|---|---|---|
| P3 | **同文目標換序後仍可能合併計分**：目標「斜率、斜率、截距」，口試答對前兩項，再改成「截距、斜率、斜率」；兩題都算到第 2 項、第 3 項漏計（涵蓋度 1／3 → 0／3）。第五次的修法只在原本的序號上文字一樣時照原序號，換了順序就照文字找第一個 | 出題時多記 `objectiveNth`：這個目標是當時清單上同一段文字的第幾個（第一個時不記）。評分時在現在的學習目標裡找同一段文字的第幾個；同文字的少了（找不到）就不算。第五次加的「原序號上文字一樣就照原序號」拿掉（這個做法已經包含它） |

- **測試**：`src/quick/reviewRound4.test.ts` 的同文目標測試加上：記下的 `objectiveNth`（第一個不記、第二個是 1）；檢查者的例子換成「截距、斜率、斜率」時答對的是 [2, 3]、口試紀錄標「第 2 題（學習目標 3）」；同文字的只剩一個時第一題對到它、第二題註明已經改了。
- **突變測試**：3 個都抓到——不看同文字的第幾個、出題時不記第幾個、同文字的不夠時算到第一個。
