// @vitest-environment jsdom
/**
 * 有旁白的動畫匯出（SPEC §11.6）：Markdown 附旁白音檔（合成一個）、字幕檔、旁白稿；Obsidian 嵌入音檔；
 * 系統語音或聲音不齊時只附旁白稿；PDF 在四格圖下面附旁白稿
 */
import { describe, expect, it } from "vitest";
import { transformNote, type ExportMedia, type ExportRenderer } from "../export/markdown";
import { withNarrationScripts } from "../export/print";
import { wrapFigure } from "../figure/svgFile";
import { pcmToWavFile } from "./audio";
import type { NarrationAudioMeta, WordsFile } from "./synth";
import { hash53 } from "../lib/ttsTest";

const renderer: ExportRenderer = { svgToPng: async () => new TextEncoder().encode("PNG"), blockSvg: async () => null };

function figure(narration?: NarrationAudioMeta): string {
  const spec = {
    animation: { duration: 4 },
    elements: [{ type: "point", at: [0, 0] }],
    narration: [
      { at: 0, text: "物體來回振動" },
      { at: 2, text: "到了{最左邊@2.5}", speaker: "老師" },
    ],
  };
  return wrapFigure('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle r="1"/></svg>', { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, ...(narration ? { narration } : {}), createdBy: "agent", createdAt: "2026-11-25T00:00:00Z" });
}

/** voice/ 裡兩句的聲音（1 秒）與逐字時間 */
function media(): ExportMedia {
  const files = new Map<string, Uint8Array>();
  for (const [key, text] of [
    ["na", "物體來回振動"],
    ["nb", "到了最左邊"],
  ]) {
    const data = Float32Array.from({ length: 24000 }, (_, i) => (i > 1200 && i < 22800 ? 0.3 * Math.sin(i / 5) : 0));
    const wav = pcmToWavFile({ rate: 24000, data });
    files.set(`voice/${key}.wav`, wav);
    const words: WordsFile = { v: 1, text, chars: [...text].map((_, i) => ({ index: i, start: 0.05 + i * 0.15, end: 0.2 + i * 0.15 })), timing: "align", wav: hash53(wav) };
    files.set(`voice/${key}.json`, new TextEncoder().encode(JSON.stringify(words)));
  }
  return { exists: async (rel) => files.has(rel), url: async () => ({ url: "", release() {} }), bytes: async (rel) => files.get(rel)! };
}

const API: NarrationAudioMeta = {
  engine: "api",
  lines: [
    { key: "na", voice: "vivian", slot: 0 },
    { key: "nb", voice: "uncle_fu", slot: 1 },
  ],
};

describe("匯出有旁白的動畫", () => {
  it("Markdown：圖下面附旁白音檔（合成一個 WAV）、字幕檔（VTT）、旁白稿（對話加角色名）", async () => {
    const { text, files } = await transformNote("前面\n\n![振動](figures/f.svg)\n\n後面", { "figures/f.svg": figure(API) }, renderer, media());
    expect(text).toContain("![振動](images/f.svg)\n\n🔊 [旁白音檔](images/f-narration.wav)（[字幕](images/f-narration.vtt)）（不會和動畫自動同步，按播放跟著看）\n\n> **🔊 旁白**\n> - 物體來回振動\n> - 老師：到了最左邊\n\n後面");
    const wav = files.find((f) => f.path === "images/f-narration.wav")!.data as Uint8Array;
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
    const vtt = files.find((f) => f.path === "images/f-narration.vtt")!.data as string;
    expect(vtt).toMatch(/^WEBVTT\n\n1\n00:00:00\.\d{3} --> 00:00:0\d\.\d{3}\n物體來回振動\n\n2\n.*\n老師：到了最左邊\n$/);
  });

  it("Obsidian：嵌入音檔（./ 開頭）", async () => {
    const { text } = await transformNote("![振動](figures/f.svg)", { "figures/f.svg": figure(API) }, renderer, media(), { obsidian: true });
    expect(text).toContain("![[./images/f-narration.wav]]\n[字幕](<./images/f-narration.vtt>)");
  });

  it("系統語音、還沒配音、讀不到聲音：只附旁白稿；不是自成一行的圖不附", async () => {
    for (const meta of [{ engine: "system", lines: API.lines } as NarrationAudioMeta, { engine: "api", lines: [API.lines[0], { key: null, voice: "x", slot: 1 }] } as NarrationAudioMeta]) {
      const { text, files } = await transformNote("![振動](figures/f.svg)", { "figures/f.svg": figure(meta) }, renderer, media());
      expect(text).toContain("> **🔊 旁白**\n> - 物體來回振動");
      expect(text).not.toContain("旁白音檔");
      expect(files.some((f) => f.path.endsWith("-narration.wav"))).toBe(false);
    }
    const noBytes = await transformNote("![振動](figures/f.svg)", { "figures/f.svg": figure(API) }, renderer, { exists: async () => true, url: async () => ({ url: "", release() {} }) });
    expect(noBytes.text).not.toContain("旁白音檔");
    const inline = await transformNote("看這張 ![振動](figures/f.svg) 很清楚", { "figures/f.svg": figure(API) }, renderer, media());
    expect(inline.text).not.toContain("🔊");
  });

  it("沒有旁白的動畫照舊；PDF 在圖下面附旁白稿", async () => {
    const plain = await transformNote("![動](figures/g.svg)", { "figures/g.svg": wrapFigure('<svg xmlns="http://www.w3.org/2000/svg"/>', { format: "wb-figure", version: 1, origin: "dsl", spec: { animation: { duration: 2 }, elements: [] } as never, createdBy: "agent", createdAt: "2026-11-25T00:00:00Z" }) }, renderer, media());
    expect(plain.text).toBe("![動](images/g.svg)");
    const html = withNarrationScripts('<p><img data-path="figures/f.svg" src="x"></p><p><img data-path="figures/g.svg"></p>', { "figures/f.svg": figure(API), "figures/g.svg": "<svg/>" });
    expect(html).toBe('<p><img data-path="figures/f.svg" src="x"><div class="pr-narration"><b>🔊 旁白</b><ul><li>物體來回振動</li><li>老師：到了最左邊</li></ul></div></p><p><img data-path="figures/g.svg"></p>');
  });
});
