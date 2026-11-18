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


def test_package_skips_only_top_level_work(tmp_path: Path, pack: Path):
    # 最上層的 work/ 是中間產物，不打包；其他地方叫 work 的資料夾（例如章節 id）照常打包
    write(pack / "work" / "options.json", "{}")
    write(pack / "ch01" / "s01" / "images" / "work" / "fig2.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>")
    run_script("package_pack.py", str(pack), "--out", str(tmp_path / "dist"), check=True)
    with zipfile.ZipFile(tmp_path / "dist" / "test-pack-abc123-1.0.0.zip") as zf:
        names = zf.namelist()
    assert not any(n.startswith("work/") for n in names)
    assert "ch01/s01/images/work/fig2.svg" in names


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


def test_extract_markdown_keeps_same_named_images_apart(tmp_path: Path):
    """a/diagram.png 與 b/diagram.png 各自保留（後來的改名 diagram-2.png）；同一張圖用兩種寫法只複製一次。"""
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    _png(tmp_path / "a" / "diagram.png", color=(200, 30, 30))
    _png(tmp_path / "b" / "diagram.png", color=(30, 30, 200))
    md = "![甲](a/diagram.png)\n![乙](b/diagram.png)\n![甲又一次](./a/diagram.png)\n"
    src = write(tmp_path / "same.md", md)
    out = tmp_path / "sources"
    res = run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    text = (out / "same.md").read_text(encoding="utf-8")
    assert text == "![甲](images/same/diagram.png)\n![乙](images/same/diagram-2.png)\n![甲又一次](images/same/diagram.png)\n"
    img = out / "images" / "same"
    assert (img / "diagram.png").read_bytes() == (tmp_path / "a" / "diagram.png").read_bytes()
    assert (img / "diagram-2.png").read_bytes() == (tmp_path / "b" / "diagram.png").read_bytes()
    assert sorted(p.name for p in img.iterdir()) == ["diagram-2.png", "diagram.png"]
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    assert res.returncode == 0 and "images/same/diagram-2.png" in json.dumps(manifest, ensure_ascii=False)


def test_extract_markdown_rewrite_does_not_chain(tmp_path: Path):
    """第一張的新路徑剛好等於第二張的原路徑（lesson.md 引用 diagram.png 與 images/lesson/diagram.png）：兩個參照各自正確。"""
    (tmp_path / "images" / "lesson").mkdir(parents=True)
    _png(tmp_path / "diagram.png", color=(200, 30, 30))
    _png(tmp_path / "images" / "lesson" / "diagram.png", color=(30, 30, 200))
    md = "![甲](diagram.png)\n![乙](images/lesson/diagram.png)\n\n![丙][d]\n\n[d]: images/lesson/diagram.png\n"
    src = write(tmp_path / "lesson.md", md)
    out = tmp_path / "sources"
    run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    text = (out / "lesson.md").read_text(encoding="utf-8")
    assert text == "![甲](images/lesson/diagram.png)\n![乙](images/lesson/diagram-2.png)\n\n![丙][d]\n\n[d]: images/lesson/diagram-2.png\n"
    assert (out / "images" / "lesson" / "diagram.png").read_bytes() == (tmp_path / "diagram.png").read_bytes()
    assert (out / "images" / "lesson" / "diagram-2.png").read_bytes() == (tmp_path / "images" / "lesson" / "diagram.png").read_bytes()


def test_extract_markdown_rewrite_skips_code_examples(tmp_path: Path):
    """正文和程式碼範例寫了同一個圖片路徑：只改正文，程式碼區塊與行內程式碼裡的範例不動。"""
    _png(tmp_path / "pic.png")
    md = "![圖](pic.png)\n\n寫法範例：`![圖](pic.png)`\n\n```markdown\n![圖](pic.png)\n[p]: pic.png\n```\n"
    src = write(tmp_path / "code.md", md)
    out = tmp_path / "sources"
    run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    text = (out / "code.md").read_text(encoding="utf-8")
    assert text == "![圖](images/code/pic.png)\n\n寫法範例：`![圖](pic.png)`\n\n```markdown\n![圖](pic.png)\n[p]: pic.png\n```\n"


def test_extract_markdown_rewrites_encoded_and_list_paths(tmp_path: Path):
    """檔名空格寫成 %20、參照式定義寫在清單項目裡：圖複製之後，原引用也要改成新位置；跨行的行內程式碼範例不動。"""
    _png(tmp_path / "my pic.png")
    _png(tmp_path / "b.png")
    md = "![甲](my%20pic.png)\n\n1. 步驟\n\n   ![乙][b]\n\n   [b]: b.png\n\n範例：`![甲](my%20pic.png)\n跨行`\n"
    src = write(tmp_path / "enc.md", md)
    out = tmp_path / "sources"
    run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    text = (out / "enc.md").read_text(encoding="utf-8")
    assert "![甲](<images/enc/my pic.png>)" in text
    assert "   [b]: images/enc/b.png" in text
    assert "範例：`![甲](my%20pic.png)\n跨行`" in text
    assert (out / "images" / "enc" / "my pic.png").is_file() and (out / "images" / "enc" / "b.png").is_file()


def test_extract_markdown_parens_and_table_cells(tmp_path: Path):
    """檔名裡有括號（diagram(1).png）照樣改寫；表格裡不同儲存格的反引號不會把中間的圖片當成程式碼。"""
    _png(tmp_path / "diagram(1).png")
    _png(tmp_path / "pic.png")
    md = "![甲](diagram(1).png)\n\n| 一 | 二 | 三 |\n| --- | --- | --- |\n| `甲 | ![乙](pic.png) | 丙` |\n"
    src = write(tmp_path / "tbl.md", md)
    out = tmp_path / "sources"
    run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    text = (out / "tbl.md").read_text(encoding="utf-8")
    assert "![甲](<images/tbl/diagram(1).png>)" in text
    assert "| `甲 | ![乙](images/tbl/pic.png) | 丙` |" in text


def test_extract_markdown_rewrites_reference_definitions(tmp_path: Path):
    """參照式圖片複製之後，定義裡的路徑（同一行、下一行、引文裡）也要改成新位置。"""
    _png(tmp_path / "a.png")
    _png(tmp_path / "b.png")
    _png(tmp_path / "c.png")
    md = "![甲][a]\n\n> ![乙][b]\n>\n> [b]: b.png\n\n![丙][c]\n\n[a]: <a.png> \"標題\"\n[c]:\n   c.png\n[別的]: a.png.bak\n"
    src = write(tmp_path / "ref.md", md)
    out = tmp_path / "sources"
    run_script("extract_sources.py", str(src), "--out", str(out), check=True)
    text = (out / "ref.md").read_text(encoding="utf-8")
    assert "[a]: <images/ref/a.png> \"標題\"" in text
    assert "> [b]: images/ref/b.png" in text
    assert "[c]:\n   images/ref/c.png" in text
    assert "[別的]: a.png.bak" in text  # 只是名字開頭一樣，不能改
    for name in ("a.png", "b.png", "c.png"):
        assert (out / "images" / "ref" / name).is_file()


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
def test_tts_cleanup_only_removes_its_own_old_audio(pack: Path, tone_mp3: bytes):
    """只刪「這份投影片上一次 timing.json 記錄過、這次不用了」的檔案；自錄旁白、別份投影片的音檔（即使叫 003.wav）都不動。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        audio.mkdir(exist_ok=True)
        # 上一次的 timing 多記了第 3 頁（009.mp3）；003.wav 是別份投影片的、我的旁白.mp3 是使用者自錄的
        (v / "timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "audio/001.mp3", "duration": 1, "hash": "a"}, {"audio": "audio/002.mp3", "duration": 1, "hash": "b"}, {"audio": "audio/009.mp3", "duration": 1, "hash": "c"}]}',
            encoding="utf-8",
        )
        for name in ("009.mp3", "003.wav", "我的旁白.mp3"):
            (audio / name).write_bytes(b"x")
        run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova", check=True)
        assert not (audio / "009.mp3").exists()
        assert (audio / "003.wav").exists() and (audio / "我的旁白.mp3").exists()
        # 重做的頁寫成新檔名（不原地覆寫），時間表改指新檔之後才刪舊檔
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        assert [t["audio"] for t in timing["slides"]] == ["audio/001-2.mp3", "audio/002-2.mp3"]
        assert not (audio / "001.mp3").exists() and not (audio / "002.mp3").exists()
    finally:
        api.close()


@needs_ffmpeg
def test_tts_never_overwrites_existing_files(pack: Path, tone_mp3: bytes):
    """沒登記在時間表的同名檔（自錄旁白）、大小寫不同的別份投影片音檔（001.MP3）都不覆寫。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        for f in audio.iterdir():
            f.unlink()
        (v / "timing.json").unlink()
        (audio / "001.mp3").write_bytes(b"my own narration")  # 沒登記的自錄旁白
        (audio / "002-2.MP3").write_bytes(b"other deck")  # 別份投影片登記的檔，副檔名大寫
        (v / "part2.md").write_text((v / "slides.md").read_text(encoding="utf-8"), encoding="utf-8")
        items = [{"kind": "slides", "slides": "slides.md", "timing": "timing.json"}, {"kind": "slides", "slides": "part2.md", "timing": "part2-timing.json"}]
        (v / "video.json").write_text(json.dumps({"items": items}), encoding="utf-8")
        (v / "part2-timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "audio/002-2.MP3", "duration": 1, "hash": "p"}]}',
            encoding="utf-8",
        )
        (audio / "002.mp3").write_bytes(b"also mine")
        run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova", check=True)
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        assert [t["audio"] for t in timing["slides"]] == ["audio/001-2.mp3", "audio/002-3.mp3"]
        assert (audio / "001.mp3").read_bytes() == b"my own narration"
        assert (audio / "002.mp3").read_bytes() == b"also mine"
        assert (audio / "002-2.MP3").read_bytes() == b"other deck"
    finally:
        api.close()


@needs_ffmpeg
def test_tts_cleanup_compares_full_paths(pack: Path, tone_mp3: bytes):
    """舊時間表引用 recordings/001.mp3：清理時不能因為檔名一樣就刪掉 audio/001.mp3（沒登記的自錄旁白）。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        (v / "recordings").mkdir()
        (v / "recordings" / "001.mp3").write_bytes(tone_mp3)
        (audio / "001.mp3").write_bytes(b"my other recording")
        (v / "timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "recordings/001.mp3", "duration": 1.5, "hash": "old"}, {"audio": "audio/002.mp3", "duration": 2.1, "hash": "b"}]}',
            encoding="utf-8",
        )
        run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova", check=True)
        assert (audio / "001.mp3").read_bytes() == b"my other recording"
        assert (v / "recordings" / "001.mp3").read_bytes() == tone_mp3  # audio/ 以外的檔案一律不動
    finally:
        api.close()


@needs_ffmpeg
def test_tts_reuse_remeasures_audio(pack: Path, tone_mp3: bytes):
    """時間表上寫著正數長度，但音檔已經壞掉：重新產生，不沿用。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        args = ["tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova"]
        run_script(*args, check=True)
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        first = v / timing["slides"][0]["audio"]
        first.write_bytes(b"ID3 broken now" * 4)  # 原本能播的音檔壞掉了，時間表不變
        res = run_script(*args, check=True)
        assert "新產生 1、沿用 1" in res.stdout
        again = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        assert abs(again["slides"][0]["duration"] - 1.5) < 0.15 and (v / again["slides"][0]["audio"]).read_bytes() == tone_mp3
    finally:
        api.close()


@needs_ffmpeg
def test_tts_timing_in_subfolder_protects_shared_audio(pack: Path, tone_mp3: bytes):
    """第二份投影片的時間表放在子資料夾，用 ../audio/001.mp3 共用主投影片的音檔：重做主投影片時不能刪掉它。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        (audio / "001.mp3").write_bytes(tone_mp3)
        (v / "decks").mkdir()
        (v / "decks" / "part2.md").write_text((v / "slides.md").read_text(encoding="utf-8"), encoding="utf-8")
        items = [{"kind": "slides", "slides": "slides.md", "timing": "timing.json"}, {"kind": "slides", "slides": "decks/part2.md", "timing": "decks/part2-timing.json"}]
        (v / "video.json").write_text(json.dumps({"items": items}), encoding="utf-8")
        (v / "decks" / "part2-timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "../audio/001.mp3", "duration": 1.5, "hash": "p"}, {"audio": null, "duration": 4, "hash": "q"}]}',
            encoding="utf-8",
        )
        run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova", check=True)
        assert (audio / "001.mp3").read_bytes() == tone_mp3  # 子資料夾的時間表還在用
    finally:
        api.close()


@needs_ffmpeg
def test_tts_percent_encoded_paths_are_the_same_file(pack: Path, tone_mp3: bytes):
    """主投影片寫 voice sample.mp3、另一份寫 voice%20sample.mp3：是同一個檔，重做主投影片時不能刪。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        (audio / "voice sample.mp3").write_bytes(tone_mp3)
        (v / "part2.md").write_text((v / "slides.md").read_text(encoding="utf-8"), encoding="utf-8")
        items = [{"kind": "slides", "slides": "slides.md", "timing": "timing.json"}, {"kind": "slides", "slides": "part2.md", "timing": "part2-timing.json"}]
        (v / "video.json").write_text(json.dumps({"items": items}), encoding="utf-8")
        (v / "timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "audio/voice sample.mp3", "duration": 1.5, "hash": "old"}, {"audio": "audio/002.mp3", "duration": 2.1, "hash": "b"}]}',
            encoding="utf-8",
        )
        (v / "part2-timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "audio/voice%20sample.mp3", "duration": 1.5, "hash": "p"}, {"audio": null, "duration": 4, "hash": "q"}]}',
            encoding="utf-8",
        )
        run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova", check=True)
        assert (audio / "voice sample.mp3").read_bytes() == tone_mp3
    finally:
        api.close()


@needs_ffmpeg
def test_tts_reuse_refreshes_duration(pack: Path, tone_mp3: bytes):
    """音檔正常、時間表上卻記成 0 秒：沿用音檔，時長換成重新量到的值。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        args = ["tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova"]
        run_script(*args, check=True)
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        timing["slides"][0]["duration"] = 0
        (v / "timing.json").write_text(json.dumps(timing), encoding="utf-8")
        res = run_script(*args, check=True)
        assert "新產生 0、沿用 2" in res.stdout
        again = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        assert abs(again["slides"][0]["duration"] - 1.5) < 0.15
    finally:
        api.close()


def test_tts_rejects_undecodable_audio(pack: Path):
    """服務回傳解不開的音檔：不記成 0 秒，刪掉新檔、回報失敗，原本的時間表不動。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", b"ID3 this is not audio at all" * 4)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        before = (v / "timing.json").read_text(encoding="utf-8")
        files_before = sorted(f.name for f in audio.iterdir())
        res = run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova")
        assert res.returncode != 0 and "無法讀取" in (res.stdout + res.stderr)
        assert (v / "timing.json").read_text(encoding="utf-8") == before
        assert sorted(f.name for f in audio.iterdir()) == files_before
    finally:
        api.close()


@needs_ffmpeg
def test_tts_second_deck_uses_its_own_file_names(pack: Path, tone_mp3: bytes):
    """同一個影片資料夾的第二份投影片：音檔加上投影片名稱，不會蓋掉或刪掉第一份的 001.mp3。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        audio.mkdir(exist_ok=True)
        (audio / "001.mp3").write_bytes(b"first deck")
        (v / "part2.md").write_text((v / "slides.md").read_text(encoding="utf-8"), encoding="utf-8")
        (v / "video.json").write_text(json.dumps({"items": [{"kind": "slides", "slides": "part2.md", "timing": "part2-timing.json"}]}), encoding="utf-8")
        # 上一次第二份投影片的 timing 指到 001.mp3（舊版的命名）：重做這一頁時也不能刪掉第一份的檔案
        (v / "part2-timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "audio/001.mp3", "duration": 1, "hash": "old"}]}',
            encoding="utf-8",
        )
        run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova", check=True)
        timing = json.loads((v / "part2-timing.json").read_text(encoding="utf-8"))
        assert [t["audio"] for t in timing["slides"]] == ["audio/part2-001.mp3", "audio/part2-002.mp3"]
        assert (audio / "part2-001.mp3").is_file() and (audio / "part2-002.mp3").is_file()
        assert (audio / "001.mp3").read_bytes() == b"first deck"  # slides.md 的 timing.json 還在用
    finally:
        api.close()


@needs_ffmpeg
def test_tts_main_deck_skips_names_used_by_another_deck(pack: Path, tone_mp3: bytes):
    """另一份投影片的舊時間表還指向 001.mp3：重做 slides.md 時改寫到 001-2.mp3，不覆寫、不刪掉它。"""
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        audio = v / "audio"
        (audio / "001.mp3").write_bytes(b"part2 audio")
        (v / "part2.md").write_text((v / "slides.md").read_text(encoding="utf-8"), encoding="utf-8")
        items = [{"kind": "slides", "slides": "slides.md", "timing": "timing.json"}, {"kind": "slides", "slides": "part2.md", "timing": "part2-timing.json"}]
        (v / "video.json").write_text(json.dumps({"items": items}), encoding="utf-8")
        (v / "part2-timing.json").write_text(
            '{"tts": {"engine": "edge", "voice": "x"}, "slides": [{"audio": "audio/001.mp3", "duration": 1, "hash": "p"}]}',
            encoding="utf-8",
        )
        run_script("tts.py", str(v), "--engine", "openai-compatible", "--base-url", api.url, "--model", "m", "--voice", "nova", check=True)
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        assert [t["audio"] for t in timing["slides"]] == ["audio/001-2.mp3", "audio/002-2.mp3"]
        assert (audio / "001.mp3").read_bytes() == b"part2 audio"
        assert (audio / "001-2.mp3").read_bytes() == tone_mp3
        assert not (audio / "002.mp3").exists()  # 只有這份投影片在用：換成新檔後刪掉
    finally:
        api.close()


@needs_ffmpeg
def test_tts_failure_keeps_timing_and_audio_consistent(pack: Path, tone_mp3: bytes):
    """中途失敗：原本的音檔不先刪；時間表每做完一頁就更新，指到的檔案都在、內容相符。"""
    v = pack / "ch01" / "s01" / "video"
    audio = v / "audio"
    args = ["tts.py", str(v), "--engine", "openai-compatible", "--model", "m", "--voice", "nova"]
    before = (v / "timing.json").read_text(encoding="utf-8")

    # 1. 第一頁寫入失敗（新檔名的暫存檔位置被資料夾佔住）：舊音檔與時間表都不動
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    blocker = audio / "001-2.mp3.part"
    try:
        blocker.mkdir()
        res = run_script(*args, "--base-url", api.url)
        assert res.returncode != 0
        assert (audio / "001.mp3").read_bytes() == b"fake"
        assert (v / "timing.json").read_text(encoding="utf-8") == before
    finally:
        api.close()
        blocker.rmdir()

    # 2. 第二頁的服務出錯：第一頁換成新的並記進時間表，第二頁沿用原本的
    calls = {"n": 0}

    def flaky(p):
        calls["n"] += 1
        return (200, "audio/mpeg", tone_mp3) if calls["n"] == 1 else (400, "application/json", b'{"error": "bad"}')

    api = FakeApi({"/v1/audio/speech": flaky})
    try:
        res = run_script(*args, "--base-url", api.url)
        assert res.returncode != 0
        timing = json.loads((v / "timing.json").read_text(encoding="utf-8"))
        first, second = timing["slides"]
        assert first["audio"] == "audio/001-2.mp3" and first["hash"] != "a" and abs(first["duration"] - 1.5) < 0.15
        assert second == {"audio": "audio/002.mp3", "duration": 2.1, "hash": "b"}
        assert (audio / "001-2.mp3").read_bytes() == tone_mp3 and (audio / "002.mp3").read_bytes() == b"fake"
        assert not (audio / "001.mp3").exists()  # 時間表已經改指新檔，舊檔才刪
    finally:
        api.close()


@needs_ffmpeg
def test_tts_openai_compatible_and_cache(pack: Path, tone_mp3: bytes):
    api = FakeApi({"/v1/audio/speech": lambda p: (200, "audio/mpeg", tone_mp3)})
    try:
        v = pack / "ch01" / "s01" / "video"
        (v / "timing.json").unlink()
        for f in (v / "audio").iterdir():  # 第一次產生：還沒有任何音檔
            f.unlink()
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
        for f in (v / "audio").iterdir():  # 第一次產生：還沒有任何音檔
            f.unlink()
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
