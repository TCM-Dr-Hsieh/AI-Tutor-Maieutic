## AI-Tutor-Maieutic v1.0.0

第一個正式版（Windows 桌面版）。

AI-Tutor-Maieutic 是一個通用的 AI 個別指導學習 App：把想學的材料（PDF、Word、影片……）用 **ai-tutor-skill** 做成學習包，匯入後依章節學習——看教學影片、在白板上用費曼學習法自己講一次，或讓 AI 一步一步帶學、做經典題目，並請 AI 分析學習成效。AI 家教用提問引導你自己想出來（Maieutic：產婆術），不直接給答案。

### 主要功能

- **學習包與快速學習**：匯入用 ai-tutor-skill 做的學習包（講義、旁白投影片、影片、經典題目）；沒有學習包也能用「⚡ 快速學習」自己建章節、匯入手上的文件。
- **白板＋AI 家教**：Markdown 白板（數學式、化學式與反應機構、表格、流程圖、圖案與動畫）；教學筆記、經典題目兩種模式，🎓 教我下一段、💡 提示、費曼模式自己講一次。
- **學習成效**：🖍 紅筆批改、涵蓋度檢查、🙋 口試官、評分與紀錄；**學習總導師**彙整所有專案，指出優缺點與補強建議。
- **圖與影片**：從講義插入、裁切 PDF 頁面；AI 繪圖、產圖、標註；帶旁白的動畫；白板裡的影片片段，AI 也能看影片。
- **互動模擬**：AI 可以在白板上放互動網頁（拉滑桿、先畫預測再對答案、3D 場景、物理小遊戲），並自己試玩驗證；你的操作會回報給 AI。
- **其他**：對話附件、手寫與語音輸入、朗讀；Python 資料分析；匯出 Markdown（資料夾或 .zip）與 PDF。

### 安裝

1. 下載下面的 **AI-Tutor-Maieutic_1.0.0_x64-setup.exe**（Windows 10／11，64 位元）。
2. 執行安裝檔。安裝在目前的使用者（不需要系統管理員權限），安裝畫面可選繁體中文或英文。
3. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
4. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

沒有自動更新：新版請到 [Releases](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases) 下載後覆蓋安裝，學習資料會保留。

SHA-256（AI-Tutor-Maieutic_1.0.0_x64-setup.exe）：`a5623de4f8191831f8d81a20e6bd6ee8713e13b4ae7bc5d8a52b9e8fc714e8f3`

### 開始使用前

- **AI 金鑰**：App 不附 AI 服務，要用自己的金鑰（BYOK）。在「設定」按「連結 OpenRouter」就能用自己的 OpenRouter 帳號一鍵取得金鑰；也可以填任何 OpenAI 相容服務的網址與金鑰。
- **免費模式**：「🆓 使用免費模型」一次套用 OpenRouter 的免費模型（每分鐘 20 次、每天 50 次；部分供應商會保留輸入內容，請不要寫個人資料）。
- **學習包**：用 [ai-tutor-skill](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/tree/v1.0.0/skills/ai-tutor-skill)（在 Claude Code 或 Codex 裡使用）把你的材料做成學習包。
- **隱私**：沒有我們的伺服器、不蒐集任何資料；學習資料只存在你的電腦，只會送到你自己選的 AI 服務。金鑰存在 Windows 認證管理員。

### 已知限制

- 只有 Windows 版、只有繁體中文介面。
- AI 可能出錯，請對照講義判斷。🛡 嚴格模式（預設關閉）會在家教寫上白板前先對照講義審查，但**不審查 AI 做的互動模擬**、PDF 頁轉成文字時 AI 轉寫的文字、插入圖或影片時 AI 寫的短圖說。
- iPhone 的 HEIC 照片還沒有實際測試過。
- 電腦的 WebView2 太舊時，互動模擬為了安全不執行（模擬上會寫原因），請更新 Microsoft Edge WebView2 Runtime。
- AI 產圖、朗讀、AI 語音辨識、語意搜尋要另外設定服務（有的需要另外的金鑰）。

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.0/LICENSE-EXCEPTION.md)）；ai-tutor-skill 與學習包格式以 MIT 授權。「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.0 的原始碼**（不含第三方套件），建置方式見 README。安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**（授權全文在 **third-party-licenses.json**）。轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.0/README.md#隨附元件的原始碼 。Microsoft WebView2 SDK 的載入器與 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.0_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
