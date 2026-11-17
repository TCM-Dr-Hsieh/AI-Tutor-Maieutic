---
name: ai-tutor-skill
description: 把使用者的學習素材（PDF、Word、純文字、Markdown、線上影片、本機影片，或一句「整理國中一年級數學課綱」這類指令）做成 AI-Tutor-Maieutic 的學習包：封面、總課綱、各章各節的完整講義、旁白投影片教學影片、附出處與驗證過詳解的經典題目，最後打包成可匯入 App 的 zip。Use when the user wants to create, extend, or update an AI-Tutor-Maieutic learning pack (學習包 / 課程包) from documents, videos, or a topic.
license: MIT
---

# ai-tutor-skill：製作 AI-Tutor-Maieutic 學習包

學習包匯入 AI-Tutor-Maieutic 後成為一個「專案」：使用者看教學影片、在白板上寫費曼筆記或讓 AI 帶學、做經典題目，AI 家教依學習包的內容教學與評分。學習包的品質直接決定 App 的教學品質。

本檔所在的資料夾稱為 `SKILL_DIR`。腳本一律這樣執行：`python <SKILL_DIR>/scripts/<腳本>.py`。

開始前先讀：

- `references/pack-format.md`：學習包格式（必讀）
- `references/authoring-guide.md`：封面、教學方針、講義、圖片的寫法（必讀）
- `references/problems-guide.md`：經典題目與驗證（要做題目時讀）
- `references/video-guide.md`：教學影片（要做影片時讀）
- `references/chem-format.md`：化學反應式、機構圖、投影式、結構答案的格式（素材有化學內容時讀）

## 工作資料夾

在使用者指定的位置（沒指定時，在目前目錄下用學習包名稱建一個資料夾）建立：

```
<工作資料夾>/
  work/       中間產物：素材解析結果、訪談答案、課程地圖、進度（不打包）
  pack/       學習包本體
  dist/       打包好的 zip
```

用同一個工作資料夾再次執行本 skill 時，從上次沒完成的步驟接著做（見「續做」）。

## 步驟 0：環境檢查

```bash
python <SKILL_DIR>/scripts/check_env.py
```

缺少 Python 套件時，請使用者同意後執行 `pip install -r <SKILL_DIR>/requirements.txt`。腳本會列出哪些功能可用（例如沒有 ffmpeg 就不能切割影片、合成 mp4）。

## 步驟 1：訪談

先請使用者提供素材（還沒給的話），然後**先執行步驟 2 的解析、快速瀏覽一遍素材**再問其餘問題：素材的主題、篇數（一份 PDF 可能收了好幾篇獨立文章）、程度、有沒有習題，都會影響你的建議。

用使用者的語言，**一次**問完以下問題（每題附上你的建議，讓使用者可以直接回答「照建議」）。

1. **素材**：檔案、線上影片連結、本機影片，或一句指令。
2. **學習者**：程度（`audience`）、學習包的語言。依素材推測科目類型（`subjectProfile`：math／science／language／humanities／programming／general），請使用者確認。
3. **要產生哪些內容**：
   - 教學影片：要不要做？有線上影片的節點直接沿用，不另做。
   - 經典題目：要不要做？每節題數自動決定（4～10 題），還是指定題數？
4. **影片**（要做影片時）：TTS 用哪一種——Edge TTS（預設，免費）、OpenRouter 的語音模型（需要金鑰、付費）、本機 TTS（OpenAI 相容的 `/audio/speech` 服務）；用哪個聲音；要不要另外輸出 mp4（需要 Node.js 與 ffmpeg，檔案較大）。
5. **沒有逐字稿的影片**（有影片素材時）：用本機 Whisper 轉錄（免費、較慢）、用 API 轉錄（付費），或不轉錄。線上影片沒有字幕時，先告知下載音訊在部分網站的使用條款上屬於灰色地帶。
6. **題目來源**（要做題目時）：允許哪些——素材內的例題與習題、公開考試試題、開放授權教材、AI 自編。
7. **圖片**：能不能呼叫 OpenRouter 產圖（需要金鑰、付費）。不能的話只用素材原圖、SVG、Mermaid、matplotlib。

把答案存成 `work/options.json`：

```json
{
  "sources": ["D:/docs/講義.pdf"],
  "audience": "…", "language": "zh-TW", "subjectProfile": "science",
  "video": { "make": true, "tts": "edge", "voice": "zh-TW-HsiaoChenNeural", "mp4": false },
  "transcription": "none",
  "problems": { "make": true, "perSection": "auto", "allowedOrigins": ["document", "exam", "open-license", "ai-authored"] },
  "imageApi": false,
  "agent": "claude-code"
}
```

會用到付費 API（OpenRouter 產圖、語音、轉錄）時，先估算次數並取得使用者同意。金鑰只從環境變數讀取（`OPENROUTER_API_KEY` 等），**不要**寫進任何檔案或對話紀錄。

## 步驟 2：解析素材

```bash
python <SKILL_DIR>/scripts/extract_sources.py <檔案…> --out work/sources
```

- PDF、Word 轉成 `work/sources/<檔名>.md`，圖片在 `work/sources/images/`。**文字很少的頁面**（掃描檔、圖表頁）會輸出頁面截圖到 `work/sources/pages/`：直接看截圖讀內容。
- 線上影片：`fetch_subtitles.py <url> --out work/sources/videos`（播放清單先用 `--list` 列出每支影片）。
- 本機影片：使用者提供的字幕檔，或依訪談結果用 `transcribe.py` 轉錄。

讀完所有素材後，寫 `work/source-notes.md`：依主題整理素材的**全部**重點（定義、分類、數據、例子、圖表說明、例題與習題），每一點標出處（檔名與頁碼或時間）。之後寫講義與題目都以這份筆記為準，必要時再回頭查原文；掃描檔的頁面截圖只需要讀一次。

## 步驟 3：課程地圖（使用者確認）

寫 `work/course-map.md`，**給使用者確認後才繼續**：

- 學習包標題、`audience`、`subjectProfile`、語言。
- 章、節的架構（**一定要有章有節**：素材再少也至少一章一節），每節一句話摘要與 3～7 條學習目標。
- 哪些章有章總論（理由）。
- 每節預計題數與題目來源；每個 lecture 的影片做法。
- 預估規模（lecture 數、題數、影片頁數）。

使用者確認後：

1. 寫 `pack/pack.json`（格式見 `pack-format.md` §2；`id` 用「主題英文縮寫 + 6 碼亂數」，一經決定就不再改）。
2. 建立資料夾：`python <SKILL_DIR>/scripts/scaffold_pack.py pack`

## 步驟 4：專案層級內容

依 `authoring-guide.md` 寫 `pack/cover.md`、`pack/guidance.md`、`pack/overview/lecture.md`，並開始記錄 `pack/credits.md`。

## 步驟 5：各章講義

依 `authoring-guide.md` 寫章總論（有規劃的話）與每一節的 `lecture.md`、圖片。

- 能開 subagent 的話（例如 Claude Code 的 Agent 工具），每章交給一個 subagent 平行處理。給每個 subagent：`SKILL_DIR` 的位置與要讀的 references、`work/options.json`、`work/course-map.md`、`work/source-notes.md`、`pack/guidance.md`、負責的章，以及「只寫自己那一章的資料夾、圖片來源記在 `work/credits-<章>.md`」的要求。全部完成後把各章的 credits 合併進 `pack/credits.md`。
- 每完成一章就檢查一次：`python <SKILL_DIR>/scripts/validate_pack.py pack`，有錯誤先修正。
- **化學內容**（有機反應、機構、立體化學）依 `references/chem-format.md`：講義裡的反應式直接寫 ```` ```reaction ```` 區塊（App 會畫出來）；機構圖（電子箭頭）與投影式寫成化學圖 JSON，用 `render_chem.py` 畫成 `images/*.svg` 再插入。寫完跑 `check_chem.py pack` 確認 SMILES 都畫得出來。

## 步驟 6：經典題目（有要做時）

依 `problems-guide.md`：每節 4～10 題，寫 `question.md`、`answer.md`，更新 `pack.json` 的 `problems` 順序，然後**逐題驗證**（另一個 subagent 只看題目與講義獨立作答，再比對）。驗證結果寫進 `answer.md` 與 `work/verification.json`。

- 題目很多時，可以把題目寫成一份資料，用 `work/` 裡的小腳本產生 `question.md`、`answer.md`（重新產生時讀 `work/verification.json` 填入 `verified`）。
- 驗證的 subagent 也會指出題目品質問題（歧義、可以靠選項長度猜答案、講義前後用詞不一致）。修改題目或選項後，**改過的題目要再驗證一次**。

## 步驟 7：教學影片（有要做時）

依 `video-guide.md`：

- 沒有影片的 lecture：寫 `video/slides.md` → `tts.py` 產生語音 →（選配）`render_video.py` 合成 mp4。
- 線上影片：寫 `video/video.json` 的 `online` 項目。
- 本機長影片：寫 `work/split-plan.json`，**給使用者確認**後執行 `split_video.py`。

## 步驟 8：檢查、打包、報告

```bash
python <SKILL_DIR>/scripts/validate_pack.py pack
python <SKILL_DIR>/scripts/check_chem.py pack      # 有化學內容時
python <SKILL_DIR>/scripts/pack_status.py pack
python <SKILL_DIR>/scripts/package_pack.py pack --out dist
```

修正所有錯誤；警告逐一判斷是否需要處理。最後用使用者的語言回報：

- zip 的位置與大小、匯入 App 的方式（App 左欄「＋ 匯入學習包」）。
- 規模：章、節、lecture、題目、影片的數量。
- 需要使用者注意的地方：`verified: false` 的題目、素材之間的矛盾、素材不足而補充的內容、保留的警告。

## 續做

每完成一個步驟（或一章），更新 `work/progress.json`：

```json
{ "done": ["env", "interview", "sources", "course-map", "project", "ch01", "problems:ch01"], "updatedAt": "…" }
```

再次執行時：讀 `work/options.json` 與 `work/progress.json`，執行 `pack_status.py pack` 看實際完成的狀況，從沒完成的地方接著做。不要重做已完成的部分，除非使用者要求。

**更新既有的學習包**（例如補題、修改講義）：沿用 `pack.json` 的 `id` 與所有既有的章、節、題目 id，`version` 遞增（修正用 patch、增加內容用 minor）。

## 原則

- **內容正確優先**：以素材為準，不確定的不寫；專業領域（醫療、法律、財務）註明僅供學習。
- **著作權**：講義用自己的話寫；題目與圖片一律記錄出處與授權（見 references）。
- **確認點**：訪談、課程地圖、影片切割計畫、使用付費 API 前，都要等使用者確認。
- **常常檢查**：每完成一個階段就跑 `validate_pack.py`。
- **Windows**：自己寫的臨時 Python 腳本要印中文時，先設 `PYTHONIOENCODING=utf-8`（本 skill 的腳本已自行處理）。

## 腳本

| 腳本 | 用途 |
|---|---|
| `check_env.py` | 檢查 Python 套件、ffmpeg、Node.js、瀏覽器、金鑰環境變數 |
| `extract_sources.py` | PDF、Word、純文字、Markdown 轉 Markdown，擷取圖片與頁面截圖 |
| `fetch_subtitles.py` | 線上影片的字幕與資訊；`--list` 列出播放清單；`--download-audio` 下載音訊 |
| `transcribe.py` | 影片或音訊轉逐字稿（本機 Whisper／OpenAI 相容 API／OpenRouter） |
| `scaffold_pack.py` | 依 `pack.json` 建立資料夾 |
| `validate_pack.py` | 依格式規格檢查學習包（`--json` 輸出機器可讀結果） |
| `pack_status.py` | 每個節點的完成狀況（講義、學習目標、圖片、影片、題數、驗證） |
| `render_chem.py` | 化學圖 JSON 或 ```` ```reaction ```` 文字畫成 SVG（機構圖、投影式、投影片用的反應式） |
| `check_chem.py` | 用 RDKit 檢查學習包裡所有 SMILES（```` ```reaction ````、```` ```smiles ````、`answerSmiles`） |
| `tts.py` | 投影片旁白轉語音，輸出 `audio/` 與 `timing.json` |
| `render_video.py` | 選配：投影片＋語音合成 mp4 與字幕 |
| `split_video.py` | 依切割計畫把長影片切成每節一支 |
| `gen_image.py` | 選配：OpenRouter 產圖 |
| `package_pack.py` | 檢查後打包成 `<id>-<version>.zip` |
