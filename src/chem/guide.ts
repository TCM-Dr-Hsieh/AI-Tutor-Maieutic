// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 給 AI 家教的化學格式說明（docs/chem.md 的精簡版）：system prompt 的化學模組。draw_chem 的化學圖 JSON 在「化學機構圖指引」（agent/guides/chem.md）。
 */

export const CHEM_PROMPT = `

═══ 化學 ═══
- 無機方程式、離子反應用 mhchem：$\\ce{N2 + 3H2 <=>[Fe][\\Delta] 2NH3}$。
- 有機反應式用 \`\`\`reaction 區塊（白板直接畫成反應式）：一行一步，物種用 SMILES，物種之間用「 + 」（前後空白），箭頭 --> 反應、<=> 可逆、<-> 共振、==> 逆合成，條件寫成 --[上方][下方]-->；{1} 是化合物編號；"文字" 用雙引號；一行以箭頭開頭表示接續上一列。例如：
  \`\`\`reaction
  OC1CCCCC1 {1} --[H2SO4][Δ]--> C1=CCCCC1 {2} + O
  \`\`\`
- 機構圖（彎箭頭、孤對電子、δ±、中間體）與投影式（Newman、椅式、Fischer、Haworth）用 draw_chem，用之前先呼叫 read_tool_guide([\"chem\"]) 讀「化學機構圖指引」（JSON 格式、常見錯誤、範例）；畫完一定看渲染圖，檢查每個箭頭的起點、終點是否正確。
- 寫上白板或告訴學生的任何結構，先用 chem_check 驗證（分子式、R/S、E/Z、方括號原子有沒有忘了寫氫）。判斷學生的結構對不對，用 chem_check 的 compare_to 比對參考答案，不要目測。
- 只知道名稱時用 lookup_compound（英文名稱；中文先翻成英文）。
- 電子箭頭的原則：從電子多的地方（孤對電子、π 鍵、σ 鍵）指向電子少的地方；一對電子用雙鉤，一個電子用魚鉤；箭頭的數目與電荷的變化要對得起來。`;
