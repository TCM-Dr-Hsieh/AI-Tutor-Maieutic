/**
 * 選用參數被拒時自動調整（SPEC §16.1，v1.0.2）：parallel_tool_calls、tool_choice 指定函式、response_format。
 * 錯誤的樣子照實測：NInfer（三個都不收，錯誤是物件、有 param）、LM Studio（不收後兩個，錯誤是字串）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCompletion, LlmError, type ChatMsg } from "./openrouter";
import { runAgentTurn } from "./loop";
import { executeTool, type TurnState, type WhiteboardHost } from "./tools";
import { Vfs } from "./vfs";
import { GUIDES } from "./guides";

afterEach(() => vi.unstubAllGlobals());

type Body = Record<string, unknown> & { messages: ChatMsg[] };
type Server = (body: Body) => { status: number; json: unknown };

const ok = (call?: string): { status: number; json: unknown } => ({
  status: 200,
  json: { choices: [{ message: call ? { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: call, arguments: '{"message":"好的"}' } }] } : { content: '{"action":"reply","action_input":{"message":"好的"}}' } }] },
});

/** NInfer：保證不了的參數一律拒絕（2026-12-02 實測的錯誤） */
const ninfer: Server = (b) => {
  if (b.parallel_tool_calls !== undefined)
    return { status: 400, json: { error: { code: "parallel_tool_calls_not_supported", message: "parallel_tool_calls=false requires the model to emit at most one tool call, which NInfer cannot guarantee while tools are enabled", param: "parallel_tool_calls", type: "invalid_request_error" } } };
  if (b.tool_choice !== undefined && b.tool_choice !== "auto" && b.tool_choice !== "none")
    return { status: 400, json: { error: { code: "tool_choice_not_supported", message: "tool_choice for function 'reply' requires that exact function to be called, which NInfer cannot guarantee", param: "tool_choice", type: "invalid_request_error" } } };
  if (b.response_format !== undefined && (b.response_format as { type?: string }).type !== "text")
    return { status: 400, json: { error: { message: 'this response_format requires constrained output, which NInfer cannot guarantee; only {"type":"text"} is available', type: "invalid_request_error" } } };
  return ok(b.tools ? "reply" : undefined);
};

/** LM Studio：不收指定函式的 tool_choice、不收 json_object（錯誤是字串） */
const lmStudio: Server = (b) => {
  if (typeof b.tool_choice === "object") return { status: 400, json: { error: "Invalid tool_choice type: 'object'. Supported string values: none, auto, required" } };
  if (b.response_format !== undefined && (b.response_format as { type?: string }).type === "json_object") return { status: 400, json: { error: "'response_format.type' must be 'json_schema' or 'text'" } };
  return ok(b.tools ? "reply" : undefined);
};

/** 換上假的服務，回傳每次對話請求的 body（查模型清單不算） */
function serve(server: Server): Body[] {
  const bodies: Body[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (String(url).endsWith("/models")) return Response.json({ data: [] });
    const body = JSON.parse(String(init.body)) as Body;
    bodies.push(body);
    const r = server(body);
    return new Response(JSON.stringify(r.json), { status: r.status });
  });
  return bodies;
}

let n = 0;
/** 每個測試用不同的網址：記住被拒的參數是照「網址＋模型」 */
const fresh = () => ({ apiKey: "k", baseUrl: `http://127.0.0.1:${8000 + ++n}/v1` });
const tools = [{ type: "function", function: { name: "reply", description: "回覆", parameters: { type: "object", properties: { message: { type: "string" } } } } }];
const messages: ChatMsg[] = [{ role: "user", content: "你好" }];
const nativeStep = { model: "m", messages, tools, tool_choice: "auto", parallel_tool_calls: false };
const lastStep = { model: "m", messages, tools, tool_choice: { type: "function", function: { name: "reply" } }, parallel_tool_calls: false };
const jsonStep = { model: "m", messages, response_format: { type: "json_object" } };

describe("選用參數被拒時自動調整（v1.0.2）", () => {
  it("NInfer：一般的一步拿掉 parallel_tool_calls 重送；同一個網址＋模型之後直接不帶", async () => {
    const bodies = serve(ninfer);
    const llm = fresh();
    const r = await chatCompletion(llm, nativeStep);
    expect(r.message.tool_calls?.[0].function.name).toBe("reply");
    expect(bodies.map((b) => "parallel_tool_calls" in b)).toEqual([true, false]);
    await chatCompletion(llm, nativeStep);
    expect(bodies).toHaveLength(3);
    expect("parallel_tool_calls" in bodies[2]).toBe(false);
  });

  it("NInfer 的最後一步：先拿掉 parallel_tool_calls，再把指定 reply 改成 auto，最後加一則提醒；原本的 body 不被改掉", async () => {
    const bodies = serve(ninfer);
    const body = structuredClone(lastStep);
    const r = await chatCompletion(fresh(), body);
    expect(r.message.tool_calls?.[0].function.name).toBe("reply");
    expect(bodies).toHaveLength(3);
    expect(bodies[2].tool_choice).toBe("auto");
    expect(bodies[2].messages.at(-1)).toEqual({ role: "user", content: "請現在呼叫 reply 工具。" });
    expect(bodies[2].messages.slice(0, -1)).toEqual(messages);
    expect(body).toEqual(lastStep);
  });

  it("LM Studio 的最後一步：只把 tool_choice 改成 auto（parallel_tool_calls 它收，照帶）", async () => {
    const bodies = serve(lmStudio);
    await chatCompletion(fresh(), lastStep);
    expect(bodies).toHaveLength(2);
    expect(bodies[1].tool_choice).toBe("auto");
    expect(bodies[1].parallel_tool_calls).toBe(false);
    expect(bodies[1].messages.at(-1)?.content).toBe("請現在呼叫 reply 工具。");
  });

  it("JSON 協定：NInfer、LM Studio 都拿掉 response_format 重送", async () => {
    for (const server of [ninfer, lmStudio]) {
      const bodies = serve(server);
      const r = await chatCompletion(fresh(), jsonStep);
      expect(r.message.content).toContain('"action":"reply"');
      expect(bodies.map((b) => "response_format" in b)).toEqual([true, false]);
      vi.unstubAllGlobals();
    }
  });

  it("連 auto 也被指名拒絕：整個拿掉 tool_choice（一個參數最多調整一次，不會一直重送）", async () => {
    const strict: Server = (b) => (b.tool_choice !== undefined ? { status: 400, json: { error: { message: "tool_choice is not supported" } } } : ok("reply"));
    const bodies = serve(strict);
    await chatCompletion(fresh(), lastStep);
    expect(bodies.map((b) => b.tool_choice ?? null)).toEqual([{ type: "function", function: { name: "reply" } }, "auto", null]);
    // 整個拿掉時一樣加提醒
    expect(bodies[2].messages.at(-1)).toEqual({ role: "user", content: "請現在呼叫 reply 工具。" });
  });

  it("一次要調整 4 次（三個參數都被拒、tool_choice 分兩級）：最多重送 4 次剛好成功", async () => {
    const all: Server = (b) => {
      if (b.parallel_tool_calls !== undefined) return { status: 400, json: { error: { message: "parallel_tool_calls not supported" } } };
      if (b.tool_choice !== undefined) return { status: 400, json: { error: { message: "tool_choice not supported" } } };
      if (b.response_format !== undefined) return { status: 400, json: { error: { message: "response_format not supported" } } };
      return ok("reply");
    };
    const bodies = serve(all);
    await chatCompletion(fresh(), { ...lastStep, response_format: { type: "json_object" } });
    expect(bodies).toHaveLength(5);
    expect(Object.keys(bodies[4]).filter((k) => ["parallel_tool_calls", "tool_choice", "response_format"].includes(k))).toEqual([]);
  });

  it("記住「指定函式要改成 auto」之後，一般的一步（本來就是 auto）照原樣送、不加提醒", async () => {
    const bodies = serve(lmStudio);
    const llm = fresh();
    await chatCompletion(llm, lastStep);
    await chatCompletion(llm, nativeStep);
    expect(bodies).toHaveLength(3);
    expect(bodies[2].tool_choice).toBe("auto");
    expect(bodies[2].messages).toEqual(messages);
    // 沒有 tool_choice 的請求（JSON 協定）也不會被加上 tool_choice
    await chatCompletion(llm, { model: "m", messages });
    expect("tool_choice" in bodies[3]).toBe(false);
    expect(bodies[3].messages).toEqual(messages);
  });

  it("tool_choice: null 不算指定函式：被拒時整個拿掉、不加提醒", async () => {
    const strict: Server = (b) => (b.tool_choice !== undefined ? { status: 400, json: { error: { message: "tool_choice is not supported" } } } : ok("reply"));
    const bodies = serve(strict);
    await chatCompletion(fresh(), { ...nativeStep, tool_choice: null });
    expect(bodies).toHaveLength(2);
    expect("tool_choice" in bodies[1]).toBe(false);
    expect(bodies[1].messages).toEqual(messages);
  });

  it("被拒之後、重送之前撤回同意或按了停止：不再送", async () => {
    const bodies = serve(ninfer);
    const guard = () => {
      if (bodies.length >= 1) throw new LlmError("已撤回同意");
    };
    await expect(chatCompletion({ ...fresh(), guard }, nativeStep)).rejects.toThrow("已撤回同意");
    expect(bodies).toHaveLength(1);
  });

  it("錯誤沒有指名這幾個參數：不猜、不重送，照一般錯誤", async () => {
    const other: Server = () => ({ status: 400, json: { error: { message: "context length exceeded" } } });
    const bodies = serve(other);
    await expect(chatCompletion(fresh(), lastStep)).rejects.toThrow("API 錯誤 400：context length exceeded");
    expect(bodies).toHaveLength(1);
  });

  it("指名的參數這次沒有帶（已經拿掉了還是說它）：不再重送；不是 400、422 的錯誤也不調整", async () => {
    const stubborn: Server = () => ({ status: 400, json: { error: { message: "parallel_tool_calls is not supported" } } });
    let bodies = serve(stubborn);
    await expect(chatCompletion(fresh(), nativeStep)).rejects.toBeInstanceOf(LlmError);
    expect(bodies).toHaveLength(2);
    vi.unstubAllGlobals();
    // 錯誤提到的參數這次根本沒帶（一般的一步沒有 response_format）：只送一次
    const absent: Server = () => ({ status: 400, json: { error: { message: "response_format is not supported" } } });
    bodies = serve(absent);
    await expect(chatCompletion(fresh(), nativeStep)).rejects.toThrow("response_format");
    expect(bodies).toHaveLength(1);
    vi.unstubAllGlobals();
    const auth: Server = () => ({ status: 401, json: { error: { message: "parallel_tool_calls: invalid api key" } } });
    bodies = serve(auth);
    await expect(chatCompletion(fresh(), nativeStep)).rejects.toThrow("401");
    expect(bodies).toHaveLength(1);
  });

  it("422 也算被拒；記住的是「網址＋模型」：同一個網址換了模型照常先帶", async () => {
    const v422: Server = (b) => (b.parallel_tool_calls !== undefined ? { status: 422, json: { detail: "parallel_tool_calls: extra fields not permitted" } } : ok("reply"));
    const bodies = serve(v422);
    const llm = fresh();
    await chatCompletion(llm, nativeStep);
    await chatCompletion(llm, { ...nativeStep, model: "other" });
    expect(bodies.map((b) => [b.model, "parallel_tool_calls" in b])).toEqual([
      ["m", true],
      ["m", false],
      ["other", true],
      ["other", false],
    ]);
  });

  it("接受這些參數的服務（OpenRouter 等）：一次送出，參數照舊", async () => {
    const bodies = serve((b) => ok(b.tools ? "reply" : undefined));
    await chatCompletion({ apiKey: "k", baseUrl: "https://openrouter.ai/api/v1" }, lastStep);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].tool_choice).toEqual({ type: "function", function: { name: "reply" } });
    expect(bodies[0].parallel_tool_calls).toBe(false);
  });

  it("同一步回了兩個改白板的呼叫：第一個改了白板，第二個（行號是舊的）不執行；下一步照最新的行號改就可以（子 agent 複查 P2）", async () => {
    const call = (id: string, ops: unknown[]) => ({ id, type: "function", function: { name: "edit_whiteboard", arguments: JSON.stringify({ operations: ops }) } });
    const replies = [
      // 第 1 步：在第 1 行插入標題，再取代「原本的」第 3 行（C）。照舊的行號會換掉 B
      { content: null, tool_calls: [call("a", [{ op: "insert", line: 1, content: "標題" }]), call("b", [{ op: "replace", line: 3, content: "C2" }])] },
      // 第 2 步：看了最新的白板，C 在第 4 行
      { content: null, tool_calls: [call("c", [{ op: "replace", line: 4, content: "C2" }])] },
      { content: null, tool_calls: [{ id: "d", type: "function", function: { name: "reply", arguments: '{"message":"改好了"}' } }] },
    ];
    const bodies: Body[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (String(url).endsWith("/models")) return Response.json({ data: [] });
      bodies.push(JSON.parse(String(init.body)) as Body);
      return Response.json({ choices: [{ message: replies[bodies.length - 1] }] });
    });
    let md = "A\nB\nC";
    const host = { getMarkdown: () => md, applyAgentEdit: (m: string) => void (md = m), getLineSources: () => [], vfs: new Vfs([async () => ({ files: [], dirs: [] })], 1000) } as unknown as WhiteboardHost;
    const res = await runAgentTurn({ llm: fresh(), model: "m", protocol: "native", maxSteps: 5, context: { system: "系統", text: "講義", ack: "好", images: [] }, history: [], mode: "chat", userText: "改白板", timeline: "", host });
    expect(res.reply).toBe("改好了");
    expect(md).toBe("標題\nA\nB\nC2");
    const toolMsg = bodies[1].messages.find((m) => m.role === "tool" && (m as { tool_call_id?: string }).tool_call_id === "b");
    expect(String(toolMsg?.content)).toContain("行號變了，這個呼叫沒有執行");
    expect(res.trace.some((t) => t.kind === "error" && t.title.includes("白板剛被這一步改過"))).toBe(true);
  });

  it("被擋下的呼叫不算每輪的次數（同一步改過白板、「教我下一段」已經教完都一樣；子 agent 第二輪 P3）", async () => {
    const host = { getMarkdown: () => "A", generateImage: async () => ({ dataUrl: "data:image/png;base64,", width: 1, height: 1 }) } as unknown as WhiteboardHost;
    const args = { prompt: "a heart", caption: "心臟", insert_before_line: 1 };
    const stale: TurnState = { mode: "chat", boardEdits: 0, imageGen: true, boardChangedInStep: true };
    const r1 = await executeTool("generate_image", args, host, stale);
    expect(r1.summary).toBe("未執行：白板剛被這一步改過");
    expect(stale.imageCalls ?? 0).toBe(0);
    const taught: TurnState = { mode: "teach", boardEdits: 2, imageGen: true };
    const r2 = await executeTool("generate_image", args, host, taught);
    expect(r2.summary).toBe("拒絕：本輪已教完一個概念");
    expect(taught.imageCalls ?? 0).toBe(0);
  });

  it("同一個回應裡有呼叫被擋、又有 reply：不是最後一步時先不給學生，請 AI 改完再回覆；最後一步照給、加一句沒改完（子 agent 第二輪 P3）", async () => {
    const edit = (id: string, ops: unknown[]) => ({ id, type: "function", function: { name: "edit_whiteboard", arguments: JSON.stringify({ operations: ops }) } });
    const reply = (id: string, message: string) => ({ id, type: "function", function: { name: "reply", arguments: JSON.stringify({ message }) } });
    const first = { content: null, tool_calls: [edit("a", [{ op: "insert", line: 1, content: "標題" }]), edit("b", [{ op: "replace", line: 3, content: "C2" }]), reply("r1", "兩處都改好了")] };
    const runWith = async (replies: unknown[], maxSteps: number) => {
      const bodies: Body[] = [];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (String(url).endsWith("/models")) return Response.json({ data: [] });
        bodies.push(JSON.parse(String(init.body)) as Body);
        return Response.json({ choices: [{ message: replies[bodies.length - 1] }] });
      });
      let md = "A\nB\nC";
      const host = { getMarkdown: () => md, applyAgentEdit: (m: string) => void (md = m), getLineSources: () => [], vfs: new Vfs([async () => ({ files: [], dirs: [] })], 1000) } as unknown as WhiteboardHost;
      const res = await runAgentTurn({ llm: fresh(), model: "m", protocol: "native", maxSteps, context: { system: "系統", text: "講義", ack: "好", images: [] }, history: [], mode: "chat", userText: "改白板", timeline: "", host });
      vi.unstubAllGlobals();
      return { res, md, bodies };
    };
    // 不是最後一步：第一個回覆不用，AI 照新的行號改完再回覆
    const a = await runWith([first, { content: null, tool_calls: [edit("c", [{ op: "replace", line: 4, content: "C2" }]), reply("r2", "改好了")] }], 5);
    expect(a.res.reply).toBe("改好了");
    expect(a.md).toBe("標題\nA\nB\nC2");
    expect(JSON.stringify(a.bodies[1].messages)).toContain("剛才的回覆還沒有送給學生");
    expect(a.res.trace.some((t) => t.title.startsWith("這次的回覆沒有送出"))).toBe(true);
    // 最後一步：照給，加一句
    const b = await runWith([first], 1);
    expect(b.res.reply).toBe("兩處都改好了\n\n（有一處白板的修改沒有完成，可以再請我改一次。）");
    expect(b.md).toBe("標題\nA\nB\nC");
  });

  /** 依序回 replies 裡的每一則（每一步一則），回傳這一輪的結果、白板與每次請求的 body */
  async function turnWith(replies: unknown[], maxSteps: number, extraHost: Record<string, unknown> = {}, runExtra: Record<string, unknown> = {}) {
    const bodies: Body[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (String(url).endsWith("/models")) return Response.json({ data: [] });
      bodies.push(JSON.parse(String(init.body)) as Body);
      return Response.json({ choices: [{ message: replies[bodies.length - 1] }] });
    });
    let md = "A\nB\nC";
    const host = { getMarkdown: () => md, applyAgentEdit: (m: string) => void (md = m), getLineSources: () => [], vfs: new Vfs([async () => ({ files: [], dirs: [] })], 1000), ...extraHost } as unknown as WhiteboardHost;
    const res = await runAgentTurn({ llm: fresh(), model: "m", protocol: "native", maxSteps, context: { system: "系統", text: "講義", ack: "好", images: [] }, history: [], mode: "chat", userText: "做事", timeline: "", host, ...runExtra });
    vi.unstubAllGlobals();
    return { res, md: (() => md)(), bodies };
  }
  const fn = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const NOTE = "\n\n（有一處白板的修改沒有完成，可以再請我改一次。）";

  it("同一個回應裡先讀指引、再呼叫要指引的工具：這一步才拿到的指引還不算，工具不執行；下一步才執行（另一個 AI 第一次審查 P2）", async () => {
    const run = vi.fn(async () => ({ ok: true, content: "1", summary: "執行 Python" }));
    const python = { maxRuns: () => 3, run };
    const { res, bodies } = await turnWith(
      [
        { content: null, tool_calls: [fn("g", "read_tool_guide", { names: ["python"] }), fn("p1", "run_python", { code: "print(1)" })] },
        { content: null, tool_calls: [fn("p2", "run_python", { code: "print(1)" })] },
        { content: null, tool_calls: [fn("r", "reply", { message: "算好了" })] },
      ],
      5,
      { python },
    );
    expect(res.reply).toBe("算好了");
    expect(run).toHaveBeenCalledTimes(1);
    const p1 = bodies[1].messages.find((m) => (m as { tool_call_id?: string }).tool_call_id === "p1");
    expect(String(p1?.content)).toContain("這次沒有執行");
  });

  it("被擋之後沒補做：最後一步只回覆，回覆後面照樣加那一句（另一個 AI 第一次審查 P3）", async () => {
    const first = { content: null, tool_calls: [fn("a", "edit_whiteboard", { operations: [{ op: "insert", line: 1, content: "標題" }] }), fn("b", "edit_whiteboard", { operations: [{ op: "replace", line: 3, content: "C2" }] }), fn("r1", "reply", { message: "兩處都改好了" })] };
    // 第 1 步被擋、回覆先扣住；第 2 步（最後一步）只回覆
    const a = await turnWith([first, { content: null, tool_calls: [fn("r2", "reply", { message: "改好了" })] }], 2);
    expect(a.res.reply).toBe(`改好了${NOTE}`);
    // 第 1 步被擋（沒有回覆）；第 2 步只回覆（不是最後一步，也照加）
    const blockedOnly = { content: null, tool_calls: first.tool_calls.slice(0, 2) };
    const b = await turnWith([blockedOnly, { content: null, tool_calls: [fn("r2", "reply", { message: "兩處都改好了" })] }], 3);
    expect(b.res.reply).toBe(`兩處都改好了${NOTE}`);
    // 之後有一步改白板成功：當成補做了，不加
    const c = await turnWith([blockedOnly, { content: null, tool_calls: [fn("c", "edit_whiteboard", { operations: [{ op: "replace", line: 4, content: "C2" }] })] }, { content: null, tool_calls: [fn("r3", "reply", { message: "改好了" })] }], 5);
    expect(c.res.reply).toBe("改好了");
    expect(c.md).toBe("標題\nA\nB\nC2");
  });

  it("被擋之後沒補做，模型沒呼叫 reply、直接回文字：也加那一句（另一個 AI 第二次審查 P3）", async () => {
    const blockedOnly = { content: null, tool_calls: [fn("a", "edit_whiteboard", { operations: [{ op: "insert", line: 1, content: "標題" }] }), fn("b", "edit_whiteboard", { operations: [{ op: "replace", line: 3, content: "C2" }] })] };
    const { res } = await turnWith([blockedOnly, { content: "兩處都改好了" }], 3);
    expect(res.reply).toBe(`兩處都改好了${NOTE}`);
  });

  it("同一步「補做 C、擋下 D、重裁成功」：整步跑完才更新，這一步新擋下的優先記著（另一個 AI 第二次審查 P3）", async () => {
    // 重裁：會改白板、但不在 modifies 裡、不會被擋（用學習總導師的額外工具模擬）
    const recrop = { type: "function", function: { name: "fake_recrop", description: "重裁", parameters: { type: "object", properties: {} } } };
    const extraTools = { defs: [recrop], run: async () => ({ ok: true, content: "重裁好了", summary: "重裁", modified: true }) };
    const edit = (id: string, ops: unknown[]) => fn(id, "edit_whiteboard", { operations: ops });
    const { res, md } = await turnWith(
      [
        // 第 1 步：插入標題、擋下 C（行號過時）
        { content: null, tool_calls: [edit("a", [{ op: "insert", line: 1, content: "標題" }]), edit("b", [{ op: "replace", line: 3, content: "C2" }])] },
        // 第 2 步：補做 C，擋下 D（同一步已經改過），重裁成功
        { content: null, tool_calls: [edit("c", [{ op: "replace", line: 4, content: "C2" }]), edit("d", [{ op: "replace", line: 2, content: "D" }]), fn("e", "fake_recrop", {})] },
        { content: null, tool_calls: [fn("r", "reply", { message: "都改好了" })] },
      ],
      5,
      { extraTools },
    );
    expect(md).toBe("標題\nA\nB\nC2");
    expect(res.reply).toBe(`都改好了${NOTE}`);
  });

  it("同一步裡同一篇指引只附一次全文：先讀 Python 指引、再呼叫三次 run_python，下一個請求只有一份（另一個 AI 第二次審查 P3）", async () => {
    const run = vi.fn(async () => ({ ok: true, content: "1", summary: "執行 Python" }));
    const { bodies } = await turnWith(
      [
        { content: null, tool_calls: [fn("g", "read_tool_guide", { names: ["python"] }), fn("p1", "run_python", { code: "1" }), fn("p2", "run_python", { code: "2" }), fn("g2", "read_tool_guide", { names: ["python"] }), fn("p3", "run_python", { code: "3" })] },
        { content: null, tool_calls: [fn("r", "reply", { message: "好" })] },
      ],
      5,
      { python: { maxRuns: () => 3, run } },
    );
    const head = GUIDES.python.text.trim().slice(0, 40);
    const sent = JSON.stringify(bodies[1].messages);
    expect(sent.split(JSON.stringify(head).slice(1, -1)).length - 1).toBe(1);
    expect(run).not.toHaveBeenCalled();
    const p3 = bodies[1].messages.find((m) => (m as { tool_call_id?: string }).tool_call_id === "p3");
    expect(String(p3?.content)).toContain("這一步上面已經附上");
  });

  it("剛附上的指引在送給模型之前不修剪：上下文接近上限、同一步「讀指引＋三次 run_python」，下一步照樣看得到、執行得到（另一個 AI 第三次審查 P2）", async () => {
    const run = vi.fn(async () => ({ ok: true, content: "1", summary: "執行 Python" }));
    const big = { context: { system: "系統", text: "講".repeat(2500), ack: "好", images: [] }, contextLimit: 5000 };
    const head = GUIDES.python.text.trim().slice(0, 40);
    const count = (b: Body) => JSON.stringify(b.messages).split(JSON.stringify(head).slice(1, -1)).length - 1;
    const { res, bodies } = await turnWith(
      [
        { content: null, tool_calls: [fn("g", "read_tool_guide", { names: ["python"] }), fn("p1", "run_python", { code: "1" }), fn("p2", "run_python", { code: "2" }), fn("p3", "run_python", { code: "3" })] },
        { content: null, tool_calls: [fn("p4", "run_python", { code: "4" })] },
        { content: null, tool_calls: [fn("p5", "read_file", { path: "/a" }), fn("p6", "read_file", { path: "/b" })] },
        { content: null, tool_calls: [fn("r", "reply", { message: "算好了" })] },
      ],
      6,
      { python: { maxRuns: () => 3, run } },
      big,
    );
    expect(res.reply).toBe("算好了");
    // 第 2 步：上下文接近上限、較早的工具結果被修剪，剛附上的指引照樣送出；這一步的 run_python 執行了
    expect(JSON.stringify(bodies[1].messages)).toContain("結果已省略以節省空間");
    expect(count(bodies[1])).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
    // 送出過一次之後照一般的規則：之後可以修剪
    expect(count(bodies[3])).toBe(0);
    // 沒先讀、直接連呼叫三次：指引附在第一個被擋的呼叫，一樣送得出去
    const run2 = vi.fn(async () => ({ ok: true, content: "1", summary: "執行 Python" }));
    const b = await turnWith(
      [
        { content: null, tool_calls: [fn("p1", "run_python", { code: "1" }), fn("p2", "run_python", { code: "2" }), fn("p3", "run_python", { code: "3" })] },
        { content: null, tool_calls: [fn("p4", "run_python", { code: "4" })] },
        { content: null, tool_calls: [fn("r", "reply", { message: "算好了" })] },
      ],
      6,
      { python: { maxRuns: () => 3, run: run2 } },
      big,
    );
    expect(count(b.bodies[1])).toBe(1);
    expect(run2).toHaveBeenCalledTimes(1);
  });

  it("家教一輪（自動協定）接 NInfer：最後一步也能回覆，不會改用 JSON 協定", async () => {
    serve(ninfer);
    const host = { getMarkdown: () => "", vfs: new Vfs([async () => ({ files: [], dirs: [] })], 1000) } as unknown as WhiteboardHost;
    const res = await runAgentTurn({
      llm: fresh(),
      model: "m",
      protocol: "auto",
      maxSteps: 1,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history: [],
      mode: "chat",
      userText: "你好",
      timeline: "",
      host,
    });
    expect(res.reply).toBe("好的");
    expect(res.protocol).toBe("native");
    expect(res.trace.some((t) => t.title.includes("改用 JSON 協定"))).toBe(false);
  });
});
