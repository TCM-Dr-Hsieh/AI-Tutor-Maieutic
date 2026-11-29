// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案編輯視窗的文字（SPEC §11，2026-11-25 定案）：字級與方框。
 *
 * - 方框：字的外面圍一個矩形框（框線用文字的顏色），可以加底色；內距是字級的 0.3 倍。畫布與存成的 SVG 都畫得出來，
 *   再打開時照樣可以改（box、boxFill 存在 Fabric 的資料裡）。
 * - 字級：拖拉縮放放開時把縮放換算回字級（字不會被拉扁，顯示的字級就是實際大小）；只留四個角的把手（等比例）。
 * 舊圖的 IText 照樣打開（沒有方框）；新放的文字是 WbText。
 */
import { ActiveSelection, classRegistry, IText, util, type Canvas, type FabricObject } from "fabric";

/** 預設的字級（小、中、大、特大）與範圍 */
export const TEXT_SIZES = [
  { label: "小", size: 16 },
  { label: "中", size: 24 },
  { label: "大", size: 32 },
  { label: "特大", size: 48 },
] as const;
export const TEXT_SIZE_RANGE = { min: 8, max: 200 } as const;

/** 方框的底色（無底色以外的淺色） */
export const BOX_FILLS = ["#ffffff", "#fef3c7", "#dbeafe", "#dcfce7", "#fce7f3", "#f3f4f6"] as const;

export const TEXT_FONT = "'Noto Sans TC','PingFang TC','Microsoft JhengHei',sans-serif";

/** 字級限制在範圍裡、取整數 */
export function clampTextSize(n: number): number {
  return Number.isFinite(n) ? Math.min(TEXT_SIZE_RANGE.max, Math.max(TEXT_SIZE_RANGE.min, Math.round(n))) : 24;
}

export class WbText extends IText {
  static type = "WbText";
  static customProperties = ["box", "boxFill"];

  /** 有沒有框線 */
  declare box: boolean;
  /** 底色（null：沒有） */
  declare boxFill: string | null;

  constructor(text: string, options: Record<string, unknown> = {}) {
    super(text, options);
    this.box ??= false;
    this.boxFill ??= null;
    // 方框畫在文字外面：不用快取（快取的大小照文字算，方框會被切掉）
    this.objectCaching = false;
    textControls(this);
  }

  /** 方框的內距與框線粗細（跟著字級） */
  boxMetrics(): { pad: number; line: number } {
    const fs = this.fontSize ?? 24;
    return { pad: Math.round(fs * 0.3), line: Math.max(1, Math.round(fs / 12)) };
  }

  hasBox(): boolean {
    return !!this.box || !!this.boxFill;
  }

  /** 方框在物件座標（以中心為原點）的範圍 */
  boxRect(): { x: number; y: number; w: number; h: number } {
    const { pad } = this.boxMetrics();
    return { x: -this.width / 2 - pad, y: -this.height / 2 - pad, w: this.width + pad * 2, h: this.height + pad * 2 };
  }

  _render(ctx: CanvasRenderingContext2D): void {
    if (this.hasBox()) {
      const r = this.boxRect();
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      if (this.boxFill) {
        ctx.fillStyle = this.boxFill;
        ctx.fill();
      }
      if (this.box) {
        ctx.lineWidth = this.boxMetrics().line;
        ctx.strokeStyle = (this.fill as string) || "#1f2937";
        ctx.stroke();
      }
      ctx.restore();
    }
    super._render(ctx);
  }

  /** 選取框、碰撞範圍包含方框（框線的地方點得到、拉框框得到） */
  _getTransformedDimensions(options?: Parameters<IText["_getTransformedDimensions"]>[0]): ReturnType<IText["_getTransformedDimensions"]> {
    const dim = super._getTransformedDimensions(options);
    if (!this.hasBox()) return dim;
    const { pad, line } = this.boxMetrics();
    const extra = (pad + line / 2) * 2;
    dim.x += extra * Math.abs(options?.scaleX ?? this.scaleX ?? 1);
    dim.y += extra * Math.abs(options?.scaleY ?? this.scaleY ?? 1);
    return dim;
  }

  _toSVG(): string[] {
    const out = super._toSVG();
    if (!this.hasBox()) return out;
    const r = this.boxRect();
    const n = (v: number) => Math.round(v * 100) / 100;
    const color = (this.fill as string) || "#1f2937";
    const rect = `\t\t<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.w)}" height="${n(r.h)}" fill="${this.boxFill ?? "none"}" stroke="${this.box ? color : "none"}" stroke-width="${this.boxMetrics().line}" />\n`;
    return [rect, ...out];
  }
}
classRegistry.setClass(WbText);

/** 文字只留四個角的把手（等比例縮放，字不會被拉扁） */
export function textControls(o: FabricObject): void {
  o.setControlsVisibility({ ml: false, mr: false, mt: false, mb: false });
}

/** 是不是文字（新的 WbText、舊圖的 IText） */
export function isText(o: FabricObject): o is IText {
  return o instanceof IText;
}

/**
 * 文字看到的縮放（文字自己的橫、直方向）：自己的，在多選裡再乘上群組的（多選一起縮放過時，ActiveSelection 有縮放）。
 * 群組的用整個變換矩陣和自己的矩陣拆出來的比，旋轉也算進去（第三輪複查：轉 90° 的文字被橫向拉寬時，拉的是它的直方向）。
 * 不在群組裡就是自己的縮放（第四輪複查：直接拆整個矩陣時，舊圖垂直斜切過的文字被當成縮放過，只選取再取消就改了字級）
 */
function shownScale(o: FabricObject): { x: number; y: number } {
  const own = { x: Math.abs(o.scaleX ?? 1) || 1, y: Math.abs(o.scaleY ?? 1) || 1 };
  if (!o.group) return own;
  const all = util.qrDecompose(o.calcTransformMatrix());
  const self = util.qrDecompose(o.calcOwnMatrix());
  const ratio = (a: number, b: number) => (Math.abs(b) > 1e-9 ? Math.abs(a) / Math.abs(b) : 1);
  return { x: own.x * ratio(all.scaleX, self.scaleX), y: own.y * ratio(all.scaleY, self.scaleY) };
}

/**
 * 拖拉縮放放開後：縮放換算回字級（字級 × 縮放），縮放回到 1。有改就回傳 true
 * （等比例：取上下的縮放；舊圖被拉扁過的照樣收回成等比例）
 */
export function bakeTextScale(o: FabricObject): boolean {
  if (!isText(o)) return false;
  const s = shownScale(o);
  if (Math.abs(s.x - 1) < 1e-6 && Math.abs(s.y - 1) < 1e-6) return false;
  setTextSize(o, clampTextSize((o.fontSize ?? 24) * s.y));
  return true;
}

/**
 * 改字級：看到的就是這個字級，中心不動。中心用所在群組的座標（多選時文字在 ActiveSelection 裡：
 * setPositionByOrigin 吃的是群組裡的座標，用畫布座標的中心會讓文字跑掉；複查）。
 * 多選一起縮放過（還選著）：文字自己的縮放抵掉群組的，取消選取後縮放回到 1（第二輪複查：群組的倍率原本又套在新字級上）。
 * 看到的縮放和自己的縮放成正比（橫對橫、直對直），所以自己的 ÷ 看到的，看到的就是 1（旋轉過的也是；第三輪複查）
 */
export function setTextSize(o: IText, size: number): void {
  const center = o.getRelativeCenterPoint();
  const s = shownScale(o);
  o.set({ fontSize: size, scaleX: Math.abs(o.scaleX ?? 1) / s.x, scaleY: Math.abs(o.scaleY ?? 1) / s.y });
  o.setPositionByOrigin(center, "center", "center");
  o.setCoords();
}

const SCALED = 1e-6;

/**
 * 拖拉縮放放開時把縮放換算回字級；多選一起縮放過的，取消選取時換算（Fabric 這時才把多選的縮放套到每段文字上）。
 * 只有縮放才換算：只選取再取消、移動、旋轉、打字都不動（第四輪複查：舊圖斜切、拉扁過的文字只選取再取消就被改了字級，
 * 又沒有復原步驟）。換算了就呼叫 changed（重畫）；要在記下復原步驟之前登記
 */
export function bakeTextScaleOnResize(canvas: Canvas, changed: () => void): void {
  canvas.on("object:modified", (opt) => {
    const t = (opt as { target?: FabricObject }).target;
    if (t && opt.action?.startsWith("scale") && bakeTextScale(t)) changed();
  });
  let scaledSelection = false;
  canvas.on("before:selection:cleared", (opt) => {
    const a = opt.deselected?.[0];
    scaledSelection = a instanceof ActiveSelection && (Math.abs(a.scaleX - 1) > SCALED || Math.abs(a.scaleY - 1) > SCALED);
  });
  canvas.on("selection:cleared", (opt) => {
    const bake = scaledSelection;
    scaledSelection = false;
    if (bake && (opt.deselected ?? []).map((o) => bakeTextScale(o)).some(Boolean)) changed();
  });
}

/** 選到的文字看到的字級（都一樣時；沒有文字或不一樣時 null） */
export function sharedTextSize(objs: FabricObject[]): number | null {
  const sizes = objs.filter(isText).map((o) => Math.round((o.fontSize ?? 24) * shownScale(o).y));
  return sizes.length && sizes.every((s) => s === sizes[0]) ? sizes[0] : null;
}

/**
 * 舊圖的文字（IText）在打開時換成 WbText（沒有方框），才能加方框：Fabric 的資料裡把 type 換掉（群組裡的也換）
 */
export function upgradeTextObjects<T>(json: T): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const o = { ...(v as Record<string, unknown>) };
    if (o.type === "IText" || o.type === "i-text") o.type = WbText.type;
    if (Array.isArray(o.objects)) o.objects = o.objects.map(walk);
    return o;
  };
  return walk(json) as T;
}

/** 選到的文字的方框設定（第一個 WbText 的；沒有時 null） */
export function sharedTextBox(objs: FabricObject[]): { box: boolean; fill: string | null } | null {
  const t = objs.find((o): o is WbText => o instanceof WbText);
  return t ? { box: !!t.box, fill: t.boxFill ?? null } : null;
}
