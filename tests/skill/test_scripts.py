"""各腳本的整合測試（以子行程執行，與實際使用方式相同）。"""
from __future__ import annotations

import base64
import json
import subprocess
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from conftest import make_pack, needs_ffmpeg, run_script, write


# ---------------------------------------------------------------------------
# 打包、建立資料夾、狀態
# ---------------------------------------------------------------------------


def test_package_excludes_hidden_and_work(tmp_path: Path, pack: Path):
    write(pack / ".DS_Store", "x")
    write(pack / "ch01" / "s01" / "images" / ".hidden.png", "x")
    res = run_script("package_pack.py", str(pack), "--out", str(tmp_path / "dist"), check=True)
    assert "已打包" in res.stdout
    z = tmp_path / "dist" / "test-pack-abc123-1.0.0.zip"
    with zipfile.ZipFile(z) as zf:
        names = zf.namelist()
    assert "pack.json" in names and "ch01/s01/problems/p01/question.md" in names
    assert not any(".DS_Store" in n or ".hidden" in n for n in names)
    assert all("\\" not in n for n in names)


def test_package_refuses_invalid_pack(tmp_path: Path, pack: Path):
    (pack / "guidance.md").unlink()
    res = run_script("package_pack.py", str(pack), "--out", str(tmp_path / "dist"))
    assert res.returncode == 1 and "沒有打包" in res.stdout
    assert not (tmp_path / "dist").exists()


def test_scaffold_creates_folders_and_lists_todo(tmp_path: Path):
    root = tmp_path / "pack"
    data = json.loads((make_pack(tmp_path / "src", problems=4, with_video=False) / "pack.json").read_text(encoding="utf-8"))
    write(root / "pack.json", json.dumps(data, ensure_ascii=False))
    res = run_script("scaffold_pack.py", str(root), check=True)
    assert (root / "overview" / "images").is_dir()
    assert (root / "ch01" / "intro" / "images").is_dir()
    assert (root / "ch01" / "s01" / "problems" / "p04").is_dir()
    assert "ch01/s01/problems/p04/answer.md" in res.stdout
    assert "cover.md" in res.stdout


def test_pack_status(pack: Path):
    res = run_script("pack_status.py", str(pack), "--json", check=True)
    rows = {r["node"]: r for r in json.loads(res.stdout)}
    assert rows["ch01/s01"]["problems"] == {"planned": 4, "written": 4, "verified": 4}
    assert rows["ch01/s01"]["video"] == "投影片 2 頁／語音 2"
    assert rows["overview"]["video"] == "—"
    text = run_script("pack_status.py", str(pack), check=True).stdout
    assert "ch01/s01" in text and "4／4／4" in text


# ---------------------------------------------------------------------------
# 素材解析
# ---------------------------------------------------------------------------


def _png(path: Path, size=(200, 120), color=(200, 30, 30)) -> Path:
    from PIL import Image

    Image.new("RGB", size, color).save(path)
    return path


def test_extract_docx(tmp_path: Path):
    import docx

    doc = docx.Document()
    doc.add_heading("第一章 緒論", level=1)
    doc.add_paragraph("這是內文。")
    doc.add_picture(str(_png(tmp_path / "a.png")))
    t = doc.add_table(rows=2, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text = "欄一", "欄二"
    t.cell(1, 0).text, t.cell(1, 1).text = "甲", "乙"
    src = tmp_path / "講義 v1.docx"
    doc.save(src)
    out = tmp_path / "sources"
    res = run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    md = (out / "講義_v1.md").read_text(encoding="utf-8")
    assert "## 第一章 緒論" in md and "這是內文。" in md
    assert "| 欄一 | 欄二 |" in md and "| 甲 | 乙 |" in md
    assert "![圖](images/講義_v1/img-01.png)" in md
    assert (out / "images" / "講義_v1" / "img-01.png").is_file()
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    assert manifest[0]["kind"] == "docx" and "1 張圖" in res.stdout


def test_extract_scanned_pdf_renders_pages(tmp_path: Path):
    from PIL import Image

    src = tmp_path / "scan.pdf"
    pages = [Image.new("RGB", (600, 800), c) for c in ((255, 255, 255), (230, 230, 230))]
    pages[0].save(src, save_all=True, append_images=pages[1:])
    out = tmp_path / "sources"
    res = run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    assert "2 頁" in res.stdout and "文字很少的頁面：[1, 2]" in res.stdout
    assert (out / "pages" / "scan" / "p001.png").is_file()
    md = (out / "scan.md").read_text(encoding="utf-8")
    assert "<!-- 第 2 頁 -->" in md and "pages/scan/p002.png" in md


def test_extract_markdown_copies_images(tmp_path: Path):
    _png(tmp_path / "pic.png")
    src = write(tmp_path / "notes.md", "# 筆記\n\n![圖](pic.png)\n")
    out = tmp_path / "sources"
    run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    assert "](images/notes/pic.png)" in (out / "notes.md").read_text(encoding="utf-8")
    assert (out / "images" / "notes" / "pic.png").is_file()


# ---------------------------------------------------------------------------
# 影片切割
# ---------------------------------------------------------------------------


@needs_ffmpeg
def test_split_video(tmp_path: Path, pack: Path):
    src = tmp_path / "course.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=6",
                    "-f", "lavfi", "-i", "sine=duration=6", "-c:v", "libx264", "-g", "10", "-c:a", "aac", "-shortest", str(src)], check=True)
    srt = write(tmp_path / "course.srt", "1\n00:00:00,500 --> 00:00:02,500\n第一段\n\n2\n00:00:03,500 --> 00:00:05,500\n第二段\n")
    plan = write(tmp_path / "plan.json", json.dumps({"source": str(src), "transcript": str(srt), "segments": [
        {"node": "overview", "start": "00:00:00", "end": "00:00:03"},
        {"node": "ch01/s01", "start": 3, "end": 6},
    ]}))
    run_script("split_video.py", str(plan), "--pack", str(pack), "--accurate", check=True)
    v = pack / "ch01" / "s01" / "video"
    assert (v / "lecture.mp4").is_file()
    assert "00:00:00.500 --> 00:00:02.500\n第二段" in (v / "lecture.vtt").read_text(encoding="utf-8")
    items = json.loads((v / "video.json").read_text(encoding="utf-8"))["items"]
    assert items[0] == {"kind": "file", "path": "lecture.mp4", "subtitles": "lecture.vtt"}
    assert items[1]["kind"] == "slides"
    dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(v / "lecture.mp4")],
                               capture_output=True, text=True, check=True).stdout)
    assert abs(dur - 3.0) < 0.3
    from validate_pack import validate

    assert validate(pack).ok


# ---------------------------------------------------------------------------
# TTS（以本機假伺服器模擬 API）
# ---------------------------------------------------------------------------


class FakeApi:
    def __init__(self, routes):
        self.calls: list[tuple[str, dict]] = []
        api = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                payload = json.loads(body or b"{}")
                api.calls.append((self.path, payload))
                status, ctype, data = routes[self.path](payload)
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/v1"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


@pytest.fixture
def tone_mp3(tmp_path: Path) -> bytes:
    out = tmp_path / "tone.mp3"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=1.5", "-b:a", "48k", str(out)], check=True)
    return out.read_bytes()


@needs_ffmpeg
def test_tts_openai_compatible_and_cache(pack: Path, tone_mp3: bytes):
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        (v / "timing.json").unlink()
        args = ["tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova"]
        res = run_script(*args, check=True)
        assert "新產生 2、沿用 0" in res.stdout
        assert [c[1]["input"] for c in api.calls] == ["大家好，這一節我們要學習第一個觀念。", "接著說明第二個重點。"]
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        assert timing["tts"] == {"engine": "openai-compatible", "voice": "nova", "model": "m"}
        assert [t["audio"] for t in timing["slides"]] == ["audio/001.mp3", "audio/002.mp3"]
        assert all(abs(t["duration"] - 1.5) < 0.15 for t in timing["slides"])

        # 再跑一次：旁白沒變，不呼叫 API
        res = run_script(*args, check=True)
        assert "新產生 0、沿用 2" in res.stdout and len(api.calls) == 2

        # 改第二頁的旁白：只重做第二頁
        slides = (v / "slides.md").read_text(encoding="utf-8").replace("接著說明第二個重點。", "改過的旁白。")
        (v / "slides.md").write_text(slides, encoding="utf-8")
        res = run_script(*args, check=True)
        assert "新產生 1、沿用 1" in res.stdout and api.calls[-1][1]["input"] == "改過的旁白。"
        from validate_pack import validate

        assert validate(pack).ok
    finally:
        api.close()


@needs_ffmpeg
def test_tts_openrouter_streaming_audio(pack: Path):
    import struct

    pcm = struct.pack("<" + "h" * 24000, *([0] * 24000))  # 24 kHz 單聲道 1 秒
    b64 = base64.b64encode(pcm).decode()
    half = len(b64) // 2 // 4 * 4

    def sse(payload):
        assert payload["modalities"] == ["text", "audio"] and payload["stream"] is True
        events = [{"choices": [{"delta": {"audio": {"data": b64[:half]}}}]}, {"choices": [{"delta": {"audio": {"data": b64[half:]}}}]}]
        body = "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"
        return 200, "text/event-stream", body.encode()

    api = FakeApi({"/v1/chat/completions": sse})
    try:
        v = pack / "ch01" / "s01" / "video"
        (v / "timing.json").unlink()
        run_script("tts.py", str(v), "--engine", "openrouter", "--model", "openai/gpt-audio",
                   env={"OPENROUTER_BASE_URL": api.url, "OPENROUTER_API_KEY": "test-key"}, check=True)
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        assert timing["slides"][0]["audio"] == "audio/001.mp3"
        assert all(abs(t["duration"] - 1.0) < 0.15 for t in timing["slides"])
    finally:
        api.close()


def test_tts_requires_key_for_openrouter(pack: Path):
    res = run_script("tts.py", str(pack / "ch01" / "s01" / "video"), "--engine", "openrouter", "--model", "x", env={"OPENROUTER_API_KEY": ""})
    assert res.returncode != 0 and "OPENROUTER_API_KEY" in res.stderr
