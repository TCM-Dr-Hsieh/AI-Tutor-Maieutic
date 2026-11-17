/**
 * 數學式 / 化學方程式視窗。
 * - 數學式：MathLive（有虛擬數學鍵盤，平板上不用會 LaTeX 也能輸入），輸出 LaTeX。
 * - 化學方程式：mhchem 語法 \ce{...}，即時預覽。
 * 完成並存檔 → 以 $...$（行內）或 $$...$$（獨立一行）寫進白板，算一個 diff 點。
 */
import { useEffect, useRef, useState } from "react";
import { MathfieldElement } from "mathlive";
import Modal from "./Modal";
import { renderTex } from "../lib/markdown";
import { patchMathfieldIme } from "../lib/mathfieldIme";

MathfieldElement.fontsDirectory = null; // 字型與 KaTeX 共用（已由 katex.css 載入）
MathfieldElement.soundsDirectory = null;

export interface MathResult {
  tex: string;
  display: boolean;
  kind: "math" | "chem";
}

export default function MathDialog(props: { kind: "math" | "chem"; initial?: { tex: string; display: boolean }; onSave(r: MathResult): void; onClose(): void }) {
  const [kind, setKind] = useState<"math" | "chem">(props.kind);
  const initTex = props.initial?.tex ?? "";
  const initChem = /^\\ce\{([\s\S]*)\}$/.exec(initTex.trim())?.[1];
  const [tex, setTex] = useState(initChem === undefined ? initTex : "");
  const [chem, setChem] = useState(initChem ?? "");
  const [display, setDisplay] = useState(props.initial?.display ?? false);
  const hostRef = useRef<HTMLDivElement>(null);
  const mfRef = useRef<MathfieldElement | null>(null);

  useEffect(() => {
    if (kind !== "math" || !hostRef.current) return;
    const mf = new MathfieldElement();
    mf.value = tex;
    mf.mathVirtualKeyboardPolicy = "auto";
    mf.smartFence = true;
    // 預設開啟時，次方只要打一個數字游標就會跳出來（x^23 會變成 x² 再接一般的 3）
    mf.smartSuperscript = false;
    const unpatchIme = patchMathfieldIme(mf);
    mf.addEventListener("input", () => setTex(mf.value));
    hostRef.current.appendChild(mf);
    mfRef.current = mf;
    setTimeout(() => mf.focus(), 50);
    return () => {
      unpatchIme();
      mf.remove();
      mfRef.current = null;
      window.mathVirtualKeyboard?.hide();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const finalTex = kind === "math" ? tex.trim() : chem.trim() ? `\\ce{${chem.trim()}}` : "";
  const insertChem = (s: string) => setChem((c) => c + s);

  return (
    <Modal
      title={kind === "math" ? "∑ 數學式" : "⚗ 化學方程式"}
      onClose={props.onClose}
      footer={
        <>
          <label className="inline-check">
            <input type="checkbox" checked={display} onChange={(e) => setDisplay(e.target.checked)} /> 獨立一行（置中顯示）
          </label>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={!finalTex} onClick={() => props.onSave({ tex: finalTex, display, kind })}>
            完成並存檔
          </button>
        </>
      }
    >
      <div className="tabs">
        <button type="button" className={kind === "math" ? "on" : ""} onClick={() => setKind("math")}>
          數學式
        </button>
        <button type="button" className={kind === "chem" ? "on" : ""} onClick={() => setKind("chem")}>
          化學方程式
        </button>
      </div>
      {kind === "math" ? (
        <>
          <div className="mathfield-host" ref={hostRef} />
          <p className="muted small">可以直接打字（例如 x^2、sqrt、frac），或點選輸入框後用螢幕上的數學鍵盤。下方可以直接修改 LaTeX：</p>
          <input
            className="mono full"
            value={tex}
            onChange={(e) => {
              setTex(e.target.value);
              if (mfRef.current) mfRef.current.value = e.target.value;
            }}
            placeholder="LaTeX，例如 \frac{(6-2)\times 180^\circ}{6}"
          />
        </>
      ) : (
        <>
          <input className="mono full big" value={chem} onChange={(e) => setChem(e.target.value)} placeholder="例如 CH4 + 2O2 -> CO2 + 2H2O" autoFocus />
          <div className="chips">
            {[
              [" -> ", "→ 反應"],
              [" <=> ", "⇌ 可逆"],
              [" ^", "↑ 氣體"],
              [" v", "↓ 沉澱"],
              ["^{2+}", "離子 2+"],
              ["^{-}", "離子 −"],
              [" + ", "+"],
              ["(aq)", "(aq)"],
              ["(g)", "(g)"],
              ["(s)", "(s)"],
              [" ->[\\Delta] ", "加熱"],
            ].map(([s, label]) => (
              <button key={label} type="button" className="chip" onClick={() => insertChem(s)}>
                {label}
              </button>
            ))}
          </div>
          <p className="muted small">寫法：數字直接接在元素後面會自動變下標（H2O → H₂O）；係數寫在最前面（2H2O）。</p>
        </>
      )}
      <div className="tex-preview" dangerouslySetInnerHTML={{ __html: finalTex ? renderTex(finalTex, true) : '<span class="muted">預覽</span>' }} />
    </Modal>
  );
}
