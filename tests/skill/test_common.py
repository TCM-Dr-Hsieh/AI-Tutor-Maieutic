"""_common.py 與 _subtitles.py 的純函式。"""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from _common import code_fence_mask, fenced_blocks, find_images, mp3_duration, online_start_style, parse_slides, split_front_matter, text_length, unpaired_display_math
from _subtitles import cues_to_text, format_srt, format_vtt, narration_cues, parse_subtitles, parse_time, slice_cues, split_sentences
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


def test_online_start_style_matches_app():
    """和 App 的 src/pack/onlineVideo.ts 同一套規則（review-round17.test.ts 有相同的網址）。"""
    cases = {
        "https://www.youtube.com/watch?v=abc12345678": "youtube",
        "https://m.youtube.com/watch?v=abc12345678": "youtube",
        "https://youtu.be/abc12345678": "youtube",
        # 第二十一輪：內嵌網址改用一般觀看網址打開（直接打開沒有 Referer，會出現錯誤 153），規則和觀看網址相同
        "https://www.youtube.com/embed/abc12345678?start=30&end=60": "youtube",
        "https://www.youtube-nocookie.com/embed/abc12345678": "youtube",
        "https://www.youtube.com/embed/videoseries?list=PL1": None,
        "https://www.youtube.com/embed/": None,
        "https://www.youtube.com/playlist?list=PL1": None,
        # 第二十二輪：不帶斜線的 /embed?listType=…（官方播放清單格式）也是內嵌網址
        "https://www.youtube.com/embed?listType=playlist&list=PLC77007E23FF423C6": None,
        "https://www.youtube.com/embed?listType=user_uploads&list=SomeUser": None,
        "https://www.youtube.com/embed": None,
        "https://vimeo.com/123456": "vimeo",
        "https://player.vimeo.com/video/1": "vimeo",
        "https://www.bilibili.com/video/BV1xx411c7mD": "bilibili",
        "https://cdn.example.com/v/lecture.mp4": "media",
        "https://cdn.example.com/v/lecture.MP4?sig=1": "media",
        "https://cdn.example.com/a.mp4#intro": None,
        "https://example.com/watch?id=1": None,
        "https://notyoutube.com/watch?v=abc12345678": None,
        "ftp://example.com/a.mp4": None,
        "不是網址": None,
    }
    for url, style in cases.items():
        assert online_start_style(url) == style, url


def test_split_sentences_keeps_abbreviations():
    """第二十一輪：英文縮寫後面的句點不算句尾（和 App 的 splitSentences 同一批案例，見 review-round21.test.ts）。"""
    assert split_sentences("Dr. Lee explains the first rule. Next one.") == ["Dr. Lee explains the first rule.", "Next one."]
    assert split_sentences("Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2). Done.") == [
        "Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2).",
        "Done.",
    ]
    assert split_sentences("Take vitamin C. It helps.") == ["Take vitamin C.", "It helps."]
    assert split_sentences("Hello there. How are you? Fine!") == ["Hello there.", "How are you?", "Fine!"]
    assert split_sentences("第一句。第二句！第三句？Really!? Wait... Then.") == ["第一句。", "第二句！", "第三句？", "Really!?", "Wait...", "Then."]
    assert split_sentences("價格 3.14 元。") == ["價格 3.14 元。"]
    # 第二十二輪：縮寫後面的句點看下一個字（和 review-round22.test.ts 同一批案例）
    assert split_sentences("No. Check the sign.") == ["No.", "Check the sign."]
    assert split_sentences("Bring gloves, masks, etc. Then start.") == ["Bring gloves, masks, etc.", "Then start."]
    assert split_sentences("See No. 5 and Fig. 2 on p. 10. Done.") == ["See No. 5 and Fig. 2 on p. 10.", "Done."]
    assert split_sentences("Use tools, etc. and more. Done.") == ["Use tools, etc. and more.", "Done."]
    assert split_sentences("Apple vs. Microsoft, e.g. Paris, i.e. France. Done.") == ["Apple vs. Microsoft, e.g. Paris, i.e. France.", "Done."]
    assert split_sentences("I live on Main St. It is quiet.") == ["I live on Main St.", "It is quiet."]
    # 第二十三輪：句尾標點後面的右引號、右括號算在同一句（和 review-round23.test.ts 同一批案例）
    assert split_sentences("She said, “Stop.” Then we left.") == ["She said, “Stop.”", "Then we left."]
    assert split_sentences('He said "Go." Then left.') == ['He said "Go."', "Then left."]
    assert split_sentences("老師說：「先看題目。」再試一次。") == ["老師說：「先看題目。」", "再試一次。"]
    assert split_sentences("他說：「好！」『真的？』（對。）然後走了。") == ["他說：「好！」", "『真的？』", "（對。）", "然後走了。"]
    assert split_sentences("(See above.) Next one.") == ["(See above.)", "Next one."]
    # 第二十四輪：連續的句尾標點是一個句尾（和 review-round24.test.ts 同一批案例）
    assert split_sentences("她問：「真的嗎？！」") == ["她問：「真的嗎？！」"]
    assert split_sentences("她問：「真的嗎？！」他說：「對。」") == ["她問：「真的嗎？！」", "他說：「對。」"]
    assert split_sentences("Really?! Yes!! OK.") == ["Really?!", "Yes!!", "OK."]
    assert split_sentences("等一下。。然後呢？？") == ["等一下。。", "然後呢？？"]
    # 第二十五輪：句尾標點後面緊接的省略號算同一個句尾（和 review-round25.test.ts 同一批案例）
    assert split_sentences("Wait!... Check the sign.") == ["Wait!...", "Check the sign."]
    assert split_sentences("等一下！...再看一次。") == ["等一下！...", "再看一次。"]
    assert split_sentences("等一下！……再看一次。") == ["等一下！……", "再看一次。"]
    assert split_sentences("Really?... Yes.") == ["Really?...", "Yes."]
    assert [c.text for c in narration_cues("等一下！...", 0, 3)] == ["等一下！..."]
    # 合成影片的字幕：最後一段不會只有標點
    assert [c.text for c in narration_cues("她問：「真的嗎？！」", 0, 3)] == ["她問：「真的嗎？！」"]


def test_youtube_video_ids_must_be_11_chars():
    """第二十四輪：影片 ID 必須 11 碼（和 review-round24.test.ts 同一批案例）。"""
    from _common import bad_youtube_video_ids, online_start_style, unplayable_youtube_embed, youtube_embed_following

    short, good = "M7lc1UVf-V", "qlzSMFWs0xQ"
    url = f"https://www.youtube.com/embed?playlist={short},{good}"
    assert youtube_embed_following(url) == []
    assert bad_youtube_video_ids(url) == [short]
    assert online_start_style(url) == "youtube"
    assert youtube_embed_following(f"https://www.youtube.com/embed/{short}?playlist={good}") == []
    assert online_start_style(f"https://www.youtube.com/embed/{short}?list=PL1") is None
    assert unplayable_youtube_embed(f"https://www.youtube.com/embed/{short}")
    assert bad_youtube_video_ids(f"https://www.youtube.com/watch?v={short}") == [short]
    assert bad_youtube_video_ids(f"https://youtu.be/{short}?t=5") == [short]
    assert bad_youtube_video_ids(f"https://www.youtube.com/watch?v={good}") == []
    assert bad_youtube_video_ids("https://www.youtube.com/playlist?list=PL1") == []
    assert bad_youtube_video_ids("https://vimeo.com/123") == []


def test_youtube_single_video_only():
    """第二十五輪：只有單支影片的網址能帶起點；空白的 ID 也不合格（和 review-round25.test.ts 同一批案例）。"""
    from _common import EMPTY_VIDEO_ID, bad_youtube_video_ids, online_start_style

    good = "qlzSMFWs0xQ"
    for url in ("https://www.youtube.com/watch?v=", "https://www.youtube.com/watch", "https://youtu.be/"):
        assert online_start_style(url) is None, url
        assert bad_youtube_video_ids(url) == [EMPTY_VIDEO_ID], url
    # 第二十七輪：Shorts 實測加 t 會跳到起點，改算單支影片（見 test_youtube_shorts_is_single_video），從這裡移除
    for url in ("https://www.youtube.com/@SomeChannel", "https://www.youtube.com/"):
        assert online_start_style(url) is None, url
        assert bad_youtube_video_ids(url) == [], url
    assert online_start_style(f"https://www.youtube.com/watch?v={good}") == "youtube"
    assert online_start_style(f"https://youtu.be/{good}") == "youtube"
    assert online_start_style(f"https://m.youtube.com/watch?v={good}&list=PL1") == "youtube"


def test_youtube_shorts_is_single_video():
    """第二十七輪：短片 /shorts/<ID> 加 t 會跳到起點（瀏覽器實測），和 /live/ 一樣算單支影片（和 review-round27.test.ts 同一批案例）。"""
    from _common import EMPTY_VIDEO_ID, bad_youtube_video_ids, online_start_style

    good = "iGbiFtk2CUw"
    assert online_start_style(f"https://www.youtube.com/shorts/{good}") == "youtube"
    assert online_start_style(f"https://m.youtube.com/shorts/{good}?feature=share") == "youtube"
    assert bad_youtube_video_ids(f"https://www.youtube.com/shorts/{good}") == []
    for url, bad in (
        # 第二十八輪：後面沒有 ID 的 /shorts、/shorts/ 是 YouTube 的入口頁，不算 ID 空白（見 test_youtube_entry_pages_are_not_missing_ids）
        ("https://www.youtube.com/shorts/iGbiFtk2CU", "iGbiFtk2CU"),
    ):
        assert online_start_style(url) is None, url
        assert bad_youtube_video_ids(url) == [bad], url
    assert online_start_style("https://www.youtube.com/@SomeChannel/shorts") is None
    assert bad_youtube_video_ids("https://www.youtube.com/@SomeChannel/shorts") == []


def test_youtube_entry_pages_are_not_missing_ids():
    """第二十八輪：/shorts、/live 後面沒有 ID 是 YouTube 的入口頁：不警告 ID 空白，但不能帶起點（和 review-round28.test.ts 同一批案例）。"""
    from _common import EMPTY_VIDEO_ID, bad_youtube_video_ids, online_start_style

    for url in ("https://www.youtube.com/shorts/", "https://www.youtube.com/shorts", "https://www.youtube.com/live/", "https://www.youtube.com/live"):
        assert online_start_style(url) is None, url
        assert bad_youtube_video_ids(url) == [], url
    # 真的貼漏的網址照舊警告
    assert bad_youtube_video_ids("https://www.youtube.com/watch?v=") == [EMPTY_VIDEO_ID]
    assert bad_youtube_video_ids("https://youtu.be/") == [EMPTY_VIDEO_ID]
    assert bad_youtube_video_ids("https://www.youtube.com/shorts/iGbiFtk2CU") == ["iGbiFtk2CU"]


def test_youtube_live_replay_is_single_video():
    """第二十六輪：直播回放 /live/<ID> 和觀看網址一樣能帶起點（和 review-round26.test.ts 同一批案例）。"""
    from _common import EMPTY_VIDEO_ID, bad_youtube_video_ids, online_start_style

    good = "M7lc1UVf-VE"
    assert online_start_style(f"https://www.youtube.com/live/{good}") == "youtube"
    assert online_start_style(f"https://m.youtube.com/live/{good}?si=abc") == "youtube"
    assert bad_youtube_video_ids(f"https://www.youtube.com/live/{good}") == []
    for url, bad in (
        # 第二十八輪：後面沒有 ID 的 /live、/live/ 是 YouTube 的入口頁，不算 ID 空白（見 test_youtube_entry_pages_are_not_missing_ids）
        ("https://www.youtube.com/live/M7lc1UVf-V", "M7lc1UVf-V"),
    ):
        assert online_start_style(url) is None, url
        assert bad_youtube_video_ids(url) == [bad], url
    assert online_start_style("https://www.youtube.com/@SomeChannel/live") is None
    assert bad_youtube_video_ids("https://www.youtube.com/@SomeChannel/live") == []


def test_youtube_embed_following():
    """第二十三輪：內嵌網址的 playlist 參數（和 review-round23.test.ts 同一批案例）。"""
    from _common import online_start_style, youtube_embed_following

    assert youtube_embed_following("https://www.youtube.com/embed/AAAAAAAAAAA?playlist=BBBBBBBBBBB,CCCCCCCCCCC,AAAAAAAAAAA,BBBBBBBBBBB&start=6") == ["BBBBBBBBBBB", "CCCCCCCCCCC"]
    assert youtube_embed_following("https://www.youtube.com/embed?playlist=AAAAAAAAAAA,BBBBBBBBBBB") == ["BBBBBBBBBBB"]
    assert online_start_style("https://www.youtube.com/embed?playlist=AAAAAAAAAAA,BBBBBBBBBBB") == "youtube"
    assert youtube_embed_following("https://www.youtube.com/embed/AAAAAAAAAAA?loop=1&playlist=AAAAAAAAAAA") == []
    assert youtube_embed_following("https://www.youtube.com/embed/AAAAAAAAAAA?playlist=BBBBBBBBBBB,%3Cx%3E,,CCCCCCCCCCC") == ["BBBBBBBBBBB", "CCCCCCCCCCC"]
    assert youtube_embed_following("https://www.youtube.com/watch?v=AAAAAAAAAAA&playlist=BBBBBBBBBBB") == []
    # 合成影片的字幕（narration_cues）用同一套斷句
    assert [c.text for c in narration_cues("Dr. Lee explains. Next.", 0, 4)] == ["Dr. Lee explains.", "Next."]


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
