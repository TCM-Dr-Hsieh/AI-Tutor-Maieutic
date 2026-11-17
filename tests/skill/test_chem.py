"""化學格式（docs/chem.md）：reaction 語法、化學文字、render_chem.py、check_chem.py。"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "skills" / "ai-tutor-skill" / "scripts"
ENV = {**os.environ, "PYTHONIOENCODING": "utf-8"}
sys.path.insert(0, str(SCRIPTS))

from conftest import make_pack  # noqa: E402
from _chem import chem_runs, map_to_index, parse_arrow, parse_reaction, reaction_to_spec, split_tokens  # noqa: E402


def test_chem_runs():
    assert chem_runs("H2SO4") == [("H", "normal"), ("2", "sub"), ("SO", "normal"), ("4", "sub")]
    assert [k for _, k in chem_runs("H3O+")] == ["normal", "sub", "normal", "sup"]
    assert chem_runs("Fe2+") == [("Fe", "normal"), ("2+", "sup")]
    assert chem_runs("OH-")[1] == ("−", "sup")
    assert all(k == "normal" for _, k in chem_runs("-78 °C"))


def test_tokens_and_arrows():
    assert split_tokens('A --[1) O3; 2) Zn, H2O]--> "crude product" {2}') == ["A", "--[1) O3; 2) Zn, H2O]-->", '"crude product"', "{2}"]
    a = parse_arrow("--[H2SO4][Δ]-->")
    assert (a.arrow, a.above, a.below) == ("forward", "H2SO4", "Δ")
    assert parse_arrow("<=[H+]=>").arrow == "equilibrium"
    assert parse_arrow("->") is None
    assert map_to_index("[OH-:1].C[C:2](=O)Cl") == {1: 0, 2: 2}


def test_reaction_parse_same_as_app():
    """與 src/chem/render.test.ts 的「多列、接續、係數、編號、文字、註解」相同。"""
    p = parse_reaction('# 註解\nOC1CCCCC1 {1} --[H2SO4][Δ]--> C1=CCCCC1 {2} + O\n\n--[Br2][CCl4]--> BrC1CCCCC1Br\n2 CCO --> "product"')
    assert p.errors == []
    assert [(r.line, r.continues, len(r.tokens)) for r in p.rows] == [(2, False, 5), (4, True, 2), (5, False, 3)]
    types = [i["type"] for i in reaction_to_spec(p)["items"]]
    assert types == ["mol", "arrow", "mol", "plus", "mol", "break", "arrow", "mol", "break", "text", "mol", "arrow", "text"]


def test_reaction_errors_same_as_app():
    p = parse_reaction("CCO CCC\nCCO +\n--> CCO\nCCO -> CC\n{1} CCO\nCCO -->")
    assert [e.line for e in p.errors] == [1, 2, 3, 4, 5, 6]
    assert p.errors[0].message == "兩個物種之間要有「 + 」或箭頭"
    assert p.errors[2].message == "第一列不能以箭頭開頭"


rdkit = pytest.importorskip("rdkit")

from render_chem import render_reaction, render_spec  # noqa: E402


def test_render_mechanism():
    spec = {
        "items": [
            {"type": "mol", "id": "a", "smiles": "[OH-:1]"},
            {"type": "plus"},
            {"type": "mol", "id": "b", "smiles": "C[C:2](=[O:3])Cl", "label": "1"},
            {"type": "arrow", "above": "H2O"},
            {"type": "mol", "id": "c", "smiles": "CC(=O)O", "bracket": "ts"},
            {"type": "break"},
            {"type": "projection", "projection": "newman", "front": ["CH3", "H", "H"], "back": ["CH3", "H", "H"], "angle": 180},
            {"type": "projection", "projection": "haworth", "substituents": {"1": {"up": "OH", "down": "H"}}},
        ],
        "electrons": [
            {"from": {"mol": "a", "atom": 1}, "to": {"mol": "b", "atom": 2}},
            {"from": {"mol": "b", "bond": [2, 3]}, "to": {"mol": "b", "atom": 3}, "kind": "single"},
        ],
        "annotations": [{"mol": "a", "atom": 1, "lonePairs": 3}, {"mol": "b", "atom": 2, "partial": "+"}],
    }
    svg, warnings = render_spec(spec)
    assert warnings == []
    assert svg.startswith("<svg")
    assert svg.count('stroke="#d22"') == 3  # 兩條曲線＋一個魚鉤
    assert "‡" in svg and "δ" in svg
    # 原子對應編號不顯示：有編號與沒編號的畫出來一樣
    assert render_spec({"items": [{"type": "mol", "id": "x", "smiles": "C[C:2](=[O:3])Cl"}]})[0] == render_spec({"items": [{"type": "mol", "id": "x", "smiles": "CC(=O)Cl"}]})[0]


def test_render_problems():
    _, warnings = render_spec({"items": [{"type": "mol", "id": "a", "smiles": "CC[O:1]"}, {"type": "mol", "id": "b", "smiles": "C1CC"}], "electrons": [{"from": {"mol": "a", "atom": 9}, "to": {"mol": "a", "atom": 1}}]})
    assert len(warnings) == 2 and "畫不出來" in warnings[0] and "原子 9" in warnings[1]
    svg, problems = render_reaction("OC1CCCCC1 --[H2SO4][Δ]--> C1=CCCCC1 + O\nCCO CCC")
    assert svg and problems == ["第 2 行：兩個物種之間要有「 + 」或箭頭"]


def test_render_cli(tmp_path: Path):
    out = tmp_path / "rxn.svg"
    r = subprocess.run([sys.executable, str(SCRIPTS / "render_chem.py"), "--text", "CCO --[H2SO4][170 °C]--> C=C + O", "-o", str(out)], capture_output=True, text=True, encoding="utf-8", env=ENV)
    assert r.returncode == 0, r.stdout + r.stderr
    assert out.read_text(encoding="utf-8").startswith("<svg")


def test_check_chem(tmp_path: Path):
    root = make_pack(tmp_path)
    lec = root / "ch01" / "s01" / "lecture.md"
    lec.write_text(lec.read_text(encoding="utf-8") + "\n```reaction\nCCO --> C1CC\nCC --> [C]C\n```\n", encoding="utf-8")
    ans = root / "ch01" / "s01" / "problems" / "p01" / "answer.md"
    ans.write_text(ans.read_text(encoding="utf-8").replace("verified: true", 'verified: true\nanswerSmiles: ["C1=CCCCC1", "C(C"]'), encoding="utf-8")
    r = subprocess.run([sys.executable, str(SCRIPTS / "check_chem.py"), str(root), "--json"], capture_output=True, text=True, encoding="utf-8", env=ENV)
    assert r.returncode == 1
    msgs = [p["message"] for p in json.loads(r.stdout)["problems"]]
    assert any("C1CC RDKit 讀不出來" in m for m in msgs)
    assert any("[C]C 有未成對電子" in m for m in msgs)
    assert any("answerSmiles「C(C」" in m for m in msgs)
    assert not any("C1=CCCCC1" in m for m in msgs)


def test_chem_format_copy_is_current():
    """skill 會單獨散布，所以帶一份格式規格；必須與 docs/chem.md 相同。"""
    repo = Path(__file__).resolve().parents[2]
    assert (repo / "skills/ai-tutor-skill/references/chem-format.md").read_bytes() == (repo / "docs/chem.md").read_bytes()
