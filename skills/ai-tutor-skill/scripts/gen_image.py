"""選配：用 OpenRouter 的產圖模型產生插圖（需要使用者同意與 OPENROUTER_API_KEY）。

用法：
  python gen_image.py --prompt "<英文描述>" --out pack/ch01/s01/images/heart.png [--ref 參考圖.png] [--model <模型>] [--max-size 1600]

產圖 prompt 用英文，要求乾淨的教科書插圖風格、白底、圖中不要有任何文字；需要標註時另外用 SVG 疊上文字。
"""
from __future__ import annotations

import argparse
import base64
import io
import mimetypes
import os
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import ApiError, api_key, die, http_post_json, setup_console  # noqa: E402

OPENROUTER_URL = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")
DEFAULT_MODEL = "bytedance-seed/seedream-5-0-flash"
STYLE_SUFFIX = " Clean educational textbook illustration, white background, no text, no letters, no labels."


def data_url(path: Path) -> str:
    ctype = mimetypes.guess_type(path.name)[0] or "image/png"
    return f"data:{ctype};base64,{base64.b64encode(path.read_bytes()).decode('ascii')}"


def generate(prompt: str, model: str, key: str, refs: list[Path]) -> bytes:
    content: list[dict] | str = prompt
    if refs:
        content = [{"type": "text", "text": prompt}] + [{"type": "image_url", "image_url": {"url": data_url(r)}} for r in refs]
    data = http_post_json(f"{OPENROUTER_URL}/chat/completions", {
        "model": model,
        "messages": [{"role": "user", "content": content}],
        "modalities": ["image", "text"],
    }, key)
    msg = ((data.get("choices") or [{}])[0].get("message") or {})
    images = msg.get("images") or []
    url = ((images[0] if images else {}).get("image_url") or {}).get("url")
    if not url:
        raise ApiError(f"模型沒有回傳圖片{'：' + str(msg.get('content'))[:200] if msg.get('content') else ''}")
    if url.startswith("data:"):
        return base64.b64decode(url.split(",", 1)[1])
    with urllib.request.urlopen(url, timeout=120) as res:
        return res.read()


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--out", type=Path, required=True, help=".png 或 .jpg")
    ap.add_argument("--ref", type=Path, action="append", default=[], help="參考圖（可多張）")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--max-size", type=int, default=1600, help="長邊上限（像素）")
    ap.add_argument("--no-style", action="store_true", help="不要自動加上教科書插圖風格的描述")
    args = ap.parse_args()
    for r in args.ref:
        if not r.is_file():
            die(f"找不到參考圖：{r}")
    prompt = args.prompt + ("" if args.no_style else STYLE_SUFFIX)
    raw = generate(prompt, args.model, api_key("OPENROUTER_API_KEY"), args.ref)
    from PIL import Image

    img = Image.open(io.BytesIO(raw))
    img.thumbnail((args.max_size, args.max_size))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    if args.out.suffix.lower() in (".jpg", ".jpeg"):
        img.convert("RGB").save(args.out, quality=88)
    else:
        img.save(args.out)
    print(f"✓ {args.out}（{img.width}×{img.height}）")


if __name__ == "__main__":
    main()
