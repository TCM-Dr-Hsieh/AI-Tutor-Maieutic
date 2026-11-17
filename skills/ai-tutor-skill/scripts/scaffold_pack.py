"""依 pack.json 建立學習包的資料夾（不會覆寫任何既有檔案）。

用法：
  python scaffold_pack.py <學習包資料夾>
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import find_pack_root, iter_lectures, load_json, setup_console  # noqa: E402


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pack", type=Path)
    args = ap.parse_args()
    root = find_pack_root(args.pack)
    pack = load_json(root / "pack.json")
    created: list[str] = []

    def mk(p: Path) -> None:
        if not p.exists():
            p.mkdir(parents=True)
            created.append(p.relative_to(root).as_posix())

    todo: list[str] = []
    for name in ("cover.md", "guidance.md", "credits.md"):
        if not (root / name).exists():
            todo.append(name)
    for lec in iter_lectures(root, pack):
        mk(lec.dir / "images")
        if not (lec.dir / "lecture.md").exists():
            todo.append(f"{lec.node_path}/lecture.md")
        for pid in lec.problems:
            mk(lec.dir / "problems" / pid)
            for f in ("question.md", "answer.md"):
                if not (lec.dir / "problems" / pid / f).exists():
                    todo.append(f"{lec.node_path}/problems/{pid}/{f}")

    print(f"建立了 {len(created)} 個資料夾。" if created else "資料夾都已存在。")
    if todo:
        print(f"還要寫的檔案（{len(todo)}）：")
        for t in todo:
            print(f"  {t}")


if __name__ == "__main__":
    main()
