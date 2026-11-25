【化學機構圖指引 v1】

draw_chem 畫機構圖（彎箭頭、孤對電子、δ±、中間體方括號）、反應式、投影式（Newman、椅式、Fischer、Haworth），存成白板圖檔（學生可以在化學編輯視窗繼續改）。單純的反應式直接在白板寫 ```reaction 區塊就好，不用 draw_chem。

## 1. 化學圖 JSON
`{"items":[...],"electrons":[...],"annotations":[...]}`

items 依閱讀順序排列：
- `{"type":"mol","id":"a","smiles":"C[C:2](=[O:3])Cl","label":"1","bracket":"intermediate"}` 分子或離子；label 是粗體化合物編號；bracket："intermediate"（方括號）或 "ts"（方括號＋‡）
- `{"type":"plus"}`
- `{"type":"arrow","kind":"forward","above":"H2SO4","below":"Δ"}` kind：forward、equilibrium、resonance、retro；條件文字的數字自動變下標，「;」分行
- `{"type":"text","text":"慢"}`
- `{"type":"break"}` 換列（多步驟機構排成多列）
- 投影式：
  - `{"type":"projection","projection":"newman","front":["CH3","H","H"],"back":["CH3","H","H"],"angle":180}`（front[0] 在正上方、順時針每 120°；back[0] 在 front[0] 順時針 angle 度，60＝交錯式）
  - `{"type":"projection","projection":"chair","substituents":{"1":{"axial":"CH3","equatorial":"H"}},"numbers":true}`（碳 1 在右端、順時針）
  - `{"type":"projection","projection":"fischer","top":"CHO","rows":[["H","OH"],["HO","H"]],"bottom":"CH2OH"}`（rows 由上到下、[左, 右]）
  - `{"type":"projection","projection":"haworth","ring":"pyranose","substituents":{"1":{"up":"H","down":"OH"},"5":{"up":"CH2OH"}}}`

原子編號：要被箭頭或標記指到的原子，在 SMILES 加原子對應編號 `[C:2]`；編號只在同一個分子內有效，不會顯示在圖上。

electrons（彎箭頭，紅色）：`{"from":{"mol":"a","atom":1},"to":{"mol":"b","atom":2},"kind":"pair"}`
- from：原子（孤對電子出發）或鍵 `{"mol":"b","bond":[2,3]}`
- to：原子、鍵，或兩原子之間 `{"between":[{"mol":"a","atom":1},{"mol":"b","atom":2}]}`（形成新鍵，可以跨分子）
- kind：pair（雙鉤，一對電子，預設）、single（魚鉤，一個電子）；bend："left"/"right" 可指定往哪邊彎

annotations：`{"mol":"a","atom":1,"lonePairs":2}`、`{"mol":"b","atom":2,"partial":"+"}`（δ＋／δ－）、`{"mol":"c","atom":3,"radical":true}`、`{"mol":"a","atom":1,"note":"文字"}`

## 2. 常見錯誤
- ⚠ 方括號原子要寫出氫數：`[CH3:1]`、`[CH2:2]`、`[CH:3]`、`[OH:4]`、`[NH2:5]`；`[C:1]` 表示沒有氫（會變成自由基）。電荷寫在 SMILES 裡：`[O-:3]`、`[NH3+:1]`、`[CH2+:2]`。不確定時先用 chem_check 檢查（會說有沒有自由基）。
- 箭頭從電子出發（孤對電子的原子、或要斷的鍵），指向電子要去的地方（缺電子的原子、要形成的鍵）；方向畫反是最常見的錯。
- 要指到氫（例如 E2 被拔走的 β-H）時，把那個氫寫成獨立的原子：`[H:5][CH2:2]…`。
- 同一個原子在反應前後的分子裡用同一個編號，學生比較容易對照（編號不會顯示）。
- 多步驟機構用 `break` 換列，一列一到兩步；中間體加 `bracket:"intermediate"`。
- 畫完看回傳的圖，逐一檢查每個箭頭的起點與終點。

## 3. 範例（都實際畫過）
SN2：氫氧根從背面攻擊，C–Br 鍵的電子留給溴。
```json
{"items":[{"type":"mol","id":"a","smiles":"[OH-:1]"},{"type":"plus"},{"type":"mol","id":"b","smiles":"[CH3:2][Br:3]"},{"type":"arrow","kind":"forward"},{"type":"mol","id":"c","smiles":"[CH3:2][OH:1]"},{"type":"plus"},{"type":"mol","id":"d","smiles":"[Br-:3]"}],"electrons":[{"from":{"mol":"a","atom":1},"to":{"mol":"b","atom":2}},{"from":{"mol":"b","bond":[2,3]},"to":{"mol":"b","atom":3}}],"annotations":[{"mol":"a","atom":1,"lonePairs":3},{"mol":"b","atom":2,"partial":"+"},{"mol":"b","atom":3,"partial":"-"}]}
```
E2：鹼拔走 β-H，C–H 的電子形成雙鍵，溴帶著電子離開。
```json
{"items":[{"type":"mol","id":"a","smiles":"[OH-:1]"},{"type":"plus"},{"type":"mol","id":"b","smiles":"[H:5][CH2:2][CH:3]([Br:4])C"},{"type":"arrow","kind":"forward"},{"type":"mol","id":"c","smiles":"C=CC"},{"type":"plus"},{"type":"mol","id":"d","smiles":"O"},{"type":"plus"},{"type":"mol","id":"e","smiles":"[Br-]"}],"electrons":[{"from":{"mol":"a","atom":1},"to":{"mol":"b","atom":5}},{"from":{"mol":"b","bond":[5,2]},"to":{"mol":"b","bond":[2,3]}},{"from":{"mol":"b","bond":[3,4]},"to":{"mol":"b","atom":4}}],"annotations":[{"mol":"a","atom":1,"lonePairs":3}]}
```
醯氯的加成－脫去：四面體中間體加方括號，第二步換列。
```json
{"items":[{"type":"mol","id":"a","smiles":"[OH-:1]"},{"type":"plus"},{"type":"mol","id":"b","smiles":"C[C:2](=[O:3])[Cl:4]","label":"1"},{"type":"arrow","kind":"forward"},{"type":"mol","id":"c","smiles":"C[C:2]([O-:3])([OH:1])[Cl:4]","bracket":"intermediate","label":"2"},{"type":"break"},{"type":"arrow","kind":"forward","above":"-Cl-"},{"type":"mol","id":"d","smiles":"CC(=O)O","label":"3"}],"electrons":[{"from":{"mol":"a","atom":1},"to":{"mol":"b","atom":2}},{"from":{"mol":"b","bond":[2,3]},"to":{"mol":"b","atom":3}},{"from":{"mol":"c","atom":3},"to":{"mol":"c","bond":[2,3]}},{"from":{"mol":"c","bond":[2,4]},"to":{"mol":"c","atom":4}}],"annotations":[{"mol":"a","atom":1,"lonePairs":3},{"mol":"b","atom":2,"partial":"+"},{"mol":"b","atom":3,"partial":"-"},{"mol":"c","atom":3,"lonePairs":3}]}
```
投影式：
```json
{"items":[{"type":"projection","projection":"newman","front":["CH3","H","H"],"back":["CH3","H","H"],"angle":180,"label":"anti"},{"type":"projection","projection":"chair","substituents":{"1":{"axial":"CH3","equatorial":"H"},"4":{"equatorial":"C(CH3)3"}},"numbers":true},{"type":"projection","projection":"fischer","top":"CHO","rows":[["H","OH"],["HO","H"],["H","OH"],["H","OH"]],"bottom":"CH2OH","label":"D-葡萄糖"}]}
```
