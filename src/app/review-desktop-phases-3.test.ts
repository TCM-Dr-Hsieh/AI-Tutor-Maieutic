// @vitest-environment jsdom
/**
 * 桌面版加強第 1～3 階段的第三輪審查（2026-11-20）：每一條對應回歸測試。
 * 單一輪超過摘要上限的整輪流程在 agent/memory.test.ts。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoDialog, { type PackVideoChoice, type WhiteboardVideo } from "../components/VideoDialog";
import { EMBED_BATCH, EMBEDDING_REVOKED, type SemanticConfig } from "../agent/semantic";
import { guardedEmbed, setCurrentSemantic } from "../session/indexJobs";
import { videoViewer } from "../session/videoView";
import { findAttachment } from "../attach/agent";
import type { Attachment } from "../attach/types";
import { transformNote } from "../export/markdown";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import { attemptMedia } from "../export/media";
import { fitTurnForSummary, SUMMARY_BATCH_TOKENS, type HistoryTurn } from "../agent/loop";
import { estimateTokens } from "../agent/context";
import { MemoryStore } from "../storage/memory";
import type { Attempt, AttemptMeta } from "../session/types";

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
  vi.unstubAllGlobals();
  setCurrentSemantic(undefined);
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

// ---------------------------------------------------------------------------
// #1 撤回後用同樣的設定再同意：撤回前開始的工作不會再送資料
// ---------------------------------------------------------------------------

describe("#1 撤回後再同意", () => {
  const cfg: SemanticConfig = { baseUrl: "https://embed.example.com/v1", model: "m", chunkChars: 500, overlapChars: 100, topK: 3, queryPrefix: "" };

  it("送到一半的請求中止，之後的批次不送；再同意後新建的照常送", async () => {
    const sent: number[] = [];
    let release: (() => void) | null = null;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const input = (JSON.parse(String(init.body)) as { input: string[] }).input;
      sent.push(input.length);
      const ok = () => new Response(JSON.stringify({ data: input.map((_, i) => ({ index: i, embedding: [1, 0] })) }));
      return new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")));
        release = () => resolve(ok());
      });
    });
    setCurrentSemantic(cfg);
    const job = guardedEmbed(cfg)(Array.from({ length: EMBED_BATCH * 3 }, (_, i) => `段落 ${i}`));
    await Promise.resolve();
    expect(sent).toEqual([EMBED_BATCH]);
    setCurrentSemantic(null); // 撤回
    setCurrentSemantic(cfg); // 用同樣的設定再同意
    await expect(job).rejects.toThrow(EMBEDDING_REVOKED);
    expect(sent).toEqual([EMBED_BATCH]);
    // 再同意後新建的照常送
    const fresh = guardedEmbed(cfg)(["新的"]);
    await Promise.resolve();
    release!();
    expect(await fresh).toHaveLength(1);
    // 外面自己按的停止仍然是 AbortError（停止整輪），不是「設定已變更」
    const stop = new AbortController();
    const mine = guardedEmbed(cfg)(["x"], stop.signal);
    await Promise.resolve();
    stop.abort();
    await expect(mine).rejects.toMatchObject({ name: "AbortError" });
  });

  it("第一批已經回來之後才撤回又再同意：下一批也不送", async () => {
    const sent: number[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const input = (JSON.parse(String(init.body)) as { input: string[] }).input;
      sent.push(input.length);
      // 這一批的回應已經送回來（不理會中止），送回來之前使用者撤回又用同樣的設定再同意
      setCurrentSemantic(null);
      setCurrentSemantic(cfg);
      return new Response(JSON.stringify({ data: input.map((_, i) => ({ index: i, embedding: [1, 0] })) }));
    });
    setCurrentSemantic(cfg);
    await expect(guardedEmbed(cfg)(Array.from({ length: EMBED_BATCH * 3 }, (_, i) => `段落 ${i}`))).rejects.toThrow(EMBEDDING_REVOKED);
    expect(sent).toEqual([EMBED_BATCH]);
  });
});

// ---------------------------------------------------------------------------
// #2 直接看影片：等影片載入時按了停止
// ---------------------------------------------------------------------------

describe("#2 直接看影片時按停止", () => {
  it("立刻停下，不等載入逾時、不讀檔編碼", async () => {
    const store = new MemoryStore();
    await store.writeBytes("s/media/a.mp4", new Uint8Array([1, 2, 3]));
    // 播放網址、檔案大小不經過 readBytes（像桌面版），readBytes 只剩「讀檔準備編碼」那一次
    Object.assign(store, { fileUrl: async () => "blob:never-loads", size: async () => 3 });
    const readBytes = vi.spyOn(store, "readBytes");
    const stop = new AbortController();
    const view = videoViewer({ store, native: true, signal: stop.signal });
    const t0 = Date.now();
    const job = view({ store: "s/media/a.mp4", start: 0, frames: 4, modelVideo: true });
    setTimeout(() => stop.abort(), 20);
    await expect(job).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(readBytes).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #3 影片視窗：換來源不帶上一支的值；使用者清空的欄位不再自動填
// ---------------------------------------------------------------------------

describe("#3 影片視窗的自動帶入", () => {
  const choices: PackVideoChoice[] = [
    { label: "A 講解", url: "https://vimeo.com/1", start: 5, end: 10 },
    { label: "B 示範", url: "https://vimeo.com/2", start: 20, end: 30 },
  ];
  const source: WhiteboardVideo = { media: async () => null, importFile: async () => "media/x.mp4", packVideos: async () => choices };
  const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[name="pack-video"]')];

  it("選了學習包的影片再換到「網址」：自動帶入的說明與起訖清掉，存的是新影片自己的", async () => {
    const saved: unknown[] = [];
    await act(async () => root!.render(createElement(VideoDialog, { source, onSave: (r) => void saved.push(r), onClose: () => undefined })));
    await click(button("這一講的影片"));
    await click(radios()[0]);
    expect(fields().map((f) => f.value)).toEqual(["A 講解", "0:05", "0:10"]);
    await click(button("線上影片網址"));
    expect(fields().map((f) => f.value)).toEqual(["", "", ""]);
    await type(document.querySelector<HTMLInputElement>("input.full")!, "https://cdn.example.com/other.mp4");
    await click(button("完成並存檔"));
    expect(saved).toEqual([{ caption: "", src: "https://cdn.example.com/other.mp4", online: true }]);
  });

  it("使用者清空的結束時間不會被重新填上（看到最後）", async () => {
    await act(async () => root!.render(createElement(VideoDialog, { source, onSave: () => undefined, onClose: () => undefined })));
    await click(button("這一講的影片"));
    await click(radios()[0]);
    await type(fields()[2], "");
    await click(radios()[1]);
    expect(fields().map((f) => f.value)).toEqual(["B 示範", "0:20", ""]);
  });
});

// ---------------------------------------------------------------------------
// #4 同名圖片：放上白板時和 view 用同一套名稱
// ---------------------------------------------------------------------------

describe("#4 同名附件", () => {
  it("diagram.png 是第一張、diagram（2）.png 是第二張；完整路徑也可以", () => {
    const a = (id: string, name: string) => ({ id, name, kind: "image" }) as Attachment;
    const all = [a("old", "diagram.png"), a("new", "diagram.png"), a("x", "其他.png")];
    expect(findAttachment(all, "diagram.png")?.id).toBe("old");
    expect(findAttachment(all, "diagram（2）.png")?.id).toBe("new");
    expect(findAttachment(all, "/this/attachments/diagram（2）.png")?.id).toBe("new");
    expect(findAttachment(all, "new")?.id).toBe("new");
    expect(findAttachment(all, "其他")?.id).toBe("x");
  });
});

// ---------------------------------------------------------------------------
// #5 程式碼區塊裡的範例原樣保留（Q59：圖檔也一樣）
// ---------------------------------------------------------------------------

describe("#5 程式碼區塊", () => {
  const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };

  it("區塊裡的影片與圖檔語法不轉換；區塊外的照常轉換", async () => {
    const md = ["```markdown", "![範例](media/sample.mp4#t=10,20)", "![圖](figures/a.svg)", "```", "![圖](figures/a.svg)"].join("\n");
    const r = await transformNote(md, { "figures/a.svg": "<svg/>" }, renderer, { exists: async () => false, url: async () => ({ url: "", release: () => undefined }) });
    expect(r.text.split("\n")).toEqual(["```markdown", "![範例](media/sample.mp4#t=10,20)", "![圖](figures/a.svg)", "```", "![圖](images/a.png)"]);
    expect(r.missing).toEqual([]);
  });

  it("沒有結尾的程式碼區塊：和 Markdown 一樣，之後全部原樣保留", async () => {
    const md = ["前面", "~~~", "![圖](figures/a.svg)"].join("\n");
    const r = await transformNote(md, { "figures/a.svg": "<svg/>" }, renderer);
    expect(r.text).toBe(md);
  });
});

// ---------------------------------------------------------------------------
// #6 匯出前就不見的影片也列在完成警告
// ---------------------------------------------------------------------------

describe("#6 匯出前就不見的影片", () => {
  it("note.md 照實寫，完成時也列出來", async () => {
    const store = new MemoryStore();
    const item: CollectedAttempt = {
      unit: { session: { kind: "notes", node: "n" }, dirs: ["n"], crumbs: ["n"] },
      meta: { id: "1", name: "第 1 刷", createdAt: "2026-11-20T00:00:00Z" } as AttemptMeta,
      attempt: { markdown: "![心音](media/gone.mp4)\n![再一次](media/gone.mp4)", figures: {}, chat: [], checkpoints: [] } as unknown as Attempt,
      records: [],
      media: attemptMedia(store, "d"),
    };
    const files = new Map<string, unknown>();
    const r = await exportMarkdown({
      pack: { title: "t" },
      items: [item],
      full: false,
      sink: { begin: async (n) => n, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
      renderer: { svgToPng: async () => null, blockSvg: async () => null },
    });
    expect(String(files.get("n/第 1 刷/note.md"))).toContain("🎬 心音（影片檔不見了：media/gone.mp4）");
    expect(r.warnings).toEqual(["n/第 1 刷：影片 gone.mp4 找不到（匯出前就不見了）"]);
  });
});

// ---------------------------------------------------------------------------
// #7 單一輪就超過摘要的上限（Q58）
// ---------------------------------------------------------------------------

describe("#7 單一輪超過摘要上限", () => {
  it("送去摘要時只留開頭和結尾，註明省略；不超過上限的不動", () => {
    const huge: HistoryTurn = { id: "a1", mode: "chat", user: `開頭${"講".repeat(50_000)}結尾`, reply: "好的", actions: ["讀附件"] };
    const fit = fitTurnForSummary(huge);
    expect(estimateTokens(`${fit.mode}\n${fit.user}\n${fit.reply}\n${fit.actions.join("；")}`) + 8).toBeLessThanOrEqual(SUMMARY_BATCH_TOKENS);
    expect(fit.user.startsWith("開頭")).toBe(true);
    expect(fit.user.endsWith("結尾")).toBe(true);
    expect(fit.user).toMatch(/中間省略約 \d+ 字；原文在 \/this\/chat\.md/);
    expect(fit.id).toBe("a1");
    const small: HistoryTurn = { id: "a2", mode: "chat", user: "問題", reply: "回答", actions: [] };
    expect(fitTurnForSummary(small)).toBe(small);
  });
});
