"""列出學習包每個節點的完成狀況，給續做時判斷還剩什麼。

用法：
  python pack_status.py <學習包資料夾> [--json]
"""
from __future__ import annotations

import argparse
import json
import sys
import unicodedata
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import (  # noqa: E402
    find_pack_root,
    iter_lectures,
    load_json,
    parse_slides,
    read_text,
    setup_console,
    split_front_matter,
    text_length,
)


def node_status(lec, lang: str) -> dict[str, Any]:
    st: dict[str, Any] = {"node": lec.node_path, "title": lec.title, "kind": lec.kind}
    lp = lec.dir / "lecture.md"
    if lp.is_file():
        front, body, _ = split_front_matter(read_text(lp))
        st["lecture"] = True
        st["objectives"] = len((front or {}).get("objectives") or [])
        st["length"] = text_length(body, lang)
    else:
        st["lecture"] = False
    img = lec.dir / "images"
    st["images"] = len([p for p in img.iterdir() if p.is_file()]) if img.is_dir() else 0

    video = "—"
    vj = lec.dir / "video" / "video.json"
    if vj.is_file():
        try:
            items = json.loads(read_text(vj)).get("items") or []
        except ValueError:
            items = []
        kinds = []
        for it in items:
            k = it.get("kind")
            if k == "slides":
                sp = lec.dir / "video" / it.get("slides", "slides.md")
                n = len(parse_slides(read_text(sp))[1]) if sp.is_file() else 0
                tp = lec.dir / "video" / it.get("timing", "timing.json")
                audio = 0
                if tp.is_file():
                    try:
                        audio = sum(1 for t in json.loads(read_text(tp)).get("slides") or [] if t.get("audio"))
                    except ValueError:
                        pass
                kinds.append(f"投影片 {n} 頁／語音 {audio}")
            elif k:
                kinds.append({"online": "線上", "file": "影片檔"}.get(k, k))
        video = "、".join(kinds) or "—"
    elif (lec.dir / "video" / "slides.md").is_file():
        video = "投影片（沒有 video.json）"
    st["video"] = video

    if lec.kind == "section":
        done = verified = 0
        for pid in lec.problems:
            pd = lec.dir / "problems" / pid
            if (pd / "question.md").is_file() and (pd / "answer.md").is_file():
                done += 1
                front, _b, _e = split_front_matter(read_text(pd / "answer.md"))
                if (front or {}).get("verified") is True:
                    verified += 1
        st["problems"] = {"planned": len(lec.problems), "written": done, "verified": verified}
    return st


def width(s: str) -> int:
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in s)


def pad(s: str, w: int) -> str:
    return s + " " * max(0, w - width(s))


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pack", type=Path)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    root = find_pack_root(args.pack)
    pack = load_json(root / "pack.json")
    lang = str(pack.get("language") or "zh-TW")
    rows = [node_status(lec, lang) for lec in iter_lectures(root, pack)]
    if args.json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return

    print(f"{pack.get('title', '')}（{root}）")
    for name in ("cover.md", "guidance.md", "credits.md"):
        print(f"  {'✓' if (root / name).is_file() else '✗'} {name}")
    header = ["節點", "講義", "目標", "字數", "圖", "影片", "題目（寫好／規劃／驗證）"]
    table = []
    for st in rows:
        p = st.get("problems")
        table.append([
            st["node"],
            "✓" if st["lecture"] else "✗",
            str(st.get("objectives", "")),
            str(st.get("length", "")),
            str(st["images"]),
            st["video"],
            f"{p['written']}／{p['planned']}／{p['verified']}" if p else "",
        ])
    widths = [max(width(r[i]) for r in [header] + table) for i in range(len(header))]
    print()
    print("  ".join(pad(h, w) for h, w in zip(header, widths)))
    for r in table:
        print("  ".join(pad(c, w) for c, w in zip(r, widths)))
    missing = [st["node"] for st in rows if not st["lecture"]]
    if missing:
        print(f"\n還沒寫講義：{'、'.join(missing)}")


if __name__ == "__main__":
    main()
