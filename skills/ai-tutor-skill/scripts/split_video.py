"""依切割計畫把一支長影片切成每節一支，並切出對應的字幕。

用法：
  python split_video.py work/split-plan.json --pack pack [--accurate]

split-plan.json：
  {
    "source": "D:/videos/course.mp4",
    "transcript": "D:/videos/course.srt",          （可省略；.srt 或 .vtt）
    "segments": [
      { "node": "ch01/s01", "start": "00:00:00", "end": "00:12:30", "title": "1-1 ..." }
    ]
  }

輸出到 <pack>/<node>/video/lecture.mp4（與 lecture.vtt），並把 file 項目放在 video.json 的第一個（預設播放）。
預設用 -c copy（快，但起點會對齊最近的關鍵影格）；--accurate 重新編碼，切點精準但比較慢。
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import NODE_ID_RE, die, load_json, read_text, setup_console, which, write_json  # noqa: E402
from _subtitles import format_vtt, parse_subtitles, parse_time, slice_cues  # noqa: E402


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("plan", type=Path)
    ap.add_argument("--pack", type=Path, required=True)
    ap.add_argument("--accurate", action="store_true", help="重新編碼，切點精準")
    args = ap.parse_args()
    if not which("ffmpeg"):
        die("找不到 ffmpeg")
    plan = load_json(args.plan)
    src = Path(plan.get("source", ""))
    if not src.is_file():
        die(f"找不到影片：{src}")
    cues = []
    if plan.get("transcript"):
        tp = Path(plan["transcript"])
        if not tp.is_file():
            die(f"找不到逐字稿：{tp}")
        cues = parse_subtitles(read_text(tp))
    segments = plan.get("segments") or []
    if not segments:
        die("segments 是空的")

    pack = args.pack.resolve()
    for seg in segments:
        node = str(seg.get("node", ""))
        parts = node.split("/")
        if not parts or not all(NODE_ID_RE.match(p) for p in parts):
            die(f"node 不合規則：{node}")
        start, end = parse_time(seg["start"]), parse_time(seg["end"])
        if end <= start:
            die(f"{node}：end 必須大於 start")
        vdir = pack / Path(*parts) / "video"
        vdir.mkdir(parents=True, exist_ok=True)
        out = vdir / "lecture.mp4"
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", str(src)]
        if args.accurate:
            cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k"]
        else:
            cmd += ["-c", "copy", "-avoid_negative_ts", "make_zero"]
        cmd += ["-movflags", "+faststart", str(out)]
        print(f"  {node}：{seg['start']} → {seg['end']}", flush=True)
        subprocess.run(cmd, check=True)
        item = {"kind": "file", "path": "lecture.mp4"}
        if cues:
            (vdir / "lecture.vtt").write_text(format_vtt(slice_cues(cues, start, end)), encoding="utf-8")
            item["subtitles"] = "lecture.vtt"
        vj = vdir / "video.json"
        data = load_json(vj) if vj.is_file() else {"items": []}
        items = [it for it in data.get("items") or [] if not (it.get("kind") == "file" and it.get("path") == "lecture.mp4")]
        data["items"] = [item] + items
        write_json(vj, data)
    print(f"✓ 切成 {len(segments)} 支影片")


if __name__ == "__main__":
    main()
