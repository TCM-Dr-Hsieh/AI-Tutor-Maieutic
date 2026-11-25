// @vitest-environment jsdom
/**
 * 免費模式（家教與各角色都是免費模型）時，用上面的 AI 服務的朗讀 API 停用（SPEC §16.3；2026-11-25 使用者定案）：
 * 動畫旁白記成還沒配音、用系統語音唸；🔄 配音說明原因、不跳同意視窗；給 AI 的狀態照實說。自己架的朗讀服務照常
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice, ttsTarget, voiceGuard } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, ttsFreeBlocked, type Settings } from "../lib/settings";
import { TTS_FREE_MODE, ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure } from "../figure/svgFile";
import { narrationServices, narrationStatus, whiteboardNarration } from "./host";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const FREE = { agentModel: "openrouter/free", imageModel: "" } as const;
/** 朗讀 API（測試過） */
const tts = (over: Partial<Settings> = {}): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", aiConsent: true, consentBaseUrl: DEFAULT_SETTINGS.baseUrl, ...over } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
const ai = { baseUrl: DEFAULT_SETTINGS.baseUrl, apiKey: "主金鑰", active: () => true };

describe("哪些情況停用", () => {
  it("免費模式＋用上面的 AI 服務：停用；自己架的服務、付費模型、系統語音：不停用", () => {
    expect(ttsFreeBlocked(tts(FREE))).toBe(true);
    expect(ttsFreeBlocked(tts({ ...FREE, ttsUrl: "http://127.0.0.1:7500/v1" }))).toBe(false);
    expect(ttsFreeBlocked(tts())).toBe(false);
    expect(ttsFreeBlocked({ ...tts(FREE), ttsService: "system" })).toBe(false);
    // 家教是免費的、還有付費的產圖模型：不算免費模式（§16.3）
    expect(ttsFreeBlocked(tts({ agentModel: "openrouter/free" }))).toBe(DEFAULT_SETTINGS.imageModel.trim() === "");
  });
});

describe("唸到一半換成免費模式", () => {
  it("儲存之後朗讀的對象換了：送到一半的請求中止、之後的段落不送（和換成系統語音一樣）", () => {
    const paid = tts();
    expect(ttsTarget(paid)).not.toBeNull();
    expect(ttsTarget(tts(FREE))).toBeNull();
    expect(ttsTarget(tts({ ...FREE, ttsUrl: "http://127.0.0.1:7500/v1" }))).not.toBeNull();
    setCurrentVoice(paid);
    const g = voiceGuard("tts", ttsTarget(paid)!);
    expect(g.allowed()).toBe(true);
    setCurrentVoice(tts(FREE));
    expect(g.allowed()).toBe(false);
    expect(g.signal.aborted).toBe(true);
  });
});

describe("動畫旁白", () => {
  it("免費模式＋上面的 AI 服務：不合成（測試過也一樣），記成還沒配音並說明", () => {
    const r = narrationServices(tts(FREE), ai);
    expect(r.speech).toBeNull();
    expect(r.speechBlocked).toBe(TTS_FREE_MODE);
  });

  it("免費模式＋自己架的朗讀服務：照常合成；不是免費模式時上面的 AI 服務也照常", () => {
    expect(narrationServices(tts({ ...FREE, ttsUrl: "http://127.0.0.1:7500/v1" })).speech).not.toBeNull();
    expect(narrationServices(tts(), ai).speech).not.toBeNull();
  });

  it("🔄 配音：說明原因，不連上面的 AI 服務（不跳同意視窗），圖檔不動", async () => {
    const s = tts(FREE);
    setCurrentVoice(s);
    const spec = { animation: { duration: 8 }, elements: [], narration: [{ at: 0, text: "一" }] };
    const figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [{ key: null, voice: "Kore", slot: 0 }] }, createdBy: "agent", createdAt: "x" });
    const connect = vi.fn();
    const saveFigure = vi.fn();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const wb = whiteboardNarration({ store: new MemoryStore(), dir: "a/b", settings: () => s, figures: () => ({ "figures/f.svg": figure }), saveFigure, locked: () => false, connect });
    expect(await wb.redub!("figures/f.svg")).toBe(TTS_FREE_MODE);
    expect(connect).not.toHaveBeenCalled();
    expect(saveFigure).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("給 AI 的狀態照實說：免費模式，旁白先用系統語音", () => {
    expect(narrationStatus(tts(FREE))).toMatch(/免費模式.*停用.*系統語音/);
    expect(narrationStatus(tts())).not.toMatch(/免費模式/);
  });
});
