## AI-Tutor-Maieutic v1.0.2

修正版：用**自己架的 AI 服務**（NInfer、LM Studio 等）當家教時，服務不接受某些請求參數，出現「API 錯誤 400」的問題。用 OpenRouter 的使用者送出的請求和 1.0.1 一樣，但一樣建議更新（下面幾個家教的修正大家都適用）。

### 修正

- **自架的服務回「API 錯誤 400」**：
  - NInfer：家教一開始就出錯，例如 `this response_format requires constrained output, which NInfer cannot guarantee`。
  - LM Studio：每輪用滿步驟的最後一步出錯；選 JSON 協定時完全不能用。
  - 原因：App 的請求會帶三個選用參數（`parallel_tool_calls`、指定要呼叫哪個工具的 `tool_choice`、`response_format`），有些服務不接受。
  - 現在服務的錯誤訊息指名不接受哪個參數時，App 拿掉它再送一次，並記住這個服務與模型，之後直接不帶（重開 App 後第一次會再試一次）。OpenRouter 等接受這些參數的服務，行為不變。
- **AI 同一步改兩處白板時，第二處可能改錯行**：服務一次回好幾個改白板的呼叫時，第一個改完行號就變了，第二個照舊的行號會改到別的地方。
  - 現在第二個不執行、不算次數，請 AI 照最新的白板再改一次。
  - 還沒改完就回覆時，回覆後面會加一句「有一處白板的修改沒有完成，可以再請我改一次」。
- **工具指引**（畫圖、動畫、Python 等，AI 用之前要先讀的說明）：
  - AI 在同一個回應裡先讀指引、又馬上呼叫要指引的工具時，等它看過指引才執行。
  - 同一篇指引不重複附好幾份。
  - 上下文快滿時，剛附上的指引至少會完整送給 AI 一次，不會還沒看到就被省略。

### 官網

「下載與安裝」補上用 Edge 下載時顯示「不常下載」的處理（見下面安裝第 3 步）。

### 安裝與更新

1. 下載下面的 **AI-Tutor-Maieutic_1.0.2_x64-setup.exe**（Windows 10／11，64 位元）。
2. 已經裝了 1.0.0 或 1.0.1：直接執行安裝檔覆蓋安裝，學習資料會保留。
3. 用 Edge 下載時如果顯示「不常下載」：在下載清單把滑鼠移到那一項，按「…」→「保留」，跳出確認時按「顯示更多」→「仍要保留」；或改用 Chrome 下載。
   - 這個提示是因為安裝檔沒有程式碼簽章、新版剛發布時下載的人少。它不是掃到病毒，但也不代表檢查過這個檔案：請確認是從本頁下載的，想多確認一次可以比對下面的 SHA-256。
4. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
5. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

SHA-256（AI-Tutor-Maieutic_1.0.2_x64-setup.exe）：`6bc2e9c216a5911790de030f912d069cd673e98373d6555fce8fb59d06522057`

第一次使用（AI 金鑰、免費模式、學習包）與已知限制，和 [v1.0.0](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases/tag/v1.0.0) 相同，官網也有說明：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。

- App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.2/LICENSE-EXCEPTION.md)）。
- ai-tutor-skill 與學習包格式以 MIT 授權。
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：

- 本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.2 的原始碼**（不含第三方套件），建置方式見 README。
- 安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**；授權全文在 **third-party-licenses.json**。
- 轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.2/README.md#隨附元件的原始碼 。
- Microsoft WebView2 SDK 的載入器，以及 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.2_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
