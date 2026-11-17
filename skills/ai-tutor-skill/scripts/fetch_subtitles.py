"""取得線上影片的資訊與字幕（yt-dlp），轉成給 agent 讀的逐字稿。

用法：
  python fetch_subtitles.py <網址> [--out work/sources/videos] [--langs zh-TW,zh-Hant,zh,en]
  python fetch_subtitles.py <播放清單網址> --list
  python fetch_subtitles.py <網址> --download-audio      （沒有字幕時，下載音訊給 transcribe.py 轉錄）

輸出（<影片 id> 為檔名）：<id>.info.json、<id>.vtt、<id>.txt（每 30 秒一段，段首標時間）。
沒有字幕時結束代碼為 2。
注意：下載音訊在部分網站的使用條款上屬於灰色地帶，執行前先告知使用者。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import die, setup_console, write_json  # noqa: E402
from _subtitles import cues_to_text, format_vtt, parse_subtitles  # noqa: E402


def ydl(opts: dict):
    try:
        import yt_dlp
    except ImportError:
        die("缺少 yt-dlp：pip install yt-dlp")
    base = {"quiet": True, "no_warnings": True, "noprogress": True}
    base.update(opts)
    return yt_dlp.YoutubeDL(base)


def list_entries(url: str) -> None:
    with ydl({"extract_flat": "in_playlist", "skip_download": True}) as y:
        info = y.extract_info(url, download=False)
    entries = info.get("entries") or [info]
    for i, e in enumerate(entries, 1):
        dur = e.get("duration")
        d = f"{int(dur) // 60}:{int(dur) % 60:02d}" if dur else "?"
        print(f"{i:3d}. [{d}] {e.get('title')}  {e.get('url') or e.get('webpage_url')}")


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url")
    ap.add_argument("--out", type=Path, default=Path("work/sources/videos"))
    ap.add_argument("--langs", default="zh-TW,zh-Hant,zh,zh-Hans,en", help="字幕語言的優先順序")
    ap.add_argument("--list", action="store_true", help="列出播放清單裡的影片")
    ap.add_argument("--download-audio", action="store_true", help="下載音訊（給 transcribe.py）")
    args = ap.parse_args()

    if args.list:
        list_entries(args.url)
        return
    out: Path = args.out
    out.mkdir(parents=True, exist_ok=True)
    langs = [l.strip() for l in args.langs.split(",") if l.strip()]

    if args.download_audio:
        with ydl({"format": "bestaudio/best", "outtmpl": str(out / "%(id)s.audio.%(ext)s")}) as y:
            info = y.extract_info(args.url, download=True)
            path = y.prepare_filename(info)
        print(f"✓ 音訊：{path}")
        return

    opts = {
        "skip_download": True,
        "writesubtitles": True,
        "writeautomaticsub": True,
        "subtitleslangs": langs,
        "subtitlesformat": "vtt/srt/best",
        "outtmpl": str(out / "%(id)s.%(ext)s"),
    }
    with ydl(opts) as y:
        info = y.extract_info(args.url, download=True)
    vid = info.get("id", "video")
    meta = {k: info.get(k) for k in ("id", "title", "uploader", "channel", "duration", "webpage_url", "license", "description", "upload_date")}
    meta["chapters"] = [{"title": c.get("title"), "start": c.get("start_time"), "end": c.get("end_time")} for c in info.get("chapters") or []]
    write_json(out / f"{vid}.info.json", meta)

    found = None
    for lang in langs:
        for ext in ("vtt", "srt"):
            p = out / f"{vid}.{lang}.{ext}"
            if p.is_file():
                found = p
                break
        if found:
            break
    if not found:
        others = sorted(out.glob(f"{vid}.*.vtt")) + sorted(out.glob(f"{vid}.*.srt"))
        found = others[0] if others else None
    if not found:
        print(f"影片「{meta['title']}」沒有字幕。可改用 --download-audio 下載音訊再用 transcribe.py 轉錄（先告知使用者），或請使用者提供逐字稿。")
        sys.exit(2)
    cues = parse_subtitles(found.read_text(encoding="utf-8", errors="replace"))
    (out / f"{vid}.vtt").write_text(format_vtt(cues), encoding="utf-8")
    (out / f"{vid}.txt").write_text(f"# {meta['title']}\n{meta['webpage_url']}\n\n" + cues_to_text(cues), encoding="utf-8")
    print(f"✓ {meta['title']}：字幕 {found.name}（{len(cues)} 則）→ {out / (vid + '.txt')}")


if __name__ == "__main__":
    main()
