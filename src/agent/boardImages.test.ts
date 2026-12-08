/** 白板上的圖給 AI 的方式（SPEC §12.6，2026-12-08 使用者回報）：學生剛放上白板的圖跟著訊息、view 看得到白板的圖、提示詞寫明 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOARD_IMAGE_MAX, boardFigurePath, boardImagesNote, lastTurnTime, newBoardImages, renderBoardImages, type BoardImage } from "./boardImages";
import { fixedTokens, IMAGES_DROPPED_TRACE, runAgentTurn, type RunOptions } from "./loop";
import { TOOL_DEFS, executeTool, type WhiteboardHost } from "./tools";
import { LlmError, type ChatMsg } from "./openrouter";
import { Vfs } from "./vfs";
import { buildSystemPrompt, type SessionPromptInput } from "./sessionPrompt";
import { mentorSystemPrompt } from "../mentor/prompt";
import { wrapFigure, type FigureMeta } from "../figure/svgFile";
import type { ChatMessage } from "../session/types";

const BODY = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image href="data:image/jpeg;base64,AAAA" width="10" height="10"/></svg>';
const fig = (meta: Partial<FigureMeta> = {}) =>
  wrapFigure(BODY, { format: "wb-figure", version: 1, origin: "import", caption: "照片", createdBy: "student", createdAt: "2026-12-08T10:00:00.000Z", ...meta } as FigureMeta);
const NL = String.fromCharCode(10);
const lines = (...l: string[]) => l.join(NL);

describe("學生剛放上白板的圖：哪些要附", () => {
  const figures: Record<string, string> = {
    "figures/img-a.svg": fig({ createdAt: "2026-12-08T10:05:00.000Z" }),
    "figures/img-old.svg": fig({ createdAt: "2026-12-08T09:00:00.000Z" }),
    "figures/fig-sketch.svg": fig({ origin: "editor", createdAt: "2026-12-08T10:06:00.000Z" }),
    "figures/img-ai.svg": fig({ createdBy: "agent", createdAt: "2026-12-08T10:07:00.000Z" }),
    "figures/page-1.svg": fig({ origin: "page", createdAt: "2026-12-08T10:08:00.000Z" }),
    "figures/img-lec.svg": fig({ origin: "lecture", createdAt: "2026-12-08T10:09:00.000Z" }),
    "figures/fig-dsl.svg": fig({ origin: "dsl", createdAt: "2026-12-08T10:10:00.000Z" }),
    "figures/img-gone.svg": fig({ createdAt: "2026-12-08T10:11:00.000Z" }),
    "figures/img-b.svg": fig({ createdAt: "2026-12-08T10:12:00.000Z" }),
    // 插入 PDF 轉成文字時從頁面裁下來的（子 agent 複查 P2）、學生按 🪄 AI 微調的結果
    "figures/img-pdfcut.svg": fig({ pdfPages: true, createdAt: "2026-12-08T10:13:00.000Z" }),
    "figures/img-refined.svg": fig({ origin: "ai-image", createdAt: "2026-12-08T10:14:00.000Z" }),
  };
  const get = (p: string) => figures[p];
  const board = lines(
    "# 筆記",
    "![我的照片](figures/img-b.svg)",
    "文字",
    "![舊的](figures/img-old.svg)",
    "![手繪](figures/fig-sketch.svg)",
    "![AI 畫的](figures/img-ai.svg)",
    "![第 1 頁](figures/page-1.svg)",
    "![講義的圖](figures/img-lec.svg)",
    "![函數圖](figures/fig-dsl.svg)",
    "![IMG_1234](figures/img-a.svg)",
    "![又一次](figures/img-b.svg)",
    "![PDF 裡的圖](figures/img-pdfcut.svg)",
    "![微調過](figures/img-refined.svg)",
  );

  it("上一輪之後學生放的：插入的圖片、圖案視窗畫的；照白板上的順序，同一張只算一次", () => {
    expect(newBoardImages(board, get, "2026-12-08T10:00:00.000Z")).toEqual([
      { path: "figures/img-b.svg", caption: "我的照片" },
      { path: "figures/fig-sketch.svg", caption: "手繪" },
      { path: "figures/img-a.svg", caption: "IMG_1234" },
    ]);
  });

  it("還沒對話過、上一輪的時間讀不懂：白板上學生放的都算", () => {
    const all = ["figures/img-b.svg", "figures/img-old.svg", "figures/fig-sketch.svg", "figures/img-a.svg"];
    expect(newBoardImages(board, get, undefined).map((b) => b.path)).toEqual(all);
    expect(newBoardImages(board, get, "不是時間").map((b) => b.path)).toEqual(all);
  });

  it("白板上沒有顯示成圖的不算：程式碼區塊、$$ 公式區塊裡的寫法（照白板判斷圖片區塊的規則；另一個 AI 審查 P2）", () => {
    const b = lines(
      "```",
      "![程式碼裡](figures/img-a.svg)",
      "```",
      "$$",
      "![公式裡](figures/img-b.svg)",
      "$$",
      "~~~md",
      "![另一種程式碼](figures/fig-sketch.svg)",
      "~~~",
      "![白板上的](figures/img-old.svg)",
    );
    expect(newBoardImages(b, get, undefined)).toEqual([{ path: "figures/img-old.svg", caption: "白板上的" }]);
  });

  it("剛好在上一輪的時間、建立時間讀不懂、讀不到圖檔：不算", () => {
    const odd = { "figures/x.svg": fig({ createdAt: "2026-12-08T10:00:00.000Z" }), "figures/y.svg": fig({ createdAt: "不是時間" }) };
    const b = lines("![x](figures/x.svg)", "![y](figures/y.svg)", "![z](figures/z.svg)");
    expect(newBoardImages(b, (p) => odd[p as keyof typeof odd], "2026-12-08T10:00:00.000Z")).toEqual([]);
  });

  it("圖說空白時用圖檔裡的圖說", () => {
    expect(newBoardImages("![](figures/img-a.svg)", get, undefined)).toEqual([{ path: "figures/img-a.svg", caption: "照片" }]);
  });
});

describe("上一輪和 AI 對話的時間", () => {
  const msg = (m: Partial<ChatMessage>): ChatMessage => ({ id: Math.random().toString(36), role: "user", text: "x", time: "", ...m });
  it("最後一個有回覆的學生訊息；評分、紅筆、口試、出錯的不算", () => {
    const chat = [
      msg({ time: "t1" }),
      msg({ role: "assistant", time: "t1r" }),
      msg({ time: "t2", mode: "review" }),
      msg({ role: "assistant", time: "t2r" }),
      msg({ time: "t3", mode: "assess" }),
      msg({ role: "assistant", time: "t3r", assessment: {} as never }),
      msg({ time: "t4", quiz: { id: "q", n: 1, kind: "answer" } }),
      msg({ role: "assistant", time: "t4r", quiz: { id: "q", n: 1, kind: "examiner" } }),
      msg({ time: "t5" }),
      msg({ role: "assistant", time: "t5r", error: true }),
      msg({ time: "t6", mode: "quiz" }),
      msg({ role: "assistant", time: "t6r" }),
    ];
    expect(lastTurnTime(chat)).toBe("t1");
    // 按 ⏹ 停止的也不算（圖可能還沒送到 AI；子 agent 複查 P3）
    expect(lastTurnTime([...chat, msg({ time: "t7" }), msg({ role: "assistant", time: "t7r", stopped: true })])).toBe("t1");
    expect(lastTurnTime([...chat, msg({ time: "t7" }), msg({ role: "assistant", time: "t7r", stopped: true }), msg({ time: "t9" }), msg({ role: "assistant", time: "t9r" })])).toBe("t9");
    // 還沒有回覆的（這一輪剛送出的）不算
    expect(lastTurnTime([...chat, msg({ time: "t8" })])).toBe("t1");
    expect(lastTurnTime([])).toBeUndefined();
    // 一般的訊息後面接的是評分、口試的回覆：也不算
    expect(lastTurnTime([msg({ time: "a" }), msg({ role: "assistant", time: "ar" }), msg({ time: "b" }), msg({ role: "assistant", time: "br", assessment: {} as never })])).toBe("a");
    expect(lastTurnTime([msg({ time: "a" }), msg({ role: "assistant", time: "ar" }), msg({ time: "b" }), msg({ role: "assistant", time: "br", quiz: { id: "q", n: 1, kind: "examiner" } })])).toBe("a");
    // 評分、口試的回答，後面接的回覆被停止了（沒有評分、口試的內容）：也不算
    expect(lastTurnTime([msg({ time: "a" }), msg({ role: "assistant", time: "ar" }), msg({ time: "b", mode: "assess" }), msg({ role: "assistant", time: "br", stopped: true })])).toBe("a");
    expect(lastTurnTime([msg({ time: "a" }), msg({ role: "assistant", time: "ar" }), msg({ time: "b", quiz: { id: "q", n: 1, kind: "answer" } }), msg({ role: "assistant", time: "br", stopped: true })])).toBe("a");
  });
});

describe("轉成圖片：最多 4 張", () => {
  it("照順序轉前 4 張；轉不出來的不附；其他的不轉", async () => {
    const list = Array.from({ length: 6 }, (_, i) => ({ path: `figures/img-${i}.svg`, caption: `圖 ${i}` }));
    const asked: string[] = [];
    const out = await renderBoardImages(list, (p) => `<svg>${p}</svg>`, async (svg) => {
      asked.push(svg);
      if (svg.includes("img-1")) throw new Error("壞掉");
      return `data:image/png;base64,${svg.length}`;
    });
    expect(BOARD_IMAGE_MAX).toBe(4);
    expect(asked).toHaveLength(4);
    expect(out.map((b) => !!b.dataUrl)).toEqual([true, false, true, true, false, false]);
    expect(out.map((b) => b.path)).toEqual(list.map((b) => b.path));
  });

  it("讀不到圖檔、轉出來是空的：不附", async () => {
    const out = await renderBoardImages([{ path: "figures/x.svg", caption: "x" }], () => undefined, async () => "data:image/png;base64,X");
    expect(out[0].dataUrl).toBeUndefined();
    const empty = await renderBoardImages([{ path: "figures/x.svg", caption: "x" }], () => "<svg/>", async () => null);
    expect(empty[0]).toEqual({ path: "figures/x.svg", caption: "x" });
  });
});

describe("【學生剛放上白板的圖】的說明", () => {
  const list = [
    { path: "figures/img-a.svg", caption: "IMG_1234", dataUrl: "data:image/png;base64,A" },
    { path: "figures/img-b.svg", caption: "手繪" },
  ];
  it("能讀圖：寫明附了哪幾張，沒附的用 view_figure 看；裡面是原本的圖片", () => {
    const t = boardImagesNote(list, true);
    expect(t.startsWith("【學生剛放上白板的圖】")).toBe(true);
    expect(t).toContain("不是要讀的 SVG 原始碼");
    expect(t).toContain("- figures/img-a.svg「IMG_1234」：附在這則訊息");
    expect(t).toContain("- figures/img-b.svg「手繪」：沒有附，要看用 view_figure");
  });
  it("不能讀圖：不說有附；學生問到時才請他換模型", () => {
    const t = boardImagesNote(list, false);
    expect(t).not.toContain("附在這則訊息");
    expect(t).toContain("- figures/img-a.svg「IMG_1234」");
    expect(t).toContain("目前的模型無法讀圖");
    expect(t).toContain("學生問到這些圖時");
  });
  it("沒有圖：空字串", () => {
    expect(boardImagesNote([], true)).toBe("");
  });
});

describe("一輪實際跑起來：學生剛放上白板的圖跟著這一則訊息", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function run(images: boolean, boardImages: Array<{ path: string; caption: string; dataUrl?: string }>) {
    const bodies: Array<{ messages: ChatMsg[] }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/models"))
          return new Response(JSON.stringify({ data: [{ id: "m", supported_parameters: ["tools"], architecture: { input_modalities: images ? ["text", "image"] : ["text"] } }] }), { status: 200 });
        bodies.push(JSON.parse(String(init?.body)));
        const call = { id: "c1", type: "function", function: { name: "reply", arguments: JSON.stringify({ message: "好" }) } };
        return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] } }] }), { status: 200 });
      }),
    );
    await runAgentTurn({
      llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
      model: "m",
      protocol: "native",
      maxSteps: 1,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history: [],
      mode: "chat",
      userText: "這張圖是什麼？",
      timeline: "",
      boardImages,
      host: { getMarkdown: () => "![IMG_1234](figures/img-a.svg)" } as unknown as WhiteboardHost,
    });
    // 這一輪的訊息（最後面另外附的是最新的白板）
    return bodies[0].messages.find((m) => JSON.stringify(m.content).includes("【學生的訊息】"))!;
  }

  it("能讀圖：圖片附在學生的訊息後面，說明在學生的訊息前面", async () => {
    const turn = await run(true, [
      { path: "figures/img-a.svg", caption: "IMG_1234", dataUrl: "data:image/png;base64,A" },
      { path: "figures/img-b.svg", caption: "手繪" },
    ]);
    expect(Array.isArray(turn.content)).toBe(true);
    const parts = turn.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    const text = parts[0].text!;
    expect(text.indexOf("【學生剛放上白板的圖】")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("【學生剛放上白板的圖】")).toBeLessThan(text.indexOf("【學生的訊息】"));
    expect(parts.filter((p) => p.type === "image_url").map((p) => p.image_url!.url)).toEqual(["data:image/png;base64,A"]);
    expect(parts.some((p) => p.type === "text" && p.text === "（圖片：學生剛放上白板的圖 figures/img-a.svg「IMG_1234」）")).toBe(true);
  });

  it("不能讀圖：不附圖，只有說明", async () => {
    const turn = await run(false, [{ path: "figures/img-a.svg", caption: "IMG_1234", dataUrl: "data:image/png;base64,A" }]);
    expect(typeof turn.content).toBe("string");
    expect(turn.content as string).toContain("【學生剛放上白板的圖】");
    expect(turn.content as string).toContain("目前的模型無法讀圖");
    // 不是「學生附上 n 張圖片」那一句（那是對話附件的，會每次請學生換模型）
    expect(turn.content as string).not.toContain("學生附上");
  });

  it("估算固定部分的大小：附上的圖也算（每張約 1000 token），說明的文字也算", () => {
    const base = { context: { system: "s", text: "講義", ack: "好", images: [] }, userText: "問", timeline: "", llm: {}, history: [], mode: "chat" } as unknown as RunOptions;
    const none = fixedTokens(base, "");
    const two = fixedTokens({ ...base, boardImages: [{ path: "figures/a.svg", caption: "a", dataUrl: "d" }, { path: "figures/b.svg", caption: "b", dataUrl: "d" }, { path: "figures/c.svg", caption: "c" }] }, "");
    const text = fixedTokens({ ...base, boardImages: [{ path: "figures/a.svg", caption: "a" }, { path: "figures/b.svg", caption: "b" }, { path: "figures/c.svg", caption: "c" }] }, "");
    expect(text).toBeGreaterThan(none);
    // 兩張附圖約 2000 token（說明的文字「附在這則訊息」比「沒有附…」短一點）
    expect(two - text).toBeGreaterThan(1900);
    expect(two - text).toBeLessThan(2100);
  });

  it("沒有新的圖：訊息照舊", async () => {
    const turn = await run(true, []);
    expect(typeof turn.content).toBe("string");
    expect(turn.content as string).not.toContain("【學生剛放上白板的圖】");
  });
});

describe("查不到模型能力、服務其實不收圖：拿掉圖重送（2026-12-09 起由 chatCompletion 統一處理，SPEC §12.6）", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** /models 回 404；請求有 image_url 就回 400（或 status）；failAt：第幾次請求（不管有沒有圖）回 400 */
  async function run(opts: { protocol: "native" | "auto" | "json"; boardImages?: BoardImage[]; userImages?: Array<{ label: string; dataUrl: string }>; status?: number; firstCall?: { name: string; args: Record<string, unknown> } }) {
    const bodies: Array<{ messages: ChatMsg[]; tools?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/models")) return new Response("not found", { status: 404 });
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        if (opts.firstCall && bodies.length === 1) {
          const call = { id: "c0", type: "function", function: { name: opts.firstCall.name, arguments: JSON.stringify(opts.firstCall.args) } };
          return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] } }] }), { status: 200 });
        }
        if (JSON.stringify(body).includes("image_url")) return new Response(JSON.stringify({ error: { message: "image input is not supported" } }), { status: opts.status ?? 400 });
        if (body.tools) {
          const call = { id: "c1", type: "function", function: { name: "reply", arguments: JSON.stringify({ message: "好" }) } };
          return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] } }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ thinking: "", action: "reply", action_input: { message: "好" }, next_step: "無" }) } }] }), { status: 200 });
      }),
    );
    const trace: string[] = [];
    const res = await runAgentTurn({
      llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
      model: "m",
      protocol: opts.protocol,
      maxSteps: 3,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history: [],
      mode: "chat",
      userText: "這張圖是什麼？",
      timeline: "",
      boardImages: opts.boardImages,
      userImages: opts.userImages,
      host: { getMarkdown: () => "![IMG_1234](figures/img-a.svg)", getFigure: () => fig(), svgToPng: async () => "data:image/png;base64,PNG" } as unknown as WhiteboardHost,
      onTrace: (t) => trace.push(t.title),
    });
    const turnOf = (b: { messages: ChatMsg[] }) => JSON.stringify(b.messages.find((m) => JSON.stringify(m.content).includes("【學生的訊息】")));
    return { res, bodies, trace, turnOf };
  }
  const img = [{ path: "figures/img-a.svg", caption: "IMG_1234", dataUrl: "data:image/jpeg;base64,A" }];

  it("原生協定：第一次帶圖被拒，拿掉圖換成說明重送；步驟紀錄寫明", async () => {
    const { res, bodies, trace, turnOf } = await run({ protocol: "native", boardImages: img });
    expect(res.reply).toBe("好");
    expect(bodies).toHaveLength(2);
    expect(turnOf(bodies[0])).toContain("image_url");
    expect(turnOf(bodies[1])).not.toContain("image_url");
    expect(turnOf(bodies[1])).toContain("這個模型不能看圖，沒有附上");
    expect(trace).toContain(IMAGES_DROPPED_TRACE);
    expect(res.trace.map((t) => t.title)).toContain(IMAGES_DROPPED_TRACE);
  });

  it("自動協定：服務不收圖時，同一個請求拿掉圖重送就好，不改用 JSON 協定", async () => {
    const { res, bodies, trace, turnOf } = await run({ protocol: "auto", boardImages: img });
    expect(res.reply).toBe("好");
    expect(bodies.map((b) => [b.tools !== undefined, turnOf(b).includes("image_url")])).toEqual([
      [true, true],
      [true, false],
    ]);
    expect(trace.some((t) => t.includes("改用 JSON 協定"))).toBe(false);
    expect(trace).toContain(IMAGES_DROPPED_TRACE);
  });

  /** 照順序回應：每次請求呼叫 answer(body, 第幾次)；/models 回 404 */
  function serve(answer: (body: { messages: ChatMsg[]; tools?: unknown }, n: number) => Response) {
    const bodies: Array<{ messages: ChatMsg[]; tools?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/models")) return new Response("not found", { status: 404 });
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        return answer(body, bodies.length);
      }),
    );
    return bodies;
  }
  const nativeCall = (name: string, args: Record<string, unknown>) =>
    new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }), { status: 200 });
  const jsonCall = (action: string, input: Record<string, unknown>) =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ thinking: "", action, action_input: input, next_step: "無" }) } }] }), { status: 200 });
  const reject = (message: string) => new Response(JSON.stringify({ error: { message } }), { status: 400 });
  const turnOpts = (extra: Partial<Parameters<typeof runAgentTurn>[0]>) => ({
    llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
    model: "m",
    protocol: "auto" as const,
    maxSteps: 4,
    context: { system: "系統", text: "講義", ack: "好", images: [] },
    history: [],
    mode: "chat" as const,
    userText: "這張圖是什麼？",
    timeline: "",
    host: { getMarkdown: () => "![IMG_1234](figures/img-a.svg)", getFigure: () => fig(), svgToPng: async () => "data:image/png;base64,PNG" } as unknown as WhiteboardHost,
    ...extra,
  });

  it("服務只拒絕原生工具（圖可以）：先試拿掉圖（照樣被拒、不記），再改用 JSON 協定、保留附圖（另一個 AI 第二次審查 P2）", async () => {
    const bodies = serve((b) => (b.tools ? reject("tools are not supported") : jsonCall("reply", { message: "看到了" })));
    const titles: string[] = [];
    const res = await runAgentTurn(turnOpts({ boardImages: img, onTrace: (t) => titles.push(t.title) }));
    expect(res.reply).toBe("看到了");
    expect(bodies).toHaveLength(3);
    expect(bodies[2].tools).toBeUndefined();
    expect(JSON.stringify(bodies[2].messages)).toContain("data:image/jpeg;base64,A");
    expect(titles).not.toContain(IMAGES_DROPPED_TRACE);
  });

  it("重送的那一次整輪照不能讀圖：view_figure 的圖、對話附件的圖都不送（另一個 AI 第二次審查 P2）", async () => {
    const bodies = serve((b, n) => {
      if (JSON.stringify(b).includes("image_url")) return reject("image input is not supported");
      // 重送之後：先看圖，再回覆
      return n <= 2 ? nativeCall("view_figure", { path: "figures/img-a.svg" }) : nativeCall("reply", { message: "好" });
    });
    const res = await runAgentTurn(turnOpts({ protocol: "native", boardImages: img, userImages: [{ label: "附件", dataUrl: "data:image/jpeg;base64,U" }] }));
    expect(res.reply).toBe("好");
    expect(JSON.stringify(bodies[0])).toContain("image_url");
    expect(bodies.slice(1).some((b) => JSON.stringify(b).includes("image_url"))).toBe(false);
    expect(bodies.length).toBeGreaterThanOrEqual(3);
  });

  it("重送沿用第一次的對話歷史處理：較早的對話不再摘要、存一次（另一個 AI 第二次審查 P3）", async () => {
    const history = Array.from({ length: 30 }, (_, i) => ({ user: `問題 ${i + 1} ${"字".repeat(400)}`, mode: "chat" as const, reply: `回答 ${i + 1} ${"字".repeat(400)}`, actions: [], id: `t${i + 1}` }));
    const count = async (withImages: boolean) => {
      serve((b) => (JSON.stringify(b).includes("image_url") ? reject("image input is not supported") : nativeCall("reply", { message: "好" })));
      const summarized: number[] = [];
      const saved: number[] = [];
      await runAgentTurn(
        turnOpts({
          protocol: "native",
          history,
          contextLimit: 16000,
          boardImages: withImages ? img : [],
          memory: {
            summary: null,
            summarize: async (_prev, turns, first) => {
              summarized.push(first + turns.length);
              return `摘要到第 ${first + turns.length - 1} 輪`;
            },
            save: async (s) => void saved.push(s.turns),
          },
        }),
      );
      return { summarized, saved };
    };
    const once = await count(false);
    const retried = await count(true);
    expect(once.summarized.length).toBeGreaterThan(0);
    expect(retried).toEqual(once);
  });

  it("JSON 協定：一樣拿掉白板的圖重送", async () => {
    const { res, bodies, trace, turnOf } = await run({ protocol: "json", boardImages: img });
    expect(res.reply).toBe("好");
    expect(trace).toContain(IMAGES_DROPPED_TRACE);
    expect(bodies).toHaveLength(2);
    expect(bodies.every((b) => b.tools === undefined)).toBe(true);
    expect(turnOf(bodies[1])).not.toContain("image_url");
  });

  it("對話附件的圖、做過工具之後才被拒：一樣拿掉圖重送（2026-12-09 起所有的圖都照這個規則）；401 不重送", async () => {
    const att = await run({ protocol: "native", userImages: [{ label: "附件", dataUrl: "data:image/jpeg;base64,U" }] });
    expect(att.res.reply).toBe("好");
    expect(att.bodies).toHaveLength(2);
    const later = await run({ protocol: "native", boardImages: img, firstCall: { name: "calculate", args: { expression: "1+1" } } });
    expect(later.res.reply).toBe("好");
    await expect(run({ protocol: "native", boardImages: img, status: 401 })).rejects.toThrow();
  });

  it("不能讀圖的模型（白板的圖本來就沒附）：被拒照舊出錯，不重送", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "m", supported_parameters: ["tools"], architecture: { input_modalities: ["text"] } }] }), { status: 200 });
        return new Response(JSON.stringify({ error: { message: "bad request" } }), { status: 400 });
      }),
    );
    const sent = vi.mocked(fetch).mock;
    await expect(
      runAgentTurn({
        llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
        model: "m",
        protocol: "native",
        maxSteps: 2,
        context: { system: "系統", text: "講義", ack: "好", images: [] },
        history: [],
        mode: "chat",
        userText: "問",
        timeline: "",
        boardImages: img,
        host: { getMarkdown: () => "" } as unknown as WhiteboardHost,
      }),
    ).rejects.toThrow("bad request");
    expect(sent.calls.filter((c) => !String(c[0]).endsWith("/models"))).toHaveLength(1);
  });

  it("重送也被拒：照舊是服務的錯誤（不是另外包一層）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/models")) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify({ error: { message: "always bad" } }), { status: 400 });
      }),
    );
    const err = await runAgentTurn({
      llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
      model: "m",
      protocol: "native",
      maxSteps: 2,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history: [],
      mode: "chat",
      userText: "問",
      timeline: "",
      boardImages: img,
      host: { getMarkdown: () => "" } as unknown as WhiteboardHost,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).status).toBe(400);
    expect(vi.mocked(fetch).mock.calls.filter((c) => !String(c[0]).endsWith("/models"))).toHaveLength(2);
  });

  it("沒有轉成圖片的白板圖（只有列出來）：不算有附；被拒照舊出錯，不重送", async () => {
    const listed = [{ path: "figures/img-a.svg", caption: "IMG_1234" }];
    const { bodies } = await run({ protocol: "native", boardImages: listed });
    expect(bodies).toHaveLength(1);
    // 服務因為別的原因拒收（請求裡沒有圖）：不重送
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (String(url).endsWith("/models") ? new Response("not found", { status: 404 }) : new Response(JSON.stringify({ error: { message: "bad" } }), { status: 400 }))),
    );
    await expect(
      runAgentTurn({
        llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
        model: "m",
        protocol: "native",
        maxSteps: 2,
        context: { system: "系統", text: "講義", ack: "好", images: [] },
        history: [],
        mode: "chat",
        userText: "問",
        timeline: "",
        boardImages: listed,
        host: { getMarkdown: () => "" } as unknown as WhiteboardHost,
      }),
    ).rejects.toThrow("bad");
    expect(vi.mocked(fetch).mock.calls.filter((c) => !String(c[0]).endsWith("/models"))).toHaveLength(1);
  });

  it("自動協定：401 這類不是內容的錯誤不改用 JSON 協定（拆出 rejectedRequest 時補的測試）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (String(url).endsWith("/models") ? new Response("not found", { status: 404 }) : new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 401 }))),
    );
    await expect(
      runAgentTurn({
        llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
        model: "m",
        protocol: "auto",
        maxSteps: 2,
        context: { system: "系統", text: "講義", ack: "好", images: [] },
        history: [],
        mode: "chat",
        userText: "問",
        timeline: "",
        host: { getMarkdown: () => "" } as unknown as WhiteboardHost,
      }),
    ).rejects.toThrow();
    expect(vi.mocked(fetch).mock.calls.filter((c) => !String(c[0]).endsWith("/models"))).toHaveLength(1);
  });
});

describe("view、read 收到這一刷白板的圖檔路徑", () => {
  const figures: Record<string, string> = { "figures/img-a.svg": fig() };
  const host = (vfsView = vi.fn()) =>
    ({
      getMarkdown: () => "",
      getFigure: (p: string) => figures[p],
      svgToPng: async () => "data:image/png;base64,PNG",
      vfs: { view: vfsView, read: vi.fn(async () => ({ ok: true, content: "VFS" })) } as unknown as Vfs,
    }) as unknown as WhiteboardHost;
  const turn = { mode: "chat" as const, boardEdits: 0, vfs: true };

  it("路徑認得：figures/x.svg、/this/figures/x.svg（其他資料夾的不算）", () => {
    expect(boardFigurePath("figures/img-a.svg")).toBe("figures/img-a.svg");
    expect(boardFigurePath("/figures/img-a.svg")).toBe("figures/img-a.svg");
    expect(boardFigurePath("/this/figures/img-a.svg")).toBe("figures/img-a.svg");
    expect(boardFigurePath("./figures/img-a.svg")).toBe("figures/img-a.svg");
    expect(boardFigurePath("/chapter/notes/a/figures/img-a.svg")).toBeNull();
    expect(boardFigurePath("/this/attachments/figures.svg")).toBeNull();
    expect(boardFigurePath("figures/sub/img-a.svg")).toBeNull();
    expect(boardFigurePath("figures/img-a.png")).toBeNull();
  });

  it("view：照 view_figure 看（回傳圖片），不是回「找不到」", async () => {
    for (const path of ["figures/img-a.svg", "/this/figures/img-a.svg"]) {
      const vfsView = vi.fn();
      const r = await executeTool("view", { path }, host(vfsView), turn);
      expect(r.ok).toBe(true);
      expect(r.images?.[0].dataUrl).toBe("data:image/png;base64,PNG");
      expect(r.content).toContain("圖檔 figures/img-a.svg，由學生建立");
      expect(vfsView).not.toHaveBeenCalled();
    }
  });

  it("view：其他筆記的 figures/ 照舊交給虛擬檔案系統", async () => {
    const vfsView = vi.fn(async () => ({ ok: true, content: "別的筆記的圖" }));
    const r = await executeTool("view", { path: "/chapter/notes/a/figures/img-a.svg" }, host(vfsView), turn);
    expect(vfsView).toHaveBeenCalled();
    expect(r.content).toBe("別的筆記的圖");
  });

  it("list、search 的 path 照舊交給虛擬檔案系統", async () => {
    const h = host();
    const vfs = h.vfs as unknown as Record<string, unknown>;
    vfs.search = vi.fn(async () => ({ ok: true, content: "搜尋結果" }));
    vfs.list = vi.fn(async () => ({ ok: true, content: "目錄" }));
    expect((await executeTool("search", { query: "x", path: "figures/img-a.svg" }, h, turn)).content).toBe("搜尋結果");
    expect((await executeTool("list", { path: "figures/img-a.svg" }, h, turn)).content).toBe("目錄");
  });

  it("read：說明是白板上的圖，請用 view_figure 看", async () => {
    const r = await executeTool("read", { path: "figures/img-a.svg" }, host(), turn);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("白板上的圖");
    expect(r.content).toContain("view_figure");
  });

  it("view 的說明寫明白板上的圖用什麼路徑", () => {
    expect(TOOL_DEFS.view.function.description).toContain("figures/x.svg");
  });
});

describe("提示詞寫明：白板上 figures/….svg 的圖用 view_figure 看", () => {
  const lesson: SessionPromptInput = { kind: "notes", pack: { title: "測", language: "zh-TW", subjectProfile: "science", audience: "高中" }, guidance: "", lecture: { title: "一講", objectives: ["目標"] } };
  const quick: SessionPromptInput = { ...lesson, quick: { intro: "", included: [], outlines: [], images: [], notes: [] } };
  it("家教（教學筆記、經典題目）、快速學習、總導師", () => {
    const problem: SessionPromptInput = { ...lesson, kind: "problem", problem: { title: "題", type: "計算", source: "自編", question: "1+1=?", answer: "2" } };
    for (const p of [buildSystemPrompt(lesson), buildSystemPrompt(problem), buildSystemPrompt(quick), mentorSystemPrompt()]) {
      const line = p.split(NL).find((l) => l.includes("figures/….svg"));
      expect(line).toBeDefined();
      expect(line).toContain("view_figure");
      expect(line).toContain("不要因為副檔名是 .svg 就說看不到");
      expect(line).toContain("【學生剛放上白板的圖】");
    }
  });
});

describe("接線：家教與總導師都附上學生剛放上白板的圖", () => {
  const src = (p: string) => readFileSync(p, "utf8");
  it("SessionView、MentorView：上一輪的時間 → 選圖 → 轉成圖片 → 交給這一輪", () => {
    for (const p of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) {
      const s = src(p);
      expect(s).toMatch(/lastTurnTime\(attRef\.current!?\.chat\)/);
      expect(s).toMatch(/renderBoardImages\(\s*newBoardImages\(board\.getText\(\), getFigure, since\), getFigure, \(svg\) => figureImageForAi\(stillFigureSvg\(svg\)\)\)/);
      expect(s).toMatch(/boardImages,\n/);
    }
  });
});
