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


def test_online_start_warning(pack: Path):
    """第十七輪：帶不進起點的網站設了 start 給警告（不是錯誤）；能帶入的、start 是 0 的不警告。和 App 的檢查器同一句。"""
    from _common import START_MANUAL_WARNING

    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": "https://example.com/watch?id=1", "start": 90},
        {"kind": "online", "url": "https://www.youtube.com/watch?v=abc12345678", "start": 90},
        {"kind": "online", "url": "https://cdn.example.com/a.mp4", "start": 90},
        {"kind": "online", "url": "https://example.com/other", "start": 0},
    ]}))
    r = validate(pack)
    assert r.ok
    warns = [m for m in messages(r, "warning") if START_MANUAL_WARNING in m]
    assert warns == [f"ch01/s01/video/video.json：items[0]：{START_MANUAL_WARNING}"]


def test_youtube_embed_warnings(pack: Path):
    """第二十二輪：轉不了的內嵌網址、內嵌網址自己帶的 end 都警告（和 review-round22.test.ts 同一批案例）。"""
    from _common import EMBED_END_WARNING, END_MANUAL_WARNING, START_MANUAL_WARNING, UNPLAYABLE_EMBED_WARNING

    clip = "https://www.youtube.com/embed/abc12345678?start=6&end=15"
    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": "https://www.youtube.com/embed?listType=playlist&list=PLC77007E23FF423C6", "start": 90},
        {"kind": "online", "url": "https://www.youtube.com/embed?listType=user_uploads&list=SomeUser"},
        {"kind": "online", "url": clip},
        {"kind": "online", "url": clip, "end": 30},
        {"kind": "online", "url": clip, "start": 20},
        {"kind": "online", "url": "https://www.youtube.com/embed/abc12345678?start=6"},
    ]}))
    r = validate(pack)
    assert r.ok
    kinds = (START_MANUAL_WARNING, END_MANUAL_WARNING, EMBED_END_WARNING, UNPLAYABLE_EMBED_WARNING)
    warns = [m for m in messages(r, "warning") if any(k in m for k in kinds)]
    v = "ch01/s01/video/video.json"
    assert warns == [
        f"{v}：items[0]：{START_MANUAL_WARNING}",
        f"{v}：items[1]：{UNPLAYABLE_EMBED_WARNING}",
        f"{v}：items[2]：{EMBED_END_WARNING}",
        f"{v}：items[3]：{END_MANUAL_WARNING}",
    ]


def test_youtube_embed_start_and_playlist_warnings(pack: Path):
    """第二十三輪：內嵌播放清單網址自己帶的 start、playlist 列的其他影片都警告（和 review-round23.test.ts 同一批案例）。"""
    from _common import EMBED_PLAYLIST_WARNING, EMBED_START_WARNING, START_MANUAL_WARNING

    at90 = "https://www.youtube.com/embed?listType=playlist&list=PLC77007E23FF423C6&start=90"
    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": at90},
        {"kind": "online", "url": at90, "start": 30},
        {"kind": "online", "url": at90, "end": 120},
        {"kind": "online", "url": "https://www.youtube.com/embed/AAAAAAAAAAA?start=90"},
        {"kind": "online", "url": "https://www.youtube.com/embed/AAAAAAAAAAA?playlist=BBBBBBBBBBB,CCCCCCCCCCC"},
        {"kind": "online", "url": "https://www.youtube.com/embed/AAAAAAAAAAA?loop=1&playlist=AAAAAAAAAAA"},
    ]}))
    r = validate(pack)
    assert r.ok
    kinds = (START_MANUAL_WARNING, EMBED_START_WARNING, EMBED_PLAYLIST_WARNING)
    warns = [m for m in messages(r, "warning") if any(k in m for k in kinds)]
    v = "ch01/s01/video/video.json"
    assert warns == [
        f"{v}：items[0]：{EMBED_START_WARNING}",
        f"{v}：items[1]：{START_MANUAL_WARNING}",
        f"{v}：items[4]：{EMBED_PLAYLIST_WARNING}",
    ]


def test_bad_youtube_video_id_warning(pack: Path):
    """第二十四輪：YouTube 影片 ID 不是 11 碼時警告並列出（和 review-round24.test.ts 同一批案例）。"""
    from _common import BAD_VIDEO_ID_WARNING, UNPLAYABLE_EMBED_WARNING

    short, good = "M7lc1UVf-V", "qlzSMFWs0xQ"
    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": f"https://www.youtube.com/embed?playlist={short},{good}"},
        {"kind": "online", "url": f"https://www.youtube.com/watch?v={short}"},
        {"kind": "online", "url": f"https://www.youtube.com/embed/{short}"},
        {"kind": "online", "url": f"https://www.youtube.com/watch?v={good}"},
        {"kind": "online", "url": f"https://www.youtube.com/embed/{good}?loop=1&playlist={good}"},
    ]}))
    r = validate(pack)
    assert r.ok
    warns = [m for m in messages(r, "warning") if BAD_VIDEO_ID_WARNING in m or UNPLAYABLE_EMBED_WARNING in m]
    v = "ch01/s01/video/video.json"
    assert warns == [
        f"{v}：items[0]：{BAD_VIDEO_ID_WARNING}{short}",
        f"{v}：items[1]：{BAD_VIDEO_ID_WARNING}{short}",
        f"{v}：items[2]：{BAD_VIDEO_ID_WARNING}{short}",
        f"{v}：items[2]：{UNPLAYABLE_EMBED_WARNING}",
    ]


def test_empty_youtube_video_id_warning(pack: Path):
    """第二十五輪：空白的影片 ID 警告（標成空白），start 帶不進去也警告（和 review-round25.test.ts 同一批案例）。"""
    from _common import BAD_VIDEO_ID_WARNING, EMPTY_VIDEO_ID, START_MANUAL_WARNING

    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": "https://www.youtube.com/watch?v=", "start": 90},
        {"kind": "online", "url": "https://youtu.be/"},
        {"kind": "online", "url": "https://www.youtube.com/@SomeChannel", "start": 90},
        {"kind": "online", "url": "https://www.youtube.com/watch?v=qlzSMFWs0xQ", "start": 90},
    ]}))
    r = validate(pack)
    assert r.ok
    warns = [m for m in messages(r, "warning") if BAD_VIDEO_ID_WARNING in m or START_MANUAL_WARNING in m]
    v = "ch01/s01/video/video.json"
    assert warns == [
        f"{v}：items[0]：{START_MANUAL_WARNING}",
        f"{v}：items[0]：{BAD_VIDEO_ID_WARNING}{EMPTY_VIDEO_ID}",
        f"{v}：items[1]：{BAD_VIDEO_ID_WARNING}{EMPTY_VIDEO_ID}",
        f"{v}：items[2]：{START_MANUAL_WARNING}",
    ]


def test_youtube_entry_page_warnings(pack: Path):
    """第二十八輪：/shorts、/live 入口頁不警告 ID 空白；設了 start 只給起點帶不進去的警告（和 review-round28.test.ts 同一批案例）。"""
    from _common import BAD_VIDEO_ID_WARNING, EMPTY_VIDEO_ID, START_MANUAL_WARNING

    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": "https://www.youtube.com/shorts/"},
        {"kind": "online", "url": "https://www.youtube.com/live", "start": 30},
        {"kind": "online", "url": "https://www.youtube.com/watch?v="},
    ]}))
    r = validate(pack)
    assert r.ok
    warns = [m for m in messages(r, "warning") if BAD_VIDEO_ID_WARNING in m or START_MANUAL_WARNING in m]
    v = "ch01/s01/video/video.json"
    assert warns == [
        f"{v}：items[1]：{START_MANUAL_WARNING}",
        f"{v}：items[2]：{BAD_VIDEO_ID_WARNING}{EMPTY_VIDEO_ID}",
    ]


def test_youtube_shorts_warnings(pack: Path):
    """第二十七輪：/shorts/<ID> 的 start 不警告，end 照舊警告，ID 截短照舊警告（和 review-round27.test.ts 同一批案例）。"""
    from _common import BAD_VIDEO_ID_WARNING, END_MANUAL_WARNING, START_MANUAL_WARNING

    shorts = "https://www.youtube.com/shorts/iGbiFtk2CUw"
    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": shorts, "start": 25},
        {"kind": "online", "url": shorts, "start": 25, "end": 40},
        {"kind": "online", "url": "https://www.youtube.com/shorts/iGbiFtk2CU", "start": 25},
    ]}))
    r = validate(pack)
    assert r.ok
    kinds = (START_MANUAL_WARNING, END_MANUAL_WARNING, BAD_VIDEO_ID_WARNING)
    warns = [m for m in messages(r, "warning") if any(k in m for k in kinds)]
    v = "ch01/s01/video/video.json"
    assert warns == [
        f"{v}：items[1]：{END_MANUAL_WARNING}",
        f"{v}：items[2]：{START_MANUAL_WARNING}",
        f"{v}：items[2]：{BAD_VIDEO_ID_WARNING}iGbiFtk2CU",
    ]


def test_youtube_live_replay_warnings(pack: Path):
    """第二十六輪：/live/<ID> 的 start 不警告，end 照舊警告，ID 截短照舊警告（和 review-round26.test.ts 同一批案例）。"""
    from _common import BAD_VIDEO_ID_WARNING, END_MANUAL_WARNING, START_MANUAL_WARNING

    live = "https://www.youtube.com/live/M7lc1UVf-VE"
    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": live, "start": 6},
        {"kind": "online", "url": live, "start": 6, "end": 15},
        {"kind": "online", "url": "https://www.youtube.com/live/M7lc1UVf-V", "start": 6},
    ]}))
    r = validate(pack)
    assert r.ok
    kinds = (START_MANUAL_WARNING, END_MANUAL_WARNING, BAD_VIDEO_ID_WARNING)
    warns = [m for m in messages(r, "warning") if any(k in m for k in kinds)]
    v = "ch01/s01/video/video.json"
    assert warns == [
        f"{v}：items[1]：{END_MANUAL_WARNING}",
        f"{v}：items[2]：{START_MANUAL_WARNING}",
        f"{v}：items[2]：{BAD_VIDEO_ID_WARNING}M7lc1UVf-V",
    ]


def test_online_end_warning(pack: Path):
    """第十八輪：沒辦法停在 end 的網站（YouTube、Bilibili、其他）給警告；Vimeo、直接的影音檔不警告。和 App 的檢查器同一句。"""
    from _common import END_MANUAL_WARNING, START_MANUAL_WARNING

    write(pack / "ch01" / "s01" / "video" / "video.json", json.dumps({"items": [
        {"kind": "online", "url": "https://www.youtube.com/watch?v=abc12345678", "start": 30, "end": 90},
        {"kind": "online", "url": "https://example.com/watch?id=1", "end": 90},
        {"kind": "online", "url": "https://vimeo.com/123", "start": 30, "end": 90},
        {"kind": "online", "url": "https://cdn.example.com/a.mp4", "end": 90},
        # 第二十一輪：YouTube 內嵌網址改用一般觀看網址打開，和觀看網址一樣停不在 end（警告）
        {"kind": "online", "url": "https://www.youtube.com/embed/abc12345678?start=30&end=60", "start": 90, "end": 120},
    ]}))
    r = validate(pack)
    assert r.ok
    warns = [m for m in messages(r, "warning") if END_MANUAL_WARNING in m or START_MANUAL_WARNING in m]
    v = "ch01/s01/video/video.json"
    assert warns == [f"{v}：items[0]：{END_MANUAL_WARNING}", f"{v}：items[1]：{END_MANUAL_WARNING}", f"{v}：items[4]：{END_MANUAL_WARNING}"]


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
