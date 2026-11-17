/**
 * 給 AI 家教的化學格式說明（docs/chem.md 的精簡版）：draw_chem 的工具說明與 system prompt 的化學模組。
 */

export const CHEM_JSON_GUIDE = `化學圖 JSON：{"items":[...],"electrons":[...],"annotations":[...]}
items 依閱讀順序排列：
- {"type":"mol","id":"a","smiles":"C[C:2](=[O:3])Cl","label":"1","bracket":"intermediate"} 分子或離子；label 是粗體化合物編號；bracket："intermediate"（方括號）或 "ts"（方括號＋‡）
- {"type":"plus"}
- {"type":"arrow","kind":"forward","above":"H2SO4","below":"Δ"} kind：forward、equilibrium、resonance、retro；條件文字的數字自動變下標，「;」分行
- {"type":"text","text":"慢"}
- {"type":"break"} 換列（多步驟機構排成多列）
- 投影式：{"type":"projection","projection":"newman","front":["CH3","H","H"],"back":["CH3","H","H"],"angle":180}（front[0] 在正上方、順時針每 120°；back[0] 在 front[0] 順時針 angle 度，60＝交錯式）
  {"type":"projection","projection":"chair","substituents":{"1":{"axial":"CH3","equatorial":"H"}},"numbers":true}（碳 1 在右端、順時針）
  {"type":"projection","projection":"fischer","top":"CHO","rows":[["H","OH"],["HO","H"]],"bottom":"CH2OH"}（rows 由上到下、[左, 右]）
  {"type":"projection","projection":"haworth","ring":"pyranose","substituents":{"1":{"up":"H","down":"OH"},"5":{"up":"CH2OH"}}}
原子編號：要被箭頭或標記指到的原子，在 SMILES 加原子對應編號 [C:2]；編號只在同一個分子內有效，不會顯示在圖上。
⚠ 方括號原子要寫出氫數：[CH3:1]、[CH2:2]、[CH:3]、[OH:4]、[NH2:5]；[C:1] 表示沒有氫（會變成自由基）。電荷寫在 SMILES 裡：[O-:3]、[NH3+:1]、[CH2+:2]。
electrons（彎箭頭，紅色）：{"from":{"mol":"a","atom":1},"to":{"mol":"b","atom":2},"kind":"pair"}
- from：原子（孤對電子出發）或鍵 {"mol":"b","bond":[2,3]}
- to：原子、鍵，或兩原子之間 {"between":[{"mol":"a","atom":1},{"mol":"b","atom":2}]}（形成新鍵，可以跨分子）
- kind：pair（雙鉤，一對電子，預設）、single（魚鉤，一個電子）；bend："left"/"right" 可指定往哪邊彎
annotations：{"mol":"a","atom":1,"lonePairs":2}、{"mol":"b","atom":2,"partial":"+"}（δ＋/δ－）、{"mol":"c","atom":3,"radical":true}、{"mol":"a","atom":1,"note":"文字"}`;

export const CHEM_PROMPT = `

═══ 化學 ═══
- 無機方程式、離子反應用 mhchem：$\\ce{N2 + 3H2 <=>[Fe][\\Delta] 2NH3}$。
- 有機反應式用 \`\`\`reaction 區塊（白板直接畫成反應式）：一行一步，物種用 SMILES，物種之間用「 + 」（前後空白），箭頭 --> 反應、<=> 可逆、<-> 共振、==> 逆合成，條件寫成 --[上方][下方]-->；{1} 是化合物編號；"文字" 用雙引號；一行以箭頭開頭表示接續上一列。例如：
  \`\`\`reaction
  OC1CCCCC1 {1} --[H2SO4][Δ]--> C1=CCCCC1 {2} + O
  \`\`\`
- 機構圖（彎箭頭、孤對電子、δ±、中間體）與投影式（Newman、椅式、Fischer、Haworth）用 draw_chem；畫完一定看渲染圖，檢查每個箭頭的起點、終點是否正確。
- 寫上白板或告訴學生的任何結構，先用 chem_check 驗證（分子式、R/S、E/Z、方括號原子有沒有忘了寫氫）。判斷學生的結構對不對，用 chem_check 的 compare_to 比對參考答案，不要目測。
- 只知道名稱時用 lookup_compound（英文名稱；中文先翻成英文）。
- 電子箭頭的原則：從電子多的地方（孤對電子、π 鍵、σ 鍵）指向電子少的地方；一對電子用雙鉤，一個電子用魚鉤；箭頭的數目與電荷的變化要對得起來。`;
