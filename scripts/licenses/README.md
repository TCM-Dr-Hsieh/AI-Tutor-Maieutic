# 手動補上的授權聲明

設定「ℹ 關於」的第三方開源套件清單在打包時自動產生（`scripts/thirdPartyLicenses.ts`），授權全文讀套件資料夾裡的 LICENSE、COPYING、NOTICE 等檔案。少數套件發布時沒有附這些檔案，MIT、BSD、ISC 這類授權又要求散佈時附上原作者的版權聲明，所以在這裡補上：

- `manifest.json` 的 `packages`：分 `npm`、`cargo` 兩組，套件名稱 → 這個資料夾裡的檔案。只有套件自己**沒有**授權檔時才用。也可以寫成 `{ "license": "…", "files": [ … ] }`，改寫清單上顯示的授權名稱（例如 package.json 寫的和檔案實際的授權不一樣）。
- `manifest.json` 的 `extra`：不是 npm 套件、也不是 crate，但會進到程式裡的東西：
  - Microsoft WebView2 SDK 的 WebView2LoaderStatic（`webview2-com-sys` 在 Windows 上靜態連結；`when` 寫的套件有列入時才加）。
  - Rust 標準函式庫（每個 Rust 執行檔都會靜態連結）。
- `manifest.json` 的 `sources`：轉譯或預先編譯的元件（npm 套件裡只有轉譯後的程式或 wasm），「名稱@版本」→ 對應版本的上游原始碼與建置方式，取代自動產生的原始碼連結（repository、npm 上這一版）。套件升級版本後，舊的項目會出現在「沒用到」的提醒裡，要照新版本更新；README 的「隨附元件的原始碼」也要一起改（有測試檢查兩邊一樣）。
- `MIT-terms.txt`、`ISC-terms.txt`：授權條文本身（範本的版權行拿掉），搭配只有一行版權聲明、沒有附條文的套件。`Apache-2.0.txt` 是 Apache 2.0 的全文。

Microsoft WebView2 SDK 的載入器只有二進位檔，pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器對不到確切的建置版本：這幾個依本專案 `LICENSE-EXCEPTION.md`（GPL-3.0 第 7 條的額外許可）散佈。之後再加只有二進位檔的元件，要先想好是不是也要列進那份許可（版權人決定）。

每個檔案開頭用括號寫出處：從套件原始碼開頭的註解、README、同一個上游 repository 的授權檔、Rust 工具鏈、或上游的網頁抄來的。上游也沒有授權檔、也沒有版權聲明的（element-closest-polyfill），照實寫明。

打包時會在輸出裡提醒兩件事（npm 套件在 `npm run build` 就會檢查；Rust 套件只有打包桌面版 `npm run tauri:build` 時才檢查）：

- 沒有授權檔、這裡也沒有補的套件：加了新套件時看一下，需要的話在這裡補上。
- `manifest.json` 裡寫了、這次沒有用到的項目（套件已經自己附授權檔，或不再用了）：可以刪掉。
