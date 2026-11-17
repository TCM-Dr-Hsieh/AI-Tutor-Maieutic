# ai-tutor-skill

把你的學習素材做成 **AI-Tutor-Maieutic** 的學習包。給 Claude Code 或 Codex 使用。

素材可以是 PDF（含掃描檔）、Word、純文字、Markdown、線上影片、本機影片，或一句「整理國中一年級數學課綱」這類指令。skill 會先問你幾個問題、給你確認課程地圖，然後產生：

- 專案封面、教學方針、總課綱講義
- 各章各節的完整講義（附圖）
- 每個講義的旁白投影片教學影片（Edge TTS 等語音；選配 mp4）
- 每節 4～10 題經典題目，附出處、詳解，並由另一個 subagent 獨立作答驗證
- 檢查過格式的 `.zip`，可以直接匯入 App

授權：MIT。

## 安裝

1. 安裝 Python 3.10 以上，以及套件：

   ```bash
   pip install -r requirements.txt
   ```

2. 選配工具：
   - [ffmpeg](https://ffmpeg.org/)：切割影片、合成 mp4、API 轉錄
   - [Node.js](https://nodejs.org/) 與 Chrome 或 Edge：合成 mp4（Marp CLI）
   - `pip install faster-whisper`：本機轉錄沒有字幕的影片
   - `OPENROUTER_API_KEY` 環境變數：AI 產圖、OpenRouter 語音或轉錄（付費）

3. 把整個 `ai-tutor-skill` 資料夾複製到 agent 的 skills 目錄：

   | agent | 個人（所有專案可用） | 單一專案 |
   |---|---|---|
   | Claude Code | `~/.claude/skills/ai-tutor-skill/` | `<專案>/.claude/skills/ai-tutor-skill/` |
   | Codex | `~/.agents/skills/ai-tutor-skill/` | `<專案>/.agents/skills/ai-tutor-skill/` |

4. 檢查環境：

   ```bash
   python ~/.claude/skills/ai-tutor-skill/scripts/check_env.py
   ```

## 使用

在 Claude Code 或 Codex 裡說：

> 用 ai-tutor-skill 把 D:\docs\講義.pdf 做成學習包

或在 Claude Code 輸入 `/ai-tutor-skill`。agent 會在工作資料夾建立：

```
<工作資料夾>/
  work/   中間產物（素材解析、課程地圖、進度）
  pack/   學習包本體
  dist/   打包好的 zip
```

中途停下來也沒關係，用同一個工作資料夾再執行一次，會從沒完成的地方接著做。

## 內容

```
SKILL.md                    agent 的工作流程
references/
  pack-format.md            學習包格式 v1（正式規格）
  authoring-guide.md        封面、教學方針、講義、圖片的寫法
  problems-guide.md         經典題目與驗證
  video-guide.md            教學影片
scripts/                    Python 腳本（見 SKILL.md 的「腳本」一節）
```
