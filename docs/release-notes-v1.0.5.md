## AI-Tutor-Maieutic v1.0.5

快速學習的章節可以一鍵建好語意搜尋索引了。章節主頁與專案封面頁也多了「全部重算」，給向量模型換了版本這種情況用。App 裡存的學習資料不受影響。

### 快速學習：一鍵重建整章的語意搜尋索引

- **在哪裡**：開啟語意搜尋（設定 → 🔎 語意搜尋）之後，快速學習的章節主頁「共用學習資源」下面多了「語意搜尋索引」。
- **看得到什麼**：這一章的向量算好了沒：幾段、用哪個模型、什麼時候建的；有幾段還沒算；換了向量模型或每段長度時顯示「需要重建」。
- **重建索引**：
  - 一次算好整章：課程簡介、共用學習資源、每個筆記（對話、附件、插入的 PDF）。
  - 已經算好的不重算，不再用到的（刪掉的資源、改過的內容）會清掉。
  - 建立中可以看進度、取消；取消之後，還沒算的照樣在 AI 搜尋時補算。
- **不按也可以**：AI 搜尋時照舊自己補算，只是內容多時第一次搜尋比較慢。

### 全部重算

- **在哪裡**：快速學習的章節主頁，以及學習包的專案封面頁（已經有向量時才顯示）。
- **做什麼**：先清掉已經算好的向量，再全部重新算一次。
- **什麼時候用**：平常用不到。給服務上同名的模型換了版本（例如 LM Studio 換了量化版）這種程式看不出來的情況用。
- **按下之前**：會先確認，寫明要算幾段；向量服務不在這台電腦上時，也會寫明內容會再送出一次。
- **學習包重算期間**：重算完成之前，家教、學習總導師不語意搜尋這個學習包（避免拿舊的向量比對），需要時改用一般搜尋；其他學習包照常。

### 安裝與更新

1. 下載下面的 **AI-Tutor-Maieutic_1.0.5_x64-setup.exe**（Windows 10／11，64 位元）。
2. 已經裝了舊版（1.0.0～1.0.4）：直接執行安裝檔覆蓋安裝，學習資料會保留。
3. 用 Edge 下載時如果顯示「不常下載」：
   - 在下載清單把滑鼠移到那一項，按「…」→「保留」，跳出確認時按「顯示更多」→「仍要保留」；或改用 Chrome 下載。
   - 這個提示是因為安裝檔沒有程式碼簽章、新版剛發布時下載的人少。它不是掃到病毒，但也不代表檢查過這個檔案：請確認是從本頁下載的，想多確認一次可以比對下面的 SHA-256。
4. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
5. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

SHA-256（AI-Tutor-Maieutic_1.0.5_x64-setup.exe）：`d6ca06a46ed02c977f5c9f81a3623a3f88cb40e71948e632354e610a73c35544`

第一次使用（AI 金鑰、免費模式、學習包）與已知限制，和 [v1.0.0](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases/tag/v1.0.0) 相同，官網也有說明：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。

- App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.5/LICENSE-EXCEPTION.md)）。
- ai-tutor-skill 與學習包格式以 MIT 授權。
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：

- 本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.5 的原始碼**（不含第三方套件），建置方式見 README。
- 安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**；授權全文在 **third-party-licenses.json**。
- 轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.5/README.md#隨附元件的原始碼 。
- Microsoft WebView2 SDK 的載入器，以及 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.5_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
