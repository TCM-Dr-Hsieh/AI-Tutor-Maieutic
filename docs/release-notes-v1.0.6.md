## AI-Tutor-Maieutic v1.0.6

白板上的圖片，AI 看得到了。以前把照片插入白板，AI 常說「這是 SVG 檔，看不到」；現在你放上白板的圖會跟著下一則訊息一起給 AI。App 裡存的學習資料不受影響。

### 白板上的圖 AI 看得到

- **原本的問題**：插入白板的圖片（選檔、貼上、拖曳）會存成 .svg 圖檔。裡面還是原本的照片，包成圖檔是為了裁切、加標籤，但 AI 只看到檔名，常常回答看不到。同一張圖從對話框附上，AI 就看得到。
- **現在**：
  - 上一則訊息之後你放上白板的圖片、用圖案視窗畫的圖，會跟著下一則訊息一起給 AI，和對話附件一樣只給一次；之後 AI 需要時會自己再看。
  - 一則訊息最多附 4 張，其他的 AI 需要時自己看。
  - 附給 AI 的圖縮到長邊 1600 像素，和對話附件差不多大。
  - AI 也可以隨時自己看白板上任何一張圖。
- **不會自動附上的**：插入 PDF 的整頁（和轉成文字時從頁面裁下來的圖）、AI 畫的圖、講義的圖，以及寫在程式碼或公式區塊裡的圖片語法（白板上本來就不顯示成圖）。
- **適用**：教學筆記、經典題目、快速學習、學習總導師。
- **用的模型不能讀圖時**：不送圖；你問到這些圖時，AI 會請你換成能讀圖的模型。
- **自己架的服務不收圖時**（例如本機只能讀文字的模型）：這一輪會自動改成不附圖重新送出，照樣回答，不會因為白板上有圖就一直出錯。

已知限制：自己架、一次只收一張圖的視覺模型，同時有對話附上的照片和白板的圖時會超過張數，這一輪會改成不附圖回答。

### 安裝與更新

1. 下載下面的 **AI-Tutor-Maieutic_1.0.6_x64-setup.exe**（Windows 10／11，64 位元）。
2. 已經裝了舊版（1.0.0～1.0.5）：直接執行安裝檔覆蓋安裝，學習資料會保留。
3. 用 Edge 下載時如果顯示「不常下載」：
   - 在下載清單把滑鼠移到那一項，按「…」→「保留」，跳出確認時按「顯示更多」→「仍要保留」；或改用 Chrome 下載。
   - 這個提示是因為安裝檔沒有程式碼簽章、新版剛發布時下載的人少。它不是掃到病毒，但也不代表檢查過這個檔案：請確認是從本頁下載的，想多確認一次可以比對下面的 SHA-256。
4. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
5. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

SHA-256（AI-Tutor-Maieutic_1.0.6_x64-setup.exe）：`a316bfe294c2f71a6b87c156486f007275c146b12d45dcefad98663e6feb0614`

第一次使用（AI 金鑰、免費模式、學習包）與已知限制，和 [v1.0.0](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases/tag/v1.0.0) 相同，官網也有說明：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。

- App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.6/LICENSE-EXCEPTION.md)）。
- ai-tutor-skill 與學習包格式以 MIT 授權。
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：

- 本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.6 的原始碼**（不含第三方套件），建置方式見 README。
- 安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**；授權全文在 **third-party-licenses.json**。
- 轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.6/README.md#隨附元件的原始碼 。
- Microsoft WebView2 SDK 的載入器，以及 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.6_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
