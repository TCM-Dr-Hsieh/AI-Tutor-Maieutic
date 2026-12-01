# 互動網頁指引補範例、試玩框的動畫改用計時器（給審查的 AI）

這份給另一個 AI 審查用。所有改動都還沒提交（最後一個提交是 `ccba603`）：`git diff` 加上新檔 `src/interactive/runtime-raf.test.ts`。

- 正式規格：`SPEC.md` §9.3（第 1181 行「試玩那一份的 `requestAnimationFrame` 改用計時器」、第 1191 行）與 §12.10（第 2249～2254 行）。
- 過程紀錄：`docs/review/interactive-html.md` 最後幾節（從「互動網頁指引補範例」起）。
- 互動網頁整個功能的背景：`docs/review/interactive-html-brief.md`。

**請唯讀**：不要改檔、不要 commit、不要執行 Prettier（repo 沒有 Prettier 設定，會改寫整個檔案）。

---

## 1. 背景

- App 是 AI 家教（Tauri 2 桌面版、Windows、WebView2）。AI 用 `make_interactive` 在白板放互動網頁（單一 HTML），用 `try_interactive` 試玩。網頁在隔離的 iframe 裡跑；App 的小模組 `wb`（`src/interactive/runtime.ts`）在網頁的程式之前執行。
- **工具指引**（SPEC §12.10，`src/agent/guides.ts`）：複雜的工具有一篇 Markdown 指引。呼叫工具時，上下文裡沒有那篇指引就擋下、改回傳指引（不算次數）；`read_tool_guide` 只列出這一輪用得到的指引。
- **AI 試玩**（SPEC §9.3）：放上白板前，App 先在看不見的「試玩框」載入一次、自動試玩（滑桿拉到兩端與中間、按鈕都按一下…）；AI 也可以寫 `test` 步驟或用 `try_interactive`。桌面版的試玩框用 asset 網址載入（另一個程序），放在畫面裡、`opacity: 0`、`z-index: -1`、點不到。

---

## 2. 改了什麼

### A. 互動網頁指引補範例（使用者要求）

起因：使用者問「製作 HTML 的工具要不要像其他複雜工具一樣有指引」。其實已經有（`src/agent/guides/interactive.md`），但對照 SPEC §12.10 有落差，使用者同意照建議補。

1. **指引新增兩個範例**（`interactive.md`）：
   - 第 10 節「互動練習」：拖放分類、按「檢查」對答案，回報學生怎麼放的。拖曳用 pointer 事件（不用 HTML5 的 `draggable`），只跟著按下去的那一個指標（`pointerId`）；按下去時擷取指標，`pointercancel`、失去擷取時放回原位；放開沒收到（移動時左鍵已經放開、同一個指標又按下去）也先放回原位（第八次外部審查 P3）；放開的不是左鍵（手指、筆尖）也不放進分類（第九次外部審查 P3：左鍵拖著又按右鍵時，滑鼠要到最後一顆鍵放開才送 `pointerup`）。卡片用 `data-name` 當鍵（裡面放公式時畫面上的字對不上；不能重複），卡片本身 `-webkit-user-drag: none`、裡面的東西 `pointer-events: none`（圖片、連結不會變成瀏覽器原生的拖曳），卡片裡不放按鈕、輸入框、選單（學生點不到，試玩卻按得到）。
   - 第 11 節「2D 物理小遊戲」：Matter.js 投石器。打中、沒打中都回報（球停下來或飛出畫面就是沒打中；沒等球停下來就再發射，也報上一發）。畫布寬度 100%、最寬 1.5 倍。寫明 Matter.js 的單位是像素和「一步」，要算出正確數值的用公式。
2. **指引其他補充**：
   - 第 4 節：列出可用的顏色變數（`--wb-*`）。
   - 第 12 節（試玩）：拖到別的地方時 `selector` 寫包住起點和終點的容器、比例怎麼抓；同樣的字有好幾個時按到第一個（實際踩到：面板標題和「發射」按鈕同名）；等動畫、物理的結果用 `wait` 之後再讀；`try_interactive` 預設接著學生存的進度，要看這一發就看回報或用 `fresh: true`。
3. **大小**：指引從 9.8 KB 變成約 18.8 KB。SPEC 原本列的其他範例（聲音、一步一步看過程、3D 物理、動態幾何、3D 分子）沒有補，維持一行；SPEC 的表格改成和指引實際內容一致。理由：指引每次用都整篇送，全部補齊太大。
4. **一篇指引可以屬於好幾個工具**（`guides.ts`）：`Guide.tool: string` 改成 `tools: string[]`。互動網頁指引屬於 `make_interactive`、`try_interactive`；`guidesForTools`（`read_tool_guide` 列不列出）和 `requiredGuides`（呼叫前要不要先讀）都照 `tools`（`draw_figure` 照舊看用到的功能）。原因：提示、費曼模式只能讀資料，只有 `try_interactive`，原本 `read_tool_guide` 列不出互動網頁指引，要先被擋一次才拿到。
5. **刻意沒做**：在指引附上「這一輪還能畫幾次」。系統提示已經有這個數字（`{{畫圖上限}}`），超過時的錯誤訊息也有數字。
6. **桌面版自我測試新增 `interactive-guide-examples`**（`src/app/selftest.ts` 第 483 行起）：指引裡 5 個範例都走一次放上前的檢查（載入＋自動試玩），不能有錯誤、不能用到被擋的東西；拖放分類照 AI 的試玩步驟真的拖一張卡片，另外用網頁裡送的指標事件模擬放開沒收到（移回框內、直接按分類區）與左右鍵交疊（在分類區外放開左鍵、放開左鍵沒收到），卡片都要放回原位、不能被放進分類（也確認放開的那一點真的在分類區上）；存的進度讀得回來；「先畫預測」的手寫板照 AI 的試玩步驟拖一筆，要記到整筆（超過 50 點）；另一頁手寫板：試玩從手寫板裡起筆、拖到旁邊放開，這一筆要結束（`onChange` 一次），右鍵、第二根手指不畫（網頁裡送的指標事件）；物理小遊戲 45°、速度 11 要打中，80°、速度 5 要打不中，都要收到對應的回報、沒有網頁錯誤。

### B. 試玩框的動畫改用計時器（使用者定案）

**發現**：上面新的自我測試量到，桌面版正式的試玩框（asset 網址）`requestAnimationFrame` 每秒只有約 3 格；srcdoc 的試玩框、主畫面約 240 格。網頁的計時器不受影響。等動畫、物理結果的試玩步驟會遠遠落後學生看到的（Matter.js 兩格之間超過 1/15 秒時一格只走一步，慢約 20 倍）。原本的 `interactive-probe-steps` 只檢查超過 5 格，所以沒發現。推測原因：透明、在另一個程序的框沒被畫到畫面上，Chromium 就少給它畫面（沒有證實；修法不靠這個推測）。

**考慮過的選項**：

| | 做法 | 結論 |
|---|---|---|
| A | 改試玩框的樣式讓它被畫出來（透明度 0.01、只露一個像素…） | 靠 Chromium 的內部行為，WebView2 更新後可能又失效；可能隱約看得到 |
| **B** | **試玩那一份的 `requestAnimationFrame` 改用計時器** | **採用**：不靠 Chromium 的內部行為、改的地方小、單元測試測得到 |
| C | 試玩改用 srcdoc | 寫錯的無窮迴圈會卡住整個 App；少了另一個程序的隔離 |
| D | WebView2 啟動參數 | 不確定是哪一個參數、影響整個 App |
| E | 不修 | AI 沒辦法自己驗證遊戲、物理模擬 |

**做法**（`src/interactive/runtime.ts` 的 `setupProbe` 最前面，約第 693～754 行；只在試玩那一份，`boot.probe`）：`wb` 在網頁的程式之前，把 `requestAnimationFrame`、`cancelAnimationFrame`（有 `webkit` 開頭的也一起）換成計時器版。

- 固定每秒 60 格，對齊格子；晚了就跳到下一格，不連發補回來。延遲用 `Math.ceil`，不會早於格子。計時器晚醒時，時間戳用最近已到的格子（第八次外部審查 P3）。
- 同一格登記的照順序一起叫、拿同一個時間戳（格子的時間，不超過現在）；格子在叫之前就往前，所以在回呼裡再登記的排到下一格。
- 取消的不叫，包括同一格裡排在後面、被前面的回呼取消的（`Map` 邊走邊刪）。`cancelAnimationFrame` 的參數照瀏覽器的規則轉成整數（`Number(id) >>> 0`）。
- 每個回呼用 `EventTarget` 派送事件去叫：一個出錯不影響同一格的其他回呼，錯誤和沒接住的錯誤一樣報出去（子 agent 在 Chromium 實測：window 收到 `ErrorEvent`、行號是網頁裡丟出錯誤的那一行）。
- 沒有要叫的回呼時不跑計時器；編號從 1 起、不重複；參數不是函式時丟 `TypeError`。
- 用到的 `setTimeout`、`performance.now`、`EventTarget.prototype.dispatchEvent` 先記下來，網頁之後改掉也不受影響。
- 學生用的那一份完全不改（組網頁時沒帶 `probe`）。

**和瀏覽器原本的差異、不在範圍**（SPEC §9.3 寫明）：

- 瀏覽器原本每叫完一個回呼就跑一次微任務，這裡同一格的回呼都叫完才跑（只影響先後順序）。
- CSS 動畫、轉場、`element.animate()`、SVG 的 SMIL 動畫、影片：照時間算，讀到的值是對的時間點，但網頁送出的畫面一樣很少更新。網頁裡畫的截圖本來就看不到 CSS 動畫進行到一半，要看用 `real: true`（那時試玩框在最上層、看得到）。
- worker 裡的 `requestAnimationFrame`（例如 OffscreenCanvas）沒換。

**連帶的改動**：

- 指引：A 那一輪加的暫時提醒（「試玩時動畫、物理很慢，不要用來判斷對錯」）拿掉，改成「`wait` 之後再讀」。
- 自我測試：`interactive-guide-examples` 的物理改在正式的 asset 試玩框跑，每秒要在 50～70 格；新增 `interactive-visible-frame-rate`（第 639 行起）：學生看得到的那一份（asset 網址、放在畫面上），載入之後先過一格才開始數，每秒至少 20 格（只要分出正常和被壓到約 3 格；30Hz 的螢幕也要過）。

---

## 3. 改了哪些檔案

| 檔案 | 改了什麼 |
|---|---|
| `src/agent/guides/interactive.md` | 第 4、10、11、12 節 |
| `src/agent/guides.ts` | `Guide.tools`、`guidesForTools`、`requiredGuides`、互動網頁指引的「什麼時候讀」 |
| `src/interactive/runtime.ts` | `setupProbe` 最前面的計時器版 `requestAnimationFrame`；試玩送的 `pointermove` 的 `button` 改成 -1（照規定，原本是 0）；手寫板在 `getCoalescedEvents()` 是空陣列時用事件本身（原本試玩拖手寫板只記到按下去那一點）；試玩照瀏覽器的指標擷取（第十次外部審查）；手寫板只跟著起筆的那一個指標（第十次外部審查） |
| `src/interactive/runtime-raf.test.ts`（新） | 計時器版的測試（假的時鐘：計時器與 `Date` 是假的，`performance.now` 照它走、可以加一段延遲模擬晚醒） |
| `src/interactive/runtime.test.ts` | 學生用的那一份不換 `requestAnimationFrame` |
| `src/interactive/runtime-probe.test.ts` | 試玩送的指標事件的 `button`、`buttons`；試玩拖手寫板畫得出一整筆；試玩的擷取；手寫板的右鍵、第二根手指 |
| `src/agent/interactiveTool.test.ts` | 範例 5 個、物理範例認得出 matter；只有 `try_interactive` 的模式也列得出指引 |
| `src/app/selftest.ts` | `interactive-guide-examples`、`interactive-visible-frame-rate`；`interactiveProbe` 可以指定放的位置 |
| `SPEC.md` | §9.3、§12.10 |
| `docs/architecture.md` | 「加一篇工具指引」「加一個 AI 工具」照 `tools` |
| `docs/review/interactive-html.md`、`interactive-html-brief.md` | 過程紀錄、自我測試清單、已知限制 |
| `docs/manual-test-checklist.md` | 頁首「這一版要先測的」、安裝檔資訊；26.28（拖放用真的滑鼠、觸控）、26.29（AI 自己試玩物理小遊戲） |

---

## 4. 已經做的驗證

- 單元測試：整套 3,255 個通過、8 個跳過；`npx tsc --noEmit -p .`、`git diff --check` 通過。
- 先寫會失敗的測試：只有 `try_interactive` 的模式要列得出互動網頁指引；計時器版的 7 個測試（換掉了、同一格同一個時間戳、每秒 60 格間隔剛好 1/60 秒、回呼裡登記的排到下一格、停很久對齊下一格不連發、沒回呼不跑計時器、取消含字串和小數、出錯、計時器晚醒時用最近已到的格子、參數不是函式）；試玩送的 `pointermove` 的 `button` 要是 -1（原本是 0）；試玩拖手寫板要記到整筆（`getCoalescedEvents()` 是空陣列時，原本只記到 1 點）；試玩照瀏覽器的擷取（第十次外部審查：從手寫板裡起筆、拖到旁邊放開，原本 `onChange` 沒執行；放開的順序、`click` 的目標照子 agent 在 Chromium 的實測，拖曳之後也送 `click`；第十一次外部審查：`click` 是 `PointerEvent`、按下去的元素被移除過就不送、放開時不能再擷取）；手寫板的右鍵、第二根手指不算（第十次外部審查）。
- 突變測試：
  - A：5 個（互動網頁指引只屬於 `make_interactive`、只看第一個工具、`requiredGuides` 不照 `tools`、只照第一個工具、物理範例的 import 寫錯）。
  - B：14 個（格子叫完才往前、不對齊、回呼裡登記的排在同一格、取消不管正在叫的、直接叫回呼、時間戳用現在、沒回呼也跑計時器、不檢查參數、`webkit` 開頭的沒換、學生用的也換、每秒 30 格、取消參數不轉整數、晚醒時不對齊最近的格子、晚醒時對齊到超過現在的格子）。
  - 桌面版：4 個（打中之後才丟錯誤：自動試玩打不中，只有物理那一段的網頁錯誤檢查抓得到；拖放範例拿掉兩道「放開沒收到」的保險：卡片跟著滑鼠、被放進分類，兩種情況都抓到；移動時只看有沒有按鍵（`!e.buttons`）：左右鍵交疊、放開左鍵之後卡片還跟著滑鼠；放開時不看是不是左鍵：放開右鍵把卡片放進分類）；另外一個對照：手寫板改回 `getCoalescedEvents?.() ?? [e]`，真的 WebView2 裡試玩拖一筆只記到 1 點，新的檢查抓到；第十次外部審查的對照：`runtime.ts` 換回這一輪之前的版本，真的 WebView2 裡拖到旁邊放開 `onChange` 0 次（記到 365 點），右鍵、第二根手指都畫上去、提早結束第一指的筆畫，兩個新的檢查都抓到。
  - 左右鍵交疊（第九次外部審查）先寫會失敗的檢查：改之前兩種情況都把卡片放進分類（`inBin: 1`）。
  - 全部抓到。
- 桌面版自我測試（`npx tauri build --no-bundle` 建置，`teaching_data/scripts/launch_outside.ps1` 帶 `AI_TUTOR_SELFTEST=<資料夾>` 在容器外啟動；同時在本機 127.0.0.1:3478 開 STUN／TURN 接收端）：25 項全部通過，接收端沒有收到任何封包。
  - 試玩框每秒 62 格（改之前 3 格）；物理範例在正式的試玩框打得中、打不中都對。
  - 學生看得到的那一份每秒 242～243 格。
  - 3D 截圖（看像素）照常。
- 物理範例另外用 Node 直接跑 matter-js 0.20（固定 1/60 秒一步）：子 agent 把滑桿所有組合 1,491 組各跑 3,000 步，每一組剛好報一次（打中或沒打中），沒有先報沒打中又打中。
- 子 agent 複查：A 三輪、B 兩輪，最後都同意提交，提出的 P2、P3 都改了（見過程紀錄）。

---

## 5. 已知、接受的限制

1. 計時器版和瀏覽器原本的差在微任務的時間點（見上面）。試玩送的指標事件也一樣：一連串同步送完，網頁在監聽裡排到微任務才做的 DOM 變動，時間點和真的事件不同（SPEC §9.3）。網頁在手勢途中搬動、移除元素時，試玩用 `MutationObserver` 的紀錄事後推回事件對象，一般的情況照 Chromium，更少見的組合可能不同；第十二次外部審查後不再追這一類的邊角。
2. CSS 動畫、`element.animate()`、SMIL、影片、worker 裡的動畫不在範圍。
3. 「試玩框沒被畫出來才被節流」是推測，沒有看 Chromium 原始碼證實；修法不靠這個推測。
4. 以後的 WebView2 可能把看不見的跨來源框的計時器限制成約 32 毫秒一次：那時試玩框每秒約 30 格，自我測試要求的 50～70 格會擋下來提醒（Matter.js 一格最多走 2 步，仍然跟得上真的時間）。
5. 拖放範例：觸控的 `pointerup`、`pointercancel` 理論上都沒送到時，之後拖不動（照 Pointer Events 的規定，兩個一定會送到其中一個）。左鍵拖著又按右鍵時，放開左鍵就放回原位，就算那時在分類區上也不放進去（範例要簡單、AI 照抄不容易錯；學生再拖一次就好）。
6. 指引的範例在單元測試裡只檢查 import 認不認得；真的執行是在桌面版自我測試與開發版瀏覽器裡。

---

## 6. 希望審查的重點

1. **計時器版 `requestAnimationFrame` 對不對**：和瀏覽器原本的語意比（時間戳、`this`、回傳值、取消、出錯、回呼裡再登記）；常見套件（Three.js 的 `setAnimationLoop`、Matter.js 的 Runner 與 Render、cannon-es、JSXGraph、3Dmol）和手寫的動畫迴圈會不會出錯或行為不同；格子對齊與 `Math.ceil` 會不會提早叫、連叫、漏格。
2. **錯誤回報**：用 `EventTarget` 派送事件叫回呼，在 Chromium／WebView2 是否一定照「沒接住的錯誤」報，`runtime.ts` 的 `error` 監聽（約第 263 行）收不收得到。
3. **範圍**：會不會影響到學生用的那一份；換掉之後有沒有新的安全問題（試玩框的隔離、指令通道不變）。
4. **指引的範例**：程式對不對、AI 照抄會不會出錯、有沒有違反指引第 2 節的規則（App 會擋下的東西）；文字和 `probe.ts`、`runtime.ts` 的實際行為是否一致。
5. **`Guide.tools`**：有沒有哪個模式、哪個工具會被錯誤地要求先讀、或列不出指引。
6. **自我測試**：新的兩項會不會該失敗時通過、或在別的電腦上不穩（螢幕更新率、電腦很忙）。
7. **規格與文件**：`SPEC.md`、指引、`docs/` 的敘述和程式是否一致。

審查時可以直接跑：

```
npx vitest run src/interactive src/agent
npx tsc --noEmit -p .
git diff --check
```

桌面版自我測試要先建置（約 1～3 分鐘）再在容器外啟動，比較重；需要的話照第 4 節的做法。
