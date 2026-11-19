# 教學影片指引

> 授權：MIT。製作 `video/` 時遵守這份指引；格式見 `pack-format.md` §5。

每一個 lecture（總課綱、章總論、各節）可以有一支教學影片。依素材的情況分三種做法：

| 情況 | 做法 | `video.json` |
|---|---|---|
| 使用者有這一節的線上影片 | 直接沿用，不另做影片 | `online` |
| 使用者有一支涵蓋整門課的本機長影片 | 依逐字稿切成每節一支（§3） | `file` |
| 沒有影片 | 做旁白投影片（§1），選配輸出 mp4（§2） | `slides`（＋`file`） |

## 1. 旁白投影片

### 1.1 寫 `slides.md`

依 lecture 的內容寫，**不是把 lecture 貼上去**：

- 頁數：依 lecture 長短，大約 6～15 頁；每頁旁白約 20～40 秒。
- 第 1 頁：標題＋這支影片的學習目標。
- 中間：一頁一個重點。投影片上只放關鍵字、短條列（最多 5 點）、一張圖或一個公式。
- 最後一頁：重點整理，並提示「看完影片後，試著在教學筆記用自己的話講一次」。
- 圖片引用 lecture 的 `images/`：`![](../images/fig1.svg)`。不要用 Mermaid（Marp 不支援），需要流程圖就畫成 SVG。投影片也不能顯示 ```` ```reaction ```` 區塊：反應式與機構圖用 `render_chem.py` 畫成 SVG 再放上去。
- 數學式可以用 `$...$`（front matter 設 `math: katex`）。

### 1.2 旁白

每一頁的旁白寫在該頁的 `<!-- ... -->`：

- **口語**，像老師在講課；解釋投影片上的重點，而不是照唸投影片。
- 每頁中文約 60～150 字（英文約 50～100 個單字）。
- 不要放 LaTeX、Markdown 符號、網址、表情符號；公式、符號、縮寫都用讀的（「x 的平方加三」「每微升五百個」）。
- 數字、單位要讀得自然；外文術語第一次出現時先講中文再講原文。
- 第一頁先打招呼並說明這一節要學什麼；最後一頁收尾。

### 1.3 產生語音（`scripts/tts.py`）

```bash
python scripts/tts.py <pack>/ch01/s01/video --engine edge --voice zh-TW-HsiaoChenNeural
```

| engine | 說明 | 需要 |
|---|---|---|
| `edge`（預設） | 微軟 Edge 的線上語音，免費 | 網路 |
| `openrouter` | OpenRouter 上能輸出語音的模型（chat completions 串流音訊） | `OPENROUTER_API_KEY`、`--model` |
| `openai-compatible` | 任何提供 `/audio/speech` 的服務，包含本機 TTS 伺服器 | `--base-url`、`--model`；需要金鑰時設 `--api-key-env` |

- 會輸出 `audio/001.mp3`…與 `timing.json`。旁白沒變的頁面不會重新產生（依 `hash` 判斷），修改旁白後重跑即可。
- 同一個 `video/` 裡的第二份投影片（例如 `part2.md`）的音檔叫 `audio/part2-001.mp3`…，不會蓋掉第一份的音檔。
- 重做某一頁時，新音檔一律寫成還沒有人用的檔名（`001.mp3` 被占用就用 `001-2.mp3`），不會覆寫任何現有的檔案（包括自己錄的旁白）；`timing.json` 改指新檔之後才刪這份投影片的舊檔，而且只刪 `audio/` 底下的（放在 `recordings/` 等其他資料夾的錄音一律不動）。沿用舊音檔前會重新量長度，檔案壞了就重做，量得到就把時間表上的長度更新成量到的值。
- 時間表裡的音檔路徑相對於時間表所在的資料夾（和 App 一樣）；時間表放在子資料夾時，新音檔寫在它旁邊的 `audio/`。
- 服務回傳的音檔讀不出長度（0 秒、無法解碼）時腳本會停下來並說明是哪一頁，已完成的頁面都已存好；換一個引擎或聲音再跑一次即可。
- `--list-voices` 列出 Edge 的聲音（可加 `--lang zh-TW` 篩選）。常用：`zh-TW-HsiaoChenNeural`（女）、`zh-TW-YunJheNeural`（男）、`zh-TW-HsiaoYuNeural`（女）、`en-US-AriaNeural`、`ja-JP-NanamiNeural`。
- `--rate +10%` 調整語速。

## 2. 選配：合成 mp4（`scripts/render_video.py`）

```bash
python scripts/render_video.py <pack>/ch01/s01/video
```

- 需要：Node.js（用 `npx` 執行 Marp CLI）、Chrome 或 Edge（Marp 用它把投影片轉成圖片）、ffmpeg。
- 輸出 `lecture.mp4` 與字幕 `lecture.vtt`（由旁白和時間產生），並在 `video.json` 加入一個 `file` 項目（放在 `slides` 後面；App 預設播放旁白投影片）。
- mp4 會讓學習包變大很多（每分鐘約 2～5 MB）。

## 3. 本機長影片切成每節一支

1. **逐字稿**：使用者要提供字幕檔（`.srt` 或 `.vtt`）。沒有的話，依使用者的選擇用 `scripts/transcribe.py` 轉錄（本機 Whisper 或 API），或請使用者提供每節的起訖時間。
2. **閱讀逐字稿**：`transcribe.py` 與 `fetch_subtitles.py` 都會輸出帶時間戳記的 `.txt`，用它來決定章節架構與每節的範圍。
3. **切割計畫**：寫 `work/split-plan.json`，**先給使用者確認**：

   ```json
   {
     "source": "D:/videos/course.mp4",
     "transcript": "D:/videos/course.srt",
     "segments": [
       { "node": "ch01/s01", "start": "00:00:00", "end": "00:12:30", "title": "1-1 ..." }
     ]
   }
   ```

4. **切割**：

   ```bash
   python scripts/split_video.py work/split-plan.json --pack <pack>
   ```

   輸出到各節的 `video/lecture.mp4` 與 `lecture.vtt`，並更新 `video.json`。預設用 `-c copy`（快，但起點會對齊到最近的關鍵影格，可能差一兩秒）；要精準切割加 `--accurate`（重新編碼，比較慢）。
5. 每一節的 lecture 依該段逐字稿撰寫（仍要是完整課程內容，可以補充整理）。

## 4. 線上影片

- 每節一支：在 `video.json` 寫 `online` 項目（`url`、`title`；從影片中間開始時加 `start` 秒數）。`start` 只對 YouTube 單支影片（`watch?v=`、`youtu.be/`、直播回放 `live/`、短片 `shorts/` 加上 11 碼影片 ID）、Vimeo、Bilibili 與直接的影音檔網址（網址原本沒有 `#`）有效（YouTube 的頻道、入口頁、播放清單頁都帶不進去）；`end` 只對 Vimeo 與直接的影音檔網址（網址原本沒有 `#`）有效（YouTube 不會停在 `end`）。`lecture.mp4#t=15` 這類已經有 `#` 的影音檔網址會保留原本的 `#`，起點和結束都帶不進去。YouTube 請寫一般觀看網址（`https://www.youtube.com/watch?v=<影片 ID>`）；播放清單寫 `https://www.youtube.com/playlist?list=<清單 ID>`。寫成內嵌網址（`/embed/…`、`/embed?listType=…`）App 也會改用一般網址打開，因為內嵌網址直接打開會出現播放錯誤 153；但內嵌網址自己帶的 `end`（播放清單網址的 `start` 也是）會遺失，`playlist` 參數列的其他影片也只會另列連結，`validate_pack.py` 都會警告。影片 ID 一定是 11 碼，複製網址時注意不要截短（檢查器會列出不是 11 碼的 ID）。帶不進去的部分，App 會請使用者自己拖到起點、自己停下，`validate_pack.py` 也會警告。這種情況在 lecture 或標題寫明從幾分幾秒看到幾分幾秒。
- 撰寫 lecture 需要影片內容：用 `scripts/fetch_subtitles.py <url>` 抓字幕（`--list` 可列出播放清單裡的每支影片）。
- 沒有字幕：依使用者的選擇，用 `fetch_subtitles.py --download-audio` 下載音訊再用 `transcribe.py` 轉錄（先告訴使用者：下載音訊在部分網站的使用條款上屬於灰色地帶），或請使用者提供逐字稿，或只依影片標題與說明撰寫（並告訴使用者內容可能不完整）。
