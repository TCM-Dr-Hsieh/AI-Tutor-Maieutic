"""檢查學習包裡的化學內容（docs/chem.md）：用 RDKit 確認 SMILES 都畫得出來。

檢查範圍：所有 .md 的 ```reaction、```smiles 區塊，以及題目 answer.md 的 answerSmiles。
validate_pack.py 只檢查語法（不需要 RDKit）；這個腳本檢查化學上是否合理。

用法：python check_chem.py <學習包資料夾> [--json]
結束碼：0 = 沒有問題；1 = 有問題；2 = 沒有安裝 RDKit。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _chem import parse_reaction, strip_maps  # noqa: E402
from _common import fenced_blocks, split_front_matter  # noqa: E402


def smiles_problem(smiles: str) -> str | None:
    """畫不出來時回傳原因。"""
    from rdkit import Chem, RDLogger

    RDLogger.DisableLog("rdApp.*")
    params = Chem.SmilesParserParams()
    params.removeHs = False
    mol = Chem.MolFromSmiles(strip_maps(smiles.strip()), params)
    if mol is None:
        return "RDKit 讀不出來（檢查括號、環的編號、價數）"
    radicals = [a.GetSymbol() for a in mol.GetAtoms() if a.GetNumRadicalElectrons() > 0]
    if radicals and "[" in smiles:
        return f"有未成對電子（{'、'.join(radicals)}）：不是自由基的話，方括號原子要寫出氫數，例如 [CH3]、[OH]"
    return None


def check_pack(root: Path) -> list[dict]:
    problems: list[dict] = []

    def add(path: Path, message: str) -> None:
        problems.append({"path": path.relative_to(root).as_posix(), "message": message})

    for md in sorted(root.rglob("*.md")):
        text = md.read_text(encoding="utf-8")
        front, body, _err = split_front_matter(text)
        lines = body.splitlines()
        for lang, first, content in fenced_blocks(lines):
            if lang == "reaction":
                parsed = parse_reaction("\n".join(content))
                for e in parsed.errors:
                    add(md, f"第 {first + e.line - 1} 行（reaction 區塊）：{e.message}")
                for row in parsed.rows:
                    for t in row.tokens:
                        if t.kind == "species" and t.species == "smiles":
                            why = smiles_problem(t.value)
                            if why:
                                add(md, f"第 {first + row.line - 1} 行（reaction 區塊）：{t.value} {why}")
            elif lang == "smiles":
                for k, s in enumerate(content):
                    if s.strip():
                        why = smiles_problem(s)
                        if why:
                            add(md, f"第 {first + k} 行（smiles 區塊）：{s.strip()} {why}")
        if md.name == "answer.md" and isinstance(front, dict) and "answerSmiles" in front:
            sm = front["answerSmiles"]
            for s in sm if isinstance(sm, list) else [sm]:
                if not isinstance(s, str) or not s.strip():
                    add(md, "answerSmiles 必須是非空字串或字串陣列（SMILES）")
                    continue
                why = smiles_problem(s)
                if why:
                    add(md, f"answerSmiles「{s}」{why}")
    return problems


def main() -> int:
    ap = argparse.ArgumentParser(description="用 RDKit 檢查學習包裡的 SMILES")
    ap.add_argument("pack", help="學習包資料夾")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    try:
        import rdkit  # noqa: F401
    except ImportError:
        print("需要 RDKit：pip install rdkit", file=sys.stderr)
        return 2
    root = Path(args.pack).resolve()
    problems = check_pack(root)
    if args.json:
        print(json.dumps({"problems": problems}, ensure_ascii=False, indent=2))
    else:
        for p in problems:
            print(f"✗ {p['path']}：{p['message']}")
        print("化學內容沒有問題。" if not problems else f"共 {len(problems)} 個問題。")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
