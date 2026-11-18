/** 瀏覽器端的圖片工具：SVG → PNG、壓縮 AI 產圖。 */

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("圖片載入失敗"));
    img.src = src;
  });
}

function svgSize(svg: string): { w: number; h: number } {
  const w = Number(/<svg[^>]*\swidth="([\d.]+)"/.exec(svg)?.[1] ?? 480);
  const h = Number(/<svg[^>]*\sheight="([\d.]+)"/.exec(svg)?.[1] ?? 360);
  return { w, h };
}

/** SVG 字串 → PNG data URL（白底）。scale 讓模型看得清楚細節。 */
export async function svgToPngDataUrl(svg: string, scale = 1.5): Promise<string | null> {
  try {
    const { w, h } = svgSize(svg);
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
      const img = await loadImage(url);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** 把圖片縮到最長邊 maxSide，轉成 JPEG（檔案小很多，圖檔會內嵌在 SVG 裡）。 */
export async function compressImage(dataUrl: string, maxSide = 1024, quality = 0.86): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await loadImage(dataUrl);
  const ratio = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.round(img.naturalWidth * ratio);
  const height = Math.round(img.naturalHeight * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return { dataUrl: canvas.toDataURL("image/jpeg", quality), width, height };
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 圖片的原始尺寸。SVG 沒有寫 width／height 時用 viewBox，再不行用 600×400。 */
export async function imageNaturalSize(dataUrl: string): Promise<{ width: number; height: number }> {
  if (dataUrl.startsWith("data:image/svg+xml")) {
    const text = svgTextOf(dataUrl);
    const num = (re: RegExp) => Number(re.exec(text)?.[1] ?? NaN);
    const w = num(/<svg\b[^>]*\swidth="([\d.]+)(?:px)?"/);
    const h = num(/<svg\b[^>]*\sheight="([\d.]+)(?:px)?"/);
    if (w > 0 && h > 0) return { width: w, height: h };
    const vb = /<svg\b[^>]*\sviewBox="[\d.\s-]*?([\d.]+)[\s,]+([\d.]+)\s*"/.exec(text);
    if (vb) return { width: Number(vb[1]), height: Number(vb[2]) };
    return { width: 600, height: 400 };
  }
  const img = await loadImage(dataUrl);
  return { width: img.naturalWidth, height: img.naturalHeight };
}

function svgTextOf(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  const head = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  try {
    return head.includes(";base64") ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) : decodeURIComponent(body);
  } catch {
    return "";
  }
}

/** 文字 → base64 data URL（UTF-8） */
export function textDataUrl(text: string, mime: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

/**
 * 匯入的點陣圖（SPEC §11）：裁切、縮到最長邊 ≤ maxSide；有透明像素存 PNG，否則存 JPEG（檔案小很多）。
 */
export async function prepareRaster(dataUrl: string, crop?: CropRect, maxSide = 1600): Promise<{ dataUrl: string; width: number; height: number; format: "png" | "jpeg" }> {
  const img = await loadImage(dataUrl);
  const c = crop ?? { x: 0, y: 0, width: img.naturalWidth, height: img.naturalHeight };
  const k = Math.min(1, maxSide / Math.max(c.width, c.height));
  const width = Math.max(1, Math.round(c.width * k));
  const height = Math.max(1, Math.round(c.height * k));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, c.x, c.y, c.width, c.height, 0, 0, width, height);
  let transparent = false;
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 3; i < data.length; i += 16) {
    if (data[i] < 250) {
      transparent = true;
      break;
    }
  }
  if (transparent) return { dataUrl: canvas.toDataURL("image/png"), width, height, format: "png" };
  return { dataUrl: canvas.toDataURL("image/jpeg", 0.86), width, height, format: "jpeg" };
}
