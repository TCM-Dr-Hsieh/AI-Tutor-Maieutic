/** 上下文的管理與 AI 塗鴉牆（SPEC §12.8）。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectiveLimit, estimateTokens, historyKeep, needsCacheMarkers, trimToolResults, withCacheMarkers, type StepRecord } from "./context";
import type { ChatMsg } from "./openrouter";
import { runAgentTurn, type HistoryTurn } from "./loop";
import { turnMessageText } from "./prompt";
import { editDiff, executeTool, LATEST_BOARD_NOTE, type WhiteboardHost } from "./tools";
import { Vfs } from "./vfs";
import { MemoryStore } from "../storage/memory";
import { readText } from "../storage/fs";
import { readScratchpad, scratchpadAccess, scratchpadForPrompt, SCRATCHPAD_MAX_CHARS, SCRATCHPAD_SOFT_CHARS } from "../session/scratchpad";

describe("對話歷史分批移除、門檻、估算", () => {
  it("16 輪以內全帶；之後每滿 16 輪一次移掉最舊的 8 輪", () => {
    expect([0, 8, 15, 16, 17, 23, 24, 40].map(historyKeep)).toEqual([0, 8, 15, 8, 9, 15, 8, 8]);
  });
  it("有效門檻 = min(設定, 模型長度 × 80%)", () => {
    expect(effectiveLimit(128000, 64000)).toBe(51200);
    expect(effectiveLimit(128000, undefined)).toBe(128000);
    expect(effectiveLimit(undefined, 1000000)).toBe(128000);
  });
  it("估算：中文一個字 1、其他每 4 個字元 1", () => {
    expect(estimateTokens("細胞膜")).toBe(3);
    expect(estimateTokens("abcdefgh")).toBe(2);
  });
});

describe("同一輪：修剪、快取標記", () => {
  it("超過門檻 70% 時從最舊的換掉，降到 50% 以下；最近 2 個一定保留", () => {
    const big = "字".repeat(1000);
    const msgs: ChatMsg[] = Array.from({ length: 5 }, () => ({ role: "tool", content: big }) as ChatMsg);
    const records: StepRecord[] = msgs.map((_, i) => ({ index: i, label: `第 ${i + 1} 步 讀 /a.md 第 1–40 行` }));
    expect(trimToolResults(msgs, records, 5000, 10000).trimmed).toBe(0);
    // 每個約 1000 token：5020 → 換掉 3 個降到 3000（門檻 6000 的 50%）以下
    const r = trimToolResults(msgs, records, 5020, 6000);
    expect(r.trimmed).toBe(3);
    expect(r.estimate).toBeLessThanOrEqual(3000);
    expect(msgs[0].content).toBe("（第 1 步 讀 /a.md 第 1–40 行：結果已省略以節省空間；需要時再執行一次）");
    // 再怎麼超過，最近 2 個也不換
    expect(trimToolResults(msgs, records, 99999, 1000).trimmed).toBe(0);
    expect([msgs[3].content, msgs[4].content]).toEqual([big, big]);
  });

  it("最近 2 個工具結果那一步產生的圖片也一起保留（例如連續看兩段影片）", () => {
    const big = "字".repeat(1000);
    // 第 1 步：結果＋圖片；第 2 步：結果＋圖片；第 3 步：結果＋圖片
    const msgs: ChatMsg[] = Array.from({ length: 6 }, () => ({ role: "tool", content: big }) as ChatMsg);
    const records: StepRecord[] = [1, 2, 3].flatMap((step) => [
      { index: (step - 1) * 2, label: `第 ${step} 步 看影片`, step },
      { index: (step - 1) * 2 + 1, label: `第 ${step} 步產生的圖片`, step, media: true },
    ]);
    trimToolResults(msgs, records, 99999, 1000);
    // 第 2、3 步的結果與圖片都留著；第 1 步的換掉
    expect(msgs.map((m) => m.content === big)).toEqual([false, false, true, true, true, true]);
  });

  it("快取標記：Claude 這類模型才加；不改原本的訊息", () => {
    expect(needsCacheMarkers("anthropic/claude-sonnet-5")).toBe(true);
    expect(needsCacheMarkers("deepseek/deepseek-v4.1-flash-1017")).toBe(false);
    const msgs: ChatMsg[] = [
      { role: "system", content: "系統" },
      { role: "user", content: [{ type: "text", text: "講義" }, { type: "image_url", image_url: { url: "data:x" } }] },
    ];
    const out = withCacheMarkers(msgs, [0, 1]);
    expect(out[0].content).toEqual([{ type: "text", text: "系統", cache_control: { type: "ephemeral" } }]);
    expect(out[1].content).toEqual([{ type: "text", text: "講義", cache_control: { type: "ephemeral" } }, { type: "image_url", image_url: { url: "data:x" } }]);
    expect(msgs[0].content).toBe("系統");
  });
});

describe("這一輪的訊息與改白板的回傳", () => {
  it("順序：附件 → 紅筆 → diff 時間軸 → 這一輪開始時的白板（供比對）→ 模式與學生的訊息", () => {
    const t = turnMessageText({ mode: "chat", userText: "問題", numberedBoard: "1| 白板", timeline: "時間軸", redPen: "紅筆", attachments: "附件", turnContext: "今天" });
    expect(t).toContain("【這一輪開始時的白板（附行號）】（供比對；這一輪改過之後，修改請用最後面【目前的白板】的行號）\n1| 白板");
    const order = ["今天", "附件", "紅筆", "時間軸", "【這一輪開始時的白板", "【模式】", "【學生的訊息】"].map((s) => t.indexOf(s));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(t.endsWith("【學生的訊息】\n問題")).toBe(true);
  });

  it("改白板後：只回傳這次的修改（新的行號），註明最新的白板在最後面", async () => {
    expect(editDiff("a\nb\nc", "a\nB\nc\nd")).toBe("- （刪除）b\n+ 2: B\n+ 4: d");
    let md = "第一行\n第二行";
    const host = { getMarkdown: () => md, applyAgentEdit: (m: string) => void (md = m), getLineSources: () => [] } as unknown as WhiteboardHost;
    const r = await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 2, content: "新的一行" }] }, host, { mode: "chat", boardEdits: 0 });
    expect(r.content).toContain("這次的修改（行號是修改後的）：\n+ 2: 新的一行");
    expect(r.content).toContain(LATEST_BOARD_NOTE);
    expect(r.content).not.toContain("1| 第一行");
  });
});

describe("一輪實際跑起來", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** calls：每一步模型要呼叫的工具；回傳每次請求的 body */
  async function run(opts: { calls: Array<{ name: string; args: Record<string, unknown> }>; history?: HistoryTurn[]; model?: string; contextLimit?: number; contextLength?: number; usage?: Record<string, unknown>; usageAt?: (n: number) => Record<string, unknown> | undefined; host: WhiteboardHost }) {
    const bodies: Array<{ messages: ChatMsg[] }> = [];
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: opts.model ?? "m", context_length: opts.contextLength, supported_parameters: ["tools"] }] }), { status: 200 });
        bodies.push(JSON.parse(String(init?.body)));
        const c = opts.calls[Math.min(n++, opts.calls.length - 1)];
        const call = { id: `c${n}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } };
        return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] } }], usage: opts.usageAt ? opts.usageAt(n) : opts.usage }), { status: 200 });
      }),
    );
    const res = await runAgentTurn({
      llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
      model: opts.model ?? "m",
      protocol: "native",
      maxSteps: opts.calls.length,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history: opts.history ?? [],
      mode: "chat",
      userText: "教我",
      timeline: "",
      contextLimit: opts.contextLimit,
      host: opts.host,
    });
    return { res, bodies };
  }
  const reply = { name: "reply", args: { message: "好的" } };
  const big = Array.from({ length: 400 }, (_, i) => `第 ${i + 1} 行 ${"字".repeat(30)}`).join("\n");
  const vfs = () => new Vfs([async () => ({ files: [{ path: "/a.md", text: async () => big }], dirs: [] })], 100000);

  it("對話超過 16 輪：只帶最近幾輪，並告訴 AI 怎麼讀更早的", async () => {
    const history: HistoryTurn[] = Array.from({ length: 20 }, (_, i) => ({ user: `問題 ${i + 1}`, mode: "chat", reply: `回答 ${i + 1}`, actions: [] }));
    const { bodies } = await run({ calls: [reply], history, host: { getMarkdown: () => "", vfs: vfs() } as unknown as WhiteboardHost });
    const text = JSON.stringify(bodies[0].messages);
    expect(text).not.toContain("問題 8\\n");
    expect(text).toContain("問題 9");
    expect(text).toContain("上面只附了最近 12 輪對話，更早還有 8 輪");
  });

  it("改三次白板：前面的訊息只往後加、不改；開始時的白板留著供比對，最後面是最新的（沒改過時不重複）", async () => {
    let md = "第一行";
    const host = { getMarkdown: () => md, applyAgentEdit: (m: string) => void (md = m), getLineSources: () => [] } as unknown as WhiteboardHost;
    const edit = (line: number, content: string) => ({ name: "edit_whiteboard", args: { operations: [{ op: "insert", line, content }] } });
    const { bodies } = await run({ calls: [edit(2, "第二行"), edit(3, "第三行"), edit(4, "第四行"), reply], host });
    const lines = ["第一行", "第二行", "第三行", "第四行"];
    for (const [k, body] of bodies.entries()) {
      const turn = JSON.stringify(body.messages.find((m) => typeof m.content === "string" && m.content.includes("【學生的訊息】")));
      const tail = JSON.stringify(body.messages[body.messages.length - 1]);
      // 這一輪的訊息裡一直是開始時的白板（只有第一行）
      expect(turn).toContain("【這一輪開始時的白板（附行號）】");
      expect(turn).toContain("1| 第一行");
      expect(turn).not.toContain("第二行");
      if (k === 0) {
        // 還沒改過：最後面只註明相同，不重複整份白板
        expect(tail).toContain("和上面【這一輪開始時的白板（附行號）】相同");
        expect(tail).not.toContain("1| 第一行");
      } else {
        expect(tail).toContain("【目前的白板（附行號）：這一輪改過");
        expect(tail).toContain(`${k + 1}| ${lines[k]}`);
      }
      // 最後面的塗鴉牆與白板不存進訊息：只出現在最後一則
      const trailers = body.messages.filter((m) => /和上面【這一輪開始時的白板（附行號）】相同|【目前的白板（附行號）：這一輪改過/.test(JSON.stringify(m)));
      expect(trailers).toEqual([body.messages[body.messages.length - 1]]);
      // 前一次送出的訊息（最後一則以外）原封不動地出現在這一次的開頭：快取不會中斷
      if (k > 0) {
        const prev = bodies[k - 1].messages.slice(0, -1);
        expect(body.messages.slice(0, prev.length)).toEqual(prev);
      }
    }
  });

  it("上下文接近門檻：較早的讀檔結果換成一行說明，步驟紀錄註明", async () => {
    const read = (start: number) => ({ name: "read", args: { path: "/a.md", start_line: start } });
    const { res, bodies } = await run({ calls: [read(1), read(100), read(200), read(300), reply], contextLimit: 16000, contextLength: 20000, host: { getMarkdown: () => "", vfs: vfs() } as unknown as WhiteboardHost });
    expect(res.trace.some((t) => /上下文接近上限，省略了 \d+ 個較早的工具結果/.test(t.title))).toBe(true);
    const lastTools = bodies[bodies.length - 1].messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(lastTools[0]).toBe("（第 1 步 讀 /a.md（全文 400 行）：結果已省略以節省空間；需要時再執行一次）");
    expect(lastTools[lastTools.length - 1]).not.toContain("已省略");
  });

  it("Claude 加快取標記；步驟紀錄顯示 token 數與快取命中", async () => {
    const host = { getMarkdown: () => "", vfs: vfs() } as unknown as WhiteboardHost;
    const { res, bodies } = await run({ calls: [{ name: "list", args: {} }, reply], model: "anthropic/claude-x", usage: { prompt_tokens: 12345, prompt_tokens_details: { cached_tokens: 10000 } }, host });
    expect(JSON.stringify(bodies[0].messages[0])).toContain("cache_control");
    expect(JSON.stringify(bodies[0].messages[1])).toContain("cache_control");
    expect(res.trace.find((t) => t.kind === "tool")?.title).toContain("（上下文 12,345 tokens，快取命中 10,000）");
    const { bodies: plain } = await run({ calls: [reply], model: "deepseek/x", host });
    expect(JSON.stringify(plain[0].messages)).not.toContain("cache_control");
  });

  it("這一輪最後一次請求沒有回報用量：「上一次請求」不顯示前一步的數字（第二輪複查）", async () => {
    const host = { getMarkdown: () => "", vfs: vfs() } as unknown as WhiteboardHost;
    const { res } = await run({ calls: [{ name: "list", args: {} }, reply], usageAt: (n) => (n === 1 ? { prompt_tokens: 12345 } : undefined), host });
    expect(res.lastPromptTokens).toBeUndefined();
    const { res: both } = await run({ calls: [{ name: "list", args: {} }, reply], usageAt: (n) => ({ prompt_tokens: 12000 + n }), host });
    expect(both.lastPromptTokens).toBe(12002);
  });

  it("中間一步沒有回報用量：之後照全部的訊息估算（不會只用更早那一步的數字而少算，該修剪時沒修剪）", async () => {
    const read = (start: number) => ({ name: "read", args: { path: "/a.md", start_line: start } });
    const { res } = await run({ calls: [read(1), read(100), read(200), read(300), reply], usageAt: (n) => (n === 1 ? { prompt_tokens: 100 } : undefined), contextLimit: 16000, contextLength: 20000, host: { getMarkdown: () => "", vfs: vfs() } as unknown as WhiteboardHost });
    expect(res.trace.some((t) => /上下文接近上限，省略了 \d+ 個較早的工具結果/.test(t.title))).toBe(true);
  });
});

describe("AI 塗鴉牆", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("append 追加、rewrite 取代；太長時拒絕，檔案不變；停止後不寫入", async () => {
    const store = new MemoryStore();
    const pad = scratchpadAccess(store, "d", () => undefined);
    await pad.update("append", "- 計畫：先問定義");
    await pad.update("append", "- 誤解：把膜當成牆");
    expect(await readScratchpad(store, "d")).toBe("- 計畫：先問定義\n- 誤解：把膜當成牆");
    expect((await pad.update("rewrite", "- 只剩一項")).summary).toBe("整理塗鴉牆");
    expect((await pad.update("append", "x".repeat(SCRATCHPAD_MAX_CHARS))).content).toContain("請改用 rewrite");
    expect((await pad.update("delete", "x")).ok).toBe(false);
    expect(await readScratchpad(store, "d")).toBe("- 只剩一項");
    const stopped = scratchpadAccess(store, "e", () => {
      throw new DOMException("已停止", "AbortError");
    });
    await expect(stopped.update("append", "不該寫入")).rejects.toMatchObject({ name: "AbortError" });
    expect(await readScratchpad(store, "e")).toBe("");
  });

  it("每一輪附上目前的內容與字數；超過門檻提醒整理", () => {
    expect(scratchpadForPrompt("")).toContain("（空白）");
    expect(scratchpadForPrompt("x".repeat(SCRATCHPAD_SOFT_CHARS + 1))).toContain("rewrite");
    expect(scratchpadForPrompt("- a")).not.toContain("rewrite");
  });

  it("步驟紀錄不記塗鴉牆的內容；塗鴉牆每一步都附在最後，而且是最新的", async () => {
    let n = 0;
    const lastMessages: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        const msgs = (JSON.parse(String(init?.body)) as { messages: ChatMsg[] }).messages;
        lastMessages.push(JSON.stringify(msgs[msgs.length - 1]));
        n++;
        const call =
          n === 1
            ? { id: "c1", type: "function", function: { name: "update_scratchpad", arguments: JSON.stringify({ mode: "append", text: "秘密計畫：答案是 42" }) } }
            : { id: "c2", type: "function", function: { name: "reply", arguments: JSON.stringify({ message: "我們先看定義。" }) } };
        return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] } }] }), { status: 200 });
      }),
    );
    const store = new MemoryStore();
    const host = { getMarkdown: () => "", getLineSources: () => [], scratchpad: scratchpadAccess(store, "d", () => undefined) } as unknown as WhiteboardHost;
    const res = await runAgentTurn({ llm: { apiKey: "k", baseUrl: "https://example.invalid/v1" }, model: "m", protocol: "native", maxSteps: 3, context: { system: "s", text: "講義", ack: "ok", images: [] }, history: [], mode: "chat", userText: "教我", timeline: "", scratchpad: "- 舊的計畫", host });
    expect(JSON.stringify(res.trace)).not.toContain("秘密計畫");
    expect(res.actions).toContain("更新塗鴉牆");
    // 第 1 步：這一輪開始時的內容；第 2 步：這一輪剛改過的內容
    expect(lastMessages[0]).toContain("【你的塗鴉牆：最新內容");
    expect(lastMessages[0]).toContain("- 舊的計畫");
    expect(lastMessages[1]).toContain("秘密計畫：答案是 42");
    expect(await readText(store, "d/scratchpad.md")).toContain("秘密計畫");
  });
});
