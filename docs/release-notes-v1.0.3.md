## AI-Tutor-Maieutic v1.0.3

匯出 Markdown 的資料夾變簡單了：**一刷一個 md，有檔案時配一個同名的 assets 資料夾**（和 Typora、Obsidian 的習慣一樣）。App 裡存的學習資料不受影響，PDF 匯出也不變。

### 匯出的資料夾

以前每一刷一個資料夾，裡面再分 `images/`、`media/`、`pdf/`、`interactive/`、`appendix/`。只匯出一題，也要從專案名一路點進六、七層。現在匯出某一題會長這樣：

```
01 溫度變化的正負數表示/
  第 1 刷.md
  第 1 刷 AI 對話.md      （完整版）
  第 1 刷 評分紀錄.md      （完整版）
  第 1 刷.assets/         圖片、影片、PDF、互動網頁、對話附件都平放在這裡
  第 2 刷.md
  第 2 刷.assets/
```

- **一刷一個 md**：
  - `第 1 刷.md` 是白板（含紅筆）。
  - 這次匯出有檔案要附時，才有同名的 `第 1 刷.assets/`。只有文字的刷只有 md；精簡版不放對話附件。
  - 搬到別處時，md 和它的 assets 一起搬就完整。
- **同一題、同一個教學筆記的各刷**放在同一個資料夾，不再每一刷一個資料夾。
- **完整版**：另外有 `第 1 刷 AI 對話.md` 與 `第 1 刷 評分紀錄.md`，和筆記共用同一個 assets。白板和對話用到同一份 PDF 或影片時，assets 裡只放一份。
- **最外層就是你選的位置**：
  - 只匯出某一題，最外層是「01 題名/」，上面的專案、章、節不會建。
  - 選某一節的教學筆記，最外層是「01 1-1 節名 - 教學筆記/」。
  - 整個專案照舊從專案名開始。
- **快速學習**（`01 細胞膜.md`、`01 細胞膜.assets/`）、**學習總導師**（`學習總導師/<對話名>.md`）、**已移除的節點**也是同一套。
- **連結裡的中文不再編碼**：只編碼空白這類會讓連結斷掉的字元，所以寫成 `第%201%20刷.assets/講義.pdf`，不再是一長串 `%E7%AC%AC…`。
- **給 Obsidian 用**：圖片寫成 `![說明](<./第 1 刷.assets/…>)`，影片照樣直接嵌在筆記裡播放。

### 安裝與更新

1. 下載下面的 **AI-Tutor-Maieutic_1.0.3_x64-setup.exe**（Windows 10／11，64 位元）。
2. 已經裝了舊版（1.0.0～1.0.2）：直接執行安裝檔覆蓋安裝，學習資料會保留。
3. 用 Edge 下載時如果顯示「不常下載」：在下載清單把滑鼠移到那一項，按「…」→「保留」，跳出確認時按「顯示更多」→「仍要保留」；或改用 Chrome 下載。
   - 這個提示是因為安裝檔沒有程式碼簽章、新版剛發布時下載的人少。它不是掃到病毒，但也不代表檢查過這個檔案：請確認是從本頁下載的，想多確認一次可以比對下面的 SHA-256。
4. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
5. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

SHA-256（AI-Tutor-Maieutic_1.0.3_x64-setup.exe）：`6410770a67d1db691d2e402a8a1488d270726ec1009d40765e74c9e0670d3ee3`

第一次使用（AI 金鑰、免費模式、學習包）與已知限制，和 [v1.0.0](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases/tag/v1.0.0) 相同，官網也有說明：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。

- App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.3/LICENSE-EXCEPTION.md)）。
- ai-tutor-skill 與學習包格式以 MIT 授權。
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：

- 本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.3 的原始碼**（不含第三方套件），建置方式見 README。
- 安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**；授權全文在 **third-party-licenses.json**。
- 轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.3/README.md#隨附元件的原始碼 。
- Microsoft WebView2 SDK 的載入器，以及 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.3_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
