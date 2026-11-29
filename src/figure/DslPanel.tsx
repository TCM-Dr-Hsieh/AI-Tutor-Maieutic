// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 坐標軸、函數圖形的面板（繪圖 DSL）：圖案視窗的「⊥ 坐標軸」「⟂ 3D 軸」「函數圖形」，
 * 手寫視窗的「⊥ 坐標軸」「⟂ 3D 軸」（SPEC §12.6）也用這一個，兩邊的設定、預覽、畫出來的樣子一樣
 */
import { useEffect, useState } from "react";
import { renderFigure, type FigureSpec } from "./dsl";

function num(v: string, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

export default function DslPanel(props: {
  preset: "axes2d" | "axes3d" | "function";
  initial?: FigureSpec;
  /** 沒有 initial 時預設勾不勾格線（手寫視窗本身有方格背景，預設不勾） */
  defaultGrid?: boolean;
  onOk(spec: FigureSpec): void;
  onCancel(): void;
}) {
  const init = props.initial;
  const v = init?.view;
  const fn = init?.elements.find((e) => e.type === "function") as { expr?: string } | undefined;
  const ax = init?.axes;
  const [xMin, setXMin] = useState(String(v?.xMin ?? -5));
  const [xMax, setXMax] = useState(String(v?.xMax ?? 5));
  const [yMin, setYMin] = useState(String(v?.yMin ?? -5));
  const [yMax, setYMax] = useState(String(v?.yMax ?? 5));
  const [xLabel, setXLabel] = useState(typeof ax?.x === "object" ? ax.x.label ?? "x" : "x");
  const [yLabel, setYLabel] = useState(typeof ax?.y === "object" ? ax.y.label ?? "y" : "y");
  const [grid, setGrid] = useState(Boolean(ax?.grid ?? props.defaultGrid ?? true));
  const [equal, setEqual] = useState((v?.aspect ?? "equal") === "equal");
  const [expr, setExpr] = useState(fn?.expr ?? "x^2 - 2*x - 3");
  // 3D 軸：設三個軸名稱。軸長不給設：只有坐標軸時畫面會自動縮放到放得下，軸長 1、2、4、8 畫出來都一樣
  // （2026-11-23 複查）；重新編輯舊圖時照舊保留原本的軸長（AI 畫的 3D 曲面、曲線，軸長決定軸和圖形的相對長短）
  const a3 = typeof init?.axes3d === "object" ? init.axes3d : undefined;
  const [xName, setXName] = useState(a3?.labels?.[0] ?? "x");
  const [yName, setYName] = useState(a3?.labels?.[1] ?? "y");
  const [zName, setZName] = useState(a3?.labels?.[2] ?? "z");
  const [preview, setPreview] = useState("");
  const [warn, setWarn] = useState("");

  const build = (): FigureSpec => {
    if (props.preset === "axes3d") return { width: 360, height: 300, axes3d: { length: a3?.length ?? 4, labels: [xName, yName, zName] }, elements: [] };
    const view = { xMin: num(xMin, -5), xMax: num(xMax, 5), yMin: num(yMin, -5), yMax: num(yMax, 5), aspect: equal ? ("equal" as const) : ("fit" as const) };
    const spec: FigureSpec = { width: 480, height: 360, view, axes: { x: { label: xLabel }, y: { label: yLabel }, grid }, elements: [] };
    if (props.preset === "function") spec.elements.push({ type: "function", expr, label: `$y=${expr.replace(/\*/g, "")}$` });
    return spec;
  };
  useEffect(() => {
    try {
      const r = renderFigure(build());
      setPreview(r.svg);
      setWarn(r.warnings.join("；"));
    } catch (e) {
      setWarn((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [xMin, xMax, yMin, yMax, xLabel, yLabel, grid, equal, expr, xName, yName, zName]);

  const title = props.preset === "axes2d" ? "2D 坐標軸" : props.preset === "axes3d" ? "3D 坐標軸" : "函數圖形";
  return (
    <div className="fe-panel">
      <h4>{title}</h4>
      {props.preset === "axes3d" ? (
        <div className="fe-row">
          <label>x 軸名稱 <input className="short" value={xName} onChange={(e) => setXName(e.target.value)} /></label>
          <label>y 軸名稱 <input className="short" value={yName} onChange={(e) => setYName(e.target.value)} /></label>
          <label>z 軸名稱 <input className="short" value={zName} onChange={(e) => setZName(e.target.value)} /></label>
        </div>
      ) : (
        <>
          {props.preset === "function" && (
            <div className="fe-row">
              <label className="grow">
                y = <input className="mono grow" value={expr} onChange={(e) => setExpr(e.target.value)} placeholder="例如 2*x+1、-(x+5)^2-20、sqrt(x)" />
              </label>
            </div>
          )}
          <div className="fe-row">
            <label>x 從 <input className="short" value={xMin} onChange={(e) => setXMin(e.target.value)} /></label>
            <label>到 <input className="short" value={xMax} onChange={(e) => setXMax(e.target.value)} /></label>
            <label>y 從 <input className="short" value={yMin} onChange={(e) => setYMin(e.target.value)} /></label>
            <label>到 <input className="short" value={yMax} onChange={(e) => setYMax(e.target.value)} /></label>
          </div>
          <div className="fe-row">
            <label>x 軸名稱 <input className="short" value={xLabel} onChange={(e) => setXLabel(e.target.value)} /></label>
            <label>y 軸名稱 <input className="short" value={yLabel} onChange={(e) => setYLabel(e.target.value)} /></label>
            <label><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> 格線</label>
            <label><input type="checkbox" checked={equal} onChange={(e) => setEqual(e.target.checked)} /> x、y 等比例</label>
          </div>
        </>
      )}
      <div className="fe-preview" dangerouslySetInnerHTML={{ __html: preview }} />
      {warn && <div className="fe-warn">{warn}</div>}
      <div className="fe-row end">
        <button type="button" className="btn" onClick={props.onCancel}>取消</button>
        <button type="button" className="btn primary" onClick={() => props.onOk(build())}>放到畫布</button>
      </div>
    </div>
  );
}
