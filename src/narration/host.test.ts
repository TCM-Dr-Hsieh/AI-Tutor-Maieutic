/**
 * 旁白接到 App（SPEC §11.6、§12.10）：用哪些服務（不能用時說明原因）、清掉沒有圖用到的聲音、指引附上的狀態；
 * 同一時間只播一個有聲音的東西
 */
import { afterEach, describe, expect, it } from "vitest";
import { collectVoiceGarbage, figureVoiceKeys, narrationServices, narrationStatus } from "./host";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { wrapFigure } from "../figure/svgFile";
import { takeSound } from "../lib/soundGate";
import { setCurrentVoice } from "../attach/voiceGuard";
import type { VoiceStore } from "./synth";

afterEach(() => setCurrentVoice(undefined));

const LOCAL: Partial<Settings> = { ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "qwen3-tts", ttsVoice: "vivian" };
const make = (over: Partial<Settings> = {}) => ({ ...DEFAULT_SETTINGS, ...LOCAL, ...over }) as Settings;
const tested = (s: Settings, voices: Array<{ voice: string; cps: number }> = [], extra: Record<string, unknown> = {}): Settings => ({ ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices, timing: "asr", ...extra }) });

describe("用哪些服務", () => {
  it("系統語音：不合成；朗讀 API 還沒測試、外部服務沒同意：不送，說明原因", () => {
    expect(narrationServices({ ...DEFAULT_SETTINGS }).speech).toBeNull();
    expect(narrationServices({ ...DEFAULT_SETTINGS }).speechBlocked).toBeUndefined();
    expect(narrationServices(make()).speechBlocked).toMatch(/要先到「設定」/);
    const external = tested(make({ ttsUrl: "https://tts.example.com/v1" }));
    expect(narrationServices(external).speechBlocked).toMatch(/同意把要朗讀的文字送到這個網址/);
    const ai = tested(make({ ttsUrl: "" }));
    expect(narrationServices(ai).speechBlocked).toMatch(/要先同意使用 AI 服務/);
  });

  it("測試過的地端服務：送出；對齊與語音辨識有同意（或是本機）才用；設定改了就不送", () => {
    const s = tested(make({ alignUrl: "http://127.0.0.1:7200/v1", asrUrl: "https://asr.example.com/v1" }));
    setCurrentVoice(s);
    const r = narrationServices(s);
    expect(r.speech).toMatchObject({ baseUrl: "http://127.0.0.1:7500/v1", model: "qwen3-tts" });
    expect(r.align).toMatchObject({ baseUrl: "http://127.0.0.1:7200/v1", model: "qwen3-forced-aligner-0.6b" });
    expect(r.asr).toBeNull(); // 外部的語音辨識沒有同意
    expect(r.speech!.allowed!()).toBe(true);
    setCurrentVoice({ ...s, ttsVoice: "serena" });
    expect(r.speech!.allowed!()).toBe(false);
    expect(r.signal?.aborted).toBe(true);
  });
});

describe("清掉沒有圖用到的聲音", () => {
  it("只清 voice/ 裡沒有任何圖（或這次新存的）用到的 .wav／.json；別的檔案不動", async () => {
    const files = new Set(["na.wav", "na.json", "nb.wav", "nb.json", "nc.wav", "nc.json", "readme.txt"]);
    const store: VoiceStore = { read: async () => null, write: async () => undefined, list: async () => [...files], remove: async (n) => void files.delete(n) };
    const fig = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: { engine: "api", lines: [{ key: "na", voice: "v", slot: 0 }, { key: null, voice: "v", slot: 0 }] }, createdBy: "agent", createdAt: "x" });
    expect(figureVoiceKeys(fig)).toEqual(["na"]);
    await collectVoiceGarbage(store, [fig, "<svg/>"], ["nb", null]);
    expect([...files].sort()).toEqual(["na.json", "na.wav", "nb.json", "nb.wav", "readme.txt"]);
  });
});

describe("指引附上的狀態", () => {
  it("系統語音：聲音與估的速度；朗讀 API：服務在哪、測試過沒有、聲音的描述與每秒幾字、逐字時間與念錯檢查", () => {
    expect(narrationStatus({ ...DEFAULT_SETTINGS })).toMatch(/朗讀：系統語音（免費，播放時現唸，不存檔；時間照每秒約 4\.5 字估）。聲音：自動挑的中文聲音；只有一個聲音，對話時各角色用不同的音高/);
    const s = tested(make({ ttsVoiceNote: "年輕女聲", ttsVoice2: "uncle_fu", ttsVoice2Note: "成熟男聲", asrUrl: "http://127.0.0.1:7100/v1" }), [
      { voice: "vivian", cps: 4.5 },
      { voice: "uncle_fu", cps: 3.9 },
    ]);
    const text = narrationStatus(s);
    expect(text).toMatch(/這台電腦的朗讀服務（地端，不花錢/);
    expect(text).toMatch(/已測試/);
    expect(text).toMatch(/「vivian」年輕女聲，每秒約 4\.5 字；「uncle_fu」成熟男聲，每秒約 3\.9 字/);
    expect(text).toMatch(/逐字時間：語音辨識服務/);
    expect(text).toMatch(/念錯檢查：有/);
    expect(narrationStatus(make())).toMatch(/還沒測試（或改了設定沒重測）/);
    expect(narrationStatus(tested(make({ ttsUrl: "" })))).toMatch(/上面的 AI 服務（雲端，每次產生都要花錢）/);
  });
});

describe("同一時間只播一個有聲音的東西", () => {
  it("新的拿走時前一個停；放開之後再拿不會停到別人", () => {
    const stopped: string[] = [];
    const a = { stop: () => stopped.push("a") };
    const b = { stop: () => stopped.push("b") };
    const releaseA = takeSound(a);
    takeSound(b);
    expect(stopped).toEqual(["a"]);
    releaseA(); // a 已經不是現在的：放開沒有作用
    const c = { stop: () => stopped.push("c") };
    takeSound(c);
    expect(stopped).toEqual(["a", "b"]);
  });
});
