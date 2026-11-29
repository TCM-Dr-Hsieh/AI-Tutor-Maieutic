// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 3D 分子模型（SPEC §9.1.5）：OpenChemLib 產生 3D 構形，3Dmol.js（BSD-3）顯示，可以旋轉、切換樣式。
 */
import { useEffect, useRef, useState } from "react";
import Modal from "../components/Modal";
import { conformerMolfile } from "./conformer";

type Style = "ballstick" | "stick" | "sphere";

const STYLES: Array<[Style, string]> = [
  ["ballstick", "球棍"],
  ["stick", "棒狀"],
  ["sphere", "空間填充"],
];

export default function Viewer3D(props: { input: string; title: string; onClose(): void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<{ setStyle(sel: object, style: object): void; render(): void; spin(on: boolean | string): void } | null>(null);
  const [style, setStyle] = useState<Style>("ballstick");
  const [spin, setSpin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [molfile, mod] = await Promise.all([conformerMolfile(props.input), import("3dmol")]);
      if (!alive || !hostRef.current) return;
      // 3Dmol 是 CommonJS 套件：開發模式下函式在 default 裡
      const $3Dmol = ((mod as unknown as { default?: typeof mod }).default ?? mod) as typeof mod;
      const viewer = $3Dmol.createViewer(hostRef.current, { backgroundColor: "white" });
      viewer.addModel(molfile, "sdf");
      viewerRef.current = viewer as unknown as typeof viewerRef.current;
      applyStyle("ballstick");
      viewer.zoomTo();
      viewer.render();
      setLoading(false);
    })().catch((e: unknown) => {
      if (alive) {
        setError((e as Error).message);
        setLoading(false);
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.input]);

  function applyStyle(s: Style) {
    const v = viewerRef.current;
    if (!v) return;
    const styles: Record<Style, object> = {
      ballstick: { stick: { radius: 0.15 }, sphere: { scale: 0.25 } },
      stick: { stick: { radius: 0.2 } },
      sphere: { sphere: {} },
    };
    v.setStyle({}, styles[s]);
    v.render();
  }

  return (
    <Modal title={`🧊 ${props.title}`} onClose={props.onClose} wide>
      <div className="viewer3d-bar">
        {STYLES.map(([s, label]) => (
          <button
            key={s}
            type="button"
            className={`chip ${style === s ? "on" : ""}`}
            onClick={() => {
              setStyle(s);
              applyStyle(s);
            }}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className={`chip ${spin ? "on" : ""}`}
          onClick={() => {
            const next = !spin;
            setSpin(next);
            viewerRef.current?.spin(next ? "y" : false);
          }}
        >
          旋轉
        </button>
        <span className="muted small">拖曳可以旋轉、滾輪縮放。構形由 OpenChemLib 計算，僅供參考。</span>
      </div>
      {error && <p className="warn">{error}</p>}
      {loading && !error && <p className="muted">計算 3D 構形中…</p>}
      <div ref={hostRef} className="viewer3d" />
    </Modal>
  );
}
