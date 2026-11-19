"""依學習包格式 v1（references/pack-format.md）檢查學習包。

用法：
  python validate_pack.py <學習包資料夾 或 含 pack/ 的工作資料夾> [--json]

有錯誤時結束代碼為 1。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import (  # noqa: E402
    AUDIO_EXTS,
    BAD_VIDEO_ID_WARNING,
    EMBED_END_WARNING,
    EMBED_PLAYLIST_WARNING,
    EMBED_START_WARNING,
    END_MANUAL_WARNING,
    FORMAT_NAME,
    FORMAT_VERSION,
    IMAGE_EXTS,
    KNOWN_LICENSES,
    LICENSE_RE,
    NODE_ID_RE,
    ONLINE_END_STYLES,
    PACK_ID_RE,
    PROBLEM_ORIGINS,
    PROBLEM_TYPES,
    SEMVER_RE,
    SOURCE_KINDS,
    START_MANUAL_WARNING,
    SUBJECT_PROFILES,
    UNPLAYABLE_EMBED_WARNING,
    VIDEO_EXTS,
    VIDEO_KINDS,
    LectureRef,
    bad_youtube_video_ids,
    code_fence_mask,
    effective_online_range,
    unpaired_display_math,
    fenced_blocks,
    find_images,
    find_pack_root,
    is_external,
    iter_lectures,
    online_start_style,
    parse_slides,
    read_text,
    resolve_inside,
    setup_console,
    split_front_matter,
    unplayable_youtube_embed,
    youtube_embed_following,
    text_length,
)
from _chem import SMILES_CHARS, parse_reaction  # noqa: E402

MAX_IMAGE_BYTES = 2 * 1024 * 1024
MAX_PACK_BYTES = 500 * 1024 * 1024
COVER_RANGE_CJK = (400, 700)
COVER_RANGE_WORDS = (300, 550)
MIN_LECTURE_LEN = {"overview": 300, "intro": 150, "section": 500}
LANG_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")
HTML_TAG_RE = re.compile(r"</?(?:span|div|br|p|img|font|sup|sub|table|tr|td|th|a|center|small|strong|em|u|i|b)\b[^>]*>", re.I)
INLINE_MATH_RE = re.compile(r"\$\$.*?\$\$|\$[^$\n]+\$")
OPTION_RE = re.compile(r"^\s*[\(（]?[A-H][\)）.．、]\s*\S", re.M)


@dataclass
class Issue:
    level: str  # error | warning
    path: str
    message: str


@dataclass
class Report:
    root: Path
    issues: list[Issue] = field(default_factory=list)
    stats: dict[str, Any] = field(default_factory=dict)

    def rel(self, p: Path | str) -> str:
        if isinstance(p, str):
            return p
        try:
            return p.resolve().relative_to(self.root.resolve()).as_posix() or "."
        except ValueError:
            return str(p)

    def error(self, p: Path | str, msg: str) -> None:
        self.issues.append(Issue("error", self.rel(p), msg))

    def warn(self, p: Path | str, msg: str) -> None:
        self.issues.append(Issue("warning", self.rel(p), msg))

    @property
    def errors(self) -> list[Issue]:
        return [i for i in self.issues if i.level == "error"]

    @property
    def warnings(self) -> list[Issue]:
        return [i for i in self.issues if i.level == "warning"]

    @property
    def ok(self) -> bool:
        return not self.errors


def _nonempty_str(v: Any) -> bool:
    return isinstance(v, str) and bool(v.strip())


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _check_online_range(r: "Report", vjson: str, where: str, url: str, start: Any, end: Any) -> None:
    """線上影片的起點、結束帶不帶得進去（和 App 影片頁顯示的「實際範圍」相同；和 validate.ts 的 checkOnlineRange 相同）。"""
    style = online_start_style(url)
    pack_start = _is_num(start) and start > 0
    pack_end = _is_num(end) and end > 0
    if pack_start and not style:
        r.warn(vjson, f"{where}：{START_MANUAL_WARNING}")
    if pack_end and style not in ONLINE_END_STYLES:
        r.warn(vjson, f"{where}：{END_MANUAL_WARNING}")
    bad = bad_youtube_video_ids(url)
    if bad:
        r.warn(vjson, f"{where}：{BAD_VIDEO_ID_WARNING}{'、'.join(bad)}")
    if unplayable_youtube_embed(url):
        r.warn(vjson, f"{where}：{UNPLAYABLE_EMBED_WARNING}")
        return
    # 學習包沒填、YouTube 內嵌網址自己帶的起點、結束：轉成一般網址時帶不進去的也要警告
    eff_start, eff_end = effective_online_range(url, start if _is_num(start) else None, end if _is_num(end) else None)
    if not pack_start and eff_start > 0 and not style:
        r.warn(vjson, f"{where}：{EMBED_START_WARNING}")
    if not pack_end and eff_end > 0 and style not in ONLINE_END_STYLES:
        r.warn(vjson, f"{where}：{EMBED_END_WARNING}")
    if youtube_embed_following(url):
        r.warn(vjson, f"{where}：{EMBED_PLAYLIST_WARNING}")


# ---------------------------------------------------------------------------
# pack.json
# ---------------------------------------------------------------------------


def check_pack_json(pack: dict[str, Any], r: Report) -> None:
    P = "pack.json"
    if pack.get("format") != FORMAT_NAME:
        r.error(P, f"format 必須是 \"{FORMAT_NAME}\"")
    if pack.get("formatVersion") != FORMAT_VERSION or not _is_int(pack.get("formatVersion")):
        r.error(P, f"formatVersion 必須是 {FORMAT_VERSION}（這個檢查器只支援格式 v{FORMAT_VERSION}）")
    pid = pack.get("id")
    if not isinstance(pid, str) or not PACK_ID_RE.match(pid):
        r.error(P, "id 必須符合 [a-z0-9][a-z0-9-]{0,63}")
    if not isinstance(pack.get("version"), str) or not SEMVER_RE.match(pack["version"]):
        r.error(P, "version 必須是語意化版本號，例如 1.0.0")
    for key in ("title", "audience"):
        if not _nonempty_str(pack.get(key)):
            r.error(P, f"{key} 必填")
    if not isinstance(pack.get("language"), str) or not LANG_RE.match(pack["language"]):
        r.error(P, "language 必須是語言代碼，例如 zh-TW、en")
    if pack.get("subjectProfile") not in SUBJECT_PROFILES:
        r.error(P, f"subjectProfile 必須是 {'、'.join(SUBJECT_PROFILES)} 之一")
    created = pack.get("createdAt")
    try:
        if not isinstance(created, str):
            raise ValueError
        datetime.fromisoformat(created.replace("Z", "+00:00"))
    except ValueError:
        r.error(P, "createdAt 必須是 ISO 8601 時間，例如 2026-11-17T14:00:00+08:00")
    gen = pack.get("generator")
    if not isinstance(gen, dict) or not _nonempty_str(gen.get("name")):
        r.error(P, "generator 必須是物件，且有 name")

    sources = pack.get("sources")
    if not isinstance(sources, list):
        r.error(P, "sources 必須是陣列")
    else:
        if not sources:
            r.warn(P, "sources 是空的：請列出素材來源")
        for i, s in enumerate(sources):
            where = f"sources[{i}]"
            if not isinstance(s, dict):
                r.error(P, f"{where} 必須是物件")
                continue
            if not _nonempty_str(s.get("title")):
                r.error(P, f"{where}.title 必填")
            if s.get("kind") not in SOURCE_KINDS:
                r.error(P, f"{where}.kind 必須是 {'、'.join(SOURCE_KINDS)} 之一")
            lic = s.get("license")
            if not isinstance(lic, str) or not LICENSE_RE.match(lic):
                r.error(P, f"{where}.license 必須是授權代碼（例如 user-provided、CC-BY-4.0）")

    ov = pack.get("overview")
    if not isinstance(ov, dict) or not _nonempty_str(ov.get("title")):
        r.error(P, "overview 必須是物件，且有 title")

    chapters = pack.get("chapters")
    if not isinstance(chapters, list) or not chapters:
        r.error(P, "chapters 必須是陣列，且至少一章")
        return
    seen_ch: set[str] = set()
    for ci, ch in enumerate(chapters):
        where = f"chapters[{ci}]"
        if not isinstance(ch, dict):
            r.error(P, f"{where} 必須是物件")
            continue
        cid = ch.get("id")
        if not isinstance(cid, str) or not NODE_ID_RE.match(cid):
            r.error(P, f"{where}.id 必須符合 [a-z0-9][a-z0-9-]{{0,40}}")
        elif cid in ("overview", "images", "work"):
            r.error(P, f"{where}.id 不能用保留名稱「{cid}」" + ("（學習包根目錄的 work/ 是放中間產物的地方，打包時會略過）" if cid == "work" else ""))
        elif cid in seen_ch:
            r.error(P, f"{where}.id「{cid}」重複")
        else:
            seen_ch.add(cid)
        if not _nonempty_str(ch.get("title")):
            r.error(P, f"{where}.title 必填")
        if "intro" in ch and (not isinstance(ch["intro"], dict) or not _nonempty_str(ch["intro"].get("title"))):
            r.error(P, f"{where}.intro 必須是物件，且有 title（沒有章總論就省略這個欄位）")
        sections = ch.get("sections")
        if not isinstance(sections, list) or not sections:
            r.error(P, f"{where}.sections 必須是陣列，且至少一節")
            continue
        seen_sec: set[str] = set()
        for si, sec in enumerate(sections):
            sw = f"{where}.sections[{si}]"
            if not isinstance(sec, dict):
                r.error(P, f"{sw} 必須是物件")
                continue
            sid = sec.get("id")
            if not isinstance(sid, str) or not NODE_ID_RE.match(sid):
                r.error(P, f"{sw}.id 必須符合 [a-z0-9][a-z0-9-]{{0,40}}")
            elif sid in ("intro", "images"):
                r.error(P, f"{sw}.id 不能用保留名稱「{sid}」")
            elif sid in seen_sec:
                r.error(P, f"{sw}.id「{sid}」重複")
            else:
                seen_sec.add(sid)
            if not _nonempty_str(sec.get("title")):
                r.error(P, f"{sw}.title 必填")
            if "number" in sec and not isinstance(sec["number"], str):
                r.error(P, f"{sw}.number 必須是字串")
            probs = sec.get("problems", [])
            if not isinstance(probs, list) or not all(isinstance(p, str) for p in probs):
                r.error(P, f"{sw}.problems 必須是字串陣列")
                continue
            seen_p: set[str] = set()
            for pid_ in probs:
                if not NODE_ID_RE.match(pid_):
                    r.error(P, f"{sw}.problems：題目 id「{pid_}」不合規則")
                elif pid_ in seen_p:
                    r.error(P, f"{sw}.problems：題目 id「{pid_}」重複")
                seen_p.add(pid_)


# ---------------------------------------------------------------------------
# Markdown
# ---------------------------------------------------------------------------


def check_markdown(path: Path, text: str, r: Report) -> None:
    lines = text.splitlines()
    _mask, unclosed = code_fence_mask(lines)
    if unclosed:
        r.error(path, "``` 程式碼區塊沒有關閉")
    if unpaired_display_math(text):
        r.error(path, "$$ 不成對")
    for alt, target in find_images(text):
        label = f"圖片「{target}」"
        if is_external(target):
            r.error(path, f"{label}是網路圖片：請下載到 images/ 並記錄授權（App 要能離線使用）")
            continue
        p = resolve_inside(path.parent, target, r.root)
        if p is None:
            r.error(path, f"{label}跑出學習包")
            continue
        if not p.is_file():
            r.error(path, f"{label}找不到")
            continue
        if p.suffix.lower() not in IMAGE_EXTS:
            r.error(path, f"{label}格式不支援（可用 {'、'.join(IMAGE_EXTS)}）")
        elif p.stat().st_size > MAX_IMAGE_BYTES:
            r.warn(path, f"{label}超過 2 MB，建議壓縮或縮小")
        if not alt.strip():
            r.warn(path, f"{label}沒有圖說")
    mask, _ = code_fence_mask(lines)
    for no, (line, in_code) in enumerate(zip(lines, mask), 1):
        if in_code:
            continue
        if HTML_TAG_RE.search(INLINE_MATH_RE.sub("", line)):
            r.warn(path, f"第 {no} 行用了 HTML 標籤，App 不會顯示（請改用 Markdown）")
            break
    # ```reaction 區塊的語法（docs/chem.md §1）；SMILES 畫不畫得出來由 check_chem.py 檢查
    for lang, first, content in fenced_blocks(lines):
        if lang != "reaction":
            continue
        for e in parse_reaction("\n".join(content)).errors:
            r.warn(path, f"第 {first + e.line - 1} 行（reaction 區塊）：{e.message}")


def load_md(path: Path, r: Report, kind: str) -> tuple[dict[str, Any] | None, str] | None:
    if not path.is_file():
        r.error(path, f"缺少 {kind}")
        return None
    try:
        text = read_text(path)
    except UnicodeDecodeError:
        r.error(path, "不是 UTF-8 文字檔")
        return None
    front, body, err = split_front_matter(text)
    if err:
        r.error(path, err)
    return front, body


# ---------------------------------------------------------------------------
# 各部分
# ---------------------------------------------------------------------------


def check_project_files(root: Path, pack: dict[str, Any], r: Report) -> None:
    lang = str(pack.get("language") or "zh-TW")
    loaded = load_md(root / "cover.md", r, "封面 cover.md")
    if loaded:
        _front, body = loaded
        check_markdown(root / "cover.md", body, r)
        n = text_length(body, lang)
        lo, hi = COVER_RANGE_CJK if lang.lower().startswith(("zh", "ja", "ko")) else COVER_RANGE_WORDS
        if not body.strip():
            r.error(root / "cover.md", "封面是空的")
        elif not lo <= n <= hi:
            r.warn(root / "cover.md", f"封面約 {n} 字，建議 {lo}～{hi}")
    loaded = load_md(root / "guidance.md", r, "教學方針 guidance.md")
    if loaded:
        _front, body = loaded
        if not body.strip():
            r.error(root / "guidance.md", "教學方針是空的")
        check_markdown(root / "guidance.md", body, r)
    if not (root / "credits.md").is_file():
        r.warn("credits.md", "缺少 credits.md（圖片與素材的來源、授權）")
    else:
        check_markdown(root / "credits.md", read_text(root / "credits.md"), r)


def check_lecture(lec: LectureRef, lang: str, r: Report) -> None:
    path = lec.dir / "lecture.md"
    loaded = load_md(path, r, f"lecture.md（{lec.node_path}）")
    if not loaded:
        return
    front, body = loaded
    if front is None:
        r.error(path, "缺少 front matter（title、objectives）")
        front = {}
    if not _nonempty_str(front.get("title")):
        r.error(path, "front matter 缺少 title")
    obj = front.get("objectives")
    if not isinstance(obj, list) or not obj or not all(_nonempty_str(o) for o in obj):
        r.error(path, "objectives 必須是非空的字串陣列（學習目標）")
    elif not 3 <= len(obj) <= 7:
        r.warn(path, f"學習目標有 {len(obj)} 條，建議 3～7 條")
    if "keywords" in front and not isinstance(front["keywords"], list):
        r.warn(path, "keywords 應該是陣列")
    if "estimatedMinutes" in front and not _is_num(front["estimatedMinutes"]):
        r.warn(path, "estimatedMinutes 應該是數字")
    n = text_length(body, lang)
    if not body.strip():
        r.error(path, "lecture 沒有內容")
    elif n < MIN_LECTURE_LEN[lec.kind]:
        r.warn(path, f"lecture 只有約 {n} 字，內容可能太短（應為完整課程內容）")
    check_markdown(path, body, r)


def check_problem(pdir: Path, r: Report) -> bool:
    """回傳是否已驗證。"""
    if not pdir.is_dir():
        r.error(pdir, "題目資料夾不存在")
        return False
    qpath = pdir / "question.md"
    loaded = load_md(qpath, r, "question.md")
    if loaded:
        front, body = loaded
        front = front or {}
        if not front:
            r.error(qpath, "缺少 front matter")
        if not _nonempty_str(front.get("title")):
            r.error(qpath, "缺少 title")
        ptype = front.get("type")
        if ptype not in PROBLEM_TYPES:
            r.error(qpath, f"type 必須是 {'、'.join(PROBLEM_TYPES)} 之一")
        d = front.get("difficulty")
        if not _is_int(d) or not 1 <= d <= 5:
            r.error(qpath, "difficulty 必須是 1～5 的整數")
        origin = front.get("origin")
        if origin not in PROBLEM_ORIGINS:
            r.error(qpath, f"origin 必須是 {'、'.join(PROBLEM_ORIGINS)} 之一")
        if not _nonempty_str(front.get("source")):
            r.error(qpath, "缺少 source（出處）")
        lic = front.get("license")
        if not isinstance(lic, str) or not LICENSE_RE.match(lic):
            r.error(qpath, "缺少 license 或格式不對（例如 ai-authored、user-provided、CC-BY-4.0）")
        else:
            if lic == "unknown":
                r.warn(qpath, "license 是 unknown：請確認來源授權")
            if origin == "ai-authored" and lic != "ai-authored":
                r.warn(qpath, "origin 是 ai-authored，license 應該也是 ai-authored")
            if lic not in KNOWN_LICENSES and not re.match(r"^(?:LicenseRef-|CC|MIT|Apache|GPL|LGPL|BSD|MPL|Unlicense)", lic):
                r.warn(qpath, f"license「{lic}」不是常見的授權代碼")
        if "tags" in front and not isinstance(front["tags"], list):
            r.warn(qpath, "tags 應該是陣列")
        if not body.strip():
            r.error(qpath, "題目沒有內容")
        elif ptype in ("single-choice", "multiple-choice") and len(OPTION_RE.findall(body)) < 2:
            r.warn(qpath, "選擇題找不到選項（每個選項一行，例如「(A) …」）")
        check_markdown(qpath, body, r)

    apath = pdir / "answer.md"
    verified = False
    loaded = load_md(apath, r, "answer.md")
    if loaded:
        front, body = loaded
        front = front or {}
        ans = front.get("answer")
        if not (_nonempty_str(ans) or _is_num(ans) or (isinstance(ans, list) and ans and all(_nonempty_str(a) or _is_num(a) for a in ans))):
            r.error(apath, "缺少 answer（最終答案）")
        v = front.get("verified")
        if not isinstance(v, bool):
            r.error(apath, "verified 必須是 true 或 false（是否已獨立驗證）")
        elif not v:
            note = front.get("verifyNote")
            r.warn(apath, f"答案尚未驗證（verified: false）{'：' + str(note) if note else ''}")
        verified = v is True
        for key in ("verifyNote", "guidance"):
            if key in front and front[key] is not None and not isinstance(front[key], str):
                r.warn(apath, f"{key} 應該是文字")
        if "answerSmiles" in front:
            sm = front["answerSmiles"]
            items = sm if isinstance(sm, list) else [sm]
            if not items or not all(_nonempty_str(x) for x in items):
                r.error(apath, "answerSmiles 必須是非空字串或字串陣列（SMILES）")
            else:
                for x in items:
                    if not SMILES_CHARS.match(x.strip()):
                        r.error(apath, f"answerSmiles「{x}」不是 SMILES 的寫法")
        if len(body.strip()) < 30:
            r.warn(apath, "詳解太短")
        check_markdown(apath, body, r)
    return verified


def check_video(lec: LectureRef, r: Report, stats: dict[str, Any]) -> None:
    vdir = lec.dir / "video"
    if not vdir.is_dir():
        return
    vjson = vdir / "video.json"
    if not vjson.is_file():
        if any(vdir.iterdir()):
            r.error(vjson, "video/ 資料夾裡缺少 video.json")
        return
    try:
        data = json.loads(read_text(vjson))
    except (ValueError, UnicodeDecodeError) as e:
        r.error(vjson, f"不是合法的 JSON：{e}")
        return
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        r.error(vjson, "items 必須是非空陣列")
        return
    stats["videos"] += 1
    for i, it in enumerate(items):
        where = f"items[{i}]"
        if not isinstance(it, dict) or it.get("kind") not in VIDEO_KINDS:
            r.error(vjson, f"{where}.kind 必須是 {'、'.join(VIDEO_KINDS)} 之一")
            continue
        kind = it["kind"]
        if kind == "online":
            url = it.get("url")
            url_ok = isinstance(url, str) and bool(re.match(r"^https?://\S+$", url))
            if not url_ok:
                r.error(vjson, f"{where}.url 必須是 http(s) 網址")
            for k in ("start", "end"):
                if k in it and (not _is_num(it[k]) or it[k] < 0):
                    r.error(vjson, f"{where}.{k} 必須是 ≥ 0 的秒數")
            if _is_num(it.get("start")) and _is_num(it.get("end")) and it["end"] <= it["start"]:
                r.error(vjson, f"{where}.end 必須大於 start")
            if url_ok:
                _check_online_range(r, vjson, where, url, it.get("start"), it.get("end"))
        elif kind == "file":
            p = _video_path(vdir, it.get("path"), r, vjson, f"{where}.path")
            if p and p.suffix.lower() not in VIDEO_EXTS:
                r.error(vjson, f"{where}.path 格式不支援（可用 {'、'.join(VIDEO_EXTS)}）")
            if "subtitles" in it:
                s = _video_path(vdir, it.get("subtitles"), r, vjson, f"{where}.subtitles")
                if s and s.suffix.lower() != ".vtt":
                    r.error(vjson, f"{where}.subtitles 必須是 .vtt")
        elif kind == "slides":
            _check_slides(vdir, it, r, vjson, where, stats)


def _video_path(vdir: Path, value: Any, r: Report, vjson: Path, where: str) -> Path | None:
    if not _nonempty_str(value):
        r.error(vjson, f"{where} 必填")
        return None
    p = resolve_inside(vdir, value, r.root)
    if p is None:
        r.error(vjson, f"{where} 跑出學習包")
        return None
    if not p.is_file():
        r.error(vjson, f"{where}：找不到 {value}")
        return None
    return p


def _check_slides(vdir: Path, it: dict[str, Any], r: Report, vjson: Path, where: str, stats: dict[str, Any]) -> None:
    spath = _video_path(vdir, it.get("slides", "slides.md"), r, vjson, f"{where}.slides")
    if not spath:
        return
    text = read_text(spath)
    _front, body, err = split_front_matter(text)
    if err:
        r.error(spath, err)
    _meta, slides = parse_slides(text)
    if not slides:
        r.error(spath, "沒有任何投影片")
        return
    stats["slides"] += len(slides)
    check_markdown(spath, body, r)
    for s in slides:
        if not s.narration:
            r.warn(spath, f"第 {s.index} 頁沒有旁白")
        elif re.search(r"\$|\\[a-zA-Z]|\*\*|https?://|!\[", s.narration):
            r.warn(spath, f"第 {s.index} 頁的旁白有 LaTeX、Markdown 或網址（旁白要寫成唸得出來的文字）")
    tname = it.get("timing", "timing.json")
    tpath = resolve_inside(vdir, tname, r.root) if _nonempty_str(tname) else None
    if tpath is None or not tpath.is_file():
        r.warn(vjson, f"{where}：沒有 {tname}（App 會改用系統語音朗讀旁白）")
        return
    try:
        timing = json.loads(read_text(tpath))
    except (ValueError, UnicodeDecodeError) as e:
        r.error(tpath, f"不是合法的 JSON：{e}")
        return
    tslides = timing.get("slides") if isinstance(timing, dict) else None
    if not isinstance(tslides, list):
        r.error(tpath, "slides 必須是陣列")
        return
    if len(tslides) != len(slides):
        r.error(tpath, f"timing 有 {len(tslides)} 頁，投影片有 {len(slides)} 頁（請重新執行 tts.py）")
    for i, t in enumerate(tslides, 1):
        if not isinstance(t, dict) or not _is_num(t.get("duration")) or t["duration"] <= 0:
            r.error(tpath, f"第 {i} 頁的 duration 必須是正數")
            continue
        stats["audioSeconds"] += float(t["duration"])
        audio = t.get("audio")
        if audio is None:
            continue
        ap = resolve_inside(tpath.parent, audio, r.root) if isinstance(audio, str) else None
        if ap is None or not ap.is_file():
            r.error(tpath, f"第 {i} 頁的音檔找不到：{audio}")
        elif ap.suffix.lower() not in AUDIO_EXTS:
            r.error(tpath, f"第 {i} 頁的音檔格式不支援：{audio}")


def check_layout(root: Path, pack: dict[str, Any], r: Report) -> None:
    """學習包裡有沒有 pack.json 沒列出的東西。"""
    chapters = [c for c in pack.get("chapters") or [] if isinstance(c, dict) and isinstance(c.get("id"), str)]
    allowed_root = {"pack.json", "cover.md", "guidance.md", "credits.md", "images", "overview"} | {c["id"] for c in chapters}
    for p in root.iterdir():
        if p.name.startswith("."):
            r.warn(p, "隱藏檔不應放進學習包")
        elif p.name == "work":
            r.warn(p, "工作資料夾 work/ 不應放在學習包裡")
        elif p.name not in allowed_root:
            r.warn(p, "pack.json 沒有列出這個項目")
    lecture_items = {"lecture.md", "images", "video"}
    for c in chapters:
        cdir = root / c["id"]
        if not cdir.is_dir():
            continue
        secs = {s["id"] for s in c.get("sections") or [] if isinstance(s, dict) and isinstance(s.get("id"), str)}
        for p in cdir.iterdir():
            if p.name == "intro" and isinstance(c.get("intro"), dict):
                continue
            if p.name not in secs:
                r.warn(p, "pack.json 沒有列出這個項目" + ("（有 intro/ 資料夾，但 pack.json 沒有 intro）" if p.name == "intro" else ""))
        for s in c.get("sections") or []:
            if not isinstance(s, dict) or not isinstance(s.get("id"), str):
                continue
            sdir = cdir / s["id"]
            if not sdir.is_dir():
                continue
            listed = set(s.get("problems") or [])
            for p in sdir.iterdir():
                if p.name not in lecture_items | {"problems"}:
                    r.warn(p, "lecture 資料夾裡不應有這個項目")
            pdir = sdir / "problems"
            if pdir.is_dir():
                for p in pdir.iterdir():
                    if p.name not in listed:
                        r.warn(p, "pack.json 的 problems 沒有列出這一題")


def validate(path: Path) -> Report:
    root = path.resolve()
    r = Report(root=root)
    stats: dict[str, Any] = {"chapters": 0, "sections": 0, "lectures": 0, "problems": 0, "verified": 0, "videos": 0, "slides": 0, "audioSeconds": 0.0, "bytes": 0}
    r.stats = stats
    pj = root / "pack.json"
    if not pj.is_file():
        r.error("pack.json", "找不到 pack.json")
        return r
    try:
        pack = json.loads(read_text(pj))
    except (ValueError, UnicodeDecodeError) as e:
        r.error("pack.json", f"不是合法的 JSON：{e}")
        return r
    if not isinstance(pack, dict):
        r.error("pack.json", "最外層必須是物件")
        return r
    check_pack_json(pack, r)
    check_project_files(root, pack, r)
    lang = str(pack.get("language") or "zh-TW")

    any_problems = any(
        isinstance(s, dict) and s.get("problems")
        for c in pack.get("chapters") or [] if isinstance(c, dict)
        for s in c.get("sections") or []
    )
    for lec in iter_lectures(root, pack):
        stats["lectures"] += 1
        if lec.kind == "section":
            stats["sections"] += 1
        check_lecture(lec, lang, r)
        check_video(lec, r, stats)
        if lec.kind != "section":
            continue
        n = len(lec.problems)
        if any_problems:
            if n == 0:
                r.warn(lec.dir, "這一節沒有經典題目（其他節有）")
            elif not 4 <= n <= 10:
                r.warn(lec.dir, f"這一節有 {n} 題，建議 4～10 題")
        for pid in lec.problems:
            stats["problems"] += 1
            if check_problem(lec.dir / "problems" / pid, r):
                stats["verified"] += 1
    stats["chapters"] = len([c for c in pack.get("chapters") or [] if isinstance(c, dict)])
    check_layout(root, pack, r)

    total = sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
    stats["bytes"] = total
    if total > MAX_PACK_BYTES:
        r.warn(".", f"學習包有 {total / 1024 / 1024:.0f} MB，超過 500 MB")
    return r


def print_report(r: Report) -> None:
    s = r.stats
    print(f"學習包：{r.root}")
    print(
        f"  {s.get('chapters', 0)} 章、{s.get('sections', 0)} 節、{s.get('lectures', 0)} 個 lecture、"
        f"{s.get('problems', 0)} 題（已驗證 {s.get('verified', 0)}）、{s.get('videos', 0)} 支影片"
        f"（投影片 {s.get('slides', 0)} 頁、語音 {s.get('audioSeconds', 0) / 60:.1f} 分鐘）、{s.get('bytes', 0) / 1024 / 1024:.1f} MB"
    )
    for title, items in (("錯誤", r.errors), ("警告", r.warnings)):
        if not items:
            continue
        print(f"\n{title}（{len(items)}）")
        for i in items:
            print(f"  {i.path}：{i.message}")
    print()
    print("✓ 沒有錯誤，可以打包。" if r.ok else f"✗ 有 {len(r.errors)} 個錯誤，請修正後再檢查。")


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pack", type=Path)
    ap.add_argument("--json", action="store_true", help="輸出 JSON")
    args = ap.parse_args()
    report = validate(find_pack_root(args.pack))
    if args.json:
        print(json.dumps({
            "ok": report.ok,
            "errors": [i.__dict__ for i in report.errors],
            "warnings": [i.__dict__ for i in report.warnings],
            "stats": report.stats,
        }, ensure_ascii=False, indent=2))
    else:
        print_report(report)
    sys.exit(0 if report.ok else 1)


if __name__ == "__main__":
    main()
