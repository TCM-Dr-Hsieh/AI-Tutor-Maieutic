// @vitest-environment jsdom
/**
 * 另一個 AI 第十二次複查（2026-11-25；2 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { PAUSE_CAP, ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { narrationAccess } from "./host";
import { parseNarration } from "./spec";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const settings = (over: Partial<Settings> = {}): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian", ...over } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
/** seconds 秒的聲音（5%～95% 有聲音） */
const speech = (seconds: number) => {
  const n = Math.round(seconds * 24000);
  const bytes = new Uint8Array(n * 2);
  const v = new DataView(bytes.buffer);
  for (let i = Math.round(n * 0.05); i < Math.round(n * 0.95); i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(bytes, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const LONG = "這一句比較長";
const SECOND = "這裡先說很多字才到重點";
const narr = (lines: Array<{ at: number; text: string }>) => parseNarration({ animation: { duration: 8 }, narration: lines }, 8).lines;

/** 替身：朗讀每句第幾次回幾秒照 lengths（null＝HTTP 500）；語音辨識照 heard */
function services(lengths: Record<string, Array<number | null>>, heard?: (text: string, n: number) => string) {
  const count = new Map<string, number>();
  let last = { text: "", n: 0 };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/audio/speech")) {
      const input = JSON.parse(String(init.body)).input as string;
      const n = (count.get(input) ?? 0) + 1;
      count.set(input, n);
      last = { text: input, n };
      const sec = lengths[input]?.[n - 1];
      if (sec === null) return new Response("壞掉了", { status: 500 });
      return speech(sec ?? 0.5);
    }
    return new Response(JSON.stringify({ text: heard ? heard(last.text, last.n) : last.text, words: [] }));
  });
  return count;
}

describe("[P3] 後一句縮短後，等待改算到已經看過的前一句", () => {
  it("第二句換成較短的之後，等待改算在第一句：同一次就重產第一句", async () => {
    // 一開始第二句關鍵詞之前的話比第一句多（等待算第二句）；第二句縮短後換成第一句比較多
    const count = services({ [LONG]: [2.7, 1.0], [SECOND]: [3.6, 0.8] });
    const s = settings();
    setCurrentVoice(s);
    const r = await narrationAccess({ store: new MemoryStore(), dir: "a/b", settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: LONG }, { at: 0.5, text: "這裡先說很多字才到{重點@2}" }]), {});
    expect(count.get(SECOND)).toBe(2);
    expect(count.get(LONG)).toBe(2);
    for (const l of r.plan.lines) expect(l.overflow).toBeLessThanOrEqual(PAUSE_CAP);
    r.release?.();
  });

  it("每句最多試一次：重產沒變短的不再試（不會一直重來）", async () => {
    const count = services({ [LONG]: [2.7, 2.7, 2.7], [SECOND]: [3.6, 0.8, 0.8] });
    const s = settings();
    setCurrentVoice(s);
    const r = await narrationAccess({ store: new MemoryStore(), dir: "a/c", settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: LONG }, { at: 0.5, text: "這裡先說很多字才到{重點@2}" }]), {});
    expect(count.get(SECOND)).toBe(2);
    expect(count.get(LONG)).toBe(2);
    r.release?.();
  });
});

describe("[P3] 從頭再看時不重試試過的句子", () => {
  it("第一句重產時服務出錯；第二句換了版本、從頭再看：第一句不再試", async () => {
    const count = services({ [LONG]: [3.2, null, 0.5], 第二句: [3.0, 0.5] });
    const s = settings();
    setCurrentVoice(s);
    const r = await narrationAccess({ store: new MemoryStore(), dir: "a/f", settings: () => s, figures: () => ({}) }).prepare(
      narr([
        { at: 0, text: LONG },
        { at: 1.5, text: "第二句" },
        { at: 3, text: "第三句" },
      ]),
      {},
    );
    expect(count.get("第二句")).toBe(2); // 第二句換了
    expect(count.get(LONG)).toBe(2); // 第一句只試一次
    r.release?.();
  });
});

describe("[P3] 念錯重試時服務出錯", () => {
  it("重試回 HTTP 500：留著第一次合成的聲音與念錯的提示（不改用系統語音）", async () => {
    const count = services({ [LONG]: [1.2, null] }, (text, n) => (text === LONG && n === 1 ? "完全不對的字" : text));
    const s = settings({ asrUrl: "http://127.0.0.1:7100/v1" });
    setCurrentVoice(s);
    const r = await narrationAccess({ store: new MemoryStore(), dir: "a/d", settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: LONG }]), {});
    expect(count.get(LONG)).toBe(2);
    expect(r.lines[0].status).toBe("saved");
    expect(r.meta.lines[0].key).not.toBeNull();
    expect(r.lines[0].heard).toBe("完全不對的字");
    expect(r.notes.join("\n")).toMatch(/重產.*出錯/);
    r.release?.();
  });

  it("重試時按停止：照樣停", async () => {
    const stop = new AbortController();
    let n = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/audio/speech")) {
        if (++n === 2) {
          stop.abort();
          throw new DOMException("已停止", "AbortError");
        }
        return speech(1.2);
      }
      return new Response(JSON.stringify({ text: "完全不對的字", words: [] }));
    });
    const s = settings({ asrUrl: "http://127.0.0.1:7100/v1" });
    setCurrentVoice(s);
    await expect(narrationAccess({ store: new MemoryStore(), dir: "a/e", settings: () => s, figures: () => ({}), signal: stop.signal }).prepare(narr([{ at: 0, text: LONG }]), {})).rejects.toThrow(/停止/);
    expect(n).toBe(2);
  });
});
