// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學方程式輸入（SPEC §9.1.1）：mhchem 文字＋箭頭產生器（箭頭種類、上方／下方條件）＋常用符號＋反應熱。
 * 多步驟反應：連續插入箭頭即可（A ->[H2O] B ->[\Delta] C）。
 */
import { useLayoutEffect, useRef, useState } from "react";
import { ARROWS, arrowCode, insertAt, type ArrowKind, type ChemEquation } from "../lib/chemEquation";

const CONDITIONS: Array<[string, string]> = [
  ["\\Delta", "Δ 加熱"],
  ["h\\nu", "hν 光照"],
  ["H+", "H⁺"],
  ["OH-", "OH⁻"],
  ["Pt", "Pt"],
  ["Ni", "Ni"],
  ["Fe", "Fe"],
  ["H2SO4", "H₂SO₄"],
  ["H2O", "H₂O"],
  ["高溫高壓", "高溫高壓"],
  ["催化劑", "催化劑"],
];

const SYMBOLS: Array<[string, string, string?]> = [
  [" + ", "+"],
  [" v", "↓ 沉澱"],
  [" ^", "↑ 氣體"],
  ["(s)", "(s)"],
  ["(l)", "(l)"],
  ["(g)", "(g)"],
  ["(aq)", "(aq)"],
  ["^+", "⁺"],
  ["^-", "⁻"],
  ["^{2+}", "²⁺"],
  ["^{2-}", "²⁻"],
  ["^{3+}", "³⁺"],
  [" e- ", "e⁻ 電子"],
  ["^{II}", "氧化數", "接在元素後面，例如 Fe^{III}"],
  ["^{14}_{6}C", "同位素", "質量數在上、原子序在下，例如 ^{14}_{6}C"],
  ["*", "· 水合物", "例如 CuSO4*5H2O"],
];

export default function ChemEquationPanel(props: { value: ChemEquation; onChange(v: ChemEquation): void }) {
  const { value } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<ArrowKind>("->");
  const [above, setAbove] = useState("");
  const [below, setBelow] = useState("");
  const [condTarget, setCondTarget] = useState<"above" | "below">("above");

  /** 插入後游標要放的位置：等輸入框換成新文字（layout effect）才設定 */
  const pendingCursor = useRef<number | null>(null);
  /** 最後一次在方程式輸入框裡的游標位置（點按鈕時輸入框已經失去焦點） */
  const lastSel = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el && pendingCursor.current !== null) {
      el.setSelectionRange(pendingCursor.current, pendingCursor.current);
      lastSel.current = { start: pendingCursor.current, end: pendingCursor.current };
      pendingCursor.current = null;
    }
  }, [value.equation]);

  const insert = (snippet: string) => {
    const el = inputRef.current;
    const len = value.equation.length;
    const sel = lastSel.current ?? { start: len, end: len };
    const r = insertAt(value.equation, sel.start, sel.end, snippet);
    pendingCursor.current = r.cursor;
    props.onChange({ ...value, equation: r.text });
    el?.focus();
  };
  const rememberSel = () => {
    const el = inputRef.current;
    if (el) lastSel.current = { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length };
  };

  const addCondition = (c: string) => {
    const set = condTarget === "above" ? setAbove : setBelow;
    set((cur) => (cur.trim() ? `${cur.trim()}, ${c}` : c));
  };

  return (
    <div className="chem-panel">
      <input
        ref={inputRef}
        className="mono full big"
        value={value.equation}
        onChange={(e) => {
          props.onChange({ ...value, equation: e.target.value });
          lastSel.current = { start: e.target.selectionStart ?? e.target.value.length, end: e.target.selectionEnd ?? e.target.value.length };
        }}
        onSelect={rememberSel}
        onKeyUp={rememberSel}
        onClick={rememberSel}
        placeholder="例如 N2 + 3H2 <=>[Fe][\Delta] 2NH3"
        autoFocus
      />

      <fieldset className="chem-group">
        <legend>箭頭</legend>
        <div className="chips">
          {ARROWS.map((a) => (
            <button key={a.code} type="button" className={`chip ${kind === a.code ? "on" : ""}`} onClick={() => setKind(a.code)} title={a.code}>
              {a.symbol} {a.label}
            </button>
          ))}
        </div>
        <div className="chem-conds">
          <label>
            上方
            <input value={above} onChange={(e) => setAbove(e.target.value)} onFocus={() => setCondTarget("above")} placeholder="催化劑、Δ、試劑" />
          </label>
          <label>
            下方
            <input value={below} onChange={(e) => setBelow(e.target.value)} onFocus={() => setCondTarget("below")} placeholder="溫度、壓力、溶劑" />
          </label>
          <button
            type="button"
            className="btn small primary"
            onClick={() => {
              insert(arrowCode(kind, above, below));
              setAbove("");
              setBelow("");
            }}
          >
            插入箭頭
          </button>
        </div>
        <div className="chips">
          <span className="muted tiny">常用條件（加到{condTarget === "above" ? "上方" : "下方"}）：</span>
          {CONDITIONS.map(([c, label]) => (
            <button key={c} type="button" className="chip" onClick={() => addCondition(c)}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="chem-group">
        <legend>符號</legend>
        <div className="chips">
          {SYMBOLS.map(([s, label, title]) => (
            <button key={label} type="button" className="chip" title={title ?? s.trim()} onClick={() => insert(s)}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="chem-dh">
        反應熱 ΔH
        <input className="mono" value={value.deltaH} onChange={(e) => props.onChange({ ...value, deltaH: e.target.value })} placeholder="例如 -92 kJ/mol（可留空）" />
      </label>

      <p className="muted small">
        數字直接接在元素後面會變下標（H2O → H₂O），係數寫在最前面（2H2O）。多步驟反應就連續插入箭頭，例如 <code>A -&gt;[H2O] B -&gt;[\Delta] C</code>。
      </p>
    </div>
  );
}
