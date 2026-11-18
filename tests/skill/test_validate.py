"""validate_pack.py：格式規格 §9 的錯誤與警告。"""
from __future__ import annotations

import json
from pathlib import Path

from conftest import answer, lecture, question, run_script, write
from validate_pack import validate


def messages(report, level: str) -> list[str]:
    return [f"{i.path}：{i.message}" for i in report.issues if i.level == level]


def edit_pack_json(root: Path, change) -> None:
    data = json.loads((root / "pack.json").read_text(encoding="utf-8"))
    change(data)
    (root / "pack.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def test_valid_pack_has_no_errors_or_warnings(pack: Path):
    r = validate(pack)
    assert r.ok, messages(r, "error")
    assert messages(r, "warning") == []
    assert r.stats["lectures"] == 3
    assert r.stats["problems"] == 4 and r.stats["verified"] == 4
    assert r.stats["slides"] == 2
    assert abs(r.stats["audioSeconds"] - 5.3) < 1e-6


def test_cli_exit_codes(pack: Path):
    assert run_script("validate_pack.py", str(pack)).returncode == 0
    (pack / "cover.md").unlink()
    res = run_script("validate_pack.py", str(pack), "--json")
    assert res.returncode == 1
    data = json.loads(res.stdout)
    assert not data["ok"] and any("cover.md" in e["path"] for e in data["errors"])


def test_accepts_work_folder_containing_pack(tmp_path: Path, pack: Path):
    assert run_script("validate_pack.py", str(pack.parent)).returncode == 0


def test_pack_json_field_errors(pack: Path):
    def change(d):
        d["id"] = "Bad ID"
        d["version"] = "1.0"
        d["subjectProfile"] = "medicine"
        d["createdAt"] = "yesterday"
        d["chapters"][0]["sections"][0]["id"] = "intro"
        d["sources"][0]["kind"] = "book"

    edit_pack_json(pack, change)
    errs = "\n".join(messages(validate(pack), "error"))
    for needle in ("id 必須符合", "version 必須是語意化版本號", "subjectProfile", "createdAt", "保留名稱「intro」", "sources[0].kind"):
        assert needle in errs


def test_chapter_id_work_is_reserved(pack: Path):
    # 學習包根目錄的 work/ 是放中間產物的地方，打包時會略過，所以章節 id 不能叫 work
    def change(d):
        d["chapters"][0]["id"] = "work"

    edit_pack_json(pack, change)
    errs = "\n".join(messages(validate(pack), "error"))
    assert "保留名稱「work」" in errs


def test_chapter_without_sections_and_duplicate_ids(pack: Path):
    def change(d):
        d["chapters"].append({"id": "ch01", "title": "重複", "sections": []})

    edit_pack_json(pack, change)
    errs = "\n".join(messages(validate(pack), "error"))
    assert "「ch01」重複" in errs
    assert "至少一節" in errs


def test_lecture_front_matter_errors(pack: Path):
    write(pack / "overview" / "lecture.md", "---\ntitle: 總覽\nobjectives: []\n---\n\n內容")
    write(pack / "ch01" / "intro" / "lecture.md", "---\ntitle: [壞掉\n---\n內容")
    r = validate(pack)
    errs = "\n".join(messages(r, "error"))
    assert "overview/lecture.md：objectives 必須是非空的字串陣列" in errs
    assert "ch01/intro/lecture.md：front matter 不是合法的 YAML" in errs


def test_objective_count_and_short_lecture_are_warnings(pack: Path):
    write(pack / "overview" / "lecture.md", lecture("總覽", ["只有一條"], body="很短的內容。"))
    r = validate(pack)
    assert r.ok
    warns = "\n".join(messages(r, "warning"))
    assert "學習目標有 1 條" in warns
    assert "內容可能太短" in warns


def test_markdown_errors(pack: Path):
    body = (
        "## 內容\n\n"
        "![不存在](images/missing.png)\n\n"
        "![網路圖](https://example.com/a.png)\n\n"
        "![外面](../../../outside.png)\n\n"
        "$$\nx\n\n"
        "```python\nprint(1)\n"
    )
    write(pack / "ch01" / "s01" / "lecture.md", lecture("1-1", body=body))
    errs = "\n".join(messages(validate(pack), "error"))
    assert "images/missing.png」找不到" in errs
    assert "網路圖片" in errs
    assert "跑出學習包" in errs
    assert "$$ 不成對" in errs
    assert "沒有關閉" in errs


def test_dollar_signs_inside_code_are_ignored(pack: Path):
    body = "## 內容\n\n```bash\necho $$\n```\n\n行內 `$$` 也不算。\n" + "說明" * 300
    write(pack / "ch01" / "s01" / "lecture.md", lecture("1-1", body=body))
    assert validate(pack).ok


def test_problem_errors(pack: Path):
    p = pack / "ch01" / "s01" / "problems"
    write(p / "p01" / "question.md", question(type="quiz", difficulty=9, license=None, source=None))
    write(p / "p02" / "answer.md", answer(verified="yes", answer=None))
    (p / "p03" / "answer.md").unlink()
    errs = "\n".join(messages(validate(pack), "error"))
    assert "p01/question.md：type 必須是" in errs
    assert "difficulty 必須是 1～5" in errs
    assert "缺少 source" in errs
    assert "缺少 license" in errs
    assert "p02/answer.md：缺少 answer" in errs
    assert "verified 必須是 true 或 false" in errs
    assert "p03/answer.md：缺少 answer.md" in errs


def test_problem_warnings(pack: Path):
    p = pack / "ch01" / "s01" / "problems"
    write(p / "p01" / "answer.md", answer(verified=False, verifyNote="兩次答案不同"))
    write(p / "p02" / "question.md", question(license="CC-BY-4.0"))
    r = validate(pack)
    assert r.ok
    warns = "\n".join(messages(r, "warning"))
    assert "尚未驗證（verified: false）：兩次答案不同" in warns
    assert "license 應該也是 ai-authored" in warns
    assert r.stats["verified"] == 3


def test_problem_count_warning(tmp_path: Path):
    from conftest import make_pack

    root = make_pack(tmp_path / "pack", problems=3)
    warns = "\n".join(messages(validate(root), "warning"))
    assert "這一節有 3 題，建議 4～10 題" in warns


def test_unlisted_items_are_warnings(pack: Path):
    (pack / "work").mkdir()
    (pack / "ch01" / "s02").mkdir()
    (pack / "ch01" / "s01" / "problems" / "p99").mkdir()
    warns = "\n".join(messages(validate(pack), "warning"))
    assert "work：工作資料夾" in warns
    assert "ch01/s02：pack.json 沒有列出" in warns
    assert "p99：pack.json 的 problems 沒有列出這一題" in warns


def test_video_errors(pack: Path):
    v = pack / "ch01" / "s01" / "video"
    timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
    timing["slides"] = timing["slides"][:1]
    (v / "timing.json").write_text(json.dumps(timing), encoding="utf-8")
    write(v / "video.json", json.dumps({"items": [
        {"kind": "slides"},
        {"kind": "online", "url": "youtube.com/watch", "start": 30, "end": 10},
        {"kind": "file", "path": "missing.mp4"},
        {"kind": "dvd"},
    ]}))
    errs = "\n".join(messages(validate(pack), "error"))
    assert "timing 有 1 頁，投影片有 2 頁" in errs
    assert "url 必須是 http(s) 網址" in errs
    assert "end 必須大於 start" in errs
    assert "找不到 missing.mp4" in errs
    assert "items[3].kind" in errs


def test_slides_narration_warnings(pack: Path):
    v = pack / "ch01" / "s01" / "video"
    write(v / "slides.md", "---\nmarp: true\n---\n\n# 一\n\n<!-- 公式是 $x^2$ -->\n\n---\n\n# 二\n")
    (v / "timing.json").unlink()
    r = validate(pack)
    assert r.ok
    warns = "\n".join(messages(r, "warning"))
    assert "第 1 頁的旁白有 LaTeX" in warns
    assert "第 2 頁沒有旁白" in warns
    assert "沒有 timing.json" in warns


def test_silent_slide_without_audio_is_allowed(pack: Path):
    v = pack / "ch01" / "s01" / "video"
    timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
    timing["slides"][1] = {"audio": None, "duration": 4.0, "hash": "x"}
    (v / "timing.json").write_text(json.dumps(timing), encoding="utf-8")
    assert validate(pack).ok


def test_cover_length_warning(pack: Path):
    write(pack / "cover.md", "太短的封面。")
    warns = "\n".join(messages(validate(pack), "warning"))
    assert "封面約" in warns
