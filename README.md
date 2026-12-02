# AI-Tutor-Maieutic

通用的 AI 個別指導學習 App。把你想學的材料（PDF、Word、影片……）用 **ai-tutor-skill** 做成學習包，匯入 App 後依章節學習：看教學影片、在白板上用費曼學習法寫筆記或讓 AI 一步一步帶學、做經典題目，並請 AI 分析學習成效。

> Maieutic（產婆術）：蘇格拉底不直接給答案，而是用提問引導學生自己「生出」理解。

沒有學習包也能學：左欄的 **⚡ 快速學習** 可以自己建章節、寫課程簡介、匯入手上的文件，再開學習筆記和 AI 一起學（SPEC §8.4）。

官網（下載、安裝說明、教學影片）：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/ ；隱私權政策：https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/privacy/

完整規格見 [SPEC.md](SPEC.md)。

## 目前進度

| 里程碑 | 內容 | 狀態 |
|---|---|---|
| M1 學習包 | 學習包格式 v1、檢查腳本、ai-tutor-skill | 完成（已用一份 12 頁掃描 PDF 試跑通過） |
| M2 桌面版核心 | Tauri（Windows）、專案樹、講義與影片、筆記與題目 session、評分、化學模組、匯出 | 完成（五個檢查點：基礎與匯入、瀏覽與影片、兩種 session 與評分、有機反應與機構、匯出與桌面版；已用 Windows 安裝版實測匯入、影片、OpenRouter 連結與匯出） |
| M3 進階功能 | 紅筆、涵蓋度與口試官、圖片功能、繪圖工具、嚴格模式與免費模式、學習總導師 | 完成（六個檢查點：紅筆批改、各角色模型；涵蓋度檢查與口試官；圖片功能；繪圖工具；嚴格模式與免費模式；學習總導師） |
| M4 跨裝置與上架 | Android 平板、Google Drive 同步、商店上架 | 尚未開始 |

## 專案結構

```
SPEC.md                    產品與技術規格
docs/architecture.md       架構導覽：核心流程從哪裡讀、常見的修改怎麼做、容易踩的坑
docs/chem.md               化學格式：```reaction 語法、化學圖 JSON、answerSmiles（MIT）
src/
  app/                     App 版面、專案樹、講義與影片、session 畫面（白板＋AI 家教）、評分卡片
  export/                  匯出 Markdown（資料夾或 .zip）與 PDF（列印版面）
  session/                 每一刷的儲存、學習包內容讀取、評分（程式計算＋LLM 評分員）與評分紀錄
  chem/                    化學：RDKit 引擎、反應式與機構圖的畫法、化學編輯視窗（Ketcher）、3D 模型、PubChem 名稱查詢、結構答案
  quick/                   快速學習：章節、筆記、共用學習資源、AI 的教材與預算、章節主頁
  agent/                   AI 家教：ReAct 迴圈、工具、system prompt 模組（教學筆記／經典題目／快速學習）
  editor/ figure/          白板編輯器（逐行來源、diff 點）與圖案
  pack/                    學習包格式：型別、Markdown 解析、檢查器、匯入來源
  projects/                專案（匯入的學習包）
  storage/                 檔案儲存：Tauri（實際檔案）、OPFS（瀏覽器）、記憶體（測試）
  i18n/                    介面文字
  components/ lib/         輸入視窗（數學式、化學方程式、表格…）與共用函式
src-tauri/                 Tauri 2（Rust）外殼
skills/ai-tutor-skill/     產生學習包的 skill（MIT）
tests/skill/               skill 腳本的測試（pytest）
site/                      官網（GitHub Pages）：首頁、隱私權政策；推送時由 .github/workflows/pages.yml 發布（SPEC §17.1）
playground/                本機試做的學習包（不進版本控制）
```

## 開發

需要 Node.js 22 以上、Rust（MSVC 工具鏈）、Python 3.10 以上。

```bash
npm install
```

把開發用的 OpenRouter 金鑰寫進 `.env.local`（格式見 `.env.example`；只交給本機開啟的頁面，不會進版本控制）。

| 指令 | 說明 |
|---|---|
| `npm run dev` | 瀏覽器開發模式（http://localhost:5183，資料存在瀏覽器的 OPFS） |
| `npm run tauri:dev` | 桌面版開發模式（資料存在 app data 目錄） |
| `npm run tauri:build` | 打包 Windows 安裝檔（NSIS，輸出在 `src-tauri/target/release/bundle/nsis/`） |
| `npm test` | App 單元測試（vitest） |
| `npm run typecheck` | 型別檢查 |
| `npm run test:skill` | skill 腳本的測試（pytest，需先建立 `.venv` 並安裝 `skills/ai-tutor-skill/requirements.txt` 與 pytest） |

桌面版自我測試：設定環境變數 `AI_TUTOR_SELFTEST=<資料夾>` 後啟動 App，會自動檢查安全儲存區、匯出、PDF、化學引擎等原生功能，結果寫到 `<資料夾>/selftest.json` 後結束。

## 授權

© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)

- App：GPL-3.0（見 [LICENSE](LICENSE)；每個程式原始檔開頭有 SPDX 標記與額外許可的位置），另附 GPL-3.0 第 7 條的額外許可（見 [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)）：允許和 Microsoft WebView2 SDK 的載入器、pdf.js 附的預先編譯圖片解碼器（JBIG2、OpenJPEG、qcms）結合後散佈，不必提供這幾個元件的原始碼（Microsoft 只提供二進位檔；pdf.js 的解碼器對不到確切的建置版本）。
- `skills/ai-tutor-skill/` 與學習包格式：MIT（見 [skills/ai-tutor-skill/LICENSE](skills/ai-tutor-skill/LICENSE)）
- 「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內。
- 第三方套件：授權與全文在 App 的「設定 → ℹ 關於」（打包時產生），每個套件展開後有原始碼連結（套件的 repository，以及 npm、docs.rs 上這一版的檔案）。版本照 `package-lock.json`、`src-tauri/Cargo.lock`。

### 隨附元件的原始碼

安裝檔裡有幾個元件，npm 套件裡只有轉譯後的程式或預先編譯的 wasm。對應的原始碼與建置方式（v1.0.0 起用的版本；和 `scripts/licenses/manifest.json` 的 `sources` 同一份）：

| 元件（安裝檔裡的形式） | 對應的原始碼與建置方式 |
|---|---|
| openchemlib 9.25.2（GWT 從 OpenChemLib 的 Java 程式轉譯） | [openchemlib-js v9.25.2](https://github.com/cheminfo/openchemlib-js/releases/tag/v9.25.2)（建置腳本）、[OpenChemLib（Java）](https://github.com/actelion/openchemlib) |
| @rdkit/rdkit 2026.9.1（`RDKit_minimal.wasm`） | [RDKit Release_2026_09_1](https://github.com/rdkit/rdkit/releases/tag/Release_2026_09_1)（`Code/MinimalLib`，建置腳本 `scripts/build_rdkitjs.sh`） |
| ketcher-standalone 3.18.0 附的 Indigo 1.46.0（`indigo-ketcher-1.46.0.wasm`） | [Ketcher v3.18.0](https://github.com/epam/ketcher/releases/tag/v3.18.0)、[Indigo 1.46.0](https://github.com/epam/Indigo/releases/tag/indigo-1.46.0) |
| pdfjs-dist 6.5.438 附的 wasm（JBIG2、OpenJPEG、QCMS） | [pdf.js v6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438)，安裝檔裡的檔案與建置說明在它的 [`external/`](https://github.com/mozilla/pdf.js/tree/v6.5.438/external)。各自的建置 repository：JBIG2 是 [pdf.js.jbig2 的 d11108f](https://github.com/mozilla/pdf.js.jbig2/tree/d11108f)（pdfium bb1f9f71，2026-10-13 改用 wasm2js 產生 fallback；pdf.js 的提交只寫了 pdfium 的版本）；OpenJPEG 是 [pdf.js.openjpeg](https://github.com/mozilla/pdf.js.openjpeg/commits/main)（2026-10-01 的 13eaf13 是 OpenJPEG 8314119b，10 月 13～15 日又重新建置，pdf.js 沒有寫用的是哪個 commit）；QCMS 是 [pdf.js.qcms](https://github.com/mozilla/pdf.js.qcms/commits/main)（pdf.js 沒有寫用的是哪個 commit） |

pdf.js 另外附的 QuickJS（PDF 內嵌腳本的沙盒）App 沒用到，不放進安裝檔。Mermaid 的 ELK 排版（elkjs，EPL-2.0 OR GPL-3.0，和本程式的額外許可不相容）也不放進安裝檔：流程圖、狀態圖改用傳統的 dagre 排版（Mermaid 12 的預設是 ELK），圖表自己指定 ELK 排版時也改用 dagre。

另外：Rust 標準函式庫是 Rust 工具鏈附的（原始碼在 rust-lang/rust 對應版本的 `library/`）；Microsoft WebView2 SDK 的 WebView2LoaderStatic 是 Microsoft 只以二進位檔提供的元件（BSD 式授權允許散佈）。
