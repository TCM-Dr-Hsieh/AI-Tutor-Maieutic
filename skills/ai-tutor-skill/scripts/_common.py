"""ai-tutor-skill 腳本共用的小工具。

只依賴標準函式庫與 PyYAML，讓檢查、打包等基本腳本在最少的環境下也能執行。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

FORMAT_NAME = "ai-tutor-pack"
FORMAT_VERSION = 1

SUBJECT_PROFILES = ("math", "science", "language", "humanities", "programming", "general")
PROBLEM_TYPES = ("single-choice", "multiple-choice", "fill-in", "short-answer", "open-ended", "proof", "essay", "code")
PROBLEM_ORIGINS = ("document", "exam", "open-license", "ai-authored")
SOURCE_KINDS = ("pdf", "docx", "txt", "md", "url", "video", "instruction", "other")
VIDEO_KINDS = ("online", "file", "slides")
IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg")
VIDEO_EXTS = (".mp4", ".webm", ".m4v")
AUDIO_EXTS = (".mp3", ".wav", ".m4a", ".ogg", ".opus")

NODE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")
PACK_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")
# 授權代碼：固定代碼或 SPDX 形式（例如 CC-BY-4.0、LicenseRef-xxx）
LICENSE_RE = re.compile(r"^(?:LicenseRef-[A-Za-z0-9.-]+|[A-Za-z0-9][A-Za-z0-9.+-]*)$")
KNOWN_LICENSES = ("user-provided", "public-domain", "public-domain-exam", "ai-authored", "unknown")

# 預設的 Edge TTS 聲音（依學習包語言）
DEFAULT_EDGE_VOICES = {
    "zh-tw": "zh-TW-HsiaoChenNeural",
    "zh-hant": "zh-TW-HsiaoChenNeural",
    "zh-hk": "zh-HK-HiuGaaiNeural",
    "zh-cn": "zh-CN-XiaoxiaoNeural",
    "zh": "zh-TW-HsiaoChenNeural",
    "en": "en-US-AriaNeural",
    "ja": "ja-JP-NanamiNeural",
    "ko": "ko-KR-SunHiNeural",
}


def setup_console() -> None:
    """Windows 主控台預設不是 UTF-8；統一改成 UTF-8，中文訊息才不會印出錯。"""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass


def die(msg: str, code: int = 1) -> "None":
    print(f"錯誤：{msg}", file=sys.stderr)
    sys.exit(code)


# ---------------------------------------------------------------------------
# Front matter 與 Markdown
# ---------------------------------------------------------------------------

_FRONT_RE = re.compile(r"\A﻿?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.S)


def split_front_matter(text: str) -> tuple[dict[str, Any] | None, str, str | None]:
    """回傳 (front matter, 本文, 錯誤訊息)。沒有 front matter 時回傳 (None, 全文, None)。"""
    m = _FRONT_RE.match(text)
    if not m:
        return None, text.lstrip("﻿"), None
    try:
        import yaml  # type: ignore
    except ImportError:  # pragma: no cover - 環境問題
        die("缺少 PyYAML，請先執行：pip install -r requirements.txt")
    try:
        data = yaml.safe_load(m.group(1))
    except Exception as e:  # yaml.YAMLError
        return None, text[m.end():], f"front matter 不是合法的 YAML：{e}"
    if data is None:
        data = {}
    if not isinstance(data, dict):
        return None, text[m.end():], "front matter 必須是 key: value 形式"
    return data, text[m.end():], None


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# Markdown 結構：用 markdown-it-py 判斷哪些行是程式碼、引用了哪些圖片。
# App 顯示時用的是 markdown-it（同一套演算法的 JavaScript 版），所以引文、巢狀、縮排、列表裡的程式碼、
# 參照式圖片的判斷都和 App 一致，不自己猜規則。
# ---------------------------------------------------------------------------

_MD = None


def _markdown():
    global _MD
    if _MD is None:
        try:
            from markdown_it import MarkdownIt
        except ImportError:
            die("缺少 markdown-it-py：請先執行 pip install -r requirements.txt")
        # js-default：和 App 的 markdown-it 預設相同（不解析 HTML）；再加上和 App 相同的數學外掛
        _MD = MarkdownIt("js-default")
        _math_plugin(_MD)
        # 不把跳脫字元合併回一般文字：\$\$ 顯示成字面上的 $$，檢查時才分得出它不是公式符號
        _MD.disable("text_join")
    return _MD


def _math_plugin(md: Any) -> None:
    """App 的 markdown-it 數學外掛（src/lib/markdown.ts 的 mathPlugin）逐行移植：$...$、同一行的 $$...$$、$$ 區塊。
    規則必須和 App 完全一樣，檢查結果才會和 App 顯示一致。"""

    def math_inline(state: Any, silent: bool) -> bool:
        src, start = state.src, state.pos
        if src[start:start + 1] != "$" or src[start + 1:start + 2] == "$":
            return False
        if start > 0 and src[start - 1] == "\\":
            return False
        end = start + 1
        while end < state.posMax:
            if src[end] == "$" and src[end - 1] != "\\":
                break
            if src[end] == "\n":
                return False
            end += 1
        if end >= state.posMax or end == start + 1:
            return False
        if not silent:
            tok = state.push("math_inline", "math", 0)
            tok.content = src[start + 1:end]
        state.pos = end + 1
        return True

    def math_inline_display(state: Any, silent: bool) -> bool:
        src, start = state.src, state.pos
        if src[start:start + 2] != "$$":
            return False
        end = src.find("$$", start + 2)
        if end < 0 or "\n" in src[start:end]:
            return False
        if not silent:
            tok = state.push("math_display_inline", "math", 0)
            tok.content = src[start + 2:end]
        state.pos = end + 2
        return True

    def math_block(state: Any, start_line: int, end_line: int, silent: bool) -> bool:
        pos = state.bMarks[start_line] + state.tShift[start_line]
        first = state.src[pos:state.eMarks[start_line]].strip()
        if not first.startswith("$$"):
            return False
        if len(first) > 4 and first.endswith("$$"):
            if silent:
                return True
            tok = state.push("math_block", "math", 0)
            tok.content = first[2:-2]
            tok.map = [start_line, start_line + 1]
            state.line = start_line + 1
            return True
        nxt = start_line
        lines: list[str] = []
        if first != "$$":
            lines.append(first[2:])
        found = False
        while True:
            nxt += 1
            if nxt >= end_line:
                break
            p = state.bMarks[nxt] + state.tShift[nxt]
            line = state.src[p:state.eMarks[nxt]]
            if line.strip().endswith("$$"):
                t = line.strip()
                if t != "$$":
                    lines.append(t[:-2])
                found = True
                break
            lines.append(line)
        if not found:
            return False
        if silent:
            return True
        tok = state.push("math_block", "math", 0)
        tok.content = "\n".join(lines)
        tok.map = [start_line, nxt + 1]
        state.line = nxt + 1
        return True

    md.inline.ruler.after("escape", "math_inline", math_inline)
    md.inline.ruler.before("math_inline", "math_inline_display", math_inline_display)
    md.block.ruler.after("blockquote", "math_block", math_block, {"alt": ["paragraph", "reference", "blockquote", "list"]})


def _code_regions(lines: list[str]) -> list[tuple[Any, int, int]]:
    """程式碼區塊（``` 與縮排程式碼）：(token, 開始行, 結束行)，行號 0 起算、結束不含。"""
    out = []
    for tok in _markdown().parse("\n".join(lines)):
        if tok.type in ("fence", "code_block") and tok.map:
            out.append((tok, tok.map[0], min(tok.map[1], len(lines))))
    return out


def _fence_closed(tok: Any) -> bool:
    """``` 區塊有沒有結束符號：直接看解析結果佔了幾行。有結束符號時是「開頭 + 內容 + 結尾」，沒有時少一行。
    不自己去掉縮排猜（例如縮排四格的 ``` 是內容，不是結尾）。"""
    start, end = tok.map
    content = tok.content
    content_lines = 0 if content == "" else content.count("\n") + (0 if content.endswith("\n") else 1)
    return end - start == content_lines + 2


def _runs_to_end(tok: Any, end: int, lines: list[str]) -> bool:
    """沒有結束符號、一路延伸到檔案結尾的 ``` 區塊（引文或列表結束時自然結束的不算）。"""
    return tok.type == "fence" and end >= len(lines) and not _fence_closed(tok)


def code_fence_mask(lines: list[str]) -> tuple[list[bool], bool]:
    """每一行是否在程式碼區塊內（含開頭與結尾的 ``` 行），以及是否有沒關閉的區塊。"""
    mask = [False] * len(lines)
    unclosed = False
    for tok, start, end in _code_regions(lines):
        for i in range(start, end):
            mask[i] = True
        if _runs_to_end(tok, end, lines):
            unclosed = True
    return mask, unclosed


def fenced_blocks(lines: list[str]) -> list[tuple[str, int, list[str]]]:
    """``` 程式碼區塊：(語言, 內容第一行的行號（1 起算）, 內容)。沒有結束符號、一路延伸到檔案結尾的不列。"""
    out: list[tuple[str, int, list[str]]] = []
    for tok, start, end in _code_regions(lines):
        if tok.type != "fence" or _runs_to_end(tok, end, lines):
            continue
        lang = (tok.info.strip().split() or [""])[0].lower()
        content = tok.content.split("\n")
        if content and content[-1] == "":
            content.pop()
        out.append((lang, start + 2, content))
    return out




def unpaired_display_math(text: str) -> int:
    """沒配成對的 `$$` 個數（應為 0）：用和 App 相同的 markdown-it 與數學外掛解析，配成公式的 $$ 會變成公式，
    程式碼（包括跨行的行內程式碼）裡的不算，剩在一般文字裡的才是沒配成對的。"""
    n = 0

    def walk(children: list[Any] | None) -> None:
        nonlocal n
        for c in children or []:
            if c.type == "text":
                n += c.content.count("$$")
            if c.children:
                walk(c.children)

    for tok in _markdown().parse(text):
        if tok.type == "inline":
            walk(tok.children)
    return n


def normalize_link_target(raw: str) -> str:
    """原文裡寫的路徑 → markdown-it 解析後的路徑（和 find_images 回傳的一樣）：
    反斜線跳脫、HTML 實體、%20 這類編碼都換回原字元（my%20pic.png 和 <my pic.png> 是同一個檔）。"""
    from markdown_it.common.utils import unescapeAll

    md = _markdown()
    return md.normalizeLinkText(md.normalizeLink(unescapeAll(raw)))


def _backtick_spans(s: str) -> list[tuple[int, int]]:
    """一段文字裡的行內程式碼（CommonMark 規則：n 個反引號開頭，到下一串剛好 n 個反引號結束，可以跨行）。"""
    out: list[tuple[int, int]] = []
    i, n = 0, len(s)
    while i < n:
        c = s[i]
        if c == "\\" and i + 1 < n:
            i += 2  # 跳脫的字元（\` 不是程式碼的開頭）
            continue
        if c != "`":
            i += 1
            continue
        j = i
        while j < n and s[j] == "`":
            j += 1
        run, k, found = j - i, j, -1
        while k < n:
            if s[k] != "`":
                k += 1
                continue
            m = k
            while m < n and s[m] == "`":
                m += 1
            if m - k == run:
                found = m
                break
            k = m
        if found >= 0:
            out.append((i, found))
            i = found
        else:
            i = j
    return out


def code_spans(text: str) -> list[tuple[int, int]]:
    """原文裡所有程式碼的位置（字元範圍，依出現順序）：``` 與縮排程式碼區塊（整段）、行內程式碼（可以跨行）。
    區塊的範圍由 markdown-it 判斷；行內程式碼在每一段文字裡依 CommonMark 規則找。"""
    lines = text.split("\n")
    starts = [0]
    for line in lines[:-1]:
        starts.append(starts[-1] + len(line) + 1)
    out: list[tuple[int, int]] = []
    in_table = False
    table_rows: set[int] = set()
    for tok in _markdown().parse(text):
        if tok.type == "table_open":
            in_table = True
        elif tok.type == "table_close":
            in_table = False
        if not tok.map:
            continue
        s, e = tok.map[0], min(tok.map[1], len(lines))
        if e <= s:
            continue
        a, b = starts[s], starts[e - 1] + len(lines[e - 1])
        if tok.type in ("fence", "code_block"):
            out.append((a, b))
        elif tok.type == "inline" and in_table:
            # 表格的一列：每個儲存格各自是一段文字，反引號不會跨格配對
            if s in table_rows:
                continue
            table_rows.add(s)
            for x, y in _table_cells(lines[s]):
                out.extend((a + x + i, a + x + j) for i, j in _backtick_spans(lines[s][x:y]))
        elif tok.type == "inline":
            out.extend((a + x, a + y) for x, y in _backtick_spans(text[a:b]))
    return sorted(out)


def _table_cells(row: str) -> list[tuple[int, int]]:
    """表格一列的各個儲存格（字元範圍）：依沒有跳脫的 | 切開（GFM 規則：程式碼裡的 | 也要寫成 \\|）。"""
    cells: list[tuple[int, int]] = []
    start, i = 0, 0
    while i < len(row):
        if row[i] == "\\":
            i += 2
            continue
        if row[i] == "|":
            cells.append((start, i))
            start = i + 1
        i += 1
    cells.append((start, len(row)))
    return cells


def find_images(text: str) -> list[tuple[str, str]]:
    """Markdown 圖片引用：[(alt, 路徑)]，依出現順序。程式碼裡的不算；參照式寫法（![圖][名稱] 與 [名稱]: 路徑，
    路徑可以在下一行、可以在引文裡）都照 markdown-it 的規則（和 App 顯示一致）。"""
    md = _markdown()
    out: list[tuple[str, str]] = []

    def walk(children: list[Any] | None) -> None:
        for c in children or []:
            if c.type == "image":
                out.append((c.content, md.normalizeLinkText(str(c.attrGet("src") or ""))))
            if c.children:
                walk(c.children)

    for tok in md.parse(text):
        if tok.type == "inline":
            walk(tok.children)
    return out


# 線上影片的起點與結束：哪些網址能在打開時直接跳到 start、停在 end（和 App 的 src/pack/onlineVideo.ts 同一套規則）
#   起點：youtube（?t=90s）、vimeo（#t=1m30s）、bilibili（?t=90）、直接的影音檔網址（媒體片段 #t=90；網址原本有 # 就不能加）
#   結束：只有 vimeo（&end=3m10s）與直接的影音檔網址（#t=90,120）
#   路徑結尾是影音檔副檔名的直連，不管在哪個網站（例如 player.vimeo.com 上的 .mp4）都算直接的影音檔
#   YouTube 內嵌網址（/embed/<ID>、/embed?listType=…，含 youtube-nocookie.com）不能直接打開（內嵌播放器要求 Referer，
#   會出現錯誤 153）：App 改用一般網址打開，影片 → 觀看網址（規則和觀看網址相同；網址自己的 end 帶不進去），
#   播放清單（videoseries、listType=playlist 或沒寫 listType）→ 播放清單頁（不能帶起點）；其他轉不了的照樣打開但要警告
START_MANUAL_WARNING = (
    "這個網站沒辦法在打開時自動跳到 start 的時間（只支援 YouTube 單支影片、Vimeo、Bilibili 與直接的影音檔網址），使用者要自己拖到起點"
)
END_MANUAL_WARNING = "這個網站沒辦法在打開時自動停在 end 的時間（只支援 Vimeo 與直接的影音檔網址），使用者要自己停下"
EMBED_END_WARNING = (
    "YouTube 內嵌網址裡的 end 帶不進去（App 改用一般觀看網址打開），使用者要自己停下：建議改用觀看網址，並在 video.json 寫 end"
)
UNPLAYABLE_EMBED_WARNING = (
    "這個 YouTube 內嵌網址沒辦法改成一般網址，直接打開會出現播放錯誤 153：請改用影片（watch?v=）或播放清單（playlist?list=）的網址"
)
EMBED_START_WARNING = "YouTube 內嵌網址裡的 start 帶不進去（App 改開播放清單頁），使用者要自己拖到起點"
EMBED_PLAYLIST_WARNING = (
    "YouTube 內嵌網址的 playlist 列了接著播放的影片：App 只打開第一支，其他的另列連結；建議改用播放清單（playlist?list=）的網址"
)
ONLINE_END_STYLES = ("vimeo", "media")
_MEDIA_EXT_RE = re.compile(r"\.(mp4|m4v|webm|ogv|ogg|mov|mp3|m4a|wav|oga|opus|flac)$", re.IGNORECASE)


def _http_parts(url: str):
    from urllib.parse import urlsplit

    try:
        u = urlsplit(url)
        host = (u.hostname or "").lower()
    except ValueError:
        return None
    if u.scheme.lower() not in ("http", "https") or not host:
        return None
    return u, host


def _is_youtube_host(host: str) -> bool:
    return host == "youtu.be" or any(host == d or host.endswith("." + d) for d in ("youtube.com", "youtube-nocookie.com"))


def _youtube_embed(url: str):
    """YouTube 內嵌網址：回傳（影片 ID、第一個值的查詢參數）；不是內嵌網址回傳 None。"""
    from urllib.parse import parse_qs, unquote

    parts = _http_parts(url)
    if not parts or not _is_youtube_host(parts[1]):
        return None
    u = parts[0]
    if not (u.path == "/embed" or u.path.startswith("/embed/")):
        return None
    query = {k: v[0] for k, v in parse_qs(u.query, keep_blank_values=True).items()}
    vid = unquote(u.path[len("/embed/"):].split("/")[0]) if u.path.startswith("/embed/") else ""
    return vid, query


# YouTube 影片 ID：11 碼，英數、_、-（截短的 ID 打不開；和 App 的 VIDEO_ID_RE 相同）
_VIDEO_ID_RE = re.compile(r"[A-Za-z0-9_-]{11}")
BAD_VIDEO_ID_WARNING = "YouTube 網址裡的影片 ID 不是 11 碼（網址可能不完整），請確認："
EMPTY_VIDEO_ID = "（空白）"


def _watch_video_id(u, host: str) -> str | None:
    """單支影片的 YouTube 一般網址（watch?v=、youtu.be/、直播回放 /live/、短片 /shorts/）上寫的影片 ID（空白就是 ""）；
    不是這幾種網址回傳 None。和 App 的 watchVideoId 相同。"""
    from urllib.parse import parse_qs, unquote

    if host == "youtu.be":
        return unquote(u.path[1:].split("/")[0])
    if u.path == "/watch":
        return (parse_qs(u.query, keep_blank_values=True).get("v") or [""])[0]
    for prefix in ("/live", "/shorts"):
        # 直播回放 /live/<ID>、短片 /shorts/<ID>：加 t 和觀看網址一樣會跳到起點（瀏覽器實測）。
        # 後面沒有 ID 的 /live、/shorts 是 YouTube 的直播、短片入口頁（正常網頁，不是貼漏的網址）：不算單支影片，也不算 ID 空白
        if u.path == prefix or u.path.startswith(prefix + "/"):
            return unquote(u.path[len(prefix) + 1:].split("/")[0]) or None
    return None


def _embed_videos(url: str):
    """內嵌網址要打開的影片（和 App 的 embedVideos 相同）：回傳（第一支、播放清單、接著播放的其他影片、不合格的 ID）；
    不是內嵌網址回傳 None。

    不是 11 碼的 ID 不用：路徑上有合格的影片就從它開始；沒有時，有播放清單（list，listType 是 playlist 或沒寫）
    就開播放清單頁，不然從 playlist 參數（逗號分隔的影片 ID）第一個合格的開始。接著播放的不含第一支、不重複
    （loop=1&playlist=<同一支> 是官方讓單支影片重複播放的寫法，不算）。
    """
    e = _youtube_embed(url)
    if e is None:
        return None
    vid, q = e
    lst = q.get("list") if q.get("list") and q.get("listType") in (None, "playlist") else None
    listed = [v.strip() for v in (q.get("playlist") or "").split(",") if v.strip()]
    queued = [v for v in listed if _VIDEO_ID_RE.fullmatch(v)]
    has_path_video = bool(vid) and vid != "videoseries"
    path_video = vid if has_path_video and _VIDEO_ID_RE.fullmatch(vid) else None
    invalid = list(dict.fromkeys(([vid] if has_path_video and not path_video else []) + [v for v in listed if not _VIDEO_ID_RE.fullmatch(v)]))
    main = path_video or (queued[0] if not lst and queued else None)
    following = [v for v in dict.fromkeys(queued) if v != main]
    return main, lst, following, invalid


def _embed_kind(url: str) -> str | None:
    """內嵌網址會怎麼打開：watch（觀看網址）、playlist（播放清單頁）、unplayable（轉不了）；不是內嵌網址回傳 None。"""
    e = _embed_videos(url)
    if e is None:
        return None
    main, lst, _, _ = e
    if main:
        return "watch"
    if lst:
        return "playlist"
    return "unplayable"


def bad_youtube_video_ids(url: str) -> list[str]:
    """YouTube 網址裡不合格（不是 11 碼，或是空白）的影片 ID（和 App 的 badVideoIds 相同）：內嵌網址的路徑與 playlist 參數、
    一般觀看網址的 v、youtu.be 短網址。空白的 ID 寫成 EMPTY_VIDEO_ID。"""

    e = _embed_videos(url)
    if e is not None:
        return e[3]
    parts = _http_parts(url)
    if not parts or not _is_youtube_host(parts[1]):
        return []
    u, host = parts
    vid = _watch_video_id(u, host)
    if vid is None or _VIDEO_ID_RE.fullmatch(vid):
        return []
    return [vid or EMPTY_VIDEO_ID]


def youtube_embed_following(url: str) -> list[str]:
    """內嵌網址的 playlist 參數列的、接著播放的其他影片 ID（App 只打開第一支，這些另列連結）。"""
    e = _embed_videos(url)
    return e[2] if e else []


def unplayable_youtube_embed(url: str) -> bool:
    """轉不成一般網址的 YouTube 內嵌網址（直接打開會出現播放錯誤 153）。"""
    return _embed_kind(url) == "unplayable"


def effective_online_range(url: str, start: float | None = None, end: float | None = None) -> tuple[float, float]:
    """實際要看的範圍（0 表示沒有）：學習包的 start、end 為準，沒填的部分用 YouTube 內嵌網址自己帶的 start、end。"""
    frm = start if _num(start) and start > 0 else 0
    to = end if _num(end) and end > frm else 0
    if to:
        return frm, to
    e = _youtube_embed(url)
    q = e[1] if e else {}

    def sec(k: str) -> float:
        v = q.get(k)
        return float(int(v)) if v is not None and re.fullmatch(r"\d+", v) and int(v) > 0 else 0

    s = frm or sec("start")
    own_end = sec("end")
    return s, own_end if own_end > s else 0


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def online_start_style(url: str) -> str | None:
    """回傳 youtube、vimeo、bilibili、media；沒辦法帶入起點的網站回傳 None（依 App 實際打開的網址判斷）。"""
    parts = _http_parts(url)
    if not parts:
        return None
    u, host = parts

    def under(domain: str) -> bool:
        return host == domain or host.endswith("." + domain)

    # 直接的影音檔：不管在哪個網站（例如 player.vimeo.com 上的 .mp4）都用媒體片段；網址原本有 # 就不能加
    if _MEDIA_EXT_RE.search(u.path):
        return None if u.fragment else "media"
    if _is_youtube_host(host):
        kind = _embed_kind(url)
        if kind is not None:
            # 內嵌網址：影片改用觀看網址打開；播放清單頁、轉不了的都沒有起點可帶
            return "youtube" if kind == "watch" else None
        # 只有單支影片的網址（合格的 watch?v=<11 碼>、youtu.be/<11 碼>、/live/<11 碼>、/shorts/<11 碼>）能帶起點；
        # 頻道、首頁、播放清單頁、ID 空白或不合格的網址，加了 t 也不會跳到起點
        vid = _watch_video_id(u, host)
        return "youtube" if vid is not None and _VIDEO_ID_RE.fullmatch(vid) else None
    if under("vimeo.com"):
        return "vimeo"
    if under("bilibili.com"):
        return "bilibili"
    return None


def is_external(target: str) -> bool:
    return bool(re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target)) or target.startswith("//")


def resolve_inside(base_dir: Path, target: str, root: Path) -> Path | None:
    """把相對路徑解析成檔案路徑；跑出學習包根目錄時回傳 None。"""
    from urllib.parse import unquote

    target = unquote(target.split("#", 1)[0].split("?", 1)[0])
    p = (base_dir / target).resolve()
    try:
        p.relative_to(root.resolve())
    except ValueError:
        return None
    return p


_CJK_RE = re.compile(r"[㐀-鿿豈-﫿぀-ヿ가-힯]")


def text_length(markdown: str, language: str) -> int:
    """估算字數：中日韓語言算字元（不含空白與標點），其他語言算單字。"""
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", markdown)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[#>*_`|~\-]+", " ", text)
    lang = language.lower()
    if lang.startswith(("zh", "ja", "ko")):
        cjk = len(_CJK_RE.findall(text))
        latin_words = len(re.findall(r"[A-Za-z0-9]+", _CJK_RE.sub(" ", text)))
        return cjk + latin_words
    return len(re.findall(r"[\w'-]+", text))


# ---------------------------------------------------------------------------
# 旁白投影片（Marp 相容）
# ---------------------------------------------------------------------------

_COMMENT_RE = re.compile(r"<!--(.*?)-->", re.S)
_DIRECTIVE_RE = re.compile(r"^\s*_?[A-Za-z][\w-]*\s*:\s*[^\n]*$")


@dataclass
class Slide:
    index: int  # 從 1 開始
    markdown: str  # 不含旁白註解
    narration: str


def parse_slides(text: str) -> tuple[dict[str, Any], list[Slide]]:
    """解析 Marp 投影片：front matter、以單獨一行 `---` 分頁、HTML 註解為旁白（Marp directive 註解除外）。"""
    front, body, _err = split_front_matter(text)
    lines = body.splitlines()
    mask, _ = code_fence_mask(lines)
    pages: list[list[str]] = [[]]
    for line, in_code in zip(lines, mask):
        if not in_code and re.match(r"^---\s*$", line):
            pages.append([])
        else:
            pages[-1].append(line)
    slides: list[Slide] = []
    for chunk in pages:
        raw = "\n".join(chunk)
        if not raw.strip():
            continue
        notes = []
        for m in _COMMENT_RE.finditer(raw):
            inner = m.group(1).strip()
            if inner and not all(_DIRECTIVE_RE.match(l) for l in inner.splitlines() if l.strip()):
                notes.append(inner)
        md = _COMMENT_RE.sub("", raw).strip()
        slides.append(Slide(index=len(slides) + 1, markdown=md, narration="\n".join(notes).strip()))
    return front or {}, slides


def narration_hash(narration: str, engine: str, voice: str, extra: str = "") -> str:
    return hashlib.sha1(f"{engine}\n{voice}\n{extra}\n{narration}".encode("utf-8")).hexdigest()[:16]


# ---------------------------------------------------------------------------
# 學習包結構
# ---------------------------------------------------------------------------


@dataclass
class LectureRef:
    node_path: str  # overview、ch01/intro、ch01/s01
    dir: Path
    kind: str  # overview | intro | section
    title: str
    problems: list[str] = field(default_factory=list)


def load_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def iter_lectures(root: Path, pack: dict[str, Any]) -> Iterator[LectureRef]:
    """依 pack.json 的順序列出所有 lecture。結構有誤的項目略過（由檢查腳本負責回報）。"""
    ov = pack.get("overview") if isinstance(pack.get("overview"), dict) else {}
    yield LectureRef("overview", root / "overview", "overview", str(ov.get("title", "課程總覽")))
    for ch in pack.get("chapters") or []:
        if not isinstance(ch, dict) or not isinstance(ch.get("id"), str):
            continue
        cid = ch["id"]
        intro = ch.get("intro")
        if isinstance(intro, dict):
            yield LectureRef(f"{cid}/intro", root / cid / "intro", "intro", str(intro.get("title", "總論")))
        for sec in ch.get("sections") or []:
            if not isinstance(sec, dict) or not isinstance(sec.get("id"), str):
                continue
            probs = [p for p in (sec.get("problems") or []) if isinstance(p, str)]
            title = " ".join(x for x in (str(sec.get("number", "")).strip(), str(sec.get("title", "")).strip()) if x)
            yield LectureRef(f"{cid}/{sec['id']}", root / cid / sec["id"], "section", title, probs)


def find_pack_root(path: Path) -> Path:
    """接受學習包資料夾、或內含 pack/ 的工作資料夾。"""
    path = path.resolve()
    if (path / "pack.json").is_file():
        return path
    if (path / "pack" / "pack.json").is_file():
        return path / "pack"
    die(f"找不到 pack.json：{path}")
    raise SystemExit(1)  # 讓型別檢查知道不會回傳


def new_pack_id(slug: str) -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", slug.lower()).strip("-")[:48] or "pack"
    return f"{slug}-{uuid.uuid4().hex[:6]}"


# ---------------------------------------------------------------------------
# 外部程式
# ---------------------------------------------------------------------------


def which(cmd: str) -> str | None:
    return shutil.which(cmd)


def run(cmd: list[str], **kw: Any) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, check=True, **kw)


# ---------------------------------------------------------------------------
# 音檔長度（不需要 ffprobe）
# ---------------------------------------------------------------------------

_MP3_BITRATES = {
    # (version_is_mpeg1, layer3) → kbps 表
    True: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
    False: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
}
_MP3_RATES = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]}


def mp3_duration(data: bytes) -> float:
    """逐一解析 MPEG Layer III 音框，加總取樣數。支援 CBR 與 VBR。"""
    i = 0
    if data[:3] == b"ID3" and len(data) >= 10:
        size = (data[6] & 0x7F) << 21 | (data[7] & 0x7F) << 14 | (data[8] & 0x7F) << 7 | (data[9] & 0x7F)
        i = 10 + size
    total = 0.0
    n = len(data)
    while i + 4 <= n:
        if data[i] != 0xFF or (data[i + 1] & 0xE0) != 0xE0:
            i += 1
            continue
        b1, b2 = data[i + 1], data[i + 2]
        version = (b1 >> 3) & 0x03  # 3=MPEG1, 2=MPEG2, 0=MPEG2.5
        layer = (b1 >> 1) & 0x03  # 1=Layer III
        br_idx = (b2 >> 4) & 0x0F
        sr_idx = (b2 >> 2) & 0x03
        padding = (b2 >> 1) & 0x01
        if version == 1 or layer != 1 or br_idx in (0, 15) or sr_idx == 3:
            i += 1
            continue
        mpeg1 = version == 3
        bitrate = _MP3_BITRATES[mpeg1][br_idx] * 1000
        rate = _MP3_RATES[version][sr_idx]
        samples = 1152 if mpeg1 else 576
        frame_len = (144 if mpeg1 else 72) * bitrate // rate + padding
        if frame_len < 4:
            i += 1
            continue
        total += samples / rate
        i += frame_len
    return total


def audio_duration(path: Path) -> float:
    """音檔長度（秒）。優先用 ffprobe；沒有時 mp3、wav 自己算。"""
    probe = which("ffprobe")
    if probe:
        try:
            out = subprocess.run(
                [probe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
                capture_output=True, text=True, check=True,
            ).stdout.strip()
            if out and out != "N/A":
                return float(out)
        except (subprocess.CalledProcessError, ValueError):
            pass
    suffix = path.suffix.lower()
    if suffix == ".mp3":
        return mp3_duration(path.read_bytes())
    if suffix == ".wav":
        import wave

        with wave.open(str(path), "rb") as w:
            return w.getnframes() / float(w.getframerate())
    raise RuntimeError(f"無法計算音檔長度（請安裝 ffmpeg）：{path}")


# ---------------------------------------------------------------------------
# HTTP（只用標準函式庫）
# ---------------------------------------------------------------------------


class ApiError(RuntimeError):
    def __init__(self, msg: str, status: int | None = None):
        super().__init__(msg)
        self.status = status


def api_key(env_name: str, required: bool = True) -> str:
    key = os.environ.get(env_name, "").strip()
    if required and not key:
        die(f"沒有設定環境變數 {env_name}（API 金鑰）。")
    return key


def _request(url: str, data: bytes, headers: dict[str, str], timeout: float) -> urllib.request.Request:
    return urllib.request.Request(url, data=data, headers=headers, method="POST")


def http_post(url: str, body: bytes, headers: dict[str, str], timeout: float = 300, retries: int = 2) -> bytes:
    """POST；429 與 5xx 自動重試。回傳回應本文。"""
    attempt = 0
    while True:
        try:
            with urllib.request.urlopen(_request(url, body, headers, timeout), timeout=timeout) as res:
                return res.read()
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:500]
            if (e.code == 429 or e.code >= 500) and attempt < retries:
                attempt += 1
                time.sleep(2 * attempt)
                continue
            raise ApiError(f"API 錯誤 {e.code}：{detail}", e.code) from None
        except urllib.error.URLError as e:
            if attempt < retries:
                attempt += 1
                time.sleep(2 * attempt)
                continue
            raise ApiError(f"連線失敗：{e.reason}") from None


def http_post_json(url: str, payload: dict[str, Any], key: str = "", timeout: float = 300) -> dict[str, Any]:
    headers = {"Content-Type": "application/json", "X-Title": "ai-tutor-skill"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    raw = http_post(url, json.dumps(payload).encode("utf-8"), headers, timeout)
    try:
        data = json.loads(raw.decode("utf-8"))
    except ValueError:
        raise ApiError(f"API 回傳的不是 JSON：{raw[:200]!r}") from None
    if isinstance(data, dict) and data.get("error"):
        err = data["error"]
        raise ApiError(f"API 錯誤：{err.get('message') if isinstance(err, dict) else err}")
    return data


def http_post_sse(url: str, payload: dict[str, Any], key: str = "", timeout: float = 300) -> Iterator[dict[str, Any]]:
    """串流（Server-Sent Events）：逐一產生每個 data: 的 JSON。"""
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream", "X-Title": "ai-tutor-skill"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    req = _request(url, json.dumps(payload).encode("utf-8"), headers, timeout)
    try:
        res = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        raise ApiError(f"API 錯誤 {e.code}：{e.read().decode('utf-8', 'replace')[:500]}", e.code) from None
    except urllib.error.URLError as e:
        raise ApiError(f"連線失敗：{e.reason}") from None
    with res:
        for raw_line in res:
            line = raw_line.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                return
            try:
                obj = json.loads(data)
            except ValueError:
                continue
            if isinstance(obj, dict) and obj.get("error"):
                err = obj["error"]
                raise ApiError(f"API 錯誤：{err.get('message') if isinstance(err, dict) else err}")
            yield obj


def http_post_multipart(url: str, fields: dict[str, str], files: dict[str, tuple[str, bytes, str]], key: str = "", timeout: float = 600) -> bytes:
    boundary = f"----aitutor{uuid.uuid4().hex}"
    parts: list[bytes] = []
    for name, value in fields.items():
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode("utf-8"))
    for name, (filename, content, ctype) in files.items():
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\nContent-Type: {ctype}\r\n\r\n".encode("utf-8")
            + content
            + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return http_post(url, b"".join(parts), headers, timeout)


def default_voice(language: str) -> str:
    lang = (language or "zh-TW").lower()
    if lang in DEFAULT_EDGE_VOICES:
        return DEFAULT_EDGE_VOICES[lang]
    return DEFAULT_EDGE_VOICES.get(lang.split("-")[0], "en-US-AriaNeural")
