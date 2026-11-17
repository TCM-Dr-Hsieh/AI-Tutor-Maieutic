# AI-Tutor-Maieutic

通用的 AI 個別指導學習 App。把你想學的材料（PDF、Word、影片……）用 **ai-tutor-skill** 做成學習包，匯入 App 後依章節學習：看教學影片、在白板上用費曼學習法寫筆記或讓 AI 一步一步帶學、做經典題目，並請 AI 分析學習成效。

> Maieutic（產婆術）：蘇格拉底不直接給答案，而是用提問引導學生自己「生出」理解。

完整規格見 [SPEC.md](SPEC.md)。

## 目前進度

| 里程碑 | 內容 | 狀態 |
|---|---|---|
| M1 學習包 | 學習包格式 v1、檢查腳本、ai-tutor-skill | 完成（已用一份 12 頁掃描 PDF 試跑通過） |
| M2 桌面版核心 | Tauri（Windows）、專案樹、講義與影片、筆記與題目 session、評分、匯出 | 尚未開始 |
| M3 進階功能 | 圖片功能、紅筆、口試官、學習總導師 | 尚未開始 |
| M4 跨裝置與上架 | Android 平板、Google Drive 同步、商店上架 | 尚未開始 |

## 專案結構

```
SPEC.md                    產品與技術規格
skills/ai-tutor-skill/     產生學習包的 skill（MIT）
tests/skill/               skill 腳本的測試
playground/                本機試做的學習包（不進版本控制）
```

## 開發

skill 腳本的測試：

```bash
python -m venv .venv
```

```bash
.venv/Scripts/python -m pip install -r skills/ai-tutor-skill/requirements.txt pytest
```

```bash
.venv/Scripts/python -m pytest
```

部分測試需要 ffmpeg（沒有時會跳過）。

## 授權

- App：GPL-3.0（見 [LICENSE](LICENSE)）
- `skills/ai-tutor-skill/` 與學習包格式：MIT（見 [skills/ai-tutor-skill/LICENSE](skills/ai-tutor-skill/LICENSE)）
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
