/** 第四輪外部審查找到的問題的回歸測試。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeTool, satisfies, type WhiteboardHost } from "./tools";
import { ensureActive, LlmError } from "./openrouter";
import { runAgentTurn } from "./loop";
import { addSession, copyName, decideMigration, type LegacyWorkspace } from "../lib/workspace";

const h = { getMarkdown: () => "" } as unknown as WhiteboardHost;
const calc = async (equations: string[], variables: string[]) =>
  (await executeTool("calculate", { equations, variables }, h, { mode: "hint", boardEdits: 0 })).content;

describe("calculate: values that make the original equation undefined", () => {
  it("rejects x = 0 for x²/x = 0 even though the simplified form is x = 0", async () => {
    expect(satisfies("x^2 / x = 0", { x: 0 })).toBe(false);
    expect(satisfies("1 / x = 0", { x: 0 })).toBe(false);
    expect(satisfies("x^2 / x = 3", { x: 3 })).toBe(true);
    const out = await calc(["x^2 / x = 0"], ["x"]);
    expect(out).not.toContain("已代回驗證");
    expect(out).toContain("沒有意義");
  });

  it("still accepts ordinary rational equations", async () => {
    const out = await calc(["(x^2 - 1) / (x + 2) = 0"], ["x"]);
    expect(out).toContain("已代回驗證");
    expect(out).toMatch(/x = 1/);
    expect(out).toMatch(/x = -1/);
  });

  it("does the same check in systems", () => {
    expect(satisfies("y = x^2 / x", { x: 0, y: 0 })).toBe(false);
    expect(satisfies("y = x^2 / x", { x: 2, y: 2 })).toBe(true);
  });
});

describe("names of rescued copies", () => {
  const meta = (name: string) => ({ id: name, name, createdAt: "" });
  it("numbers copies so the newer one can be told apart", () => {
    expect(copyName([meta("第 1 刷")], "第 1 刷")).toBe("第 1 刷（另存）");
    expect(copyName([meta("第 1 刷"), meta("第 1 刷（另存）")], "第 1 刷")).toBe("第 1 刷（另存 2）");
    expect(copyName([meta("第 1 刷（另存）"), meta("第 1 刷（另存 2）")], "第 1 刷（另存）")).toBe("第 1 刷（另存 3）");
  });
});

describe("legacy migration", () => {
  const legacy: LegacyWorkspace = { problemId: "p", markdown: "舊筆記", figures: {}, checkpoints: [], chat: [], updatedAt: "2026-01-01T00:00:00Z", rev: 3 };
  const fresh = addSession(null, "第 1 刷", "s1");

  it("writes nothing once the problem has been deleted", () => {
    const d = decideMigration("p", { deleted: true, deletedAt: "x" }, undefined, legacy, fresh);
    expect(d.deleted).toBe(true);
    expect(d.writes).toEqual([]);
  });

  it("uses the index another tab already wrote", () => {
    const other = addSession(null, "第 1 刷", "other");
    const d = decideMigration("p", undefined, other, legacy, fresh);
    expect(d.index).toBe(other);
    expect(d.writes).toEqual([]);
  });

  it("moves the old notes, writes the index and removes the old key together", () => {
    const d = decideMigration("p", undefined, undefined, legacy, fresh);
    expect(d.deleted).toBe(false);
    expect(d.writes.map(([k]) => k)).toEqual(["ws.v2:p::s1", "sessions.v1:p", "ws.v1:p"]);
    expect(d.writes[0][1]).toMatchObject({ markdown: "舊筆記", sessionId: "s1", rev: 1 });
    expect(d.writes[2][1]).toBeNull();
    expect(d.index.sessions[0].createdAt).toBe("2026-01-01T00:00:00Z");
  });
});

describe("stopping a turn", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ensureActive refuses after abort or when the guard refuses", () => {
    const c = new AbortController();
    expect(() => ensureActive({ apiKey: "k", baseUrl: "u", signal: c.signal })).not.toThrow();
    c.abort();
    expect(() => ensureActive({ apiKey: "k", baseUrl: "u", signal: c.signal })).toThrow(/已停止/);
    expect(() =>
      ensureActive({
        apiKey: "k",
        baseUrl: "u",
        guard: () => {
          throw new LlmError("已撤回同意");
        },
      }),
    ).toThrow("已撤回同意");
  });

  /** 模型回一個「在第 1 行插入」的工具呼叫；stop = 回應回來的同時玩家撤回同意／按停止 */
  async function turnWithToolCall(stop: boolean) {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (stop) controller.abort();
        const args = { operations: [{ op: "insert", line: 1, content: "AI 寫的" }] };
        const call = { id: "c1", type: "function", function: { name: "edit_whiteboard", arguments: JSON.stringify(args) } };
        return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] }, finish_reason: "tool_calls" }] }), { status: 200 });
      }),
    );
    const applyAgentEdit = vi.fn();
    const host = { getMarkdown: () => "", applyAgentEdit, getLineSources: () => [] } as unknown as WhiteboardHost;
    const run = runAgentTurn({
      llm: { apiKey: "k", baseUrl: "https://example.invalid/v1", signal: controller.signal },
      model: "m",
      protocol: "native",
      maxSteps: 1,
      problem: { title: "t", question: "q", answer: "a", meta: {} },
      problemImages: [],
      history: [],
      mode: "chat",
      userText: "幫我寫",
      timeline: "",
      host,
    } as Parameters<typeof runAgentTurn>[0]);
    return { run, applyAgentEdit };
  }

  it("runs the tool call normally (control)", async () => {
    const { run, applyAgentEdit } = await turnWithToolCall(false);
    await run;
    expect(applyAgentEdit).toHaveBeenCalledTimes(1);
  });

  it("does not run tool calls that arrive after the turn was stopped", async () => {
    const { run, applyAgentEdit } = await turnWithToolCall(true);
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(applyAgentEdit).not.toHaveBeenCalled();
  });
});
