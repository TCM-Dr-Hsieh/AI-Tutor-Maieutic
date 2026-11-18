# 化學格式（反應式、機構圖、結構答案）

AI-Tutor-Maieutic 的化學內容都存成**文字**：可以比較差異，AI 可以直接讀寫，App 與 ai-tutor-skill 用同一套規則畫成圖。本文件是格式的唯一依據（MIT 授權，與學習包格式相同）。

| 格式 | 用在哪裡 | 誰會寫 |
|---|---|---|
| ```` ```reaction ```` 區塊 | 白板、講義（`lecture.md`）、題目 | 學生、AI 家教、ai-tutor-skill |
| 化學圖 JSON | 白板上的化學圖檔（`figures/*.svg` 內嵌）、AI 的 `draw_chem` 工具、skill 的 `render_chem.py` | 化學編輯視窗、AI 家教、ai-tutor-skill |
| `answerSmiles` | 題目的 `answer.md` | ai-tutor-skill |

化學方程式（無機、離子反應）仍用 mhchem：`$\ce{N2 + 3H2 <=>[Fe][\Delta] 2NH3}$`。

---

## 1. ```` ```reaction ```` 區塊

````
```reaction
# 環己醇脫水，再加溴
OC1CCCCC1 {1} --[H2SO4][Δ]--> C1=CCCCC1 {2} + O
C1=CCCCC1 --[Br2][CCl4]--> BrC1CCCCC1Br {3}
--[NaOH; EtOH][Δ]--> C1=CC=CCC1
```
````

- **每一行畫成一列**：一個步驟，或連續多步（`A --> B --> C`）。空行略過；`#` 開頭的行是註解。
- **一行以箭頭開頭**：接續上一行最後的物種，新的一列從箭頭開始畫（課本常見的換行排版）。
- **物種**之間用 ` + `（前後要有空白）分隔。物種可以是：
  - SMILES：`CC(=O)O`、`[O-]C(=O)C`、`C/C=C/C`、`C[C@H](N)C(=O)O`
  - 文字：`"heat"`、`"crude product"`（用雙引號；顯示原文，不轉成結構）
  - 前面可以加係數：`2 O`
  - 後面可以加化合物編號：`CCO {1}`、`CCO {2a}`（粗體顯示在結構下方）
- **箭頭**：

| 寫法 | 意思 | 可以加條件 |
|---|---|---|
| `-->` | 反應 | ✓ `--[上方][下方]-->` |
| `<=>` | 可逆平衡 | ✓ `<=[上方][下方]=>` |
| `<->` | 共振 | |
| `==>` | 逆合成分析 | |

- **條件文字**（箭頭上方、下方）：
  - 數字接在元素符號或 `)` 後面變下標（`H2SO4` → H₂SO₄、`(CH3)2CO`）；結尾的 `+`、`-` 變上標（`H+` → H⁺、`OH-` → OH⁻）。
  - `;` 分成多行，例如 `--[1) O3; 2) Zn, H2O]-->`。
  - 只寫下方時，上方留空：`--[][Δ]-->`。
- 名稱不會自動轉成結構（畫圖不需要連網，結果固定）。要從名稱得到結構，用化學編輯視窗的「名稱查詢」或 AI 的 `lookup_compound`，再把 SMILES 寫進來。
- 畫不出來的 SMILES 會標成紅色錯誤，其他部分照畫。

---

## 2. 化學圖 JSON

機構圖、反應式、投影式都用這個格式。白板上的化學圖檔（`origin: "chem"`）把它嵌在 SVG 的 metadata 裡，可以重新開啟編輯；AI 用 `draw_chem` 工具送出同樣的 JSON。

```json
{
  "items": [
    { "type": "mol", "id": "a", "smiles": "[OH-:1]" },
    { "type": "plus" },
    { "type": "mol", "id": "b", "smiles": "C[C:2](=[O:3])Cl", "label": "1" },
    { "type": "arrow", "kind": "forward" },
    { "type": "mol", "id": "c", "smiles": "C[C:2]([O-:3])([OH:1])Cl", "bracket": "intermediate", "label": "2" },
    { "type": "break" },
    { "type": "arrow", "kind": "forward", "above": "-Cl-" },
    { "type": "mol", "id": "d", "smiles": "C[C:2](=[O:3])[OH:1]", "label": "3" }
  ],
  "electrons": [
    { "from": { "mol": "a", "atom": 1 }, "to": { "mol": "b", "atom": 2 } },
    { "from": { "mol": "b", "bond": [2, 3] }, "to": { "mol": "b", "atom": 3 } }
  ],
  "annotations": [
    { "mol": "a", "atom": 1, "lonePairs": 3 },
    { "mol": "b", "atom": 2, "partial": "+" },
    { "mol": "b", "atom": 3, "partial": "-" }
  ],
  "caption": "醯氯的加成－脫去機構"
}
```

### 2.1 `items`：依閱讀順序排列

| `type` | 欄位 | 說明 |
|---|---|---|
| `mol` | `id`（必填，同一張圖內不重複）、`smiles` 或 `molfile`、`label`、`bracket` | 一個分子或離子。`label` 是化合物編號；`bracket`：`"intermediate"`（方括號）或 `"ts"`（方括號＋‡） |
| `plus` | | 加號 |
| `arrow` | `kind`、`above`、`below` | `kind`：`forward`（預設）、`equilibrium`、`resonance`、`retro`；條件文字規則同 §1 |
| `text` | `text` | 一段文字（例如「慢」「快」「速率決定步驟」） |
| `projection` | `projection` 與各自的欄位（§2.4）、`label` | Newman、椅式、Fischer、Haworth 投影式 |
| `break` | | 換列 |

- 一列太長時自動換列；需要固定排版時用 `break`。
- 同一列的項目垂直置中。

### 2.2 原子編號

電子箭頭與標註用「原子編號」指定原子：

- `smiles`：**原子對應編號**，也就是 `[C:2]` 的 `2`。只有要被指到的原子需要編號；編號不會顯示在圖上。
- `molfile`：第幾個原子（1 起算，即 molfile 原子區塊的順序）。化學編輯視窗存的分子用這種方式。

鍵用兩個原子編號表示：`"bond": [2, 3]`。

### 2.3 `electrons`：電子箭頭（彎箭頭）

| 欄位 | 說明 |
|---|---|
| `from` | `{ "mol", "atom" }`：從原子（孤對電子）出發；`{ "mol", "bond": [a, b] }`：從鍵出發 |
| `to` | `{ "mol", "atom" }`：指向原子；`{ "mol", "bond": [a, b] }`：指向鍵；`{ "between": [{ "mol", "atom" }, { "mol", "atom" }] }`：指向兩個原子之間（形成新鍵，可以跨分子） |
| `kind` | `pair`（預設，雙鉤：一對電子）、`single`（魚鉤：一個電子） |
| `bend` | `left`、`right`（選填，箭頭往哪一邊彎；預設自動） |
| `color` | 預設紅色 `#d22` |

### 2.4 `annotations`：原子旁的標記

`{ "mol", "atom", ... }` 加上其中一項或多項：

| 欄位 | 呈現 |
|---|---|
| `lonePairs`: 1～3 | 孤對電子（成對的點） |
| `partial`: `"+"` 或 `"-"` | δ＋、δ－ |
| `radical`: true | 自由基（單一個點） |
| `note`: 文字 | 原子旁的小字 |

形式電荷寫在 SMILES 裡（`[O-]`、`[NH4+]`），由 RDKit 畫出。

### 2.5 投影式

文字裡的數字一樣會變下標（`CH2OH` → CH₂OH）。

**Newman**：沿著一根 C–C 鍵看過去。

```json
{ "type": "projection", "projection": "newman", "front": ["CH3", "H", "H"], "back": ["CH3", "H", "H"], "angle": 180 }
```

`front[0]` 在正上方，其餘依順時針每 120° 一個；`back[0]` 在 `front[0]` 順時針轉 `angle` 度的位置（預設 60＝交錯式；0＝重疊式，畫成略微錯開）。

**椅式**：

```json
{ "type": "projection", "projection": "chair", "substituents": { "1": { "axial": "CH3", "equatorial": "H" }, "4": { "equatorial": "C(CH3)3" } }, "numbers": true }
```

碳 1～6 依圖上位置編號（碳 1 在右端，依順時針），`numbers` 為 true 時在環上標出編號。沒有寫的位置不畫取代基。

**Fischer**：

```json
{ "type": "projection", "projection": "fischer", "top": "CHO", "rows": [["H", "OH"], ["HO", "H"], ["H", "OH"], ["H", "OH"]], "bottom": "CH2OH" }
```

`rows` 由上到下，每一列是 `[左, 右]`。

**Haworth**：

```json
{ "type": "projection", "projection": "haworth", "ring": "pyranose", "substituents": { "1": { "up": "H", "down": "OH" }, "5": { "up": "CH2OH", "down": "H" } } }
```

`ring`：`pyranose`（六員環）或 `furanose`（五員環）。環上的氧在右後方，碳 1 在右端，依順時針編號。

### 2.6 學生的結構與答案

- 化學編輯視窗存的分子用 `molfile`（保留學生畫的座標）。
- 評分時「學生畫的結構」= 學生自己畫的化學圖檔裡的分子，以及學生自己寫的 ```` ```smiles ````、```` ```reaction ```` 區塊裡的 SMILES（AI 寫的不算）。

---

## 3. 結構答案：`answerSmiles`

題目的 `answer.md` front matter 可以加 `answerSmiles`：

```yaml
answer: "環己烯"
answerSmiles: "C1=CCCCC1"
```

```yaml
answer: "1-溴丙烷與 2-溴丙烷"
answerSmiles: ["CCCBr", "CC(Br)C"]
```

- 字串或字串陣列；**陣列表示每一個都要畫出來**（例如兩個產物）。
- 所有參考答案（含一項裡用 `.` 分開的成分）一起配對：每個參考成分要配到學生畫的「不同」成分，學生的同一個成分不能重複使用（兩個 `[Cl-]` 要畫兩個）。配對用二分圖最大配對，結果不受學生畫的順序影響（例如沒標立體的答案與標了立體的答案同時存在時，沒標的不會搶走標了的唯一能配的成分）。
- 比對是正規化後的「同一分子」：寫法不同但結構相同（`OCC` 與 `CCO`）算相同。
- 參考答案有標立體化學（`@`、`/`、`\`）才比對立體；沒有標就不比對立體。
- 評分時用「學生最後畫的結構」比對：全部相同 →「答案」至少 2 分（是否 3 分由評分員依檢查與完整度判斷）；有不同 → 最多 1 分。白板上沒有學生畫的結構時（例如只寫了名稱），不套用這條規則，由評分員判斷。
- 化學圖與反應式取「最後一個箭頭之後」的分子（最終產物）比對；沒有箭頭時取全部。係數算成那麼多個：`2 [Cl-]` 和 `[Cl-] + [Cl-]` 一樣（最多算到 20 個）。
- 格式檢查（`validate_pack.py`、App 匯入時）確認 `answerSmiles` 是非空字串或字串陣列、```` ```reaction ```` 區塊的語法正確；SMILES 是否畫得出來由 skill 的 `check_chem.py`（RDKit）檢查。
