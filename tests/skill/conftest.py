"""ai-tutor-skill 腳本的測試共用設定。"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SKILL_DIR = Path(__file__).resolve().parents[2] / "skills" / "ai-tutor-skill"
SCRIPTS = SKILL_DIR / "scripts"
sys.path.insert(0, str(SCRIPTS))

HAS_FFMPEG = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None
needs_ffmpeg = pytest.mark.skipif(not HAS_FFMPEG, reason="需要 ffmpeg")

LECTURE_BODY = "## 引言\n\n" + "這是一段完整的課程內容，說明觀念、舉例並整理重點。" * 30 + "\n"
COVER = "這門課介紹一個主題。" * 50  # 約 450 字


def run_script(name: str, *args: str, env: dict | None = None, check: bool = False) -> subprocess.CompletedProcess:
    import os

    full_env = dict(os.environ)
    full_env["PYTHONIOENCODING"] = "utf-8"
    if env:
        full_env.update(env)
    res = subprocess.run([sys.executable, str(SCRIPTS / name), *args], capture_output=True, text=True, encoding="utf-8", env=full_env)
    if check and res.returncode != 0:
        raise AssertionError(f"{name} 失敗（{res.returncode}）：\n{res.stdout}\n{res.stderr}")
    return res


def write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def lecture(title: str, objectives: list[str] | None = None, body: str = LECTURE_BODY) -> str:
    objectives = objectives if objectives is not None else ["目標一", "目標二", "目標三"]
    obj = "\n".join(f"  - {o}" for o in objectives)
    return f"---\ntitle: {title}\nobjectives:\n{obj}\n---\n\n{body}"


def question(title: str = "題目", **over) -> str:
    fm = {"title": title, "type": "single-choice", "difficulty": 2, "origin": "ai-authored", "source": "AI 自編（依 1-1 學習目標 1）", "license": "ai-authored"}
    fm.update(over)
    lines = "\n".join(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in fm.items() if v is not None)
    return f"---\n{lines}\n---\n\n下列何者正確？\n\n(A) 甲\n(B) 乙\n(C) 丙\n(D) 丁\n"


def answer(**over) -> str:
    fm = {"answer": "(B)", "verified": True, "verifyNote": "獨立作答一致"}
    fm.update(over)
    lines = "\n".join(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in fm.items() if v is not None)
    return f"---\n{lines}\n---\n\n## 正確答案\n\n(B)，因為乙符合定義。\n\n## 詳解\n\n甲、丙、丁都不符合定義，所以答案是乙。\n"


SLIDES = """---
marp: true
math: katex
---

# 第一頁

- 重點

<!-- _class: lead -->
<!-- 大家好，這一節我們要學習第一個觀念。 -->

---

## 第二頁

```text
---
不是分頁
```

<!-- 接著說明第二個重點。 -->
"""


def make_pack(root: Path, problems: int = 4, with_video: bool = True) -> Path:
    """建立一個能通過檢查的最小學習包。"""
    pids = [f"p{i:02d}" for i in range(1, problems + 1)]
    pack = {
        "format": "ai-tutor-pack",
        "formatVersion": 1,
        "id": "test-pack-abc123",
        "version": "1.0.0",
        "title": "測試學習包",
        "language": "zh-TW",
        "subjectProfile": "science",
        "audience": "高中生",
        "createdAt": "2026-11-17T14:00:00+08:00",
        "generator": {"name": "ai-tutor-skill", "version": "0.1.0", "agent": "test"},
        "sources": [{"title": "講義.pdf", "kind": "pdf", "license": "user-provided"}],
        "overview": {"title": "課程總覽"},
        "chapters": [
            {
                "id": "ch01",
                "title": "第 1 章 測試",
                "intro": {"title": "第 1 章總論"},
                "sections": [{"id": "s01", "number": "1-1", "title": "第一節", "problems": pids}],
            }
        ],
    }
    write(root / "pack.json", json.dumps(pack, ensure_ascii=False, indent=2))
    write(root / "cover.md", COVER)
    write(root / "guidance.md", "## 學習者程度\n\n高中生。\n")
    write(root / "credits.md", "| 檔案 | 來源 | 授權 | 備註 |\n|---|---|---|---|\n")
    write(root / "overview" / "lecture.md", lecture("課程總覽"))
    write(root / "ch01" / "intro" / "lecture.md", lecture("第 1 章總論"))
    sec = root / "ch01" / "s01"
    write(sec / "lecture.md", lecture("1-1 第一節", body=LECTURE_BODY + "\n![示意圖](images/fig.svg)\n\n$$\nE = mc^2\n$$\n"))
    write(sec / "images" / "fig.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>')
    for pid in pids:
        write(sec / "problems" / pid / "question.md", question())
        write(sec / "problems" / pid / "answer.md", answer())
    if with_video:
        v = sec / "video"
        write(v / "slides.md", SLIDES)
        (v / "audio").mkdir(parents=True, exist_ok=True)
        (v / "audio" / "001.mp3").write_bytes(b"fake")
        (v / "audio" / "002.mp3").write_bytes(b"fake")
        write(v / "timing.json", json.dumps({"tts": {"engine": "edge", "voice": "zh-TW-HsiaoChenNeural"}, "slides": [
            {"audio": "audio/001.mp3", "duration": 3.2, "hash": "a"},
            {"audio": "audio/002.mp3", "duration": 2.1, "hash": "b"},
        ]}))
        write(v / "video.json", json.dumps({"items": [{"kind": "slides", "slides": "slides.md", "timing": "timing.json"}]}))
    return root


@pytest.fixture
def pack(tmp_path: Path) -> Path:
    return make_pack(tmp_path / "pack")
