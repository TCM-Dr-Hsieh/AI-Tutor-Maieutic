/**
 * 圖案視窗的選取工具列（SPEC §11.2）：選取圖形時固定在畫布上方，小圖示按鈕（點得準就好，不占版面），
 * 滑鼠移上去有說明。依選到的圖形再顯示增減點、箭頭、畫法、旋轉／縮放。
 */
import type { CurveMode } from "./curves";
import { POINT_LIMITS, type ShapeKind } from "./shapes";

export interface SelectionInfo {
  count: number;
  /** 選到一張可以裁切的圖片（插入的圖片、AI 產圖與美化的結果） */
  image?: boolean;
  poly?: { kind: ShapeKind; closed: boolean; curve: CurveMode; arrowStart: boolean; arrowEnd: boolean; boxMode: boolean; points: number };
}

export interface PolyActions {
  addPoint(): void;
  removePoint(): void;
  toggleArrow(end: "start" | "end"): void;
  setCurve(c: CurveMode): void;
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
      disabled={opts.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const [min, max] = poly ? POINT_LIMITS[poly.kind] : [0, 0];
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
      {poly && (
        <>
          <span className="fe-sel-sep" />
          {poly.kind !== "triangle" && (
            <>
              {btn("＋點", poly.closed ? "加一個頂點（在最長的邊中間）；也可以在邊上按兩下" : "加一個點（在最長的一段中間）；也可以在線上按兩下", p.poly.addPoint, { disabled: poly.points >= max })}
              {btn("－點", "移除一個點（影響最小的那一個）；也可以在點上按兩下", p.poly.removePoint, { disabled: poly.points <= min })}
            </>
          )}
          {!poly.closed && (
            <>
              {btn("◀", "起點箭頭", () => p.poly.toggleArrow("start"), { on: poly.arrowStart })}
              {btn("▶", "終點箭頭", () => p.poly.toggleArrow("end"), { on: poly.arrowEnd })}
            </>
          )}
          {poly.kind !== "triangle" && (
            <>
              {btn("╱", poly.closed ? "直的邊" : "直線（折線）", () => p.poly.setCurve("straight"), { on: poly.curve === "straight" })}
              {btn("〰", poly.closed ? "平滑的邊" : "曲線：平滑通過每一個點", () => p.poly.setCurve("smooth"), { on: poly.curve === "smooth" || (poly.curve === "arc" && (poly.closed || poly.points !== 3)) })}
              {!poly.closed && btn("◠", "圓弧：通過 3 個點的正圓弧（剛好 3 個點時可用）", () => p.poly.setCurve("arc"), { on: poly.curve === "arc" && poly.points === 3, disabled: poly.points !== 3 })}
            </>
          )}
          {btn("⤢", poly.boxMode ? "回到拖曳頂點" : "旋轉／縮放整個圖形", p.poly.toggleBox, { on: poly.boxMode })}
        </>
      )}
    </div>
  );
}
