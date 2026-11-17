"""把化學圖 JSON 或 ```reaction 文字畫成 SVG（docs/chem.md），給講義與投影片使用。

投影片（Marp）無法顯示 ```reaction 區塊，機構圖也需要圖檔，所以先畫成 SVG 再放進去。
畫法與 App（src/chem/render.ts）相同：RDKit 依固定鍵長畫分子，電子箭頭、孤對電子、δ±、投影式由程式畫。

用法：
  python render_chem.py mechanism.json -o images/mech.svg      # 化學圖 JSON
  python render_chem.py reaction.txt -o images/rxn.svg         # ```reaction 的內容（純文字）
  python render_chem.py --text "CCO --[H2SO4][170 °C]--> C=C + O" -o images/rxn.svg

有畫不出來的分子或找不到的原子時，列出問題並以結束碼 1 結束（圖仍會輸出，方便檢查）。
"""

from __future__ import annotations

import argparse
import html
import json
import math
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _chem import chem_lines, chem_runs, map_to_index, parse_reaction, reaction_to_spec  # noqa: E402

BOND = 34
PAD = 15
MAX_ROW = 920
GAP = 14
ROW_GAP = 26
MARGIN = 14
FONT = 14
LABEL_H = 22
BRACKET = 10
RED = "#d22"
FONT_FAMILY = 'Helvetica, Arial, "Noto Sans TC", "Microsoft JhengHei", sans-serif'


def esc(s: str) -> str:
    return html.escape(s, quote=True)


def f1(n: float) -> str:
    return f"{n:.1f}"


# ---------------------------------------------------------------------------
# 文字
# ---------------------------------------------------------------------------


def text_width(text: str, size: float) -> float:
    w = 0.0
    for ch in text:
        if re.match(r"[⺀-鿿豈-﫿＀-￯]", ch):
            w += size
        elif re.match(r"[A-Z@%#&WM]", ch):
            w += size * 0.68
        else:
            w += size * 0.55
    return w


def runs_width(runs: list[tuple[str, str]], size: float) -> float:
    return sum(text_width(t, size if k == "normal" else size * 0.72) for t, k in runs)


def runs_to_tspans(runs: list[tuple[str, str]], size: float) -> str:
    small = round(size * 0.72, 1)
    out = []
    for text, kind in runs:
        if kind == "normal":
            out.append(f'<tspan font-size="{size}" dy="0">{esc(text)}</tspan>')
            continue
        dy = size * 0.28 if kind == "sub" else -size * 0.38
        out.append(f'<tspan font-size="{small}" dy="{dy:.1f}">{esc(text)}</tspan><tspan font-size="{size}" dy="{-dy:.1f}">​</tspan>')
    return "".join(out)


def label(text: str, x: float, y: float, anchor: str = "middle", size: float = FONT) -> str:
    if not text:
        return ""
    return f'<text x="{f1(x)}" y="{f1(y + size * 0.35)}" text-anchor="{anchor}" font-size="{size}" fill="#111">{runs_to_tspans(chem_runs(text), size)}</text>'


def text_block(lines: list[list[tuple[str, str]]], cx: float, first: float, size: float) -> str:
    return "".join(
        f'<text x="{f1(cx)}" y="{f1(first + i * (size + 3))}" text-anchor="middle" font-size="{size}" fill="#111">{runs_to_tspans(r, size)}</text>'
        for i, r in enumerate(lines)
    )


# ---------------------------------------------------------------------------
# 投影式
# ---------------------------------------------------------------------------


def _line(x1: float, y1: float, x2: float, y2: float, width: float = 1.6) -> str:
    return f'<line x1="{f1(x1)}" y1="{f1(y1)}" x2="{f1(x2)}" y2="{f1(y2)}" stroke="#111" stroke-width="{width}" stroke-linecap="round" fill="none"/>'


def _frame(parts: list[str], min_x: float, min_y: float, max_x: float, max_y: float, pad: float = 6) -> tuple[str, float, float]:
    w = max_x - min_x + pad * 2
    h = max_y - min_y + pad * 2
    return f'<g transform="translate({f1(pad - min_x)},{f1(pad - min_y)})">{"".join(parts)}</g>', w, h


def _lw(text: str) -> float:
    return runs_width(chem_runs(text), FONT)


def newman(p: dict) -> tuple[str, float, float]:
    R, L = 30, 54
    parts = [f'<circle cx="0" cy="0" r="{R}" stroke="#111" stroke-width="1.6" fill="none"/>']
    angle = p.get("angle", 60)
    back = math.radians(angle + 8 if angle % 120 == 0 else angle)
    ext = L + 8.0

    def sub(s: str, a: float, inner: float) -> None:
        nonlocal ext
        c, d = math.cos(a), math.sin(a)
        parts.append(_line(c * inner, d * inner, c * L, d * L))
        anchor = "start" if c > 0.3 else "end" if c < -0.3 else "middle"
        parts.append(label(s, c * (L + 6) + (2 if c > 0.3 else -2 if c < -0.3 else 0), d * (L + 10), anchor))
        ext = max(ext, L + 10 + _lw(s))

    for i, s in enumerate(p.get("back", [])[:3]):
        sub(s, -math.pi / 2 + back + i * 2 * math.pi / 3, R)
    for i, s in enumerate(p.get("front", [])[:3]):
        sub(s, -math.pi / 2 + i * 2 * math.pi / 3, 0)
    parts.append('<circle cx="0" cy="0" r="2.2" fill="#111"/>')
    return _frame(parts, -ext, -(L + 22), ext, L + 22)


def _chair_points() -> list[tuple[float, float, int]]:
    R, tilt, a = 52, 0.3, 12
    ring = []
    for k in range(6):
        t = k * math.pi / 3
        h = a if k % 2 == 0 else -a
        ring.append((R * math.cos(t), -h - R * math.sin(t) * tilt, 1 if k % 2 == 0 else -1))
    return [ring[0], ring[5], ring[4], ring[3], ring[2], ring[1]]


CHAIR = _chair_points()


def chair(p: dict) -> tuple[str, float, float]:
    parts = []
    for i in range(6):
        x1, y1, _ = CHAIR[i]
        x2, y2, _ = CHAIR[(i + 1) % 6]
        parts.append(_line(x1, y1, x2, y2))
    min_x, max_x, min_y, max_y = -60.0, 60.0, -50.0, 50.0
    subs = p.get("substituents", {}) or {}
    for i in range(6):
        x, y, up = CHAIR[i]
        s = subs.get(str(i + 1))
        if p.get("numbers"):
            parts.append(f'<text x="{f1(x * 0.78)}" y="{f1(y * 0.78 + 4)}" text-anchor="middle" font-size="10" fill="#888">{i + 1}</text>')
        if not s:
            continue
        if s.get("axial"):
            y2 = y - up * 28
            parts.append(_line(x, y, x, y2))
            parts.append(label(s["axial"], x, y2 - up * 9))
            min_y, max_y = min(min_y, y2 - 18), max(max_y, y2 + 18)
        if s.get("equatorial"):
            ax, ay, _ = CHAIR[(i + 1) % 6]
            bx, by, _ = CHAIR[(i + 2) % 6]
            dx, dy = bx - ax, by - ay
            ln = math.hypot(dx, dy)
            dx, dy = dx / ln, dy / ln
            if dx * x + dy * y < 0:
                dx, dy = -dx, -dy
            x2, y2 = x + dx * 30, y + dy * 30
            parts.append(_line(x, y, x2, y2))
            anchor = "start" if dx > 0.3 else "end" if dx < -0.3 else "middle"
            parts.append(label(s["equatorial"], x2 + dx * 5, y2 + dy * 8, anchor))
            w = _lw(s["equatorial"])
            min_x = min(min_x, x2 - (w + 8 if anchor == "end" else w / 2))
            max_x = max(max_x, x2 + (w + 8 if anchor == "start" else w / 2))
            min_y, max_y = min(min_y, y2 - 14), max(max_y, y2 + 18)
    return _frame(parts, min_x, min_y, max_x, max_y)


def fischer(p: dict) -> tuple[str, float, float]:
    GAPF, ARM = 36, 34
    rows = p.get("rows", []) or []
    n = max(1, len(rows))
    parts = []
    bottom = (n + 1) * GAPF
    parts.append(_line(0, 10, 0, bottom - 10))
    max_l = max_r = 0.0
    for i, row in enumerate(rows):
        y = (i + 1) * GAPF
        left = row[0] if len(row) > 0 else ""
        right = row[1] if len(row) > 1 else ""
        parts.append(_line(-ARM, y, ARM, y))
        parts.append(label(left, -ARM - 5, y, "end"))
        parts.append(label(right, ARM + 5, y, "start"))
        max_l, max_r = max(max_l, _lw(left)), max(max_r, _lw(right))
    if p.get("top"):
        parts.append(label(p["top"], 0, 0))
    if p.get("bottom"):
        parts.append(label(p["bottom"], 0, bottom))
    half = max(_lw(p.get("top") or "") / 2, _lw(p.get("bottom") or "") / 2)
    return _frame(parts, min(-ARM - 8 - max_l, -half), -12, max(ARM + 8 + max_r, half), bottom + 12)


def haworth(p: dict) -> tuple[str, float, float]:
    furanose = p.get("ring") == "furanose"
    pts = [(60, 0), (36, 24), (-36, 24), (-60, 0), (0, -20)] if furanose else [(68, 0), (44, 24), (-44, 24), (-68, 0), (-24, -20), (24, -20)]
    parts = []
    ring_o = len(pts) - 1
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        front = y1 > 10 and y2 > 10
        near = (y1 + y2) / 2 > 5
        ax, ay, bx, by = float(x1), float(y1), float(x2), float(y2)
        if i == ring_o or (i + 1) % len(pts) == ring_o:
            ln = math.hypot(bx - ax, by - ay)
            ux, uy = (bx - ax) / ln, (by - ay) / ln
            if i == ring_o:
                ax, ay = ax + ux * 8, ay + uy * 8
            else:
                bx, by = bx - ux * 8, by - uy * 8
        parts.append(_line(ax, ay, bx, by, 5 if front else 3 if near else 1.6))
    parts.append(label("O", pts[ring_o][0], pts[ring_o][1]))
    subs = p.get("substituents", {}) or {}
    min_x, max_x = -80.0, 80.0
    for i in range(ring_o):
        s = subs.get(str(i + 1))
        if not s:
            continue
        x, y = pts[i]
        up_len = 16 if y > 10 else 26
        down_len = 16 if y < -10 else 26
        if s.get("up"):
            parts.append(_line(x, y, x, y - up_len))
            parts.append(label(s["up"], x, y - up_len - 8))
        if s.get("down"):
            parts.append(_line(x, y, x, y + down_len))
            parts.append(label(s["down"], x, y + down_len + 8))
        w = max(_lw(s.get("up") or ""), _lw(s.get("down") or "")) / 2
        min_x, max_x = min(min_x, x - w - 4), max(max_x, x + w + 4)
    return _frame(parts, min_x, -64, max_x, 66)


PROJECTIONS = {"newman": newman, "chair": chair, "fischer": fischer, "haworth": haworth}


# ---------------------------------------------------------------------------
# 分子（RDKit）
# ---------------------------------------------------------------------------


class MolDrawing:
    def __init__(self) -> None:
        self.inner = ""
        self.w = 0.0
        self.h = 0.0
        self.atoms: list[dict] = []  # x, y, rx, ry, symbol
        self.bonds: list[tuple[int, int]] = []
        self.ref_to_index: dict[int, int] = {}
        self.error: str | None = None


def draw_mol(item: dict) -> MolDrawing:
    from rdkit import Chem
    from rdkit.Chem import rdDepictor
    from rdkit.Chem.Draw import rdMolDraw2D

    d = MolDrawing()
    source = item.get("molfile") or item.get("smiles") or ""
    is_molfile = bool(item.get("molfile"))
    if is_molfile:
        mol = Chem.MolFromMolBlock(source, removeHs=False)
    else:
        params = Chem.SmilesParserParams()
        params.removeHs = False
        mol = Chem.MolFromSmiles(source.strip(), params)
    if mol is None:
        d.error = f"畫不出來：{'molfile' if is_molfile else source[:40]}"
        w = min(320.0, max(90.0, text_width(source.split(chr(10))[0], 12) + 24))
        d.inner = f'<rect x="1" y="1" width="{w - 2}" height="40" rx="6" fill="#fff5f5" stroke="{RED}"/><text x="{w / 2}" y="25" text-anchor="middle" font-size="12" fill="{RED}">{esc(d.error)}</text>'
        d.w, d.h = w, 42
        return d
    if is_molfile:
        d.ref_to_index = {i + 1: i for i in range(mol.GetNumAtoms())}
    else:
        d.ref_to_index = map_to_index(source)
        for a in mol.GetAtoms():
            a.SetAtomMapNum(0)  # 對應編號不顯示
    if not is_molfile or mol.GetNumConformers() == 0:
        rdDepictor.SetPreferCoordGen(True)
        rdDepictor.Compute2DCoords(mol)
    conf = mol.GetConformer()
    pos = [conf.GetAtomPosition(i) for i in range(mol.GetNumAtoms())]
    lens = [math.hypot(pos[b.GetBeginAtomIdx()].x - pos[b.GetEndAtomIdx()].x, pos[b.GetBeginAtomIdx()].y - pos[b.GetEndAtomIdx()].y) for b in mol.GetBonds()]
    lens = [x for x in lens if x > 1e-3]
    avg = sum(lens) / len(lens) if lens else 1.5
    k = BOND / avg
    xs = [p.x for p in pos]
    ys = [p.y for p in pos]
    w = round(max(44, (max(xs) - min(xs)) * k + PAD * 2 + 4))
    h = round(max(40, (max(ys) - min(ys)) * k + PAD * 2))
    drawer = rdMolDraw2D.MolDraw2DSVG(w, h)
    o = drawer.drawOptions()
    o.fixedBondLength = BOND
    o.padding = 0.04
    o.clearBackground = False
    o.addStereoAnnotation = bool(item.get("showCIP"))
    o.useBWAtomPalette()  # 與 App 一致：黑白（課本的機構圖多半如此）
    drawer.DrawMolecule(mol)
    drawer.FinishDrawing()
    svg = drawer.GetDrawingText()
    for a in mol.GetAtoms():
        p = drawer.GetDrawCoords(a.GetIdx())
        sym = a.GetSymbol()
        labeled = sym != "C" or a.GetFormalCharge() != 0 or a.GetDegree() == 0 or a.GetNumRadicalElectrons() > 0
        if labeled:
            hs = a.GetTotalNumHs()
            text = sym + ("H" + (str(hs) if hs > 1 else "") if hs else "") + ("+" * a.GetFormalCharge() if a.GetFormalCharge() > 0 else "-" * -a.GetFormalCharge())
            rx, ry = 3.5 + 4.6 * len(text), 9.0
        else:
            rx = ry = 3.0
        d.atoms.append({"x": p.x, "y": p.y, "rx": rx, "ry": ry, "symbol": sym})
    d.bonds = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in mol.GetBonds()]
    inner = re.sub(r"<\?xml[^>]*\?>", "", svg)
    inner = re.sub(r"<!--[\s\S]*?-->", "", inner)
    inner = re.sub(r"^[\s\S]*?<svg[^>]*>", "", inner)
    inner = re.sub(r"</svg>\s*$", "", inner)
    inner = re.sub(r"<rect[^>]*style='opacity:1\.0;fill:#FFFFFF[^>]*/>", "", inner, count=1)
    d.inner, d.w, d.h = inner, w, h
    return d


# ---------------------------------------------------------------------------
# 排版
# ---------------------------------------------------------------------------


def arrow_box(it: dict) -> tuple[float, float, callable]:
    above = chem_lines(it.get("above") or "")
    below = chem_lines(it.get("below") or "")
    tw = max([0.0] + [runs_width(r, 13) for r in above] + [runs_width(r, 13) for r in below])
    w = max(64.0, tw + 26)
    h = max(30.0, 2 * max(len(above), len(below)) * 16 + 18)
    kind = it.get("kind") or "forward"

    def draw(x: float, cy: float) -> str:
        x1, x2 = x + 6, x + w - 6
        parts = []

        def head(tx: float, ty: float, direction: int, half: str | None = None) -> str:
            bx = tx - direction * 9
            if not half:
                return f'<path d="M{tx},{ty} L{bx},{ty - 4} L{bx},{ty + 4} Z" fill="#111"/>'
            off = -5 if half == "up" else 5
            return f'<path d="M{tx},{ty} L{bx},{ty + off} L{bx},{ty} Z" fill="#111"/>'

        def ln(ax: float, ay: float, bx: float, by: float) -> str:
            return f'<line x1="{ax}" y1="{ay}" x2="{bx}" y2="{by}" stroke="#111" stroke-width="1.6"/>'

        if kind == "equilibrium":
            parts += [ln(x1, cy - 3, x2 - 1, cy - 3), head(x2, cy - 3, 1, "up"), ln(x1 + 1, cy + 3, x2, cy + 3), head(x1, cy + 3, -1, "down")]
        elif kind == "resonance":
            parts += [ln(x1 + 4, cy, x2 - 4, cy), head(x2, cy, 1), head(x1, cy, -1)]
        elif kind == "retro":
            parts += [ln(x1, cy - 3, x2 - 8, cy - 3), ln(x1, cy + 3, x2 - 8, cy + 3)]
            parts.append(f'<path d="M{x2 - 12},{cy - 8} L{x2},{cy} L{x2 - 12},{cy + 8}" fill="none" stroke="#111" stroke-width="1.6"/>')
        else:
            parts += [ln(x1, cy, x2 - 4, cy), head(x2, cy, 1)]
        cx = x + w / 2
        if above:
            parts.append(text_block(above, cx, cy - 8 - (len(above) - 1) * 16, 13))
        if below:
            parts.append(text_block(below, cx, cy + 19, 13))
        return "".join(parts)

    return w, h, draw


class Placed:
    def __init__(self, item: dict, w: float, h: float, below: float, draw, mol: MolDrawing | None = None) -> None:
        self.item, self.w, self.h, self.below, self.draw, self.mol = item, w, h, below, draw, mol
        self.x = 0.0
        self.y = 0.0


def build_boxes(items: list[dict], warnings: list[str]) -> list:
    boxes: list = []
    for it in items:
        t = it.get("type")
        if t == "break":
            boxes.append("break")
        elif t == "plus":
            boxes.append(Placed(it, 22, 24, 0, lambda x, y, cy: f'<text x="{x + 11}" y="{cy + 7}" text-anchor="middle" font-size="22" fill="#111">+</text>'))
        elif t == "text":
            lines = [chem_runs(s) for s in str(it.get("text", "")).split("\n")]
            w = max(runs_width(r, FONT) for r in lines) + 10
            h = len(lines) * (FONT + 3) + 4
            boxes.append(Placed(it, w, h, 0, lambda x, y, cy, lines=lines, w=w: text_block(lines, x + w / 2, cy + FONT * 0.35 - (len(lines) - 1) * (FONT + 3) / 2, FONT)))
        elif t == "arrow":
            w, h, draw = arrow_box(it)
            boxes.append(Placed(it, w, h, 0, lambda x, y, cy, draw=draw: draw(x, cy)))
        elif t == "projection":
            fn = PROJECTIONS.get(it.get("projection", ""))
            if not fn:
                warnings.append(f"投影式「{it.get('projection')}」不認得")
                continue
            svg, w, h = fn(it)
            below = LABEL_H if it.get("label") else 0

            def draw_proj(x, y, cy, svg=svg, w=w, h=h, lab=it.get("label")):
                s = f'<g transform="translate({f1(x)},{f1(y)})">{svg}</g>'
                if lab:
                    s += f'<text x="{f1(x + w / 2)}" y="{f1(y + h + 16)}" text-anchor="middle" font-size="15" font-weight="bold" fill="#111">{esc(lab)}</text>'
                return s

            boxes.append(Placed(it, w, h, below, draw_proj))
        elif t == "mol":
            m = draw_mol(it)
            if m.error:
                warnings.append(f"分子「{it.get('id')}」{m.error}")
            br = BRACKET if it.get("bracket") else 0
            w = m.w + br * 2
            below = LABEL_H if it.get("label") else 0

            def draw_m(x, y, cy, m=m, br=br, w=w, it=it):
                parts = [f'<g transform="translate({f1(x + br)},{f1(y)})">{m.inner}</g>']
                if it.get("bracket"):
                    top, bot, l, r = y + 2, y + m.h - 2, x + 2, x + w - 2
                    parts.append(f'<path d="M{l + 7},{top} L{l},{top} L{l},{bot} L{l + 7},{bot}" fill="none" stroke="#111" stroke-width="1.5"/>')
                    parts.append(f'<path d="M{r - 7},{top} L{r},{top} L{r},{bot} L{r - 7},{bot}" fill="none" stroke="#111" stroke-width="1.5"/>')
                    if it.get("bracket") == "ts":
                        parts.append(f'<text x="{r + 3}" y="{top + 10}" font-size="15" fill="#111">‡</text>')
                if it.get("label"):
                    parts.append(f'<text x="{f1(x + w / 2)}" y="{f1(y + m.h + 16)}" text-anchor="middle" font-size="15" font-weight="bold" fill="#111">{esc(str(it["label"]))}</text>')
                return "".join(parts)

            boxes.append(Placed(it, w, m.h, below, draw_m, m))
    return boxes


def layout(items: list[dict], warnings: list[str]) -> tuple[list[Placed], list[str], float, float]:
    rows: list[list[Placed]] = [[]]
    row_w = 0.0
    for b in build_boxes(items, warnings):
        if b == "break":
            rows.append([])
            row_w = 0.0
            continue
        if rows[-1] and row_w + GAP + b.w > MAX_ROW:
            rows.append([])
            row_w = 0.0
        rows[-1].append(b)
        row_w += (GAP if len(rows[-1]) > 1 else 0) + b.w
    placed: list[Placed] = []
    parts: list[str] = []
    y = float(MARGIN)
    width = 0.0
    for row in [r for r in rows if r]:
        above = max(b.h / 2 for b in row)
        below = max(b.h / 2 + b.below for b in row)
        cy = y + above
        x = float(MARGIN)
        for b in row:
            top = cy - b.h / 2
            parts.append(b.draw(x, top, cy))
            b.x, b.y = x, top
            placed.append(b)
            x += b.w + GAP
        width = max(width, x - GAP + MARGIN)
        y = cy + below + ROW_GAP
    return placed, parts, math.ceil(width), math.ceil(y - ROW_GAP + MARGIN)


# ---------------------------------------------------------------------------
# 電子箭頭與標記
# ---------------------------------------------------------------------------


def edge(a: dict, ang: float) -> float:
    c, s = math.cos(ang), math.sin(ang)
    return (a["rx"] * a["ry"]) / math.sqrt((a["ry"] * c) ** 2 + (a["rx"] * s) ** 2)


class Bounds:
    def __init__(self) -> None:
        self.min_x = self.min_y = math.inf
        self.max_x = self.max_y = -math.inf

    def add(self, x: float, y: float, pad: float = 0) -> None:
        self.min_x, self.min_y = min(self.min_x, x - pad), min(self.min_y, y - pad)
        self.max_x, self.max_y = max(self.max_x, x + pad), max(self.max_y, y + pad)


def mol_offset(p: Placed) -> tuple[float, float]:
    return p.x + (BRACKET if p.item.get("bracket") else 0), p.y


def atom_pos(mols: dict[str, Placed], ref: dict):
    place = mols.get(ref.get("mol", ""))
    if not place or not place.mol or place.mol.error:
        return None
    i = place.mol.ref_to_index.get(int(ref.get("atom", 0)))
    if i is None or i >= len(place.mol.atoms):
        return None
    ox, oy = mol_offset(place)
    a = place.mol.atoms[i]
    return {"x": ox + a["x"], "y": oy + a["y"], "rx": a["rx"], "ry": a["ry"], "place": place, "index": i, "key": f"{ref['mol']}:{i}"}


def end_point(mols: dict[str, Placed], end: dict):
    if "between" in end:
        a, b = atom_pos(mols, end["between"][0]), atom_pos(mols, end["between"][1])
        if not a or not b:
            return "找不到 between 指定的原子"
        return {"x": (a["x"] + b["x"]) / 2, "y": (a["y"] + b["y"]) / 2, "rx": 2, "ry": 2, "place": None, "key": None}
    if "bond" in end:
        a = atom_pos(mols, {"mol": end["mol"], "atom": end["bond"][0]})
        b = atom_pos(mols, {"mol": end["mol"], "atom": end["bond"][1]})
        if not a or not b:
            return f"找不到分子「{end['mol']}」的鍵 {end['bond'][0]}-{end['bond'][1]}"
        pair = {(a["index"], b["index"]), (b["index"], a["index"])}
        if not any(bd in pair for bd in a["place"].mol.bonds):
            return f"分子「{end['mol']}」的原子 {end['bond'][0]} 與 {end['bond'][1]} 之間沒有鍵"
        return {"x": (a["x"] + b["x"]) / 2, "y": (a["y"] + b["y"]) / 2, "rx": 1, "ry": 1, "place": a["place"], "key": None}
    a = atom_pos(mols, end)
    if not a:
        return f"找不到分子「{end.get('mol')}」的原子 {end.get('atom')}"
    return a


def centroid(place: Placed) -> tuple[float, float]:
    ox, oy = mol_offset(place)
    n = len(place.mol.atoms) or 1
    return ox + sum(a["x"] for a in place.mol.atoms) / n, oy + sum(a["y"] for a in place.mol.atoms) / n


def electron_arrow(mols, e: dict, i: int, warnings: list[str], bounds: Bounds, taken: dict) -> str:
    fr, to = end_point(mols, e.get("from", {})), end_point(mols, e.get("to", {}))
    if isinstance(fr, str) or isinstance(to, str):
        warnings.append(f"電子箭頭 {i + 1}：{fr if isinstance(fr, str) else to}")
        return ""
    sx0, sy0, ex0, ey0 = fr["x"], fr["y"], to["x"], to["y"]
    dx, dy = ex0 - sx0, ey0 - sy0
    dist = math.hypot(dx, dy) or 1
    nx, ny = -dy / dist, dx / dist
    if e.get("bend"):
        sign = 1 if e["bend"] == "left" else -1
    elif fr.get("place") is not None and to.get("place") is fr.get("place"):
        cx0, cy0 = centroid(fr["place"])
        mx, my = (sx0 + ex0) / 2, (sy0 + ey0) / 2
        sign = 1 if (mx - cx0) * nx + (my - cy0) * ny >= 0 else -1
    else:
        sign = 1 if ny <= 0 else -1
    nx, ny = nx * sign, ny * sign
    bulge = max(16, min(60, dist * 0.42))
    cx, cy = (sx0 + ex0) / 2 + nx * bulge * 2, (sy0 + ey0) / 2 + ny * bulge * 2

    def pull(px, py, a, gap):
        ln = math.hypot(cx - px, cy - py) or 1
        by = edge(a, math.atan2(cy - py, cx - px)) + gap
        return px + (cx - px) / ln * by, py + (cy - py) / ln * by

    sx, sy = pull(sx0, sy0, fr, 3)
    ex, ey = pull(ex0, ey0, to, 4)
    for key, px, py, qx, qy in ((fr.get("key"), sx0, sy0, sx, sy), (to.get("key"), ex0, ey0, ex, ey)):
        if key:
            taken.setdefault(key, []).append(math.atan2(qy - py, qx - px))
    bounds.add(sx, sy, 4)
    bounds.add(ex, ey, 6)
    bounds.add((sx + 2 * cx + ex) / 4, (sy + 2 * cy + ey) / 4, 4)
    color = e.get("color") or RED
    tl = math.hypot(ex - cx, ey - cy) or 1
    tx, ty = (ex - cx) / tl, (ey - cy) / tl
    px, py = -ty, tx
    L, W = 9, 4.2
    bx, by = ex - tx * L, ey - ty * L
    if e.get("kind") == "single":
        side = -1 if (cx - ex) * px + (cy - ey) * py > 0 else 1
        head = f'<path d="M{f1(ex)},{f1(ey)} L{f1(bx + px * W * 1.2 * side)},{f1(by + py * W * 1.2 * side)}" stroke="{color}" stroke-width="1.6" fill="none" stroke-linecap="round"/>'
        lx, ly = ex, ey
    else:
        head = f'<path d="M{f1(ex)},{f1(ey)} L{f1(bx + px * W)},{f1(by + py * W)} L{f1(bx - px * W)},{f1(by - py * W)} Z" fill="{color}"/>'
        lx, ly = ex - tx * (L - 2), ey - ty * (L - 2)
    return f'<path d="M{f1(sx)},{f1(sy)} Q{f1(cx)},{f1(cy)} {f1(lx)},{f1(ly)}" fill="none" stroke="{color}" stroke-width="1.6" stroke-linecap="round"/>{head}'


def free_directions(m: MolDrawing, index: int, count: int, taken: list[float]) -> list[float]:
    a = m.atoms[index]
    used = list(taken)
    for b1, b2 in m.bonds:
        other = b2 if b1 == index else b1 if b2 == index else -1
        if other >= 0:
            used.append(math.atan2(m.atoms[other]["y"] - a["y"], m.atoms[other]["x"] - a["x"]))
    out = []
    for _ in range(count):
        best, best_gap = -math.pi / 2, -1.0
        for s in range(36):
            ang = -math.pi / 2 + s * math.pi / 18
            gap = min((abs(math.atan2(math.sin(ang - u), math.cos(ang - u))) for u in used), default=math.pi)
            if gap > best_gap + 1e-6:
                best, best_gap = ang, gap
        out.append(best)
        used.append(best)
    return out


def annotation(mols, an: dict, i: int, warnings: list[str], taken: dict, bounds: Bounds) -> str:
    a = atom_pos(mols, an)
    if not a:
        warnings.append(f"標記 {i + 1}：找不到分子「{an.get('mol')}」的原子 {an.get('atom')}")
        return ""
    m = a["place"].mol
    used = taken.setdefault(a["key"], [])
    parts = []

    def dirs(n):
        d = free_directions(m, a["index"], n, used)
        used.extend(d)
        return d

    lp = max(0, min(3, int(an.get("lonePairs") or 0)))
    for ang in dirs(lp) if lp else []:
        d = edge(a, ang) + 4
        cx, cy = a["x"] + math.cos(ang) * d, a["y"] + math.sin(ang) * d
        ox, oy = -math.sin(ang) * 2.8, math.cos(ang) * 2.8
        parts.append(f'<circle cx="{f1(cx + ox)}" cy="{f1(cy + oy)}" r="1.5" fill="#111"/><circle cx="{f1(cx - ox)}" cy="{f1(cy - oy)}" r="1.5" fill="#111"/>')
        bounds.add(cx, cy, 5)
    if an.get("radical"):
        (ang,) = dirs(1)
        d = edge(a, ang) + 4
        parts.append(f'<circle cx="{f1(a["x"] + math.cos(ang) * d)}" cy="{f1(a["y"] + math.sin(ang) * d)}" r="2" fill="#111"/>')
        bounds.add(a["x"] + math.cos(ang) * d, a["y"] + math.sin(ang) * d, 4)
    if an.get("partial"):
        (ang,) = dirs(1)
        d = edge(a, ang) + 10
        x, y = a["x"] + math.cos(ang) * d, a["y"] + math.sin(ang) * d
        bounds.add(x, y, 12)
        sign = "−" if an["partial"] == "-" else "+"
        parts.append(f'<text x="{f1(x)}" y="{f1(y + 4)}" text-anchor="middle" font-size="12" fill="#1d4ed8"><tspan font-style="italic">δ</tspan>{sign}</text>')
    if an.get("note"):
        (ang,) = dirs(1)
        d = edge(a, ang) + 12
        x, y = a["x"] + math.cos(ang) * d, a["y"] + math.sin(ang) * d
        bounds.add(x, y, 14)
        parts.append(f'<text x="{f1(x)}" y="{f1(y + 4)}" text-anchor="middle" font-size="11" fill="#555">{esc(str(an["note"]))}</text>')
    return "".join(parts)


def render_spec(spec: dict) -> tuple[str, list[str]]:
    """化學圖 JSON → (SVG, 問題清單)。"""
    warnings: list[str] = []
    items = spec.get("items")
    if not isinstance(items, list) or not items:
        return "", ["化學圖必須是 { \"items\": [...] }，而且 items 不能是空的"]
    placed, parts, width, height = layout(items, warnings)
    mols = {p.item["id"]: p for p in placed if p.item.get("type") == "mol" and p.item.get("id")}
    bounds = Bounds()
    taken: dict = {}
    arrows = [electron_arrow(mols, e, i, warnings, bounds, taken) for i, e in enumerate(spec.get("electrons") or [])]
    overlay = [annotation(mols, an, i, warnings, taken, bounds) for i, an in enumerate(spec.get("annotations") or [])] + arrows
    dx = max(0, math.ceil(4 - bounds.min_x)) if math.isfinite(bounds.min_x) else 0
    dy = max(0, math.ceil(4 - bounds.min_y)) if math.isfinite(bounds.min_y) else 0
    w = max(width, math.ceil(bounds.max_x + 4) if math.isfinite(bounds.max_x) else 0, 40) + dx
    h = max(height, math.ceil(bounds.max_y + 4) if math.isfinite(bounds.max_y) else 0, 30) + dy
    body = "".join(parts) + "".join(overlay)
    if dx or dy:
        body = f'<g transform="translate({dx},{dy})">{body}</g>'
    svg = f"<svg xmlns=\"http://www.w3.org/2000/svg\" version=\"1.1\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\" font-family='{FONT_FAMILY}'><rect width=\"{w}\" height=\"{h}\" fill=\"#ffffff\"/>{body}</svg>"
    return svg, warnings


def render_reaction(text: str) -> tuple[str, list[str]]:
    parsed = parse_reaction(text)
    problems = [f"第 {e.line} 行：{e.message}" for e in parsed.errors]
    if not parsed.rows:
        return "", problems or ["反應式是空的"]
    svg, warnings = render_spec(reaction_to_spec(parsed))
    return svg, problems + warnings


def main() -> int:
    ap = argparse.ArgumentParser(description="把化學圖 JSON 或 ```reaction 文字畫成 SVG（docs/chem.md）")
    ap.add_argument("input", nargs="?", help="化學圖 JSON（.json）或反應式文字檔")
    ap.add_argument("--text", help="直接給反應式文字（取代 input）")
    ap.add_argument("-o", "--output", help="輸出的 SVG（預設與 input 同名）")
    args = ap.parse_args()
    try:
        import rdkit  # noqa: F401
    except ImportError:
        print("需要 RDKit：pip install rdkit", file=sys.stderr)
        return 2
    if args.text:
        svg, problems = render_reaction(args.text)
        out = Path(args.output or "reaction.svg")
    elif args.input:
        src = Path(args.input)
        text = src.read_text(encoding="utf-8")
        if src.suffix.lower() == ".json":
            svg, problems = render_spec(json.loads(text))
        else:
            svg, problems = render_reaction(text)
        out = Path(args.output) if args.output else src.with_suffix(".svg")
    else:
        ap.error("請給 input 或 --text")
        return 2
    if svg:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(svg, encoding="utf-8")
        print(f"已輸出 {out}")
    for p in problems:
        print(f"⚠ {p}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
