"""把旁白投影片（slides.md）的旁白轉成語音，輸出 audio/NNN.mp3 與 timing.json。

用法：
  python tts.py <lecture 的 video 資料夾> [--engine edge] [--voice zh-TW-HsiaoChenNeural] [--rate +0%]
  python tts.py <video 資料夾> --engine openrouter --model <模型> [--voice alloy]
  python tts.py <video 資料夾> --engine openai-compatible --base-url http://localhost:8880/v1 --model <模型> --voice <聲音>
  python tts.py --list-voices [--lang zh-TW]

旁白沒變的頁面不會重新產生（依 timing.json 的 hash 判斷）；--force 全部重做。
金鑰從環境變數讀取：openrouter 用 OPENROUTER_API_KEY；openai-compatible 用 --api-key-env 指定（本機服務通常不需要）。
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import os
import posixpath
from urllib.parse import unquote
import subprocess
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import (  # noqa: E402
    ApiError,
    api_key,
    audio_duration,
    default_voice,
    die,
    http_post,
    http_post_sse,
    load_json,
    narration_hash,
    parse_slides,
    read_text,
    setup_console,
    which,
    write_json,
)

OPENROUTER_URL = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")
SILENT_SLIDE_SECONDS = 4.0
TTS_SYSTEM_PROMPT = (
    "You are a text-to-speech engine. Read the user's text aloud exactly as written, in its original language, "
    "with a warm, clear teaching voice. Do not add, omit, translate, or comment on anything."
)


# ---------------------------------------------------------------------------
# 引擎
# ---------------------------------------------------------------------------


async def _edge_bytes(text: str, voice: str, rate: str) -> bytes:
    import edge_tts

    com = edge_tts.Communicate(text, voice, rate=rate)
    buf = bytearray()
    async for chunk in com.stream():
        if chunk.get("type") == "audio":
            buf += chunk["data"]
    if not buf:
        raise RuntimeError("Edge TTS 沒有回傳音訊")
    return bytes(buf)


def edge_tts_bytes(text: str, voice: str, rate: str, retries: int = 3) -> bytes:
    last: Exception | None = None
    for _ in range(retries):
        try:
            return asyncio.run(_edge_bytes(text, voice, rate))
        except Exception as e:  # 網路問題時重試
            last = e
    raise RuntimeError(f"Edge TTS 失敗：{last}")


def pcm16_to_wav(pcm: bytes, rate: int = 24000) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return out.getvalue()


def openrouter_tts_bytes(text: str, model: str, voice: str, key: str) -> tuple[bytes, str]:
    """OpenRouter：chat completions 串流音訊（pcm16），回傳 (wav, '.wav')。"""
    payload = {
        "model": model,
        "messages": [{"role": "system", "content": TTS_SYSTEM_PROMPT}, {"role": "user", "content": text}],
        "modalities": ["text", "audio"],
        "audio": {"voice": voice, "format": "pcm16"},
        "stream": True,
    }
    chunks: list[str] = []
    for ev in http_post_sse(f"{OPENROUTER_URL}/chat/completions", payload, key):
        for ch in ev.get("choices") or []:
            audio = (ch.get("delta") or {}).get("audio") or {}
            if audio.get("data"):
                chunks.append(audio["data"])
    if not chunks:
        raise ApiError("模型沒有回傳音訊（請確認模型支援語音輸出）")
    return pcm16_to_wav(base64.b64decode("".join(chunks))), ".wav"


def openai_compatible_tts_bytes(text: str, base_url: str, model: str, voice: str, key: str, fmt: str) -> tuple[bytes, str]:
    body = json.dumps({"model": model, "input": text, "voice": voice, "response_format": fmt}).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    data = http_post(f"{base_url.rstrip('/')}/audio/speech", body, headers)
    if data[:1] in (b"{", b"["):
        raise ApiError(f"服務回傳的不是音訊：{data[:200]!r}")
    return data, f".{fmt}"


def to_mp3_if_possible(data: bytes, ext: str) -> tuple[bytes, str]:
    """wav 用 ffmpeg 轉成 mp3（小很多）；沒有 ffmpeg 就保留 wav。"""
    if ext == ".mp3" or not which("ffmpeg"):
        return data, ext
    try:
        res = subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", ext.lstrip("."), "-i", "pipe:0", "-ac", "1", "-b:a", "64k", "-f", "mp3", "pipe:1"],
            input=data, capture_output=True, check=True,
        )
        return res.stdout, ".mp3"
    except subprocess.CalledProcessError:
        return data, ext


# ---------------------------------------------------------------------------


def list_voices(lang: str | None) -> None:
    import edge_tts

    voices = asyncio.run(edge_tts.list_voices())
    for v in sorted(voices, key=lambda v: v["ShortName"]):
        if lang and not v["Locale"].lower().startswith(lang.lower()):
            continue
        print(f"{v['ShortName']:<36} {v['Gender']:<7} {v['Locale']}")


def find_slides_item(vdir: Path) -> tuple[Path, str]:
    """回傳 (slides.md 路徑, timing 檔名)。"""
    vj = vdir / "video.json"
    if vj.is_file():
        for it in load_json(vj).get("items") or []:
            if it.get("kind") == "slides":
                return vdir / it.get("slides", "slides.md"), it.get("timing", "timing.json")
    return vdir / "slides.md", "timing.json"


def audio_key(timing_dir: str, rel: str) -> str:
    """時間表裡的音檔路徑 → 比較用的鍵。音檔路徑是相對於時間表所在的資料夾（和 App、validate_pack.py 一樣），
    換算成相對於影片資料夾的完整路徑、斜線統一、不分大小寫
    （只比檔名的話，recordings/001.mp3 和 audio/001.mp3、sub/audio/001.mp3 會被當成同一個檔）。
    timing_dir：時間表所在的資料夾，相對於影片資料夾（同一層時是 ""）。"""
    return posixpath.normpath(posixpath.join(timing_dir, decode_audio_path(rel))).lower()


def decode_audio_path(rel: str) -> str:
    """時間表裡的音檔路徑 → 實際的相對路徑：和 App、validate_pack.py 一樣去掉 # 與 ? 後面、%20 這類編碼換回原字元
    （voice%20sample.mp3 和 voice sample.mp3 是同一個檔）。"""
    return unquote(rel.split("#", 1)[0].split("?", 1)[0]).replace("\\", "/")


def timing_dir_of(timing_name: str) -> str:
    """時間表所在的資料夾（相對於影片資料夾）。"""
    return posixpath.dirname(timing_name.replace("\\", "/"))


def audio_used_by_other_decks(vdir: Path, timing_name: str) -> set[str]:
    """同一個影片資料夾裡，別份投影片的 timing 檔用到的音檔（audio_key；這些檔案不能寫入、不能刪）。"""
    names = {"timing.json"}
    vj = vdir / "video.json"
    if vj.is_file():
        for it in load_json(vj).get("items") or []:
            if it.get("kind") == "slides":
                names.add(it.get("timing", "timing.json"))
    used: set[str] = set()
    for name in names - {timing_name}:
        f = vdir / name
        if not f.is_file():
            continue
        try:
            slides = load_json(f).get("slides") or []
        except (OSError, ValueError):
            continue
        base = timing_dir_of(name)
        used |= {audio_key(base, t["audio"]) for t in slides if isinstance(t, dict) and t.get("audio")}
    return used


def ensure_video_json(vdir: Path, slides_name: str, timing_name: str) -> None:
    vj = vdir / "video.json"
    data = load_json(vj) if vj.is_file() else {"items": []}
    items = data.setdefault("items", [])
    if not any(it.get("kind") == "slides" for it in items):
        items.append({"kind": "slides", "slides": slides_name, "timing": timing_name})
        write_json(vj, data)


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video_dir", type=Path, nargs="?")
    ap.add_argument("--engine", choices=["edge", "openrouter", "openai-compatible"], default="edge")
    ap.add_argument("--voice", help="聲音（Edge 預設依學習包語言；OpenRouter 預設 alloy）")
    ap.add_argument("--rate", default="+0%", help="Edge 語速，例如 +10%%、-5%%")
    ap.add_argument("--model", help="openrouter／openai-compatible 的模型")
    ap.add_argument("--base-url", help="openai-compatible 的 API 網址，例如 http://localhost:8880/v1")
    ap.add_argument("--api-key-env", help="openai-compatible 的金鑰環境變數名稱")
    ap.add_argument("--format", default="mp3", help="openai-compatible 的輸出格式（mp3、wav）")
    ap.add_argument("--language", help="學習包語言（決定 Edge 的預設聲音；預設讀 pack.json）")
    ap.add_argument("--force", action="store_true", help="全部重新產生")
    ap.add_argument("--list-voices", action="store_true", help="列出 Edge TTS 的聲音")
    ap.add_argument("--lang", help="搭配 --list-voices 篩選語言，例如 zh-TW")
    args = ap.parse_args()

    if args.list_voices:
        list_voices(args.lang)
        return
    if not args.video_dir:
        die("請指定 video 資料夾")
    vdir: Path = args.video_dir.resolve()
    slides_path, timing_name = find_slides_item(vdir)
    if not slides_path.is_file():
        die(f"找不到 {slides_path}")
    _front, slides = parse_slides(read_text(slides_path))
    if not slides:
        die("slides.md 沒有任何投影片")

    language = args.language
    if not language:
        for parent in vdir.parents:
            if (parent / "pack.json").is_file():
                language = load_json(parent / "pack.json").get("language")
                break
    engine = args.engine
    if engine == "edge":
        voice = args.voice or default_voice(language or "zh-TW")
        key = ""
        extra = args.rate
    elif engine == "openrouter":
        if not args.model:
            die("--engine openrouter 需要 --model（可輸出語音的模型）")
        voice = args.voice or "alloy"
        key = api_key("OPENROUTER_API_KEY")
        extra = args.model
    else:
        if not args.base_url or not args.model or not args.voice:
            die("--engine openai-compatible 需要 --base-url、--model、--voice")
        voice = args.voice
        key = api_key(args.api_key_env, required=True) if args.api_key_env else ""
        extra = f"{args.base_url}|{args.model}|{args.format}"

    tpath = vdir / timing_name
    old = load_json(tpath) if tpath.is_file() else {}
    old_slides = old.get("slides") or []
    # 音檔放在時間表旁邊的 audio/，時間表記錄「audio/檔名」（相對於時間表所在的資料夾，App 也這樣讀）
    tdir = tpath.parent
    tbase = timing_dir_of(timing_name)
    audio_dir = tdir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    # 同一個影片資料夾可能有好幾份投影片共用 audio/：第一份（slides.md）照舊用 001.mp3，
    # 其他份加上投影片名稱（例如 part2-001.mp3），才不會撞名
    prefix = "" if slides_path.name == "slides.md" else f"{slides_path.stem}-"
    # 別份投影片還在用的音檔（例如舊版命名時兩份都叫 001.mp3）：不寫入、不刪。
    # 檔名比較一律不分大小寫（Windows 上 001.MP3 和 001.mp3 是同一個檔）
    protected = audio_used_by_other_decks(vdir, timing_name)
    tts_info = {"engine": engine, "voice": voice}
    if engine != "edge":
        tts_info["model"] = args.model
    old_entries = [t if isinstance(t, dict) else {} for t in old_slides]

    def save_timing(done: list[dict]) -> None:
        """做完的頁用新的、還沒做到的頁沿用上一次的：任何時候中斷，時間表指到的檔案都在、內容也相符。"""
        write_json(tpath, {"tts": tts_info, "slides": done + old_entries[len(done):len(slides)]})

    def key_of(entry: dict | None) -> str | None:
        return audio_key(tbase, entry["audio"]) if entry and entry.get("audio") else None

    def remove_if_unused(entry: dict | None, timing: list[dict]) -> None:
        """只刪 audio/ 底下、這份時間表記錄過的檔案，而且時間表已經不指向它、也不是別份投影片的檔案。
        audio/ 以外的檔案（例如 recordings/ 裡自己錄的旁白）一律不動。"""
        key = key_of(entry)
        if not key or key in protected or any(key_of(t) == key for t in timing):
            return
        f = (tdir / decode_audio_path(entry["audio"])).resolve()
        if f.parent != audio_dir.resolve():
            return
        if f.is_file():
            f.unlink()

    def duration_of(path: Path) -> float:
        try:
            return float(audio_duration(path) or 0)
        except Exception:  # 解不開的音檔
            return 0.0

    out_slides: list[dict] = []
    made = reused = 0
    for s in slides:
        h = narration_hash(s.narration, engine, voice, extra)
        prev = old_entries[s.index - 1] if s.index - 1 < len(old_entries) else None
        if not s.narration:
            out_slides.append({"audio": None, "duration": SILENT_SLIDE_SECONDS, "hash": h})
            continue
        # 沿用上一次的音檔：旁白沒變、檔案還在、重新量得到長度（時間表上寫著正數也要量：檔案可能已經壞了）。
        # 時間表上的長度換成重新量到的值（舊紀錄可能是 0 或不準）
        prev_file = tdir / decode_audio_path(prev["audio"]) if prev and prev.get("audio") else None
        measured = duration_of(prev_file) if prev_file is not None and prev_file.is_file() else 0.0
        if not args.force and prev and prev.get("hash") == h and measured > 0:
            out_slides.append({**prev, "duration": round(measured, 2)})
            reused += 1
            continue
        print(f"  第 {s.index}/{len(slides)} 頁…", flush=True)
        if engine == "edge":
            data, ext = edge_tts_bytes(s.narration, voice, args.rate), ".mp3"
        elif engine == "openrouter":
            data, ext = openrouter_tts_bytes(s.narration, args.model, voice, key)
        else:
            data, ext = openai_compatible_tts_bytes(s.narration, args.base_url, args.model, voice, key, args.format)
        data, ext = to_mp3_if_possible(data, ext)
        # 檔名：一律寫成還沒有人用的名字，不覆寫任何現有的檔案（包括這一頁上一次的音檔、沒登記的自錄旁白、
        # 別份投影片的音檔）；001.mp3 被占用就用 001-2.mp3…
        on_disk = {audio_key(tbase, f"audio/{f.name}") for f in audio_dir.iterdir()}
        in_timing = {k for k in (key_of(t) for t in out_slides + old_entries) if k}
        taken = protected | on_disk | in_timing
        base = f"{prefix}{s.index:03d}"
        dest = audio_dir / f"{base}{ext}"
        n = 2
        while audio_key(tbase, f"audio/{dest.name}") in taken:
            dest = audio_dir / f"{base}-{n}{ext}"
            n += 1
        # 先寫到暫存檔再換上：寫到一半失敗時什麼都不留
        tmp = dest.with_name(dest.name + ".part")
        try:
            tmp.write_bytes(data)
            os.replace(tmp, dest)
        finally:
            if tmp.is_file():
                tmp.unlink()
        duration = duration_of(dest)
        if duration <= 0:
            # 解不開或長度 0 的音檔不採用：刪掉，時間表與原本的音檔都不動
            dest.unlink()
            die(f"第 {s.index} 頁產生的音檔無法讀取（長度 0 秒），請換一個引擎或聲音再試。已完成的頁面都已存好。")
        out_slides.append({"audio": f"audio/{dest.name}", "duration": round(duration, 2), "hash": h})
        made += 1
        # 先更新時間表（指到新檔），再刪這一頁原本的音檔
        save_timing(out_slides)
        remove_if_unused(prev, out_slides + old_entries[len(out_slides) : len(slides)])

    # 清掉「這份投影片上一次 timing.json 記錄過、這次不用了」的檔案（例如頁數變少、這頁改成沒有旁白）；
    # 使用者自錄的旁白、別份投影片用到的音檔都不動（不能只看檔名像不像 001.mp3）
    write_json(tpath, {"tts": tts_info, "slides": out_slides})
    for t in old_entries:
        remove_if_unused(t, out_slides)
    ensure_video_json(vdir, slides_path.relative_to(vdir).as_posix(), timing_name)
    total = sum(t["duration"] for t in out_slides)
    print(f"✓ {vdir}：{len(slides)} 頁，新產生 {made}、沿用 {reused}，共 {total / 60:.1f} 分鐘")


if __name__ == "__main__":
    main()
