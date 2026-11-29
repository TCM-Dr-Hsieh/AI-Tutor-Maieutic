// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 預先載入的 Python 小模組 `wb`（SPEC §12.9）：把表格、圖存成結果，之後 AI 用 insert_result 依編號放上白板，
 * 數字由程式直接寫入，不經模型抄寫。執行完 App 用 `_take()` 取走這次的結果（沒存的 matplotlib 圖自動存起來）。
 * 表格只交出表頭與儲存格的純文字：Markdown 表格由 App 產生（python/table.ts），儲存格的內容不會變成圖片、連結等語法。
 */
export const WB_MODULE = String.raw`"""白板的小工具：把表格、圖存成結果（AI 之後用 insert_result 依編號放上白板）。"""
import io as _io
import math as _math

_results = []


def _fmt(v):
    if v is None:
        return ""
    try:
        import pandas as _pd
        na = _pd.isna(v)
        if isinstance(na, bool) and na:
            return ""
    except Exception:
        pass
    if isinstance(v, float):
        if _math.isfinite(v) and v == int(v) and abs(v) < 1e15:
            return str(int(v))
        return f"{v:.10g}"
    return str(v)


def _cells(df, index):
    """表頭與每一列的文字（純文字：App 產生 Markdown 表格時再跳脫）"""
    header = ([_fmt(df.index.name)] if index else []) + [_fmt(c) for c in df.columns]
    rows = []
    for idx, row in zip(df.index, df.itertuples(index=False)):
        vals = ([idx] if index else []) + list(row)
        rows.append([_fmt(v) for v in vals])
    return header, rows


def table(data, title="表格", index=False, max_rows=200):
    """把一張表（pandas DataFrame、Series、list、dict）存成結果。最多 200 列，超過請先彙總或篩選。"""
    import pandas as _pd
    if isinstance(data, _pd.Series):
        df = data.to_frame()
    elif isinstance(data, _pd.DataFrame):
        df = data
    else:
        df = _pd.DataFrame(data)
    if len(df) > max_rows:
        raise ValueError(f"這張表有 {len(df)} 列，超過 {max_rows} 列：請先彙總、篩選，或只取需要的列")
    header, rows = _cells(df, index)
    _results.append({"kind": "table", "title": str(title), "header": header, "cells": rows})
    return f"已存成結果（表格）：{title}"


def figure(fig=None, title="圖"):
    """把 matplotlib 的圖（沒給時是目前的圖）存成結果（SVG）。沒存的圖在執行完也會自動存起來。"""
    import matplotlib.pyplot as _plt
    if fig is None:
        fig = _plt.gcf()
    buf = _io.StringIO()
    fig.savefig(buf, format="svg", bbox_inches="tight")
    _plt.close(fig)
    _results.append({"kind": "figure", "title": str(title), "svg": buf.getvalue()})
    return f"已存成結果（圖）：{title}"


def image(img, title="圖片", max_side=1600):
    """把一張圖片（PIL 的 Image、numpy 陣列、或圖片檔的路徑）存成結果：例如裁好、調亮的圖。長邊最多 max_side。"""
    import base64 as _b64
    from PIL import Image as _Image
    if isinstance(img, (str, bytes)) or hasattr(img, "__fspath__"):
        im = _Image.open(img)
    elif isinstance(img, _Image.Image):
        im = img
    else:
        import numpy as _np
        arr = _np.asarray(img)
        if arr.dtype != _np.uint8:
            arr = _np.clip(arr * (255 if arr.max() <= 1 else 1), 0, 255).astype(_np.uint8)
        im = _Image.fromarray(arr)
    if im.mode not in ("RGB", "RGBA", "L"):
        im = im.convert("RGBA" if "A" in im.mode else "RGB")
    k = min(1.0, max_side / max(im.size))
    if k < 1:
        im = im.resize((max(1, round(im.size[0] * k)), max(1, round(im.size[1] * k))))
    buf = _io.BytesIO()
    im.save(buf, format="PNG", optimize=True)
    w, h = im.size
    href = "data:image/png;base64," + _b64.b64encode(buf.getvalue()).decode("ascii")
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}"><image href="{href}" x="0" y="0" width="{w}" height="{h}"/></svg>'
    _results.append({"kind": "figure", "title": str(title), "svg": svg})
    return f"已存成結果（圖片）：{title}"


def _take():
    """（App 用）取走這次執行產生的結果；沒存的 matplotlib 圖自動存起來"""
    import sys
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is not None:
        for num in list(plt.get_fignums()):
            figure(plt.figure(num), title="圖")
    out = list(_results)
    _results.clear()
    return out
`;

/**
 * pdfplumber 會 import pypdfium2（原生程式庫，Pyodide 沒有）：放一個替身，讀文字和表格照常可以，
 * 把 PDF 頁面轉成圖片時說明不能用
 */
export const PYPDFIUM2_STUB = `"""App 內建的 Python 沒有 pypdfium2（原生程式庫）：pdfplumber 照常讀文字和表格，但不能把 PDF 頁面轉成圖片。"""


def __getattr__(name):
    raise ImportError("App 內建的 Python 不能把 PDF 頁面轉成圖片（缺少 pypdfium2）")
`;

/**
 * App 自己用的 Python 小模組 `wb_app`（SPEC §11.5；和給 AI 的 wb 分開，不動 AI 的變數）：
 * - pdf_page：pdfplumber 讀 PDF 某一頁的表格（照字的位置切好格子）與圖片的確切位置（0～1，相對於整頁）
 * - clean_scan：整理掃描頁（拉直、背景變白、加強對比）；只用 numpy 與 Pillow（基本包就有，不必另外下載）
 * - heic_to_jpeg：iPhone 的 HEIC 照片轉成 JPEG（pillow-heif）
 * App 呼叫時程式裡要寫出用到的套件（例如 import pdfplumber），才會自動載入。
 */
export const WB_APP_MODULE = String.raw`"""App 自己用的小工具（PDF 的表格與圖、整理掃描頁、HEIC 轉檔）。"""
import json as _json
import base64 as _b64
import io as _io
import os as _os


def _jpeg_json(im, quality, **extra):
    """圖片 → JSON（JPEG 的 base64 與寬高；App 直接用，不寫進 /outputs）"""
    buf = _io.BytesIO()
    im.save(buf, format="JPEG", quality=quality)
    return _json.dumps({"width": im.width, "height": im.height, "data": _b64.b64encode(buf.getvalue()).decode("ascii"), **extra})


def run(task, src, *args):
    """App 呼叫的入口：做完就刪掉傳進來的檔案（不留在 Python 的檔案系統裡）"""
    try:
        print(task(src, *args))
    finally:
        if _os.path.exists(src):
            _os.remove(src)


import re as _re
import unicodedata as _ud

# 有些中文字型在 PDF 裡把字對應到長得一樣的康熙部首、相容字（⽣、⾎ 而不是 生、血）：轉成一般的字（和 App 讀文字層一樣）
_LOOKALIKE = _re.compile("[⺀-⿟豈-﫿]")


def _cell(c):
    if c is None:
        return ""
    return _LOOKALIKE.sub(lambda m: _ud.normalize("NFKC", m.group(0)), " ".join(str(c).split()))


def pdf_page(path, page_no):
    """某一頁的表格（格子的文字）與圖片的位置；回傳 JSON 文字"""
    import pdfplumber
    with pdfplumber.open(path) as pdf:
        page = pdf.pages[page_no - 1]
        W, H = float(page.width), float(page.height)
        tables = []
        for t in page.find_tables():
            rows = [[_cell(c) for c in r] for r in (t.extract() or [])]
            rows = [r for r in rows if any(r)]
            if len(rows) < 2 or max(len(r) for r in rows) < 2:
                continue
            x0, top, x1, bottom = t.bbox
            tables.append({"box": [x0 / W, top / H, (x1 - x0) / W, (bottom - top) / H], "rows": rows})
        images = []
        for im in page.images:
            x0, top, x1, bottom = float(im["x0"]), float(im["top"]), float(im["x1"]), float(im["bottom"])
            x0, top = max(0.0, x0), max(0.0, top)
            x1, bottom = min(W, x1), min(H, bottom)
            if (x1 - x0) / W < 0.05 or (bottom - top) / H < 0.03:
                continue  # 小圖示、項目符號
            images.append([x0 / W, top / H, (x1 - x0) / W, (bottom - top) / H])
        return _json.dumps({"tables": tables, "images": images}, ensure_ascii=False)


def _otsu(gray):
    import numpy as np
    hist = np.bincount(gray.ravel(), minlength=256).astype(float)
    total = hist.sum()
    w = np.cumsum(hist)
    mu = np.cumsum(hist * np.arange(256))
    with np.errstate(divide="ignore", invalid="ignore"):
        between = (mu[-1] * w - mu * total) ** 2 / (w * (total - w))
    # 整頁同一個顏色（空白頁、整片深色）每一格都是 0/0：當成 -1，門檻變成 0，沒有一點算墨水
    between = np.nan_to_num(between, nan=-1.0, posinf=-1.0)
    return int(np.argmax(between))


def _skew_angle(gray_img):
    """文字行最整齊（每一列的墨水量變化最大）的角度：-5～5 度"""
    import numpy as np
    from PIL import Image
    small = gray_img.copy()
    small.thumbnail((900, 900))
    arr = np.asarray(small)
    ink = Image.fromarray(((arr < _otsu(arr)) * 255).astype("uint8"))
    best, best_score = 0.0, -1.0
    for a in np.arange(-5, 5.01, 0.25):
        rows = np.asarray(ink.rotate(float(a), resample=Image.NEAREST, fillcolor=0)).sum(axis=1).astype(float)
        score = float(np.var(np.diff(rows)))
        if score > best_score:
            best, best_score = float(a), score
    return best


def clean_scan(src, quality=88, angle=None):
    """整理掃描頁：拉直（-5～5 度）、背景變白（除以模糊後的背景）、加強對比；彩色照樣保留。
    angle：照這個角度拉直（重新裁切時重做同一個版本）；沒給時自己估"""
    import numpy as np
    from PIL import Image, ImageFilter
    im = Image.open(src).convert("RGB")
    angle = _skew_angle(im.convert("L")) if angle is None else max(-5.0, min(5.0, float(angle)))
    if abs(angle) >= 0.25:
        # 轉出來的空角用紙本身的顏色補（用白色補的話，邊緣的背景估計會被帶偏，整理後四周出現暗帶）
        paper = tuple(int(v) for v in np.median(np.asarray(im).reshape(-1, 3), axis=0))
        im = im.rotate(angle, resample=Image.BICUBIC, fillcolor=paper)
    gray = im.convert("L")
    # 背景：縮小後大範圍的模糊（文字、細線被抹掉），再放大回原尺寸
    small = gray.resize((max(1, gray.width // 8), max(1, gray.height // 8)))
    bg = small.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(6)).resize(gray.size, Image.BILINEAR)
    bg_arr = np.maximum(np.asarray(bg).astype(float), 1.0)
    rgb = np.asarray(im).astype(float)
    # 背景是深色的（整頁照片、深色的頁）：不動顏色（除以背景會把深色整片刷白），只拉直
    if float(np.median(bg_arr)) < 150:
        return _jpeg_json(im, quality, angle=angle, whitened=False)
    out = np.clip(rgb / bg_arr[..., None] * 255.0, 0, 255)
    # 對比：最暗的 1% 拉到黑；頁面上多數的背景（第 75 百分位）拉到全白。
    # 每個顏色通道各自拉（紙偏黃、偏藍時一起變成白的，等於白平衡）
    lo = float(np.percentile(out.mean(axis=2), 1))
    for ch in range(3):
        hi = float(np.percentile(out[..., ch], 75))
        if hi < 160:
            hi = 255.0
        out[..., ch] = (out[..., ch] - lo) / max(1.0, hi - lo) * 255.0
    out = np.clip(out, 0, 255).astype("uint8")
    return _jpeg_json(Image.fromarray(out), quality, angle=angle)


def heic_to_jpeg(src, max_side=1600, quality=90):
    """iPhone 的 HEIC 照片 → JPEG（長邊最多 max_side；照片的方向照 EXIF 轉正）"""
    import pillow_heif
    from PIL import Image, ImageOps
    pillow_heif.register_heif_opener()
    im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
    im.thumbnail((max_side, max_side))
    return _jpeg_json(im, quality)
`;
