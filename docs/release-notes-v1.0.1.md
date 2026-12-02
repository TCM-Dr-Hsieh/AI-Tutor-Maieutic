## AI-Tutor-Maieutic v1.0.1

修正版：用**自己架的 AI 服務**（vLLM、LM Studio、llama.cpp 等）當家教時連不上的問題。用 OpenRouter 的使用者不受影響，一樣建議更新。

### 修正

- **自己架的服務當家教出現「連線失敗：Failed to fetch」**（同一台服務當 LLM Rerank 卻可以用）。
  - 原因：App 對所有 AI 服務都多帶了一個只給 OpenRouter 看的標頭（`X-Title`）。服務的 CORS 設定比較嚴時，瀏覽器會擋下整個請求。
  - 現在這個標頭只送給 OpenRouter，其他服務只帶 `Authorization`、`Content-Type`。
- **自架的服務連不上時，說明多一句**：可能是服務沒開、這台電腦連不到，或 CORS 設定擋下。CORS 要允許 App 的來源 `http://tauri.localhost`，以及 `Authorization`、`Content-Type` 標頭。

### 官網與隱私權政策

- 新的官網：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/ （下載、安裝說明、教學影片）
- 隱私權政策：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/privacy/
- **更正 v1.0.0 說明裡的隱私說法**：v1.0.0 寫「只會送到你自己選的 AI 服務」，說得太滿。App 一樣沒有我們的伺服器、不蒐集任何資料，但下面這些情況會連到其他地方：
  - 語音輸入的「瀏覽器內建」（預設）會送到微軟的線上語音辨識。
  - 朗讀的系統語音「自動」會優先用微軟的線上自然語音。
  - 用化合物名稱查結構時，會送名稱給 PubChem。
  - Python 與套件要從網路下載。
  - 白板與對話裡的網路圖片，會從那個網站載入。

  完整的清單與怎麼避開，見隱私權政策。

### 安裝與更新

1. 下載下面的 **AI-Tutor-Maieutic_1.0.1_x64-setup.exe**（Windows 10／11，64 位元）。
2. 已經裝了 1.0.0：直接執行安裝檔覆蓋安裝，學習資料會保留。
3. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
4. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

SHA-256（AI-Tutor-Maieutic_1.0.1_x64-setup.exe）：`803fa993d72ebb943d01cef83cd2d3034ce04c974b9cb8141119ad6a1feb619f`

第一次使用（AI 金鑰、免費模式、學習包）與已知限制，和 [v1.0.0](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases/tag/v1.0.0) 相同，官網也有說明。

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。

- App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.1/LICENSE-EXCEPTION.md)）。
- ai-tutor-skill 與學習包格式以 MIT 授權。
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：

- 本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.1 的原始碼**（不含第三方套件），建置方式見 README。
- 安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**；授權全文在 **third-party-licenses.json**。
- 轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.1/README.md#隨附元件的原始碼 。
- Microsoft WebView2 SDK 的載入器，以及 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.1_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
