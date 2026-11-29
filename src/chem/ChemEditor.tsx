// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學編輯視窗（SPEC §9.1.3）：反應式、機構圖、投影式。
 *
 * - 結構：左邊的項目清單（分子、加號、箭頭、文字、投影式、換列），分子用 Ketcher 畫。
 * - 機構：右邊用與 AI 相同的畫法即時預覽，選工具後點原子、鍵加上電子箭頭、孤對電子、δ±、自由基。
 * 存成化學圖檔（figures/*.svg，origin: "chem"），metadata 內嵌化學圖 JSON，可以重新開啟編輯。
 */
import { useEffect, useMemo, useState } from "react";
import { wrapFigure, readFigureMeta } from "../figure/svgFile";
import { moveItem, newMolId, normalizeForEditing, remapAtoms, remapMolecule, removeItem } from "./editorModel";
import MoleculeDialog, { type MoleculeResult } from "./MoleculeDialog";
import ProjectionForm, { PROJECTION_DEFAULTS, PROJECTION_LABEL } from "./ProjectionForm";
import type { CompoundHit } from "./pubchem";
import { loadRDKit } from "./rdkit";
import { renderChem, type AtomHit, type BondHit, type RenderResult } from "./render";
import type { Annotation, ArrowItem, AtomRef, BondRef, ChemItem, ChemSpec, ElectronArrow, MolItem, ProjectionItem } from "./spec";
import Viewer3D from "./Viewer3D";

type Tool = "select" | "pair" | "single" | "lone" | "plus" | "minus" | "radical";

const TOOLS: Array<[Tool, string, string]> = [
  ["select", "選取", "不加標記"],
  ["pair", "⤻ 電子對", "雙鉤箭頭：點起點（原子＝孤對電子、鍵＝鍵結電子），再點終點"],
  ["single", "⤻ 單電子", "魚鉤箭頭（自由基反應）"],
  ["lone", "∶ 孤對電子", "點原子：0→1→2→3 對"],
  ["plus", "δ＋", "點原子切換 δ＋"],
  ["minus", "δ－", "點原子切換 δ－"],
  ["radical", "• 自由基", "點原子切換自由基"],
];

type Pick = AtomRef | BondRef;
type SubDialog = { kind: "mol"; index: number | null } | { kind: "arrow"; index: number } | { kind: "text"; index: number } | { kind: "projection"; index: number } | { kind: "3d"; index: number };

const ARROW_LABEL: Record<NonNullable<ArrowItem["kind"]>, string> = { forward: "→", equilibrium: "⇌", resonance: "↔", retro: "⇒" };

function itemSummary(it: ChemItem): string {
  switch (it.type) {
    case "mol":
      return `分子 ${it.id}${it.label ? `（${it.label}）` : ""}${it.bracket ? (it.bracket === "ts" ? "［‡］" : "［ ］") : ""}`;
    case "plus":
      return "＋";
    case "arrow":
      return `${ARROW_LABEL[it.kind ?? "forward"]} ${[it.above, it.below].filter(Boolean).join(" ／ ")}`;
    case "text":
      return `「${it.text}」`;
    case "break":
      return "── 換列 ──";
    case "projection":
      return `${PROJECTION_LABEL[it.projection]}${it.label ? `（${it.label}）` : ""}`;
  }
}

function pickLabel(p: AtomRef | BondRef | { between: [AtomRef, AtomRef] }, atoms: AtomHit[]): string {
  const sym = (r: AtomRef) => atoms.find((a) => a.mol === r.mol && a.ref === r.atom)?.symbol ?? "?";
  if ("between" in p) return `${p.between[0].mol}:${sym(p.between[0])}${p.between[0].atom}–${p.between[1].mol}:${sym(p.between[1])}${p.between[1].atom} 之間`;
  if ("bond" in p) return `${p.mol} 的鍵 ${p.bond[0]}-${p.bond[1]}`;
  return `${p.mol}:${sym(p)}${p.atom}`;
}

export default function ChemEditor(props: {
  initialSvg?: string;
  initialCaption?: string;
  lookup?: (name: string) => Promise<CompoundHit>;
  onSave(svg: string, caption: string): void;
  onCancel(): void;
}) {
  const [spec, setSpec] = useState<ChemSpec>({ items: [] });
  const [caption, setCaption] = useState(props.initialCaption ?? "");
  const [ready, setReady] = useState(false);
  const [preview, setPreview] = useState<RenderResult | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [between, setBetween] = useState(false);
  const [pending, setPending] = useState<Pick[]>([]);
  const [sub, setSub] = useState<SubDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 開啟：讀既有化學圖的 JSON，SMILES 分子換成 molfile
  useEffect(() => {
    let alive = true;
    (async () => {
      const meta = props.initialSvg ? readFigureMeta(props.initialSvg) : null;
      const base: ChemSpec = meta?.origin === "chem" && meta.chem ? meta.chem : { items: [] };
      const rdkit = await loadRDKit();
      const { spec: s, errors } = normalizeForEditing(rdkit, base);
      if (!alive) return;
      setSpec(s);
      if (errors.length) setNotice(errors.join("；"));
      setReady(true);
    })().catch((e: unknown) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 即時預覽
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    if (!spec.items.length) {
      setPreview(null);
      return;
    }
    renderChem(spec)
      .then((r) => alive && setPreview(r))
      .catch((e: unknown) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [spec, ready]);

  const update = (next: ChemSpec, removed = 0) => {
    setSpec(next);
    if (removed) setNotice(`有 ${removed} 個箭頭或標記指到的原子已經不在了，已一併移除。`);
  };

  // ---- 項目 ----
  const addItem = (it: ChemItem) => update({ ...spec, items: [...spec.items, it] });
  const setItem = (index: number, it: ChemItem) => update({ ...spec, items: spec.items.map((x, i) => (i === index ? it : x)) });

  const saveMolecule = (index: number | null, r: MoleculeResult) => {
    const base = { molfile: r.molfile, label: r.label, bracket: r.bracket, showCIP: r.showCIP };
    if (index === null) {
      addItem({ type: "mol", id: newMolId(spec), ...base });
    } else {
      const old = spec.items[index] as MolItem;
      const next: MolItem = { type: "mol", id: old.id, ...base };
      const items = spec.items.map((x, i) => (i === index ? next : x));
      const map = r.edited && old.molfile && old.molfile !== r.molfile ? remapAtoms(old.molfile, r.molfile) : old.molfile === r.molfile ? null : new Map<number, number>();
      if (map === null) update({ ...spec, items });
      else {
        const res = remapMolecule({ ...spec, items }, old.id, map);
        update(res.spec, res.removed);
      }
    }
    setSub(null);
  };

  // ---- 機構工具 ----
  const toggleAnnotation = (ref: AtomRef, patch: (a: Annotation) => Annotation) => {
    const list = [...(spec.annotations ?? [])];
    const i = list.findIndex((a) => a.mol === ref.mol && a.atom === ref.atom);
    const cur = i >= 0 ? list[i] : { mol: ref.mol, atom: ref.atom };
    const next = patch(cur);
    const empty = !next.lonePairs && !next.partial && !next.radical && !next.note;
    if (i >= 0) {
      if (empty) list.splice(i, 1);
      else list[i] = next;
    } else if (!empty) list.push(next);
    update({ ...spec, annotations: list });
  };

  const onPick = (p: Pick) => {
    if (tool === "select") return;
    if (tool === "lone" || tool === "plus" || tool === "minus" || tool === "radical") {
      if ("bond" in p) return;
      toggleAnnotation(p, (a) => {
        if (tool === "lone") return { ...a, lonePairs: ((a.lonePairs ?? 0) + 1) % 4 || undefined };
        if (tool === "radical") return { ...a, radical: a.radical ? undefined : true };
        const sign = tool === "plus" ? "+" : "-";
        return { ...a, partial: a.partial === sign ? undefined : sign };
      });
      return;
    }
    // 電子箭頭：起點 → 終點（形成新鍵時，終點是兩個原子）
    const picks = [...pending, p];
    const need = between ? 3 : 2;
    if (picks.length === 1) {
      setPending(picks);
      return;
    }
    if (between && "bond" in p) {
      setNotice("「形成新鍵」的終點要點兩個原子。");
      return;
    }
    if (picks.length < need) {
      setPending(picks);
      return;
    }
    const from = picks[0];
    const to = between ? { between: [picks[1] as AtomRef, picks[2] as AtomRef] as [AtomRef, AtomRef] } : picks[1];
    const arrow: ElectronArrow = { from, to, ...(tool === "single" ? { kind: "single" as const } : {}) };
    update({ ...spec, electrons: [...(spec.electrons ?? []), arrow] });
    setPending([]);
  };

  const removeElectron = (i: number) => update({ ...spec, electrons: (spec.electrons ?? []).filter((_, k) => k !== i) });
  const removeAnnotation = (i: number) => update({ ...spec, annotations: (spec.annotations ?? []).filter((_, k) => k !== i) });
  const bendElectron = (i: number) =>
    update({
      ...spec,
      electrons: (spec.electrons ?? []).map((e, k) => (k === i ? { ...e, bend: e.bend === "left" ? "right" : e.bend === "right" ? undefined : "left" } : e)),
    });

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const r = await renderChem(spec);
      if (r.warnings.length) throw new Error(r.warnings.join("；"));
      const svg = wrapFigure(r.svg, {
        format: "wb-figure",
        version: 1,
        origin: "chem",
        caption: caption.trim() || "化學圖",
        chem: { ...spec, caption: caption.trim() || undefined },
        createdBy: "student",
        createdAt: new Date().toISOString(),
      });
      props.onSave(svg, caption.trim() || "化學圖");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const isPending = (a: AtomHit | BondHit) =>
    pending.some((p) => ("bond" in p ? "a" in a && p.mol === a.mol && p.bond[0] === a.refA && p.bond[1] === a.refB : "ref" in a && p.mol === a.mol && p.atom === a.ref));

  const bondHits = useMemo(() => {
    if (!preview) return [];
    return preview.bonds.map((b) => {
      const A = preview.atoms.find((a) => a.mol === b.mol && a.index === b.a)!;
      const B = preview.atoms.find((a) => a.mol === b.mol && a.index === b.b)!;
      return { b, x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
    });
  }, [preview]);

  const editIndex = sub && sub.kind !== "mol" && sub.kind !== "3d" ? sub.index : -1;
  const editing = editIndex >= 0 ? spec.items[editIndex] : null;

  return (
    <div className="modal-backdrop chem-editor-backdrop">
      <div className="modal chem-editor" role="dialog" aria-modal="true" aria-label="化學圖">
        <div className="modal-head">
          <h3>⚗ 化學圖（反應式、機構、投影式）</h3>
        </div>
        <div className="chem-editor-body">
          <aside className="chem-items">
            <div className="chem-add">
              <button type="button" className="btn small primary" onClick={() => setSub({ kind: "mol", index: null })}>
                ＋ 分子
              </button>
              <button type="button" className="btn small" onClick={() => addItem({ type: "plus" })}>
                ＋ 加號
              </button>
              <button type="button" className="btn small" onClick={() => addItem({ type: "arrow", kind: "forward" })}>
                ＋ 箭頭
              </button>
              <button type="button" className="btn small" onClick={() => addItem({ type: "text", text: "文字" })}>
                ＋ 文字
              </button>
              <button type="button" className="btn small" onClick={() => addItem({ type: "break" })}>
                ＋ 換列
              </button>
              <select
                className="btn small"
                value=""
                onChange={(e) => {
                  const k = e.target.value as ProjectionItem["projection"];
                  if (k) addItem({ ...PROJECTION_DEFAULTS[k] });
                }}
              >
                <option value="">＋ 投影式…</option>
                {(Object.keys(PROJECTION_LABEL) as Array<ProjectionItem["projection"]>).map((k) => (
                  <option key={k} value={k}>
                    {PROJECTION_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <ol className="chem-item-list">
              {spec.items.map((it, i) => (
                <li key={i}>
                  <span className="chem-item-text">{itemSummary(it)}</span>
                  <span className="chem-item-actions">
                    {it.type !== "plus" && it.type !== "break" && (
                      <button
                        type="button"
                        className="icon-btn small"
                        title="編輯"
                        onClick={() => setSub(it.type === "mol" ? { kind: "mol", index: i } : it.type === "arrow" ? { kind: "arrow", index: i } : it.type === "text" ? { kind: "text", index: i } : { kind: "projection", index: i })}
                      >
                        ✎
                      </button>
                    )}
                    {it.type === "mol" && (
                      <button type="button" className="icon-btn small" title="3D 模型" onClick={() => setSub({ kind: "3d", index: i })}>
                        🧊
                      </button>
                    )}
                    <button type="button" className="icon-btn small" title="上移" disabled={i === 0} onClick={() => update(moveItem(spec, i, -1))}>
                      ↑
                    </button>
                    <button type="button" className="icon-btn small" title="下移" disabled={i === spec.items.length - 1} onClick={() => update(moveItem(spec, i, 1))}>
                      ↓
                    </button>
                    <button
                      type="button"
                      className="icon-btn small"
                      title="刪除"
                      onClick={() => {
                        const r = removeItem(spec, i);
                        update(r.spec, r.removed);
                      }}
                    >
                      🗑
                    </button>
                  </span>
                </li>
              ))}
            </ol>
            {!spec.items.length && ready && <p className="muted small">先加入分子、箭頭等項目，依閱讀順序排列；「換列」可以把多步驟機構排成好幾列。</p>}
          </aside>

          <section className="chem-canvas">
            <div className="chem-tools" role="toolbar" aria-label="機構工具">
              {TOOLS.map(([t, label, title]) => (
                <button
                  key={t}
                  type="button"
                  className={`chip ${tool === t ? "on" : ""}`}
                  title={title}
                  onClick={() => {
                    setTool(t);
                    setPending([]);
                  }}
                >
                  {label}
                </button>
              ))}
              {(tool === "pair" || tool === "single") && (
                <label className="inline-check small">
                  <input
                    type="checkbox"
                    checked={between}
                    onChange={(e) => {
                      setBetween(e.target.checked);
                      setPending([]);
                    }}
                  />{" "}
                  終點在兩原子之間（形成新鍵）
                </label>
              )}
            </div>
            {pending.length > 0 && (
              <p className="chem-pending small">
                起點：{pickLabel(pending[0], preview?.atoms ?? [])}
                {pending[1] ? `、${pickLabel(pending[1], preview?.atoms ?? [])}` : ""}　→ 請點{between && pending.length < 3 ? (pending.length === 1 ? "第一個終點原子" : "第二個終點原子") : "終點（原子或鍵）"}
                <button type="button" className="btn small" onClick={() => setPending([])}>
                  取消
                </button>
              </p>
            )}
            <div className={`chem-preview ${tool !== "select" ? "picking" : ""}`}>
              {preview ? (
                <div className="chem-stack">
                  <div dangerouslySetInnerHTML={{ __html: preview.svg }} />
                  {tool !== "select" && (
                    <svg className="chem-hit" viewBox={`0 0 ${preview.width} ${preview.height}`} width={preview.width} height={preview.height}>
                      {(tool === "pair" || tool === "single") &&
                        bondHits.map(({ b, x, y }) => (
                          <circle
                            key={`b-${b.mol}-${b.a}-${b.b}`}
                            cx={x}
                            cy={y}
                            r={6}
                            className={`hit-bond ${isPending(b) ? "on" : ""}`}
                            onClick={() => onPick({ mol: b.mol, bond: [b.refA, b.refB] })}
                          >
                            <title>{`鍵 ${b.refA}-${b.refB}`}</title>
                          </circle>
                        ))}
                      {preview.atoms.map((a) => (
                        <circle key={`a-${a.mol}-${a.index}`} cx={a.x} cy={a.y} r={Math.max(8, a.r + 2)} className={`hit-atom ${isPending(a) ? "on" : ""}`} onClick={() => onPick({ mol: a.mol, atom: a.ref })}>
                          <title>{`${a.symbol}${a.ref}`}</title>
                        </circle>
                      ))}
                    </svg>
                  )}
                </div>
              ) : (
                <p className="muted">{ready ? "預覽會顯示在這裡。" : "化學引擎載入中…"}</p>
              )}
            </div>
            {preview?.warnings.length ? <ul className="render-error reaction-errors">{preview.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}
            <div className="chem-lists">
              {(spec.electrons ?? []).length > 0 && (
                <div>
                  <div className="muted small">電子箭頭</div>
                  <ol>
                    {(spec.electrons ?? []).map((e, i) => (
                      <li key={i}>
                        {e.kind === "single" ? "魚鉤" : "雙鉤"}：{pickLabel(e.from, preview?.atoms ?? [])} → {pickLabel(e.to as Pick, preview?.atoms ?? [])}
                        <button type="button" className="icon-btn small" title="換彎曲方向" onClick={() => bendElectron(i)}>
                          ↺
                        </button>
                        <button type="button" className="icon-btn small" title="刪除" onClick={() => removeElectron(i)}>
                          🗑
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {(spec.annotations ?? []).length > 0 && (
                <div>
                  <div className="muted small">標記</div>
                  <ol>
                    {(spec.annotations ?? []).map((a, i) => (
                      <li key={i}>
                        {pickLabel(a, preview?.atoms ?? [])}：{[a.lonePairs && `孤對電子 ${a.lonePairs}`, a.partial && `δ${a.partial === "+" ? "＋" : "－"}`, a.radical && "自由基", a.note].filter(Boolean).join("、")}
                        <button type="button" className="icon-btn small" title="刪除" onClick={() => removeAnnotation(i)}>
                          🗑
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          </section>
        </div>
        {notice && (
          <p className="chem-notice small">
            ℹ {notice}{" "}
            <button type="button" className="btn small" onClick={() => setNotice(null)}>
              知道了
            </button>
          </p>
        )}
        {error && <p className="warn chem-notice">{error}</p>}
        <div className="modal-foot">
          <label className="caption-field">
            圖說
            <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="例如：醯氯的加成－脫去機構" maxLength={60} />
          </label>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onCancel}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={!spec.items.length || saving || !ready} onClick={() => void save()}>
            完成並存檔
          </button>
        </div>
      </div>

      {sub?.kind === "mol" && (
        <MoleculeDialog
          initial={sub.index === null ? undefined : (spec.items[sub.index] as MolItem)}
          lookup={props.lookup}
          onClose={() => setSub(null)}
          onSave={(r) => saveMolecule(sub.index, r)}
        />
      )}
      {sub?.kind === "3d" && (
        <Viewer3D
          input={(spec.items[sub.index] as MolItem).molfile ?? (spec.items[sub.index] as MolItem).smiles ?? ""}
          title={`3D 模型：分子 ${(spec.items[sub.index] as MolItem).id}`}
          onClose={() => setSub(null)}
        />
      )}
      {editing && (
        <div className="modal-backdrop chem-sub">
          <div className="modal" role="dialog" aria-modal="true" aria-label="編輯項目">
            <div className="modal-head">
              <h3>✎ {itemSummary(editing)}</h3>
            </div>
            <div className="modal-body">
              {editing.type === "arrow" && (
                <div className="chem-arrow-form">
                  <label>
                    箭頭
                    <select value={editing.kind ?? "forward"} onChange={(e) => setItem(editIndex, { ...editing, kind: e.target.value as ArrowItem["kind"] })}>
                      <option value="forward">→ 反應</option>
                      <option value="equilibrium">⇌ 可逆平衡</option>
                      <option value="resonance">↔ 共振</option>
                      <option value="retro">⇒ 逆合成</option>
                    </select>
                  </label>
                  <label>
                    上方（試劑、催化劑）
                    <input value={editing.above ?? ""} onChange={(e) => setItem(editIndex, { ...editing, above: e.target.value || undefined })} placeholder="例如 H2SO4、1) O3; 2) Zn" />
                  </label>
                  <label>
                    下方（條件、溶劑）
                    <input value={editing.below ?? ""} onChange={(e) => setItem(editIndex, { ...editing, below: e.target.value || undefined })} placeholder="例如 Δ、THF, -78 °C" />
                  </label>
                  <p className="muted small">數字接在元素後面會變下標（H2SO4 → H₂SO₄），結尾的 +、- 變上標；「;」分行。</p>
                </div>
              )}
              {editing.type === "text" && <input className="full" value={editing.text} onChange={(e) => setItem(editIndex, { ...editing, text: e.target.value })} autoFocus />}
              {editing.type === "projection" && <ProjectionForm value={editing} onChange={(v) => setItem(editIndex, v)} />}
            </div>
            <div className="modal-foot">
              <div className="spacer" />
              <button type="button" className="btn primary" onClick={() => setSub(null)}>
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
