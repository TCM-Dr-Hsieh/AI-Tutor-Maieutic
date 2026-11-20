// @vitest-environment jsdom
/**
 * 桌面版加強第 1～3 階段的第五輪審查（2026-11-20）：每一條對應回歸測試（Q66、Q67、Q69）。
 * Q68、Q70 只影響沒有 commit 過的開發版資料，不處理（審查文件第 12 節）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import VideoDialog, { type WhiteboardVideo } from "../components/VideoDialog";
import { chatTranscript } from "../session/chatText";
import { attachmentAccess, attachmentFiles, findAttachment, turnAttachments } from "../attach/agent";
import type { Attachment } from "../attach/types";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { transformNote } from "../export/markdown";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import type { AttemptMedia } from "../export/media";
import { onlineOpen, parseVideoLine, type VideoRef } from "../figure/video";
import { splitOwnRange } from "../pack/onlineVideo";
import { MemoryStore } from "../storage/memory";
import type { Attempt, AttemptMeta, ChatMessage } from "../session/types";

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
// #1（Q66）AI 看到的附件名稱一律是工具認得的名稱
// ---------------------------------------------------------------------------

describe("#1 AI 看到的附件名稱", () => {
  const img = (id: string, name: string) => ({ id, name, kind: "image", mime: "image/png", size: 1, path: `attachments/${id}.png`, width: 10, height: 10 }) as Attachment;
  const first = img("a", "diagram.png");
  const second = img("b", "diagram.png");
  const chat: ChatMessage[] = [
    { id: "1", role: "user", text: "第一張", time: "2026-11-20T10:00:00Z", attachments: [first] },
    { id: "2", role: "assistant", text: "好", time: "2026-11-20T10:00:05Z" },
    { id: "3", role: "user", text: "第二張", time: "2026-11-20T10:01:00Z", attachments: [second] },
  ];

  async function store() {
    const s = new MemoryStore();
    await s.writeBytes("s/attachments/a.png", new Uint8Array([1]));
    await s.writeBytes("s/attachments/b.png", new Uint8Array([2]));
    return s;
  }

  it("/this/chat.md：第二則寫 diagram（2）.png，照這個名稱找到的是第二張", () => {
    const text = chatTranscript(chat, "家教");
    expect(text).toContain("第一張\n（附上：diagram.png）");
    expect(text).toContain("第二張\n（附上：diagram（2）.png）");
    expect(findAttachment([first, second], "diagram（2）.png")?.id).toBe("b");
  });

  it("view 的回覆、檔案標題、這一輪的說明都用同一個名稱", async () => {
    const s = await store();
    const access = attachmentAccess(s, "s", [first, second]);
    const r = await access.view("diagram（2）.png");
    expect(r.text).toBe("diagram（2）.png（學生附上的圖片）");
    expect(r.image?.label).toBe("diagram（2）.png");
    expect(attachmentFiles(s, "s", [first, second], "/this/attachments").map((f) => f.title)).toEqual(["diagram.png（圖片，10×10）", "diagram（2）.png（圖片，10×10）"]);
    const vid = (id: string) => ({ id, name: "lecture.mp4", kind: "video", mime: "video/mp4", size: 1024 * 1024, path: `attachments/${id}.mp4` }) as Attachment;
    const turn = await turnAttachments(s, "s", [vid("v1"), vid("v2")], [vid("v2")], 10_000);
    expect(turn.text).toContain("【/this/attachments/lecture（2）.mp4（lecture（2）.mp4（影片，1.0 MB））】");
  });

  it("insert_chat_image：訊息寫工具認得的名稱，白板上的說明仍用原本的檔名", async () => {
    const s = await store();
    const board = { md: "" };
    const figures = new Map<string, string>();
    const wb = {
      getMarkdown: () => board.md,
      applyAgentEdit: (md: string) => void (board.md = md),
      saveFigure: (path: string, svg: string) => void figures.set(path, svg),
      getFigure: (path: string) => figures.get(path),
      svgToPng: async () => null,
      generateImage: async () => ({ dataUrl: "", width: 1, height: 1 }),
      attachments: attachmentAccess(s, "s", [first, second]),
    } as unknown as WhiteboardHost;
    const r = await executeTool("insert_chat_image", { name: "diagram（2）.png", insert_before_line: 1 }, wb, { mode: "chat", boardEdits: 0, attachments: true });
    expect(r.ok).toBe(true);
    expect(r.content).toMatch(/^已把 diagram（2）\.png 放上白板/);
    expect(board.md).toMatch(/^!\[diagram\]\(figures\//);
  });
});

// ---------------------------------------------------------------------------
// #2（Q67）匯出：引文、清單、句子中間的影片與圖檔也轉換
// ---------------------------------------------------------------------------

describe("#2 不在整行的影片與圖檔", () => {
  const media = { exists: async (p: string) => p === "media/real.mp4", url: async () => ({ url: "", release: () => undefined }) };
  const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };

  it("引文、清單、句子中間的影片照常複製；前面的「> 」「- 」與其他文字照留", async () => {
    const md = ["> ![引文](media/real.mp4#t=5)", "- ![清單](media/real.mp4)", "請看 ![句中](media/real.mp4) 這段", "> ![不見](media/gone.mp4)"].join("\n");
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text.split("\n")).toEqual([
      "> [🎬 引文（從 0:05 開始）](media/real.mp4#t=5)",
      "- [🎬 清單](media/real.mp4)",
      "請看 [🎬 句中](media/real.mp4) 這段",
      "> 🎬 不見（影片檔不見了：media/gone.mp4）",
    ]);
    expect(r.videos.map((v) => [v.from, v.uses.map((u) => u.line)])).toEqual([["media/real.mp4", [0, 1, 2]]]);
    expect(r.missing).toEqual(["media/gone.mp4"]);
  });

  it("行內程式碼、跳脫的寫法不是影片；同一行真正的影片照常轉換", async () => {
    const md = ["`![範例](media/real.mp4)` 和 ![真的](media/real.mp4)", "", "\\![不是](media/real.mp4) 和 ![也是真的](media/real.mp4)"].join("\n");
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text.split("\n")).toEqual(["`![範例](media/real.mp4)` 和 [🎬 真的](media/real.mp4)", "", "\\![不是](media/real.mp4) 和 [🎬 也是真的](media/real.mp4)"]);
    // 第 3 行跳脫了「!」：後面是連到影片的連結（第八輪起也記下來，複製失敗時換成文字）
    expect(r.videos[0].uses.map((u) => u.kind ?? "video")).toEqual(["video", "link", "video"]);
  });

  it("跨行的行內程式碼裡的範例：白板不當成影片，匯出也不轉換", async () => {
    // 同一段裡有真正的影片（這一段有圖片），範例在跨行的行內程式碼裡
    const md = ["![真的](media/real.mp4) `開頭", "![範例](media/gone.mp4)", "結尾`"].join("\n");
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text.split("\n")).toEqual(["[🎬 真的](media/real.mp4) `開頭", "![範例](media/gone.mp4)", "結尾`"]);
    expect(r.missing).toEqual([]);
  });

  it("圖檔在清單、引文、句子中間也轉成 images/", async () => {
    const md = ["- ![圖一](figures/a.svg)", "> 見 ![圖一](figures/a.svg)。", "![沒有的圖](figures/none.svg)"].join("\n");
    const r = await transformNote(md, { "figures/a.svg": "<svg/>" }, renderer);
    expect(r.text.split("\n")).toEqual(["- ![圖一](images/a.png)", "> 見 ![圖一](images/a.png)。", "![沒有的圖](figures/none.svg)"]);
    expect(r.files.map((f) => f.path)).toEqual(["images/a.png", "images/_source/a.svg"]);
  });

  it("複製失敗時只換掉那一段，引文符號與同一行的文字照留", async () => {
    const failing: AttemptMedia = {
      exists: async () => true,
      url: async () => ({ url: "", release: () => undefined }),
      blob: async () => {
        throw new Error("磁碟空間不足");
      },
    };
    const item: CollectedAttempt = {
      unit: { session: { kind: "notes", node: "n" }, dirs: ["n"], crumbs: ["n"] },
      meta: { id: "1", name: "第 1 刷", createdAt: "2026-11-20T00:00:00Z" } as AttemptMeta,
      attempt: { markdown: "> 先看 ![心音](media/a.mp4) 再回答", figures: {}, chat: [], checkpoints: [] } as unknown as Attempt,
      records: [],
      media: failing,
    };
    const files = new Map<string, unknown>();
    const r = await exportMarkdown({
      pack: { title: "t" },
      items: [item],
      full: false,
      sink: { begin: async (n) => n, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
      renderer: { svgToPng: async () => null, blockSvg: async () => null },
    });
    expect(String(files.get("n/第 1 刷/note.md"))).toBe("> 先看 🎬 心音（影片沒有匯出：磁碟空間不足） 再回答");
    expect(r.warnings).toEqual(["n/第 1 刷：影片 a.mp4 沒有匯出（磁碟空間不足；筆記裡改成文字說明）"]);
  });
});

// ---------------------------------------------------------------------------
// #3（Q69）直接的影音檔網址：# 後面整段拿掉，起訖照白板的寫回去
// ---------------------------------------------------------------------------

describe("#3 影音檔網址的其他片段參數", () => {
  const URL_WITH_XYWH = "https://cdn.example.com/a.mp4#t=10,20&xywh=10,10,160,90";

  it("拿掉整段 #，打開時帶上白板的起訖", () => {
    expect(splitOwnRange(URL_WITH_XYWH)).toEqual({ url: "https://cdn.example.com/a.mp4", start: 10, end: 20 });
    const ref = parseVideoLine(`![片段](${URL_WITH_XYWH})`)!;
    expect(ref).toEqual({ caption: "片段", src: "https://cdn.example.com/a.mp4", online: true, start: 10, end: 20 });
    expect(onlineOpen(ref).url).toBe("https://cdn.example.com/a.mp4#t=10,20");
    // 原本帶著一般錨點（沒有時間）的影音檔：設了起訖也加得上去
    expect(onlineOpen({ caption: "", src: "https://cdn.example.com/b.mp4#intro", online: true, start: 30 }).url).toBe("https://cdn.example.com/b.mp4#t=30");
  });

  it("影片視窗：帶入 10～20 秒，存檔後打開的網址也是 10～20 秒", async () => {
    const source: WhiteboardVideo = { media: async () => null, importFile: async () => "media/x.mp4" };
    const saved: VideoRef[] = [];
    await act(async () => root!.render(createElement(VideoDialog, { source, onSave: (r) => void saved.push(r), onClose: () => undefined })));
    await click(button("線上影片網址"));
    await type(document.querySelector<HTMLInputElement>("input.full")!, URL_WITH_XYWH);
    expect(fields().map((f) => f.value)).toEqual(["", "0:10", "0:20"]);
    await click(button("完成並存檔"));
    expect(saved).toEqual([{ caption: "", src: "https://cdn.example.com/a.mp4", online: true, start: 10, end: 20 }]);
    expect(onlineOpen(saved[0]).url).toBe("https://cdn.example.com/a.mp4#t=10,20");
  });
});
