// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 投影式範本的表單（docs/chem.md §2.5）：Newman、椅式、Fischer、Haworth。填寫取代基，即時預覽。
 */
import { useMemo, type ReactNode } from "react";
import { drawProjection } from "./projections";
import type { ChairSpec, FischerSpec, HaworthSpec, NewmanSpec, ProjectionItem } from "./spec";

export const PROJECTION_DEFAULTS: Record<ProjectionItem["projection"], ProjectionItem> = {
  newman: { type: "projection", projection: "newman", front: ["CH3", "H", "H"], back: ["CH3", "H", "H"], angle: 180 },
  chair: { type: "projection", projection: "chair", substituents: { "1": { axial: "H", equatorial: "CH3" } }, numbers: true },
  fischer: { type: "projection", projection: "fischer", top: "CHO", rows: [["H", "OH"], ["HO", "H"], ["H", "OH"], ["H", "OH"]], bottom: "CH2OH" },
  haworth: {
    type: "projection",
    projection: "haworth",
    ring: "pyranose",
    substituents: { "1": { up: "OH", down: "H" }, "2": { up: "H", down: "OH" }, "3": { up: "OH", down: "H" }, "4": { up: "H", down: "OH" }, "5": { up: "CH2OH", down: "H" } },
  },
};

export const PROJECTION_LABEL: Record<ProjectionItem["projection"], string> = {
  newman: "Newman 投影式",
  chair: "椅式構形",
  fischer: "Fischer 投影式",
  haworth: "Haworth 投影式",
};

const Cell = (p: { value?: string; onChange(v: string): void; placeholder?: string }) => (
  <input className="proj-cell" value={p.value ?? ""} placeholder={p.placeholder} onChange={(e) => p.onChange(e.target.value)} />
);

export default function ProjectionForm(props: { value: ProjectionItem; onChange(v: ProjectionItem): void }) {
  const v = props.value;
  const set = (patch: Partial<ProjectionItem>) => props.onChange({ ...v, ...patch } as ProjectionItem);
  const preview = useMemo(() => {
    const d = drawProjection(v);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${d.w}" height="${d.h}" viewBox="0 0 ${d.w} ${d.h}" font-family="Helvetica, Arial, sans-serif">${d.svg}</svg>`;
  }, [v]);

  let form: ReactNode = null;
  if (v.projection === "newman") {
    const n = v as NewmanSpec & ProjectionItem;
    const upd = (side: "front" | "back", i: number, s: string) => {
      const arr = [...n[side]];
      arr[i] = s;
      set({ [side]: arr } as Partial<ProjectionItem>);
    };
    form = (
      <div className="proj-grid">
        <span>前方碳（實線）</span>
        {[0, 1, 2].map((i) => (
          <Cell key={`f${i}`} value={n.front[i]} onChange={(s) => upd("front", i, s)} placeholder={["上", "右下", "左下"][i]} />
        ))}
        <span>後方碳（圓外）</span>
        {[0, 1, 2].map((i) => (
          <Cell key={`b${i}`} value={n.back[i]} onChange={(s) => upd("back", i, s)} />
        ))}
        <span>後方轉角</span>
        <select value={String(n.angle ?? 60)} onChange={(e) => set({ angle: Number(e.target.value) } as Partial<ProjectionItem>)}>
          {[0, 60, 120, 180, 240, 300].map((a) => (
            <option key={a} value={a}>
              {a}°{a === 60 || a === 180 || a === 300 ? "（交錯）" : "（重疊）"}
            </option>
          ))}
        </select>
      </div>
    );
  } else if (v.projection === "chair") {
    const c = v as ChairSpec & ProjectionItem;
    const subs = c.substituents ?? {};
    const upd = (k: string, field: "axial" | "equatorial", s: string) => set({ substituents: { ...subs, [k]: { ...subs[k], [field]: s || undefined } } } as Partial<ProjectionItem>);
    form = (
      <div className="proj-grid chair">
        <span />
        <span className="muted small">直立（axial）</span>
        <span className="muted small">平伏（equatorial）</span>
        {[1, 2, 3, 4, 5, 6].map((k) => (
          <FragmentRow key={k} label={`碳 ${k}`}>
            <Cell value={subs[k]?.axial} onChange={(s) => upd(String(k), "axial", s)} />
            <Cell value={subs[k]?.equatorial} onChange={(s) => upd(String(k), "equatorial", s)} />
          </FragmentRow>
        ))}
        <label className="inline-check proj-span">
          <input type="checkbox" checked={!!c.numbers} onChange={(e) => set({ numbers: e.target.checked } as Partial<ProjectionItem>)} /> 標出碳的編號
        </label>
      </div>
    );
  } else if (v.projection === "fischer") {
    const f = v as FischerSpec & ProjectionItem;
    const updRow = (i: number, side: 0 | 1, s: string) => {
      const rows = f.rows.map((r) => [...r]);
      rows[i][side] = s;
      set({ rows } as Partial<ProjectionItem>);
    };
    form = (
      <div className="proj-grid fischer">
        <span>上</span>
        <Cell value={f.top} onChange={(s) => set({ top: s } as Partial<ProjectionItem>)} />
        <span />
        {f.rows.map((r, i) => (
          <FragmentRow key={i} label={`第 ${i + 1} 列`}>
            <Cell value={r[0]} onChange={(s) => updRow(i, 0, s)} placeholder="左" />
            <Cell value={r[1]} onChange={(s) => updRow(i, 1, s)} placeholder="右" />
          </FragmentRow>
        ))}
        <span>下</span>
        <Cell value={f.bottom} onChange={(s) => set({ bottom: s } as Partial<ProjectionItem>)} />
        <span />
        <div className="proj-span">
          <button type="button" className="btn small" onClick={() => set({ rows: [...f.rows, ["H", "OH"]] } as Partial<ProjectionItem>)}>
            ＋ 加一列
          </button>{" "}
          <button type="button" className="btn small" disabled={f.rows.length <= 1} onClick={() => set({ rows: f.rows.slice(0, -1) } as Partial<ProjectionItem>)}>
            － 減一列
          </button>
        </div>
      </div>
    );
  } else {
    const h = v as HaworthSpec & ProjectionItem;
    const subs = h.substituents ?? {};
    const n = h.ring === "furanose" ? 4 : 5;
    const upd = (k: string, field: "up" | "down", s: string) => set({ substituents: { ...subs, [k]: { ...subs[k], [field]: s || undefined } } } as Partial<ProjectionItem>);
    form = (
      <div className="proj-grid chair">
        <span>環</span>
        <select value={h.ring ?? "pyranose"} onChange={(e) => set({ ring: e.target.value as "pyranose" | "furanose" } as Partial<ProjectionItem>)}>
          <option value="pyranose">六員環（pyranose）</option>
          <option value="furanose">五員環（furanose）</option>
        </select>
        <span />
        <span />
        <span className="muted small">環上方</span>
        <span className="muted small">環下方</span>
        {Array.from({ length: n }, (_, i) => i + 1).map((k) => (
          <FragmentRow key={k} label={`碳 ${k}`}>
            <Cell value={subs[k]?.up} onChange={(s) => upd(String(k), "up", s)} />
            <Cell value={subs[k]?.down} onChange={(s) => upd(String(k), "down", s)} />
          </FragmentRow>
        ))}
      </div>
    );
  }

  return (
    <div className="proj-form">
      {form}
      <label className="proj-label">
        化合物編號
        <input value={v.label ?? ""} onChange={(e) => set({ label: e.target.value || undefined })} placeholder="（選填）" />
      </label>
      <div className="proj-preview" dangerouslySetInnerHTML={{ __html: preview }} />
      <p className="muted small">文字裡的數字會自動變下標（CH2OH → CH₂OH）。</p>
    </div>
  );
}

function FragmentRow(props: { label: string; children: ReactNode }) {
  return (
    <>
      <span>{props.label}</span>
      {props.children}
    </>
  );
}
