"""把素材（PDF、Word、純文字、Markdown）轉成 Markdown，並擷取圖片，給 agent 閱讀。

用法：
  python extract_sources.py <檔案…> --out work/sources [--render-pages]

輸出：
  work/sources/<檔名>.md              文字（PDF 每頁前面有 <!-- 第 N 頁 --> 標記）
  work/sources/images/<檔名>/*.png    擷取出的圖片
  work/sources/pages/<檔名>/p001.png  頁面截圖（文字很少的頁面自動輸出；--render-pages 全部輸出）
  work/sources/manifest.json          每份素材的摘要

文字很少的頁面多半是掃描檔或圖表，請直接看頁面截圖。
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import find_images, is_external, setup_console, write_json  # noqa: E402

MIN_IMAGE_PX = 80  # 小於這個尺寸的圖片（圖示、裝飾線）略過
SPARSE_TEXT_CHARS = 60  # 一頁少於這麼多字，視為掃描頁或圖表頁，輸出頁面截圖


def safe_stem(path: Path) -> str:
    stem = re.sub(r"[\\/:*?\"<>|\s]+", "_", path.stem).strip("_")
    return stem or "source"


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------


def extract_pdf(src: Path, out: Path, stem: str, render_all: bool) -> dict:
    import pypdfium2 as pdfium
    import pypdfium2.raw as pdfium_c

    img_dir = out / "images" / stem
    page_dir = out / "pages" / stem
    pdf = pdfium.PdfDocument(str(src))
    md: list[str] = [f"# {src.name}", ""]
    images: list[str] = []
    rendered: list[int] = []
    total_chars = 0
    for i in range(len(pdf)):
        page = pdf[i]
        no = i + 1
        textpage = page.get_textpage()
        text = textpage.get_text_range().replace("\r\n", "\n").replace("\r", "\n").strip()
        textpage.close()
        total_chars += len(text)
        md.append(f"<!-- 第 {no} 頁 -->")
        md.append(text if text else "（這一頁沒有可擷取的文字，請看頁面截圖）")
        # 嵌入的圖片
        k = 0
        for obj in page.get_objects(filter=[pdfium_c.FPDF_PAGEOBJ_IMAGE]):
            try:
                w, h = obj.get_px_size()
            except Exception:
                continue
            if w < MIN_IMAGE_PX or h < MIN_IMAGE_PX:
                continue
            k += 1
            img_dir.mkdir(parents=True, exist_ok=True)
            dest = img_dir / f"p{no:03d}-{k:02d}.png"
            try:
                bitmap = obj.get_bitmap(render=True)
                bitmap.to_pil().save(dest)
            except Exception:
                try:
                    obj.extract(str(dest.with_suffix("")))
                    found = sorted(img_dir.glob(f"p{no:03d}-{k:02d}.*"))
                    if not found:
                        continue
                    dest = found[0]
                except Exception:
                    continue
            rel = dest.relative_to(out).as_posix()
            images.append(rel)
            md.append(f"\n![第 {no} 頁圖 {k}（{w}×{h}）]({rel})")
        # 頁面截圖
        if render_all or len(text) < SPARSE_TEXT_CHARS:
            page_dir.mkdir(parents=True, exist_ok=True)
            dest = page_dir / f"p{no:03d}.png"
            page.render(scale=2).to_pil().save(dest)
            rendered.append(no)
            md.append(f"\n![第 {no} 頁截圖]({dest.relative_to(out).as_posix()})")
        md.append("")
        page.close()
    pages = len(pdf)
    pdf.close()
    (out / f"{stem}.md").write_text("\n".join(md), encoding="utf-8")
    return {"pages": pages, "chars": total_chars, "images": images, "renderedPages": rendered}


# ---------------------------------------------------------------------------
# Word（.docx）
# ---------------------------------------------------------------------------

_HEADING_RE = re.compile(r"(?:heading|標題)\s*(\d)", re.I)


def extract_docx(src: Path, out: Path, stem: str) -> dict:
    import docx  # python-docx
    from docx.oxml.ns import qn
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    document = docx.Document(str(src))
    img_dir = out / "images" / stem
    md: list[str] = [f"# {src.name}", ""]
    images: list[str] = []
    saved: dict[str, str] = {}
    total_chars = 0

    def save_image(rid: str) -> str | None:
        if rid in saved:
            return saved[rid]
        part = document.part.related_parts.get(rid)
        if part is None or not hasattr(part, "blob"):
            return None
        ext = Path(getattr(part, "partname", "image.png")).suffix or ".png"
        img_dir.mkdir(parents=True, exist_ok=True)
        dest = img_dir / f"img-{len(saved) + 1:02d}{ext}"
        dest.write_bytes(part.blob)
        rel = dest.relative_to(out).as_posix()
        saved[rid] = rel
        images.append(rel)
        return rel

    def para_md(p: Paragraph) -> str:
        nonlocal total_chars
        text = p.text.strip()
        total_chars += len(text)
        parts: list[str] = []
        style = (p.style.name if p.style is not None else "") or ""
        m = _HEADING_RE.search(style)
        if text:
            if m:
                parts.append("#" * min(int(m.group(1)) + 1, 6) + " " + text)
            elif "list" in style.lower() or "清單" in style:
                parts.append("- " + text)
            else:
                parts.append(text)
        for blip in p._p.iter(qn("a:blip")):
            rid = blip.get(qn("r:embed"))
            rel = save_image(rid) if rid else None
            if rel:
                parts.append(f"![圖]({rel})")
        return "\n\n".join(parts)

    def table_md(t: Table) -> str:
        rows = []
        for r in t.rows:
            cells = [c.text.strip().replace("\n", " ").replace("|", "\\|") for c in r.cells]
            rows.append("| " + " | ".join(cells) + " |")
        if not rows:
            return ""
        ncol = rows[0].count("|") - 1
        rows.insert(1, "|" + " --- |" * ncol)
        return "\n".join(rows)

    body = document.element.body
    for child in body.iterchildren():
        if child.tag == qn("w:p"):
            s = para_md(Paragraph(child, document))
        elif child.tag == qn("w:tbl"):
            s = table_md(Table(child, document))
        else:
            continue
        if s:
            md.extend([s, ""])
    (out / f"{stem}.md").write_text("\n".join(md), encoding="utf-8")
    return {"chars": total_chars, "images": images}


# ---------------------------------------------------------------------------
# 純文字、Markdown
# ---------------------------------------------------------------------------


def extract_text(src: Path, out: Path, stem: str) -> dict:
    raw = src.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "cp950", "big5", "gb18030", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    images: list[str] = []
    if src.suffix.lower() in (".md", ".markdown"):
        img_dir = out / "images" / stem
        for _alt, target in find_images(text):
            if is_external(target):
                continue
            p = (src.parent / target).resolve()
            if not p.is_file():
                continue
            img_dir.mkdir(parents=True, exist_ok=True)
            dest = img_dir / p.name
            shutil.copyfile(p, dest)
            rel = dest.relative_to(out).as_posix()
            images.append(rel)
            text = text.replace(f"]({target})", f"]({rel})")
    (out / f"{stem}.md").write_text(text, encoding="utf-8")
    return {"chars": len(text), "images": images}


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="+", type=Path)
    ap.add_argument("--out", type=Path, default=Path("work/sources"))
    ap.add_argument("--render-pages", action="store_true", help="PDF 每一頁都輸出截圖")
    args = ap.parse_args()

    out: Path = args.out
    out.mkdir(parents=True, exist_ok=True)
    manifest_path = out / "manifest.json"
    manifest: list[dict] = []
    if manifest_path.is_file():
        import json

        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    used = {m["output"] for m in manifest}

    for src in args.files:
        if not src.is_file():
            print(f"找不到檔案：{src}", file=sys.stderr)
            continue
        stem = safe_stem(src)
        n = 2
        while f"{stem}.md" in used and not any(m["source"] == str(src.resolve()) for m in manifest if m["output"] == f"{stem}.md"):
            stem = f"{safe_stem(src)}-{n}"
            n += 1
        suffix = src.suffix.lower()
        try:
            if suffix == ".pdf":
                info = extract_pdf(src, out, stem, args.render_pages)
                kind = "pdf"
            elif suffix == ".docx":
                info = extract_docx(src, out, stem)
                kind = "docx"
            elif suffix in (".txt", ".md", ".markdown"):
                info = extract_text(src, out, stem)
                kind = "md" if suffix != ".txt" else "txt"
            else:
                print(f"不支援的格式（{suffix}）：{src}。.doc 請先另存成 .docx。", file=sys.stderr)
                continue
        except Exception as e:  # 單一檔案失敗不影響其他檔案
            print(f"處理失敗：{src}：{e}", file=sys.stderr)
            continue
        entry = {"source": str(src.resolve()), "name": src.name, "kind": kind, "output": f"{stem}.md", **info}
        manifest = [m for m in manifest if m["output"] != entry["output"]] + [entry]
        used.add(entry["output"])
        extra = f"，{info['pages']} 頁" if "pages" in info else ""
        sparse = f"，文字很少的頁面：{info['renderedPages']}" if info.get("renderedPages") else ""
        print(f"✓ {src.name} → {out / entry['output']}（{info['chars']} 字{extra}，{len(info['images'])} 張圖{sparse}）")

    write_json(manifest_path, manifest)


if __name__ == "__main__":
    main()
