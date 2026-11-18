"""檢查學習包，沒有錯誤就打包成 <id>-<version>.zip。

用法：
  python package_pack.py <學習包資料夾> [--out dist]
"""
from __future__ import annotations

import argparse
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import find_pack_root, load_json, setup_console  # noqa: E402
from validate_pack import print_report, validate  # noqa: E402

SKIP_NAMES = {"Thumbs.db", "desktop.ini", "__pycache__"}
# 只跳過學習包最上層的 work/（中間產物）；章節或其他地方叫 work 的資料夾照常打包
SKIP_TOP = {"work"}
# 已經壓縮過的格式直接存放，不再壓縮（省時間，大小幾乎一樣）
STORED_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp3", ".m4a", ".ogg", ".opus", ".mp4", ".webm", ".m4v", ".zip"}


def pack_files(root: Path) -> list[Path]:
    out = []
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root)
        if rel.parts[0] in SKIP_TOP or any(part.startswith(".") or part in SKIP_NAMES for part in rel.parts):
            continue
        if p.is_file() and not p.name.endswith(".tmp"):
            out.append(p)
    return out


def build_zip(root: Path, dest: Path) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".zip.tmp")
    files = pack_files(root)
    with zipfile.ZipFile(tmp, "w") as zf:
        for p in files:
            method = zipfile.ZIP_STORED if p.suffix.lower() in STORED_EXTS else zipfile.ZIP_DEFLATED
            zf.write(p, p.relative_to(root).as_posix(), compress_type=method)
    tmp.replace(dest)
    return len(files)


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pack", type=Path)
    ap.add_argument("--out", type=Path, default=None, help="輸出資料夾（預設：學習包旁邊的 dist/）")
    args = ap.parse_args()
    root = find_pack_root(args.pack)
    report = validate(root)
    if not report.ok:
        print_report(report)
        print("\n有錯誤，沒有打包。")
        sys.exit(1)
    pack = load_json(root / "pack.json")
    out = args.out or root.parent / "dist"
    dest = out / f"{pack['id']}-{pack['version']}.zip"
    n = build_zip(root, dest)
    warn = f"（{len(report.warnings)} 個警告，執行 validate_pack.py 查看）" if report.warnings else ""
    print(f"✓ 已打包 {n} 個檔案：{dest}（{dest.stat().st_size / 1024 / 1024:.1f} MB）{warn}")


if __name__ == "__main__":
    main()
