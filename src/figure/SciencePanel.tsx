// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 📈 科學繪圖（SPEC §11.2）：取代原本的「ƒ 函數圖」。
 * - 2D：y = f(x)、x = g(y)、方程式 F(x, y) = 0、不等式區域（多條取交集）、參數式；可以放好幾條，各自一種顏色
 * - 3D：曲面 z = f(x, y)、空間曲線；預覽圖可以拖曳旋轉（也有滑桿），選好角度再放到畫布
 * 產生的是繪圖 DSL（dsl.ts），放到畫布後按兩下可以重新編輯。
 */
import { useEffect, useRef, useState } from "react";
import { renderFigure, type FigureElement, type FigureSpec } from "./dsl";
import { DEFAULT_VIEW3D } from "./plot";

type Kind2 = "y" | "x" | "implicit" | "inequality" | "param";
type Kind3 = "surface" | "curve";

interface Item2 {
  kind: Kind2;
  expr: string;
  /** 參數式的 y(t) */
  expr2: string;
  t0: string;
  t1: string;
}

interface Item3 {
  kind: Kind3;
  expr: string;
  ex: string;
  ey: string;
  ez: string;
  t0: string;
  t1: string;
}

const COLORS = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#0891b2"];
const MAX_ITEMS = 6;

const KIND2: Record<Kind2, { label: string; placeholder: string }> = {
  y: { label: "y = f(x)", placeholder: "例如 x^2 - 2*x - 3、sin(x)、sqrt(x)" },
  x: { label: "x = g(y)", placeholder: "例如 y^2 - 4" },
  implicit: { label: "方程式", placeholder: "例如 x^2 + y^2 = 9、x^2/4 - y^2 = 1" },
  inequality: { label: "不等式", placeholder: "用逗號分開會取交集，例如 x + y <= 4, x >= 0, y > x/2" },
  param: { label: "參數式", placeholder: "x(t)，例如 2*cos(t)" },
};

const num = (s: string, d: number) => {
  const v = Number(s);
  return Number.isFinite(v) ? v : d;
};
/** 「2*pi」這類輸入：數字或含 pi 的簡單式子 */
const tnum = (s: string, d: number) => {
  const t = s.trim().replace(/π/g, "pi");
  if (!t) return d;
  const v = Number(t);
  if (Number.isFinite(v)) return v;
  const m = /^(-?[\d.]*)\s*\*?\s*pi$/.exec(t);
  if (m) return (m[1] === "" ? 1 : m[1] === "-" ? -1 : Number(m[1])) * Math.PI;
  return d;
};
const tex = (s: string) => s.replace(/\*/g, "").replace(/<=/g, "\\le ").replace(/>=/g, "\\ge ");

function fromSpec(spec?: FigureSpec): { is3d: boolean; items2: Item2[]; items3: Item3[] } {
  const items2: Item2[] = [];
  const items3: Item3[] = [];
  const blank = { expr: "", expr2: "", t0: "0", t1: "2*pi" };
  for (const e of spec?.elements ?? []) {
    if (e.type === "function") items2.push({ ...blank, kind: "y", expr: e.expr });
    else if (e.type === "xfunction") items2.push({ ...blank, kind: "x", expr: e.expr });
    else if (e.type === "implicit") items2.push({ ...blank, kind: "implicit", expr: e.expr });
    else if (e.type === "inequality") items2.push({ ...blank, kind: "inequality", expr: e.exprs.join(", ") });
    else if (e.type === "parametric") items2.push({ ...blank, kind: "param", expr: e.x, expr2: e.y, t0: String(e.t[0]), t1: String(e.t[1]) });
    else if (e.type === "surface") items3.push({ kind: "surface", expr: e.expr, ex: "", ey: "", ez: "", t0: "0", t1: "2*pi" });
    else if (e.type === "curve3d") items3.push({ kind: "curve", expr: "", ex: e.x, ey: e.y, ez: e.z, t0: String(e.t[0]), t1: String(e.t[1]) });
  }
  return { is3d: items3.length > 0, items2, items3 };
}

export default function SciencePanel(props: { initial?: FigureSpec; onOk(spec: FigureSpec): void; onCancel(): void }) {
  const init = props.initial;
  const parsed = fromSpec(init);
  const surf = init?.elements.find((e) => e.type === "surface") as { x?: [number, number]; y?: [number, number] } | undefined;
  const [is3d, setIs3d] = useState(parsed.is3d);
  const [items2, setItems2] = useState<Item2[]>(parsed.items2.length ? parsed.items2 : [{ kind: "y", expr: "x^2 - 2*x - 3", expr2: "", t0: "0", t1: "2*pi" }]);
  const [items3, setItems3] = useState<Item3[]>(parsed.items3.length ? parsed.items3 : [{ kind: "surface", expr: "x^2 - y^2", ex: "cos(t)", ey: "sin(t)", ez: "t/4", t0: "0", t1: "4*pi" }]);
  const v = init?.view;
  const ax = init?.axes;
  const [range, setRange] = useState({ xMin: String(v?.xMin ?? -5), xMax: String(v?.xMax ?? 5), yMin: String(v?.yMin ?? -5), yMax: String(v?.yMax ?? 5) });
  const [range3, setRange3] = useState({ x0: String(surf?.x?.[0] ?? -2), x1: String(surf?.x?.[1] ?? 2), y0: String(surf?.y?.[0] ?? -2), y1: String(surf?.y?.[1] ?? 2) });
  const [grid, setGrid] = useState(Boolean(ax?.grid ?? true));
  const [equal, setEqual] = useState((v?.aspect ?? "equal") === "equal");
  const [showLabels, setShowLabels] = useState(true);
  const [view3d, setView3d] = useState(init?.view3d ?? DEFAULT_VIEW3D);
  const [preview, setPreview] = useState("");
  const [warn, setWarn] = useState("");
  const drag = useRef<{ x: number; y: number; az: number; el: number } | null>(null);

  const build = (): FigureSpec => {
    if (is3d) {
      const xr: [number, number] = [num(range3.x0, -2), num(range3.x1, 2)];
      const yr: [number, number] = [num(range3.y0, -2), num(range3.y1, 2)];
      const elements: FigureElement[] = items3
        .filter((it) => (it.kind === "surface" ? it.expr.trim() : it.ex.trim() && it.ey.trim() && it.ez.trim()))
        .map((it, i) =>
          it.kind === "surface"
            ? { type: "surface", expr: it.expr, x: xr, y: yr }
            : { type: "curve3d", x: it.ex, y: it.ey, z: it.ez, t: [tnum(it.t0, 0), tnum(it.t1, 2 * Math.PI)], style: { color: COLORS[i % COLORS.length] } },
        );
      return { width: 460, height: 420, axes3d: true, view3d, elements };
    }
    const view = { xMin: num(range.xMin, -5), xMax: num(range.xMax, 5), yMin: num(range.yMin, -5), yMax: num(range.yMax, 5), aspect: equal ? ("equal" as const) : ("fit" as const) };
    const elements: FigureElement[] = items2
      .filter((it) => it.expr.trim() && (it.kind !== "param" || it.expr2.trim()))
      .map((it, i): FigureElement => {
        const style = { color: COLORS[i % COLORS.length] };
        const label = showLabels ? it.expr : undefined;
        switch (it.kind) {
          case "y":
            return { type: "function", expr: it.expr, label: label && `$y=${tex(it.expr)}$`, style };
          case "x":
            return { type: "xfunction", expr: it.expr, label: label && `$x=${tex(it.expr)}$`, style };
          case "implicit":
            return { type: "implicit", expr: it.expr, label: label && `$${tex(it.expr)}$`, style };
          case "inequality":
            return { type: "inequality", exprs: it.expr.split(/[,，;；\n]/).map((x) => x.trim()).filter(Boolean), style: { color: style.color, fill: style.color } };
          case "param":
            return { type: "parametric", x: it.expr, y: it.expr2, t: [tnum(it.t0, 0), tnum(it.t1, 2 * Math.PI)], style };
        }
      });
    return { width: 480, height: 400, view, axes: { x: { label: "x" }, y: { label: "y" }, grid }, elements };
  };

  // 預覽（曲面計算比較多，稍微延遲）
  useEffect(() => {
    const id = setTimeout(() => {
      try {
        const r = renderFigure(build());
        setPreview(r.svg);
        setWarn(r.warnings.join("；"));
      } catch (e) {
        setWarn((e as Error).message);
      }
    }, is3d ? 60 : 120);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [is3d, items2, items3, range, range3, grid, equal, showLabels, view3d]);

  const set2 = (i: number, patch: Partial<Item2>) => setItems2((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const set3 = (i: number, patch: Partial<Item3>) => setItems3((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  // 3D 預覽：拖曳旋轉
  const onDown = (e: React.PointerEvent) => {
    if (!is3d) return;
    drag.current = { x: e.clientX, y: e.clientY, az: view3d.azimuth, el: view3d.elevation };
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      /* 沒有對應的指標 */
    }
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const az = Math.round((((d.az - (e.clientX - d.x) * 0.5) % 360) + 360) % 360);
    const el = Math.round(Math.max(-80, Math.min(80, d.el + (e.clientY - d.y) * 0.4)));
    setView3d({ azimuth: az, elevation: el });
  };
  const onUp = () => {
    drag.current = null;
  };

  return (
    <div className="fe-panel science-panel">
      <h4>📈 科學繪圖</h4>
      <div className="fe-row">
        <div className="seg" role="tablist">
          <button type="button" className={!is3d ? "on" : ""} onClick={() => setIs3d(false)}>
            2D
          </button>
          <button type="button" className={is3d ? "on" : ""} onClick={() => setIs3d(true)}>
            3D
          </button>
        </div>
        <span className="muted small">mathjs 語法：^ 次方、* 乘、sqrt()、sin()、pi</span>
      </div>

      {!is3d ? (
        <>
          {items2.map((it, i) => (
            <div className="fe-row sci-item" key={i}>
              <span className="sci-color" style={{ background: COLORS[i % COLORS.length] }} />
              <select value={it.kind} onChange={(e) => set2(i, { kind: e.target.value as Kind2 })} aria-label="圖形種類">
                {(Object.keys(KIND2) as Kind2[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND2[k].label}
                  </option>
                ))}
              </select>
              <input className="mono grow" value={it.expr} placeholder={KIND2[it.kind].placeholder} onChange={(e) => set2(i, { expr: e.target.value })} aria-label="式子" />
              {it.kind === "param" && (
                <>
                  <input className="mono grow" value={it.expr2} placeholder="y(t)，例如 2*sin(t)" onChange={(e) => set2(i, { expr2: e.target.value })} aria-label="y(t)" />
                  <label>
                    t 從 <input className="short" value={it.t0} onChange={(e) => set2(i, { t0: e.target.value })} />
                  </label>
                  <label>
                    到 <input className="short" value={it.t1} onChange={(e) => set2(i, { t1: e.target.value })} />
                  </label>
                </>
              )}
              <button type="button" className="btn small" disabled={items2.length <= 1} onClick={() => setItems2((xs) => xs.filter((_, k) => k !== i))} title="移除這一條" aria-label="移除這一條">
                ✕
              </button>
            </div>
          ))}
          <div className="fe-row">
            <button type="button" className="btn small" disabled={items2.length >= MAX_ITEMS} onClick={() => setItems2((xs) => [...xs, { kind: "y", expr: "", expr2: "", t0: "0", t1: "2*pi" }])}>
              ＋ 加一條
            </button>
            <label>
              x 從 <input className="short" value={range.xMin} onChange={(e) => setRange({ ...range, xMin: e.target.value })} />
            </label>
            <label>
              到 <input className="short" value={range.xMax} onChange={(e) => setRange({ ...range, xMax: e.target.value })} />
            </label>
            <label>
              y 從 <input className="short" value={range.yMin} onChange={(e) => setRange({ ...range, yMin: e.target.value })} />
            </label>
            <label>
              到 <input className="short" value={range.yMax} onChange={(e) => setRange({ ...range, yMax: e.target.value })} />
            </label>
          </div>
          <div className="fe-row">
            <label>
              <input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> 格線
            </label>
            <label>
              <input type="checkbox" checked={equal} onChange={(e) => setEqual(e.target.checked)} /> x、y 等比例
            </label>
            <label>
              <input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} /> 標上式子
            </label>
          </div>
        </>
      ) : (
        <>
          {items3.map((it, i) => (
            <div className="fe-row sci-item" key={i}>
              <select value={it.kind} onChange={(e) => set3(i, { kind: e.target.value as Kind3 })} aria-label="圖形種類">
                <option value="surface">曲面 z = f(x, y)</option>
                <option value="curve">空間曲線</option>
              </select>
              {it.kind === "surface" ? (
                <input className="mono grow" value={it.expr} placeholder="例如 x^2 - y^2、sin(x)*cos(y)" onChange={(e) => set3(i, { expr: e.target.value })} aria-label="z = f(x, y)" />
              ) : (
                <>
                  <input className="mono grow" value={it.ex} placeholder="x(t)" onChange={(e) => set3(i, { ex: e.target.value })} aria-label="x(t)" />
                  <input className="mono grow" value={it.ey} placeholder="y(t)" onChange={(e) => set3(i, { ey: e.target.value })} aria-label="y(t)" />
                  <input className="mono grow" value={it.ez} placeholder="z(t)" onChange={(e) => set3(i, { ez: e.target.value })} aria-label="z(t)" />
                  <label>
                    t 從 <input className="short" value={it.t0} onChange={(e) => set3(i, { t0: e.target.value })} />
                  </label>
                  <label>
                    到 <input className="short" value={it.t1} onChange={(e) => set3(i, { t1: e.target.value })} />
                  </label>
                </>
              )}
              <button type="button" className="btn small" disabled={items3.length <= 1} onClick={() => setItems3((xs) => xs.filter((_, k) => k !== i))} title="移除這一個" aria-label="移除這一個">
                ✕
              </button>
            </div>
          ))}
          <div className="fe-row">
            <button
              type="button"
              className="btn small"
              disabled={items3.length >= 3}
              onClick={() => setItems3((xs) => [...xs, { kind: "curve", expr: "", ex: "cos(t)", ey: "sin(t)", ez: "t/4", t0: "0", t1: "4*pi" }])}
            >
              ＋ 加一個
            </button>
            <label>
              曲面的 x 從 <input className="short" value={range3.x0} onChange={(e) => setRange3({ ...range3, x0: e.target.value })} />
            </label>
            <label>
              到 <input className="short" value={range3.x1} onChange={(e) => setRange3({ ...range3, x1: e.target.value })} />
            </label>
            <label>
              y 從 <input className="short" value={range3.y0} onChange={(e) => setRange3({ ...range3, y0: e.target.value })} />
            </label>
            <label>
              到 <input className="short" value={range3.y1} onChange={(e) => setRange3({ ...range3, y1: e.target.value })} />
            </label>
          </div>
          <div className="fe-row">
            <label className="grow">
              方位角 {view3d.azimuth}°
              <input type="range" min={0} max={359} value={view3d.azimuth} onChange={(e) => setView3d({ ...view3d, azimuth: Number(e.target.value) })} />
            </label>
            <label className="grow">
              仰角 {view3d.elevation}°
              <input type="range" min={-80} max={80} value={view3d.elevation} onChange={(e) => setView3d({ ...view3d, elevation: Number(e.target.value) })} />
            </label>
          </div>
        </>
      )}
      <div
        className={`fe-preview ${is3d ? "rotatable" : ""}`}
        title={is3d ? "拖曳可以旋轉" : undefined}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        dangerouslySetInnerHTML={{ __html: preview }}
      />
      {is3d && <p className="muted small">在預覽圖上拖曳可以旋轉，選好角度再放到畫布。</p>}
      {warn && <div className="fe-warn">{warn}</div>}
      <div className="fe-row end">
        <button type="button" className="btn" onClick={props.onCancel}>
          取消
        </button>
        <button type="button" className="btn primary" onClick={() => props.onOk(build())}>
          放到畫布
        </button>
      </div>
    </div>
  );
}
