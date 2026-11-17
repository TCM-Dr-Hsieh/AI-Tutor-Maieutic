"""選配：把旁白投影片（slides.md + timing.json 的語音）合成 lecture.mp4 與字幕 lecture.vtt。

用法：
  python render_video.py <lecture 的 video 資料夾> [--size 1280x720]

需要：Node.js（npx 執行 Marp CLI）、Chrome 或 Edge（Marp 用來把投影片轉成圖片）、ffmpeg。
完成後在 video.json 加入一個 file 項目（放在 slides 之後，App 預設仍播放旁白投影片）。
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import die, load_json, parse_slides, read_text, setup_console, which, write_json  # noqa: E402
from _subtitles import format_vtt, narration_cues  # noqa: E402
from tts import find_slides_item  # noqa: E402

MARP_CLI = "@marp-team/marp-cli@4.5.1"
TAIL_PAD = 0.4  # 每頁語音後面留一點停頓（秒）


def render_images(slides_path: Path, out_dir: Path) -> list[Path]:
    npx = which("npx")
    if not npx:
        die("找不到 npx（請安裝 Node.js）")
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [npx, "--yes", MARP_CLI, str(slides_path), "--images", "png", "--allow-local-files", "--output", str(out_dir / "slide.png")]
    print("  用 Marp 把投影片轉成圖片…", flush=True)
    subprocess.run(cmd, check=True, cwd=slides_path.parent)
    images = sorted(out_dir.glob("slide.*.png"))
    if not images:
        single = out_dir / "slide.png"
        images = [single] if single.is_file() else []
    return images


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video_dir", type=Path)
    ap.add_argument("--size", default="1280x720", help="輸出解析度")
    ap.add_argument("--keep-temp", action="store_true")
    args = ap.parse_args()
    if not which("ffmpeg"):
        die("找不到 ffmpeg")
    vdir: Path = args.video_dir.resolve()
    slides_path, timing_name = find_slides_item(vdir)
    tpath = vdir / timing_name
    if not slides_path.is_file() or not tpath.is_file():
        die("需要 slides.md 與 timing.json（先執行 tts.py）")
    _front, slides = parse_slides(read_text(slides_path))
    timing = load_json(tpath).get("slides") or []
    if len(timing) != len(slides):
        die(f"timing.json 有 {len(timing)} 頁、投影片有 {len(slides)} 頁，請先重新執行 tts.py")

    tmp = vdir / ".render"
    if tmp.exists():
        shutil.rmtree(tmp)
    images = render_images(slides_path, tmp)
    if len(images) != len(slides):
        die(f"Marp 輸出了 {len(images)} 張圖，投影片有 {len(slides)} 頁")

    w, h = args.size.lower().split("x")
    scale = f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=white,format=yuv420p"
    parts: list[Path] = []
    cues = []
    t = 0.0
    for i, (img, tm, s) in enumerate(zip(images, timing, slides), 1):
        dur = float(tm["duration"]) + TAIL_PAD
        part = tmp / f"part{i:03d}.mp4"
        audio = tm.get("audio")
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-framerate", "10", "-i", str(img)]
        if audio:
            cmd += ["-i", str(vdir / audio), "-af", f"apad=pad_dur={TAIL_PAD}"]
        else:
            cmd += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono"]
        cmd += ["-t", f"{dur:.3f}", "-vf", scale, "-c:v", "libx264", "-tune", "stillimage", "-r", "10",
                "-c:a", "aac", "-b:a", "96k", "-ar", "48000", "-ac", "1", str(part)]
        print(f"  合成第 {i}/{len(slides)} 頁…", flush=True)
        subprocess.run(cmd, check=True)
        parts.append(part)
        if s.narration:
            cues += narration_cues(s.narration, t, float(tm["duration"]))
        t += dur

    listing = tmp / "parts.txt"
    listing.write_text("".join(f"file '{p.name}'\n" for p in parts), encoding="utf-8")
    out = vdir / "lecture.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(listing),
                    "-c", "copy", "-movflags", "+faststart", str(out)], check=True, cwd=tmp)
    (vdir / "lecture.vtt").write_text(format_vtt(cues), encoding="utf-8")

    vj = vdir / "video.json"
    data = load_json(vj) if vj.is_file() else {"items": []}
    items = [it for it in data.get("items") or [] if not (it.get("kind") == "file" and it.get("path") == "lecture.mp4")]
    items.append({"kind": "file", "path": "lecture.mp4", "subtitles": "lecture.vtt"})
    data["items"] = items
    write_json(vj, data)
    if not args.keep_temp:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"✓ {out}（{t / 60:.1f} 分鐘，{out.stat().st_size / 1024 / 1024:.1f} MB）")


if __name__ == "__main__":
    main()
