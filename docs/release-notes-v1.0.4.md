## AI-Tutor-Maieutic v1.0.4

AI 畫的圖可以加上特效了。精準的部分照舊用繪圖工具畫；繪圖工具畫不出來的效果，AI 可以另外寫一段 SVG 補上，例如發光、陰影、花紋、圖示。另外，白板上播放動畫更安全。App 裡存的學習資料不受影響。

### AI 畫圖可以加上特效

- **例子**：
  - 函數圖上一顆會發光的球；
  - 有陰影的卡片；
  - 細胞、燈泡這類圖示。
- **精準的部分不變**：座標、函數圖、文字標籤照舊由繪圖工具畫，位置準確。特效疊在同一張圖上，標籤一律在最上面。
- **動畫**：
  - 特效可以跟著動畫移動、旋轉、縮放、淡入淡出，例如讓發光的球沿著曲線走。
  - AI 檢查動畫時看的四個時間點，和實際播放的畫面一樣。
- **匯出**：和其他 AI 畫的圖一樣（動畫在 Markdown／Obsidian 保留會動的 SVG，PDF 是四個時間點並排）。
- **先檢查再存**：
  - AI 寫的 SVG 先經過檢查：不能執行程式，也不能載入外面的東西。
  - 寫錯時 AI 會收到說明、自己改好再畫，不會存下壞掉的圖，也不會扣這一輪的畫圖次數。

### 白板上播放動畫更安全

- **變更**：動畫圖檔如果被改過或從別處匯入，在白板上播放時不會再向外連網，也不會借用 App 畫面上其他圖的內容。
- **原因**：白板上的動畫是直接嵌在畫面裡播放（才能暫停、重播），這次把清理檔案的規則補齊了。

### 安裝與更新

1. 下載下面的 **AI-Tutor-Maieutic_1.0.4_x64-setup.exe**（Windows 10／11，64 位元）。
2. 已經裝了舊版（1.0.0～1.0.3）：直接執行安裝檔覆蓋安裝，學習資料會保留。
3. 用 Edge 下載時如果顯示「不常下載」：
   - 在下載清單把滑鼠移到那一項，按「…」→「保留」，跳出確認時按「顯示更多」→「仍要保留」；或改用 Chrome 下載。
   - 這個提示是因為安裝檔沒有程式碼簽章、新版剛發布時下載的人少。它不是掃到病毒，但也不代表檢查過這個檔案：請確認是從本頁下載的，想多確認一次可以比對下面的 SHA-256。
4. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
5. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

SHA-256（AI-Tutor-Maieutic_1.0.4_x64-setup.exe）：`ebff2385ba8ed5d6df90ea05e2a913a0bd29c90778717e6787d697b7ac8a9033`

第一次使用（AI 金鑰、免費模式、學習包）與已知限制，和 [v1.0.0](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases/tag/v1.0.0) 相同，官網也有說明：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。

- App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.4/LICENSE-EXCEPTION.md)）。
- ai-tutor-skill 與學習包格式以 MIT 授權。
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：

- 本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.4 的原始碼**（不含第三方套件），建置方式見 README。
- 安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**；授權全文在 **third-party-licenses.json**。
- 轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.4/README.md#隨附元件的原始碼 。
- Microsoft WebView2 SDK 的載入器，以及 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.4_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
