// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案視窗、手寫草稿的選取工具列（SPEC §11.2、§12.6）：選取圖形時固定在畫布上方，小圖示按鈕（點得準就好，不占版面），
 * 滑鼠移上去有說明。依選到的圖形再顯示增減點、箭頭、畫法、旋轉／縮放；選了一個節點時多一組「尖角／圓順」。
 * 只選一個圖形時有變正的按鈕（§11.2.4：正方形、正圓、正三角形、直角、等腰、正多邊形、擺正）。
 */
import { Fragment } from "react";
import type { FillState } from "./fill";
import type { StrokeState } from "./lineStyle";
import { REGULAR_LABELS, type RegularAction } from "./regularize";
import { POINT_LIMITS, type ShapeKind } from "./shapes";

export interface PolyInfo {
  kind: ShapeKind;
  closed: boolean;
  /** 每一段的畫法：全部直線、全部曲線、混合 */
  segs: "line" | "curve" | "mixed";
  /** 整條是正圓弧（剛好 3 點的開放線） */
  arc: boolean;
  /** 可以改成正圓弧（開放、剛好 3 點） */
  arcAvailable: boolean;
  arrowStart: boolean;
  arrowEnd: boolean;
  boxMode: boolean;
  points: number;
  /** 選取中的節點 */
  node?: {
    index: number;
    /** 可以設定尖角／圓順（前後都有段、至少一段是曲線） */
    settable: boolean;
    join: "corner" | "smooth";
    /** 可以刪掉（點數夠） */
    removable: boolean;
  };
}

export interface SelectionInfo {
  count: number;
  /** 選到一張可以裁切的圖片（插入的圖片、AI 產圖與美化的結果） */
  image?: boolean;
  poly?: PolyInfo;
  /** 選到可以填色的封閉圖形 */
  fill?: FillState;
  /** 選到可以改線型、線寬的圖形（看第一個） */
  stroke?: StrokeState;
  /** 只選一個圖形時，變正的按鈕（regularize.ts） */
  regular?: RegularAction[];
}

export interface PolyActions {
  addPoint(): void;
  removePoint(): void;
  toggleArrow(end: "start" | "end"): void;
  /** 每一段都改成直線或曲線 */
  setAllSegs(kind: "line" | "curve"): void;
  toggleArc(): void;
  /** 選取中的節點改成尖角或圓順 */
  setJoin(kind: "corner" | "smooth"): void;
  toggleBox(): void;
}

export default function SelectionBar(p: {
  info: SelectionInfo | null;
  canPaste?: boolean;
  onDelete(): void;
  /** 複製、剪下、貼上、再製、上下層：手寫草稿一次只有一個可以編輯的圖形，不提供（不給就不顯示） */
  onCopy?(): void;
  onCut?(): void;
  onPaste?(): void;
  onDuplicate?(): void;
  onFront?(): void;
  onBack?(): void;
  /** 裁切選到的圖片 */
  onCrop?(): void;
  /** 變正（不給就不顯示變正的按鈕） */
  onRegular?(action: RegularAction): void;
  poly: PolyActions;
}) {
  const info = p.info;
  if (!info) return <div className="fe-selbar empty" aria-hidden />;
  const poly = info.poly;
  const btn = (label: string, title: string, onClick: () => void, opts: { on?: boolean; disabled?: boolean; danger?: boolean } = {}) => (
    <button
      type="button"
      className={`fe-sel ${opts.on ? "on" : ""} ${opts.danger ? "danger" : ""}`}
      title={title}
      aria-label={title}
      aria-pressed={opts.on === undefined ? undefined : opts.on}
      disabled={opts.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const [min, max] = poly ? POINT_LIMITS[poly.kind] : [0, 0];
  const node = poly?.node;
  const fixed = poly?.kind === "triangle";
  return (
    <div className="fe-selbar" role="toolbar" aria-label="選取的圖形">
      <span className="fe-sel-count">{info.count > 1 ? `已選 ${info.count} 個` : "已選取"}</span>
      {btn("🗑", "刪除（Delete）", p.onDelete, { danger: true })}
      {p.onCopy && btn("⧉", "複製（Ctrl+C）", p.onCopy)}
      {p.onCut && btn("✂", "剪下（Ctrl+X）", p.onCut)}
      {p.onPaste && btn("📋", "貼上（Ctrl+V）", p.onPaste, { disabled: !p.canPaste })}
      {p.onDuplicate && btn("⿻", "再製：複製一份放在旁邊（Ctrl+D）", p.onDuplicate)}
      {p.onFront && btn("⬆", "移到最上層", p.onFront)}
      {p.onBack && btn("⬇", "移到最下層", p.onBack)}
      {info.image && p.onCrop && (
        <>
          <span className="fe-sel-sep" />
          {btn("⬚ 裁切", "裁切這張圖片：拖拉範圍裁掉不要的部分（原圖保留，之後可以再調整）", p.onCrop)}
        </>
      )}
      {info.count === 1 && !!info.regular?.length && p.onRegular && (
        <>
          <span className="fe-sel-sep" />
          {info.regular.map((a) => (
            <Fragment key={a}>{btn(REGULAR_LABELS[a].label, REGULAR_LABELS[a].title, () => p.onRegular!(a))}</Fragment>
          ))}
        </>
      )}
      {poly && (
        <>
          <span className="fe-sel-sep" />
          {!fixed && (
            <>
              {btn(
                "＋點",
                node ? "在選取的點後面那一段中間加一個點" : poly.closed ? "加一個點（在最長的一段中間）；也可以在邊上按兩下" : "加一個點（在最長的一段中間）；也可以在線上按兩下",
                p.poly.addPoint,
                { disabled: poly.points >= max },
              )}
              {btn("－點", node ? "刪掉選取的點（Delete）" : "移除一個點（影響最小的那一個）；也可以在點上按兩下", p.poly.removePoint, {
                disabled: node ? !node.removable : poly.points <= min,
              })}
            </>
          )}
          {!poly.closed && (
            <>
              {btn("◀", "起點箭頭", () => p.poly.toggleArrow("start"), { on: poly.arrowStart })}
              {btn("▶", "終點箭頭", () => p.poly.toggleArrow("end"), { on: poly.arrowEnd })}
            </>
          )}
          {btn("╱", "每一段都改成直線（每一段中間的小方塊可以單獨切換）", () => p.poly.setAllSegs("line"), { on: !poly.arc && poly.segs === "line" })}
          {btn("〰", "每一段都改成曲線：平滑通過每一個點（每一段中間的小方塊可以單獨切換）", () => p.poly.setAllSegs("curve"), { on: !poly.arc && poly.segs === "curve" })}
          {!poly.closed && btn("◠", "圓弧：通過 3 個點的正圓弧（剛好 3 個點時可用）", p.poly.toggleArc, { on: poly.arc, disabled: !poly.arcAvailable })}
          {btn("⤢", poly.boxMode ? "回到拖曳頂點" : "旋轉／縮放整個圖形", p.poly.toggleBox, { on: poly.boxMode })}
          {node && (
            <>
              <span className="fe-sel-sep" />
              <span className="fe-sel-count">點 {node.index + 1}</span>
              {btn("∠ 尖角", node.settable ? "這個點是尖角：兩邊各自彎（愛心的尖端、D 字的角）" : "兩邊都是直線的點、線的兩端，一定是尖角", () => p.poly.setJoin("corner"), {
                on: node.join === "corner",
                disabled: !node.settable,
              })}
              {btn("⌒ 圓順", node.settable ? "這個點是圓順：兩邊平順地接起來（跑道的直道轉彎道）" : "兩邊都是直線的點、線的兩端，一定是尖角", () => p.poly.setJoin("smooth"), {
                on: node.join === "smooth",
                disabled: !node.settable,
              })}
            </>
          )}
        </>
      )}
    </div>
  );
}
