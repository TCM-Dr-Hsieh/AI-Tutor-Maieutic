# 審查文件：動畫有旁白，白板上卻沒有「🔊 有旁白播放」（2026-11-26 實測）

- 基準：`52c604b`。這裡的修改**都還沒有提交**。
- 改的檔案：
  - 程式：`src/narration/spec.ts`（新增 `liftNarration`）、`src/agent/tools.ts`（`specArg`、動畫的工具回報）、`src/agent/guides/animation.md`、`src/figure/dsl.ts`（`draw_figure` 的工具說明）
  - 文件：`SPEC.md` §11.6、`docs/user-guide.md`（🎞 動畫）、`docs/manual-test-checklist.md`（14.2a）
  - 測試：`src/narration/nested.test.ts`（新）

## 使用者回報

請 AI「把這篇研究用動畫的方式表達，動畫要加旁白」。AI 回覆「動畫做好了，一輪 30 秒、六句旁白」，白板上的說明也寫「按圖下方的「🔊 有旁白播放」可以聽旁白」。動畫會播，但圖下面只有「播放」「重播」，沒有「🔊 有旁白播放」。

## 原因（看了實際存下來的圖檔與對話）

1. AI 把旁白寫在 `animation` 裡面：

   ```json
   "animation": {"duration": 30, "loop": false, "narration": [{"at": 0, "text": "八十位{帕金森@1.5}…"}, …6 句]}
   ```

   程式只看 spec 最上層的 `narration`（`hasNarration(spec)`、`parseNarration(spec)`、白板的 `figureNarration`）。結果：
   - 格式檢查沒有跑（看不到旁白）；
   - 沒有合成聲音，圖檔的 metadata 沒有 `narration`；
   - 白板的 `narrationControl` 回傳 `null`，控制列只有暫停、重播。
2. 工具回報（對話紀錄裡實際的內容）沒有旁白的時間表，也沒有「按「🔊 有旁白播放」」那句，但**沒有明講「沒有旁白」**。AI 自己以為有，跟學生說「按 🔊」。
3. 指引的寫法容易誤會：`draw_figure` 的說明寫「spec 加 animation（可以加旁白 narration）」，動畫指引 §2 先講 `animation: {…}`、§3 才講 `narration: […]`，沒有說放在哪一層。

## 修法

| 修改 | 內容 |
|---|---|
| `liftNarration(spec)`（`narration/spec.ts`） | `animation` 裡的 `narration`、`cast` 搬到 spec 的最上層（和 animation 並列）。最上層已經有的照用最上層的（animation 裡的不動，和原本一樣不用）；最上層是空陣列、空物件算沒有（`hasNarration` 也把空陣列當成沒有旁白），照樣搬。沒有要搬的原樣回傳（同一個物件） |
| `specArg`（`agent/tools.ts`） | 解析 `draw_figure` 的 spec 時一律經過 `liftNarration`。`executeTool` 的旁白格式檢查、`drawFigure` 的合成與存檔都用 `specArg`，所以都照搬好的；存下來的圖檔 metadata 旁白在最上層，白板、匯出、補配音（都讀 metadata）不用改 |
| 工具回報 | 動畫沒有旁白時加一句「這張動畫沒有旁白（不需要旁白就不用加；要加的話 narration 放在 spec 最上層），圖下面不會有「🔊 有旁白播放」，不要叫學生按它。」防止旁白寫在別的地方（例如元素裡）時 AI 又以為有；括號裡先說「不需要就不用加」，免得 AI 把它讀成要求、自己補旁白（多花時間與朗讀費用） |
| 動畫指引 §3 | `narration` 那一條加「和 `animation`、`cast` 一樣放在 spec 的最上層，不是放在 animation 裡面」 |
| `draw_figure` 的工具說明（`dsl.ts` 的 `FIGURE_DSL_GUIDE`，AI 每一輪都看得到） | 「spec 加 animation（可以加旁白 narration）」改成「spec 加 animation；要旁白時另外加 narration（和 animation 並列，放在 spec 的最上層）」 |

- **我自己決定的地方**：搬到最上層（照用），而不是回錯誤請 AI 重寫。理由：AI 的意思很清楚，回錯誤要多一次來回（雖然不算次數），搬過去不會誤解。最上層和 animation 裡都有的時候不合併、照用最上層的（很少見；合併規則反而容易出錯）。
- 使用者這張已經存下來的圖不會自己變好（沒有合成過聲音）：請 AI 用 `replace_path` 重畫一次（算一次動畫）。還沒有正式使用者，不做舊圖的修補。

## 測試

`src/narration/nested.test.ts`（8 個；第一版的 6 個修正前都失敗，subagent 的 P3 補 2 個，見下面）：
- 旁白、cast 寫在 animation 裡：照樣合成（`prepare` 收到兩句、cast 也收到）；存下來的 metadata 旁白、cast 在最上層，`animation` 只剩 `{duration, loop}`；`narrationControl` 不是 `null`（白板上有「🔊 有旁白播放」）；回報提到 🔊、沒有「沒有旁白」。
- 寫在 animation 裡、格式不對（at 超出一輪）：一樣先擋下，不存圖、不算動畫次數。
- 沒有旁白的動畫：回報有「這張動畫沒有旁白」，沒有「按「🔊 有旁白播放」從頭播一次旁白」。
- `liftNarration`：最上層已經有旁白 → 原樣回傳；不是動畫、animation 裡沒有旁白 → 原樣回傳；只有 cast 寫在裡面 → cast 搬出來。

- subagent P3 補的：最上層是空陣列、空物件 → 照樣搬 animation 裡的；沒有旁白的回報有「不需要旁白就不用加」「不要叫學生按它」；`draw_figure` 的工具說明有「和 animation 並列，放在 spec 的最上層」、沒有舊的「可以加旁白 narration）」，動畫指引有「不是放在 animation 裡面」。

全部測試：231 個檔案、2622 個通過（8 個略過）；`tsc --noEmit` 沒有錯誤。

## 突變測試（先備份，前景執行，每個 180 秒逾時）

| 突變 | 結果 |
|---|---|
| `specArg` 不呼叫 `liftNarration` | 抓到 |
| 最上層已經有的也搬（拿掉「最上層有就不搬」） | 抓到 |
| 搬了但 animation 裡的不刪 | 抓到 |
| 只搬 narration、不搬 cast | 抓到 |
| 沒有旁白時不明講 | 抓到 |
| 沒有要搬的也回傳新物件 | 抓到 |
| 最上層空陣列也算有（改回 `top[k] != null`） | 抓到 |
| 空物件不算空 | 抓到 |
| 回報不寫「不需要旁白就不用加」 | 抓到 |
| 回報不寫「不要叫學生按它」 | 抓到 |
| 工具說明改回舊的寫法 | 抓到 |

## subagent 檢查（沒有 P1、P2；3 個 P3 都修了，複查確認修對、沒有新的問題）

| P3 | 處理 |
|---|---|
| `draw_figure` 的工具說明還是「spec 加 animation（可以加旁白 narration）」，AI 每一輪都看得到，容易以為放進 animation | 改寫（見上表） |
| 最上層 `narration: []` 時，animation 裡的旁白不搬（`top[k] != null` 對空陣列成立），但 `hasNarration` 把空陣列當成沒有 → 旁白被忽略 | 空陣列、空物件算沒有 |
| 「這張動畫沒有旁白（spec 最上層沒有 narration）」像在教 AI 補上，沒要旁白的動畫每次都收到，AI 可能自己加旁白 | 先說「不需要旁白就不用加」，再加「不要叫學生按它」 |

subagent 也確認：`specArg` 的每個呼叫點（`requiredGuides`、旁白格式檢查、判斷是不是動畫、`guidesFirst` 列進階功能、`drawFigure`）用搬好的 spec 沒有副作用（`advancedFeatures` 不看 animation 裡的鍵）；tools.ts 沒有其他地方繞過 `specArg` 直接讀 `args.spec` 的內容；`replace_path` 重畫、嚴格模式的審查都走 `drawFigure`。動畫指引的原文改了，舊的上下文比對不到，下一輪會重新附上指引（預期的行為）。

## 手動檢查

- 清單 14.2a：多試幾次「把這段用動畫表達，加上旁白」，每次都有「🔊 有旁白播放」；AI 說有旁白時按鈕一定在；沒有旁白的動畫，AI 不會叫學生按 🔊。
- 要用新打包的桌面版（或 `npm run tauri dev`）測；目前安裝的版本還是舊的。
