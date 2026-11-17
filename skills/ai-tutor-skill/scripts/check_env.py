"""檢查 ai-tutor-skill 需要的環境，列出哪些功能可以使用。

用法：
  python check_env.py
"""
from __future__ import annotations

import importlib.util
import os
import platform
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import setup_console, which  # noqa: E402

PACKAGES = {
    "yaml": "PyYAML",
    "pypdfium2": "pypdfium2",
    "PIL": "Pillow",
    "docx": "python-docx",
    "yt_dlp": "yt-dlp",
    "edge_tts": "edge-tts",
    "sympy": "sympy",
    "rdkit": "rdkit",
    "faster_whisper": "faster-whisper（選配）",
}


def find_browser() -> str | None:
    for name in ("msedge", "chrome", "google-chrome", "chromium", "chromium-browser", "microsoft-edge"):
        p = which(name)
        if p:
            return p
    candidates = []
    if platform.system() == "Windows":
        for base in (os.environ.get("PROGRAMFILES(X86)", ""), os.environ.get("PROGRAMFILES", ""), os.environ.get("LOCALAPPDATA", "")):
            if base:
                candidates += [Path(base) / "Microsoft/Edge/Application/msedge.exe", Path(base) / "Google/Chrome/Application/chrome.exe"]
    elif platform.system() == "Darwin":
        candidates += [Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")]
    for c in candidates:
        if c.is_file():
            return str(c)
    return None


def main() -> None:
    setup_console()
    ok = sys.version_info >= (3, 10)
    print(f"Python {platform.python_version()} {'✓' if ok else '✗（需要 3.10 以上）'}")
    have = {}
    print("\nPython 套件")
    for mod, name in PACKAGES.items():
        have[mod] = importlib.util.find_spec(mod) is not None
        print(f"  {'✓' if have[mod] else '✗'} {name}")
    tools = {t: which(t) for t in ("ffmpeg", "ffprobe", "node", "npx")}
    browser = find_browser()
    print("\n外部程式")
    for t, p in tools.items():
        print(f"  {'✓' if p else '✗'} {t}{'：' + p if p else ''}")
    print(f"  {'✓' if browser else '✗'} Chrome／Edge{'：' + browser if browser else ''}")
    key = bool(os.environ.get("OPENROUTER_API_KEY", "").strip())
    print("\n金鑰（只檢查有沒有設定，不顯示內容）")
    print(f"  {'✓' if key else '✗'} OPENROUTER_API_KEY")

    features = [
        ("解析 PDF", have["pypdfium2"] and have["PIL"]),
        ("解析 Word（.docx）", have["docx"]),
        ("檢查與打包學習包", have["yaml"]),
        ("線上影片字幕", have["yt_dlp"]),
        ("Edge TTS 語音", have["edge_tts"]),
        ("本機 Whisper 轉錄", have["faster_whisper"]),
        ("API 轉錄（需切割音訊）", bool(tools["ffmpeg"])),
        ("切割本機影片", bool(tools["ffmpeg"])),
        ("合成 mp4", bool(tools["ffmpeg"] and tools["npx"] and browser)),
        ("OpenRouter 產圖／語音", key),
        ("數值驗算（sympy）", have["sympy"]),
        ("化學反應式、機構圖、結構答案（RDKit）", have["rdkit"]),
    ]
    print("\n可用的功能")
    for name, avail in features:
        print(f"  {'✓' if avail else '✗'} {name}")
    missing = [n for m, n in PACKAGES.items() if not have[m] and m != "faster_whisper"]
    if missing:
        req = Path(__file__).resolve().parent.parent / "requirements.txt"
        print(f"\n缺少套件：{'、'.join(missing)}。安裝：pip install -r \"{req}\"")


if __name__ == "__main__":
    main()
