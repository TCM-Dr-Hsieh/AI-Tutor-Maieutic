# AI-Tutor-Maieutic SPEC

> 狀態：v0.1 草案（2026-11-17），整理自設計討論，尚未開始實作。
> Maieutic（產婆術）：蘇格拉底不直接給答案，而是用提問引導學生自己「生出」理解。這也是本 App 所有 AI agent 的教學原則。

---

## 1. 產品定位

**AI-Tutor-Maieutic** 是一個通用的 AI 個別指導學習 App。使用者把自己想學的材料（PDF、Word、純文字、Markdown、線上影片、本機影片）交給 Claude Code 或 Codex，透過 **ai-tutor-skill** 做成「學習包」，匯入 App 後就成為一個**專案（project）**，依章節學習：

1. 看教學影片（線上影片直接開啟連結）。
2. 在「教學筆記」白板上用費曼學習法自己講一次，或讓 AI 一步一步在白板上教。
3. 寫「經典題目」，AI 家教一步一步引導解題。
4. 每一刷都可以請 AI 分析學習成效、打分數；「學習總導師」彙整所有專案，指出優缺點與補強建議。

- 不限年齡、不限科目（App 定位 13 歲以上、一般用途；未成年人由家長協助設定 AI 金鑰）。
- 核心的「Markdown 筆記白板 + 可讀寫白板的 AI agent」來自參考專案 `D:\my_code\game-my-school-tools`（以下稱**參考專案**）；agent 的主 agent／subagent 分工參考 `D:\my_code\AntiGravity_code\TCM-Meridian`（以下稱 **TCM-Meridian**）。

---

## 2. 已定案的決策

| 主題 | 決定 |
|---|---|
| 名稱 | AI-Tutor-Maieutic；GitHub：`TCM-Dr-Hsieh/AI-Tutor-Maieutic`（開發期間私人） |
| 平台 | Tauri 2。先做 Windows，再做 Android 平板；macOS／iPad 等有 Mac 再做 |
| 上架 | 公開上架；先上 Microsoft Store 與 Google Play |
| 年齡分級 | 13 歲以上、一般用途 |
| 介面語言 | 先做繁體中文；所有介面文字集中管理，之後加英文 |
| AI 金鑰 | 第一版只支援使用者自備金鑰（BYOK）；提供「一鍵連結 OpenRouter」（OAuth PKCE）＋免費模型預設組合；所有 AI 呼叫集中在一個模組 |
| 學習包 | 第一版只能用 ai-tutor-skill 產生、只能匯入自己的學習包（不做分享）；之後提供官方免費學習包下載 |
| 教學影片 | 以「App 內播放的旁白投影片」為主，mp4 為選配；TTS 預設 Edge TTS，可選 API 或本機 TTS（skill 詢問） |
| 線上影片 | 通常每節一支，直接沿用、不另做影片；一支長影片涵蓋整門課時，建議使用者下載到本機，由 agent 切成每節一支（需附逐字稿；沒有時可選 AI 轉錄） |
| 經典題目 | 每節 4～10 題（依內容多寡）；允許 AI 自編題（標註）；每題必填出處與授權 |
| 白板 | 維持文字（Markdown）白板；手寫只在圖案視窗裡畫 |
| 紅筆 | 獨立的批改圖層，只標文字 |
| 左欄 | 移除「版本歷史」「清空白板」按鈕與「誰寫的？」統計；diff 點照常在背景記錄 |
| 已完成(n) | 顯示最近一次評分 |
| 匯出 | 精簡版（只有白板）／完整版（加 AI 對話與評分紀錄）；匯出整個專案時合成一份 PDF |
| 內容審查員 | 預設關閉，設定中可開「嚴格模式」 |
| 同步 | 本機優先；之後用 Google Drive 的 App 專用隱藏資料夾同步學習進度；影音檔是否同步由使用者選擇；金鑰不同步 |
| 授權 | App：GPL-3.0；ai-tutor-skill 與學習包格式：MIT；名稱與圖示不在授權範圍內 |

---

## 3. 里程碑

| 階段 | 內容 | 完成標準 |
|---|---|---|
| **M1 學習包** | 學習包格式 v1（§5）、檢查腳本、ai-tutor-skill（§6） | 用 skill 從一份 PDF 產出一個小型學習包，通過檢查腳本 |
| **M2 桌面版核心** | 參考專案移植到 Tauri（Windows）、檔案儲存、專案樹、講義與影片播放、教學筆記與經典題目 session、評分與紀錄、化學模組（§9.1）、匯出 md／PDF、一鍵連結 OpenRouter | 匯入 M1 的學習包，完整走過「看影片 → 筆記 → 題目 → 評分 → 匯出」；能畫出並批改有機反應機構 |
| **M3 進階功能** | 圖片功能（§11）、紅筆（§10）、口試官與涵蓋度檢查、嚴格模式、免費模式（§16.3）、各角色模型、學習總導師（§12.5） | 總導師能讀到所有專案的紀錄並產出完整分析 |
| **M4 跨裝置與上架** | Android 平板版、Google Drive 同步、隱私權政策頁、商店上架流程 | Microsoft Store 與 Google Play 上架 |

M1 先做，因為 App 需要真實的學習包才能測試。

M2 分成五個檢查點，每一個做完都能在瀏覽器裡實際操作：

| 檢查點 | 內容 |
|---|---|
| 1. 基礎與匯入 | 參考專案移植、Tauri 2 專案、檔案儲存（瀏覽器開發用 OPFS）、TypeScript 版學習包檢查器、匯入資料夾或 zip、專案封面 |
| 2. 瀏覽與影片 | 專案樹、麵包屑、講義頁、旁白投影片播放器、mp4 與線上影片 |
| 3. 兩種 session 與評分 | 教學筆記、經典題目、prompt 組合、評分員與紀錄、已完成(n)；化學方程式視窗升級（§9.1.1） |
| 4. 化學：有機反應與機構 | 反應式文字區塊、化學編輯視窗（Ketcher＋機構層）、AI 的化學工具、立體化學、3D 模型、名稱查詢、結構答案（§9.1.2～9.1.6） |
| 5. 匯出與桌面版 | 匯出 md／PDF、一鍵連結 OpenRouter、Windows 安裝檔 |

M3 也分成五個檢查點（2026-11-18 定案）。學習總導師要讀紅筆與口試紀錄，所以放最後：

| 檢查點 | 內容 |
|---|---|
| 1. 紅筆批改 ✅ | `annotations.json`、定位與狀態、白板上的紅筆、🖍 批改、匯出紅筆（§10）；設定中各角色的模型（§16.1） |
| 2. 涵蓋度與口試官 ✅ | 涵蓋度檢查員、白板上方的學習目標清單、🙋 考考我、評分改用紅筆＋涵蓋度＋口試結果（§12.4、§13） |
| 3. 圖片功能 | 插入或貼上圖片、從講義插入、裁切、AI 微調、`insert_lecture_image`、`edit_image`（§11） |
| 4. 嚴格模式與免費模式 | 內容審查員（§12.4）、免費模型預設組合（§16.3） |
| 5. 學習總導師 | 左欄總導師、對話、唯讀工具、學習者畫像、專案報告、使用教學（§12.5） |

---

## 4. 技術架構

### 4.1 技術選擇

| 層 | 選擇 | 備註 |
|---|---|---|
| 外殼 | Tauri 2 | Windows（WebView2）、Android（系統 WebView）；之後 macOS／iOS（WKWebView） |
| 前端 | TypeScript、React 19、Vite | 沿用參考專案 |
| 白板 | CodeMirror 6 + 自製即時預覽、KaTeX（mhchem）、MathLive、Fabric.js、MathJax 3、Mermaid、SmilesDrawer、markdown-it、mathjs、nerdamer | 沿用參考專案 |
| 化學 | Ketcher、RDKit.js、OpenChemLib、3Dmol.js | §9.1；只在使用化學功能時載入 |
| 儲存 | 本機檔案（Tauri fs）；瀏覽器開發模式用 OPFS（Origin Private File System），目錄結構相同 | 取代參考專案的 IndexedDB（§15） |
| AI | OpenAI 相容 Chat Completions（預設 OpenRouter），從使用者裝置直接呼叫 | §16 |
| 單一執行個體 | `tauri-plugin-single-instance` | 同一台裝置只開一個 App 視窗，不再需要參考專案那套多分頁衝突保護；版本號與刪除標記保留給同步使用 |

### 4.2 程式碼分層（規劃）

```
src/
  app/         版面、路由（左欄樹 → 主畫面）
  pack/        學習包讀取、檢查、匯入與更新
  storage/     儲存介面：tauri（檔案）、web（OPFS，開發用）
  ai/          所有 AI 呼叫：chat、產圖、模型能力查詢、OpenRouter 連結（OAuth PKCE）
  agent/       ReAct 迴圈、工具、prompt 模組、subagents
  editor/      白板控制器（diff 點、逐行來源）、即時預覽、紅筆圖層
  figure/      繪圖 DSL、圖檔格式、圖案編輯視窗
  session/     刷題紀錄、評分紀錄
  export/      md、PDF 匯出
  sync/        Google Drive 同步（M4）
  i18n/        介面文字（zh-TW）
  components/  各種視窗與面板
src-tauri/     Tauri（Rust）
skills/ai-tutor-skill/   skill（MIT）
docs/          格式規格、白板規格、使用說明
```

### 4.3 從參考專案移植

- **直接沿用**：`editor/board.ts`、`editor/livePreview.ts`、`figure/*`、`lib/lineOps.ts`、`lib/history.ts`、`lib/markdown.ts`、`agent/loop.ts`、`agent/tools.ts`、`agent/openrouter.ts`、各輸入視窗（數學、化學、結構式、表格、Mermaid、圖案）。
- **改寫**：`lib/problems.ts` → `pack/`；`lib/workspace.ts`（IndexedDB）→ `storage/` + `session/`；`components/Sidebar.tsx`（題目清單 → 專案樹）；`agent/prompt.ts`（寫死的「國中生、數理」→ 依學習包參數組合的 prompt 模組，§12.2）。
- **移除**：版本歷史與清空白板的入口、「誰寫的？」統計、瀏覽器內建的 `confirm()`（改成 App 內對話框）。
- 參考專案有約 30 個檔案的修改還沒 commit，移植時以**工作目錄**為準。參考專案 SPEC 第 4～6 節（白板、圖案系統、agent）一併搬到 `docs/whiteboard.md`，作為白板細節的規格。
- 參考專案可能還有沒發現的小 bug：移植時先跑原本的單元測試，再補上新功能的測試。

---

## 5. 學習包格式 v1

學習包是一個資料夾（或該資料夾壓縮成的 `.zip`，檔名使用 UTF-8）。格式規格以 MIT 授權公開，放在 `skills/ai-tutor-skill/references/pack-format.md`，與本節同步維護。

### 5.1 目錄結構

```
<pack>/
  pack.json                  中繼資料與章節順序（§5.2）
  cover.md                   專案封面（約 500 字）
  guidance.md                專案層級的教學方針（給所有 agent）
  credits.md                 圖片與素材的來源、授權
  overview/                  總課綱 lecture
    lecture.md
    images/
    video/
  ch01/                      第 1 章
    intro/                   章總論 lecture（可省略）
      lecture.md  images/  video/
    s01/                     第 1 節
      lecture.md
      images/
      video/
      problems/
        p01/  question.md  answer.md  images/
        p02/  ...
    s02/ ...
  ch02/ ...
```

### 5.2 `pack.json`

```json
{
  "format": "ai-tutor-pack",
  "formatVersion": 1,
  "id": "jh1-math-a-7f3c",
  "version": "1.0.0",
  "title": "國中一年級數學（上）",
  "language": "zh-TW",
  "subjectProfile": "math",
  "audience": "國中一年級",
  "createdAt": "2026-11-17T14:00:00+08:00",
  "generator": { "name": "ai-tutor-skill", "version": "0.1.0", "agent": "claude-code" },
  "sources": [
    { "title": "某某講義.pdf", "kind": "pdf", "license": "user-provided" }
  ],
  "overview": { "title": "課程總覽" },
  "chapters": [
    {
      "id": "ch01",
      "title": "第 1 章 整數的運算",
      "intro": { "title": "第 1 章總論" },
      "sections": [
        { "id": "s01", "number": "1-1", "title": "正負數的意義", "problems": ["p01", "p02", "p03", "p04"] }
      ]
    }
  ]
}
```

- **id 規則**：`[a-z0-9][a-z0-9-]{0,40}`，同一層內不重複；**資料夾名稱 = id**（一律 ASCII，避免 zip 編碼問題）；標題可以是任何語言。
- **id 不可變**：學習包更新時，同一個章、節、題目的 id 不能改；順序以 `pack.json` 為準，不看 id。這樣重新匯入新版時，已有的刷題紀錄才找得到原來的節點。
- **節點路徑**：`overview`、`ch01`、`ch01/intro`、`ch01/s01`、`ch01/s01/p03`。
- `intro` 省略代表這一章沒有總論。每一章至少要有一節。
- `subjectProfile`：`math`、`science`、`language`、`humanities`、`programming`、`general`（影響 prompt 與可用工具，§12.2）。
- `audience`：自由文字，例如「國中一年級」「大學電機系大二」「社會人士、零基礎」。
- `id` 整個學習包唯一且不變（skill 產生時加上亂數尾碼）；`version` 用語意化版本號。

### 5.3 `cover.md`、`guidance.md`、`credits.md`

- **cover.md**：約 500 字（400～700 字）的封面文案，介紹這門課學什麼、適合誰、學完能做什麼；可放一張封面圖。點選專案時顯示。
- **guidance.md**：所有 agent 都會讀到的教學方針，建議段落：學習者程度、這門科目的教法重點、用語習慣、可以用與不可以用的方法（例如「不用三角函數」）、常見迷思、評分時特別注意的地方。使用者可以在 App 裡修改（修改存在專案的 `overrides.json`，不改動原始學習包）。
- **credits.md**：列出每張圖片、每份素材的來源與授權。

### 5.4 `lecture.md`

```markdown
---
title: 1-1 正負數的意義
objectives:
  - 能說明正數與負數如何表示相反意義的量
  - 能在數線上標出正負數
  - 能比較正負數的大小
keywords: [正數, 負數, 數線, 相反數]
estimatedMinutes: 25
---

（完整課程內容：Markdown，可用 $LaTeX$、```mermaid、```smiles、表格與圖片）
![數線示意](images/number-line.png)
```

- `objectives`：3～7 個學習目標，必填。用於費曼評分的「涵蓋度」與 AI 帶學的進度追蹤。
- 內容要是**完整的課程內容**，自己就能讀懂：觀念說明、例子、圖、常見錯誤、重點整理。
- **總課綱 lecture**（`overview/`）：課程地圖（整個章節架構，建議附一張 mermaid 心智圖）＋背景知識（這門課的緣由、學了對未來有什麼幫助）＋先備知識＋建議學習方式。
- **章總論**（`chXX/intro/`）：視情況提供，例如這一章有 3 節以上，或需要把前後章節串起來時。

### 5.5 `video/`

`video/video.json` 列出可用的影片，第一個是預設：

```json
{
  "items": [
    { "kind": "online", "url": "https://www.youtube.com/watch?v=xxxx", "title": "1-1 正負數", "start": 0 },
    { "kind": "file", "path": "lecture.mp4", "subtitles": "lecture.vtt" },
    { "kind": "slides", "slides": "slides.md", "timing": "timing.json" }
  ]
}
```

| kind | 來源 | App 的播放方式 |
|---|---|---|
| `online` | 使用者給的線上影片（每節一支） | 用系統瀏覽器開啟（有 `start` 時帶上起始秒數） |
| `file` | 本機長影片切割後的每節影片，或 skill 選配輸出的 mp4 | App 內播放器；有字幕就顯示 |
| `slides` | skill 產生的旁白投影片（預設） | App 內投影片播放器：自動翻頁、旁白音檔、字幕、暫停、調速、上下一頁 |

**旁白投影片**：

- `slides.md`：Marp 相容格式（`---` 分頁；每頁的旁白寫在該頁的 HTML 註解 `<!-- ... -->`，也就是 Marp 的講者備註）。圖片引用 `../images/...`。
- `audio/001.mp3`…：每頁一個旁白音檔（TTS 產生）。
- `timing.json`：

  ```json
  { "tts": { "engine": "edge", "voice": "zh-TW-HsiaoChenNeural" },
    "slides": [ { "audio": "audio/001.mp3", "duration": 12.4 } ] }
  ```

- 沒有音檔時，App 改用系統語音朗讀旁白。
- 選配的 mp4：用 Marp CLI 把投影片轉成圖片，再用 ffmpeg 合成音檔與圖片，輸出 `lecture.mp4`，在 `video.json` 加一個 `file` 項目。

### 5.6 經典題目

沿用參考專案的題目格式（`question.md` 學生看得到；`answer.md` 只有 agent 看得到）。

`question.md`：

```markdown
---
title: 溫度變化的正負數表示
type: single-choice
difficulty: 2
origin: ai-authored
source: AI 自編（依 1-1 學習目標 2）
license: ai-authored
tags: [數線, 正負數]
---

（題目內容；附圖 ![圖一](images/fig1.png)）
```

| 欄位 | 值 |
|---|---|
| `type` | `single-choice`、`multiple-choice`、`fill-in`、`short-answer`、`open-ended`、`proof`、`essay`、`code` |
| `difficulty` | 1～5 |
| `origin` | `document`（使用者文件裡的例題、習題）、`exam`（公開考試試題）、`open-license`（開放授權教材）、`ai-authored`（AI 自編） |
| `source` | 必填：出處文字（例如「115 年國中教育會考數學科第 4 題」「某某講義 p.23 習題 3」） |
| `license` | 必填：`user-provided`（使用者自己的素材，只限自用）、`public-domain-exam`（依法不受著作權保護的考試試題）、SPDX 授權代碼（例如 `CC-BY-4.0`）、`ai-authored` |

`answer.md`：

```markdown
---
answer: "(C)"
verified: true
verifyNote: 另一個 subagent 獨立重解，答案一致
guidance: |
  （這一題給 agent 的教學方針，可省略）
---

## 正確答案
## 解題步驟（引導用，一次一步）
## 詳解
## 常見錯誤
## 評分要點（非選擇題）
```

- `verified: false` 代表 skill 驗證時答案不一致或無法確認；App 會在題目卡上提醒。
- `answerSmiles`（選填，字串或字串陣列）：答案是化學結構時的 SMILES，評分時由 RDKit 判斷學生的結構是否為同一分子（§9.1.6、`docs/chem.md` §3）。這是格式 v1 的向後相容擴充（M2 檢查點 4）。
- 題目的 `guidance` 會和專案的 `guidance.md` 一起放進 agent 的 prompt；App 在題目卡上提供「教學方針」欄位（預設收合），可以修改。

### 5.7 檢查規則（`validate_pack.py`）

完整的規則見 `skills/ai-tutor-skill/references/pack-format.md` §9（以那份為準）。摘要：

錯誤（不能匯入）：

- `pack.json` 欄位缺漏或格式錯誤；`formatVersion` 不支援；id 不合規則或重複；某一章沒有任何一節。
- `cover.md`、`guidance.md`、`overview/lecture.md`、各 lecture 的 `lecture.md` 缺少；`lecture.md` 沒有 `title` 或 `objectives`。
- 題目缺少 `question.md`、`answer.md`，或缺少必填欄位（`source`、`license`、`verified` 等）。
- 圖片或影片連結找不到檔案、跑出學習包、或是網路圖片；`$$` 或 ``` 不成對；`video.json`、`timing.json` 格式錯誤或頁數不符。

警告（可以匯入）：

- 沒有 `credits.md`；封面字數不在建議範圍；學習目標不在 3～7 條；lecture 內容太短。
- 有題目的節，題數少於 4 題或多於 10 題；`verified: false` 的題目。
- 投影片沒有旁白、旁白裡有 LaTeX 或 Markdown 符號；學習包裡有 `pack.json` 沒列出的項目；圖片超過 2 MB；學習包超過 500 MB。

### 5.8 匯入與更新

- 匯入資料夾或 `.zip`，先跑同一套檢查（App 內建 TypeScript 版的檢查器）。學習包原檔存在專案的 `pack/` 目錄，視為唯讀。
- 匯入的學習包 `id` 已存在 → 進入「更新」流程：顯示新舊版本號與差異（新增、移除的節點），確認後換掉 `pack/`。
  - 節點 id 還在：刷題紀錄、評分紀錄照舊。
  - 節點被移除：它的刷題紀錄移到專案的「已移除的節點」，不會刪除。

---

## 6. ai-tutor-skill

### 6.1 形式與安裝

- 位置：`skills/ai-tutor-skill/`（MIT）。內容：`SKILL.md`、`references/`（學習包格式、內容撰寫指引、題目驗證指引）、`scripts/`（Python 3.10 以上）、`requirements.txt`。
- 支援 Claude Code 與 Codex：兩者都使用 `SKILL.md` 格式的 skill，各自複製到自己的 skills 目錄即可。安裝步驟寫在 README。
- 外部工具：ffmpeg（影片切割、合成 mp4）、Node.js（選配：用 Marp CLI 輸出 mp4）。

### 6.2 開始前詢問使用者

1. **素材**：檔案（PDF、Word、純文字、Markdown）、線上影片連結、本機影片，或一句指令（例如「整理國中一年級數學課綱」）。
2. **學習者程度與語言**（`audience`、`language`）；skill 依素材推測 `subjectProfile`，請使用者確認。
3. **要產生哪些內容**：
   - 教學影片：要不要做？有線上影片的節點直接沿用，不另做。
   - 經典題目：要不要做？每節題數自動決定（4～10 題），或由使用者指定。
4. **影片細節**：TTS 用哪一種（Edge TTS（預設）／OpenRouter 的 TTS 模型／本機 TTS），選哪個聲音；要不要另外輸出 mp4。
5. **沒有逐字稿的影片**：AI 轉錄（本機 Whisper，免費但較慢／API 轉錄）或不轉錄。線上影片沒有字幕時同樣詢問，並告知下載音訊在部分網站的使用條款上屬於灰色地帶。
6. **題目來源**：允許哪些來源（文件內題目、公開考題、開放授權教材、AI 自編）。
7. **圖片**：能不能呼叫產圖 API（需要 OpenRouter 金鑰）；不能時只用 SVG、Mermaid、matplotlib 與素材原圖。

### 6.3 產生流程

| 步驟 | 內容 | 產出 |
|---|---|---|
| 0. 環境檢查 | Python 套件、ffmpeg、金鑰 | — |
| 1. 解析素材 | PDF、Word 轉文字並擷取原圖；線上影片抓字幕；本機影片讀逐字稿或轉錄 | `work/sources/`（不放進學習包） |
| 2. 課程地圖草案 | 章、節、各節學習目標、預計題數 | `work/course-map.md` → **請使用者確認或修改** |
| 3. 專案層級內容 | `cover.md`、`guidance.md`、總課綱 lecture | — |
| 4. 各章內容 | 章總論（視情況）、各節 `lecture.md` 與圖片；可以每章派一個 subagent 平行處理 | 每完成一章就存檔 |
| 5. 經典題目 | 蒐集、改寫或自編 → 寫詳解 → 由**另一個 subagent 不看答案獨立重解** → 比對；數值題用 Python（sympy）驗算；不一致就修正，或標 `verified: false` | `problems/` |
| 6. 教學影片 | 旁白投影片 → TTS → `timing.json` →（選配）mp4；或線上影片 → `video.json`；或把本機長影片依逐字稿切成每節一支（切點先請使用者確認） | `video/` |
| 7. 檢查與打包 | `validate_pack.py` → `package_pack.py` | `<id>-<version>.zip` |

- **可以中斷、接著做**：進度記錄在 `work/progress.json`，重新執行 skill 時從沒完成的步驟繼續。
- 一整門課的內容很多（例如 6 章 × 4 節 = 24 個完整 lecture 加上一百多題），token 用量大；先確認課程地圖，可以避免整份重做。

### 6.4 腳本

| 腳本 | 功能 |
|---|---|
| `check_env.py` | 檢查 Python 套件、ffmpeg、Node.js、瀏覽器、金鑰環境變數，列出可用的功能 |
| `extract_sources.py` | PDF（pypdfium2）、Word（python-docx）、純文字、Markdown 轉 Markdown，擷取圖片；文字很少的頁面（掃描檔、圖表頁）輸出頁面截圖給 agent 直接看 |
| `fetch_subtitles.py` | 用 yt-dlp 抓線上影片字幕與資訊；`--list` 列出播放清單；`--download-audio` 下載音訊 |
| `transcribe.py` | 本機 Whisper（faster-whisper）、OpenAI 相容 `/audio/transcriptions`、或 OpenRouter 能聽音訊的模型 |
| `split_video.py` | 用 ffmpeg 依切割計畫切割影片，並切出對應的字幕檔 |
| `scaffold_pack.py` | 依 `pack.json` 建立資料夾，列出還要寫的檔案 |
| `pack_status.py` | 每個節點的完成狀況（講義、學習目標、圖片、影片、題數、驗證），供續做判斷 |
| `tts.py` | Edge TTS／OpenRouter（chat completions 串流音訊）／OpenAI 相容 `/audio/speech`（含本機 TTS），輸出音檔與 `timing.json`；旁白沒變的頁面不重做 |
| `render_video.py` | 選配：Marp CLI（固定版本）＋ ffmpeg 合成 mp4 與字幕 |
| `gen_image.py` | 選配：呼叫 OpenRouter 產圖 |
| `validate_pack.py` | §5.7 的檢查（`--json` 輸出機器可讀結果） |
| `package_pack.py` | 檢查沒有錯誤才打包成 zip |

- PDF 解析用 pypdfium2（Apache／BSD 授權），不用 PyMuPDF（AGPL），避免和 skill 的 MIT 授權衝突。
- 金鑰只從環境變數讀取（`OPENROUTER_API_KEY` 等）；`OPENROUTER_BASE_URL` 可改 API 網址（測試、代理伺服器）。
- 腳本的測試在 `tests/skill/`（pytest；以本機假伺服器模擬 API）。

### 6.5 內容與著作權原則

- lecture 用自己的話寫；不大段照抄有著作權的文字，引用要短並標出處。
- 使用者文件裡的圖片可以放進自用的學習包，在 `credits.md` 註明來源；網路上的圖片只用開放授權的，並記錄授權。
- 題目一律標出處與授權；AI 自編題標 `ai-authored`。
- 圖片優先順序：素材原圖 → SVG／Mermaid／matplotlib 畫的精確圖 → 產圖 API 的插圖（插圖裡不放文字，文字用向量標籤疊上去）。

---

## 7. App 介面與導覽

### 7.1 左欄

```
◆ AI-Tutor-Maieutic
🧭 學習總導師
    🧑 學習者畫像
    對話 1　11/17 14:02
    ＋ 新對話
📚 我的專案
 ▾ 國中一年級數學（上）
    ▾ 課程總覽
        ▶ 教學影片
        ✎ 教學筆記
            第 1 刷　已完成(8)
            第 2 刷
            ＋ 新的一刷
    ▾ 第 1 章 整數的運算
        ▸ 第 1 章總論
        ▾ 1-1 正負數的意義
            ▶ 教學影片
            ✎ 教學筆記
            ✍ 經典題目（6）
                1. 溫度變化的正負數表示　已完成(7)
                2. …
        ▸ 1-2 …
 ▸ 高中物理：力學
＋ 匯入學習包
───────────
⬇ 匯出 Markdown（精簡／完整）
🖨 匯出 PDF（精簡／完整）
⚙ 設定
```

- 只展開目前所在的路徑；刷題紀錄只在選到的 session 底下展開。
- 刷題紀錄的操作沿用參考專案：切換、✎ 改名、🗑 刪除（需確認）、＋ 新的一刷（預設名稱「第 N 刷」）。
- **已完成(n)**：這一刷至少評分過一次，n 是最近一次的分數。session 節點與題目旁邊顯示整個 session 最近一次評分的分數。
- 匯出依「目前選取的節點」決定範圍（§14）。
- AI 工作中鎖定切換（沿用參考專案的做法）。

### 7.2 主畫面（依選取的節點）

| 選取 | 主畫面 |
|---|---|
| 專案 | `cover.md` 封面＋學習進度摘要（完成的節點數、各章最近分數）＋「繼續上次的進度」 |
| 章 | 章內各節列表與完成狀態 |
| lecture（課程總覽、章總論、節） | `lecture.md` 講義全文、學習目標、建議學習流程（①看影片 → ②寫教學筆記 → ③經典題目）、「▶ 看影片」「＋ 新的筆記刷」 |
| 教學影片 | 播放器（§5.5）；線上影片直接開啟系統瀏覽器 |
| session 的某一刷 | 上方麵包屑（專案 › 章 › 節 › session › 刷）；中間白板；右側 AI 對話 |
| 學習總導師的對話 | 白板＋AI 對話 |

- 寫教學筆記時可以打開講義。照抄的內容在逐行來源中記為「貼上」，評分時影響「自主性」。

---

## 8. Session 類型與學習流程

### 8.1 教學筆記 session（課程總覽、章總論、各節都有）

一塊空白的白板＋一個針對費曼學習法優化的 agent，可以刷很多次。agent 的上下文包含對應的 `lecture.md`（含學習目標）、專案的 `guidance.md`、講義圖片清單。

| 按鈕 | 模式 | agent 的行為 |
|---|---|---|
| 🎓 教我下一段 | `teach` | AI 帶學：依學習目標的順序，一次只在白板上教**一個**概念（一個小標題段落，可附圖），reply 用一個問題確認學生懂了沒 |
| 🧑‍🏫 我講完一段，請挑毛病 | `feynman` | 費曼法：AI 扮演「聰明但什麼都不懂的學生」，讀學生最新寫的內容，追問 1～2 個「為什麼」「可以舉個例子嗎」「如果……會怎樣」；**不改寫學生的內容**，也不自動批改（批改時機由學生按 🖍 決定，§10） |
| 🙋 考考我 | `quiz` | 交給口試官，進行 3～5 題的多回合問答（§12.4）；學生在對話中說「考考我」時，家教 agent 用 `start_quiz` 開始口試 |
| 💡 提示 | `hint` | 指出下一步可以寫什麼、還沒涵蓋哪個學習目標，不代寫 |
| 🖍 批改 | `review` | 紅筆批改員批改整份白板上學生寫的內容（§10）；不經過家教 agent |
| 📝 評分 | `assess` | 分析這一刷的學習成效並打分數（§13） |
| （自由輸入） | `chat` | 回答問題；學生明確要求時才改白板 |

- AI 帶學把學習目標都教完後，會請學生在白板最後**用自己的話寫一段總結**（「換你講」），評分主要看這一段。
- 費曼法的提問原則寫進 prompt：要求白話、追問因果、要求舉例、指出術語堆疊、檢查比喻是否正確、一次只問一兩個問題。
- 白板上方顯示學習目標清單，以及最近一次涵蓋度檢查的結果（例如「已涵蓋 2.5／5」）。每個目標四種狀態：✓ 你講清楚了、◐ 講了一部分、🤖 AI 教過（或貼上的）但你還沒自己講、○ 還沒有。點一下看缺什麼與證據行號（點行號跳到白板）。白板在檢查之後改過時，標示「結果可能過時」。
- 涵蓋度檢查員（§12.4）只在要存下結果、顯示在清單、拿來算分時使用：學生按「🔍 檢查涵蓋度」、💡 提示之前（結果一併交給家教 agent）、評分前（§13.1）。🎓 教我下一段、🧑‍🏫 挑毛病由家教 agent 自己判斷涵蓋度（它本來就讀整份白板與學習目標），不另外呼叫檢查員。結果存在這一刷的 `coverage.json`。經典題目沒有涵蓋度檢查。
- 涵蓋度的分數只看學生自己寫的行；AI 寫的與貼上的內容只用來標示「🤖 AI 教過」。

### 8.2 經典題目 session（每一題一個 session）

沿用參考專案的互動解題：題目卡＋白板＋AI 家教，可以刷很多次。

- 模式：💡 提示（`hint`）、✍️ 幫我寫一步（`step`）、📖 看完整詳解（`reveal`，需確認）、自由對話（`chat`），加上 🖍 批改（`review`，紅筆，§10）、📝 評分。
- 上下文：題目（含附圖）、參考答案與詳解（學生看不到）、專案的 `guidance.md`、題目的 `guidance`、該節的學習目標。
- 答案保護、一步一步、不改學生寫的行等防呆全部沿用參考專案 SPEC 6.5。
- prompt 依 `subjectProfile` 組合（§12.2），不再寫死國中數理。

### 8.3 理想的學習流程

1. 先看教學影片，看完自己寫一份教學筆記（🧑‍🏫 費曼法）。
2. 或直接開一刷教學筆記，讓 AI 一步一步在白板上教（🎓）。
3. 學完寫經典題目。
4. 每一刷結束按 📝 評分；學習總導師定期彙整分析。

學習總導師的「使用教學」會介紹這套流程。

---

## 9. 白板（沿用與變更）

- 沿用參考專案 SPEC 第 4～5 節：Markdown 是唯一的資料來源、各種輸入視窗、即時預覽、undo／redo、diff 點、逐行來源（blame）、圖檔不可變、繪圖 DSL、圖檔格式（SVG 內嵌可重新編輯的 metadata）。
- **左欄移除**：🕘 版本歷史、🧹 清空白板、「誰寫的？」統計。
- **背景照常記錄**：diff 點與逐行來源仍然存在，用於評分的「自主性」「獨立程度」，也是 agent 的「學生最近的白板修改」上下文。
- 白板左側的來源色條（AI 紫、貼上橘、語音綠）是否保留，在 M2 實作時以實際畫面決定。

### 9.1 化學（高中、大學有機化學）

參考專案的化學功能只有 mhchem 方程式與單一分子的 SMILES 結構式，不足以學習有機化學。通用版分三層補強。所有套件都是寬鬆授權（Apache-2.0、BSD、MIT），與 GPL-3.0 相容，也不影響將來另外授權給 App Store 版本。

| 用途 | 套件 | 授權 |
|---|---|---|
| 學生畫結構 | Ketcher（ketcher-react ＋ ketcher-standalone） | Apache-2.0 |
| 化學引擎：驗證、比對、性質、2D 座標、畫圖 | RDKit.js（MinimalLib） | BSD-3 |
| 3D 構形（離線，任何分子） | OpenChemLib（ConformerGenerator） | BSD-3 |
| 3D 分子模型 | 3Dmol.js | BSD-3 |

這些套件都很大（Ketcher 約使安裝檔增加 15～20 MB），只在使用化學功能時才載入。觸控畫結構不是必要條件（Ketcher 以滑鼠操作為主，平板上可用即可）。RDKit.js 的 MinimalLib 不能產生 3D 構形（2026-11 確認），所以 3D 由 OpenChemLib 產生。

格式（```` ```reaction ```` 語法、化學圖 JSON、`answerSmiles`）的唯一依據是 [`docs/chem.md`](docs/chem.md)（檢查點 4 定案）。

#### 9.1.1 化學方程式（M2 檢查點 3）

- 仍存成 mhchem 文字 `$\ce{...}$`（例如 `$\ce{N2 + 3H2 <=>[Fe][\Delta] 2NH3}$`），可以比較差異，agent 也能直接讀寫。
- 化學方程式視窗升級：
  - **箭頭種類**：→、⇌（`<=>`）、偏向一邊的平衡（`<=>>`、`<<=>`）、共振（`<->`）、←。
  - **箭頭上方／下方**：催化劑、Δ、hν、壓力、溫度、溶劑等條件（mhchem 的 `->[上方][下方]`）。
  - **常用符號**：沉澱 ↓、氣體 ↑、物態 (s)(l)(g)(aq)、電荷、氧化數、e⁻、同位素、熱化學方程式 ΔH、水合物（·）。
  - **多步驟**：A → B → C，各步有自己的條件。
- 即時預覽；點白板上的方程式可以重新編輯（沿用參考專案的公式點擊編輯）。

#### 9.1.2 有機反應式：文字區塊

白板與講義新增 ```` ```reaction ```` 區塊：用 SMILES（或引號括起的文字）寫反應物與產物，箭頭上下寫試劑與條件，自動畫成反應式；多步合成一行一步。文字可以比較差異，agent 可以直接讀寫，也能用 RDKit 檢查。名稱不會在畫圖時自動轉成結構（離線也畫得出來、結果固定），要轉換時用名稱查詢。完整語法見 `docs/chem.md` §1：

````
```reaction
OC1CCCCC1 --[H2SO4][Δ]--> C1=CCCCC1 + O
C1=CCCCC1 --[Br2][CCl4]--> BrC1CCCCC1Br
```
````

#### 9.1.3 機構圖：化學編輯視窗（學生）

- 白板工具列新增「⚗ 化學圖」，開啟化學編輯視窗，分成兩個模式：
  - **結構**：一張圖由多個項目依序排列（分子、加號、反應箭頭與條件、文字、投影式、換列）；分子用 Ketcher 畫（也可以輸入 SMILES 或名稱查詢）。
  - **機構**：用 RDKit 把整張圖畫在我們自己的畫布上，點原子、鍵加上電子箭頭與標記。學生畫的機構圖與 agent 的 `draw_chem` 用同一套畫法，看起來一樣。
  - 不直接疊在 Ketcher 的畫布上（要依賴 Ketcher 的內部程式，改版容易壞）。
- **機構層**元素：
  - **電子箭頭**：成對電子（雙鉤）、單電子（魚鉤）；起點是原子（孤對電子）或鍵；終點是原子、鍵，或兩個原子之間（形成新鍵）。
  - 孤對電子、形式電荷 ⊕⊖、部分電荷 δ＋δ－、自由基、中間體方括號、過渡態 ‡、化合物編號、顏色（電子箭頭預設紅色）。
- **箭頭附著在原子、鍵上**：以原子編號參照（`docs/chem.md` §2.2）；回到 Ketcher 修改結構後，依原子位置與元素重新對應編號，箭頭跟著走；參照的原子被刪除時箭頭標成失效並提示。因為附著，agent 讀得懂每個箭頭的意思（例如「從 O 的孤對電子指向羰基 C」），可以據此批改。
- 多步驟機構可排成多列、轉折（如課本常見的排版）。
- 存成圖檔（`figures/*.svg`，`origin: "chem"`），metadata 內嵌化學圖 JSON（分子存 molfile，保留學生畫的座標），可以重新開啟編輯（沿用圖檔格式）。

#### 9.1.4 機構圖：agent 的描述格式

- 工具 `draw_chem`：agent 用化學圖 JSON（`docs/chem.md` §2）描述步驟、物種（SMILES，以原子對應編號標記要參照的原子）、電子箭頭（起點、終點以原子編號或鍵表示）、試劑與條件、化合物編號、排版（單列、多列轉折）。
- RDKit.js 算出 2D 座標並畫成 SVG，回傳渲染圖給 agent 檢查（與 `draw_figure` 相同的流程）。產生的圖可以在化學編輯視窗裡繼續修改。
- ai-tutor-skill 端用 RDKit（Python）把反應式與機構畫成 SVG，給講義與投影片使用（投影片無法渲染 ```` ```reaction ```` 區塊）。

#### 9.1.5 立體化學與 3D

- 楔形鍵、虛線鍵（Ketcher 內建）；R/S、E/Z 標示由 RDKit 計算。
- Newman 投影式、椅式構形、Fischer 投影式、Haworth 投影式：**參數式範本**，填寫取代基的位置（`docs/chem.md` §2.5）；化學編輯視窗用表單填，agent 用同一個格式。第一版不從 SMILES 自動推導。
- 3D 分子模型：3Dmol.js 檢視器，可旋轉、切換球棍／空間填充；3D 構形由 OpenChemLib 離線產生（任何分子都可以，包括學生畫的與中間體）。

#### 9.1.6 化學引擎與結構答案

- RDKit.js 用途：驗證 SMILES、正規化後比對是否為同一分子（含立體化學）、分子式、分子量、不飽和度、立體中心。
- **名稱查詢**：用化合物名稱查結構（PubChem PUG REST，需要連網，只送出化合物名稱）。PubChem 只接受英文名稱：agent 會先翻成英文；學生查詢時介面提示輸入英文名稱。預設開啟，設定中可以關閉，隱私權政策中註明。
- **結構答案**：`answer.md` 可加 `answerSmiles`（字串或字串陣列；陣列表示每一個都要畫出來），評分時由程式判斷學生最後畫的結構是否為同一分子，不靠 AI 目測：全部相同 →「答案」至少 2 分；有不同 → 最多 1 分。參考答案有標立體化學才比對立體（`docs/chem.md` §3）。
- 光譜（IR、¹H NMR、MS）：只用現有的繪圖 DSL 畫示意圖，不做光譜預測。

---

## 10. 紅筆批改

- **時機由學生決定**（2026-11-18 定案）：教學筆記與經典題目都有「🖍 批改」按鈕；其他模式（包括費曼法）不自動批改，學生在對話中要求時，家教 agent 才呼叫 `red_pen_review`。評分前會自動批改一次（§13.1）。
- **範圍**：每次都批改整份白板，但只批改學生寫的行（自己打、貼上、語音，依逐行來源）；AI 寫的行不批改（AI 寫錯由嚴格模式的內容審查員處理，§12.4）。
- **數量**：每次最多 8 個標記，其中 ✓ 最多 3 個；✗ 與刪除線要標嚴重程度（`major` 重大、`minor` 小錯），評分的「正確性」依此判斷。
- 經典題目的旁註不能洩漏參考答案與詳解（沿用答案保護）：只指出哪裡有問題、給思考方向。

### 10.1 資料

紅筆標記不寫進學生的 Markdown，而是存在這一刷的 `annotations.json`，用「原文片段」定位（參考 TCM-Meridian 低信心標註的方法）：

```json
{
  "id": "rp-01",
  "type": "cross",
  "severity": "major",
  "quote": "負數乘負數等於負數",
  "line": 12,
  "comment": "負 × 負 = 正。可以用「欠債被免除」想想看",
  "suggestion": null,
  "by": "agent",
  "runId": "turn-7",
  "createdAt": "2026-11-17T14:20:00+08:00",
  "status": "active"
}
```

| `type` | 呈現 |
|---|---|
| `check` | 紅色 ✓ |
| `cross` | 紅色 ✗＋波浪底線 |
| `underline` | 紅色底線（需要注意） |
| `strike` | 紅色刪除線（多餘或錯誤） |
| `comment` | 紅色旁註 |
| `suggest` | 紅色插入建議（「這裡補一句……」）；只顯示，不能一鍵採用（學生自己寫，保持自主性） |

- 檔案內容是 `{ "version": 1, "marks": [...], "runs": [...] }`：`marks` 是上面這樣的標記；`runs` 是每一次批改的紀錄（時間、誰要求的：`button` 按鈕／`agent` 對話中要求／`assess` 評分前、模型、白板指紋、新增幾個）。評分前用白板指紋判斷白板在上次批改之後有沒有變過。
- `quote` 必須在同一行之內；比對時先找完全相同的，找不到再忽略空白找一次（模型常多打或少打空格）。存檔時 `quote` 改成白板上的原文。

### 10.2 定位與狀態

- 白板每次變動後重新定位：在全文中找 `quote`，有多處時選最接近 `line` 的那一處。
- 找不到時，狀態改成 `changed`（學生多半已經改過），列在「已修改的批改」清單，不顯示在白板上。
- 學生可以把標記設成 `dismissed`（略過）。
- 重新批改時，新的一次批改取代上一次還有效的標記：舊標記改成 `replaced`，不再顯示，但保留在 `annotations.json`（總導師看得到）。學生略過的標記會一併交給批改員，不再重複標。
- 寫入時的結果分四種，回報給 agent（沿用 TCM-Meridian 的做法）：`added`、`duplicate`（同一處已有相同標記，不重複標）、`not_found`（找不到原文，要求 agent 重新擷取精確片段）、`invalid`（片段跨越 ``` 或 `$$` 區塊等）。

### 10.3 顯示與匯出

- 在即時預覽上用 CodeMirror 裝飾呈現：原文片段畫紅色波浪線、底線或刪除線；旁註用紅色楷體（系統內建的標楷體，不另外內嵌字型）顯示在該行下方。不放頁邊（白板右側有對話欄，寬度不夠），也不只在滑鼠移上去時才顯示（平板不好用）。
- 白板工具列的「🖍 紅筆 (n)」：開關紅筆顯示，並列出所有標記（含「已修改」「已略過」）。
- 點白板上的標記，顯示旁註與「略過」按鈕。
- 按 🖍 後，對話裡出現一則摘要（例如「批改了 6 處：✗ 2（重大 1）、底線 1、✓ 2、旁註 1」），點一下跳到那一行。白板上還沒有學生自己寫的內容時，直接告知，不呼叫 AI。
- 紅筆不算白板內容：不進 diff、不影響逐行來源；每次批改記在 AI 對話的動作紀錄。
- 匯出 md 時用紅色 HTML 標記（`<span style="color:#d22">`）與註腳呈現旁註；PDF 直接顯示紅色。

---

## 11. 圖片功能

| 功能 | 說明 |
|---|---|
| 匯入外部圖片 | 白板工具列「🖼 插入圖片」：選檔或貼上 → 壓縮（長邊 ≤ 1600 px）→ 包成圖檔（`origin: "import"`）插入 |
| 從講義插入 | 「📘 從講義插入」：列出本專案所有 lecture 的圖片（含圖說），選一張插入 |
| 裁切 | 白板上的圖片按「✂ 裁切」，或在圖案視窗用裁切工具；裁切結果是新的圖檔（圖檔不可變） |
| AI 產圖 | 沿用：描述 → LLM 改寫成完整產圖 prompt → 產圖模型 |
| AI 美化 | 沿用 |
| **AI 微調** | 點選 AI 產生的圖 →「🪄 AI 微調」→ 輸入要改的地方 → LLM 把「原始 prompt＋圖說＋微調要求」改寫成完整 prompt → 產圖模型收到**原圖（不含中文標籤的底圖）**當參考圖 → 產生新版本 |

- AI 微調後保留原本的中文標籤，但提示「標籤位置可能要重新調整」，並提供「請 AI 重新標註」按鈕（呼叫 `annotate_image`）。
- 圖檔 metadata 增加 `parent`（從哪一張改來的）與 `promptHistory`（每次改寫的 prompt）。
- agent 擁有和學生相同的圖片能力（§12.3 的工具）。
- 細節（2026-11-18 定案）：
  - 插入圖片可以選檔，也可以直接在白板上 Ctrl+V 貼上。長邊縮到 1600 px 以內；照片存 JPEG，有透明背景的存 PNG。
  - 只有點陣圖（匯入、講義、AI 產圖）可以裁切；向量圖（繪圖 DSL、化學圖、圖案視窗手繪）不能裁切，以免失去可編輯性。AI 產圖裁切後，標籤座標跟著換算，超出範圍的標籤刪除並提示。
  - 從講義插入：先列本節的圖，再依章列出其他節的圖。

---

## 12. Agent 架構

### 12.1 總覽（對照 TCM-Meridian）

| TCM-Meridian | AI-Tutor-Maieutic | 第一版 |
|---|---|---|
| 主 Agent（ReAct、子輪上限、合作式中斷、狀態存取） | **家教 agent**（每個 session）、**學習總導師** | M2（家教）、M3（總導師） |
| Record Subagent（行式更新） | `edit_whiteboard`（參考專案已實作） | M2 |
| 幻覺審查 Subagent（寫入前審查、fail-closed） | **內容審查員**：AI 寫上白板前，對照講義或詳解檢查有沒有教錯 | M3，預設關閉（嚴格模式） |
| 低信心標註 Subagent | **紅筆批改員**（§10） | M3 |
| 病歷檢查 Subagent（對照模板找缺漏） | **涵蓋度檢查員**：對照學習目標找出漏掉的概念 | M3（M2 的評分先由評分員直接判斷涵蓋度） |
| 問診 Subagent（暫停主迴圈、多回合） | **口試官** | M3 |
| （無） | **評分員**（§13） | M2 |
| 教授的塗鴉牆 | 總導師的**學習者畫像** | M3 |
| 教授的 RAG | 不做（講義直接放進上下文） | — |
| `list`／`read_patient_file`（清單用完就丟） | 總導師讀取各專案資料的工具 | M3 |

- 每個 subagent 都可以在設定中指定不同的模型（例如紅筆用便宜的模型、評分用比較強的）；預設全部使用家教 agent 的模型。
- 沿用參考專案：native tool calling 與 JSON 協定自動切換、每輪子步驟上限、停止按鈕、設定變更或撤回同意時立刻停止、工作中鎖定白板。
- **fail-closed**：subagent 失敗（模型錯誤、輸出無法解析）時，不寫入白板、不寫分數，並如實告訴學生。

### 12.2 prompt 組合

家教 agent 的 system prompt 由模組組成：

1. **基本模組**：角色（Maieutic 原則：不直接給答案，用提問引導）、白板格式、行式更新規則、工具使用規則（從參考專案的 prompt 一般化）。
2. **學習者模組**：依 `audience` 調整用語與深度、語言（`language`）。
3. **科目模組**（`subjectProfile`）：

| profile | 重點 | 工具差異 |
|---|---|---|
| `math` | 數字寫出前先驗算；每一步都要有理由 | `calculate`、`draw_figure`（幾何、函數） |
| `science` | 單位、因果、實驗與圖表判讀 | `calculate`、`draw_figure`、結構式 |
| `language` | 引用原文、例句、語法與修辭 | 不提供 `calculate` |
| `humanities` | 時序、因果、觀點比較、史料 | 不提供 `calculate` |
| `programming` | 程式碼區塊、逐步追蹤程式（第一版不執行程式） | — |
| `general` | 一般原則 | — |

4. **session 模組**：教學筆記（`teach`、`feynman`、`quiz`、`hint`）或經典題目（`hint`、`step`、`reveal`）。
5. **教學方針**：`guidance.md`（含使用者修改）＋題目的 `guidance`。
6. **內容**：`lecture.md` 全文與學習目標，或題目＋參考答案與詳解。
7. **每一輪**：模式、學生的訊息、目前白板（附行號）、diff 點時間軸、紅筆標記狀態、最近的涵蓋度檢查結果。

### 12.3 家教 agent 的工具

| 工具 | 說明 | 狀態 |
|---|---|---|
| `edit_whiteboard` | 行式更新 | 沿用 |
| `draw_figure` | 繪圖 DSL → 精確向量圖 | 沿用 |
| `generate_image` | 產圖 | 沿用 |
| `annotate_image` | 在產圖上加中文標籤與指引線 | 沿用 |
| `view_figure` | 查看白板上的圖 | 沿用 |
| `calculate` | 驗算、解方程式（依 `subjectProfile` 提供） | 沿用 |
| `insert_lecture_image` | 從本專案的講義插入圖片 | 新增 |
| `edit_image` | AI 微調圖片（§11） | 新增 |
| `red_pen_review` | 呼叫紅筆批改員（只在學生要求時，§10） | 新增 |
| `start_quiz` | 開始口試（只在教學筆記的自由對話、學生要求時）；這一輪結束後由口試官出第一題 | 新增 |
| `draw_chem` | 用機構描述格式畫反應式、機構圖（§9.1.4） | 新增 |
| `chem_check` | 驗證、正規化比對 SMILES 或白板上的化學圖；回傳分子式、分子量、不飽和度、立體中心、與答案是否相同 | 新增 |
| `lookup_compound` | 化合物名稱 → 結構（PubChem） | 新增 |
| `reply` | 結束這一輪 | 沿用 |

評分不是家教 agent 的工具：由 📝 按鈕或學生要求時直接呼叫評分員，避免 agent 自己決定什麼時候打分數。

### 12.4 subagents

subagent 是一次專用的 AI 呼叫（專用 prompt、輸出 JSON、程式驗證後才套用），不是另一個有自己迴圈的 agent；口試官例外（多回合）。按鈕（🖍、📝）直接呼叫 subagent，不經過家教 agent；學生在對話中要求時，家教 agent 透過工具呼叫同一個 subagent，再依結果回覆。

- **紅筆批改員**：輸入附行號的白板（標出哪些行是學生寫的）、講義或詳解、教學方針、學生略過的標記；家教 agent 呼叫時可附上學生的要求當作重點提醒（仍批改整份白板）；輸出紅筆標記陣列（`type`、`severity`、`quote`、`line`、`comment`）。程式依 §10.2 套用並回報四種結果；`not_found` 的標記讓批改員重新擷取一次。
- **涵蓋度檢查員**：對每個學習目標輸出學生自己講的程度 `full`／`partial`／`none`、AI 或貼上的內容有沒有教過（`aiTaught`）、證據行號與缺漏說明。用在 🔍、💡 提示、評分前（§8.1）。
- **口試官**：暫停家教 agent，在同一個對話視窗進行多回合問答（每答一題呼叫一次，輸出 JSON：這一題的判定與回饋、下一題或結束與摘要）。
  - 只出簡答題（「用自己的話說明」「舉個例子」「如果……會怎樣」），一次一題；優先挑涵蓋度不足的學習目標與學生白板上講得不穩的地方。每一題記下對應哪個學習目標。
  - 題數由口試官依表現調整：至少 3 題，前 3 題都答得好就結束，有不穩的再追問，最多 5 題（程式強制上下限）。
  - 每答一題給簡短回饋：✓ 答對、◐ 部分對、✗ 答錯，加一句提示；不直接公布完整答案。
  - 對話視窗上方顯示「口試中 第 2 題」與「結束口試」按鈕；口試的訊息標示 🙋 口試官。口試中白板唯讀、講義收起不能打開（口試是檢查自己記住多少；自學工具，不做其他防作弊）。
  - 口試官拿到講義、學習目標、白板（附作者）、最近的涵蓋度與紅筆結果、最近幾輪對話，出題時知道前面教過什麼。
  - 提早結束時，已回答的題目照樣算，並請口試官寫摘要；一題都沒答就直接結束。中途離開（切到別的刷、關掉 App），回來時接著考。
  - 結束時的摘要（問了什麼、答得如何、哪些概念不穩）自動放進家教 agent 的上下文。口試紀錄存在這一刷的 `quizzes.json`。
- **評分員**：§13。
- **內容審查員**（嚴格模式）：家教 agent 在 `teach`、`step`、`reveal` 模式寫白板前，先送審查員對照講義或詳解；不通過就依意見重寫，最多 2 次，還是不通過就不寫入，並告訴學生。代價是每次寫白板多 5～15 秒、token 約多一倍。

### 12.5 學習總導師

- 位置在左欄最上方，層級高於所有專案；可以開好幾個對話（類似刷的概念），每個對話有自己的白板。
- **功能**：
  1. 使用教學：說明怎麼用這個 App 學習（上下文含內建的 `docs/user-guide.md`）。
  2. 分析各專案的學習狀況與成效：看得到作答內容、教學筆記內容、評分紀錄，點出優缺點並給補強建議。
  3. 使用白板互動：例如畫分數趨勢圖、寫學習計畫。
  4. 產生專案完整分析報告：開一個新的總導師對話，白板就是報告（自動命名「<專案> 完整分析 11/18」），可以接著追問、修改；匯出沿用總導師對話的匯出（§14.1），不另外存報告檔。
- **快速按鈕**：📖 怎麼使用、📊 分析我的學習狀況、📋 產生專案完整報告（選擇專案）、🗓 擬定學習計畫。
- **工具**（唯讀，清單類結果只暫存在這一輪，避免 token 越積越多）：

| 工具 | 說明 |
|---|---|
| `list_projects` | 專案清單與整體進度 |
| `get_progress` | 某專案各節點的完成狀態與最近分數 |
| `get_scores` | 評分紀錄（可依專案、節點、時間篩選），用來算進步速度 |
| `read_attempt` | 讀某一刷的白板、紅筆、口試紀錄（完整版加 AI 對話） |
| `read_lecture` | 讀某個 lecture 的內容與學習目標 |
| `update_profile` | 學習者畫像：`append` 追加、`summarize` 整理成精簡新版（超過字數門檻時要求整理） |

- 另外擁有白板工具：`edit_whiteboard`、`draw_figure`、`view_figure`、`calculate`。
- **學習者畫像**（`tutor/profile.md`）：跨對話保留，記錄強項、弱項、學習習慣、目前的學習計畫。學生在左欄總導師底下的「🧑 學習者畫像」可以看、也可以修改（更正 AI 的誤判）；只有總導師會寫入，超過 3000 字時要求總導師整理成精簡版；各 session 的家教 agent 不讀畫像（省 token，也避免其他科目的資訊干擾）。

---

## 13. 學習成效分析與評分

### 13.1 原則

- 每個 session 的每一刷都可以按 📝 評分（也可以在對話裡請 agent 分析）；**有評分才算完成**，左欄顯示「已完成(n)」。
- 能用程式算的就不交給 LLM：「獨立程度」「自主性」由程式根據逐行來源與使用過的模式計算；LLM 只判斷品質，而且每一項都要引用白板行號當證據。
- 評分員一律輸出 JSON；失敗就不寫分數。
- **評分流程**（M3 起）：按 📝 評分時，先同時跑紅筆批改與涵蓋度檢查（涵蓋度只有教學筆記；白板在上次檢查之後沒有變動的就沿用上次結果），再把結果交給評分員；涵蓋度分數直接由檢查結果計算（§13.3）。評分多花約 10～20 秒，但分數有紅筆可以對照，學生也知道錯在哪裡。
- 總分 = 各項相加（0～10），最低 1 分。
- 評分結果在對話視窗顯示成一張卡片：總分、各項分數、優點、待加強、建議。

### 13.2 經典題目（滿分 10）

| 項目 | 分數 | 判斷者 | 標準 |
|---|---|---|---|
| 答案 | 0–3 | LLM（對照參考答案） | 3 = 正確，而且有檢查、單位完整；2 = 正確；1 = 方向對但算錯或漏解；0 = 錯或沒寫 |
| 推理過程 | 0–3 | LLM | 3 = 每一步都有理由；2 = 有小跳步；1 = 只有片段；0 = 沒有過程 |
| 表達 | 0–1 | LLM | 符號、單位、條理清楚 |
| 獨立程度 | 0–3 | 程式 | 3 = 沒用任何協助；2 = 只用過 💡提示、在對話中提問或 🖍 批改（評分前自動跑的批改不算）；1 = 用過 ✍️ 讓 AI 寫步驟；0 = 寫出答案前就看了詳解。AI 寫的與貼上的行數超過白板一半時再扣 1（最低 0） |

「寫出答案前就看了詳解」由評分員判斷：看詳解那一刻的白板（diff 點快照）上，有沒有學生自己寫的最終答案。

### 13.3 教學筆記（滿分 10）

| 項目 | 分數 | 判斷者 | 標準 |
|---|---|---|---|
| 正確性 | 0–3 | LLM | 有沒有概念錯誤（紅筆 ✗ 的數量與嚴重程度） |
| 涵蓋度 | 0–3 | LLM（涵蓋度檢查） | 學習目標中 `full` 計 1、`partial` 計 0.5，涵蓋比例 ≥ 90% → 3；≥ 60% → 2；≥ 30% → 1；其餘 0 |
| 費曼清晰度 | 0–2 | LLM | 用自己的話、有例子或比喻、初學者看得懂、沒有堆術語 |
| 自主性 | 0–2 | 程式 | 學生自己寫的有效字數（排除空行與標題）占白板有效字數的比例：≥ 60% → 2；30～60% → 1；< 30% → 0。AI 帶學時白板多半是 AI 寫的，所以只要有學生自己寫的「換你講」總結且達 150 字，至少給 1 |

口試（🙋 考考我）只看這一刷最近一次口試（提早結束的只算已回答的題目）：答對的學習目標，涵蓋度至少算 `partial`；答錯的概念交給評分員，在「正確性」扣分。評分員不再自己判斷涵蓋度，涵蓋度由涵蓋度檢查員的結果（加上口試的提升）計算。

### 13.4 分數的意思

| 分數 | 意思 |
|---|---|
| 9–10 | 精熟，可以教別人 |
| 7–8 | 理解，但有小漏洞 |
| 5–6 | 部分理解 |
| 3–4 | 概念不穩 |
| 1–2 | 幾乎還沒開始 |

### 13.5 評分紀錄

每次評分新增一筆，存在 `projects/<專案>/analytics/<deviceId>.jsonl`（只新增、不修改；每台裝置各寫一個檔案，同步時直接合併，不會衝突）：

```json
{
  "id": "a-uuid",
  "deviceId": "dev-uuid",
  "projectId": "jh1-math-a-7f3c",
  "packVersion": "1.0.0",
  "nodePath": "ch01/s01",
  "sessionKind": "notes",
  "attemptId": "t-uuid",
  "attemptName": "第 2 刷",
  "time": "2026-11-17T14:03:00+08:00",
  "rubric": "notes-v1",
  "score": 7,
  "breakdown": { "correctness": 2, "coverage": 2, "clarity": 2, "autonomy": 1 },
  "evidence": [ { "item": "correctness", "lines": [5, 6], "note": "負負得正的說明有誤" } ],
  "strengths": [], "weaknesses": [], "suggestions": [],
  "stats": { "modes": { "hint": 1, "teach": 3 }, "studentChars": 820, "agentChars": 1300, "pasteChars": 0, "activeMinutes": 18, "quizQuestions": 3 },
  "model": "deepseek/deepseek-v4.1-flash-1017",
  "checkpointSeq": 42
}
```

- 刪除某一刷時，評分紀錄保留（總導師看得到「已刪除」標記），進步分析不會中斷。
- `activeMinutes`：依 diff 點時間戳記估算的實際作答時間（兩個 diff 點相隔超過 5 分鐘不計）。
- 總導師用這些紀錄計算：同一節點各刷的分數變化與時間間隔（進步速度）、各章最近分數、弱點學習目標、提示使用量的趨勢、學習時間分布。

---

## 14. 匯出

### 14.1 範圍

依左欄目前選取的節點，匯出它與底下所有內容：

| 選取 | 匯出內容 |
|---|---|
| 某一刷 | 這一刷 |
| session（教學筆記、某一題） | 這個 session 的每一刷 |
| lecture、章 | 底下所有 session 的每一刷 |
| 專案 | 整個專案 |
| 總導師的對話 | 這個對話的白板（完整版加對話紀錄） |

### 14.2 Markdown

精簡版：

```
<專案名>/
  00 課程總覽/教學筆記/第 1 刷/
    note.md
    images/  fig-xxxx.png …          （PNG，相容性最好）
    images/_source/  fig-xxxx.svg …  （原始 SVG，含可重新編輯的資料）
  01 第 1 章 整數的運算/
    00 總論/教學筆記/第 1 刷/…
    01 1-1 正負數的意義/
      教學筆記/第 1 刷/…
      經典題目/01 溫度變化的正負數表示/第 1 刷/…
```

完整版再加上：每一刷的 `chat.md`（AI 對話紀錄）、`analysis.md`（這一刷的評分紀錄）；專案根目錄的 `analytics.jsonl` 與最新的專案分析報告。

- `note.md` 裡的圖檔路徑改寫成 `images/*.png`（原始 SVG 放 `images/_source/`）；Mermaid、SMILES、```` ```reaction ```` 區塊轉成 PNG 圖片，原始碼存成 `images/_source/block-N.<語言>`，並在圖片後面用 HTML 註解註明檔名（原始碼常含 `-->`，不能直接放進 HTML 註解）。PNG 畫不出來時改用 SVG。數學式與化學方程式保留 `$...$` 原文。已刪除的刷、白板與對話都是空的刷不匯出。
- 紅筆依 §10.3 呈現。
- 桌面版：選擇資料夾後直接寫入；同名資料夾已存在時改用「名稱（2）」，不覆蓋。瀏覽器開發模式與 Android：輸出 `.zip`（Android 透過系統分享面板存檔）。

### 14.3 PDF

- 範圍同上，**一律合成一份 PDF**：封面（專案名、匯出時間）→ 目錄 → 每一刷從新的一頁開始，頁首是麵包屑、刷名、日期、最近分數。
- 數學式、圖片、紅筆（紅色）照實呈現；完整版在每一刷後面附 AI 對話與評分。
- 實作：在主視窗建立列印版面（`#print-root`，列印時只顯示它），A4 直式；頁首的專案名與頁尾的頁碼由 WebView2 印出。Windows 用 WebView2 的 PrintToPdf 直接存檔（Rust：`with_webview` 取得 `ICoreWebView2_7`，2026-11 驗證可行）；失敗時改開系統列印視窗（選「Microsoft Print to PDF」）。Android 用系統列印的「另存為 PDF」。

---

## 15. 儲存與同步

### 15.1 本機資料（Tauri 的 app data 目錄）

```
<資料根目錄>/
  settings.json                    非機密設定（不含金鑰）
  device.json                      deviceId
  projects/<projectId>/
    pack/                          匯入的學習包原檔（唯讀）
    overrides.json                 使用者修改的教學方針等
    sessions/<節點路徑>/<session>/
      index.json                   刷清單（名稱、建立時間、刪除標記）
      <attemptId>/
        note.md
        figures/*.svg
        history.json               diff 點
        chat.json                  AI 對話（含口試的問答）
        quizzes.json               口試紀錄（每一題的學習目標、判定、摘要）
        annotations.json           紅筆
        coverage.json              最近一次涵蓋度檢查（教學筆記）
        meta.json                  rev、更新時間
    analytics/<deviceId>.jsonl     評分紀錄
  tutor/
    profile.md                     學習者畫像
    conversations/<id>/  note.md figures/ history.json chat.json meta.json
```

- 所有 id 用 UUID（學習包內的節點 id 除外）；寫檔一律「寫暫存檔 → 改名」，避免當機時寫壞檔案。
- 刪除留下刪除標記（沿用參考專案），同步時才不會讓刪掉的紀錄復活。
- 瀏覽器開發模式用 OPFS，目錄結構相同。

### 15.2 Google Drive 同步（M4）

- 使用者在設定中「連結 Google 雲端硬碟」（不是 App 帳號；不登入也能使用全部功能）。範圍只要求 Drive 的 App 專用隱藏資料夾（`drive.appdata`）。
- 登入走系統瀏覽器（Google 不允許內嵌網頁登入）：桌面用本機回呼網址（loopback），Android 用 App Link 回到 App。
- **同步內容**：`sessions/`、`analytics/`、`overrides.json`、`tutor/`、學習包的文字與圖片；**影音檔**（音檔、影片）第一次啟用同步時詢問「是否同步影音檔（會占用較多空間）」，之後可以在設定中更改。**金鑰永遠不同步**。
- **衝突**：以刷為單位比對 `rev`；兩台裝置都改過同一刷時兩份都保留（另一份命名「原名稱（裝置名）」）；評分紀錄每台裝置一個檔案，直接合併；刪除標記照常同步。
- Google OAuth 審核需要隱私權政策網址與授權網域（GitHub Pages 的子網域需在 Search Console 驗證，M4 實作時確認）。

---

## 16. AI 服務、金鑰與隱私

### 16.1 單一 AI 模組

- 所有 AI 呼叫都經過 `src/ai/`：chat（native tools／JSON 協定）、產圖、模型能力查詢（沿用參考專案的 `openrouter.ts` 並擴充）。之後要推出官方方案時，只需要在這裡加一個提供者。
- 設定：API 網址、各角色的模型（家教 agent、產圖、紅筆批改員、涵蓋度檢查員、口試官、評分員、內容審查員、總導師）、工具呼叫協定、每輪最多步驟、嚴格模式。各角色的模型隨功能加入設定，空白表示使用家教 agent 的模型。

### 16.2 一鍵連結 OpenRouter（OAuth PKCE）

- 設定頁的「連結 OpenRouter」：開啟系統瀏覽器登入 OpenRouter → 授權 → App 取得**使用者自己帳號**的金鑰。
- 桌面：本機回呼網址（`http://localhost:<隨機埠>/callback`，OpenRouter 文件支援）。Android：先用「不帶回呼網址、使用者複製授權碼貼回 App」的方式；之後評估用 GitHub Pages 頁面轉回 App。
- 授權頁預填：金鑰名稱「AI-Tutor-Maieutic」（不帶裝置名稱）、額度上限 5 美元（使用者可以在授權頁修改；學生使用時避免意外花太多錢）。`state` 參數防 CSRF。
- 也可以手動貼上任何 OpenAI 相容服務的網址與金鑰。
- 金鑰存在作業系統的安全儲存區（Windows 認證管理員、Android Keystore），不寫進 `settings.json`、不同步、不出現在網址與紀錄中。舊版存在設定裡的金鑰，第一次啟動時搬進認證管理員並從設定移除。瀏覽器開發模式照舊存在 localStorage（只限開發）。
- 開發模式沿用參考專案的 `.env.local`（`DEV_OPENROUTER_KEY`，只交給本機頁面）。

### 16.3 免費模式

- M3 檢查點 4 實作（2026-11-18 定案）：設定中「各角色模型」旁邊的「使用免費模型」按鈕，一次套用整組免費模型。
- 內建一組「免費模型」預設：從 OpenRouter `/models` 篩選 `:free` 且支援工具呼叫的模型，選出推薦的組合。
- 清楚標示限制：OpenRouter 免費模型每分鐘 20 次；每天 50 次（帳號累計儲值滿 10 美元後為每天 1000 次）；家教 agent 每一輪約呼叫 3～10 次。
- 產圖、TTS 多半沒有免費模型；免費模式下不能用的功能顯示為停用並說明原因。
- 部分免費模型的供應商會保留輸入內容或拿去訓練，選用免費模式時在同意視窗中特別說明。

### 16.4 同意與隱私

- 沿用參考專案的 AI 使用同意機制：第一次使用 AI 前告知並取得同意；同意綁定 API 網址；可以撤回；撤回或更換設定時立刻停止進行中的工作；每次送出請求前都再確認一次。
- 我們沒有伺服器，不蒐集任何使用者資料；學習資料只存在使用者的裝置，以及（啟用同步時）使用者自己的 Google 雲端硬碟。資料只會送到使用者自己選的 AI 服務。

---

## 17. 上架與授權

| 項目 | 內容 |
|---|---|
| 識別碼 | `io.github.tcmdrhsieh.aitutormaieutic`（Tauri identifier、Android applicationId；Google Play 上架後不能改） |
| 顯示名稱 | AI-Tutor-Maieutic（商店名稱上架前再確認沒有撞名） |
| 隱私權政策 | GitHub Pages：`https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/privacy`（repo 公開後才能用 GitHub Pages 的免費方案；若 repo 維持私人，改放在另一個公開 repo） |
| Windows 安裝檔（M2） | NSIS，安裝在目前使用者（不需要系統管理員權限），安裝畫面繁中／英文；不做程式碼簽章（安裝時 Windows 會警告「未知的發行者」）、不做自動更新（正式版由 Store 更新） |
| Microsoft Store | 以 MSIX 上架，由 Store 簽章（不需自備程式碼簽章憑證）；Tauri 輸出 MSIX 的方式在 M4 驗證 |
| Google Play | 開發者帳號 US$25；AAB＋Play App Signing；新的個人帳號要先找 12 位測試者封閉測試 14 天才能正式上架 |
| 分級 | 13 歲以上、一般用途；資料安全表單：我們不蒐集資料，資料會送到使用者選擇的 AI 服務 |
| App 授權 | GPL-3.0（開發期間 repo 私人，上架前公開）；在接受外部貢獻**之前**準備好 CLA（之後上 iPad 時需要能另外授權給 App Store 版本） |
| skill 與學習包格式 | MIT（`skills/ai-tutor-skill/LICENSE`） |
| 名稱與圖示 | 不在開源授權範圍內，複製版不能使用 |
| 第三方套件 | 目前使用的前端套件皆為 MIT／Apache 等寬鬆授權；ffmpeg、Edge TTS 只在 skill 端使用，不隨 App 散布 |

Apple 的登入規定：Google 只用來連結雲端硬碟同步，不是 App 帳號，所以將來上 iPad 不必另外提供 Sign in with Apple。

---

## 18. 開發環境（2026-11-17 已安裝）

| 工具 | 版本 |
|---|---|
| Node.js | 26.13.1（npm 11.20.0） |
| Rust | 1.100.0（`stable-x86_64-pc-windows-msvc`） |
| C++ 工具 | Visual Studio Community 2026、Build Tools 2022（含 MSVC）；Windows SDK 10.0.22621、10.0.26100 |
| ffmpeg | 9.0.2（gyan.dev full build） |
| Python | 3.12.10 |
| Git | 已安裝 |

M4 前要再裝：Android Studio、Android SDK／NDK、JDK 17 以上。

測試：

- 單元測試（vitest）：沿用參考專案的測試，加上學習包檢查、紅筆定位、評分計算（獨立程度、自主性）、匯出路徑。
- `agent:smoke`：沿用參考專案的做法，在 Node 用真的 API 跑一段對話，涵蓋新的模式（`teach`、`feynman`、`quiz`、`assess`）。
- `quiz:smoke`（M3 檢查點 2）：用真的 API 測涵蓋度檢查員（學生講清楚、講錯、只有 AI 教過三種情況）、口試官（用 AI 扮演答得好與不穩的學生：題數 3～5、追問、摘要）、家教 agent 的 `start_quiz`。
- `redpen:smoke`（M3 檢查點 1）：用真的 API 測紅筆批改員與家教 agent 的 `red_pen_review`：概念錯誤標成重大、AI 寫的行不批改、經典題目不洩漏答案、略過的標記不再出現、學生沒要求時 agent 不批改。
- skill：用一份小型範例素材跑完整流程，產出的學習包要通過 `validate_pack.py`。

---

## 19. 之後的工作

- macOS 與 iPad 版（需要 Mac、Apple 開發者帳號）。
- 英文介面。
- App 內建的學習包產生器（用使用者自己的金鑰），讓沒有 Claude Code／Codex 的人也能做學習包。
- 官方免費學習包（無版權素材）的下載頁。
- 官方 AI 方案（需要伺服器；BYOK 之外的選擇）。
- 對原始素材的檢索（RAG），讓 agent 能回頭查原文。
- 白板直接手寫（需要手寫辨識，會影響 AI 讀白板、紅筆與評分）。
- 網路搜尋工具（預設關閉）。
- 光譜預測（IR、NMR）與光譜判讀題的互動工具。
