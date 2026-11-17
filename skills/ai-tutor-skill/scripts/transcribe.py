"""影片或音訊轉逐字稿。

用法：
  python transcribe.py <影片或音訊> --engine local [--model small] [--language zh-TW]
  python transcribe.py <檔案> --engine openai-compatible --base-url https://api.openai.com/v1 --api-key-env OPENAI_API_KEY [--model whisper-1]
  python transcribe.py <檔案> --engine openrouter --model <能聽音訊的模型>

輸出：<out>.srt、<out>.vtt、<out>.txt（每 30 秒一段，段首標時間；--out 預設為來源檔名）。

- local：本機 faster-whisper（pip install faster-whisper），免費，第一次會下載模型。時間戳記精準。
- openai-compatible：任何提供 /audio/transcriptions 的服務；需要 ffmpeg 切割音訊。時間戳記精準。
- openrouter：用能聽音訊的聊天模型轉錄；需要 ffmpeg；時間戳記只到每段（約 2 分鐘），不適合用來切割影片。
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import api_key, audio_duration, die, http_post_json, http_post_multipart, setup_console, which  # noqa: E402
from _subtitles import Cue, cues_to_text, format_srt, format_vtt  # noqa: E402

OPENROUTER_URL = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")


def whisper_lang(language: str) -> str:
    return language.split("-")[0].lower()


def initial_prompt(language: str) -> str | None:
    lang = language.lower()
    if lang in ("zh-tw", "zh-hant", "zh-hk"):
        return "以下是繁體中文的課程內容。"
    if lang in ("zh-cn", "zh-hans"):
        return "以下是简体中文的课程内容。"
    return None


def chunk_audio(src: Path, seconds: int, tmp: Path) -> list[Path]:
    if not which("ffmpeg"):
        die("這個引擎需要 ffmpeg 切割音訊")
    pattern = tmp / "chunk_%03d.mp3"
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k",
         "-f", "segment", "-segment_time", str(seconds), "-reset_timestamps", "1", str(pattern)],
        check=True,
    )
    return sorted(tmp.glob("chunk_*.mp3"))


def run_local(src: Path, model_name: str, language: str) -> list[Cue]:
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        die("本機轉錄需要 faster-whisper：pip install faster-whisper")
    print(f"  載入 Whisper 模型 {model_name}（第一次會下載）…", flush=True)
    model = WhisperModel(model_name, device="auto", compute_type="int8")
    segments, _info = model.transcribe(str(src), language=whisper_lang(language), vad_filter=True, initial_prompt=initial_prompt(language))
    cues = []
    for seg in segments:
        cues.append(Cue(seg.start, seg.end, seg.text.strip()))
        print(f"\r  已轉錄到 {int(seg.end) // 60}:{int(seg.end) % 60:02d}", end="", flush=True)
    print()
    return cues


def run_openai_compatible(src: Path, base_url: str, model: str, key: str, language: str) -> list[Cue]:
    cues: list[Cue] = []
    with tempfile.TemporaryDirectory() as td:
        offset = 0.0
        for i, chunk in enumerate(chunk_audio(src, 600, Path(td)), 1):
            print(f"  第 {i} 段…", flush=True)
            fields = {"model": model, "response_format": "verbose_json", "language": whisper_lang(language)}
            if initial_prompt(language):
                fields["prompt"] = initial_prompt(language)
            raw = http_post_multipart(f"{base_url.rstrip('/')}/audio/transcriptions", fields, {"file": (chunk.name, chunk.read_bytes(), "audio/mpeg")}, key)
            data = json.loads(raw.decode("utf-8"))
            dur = audio_duration(chunk)
            segs = data.get("segments") or []
            if segs:
                cues += [Cue(offset + s["start"], offset + s["end"], s["text"].strip()) for s in segs if s.get("text", "").strip()]
            elif data.get("text"):
                cues.append(Cue(offset, offset + dur, data["text"].strip()))
            offset += dur
    return cues


def run_openrouter(src: Path, model: str, key: str, language: str) -> list[Cue]:
    instruction = (
        "Transcribe this audio verbatim in its original language. "
        + ("Use Traditional Chinese characters. " if language.lower() in ("zh-tw", "zh-hant", "zh-hk") else "")
        + "Output only the transcript text, without timestamps or commentary."
    )
    cues: list[Cue] = []
    with tempfile.TemporaryDirectory() as td:
        offset = 0.0
        for i, chunk in enumerate(chunk_audio(src, 120, Path(td)), 1):
            print(f"  第 {i} 段…", flush=True)
            b64 = base64.b64encode(chunk.read_bytes()).decode("ascii")
            payload = {
                "model": model,
                "messages": [{"role": "user", "content": [
                    {"type": "text", "text": instruction},
                    {"type": "input_audio", "input_audio": {"data": b64, "format": "mp3"}},
                ]}],
            }
            data = http_post_json(f"{OPENROUTER_URL}/chat/completions", payload, key)
            text = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            dur = audio_duration(chunk)
            if str(text).strip():
                cues.append(Cue(offset, offset + dur, str(text).strip()))
            offset += dur
    return cues


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("source", type=Path)
    ap.add_argument("--engine", choices=["local", "openai-compatible", "openrouter"], default="local")
    ap.add_argument("--model", help="local 預設 small；openai-compatible 預設 whisper-1；openrouter 必填")
    ap.add_argument("--language", default="zh-TW")
    ap.add_argument("--base-url")
    ap.add_argument("--api-key-env")
    ap.add_argument("--out", type=Path, help="輸出檔名（不含副檔名）")
    args = ap.parse_args()
    src: Path = args.source
    if not src.is_file():
        die(f"找不到檔案：{src}")
    if args.engine == "local":
        cues = run_local(src, args.model or "small", args.language)
    elif args.engine == "openai-compatible":
        if not args.base_url:
            die("openai-compatible 需要 --base-url")
        key = api_key(args.api_key_env) if args.api_key_env else ""
        cues = run_openai_compatible(src, args.base_url, args.model or "whisper-1", key, args.language)
    else:
        if not args.model:
            die("openrouter 需要 --model（能聽音訊的模型）")
        cues = run_openrouter(src, args.model, api_key("OPENROUTER_API_KEY"), args.language)
    if not cues:
        die("沒有轉錄出任何文字")
    base = args.out or src.with_suffix("")
    base.parent.mkdir(parents=True, exist_ok=True)
    Path(f"{base}.srt").write_text(format_srt(cues), encoding="utf-8")
    Path(f"{base}.vtt").write_text(format_vtt(cues), encoding="utf-8")
    Path(f"{base}.txt").write_text(cues_to_text(cues), encoding="utf-8")
    print(f"✓ {len(cues)} 則 → {base}.srt／.vtt／.txt")


if __name__ == "__main__":
    main()
