"""_common.py 與 _subtitles.py 的純函式。"""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from _common import code_fence_mask, fenced_blocks, find_images, mp3_duration, parse_slides, split_front_matter, text_length, unpaired_display_math
from _subtitles import cues_to_text, format_srt, format_vtt, narration_cues, parse_subtitles, parse_time, slice_cues
from conftest import SLIDES, needs_ffmpeg


def test_front_matter():
    front, body, err = split_front_matter("---\ntitle: 標題\nobjectives:\n  - a\n---\n\n內容\n")
    assert err is None and front == {"title": "標題", "objectives": ["a"]} and body.strip() == "內容"
    assert split_front_matter("沒有 front matter")[0] is None
    assert split_front_matter("---\n[壞\n---\nx")[2]


def test_parse_slides_skips_directives_and_fenced_separators():
    front, slides = parse_slides(SLIDES)
    assert front["marp"] is True
    assert len(slides) == 2
    assert slides[0].narration == "大家好，這一節我們要學習第一個觀念。"
    assert "_class" not in slides[0].narration
    assert "不是分頁" in slides[1].markdown
    assert slides[1].narration == "接著說明第二個重點。"


def test_markdown_helpers():
    text = "![a](images/x.png)\n```\n![b](no.png)\n$$\n```\n$$\nx\n$$\n`$$` ![c](<images/y z.png> \"t\")"
    assert find_images(text) == [("a", "images/x.png"), ("c", "images/y z.png")]
    # 參照式圖片：定義在同一行或下一行；程式碼區塊裡的不算；沒有定義的略過
    ref = "![示意圖][fig]\n![流程][]\n![logo]\n![沒有][nope]\n\n[fig]: images/b.png\n[流程]:\n   <images/c d.png>\n[LOGO]: https://example.com/x.png"
    assert find_images(ref) == [("示意圖", "images/b.png"), ("流程", "images/c d.png"), ("logo", "https://example.com/x.png")]
    # 引文（>）裡的定義一樣有效，網址寫在下一行也可以
    quoted = "> ![示意圖][fig]\n>\n> [fig]: images/a.png\n\n![流程][flow]\n\n> > [flow]:\n> >   <images/b c.png>"
    assert find_images(quoted) == [("示意圖", "images/a.png"), ("流程", "images/b c.png")]
    assert unpaired_display_math(text) == 0


def test_code_fence_inside_blockquote():
    """引文裡的程式碼範例（> ```）不算教材圖；引文結束時區塊跟著結束；最外層程式碼裡的「> ```」只是內容。"""
    example = "> 寫法：\n> ```markdown\n> ![圖][ex]\n> [ex]: https://example.com/x.png\n> ![行內](https://example.com/y.png)\n> ```\n\n![真的圖](images/a.png)"
    assert find_images(example) == [("真的圖", "images/a.png")]
    assert code_fence_mask(example.split("\n"))[1] is False
    ended = ["> ```", "> ![範例](https://example.com/x.png)", "", "![真的圖](images/b.png)"]
    assert code_fence_mask(ended) == ([True, True, False, False], False)
    outer = ["```", "> ```", "![範例](https://example.com/x.png)", "```", "![真的圖](images/c.png)"]
    assert code_fence_mask(outer) == ([True, True, True, True, False], False)
    assert find_images("\n".join(outer)) == [("真的圖", "images/c.png")]
    # 每一層 > 前面可以有 0～3 個空白：「>  > ```」也是第二層引文裡的程式碼範例
    nested = [">  > ```markdown", ">  > ![範例](https://example.com/x.png)", ">  > ```", "", "![真的圖](images/d.png)"]
    assert code_fence_mask(nested) == ([True, True, True, False, False], False)
    assert find_images("\n".join(nested)) == [("真的圖", "images/d.png")]
    assert find_images("![圖][fig]\n\n>  >   [fig]: images/e.png") == [("圖", "images/e.png")]
    # 第十一輪：改用 markdown-it-py（和 App 一致）。引文裡四格縮排的是縮排程式碼，``` 只是範例文字
    indented = [">     ```", ">     ![範例](https://example.com/x.png)", "", "![真的圖](images/f.png)"]
    assert code_fence_mask(indented) == ([True, True, False, False], False)
    assert find_images("\n".join(indented)) == [("真的圖", "images/f.png")]
    # 列表裡縮排的 ``` 區塊照樣認得出來
    listed = ["1. 步驟一", "", "    ```smiles", "    CCO", "    ```"]
    assert code_fence_mask(listed) == ([False, False, True, True, True], False)
    assert fenced_blocks(listed) == [("smiles", 4, ["CCO"])]
    # 真的沒關閉
    assert code_fence_mask(["文字", "```", "沒有結束"])[1] is True
    # 第十二輪：縮排四格的 ``` 是內容，不是結尾
    assert code_fence_mask(["```", "程式碼", "    ```"])[1] is True


def test_display_math_matches_app():
    """$$ 成對用和 App 相同的數學外掛判斷：跨行的行內程式碼裡的不算；公式區塊的結尾縮排也算成對。"""
    assert unpaired_display_math("範例：`a\n$$ b` 結束") == 0
    assert unpaired_display_math("價格 $$ 而已") == 1
    assert unpaired_display_math("$$\n\nx\n    $$\n") == 0
    assert unpaired_display_math("行內 $$x$$ 公式") == 0
    # 第十三輪：用跳脫字元寫的字面 $$ 不算
    assert unpaired_display_math("字面上的 \\$\\$ 符號") == 0


def test_text_length_counts_cjk_and_words():
    assert text_length("## 標題\n\n中文字 abc def", "zh-TW") == 5 + 2
    assert text_length("Hello brave new world", "en") == 4


def test_parse_time_formats():
    assert parse_time("01:02:03.5") == 3723.5
    assert parse_time("02:03") == 123
    assert parse_time("00:00:01,250") == 1.25
    assert parse_time(12) == 12.0
    assert parse_time("7.5") == 7.5
    with pytest.raises(ValueError):
        parse_time("abc")


def test_parse_srt_and_vtt_roundtrip():
    srt = "1\n00:00:01,000 --> 00:00:03,500\n<i>第一句</i>\n\n2\n00:00:04,000 --> 00:00:06,000\n第二句\n第二行\n"
    cues = parse_subtitles(srt)
    assert [(c.start, c.end, c.text) for c in cues] == [(1.0, 3.5, "第一句"), (4.0, 6.0, "第二句 第二行")]
    again = parse_subtitles(format_vtt(cues))
    assert [(c.start, c.end, c.text) for c in again] == [(c.start, c.end, c.text) for c in cues]
    assert "00:00:01,000 --> 00:00:03,500" in format_srt(cues)


def test_youtube_rolling_captions_are_deduplicated():
    vtt = (
        "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n今天我們\n\n"
        "00:00:02.000 --> 00:00:04.000\n今天我們 來談貧血\n\n"
        "00:00:04.000 --> 00:00:04.500\n今天我們 來談貧血\n"
    )
    cues = parse_subtitles(vtt)
    assert [c.text for c in cues] == ["今天我們", "來談貧血"]
    assert cues[-1].end == 4.5


def test_slice_and_text():
    cues = parse_subtitles("1\n00:00:00,000 --> 00:00:10,000\nA\n\n2\n00:00:10,000 --> 00:00:40,000\nB\n\n3\n00:00:40,000 --> 00:00:50,000\nC\n")
    part = slice_cues(cues, 5, 45)
    assert [(c.start, c.end, c.text) for c in part] == [(0, 5, "A"), (5, 35, "B"), (35, 40, "C")]
    txt = cues_to_text(cues, every=30)
    assert txt.splitlines()[0].startswith("[00:00:00] A B")


def test_narration_cues_cover_duration():
    cues = narration_cues("第一句話。第二句比較長一點的話！第三句？", 10.0, 6.0)
    assert len(cues) == 3
    assert cues[0].start == 10.0 and abs(cues[-1].end - 16.0) < 1e-9


@needs_ffmpeg
def test_mp3_duration_matches_ffprobe(tmp_path: Path):
    out = tmp_path / "tone.mp3"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2.5",
                    "-ac", "1", "-b:a", "48k", "-ar", "24000", str(out)], check=True)
    probe = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(out)],
                                 capture_output=True, text=True, check=True).stdout)
    assert abs(mp3_duration(out.read_bytes()) - probe) < 0.1
