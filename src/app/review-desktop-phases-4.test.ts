// @vitest-environment jsdom
/**
 * 桌面版加強第 1～3 階段的第四輪審查（2026-11-20）：每一條對應回歸測試（Q61～Q65）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoDialog, { type PackVideoChoice, type WhiteboardVideo } from "../components/VideoDialog";
import { boardVideo } from "../session/boardVideo";
import { transformNote } from "../export/markdown";
import { onlineOpen, parseVideoLine, videoLine, type VideoRef } from "../figure/video";
import { explicitRange, splitOwnRange } from "../pack/onlineVideo";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { attachmentFileNames, findAttachment, turnAttachments, withAttachmentNames } from "../attach/agent";
import type { Attachment } from "../attach/types";
import { fitTurnForSummary, SUMMARY_BATCH_TOKENS, type HistoryTurn } from "../agent/loop";
import { charsWithinTokens, estimateTokens } from "../agent/context";
import { MemoryStore } from "../storage/memory";
import type { PackJson } from "../pack/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
});

async function click(el: Element) {
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const fields = () => [...document.querySelectorAll<HTMLInputElement>(".video-fields input")];
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(label))!;
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

// ---------------------------------------------------------------------------
// #1（Q61）學習包更新後，同一個路徑換成新版影片
// ---------------------------------------------------------------------------

describe("#1 學習包更新後插入影片", () => {
  it("插入的是新版（另存一份）；白板上原本那行仍是插入當時的版本", async () => {
    const store = new MemoryStore();
    const path = "projects/p/pack/ch01/s01/video/lecture.mp4";
    await store.writeBytes(path, bytes("OLD"));
    const v = boardVideo({ store, dir: "s", chat: () => [], pack: { projectId: "p", json: { chapters: [] } as unknown as PackJson, node: "ch01/s01" } });
    const first = await v.importPack!("ch01/s01/video/lecture.mp4");
    // 學習包更新：同一個路徑換成新版
    await store.writeBytes(path, bytes("NEW VERSION"));
    const second = await v.importPack!("ch01/s01/video/lecture.mp4");
    expect(second).not.toBe(first);
    expect(text(await store.readBytes(`s/${second}`))).toBe("NEW VERSION");
    expect(text(await store.readBytes(`s/${first}`))).toBe("OLD");
    // 沒有更新時再插一次：沿用，不再複製
    expect(await v.importPack!("ch01/s01/video/lecture.mp4")).toBe(second);
  });
});

// ---------------------------------------------------------------------------
// #2（Q62）匯出：程式碼區塊和白板顯示用同一套判斷
// ---------------------------------------------------------------------------

describe("#2 匯出的程式碼區塊", () => {
  const media = { exists: async (p: string) => p === "media/real.mp4", url: async () => ({ url: "", release: () => undefined }) };
  const plain = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };

  it("~~~markdown title=… 的範例原樣保留，後面真正的影片照常複製", async () => {
    const md = ['~~~markdown title="Example"', "![範例](media/sample.mp4#t=10,20)", "~~~", "", "![真的](media/real.mp4#t=5)"].join("\n");
    const r = await transformNote(md, {}, plain, media);
    const out = r.text.split("\n");
    expect(out.slice(0, 3)).toEqual(['~~~markdown title="Example"', "![範例](media/sample.mp4#t=10,20)", "~~~"]);
    expect(out[4]).toBe("[🎬 真的（從 0:05 開始）](media/real.mp4#t=5)");
    expect(r.videos.map((x) => x.from)).toEqual(["media/real.mp4"]);
    expect(r.missing).toEqual([]);
  });

  it("縮排四格的程式碼、引文裡的程式碼也原樣保留", async () => {
    const md = ["說明：", "", "    ![縮排](media/sample.mp4)", "", "> ```", "> ![引文](media/sample.mp4)", "> ```"].join("\n");
    const r = await transformNote(md, {}, plain, media);
    expect(r.text).toBe(md);
    expect(r.missing).toEqual([]);
  });

  it("```mermaid 後面帶屬性也畫成圖（和白板一樣）；列表裡的圖留在原本的位置", async () => {
    const drawn = { svgToPng: async () => new Uint8Array([1]), blockSvg: vi.fn(async (_lang: string, _code: string) => "<svg/>") };
    const md = ["~~~mermaid title=流程", "graph TD; A-->B", "~~~", "- 項目", "  ```mermaid", "  graph TD; C-->D", "  ```"].join("\n");
    const r = await transformNote(md, {}, drawn);
    expect(drawn.blockSvg.mock.calls.map((c) => c[1])).toEqual(["graph TD; A-->B", "graph TD; C-->D"]);
    expect(r.text.split("\n")).toEqual([
      "![工具圖](images/block-1.png)",
      "<!-- 工具圖的原始碼：images/_source/block-1.mermaid -->",
      "- 項目",
      "  ![工具圖](images/block-2.png)",
      "  <!-- 工具圖的原始碼：images/_source/block-2.mermaid -->",
    ]);
  });
});

// ---------------------------------------------------------------------------
// #3（Q63）線上影片：網址自己帶的時間併進起訖，網址不再帶時間
// ---------------------------------------------------------------------------

describe("#3 線上影片網址自己的時間", () => {
  it("各網站的時間寫法：拿掉之後的網址與原本的起訖；沒有時間的網址原樣", () => {
    expect(splitOwnRange("https://vimeo.com/123#t=0m10s&end=0m50s&share=copy")).toEqual({ url: "https://vimeo.com/123#share=copy", start: 10, end: 50 });
    expect(splitOwnRange("https://youtu.be/abc12345678?t=90")).toEqual({ url: "https://youtu.be/abc12345678", start: 90 });
    expect(splitOwnRange("https://www.youtube.com/watch?v=abc12345678&t=1m30s&list=PL1")).toEqual({ url: "https://www.youtube.com/watch?v=abc12345678&list=PL1", start: 90 });
    expect(splitOwnRange("https://www.youtube.com/embed/abc12345678?start=30&end=60&rel=0")).toEqual({ url: "https://www.youtube.com/embed/abc12345678?rel=0", start: 30, end: 60 });
    expect(splitOwnRange("https://www.bilibili.com/video/BV1?p=2&t=30")).toEqual({ url: "https://www.bilibili.com/video/BV1?p=2", start: 30 });
    expect(splitOwnRange("https://cdn.example.com/a.mp4#t=10,20")).toEqual({ url: "https://cdn.example.com/a.mp4", start: 10, end: 20 });
    expect(splitOwnRange("https://cdn.example.com/a.mp4#t=npt:0:10")).toEqual({ url: "https://cdn.example.com/a.mp4", start: 10 });
    const plainUrl = "https://www.youtube.com/watch?v=abc12345678&list=PL1%2C2";
    expect(splitOwnRange(plainUrl)).toEqual({ url: plainUrl });
    // 合併：有 end 時整段用給的；只有 start 時保留網址原有、晚於新起點的結束
    expect(explicitRange("https://vimeo.com/1#t=10s&end=50s", undefined, 40)).toEqual({ url: "https://vimeo.com/1", end: 40 });
    expect(explicitRange("https://vimeo.com/1#t=10s&end=50s", 20)).toEqual({ url: "https://vimeo.com/1", start: 20, end: 50 });
    expect(explicitRange("https://vimeo.com/1#t=10s&end=50s", 60)).toEqual({ url: "https://vimeo.com/1", start: 60 });
  });

  it("影片視窗：貼上帶時間的網址時帶進欄位；清空結束就真的看到最後", async () => {
    const source: WhiteboardVideo = { media: async () => null, importFile: async () => "media/x.mp4" };
    const saved: VideoRef[] = [];
    await act(async () => root!.render(createElement(VideoDialog, { source, onSave: (r) => void saved.push(r), onClose: () => undefined })));
    await click(button("線上影片網址"));
    await type(document.querySelector<HTMLInputElement>("input.full")!, "https://vimeo.com/123#t=0m10s&end=0m50s");
    expect(fields().map((f) => f.value)).toEqual(["", "0:10", "0:50"]);
    await type(fields()[2], "");
    await click(button("完成並存檔"));
    expect(saved).toEqual([{ caption: "", src: "https://vimeo.com/123", online: true, start: 10 }]);
    expect(onlineOpen(saved[0]).url).toBe("https://vimeo.com/123#t=0m10s");
    expect(onlineOpen(saved[0]).url).not.toContain("end=");
  });

  it("影片視窗：學習包的線上影片，網址自己的結束也帶進欄位", async () => {
    const choices: PackVideoChoice[] = [{ label: "片段", url: "https://vimeo.com/9#t=0m5s&end=0m50s", start: 5 }];
    const source: WhiteboardVideo = { media: async () => null, importFile: async () => "media/x.mp4", packVideos: async () => choices };
    const saved: VideoRef[] = [];
    await act(async () => root!.render(createElement(VideoDialog, { source, onSave: (r) => void saved.push(r), onClose: () => undefined })));
    await click(button("這一講的影片"));
    await click(document.querySelector<HTMLInputElement>('input[name="pack-video"]')!);
    expect(fields().map((f) => f.value)).toEqual(["片段", "0:05", "0:50"]);
    await type(fields()[2], "");
    await click(button("完成並存檔"));
    expect(saved).toEqual([{ caption: "片段", src: "https://vimeo.com/9", online: true, start: 5 }]);
  });

  it("直接打字寫的那行：顯示的範圍和打開時一致；存回去時網址不帶時間", () => {
    const ref = parseVideoLine("![片段](https://vimeo.com/7#t=10s&end=50s)")!;
    expect(ref).toEqual({ caption: "片段", src: "https://vimeo.com/7", online: true, start: 10, end: 50 });
    expect(onlineOpen(ref).url).toBe("https://vimeo.com/7#t=0m10s&end=0m50s");
    expect(videoLine(ref)).toBe('![片段](https://vimeo.com/7 "t=10,50")');
  });

  it("insert_video：網址的時間併進起訖，白板上的網址不帶時間", async () => {
    const board = { md: "" };
    const wb = {
      getMarkdown: () => board.md,
      applyAgentEdit: (md: string) => void (board.md = md),
      saveFigure: () => undefined,
      getFigure: () => undefined,
      svgToPng: async () => null,
      generateImage: async () => ({ dataUrl: "", width: 1, height: 1 }),
    } as unknown as WhiteboardHost;
    const r = await executeTool("insert_video", { source: "https://vimeo.com/5#t=10s&end=50s", caption: "v", insert_before_line: 1 }, wb, { mode: "chat", boardEdits: 0, video: true });
    expect(r.ok).toBe(true);
    expect(board.md).toBe('![v](https://vimeo.com/5 "t=10,50")');
  });
});

// ---------------------------------------------------------------------------
// #4（Q64）附件名稱：之前的附件清單與工具一致；名稱不因之後附的檔案改變
// ---------------------------------------------------------------------------

describe("#4 附件名稱", () => {
  const img = (id: string, name: string) => ({ id, name, kind: "image", mime: "image/png", size: 1, path: `attachments/${id}.png` }) as Attachment;

  it("之後附了原名就是 diagram（2）.png 的圖：舊的第二張名稱不變，清單與工具指的是同一張", async () => {
    const old1 = img("a", "diagram.png");
    const old2 = img("b", "diagram.png");
    const before = attachmentFileNames([old1, old2]);
    const fresh = img("c", "diagram（2）.png");
    const all = [old1, old2, fresh];
    const names = attachmentFileNames(all);
    // 名稱只看比它早附的附件：舊的第二張一直是 diagram（2）.png
    expect(names.get("b")).toBe(before.get("b"));
    expect([...names.values()]).toEqual(["diagram.png", "diagram（2）.png", "diagram（2）（2）.png"]);
    expect(findAttachment(all, "diagram（2）.png")?.id).toBe("b");
    expect(findAttachment(all, "diagram（2）（2）.png")?.id).toBe("c");
    // 這一輪的「之前的附件」清單用同一套名稱
    const store = new MemoryStore();
    await store.writeBytes("s/attachments/c.png", new Uint8Array([1]));
    const turn = await turnAttachments(store, "s", all, [fresh], 10_000);
    expect(turn.text).toContain("/this/attachments/diagram（2）.png");
    expect(turn.text).not.toContain("diagram（3）");
    expect(turn.images[0].label).toContain("diagram（2）（2）.png");
    // 這一則不是最後附的（例如重新產生較早的回覆）：「之前的附件」也用全部附件算的名稱
    await store.writeBytes("s/attachments/b.png", new Uint8Array([1]));
    const mid = await turnAttachments(store, "s", [old1, old2, img("d", "diagram.png")], [old2], 10_000);
    expect(mid.text).toContain("/this/attachments/diagram（3）.png");
    expect(mid.images[0].label).toContain("diagram（2）.png");
    // 對話紀錄裡的「（附上：…）」也是工具認得的名稱
    expect(withAttachmentNames({ text: "看這張", attachments: [old2] }, names)).toBe("看這張\n（附上：diagram（2）.png）");
  });
});

// ---------------------------------------------------------------------------
// #5（Q65）中英混合的超長訊息：依 token 裁剪
// ---------------------------------------------------------------------------

describe("#5 中英混合的超長訊息", () => {
  it("兩端中文、中間英文：裁完不超過摘要上限", () => {
    const user = `${"講".repeat(30_000)}${"word ".repeat(120_000)}${"尾".repeat(30_000)}`;
    const t: HistoryTurn = { id: "x", mode: "chat", user, reply: "好", actions: ["讀附件"] };
    const fit = fitTurnForSummary(t);
    expect(estimateTokens(`${fit.mode}\n${fit.user}\n${fit.reply}\n${fit.actions.join("；")}`) + 8).toBeLessThanOrEqual(SUMMARY_BATCH_TOKENS);
    expect(fit.user.startsWith("講")).toBe(true);
    expect(fit.user.endsWith("尾")).toBe(true);
    expect(fit.user).toMatch(/中間省略約 \d+ 字/);
  });

  it("工具動作的清單很長也算進去", () => {
    const t: HistoryTurn = { id: "y", mode: "chat", user: "講".repeat(40_000), reply: "好", actions: Array.from({ length: 20_000 }, (_, i) => `讀第 ${i} 頁`) };
    const fit = fitTurnForSummary(t);
    expect(estimateTokens(`${fit.mode}\n${fit.user}\n${fit.reply}\n${fit.actions.join("；")}`) + 8).toBeLessThanOrEqual(SUMMARY_BATCH_TOKENS);
  });

  it("逐字累計：中文一字 1、其他四個字元 1；不切開表情符號", () => {
    expect(charsWithinTokens("中文abcd", 2)).toBe(2);
    expect(charsWithinTokens("中文abcd", 3)).toBe(6);
    expect(charsWithinTokens("abcd中文", 2, true)).toBe(2);
    expect(charsWithinTokens("a😀b", 0.5)).toBe(1);
    expect(charsWithinTokens("a😀b", 0.5, true)).toBe(1);
  });
});
