# 學習包格式 v1（`ai-tutor-pack`）

> 授權：MIT。這份文件是 AI-Tutor-Maieutic 學習包的正式格式規格；`scripts/validate_pack.py` 依照這份文件檢查。

學習包是一個資料夾（或把這個資料夾的**內容**壓縮成的 `.zip`，檔名使用 UTF-8）。匯入 App 後成為一個「專案」。

## 1. 目錄結構

```
<pack>/
  pack.json                 中繼資料與章節順序（§2）
  cover.md                  專案封面（§3.1）
  guidance.md               專案層級的教學方針（§3.2）
  credits.md                圖片與素材的來源、授權（§3.3）
  images/                   封面等專案層級的圖片（可省略）
  overview/                 總課綱 lecture（§4）
    lecture.md
    images/
    video/                  （§5，可省略）
  <章 id>/                  例如 ch01
    intro/                  章總論 lecture（可省略）
      lecture.md  images/  video/
    <節 id>/                例如 s01
      lecture.md
      images/
      video/
      problems/             （§6，可省略）
        <題目 id>/          例如 p01
          question.md
          answer.md
          images/
```

- 資料夾名稱 = id，一律 ASCII（避免 zip 在不同系統上的檔名編碼問題）。標題放在 `pack.json` 與 front matter，可以是任何語言。
- 不要把工作檔（`work/`）、暫存檔、隱藏檔放進學習包。

## 2. `pack.json`

```json
{
  "format": "ai-tutor-pack",
  "formatVersion": 1,
  "id": "aplastic-anemia-tcm-3f9a1c",
  "version": "1.0.0",
  "title": "再生不良性貧血的中醫證治",
  "language": "zh-TW",
  "subjectProfile": "science",
  "audience": "中醫系高年級學生、住院醫師",
  "createdAt": "2026-11-17T14:00:00+08:00",
  "generator": { "name": "ai-tutor-skill", "version": "0.1.0", "agent": "claude-code" },
  "sources": [
    { "title": "某某期刊文章.pdf", "kind": "pdf", "license": "user-provided", "note": "作者、出處" }
  ],
  "overview": { "title": "課程總覽" },
  "chapters": [
    {
      "id": "ch01",
      "title": "第 1 章 認識再生不良性貧血",
      "intro": { "title": "第 1 章總論" },
      "sections": [
        { "id": "s01", "number": "1-1", "title": "定義與成因", "problems": ["p01", "p02", "p03", "p04"] }
      ]
    }
  ]
}
```

| 欄位 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `format` | 字串 | ✓ | 固定為 `ai-tutor-pack` |
| `formatVersion` | 整數 | ✓ | 目前為 `1` |
| `id` | 字串 | ✓ | `[a-z0-9][a-z0-9-]{0,63}`；整個學習包唯一、**永遠不變**（更新版本時沿用）。建議「主題縮寫 + 6 碼亂數」 |
| `version` | 字串 | ✓ | 語意化版本號，例如 `1.0.0`；內容更新時遞增 |
| `title` | 字串 | ✓ | 專案名稱 |
| `language` | 字串 | ✓ | BCP 47 語言代碼，例如 `zh-TW`、`en`、`ja` |
| `subjectProfile` | 字串 | ✓ | `math`、`science`、`language`、`humanities`、`programming`、`general`（決定 App 裡 AI 家教的教法與工具） |
| `audience` | 字串 | ✓ | 學習者程度，自由文字，例如「國中一年級」「大學電機系大二」「社會人士、零基礎」 |
| `createdAt` | 字串 | ✓ | ISO 8601 時間 |
| `generator` | 物件 | ✓ | `name`、`version`、`agent`（例如 `claude-code`、`codex`） |
| `sources` | 陣列 | ✓ | 每份素材：`title`、`kind`（`pdf`、`docx`、`txt`、`md`、`url`、`video`、`instruction`、`other`）、`license`（§6.3 的授權代碼）、`note`（選填） |
| `overview` | 物件 | ✓ | `title`：總課綱 lecture 的標題；資料夾固定為 `overview/` |
| `chapters` | 陣列 | ✓ | 至少一章 |
| `chapters[].id` | 字串 | ✓ | `[a-z0-9][a-z0-9-]{0,40}`，不重複，不可用 `overview`、`images`、`work`（`work/` 是 skill 放中間產物的地方，打包時略過） |
| `chapters[].title` | 字串 | ✓ | 含編號，例如「第 1 章 整數的運算」 |
| `chapters[].intro` | 物件 |  | 有這個欄位才有章總論；`title` 必填 |
| `chapters[].sections` | 陣列 | ✓ | 至少一節 |
| `sections[].id` | 字串 | ✓ | 同一章內不重複，不可用 `intro`、`images` |
| `sections[].number` | 字串 |  | 顯示用的編號，例如 `1-1` |
| `sections[].title` | 字串 | ✓ | 節名（不含編號） |
| `sections[].problems` | 字串陣列 |  | 題目 id 的順序；沒有題目時省略或給空陣列 |

**id 不可變**：同一個學習包更新時，章、節、題目的 id 不能改（App 靠 id 把使用者的刷題紀錄對回節點）。順序以 `pack.json` 為準，不看 id；中間插入新的一節可以用新的 id（例如 `s01b`）。

**節點路徑**：`overview`、`ch01`、`ch01/intro`、`ch01/s01`、`ch01/s01/p03`。

## 3. 專案層級檔案

### 3.1 `cover.md`

- 點選專案時顯示的封面文案。中文約 500 字（400～700 字）；英文約 350～500 個單字。
- 建議內容：這門課在學什麼、為什麼值得學、適合誰（先備知識）、學完能做什麼、建議怎麼學。
- 可以放一張封面圖（放在根目錄的 `images/`）。

### 3.2 `guidance.md`

App 裡所有 AI agent 都會讀到的教學方針。使用者可以在 App 裡修改。建議段落：

```markdown
## 學習者程度
## 這門科目的教法重點
## 用語
## 可以用與不可以用的方法
## 常見迷思
## 評分時特別注意
```

### 3.3 `credits.md`

列出每張圖片、每份素材的來源與授權，建議用表格：

```markdown
| 檔案 | 來源 | 授權 | 備註 |
|---|---|---|---|
| ch01/s01/images/fig1.png | 某某講義 p.3 | user-provided | 使用者提供，僅限自用 |
| ch01/s02/images/flow.svg | 本學習包繪製 | CC0-1.0 | |
```

## 4. lecture（`lecture.md`）

總課綱（`overview/`）、章總論（`<章>/intro/`）、各節（`<章>/<節>/`）都是 lecture，格式相同：

```markdown
---
title: 1-1 定義與成因
objectives:
  - 能說明再生不良性貧血的定義與三系血球減少的意義
  - 能區分直接損傷、免疫調節、骨髓衰竭三類成因
  - 能舉出遺傳性與非遺傳性骨髓衰竭的代表疾病
keywords: [骨髓衰竭, 全血球減少, 造血幹細胞]
estimatedMinutes: 25
---

（完整課程內容）
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `title` | ✓ | 顯示用的標題 |
| `objectives` | ✓ | 學習目標，3～7 條（少於 1 條是錯誤；不在 3～7 條是警告）。依教學順序排列：App 的「AI 帶學」照這個順序教，評分的「涵蓋度」對照這份清單 |
| `keywords` |  | 關鍵字陣列 |
| `estimatedMinutes` |  | 預估學習時間（分鐘） |

本文是這個 lecture 的**完整課程內容**（不是大綱），規則見 §7。

## 5. 影片（`video/`）

`video/video.json` 列出可用的影片，**第一個是預設**：

```json
{
  "items": [
    { "kind": "online", "url": "https://www.youtube.com/watch?v=xxxx", "title": "1-1 定義與成因", "start": 0 },
    { "kind": "file", "path": "lecture.mp4", "subtitles": "lecture.vtt" },
    { "kind": "slides", "slides": "slides.md", "timing": "timing.json" }
  ]
}
```

| kind | 欄位 | 說明 |
|---|---|---|
| `online` | `url`（必填，http/https）、`title`、`start`（秒）、`end`（秒） | 線上影片，App 用系統瀏覽器開啟。`start` 只對 YouTube 單支影片（`watch?v=`、`youtu.be/`、直播回放 `live/`、短片 `shorts/` 加上 11 碼影片 ID）、Vimeo、Bilibili 與直接的影音檔網址（`.mp4`、`.webm`、`.mp3` 等，網址不能已經有 `#`）有效，YouTube 的頻道、入口頁（`/live`、`/shorts`）、播放清單頁都帶不進去；`end` 只對 Vimeo 與直接的影音檔網址（網址原本沒有 `#`）有效。YouTube 內嵌網址（`/embed/…`、`/embed?listType=…`）App 會改用一般網址打開（直接打開會出現播放錯誤 153）：影片改開觀看網址，規則和觀看網址相同（內嵌網址自己帶的 `end` 帶不進去）；播放清單改開播放清單頁（不能帶起點）。帶不進去的部分，使用者要自己拖到起點、自己停下。有 `end` 時，`start`～`end` 整段取代網址自己的片段（沒填 `start` 就從頭開始）；只有 `start` 時只換起點 |
| `file` | `path`（必填，`.mp4`／`.webm`／`.m4v`）、`subtitles`（`.vtt`） | 本機影片檔（切割後的影片、或由投影片合成的 mp4） |
| `slides` | `slides`（預設 `slides.md`）、`timing`（預設 `timing.json`，可省略） | 旁白投影片，App 內播放 |

路徑都相對於 `video/` 資料夾，而且不能跑出學習包。

### 5.1 旁白投影片 `slides.md`

Marp 相容的 Markdown：

```markdown
---
marp: true
math: katex
paginate: true
---

# 1-1 定義與成因

- 三系血球減少
- 骨髓造血功能低下

<!-- 這一節我們先認識再生不良性貧血。它的核心問題是骨髓裡的造血幹細胞受損…… -->

---

## 診斷標準

![骨髓與周邊血](../images/criteria.svg)

<!-- 診斷要同時符合兩個條件…… -->
```

- 單獨一行的 `---` 分頁（程式碼區塊內的不算）。
- 每一頁的旁白寫在該頁的 HTML 註解 `<!-- ... -->`（Marp 的講者備註）。Marp 的 directive 註解（例如 `<!-- _class: lead -->`）不算旁白。
- 旁白是要**唸出來**的口語文字：不要放 LaTeX、Markdown 或網址；公式用讀的（「x 的平方加三」）。
- 投影片內容保持簡單：標題、最多五點條列、一張圖或一個公式。不要用 HTML、Mermaid（需要流程圖時先畫成 SVG 圖片）。
- 圖片用相對路徑引用 lecture 的 `images/`，例如 `../images/fig1.svg`。

### 5.2 `timing.json`

```json
{
  "tts": { "engine": "edge", "voice": "zh-TW-HsiaoChenNeural" },
  "slides": [
    { "audio": "audio/001.mp3", "duration": 12.4, "hash": "3f2a9c0d1e2b4a5c" }
  ]
}
```

- `slides` 的數量必須等於投影片頁數；`audio` 相對於 `video/`；`duration` 是秒數；`hash` 是旁白內容的指紋（`tts.py` 用來判斷哪幾頁需要重新產生語音）。
- 沒有 `timing.json` 時，App 改用系統語音朗讀旁白。

## 6. 經典題目（`problems/<題目 id>/`）

### 6.1 `question.md`（學生看得到）

```markdown
---
title: 嚴重型的診斷門檻
type: single-choice
difficulty: 2
origin: ai-authored
source: AI 自編（依 1-2 學習目標 1）
license: ai-authored
tags: [診斷標準]
---

下列哪一項**不是**嚴重再生不良性貧血的周邊血液診斷條件？

(A) 嗜中性球 < 500/μL
(B) 血小板 < 20,000/μL
(C) 網狀紅血球 < 60,000/μL
(D) 血紅素 < 7 g/dL
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `title` | ✓ | 題目名稱（顯示在左欄） |
| `type` | ✓ | `single-choice`、`multiple-choice`、`fill-in`、`short-answer`、`open-ended`、`proof`、`essay`、`code` |
| `difficulty` | ✓ | 整數 1～5 |
| `origin` | ✓ | `document`（使用者文件內的例題、習題）、`exam`（公開考試試題）、`open-license`（開放授權教材）、`ai-authored`（AI 自編） |
| `source` | ✓ | 出處文字，例如「115 年國中教育會考數學科第 4 題」「某某講義 p.23 習題 3」「AI 自編（依 1-1 學習目標 2）」 |
| `license` | ✓ | §6.3 的授權代碼 |
| `tags` |  | 標籤陣列 |

### 6.2 `answer.md`（只有 AI 看得到）

```markdown
---
answer: "(D)"
verified: true
verifyNote: 另一個 subagent 只看題目獨立作答，答案一致
guidance: |
  學生常把「血紅素」誤認為診斷條件；引導他回想三個周邊血指標分別代表哪一系。
---

## 正確答案
## 解題步驟
## 詳解
## 常見錯誤
## 評分要點
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `answer` | ✓ | 最終答案（字串；多個答案可用字串陣列）。開放題寫答案重點 |
| `verified` | ✓ | 布林值。`true` = 獨立驗證過答案一致；`false` = 不一致或無法確認（App 會提醒） |
| `verifyNote` |  | 驗證方式或不一致的原因（`verified: false` 時建議填寫） |
| `guidance` |  | 這一題給 AI 家教的教學方針 |
| `answerSmiles` |  | 答案是化學結構時的 SMILES（字串或字串陣列；陣列表示每一個都要畫出來）。App 評分時用 RDKit 比對學生畫的結構，不靠 AI 目測（見 `chem-format.md` §3） |

「解題步驟」每一步一個條列：App 的「幫我寫一步」模式依這個順序引導。開放題、申論題要有「評分要點」。

### 6.3 授權代碼

| 代碼 | 意思 |
|---|---|
| `user-provided` | 使用者自己提供的素材，只限使用者自用 |
| `public-domain-exam` | 依法不受著作權保護的考試試題（例如台灣著作權法第 9 條：依法令舉行之各類考試試題） |
| `public-domain` | 公共領域 |
| `ai-authored` | AI 自編 |
| `unknown` | 來源不明（避免使用） |
| SPDX 代碼 | 例如 `CC0-1.0`、`CC-BY-4.0`、`CC-BY-SA-4.0`、`MIT`；需要署名的授權要在 `source` 或 `credits.md` 寫清楚作者 |

## 7. Markdown 規則

適用於 `cover.md`、`guidance.md`、`lecture.md`、`question.md`、`answer.md`：

- GitHub 風格 Markdown（標題、條列、表格、粗體）。lecture 本文從 `##` 開始（標題由 App 顯示）。
- 數學：行內 `$...$`；獨立公式 `$$ ... $$`（`$$` 必須成對）。化學方程式 `$\ce{2H2 + O2 -> 2H2O}$`。
- 流程圖、心智圖：```` ```mermaid ```` 區塊。有機結構式：```` ```smiles ```` 區塊。有機反應式：```` ```reaction ```` 區塊（語法見 `chem-format.md` §1）。
- 程式碼區塊的 ```` ``` ```` 必須成對。
- 圖片：`![圖說](images/xxx.png)`，相對於這個 `.md` 檔；格式 `png`、`jpg`、`jpeg`、`gif`、`webp`、`svg`；不能引用學習包外面的檔案或網路圖片（App 要能離線使用）。建議長邊不超過 1600 px、單檔不超過 2 MB。
- 不要用 HTML 標籤（HTML 註解可以）。

## 8. 匯入與更新（App 的行為）

- App 匯入前會先做同樣的檢查；有錯誤就不匯入。
- `id` 已存在時進入「更新」：節點 id 還在的，使用者的刷題紀錄照舊；被移除的節點，紀錄移到「已移除的節點」，不會刪除。

## 9. 檢查規則（`validate_pack.py`）

**錯誤**（不能匯入）：

- `pack.json` 不存在、不是合法 JSON、必填欄位缺漏或型別錯誤；`format`／`formatVersion` 不符；id 不合規則或重複；某一章沒有任何一節。
- `cover.md`、`guidance.md`、`overview/lecture.md`、`pack.json` 列出的 lecture 缺少 `lecture.md`；front matter 不是合法的 YAML；缺少 `title` 或 `objectives`（`objectives` 必須是非空的字串陣列）。
- 題目缺少 `question.md` 或 `answer.md`；缺少必填欄位或值不合法（`type`、`difficulty`、`origin`、`license`、`verified`）。
- 圖片引用找不到檔案、跑出學習包、或是網路圖片；`$$` 或 ```` ``` ```` 不成對。
- `video.json` 格式錯誤、引用的檔案不存在；`timing.json` 的頁數和投影片頁數不同、音檔不存在。

**警告**（可以匯入）：

- 沒有 `credits.md`；封面字數不在建議範圍；學習目標不在 3～7 條；lecture 內容太短。
- 有題目的節，題數少於 4 題或多於 10 題；`verified: false` 的題目；`origin: ai-authored` 但 `license` 不是 `ai-authored`。
- 投影片沒有旁白、旁白裡有 LaTeX 或 Markdown 符號；沒有 `timing.json`。
- 線上影片設了 `start`，但網址沒辦法在打開時自動跳到起點：不是 YouTube 單支影片（`watch?v=`、`youtu.be/`、直播回放 `live/`、短片 `shorts/` 加上 11 碼影片 ID）、Vimeo、Bilibili 或直接的影音檔網址（網址原本沒有 `#`）。YouTube 的頻道、入口頁（`/live`、`/shorts`）、播放清單頁都算帶不進去；`lecture.mp4#t=15` 這類已經有 `#` 的影音檔網址會保留原本的 `#`，帶不進新的起點，使用者要自己拖到起點。
- 線上影片設了 `end`，但網址沒辦法在打開時自動停在那裡：不是 Vimeo 或直接的影音檔網址（網址原本沒有 `#`）。YouTube 觀看網址、內嵌網址都不行；`lecture.mp4#t=15` 這類已經有 `#` 的影音檔網址會保留原本的 `#`，帶不進新的結束，使用者要自己停下。
- YouTube 內嵌網址自己帶了 `end`（學習包沒填 `end`）：轉成觀看網址時帶不進去。
- YouTube 內嵌網址轉不成一般網址（例如 `listType=user_uploads`），直接打開會出現播放錯誤 153。
- YouTube 內嵌播放清單網址自己帶了 `start`（學習包沒填 `start`）：App 開的是播放清單頁，帶不進去。
- YouTube 內嵌網址的 `playlist` 參數列了接著播放的其他影片：App 只打開第一支，其他的另列連結。
- YouTube 網址裡的影片 ID 不是 11 碼或是空白（網址可能被截短）：內嵌網址裡的會被略過，一般網址打不開。`/live`、`/shorts` 後面沒有 ID 是 YouTube 的入口頁，不算空白。
- 學習包裡有 `pack.json` 沒列出的資料夾；圖片超過 2 MB；整個學習包超過 500 MB。
