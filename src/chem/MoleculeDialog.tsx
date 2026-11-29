// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 新增或修改一個分子：用 Ketcher 畫、輸入 SMILES、或用英文名稱查 PubChem。
 * 一律存成 molfile（保留座標）；修改既有分子時，呼叫端依位置重新對應原子編號。
 */
import { lazy, Suspense, useState } from "react";
import { describeSmiles, type MolCheck } from "./engine";
import { smilesToMolfile } from "./editorModel";
import type { KetcherHandle } from "./KetcherPane";
import { hasCjk, type CompoundHit } from "./pubchem";
import { loadRDKit, readMol } from "./rdkit";
import type { MolItem } from "./spec";

const KetcherPane = lazy(() => import("./KetcherPane"));

type Tab = "draw" | "smiles" | "name";

export interface MoleculeResult {
  molfile: string;
  label?: string;
  bracket?: MolItem["bracket"];
  showCIP?: boolean;
  /** 結構是用 Ketcher 改的（可以依位置重新對應原子）；false = 整個換掉 */
  edited: boolean;
}

export default function MoleculeDialog(props: {
  initial?: MolItem;
  lookup?: (name: string) => Promise<CompoundHit>;
  onSave(r: MoleculeResult): void;
  onClose(): void;
}) {
  const init = props.initial;
  const [tab, setTab] = useState<Tab>("draw");
  const [ketcher, setKetcher] = useState<KetcherHandle | null>(null);
  const [smiles, setSmiles] = useState(init?.smiles ?? "");
  const [check, setCheck] = useState<MolCheck | null>(null);
  const [name, setName] = useState("");
  const [hit, setHit] = useState<CompoundHit | null>(null);
  const [label, setLabel] = useState(init?.label ?? "");
  const [bracket, setBracket] = useState<"" | "intermediate" | "ts">(init?.bracket ?? "");
  const [showCIP, setShowCIP] = useState(!!init?.showCIP);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const common = { label: label.trim() || undefined, bracket: bracket || undefined, showCIP: showCIP || undefined };

  const checkSmiles = async (s: string) => {
    setSmiles(s);
    setCheck(s.trim() ? await describeSmiles(s.trim()) : null);
  };

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      const rdkit = await loadRDKit();
      if (tab === "draw") {
        if (!ketcher) throw new Error("結構編輯器還在載入。");
        if (ketcher.isEmpty()) throw new Error("還沒有畫任何結構。");
        const molfile = await ketcher.getMolfile();
        const mol = readMol(rdkit, molfile);
        if (!mol) throw new Error("這個結構讀不出來，請檢查有沒有不合理的價數。");
        mol.delete();
        props.onSave({ molfile, edited: !!init, ...common });
        return;
      }
      const s = (tab === "name" ? hit?.smiles : smiles)?.trim() ?? "";
      if (!s) throw new Error(tab === "name" ? "請先查詢並選定一個化合物。" : "請輸入 SMILES。");
      const molfile = smilesToMolfile(rdkit, s);
      if (!molfile) throw new Error(`SMILES 讀不出來：${s}`);
      props.onSave({ molfile, edited: false, ...common });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const lookup = async () => {
    if (!props.lookup) return;
    setError(null);
    setHit(null);
    setBusy(true);
    try {
      setHit(await props.lookup(name));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop chem-sub">
      <div className="modal wide mol-dialog" role="dialog" aria-modal="true" aria-label="分子">
        <div className="modal-head">
          <h3>⬡ {init ? "修改分子" : "新增分子"}</h3>
        </div>
        <div className="modal-body">
          <div className="tabs">
            <button type="button" className={tab === "draw" ? "on" : ""} onClick={() => setTab("draw")}>
              畫結構
            </button>
            <button type="button" className={tab === "smiles" ? "on" : ""} onClick={() => setTab("smiles")}>
              SMILES
            </button>
            <button type="button" className={tab === "name" ? "on" : ""} onClick={() => setTab("name")}>
              名稱查詢
            </button>
          </div>
          {tab === "draw" && (
            <Suspense fallback={<p className="muted">結構編輯器載入中…（第一次需要幾秒）</p>}>
              <KetcherPane initial={init?.molfile ?? init?.smiles} onReady={setKetcher} onError={(m) => setError(m)} />
              <p className="muted small">修改既有分子時，沒動到的原子上的箭頭與標記會保留；刪掉的原子上的會一併移除。</p>
            </Suspense>
          )}
          {tab === "smiles" && (
            <div className="mol-smiles">
              <input className="mono full big" value={smiles} onChange={(e) => void checkSmiles(e.target.value)} placeholder="例如 CC(=O)OCC（乙酸乙酯）" autoFocus />
              {check && (check.ok ? <p className="ok-text small">✓ {check.formula}｜分子量 {check.mw}{check.cip.length ? `｜${check.cip.map((c) => c.label).join("、")}` : ""}</p> : <p className="warn small">{check.error}</p>)}
              <p className="muted small">用 SMILES 換掉結構時，原本指到這個分子的箭頭與標記會移除。</p>
            </div>
          )}
          {tab === "name" && (
            <div className="mol-smiles">
              {props.lookup ? (
                <>
                  <div className="row">
                    <input
                      className="full"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void lookup()}
                      placeholder="英文名稱，例如 benzaldehyde、ethyl acetate"
                    />
                    <button type="button" className="btn primary" disabled={busy || !name.trim()} onClick={() => void lookup()}>
                      查詢
                    </button>
                  </div>
                  {hasCjk(name) && <p className="warn small">PubChem 只接受英文名稱。</p>}
                  {hit && (
                    <p className="small">
                      ✓ {hit.iupac || hit.name}｜{hit.formula}｜<code>{hit.smiles}</code>
                    </p>
                  )}
                  <p className="muted small">會把化合物名稱送到 PubChem（美國國家醫學圖書館）查詢，需要網路。</p>
                </>
              ) : (
                <p className="muted">名稱查詢已在設定中關閉。</p>
              )}
            </div>
          )}
          <div className="mol-options">
            <label>
              化合物編號
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如 1、2a（選填）" />
            </label>
            <label>
              括號
              <select value={bracket} onChange={(e) => setBracket(e.target.value as typeof bracket)}>
                <option value="">無</option>
                <option value="intermediate">中間體 [ ]</option>
                <option value="ts">過渡態 [ ]‡</option>
              </select>
            </label>
            <label className="inline-check">
              <input type="checkbox" checked={showCIP} onChange={(e) => setShowCIP(e.target.checked)} /> 標出 R/S、E/Z
            </label>
          </div>
          {error && <p className="warn">{error}</p>}
        </div>
        <div className="modal-foot">
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
