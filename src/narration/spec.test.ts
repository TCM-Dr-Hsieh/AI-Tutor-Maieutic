/**
 * 動畫旁白的格式（SPEC §11.6）：關鍵詞、檢查、角色的聲音
 */
import { describe, expect, it } from "vitest";
import { assignVoices, hasNarration, parseAnchors, parseNarration } from "./spec";

const anim = { animation: { duration: 6 } };

describe("關鍵詞", () => {
  it("{詞@秒} → 唸的文字去掉大括號，記下詞、時間與位置", () => {
    expect(parseAnchors("球到了{最高點@2.5}的時候，{速度@3}是零")).toEqual({
      display: "球到了最高點的時候，速度是零",
      anchors: [
        { word: "最高點", time: 2.5, index: 3 },
        { word: "速度", time: 3, index: 10 },
      ],
    });
    expect(parseAnchors("沒有關鍵詞")).toEqual({ display: "沒有關鍵詞", anchors: [] });
  });
});

describe("檢查旁白", () => {
  it("合格的：照 at 排序，角色預設是旁白", () => {
    const r = parseNarration({ ...anim, narration: [{ at: 3, text: "然後掉下來", speaker: "老師" }, { at: 0, text: "球往上拋，到{最高點@1.5}" }] }, 6);
    expect(r.errors).toEqual([]);
    expect(r.lines.map((l) => [l.at, l.display, l.speaker])).toEqual([
      [0, "球往上拋，到最高點", ""],
      [3, "然後掉下來", "老師"],
    ]);
    expect(hasNarration({ narration: [] })).toBe(false);
    expect(hasNarration({ narration: [{}] })).toBe(true);
  });

  it("不合格：沒有動畫、時間超出、文字太長、關鍵詞倒退或超出、句子或角色太多、大括號亂用", () => {
    const errs = (narration: unknown, extra: Record<string, unknown> = anim) => parseNarration({ ...extra, narration }, 6).errors.join("\n");
    expect(errs([{ at: 0, text: "好" }], {})).toMatch(/只能用在動畫/);
    expect(errs({})).toMatch(/要是陣列/);
    expect(errs([{ at: 7, text: "好" }])).toMatch(/要在一輪（0～6 秒）之內/);
    expect(errs([{ at: "1", text: "好" }])).toMatch(/at 要是秒數/);
    expect(errs([{ at: 0, text: "字".repeat(81) }])).toMatch(/最多 80 字（現在 81 字）/);
    expect(errs([{ at: 0, text: "字".repeat(80) }])).toBe("");
    expect(errs([{ at: 2, text: "{太早@1}了" }])).toMatch(/不早於這句的 at/);
    expect(errs([{ at: 0, text: "{後@3}{前@2}" }])).toMatch(/比前一個關鍵詞晚/);
    expect(errs([{ at: 0, text: "{太晚@9}" }])).toMatch(/超過一輪/);
    expect(errs([{ at: 0, text: "一個 {沒有時間} 的大括號" }])).toMatch(/大括號只能用來標關鍵詞/);
    expect(errs(Array.from({ length: 11 }, () => ({ at: 0, text: "好" })))).toMatch(/最多 10 句/);
    expect(errs(["甲", "乙", "丙", ""].map((speaker) => ({ at: 0, text: "好", speaker })))).toMatch(/最多 3 個角色（旁白也算一個；現在 4 個）/);
    expect(errs([{ at: 0, text: "   " }])).toMatch(/text 要是要唸的文字/);
    expect(errs([{ at: 0, text: "好" }], { ...anim, cast: ["x"] })).toMatch(/cast 要是/);
  });

  it("text 前後的空白去掉，關鍵詞的位置跟著移", () => {
    const r = parseNarration({ ...anim, narration: [{ at: 0, text: "  到{頂@1}了 " }] }, 6);
    expect(r.lines[0].display).toBe("到頂了");
    expect(r.lines[0].anchors[0].index).toBe(1);
  });
});

describe("角色的聲音", () => {
  const lines = (speakers: string[]) => speakers.map((speaker) => ({ at: 0, display: "好", anchors: [], speaker }));
  const voices = [
    { voice: "vivian", note: "年輕女聲" },
    { voice: "uncle_fu", note: "成熟男聲" },
  ];

  it("cast 指定、在名單裡的照用；其他照出場順序用還沒被用的", () => {
    const m = assignVoices(lines(["學生", "老師", "學生"]), { 老師: "uncle_fu" }, voices);
    expect(m.get("老師")).toEqual({ voice: "uncle_fu", slot: 1 });
    expect(m.get("學生")).toEqual({ voice: "vivian", slot: 0 });
  });

  it("cast 不在名單裡的不用；角色比聲音多時重複用，slot 是出場順序（音高用）；旁白可以寫成「旁白」", () => {
    const m = assignVoices(lines(["", "甲", "乙"]), { 甲: "Kore", 旁白: "uncle_fu" }, voices);
    expect(m.get("")).toEqual({ voice: "uncle_fu", slot: 0 });
    expect(m.get("甲")).toEqual({ voice: "vivian", slot: 1 });
    expect(m.get("乙")?.slot).toBe(2);
    const one = assignVoices(lines(["", "甲"]), {}, [{ voice: "", note: "" }]);
    expect([one.get("")?.voice, one.get("甲")?.voice, one.get("")?.slot, one.get("甲")?.slot]).toEqual(["", "", 0, 1]);
  });
});
