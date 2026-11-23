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
