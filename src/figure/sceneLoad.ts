// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案視窗的載入與複製（SPEC §11.2.6，2026-11-30 重構）：
 * 圖片讀進來之後留在記憶體裡（照來源記），復原、重做、兩指縮放的撤回、剪下／複製／貼上／再製都直接用，
 * 不重新解碼——一按就完成，沒有「載入中」的空檔，也不會因為圖片讀不進來而失敗。
 * 記憶體裡沒有的（群組裡的圖片、加了濾鏡的圖片）照 Fabric 原本的方式讀（備用路徑）。
 */
import { ActiveSelection, classRegistry, FabricImage, Group, util, type Canvas, type FabricObject } from "fabric";

/** 有幾個東西：群組、多選算裡面的每一個 */
export function partCount(o: FabricObject): number {
  return o instanceof Group ? o.getObjects().reduce((n, x) => n + partCount(x), 0) : 1;
}

/** 存起來的資料裡有幾個東西（群組算裡面的每一個，和 partCount 對得上） */
export function savedPartCount(o: unknown): number {
  const objects = (o as { objects?: unknown } | null)?.objects;
  return Array.isArray(objects) ? objects.reduce((n: number, x) => n + savedPartCount(x), 0) : 1;
}

type ImageSource = HTMLImageElement | HTMLCanvasElement;

/** 讀進來過的圖片（照來源）：一個圖案視窗一份，關窗就放掉 */
export class DecodedImages {
  private readonly bySrc = new Map<string, ImageSource>();
  /** 記下 o 的圖片（群組裡的也算）；沒有加濾鏡的才記（加了濾鏡的畫的是濾過的那一份） */
  remember(o: FabricObject): void {
    if (o instanceof FabricImage) {
      if (hasFilters(o)) return;
      const el = o.getElement() as ImageSource | undefined;
      const src = o.getSrc();
      if (el && src) this.bySrc.set(src, el);
    } else if (o instanceof Group) o.getObjects().forEach((x) => this.remember(x));
  }
  /** 讀進來過的那一份；沒有就是 undefined（照 Fabric 原本的方式讀） */
  get(src: unknown): ImageSource | undefined {
    return typeof src === "string" ? this.bySrc.get(src) : undefined;
  }
  /**
   * 只留還用得到的（畫布上的、復原紀錄裡的）：退出復原紀錄的圖片放掉
   * （另一個 AI 第 21 次複查：原本一直留到關窗，反覆換大圖時越來越多）
   */
  retain(keep: Set<string>): void {
    for (const src of [...this.bySrc.keys()]) if (!keep.has(src)) this.bySrc.delete(src);
  }
  /** 記了幾張（測試用） */
  get size(): number {
    return this.bySrc.size;
  }
}

/** 這些物件（群組裡的也算）用到的圖片來源，加進 out */
export function imageSrcs(objs: FabricObject[], out = new Set<string>()): Set<string> {
  for (const o of objs) {
    if (o instanceof FabricImage) {
      const src = o.getSrc();
      if (src) out.add(src);
    } else if (o instanceof Group) imageSrcs(o.getObjects(), out);
  }
  return out;
}

function hasFilters(o: { filters?: unknown; resizeFilter?: unknown }): boolean {
  return (Array.isArray(o.filters) && o.filters.length > 0) || !!o.resizeFilter;
}

/** 用已經讀進來的圖片做出圖片物件（不重新解碼；其他照 Fabric 的 FabricImage.fromObject） */
async function imageFrom(el: ImageSource, saved: Record<string, unknown>): Promise<FabricImage> {
  const { filters: _f, resizeFilter: _r, crossOrigin: _c, type: _t, src, ...rest } = saved;
  const hydrated = await util.enlivenObjectEnlivables(rest);
  return new FabricImage(el as HTMLImageElement, { ...rest, src, ...hydrated } as never);
}

/** 存起來的一個物件 → 物件：讀進來過的圖片直接用；其他（和記憶體裡沒有的圖片）照 Fabric */
export function reviveObject(saved: Record<string, unknown>, images: DecodedImages): Promise<FabricObject> {
  const el = saved.type === FabricImage.type && !hasFilters(saved) ? images.get(saved.src) : undefined;
  if (el) return imageFrom(el, saved);
  return (classRegistry.getClass(saved.type as string) as unknown as { fromObject(o: unknown): Promise<FabricObject> }).fromObject(saved);
}

/**
 * 載入畫布內容（復原、重做、兩指縮放的撤回、打開舊圖），回傳略過了幾個（讀不進來的）。
 * 物件帶著穩定的編號（wbId，FigureEditor 放上畫布時給、跟著存下來）：沿用要編號和內容都一樣，
 * 兩個一模一樣的物件不會對錯（另一個 AI 第 21 次複查：原本只比內容，A 移到和 B 完全重疊再復原，把 A 當成 B）。
 * 和 Fabric 的 loadFromJSON 一樣先讀完所有東西才換畫布：strict（復原、重做）時有東西讀不進來（群組裡的也算）就算失敗，
 * 畫布不換（SPEC §11.2.5）。沒有變的物件照樣用畫布上原本的那一個，只換有變的：進行中的微調、換公式、裁切找得到原本那一個
 * （子 agent 第二輪複查：原本全部換成新的，微調等 AI 時按 ↶ 復原別的，結果被當成原圖刪掉了）。
 * 放在物件上：測試可以換成慢的或失敗的（模擬記憶體裡沒有、要重新讀的備用路徑）
 */
export const sceneLoader = {
  /** alive：讀完之後畫布還算數嗎（視窗關了、開發模式 StrictMode 掛兩次時的第一個畫布：不換、也不算失敗） */
  async load(canvas: Canvas, json: Record<string, unknown>, opts: { images: DecodedImages; strict: boolean; alive?: () => boolean }): Promise<number> {
    const { objects = [], ...serialized } = json as { objects?: Record<string, unknown>[] } & Record<string, unknown>;
    const { backgroundImage, background, overlayImage, overlay, clipPath } = serialized;
    // 先放開多選（Fabric 的 loadFromJSON 換畫布時也會）：每個物件回到畫布上的位置，才比得出有沒有變
    canvas.discardActiveObject();
    const unchanged = new Map<string, FabricObject[]>();
    const kept = canvas.getObjects().filter((o) => !o.excludeFromExport);
    const keptSaved = ((canvas.toObject(["wbData"] as never) as { objects?: unknown[] }).objects ?? []) as unknown[];
    keptSaved.forEach((saved, i) => {
      const key = JSON.stringify(saved);
      unchanged.set(key, [...(unchanged.get(key) ?? []), kept[i]]);
    });
    /** 和存的一模一樣的那一個（用掉就拿走：兩個一樣的物件各對各的） */
    const takeUnchanged = (saved: Record<string, unknown>): FabricObject | undefined => unchanged.get(JSON.stringify(saved))?.shift();
    const [results, extras] = await Promise.all([
      Promise.allSettled(objects.map((o) => {
        const same = takeUnchanged(o);
        return same ? Promise.resolve(same) : reviveObject(o, opts.images);
      })),
      util.enlivenObjectEnlivables({ backgroundImage, backgroundColor: background, overlayImage, overlayColor: overlay, clipPath }),
    ]);
    if (opts.alive && !opts.alive()) return 0;
    let missing = 0;
    const revived: FabricObject[] = [];
    results.forEach((r, i) => {
      const instance = r.status === "fulfilled" ? r.value : undefined;
      const lost = savedPartCount(objects[i]) - (instance ? partCount(instance) : 0);
      if (lost > 0) {
        if (opts.strict) throw r.status === "rejected" ? r.reason : new Error("有東西讀不進來");
        missing += lost;
      }
      if (instance) revived.push(instance);
    });
    const render = canvas.renderOnAddRemove;
    canvas.renderOnAddRemove = false;
    try {
      canvas.clear();
      canvas.add(...revived);
      canvas.set(serialized);
      canvas.set(extras);
    } finally {
      canvas.renderOnAddRemove = render;
    }
    return missing;
  },
};

/**
 * 複製 o（剪下、複製、貼上、再製）：圖片直接用它自己讀進來的那一份（不重新解碼）；多選拆成一個一個，照畫布上的位置。
 * 有東西沒複製到（群組裡讀不進來的圖片：Fabric 會略過、照樣回報成功）就算失敗；數量、位置照開始複製時的
 * （另一個 AI 第 10、11 次複查：原本剪下把原圖刪了、剪貼簿裡卻沒有它；複製途中改了選取也比得出來）
 */
export function cloneParts(o: FabricObject): Promise<FabricObject[]> {
  if (o instanceof ActiveSelection) {
    const parts = o.getObjects().map((child) => ({ child, at: child.calcTransformMatrix() }));
    return Promise.all(
      parts.map(async ({ child, at }) => {
        const c = await cloneOne(child);
        util.applyTransformToObject(c, at);
        c.setCoords();
        return c;
      }),
    );
  }
  return cloneOne(o).then((c) => [c]);
}

async function cloneOne(o: FabricObject): Promise<FabricObject> {
  const expected = partCount(o);
  const copy =
    o instanceof FabricImage && !hasFilters(o)
      ? await imageFrom(o.getElement() as ImageSource, o.toObject(["wbData"] as never) as Record<string, unknown>)
      : await o.clone(["wbData"]);
  if (partCount(copy) !== expected) throw new Error("有東西讀不進來");
  return copy;
}
