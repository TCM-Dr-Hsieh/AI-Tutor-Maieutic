// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 家教的化學工具（SPEC §9.1.4、§9.1.6）：draw_chem、chem_check、lookup_compound。
 */
import { describeSmiles, sameMolecule, splitComponents, type MolCheck } from "../chem/engine";
import type { CompoundHit } from "../chem/pubchem";
import { renderChem } from "../chem/render";
import { checkSpec, specMolecules } from "../chem/spec";
import { newFigurePath, readFigureMeta, wrapFigure } from "../figure/svgFile";
import type { ToolDef } from "./openrouter";
import { LATEST_BOARD_NOTE, placeFigure, type AgentMode, type ToolOutcome, type WhiteboardHost } from "./tools";

export const CHEM_TOOL_DEFS: Record<string, ToolDef> = {
  draw_chem: {
    type: "function",
    function: {
      name: "draw_chem",
      description:
        "畫化學圖：機構圖（彎箭頭、孤對電子、δ±、中間體方括號）、反應式、投影式（Newman、椅式、Fischer、Haworth），存成白板圖檔（可在化學編輯視窗繼續修改）。單純的反應式直接在白板寫 ```reaction 區塊。用之前先呼叫 read_tool_guide([\"chem\"]) 讀「化學機構圖指引」（化學圖 JSON 的格式、常見錯誤、範例；沒讀過時會先回傳指引、這次不畫）。完成後你會收到渲染圖，請檢查每個箭頭的起點與終點。",
      parameters: {
        type: "object",
        properties: {
          chem: {
            type: "object",
            description: "化學圖 JSON：{items, electrons?, annotations?}",
            properties: {
              items: { type: "array", items: { type: "object" } },
              electrons: { type: "array", items: { type: "object" } },
              annotations: { type: "array", items: { type: "object" } },
            },
            required: ["items"],
          },
          caption: { type: "string", description: "簡短圖說（15 字以內）" },
          insert_before_line: { type: "integer", description: "插在白板第幾行之前（原始行號；文末用 總行數+1）。不填就只建立圖檔。" },
          replace_path: { type: "string", description: "取代白板上既有的某張圖（填它的路徑）。" },
        },
        required: ["chem", "caption"],
      },
    },
  },
  chem_check: {
    type: "function",
    function: {
      name: "chem_check",
      description:
        "檢查結構（RDKit）：SMILES 是否合法、正規化 SMILES、分子式、分子量、不飽和度、R/S、E/Z、未指定的立體中心、有沒有自由基（常見原因：方括號原子忘了寫氫）。寫上白板或告訴學生任何結構之前先檢查。compare_to：判斷每個結構是否與這個 SMILES 為同一分子（例如參考答案；有標立體化學才比對立體）。figure：檢查白板上某張化學圖裡的所有分子。",
      parameters: {
        type: "object",
        properties: {
          smiles: { type: "array", items: { type: "string" }, description: "要檢查的 SMILES（可以多個）" },
          figure: { type: "string", description: "白板上的化學圖檔路徑（figures/xxx.svg）" },
          compare_to: { type: "string", description: "比對用的 SMILES" },
        },
      },
    },
  },
  lookup_compound: {
    type: "function",
    function: {
      name: "lookup_compound",
      description: "用英文名稱查化合物結構（PubChem，需要連網）。中文名稱先翻成英文（乙醇 → ethanol、乙酸乙酯 → ethyl acetate）。回傳 SMILES、分子式、IUPAC 名稱、分子量。",
      parameters: {
        type: "object",
        properties: { name: { type: "string", description: "英文化合物名稱" } },
        required: ["name"],
      },
    },
  },
};

function describeLine(label: string, c: MolCheck): string {
  if (!c.ok) return `${label}：✗ ${c.error}`;
  const parts = [`正規化 ${c.canonical}`, c.formula, `分子量 ${c.mw}`, `不飽和度 ${c.unsaturation}`];
  if (c.cip.length) parts.push(`R/S：${c.cip.map((x) => `原子${x.map ? ` :${x.map}` : ` #${x.atom + 1}`} ${x.label}`).join("、")}`);
  if (c.cipBonds.length) parts.push(`E/Z：${c.cipBonds.map((b) => `原子 #${b.a + 1}–#${b.b + 1} ${b.label}`).join("、")}`);
  if (c.unspecifiedStereocenters) parts.push(`未指定立體的中心 ${c.unspecifiedStereocenters} 個`);
  let line = `${label}：${parts.join("｜")}`;
  if (c.radicals.length) {
    line += `\n  ⚠ 有未成對電子：${c.radicals.map((r) => `${r.symbol}${r.map ? ` :${r.map}` : ` #${r.atom + 1}`}（${r.electrons} 個）`).join("、")}。如果不是自由基，表示方括號原子忘了寫氫（例如 [C:1] 應寫成 [CH3:1]、[CH2:1]）。`;
  }
  return line;
}

export async function chemCheck(args: Record<string, unknown>, host: WhiteboardHost): Promise<ToolOutcome> {
  const items: Array<{ label: string; input: string }> = [];
  const raw = args.smiles;
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : [];
  list.forEach((s, i) => items.push({ label: `${i + 1}. ${s}`, input: s }));
  if (typeof args.figure === "string" && args.figure) {
    const svg = host.getFigure(args.figure);
    const meta = svg ? readFigureMeta(svg) : null;
    if (!meta || meta.origin !== "chem" || !meta.chem) return { ok: false, content: `錯誤：${args.figure} 不是化學圖`, summary: "化學檢查失敗" };
    specMolecules(meta.chem).forEach((m, i) => items.push({ label: `圖中分子 ${i + 1}${m.includes("\n") ? "（學生畫的）" : `（${m}）`}`, input: m }));
  }
  if (!items.length) return { ok: false, content: "錯誤：請給 smiles 或 figure", summary: "化學檢查失敗" };
  const compare = typeof args.compare_to === "string" && args.compare_to.trim() ? args.compare_to.trim() : null;
  const lines: string[] = [];
  for (const it of items.slice(0, 20)) {
    const c = await describeSmiles(it.input);
    let line = describeLine(it.label, c);
    if (compare && c.ok) {
      const same = await sameMolecule(compare, it.input);
      const parts = splitComponents(it.input);
      let partHit = false;
      if (!same && parts.length > 1) for (const p of parts) if (await sameMolecule(compare, p)) partHit = true;
      line += same ? "\n  與 compare_to 是同一分子 ✓" : partHit ? "\n  其中一個成分與 compare_to 是同一分子 ✓" : same === null ? "\n  compare_to 無法解析" : "\n  與 compare_to 不同 ✗";
    }
    lines.push(line);
  }
  return { ok: true, content: lines.join("\n"), summary: `化學檢查（${items.length} 個結構）` };
}

export async function drawChem(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  let raw = args.chem;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { ok: false, content: "錯誤：chem 不是合法的 JSON 物件", summary: "化學圖失敗" };
    }
  }
  const { spec, errors } = checkSpec(raw);
  if (!spec) return { ok: false, content: `化學圖沒有畫出來，請修正：\n- ${errors.join("\n- ")}`, summary: "化學圖失敗" };
  const r = await renderChem(spec);
  if (r.warnings.length) {
    return {
      ok: false,
      content: `化學圖沒有建立，請修正後再畫：\n- ${r.warnings.join("\n- ")}\n（原子編號要對應 SMILES 裡的 [X:n]；鍵的兩個原子必須相連。）`,
      summary: "化學圖失敗",
    };
  }
  // 方括號原子忘了寫氫：不擋，但提醒
  const radicalNotes: string[] = [];
  for (const it of spec.items) {
    if (it.type !== "mol" || !it.smiles) continue;
    const c = await describeSmiles(it.smiles);
    if (c.ok && c.radicals.length) radicalNotes.push(`分子「${it.id}」有未成對電子（${c.radicals.map((x) => `${x.symbol}${x.map ? ` :${x.map}` : ""}`).join("、")}）：不是自由基的話，方括號原子要寫出氫數。`);
  }
  const caption = String(args.caption ?? "化學圖").slice(0, 80);
  const path = newFigurePath("fig");
  const svg = wrapFigure(r.svg, { format: "wb-figure", version: 1, origin: "chem", caption, chem: spec, createdBy: "agent", createdAt: new Date().toISOString() });
  host.saveFigure(path, svg);
  const { placed, modified } = placeFigure(host, path, caption, args.insert_before_line, args.replace_path, `AI 化學圖：${caption}`, mode);
  const png = await host.svgToPng(r.svg);
  const warn = radicalNotes.length ? `\n⚠ ${radicalNotes.join("\n⚠ ")}` : "";
  return {
    ok: true,
    modified,
    content: `化學圖 ${path} 已建立。${placed}${warn}\n請檢查附上的渲染圖（箭頭的起點、終點、電荷、孤對電子）；有錯就用 draw_chem 並填 replace_path: "${path}" 重畫。${modified ? `\n\n${LATEST_BOARD_NOTE}` : ""}`,
    images: png ? [{ label: `draw_chem 渲染結果（${path}）`, dataUrl: png }] : undefined,
    summary: `化學圖：${caption}`,
  };
}

export async function lookupTool(args: Record<string, unknown>, host: WhiteboardHost): Promise<ToolOutcome> {
  if (!host.lookupCompound) return { ok: false, content: "錯誤：名稱查詢已關閉（設定中可以開啟）。請改用你知道的 SMILES，並用 chem_check 驗證。", summary: "名稱查詢已關閉" };
  const name = String(args.name ?? "").trim();
  let hit: CompoundHit;
  try {
    hit = await host.lookupCompound(name);
  } catch (e) {
    return { ok: false, content: `錯誤：${(e as Error).message}`, summary: `查詢 ${name} 失敗` };
  }
  return {
    ok: true,
    content: `${hit.name}（PubChem CID ${hit.cid}）：SMILES ${hit.smiles}｜${hit.formula}｜分子量 ${hit.mw}｜IUPAC：${hit.iupac}`,
    summary: `查詢化合物：${name}`,
  };
}
