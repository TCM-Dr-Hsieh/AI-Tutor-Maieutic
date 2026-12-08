# 自架的服務也能看圖、直接看影片（2026-12-09）

## 使用者回報與查到的原因

- 回報：llama.cpp 這類自架服務（LM Studio、Unsloth Studio）好像沒辦法看圖。
- 原因：App 用模型清單（`/v1/models`）判斷能不能看圖。OpenRouter 的清單有 `architecture.input_modalities`，自架服務的沒有；沒寫時一律當成不能（之前的複查要求的：猜錯「能」，純文字模型的請求會直接失敗、沒有退路），所以對話附件、白板的圖、`view_figure` 的圖全部不送。
- 實際查使用者的服務：
  - Unsloth Studio（llama.cpp）：`/v1/models` 沒寫；`/props` 有 `"modalities": {"vision": true, "video": true}`。送一張小圖給 `unsloth/Qwen4-35B-A3B-GGUF`，回答「圖裡有一個紅色的正方形和一個藍色的圓形」，左右位置也對。
  - LM Studio：`/v1/models` 沒寫；`/api/v0/models` 有 `"type": "vlm"`。
- 直接看影片原本要清單寫了 `video` 才送，自架的服務永遠不送；送的是整支影片（20 MB 以內），token 主要看影片長度，長影片會爆。

## 設計（使用者定案）

看圖（6 題，都照建議）：

1. 清單沒寫時當成能看、照送；清單明確寫不能（OpenRouter 的純文字模型）照舊不送。
2. 送了被拒時，統一在 `chatCompletion` 拿掉圖、換成一句說明重送；成功就記住「這個網址＋模型不能看圖」（記憶體，重開 App 再試）。一輪中途（`view_figure`、畫完圖回傳的圖）也一樣。
3. 「被拒」：4xx（401、402、403、429 除外），或 5xx 而且錯誤訊息提到 image、vision、multimodal、mmproj、video 這類字。
4. 步驟紀錄寫「這個模型不能看圖，圖沒有附上」；說明裡請 AI 在學生問到時說要換模型；提示詞加「附上的圖如果你其實看不到，直接說看不到，不要猜」。
5. 直接看影片：選了就送，清單明確寫不能才改截圖；被拒時拿掉影片、記住、AI 改用截圖。
6. 2026-12-08 做的「白板的圖被拒時整輪重送」拿掉，改用第 2 題的做法。

影片（5 題，都照建議；使用者補充：整支送會爆 token，要分段）：

1. 一次最多 60 秒，超過只送前 60 秒並註明。
2. 錄下那一段（瀏覽器內建的 MediaRecorder，不用新套件；要等和那一段一樣長的時間）；整支影片在 60 秒、20 MB 以內時直接送原檔。
3. 長邊 640、每秒 2 格、保留聲音。
4. 錄的時候步驟紀錄顯示「正在錄下影片 m:ss–m:ss（約 n 秒）」，可以按 ⏹ 停止。
5. 錄出來是 WebM；服務不收時走第 5 題的退路（拿掉影片、改用截圖）。

先前提的偵測（查 `/props`、LM Studio 的 `/api/v0/models`）與手動「看圖：自動／能／不能」設定，改成這個做法後不需要。

## 實作

- `agent/openrouter.ts`
  - `modelCapabilities`：清單沒寫輸入類型時 `images` 是 undefined（原本是 false）；被拒過的（`rejectedMedia`，照 `rejectedKey`＝網址＋模型）蓋過清單：`images`／`video` 是 false。內部的 `listedCapabilities` 是原本查清單的部分（`capsOnce` 用它）。
  - `chatCompletion(cfg, body, { media })`：和選用參數被拒同一個迴圈。請求裡有的媒體（`mediaIn`）、已經知道不能的先拿掉（`withoutMedia`，換成 `IMAGE_DROPPED_TEXT`／`VIDEO_DROPPED_TEXT`）。被拒（`mediaRejected`）時先拿掉影片、再拿掉圖，重送；成功了才記住。都拿掉了還是被拒：照服務的錯誤，不記。回傳 `mediaDropped`。
  - `media: "required"`（沒有圖就沒意義）：已經知道不能就不送；被拒時記住、丟出 `MediaRejectedError`，不重送。
- `agent/loop.ts`：`supportsImages = caps?.images !== false`、`modelVideo: caps?.video !== false`；每一步的 `chatCompletion` 之後 `noteDropped`：`ctx.supportsImages`、`turn.modelImages`、`turn.modelVideo` 改成 false，步驟紀錄寫一次（`IMAGES_DROPPED_TRACE`、`VIDEO_DROPPED_TRACE`）；工具的圖照 `ctx.supportsImages` 附。2026-12-08 的 `BoardImagesRejected`、`boardImagesOff`、沿用摘要的參數拿掉（`rejectedRequest` 留給 JSON 協定的退回）。
- PDF 轉寫（`pdf/transcribe.ts`）：`required`，`MediaRejectedError` 轉成 `NoVisionError`（改用文字層）。重新標註（`figure/relabel.ts`）：`required`，說明看不到圖。看圖寫 prompt（`figure/refine.ts`）：`required`，呼叫端（`app/figureAi.ts`）原本就會在失敗時改成直接交給產圖模型。
- 嚴格模式的審查員（`session/contentReview.ts`）：`mediaDropped` 有圖時 `imagesChecked` 是 false。
- 提示詞：`agent/sessionPrompt.ts`（教學筆記、經典題目、快速學習共用）、`mentor/prompt.ts`。
- 直接看影片：
  - `session/videoView.ts`：`NATIVE_CLIP_SECONDS`（60）；整支影片在 60 秒、20 MB 以內送原檔（`videoKind: "whole"`）；其他錄下 `clip`（`videoKind: "clip"`），錄好超過 20 MB、錄不下來時改用截圖並說明；`progress` 顯示錄影進度、結束（包括失敗、停止）時清掉。
  - `figure/videoClip.ts`（新）：`recordClip`：隱藏的 `<video>`（`crossOrigin="anonymous"`）、canvas（長邊 640、`captureStream(2)`）、Web Audio（`createMediaElementSource` → `MediaStreamDestination`，不接喇叭）、MediaRecorder（WebM，VP8／VP9＋Opus，約 250 kbps）；播到結束時間、影片結束或卡住多等 15 秒；停止時立刻停下。
  - `agent/tools.ts` 的 `view_video`：工具結果與步驟摘要寫明「錄下來的 m:ss–m:ss 這一段」或「整支影片」。
  - `SessionView`、`MentorView`：`videoViewer` 的 `progress` 接 `setToolProgress`。
  - 設定頁「直接看影片」的說明照新的做法改。

## 測試

- `src/agent/mediaFallback.test.ts`（26 個，含複查後補的）：模型能力（不知道／明確寫了／被拒過）；`chatCompletion` 拿掉重送、之後先拿掉、別的模型不受影響、先拿影片再拿圖、5xx 的判斷（5xx 照一般先重試 3 次）、401／403 不算、沒有圖的不重送、重送也被拒不記、`required`；PDF 轉寫、重新標註、看圖寫 prompt；審查員；家教一輪（清單沒寫照附白板的圖、中途工具的圖被拒、第一個請求被拒時自動協定不改 JSON、`view_video` 被拒後改截圖）；提示詞。
- `src/session/videoClip.test.ts`（8 個）：整支送原檔、錄下一段與 60 秒上限與進度、短影片但檔案大、錄不下來與錄好太大、模型不能看影片、停止；工具結果與步驟摘要；接線。
- `src/agent/boardImages.test.ts`：2026-12-08 的「整輪重送」測試照新的規則改（拿掉圖重送、自動協定不改 JSON、只拒絕工具時先試拿掉圖再改 JSON 並保留附圖、對話附件與中途的圖也一樣、401 不重送）。
- `src/agent/maxTokens.test.ts`：清單沒寫時 `images` 是 undefined；原始碼比對改成新的寫法。
- 突變 33 個都抓到（能力的預設、被拒過的蓋過清單、先拿掉已知的、`required`、記住、影片先拿、被拒的判斷三種、回報拿掉的、說明文字、迴圈的預設與 `noteDropped`、工具圖、步驟紀錄只寫一次、影片的 `noteDropped`、各呼叫端、60 秒上限、送原檔的兩個條件、進度清掉、錄好太大、上限的說明、片段與整支、工具說明、接線、提示詞）。過程中補了兩個斷言：JSON 協定也寫步驟紀錄；被拿掉之後第二次看圖的結果不再附（不是附了再拿掉）。
- 全部 3,494 個通過、8 個略過；tsc 沒有錯誤；git diff --check 沒有問題。

## 子 agent 複查第 1 輪：暫不同意（1 個 P2、9 個 P3）→ 修

確認沒問題的：`chatCompletion` 的重試迴圈（選用參數優先、次數上限夠用、`stripped` 成功才記、同時送出的請求合併記住、不改原本的 body、401／402／403／429 與連線錯誤不算）；`figureAi.ts`、審查員的 `?? true`、`cachedModelCapabilities`、設定頁的清單標記、試玩的 `modelImages`、用量列和新的語意一致；`fixedTokens` 在圖被拿掉後多估，偏保守。

1. **P2：`required` 第一次收到 4xx 就記成不能看圖，也蓋掉真正的錯誤。** 例如 OpenRouter 免費模型被隱私設定擋下（404），PDF 轉寫說看不到圖、看不到原本的隱私說明，之後家教每個請求都拿掉圖，要重開 App 才恢復。
   - 修：`mediaRejected` 排除隱私設定的 404（`DATA_POLICY_MESSAGE`）；`required` 只有錯誤訊息提到圖、影片這類字（`MEDIA_WORDS`）才記、丟出 `MediaRejectedError`，其他照服務的錯誤（不記）。
   - 測試：required＋上下文太長的 400 照服務的錯誤、不記；隱私設定的 404 不拿掉重送、不記，required 也不是 `MediaRejectedError`。
2. **P3：清單明確寫了能看圖的模型，也會因為這一張太大被記成不能。** 修：`rememberMedia` 看清單，明確寫了能看的只拿掉這一次、不記。測試：清單寫能看圖、第一次 400「image exceeds 5 MB」→ 拿掉重送，下一次照送。
3. **P3：不能看圖時沒有連帶當成不能看影片**（要先錄一段才被拒）。修：記住不能看圖時影片也是 false；`noteDropped` 拿掉圖時 `turn.modelVideo` 也改成 false。測試：能力查詢；圖被拿掉之後 `view_video` 是截圖。
4. **P3：工具的圖沒附上時沒有說明**（工具結果寫「請看附上的圖」）。修：`noImagesNote`：工具結果後面寫「這個模型不能看圖：上面說的 n 張圖沒有附上，不要猜圖的內容」（原生、JSON 協定都是；清單寫明不能看圖的模型也一樣）。`VIDEO_DROPPED_TEXT` 補「模型也不能看圖時只有字幕」。
5. **P3：Web Audio 接不上時聲音會從喇叭出來。** 修：接不上時影片靜音。
6. **P3：`resume()`、`play()` 沒有逾時、不接收停止。** 修：`guard`：按停止立刻停、最多等 10 秒。
7. **P3：videoView 用錯誤名稱判斷按了停止。** 修：看 `o.signal?.aborted`（截圖讀長度、錄影兩處）；媒體自己丟出的 AbortError 照錄不下來、改用截圖。
8. **P3：錄下的片段的時間軸、聲音的說法。** 修：工具結果寫「影片裡的 0:00 是原片的 m:ss，下面的字幕照原片的時間」「原片有聲音就有錄」（不再一律寫有聲音）。沒修：讀不到長度（瀏覽器錄的 WebM）的短影片也要邊播邊錄（很少見）；結果的範圍照要求的寫（影片提早結束時錄到哪裡算哪裡）。
9. **P3：文件和註解。** 修：檢查清單 11.12 的舊步驟紀錄文字；`SessionView`、`MentorView`、`lib/settings.ts` 的舊註解；使用說明補「改好服務要重開 App 才會再試」，並把接錯位置的「只列免費模型」那句移回去。
10. **P3：測試沒涵蓋。** 補：`src/figure/videoClip.test.ts`（6 個，用假的 video、canvas、MediaRecorder、Web Audio）：錄好回傳 WebM、640、每秒 2 格、聲音接到錄音、資源都釋放；Web Audio 接不上時靜音；等聲音開始時按停止；錄影中按停止；沒有 MediaRecorder。同時兩個請求合併記住的測試。
- 突變：這一輪新增的 11 個都抓到（隱私設定的 404、required 的錯誤字、清單寫能看就不記、不能看圖連帶影片、`noteDropped` 的影片、工具結果的說明、靜音、`resume` 與 `play` 的 `guard`、用停止訊號判斷、片段的時間軸）。為了 `play` 的 `guard` 補了「play() 一直不回來時按停止」的測試。
- 全部 3,507 個通過、8 個略過；tsc 沒有錯誤；git diff --check 沒有問題。

## 子 agent 複查第 2 輪：同意提交（3 個 P3）→ 都修

確認：第 1 輪的 P2 與 P3 都修好、沒有帶出新的 P1／P2；`rememberMedia` 多的 await 對停止、撤回同意沒有影響（`capsOnce` 開頭就查過、帶 `cfg.signal` 與 `guard`）；`guard` 逾時、停止後資源都釋放，沒回來的 `play()`／`resume()` 不會留下沒處理的 rejection；`noImagesNote` 對清單寫明不能看圖的模型是改善。

1. **P3：清單寫了能看圖的模型被拒（例如太大）只拿掉、不記，同一輪每一步都再送一次、被拒一次；說法也不對**（寫「這個模型不能看圖」、請學生換模型）。
   - 修：家教迴圈記下這一輪拿掉過的媒體（`ctx.dropMedia`），每一步傳給 `chatCompletion` 的 `drop`，先拿掉。清單寫了能看的，`chatCompletion` 換上 `IMAGE_REFUSED_TEXT`／`VIDEO_REFUSED_TEXT`（服務沒有收，可能太大或張數太多），回傳 `mediaRefused`；`noteDropped` 照這個寫 `IMAGES_REFUSED_TRACE`、工具結果的說明「服務沒有收圖」，而且不連帶停掉直接看影片。`required` 遇到清單寫能看的照服務的錯誤。拿掉了多餘的 `!known?.has(k)`（記住的只會是清單沒寫能看的，突變測試發現兩者不會同時成立）。
   - 測試：原生、JSON 協定各一個：清單寫能看圖與影片、附件的大圖每次 400「image exceeds 5 MB」→ 這一輪只有一個請求帶圖；步驟紀錄是「服務沒有收」；說明不是「這個模型不能看圖」；直接看影片照舊；之後看圖的工具結果寫「服務沒有收圖」；下一輪照送圖。`required`＋清單寫能看＋提到 image 的 400 → 照服務的錯誤、不記。
2. **P3：聲音沒辦法開始（逾時）時沒有靜音、聲軌還在錄音裡。** 修：聲軌等 `resume` 成功才放進錄音；catch 裡一律靜音。`recordClip` 多一個 `waitMs`（測試用短的逾時）。測試：聲音一直不開始 → 只錄畫面、靜音、照樣錄好。
3. **P3：測試缺口。** 補：canvas 真的是 640×360（假影片 1920×1080）；同時兩個請求合併記住之後，再送一個只有影片的請求，送出前就拿掉影片。
- 突變：這一輪新增的 14 個，13 個抓到；存活的 `!known?.has(k)` 是多餘的條件，拿掉。
- 全部 3,511 個通過、8 個略過；tsc 沒有錯誤；git diff --check 沒有問題。

## 外部複查（另一個 AI）：暫不同意提交（2 個 P2、2 個 P3）→ 都修

1. **P2：一張過大的圖會讓自架模型在重開 App 前都收不到圖。** 模型清單沒寫能力、服務只拒絕大圖時，拿掉重送成功就記成不能看圖：下一張小圖也被拿掉，直接看影片也關掉；PDF 轉寫等 `required` 也會記錯；重送回了 `choices: []`、整輪報錯時也記。
   - 修：「這次可以拿掉重送」和「確定不能看」分開。拿掉重送照舊（4xx、提到圖影片的 5xx）；**記住**只在錯誤訊息明確說不支援時（`cannotSee`：提到這一種媒體＋not supported／unsupported／not a multimodal／only supported／mmproj／not enabled／ffmpeg 這類，而且沒有說太大、太多、超過、上限、大小、上下文、token、格式、解碼），而且要等回覆驗證過（有 `choices`）才記。其他的只拿掉這一次：說明寫「服務沒有收」（`mediaRefused`），這一輪不再附圖、直接看影片照舊，下一輪照送。`required` 也照 `cannotSee`：這張太大照服務的錯誤、不記。
   - 順手：錯誤只說圖時先拿掉圖（原本一律先拿掉影片）。
   - 實測時發現：使用者的 Unsloth Studio 不收影片的錯誤是「ffmpeg and ffprobe were not found…」，沒有「not supported」。不記的話每一輪都要先錄一段（最多 60 秒）才被拒，所以 ffmpeg、ffprobe 也算明確不支援。
   - 測試：清單沒寫能力，被拒「image exceeds 5 MB maximum」「the request exceeds the available context size」「At most 1 image(s)」「Unsupported image format」「failed to load image」「this content is not supported」「bad request」→ 拿掉重送、說明寫服務沒有收、不記、下一張照送、影片照舊；被拒 llama.cpp、vLLM、OpenAI、「does not support images」「vision is not enabled」的說法 → 記住；Unsloth 的 FFmpeg 錯誤 → 記住不能看影片、圖照送；重送回 `choices: []` → 報錯、不記；PDF 轉寫被拒「太大」→ 照服務的錯誤（不是 NoVisionError）、下一頁照送；清單寫能看、被拒「not supported」→ 說明寫服務沒有收、不記（strip 與 required 各一）；錯誤只說圖 → 先拿掉圖、影片照送；家教迴圈的大圖測試加上「清單沒寫能力」的版本（原生、JSON 協定）。
2. **P2：60 秒片段的錄影可以超過 60 秒。** 開播晚 8 秒時錄了 68 秒；播放卡住時錄了 75 秒還當成錄好。
   - 修：`play()` 回來（開始播放）之後才 `rec.start`；`playUntil` 比那一段的長度多 `CLIP_LATE_MS`（2 秒）還沒播完就丟出錯誤，呼叫端改用截圖（原本多等 15 秒、錄到哪算哪）。錄影最多比那一段長 2 秒，時間軸的誤差也在 2 秒內。
   - 測試（假時鐘，影片照真的時間播放）：開播晚 8 秒 → 錄影從第 8 秒開始、長度 60～60.2 秒；播 5 秒後卡住 → 丟出「卡住」、錄影不超過 62 秒、資源都釋放；中途卡 1.5 秒 → 照樣錄好。
3. **P3：等錄影封裝（`onstop`）時按停止無法立即結束。** 修：這段等待也用 `guard`（接收停止、最多等 10 秒）。測試：`onstop` 一直不來時按停止 → 立刻 AbortError、畫面軌與 AudioContext 都釋放；不按停止 → 逾時「錄影沒辦法結束」。
4. **P3：錄影格式可能被標錯。** 修：不能錄 WebM 的環境一開始就丟出錯誤、改用截圖（`mimeType` 一定是 WebM）。測試：不能錄 WebM → 錯誤、沒有建立錄影器。
- 突變：新增 17 個（記住的條件、回覆驗證後才記、說法的三個條件、`cannotSee` 的三個條件、拿掉的順序、`required` 的兩個條件、開播後才錄、卡住丟錯、2 秒上限、封裝的 `guard` 與逾時、只錄 WebM），16 個抓到；存活的「說法不看清單」補了「清單寫能看、被拒 not supported」的測試後抓到。
- 全部 3,540 個通過、8 個略過（含下面 LM Studio 的修正）；tsc 沒有錯誤；git diff --check 沒有問題。
- 實測（開發版的內建瀏覽器，真的 Chromium 的 MediaRecorder）：用 canvas 做一支 4 秒的 WebM，錄 0.5–3 秒這一段 → 花 2.2 秒左右、錄出來的影片長 2.48 秒、解得出畫面（開播後才錄，時間對得上）。
- 使用者開了 LM Studio（看圖模型 deepseek-v4-pro-qwen3.5-9b，`/api/v0/models` 寫 `vlm`）：
  - 送圖 → 看得到（「紅色的正方形和藍色的圓形」）。
  - 送影片 → 400「Invalid 'content': 'content' objects must have a 'type' field that is either 'text' or 'image_url'.」：LM Studio 的 API 只收文字和圖。照外部複查後的規則，這句提到 image_url、沒說 not supported，結果**先拿掉圖**（被拒的其實是影片），也不記成不能看影片（每一輪都要先錄一段才被拒）。
  - 修：`cannotSee` 多一條：錯誤在說內容的類型（content／part … type、supported values）、而且沒有列出這一種（沒有 `video_url`）也算明確不收；`unknown part type`（vLLM 的說法）加進不支援的說法。拿掉的順序改成先拿掉錯誤明確說不收的那一種，沒說的先拿掉影片（原本「只說圖就先拿掉圖」會被 LM Studio 這句騙）。
  - 測試：LM Studio、vLLM 的說法 → 先拿掉影片、圖照送、記住不能直接看影片；列出的類型有 image_url、只有圖的請求被拒 → 不記。突變 7 個都抓到。
  - 實測（開發版的內建瀏覽器，直接用 `chatCompletion` 打使用者的 LM Studio）：圖＋影片 → 第一次被拒、拿掉影片重送，模型答對圖的內容；記成不能直接看影片、看圖照舊是不知道（照送）；再送一次 → 送出前就拿掉影片，只送一次。
- LM Studio 的純文字模型（qwen3-4b-instruct-2507，使用者同意測）：送圖 → 400「The provided messages contain images, but qwen3-4b-instruct-2507 does not support image inputs.」，照現在的規則是明確不支援。補進測試。實測（直接用 `chatCompletion`）：第一次帶圖被拒、拿掉重送，模型回「目前無法查看圖片，若你需要看圖協助，請改用能讀圖的模型」；記成不能看圖；再送一次 → 送出前就拿掉；`required` → 不送出、直接 `MediaRejectedError`「這個模型不能看圖」。

## 子 agent 複查第 3 輪（外部複查與 LM Studio 的修正）：同意提交（10 個 P3）→ 都修

確認：外部複查的 4 點與 LM Studio 的修正都對；`chatCompletion` 迴圈的選用參數重試照舊、次數上限夠用、驗證過 `choices` 才記；`required` 只有確定不能看才丟 `MediaRejectedError`；錄影的錯誤路徑都釋放資源；新測試確實抓得到舊問題。

1. **P3：5xx 說內容類型不收不算被拒**（舊版 llama.cpp 的 500「unsupported content[].type」）。修：5xx 也看 `PART_TYPE_WORDS`。
2. **P3：拿掉的順序**：圖太大、同時有影片時先拿掉影片（影片白白被拿掉、這一輪不再直接看影片）。修：三層：明確不收的那一種 → 錯誤只提到的那一種 → 影片。
3. **P3：先拿掉的那一種被當成確定不能看，但請求是拿掉另一種才通過。** 修：拿掉之後重送還是因為媒體被拒，上一次拿掉的那一種從 `confirmed` 拿掉。
4. **P3：`required` 沒有重送成功把關，列出內容類型那一條會誤判**（415「Content-Type must be application/json」、參數的「supported values are …」記成不能看圖）。修：`required` 用 `cannotSee(…, strict)`，只認「提到這一種＋說不支援」與 at most 0；`PART_TYPE_WORDS` 排除 Content-Type。
5. **P3：明確不收影片、卻沒被記住的說法**：OpenAI「Invalid value: 'video_url'. Supported values are: …」、vLLM「At most 0 video(s)」「The model is not multimodal」。修：只看 Supported values／either／one of 後面列的；`at most 0` 先判成不收；`not (a )?multi-?modal`。
6. **P3：`ffmpeg|ffprobe` 太寬**（ffmpeg 處理失敗也記到重開 App）。修：只認「找不到、沒裝」。真的錄影片段給裝好 FFmpeg 的 Unsloth 看，還要實測。
7. **P3：錯誤訊息裡的模型名稱**（名稱有 context、token、vision 這類字會誤判）。修：判斷前拿掉完整的模型名稱（前後不接英數字、連字號）。突變測試發現：測試的模型名稱「m」會把 image 的 m 也拿掉，所以要只拿掉完整的名稱。
8. **P3：視窗縮小很久、計時器被節流時，正常播完會判成卡住。** 修：播到哪裡也看 `timeupdate` 事件；時間到時先看是不是其實已經播完。
9. **P3：文件與註解**：`noteDropped` 的註解放錯位置；使用說明寫「換了模型要重開 App」，其實在設定換模型馬上生效，同一個名稱在服務那邊改好才要重開。修好。
10. **P3：測試缺口**：圖太大＋影片的順序、交叉確認、5xx＋內容類型、`required` 遇到無關的類型錯誤、先被拒參數再被拒圖、ffmpeg 處理失敗、模型名稱；等封裝的測試加上「按停止時已經在等 onstop」的斷言。都補了。
- 修測試時發現：假時鐘測試裡 spy 的 `setInterval`，`afterEach` 先恢復真時鐘再還原 spy 會把假的裝回去、讓後面的測試卡住；改成先還原 spy。
- 突變：新增 13 個，12 個直接抓到；存活的「模型名稱前面的邊界」補了「名稱剛好是某個字的一部分（age 和 image）」的測試後抓到。
- 全部 3,556 個通過、8 個略過；tsc 沒有錯誤；git diff --check 沒有問題。

## 子 agent 複查第 4 輪（第 3 輪的修正）：同意提交（4 個小 P3）→ 都修

確認：第 3 輪的 10 點都修對；`errorText` 的跳脫與邊界（Ollama、Hugging Face 這類含 / : 的名稱）、`lastStripped` 和選用參數重試交錯、三層順序與交叉確認對既有情境（LM Studio、Unsloth FFmpeg、llama.cpp mmproj、圖太大）、`timeupdate` 監聽的移除、文件都沒問題。

1. **P3：`at most 0` 會中「at most 0.5 MB」**（記成不能看圖）。修：`/\bat most 0(?![.,]?\d)/i`。
2. **P3：兩種各有原因被拒時，先拿掉的那一種的確認被刪掉**（例如影片沒裝 FFmpeg＋圖太大：影片沒被記住，下一輪多錄一段）。修：只有拿掉之後的錯誤和上一次一樣才刪；錯誤變了表示拿對了。
3. **P3：ffmpeg 的說法太窄**（「Could not find ffmpeg executable」「ffmpeg is not available」）。修：加上 not available、could not／cannot／can't find；錯誤只說 ffmpeg、ffprobe 也算影片（`KIND_WORDS`、`MEDIA_WORDS`）。
4. **P3：`noteDropped` 的註解**沒寫「圖只是服務沒有收時影片照舊」。修好。
- 測試：「at most 0.5 MB」只拿掉這一次；兩種各有原因被拒 → 記住不能看影片、圖只拿掉這一次；兩種 ffmpeg 說法 → 記住不能看影片。突變 5 個都抓到。
- 這 4 點的修正沒有再請子 agent 複查（都是小改、測試與突變都涵蓋）。

## 第二次外部複查（另一個 AI）：4 個修法都通過，1 個新 P2、1 個 P3 → 都修

確認：外部複查第一次的 4 點、LM Studio 的修正、子 agent 第 3、4 輪的修正都通過；「at most 0.5 MB」只影響這一次、兩種各有原因被拒會正確記住 FFmpeg 沒裝、錄影卡住與封裝取消都釋放資源；25 個變更檔沒有異常的控制字元。

1. **P2：一支影片的編碼被拒，App 停送同一個模型之後的所有影片。** 服務收 H.264 MP4、對 WebM 回「Unsupported video codec: VP8」：這句有 unsupported＋video，記成不能看影片，下一輪連相容的 MP4 都不送；圖的「Unsupported image MIME type」也一樣。修：`NOT_CAPABILITY_WORDS` 加上 codec、mime（這一段、這一張的問題，只拿掉這一次）。代價：真的不收 WebM 的服務，每一輪錄一段才被拒、改用截圖（不記）。
2. **P3：只錄到畫面時，工具還說「原片有聲音就有錄」。** 修：`recordClip` 回傳 `{ blob, audio }`；`videoViewer` 結果多 `clipAudio`，只錄到畫面時 notes 寫「這一段只錄到畫面，沒有錄到聲音」，這一段沒有字幕時改把聲音送語音辨識；`view_video` 的說明寫「只錄到畫面、沒有錄到聲音」。
- 測試：編碼被拒 → 只拿掉這一次、下一支 MP4 照送；「Unsupported image MIME type」加進只拿掉一次的清單；`recordClip` 的 `audio`（接上、接不上、逾時）；只錄到畫面 → 說明、沒有字幕時語音辨識、有字幕時不用；工具說明兩種說法。突變 8 個都抓到。
- 全部 3,563 個通過、8 個略過；tsc 沒有錯誤；git diff --check 沒有問題。

## 第三次外部複查（另一個 AI）：兩項修正都通過，1 個 P2、1 個 P3（新的語音辨識流程）→ 都修

確認：編碼、MIME 類型被拒後，下一輪相容的檔案照常送出；只錄到畫面的片段標示正確；錄影時按停止不會送出語音辨識。

1. **P2：錄影時關掉影片的語音辨識，聲音還是會送出。** `videoAsr(a)` 在開始看影片時就決定了；錄影最多一分鐘，期間關掉「沒有字幕時用語音辨識」並儲存，只錄到畫面又沒有字幕時，照樣把 WAV 送到語音辨識服務。修：`transcribeWav` 多一個 `videoAsr` 選項，每一次實際送出（包括逾時重送、主 API 的 429／5xx 重試）前照 `currentVoiceSettings()` 確認：關掉了、或用上面的 AI 服務時改成免費模式，就丟出 `VIDEO_ASR_OFF`、不送（`transcribeSegment` 寫進說明）。和語音輸入「錄音中改成瀏覽器內建就不送」是同一個做法。
2. **P3：補做語音辨識時取不出聲音，已經錄好的影片也丟了。** `segmentWav` 丟出的錯誤（例如沒有 Web Audio）一路傳到 `view_video`。修：`transcribeSegment` 接住取聲音的錯誤，說明原因、照樣回傳影片或截圖；按了停止才停下。截圖的路線原本也有同樣的問題，一起修好。
- 測試：錄影時關掉影片語音辨識 → 不送出；上面的 AI 服務改成免費模式 → 不送出，自訂的服務照送；取不出聲音 → 錄好的影片、截圖都保留並說明，語音辨識沒有送；取聲音時按停止 → AbortError。突變 6 個都抓到。
- 全部 3,566 個通過、8 個略過；tsc 沒有錯誤；git diff --check 沒有問題。

## 第四次外部複查（另一個 AI）：兩項修正都通過重驗、可以提交（2 個 P3）→ 都修

確認：錄影時關掉影片語音辨識，還沒送出的聲音會擋下、送出過的不再重送；Web Audio 初始化失敗時，錄好的片段與截圖都保留。

1. **P3：重送前才擋下時，說明寫「這一段的聲音沒有送出」，其實第一次已經送了**（逾時、429 都重現）。修：`VIDEO_ASR_OFF` 改成「因為設定變更，已停止這一段的語音辨識」，第一次送出前、重送前都說得通。測試：第一次送出（429）後才關掉 → 不再重送、說明是新的說法。
2. **P3：查不到原檔大小時，已取得的畫面還是丟了。** 修：查檔案大小也放進取聲音的錯誤處理裡（`transcribeSegment` 的 try）。測試：查不到檔案大小 → 錄好的影片、截圖都保留並說明，語音辨識沒有送。
- 突變 2 個都抓到。全部 3,568 個通過、8 個略過；tsc 沒有錯誤；git diff --check 沒有問題。

## 第五次外部複查（另一個 AI）：同意提交，沒有新問題

兩個 P3 都通過重驗：模擬逾時、429 之後關掉影片語音辨識，服務只收到第一次請求，說明寫已停止；查不到原檔大小、讀不到原檔時，錄好的片段與截圖都保留並說明原因；按停止時沒有上傳聲音。全套 3,568 個通過、8 個略過，型別、空白、控制字元檢查通過。正式安裝版的錄影、裝好 FFmpeg 的 Unsloth 還要實測。

## 實測

- 開發版（內建瀏覽器），假的服務（`/models` 回 404、請求有圖就回 400）：
  - 白板放一張圖再問 → 第一個請求帶圖被拒、第二個不帶圖成功；步驟紀錄「這個模型不能看圖，圖沒有附上」。
  - 「直接看影片」：對話附一支 15 秒的 WebM（瀏覽器錄的，沒有長度資訊）請 AI 看 0–10 秒 → 步驟紀錄「正在錄下影片 0:00–0:10（約 10 秒）」，約 10 秒後送出 `data:video/webm`（base64 約 71 KB），工具結果「附上的影片是錄下來的 0:00–0:10 這一段」。實測時發現步驟摘要寫「整支影片」，改成「錄下的影片」並補測試。
  - 測完把開發版的設定還原（預設模型、影片改回截圖）。
- 使用者的 Unsloth Studio（`unsloth/Qwen4-35B-A3B-GGUF`）：
  - 圖：看得到（見上）。
  - 影片：用 ffmpeg 做一段和錄影同格式的 WebM（640×360、每秒 2 格、VP8＋Opus）送出 → 400：服務那台電腦沒有 FFmpeg（llama-server 解影片要用），正好走「被拒時拿掉影片、改用截圖」的退路。要直接看影片，服務那台電腦要裝 FFmpeg、重開 Unsloth。
- OpenRouter 的 Gemini（使用者給的金鑰，只用在本機送出的測試請求，沒有寫進檔案、沒有填進 App；請求格式和 App 一樣：`video_url` 加 base64 的 data URL）：
  - 整支 MP4（5 秒、testsrc2 圖樣＋440 Hz 嗶聲）：gemini-3.1-flash-lite、gemini-3.5-flash-lite、gemini-3-flash-preview 都收（畫面 315 token、聲音 125 token，一次約 0.0002–0.0004 美元），說得出彩色條紋、跳動的計時數字、持續的嗶聲。
  - App 真的錄下的片段：開發版用 `recordClip` 從一支有聲音的 WebM（白底大字「第 n 秒」、移動的紅色方塊、440 Hz）錄 1–5 秒 → 21 KB、VP8＋Opus、**沒有長度資訊**（ffprobe 的 duration 是 N/A），本機解開是 4.05 秒、第一格「第 1 秒」、最後一格「第 4 秒」。gemini-3.1-flash-lite、gemini-3-flash-preview 都收（畫面 252 token＝4 格、聲音 100 token），說得出白底、秒數、往右移的紅色方塊、嗶聲（錄影的聲音路線有效）。問開頭、結尾寫第幾秒 → 「第 1 秒到第 3 秒、約 3 秒」：Gemini 每秒取 1 格（0、1、2、3 秒），片段的第 3 秒是原片 3.999 秒、畫面還是「第 3 秒」，不是錄錯。沒有長度資訊不影響。
  - 使用者的帳號開了零資料保留（ZDR）：gemini-2.5-flash-lite 純文字、圖、影片都回 404（隱私設定擋下），App 照原本顯示隱私設定的說明，和影片無關。
- 沒有實測：正式安裝檔（WebView2 的 MediaRecorder、asset 協定的影片錄影）；Unsloth Studio 裝好 FFmpeg 之後收不收錄下的片段。
