## AI-Tutor-Maieutic v1.0.7

自己架的 AI 服務（LM Studio、Unsloth Studio、vLLM 這類）也能看圖了；「直接看影片」改成只送要看的那一段，長影片也能用。App 裡存的學習資料不受影響。

### 自己架的服務也能看圖

- **原本的問題**：自己架的服務，模型清單不會寫能不能看圖，App 一律當成不能看。對話附件、白板上的圖、AI 自己看圖都不送，能看圖的模型也什麼圖都看不到。
- **現在**：清單沒寫時當成能看、照送。實測 Unsloth Studio 的 Qwen4-35B-A3B、LM Studio 的看圖模型都看得到。
- **模型其實不能看圖時**：
  - 服務拒絕之後，App 自動拿掉圖重新送出，照樣回答。步驟紀錄寫「這個模型不能看圖，圖沒有附上」。
  - 服務明確說不支援圖時，App 會記住，之後不再送。在設定換成別的模型馬上照新的模型送；同一個模型在服務那邊改好之後（例如載入 mmproj），重開 App 才會再試。
- **只是這張圖太大、張數太多時**：步驟紀錄寫「服務沒有收這張圖」，這一輪不再附圖，下一輪照樣送圖。
- **非看圖不可的工作**（PDF 轉成文字、重新標註、AI 微調時看圖寫提示）：模型不能看圖時，照原本的做法處理，例如 PDF 改用文字層。
- AI 其實看不到附上的圖時，會直接說看不到，不會用猜的。

### 直接看影片：只送要看的那一段

- 設定「🎬 AI 看影片」選「直接看影片」時，App 把要看的那一段送給能看影片的模型（例如 OpenRouter 的 Gemini），模型看得到畫面，也聽得到聲音。預設仍是截圖加字幕。
- **一次最多 60 秒**（整支送會用掉很多 token）：
  - 1 分鐘以內、20 MB 以內的影片，直接送原檔。
  - 比較長的影片，App 邊播邊錄要看的那一段（長邊 640 像素、每秒 2 格，有聲音就一起錄），要等和那一段一樣長的時間。步驟紀錄會顯示錄影進度，按 ⏹ 立刻停。
- **模型不能看影片時，自動改用截圖**。例如 LM Studio 的任何模型（它的 API 只收文字和圖），或服務那台電腦沒裝 FFmpeg 的 Unsloth Studio。
- 影片播放卡住、錄不下來時，也改用截圖；只錄到畫面、沒錄到聲音時，會照實告訴 AI，這一段沒有字幕就改用語音辨識。
- 實測：OpenRouter 的 Gemini（3.1 Flash Lite、3 Flash 等）收整支 MP4 和錄下的片段都看得到、聽得到。

已知限制：

- 自己架的服務拒絕圖時，如果錯誤訊息沒有說清楚原因，每一輪會先試送一次圖、被拒之後才拿掉。
- Unsloth Studio 要直接看影片，服務那台電腦要裝 FFmpeg；裝好之後重開 Unsloth、重新載入模型，App 也要重開。
- OpenRouter 帳號的隱私設定開了「零資料保留」時，有些模型整個不能用（例如 gemini-2.5-flash-lite），App 會顯示隱私設定的說明；換成其他 Gemini（例如 gemini-3.1-flash-lite）就可以。

### 安裝與更新

1. 下載下面的 **AI-Tutor-Maieutic_1.0.7_x64-setup.exe**（Windows 10／11，64 位元）。
2. 已經裝了舊版（1.0.0～1.0.6）：直接執行安裝檔覆蓋安裝，學習資料會保留。
3. 用 Edge 下載時如果顯示「不常下載」：
   - 在下載清單把滑鼠移到那一項，按「…」→「保留」，跳出確認時按「顯示更多」→「仍要保留」；或改用 Chrome 下載。
   - 這個提示是因為安裝檔沒有程式碼簽章、新版剛發布時下載的人少。它不是掃到病毒，但也不代表檢查過這個檔案：請確認是從本頁下載的，想多確認一次可以比對下面的 SHA-256。
4. 安裝檔**沒有程式碼簽章**，Windows 可能顯示「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
5. App 需要 Microsoft Edge WebView2 Runtime（Windows 11 已內建）；沒有的話安裝程式會下載安裝，需要連網。

SHA-256（AI-Tutor-Maieutic_1.0.7_x64-setup.exe）：`1c5d4247c59ad50a36ea0569609e89795365cb8ac7fce41038629f0188afbe24`

第一次使用（AI 金鑰、免費模式、學習包）與已知限制，和 [v1.0.0](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/releases/tag/v1.0.0) 相同，官網也有說明：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/

### 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)。

- App 以 GPL-3.0 授權，另附 GPL-3.0 第 7 條的額外許可（[LICENSE-EXCEPTION.md](https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.7/LICENSE-EXCEPTION.md)）。
- ai-tutor-skill 與學習包格式以 MIT 授權。
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 版權、授權與第三方套件也在 App 的「設定 → ℹ 關於」。

**原始碼**：

- 本頁下方的 Source code（zip、tar.gz）是**本專案 v1.0.7 的原始碼**（不含第三方套件），建置方式見 README。
- 安裝檔裡每個第三方套件與元件的名稱、版本、授權與原始碼連結，列在本頁附的 **third-party-sources.md**；授權全文在 **third-party-licenses.json**。
- 轉譯或預先編譯的元件（openchemlib、RDKit、Indigo、pdf.js 的 JBIG2／OpenJPEG／QCMS），對應版本的上游原始碼與建置方式見 README 的「隨附元件的原始碼」：https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic/blob/v1.0.7/README.md#隨附元件的原始碼 。
- Microsoft WebView2 SDK 的載入器，以及 pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器，依 GPL-3.0 第 7 條的額外許可散佈（LICENSE-EXCEPTION.md）。

### 附檔

| 檔案 | 說明 |
|---|---|
| AI-Tutor-Maieutic_1.0.7_x64-setup.exe | Windows 安裝檔 |
| third-party-sources.md | 安裝檔裡每個第三方套件與元件的名稱、版本、授權、原始碼連結 |
| third-party-licenses.json | 第三方套件的授權全文 |
