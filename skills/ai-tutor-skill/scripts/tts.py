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
    audio_dir = vdir / "audio"
    audio_dir.mkdir(exist_ok=True)
    out_slides = []
    made = reused = 0
    for s in slides:
        h = narration_hash(s.narration, engine, voice, extra)
        prev = old_slides[s.index - 1] if s.index - 1 < len(old_slides) else None
        if not s.narration:
            out_slides.append({"audio": None, "duration": SILENT_SLIDE_SECONDS, "hash": h})
            continue
        if not args.force and prev and prev.get("hash") == h and prev.get("audio") and (vdir / prev["audio"]).is_file():
            out_slides.append(prev)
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
        for stale in audio_dir.glob(f"{s.index:03d}.*"):
            stale.unlink()
        dest = audio_dir / f"{s.index:03d}{ext}"
        dest.write_bytes(data)
        out_slides.append({"audio": f"audio/{dest.name}", "duration": round(audio_duration(dest), 2), "hash": h})
        made += 1

    keep = {Path(t["audio"]).name for t in out_slides if t.get("audio")}
    for f in audio_dir.iterdir():
        if f.is_file() and f.name not in keep:
            f.unlink()
    tts_info = {"engine": engine, "voice": voice}
    if engine != "edge":
        tts_info["model"] = args.model
    write_json(tpath, {"tts": tts_info, "slides": out_slides})
    ensure_video_json(vdir, slides_path.relative_to(vdir).as_posix(), timing_name)
    total = sum(t["duration"] for t in out_slides)
    print(f"✓ {vdir}：{len(slides)} 頁，新產生 {made}、沿用 {reused}，共 {total / 60:.1f} 分鐘")


if __name__ == "__main__":
    main()
