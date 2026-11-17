"""字幕（SRT、WebVTT）的讀寫與時間格式。"""
from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass
class Cue:
    start: float
    end: float
    text: str


_TIME_RE = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?")


def parse_time(value: str | int | float) -> float:
    """'01:02:03.500'、'02:03'、'00:01:02,5'、123.4 → 秒數。"""
    if isinstance(value, (int, float)):
        return float(value)
    s = value.strip()
    if re.fullmatch(r"\d+(?:\.\d+)?", s):
        return float(s)
    m = _TIME_RE.fullmatch(s)
    if not m:
        raise ValueError(f"看不懂的時間格式：{value}")
    h, mnt, sec, frac = m.groups()
    total = int(h or 0) * 3600 + int(mnt) * 60 + int(sec)
    if frac:
        total += int(frac.ljust(3, "0")) / 1000
    return float(total)


def fmt_time(seconds: float, sep: str = ".") -> str:
    ms = int(round(max(0.0, seconds) * 1000))
    h, rem = divmod(ms, 3600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


_ARROW_RE = re.compile(r"^\s*(\S+)\s*-->\s*(\S+)")
_TAG_RE = re.compile(r"<[^>]+>")


def parse_subtitles(text: str) -> list[Cue]:
    """讀 SRT 或 WebVTT。去掉樣式標籤，合併 YouTube 自動字幕常見的重複行。"""
    text = text.replace("﻿", "").replace("\r\n", "\n").replace("\r", "\n")
    cues: list[Cue] = []
    for block in re.split(r"\n\s*\n", text):
        lines = [l for l in block.split("\n") if l.strip()]
        for i, line in enumerate(lines):
            m = _ARROW_RE.match(line)
            if not m:
                continue
            try:
                start, end = parse_time(m.group(1)), parse_time(m.group(2))
            except ValueError:
                break
            body = " ".join(_TAG_RE.sub("", l).strip() for l in lines[i + 1:])
            body = re.sub(r"\s+", " ", body).strip()
            if body:
                cues.append(Cue(start, end, body))
            break
    # YouTube 自動字幕：下一則常以上一則的完整文字開頭（逐字捲動），只保留新增的部分
    out: list[Cue] = []
    prev_text: str | None = None
    prev_end = float("-inf")
    for c in cues:
        if prev_text is not None and c.start - prev_end < 1.0:
            if c.text == prev_text:
                out[-1].end = max(out[-1].end, c.end)
                prev_end = c.end
                continue
            if c.text.startswith(prev_text):
                extra = c.text[len(prev_text):].strip()
                out.append(Cue(c.start, c.end, extra))
                prev_text, prev_end = c.text, c.end
                continue
        out.append(Cue(c.start, c.end, c.text))
        prev_text, prev_end = c.text, c.end
    return out


def format_vtt(cues: list[Cue]) -> str:
    parts = ["WEBVTT", ""]
    for c in cues:
        parts += [f"{fmt_time(c.start)} --> {fmt_time(c.end)}", c.text, ""]
    return "\n".join(parts)


def format_srt(cues: list[Cue]) -> str:
    parts = []
    for i, c in enumerate(cues, 1):
        parts += [str(i), f"{fmt_time(c.start, ',')} --> {fmt_time(c.end, ',')}", c.text, ""]
    return "\n".join(parts)


def cues_to_text(cues: list[Cue], every: float = 30.0) -> str:
    """給 agent 讀的逐字稿：大約每 every 秒一段，段首標時間。"""
    lines: list[str] = []
    buf: list[str] = []
    seg_start = None
    for c in cues:
        if seg_start is None:
            seg_start = c.start
        buf.append(c.text)
        if c.end - seg_start >= every:
            lines.append(f"[{fmt_time(seg_start)[:8]}] {' '.join(buf)}")
            buf, seg_start = [], None
    if buf and seg_start is not None:
        lines.append(f"[{fmt_time(seg_start)[:8]}] {' '.join(buf)}")
    return "\n".join(lines) + "\n"


def slice_cues(cues: list[Cue], start: float, end: float) -> list[Cue]:
    """取出 [start, end) 之間的字幕，時間改成從 0 開始。"""
    out = []
    for c in cues:
        if c.end <= start or c.start >= end:
            continue
        out.append(Cue(max(c.start, start) - start, min(c.end, end) - start, c.text))
    return out


def split_sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[。！？!?；;])\s*|(?<=[.])\s+", text.strip())
    return [p.strip() for p in parts if p.strip()]


def narration_cues(narration: str, start: float, duration: float, max_chars: int = 40) -> list[Cue]:
    """把一頁的旁白依句子切成字幕，時間依字數比例分配。"""
    sentences: list[str] = []
    for s in split_sentences(narration.replace("\n", " ")):
        while len(s) > max_chars:
            cut = max(s.rfind("，", 0, max_chars), s.rfind(",", 0, max_chars), s.rfind(" ", 0, max_chars))
            cut = cut + 1 if cut > max_chars // 3 else max_chars
            sentences.append(s[:cut].strip())
            s = s[cut:].strip()
        if s:
            sentences.append(s)
    total = sum(len(s) for s in sentences) or 1
    cues, t = [], start
    for s in sentences:
        d = duration * len(s) / total
        cues.append(Cue(t, t + d, s))
        t += d
    return cues
